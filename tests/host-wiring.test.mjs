// S5：host.ts 接线测试 —— 断言 /dshm 路由以 auth:'required' 注册，且 handler 把第三参数 peer 转给调度器。
// 假 ctx：inject 立即回调并交付假 webServer（捕获 register）；未实现的属性访问会抛出，便于发现遗漏。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

// 任意可调用、可取任意属性的代理（服务桩：tools 等不关心形态的依赖）
function anyCallable() {
  const f = function () { return anyCallable() }
  return new Proxy(f, { get: (_t, p) => (p === 'call' || p === 'apply' || p === 'bind' ? () => anyCallable() : anyCallable()), apply: () => anyCallable() })
}

function makeCtx({ occupied = null } = {}) {
  // 仿宿主语义（dsh-host-webserver src/index.ts:445-452）：重复 path 即抛、返回裸 disposer（issue #93 后 /dshm 经 c.effect 挂接）。
  // occupied：预占一条同名路由（模拟其他插件已持有 /dshm），用于注册失败路径。
  const routes = []
  if (occupied !== null) routes.push({ kind: 'exact', path: occupied, handler() {} })
  const webServer = {
    register: (route) => {
      if (routes.some((r) => r.path === route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`)
      routes.push(route)
      return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) }
    },
  }
  // inject 回调拿到的子 ctx：effect 立即执行并交还 disposer（cordis 语义见下方真 cordis describe）。
  const childCtx = { webServer, get: () => undefined, effect: (execute) => execute() }
  const logs = []
  const handler = {
    get(_t, prop) {
      if (prop === 'inject') return (names, cb) => { if (names.includes('webServer')) cb(childCtx) }
      if (prop === 'logger') return { info: (...a) => logs.push(a), warn: (...a) => logs.push(a), debug: () => {}, error: (...a) => logs.push(a) }
      if (prop === 'get') return () => undefined
      if (prop === 'on') return () => {}
      if (prop === 'effect') return () => {}
      if (prop === 'root') return '/tmp/dsh-m-s5'
      if (prop === 'tools') return anyCallable()
      if (prop === 'credentials') return undefined
      if (prop === 'config') return undefined
      return (...args) => { void args; return undefined }
    },
  }
  return { ctx: new Proxy({}, handler), routes, logs }
}

describe('host.ts 接线（S5）：/dshm 路由声明 auth 并转发 peer', () => {
  it('路由以 auth:required 注册（准入分支依赖的前提）', async () => {
    const { apply } = await import('../lib/host.js')
    const { ctx, routes } = makeCtx()
    try { apply(ctx, {}) } catch (e) { /* 假 ctx 的其余接线可能不完整：只关心路由是否已注册 */ void e }
    const dshm = routes.find((r) => r.path === '/dshm')
    assert.ok(dshm, '/dshm 路由必须被注册')
    assert.equal(dshm.kind, 'exact')
    assert.equal(dshm.auth, 'required', '/dshm 必须声明 auth:required，否则准入分支不可达')
  })

  // S-1 强断言（转发的可观测守卫）：GET 经准入 peer 通过准入后，在方法检查得 405；
  // 无 peer 则在准入检查 fail-closed 得 403。若 handler 丢弃 peer，带 peer 的 GET 会变成 403，本断言即红。
  it('准入 peer 被转发：带 peer 的 GET 得 405（过准入），无 peer 得 403（fail-closed）', async () => {
    const { apply } = await import('../lib/host.js')
    const { ctx, routes } = makeCtx()
    try { apply(ctx, {}) } catch (e) { void e }
    const dshm = routes.find((r) => r.path === '/dshm')
    assert.ok(dshm, '/dshm 路由必须被注册')
    const call = (peer) => new Promise((resolve) => {
      const req = { headers: { 'content-type': 'application/json' }, method: 'GET', url: '/dshm', on() {}, once() {}, resume() {} }
      const res = {
        statusCode: 0,
        writeHead(code) { this.statusCode = code },
        setHeader() {},
        end(body) { clearTimeout(timer); resolve({ status: this.statusCode, body: String(body || '') }) },
        once() {},
      }
      const timer = setTimeout(() => resolve({ status: -1, body: 'timeout' }), 2000)
      dshm.handler(req, res, peer)
    })
    const withPeer = await call({ id: 'probe-peer' })
    const withoutPeer = await call(undefined)
    assert.equal(withPeer.status, 405, '带准入 peer 的 GET 必须过准入、在方法检查得 405（peer 被转发）')
    assert.equal(withoutPeer.status, 403, '无 peer 的 GET 必须在准入检查 fail-closed 得 403')
  })

  // issue #93 无头复现实录：duplicate 的 throw 落在 inject 子 fiber，父 fiber ACTIVE、宿主默认日志零行，只有 GUI
  // 插件管理器能看见 FAILED。dsh-m 侧能做的是在注册点把失败记进日志再原样抛出（子 fiber 仍按宿主语义失败）。
  it('路由注册失败不再静默：路径被占用时记 error 日志并原样抛出', async () => {
    const { apply } = await import('../lib/host.js')
    const { ctx, logs } = makeCtx({ occupied: '/dshm' })
    assert.throws(() => apply(ctx, {}), /duplicate exact route "\/dshm"/, '注册失败须原样抛出，让子 fiber 进入失败态')
    const logged = logs.map((a) => a.map(String).join(' ')).find((s) => s.includes('/dshm 路由注册失败'))
    assert.ok(logged, '注册失败必须记一条 error 日志（宿主默认不打印 inject 子 fiber 的失败）')
    assert.ok(logged.includes('duplicate exact route "/dshm"'), '日志须带原始错误，能定位到被占用的路径')
  })
})

// issue #93：上方假 ctx 只能证明接线调了 c.effect；「撤路由真的发生在 fiber 卸载时」必须由真 @deepseek-ai/cordis
// （devDependency）+ 真 apply(lib/host.js) 证明。观测口径：duplicate 的 throw 落在 inject 子 fiber，父 fiber.error
// 看不到（修前实测：父 fiber ok、表里仍是旧 handler）——断言打路由表、重复尝试记录与 handler 身份，不打 fiber.error。
describe('host.ts 路由生命周期（issue #93）：真 cordis fiber 卸载', () => {
  function makeWebServer() {
    const exact = new Map()
    const dupAttempts = []
    return {
      exact,
      dupAttempts,
      register(route) {
        if (exact.has(route.path)) { dupAttempts.push(route.path); throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`) }
        exact.set(route.path, route)
        return () => { exact.delete(route.path) }
      },
    }
  }
  const settle = async (fiber) => { await fiber; await new Promise((r) => setImmediate(r)) }
  const unload = async (fiber) => { const d = fiber.dispose(); if (d && typeof d.then === 'function') await d; await new Promise((r) => setImmediate(r)) }

  it('停用撤 /dshm，再启用不撞重复：卸载后路由撤销、handler 换新实例', async () => {
    const { Context } = await import('@deepseek-ai/cordis')
    const host = await import('../lib/host.js')
    const webServer = makeWebServer()
    const ctx = new Context()
    try { ctx.logger.level = 'silent' } catch { void ctx.logger /* 日志形态因版本而异，噪音不影响断言 */ }
    // cordis 4.1.0：provide(name, value) 注册服务（set 只覆写已 provide 者）。tools 桩用普通对象——
    // 服务访问代理对值做原始值转换，host-wiring 的 Proxy 桩在这里会炸（Cannot convert object to primitive value）。
    ctx.provide('webServer', webServer)
    ctx.provide('tools', { register() { return () => {} } })

    const first = ctx.plugin({ ...host })
    await settle(first)
    assert.equal(webServer.exact.has('/dshm'), true, '启用后 /dshm 已登记')
    const handler1 = webServer.exact.get('/dshm')?.handler
    assert.equal(typeof handler1, 'function', '登记的 /dshm 必须带 handler')

    await unload(first)
    assert.equal(first.state, 4, 'fiber 须已 DISPOSED（FiberState：0 PENDING…4 DISPOSED），否则下一条「路由撤销」是空断言')
    assert.equal(webServer.exact.has('/dshm'), false, '停用（fiber 卸载）后 /dshm 必须撤销，否则旧实例照常应答')

    const second = ctx.plugin({ ...host })
    await settle(second)
    assert.equal(webServer.dupAttempts.length, 0, `再启用不得撞 duplicate exact route：${webServer.dupAttempts.join('; ')}`)
    assert.equal(webServer.exact.has('/dshm'), true, '再启用后 /dshm 重新登记')
    assert.notEqual(webServer.exact.get('/dshm')?.handler, handler1, '再启用后应是新实例的 handler，而非停用前旧实例')

    await unload(second)
    assert.equal(webServer.exact.has('/dshm'), false, '收尾：第二次卸载同样撤销')
  })
})
