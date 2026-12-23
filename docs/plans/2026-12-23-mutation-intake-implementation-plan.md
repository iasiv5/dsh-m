# 变更受理（ADR-0043）实施计划

设计来源：`docs/adr/0043-mutation-intake.md`（决策 1–10 全，接口 = 端口适配器稿骨架 + 四处修订）；design-it-twice 三稿全文与对账底稿在评审 scratch（`tmp-dshm-adr0043*`，不入库），本计划自足。前置事实：step 0（0.13.5 热修，PR #117/#118/#119）已合并上架；本计划零行为变化（除 ADR-0043 决策 6 声明的两处，均已随 0.13.5 落地）。

## 0. 目标与完成判据（ADR-0043 决策 1，机械可核对）

1. core 入口不再接受可选的 profile 实参，无「缺省落回 web」；不传即编译错。
2. 能力表检查、执行能力门、选梯、desktop 依赖拼装、变更会话只在一个 module（`src/core/intake.ts`）。
3. 通道三文件的 `profile.dir` / `profile.name` 出现点收敛为**记账锚**钉住的已批准集合——host-api：`profile.dir`×2（doctor 与 self-check 两处绑定读）+ `profile.name`×1（ping 回显）；tools：`profile.dir`×0 + `profile.name`×1（scope 读）；cli：×0 + ×0——新增出现即红；不再有任何手工穿线（ADR-0043 决策 3 的 R1 评审修订口径）。
4. 反向零提及锚在场；两枚旧计数锚退役。
5. 全量门禁绿：`npm run lint`、`npm run typecheck`、`npm test`、`node scripts/mutate.mjs` 整套 killed。

## 1. 全局约束（从 ADR-0043 逐字继承）

- 错误类、HTTP 信封、错误码、指引文案、工具返回结构、CLI 输出、外部操作记录逐字节不变；`errorStatus`（host-api.ts）不动。
- ADR-0001（开关委派降级）、ADR-0018（记账通道语义，22 处 `journalExternalOperation` 本计划不动）、ADR-0022（自升级专用通道、两步升级）、ADR-0030（安全名一等、目录权威恒宿主 dir）、ADR-0034（执行能力门纯 FS 判据；CLI 不加门）全部不变；ADR-0024 的 market 读写缝不动——intake 是缝上方的受理层，`market.ts`/`market-mutation.ts` 的实现职责不变。
- 离线测试：全量与定向测试一律经 `tests/helpers/offline-guard.mjs` 预载；红相走确定性路径。
- 仓库纪律：`docs/CODING-STANDARDS.md` 全文适用（证据纪律、锚纪律、变异登记、计数新鲜度）；同机避免并发双全量；重进程前过资源门禁。
- 无额外平台/版本约束（Node ≥22.19 现状不变，零新依赖）。

## 2. 现状锚点（时点 2026-12-23 21:07，origin/main @ 71f708f；行号为时点参考，符号锚为准）

- 变更会话 8 个获取点：`market-mutation.ts:579,872,939,1024`；`profile-ops.ts:214,915,976`；`toggle.ts:112`。FIFO 实现与锁序注记在 `market-mutation.ts:213-232`。
- 通道分臂：`host-api.ts:577,862,912,926,946`；`tools.ts:361,410,445,488`；`as never` 桥 host-api ×5、tools ×8。
- 两枚计数锚：`tests/host-api-profile.test.mjs:701`（13）、`tests/tools-install.test.mjs:207`（10）。
- mutant `registry-summary-profile-dropped`：`scripts/mutants.json:463`（needle 含 `profile: profile.name,`）。
- 记账 22 处：market-mutation ×11、profile-ops ×9、toggle ×2（`journalExternalOperation(`）。
- 双管理器接口：`toggle.ts:49`（PluginManagerLike，3 方法）⊂ `profile-ops.ts:41`（DesktopManagerLike，超集）。
- 缺省回退位（2026-12-23 R1 评审后全量普查，authoritative sweep 命令见 T4）：`market-mutation.ts:156,521,591,985`；`upgrade-target.ts:188`；`registry.ts:572,576,580,599,630,634,655,687,991,1028,1039`（内部 helper 链）；`community.ts:186,512,634`；`toggle.ts:136,140`；`profile-transaction.ts:639,976`；`dsh-cli.ts:735,836,852,916,948`；`env.ts:70`；`installed.ts:280,348`；`latest-cache.ts:115`；`registry-controller.ts:80,123`；`market.ts:656,677,950,966,1069`。`cli.ts:240` 是 desktop 名旗标门禁（非静默缺省），不动。
- 执行能力门：`exec-route.ts:107-114`（routeWebMutation）、`active-profile.ts:177`（assertWriteAllowed）、`profile-ops.ts:119-125`（resolveManager，get→ensure 次序）。

## 3. 文件结构与职责

**新建**
- `src/core/intake.ts`（~300 行）：`ManagerService` 类型别名、`PluginManagerPort`/`RegistryNetPort`/`LadderPort` 三端口、`createWebLadder`/`createDesktopLadder`/`createLiveNetPort`（生产适配器：net 包装 versions.ts/precheckNpmCompat 现实现）/`createNullManagerPort`（CLI 结构占位：get→undefined，policy 'cli' 恒 web 梯不可达）生产适配器、`ReadScope`/`IntakeBinding`/`IntakePolicy`/`MutationRequest`/`MutationOutcome`、`MutationIntake`（`{scope, assertAllowed(action), accept(req)}`）、`createIntake(env, binding)`、`withMutationSession`（自 market-mutation 迁入，含锁序注记）。
- `tests/helpers/scope.mjs`：`makeScope(dir, opts)` / `makeBinding(scope, channel, policy)`。
- `tests/helpers/intake-fakes.mjs`：`recordingLadder()` / `fakeManagerPort(rows)` / `scriptedNetPort(map)`。
- `tests/channel-profile-purity.test.mjs`：反向零提及锚（替代两枚计数锚）。
- `tests/intake.test.mjs`：端口契约 + accept 路由 + 会话单点 + 串行化钉例。

**修改**
- `src/core/market-mutation.ts`：签名收 scope；删三级缺省链；`*Locked` 不再自获取；`withMutationSession` 迁出。
- `src/core/profile-ops.ts`：desktop 五入口收 scope；`desktopToggle` 改调导出的 `togglePluginLocked`；deps 袋瘦身。
- `src/core/toggle.ts`：`ToggleDeps` 收 scope；导出 `togglePluginLocked`。
- `src/core/profile-transaction.ts`：`resolveDeps` 收 scope（`:639` 缺省删）。
- `src/core/dsh-cli.ts`：`runDshPlugin`/`removeDshPlugin`/`makeDshRunner`/`makeAddViaLadder` 的 profile 缺省删、必填化。
- `src/core/market.ts` / `registry.ts` / `community.ts` / `registry-controller.ts` / `installed.ts` / `latest-cache.ts` / `env.ts` / `upgrade-target.ts`：读侧与查找入口收必填 scope（`doctor.ts` 不动——`runDoctor` 本就必填位置 dir）。
- `src/core/host-api.ts`：`HostApiOverrides`（36 字段）→ `ReadOverrides`（§5a：约 20 字段，含 self-check 四缝与 rejectRequest）；五写 case 塌缩为 `intake.accept`；`HostApiContext` 增 `intake`。
- `src/tools.ts` / `src/cli.ts`：写臂改 `accept`；`ToolMarketDeps`/CLI `d` 写半删；cli 构造 `policy:'cli'` intake。
- `src/host.ts`：`CordisManagerPort`（原 :77-108 双上下文探测 + 惰性拉起逻辑原样搬入 get/ensure，次序不变）；装 panel 与 host-tool 两个 intake。
- `AGENTS.md`：「Owning code and tests」增 intake.ts 行。
- 测试：`market.test.mjs`、`registry.test.mjs`、`community.test.mjs`、`registry-controller.test.mjs`、`market-mutation.test.mjs`、`profile-transaction.test.mjs`、`profile-ops.test.mjs`、`toggle.test.mjs`、`installed.test.mjs`、`market-golden.test.mjs`、`merged-market.test.mjs`、`versions.test.mjs`、`curated-stats.test.mjs`、`upgrade-target.test.mjs`、`latest-cache.test.mjs`、`custom-profile-transaction.test.mjs`、`dsh-cli-governance.test.mjs`、`pnpm-outcome.test.mjs`、`external-journal-channels.test.mjs`、`npm-integrity.test.mjs`、`rollback-heal.test.mjs`、`upgrade-activation.test.mjs`、`host-api-profile.test.mjs`、`tools-install.test.mjs`、`cli-custom-profile.test.mjs`、`settings-compat.test.mjs`、`issue72-behavior.test.mjs`、`uninstall-patch.test.mjs`、通道面（`host-api.test.mjs`、`host-api-external.test.mjs`、`doctor-api.test.mjs`、`tools-search.test.mjs`、`tools-list-status.test.mjs`、`cli-search.test.mjs`）、夹具（`tests/loopback-registry.mjs`，R2 N2 勘误：在 tests/ 根不在 helpers/）——按符号普查表执行（见 §6）。client 目录与 `client-render-smoke.test.mjs` 本计划不动。

**不动**：`errorStatus` 全臂、`external-journal.ts`、`exec-route.ts`、`active-profile.ts`、`doctor.ts`、`install-guard.ts`、`exclude-governance.ts`、`activation.ts`、`enablement.ts`、`merged-market.ts`、`registry.json`、`locale/`、client 目录。

## 4. 任务清单

通用验证命令（每任务收尾必跑，原退出码入记录）：`npm run lint`；`npm run typecheck`；`npm test`（全量，串行，先过资源门禁）。执行环境：独立工作树（origin/main），node_modules 按锁文件恢复；联网 npm 前指缓存（workspace AGENTS「npm 调用」）。

### T1 tests/helpers/scope.mjs

Produces（整文件内容，只抄即用）：

```js
export function makeScope(dir, opts = {}) {
  const name = opts.profile ?? 'web'
  return {
    profile: { name, kind: 'web', dir, source: opts.source ?? 'fallback' },
    namespace: opts.namespace ?? 'host',
  }
}

export function makeBinding(scope, channel, policy) {
  return { profile: scope.profile, namespace: scope.namespace, channel, policy }
}
```

验证：`npm run lint`（消费验证在 T2/T3 的用例）。

### T2 src/core/intake.ts 第一刀（类型 + 端口 + 双梯适配器，纯增量，无调用方变化）

Consumes：T1 helper。Produces：本文件全部类型与 `createWebLadder/createDesktopLadder`（此刀内适配器把请求转发到**现行签名**入口：装配 `namespace/profile/profileDir/profileName` 与 desktop deps 袋，装配式 = §5 陷阱表 #11/#14 的唯一产地）。接口骨架：

```ts
export type ManagerService = DesktopManagerLike
export interface PluginManagerPort { get(): ManagerService | undefined; ensure(timeoutMs?: number): Promise<ManagerService | undefined> }
export interface RegistryNetPort {
  npmLatest(pkg: string, timeoutMs: number, signal?: AbortSignal): Promise<{ version: string; integrity?: string }>
  npmVersion(pkg: string, version: string, timeoutMs: number, signal?: AbortSignal): Promise<{ version: string; integrity?: string }>
  npmTarballUrl(pkg: string, version: string, timeoutMs: number, signal?: AbortSignal): Promise<string>
  githubLatestTag(repo: string, timeoutMs: number, signal?: AbortSignal): Promise<{ tag: string; sha: string }>
  precheck(pkg: string, version: string, o: { timeoutMs: number; signal?: AbortSignal }): Promise<CompatIssue | null>
  packumentTimes?: ReleaseAgePrecheckDeps['packumentTimes']
}
export interface LadderPort {
  install(r: InstallReq): Promise<InstallResult | BuildApprovalPending | DesktopInstallResult>
  upgrade(r: UpgradeReq): Promise<UpgradeResult | (BuildApprovalPending & { fromVersion?: string }) | (DesktopInstallResult & { fromVersion?: string; activation?: ActivationClassification })>
  uninstall(r: { scope: ReadScope; pkg: string; cfg: RegistryConfig; signal?: AbortSignal }): Promise<UninstallResult | DesktopUninstallResult>
  setEnabled(r: { scope: ReadScope; pkg: string; enabled: boolean; cfg: RegistryConfig }): Promise<ToggleResult>
  selfUpgrade(r: SelfUpgradeReq): Promise<InstallResult | BuildApprovalPending | (DesktopInstallResult & { needsRestart: boolean })>
}
export interface IntakeEnv { manager: PluginManagerPort; net: RegistryNetPort; ladder: LadderPort; transaction?: TransactionDeps; journal?: AppendExternalOperation; execGate?: typeof routeWebMutation; writeUpgradeIntent?: typeof writeUpgradeIntent; resolveUpgradeIntent?: typeof resolveUpgradeIntent; npmTarballUrl?: typeof npmTarballUrl }
export interface IntakeBinding { profile: ActiveProfile; namespace: RegistryCacheNamespace; channel: OperationChannel; policy?: 'host' | 'cli' }
```

`InstallReq/UpgradeReq/SelfUpgradeReq` 携带 `{scope, cfg, …op 专属字段, signal?}`（install: id/version?/forceIncompatible?/approvedBuilds?；upgrade/uninstall: pkg/…；self-upgrade: pkg/currentVersion?/approvedBuilds?）。`ReadScope = {profile: ActiveProfile; namespace: RegistryCacheNamespace}`。
测试 `tests/intake.test.mjs`（本刀先落端口契约与适配器转发断言）：accept 路由本刀**未实现**——本刀只测 `createWebLadder/createDesktopLadder` 转发形态（假 net/manager 注入，断言到达 core 入口的实参键与值）。配套 fakes（`tests/helpers/intake-fakes.mjs`，本刀落）：

```js
export function scriptedNetPort(map) {
  return {
    npmLatest: (pkg) => Promise.resolve(map.latest?.[pkg] ?? (() => { throw new Error('scriptedNetPort: npmLatest 未编脚本 ' + pkg) })()),
    npmVersion: (pkg, v) => Promise.resolve(map.version?.[`${pkg}@${v}`] ?? { version: v, integrity: 'sha512-fake' }),
    npmTarballUrl: (pkg, v) => Promise.resolve(map.tarball?.[`${pkg}@${v}`] ?? `https://registry.npmjs.org/${pkg}/-/${v}.tgz`),
    githubLatestTag: (repo) => Promise.resolve(map.gh?.[repo] ?? (() => { throw new Error('scriptedNetPort: githubLatestTag 未编脚本 ' + repo) })()),
    precheck: () => Promise.resolve(null),
  }
}

export function fakeManagerPort(rows = [], changes = []) {
  const calls = []
  const service = {
    listPlugins: async () => rows,
    setPluginEnabled: async (id, enabled) => { calls.push(['setPluginEnabled', id, enabled]); return changes.shift() ?? { application: 'restart-required' } },
    setBundleEnabled: async (name, enabled) => { calls.push(['setBundleEnabled', name, enabled]); return changes.shift() ?? { application: 'restart-required' } },
    installBundle: async (spec, o) => { calls.push(['installBundle', spec, o]); return changes.shift() ?? { application: 'restart-required' } },
    removeBundle: async (name) => { calls.push(['removeBundle', name]); return changes.shift() ?? { application: 'restart-required' } },
    listBundles: async () => [],
  }
  return { port: { get: () => service, ensure: async () => service }, calls, service }
}
```

`recordingLadder()`（T5 通道测试用，本刀一并落）：记录 `calls.push(['install'|…, req])` 并回放 `map[cmd]?.[key]` 或抛『未编脚本』的最小 LadderPort。
验证：`node --import ./tests/helpers/offline-guard.mjs --test tests/intake.test.mjs` 全绿；全量绿（零调用方变化）。

### T3 读侧必填 scope（三个子步，各自全量绿）

- **T3a** `market.ts`（`listMarket:591`、`existingMarketIds:915`、`listInstalledWithMeta:1018`；`RegistryRuntimeOptions:76` 删 `namespace?/profile?` 改必填 `scope`）+ `installed.ts:279,346` + `latest-cache.ts:113` + `upgrade-target.ts:167`（`resolveUpgradeTarget` 收必填 scope，`:188` 缺省删）+ `env.ts:70`（`cacheRoot(profile)` 必填）。测试：`market`（~74）、`market-golden`、`merged-market`、`installed`、`versions`、`curated-stats`、`latest-cache`、`upgrade-target`、`issue72-behavior`、`market-mutation`/`market.test` 内联消费——全部经 `makeScope` 机械改形；`existingMarketIds` 11 处全补；普查差集文件按符号归属并入（`tools-search`/`cli-search`/`tools-list-status`/`host-api`/`host-api-external`/`doctor-api` 经通道断言面随 T5；`helpers/loopback-registry.mjs` 属 T3b 的 registry 直测夹具——R2 N2 勘误：实为 `tests/loopback-registry.mjs`）。
- **T3b** `registry.ts`（`loadRegistry:989`/`loadRegistryCandidate:1023`/`loadDefaultRegistry:1037`/`commitActiveSource:684`）、`community.ts`（`fetchCommunityCatalog:555`、`getCommunitySummary:626`、`awesomeDir:186`、flightKey `:512`）、`registry-controller.ts`（`:116`、`:80`）。测试：`registry`（~20）、`community`（~25）、`registry-controller`（~22）、`settings-compat`。flight/cache 键对显式 'web' 逐字节同（陷阱 #18，钉例：registry 缓存文件名与 community flightKey 断言补「显式 web 与旧缺省同键」两例）。
- **T3c** 零散消费点清零：typecheck 驱动扫尾（含 `tests/` 全部剩余省略调用）。
每子步验证：`npm run typecheck` 零错（编译器列出全部漏改点）→ 修复 → `npm run lint` → 全量 `npm test` 绿。

### T4 写侧必填 scope

`market-mutation.ts`（`resolveRegistryEntry:136`、`installFromRegistry:170`、`installEntry(Locked):573,584`、`uninstallPlugin(Locked):865,889`、`upgradePlugin(Locked):932,972`、`selfUpgrade:1017`；`InstallDeps:57` 删 `profileDir/profileName`；`:591` 三级链删；补偿 rejected 路径 `:521` 的 `capturePreMutationState(deps?.profileDir ?? webProfileDir())` 同改；标签 `:985` 收 scope）、`profile-transaction.ts`（`resolveDeps:639` 收 scope；not-installed 标签 `:976` 同改）、`toggle.ts`（`ToggleDeps:69` → scope；导出 `togglePluginLocked`）、`dsh-cli.ts`（`:713,735,909,916,946,948,776,836,852` 必填化）、`profile-ops.ts`（desktop 五入口 + `DesktopInstallOptions:147` 等删 `namespace/profile/profileDir`）、`release-age.ts:231`（`readWorkspacePolicy` 必填 dir）。**本任务收尾跑 authoritative sweep（产出清单逐处标注去向，不以 grep 清零为门——R2 N1 修订）**：`git grep -nE '\?\? webProfileDir\(\)|\?\? WEB_PROFILE|profile: string = WEB_PROFILE|profileName(: string)? = WEB_PROFILE|profile \?\? '\''web'\''|profile: string = '\''web'\''' <工作树> -- src`（pattern 含小写备选，防 `community.ts:186` 形态漏检）。每个命中标注两类去向之一：①改形（真缺省位，本任务删缺省）；②例外留驻（`env.ts:72` cacheRoot 行为必需的比较分支、`host-api.ts:639` 注释——该注释随 T5 重写消失、`cli.ts:240` 旗标门禁）。留驻类在汇报列明；改形类清零才算完成。`registry.ts:572-655` 内部 helper 链随入口签名一并必填化。`desktopToggle:416` 改调 `togglePluginLocked`（陷阱 #10 死锁防线，此刀落）。
五个「缺省落 web」钉例改写（陷阱 #16/#22）：`toggle.test.mjs:105`、`installed.test.mjs:234,244`、`market-mutation.test.mjs:1482`、`profile-transaction.test.mjs:1211` → 改「显式 web scope → 文案逐字节同」断言；`tools-install.test.mjs:178-180` 通道层缺省钉随 T5 改形；`active-profile.test.mjs:62,78` 改形后验证绿即可、不改形（陷阱 #22 同口径）。
测试：`profile-transaction`（`baseTx` helper 改 scope 注入）、`custom-profile-transaction`（落点不变量：事务路径零 `webProfileDir()`）、`market-mutation`、`pnpm-outcome`、`dsh-cli-governance`、`external-journal-channels`、`npm-integrity`、`rollback-heal`、`upgrade-activation`、`uninstall-patch`、`toggle`。
验证：typecheck → lint → 全量绿。

### T5 flip（单提交：accept + 通道翻转 + 会话单点 + 守卫迁移）

- `intake.ts`：加 `MutationRequest`（闭联合，`{action:'install'|'upgrade'|'uninstall'|'set-enabled'|'self-upgrade', scope 派生自 binding, cfg, …, signal?}`）与 `createIntake(env, binding)` → `MutationIntake`；`accept` 固定次序：`assertWriteAllowed`（能力表，web 恒过）→ 执行能力门（仅 `policy!=='cli'` 且 `kind==='web'` 且 action ∈ install/upgrade/uninstall/self-upgrade；set-enabled 永不过门，同现状 host-api.ts:919-932/tools.ts:404-414）→ `withMutationSession` → ladder。`refuse` 抛既有 `DesktopOpsError('no-exec-capability')`。`withMutationSession` 自 market-mutation `:213-232` 迁入（含锁序注记）；若 tests 直引该符号则 market-mutation 保留 re-export（执行期普查定）。
- 8 个内层获取点删除（`*Locked` 直通）；`desktopUninstall:826`/`desktopToggle` 由此进会话（已批准的行为变化②）。
- `host-api.ts`：`HostApiContext` 增 `intake: MutationIntake`；五写 case（self-upgrade `:566`、install `:853`、uninstall `:902`、set-enabled `:921`、upgrade `:936`）塌缩为 `intake.accept`；restart case 改 `intake.assertAllowed('restart')` + 原 `scheduleRestart`；**self-check case（`:507-564`）保留在通道侧**：`readUpgradeIntent`/`resolveUpgradeIntent`/`npmLatest`/`listInstalled` 四个注入缝留在 `ReadOverrides`（`d.listInstalled(profile.dir, …)` 的 `:538` 是记账锚两处 `profile.dir` 之一）；`HostApiOverrides` → `ReadOverrides` 按 §5a 逐字段去向表执行；`ping` 回显 `:503` 不动；doctor case（`runDoctor(profile.dir, …)`，记账锚另一处 `profile.dir`）不动。

**§5a `HostApiOverrides` 36 字段逐字段去向（R1 评审 P3 闭环）**

| 去向 | 字段 |
|---|---|
| 删（写字段 → intake 端口假件承接测试缝） | installFromRegistry、uninstallPlugin、upgradePlugin、selfUpgrade、togglePlugin、desktopInstall、desktopToggle、desktopUninstall、desktopUpgrade、desktopSelfUpgradeViaTarball、routeWebMutation、getService、ensureService（后两者并入 CordisManagerPort 构造） |
| 留 ReadOverrides（读侧与面板 I/O） | listMarket、listInstalledWithMeta、existingMarketIds、checkRegistryEntries、readInstalledPluginReadme、npmPackumentReadme、loadPrimaryScreenshots、getCommunitySummary、listExternalOperations、clearExternalOperations、removeExternalOperation、scheduleRestart、lastRestart、foldLastRestart、resolveDshVersion、rejectRequest（每请求信任检查，host.ts 生产注入，非 profile 穿线） |
| 留 ReadOverrides（self-check 专用缝） | npmLatest、listInstalled、readUpgradeIntent、resolveUpgradeIntent |
| 去 ladder/DesktopLadder deps（desktop 与 D3 意图缝） | writeUpgradeIntent、resolveUpgradeIntent（与上一行同键双址：桌面适配器从 `env` 装配，self-check 从 ReadOverrides）、npmTarballUrl |
| 删（死缝，无引用已核） | runTransaction |

（净效果：36 → ReadOverrides ~20 + 端口/env 承接 ~14 + 删 1。）
- `tools.ts`：`registerTools` 增 `intake` 参；五工具 execute 改 accept；`InstallGuardError` 映射留通道；`tools.ts:222` 错误文案改读 `intake.scope.profile.name`（字节不变）；`ToolMarketDeps` 写半删（desktop 五字段与 routeWebMutation 删）。
- `cli.ts`：`cliScope = makeScope(cliProfileDir, { namespace: 'cli' })`（**namespace 必为 'cli'**——现状 7 个调用点 :280/:326/:349/:383/:410/:448/:492 全用 `namespace:'cli'`，段漂移 typecheck 不可检，靠本行 + 陷阱 #23 钉例）；`cliIntake = createIntake({ manager: createNullManagerPort(), net: createLiveNetPort(), ladder: createWebLadder() }, makeBinding(cliScope, 'cli', 'cli'))`（policy 'cli' = 不过门、只 web 梯，manager 端口结构占位不可达——desktop 名门禁 `:240-249` 原位）；四写命令改 accept；`loadRegistry`（`:382`）走 cliScope。
- `host.ts`：`CordisManagerPort`（原 `getService`/`ensureService` 闭包逻辑原样搬入，get→ensure 次序不变，陷阱 #11）；`createIntake` 装 panel（`'panel'`）与 host-tool（`'host-tool'`）两个 intake，binding 来自 `resolveActiveProfile` 结果；`createApiDispatcher` 与 `registerTools` 改传 intake。
- 通道测试迁移：`tests/helpers/intake-fakes.mjs` 的 `recordingLadder()` 供 host-api/tools/cli 写路径测试——`HostApiOverrides` 假件改经 `createIntake({manager:fakeManagerPort, net:scriptedNetPort, ladder:recordingLadder}, binding)` 构造真 intake；per-endpoint 断言改 `ladder.calls[0].req.scope.profile.dir`（desktop 臂断言改 `ladder.calls[0]` 落 DesktopLadder 假件）；refuse 信封测试（host-api-profile `:692` 起）重跑绿。
- 守卫迁移：两枚计数锚（`host-api-profile.test.mjs:701`、`tools-install.test.mjs:207`）退役；新建 `tests/channel-profile-purity.test.mjs`（注意：host-api 的 `ping` 回显与 tools 的一处 scope 读是**有意保留**的 `profile.name` 出现点，按精确计数断言，不做 import 纯净断言——`errorStatus` 需要既有错误类 import，属合法依赖）：

```js
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { equal } from 'node:assert'

const EXPECT = {
  // 值 = needle 全文出现次数（split(needle).length - 1）。记账锚：每处出现都是已批准的绑定读，
  // 新增出现即红。host-api：profile.dir×2 = doctor 与 self-check 两处；profile.name×1 = ping 回显。
  // tools：profile.name×1 = intake.scope.profile.name 错误文案读。cli：全零。
  'src/core/host-api.ts': { 'profile.dir': 2, 'profile.name': 1 },
  'src/tools.ts': { 'profile.dir': 0, 'profile.name': 1 },
  'src/cli.ts': { 'profile.dir': 0, 'profile.name': 0 },
}

describe('ADR-0043 通道纯度反向锚', () => {
  for (const [file, needles] of Object.entries(EXPECT)) {
    const src = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
    for (const [needle, count] of Object.entries(needles)) {
      it(`${file} 中 '${needle}' 出现次数 = ${count}`, () => {
        equal(src.split(needle).length - 1, count)
      })
    }
  }
})
```
- mutants：`registry-summary-profile-dropped`（mutants.json `:463`）needle 迁新接线形态（`registry` case 的 scope 穿线行），`expect` 改钉既有 `issue #107` 回归用例标题；#117 的 7 条 profile 变异若 needle 落在被删行，随迁至 ladder/适配器新形态或退役（逐条在汇报列明去向）；`node scripts/mutate.mjs` 整套 killed。
验证：typecheck → lint → 全量 → mutate 整套 killed。

### T6 串行化钉例 + 陷阱核对表扫尾

- 新钉例（`tests/intake.test.mjs`）：①desktop uninstall/toggle 与 install 串行（并发发起，断言 FIFO 次序）；②accept 二次获取不死锁（accept 内不再有获取点——结构性，测试防回归）；③`policy:'cli'` 不过门（PATH 无 dsh 夹具下 install 仍走 web 梯而非 no-exec-capability）。
- 按 §5 陷阱表逐条核对并在汇报列明「陷阱 → 处置 → 钉例」三栏。
验证：定向 `tests/intake.test.mjs` + 全量。

### T7 文档同步

`AGENTS.md`「Owning code and tests」增 intake.ts 行（受理点/端口/会话单点）；`market-mutation`/`toggle` 行补「会话获取已迁 intake」。验证：`node --test tests/doc-script-consistency.test.mjs` 绿。

### T8 最终验证与行为零变化审计

`npm run lint`；`npm run typecheck`；全量 `npm test`；`node scripts/mutate.mjs` 整套 killed；`as never` 双零审计（陷阱 #24）；关键文件 diff 审计：`errorStatus` 臂、`external-journal.ts`、信封字段、CLI 输出行、指引文案逐字节不变（git diff 复核并列入汇报）。PR 分支 `refactor/mutation-intake`（origin/main 基），零版本 bump、零 CHANGELOG（搭下次发版）。

## 5. 陷阱核对表（执行与汇报逐条对账）

| # | 陷阱 | 处置任务 | 钉例/证据 |
|---|---|---|---|
| 1 | 门/断次序统一（install 曾先门后断） | T5 | 既有 refuse 信封测试重跑（host-api-profile `:692` 起） |
| 2 | self-upgrade `fallbackAllBuilds: false` 字面保留 | T5 | self-upgrade 信封测试现值断言 |
| 3 | doctor 锚 `readLauncherPackageVersion() ?? readAppAsarVersion()` 恰 1 次不拆 | T5 | `doctor-api.test.mjs:122` 绿 |
| 4 | `InstallGuardError` 构造区 `console.error(guardJournalLine(this))` 不碰 | 全程 | `install-guard-journal.test.mjs:56` 绿 |
| 5 | `unsupportedCauseLabel` 计数锚（tools ≥2 / cli ≥1） | T5 | `market.test.mjs:1677` 区块绿 |
| 6 | ping 回显、doctor 与 self-check 绑定读、tools scope 读四处例外 | T5 | purity 记账锚精确计数（host-api 2+1 / tools 0+1 / cli 0+0，见 T5 代码块与 ADR-0043 决策 3 R1 修订注记） |
| 7 | tools.ts:222 name 内插改 scope 读 | T5 | 文案字节不变断言 |
| 8 | restart 通道区分（servingPort/appExit/null）留通道 | T5 | 既有 restart 测试绿 |
| 9 | CLI 显式 `policy:'cli'` 关门 | T5/T6 | T6 钉例③ |
| 10 | desktopToggle 改调 locked 体防死锁 | T4 | session 死锁负例（T6 钉例②） |
| 11 | resolveManager get→ensure 次序 | T2/T5 | Windows 惰性服务先例测试（profile-ops 既有）绿 |
| 12 | installFromRegistry journal 移入 session 区间，字节不变 | T5 | external-journal-channels 全绿 + 记录字段 diff 审计 |
| 13 | desktop 卸载/开关串行化（已批准变化） | T6 | T6 钉例① |
| 14 | self-upgrade `needsRestart` 按 `via==='desktop-manager'` 分键 | T5 | upgrade-activation / host-api 既有臂绿 |
| 15 | upgrade not-installed 标签 `scope.profile.name` 字节同 | T4 | market-mutation 既有文案断言绿 |
| 16 | toggle not-installed 标签同上 | T4 | toggle.test.mjs:105 改写后绿 |
| 17 | invalidateLatestCache namespace 必填 | T3a | 编译器驱动 |
| 18 | flight/cache 键显式 'web' 同键 | T3b | T3b 新钉两例 |
| 19 | registry-summary-profile-dropped mutant 迁锚 | T5 | mutate 整套 killed |
| 20 | 五个缺省钉例改写 | T4 | 各自文件绿 |
| 21 | 计数锚退役 → purity 反向锚 | T5 | 新文件绿 |
| 22 | 通道层缺省钉（tools-install:178 改形；active-profile:62/78 为「验证绿即可」非改形） | T5 | tools-install 文件绿；active-profile 测试绿 |
| 23 | cliScope namespace 必为 'cli'（段漂移 typecheck 不可检） | T5 | cli 缓存段钉例：`--profile aqua` 与默认下 registry 缓存路径各断言 `cache/cli/…` 段（cli-custom-profile 增 fs 断言） |
| 24 | `as never` ×13 退役的显式验收 | T8 | `grep -c 'as never' src/tools.ts src/core/host-api.ts` 双零（计数 0 语义：命令预期 exit 1，禁入 && 链） |

## 6. 锚普查（执行期第一步）

执行开始先跑（计数新鲜度纪律，禁引本计划数字）：`git grep -nE 'installFromRegistry|upgradePlugin|uninstallPlugin|selfUpgrade|togglePlugin|desktopInstallFromRegistry|desktopUpgradeFromRegistry|desktopUninstall|desktopToggle|desktopSelfUpgradeViaTarball|listMarket|listInstalledWithMeta|existingMarketIds|loadRegistry|loadRegistryCandidate|loadDefaultRegistry|fetchCommunityCatalog|getCommunitySummary|createRegistryController|readAcceptedSourceMetadata|commitActiveSource|listInstalledPlugins|readInstalledPluginReadme|ensureLatestCacheSwept|cacheRoot|resolveUpgradeTarget|resolveRegistryEntry|runProfileTransaction|runDshPlugin|removeDshPlugin|makeDshRunner|makeAddViaLadder|withMutationSession' origin/main -- tests`，与 §3 测试文件清单对账；普查差集在汇报列明（多出的文件进对应任务的改形清单，少的说明原因）。

## 7. 执行纪律与回退

- 开工前批判性复查本计划；与仓库现实不符（行号漂移、符号更名）以现场为准并汇报，不猜。
- 按任务顺序执行；每任务收尾跑该任务验证；阻塞或连续 2 轮失败即停并回交（Re-plan if）。
- 单 PR（`refactor/mutation-intake`）分任务提交；每任务一 commit；PR 上 CI（test + Registry check）须绿。
- 回退面：revert PR + 版本递增；无数据迁移、无环境残留。
- 规模预估（三稿估计，执行期以普查为准）：src ~11 文件（host-api 约 −230 行）；tests ~28 文件、~250 调用点。
