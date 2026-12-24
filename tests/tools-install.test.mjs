/**
 * M2 Task 3：注册真实 dshm_install / dshm_upgrade 工具——守卫拦截的结构化 error result、
 * 渲染文本（不渲染「已安装成功」）、presentResult 标题、restartSafe 字段携带。
 * 运行：npm run build && node --test tests/tools-install.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { InstallGuardError } from '../lib/core/market-mutation.js'
import { DesktopOpsError } from '../lib/core/profile-ops.js'
import { webProfileDir } from '../lib/core/env.js'

/** ADR-0034 hermetic 桩：既有用例的 gate 恒 spawn（迁移表落点，真探测只在生产）。 */

async function registerWith(installBehavior) {
  // ADR-0043 T5：写路径经真 intake + recordingLadder（install/upgrade 同一抛错脚本）
  const { registerTools } = await import('../lib/tools.js')
  const { createIntake, createLiveNetPort } = await import('../lib/core/intake.js')
  const { recordingLadder, fakeManagerPort } = await import('./helpers/intake-fakes.mjs')
  const registered = []
  const ctx = { tools: { register: (t) => registered.push(t) }, inject: () => {} }
  const profile = { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }
  const intake = createIntake(
    { manager: fakeManagerPort().port, net: createLiveNetPort(), ladder: recordingLadder({ install: installBehavior, upgrade: installBehavior }).ladder },
    { profile, namespace: 'host', channel: 'host-tool', policy: 'host' },
  )
  registerTools(ctx, { timeoutMs: 50 }, {}, profile, intake)
  return registered
}

function guardErr(overrides = {}) {
  return new InstallGuardError({
    kind: 'compensated',
    message: '安装违例（NO_DSH_MARKER: 无 dsh 插件标记），已自动卸载（补偿事务 committed）',
    violations: [{ pkg: 'pkg-a', code: 'NO_DSH_MARKER', detail: '包内无 dsh.bundle/dsh.client 标记且无 cordis.patch.yml' }],
    needsRestart: true,
    restartSafe: true,
    compensation: { status: 'committed', note: 'compensated:pkg-a' },
    ...overrides,
  })
}

describe('M2 Task 3：dshm_install / dshm_upgrade 守卫拦截', () => {
  it('⑳ execute 捕获 InstallGuardError → 结构化 error result（含 needsRestart/restartSafe/kind）', async () => {
    const registered = await registerWith(async () => {
      throw guardErr()
    })
    const install = registered.find((t) => t.name === 'dshm_install')
    const out = await install.execute({ id: 'pkg-a' })
    assert.equal(out.ok, false)
    assert.equal(out.guard, true)
    assert.equal(out.kind, 'compensated')
    assert.equal(out.needsRestart, true)
    assert.equal(out.restartSafe, true)
    assert.equal(out.compensation.status, 'committed')
    assert.ok(Array.isArray(out.violations) && out.violations.length === 1)
  })

  it('⑳ 渲染文本不含「已安装成功」，含终态与修复指引；manual-repair → 不建议立即重启', async () => {
    const registered = await registerWith(async () => {
      throw guardErr({
        kind: 'manual_required',
        message: '安装违例，补偿进入 manual-repair：需人工处理',
        restartSafe: false,
        compensation: { status: 'manual-repair', note: '状态未知' },
        repairBasis: '旧 manifestSpec=pkg-a@^1.0.0',
      })
    })
    const install = registered.find((t) => t.name === 'dshm_install')
    const out = await install.execute({ id: 'pkg-a' })
    const text = install.output.render({}, out)[0].text
    assert.ok(!text.includes('✅'), '不得渲染成功标记')
    assert.ok(text.includes('post-install guard'))
    assert.ok(text.includes('manual-repair'))
    assert.ok(text.includes('Repair basis:'))
    assert.ok(text.includes('Repair first, then restart'), 'restartSafe=false → 不建议立即重启')
    assert.ok(!text.includes('can be restarted'))
    // presentResult 经 defineTool 包装（直调契约不同），标题断言改由结构化字段 + render 覆盖：
    // render 文本已断言「守卫拦截」且不含成功标记；kind/compensation 字段可供卡片标题渲染。
    assert.equal(out.kind, 'manual_required')
  })

  it('⑳ dshm_upgrade 同样捕获并携带 restartSafe；非守卫错误原样抛出', async () => {
    let upgraded = 0
    const registered = await registerWith(async () => {
      upgraded += 1
      if (upgraded === 1) throw guardErr({ restartSafe: false, compensation: { status: 'rolled-back', note: '坏包可能仍在' } })
      throw new Error('普通业务错误')
    })
    const upgrade = registered.find((t) => t.name === 'dshm_upgrade')
    const out = await upgrade.execute({ pkg: 'pkg-a' })
    assert.equal(out.ok, false)
    assert.equal(out.restartSafe, false)
    assert.ok(out.compensation.status === 'rolled-back')
    await assert.rejects(() => upgrade.execute({ pkg: 'pkg-a' }), /普通业务错误/)
  })
})

describe('ADR-0030（issue #39）：agent 工具 web 写分支接线（四工具）', () => {
  const aquaCtx = { name: 'aqua', dir: '/h/profiles/aqua' }

  async function registerWithProfile(profileContext, { ladderScripts = {}, desktopLadderScripts = {}, execGate } = {}) {
    // ADR-0043 T5：写路径经真 intake + recordingLadder（写假件退役）；manager 端口 null 占位
    const { registerTools } = await import('../lib/tools.js')
    const { createIntake, createLiveNetPort } = await import('../lib/core/intake.js')
    const { recordingLadder, fakeManagerPort } = await import('./helpers/intake-fakes.mjs')
    const registered = []
    const ctx = { tools: { register: (t) => registered.push(t) }, inject: () => {}, get: (n) => (n === 'profileContext' ? profileContext : undefined) }
    const { resolveActiveProfile } = await import('../lib/core/active-profile.js')
    const profile = resolveActiveProfile(ctx)
    const intake = createIntake(
      {
        manager: fakeManagerPort().port,
        net: createLiveNetPort(),
        ladder: recordingLadder(ladderScripts).ladder,
        desktopLadder: recordingLadder(desktopLadderScripts).ladder,
        execGate: execGate ?? (async () => ({ route: 'spawn' })),
      },
      { profile, namespace: 'host', channel: 'host-tool', policy: 'host' },
    )
    registerTools(ctx, { timeoutMs: 50 }, {}, profile, intake)
    return registered
  }

  it('dshm_install web 分支 → installFromRegistry opts.scope 收 dir+name（T4 scope 单源）', async () => {
    const captured = []
    const registered = await registerWithProfile(aquaCtx, {
      ladderScripts: { install: async (req) => { captured.push({ id: req.id, opts: req }); return { id: req.id, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } } },
    })
    const tool = registered.find((t) => t.name === 'dshm_install')
    const out = await tool.execute({ id: 'pkg-a' })
    assert.equal(out.version, '1.0.0')
    assert.equal(captured[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it('dshm_install / dshm_upgrade web 分支 opts.scope 收 profile 名（T4 scope 单源）', async () => {
    const captured = []
    const resultShape = { buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' }
    const registered = await registerWithProfile(aquaCtx, {
      ladderScripts: {
        install: async (req) => { captured.push({ fn: 'install', id: req.id, opts: req }); return { id: req.id, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', ...resultShape } },
        upgrade: async (req) => { captured.push({ fn: 'upgrade', pkg: req.pkg, opts: req }); return { id: 'x', pkg: req.pkg, spec: `${req.pkg}@2.0.0`, version: '2.0.0', ...resultShape } },
      },
    })
    await registered.find((t) => t.name === 'dshm_install').execute({ id: 'pkg-a' })
    await registered.find((t) => t.name === 'dshm_upgrade').execute({ pkg: 'pkg-g' })
    assert.equal(captured[0].opts.scope.profile.name, 'aqua', 'dshm_install web 臂 opts.scope 单源（T4：registry/社区缓存按 profile 分段）')
    assert.equal(captured[1].opts.scope.profile.name, 'aqua', 'dshm_upgrade web 臂 opts.scope 同透传')
  })

  it('dshm_toggle web 分支 → 受理请求 scope 收 dir+name（issue #43 标签透传，T5）', async () => {
    const captured = []
    const registered = await registerWithProfile(aquaCtx, {
      ladderScripts: { 'set-enabled': async (req) => { captured.push({ pkg: req.pkg, enabled: req.enabled, opts: req }); return { pkg: req.pkg, enabled: req.enabled, applied: 'restart-required', via: 'fallback', warnings: [] } } },
    })
    const tool = registered.find((t) => t.name === 'dshm_toggle')
    const out = await tool.execute({ pkg: 'pkg-t', enabled: true })
    assert.equal(out.applied, 'restart-required')
    assert.equal(captured[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it('dshm_uninstall web 分支 → uninstallPlugin opts.scope 收 dir+name（T4）', async () => {
    const captured = []
    const registered = await registerWithProfile(aquaCtx, {
      ladderScripts: { uninstall: async (req) => { captured.push({ pkg: req.pkg, opts: req }); return { pkg: req.pkg, liveDisabled: false, needsRestart: true, leftovers: [] } } },
    })
    const tool = registered.find((t) => t.name === 'dshm_uninstall')
    const out = await tool.execute({ pkg: 'pkg-u' })
    assert.equal(out.pkg, 'pkg-u')
    assert.equal(captured[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it('dshm_upgrade web 分支 → upgradePlugin opts.scope 收 dir+name（T4）', async () => {
    const captured = []
    const registered = await registerWithProfile(aquaCtx, {
      ladderScripts: { upgrade: async (req) => { captured.push({ pkg: req.pkg, opts: req }); return { id: 'x', pkg: req.pkg, spec: `${req.pkg}@2.0.0`, version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } } },
    })
    const tool = registered.find((t) => t.name === 'dshm_upgrade')
    const out = await tool.execute({ pkg: 'pkg-g' })
    assert.equal(out.version, '2.0.0')
    assert.equal(captured[0].opts.scope.profile.dir, '/h/profiles/aqua')
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it('零漂移锚：web 名 profile（fallback）→ opts.scope 落 fallback web 目录与 web 名（T4 scope 单源，行为等值）', async () => {
    const captured = []
    const registered = await registerWithProfile(undefined, {
      ladderScripts: { install: async (req) => { captured.push({ opts: req }); return { id: req.id, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' } } },
    })
    const tool = registered.find((t) => t.name === 'dshm_install')
    await tool.execute({ id: 'pkg-a' })
    assert.equal(captured[0].opts.scope.profile.dir, webProfileDir(), '无 profileContext → fallback web 目录（旧行为）')
    assert.equal(captured[0].opts.scope.profile.name, 'web')
  })
})

describe('ADR-0030 源结构锚：tools 四工具 web 写分支接线计数（计划 T7.3 终值 11；ADR-0043 T4 写臂 scope 化后归零，T5 flip 退役换 purity 反向锚）', () => {
  it("src/tools.ts 中 'profileDir: profile.dir' 出现次数 = 0（出现次数语义，非行数）", () => {
    const src = readFileSync(new URL('../src/tools.ts', import.meta.url), 'utf8')
    assert.equal(src.split('profileDir: profile.dir').length - 1, 0, 'T4 起 desktop 臂与 web 写分支全部读 scope 单源，profileDir: profile.dir 形态归零')
  })
})

describe('issue #41：desktop needsBuildApproval 未遂——诚实渲染 + approvedBuilds 通道', () => {
  // 夹具形态对照生产调用点（tools.ts:312/:480）：desktop 分支顶层 opts + getService/ensureService deps；
  // profile 经 registerTools 第四参直注（:113），不走 ctx.get 解析。
  async function registerDesktopWith(stubs = {}) {
    // ADR-0043 T5：desktop 分臂走 desktopLadder 脚本（needsBuildApproval 形态回放）
    const { registerTools } = await import('../lib/tools.js')
    const { createIntake, createLiveNetPort } = await import('../lib/core/intake.js')
    const { recordingLadder, fakeManagerPort } = await import('./helpers/intake-fakes.mjs')
    const registered = []
    const ctx = { tools: { register: (t) => registered.push(t) }, inject: () => {} }
    const profile = { kind: 'desktop', name: 'desktop', dir: '/tmp/dsh-m-test-profile', source: 'host' }
    const pendingShape = async (_req) => ({ ok: false, needsBuildApproval: true, id: 'dsh-x', pkg: 'plug-a', spec: 'plug-a@1.2.3', pendingBuilds: ['plug-a@1.2.3'], message: '该插件需要执行构建脚本（plug-a@1.2.3）。确认后带同样的包名名单重试（approvedBuilds）；dsh-m 不做全量放行（ADR-0002 同语义）' })
    const intake = createIntake(
      {
        manager: fakeManagerPort().port,
        net: createLiveNetPort(),
        ladder: recordingLadder({ install: pendingShape, upgrade: pendingShape }).ladder,
        desktopLadder: recordingLadder({ install: stubs.install ?? pendingShape, upgrade: stubs.upgrade ?? pendingShape }).ladder,
      },
      { profile, namespace: 'host', channel: 'host-tool', policy: 'host' },
    )
    registerTools(ctx, { timeoutMs: 50 }, {}, profile, intake)
    return registered
  }

  it('④ dshm_upgrade.execute 未遂 → render ⛔ 升级未完成，无 ✅ 无重启尾巴', async () => {
    const registered = await registerDesktopWith()
    const tool = registered.find((t) => t.name === 'dshm_upgrade')
    const out = await tool.execute({ pkg: 'plug-a' })
    assert.equal(out.needsBuildApproval, true)
    const text = tool.output.render({}, out)[0].text
    assert.match(text, /^⛔ Upgrade incomplete: build script approval required/)
    assert.match(text, /- plug-a@1\.2\.3/)
    assert.match(text, /retry this tool/)
    assert.doesNotMatch(text, /^✅/)
    assert.ok(!text.includes('required to take effect') && !text.includes('ask whether to dshm_restart'), '未遂不得带成功臂重启尾巴（尾巴句式：required to take effect / ask whether to dshm_restart）')
  })

  it('⑤ dshm_install.execute 未遂 → render ⛔ 安装未完成，无 ✅ 无重启尾巴', async () => {
    const registered = await registerDesktopWith()
    const tool = registered.find((t) => t.name === 'dshm_install')
    const out = await tool.execute({ id: 'plug-a' })
    assert.equal(out.needsBuildApproval, true)
    const text = tool.output.render({}, out)[0].text
    assert.match(text, /^⛔ Install incomplete: build script approval required/)
    assert.match(text, /No new version was installed/)
    assert.match(text, /retry this tool/)
    assert.doesNotMatch(text, /^✅/)
    assert.ok(!text.includes('required to take effect') && !text.includes('ask whether to dshm_restart'), '未遂不得带成功臂重启尾巴（尾巴句式：required to take effect / ask whether to dshm_restart）')
  })

  it('⑥ schema：两工具均有 approvedBuilds 数组入参', async () => {
    const registered = await registerDesktopWith()
    for (const name of ['dshm_install', 'dshm_upgrade']) {
      const tool = registered.find((t) => t.name === name)
      // defineTool 将 parameters 规范化为 JSON Schema 形态（{type, properties, required}）——字段在 .properties 下
      const p = tool.parameters?.properties?.approvedBuilds
      assert.ok(p, `${name} 缺 approvedBuilds 入参`)
      assert.equal(p.type, 'array')
      assert.equal(p.items.type, 'string')
    }
  })

  it('⑦ 透传与零漂移：名单原样进 opts；不传/空数组 → opts 无该键（core :515 length>0 门同构）', async () => {
    const calls = []
    const registered = await registerDesktopWith({
      upgrade: async (req) => { calls.push(req); return { ok: true, pkg: req.pkg, version: '9.9.9' } },
    })
    const tool = registered.find((t) => t.name === 'dshm_upgrade')
    await tool.execute({ pkg: 'plug-a', approvedBuilds: ['plug-a@1.2.3'] })
    assert.deepEqual(calls[0].approvedBuilds, ['plug-a@1.2.3'])
    await tool.execute({ pkg: 'plug-a' })
    assert.ok(!('approvedBuilds' in calls[1]), '不传参不得出现显式键')
    await tool.execute({ pkg: 'plug-a', approvedBuilds: [] })
    assert.ok(!('approvedBuilds' in calls[2]), '空数组视为缺省（与 core 条件展开语义对齐）')
  })
})

describe('ADR-0034：web 执行能力门接线（install/upgrade/uninstall 三站点，issue #65）', () => {
  const ondeviceCtx = { name: 'ondevice', dir: '/h/profiles/ondevice' }

  // 本 describe 自带夹具（不引用兄弟 describe 闭包——CODING-STANDARDS 纪律）
  async function registerGateWith(profileContext, { ladderScripts = {}, desktopLadderScripts = {}, execGate } = {}) {
    // ADR-0043 T5：门经 IntakeEnv.execGate 注入；写臂走梯脚本（overrides.routeWebMutation/写假件退役）
    const { registerTools } = await import('../lib/tools.js')
    const { createIntake, createLiveNetPort } = await import('../lib/core/intake.js')
    const { recordingLadder, fakeManagerPort } = await import('./helpers/intake-fakes.mjs')
    const registered = []
    const ctx = { tools: { register: (t) => registered.push(t) }, inject: () => {}, get: (n) => (n === 'profileContext' ? profileContext : undefined) }
    const { resolveActiveProfile } = await import('../lib/core/active-profile.js')
    const profile = resolveActiveProfile(ctx)
    const intake = createIntake(
      {
        manager: fakeManagerPort().port,
        net: createLiveNetPort(),
        ladder: recordingLadder(ladderScripts).ladder,
        desktopLadder: recordingLadder(desktopLadderScripts).ladder,
        execGate: execGate ?? (async () => ({ route: 'spawn' })),
      },
      { profile, namespace: 'host', channel: 'host-tool', policy: 'host' },
    )
    registerTools(ctx, { timeoutMs: 50 }, {}, profile, intake)
    return registered
  }

  it('install delegate → desktopInstall 接管，installFromRegistry 未被调', async () => {
    const markers = { desktop: 0, web: 0 }
    const registered = await registerGateWith(ondeviceCtx, {
      execGate: async () => ({ route: 'delegate', manager: { installBundle: async () => ({}) } }),
      desktopLadderScripts: { install: async () => { markers.desktop += 1; return { ok: true, pkg: 'p', via: 'delegate-marker' } } },
      ladderScripts: { install: async () => { markers.web += 1; throw new Error('web 臂不应被调') } },
    })
    const tool = registered.find((t) => t.name === 'dshm_install')
    const out = await tool.execute({ id: 'pkg-a' })
    assert.equal(out.via, 'delegate-marker')
    assert.equal(markers.desktop, 1)
    assert.equal(markers.web, 0)
  })

  it('uninstall delegate → desktopUninstall 接管，uninstallPlugin 未被调', async () => {
    const markers = { desktop: 0, web: 0 }
    const registered = await registerGateWith(ondeviceCtx, {
      execGate: async () => ({ route: 'delegate', manager: { removeBundle: async () => ({}) } }),
      desktopLadderScripts: { uninstall: async () => { markers.desktop += 1; return { pkg: 'pkg-u', via: 'delegate-marker' } } },
      ladderScripts: { uninstall: async () => { markers.web += 1; throw new Error('web 臂不应被调') } },
    })
    const tool = registered.find((t) => t.name === 'dshm_uninstall')
    const out = await tool.execute({ pkg: 'pkg-u' })
    assert.equal(out.via, 'delegate-marker')
    assert.equal(markers.desktop, 1)
    assert.equal(markers.web, 0)
  })

  it('upgrade refuse → 结构化 DesktopOpsError 透出，upgradePlugin 未被调', async () => {
    let web = 0
    const registered = await registerGateWith(ondeviceCtx, {
      execGate: async () => ({ route: 'refuse', error: new DesktopOpsError('no-exec-capability', '环境不可执行子进程（测试注入）') }),
      ladderScripts: { upgrade: async () => { web += 1; throw new Error('web 臂不应被调') } },
    })
    const tool = registered.find((t) => t.name === 'dshm_upgrade')
    await assert.rejects(
      () => tool.execute({ pkg: 'pkg-g' }),
      (err) => err instanceof DesktopOpsError && err.code === 'no-exec-capability' && /环境不可执行子进程/.test(err.message),
    )
    assert.equal(web, 0)
  })

  it('spawn 路由 → web 臂照常；execGate 收到 op 实参（T5）', async () => {
    const ops = []
    const registered = await registerGateWith(ondeviceCtx, {
      execGate: async (deps) => { ops.push(deps.op); return { route: 'spawn' } },
      ladderScripts: { install: async (req) => ({ id: req.id, pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' }) },
    })
    const tool = registered.find((t) => t.name === 'dshm_install')
    await tool.execute({ id: 'pkg-a' })
    assert.deepEqual(ops, ['install'])
  })
})
