#!/usr/bin/env node
/**
 * dshm — DSH Marketplace 薄 CLI（DESIGN.md §5）。与 dshm_* agent 工具同核。
 * 变更类命令（uninstall/upgrade/restart）必须带 --yes 显式确认。
 * 独立 CLI 固定 namespace:'cli'（与 Host 的 host namespace cache 互不影响）；
 * registry/search/list/outdated 在清单不可用时打印配置/实际生效地址并 exit 1。
 */
import {
  listInstalledWithMeta,
  listMarket,
  type InstalledResult,
  type MarketResult,
} from './core/market.js'
import { InstallGuardError, type InstallResult, type UpgradeResult } from './core/market-mutation.js'
import { createIntake, createLiveNetPort, createNullManagerPort, createWebLadder, type MutationIntake } from './core/intake.js'
import { runDoctor } from './core/doctor.js'
import { readLauncherPackageVersion } from './core/dsh-version.js'
import { dshProfileDirByName, isDshProfileName, DESKTOP_PROFILE_NAMES, WEB_PROFILE } from './core/env.js'
import { loadRegistry, type LoadedRegistry, type RegistryConfig } from './core/registry.js'
import { parseMarketQueryInput, PRIMARY_CATEGORY_LABELS, SEARCH_CORE_DEADLINE_MS, INSTALLED_CORE_DEADLINE_MS } from './core/market-query.js'
import { publishedAtParts } from './core/published-at.js'
import { COMMUNITY_CATEGORY_LABELS } from './core/community.js'
import { upgradeEffectLine } from './core/activation.js'
import { unsupportedCauseLabel } from './core/upgrade-target.js'
import { pathToFileURL } from 'node:url'
import { realpathSync, existsSync } from 'node:fs'

/** 分类中文标签（0.9.16 策展五桶）：精选桶单一事实源 market-query PRIMARY_CATEGORY_LABELS + 社区已知标签单一事实源；未知 slug 原样。 */
function categoryLabelOf(category: string): string {
  return PRIMARY_CATEGORY_LABELS[category] ?? COMMUNITY_CATEGORY_LABELS[category] ?? category
}

interface Parsed {
  cmd: string
  flags: Record<string, string | boolean>
  /** 非 `--` 且未被 flag 取值消费的词元（2026-10-16：search 取 [0] 作关键词兜底，多余忽略） */
  positionals: string[]
}

/** 可注入 core 依赖（测试用；生产走真实实现）。 */
export interface CliDeps {
  listMarket?: typeof listMarket
  loadRegistry?: typeof loadRegistry
  listInstalledWithMeta?: typeof listInstalledWithMeta
  /** ADR-0043 T5：写路径受理点（生产 = cliIntake 缺省构造；测试经 createIntake + recordingLadder 注入）。 */
  intake?: MutationIntake
}

export interface CliIo {
  out?: (line: string) => void
  err?: (line: string) => void
}

function parseArgs(argv: string[]): Parsed {
  const cmd = argv[0] || 'help'
  const flags: Record<string, string | boolean> = {}
  const positionals: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      positionals.push(a)
      continue
    }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next
      i++
    } else {
      flags[key] = true
    }
  }
  return { cmd, flags, positionals }
}

function cliConfig(): RegistryConfig {
  return {
    registryUrl: process.env.DSHM_REGISTRY_URL || undefined,
    timeoutMs: Number(process.env.DSHM_TIMEOUT_MS) || 20_000,
    cacheTtlMin: Number(process.env.DSHM_CACHE_TTL_MIN) || 60,
    // DSHM_COMMUNITY_CATALOG=0 → 退出社区清单（合并市场退回纯主清单）
    communityCatalog: process.env.DSHM_COMMUNITY_CATALOG === '0' ? false : undefined,
    communityCatalogPin: process.env.DSHM_COMMUNITY_CATALOG_PIN || undefined,
    // issue #76/ADR-0038：CLI 白名单（逗号/空白分隔）；热部署脚本可经环境变量放行本地部署的线上覆盖升级
    localUpgradeAllow: (process.env.DSHM_LOCAL_UPGRADE_ALLOW || '').split(/[\s,]+/).filter(Boolean),
  }
}

/** 搜索工具 deadline 对齐（Task 7）：CLI 无请求 signal，两个 core deadline 常量单源于 market-query（0.9.92，与工具侧共用）。 */

/** latestErrorCode → 安全化原因（与 tools.ts 同表；CLI 终端呈现）。 */
function latestErrorCodeReason(code: string | null | undefined): string {
  switch (code) {
    case 'budget-exhausted':
      return 'GitHub probe budget exhausted'
    case 'rate-limited':
      return 'GitHub rate-limited'
    case 'timeout':
      return 'check timed out'
    default:
      return 'network error'
  }
}

/** issue #126 ③：blocked 项原因标记（目标版本 + 不满足要求 + 当前运行时）。 */
function cliBlockedLabel(it: { upgradeBlocked?: { target: string; runtime: string; unmet: Record<string, string> } | null }): string {
  const b = it.upgradeBlocked
  if (!b) return 'blocked → latest (incompatible with the current DSH runtime)'
  const req = Object.entries(b.unmet).map(([k, v]) => `${k} ${v}`).join(', ')
  return `blocked → v${b.target} (requires ${req}; incompatible with DSH ${b.runtime})`
}

function needFlag(flags: Record<string, string | boolean>, name: string): string {
  const v = flags[name]
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`Missing required flag --${name}`)
  }
  return v.trim()
}

/** 构建放行输出（ADR-0002）：列包名；兜底全量放行如实标注。 */
function outBuildsNote(
  res: { buildApprovals?: string[]; fallbackAllBuilds?: boolean },
  out: (line: string) => void,
): void {
  if (res.fallbackAllBuilds === true) {
    out('⚠️  This plugin ran build scripts (approval list unreadable; fallback-approved all builds).')
    return
  }
  const names = res.buildApprovals ?? []
  if (names.length > 0) out(`⚠️  This plugin ran build scripts; precisely approved: ${names.join(', ')}.`)
}

function requireYes(flags: Record<string, string | boolean>, action: string): void {
  if (flags.yes !== true) {
    throw new Error(`Refusing: ${action} is a mutating operation; pass --yes to confirm explicitly.`)
  }
}

function sourceLabel(s: string): string {
  return { npm: 'npm', github: 'github', link: 'local link', file: 'local file', unknown: 'unknown' }[s] || s
}

/** registry 来源的用户友好名称（CLI 本地终端可见）。 */
function registrySourceLabel(s: string): string {
  return {
    'default-raw': 'GitHub raw file (@main)',
    'default-jsdelivr': 'GitHub mirror (fallback)',
    'default-cache': 'default registry cache',
    bundled: 'bundled snapshot (fallback)',
    'custom-url': 'custom URL source',
    'custom-file': 'local file source',
    'custom-cache': 'custom source (cache)',
    'custom-unavailable': 'custom source (unavailable)',
  }[s] || s
}

function addressLines(state: { configuredAddress: string; activeAddress: string | null }): string[] {
  return [
    `Configured address: ${state.configuredAddress === '' ? '(default official registry)' : state.configuredAddress}`,
    `Active address: ${state.activeAddress ?? '—'}`,
  ]
}

function unavailableLines(state: { configuredAddress: string; activeAddress: string | null; errors: string[] }): string[] {
  return [
    'Registry currently unavailable:',
    ...addressLines(state),
    state.errors.length ? `Errors: ${state.errors.join('; ')}` : '',
  ].filter(Boolean)
}

const HELP = `dshm — DSH Marketplace (DSH plugin marketplace: curated picks + community dual catalog)

Usage: dshm <command> [args]

Read-only commands:
  dshm search [keyword] [--query keyword] [--category essentials|cui-picks|self-dev|tencent-lighthouse|watchlist|<community-slug>] [--source primary|community|all] [--limit N] [--offset N] [--profile <name>]
                                        (the first positional is equivalent to --query and is also the fallback when --query has no value; extra positionals are ignored; source zones: community=community catalog 6,000+ entries / primary=curated picks / all=default; limit defaults to 10; offset paginates)
  dshm list [--profile <name>]          List installed plugins of the target profile (with market badges / upgradable)
  dshm outdated [--profile <name>]      Check installed plugins for newer versions
  dshm registry                        Show registry source and entries
  dshm doctor [--json] [--profile web|desktop]  Profile health check (read-only: farm liveness / residue inventory / account-vs-actual; error-level findings exit 1; --profile desktop is a doctor-only exception)

Mutating commands (all except install require --yes):
  dshm install --id <registry-id> [--version 1.2.3] [--force] [--approved-builds <pkg,pkg>]   (no --yes needed; --force: skip the precheck block after confirming the compat risk; --approved-builds: retry echoing the list after a build-approval abort)
  dshm upgrade --pkg <pkg> --yes [--force] [--approved-builds <pkg,pkg>]
  dshm uninstall --pkg <pkg> --yes
  dshm toggle --pkg <pkg> --on|--off --yes   (toggle enabled state; file-level edit, effective after restart)
  dshm restart --yes                        (refused outside the DSH host; restart via panel / dshm_restart tool / service manager)
  Note: mutating-command mutual exclusion is in-process only — do not start another mutation from the GUI / agent tools while one is running.

Profile targeting (0.9.0; ADR-0030): default is web; --profile <safe custom name> is on equal footing with the web name,
  reading/writing profiles/<name> directly; --profile desktop is available to doctor only (read-only check, ADR-0011) —
  Desktop profile plugin management goes through the official Desktop plugin page.

Environment variables: DSHM_REGISTRY_URL (registry source override), DSHM_TIMEOUT_MS, DSHM_CACHE_TTL_MIN, DSHM_CACHE_DIR,
  DSHM_COMMUNITY_CATALOG=0 (opt out of the community catalog), DSHM_COMMUNITY_CATALOG_PIN (pin the community catalog version),
  DSHM_NPM_REGISTRY (npm metadata source override, ADR-0012; distinct from DSHM_REGISTRY_URL),
  DSHM_MIRROR_SYNC=0 (disable the on-demand npmmirror sync self-heal)
`

export async function runCli(argv: string[], deps: CliDeps = {}, io: CliIo = {}): Promise<number> {
  const out = io.out ?? ((line: string) => console.log(line))
  const err = io.err ?? ((line: string) => console.error(line))
  try {
    return await runCliDispatch(argv, deps, { out, err })
  } catch (e) {
    // 业务错误统一在这里打印并 exit 1（覆盖 install/upgrade/uninstall 等）
    err(`Error: ${e instanceof Error ? e.message : String(e)}`)
    return 1
  }
}

async function runCliDispatch(argv: string[], deps: CliDeps, io: Required<CliIo>): Promise<number> {
  const { out, err } = io
  const d = {
    listMarket: deps.listMarket ?? listMarket,
    loadRegistry: deps.loadRegistry ?? loadRegistry,
    listInstalledWithMeta: deps.listInstalledWithMeta ?? listInstalledWithMeta,
  }
  const { cmd, flags, positionals } = parseArgs(argv)
  const cfg = cliConfig()

  // 0.9.0 双 profile（ADR-0005）→ 0.12.0 修订（ADR-0030）：CLI 放开安全自定义 profile 名——
  // 与 web 名同权，文件事务直达 `profiles/<名>`（读写同目录）；desktop/tauri 名维持拒绝
  // （CLI 不做桌面文件事务，变更走官方 Desktop 插件页）；不安全名（不可作目录段）显式拒绝；
  // 无 flag → web（零漂移）。绝不隐式回落 web（报告 §5.3「不能从不存在的 Desktop 模式推断」）。
  const profileFlag = typeof flags.profile === 'string' ? flags.profile.trim() : ''
  // 0.9.31（ADR-0011）：doctor 是纯 FS 只读体检——desktop 名允许（只读，不与「desktop 管理走官方页」冲突）。
  const doctorDesktop = cmd === 'doctor' && profileFlag === 'desktop'
  if (profileFlag !== '' && profileFlag !== WEB_PROFILE && !doctorDesktop) {
    if (!isDshProfileName(profileFlag)) {
      err(`Error: --profile value cannot be used as a directory segment: ${profileFlag}. Use a profile name without path separators (letters, digits, dots, underscores, hyphens, etc.).`)
      return 1
    }
    if (DESKTOP_PROFILE_NAMES.includes(profileFlag.toLowerCase())) {
      err(`Error: dshm CLI does not manage --profile ${profileFlag} — plugin changes for that profile are delegated to the official manager; the CLI cannot perform file transactions on it.`)
      err('Manage Desktop profile plugins in the official Desktop plugin management page (Settings → Plugins).')
      return 1
    }
  }
  // CLI 目标 profile 唯一解析点（ADR-0030）：写命令与 doctor 共用；desktop 名仅 doctor 可达（门禁已拦写命令）。
  const cliProfileName = profileFlag !== '' ? profileFlag : WEB_PROFILE
  const cliProfileDir = dshProfileDirByName(cliProfileName)
  // CLI 读侧作用域（ADR-0043 T3a）：fallback 形态（CLI 无 profileContext）；T5 flip 起为唯一受理 scope
  const cliScope = { profile: { name: cliProfileName, kind: 'web', dir: cliProfileDir, source: 'fallback' }, namespace: 'cli' } as const
  // ADR-0043 T5：CLI 受理点（policy 'cli' = 不过执行能力门、只 web 文件事务；manager 端口结构占位不可达
  // ——desktop 名门禁上方已拦写命令）。namespace 恒 'cli'：段漂移 typecheck 不可检，靠本行 + 钉例（T6）。
  const writeIntake = deps.intake ?? createIntake(
    { manager: createNullManagerPort(), net: createLiveNetPort(), ladder: createWebLadder() },
    { profile: cliScope.profile, namespace: 'cli', channel: 'cli', policy: 'cli' },
  )

  switch (cmd) {
    case 'help':
    case '--help':
    case '-h':
      out(HELP)
      return 0

    case 'search': {
      // metadata-only：不构造全量 latest；0.9.92 三端查询文法：category/source/limit/offset 经
      // market-query 单一入口归一（与 host-api/工具同源同语义）；文法违规 throw 直飞 dispatch 统一
      // catch（`错误：${msg}` + exit 1，与此前 source 内联报错输出逐字节同款）——非法 category
      // 自此显式报错（≤0.9.91 静默空结果吞错，回归钉例在 cli-search.test.mjs）。
      // 双源判定：主清单 unavailable 但社区有条目 → 照常出页（Q42）；两层皆不可用 → exit 1
      const intake = parseMarketQueryInput(
        { category: flags.category, source: flags.source, limit: flags.limit, offset: flags.offset },
        { limitMax: 80, limitDefault: 10 },
      )
      const result: MarketResult = await d.listMarket(cfg, {
        query: typeof flags.query === 'string' ? flags.query : positionals[0],
        category: intake.category,
        source: intake.source,
        offset: intake.offset,
        limit: intake.limit,
        withLatest: false,
        withPublishedAt: true, // ADR-0031（B5）：维护信号进 CLI 输出
        scope: cliScope,
        deadlineMs: SEARCH_CORE_DEADLINE_MS,
      })
      if (result.registryState.status === 'unavailable') {
        if (result.community.status !== 'ready' && result.community.status !== 'stale') {
          for (const line of unavailableLines(result.registryState)) err(line)
          return 1
        }
        err(`Note: registry unavailable; showing community catalog entries (${result.community.acceptedCount}).`)
      }
      if (result.community.status === 'stale') err('Note: the community catalog is a cached snapshot (probe incomplete; the data shown is not the latest).')
      if (!result.items.length) {
        out('No matching registry entries.')
        return 0
      }
      for (const it of result.items) {
        const inst = it.installed ? ` [installed v${it.installedVersion || '?'}]` : ''
        const zone = it.community === true ? '[community] ' : ''
        out(`• ${it.name} (${it.id})${zone}${it.audience === 'internal' ? '[author-use] ' : ''}· ${categoryLabelOf(it.category)} · ${it.source}${inst}`)
        out(`  ${it.description}`)
        const pub = it.publishedAt ? publishedAtParts(it.publishedAt) : null
        if (pub) out(`  last published ${pub.date} (${pub.days === 0 ? 'today' : `${pub.days} days ago`})`)
      }
      const shown = result.items.length
      const offset = intake.offset
      const nextOffset = offset + shown < result.total ? offset + shown : null
      const s = result.registryState
      out(`\nSource: ${registrySourceLabel(s.source)}${s.stale ? ' (cached)' : ''} · updated: ${s.fetchedAt ?? '—'} · ${result.total} entries total`)
      const c = result.community
      if (c.status !== 'skipped') {
        const cLabel = c.status === 'ready' ? 'ready' : c.status === 'stale' ? 'cached snapshot' : c.status
        out(`Community: ${cLabel} · entries ${c.acceptedCount} · version ${c.version ?? '—'} · route ${c.route ?? '—'}`)
      }
      out(
        nextOffset !== null
          ? `showing ${offset + 1}–${offset + shown} · next page: add --offset ${nextOffset} (other flags unchanged)`
          : `showing ${offset + 1}–${offset + shown} · end of list`,
      )
      return 0
    }

    case 'list': {
      // ADR-0030 读侧接线（issue #42）：与写命令消费同一对 cliProfileDir/cliProfileName，
      // 已装枚举/缓存分段不再静默落 webProfileDir()。
      const result: InstalledResult = await d.listInstalledWithMeta(cfg, { scope: cliScope })
      if (result.registryState.status === 'unavailable') {
        for (const line of unavailableLines(result.registryState)) out(line)
        out('(registry unavailable; listing installed plugins only)')
      }
      if (!result.items.length) {
        out(`No dsh plugins installed in ${cliProfileName} profile (${result.profileDir}) yet.`)
        return 0
      }
      for (const it of result.items) {
        const marks = [
          (result.registryState.status === 'unavailable' ? 'unknown' : it.registryId ? 'market' : 'non-market'),
          it.outdated && it.latestVersion ? `upgradable → v${it.latestVersion}` : null,
          it.upgradeBlocked ? cliBlockedLabel(it) : null,
        ].filter(Boolean).join(', ')
        out(`• ${it.name} (${it.pkg}) v${it.version || '?'} · ${sourceLabel(it.source)}${marks ? ` · ${marks}` : ''}`)
      }
      if (result.others) out(`\n${result.others} non-dsh dependencies not listed.`)
      return 0
    }

    case 'outdated': {
      // 双源判定（Task 7 ⑧）：主 unavailable + 社区 ready → 正常输出 + warning；
      // 社区 stale → 「缓存快照」行；两层皆不可用 → exit 1
      const result: InstalledResult = await d.listInstalledWithMeta(cfg, { scope: cliScope, deadlineMs: INSTALLED_CORE_DEADLINE_MS })
      if (result.registryState.status === 'unavailable') {
        if (result.community.status !== 'ready' && result.community.status !== 'stale') {
          for (const line of unavailableLines(result.registryState)) err(line)
          return 1
        }
        err('Note: registry unavailable; update checks cover only community-registered and local sources.')
      }
      if (result.community.status === 'stale') err('Note: the community catalog is a cached snapshot (the data shown is not the latest).')
      const outdated = result.items.filter((it) => it.outdated)
      const blocked = result.items.filter((it) => it.upgradeBlocked)
      const incomplete = result.items.filter((it) => it.latestErrorCode)
      // 禁止「未完成检查」冒充「全部最新」（Task 7 ⑨）；blocked 项不冒充 upgradable 也不算 up to date（issue #126 ③）
      if (!outdated.length) {
        if (blocked.length) {
          out(`Blocked (${blocked.length}) — latest incompatible with the current DSH; waiting for a compatible upstream release:`)
          for (const it of blocked) out(`  · ${it.name} (${it.pkg}): ${cliBlockedLabel(it)}`)
          if (incomplete.length) {
            out(`\n${incomplete.length} check(s) incomplete:`)
            for (const it of incomplete) out(`  · ${it.name} (${it.pkg}) — ${latestErrorCodeReason(it.latestErrorCode)}`)
          }
          return 0
        }
        if (incomplete.length) {
          out(`No upgradable items among ${result.items.length} plugins; ${incomplete.length} check(s) incomplete:`)
          for (const it of incomplete) out(`  · ${it.name} (${it.pkg}) — ${latestErrorCodeReason(it.latestErrorCode)}`)
          return 0
        }
        out(`All ${result.items.length} plugins are up to date.`)
        return 0
      }
      for (const it of outdated) {
        out(`• ${it.name} (${it.pkg}): v${it.version} → ${it.latestVersion || 'latest'}${it.upgradePath === 'unsupported' ? ` · ${unsupportedCauseLabel(it.upgradePathReason)} — excluded from auto upgrade` : ''}`)
      }
      if (blocked.length) {
        out(`\nBlocked (${blocked.length}) — latest incompatible with the current DSH; excluded from auto upgrade:`)
        for (const it of blocked) out(`  · ${it.name} (${it.pkg}): ${cliBlockedLabel(it)}`)
      }
      if (incomplete.length) {
        out(`\n${incomplete.length} check(s) incomplete:`)
        for (const it of incomplete) out(`  · ${it.name} (${it.pkg}) — ${latestErrorCodeReason(it.latestErrorCode)}`)
      }
      out(`\nUpgrade: dshm upgrade --pkg <pkg> --yes`)
      return 0
    }

    case 'registry': {
      // web 梯 profile 漏传修复：--profile <名> registry 读侧同段缓存（此前恒落 web 段）
      const loaded: LoadedRegistry = await d.loadRegistry(cfg, { scope: cliScope, force: flags.force === true })
      if (loaded.status === 'unavailable') {
        for (const line of unavailableLines(loaded)) err(line)
        return 1
      }
      out(`Source: ${registrySourceLabel(loaded.source)} · updated at: ${loaded.fetchedAt ?? '—'} · entries: ${loaded.count}`)
      for (const line of addressLines(loaded)) out(line)
      for (const e of loaded.registry.plugins) {
        out(`  • ${e.id} · ${e.name} · ${e.category} · ${e.source === 'npm' ? e.npm : e.github}`)
      }
      if (loaded.errors.length) out(`Note: ${loaded.errors.join('; ')}`)
      return 0
    }

    case 'install': {
      const id = needFlag(flags, 'id')
      const version = typeof flags.version === 'string' ? flags.version : undefined
      // 安全修订 sfind-5dbc…：needsBuildApproval 未遂后的重试通道（逗号分隔回显名单）
      const approvedBuilds = typeof flags['approved-builds'] === 'string'
        ? flags['approved-builds'].split(',').map((s) => s.trim()).filter((s) => s !== '')
        : undefined
      let res
      try {
        // ADR-0043 T5：受理点单点（policy 'cli' = 不过执行能力门、只 web 文件事务）
        res = await writeIntake.accept({
          action: 'install',
          cfg,
          id,
          ...(version !== undefined ? { version } : {}),
          ...(flags.force === true ? { forceIncompatible: true } : {}),
          ...(approvedBuilds !== undefined && approvedBuilds.length > 0 ? { approvedBuilds } : {}),
        })
      } catch (e) {
        if (e instanceof InstallGuardError) {
          err('[⛔ post-install guard block] ' + JSON.stringify(e.toWire()))
          err(e.message)
          err(e.restartSafe ? 'DSH Web can be restarted: market panel Restart, dshm_restart tool, or your service manager' : 'Repair first, then restart (do not restart now).')
          return 1
        }
        throw e
      }
      if ('needsBuildApproval' in res) {
        err('[⛔ build scripts pending approval]' + (res.pendingBuilds.length > 0 ? ` ${res.pendingBuilds.join(', ')}` : ' (pnpm left no pending list)'))
        err(res.message)
        err(res.pendingBuilds.length > 0 ? 'After user confirmation, retry echoing the list verbatim with --approved-builds <pkg,pkg>; dsh-m never approves all builds.' : 'dsh-m never approves all builds; resolve it in the official Settings → Plugins and retry.')
        return 1
      }
      const installed = res as InstallResult
      out(`✅ installed ${installed.pkg} (${installed.spec})`)
      outBuildsNote(installed, out)
      out('Restart DSH Web to take effect: market panel Restart, dshm_restart tool, or your service manager')
      return 0
    }

    case 'upgrade': {
      const target = needFlag(flags, 'pkg')
      requireYes(flags, 'upgrade')
      // 安全修订 sfind-5dbc…：needsBuildApproval 未遂后的重试通道（逗号分隔回显名单）
      const approvedBuilds = typeof flags['approved-builds'] === 'string'
        ? flags['approved-builds'].split(',').map((s) => s.trim()).filter((s) => s !== '')
        : undefined
      let res
      try {
        // ADR-0043 T5：受理点单点
        res = await writeIntake.accept({
          action: 'upgrade',
          cfg,
          pkg: target,
          ...(flags.force === true ? { forceIncompatible: true } : {}),
          ...(approvedBuilds !== undefined && approvedBuilds.length > 0 ? { approvedBuilds } : {}),
        })
      } catch (e) {
        if (e instanceof InstallGuardError) {
          err('[⛔ post-install guard block] ' + JSON.stringify(e.toWire()))
          err(e.message)
          err(e.restartSafe ? 'DSH Web can be restarted: market panel Restart, dshm_restart tool, or your service manager' : 'Repair first, then restart (do not restart now).')
          return 1
        }
        throw e
      }
      if ('needsBuildApproval' in res) {
        err('[⛔ build scripts pending approval]' + (res.pendingBuilds.length > 0 ? ` ${res.pendingBuilds.join(', ')}` : ' (pnpm left no pending list)'))
        err(res.message)
        err(res.pendingBuilds.length > 0 ? 'After user confirmation, retry echoing the list verbatim with --approved-builds <pkg,pkg>; dsh-m never approves all builds.' : 'dsh-m never approves all builds; resolve it in the official Settings → Plugins and retry.')
        return 1
      }
      const upgraded = res as UpgradeResult
      const from = upgraded.fromVersion ? `v${upgraded.fromVersion} → ` : ''
      const to = upgraded.version ? `v${upgraded.version}` : upgraded.sha ? upgraded.sha.slice(0, 7) : 'latest'
      out(`✅ upgraded ${upgraded.pkg} (${from}${to})`)
      outBuildsNote(upgraded, out)
      out(upgradeEffectLine(upgraded.activation))
      return 0
    }

    case 'toggle': {
      const target = needFlag(flags, 'pkg')
      const onFlag = flags.on === true
      const offFlag = flags.off === true
      if (onFlag === offFlag) throw new Error('toggle requires exactly one of --on or --off')
      requireYes(flags, 'toggle plugin enabled state')
      // ADR-0043 T5：受理点单点
      const res = (await writeIntake.accept({ action: 'set-enabled', cfg, pkg: target, enabled: onFlag })) as import('./core/toggle.js').ToggleResult
      out(`✅ ${onFlag ? 'enabled' : 'disabled'} ${res.pkg} (profile file updated)`)
      if (res.applied === 'live') out('Took effect immediately in this process; the state persists across restarts.')
      else out('Restart DSH Web to take effect: dshm restart --yes')
      return 0
    }

    case 'uninstall': {
      const target = needFlag(flags, 'pkg')
      requireYes(flags, 'uninstall')
      // ADR-0043 T5：受理点单点
      const res = (await writeIntake.accept({ action: 'uninstall', cfg, pkg: target })) as import('./core/market-mutation.js').UninstallResult
      out(`✅ uninstalled ${res.pkg}${res.liveDisabled ? ' (running UI taken offline first)' : ''}`)
      if (res.leftovers.length) out(`ℹ️  Suspected leftover data (not deleted): ${res.leftovers.join(', ')}`)
      out('Restart DSH Web to take effect: market panel Restart, dshm_restart tool, or your service manager')
      return 0
    }

    case 'restart': {
      requireYes(flags, 'restart DSH Web')
      // ADR-0032 增补（2026-12-25）：CLI 进程不是 DSH 宿主——detached helper 等待的 pid 是 CLI 自己，
      // replacement 由 dshArgv()（CLI 语境 path-fallback：args 空）+ argv.slice(2) 拼接恒为 `dsh restart`：
      // dsh 无 restart 子命令，该词被当 profile 名（实录：Host A 2026-12-24 `profile "restart" does not
      // exist` → exit 1 →「replacement exited early」假失败账，宿主从未被重启）。守卫：拒绝并指引宿主
      // 通道，不再产假成功/假失败台账。
      err('Refusing: dshm restart must be requested from inside the running DSH host -')
      err('use the market panel Restart button, the dshm_restart agent tool, or your service manager (e.g. sudo systemctl restart <dsh-unit>).')
      return 1
    }

    case 'doctor': {
      // 体检（ADR-0010）：纯 FS 只读、不依赖 registry（清单不可用照常工作）。
      // runtimeVersion 仅用 readLauncherPackageVersion 纯 FS 通路（CLI 进程下通常为 null
      // → stale 判定降级 unknown，绝不 spawn）；errors>0 → exit 1。
      // 0.9.31（ADR-0011）：--profile desktop 例外开口（只读，不与「desktop 管理走官方页」冲突）。
      // 0.12.0（ADR-0030）：目标目录统一走 dshProfileDirByName（desktop 名 → 专用目录，其余安全名 → profiles/<名>）。
      const profileName = cliProfileName
      const targetDir = cliProfileDir
      const report = await runDoctor(targetDir, readLauncherPackageVersion())
      if (flags.json === true) {
        out(JSON.stringify(report, null, 2))
        return report.summary.errors > 0 ? 1 : 0
      }
      const s = report.summary
      out(`profile doctor · [${profileName}] · ${report.profileDir}`)
      out(`Layout ${report.layout} · runtime ${report.runtimeVersion ?? 'unresolved (stale check degrades to unknown; never spawns)'} · scanned at ${report.scannedAt}`)
      out(
        `farm ${s.farmChecked} (dangling ${s.farmDangling} · stale-target ${s.farmStale}${report.runtimeVersion === null ? ' (degraded: not judged)' : ''})` +
          ` · residue ${s.residueCount} · account-vs-actual ${s.accountChecked} (mismatched ${s.accountMismatched}) · errors ${s.errors} · warnings ${s.warnings}`,
      )
      const errs = report.findings.filter((f) => f.severity === 'error')
      const warns = report.findings.filter((f) => f.severity === 'warning')
      if (errs.length) {
        out('\n❌ Errors (these break the corresponding links/packages):')
        for (const f of errs) {
          out(`  • ${f.title}`)
          out(`    ${f.detail}`)
          out(`    → ${f.hint}`)
        }
      }
      if (warns.length) {
        out('\n⚠️  Warnings (confirmed abnormal but do not block startup):')
        for (const f of warns) {
          out(`  • ${f.title}`)
          out(`    ${f.detail}`)
          out(`    → ${f.hint}`)
        }
      }
      const stale = report.farm.filter((x) => x.state === 'stale-target').slice(0, 3)
      if (stale.length) {
        out('\nStale pnpm-store targets (informational; at most 3 listed; zero warnings):')
        for (const x of stale) out(`  • ${x.name} → ${x.targetVersion}`)
      }
      if (s.residueCount > 0) {
        const kindCounts = new Map<string, number>()
        for (const x of report.residue) kindCounts.set(x.kind, (kindCounts.get(x.kind) ?? 0) + 1)
        out(
          `\nResidue: ${s.residueCount} item(s) listed without warning (${[...kindCounts].map(([k, n]) => `${k} ${n}`).join(' · ')}; visible, not cleaned; full list via --json):`,
        )
        for (const x of report.residue.slice(0, 3)) out(`  • [${x.kind}] ${x.path}${x.note ? ` (${x.note})` : ''}`)
        if (s.residueCount > 3) out('  …')
      }
      for (const u of s.unknowns) out(`ℹ️  ${u}`)
      if (!existsSync(targetDir)) {
        // 第二子句只对默认/显式 web 目标出现——显式 --profile desktop 时再建议加 desktop 自相矛盾（评审 G5.2）
        out(`ℹ️  Target profile directory does not exist (${targetDir})${profileName === 'web' ? '; on desktop-only machines add --profile desktop' : ''}.`)
      }
      if (report.dualMarket) out(`ℹ️  Dual marketplace coexistence: ${report.dualMarket.join(' + ')} installed side by side (writers unaware of each other; watch for this when troubleshooting).`)
      if (errs.length === 0) out('\nNo error-level findings.')
      return errs.length > 0 ? 1 : 0
    }

    default: {
      err(`Unknown command: ${cmd}\n`)
      out(HELP)
      return 1
    }
  }
}

/** 仅在直接执行（bin/node lib/cli.js）时运行；被测试导入时无副作用。 */
const invokedDirectly = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    // F2（0.9.28-0.9.29 实证）：pnpm 的 node_modules/.bin/dshm 是指向 lib/cli.js 的
    // 符号链接——node 对入口做 realpath，import.meta.url 是真实路径而 argv[1] 仍是
    // 链接路径，直接比较永假 → bin 入口全命令静默 exit 0。比较前同样 realpath。
    const realEntry = realpathSync(entry)
    return import.meta.url === pathToFileURL(realEntry).href
  } catch {
    return false
  }
})()

if (invokedDirectly) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error('Error: ', err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
