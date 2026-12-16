/**
 * 零硬编码文案守卫（ADR-0041）：词典目录（src/client/dicts/）之外，客户端源码不得出现汉字或全角标点字面量——
 * 用户可见文案一律经 lookup()。两类具名豁免：协议判据常量（与服务端报错文本逐字匹配）、
 * 潜在死表（被 labelKey 遮蔽、从不渲染）——各有防腐烂断言。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanHardcodedCjk } from './helpers/scan-cjk.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = join(root, 'src/client')
const norm = (p) => p.split(sep).join('/')
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
const inDicts = (p) => norm(relative(clientDir, p)).startsWith('dicts/')
const read = (p) => readFileSync(join(clientDir, p), 'utf8')

/** 协议耦合常量白名单（market-state.js 对服务端 403 文案的子串判据），不得走词典。 */
const PROTOCOL = new Set(['不可信 Host/Origin', '宿主信任检查服务不可用'])
/** 潜在死表 market-state.js CURATED_LABELS：只流入 label 字段，消费点一律优先 labelKey（下一项断言钉住这一点）。 */
const LATENT = new Set(['装机必备', '投资交易', '崔添翼精选', '宝玉专区', '歸藏专区', 'iasi自研', '腾讯轻量云专区', '观察区'])

describe('扫描器红队自证', () => {
  it('扫描器红队自证', () => {
    assert.equal(scanHardcodedCjk('const a = "中文"; // 注释不算', 'p.js').length, 1)
    assert.equal(scanHardcodedCjk('const b = `x中${y}`;', 'p.js').length, 1)
    assert.equal(scanHardcodedCjk('const t = <div>拖边角</div>;', 'p.jsx').length, 1)
    assert.equal(scanHardcodedCjk('const p = "（x）";', 'p.js')[0].kind, 'punct')
    assert.deepEqual(scanHardcodedCjk('const ok = "plain"; const re = /[\\u4e00-\\u9fff]/;', 'p.js'), [])
    assert.deepEqual(scanHardcodedCjk('console.warn("[dsh-m] 诊断文案"); console.error("错误");', 'p.js'), [])
    assert.equal(scanHardcodedCjk('notify("非控制台中文");', 'p.js').length, 1)
  })
})

describe('词典目录之外零汉字/全角标点字面量（ADR-0041）', () => {
  const files = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p) && !inDicts(p))
  it('扫描面覆盖全部客户端源文件（含子目录）', () => {
    assert.ok(files.length >= 44, `实际 ${files.length}`)
  })
  it('词典目录之外零汉字/全角标点字面量', () => {
    const offenders = []
    for (const f of files) {
      const rel = norm(relative(clientDir, f))
      if (rel === 'styles.js') continue // CSS 模板串：注释内的汉字由下一项单独把关
      const latentOk = rel === 'market-state.js'
      for (const h of scanHardcodedCjk(readFileSync(f, 'utf8'), f)) {
        if (h.kind === 'han' && PROTOCOL.has(h.text)) continue
        if (h.kind === 'han' && latentOk && LATENT.has(h.text)) continue
        offenders.push(`${relative(root, f)}:${h.line} [${h.kind}] ${h.text}`)
      }
    }
    assert.deepEqual(offenders, [], `硬编码文案（应收编进词典）:\n${offenders.join('\n')}`)
  })
  it('styles.js 去注释后零汉字、content 声明无汉字', () => {
    const css = read('styles.js')
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    assert.equal(/\p{Script=Han}/u.test(stripped), false)
    assert.equal(/content\s*:\s*"[^"]*\p{Script=Han}/u.test(css), false)
  })
  it('豁免项防腐烂：协议常量在场、消费点仍优先 labelKey', () => {
    const ms = read('market-state.js')
    for (const lit of PROTOCOL) assert.ok(ms.includes(`'${lit}'`), `协议常量已不在 market-state.js：${lit}`)
    for (const lit of LATENT) assert.ok(ms.includes(`'${lit}'`), `死表项已不在 market-state.js（若已收编词典，请同步删 LATENT）：${lit}`)
    assert.equal(read('zone-chips.jsx').split('c.labelKey ? lookup(c.labelKey) : c.label').length - 1, 2, '两处消费点必须优先 labelKey（否则 LATENT 标签会渲染）')
  })
})
