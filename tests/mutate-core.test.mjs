// retro 2026-11-30 第 7 项：变异工具纯函数单测（scripts/mutate.mjs）+ 清单结构守卫（scripts/mutants.json）。
// 工具自身须可信：needle 必须恰好一次、替换按字面量、汇总仅在全部被杀时判 ok、清单字段齐全且 id 唯一。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { countNeedle, applyMutant, summarize, failingTitles, classify, stderrTail, expectTitleAnchored } from '../scripts/mutate.mjs'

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

  it('stderrTail：取构建输出尾部压成单行；两流均空返空串', () => {
    assert.equal(stderrTail({ stderr: 'noise\nerror TS2322: boom' }), 'error TS2322: boom')
    assert.equal(stderrTail({ stdout: 'plain\ntail\nlines' }), 'plain | tail | lines')
    assert.equal(stderrTail(null), '')
    assert.equal(stderrTail({ stderr: '' }), '')
  })

  it('stderrTail：error 形行优先于崩溃转储碎片；tsc 诊断在 stdout 也被捞取（retro 2026-11-30 第 11 项实调）', () => {
    const r = {
      stdout: 'src/core/packument.ts(525,20): error TS1005: \')\' expected.\nFound 1 error.',
      stderr: '  const err = new Error(message);\nError: Command failed: tsc -p tsconfig.json',
    }
    const out = stderrTail(r)
    assert.match(out, /TS1005/, '两流合并后 tsc 诊断行入选')
    assert.doesNotMatch(out, /Command failed|pid: \d+/, '失败转储壳与碎片被错误行优先挤掉')
    assert.equal(stderrTail({ stderr: 'no diagnostic markers\njust tail\nlines' }).split(' | ').length, 3, '无错误形行回落纯尾部')
  })

  it('summarize：全部 killed 才 ok；存在非 killed 即不 ok 并列出', () => {
    assert.deepEqual(summarize([{ id: 'a', status: 'killed' }, { id: 'b', status: 'killed' }]).ok, true)
    const s = summarize([{ id: 'a', status: 'killed' }, { id: 'b', status: 'survived' }, { id: 'c', status: 'build-broke' }])
    assert.equal(s.ok, false)
    assert.deepEqual(s.bad.map((b) => b.id), ['b', 'c'])
  })

  it('failingTitles：抽出全部失败标题，去重，保持顺序，忽略绿用例', () => {
    const out = '  ✔ 绿用例 (1ms)\n  ✖ 守卫红了：peer 未转发 (3.2ms)\n  ✖ 另一条 (1ms)\n\nfailing tests:\n✖ 守卫红了：peer 未转发 (3.2ms)\n'
    assert.deepEqual(failingTitles(out), ['守卫红了：peer 未转发', '另一条'])
    assert.deepEqual(failingTitles('无失败'), [])
  })

  it('classify：套件绿 → survived（守卫未捕获）', () => {
    assert.equal(classify({ exitCode: 0, titles: [], expect: '某守卫' }), 'survived')
  })

  it('classify：预期用例变红 → killed（守卫确实捕获）', () => {
    assert.equal(classify({ exitCode: 1, titles: ['无关用例', '某守卫用例'], expect: '某守卫' }), 'killed')
  })

  it('classify：套件红但预期用例未红（被无关失败误杀）→ killed-unrelated（不通过）', () => {
    assert.equal(classify({ exitCode: 1, titles: ['无关用例'], expect: '某守卫' }), 'killed-unrelated')
  })

  it('classify：未声明 expect 时套件红即 killed（兼容口径）', () => {
    assert.equal(classify({ exitCode: 1, titles: ['任意'], expect: undefined }), 'killed')
  })

  it('summarize：killed-unrelated 计入不通过', () => {
    const s = summarize([{ id: 'a', status: 'killed' }, { id: 'b', status: 'killed-unrelated' }])
    assert.equal(s.ok, false)
    assert.deepEqual(s.bad.map((b) => b.id), ['b'])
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
      assert.equal(typeof m.expect, 'string', `${m.id}.expect（预期变红的用例标题子串；缺失则判别力无法指向具体守卫）`)
      assert.ok(m.expect.length > 0, `${m.id}.expect 不得为空`)
      assert.ok(m.needle.length > 0 && m.needle !== m.replacement, `${m.id}：needle 须非空且与替换不同`)
    }
  })

  it('每个变异的目标文件存在于仓库中', () => {
    for (const m of mutants) {
      assert.ok(readFileSync(join(root, m.file), 'utf8').length > 0, `${m.id}：文件 ${m.file} 缺失或为空`)
    }
  })
})

describe('expectTitleAnchored（d4ec135 教训：expect 钉 it 标题而非断言 message）', () => {
  const suite = [
    "describe('x', () => {",
    "  it('405 只接受 POST → API_INVALID_PARAM', async () => {",
    "    assert.equal(r.body.errorCode, 'API_INVALID_PARAM', '405 只接受 POST → API_INVALID_PARAM')",
    "  })",
    "})",
  ].join('\n')

  it('expect 出现在 it 标题字面量行 → 锚定成立', () => {
    assert.equal(expectTitleAnchored([suite], '405 只接受 POST'), true)
  })

  it('expect 只出现在断言 message 行（行内无 it(/test( 调用）→ 未锚定', () => {
    assert.equal(expectTitleAnchored([suite], '未知异常仍回退原文'), false)
  })

  it('test( 调用行同样锚定；多文件任一命中即可', () => {
    const t = "test('rolled-back（LOCK_INTEGRITY_MISMATCH）→ systemic', async () => {})"
    assert.equal(expectTitleAnchored([t], 'LOCK_INTEGRITY_MISMATCH'), true)
    assert.equal(expectTitleAnchored(['不含锚的文件', suite], '405 只接受 POST'), true)
  })
})
