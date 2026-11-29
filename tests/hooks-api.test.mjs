// S6：客户端 api() 的错误原因保留。框架层拒绝（纯文本）必须保留原因，而不是退化为 “API 403”。
// 行为测试：注入假 fetch，直接调用 api()。hooks.js 可直接在 node 中导入（无 DOM 依赖）。
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { api } from '../src/client/hooks.js'

const realFetch = globalThis.fetch
const respond = (status, body, contentType) => async () =>
  new Response(body, { status, headers: { 'content-type': contentType } })

describe('client api()：错误原因保留（S6）', () => {
  beforeEach(() => {})
  afterEach(() => { globalThis.fetch = realFetch })

  it('框架纯文本拒绝（unauthorized 401）→ 错误原因保留为框架文本，而非 “API 401”', async () => {
    globalThis.fetch = respond(401, 'unauthorized', 'text/plain')
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'unauthorized', '非 JSON 框架文本必须作为错误原因保留')
      assert.equal(err.status, 401, 'status 必须挂到错误上')
      return true
    })
  })

  it('框架纯文本拒绝（forbidden 403）→ 原因保留', async () => {
    globalThis.fetch = respond(403, 'forbidden', 'text/plain')
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'forbidden')
      return true
    })
  })

  it('JSON 拒绝（dsh-m 自身错误）→ 行为不变：保留 data.error', async () => {
    globalThis.fetch = respond(403, JSON.stringify({ ok: false, error: '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）', code: 'trust-delegation-unavailable' }), 'application/json')
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）')
      return true
    })
  })

  it('空响应体且 HTTP 错误 → 退化为 “API <status>”（既有兜底不变）', async () => {
    globalThis.fetch = respond(500, '', 'text/plain')
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500')
      return true
    })
  })

  it('成功响应 → 返回解析后的 data（成功路径不变）', async () => {
    globalThis.fetch = respond(200, JSON.stringify({ ok: true, plugin: 'dsh-m', version: '0.12.28' }), 'application/json')
    const data = await api('ping')
    assert.equal(data.ok, true)
    assert.equal(data.version, '0.12.28')
  })
})
