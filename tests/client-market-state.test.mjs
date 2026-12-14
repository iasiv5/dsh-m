/**
 * 0.7.0 Task 8：市场 pure state 分区化——分区状态工厂 / 分区 query 规范化 / 分页 reset（含 sort）/
 * 页码窗口化 / 分区 chips（标签单一事实源） / 旧混排导出已删。
 * 直接 import 源文件，不依赖 DOM/React。
 * 运行：node --test tests/client-market-state.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import * as ms from '../src/client/market-state.js'
import { CATEGORIES } from '../lib/core/registry.js'
const {
  MARKET_PAGE_SIZES,
  DEFAULT_PAGE_SIZE,
  createZoneState,
  normalizeMarketQuery,
  resetPageOnFilterChange,
  normalizeMarketResponse,
  registryNotice,
  marketNotice,
  zoneChips,
  pageItems,
  searchSourceOf,
  mergeLatestFields,
  filterScrollKey,
  scrollBodyTop,
  preferredPagerBehavior,
} = ms

describe('旧混排导出已删除（0.7.0 Task 8）', () => {
  it('sortMergedItems / splitCategories / MARKET_PAGE_SIZE 不再导出', () => {
    assert.equal(ms.sortMergedItems, undefined)
    assert.equal(ms.splitCategories, undefined)
    assert.equal(ms.MARKET_PAGE_SIZE, undefined)
  })
})

describe('分区常量与状态工厂', () => {
  it('页大小档位 32/64/96，默认 32', () => {
    assert.deepEqual(MARKET_PAGE_SIZES, [32, 64, 96])
    assert.equal(DEFAULT_PAGE_SIZE, 32)
  })

  it('createZoneState：community 默认 downloads-desc；primary 策展序 sort=null', () => {
    assert.deepEqual(createZoneState('community'), {
      zone: 'community', query: '', category: null, sort: { field: 'downloads', dir: 'desc' }, offset: 0, limit: 32,
    })
    assert.deepEqual(createZoneState('primary'), {
      zone: 'primary', query: '', category: null, sort: null, offset: 0, limit: 96,
    }, 'primary 单页直出上限 96（Task 11）')
    assert.equal(createZoneState('nonsense').zone, 'community', '未知 zone 归 community')
  })
})

describe('normalizeMarketQuery（分区化）', () => {
  it('community 区：默认值 + slug 白名单 + limit clamp 1..96 默认 32 + sort 合法化', () => {
    const q = normalizeMarketQuery({}, 'community')
    assert.equal(q.zone, 'community')
    assert.equal(q.source, 'community')
    assert.equal(q.query, '')
    assert.equal(q.category, null)
    assert.equal(q.sort, null, '未传 sort 归 null（非法形状也归 null）')
    assert.equal(q.offset, 0)
    assert.equal(q.limit, 32)
    assert.equal(normalizeMarketQuery({ query: '  主题  ' }, 'community').query, '主题')
    assert.equal(normalizeMarketQuery({ category: 'memory' }, 'community').category, 'memory')
    assert.equal(normalizeMarketQuery({ category: 'tools' }, 'community').category, 'tools', '社区区接受同名 slug（真实计数键）')
    assert.equal(normalizeMarketQuery({ category: 'UI!!' }, 'community').category, null)
    assert.equal(normalizeMarketQuery({ limit: 1000 }, 'community').limit, 96)
    assert.equal(normalizeMarketQuery({ limit: 0 }, 'community').limit, 1)
    assert.equal(normalizeMarketQuery({ limit: Number.NaN }, 'community').limit, 32)
    assert.deepEqual(normalizeMarketQuery({ sort: { field: 'stars', dir: 'asc' } }, 'community').sort, { field: 'stars', dir: 'asc' })
    assert.equal(normalizeMarketQuery({ sort: { field: 'name', dir: 'asc' } }, 'community').sort, null, '非法字段归 null')
    assert.equal(normalizeMarketQuery({ sort: { field: 'stars', dir: 'up' } }, 'community').sort, null, '非法方向归 null')
  })

  it('primary 区：策展五桶 ∪ slug 白名单；sort 恒 null（策展序）', () => {
    const q = normalizeMarketQuery({}, 'primary')
    assert.equal(q.source, 'primary')
    assert.equal(normalizeMarketQuery({ category: 'essentials' }, 'primary').category, 'essentials')
    assert.equal(normalizeMarketQuery({ category: 'cui-picks' }, 'primary').category, 'cui-picks')
    assert.equal(normalizeMarketQuery({ category: 'memory' }, 'primary').category, 'memory')
    assert.equal(normalizeMarketQuery({ category: 'tools' }, 'primary').category, 'tools', '旧功能分类退出策展桶后仍可作开放 slug 命中自定义源')
    assert.equal(normalizeMarketQuery({ category: 'UI!!' }, 'primary').category, null)
    assert.equal(normalizeMarketQuery({ sort: { field: 'stars', dir: 'asc' } }, 'primary').sort, null)
  })

  it('primaryOnly 旧字段不再存在', () => {
    assert.equal('primaryOnly' in normalizeMarketQuery({}, 'community'), false)
  })
})

describe('searchSourceOf（0.9.25 跨区搜索）', () => {
  it('query 非空 → 全局 all（无视本区 source）；空 query → 本区浏览 source', () => {
    assert.equal(searchSourceOf({ query: 'x' }), 'all')
    assert.equal(searchSourceOf({ query: 'x', source: 'primary' }), 'all', '搜索态无视本区 source')
    assert.equal(searchSourceOf({ query: 'x', source: 'community' }), 'all')
    assert.equal(searchSourceOf({ query: '', source: 'community' }), 'community')
    assert.equal(searchSourceOf({ query: '', source: 'primary' }), 'primary')
    assert.equal(searchSourceOf({ source: 'primary' }), 'primary', '缺 query 键视为浏览态')
  })
  it('脏输入防御：非对象/缺 source → community 兜底', () => {
    assert.equal(searchSourceOf(undefined), 'community')
    assert.equal(searchSourceOf(null), 'community')
    assert.equal(searchSourceOf({}), 'community')
  })
})

describe('resetPageOnFilterChange（含 sort）', () => {
  const prev = { query: 'a', category: 'tools', sort: { field: 'downloads', dir: 'desc' }, offset: 100, limit: 24 }
  it('query/category/sort 变化归零 offset；同筛选保留', () => {
    assert.equal(resetPageOnFilterChange(prev, { ...prev, offset: 100 }).offset, 100)
    assert.equal(resetPageOnFilterChange(prev, { ...prev, query: 'b', offset: 100 }).offset, 0)
    assert.equal(resetPageOnFilterChange(prev, { ...prev, category: 'ui', offset: 100 }).offset, 0)
    assert.equal(resetPageOnFilterChange(prev, { ...prev, sort: { field: 'stars', dir: 'desc' }, offset: 100 }).offset, 0)
    assert.equal(resetPageOnFilterChange(prev, { ...prev, sort: { field: 'downloads', dir: 'desc' }, offset: 100 }).offset, 100, '同 sort 不重置')
  })
})

describe('pageItems 页码窗口化', () => {
  it('总页数 ≤ 7 全显', () => {
    assert.deepEqual(pageItems(1, 1), [1])
    assert.deepEqual(pageItems(3, 7), [1, 2, 3, 4, 5, 6, 7])
  })
  it('大总页数窗口：1 … n-1 n n+1 … last，首末页恒在', () => {
    assert.deepEqual(pageItems(1, 20), [1, 2, '...', 20])
    assert.deepEqual(pageItems(2, 20), [1, 2, 3, '...', 20])
    assert.deepEqual(pageItems(10, 20), [1, '...', 9, 10, 11, '...', 20])
    assert.deepEqual(pageItems(20, 20), [1, '...', 19, 20])
  })
  it('current 越界钳制；totalPages 脏值安全', () => {
    assert.deepEqual(pageItems(99, 8), [1, '...', 7, 8])
    assert.deepEqual(pageItems(1, 0), [1])
  })
})

describe('zoneChips 分区构建器', () => {
  const labels = {
    agi: 'AGI 架构探索', ui: 'UI 增强', tools: '工具与能力', theme: '主题与外观', memory: '记忆',
  }
  it('primary：策展分类固定序（0 计数也展示；装机必备之后为投资交易，宝玉专区之后为歸藏专区）', () => {
    const chips = zoneChips({ essentials: 3 }, labels, 'primary')
    assert.deepEqual(chips.map((c) => c.id), ['essentials', 'invest', 'cui-picks', 'baoyu', 'guizang', 'self-dev', 'tencent-lighthouse', 'watchlist'])
    assert.deepEqual(chips.map((c) => c.count), [3, 0, 0, 0, 0, 0, 0, 0])
    assert.deepEqual(chips.map((c) => c.labelKey), ['cat.essentials', 'cat.invest', 'cat.cui-picks', 'cat.baoyu', 'cat.guizang', 'cat.self-dev', 'cat.tencent-lighthouse', 'cat.watchlist'])
  })
  it('漂移守卫：精选 chips 键序 ≡ registry CATEGORIES（新增分类只改一处即红）', () => {
    assert.deepEqual(zoneChips({}, {}, 'primary').map((c) => c.id), [...CATEGORIES])
  })
  it('community：已知标签在前（含 ui/tools 真实计数键）、未知 slug 尾组、0 计数跳过', () => {
    const counts = { market: 1, tools: 5, ui: 7, search: 0, other: 0, agi: 10, theme: 4, 'brand-new-slug': 2, 'empty-slug': 0 }
    const chips = zoneChips(counts, labels, 'community')
    const ids = chips.map((c) => c.id)
    assert.ok(ids.includes('agi') && ids.includes('ui') && ids.includes('tools'), '社区区含同名真实计数键')
    assert.ok(!ids.includes('search') && !ids.includes('other'), '0 计数键不进社区区')
    assert.ok(!ids.includes('empty-slug'), '0 计数未知分类跳过')
    assert.equal(ids[ids.length - 1], 'brand-new-slug', '未知 slug 尾组')
    assert.equal(chips.find((c) => c.id === 'agi').label, 'AGI 架构探索')
    assert.equal(chips.find((c) => c.id === 'brand-new-slug').label, 'brand-new-slug', '未知 slug 原样渲染')
  })
  it('脏输入安全', () => {
    assert.deepEqual(zoneChips(null, null, 'community'), [])
    assert.equal(zoneChips(null, null, 'primary').length, 8)
  })
})

describe('normalizeMarketResponse（保留语义 + categoryLabels/categoryLabelsEn 透传）', () => {
  it('完整响应原样收敛 + community.categoryLabels 收敛', () => {
    const raw = {
      items: [{ id: 'a', name: 'A', installed: true, outdated: false }],
      total: 10, offset: 0, limit: 24,
      categoryCounts: { tools: 10, market: 0 },
      registryState: { source: 'custom-file', status: 'ready', isDefault: false, stale: false, count: 10 },
      installedComplete: true, latestComplete: true, latestTimedOut: false,
      community: {
        enabled: true, status: 'ready', acceptedCount: 2,
        categoryLabels: { theme: '主题与外观', bad: 42 },
        categoryLabelsEn: { theme: 'Themes & Appearance', bad: 42 },
      },
    }
    const page = normalizeMarketResponse(raw)
    assert.equal(page.items.length, 1)
    assert.equal(page.total, 10)
    assert.equal(page.community.categoryLabels.theme, '主题与外观')
    assert.equal(page.community.categoryLabels.bad, undefined, '非 string 值剔除')
    assert.equal(page.community.categoryLabelsEn.theme, 'Themes & Appearance')
    assert.equal(page.community.categoryLabelsEn.bad, undefined, '非 string 值剔除')
  })

  it('sourceCounts 收敛（0.9.25）：形状合法透传；缺失/畸形不产生键（摘要行降级信号）', () => {
    const ok = normalizeMarketResponse({ items: [], total: 0, offset: 0, limit: 24, sourceCounts: { primary: 2, community: 3 } })
    assert.deepEqual(ok.sourceCounts, { primary: 2, community: 3 })
    for (const raw of [{}, { sourceCounts: 'x' }, { sourceCounts: { primary: 1 } }, { sourceCounts: { primary: 'a', community: 2 } }, { sourceCounts: [1, 2] }]) {
      const page = normalizeMarketResponse(raw)
      assert.equal('sourceCounts' in page, false, JSON.stringify(raw))
    }
  })

  it('缺失/错误字段给出安全空页；community 缺省形状不伪造', () => {
    for (const raw of [null, undefined, {}, { items: 'nope' }, { items: [1, 2] }]) {
      const page = normalizeMarketResponse(raw)
      assert.ok(Array.isArray(page.items))
      assert.equal(typeof page.total, 'number')
      assert.equal(page.registryState.status, 'unavailable')
      assert.equal(page.installedComplete, false)
    }
    const empty = normalizeMarketResponse(null)
    assert.deepEqual(empty.items, [])
    assert.deepEqual(empty.categoryCounts, {})
    assert.equal(empty.community.status, 'disabled')
    assert.equal(empty.community.categoryLabels, undefined)
    assert.equal(empty.community.categoryLabelsEn, undefined)
  })
})

describe('registryNotice / marketNotice（0.7.1：信息性来源横幅退役）', () => {
  it('短状态只保留错误态 unavailable；默认/自定义/缓存 stale 一律 null（不泄露路径）', () => {
    const leaky = { isDefault: false, status: 'ready', stale: false, configuredAddress: '/home/user/secret/registry.json' }
    assert.equal(registryNotice(leaky, 42), null)
    assert.ok(!JSON.stringify(registryNotice(leaky, 42)).includes('/home/user'))
    assert.equal(registryNotice({ isDefault: true, status: 'ready', stale: false }, 10), null, '默认清单 ready → 无横幅')
    assert.equal(registryNotice({ isDefault: false, status: 'ready', stale: false }, 10), null, '自定义清单 ready → 无横幅')
    assert.equal(registryNotice({ isDefault: true, status: 'stale', stale: true }, 10), null, '缓存 stale → 无横幅（0.7.0 前恒挂的噪音）')
    assert.deepEqual(registryNotice({ status: 'unavailable' }), { key: 'notice.unavailable' }, '错误态保留')
  })
  it('双源语义：主 down+社区 up → communityFallback；社区 stale → 无横幅（0.9.15+ 退役，状态由设置页承接）；旗标独立于 notice 键', () => {
    const fallback = marketNotice({ isDefault: true, status: 'unavailable', stale: false }, { enabled: true, status: 'ready' })
    assert.equal(fallback.communityFallback, true)
    assert.deepEqual(fallback.notice, { key: 'notice.unavailable' }, 'unavailable 仍在场')
    const staleOnly = marketNotice({ isDefault: true, status: 'stale', stale: true }, { status: 'stale' })
    assert.equal(staleOnly.communityStale, undefined, '社区 stale 横幅退役（SWR 时代 stale 是设计常态态，不打扰用户；状态由设置页承接）')
    assert.equal(staleOnly.notice, undefined, '主清单仅 stale（可用）→ 无错误横幅')
    const silent = marketNotice({ isDefault: true, status: 'ready', stale: false }, { status: 'unavailable' })
    assert.notEqual(silent.communityStale, true)
    assert.notEqual(silent.communityFallback, true)
    assert.equal(silent.notice, undefined)
  })
})

// ---------- 0.9.45 两段加载（ADR-0013）：会话内徽标不回退 ----------

describe('mergeLatestFields（0.9.45 两段加载：会话内徽标不回退）', () => {
  const full = { id: 'a', latestVersion: '2.0.0', outdated: true }
  it('next 缺 latest 族而 prev 有 → 按 id 叠加', () => {
    const out = mergeLatestFields([{ id: 'a', name: 'A' }], [full])
    assert.equal(out[0].latestVersion, '2.0.0')
    assert.equal(out[0].outdated, true)
  })
  it('next 已有值的一律不覆盖（探测结果权威）', () => {
    const out = mergeLatestFields([{ id: 'a', latestVersion: '3.0.0' }], [full])
    assert.equal(out[0].latestVersion, '3.0.0')
  })
  it('latestError 族字段参与叠加；prev 无值不产出键', () => {
    const out = mergeLatestFields([{ id: 'b' }], [{ id: 'b', latestError: '超时', latestErrorCode: 'timeout' }])
    assert.equal(out[0].latestError, '超时')
    assert.equal(out[0].latestErrorCode, 'timeout')
    assert.equal('latestVersion' in out[0], false)
  })
  it('无可叠加 → 返回原引用；非数组/空 prev 入参原样返回', () => {
    const next = [{ id: 'a', latestVersion: '1.0.0' }]
    assert.equal(mergeLatestFields(next, [full]), next)
    assert.equal(mergeLatestFields(null, [full]), null)
    const next2 = [{ id: 'x' }]
    assert.equal(mergeLatestFields(next2, []), next2, '空 prev 直接返回 next 引用')
  })
  it('不可变：不改动入参对象', () => {
    const nextItem = { id: 'a' }
    mergeLatestFields([nextItem], [full])
    assert.equal(nextItem.latestVersion, undefined)
  })
})

describe('marketResponseEquivalent（C3 零增量提交守卫：JSON 值语义递归比较）', () => {
  const eq = ms.marketResponseEquivalent
  it('同引用 → true；null/非对象混比 → false', () => {
    const x = { items: [] }
    assert.equal(eq(x, x), true)
    assert.equal(eq(null, x), false)
    assert.equal(eq(x, null), false)
    assert.equal(eq(null, null), true)
    assert.equal(eq('a', 'a'), true)
  })
  it('等值不同身份（items 嵌套 + categoryCounts + community.errors）→ true', () => {
    const a = {
      items: [{ id: 'p1', name: 'n', outdated: false, screenshots: ['u1'] }],
      total: 1,
      categoryCounts: { tools: 1 },
      community: { enabled: true, errors: ['e1'] },
    }
    const b = JSON.parse(JSON.stringify(a))
    assert.equal(eq(a, b), true)
  })
  it('标量差（total）/ 元素字段差（outdated）/ 长度差 → false', () => {
    const base = { items: [{ id: 'p1', outdated: false }], total: 1 }
    assert.equal(eq(base, { ...base, total: 2 }), false)
    assert.equal(eq(base, { items: [{ id: 'p1', outdated: true }], total: 1 }), false)
    assert.equal(eq(base, { items: [{ id: 'p1' }, { id: 'p2' }], total: 2 }), false)
  })
  it('categoryCounts 值差 / 数组 vs 普通对象 → false', () => {
    const a = { categoryCounts: { tools: 1 } }
    assert.equal(eq(a, { categoryCounts: { tools: 2 } }), false)
    assert.equal(eq({ items: [] }, { items: {} }), false)
  })
  it('undefined 与缺席键等价（JSON 值语义）', () => {
    assert.equal(eq({ a: 1, b: undefined }, { a: 1 }), true)
    assert.equal(eq({ a: 1 }, { a: 1, b: undefined }), true)
  })
})

// ---------- C3 接线结构锚（收藏批量 stale 随 FavoriteZone 迁 favorite-zone.jsx——ADR-0023 T10；fetchPage 守卫已随 T9 迁 hooks.js） ----------
describe('C3 接线结构锚（收藏批量 stale + fetchPage 零增量守卫）', () => {
  const favSrc = readFileSync(new URL('../src/client/favorite-zone.jsx', import.meta.url), 'utf8')

  it('stale 检查批量化（0.9.87 FP2）：单次 market-ids-exist，失败保守全 stale', () => {
    assert.ok(favSrc.includes('api("market-ids-exist", { ids: list.map((f) => f.id) })'), '收藏 stale 检查必须单发批量 market-ids-exist（取代逐收藏 market 扇出）')
    // 0.10.7：多行锚改单行锚（CRLF 工作树上含 \n 的锚恒真，028 §4 第 3 项）——catch 臂清空句全仓恰一处
    assert.equal(favSrc.split('present = new Set();').length - 1, 2, 'API 失败 → 空 Set = 全部保守 stale（let 初始化 + catch 清空恰两处）')
    assert.ok(!favSrc.includes('api("market", { query: fav.id'), '不得回退逐收藏 market 扇出')
  })
  it('收藏头像接线（2026-10-31）：icons 同批消费 + 三层装配单源 withFavoriteIcons', () => {
    assert.ok(favSrc.includes('if (res && res.icons && typeof res.icons === "object") iconsById = res.icons;'), 'icons 判缺容错消费在（旧宿主无键 → null 回退）')
    assert.ok(favSrc.includes('setCheck({ staleIds: stale.map((f) => f.id), iconsById, statsById })'), 'iconsById/statsById 随 stale 检查同批入 state（零新增请求）')
    assert.ok(favSrc.includes('withFavoriteIcons(s, check && check.iconsById, installedIcons)'), 'Icon entry 三层装配单源在（目录覆盖 → 快照 → 已装 join）')
    assert.ok(favSrc.includes('import { withFavoriteIcons } from "./icon-view.js"'), '纯逻辑 import 在（DOM-free 直测于 client-icon-view）')
  })
  it('收藏统计接线（2026-11-13）：stats 同批消费 + 快照覆盖单源 withFavoriteStats', () => {
    assert.ok(favSrc.includes('if (res && res.stats && typeof res.stats === "object") statsById = res.stats;'), 'stats 判缺容错消费在（旧宿主无键 → null 回退）')
    assert.ok(favSrc.includes('withFavoriteStats(fav.snapshot, check && check.statsById)'), '收藏卡统计覆盖单源在（目录现值覆盖 → 快照保留）')
    assert.ok(favSrc.includes('import { partitionStale, withFavoriteStats } from "./favorites.js"'), '纯逻辑 import 在（DOM-free 直测于 client-favorites）')
  })
  it('fetchPage 零增量守卫：内容等价不提交，loading 照常收口（ADR-0023 T9：useMarketData 迁 hooks.js，锚随迁）', () => {
    const hooksSrc = readFileSync(new URL('../src/client/hooks.js', import.meta.url), 'utf8')
    assert.ok(hooksSrc.includes('if (!marketResponseEquivalent(prevData, merged)) setData(merged);'), '守卫调用逐字锚')
    assert.ok(hooksSrc.includes('import { normalizeMarketQuery, createZoneState, normalizeMarketResponse, searchSourceOf, resetPageOnFilterChange, mergeLatestFields, marketResponseEquivalent } from "./market-state.js"'), 'hooks.js import 行导入 marketResponseEquivalent')
  })
})

// ---------- 翻页回顶（pager scroll-to-top）：筛选身份键 + 容器直滚原语（2026-10-25 方案 C） ----------
describe('filterScrollKey（筛选身份键，GLOSSARY）', () => {
  const base = () => normalizeMarketQuery({}, 'community')
  it('同入参恒同串（不回顶白名单回归锚：reload/后台换新键不变）', () => {
    assert.equal(filterScrollKey('community', base()), filterScrollKey('community', base()))
  })
  it('仅 offset 不同 → 键相同（页移动绝不触发 Layer-2 的核心锚）', () => {
    const a = { ...base(), offset: 0 }
    const b = { ...base(), offset: 64 }
    assert.equal(filterScrollKey('community', a), filterScrollKey('community', b))
  })
  it('query 文本变化 → 键变化', () => {
    assert.notEqual(filterScrollKey('community', base()), filterScrollKey('community', { ...base(), query: 'skins' }))
  })
  it('category 变化（null ↔ slug）→ 键变化', () => {
    assert.notEqual(filterScrollKey('community', base()), filterScrollKey('community', { ...base(), category: 'theme' }))
  })
  it('sort：null ↔ object / field 变 / dir 变 → 键变化', () => {
    const s = { field: 'downloads', dir: 'desc' }
    assert.notEqual(filterScrollKey('community', base()), filterScrollKey('community', { ...base(), sort: s }))
    assert.notEqual(filterScrollKey('community', { ...base(), sort: s }), filterScrollKey('community', { ...base(), sort: { ...s, dir: 'asc' } }))
    assert.notEqual(filterScrollKey('community', { ...base(), sort: s }), filterScrollKey('community', { ...base(), sort: { ...s, field: 'stars' } }))
  })
  it('limit 变化 → 键变化', () => {
    assert.notEqual(filterScrollKey('community', base()), filterScrollKey('community', { ...base(), limit: 96 }))
  })
  it('zone 变化 → 键变化', () => {
    assert.notEqual(filterScrollKey('community', base()), filterScrollKey('primary', normalizeMarketQuery({}, 'primary')))
  })
  it('favorites（query=undefined）稳定且不抛', () => {
    assert.equal(filterScrollKey('favorites', undefined), filterScrollKey('favorites', undefined))
  })
})

describe('scrollBodyTop / preferredPagerBehavior（回顶原语，GLOSSARY）', () => {
  it('scrollTo 函数容器：逐次 {top:0, behavior 原样}', () => {
    const calls = []
    const el = { scrollTo: (opts) => calls.push(opts) }
    scrollBodyTop(el, 'smooth')
    scrollBodyTop(el, 'instant')
    assert.deepEqual(calls, [{ top: 0, behavior: 'smooth' }, { top: 0, behavior: 'instant' }])
  })
  it('无 scrollTo 的容器：回退 scrollTop = 0', () => {
    const el = { scrollTop: 128 }
    scrollBodyTop(el, 'smooth')
    assert.equal(el.scrollTop, 0)
  })
  it('el 为 null/undefined：no-op 不抛', () => {
    scrollBodyTop(null, 'smooth')
    scrollBodyTop(undefined, 'instant')
  })
  it('node/SSR 环境（无 matchMedia）：preferredPagerBehavior 默认 smooth', () => {
    assert.equal(preferredPagerBehavior(), 'smooth')
  })
})
