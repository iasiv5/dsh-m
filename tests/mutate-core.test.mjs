// retro 2026-11-30 第 7 项：变异工具纯函数单测（scripts/mutate.mjs）+ 清单结构守卫（scripts/mutants.json）。
// 工具自身须可信：needle 必须恰好一次、替换按字面量、汇总仅在全部被杀时判 ok、清单字段齐全且 id 唯一。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { countNeedle, applyMutant, summarize, firstFailingTitle } from '../scripts/mutate.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('mutate.mjs：纯函数', () => {
  it('countNeedle 按全文计数', () => {
    assert.equal(countNeedle('a b a b a', 'a'), 3)
    assert.equal(countNeedle('abc', 'x'), 0)
  })

  it('applyMutant：恰好一次则替换', () => {
    assert.equal(applyMutant('let x = 1;', 'x = 1', 'x = 2'), 'let x = 2;')
  })

  it('applyMutant：零次 / 多次均抛错（不静默替换）', () => {
    assert.throws(() => applyMutant('abc', 'x', 'y'), /0 次/)
    assert.throws(() => applyMutant('a a', 'a', 'b'), /2 次/)
  })

  it('applyMutant：replacement 中的 $ 模式按字面量处理', () => {
    assert.equal(applyMutant('AB', 'A', 'x$&y'), 'x$&yB')
  })

  it('summarize：全部 killed 才 ok；存在非 killed 即不 ok 并列出', () => {
    assert.deepEqual(summarize([{ id: 'a', status: 'killed' }, { id: 'b', status: 'killed' }]).ok, true)
    const s = summarize([{ id: 'a', status: 'killed' }, { id: 'b', status: 'survived' }, { id: 'c', status: 'build-broke' }])
    assert.equal(s.ok, false)
    assert.deepEqual(s.bad.map((b) => b.id), ['b', 'c'])
  })

  it('firstFailingTitle：从 node --test 输出抽出第一条失败标题', () => {
    const out = '  ✔ 绿用例 (1ms)\n  ✖ 守卫红了：peer 未转发 (3.2ms)\n  ✖ 另一条 (1ms)\n'
    assert.equal(firstFailingTitle(out), '守卫红了：peer 未转发')
    assert.equal(firstFailingTitle('无失败'), '')
  })
})

describe('scripts/mutants.json：清单结构', () => {
  const { mutants } = JSON.parse(readFileSync(join(root, 'scripts', 'mutants.json'), 'utf8'))

  it('非空，且 id 唯一', () => {
    assert.ok(mutants.length >= 1)
    const ids = mutants.map((m) => m.id)
    assert.equal(new Set(ids).size, ids.length, 'id 须唯一')
  })

  it('每项字段齐全：file/needle/replacement（字符串）、suite（非空数组）、build（布尔）、why（说明）', () => {
    for (const m of mutants) {
      assert.equal(typeof m.file, 'string', `${m.id}.file`)
      assert.equal(typeof m.needle, 'string', `${m.id}.needle`)
      assert.equal(typeof m.replacement, 'string', `${m.id}.replacement`)
      assert.ok(Array.isArray(m.suite) && m.suite.length >= 1, `${m.id}.suite`)
      assert.equal(typeof m.build, 'boolean', `${m.id}.build`)
      assert.equal(typeof m.why, 'string', `${m.id}.why`)
      assert.ok(m.needle.length > 0 && m.needle !== m.replacement, `${m.id}：needle 须非空且与替换不同`)
    }
  })

  it('每个变异的目标文件存在于仓库中', () => {
    for (const m of mutants) {
      assert.ok(readFileSync(join(root, m.file), 'utf8').length > 0, `${m.id}：文件 ${m.file} 缺失或为空`)
    }
  })
})
