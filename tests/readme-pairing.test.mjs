/**
 * README 中英标题结构配对守卫（issue #57 retro）：README.en.md 曾缺失整节会话开关说明，
 * 直到文档清理轮才被发现。级别序列（H2/H3）逐位一致 + 数量相等 = 结构不缺节；
 * 标题文本各用各的语言，不比对内容。
 *
 * 版本引用配对（2026-12-14 retro）：升级轮文案批次曾只改 README.md 漏 README.en.md
 * （DSH 徽章与兼容表停在上一代际），无任何检查可拦。版本号引用是机械可检的镜像面：
 * 两文件解析后的版本集合必须相等。shields URL 把 `-` 转义为 `--`，提取前归一。
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const levels = (f) =>
  readFileSync(join(root, f), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^#{2,3} /.test(l))
    .map((l) => (l.startsWith('### ') ? 'h3' : 'h2'))
const versions = (f) =>
  new Set(
    readFileSync(join(root, f), 'utf8')
      .replace(/--/g, '-')
      .match(/\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?/g) ?? [],
  )

describe('README 中英标题结构配对（issue #57 retro）', () => {
  it('H2/H3 级别序列逐位一致且数量相等（防单语缺节）', () => {
    const zh = levels('README.md')
    const en = levels('README.en.md')
    assert.equal(zh.length, en.length, `标题数失配：zh=${zh.length} en=${en.length}`)
    assert.deepEqual(zh, en, '级别序列失配（首个差异位即单语缺节/多节）')
  })

  it('版本号引用集合相等（防单语缺版本——升级轮徽章/兼容表漏改）', () => {
    const zh = versions('README.md')
    const en = versions('README.en.md')
    const onlyZh = [...zh].filter((v) => !en.has(v))
    const onlyEn = [...en].filter((v) => !zh.has(v))
    assert.deepEqual(
      { onlyZh, onlyEn },
      { onlyZh: [], onlyEn: [] },
      `版本引用集合失配（单语缺版本）：仅中文=${onlyZh} 仅英文=${onlyEn}`,
    )
  })
})
