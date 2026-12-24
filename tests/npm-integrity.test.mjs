/**
 * Task 8：npm exact metadata、pnpm lock integrity 与失败回滚。
 * 运行：npm run build && node --test tests/npm-integrity.test.mjs
 */
import { makeScope } from './helpers/scope.mjs'
const SCOPE = makeScope('/tmp/profile')
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { npmVersion } from '../lib/core/versions.js'
import { readPnpmLockIntegrity, assertNpmIntegrity, snapshotFiles, restoreSnapshots, verifySnapshots } from '../lib/core/npm-integrity.js'
import { classifyPnpmError } from '../lib/core/dsh-cli.js'
import { installFromRegistry } from '../lib/core/market-mutation.js'
import { TransactionError } from '../lib/core/profile-transaction.js'
import { _setWireFetchForTests } from '../lib/core/httpx.js'

// 0.9.79：直调 installFromRegistry 会以 'external' 兜底落外部操作日志——隔离 journal
process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(mkdtempSync(join(tmpdir(), 'dshm-npmint-journal-')), 'external-operations.json')

const sha512 = (tag) => `sha512-${tag}${'A'.repeat(20)}`

// ADR-0012 T5：本文件全部用例把 wire 钉在 npmjs 权威源（stub URL 皆为 npmjs 形态）——
// 显式钉源让 npmVersion/npmPackument 主源=npmjs，不触发镜像阶梯、不发起真网探测。
beforeEach(() => {
  process.env.DSHM_NPM_REGISTRY = 'https://registry.npmjs.org'
})
afterEach(() => {
  delete process.env.DSHM_NPM_REGISTRY
})

// Task 11：散文正则迁 code 的共用断言器
const txFailure = (checks) => (err) => {
  assert.ok(err instanceof TransactionError, `应抛 TransactionError（实际 ${err?.constructor?.name}: ${err?.message}）`)
  for (const [label, fn] of Object.entries(checks)) {
    assert.ok(fn(err.result), `${label}：${JSON.stringify({ status: err.result.status, failure: err.result.failure })}`)
  }
  return true
}

// Task 9 迁移：旧注入槽位 → transaction runner 注入
const outcomeOf = (err) => {
  const text = err instanceof Error ? err.message : String(err)
  return { ...classifyPnpmError(text), output: text }
}
const wrapAdd = (fake) => async () => {
  try {
    const r = await fake()
    return { class: 'ok', output: r.output, buildApprovals: r.buildApprovals ?? [], fallbackAllBuilds: r.fallbackAllBuilds === true }
  } catch (err) {
    return outcomeOf(err)
  }
}
const wrapInstall = (fake) => async () => {
  try {
    await fake()
    return { class: 'ok', output: 'install ok' }
  } catch (err) {
    return outcomeOf(err)
  }
}

const LOCK_WITH = (pkg, version, integrity, { quoted = false, peer = '' } = {}) => `lockfileVersion: '9.0'

settings:
  autoInstallPeers: false

importers:
  .:
    dependencies:
      ${quoted ? `'${pkg}'` : pkg}:
        specifier: ${version}
        version: ${version}

packages:
  ${quoted ? `'` : ''}${pkg}@${version}${peer}${quoted ? `'` : ''}:
    resolution: {integrity: ${integrity}}

  other@2.0.0:
    resolution: {integrity: ${sha512('other')}}
`

describe('npmVersion：精确版本 metadata', () => {
  afterEach(() => {
    _setWireFetchForTests(null)
  })

  function stubFetch(url, body) {
    _setWireFetchForTests(async (got) => {
      if (String(got) === url) {
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`unexpected fetch ${got}`)
    })
  }

  it('查询该精确版本 endpoint（不是 /latest）', async () => {
    stubFetch('https://registry.npmjs.org/fake-pkg/1.2.3', {
      version: '1.2.3',
      dist: { integrity: sha512('x'), tarball: 'https://example.com/fake-pkg-1.2.3.tgz' },
    })
    const meta = await npmVersion('fake-pkg', '1.2.3', 1000)
    assert.equal(meta.version, '1.2.3')
    assert.equal(meta.integrity, sha512('x'))
    assert.ok(meta.tarball)
  })

  it('接受 prerelease 与 build metadata', async () => {
    stubFetch('https://registry.npmjs.org/fake-pkg/1.2.3-rc.1', { version: '1.2.3-rc.1', dist: { integrity: sha512('r') } })
    assert.equal((await npmVersion('fake-pkg', '1.2.3-rc.1', 1000)).integrity, sha512('r'))
    stubFetch('https://registry.npmjs.org/fake-pkg/1.2.4+build.1', { version: '1.2.4+build.1', dist: { integrity: sha512('b') } })
    assert.equal((await npmVersion('fake-pkg', '1.2.4+build.1', 1000)).version, '1.2.4+build.1')
  })

  it('拒绝 v 前缀 / range / tag / 脏尾缀（不发请求）', async () => {
    _setWireFetchForTests(async () => {
      throw new Error('不应发起请求')
    })
    for (const bad of ['v1.2.3', '^1.2.3', '~1.2.3', '>=1.2.3', 'latest', 'next', '1.2.3evil', '1.2', '1.2.3.4']) {
      await assert.rejects(() => npmVersion('fake-pkg', bad, 1000), (err) => /精确版本/.test(err.message))
    }
  })
})

describe('readPnpmLockIntegrity', () => {
  it('unscoped 精确定位 resolution.integrity', () => {
    const text = LOCK_WITH('pkg-a', '1.2.3', sha512('aaa'))
    assert.equal(readPnpmLockIntegrity(text, 'pkg-a', '1.2.3'), sha512('aaa'))
  })

  it('scoped 引号键定位', () => {
    const text = LOCK_WITH('@scope/pkg', '2.0.0', sha512('sss'), { quoted: true })
    assert.equal(readPnpmLockIntegrity(text, '@scope/pkg', '2.0.0'), sha512('sss'))
  })

  it('唯一 peer suffix 可剥离', () => {
    const text = LOCK_WITH('pkg-a', '1.2.3', sha512('ppp'), { peer: '(peer@2.0.0)' })
    assert.equal(readPnpmLockIntegrity(text, 'pkg-a', '1.2.3'), sha512('ppp'))
  })

  it('未找到返回 null', () => {
    const text = LOCK_WITH('pkg-a', '1.2.3', sha512('aaa'))
    assert.equal(readPnpmLockIntegrity(text, 'pkg-a', '9.9.9'), null)
    assert.equal(readPnpmLockIntegrity(text, 'missing-pkg', '1.0.0'), null)
  })

  it('多个 peer suffix integrity 不一致 → fail closed', () => {
    const text = `lockfileVersion: '9.0'
packages:
  pkg-a@1.2.3(peerA@1.0.0):
    resolution: {integrity: ${sha512('one')}}
  pkg-a@1.2.3(peerB@2.0.0):
    resolution: {integrity: ${sha512('two')}}
`
    assert.throws(() => readPnpmLockIntegrity(text, 'pkg-a', '1.2.3'), /唯一|fail closed/)
  })

  it('键重复 → fail closed', () => {
    const text = `lockfileVersion: '9.0'
packages:
  pkg-a@1.2.3:
    resolution: {integrity: ${sha512('one')}}
  pkg-a@1.2.3:
    resolution: {integrity: ${sha512('one')}}
`
    assert.throws(() => readPnpmLockIntegrity(text, 'pkg-a', '1.2.3'), /重复/)
  })

  it('lockfileVersion 非 9.0 → fail closed', () => {
    for (const v of ["'6.0'", "'9.1'", '5.4']) {
      const text = `lockfileVersion: ${v}\npackages:\n  pkg-a@1.2.3:\n    resolution: {integrity: x}\n`
      assert.throws(() => readPnpmLockIntegrity(text, 'pkg-a', '1.2.3'), /9\.0/)
    }
  })

  it('相似包名不会误匹配（pkg-a vs pkg）', () => {
    const text = LOCK_WITH('pkg-a', '1.2.3', sha512('aaa'))
    assert.equal(readPnpmLockIntegrity(text, 'pkg', '1.2.3'), null)
  })
})

describe('assertNpmIntegrity', () => {
  it('一致通过；缺失与不一致都抛错', () => {
    assertNpmIntegrity(sha512('x'), sha512('x'), 'pkg', '1.0.0')
    assert.throws(() => assertNpmIntegrity(sha512('x'), null, 'pkg', '1.0.0'), /找不到/)
    assert.throws(() => assertNpmIntegrity(sha512('x'), sha512('y'), 'pkg', '1.0.0'), /不一致/)
  })
})

describe('snapshot/restore', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dshm-snap-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('原先存在的恢复原字节，原先不存在的删除新文件', async () => {
    const keep = join(dir, 'package.json')
    const created = join(dir, 'pnpm-lock.yaml')
    writeFileSync(keep, '{"original":true}')
    const snaps = await snapshotFiles([keep, created])
    assert.equal(snaps[0].existed, true)
    assert.equal(snaps[1].existed, false)
    // 模拟安装改动/新建
    writeFileSync(keep, '{"mutated":true}')
    writeFileSync(created, 'lockfileVersion: \'9.0\'\n')
    await restoreSnapshots(snaps)
    assert.equal(readFileSync(keep, 'utf8'), '{"original":true}')
    assert.equal(existsSync(created), false)
  })

  // Y2（第三轮复审）：F2 fail-closed 的确定性回归——fsOps 缝注入读取异常，不依赖 chmod
  const readErr = (code) => async () => { throw Object.assign(new Error(code.toLowerCase()), { code }) }
  const readEnoent = async () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }) }

  it('verifySnapshots：originally-absent + ENOENT → 通过', async () => {
    const absent = { path: join(dir, 'new-file.yaml'), existed: false, bytes: null }
    await verifySnapshots([absent], { readFile: readEnoent })
  })

  it('verifySnapshots：originally-absent + EACCES → 失败（不可读 ≠ 不存在）', async () => {
    const absent = { path: join(dir, 'new-file.yaml'), existed: false, bytes: null }
    await assert.rejects(
      () => verifySnapshots([absent], { readFile: readErr('EACCES') }),
      (err) => /EACCES|读取失败/.test(err.message),
    )
  })

  it('verifySnapshots：originally-absent + EIO → 失败', async () => {
    const absent = { path: join(dir, 'new-file.yaml'), existed: false, bytes: null }
    await assert.rejects(
      () => verifySnapshots([absent], { readFile: readErr('EIO') }),
      (err) => /EIO|读取失败/.test(err.message),
    )
  })

  it('verifySnapshots：existed + 字节不一致 → 失败；字节一致 → 通过', async () => {
    const file = join(dir, 'package.json')
    writeFileSync(file, 'original-bytes')
    const snaps = await snapshotFiles([file])
    writeFileSync(file, 'mutated-bytes')
    await assert.rejects(
      () => verifySnapshots(snaps),
      (err) => /复验不一致/.test(err.message),
    )
    writeFileSync(file, 'original-bytes')
    await verifySnapshots(snaps)
  })
})

function writeMarkerPkg(profileDir, pkg, version) {
  const pkgDir = join(profileDir, 'node_modules', ...pkg.split('/'))
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: pkg, version, main: 'index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(pkgDir, 'index.js'), 'module.exports = {}\n')
}

describe('installEntry：integrity fail-closed 与回滚', () => {
  let profile = ''
  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'dshm-profile-'))
  })
  afterEach(() => {
    rmSync(profile, { recursive: true, force: true })
  })

  const entry = { id: 'p', name: 'P', description: 'd', category: 'tools', tags: [], source: 'npm', npm: 'pkg-a' }

  /** 事务注入构造（真实 profile 防护断言：profileDir 必须在 tmpdir 下）。 */
  function baseDeps(overrides = {}) {
    assert.ok(profile.startsWith(tmpdir()), 'transaction.profileDir 必须位于 os.tmpdir() 下（不触碰真实 web profile）')
    const { runnerOps, transaction, ...rest } = overrides
    return {
      loadRegistry: async () => ({
        configuredAddress: '', activeAddress: null, source: 'default-raw', status: 'ready',
        isDefault: true, stale: false, fetchedAt: null, errors: [], count: 1,
        registry: { version: 1, plugins: [entry] },
      }),
      npmLatest: async () => ({ version: '1.2.3', integrity: sha512('good') }),
      precheck: async () => null, // 预检桩：兼容（不打网络；incompatible 路径在 market.test 覆盖）
      ...rest,
      transaction: {
        profileDir: profile,
        runner: () => ({
          add: wrapAdd(async () => { throw new Error('不应调用 add') }),
          remove: async () => outcomeOf(new Error('remove 失败')),
          frozenInstall: wrapInstall(async () => undefined),
          rebuildInstall: wrapInstall(async () => undefined),
          ...(runnerOps || {}),
        }),
        ...(transaction || {}),
      },
    }
  }

  it('fake install 写入一致 lock → 安装成功', async () => {
    const fakeAdd = async () => {
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'pkg-a': '1.2.3' } }))
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.2.3', sha512('good')))
      writeMarkerPkg(profile, 'pkg-a', '1.2.3')
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    const res = await installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({ runnerOps: { add: wrapAdd(fakeAdd) } }))
    assert.equal(res.version, '1.2.3')
    assert.equal(res.needsRestart, true)
  })

  it('旧版 CLI 写入锚定 range（^1.2.3）→ 放行，lockfile integrity 继续兜底', async () => {
    const fakeAdd = async () => {
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'pkg-a': '^1.2.3' } }))
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.2.3', sha512('good')))
      writeMarkerPkg(profile, 'pkg-a', '1.2.3')
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    const res = await installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({ runnerOps: { add: wrapAdd(fakeAdd) } }))
    assert.equal(res.version, '1.2.3')
    assert.ok(res.healActions?.some((h) => h.code === 'RANGE_ANCHOR_ACCEPTED'), 'range 锚定放行记录在案')
    assert.ok(res.healActions.some((h) => h.note.includes('^1.2.3')), 'note 点名实际写入的 range')
  })

  it('~ 锚定 range 同样放行；漂移 spec（1.2.4）仍 fail closed', async () => {
    // Task 9 迁移：漂移 spec 由 fake add 真实写入 manifest（严格读取器读到 1.2.4），断言零改动
    let specWrites = 0
    const fakeAdd = async () => {
      specWrites += 1
      const spec = specWrites === 1 ? '~1.2.3' : '1.2.4'
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'pkg-a': spec } }))
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.2.3', sha512('good')))
      writeMarkerPkg(profile, 'pkg-a', '1.2.3')
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    const res = await installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({ runnerOps: { add: wrapAdd(fakeAdd) } }))
    assert.equal(res.version, '1.2.3')
    await assert.rejects(
      () => installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({ runnerOps: { add: wrapAdd(fakeAdd) } })),
      txFailure({
        '版本漂移 fail closed': (r) => r.failure.code === 'DEP_VERSION_MISMATCH',
        '原文在案': (r) => r.failure.note.includes('1.2.4 与目标 1.2.3 不一致'),
        '进入回滚': (r) => r.status === 'rolled-back',
      }),
    )
  })

  it('integrity mismatch → 抛错并 best-effort 回滚到原字节', async () => {
    const originalPkg = JSON.stringify({ dependencies: { existing: '^1.0.0' } })
    const originalLock = 'lockfileVersion: \'9.0\'\npackages:\n  existing@1.0.0:\n    resolution: {integrity: old}\n'
    writeFileSync(join(profile, 'package.json'), originalPkg)
    writeFileSync(join(profile, 'pnpm-lock.yaml'), originalLock)
    let restored = false
    const fakeAdd = async () => {
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { existing: '^1.0.0', 'pkg-a': '1.2.3' } }))
      // 写入错误 integrity
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.2.3', sha512('EVIL')))
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    await assert.rejects(
      () => installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({
        runnerOps: {
          add: wrapAdd(fakeAdd),
          frozenInstall: wrapInstall(async () => {
            restored = true
          }),
        },
      })),
      txFailure({
        'integrity 校验失败': (r) => r.failure.code === 'LOCK_INTEGRITY_MISMATCH',
        '已回滚（rolled-back）': (r) => r.status === 'rolled-back',
        '字节还原已验证': (r) => r.snapshotRestoreVerified === true,
      }),
    )
    assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), originalPkg, 'manifest 恢复原字节')
    assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), originalLock, 'lockfile 恢复原字节')
    assert.equal(restored, true, '执行了恢复安装')
  })

  it('npm metadata 缺 integrity → 拒绝安装且不触碰 profile', async () => {
    let touched = false
    await assert.rejects(
      () => installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({
        npmLatest: async () => ({ version: '1.2.3' }),
        runnerOps: {
          add: wrapAdd(async () => {
            touched = true
            return { output: '', buildApprovals: [], fallbackAllBuilds: false }
          }),
        },
      })),
      (err) => /缺少 dist integrity/.test(err.message),
    )
    assert.equal(touched, false)
  })

  it('回滚失败同时报告 integrity 与 rollback 两类错误', async () => {
    const fakeAdd = async () => {
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'pkg-a': '1.2.3' } }))
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.2.3', sha512('EVIL')))
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    await assert.rejects(
      () => installFromRegistry('p', {}, { scope: SCOPE }, baseDeps({
        runnerOps: {
          add: wrapAdd(fakeAdd),
          frozenInstall: wrapInstall(async () => {
            throw new Error('frozen install 也失败')
          }),
        },
      })),
      txFailure({
        'integrity 校验失败（原始失败码保留）': (r) => r.failure.code === 'LOCK_INTEGRITY_MISMATCH',
        '人工修复态': (r) => r.status === 'manual-repair',
        'rollback 错误在案': (r) => r.failure.note.includes('frozen install 也失败'),
        'profileConverged=false': (r) => r.profileConverged === false,
      }),
    )
  })

  it('user-specified exact version 走精确 endpoint 而不是 /latest', async () => {
    _setWireFetchForTests(async (got) => {
      const url = String(got)
      if (url === 'https://registry.npmjs.org/pkg-a/1.0.5') {
        return new Response(JSON.stringify({ version: '1.0.5', dist: { integrity: sha512('exact') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`不应请求 ${url}`)
    })
    const fakeAdd = async () => {
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { 'pkg-a': '1.0.5' } }))
      writeFileSync(join(profile, 'pnpm-lock.yaml'), LOCK_WITH('pkg-a', '1.0.5', sha512('exact')))
      writeMarkerPkg(profile, 'pkg-a', '1.0.5')
      return { output: 'ok', buildApprovals: [], fallbackAllBuilds: false }
    }
    const res = await installFromRegistry('p', {}, { version: '1.0.5', scope: SCOPE }, baseDeps({ runnerOps: { add: wrapAdd(fakeAdd) } }))
    assert.equal(res.version, '1.0.5')
    _setWireFetchForTests(null)
  })
})
