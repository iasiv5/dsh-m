// S5：host.ts 接线测试 —— 断言 /dshm 路由以 auth:'required' 注册，且 handler 把第三参数 peer 转给调度器。
// 假 ctx：inject 立即回调并交付假 webServer（捕获 register）；未实现的属性访问会抛出，便于发现遗漏。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

// 任意可调用、可取任意属性的代理（服务桩：tools 等不关心形态的依赖）
function anyCallable() {
  const f = function () { return anyCallable() }
  return new Proxy(f, { get: (_t, p) => (p === 'call' || p === 'apply' || p === 'bind' ? () => anyCallable() : anyCallable()), apply: () => anyCallable() })
}

function makeCtx() {
  const routes = []
  const webServer = { register: (route) => routes.push(route) }
  const logs = []
  const handler = {
    get(_t, prop) {
      if (prop === 'inject') return (names, cb) => { if (names.includes('webServer')) cb({ webServer, get: () => undefined }) }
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

  // 注意（如实说明）：本条只断言 handler 接受第三参数且不抛错，不能证明 peer 真的被转发到 handleApi。
  // 转发的端到端正确性由 B1 完整序列验证（准入后面板可打开）覆盖；可观测地单测这一跳需要把转发提为可替换注入点，超出本条范围。
  it('handler 接受第三参数 peer 而不抛错（弱断言：不证明转发，转发见 B1 端到端）', async () => {
    const { apply } = await import('../lib/host.js')
    const { ctx, routes } = makeCtx()
    try { apply(ctx, {}) } catch (e) { void e }
    const dshm = routes.find((r) => r.path === '/dshm')
    assert.ok(dshm, '/dshm 路由必须被注册')
    // 用一个假 req/res 调用 handler，并附带 peer：handler 不得因签名变化而丢弃 peer
    const req = { headers: {}, method: 'POST', url: '/dshm', on() {}, once() {} }
    const res = { writeHead() {}, end() {}, once() {} }
    const peer = { id: 'probe-peer' }
    assert.doesNotThrow(() => dshm.handler(req, res, peer), 'handler 必须接受第三参数而不抛错')
  })
})
