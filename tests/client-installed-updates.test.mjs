/**
 * 已装页两段加载合并/统计纯逻辑（ADR-0008）+ 0.10.0 降级恢复站点接线结构锚。
 * 运行：node --test tests/client-installed-updates.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'

import { applyInstalledUpdates, installedUpdateStats, batchUpgradeOrder, classifyBatchOutcome, summarizeBatch, summarizeUnsupportedReasons, skippedUnsupportedNotice, BATCH_SELF_PKG } from '../src/client/installed-updates.js'

const base = { pkg: 'a', name: 'A', version: '1.0.0' }
const upd = (over = {}) => ({
  pkg: 'a', latestVersion: '2.0.0', latestTag: null, latestSha: null,
  outdated: true, latestError: null, latestErrorCode: null, ...over,
})

describe('applyInstalledUpdates', () => {
  it('七字段按 pkg 落位：outdated 与 latestError 项都在 updates 内', () => {
    const items = [{ ...base }, { pkg: 'b', name: 'B', version: '1.0.0' }]
    const updates = [
      upd(),
      { pkg: 'b', latestVersion: null, latestTag: null, latestSha: null, outdated: false, latestError: '更新检查未完成：超时', latestErrorCode: 'timeout' },
    ]
    const merged = applyInstalledUpdates(items, updates)
    assert.equal(merged[0].latestVersion, '2.0.0')
    assert.equal(merged[0].outdated, true)
    assert.equal(merged[1].latestError, '更新检查未完成：超时')
    assert.equal(merged[1].latestErrorCode, 'timeout')
    assert.equal(merged[1].outdated, false)
  })

  it('updates 缺席的 pkg 原样保留；未知 pkg 忽略', () => {
    const items = [{ ...base }, { pkg: 'c', name: 'C', version: '0.1.0' }]
    const merged = applyInstalledUpdates(items, [upd()])
    assert.equal(merged[1].latestVersion, undefined)
    assert.deepEqual(merged[1], { pkg: 'c', name: 'C', version: '0.1.0' })
  })

  it('不可变：原数组与原 item 对象不被改写', () => {
    const item = { ...base }
    const items = [item]
    applyInstalledUpdates(items, [upd()])
    assert.deepEqual(item, { pkg: 'a', name: 'A', version: '1.0.0' })
    assert.equal(items.length, 1)
  })

  it('items/updates 非数组安全降级', () => {
    assert.deepEqual(applyInstalledUpdates(null, [upd()]), [])
    assert.deepEqual(applyInstalledUpdates([{ ...base }], 'nope'), [{ ...base }])
    assert.deepEqual(applyInstalledUpdates(undefined, undefined), [])
  })
})

describe('installedUpdateStats', () => {
  it('分别计数 outdated 与 latestError；null 安全', () => {
    const items = [
      { pkg: 'a', outdated: true },
      { pkg: 'b', outdated: false, latestError: '更新检查未完成：超时' },
      { pkg: 'c', outdated: true, latestError: 'GitHub 更新检查预算已用尽' },
      { pkg: 'd', outdated: false },
    ]
    assert.deepEqual(installedUpdateStats(items), { outdatedCount: 2, incompleteCount: 2 })
    assert.deepEqual(installedUpdateStats(null), { outdatedCount: 0, incompleteCount: 0 })
  })
})

// ---------- issue #10 修复③：「全部更新」批量定序——dsh-m 自升级收尾（pure） ----------
describe('batchUpgradeOrder（issue #10：dsh-m 收尾定序；自换装永无同批后续项）', () => {
  it('① dsh-m 固定收尾，普通项保持列表序在前；targets 元素是原 item 引用', () => {
    const self = { pkg: 'dsh-m', outdated: true }
    const b = { pkg: 'b', outdated: true }
    const c = { pkg: 'c', outdated: true }
    const items = [self, { pkg: 'a', outdated: false }, b, c]
    const { targets, selfIncluded } = batchUpgradeOrder(items)
    assert.deepEqual(targets.map((t) => t.pkg), ['b', 'c', 'dsh-m'], '普通项列表序在前 + 自升级收尾')
    assert.equal(selfIncluded, true)
    assert.equal(targets[2], self, '引用原 item 对象（latestVersion 等视图字段随原对象）')
  })

  it('② 无 dsh-m：targets 全部按列表序，selfIncluded=false（提示不渲染）', () => {
    const items = [{ pkg: 'x', outdated: true }, { pkg: 'y', outdated: true }]
    assert.deepEqual(batchUpgradeOrder(items), { targets: items, selfIncluded: false, unsupported: [] })
  })

  it('③ 只有 dsh-m outdated：targets 仅含自身，selfIncluded=true（批量退化为单点收尾升级）', () => {
    const self = { pkg: 'dsh-m', outdated: true }
    const { targets, selfIncluded } = batchUpgradeOrder([self, { pkg: 'z', outdated: false }])
    assert.deepEqual(targets, [self])
    assert.equal(selfIncluded, true)
  })

  it('④ 非数组/垃圾项/非 outdated 安全降级', () => {
    assert.deepEqual(batchUpgradeOrder(null), { targets: [], selfIncluded: false, unsupported: [] })
    assert.deepEqual(batchUpgradeOrder('nope'), { targets: [], selfIncluded: false, unsupported: [] })
    assert.deepEqual(batchUpgradeOrder([null, 'x', { pkg: 'a', outdated: false }, { outdated: true }]), { targets: [], selfIncluded: false, unsupported: [] })
  })

  it('⑤ BATCH_SELF_PKG 单点常量 = dsh-m（与 core profile-ops SELF_PKG 同值；客户端字面唯一处）', () => {
    assert.equal(BATCH_SELF_PKG, 'dsh-m')
  })
})

// ---------- ADR-0026：批量三态纯逻辑（issue #30，评审 F1/F2/N4） ----------
describe('ADR-0026：batchUpgradeOrder 排除 unsupported + classifyBatchOutcome + summarizeBatch', () => {
  it('① unsupported outdated 项不入 targets、进 unsupported；普通项与 self 收尾定序不变', () => {
    const a = { pkg: 'a', outdated: true }
    const b = { pkg: 'b', outdated: true, upgradePath: 'unsupported' }
    const self = { pkg: 'dsh-m', outdated: true }
    const { targets, selfIncluded, unsupported } = batchUpgradeOrder([a, b, self, { pkg: 'c', outdated: false }])
    assert.deepEqual(targets, [a, self], 'unsupported 排除后普通项 + dsh-m 收尾')
    assert.deepEqual(unsupported, [b])
    assert.equal(selfIncluded, true)
  })

  it('② classifyBatchOutcome 五例（评审 F1：字段缺席缺省 target，systemic 须显式）', () => {
    assert.equal(classifyBatchOutcome({ ok: true }), 'ok')
    assert.equal(classifyBatchOutcome({ failureClass: 'systemic' }), 'systemic')
    assert.equal(classifyBatchOutcome({ failureClass: 'target' }), 'target')
    assert.equal(classifyBatchOutcome({}), 'target', '字段缺席（服务端未标注）→ target')
    assert.equal(classifyBatchOutcome({ needsBuildApproval: true }), 'target', 'build 审批等待属目标级')
  })

  it('③ summarizeBatch：systemic>0 → stopped；skippedUnsupported 由调用方传入（N4 形状）', () => {
    const ok = { pkg: 'a', outcome: 'ok' }
    const tgt = { pkg: 'b', outcome: 'target' }
    const sys = { pkg: 'c', outcome: 'systemic' }
    assert.deepEqual(
      summarizeBatch([ok, tgt, sys], 2),
      { targetFailed: 1, systemic: 1, skippedUnsupported: 2, stopped: true },
    )
    assert.deepEqual(
      summarizeBatch([ok, tgt], 0),
      { targetFailed: 1, systemic: 0, skippedUnsupported: 0, stopped: false },
    )
  })
})

// ---------- 0.10.0 Task 10：降级恢复结局站点接线（main.jsx 源串结构锚；单行锚——避开 CRLF 多行锚陷阱） ----------
describe('降级恢复站点接线（0.10.0 Task 10：市场卡 + 已装列表两处升级站点；#36 出仓后降级分支单源 upgrade-flow，站点消费薄壳化）', () => {
  const marketTabSrc = readFileSync(new URL('../src/client/market-tab.jsx', import.meta.url), 'utf8')
  const installedTabSrc = readFileSync(new URL('../src/client/installed-tab.jsx', import.meta.url), 'utf8')
  const both = marketTabSrc + '\n' + installedTabSrc
  const _src = both
  const count = (needle) => both.split(needle).length - 1

  it('① 降级分支单源编排（#36 出仓：upgrade-flow 恰一处；两薄壳消费 performUpgradeFlow）', () => {
    const flowSrc = readFileSync(new URL('../src/client/upgrade-flow.js', import.meta.url), 'utf8')
    assert.equal(flowSrc.split('const degraded = oc.degradedOutcome(res);').length - 1, 1, '降级分支恰一处（编排单源）')
    assert.ok(marketTabSrc.split('performUpgradeFlow(').length - 1 >= 1, '市场卡薄壳消费编排')
    assert.ok(installedTabSrc.split('performUpgradeFlow(').length - 1 >= 1, '已装列表薄壳消费编排')
  })

  it('② 降级分支 warn 通知、不进 upgradeOkText 成功臂（编排单源恰一处）', () => {
    const flowSrc = readFileSync(new URL('../src/client/upgrade-flow.js', import.meta.url), 'utf8')
    assert.equal(flowSrc.split('if (degraded) {').length - 1, 1)
    assert.equal(flowSrc.split("notify({ kind: 'warn', text: degraded.text });").length - 1, 1, '降级走 warn（零「升级成功 vX→vY」路径）')
  })

  it('③ 市场卡站点同步 setInstallNote 降级句（noteSink 包装恰一处；已装列表站点无 installNote 惯例）', () => {
    assert.equal(count('setInstallNote({ id: it.id, kind: s.kind, text: s.text })'), 1)
  })

  it('④ 文案键各语同层：op.degraded zh 逐字 + 各语在位（dicts 词典面——ADR-0041）', () => {
    assert.equal(DICTS.zh['op.degraded'], '升级失败：新版安装未成功，已自动恢复旧版 {restoredTo}——插件当前可用，可稍后重试。', 'zh 字典逐字锚')
    for (const id of DICT_IDS) assert.equal(typeof DICTS[id]['op.degraded'], 'string', `${id} 缺 op.degraded`)
  })
})

// ---------- 0.10.3（挂账 1 数据面）：升级目标版随 enqueue 落 meta（中断恢复对账的比对依据） ----------
// 0.10.20（2026-10-26 真机实证）：增 from（入队时实装版）——中断恢复对账改判后行内渲染 v旧→v新 的原版本号数据源
// ADR-0023 T10：chip 站点锚（:97）随 DshmVersionChip 迁 version-chip.jsx；其余站点留 main.jsx
describe('升级 enqueue meta 携带 toVersion + from（0.10.3 单行锚；0.10.20 增 from；ADR-0023 T11：站点随 Tab/chip 出仓分锚）', () => {
  const versionChipSrc = readFileSync(new URL('../src/client/version-chip.jsx', import.meta.url), 'utf8')
  const marketTabSrc = readFileSync(new URL('../src/client/market-tab.jsx', import.meta.url), 'utf8')
  const installedTabSrc = readFileSync(new URL('../src/client/installed-tab.jsx', import.meta.url), 'utf8')
  const src = marketTabSrc + '\n' + installedTabSrc
  const _count = (needle) => src.split(needle).length - 1

  it('① chip 静默升级以运行时探测的 latest 为目标版、运行中版本为 from（version-chip.jsx——ADR-0023 T10）', () => {
    assert.equal(versionChipSrc.split('{ npm: "dsh-m", from: version, toVersion: state.latest }').length - 1, 1)
  })

  it('② 已装列表以 updates 合并的 latestVersion 为目标版、当前实装 it.version 为 from（installed-tab.jsx；#36 薄壳平铺传参形态）', () => {
    assert.equal(installedTabSrc.split('from: it.version, toVersion: it.latestVersion').length - 1, 1)
  })

  it('③ 市场卡以卡片 latest 为目标版、当前实装 it.installedVersion 为 from（升级站点 meta 原为空对象，第 4 参落 meta；market-tab.jsx；#36 薄壳平铺传参形态）', () => {
    assert.equal(marketTabSrc.split('from: it.installedVersion, toVersion: it.latest').length - 1, 1, '市场卡 doUpgrade meta 锚')
  })
})

// ADR-0026：面板批量三态接线源锚（as-built：#36 出仓后 classifyBatchOutcome 单源在
// upgrade-flow.js（installed-tab 薄壳经 performUpgradeFlow 透传三态）/ summarizeBatch 消费
// failureClass——failureClass 字面读取单源在 installed-updates.js）
describe('ADR-0026：installed-tab 批量三态接线（源结构锚，出现次数语义）', () => {
  const src = readFileSync(new URL('../src/client/installed-tab.jsx', import.meta.url), 'utf8')
  const flowSrc = readFileSync(new URL('../src/client/upgrade-flow.js', import.meta.url), 'utf8')
  it('classifyBatchOutcome 接线 ≥1（#36 出仓后单源在 upgrade-flow）', () => {
    assert.ok(flowSrc.split('classifyBatchOutcome').length - 1 >= 1, `flow 实得 ${flowSrc.split('classifyBatchOutcome').length - 1}`)
    assert.ok(src.split('performUpgradeFlow(').length - 1 >= 1, '薄壳经编排透传三态')
  })
  it('summarizeBatch 接线 ≥1', () => {
    assert.ok(src.split('summarizeBatch').length - 1 >= 1, `实得 ${src.split('summarizeBatch').length - 1}`)
  })
})

// ---------- #35：批量升级跳过提示按成因分组（分桶 + 拼接，DOM-free 纯函数） ----------
describe('#35 summarizeUnsupportedReasons / skippedUnsupportedNotice', () => {
  const item = (reason) => ({ pkg: 'p', upgradePathReason: reason })

  it('① 分桶计数：三码各归其桶；缺席/非闭集码/垃圾项归 other；非数组全零', () => {
    const counts = summarizeUnsupportedReasons([
      item('local-spec'),
      item('local-spec'),
      item('github-spec-unparseable'),
      item('source-unresolvable'),
      item(undefined),
      item('weird-code'),
      null,
    ])
    assert.deepEqual(counts, { 'local-spec': 2, 'github-spec-unparseable': 1, 'source-unresolvable': 1, other: 3 })
    assert.deepEqual(summarizeUnsupportedReasons([]), { 'local-spec': 0, 'github-spec-unparseable': 0, 'source-unresolvable': 0, other: 0 })
    assert.deepEqual(summarizeUnsupportedReasons('junk'), { 'local-spec': 0, 'github-spec-unparseable': 0, 'source-unresolvable': 0, other: 0 })
  })

  it('② 拼接：单桶单段、多桶固定序（local-spec → github-spec-unparseable → source-unresolvable → other）、全零 → null', () => {
    const seen = []
    const lookup = (key, params) => { seen.push([key, params]); return `${key}(${params.n})` }
    assert.equal(skippedUnsupportedNotice([item('local-spec')], lookup), 'installed.upgradeBatch.skipped.local-spec(1)')
    const multi = skippedUnsupportedNotice([item('source-unresolvable'), item('local-spec'), item(undefined), item('github-spec-unparseable')], lookup)
    assert.equal(multi, [
      'installed.upgradeBatch.skipped.local-spec(1)',
      'installed.upgradeBatch.skipped.github-spec-unparseable(1)',
      'installed.upgradeBatch.skipped.source-unresolvable(1)',
      'installed.upgradeBatch.skipped.other(1)',
    ].join(' '))
    assert.equal(skippedUnsupportedNotice([], lookup), null)
    assert.deepEqual(seen[0], ['installed.upgradeBatch.skipped.local-spec', { n: 1 }], 'lookup 键与 {n} 参数形态')
  })

  it('③ 接线源锚：installed-tab.jsx 经 skippedUnsupportedNotice 消费，退役键无 lookup 残留', () => {
    const src = readFileSync(new URL('../src/client/installed-tab.jsx', import.meta.url), 'utf8')
    assert.ok(src.split('skippedUnsupportedNotice').length - 1 >= 1, `实得 ${src.split('skippedUnsupportedNotice').length - 1}`)
    assert.ok(!src.includes('skippedUnsupported"'), '退役键不得残留 lookup 直接量')
  })
})

describe('聚合口径排除意图停用（ADR-0033，issue #53/#59）', () => {
  const mk = (pkg, over = {}) => ({ ...base, pkg, name: pkg.toUpperCase(), version: '1.0.0', ...over })
  const out = (over = {}) => ({ outdated: true, ...over })

  it('① 意图停用项不入 outdatedCount、不入 targets', () => {
    const items = [
      mk('on', out()),
      mk('off', out({ userDisabled: true })),
    ]
    assert.equal(installedUpdateStats(items).outdatedCount, 1)
    const batch = batchUpgradeOrder(items)
    assert.equal(batch.targets.length, 1)
    assert.equal(batch.targets[0].pkg, 'on')
  })

  it('② 门控挡下（enabled:false 无 userDisabled 键）照旧计入', () => {
    const items = [mk('gated', out({ enabled: false }))]
    assert.equal(installedUpdateStats(items).outdatedCount, 1)
    assert.equal(batchUpgradeOrder(items).targets.length, 1)
  })

  it('③ 加载失败（phase failed）与 no-entry 纯依赖照旧计入', () => {
    const items = [mk('failed', out({ phase: 'failed' })), mk('deplib', out({ lockReason: 'no-entry' }))]
    assert.equal(installedUpdateStats(items).outdatedCount, 2)
    assert.equal(batchUpgradeOrder(items).targets.length, 2)
  })

  it('④ self（dsh-m）照旧收尾，即便列表里还有停用项', () => {
    const items = [mk('off', out({ userDisabled: true })), mk('dsh-m', out())]
    const batch = batchUpgradeOrder(items)
    assert.equal(batch.targets.length, 1)
    assert.equal(batch.targets[0].pkg, 'dsh-m')
    assert.equal(batch.selfIncluded, true)
  })

  it('⑤ userDisabled:false 显式值视为非停用', () => {
    const items = [mk('on2', out({ userDisabled: false }))]
    assert.equal(installedUpdateStats(items).outdatedCount, 1)
    assert.equal(batchUpgradeOrder(items).targets.length, 1)
  })

  it('⑥ 混合形态钉子（评审 R2-P6）：userDisabled:true 且 enabled:true 且 outdated 仍被排除', () => {
    const items = [mk('weird', out({ enabled: true, userDisabled: true }))]
    assert.equal(installedUpdateStats(items).outdatedCount, 0)
    assert.equal(batchUpgradeOrder(items).targets.length, 0)
  })

  it('⑦ incompleteCount 不受本役影响（latestError 计数口径不变）', () => {
    const items = [mk('err', out({ userDisabled: true, latestError: '更新检查未完成：超时', latestErrorCode: 'timeout' }))]
    assert.equal(installedUpdateStats(items).incompleteCount, 1)
    assert.equal(installedUpdateStats(items).outdatedCount, 0)
  })
})

describe('批量收录只看 outdated（issue #116 底线锚：领先 tag 形态不许纳入降级目标）', () => {
  // core 消解（outdatedOfProbe）后领先 tag 形态 outdated=false——批量收录判据只看 outdated，
  // latestTag/latestSha 在场也不得构成收录理由（防未来改 batchUpgradeOrder 过滤条件时重开降级面）
  it('领先 tag 形态（outdated:false + latestTag/latestSha 在场）不入 targets 也不入 unsupported', () => {
    const items = [{ pkg: 'lead', name: 'Lead', version: '0.3.0', outdated: false, latestTag: 'v0.2.0', latestSha: '161d9abdace38430042df5ed0380c5e37031581b', upgradePath: 'catalog' }]
    const batch = batchUpgradeOrder(items)
    assert.equal(batch.targets.length, 0)
    assert.equal(batch.unsupported.length, 0)
  })
  it('红点统计同口径：领先形态不计入 outdatedCount', () => {
    const items = [{ pkg: 'lead', name: 'Lead', version: '0.3.0', outdated: false, latestTag: 'v0.2.0', latestSha: 'a', userDisabled: true }]
    assert.equal(installedUpdateStats(items).outdatedCount, 0)
  })
})

// ---------- issue #126 ⑤：blocked 项不入批量升级（outdated 已被 core 归 false，显式锚） ----------
describe('issue #126：blocked 项不入批量升级', () => {
  it('blocked 项（outdated=false + upgradeBlocked）不进 targets，兼容可升级项照常入队', () => {
    const items = [
      { ...base, outdated: false, upgradeBlocked: { target: '0.9.90', runtime: '0.4.0-alpha.1', unmet: { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' } } },
      { ...base, pkg: 'b', name: 'B', outdated: true, latestVersion: '2.0.0' },
    ]
    const { targets, unsupported } = batchUpgradeOrder(items)
    assert.deepEqual(targets.map((t) => t.pkg), ['b'], '仅兼容的 outdated 项入队')
    assert.deepEqual(unsupported, [], 'blocked 不是 unsupported 桶（它根本不是升级目标）')
  })

  it('applyInstalledUpdates 落位：blocked 结构随第二段 updates 写入 merged item（host-api 透传链）', () => {
    const items = [{ ...base }]
    const updates = [
      { pkg: 'a', latestVersion: '0.9.90', latestTag: null, latestSha: null, outdated: false, upgradeBlocked: { target: '0.9.90', runtime: '0.4.0-alpha.1', unmet: { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' } }, latestError: null, latestErrorCode: null },
    ]
    const merged = applyInstalledUpdates(items, updates)
    assert.equal(merged[0].outdated, false)
    assert.deepEqual(merged[0].upgradeBlocked, { target: '0.9.90', runtime: '0.4.0-alpha.1', unmet: { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' } })
  })

  it('core 契约锚：blocked 判定归 false 的 outdated 不再点亮「全部更新」红点计数（installedUpdateStats 口径）', () => {
    const items = [
      { ...base, outdated: false, upgradeBlocked: { target: '0.9.90', runtime: '0.4.0-alpha.1', unmet: { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' } } },
    ]
    const stats = installedUpdateStats(items)
    assert.equal(stats.outdatedCount, 0, 'blocked 不计红点')
  })
})
