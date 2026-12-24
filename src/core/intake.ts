/**
 * 变更受理（ADR-0043）：profile 变更的单点受理——profile 绑定、选梯分臂、执行能力门
 * 与变更会话收拢的单一 module（ADR-0043 决策 1/2/3/5）。
 *
 * 分层（ADR-0043 决策 9，端口与适配器稿骨架）：
 * - PluginManagerPort / RegistryNetPort：生产（createNullManagerPort / createLiveNetPort）
 *   与测试（tests/helpers/intake-fakes.mjs）两适配器；
 * - LadderPort 两个生产适配器：createWebLadder（web 文件事务梯）与 createDesktopLadder
 *   （官方管理器委派梯）。装配式是 ADR-0043 陷阱表 #11（resolveManager get→ensure 次序）
 *   与 #14（self-upgrade needsRestart 按 via==='desktop-manager' 分键）的唯一产地；
 * - MutationIntake（createIntake 产出）：accept 固定次序 assertWriteAllowed → 执行能力门
 *   → withMutationSession → ladder；能力表检查、执行能力门、选梯、desktop 依赖拼装、
 *   变更会话只在本 module（ADR-0043 决策 1）。
 *
 * 行为零变化（ADR-0043 决策 6）：错误信封、错误码、指引文案、工具返回结构、CLI 输出、
 * 外部操作记账记录逐字节不变——本文件是现行 core 入口的装配层，channel/scope 经请求
 * 对象透传给入口既有形参，不新建任何用户可见面。
 */

import { assertWriteAllowed, type ActiveProfile, type ProfileAction } from './active-profile.js'
import type { RegistryConfig, RegistryCacheNamespace } from './registry.js'
import type { OperationChannel, AppendExternalOperation } from './external-journal.js'
import type { TransactionDeps } from './profile-transaction.js'
import { routeWebMutation, type WebMutationOp } from './exec-route.js'
import type { writeUpgradeIntent, resolveUpgradeIntent } from './upgrade-intent.js'
import {
  githubLatestTag as defaultGithubLatestTag,
  npmLatest as defaultNpmLatest,
  npmTarballUrl as defaultNpmTarballUrl,
  npmVersion,
} from './versions.js'
import { precheckNpmCompat, type CompatIssue } from './compat-check.js'
import type { ReleaseAgePrecheckDeps } from './release-age.js'
import { listInstalledPlugins as defaultListInstalled } from './installed.js'
import {
  installFromRegistry,
  uninstallPlugin,
  upgradePlugin,
  selfUpgrade,
  type BuildApprovalPending,
  type InstallDeps,
  type InstallResult,
  type UninstallDeps,
  type UninstallResult,
  type UpgradeResult,
} from './market-mutation.js'
import { togglePlugin as togglePluginCore, type ToggleResult } from './toggle.js'
import {
  desktopInstallFromRegistry,
  desktopSelfUpgradeViaTarball,
  desktopToggle,
  desktopUninstall,
  desktopUpgradeFromRegistry,
  type DesktopInstallResult,
  type DesktopManagerLike,
  type DesktopUninstallResult,
} from './profile-ops.js'
import type { ActivationClassification } from './activation.js'

// ---------- 端口（ADR-0043 决策 9：三具名端口） ----------

/** 官方管理器服务类型统一（ADR-0043 决策 9）：`DesktopManagerLike` 超集即唯一管理器投影。 */
export type ManagerService = DesktopManagerLike

/** 官方 pluginManager 服务端口（get 同步直取 → ensure 惰性拉起；陷阱 #11 的次序契约）。 */
export interface PluginManagerPort {
  get(): ManagerService | undefined
  ensure(timeoutMs?: number): Promise<ManagerService | undefined>
}

/** npm/GitHub 元数据端口（生产 = createLiveNetPort 包装 versions.ts / precheckNpmCompat 现实现）。 */
export interface RegistryNetPort {
  npmLatest(pkg: string, timeoutMs: number, signal?: AbortSignal): Promise<{ version: string; integrity?: string }>
  npmVersion(pkg: string, version: string, timeoutMs: number, signal?: AbortSignal): Promise<{ version: string; integrity?: string }>
  npmTarballUrl(pkg: string, version: string, timeoutMs: number, signal?: AbortSignal): Promise<string>
  githubLatestTag(repo: string, timeoutMs: number, signal?: AbortSignal): Promise<{ tag: string; sha: string }>
  precheck(pkg: string, version: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<CompatIssue | null>
  packumentTimes?: ReleaseAgePrecheckDeps['packumentTimes']
}

/** 读侧作用域（单一形态，ADR-0043 决策 2）：profile 绑定 + 缓存段。 */
export interface ReadScope {
  profile: ActiveProfile
  namespace: RegistryCacheNamespace
}

/** 受理策略：host = 过执行能力门；cli = 不过门、只 web 文件事务（ADR-0034「CLI 不加门」）。 */
export type IntakePolicy = 'host' | 'cli'

/** 受理绑定（createIntake 第二参）：binding 恒定、请求逐调用。 */
export interface IntakeBinding {
  profile: ActiveProfile
  namespace: RegistryCacheNamespace
  channel: OperationChannel
  policy?: IntakePolicy
}

/** 安装请求（install: id/version?/forceIncompatible?/approvedBuilds?）。channel 为记账通道透传位（accept 自 binding 注入）。 */
export interface InstallReq {
  scope: ReadScope
  cfg: RegistryConfig
  id: string
  version?: string
  forceIncompatible?: boolean
  approvedBuilds?: string[]
  signal?: AbortSignal
  channel?: OperationChannel
}

/** 升级请求（upgrade/uninstall: pkg/…）。 */
export interface UpgradeReq {
  scope: ReadScope
  cfg: RegistryConfig
  pkg: string
  version?: string
  forceIncompatible?: boolean
  approvedBuilds?: string[]
  signal?: AbortSignal
  channel?: OperationChannel
}

export interface UninstallReq {
  scope: ReadScope
  cfg: RegistryConfig
  pkg: string
  signal?: AbortSignal
  channel?: OperationChannel
}

export interface SetEnabledReq {
  scope: ReadScope
  cfg: RegistryConfig
  pkg: string
  enabled: boolean
  channel?: OperationChannel
}

/** 自升级请求（self-upgrade: pkg/currentVersion?/approvedBuilds?）。 */
export interface SelfUpgradeReq {
  scope: ReadScope
  cfg: RegistryConfig
  pkg: string
  currentVersion?: string
  approvedBuilds?: string[]
  signal?: AbortSignal
  channel?: OperationChannel
}

/**
 * 选梯端口：两个生产适配器（createWebLadder / createDesktopLadder）各自装配依赖，
 * 请求对象只携带 scope 与 op 专属字段——profile 穿线自 req.scope 单源展开。
 */
export interface LadderPort {
  install(r: InstallReq): Promise<InstallResult | BuildApprovalPending | DesktopInstallResult>
  upgrade(r: UpgradeReq): Promise<UpgradeResult | (BuildApprovalPending & { fromVersion?: string }) | (DesktopInstallResult & { fromVersion?: string; activation?: ActivationClassification })>
  uninstall(r: UninstallReq): Promise<UninstallResult | DesktopUninstallResult>
  setEnabled(r: SetEnabledReq): Promise<ToggleResult>
  selfUpgrade(r: SelfUpgradeReq): Promise<InstallResult | BuildApprovalPending | (DesktopInstallResult & { needsRestart: boolean })>
}

/** 受理环境（生产装配位；可缺省字段缺省 = core 现实现）。 */
export interface IntakeEnv {
  manager: PluginManagerPort
  net: RegistryNetPort
  /** web 文件事务梯（web 臂与 policy 'cli' 用） */
  ladder: LadderPort
  /** desktop 梯（desktop kind 与 web 残局 delegate 臂；缺省 = ladder——纯 web 形态占位） */
  desktopLadder?: LadderPort
  transaction?: TransactionDeps
  journal?: AppendExternalOperation
  execGate?: typeof routeWebMutation
  writeUpgradeIntent?: typeof writeUpgradeIntent
  resolveUpgradeIntent?: typeof resolveUpgradeIntent
  npmTarballUrl?: typeof defaultNpmTarballUrl
}

/** 变更请求闭联合（ADR-0043 决策 9）：scope 派生自 binding，cfg 与 signal 逐调用。 */
export type MutationRequest =
  | { action: 'install'; cfg: RegistryConfig; id: string; version?: string; forceIncompatible?: boolean; approvedBuilds?: string[]; signal?: AbortSignal }
  | { action: 'upgrade'; cfg: RegistryConfig; pkg: string; version?: string; forceIncompatible?: boolean; approvedBuilds?: string[]; signal?: AbortSignal }
  | { action: 'uninstall'; cfg: RegistryConfig; pkg: string; signal?: AbortSignal }
  | { action: 'set-enabled'; cfg: RegistryConfig; pkg: string; enabled: boolean }
  | { action: 'self-upgrade'; cfg: RegistryConfig; pkg: string; currentVersion?: string; approvedBuilds?: string[]; signal?: AbortSignal }

/** 受理终态：各梯返回形态的并集（信封/渲染归各通道既有映射，本层不改形）。 */
export type MutationOutcome =
  | InstallResult
  | UpgradeResult
  | UninstallResult
  | DesktopInstallResult
  | DesktopUninstallResult
  | ToggleResult
  | BuildApprovalPending

/** 受理点（ADR-0043 决策 9 接口概要）：assertAllowed 复用能力表判定；accept 单点受理。 */
export interface MutationIntake {
  readonly scope: ReadScope
  assertAllowed(action: ProfileAction): void
  accept(req: MutationRequest): Promise<MutationOutcome>
}

// ---------- 生产适配器 ----------

/**
 * net 生产适配器：包装 versions.ts / precheckNpmCompat 现实现（只透传端口签名内的
 * 实参，registry/deps 等扩展位维持现调用点同形态缺席）。
 */
export function createLiveNetPort(): RegistryNetPort {
  return {
    npmLatest: (pkg, timeoutMs, signal) => defaultNpmLatest(pkg, timeoutMs, signal),
    npmVersion: (pkg, version, timeoutMs, signal) => npmVersion(pkg, version, timeoutMs, signal),
    npmTarballUrl: (pkg, version, timeoutMs, signal) => defaultNpmTarballUrl(pkg, version, timeoutMs, signal),
    githubLatestTag: (repo, timeoutMs, signal) => defaultGithubLatestTag(repo, timeoutMs, signal),
    precheck: (pkg, version, o) => precheckNpmCompat(pkg, version, o),
  }
}

/** CLI 结构占位（ADR-0043 决策 5）：get→undefined；policy 'cli' 恒 web 梯，desktop 委派不可达。 */
export function createNullManagerPort(): PluginManagerPort {
  return {
    get: () => undefined,
    ensure: async () => undefined,
  }
}

/** ladder 工厂依赖（全部可选；缺省 = core 现实现）。 */
export interface LadderFactoryEnv {
  manager?: PluginManagerPort
  net?: RegistryNetPort
  /** 事务依赖透传（InstallDeps.transaction / UninstallDeps.transaction） */
  transaction?: TransactionDeps
  /** 外部操作直落钩子注入（缺省 = core 真实现 appendExternalOperation） */
  journal?: AppendExternalOperation
  /** D3 意图缝（desktop 自升级通道；缺省 = core 真实现） */
  writeUpgradeIntent?: typeof writeUpgradeIntent
  resolveUpgradeIntent?: typeof resolveUpgradeIntent
  npmTarballUrl?: typeof defaultNpmTarballUrl
  /** D3 全链测试注入位：已装列表（previousVersion 探测/账实复读；缺省 = installed.ts 真实现） */
  listInstalled?: typeof defaultListInstalled
  /** hermetic 测试缝（缺省 = core 真实现；desktop 升级的收录匹配链） */
  loadRegistry?: InstallDeps['loadRegistry']
  fetchCommunityCatalog?: InstallDeps['fetchCommunityCatalog']
  /** peer 兼容预检缝（缺省 = compat-check 真实现） */
  precheck?: InstallDeps['precheck']
}

/**
 * web 梯测试注入口（生产恒缺省 = 真实现）：T2/T4 期转发断言用；T5 flip 后通道测试
 * 改经 recordingLadder 假件，本缝保持类型对齐不扩大。
 */
export interface WebLadderTargets {
  install?: typeof installFromRegistry
  upgrade?: typeof upgradePlugin
  uninstall?: typeof uninstallPlugin
  setEnabled?: typeof togglePluginCore
  selfUpgrade?: typeof selfUpgrade
}

/**
 * web 文件事务梯（ADR-0043 决策 9 两生产适配器之一）：转发 web 事务入口
 * （installFromRegistry / upgradePlugin / uninstallPlugin / togglePlugin / selfUpgrade），
 * 自 req.scope 单源展开 namespace/profile/profileDir/profileName——手工穿线的收敛点。
 */
export function createWebLadder(env: LadderFactoryEnv = {}, targets: WebLadderTargets = {}): LadderPort {
  const net = env.net ?? createLiveNetPort()
  const manager = env.manager
  const installDeps = (): InstallDeps => ({
    ...(env.transaction !== undefined ? { transaction: env.transaction } : {}),
    ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
    // 缺省 20_000 与 core 入口自身缺省同值（installEntryLocked/selfUpgrade 均 cfg.timeoutMs ?? 20_000
    // 后必传）——可选参形态仅为对齐 InstallDeps 目标签名，缺省分支不可达。
    // npmVersion 不自 net 装：InstallDeps.npmVersion 返回 NpmVersionDetail（含 peers），端口投影
    // {version, integrity?} 不覆盖；生产调用点本就不注入该缝（现状零漂移）。
    npmLatest: (pkg, timeoutMs, signal) => net.npmLatest(pkg, timeoutMs ?? 20_000, signal),
    githubLatestTag: (repo, timeoutMs, signal) => net.githubLatestTag(repo, timeoutMs ?? 20_000, signal),
    precheck: (pkg, version, o) => net.precheck(pkg, version, o),
  })
  return {
    install(r) {
      const install = targets.install ?? installFromRegistry
      return install(r.id, r.cfg, {
        ...(r.version !== undefined ? { version: r.version } : {}),
        ...(r.forceIncompatible !== undefined ? { forceIncompatible: r.forceIncompatible } : {}),
        ...(r.approvedBuilds !== undefined ? { approvedBuilds: r.approvedBuilds } : {}),
        scope: r.scope,
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
      }, installDeps())
    },
    upgrade(r) {
      const upgrade = targets.upgrade ?? upgradePlugin
      return upgrade(r.pkg, r.cfg, {
        ...(r.version !== undefined ? { version: r.version } : {}),
        ...(r.forceIncompatible !== undefined ? { forceIncompatible: r.forceIncompatible } : {}),
        ...(r.approvedBuilds !== undefined ? { approvedBuilds: r.approvedBuilds } : {}),
        scope: r.scope,
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
      }, installDeps())
    },
    uninstall(r) {
      const uninstall = targets.uninstall ?? uninstallPlugin
      const deps: UninstallDeps = {
        ...(env.transaction !== undefined ? { transaction: env.transaction } : {}),
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
      }
      return uninstall(r.pkg, r.cfg, {
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
        scope: r.scope,
      }, deps)
    },
    setEnabled(r) {
      const setEnabled = targets.setEnabled ?? togglePluginCore
      return setEnabled(r.pkg, r.enabled, {
        ...(manager !== undefined ? { getService: () => manager.get() } : {}),
        scope: r.scope,
        channel: r.channel,
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
      })
    },
    selfUpgrade(r) {
      const selfUp = targets.selfUpgrade ?? selfUpgrade
      return selfUp(r.pkg, r.currentVersion ?? '', r.cfg, {
        ...(r.approvedBuilds !== undefined ? { approvedBuilds: r.approvedBuilds } : {}),
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
        scope: r.scope,
      }, installDeps())
    },
  }
}

/**
 * desktop 梯测试注入口（生产恒缺省 = 真实现）：同 WebLadderTargets 的 T2/T4 期断言缝。
 */
export interface DesktopLadderTargets {
  install?: typeof desktopInstallFromRegistry
  upgrade?: typeof desktopUpgradeFromRegistry
  uninstall?: typeof desktopUninstall
  setEnabled?: typeof desktopToggle
  selfUpgrade?: typeof desktopSelfUpgradeViaTarball
}

/**
 * 官方管理器委派梯（ADR-0043 决策 9 两生产适配器之二）：desktop deps 袋的唯一装配产地——
 * getService/ensureService 自 PluginManagerPort 装配（陷阱 #11：resolveManager 的
 * get→ensure 次序由 profile-ops 保持，本装配不重排）；npmLatest/npmTarballUrl 自
 * RegistryNetPort / env 缝装配；self-upgrade 走 D3 专用通道（desktopSelfUpgradeViaTarball，
 * needsRestart 按 application 分类已由 core 产出——陷阱 #14 的通道分键在宿主 payload
 * 装配面，不经本梯改写）。
 */
export function createDesktopLadder(env: LadderFactoryEnv = {}, targets: DesktopLadderTargets = {}): LadderPort {
  const net = env.net ?? createLiveNetPort()
  const manager = env.manager
  const managerDeps = () => ({
    getService: manager !== undefined ? () => manager.get() : undefined,
    ensureService: manager !== undefined ? (timeoutMs?: number) => manager.ensure(timeoutMs) : undefined,
  })
  return {
    install(r) {
      const install = targets.install ?? desktopInstallFromRegistry
      return install(r.id, r.cfg, {
        ...(r.version !== undefined ? { version: r.version } : {}),
        ...(r.forceIncompatible !== undefined ? { forceIncompatible: r.forceIncompatible } : {}),
        ...(r.approvedBuilds !== undefined ? { approvedBuilds: r.approvedBuilds } : {}),
        scope: r.scope,
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
      }, {
        ...managerDeps(),
        npmLatest: (pkg, timeoutMs, signal) => net.npmLatest(pkg, timeoutMs ?? 20_000, signal),
        ...(env.npmTarballUrl !== undefined ? { npmTarballUrl: env.npmTarballUrl } : {}),
        ...(env.writeUpgradeIntent !== undefined ? { writeUpgradeIntent: env.writeUpgradeIntent } : {}),
        ...(env.resolveUpgradeIntent !== undefined ? { resolveUpgradeIntent: env.resolveUpgradeIntent } : {}),
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
        ...(env.listInstalled !== undefined ? { listInstalled: env.listInstalled } : {}),
        ...(env.loadRegistry !== undefined ? { loadRegistry: env.loadRegistry } : {}),
        ...(env.fetchCommunityCatalog !== undefined ? { fetchCommunityCatalog: env.fetchCommunityCatalog } : {}),
        ...(env.precheck !== undefined ? { precheck: env.precheck } : {}),
        ...(net.packumentTimes !== undefined ? { packumentTimes: net.packumentTimes } : {}),
      })
    },
    upgrade(r) {
      const upgrade = targets.upgrade ?? desktopUpgradeFromRegistry
      return upgrade(r.pkg, r.cfg, {
        ...(r.version !== undefined ? { version: r.version } : {}),
        ...(r.forceIncompatible !== undefined ? { forceIncompatible: r.forceIncompatible } : {}),
        ...(r.approvedBuilds !== undefined ? { approvedBuilds: r.approvedBuilds } : {}),
        scope: r.scope,
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        channel: r.channel,
      }, {
        ...managerDeps(),
        npmLatest: (pkg, timeoutMs, signal) => net.npmLatest(pkg, timeoutMs ?? 20_000, signal),
        ...(env.npmTarballUrl !== undefined ? { npmTarballUrl: env.npmTarballUrl } : {}),
        ...(env.writeUpgradeIntent !== undefined ? { writeUpgradeIntent: env.writeUpgradeIntent } : {}),
        ...(env.resolveUpgradeIntent !== undefined ? { resolveUpgradeIntent: env.resolveUpgradeIntent } : {}),
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
        ...(env.listInstalled !== undefined ? { listInstalled: env.listInstalled } : {}),
        ...(env.loadRegistry !== undefined ? { loadRegistry: env.loadRegistry } : {}),
        ...(env.fetchCommunityCatalog !== undefined ? { fetchCommunityCatalog: env.fetchCommunityCatalog } : {}),
        ...(env.precheck !== undefined ? { precheck: env.precheck } : {}),
        ...(net.packumentTimes !== undefined ? { packumentTimes: net.packumentTimes } : {}),
      })
    },
    uninstall(r) {
      const uninstall = targets.uninstall ?? desktopUninstall
      return uninstall(r.pkg, {
        ...managerDeps(),
        scope: r.scope,
        channel: r.channel,
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
      })
    },
    async setEnabled(r) {
      const setEnabled = targets.setEnabled ?? desktopToggle
      return setEnabled(r.pkg, r.enabled, {
        ...managerDeps(),
        scope: r.scope,
        channel: r.channel,
        ...(env.journal !== undefined ? { appendExternalOperation: env.journal } : {}),
      })
    },
    selfUpgrade(r) {
      const selfUp = targets.selfUpgrade ?? desktopSelfUpgradeViaTarball
      return selfUp(r.pkg, r.currentVersion ?? '', {
        timeoutMs: r.cfg.timeoutMs,
        ...(r.signal !== undefined ? { signal: r.signal } : {}),
        scope: r.scope,
      }, {
        ...managerDeps(),
        npmLatest: (pkg, timeoutMs, signal) => net.npmLatest(pkg, timeoutMs ?? 20_000, signal),
        ...(env.npmTarballUrl !== undefined ? { npmTarballUrl: env.npmTarballUrl } : {}),
        ...(env.writeUpgradeIntent !== undefined ? { writeUpgradeIntent: env.writeUpgradeIntent } : {}),
        ...(env.resolveUpgradeIntent !== undefined ? { resolveUpgradeIntent: env.resolveUpgradeIntent } : {}),
        ...(env.listInstalled !== undefined ? { listInstalled: env.listInstalled } : {}),
      })
    },
  }
}

// ---------- 受理点（T5 flip：能力表 → 执行能力门 → 变更会话 → ladder） ----------

/** 请求闭联合 → ladder 方法分派键（install/upgrade/uninstall/set-enabled/self-upgrade）。 */
const EXEC_GATE_OPS: ReadonlySet<MutationRequest['action']> = new Set(['install', 'upgrade', 'uninstall', 'self-upgrade'])

/**
 * 受理点工厂（ADR-0043 决策 9 接口概要）：binding 恒定（profile 绑定 + 缓存段 + 记账通道 +
 * policy），请求逐调用。accept 固定次序：assertWriteAllowed（能力表，web 恒过）→ 执行能力门
 * （仅 policy!=='cli' 且 kind==='web' 且 action ∈ 四写；set-enabled 永不过门，同现状
 * host-api/tools 分派点）→ withMutationSession（变更会话单点获取，非重入）→ ladder。
 * '先过门后查能力表' 与相反次序已核等价（ADR-0043 决策 6），受理点内统一。
 */
export function createIntake(env: IntakeEnv, binding: IntakeBinding): MutationIntake {
  const scope: ReadScope = { profile: binding.profile, namespace: binding.namespace }
  return {
    scope,
    assertAllowed(action: ProfileAction): void {
      assertWriteAllowed(binding.profile, action)
    },
    async accept(req: MutationRequest): Promise<MutationOutcome> {
      const action: ProfileAction = req.action
      assertWriteAllowed(binding.profile, action)
      // 执行能力门（ADR-0034）：desktop kind 不进本门（tools/host-api 分派点原样语义）；
      // policy 'cli' 显式关门（ADR-0034「CLI 不加门」）；set-enabled 永不过门。
      if (
        binding.policy !== 'cli' &&
        binding.profile.kind === 'web' &&
        EXEC_GATE_OPS.has(req.action)
      ) {
        const gate = env.execGate ?? routeWebMutation
        const route = await gate({
          getService: () => env.manager.get(),
          ensureService: (timeoutMs?: number) => env.manager.ensure(timeoutMs),
          op: req.action as WebMutationOp,
        })
        if (route.route === 'refuse') throw route.error
        if (route.route === 'delegate') {
          // web 残局委派：desktop 梯同路同账（现状 host-api `route.route === 'delegate'` 臂承接）
          return dispatchDesktop(env, binding, req, scope, env.desktopLadder ?? env.ladder)
        }
      }
      if (binding.profile.kind !== 'web') {
        return dispatchDesktop(env, binding, req, scope, env.desktopLadder ?? env.ladder)
      }
      const channel = binding.channel
      return withMutationSession(async () => {
        switch (req.action) {
          case 'install':
            return env.ladder.install({ scope, cfg: req.cfg, id: req.id, ...(req.version !== undefined ? { version: req.version } : {}), ...(req.forceIncompatible !== undefined ? { forceIncompatible: req.forceIncompatible } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
          case 'upgrade':
            return env.ladder.upgrade({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.version !== undefined ? { version: req.version } : {}), ...(req.forceIncompatible !== undefined ? { forceIncompatible: req.forceIncompatible } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
          case 'uninstall':
            return env.ladder.uninstall({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
          case 'set-enabled':
            return env.ladder.setEnabled({ scope, cfg: req.cfg, pkg: req.pkg, enabled: req.enabled, channel })
          case 'self-upgrade':
            return env.ladder.selfUpgrade({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.currentVersion !== undefined ? { currentVersion: req.currentVersion } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
        }
      })
    },
  }
}

/** desktop kind / web 残局委派臂：直进变更会话（已批准的行为变化②：desktop 卸载与开关串行化）。
 *  梯参由调用方按「desktop kind / delegate」分臂传入（web 残局 delegate 恒 desktop 梯，陷阱 #14）。 */
function dispatchDesktop(env: IntakeEnv, binding: IntakeBinding, req: MutationRequest, scope: ReadScope, ladder: LadderPort): Promise<MutationOutcome> {
  const channel = binding.channel
  return withMutationSession(async () => {
    switch (req.action) {
      case 'install':
        return ladder.install({ scope, cfg: req.cfg, id: req.id, ...(req.version !== undefined ? { version: req.version } : {}), ...(req.forceIncompatible !== undefined ? { forceIncompatible: req.forceIncompatible } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
      case 'upgrade':
        return ladder.upgrade({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.version !== undefined ? { version: req.version } : {}), ...(req.forceIncompatible !== undefined ? { forceIncompatible: req.forceIncompatible } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
      case 'uninstall':
        return ladder.uninstall({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
      case 'set-enabled':
        return ladder.setEnabled({ scope, cfg: req.cfg, pkg: req.pkg, enabled: req.enabled, channel })
      case 'self-upgrade':
        return ladder.selfUpgrade({ scope, cfg: req.cfg, pkg: req.pkg, ...(req.currentVersion !== undefined ? { currentVersion: req.currentVersion } : {}), ...(req.approvedBuilds !== undefined ? { approvedBuilds: req.approvedBuilds } : {}), ...(req.signal !== undefined ? { signal: req.signal } : {}), channel })
    }
  })
}

// ---------- 变更会话（自 market-mutation 迁入，ADR-0043 决策 3：会话单点获取） ----------

let sessionTail: Promise<unknown> = Promise.resolve()

/**
 * 统一 mutation 串行区间（模块级 FIFO，非重入）：包住全部五个 profile mutation 入口
 * （installFromRegistry / upgradePlugin / uninstallPlugin / selfUpgrade / toggle）。
 * session 单点获取——只由受理点 accept 获取（ADR-0043 决策 3：由构造保证不再重复获取），
 * host-api/tools/CLI 层不得重复获取（session 非重入，多层重复获取会死锁）。锁序：mutation
 * session 外层 → toggle file lock / 事务 FIFO 内层。
 */
export async function withMutationSession<T>(fn: () => Promise<T>): Promise<T> {
  const run = sessionTail.then(
    () => fn(),
    () => fn(),
  )
  sessionTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}
