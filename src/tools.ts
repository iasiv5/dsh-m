/**
 * dshm_* agent 工具（DESIGN.md §5）：7 个 defineTool + systemPrompt 注入。
 * 渲染文本遵循 skillhub 的 agent 体验约束：卡片已展示、对用户最多一句、不打印命令。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

/**
 * dsh-tools 0.2.2-rc.1 运行时 register 支持 (definition, options)（lib/index.js :433，options.when
 * 步时激活 + 装配期可见性过滤 :533/:551），类型声明滞后为单参（types/index.d.ts:636）——
 * issue #57 / ADR-0035 会话开关经 when 谓词门控，此处按运行时契约窄化类型。
 * 7 个 dshm_* 工具全部经此注册（自验：grep -c '^  registerGated(ctx, defineTool' 恰 7——行首锚定后定义行与注释行天然不匹配；ADR-0039 合并后 dshm_outdated 已删）。
 */
function registerGated(ctx: Context, definition: ReturnType<typeof defineTool>, when: () => boolean): void {
  ;(ctx.tools.register as unknown as (d: ReturnType<typeof defineTool>, o: { when: () => boolean }) => void).call(ctx.tools, definition, { when })
}
import { installTimeoutMs } from './core/env.js'
import { SESSION_PROMPT_SECTION_NAME, SESSION_PROMPT_SECTION_ORDER, resolveSessionPromptText, sessionToolsEnabled } from './core/session-gate.js'
import {
  listInstalledWithMeta,
  listMarket,
  type InstalledResult,
} from './core/market.js'
import {
  installFromRegistry,
  uninstallPlugin,
  upgradePlugin,
  InstallGuardError,
} from './core/market-mutation.js'
import type { CommunityRegistrySummary } from './core/merged-market.js'
import type { RegistryConfig, RegistryEntry, RegistryState } from './core/registry.js'
import { COMMUNITY_CATEGORY_LABELS } from './core/community.js'
import { parseMarketQueryInput, PRIMARY_CATEGORY_LABELS, SEARCH_CORE_DEADLINE_MS, INSTALLED_CORE_DEADLINE_MS } from './core/market-query.js'
import { publishedAtParts } from './core/published-at.js'
import { unsupportedCauseLabel } from './core/upgrade-target.js'
import { appExitFromContext, scheduleRestart, type RestartResult } from './core/restart.js'
import { readLastRestart, foldLastRestartIntoJournal, describeLastRestart, type LastRestartState } from './core/restart-state.js'
import type { OperationChannel } from './core/external-journal.js'
import { togglePlugin as coreTogglePlugin, type ToggleResult } from './core/toggle.js'
import { resolveActiveProfile, assertWriteAllowed, type ActiveProfile } from './core/active-profile.js'
import { desktopInstallFromRegistry, desktopToggle, desktopUninstall, desktopUpgradeFromRegistry } from './core/profile-ops.js'
import { routeWebMutation } from './core/exec-route.js'

/** 分类中文标签（0.7.0 Task 5）：精选 5 类（单一事实源 market-query PRIMARY_CATEGORY_LABELS）+ 社区已知标签（单一事实源 COMMUNITY_CATEGORY_LABELS）；未知 slug 原样。 */
function categoryLabelOf(category: string): string {
  return PRIMARY_CATEGORY_LABELS[category] ?? COMMUNITY_CATEGORY_LABELS[category] ?? category
}

/** 工具 deadline 对齐（M1 Task 7）：search 45s（core 44s）、list/outdated 65s（core 60s + 5s 回包余量）。
 *  core 侧两个 deadline 常量单源于 market-query（0.9.92，与 CLI 共用）；TOOL_TIMEOUT 为本端信封专属。 */
const SEARCH_TOOL_TIMEOUT_MS = 45_000
const INSTALLED_TOOL_TIMEOUT_MS = 65_000

/** 社区 summary 四键投影（Task 7 ②）：agent 工具输出只带这四个字段。 */
export function communityToolSummary(c: CommunityRegistrySummary | null | undefined): {
  acceptedCount: number | null
  route: string | null
  status: string
  version: string | null
} {
  if (!c) return { acceptedCount: null, route: null, status: 'unavailable', version: null }
  const unavailableLike = c.status === 'disabled' || c.status === 'unavailable'
  return {
    acceptedCount: unavailableLike ? null : c.acceptedCount,
    route: unavailableLike ? null : c.route,
    status: c.status,
    version: c.version,
  }
}

/** latestErrorCode → 安全化原因（Task 7 ⑨）：不泄露内部细节，按 code 归类。 */
export function latestErrorCodeReason(code: string | null | undefined): string {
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

/** 可注入 market 依赖（测试用；生产走真实 core）。 */
export interface ToolMarketDeps {
  listMarket?: typeof listMarket
  listInstalledWithMeta?: typeof listInstalledWithMeta
  installFromRegistry?: typeof installFromRegistry
  uninstallPlugin?: typeof uninstallPlugin
  upgradePlugin?: typeof upgradePlugin
  restart?: (port: number | null, channel?: OperationChannel) => RestartResult
  togglePlugin?: typeof coreTogglePlugin
  /** 0.9.0：Desktop adapter 注入（测试可替换；生产 = profile-ops 实现） */
  desktopInstall?: typeof desktopInstallFromRegistry
  desktopToggle?: typeof desktopToggle
  /** 0.9.8：Desktop 卸载/升级委派（dsh-market 同策略；生产 = profile-ops 实现） */
  desktopUninstall?: typeof desktopUninstall
  desktopUpgrade?: typeof desktopUpgradeFromRegistry
  /** 0.9.8：官方服务探测/惰性拉起（host.ts 共用同一解析器；缺省退回外层 ctx 一次性 get） */
  getService?: () => unknown
  ensureService?: (timeoutMs?: number) => Promise<unknown>
  /** ADR-0034（issue #65）：web 执行能力门（测试注入缝；生产 = exec-route 实现） */
  routeWebMutation?: typeof routeWebMutation
}

function cloneJson(value: unknown) {
  return JSON.parse(JSON.stringify(value))
}

function summaryOf(state: RegistryState): { isDefault: boolean; status: string; stale: boolean } {
  return { isDefault: state.isDefault, status: state.status, stale: state.stale }
}

/** 注册表状态一行（内部信息，供 agent 判断市场数据是否新鲜；retro 2026-11-01 第 7 项）。 */
function registryNoteOf(state: RegistryState): string {
  const parts: string[] = [`${state.source ?? 'unknown'}`]
  if (typeof state.count === 'number') parts.push(`${state.count} entries`)
  if (state.fetchedAt) parts.push(`fetched at ${state.fetchedAt}`)
  if (state.stale) parts.push('stale cache')
  if (state.status !== 'ready') parts.push(`status ${state.status}`)
  if (Array.isArray(state.errors) && state.errors.length > 0) parts.push(`${state.errors.length} errors`)
  return parts.join(' · ')
}

/** 上次重启终态尾行（#51/ADR-0032）：状态文件缺失 → 空串（输出零变化）；正文单源 describeLastRestart。 */
function lastRestartTail(last?: LastRestartState): string {
  if (!last) return ''
  return `\n${describeLastRestart(last)}`
}

export function registerTools(
  ctx: Context,
  cfg: RegistryConfig,
  deps: ToolMarketDeps = {},
  profile: ActiveProfile = resolveActiveProfile(ctx),
): void {
  const m = {
    listMarket: deps.listMarket ?? listMarket,
    listInstalledWithMeta: deps.listInstalledWithMeta ?? listInstalledWithMeta,
    installFromRegistry: deps.installFromRegistry ?? installFromRegistry,
    uninstallPlugin: deps.uninstallPlugin ?? uninstallPlugin,
    upgradePlugin: deps.upgradePlugin ?? upgradePlugin,
    desktopInstall: deps.desktopInstall ?? desktopInstallFromRegistry,
    desktopToggle: deps.desktopToggle ?? desktopToggle,
    desktopUninstall: deps.desktopUninstall ?? desktopUninstall,
    desktopUpgrade: deps.desktopUpgrade ?? desktopUpgradeFromRegistry,
  }
  const restart = deps.restart ?? ((port: number | null = null, channel?: OperationChannel) =>
    scheduleRestart(port, { appExit: appExitFromContext(ctx), channel }))
  const toggle = deps.togglePlugin ?? coreTogglePlugin
  // 开关委派服务探测（ADR-0001）：运行时按存在性，不判版本号。
  // 0.9.8：host.ts 共用解析器（双上下文 + 惰性拉起）优先；缺省退回外层 ctx 一次性 get（旧行为）。
  const getService = deps.getService ?? ((): unknown =>
    (ctx as unknown as { get?: (name: string) => unknown }).get?.('pluginManager'))
  const ensureService = deps.ensureService
  const routeGate = deps.routeWebMutation ?? routeWebMutation

  registerGated(ctx, defineTool({
    name: 'dshm_search',
    description:
      'Search the DSH plugin marketplace (dsh-m) and show clickable plugin cards. ALWAYS call this instead of web_search or bash when the user wants to find/recommend/browse DSH plugins (plugins). Call EXACTLY ONCE per user message; extract a real keyword (e.g. 主题/theme, 搜索/search) rather than pasting the whole sentence. Dual catalog: ~23 hand-curated primary entries plus a 6,000+ community catalog — default searches all; pass source="community" or "primary" to zone in. Returns 10 cards by default; use offset (take nextOffset from the result) for more batches. Cards may carry audience="internal" (author-use; do not proactively recommend to general users unless the user names one or asks about internal rollout) and decoupled=true (version-independent, survives DSH upgrades without per-release adaptation). After cards appear, reply with AT MOST one short sentence. Do not print install commands.',
    parameters: {
      query: { type: 'string', description: 'Main keyword, e.g. 主题/theme or 搜索/search. Optional; omit to browse.' },
      category: {
        type: 'string',
        description: `Optional category: curated ${Object.keys(PRIMARY_CATEGORY_LABELS).join('/')} or any community slug ([a-z0-9-]{1,32}, e.g. theme/memory/git).`,
      },
      source: {
        type: 'string',
        description: 'Zone filter: "community" (6,000+ community catalog), "primary" (hand-curated), or "all" (default).',
      },
      limit: { type: 'number', description: 'Cards in this batch. Default 10, clamp 1-80.' },
      offset: { type: 'number', description: 'Pagination offset (0-based). Pass nextOffset from the previous result to fetch the next batch.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderSearch(value as SearchOut) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-search', ...(value as object) }),
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `DSH Market · ${String(args.query || args.category || (args.source && args.source !== 'all' ? args.source : '') || 'Browse')}`,
      kind: 'search',
      content: [],
    }),
    presentResult: (_args, { isError, meta }) => ({
      card: 'generic',
      title: isError ? 'Market search failed' : `DSH Market · ${(meta as SearchOut | undefined)?.items?.length ?? 0} results`,
      content: [],
    }),
    timeoutMs: SEARCH_TOOL_TIMEOUT_MS,
    async execute(args, exec) {
      // 0.9.92 三端查询文法：category/source/limit/offset 经 market-query 单一入口归一
      //（与 host-api/CLI 同源同语义；文法违规 throw 直飞，与此前 throw new Error 同通道）。
      // 分区参数语义 0.7.0 Task 5 不变；primary_only 已删除（D6a 允许破坏性变更）。
      const intake = parseMarketQueryInput(
        { category: args.category, source: args.source, limit: args.limit, offset: args.offset },
        { limitMax: 80, limitDefault: 10 },
      )
      const { category, source, offset, limit } = intake
      // metadata-only：agent 卡片不需要 latest；发布时刻 opt-in 恒开（ADR-0031，B5——维护信号进卡片行）；
      // 与 Host GUI 共用 host namespace；deadline 44s 是本 waiter 的绝对上限（工具 timeout 45s 先到兜底）
      const result = await m.listMarket(cfg, {
        query: String(args.query || ''),
        category,
        source,
        offset,
        limit,
        withLatest: false,
        withPublishedAt: true,
        namespace: 'host',
        deadlineMs: SEARCH_CORE_DEADLINE_MS,
        signal: exec?.signal,
        profileDir: profile.dir,
        profile: profile.name,
      })
      // 安装标注唯一来源：listMarket 的单次 profile 快照。
      // 状态不完整且存在可被误标的条目时 fail-closed——不把未知安装状态呈现成未安装；
      // 空结果（registry 不可用/超时/无匹配）无可误标条目，维持优雅空结果。
      if (!result.installedComplete && result.items.length > 0) {
        throw new Error(`Failed to read installed state of ${profile.name} profile; install annotations unavailable. Retry later.`)
      }
      const shown = result.items.length
      const nextOffset: number | null = offset + shown < result.total ? offset + shown : null
      return cloneJson({
        query: String(args.query || ''),
        category,
        source,
        offset,
        nextOffset,
        total: result.total,
        ...(result.publishedAtComplete !== undefined ? { publishedAtComplete: result.publishedAtComplete } : {}),
        registry: summaryOf(result.registryState),
        registryNote: registryNoteOf(result.registryState),
        community: communityToolSummary(result.community),
        items: result.items.map((e) => ({
          id: e.id,
          name: e.name,
          description: e.description,
          category: e.category,
          categoryLabel: categoryLabelOf(e.category),
          tags: e.tags,
          source: e.source,
          npm: e.npm,
          github: e.github,
          homepage: e.homepage,
          installed: e.installed,
          installedPkg: e.installedPkg,
          installedVersion: e.installedVersion,
          community: e.community === true,
          ...(e.audience === 'internal' ? { audience: 'internal' as const } : {}),
          ...(e.decoupled === true ? { decoupled: true as const } : {}),
          ...(e.publishedAt !== undefined ? { publishedAt: e.publishedAt } : {}),
          downloads: e.downloads ?? null,
          stars: e.stars ?? null,
        })),
      })
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_list',
    description:
      'List installed DSH plugins (current profile) with market membership (market / non-market / unknown) and update status: upgradable (with the target version), up to date (checked and up to date), not checked (NOT checked; this is not the same as up to date), check incomplete (a check was attempted and failed). Use for any question about installed plugins, plugin status, or available updates. Read-only; changes nothing. To upgrade, pass the pkg from this result to dshm_upgrade. Pass refresh:true only when the user asks to re-check (bypasses the TTL cache).',
    parameters: {
      refresh: { type: 'boolean', description: 'Bypass the TTL cache and re-probe all installed plugins (npm / GitHub). If a re-probe fails, old values are kept and honestly marked check incomplete; GitHub sources consume passive budget (25/req, 50/h rolling). Use when the user asks to re-check.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderList(value as ListOut) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-list', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: 'Installed plugins', kind: 'search', content: [] }),
    presentResult: (_args, { isError, meta }) => ({
      card: 'generic',
      title: isError ? 'List failed' : listTitleOf((meta as ListOut | undefined)?.items ?? []),
      content: [],
    }),
    timeoutMs: INSTALLED_TOOL_TIMEOUT_MS,
    async execute(args, exec) {
      const result: InstalledResult = await m.listInstalledWithMeta(cfg, {
        namespace: 'host',
        deadlineMs: INSTALLED_CORE_DEADLINE_MS,
        signal: exec?.signal,
        profileDir: profile.dir,
        profile: profile.name,
        force: args.refresh === true,
      })
      const unavailable = result.registryState.status === 'unavailable'
      const items = result.items.map((it) => {
        const status = listStatusOf(it, unavailable)
        return {
          pkg: it.pkg,
          name: it.name,
          version: it.version,
          source: it.source,
          registryId: it.registryId ?? null,
          market: status.market,
          localUpgradeAllowed: it.localUpgradeAllowed === true,
          upgradePath: it.upgradePath ?? null,
          upgradePathReason: it.upgradePathReason ?? null,
          latestVersion: it.latestVersion ?? null,
          latestTag: it.latestTag ?? null,
          outdated: it.outdated,
          update: status.update,
          uncheckedReason: status.uncheckedReason,
          latestError: it.latestError ?? null,
          latestErrorCode: it.latestErrorCode ?? null,
          probedAt: it.probedAt ?? null,
          userDisabled: (it as { userDisabled?: boolean }).userDisabled === true,
        }
      })
      return cloneJson({
        registry: summaryOf(result.registryState),
        community: communityToolSummary(result.community),
        profileDir: result.profileDir,
        others: result.others,
        items,
      })
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_install',
    description:
      'Install a plugin from the dsh-m registry into the current web profile after the user names one (install dsh-skins / install web-search). Pass the id from dshm_search results. npm sources pin the latest exact version; github sources pin the commit SHA. A peer compat precheck runs before install (@deepseek-ai/dsh(-*) only; github sources skip it): on incompatibility a structured result is returned — explain the risk to the user, then retry with force: true after user confirmation (force equals forceIncompatible). Do not print CLI commands. After success, tell the user it needs a restart of dsh web, and offer dshm_restart. A needsBuildApproval result is an abort, not success: after the user confirms, retry dshm_install with approvedBuilds echoing the returned pendingBuilds verbatim; never claim the install succeeded.',
    parameters: {
      id: { type: 'string', required: true, description: 'Registry id from dshm_search, e.g. dsh-skins' },
      version: { type: 'string', description: 'Optional exact semver (npm source). Default latest.' },
      force: { type: 'boolean', description: 'Set true to retry after the user confirmed the compat risk (skips the peer precheck block).' },
      approvedBuilds: { type: 'array', items: { type: 'string' }, description: 'Echo the pendingBuilds returned by the last needsBuildApproval verbatim; consumed on both web and desktop paths; retry only after user confirmation.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderInstall(value as InstallOut) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-install', ...(value as object) }),
    },
    presentCall: (args) => ({ card: 'generic', title: `Install · ${String(args.id || '')}`, kind: 'search', content: [] }),
    presentResult: (_args, { isError, meta }) => {
      const out = meta as InstallOut | undefined
      if (out?.guard === true) return { card: 'generic', title: `Guard block · ${out.compensation?.status ?? ''}`, content: [] }
      // issue #41：desktop 构建审批未遂——卡片不得宣称「已安装」；ok:false 兜底同禁成功标题
      if (out?.needsBuildApproval === true) return { card: 'generic', title: `Incomplete · build approval required · ${out?.pkg || ''}`, content: [] }
      if (isError || out?.ok === false) return { card: 'generic', title: 'Install failed', content: [] }
      return { card: 'generic', title: `Installed · ${out?.pkg || ''}`, content: [] }
    },
    timeoutMs: installTimeoutMs() + 60_000,
    async execute(args) {
      const id = String(args.id || '').trim()
      if (!id) throw new Error('Missing registry id')
      const version = typeof args.version === 'string' && args.version.trim() ? args.version.trim() : undefined
      const force = args.force === true
      // 0.9.0：desktop → 官方 pluginManager 委派（新包）；未知 profile → 结构化拒绝
      const desktopInstallArm = async () => {
        assertWriteAllowed(profile, 'install')
        // 0.9.8：补传服务解析 deps（此前漏传 → desktop 安装恒 no-manager，实机 2026-10-01）
        // issue #41：approvedBuilds 条件展开（空数组视为缺省，与 core :515 同构）——不传时 opts 形态零漂移
        return cloneJson(await m.desktopInstall(id, cfg, { version, forceIncompatible: force, namespace: 'host', profile: profile.name, profileDir: profile.dir, channel: 'host-tool', ...(Array.isArray(args.approvedBuilds) && args.approvedBuilds.length > 0 ? { approvedBuilds: args.approvedBuilds.map(String) } : {}) }, { getService: getService as never, ensureService: ensureService as never }))
      }
      if (profile.kind !== 'web') return desktopInstallArm()
      // ADR-0034（issue #65）：web 执行能力门——spawn 残局委派 desktop ops / 结构化拒绝（进事务前）
      const route = await routeGate({ getService: getService as never, ensureService: ensureService as never, op: 'install' })
      if (route.route === 'refuse') throw route.error
      if (route.route === 'delegate') return desktopInstallArm()
      try {
        // ADR-0030：web 分支补 profileDir/profileName（此前缺省落 webProfileDir()——issue #39 写路径错配）
        // 安全修订 sfind-5dbc…：web 路径同样消费 approvedBuilds 回显（needsBuildApproval 未遂后的重试通道）
        // web 梯 profile 漏传修复：opts.profile 与 desktop 臂同键（resolveRegistryEntry 读侧缓存按 profile 分段）
        return cloneJson(await m.installFromRegistry(id, cfg, { version, forceIncompatible: force, namespace: 'host', profile: profile.name, channel: 'host-tool', ...(Array.isArray(args.approvedBuilds) && args.approvedBuilds.length > 0 ? { approvedBuilds: args.approvedBuilds.map(String) } : {}) }, { profileDir: profile.dir, profileName: profile.name }))
      } catch (err) {
        if (err instanceof InstallGuardError) {
          // 结构化 error result（M2 Task 3 ㉑-㉜）：不渲染「已安装」，无 force 通道；restartSafe 随结果携带
          return { ok: false, guard: true, message: err.message, ...err.toWire() }
        }
        throw err
      }
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_toggle',
    description:
      'Toggle a DSH plugin on/off (toggle enabled state). Pass pkg from dshm_list and enabled (true=enable / false=disable). Reversible action: confirm with the user by default; if the user already expressed it explicitly in the same message (e.g. "turn skins off"), you may run it directly. When applied=live tell the user it took effect immediately; when restart-required tell the user a restart is needed and offer dshm_restart. Protected plugins (dsh-m itself and official host lifelines) are refused.',
    parameters: {
      pkg: { type: 'string', required: true, description: 'Package name from dshm_list, e.g. dsh-better-sidebar' },
      enabled: { type: 'boolean', required: true, description: 'true = enable, false = disable' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderToggle(value as unknown as ToggleResult) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-toggle', ...(value as object) }),
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `${args.enabled === true ? 'Enable' : 'Disable'} · ${String(args.pkg || '')}`,
      content: [],
    }),
    presentResult: (_args, { isError, meta }) => ({
      card: 'generic',
      title: isError ? 'Toggle failed' : `${(meta as ToggleResult | undefined)?.enabled === true ? 'Enabled' : 'Disabled'} · ${(meta as ToggleResult | undefined)?.pkg || ''}`,
      content: [],
    }),
    timeoutMs: 30_000,
    async execute(args) {
      const target = String(args.pkg || '').trim()
      if (!target) throw new Error('Missing pkg')
      if (typeof args.enabled !== 'boolean') throw new Error('Missing enabled (boolean)')
      // 0.9.0：desktop → 官方管理器委派（服务缺席结构化拒绝）；web → 既有委派/降级
      if (profile.kind !== 'web') {
        assertWriteAllowed(profile, 'set-enabled')
        return cloneJson(await m.desktopToggle(target, args.enabled, { getService: getService as never, ensureService: ensureService as never, profileDir: profile.dir, profileName: profile.name, channel: 'host-tool' }))
      }
      return cloneJson(await toggle(target, args.enabled, { getService: getService as never, channel: 'host-tool', profileDir: profile.dir, profileName: profile.name }))
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_uninstall',
    description:
      'Uninstall a DSH plugin from the current DSH profile by package name (pkg from dshm_list). Confirm with the user BEFORE calling. Does not delete plugin data; reports leftover paths instead.',
    parameters: {
      pkg: { type: 'string', required: true, description: 'Package name from dshm_list, e.g. dsh-web-search' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderUninstall(value as UninstallOut) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-uninstall', ...(value as object) }),
    },
    presentCall: (args) => ({ card: 'generic', title: `Uninstall · ${String(args.pkg || '')}`, content: [] }),
    presentResult: (_args, { isError, meta }) => ({
      card: 'generic',
      title: isError ? 'Uninstall failed' : `Uninstalled · ${(meta as UninstallOut | undefined)?.pkg || ''}`,
      content: [],
    }),
    timeoutMs: installTimeoutMs(),
    async execute(args) {
      const target = String(args.pkg || '').trim()
      if (!target) throw new Error('Missing pkg')
      assertWriteAllowed(profile, 'uninstall')
      const desktopUninstallArm = async () => {
        // 0.9.8：desktop → 官方管理器 removeBundle（dsh-market 同策略；此前该工具在 desktop 走 web 事务必然错位）
        return cloneJson(await m.desktopUninstall(target, { getService: getService as never, ensureService: ensureService as never, profileDir: profile.dir, channel: 'host-tool' }))
      }
      if (profile.kind !== 'web') return desktopUninstallArm()
      // ADR-0034（issue #65）：web 执行能力门
      const route = await routeGate({ getService: getService as never, ensureService: ensureService as never, op: 'uninstall' })
      if (route.route === 'refuse') throw route.error
      if (route.route === 'delegate') return desktopUninstallArm()
      return cloneJson(await m.uninstallPlugin(target, cfg, { namespace: 'host', channel: 'host-tool' }, { profileDir: profile.dir, profileName: profile.name }))
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_upgrade',
    description:
      'Upgrade an installed DSH plugin to the latest version (npm fetches the latest exact version / github re-pins HEAD). pkg comes from dshm_list. Call only after the user confirms which plugin to upgrade. After success follow the result\'s activation field: \'client-only\' → tell the user a page refresh suffices and do NOT offer dshm_restart; \'unknown\' or \'restart-required\' (or the field being absent) → tell the user it needs a restart and offer dshm_restart. A needsBuildApproval result is an abort, not success: after the user confirms, retry dshm_upgrade with approvedBuilds echoing the returned pendingBuilds verbatim; never claim the upgrade succeeded.',
    parameters: {
      pkg: { type: 'string', required: true, description: 'Package name from dshm_list' },
      force: { type: 'boolean', description: 'Set true when the peer compat precheck failed and the user confirmed the risk (equals forceIncompatible; skips the @deepseek-ai/dsh(-*) peer block); guard blocks have no force channel and ignore this parameter.' },
      approvedBuilds: { type: 'array', items: { type: 'string' }, description: 'Echo the pendingBuilds returned by the last needsBuildApproval verbatim; consumed on both web and desktop paths; retry only after user confirmation.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderUpgrade(value as InstallOut & { fromVersion?: string }) }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-upgrade', ...(value as object) }),
    },
    presentCall: (args) => ({ card: 'generic', title: `Upgrade · ${String(args.pkg || '')}`, content: [] }),
    presentResult: (_args, { isError, meta }) => {
      const out = meta as InstallOut | undefined
      if (out?.guard === true) return { card: 'generic', title: `Guard block · ${out.compensation?.status ?? ''}`, content: [] }
      // issue #41：desktop 构建审批未遂——卡片不得宣称「已升级」；ok:false 兜底同禁成功标题
      if (out?.needsBuildApproval === true) return { card: 'generic', title: `Incomplete · build approval required · ${out?.pkg || ''}`, content: [] }
      if (isError || out?.ok === false) return { card: 'generic', title: 'Upgrade failed', content: [] }
      return { card: 'generic', title: `Upgraded · ${out?.pkg || ''}`, content: [] }
    },
    timeoutMs: installTimeoutMs() + 60_000,
    async execute(args) {
      const target = String(args.pkg || '').trim()
      if (!target) throw new Error('Missing pkg')
      const force = args.force === true
      assertWriteAllowed(profile, 'upgrade')
      const desktopUpgradeArm = async () => {
        // 0.9.8：desktop → 官方管理器覆盖安装（dsh-market 同策略；此前该工具在 desktop 走 web 事务必然错位）
        // issue #41：approvedBuilds 条件展开（空数组视为缺省，与 core :515 同构）——不传时 opts 形态零漂移
        return cloneJson(await m.desktopUpgrade(target, cfg, { forceIncompatible: force, namespace: 'host', profile: profile.name, profileDir: profile.dir, channel: 'host-tool', ...(Array.isArray(args.approvedBuilds) && args.approvedBuilds.length > 0 ? { approvedBuilds: args.approvedBuilds.map(String) } : {}) }, { getService: getService as never, ensureService: ensureService as never }))
      }
      if (profile.kind !== 'web') return desktopUpgradeArm()
      // ADR-0034（issue #65）：web 执行能力门
      const route = await routeGate({ getService: getService as never, ensureService: ensureService as never, op: 'upgrade' })
      if (route.route === 'refuse') throw route.error
      if (route.route === 'delegate') return desktopUpgradeArm()
      try {
        // 安全修订 sfind-5dbc…：web 路径同样消费 approvedBuilds 回显（needsBuildApproval 未遂后的重试通道）
        // web 梯 profile 漏传修复：opts.profile 与 desktop 臂同键（resolveUpgradeTarget 梯读侧缓存按 profile 分段）
        return cloneJson(await m.upgradePlugin(target, cfg, { forceIncompatible: force, namespace: 'host', profile: profile.name, channel: 'host-tool', ...(Array.isArray(args.approvedBuilds) && args.approvedBuilds.length > 0 ? { approvedBuilds: args.approvedBuilds.map(String) } : {}) }, { profileDir: profile.dir, profileName: profile.name }))
      } catch (err) {
        if (err instanceof InstallGuardError) {
          return { ok: false, guard: true, message: err.message, ...err.toWire() }
        }
        throw err
      }
    },
  }), () => sessionToolsEnabled(cfg))

  registerGated(ctx, defineTool({
    name: 'dshm_restart',
    description:
      'Restart DSH web so newly installed/uninstalled/upgraded plugins take effect. ONLY call after the user agrees (after the user consents to the restart). DSH Web reconnects in the background after the service comes back.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{
        type: 'text',
        text: `Restart of DSH web requested (via ${(value as { via?: string }).via}). DSH Web reconnects in the background after the service comes back. Reply to the user with at most one short sentence.${lastRestartTail((value as { lastRestart?: LastRestartState | undefined }).lastRestart)}`,
      }],
      presentationMeta: (_args, value) => ({ kind: 'dshm-restart', ...(value as object) }),
    },
    presentCall: () => ({ card: 'generic', title: 'Restart DSH Web', content: [] }),
    presentResult: (_args, { isError }) => ({
      card: 'generic',
      title: isError ? 'Restart failed' : 'Restart requested',
      content: [],
    }),
    timeoutMs: 15_000,
    async execute() {
      assertWriteAllowed(profile, 'restart')
      const res = cloneJson(restart(null, 'host-tool'))
      // #51/ADR-0032（F1 修复）：惰性折叠外部通道 journal 先于读取——读取态携带 foldedAt（幂等证据）；
      // fold fail-open（B6 不反噬）；无此折叠，外部通道重启的终态只有面板横幅流程才落账。
      await foldLastRestartIntoJournal().catch(() => {})
      const last = await readLastRestart().catch(() => null)
      return { ...res, ...(last ? { lastRestart: last } : {}) }
    },
  }), () => sessionToolsEnabled(cfg))

  ctx.inject(['systemPrompt'], (c) => {
    const prompt = (c as unknown as {
      systemPrompt: {
        section: (section: { name: string; order: number; text: string | (() => string) }) => void
      }
    }).systemPrompt
    prompt.section({
      name: SESSION_PROMPT_SECTION_NAME,
      order: SESSION_PROMPT_SECTION_ORDER,
      // issue #57 / ADR-0035：text 改函数——每次装配求值（dsh-system-prompt :389），关闭态返回空段被
      // renderPrompt 过滤（:119）；级联真值表单一事实源在 session-gate，文本 R1 主人已定稿。
      text: () => resolveSessionPromptText(cfg),
    })
  })
}

// ---------- 渲染文本 ----------
interface SearchOut {
  items?: Array<RegistryEntry & {
    installed?: boolean
    installedVersion?: string
    categoryLabel?: string
    community?: boolean
    publishedAt?: string
    downloads?: number | null
    stars?: number | null
  }>
  total?: number
  offset?: number
  nextOffset?: number | null
  registryNote?: string
  publishedAtComplete?: boolean
}
interface ListOut {
  registry?: { status?: string; isDefault?: boolean; stale?: boolean }
  items?: Array<{
    pkg: string
    name: string
    version: string
    source: string
    registryId?: string | null
    market?: 'market' | 'non-market' | 'unknown'
    localUpgradeAllowed?: boolean
    upgradePath?: 'catalog' | 'synthesized' | 'unsupported' | null
    upgradePathReason?: 'local-spec' | 'github-spec-unparseable' | 'source-unresolvable' | null
    latestVersion?: string | null
    latestTag?: string | null
    outdated?: boolean
    update?: 'upgradable' | 'latest' | 'unchecked' | 'incomplete'
    uncheckedReason?: 'registry-unavailable' | 'local-install' | 'not-probed' | null
    latestError?: string | null
    latestErrorCode?: string | null
    probedAt?: number | null
    userDisabled?: boolean
  }>
  community?: { acceptedCount: number | null; route: string | null; status: string; version: string | null }
}
interface InstallOut {
  guard?: boolean
  /** issue #41：desktop 构建审批未遂（core profile-ops DesktopInstallResult 分支）——needsBuildApproval 专臂 + ok:false 兜底臂共用 */
  ok?: boolean
  needsBuildApproval?: boolean
  pendingBuilds?: string[]
  kind?: string
  message?: string
  compensation?: { status: string; note: string }
  restartSafe?: boolean
  repairBasis?: string
  pkg?: string
  spec?: string
  version?: string
  sha?: string
  tag?: string
  buildApprovals?: string[]
  fallbackAllBuilds?: boolean
  compat?: { pkg?: string; version?: string; runtimeVersion?: string | null; peers?: Record<string, string> } | null
  compatSkipped?: 'github-source'
  bundleWarning?: 'no-patch-layer'
  fromVersion?: string
  /** 生效判定（0.9.22）：仅 npm 源升级产出；renderUpgrade 按此分流重启提示 */
  activation?: 'client-only' | 'restart-required' | 'unknown'
  healActions?: Array<{ code: string; note: string }>
}

/** 开关结果渲染（Task 15）。 */
function renderToggle(out: ToggleResult): string {
  const word = out.enabled ? 'enabled' : 'disabled'
  if (out.applied === 'live') {
    return `✅ ${out.pkg} ${word} (took effect immediately). ${out.warnings.join('; ')}`
  }
  return `✅ ${out.pkg} ${word} (restart required to take effect — ask whether to dshm_restart). ${out.warnings.join('; ')}`
}

/** 构建放行文案（ADR-0002）：列包名；兜底全量放行如实标注。 */
function buildsNote(out: InstallOut): string {
  if (out.fallbackAllBuilds) return 'Note: this plugin ran build scripts (approval list unreadable; fallback-approved all builds).'
  const names = out.buildApprovals ?? []
  if (names.length === 0) return ''
  return `Note: this plugin ran build scripts; precisely approved: ${names.join(', ')}.`
}
interface UninstallOut {
  pkg?: string
  liveDisabled?: boolean
  leftovers?: string[]
}

function renderSearch(out: SearchOut): string {
  if (!out.items?.length) return 'No matching plugins in the registry. Tell the user in one sentence: nothing found, try a different keyword. Do not write a long reply.'
  const offset = out.offset ?? 0
  const lines = out.items.map((it, i) => {
    const inst = it.installed ? ` (installed v${it.installedVersion || '?'})` : ''
    const zone = it.community === true ? '[community]' : ''
    const own = it.audience === 'internal' ? '[author-use]' : ''
    const pub = it.publishedAt ? publishedAtParts(it.publishedAt) : null
    const pubSeg = pub ? ` · published ${pub.date} (${pub.days === 0 ? 'today' : `${pub.days} days ago`})` : ''
    return `${i + 1}. ${it.name} · ${it.id}${zone}${own}${inst} · ${it.categoryLabel || it.category}${pubSeg}`
  })
  // 翻页尾行（0.7.0 Task 5）：nextOffset 为空 = 已到末尾
  const pager =
    typeof out.nextOffset === 'number'
      ? `${out.total ?? out.items.length} results total · showing ${offset + 1}–${offset + out.items.length} · pass offset=${out.nextOffset} for the next page`
      : `${out.total ?? out.items.length} results total · end of list`
  return [
    `Plugin cards shown: ${out.items.length}${out.total && out.total > out.items.length ? `/${out.total}` : ''} (internal numbering; do not repeat to the user):`,
    lines.join('\n'),
    pager,
    out.registryNote ? `Registry (internal): ${out.registryNote}` : null,
    'Reply to the user with at most one short sentence. No lists, no long text. Call dshm_install (id) only when the user names a plugin to install.',
  ].filter((x): x is string => x !== null).join('\n')
}

/** ADR-0039：市场归属与更新状态的派生（先命中先返回）。注册表不可用 → 市场未知、更新未检查。 */
type ListItemIn = {
  source?: string
  registryId?: string | null
  outdated?: boolean
  latestVersion?: string | null
  latestTag?: string | null
  latestSha?: string | null
  latestErrorCode?: string | null
  upgradePath?: string | null
  upgradePathReason?: string | null
  localUpgradeAllowed?: boolean
}
type ListStatus = {
  market: 'market' | 'non-market' | 'unknown'
  update: 'upgradable' | 'latest' | 'unchecked' | 'incomplete'
  uncheckedReason: 'registry-unavailable' | 'local-install' | 'not-probed' | null
}

function listStatusOf(it: ListItemIn, unavailable: boolean): ListStatus {
  if (unavailable) return { market: 'unknown', update: 'unchecked', uncheckedReason: 'registry-unavailable' }
  const market = it.registryId ? 'market' : 'non-market'
  if (it.latestErrorCode) return { market, update: 'incomplete', uncheckedReason: null }
  if (it.outdated === true) return { market, update: 'upgradable', uncheckedReason: null }
  if (it.latestVersion !== undefined || it.latestTag !== undefined || it.latestSha !== undefined) {
    return { market, update: 'latest', uncheckedReason: null }
  }
  if (it.upgradePath === 'unsupported' && it.upgradePathReason === 'local-spec' && it.localUpgradeAllowed !== true) {
    return { market, update: 'unchecked', uncheckedReason: 'local-install' }
  }
  return { market, update: 'unchecked', uncheckedReason: 'not-probed' }
}

function listTitleOf(items: Array<{ update?: string }>): string {
  const n = (u: string) => items.filter((it) => it.update === u).length
  const extras = [
    n('upgradable') ? `upgradable ${n('upgradable')}` : null,
    n('unchecked') ? `not checked ${n('unchecked')}` : null,
    n('incomplete') ? `incomplete ${n('incomplete')}` : null,
  ].filter((x): x is string => x !== null)
  return [`Installed · ${items.length}`, ...extras].join(' · ')
}

function targetOf(it: { latestTag?: string | null; latestVersion?: string | null }): string {
  if (it.latestTag) return it.latestTag
  if (it.latestVersion) return `v${it.latestVersion}`
  return 'latest'
}

function uncheckedTextOf(it: { source?: string; uncheckedReason?: string | null }): string {
  if (it.uncheckedReason === 'registry-unavailable') return 'registry unavailable'
  if (it.uncheckedReason === 'local-install') return 'local install; no online check'
  if (it.uncheckedReason === 'not-probed') return it.source === 'github' ? 'not probed (non-registry GitHub install)' : 'not probed'
  return 'not checked'
}

/** D13：items 中最旧检查时刻（ms epoch），无任何已检查项为 null。 */
function listCheckedAtOf(items: Array<{ probedAt?: number | null }>): number | null {
  let oldest: number | null = null
  for (const it of items) {
    if (typeof it.probedAt === 'number' && (oldest === null || it.probedAt < oldest)) oldest = it.probedAt
  }
  return oldest
}

/** D13：检查时刻的本地 HH:MM。 */
function formatProbeHHMM(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 文字契约（ADR-0039 / spec §4）：计数头 → 更新摘要（或收录清单不可用声明）→ 可升级 → 未检查 → 检查未完成 → 清单 → 指引。 */
function renderList(out: ListOut): string {
  const items = out.items ?? []
  if (!items.length) return 'No dsh plugins installed in the web profile yet. One short sentence to the user is enough.'
  const unavailable = out.registry?.status === 'unavailable'
  const of = (u: string) => items.filter((it) => it.update === u)
  const upgradable = of('upgradable')
  const latest = of('latest')
  const unchecked = of('unchecked')
  const incomplete = of('incomplete')
  const byMarket = (m: string) => items.filter((it) => it.market === m).length
  const oldest = listCheckedAtOf(items)
  const stampSeg = oldest !== null ? ` · check results as of ${formatProbeHHMM(oldest)}` : ''
  const parenSeg = oldest !== null ? ` (as of ${formatProbeHHMM(oldest)})` : ''
  const head: string[] = [
    `Installed ${items.length} plugins · market ${byMarket('market')} · non-market ${byMarket('non-market')} · unknown ${byMarket('unknown')}`,
  ]
  if (unavailable) {
    head.push('Registry unavailable: market membership unknown, updates not checked; cannot tell whether updates exist.')
  } else if (!upgradable.length && !unchecked.length && !incomplete.length) {
    head.push(`All ${items.length} plugins checked${parenSeg}; all are up to date.`)
  } else {
    head.push(`Updates: upgradable ${upgradable.length} · up to date ${latest.length} · not checked ${unchecked.length} · check incomplete ${incomplete.length}${stampSeg}`)
  }
  const sections: string[] = []
  if (upgradable.length) {
    sections.push(`Upgradable (${upgradable.length}):`)
    for (const it of upgradable) {
      const disabled = it.userDisabled ? ' · user-disabled' : ''
      const cause = it.upgradePath === 'unsupported' ? ` · ${unsupportedCauseLabel(it.upgradePathReason)} — excluded from auto upgrade` : ''
      sections.push(`· ${it.name} (${it.pkg}) v${it.version || '?'} → ${targetOf(it)}${disabled}${cause}`)
    }
  }
  if (!unavailable && unchecked.length) {
    sections.push(`Not checked (${unchecked.length}) — not the same as up to date:`)
    for (const it of unchecked) sections.push(`· ${it.name} (${it.pkg}) — ${uncheckedTextOf(it)}`)
  }
  if (incomplete.length) {
    sections.push(`Check incomplete (${incomplete.length}):`)
    for (const it of incomplete) sections.push(`· ${it.name} (${it.pkg}) — ${latestErrorCodeReason(it.latestErrorCode)}`)
  }
  const rows = items.map((it, i) => {
    const marketLabel = it.market === 'market' ? 'market' : it.market === 'non-market' ? 'non-market' : 'unknown'
    const updateLabel = it.update === 'upgradable' ? `upgradable → ${targetOf(it)}`
      : it.update === 'latest' ? 'up to date'
      : it.update === 'incomplete' ? 'check incomplete'
      : 'not checked'
    const tail = [it.userDisabled ? 'user-disabled' : null, it.upgradePath === 'unsupported' ? unsupportedCauseLabel(it.upgradePathReason) : null]
      .filter((x): x is string => Boolean(x))
    return `${i + 1}. ${it.name} (${it.pkg}) v${it.version || '?'} · ${it.source} · ${marketLabel} · ${updateLabel}${tail.map((t) => ` · ${t}`).join('')}`
  })
  const guidance = 'For the user: summarize status questions in at most 3 lines (upgradable names and versions; counts and reasons for not-checked and check-incomplete; the rest are up to date); do not repeat the list item by item. Before upgrade or uninstall, confirm with the user first, then call dshm_upgrade / dshm_uninstall (pkg).'
  return [...head, ...sections, 'List (internal numbering; do not repeat to the user):', ...rows, guidance].join('\n')
}

function renderInstall(out: InstallOut): string {
  const guardBlock = out.guard !== true ? null : [
    `⛔ Install blocked by the post-install guard: ${out.message ?? ''}`,
    `Final state: ${out.compensation?.status ?? '—'} (${out.compensation?.note ?? ''})`,
    out.repairBasis ? `Repair basis: ${out.repairBasis}` : null,
    out.restartSafe === true ? 'DSH Web can be restarted.' : 'Repair first, then restart (do not one-click restart now).',
    'Tell the user honestly about the guard block and the final state; never say it "installed successfully" or "restored the previous version".',
  ].filter(Boolean).join('\n')
  if (out.guard === true) return guardBlock as unknown as string
  // issue #41：desktop 构建审批未遂（结构化 ok:false + needsBuildApproval）——0.11.15 假成功修复，
  // 对齐 0.8.5 guard 分流纪律：未遂永不渲染「✅ 已安装」，且不带重启尾巴。
  if (out.needsBuildApproval === true) {
    const pending = (out.pendingBuilds ?? []).map((b) => `  - ${b}`).join('\n')
    return [
      '⛔ Install incomplete: build script approval required',
      pending ? `Pending approval:\n${pending}` : null,
      `Reason: ${out.message ?? ''}`,
      'How to proceed (in order):',
      '  1. After user confirmation, retry this tool with the list above echoed verbatim as approvedBuilds',
      '  2. The user retries in the official Settings → Plugins (the manager writes allowBuilds)',
      'No new version was installed. Never tell the user it was installed; do not offer dshm_restart.',
    ].filter(Boolean).join('\n')
  }
  if (out.ok === false) {
    return `⛔ Operation incomplete: ${out.message ?? ''}\nNothing changed. Never claim success to the user.`
  }
  const extra = buildsNote(out)
  const compatNote = out.compat
    ? 'Note: this version is peer-incompatible with the current DSH runtime and was force-installed after user confirmation.'
    : out.compatSkipped === 'github-source'
      ? 'Note: github sources skip the compat precheck.'
      : ''
  const bundleNote = out.bundleWarning === 'no-patch-layer'
    ? 'Note: this package has no patch layer (cordis.patch.yml missing and not in bundles); installed as pure dependencies it will not take effect. If unexpected, uninstall it (dshm_uninstall) or report to the registry repo.'
    : ''
  const heals = out.healActions?.length
    ? `Install included ${out.healActions.length} self-heal steps (${out.healActions.map((h) => h.code).join(', ')}).`
    : ''
  return `✅ ${out.pkg} installed (${out.spec}). ${extra}${compatNote}${bundleNote}${heals}A restart of DSH Web is required to take effect — tell the user and ask whether to dshm_restart. Do not print install commands.`
}

function renderUninstall(out: UninstallOut): string {
  const parts = [`✅ ${out.pkg} uninstalled.`]
  if (out.liveDisabled) parts.push('The running UI was taken offline first.')
  if (out.leftovers?.length) parts.push(`Suspected leftover data (not deleted, for awareness only): ${out.leftovers.join(', ')}`)
  parts.push('A restart is required to take effect — ask whether to dshm_restart.')
  return parts.join(' ')
}

export function renderUpgrade(out: InstallOut & { fromVersion?: string }): string {
  // 0.8.5 修复：升级工具会命中装后守卫拦截（复用 installEntry，link/file prior 不可回退等），
  // execute 返回 guard 形态结果——旧 render 没有该分支，把拦截渲染成「✅ undefined 已升级」假成功。
  if (out.guard === true) {
    return [
      `⛔ Upgrade blocked by the post-install guard: ${out.message ?? ''}`,
      `Final state: ${out.compensation?.status ?? '—'} (${out.compensation?.note ?? ''})`,
      out.repairBasis ? `Repair basis: ${out.repairBasis}` : null,
      out.restartSafe === true ? 'DSH Web can be restarted.' : 'Repair first, then restart (do not one-click restart now).',
      'Tell the user honestly about the guard block and the final state; never say it "upgraded successfully" or "restored the previous version".',
    ].filter(Boolean).join('\n')
  }
  // issue #41：desktop 构建审批未遂——未遂永不渲染「✅ 已升级」（同 0.8.5 guard 分流纪律）；
  // pendingBuilds 自带 pkg@version，目标版本由 spec 呈现（B4：渲染侧解决，core 不补 version）。
  if (out.needsBuildApproval === true) {
    const pending = (out.pendingBuilds ?? []).map((b) => `  - ${b}`).join('\n')
    return [
      '⛔ Upgrade incomplete: build script approval required',
      pending ? `Pending approval:\n${pending}` : null,
      `Reason: ${out.message ?? ''}`,
      'How to proceed (in order):',
      '  1. After user confirmation, retry this tool with the list above echoed verbatim as approvedBuilds',
      '  2. The user retries in the official Settings → Plugins (the manager writes allowBuilds)',
      out.spec ? `Target version: ${out.spec} (not installed)` : null,
      'Current version unchanged. Never tell the user it was upgraded; do not offer dshm_restart.',
    ].filter(Boolean).join('\n')
  }
  // 渲染层总不变量（grill Q2/Q11）：任何 ok:false 永不落入成功文案——当前为防御纵深（普查空集）
  if (out.ok === false) {
    return `⛔ Operation incomplete: ${out.message ?? ''}\nNothing changed. Never claim success to the user.`
  }
  const from = out.fromVersion ? `v${out.fromVersion} → ` : ''
  const to = out.version ? `v${out.version}` : out.sha ? out.sha.slice(0, 7) : 'latest'
  const extra = buildsNote(out)
  // 0.9.22 生效判定三态分流：client-only 明确不问重启；unknown 保守建议重启；其余现状
  const tail = out.activation === 'client-only'
    ? 'Client-only update: a page refresh applies it, no restart needed — do not offer dshm_restart.'
    : out.activation === 'unknown'
      ? 'Activation check incomplete (network or parse failure): a restart is recommended to ensure it takes effect — ask whether to dshm_restart.'
      : 'A restart is required to take effect — ask whether to dshm_restart.'
  return `✅ ${out.pkg} upgraded (${from}${to}). ${extra}${tail}`
}
