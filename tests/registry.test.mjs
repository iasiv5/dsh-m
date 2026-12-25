/**
 * Task 1：严格 v1 schema、地址解析、容量边界与 registrySummary 契约。
 * 运行：npm run build && node --test tests/registry.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
const SCOPE = makeScope('/tmp/profile')
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync, symlinkSync, existsSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize } from 'node:path'
import { createServer } from 'node:http'

import {
  CATEGORIES,
  MAX_REGISTRY_BYTES,
  MAX_PLUGINS,
  commitActiveSource,
  loadDefaultRegistry,
  loadRegistry,
  loadRegistryCandidate,
  parseRegistryAddress,
  readRegistryFile,
  registrySummary,
  validateRegistry,
  verifiedPollution,
  _waitForRegistryBackgroundForTests,
} from '../lib/core/registry.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function entry(overrides = {}) {
  return {
    id: 'test-plugin',
    name: 'Test Plugin',
    description: 'A test plugin',
    category: 'essentials',
    tags: ['test'],
    source: 'npm',
    npm: 'test-plugin',
    ...overrides,
  }
}

function reg(plugins, extra = {}) {
  return { version: 1, plugins, ...extra }
}

function _validateOrThrow(raw) {
  // parseRegistryAddress 契约是“非法即 throw”；这里帮地址测试收敛断言
  return raw
}

describe('MAX 常量', () => {
  it('2 MiB 字节上限与 1,000 条上限', () => {
    assert.equal(MAX_REGISTRY_BYTES, 2 * 1024 * 1024)
    assert.equal(MAX_PLUGINS, 1000)
  })
})

describe('validateRegistry：官方清单', () => {
  it('当前 registry.json 通过严格校验', () => {
    const raw = JSON.parse(readFileSync(join(ROOT, 'registry.json'), 'utf8'))
    const parsed = validateRegistry(raw)
    assert.equal(parsed.ok, true, parsed.errors.join('; '))
    assert.ok(parsed.registry)
    assert.equal(parsed.registry.plugins.length, 35) // 2026-12-25 loopforge-dsh 主桶 watchlist→tencent-lighthouse（腾讯轻量云专区，主人指令），35 条不变；同日收录 loopforge-dsh（watchlist，npm 源）后 35 条；2026-12-15 收录 dsh-sidebar-pins 与 dsh-pkill-guard（self-dev，作者自用 internal）后 32→34；2026-12-14 下架宝玉五条 dsh-claude-slides / dsh-claude-design / dsh-claude-design-system / dsh-claude-dashboard / dsh-claude-motion（主人指令撤出精选收录，继任者 dsh-open-artifact 保留）后 31 条； 1eaf44d 起 20 条；2026-10-23 dsh-mcp-tools 入 watchlist 后 21 条；2026-10-24 dsh-archive-trash 入 watchlist 后 22 条；同日 dsh-ops 入 essentials 后 23 条；2026-10-28 dsh-chatlock 入 watchlist 后 24 条；2026-10-31 dsh-provider-card 入 watchlist 后 25 条；2026-11-01 收录宝玉四件套后 29 条（沿革见 guide）；同日 dsh-guizang-design 入 guizang 后 30 条；同日 dsh-skills 入 self-dev 后 31 条；2026-11-01 dsh-chatlock 撤出（安装不可用）、dsh-pet 顶替入 watchlist，仍 31 条；2026-11-03 dsh-claude-motion 入 baoyu 后 32 条；2026-11-04 qiaomu-rss-dsh 入 watchlist（首个 github 源条目）后 33 条；2026-11-07 dsh-send-later 入 essentials（alsoCategories self-dev）后 34 条；2026-11-07 dsh-media-desk 入 cui-picks（三方）后 35 条；2026-11-07 agentero-dsh 入 cui-picks（三方）后 36 条；2026-11-10 dsh-stock-kanban 入 self-dev（coupled，首个非 scoped 自研 npm 包名）后 37 条；2026-11-15 baoyu 5 条纯 npm 化（上游 repo 消失，github/homepage 双删，条目保留）+ browser-skill-dsh-plugin 下架（上游退役插件形态）后 36 条；2026-11-18 收录 dsh-open-artifact（baoyu，npm+github 双源）后 37 条；2026-11-19 下架 dsh-chat-manager（watchlist，上游 GitHub 仓库 404）后 36 条；2026-12-14 下架宝玉五条 dsh-claude-slides / dsh-claude-design / dsh-claude-design-system / dsh-claude-dashboard / dsh-claude-motion（主人指令撤出精选收录，继任者 dsh-open-artifact 保留）后 31 条；同日新建 invest 分区（0.12.31 先发）并收录 dsh-finance（同花顺金融数据，npm+github 双源）后 32 条；dsh-stock-kanban 同日增 alsoCategories ["invest"] 次桶（条数不变）（维护台账见 docs/registry-maintenance.md）
  })
})

describe('validateRegistry：顶层结构', () => {
  it('拒绝 null / 数组 / 标量根', () => {
    for (const bad of [null, [], 'x', 42]) {
      const parsed = validateRegistry(bad)
      assert.equal(parsed.ok, false)
      assert.equal(parsed.registry, null)
    }
  })
  it('version 缺失或非 1 拒绝', () => {
    for (const v of [undefined, 2, '1', null]) {
      const parsed = validateRegistry({ version: v, plugins: [] })
      assert.equal(parsed.ok, false)
      assert.ok(parsed.errors.join().includes('version'))
    }
  })
  it('plugins 缺失或非数组拒绝', () => {
    for (const p of [undefined, {}, 'x']) {
      const parsed = validateRegistry({ version: 1, plugins: p })
      assert.equal(parsed.ok, false)
      assert.ok(parsed.errors.join().includes('plugins'))
    }
  })
  it('顶层未知字段拒绝并给出字段路径', () => {
    const parsed = validateRegistry({ version: 1, plugins: [], sources: 'x' })
    assert.equal(parsed.ok, false)
    assert.ok(parsed.errors.join().includes('sources'))
  })
})

describe('validateRegistry：条目字段', () => {
  it('合法条目通过，且输出使用 trim 后的值', () => {
    const parsed = validateRegistry(reg([entry({
      id: '  test-plugin  ',
      name: '  Padded Name  ',
      description: '  Padded desc  ',
      tags: ['  alpha  ', 'beta'],
      npm: '  test-plugin  ',
      homepage: '  https://example.com  ',
    })]))
    assert.equal(parsed.ok, true, parsed.errors.join('; '))
    const e = parsed.registry.plugins[0]
    assert.equal(e.id, 'test-plugin')
    assert.equal(e.name, 'Padded Name')
    assert.equal(e.description, 'Padded desc')
    assert.deepEqual(e.tags, ['alpha', 'beta'])
    assert.equal(e.npm, 'test-plugin')
    assert.equal(e.homepage, 'https://example.com')
  })

  it('条目未知字段拒绝并指向 plugins[i].key', () => {
    const parsed = validateRegistry(reg([entry({ extra: 1 })]))
    assert.equal(parsed.ok, false)
    assert.ok(parsed.errors.some((e) => e.includes('plugins[0].extra')))
  })

  it('descriptionEn 可选双语内容语（#105）：合法值透传产物；空串拒绝；超长拒绝', () => {
    const ok = validateRegistry(reg([entry({ descriptionEn: '  Bilingual curated entry.  ' })]))
    assert.equal(ok.ok, true, ok.errors.join('; '))
    assert.equal(ok.registry.plugins[0].descriptionEn, 'Bilingual curated entry.', 'trim 后透传')
    assert.equal(validateRegistry(reg([entry({ descriptionEn: '' })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ descriptionEn: 'a'.repeat(501) })])).ok, false)
    assert.equal(validateRegistry(reg([entry({})])).registry.plugins[0].descriptionEn, undefined, '缺席不产生键')
  })

  it('community 键恒为未知字段硬拒——curated 条目不可自带社区戳（isCommunityEntry 判据护栏，0.13.1）', () => {
    const parsed = validateRegistry(reg([entry({ community: true })]))
    assert.equal(parsed.ok, false)
    assert.ok(parsed.errors.some((e) => e.includes('plugins[0].community') && e.includes('未知字段')))
  })

  it('条目不是对象拒绝', () => {
    const parsed = validateRegistry(reg(['nope', null]))
    assert.equal(parsed.ok, false)
    assert.ok(parsed.errors.join().includes('plugins[0]'))
    assert.ok(parsed.errors.join().includes('plugins[1]'))
  })

  it('必需字段 id/name/description/category/tags/source 缺失逐一拒绝', () => {
    for (const key of ['id', 'name', 'description', 'category', 'tags', 'source']) {
      const item = entry()
      delete item[key]
      const parsed = validateRegistry(reg([item]))
      assert.equal(parsed.ok, false, `缺少 ${key} 应拒绝`)
      assert.ok(parsed.errors.join().includes(`.${key}`), `错误应包含 plugins[0].${key}`)
    }
  })

  it('name/description 超限拒绝：100/500 通过，101/501 拒绝', () => {
    assert.equal(validateRegistry(reg([entry({ name: 'a'.repeat(100) })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ name: 'a'.repeat(101) })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ description: 'a'.repeat(500) })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ description: 'a'.repeat(501) })])).ok, false)
  })

  it('id 规则：小写开头、字符集与 64 上限', () => {
    assert.equal(validateRegistry(reg([entry({ id: 'a' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ id: '1abc' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ id: 'a-b_c.d9' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ id: 'a'.repeat(64) })])).ok, true)
    for (const bad of ['Foo', 'ABC', '-abc', '.abc', '_abc', 'a b', 'a/b', 'a: b', 'a'.repeat(65), '']) {
      assert.equal(validateRegistry(reg([entry({ id: bad })])).ok, false, `id=${JSON.stringify(bad)} 应拒绝`)
    }
  })

  it('重复 id 拒绝', () => {
    const parsed = validateRegistry(reg([entry(), entry()]))
    assert.equal(parsed.ok, false)
    assert.ok(parsed.errors.join().includes('重复'))
  })

  it('category 必须在枚举内', () => {
    for (const c of CATEGORIES) assert.equal(validateRegistry(reg([entry({ category: c })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ category: 'nope' })])).ok, false)
  })

  it('tags：数组、字符串元素、非空、去重、10/30 上限', () => {
    assert.equal(validateRegistry(reg([entry({ tags: [] })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ tags: Array.from({ length: 10 }, (_, i) => `t${i}`) })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ tags: ['x'.repeat(30)] })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ tags: ['x'.repeat(31)] })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ tags: ['dup', 'dup'] })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ tags: ['ok', ''] })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ tags: ['ok', 42] })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ tags: 'nope' })])).ok, false)
  })

  it('错误条目不会被部分加载：任一条目失败 → registry 为 null', () => {
    const parsed = validateRegistry(reg([entry({ id: 'good-one' }), entry({ id: 'BAD' })]))
    assert.equal(parsed.ok, false)
    assert.equal(parsed.registry, null)
  })
})

describe('validateRegistry：source 联动与 npm/GitHub 名称', () => {
  it('source=npm 必须带合法 npm 名；github 名可作元数据', () => {
    assert.equal(validateRegistry(reg([entry({ npm: undefined })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ npm: '' })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ source: 'github', npm: undefined, github: 'iasiv5/dsh-m' })])).ok, true)
  })

  it('source=github 必须带合法 owner/repo；npm 名可作元数据', () => {
    const base = { source: 'github', npm: undefined }
    assert.equal(validateRegistry(reg([entry({ ...base, github: 'iasiv5/dsh-m' })])).ok, true)
    for (const bad of [undefined, '', 'owner', 'owner/', '/repo', 'ow ner/repo', 'owner/repo/x']) {
      assert.equal(validateRegistry(reg([entry({ ...base, github: bad })])).ok, false, `github=${JSON.stringify(bad)} 应拒绝`)
    }
  })

  it('npm 名：scoped/unscoped 合法边界与 214 上限', () => {
    assert.equal(validateRegistry(reg([entry({ npm: 'a' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ npm: 'a0._~b' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ npm: '@inventec/dsh-copilot-auth' })])).ok, true)
    const scoped214 = `@${'a'.repeat(105)}/${'b'.repeat(107)}`
    assert.equal(scoped214.length, 214)
    assert.equal(validateRegistry(reg([entry({ npm: scoped214 })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ npm: `${scoped214}c` })])).ok, false)
    for (const bad of ['Dsh-Skins', 'dsh skins', 'dsh@1.2.3', 'https://registry.npmjs.org/x', 'dsh/skins', '@Scope/x', '@scope/', '-lead', '.dot', '_u', 'a^b']) {
      assert.equal(validateRegistry(reg([entry({ npm: bad })])).ok, false, `npm=${JSON.stringify(bad)} 应拒绝`)
    }
  })

  it('GitHub owner ≤39、repo ≤100、整体 ≤140', () => {
    assert.equal(validateRegistry(reg([entry({ source: 'github', npm: undefined, github: `${'a'.repeat(39)}/${'b'.repeat(100)}` })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ source: 'github', npm: undefined, github: `${'a'.repeat(40)}/${'b'.repeat(100)}` })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ source: 'github', npm: undefined, github: `${'a'.repeat(39)}/${'b'.repeat(101)}` })])).ok, false)
    assert.equal(validateRegistry(reg([entry({ source: 'github', npm: undefined, github: 'iasiv5/DSH-M' })])).ok, true)
  })

  it('source 值只允许 npm/github', () => {
    for (const bad of [undefined, '', 'git', 'npm ', 'NPM']) {
      assert.equal(validateRegistry(reg([entry({ source: bad })])).ok, false, `source=${JSON.stringify(bad)} 应拒绝`)
    }
  })
})

describe('validateRegistry：homepage/icon URL', () => {
  it('只接受无 userinfo 的 HTTPS，≤2,048 字符', () => {
    assert.equal(validateRegistry(reg([entry({ homepage: 'https://example.com' })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ icon: 'https://example.com/i.png' })])).ok, true)
    for (const bad of [
      'http://example.com',
      'ftp://example.com/i.png',
      'javascript:alert(1)',
      'https://user:pass@example.com',
      'https://u@example.com',
      `https://example.com/${'a'.repeat(2049)}`,
      'https://example.com/a\nb',
      'not a url',
    ]) {
      assert.equal(validateRegistry(reg([entry({ homepage: bad })])).ok, false, `homepage=${JSON.stringify(bad.slice(0, 30))} 应拒绝`)
    }
  })

  it('2,048 字符恰好通过，2,049 拒绝', () => {
    const base = 'https://example.com/'
    assert.equal(validateRegistry(reg([entry({ homepage: base + 'a'.repeat(2048 - base.length) })])).ok, true)
    assert.equal(validateRegistry(reg([entry({ homepage: base + 'a'.repeat(2049 - base.length) })])).ok, false)
  })
})

describe('validateRegistry：容量边界', () => {
  it('1,000 条通过，1,001 条拒绝且不截断', () => {
    const thousand = Array.from({ length: 1000 }, (_, i) => entry({ id: `p-${i}`, npm: `pkg-${i}` }))
    const okParsed = validateRegistry(reg(thousand))
    assert.equal(okParsed.ok, true, okParsed.errors.slice(0, 3).join('; '))
    assert.equal(okParsed.registry.plugins.length, 1000)
    const tooMany = validateRegistry(reg([...thousand, entry({ id: 'p-1000', npm: 'pkg-1000' })]))
    assert.equal(tooMany.ok, false)
    assert.equal(tooMany.registry, null)
    assert.ok(tooMany.errors.join().includes('1000'))
  })
})

describe('parseRegistryAddress', () => {
  it('空 / undefined → default', () => {
    for (const raw of [undefined, '', '   ']) {
      const addr = parseRegistryAddress(raw)
      assert.equal(addr.kind, 'default')
      assert.equal(addr.normalized, '')
      assert.equal(addr.cacheKey, 'default')
    }
  })

  it('HTTPS URL：trim、去 fragment、保留 query', () => {
    const addr = parseRegistryAddress('  https://Example.com/r.json?ref=main#frag  ')
    assert.equal(addr.kind, 'url')
    assert.equal(addr.normalized, 'https://example.com/r.json?ref=main')
    assert.ok(!addr.normalized.includes('#'))
  })

  it('cacheKey 稳定、可区分且文件系统安全', () => {
    const a = parseRegistryAddress('https://example.com/a.json')
    const b = parseRegistryAddress('https://example.com/a.json')
    const c = parseRegistryAddress('https://example.com/b.json')
    assert.equal(a.cacheKey, b.cacheKey)
    assert.notEqual(a.cacheKey, c.cacheKey)
    for (const key of [a.cacheKey, c.cacheKey]) {
      assert.match(key, /^[A-Za-z0-9._-]+$/)
    }
    const f1 = parseRegistryAddress('/tmp/a.json')
    const f2 = parseRegistryAddress('file:///tmp/a.json')
    assert.equal(f1.cacheKey, f2.cacheKey)
  })

  it('loopback HTTP 允许，非 loopback HTTP 拒绝', () => {
    assert.equal(parseRegistryAddress('http://127.0.0.1:8080/r.json').kind, 'url')
    assert.equal(parseRegistryAddress('http://localhost/r.json').kind, 'url')
    assert.equal(parseRegistryAddress('http://[::1]/r.json').kind, 'url')
    for (const bad of ['http://192.168.1.5/r.json', 'http://example.com/r.json', 'http://0.0.0.0/r.json']) {
      assert.throws(() => parseRegistryAddress(bad))
    }
  })

  it('非 HTTPS/HTTP 协议拒绝', () => {
    for (const bad of ['ftp://example.com/r.json', 'javascript:alert(1)', 'data:text/plain,x']) {
      assert.throws(() => parseRegistryAddress(bad), `协议 ${bad} 应拒绝`)
    }
    if (process.platform === 'win32') {
      // Windows 上 'C:\...' 是合法的本地文件路径（盘符），不归属「协议」判定
      assert.equal(parseRegistryAddress('C:\\Users\\r.json').kind, 'file')
    } else {
      // POSIX 上没有盘符概念，'C:' 只能按未知协议拒绝
      assert.throws(() => parseRegistryAddress('C:\\Users\\r.json'), 'POSIX 上 C: 应视为未知协议拒绝')
    }
  })

  it('userinfo 拒绝', () => {
    for (const bad of ['https://user:pass@example.com/r.json', 'https://u@example.com/r.json']) {
      assert.throws(() => parseRegistryAddress(bad))
    }
  })

  it('已知凭据 query key 拒绝，普通 query 保留', () => {
    for (const key of ['token', 'access_token', 'api_key', 'password', 'secret', 'Token', 'API_KEY']) {
      assert.throws(() => parseRegistryAddress(`https://example.com/r.json?${key}=x`), `凭据 query ${key} 应拒绝`)
    }
    const addr = parseRegistryAddress('https://example.com/r.json?ref=main&mirror=1')
    assert.ok(addr.normalized.includes('ref=main'))
  })

  it('控制字符拒绝（外层空白先被 trim，不视为控制字符）', () => {
    assert.throws(() => parseRegistryAddress('ht\u0002tps://example.com/r.json'))
    assert.throws(() => parseRegistryAddress('https://exa\u0000mple.com/r.json'))
    assert.throws(() => parseRegistryAddress('/tmp/r.jso\u0000n'))
    assert.equal(parseRegistryAddress('https://example.com/r.json\n').kind, 'url')
  })

  it('本地绝对路径与 file:// 都解析为 file', () => {
    // normalized 是平台原生 normalize 结果（Windows 为 \），断言用同一输入的 normalize 对齐
    const a = parseRegistryAddress('/home/user/r.json')
    assert.equal(a.kind, 'file')
    assert.equal(a.normalized, normalize('/home/user/r.json'))
    const b = parseRegistryAddress('file:///home/user/r.json')
    assert.equal(b.kind, 'file')
    assert.equal(b.normalized, normalize('/home/user/r.json'))
    const c = parseRegistryAddress('/home/user/../user/./r.json')
    assert.equal(c.normalized, normalize('/home/user/r.json'))
    const d = parseRegistryAddress('file:///home/u%20ser/r.json')
    assert.equal(d.normalized, normalize('/home/u ser/r.json'))
  })

  it('file URL 携带 host、相对路径、目录路径、空路径拒绝', () => {
    for (const bad of [
      'file://host/path/r.json',
      'registry.json',
      './r.json',
      '~/r.json',
      'file://',
      'file:///',
      'file:///home/user/',
      '/home/user/',
      'home/r.json',
    ]) {
      assert.throws(() => parseRegistryAddress(bad), `地址 ${bad} 应拒绝`)
    }
  })

  it('file://localhost 按 WHATWG 归一化为空 host，等同 file:///', () => {
    const addr = parseRegistryAddress('file://localhost/home/r.json')
    assert.equal(addr.kind, 'file')
    assert.equal(addr.normalized, normalize('/home/r.json'))
  })
})

describe('registrySummary', () => {
  it('只返回 isDefault/status/stale', () => {
    const summary = registrySummary({
      configuredAddress: '',
      activeAddress: null,
      source: 'default-cache',
      status: 'stale',
      isDefault: true,
      stale: true,
      fetchedAt: '2026-09-04T00:00:00.000Z',
      errors: [],
      count: 10,
      registry: { version: 1, plugins: [] },
    })
    assert.deepEqual(summary, { isDefault: true, status: 'stale', stale: true })
  })
})

// ---------- Task 2：loader、本地 fd 读取与分源 cache ----------

let cacheRoot = ''
function setCacheDir() {
  cacheRoot = mkdtempSync(join(tmpdir(), 'dshm-reg-'))
  process.env.DSHM_CACHE_DIR = cacheRoot
}
function nsDir(ns) {
  return join(cacheRoot, ns)
}
function cacheFile(ns, key) {
  return join(nsDir(ns), `${key}.json`)
}
function writeCacheFixture(ns, key, registry, extra = {}) {
  mkdirSync(nsDir(ns), { recursive: true })
  writeFileSync(cacheFile(ns, key), JSON.stringify({
    version: 2,
    namespace: ns,
    cacheKey: key,
    configuredAddress: extra.configuredAddress ?? '',
    activeAddress: extra.activeAddress ?? null,
    source: extra.source ?? 'custom-url',
    fetchedAt: extra.fetchedAt ?? new Date().toISOString(),
    registry,
  }, null, 2))
}
function writeLocalRegistry(file, plugins) {
  writeFileSync(file, JSON.stringify({ version: 1, plugins }, null, 2))
  return file
}
function localEntry(i) {
  return entry({ id: `local-${i}`, npm: `local-pkg-${i}` })
}

async function startRegistryServer() {
  const hits = { count: 0 }
  const server = createServer((req, res) => {
    hits.count += 1
    const u = req.url || '/'
    if (u === '/a.json' || u === '/b.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reg([localEntry(u === '/a.json' ? 1 : 2)])))
    } else {
      res.writeHead(500)
      res.end()
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() || { port: 0 }).port
  return {
    port,
    hits,
    url: (p) => `http://127.0.0.1:${port}${p}`,
    close: () =>
      new Promise((r) => {
        // 先断掉 keep-alive 连接，确保 close 之后新请求确实失败
        server.closeAllConnections()
        server.close(() => r())
      }),
  }
}

async function getDeadPort() {
  const server = createServer()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() || { port: 0 }).port
  await new Promise((r) => server.close(r))
  return port
}

let server
beforeEach(() => {
  setCacheDir()
})
afterEach(async () => {
  if (server) {
    await server.close()
    server = undefined
  }
  delete process.env.DSHM_CACHE_DIR
  if (cacheRoot) rmSync(cacheRoot, { recursive: true, force: true })
})

describe('Task 2：本地文件加载', () => {
  it('绝对路径与 file:// 都加载为 custom-file', async () => {
    const file = writeLocalRegistry(join(cacheRoot, 'local.json'), [localEntry(1), localEntry(2)])
    const loaded = await loadRegistry({ registryUrl: file }, { scope: SCOPE,  force: true })
    assert.equal(loaded.status, 'ready')
    assert.equal(loaded.source, 'custom-file')
    assert.equal(loaded.isDefault, false)
    assert.equal(loaded.count, 2)
    assert.equal(loaded.activeAddress, file)

    const viaUrl = await loadRegistry({ registryUrl: `file://${file}` }, { scope: SCOPE, force: true })
    assert.equal(viaUrl.status, 'ready')
    assert.equal(viaUrl.source, 'custom-file')
    assert.equal(parseRegistryAddress(file).cacheKey, parseRegistryAddress(`file://${file}`).cacheKey)
  })

  it('非法/缺失 custom 文件返回空 registry + unavailable，不出现官方条目', async () => {
    const bad = join(cacheRoot, 'bad.json')
    writeFileSync(bad, JSON.stringify({ version: 1, plugins: [entry({ oops: true })] }))
    for (const url of [bad, join(cacheRoot, 'missing.json')]) {
      const loaded = await loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })
      assert.equal(loaded.status, 'unavailable')
      assert.equal(loaded.source, 'custom-unavailable')
      assert.equal(loaded.registry.plugins.length, 0)
      assert.ok(loaded.errors.length > 0)
    }
  })

  it('2 MiB 精确通过、2 MiB+1 拒绝（本地文件）', async () => {
    // 700 条接近上限的条目（homepage 2020 字符 + description 500）→ 略低于 2 MiB，
    // 差额用合法 JSON 空白精确补齐到 MAX_REGISTRY_BYTES
    const plugins = Array.from({ length: 700 }, (_, i) => entry({
      id: `pad-${i}`,
      npm: `pad-pkg-${i}`,
      name: 'n'.repeat(100),
      description: 'x'.repeat(500),
      homepage: `https://example.com/${'a'.repeat(2000)}`,
    }))
    const base = JSON.stringify({ version: 1, plugins }, null, 2)
    const deficit = MAX_REGISTRY_BYTES - Buffer.byteLength(base, 'utf8')
    assert.ok(deficit > 0, `基础文档应低于 2 MiB，实际超出 ${-deficit}`)
    const text = base.slice(0, base.lastIndexOf('}')) + ' '.repeat(deficit) + '}'
    assert.equal(Buffer.byteLength(text, 'utf8'), MAX_REGISTRY_BYTES)
    const file = join(cacheRoot, 'exact.json')
    writeFileSync(file, text)
    const okParsed = validateRegistry(JSON.parse(text))
    assert.equal(okParsed.ok, true, okParsed.errors.slice(0, 2).join('; '))
    const okLoaded = await loadRegistry({ registryUrl: file }, { scope: SCOPE,  force: true })
    assert.equal(okLoaded.status, 'ready', okLoaded.errors.join('; '))

    // +1 拒绝：换一个路径（不同 cacheKey），避免回退到上一案例的合法 cache
    const bigFile = join(cacheRoot, 'exact-plus.json')
    writeFileSync(bigFile, text + ' ')
    const tooBig = await loadRegistry({ registryUrl: bigFile }, { scope: SCOPE,  force: true })
    assert.equal(tooBig.status, 'unavailable')
    assert.ok(tooBig.errors.join().includes('上限'))
  })

  it('stat 后文件增长被 fd 复核拒绝（可控 fixture）', async () => {
    const file = join(cacheRoot, 'grow.json')
    writeFileSync(file, 'x'.repeat(MAX_REGISTRY_BYTES - 5))
    await assert.rejects(
      () => readRegistryFile(file, { afterStat: () => { writeFileSync(file, 'x'.repeat(MAX_REGISTRY_BYTES + 5)) } }),
      (err) => /上限|超过/.test(err instanceof Error ? err.message : String(err)),
    )
  })
})

describe('Task 2：远程加载与 cache 回退', () => {
  it('loopback HTTP registry 可加载，记录最终 URL', async () => {
    server = await startRegistryServer()
    const loaded = await loadRegistry({ registryUrl: server.url('/a.json') }, { scope: SCOPE,  force: true })
    assert.equal(loaded.status, 'ready')
    assert.equal(loaded.source, 'custom-url')
    assert.equal(loaded.activeAddress, server.url('/a.json'))
    assert.equal(loaded.count, 1)
  })

  it('custom 失败回退同源 cache（stale），无 cache 才 unavailable', async () => {
    server = await startRegistryServer()
    const url = server.url('/a.json')
    const first = await loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })
    assert.equal(first.status, 'ready')
    await server.close()

    const stale = await loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })
    assert.equal(stale.status, 'stale')
    assert.equal(stale.source, 'custom-cache')
    assert.equal(stale.count, 1)

    const deadPort = await getDeadPort()
    const fresh = await loadRegistry({ registryUrl: `http://127.0.0.1:${deadPort}/a.json` }, { scope: SCOPE, force: true })
    assert.equal(fresh.status, 'unavailable')
    assert.equal(fresh.registry.plugins.length, 0)
  })

  // 0.9.9 提示收敛：default 双线路上后续线路成功 = 先行失败已自愈，errors 不再上屏
  // （「生效来源」行已标注当前线路）；全线路失败落 cache/bundled 时 errors 照常保留。
  it('default 双线路：主线路失败、备用成功 → 备用生效且 errors 不携带已自愈失败', async () => {
    server = await startRegistryServer()
    const loaded = await loadRegistry({}, { scope: SCOPE, 
      force: true,
      defaultRoutes: [
        { source: 'default-raw', url: server.url('/raw-404') },
        { source: 'default-jsdelivr', url: server.url('/a.json') },
      ],
    })
    assert.equal(loaded.status, 'ready')
    assert.equal(loaded.source, 'default-jsdelivr')
    assert.equal(loaded.count, 1)
    assert.deepEqual(loaded.errors, [], '已自愈的主线路失败不得作为 error 上屏')
  })

  it('default 全线路失败 → errors 保留（落 cache/bundled 才是需要行动的信号）', async () => {
    const deadPort = await getDeadPort()
    const loaded = await loadRegistry({}, { scope: SCOPE,
      force: true,
      defaultRoutes: [
        { source: 'default-raw', url: `http://127.0.0.1:${deadPort}/a.json` },
        { source: 'default-jsdelivr', url: `http://127.0.0.1:${deadPort}/b.json` },
      ],
    })
    assert.ok(['stale', 'unavailable'].includes(loaded.status))
    assert.equal(loaded.errors.length, 2, '两条线路的失败都应保留')
  })

  it('force 绕过 TTL，普通读取遵循 cacheTtlMin', async () => {
    server = await startRegistryServer()
    const url = server.url('/a.json')
    await loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })
    assert.equal(server.hits.count, 1)
    const cached = await loadRegistry({ registryUrl: url, cacheTtlMin: 60 }, { scope: SCOPE })
    assert.equal(cached.status, 'stale')
    assert.equal(server.hits.count, 1, 'TTL 内不应发起网络请求')
    await loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })
    assert.equal(server.hits.count, 2)
  })

  it('candidate 只写候选 cache，绝不 prune 旧 source', async () => {
    server = await startRegistryServer()
    const oldAddr = parseRegistryAddress(server.url('/b.json'))
    writeCacheFixture('host', oldAddr.cacheKey, reg([localEntry(9)]), { configuredAddress: oldAddr.normalized })
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(8)]), { source: 'default-cache' })

    const candidate = await loadRegistryCandidate({ registryUrl: server.url('/a.json') }, { scope: SCOPE })
    assert.equal(candidate.status, 'ready')
    assert.equal(candidate.source, 'custom-url')
    assert.ok(existsSync(cacheFile('host', oldAddr.cacheKey)), 'candidate 不得删除旧 source cache')
    assert.ok(existsSync(cacheFile('host', defAddr.cacheKey)), 'candidate 不得删除 default cache')
    const newAddr = parseRegistryAddress(server.url('/a.json'))
    assert.ok(existsSync(cacheFile('host', newAddr.cacheKey)), '候选 cache 已写入')
  })

  it('commitActiveSource 之后才清理旧 source，并写入 accepted metadata', async () => {
    server = await startRegistryServer()
    const aAddr = parseRegistryAddress(server.url('/a.json'))
    const bAddr = parseRegistryAddress(server.url('/b.json'))
    writeCacheFixture('host', aAddr.cacheKey, reg([localEntry(1)]), { configuredAddress: aAddr.normalized })
    // B 曾作为候选加载成功过 → 已有候选 cache
    writeCacheFixture('host', bAddr.cacheKey, reg([localEntry(2)]), { configuredAddress: bAddr.normalized })
    const result = await commitActiveSource(bAddr, 'host', SCOPE)
    assert.equal(result.metadataCommitted, true)
    assert.equal(result.pruned, true)
    assert.equal(result.warning, null)
    assert.ok(!existsSync(cacheFile('host', aAddr.cacheKey)), '旧 custom cache 应被清理')
    assert.ok(existsSync(cacheFile('host', bAddr.cacheKey)), '当前 cache 保留')
    const meta = JSON.parse(readFileSync(join(nsDir('host'), 'active-source.json'), 'utf8'))
    assert.equal(meta.version, 1)
    assert.equal(meta.configuredAddress, bAddr.normalized)
    assert.equal(meta.cacheKey, bAddr.cacheKey)
  })

  it('切回已被清理的 A 离线返回 unavailable', async () => {
    server = await startRegistryServer()
    const aUrl = server.url('/a.json')
    const aAddr = parseRegistryAddress(aUrl)
    writeCacheFixture('host', aAddr.cacheKey, reg([localEntry(1)]))
    await commitActiveSource(parseRegistryAddress(server.url('/b.json')), 'host', SCOPE)
    assert.ok(!existsSync(cacheFile('host', aAddr.cacheKey)))
    await server.close()
    const loaded = await loadRegistry({ registryUrl: aUrl }, { scope: SCOPE,  force: true })
    assert.equal(loaded.status, 'unavailable')
    assert.equal(loaded.source, 'custom-unavailable')
  })

  it('CLI namespace 与 Host namespace 互不删除', async () => {
    server = await startRegistryServer()
    const aAddr = parseRegistryAddress(server.url('/a.json'))
    writeCacheFixture('host', aAddr.cacheKey, reg([localEntry(1)]))
    writeCacheFixture('cli', aAddr.cacheKey, reg([localEntry(1)]))

    const cliLoad = await loadRegistry({ registryUrl: server.url('/b.json') }, { scope: { profile: { name: 'web', kind: 'web', dir: '/tmp/profile', source: 'fallback' }, namespace: 'cli' }, force: true })
    assert.equal(cliLoad.status, 'ready')
    assert.ok(existsSync(cacheFile('host', aAddr.cacheKey)), 'host namespace 的 A cache 不得被 CLI 读取删除')
    assert.ok(!existsSync(cacheFile('cli', aAddr.cacheKey)), 'cli namespace 的旧 cache 被清理')
    assert.ok(!existsSync(join(nsDir('cli'), 'active-source.json')), 'cli namespace 不写 accepted metadata')
  })

  it('default 与 custom cache 不串用；旧单文件 cache 与损坏 cache 被忽略', async () => {
    // 旧单文件 cache 写在 cacheDir() 根，新 loader 不读它
    mkdirSync(cacheRoot, { recursive: true })
    writeFileSync(join(cacheRoot, 'registry.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'raw', registry: reg([localEntry(1)]) }))
    const deadPort = await getDeadPort()
    const loaded = await loadRegistry({ registryUrl: `http://127.0.0.1:${deadPort}/a.json` }, { scope: SCOPE, force: true })
    assert.equal(loaded.status, 'unavailable')
    assert.equal(loaded.source, 'custom-unavailable')

    // 损坏 cache 忽略
    const deadAddr = parseRegistryAddress(`http://127.0.0.1:${deadPort}/a.json`)
    mkdirSync(nsDir('host'), { recursive: true })
    writeFileSync(cacheFile('host', deadAddr.cacheKey), '{broken json')
    const corrupt = await loadRegistry({ registryUrl: deadAddr.normalized }, { scope: SCOPE,  force: true })
    assert.equal(corrupt.status, 'unavailable')

    // default TTL 命中走 default cache，不产生 custom cache
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(7)]), { source: 'default-cache' })
    const defLoaded = await loadRegistry({ cacheTtlMin: 60 }, { scope: SCOPE })
    assert.equal(defLoaded.status, 'stale')
    assert.equal(defLoaded.source, 'default-cache')
    assert.equal(defLoaded.isDefault, true)
    assert.equal(defLoaded.count, 1)
  })

  it('错误 namespace 的 cache 不串读', async () => {
    const deadPort = await getDeadPort()
    const addr = parseRegistryAddress(`http://127.0.0.1:${deadPort}/a.json`)
    writeCacheFixture('cli', addr.cacheKey, reg([localEntry(1)]))
    const loaded = await loadRegistry({ registryUrl: addr.normalized }, { scope: SCOPE,  force: true, namespace: 'host' })
    assert.equal(loaded.status, 'unavailable')
  })

  it('cache 目标为 symlink 时拒绝写入，加载本身成功', async (t) => {
    server = await startRegistryServer()
    const addr = parseRegistryAddress(server.url('/a.json'))
    mkdirSync(nsDir('host'), { recursive: true })
    const target = join(cacheRoot, 'symlink-target.json')
    writeFileSync(target, 'KEEP')
    try {
      symlinkSync(target, cacheFile('host', addr.cacheKey))
    } catch (err) {
      if (err?.code === 'EPERM') return t.skip('当前环境无符号链接权限（Windows 未开开发者模式/非管理员）')
      throw err
    }
    const loaded = await loadRegistry({ registryUrl: server.url('/a.json') }, { scope: SCOPE,  force: true })
    assert.equal(loaded.status, 'ready')
    assert.ok(existsSync(target))
    assert.equal(readFileSync(target, 'utf8'), 'KEEP')
  })

  it('并发写同一 cache key 不产生半写 JSON', async () => {
    server = await startRegistryServer()
    const url = server.url('/a.json')
    const results = await Promise.all(Array.from({ length: 10 }, () => loadRegistry({ registryUrl: url }, { scope: SCOPE,  force: true })))
    assert.ok(results.every((r) => r.status === 'ready'))
    const addr = parseRegistryAddress(url)
    const raw = JSON.parse(readFileSync(cacheFile('host', addr.cacheKey), 'utf8'))
    assert.equal(raw.version, 2)
    assert.equal(raw.registry.plugins.length, 1)
  })

  it('commitActiveSource metadata 失败 → 不 prune、返回 warning、旧 cache 保留', async () => {
    const aAddr = parseRegistryAddress('https://example.com/a.json')
    const bAddr = parseRegistryAddress('https://example.com/b.json')
    writeCacheFixture('host', aAddr.cacheKey, reg([localEntry(1)]))
    // active-source.json 变成目录 → metadata rename 失败
    mkdirSync(nsDir('host'), { recursive: true })
    mkdirSync(join(nsDir('host'), 'active-source.json'), { recursive: true })
    const result = await commitActiveSource(bAddr, 'host', SCOPE)
    assert.equal(result.metadataCommitted, false)
    assert.equal(result.pruned, false)
    assert.ok(result.warning)
    assert.ok(existsSync(cacheFile('host', aAddr.cacheKey)), 'metadata 失败不得 prune')
  })

  it('commitActiveSource prune 失败 → metadata 有效、返回 warning', async () => {
    const aAddr = parseRegistryAddress('https://example.com/a.json')
    const bAddr = parseRegistryAddress('https://example.com/b.json')
    writeCacheFixture('host', aAddr.cacheKey, reg([localEntry(1)]))
    mkdirSync(nsDir('host'), { recursive: true })
    // 不可删除的占位目录（.json 后缀目录）让 prune 失败
    mkdirSync(join(nsDir('host'), 'zz-blocker.json'), { recursive: true })
    mkdirSync(join(nsDir('host'), 'zz-blocker.json', 'inner'))
    const result = await commitActiveSource(bAddr, 'host', SCOPE)
    assert.equal(result.metadataCommitted, true)
    assert.equal(result.pruned, false)
    assert.ok(result.warning)
  })

  it('恢复默认的 commit 会清理 custom cache、保留 default cache', async () => {
    const customAddr = parseRegistryAddress('https://example.com/a.json')
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', customAddr.cacheKey, reg([localEntry(1)]))
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(2)]), { source: 'default-cache' })
    const result = await commitActiveSource(defAddr, 'host', SCOPE)
    assert.equal(result.metadataCommitted, true)
    assert.equal(result.pruned, true)
    assert.ok(!existsSync(cacheFile('host', customAddr.cacheKey)))
    assert.ok(existsSync(cacheFile('host', defAddr.cacheKey)))
    const meta = JSON.parse(readFileSync(join(nsDir('host'), 'active-source.json'), 'utf8'))
    assert.equal(meta.configuredAddress, '')
  })

  it('loadDefaultRegistry 走 default cache（TTL 内不联网）且从不 prune', async () => {
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(5)]), { source: 'default-cache' })
    const customAddr = parseRegistryAddress('https://example.com/a.json')
    writeCacheFixture('host', customAddr.cacheKey, reg([localEntry(6)]))
    const loaded = await loadDefaultRegistry({ cacheTtlMin: 60 }, { scope: SCOPE })
    assert.equal(loaded.source, 'default-cache')
    assert.ok(existsSync(cacheFile('host', customAddr.cacheKey)), 'loadDefaultRegistry 不做 prune')
    await rm(cacheFile('host', defAddr.cacheKey))
  })
})

describe('verified 字段（0.4.0 Task 19）', () => {
  const base = { id: 'x', name: 'X', description: 'd', category: 'essentials', tags: [], source: 'npm', npm: 'x-pkg' }
  it('精确 semver 数组通过并回传', () => {
    const r = validateRegistry({ version: 1, plugins: [{ ...base, verified: ['0.1.7-rc.2', '0.1.5-rc.1'] }] })
    assert.equal(r.ok, true)
    assert.deepEqual(r.registry.plugins[0].verified, ['0.1.7-rc.2', '0.1.5-rc.1'])
  })
  it('range / 前缀 / 非数组 / 空白项 / 重复项拒绝', () => {
    for (const verified of [['>=0.1.5'], ['v0.1.5'], '0.1.5', ['  '], ['0.1.5', '0.1.5']]) {
      const r = validateRegistry({ version: 1, plugins: [{ ...base, verified }] })
      assert.equal(r.ok, false, JSON.stringify(verified))
      assert.ok(r.errors.some((e) => e.includes('verified')), JSON.stringify(verified))
    }
  })
  it('字段缺省合法（可选）', () => {
    const r = validateRegistry({ version: 1, plugins: [{ ...base }] })
    assert.equal(r.ok, true)
    assert.equal(r.registry.plugins[0].verified, undefined)
  })
})

describe('verifiedPollution（know-how 022：verified 只记 DSH 运行时版本）', () => {
  const quotaWatchVersions = ['0.0.17', '0.0.18', '0.1.0', '0.1.19', '0.1.21']
  it('verified 混入插件自身版本 → 报告污染项（历史实证：quota-watch 曾混入 0.1.0）', () => {
    assert.deepEqual(verifiedPollution(['0.1.7-rc.2', '0.1.0'], quotaWatchVersions), ['0.1.0'])
    assert.deepEqual(verifiedPollution(['0.1.0'], quotaWatchVersions), ['0.1.0'])
  })
  it('DSH 运行时版本与插件版本线不相交 → 空数组', () => {
    assert.deepEqual(verifiedPollution(['0.1.7-rc.2', '0.2.0-rc.2'], quotaWatchVersions), [])
  })
  it('verified 缺省 / 空数组 → 空', () => {
    assert.deepEqual(verifiedPollution(undefined, quotaWatchVersions), [])
    assert.deepEqual(verifiedPollution([], quotaWatchVersions), [])
  })
})

// 自带 base fixture（不依赖其他 describe 的作用域；字段为最小合法条目）
const base = { id: 'test-plugin', name: 'Test Plugin', description: '测试条目', category: 'self-dev', tags: ['测试'], source: 'npm', npm: 'test-plugin' }

describe('audience/decoupled 字段（自研元数据 v1.1，2026-10-05）', () => {
  it('decoupled: true 合法且透传', () => {
    const r = validateRegistry({ version: 1, plugins: [{ ...base, decoupled: true }] })
    assert.equal(r.ok, true)
    assert.equal(r.registry.plugins[0].decoupled, true)
  })
  it('decoupled 非 true 值（false / "true"）拒绝', () => {
    for (const decoupled of [false, 'true', 1]) {
      const r = validateRegistry({ version: 1, plugins: [{ ...base, decoupled }] })
      assert.equal(r.ok, false, JSON.stringify(decoupled))
      assert.ok(r.errors.some((e) => e.includes('decoupled')), JSON.stringify(decoupled))
    }
  })
  it('audience internal/public 合法；缺省不产生键', () => {
    const r1 = validateRegistry({ version: 1, plugins: [{ ...base, audience: 'internal' }] })
    assert.equal(r1.ok, true)
    assert.equal(r1.registry.plugins[0].audience, 'internal')
    const r2 = validateRegistry({ version: 1, plugins: [{ ...base, audience: 'public' }] })
    assert.equal(r2.ok, true)
    assert.equal(r2.registry.plugins[0].audience, undefined)
    const r3 = validateRegistry({ version: 1, plugins: [{ ...base }] })
    assert.equal(r3.ok, true)
    assert.equal(r3.registry.plugins[0].audience, undefined)
    assert.equal(r3.registry.plugins[0].decoupled, undefined)
  })
  it('audience 非法值（team 未开放 / 大写 / 其他字符串）拒绝', () => {
    for (const audience of ['team', 'Public', 'self']) {
      const r = validateRegistry({ version: 1, plugins: [{ ...base, audience }] })
      assert.equal(r.ok, false, JSON.stringify(audience))
      assert.ok(r.errors.some((e) => e.includes('audience')), JSON.stringify(audience))
    }
  })
  it('decoupled 与 verified 同存 → error（语义互斥）', () => {
    const r = validateRegistry({ version: 1, plugins: [{ ...base, decoupled: true, verified: ['0.2.0-rc.2'] }] })
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('decoupled') && e.includes('verified')))
  })
})

// ---------- M2 Task 4：loadRegistryCandidate 全失败 → errors 三要素 ----------

describe('M2 Task 4：registry 全失败三要素文案', () => {
  it('② 默认链全失败 → errors 含 label/代价段/「可稍后重试」三要素', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dshm-fail3-'))
    process.env.DSHM_CACHE_DIR = join(dir, 'cache')
    try {
      const dead = createServer()
      await new Promise((r) => dead.listen(0, '127.0.0.1', r))
      const port = dead.address().port
      await new Promise((r) => dead.close(r))
      const candidate = await loadRegistryCandidate({ registryUrl: `http://127.0.0.1:${port}/registry.json` }, { scope: SCOPE })
      assert.equal(candidate.status, 'unavailable')
      assert.ok(candidate.errors.length > 0)
      const joined = candidate.errors.join('\n')
      assert.ok(joined.includes('失败：'), '要素一：发生了什么')
      assert.ok(joined.includes('；可稍后重试或检查网络后重试'), '要素三：现在怎么办')
    } finally {
      delete process.env.DSHM_CACHE_DIR
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ---------- 0.9.0 双 profile：缓存隔离（plan Task 2） ----------

describe('0.9.0 双 profile：cacheRoot 与缓存段隔离', () => {
  it('cacheRoot：web 恒等旧 cacheDir；非 web 加 <root>/<profile> 段（DSHM_CACHE_DIR 在位）', async () => {
    const { cacheRoot: cacheRootOf, cacheDir } = await import('../lib/core/env.js')
    // base 是原样透传值（POSIX 风格字符串在 Windows 上也原样返回）；desktop 段用 join 对齐平台分隔符
    const base = '/tmp/dshm-cache-isolation'
    process.env.DSHM_CACHE_DIR = base
    try {
      assert.equal(cacheRootOf('web'), base)
      assert.equal(cacheDir(), base)
      assert.equal(cacheRootOf('desktop'), join(base, 'desktop'))
    } finally {
      delete process.env.DSHM_CACHE_DIR
    }
  })

  it('cacheRoot：DSHM_CACHE_DIR 缺席时 web=旧推导路径、desktop 加段（纯计算，不触 fs）', async () => {
    const { cacheRoot: cacheRootOf, cacheDir, dshHome } = await import('../lib/core/env.js')
    delete process.env.DSHM_CACHE_DIR
    const base = join(dshHome(), 'dshm', 'cache')
    assert.equal(cacheDir(), base)
    assert.equal(cacheRootOf('desktop'), join(base, 'desktop'))
  })

  it('陷阱 #18 钉例：显式 web scope 的缓存文件路径与旧缺省形态逐字节同（cacheRoot(\'web\')/host/<key>.json）', async () => {
    const file = writeLocalRegistry(join(tmpdir(), `dshm-trap18-${Date.now()}.json`), [entry()])
    try {
      const addr = parseRegistryAddress(`file://${file}`)
      const loaded = await loadRegistry({ registryUrl: file }, { scope: makeScope('/any/dir', { profile: 'web', namespace: 'host' }), force: true })
      assert.equal(loaded.status, 'ready')
      const expected = join(cacheRoot, 'host', `${addr.cacheKey}.json`)
      assert.ok(existsSync(expected), `显式 web scope 落盘路径必须等于旧缺省形态 ${expected}（nsDir 键无漂移）`)
    } finally {
      rmSync(file, { force: true })
    }
  })

  it('commitActiveSource(addr, host, desktop)：metadata 落 desktop 段，web 路径零写入', async () => {
    const address = parseRegistryAddress('https://example.test/registry.json')
    const res = await commitActiveSource(address, 'host', { profile: { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' }, namespace: 'host' })
    assert.equal(res.metadataCommitted, true)
    const meta = JSON.parse(readFileSync(join(cacheRoot, 'desktop', 'host', 'active-source.json'), 'utf8'))
    assert.equal(meta.configuredAddress, address.normalized)
    assert.equal(meta.namespace, 'host')
    assert.equal(existsSync(join(cacheRoot, 'host')), false, 'web 段不得被 desktop 写入触碰')
  })

  it('loadRegistry(profile=desktop)：cache 读写走 desktop 段，web/host 目录零创建', async () => {
    const file = writeLocalRegistry(join(tmpdir(), `dshm-prof-${Date.now()}.json`), [entry()])
    try {
      const loaded = await loadRegistry({ registryUrl: file, cacheTtlMin: 60 }, { scope: { profile: { name: 'desktop', kind: 'desktop', dir: '/d/profiles/desktop', source: 'host' }, namespace: 'host' }, prune: false })
      assert.equal(loaded.status, 'ready')
      const desktopNs = join(cacheRoot, 'desktop', 'host')
      const entries = existsSync(desktopNs) ? readdirSync(desktopNs) : []
      assert.ok(entries.some((n) => n.endsWith('.json')), 'desktop 段应有 cache 文件')
      assert.equal(existsSync(join(cacheRoot, 'host')), false, 'web 段不得被 desktop 读路径创建')
    } finally {
      rmSync(file, { force: true })
    }
  })
})

// ---------- 0.9.14 Task 1：default 链线路粘性 ----------

describe('default 链线路粘性', () => {
  const regJson = JSON.stringify(reg([localEntry(1)]))

  async function startOrderingServer(paths) {
    const srv = createServer((req, res) => {
      paths.push(req.url || '/')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(regJson)
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    return {
      base: `http://127.0.0.1:${srv.address().port}`,
      close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()) }),
    }
  }

  it('粘性：cache 记录上次成功线路为 jsdelivr → 后续链路先试 jsdelivr（force 下仍生效）', async () => {
    const paths = []
    const srv = await startOrderingServer(paths)
    try {
      const dead = await getDeadPort()
      // 暖机：raw 死、jsdelivr 活 → cache 写入 source=default-jsdelivr
      await loadRegistry({}, { scope: SCOPE, force: true, defaultRoutes: [
        { source: 'default-raw', url: `http://127.0.0.1:${dead}/dead.json` },
        { source: 'default-jsdelivr', url: `${srv.base}/b.json` },
      ] })
      paths.length = 0
      // 观测：force 同步走链，粘性应把 jsdelivr 排前
      await loadRegistry({}, { scope: SCOPE, force: true, defaultRoutes: [
        { source: 'default-raw', url: `${srv.base}/a.json` },
        { source: 'default-jsdelivr', url: `${srv.base}/b.json` },
      ] })
      assert.equal(paths[0], '/b.json', '上次成功的线路应先被尝试')
    } finally { await srv.close() }
  })

  it('无缓存（全新环境）保持原序 raw→jsDelivr', async () => {
    const paths = []
    const srv = await startOrderingServer(paths)
    try {
      await loadRegistry({}, { scope: SCOPE, force: true, defaultRoutes: [
        { source: 'default-raw', url: `${srv.base}/a.json` },
        { source: 'default-jsdelivr', url: `${srv.base}/b.json` },
      ] })
      assert.equal(paths[0], '/a.json', '无粘性记忆时保持既有线路顺序')
    } finally { await srv.close() }
  })
})

// ---------- 0.9.14 Task 2：loadRegistry SWR（过期先回 stale + 后台单飞） ----------

describe('loadRegistry SWR（过期先回 stale）', () => {
  function startSlowRegistryServer(delayMs) {
    const hits = { count: 0 }
    const server = createServer((req, res) => {
      hits.count += 1
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reg([localEntry(1)])))
      }, delayMs)
    })
    return new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const port = (server.address() || { port: 0 }).port
        resolve({
          hits,
          url: (p) => `http://127.0.0.1:${port}${p}`,
          close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }),
        })
      })
    })
  }

  it('SWR：过期 cache 先回 stale（零同步网络），后台刷新后二次读取零网络拿新数据', async () => {
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(1)]), { source: 'default-cache' })
    const srv = await startSlowRegistryServer(800)   // /a.json 延迟 800ms 返回合法 registry（reg([localEntry(1)]) 同构 1 条）
    try {
      const t0 = Date.now()
      const stale = await loadRegistry({ cacheTtlMin: 0 }, { scope: SCOPE,  defaultRoutes: [{ source: 'default-raw', url: srv.url('/a.json') }] })
      assert.ok(Date.now() - t0 < 500, '过期 cache 应同步返回，不等网络')
      assert.equal(stale.status, 'stale')
      assert.equal(stale.source, 'default-cache')
      assert.equal(srv.hits.count, 0, '同步路径零网络')
      await _waitForRegistryBackgroundForTests()
      assert.equal(srv.hits.count, 1, '后台恰好刷新一次')
      const fresh = await loadRegistry({ cacheTtlMin: 60 }, { scope: SCOPE })
      assert.equal(fresh.count, 1)
      assert.equal(srv.hits.count, 1, '二次读取零网络')
    } finally { await srv.close() }
  })

  it('force 不进 SWR：过期 cache + force 同步等网络并强刷', async () => {
    const defAddr = parseRegistryAddress(undefined)
    writeCacheFixture('host', defAddr.cacheKey, reg([localEntry(1)]), { source: 'default-cache' })
    const srv = await startSlowRegistryServer(600)
    try {
      const t0 = Date.now()
      const loaded = await loadRegistry({ cacheTtlMin: 0 }, { scope: SCOPE,  force: true, defaultRoutes: [{ source: 'default-raw', url: srv.url('/a.json') }] })
      assert.ok(Date.now() - t0 >= 550, 'force 同步等网络')
      assert.equal(loaded.status, 'ready')
      assert.equal(srv.hits.count, 1)
    } finally { await srv.close() }
  })
})

// ---------- latest 目录 × pruneCaches 交互回归（nsDir 外不变量；0.9.20 起缓存层纯内存不再落盘，文件由本用例自植） ----------

describe('latest 目录 × prune 交互', () => {
  it('成功刷新触发 pruneCaches 后 latest/ 目录内容仍存活（latest/ 在 nsDir 外，评审 R1-#1）', async () => {
    const latestFile = join(cacheRoot, 'latest', 'host.json')
    mkdirSync(join(cacheRoot, 'latest'), { recursive: true })
    writeFileSync(latestFile, JSON.stringify({ version: 1, namespace: 'host', entries: {} }))
    assert.ok(existsSync(latestFile), '前置：latest 信封文件已自植')
    server = await startRegistryServer()
    const dead = await getDeadPort()
    const loaded = await loadRegistry({}, { scope: SCOPE, force: true, defaultRoutes: [
      { source: 'default-raw', url: `http://127.0.0.1:${dead}/dead.json` },
      { source: 'default-jsdelivr', url: server.url('/a.json') },
    ] })
    assert.equal(loaded.status, 'ready')
    assert.ok(existsSync(latestFile), 'prune 后 latest/ 内容必须存活')
  })
})

// ---------- 0.9.17：alsoCategories 次级策展桶 ----------

describe('alsoCategories 次级策展桶（0.9.17）', () => {
  it('合法次级桶回传；非法值 / 含主桶 / 重复项 / 非数组拒绝', () => {
    const ok = validateRegistry({ version: 1, plugins: [{ ...entry(), alsoCategories: ['cui-picks', 'watchlist'] }] })
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.registry.plugins[0].alsoCategories, ['cui-picks', 'watchlist'])

    for (const bad of [['tools'], ['essentials'], ['cui-picks', 'cui-picks'], ['UI!!'], 'x', [['cui-picks']]]) {
      const r = validateRegistry({ version: 1, plugins: [{ ...entry(), alsoCategories: bad }] })
      assert.equal(r.ok, false, `alsoCategories=${JSON.stringify(bad)} 应拒绝`)
    }

    const empty = validateRegistry({ version: 1, plugins: [{ ...entry(), alsoCategories: [] }] })
    assert.equal(empty.ok, true)
    assert.equal('alsoCategories' in empty.registry.plugins[0], false, '空数组不产生键')
  })
})

// ---------- ADR-0015 决策修订：screenshots 内嵌截图主源 ----------

describe('validateRegistry：screenshots 内嵌截图（ADR-0015 修订）', () => {
  it('合法：单条路径被接受并回传（红灯主用例：现行「未知字段」整份拒，实装后转绿）', () => {
    const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: ['docs/a.png'] })] })
    assert.equal(r.ok, true, `errors=${r.errors.join('; ')}`)
    assert.deepEqual(r.registry.plugins[0].screenshots, ['docs/a.png'])
  })

  it('合法：1..8 条、trim 后回传、顺序保持', () => {
    const paths = ['  docs/shot-0.png  ', ...Array.from({ length: 7 }, (_, i) => `docs/shot-${i + 1}.png`)]
    const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: paths })] })
    assert.equal(r.ok, true, `errors=${r.errors.join('; ')}`)
    assert.deepEqual(r.registry.plugins[0].screenshots, Array.from({ length: 8 }, (_, i) => `docs/shot-${i}.png`))
  })

  it('无 github 的条目拒绝携带 screenshots', () => {
    const r = validateRegistry({ version: 1, plugins: [entry({ npm: 'pkg-x', github: undefined, screenshots: ['a.png'] })] })
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('需要条目携带 github')), `errors=${r.errors.join('; ')}`)
  })

  it('空数组拒绝（无截图请直接省略字段——与 alsoCategories「空=缺省」不同义，策展字段语义）', () => {
    const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: [] })] })
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('至少 1 条')), `errors=${r.errors.join('; ')}`)
  })

  it('超过 8 条拒绝（PRIMARY_SCREENSHOT_LIMIT）', () => {
    const paths = Array.from({ length: 9 }, (_, i) => `docs/s-${i}.png`)
    const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: paths })] })
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('超过 8 条')), `errors=${r.errors.join('; ')}`)
  })

  it('非数组拒绝', () => {
    const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: 'docs/a.png' })] })
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.includes('必须是字符串数组')), `errors=${r.errors.join('; ')}`)
  })

  it('路径规则复用 manifest 校验：绝对/越界/query/hash/反斜杠/控制字符/非串/空串逐项拒绝', () => {
    const badPaths = ['/abs.png', 'a/../b.png', 'a?b.png', 'a#b.png', 'a\\b.png', 'docs/\u0001a.png', 42, '']
    for (const p of badPaths) {
      const r = validateRegistry({ version: 1, plugins: [entry({ github: 'iasiv5/dsh-m', screenshots: [p] })] })
      assert.equal(r.ok, false, `path=${JSON.stringify(p)} 应拒绝`)
      assert.ok(r.errors.some((e) => e.includes('screenshots[0]')), `path=${JSON.stringify(p)} errors=${r.errors.join('; ')}`)
    }
  })
})
