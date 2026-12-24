/**
 * ADR-0030（issue #39）：dshm CLI 自定义 profile 门禁放开与写命令接线。
 * 门禁：安全自定义名放行；desktop/tauri 名拒绝（CLI 不做桌面文件事务）；不安全名拒绝。
 * 运行：npm run build && node --test tests/cli-custom-profile.test.mjs
 */
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { webProfileDir, desktopProfileDir, dshHome } from '../lib/core/env.js'

async function runCapture(argv, deps = {}) {
  // ADR-0043 T5：写命令经 deps.intake（真 intake + recordingLadder）；ladderScripts 按 --profile 名编段
  const { runCli } = await import('../lib/cli.js')
  const lines = []
  const errLines = []
  const code = await runCli(argv, deps, { out: (l) => lines.push(l), err: (l) => errLines.push(l) })
  return { code, text: lines.join('\n'), errText: errLines.join('\n') }
}

/** 写命令测试夹具：构造 CLI intake（channel 'cli'、policy 'cli'），ladderScripts 为记录+回放脚本。 */
async function cliIntakeWith(profileName, profileDir, ladderScripts) {
  const { createIntake, createLiveNetPort, createNullManagerPort, createWebLadder } = await import('../lib/core/intake.js')
  const { recordingLadder } = await import('./helpers/intake-fakes.mjs')
  const profile = { name: profileName, kind: 'web', dir: profileDir, source: 'fallback' }
  // policy 'cli' 恒 web 梯（结构性）——脚本经 WebLadderTargets 缝注入（desktop 梯不可达占位）。
  // 适配层：targets 四参形态收合为单 req 对象（与 recordingLadder 的 calls 记录形态一致）
  const adapted = {}
  for (const [k, fn] of Object.entries(ladderScripts)) {
    if (k === 'set-enabled') adapted.setEnabled = (pkg, enabled, deps) => fn({ pkg, enabled, scope: deps?.scope, deps })
    else adapted[k] = (a, b, c, d) => fn({ id: a, pkg: a, cfg: b, currentVersion: b === undefined ? undefined : undefined, ...c, deps: d })
  }
  const ladder = createWebLadder({}, adapted)
  const { ladder: deadLadder } = recordingLadder({})
  return createIntake(
    { manager: createNullManagerPort(), net: createLiveNetPort(), ladder, desktopLadder: deadLadder },
    { profile, namespace: 'cli', channel: 'cli', policy: 'cli' },
  )
}

let cacheRoot = ''
beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), 'dshm-cli-cp-'))
  // install/upgrade/uninstall 成功/失败都会落外部操作日志——隔离，不触碰真实 ~/.dsh
  process.env.DSHM_EXTERNAL_JOURNAL_FILE = join(cacheRoot, 'external-operations.json')
})
afterEach(() => {
  delete process.env.DSHM_EXTERNAL_JOURNAL_FILE
  if (cacheRoot) rmSync(cacheRoot, { recursive: true, force: true })
})

const installResult = { id: 'p', pkg: 'p', spec: 'p@1.0.0', version: '1.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '' }
const upgradeResult = { id: 'p', pkg: 'p', spec: 'p@2.0.0', version: '2.0.0', buildApprovals: [], fallbackAllBuilds: false, needsRestart: true, output: '', fromVersion: '1.0.0' }
const uninstallResult = { pkg: 'p', liveDisabled: false, needsRestart: true, leftovers: [] }
const toggleResult = { pkg: 'p', enabled: true, applied: 'restart-required', via: 'fallback', warnings: [] }

describe('ADR-0030：dshm CLI 门禁放开 + 写命令接线', () => {
  it("--profile aqua install --id p → 放行，installFromRegistry opts.scope 收 aqua dir/name（T4 scope 单源）", async () => {
    const captured = []
    const { code } = await runCapture(['install', '--id', 'p', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { install: async (req) => { captured.push({ id: req.id, opts: req }); return installResult } }),
    })
    assert.equal(code, 0)
    assert.equal(captured[0].opts.scope.profile.dir, join(dshHome(), 'profiles', 'aqua'))
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it("--profile aqua upgrade --pkg p --yes → 放行，upgradePlugin opts.scope 接线（T4）", async () => {
    const captured = []
    const { code } = await runCapture(['upgrade', '--pkg', 'p', '--yes', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { upgrade: async (req) => { captured.push({ pkg: req.pkg, opts: req }); return upgradeResult } }),
    })
    assert.equal(code, 0)
    assert.equal(captured[0].opts.scope.profile.dir, join(dshHome(), 'profiles', 'aqua'))
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it("--profile aqua uninstall --pkg p --yes → 放行，uninstallPlugin opts.scope 接线（T4）", async () => {
    const captured = []
    const { code } = await runCapture(['uninstall', '--pkg', 'p', '--yes', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { uninstall: async (req) => { captured.push({ pkg: req.pkg, opts: req }); return uninstallResult } }),
    })
    assert.equal(code, 0)
    assert.equal(captured[0].opts.scope.profile.dir, join(dshHome(), 'profiles', 'aqua'))
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it("--profile aqua toggle --pkg p --on --yes → 放行，togglePlugin deps.scope 收 profileDir/name（T4）", async () => {
    const captured = []
    const { code } = await runCapture(['toggle', '--pkg', 'p', '--on', '--yes', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { 'set-enabled': async (req) => { captured.push({ pkg: req.pkg, enabled: req.enabled, opts: req }); return toggleResult } }),
    })
    assert.equal(code, 0)
    assert.equal(captured[0].opts.scope.profile.dir, join(dshHome(), 'profiles', 'aqua'))
    assert.equal(captured[0].opts.scope.profile.name, 'aqua')
  })

  it('--profile desktop install → 拒绝并指引官方 Desktop 插件管理页', async () => {
    const { code, errText } = await runCapture(['install', '--id', 'p', '--profile', 'desktop'], {})
    assert.equal(code, 1)
    assert.ok(errText.includes('desktop'), '拒绝文案应点明 desktop')
  })

  it('--profile tauri install → 拒绝', async () => {
    const { code } = await runCapture(['install', '--id', 'p', '--profile', 'tauri'], {})
    assert.equal(code, 1)
  })

  it('--profile ../evil install → 拒绝（名字不可用作目录段）', async () => {
    const { code, errText } = await runCapture(['install', '--id', 'p', '--profile', '../evil'], {})
    assert.equal(code, 1)
    assert.ok(errText.includes('cannot be used as a directory segment'), '拒绝文案锚（0.13.x 起 CLI 产出英文缺省）')
  })

  it('无 flag install → web 零漂移（opts.scope 名 web / dir webProfileDir()，T4 scope 单源行为等值）', async () => {
    const captured = []
    const { code } = await runCapture(['install', '--id', 'p'], {
      intake: await cliIntakeWith('web', webProfileDir(), { install: async (req) => { captured.push({ opts: req }); return installResult } }),
    })
    assert.equal(code, 0)
    assert.equal(captured[0].opts.scope.profile.dir, webProfileDir())
    assert.equal(captured[0].opts.scope.profile.name, 'web')
  })

  it('doctor --profile aqua --json → profileDir 为 profiles/aqua；--profile desktop --json → desktopProfileDir()', async () => {
    const aqua = await runCapture(['doctor', '--json', '--profile', 'aqua'], {})
    assert.equal(aqua.code, 0)
    const aquaReport = JSON.parse(aqua.text)
    assert.equal(aquaReport.profileDir, join(dshHome(), 'profiles', 'aqua'))
    const desktop = await runCapture(['doctor', '--json', '--profile', 'desktop'], {})
    assert.equal(desktop.code, 0)
    const desktopReport = JSON.parse(desktop.text)
    assert.equal(desktopReport.profileDir, desktopProfileDir())
  })

  // ---------- 读侧接线（issue #42）：list/outdated/search 必须把 --profile 传进 core ----------
  // 断言只看 captured opts 与 exit code，不匹配输出文本；夹具 registryState 字面量同
  // host-api-profile.test.mjs 既有 listMarket 形态。注意：outdated 夹具必须带 community.status
  // 走真路径——market.test.mjs :918 既有夹具缺该字段靠 dispatch catch 兜 exit 1，不模仿。
  it('--profile aqua list → listInstalledWithMeta opts 收 profileDir/profile', async () => {
    const captured = []
    const { code } = await runCapture(['list', '--profile', 'aqua'], {
      listInstalledWithMeta: async (cfg, opts) => {
        captured.push(opts)
        return { items: [], others: 0, profileDir: join(dshHome(), 'profiles', 'aqua'), registryState: { status: 'stale', source: 'bundled', stale: true, isDefault: true, fetchedAt: null, errors: [], count: 0 }, community: { status: 'ready', acceptedCount: 0 } }
      },
    })
    assert.equal(code, 0)
    assert.equal(captured[0].scope.profile.dir, join(dshHome(), 'profiles', 'aqua'), 'list 已装枚举不得落 webProfileDir()')
    assert.equal(captured[0].scope.profile.name, 'aqua', 'registry/社区缓存按 profile 分段')
  })

  it('--profile aqua outdated → listInstalledWithMeta opts 收 profileDir/profile', async () => {
    const captured = []
    const { code } = await runCapture(['outdated', '--profile', 'aqua'], {
      listInstalledWithMeta: async (cfg, opts) => {
        captured.push(opts)
        return { items: [{ pkg: 'p', name: 'p', version: '1.2.3', source: 'npm', spec: 'p@1.2.3', outdated: false, latestErrorCode: null, registryId: 'p', latestVersion: '1.2.3' }], others: 0, profileDir: join(dshHome(), 'profiles', 'aqua'), registryState: { status: 'stale', source: 'bundled', stale: true, isDefault: true, fetchedAt: null, errors: [], count: 0 }, community: { status: 'ready', acceptedCount: 0 } }
      },
    })
    assert.equal(code, 0)
    assert.equal(captured[0].scope.profile.dir, join(dshHome(), 'profiles', 'aqua'), 'outdated 已装枚举不得落 webProfileDir()')
    assert.equal(captured[0].scope.profile.name, 'aqua', 'registry/社区缓存按 profile 分段')
  })

  it('--profile aqua search kw → listMarket opts 收 profileDir/profile', async () => {
    const captured = []
    const { code } = await runCapture(['search', 'kw', '--profile', 'aqua'], {
      listMarket: async (cfg, opts) => {
        captured.push(opts)
        return { items: [], total: 0, offset: 0, limit: 10, categoryCounts: { primary: 0, community: 0 }, registryState: { status: 'stale', source: 'bundled', stale: true, isDefault: true, fetchedAt: null, errors: [], count: 0 }, community: { status: 'ready', acceptedCount: 0 } }
      },
    })
    assert.equal(code, 0)
    assert.equal(captured[0].scope.profile.dir, join(dshHome(), 'profiles', 'aqua'), 'search 已装徽标不得落 webProfileDir()')
    assert.equal(captured[0].scope.profile.name, 'aqua', 'registry/社区缓存按 profile 分段')
  })

  // ---------- web 梯 profile 漏传修复（0.13.5 前置）：写命令 opts 与 registry 读命令同段缓存 ----------
  it('--profile aqua install / upgrade → installFromRegistry/upgradePlugin opts.scope 收 aqua（T4 scope 单源）', async () => {
    const captured = []
    const { code: installCode } = await runCapture(['install', '--id', 'p', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { install: async (req) => { captured.push({ fn: 'install', opts: req }); return installResult } }),
    })
    assert.equal(installCode, 0)
    assert.equal(captured[0].opts.scope.profile.name, 'aqua', 'installFromRegistry opts.scope 单源（registry 读侧缓存分段）')
    assert.equal(captured[0].opts.scope.profile.dir, join(dshHome(), 'profiles', 'aqua'))

    const { code: upgradeCode } = await runCapture(['upgrade', '--pkg', 'p', '--yes', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { upgrade: async (req) => { captured.push({ fn: 'upgrade', opts: req }); return upgradeResult } }),
    })
    assert.equal(upgradeCode, 0)
    assert.equal(captured[1].opts.scope.profile.name, 'aqua', 'upgradePlugin opts.scope 同透传')
  })

  it("--profile aqua registry → loadRegistry opts.profile === 'aqua'（读侧不再落 web 段缓存）", async () => {
    const captured = []
    const { code } = await runCapture(['registry', '--profile', 'aqua'], {
      loadRegistry: async (cfg, opts) => {
        captured.push(opts)
        return { configuredAddress: '', activeAddress: 'https://example.com/r.json', source: 'default-raw', status: 'ready', isDefault: true, stale: false, fetchedAt: '2026-12-23T00:00:00.000Z', errors: [], count: 1, registry: { version: 1, plugins: [{ id: 'p', name: 'P', category: 'tools', source: 'npm', npm: 'pkg-p' }] } }
      },
    })
    assert.equal(code, 0)
    assert.equal(captured[0].scope.profile.name, 'aqua', 'dshm registry 读侧按 --profile 分段（与写命令同段）')
    assert.equal(captured[0].scope.namespace, 'cli', 'namespace 通道键不受影响')
  })

  it('陷阱 #23（ADR-0043 T5 收口）：--profile aqua 跑 registry 后缓存落 tmp/cli/ 段且无 tmp/host/ 段（段漂移 typecheck 不可检，fs 断言补位）', async () => {
    // 真 loadRegistry（无假件）+ 环回线路成功（DSHM_REGISTRY_URL env 注入位）：writeCacheFile
    // 真实落盘（bundled 兜底形态不写缓存，故必须走线路成功通路）；DSHM_CACHE_DIR 指 tmp 根
    // （文件既有 env 隔离纪律）。namespace 段的落盘位置是本用例唯一断言面——对偶 T3b
    // 「显式 web 同键」钉例（那边钉 web 段同键，这边钉 cli 段不漂向 host）。
    const regFile = join(cacheRoot, 'loopback-registry.json')
    writeFileSync(regFile, JSON.stringify({
      version: 1,
      plugins: [{ id: 'trap23', name: 'Trap23', description: 'd', category: 'essentials', tags: [], source: 'npm', npm: 'trap23-pkg' }],
    }))
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(readFileSync(regFile))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = server.address().port
    const prevCache = process.env.DSHM_CACHE_DIR
    const prevUrl = process.env.DSHM_REGISTRY_URL
    process.env.DSHM_CACHE_DIR = cacheRoot
    process.env.DSHM_REGISTRY_URL = `http://127.0.0.1:${port}/registry.json`
    try {
      // 形态一：--profile aqua（非 web 名 → cacheRoot 加 profile 段）→ cache/aqua/cli/
      const ra = await runCapture(['registry', '--profile', 'aqua'], {})
      assert.equal(ra.code, 0, `registry --profile aqua 应 exit 0（环回线路 ready）：${ra.errText.slice(0, 200)}`)
      assert.match(ra.text, /Trap23|trap23/, '环回 registry 的条目应出现在输出（线路确实走到环回源）')
      const aquaCliDir = join(cacheRoot, 'aqua', 'cli')
      assert.ok(existsSync(aquaCliDir), 'cache/aqua/cli/ 段目录应存在（profile 段 × cli namespace 段）')
      const aquaFiles = existsSync(aquaCliDir) ? readdirSync(aquaCliDir) : []
      assert.ok(aquaFiles.filter((f) => f.endsWith('.json')).length >= 1, `cache/aqua/cli/ 段应有缓存产物，实际：${aquaFiles.join(',')}`)

      // 形态二：默认（web 名 → cacheRoot 旧路径基座）→ cache/cli/
      const rw = await runCapture(['registry'], {})
      assert.equal(rw.code, 0, `registry（默认 web）应 exit 0：${rw.errText.slice(0, 200)}`)
      const webCliDir = join(cacheRoot, 'cli')
      assert.ok(existsSync(webCliDir), 'cache/cli/ 段目录应存在（web 名走旧路径基座 × cli namespace 段）')
      const webFiles = existsSync(webCliDir) ? readdirSync(webCliDir) : []
      assert.ok(webFiles.filter((f) => f.endsWith('.json')).length >= 1, `cache/cli/ 段应有缓存产物，实际：${webFiles.join(',')}`)

      // 段漂移防线：两种形态全程不得出现 host 段（cli 通道 namespace 恒 cli）
      assert.ok(
        !existsSync(join(cacheRoot, 'host')) && !existsSync(join(cacheRoot, 'aqua', 'host')),
        '不得出现 cache/host/ 段（cli 通道 namespace 不得漂向 host）',
      )
    } finally {
      server.close()
      if (prevCache === undefined) delete process.env.DSHM_CACHE_DIR
      else process.env.DSHM_CACHE_DIR = prevCache
      if (prevUrl === undefined) delete process.env.DSHM_REGISTRY_URL
      else process.env.DSHM_REGISTRY_URL = prevUrl
    }
  })
})

describe('dshm restart --yes 上次重启终态行（issue #51 / ADR-0032）', () => {
  it('① 状态文件存在 → 输出含 ⏮ 上次重启终态：成功（46.3s）', async () => {
    process.env.DSHM_LAST_RESTART_FILE = join(cacheRoot, 'last-restart.json')
    const { writeLastRestart } = await import('../lib/core/restart-state.js')
    await writeLastRestart({ ok: true, via: 'helper', port: 3080, requestChannel: 'cli', at: Date.UTC(2026, 11, 13, 15, 39, 52), elapsedMs: 46300 })
    const channelCalls = []
    const r = await runCapture(['restart', '--yes'], {
      scheduleRestart: (port, opts) => {
        channelCalls.push({ port, opts })
        return { pid: 1, helperPid: undefined, via: 'helper' }
      },
    })
    assert.equal(r.code, 0)
    assert.ok(r.text.includes('⏮ Previous restart record: succeeded (46.3s) · recorded 2026-12-13 · via helper (cli)'), r.text)
    assert.ok(r.text.includes('✅ Restart requested (via helper)'), r.text)
    assert.deepEqual(channelCalls, [{ port: null, opts: { channel: 'cli' } }])
    // F1 修复：CLI 读终态时惰性折叠外部通道 journal（外部通道操作记录可见性）
    const journal = JSON.parse(readFileSync(process.env.DSHM_EXTERNAL_JOURNAL_FILE, 'utf8'))
    assert.equal(journal.length, 1)
    assert.equal(journal[0].kind, 'restart')
    assert.equal(journal[0].channel, 'cli')
  })
  it('② 状态文件缺失 → 输出无 ⏮ 行（与今日逐字节一致）', async () => {
    process.env.DSHM_LAST_RESTART_FILE = join(cacheRoot, 'missing-last-restart.json')
    const r = await runCapture(['restart', '--yes'], {
      scheduleRestart: () => ({ pid: 1, helperPid: undefined, via: 'helper' }),
    })
    assert.equal(r.code, 0)
    assert.ok(!r.text.includes('⏮'), r.text)
    assert.ok(r.text.includes('✅ Restart requested (via helper). Refresh the page once the service is back.'), r.text)
  })
})

// ---------- 构建审批未遂与 --approved-builds 通道（安全修订 sfind-5dbc…） ----------

const approvalPendingResult = {
  ok: false, needsBuildApproval: true, id: 'p', pkg: 'p', spec: 'p@1.0.0',
  pendingBuilds: ['node-pty'],
  message: '该插件需要执行构建脚本（node-pty）。确认后带同样的包名名单重试（approvedBuilds）；dsh-m 不做全量放行（ADR-0002 同语义）',
}

describe('CLI 构建审批未遂分支与 --approved-builds（安全修订 sfind-5dbc…）', () => {
  it('install 未遂 → exit 1 + stderr 指引（名单 + 回显重试语法），stdout 不出现「✅ 已安装」', async () => {
    const { code, text, errText } = await runCapture(['install', '--id', 'p', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { install: async () => approvalPendingResult }),
    })
    assert.equal(code, 1)
    assert.match(errText, /pending approval/)
    assert.match(errText, /node-pty/)
    assert.match(errText, /--approved-builds/)
    assert.ok(!text.includes('✅ installed'), '未遂绝不冒充成功')
  })

  it('install --approved-builds a,b → opts.approvedBuilds 原样透传（逗号分隔，去空白）', async () => {
    const captured = []
    const { code } = await runCapture(['install', '--id', 'p', '--approved-builds', 'node-pty, node-sass', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { install: async (req) => { captured.push(req); return installResult } }),
    })
    assert.equal(code, 0)
    assert.deepEqual(captured[0].approvedBuilds, ['node-pty', 'node-sass'])
  })

  it('install 无 --approved-builds → opts 无显式键（零漂移）', async () => {
    const captured = []
    const { code } = await runCapture(['install', '--id', 'p', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { install: async (req) => { captured.push(req); return installResult } }),
    })
    assert.equal(code, 0)
    assert.ok(!('approvedBuilds' in captured[0]))
  })

  it('upgrade 未遂 → exit 1 + stderr 指引；--approved-builds 同款透传', async () => {
    const captured = []
    const blocked = await runCapture(['upgrade', '--pkg', 'p', '--yes', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { upgrade: async () => approvalPendingResult }),
    })
    assert.equal(blocked.code, 1)
    assert.match(blocked.errText, /pending approval/)
    assert.ok(!blocked.text.includes('✅ upgraded'), '未遂绝不冒充成功')

    const echoed = await runCapture(['upgrade', '--pkg', 'p', '--yes', '--approved-builds', 'node-pty', '--profile', 'aqua'], {
      intake: await cliIntakeWith('aqua', join(dshHome(), 'profiles', 'aqua'), { upgrade: async (req) => { captured.push(req); return upgradeResult } }),
    })
    assert.equal(echoed.code, 0)
    assert.deepEqual(captured[0].approvedBuilds, ['node-pty'])
  })
})
