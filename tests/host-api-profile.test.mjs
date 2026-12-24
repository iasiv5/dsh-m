/**
 * 0.9.0 Task 7/8：/dshm 宿主信任检查委派（fail-closed）+ profile 能力表路由 + ping.profile。
 * 运行：npm run build && node --test tests/host-api-profile.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
import { recordingLadder, fakeManagerPort } from './helpers/intake-fakes.mjs'
import { createIntake, createLiveNetPort } from '../lib/core/intake.js'
const SCOPE = makeScope('/tmp/profile')
import { describe, it, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApiDispatcher } from '../lib/core/host-api.js'
import { createRegistryController } from '../lib/core/registry-controller.js'
import { startLoopbackRegistry } from './loopback-registry.mjs'
import { readUpgradeIntent } from '../lib/core/upgrade-intent.js'

let LB = null
let LB_ROUTES = []
before(async () => {
  LB = await startLoopbackRegistry()
  LB_ROUTES = LB.routes
})
after(() => {
  LB?.close()
})

const JSON_HEADERS = { 'content-type': 'application/json' }

/** ADR-0034 hermetic 桩：既有用例的 gate 恒 spawn（迁移表落点，真探测只在生产）。 */

function mockReq({ method = 'POST', headers = {}, body } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = '/dshm'
  req.headers = { ...headers }
  req.resume = () => {}
  queueMicrotask(() => {
    if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  return req
}

function mockRes() {
  const res = new EventEmitter()
  res.statusCode = null
  res.bodyText = ''
  res.writeHead = (status) => {
    res.statusCode = status
  }
  res.end = (text) => {
    res.bodyText = text ?? ''
  }
  return res
}

async function callApi(dispatcher, args) {
  const res = mockRes()
  await dispatcher(mockReq(args), res)
  let parsed = null
  try {
    parsed = JSON.parse(res.bodyText)
  } catch {
    /* raw */
  }
  return { status: res.statusCode, body: parsed }
}

/** 独立 setup：trust/profile/desktop 行为全可编排。ADR-0043 T5：写路径经真 intake + recordingLadder
 * 假件承接（HostApiOverrides 写假件退役）；断言键保持 calls.<arm>[0].opts 形态（opts = ladder 请求对象）。 */
function setupTrust({ trust, profile, overrides = {}, ladderScripts = {}, execGate } = {}) {
  // round-2 遗留外网清偿 A 类：default 双线路指环回源（controller defaultRoutes 测试缝）
  const controller = createRegistryController({}, { scope: SCOPE, defaultRoutes: LB_ROUTES })
  const calls = { listInstalled: [], scheduleRestart: [], upgrade: [], uninstall: [], selfUpgrade: [], desktopInstall: [], desktopToggle: [], desktopUpgrade: [], desktopUninstall: [], desktopSelfUpgrade: [], toggle: [], existingIds: [], install: [] }
  const effectiveProfile = profile ?? { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }
  const webInstallShape = (id) => ({ id, pkg: 'pkg-i', spec: 'pkg-i@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' })
  const desktopShape = (pkg, extra = {}) => ({ id: 'x', pkg, spec: `${pkg}@2.0.0`, version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '', via: 'desktop-manager', ...extra })
  // —— 内建缺省脚本（记录 + 按 kind 分流回放），ladderScripts 覆盖同名动作（T5 写测试缝）——
  const builtinScripts = {
    install: (req) => {
      if (req.scope.profile.kind === 'web') { calls.install.push({ id: req.id, cfg: req.cfg, opts: req }); return webInstallShape(req.id) }
      calls.desktopInstall.push({ id: req.id, opts: req }); return { id: req.id, pkg: 'pkg-d', spec: 'pkg-d@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '', via: 'desktop-manager' }
    },
    upgrade: (req) => {
      if (req.scope.profile.kind === 'web') { calls.upgrade.push({ pkg: req.pkg, opts: req }); return { id: 'x', pkg: req.pkg, spec: `${req.pkg}@2.0.0`, version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } }
      calls.desktopUpgrade.push({ pkg: req.pkg, opts: req }); return desktopShape(req.pkg, { fromVersion: '1.0.0' })
    },
    uninstall: (req) => {
      if (req.scope.profile.kind === 'web') { calls.uninstall.push({ pkg: req.pkg, opts: req }); return { pkg: req.pkg, liveDisabled: false, needsRestart: true, leftovers: [] } }
      calls.desktopUninstall.push({ pkg: req.pkg, opts: req }); return { pkg: req.pkg, liveDisabled: false, needsRestart: true, leftovers: [], via: 'desktop-manager', output: '' }
    },
    'set-enabled': (req) => {
      if (req.scope.profile.kind === 'web') { calls.toggle.push({ pkg: req.pkg, enabled: req.enabled, opts: req }); return { pkg: req.pkg, enabled: req.enabled, applied: 'restart-required', via: 'fallback', warnings: [] } }
      calls.desktopToggle.push({ pkg: req.pkg, enabled: req.enabled, opts: req }); return { pkg: req.pkg, enabled: req.enabled, applied: 'live', via: 'delegate', warnings: [] }
    },
    'self-upgrade': (req) => {
      // desktop 臂走 D3（经 desktop 梯脚本）；web 臂走 web 梯
      if (req.scope.profile.kind === 'web') { calls.selfUpgrade.push({ pkgName: req.pkg, currentVersion: req.currentVersion, opts: req }); return { pkg: 'dsh-m', version: '9.9.9', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true } }
      calls.desktopSelfUpgrade.push({ pkg: req.pkg, currentVersion: req.currentVersion, opts: req }); return { id: req.pkg, pkg: req.pkg, spec: `https://example.com/${req.pkg}-9.9.9.tgz`, version: '9.9.9', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '', via: 'desktop-manager' }
    },
  }
  const merged = { ...builtinScripts, ...ladderScripts }
  // ADR-0034 hermetic 缺省（评审 H1：CI/端侧无 PATH dsh 时真 execRoute 判 refuse，本套件必须绿）
  const execGateDefault = execGate ?? (async () => ({ route: 'spawn' }))
  const intake = createIntake(
    { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder(merged).ladder, execGate: execGateDefault },
    { profile: effectiveProfile, namespace: 'host', channel: 'panel', policy: 'host' },
  )
  const dispatcher = createApiDispatcher({
    controller,
    pkg: { name: 'dsh-m', version: '0.0.0-test' },
    profile: effectiveProfile,
    intake,
    deps: {
      resolveDshVersion: async () => '0.0.0-dsh-test',
      existingMarketIds: async (ids) => {
        calls.existingIds.push(ids)
        // 收藏头像修复（2026-10-31）：core 返回形态含 icons map（有声明 icon 的 present 条目）
        return { present: ids.filter((i) => i !== 'gone'), icons: { a: 'https://example.com/a.png' }, stats: { a: { downloads: 44720, stars: 33 } } }
      },
      getCommunitySummary: async () => ({
        enabled: false, status: 'disabled', version: null, checkedAt: null, fetchedAt: null,
        route: null, acceptedCount: 0, upstreamCount: null, displaced: 0,
        skippedDirty: 0, skippedSubpathNoNpm: 0, errors: [], warnings: [],
      }),
      ...(trust !== undefined ? { rejectRequest: trust } : {}),
      listInstalledWithMeta: async (cfg, opts) => {
        calls.listInstalled.push(opts)
        return { items: [], others: 0, profileDir: '/tmp/profile', registryState: { configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale', isDefault: true, stale: true, fetchedAt: null, errors: [], count: 0 } }
      },
      scheduleRestart: (port) => {
        calls.scheduleRestart.push(port)
        return { pid: 1, helperPid: undefined, via: 'app-exit' }
      },
      ...overrides,
    },
  })
  return { dispatcher, calls }
}

const ALL_METHODS = ['ping', 'self-check', 'registry', 'market', 'published-at', 'installed', 'readme', 'status', 'install', 'uninstall', 'set-enabled', 'upgrade', 'restart', 'registry-config', 'registry-config-apply', 'set-community', 'registry-default-download', 'registry-diagnose', 'self-upgrade', 'no-such-method']

let cacheRoot = ''
beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), 'dshm-apip-'))
  process.env.DSHM_CACHE_DIR = cacheRoot
  // 0.9.79：mutation 用例可能落真实实现的外部操作日志——隔离 journal，不触碰真实 ~/.dsh
  process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(cacheRoot, 'external-operations.json')
  // 0.10.0：D3 全链用例走真实 intent ledger——隔离，不触碰真实 ~/.dsh
  process.env.DSHM_UPGRADE_INTENT_FILE = join(cacheRoot, 'self-upgrade-intent.json')
})
afterEach(() => {
  delete process.env.DSHM_CACHE_DIR
  delete process.env.DSHM_EXTERNAL_JOURNAL_FILE
  delete process.env.DSHM_UPGRADE_INTENT_FILE
  if (cacheRoot) rmSync(cacheRoot, { recursive: true, force: true })
})

describe('host-api trust 委派（ADR-0005）', () => {
  it('全 method（含 ping、未知 method）先过 trust：401/403 原样投影，业务零调用', async () => {
    const seen = []
    const { dispatcher, calls } = setupTrust({
      trust: (req) => {
        seen.push(String(req.headers['x-probe'] ?? ''))
        return 401
      },
    })
    for (const method of ALL_METHODS) {
      const res = await callApi(dispatcher, { headers: { ...JSON_HEADERS, 'x-probe': method }, body: { method, pkg: 'x', id: 'x' } })
      assert.equal(res.status, 401, `method=${method} 应 401`)
      assert.equal(res.body?.ok, false)
      assert.match(String(res.body?.error), /认证/)
    }
    assert.equal(seen.length, ALL_METHODS.length)
    assert.equal(calls.listInstalled.length, 0)
    assert.equal(calls.upgrade.length, 0)
    assert.equal(calls.scheduleRestart.length, 0)
  })

  it('trust 先于 POST/Content-Type 检查：GET 与非 JSON 也在被拒时返回宿主状态码', async () => {
    const { dispatcher } = setupTrust({ trust: () => 403 })
    assert.equal((await callApi(dispatcher, { method: 'GET', headers: {}, body: { method: 'ping' } })).status, 403)
    assert.equal((await callApi(dispatcher, { headers: { 'content-type': 'text/plain' }, body: { method: 'ping' } })).status, 403)
    assert.equal((await callApi(dispatcher, { headers: {}, body: undefined })).status, 403)
  })

  it('未注入 trust → fail-closed：一切请求（含 ping）403，业务零调用', async () => {
    const { dispatcher, calls } = setupTrust({})
    for (const method of ['ping', 'market', 'restart', 'no-such']) {
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method } })
      assert.equal(res.status, 403, `method=${method} 应 fail-closed 403`)
    }
    assert.equal(calls.listInstalled.length, 0)
    assert.equal(calls.scheduleRestart.length, 0)
  })

  it('trust 抛错 → fail-closed 403（宿主异常不外泄）', async () => {
    const { dispatcher } = setupTrust({ trust: () => { throw new Error('connection service exploded') } })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(res.status, 403)
    assert.match(String(res.body?.error), /信任检查/)
    assert.doesNotMatch(String(res.body?.error), /exploded/)
  })

  it('Desktop 场景语义：无 Origin 请求被 trust 放行后可达只读 method', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })
    assert.equal(res.status, 200)
    assert.equal(calls.listInstalled.length, 1)
  })
})

describe('host-api ping.profile（GUI chip 数据源）', () => {
  it('ping 携带 profile { name, kind, source }', async () => {
    const { dispatcher } = setupTrust({
      trust: () => undefined,
      profile: { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body.profile, { name: 'desktop', kind: 'desktop', source: 'host' })
  })
})

describe('host-api market-ids-exist（0.9.87 FP2：收藏 stale 批量化）', () => {
  it('合法 ids → 200 + present 透传 + 桩收到 trim 后数组', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market-ids-exist', ids: ['a', 'gone', ' b '] } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body.present, ['a', 'b'])
    // 收藏头像修复（2026-10-31）：icons 随 membership 同批透传（core → host-api → 客户端链路钉）
    assert.deepEqual(res.body.icons, { a: 'https://example.com/a.png' }, 'icons map 透传在')
    // 收藏统计新鲜度（2026-11-13）：stats 随 membership 同批透传（core → host-api → 客户端链路钉）
    assert.deepEqual(res.body.stats, { a: { downloads: 44720, stars: 33 } }, 'stats map 透传在')
    assert.deepEqual(calls.existingIds, [['a', 'gone', 'b']], 'trim 后透传，缺席剔除由 core 负责')
  })

  it('malformed ids → 400（非数组 / 含非字符串 / trim 空串）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined })
    for (const ids of ['x', ['a', 1], ['a', '  ']]) {
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market-ids-exist', ids } })
      assert.equal(res.status, 400, `ids=${JSON.stringify(ids)} 应 400`)
      assert.match(String(res.body?.error), /非法 ids/)
    }
    assert.equal(calls.existingIds.length, 0, '校验失败不得触达 core')
  })
})

describe('host-api profile 能力表路由（Task 8）', () => {
  const desktopProfile = { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' }

  it('desktop：仅 restart → 409 结构化拒绝（0.9.8 唯一保留项；Electron 生命周期归官方壳）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'restart', pkg: 'pkg-x' } })
    assert.equal(res.status, 409)
    assert.equal(res.body.code, 'unsupported-on-profile')
    assert.equal(res.body.errorCode, 'PROFILE_UNSUPPORTED', '#104 Batch 1a：kebab code 保留 + errorCode 派生')
    assert.equal(res.body.action, 'restart')
    assert.equal(res.body.profile, 'desktop')
    assert.ok(String(res.body.guidance).length > 0, '应携带官方入口指引')
    assert.equal(calls.scheduleRestart.length, 0, 'restart helper 不得被触碰')
  })

  // 0.9.8：upgrade/uninstall/self-upgrade 借鉴 dsh-market 全部改委派官方管理器 adapter
  // （本机实证：dshmarket 正是经 installBundle 覆盖安装把 dsh-m 升 0.9.3→0.9.4/0.9.5 的）
  it('desktop：upgrade / uninstall / self-upgrade → 委派 Desktop adapter（携带 profile 目录与名字）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    const up = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-x' } })
    assert.equal(up.status, 200)
    assert.equal(up.body.via, 'desktop-manager')
    assert.equal(up.body.fromVersion, '1.0.0')
    assert.equal(calls.desktopUpgrade.length, 1)
    assert.equal(calls.desktopUpgrade[0].pkg, 'pkg-x')
    assert.equal(calls.desktopUpgrade[0].opts.scope.profile.dir, '/d/profiles/desktop', 'desktop 委派读 scope 单源（T4）')
    assert.equal(calls.upgrade.length, 0, 'web 事务不得被触达')

    const un = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'uninstall', pkg: 'pkg-y' } })
    assert.equal(un.status, 200)
    assert.equal(un.body.via, 'desktop-manager')
    assert.equal(calls.desktopUninstall.length, 1)
    assert.equal(calls.desktopUninstall[0].pkg, 'pkg-y')
    assert.equal(calls.desktopUninstall[0].opts.scope.profile.dir, '/d/profiles/desktop', 'desktop 卸载读 scope 单源（T4）')
    assert.equal(calls.uninstall.length, 0, 'web 事务不得被触达')

    const su = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(su.status, 200)
    assert.equal(su.body.needsRestart, true, 'needsRestart 透传（R10）')
    assert.equal(su.body.version, '9.9.9')
    assert.equal(calls.desktopSelfUpgrade.length, 1, 'self-upgrade 走 D3 desktopSelfUpgradeViaTarball(dsh-m)')
    assert.equal(calls.desktopSelfUpgrade[0].pkg, 'dsh-m')
    assert.equal(calls.desktopSelfUpgrade[0].currentVersion, '0.0.0-test')
    assert.equal(calls.desktopSelfUpgrade[0].opts.scope.profile.dir, '/d/profiles/desktop', 'D3 账实复读 dir = scope 单源（T4）')
    assert.equal(calls.desktopInstall.length, 0, '不再走 desktopInstall（0.2.1 守卫必拦路径已弃）')
    assert.equal(calls.selfUpgrade.length, 0, 'web 事务不得被触达')
  })

  // 0.10.0 T17 端到端钉（host-api 面）：upgrade(dsh-m) 经真链 desktopUpgradeFromRegistry → core 缝 → D3，
  // host-api 层零特判（改道唯一执行点在 core 缝）。
  it('0.10.0 改道端到端：desktop upgrade(dsh-m) → installBundle 恰一次收 tarball URL、removeBundle 零调用', async () => {
    const wire = { installBundle: [], removeBundle: [] }
    const service = {
      listPlugins: async () => [],
      setPluginEnabled: async () => ({}),
      setBundleEnabled: async () => ({}),
      installBundle: async (spec, options) => {
        wire.installBundle.push({ spec, options })
        return { changed: true, application: 'restart-required', stage: 'install', bundle: 'dsh-m', packageResult: { exitCode: 0 } }
      },
      removeBundle: async (name) => {
        wire.removeBundle.push(name)
        return { changed: true, application: 'applied', stage: 'remove', bundle: name }
      },
      listBundles: async () => [{ name: 'dsh-m', installed: true, enabled: true }],
    }
    // ADR-0043 T5：端到端真链——真 intake + 真 desktop 梯（manager 端口直探 wire service，
    // net 脚本编 npmLatest/tarball；listInstalled 缝注入 D3 账实复读）
    const { createIntake, createDesktopLadder } = await import('../lib/core/intake.js')
    const { scriptedNetPort } = await import('./helpers/intake-fakes.mjs')
    const desktopLadderNet = scriptedNetPort({ latest: { 'dsh-m': { version: '0.10.0' } }, tarball: { 'dsh-m@0.10.0': 'https://example.com/dsh-m-0.10.0.tgz' }, times: { 'dsh-m': { '0.10.0': new Date('2020-01-01').getTime() } } })
    const e2eIntake = createIntake({
      manager: { get: () => service, ensure: async () => service },
      net: desktopLadderNet,
      ladder: createDesktopLadder({
        manager: { get: () => service, ensure: async () => service },
        net: desktopLadderNet,
        npmTarballUrl: async () => 'https://example.com/dsh-m-0.10.0.tgz',
        listInstalled: async () => ({ items: [{ pkg: 'dsh-m', name: 'dsh-m', version: '0.9.94' }], others: [], complete: true }),
        // hermetic：收录匹配链走本地夹具（registry ready + 社区 disabled），零外网
        loadRegistry: async () => ({ configuredAddress: '', activeAddress: null, source: 'bundled', status: 'ready', isDefault: true, stale: false, fetchedAt: new Date().toISOString(), errors: [], count: 0, registry: { version: 1, plugins: [] } }),
        fetchCommunityCatalog: async () => ({ state: { enabled: false, status: 'disabled', version: null, checkedAt: null, fetchedAt: null, route: null, count: 0, errors: [], warnings: [] }, catalog: null }),
        precheck: async () => null,
      }),
    }, { profile: desktopProfile, namespace: 'host', channel: 'panel', policy: 'host' })
    const dispatcher = createApiDispatcher({
      controller: createRegistryController({}, { scope: SCOPE, defaultRoutes: LB_ROUTES }),
      pkg: { name: 'dsh-m', version: '0.9.94' },
      profile: desktopProfile,
      intake: e2eIntake,
      deps: { resolveDshVersion: async () => '0.0.0-dsh-test', rejectRequest: () => undefined },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'dsh-m' } })
    assert.equal(res.status, 200)
    assert.deepEqual(wire.installBundle.map((c) => c.spec), ['https://example.com/dsh-m-0.10.0.tgz'])
    assert.deepEqual(wire.removeBundle, [], '自升级绝不 remove+add')
    assert.equal(res.body.needsRestart, true)
    assert.equal((await readUpgradeIntent())?.status, 'resolved', 'D3 intent 已被本进程就地收口')
  })

  it('desktop：install 路由到 Desktop adapter（携带 profile 名），不走 web 事务', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-d' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'desktop-manager')
    assert.equal(calls.desktopInstall.length, 1)
    assert.equal(calls.desktopInstall[0].opts.scope.profile.name, 'desktop')
    assert.equal(calls.desktopInstall[0].opts.scope.profile.dir, '/d/profiles/desktop', 'desktop 安装读 scope 单源（T4）')
  })

  it('desktop：set-enabled 路由到 desktopToggle（scope 单源，T4）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'pkg-d', enabled: false } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'delegate')
    assert.equal(calls.desktopToggle.length, 1)
    assert.equal(calls.desktopToggle[0].opts.scope.profile.dir, '/d/profiles/desktop')
    assert.equal(calls.desktopToggle[0].opts.scope.profile.name, 'desktop')
    assert.equal(calls.toggle.length, 0, 'web toggle 不得被触达')
  })

  it('desktop：只读 method 照常可达', async () => {
    const { dispatcher } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })).status, 200)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'status' } })).status, 200)
  })

  // 0.9.5 双 profile 读路径接线（Windows 实机回归 2026-10-01）：desktop 下 GUI 的 installed /
  // market 漏传 profile → listInstalledPlugins 落回 webProfileDir，已装页恒显
  // 「web profile 尚未安装任何插件」、市场已装徽标恒空（tools 面同链路已接线故 dshm_list 正常）。
  it('desktop：installed / market 读路径消费 active profile（profileDir + profile 名）', async () => {
    const marketOpts = []
    const { dispatcher, calls } = setupTrust({
      trust: () => undefined,
      profile: desktopProfile,
      overrides: {
        listMarket: async (cfg, opts) => {
          marketOpts.push(opts)
          return { items: [], total: 0, offset: 0, limit: 24, categoryCounts: { primary: 0, community: 0 }, registryState: { configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale', isDefault: true, stale: true, fetchedAt: null, errors: [], count: 0 } }
        },
      },
    })
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })).status, 200)
    assert.equal(calls.listInstalled.length, 1)
    assert.equal(calls.listInstalled[0].scope.profile.dir, '/d/profiles/desktop', 'installed 必须读 active profile 目录，不得落回 web')
    assert.equal(calls.listInstalled[0].scope.profile.name, 'desktop', 'registry/社区缓存必须按 profile 分段')
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })).status, 200)
    assert.equal(marketOpts.length, 1)
    assert.equal(marketOpts[0].scope.profile.dir, '/d/profiles/desktop', 'market 已装徽标必须读 active profile 目录')
    assert.equal(marketOpts[0].scope.profile.name, 'desktop')
  })

  it('unknown profile：install / set-enabled 也拒绝', async () => {
    const { dispatcher, calls } = setupTrust({
      trust: () => undefined,
      profile: { name: 'dev', kind: 'unknown', dir: '/d/profiles/dev', source: 'host' },
    })
    for (const method of ['install', 'set-enabled', 'upgrade', 'restart']) {
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method, pkg: 'x', id: 'x', enabled: true } })
      assert.equal(res.status, 409, `method=${method} 应 409`)
    }
    assert.equal(calls.desktopInstall.length, 0)
    assert.equal(calls.desktopToggle.length, 0)
  })

  it('web：行为零漂移（install/upgrade/restart 走既有 deps）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined })
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'restart' } })).status, 200)
    assert.equal(calls.scheduleRestart.length, 1)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'p', enabled: true } })).status, 200)
    assert.equal(calls.toggle.length, 1)
  })
})

// ---------- issue #107：registry 社区摘要读路径的 profile 段 ----------
// 0.9.87 FP3 起 getCommunitySummary 改道 mergedOutcome，registry 臂只传 namespace 'host'，profile 落
// 缺省 WEB_PROFILE → desktop 下摘要臂恒读 cache/web/host/awesome/，而 market 臂写的是
// cache/<profile>/host/awesome/。web 段在 desktop 恒冷启动；摘要 waiter 仅 3s、回包即 abort
// （res close → signal），另起的整份目录拉取被腰斩、缓存永不落盘 → 设置页社区卡「始终不可用」、
// 强制刷新不自愈。与 installed / market / market-ids-exist 三条读路径同款接线：profile: profile.name。
import { mkdirSync, writeFileSync } from 'node:fs'
import { getCommunitySummary as realGetCommunitySummary, _resetCommunityBodyMemoForTests } from '../lib/core/community.js'
import { _resetMergedMarketForTests } from '../lib/core/merged-market.js'

describe('issue #107：registry 社区摘要读路径消费 active profile（desktop 设置页「始终不可用」回归锚）', () => {
  const desktopProfile = { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' }
  const aquaProfile = { name: 'aqua', kind: 'web', dir: '/h/profiles/aqua', source: 'host' }
  const disabledSummary = () => ({
    enabled: false, status: 'disabled', version: null, checkedAt: null, fetchedAt: null,
    route: null, acceptedCount: 0, upstreamCount: null, displaced: 0,
    skippedDirty: 0, skippedSubpathNoNpm: 0, errors: [], warnings: [],
  })
  /** 记录型桩：只记 getCommunitySummary 第三参（接线断言面），不触网络。 */
  function summaryOptsRecorder() {
    const seen = []
    return {
      seen,
      getCommunitySummary: async (_registry, _cfg, opts) => {
        seen.push(opts)
        return disabledSummary()
      },
    }
  }
  // 跨用例隔离（mergedOutcome L2 代存储 / readCache L1 memo 均为模块级状态）
  beforeEach(() => {
    _resetMergedMarketForTests()
    _resetCommunityBodyMemoForTests()
  })

  it('desktop：registry 社区摘要收 active profile 名（opts.profile=desktop / namespace=host / force 不连坐）', async () => {
    const rec = summaryOptsRecorder()
    const { dispatcher } = setupTrust({
      trust: () => undefined,
      profile: desktopProfile,
      overrides: { getCommunitySummary: rec.getCommunitySummary },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry', force: true } })
    assert.equal(res.status, 200)
    assert.equal(rec.seen.length, 1)
    assert.equal(rec.seen[0].scope.profile.name, 'desktop', '社区摘要缓存段必须按 active profile 分段（缺省即落回 web 段：issue #107）')
    assert.equal(rec.seen[0].scope.namespace, 'host')
    assert.equal(rec.seen[0].force, false, '强制刷新只属精选链，不连坐社区 summary（0.9.11 契约不变）')
    assert.equal(typeof rec.seen[0].signal?.aborted, 'boolean', '请求 signal 照常透传')
  })

  it('web 与自定义 web profile：registry 社区摘要 profile 段随 active profile 名（web 宿主与缺省 WEB_PROFILE 同路）', async () => {
    const cases = [
      ['缺省 web', undefined, 'web'],
      ['自定义 web profile', aquaProfile, 'aqua'],
    ]
    for (const [label, profile, expected] of cases) {
      const rec = summaryOptsRecorder()
      const { dispatcher } = setupTrust({
        trust: () => undefined,
        ...(profile ? { profile } : {}),
        overrides: { getCommunitySummary: rec.getCommunitySummary },
      })
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry' } })
      assert.equal(res.status, 200, label)
      assert.equal(rec.seen.length, 1, label)
      assert.equal(rec.seen[0].scope.profile.name, expected, `${label}：profile 段 = active profile 名`)
      assert.equal(rec.seen[0].scope.namespace, 'host', label)
    }
  })

  it('desktop：registry 社区摘要命中 market 臂同段磁盘缓存 cache/<profile>/host/awesome（真实 getCommunitySummary，零网络）', async () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/community-catalog-sample.json', import.meta.url), 'utf8'))
    /** 预置一段社区缓存——镜像 market 臂落盘形态（meta.json + catalog-<version>.json，TTL 内）。 */
    const seedCache = (awesome, version, route, at) => {
      mkdirSync(awesome, { recursive: true })
      writeFileSync(join(awesome, `catalog-${version}.json`), JSON.stringify(fixture))
      writeFileSync(join(awesome, 'meta.json'), JSON.stringify({ version, checkedAt: at, fetchedAt: at, route }))
      return awesome
    }
    // 两段各置一份、版本互异：摘要臂读到哪一段由 version 直言——红相（漏传 → web 段）同样走缓存
    // 快路径，全程零网络（npmLatest 首腿恒走 npmjs 权威源，env 钉不住探测，故不靠「探测失败」判红）。
    // 目录形态按 env.cacheRoot：web 恒走旧路径 <root>/host/awesome，非 web 加同名段 <root>/<profile>/host/awesome
    const fresh = () => new Date(Date.now() - 60_000).toISOString()
    const webAt = fresh()
    const webAwesome = seedCache(join(cacheRoot, 'host', 'awesome'), '1.0.0', 'github', webAt)
    const version = '2026.1217.36412'
    const desktopAt = fresh()
    seedCache(join(cacheRoot, 'desktop', 'host', 'awesome'), version, 'jsdelivr', desktopAt)
    const { dispatcher } = setupTrust({
      trust: () => undefined,
      profile: desktopProfile,
      overrides: { getCommunitySummary: realGetCommunitySummary },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry' } })
    assert.equal(res.status, 200)
    const community = res.body.community
    assert.equal(community.status, 'ready', `desktop 段缓存必须被摘要臂读到（实得 ${community.status}: ${JSON.stringify(community.errors)}）`)
    assert.equal(community.version, version, '必须读到 desktop 段（cache/desktop/host/awesome）那一份；读到 web 段即 issue #107 复现')
    assert.equal(community.route, 'jsdelivr')
    assert.equal(community.checkedAt, desktopAt, 'checkedAt 取 desktop 段缓存 meta（本次未探测）')
    assert.equal(community.upstreamCount, fixture.plugins.length, 'upstreamCount = 目录条目数')
    assert.ok(community.acceptedCount > 0 && community.acceptedCount <= fixture.plugins.length, `acceptedCount=${community.acceptedCount}`)
    assert.deepEqual(community.errors, [])
    // web 段那份原样未动：摘要臂既没读它、也没往它写（红相绿相皆零网络零写入）
    assert.equal(JSON.parse(readFileSync(join(webAwesome, 'meta.json'), 'utf8')).checkedAt, webAt)
  })
})

// ---------- ADR-0026：升级失败信封 failureClass（缺省 target、systemic 显式白名单，评审 F1） ----------
import { InstallGuardError } from '../lib/core/market-mutation.js'
import { UpgradePathUnsupportedError } from '../lib/core/upgrade-target.js'
import { TransactionError } from '../lib/core/profile-transaction.js'
import { DesktopOpsError } from '../lib/core/profile-ops.js'
import { readFileSync } from 'node:fs'

describe('ADR-0026：upgrade 失败信封 failureClass', () => {
  const guardErr = () => new InstallGuardError({
    kind: 'compensated',
    message: '安装违例，已自动卸载',
    violations: [{ pkg: 'p', code: 'NO_DSH_MARKER', detail: 'd' }],
    needsRestart: true,
    restartSafe: true,
    compensation: { status: 'committed', note: 'compensated:p' },
  })
  const txErr = () => new TransactionError({
    kind: 'install-npm', healActions: [], output: '', status: 'rejected', ok: false,
    failure: { code: 'ABORTED', note: 'aborted' },
    snapshotRestoreVerified: false, profileConverged: false,
  })

  async function upgradeFailure(err) {
    // ADR-0043 T5：写测试缝经 ladder 脚本抛错（overrides 写假件已退役）
    const { dispatcher } = setupTrust({ trust: () => undefined, ladderScripts: { upgrade: async () => { throw err } } })
    return callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'p' } })
  }

  it('① 裸网络错（npmLatest ENOTFOUND 类）→ target（B4：单包网络错跳过继续，绝不整批停止）', async () => {
    const r = await upgradeFailure(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'))
    assert.equal(r.body.failureClass, 'target')
  })

  it('② InstallGuardError（装后守卫拦截）→ systemic', async () => {
    const r = await upgradeFailure(guardErr())
    assert.equal(r.body.failureClass, 'systemic')
    assert.equal(r.body.errorCode, 'INSTALL_GUARD_BLOCKED', '#104 Batch 1a：守卫臂 errorCode 派生')
  })

  it('③ TransactionError（事务半残）→ systemic', async () => {
    const r = await upgradeFailure(txErr())
    assert.equal(r.body.failureClass, 'systemic')
    assert.equal(r.body.errorCode, 'TX_ABORTED', '#104 Batch 2：failure.code（ABORTED）随行派生 TX_<code>，词典外码走客户端泛键回退；1a 泛码 TX_FAILED 仅 code 缺席时兜底')
  })

  it('④ DesktopOpsError(release-age-wait) → target（等待期属单包目标级）', async () => {
    const r = await upgradeFailure(new DesktopOpsError('release-age-wait', '目标版本仍在等待期内'))
    assert.equal(r.body.failureClass, 'target')
    assert.equal(r.body.errorCode, 'DESKTOP_RELEASE_AGE_WAIT', '#104 Batch 1a：desktop 码表派生')
  })

  it('⑤ DesktopOpsError(no-manager) → systemic（基建回退码白名单）', async () => {
    const r = await upgradeFailure(new DesktopOpsError('no-manager', '官方 pluginManager 服务不可用'))
    assert.equal(r.body.failureClass, 'systemic')
    assert.equal(r.body.errorCode, 'DESKTOP_NO_MANAGER', '#104 Batch 1a：desktop 码表派生')
  })

  it('⑥ UpgradePathUnsupportedError → 409 + code:upgrade-unsupported + reason 透出（#35 web 信封升级，对齐 desktop 形态）', async () => {
    const r = await upgradeFailure(new UpgradePathUnsupportedError('p', { code: 'local-spec', detail: '本地开发安装（file:../p）不从线上更新' }))
    assert.equal(r.status, 409)
    assert.equal(r.body.code, 'upgrade-unsupported')
    assert.equal(r.body.errorCode, 'UPGRADE_PATH_UNSUPPORTED', '#104 Batch 1a：web 梯专用码（同码两语义分臂）')
    assert.equal(r.body.failureClass, 'target', '批量语义不变（ADR-0026 decision 4：跳过继续）')
    assert.deepEqual(r.body.reason, { code: 'local-spec', detail: '本地开发安装（file:../p）不从线上更新' })
    assert.equal(r.body.error, '「p」无法自动升级：本地开发安装（file:../p）不从线上更新')
  })

  it('⑥-b 三码表驱动：reason.code 透传、status/code/failureClass 恒定（#35）', async () => {
    for (const reason of [
      { code: 'local-spec', detail: 'd1' },
      { code: 'github-spec-unparseable', detail: 'd2' },
      { code: 'source-unresolvable', detail: 'd3' },
    ]) {
      const r = await upgradeFailure(new UpgradePathUnsupportedError('p', reason))
      assert.equal(r.status, 409, `code=${reason.code} 应 409`)
      assert.equal(r.body.code, 'upgrade-unsupported', `code=${reason.code} 信封 code 恒定`)
      assert.equal(r.body.failureClass, 'target', `code=${reason.code} 批量语义恒定`)
      assert.deepEqual(r.body.reason, reason, `code=${reason.code} reason 透传`)
    }
  })

  it('⑥-c DesktopOpsError(upgrade-unsupported) reason 透出 + 无 reason 构造字段缺席（#35 desktop 对称）', async () => {
    const r = await upgradeFailure(new DesktopOpsError('upgrade-unsupported', '「p」无法自动升级：d', undefined, { code: 'local-spec', detail: 'd' }))
    assert.equal(r.status, 409)
    assert.equal(r.body.code, 'upgrade-unsupported')
    assert.equal(r.body.errorCode, 'UPGRADE_UNSUPPORTED', '#104 Batch 1a：desktop 臂同码派生专用码（与 web 梯 UPGRADE_PATH_UNSUPPORTED 分臂）')
    assert.equal(r.body.failureClass, 'target')
    assert.deepEqual(r.body.reason, { code: 'local-spec', detail: 'd' })
    const r2 = await upgradeFailure(new DesktopOpsError('release-age-wait', '目标版本仍在等待期内'))
    assert.equal(r2.status, 409)
    assert.equal(r2.body.reason, undefined, '既有信封零变化：无 reason 构造 → 字段缺席（既有用例③④⑤ 不受扰）')
  })

  it('⑥-d desktop 码表全量驱动（#104 Batch 1a/1b）：9 kebab → DESKTOP_*/UPGRADE_UNSUPPORTED（Batch 1b 收编 no-exec-capability）', async () => {
    for (const [kebab, screaming] of [
      ['no-manager', 'DESKTOP_NO_MANAGER'],
      ['install-refused', 'DESKTOP_INSTALL_REFUSED'],
      ['enable-failed', 'DESKTOP_ENABLE_FAILED'],
      ['verify-failed', 'DESKTOP_VERIFY_FAILED'],
      ['remove-failed', 'DESKTOP_REMOVE_FAILED'],
      ['rollback-failed', 'DESKTOP_ROLLBACK_FAILED'],
      ['build-approval-needed', 'DESKTOP_BUILD_APPROVAL_NEEDED'],
      ['release-age-wait', 'DESKTOP_RELEASE_AGE_WAIT'],
      ['upgrade-unsupported', 'UPGRADE_UNSUPPORTED'],
      ['no-exec-capability', 'DESKTOP_NO_EXEC_CAPABILITY'],
    ]) {
      const r = await upgradeFailure(new DesktopOpsError(kebab, `（测试注入）${kebab}`))
      assert.equal(r.status, 409, `code=${kebab}`)
      assert.equal(r.body.code, kebab, `code=${kebab} kebab 原值逐字保留`)
      assert.equal(r.body.errorCode, screaming, `code=${kebab} 派生`)
    }
  })

  it('⑦ 源结构锚：hooks.js api() 透传 failureClass（赋值表达式出现次数语义）', async () => {
    const src = readFileSync(new URL('../src/client/hooks.js', import.meta.url), 'utf8')
    assert.equal(src.split('err.failureClass = data.failureClass').length - 1, 1, `hooks.js 透传赋值恰 1 处，实得 ${src.split('err.failureClass = data.failureClass').length - 1}`)
  })
})

describe('ADR-0030（issue #39）：web kind 自定义名写分支接线（读写同一 dir 权威）', () => {
  const aquaProfile = { name: 'aqua', kind: 'web', dir: '/h/profiles/aqua', source: 'host' }

  it('install / upgrade / uninstall / self-upgrade → 事务入口 opts.scope 收 dir + name（T4 scope 单源）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: aquaProfile })
    const ins = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-w' } })
    assert.equal(ins.status, 200)
    assert.equal(calls.install[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(calls.install[0].opts.scope.profile.name, 'aqua')

    const up = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-w' } })
    assert.equal(up.status, 200)
    assert.equal(calls.upgrade[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(calls.upgrade[0].opts.scope.profile.name, 'aqua')

    const un = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'uninstall', pkg: 'pkg-w2' } })
    assert.equal(un.status, 200)
    assert.equal(calls.uninstall[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(calls.uninstall[0].opts.scope.profile.name, 'aqua')

    const su = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(su.status, 200)
    assert.equal(calls.selfUpgrade[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(calls.selfUpgrade[0].opts.scope.profile.name, 'aqua')
  })

  it('install / upgrade web 臂 opts 收 profile 名（web 梯 profile 漏传修复：registry/社区缓存按 profile 分段）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: aquaProfile })
    const ins = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-w' } })
    assert.equal(ins.status, 200)
    assert.equal(calls.install[0].opts.scope.profile.name, 'aqua', 'installFromRegistry opts.scope 单源（T4：registry 读侧缓存分段）')

    const up = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-w' } })
    assert.equal(up.status, 200)
    assert.equal(calls.upgrade[0].opts.scope.profile.name, 'aqua', 'upgradePlugin opts.scope 同透传（T4）')
  })

  it('set-enabled → togglePlugin deps.scope 收 dir+name（issue #43 标签透传，T4 scope 单源）', async () => {
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: aquaProfile })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'pkg-w3', enabled: true } })
    assert.equal(res.status, 200)
    assert.equal(calls.toggle[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(calls.toggle[0].opts.scope.profile.name, 'aqua')
  })

  it('desktop 分支零改动锚：desktop 委派 scope 值保持原值（T4 scope 化后 dir/name 同值）', async () => {
    const desktopProfile = { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' }
    const { dispatcher, calls } = setupTrust({ trust: () => undefined, profile: desktopProfile })
    const up = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-x' } })
    assert.equal(up.status, 200)
    assert.equal(calls.desktopUpgrade[0].opts.scope.profile.dir, '/d/profiles/desktop')
    assert.equal(calls.desktopUpgrade[0].opts.scope.profile.name, 'desktop')
    assert.equal(calls.upgrade.length, 0, 'web 事务不得被触达')
  })
})

describe('ADR-0030 源结构锚：host-api web 写分支接线计数（计划 T6.3 终值 13；ADR-0043 T4 写臂 scope 化后归零，T5 flip 退役换 purity 反向锚）', () => {
  it("src/core/host-api.ts 中 'profileDir: profile.dir' 出现次数 = 0（出现次数语义，非行数）", () => {
    const src = readFileSync(new URL('../src/core/host-api.ts', import.meta.url), 'utf8')
    assert.equal(src.split('profileDir: profile.dir').length - 1, 0, 'T4 起 desktop 委派与 web 写 deps 全部读 scope 单源，profileDir: profile.dir 形态归零')
  })
})

describe('ADR-0034：web 执行能力门 refuse 信封（评审 M2 补例，issue #65）', () => {
  it('web profile install refuse → 409 + code no-exec-capability + failureClass systemic', async () => {
    const { dispatcher, calls } = setupTrust({
      trust: () => undefined,
      profile: { name: 'ondevice', kind: 'web', dir: '/h/profiles/ondevice', source: 'host' },
      // ADR-0043 T5：执行能力门经 IntakeEnv.execGate 注入（overrides.routeWebMutation 退役）
      execGate: async () => ({ route: 'refuse', error: new DesktopOpsError('no-exec-capability', '环境不可执行子进程（测试注入）') }),
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-i' } })
    assert.equal(res.status, 409)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.code, 'no-exec-capability')
    assert.equal(res.body.failureClass, 'systemic', '非 target 白名单码 → systemic（批量短路语义）')
    assert.equal(calls.install.length, 0, '事务未动')
  })
})
