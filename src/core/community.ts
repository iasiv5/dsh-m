/**
 * 社区清单（DESIGN.md §2.5 / ADR-0003）：awesome-dsh-plugin 全量目录的只读叠加层。
 * 容器层（常量/类型/校验/标签）+ 获取链（Task 3：版本探测 → 三线路正文 → 版本缓存）。
 * 校验语义（Q43）：容器层严格；条目层宽松（适配层跳过计数，见 community-adapter.ts）。
 * deadline 语义（v8-v10 定稿）：共享 flight 只受自身 30s hard cap 约束；
 * 调用者 deadline/signal 不进入共享 loader——waiter 在调用层各自 race（本模块只接受
 * 每调用者的 signal 用于取消「自己的等待」，最后一个 waiter 离开才 abort 共享加载）。
 */
import { mkdir, readFile, readdir, rm, rename, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { cacheRoot } from './env.js'
import { decodeUtf8Fatal, fetchBytesLimited, describeFetchFailure } from './httpx.js'
import { isExactVersion, npmLatest } from './versions.js'
import { mergedOutcome } from './merged-market.js'
import type { CommunityRegistrySummary } from './merged-market.js'
import type { LoadedRegistry } from './registry.js'
import type { ReadScope } from './intake.js'

export const COMMUNITY_NPM_PACKAGE = 'dsh-plugin-catalog'
export const MAX_COMMUNITY_BYTES = 32 * 1024 * 1024
export const MAX_COMMUNITY_ENTRIES = 30_000
export const CATALOG_BODY_TIMEOUT_MS = 15_000
export const COMMUNITY_CHAIN_BUDGET_MS = 30_000

/** 原生条目（防御性：字段全可选，消费方必须自行判空；npm:null=未发 npm，capabilities 缺省=未扫描）。 */
export interface CommunityRawEntry {
  name?: string
  owner?: string
  url?: string
  page?: string
  category?: string
  description?: { en?: string; zh?: string }
  npm?: string | null
  tarball?: string
  version?: string | null
  stars?: number | null
  downloads?: number | null
  downloadsStart?: string | null
  downloadsEnd?: string | null
  downloadsCheckedAt?: string | null
  capabilities?: string[]
  capabilityRedLines?: string[]
  capabilityCheckedAt?: string
  install?: string
  added?: string
  screenshots?: string[]
  /** 目录声明图标（2026-10-31 收藏头像修复收编）：上游构建目录（dsh-plugin-catalog plugins.json）
   * 条目已带 icon（live 抽样 358/7924 条声明，raw.githubusercontent https URL 为主）——此前类型
   * 与适配层均无此键，社区声明图标被静默丢弃（社区页/收藏卡退化到 owner 头像）。 */
  icon?: string
  /** 前瞻性声明（0.7.0 Task 1）：上游目录当前无此键，形状对齐 dsh-market registry 类型；上游落地后跑 smoke 核对（尤其 replacement 是 string 还是对象）。 */
  deprecated?: boolean
  replacement?: string | null
}

export interface CommunityCatalogCategory {
  en?: string
  zh?: string
}

export interface CommunityCatalog {
  name: string
  url: string
  source: string
  updated: string
  count: number
  categories: Record<string, CommunityCatalogCategory>
  plugins: CommunityRawEntry[]
}

// 0.9.68（ADR-0016 R1-2）：COMMUNITY_CATEGORY_LABELS 随 communitySummary 迁入 merged-market.ts
// （标签单一事实源不变，原位 re-export 保 cli.ts/tools.ts 既有 import 零改动）。
export { COMMUNITY_CATEGORY_LABELS } from './merged-market.js'

const TOP_LEVEL_KEYS = new Set(['name', 'url', 'source', 'updated', 'count', 'categories', 'plugins'])

export interface CommunityContainerResult {
  ok: boolean
  errors: string[]
  catalog: CommunityCatalog | null
}

/**
 * 容器层严格校验（条目层由适配层负责）：
 * - 根必须是对象，未知顶层键报错；
 * - `plugins` 缺失/非数组/超过 MAX_COMMUNITY_ENTRIES → 整份拒收（不截断、不部分加载）。
 */
export function validateCommunityContainer(raw: unknown): CommunityContainerResult {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['社区目录根必须是对象'], catalog: null }
  }
  const obj = raw as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    if (!TOP_LEVEL_KEYS.has(key)) errors.push(`${key}: 未知顶层字段`)
  }
  const plugins = obj.plugins
  if (!Array.isArray(plugins)) {
    errors.push('plugins: 必须是数组')
    return { ok: false, errors, catalog: null }
  }
  if (plugins.length > MAX_COMMUNITY_ENTRIES) {
    errors.push(`plugins: ${plugins.length} 条超过上限 ${MAX_COMMUNITY_ENTRIES}，拒绝整份目录`)
    return { ok: false, errors, catalog: null }
  }
  for (let i = 0; i < plugins.length; i++) {
    const item = plugins[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`plugins[${i}]: 必须是对象`)
    }
  }
  if (errors.length > 0) return { ok: false, errors, catalog: null }
  const categories =
    obj.categories && typeof obj.categories === 'object' && !Array.isArray(obj.categories)
      ? (obj.categories as Record<string, CommunityCatalogCategory>)
      : {}
  return {
    ok: true,
    errors: [],
    catalog: {
      name: typeof obj.name === 'string' ? obj.name : '',
      url: typeof obj.url === 'string' ? obj.url : '',
      source: typeof obj.source === 'string' ? obj.source : '',
      updated: typeof obj.updated === 'string' ? obj.updated : '',
      count: typeof obj.count === 'number' ? obj.count : plugins.length,
      categories,
      plugins: plugins as CommunityRawEntry[],
    },
  }
}

// ---------- 获取链（M1 Task 3） ----------

export interface CommunityConfig {
  timeoutMs?: number
  cacheTtlMin?: number
  communityCatalog?: boolean
  communityCatalogPin?: string
}

/** skipped = 查询层主动不加载（0.7.0 Task 2：source='primary' 分区跳过，loader 零调用）；
 *  disabled = 配置关闭（communityCatalog=false，真任务 disabled 分支）——两者语义不同，勿混用。 */
export type CommunityStatus = 'ready' | 'stale' | 'unavailable' | 'disabled' | 'skipped'

export interface CommunityCatalogState {
  enabled: boolean
  status: CommunityStatus
  version: string | null
  checkedAt: string | null
  fetchedAt: string | null
  route: string | null
  count: number
  errors: string[]
  warnings: string[]
}

export interface LoadedCommunity {
  state: CommunityCatalogState
  catalog: CommunityCatalog | null
}

export interface CommunityFetchOptions {
  /** 读侧作用域（ADR-0043 T3b 必填单一形态）：profile 绑定 + 缓存段 */
  scope: ReadScope
  force?: boolean
  /** 只取消本调用者的等待（waiter-scoped）；不影响共享 flight。 */
  signal?: AbortSignal
  /** 测试注入：本地服务器（registryBase 直达 `<base>/dsh-plugin-catalog/latest`）。 */
  routes?: { registryBase?: string; fileBases?: string[] }
  /** 测试注入：flight 硬上限（默认 COMMUNITY_CHAIN_BUDGET_MS）。生产不传。 */
  flightBudgetMs?: number
}

const DEFAULT_FILE_BASES = [
  'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog@{version}/plugins.json',
  'https://registry.npmmirror.com/dsh-plugin-catalog/{version}/files/plugins.json',
  'https://unpkg.com/dsh-plugin-catalog@{version}/plugins.json',
]
const ROUTE_LABELS = ['jsdelivr', 'npmmirror', 'unpkg']
const META_LATEST = 'meta.json'

const metaPinName = (v: string) => `meta-pin-${v}.json`
const bodyName = (v: string) => `catalog-${v}.json`

/** 快照 body 文件名 → version（严格形态 catalog-<version>.json；捕获组再过 isExactVersion 双保险）。 */
const CATALOG_BODY_NAME_RE = /^catalog-(.+)\.json$/

/** 社区缓存目录（0.9.0 双 profile：web=旧路径，非 web 加 `<root>/<profile>` 段）。 */
function awesomeDir(namespace: 'host' | 'cli', profile: string): string {
  return join(cacheRoot(profile), namespace, 'awesome')
}

/** 路径 containment：目标必须仍在 dir 内（防御拼接穿越）。 */
function contained(dir: string, p: string): boolean {
  const rel = relative(dir, p)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function atomicWrite(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, text)
  await rename(tmp, path)
}

interface CommunityMeta {
  version: string
  checkedAt: string
  fetchedAt: string
  route: string | null
}

// ---------- ADR-0016 决策 1 L1：已解析目录 body memo ----------
// body 文件名 version-pin 不可变（catalog-{version}.json，atomicWrite 新版本写新文件），
// 同 (dir, version) 即同字节——memo 键即身份，零失效逻辑。cap=2（身份组合常态 ≤2；
// 每条 ≈15-20MB 解析对象，最坏 ≈40MB）。失败路径（parse/validate 失败）不写 memo。

const bodyMemo = new Map<string, CommunityCatalog>()
const BODY_MEMO_CAP = 2
let communityBodyReads = 0

function rememberBody(dir: string, version: string, catalog: CommunityCatalog): void {
  const key = `${dir}§${version}`
  if (!bodyMemo.has(key) && bodyMemo.size >= BODY_MEMO_CAP) {
    const oldest = bodyMemo.keys().next().value
    if (oldest !== undefined) bodyMemo.delete(oldest)
  }
  bodyMemo.set(key, catalog)
}

/** 测试钩子：readCache 对 body 文件的实读次数（memo 命中不计；命名先例 _waitForCommunityBackgroundForTests）。 */
export function _communityBodyReadsForTests(): number {
  return communityBodyReads
}

/** 测试钩子：清 body memo 与计数（测试隔离用，latest-cache resetLatestCacheForTest 同款）。 */
export function _resetCommunityBodyMemoForTests(): void {
  bodyMemo.clear()
  communityBodyReads = 0
}

/** 读取顺序（v8 定稿）：meta 结构校验 → isExactVersion(meta.version) → body containment → 才读正文；损坏文件清理。 */
async function readCache(
  dir: string,
  pin: string | null,
): Promise<{ meta: CommunityMeta; catalog: CommunityCatalog } | null> {
  const metaPath = join(dir, pin ? metaPinName(pin) : META_LATEST)
  let meta: CommunityMeta | null = null
  try {
    const raw = JSON.parse(await readFile(metaPath, 'utf8')) as unknown
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as CommunityMeta).version === 'string' &&
      typeof (raw as CommunityMeta).checkedAt === 'string' &&
      typeof (raw as CommunityMeta).fetchedAt === 'string' &&
      ((raw as CommunityMeta).route === null || typeof (raw as CommunityMeta).route === 'string')
    ) {
      meta = raw as CommunityMeta
    }
  } catch {
    meta = null
  }
  if (!meta) {
    await rm(metaPath, { force: true }).catch(() => undefined)
    return null
  }
  if (!isExactVersion(meta.version)) {
    await rm(metaPath, { force: true }).catch(() => undefined)
    return null
  }
  const bodyPath = join(dir, bodyName(meta.version))
  if (!contained(dir, bodyPath)) return null
  // L1 快路径：meta 每次实读（checkedAt 会更新），body 命中 memo 即免 5MB 级 parse+校验
  const memoHit = bodyMemo.get(`${dir}§${meta.version}`)
  if (memoHit) return { meta, catalog: memoHit }
  communityBodyReads += 1
  let data: unknown
  try {
    data = JSON.parse(await readFile(bodyPath, 'utf8'))
  } catch {
    await rm(bodyPath, { force: true }).catch(() => undefined)
    return null
  }
  const v = validateCommunityContainer(data)
  if (!v.ok || !v.catalog) {
    await rm(bodyPath, { force: true }).catch(() => undefined)
    return null
  }
  rememberBody(dir, meta.version, v.catalog)
  return { meta, catalog: v.catalog }
}

async function writeMeta(dir: string, pin: string | null, meta: CommunityMeta): Promise<void> {
  await mkdir(dir, { recursive: true })
  await atomicWrite(join(dir, pin ? metaPinName(pin) : META_LATEST), JSON.stringify(meta, null, 2))
}

// ---------- 社区目录快照保留清扫 ----------
// 上游目录每天发数版、每版约 20–25MB，catalog-<version>.json 此前只增不减（2026-12-09
// 手工清到 75M，18 天后 2026-12-27 实测 734M）。旧版本 body 写完后永不再读（readCache
// 只读 meta 指向的那一份），保留口径按 meta 指向收敛：
// - 保留集合 = 目录内全部 meta 文件（meta.json 与 meta-pin-*.json，仅计「可解析且 version
//   过 isExactVersion」者）指向的版本 ∪ 按 mtime 最新的 2 份兜底——并发进程刚写的新版本
//   mtime 最新，必在保留集合内（meta 尚未写完的窗口竞态同样被兜底覆盖）。
// - 只删文件名严格匹配 catalog-<version>.json（version 过 isExactVersion）且不在保留集合
//   里的文件；meta、*.tmp-<pid>-<ts> 临时文件、认不出的文件一律不碰（同名目录形态候选的
//   删除失败即放弃，盘面等同不碰）。
// - 失败隔离：清扫任何一步（readdir/meta 解析/stat/删除）出错整体吞掉，绝不让调用方
//   因此失败；删除时文件已不存在视为成功（rm force）。
// 同步 await 而非 fire-and-forget（取舍三件套）：
//   前提——清扫只做 readdir + 小 meta 读 + unlink 元数据操作（20–25MB 的数据释放不经调用
//   路径），耗时相对整链网络拉取可忽略；
//   失效判据——目录内候选文件数量级异常增长导致清扫耗时可观测（拉取返回被拖慢）时，
//   改后台化并补测试等待钩子；
//   影响面——仅新版本快照落盘后的 runChain 尾段；同版本短路的 checkedAt-only 刷新与
//   readCache/SWR 读路径不触发。
const RETAIN_NEWEST_BODIES = 2

/**
 * 快照保留清扫（只在新版本 body 落盘并写完 meta 后调用）。保留口径的保守边界：pin 机制
 * 要求 meta 指向的任意历史版本长期可读，故所有 meta 指向一律保留；仓内无其它按文件名读
 * 历史快照的消费端（scripts 语料工具只取版本最新一份，恒在保留集合内）。
 */
async function pruneSnapshotBodies(dir: string): Promise<void> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const keep = new Set<string>()
    const candidates: Array<{ name: string; version: string; mtimeMs: number }> = []
    for (const ent of entries) {
      const name = ent.name
      if (name === META_LATEST || name.startsWith('meta-pin-')) {
        try {
          const raw = JSON.parse(await readFile(join(dir, name), 'utf8')) as { version?: unknown }
          const v = raw?.version
          if (typeof v === 'string' && isExactVersion(v)) keep.add(v)
        } catch {
          // 认不出的 meta：不产生保留项，文件本身不碰（坏 meta 的清理属 readCache 读路径职责）
        }
        continue
      }
      const m = CATALOG_BODY_NAME_RE.exec(name)
      if (!m || !isExactVersion(m[1])) continue
      try {
        const st = await stat(join(dir, name))
        candidates.push({ name, version: m[1], mtimeMs: st.mtimeMs })
      } catch {
        // stat 失败：进不了候选即不会被删（保守：删不动好过误删）
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const c of candidates.slice(0, RETAIN_NEWEST_BODIES)) keep.add(c.version)
    for (const c of candidates) {
      if (keep.has(c.version)) continue
      await rm(join(dir, c.name), { force: true }).catch(() => undefined)
    }
  } catch {
    // 整体 fail-open：readdir 失败、目录消失等一律不影响拉取返回
  }
}

function withinTtl(cfg: CommunityConfig, meta: CommunityMeta): boolean {
  const t = Date.parse(meta.checkedAt || '')
  if (!Number.isFinite(t)) return false // checkedAt 非法 → 视为过期（⑪）
  return Date.now() - t < Math.max(0, cfg.cacheTtlMin ?? 60) * 60_000
}

function routeError(label: string, err: unknown, ms: number): string {
  return describeFetchFailure({ label, err, elapsedMs: ms })
}

function stateOf(partial: Partial<CommunityCatalogState> & { status: CommunityStatus }): CommunityCatalogState {
  return {
    enabled: true,
    version: null,
    checkedAt: null,
    fetchedAt: null,
    route: null,
    count: 0,
    errors: [],
    warnings: [],
    ...partial,
  }
}

function disabledState(): CommunityCatalogState {
  return stateOf({ enabled: false, status: 'disabled' })
}

function trimPin(cfg: CommunityConfig): string | null {
  const raw = typeof cfg.communityCatalogPin === 'string' ? cfg.communityCatalogPin.trim() : ''
  return raw === '' ? null : raw
}

async function runChain(
  cfg: CommunityConfig,
  opts: CommunityFetchOptions,
  ctrl: AbortController,
): Promise<LoadedCommunity> {
  const namespace = opts.scope.namespace
  const dir = awesomeDir(namespace, opts.scope.profile.name)
  const pin = trimPin(cfg)
  const budgetMs = opts.flightBudgetMs ?? COMMUNITY_CHAIN_BUDGET_MS
  const startedAt = Date.now()
  const remaining = () => budgetMs - (Date.now() - startedAt)

  // 缓存快速路径：pin 命中即用（版本不可变）；latest 需 TTL 内（checkedAt 新鲜）
  if (!opts.force) {
    const cached = await readCache(dir, pin)
    if (cached && (pin !== null || withinTtl(cfg, cached.meta))) {
      return {
        state: stateOf({
          status: 'ready',
          version: cached.meta.version,
          checkedAt: cached.meta.checkedAt,
          fetchedAt: cached.meta.fetchedAt,
          route: cached.meta.route,
          count: cached.catalog.plugins.length,
        }),
        catalog: cached.catalog,
      }
    }
    if (cached && pin === null) {
      // 0.9.14 SWR：过期 → 同步回 stale，force flight 后台自愈（force 分支跳过快速路径，天然无递归；
      // signal 剥离——原请求 abort 不得经 releaseFlight 腰斩后台 flight，与 registry SWR 对齐）
      const bg = fetchCommunityCatalog(cfg, { ...opts, force: true, signal: undefined })
        .finally(() => {
          const i = backgroundRefreshes.indexOf(bg)
          if (i >= 0) backgroundRefreshes.splice(i, 1)
        })
      backgroundRefreshes.push(bg)
      void bg.catch(() => undefined)
      return {
        state: stateOf({
          status: 'stale',
          version: cached.meta.version,
          checkedAt: cached.meta.checkedAt,
          fetchedAt: cached.meta.fetchedAt,
          route: cached.meta.route,
          count: cached.catalog.plugins.length,
        }),
        catalog: cached.catalog,
      }
    }
  }

  const errors: string[] = []
  let version: string | null = pin
  let probeFailed = false
  if (pin === null) {
    const probeTimeout = Math.max(1, Math.min(8_000, remaining()))
    const t0 = Date.now()
    try {
      const latest = await npmLatest(COMMUNITY_NPM_PACKAGE, probeTimeout, ctrl.signal, opts.routes?.registryBase)
      if (!isExactVersion(latest.version)) throw new Error(`dist-tags 返回非精确版本: ${latest.version}`)
      version = latest.version
    } catch (err) {
      probeFailed = true
      errors.push(routeError('版本探测', err, Date.now() - t0))
    }
  }

  if (probeFailed || version === null) {
    const cached = await readCache(dir, pin)
    if (cached) {
      return {
        state: stateOf({
          status: 'stale',
          version: cached.meta.version,
          checkedAt: cached.meta.checkedAt,
          fetchedAt: cached.meta.fetchedAt,
          route: cached.meta.route,
          count: cached.catalog.plugins.length,
          errors,
        }),
        catalog: cached.catalog,
      }
    }
    return { state: stateOf({ status: 'unavailable', errors }), catalog: null }
  }

  // 同版本短路（⑫）：探测成功但版本未变 → 只更新 checkedAt，不重拉正文
  if (!opts.force) {
    const cachedSame = await readCache(dir, pin)
    if (cachedSame && cachedSame.meta.version === version) {
      const checkedAt = new Date().toISOString()
      await writeMeta(dir, pin, { ...cachedSame.meta, checkedAt })
      return {
        state: stateOf({
          status: 'ready',
          version,
          checkedAt,
          fetchedAt: cachedSame.meta.fetchedAt,
          route: cachedSame.meta.route,
          count: cachedSame.catalog.plugins.length,
        }),
        catalog: cachedSame.catalog,
      }
    }
  }

  const bases = opts.routes?.fileBases ?? DEFAULT_FILE_BASES
  for (let i = 0; i < bases.length; i++) {
    if (remaining() <= 0) {
      errors.push('社区目录加载预算耗尽，稍后重试可恢复')
      break
    }
    const label = ROUTE_LABELS[i] ?? `route${i}`
    const url = bases[i].replace('{version}', encodeURIComponent(version))
    const t0 = Date.now()
    try {
      const { bytes } = await fetchBytesLimited(url, {
        timeoutMs: Math.max(1, Math.min(CATALOG_BODY_TIMEOUT_MS, remaining())),
        maxBytes: MAX_COMMUNITY_BYTES,
        signal: ctrl.signal,
      })
      const text = decodeUtf8Fatal(bytes)
      const data: unknown = JSON.parse(text)
      const v = validateCommunityContainer(data)
      if (!v.ok || !v.catalog) throw new Error(`目录校验失败 — ${v.errors.slice(0, 3).join('; ')}`)
      const now = new Date().toISOString()
      await mkdir(dir, { recursive: true })
      await atomicWrite(join(dir, bodyName(version)), text)
      await writeMeta(dir, pin, { version, checkedAt: now, fetchedAt: now, route: label })
      // 保留清扫：新快照落盘 + meta 写完后收敛旧版本（只此触发点；checkedAt-only 刷新不触发）
      await pruneSnapshotBodies(dir)
      return {
        state: stateOf({
          status: 'ready',
          version,
          checkedAt: now,
          fetchedAt: now,
          route: label,
          count: v.catalog.plugins.length,
        }),
        catalog: v.catalog,
      }
    } catch (err) {
      if (ctrl.signal.aborted && remaining() <= 0) {
        errors.push('社区目录加载预算耗尽，稍后重试可恢复')
        break
      }
      errors.push(routeError(label, err, Date.now() - t0))
    }
  }

  const cached = await readCache(dir, pin)
  if (cached) {
    return {
      state: stateOf({
        status: 'stale',
        version: cached.meta.version,
        checkedAt: cached.meta.checkedAt,
        fetchedAt: cached.meta.fetchedAt,
        route: cached.meta.route,
        count: cached.catalog.plugins.length,
        errors,
      }),
      catalog: cached.catalog,
    }
  }
  return { state: stateOf({ status: 'unavailable', errors }), catalog: null }
}

// ---------- in-flight 合并（waiter-scoped signal，flight 自身 hard cap） ----------

interface Flight {
  promise: Promise<LoadedCommunity>
  refs: number
  ctrl: AbortController
  timer: ReturnType<typeof setTimeout>
}

const flights = new Map<string, Flight>()

function flightKey(opts: CommunityFetchOptions, pin: string | null): string {
  const ns = opts.scope.namespace
  const routesSig = opts.routes
    ? `${opts.routes.registryBase ?? ''}|${(opts.routes.fileBases ?? []).join(',')}`
    : 'default'
  return [ns, opts.scope.profile.name, pin ?? '', opts.force ? 'force' : 'normal', routesSig].join('§')
}

function abortError(): Error {
  const err = new Error('Aborted')
  err.name = 'AbortError'
  return err
}

async function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) throw abortError()
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

function releaseFlight(key: string, flight: Flight): void {
  flight.refs -= 1
  if (flight.refs <= 0) {
    clearTimeout(flight.timer)
    flight.ctrl.abort()
    if (flights.get(key) === flight) flights.delete(key)
  }
}

/**
 * 社区清单加载入口（Q39/Q43）：
 * - disabled → 直接返回（不触网络）；
 * - pin 非法 → unavailable（零网络零写入）；
 * - in-flight 合并：key = namespace + 生效 pin + force + routes；各 waiter 的 signal 只取消各自等待。
 */
export async function fetchCommunityCatalog(
  cfg: CommunityConfig = {},
  opts: CommunityFetchOptions,
): Promise<LoadedCommunity> {
  if (cfg.communityCatalog === false) return { state: disabledState(), catalog: null }
  const pin = trimPin(cfg)
  if (pin !== null && !isExactVersion(pin)) {
    return {
      state: stateOf({
        status: 'unavailable',
        errors: [`communityCatalogPin 非法（需精确 semver）: ${pin}；请检查设置`],
      }),
      catalog: null,
    }
  }
  const key = flightKey(opts, pin)
  let flight = flights.get(key)
  if (!flight) {
    const ctrl = new AbortController()
    const budgetMs = opts.flightBudgetMs ?? COMMUNITY_CHAIN_BUDGET_MS
    const timer = setTimeout(() => ctrl.abort(), budgetMs)
    const runPromise = runChain(cfg, opts, ctrl)
    const created: Flight = { refs: 0, ctrl, timer, promise: runPromise }
    runPromise
      .finally(() => {
        clearTimeout(timer)
        if (flights.get(key) === created && created.refs <= 0) flights.delete(key)
      })
      .catch(() => undefined)
    flights.set(key, created)
    flight = created
  }
  flight.refs += 1
  try {
    return await raceWithSignal(flight.promise, opts.signal)
  } finally {
    releaseFlight(key, flight)
  }
}

// ---------- registry 响应社区 summary（M1 Task 6） ----------

export interface CommunitySummaryOptions {
  force?: boolean
  /** 请求 signal（waiter 隔离：只取消本次等待，见 Task 3 in-flight 合并） */
  signal?: AbortSignal
  /** 本 waiter 的等待上限（绝对时刻，host-api 传 now + 3s）；到点返回 unavailable summary */
  deadlineAt: number
  /** 读侧作用域（ADR-0043 T3b 必填单一形态） */
  scope: ReadScope
}

/**
 * 单一深接口（计划 Task 6）：fetch → mergedOutcome（L2 代存储）→ CommunityRegistrySummary。
 * - 0.9.87 FP3：改道 mergedOutcome——同身份（registry 代 + 目录 version）命中即免全量
 *   adapt+merge（每次设置页打开 ~10-50ms CPU），summary 仍由当次 state 现算（「summary
 *   永不入代」不变量保持）；失败/deadline/unavailable/disabled 形态透传不落代；
 * - registry 直接取本次 registry snapshot 的 LoadedRegistry（displaced 与本次响应同代，
 *   不重复加载主清单；内部禁止调用 loadRegistry——单一来源约束）；
 * - scope 显式透传（ADR-0043 T3b 必填）：与改道前 fetchCommunityCatalog/
 *   awesomeDir 的隐式默认逐字节同路（web 宿主缓存路径 parity 不变）。host-api 的 registry 臂
 *   自 issue #107 起显式传 `profile: profile.name`——与 market 臂同段缓存、同享 L2 代；
 *   FP3「registry 臂恒不传 profile、desktop 各建各代」的取舍就此作废：该前提下 web 段在 desktop
 *   恒冷启动，摘要 waiter 仅 3s 且回包即 abort，另起的整份目录拉取被腰斩、缓存永不落盘
 *   （设置页社区卡「始终不可用」，并非「多一次 build」）；
 * - 3s 是本 waiter 的等待上限（waiter-scoped race）：到点未 materialize → unavailable +
 *   「社区目录状态获取超时」errors，调用方主响应照常；共享 flight 按 30s hard cap 继续；
 * - 数据源 cache-first：fetchCommunityCatalog 的版本缓存 + TTL 保证 registry 刷新无重复网络压力。
 */
export async function getCommunitySummary(
  registry: LoadedRegistry,
  cfg: CommunityConfig = {},
  opts: CommunitySummaryOptions,
): Promise<CommunityRegistrySummary> {
  const task = fetchCommunityCatalog(cfg, { scope: opts.scope, signal: opts.signal, force: opts.force })
  const outcome = await mergedOutcome({
    namespace: opts.scope.namespace,
    profile: opts.scope.profile.name,
    cfg,
    registry,
    communityTask: task,
    deadlineAt: opts.deadlineAt,
  })
  return outcome.summary
}

// 0.9.14 SWR：过期触发即登记的后台自愈 flight（waiter 隔离；flight 本体走 fetchCommunityCatalog
// 的共享 flight 表，此处只留引用供测试钩子等待；.finally 自清）
const backgroundRefreshes: Array<Promise<unknown>> = []
/** 测试钩子：等待当前全部后台自愈 flight settle（allSettled，不抛）。 */
export function _waitForCommunityBackgroundForTests(): Promise<unknown> {
  return Promise.allSettled([...backgroundRefreshes])
}
