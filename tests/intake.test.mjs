/**
 * 变更受理（ADR-0043）端口契约与适配器转发断言。
 * T2 刀：createWebLadder / createDesktopLadder 转发形态（假 targets + 假 net/manager 注入，
 * 断言到达 core 入口的实参键与值）；accept 路由 T5 flip 落地后补路由与串行化钉例。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  createLiveNetPort,
  createNullManagerPort,
  createWebLadder,
  createDesktopLadder,
} from '../lib/core/intake.js'
import { makeScope } from './helpers/scope.mjs'
import { scriptedNetPort, fakeManagerPort } from './helpers/intake-fakes.mjs'

const SCOPE = makeScope('/tmp/dshm-intake-test-profile')

describe('ADR-0043 端口生产适配器', () => {
  it('createLiveNetPort 暴露五方法', () => {
    const net = createLiveNetPort()
    for (const m of ['npmLatest', 'npmVersion', 'npmTarballUrl', 'githubLatestTag', 'precheck']) {
      assert.equal(typeof net[m], 'function', `net.${m} 在场`)
    }
  })

  it('createNullManagerPort：get→undefined、ensure→undefined（CLI 结构占位）', async () => {
    const port = createNullManagerPort()
    assert.equal(port.get(), undefined)
    assert.equal(await port.ensure(), undefined)
    assert.equal(await port.ensure(123), undefined)
  })
})

describe('ADR-0043 web 梯转发（createWebLadder）', () => {
  it('install：scope 展开 namespace/profile → opts、dir/name → deps，channel/signal 透传', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      install: async (id, cfg, opts, deps) => { seen.push({ id, cfg, opts, deps }); return { id } },
    })
    const cfg = { timeoutMs: 5_000 }
    const signal = new AbortController().signal
    const out = await ladder.install({
      scope: SCOPE,
      cfg,
      id: 'demo',
      version: '1.2.3',
      forceIncompatible: true,
      approvedBuilds: ['esbuild'],
      signal,
      channel: 'host-tool',
    })
    assert.deepEqual(out, { id: 'demo' })
    assert.equal(seen.length, 1)
    const { id, opts, deps } = seen[0]
    assert.equal(id, 'demo')
    assert.equal(opts.namespace, 'host')
    assert.equal(opts.profile, 'web')
    assert.equal(opts.version, '1.2.3')
    assert.equal(opts.forceIncompatible, true)
    assert.deepEqual(opts.approvedBuilds, ['esbuild'])
    assert.equal(opts.signal, signal)
    assert.equal(opts.channel, 'host-tool')
    assert.equal(deps.profileDir, '/tmp/dshm-intake-test-profile')
    assert.equal(deps.profileName, 'web')
  })

  it('install：缺省字段不出现在转发实参（version/approvedBuilds/signal 缺席键）', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      install: async (id, cfg, opts, deps) => { seen.push({ id, cfg, opts, deps }); return { id } },
    })
    await ladder.install({ scope: SCOPE, cfg: {}, id: 'demo', channel: 'cli' })
    const { opts } = seen[0]
    assert.equal('version' in opts, false)
    assert.equal('approvedBuilds' in opts, false)
    assert.equal('signal' in opts, false)
    assert.equal('forceIncompatible' in opts, false)
    assert.equal(opts.channel, 'cli')
  })

  it('upgrade：pkg + scope 展开同 install 形态', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      upgrade: async (pkg, cfg, opts, deps) => { seen.push({ pkg, cfg, opts, deps }); return { pkg } },
    })
    await ladder.upgrade({ scope: SCOPE, cfg: {}, pkg: 'p', forceIncompatible: true, channel: 'panel' })
    const { pkg, opts, deps } = seen[0]
    assert.equal(pkg, 'p')
    assert.equal(opts.namespace, 'host')
    assert.equal(opts.profile, 'web')
    assert.equal(opts.forceIncompatible, true)
    assert.equal(opts.channel, 'panel')
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.profileName, 'web')
  })

  it('uninstall：pkg + namespace + deps.profileDir/profileName', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      uninstall: async (pkg, cfg, opts, deps) => { seen.push({ pkg, cfg, opts, deps }); return { pkg } },
    })
    await ladder.uninstall({ scope: SCOPE, cfg: {}, pkg: 'p', channel: 'cli' })
    const { pkg, opts, deps } = seen[0]
    assert.equal(pkg, 'p')
    assert.equal(opts.namespace, 'host')
    assert.equal(opts.channel, 'cli')
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.profileName, 'web')
  })

  it('setEnabled：pkg/enabled + deps.profileDir/profileName/channel；无 manager 时无 getService 键', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      setEnabled: async (pkg, enabled, deps) => { seen.push({ pkg, enabled, deps }); return { pkg, enabled } },
    })
    await ladder.setEnabled({ scope: SCOPE, cfg: {}, pkg: 'p', enabled: false, channel: 'panel' })
    const { pkg, enabled, deps } = seen[0]
    assert.equal(pkg, 'p')
    assert.equal(enabled, false)
    assert.equal('getService' in deps, false)
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.profileName, 'web')
    assert.equal(deps.channel, 'panel')
  })

  it('setEnabled：有 manager 时 deps.getService() 取 manager.get()（陷阱 #11 装配产地）', async () => {
    const { port, service } = fakeManagerPort()
    const seen = []
    const ladder = createWebLadder({ manager: port }, {
      setEnabled: async (pkg, enabled, deps) => { seen.push({ pkg, enabled, deps }); return { pkg, enabled } },
    })
    await ladder.setEnabled({ scope: SCOPE, cfg: {}, pkg: 'p', enabled: true, channel: 'panel' })
    const { deps } = seen[0]
    assert.equal(typeof deps.getService, 'function')
    assert.equal(deps.getService(), service)
  })

  it('selfUpgrade：pkg/currentVersion/approvedBuilds + deps.profileDir/profileName', async () => {
    const seen = []
    const ladder = createWebLadder({}, {
      selfUpgrade: async (pkg, currentVersion, cfg, opts, deps) => { seen.push({ pkg, currentVersion, cfg, opts, deps }); return { pkg } },
    })
    await ladder.selfUpgrade({ scope: SCOPE, cfg: { timeoutMs: 1_000 }, pkg: 'dsh-m', currentVersion: '0.13.5', approvedBuilds: ['a'], channel: 'panel' })
    const { pkg, currentVersion, cfg, opts, deps } = seen[0]
    assert.equal(pkg, 'dsh-m')
    assert.equal(currentVersion, '0.13.5')
    assert.deepEqual(cfg, { timeoutMs: 1_000 })
    assert.deepEqual(opts.approvedBuilds, ['a'])
    assert.equal(opts.channel, 'panel')
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.profileName, 'web')
  })

  it('net 缝装配：deps.npmLatest/precheck 转发 env.net 假件（scriptedNetPort）', async () => {
    const net = scriptedNetPort({ latest: { demo: { version: '9.9.9', integrity: 'sha512-x' } } })
    const seen = []
    const ladder = createWebLadder({ net }, {
      install: async (id, cfg, opts, deps) => { seen.push({ deps }); return { id } },
    })
    await ladder.install({ scope: SCOPE, cfg: {}, id: 'demo', channel: 'cli' })
    const { deps } = seen[0]
    const latest = await deps.npmLatest('demo', 1_000)
    assert.deepEqual(latest, { version: '9.9.9', integrity: 'sha512-x' })
    assert.equal(await deps.precheck('demo', '9.9.9', { timeoutMs: 1_000 }), null)
    // scriptedNetPort 未编脚本是同步 throw（IIFE 在 Promise.resolve 参数位求值）——包一层
    // then 才是 rejection（node 22 assert.rejects 对同步 throw 直接 rethrow，2026-12-23 实测）
    await assert.rejects(Promise.resolve().then(() => deps.npmLatest('other', 1_000)), /未编脚本/)
  })
})

describe('ADR-0043 desktop 梯转发（createDesktopLadder）', () => {
  it('install：scope 展开 opts（含 profileDir）+ deps.getService/ensureService 装配自 manager 端口', async () => {
    const { port, service } = fakeManagerPort()
    const seen = []
    const ladder = createDesktopLadder({ manager: port }, {
      install: async (id, cfg, opts, deps) => { seen.push({ id, cfg, opts, deps }); return { id } },
    })
    const cfg = { timeoutMs: 3_000 }
    await ladder.install({ scope: SCOPE, cfg, id: 'demo', version: '1.0.0', channel: 'panel' })
    const { id, cfg: gotCfg, opts, deps } = seen[0]
    assert.equal(id, 'demo')
    assert.equal(gotCfg, cfg)
    assert.equal(opts.namespace, 'host')
    assert.equal(opts.profile, 'web')
    assert.equal(opts.profileDir, SCOPE.profile.dir)
    assert.equal(opts.version, '1.0.0')
    assert.equal(opts.channel, 'panel')
    // 陷阱 #11：装配 getService/ensureService（resolveManager 的 get→ensure 次序由 profile-ops 保持）
    assert.equal(deps.getService(), service)
    assert.equal(await deps.ensureService(123), service)
  })

  it('install：env.npmTarballUrl/writeUpgradeIntent/resolveUpgradeIntent 缝装配（D3 通道）', async () => {
    const seen = []
    const writeUpgradeIntent = async () => {}
    const resolveUpgradeIntent = async () => undefined
    const npmTarballUrl = async () => 'https://example.invalid/t.tgz'
    const ladder = createDesktopLadder({ npmTarballUrl, writeUpgradeIntent, resolveUpgradeIntent }, {
      install: async (id, cfg, opts, deps) => { seen.push({ deps }); return { id } },
    })
    await ladder.install({ scope: SCOPE, cfg: {}, id: 'demo', channel: 'panel' })
    const { deps } = seen[0]
    assert.equal(deps.npmTarballUrl, npmTarballUrl)
    assert.equal(deps.writeUpgradeIntent, writeUpgradeIntent)
    assert.equal(deps.resolveUpgradeIntent, resolveUpgradeIntent)
  })

  it('uninstall：desktopUninstall 收 {getService, ensureService, profileDir, channel}', async () => {
    const { port, service } = fakeManagerPort()
    const seen = []
    const ladder = createDesktopLadder({ manager: port }, {
      uninstall: async (pkg, deps) => { seen.push({ pkg, deps }); return { pkg } },
    })
    await ladder.uninstall({ scope: SCOPE, cfg: {}, pkg: 'p', channel: 'panel' })
    const { pkg, deps } = seen[0]
    assert.equal(pkg, 'p')
    assert.equal(deps.getService(), service)
    assert.equal(await deps.ensureService(), service)
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.channel, 'panel')
  })

  it('setEnabled：desktopToggle 收 {getService, profileDir, profileName, channel}', async () => {
    const { port, service } = fakeManagerPort()
    const seen = []
    const ladder = createDesktopLadder({ manager: port }, {
      setEnabled: async (pkg, enabled, deps) => { seen.push({ pkg, enabled, deps }); return { pkg, enabled } },
    })
    await ladder.setEnabled({ scope: SCOPE, cfg: {}, pkg: 'p', enabled: true, channel: 'panel' })
    const { pkg, enabled, deps } = seen[0]
    assert.equal(pkg, 'p')
    assert.equal(enabled, true)
    assert.equal(deps.getService(), service)
    assert.equal(deps.profileDir, SCOPE.profile.dir)
    assert.equal(deps.profileName, 'web')
    assert.equal(deps.channel, 'panel')
  })

  it('selfUpgrade：desktopSelfUpgradeViaTarball 收 {timeoutMs, signal, profileDir} + D3 deps 袋', async () => {
    const { port, service } = fakeManagerPort()
    const seen = []
    const npmTarballUrl = async () => 'https://example.invalid/t.tgz'
    const writeUpgradeIntent = async () => {}
    const resolveUpgradeIntent = async () => undefined
    const ladder = createDesktopLadder({ manager: port, npmTarballUrl, writeUpgradeIntent, resolveUpgradeIntent }, {
      selfUpgrade: async (pkg, currentVersion, opts, deps) => { seen.push({ pkg, currentVersion, opts, deps }); return { pkg } },
    })
    const signal = new AbortController().signal
    await ladder.selfUpgrade({ scope: SCOPE, cfg: { timeoutMs: 7_000 }, pkg: 'dsh-m', currentVersion: '0.13.5', signal, channel: 'panel' })
    const { pkg, currentVersion, opts, deps } = seen[0]
    assert.equal(pkg, 'dsh-m')
    assert.equal(currentVersion, '0.13.5')
    assert.equal(opts.timeoutMs, 7_000)
    assert.equal(opts.signal, signal)
    assert.equal(opts.profileDir, SCOPE.profile.dir)
    assert.equal(deps.getService(), service)
    assert.equal(deps.npmTarballUrl, npmTarballUrl)
    assert.equal(deps.writeUpgradeIntent, writeUpgradeIntent)
    assert.equal(deps.resolveUpgradeIntent, resolveUpgradeIntent)
    assert.equal(typeof deps.npmLatest, 'function')
  })
})
