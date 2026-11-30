/**
 * 2026-09-05 dsh-better-sidebar 安装失败回归：
 * pnpm `--reporter=ndjson` 的错误行 ~1.2KB，错误码/信息/hint 在行首、栈帧在行尾。
 * runCommand 旧实现盲取末 800 字符 → ERR_PNPM_IGNORED_BUILDS 与 node-pty 关键字全丢，
 * isPrepareBlocked 匹配不到 → dangerouslyAllowAllBuilds 自愈重试从未触发，
 * 安装直接失败回滚，用户只看到一屏 pnpm 栈帧。
 * 验收：长输出失败时错误码必须在异常信息里存活，isPrepareBlocked 能接住并触发重试。
 * 运行：npm run build && node --test tests/run-command-error-digest.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { errorDigest, isPrepareBlocked, normalizeKillGrace, runCommand } from '../lib/core/dsh-cli.js'

/** 与线上事故同形的 pnpm ndjson 错误行（栈帧拉满到 >800 字符）。 */
const NDJSON_IGNORED_BUILDS_LINE = JSON.stringify({
  time: 1788619870685,
  hostname: 'bmc-build-server1',
  level: 'error',
  name: 'pnpm',
  code: 'ERR_PNPM_IGNORED_BUILDS',
  hint: 'Run "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
  err: {
    message: 'Ignored build scripts: node-pty@1.1.0',
    code: 'ERR_PNPM_IGNORED_BUILDS',
    stack: [
      'pnpm: Ignored build scripts: node-pty@1.1.0',
      ...Array.from(
        { length: 8 },
        (_, i) => `    at async frame${i} (file:///bmc/iasi/.cache/node/corepack/v1/pnpm/11.25.0/dist/pnpm.mjs:${223210 + i * 100}:11)`,
      ),
    ].join('\n'),
  },
})

function ndjsonOutput({ progressLines = 3 } = {}) {
  const progress = Array.from({ length: progressLines }, (_, i) =>
    JSON.stringify({ time: 1788619870000 + i, level: 'info', name: 'pnpm:progress', status: 'fetched', packageId: `dep-${i}@1.0.0` }))
  return [...progress, NDJSON_IGNORED_BUILDS_LINE].join('\n')
}

describe('errorDigest：失败摘要必须让错误码在长输出里存活', () => {
  it('ndjson 错误行超长时提取 code — message — hint，丢弃栈帧', () => {
    assert.ok(NDJSON_IGNORED_BUILDS_LINE.length > 800, 'fixture 应超过旧实现的 800 字符截断线')
    const digest = errorDigest(ndjsonOutput())
    assert.ok(digest.includes('ERR_PNPM_IGNORED_BUILDS'), `错误码应存活：${digest.slice(0, 200)}`)
    assert.ok(digest.includes('node-pty@1.1.0'), '触发构建的包名应存活')
    assert.ok(digest.includes('approve-builds'), '修复 hint 应保留')
    assert.ok(!digest.includes('at async frame'), '栈帧噪音应被丢弃')
  })

  it('preamble 行数多、错误行在末尾时仍能命中（从后往前扫）', () => {
    const digest = errorDigest(ndjsonOutput({ progressLines: 50 }))
    assert.ok(digest.includes('ERR_PNPM_IGNORED_BUILDS'))
    assert.ok(digest.includes('node-pty@1.1.0'))
  })

  it('短输出原样透传（不改变短报错的行为）', () => {
    const short = 'npm error missing script: build'
    assert.equal(errorDigest(short), short)
  })

  it('纯文本长输出保留含 ERR_ 码的行', () => {
    const noise = Array.from({ length: 40 }, (_, i) => `progress step ${i} ok`).join('\n')
    const out = `${noise}\nERR_PNPM_OUTDATED_LOCKFILE: your lockfile is outdated\n${'x'.repeat(900)}`
    const digest = errorDigest(out)
    assert.ok(digest.includes('ERR_PNPM_OUTDATED_LOCKFILE'))
  })

  it('无任何可识别标记时退回尾部截断（向后兼容）', () => {
    const out = Array.from({ length: 100 }, (_, i) => `plain line ${i}`).join('\n')
    const digest = errorDigest(out)
    assert.ok(digest.length <= 800)
    assert.equal(digest, out.trim().slice(-800), '应是完整输出的末 800 字符')
  })

  it('空输出返回空串（runCommand 层继续报 no output）', () => {
    assert.equal(errorDigest('   \n  '), '')
  })
})

describe('runCommand：失败异常必须能被 isPrepareBlocked 接住（端到端回归）', () => {
  it('长 ndjson IGNORED_BUILDS 输出 → 异常含错误码，isPrepareBlocked 命中', async () => {
    const script = `process.stdout.write(${JSON.stringify(ndjsonOutput() + '\n')});process.exit(1)`
    await assert.rejects(
      runCommand(process.execPath, ['-e', script], { timeoutMs: 15_000 }),
      (err) => {
        const text = err instanceof Error ? err.message : String(err)
        assert.ok(text.startsWith('命令失败 (exit 1)'), `应保留退出码前缀：${text.slice(0, 80)}`)
        assert.ok(text.includes('ERR_PNPM_IGNORED_BUILDS'), `错误码必须存活（旧实现被尾截丢弃）：${text.slice(0, 200)}`)
        assert.ok(text.includes('node-pty@1.1.0'), '包名必须存活')
        assert.equal(isPrepareBlocked(text), true, 'isPrepareBlocked 必须命中，否则构建拦截分类（needs-builds → 结构化请示）不会触发（全量兜底已退役，ADR-0002 修订节）')
        return true
      },
    )
  })

  it('R4a：调用前已 abort 的 signal → 立即拒绝且不启动子进程（marker 不存在）', async () => {
    const marker = join(tmpdir(), `dshm-preabort-${process.pid}-${Date.now()}.marker`)
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(
      runCommand(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`], {
        timeoutMs: 15_000,
        signal: ac.signal,
      }),
      (err) => err.name === 'AbortError' && /命令已取消/.test(err.message),
    )
    assert.equal(existsSync(marker), false, '子进程不得被启动')
  })

  it('R4a：运行中 abort → 子进程被杀且快速拒绝', async () => {
    const ac = new AbortController()
    const startedAt = Date.now()
    const pending = runCommand(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      timeoutMs: 60_000,
      signal: ac.signal,
    })
    setTimeout(() => ac.abort(), 50)
    await assert.rejects(pending, (err) => err.name === 'AbortError')
    assert.ok(Date.now() - startedAt < 10_000, 'abort 应快速生效')
  })

  // T5/F1（复审补充）：settle 必须等子进程真正退出；忽略 SIGTERM 的子进程由 SIGKILL 升级兜底
  // ⚠️ 平台边界：本组契约（SIGTERM 宽限 + 组存活轮询 + SIGKILL 升级）依赖 POSIX 进程组语义。
  // Windows 无进程组（detached 不生效、kill 即 TerminateProcess 直接终止 direct child），
  // 「settle 必须等 grace」的前提到处不成立——这些时序断言仅 POSIX 执行。
  const POSIX_ONLY = process.platform === 'win32' ? '依赖 POSIX 进程组/SIGTERM 语义，Windows 不适用' : false
  const IGNORING_CHILD = (marker, delayMs, ready) =>
    `process.on('SIGTERM', () => {}); ${ready ? `require('fs').writeFileSync(${JSON.stringify(ready)}, 'x'); ` : ''}setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'x') }, ${delayMs})`

  it('F1/T5：abort 后子进程忽略 SIGTERM → grace 升级 SIGKILL，reject 晚于 child 退出，marker 永不写出', { skip: POSIX_ONLY }, async (t) => {
    const marker = join(tmpdir(), `dshm-kill-abort-${process.pid}-${Date.now()}.marker`)
    // 就绪门（执行评审 E5，同 F1-R 族）：SIGTERM 免疫注册后写 ready——ready ⇒ abort 时组
    // 非空。载荷下 exec 未完成时 SIGTERM 走默认动作击杀、组空快 reject 属合法（实测 115ms
    // 假红即此形态），跳过下界。
    const ready = join(tmpdir(), `dshm-kill-abort-ready-${process.pid}-${Date.now()}.marker`)
    const ac = new AbortController()
    const startedAt = Date.now()
    const pending = runCommand(process.execPath, ['-e', IGNORING_CHILD(marker, 1500, ready)], {
      timeoutMs: 60_000,
      signal: ac.signal,
      killGraceMs: 400,
    })
    const readyDeadline = Date.now() + 3000
    while (!existsSync(ready) && Date.now() < readyDeadline) await new Promise((r) => setTimeout(r, 25))
    const groupArmed = existsSync(ready)
    if (!groupArmed) t.diagnostic('child 3s 未就绪（载荷）——组空快 reject 属合法，跳过下界断言')
    setTimeout(() => ac.abort(), 100)
    await assert.rejects(pending, (err) => err.name === 'AbortError')
    const elapsed = Date.now() - startedAt
    if (groupArmed) assert.ok(elapsed >= 400, `reject 必须等到子进程真正退出（SIGKILL 宽限后），实际 ${elapsed}ms`)
    await new Promise((r) => setTimeout(r, 2500)) // 越过 marker 计划写出时刻
    assert.equal(existsSync(marker), false, 'SIGKILL 必须先于 marker 写出——子进程不得在 reject 后继续写文件')
  })

  it('F1/T5：超时同样升级 SIGKILL 并等待退出', { skip: POSIX_ONLY }, async (t) => {
    const marker = join(tmpdir(), `dshm-kill-timeout-${process.pid}-${Date.now()}.marker`)
    const ready = join(tmpdir(), `dshm-kill-timeout-ready-${process.pid}-${Date.now()}.marker`)
    const startedAt = Date.now()
    const pending = runCommand(process.execPath, ['-e', IGNORING_CHILD(marker, 1500, ready)], {
      timeoutMs: 200,
      killGraceMs: 400,
    })
    // round-2 P9：timeout 拒绝可能落在就绪门轮询的「无处理器窗口」内（子进程启动慢于 200ms
    // 的场合——探针模块图开销/慢机实测），早挂 no-op catch 防进程级 unhandledRejection；
    // 断言面由下方 assert.rejects(pending) 完整承接，不受影响。
    pending.catch(() => {})
    // 就绪门同 F1-R/C：ready 在 timeout 时刻（start+200）前出现 ⇒ 组非空，下界成立；
    // 未及就绪（载荷）则组空快 reject 属合法，跳过下界
    const readyDeadline = Date.now() + 3000
    while (!existsSync(ready) && Date.now() < readyDeadline) await new Promise((r) => setTimeout(r, 25))
    const groupArmed = existsSync(ready) && Date.now() - startedAt <= 200
    if (!groupArmed) t.diagnostic('child 未在 timeout 前就绪（载荷）——跳过下界断言')
    await assert.rejects(pending, (err) => /命令超时 200ms/.test(err.message))
    const elapsed = Date.now() - startedAt
    if (groupArmed) assert.ok(elapsed >= 400, `超时 reject 必须等到子进程退出，实际 ${elapsed}ms`)
    await new Promise((r) => setTimeout(r, 2500))
    assert.equal(existsSync(marker), false, '被超时停止的子进程不得继续写文件')
  })

  // F1-R（第三轮复审）：direct child close ≠ 进程组停止——detached leader 提前退出、
  // 同组 grandchild 忽略 SIGTERM 时，settle 必须等整组消失（SIGKILL 兜底）。

  /** leader 脚本：派生同组 grandchild（stdio ignore，不持有 leader 管道），SIGTERM 时自己退出。 */
  const TREE_LEADER = (grandchild) =>
    `const g = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' }); `
    + `process.on('SIGTERM', () => process.exit(0)); `
    + `setInterval(() => {}, 1000); void g;`

  it('F1-R/A：detached leader 先退、grandchild 忽略 SIGTERM → settle 等组消失，marker 不写出', { skip: POSIX_ONLY }, async (t) => {
    const marker = join(tmpdir(), `dshm-tree-abort-${process.pid}-${Date.now()}.marker`)
    // 就绪门（执行评审 E5）：grandchild 先注册 SIGTERM 免疫再写 ready——ready ⇒ abort 时
    // 组内必有免疫者，下界断言前提成立。载荷下 grandchild 未及 exec 时组空、快 settle 是
    // 合法行为（实拍 112ms 假红即此形态），此时跳过下界只保留 marker 安全断言。
    const ready = join(tmpdir(), `dshm-tree-abort-ready-${process.pid}-${Date.now()}.marker`)
    const grandchild = `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(ready)}, 'x'); setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'x') }, 1500)`
    const ac = new AbortController()
    const startedAt = Date.now()
    const pending = runCommand(process.execPath, ['-e', TREE_LEADER(grandchild)], {
      timeoutMs: 60_000,
      signal: ac.signal,
      killGraceMs: 400,
      detached: true,
    })
    const readyDeadline = Date.now() + 3000
    while (!existsSync(ready) && Date.now() < readyDeadline) await new Promise((r) => setTimeout(r, 25))
    const groupArmed = existsSync(ready)
    if (!groupArmed) t.diagnostic('grandchild 3s 未就绪（载荷）——组空快 settle 属合法，跳过下界断言')
    setTimeout(() => ac.abort(), 100)
    await assert.rejects(pending, (err) => err.name === 'AbortError')
    const elapsed = Date.now() - startedAt
    if (groupArmed) assert.ok(elapsed >= 400, `leader close（~200ms）不得提前 settle，必须等组消失（grace 后 SIGKILL），实际 ${elapsed}ms`)
    await new Promise((r) => setTimeout(r, 2500)) // 越过 grandchild marker 计划写出时刻
    assert.equal(existsSync(marker), false, '同组 grandchild 必须被组 SIGKILL，不得在 settle 后写文件')
  })

  it('F1-R/C：timeout 同款进程树终止——leader 退出后组内幸存者由 SIGKILL 收口', { skip: POSIX_ONLY }, async (t) => {
    const marker = join(tmpdir(), `dshm-tree-timeout-${process.pid}-${Date.now()}.marker`)
    const ready = join(tmpdir(), `dshm-tree-timeout-ready-${process.pid}-${Date.now()}.marker`)
    const grandchild = `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(ready)}, 'x'); setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'x') }, 1500)`
    const startedAt = Date.now()
    const pending = runCommand(process.execPath, ['-e', TREE_LEADER(grandchild)], {
      timeoutMs: 200,
      killGraceMs: 400,
      detached: true,
    })
    // round-2 P9（评审复现的红主现场）：timeout 拒绝落在就绪门轮询的「无处理器窗口」内
    // （failureType=unhandledRejection 亲取——子进程启动被探针模块图开销推过 200ms 时）。
    // 早挂 no-op catch 防进程级 unhandledRejection；断言面由下方 assert.rejects(pending)
    // 完整承接：快路径 groupArmed 下界断言原样生效，慢路径走既有 diagnostic 跳过分支。
    pending.catch(() => {})
    // 就绪门同 F1-R/A：ready 在 timeout 时刻（start+200）之前出现 ⇒ 组非空，下界成立；
    // 未及就绪（载荷）则组空快 settle 属合法，跳过下界。timeoutMs 维持 200 不动——
    // 调大会把 SIGKILL（start+600）逼近 grandchild marker 时刻（born+1500），塌缩安全边际。
    const readyDeadline = Date.now() + 3000
    while (!existsSync(ready) && Date.now() < readyDeadline) await new Promise((r) => setTimeout(r, 25))
    const groupArmed = existsSync(ready) && Date.now() - startedAt <= 200
    if (!groupArmed) t.diagnostic('grandchild 未在 timeout 前就绪（载荷）——跳过下界断言')
    await assert.rejects(pending, (err) => /命令超时 200ms/.test(err.message))
    const elapsed = Date.now() - startedAt
    if (groupArmed) assert.ok(elapsed >= 400, `必须等整组消失后才 settle，实际 ${elapsed}ms`)
    await new Promise((r) => setTimeout(r, 2500))
    assert.equal(existsSync(marker), false, 'timeout 的进程树终止必须覆盖 grandchild')
  })

  // Y1（第四轮复审）：killGrace 归一——显式 0 = 立即 SIGKILL；负数/垃圾值回落缺省
  it('Y1：normalizeKillGrace 表——0/非负有限数通过；负数/NaN/Infinity/垃圾值 → null（回落缺省）', () => {
    assert.equal(normalizeKillGrace(0), 0, '显式 0 表示立即 SIGKILL，不得被 || 缺省吞掉')
    assert.equal(normalizeKillGrace('0'), 0)
    assert.equal(normalizeKillGrace(400), 400)
    assert.equal(normalizeKillGrace('400'), 400)
    assert.equal(normalizeKillGrace(-1), null)
    assert.equal(normalizeKillGrace('abc'), null)
    assert.equal(normalizeKillGrace(Infinity), null)
    assert.equal(normalizeKillGrace(NaN), null)
  })

  it('Y1：DSH_KILL_GRACE_MS=0 → 立即 SIGKILL（未被吞成缺省 5s）', async () => {
    const marker = join(tmpdir(), `dshm-grace0-${process.pid}-${Date.now()}.marker`)
    process.env.DSH_KILL_GRACE_MS = '0'
    try {
      const ac = new AbortController()
      const startedAt = Date.now()
      const pending = runCommand(process.execPath, ['-e', IGNORING_CHILD(marker, 1200)], {
        timeoutMs: 60_000,
        signal: ac.signal,
      })
      setTimeout(() => ac.abort(), 100)
      await assert.rejects(pending, (err) => err.name === 'AbortError')
      const elapsed = Date.now() - startedAt
      assert.ok(elapsed < 2000, `grace=0 应立即升级 SIGKILL（实际 ${elapsed}ms，疑似被吞成缺省）`)
      await new Promise((r) => setTimeout(r, 2000))
      assert.equal(existsSync(marker), false)
    } finally {
      delete process.env.DSH_KILL_GRACE_MS
    }
  })

  it('exit 0 仍然正常解析（不误伤成功路径）', async () => {
    const out = await runCommand(process.execPath, ['-e', 'console.log("ok")'], { timeoutMs: 15_000 })
    assert.ok(out.includes('ok'))
  })

  it('短报错的普通命令失败仍带原始输出', async () => {
    await assert.rejects(
      runCommand(process.execPath, ['-e', 'console.error("boom-detail");process.exit(3)'], { timeoutMs: 15_000 }),
      (err) => {
        const text = err instanceof Error ? err.message : String(err)
        assert.ok(text.startsWith('命令失败 (exit 3)'))
        assert.ok(text.includes('boom-detail'))
        return true
      },
    )
  })
})

// ---------- 2026-11-30 dsh-ops 安装五连败回归（retro 第 4 项）：timeout 行的 resource/attempts 必须存活 ----------

/** 与线上事故同形的 pnpm timeout 错误行：err.code 是数字（undici 23）、定位线索在顶层 resource/attempts。 */
const NDJSON_TIMEOUT_LINE = JSON.stringify({
  time: 1796006938493,
  hostname: 'bmc-build-server1',
  pid: 7,
  level: 'error',
  name: 'pnpm',
  attempts: 3,
  resource: 'https://registry.npmjs.org/dsh-ops/-/dsh-ops-0.5.7.tgz',
  prefix: '/bmc/iasi/.dsh/profiles/web',
  pkgsStack: [],
  err: {
    name: 'TimeoutError',
    message: 'The operation was aborted due to timeout',
    code: 23,
    stack: [
      'TimeoutError: The operation was aborted due to timeout',
      ...Array.from(
        { length: 10 },
        (_, i) => `    at async frame${i} (node:internal/abort_controller:${210 + i * 100}:9)`,
      ),
    ].join('\n'),
  },
})

describe('errorDigest：timeout 行的 resource/attempts 必须存活（2026-11-30 dsh-ops 五连败）', () => {
  it('裸 message 行带顶层 resource/attempts 时一并提取（数字 code 不冒充 ERR 码）', () => {
    assert.ok(NDJSON_TIMEOUT_LINE.length > 800, 'fixture 应超过 800 字符截断线')
    const digest = errorDigest(NDJSON_TIMEOUT_LINE + '\n' + 'x'.repeat(900))
    assert.ok(digest.includes('The operation was aborted due to timeout'), `message 应存活：${digest.slice(0, 200)}`)
    assert.ok(digest.includes('https://registry.npmjs.org/dsh-ops/-/dsh-ops-0.5.7.tgz'), `resource 应存活：${digest}`)
    assert.ok(digest.includes('attempts:3'), `attempts 应存活：${digest}`)
    const order = [digest.indexOf('aborted due to timeout'), digest.indexOf('registry.npmjs.org'), digest.indexOf('attempts:3')]
    assert.ok(order[0] !== -1 && order[0] < order[1] && order[1] < order[2], `顺序应为 message — resource — attempts：${digest}`)
  })

  it('无 resource/attempts 的行输出形态不变（向后兼容）', () => {
    const digest = errorDigest(ndjsonOutput())
    assert.ok(digest.includes('ERR_PNPM_IGNORED_BUILDS'))
    assert.ok(!digest.includes('attempts:'), '无 attempts 字段时不得出现 attempts 片段')
  })
})
