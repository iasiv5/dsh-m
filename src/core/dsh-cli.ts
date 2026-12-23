/**
 * Spawn `dsh plugin`。与 skillhub 同款关键约束：
 * - 不经 agent 的沙箱 shell（它写不了 profile 目录）；
 * - 在 dsh web 宿主进程内时，用 `node <自身 entry> plugin ...` 重入自身；
 * - 目标串白名单校验；超时对进程组发 SIGTERM；只保留末 256KB 输出；
 * - prepare 被拦 → 按 approvedBuilds 逐项放行重试（未获同意 → 结构化请示；安全修订
 *   sfind-5dbc… 后全量兜底 dangerouslyAllowAllBuilds 已退役）。
 */

import { spawn, type SpawnOptions } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { installTimeoutMs, isDshProfileName, isCmdSafeProfileName } from './env.js'
import { createProgressTracker, type ProgressPhase, type ProgressTracker } from './progress.js'
import { applyPreciseBuilds, readPendingBuilds } from './build-approval.js'
import { governExcludeBlock, parseNpmSpec, registerExclusion } from './exclude-governance.js'
import { listInstalledPlugins } from './installed.js'
import { fail } from './api-fail.js'

const DUAL_CODE_RE = /ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION|ERR_PNPM_NO_MATURE_MATCHING_VERSION/

/** pnpm patchedDependencies 条目键与目标包匹配：`pkg` 或 `pkg@任意版本/区间`。 */
function matchesPatchedKey(key: string, pkg: string): boolean {
  return key === pkg || key.startsWith(`${pkg}@`)
}

export interface PatchedEntriesCleanup {
  /** 是否改写了任何配置文件 */
  changed: boolean
  /** 因条目被摘除而失去宿主的补丁文件（保留在磁盘，仅报告） */
  orphanedPatchFiles: string[]
}

/**
 * 摘除 profile 里目标包的 pnpm 补丁条目：pnpm-workspace.yaml 顶层
 * `patchedDependencies` 与 package.json 的 `pnpm.patchedDependencies` 两处。
 * 卸载场景下依赖被移除后，残留补丁条目会让 pnpm 以 ERR_PNPM_UNUSED_PATCH
 * 拒绝整个 remove/install。只精确匹配目标包的键（`pkg` / `pkg@ver`），
 * 其他包的补丁不动；补丁文件本体保留在磁盘（删包不删数据，DESIGN.md §3）。
 */
export function removePatchedDependencyEntries(
  profileDirectory: string,
  pkg: string,
  deps: {
    existsSync?: typeof existsSync
    readFileSync?: typeof readFileSync
    writeFileSync?: typeof writeFileSync
  } = {},
): PatchedEntriesCleanup {
  const target = String(pkg || '').trim()
  if (!target || !isSafePluginTarget(target)) return { changed: false, orphanedPatchFiles: [] }
  const exists = deps.existsSync ?? existsSync
  const read = deps.readFileSync ?? readFileSync
  const write = deps.writeFileSync ?? writeFileSync
  const orphanedPatchFiles: string[] = []
  let changed = false

  // --- pnpm-workspace.yaml（pnpm≥10 补丁配置落点；行级手术，只摘匹配键） ---
  const wsFile = join(profileDirectory, 'pnpm-workspace.yaml')
  let ws = ''
  try {
    ws = read(wsFile, 'utf8')
  } catch {
    /* 无文件则跳过 */
  }
  if (ws) {
    const srcLines = ws.split('\n')
    let start = -1
    for (let i = 0; i < srcLines.length; i++) {
      if (/^patchedDependencies:\s*$/.test(srcLines[i])) {
        start = i
        break
      }
    }
    if (start >= 0) {
      // 块边界：下一个顶层键（无缩进行）或文件尾
      let end = srcLines.length
      for (let i = start + 1; i < srcLines.length; i++) {
        if (/^\S/.test(srcLines[i])) {
          end = i
          break
        }
      }
      const keptBlock: string[] = []
      for (const line of srcLines.slice(start + 1, end)) {
        // 条目行：缩进键 + `:` + 补丁文件路径（键可带引号）
        const m = /^\s+(["']?)([^"':]+?)\1\s*:\s*(.+?)\s*$/.exec(line)
        if (m && matchesPatchedKey(m[2].trim(), target)) {
          changed = true
          const file = resolve(profileDirectory, m[3].trim())
          if (exists(file)) orphanedPatchFiles.push(file)
        } else {
          keptBlock.push(line)
        }
      }
      if (changed) {
        // 块内条目被摘空 → 连 `patchedDependencies:` 头一起移除，避免留下空映射
        const stillHasEntry = keptBlock.some((l) => /^\s+\S/.test(l))
        const next = stillHasEntry
          ? [...srcLines.slice(0, start + 1), ...keptBlock, ...srcLines.slice(end)]
          : [...srcLines.slice(0, start), ...srcLines.slice(end)]
        write(wsFile, next.join('\n'))
      }
    }
  }

  // --- package.json#pnpm.patchedDependencies（pnpm<10 落点，兼容清理） ---
  const pkgJsonFile = join(profileDirectory, 'package.json')
  let raw = ''
  try {
    raw = read(pkgJsonFile, 'utf8')
  } catch {
    /* 无文件则跳过 */
  }
  if (raw) {
    try {
      const doc = JSON.parse(raw) as { pnpm?: { patchedDependencies?: Record<string, unknown> } }
      const patched = doc?.pnpm?.patchedDependencies
      if (patched && typeof patched === 'object') {
        let touched = false
        for (const [key, file] of Object.entries(patched)) {
          if (!matchesPatchedKey(key, target)) continue
          delete patched[key]
          touched = true
          changed = true
          if (typeof file === 'string') {
            const abs = resolve(profileDirectory, file)
            if (exists(abs)) orphanedPatchFiles.push(abs)
          }
        }
        if (touched) {
          if (Object.keys(patched).length === 0) delete doc.pnpm!.patchedDependencies
          if (Object.keys(doc.pnpm!).length === 0) delete doc.pnpm
          write(pkgJsonFile, `${JSON.stringify(doc, null, 2)}\n`)
        }
      }
    } catch {
      /* package.json 不是合法 JSON：不动 */
    }
  }

  return { changed, orphanedPatchFiles }
}

const TARGET_RE = /^[A-Za-z0-9@:./_#+-]+$/
const NDJSON_COMMANDS = new Set(['add', 'remove', 'install'])

export const BOOT_ID = `${String(process.pid)}-${String(Date.now())}`

export interface InstallProgress {
  active: boolean
  target: string
  startedAt: number
  lastLine: string
  phase: ProgressPhase
  done: number
  total: number | null
  currentPackage: string | null
  downloaded: number | null
  size: number | null
  ndjson: boolean
  error: string | null
}

export const progress: InstallProgress = {
  active: false,
  target: '',
  startedAt: 0,
  lastLine: '',
  phase: null,
  done: 0,
  total: null,
  currentPackage: null,
  downloaded: null,
  size: null,
  ndjson: false,
  error: null,
}

export function publicInstallStatus(): Omit<InstallProgress, 'startedAt'> & { boot: string; seconds: number } {
  return {
    active: progress.active,
    target: progress.target,
    seconds: progress.active ? Math.round((Date.now() - progress.startedAt) / 1000) : 0,
    lastLine: progress.lastLine,
    phase: progress.phase,
    done: progress.done,
    total: progress.total,
    currentPackage: progress.currentPackage,
    downloaded: progress.downloaded,
    size: progress.size,
    ndjson: progress.ndjson,
    error: progress.error,
    boot: BOOT_ID,
  }
}

function beginProgress(target: string): ProgressTracker {
  progress.active = true
  progress.target = target
  progress.startedAt = Date.now()
  progress.lastLine = ''
  progress.phase = null
  progress.done = 0
  progress.total = null
  progress.currentPackage = null
  progress.downloaded = null
  progress.size = null
  progress.ndjson = false
  progress.error = null
  return createProgressTracker()
}

function makeProgressFeeder(tracker: ProgressTracker): (chunk: string) => void {
  let lineBuffer = ''
  return (chunk: string): void => {
    lineBuffer += chunk
    let nl: number
    while ((nl = lineBuffer.indexOf('\n')) !== -1) {
      const line = lineBuffer.slice(0, nl)
      lineBuffer = lineBuffer.slice(nl + 1)
      const trimmed = line.trim()
      if (trimmed === '') continue
      tracker.feed(trimmed)
      if (!trimmed.startsWith('{')) progress.lastLine = trimmed.slice(0, 200)
    }
  }
}

function syncProgress(tracker: ProgressTracker): void {
  const snap = tracker.snapshot
  progress.phase = snap.phase
  progress.done = snap.done
  progress.total = snap.total
  progress.currentPackage = snap.currentPackage
  progress.downloaded = snap.downloaded
  progress.size = snap.size
  progress.ndjson = snap.seen
  if (snap.error !== null) progress.error = snap.error
}

export type PluginRunner = (
  profile: string,
  pluginArgs: string[],
  options?: { signal?: AbortSignal },
) => Promise<string>

// ---------- pnpm 结果六类分类（Task 1：分类先于任何文案改写） ----------

export type PnpmOutcomeClass =
  | 'ok' | 'retryable-lag' | 'config-drift' | 'unused-patch' | 'needs-builds' | 'hard-fail'

export const PNPM_OUTCOME_CODES = {
  CONFIG_MISMATCH: 'ERR_PNPM_LOCKFILE_CONFIG_MISMATCH',
  OUTDATED_LOCKFILE: 'ERR_PNPM_OUTDATED_LOCKFILE',
  NO_MATCHING_VERSION: 'ERR_PNPM_NO_MATCHING_VERSION',
  UNUSED_PATCH: 'ERR_PNPM_UNUSED_PATCH',
  PUBLIC_HOIST_PATTERN_DIFF: 'ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF',
} as const

export type PnpmRegistrySource = 'npmmirror' | 'npmjs' | null

export interface RunnerOutcome {
  readonly class: PnpmOutcomeClass
  /** 已知决策 code 取 PNPM_OUTCOME_CODES 的值；hard-fail 可保留其他 ERR_PNPM_* 诊断码 */
  readonly code?: string
  /** NO_MATCHING_VERSION 时的 registry 源识别——在完整文本上判定、先于截断（ADR-0012 L2；上层零 regex） */
  readonly registry?: PnpmRegistrySource
  /** 仅 NO_MATCHING_VERSION：报错原文指向的缺失包名（主包或 pin 子依赖；issue #78）。提取失败缺席。 */
  readonly missingPackage?: string
  /** ≤800 字符（runner 边界统一截断） */
  readonly output: string
  /** 仅 add·ok：精确放行的包名（未走放行 = []；ADR-0002） */
  readonly buildApprovals?: string[]
  /** 遗留兼容标记（全量兜底已退役，安全修订 sfind-5dbc…）：生产恒 false（okOutcome 不产 true）；真值仅可能来自测试注入 runner 的透传 */
  readonly fallbackAllBuilds?: boolean
  /** 仅 needs-builds：构建被拦且未获逐项同意——零写盘，调用方须回结构化 needsBuildApproval 结果 */
  readonly buildApprovalNeeded?: boolean
  /** 仅 buildApprovalNeeded：pnpm 留下的待决名单（回显给用户确认后经 approvedBuilds 原样重试） */
  readonly pendingBuilds?: string[]
}

/**
 * 构建放行决策（ladder 注入点；安全修订 sfind-5dbc… 后的三态）：
 * - needsApproval=false：approvals = 本次实际写入 allowBuilds 的包名（调用方 approvedBuilds ∩ pnpm pending）；
 * - needsApproval=true：零写盘，pendingBuilds = pnpm 待决名单（可空 = 名单不可得），
 *   调用方以结构化 needsBuildApproval 结果收场；全量兜底（dangerouslyAllowAllBuilds）已退役。
 */
export interface BuildApprovalDecision {
  approvals: string[]
  needsApproval: boolean
  pendingBuilds: string[]
}

/** npm 包名白名单（与 packument.ts PKG_RE 同形；本地副本——packument 未导出该常量且 dsh-cli 不依赖其模块图，防 import 图扩大）。 */
const MISSING_PKG_RE = /^@?[A-Za-z0-9-._~]+(\/[A-Za-z0-9-._~]+)?$/

/**
 * 从 pnpm「缺包」报错原文提取缺失包名（issue #78）：`No matching version found for <pkg>@<ver>`
 * ——捕获组贪婪到最后一个 @，兼容 scoped 名（@scope/pkg@1.2.3 → @scope/pkg）；
 * 提取结果过包名白名单，防把周边文本当包名。提取不到返回 undefined。
 */
function missingPackageOf(raw: string): string | undefined {
  const m = /No matching version found for (\S+)@/.exec(raw)
  const candidate = m?.[1]
  return candidate !== undefined && MISSING_PKG_RE.test(candidate) ? candidate : undefined
}

/**
 * 对 pnpm/dsh 原始输出文本做六类归一解释。分类发生在任何文案改写之前；
 * 上层（事务/market）只消费 class + code 常量，永不 regex 原始输出。
 * registry 识别（ADR-0012 L2）同样只在此处发生：tail-800 截断可能吃掉特征串，
 * 因此必须在完整文本上判定后随结构化结果上交。
 */
export function classifyPnpmError(text: string): { class: PnpmOutcomeClass; code?: string; registry: PnpmRegistrySource } {
  const raw = String(text ?? '')
  const registry: PnpmRegistrySource = raw.includes('registry-direct.npmmirror.com') || raw.includes('registry.npmmirror.com')
    ? 'npmmirror'
    : raw.includes('registry.npmjs.org')
      ? 'npmjs'
      : null
  if (raw.includes(PNPM_OUTCOME_CODES.NO_MATCHING_VERSION)) {
    const missing = missingPackageOf(raw)
    return {
      class: 'retryable-lag',
      code: PNPM_OUTCOME_CODES.NO_MATCHING_VERSION,
      registry,
      ...(missing !== undefined ? { missingPackage: missing } : {}),
    }
  }
  if (raw.includes(PNPM_OUTCOME_CODES.CONFIG_MISMATCH)) {
    return { class: 'config-drift', code: PNPM_OUTCOME_CODES.CONFIG_MISMATCH, registry }
  }
  if (raw.includes(PNPM_OUTCOME_CODES.OUTDATED_LOCKFILE)) {
    return { class: 'config-drift', code: PNPM_OUTCOME_CODES.OUTDATED_LOCKFILE, registry }
  }
  if (raw.includes(PNPM_OUTCOME_CODES.UNUSED_PATCH)) {
    return { class: 'unused-patch', code: PNPM_OUTCOME_CODES.UNUSED_PATCH, registry }
  }
  if (isPrepareBlocked(raw)) return { class: 'needs-builds', registry }
  const m = /(ERR_PNPM_[A-Z0-9_]+)/.exec(raw)
  return { class: 'hard-fail', code: m?.[1], registry }
}

/** 统一的命令取消错误形态（runCommand 调用前已取消与运行中取消同款）。 */
function commandAbortError(): Error {
  const err = new Error('命令已取消')
  err.name = 'AbortError'
  return err
}

function truncateOutput(text: string): string {
  const raw = String(text ?? '')
  return raw.length <= 800 ? raw : raw.slice(-800)
}

export interface DshArgv {
  file: string
  args: string[]
  cwd: string | undefined
  viaShell: boolean
}

export interface RunCommandOptions {
  cwd?: string
  timeoutMs: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  viaShell?: boolean
  detached?: boolean
  onChunk?: (text: string) => void
  /** 停止子进程时 SIGTERM→SIGKILL 的升级宽限（毫秒）；默认 5000 */
  killGraceMs?: number
}

export function webProfileName(): string {
  return 'web'
}

export function isSafePluginTarget(target: string): boolean {
  return TARGET_RE.test(target)
}

export function nodeExecutable(argv0: string | undefined = process.argv0, execPath: string = process.execPath): string {
  if (argv0 !== undefined && argv0 !== '' && isAbsolute(argv0) && existsSync(argv0)) return argv0
  return execPath
}

/** 官方桌面载体（dshmarket #975 同款窄正则）：只认该 scoped 包的 cli.js，不接受任意叫 cli.js 的应用（防 PATH 遮蔽）。 */
const DESKTOP_CARRIER_RE = /[\\/]node_modules[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]cli\.js$/
/** 入口在 Electron asar 归档内：Electron fs shim 可读、OS 不能 chdir 进归档（dshmarket #1146）。 */
const ASAR_ENTRY_RE = /[\\/][^\\/]+\.asar[\\/]/i

export type DshLaunchSource = 'entry' | 'carrier' | 'path-fallback'

export interface DshLaunch {
  file: string
  args: string[]
  cwd: string | undefined
  viaShell: boolean
  source: DshLaunchSource
  entry: string | undefined
}

/**
 * launch 识别（ADR-0034，issue #65）：dshArgv 的超集——多带 source 溯源与原始 entry。
 * 三形态：entry（bin.js/bin.ts/dsh shim）、carrier（桌面载体 cli.js，cwd=undefined）、
 * path-fallback（PATH 上的 dsh）。载体/asar 命中时 cwd=undefined（子进程继承 launcher cwd）。
 */
export function resolveDshLaunch(input: {
  argv?: readonly string[]
  execArgv?: readonly string[]
  execPath?: string
  argv0?: string
  platform?: NodeJS.Platform
} = {}): DshLaunch {
  const argv = input.argv ?? process.argv
  const execArgv = input.execArgv ?? process.execArgv
  const execPath = input.execPath ?? process.execPath
  const argv0 = input.argv0 ?? process.argv0
  const platform = input.platform ?? process.platform
  const entry = argv[1]
  const carrier = entry !== undefined && DESKTOP_CARRIER_RE.test(entry)
  if (entry !== undefined && (carrier || /[\\/](?:bin\.(?:js|ts)|dsh)$/.test(entry))) {
    const abs = resolve(entry)
    const entryInAsar = ASAR_ENTRY_RE.test(abs)
    return {
      file: nodeExecutable(argv0, execPath),
      args: [...execArgv, abs],
      cwd: carrier || entryInAsar ? undefined : dirname(abs),
      viaShell: false,
      source: carrier ? 'carrier' : 'entry',
      entry,
    }
  }
  return { file: 'dsh', args: [], cwd: undefined, viaShell: platform === 'win32', source: 'path-fallback', entry }
}

/**
 * 回滚/重建 install 的 spawn 计划（issue #77）：win32 的 pnpm 是 npm 生成的 .cmd shim，
 * 裸 spawn（shell:false）不走 PATHEXT 解析 → 必然 ENOENT。viaShell 兜底与 launch 路径
 * path-fallback（resolveDshLaunch 的 `viaShell: platform === 'win32'`）同判据；经 shell 时
 * Node 不转义参数，--dir 路径含空格会被 cmd 分词——双引号包裹（Windows 文件名禁止双引号，
 * 路径不含引号；`%VAR%` 展开风险与 runDshPlugin 的 isCmdSafeProfileName 门同理，路径面
 * 暂无先例门，此处注释记录）。POSIX 全字段零漂移（不引号、viaShell false、detached true）。
 */
export function pnpmInstallSpawnPlan(
  profileDir: string,
  mode: 'frozen' | 'rebuild',
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[]; viaShell: boolean; detached: boolean } {
  const win32 = platform === 'win32'
  const dirArg = win32 ? `"${profileDir}"` : profileDir
  const flag = mode === 'frozen' ? '--frozen-lockfile' : '--no-frozen-lockfile'
  return { file: 'pnpm', args: ['--dir', dirArg, 'install', flag], viaShell: win32, detached: !win32 }
}

/** 宿主进程内时重入自身 entry（skillhub 同款）；否则退回 PATH 上的 dsh。 */
export function dshArgv(input: {
  argv?: readonly string[]
  execArgv?: readonly string[]
  execPath?: string
  argv0?: string
  platform?: NodeJS.Platform
} = {}): DshArgv {
  const launch = resolveDshLaunch(input)
  return { file: launch.file, args: launch.args, cwd: launch.cwd, viaShell: launch.viaShell }
}

/** pnpm 9 需要 -w 于 workspace 根；其他主版本在非 workspace 下拒绝 -w。 */
export function pluginArgsFor(profileDirectory: string, pluginArgs: readonly string[]): string[] {
  const args = [...pluginArgs]
  if (args[0] !== 'add' && args[0] !== 'remove') return args
  if (!existsSync(join(profileDirectory, 'pnpm-workspace.yaml'))) return args
  return [args[0], '-w', ...args.slice(1)]
}

/** add/remove/install 追加 ndjson reporter，供进度解析（人类回退行由 feeder 记录 lastLine）。 */
export function preparePluginArgs(profileDirectory: string, pluginArgs: readonly string[]): string[] {
  const args = pluginArgsFor(profileDirectory, pluginArgs)
  const command = args[0]
  if (command !== undefined && NDJSON_COMMANDS.has(command)) return [...args, '--reporter=ndjson']
  return args
}

export function isPrepareBlocked(text: string): boolean {
  return /needs to execute build scripts|allowBuilds|ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED|ERR_PNPM_IGNORED_BUILDS/i.test(text)
}

/**
 * 精确放行默认实现（ADR-0002；安全修订 sfind-5dbc…）：needs-builds 拦截后先读 pending 名单，
 * 只对调用方回显在 `approvedBuilds` 里的包名写 `allowBuilds.<name>: true`（逐项同意）；
 * 名单为空/不可读、或无任何获准项 → 零写盘返回 needsApproval（调用方以结构化
 * needsBuildApproval 结果收场）。**全量兜底 `dangerouslyAllowAllBuilds` 已退役**：不再自动写
 * 全局开关（旧行为会在 pending 不可读时永久关闭 pnpm 构建脚本闸门）。
 * 写入失败 throw（ladder 的 Y2 契约转换为 hard-fail 结果）。
 * 已知风险（不加锁）：官方 approveBuilds 前提是 caller 持 manifest 锁；dsh-m 只有
 * 进程内 FIFO，与官方 UI 并发安装时有低概率写竞态，相关整单失败走既有回滚语义。
 */
function writePreciseBuilds(profileDirectory: string, approvedBuilds?: readonly string[]): BuildApprovalDecision {
  const file = join(profileDirectory, 'pnpm-workspace.yaml')
  let yaml = ''
  try {
    yaml = readFileSync(file, 'utf8')
  } catch {
    /* 文件缺失 → pending 名单为空 → 走请示 */
  }
  const pending = readPendingBuilds(yaml)
  const approved = Array.isArray(approvedBuilds) ? approvedBuilds.filter((n): n is string => typeof n === 'string') : []
  const toWrite = pending.filter((name) => approved.includes(name))
  if (toWrite.length > 0) {
    mkdirSync(profileDirectory, { recursive: true })
    writeFileSync(file, applyPreciseBuilds(yaml, toWrite))
    return { approvals: toWrite, needsApproval: false, pendingBuilds: [] }
  }
  return { approvals: [], needsApproval: true, pendingBuilds: pending }
}

/**
 * 失败摘要：命令失败时从完整输出里提取可诊断的行，而不是盲取末尾。
 * 2026-09-05 实证（dsh-better-sidebar 安装失败）：pnpm ndjson 错误行 ~1.2KB，
 * 错误码/信息/hint 在行首，尾截 800 只剩纯栈帧——`ERR_PNPM_IGNORED_BUILDS`
 * 与 `node-pty` 关键字全部丢失，isPrepareBlocked 匹配不到，当时的
 * dangerouslyAllowAllBuilds 自愈重试（该兜底已退役，见 ADR-0002 修订节）从未触发，
 * 用户只看到一屏栈。
 * 优先级：ndjson 错误行（code — message — hint — resource — attempts）→ 含 ERR_ 码的行 + 尾部 → 纯尾部。
 */
export function errorDigest(out: string, maxChars = 800): string {
  const text = out.trim()
  if (text === '') return ''
  if (text.length <= maxChars) return text
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (!line.startsWith('{') || !line.includes('"level":"error"')) continue
    try {
      const doc = JSON.parse(line) as {
        code?: unknown
        hint?: unknown
        resource?: unknown
        attempts?: unknown
        err?: { message?: unknown; code?: unknown }
      }
      const code = typeof doc.code === 'string' && doc.code !== '' ? doc.code
        : typeof doc.err?.code === 'string' ? doc.err.code : null
      const message = typeof doc.err?.message === 'string' ? doc.err.message : null
      const hint = typeof doc.hint === 'string' ? doc.hint : null
      // 2026-11-30 dsh-ops 安装五连败（retro 第 4 项）：pnpm timeout 类失败的定位线索在
      // ndjson 顶层 resource（失败的 URL）与 attempts（重试次数）——message 只有一句裸
      // "The operation was aborted due to timeout"，不带两者时卡片无法一眼判因。
      const resource = typeof doc.resource === 'string' && doc.resource !== '' ? doc.resource : null
      const attempts = typeof doc.attempts === 'number' && doc.attempts > 0 ? `attempts:${doc.attempts}` : null
      const parts = [code, message, hint, resource, attempts].filter((p): p is string => p !== null && p !== '')
      if (parts.length > 0) return parts.join(' — ')
    } catch {
      /* 非 JSON 行，继续向前找 */
    }
  }
  const errCodeLines = lines.filter((l) => /ERR_[A-Z0-9_]+/.test(l)).slice(-5)
  if (errCodeLines.length > 0) {
    const digest = [...errCodeLines, text.slice(-maxChars)].join('\n').slice(-maxChars * 2)
    return digest
  }
  return text.slice(-maxChars)
}

/**
 * 停止宽限（毫秒）归一：允许显式 0（立即 SIGKILL）；负数/NaN/Infinity/垃圾值一律回落
 * 缺省。Y1（第四轮复审）：`Number(raw) || 5000` 会把 -1 当真值、把显式 0 吞成缺省。
 */
const KILL_GRACE_DEFAULT_MS = 5_000

function normalizeKillGrace(raw: unknown): number | null {
  const value = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}

export { normalizeKillGrace }

function killGraceDefault(): number {
  const raw = process.env.DSH_KILL_GRACE_MS
  if (raw === undefined || raw.trim() === '') return KILL_GRACE_DEFAULT_MS
  return normalizeKillGrace(raw) ?? KILL_GRACE_DEFAULT_MS
}

/** SIGKILL 后组存活轮询的硬上限（毫秒）：防 D 态进程导致永不 settle。 */
const GROUP_POLL_CAP_MS = 10_000

export async function runCommand(
  command: string,
  args: string[],
  options: RunCommandOptions,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    // R4a（终审复审）：AbortSignal 的事件不会对后注册的 listener 重放——调用前已取消的
    // signal 必须在 spawn 前拒绝，否则命令会完整执行副作用。检查与 listener 注册之间为
    // 同步代码，无交织窗口。
    if (options.signal?.aborted) {
      reject(commandAbortError())
      return
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env, CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: options.viaShell === true,
      detached: options.detached === true && process.platform !== 'win32',
    } satisfies SpawnOptions)
    let out = ''
    let settled = false
    let stopping = false
    let pendingError: Error | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let pollDeadline = 0
    // 组语义仅 POSIX + detached（child 是组长）才成立；Windows/非 detached 只保证 direct child
    const groupSupported = process.platform !== 'win32' && child.pid !== undefined
    const groupAlive = (): boolean => {
      if (!groupSupported) return false
      try {
        process.kill(-child.pid!, 0)
        return true
      } catch (err) {
        // ESRCH = 组不存在；EPERM 等保守视为仍存活
        return (err as NodeJS.ErrnoException).code !== 'ESRCH'
      }
    }
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      if (pollTimer !== undefined) clearTimeout(pollTimer)
      options.signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolvePromise(out)
    }
    const signalGroup = (sig: NodeJS.Signals) => {
      if (groupSupported) {
        try {
          process.kill(-child.pid!, sig)
          return
        } catch {
          /* fall through：组可能已消失 */
        }
      }
      try {
        child.kill(sig)
      } catch {
        /* already gone */
      }
    }
    const pollGroupGone = (): void => {
      if (settled) return
      // SIGKILL 已发：组消失（或超过轮询硬上限，防 D 态进程）才 settle
      if (!groupAlive() || Date.now() > pollDeadline) {
        finish(pendingError)
        return
      }
      pollTimer = setTimeout(pollGroupGone, 25)
    }
    /**
     * F1-R（第三轮复审）：停止协议以「进程组不存在」为 settle 前提——SIGTERM 进程组 →
     * 宽限后 SIGKILL → 轮询确认组消失。direct child 提前 close 不清除 kill 定时器
     * （同组后代可能仍忽略 SIGTERM 并写 profile）。
     */
    const stopChild = (err: Error) => {
      if (settled || stopping) return
      stopping = true
      pendingError = err
      signalGroup('SIGTERM')
      killTimer = setTimeout(() => {
        signalGroup('SIGKILL')
        pollDeadline = Date.now() + GROUP_POLL_CAP_MS
        pollGroupGone()
      }, normalizeKillGrace(options.killGraceMs) ?? killGraceDefault())
    }
    const timer = setTimeout(() => {
      stopChild(new Error(`命令超时 ${options.timeoutMs}ms`))
    }, options.timeoutMs)
    const onAbort = () => {
      stopChild(commandAbortError())
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      out = (out + text).slice(-256 * 1024)
      options.onChunk?.(text)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      out = (out + text).slice(-256 * 1024)
      options.onChunk?.(text)
    })
    child.on('error', (err) => {
      // F1-R：停止协议进行中，迟到的 error（如 kill 竞态）只作诊断，不得提前收口
      if (stopping) return
      finish(err)
    })
    child.on('close', (code) => {
      if (stopping) {
        // direct child close ≠ 进程组停止：组仍存活 → 保留 SIGKILL 定时器/轮询，不 settle
        if (groupAlive()) return
        finish(pendingError)
        return
      }
      if (code === 0) finish()
      else finish(new Error(`命令失败 (exit ${code}): ${errorDigest(out) || 'no output'}`))
    })
  })
}

export async function runDshPlugin(
  profile: string,
  pluginArgs: string[],
  deps: {
    runCommand?: typeof runCommand
    dshArgv?: typeof dshArgv
    /** 目标 profile 目录（ADR-0043 T4 必填；prepare 挂点读写 pnpm-workspace.yaml） */
    profileDir: string
    timeoutMs?: number
    signal?: AbortSignal
  },
): Promise<string> {
  // ADR-0030（issue #39）：守卫从「名字字面量必须是 web」放开为「名字可作安全路径段」——
  // 自定义 profile（如 --profile aqua）与官方 web 名同权；目录权威由 deps.profileDir 传入。
  if (!isDshProfileName(profile)) throw new Error(`拒绝不安全的 profile 名: ${profile}`)
  const target = pluginArgs[pluginArgs.length - 1] ?? ''
  if (!isSafePluginTarget(target)) throw fail('PACKUMENT_BAD_NAME', `拒绝不安全的安装目标: ${target}`)
  const argv = (deps.dshArgv ?? dshArgv)()
  // ADR-0030 收口（对齐 dsh-market runDshPlugin 的 isCmdSafeProfileName）：cmd.exe 兜底
  // 路径上名字含 %/&/^ 等会被展开或作元字符——结构化拒绝并指引（Node 直启不受限）。
  if (argv.viaShell && !isCmdSafeProfileName(profile)) {
    throw new Error(`profile 名 ${JSON.stringify(profile)} 无法安全通过 Windows cmd.exe 兜底路径；请经 Node 入口启动 DSH，或改用仅含字母/数字/空格/点/下划线/连字符的 profile 名`)
  }
  const prepared = preparePluginArgs(deps.profileDir, pluginArgs)
  const tracker = beginProgress(target)
  const feed = makeProgressFeeder(tracker)
  const run = deps.runCommand ?? runCommand
  try {
    return await run(argv.file, [...argv.args, 'plugin', '--profile', profile, ...prepared], {
      cwd: argv.cwd,
      timeoutMs: deps.timeoutMs ?? installTimeoutMs(),
      signal: deps.signal,
      env: { CI: 'true' },
      viaShell: argv.viaShell,
      detached: process.platform !== 'win32',
      onChunk: (text) => {
        feed(text)
        syncProgress(tracker)
      },
    })
  } catch (err) {
    // ADR-0034（issue #65）：spawn 级失败（Node 原始形态 `spawn <file> <ERRNO>`）补一行 launch 溯源，
    // 让「为什么落到 PATH 回退」现场自带答案；deps.dshArgv 注入 = 测试上下文，不增强（溯源行
    // 为 ASCII，不含 pnpm 分类标记词，classifyPnpmError/isPrepareBlocked 判读不受染）。
    if (deps.dshArgv === undefined && err instanceof Error && /^spawn .+ [A-Z][A-Z0-9]*$/.test(err.message)) {
      const launch = resolveDshLaunch()
      err.message += ` [dsh-m launch: source=${launch.source} entry=${launch.entry ?? '(none)'} file=${launch.file}]`
    }
    // 失败/超时时也把原因写入状态端点，轮询侧能看到错误终态
    const text = err instanceof Error ? err.message : String(err)
    if (progress.error === null) progress.error = text.slice(0, 800)
    throw err
  } finally {
    progress.active = false
  }
}

/**
 * 加装阶梯工厂（导出、可注入、可测试；生产与测试共用同一实现）。
 * 阶梯：add → prepare 被拦时按 approvedBuilds 逐项放行重试（未获同意 → 结构化请示，零写盘；
 * 安全修订 sfind-5dbc… 后全量兜底 dangerouslyAllowAllBuilds 退役）→
 * PUBLIC_HOIST_PATTERN_DIFF 时 `install --no-frozen-lockfile` 重建后重试 →
 * 耗尽归类返回。对**原始错误文本**分类；永不 throw，一律返回 RunnerOutcome。
 */
export function makeAddViaLadder(deps: {
  runDshPlugin: PluginRunner
  /** ADR-0030 / ADR-0043 T4：传给 dsh CLI 的 profile 名（必填；生产由 makeDshRunner 绑定真实名） */
  profile: string
  resolveBuilds?: (profileDirectory: string, approvedBuilds?: readonly string[]) => BuildApprovalDecision
  /** 安全修订 sfind-5dbc…：调用方已获用户确认的构建包名回显（原样回传 needsBuildApproval.pendingBuilds）；缺席 = 零写盘请示 */
  approvedBuilds?: readonly string[]
  /** ADR-0009：委派前治理（排除块规范形态）；缺省绑 exclude-governance 落盘封装 */
  govern?: (profileDirectory: string) => Promise<{ changed: boolean; mergedNames?: string[] }>
  /** ADR-0009：成功后登记（仅 npm 精确 spec 的窗口内目标）；缺省绑 exclude-governance 落盘封装 */
  register?: (profileDirectory: string, target: { pkg: string; version: string; previousVersion?: string }) => Promise<{ applied: boolean; form?: string }>
  /** ADR-0009：上一版本读取缝（测试；缺省 installed.ts 本地读，失败 → undefined） */
  installedVersion?: (profileDirectory: string, pkg: string) => Promise<string | undefined>
}): (source: string, profileDir: string, signal?: AbortSignal) => Promise<RunnerOutcome> {
  const run = deps.runDshPlugin
  const resolveBuilds = deps.resolveBuilds ?? writePreciseBuilds
  const opts = (signal?: AbortSignal) => (signal !== undefined ? { signal } : undefined)
  return async (source: string, profileDir: string, signal?: AbortSignal): Promise<RunnerOutcome> => {
    // ADR-0009 挂点1：委派前治理（fail-open）——已落盘的编辑以短语进 output（成功/失败都带）
    let governNote = ''
    try {
      const gov = await (deps.govern ?? governExcludeBlock)(profileDir)
      if (gov.changed && gov.mergedNames?.length) governNote = `；排除条目治理：合并 ${gov.mergedNames.join('、')}`
    } catch {
      // fail-open：治理失败不阻塞
    }
    // 登记原料：npm 精确 spec + 上一版本（本地读，失败 → undefined）
    const spec = parseNpmSpec(source)
    let previousVersion: string | undefined
    if (spec) {
      try {
        previousVersion = deps.installedVersion
          ? await deps.installedVersion(profileDir, spec.pkg)
          : (await listInstalledPlugins(profileDir)).items.find((it) => it.pkg === spec.pkg)?.version
      } catch {
        previousVersion = undefined
      }
    }
    let registerNote = ''
    const safeRegister = async (): Promise<void> => {
      if (!spec) return
      try {
        const reg = await (deps.register ?? registerExclusion)(profileDir, { ...spec, previousVersion })
        if (reg.applied && reg.form) registerNote = `；排除条目已登记 ${spec.pkg}@${spec.version}（${reg.form}）`
      } catch {
        // fail-open：登记失败不影响成功态
      }
    }
    const okOutcome = async (output: string, buildApprovals: string[] = [], fallbackAllBuilds = false): Promise<RunnerOutcome> => {
      await safeRegister()
      return { class: 'ok', output: truncateOutput(output + governNote + governRetryNote + registerNote), buildApprovals, fallbackAllBuilds }
    }
    const failOutcome = (text: string): RunnerOutcome => ({ ...classifyPnpmError(text), output: truncateOutput(text + governNote + governRetryNote) })
    // ADR-0009 挂点3：阶梯内每次真实 pnpm 命令统一包装——双码失败 → 治理 → changed 则
    // 重试该命令一次（布尔全局保证每次 ladder 调用至多一次；四个失败出口共用）。
    // 挂点3 已落盘的合并以短语并入 output（留痕契约含挂点3，与 hook1 短语去重）。
    let governedRetryUsed = false
    let governRetryNote = ''
    const attemptAdd = async (args: string[]): Promise<{ ok: true; output: string } | { ok: false; text: string }> => {
      try {
        return { ok: true, output: await run(deps.profile, args, opts(signal)) }
      } catch (err) {
        const text = errText(err)
        if (governedRetryUsed || !DUAL_CODE_RE.test(text)) return { ok: false, text }
        governedRetryUsed = true
        try {
          const gov = await (deps.govern ?? governExcludeBlock)(profileDir)
          if (!gov.changed) return { ok: false, text }
          if (gov.mergedNames?.length) {
            const note = `；排除条目治理：合并 ${gov.mergedNames.join('、')}`
            if (!governNote.includes(note)) governRetryNote = note
          }
        } catch {
          return { ok: false, text }
        }
        try {
          return { ok: true, output: await run(deps.profile, args, opts(signal)) }
        } catch (retryErr) {
          return { ok: false, text: errText(retryErr) }
        }
      }
    }
    const retryAfterPrepare = async (): Promise<RunnerOutcome> => {
      // Y2（终审复审）：放行写入本身失败也必须转换为结果，维持「永不 throw」契约
      let decision: BuildApprovalDecision
      try {
        decision = resolveBuilds(profileDir, deps.approvedBuilds)
      } catch (err) {
        const text = errText(err)
        return { class: 'hard-fail', output: truncateOutput(text + governNote + governRetryNote) }
      }
      // 安全修订（sfind-5dbc…）：未获逐项同意 → 零写盘 + 结构化请示，不再自动放行、
      // 更不落 dangerouslyAllowAllBuilds 全局开关；重试语义留给调用方确认后的下一轮。
      if (decision.needsApproval) {
        const listed = decision.pendingBuilds.length > 0
          ? `构建脚本被拦，等待逐项确认后重试：${decision.pendingBuilds.join('、')}`
          : '构建脚本被拦，且 pnpm 未留下待决名单（无法逐项放行；dsh-m 不做全量放行）'
        return {
          class: 'needs-builds',
          output: truncateOutput(listed + governNote + governRetryNote),
          buildApprovalNeeded: true,
          ...(decision.pendingBuilds.length > 0 ? { pendingBuilds: decision.pendingBuilds } : {}),
        }
      }
      const retried = await attemptAdd(['add', source])
      if (retried.ok) return okOutcome(retried.output, decision.approvals)
      return { ...classifyPnpmError(retried.text), output: truncateOutput(retried.text + governNote + governRetryNote) }
    }
    const first = await attemptAdd(['add', source])
    if (first.ok) return okOutcome(first.output)
    const text = first.text
    if (text.includes(PNPM_OUTCOME_CODES.PUBLIC_HOIST_PATTERN_DIFF)) {
      // 重建 install 自身也过锁文件校验：双码治理+重试同样适用（attemptAdd 包装）
      const rebuild = await attemptAdd(['install', '--no-frozen-lockfile'])
      if (!rebuild.ok) return failOutcome(rebuild.text)
      const second = await attemptAdd(['add', source])
      if (second.ok) return okOutcome(second.output)
      const retryText = second.text
      if (isPrepareBlocked(retryText)) return retryAfterPrepare()
      return failOutcome(retryText)
    }
    if (!isPrepareBlocked(text)) {
      return failOutcome(text)
    }
    return retryAfterPrepare()
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 卸载（转发 pnpm remove；调用方须先做 live-disable）。 */
export async function removeDshPlugin(
  pkg: string,
  deps: { runDshPlugin?: PluginRunner; profileDir: string; signal?: AbortSignal; profile: string },
): Promise<string> {
  if (!isSafePluginTarget(pkg)) throw fail('PACKUMENT_BAD_NAME', `无效插件包名: ${pkg}`)
  const run = deps.runDshPlugin ?? runDshPlugin
  return run(deps.profile, ['remove', pkg], { profileDir: deps.profileDir, signal: deps.signal })
}

// ---------- PnpmRunner 生产适配器（Task 2） ----------

/** 事务模块消费的四个 pnpm 操作；一律返回 RunnerOutcome，永不 throw。 */
export interface PnpmRunner {
  add(spec: string, signal?: AbortSignal): Promise<RunnerOutcome>
  remove(pkg: string, signal?: AbortSignal): Promise<RunnerOutcome>
  frozenInstall(signal?: AbortSignal): Promise<RunnerOutcome>
  rebuildInstall(signal?: AbortSignal): Promise<RunnerOutcome>
}

function rawOutcome(text: string): RunnerOutcome {
  const out = String(text ?? '')
  return { ...classifyPnpmError(out), output: out.length <= 800 ? out : out.slice(-800) }
}

/**
 * 生产 runner：add 走 makeAddViaLadder（prepare/hoist 在途自愈在 adapter 内耗尽）；
 * remove 包 removeDshPlugin（原始文本分类）；frozen/rebuild 直接 spawn pnpm。
 * 四操作统一收 signal；output 截 800。
 * ADR-0030：profileName 绑定真实 profile 名（缺省 web 零漂移）；deps.runDshPlugin
 * 为测试注入缝（生产用模块级 runDshPlugin）。
 */
export function makeDshRunner(
  profileDir: string,
  profileName: string,
  deps: { runDshPlugin?: PluginRunner; runCommand?: typeof runCommand; approvedBuilds?: readonly string[] } = {},
): PnpmRunner {
  // ADR-0043 T4：runDshPlugin 的 profileDir 必填后，生产缺省 runner 在本闭包绑定目录
  const runPlugin: PluginRunner = deps.runDshPlugin ?? ((profile, pluginArgs, options) =>
    runDshPlugin(profile, pluginArgs, { profileDir, ...(options?.signal !== undefined ? { signal: options.signal } : {}) }))
  const ladder = makeAddViaLadder({ runDshPlugin: runPlugin, profile: profileName, ...(deps.approvedBuilds !== undefined ? { approvedBuilds: deps.approvedBuilds } : {}) })
  return {
    async add(spec: string, signal?: AbortSignal): Promise<RunnerOutcome> {
      return ladder(spec, profileDir, signal)
    },
    async remove(pkg: string, signal?: AbortSignal): Promise<RunnerOutcome> {
      try {
        const output = await removeDshPlugin(pkg, { profileDir, signal, profile: profileName, runDshPlugin: runPlugin })
        return { class: 'ok', output: output.length <= 800 ? output : output.slice(-800) }
      } catch (err) {
        return rawOutcome(errText(err))
      }
    },
    async frozenInstall(signal?: AbortSignal): Promise<RunnerOutcome> {
      try {
        const plan = pnpmInstallSpawnPlan(profileDir, 'frozen')
        // F1-R：detached 使 pnpm（及其后代）进入独立进程组，abort/超时可整组终止
        //（win32 经 shell，无进程组语义，取消走 child.kill——与主链 win32 形态一致）
        const output = await (deps.runCommand ?? runCommand)(plan.file, plan.args, {
          timeoutMs: installTimeoutMs(),
          signal,
          viaShell: plan.viaShell,
          detached: plan.detached,
        })
        return { class: 'ok', output: output.length <= 800 ? output : output.slice(-800) }
      } catch (err) {
        return rawOutcome(errText(err))
      }
    },
    async rebuildInstall(signal?: AbortSignal): Promise<RunnerOutcome> {
      try {
        const plan = pnpmInstallSpawnPlan(profileDir, 'rebuild')
        const output = await (deps.runCommand ?? runCommand)(plan.file, plan.args, {
          timeoutMs: installTimeoutMs(),
          signal,
          viaShell: plan.viaShell,
          detached: plan.detached,
        })
        return { class: 'ok', output: output.length <= 800 ? output : output.slice(-800) }
      } catch (err) {
        return rawOutcome(errText(err))
      }
    },
  }
}
