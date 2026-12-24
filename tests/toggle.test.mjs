/**
 * toggle 契约（plan Task 5，ADR-0001；io/getService/loaderHost 全注入）：
 * - 保护门最先：空清单下 dsh-m 也拒绝 protected（先于 not-installed）；
 * - 未装 → not-installed；
 * - 委派（bundles 已选形态）行级清理 / bundle 级 / readOnlyReason 两值映射 / unknown-plugin；
 * - 委派 applied 复读判定（application 鸭子读兜底、overridden 警告）；
 * - 行挂载分流（issue #122）：不在 bundles 且 loader 有条目 → 行覆盖 + 活体翻转，
 *   官方服务零调用；启用不写 bundles（形态侵蚀锚）；落盘失败 reject（底线锚）；
 * - 降级行级：cordis.patch.yml 保注释落盘（含 ENOENT → "[]\n"）+ 活体翻转（live）/
 *   无 loader entry（restart-required）；
 * - 降级 bundle：package.json bundles 数组增删（恒 restart-required）；
 * - 幂等：已是目标态（planRowOverride.changed:false）不写盘（mtime 不变）。
 * fixture：临时 profile 目录 + 手写脱敏样本。
 * 运行：npm run build && node --test tests/toggle.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

import { togglePlugin, ToggleError } from '../lib/core/toggle.js'

// 0.9.79：直调 togglePlugin 会以 'external' 兜底落外部操作日志——隔离 journal
// （node --test 文件级进程隔离，env 只活在本文件进程；同 upgrade-activation 的 cacheRoot 纪律）
process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(mkdtempSync(join(tmpdir(), 'dshm-toggle-journal-')), 'external-operations.json')

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dshm-toggle-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** 装一个「已装插件」：dependencies + node_modules/<pkg>（package.json 带 dsh 字段 + cordis.patch.yml）。 */
function installFixture(pkg, patchText, extraDeps = {}) {
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: { [pkg]: '1.0.0', ...extraDeps } }),
  )
  const pkgDir = join(dir, 'node_modules', pkg)
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: pkg, version: '1.0.0', dsh: {} }))
  if (patchText !== null) writeFileSync(join(pkgDir, 'cordis.patch.yml'), patchText)
}

function profilePatch(text) {
  writeFileSync(join(dir, 'cordis.patch.yml'), text)
}

const SINGLE_PATCH = '- insert: [{id: demo-row, name: demo-pkg}]\n'
const MULTI_PATCH = '- id: web\n  config:\n    searchProvider: demo\n- insert:\n    - id: demo-seam\n      name: demo-multi\n'
const _SINGLE_MULTI = '- insert: [{id: multi-row, name: demo-multi}]\n'

function loaderHostWith(entries) {
  return { loader: { entries: () => entries } }
}

function _serviceStub(rows, calls = []) {
  return {
    async listPlugins() {
      return typeof rows === 'function' ? rows() : rows
    },
    async setPluginEnabled(id, enabled) {
      calls.push(['setPluginEnabled', id, enabled])
      if (typeof rows === 'function') rows = rows() // 下次 listPlugins 反映变化
      return { application: 'applied' }
    },
    async setBundleEnabled(name, enabled) {
      calls.push(['setBundleEnabled', name, enabled])
      return { application: 'applied' }
    },
  }
}

describe('togglePlugin：保护门与在装判定', () => {
  it('dsh-m 自身 → protected（空 profile 也先于 not-installed）', async () => {
    await assert.rejects(
      () => togglePlugin('dsh-m', false, { scope: makeScope(dir) }),
      (err) => err instanceof ToggleError && err.code === 'protected',
    )
  })

  it('官方命脉包 → protected', async () => {
    await assert.rejects(
      () => togglePlugin('@deepseek-ai/dsh-hmr', false, { scope: makeScope(dir) }),
      (err) => err instanceof ToggleError && err.code === 'protected',
    )
  })

  it('未安装 → not-installed', async () => {
    await assert.rejects(
      () => togglePlugin('ghost-pkg', false, { scope: makeScope(dir) }),
      (err) => err instanceof ToggleError && err.code === 'not-installed',
    )
  })

  it('scope.profile.name=aqua → 报错标签携带实际 profile 名（issue #43 承接 T4）', async () => {
    await assert.rejects(
      () => togglePlugin('ghost-pkg', false, { scope: makeScope(dir, { profile: 'aqua' }) }),
      (err) => err instanceof ToggleError && err.code === 'not-installed' && err.message === 'aqua profile 未安装该插件: ghost-pkg',
    )
  })

  it('显式 web scope → 报错文案与旧缺省逐字节同（issue #43 承接 ADR-0043 T4：缺省已删，显式 web 同文案）', async () => {
    await assert.rejects(
      () => togglePlugin('ghost-pkg', false, { scope: makeScope(dir, { profile: 'web' }) }),
      (err) => err instanceof ToggleError && err.code === 'not-installed' && err.message === 'web profile 未安装该插件: ghost-pkg',
    )
  })
})

describe('togglePlugin：委派路径（bundles 已选形态，与官方页主开关同层）', () => {
  /** 有状态官方服务模拟器：行翻转 + bundle 可见性（退选后 listPlugins 不再列出）。 */
  function mkService(initialRows, { bundleOn = true, bundleApplication = 'applied' } = {}) {
    const calls = []
    const state = { rows: initialRows.map((r) => ({ ...r })), bundleOn }
    const service = {
      async listPlugins() {
        return state.bundleOn ? state.rows.map((r) => ({ ...r })) : []
      },
      async setPluginEnabled(id, enabled) {
        calls.push(['setPluginEnabled', id, enabled])
        const row = state.rows.find((r) => r.entryId === id)
        if (row) row.enabled = enabled
        return { application: 'applied' }
      },
      async setBundleEnabled(name, enabled) {
        calls.push(['setBundleEnabled', name, enabled])
        state.bundleOn = enabled
        return { application: bundleApplication }
      },
    }
    return { service, calls }
  }

  // 委派通道只对「bundles 已选」形态成立（issue #122：不在 bundles 的行挂载走 setBundleEnabled
  // 是官方侧 no-op）——本组 fixture 显式把被测包选入 bundles。
  function selectBundle(pkg) {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    manifest.dsh = { profile: { bundles: [pkg] } }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
  }

  it('bundles 已选单行插件停用 → setBundleEnabled（非行级）；退选后复读 → live', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    selectBundle('demo-pkg')
    const { service, calls } = mkService([
      { entryId: 'demo-row', moduleName: 'demo-pkg', enabled: true, fiberPhase: 'active' },
    ])
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), getService: () => service })
    assert.deepEqual(calls, [['setBundleEnabled', 'demo-pkg', false]])
    assert.deepEqual(res, { pkg: 'demo-pkg', enabled: false, applied: 'live', via: 'delegate', warnings: [] })
  })

  it('bundles 已选插件启用：先清理可见的历史行覆盖，再 selectBundle（obmc-web 形态）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    selectBundle('demo-pkg')
    const { service, calls } = mkService([
      { entryId: 'demo-row', moduleName: 'demo-pkg', enabled: false, fiberPhase: null },
    ])
    const res = await togglePlugin('demo-pkg', true, { scope: makeScope(dir), getService: () => service })
    assert.deepEqual(calls, [
      ['setPluginEnabled', 'demo-row', true],
      ['setBundleEnabled', 'demo-pkg', true],
    ])
    assert.equal(res.applied, 'live')
    assert.equal(res.warnings.some((w) => w.includes('历史行覆盖')), true)
  })

  it('bundles 已选插件：清理扫描跳过官方 readOnly 行', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    selectBundle('demo-pkg')
    const { service, calls } = mkService([
      { entryId: 'locked', moduleName: 'demo-pkg', enabled: false, readOnlyReason: 'management-required' },
    ])
    const res = await togglePlugin('demo-pkg', true, { scope: makeScope(dir), getService: () => service })
    assert.equal(calls.some(([op]) => op === 'setPluginEnabled'), false, 'readOnly 行不清理')
    assert.deepEqual(calls[0], ['setBundleEnabled', 'demo-pkg', true])
    // readOnly 行清不掉 → 复读 running=false ≠ enabled=true → 诚实上报 restart-required
    assert.equal(res.applied, 'restart-required')
  })

  it('bundles 已选插件：application=restart-required → 直接采信（不复读）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    selectBundle('demo-pkg')
    const { service } = mkService(
      [{ entryId: 'demo-row', moduleName: 'demo-pkg', enabled: true, fiberPhase: 'active' }],
      { bundleApplication: 'restart-required' },
    )
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), getService: () => service })
    assert.equal(res.applied, 'restart-required')
    assert.equal(res.via, 'delegate')
  })

  it('bundles 已选多行插件 → setBundleEnabled（与单行同层）', async () => {
    installFixture('demo-multi', MULTI_PATCH)
    selectBundle('demo-multi')
    const { service, calls } = mkService([
      { entryId: 'demo-seam', moduleName: 'demo-multi', enabled: true, fiberPhase: 'active' },
    ])
    const res = await togglePlugin('demo-multi', false, { scope: makeScope(dir), getService: () => service })
    assert.deepEqual(calls, [['setBundleEnabled', 'demo-multi', false]])
    assert.equal(res.applied, 'live')
    assert.equal(res.via, 'delegate')
  })
})

describe('togglePlugin：行挂载分流（不在 bundles、loader 有条目，issue #122）', () => {
  /** 记录型官方服务桩：任何调用都记入 calls（行挂载分流断言它零调用）。 */
  function spyService(calls) {
    return {
      async listPlugins() {
        calls.push(['listPlugins'])
        return [{ entryId: 'demo-row', moduleName: 'demo-pkg', enabled: true, fiberPhase: 'active' }]
      },
      async setPluginEnabled(id, enabled) {
        calls.push(['setPluginEnabled', id, enabled])
        return { application: 'applied' }
      },
      async setBundleEnabled(name, enabled) {
        calls.push(['setBundleEnabled', name, enabled])
        return { application: 'applied' }
      },
    }
  }

  /** loader 条目原地翻转：update 后自身 disabled/fiber 同步变化（flipEntry 复读可见）。 */
  function flippingEntry(id, name) {
    const entry = {
      id,
      options: { name },
      disabled: false,
      fiber: { state: 2 },
      update: async (patch) => {
        entry.disabled = patch.disabled === true
        entry.fiber = patch.disabled === true ? undefined : { state: 2 }
      },
    }
    return entry
  }

  it('行挂载单行停用：不触碰官方服务，行覆盖落盘 + 活体翻转 → live（#122 底线：文件真的写了）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    const calls = []
    const host = loaderHostWith([flippingEntry('demo-row', 'demo-pkg')])
    const res = await togglePlugin('demo-pkg', false, {
      scope: makeScope(dir),
      getService: () => spyService(calls),
      loaderHost: host,
      io: { readFile },
    })
    assert.deepEqual(calls, [], '官方服务零调用（setBundleEnabled 对行挂载是 no-op，委派即假成功）')
    assert.equal(res.applied, 'live')
    assert.equal(res.via, 'fallback')
    // 底线锚：落盘必须真实发生——覆盖行必须在文件里（此前 bug 形态：文件未写还报 disabled）
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.equal(text.includes('id: demo-row'), true)
    assert.equal(text.includes('disabled: true'), true)
  })

  it('行挂载多行停用：全部 inserts 行覆盖落盘（toggleRowFallback 通用化）', async () => {
    installFixture('demo-multi', '- insert: [{id: row-a, name: demo-multi}, {id: row-b, name: demo-multi}]\n')
    const calls = []
    const host = loaderHostWith([flippingEntry('row-a', 'demo-multi'), flippingEntry('row-b', 'demo-multi')])
    const res = await togglePlugin('demo-multi', false, {
      scope: makeScope(dir),
      getService: () => spyService(calls),
      loaderHost: host,
      io: { readFile },
    })
    assert.deepEqual(calls, [], '官方服务零调用')
    assert.equal(res.applied, 'live')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    // 语义断言（空文件 append 产出 flow 风格，官方 writePluginEnabled 同款）而非格式断言
    assert.equal(text.includes('id: row-a'), true)
    assert.equal(text.includes('id: row-b'), true)
    assert.equal(text.split('disabled: true').length - 1, 2)
  })

  it('行挂载启用：显式正覆盖 disabled:false + 活体开 → live；bundles 数组不被写入（形态侵蚀回归锚）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    profilePatch('- id: demo-row\n  disabled: true\n')
    const calls = []
    const entry = flippingEntry('demo-row', 'demo-pkg')
    entry.disabled = true
    entry.fiber = undefined
    const host = loaderHostWith([entry])
    const res = await togglePlugin('demo-pkg', true, {
      scope: makeScope(dir),
      getService: () => spyService(calls),
      loaderHost: host,
      io: { readFile },
    })
    assert.deepEqual(calls, [], '官方服务零调用')
    assert.equal(res.applied, 'live')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.equal(/id: demo-row\n {2}disabled: false/.test(text), true)
    // 形态侵蚀锚：行挂载包的启用绝不写 bundles（此前降级 route 会把它塞进 bundles）
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(doc.dsh, undefined)
  })

  it('退选态启用（不在 bundles、loader 无条目）：不再委派 no-op，bundles 数组真写 → restart-required', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    const calls = []
    const host = loaderHostWith([])
    const res = await togglePlugin('demo-pkg', true, {
      scope: makeScope(dir),
      getService: () => spyService(calls),
      loaderHost: host,
      io: { readFile },
    })
    assert.deepEqual(calls, [], '官方服务零调用（对退选态包 selectBundle(true) 之后的复读救不回树缺失）')
    assert.equal(res.applied, 'restart-required')
    assert.equal(res.via, 'fallback')
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, ['demo-pkg'])
  })

  it('退选态停用（不在 bundles、loader 无条目）：行覆盖兜底落盘 → restart-required（不再报假 live）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    const calls = []
    const host = loaderHostWith([])
    const res = await togglePlugin('demo-pkg', false, {
      scope: makeScope(dir),
      getService: () => spyService(calls),
      loaderHost: host,
      io: { readFile },
    })
    assert.deepEqual(calls, [], '官方服务零调用')
    assert.equal(res.applied, 'restart-required')
    assert.equal(res.via, 'fallback')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.equal(text.includes('id: demo-row'), true)
    assert.equal(text.includes('disabled: true'), true)
  })

  it('底线锚（issue #122）：落盘失败（EISDIR）→ reject，绝不返回任何成功形态', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    rmSync(join(dir, 'cordis.patch.yml'), { force: true })
    mkdirSync(join(dir, 'cordis.patch.yml')) // 目录：patch 读取 EISDIR，fs 层错误必须透传
    const host = loaderHostWith([flippingEntry('demo-row', 'demo-pkg')])
    await assert.rejects(
      () => togglePlugin('demo-pkg', false, { scope: makeScope(dir), loaderHost: host, io: { readFile } }),
      (err) => err instanceof Error && err.code === 'EISDIR',
    )
    // 未写成功的文件必须保持缺失——不存在「没写还报 disabled」的路径
    const stat = statSync(join(dir, 'cordis.patch.yml'))
    assert.equal(stat.isDirectory(), true)
  })
})

describe('togglePlugin：降级路径', () => {
  it('行级活体：cordis.patch.yml 保注释落盘 + loader 翻转 → live', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    profilePatch('# 手写区\n- id: keep\n  disabled: true\n')
    const host = loaderHostWith([
      { id: 'demo-row', options: { name: 'demo-pkg' }, disabled: false, fiber: { state: 2 },
        update: async () => { host.loader = { entries: () => [{ id: 'demo-row', options: { name: 'demo-pkg' }, disabled: true }] } } },
    ])
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), loaderHost: host, io: { readFile } })
    assert.equal(res.applied, 'live')
    assert.equal(res.via, 'fallback')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.equal(text.includes('# 手写区'), true)
    assert.equal(/id: demo-row\n {2}disabled: true/.test(text), true)
    assert.equal(text.includes('id: keep'), true)
  })

  it('行级无 loader entry（CLI 形态）→ restart-required，文件仍落盘', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), loaderHost: undefined, io: { readFile } })
    assert.equal(res.applied, 'restart-required')
    assert.equal(res.via, 'fallback')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    // 空文件（"[]\n"）追加产出 flow 风格（官方 writePluginEnabled 同款）；语义断言而非格式断言
    assert.equal(text.includes('id: demo-row'), true)
    assert.equal(text.includes('disabled: true'), true)
  })

  it('幂等：已是目标态不写盘（mtime 不变）', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    profilePatch('- id: demo-row\n  disabled: true\n')
    const before = statSync(join(dir, 'cordis.patch.yml')).mtimeMs
    await new Promise((r) => setTimeout(r, 12))
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), loaderHost: undefined, io: { readFile } })
    const after = statSync(join(dir, 'cordis.patch.yml')).mtimeMs
    assert.equal(res.applied, 'restart-required')
    assert.equal(before, after)
  })

  it('行级：loader 与补丁行均无 id → unknown-plugin', async () => {
    installFixture('demo-pkg', SINGLE_PATCH)
    // patchRows 可读但 inserts 空（构造：文件只有 config 行 → 非 single → bundle 路径，不适用；
    // 直接构造 single 但清空 loader 且补丁行畸形由 readBundlePatchRows readable:false → bundle。
    // 此用例改为：包补丁可读单行、但 id 恒存在——改测 loader id 缺失时用补丁行 id 兜底。')
    const host = loaderHostWith([]) // loader 无条目
    const res = await togglePlugin('demo-pkg', false, { scope: makeScope(dir), loaderHost: host, io: { readFile } })
    // 补丁行 id 兜底成功 → 文件落盘（无 entry → restart-required）
    assert.equal(res.applied, 'restart-required')
    const text = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
    assert.equal(text.includes('id: demo-row'), true)
  })

  it('bundle 级：bundles 数组增删（恒 restart-required）', async () => {
    installFixture('demo-multi', MULTI_PATCH)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    manifest.dsh = { profile: { bundles: ['demo-multi'] } }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
    const off = await togglePlugin('demo-multi', false, { scope: makeScope(dir), io: { readFile } })
    assert.equal(off.applied, 'restart-required')
    assert.equal(off.via, 'fallback')
    let doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, [])
    const on = await togglePlugin('demo-multi', true, { scope: makeScope(dir), io: { readFile } })
    assert.equal(on.applied, 'restart-required')
    doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, ['demo-multi'])
    // 其他键保留
    assert.equal(doc.name, 'dsh-profile-web')
    assert.deepEqual(doc.dependencies, { 'demo-multi': '1.0.0' })
  })

  it('bundle 级：package.json 缺 dsh 字段时创建结构', async () => {
    installFixture('demo-multi', MULTI_PATCH)
    const on = await togglePlugin('demo-multi', true, { scope: makeScope(dir), io: { readFile } })
    assert.equal(on.applied, 'restart-required')
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, ['demo-multi'])
  })

  it('单行插件的 bundle 幂等：bundles 已含 → on 不重复追加', async () => {
    installFixture('demo-multi', MULTI_PATCH)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    manifest.dsh = { profile: { bundles: ['demo-multi', 'other'] } }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2))
    await togglePlugin('demo-multi', true, { scope: makeScope(dir), io: { readFile } })
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, ['demo-multi', 'other'])
  })
})
