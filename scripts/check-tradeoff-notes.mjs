#!/usr/bin/env node
/**
 * 「取舍三件套」在场检查（retro 2026-12-18 S3；issue #107 根因级教训）。
 *
 * 规则（CODING-STANDARDS.md 证据纪律「取舍三件套」）：注释块里写下「有意为之」的取舍——触发词「取舍」
 * 或禁改句式「勿当…修」——必须同块写全：
 *   - 现行取舍：①前提（「前提」）②失效判据（「失效」）；
 *   - 已作废注记（含「作废」）：写明破产的前提（「前提」）。
 * 「影响面」是判断项，不做机械在场检查。
 *
 * 为什么要机械钉：FP3 把「registry 臂恒不传 profile」钉成「自觉取舍、勿当漏传修复」，其前提
 * 「desktop 各建各代、语义无害」是读码推断、从未在非 web profile 实测；注记令 0.9.5 的读路径扫修
 * 漏掉 registry 臂，bug 自 0.9.87 存活到 0.13.2（issue #107）。
 *
 * 用法：node scripts/check-tradeoff-notes.mjs [dir]（缺省 <repo>/src；递归 *.ts / *.js / *.jsx / *.mjs）
 * 退出码：0 = 零缺项；1 = 有缺项（逐条列出）。
 * 消费方：tests/check-tradeoff-notes.test.mjs 对 src/ 实树断言零缺项（随 npm test 跑）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TRIGGER = ['取舍', '勿当']
const REQUIRED = { active: ['前提', '失效'], retired: ['前提'] }
export const SOURCE_EXTENSIONS = ['.ts', '.js', '.jsx', '.mjs']

/**
 * 抽注释块：块注释（/​* … *​/）各自成块；行注释（行首 //）连续段（含空 // 行）合为一块。
 * 返回 [{ text, line }]，line = 块首行（1 基）。
 */
export function commentBlocks(text) {
  const blocks = []
  const rest = String(text ?? '').replace(/\/\*[\s\S]*?\*\//g, (m, offset) => {
    blocks.push({ text: m, line: String(text).slice(0, offset).split('\n').length })
    return m.replace(/[^\n]/g, ' ')
  })
  const lines = rest.split('\n')
  let current = null
  lines.forEach((line, i) => {
    if (/^\s*\/\//.test(line)) {
      if (!current) current = { text: [], line: i + 1 }
      current.text.push(line)
    } else if (current) {
      blocks.push({ text: current.text.join('\n'), line: current.line })
      current = null
    }
  })
  if (current) blocks.push({ text: current.text.join('\n'), line: current.line })
  return blocks.sort((a, b) => a.line - b.line)
}

/** 单文件文本的缺项清单：[{ file, line, kind: 'active' | 'retired', missing: [...] }]。 */
export function tradeoffFindings(text, file = '') {
  const findings = []
  for (const block of commentBlocks(text)) {
    if (!TRIGGER.some((w) => block.text.includes(w))) continue
    const retired = block.text.includes('作废')
    const required = retired ? REQUIRED.retired : REQUIRED.active
    const missing = required.filter((w) => !block.text.includes(w))
    if (missing.length > 0) findings.push({ file, line: block.line, kind: retired ? 'retired' : 'active', missing })
  }
  return findings
}

/** 递归收集源文件（SOURCE_EXTENSIONS）。 */
export function sourceFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (SOURCE_EXTENSIONS.includes(extname(name))) out.push(p)
  }
  return out.sort()
}

/** 目录级检查：所有源文件的缺项合集。 */
export function dirFindings(dir) {
  return sourceFiles(dir).flatMap((file) => tradeoffFindings(readFileSync(file, 'utf8'), file))
}

function format(f) {
  return `${f.file}:${f.line}  ${f.kind === 'retired' ? '已作废取舍' : '现行取舍'}注记缺 ${f.missing.map((m) => `「${m}」`).join('')}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
  const findings = dirFindings(dir)
  if (findings.length === 0) {
    console.log(`✓ 取舍三件套在场：${dir} 零缺项`)
  } else {
    console.error(`✖ 取舍三件套缺项 ${findings.length} 处（规则见 docs/CODING-STANDARDS.md「证据纪律」）：`)
    for (const f of findings) console.error(`  ${format(f)}`)
    process.exit(1)
  }
}
