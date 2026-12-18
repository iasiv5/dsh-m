/**
 * 取舍三件套在场检查（scripts/check-tradeoff-notes.mjs；retro 2026-12-18 S3）。
 * 夹具 = 注释块四形态（现行 / 禁改句式 / 已作废 / 齐全）；红队 = 缺项必须被抓；实树 = src/ 零缺项。
 * 运行：node --test tests/check-tradeoff-notes.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { commentBlocks, tradeoffFindings, dirFindings, sourceFiles } from '../scripts/check-tradeoff-notes.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('取舍三件套在场检查：纯函数', () => {
  it('现行取舍注记缺「失效」判据被抓', () => {
    const src = [
      '/**',
      ' * 缓存目录恒 web 段——自觉取舍：保 parity 优先于共享代。',
      ' * 前提：desktop 下各建各代，语义无害。',
      ' */',
      'export const x = 1',
    ].join('\n')
    assert.deepEqual(tradeoffFindings(src, 'a.ts'), [{ file: 'a.ts', line: 1, kind: 'active', missing: ['失效'] }])
  })

  it('现行取舍注记缺「前提」被抓；前提与失效判据齐全放行', () => {
    const bad = [
      '// 镜像存在 CDN 缓存滞后（取舍：拿新鲜度换可达性）。',
      '// 失效判据：改图后镜像腿超期仍回旧图。',
      'export const y = 2',
    ].join('\n')
    assert.deepEqual(tradeoffFindings(bad, 'b.ts'), [{ file: 'b.ts', line: 1, kind: 'active', missing: ['前提'] }])
    const good = [
      '// 镜像存在 CDN 缓存滞后（取舍：拿新鲜度换可达性）。',
      '// 前提：截图元数据低频变更（未量化验证）。',
      '// 失效判据：改图后镜像腿超期仍回旧图。',
      'export const z = 3',
    ].join('\n')
    assert.deepEqual(tradeoffFindings(good, 'c.ts'), [])
  })

  it('禁改句式「勿当…修」按现行取舍对待：前提与失效判据缺一不可', () => {
    const src = '// 各建各代是有意为之，勿当「漏传」修复。前提：语义无害。\nexport const w = 4'
    assert.deepEqual(tradeoffFindings(src, 'd.ts'), [{ file: 'd.ts', line: 1, kind: 'active', missing: ['失效'] }])
  })

  it('已作废注记只要求写明破产的前提', () => {
    const ok = '/** FP3「恒不传 profile」的取舍就此作废：该前提下 web 段在 desktop 恒冷启动，拉取被腰斩。 */\nexport const v = 5'
    assert.deepEqual(tradeoffFindings(ok, 'e.ts'), [])
    const bad = '/** 旧取舍已作废。 */\nexport const u = 6'
    assert.deepEqual(tradeoffFindings(bad, 'f.ts'), [{ file: 'f.ts', line: 1, kind: 'retired', missing: ['前提'] }])
  })

  it('commentBlocks：行注释连续段为一块、块注释独立成块、非注释位置不触发', () => {
    const src = [
      'const s = "取舍"', // 字符串里的词不算注释
      '',
      '// 第一行',
      '//',
      '// 第二行（同段）',
      'const a = 1',
      '/* 块注释取舍 */',
      'const b = 2 // 行尾注释不属于行首段',
    ].join('\n')
    const blocks = commentBlocks(src)
    assert.deepEqual(blocks.map((b) => b.line), [3, 7], '行首行注释段 1 块 + 块注释 1 块；行尾注释与非注释行不计')
    assert.equal(blocks[0].text.includes('取舍'), false)
    assert.deepEqual(tradeoffFindings(src, 'g.ts'), [{ file: 'g.ts', line: 7, kind: 'active', missing: ['前提', '失效'] }])
  })
})

describe('取舍三件套在场检查：src/ 实树零缺项（随 npm test 跑）', () => {
  it('src/** 全部注释块的取舍注记写全前提与失效判据', () => {
    const findings = dirFindings(join(root, 'src'))
    assert.deepEqual(findings, [], findings.map((f) => `${f.file}:${f.line} 缺 ${f.missing.join('')}`).join('\n'))
    assert.ok(sourceFiles(join(root, 'src')).length > 10, '扫描面非空（防扫描根写错造成永真）')
  })
})

describe('取舍三件套在场检查：CLI 退出码', () => {
  let tmp
  it('有缺项 exit 1 并逐条列出；零缺项 exit 0', () => {
    tmp = mkdtempSync(join(tmpdir(), 'tradeoff-'))
    const bad = join(tmp, 'bad')
    const good = join(tmp, 'good')
    mkdirSync(bad)
    mkdirSync(good)
    writeFileSync(join(bad, 'x.ts'), '// 取舍：拿 A 换 B。\nexport const x = 1\n')
    writeFileSync(join(good, 'y.ts'), '// 取舍：拿 A 换 B。前提：实测 1 例。失效判据：B 不可达。\nexport const y = 2\n')
    const cli = join(root, 'scripts', 'check-tradeoff-notes.mjs')
    const red = spawnSync(process.execPath, [cli, bad], { encoding: 'utf8' })
    assert.equal(red.status, 1)
    assert.ok(red.stderr.includes('现行取舍注记缺 「前提」「失效」'), red.stderr)
    const green = spawnSync(process.execPath, [cli, good], { encoding: 'utf8' })
    assert.equal(green.status, 0)
    assert.ok(green.stdout.includes('零缺项'), green.stdout)
  })
  it('清理临时目录', () => {
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })
})
