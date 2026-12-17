/**
 * 市场面板 pure state（DESIGN.md §2.6 分区制 / 0.7.0 Task 8，修订 M1 Task 8 的混排形态）：
 * 分区状态工厂、分区 query 规范化、分页 reset（query/category/sort 变化归零）、页码窗口化、
 * 分区 chips 构建器（社区标签消费服务端 categoryLabels/categoryLabelsEn 双语单一事实源，客户端内嵌副本已删除）、
 * API response narrowing、短 registry notice。不依赖 DOM/React，Node tests 直接 import。
 * 客户端不自行推断来源状态，只消费 Host 返回的 registryState/RegistrySummary；
 * 排序单一事实源在服务端（客户端不再重排，sortMergedItems 已删除）。
 */

export const MARKET_PAGE_SIZES = [32, 64, 96]
export const DEFAULT_PAGE_SIZE = 32

/** 策展分类（0.9.16 策展分类法；0.11.11 增 guizang；0.12.31 增 invest，主人指定位于装机必备之后）：chips 顺序即桶序，腾讯轻量云专区按主人要求垫后。 */
const CURATED_ORDER = ['essentials', 'invest', 'cui-picks', 'baoyu', 'guizang', 'self-dev', 'tencent-lighthouse', 'watchlist']
const CURATED_LABELS = {
  essentials: '装机必备',
  invest: '投资交易',
  'cui-picks': '崔添翼精选',
  baoyu: '宝玉专区',
  guizang: '歸藏专区',
  'self-dev': 'iasi自研',
  'tencent-lighthouse': '腾讯轻量云专区',
  watchlist: '观察区',
}
const CURATED_IDS = new Set(CURATED_ORDER)
/** 社区开放分类安全 slug（与服务端同语义） */
const SLUG_RE = /^[a-z0-9-]{1,32}$/
const SORT_FIELDS = new Set(['downloads', 'stars', 'added'])

function toSafeInt(value, fallback, min, max) {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
  if (min !== undefined && n < min) return min
  if (max !== undefined && n > max) return max
  return n
}

/** 分区初始状态（0.7.0 Task 8/11）：community 默认 downloads-desc；primary 策展序（sort 恒 null），
 *  limit 96 = 单页直出上限（当前策展 18 条即此形态；自定义源 >96 时由通用分页器降级兜底）。 */
export function createZoneState(zone) {
  const z = zone === 'primary' ? 'primary' : 'community'
  return {
    zone: z,
    query: '',
    category: null,
    sort: z === 'community' ? { field: 'downloads', dir: 'desc' } : null,
    offset: 0,
    limit: z === 'primary' ? 96 : DEFAULT_PAGE_SIZE,
  }
}

/** 规范化分区查询：query trim；category 白名单按 zone（primary=策展五桶 ∪ slug、community=slug）；
 *  offset ≥ 0；limit clamp 1..96 默认 32；sort 仅 community 区合法化（非法形状归 null）。 */
export function normalizeMarketQuery(input, zone = 'community') {
  const z = zone === 'primary' ? 'primary' : 'community'
  const raw = input && typeof input === 'object' ? input : {}
  const query = typeof raw.query === 'string' ? raw.query.trim() : ''
  const catOk =
    typeof raw.category === 'string' &&
    raw.category !== '' &&
    (z === 'primary' ? CURATED_IDS.has(raw.category) || SLUG_RE.test(raw.category) : SLUG_RE.test(raw.category))
  const category = catOk ? raw.category : null
  const offset = toSafeInt(raw.offset, 0, 0)
  const limit = toSafeInt(raw.limit, DEFAULT_PAGE_SIZE, 1, 96)
  let sort = null
  if (z === 'community' && raw.sort && typeof raw.sort === 'object' && !Array.isArray(raw.sort)) {
    const field = raw.sort.field
    const dir = raw.sort.dir
    if (SORT_FIELDS.has(field) && (dir === 'asc' || dir === 'desc')) sort = { field, dir }
  }
  return { zone: z, source: z, query, category, sort, offset, limit }
}

const sameSort = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** 搜索态 source 覆盖（0.9.25 跨区搜索）：query 非空 → 'all'（社区+精选一并命中，浏览保持分区）；
 *  空 query/浏览态 → 本区 source（防御缺 source 的旧调用方，兜底 community）。 */
export function searchSourceOf(query) {
  const q = query && typeof query === 'object' ? query : {}
  if (typeof q.query === 'string' && q.query !== '') return 'all'
  return q.source === 'primary' ? 'primary' : 'community'
}

/** query/category/sort 变化时把 offset 归零（回到第一页）；同筛选下保留分页。 */
export function resetPageOnFilterChange(previous, next) {
  const prev = previous && typeof previous === 'object' ? previous : {}
  const merged = { ...next }
  if (prev.query !== next.query || prev.category !== next.category || !sameSort(prev.sort, next.sort)) {
    merged.offset = 0
  }
  return merged
}

/** 页码窗口化：`1 … n-1 n n+1 … last`；总页数 ≤ 7 全显；首末页恒在（'...' 为省略占位）。 */
export function pageItems(current, totalPages) {
  const last = Math.max(1, Math.floor(totalPages))
  const cur = Math.min(Math.max(1, Math.floor(current)), last)
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1)
  const out = [1]
  const from = Math.max(2, cur - 1)
  const to = Math.min(last - 1, cur + 1)
  if (from > 2) out.push('...')
  for (let p = from; p <= to; p++) out.push(p)
  if (to < last - 1) out.push('...')
  out.push(last)
  return out
}

const FALLBACK_REGISTRY_STATE = {
  configuredAddress: '',
  activeAddress: null,
  source: 'bundled',
  status: 'unavailable',
  isDefault: true,
  stale: false,
  fetchedAt: null,
  errors: [],
  count: 0,
}

/** API 响应收敛：缺失/错误字段一律给出安全空页，registryState 部分合并。 */
export function normalizeMarketResponse(raw) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const items = Array.isArray(body.items) ? body.items.filter((it) => it && typeof it === 'object') : []
  const total = toSafeInt(body.total, items.length, 0)
  const offset = toSafeInt(body.offset, 0, 0)
  const limit = toSafeInt(body.limit, DEFAULT_PAGE_SIZE, 1)
  let categoryCounts = {}
  if (body.categoryCounts && typeof body.categoryCounts === 'object' && !Array.isArray(body.categoryCounts)) {
    for (const [key, value] of Object.entries(body.categoryCounts)) {
      if (typeof value === 'number' && Number.isFinite(value)) categoryCounts[key] = value
    }
  }
  // sourceCounts 收敛（0.9.25 跨区搜索摘要行）：形状合法才透传，缺失/畸形不产生键（摘要行降级信号）
  let sourceCounts
  const sc = body.sourceCounts
  if (sc && typeof sc === 'object' && !Array.isArray(sc)) {
    if (typeof sc.primary === 'number' && Number.isFinite(sc.primary) && typeof sc.community === 'number' && Number.isFinite(sc.community)) {
      sourceCounts = { primary: sc.primary, community: sc.community }
    }
  }
  const rs = body.registryState && typeof body.registryState === 'object' && !Array.isArray(body.registryState)
    ? body.registryState
    : {}
  const registryState = {
    ...FALLBACK_REGISTRY_STATE,
    ...rs,
    errors: Array.isArray(rs.errors) ? rs.errors.map(String) : [],
  }
  const c = body.community && typeof body.community === 'object' && !Array.isArray(body.community)
    ? body.community
    : {}
  const community = {
    ...FALLBACK_COMMUNITY,
    ...c,
    enabled: c.enabled === true,
    status: typeof c.status === 'string' ? c.status : 'disabled',
    acceptedCount: typeof c.acceptedCount === 'number' && Number.isFinite(c.acceptedCount) ? c.acceptedCount : 0,
    upstreamCount: typeof c.upstreamCount === 'number' && Number.isFinite(c.upstreamCount) ? c.upstreamCount : null,
    displaced: typeof c.displaced === 'number' && Number.isFinite(c.displaced) ? c.displaced : 0,
    skippedDirty: typeof c.skippedDirty === 'number' && Number.isFinite(c.skippedDirty) ? c.skippedDirty : 0,
    skippedSubpathNoNpm: typeof c.skippedSubpathNoNpm === 'number' && Number.isFinite(c.skippedSubpathNoNpm) ? c.skippedSubpathNoNpm : 0,
    errors: Array.isArray(c.errors) ? c.errors.map(String) : [],
    warnings: Array.isArray(c.warnings) ? c.warnings.map(String) : [],
    categoryLabels: narrowCategoryLabels(c.categoryLabels),
    categoryLabelsEn: narrowCategoryLabels(c.categoryLabelsEn),
  }
  return {
    items,
    total,
    offset,
    limit,
    categoryCounts,
    ...(sourceCounts ? { sourceCounts } : {}),
    registryState,
    community,
    installedComplete: body.installedComplete === true,
    latestComplete: body.latestComplete === true,
    latestTimedOut: body.latestTimedOut === true,
  }
}

/** 社区分类标签（服务端单一事实源，0.7.0 Task 4/8）：仅收敛 string 值条目；缺失 → undefined。 */
function narrowCategoryLabels(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  let n = 0
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value !== '') {
      out[key] = value
      n += 1
    }
  }
  return n > 0 ? out : undefined
}

/**
 * 短 registry notice（0.7.1 修订）：信息性来源横幅（默认/自定义/缓存 stale）全部退役——
 * 「共 {count} 条」计数从未接线（恒显 0）、本机网络受限时 stale 横幅常驻，均属噪音；
 * 来源状态去设置页看。只保留错误态 unavailable（收录清单不可用）。
 * 输出绝不包含 configured/active 地址等本地路径。
 */
export function registryNotice(summary, _total) {
  const s = summary && typeof summary === 'object' ? summary : {}
  if (s.status === 'unavailable') return { key: 'notice.unavailable' }
  return null
}

const FALLBACK_COMMUNITY = {
  enabled: false,
  status: 'disabled',
  version: null,
  checkedAt: null,
  fetchedAt: null,
  route: null,
  acceptedCount: 0,
  upstreamCount: null,
  displaced: 0,
  skippedDirty: 0,
  skippedSubpathNoNpm: 0,
  errors: [],
  warnings: [],
}

/**
 * 分区 chips（0.7.0 Task 8，Q40 共享过滤桶退役——各区分类彻底解耦）：
 * - primary：精选 5 类固定序（0 计数也展示——策展区固定分类法）；
 * - community：消费服务端 categoryLabels（单一事实源）已知标签在前（含 ui/tools/market 等真实计数键），
 *   未知 slug 尾组原样渲染；精选种子键 0 计数（search/other）与 0 计数未知分类不进社区区。
 */
export function zoneChips(categoryCounts, categoryLabels, zone) {
  const counts =
    categoryCounts && typeof categoryCounts === 'object' && !Array.isArray(categoryCounts) ? categoryCounts : {}
  if (zone === 'primary') {
    return CURATED_ORDER.map((id) => ({
      id,
      label: CURATED_LABELS[id],
      labelKey: `cat.${id}`,
      count: typeof counts[id] === 'number' && Number.isFinite(counts[id]) ? counts[id] : 0,
    }))
  }
  const labels =
    categoryLabels && typeof categoryLabels === 'object' && !Array.isArray(categoryLabels) ? categoryLabels : {}
  const countOf = (id) => (typeof counts[id] === 'number' && Number.isFinite(counts[id]) ? counts[id] : 0)
  const known = []
  const seen = new Set()
  for (const [id, label] of Object.entries(labels)) {
    if (typeof label !== 'string' || label === '') continue
    const count = countOf(id)
    if (count === 0) continue
    known.push({ id, label, count })
    seen.add(id)
  }
  const unknown = []
  for (const [id, raw] of Object.entries(counts)) {
    if (seen.has(id) || CURATED_IDS.has(id)) continue
    const count = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
    if (count === 0) continue
    unknown.push({ id, label: id, count })
  }
  return [...known, ...unknown]
}

/**
 * 双源 notice（0.7.1 修订；0.9.15 修订）：恒返回旗标对象（可全空），调用方按旗标渲染——
 * - notice: { key: 'notice.unavailable' } 错误态（主清单不可用）；
 * - communityFallback：主 down+社区 up。
 * 旗标独立于 notice 键存在（社区提示不再被信息性来源横幅的退役连坐）。
 * 0.9.15 修订：communityStale 旗标退役——SWR 时代 stale 是设计常态态（先回缓存、后台自愈），
 * 市场页不再提示临时的缓存状态（避免用户无谓担心）；stale 状态由设置页社区卡承接
 * （状态=缓存快照 + 目录版本/获取线路/更新时间）。
 */
export function marketNotice(registryState, community) {
  const out = {}
  const c = community && typeof community === 'object' ? community : {}
  if (registryState && registryState.status === 'unavailable' && (c.status === 'ready' || c.status === 'stale')) {
    out.communityFallback = true
  }
  const notice = registryNotice(registryState)
  if (notice) out.notice = notice
  return out
}

const LATEST_MERGE_FIELDS = ['latestVersion', 'latestTag', 'latestSha', 'latestError', 'latestErrorCode', 'outdated']

/**
 * 会话内徽标不回退（0.9.45 市场页两段加载，ADR-0013）：prev = 会话内上一轮响应（上一筛选态 /
 * 已 merge 的第二段结果；快照不含 latest 族字段，重启场景天然无徽标可保）。next 响应缺 latest
 * 族字段而 prev 有 → 按 id 叠加。next 已有值一律不覆盖（探测结果权威）；latestError 族参与叠加
 * （失败态也是状态）。返回新数组（不可变）；无可叠加项时原样返回 nextItems（引用相等，调用方可省一次 setState）。
 */
export function mergeLatestFields(nextItems, prevItems) {
  if (!Array.isArray(nextItems) || !Array.isArray(prevItems) || prevItems.length === 0) return nextItems
  const prevById = new Map(prevItems.map((it) => [it && it.id, it]))
  let touched = false
  const out = nextItems.map((it) => {
    if (!it || typeof it !== 'object') return it
    const hasLatest = it.latestVersion !== undefined || it.latestTag !== undefined || it.latestSha !== undefined || it.latestError !== undefined
    if (hasLatest) return it
    const prev = prevById.get(it.id)
    if (!prev) return it
    const patch = {}
    for (const k of LATEST_MERGE_FIELDS) {
      if (it[k] === undefined && prev[k] !== undefined) patch[k] = prev[k]
    }
    if (Object.keys(patch).length === 0) return it
    touched = true
    return { ...it, ...patch }
  })
  return touched ? out : nextItems
}

/**
 * 零增量提交守卫（C3 附带红利，钢人报告 2026-10-10）：fetchPage 的响应内容与当前数据
 * 结构等价（JSON 值语义递归比较，身份无关——服务端/normalize 每轮都是新容器）则调用方
 * 跳过 setData——数据层维持的引用稳定性（mergeLatestFields 无可叠加项返回原引用）不再被
 * 一次无条件 setData 蒸发；toggle 后 refreshViews 的四连响应常态由此免重复重渲。
 * ZoneChips setGeom 同款纪律，纯函数 Node 可测。undefined 与缺席键视为等价（JSON 值语义）。
 */
export function marketResponseEquivalent(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!marketResponseEquivalent(a[i], b[i])) return false
    }
    return true
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined)
  const kb = Object.keys(b).filter((k) => b[k] !== undefined)
  if (ka.length !== kb.length) return false
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !marketResponseEquivalent(a[k], b[k])) return false
  }
  return true
}

/**
 * ZoneChips 视觉裁剪纯函数组（0.9.53，方案A「隐身全量测量」，评审 R1-Q1～Q7 / R2-N1～N3）。
 * 统一坐标系 = `.dshm-chips` 内容盒顶（组件给容器设 position:relative 使其成为 offsetParent，
 * chip.offsetTop 即相对内容盒，消除 sticky wrap padding-top:8px 的系统性偏移）。
 * clipTop 语义 = 首个被裁剪行的 offsetTop（即第 maxRows+1 行的行顶）；chip.offsetTop >= clipTop ⇒ 被裁剪。
 */

// ---------- 翻页回顶（pager scroll-to-top，2026-10-25 方案 C）：筛选身份键 + 容器直滚原语 ----------

/**
 * 筛选身份键（GLOSSARY）：分区 + 查询词 + 分类 + 排序 + 页大小；offset 显式不在键内——
 * 键变 ⇒ 必然回第一页并触发瞬时回顶；键不变 ⇒ 页移动与任何刷新（mutation 后 reload、
 * 后台静默换新）都视作同一份结果、滚动位置不动。query 需为 normalizeMarketQuery 产物形状
 * （或 undefined，收藏区 market=null）；字段防御式读取，任意输入不抛。
 * @param {string} zone 分区（'community' | 'primary' | 'favorites'）
 * @param {{query?: string, category?: string|null, sort?: {field:string,dir:string}|null, limit?: number}|undefined} query
 * @returns {string}
 */
export function filterScrollKey(zone, query) {
  const q = query && typeof query === 'object' ? query : {}
  return JSON.stringify([zone, typeof q.query === 'string' ? q.query : '', q.category ?? null, q.sort ?? null, q.limit ?? null])
}

/**
 * 容器直滚原语（GLOSSARY「滚动容器/回顶」）：只作用于滚动容器本身，不依赖任何内容子元素
 * 的位置几何（0.10.16 病灶：以 sticky 吸顶行为滚动定位锚点，stuck 态判定空转）。
 * @param {{scrollTo?: Function, scrollTop?: number}|null|undefined} el 滚动容器（可为 null）
 * @param {'smooth'|'instant'} behavior 滚动动效
 */
export function scrollBodyTop(el, behavior) {
  if (!el) return
  if (typeof el.scrollTo === 'function') el.scrollTo({ top: 0, behavior })
  else el.scrollTop = 0
}

/**
 * 页移动动效折算：系统「减少动态」偏好命中时瞬时；环境无 matchMedia（node/SSR）默认 smooth。
 * @returns {'smooth'|'instant'}
 */
export function preferredPagerBehavior() {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  }
  return 'smooth'
}

// ---------- issue #86：宿主信任检查 403 的客户端分流（#104 Batch 1a 起判结构化 errorCode）----------
// 服务端两分支由 /dshm 组装层派生 errorCode（ADR-0042）：真拒绝 = TRUST_REJECTED、
// 委派 fail-closed = TRUST_DELEGATION_UNAVAILABLE（判据锚在 core/host-api.ts errorStatus 映射，
// tests/issue86-trust-triage.test.mjs 钉三层）。中文子串匹配随本刀退役——信任 403 与面板同进程
// 出品（dsh-m host-api 自 serve 客户端 bundle），无跨代际子串兼容需求。errorCode 缺席
// （旧形态/非信任错误）两判据恒 false，市场页回退裸错误 + 重试的既有形态。
/** 宿主真拒绝：不可信 Host/Origin/跨站——修访问配置。入参 = hooks.api() 透传的 err.errorCode。 */
export function isHostTrustRejection(errorCode) {
  return errorCode === 'TRUST_REJECTED'
}

/** 委派 fail-closed：宿主信任检查服务不可用——修宿主版本，不是访问配置。 */
export function isHostTrustDelegationUnavailable(errorCode) {
  return errorCode === 'TRUST_DELEGATION_UNAVAILABLE'
}
