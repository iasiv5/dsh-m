#!/usr/bin/env node
/**
 * 单点变异门禁（retro 2026-11-30 第 7 项）。
 *
 * 关键守卫（源锚、接线、门禁脚本、文档一致性）只有在「被破坏时会变红」才算有判别力。本工具在 HEAD 的
 * 独立 worktree 副本上，对 scripts/mutants.json 清单逐项：断言 needle 在文件中恰好出现一次 → 替换 →
 * （可选）构建 → 跑指定套件，期望红。绿 = 守卫未捕获该破坏（survived）→ 须修守卫或说明理由。
 * 主工作树不被触碰；基线（未变异）先跑，基线红则整轮中止，避免把「本来就红」误记为「被杀死」。
 *
 * 用法：node scripts/mutate.mjs [--only <id>[,<id>…]] [--keep] [--json <path>]
 * 退出码：0 = 全部变异被杀；1 = 有存活 / 基线红 / 构建破坏 / needle 不唯一（须处理）。
 * 注意：变异作用于已提交的 HEAD（先提交再跑）；与全量 npm test 不要同机并发（AGENTS：同机避免并发）。
 */
import { readFileSync, writeFileSync, mkdtempSync, symlinkSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

/** needle 在文本中的出现次数（全文，不按行）。 */
export function countNeedle(text, needle) {
  return text.split(needle).length - 1
}

/** 对文本施加恰好一次的替换；needle 不唯一即抛错。replacement 按字面量处理（不解释 $ 模式）。 */
export function applyMutant(text, needle, replacement) {
  const n = countNeedle(text, needle)
  if (n !== 1) throw new Error(`needle 出现 ${n} 次（须恰好 1 次）`)
  return text.replace(needle, () => replacement)
}

/** 汇总结果：仅当所有变异均为 killed 时 ok。 */
export function summarize(results) {
  const killed = results.filter((r) => r.status === 'killed').length
  const bad = results.filter((r) => r.status !== 'killed')
  return { ok: bad.length === 0, killed, total: results.length, bad }
}

/** 从 node --test 的输出中抽出第一条失败用例标题（取证用）。 */
export function firstFailingTitle(output) {
  const m = String(output).match(/^\s*✖ (.+?)(?: \(|$)/m)
  return m ? m[1].trim() : ''
}

function runSync(cwd, cmd, args, timeoutMs = 900_000) {
  return spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 })
}

async function main(argv) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const args = argv.slice(2)
  const onlyIdx = args.indexOf('--only')
  const only = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(',')) : null
  const keep = args.includes('--keep')
  const jsonIdx = args.indexOf('--json')
  const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null

  const manifest = JSON.parse(readFileSync(join(root, 'scripts', 'mutants.json'), 'utf8'))
  const mutants = manifest.mutants.filter((m) => !only || only.has(m.id))
  if (mutants.length === 0) throw new Error('清单为空（检查 --only 与 scripts/mutants.json）')

  const tmp = mkdtempSync(join(tmpdir(), 'dshm-mutate-'))
  const wt = join(tmp, 'wt')
  const add = runSync(root, 'git', ['worktree', 'add', '--detach', wt, 'HEAD'])
  if (add.status !== 0) throw new Error(`git worktree add 失败：${add.stderr}`)
  symlinkSync(join(root, 'node_modules'), join(wt, 'node_modules'), 'dir')

  const results = []
  const restore = (file) => runSync(wt, 'git', ['checkout', '--', file])
  const build = () => runSync(wt, 'npm', ['run', 'build'])
  const suiteRun = (suite) => runSync(wt, 'node', ['--test', ...suite])
  let aborted = null
  try {
    // 基线：构建一次，再跑每个去重后的套件（未变异）——基线红则整轮中止
    const b0 = build()
    if (b0.status !== 0) throw new Error(`基线构建失败（exit ${b0.status}）：${(b0.stderr || b0.stdout).slice(-400)}`)
    const keys = new Set(mutants.map((m) => JSON.stringify(m.suite)))
    for (const key of keys) {
      const suite = JSON.parse(key)
      const r = suiteRun(suite)
      if (r.status !== 0) {
        aborted = `基线红（未变异时 ${suite.join(' ')} 即失败）：${firstFailingTitle(r.stdout + r.stderr) || '见日志'}`
        break
      }
    }
    if (!aborted) {
      for (const m of mutants) {
        const file = join(wt, m.file)
        const original = readFileSync(file, 'utf8')
        let rec = { id: m.id, file: m.file, status: null, note: '' }
        try {
          const mutated = applyMutant(original, m.needle, m.replacement)
          writeFileSync(file, mutated)
          if (m.build) {
            const b = build()
            if (b.status !== 0) {
              rec = { ...rec, status: 'build-broke', note: `变异后构建失败（exit ${b.status}）` }
            }
          }
          if (rec.status === null) {
            const r = suiteRun(m.suite)
            if (r.status === 0) {
              rec = { ...rec, status: 'survived', note: '守卫未捕获此破坏（套件仍为绿）' }
            } else {
              rec = { ...rec, status: 'killed', note: firstFailingTitle(r.stdout + r.stderr) || `exit ${r.status}` }
            }
          }
        } catch (err) {
          rec = { ...rec, status: 'needle-error', note: String(err?.message ?? err) }
        } finally {
          restore(m.file)
          if (m.build) build()
        }
        results.push(rec)
        console.log(`${rec.status.padEnd(12)} ${m.id.padEnd(28)} ${rec.note}`)
      }
    }
  } finally {
    if (!keep) {
      runSync(root, 'git', ['worktree', 'remove', '--force', wt])
      runSync(root, 'git', ['worktree', 'prune'])
      rmSync(tmp, { recursive: true, force: true })
    } else {
      console.log(`保留副本：${wt}`)
    }
  }

  if (aborted) {
    console.error(`✗ 中止：${aborted}`)
    process.exitCode = 1
    return
  }
  const s = summarize(results)
  console.log(`\n变异结果：killed ${s.killed}/${s.total}`)
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ killed: s.killed, total: s.total, results }, null, 2))
  if (!s.ok) {
    console.error(`✗ ${s.bad.length} 项未被杀死（须修守卫或在清单中说明）：${s.bad.map((b) => b.id).join('、')}`)
    process.exitCode = 1
  } else {
    console.log('✓ 全部变异被杀死（守卫有判别力）')
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv).catch((err) => {
    console.error(`✗ ${err?.message ?? err}`)
    process.exitCode = 1
  })
}
