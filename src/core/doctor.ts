/**
 * 体检（Doctor，ADR-0010）：对单个 profile 的只读健康检查。
 *
 * 纪律（照 dsh-market check.ts 学习所得，详见对比报告 §4）：
 * - 纯文件系统分析：无进程派生、无网络请求、无文件写入/删除——任意时刻可安全调用。
 *   版本解析只用 readLauncherPackageVersion 纯 FS 通路；resolveDshVersion 的
 *   spawn `dsh --version` 回退为 doctor 禁区（CLI 下解析为 null 即降级，绝不 spawn）。
 * - 三级严重度：error（断链或必然阻断启动）/ warning（确认异常但不阻止启动）/
 *   结构化清单（只列不警，零告警渲染）；unknown≠broken——看不见的对象显式标
 *   unknown 并沉默，不推断为损坏。
 * - 每条 error/warning 必须含三要素：发生了什么（title）/ 为什么（detail）/ 现在怎么办（hint）。
 * - 密钥红线：绝不读取或转储 cordis.patch.yml 等含密钥配置文件内容；报告只含
 *   包名、路径、版本号等结构化事实（链接目标目录 package.json 的 version 字段
 *   属包元数据，不在禁令内）。
 * - 修复责任外移：doctor 永不写不删，修复建议以文字形态给出（ADR-0010 决定 5）。
 */
import { readdir, readFile, lstat, stat, readlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { satisfies, validRange } from 'semver'
import { dshHome } from './env.js'
import { parseLockfile } from './lockfile.js'
import { readProfileDeps, resolvePluginDir, readPkgJson } from './installed.js'
import { parseExcludeBlock } from './exclude-governance.js'

// ---------- 报告类型（Task 1 契约；schema 版本化，后续检查项扩展 finding 枚举不破坏消费方） ----------

export type Severity = 'error' | 'warning'

export interface DoctorFinding {
  check: 'farm-liveness' | 'residue' | 'account-reality' | 'meta' | 'install-restorability' | 'exclude-block'
  severity: Severity
  /**
   * #104 Batch 2（ADR-0042 决策 6）：结构化 DOCTOR_* 码（SCREAMING_UPPER，闭集 4 码）。
   * 纯超集键——title/detail/hint 原文恒不改字；CLI 面渲染原文零变化，面板/外部消费方
   * 可按码做本地化词典模板（{detail} 嵌原文），未知/缺席码回退原文。
   */
  code?: string
  /** 发生了什么（含包名/路径等结构化事实） */
  title: string
  /** 为什么这是问题 */
  detail: string
  /** 现在怎么办（只给建议，doctor 不代执行） */
  hint: string
}

export interface FarmLinkItem {
  /** 完整包名（含 @scope 前缀；顶层无 scope 包即裸名）。 */
  name: string
  target: string
  state: 'dangling' | 'stale-target' | 'healthy'
  targetVersion: string | null
}

export interface ResidueItem {
  kind: 'no-manifest' | 'empty-scope' | 'tmp-dir' | 'bak-file'
  path: string
  note: string | null
}

export interface AccountItem {
  name: string
  pin: string | null
  installed: string | null
  lockfile: string | null
  consistent: boolean
}

export interface DoctorReport {
  schema: 'dsh-m/doctor/v1'
  profileDir: string
  layout: 'hoisted' | 'isolated' | 'unknown'
  /** 调用方解析的 DSH 运行时版本（method 通路宿主内可得；CLI 通路可能为 null → stale 判定降级） */
  runtimeVersion: string | null
  scannedAt: string
  summary: {
    errors: number
    warnings: number
    farmChecked: number
    farmDangling: number
    farmStale: number
    residueCount: number
    accountChecked: number
    accountMismatched: number
    /** unknown≠broken：聚合呈现的「看不懂/没扫到」事实（聚合计数+代表例，不逐条刷屏） */
    unknowns: string[]
    /**
     * #104 Batch 2（ADR-0042 决策 6）：unknowns 的平行结构化码（可选，仅在 unknowns 非空时在场；
     * 与 unknowns 逐索引对齐、同序同长）。unknowns 原文恒不改字；消费方按 unknownCodes[i] 查
     * DOCTOR_* 词典，缺席/未知码回退 unknowns[i] 原文。
     */
    unknownCodes?: string[]
  }
  farm: FarmLinkItem[]
  residue: ResidueItem[]
  account: AccountItem[]
  findings: DoctorFinding[]
  /** 双市场并存事实（信息级，不产生 finding）：dsh-m 与 dshmarket 同时在 dependencies */
  dualMarket: string[] | null
}

// ---------- 布局探测（Task 1） ----------

/**
 * 判据与优先级（评审 R1.1 定案）：**workspace 声明优先**——pnpm-workspace.yaml 声明
 * `nodeLinker: hoisted` 即判 hoisted，残留的 `.pnpm` 目录（如仅含 lock.yaml 的本机
 * 实况形态）不推翻声明；isolated = 无 hoisted 声明且 `node_modules/.pnpm` 存在且
 * **含包目录**（仅 lock.yaml 的残留形态不算）；其余 unknown。
 * 任何读取/解析失败都走 unknown 分支，不抛异常（unknown≠broken）。
 */
export async function detectLayout(profileDir: string): Promise<'hoisted' | 'isolated' | 'unknown'> {
  const root = resolve(profileDir)
  let wsText: string | null = null
  try {
    wsText = await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    wsText = null
  }
  if (wsText !== null) {
    try {
      const doc = parseDocument(wsText)
      const nodeLinker = doc.getIn(['nodeLinker'], true)
      if (nodeLinker && typeof nodeLinker.toString === 'function' && nodeLinker.toString() === 'hoisted') {
        return 'hoisted'
      }
    } catch {
      /* 坏 YAML 不构成任何判据，落 .pnpm 存在性判定 */
    }
  }
  let entries: string[]
  try {
    entries = await readdir(join(root, 'node_modules', '.pnpm'))
  } catch {
    return 'unknown'
  }
  const hasPackageDir = entries.some((e) => !e.startsWith('.') && e !== 'lock.yaml')
  return hasPackageDir ? 'isolated' : 'unknown'
}

// ---------- 农场测活（Task 2，know-how 014 的工具化） ----------

/** pnpm 虚拟店目录名里的版本段：`@deepseek-ai+<pkg>@<ver>_<hash>`（targetVersion 第一级提取）。 */
const STORE_VERSION_RE = /@deepseek-ai\+[^/\\]+@([^_/\\]+)_[0-9a-f]+(?:[\\/]|$)/

/** dsh 伞包：其版本即 DSH 运行时版本，是唯一可与 runtimeVersion 比较的农场成员。 */
const DSH_UMBRELLA = '@deepseek-ai/dsh'

/** 祖先链向上遍历的最大层数（防御病态深路径）。 */
const MAX_ANCESTOR_LEVELS = 16

async function existsDir(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true // stat 成功解析即存在（文件或目录皆算存活目标）
  } catch {
    return false
  }
}

/** 从 targetDir 的 package.json 读 version（targetVersion 第二级提取；失败返回 null 不抛）。 */
async function readTargetPkgVersion(targetDir: string): Promise<string | null> {
  try {
    const raw = JSON.parse(await readFile(join(targetDir, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof raw?.version === 'string' && raw.version ? raw.version : null
  } catch {
    return null
  }
}

/**
 * 农场测活：遍历 profile 可见范围内**全部作用域**（`@scope/*` 与顶层裸名）的符号链接，
 * 判定悬空 / 指向旧运行时 store / 健康。
 *
 * - 遍历规则（评审 R1.2 定案 + 2026-12-15 全作用域扩面）：从 profileDir 逐级向上至
 *   DSH_HOME 边界，扫描每级 node_modules 顶层与全部 @scope 子目录——本机实况农场在
 *   profile **父目录**的共享 hoisted 店，
 *   不得以「工作区根」为限（否则 0 命中空转——该「farmChecked=0 回炉」判定仅适用于
 *   存在符号链农场的形态；物化布局（典型 desktop）0 为常态，ADR-0011）。
 *   单扫 @deepseek-ai 的旧形态会漏整个第三方传递依赖层：rc.2 升级轮实证 195 条第三方
 *   悬空完全隐形（know-how 060 §13），故扩为全作用域；stale-target 判定仍只对 dsh 伞包生效。
 * - stale 判定只对 dsh 伞包生效：lockstep 店内各核心包（cordis 4.x、dsh-tools 0.1.x…）
 *   与运行时版本**不在同一命名空间**，逐包比较会把 cordis@4.0.1 误标 stale——误报纪律
 *   （健康档误报代价 > 漏报）禁止；其余包 targetVersion 仅作信息呈现。stale-target 只进
 *   farm 清单不产生 finding（提示级，ADR-0010 决定 4）。
 * - runtimeVersion 为 null（CLI 通路纯 FS 解析不可得，绝不 spawn）→ 全部不判 stale、
 *   unknowns 记一条聚合降级说明（unknown≠broken，评审 R1.3）。
 * - targetVersion 两级提取（评审 R1.4）：目录名版本段优先 → 目标 package.json version；
 *   两级皆失败置 null 并聚合计入 unknowns。
 */
export async function analyzeFarm(
  profileDir: string,
  layout: 'hoisted' | 'isolated' | 'unknown',
  runtimeVersion: string | null,
): Promise<{ farm: FarmLinkItem[]; findings: DoctorFinding[]; unknowns: string[]; unknownCodes: string[] }> {
  const farm: FarmLinkItem[] = []
  const findings: DoctorFinding[] = []
  const unknowns: string[] = []
  const unknownCodes: string[] = []
  let unresolvedVersionCount = 0

  // 祖先链层级收集：profileDir 起向上，含 DSH_HOME 边界（boundary 是祖先时）；越界或到根即止。
  // 边界不可达的说明（执行评审 E1.6）：两生产通路的 profileDir 恒在 dshHome() 之下
  // （CLI=env.ts webProfileDir()、method=host ctx.profile.dir，均无用户可控的目录入参），
  // boundary 不可达仅限误用场景；此时上行至根由 MAX_ANCESTOR_LEVELS=16 有界兜底，
  // 不会无限扫描，也不存在「止于起点」会误伤的合法非 DSH_HOME 用例（当前不存在该通路）。
  const boundary = resolve(dshHome())
  const levels: string[] = []
  let cur = resolve(profileDir)
  for (let i = 0; i < MAX_ANCESTOR_LEVELS; i++) {
    levels.push(cur)
    if (cur === boundary) break
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }

  for (const level of levels) {
    const nmDir = join(level, 'node_modules')
    let nmEntries: import('node:fs').Dirent[]
    try {
      nmEntries = await readdir(nmDir, { withFileTypes: true })
    } catch {
      continue // 该级无 node_modules，静默跳过（不是每一级都有）
    }
    const links: { linkPath: string; fullName: string }[] = []
    for (const ent of nmEntries) {
      if (ent.name.startsWith('.')) continue
      if (ent.isDirectory() && ent.name.startsWith('@')) {
        let subs: string[]
        try {
          subs = await readdir(join(nmDir, ent.name))
        } catch {
          continue
        }
        for (const sub of subs) {
          if (sub.startsWith('.')) continue
          links.push({ linkPath: join(nmDir, ent.name, sub), fullName: `${ent.name}/${sub}` })
        }
      } else {
        links.push({ linkPath: join(nmDir, ent.name), fullName: ent.name })
      }
    }
    for (const { linkPath, fullName } of links) {
      let isSymlink = false
      try {
        isSymlink = (await lstat(linkPath)).isSymbolicLink()
      } catch {
        continue
      }
      if (!isSymlink) continue // 农场只关心符号链接；真实目录是物化安装，不在测活范围
      const target = await readlinkSafe(linkPath)
      if (target === null) {
        // readlink 失败：链接本身不可读——按 unknown 计，不猜
        unresolvedVersionCount += 1
        farm.push({ name: fullName, target: linkPath, state: 'healthy', targetVersion: null })
        continue
      }
      const resolvedTarget = resolve(dirname(linkPath), target)
      const alive = await existsDir(resolvedTarget)
      // targetVersion 两级提取
      let targetVersion: string | null = null
      const m = STORE_VERSION_RE.exec(resolvedTarget)
      if (m) targetVersion = m[1]
      if (targetVersion === null) targetVersion = await readTargetPkgVersion(resolvedTarget)
      if (targetVersion === null) unresolvedVersionCount += 1

      let state: FarmLinkItem['state'] = 'healthy'
      if (!alive) {
        state = 'dangling'
      } else if (
        runtimeVersion !== null &&
        targetVersion !== null &&
        fullName === DSH_UMBRELLA &&
        targetVersion !== runtimeVersion
      ) {
        state = 'stale-target'
      }
      farm.push({ name: fullName, target: resolvedTarget, state, targetVersion })
      if (state === 'dangling') {
        findings.push({
          check: 'farm-liveness',
          severity: 'error',
          code: 'DOCTOR_FARM_LINK_DANGLING',
          title: `${fullName} 符号链接悬空`,
          detail: `指向 ${resolvedTarget}，目标不存在（DSH 升级后旧 store 目录被拆的 know-how 014 形态；本链接已不能引导任何加载）`,
          hint: '重装该包（dshm upgrade / install），或按 know-how 014 的 heal 流程重指向新 store；体检不代执行',
        })
      }
    }
  }

  if (runtimeVersion === null) {
    unknowns.push('运行时版本未解析（纯 FS 通路不可得，绝不 spawn）——stale 判定整体降级为 unknown')
    unknownCodes.push('DOCTOR_RUNTIME_VERSION_UNRESOLVED')
  }
  if (unresolvedVersionCount > 0) {
    unknowns.push(`${unresolvedVersionCount} 条链接目标版本无法解析（目录名无版本段且目标 package.json 不可读），详见 farm 清单`)
    unknownCodes.push('DOCTOR_TARGET_VERSION_UNRESOLVED')
  }
  return { farm, findings, unknowns, unknownCodes }
}

/** readlink 包装：失败返回 null（不抛）。 */
async function readlinkSafe(linkPath: string): Promise<string | null> {
  try {
    return await readlink(linkPath)
  } catch {
    return null
  }
}

// ---------- 残留物清点（Task 3，#663「可见而非清理」纪律） ----------

/** pnpm 暂存目录形态：`<name>_tmp_<pid>_<n>`（中断的更新留下的）。 */
const TMP_DIR_RE = /^(.+)_tmp_\d+_\w+$/

/** profile 根备份文件形态：`*.bak-*`（本机实况 12 个累积）。 */
const BAK_FILE_RE = /\.bak-/

/**
 * 残留物清点：四类全部**结构化清单、零告警**（不产生任何 DoctorFinding——残留是
 * 历史形态不是故障，告警只会训练用户无视清单；且删除正是常被进程句柄拒绝的操作，
 * doctor 只清点不删除，ADR-0010 决定 5）。
 *
 * - `no-manifest` / `empty-scope`：node_modules 顶层（非点前缀）。空 scope 独立分类
 *   不并入 no-manifest（本机实况 8 个；dsh-market 扫描器曾把它们误报 incomplete-package）。
 * - `tmp-dir`：node_modules 顶层 + isolated 布局另扫 `.pnpm` 顶层**一层**（照 check.ts
 *   有界策略不递归全店）。注意 .pnpm 内正常 store 目录（`foo@1.0.0`）本来就没有根级
 *   package.json——no-manifest 检查绝不扫进 .pnpm，否则全店误报。
 * - hoisted 布局不做 .pnpm 扫描，unknowns 记中性事实（本机 hoisted 下存在仅含
 *   lock.yaml 的残留 .pnpm 目录属正常并存形态，不告警——评审 R1.9）。
 * - `bak-file`：profile 根一层 `*.bak-*`（mtime 入 note）。
 */
export async function listResidue(
  profileDir: string,
  layout: 'hoisted' | 'isolated' | 'unknown',
): Promise<{ residue: ResidueItem[]; unknowns: string[]; unknownCodes: string[] }> {
  const residue: ResidueItem[] = []
  const unknowns: string[] = []
  const unknownCodes: string[] = []
  const root = resolve(profileDir)
  const nm = join(root, 'node_modules')

  let top: string[] = []
  try {
    top = await readdir(nm)
  } catch {
    top = [] // 无 node_modules → 无残留可清点（不算 unknown）
  }
  for (const name of top) {
    if (name.startsWith('.')) continue
    if (TMP_DIR_RE.test(name)) {
      residue.push({ kind: 'tmp-dir', path: join(nm, name), note: null })
      continue
    }
    const entryPath = join(nm, name)
    let isDir = false
    try {
      isDir = (await stat(entryPath)).isDirectory()
    } catch {
      continue
    }
    if (!isDir) continue
    if (name.startsWith('@')) {
      let inner: string[]
      try {
        inner = await readdir(entryPath)
      } catch {
        continue
      }
      if (inner.length === 0) residue.push({ kind: 'empty-scope', path: entryPath, note: null })
      continue
    }
    try {
      await stat(join(entryPath, 'package.json'))
    } catch {
      residue.push({ kind: 'no-manifest', path: entryPath, note: null })
    }
  }

  if (layout === 'isolated') {
    let pnpmEntries: string[] = []
    try {
      pnpmEntries = await readdir(join(nm, '.pnpm'))
    } catch {
      pnpmEntries = []
    }
    for (const name of pnpmEntries) {
      if (TMP_DIR_RE.test(name)) {
        residue.push({ kind: 'tmp-dir', path: join(nm, '.pnpm', name), note: null })
      }
    }
  } else if (layout === 'hoisted') {
    unknowns.push('hoisted 布局不扫 .pnpm 店（仅含 lock.yaml 的残留 .pnpm 目录属正常并存形态，不告警）')
    unknownCodes.push('DOCTOR_RESIDUE_SCAN_HOISTED_SKIP')
  } else {
    unknowns.push('布局未知，未扫 .pnpm 店')
    unknownCodes.push('DOCTOR_RESIDUE_SCAN_UNKNOWN_SKIP')
  }

  let rootEntries: string[] = []
  try {
    rootEntries = await readdir(root)
  } catch {
    rootEntries = []
  }
  for (const name of rootEntries) {
    if (!BAK_FILE_RE.test(name)) continue
    const filePath = join(root, name)
    try {
      const s = await stat(filePath)
      if (!s.isFile()) continue
      residue.push({ kind: 'bak-file', path: filePath, note: `mtime: ${s.mtime.toISOString()}` })
    } catch {
      continue
    }
  }

  return { residue, unknowns, unknownCodes }
}

// ---------- 账实一致（Task 4，know-how 023 §6.2「账实分裂」的工具化） ----------

/** lockfile importers 最小解析结果：包名 → 解析版本。unsupported = lockfileVersion 非 9.x（不猜）。 */
interface LockImporters {
  map: Map<string, string>
  supported: boolean
}

/**
 * lockfile importers 账实观测（ADR-0037 T7：yaml 解析收敛到锁档观测 view，评审 R1.8 的
 * 「仓内无可复用解析导出」自此消解）。仅认 lockfileVersion 9.x 实测形状
 * `importers.'.'.dependencies.{specifier,version}`；其他版本 supported:false（全 null，
 * unknown≠broken 不猜）。yaml 硬错误 → view 返回 null → supported:false（fail-closed 同判）。
 */
async function readLockImporters(lockPath: string): Promise<LockImporters> {
  let text: string
  try {
    text = await readFile(lockPath, 'utf8')
  } catch {
    return { map: new Map(), supported: false } // 无 lockfile → 全 null（unknown≠broken）
  }
  const view = parseLockfile(text)
  if (view.lockfileVersion === null || !view.lockfileVersion.startsWith('9.')) {
    return { map: new Map(), supported: false }
  }
  const map = view.importersRootDependencies()
  if (map === null) return { map: new Map(), supported: false }
  return { map, supported: true }
}

/** semver.satisfies 安全包装：任一侧非法（dist-tag / workspace 协议等）→ null（不可判定，不猜）。 */
function satisfiesSafe(version: string, range: string): boolean | null {
  // issue #44 缺陷 B（spec 侧门，2026-11-04）：semver 7.8.5 的 satisfies 对非法 range 返回
  // false 而非 throw（catch 臂从不触发），git:/git+:/tarball URL/dist-tag pin 会被误判不一致。
  // validRange 前置门让实现兑现本注释承诺的「任一侧非法 → null」契约。
  if (validRange(range) === null) return null
  try {
    return satisfies(version, range) ?? null
  } catch {
    return null
  }
}

/**
 * 账实一致：对 profile 每个依赖核对三处记账——package.json pin / node_modules 实装 /
 * pnpm-lock 解析。不一致 = warning（确认异常但不阻止启动，ADR-0010 决定 4）。
 * - pin 含 range 按 semver 范围判定，不做字串相等；
 * - lockfile 解析不出（无记录 / 非 9.x / 无 lockfile）置 null 且**不计为不一致**（unknown≠broken）；
 * - `link:` 依赖：pin 记原文、installed 取 link 目标 package.json version、lockfile 置 null，
 *   一致性 = 目标可读（不比较 pin 文本与版本号）。
 */
export async function checkAccount(profileDir: string): Promise<{ account: AccountItem[]; findings: DoctorFinding[] }> {
  const root = resolve(profileDir)
  const deps = await readProfileDeps(root)
  const lock = await readLockImporters(join(root, 'pnpm-lock.yaml'))
  const account: AccountItem[] = []
  const findings: DoctorFinding[] = []
  for (const name of Object.keys(deps).sort()) {
    const spec = deps[name]
    const isLink = spec.startsWith('link:')
    const dir = resolvePluginDir(root, name, spec)
    let installed: string | null = null
    if (dir) {
      const pkg = await readPkgJson(dir)
      const v = pkg?.version
      if (typeof v === 'string' && v) installed = v
    }
    const lockfile = !isLink ? lock.map.get(name) ?? null : null
    let consistent = true
    if (isLink) {
      consistent = installed !== null
    } else if (installed === null) {
      consistent = false // pin 在而实装缺失（物化不完整）
    } else {
      const pinOk = satisfiesSafe(installed, spec)
      if (pinOk === false) consistent = false
      // issue #44 缺陷 B（值侧门，2026-11-04）：lock 值非 semver 形态（git/patch/tarball URL）
      // 不比对——unknown≠broken 同契约；spec 形态判定已有 parseSpecSource（installed.ts），
      // 此处按值形态门覆盖其超集。lockfile 字段仍推送观测值（证据保真）。
      const lockComparable = lockfile !== null && /^\d+\.\d+\.\d+/.test(lockfile)
      if (lockComparable && lockfile !== installed) consistent = false
    }
    account.push({ name, pin: spec, installed, lockfile, consistent })
    if (!consistent) {
      findings.push({
        check: 'account-reality',
        severity: 'warning',
        code: 'DOCTOR_ACCOUNT_MISMATCH',
        title: `${name} 账实分裂`,
        detail: `pin=${spec} · 实装=${installed ?? '缺失'} · lock=${lockfile ?? '—'}（know-how 023 §6.2 形态：pnpm 非零退出可拦住 pin 写入，三处记账从此各说各话）`,
        hint: '核验最近一次升级/安装事务的结果，或按 know-how 023 §6.2 处置；体检不代执行',
      })
    }
    // 0.12.16 retro（issue #57 升级实录）：file:/本地路径登记，lock 无 integrity，
    // 后续 CLI/面板升级会被装后守卫 manual_required 拦截（无法自动回退）。提示级暴露 +
    // 给出官方通道就地改装姿势（dsh plugin --profile add --registry，2026-11-12 实机验证）。
    // git / codeload tarball 形态不在此列——它们走 github 阶梯重锁 HEAD，有自己的升级路径。
    const nonRegistry =
      spec.startsWith('file:') || spec.startsWith('/') || spec.startsWith('./') || spec.startsWith('../')
    if (nonRegistry) {
      findings.push({
        check: 'install-restorability',
        severity: 'warning',
        code: 'DOCTOR_INSTALL_SOURCE_NON_REGISTRY',
        title: `${name} 非 registry 来源登记`,
        detail: `pin=${spec}（sourceKind=other）· 升级/自升级将被装后守卫 manual_required 拦截（lock 无 integrity，无法自动回退）`,
        hint: `官方通道就地改装：dsh plugin --profile ${basename(root)} add ${name}@<已装版本> --registry=https://registry.npmjs.org/（不卸载、无空窗，恢复 registry integrity）`,
      })
    }
  }
  return { account, findings }
}

// ---------- 排除块死规则（ADR-0009 首条规则生效；retro 2026-11-30 dshmarket 重复条目实录） ----------

/** pnpm-workspace.yaml 排除块同名重复＝同名后续规则恒死（首条规则生效）→ warning；缺席/不可读 fail-open。 */
async function checkExcludeBlock(root: string): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = []
  let yaml: string
  try {
    yaml = await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8')
  } catch {
    return findings
  }
  const parsed = parseExcludeBlock(yaml)
  if (parsed.kind !== 'ok') return findings
  const byName = new Map<string, string[]>()
  for (const e of parsed.entries) {
    const list = byName.get(e.name) ?? []
    list.push(e.raw.trim())
    byName.set(e.name, list)
  }
  for (const [name, rules] of byName) {
    if (rules.length < 2) continue
    findings.push({
      check: 'exclude-block',
      severity: 'warning',
      code: 'DOCTOR_EXCLUDE_RULES_DUPLICATED',
      title: `排除块同名重复：${name}（${rules.length} 条，后续规则恒死）`,
      detail: `pnpm 每包名只认第一条排除规则（首条规则生效，dshmarket #732 实证），同名后续规则不参与判定：${rules.join('  ⏐  ')}`,
      hint: '合并为每包一条版本并集复合（dsh-m 委派安装会自动治理合并，ADR-0009）；doctor 不代执行',
    })
  }
  return findings
}

// ---------- 聚合（Task 5） ----------

/**
 * 体检聚合：四项检查（farm/residue/account/排除块）+ 双市场信息级事实 → DoctorReport。
 * runtimeVersion 由调用方注入（method 通路宿主内纯 FS 可得；CLI 通路 null 即降级），
 * 原样透传进报告——两通路差异如实可见。布局 unknown 时显式标注扫描受限（不冒充健康）。
 */
export async function runDoctor(profileDir: string, runtimeVersion: string | null): Promise<DoctorReport> {
  const root = resolve(profileDir)
  const layout = await detectLayout(root)
  const farmR = await analyzeFarm(root, layout, runtimeVersion)
  const residueR = await listResidue(root, layout)
  const accountR = await checkAccount(root)

  // #104 Batch 2（ADR-0042 决策 6）：unknowns 与 unknownCodes 平行数组逐索引对齐（同序同长）——
  // unshift 的「布局未知」两数组同刀前置，对齐契约由测试钉住。
  const unknowns = [...farmR.unknowns, ...residueR.unknowns]
  const unknownCodes = [...farmR.unknownCodes, ...residueR.unknownCodes]
  if (layout === 'unknown') {
    unknowns.unshift('布局未知——扫描范围受限（unknown≠broken，不冒充健康）')
    unknownCodes.unshift('DOCTOR_LAYOUT_SCAN_LIMITED')
  }

  const deps = await readProfileDeps(root)
  const dualMarket =
    Object.hasOwn(deps, 'dsh-m') && Object.hasOwn(deps, 'dshmarket') ? ['dsh-m', 'dshmarket'] : null

  const excludeFindings = await checkExcludeBlock(root)
  const findings = [...farmR.findings, ...accountR.findings, ...excludeFindings]
  return {
    schema: 'dsh-m/doctor/v1',
    profileDir: root,
    layout,
    runtimeVersion,
    scannedAt: new Date().toISOString(),
    summary: {
      errors: findings.filter((f) => f.severity === 'error').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      farmChecked: farmR.farm.length,
      farmDangling: farmR.farm.filter((x) => x.state === 'dangling').length,
      farmStale: farmR.farm.filter((x) => x.state === 'stale-target').length,
      residueCount: residueR.residue.length,
      accountChecked: accountR.account.length,
      accountMismatched: accountR.account.filter((a) => !a.consistent).length,
      unknowns,
      // 可选超集键：仅在 unknowns 非空时在场（空数组不发键，wire 面最小增量）
      ...(unknowns.length > 0 ? { unknownCodes } : {}),
    },
    farm: farmR.farm,
    residue: residueR.residue,
    account: accountR.account,
    findings,
    dualMarket,
  }
}
