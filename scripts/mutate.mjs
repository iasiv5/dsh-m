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

/** 从 node --test 的输出中抽出全部失败用例标题（去重，保持出现顺序；取证与预期比对用）。 */
export function failingTitles(output) {
  const seen = new Set()
  const titles = []
  for (const m of String(output).matchAll(/^\s*✖ (.+?)(?:\s\([\d.]+ms\))?\s*$/gm)) {
    const t = m[1].trim()
    if (!seen.has(t)) { seen.add(t); titles.push(t) }
  }
  return titles
}

/** 判定 expect 是否锚定在套件源码的 it/test 标题字面量行内（d4ec135 教训：expect 钉断言
 *  message 时 classify 必 killed-unrelated——failingTitles 只抽标题面，且首个失败断言
 *  即中止 it）。行内判定口径：expect 出现于同时含 it(/test( 调用的行（仓规标题单行）。 */
export function expectTitleAnchored(suiteTexts, expect) {
  for (const text of suiteTexts) {
    for (const line of text.split(/\r?\n/)) {
      if (/\b(?:it|test)\s*\(/.test(line) && line.includes(expect)) return true
    }
  }
  return false
}

/** build-broke 注记用的构建输出尾部（压成单行；retro 2026-11-30 第 11 项：失败病因须随状态可见，不再 --keep 手挖）。
 *  两流合并后 error 形行优先——tsc 诊断走 stdout、失败转储走 stderr（实调：纯 stderr 尾部只见 Command failed 壳）；
 *  error 形行 = tsc `error TS…` / esbuild `✘` / `[ERROR]`；无命中回落纯尾部。 */
export function stderrTail(r) {
  const text = [r && r.stderr, r && r.stdout].filter(Boolean).join('\n').trim()
  if (!text) return ''
  const lines = text.split('\n')
  const errLines = lines.filter((l) => /error TS\d+|✘|\[ERROR\]/.test(l))
  return (errLines.length > 0 ? errLines : lines).slice(-6).join(' | ').slice(-500)
}

/**
 * 判定一次变异的结果（纯函数）：
 *   survived        套件仍为绿（守卫未捕获该破坏）
 *   killed          预期用例（expect 子串）变红——守卫确实捕获了该破坏
 *   killed-unrelated 套件变红，但预期用例未红（被无关失败误杀，守卫实际缺失）——视为不通过
 * 未声明 expect 时，套件红即 killed（仅作兼容；清单应尽量声明）。
 */
export function classify({ exitCode, titles, expect }) {
  if (exitCode === 0) return 'survived'
  if (!expect) return 'killed'
  return titles.some((t) => t.includes(expect)) ? 'killed' : 'killed-unrelated'
}

/** 汇总结果：仅当所有变异均为 killed（即预期守卫均红）时 ok。 */
export function summarize(results) {
  const killed = results.filter((r) => r.status === 'killed').length
  const bad = results.filter((r) => r.status !== 'killed')
  return { ok: bad.length === 0, killed, total: results.length, bad }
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

  // 注册期校验（d4ec135 教训）：expect 必须锚定在 suite 的 it/test 标题字面量行——钉断言
  // message 时单点红验证在 working tree 可见、HEAD 整套复跑必 killed-unrelated。
  // suite 是 spawnSync 参数表：文件（tests/ 前缀）、node --test 旗标与旗标值混排——只读文件元素。
  for (const m of mutants) {
    if (m.expect === undefined) continue
    const texts = m.suite.filter((s) => s.startsWith('tests/')).map((s) => readFileSync(join(root, s), 'utf8'))
    if (!expectTitleAnchored(texts, m.expect)) {
      throw new Error(`mutant ${m.id}：expect「${m.expect}」未锚定在 ${m.suite.join(' ')} 的 it/test 标题字面量行——应钉标题而非断言 message；worktree 只见已提交内容，单点红验证须以提交后 HEAD 视角复验`)
    }
  }

  const tmp = mkdtempSync(join(tmpdir(), 'dshm-mutate-'))
  const wt = join(tmp, 'wt')
  const add = runSync(root, 'git', ['worktree', 'add', '--detach', wt, 'HEAD'])
  if (add.status !== 0) throw new Error(`git worktree add 失败：${add.stderr}`)
  // Windows 免特权形态：dir symlink 需开发者模式/管理员，EPERM 时回落 junction（免特权，
  // issue #108 发版轮 win32 实录）。know-how 028 教训：junction 不能留给 git worktree
  // remove——它会删穿 junction 指向的真身（恢复 = npm ci）。清理由此分两步：先 rmSync 只
  // 摘链本身（Node rm 对 reparse point 只 unlink 不跟进），再 worktree remove / prune。
  let linkMode = 'dir'
  try {
    symlinkSync(join(root, 'node_modules'), join(wt, 'node_modules'), 'dir')
  } catch (err) {
    if (err?.code !== 'EPERM') throw err
    linkMode = 'junction'
    symlinkSync(join(root, 'node_modules'), join(wt, 'node_modules'), 'junction')
  }

  const results = []
  const restore = (file) => runSync(wt, 'git', ['checkout', '--', file])
  // Windows + pnpm hoisted 装树兼容（issue #108 发版轮 win32 实录）：npm 是 .cmd shim
  // （spawnSync 无 shell 必败）且 pnpm 装树无 node_modules/npm 可直跑——build.mjs 本就是
  // 独立脚本（自引 esbuild/tsc），用 process.execPath 直跑，三平台一致。
  const build = () => runSync(wt, process.execPath, [join(wt, 'scripts', 'build.mjs')])
  // 断网守卫随套件预载（retro 2026-12-18 S2）：与 `npm test` 同口径，变异副本上的红必须来自被破坏的守卫，不得来自外网
  const suiteRun = (suite) => runSync(wt, 'node', ['--import', './tests/helpers/offline-guard.mjs', '--test', ...suite])
  let aborted = null
  try {
    // 基线：构建一次，再跑每个去重后的套件（未变异）——基线红则整轮中止
    const b0 = build()
    if (b0.status !== 0) throw new Error(`基线构建失败（exit ${b0.status}）：${(b0.stderr || b0.stdout || '(no output)').slice(-400)}`)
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
          // CRLF 归一化后再匹配：Windows worktree 检出为 CRLF，含 \n 的 needle 会恒 0 命中
          // （issue #108 发版轮 win32 实录：racewaiter-earlyreturn-reason-swapped /
          // registry-summary-profile-dropped 双双 needle-error）。归一化只影响匹配与本次
          // 写盘，restore 走 git checkout，检出 EOL 不受影响。
          const mutated = applyMutant(original.replace(/\r\n/g, '\n'), m.needle, m.replacement)
          writeFileSync(file, mutated)
          if (m.build) {
            const b = build()
            if (b.status !== 0) {
              rec = { ...rec, status: 'build-broke', note: `变异后构建失败（exit ${b.status}）：${stderrTail(b)}` }
            }
          }
          if (rec.status === null) {
            const r = suiteRun(m.suite)
            const titles = failingTitles(r.stdout + r.stderr)
            const status = classify({ exitCode: r.status, titles, expect: m.expect })
            const note = status === 'survived'
              ? '守卫未捕获此破坏（套件仍为绿）'
              : status === 'killed'
                ? (m.expect ? `预期用例变红：${m.expect}` : `套件变红：${titles[0] ?? `exit ${r.status}`}`)
                : `预期用例「${m.expect}」未红；实际变红的是：${titles.slice(0, 3).join(' | ') || `exit ${r.status}`}`
            rec = { ...rec, status, note, titles: titles.slice(0, 5) }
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
      if (linkMode === 'junction') rmSync(join(wt, 'node_modules'), { recursive: true, force: true })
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
