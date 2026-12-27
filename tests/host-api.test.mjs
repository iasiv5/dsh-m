/**
 * Task 5：/dshm Host API dispatcher（method 响应、4xx 映射、同源/JSON 防护、分页转发）。
 * 运行：npm run build && node --test tests/host-api.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
import { recordingLadder, fakeManagerPort } from './helpers/intake-fakes.mjs'
import { createIntake, createLiveNetPort } from '../lib/core/intake.js'
const SCOPE = makeScope('/tmp/profile')
import { describe, it, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { writeFileSync, rmSync, mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApiDispatcher, TrustDelegationUnavailableError, createDelegatedTrustCheck } from '../lib/core/host-api.js'
import { HttpError } from '../lib/core/httpx.js'
import { createRegistryController } from '../lib/core/registry-controller.js'
import { startLoopbackRegistry } from './loopback-registry.mjs'
import { TransactionError } from '../lib/core/profile-transaction.js'
import { DesktopOpsError } from '../lib/core/profile-ops.js'
import { readUpgradeIntent, resolveUpgradeIntent, writeUpgradeIntent } from '../lib/core/upgrade-intent.js'
import { clearPublishedAtCacheForTest } from '../lib/core/published-at.js'
import { resetNpmRouteForTests } from '../lib/core/npm-route.js'

const ORIGIN = 'http://127.0.0.1:3080'
const JSON_HEADERS = { 'content-type': 'application/json', origin: ORIGIN, host: '127.0.0.1:3080' }

/** ADR-0034 hermetic 桩：既有用例的 gate 恒 spawn（迁移表落点，真探测只在生产）。 */

function entry(i) {
  return {
    id: `plug-${i}`,
    name: `Plug ${i}`,
    description: `entry ${i}`,
    category: 'essentials',
    tags: [],
    source: 'npm',
    npm: `pkg-${i}`,
  }
}

function mockReq({ method = 'POST', headers = {}, body, raw } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = '/dshm'
  req.headers = { ...headers }
  req.resume = () => {}
  queueMicrotask(() => {
    if (raw !== undefined) {
      req.emit('data', Buffer.from(raw))
    } else if (body !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(body)))
    }
    req.emit('end')
  })
  return req
}

function mockRes() {
  const res = new EventEmitter()
  res.statusCode = null
  res.headers = null
  res.bodyText = ''
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
  }
  res.end = (text) => {
    res.bodyText = text ?? ''
    res.finished = true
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
    /* raw body */
  }
  return { status: res.statusCode, body: parsed, raw: res.bodyText }
}

function setup(overrides = {}, controllerInitial = {}, installedResult = null, { execGate, ladderScripts, desktopLadderScripts } = {}) {
  // round-2 遗留外网清偿 A 类：default 双线路指环回源（controller defaultRoutes 测试缝），
  // ensureReady/snapshot/registry-method 的真实 controller 装载零外网；断言面不变。
  const controller = createRegistryController(controllerInitial, { scope: SCOPE, defaultRoutes: LB_ROUTES })
  const calls = { listMarket: [], listInstalled: [], selfInstalled: [], diagnose: [], npm: [], install: [], upgrade: [], uninstall: [], toggle: [], selfUpgrade: [] }
  const webProfileShape = { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }
  // ADR-0043 T5：写路径经真 intake + recordingLadder（写假件退役）；断言键 calls.<cmd>[0].opts
  const builtinScripts = {
    install: (req) => { calls.install.push({ id: req.id, cfg: req.cfg, opts: req }); return { id: req.id, pkg: 'pkg-i', spec: 'pkg-i@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } },
    upgrade: (req) => { calls.upgrade.push({ pkg: req.pkg, opts: req }); return { id: 'x', pkg: req.pkg, spec: `${req.pkg}@2.0.0`, version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } },
    uninstall: (req) => { calls.uninstall.push({ pkg: req.pkg, opts: req }); return { pkg: req.pkg, liveDisabled: false, needsRestart: true, leftovers: [] } },
    'set-enabled': (req) => { calls.toggle.push({ pkg: req.pkg, enabled: req.enabled, opts: req }); return { pkg: req.pkg, enabled: req.enabled, applied: 'restart-required', via: 'fallback', warnings: [] } },
    'self-upgrade': (req) => { calls.selfUpgrade.push({ pkgName: req.pkg, currentVersion: req.currentVersion, opts: req }); return { pkg: 'dsh-m', version: '9.9.9', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true } },
  }
  // desktop 假梯（web 残局 delegate 臂承接）：回放 delegate-marker 形态，web 脚本被触达即红
  const desktopLadder = recordingLadder({
    install: desktopLadderScripts?.install ?? (async () => ({ ok: true, pkg: 'p', via: 'delegate-marker' })),
    upgrade: desktopLadderScripts?.upgrade ?? (async (req) => ({ id: 'x', pkg: req.pkg, spec: `${req.pkg}@2.0.0`, version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '', via: 'desktop-manager', fromVersion: '0.9.9' })),
    uninstall: desktopLadderScripts?.uninstall ?? (async (req) => ({ pkg: req.pkg, via: 'delegate-marker' })),
    'set-enabled': desktopLadderScripts?.['set-enabled'] ?? (async (req) => ({ pkg: req.pkg, enabled: req.enabled, applied: 'live', via: 'delegate', warnings: [] })),
    'self-upgrade': desktopLadderScripts?.['self-upgrade'] ?? (async (req) => ({ pkg: req.pkg, version: '9.9.9', needsRestart: true })),
  }).ladder
  // ADR-0034 hermetic 缺省（评审 H1：端侧无 PATH dsh 环境本套件必须绿——CI 上真 execRoute 判 refuse）
  const execGateDefault = execGate ?? (async () => ({ route: 'spawn' }))
  const intake = createIntake(
    { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({ ...builtinScripts, ...ladderScripts }).ladder, desktopLadder, execGate: execGateDefault },
    { profile: webProfileShape, namespace: 'host', channel: 'panel', policy: 'host' },
  )
  const dispatcher = createApiDispatcher({
    controller,
    pkg: { name: 'dsh-m', version: '0.0.0-test' },
    // 0.9.0：契约测试默认注入 pass-through 信任检查（守卫委派语义在 host-api-profile.test.mjs 单独覆盖）
    profile: webProfileShape,
    intake,
    deps: {
      listMarket: async (cfg, opts) => {
        calls.listMarket.push(opts)
        return {
          items: [entry(1), entry(2)],
          total: 2,
          offset: opts?.offset ?? 0,
          limit: opts?.limit ?? 50,
          categoryCounts: { market: 0, tools: 2, ui: 0, search: 0, other: 0 },
          registryState: {
            configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale',
            isDefault: true, stale: true, fetchedAt: null, errors: [], count: 2,
          },
          installedComplete: true,
          latestComplete: true,
          latestTimedOut: false,
          community: {
            enabled: true, status: 'ready', version: '2026.928.1', checkedAt: 't', fetchedAt: 't',
            route: 'jsdelivr', acceptedCount: 2, upstreamCount: 2, displaced: 0,
            skippedDirty: 0, skippedSubpathNoNpm: 0, errors: [], warnings: [],
            categoryLabels: { theme: '主题与外观' },
            categoryLabelsEn: { theme: 'Themes & Appearance' },
          },
        }
      },
      listInstalledWithMeta: async (cfg, opts) => {
        calls.listInstalled.push(opts)
        if (installedResult) return installedResult
        return {
          items: [],
          others: 0,
          profileDir: '/tmp/profile',
          registryState: {
            configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale',
            isDefault: true, stale: true, fetchedAt: null, errors: [], count: 2,
          },
        }
      },
      checkRegistryEntries: async (registry, options) => {
        calls.diagnose.push(options)
        return { checked: 0, passed: 0, failed: 0, issues: [], truncated: false }
      },
      npmLatest: async (pkg) => {
        calls.npm.push(pkg)
        return { version: '9.9.9', integrity: 'sha512-x' }
      },
      // 2026-12-17 裁决：self-check 随行读盘上本包版本的 hermetic 缺省（空 profile → 窗口字段缺席）；
      // 盘上新/进程旧窗口用例经 overrides 覆盖
      listInstalled: async (profileDir) => {
        calls.selfInstalled.push(profileDir)
        return { items: [], others: 0, complete: true }
      },
      // 缺省注入，避免 dispatcher 预热时真实 spawn `dsh --version`（ping 契约测试单独覆盖）
      resolveDshVersion: async () => '0.0.0-dsh-test',
      // 0.9.0：信任检查委派的 pass-through（Desktop 路由/守卫用例经 overrides 覆盖）
      rejectRequest: () => undefined,
      // 缺省 disabled 社区 summary：registry 契约测试不触真实社区网络；社区用例经 overrides 覆盖
      getCommunitySummary: async () => ({
        enabled: false, status: 'disabled', version: null, checkedAt: null, fetchedAt: null,
        route: null, acceptedCount: 0, upstreamCount: null, displaced: 0,
        skippedDirty: 0, skippedSubpathNoNpm: 0, errors: [], warnings: [],
      }),
      ...overrides,
    },
  })
  return { dispatcher, calls, controller }
}

let cacheRoot = ''
let LB = null
let LB_ROUTES = []
before(async () => {
  LB = await startLoopbackRegistry()
  LB_ROUTES = LB.routes
})
after(() => {
  LB?.close()
})
beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), 'dshm-api-'))
  process.env.DSHM_CACHE_DIR = cacheRoot
  // 0.9.79：mutation 用例可能落真实实现的外部操作日志——隔离 journal，不触碰真实 ~/.dsh
  process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(cacheRoot, 'external-operations.json')
  // 0.10.0：开机对账用例走真实 intent ledger——隔离，不触碰真实 ~/.dsh
  process.env.DSHM_UPGRADE_INTENT_FILE = join(cacheRoot, 'self-upgrade-intent.json')
})
afterEach(() => {
  delete process.env.DSHM_CACHE_DIR
  delete process.env.DSHM_EXTERNAL_JOURNAL_FILE
  delete process.env.DSHM_UPGRADE_INTENT_FILE
  if (cacheRoot) rmSync(cacheRoot, { recursive: true, force: true })
})

function writeRegistry(plugins) {
  const path = join(cacheRoot, 'primary-registry.json')
  writeFileSync(path, JSON.stringify({ version: 1, plugins }))
  return path
}

function primaryEntry(overrides = {}) {
  return {
    id: 'dsh-skins', name: 'DSH Skins', description: 'test', category: 'self-dev', tags: [],
    source: 'npm', npm: '@iasiv5/dsh-skins', github: 'iasiv5/dsh-skins',
    ...overrides,
  }
}

describe('host-api：协议防护', () => {
  it('GET / 其他 method → 405', async () => {
    const { dispatcher } = setup()
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const res = await callApi(dispatcher, { method, headers: JSON_HEADERS, body: { method: 'ping' } })
      assert.equal(res.status, 405)
    }
  })

  it('缺 Content-Type / 非 JSON → 415', async () => {
    const { dispatcher } = setup()
    const noCt = await callApi(dispatcher, { headers: { origin: ORIGIN, host: '127.0.0.1:3080' }, body: { method: 'ping' } })
    assert.equal(noCt.status, 415)
    assert.equal(noCt.body.errorCode, 'API_UNSUPPORTED_MEDIA', '#104 Batch 1a：415 臂 errorCode 投影')
    assert.equal((await callApi(dispatcher, { headers: { ...JSON_HEADERS, 'content-type': 'text/plain' }, body: { method: 'ping' } })).status, 415)
  })

  it('malformed JSON / 空 body / null / 数组顶层 / 缺 method → 400', async () => {
    const { dispatcher } = setup()
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, raw: '{broken' })).status, 400)
    const empty = await callApi(dispatcher, { headers: JSON_HEADERS })
    assert.equal(empty.status, 400)
    assert.equal(empty.body.errorCode, 'API_BAD_JSON', '#104 Batch 1a：BadJson 装配器 errorCode 投影')
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, raw: 'null' })).status, 400)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, raw: '[1,2]' })).status, 400)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: {} })).status, 400)
  })

  it('body 超过 1 MiB → 413', async () => {
    const { dispatcher } = setup()
    const big = { method: 'ping', pad: 'x'.repeat(1024 * 1024 + 10) }
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: big })
    assert.equal(res.status, 413)
    assert.equal(res.body.error, '请求体过大', '413 文案随 fail 装配点逐字保留')
    assert.equal(res.body.errorCode, 'API_BODY_TOO_LARGE', '#104 Batch 1a：413 臂 errorCode 投影')
  })

  it('trust 委派 pass-through：无 Origin 请求按注入语义放行（Desktop 桥剥 Origin 后可达）', async () => {
    const { dispatcher } = setup()
    assert.equal((await callApi(dispatcher, { headers: { 'content-type': 'application/json' }, body: { method: 'ping' } })).status, 200)
    assert.equal((await callApi(dispatcher, { headers: { 'content-type': 'application/json', host: '127.0.0.1:3080' }, body: { method: 'registry' } })).status, 200)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })).status, 200)
  })

  it('trust 委派 403：不可信 Origin 由宿主检查拒绝，业务零调用', async () => {
    const { dispatcher, calls } = setup({
      rejectRequest: (req) => (String(req.headers.origin || '') === 'http://evil.example' ? 403 : undefined),
    })
    assert.equal((await callApi(dispatcher, { headers: { 'content-type': 'application/json', origin: 'http://evil.example', host: '127.0.0.1:3080' }, body: { method: 'market' } })).status, 403)
    assert.equal((await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })).status, 200)
    assert.equal(calls.listMarket.length, 1, '被拒请求零业务调用')
  })

  it('trust 委派 fail-closed：委派服务不可用以专用文案+code 区分（ADR-0005 追记）', async () => {
    const { dispatcher } = setup({
      rejectRequest: () => { throw new TrustDelegationUnavailableError('delegation down') },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 403)
    // 文案内容以字面量钉死（评审 R-2）：import 常量自身断言属恒真形态，措辞回退锚不住
    assert.equal(res.body.error, '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）')
    assert.equal(res.body.code, 'trust-delegation-unavailable')
    assert.equal(res.body.errorCode, 'TRUST_DELEGATION_UNAVAILABLE', '#104 Batch 1a：kebab code 保留 + SCREAMING errorCode 派生')
  })

  it('trust 委派普通异常仍不区分：TypeError → 旧文案，无 code 键（负向护栏）', async () => {
    const { dispatcher } = setup({
      rejectRequest: () => { throw new TypeError('boom') },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 403)
    assert.equal(res.body.error, '请求未通过宿主信任检查（不可信 Host/Origin 或跨站）')
    assert.equal('code' in res.body, false, '普通检查异常不得携带委派 code')
    assert.equal(res.body.errorCode, 'TRUST_REJECTED', '#104 Batch 1a：无 code 且 403 → TRUST_REJECTED 派生')
  })

  it('trust 委派真拒绝不变：403 旧文案 + 无 code 键（不变性护栏）', async () => {
    const { dispatcher } = setup({
      rejectRequest: () => 403,
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 403)
    assert.equal(res.body.error, '请求未通过宿主信任检查（不可信 Host/Origin 或跨站）')
    assert.equal('code' in res.body, false, '真拒绝不得携带委派 code')
    assert.equal(res.body.errorCode, 'TRUST_REJECTED', '#104 Batch 1a：真拒绝 403 → TRUST_REJECTED 派生')
  })

  it('未知 method → 404', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'nope' } })
    assert.equal(res.status, 404)
    assert.equal(res.body.errorCode, 'API_UNKNOWN_METHOD', '#104 Batch 1a：switch 默认臂 errorCode 投影')
  })

  it('「缺少 *」13 类站点一条 API_MISSING_PARAM 吃全（#104 Batch 1a：协议层实测 11 处，代表性抽查 4 法）', async () => {
    const { dispatcher } = setup()
    for (const [body, msg] of [
      [{ method: 'install' }, '缺少 id'],
      [{ method: 'uninstall' }, '缺少 pkg'],
      [{ method: 'set-enabled', enabled: true }, '缺少 pkg'],
      [{ method: 'registry-config-apply' }, '缺少 registryUrl'],
    ]) {
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body })
      assert.equal(res.status, 400)
      assert.equal(res.body.error, msg, `payload=${JSON.stringify(body)}`)
      assert.equal(res.body.errorCode, 'API_MISSING_PARAM', `payload=${JSON.stringify(body)}`)
    }
    const enabled = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'p' } })
    assert.equal(enabled.body.errorCode, 'API_MISSING_PARAM', '类型错「缺少 enabled（必须为 boolean）」同码')
    const removed = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', primaryOnly: true } })
    assert.equal(removed.status, 400)
    assert.equal(removed.body.errorCode, 'API_METHOD_REMOVED', 'primaryOnly 已删除臂 → API_METHOD_REMOVED')
  })

  it('405 只接受 POST 与 MarketQueryError 400 透传 → API_INVALID_PARAM（Batch 1b 边缘②）', async () => {
    // #104 Batch 1b（ADR-0042 边缘②）：400 域参数违例（MarketQueryError 透传等）与 405 →
    // API_INVALID_PARAM 一码吃同域；401 认证失败仍不派生（维持 1a 判例）。独立成 it——
    // mutants `invalid-param-derivation-dropped` 的 expect 钉本标题（killed-unrelated 教训：
    // expect 须指向 it 标题而非断言 message，#87 同款实录复现）。
    const { dispatcher } = setup()
    const get = await callApi(dispatcher, { method: 'GET', headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(get.status, 405)
    assert.equal(get.body.errorCode, 'API_INVALID_PARAM', '405 只接受 POST → API_INVALID_PARAM')
    const badSource = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', source: 'nope' } })
    assert.equal(badSource.status, 400)
    assert.equal(badSource.body.errorCode, 'API_INVALID_PARAM', 'MarketQueryError 透传臂 → API_INVALID_PARAM')
  })
})

describe('ADR-0042 Batch 1b：域站 errorCode 投影（HttpError 臂 / 422 臂码透传）', () => {
  it('HttpError 直达 errorStatus → 500 + failureClass target + errorCode HTTP_UPSTREAM_FAILED（httpx 14 站构造点零改动）', async () => {
    const { dispatcher } = setup({}, {}, null, {
      // web profile 经 delegate 臂打到 desktop 梯桩——最小可达路径，域语义零涉入（T5：execGate + desktopLadderScripts）
      execGate: async () => ({ route: 'delegate' }),
      desktopLadderScripts: { upgrade: async () => { throw new HttpError(502, 'HTTP 502') } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-a' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.error, 'HTTP 502', 'detail 保留原文')
    assert.equal(res.body.errorCode, 'HTTP_UPSTREAM_FAILED')
    assert.equal(res.body.failureClass, 'target', '与既有 500 兜底臂同形（超集只增 errorCode）')
  })
})

describe('host-api：method 响应', () => {
  it('ping 返回插件信息', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.plugin, 'dsh-m')
    assert.ok(res.body.boot)
  })

  it('restart 委派注入的生命周期调度器并传递 serving port 与 panel 通道（issue #51 / ADR-0032）', async () => {
    let calledWith = undefined
    const { dispatcher } = setup({
      scheduleRestart: (port, channel) => {
        calledWith = { port, channel }
        return { pid: 1, helperPid: undefined, via: 'app-exit' }
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'restart' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'app-exit')
    assert.equal(typeof res.body.requestedAt, 'number', 'ADR-0032 增补：requestedAt（host 时钟）随 payload 下发')
    assert.deepEqual(calledWith, { port: 3080, channel: 'panel' })
  })

  it('registry 返回 plugins + registryState；force 放行同源', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry', force: true } })
    assert.equal(res.status, 200)
    assert.ok(Array.isArray(res.body.plugins))
    assert.ok(['ready', 'stale'].includes(res.body.registryState.status), `force 加载状态 ${res.body.registryState.status}`)
  })

  it('primary-screenshots 从 active Primary Registry 取 repo，忽略客户端 github/url 覆盖且不加载社区', async () => {
    const seen = []
    let communityCalls = 0
    const file = writeRegistry([primaryEntry()])
    const s = setup({
      loadPrimaryScreenshots: async (github) => {
        seen.push(github)
        return ['https://raw.githubusercontent.com/iasiv5/dsh-skins/HEAD/docs/assets/preview-openbmc-1.webp']
      },
      getCommunitySummary: async () => {
        communityCalls += 1
        return { enabled: false, status: 'disabled', version: null, checkedAt: null, fetchedAt: null, route: null, acceptedCount: 0, upstreamCount: null, displaced: 0, skippedDirty: 0, skippedSubpathNoNpm: 0, errors: [], warnings: [] }
      },
    }, { registryUrl: file })

    const res = await callApi(s.dispatcher, {
      headers: JSON_HEADERS,
      body: { method: 'primary-screenshots', id: 'dsh-skins', github: 'attacker/other', url: 'https://attacker.example/screenshots.json' },
    })

    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.deepEqual(res.body.screenshots, ['https://raw.githubusercontent.com/iasiv5/dsh-skins/HEAD/docs/assets/preview-openbmc-1.webp'])
    assert.deepEqual(seen, ['iasiv5/dsh-skins'], '目标仓库只能来自 active Registry')
    assert.equal(communityCalls, 0, 'Primary截图读取不得加载 Community Catalog')
    assert.equal(s.calls.listMarket.length, 0, 'Primary截图读取不得走 listMarket/source=all')
  })

  it('primary-screenshots：缺 id → 400；未知 id 或无 github → 空列表且不调用 reader', async () => {
    const noGithub = primaryEntry({ id: 'no-github', npm: '@example/no-github', github: undefined })
    const file = writeRegistry([primaryEntry(), noGithub])
    const seen = []
    const s = setup({ loadPrimaryScreenshots: async (github) => { seen.push(github); return [] } }, { registryUrl: file })

    const missing = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'primary-screenshots' } })
    assert.equal(missing.status, 400)
    const unknown = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'primary-screenshots', id: 'unknown' } })
    assert.equal(unknown.status, 200)
    assert.deepEqual(unknown.body.screenshots, [])
    const noRepo = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'primary-screenshots', id: 'no-github' } })
    assert.equal(noRepo.status, 200)
    assert.deepEqual(noRepo.body.screenshots, [])
    assert.deepEqual(seen, [])
  })

  it('primary-screenshots：reader 失败降级为空图库', async () => {
    const file = writeRegistry([primaryEntry()])
    const s = setup({ loadPrimaryScreenshots: async () => { throw new Error('offline') } }, { registryUrl: file })
    const res = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'primary-screenshots', id: 'dsh-skins' } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body.screenshots, [])
  })

  it('primary-screenshots：内嵌 screenshots 在场即权威——解析直返且不调用 reader（ADR-0015 修订）', async () => {
    const seen = []
    const file = writeRegistry([primaryEntry({ screenshots: ['docs/a.png', 'shot b.png'] })])
    const s = setup({
      loadPrimaryScreenshots: async (github) => {
        seen.push(github)
        return ['https://attacker.example/should-not-be-used.png']
      },
    }, { registryUrl: file })

    const res = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'primary-screenshots', id: 'dsh-skins' } })

    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.deepEqual(res.body.screenshots, [
      'https://raw.githubusercontent.com/iasiv5/dsh-skins/HEAD/docs/a.png',
      'https://raw.githubusercontent.com/iasiv5/dsh-skins/HEAD/shot%20b.png',
    ])
    assert.deepEqual(seen, [], '内嵌主源在场时不得调用 manifest reader')
  })

  it('market 转发 query/offset/limit/source/sort，忽略客户端 withLatest，limit clamp 1..96（0.7.0 Task 7）', async () => {
    const { dispatcher, calls } = setup()
    const res = await callApi(dispatcher, {
      headers: JSON_HEADERS,
      body: {
        method: 'market', query: '主题', offset: 50, limit: 1000, withLatest: false,
        source: 'community', sort: { field: 'stars', dir: 'asc' },
      },
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.total, 2)
    const opts = calls.listMarket[0]
    assert.equal(opts.scope.namespace, 'host')
    assert.equal(opts.withLatest, true, 'withLatest 固定 true')
    assert.equal(opts.limit, 96, '超 96 clamp 到 96')
    assert.equal(opts.offset, 50)
    assert.equal(opts.query, '主题')
    assert.equal(opts.source, 'community', 'source 透传')
    assert.deepEqual(opts.sort, { field: 'stars', dir: 'asc' }, 'sort 透传')
    // 非法 source/sort → 400
    const badSource = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', source: 'zone' } })
    assert.equal(badSource.status, 400)
    assert.ok(badSource.body.error.includes('非法 source'))
    const badSort = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', sort: { field: 'name' } } })
    assert.equal(badSort.status, 400)
    assert.ok(badSort.body.error.includes('非法 sort'))
  })

  it('market limit 缺省为 32、负数归一（0.7.0 Task 7）', async () => {
    const { dispatcher, calls } = setup()
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(calls.listMarket[0].limit, 32)
    assert.equal(calls.listMarket[0].source, 'all', 'source 缺省 all')
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', limit: -5 } })
    assert.equal(calls.listMarket[1].limit, 32)
  })

  it('market 透传 probeMode 两态，非法值 400，缺省不下传（0.9.45 两段加载，ADR-0013）', async () => {
    const { dispatcher, calls } = setup()
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', probeMode: 'cache-only' } })
    assert.equal(calls.listMarket.at(-1).probeMode, 'cache-only')
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', probeMode: 'full' } })
    assert.equal(calls.listMarket.at(-1).probeMode, 'full')
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(calls.listMarket.at(-1).probeMode, undefined, '缺省不下传')
    const badOnly = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', probeMode: 'only' } })
    assert.equal(badOnly.status, 400, '市场页不设 only（force 走标志位，R6）')
    assert.ok(badOnly.body.error.includes('非法 probeMode'))
    const bad = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', probeMode: 'fast' } })
    assert.equal(bad.status, 400)
  })

  it('readme：未安装条目回源 npm 两腿兜底；兜底失败抛本地错误并附摘要（0.9.50 语义修订）', async () => {
    const notInstalled = async () => { throw new Error('web profile 未安装该插件: billion-context') }
    // ① 未安装 + npm 兜底有 readme → 200，payload.readme = 兜底内容
    const ok = setup({
      readInstalledPluginReadme: notInstalled,
      npmPackumentReadme: async () => ({ readme: '# demo readme' }),
    })
    const r1 = await callApi(ok.dispatcher, { headers: JSON_HEADERS, body: { method: 'readme', pkg: 'billion-context' } })
    assert.equal(r1.status, 200)
    assert.equal(r1.body.readme, '# demo readme')
    assert.equal(r1.body.pkg, 'billion-context')
    // ② 未安装 + 兜底也失败（离线等）→ 500，本地错误为主语、附兜底失败摘要（0.9.50：不再吞真实死因）
    const off = setup({
      readInstalledPluginReadme: notInstalled,
      npmPackumentReadme: async () => { throw new Error('offline') },
    })
    const r2 = await callApi(off.dispatcher, { headers: JSON_HEADERS, body: { method: 'readme', pkg: 'billion-context' } })
    assert.equal(r2.status, 500)
    assert.ok(r2.body.error.includes('未安装该插件'), '本地错误为主语')
    assert.ok(r2.body.error.includes('npm README 兜底失败'), '附兜底失败摘要')
    assert.ok(r2.body.error.includes('offline'), '摘要含终末腿原因')
    // ③ 已装 → 本地读取，不走兜底
    const local = setup({
      readInstalledPluginReadme: async () => ({ pkg: 'p', name: 'p', readme: 'local md', truncated: false }),
      npmPackumentReadme: async () => { throw new Error('不应调用') },
    })
    const r3 = await callApi(local.dispatcher, { headers: JSON_HEADERS, body: { method: 'readme', pkg: 'p' } })
    assert.equal(r3.status, 200)
    assert.equal(r3.body.readme, 'local md')
  })

  it('readme：profile.name 传入本地读取第三参（0.9.50 profile-aware 文案）', async () => {
    const seen = []
    const s = setup({
      readInstalledPluginReadme: async (...args) => {
        seen.push(args)
        return { pkg: 'p', name: 'p', readme: 'r', truncated: false }
      },
    })
    const res = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'readme', pkg: 'p' } })
    assert.equal(res.status, 200)
    assert.equal(seen.length, 1)
    assert.equal(seen[0][0], 'p')
    assert.equal(seen[0][1], '/tmp/profile')
    assert.equal(seen[0][2], 'web', '第三参 = setup 缺省 profile.name')
  })

  it('readme：兜底失败合成错误形态——本地错误（npm README 兜底失败: 终末腿原因）', async () => {
    const s = setup({
      readInstalledPluginReadme: async () => { throw new Error('desktop profile 未安装该插件: x') },
      npmPackumentReadme: async () => { throw new Error('响应超过上限 8388608 字节') },
    })
    const res = await callApi(s.dispatcher, { headers: JSON_HEADERS, body: { method: 'readme', pkg: 'x' } })
    assert.equal(res.status, 500)
    assert.equal(
      res.body.error,
      'desktop profile 未安装该插件: x（npm README 兜底失败: 响应超过上限 8388608 字节）',
    )
  })

  it('installed 转发 host namespace', async () => {
    const { dispatcher, calls } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })
    assert.equal(res.status, 200)
    assert.equal(calls.listInstalled[0].scope.namespace, 'host')
    assert.equal(res.body.registryState.status, 'stale')
  })

  it('installed {probe:false} → probeMode none（两段加载第一段）', async () => {
    const installedResult = {
      items: [{ pkg: 'pkg-a', name: 'A', version: '1.0.0', description: '', homepage: '', spec: '1.0.0', source: 'npm', dsh: true, path: '/x/a', outdated: false }],
      others: 0, profileDir: '/tmp/profile',
      registryState: { configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale', isDefault: true, stale: true, fetchedAt: null, errors: [], count: 1 },
    }
    const { dispatcher, calls } = setup({}, {}, installedResult)
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed', probe: false } })
    assert.equal(res.status, 200)
    assert.equal(calls.listInstalled[0].probeMode, 'none')
    assert.equal(res.body.items[0].latestVersion, undefined, 'probe:false 下无探测字段')
  })

  it('installed 缺省 probeMode full（工具/CLI 向后兼容护栏）', async () => {
    const { dispatcher, calls } = setup()
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installed' } })
    assert.equal(calls.listInstalled[0].probeMode, 'full')
  })

  it('installedUpdates：TTL=30 探测 + force 透传 + 七字段全量裁剪（两段加载第二段，ADR-0008 修订）', async () => {
    const installedResult = {
      items: [
        { pkg: 'pkg-a', name: 'A', version: '1.0.0', description: '', homepage: '', spec: '1.0.0', source: 'npm', dsh: true, path: '/x/a', outdated: true, latestVersion: '2.0.0' },
        { pkg: 'pkg-b', name: 'B', version: '1.0.0', description: '', homepage: '', spec: '1.0.0', source: 'npm', dsh: true, path: '/x/b', outdated: false, latestError: '更新检查未完成：超时', latestErrorCode: 'timeout' },
      ],
      others: 3, profileDir: '/tmp/profile',
      registryState: { configuredAddress: '', activeAddress: null, source: 'bundled', status: 'stale', isDefault: true, stale: true, fetchedAt: null, errors: [], count: 2 },
    }
    const { dispatcher, calls } = setup({}, {}, installedResult)
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installedUpdates' } })
    assert.equal(res.status, 200)
    assert.equal(calls.listInstalled[0].probeMode, 'only')
    assert.equal(calls.listInstalled[0].force, undefined, '缺省不透传 force')
    const resForce = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'installedUpdates', force: true } })
    assert.equal(resForce.status, 200)
    assert.equal(calls.listInstalled[1].force, true, 'force 透传 listInstalledWithMeta')
    assert.equal(res.body.updates.length, 2, 'latestError 项（outdated=false）也在 updates 内')
    for (const u of res.body.updates) {
      assert.deepEqual(new Set(Object.keys(u)), new Set(['pkg', 'latestVersion', 'latestTag', 'latestSha', 'outdated', 'upgradeBlocked', 'latestError', 'latestErrorCode']))
    }
    assert.equal(res.body.updates[0].latestVersion, '2.0.0')
    assert.equal(res.body.updates[1].latestError, '更新检查未完成：超时')
    assert.equal(res.body.items, undefined, '不携带全量已装负载')
    assert.equal(res.body.others, undefined)
  })

  it('registry-config 返回完整配置快照', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.registryUrl, '')
    assert.equal(res.body.configuredAddress, '')
    assert.equal(res.body.activeConfigAddress, '')
    assert.equal(res.body.pendingAddress, null)
    assert.equal(res.body.configStatus, 'ready')
    assert.deepEqual(res.body.configErrors, [])
    assert.ok('registryState' in res.body)
  })

  it('registry-config-apply：成功返回 applied 快照；无效返回 422 + errors', async () => {
    const file = join(cacheRoot, 'custom.json')
    writeFileSync(file, JSON.stringify({ version: 1, plugins: [entry(1)] }, null, 2))
    const { dispatcher } = setup()
    const ok = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config-apply', registryUrl: file } })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.applied, true)
    assert.equal(ok.body.activeConfigAddress, file)
    assert.equal(ok.body.registryUrl, file)
    assert.equal(ok.body.loaded ?? undefined, undefined)
    assert.equal(ok.body.registryState.source, 'custom-file')

    const bad = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config-apply', registryUrl: 'garbage' } })
    assert.equal(bad.status, 422)
    assert.equal(bad.body.ok, false)
    assert.ok(Array.isArray(bad.body.errors) && bad.body.errors.length > 0)
    assert.equal(bad.body.errorCode, 'REGISTRY_URL_INVALID', '#104 Batch 1b：地址形态站点码经 RegistryConfigError 422 臂透传')

    const dead = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config-apply', registryUrl: 'http://127.0.0.1:1/x.json' } })
    assert.equal(dead.status, 422)
    assert.ok(dead.body.errors.length > 0)
    // 1a 原钉「装载失败型 422 无 errorCode」已被 Batch 2 缺省兜底取代（REGISTRY_CONFIG_INVALID；ADR-0042 决策 3）：
    // error/errors 原文形态不变，errorCode 为纯超集键。
    assert.equal(dead.body.errorCode, 'REGISTRY_CONFIG_INVALID', '#104 Batch 2：装载失败型 422（err.errorCode 缺席）走 REGISTRY_CONFIG_INVALID 缺省兜底；error/errors 原文不动')
  })

  it('registry-config-apply 缺 registryUrl → 400', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config-apply' } })
    assert.equal(res.status, 400)
  })

  it('registry-default-download 返回默认 registry 且不改配置', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-default-download' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.ok(res.body.registry.plugins.length >= 0)
    assert.equal(res.body.registryState.isDefault, true)
  })

  it('set-community 切换 communityCatalog 并在 registry-config 回显（0.8.0 设置页开关）', async () => {
    const { dispatcher } = setup()
    const off = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-community', enabled: false } })
    assert.equal(off.status, 200)
    assert.equal(off.body.applied, true)
    assert.equal(off.body.communityCatalog, false)
    const cfg = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config' } })
    assert.equal(cfg.body.communityCatalog, false)
    const on = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-community', enabled: true } })
    assert.equal(on.status, 200)
    assert.equal(on.body.communityCatalog, true)
  })

  it('set-community 缺 enabled → 400', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-community' } })
    assert.equal(res.status, 400)
  })

  it('set-community 非布尔 enabled → 400', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-community', enabled: 'yes' } })
    assert.equal(res.status, 400)
  })

  it('self-check 本地版本领先 npm → ahead=true 且 outdated=false（0.8.0 dev 版显示）', async () => {
    const { dispatcher } = setup({
      npmLatest: async () => ({ version: '0.0.0-alpha', integrity: 'sha512-x' }),
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.outdated, false)
    assert.equal(res.body.ahead, true)
  })

  it('registry-diagnose 传递 signal 并返回 check', async () => {
    const { dispatcher, calls } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-diagnose' } })
    assert.equal(res.status, 200)
    assert.ok('check' in res.body)
    assert.ok('registryState' in res.body)
    assert.ok(calls.diagnose[0].signal instanceof AbortSignal || calls.diagnose[0].signal === undefined)
  })

  it('self-check 走注入的 npmLatest', async () => {
    const { dispatcher, calls } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.latest, '9.9.9')
    assert.equal(res.body.outdated, true)
    assert.deepEqual(calls.npm, ['dsh-m'])
  })

  it('self-check 盘上新/进程旧窗口（盘上 ≥ npm latest）→ installedVersion+pendingRestart=true（2026-12-17 裁决）', async () => {
    const seenDirs = []
    const { dispatcher } = setup({
      npmLatest: async () => ({ version: '0.13.1', integrity: 'sha512-x' }),
      listInstalled: async (profileDir) => {
        seenDirs.push(profileDir)
        return { items: [{ pkg: 'dsh-m', version: '0.13.1' }], others: 0, complete: true }
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    // 读盘锚定本插件所在 profile 目录
    assert.deepEqual(seenDirs, ['/tmp/profile'])
    assert.equal(res.body.current, '0.0.0-test')
    assert.equal(res.body.installedVersion, '0.13.1')
    assert.equal(res.body.pendingRestart, true)
    // payload 面不吞 npm 事实：outdated 仍按运行版本判 true，静默判定在 client derive 层
    assert.equal(res.body.outdated, true)
  })

  it('self-check 盘上新版仍低于 npm latest → pendingRestart=false（不误静默，箭头照常）', async () => {
    const { dispatcher } = setup({
      npmLatest: async () => ({ version: '0.14.0', integrity: 'sha512-x' }),
      listInstalled: async () => ({ items: [{ pkg: 'dsh-m', version: '0.13.1' }], others: 0, complete: true }),
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.installedVersion, '0.13.1')
    assert.equal(res.body.pendingRestart, false)
    assert.equal(res.body.outdated, true)
  })

  it('self-check 盘上与运行版本一致 → installedVersion/pendingRestart 双缺席（payload 形态零漂移）', async () => {
    const { dispatcher } = setup({
      npmLatest: async () => ({ version: '0.13.1', integrity: 'sha512-x' }),
      listInstalled: async () => ({ items: [{ pkg: 'dsh-m', version: '0.0.0-test' }], others: 0, complete: true }),
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal('installedVersion' in res.body, false)
    assert.equal('pendingRestart' in res.body, false)
  })

  it('self-check 盘读失败 → 字段缺席回退旧版行为，npm 分支不受牵连', async () => {
    const { dispatcher } = setup({
      listInstalled: async () => { throw new Error('disk boom') },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.latest, '9.9.9')
    assert.equal('installedVersion' in res.body, false)
    assert.equal('pendingRestart' in res.body, false)
  })

  it('self-check 盘读返回缺 items 的畸形形态 → 字段缺席，不炸 npm 分支', async () => {
    const { dispatcher } = setup({
      listInstalled: async () => ({ others: 0 }),
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.latest, '9.9.9')
    assert.equal('installedVersion' in res.body, false)
    assert.equal('pendingRestart' in res.body, false)
  })

  it('0.10.0 开机对账②：悬垂 intent 版本相符 → intentResolved.ok=true 且文件转 resolved；再查幂等零透出', async () => {
    await writeUpgradeIntent({ target: 'dsh-m', version: '0.0.0-test', fromVersion: '0.9.94', at: 1_000 })
    const { dispatcher } = setup({
      readUpgradeIntent: readUpgradeIntent,
      resolveUpgradeIntent: resolveUpgradeIntent,
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.intentResolved?.ok, true)
    assert.equal(res.body.intentResolved?.target, 'dsh-m')
    assert.equal(res.body.intentResolved?.installedVersion, '0.0.0-test')
    // 0.10.4：intentVersion / fromVersion 透出——client 据此补「对账确认」横幅（成功形态 from→to 数据源）
    assert.equal(res.body.intentResolved?.intentVersion, '0.0.0-test')
    assert.equal(res.body.intentResolved?.fromVersion, '0.9.94')
    const rec = await readUpgradeIntent()
    assert.equal(rec?.status, 'resolved')
    assert.equal(rec?.outcome, 'ok')
    // memoize：同 dispatcher（= 同进程）第二次 self-check 不再透出对账结果
    const res2 = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res2.status, 200)
    assert.equal(res2.body.intentResolved, undefined)
  })

  it('0.10.0 开机对账③：悬垂 intent 版本不符（0.9.94 vs 进程 0.0.0-test）→ intentResolved.ok=false 且 outcome=failed', async () => {
    await writeUpgradeIntent({ target: 'dsh-m', version: '0.9.94', at: 1_000 })
    const { dispatcher } = setup({
      readUpgradeIntent: readUpgradeIntent,
      resolveUpgradeIntent: resolveUpgradeIntent,
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.intentResolved?.ok, false)
    assert.equal(res.body.intentResolved?.target, 'dsh-m')
    assert.equal(res.body.intentResolved?.installedVersion, undefined)
    // 0.10.4：intentVersion 透出（未完成横幅的 to 数据源）
    assert.equal(res.body.intentResolved?.intentVersion, '0.9.94')
    const rec = await readUpgradeIntent()
    assert.equal(rec?.status, 'resolved')
    assert.equal(rec?.outcome, 'failed')
  })

  it('0.10.6 对账④：intent 目标低于实装（0.0.0-aaa < 0.0.0-test）→ ≥ 放宽命中 → ok=true（滞后记录收口）', async () => {
    await writeUpgradeIntent({ target: 'dsh-m', version: '0.0.0-aaa', at: 1_000 })
    const { dispatcher } = setup({
      readUpgradeIntent: readUpgradeIntent,
      resolveUpgradeIntent: resolveUpgradeIntent,
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-check' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.intentResolved?.ok, true)
    assert.equal(res.body.intentResolved?.installedVersion, '0.0.0-test')
    const rec = await readUpgradeIntent()
    assert.equal(rec?.status, 'resolved')
    assert.equal(rec?.outcome, 'ok')
  })

  it('未预期异常 → 500 且不泄露堆栈', async () => {
    const { dispatcher } = setup({
      listMarket: async () => {
        throw new Error('boom: secret at /home/x/token')
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.ok, false)
    assert.ok(!res.raw.includes('at ') || !res.raw.includes('stack'))
  })

  it('未预期异常 → 500 兜底 errorCode INTERNAL_ERROR（#104 Batch 2：error 原文保留、failureClass target 不变）', async () => {
    const { dispatcher } = setup({
      listMarket: async () => {
        throw new Error('boom: undisclosed payload refused')
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.errorCode, 'INTERNAL_ERROR', '#104 Batch 2：默认 500 臂泛码兜底')
    assert.equal(res.body.error, 'boom: undisclosed payload refused', '未知异常仍回退原文（errorCode 纯超集键）')
    assert.equal(res.body.failureClass, 'target', '兜底臂 failureClass 语义不变')
  })

  it('非 Error 抛出值 → 500 兜底同样派生 INTERNAL_ERROR（String(err) 原文形态不变）', async () => {
    const { dispatcher } = setup({
      listMarket: async () => {
        throw 'bare string failure'
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.error, 'bare string failure')
    assert.equal(res.body.errorCode, 'INTERNAL_ERROR')
  })
})

// ---------- Task 7：self-upgrade 走事务 + 互斥锁收编 ----------

const _committedUpgrade = {
  kind: 'install-npm',
  status: 'committed',
  ok: true,
  healActions: [],
  output: 'upgraded',
  snapshotRestoreVerified: false,
  profileConverged: true,
  needsRestart: true,
  pkg: 'dsh-m',
  spec: 'dsh-m@9.9.9',
  version: '9.9.9',
  buildApprovals: [], fallbackAllBuilds: false,
}

describe('host-api：self-upgrade 事务委派（Task 7）', () => {
  it('锁收编：dispatcher 不再接受 onMutation，install 直接委派 market', async () => {
    const { dispatcher } = setup() // T5：缺省 ladder 脚本回放 install 形态
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-1' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.pkg, 'pkg-i', 'T5 缺省 ladder 脚本回放形态')
    assert.equal(res.body.ok, true)
  })

  it('M2 收编：selfUpgrade 抛错 → 500 透传（integrity 检查在 market.selfUpgrade 内，⑦ 已测）', async () => {
    const { dispatcher } = setup({}, {}, null, { ladderScripts: { 'self-upgrade': async () => { throw new Error('npm metadata 缺少 dist integrity：dsh-m@9.9.9，拒绝升级') } } })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(res.status, 500)
    assert.match(res.body.error, /缺少 dist integrity/)
  })

  it('M2 收编：self-upgrade 委派 market.selfUpgrade（pkg/signal 透传）', async () => {
    const calls = []
    const { dispatcher } = setup({}, {}, null, { ladderScripts: { 'self-upgrade': async (req) => { calls.push({ pkgName: req.pkg, currentVersion: req.currentVersion, signal: req?.signal }); return { pkg: req.pkg, version: '9.9.9', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true } } } })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.version, '9.9.9')
    assert.deepEqual(res.body.buildApprovals, [])
    assert.equal(res.body.fallbackAllBuilds, false)
    assert.equal(res.body.needsRestart, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].pkgName, 'dsh-m')
    assert.ok(calls[0].signal instanceof AbortSignal, 'signal 贯通到 selfUpgrade')
  })

  it('rolled-back → 500 且 message 含「已回滚到安装前状态」（兼容契约端到端）', async () => {
    const rolled = {
      kind: 'install-npm',
      status: 'rolled-back',
      ok: false,
      failure: { code: 'ADD_FAILED', note: '命令失败 (exit 1): boom' },
      healActions: [],
      output: '',
      snapshotRestoreVerified: true,
      profileConverged: true,
    }
    const { dispatcher } = setup({}, {}, null, {
      ladderScripts: { 'self-upgrade': async () => {
        const err = new Error('安装失败，已回滚到安装前状态（三文件已按快照逐字节还原并重读复验）：boom')
        err.result = rolled
        throw err
      } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.ok, false)
    assert.match(res.body.error, /已回滚到安装前状态/)
  })
})

// ---------- Task 10：结构化结果 detail 白名单投影 ----------

describe('host-api：TransactionError → detail 白名单投影（Task 10）', () => {
  it('rolled-back（LOCK_INTEGRITY_MISMATCH）→ 500 + detail.failure.code + 无 raw output + legacy 文案', async () => {
    const rolled = {
      kind: 'install-npm',
      status: 'rolled-back',
      ok: false,
      failure: { code: 'LOCK_INTEGRITY_MISMATCH', note: 'integrity 不一致：pkg-a@1.2.3 期望 X，lockfile 实际 Y' },
      healActions: [{ code: 'ROLLBACK_BYTES_RESTORED', note: '三文件已按快照逐字节还原并重读复验' }],
      output: 'raw pnpm output that must not leak',
      snapshotRestoreVerified: true,
      profileConverged: true,
    }
    const { dispatcher } = setup({}, {}, null, { ladderScripts: { install: async () => { throw new TransactionError(rolled) } } })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-1' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.detail.status, 'rolled-back')
    assert.equal(res.body.detail.kind, 'install-npm')
    assert.equal(res.body.detail.failure.code, 'LOCK_INTEGRITY_MISMATCH')
    assert.equal(res.body.detail.snapshotRestoreVerified, true)
    assert.equal(res.body.detail.profileConverged, true)
    assert.equal(Array.isArray(res.body.detail.healActions), true)
    assert.equal(res.body.detail.output, undefined, 'detail 不含 raw output')
    assert.equal('output' in res.body.detail, false)
    assert.match(res.body.error, /已回滚到安装前状态/)
    assert.ok(!res.raw.includes('raw pnpm output'), '原始 runner 输出不外泄')
    assert.equal(res.body.errorCode, 'TX_LOCK_INTEGRITY_MISMATCH', '#104 Batch 2：failure.code 在场派生 TX_<code>（LOCK_INTEGRITY_MISMATCH 属词典高频族）；复验通过非 manual-repair 不走专用码')
  })

  it('manual-repair 且还原复验未过 → errorCode TX_RESTORE_VERIFY_MISMATCH（#104 Batch 1a 专用码优先；其余 failure.code 派生 TX_<code>）', async () => {
    const manual = {
      kind: 'install-npm',
      status: 'manual-repair',
      ok: false,
      failure: { code: 'ROLLBACK_FAILED', note: '还原后重读比对不一致' },
      healActions: [],
      output: '',
      snapshotRestoreVerified: false,
      profileConverged: false,
    }
    const { dispatcher } = setup({}, {}, null, { ladderScripts: { install: async () => { throw new TransactionError(manual) } } })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-1' } })
    assert.equal(res.status, 500)
    assert.equal(res.body.errorCode, 'TX_RESTORE_VERIFY_MISMATCH')
    assert.equal(res.body.detail.status, 'manual-repair')
    // 对照组：manual-repair 但复验通过（true）→ 仍 TX_FAILED
    const manualOk = { ...manual, snapshotRestoreVerified: true }
    const { dispatcher: d2 } = setup({}, {}, null, { ladderScripts: { install: async () => { throw new TransactionError(manualOk) } } })
    const res2 = await callApi(d2, { headers: JSON_HEADERS, body: { method: 'install', id: 'plug-1' } })
    assert.equal(res2.body.errorCode, 'TX_ROLLBACK_FAILED', '#104 Batch 2：manual-repair + 复验通过 → failure.code 派生 TX_ROLLBACK_FAILED（词典外码，客户端走泛键回退）')
  })
})

describe('host-api：ping.dshVersion（市场头部 chip 数据源）', () => {
  it('注入 resolver → ping 携带 dshVersion', async () => {
    const { dispatcher } = setup({ resolveDshVersion: async () => '0.1.5-rc.2' })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.dshVersion, '0.1.5-rc.2')
    assert.equal(res.body.plugin, 'dsh-m')
    assert.equal(typeof res.body.boot, 'string')
  })

  it('resolver 返回 null → dshVersion 字段整个缺席（undefined 不序列化）', async () => {
    const { dispatcher } = setup({ resolveDshVersion: async () => null })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'ping' } })
    assert.equal(res.status, 200)
    assert.equal('dshVersion' in res.body, false)
  })
})

describe('host-api：0.4.0 set-enabled / forceIncompatible（Task 14）', () => {
  const TOGGLE_LIVE = { pkg: 'demo-pkg', enabled: false, applied: 'live', via: 'delegate', warnings: [] }
  const TOGGLE_RESTART = { pkg: 'demo-pkg', enabled: false, applied: 'restart-required', via: 'fallback', warnings: [] }

  function setupToggle({ toggleImpl, installImpl } = {}) {
    const controller = createRegistryController({}, { scope: SCOPE })
    const seen = { toggle: [], install: null }
    const profileShape = { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }
    // ADR-0043 T5：写路径经真 intake + recordingLadder；manager 端口 null 占位（getService
    // 恒 undefined = 委派降级路径的 hermetic 形态，生产由 host.ts 注入 ctx.get('pluginManager')）
    const intake = createIntake(
      { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({
        'set-enabled': async (req) => { seen.toggle.push({ pkg: req.pkg, enabled: req.enabled, hasService: false }); return toggleImpl(req.pkg, req.enabled) },
        install: async (req) => { seen.install = { id: req.id, opts: req }; return installImpl ? installImpl(req.id, req.cfg, req) : { id: req.id, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } },
        upgrade: async () => { throw new Error('不应触达') },
        uninstall: async () => { throw new Error('不应触达') },
        'self-upgrade': async () => { throw new Error('不应触达') },
      }).ladder, execGate: async () => ({ route: 'spawn' }) },
      { profile: profileShape, namespace: 'host', channel: 'panel', policy: 'host' },
    )
    const dispatcher = createApiDispatcher({
      controller,
      pkg: { name: 'dsh-m', version: '0.0.0-test' },
      // 0.9.0：pass-through 信任检查 + web profile（能力表委派语义在 host-api-profile.test.mjs）
      profile: profileShape,
      intake,
      deps: {
        rejectRequest: () => undefined,
        resolveDshVersion: async () => '0.0.0-dsh-test',
      },
    })
    return { dispatcher, seen }
  }

  it('set-enabled：live 生效透传 ToggleResult', async () => {
    const { dispatcher, seen } = setupToggle({ toggleImpl: async () => TOGGLE_LIVE })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'demo-pkg', enabled: false } })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.deepEqual(res.body, { ok: true, ...TOGGLE_LIVE })
    assert.deepEqual(seen.toggle, [{ pkg: 'demo-pkg', enabled: false, hasService: false }], 'T5：null manager 端口 → getService 缺席（降级路径 hermetic 形态）')
  })

  it('set-enabled：restart-required 透传（fallback 降级形态）', async () => {
    const { dispatcher } = setupToggle({ toggleImpl: async () => TOGGLE_RESTART })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'demo-pkg', enabled: false } })
    assert.equal(res.status, 200)
    assert.equal(res.body.applied, 'restart-required')
    assert.equal(res.body.via, 'fallback')
  })

  it('set-enabled：protected → 403 + code；not-installed → 404', async () => {
    const { ToggleError } = await import('../lib/core/toggle.js')
    const { dispatcher } = setupToggle({
      toggleImpl: async () => { throw new ToggleError('protected', '受保护插件不可开关: dsh-m') },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'dsh-m', enabled: false } })
    assert.equal(res.status, 403)
    assert.equal(res.body.code, 'protected')
    assert.equal(res.body.errorCode, 'TOGGLE_PROTECTED', '#104 Batch 1a：四 kebab 码逐字保留 + errorCode 派生')

    const { dispatcher: d2 } = setupToggle({
      toggleImpl: async () => { throw new ToggleError('not-installed', 'web profile 未安装该插件: ghost') },
    })
    const res2 = await callApi(d2, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'ghost', enabled: true } })
    assert.equal(res2.status, 404)
    assert.equal(res2.body.code, 'not-installed')
    assert.equal(res2.body.errorCode, 'TOGGLE_NOT_INSTALLED', '#104 Batch 1a：errorCode 派生')
  })

  it('set-enabled：unaddressable/unknown-plugin → 409 + code + errorCode 派生（#104 Batch 1a 表驱动）', async () => {
    const { ToggleError } = await import('../lib/core/toggle.js')
    for (const [kebab, screaming] of [
      ['unaddressable', 'TOGGLE_UNADDRESSABLE'],
      ['unknown-plugin', 'TOGGLE_UNKNOWN_PLUGIN'],
    ]) {
      const { dispatcher } = setupToggle({
        toggleImpl: async () => { throw new ToggleError(kebab, `（测试注入）${kebab}`) },
      })
      const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'p', enabled: true } })
      assert.equal(res.status, 409)
      assert.equal(res.body.code, kebab)
      assert.equal(res.body.errorCode, screaming, `kebab=${kebab}`)
    }
  })

  it('set-enabled：缺参/类型错 → 400', async () => {
    const { dispatcher } = setupToggle({ toggleImpl: async () => TOGGLE_LIVE })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'x' } })
    assert.equal(res.status, 400)
    const res2 = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'set-enabled', pkg: 'x', enabled: 'yes' } })
    assert.equal(res2.status, 400)
  })

  it('install：forceIncompatible 透传到受理请求（T5 ladder 脚本缝）', async () => {
    const seenInstall = {}
    const { dispatcher } = setupToggle({
      toggleImpl: async () => TOGGLE_LIVE,
      installImpl: async (id, cfg, opts) => {
        Object.assign(seenInstall, opts)
        return {
          id, pkg: 'pkg-1', spec: 'pkg-1@1.0.0', version: '1.0.0',
          buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: 'ok',
        }
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'p', forceIncompatible: true } })
    assert.equal(res.status, 200)
    assert.equal(seenInstall.forceIncompatible, true)
  })

  it('install：IncompatibleError → 409 + 结构化 issue（GUI 弹确认用）', async () => {
    const { IncompatibleError } = await import('../lib/core/compat-check.js')
    const issue = { pkg: 'pkg-1', version: '1.0.0', runtimeVersion: '0.1.7-rc.2', peers: { '@deepseek-ai/dsh': '<=0.1.6' } }
    const { dispatcher } = setupToggle({
      toggleImpl: async () => TOGGLE_LIVE,
      installImpl: async () => { throw new IncompatibleError(issue) },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'p' } })
    assert.equal(res.status, 409)
    assert.deepEqual(res.body.issue, issue)
    assert.equal(res.body.errorCode, 'INSTALL_INCOMPATIBLE', '#104 Batch 1a：兼容拦截臂 errorCode 派生（issue 结构化字段不感知）')
  })
})

// ---------- 装后守卫 InstallGuardError 投影（0.9.93 toWire 收敛；原寄居 set-enabled describe，评审 A1 独立） ----------

describe('host-api：install 装后守卫拦截 → 409 + toWire 投影', () => {
  it('InstallGuardError → 409 + toWire 六字段投影 + repairBasis 键缺席（0.9.93 收敛钉例）', async () => {
    const { InstallGuardError } = await import('../lib/core/market-mutation.js')
    const { dispatcher } = setup({}, {}, null, {
      ladderScripts: {
        install: async () => {
          throw new InstallGuardError({
            kind: 'manual_required',
            message: '守卫拦截（测试注入）',
            violations: [],
            needsRestart: true,
            restartSafe: false,
            compensation: { status: 'manual-repair', note: 'n' },
          })
        },
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'p' } })
    assert.equal(res.status, 409)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.error, '守卫拦截（测试注入）')
    assert.equal(res.body.kind, 'manual_required')
    assert.deepEqual(res.body.violations, [])
    assert.deepEqual(res.body.compensation, { status: 'manual-repair', note: 'n' })
    assert.equal(res.body.needsRestart, true)
    assert.equal(res.body.restartSafe, false, 'GUI 一键重启只读 restartSafe（M2 Task 3 决策）')
    assert.equal('repairBasis' in res.body, false, 'repairBasis undefined 时键不存在（键缺席语义）')
    assert.equal(res.body.errorCode, 'INSTALL_GUARD_BLOCKED', '#104 Batch 1a：守卫臂 errorCode 派生（toWire 六字段不感知）')
  })
})

// ---------- M1 Task 6：market 请求解析 / registry 社区 summary / registry-config 两键 ----------

function readySummary(overrides = {}) {
  return {
    enabled: true, status: 'ready', version: '2026.928.1', checkedAt: '2026-09-28T00:00:00.000Z',
    fetchedAt: '2026-09-28T00:00:00.000Z', route: 'jsdelivr', acceptedCount: 4189, upstreamCount: 4377,
    displaced: 3, skippedDirty: 0, skippedSubpathNoNpm: 188, errors: [], warnings: [],
    ...overrides,
  }
}

describe('M1 Task 6：host-api 社区契约', () => {
  it('④ market 请求：精选分类与社区 slug 透传、非法 slug → 400、primaryOnly 已由 source 取代（0.7.0 Task 7）', async () => {
    const { dispatcher, calls } = setup()
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', category: 'my-slug' } })
    assert.equal(calls.listMarket[0].category, 'my-slug', '社区开放 slug 透传')
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', category: 'essentials' } })
    assert.equal(calls.listMarket[1].category, 'essentials', '策展分类照旧')
    const bad = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', category: 'UI!!' } })
    assert.equal(bad.status, 400)
    assert.ok(bad.body.error.includes('非法分类'))
    const long = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', category: 'a'.repeat(33) } })
    assert.equal(long.status, 400, '超 32 字符 slug 拒绝')
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', source: 'primary' } })
    assert.equal(calls.listMarket.at(-1).source, 'primary')
    assert.equal(calls.listMarket.at(-1).primaryOnly, undefined, 'primaryOnly 字段已删除，不再下传 core')
    const legacy = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market', primaryOnly: true } })
    assert.equal(legacy.status, 400, 'primaryOnly 显式 400（审计 #8：显式拒绝而非静默忽略）')
    assert.ok(legacy.body.error.includes('primaryOnly'))
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(calls.listMarket.at(-1).source, 'all', '缺省 all')
  })

  it('⑤ registry-config 响应携带社区两键（回显数据源）', async () => {
    const { dispatcher } = setup({}, { communityCatalog: false, communityCatalogPin: '2026.928.1' })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry-config' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.communityCatalog, false)
    assert.equal(res.body.communityCatalogPin, '2026.928.1')
  })

  it('⑥ market 与 registry 响应均含 community；categoryLabels 透传冒烟（0.7.0 Task 4）', async () => {
    const { dispatcher } = setup()
    const market = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'market' } })
    assert.equal(market.status, 200)
    assert.equal(market.body.community.status, 'ready')
    assert.equal(market.body.community.categoryLabels?.theme, '主题与外观')
    assert.equal(market.body.community.categoryLabelsEn?.theme, 'Themes & Appearance')
    assert.equal(market.body.community.acceptedCount, 2)

    const primaryLens = []
    const { dispatcher: d2 } = setup({
      // 0.9.87 FP3：getCommunitySummary 收整个 LoadedRegistry（mergedOutcome 身份键需要
      // configuredAddress/fetchedAt）——同代断言改为 registry.registry.plugins 对齐
      getCommunitySummary: async (registry) => {
        primaryLens.push(registry.registry.plugins.length)
        return readySummary()
      },
    })
    const reg = await callApi(d2, { headers: JSON_HEADERS, body: { method: 'registry' } })
    assert.equal(reg.status, 200)
    assert.equal(reg.body.community.status, 'ready')
    assert.equal(reg.body.community.acceptedCount, 4189)
    assert.equal(reg.body.community.skippedSubpathNoNpm, 188)
    assert.ok(primaryLens[0] >= 0 && primaryLens[0] === reg.body.plugins.length, 'registry.registry.plugins 与本次 snapshot 同代')
  })

  it('⑥b registry 数据源 cache-first：两次调用 registry 为同一 snapshot 引用（不重拉主清单）', async () => {
    const refs = []
    const { dispatcher } = setup({
      getCommunitySummary: async (registry) => {
        refs.push(registry)
        return readySummary()
      },
    })
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry' } })
    await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry' } })
    assert.equal(refs.length, 2)
    assert.ok(refs[0] === refs[1], '两次 registry 快照未变 → 同一 LoadedRegistry 引用（单一来源约束）')
  })

  it('⑥c registry 的 force 不连坐社区 summary（0.9.11：强制刷新语义只属精选链）', async () => {
    const optsSeen = []
    const { dispatcher } = setup({
      getCommunitySummary: async (_primary, _cfg, opts) => {
        optsSeen.push(opts)
        return readySummary()
      },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'registry', force: true } })
    assert.equal(res.status, 200)
    assert.equal(optsSeen.length, 1)
    assert.equal(optsSeen[0]?.force, false, 'force 不得连坐社区 summary（弱网 3s 超时占位把社区卡打成不可用的教训）')
  })
})

describe('host-api published-at（ADR-0031：详情弹窗单条取数缝点，B5）', () => {
  let pubatCacheRoot
  beforeEach(() => {
    pubatCacheRoot = mkdtempSync(join(tmpdir(), 'dshm-pubat-api-'))
    process.env.DSHM_CACHE_DIR = pubatCacheRoot
    process.env.DSHM_NPM_REGISTRY = 'https://registry.npmjs.org' // decideNpmRoute 第 1 优先级直采（R3 键确定性）
    resetNpmRouteForTests()
  })
  afterEach(() => {
    delete process.env.DSHM_CACHE_DIR
    delete process.env.DSHM_NPM_REGISTRY
    resetNpmRouteForTests()
    if (pubatCacheRoot) rmSync(pubatCacheRoot, { recursive: true, force: true })
  })

  it('① store 预置命中：返回缓存值（零网络直读）', async () => {
    mkdirSync(join(pubatCacheRoot, 'published-at'), { recursive: true })
    writeFileSync(
      join(pubatCacheRoot, 'published-at', 'store.json'),
      JSON.stringify({
        version: 1,
        entries: { 'pkg-a\nhttps://registry.npmjs.org': { modified: '2026-11-01T00:00:00.000Z', at: Date.now() } },
      }),
    )
    clearPublishedAtCacheForTest()
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'published-at', npm: 'pkg-a' } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, publishedAt: '2026-11-01T00:00:00.000Z' })
  })

  it('② npm 空 → 400', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'published-at', npm: '' } })
    assert.equal(res.status, 400)
  })
})

describe('host-api last-restart（issue #51 / ADR-0032：终态读缝点 + 惰性折叠）', () => {
  let dir
  let prevLast
  let prevJournal

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dshm-last-restart-api-'))
    prevLast = process.env.DSHM_LAST_RESTART_FILE
    prevJournal = process.env.DSHM_EXTERNAL_JOURNAL_FILE
    // R1-1：双 env 隔离——②/④ 走真钩子写 journal，不隔离将污染测试机真实数据且断言非确定
    process.env.DSHM_LAST_RESTART_FILE = join(dir, 'last-restart.json')
    process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(dir, 'external-operations.json')
  })
  afterEach(() => {
    if (prevLast === undefined) delete process.env.DSHM_LAST_RESTART_FILE
    else process.env.DSHM_LAST_RESTART_FILE = prevLast
    if (prevJournal === undefined) delete process.env.DSHM_EXTERNAL_JOURNAL_FILE
    else process.env.DSHM_EXTERNAL_JOURNAL_FILE = prevJournal
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  async function presetState(state) {
    const { writeLastRestart } = await import('../lib/core/restart-state.js')
    await writeLastRestart(state)
  }

  async function journalCount() {
    const { readFileSync } = await import('node:fs')
    try {
      const parsed = JSON.parse(readFileSync(process.env.DSHM_EXTERNAL_JOURNAL_FILE, 'utf8'))
      return Array.isArray(parsed) ? parsed.length : 0
    } catch {
      return 0
    }
  }

  it('① 状态文件缺失 → { available: false }（不折叠、不抛）', async () => {
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, available: false })
  })

  it('② external 状态 → available:true + state 透传 + journal 收 restart 记录', async () => {
    await presetState({ ok: true, via: 'helper', port: 3080, requestChannel: 'host-tool', at: Date.now(), elapsedMs: 46300 })
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.available, true)
    assert.equal(res.body.state.ok, true)
    assert.equal(res.body.state.assumed, undefined)
    assert.equal(await journalCount(), 1, '折叠恰补一条 journal 记录')
    const journal = JSON.parse((await import('node:fs')).readFileSync(process.env.DSHM_EXTERNAL_JOURNAL_FILE, 'utf8'))
    assert.equal(journal[0].kind, 'restart')
    assert.equal(journal[0].channel, 'host-tool')
    assert.equal(journal[0].result, 'ok')
  })

  it('③ panel 状态 → available:true + journal 零新增（不变量在折叠层显式可测）', async () => {
    await presetState({ ok: true, via: 'helper', port: 3080, requestChannel: 'panel', at: Date.now(), elapsedMs: 46300 })
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.available, true)
    assert.equal(await journalCount(), 0)
  })

  it('④ 二次调用 → already-folded 幂等（journal 记录数仍为 1）', async () => {
    await presetState({ ok: false, via: 'helper', port: 3080, requestChannel: 'host-tool', at: Date.now(), elapsedMs: 5210, reason: 'port 3081 still held' })
    const { dispatcher } = setup()
    const r1 = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(r1.body.available, true)
    assert.equal(await journalCount(), 1)
    const r2 = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(r2.body.available, true)
    assert.equal(r2.body.state.foldedAt !== undefined, true, 'foldedAt 已回写')
    assert.equal(await journalCount(), 1, '幂等：journal 记录数不变')
    assert.equal(r2.body.state.reason, 'port 3081 still held', '失败态 reason 透传')
  })

  it('⑤ since 相关性过滤：at 早于 since → {available:false, stale:true}（旧账不冒充本次结果，ADR-0032 增补）', async () => {
    await presetState({ ok: false, via: 'helper', port: null, requestChannel: 'cli', at: Date.now() - 86_400_000, elapsedMs: 1007, reason: 'replacement exited early' })
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart', since: Date.now() } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, available: false, stale: true })
  })

  it('⑥ since 之后的记录照常透传；无 since（旧客户端）保持现状', async () => {
    const now = Date.now()
    await presetState({ ok: true, via: 'app-exit', port: 3080, requestChannel: 'panel', at: now, elapsedMs: 0, assumed: true })
    const { dispatcher } = setup()
    const fresh = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart', since: now - 1000 } })
    assert.equal(fresh.body.available, true)
    assert.equal(fresh.body.state.via, 'app-exit')
    const legacy = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart' } })
    assert.equal(legacy.body.available, true, '无 since → 现状行为（不判 stale）')
  })

  it('⑦ 畸形记录（缺 at）+ since → stale（无法证明新鲜即隐藏）', async () => {
    await presetState({ ok: true, via: 'helper', port: 3080, requestChannel: 'cli', elapsedMs: 10 })
    const { dispatcher } = setup()
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'last-restart', since: Date.now() } })
    assert.deepEqual(res.body, { ok: true, available: false, stale: true })
  })
})

describe('ADR-0034：panel web 执行能力门（install/uninstall/upgrade/self-upgrade 四站点，issue #65）', () => {
  const delegateStub = async () => ({ route: 'delegate', manager: { installBundle: async () => ({}) } })
  const refuseStub = (label) => async () => ({ route: 'refuse', error: new DesktopOpsError('no-exec-capability', `环境不可执行子进程（测试注入·${label}）`) })

  it('install delegate → desktopInstall 接管，installFromRegistry 未被调', async () => {
    let web = 0
    const { dispatcher } = setup({}, {}, null, {
      execGate: delegateStub,
      ladderScripts: { install: async (req) => { if (req.scope.profile.kind === 'web') { web += 1; throw new Error('web 臂不应被调') } return { ok: true, pkg: 'p', via: 'delegate-marker' } } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'delegate-marker')
    assert.equal(web, 0)
  })

  it('install refuse → 409 信封：code no-exec-capability + failureClass systemic（既有映射臂）', async () => {
    let web = 0
    const { dispatcher } = setup({}, {}, null, {
      execGate: refuseStub('install'),
      ladderScripts: { install: async () => { web += 1; throw new Error('web 臂不应被调') } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a' } })
    assert.equal(res.status, 409)
    assert.equal(res.body.ok, false)
    assert.equal(res.body.code, 'no-exec-capability')
    assert.equal(res.body.failureClass, 'systemic')
    assert.match(res.body.error, /环境不可执行子进程（测试注入·install）/)
    assert.equal(web, 0, '事务未动')
  })

  it('uninstall delegate → desktopUninstall 接管', async () => {
    let web = 0
    const { dispatcher } = setup({}, {}, null, {
      execGate: delegateStub,
      ladderScripts: { uninstall: async (req) => { if (req.scope.profile.kind === 'web') { web += 1; throw new Error('web 臂不应被调') } return { pkg: 'pkg-u', via: 'delegate-marker' } } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'uninstall', pkg: 'pkg-u' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'delegate-marker')
    assert.equal(web, 0)
  })

  it('upgrade delegate → desktopUpgrade 接管', async () => {
    let web = 0
    const { dispatcher } = setup({}, {}, null, {
      execGate: delegateStub,
      desktopLadderScripts: { upgrade: async () => ({ pkg: 'pkg-g', via: 'delegate-marker' }) },
      ladderScripts: { upgrade: async () => { web += 1; throw new Error('web 臂不应被调') } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'pkg-g' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.via, 'delegate-marker')
    assert.equal(web, 0)
  })

  it('self-upgrade delegate → desktopSelfUpgradeViaTarball 接管，payload 形态同 desktop 臂', async () => {
    let web = 0
    const { dispatcher } = setup({}, {}, null, {
      execGate: delegateStub,
      ladderScripts: { 'self-upgrade': async (req) => { if (req.scope.profile.kind === 'web') { web += 1; throw new Error('web 臂不应被调') } return { pkg: 'dsh-m', version: '9.9.9', needsRestart: true } } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade' } })
    assert.equal(res.status, 200)
    assert.equal(res.body.version, '9.9.9')
    assert.equal(res.body.needsRestart, true)
    assert.equal(web, 0)
  })

  it('spawn 路由 → web 臂照常；execGate 收到 op 实参（T5）', async () => {
    const ops = []
    const { dispatcher } = setup({}, {}, null, {
      execGate: async (deps) => { ops.push(deps.op); return { route: 'spawn' } },
    })
    const res = await callApi(dispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a' } })
    assert.equal(res.status, 200)
    assert.deepEqual(ops, ['install'])
  })
})

// ---------- approvedBuilds 透传（安全修订 sfind-5dbc…）：needsBuildApproval 未遂后的重试通道 ----------

const APPROVAL_OK_RESULT = { ok: true, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' }

describe('approvedBuilds 五点透传（安全修订 sfind-5dbc…）', () => {
  it('install web/desktop 两臂：body.approvedBuilds 原样进请求；缺席不出现显式键（零漂移；T5 ladder 脚本缝）', async () => {
    const seenWeb = []
    const webDispatcher = createApiDispatcher({
      controller: createRegistryController({}, { scope: SCOPE }),
      pkg: { name: 'dsh-m', version: '0.0.0-test' },
      profile: { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' },
      intake: createIntake(
        { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({ install: async (req) => { seenWeb.push(req); return { ...APPROVAL_OK_RESULT } } }).ladder, execGate: async () => ({ route: 'spawn' }) },
        { profile: { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }, namespace: 'host', channel: 'panel', policy: 'host' },
      ),
      deps: { rejectRequest: () => undefined },
    })
    await callApi(webDispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a', approvedBuilds: ['node-pty'] } })
    assert.deepEqual(seenWeb[0].approvedBuilds, ['node-pty'])
    await callApi(webDispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a' } })
    assert.ok(!('approvedBuilds' in seenWeb[1]), '不传不得出现显式键')

    const seenDesktop = []
    const desktopDispatcher = createApiDispatcher({
      controller: createRegistryController({}, { scope: SCOPE }),
      pkg: { name: 'dsh-m', version: '0.0.0-test' },
      profile: { name: 'desktop', kind: 'desktop', dir: '/tmp/profile', source: 'fallback' },
      intake: createIntake(
        { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({ install: async (req) => { seenDesktop.push(req); return { ...APPROVAL_OK_RESULT, via: 'desktop-manager' } } }).ladder, execGate: async () => ({ route: 'spawn' }) },
        { profile: { name: 'desktop', kind: 'desktop', dir: '/tmp/profile', source: 'fallback' }, namespace: 'host', channel: 'panel', policy: 'host' },
      ),
      deps: { rejectRequest: () => undefined },
    })
    await callApi(desktopDispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a', approvedBuilds: ['node-pty'] } })
    assert.deepEqual(seenDesktop[0].approvedBuilds, ['node-pty'])
    await callApi(desktopDispatcher, { headers: JSON_HEADERS, body: { method: 'install', id: 'pkg-a' } })
    assert.ok(!('approvedBuilds' in seenDesktop[1]), '不传不得出现显式键')
  })

  it('upgrade web/desktop 两臂与 self-upgrade web 臂：同一透传语义（T5 ladder 脚本缝）', async () => {
    const seenUpgradeWeb = []
    const webDispatcher = createApiDispatcher({
      controller: createRegistryController({}, { scope: SCOPE }),
      pkg: { name: 'dsh-m', version: '0.0.0-test' },
      profile: { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' },
      intake: createIntake(
        { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({
          upgrade: async (req) => { seenUpgradeWeb.push(req); return { ...APPROVAL_OK_RESULT, fromVersion: '0.9.9' } },
          'self-upgrade': async (req) => { seenUpgradeWeb.push({ selfUpgrade: req }); return { ...APPROVAL_OK_RESULT } },
        }).ladder, execGate: async () => ({ route: 'spawn' }) },
        { profile: { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }, namespace: 'host', channel: 'panel', policy: 'host' },
      ),
      deps: { rejectRequest: () => undefined },
    })
    await callApi(webDispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'p', approvedBuilds: ['node-pty'] } })
    await callApi(webDispatcher, { headers: JSON_HEADERS, body: { method: 'self-upgrade', pkg: { name: 'dsh-m', version: '0.9.9' }, approvedBuilds: ['node-pty'] } })
    assert.deepEqual(seenUpgradeWeb[0].approvedBuilds, ['node-pty'])
    assert.deepEqual(seenUpgradeWeb[1].selfUpgrade.approvedBuilds, ['node-pty'])

    const seenDesktop = []
    const desktopDispatcher = createApiDispatcher({
      controller: createRegistryController({}, { scope: SCOPE }),
      pkg: { name: 'dsh-m', version: '0.0.0-test' },
      profile: { name: 'desktop', kind: 'desktop', dir: '/tmp/profile', source: 'fallback' },
      intake: createIntake(
        { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({ upgrade: async (req) => { seenDesktop.push(req); return { ...APPROVAL_OK_RESULT, via: 'desktop-manager' } } }).ladder },
        { profile: { name: 'desktop', kind: 'desktop', dir: '/tmp/profile', source: 'fallback' }, namespace: 'host', channel: 'panel', policy: 'host' },
      ),
      deps: { rejectRequest: () => undefined },
    })
    await callApi(desktopDispatcher, { headers: JSON_HEADERS, body: { method: 'upgrade', pkg: 'p', approvedBuilds: ['node-pty'] } })
    assert.deepEqual(seenDesktop[0].approvedBuilds, ['node-pty'])
  })
})

describe('createDelegatedTrustCheck：惰性委派工厂（缺席/抛错 → TrustDelegationUnavailableError，在位透传）', () => {
  // 自带夹具：假 ctx 构造（不引兄弟 describe 闭包）。镜像生产调用点：host.ts 只传 apply ctx（get/logger 可选面）。
  const fakeCtx = (connection, logCalls) => ({
    get: (name) => (name === 'connection' ? connection : undefined),
    logger: { warn: (...a) => { if (logCalls) logCalls.push(a) } },
  })

  it('服务缺席 → 抛 TrustDelegationUnavailableError，warn 恰 1', () => {
    const logCalls = []
    const check = createDelegatedTrustCheck(fakeCtx(undefined, logCalls))
    assert.throws(() => check({ headers: { host: '127.0.0.1:3080' } }), TrustDelegationUnavailableError)
    assert.equal(logCalls.length, 1, 'warnOnce：缺席路径恰告警一次')
    assert.match(String(logCalls[0][0]), /requestRejection/)
  })

  it('服务在位但检查抛错 → 抛 TrustDelegationUnavailableError，warn 主消息+err 附件共 2 条（镜像生产 warnOnce 形态）', () => {
    const logCalls = []
    const check = createDelegatedTrustCheck(fakeCtx({ requestRejection: () => { throw new TypeError('host boom') } }, logCalls))
    assert.throws(() => check({ headers: { host: '127.0.0.1:3080' } }), TrustDelegationUnavailableError)
    assert.equal(logCalls.length, 2, '生产 warnOnce 形态：主消息 1 条 + err 附件 1 条')
    assert.match(String(logCalls[0][0]), /requestRejection/)
  })

  it('服务在位 → 逐态透传（403/401/undefined），零告警', () => {
    for (const verdict of [403, 401, undefined]) {
      const logCalls = []
      const check = createDelegatedTrustCheck(fakeCtx({ requestRejection: () => verdict }, logCalls))
      assert.equal(check({ headers: { host: '127.0.0.1:3080' } }), verdict)
      assert.equal(logCalls.length, 0, '透传路径零告警')
    }
  })

  it('warnOnce 跨请求只告警一次（缺席 ctx 连调 3 次）', () => {
    const logCalls = []
    const check = createDelegatedTrustCheck(fakeCtx(undefined, logCalls))
    for (let i = 0; i < 3; i++) assert.throws(() => check({ headers: {} }), TrustDelegationUnavailableError)
    assert.equal(logCalls.length, 1, '重复请求不得刷日志')
  })

  it('惰性逐请求解析：服务后挂——第 1 次缺席抛错，第 2 次起透传（评审 R-1，防首请求后缓存变体）', () => {
    const logCalls = []
    let connection // 闭包可变：模拟 connection 服务晚于工厂构造/首次请求挂载
    const check = createDelegatedTrustCheck({
      get: (name) => (name === 'connection' ? connection : undefined),
      logger: { warn: (...a) => logCalls.push(a) },
    })
    assert.throws(() => check({ headers: {} }), TrustDelegationUnavailableError)
    connection = { requestRejection: () => undefined } // 服务挂载
    assert.equal(check({ headers: { host: '127.0.0.1:3080' } }), undefined, '挂载后逐请求重解析应透传成功')
    assert.equal(logCalls.length, 1, '迁移后 warn 总数仍 1（warnOnce 闭包存活）')
  })

  it('0.12.28 准入分支：宿主无 requestRejection + 框架 peer 在位 → 放行（不抛、零告警）', () => {
    const logCalls = []
    const check = createDelegatedTrustCheck(fakeCtx(undefined, logCalls))
    assert.equal(check({ headers: { host: '127.0.0.1:3096' } }, { id: 'peer-1' }), undefined, '框架已准入的请求应放行')
    assert.equal(logCalls.length, 0, '准入放行路径零告警')
  })

  it('0.12.28 准入分支：宿主无 requestRejection + 无 peer → 仍 fail-closed（不得因新分支放宽）', () => {
    const logCalls = []
    const check = createDelegatedTrustCheck(fakeCtx(undefined, logCalls))
    assert.throws(() => check({ headers: {} }, undefined), TrustDelegationUnavailableError)
    assert.equal(logCalls.length, 1, '无 peer 的缺席路径仍告警一次')
  })

  it('0.12.28 准入分支：宿主有 requestRejection 时 peer 不改变结果（既有线结果不变）', () => {
    // 仅 403/401 能区分“是否读取 peer”：undefined 两条路径都返回 undefined，无判别力（评审 Q5）
    for (const verdict of [403, 401]) {
      const check = createDelegatedTrustCheck(fakeCtx({ requestRejection: () => verdict }, []))
      assert.equal(check({ headers: {} }, { id: 'peer-x' }), verdict, `verdict=${verdict} 应原样透传`)
      assert.equal(check({ headers: {} }, undefined), verdict, `verdict=${verdict} 无 peer 同样透传`)
    }
  })

  it('0.12.28 准入分支：假值 peer（null/false/0/空串/NaN/基本类型）在无 requestRejection 时一律 fail-closed（S1）', () => {
    for (const falsy of [null, false, 0, '', NaN, 'x', 1, true]) {
      const logCalls = []
      const check = createDelegatedTrustCheck(fakeCtx(undefined, logCalls))
      assert.throws(() => check({ headers: {} }, falsy), TrustDelegationUnavailableError, `peer=${String(falsy)} 必须 fail-closed`)
    }
  })

  it('0.12.28 准入分支：对象 peer（含 {}）在无 requestRejection 时放行（S1 不误伤合法准入）', () => {
    const check = createDelegatedTrustCheck(fakeCtx(undefined, []))
    assert.equal(check({ headers: {} }, {}), undefined, '空对象 peer 视为已准入')
    assert.equal(check({ headers: {} }, { id: 'p' }), undefined, '带字段的对象 peer 视为已准入')
  })
})
