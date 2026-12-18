/**
 * 断网守卫自测（retro 2026-12-18 S2）：预载在场 + 拦截语义 + loopback 放行 + 三处接线锚。
 * 运行：node --import ./tests/helpers/offline-guard.mjs --test tests/offline-guard.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import tls from 'node:tls'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

import { isLoopbackHost, connectHostOf, installOfflineGuard, GUARD_FLAG } from './helpers/offline-guard.mjs'

describe('offline guard：预载在场', () => {
  it('本进程已装守卫——runner 把 --import 透传到每个测试文件进程，npm test / mutate / ci 接线生效', () => {
    assert.equal(typeof globalThis.__DSHM_OFFLINE_GUARD__, 'object', '守卫未预载：检查 package.json test 脚本的 --import')
    assert.equal(
      typeof process.env.NODE_OPTIONS === 'string' && process.env.NODE_OPTIONS.includes('offline-guard.mjs'),
      true,
      '测试 spawn 的 node 子进程靠 NODE_OPTIONS 继承守卫',
    )
    assert.equal(GUARD_FLAG, 'TEST_NETWORK_BLOCKED')
  })
})

describe('offline guard：纯函数', () => {
  it('loopback 主机放行（IPv4 段 / localhost 大小写 / IPv6 / 无主机）', () => {
    for (const h of ['127.0.0.1', '127.8.8.8', 'localhost', 'LOCALHOST', 'localhost.', 'x.localhost', '::1', '[::1]', '::ffff:127.0.0.1', '0.0.0.0', undefined, null]) {
      assert.equal(isLoopbackHost(h), true, `应放行: ${String(h)}`)
    }
  })

  it('公网与内网主机判为非 loopback（含伪装成 127 前缀的域名）', () => {
    for (const h of ['example.com', 'registry.npmjs.org', '10.0.0.1', '192.168.1.2', '127.0.0.2.evil.com', 'example.localhost.evil.com']) {
      assert.equal(isLoopbackHost(h), false, `应拦截: ${h}`)
    }
  })

  it('connectHostOf：options / (port, host) / (port) / path 四形态 + net.connect 内部的 [options, cb] 数组形态', () => {
    assert.equal(connectHostOf([{ host: 'example.com', port: 443 }]), 'example.com')
    assert.equal(connectHostOf([443, 'example.com']), 'example.com')
    assert.equal(connectHostOf([443]), 'localhost', '(port) 缺省主机 = localhost')
    assert.equal(connectHostOf(['/tmp/sock.sock']), undefined, 'path 形态无主机')
    assert.equal(connectHostOf([[{ host: 'example.com', port: 443 }, () => {}]]), 'example.com', 'net.connect() 以 normalizeArgs 数组调 socket.connect——须展开一层')
  })
})

describe('offline guard：拦截与放行', () => {
  it('fetch 公网主机 → 拒绝，错误含 TEST_NETWORK_BLOCKED 与主机名', async () => {
    await assert.rejects(fetch('https://registry.npmjs.org/dsh-plugin-catalog/latest'), /TEST_NETWORK_BLOCKED.*registry\.npmjs\.org/)
    await assert.rejects(fetch('http://raw.githubusercontent.com/x/y/HEAD/m.json'), /TEST_NETWORK_BLOCKED/)
  })

  it('net / tls 连公网主机 → 同步抛 TEST_NETWORK_BLOCKED（连接从未发出）', () => {
    assert.throws(() => net.connect({ host: 'example.com', port: 443 }), /TEST_NETWORK_BLOCKED.*example\.com/)
    assert.throws(() => net.connect(443, 'example.com'), /TEST_NETWORK_BLOCKED/)
    assert.throws(() => tls.connect({ host: 'example.com', port: 443 }), /TEST_NETWORK_BLOCKED/)
  })

  it('loopback 照常可达（fetch 与裸 socket）', async () => {
    const server = createServer((_req, res) => res.end('ok'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    try {
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok')
      assert.equal(await (await fetch(`http://localhost:${port}/`)).text(), 'ok')
      await new Promise((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1', () => {
          sock.end()
          resolve()
        })
        sock.on('error', reject)
      })
    } finally {
      server.close()
    }
  })

  it('installOfflineGuard：对桩 target 幂等、包装其 fetch、不透传被拦调用', async () => {
    const seen = []
    const fake = { fetch: async (url) => (seen.push(url), `orig:${url}`) }
    const first = installOfflineGuard(fake, null)
    assert.equal(installOfflineGuard(fake, null), first, '幂等：同一状态对象')
    assert.equal(await fake.fetch('http://127.0.0.1:9/x'), 'orig:http://127.0.0.1:9/x')
    await assert.rejects(fake.fetch('http://example.com/x'), /TEST_NETWORK_BLOCKED/)
    assert.deepEqual(seen, ['http://127.0.0.1:9/x'], '被拦调用不触达原 fetch')
  })
})

describe('offline guard：接线锚（三处任一被拆，守卫对相应入口失效）', () => {
  it('package.json test 脚本 / scripts/mutate.mjs 套件调用 / ci.yml client 作业均预载守卫', () => {
    const guard = '--import ./tests/helpers/offline-guard.mjs'
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    assert.ok(pkg.scripts.test.includes(`node ${guard} --test tests/*.test.mjs`), 'package.json test 脚本须以守卫预载起 node --test')
    const mutate = readFileSync(new URL('../scripts/mutate.mjs', import.meta.url), 'utf8')
    assert.equal(mutate.split("'--import', './tests/helpers/offline-guard.mjs'").length - 1, 1, 'mutate.mjs 套件调用恰 1 处预载守卫')
    const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
    assert.ok(ci.includes(`node ${guard} --test tests/client-*.test.mjs`), 'ci.yml client 作业须预载守卫')
  })
})
