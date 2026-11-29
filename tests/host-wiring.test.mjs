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
})
