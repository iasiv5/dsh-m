/**
 * 宿主语言接线源锚（ADR-0041）：句柄挂接、八语注册、面板根订阅、内容语言判定——这些接线在 SSR 首渲染
 * 与 DOM-free 测试里不可见，源锚是唯一自动防线（CODING-STANDARDS「有缝即接口测试，源锚只留给物理事实」）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = join(root, 'src/client')
const read = (p) => readFileSync(join(clientDir, p), 'utf8')
const count = (src, needle) => src.split(needle).length - 1
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))

describe('宿主语言接线（ADR-0041）', () => {
  it('挂接句柄：main.jsx 经 ctx.inject(["locale"]) 挂接宿主语言服务', () => {
    assert.equal(count(read('main.jsx'), 'c.effect(() => attachHostLocale(c.locale), "dshm-locale-handle")'), 1)
    assert.equal(count(read('main.jsx'), 'const { attachHostLocale } = require("./locale-state.js")'), 1)
  })
  it('注册八语词典', () => {
    assert.equal(count(read('main.jsx'), 'c.locale.register("dshm", DICTS)'), 1)
    assert.equal(count(read('main.jsx'), 'const { DICTS } = require("./dicts/index.js")'), 1)
  })
  it('browserLang 退役：src/client 零出现（负向锚——机制：符号已删，注释同清）', () => {
    const all = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p)).map((p) => readFileSync(p, 'utf8')).join('\n')
    assert.equal(count(all, 'browserLang'), 0)
  })
  it('内容语言判定改走 contentLang()', () => {
    assert.equal(count(read('market-tab.jsx'), 'contentLang() === "en" && typeof it.descriptionEn'), 1)
    assert.equal(count(read('detail-modal.jsx'), 'contentLang() === "en" && typeof it.descriptionEn'), 1)
  })
  it('manifest：dsh.client.inject 含 locale 包且零新增 npm 依赖', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
    for (const field of ['dependencies', 'peerDependencies', 'devDependencies']) {
      assert.equal(field in pkg && '@deepseek-ai/dsh-client-locale' in pkg[field], false, `${field} 不得含 locale 包`)
    }
  })
  it('面板根订阅语言修订号', () => {
    const main = read('main.jsx')
    const i = main.indexOf('function MarketPanel({ onClose }) {')
    assert.ok(i > 0, 'MarketPanel 定义在场')
    assert.ok(main.slice(i, i + 200).includes('useLocaleRevision();'), 'MarketPanel 首语句订阅语言修订号')
    assert.equal(count(read('hooks.js'), 'useSyncExternalStore(subscribeLocale, localeRevision, localeRevision)'), 1)
  })
  it('operations 错误文案经 lookup', () => {
    assert.equal(count(read('operations.js'), "import { lookup } from './i18n.js'"), 1)
    assert.equal(count(read('operations.js'), "lookup('op.restore.interrupted')"), 1)
  })
})
