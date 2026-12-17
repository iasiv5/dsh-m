// S6 / S-4：客户端 api() 的错误原因保留，同时不把代理 HTML 页原文灌进界面。
// 行为测试：注入假 fetch，直接调用 api()。hooks.js 可直接在 node 中导入（无 DOM 依赖）。
// 注意：框架的 HTTP 拒绝响应只带 Cache-Control、不带 Content-Type（运行时实测：fetch 得 null）；
// 真实 Response 构造器会为字符串体补 text/plain，无法复现该形态，故用与 fetch Response 同形的桩。
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { api } from '../src/client/hooks.js'

const realFetch = globalThis.fetch

function fakeResponse(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (Object.prototype.hasOwnProperty.call(lower, k.toLowerCase()) ? lower[k.toLowerCase()] : null) },
    text: async () => body,
    json: async () => JSON.parse(body),
  }
}
const respondWith = (...args) => async () => fakeResponse(...args)
const HTML_413 = '<html><head><title>413 Request Entity Too Large</title></head><body>nginx</body></html>'

describe('client api()：错误原因保留，代理页不外露（S6 / S-4）', () => {
  beforeEach(() => {})
  afterEach(() => { globalThis.fetch = realFetch })

  it('框架纯文本拒绝 unauthorized（401，无 Content-Type）→ 保留框架原文，status 挂到错误上', async () => {
    globalThis.fetch = respondWith(401, 'unauthorized', { 'Cache-Control': 'no-store' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'unauthorized', '框架纯文本必须作为错误原因保留')
      assert.equal(err.status, 401)
      return true
    })
  })

  it('框架纯文本拒绝 authentication unavailable（503，无 Content-Type）→ 保留框架原文', async () => {
    globalThis.fetch = respondWith(503, 'authentication unavailable', { 'Cache-Control': 'no-store' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'authentication unavailable')
      return true
    })
  })

  it('框架纯文本拒绝 forbidden（403，无 Content-Type）→ 保留框架原文', async () => {
    globalThis.fetch = respondWith(403, 'forbidden', { 'Cache-Control': 'no-store' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'forbidden')
      return true
    })
  })

  it('纯文本且带 text/plain; charset → 保留框架原文', async () => {
    globalThis.fetch = respondWith(403, 'forbidden', { 'Content-Type': 'text/plain; charset=utf-8' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'forbidden')
      return true
    })
  })

  it('代理 HTML 页（413，text/html）→ 不展示 HTML 原文，退化为 API 413（S-4）', async () => {
    globalThis.fetch = respondWith(413, HTML_413, { 'Content-Type': 'text/html' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 413', 'HTML 原文不得进入错误文案')
      assert.equal(err.status, 413)
      return true
    })
  })

  it('代理 HTML 页且无 Content-Type（413）→ 以 “<” 开头的正文同样不展示（S-4）', async () => {
    globalThis.fetch = respondWith(413, HTML_413, {})
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 413')
      return true
    })
  })

  it('JSON 拒绝（dsh-m 自身错误）→ 行为不变：保留 data.error', async () => {
    const body = JSON.stringify({ ok: false, error: '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）', code: 'trust-delegation-unavailable' })
    globalThis.fetch = respondWith(403, body, { 'Content-Type': 'application/json' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）')
      return true
    })
  })

  it('JSON 拒绝带 errorCode（#104 Batch 1a）→ err.errorCode 透传（既有专用通道不感知）', async () => {
    const body = JSON.stringify({ ok: false, error: '缺少 pkg', errorCode: 'API_MISSING_PARAM' })
    globalThis.fetch = respondWith(400, body, { 'Content-Type': 'application/json' })
    await assert.rejects(() => api('installed'), (err) => {
      assert.equal(err.message, '缺少 pkg')
      assert.equal(err.errorCode, 'API_MISSING_PARAM')
      assert.equal('guard' in err, false, '无守卫字段时不挂专用通道')
      return true
    })
  })

  it('JSON 拒绝无 errorCode → err 不挂 errorCode 键（未命中词典时消费点字节级回退的前提）', async () => {
    const body = JSON.stringify({ ok: false, error: 'boom' })
    globalThis.fetch = respondWith(500, body, { 'Content-Type': 'application/json' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'boom')
      assert.equal('errorCode' in err, false)
      return true
    })
  })

  it('JSON 数组错误体 → 不当作框架原文，退化为 API 500（S-4）', async () => {
    globalThis.fetch = respondWith(500, '[1,2]', { 'Content-Type': 'application/json' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500')
      return true
    })
  })

  it('JSON 字符串错误体 → 不当作框架原文，退化为 API 500（S-4）', async () => {
    globalThis.fetch = respondWith(500, '"x"', {})
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500')
      return true
    })
  })

  it('过长纯文本（>200 字符）→ 不截断展示，退化为 API 500（S-4）', async () => {
    globalThis.fetch = respondWith(500, 'x'.repeat(300), {})
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500')
      return true
    })
  })

  it('无 Content-Type 的 JSON 形态畸形正文（以 { 或 [ 开头，500）→ 不当作框架原文，退化为 API 500（S-4 收紧）', async () => {
    globalThis.fetch = respondWith(500, '{oops', {})
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500', 'JSON 形态正文不得作为框架原文展示')
      return true
    })
    globalThis.fetch = respondWith(500, '[oops', {})
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500', '数组形态正文同理')
      return true
    })
  })

  it('空响应体且 HTTP 错误 → 退化为 “API <status>”（既有兜底不变）', async () => {
    globalThis.fetch = respondWith(500, '', { 'Content-Type': 'text/plain' })
    await assert.rejects(() => api('ping'), (err) => {
      assert.equal(err.message, 'API 500')
      return true
    })
  })

  it('成功 JSON 对象 → 返回解析后的对象（成功路径不变）', async () => {
    globalThis.fetch = respondWith(200, JSON.stringify({ ok: true, plugin: 'dsh-m', version: '0.12.28' }), { 'Content-Type': 'application/json' })
    const data = await api('ping')
    assert.equal(data.ok, true)
    assert.equal(data.version, '0.12.28')
  })

  it('成功 JSON 数组 → 原样返回数组（成功路径不变，不得被对象化）', async () => {
    globalThis.fetch = respondWith(200, '[1,2]', { 'Content-Type': 'application/json' })
    const data = await api('ping')
    assert.deepEqual(data, [1, 2])
  })
})
