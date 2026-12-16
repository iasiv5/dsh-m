/** CHANGELOG 双语逐条 parity 守卫：中文/英文两区按版本对齐，每个双语版本的 bullet 数必须相等。
 * 实录（2026-12-15）：registry 收录面 bullet 只写进中文区、英文区漏镜像——现有配对测试只比对近 10 条
 * 标题，bullet 级漏账无人抓。翻译措辞允许差异，bullet 数量级必须一致（双语维护约定：同版本号对齐）。
 * 运行：node --test tests/changelog-bilingual-parity.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')

function parseZone(zone) {
  const out = {}
  for (const block of zone.split('\n### ').slice(1)) {
    const head = block.split('\n', 1)[0]
    const m = head.match(/^(\d+\.\d+\.\d+)/)
    if (!m) continue
    out[m[1]] = block.split('\n').filter((line) => /^- /.test(line)).length
  }
  return out
}

describe('CHANGELOG 双语逐条 parity', () => {
  const zh = parseZone(src.slice(src.indexOf('## 中文'), src.indexOf('## English')))
  const en = parseZone(src.slice(src.indexOf('## English')))

  it('双语版本集合一致', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '有版本只在一侧存在')
  })

  it('每个双语版本的 bullet 数两侧相等', () => {
    const drift = Object.keys(zh).filter((v) => zh[v] !== en[v]).map((v) => `${v}: zh=${zh[v]} en=${en[v]}`)
    assert.deepEqual(drift, [], 'bullet 数不等——收录/修订时漏了另一侧')
  })
})
