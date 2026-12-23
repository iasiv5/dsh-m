/**
 * Task 2：Profile 变更事务（install-npm 门）——两阶段不变量、B1/B2/B3、四分支结果、
 * FIFO 互斥、畸形 request、phase-aware INTERNAL_ERROR、renderFailure 契约、原语加固。
 * 运行：npm run build && node --test tests/profile-transaction.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, mkdirSync, rmSync, mkdtempSync, existsSync } from 'node:fs'
import { readdir, rename as realRename, open as realOpen } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  runProfileTransaction,
  renderFailure,
  TransactionError,
  makeNpmWarmPackument,
} from '../lib/core/profile-transaction.js'
import { snapshotFiles, atomicWriteFile } from '../lib/core/npm-integrity.js'
import { classifyPnpmError, PNPM_OUTCOME_CODES } from '../lib/core/dsh-cli.js'
import { parse as yamlParse } from 'yaml'
import { _setProjectionIoForTests } from '../lib/core/generation-projection.js'

// ---------- fixtures（事故同形摘要；Task 11 起共享 tests/fixtures/pnpm-errors.mjs） ----------

const sha512 = (tag) => `sha512-${tag}${'A'.repeat(20)}`
const OVERRIDE = { '@deepseek-ai/dsh-credentials-local': '0.1.1-rc.2' }

const CONFIG_MISMATCH = '命令失败 (exit 1): ERR_PNPM_LOCKFILE_CONFIG_MISMATCH Cannot proceed with the frozen installation. The current "overrides" configuration doesn\'t match the value found in the lockfile'
const _OUTDATED_LOCKFILE = '命令失败 (exit 1): ERR_PNPM_OUTDATED_LOCKFILE Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date'
const NO_MATCHING = '命令失败 (exit 1): ERR_PNPM_NO_MATCHING_VERSION No matching version found for pkg-a@1.2.3'

function lockFile({ pkg = 'existing', version = '1.0.0', integrity = sha512('old'), overrides = OVERRIDE, withOverrides = true } = {}) {
  const overrideLines = withOverrides
    ? `overrides:\n${Object.entries(overrides).map(([k, v]) => `  '${k}': ${v}`).join('\n')}\n\n`
    : ''
  return `lockfileVersion: '9.0'

${overrideLines}importers:
  .:
    dependencies:
      ${pkg}:
        specifier: ${version}
        version: ${version}

packages:
  ${pkg}@${version}:
    resolution: {integrity: ${integrity}}
`
}

function manifest(doc) {
  return JSON.stringify(doc, null, 2) + '\n'
}

function makeProfile(files) {
  const dir = mkdtempSync(join(tmpdir(), 'dshm-tx-'))
  for (const [name, content] of Object.entries(files || {})) writeFileSync(join(dir, name), content)
  return dir
}

const PATHS = (dir) => ({
  pkg: join(dir, 'package.json'),
  lock: join(dir, 'pnpm-lock.yaml'),
  ws: join(dir, 'pnpm-workspace.yaml'),
})
const bytesOf = (dir) => {
  const p = PATHS(dir)
  return [readFileSync(p.pkg), readFileSync(p.lock), readFileSync(p.ws)]
}

/** mock runner：script[op] = 按序 step 函数数组（返回 RunnerOutcome 或 throw）；记录调用与 in-flight 峰值 */
function mockRunner(script = {}) {
  const calls = { add: [], remove: [], frozen: [], rebuild: [] }
  let inFlight = 0
  let peak = 0
  const op = (name) => async (arg, signal) => {
    inFlight += 1
    peak = Math.max(peak, inFlight)
    try {
      calls[name].push({ arg, signal })
      const seq = script[name] || []
      const step = seq[Math.min(calls[name].length - 1, seq.length - 1)]
      if (!step) return { class: 'ok', output: `${name}-ok` }
      return await step(arg, signal, calls[name].length)
    } finally {
      inFlight -= 1
    }
  }
  return {
    runner: { add: op('add'), remove: op('remove'), frozenInstall: op('frozen'), rebuildInstall: op('rebuild') },
    calls,
    peak: () => peak,
  }
}

const ok = (output = 'ok') => async () => ({ class: 'ok', output })
const failWith = (text) => async () => ({ ...classifyPnpmError(text), output: text })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const healCodes = (r) => r.healActions.map((h) => h.code)
const baseTx = (dir, runner, extra = {}) => ({
  runner: () => runner,
  profileDir: dir,
  retryDelaysMs: [0, 0],
  ...extra,
})

describe('install-npm：两阶段不变量', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('①参数化：add 破坏性写入后 verify 必炸 → rolled-back + 字节还原 + 收敛通过', async () => {
    const files = {
      'package.json': manifest({ name: 's', private: true, pnpm: { overrides: OVERRIDE }, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    }
    dir = makeProfile(files)
    const before = bytesOf(dir)
    const { runner } = mockRunner({
      // 破坏性写入：manifest 丢 pnpm 键且缺 pkg-a 依赖（DEP_MISSING_AFTER_ADD）
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), 'garbage')
        return { class: 'ok', output: 'added' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.ok, false)
    assert.equal(r.failure.code, 'DEP_MISSING_AFTER_ADD')
    assert.equal(r.snapshotRestoreVerified, true, '还原后重读比对通过')
    assert.equal(r.profileConverged, true, '收敛阶梯通过')
    assert.ok(healCodes(r).includes('ROLLBACK_BYTES_RESTORED'))
    assert.deepEqual(bytesOf(dir), before, '三文件最终字节 === before')
  })

  it('②B2 改写专项：frozen 两次 CONFIG_MISMATCH → 对齐 + 重建记录在案（不断言字节等同）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner, calls } = mockRunner({
      add: [failWith('命令失败 (exit 1): ERR_PNPM_PEERS_PUBLISH conflict')],
      frozen: [failWith(CONFIG_MISMATCH), failWith(CONFIG_MISMATCH)],
      rebuild: [ok('rebuilt')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.profileConverged, true)
    assert.ok(healCodes(r).includes('B2_OVERRIDES_ALIGNED'), `heals=${healCodes(r)}`)
    assert.ok(healCodes(r).includes('B2_LOCKFILE_REBUILT'))
    assert.equal(calls.rebuild.length, 1, '重建只跑一次')
    // 收敛改写只经记录路径发生：manifest 被对齐写入 overrides
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.pnpm?.overrides, OVERRIDE, 'B2 对齐写入了 lockfile 记录的 overrides')
  })

  it('③B1 复验失败 → POST_MUTATION_CONVERGENCE_FAILED 进回滚；回滚后 frozen ok → rolled-back', async () => {
    dir = makeProfile({
      'package.json': manifest({ name: 's', private: true, pnpm: { overrides: OVERRIDE }, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const { runner, calls } = mockRunner({
      // 安装成功但 manifest 丢 pnpm 键 → B1 找回 → frozen 复验必炸
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
        return { class: 'ok', output: 'added' }
      }],
      frozen: [failWith(CONFIG_MISMATCH), ok('frozen-ok')],   // B1 复验炸；回滚后收敛通过
      rebuild: [failWith(CONFIG_MISMATCH)],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back', `实际 ${r.status}`)
    assert.equal(r.failure.code, 'POST_MUTATION_CONVERGENCE_FAILED')
    assert.equal(r.profileConverged, true)
    assert.ok(healCodes(r).includes('B1_MANIFEST_KEYS_RESTORED'))
    assert.ok(healCodes(r).includes('B1_FROZEN_REVERIFY_FAILED'))
    assert.deepEqual(bytesOf(dir), before, '回滚后三文件字节还原')
    assert.equal(calls.frozen.length, 2, 'B1 复验一次 + 回滚收敛一次')
  })

  it('③b B1 复验失败且回滚后 frozen/rebuild 全失败 → manual-repair、profileConverged:false', async () => {
    dir = makeProfile({
      // pkg-a 原本已存在（originallyAbsent=false，不落入补移除兜底）
      'package.json': manifest({ name: 's', private: true, pnpm: { overrides: OVERRIDE }, dependencies: { existing: '^1.0.0', 'pkg-a': '1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
        return { class: 'ok', output: 'added' }
      }],
      frozen: [failWith(CONFIG_MISMATCH)],
      rebuild: [failWith('命令失败 (exit 1): 重建也炸了')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair')
    assert.equal(r.snapshotRestoreVerified, true, '字节还原本身成功')
    assert.equal(r.profileConverged, false, '收敛失败')
    assert.ok(renderFailure(r).includes('人工修复'))
  })

  it('补移除后复验通过才 rolled-back：remove ok + verify gone + frozen 再收敛成功（R1）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner, calls } = mockRunner({
      add: [failWith(NO_MATCHING), failWith(NO_MATCHING), failWith(NO_MATCHING)],
      // conv1: frozen(1) CM → align → frozen(2) CM → rebuild(1) 失败；remove ok；conv2: frozen(3) 通过
      frozen: [failWith(CONFIG_MISMATCH), failWith(CONFIG_MISMATCH), ok('frozen-ok-after-remove')],
      rebuild: [failWith('重建失败')],
      remove: [ok('removed')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back', `实际 ${r.status}`)
    assert.ok(healCodes(r).includes('ROLLBACK_FALLBACK_REMOVED'))
    assert.ok(healCodes(r).includes('ROLLBACK_CONVERGED_FROZEN'), '补移除后 frozen 复验在案')
    assert.equal(r.snapshotRestoreVerified, true)
    assert.equal(r.profileConverged, true)
    assert.equal(calls.remove.length, 1)
  })

  it('补移除成功但 frozen 复验仍失败 → manual-repair + profileConverged:false（R1）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner, calls } = mockRunner({
      add: [failWith(NO_MATCHING), failWith(NO_MATCHING), failWith(NO_MATCHING)],
      frozen: [failWith(CONFIG_MISMATCH)],   // 每次都失配（含补移除后的复验）
      rebuild: [failWith('重建失败')],
      remove: [ok('removed')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair', 'remove ok 不等于收敛已证')
    assert.equal(r.snapshotRestoreVerified, true, '字节还原本身成功')
    assert.equal(r.profileConverged, false)
    assert.ok(healCodes(r).includes('ROLLBACK_FALLBACK_REMOVED'))
    assert.equal(calls.remove.length, 1)
  })

  it('T2 非真空：remove 谎报 ok 但把依赖重新插回 manifest → verify-gone 拦截，不再进第二轮收敛', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner, calls } = mockRunner({
      add: [failWith(NO_MATCHING), failWith(NO_MATCHING), failWith(NO_MATCHING)],
      frozen: [failWith(CONFIG_MISMATCH)],   // conv1：frozen(1) CM → align → frozen(2) CM
      rebuild: [failWith('重建失败')],
      remove: [async () => {
        // 声称成功，却把 pkg-a 写回 manifest（模拟命令撒谎/竞态）——verify-gone 必须拦截
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        return { class: 'ok', output: 'removed' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair', 'remove ok 但依赖仍在 ≠ 收敛')
    assert.equal(r.snapshotRestoreVerified, true)
    assert.equal(r.profileConverged, false)
    assert.ok(healCodes(r).includes('ROLLBACK_FALLBACK_REMOVED'))
    assert.equal(calls.frozen.length, 2, 'verify-gone 失败后不得进入第二轮 frozen 收敛')
    assert.notEqual(r.status, 'rolled-back')
  })

  it('快照恢复失败 + 补移除成功 → 只作补偿记录，manual-repair 且事实字段如实（R1）', {
    // ⚠️ 平台边界：注入手法（package.json 变目录让 rename 失败）是 POSIX 语义——
    // Windows 上 npm-integrity 原子写的 EPERM 备份协议会合法地把目录挪走再落盘，
    // 恢复成功、终态为 rolled-back（产品预期行为），manual-repair 路径无法用此注入复现。
    skip: process.platform === 'win32' ? '注入手法为 POSIX 语义，Windows 的 EPERM 备份协议会合法救回该失败' : false,
  }, async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [async () => {
        // 把 package.json 变成目录：快照恢复的 rename 必然失败（ENOTDIR/EISDIR）
        rmSync(join(dir, 'package.json'))
        mkdirSync(join(dir, 'package.json'))
        return { class: 'hard-fail', output: 'add failed' }
      }],
      remove: [ok('removed')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair', `实际 ${r.status}`)
    assert.equal(r.snapshotRestoreVerified, false, '还原未验证必须如实报告')
    assert.equal(r.profileConverged, false)
    assert.ok(healCodes(r).includes('ROLLBACK_FALLBACK_REMOVED'), '移除作为补偿动作记录在案')
    assert.ok(renderFailure(r).includes('人工修复'))
  })

  it('④快照失败 → rejected + SNAPSHOT_FAILED + 三文件字节未动（package.json 为目录 → EISDIR）', async () => {
    dir = makeProfile({
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    mkdirSync(join(dir, 'package.json')) // readFile 必然 EISDIR，非 ENOENT → throw
    const before = [readFileSync(join(dir, 'pnpm-lock.yaml')), readFileSync(join(dir, 'pnpm-workspace.yaml'))]
    const { runner, calls } = mockRunner({})
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rejected')
    assert.equal(r.failure.code, 'SNAPSHOT_FAILED')
    assert.equal(r.snapshotRestoreVerified, false)
    assert.equal(r.profileConverged, false)
    assert.equal(calls.add.length, 0, '快照失败零 mutation')
    assert.deepEqual([readFileSync(join(dir, 'pnpm-lock.yaml')), readFileSync(join(dir, 'pnpm-workspace.yaml'))], before)
  })

  it('⑤B3：retryable-lag ×2 后 ok → warm ×2 + B3_LAG_RETRY ×2', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const warmCalls = []
    const { runner, calls } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        failWith(NO_MATCHING),
        async () => {
          writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
          writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
          return { class: 'ok', output: 'added' }
        },
      ],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner, { warmPackument: async (pkg, signal) => { warmCalls.push({ pkg, signal }) } }), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.equal(r.version, '1.2.3')
    assert.equal(calls.add.length, 3)
    assert.equal(warmCalls.length, 2, '每次重试前预热一次')
    assert.equal(warmCalls[0].pkg, 'pkg-a')
    const lags = healCodes(r).filter((c) => c === 'B3_LAG_RETRY')
    assert.equal(lags.length, 2)
    assert.equal(healCodes(r).filter((c) => c === 'B3_PACKUMENT_WARMED').length, 2)
  })

  it('⑤b B3 退避中 abort → 立即唤醒，终态含 ABORTED', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const ac = new AbortController()
    const { runner } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        async () => new Promise((_, reject) => {
          ac.signal.addEventListener('abort', () => {
            const err = new Error('命令已取消')
            err.name = 'AbortError'
            reject(err)
          }, { once: true })
        }),
      ],
    })
    const startedAt = Date.now()
    const pending = runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac.signal },
      baseTx(dir, runner, { retryDelaysMs: [60_000] }), makeScope(dir),
    )
    await sleep(80)
    ac.abort()
    const r = await pending
    assert.ok(Date.now() - startedAt < 5_000, 'abort 应立即唤醒而不是等满退避')
    assert.equal(r.failure.code, 'ABORTED')
    assert.equal(r.status, 'rolled-back', 'mutate 已开始，回滚不可取消')
  })

  it('⑦abort：排队前 abort → rejected 零写入；add 中途 abort（已写入）→ rolled-back 字节还原', async () => {
    // a) pre-mutation abort
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const ac = new AbortController()
    ac.abort()
    const { runner, calls } = mockRunner({ add: [ok('nope')] })
    const ra = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac.signal },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(ra.status, 'rejected')
    assert.equal(ra.failure.code, 'ABORTED')
    assert.equal(calls.add.length, 0)
    assert.deepEqual(bytesOf(dir), before, '零写入')

    // b) mid-mutation abort：mock add 先做破坏性写入再挂起，abort 后 throw AbortError
    const ac2 = new AbortController()
    const { runner: runner2 } = mockRunner({
      add: [() => new Promise((_, reject) => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { evil: '1' } }))
        ac2.signal.addEventListener('abort', () => {
          const err = new Error('命令已取消')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })],
      frozen: [ok('frozen-ok')],
    })
    const pending = runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac2.signal },
      baseTx(dir, runner2), makeScope(dir),
    )
    await sleep(60)
    ac2.abort()
    const rb = await pending
    assert.equal(rb.status, 'rolled-back')
    assert.equal(rb.failure.code, 'ABORTED')
    assert.equal(rb.snapshotRestoreVerified, true)
    assert.deepEqual(bytesOf(dir), before, '已写入场景字节还原')
  })

  it('⑧FIFO：真实 runProfileTransaction ×2 并发 → runner in-flight 峰值 ≤1', async () => {
    const dirA = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const dirB = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const shared = mockRunner({
      add: [async () => {
        await sleep(40)
        throw Object.assign(new Error('命令失败 (exit 1): ERR_PNPM_MISC'), {})
      }],
      frozen: [ok('frozen-ok')],
    })
    const [ra, rb] = await Promise.all([
      runProfileTransaction({ kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') }, baseTx(dirA, shared.runner), makeScope(dirA)),
      runProfileTransaction({ kind: 'install-npm', pkg: 'pkg-b', version: '2.0.0', integrity: sha512('good2') }, baseTx(dirB, shared.runner), makeScope(dirB)),
    ])
    assert.equal(ra.status, 'rolled-back')
    assert.equal(rb.status, 'rolled-back')
    assert.equal(shared.peak(), 1, `in-flight 峰值 ${shared.peak()}`)
    rmSync(dirA, { recursive: true, force: true })
    rmSync(dirB, { recursive: true, force: true })
  })

  it('⑩畸形 request：unsafe pkg / 空白 integrity → TypeError + 零调用零写入', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const factoryCalls = []
    const liveCalls = []
    const deps = {
      runner: () => { factoryCalls.push(1); return mockRunner().runner },
      profileDir: dir,
      setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return false },
    }
    for (const bad of [
      { kind: 'install-npm', pkg: '../evil', version: '1.2.3', integrity: sha512('good') },
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: '   ' },
    ]) {
      await assert.rejects(() => runProfileTransaction(bad, deps), TypeError)
    }
    assert.equal(factoryCalls.length, 0, 'runner factory 零调用')
    assert.equal(liveCalls.length, 0, 'setLiveDisabled 零调用')
    assert.deepEqual(bytesOf(dir), before, '三文件字节未变')
  })

  it('⑪INTERNAL_ERROR phase-aware：factory 快照前 throw → rejected；add 写后 throw → rolled-back 字节还原', async () => {
    // a) factory throw（快照前）
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const ra = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      { profileDir: dir, runner: () => { throw new Error('factory exploded') } },
      makeScope(dir),
    )
    assert.equal(ra.status, 'rejected')
    assert.equal(ra.failure.code, 'INTERNAL_ERROR')
    assert.deepEqual(bytesOf(dir), before, '文件未动')

    // b) add 先破坏性写入再 throw（未预期异常）→ 照常回滚
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { evil: '1' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), 'garbage')
        throw new Error('unexpected runner crash')
      }],
      frozen: [ok('frozen-ok')],
    })
    const rb = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(rb.status, 'rolled-back')
    assert.equal(rb.failure.code, 'INTERNAL_ERROR')
    assert.deepEqual(bytesOf(dir), before, '三文件字节还原')
  })

  it('⑫makeNpmWarmPackument：逐参传递 + 失败吞错', async () => {
    const seen = []
    const fetcher = async (pkg, timeoutMs, signal) => {
      seen.push({ pkg, timeoutMs, signal })
      if (pkg === 'boom') throw new Error('network down')
      return { versions: [] }
    }
    const warm = makeNpmWarmPackument(5_000, fetcher)
    const sig = new AbortController().signal
    await warm('pkg-a', sig)
    assert.deepEqual(seen, [{ pkg: 'pkg-a', timeoutMs: 5_000, signal: sig }], '(pkg, timeoutMs, signal) 逐参')
    await warm('boom') // 不抛
    assert.equal(seen.length, 2)
  })

  it('⑬warm 缺省：不提供 warmPackument 时 B3 仍退避重试（不预热不抛）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        async () => {
          writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
          writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
          return { class: 'ok', output: 'added' }
        },
      ],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.equal(healCodes(r).filter((c) => c === 'B3_LAG_RETRY').length, 1)
    assert.equal(healCodes(r).filter((c) => c === 'B3_PACKUMENT_WARMED').length, 0, '未绑定时跳过预热')
  })
})

describe('install-npm：构建审批未遂（安全修订 sfind-5dbc…）', () => {
  it('add 返回 buildApprovalNeeded → BUILD_APPROVAL_REQUIRED + pendingBuilds 透出，回滚字节还原', async () => {
    const dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    try {
      const before = bytesOf(dir)
      const { runner } = mockRunner({
        add: [async () => ({ class: 'needs-builds', output: '构建脚本被拦，等待逐项确认后重试：node-pty', buildApprovalNeeded: true, pendingBuilds: ['node-pty'] })],
        frozen: [ok('frozen-ok')],
      })
      const r = await runProfileTransaction(
        { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
        baseTx(dir, runner), makeScope(dir),
      )
      assert.equal(r.status, 'rolled-back')
      assert.equal(r.failure.code, 'BUILD_APPROVAL_REQUIRED')
      assert.deepEqual(r.failure.pendingBuilds, ['node-pty'])
      assert.ok(r.failure.note.includes('node-pty'))
      assert.deepEqual(bytesOf(dir), before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('deps.approvedBuilds → runner 工厂第三参透传（回显重试通道）', async () => {
    const dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    try {
      const seen = []
      const deps = {
        runner: (profileDir, profileName, opts) => { seen.push(opts); return mockRunner().runner },
        profileDir: dir,
        retryDelaysMs: [0, 0],
        approvedBuilds: ['node-pty'],
      }
      await runProfileTransaction({ kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') }, deps, makeScope(dir))
      assert.equal(seen.length, 1)
      assert.deepEqual(seen[0], { approvedBuilds: ['node-pty'] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('deps 无 approvedBuilds → 工厂第三参为 undefined（零漂移锚）', async () => {
    const dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    try {
      const seen = []
      const deps = {
        runner: (profileDir, profileName, opts) => { seen.push(opts); return mockRunner().runner },
        profileDir: dir,
        retryDelaysMs: [0, 0],
      }
      await runProfileTransaction({ kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') }, deps, makeScope(dir))
      assert.equal(seen[0], undefined)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('renderFailure 契约（legacy 文案逐字）', () => {
  const base = {
    kind: 'install-npm',
    healActions: [{ code: 'ROLLBACK_BYTES_RESTORED', note: '三文件已按快照逐字节还原并重读复验' }],
    output: '',
  }
  const rolled = {
    ...base,
    status: 'rolled-back',
    ok: false,
    failure: { code: 'ADD_FAILED', note: '命令失败 (exit 1): boom' },
    snapshotRestoreVerified: true,
    profileConverged: true,
  }

  it('安装失败，已回滚到安装前状态（…）：…', () => {
    assert.equal(
      renderFailure(rolled),
      '安装失败，已回滚到安装前状态（三文件已按快照逐字节还原并重读复验）：命令失败 (exit 1): boom',
    )
  })

  it('integrity 校验失败，已回滚到安装前状态（…）：…', () => {
    const r = { ...rolled, failure: { code: 'LOCK_INTEGRITY_MISMATCH', note: 'integrity 不一致：pkg@1.0.0' } }
    assert.ok(renderFailure(r).startsWith('integrity 校验失败，已回滚到安装前状态（'))
    assert.ok(renderFailure(r).endsWith('）：integrity 不一致：pkg@1.0.0'))
  })

  it('…依赖回滚也失败（…），profile 可能需要人工修复', () => {
    const r = {
      ...base,
      status: 'manual-repair',
      ok: false,
      failure: { code: 'ADD_FAILED', note: '命令失败 (exit 1): boom；依赖回滚也失败（frozen install 也失败）' },
      snapshotRestoreVerified: true,
      profileConverged: false,
    }
    assert.equal(
      renderFailure(r),
      '安装失败，命令失败 (exit 1): boom；依赖回滚也失败（frozen install 也失败），profile 可能需要人工修复',
    )
  })

  it('rejected：SNAPSHOT_FAILED / ABORTED 产出可读中文；committed 不入参（类型层拒绝）', () => {
    const rej = {
      kind: 'install-npm',
      status: 'rejected',
      ok: false,
      failure: { code: 'ABORTED', note: '客户端取消' },
      healActions: [],
      output: '',
      snapshotRestoreVerified: false,
      profileConverged: false,
    }
    const text = renderFailure(rej)
    assert.ok(text.includes('ABORTED') || text.includes('取消'), text)
    assert.ok(typeof text === 'string' && text.length > 0)
  })

  it('TransactionError.message === renderFailure(result)，result 原样可取', () => {
    const err = new TransactionError(rolled)
    assert.equal(err.message, renderFailure(rolled))
    assert.equal(err.result, rolled)
  })
})

describe('原语加固：snapshotFiles / atomicWriteFile（内部 fsOps 注入缝）', () => {  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dshm-prim-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('snapshotFiles：仅 ENOENT → existed:false；EACCES 等其他异常 throw', async () => {
    writeFileSync(join(dir, 'a.json'), 'x')
    const eaccErr = Object.assign(new Error('denied'), { code: 'EACCES' })
    await assert.rejects(
      () => snapshotFiles([join(dir, 'a.json'), join(dir, 'missing')], { readFile: async (p) => {
        if (p.endsWith('missing')) { const e = Object.assign(new Error('no'), { code: 'ENOENT' }); throw e }
        throw eaccErr
      } }),
      (err) => err.code === 'EACCES',
    )
    const snaps = await snapshotFiles([join(dir, 'missing')], {
      readFile: async () => { const e = Object.assign(new Error('no'), { code: 'ENOENT' }); throw e },
    })
    assert.equal(snaps[0].existed, false)
    assert.equal(snaps[0].bytes, null)
  })

  it('atomicWriteFile：POSIX 首选 rename 直接成功，无 rm 路径', async () => {
    const renames = []
    const rms = []
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await atomicWriteFile(target, Buffer.from('new'), {
      rename: async (a, b) => { renames.push([a, b]); await realRename(a, b) },
      rm: async (p, o) => { rms.push([p, o]) },
    })
    assert.equal(renames.length, 1, '只有一次 tmp→target rename')
    assert.equal(rms.length, 0, '无 rm 调用')
    assert.equal(readFileSync(target, 'utf8'), 'new')
  })

  it('atomicWriteFile：EPERM 才走备份协议（target→backup / tmp→target / 删 backup）', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    const renames = []
    const rms = []
    await atomicWriteFile(target, Buffer.from('new'), {
      rename: async (from, to) => {
        renames.push([from, to])
        if (renames.length === 1) throw Object.assign(new Error('win'), { code: 'EPERM' })
        await realRename(from, to)
      },
      rm: async (p, o) => { rms.push([p, o]) },
    })
    assert.equal(renames.length, 3, 'tmp→target(EPERM) + target→backup + tmp→target')
    assert.ok(renames[1][1].includes('.backup-'), '第二步 target→backup')
    assert.equal(rms.length, 1, '成功后删 backup')
    assert.equal(readFileSync(target, 'utf8'), 'new')
  })

  it('atomicWriteFile：第二次 rename 失败 → backup 恢复目标 + tmp 清理', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old-content')
    const renames = []
    const rms = []
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        rename: async (from, to) => {
          renames.push([from, to])
          if (renames.length === 1) throw Object.assign(new Error('win'), { code: 'EPERM' })
          if (renames.length === 3) throw Object.assign(new Error('still win'), { code: 'EPERM' })
        },
        rm: async (p, o) => { rms.push([p, o]) },
      }),
      (err) => /still win/.test(err.message),
    )
    // 调用序列：tmp→target(EPERM)、target→backup、tmp→target(EPERM)、backup→target(恢复)
    assert.equal(renames.length, 4, `实际 ${JSON.stringify(renames)}`)
    assert.equal(renames[3][0], renames[1][1], 'backup 恢复到 target')
    assert.equal(renames[3][1], target)
    assert.equal(readFileSync(target, 'utf8'), 'old-content', '目标恢复原内容')
    const tmpCleaned = rms.some(([p]) => p.includes('.restore-'))
    assert.ok(tmpCleaned, '失败后清理 tmp')
  })

  it('atomicWriteFile：非 EPERM/EEXIST 的 rename 失败直接抛并清理 tmp', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    const rms = []
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        rename: async () => { throw Object.assign(new Error('io'), { code: 'EIO' }) },
        rm: async (p, o) => { rms.push([p, o]) },
      }),
      (err) => err.code === 'EIO',
    )
    assert.ok(rms.some(([p]) => p.includes('.restore-')), 'tmp 已清理')
    assert.equal(readFileSync(target, 'utf8'), 'old')
  })

  // T1（复审补充）：write/sync/close 失败用「真实 open + 包装句柄 + 真实 rm」集成验证——
  // 断言目录里真的没有 .restore-* 残留，而不只是「rm 被调用过」。
  const noRestoreLeftovers = async (d) => {
    const names = await readdir(d)
    return names.filter((n) => n.includes('.restore-') || n.includes('.backup-'))
  }

  it('Y1/T1：write 失败 → 真实清理 tmp，目录无 .restore-* 残留', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async (p, flags, mode) => {
          const fh = await realOpen(p, flags, mode)
          return {
            write: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) },
            sync: async () => {},
            close: async () => { await fh.close() },
          }
        },
      }),
      (err) => err.code === 'ENOSPC',
    )
    assert.deepEqual(await noRestoreLeftovers(dir), [], 'profile 目录不得遗留临时文件')
    assert.equal(readFileSync(target, 'utf8'), 'old')
  })

  it('Y1/T1：sync 失败 → 真实清理 tmp', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async (p, flags, mode) => {
          const fh = await realOpen(p, flags, mode)
          return {
            write: async () => {},
            sync: async () => { throw Object.assign(new Error('fsync failed'), { code: 'EIO' }) },
            close: async () => { await fh.close() },
          }
        },
      }),
      (err) => err.code === 'EIO',
    )
    assert.deepEqual(await noRestoreLeftovers(dir), [])
    assert.equal(readFileSync(target, 'utf8'), 'old')
  })

  it('F3/T1：close 失败 → 错误上抛且真实清理 tmp', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async (p, flags, mode) => {
          const fh = await realOpen(p, flags, mode)
          return {
            write: async () => {},
            sync: async () => {},
            close: async () => {
              await fh.close()
              throw Object.assign(new Error('close leaked'), { code: 'EIO' })
            },
          }
        },
      }),
      (err) => err.code === 'EIO' && /close leaked/.test(err.message),
    )
    assert.deepEqual(await noRestoreLeftovers(dir), [], 'close 失败也清理自有 tmp')
    assert.equal(readFileSync(target, 'utf8'), 'old')
  })

  it('F5：open 未成功（O_EXCL 碰撞/权限）→ 不清理未取得所有权的路径', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    const rms = []
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }) },
        rm: async (p, _o) => { rms.push(p) },
      }),
      (err) => err.code === 'EEXIST',
    )
    assert.equal(rms.length, 0, '未取得 tmp 所有权绝不调用 rm（可能是他人 in-flight 文件）')
    assert.equal(readFileSync(target, 'utf8'), 'old')
  })

  it('Y1/R：write 与 close 双失败 → AggregateError 保留两类错误', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async (p, flags, mode) => {
          const fh = await realOpen(p, flags, mode)
          return {
            write: async () => { throw new Error('write failed') },
            sync: async () => {},
            close: async () => {
              await fh.close()
              throw new Error('close failed')
            },
          }
        },
      }),
      (err) => {
        assert.ok(err instanceof AggregateError, `应聚合上报，实际 ${err?.constructor?.name}`)
        assert.deepEqual(err.errors.map((e) => e.message), ['write failed', 'close failed'])
        return true
      },
    )
    assert.deepEqual(await noRestoreLeftovers(dir), [])
  })

  it('Y1/R：清理也失败 → 三类事实（主错误/清理错误/tmp 路径）均可从最终错误取得', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        open: async (p, flags, mode) => {
          const fh = await realOpen(p, flags, mode)
          return {
            write: async () => { throw new Error('write failed') },
            sync: async () => {},
            close: async () => {
              await fh.close()
              throw new Error('close failed')
            },
          }
        },
        rm: async () => { throw new Error('rm failed') },
      }),
      (err) => {
        assert.ok(err instanceof AggregateError, `应聚合上报，实际 ${err?.constructor?.name}`)
        assert.match(err.message, /\.restore-/, '错误信息必须包含残留 tmp 路径')
        assert.ok(err.errors[0] instanceof AggregateError, '第一项为主错误（自身为 write+close 聚合）')
        assert.deepEqual(err.errors[0].errors.map((e) => e.message), ['write failed', 'close failed'])
        assert.equal(err.errors[1].message, 'rm failed')
        return true
      },
    )
  })

  it('Y1：备份恢复本身失败 → 报告 backup 路径与双重错误，不静默', async () => {
    const target = join(dir, 'f.json')
    writeFileSync(target, 'old')
    const renames = []
    await assert.rejects(
      () => atomicWriteFile(target, Buffer.from('new'), {
        rename: async (from, to) => {
          renames.push([from, to])
          if (renames.length === 1) throw Object.assign(new Error('win'), { code: 'EPERM' })
          if (renames.length === 3) throw Object.assign(new Error('still win'), { code: 'EPERM' })
          if (renames.length === 4) throw Object.assign(new Error('restore also broken'), { code: 'EIO' })
          await realRename(from, to)
        },
        rm: async () => {},
      }),
      (err) => /still win/.test(err.message) && /restore also broken/.test(err.message) && /\.backup-/.test(err.message),
    )
    assert.equal(renames.length, 4, '第四步 backup→target 恢复失败被如实上报')
  })
})

// ---------- Task 5：install-github 与 uninstall 两门 ----------

const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)

/** 可卸载 fixture：manifest 含 pkg-a 依赖 + node_modules/pkg-a/package.json 带 dsh 字段。 */
function uninstallableProfile({ manifestDeps = { existing: '^1.0.0', 'pkg-a': '1.0.0' } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dshm-unin-'))
  writeFileSync(join(dir, 'package.json'), manifest({ dependencies: manifestDeps }))
  writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ withOverrides: false }))
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  mkdirSync(join(dir, 'node_modules', 'pkg-a'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'pkg-a', 'package.json'), JSON.stringify({ name: 'pkg-a', version: '1.0.0', dsh: {} }))
  return dir
}

const SIX_CLASSES = [
  ['ok', () => ({ class: 'ok', output: 'ok' })],
  ['retryable-lag', () => ({ class: 'retryable-lag', code: PNPM_OUTCOME_CODES.NO_MATCHING_VERSION, output: 'lag' })],
  ['config-drift', () => ({ class: 'config-drift', code: PNPM_OUTCOME_CODES.CONFIG_MISMATCH, output: 'drift' })],
  ['unused-patch', () => ({ class: 'unused-patch', code: PNPM_OUTCOME_CODES.UNUSED_PATCH, output: 'patch' })],
  ['needs-builds', () => ({ class: 'needs-builds', output: 'builds' })],
  ['hard-fail', () => ({ class: 'hard-fail', output: 'hard' })],
]

describe('install-github 门', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('参数化：add 破坏性写入后 spec 不匹配 → GITHUB_SPEC_MISMATCH → rolled-back 字节还原', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { garbage: 'x' } }))
        return { class: 'ok', output: 'added' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-github', repo: 'owner/repo', sha: SHA, tag: 'v1.0.0' },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'GITHUB_SPEC_MISMATCH')
    assert.equal(r.snapshotRestoreVerified, true)
    assert.equal(r.profileConverged, true)
    assert.deepEqual(bytesOf(dir), before)
  })

  it('安装成功：新写入 spec 命中 → committed，pkg/tag 透传', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'owner-repo': `github:owner/repo#${SHA}` } }))
        return { class: 'ok', output: 'added', buildApprovals: [], fallbackAllBuilds: false }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-github', repo: 'owner/repo', sha: SHA, tag: 'v1.2.3' },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'committed', JSON.stringify(r.healActions))
    assert.equal(r.pkg, 'owner-repo')
    assert.equal(r.spec, `github:owner/repo#${SHA}`)
    assert.equal(r.sha, SHA)
    assert.equal(r.tag, 'v1.2.3')
  })

  it('旧依赖误命中防护：预置同 spec 旧依赖、add 不改文件 → GITHUB_SPEC_MISMATCH（前态比对）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0', 'owner-repo': `github:owner/repo#${SHA}` } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const { runner } = mockRunner({ add: [ok('noop-add')], frozen: [ok('frozen-ok')] })
    const r = await runProfileTransaction(
      { kind: 'install-github', repo: 'owner/repo', sha: SHA },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'GITHUB_SPEC_MISMATCH')
    assert.deepEqual(bytesOf(dir), before)
  })

  it('add 非 ok（含 retryable-lag，按 hard-fail）→ ADD_FAILED → 回滚', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    for (const maker of SIX_CLASSES.slice(1)) {
      const { runner } = mockRunner({ add: [async () => maker[1]()], frozen: [ok('frozen-ok')] })
      const r = await runProfileTransaction(
        { kind: 'install-github', repo: 'owner/repo', sha: SHA2 },
        baseTx(dir, runner), makeScope(dir),
      )
      assert.equal(r.failure.code, 'ADD_FAILED', `class=${maker[0]}`)
      assert.equal(r.status, 'rolled-back', `class=${maker[0]}`)
    }
  })

  it('构建审批未遂（buildApprovalNeeded）→ BUILD_APPROVAL_REQUIRED + pendingBuilds 透出（github prepare 拦截同语义；sfind-5dbc…）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const { runner } = mockRunner({
      add: [async () => ({ class: 'needs-builds', output: '构建脚本被拦，等待逐项确认后重试：node-pty', buildApprovalNeeded: true, pendingBuilds: ['node-pty'] })],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-github', repo: 'owner/repo', sha: SHA2 },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'BUILD_APPROVAL_REQUIRED')
    assert.deepEqual(r.failure.pendingBuilds, ['node-pty'])
    assert.deepEqual(bytesOf(dir), before)
  })

  it('畸形 request：unsafe repo / 非 owner/repo 形状 / 非 40 位 hex SHA → TypeError 零调用', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const factoryCalls = []
    const deps = { runner: () => { factoryCalls.push(1); return mockRunner().runner }, profileDir: dir }
    for (const bad of [
      { kind: 'install-github', repo: '../evil', sha: SHA },
      { kind: 'install-github', repo: 'owner', sha: SHA },
      { kind: 'install-github', repo: 'owner/repo', sha: 'xyz' },
    ]) {
      await assert.rejects(() => runProfileTransaction(bad, deps), TypeError)
    }
    assert.equal(factoryCalls.length, 0)
    assert.deepEqual(bytesOf(dir), before)
  })
})

describe('uninstall 门', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('参数化：remove 破坏性写入后依赖仍在 → STILL_PRESENT_AFTER_REMOVE → rolled-back 字节还原 + live 反向', async () => {
    dir = uninstallableProfile()
    const before = bytesOf(dir)
    const liveCalls = []
    const { runner } = mockRunner({
      remove: [async () => {
        // 破坏性写入：丢了其他键，但 pkg-a 依赖仍在 → verify gone 必炸
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { 'pkg-a': '1.0.0' } }))
        return { class: 'ok', output: 'removed' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a' },
      baseTx(dir, runner, { setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return true } }), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'STILL_PRESENT_AFTER_REMOVE')
    assert.deepEqual(bytesOf(dir), before, '三文件字节还原')
    assert.deepEqual(liveCalls, [['pkg-a', true], ['pkg-a', false]], '先下线、回滚后反向')
    assert.ok(healCodes(r).includes('LIVE_DISABLED'))
    assert.ok(healCodes(r).includes('LIVE_REENABLED'))
  })

  it('正常卸载：validate → live-disable → 摘补丁 → remove → verify gone → committed', async () => {
    dir = uninstallableProfile()
    const liveCalls = []
    const patchCalls = []
    const { runner, calls } = mockRunner({
      remove: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0' } }))
        return { class: 'ok', output: 'removed' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a' },
      baseTx(dir, runner, {
        setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return true },
        stripPatchedEntries: (profileDir, pkg) => {
          patchCalls.push([profileDir, pkg])
          return { changed: true, orphanedPatchFiles: [join(dir, 'patches', 'pkg-a.patch')] }
        },
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed')
    assert.equal(r.pkg, 'pkg-a')
    assert.equal(r.liveDisabled, true)
    assert.deepEqual(r.orphanedPatchFiles, [join(dir, 'patches', 'pkg-a.patch')])
    assert.equal(r.needsRestart, true)
    assert.deepEqual(liveCalls, [['pkg-a', true]], 'committed 不做 live 反向')
    assert.deepEqual(patchCalls, [[dir, 'pkg-a']])
    assert.deepEqual(calls.remove, [{ arg: 'pkg-a', signal: undefined }])
    assert.ok(healCodes(r).includes('PATCH_ENTRIES_STRIPPED'))
  })

  it('三种 rejected：NOT_INSTALLED / NOT_DSH_PLUGIN / PLUGIN_METADATA_UNREADABLE —— 零写入零 runner 调用', async () => {
    const liveCalls = []
    const { runner, calls } = mockRunner({})
    const depsOf = (d) => baseTx(d, runner, { setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return false } })

    // NOT_INSTALLED
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const r1 = await runProfileTransaction({ kind: 'uninstall', pkg: 'pkg-a' }, depsOf(dir), makeScope(dir))
    assert.equal(r1.status, 'rejected')
    assert.equal(r1.failure.code, 'NOT_INSTALLED')
    // issue #43：缺省回退标签逐字节钉（web）
    assert.equal(r1.failure.note, 'web profile 未安装该插件: pkg-a')
    rmSync(dir, { recursive: true, force: true })

    // issue #43：带 profileName → note 标签携带实际 profile 名（ADR-0030；内联 baseTx，不改 depsOf 签名）
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\\n  - .\\n',
    })
    const r1b = await runProfileTransaction({ kind: 'uninstall', pkg: 'pkg-a' }, baseTx(dir, runner, { setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return false }, profileName: 'aqua' }), makeScope(dir))
    assert.equal(r1b.status, 'rejected')
    assert.equal(r1b.failure.code, 'NOT_INSTALLED')
    assert.equal(r1b.failure.note, 'aqua profile 未安装该插件: pkg-a')
    rmSync(dir, { recursive: true, force: true })

    // NOT_DSH_PLUGIN
    dir = uninstallableProfile({ manifestDeps: { 'pkg-a': '1.0.0' } })
    writeFileSync(join(dir, 'node_modules', 'pkg-a', 'package.json'), JSON.stringify({ name: 'pkg-a', version: '1.0.0' }))
    const r2 = await runProfileTransaction({ kind: 'uninstall', pkg: 'pkg-a' }, depsOf(dir), makeScope(dir))
    assert.equal(r2.status, 'rejected')
    assert.equal(r2.failure.code, 'NOT_DSH_PLUGIN')
    rmSync(dir, { recursive: true, force: true })

    // PLUGIN_METADATA_UNREADABLE（元数据非合法 JSON）
    dir = uninstallableProfile({ manifestDeps: { 'pkg-a': '1.0.0' } })
    writeFileSync(join(dir, 'node_modules', 'pkg-a', 'package.json'), '{broken json')
    const r3 = await runProfileTransaction({ kind: 'uninstall', pkg: 'pkg-a' }, depsOf(dir), makeScope(dir))
    assert.equal(r3.status, 'rejected')
    assert.equal(r3.failure.code, 'PLUGIN_METADATA_UNREADABLE')

    assert.equal(calls.remove.length, 0, 'runner 零调用')
    assert.equal(liveCalls.length, 0, 'setLiveDisabled 零调用')
  })

  it('分类消费矩阵 remove 行六类全枚举：ok→committed，其余五类→REMOVE_FAILED→rolled-back', async () => {
    for (const [name, maker] of SIX_CLASSES) {
      dir = uninstallableProfile()
      const { runner } = mockRunner({
        remove: [async () => {
          if (name === 'ok') {
            writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0' } }))
            return maker()
          }
          return maker()
        }],
        frozen: [ok('frozen-ok')],
      })
      const r = await runProfileTransaction({ kind: 'uninstall', pkg: 'pkg-a' }, baseTx(dir, runner), makeScope(dir))
      if (name === 'ok') {
        assert.equal(r.status, 'committed', name)
        assert.equal(r.ok, true)
      } else {
        assert.equal(r.failure.code, 'REMOVE_FAILED', name)
        assert.equal(r.status, 'rolled-back', name)
      }
      rmSync(dir, { recursive: true, force: true })
      dir = ''
    }
  })

  it('分类消费矩阵 rebuildInstall 行六类全枚举：ok→rolled-back，其余五类→manual-repair', async () => {
    for (const [name, maker] of SIX_CLASSES) {
      dir = makeProfile({
        'package.json': manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.0.0' } }),
        'pnpm-lock.yaml': lockFile(),
        'pnpm-workspace.yaml': 'packages:\n  - .\n',
      })
      const { runner } = mockRunner({
        add: [failWith('命令失败 (exit 1): ERR_PNPM_MISC')],
        frozen: [failWith(CONFIG_MISMATCH)],   // 对齐后仍失配 → rebuild
        rebuild: [async () => maker()],
      })
      const r = await runProfileTransaction(
        { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
        baseTx(dir, runner), makeScope(dir),
      )
      assert.equal(r.failure.code, 'ADD_FAILED', name)
      if (name === 'ok') {
        assert.equal(r.status, 'rolled-back', name)
        assert.equal(r.profileConverged, true, name)
        assert.ok(healCodes(r).includes('B2_LOCKFILE_REBUILT'), name)
      } else {
        assert.equal(r.profileConverged, false, name)
        assert.equal(r.status, 'manual-repair', `rebuild=${name} 应 manual-repair`)
      }
      rmSync(dir, { recursive: true, force: true })
      dir = ''
    }
  })

  it('中途 abort：remove 已写入后 abort → 回滚不可取消，终态 rolled-back + ABORTED', async () => {
    dir = uninstallableProfile()
    const before = bytesOf(dir)
    const ac = new AbortController()
    const { runner } = mockRunner({
      remove: [() => new Promise((_, reject) => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { evil: '1' } }))
        ac.signal.addEventListener('abort', () => {
          const err = new Error('命令已取消')
          err.name = 'AbortError'
          reject(err)
        }, { once: true })
      })],
      frozen: [ok('frozen-ok')],
    })
    const pending = runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a', signal: ac.signal },
      baseTx(dir, runner), makeScope(dir),
    )
    await sleep(60)
    ac.abort()
    const r = await pending
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'ABORTED')
    assert.deepEqual(bytesOf(dir), before)
  })

  it('patch cleanup 部分写入后 throw → 回滚字节还原 + live 反向补偿记录在案', async () => {
    dir = uninstallableProfile()
    const before = bytesOf(dir)
    const liveCalls = []
    const { runner, calls } = mockRunner({ frozen: [ok('frozen-ok')] })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a' },
      baseTx(dir, runner, {
        setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return true },
        stripPatchedEntries: (_profileDir, _pkg) => {
          // 先真实改写一半，再抛
          writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\npatchedDependencies:\n  pkg-a: patches/a.patch\n')
          throw new Error('strip crashed mid-way')
        },
      }), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back', renderFailure(r))
    assert.equal(r.failure.code, 'INTERNAL_ERROR')
    assert.deepEqual(bytesOf(dir), before, '三文件字节还原')
    assert.deepEqual(liveCalls, [['pkg-a', true], ['pkg-a', false]], 'live 反向补偿被尝试')
    assert.ok(healCodes(r).includes('LIVE_REENABLED'))
    assert.equal(calls.remove.length, 0, '摘补丁炸了不再进 remove')
  })

  it('live 反向失败也如实记录（LIVE_REENABLE_FAILED），不改变 rolled-back 终态', async () => {
    dir = uninstallableProfile()
    const liveCalls = []
    const { runner } = mockRunner({
      remove: [async () => {
        // 破坏性写入：pkg-a 仍在（verify gone 必炸）
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { 'pkg-a': '1.0.0' } }))
        return { class: 'ok', output: 'removed' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a' },
      baseTx(dir, runner, {
        setLiveDisabled: async (pkg, flag) => {
          liveCalls.push([pkg, flag])
          if (flag === false) throw new Error('reenable failed')
          return true
        },
      }), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.ok(healCodes(r).includes('LIVE_REENABLE_FAILED'))
  })

  it('畸形 request：uninstall unsafe pkg → TypeError + 零调用 + 字节未变', async () => {
    dir = uninstallableProfile()
    const before = bytesOf(dir)
    const factoryCalls = []
    const liveCalls = []
    const deps = {
      profileDir: dir,
      runner: () => { factoryCalls.push(1); return mockRunner().runner },
      setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return false },
    }
    await assert.rejects(() => runProfileTransaction({ kind: 'uninstall', pkg: '../evil' }, deps), TypeError)
    assert.equal(factoryCalls.length, 0)
    assert.equal(liveCalls.length, 0)
    assert.deepEqual(bytesOf(dir), before)
  })
})

// ---------- 终审复审反例回归（R1–R4 / Y1 / Y2） ----------

describe('终审复审 R2：回滚内异常不得逃出四态联合', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('rollback frozenInstall 直接 throw → manual-repair（不 reject），原始失败码保留', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [failWith('命令失败 (exit 1): ERR_PNPM_MISC add boom')],
      frozen: [async () => { throw new Error('frozen crashed') }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair', `实际 ${r.status}`)
    assert.equal(r.failure.code, 'ADD_FAILED', '原始失败码保留')
    assert.ok(r.failure.note.includes('frozen crashed'), '回滚异常并入 note')
    assert.equal(r.snapshotRestoreVerified, true)
  })

  it('rollback rebuildInstall throw（B2 阶段）→ manual-repair（不 reject）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [failWith(NO_MATCHING)],
      frozen: [failWith(CONFIG_MISMATCH)],
      rebuild: [async () => { throw new Error('rebuild crashed') }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair')
    assert.ok(r.failure.note.includes('rebuild crashed'))
  })

  it('uninstall 回滚 frozen throw → 仍执行 live 反向 + manual-repair（不 reject）', async () => {
    dir = uninstallableProfile()
    const liveCalls = []
    const { runner } = mockRunner({
      remove: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { 'pkg-a': '1.0.0' } }))
        return { class: 'ok', output: 'removed' }
      }],
      frozen: [async () => { throw new Error('frozen crashed in uninstall rollback') }],
    })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a' },
      baseTx(dir, runner, { setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return true } }), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair', `实际 ${r.status}`)
    assert.deepEqual(liveCalls, [['pkg-a', true], ['pkg-a', false]], '回滚异常不阻断 live 反向')
    assert.ok(healCodes(r).includes('LIVE_REENABLED'))
  })

  it('fallback remove 直接 throw → manual-repair（不 reject）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [failWith(NO_MATCHING), failWith(NO_MATCHING), failWith(NO_MATCHING)],
      frozen: [failWith(CONFIG_MISMATCH)],
      rebuild: [failWith('重建失败')],
      remove: [async () => { throw new Error('remove crashed') }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair')
    assert.ok(r.failure.note.includes('remove crashed'))
  })

  it('Y2：AggregateError 在事务边界递归展开——failure.note 含全部底层错误', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [failWith('命令失败 (exit 1): ERR_PNPM_MISC add boom')],
      frozen: [async () => {
        // 模拟底层原语聚合上报（如 atomicWriteFile 的 write+close 双失败）
        throw new AggregateError(
          [new Error('write failed'), new Error('close failed')],
          '临时文件写入/同步/关闭失败',
        )
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'manual-repair')
    assert.ok(r.failure.note.includes('临时文件写入/同步/关闭失败'), '聚合消息保留')
    assert.ok(r.failure.note.includes('write failed'), '第一个底层错误进入 note')
    assert.ok(r.failure.note.includes('close failed'), '第二个底层错误进入 note')
  })
})

describe('终审复审 R3：B1/B2 改写后提交前重新验证最终 integrity', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('B2 rebuild 把 lockfile 换成错误 integrity → 不能 committed，LOCK_INTEGRITY_MISMATCH 进回滚', async () => {
    dir = makeProfile({
      'package.json': manifest({ name: 's', private: true, pnpm: { overrides: OVERRIDE }, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const { runner } = mockRunner({
      // 安装成功且初次 integrity 正确，但 manifest 丢 pnpm 键 → B1 触发
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
        return { class: 'ok', output: 'added' }
      }],
      frozen: [failWith(CONFIG_MISMATCH), ok('frozen-ok')],   // B1 复验失配；回滚收敛直接通过（不走 rebuild，字节还原可断言）
      rebuild: [async () => {
        // B2 重建把最终 lockfile 换成 evil integrity（只发生在成功路径的 B1 复验阶梯）
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('EVIL'), withOverrides: false }))
        return { class: 'ok', output: 'rebuilt' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back', `实际 ${r.status} / ${JSON.stringify(r.failure)}`)
    assert.equal(r.failure.code, 'LOCK_INTEGRITY_MISMATCH', '复验失败按 integrity fail-closed')
    assert.ok(healCodes(r).includes('B2_LOCKFILE_REBUILT'))
    assert.deepEqual(bytesOf(dir), before, '回滚后字节还原')
  })

  it('R3/T3 正向：rebuild 真正改写 lockfile（integrity 保持正确）→ 复验通过 committed，最终 lock 来自 rebuild', async () => {
    dir = makeProfile({
      'package.json': manifest({ name: 's', private: true, pnpm: { overrides: OVERRIDE }, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    // rebuild 产出的新 lockfile：内容与 add 阶段不同（带重建标记 + settings 块），目标包 integrity 仍正确
    const REBUILT_LOCK = lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false })
      .replace("lockfileVersion: '9.0'", "lockfileVersion: '9.0'\n# rebuilt by pnpm --no-frozen-lockfile")
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
        return { class: 'ok', output: 'added' }
      }],
      frozen: [failWith(CONFIG_MISMATCH)],
      rebuild: [async () => {
        writeFileSync(join(dir, 'pnpm-lock.yaml'), REBUILT_LOCK)
        return { class: 'ok', output: 'rebuilt' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.equal(r.version, '1.2.3')
    assert.equal(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), REBUILT_LOCK, '最终 lockfile 确实来自 rebuild，而非 add 遗留')
  })
})

describe('终审复审 R4：mutation 后取消不得提交', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('npm 门：add 返回 ok 但 signal 已 abort → rolled-back + ABORTED（字节还原）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const ac = new AbortController()
    const { runner } = mockRunner({
      add: [async () => {
        // 写入完整正确的安装态，然后取消，再返回 ok——事务不得提交
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
        ac.abort()
        return { class: 'ok', output: 'added' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac.signal },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back', `实际 ${r.status}`)
    assert.equal(r.failure.code, 'ABORTED')
    assert.deepEqual(bytesOf(dir), before)
  })

  it('github 门：add 返回 ok 但 signal 已 abort → rolled-back + ABORTED（T4：字节恢复事实全断言）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const before = bytesOf(dir)
    const ac = new AbortController()
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'owner-repo': `github:owner/repo#${SHA}` } }))
        ac.abort()
        return { class: 'ok', output: 'added' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'install-github', repo: 'owner/repo', sha: SHA, signal: ac.signal },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'ABORTED')
    assert.equal(r.snapshotRestoreVerified, true, '还原后重读比对通过')
    assert.equal(r.profileConverged, true)
    assert.deepEqual(bytesOf(dir), before, '三文件字节恢复')
  })

  it('uninstall 门：remove 返回 ok 但 signal 已 abort → rolled-back + ABORTED + live 反向', async () => {
    dir = uninstallableProfile()
    const before = bytesOf(dir)
    const ac = new AbortController()
    const liveCalls = []
    const { runner } = mockRunner({
      remove: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0' } }))
        ac.abort()
        return { class: 'ok', output: 'removed' }
      }],
      frozen: [ok('frozen-ok')],
    })
    const r = await runProfileTransaction(
      { kind: 'uninstall', pkg: 'pkg-a', signal: ac.signal },
      baseTx(dir, runner, { setLiveDisabled: async (pkg, flag) => { liveCalls.push([pkg, flag]); return true } }), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'ABORTED')
    assert.deepEqual(bytesOf(dir), before, '卸载被取消 = 恢复到卸载前')
    assert.deepEqual(liveCalls, [['pkg-a', true], ['pkg-a', false]])
  })

  it('B3 warm 期间 abort → 不再发起下一轮 add，终态 ABORTED', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const ac = new AbortController()
    const { runner, calls } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        async () => ({ class: 'ok', output: 'should-not-happen' }),
      ],
      frozen: [ok('frozen-ok')],
    })
    const warm = async (_pkg, _signal) => {
      await sleep(30)
      ac.abort()
      const err = new Error('fetch aborted')
      err.name = 'AbortError'
      throw err
    }
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac.signal },
      baseTx(dir, runner, { warmPackument: warm }), makeScope(dir),
    )
    assert.equal(r.failure.code, 'ABORTED')
    assert.equal(calls.add.length, 1, '取消后不再重试 add')
    assert.equal(r.status, 'rolled-back')
  })

  it('F4：warm 吞掉取消并正常 resolve → 仍不得再次 add（不信任 warm 传播取消）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const ac = new AbortController()
    const { runner, calls } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        async () => ({ class: 'ok', output: 'should-not-happen' }),
      ],
      frozen: [ok('frozen-ok')],
    })
    const warm = async () => {
      await sleep(30)
      ac.abort()
      // 坏 fetcher：吞掉取消，正常返回
    }
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), signal: ac.signal },
      baseTx(dir, runner, { warmPackument: warm, retryDelaysMs: [0] }), makeScope(dir),
    )
    assert.equal(r.failure.code, 'ABORTED', 'warm resolve 后复查 signal 仍必须终止')
    assert.equal(calls.add.length, 1, '不得发起下一轮 add')
    assert.equal(r.status, 'rolled-back')
  })

  it('makeNpmWarmPackument：取消异常上抛，普通预热失败仍吞错（R4c）', async () => {
    const fetcher = async (pkg, _timeoutMs, _signal) => {
      if (pkg === 'cancel') {
        const err = new Error('user aborted')
        err.name = 'AbortError'
        throw err
      }
      if (pkg === 'boom') throw new Error('network down')
      return { versions: [] }
    }
    const warm = makeNpmWarmPackument(5_000, fetcher)
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(() => warm('cancel', ac.signal), (err) => err.name === 'AbortError')
    await warm('boom') // 普通失败不抛
    await warm('fine')
  })
})

describe('install-npm：bundle 身份观察（Task 10，只警告不回滚）', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  /** 成功 add：manifest + lock 正确落盘；patchLayer/bundles 控制身份形态。 */
  function committedAdd({ patchLayer, bundles }) {
    return async () => {
      const doc = { dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }
      if (bundles) doc.dsh = { profile: { bundles } }
      writeFileSync(join(dir, 'package.json'), manifest(doc))
      writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
      if (patchLayer) {
        mkdirSync(join(dir, 'node_modules', 'pkg-a'), { recursive: true })
        writeFileSync(join(dir, 'node_modules', 'pkg-a', 'cordis.patch.yml'), '- insert: [{id: demo, name: pkg-a}]\n')
      }
      return { class: 'ok', output: 'added', buildApprovals: [], fallbackAllBuilds: false }
    }
  }

  const runInstall = (runner) => runProfileTransaction(
    { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
    baseTx(dir, runner), makeScope(dir),
  )

  it('无补丁层且不在 bundles → bundleWarning:no-patch-layer（committed 不回滚）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({ add: [committedAdd({ patchLayer: false, bundles: undefined })] })
    const r = await runInstall(runner)
    assert.equal(r.status, 'committed')
    assert.equal(r.bundleWarning, 'no-patch-layer')
  })

  it('有补丁层 → 无 bundleWarning', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({ add: [committedAdd({ patchLayer: true, bundles: undefined })] })
    const r = await runInstall(runner)
    assert.equal(r.status, 'committed')
    assert.equal(r.bundleWarning, undefined)
  })

  it('无补丁层但在 bundles → 无 bundleWarning（bundle 身份成立）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({ add: [committedAdd({ patchLayer: false, bundles: ['pkg-a'] })] })
    const r = await runInstall(runner)
    assert.equal(r.status, 'committed')
    assert.equal(r.bundleWarning, undefined)
    const doc = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.deepEqual(doc.dsh.profile.bundles, ['pkg-a'])
  })
})

// ---------- M2 Task 3：compensate-install 专用补偿事务（真实 runProfileTransaction + fake runner + 临时 profile） ----------

const INTEGRITY = 'sha512-' + 'A'.repeat(20)
const INTEGRITY_2 = 'sha512-' + 'C'.repeat(20)

function compTempProfile() {
  const dir = mkdtempSync(join(tmpdir(), 'dshm-comp-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'profile', private: true, dependencies: {} }, null, 2) + '\n')
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  return dir
}

function compManifestDeps(dir) {
  const file = join(dir, 'package.json')
  if (!existsSync(file)) return {}
  return JSON.parse(readFileSync(file, 'utf8')).dependencies ?? {}
}

function compWriteManifestDeps(dir, deps) {
  const file = join(dir, 'package.json')
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.dependencies = deps
  writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
}

function compWriteLock(dir, body) {
  writeFileSync(join(dir, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies:\n      pkg-a:\n        specifier: 2.0.0\n        version: 2.0.0\n\npackages:\n${body}\n`)
}

function compInstallBadPkg(dir, pkg) {
  const pkgDir = join(dir, 'node_modules', ...pkg.split('/'))
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: pkg, version: '2.0.0' }, null, 2))
}

function compFakeRunner(dir, opts = {}) {
  const calls = { add: [], remove: [], frozen: [], rebuild: [] }
  return {
    calls,
    runner: {
      add: async (arg) => {
        calls.add.push(arg)
        if (opts.addBehavior) return opts.addBehavior(arg)
        const m = /^([^@]+(?:\/[^@]+)?)@(.+)$/.exec(arg)
        if (m) compWriteManifestDeps(dir, { ...compManifestDeps(dir), [m[1]]: m[2] })
        return { class: 'ok', output: `added ${arg}`, buildApprovals: [], fallbackAllBuilds: false }
      },
      remove: async (pkg) => {
        calls.remove.push(pkg)
        if (opts.removeBehavior) return opts.removeBehavior(pkg)
        const deps = compManifestDeps(dir)
        delete deps[pkg]
        compWriteManifestDeps(dir, deps)
        rmSync(join(dir, 'node_modules', ...pkg.split('/')), { recursive: true, force: true })
        return { class: 'ok', output: `removed ${pkg}` }
      },
      frozenInstall: async () => {
        calls.frozen.push(1)
        return { class: 'ok', output: 'frozen-ok' }
      },
      rebuildInstall: async () => {
        calls.rebuild.push(1)
        return { class: 'ok', output: 'rebuild-ok' }
      },
    },
  }
}

describe('M2 Task 3：compensate-install 补偿事务', () => {
  let dir = ''
  beforeEach(() => {
    dir = compTempProfile()
  })
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('① fresh + prior none：违例新包移除 committed；live-disable 先于 remove', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    const live = []
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY },
        prior: { kind: 'none' },
      },
      {
        runner: () => tx.runner,
        profileDir: dir,
        setLiveDisabled: async (pkg, disabled) => {
          live.push([pkg, disabled])
          return false
        },
      },makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(tx.calls.remove, ['pkg-a'])
    assert.ok(live.length >= 1 && live[0][1] === true, 'live-disable 在 remove 之前')
    assert.equal('pkg-a' in compManifestDeps(dir), false, '坏包已移除')
  })

  it('⑧ evidence 篡改（manifest 不符）→ rejected + COMPENSATE_EVIDENCE_MISMATCH 零写入', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    const tx = compFakeRunner(dir)
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '9.9.9', resolvedVersion: '9.9.9', integrity: INTEGRITY },
        prior: { kind: 'none' },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.status, 'rejected')
    assert.equal(res.failure.code, 'COMPENSATE_EVIDENCE_MISMATCH')
    assert.deepEqual(tx.calls.remove, [], '零写入')
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), before)
  })

  it('⑧a github 补偿·gitHosted tarball 形态（无 commit: 字段，SHA 在键/URL 内）且 SHA 一致 → 补偿通过（issue #44：HEAD 恒拒绝 → 修复后首次可用）', async () => {
    const sha = 'a'.repeat(40)
    const url = `https://codeload.github.com/o/r/tar.gz/${sha}`
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': `github:o/r#${sha}` })
    compWriteLock(dir, `  pkg-a@${url}:\n    resolution: {gitHosted: true, tarball: ${url}}\n    version: 0.9.3`)
    const tx = compFakeRunner(dir)
    const live = []
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'github', pinnedSpec: `github:o/r#${sha}`, sha, lockCommitIdentity: sha },
        prior: { kind: 'none' },
      },
      {
        runner: () => tx.runner,
        profileDir: dir,
        setLiveDisabled: async (pkg, disabled) => {
          live.push([pkg, disabled])
          return false
        },
      },makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(tx.calls.remove, ['pkg-a'])
  })

  it('⑧b github 补偿·锁内 SHA ≠ 证据 → rejected（fail-closed）', async () => {
    const evidenceSha = 'a'.repeat(40)
    const lockSha = 'f'.repeat(40)
    const url = `https://codeload.github.com/o/r/tar.gz/${lockSha}`
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': `github:o/r#${evidenceSha}` })
    compWriteLock(dir, `  pkg-a@${url}:\n    resolution: {gitHosted: true, tarball: ${url}}\n    version: 0.9.3`)
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'github', pinnedSpec: `github:o/r#${evidenceSha}`, sha: evidenceSha, lockCommitIdentity: evidenceSha },
        prior: { kind: 'none' },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.status, 'rejected')
    assert.equal(res.failure.code, 'COMPENSATE_EVIDENCE_MISMATCH')
    assert.deepEqual(tx.calls.remove, [], '零写入')
  })

  it('⑧c github 补偿·锁内无可观测 SHA（observed-null）→ rejected（复验第一子句 commit===null，不猜）', async () => {
    const evidenceSha = 'a'.repeat(40)
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': `github:o/r#${evidenceSha}` })
    compWriteLock(dir, `  pkg-a@https://example.com/x.tgz:\n    resolution: {tarball: https://example.com/x.tgz}\n    version: 1.0.0`)
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'github', pinnedSpec: `github:o/r#${evidenceSha}`, sha: evidenceSha, lockCommitIdentity: evidenceSha },
        prior: { kind: 'none' },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.status, 'rejected')
    assert.equal(res.failure.code, 'COMPENSATE_EVIDENCE_MISMATCH')
    assert.deepEqual(tx.calls.remove, [], '零写入')
  })

  it('⑧d npm 补偿·lock version 值带 peer 后缀（引号键 + version 行先行）→ strip 后复验通过（B7 红先钉）', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '1.0.0' })
    compWriteLock(dir, `  'pkg-a@1.0.0':\n    version: 1.0.0(@peer/a@1.0.0)\n    resolution: {integrity: ${INTEGRITY_2}}`)
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '1.0.0', resolvedVersion: '1.0.0', integrity: INTEGRITY_2 },
        prior: { kind: 'none' },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.ok, true, `HEAD 上观测返回带后缀原始串 → integrity 查无 → rejected：${JSON.stringify(res)}`)
    assert.deepEqual(tx.calls.remove, ['pkg-a'])
  })

  it('㉒ mappingOnly：移除新包 + 双落点 mapping 恢复 + 相邻条目不变 + add 零调用', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    // 刚装的坏包在 manifest 中（补偿对象）；mappingOnly 指其「装上前」的旧 prior 形态
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0', 'other-pkg': '1.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY}}\n  other-pkg@1.0.0:\n    resolution: {integrity: sha512-BBBBBBBBBBBBBBBBBBBBBBBB}`)
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\npatchedDependencies:\n  "pkg-a@2.0.0": patches/pkg-a.patch\n  "other-pkg@1.0.0": patches/other.patch\n')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'profile', private: true, dependencies: { 'pkg-a': '2.0.0', 'other-pkg': '1.0.0' }, pnpm: { patchedDependencies: { 'pkg-a@2.0.0': 'patches/pkg-a.patch', 'other-pkg@1.0.0': 'patches/other.patch' } } }, null, 2) + '\n')
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY },
        prior: { kind: 'mappingOnly', patchMapping: { workspace: [{ key: 'pkg-a@2.0.0', patchPath: 'patches/pkg-a.patch' }], manifest: [{ key: 'pkg-a@2.0.0', patchPath: 'patches/pkg-a.patch' }] } },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(tx.calls.add, [], 'mappingOnly：runner.add 零调用')
    assert.equal('pkg-a' in compManifestDeps(dir), false, 'dependency 保持不存在')
    const ws = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
    assert.ok(ws.includes('"pkg-a@2.0.0"') && ws.includes('"other-pkg@1.0.0"'), 'workspace mapping 恢复且相邻条目不变')
    const mf = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    assert.equal(mf.pnpm.patchedDependencies['pkg-a@2.0.0'], 'patches/pkg-a.patch')
  })

  it('③ dependency：恢复旧版本（add 用 prior manifestSpec）+ node_modules version 断言', async () => {
    // 安装后状态：坏包 2.0.0 在 manifest/node_modules（旧 prior ^1.0.0 已被覆盖）
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY_2}}\n  pkg-a@1.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    const tx = compFakeRunner(dir, {
      addBehavior: async (arg) => {
        compWriteManifestDeps(dir, { ...compManifestDeps(dir), 'pkg-a': arg.split('@').slice(1).join('@') })
        const pkgDir = join(dir, 'node_modules', 'pkg-a')
        mkdirSync(pkgDir, { recursive: true })
        writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'pkg-a', version: '1.0.0' }))
        return { class: 'ok', output: 'restored', buildApprovals: [], fallbackAllBuilds: false }
      },
    })
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY_2 },
        prior: {
          kind: 'dependency',
          state: {
            manifestSpec: '^1.0.0', installSpec: '^1.0.0', resolvedVersion: '1.0.0', sourceKind: 'npm',
            integrity: INTEGRITY, lockResolution: { version: '1.0.0', integrity: INTEGRITY },
            patchMapping: { workspace: [], manifest: [] }, restorable: true,
          },
        },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(tx.calls.add, ['pkg-a@^1.0.0'])
    assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', 'pkg-a', 'package.json'), 'utf8')).version, '1.0.0')
  })

  it('⑨ 插队复验（恢复后 version 不符）→ manual-repair + COMPENSATE_RESTORE_FAILED', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY_2}}\n  pkg-a@1.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    const tx = compFakeRunner(dir, {
      addBehavior: async (arg) => {
        compWriteManifestDeps(dir, { ...compManifestDeps(dir), 'pkg-a': arg.split('@').slice(1).join('@') })
        const pkgDir = join(dir, 'node_modules', 'pkg-a')
        mkdirSync(pkgDir, { recursive: true })
        writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'pkg-a', version: '9.9.9' }))
        return { class: 'ok', output: 'restored', buildApprovals: [], fallbackAllBuilds: false }
      },
    })
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY_2 },
        prior: {
          kind: 'dependency',
          state: {
            manifestSpec: '^1.0.0', installSpec: '^1.0.0', resolvedVersion: '1.0.0', sourceKind: 'npm',
            integrity: INTEGRITY, lockResolution: { version: '1.0.0', integrity: INTEGRITY },
            patchMapping: { workspace: [], manifest: [] }, restorable: true,
          },
        },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.status, 'manual-repair')
    assert.equal(res.failure.code, 'COMPENSATE_RESTORE_FAILED')
  })

  it('⑪ remove 失败 → rolled-back（坏包可能仍在）', async () => {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    const tx = compFakeRunner(dir, { removeBehavior: async () => ({ class: 'hard-fail', output: 'pnpm remove 失败（模拟）' }) })
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY },
        prior: { kind: 'none' },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.status, 'rolled-back')
    assert.equal(res.snapshotRestoreVerified, true)
  })
})

// ---------- B3 npmmirror sync（L2，ADR-0012 T6） ----------

describe('B3 registry-aware npmmirror sync（L2，ADR-0012）', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  function npmmirrorOutcome() {
    return failWith(`${NO_MATCHING} while fetching it from https://registry.npmmirror.com/`)
  }

  it('registry=npmmirror → sync 1 次 + 清缓存 + heal 含 B3_NPMMIRROR_SYNC，重试后 committed', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const syncs = []
    const clears = []
    const { runner } = mockRunner({
      add: [
        npmmirrorOutcome(),
        async () => {
          writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
          writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
          return { class: 'ok', output: 'added' }
        },
      ],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner, {
        retryDelaysMs: [0],
        syncNpmmirror: async (pkg) => {
          syncs.push(pkg)
          return true
        },
        clearLatestCache: () => {
          clears.push(1)
        },
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.deepEqual(syncs, ['pkg-a'])
    assert.equal(clears.length, 1)
    assert.ok(healCodes(r).includes('B3_NPMMIRROR_SYNC'))
    const note = r.healActions.find((h) => h.code === 'B3_NPMMIRROR_SYNC')?.note ?? ''
    assert.ok(note.includes('+npmmirror sync'), note)
  })

  it('registry=null / sync false（kill switch 缺省实现路径）→ 不 sync 不清缓存，退避重试照旧', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const syncs = []
    const clears = []
    const { runner } = mockRunner({
      add: [
        failWith(NO_MATCHING),
        async () => {
          writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
          writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
          return { class: 'ok', output: 'added' }
        },
      ],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner, {
        retryDelaysMs: [0],
        syncNpmmirror: async (pkg) => {
          syncs.push(pkg)
          return false
        },
        clearLatestCache: () => {
          clears.push(1)
        },
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed')
    assert.equal(syncs.length, 0, 'registry 字段为 null → 不触发 sync')
    assert.equal(clears.length, 0)
    assert.equal(healCodes(r).filter((c) => c === 'B3_LAG_RETRY').length, 1, '既有退避重试语义不变')
    assert.ok(!healCodes(r).includes('B3_NPMMIRROR_SYNC'))
  })
})

// ---------- B3 缺失依赖优先同步（issue #78）：报错指向子依赖缺时同步主包是空转 ----------

describe('B3 缺失依赖优先同步（issue #78）', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  // issue #78 事故同形逐字文本：主包镜像已同步（=latest），pin 子依赖缺失
  const SUB_DEP_MISSING = '命令失败 (exit 1): ERR_PNPM_NO_MATCHING_VERSION No matching version found for dsh-mnemon-source-memory-spaces@0.5.30 while fetching it from https://registry.npmmirror.com/'

  // 第二次 add 的成功落盘（镜像 :2050-2054 夹具形态，包名换 dsh-mnemon）
  function succeedSecondAdd() {
    writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'dsh-mnemon': '0.5.48' } }))
    writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'dsh-mnemon', version: '0.5.48', integrity: sha512('good'), withOverrides: false }))
    return { class: 'ok', output: 'added' }
  }

  it('报错指向子依赖 → 只同步子依赖（1 次），heal 注明包名，主包不动', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const syncs = []
    const { runner } = mockRunner({ add: [failWith(SUB_DEP_MISSING), succeedSecondAdd] })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'dsh-mnemon', version: '0.5.48', integrity: sha512('good') },
      baseTx(dir, runner, {
        retryDelaysMs: [0],
        syncNpmmirror: async (pkg) => { syncs.push(pkg); return true },
        clearLatestCache: () => {},
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.deepEqual(syncs, ['dsh-mnemon-source-memory-spaces'])
    const note = r.healActions.find((h) => h.code === 'B3_NPMMIRROR_SYNC')?.note ?? ''
    assert.ok(note.includes('dsh-mnemon-source-memory-spaces'), note)
    assert.ok(note.includes('+npmmirror sync'), note)
  })

  it('子依赖同步未受理 → 主包兜底（2 次），heal 仍记 B3_NPMMIRROR_SYNC', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const syncs = []
    const { runner } = mockRunner({ add: [failWith(SUB_DEP_MISSING), succeedSecondAdd] })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'dsh-mnemon', version: '0.5.48', integrity: sha512('good') },
      baseTx(dir, runner, {
        retryDelaysMs: [0],
        syncNpmmirror: async (pkg) => { syncs.push(pkg); return pkg !== 'dsh-mnemon-source-memory-spaces' },
        clearLatestCache: () => {},
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
    assert.deepEqual(syncs, ['dsh-mnemon-source-memory-spaces', 'dsh-mnemon'])
    assert.ok(healCodes(r).includes('B3_NPMMIRROR_SYNC'))
  })

  it('报错无可提取包名 → 退回主包同步（既有语义；负向锚：现状即绿——HEAD 恒同步 req.pkg，新逻辑提取失败同形）', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const BARE = '命令失败 (exit 1): ERR_PNPM_NO_MATCHING_VERSION while fetching it from https://registry.npmmirror.com/'
    const syncs = []
    const { runner } = mockRunner({ add: [failWith(BARE), succeedSecondAdd] })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'dsh-mnemon', version: '0.5.48', integrity: sha512('good') },
      baseTx(dir, runner, {
        retryDelaysMs: [0],
        syncNpmmirror: async (pkg) => { syncs.push(pkg); return true },
        clearLatestCache: () => {},
      }), makeScope(dir),
    )
    assert.equal(r.status, 'committed')
    assert.deepEqual(syncs, ['dsh-mnemon'])
  })
})

// ---------- B3 kill switch 集成（缺省 sync 实现 + DSHM_MIRROR_SYNC=0，评审 R1-6，ADR-0012） ----------

describe('B3 kill switch 集成（评审 R1-6，ADR-0012）', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  const npmmirrorOutcome = () => failWith(`${NO_MATCHING} while fetching it from https://registry.npmmirror.com/`)

  it('npmmirror outcome + 缺省 sync 实现 + kill switch → 零网络、不清缓存、退避重试照旧', async () => {
    dir = makeProfile({
      'package.json': manifest({ dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile(),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const clears = []
    process.env.DSHM_MIRROR_SYNC = '0'
    try {
      const { runner } = mockRunner({
        add: [
          npmmirrorOutcome(),
          async () => {
            writeFileSync(join(dir, 'package.json'), manifest({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
            writeFileSync(join(dir, 'pnpm-lock.yaml'), lockFile({ pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good'), withOverrides: false }))
            return { class: 'ok', output: 'added' }
          },
        ],
      })
      const r = await runProfileTransaction(
        { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
        baseTx(dir, runner, {
          retryDelaysMs: [0],
          clearLatestCache: () => {
            clears.push(1)
          },
        }), makeScope(dir),
      )
      assert.equal(r.status, 'committed', `heals=${JSON.stringify(r.healActions)}`)
      assert.ok(!healCodes(r).includes('B3_NPMMIRROR_SYNC'), 'kill switch 下不产生 sync heal')
      assert.equal(clears.length, 0, 'kill switch 下不清缓存')
      assert.equal(healCodes(r).filter((c) => c === 'B3_LAG_RETRY').length, 1, '退避重试照旧')
    } finally {
      delete process.env.DSHM_MIRROR_SYNC
    }
  })
})

// ---------- 补丁映射 YAML 引号宽容与重复键根治（0.9.94 D9） ----------

describe('补丁映射 YAML 引号宽容与重复键根治（0.9.94 D9）', () => {
  let dir = ''
  beforeEach(() => {
    dir = compTempProfile()
  })
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  // 夹具前提（评审 N1，五例通用）：被补偿坏包一律 pkg-a；mapping 键一律异包名——
  // strip（profile-transaction.ts:1123，正则宽容单/双/无引号、谓词与 mappingFor 同源）
  // 恒先于 restore 摘除与坏包同名的补丁行，预置行必须异包才能幸存、红绿判读才成立。

  function compSeedSingleQuoted() {
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - .\npatchedDependencies:\n  'scoped@1.0.0': patches/a.patch\n")
  }

  function mappingOnlyPrior(workspace) {
    return { kind: 'mappingOnly', patchMapping: { workspace, manifest: [] } }
  }

  function compensateRequest(prior) {
    return {
      kind: 'compensate-install',
      pkg: 'pkg-a',
      evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY },
      prior,
    }
  }

  function seedBadPkg() {
    compInstallBadPkg(dir, 'pkg-a')
    compWriteManifestDeps(dir, { 'pkg-a': '2.0.0' })
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
  }

  it('T1 单引号在场：restore 解析去重——不追加双引号行、ws 恰一次、事务 ok（今日红：两行并存）', async () => {
    seedBadPkg()
    compSeedSingleQuoted()
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      compensateRequest(mappingOnlyPrior([{ key: 'scoped@1.0.0', patchPath: 'patches/a.patch' }])),
      { runner: () => tx.runner, profileDir: dir },
      makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    const ws = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
    assert.equal((ws.match(/scoped@1\.0\.0/g) || []).length, 1, `ws 应恰一次出现 scoped@1.0.0：\n${ws}`)
    assert.ok(!ws.includes('"scoped@1.0.0"'), `不应追加双引号行：\n${ws}`)
    assert.equal(yamlParse(ws).patchedDependencies['scoped@1.0.0'], 'patches/a.patch', 'yaml 可解析且键在场')
  })

  it('T2 无引号在场：restore 解析去重同款（今日红：两行并存）', async () => {
    seedBadPkg()
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\npatchedDependencies:\n  other@1.0.0: patches/other.patch\n')
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      compensateRequest(mappingOnlyPrior([{ key: 'other@1.0.0', patchPath: 'patches/other.patch' }])),
      { runner: () => tx.runner, profileDir: dir },
      makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    const ws = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
    assert.equal((ws.match(/other@1\.0\.0/g) || []).length, 1, `ws 应恰一次出现 other@1.0.0：\n${ws}`)
    assert.ok(!ws.includes('"other@1.0.0"'), `不应追加双引号行：\n${ws}`)
    assert.equal(yamlParse(ws).patchedDependencies['other@1.0.0'], 'patches/other.patch', 'yaml 可解析且键在场')
  })

  it('T3 模拟 pnpm 解析炸（端到端）：restore 造重复键 → add 解析抛 → 今日非 committed；修复后无重复、一次过', async () => {
    seedBadPkg()
    compWriteLock(dir, `  pkg-a@2.0.0:\n    resolution: {integrity: ${INTEGRITY_2}}\n  pkg-a@1.0.0:\n    resolution: {integrity: ${INTEGRITY}}`)
    compSeedSingleQuoted()
    const tx = compFakeRunner(dir, {
      // 模拟真实 pnpm：先解析 workspace 再动笔，遇重复键抛（yaml@2.9.1 实测 "Map keys must be unique"）
      addBehavior: async (arg) => {
        yamlParse(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'))
        compWriteManifestDeps(dir, { ...compManifestDeps(dir), 'pkg-a': arg.split('@').slice(1).join('@') })
        const pkgDir = join(dir, 'node_modules', 'pkg-a')
        mkdirSync(pkgDir, { recursive: true })
        writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'pkg-a', version: '1.0.0' }))
        return { class: 'ok', output: 'restored', buildApprovals: [], fallbackAllBuilds: false }
      },
    })
    const res = await runProfileTransaction(
      {
        kind: 'compensate-install',
        pkg: 'pkg-a',
        evidence: { source: 'npm', manifestSpec: '2.0.0', resolvedVersion: '2.0.0', integrity: INTEGRITY_2 },
        prior: {
          kind: 'dependency',
          state: {
            manifestSpec: '^1.0.0', installSpec: '^1.0.0', resolvedVersion: '1.0.0', sourceKind: 'npm',
            integrity: INTEGRITY, lockResolution: { version: '1.0.0', integrity: INTEGRITY },
            patchMapping: { workspace: [{ key: 'scoped@1.0.0', patchPath: 'patches/a.patch' }], manifest: [] }, restorable: true,
          },
        },
      },
      { runner: () => tx.runner, profileDir: dir },makeScope(dir),
    )
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.deepEqual(tx.calls.add, ['pkg-a@^1.0.0'])
    const ws = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
    assert.equal((ws.match(/scoped@1\.0\.0/g) || []).length, 1, `ws 应无重复键：\n${ws}`)
    assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', 'pkg-a', 'package.json'), 'utf8')).version, '1.0.0')
  })

  it('T4 坏 YAML + 双引号子串在场：今日假 committed；修复后 fail-closed 报「复读失败」（新行为钉例）', async () => {
    seedBadPkg()
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\npatchedDependencies: [unclosed "scoped@1.0.0"\n')
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      compensateRequest(mappingOnlyPrior([{ key: 'scoped@1.0.0', patchPath: 'patches/a.patch' }])),
      { runner: () => tx.runner, profileDir: dir },
      makeScope(dir),
    )
    assert.equal(res.status, 'manual-repair', JSON.stringify(res))
    assert.equal(res.failure.code, 'COMPENSATE_RESTORE_FAILED')
    assert.ok(res.failure.note.includes('pnpm-workspace.yaml 复读失败'), `note 应含复读失败：${res.failure.note}`)
  })

  it('T5 坏 YAML 无子串：restore 退化逐字追加不抛，终态同为 fail-closed「复读失败」而非 INTERNAL_ERROR', async () => {
    seedBadPkg()
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\npatchedDependencies: [unclosed\n')
    const tx = compFakeRunner(dir)
    const res = await runProfileTransaction(
      compensateRequest(mappingOnlyPrior([{ key: 'scoped@1.0.0', patchPath: 'patches/a.patch' }])),
      { runner: () => tx.runner, profileDir: dir },
      makeScope(dir),
    )
    assert.equal(res.status, 'manual-repair', JSON.stringify(res))
    assert.equal(res.failure.code, 'COMPENSATE_RESTORE_FAILED', `不应 INTERNAL_ERROR：${JSON.stringify(res.failure)}`)
    assert.ok(res.failure.note.includes('pnpm-workspace.yaml 复读失败'), `note 应含复读失败：${res.failure.note}`)
    const ws = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
    assert.ok(ws.includes('  "scoped@1.0.0": patches/a.patch'), 'restore 退化分支仍逐字追加（保守不收紧）')
  })
})

describe('generation 投影 verify 跳过（issue #6 修法 B2：代际系统 own 完整性）', () => {
  let dir = ''
  afterEach(() => {
    _setProjectionIoForTests(null)
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  /** generation link: 形态 lockfile：importer 记 link:，packages 段无该包 integrity。 */
  const generationLock = `lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      pkg-a:
        specifier: 1.2.3
        version: link:../.generations/live/pkg-a+1.2.3+abc/node_modules/pkg-a
`

  it('add 后 lock 无 integrity 但 node_modules/<pkg> 是 .generations 投影 → committed + heal 记录', async () => {
    dir = makeProfile({
      'package.json': manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile({ withOverrides: false }),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), generationLock)
        return { class: 'ok', output: 'added' }
      }],
    })
    const pkgPath = join(dir, 'node_modules', 'pkg-a')
    _setProjectionIoForTests({
      lstatSync: (p) => {
        if (p === pkgPath) return { isSymbolicLink: () => true }
        throw new Error(`ENOENT ${p}`)
      },
      readlinkSync: (p) => {
        if (p === pkgPath) return '../../.generations/live/pkg-a+1.2.3+abc/node_modules/pkg-a'
        throw new Error(`EINVAL ${p}`)
      },
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'committed', `实际 ${r.status} failure=${JSON.stringify(r.failure)}`)
    assert.ok(healCodes(r).includes('GENERATION_PROJECTION_ACCEPTED'), `heals=${healCodes(r)}`)
  })

  it('负控：同样 lock 无 integrity、无投影事实 → LOCK_INTEGRITY_MISMATCH rolled-back（跳过必须由事实驱动）', async () => {
    dir = makeProfile({
      'package.json': manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0' } }),
      'pnpm-lock.yaml': lockFile({ withOverrides: false }),
      'pnpm-workspace.yaml': 'packages:\n  - .\n',
    })
    const { runner } = mockRunner({
      add: [async () => {
        writeFileSync(join(dir, 'package.json'), manifest({ name: 's', private: true, dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
        writeFileSync(join(dir, 'pnpm-lock.yaml'), generationLock)
        return { class: 'ok', output: 'added' }
      }],
    })
    const r = await runProfileTransaction(
      { kind: 'install-npm', pkg: 'pkg-a', version: '1.2.3', integrity: sha512('good') },
      baseTx(dir, runner), makeScope(dir),
    )
    assert.equal(r.status, 'rolled-back')
    assert.equal(r.failure.code, 'LOCK_INTEGRITY_MISMATCH')
  })
})

describe('ADR-0030：runner 工厂第二参 profileName（issue #39）', () => {
  it("deps { profileDir, profileName: 'aqua' } → 工厂收到 (profileDir, 'aqua')", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dshm-txname-'))
    const factories = []
    const { runner } = mockRunner()
    try {
      await runProfileTransaction(
        { kind: 'uninstall', pkg: 'pkg-a' },
        { profileDir: dir, profileName: 'aqua', runner: (profileDir2, profileName) => { factories.push([profileDir2, profileName]); return runner } },
        makeScope(dir),
      )
    } catch { /* uninstall validate 可能拒绝——工厂已在 validate 前构造 */ }
    assert.deepEqual(factories[0], [dir, 'aqua'])
  })

  it("不传 profileName → 工厂第二参 = scope.profile.name（T4：scope 单源兜底 web）", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dshm-txname-'))
    const factories = []
    const { runner } = mockRunner()
    try {
      await runProfileTransaction(
        { kind: 'uninstall', pkg: 'pkg-a' },
        { profileDir: dir, runner: (profileDir2, profileName) => { factories.push([profileDir2, profileName]); return runner } },
        makeScope(dir),
      )
    } catch { /* 同上 */ }
    assert.deepEqual(factories[0], [dir, 'web'])
  })
})
