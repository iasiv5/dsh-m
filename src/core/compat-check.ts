/**
 * 兼容预检（0.4.0，plan Task 6；语义对齐官方 evaluatePluginCompatibility——dsh-app-boot
 * src/plugin-compatibility.ts，源码在 app-boot 而非 plugin-manager 本体）：
 *
 * - **engines.dsh 存在时它单独决定**（peerDependencies 全部忽略——官方 unmetRequirements
 *   同款优先级，issue #126 实证：dsh-brief-sidebar 只声明 engines.dsh 被官方拒）；否则
 *   检 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` 键（issue #126 实证：dsh-connect-trae
 *   无 engines.dsh、8 个 dsh peers 被官方逐条拒）；
 * - `workspace:^` / `workspace:~` / `workspace:*` 视为当前运行时版本（workspace 依赖
 *   在发布时由运行时替换；engines.dsh 的 workspace: 形态官方视为不满足，semver 对非法
 *   range 返回 false 不抛）；
 * - 空 range 不满足（semver.satisfies('x', '') === true，须先判空——官方同款前置）；
 * - semver satisfies 带 includePrerelease（rc 生态必需；`<0.4.0-0` 类显式 prerelease 上界
 *   正确排除 0.4.0-alpha.1/rc.x，实测锚 tests/compat-check.test.mjs）；
 * - 运行时版本解析失败（null）→ 不拦（结果由调用方注明「未检」）；
 * - github 源不在此路径（无 packument），由 market 层提示 compatSkipped；
 * - 无豁免机制（grilling Q6 定稿）：确认/force 即通道。官方的精确版本豁免
 *   （`dsh plugin allow-version` 授予的 name@version→runtime 授权表）不在本预检内，
 *   也经 dsh-m 的 installBundle 投影不可达（issue #126 回装兜底的如实结论）。
 */
import { satisfies } from 'semver'
import { npmVersion } from './versions.js'
import { resolveDshVersion } from './dsh-version.js'

const WORKSPACE_SPECS = ['workspace:^', 'workspace:~', 'workspace:*']

export interface CompatIssue {
  pkg: string
  version: string
  runtimeVersion: string | null
  /** 不满足的 dsh 要求（键 = 'engines.dsh' 或 peer 包名，值 = 声明的 range） */
  peers: Record<string, string>
}

export class IncompatibleError extends Error {
  readonly issue: CompatIssue
  constructor(issue: CompatIssue) {
    super(`插件 ${issue.pkg}@${issue.version} 与 DSH ${issue.runtimeVersion} 不兼容（requirements: ${JSON.stringify(issue.peers)}）`)
    this.issue = issue
  }
}

/**
 * 纯函数：peers 中不满足运行时版本的 dsh 系键（空对象 = 兼容）。
 * 非法 range 按 semver 口径返回不满足（semver 对非法 range 返回 false 不抛）。
 */
export function evaluatePeers(peers: Record<string, string>, runtimeVersion: string): Record<string, string> {
  const failing: Record<string, string> = {}
  for (const [name, range] of Object.entries(peers)) {
    if (typeof range !== 'string') continue
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
    const requirement = WORKSPACE_SPECS.includes(range) ? runtimeVersion : range
    if (requirement.trim() === '' || !satisfies(runtimeVersion, requirement, { includePrerelease: true })) {
      failing[name] = range
    }
  }
  return failing
}

/**
 * dsh 兼容判定原子（issue #126：读侧/写侧共用的官方口径单一产地）。
 * manifest 形态 = npm 元数据的 engines + peerDependencies 两键（engines.dsh 取字符串，
 * peers 取键值对）；engines.dsh 存在 → 单独决定；否则 dsh 系 peers 全检。
 * 返回不满足要求表（空对象 = 兼容）；engines.dsh 非字符串按官方 malformed 口径抛错
 * （读侧判定点自行 fail-open，写路径由官方校验兜底）。
 */
export function evaluateDshCompat(
  manifest: { engines?: unknown; peers?: Record<string, string> },
  runtimeVersion: string,
): Record<string, string> {
  const engines = manifest.engines !== null && typeof manifest.engines === 'object' && !Array.isArray(manifest.engines)
    ? manifest.engines as Record<string, unknown>
    : {}
  if (Object.hasOwn(engines, 'dsh')) {
    const range = engines.dsh
    if (typeof range !== 'string') throw new Error('Plugin manifest engines.dsh must be a string')
    if (range.trim() === '' || !satisfies(runtimeVersion, range, { includePrerelease: true })) {
      return { 'engines.dsh': range }
    }
    return {}
  }
  return evaluatePeers(manifest.peers ?? {}, runtimeVersion)
}

export interface PrecheckOptions {
  timeoutMs: number
  signal?: AbortSignal
  /** 运行时版本注入（测试用）；缺省 = resolveDshVersion()（进程内缓存） */
  runtimeVersion?: string | null
  /** 版本元数据读取注入（测试用）；缺省 = npmVersion */
  fetchVersion?: typeof npmVersion
}

/**
 * npm 源预检：拉该精确版本的 engines.dsh + peerDependencies 与运行时版本比对
 * （issue #126：precheck 升级为 evaluateDshCompat 全口径——此前只检 peers，
 * engines.dsh-only 候选如 dsh-brief-sidebar@0.9.90 漏拦）。
 * 返回 null = 兼容或无法判定（runtime 解析失败 → 不拦）。
 */
export async function precheckNpmCompat(
  pkg: string,
  version: string,
  opts: PrecheckOptions,
): Promise<CompatIssue | null> {
  const runtime = opts.runtimeVersion !== undefined ? opts.runtimeVersion : await resolveDshVersion()
  if (runtime === null || runtime === '') return null
  const fetchVersion = opts.fetchVersion ?? npmVersion
  const meta = await fetchVersion(pkg, version, opts.timeoutMs, opts.signal)
  // npmVersion 的 enginesDsh 是提取后的 dsh 值（字符串/缺席）——重组回官方 manifest 的 engines 形态；
  // 缺席时不产生 dsh 键（engines 未声明 → 让位给 peers 判定）
  const engines = typeof meta.enginesDsh === 'string' ? { dsh: meta.enginesDsh } : undefined
  const failing = evaluateDshCompat({ engines, peers: meta.peers }, runtime)
  if (Object.keys(failing).length === 0) return null
  return { pkg, version, runtimeVersion: runtime, peers: failing }
}
