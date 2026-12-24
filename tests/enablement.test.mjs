/**
 * enablement 契约（plan Task 4）：
 * - 有 loader：enabled = !entry.disabled（顶层有效态）、phase = fiber.state 数字枚举投影
 *   （0/1/2/3/5 有词汇，4 disposed→null，fiber 缺失→null，未知→null）；
 * - 多行插件（modsearch 双行）→ granularity:'bundle'；单 insert 行 → 'row'；
 * - 保护名单：'dsh-m' → lockReason:'self'；官方 16 项 → 'protected'；均 toggleable:false；
 * - no-entry：loader 无 entry 且不在 bundles → toggleable:false（未装载不是被关）；
 * - CLI 无 loader：phase null、enabled 从「在 bundles 且行无 disabled 覆盖」推断；
 * - patchRows 不可读（含文件缺失）→ 判 bundle；
 * - 载体/子路径条目认领（issue #2，官方 dshmarket carriedRowLive/ownsLoaderEntry 同口径）：
 *   name 精确或真子路径；name 无关时按本包 insert id 认领（剥 include 前缀，id 双投影）。
 * 运行：npm run build && node --test tests/enablement.test.mjs tests/installed.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { composeEnablement, PROTECTED_MODULES } from '../lib/core/enablement.js'

/** 脱敏 fixture：单行插件条目（patchRows 由调用方注入，避免文件依赖）。 */
function item(pkg, patchRows) {
  return {
    pkg,
    name: pkg,
    version: '1.0.0',
    description: '',
    homepage: '',
    spec: `${pkg}@1.0.0`,
    source: 'npm',
    dsh: true,
    path: `/tmp/x/${pkg}`,
    githubRepo: null,
    patchRows,
  }
}

const SINGLE = { inserts: [{ id: 'demo', name: 'demo-pkg' }], configRows: 0, readable: true }
const MULTI = {
  inserts: [{ id: 'web-seam', name: 'multi-pkg' }],
  configRows: 1,
  readable: true,
}
const UNREADABLE = { inserts: [], configRows: 0, readable: false }

function entry(name, { disabled = false, state } = {}) {
  return {
    id: name,
    options: { name },
    disabled,
    fiber: state === undefined ? undefined : { state },
  }
}

describe('composeEnablement：有 loader 形态', () => {
  it('active 态：enabled、phase 投影正确', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: [entry('demo-pkg', { state: 2 })],
      bundles: ['demo-pkg'],
      profileOverrides: [],
    })
    assert.deepEqual(rows.get('demo-pkg'), {
      pkg: 'demo-pkg',
      enabled: true,
      phase: 'active',
      granularity: 'row',
      toggleable: true,
    })
  })

  it('failed 态：enabled 但 phase failed（徽标红点场景）', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: [entry('demo-pkg', { state: 3 })],
      bundles: ['demo-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('demo-pkg').phase, 'failed')
    assert.equal(rows.get('demo-pkg').enabled, true)
  })

  it('disabled 态：entry.disabled=true → enabled:false、fiber 缺失 → phase:null', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: [entry('demo-pkg', { disabled: true })],
      bundles: ['demo-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('demo-pkg').enabled, false)
    assert.equal(rows.get('demo-pkg').phase, null)
    assert.equal(rows.get('demo-pkg').toggleable, true)
  })

  it('同包多行（双代门控）：首行休眠 disabled:true + 次行启用 → 整包 enabled、phase 取活性行（2026-10-19 skip-browser-auth 实测回归）', () => {
    const rows = composeEnablement({
      items: [item('@iasiv5/dsh-skip-browser-auth', {
        inserts: [
          { id: 'trusted-connection', name: '@iasiv5/dsh-skip-browser-auth' },
          { id: 'trusted-connection-021', name: '@iasiv5/dsh-skip-browser-auth' },
        ],
        configRows: 0,
        readable: true,
      })],
      loaderEntries: [
        entry('@iasiv5/dsh-skip-browser-auth', { disabled: true }),
        { ...entry('@iasiv5/dsh-skip-browser-auth', { state: 2 }), id: 'trusted-connection-021' },
      ],
      bundles: ['@iasiv5/dsh-skip-browser-auth'],
      profileOverrides: [],
    })
    assert.equal(rows.get('@iasiv5/dsh-skip-browser-auth').enabled, true)
    assert.equal(rows.get('@iasiv5/dsh-skip-browser-auth').phase, 'active')
    assert.equal(rows.get('@iasiv5/dsh-skip-browser-auth').toggleable, true)
  })

  it('同包多行全休眠 → enabled:false、phase:null', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: [
        entry('demo-pkg', { disabled: true }),
        entry('demo-pkg', { disabled: true }),
      ],
      bundles: ['demo-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('demo-pkg').enabled, false)
    assert.equal(rows.get('demo-pkg').phase, null)
  })

  it('全部相位枚举值映射（0-5 + 未知）', () => {
    const cases = [
      [0, 'pending'],
      [1, 'loading'],
      [2, 'active'],
      [3, 'failed'],
      [4, null], // disposed → null
      [5, 'unloading'],
      [99, null], // 未知 → null
    ]
    for (const [state, expected] of cases) {
      const rows = composeEnablement({
        items: [item('demo-pkg', SINGLE)],
        loaderEntries: [entry('demo-pkg', { state })],
        bundles: ['demo-pkg'],
        profileOverrides: [],
      })
      assert.equal(rows.get('demo-pkg').phase, expected, `state ${state}`)
    }
  })

  it('多行插件 → bundle 粒度；不可读 patchRows → bundle', () => {
    const rows = composeEnablement({
      items: [item('multi-pkg', MULTI), item('opaque-pkg', UNREADABLE)],
      loaderEntries: [entry('multi-pkg', { state: 2 }), entry('opaque-pkg', { state: 2 })],
      bundles: ['multi-pkg', 'opaque-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('multi-pkg').granularity, 'bundle')
    assert.equal(rows.get('opaque-pkg').granularity, 'bundle')
  })
})

describe('composeEnablement：保护与 no-entry', () => {
  it('dsh-m 自身 → lockReason self、不可开关', () => {
    const rows = composeEnablement({
      items: [item('dsh-m', SINGLE)],
      loaderEntries: [entry('dsh-m', { state: 2 })],
      bundles: ['dsh-m'],
      profileOverrides: [],
    })
    assert.deepEqual(rows.get('dsh-m').lockReason, 'self')
    assert.equal(rows.get('dsh-m').toggleable, false)
  })

  it('官方命脉包（hmr/loader/…）→ protected', () => {
    const rows = composeEnablement({
      items: [item('@deepseek-ai/dsh-hmr', SINGLE)],
      loaderEntries: [entry('@deepseek-ai/dsh-hmr', { state: 2 })],
      bundles: ['@deepseek-ai/dsh-hmr'],
      profileOverrides: [],
    })
    assert.equal(rows.get('@deepseek-ai/dsh-hmr').lockReason, 'protected')
  })

  it('PROTECTED_MODULES 覆盖官方 16 项全集 + dsh-m（0.3.0 移除 dsh-client-ui-settings-plugin-inventory，008 镜像口径）', () => {
    assert.equal(PROTECTED_MODULES.length, 17)
    assert.equal(PROTECTED_MODULES.includes('dsh-m'), true)
    const official = [
      '@deepseek-ai/dsh-plugin-manager',
      '@deepseek-ai/cordis-plugin-loader',
      '@deepseek-ai/cordis-plugin-include',
      '@deepseek-ai/dsh-api-gateway',
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-client-modules',
      '@deepseek-ai/dsh-client-ui-plugin-manager',
      '@deepseek-ai/dsh-host-plugin-inventory',
      '@deepseek-ai/dsh-typert-registry',
      '@deepseek-ai/dsh-api-remotes',
      '@deepseek-ai/dsh-api-remote-access',
      '@deepseek-ai/cordis-plugin-timer',
      '@deepseek-ai/dsh-client-connection',
      '@deepseek-ai/dsh-host-frontend-static',
      '@deepseek-ai/dsh-tools',
      '@deepseek-ai/dsh-hmr',
    ]
    for (const name of official) assert.equal(PROTECTED_MODULES.includes(name), true, name)
  })

  it('loader 无 entry 且不在 bundles + 有补丁层 → Bundle 退选态，可再开', () => {
    const rows = composeEnablement({
      items: [item('ghost-pkg', SINGLE)],
      loaderEntries: [],
      bundles: [],
      profileOverrides: [],
    })
    assert.equal(rows.get('ghost-pkg').lockReason, undefined)
    assert.equal(rows.get('ghost-pkg').toggleable, true)
    assert.equal(rows.get('ghost-pkg').enabled, false)
  })

  it('loader 无 entry 且不在 bundles + 无补丁层 → no-entry（真纯依赖）', () => {
    const rows = composeEnablement({
      items: [item('lib-pkg', UNREADABLE)],
      loaderEntries: [],
      bundles: [],
      profileOverrides: [],
    })
    assert.deepEqual(rows.get('lib-pkg').lockReason, 'no-entry')
    assert.equal(rows.get('lib-pkg').toggleable, false)
  })

  it('loader 无 entry 但在 bundles → 可开关（enabled:false、无 no-entry）', () => {
    const rows = composeEnablement({
      items: [item('selected-pkg', SINGLE)],
      loaderEntries: [],
      bundles: ['selected-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('selected-pkg').lockReason, undefined)
    assert.equal(rows.get('selected-pkg').toggleable, true)
    assert.equal(rows.get('selected-pkg').enabled, false)
  })
})

describe('composeEnablement：CLI 无 loader 形态', () => {
  it('在 bundles 且无覆盖 → enabled:true、phase:null', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: null,
      bundles: ['demo-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('demo-pkg').enabled, true)
    assert.equal(rows.get('demo-pkg').phase, null)
  })

  it('profile 覆盖行翻转 enabled（行 id 匹配 insert 声明）', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: null,
      bundles: ['demo-pkg'],
      profileOverrides: [{ id: 'demo', disabled: true }],
    })
    assert.equal(rows.get('demo-pkg').enabled, false)
  })

  it('覆盖行 id 与补丁行不符 → 不影响 enabled', () => {
    const rows = composeEnablement({
      items: [item('demo-pkg', SINGLE)],
      loaderEntries: null,
      bundles: ['demo-pkg'],
      profileOverrides: [{ id: 'other-row', disabled: true }],
    })
    assert.equal(rows.get('demo-pkg').enabled, true)
  })

  it('不在 bundles 且无补丁 insert 行（no-patch-layer 纯依赖形态）→ no-entry', () => {
    const rows = composeEnablement({
      items: [item('lib-only-pkg', UNREADABLE)],
      loaderEntries: null,
      bundles: [],
      profileOverrides: [],
    })
    assert.deepEqual(rows.get('lib-only-pkg').lockReason, 'no-entry')
    assert.equal(rows.get('lib-only-pkg').enabled, false)
  })
})

describe('composeEnablement：载体/子路径条目认领（issue #2，官方 carriedRowLive/ownsLoaderEntry 同口径）', () => {
  /** 载体包 fixture：insert 行 name 挂别的模块（loader 里无同名条目），id 是本包唯一归属凭据。 */
  function carrierItem(pkg, inserts) {
    return item(pkg, { inserts, configRows: 0, readable: true })
  }

  /**
   * 载体条目 fixture：name 与包名无关；id 投影可选——
   * `idAt:'top'`（dsh-m 行开关读法，live-plugin.ts）或 `'options'`（官方 themes.ts 读法），缺省 options。
   */
  function carrierEntry(name, { id, disabled = false, state, idAt = 'options' } = {}) {
    const row = { options: { name }, disabled }
    if (idAt === 'top') row.id = id
    else row.options.id = id
    if (state !== undefined) row.fiber = { state }
    return row
  }

  it('载体包（dsh-complex-project-preset 形态）：条目名挂 @deepseek-ai/dsh-agent-preset、无同名条目 → 按 insert id 认领为启用', () => {
    const rows = composeEnablement({
      items: [carrierItem('dsh-complex-project-preset', [
        { id: 'complex-preset-agent', name: '@deepseek-ai/dsh-agent-preset' },
      ])],
      loaderEntries: [carrierEntry('@deepseek-ai/dsh-agent-preset', { id: 'complex-preset-agent', state: 2 })],
      bundles: ['dsh-complex-project-preset'],
      profileOverrides: [],
    })
    assert.equal(rows.get('dsh-complex-project-preset').enabled, true)
    assert.equal(rows.get('dsh-complex-project-preset').phase, 'active')
  })

  it('载体行休眠：id 认领的行 disabled:true → enabled:false（不是所有 id 命中都算启用）', () => {
    const rows = composeEnablement({
      items: [carrierItem('carrier-pkg', [{ id: 'carrier-row', name: 'other-module' }])],
      loaderEntries: [carrierEntry('other-module', { id: 'carrier-row', disabled: true })],
      bundles: ['carrier-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('carrier-pkg').enabled, false)
  })

  it('邻居防呆：别的包挂的条目（id 不在本包 insert 集合、名字无关）→ 不得认领', () => {
    const rows = composeEnablement({
      items: [carrierItem('carrier-pkg', [{ id: 'my-row', name: 'my-module' }])],
      loaderEntries: [carrierEntry('other-module', { id: 'neighbour-row', state: 2 })],
      bundles: ['carrier-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('carrier-pkg').enabled, false)
  })

  it('include 前缀：loader id 带 include:<key>:<id> → 剥前缀按裸 id 认领（官方 themes.ts 同注）', () => {
    const rows = composeEnablement({
      items: [carrierItem('carrier-pkg', [{ id: 'carrier-mounted-b', name: 'dshm-e2e-fixture-b' }])],
      loaderEntries: [carrierEntry('dshm-e2e-fixture-b', { id: 'include:some-key:carrier-mounted-b', state: 2 })],
      bundles: ['carrier-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('carrier-pkg').enabled, true)
  })

  it('id 双投影：顶层 id（dsh-m 行开关读法）与 options.id（官方读法）任一命中即认领', () => {
    const rows = composeEnablement({
      items: [carrierItem('dual-projection-pkg', [
        { id: 'row-top', name: 'module-top' },
        { id: 'row-options', name: 'module-options' },
      ])],
      loaderEntries: [
        carrierEntry('module-top', { id: 'row-top', state: 2, idAt: 'top' }),
        carrierEntry('module-options', { id: 'row-options', state: 2, idAt: 'options' }),
      ],
      bundles: ['dual-projection-pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('dual-projection-pkg').enabled, true)
  })

  it('子路径条目（dsh-ops 形态）：name 为「包名/子路径」→ 归属本包，聚合启用', () => {
    const rows = composeEnablement({
      items: [carrierItem('dsh-ops', [
        { id: 'ops-shell', name: 'dsh-ops/shell' },
        { id: 'ops-file', name: 'dsh-ops/file' },
      ])],
      loaderEntries: [
        carrierEntry('dsh-ops/shell', { id: 'ops-shell', state: 2 }),
        carrierEntry('dsh-ops/file', { id: 'ops-file', disabled: true }),
      ],
      bundles: ['dsh-ops'],
      profileOverrides: [],
    })
    assert.equal(rows.get('dsh-ops').enabled, true)
    assert.equal(rows.get('dsh-ops').phase, 'active')
  })

  it('子路径边界：@scope/pkg2/sub 不得被 @scope/pkg 吞掉（斜杠边界，官方 nameMatchesPackage 同界）', () => {
    const rows = composeEnablement({
      items: [item('@scope/pkg', UNREADABLE)],
      loaderEntries: [carrierEntry('@scope/pkg2/sub', { id: 'neighbour-sub', state: 2 })],
      bundles: ['@scope/pkg'],
      profileOverrides: [],
    })
    assert.equal(rows.get('@scope/pkg').enabled, false)
  })

  it('普通包回归：同名条目仍按名字认领（dsh-todo-board 形态，issue 六项回归表）', () => {
    const rows = composeEnablement({
      items: [item('dsh-todo-board', SINGLE)],
      loaderEntries: [entry('dsh-todo-board', { state: 2 })],
      bundles: ['dsh-todo-board'],
      profileOverrides: [],
    })
    assert.equal(rows.get('dsh-todo-board').enabled, true)
  })

  it('loader 无本包任何条目（载体行未装载）→ enabled:false、toggleable 不变（有补丁层非 no-entry）', () => {
    const rows = composeEnablement({
      items: [carrierItem('ghost-carrier', [{ id: 'ghost-row', name: 'ghost-module' }])],
      loaderEntries: [carrierEntry('unrelated-pkg-row', { id: 'unrelated-row', state: 2 })],
      bundles: ['ghost-carrier'],
      profileOverrides: [],
    })
    const row = rows.get('ghost-carrier')
    assert.equal(row.enabled, false)
    assert.equal(row.toggleable, true)
  })
})

describe('composeEnablement：userDisabled 派生（ADR-0033）', () => {
  // (a) Bundle 退选：有补丁层但不在 bundles → 意图停用；有补丁层非 no-entry
  // 退选后 loader 树无本行（bundle 未选 → 宿主不挂载），活体权威下 matches 为空 → enabled:false
  it('(a) bundle 退选：不在 bundles + 有补丁层 → userDisabled:true，无 lockReason', () => {
    const rows = composeEnablement({
      items: [item('retired-pkg', SINGLE)],
      loaderEntries: [],
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('retired-pkg')
    assert.equal(row.userDisabled, true)
    assert.equal(row.enabled, false)
    assert.equal(row.lockReason, undefined)
    assert.equal(row.toggleable, true)
  })

  // (b) 行覆盖活体分支：loader 行 disabled + profileOverrides 命中 disabled:true
  it('(b) 行覆盖：活体分支也查 overrideIndex → userDisabled:true', () => {
    const rows = composeEnablement({
      items: [item('row-off-pkg', SINGLE)],
      loaderEntries: [entry('row-off-pkg', { disabled: true })],
      bundles: ['row-off-pkg'],
      profileOverrides: [{ id: 'demo', disabled: true }],
    })
    const row = rows.get('row-off-pkg')
    assert.equal(row.userDisabled, true)
    assert.equal(row.enabled, false)
  })

  // (c) dsh-ops 守护红例：在 bundles、无覆盖、loader 零匹配 → enabled:false 但 userDisabled 缺席
  it('(c) 门控挡下：in bundles + 无覆盖 + loader 零匹配 → enabled:false 且 userDisabled 缺席', () => {
    const rows = composeEnablement({
      items: [item('gated-pkg', SINGLE)],
      loaderEntries: [],
      bundles: ['gated-pkg'],
      profileOverrides: [],
    })
    const row = rows.get('gated-pkg')
    assert.equal(row.enabled, false)
    assert.equal('userDisabled' in row, false)
    assert.equal(row.toggleable, true)
  })

  // (d) no-entry：不在 bundles、无 patchRows → 纯依赖，userDisabled 缺席
  it('(d) no-entry：不在 bundles + patchRows 缺失 → userDisabled 缺席 + lockReason no-entry', () => {
    const rows = composeEnablement({
      items: [item('lib-only', undefined)],
      loaderEntries: null,
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('lib-only')
    assert.equal('userDisabled' in row, false)
    assert.equal(row.lockReason, 'no-entry')
  })

  // (e) CLI 分支回归：disabledByOverride 原语义不变 + userDisabled 同例共存
  it('(e) CLI 分支：行覆盖 → enabled:false 且 userDisabled:true 共存', () => {
    const rows = composeEnablement({
      items: [item('cli-off-pkg', SINGLE)],
      loaderEntries: null,
      bundles: ['cli-off-pkg'],
      profileOverrides: [{ id: 'demo', disabled: true }],
    })
    const row = rows.get('cli-off-pkg')
    assert.equal(row.enabled, false)
    assert.equal(row.userDisabled, true)
  })

  // (f) 多行包混合形态（评审 R2-P6）：首行 override disabled:true + 次行活体启用
  // toggle.ts :234 只取 inserts[0] 写覆盖 + :249 setLivePluginDisabled 包级翻转——
  // 重启后次行无覆盖被挂载 → enabled:true 与 userDisabled:true 并存（意图停用与活体正交）
  it('(f) 多行包混合：首行覆盖 + 次行活体启用 → userDisabled:true 且 enabled:true 并存', () => {
    const dual = { inserts: [{ id: 'dual-a', name: 'dual-pkg' }, { id: 'dual-b', name: 'dual-pkg' }], configRows: 0, readable: true }
    const rows = composeEnablement({
      items: [item('dual-pkg', dual)],
      loaderEntries: [entry('dual-pkg', { state: 2 }), { id: 'dual-b', options: { name: 'dual-pkg' }, disabled: false, fiber: { state: 2 } }],
      bundles: ['dual-pkg'],
      profileOverrides: [{ id: 'dual-a', disabled: true }],
    })
    const row = rows.get('dual-pkg')
    assert.equal(row.userDisabled, true)
    assert.equal(row.enabled, true)
  })

  // 全形状 deepEqual 钉（形态 f 互证）：userDisabled 与 enabled/phase/toggleable 并存形状
  it('全形状：混合形态下 userDisabled 与完整 enablement 形状并存', () => {
    const dual = { inserts: [{ id: 'dual-a', name: 'dual-pkg' }, { id: 'dual-b', name: 'dual-pkg' }], configRows: 0, readable: true }
    const rows = composeEnablement({
      items: [item('dual-pkg', dual)],
      loaderEntries: [entry('dual-pkg', { state: 2 }), { id: 'dual-b', options: { name: 'dual-pkg' }, disabled: false, fiber: { state: 2 } }],
      bundles: ['dual-pkg'],
      profileOverrides: [{ id: 'dual-a', disabled: true }],
    })
    assert.deepEqual(rows.get('dual-pkg'), {
      pkg: 'dual-pkg',
      enabled: true,
      phase: 'active',
      granularity: 'bundle',
      toggleable: true,
      userDisabled: true,
    })
  })

  // (g) 行挂载在运行（issue #123 修复红例）：不在 bundles + 有补丁层 + loader 有启用行
  // → 活体正证据消解「Bundle 退选」推断，userDisabled 缺席（此前误标，连带被排除出更新聚合）
  it('(g) 行挂载在运行：不在 bundles + 有补丁层 + loader 启用行 → userDisabled 缺席', () => {
    const rows = composeEnablement({
      items: [item('row-mounted-pkg', SINGLE)],
      loaderEntries: [entry('row-mounted-pkg', { state: 2 })],
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('row-mounted-pkg')
    assert.equal(row.enabled, true)
    assert.equal('userDisabled' in row, false)
    assert.equal(row.toggleable, true)
  })

  // (h) 退选残行：不在 bundles + loader 条目存在但全禁用（官方退选后「行消失或全禁用」形态）
  // → 无启用行即无活体正证据 → 维持 ADR-0033 口径 userDisabled:true
  it('(h) 退选残行：不在 bundles + loader 条目全禁用 → userDisabled:true 维持', () => {
    const rows = composeEnablement({
      items: [item('retired-live-pkg', SINGLE)],
      loaderEntries: [entry('retired-live-pkg', { disabled: true })],
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('retired-live-pkg')
    assert.equal(row.enabled, false)
    assert.equal(row.userDisabled, true)
  })

  // (i) 行挂载加载失败：行声明启用但 fiber failed → enabled:true（活体观察）
  // → 非「意图停用」（ADR-0033：加载失败永不构成意图停用；修复后行挂载形态同样成立）
  it('(i) 行挂载加载失败：行启用 + fiber failed → userDisabled 缺席', () => {
    const rows = composeEnablement({
      items: [item('failed-row-pkg', SINGLE)],
      loaderEntries: [entry('failed-row-pkg', { state: 3 })],
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('failed-row-pkg')
    assert.equal(row.enabled, true)
    assert.equal(row.phase, 'failed')
    assert.equal('userDisabled' in row, false)
  })

  // (j) CLI 无 loader 形态维持现口径（本批范围外）：无活体正证据可消解，「有补丁层却不在
  // bundles」的退选推断保持——行挂载 CLI 误标与 CLI enabled 不认行挂载是同一局限，二期统一
  it('(j) CLI 无 loader：不在 bundles + 有补丁层 → userDisabled:true（现口径维持）', () => {
    const rows = composeEnablement({
      items: [item('cli-row-mounted-pkg', SINGLE)],
      loaderEntries: null,
      bundles: [],
      profileOverrides: [],
    })
    const row = rows.get('cli-row-mounted-pkg')
    assert.equal(row.enabled, false)
    assert.equal(row.userDisabled, true)
  })
})
