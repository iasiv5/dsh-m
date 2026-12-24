/**
 * 开关写路径编排（0.4.0，plan Task 5；ADR-0001 委派降级）。
 *
 * 判定顺序（Rev2.2，issue #122 行挂载分流；Rev2.1 的「委派一律 Bundle」收窄到 bundles 已选形态）：
 * ① 保护门最先（纯名单检查，无需枚举已装清单——空 profile 下 CLI 冒烟也得 protected）；
 * ② 不在已装清单 → not-installed；
 * ③ bundles 已选 + 官方服务在场 → 委派 Bundle 选择（官方插件页主开关同层；
 *    `getService()` 运行时探测，不判版本号；readOnlyReason 映射：'management-required'→
 *    protected、'unaddressable'→unaddressable；applied 以复读为准，官方富结果 application
 *    字段鸭子读兜底）；
 * ④ 行挂载态（不在 bundles 且 loader 树有本包条目）→ 行覆盖（停/启用双向，不碰 bundles——
 *    官方 setBundleEnabled 对该形态是 no-op，委派只会假成功）；
 * ⑤ 降级：行级 = 锁内保注释 YAML 编辑 + `setLivePluginDisabled(pkg, !enabled)` 活体
 *    （注意 live-plugin.ts 第二参是 disabled，方向取反）；bundle 级 = 锁内 bundles 数组
 *    编辑，恒 restart-required。
 *
 * 锁：与官方同款 writer lock（atomic-write.ts，vendor 自 @deepseek-ai/dsh-atomic-write，
 * 锁文件 `package.json.lock`、wx 独占、锁记录 PID——issue #7 改 vendor 后协议不变）——
 * 防与官方 UI 并发编辑 cordis.patch.yml 丢更新。
 * 开关不经 Profile 变更事务（grilling Q1）：单文件轻量编辑、幂等可逆。
 */
import { readFile as fsReadFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withFileLock, writeFileAtomic } from './atomic-write.js'
import { listInstalledPlugins, type InstalledPlugin } from './installed.js'
import { isSingleRowPlugin, planRowOverride } from './patch-yaml.js'
import { bareEntryId, loaderEntryId, PROTECTED_MODULES } from './enablement.js'
import { entryMatchesPkg, setLivePluginDisabled, loaderHost, type LoaderEntry, type LoaderHost } from './live-plugin.js'
import { journalExternalOperation, type OperationChannel, type AppendExternalOperation } from './external-journal.js'
import type { ReadScope } from './intake.js'

export interface ToggleResult {
  pkg: string
  enabled: boolean
  applied: 'live' | 'restart-required'
  via: 'delegate' | 'fallback'
  warnings: string[]
}

export interface PluginManagerRow {
  entryId: string
  moduleName: string
  enabled: boolean
  fiberPhase?: string | null
  readOnlyReason?: 'management-required' | 'unaddressable'
}

/** 官方 pluginManager 服务的最小结构投影（ctx.get 运行时探测，无静态依赖）。 */
export interface PluginManagerLike {
  listPlugins(): Promise<PluginManagerRow[]>
  setPluginEnabled(id: string, enabled: boolean): Promise<unknown>
  setBundleEnabled(name: string, enabled: boolean): Promise<unknown>
}

export type ToggleErrorCode = 'protected' | 'not-installed' | 'unaddressable' | 'unknown-plugin'

export class ToggleError extends Error {
  readonly code: ToggleErrorCode
  constructor(code: ToggleErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export interface ToggleIo {
  readFile: typeof fsReadFile
}

export interface ToggleDeps {
  /** 读侧作用域（ADR-0043 T4 必填单一形态）：dir 权威 + not-installed 标签名 */
  scope: ReadScope
  getService?: () => PluginManagerLike | undefined
  loaderHost?: LoaderHost | undefined
  io?: ToggleIo
  /** 调用通道（0.9.79 ADR-0018）：调用点显式传 'panel'|'cli'|'host-tool'；desktopToggle 透传；缺省 'external' */
  channel?: OperationChannel
  /** 外部操作直落钩子注入（R3-1；缺省 = 真实现 appendExternalOperation） */
  appendExternalOperation?: AppendExternalOperation
}

/** 官方 change() 富结果的鸭子读（不建类型依赖）。 */
function applicationOf(result: unknown): { application?: string; warnings: string[] } {
  if (result && typeof result === 'object') {
    const record = result as { application?: unknown; warnings?: unknown }
    return {
      application: typeof record.application === 'string' ? record.application : undefined,
      warnings: Array.isArray(record.warnings) ? record.warnings.map((w) => String(w)) : [],
    }
  }
  return { warnings: [] }
}

async function readPatchText(io: ToggleIo, path: string): Promise<string> {
  try {
    return await io.readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '[]\n'
    throw error
  }
}

interface BundlesManifest {
  dependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: unknown } }
  [key: string]: unknown
}

export async function togglePlugin(pkg: string, enabled: boolean, deps: ToggleDeps): Promise<ToggleResult> {
  // M2 Task 3 曾在本体单点获取 mutation session；ADR-0043 T5 flip 后由受理点 accept 单点获取
  // （非重入防线改构造保证——本体内层获取已删，嵌套经 desktopToggle 直调 togglePluginLocked 亦不再获取）。
  // 0.9.79 外部操作直落（ADR-0018）：终态后挂钩，成功与失败都记；append 失败被钩子吞（R1-1）
  try {
    const result = await togglePluginLocked(pkg, enabled, deps)
    await journalExternalOperation(deps.channel, { kind: 'toggle', target: pkg }, 'ok', {
      appendExternalOperation: deps.appendExternalOperation,
    })
    return result
  } catch (err) {
    await journalExternalOperation(deps.channel, { kind: 'toggle', target: pkg }, 'failed', {
      reason: err instanceof Error ? err.message : String(err),
      appendExternalOperation: deps.appendExternalOperation,
    })
    throw err
  }
}

export async function togglePluginLocked(pkg: string, enabled: boolean, deps: ToggleDeps): Promise<ToggleResult> {
  const key = String(pkg || '').trim()
  // ① 保护门最先：纯名单检查（空 profile 也先于 not-installed 命中）
  if (key === 'dsh-m' || PROTECTED_MODULES.includes(key)) {
    throw new ToggleError('protected', `受保护插件不可开关: ${key}（dsh-m 自身或官方宿主命脉）`)
  }
  const io = deps.io ?? { readFile: fsReadFile }
  const profileDir = deps.scope.profile.dir
  // ② 在装判定
  const installed = await listInstalledPlugins(profileDir)
  const item = installed.items.find((it) => it.pkg === key)
  if (item === undefined) throw new ToggleError('not-installed', `${deps.scope.profile.name} profile 未安装该插件: ${key}`) // ADR-0043 T4：scope 单源（ADR-0030 / issue #43 承接）

  const granularity = item.patchRows && isSingleRowPlugin(item.patchRows) ? 'row' : 'bundle'
  const service = deps.getService?.()
  // inBundles 判定（issue #122）：委派与降级两条臂都需要形态信号，读取前移一次
  let inBundles = false
  try {
    const manifest = JSON.parse(await io.readFile(join(profileDir, 'package.json'), 'utf8')) as BundlesManifest
    const bundles = manifest?.dsh?.profile?.bundles
    inBundles = Array.isArray(bundles) && bundles.includes(item.pkg)
  } catch {
    /* 读不到按不在 bundles 处理 */
  }
  const loaderCtx = deps.loaderHost ?? loaderHost()

  if (service !== undefined && inBundles) {
    // 委派走 Bundle 选择仅限 bundles 已选形态（官方插件页主开关同层，两层 UI 状态一致；
    // 行覆盖残留由启用路径的清理扫描兜底）。issue #122：官方 setBundleEnabled→selectBundle
    // 只写 bundles 数组，对行挂载插件（不在 bundles）是 no-op，且复读会把「行仍在运行」
    // 误报成 restart-required 假成功——该形态分流到下方行覆盖路径。
    return toggleViaService(service, item, enabled)
  }
  // 行挂载态（issue #122）：不在 bundles 且 loader 树里有本包条目（非退选态）——停/启用
  // 双向走行覆盖（cordis.patch.yml 行覆盖 + 活体翻转），不碰 bundles 数组（启用也不把
  // 行挂载包塞进 bundles，防形态侵蚀）。
  const rowMounted = !inBundles && findLoaderEntryForItem(loaderCtx, item, ownedIdsOf(item)) !== null
  if (rowMounted) {
    return toggleRowFallback(item, enabled, { profileDir, io, loaderHost: loaderCtx })
  }
  // 降级：Bundle 退选态的「启用」必须走 bundles 编辑（行覆盖救不回未合成的树）
  const route: 'row' | 'bundle' = enabled && !inBundles ? 'bundle' : granularity
  return toggleFallback(item, enabled, route, { profileDir, io, loaderHost: loaderCtx })
}

// ---------- 委派路径 ----------

/** file:// 模块路径解码（issue #72：载体条目 moduleName 是 file:// URL）；非 file: 或解码失败 → null。 */
function modulePathOf(moduleName: unknown): string | null {
  if (typeof moduleName !== 'string' || !moduleName.startsWith('file:')) return null
  try {
    return fileURLToPath(moduleName)
  } catch {
    return null
  }
}

/**
 * 插件管理器行归属（issue #72）：moduleName 精确等于包名（名字型条目），或解码后的模块
 * 路径位于包目录内（file:// 型条目——cc-safety-net 的 moduleName 是
 * file:///…/node_modules/<pkg>/dist/...，`=== pkg` 永假 → 委派复读恒 restart-required、
 * 行覆盖清理恒空转）。Windows 大小写折叠（NTFS 语义）；`pkg/` 前缀型 moduleName 由
 * 「位于包目录内」自然覆盖。嵌套 node_modules 的归属歧义不处理（pnpm 物化不产生
 * 同目录双包互嵌，官方插件行也不跨包）。
 */
function rowOwnedByPkg(row: PluginManagerRow, item: InstalledPlugin): boolean {
  if (row.moduleName === item.pkg) return true
  const modulePath = modulePathOf(row.moduleName)
  if (modulePath === null || item.path === '') return false
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const rel = relative(fold(item.path), fold(modulePath))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function toggleViaService(
  service: PluginManagerLike,
  item: InstalledPlugin,
  enabled: boolean,
): Promise<ToggleResult> {
  const warnings: string[] = []
  // 启用前清理本插件的历史行覆盖（dsh-m 单开关模型：行覆盖是它自己写下的，
  // 不清则 bundle 重选后旧行仍 disabled，官方页第二层会出现一开一关）
  if (enabled) {
    const cleared = await clearRowOverrides(service, item, warnings)
    if (cleared > 0) warnings.push(`已清理 ${cleared} 条历史行覆盖`)
  }
  const raw = await service.setBundleEnabled(item.pkg, enabled)
  const rich = applicationOf(raw)
  warnings.push(...rich.warnings)
  if (enabled) {
    // selectBundle 后才可见的行覆盖（bundle 退选期 loader 无条目）再扫一遍
    await clearRowOverrides(service, item, warnings)
  }
  // applied 复读：bundle on → 该模块行应存在且启用；bundle off → 行消失或全禁用
  const after = (await service.listPlugins()).filter((r) => rowOwnedByPkg(r, item))
  const running = after.some((r) => r.enabled)
  let applied: ToggleResult['applied']
  if (rich.application === 'restart-required') applied = 'restart-required'
  else applied = running === enabled ? 'live' : 'restart-required'
  if (rich.application === 'overridden') warnings.push('被更高补丁层覆盖，落盘状态与请求不符——重启后以下层为准')
  return { pkg: item.pkg, enabled, applied, via: 'delegate', warnings }
}

/** 清理本插件可见的 disabled 行覆盖（跳过官方 readOnly 行）；返回清理条数。 */
async function clearRowOverrides(
  service: PluginManagerLike,
  item: InstalledPlugin,
  warnings: string[],
): Promise<number> {
  const rows = (await service.listPlugins()).filter(
    (r) => rowOwnedByPkg(r, item) && !r.readOnlyReason && r.enabled === false,
  )
  let cleared = 0
  for (const row of rows) {
    const rich = applicationOf(await service.setPluginEnabled(row.entryId, true))
    warnings.push(...rich.warnings)
    cleared += 1
  }
  return cleared
}

// ---------- 降级路径 ----------

interface FallbackCtx {
  profileDir: string
  io: ToggleIo
  loaderHost: LoaderHost | undefined
}

async function toggleFallback(
  item: InstalledPlugin,
  enabled: boolean,
  granularity: 'row' | 'bundle',
  ctx: FallbackCtx,
): Promise<ToggleResult> {
  if (granularity === 'row') {
    return toggleRowFallback(item, enabled, ctx)
  }
  return toggleBundleFallback(item, enabled, ctx)
}

/** 包补丁声明的 insert id 集合（载体条目/行覆盖的认领凭据，issue #72 口径）。 */
function ownedIdsOf(item: InstalledPlugin): ReadonlySet<string> {
  return new Set((item.patchRows?.inserts ?? []).map((row) => row.id))
}

/**
 * 行覆盖目标行集合（issue #122 通用化）：多行补丁按全部声明 insert 行（包级开关 = 全行覆盖，
 * name 逐行按声明限定）；单行形态维持既有双投影解析（loader 裸 id 认领优先，零漂移）。
 */
function resolveRowOverrideTargets(item: InstalledPlugin, ctx: FallbackCtx): Array<{ id: string; name?: string }> {
  const inserts = item.patchRows?.readable === true ? item.patchRows.inserts : []
  if (inserts.length > 1) {
    return inserts.map((row) => ({ id: row.id, name: row.name }))
  }
  const ownedIds = ownedIdsOf(item)
  const loaderEntry = findLoaderEntryForItem(ctx.loaderHost, item, ownedIds)
  const insert = inserts[0]
  // 覆盖行 id 落盘裸形态（issue #72）：id 认领命中时 loaderEntry.id 可能带 include: 前缀
  // （宿主投影），而 dsh-m 读路径（enablement overrideIndex）按补丁声明的裸 insert id 匹配
  // 覆盖行——带前缀原样落盘会让自己的覆盖行读不回来。
  const loaderIdValue = loaderEntry === null ? null : loaderEntryId(loaderEntry)
  const loaderBareId = loaderIdValue === null ? null : bareEntryId(loaderIdValue)
  const id = loaderBareId !== null && ownedIds.has(loaderBareId) ? loaderBareId : loaderEntry?.id ?? insert?.id
  const name = loaderEntry?.options?.name ?? insert?.name
  if (id === undefined || id === '') {
    throw new ToggleError('unknown-plugin', `无法定位该插件的合成条目 id（loader 与补丁行均无）: ${item.pkg}`)
  }
  return [{ id, name }]
}

/** 行覆盖降级：锁内保注释 YAML 编辑 + loader 活体翻转。 */
async function toggleRowFallback(item: InstalledPlugin, enabled: boolean, ctx: FallbackCtx): Promise<ToggleResult> {
  const targets = resolveRowOverrideTargets(item, ctx)
  const patchPath = join(ctx.profileDir, 'cordis.patch.yml')
  await withFileLock(join(ctx.profileDir, 'package.json'), async () => {
    let text = await readPatchText(ctx.io, patchPath)
    let mutated = false
    for (const target of targets) {
      const plan = planRowOverride(text, target.id, target.name, enabled)
      if (plan.changed) {
        text = plan.text
        mutated = true
      }
    }
    if (mutated) {
      await writeFileAtomic(patchPath, text, { mode: 0o600 })
    }
  })
  const liveFound = await setLivePluginDisabled(item.pkg, !enabled, ctx.loaderHost, ownedIdsOf(item))
  return {
    pkg: item.pkg,
    enabled,
    applied: liveFound ? 'live' : 'restart-required',
    via: 'fallback',
    warnings: [],
  }
}

/** 行级降级定位（issue #72）：名字精确或裸 id ∈ ownedIds（live-plugin.entryMatchesPkg 同口径）。 */
function findLoaderEntryForItem(host: LoaderHost | undefined, item: InstalledPlugin, ownedIds: ReadonlySet<string>): LoaderEntry | null {
  const entries = host?.loader?.entries
  if (typeof entries !== 'function') return null
  for (const entry of entries.call(host!.loader)) {
    if (entry && entryMatchesPkg(entry, item.pkg, ownedIds)) return entry
  }
  return null
}

/** Bundle 选择降级：锁内 bundles 数组编辑（恒 restart-required）。 */
async function toggleBundleFallback(
  item: InstalledPlugin,
  enabled: boolean,
  ctx: FallbackCtx,
): Promise<ToggleResult> {
  const manifestPath = join(ctx.profileDir, 'package.json')
  await withFileLock(join(ctx.profileDir, 'package.json'), async () => {
    if (enabled) {
      // 启用即清本包历史行覆盖（与委派路径同语义）
      const patchPath = join(ctx.profileDir, 'cordis.patch.yml')
      let patchText = '[]\n'
      try {
        patchText = await ctx.io.readFile(patchPath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      let patchMutated = false
      for (const insert of item.patchRows?.inserts ?? []) {
        const plan = planRowOverride(patchText, insert.id, insert.name, true)
        if (plan.changed) {
          patchText = plan.text
          patchMutated = true
        }
      }
      if (patchMutated) await writeFileAtomic(patchPath, patchText, { mode: 0o600 })
    }
    let raw: string
    try {
      raw = await ctx.io.readFile(manifestPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') raw = '{}'
      else throw error
    }
    const doc = JSON.parse(raw) as BundlesManifest
    if (typeof doc.dsh !== 'object' || doc.dsh === null) doc.dsh = {}
    if (typeof doc.dsh.profile !== 'object' || doc.dsh.profile === null) doc.dsh.profile = {}
    const previous = Array.isArray(doc.dsh.profile.bundles) ? doc.dsh.profile.bundles : []
    const bundles = enabled
      ? previous.includes(item.pkg) ? previous : [...previous, item.pkg]
      : previous.filter((name) => name !== item.pkg)
    doc.dsh.profile.bundles = bundles
    await writeFileAtomic(manifestPath, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
  })
  return { pkg: item.pkg, enabled, applied: 'restart-required', via: 'fallback', warnings: [] }
}
