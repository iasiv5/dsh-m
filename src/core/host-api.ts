/**
 * /dshm Host API dispatcher（DESIGN.md §4/§5）：可注入的 method 分发 + 请求防护 +
 * HTTP 状态映射，供 host.ts 与契约测试共用。
 *
 * 解析顺序固定：宿主信任检查（0.9.0 起委派官方 `connection.requestRejection`；0.12.28 起宿主无该方法时
 * 由路由 auth:'required' 的框架准入 peer 放行，两者都没有则 fail-closed，见 ADR-0005 0.12.28 追记；
 * 全 method 含 ping 与未知 method，任何 body/side effect 之前）→
 * 只接受 POST → JSON Content-Type → 有上限读取并 drain body →
 * 顶层必须是非 null/非数组对象且有 method → typed method/业务错误映射 → 其他 500。
 */
import { BOOT_ID, publicInstallStatus } from './dsh-cli.js'
import { readAppAsarVersion, resolveDshVersion, readLauncherPackageVersion } from './dsh-version.js'
import { runDoctor } from './doctor.js'
import {
  listInstalledWithMeta,
  listMarket,
  existingMarketIds,
} from './market.js'
import {
  installFromRegistry,
  selfUpgrade,
  uninstallPlugin,
  upgradePlugin,
  InstallGuardError,
} from './market-mutation.js'
import { runProfileTransaction, TransactionError } from './profile-transaction.js'
import { listExternalOperations, clearExternalOperations, removeExternalOperation } from './external-journal.js'
import { readUpgradeIntent, resolveUpgradeIntent, writeUpgradeIntent } from './upgrade-intent.js'
import { readInstalledPluginReadme, listInstalledPlugins, type PluginReadme } from './installed.js'
import { loadPrimaryScreenshots, resolveEmbeddedScreenshotUrls } from './primary-screenshots.js'
import { isNewerVersion, npmLatest, npmTarballUrl, npmPackumentReadme } from './versions.js'
import { getCommunitySummary } from './community.js'
import type { RegistryController, RegistryControllerSnapshot } from './registry-controller.js'
import { RegistryConfigError } from './registry-controller.js'
import { checkRegistryEntries } from './registry-check.js'
import { parseMarketQueryInput, MarketQueryError, type MarketQueryIntake } from './market-query.js'
import { fetchPublishedAt } from './published-at.js'
import { servingPort, scheduleRestart, type RestartResult } from './restart.js'
import { foldLastRestartIntoJournal, readLastRestart } from './restart-state.js'
import type { OperationChannel } from './external-journal.js'
import { togglePlugin, ToggleError, type PluginManagerLike } from './toggle.js'
import { IncompatibleError } from './compat-check.js'
import { ProfileUnsupportedError, assertWriteAllowed, type ActiveProfile } from './active-profile.js'
import { DesktopOpsError, desktopInstallFromRegistry, desktopToggle, desktopUninstall, desktopUpgradeFromRegistry, desktopSelfUpgradeViaTarball } from './profile-ops.js'
import { routeWebMutation } from './exec-route.js'
import { UpgradePathUnsupportedError } from './upgrade-target.js'
import { HttpError } from './httpx.js'
// #104 Batch 1b（ADR-0042）：装配器本体迁叶模块 api-fail.ts（域站零环导入），原样再导出保 1a 导出面
import { ApiFailError, fail } from './api-fail.js'
export { ApiFailError, fail }
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * 宿主信任检查的统一签名（生产 = createDelegatedTrustCheck；测试可注入）。
 * `peer`：框架对路由的准入结果——路由以 auth:'required' 注册时，放行请求的 handler 才会收到 peer。
 */
export type RequestTrustCheck = (req: Pick<IncomingMessage, 'headers'>, peer?: unknown) => 401 | 403 | undefined

/** 委派 fail-closed 与宿主真拒绝的可区分信号：connection 服务缺席或检查调用抛错时由工厂抛出（ADR-0005 追记）。 */
export class TrustDelegationUnavailableError extends Error {}

/** D3 文案钉死：委派 fail-closed 的对外 error 文案（判定不变，仍 403 全拒）。 */
export const TRUST_DELEGATION_UNAVAILABLE_MESSAGE = '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）'

/**
 * 生产侧信任检查工厂（host.ts 接线用）。惰性解析 ctx.get('connection')——webServer 注入可能早于
 * connection 挂载，不得在工厂期取服务。三分支：
 * ① 宿主有 connection.requestRejection（既有宿主线）→ 原样委派，结果不变；
 * ② 宿主无 requestRejection，且路由以 auth:'required' 注册、本请求带 peer（框架已完成
 *    Host/Origin/跨站与凭据检查，只有放行的请求才会带 peer）→ 放行；
 * ③ 两者都没有 → warnOnce + 抛 TrustDelegationUnavailableError（fail-closed 403，文案不变）。
 * 检查调用抛错一律同样 fail-closed。绝不自写 Host/Origin 判断（ADR-0005）。
 */
export function createDelegatedTrustCheck(ctx: {
  get?: (name: string) => unknown
  logger?: { warn?: (message: unknown, err?: unknown) => void }
}): RequestTrustCheck {
  let warned = false
  const warnOnce = (err: unknown) => {
    if (warned) return
    warned = true
    ctx.logger?.warn?.('dsh-m: 官方 connection.requestRejection 不可用，/dshm 全入口 fail-closed 403（ADR-0005）')
    if (err) ctx.logger?.warn?.(err)
  }
  return (req, peer) => {
    try {
      const connection = ctx.get?.('connection') as
        | { requestRejection?: (r: { headers: IncomingMessage['headers'] }) => 401 | 403 | undefined }
        | undefined
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        return reject.call(connection, { headers: req.headers }) ?? undefined
      }
      // 准入 peer 必须是对象（框架只会交付对象形态的已准入 peer）；null/false/0/''/NaN 等假值一律 fail-closed（ADR-0005 0.12.28）
      if (peer !== null && typeof peer === 'object') return undefined
      warnOnce(undefined)
      throw new TrustDelegationUnavailableError()
    } catch (err) {
      if (err instanceof TrustDelegationUnavailableError) throw err
      warnOnce(err)
      throw new TrustDelegationUnavailableError()
    }
  }
}

class ApiProtocolError extends Error {
  readonly status: number
  readonly code?: string
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    if (code) this.code = code
  }
}

export interface HostApiOverrides {
  listMarket?: typeof listMarket
  listInstalledWithMeta?: typeof listInstalledWithMeta
  /** 0.9.87 FP2：批量 id 存在性（收藏 stale 检测批量化；测试注入）。 */
  existingMarketIds?: typeof existingMarketIds
  installFromRegistry?: typeof installFromRegistry
  uninstallPlugin?: typeof uninstallPlugin
  upgradePlugin?: typeof upgradePlugin
  selfUpgrade?: typeof selfUpgrade
  checkRegistryEntries?: typeof checkRegistryEntries
  npmLatest?: typeof npmLatest
  /** 0.9.45 U10b：README 本地读取与 npm 兜底（测试注入；缺省 = 真实现）。 */
  readInstalledPluginReadme?: typeof readInstalledPluginReadme
  npmPackumentReadme?: typeof npmPackumentReadme
  /** Primary detail author screenshots manifest reader（GUI method；测试注入）。 */
  loadPrimaryScreenshots?: typeof loadPrimaryScreenshots
  /** registry 分支社区 summary 数据源（M1 Task 6；测试注入 cache-first 模拟） */
  getCommunitySummary?: typeof getCommunitySummary
  /** Task 7：self-upgrade 委派事务（缺省 = runProfileTransaction） */
  runTransaction?: typeof runProfileTransaction
  /** Host 注入 appExit 后的重启调度器；测试可替换。channel 随调用方（panel）注入（#51/ADR-0032）。 */
  scheduleRestart?: (port: number | null, channel?: OperationChannel) => RestartResult
  /** #51/ADR-0032：重启终态读取（测试可替换；生产 = restart-state 实现）。 */
  lastRestart?: typeof readLastRestart
  /** #51/ADR-0032：终态惰性折叠（测试可替换；panel 通道折叠层显式跳过）。 */
  foldLastRestart?: typeof foldLastRestartIntoJournal
  /** DSH 运行版本解析（ping.dshVersion 数据源）；测试可替换。 */
  resolveDshVersion?: typeof resolveDshVersion
  /** Task 14：开关委派的官方服务探测（ctx.get('pluginManager')）；测试可替换。 */
  getService?: () => PluginManagerLike | undefined
  /** Task 14：开关执行器；测试可替换。 */
  togglePlugin?: typeof togglePlugin
  /** 0.9.0：宿主信任检查（官方 connection.requestRejection 委派）；缺省 = fail-closed 全拒。 */
  rejectRequest?: RequestTrustCheck
  /** 0.9.0：Desktop adapter 注入（测试可替换；生产 = profile-ops 实现）。 */
  desktopInstall?: typeof desktopInstallFromRegistry
  desktopToggle?: typeof desktopToggle
  /** 0.9.8：Desktop 卸载/升级委派（dsh-market 同策略；生产 = profile-ops 实现）。 */
  desktopUninstall?: typeof desktopUninstall
  desktopUpgrade?: typeof desktopUpgradeFromRegistry
  /** 0.9.8：同步探测缺席时的官方惰性服务拉起（host 侧 cordis inject 实现）。 */
  ensureService?: (timeoutMs?: number) => Promise<PluginManagerLike | undefined>
  /** 0.9.79 外部操作记录（ADR-0018）：读取/清除注入位（测试；缺省 = 真实现）。 */
  listExternalOperations?: typeof listExternalOperations
  clearExternalOperations?: typeof clearExternalOperations
  /** 0.9.82 修订 R2-3：外部 failed 行单条 ✕ 的服务端 per-id 删除注入位（测试；缺省 = 真实现）。 */
  removeExternalOperation?: typeof removeExternalOperation
  /** 0.10.0 D3 自升级专用通道（desktop self-upgrade；测试注入假件）。 */
  desktopSelfUpgradeViaTarball?: typeof desktopSelfUpgradeViaTarball
  /** ADR-0034（issue #65）：web 执行能力门（测试注入缝；生产 = exec-route 实现） */
  routeWebMutation?: typeof routeWebMutation
  /** 0.10.0 开机对账（self-check 每进程一次；测试注入真实现 + DSHM_UPGRADE_INTENT_FILE 隔离）。 */
  readUpgradeIntent?: typeof readUpgradeIntent
  resolveUpgradeIntent?: typeof resolveUpgradeIntent
  writeUpgradeIntent?: typeof writeUpgradeIntent
  /** 0.10.0 D3 全链测试注入位（tarball 解析 / 已装列表，经 desktop deps 透传；缺省 = 真实现）。 */
  npmTarballUrl?: typeof npmTarballUrl
  listInstalled?: typeof listInstalledPlugins
}

export interface HostApiContext {
  controller: RegistryController
  pkg: { name: string; version: string }
  /** 宿主当前 profile（host.ts apply 期解析一次，生命周期内不可变） */
  profile: ActiveProfile
  deps?: HostApiOverrides
}

interface ParsedRequest {
  method: string
  body: Record<string, unknown>
}

const BODY_MAX_BYTES = 1 << 20

function readBody(req: IncomingMessage, maxBytes = BODY_MAX_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        settled = true
        req.resume() // drain：停止收集但不盲目 destroy socket
        reject(fail('API_BODY_TOO_LARGE', '请求体过大', 413))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!settled) {
        settled = true
        resolve(Buffer.concat(chunks))
      }
    })
    req.on('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
  })
}

async function parseRequest(req: IncomingMessage, rejectRequest: RequestTrustCheck, peer?: unknown): Promise<ParsedRequest> {
  // 宿主信任检查第一位（0.9.0 委派官方 requestRejection；0.12.28 起含框架准入 peer 分支）：先于 POST/Content-Type/body——
  // 被拒请求零 body 消耗、零业务调用（报告 §3.2/§8）。返回 401/403 原样投影。
  let rejection: 401 | 403 | undefined
  try {
    rejection = rejectRequest(req, peer)
  } catch (err) {
    // 委派不可用（connection 服务缺席/检查调用抛错）以专用文案区分（ADR-0005 追记），fail-closed 判定不变；
    // 其余检查异常仍一律 fail-closed，异常细节不外泄（报告 §3.2）
    if (err instanceof TrustDelegationUnavailableError) {
      throw new ApiProtocolError(403, TRUST_DELEGATION_UNAVAILABLE_MESSAGE, 'trust-delegation-unavailable')
    }
    rejection = 403
  }
  if (rejection !== undefined) {
    throw new ApiProtocolError(rejection, rejection === 401 ? '请求未通过宿主认证（未登录或凭据无效）' : '请求未通过宿主信任检查（不可信 Host/Origin 或跨站）')
  }
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    throw new ApiProtocolError(405, '只接受 POST')
  }
  const contentType = String(req.headers['content-type'] ?? '').trim()
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
    throw fail('API_UNSUPPORTED_MEDIA', 'Content-Type 必须是 application/json', 415)
  }
  const raw = await readBody(req)
  let parsed: unknown
  if (raw.length === 0) throw fail('API_BAD_JSON', '请求体不能为空')
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw fail('API_BAD_JSON', '请求体不是合法 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw fail('API_BAD_JSON', '请求体顶层必须是对象')
  }
  const body = parsed as Record<string, unknown>
  const method = typeof body.method === 'string' ? body.method.trim() : ''
  if (!method) throw fail('API_MISSING_PARAM', '缺少 method')
  return { method, body }
}

function strArg(body: Record<string, unknown>, key: string): string {
  const v = body[key]
  return typeof v === 'string' ? v.trim() : ''
}

function boolArg(v: unknown): boolean {
  return v === true || v === 'true' || v === 1 || v === '1'
}

function snapshotPayload(snap: RegistryControllerSnapshot, config?: { communityCatalog?: boolean; communityCatalogPin?: string }): Record<string, unknown> {
  return {
    registryUrl: snap.configuredAddress,
    configuredAddress: snap.configuredAddress,
    activeConfigAddress: snap.activeConfigAddress,
    pendingAddress: snap.pendingAddress,
    configStatus: snap.configStatus,
    configErrors: snap.configErrors,
    warnings: snap.warnings,
    registryState: snap.loaded,
    // 社区两键（M1 Task 6）：设置页回显数据源
    communityCatalog: config?.communityCatalog,
    communityCatalogPin: config?.communityCatalogPin,
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/**
 * #104 Batch 1a/1b（ADR-0042 决策 1/2）：结构化族 errorCode 组装层映射——既有 kebab `code` 取值逐字
 * 保留透传，SCREAMING_UPPER errorCode 由本表在 errorStatus 臂内派生，错误类构造点零改动。
 * upgrade-unsupported 在 DesktopOpsError 臂映射 UPGRADE_UNSUPPORTED；web 梯 UpgradePathUnsupportedError
 * 臂固定 UPGRADE_PATH_UNSUPPORTED（同码两语义分臂表达）。build-approval-needed 现无错误信封生产点
 * （needsBuildApproval 走结构化成功载荷），表项为前向兼容位。Batch 1b 收编第九码：
 * no-exec-capability（ADR-0034 执行能力门）→ DESKTOP_NO_EXEC_CAPABILITY。
 */
const LEGACY_CODE_ERROR_CODES: Record<string, string> = {
  'trust-delegation-unavailable': 'TRUST_DELEGATION_UNAVAILABLE',
  'unsupported-on-profile': 'PROFILE_UNSUPPORTED',
  protected: 'TOGGLE_PROTECTED',
  'not-installed': 'TOGGLE_NOT_INSTALLED',
  unaddressable: 'TOGGLE_UNADDRESSABLE',
  'unknown-plugin': 'TOGGLE_UNKNOWN_PLUGIN',
  'no-manager': 'DESKTOP_NO_MANAGER',
  'install-refused': 'DESKTOP_INSTALL_REFUSED',
  'enable-failed': 'DESKTOP_ENABLE_FAILED',
  'verify-failed': 'DESKTOP_VERIFY_FAILED',
  'remove-failed': 'DESKTOP_REMOVE_FAILED',
  'rollback-failed': 'DESKTOP_ROLLBACK_FAILED',
  'build-approval-needed': 'DESKTOP_BUILD_APPROVAL_NEEDED',
  'release-age-wait': 'DESKTOP_RELEASE_AGE_WAIT',
  'upgrade-unsupported': 'UPGRADE_UNSUPPORTED',
  'no-exec-capability': 'DESKTOP_NO_EXEC_CAPABILITY',
}

function errorStatus(err: unknown): { status: number; payload: Record<string, unknown> } {
  // #104 Batch 1b：failureClass 在场（域站迁入）则保留——投影 = 旧 500 兜底形态 + errorCode 的超集
  if (err instanceof ApiFailError) return { status: err.status, payload: { ok: false, error: err.message, errorCode: err.errorCode, ...(err.failureClass ? { failureClass: err.failureClass } : {}) } }
  if (err instanceof RegistryConfigError) {
    // #104 Batch 1b：地址形态 fail() 站点的码（REGISTRY_URL_INVALID）经 RegistryConfigError 重包装透传
    // #104 Batch 2：err.errorCode 缺席（装载失败/写设置失败等非地址形态站点）→ REGISTRY_CONFIG_INVALID
    // 缺省兜底——error/errors 原文逐字保留，errorCode 仍为纯超集键。
    return { status: 422, payload: { ok: false, error: err.message, errors: err.errors, errorCode: err.errorCode ?? 'REGISTRY_CONFIG_INVALID' } }
  }
  if (err instanceof ApiProtocolError) {
    // #104 Batch 1a：errorCode 组装层派生——kebab code 查表；无 code 且 403 = 宿主信任真拒绝
    // （401 认证失败不派生，避免「未登录」被误标为「不可信来源」；errorCode 缺席时客户端回退原文零变化）
    // #104 Batch 1b（ADR-0042 边缘②）：400 域参数违例（非法 sort/probeMode/ids/npm、MarketQueryError
    // 透传）与 405 → API_INVALID_PARAM 一码吃同域。
    const errorCode = err.code !== undefined
      ? LEGACY_CODE_ERROR_CODES[err.code]
      : err.status === 403
        ? 'TRUST_REJECTED'
        : (err.status === 400 || err.status === 405) ? 'API_INVALID_PARAM' : undefined
    return { status: err.status, payload: { ok: false, error: err.message, ...(err.code ? { code: err.code } : {}), ...(errorCode ? { errorCode } : {}) } }
  }
  if (err instanceof ProfileUnsupportedError) {
    // 0.9.0：Desktop/未知 profile 的能力表拒绝——结构化 code + 官方入口指引
    // #104 Batch 1a：errorCode 派生（code unsupported-on-profile 逐字保留）
    const errorCode = LEGACY_CODE_ERROR_CODES[err.code]
    return { status: 409, payload: { ok: false, error: err.message, code: err.code, ...(errorCode ? { errorCode } : {}), action: err.action, profile: err.profile, guidance: err.guidance } }
  }
  if (err instanceof DesktopOpsError) {
    // 0.9.0：Desktop adapter 失败（no-manager/install-refused/enable-failed/verify-failed）
    // ADR-0026 failureClass（评审 F1）：等待期/升级不支持/目标拒绝属单包目标级 → target；
    // 基建回退码（no-manager/remove-failed/verify-failed/rollback-failed 等）与其余未知 code → systemic
    const failureClass = (err.code === 'upgrade-unsupported' || err.code === 'release-age-wait' || err.code === 'install-refused') ? 'target' : 'systemic'
    // #35：upgrade-unsupported 携带结构化 reason 时透出（与 web 臂同构）；其余码字段缺席、信封零变化。
    // #104 Batch 1a：errorCode 由 LEGACY_CODE_ERROR_CODES 派生（Batch 1b 起全九码入表）
    const errorCode = LEGACY_CODE_ERROR_CODES[err.code]
    return { status: 409, payload: { ok: false, error: err.message, code: err.code, failureClass, ...(errorCode ? { errorCode } : {}), ...(err.reason !== undefined ? { reason: err.reason } : {}) } }
  }
  if (err instanceof UpgradePathUnsupportedError) {
    // #35：web 梯 unsupported 信封升级——从 default 500 兜底臂升为 409 结构化信封，与 desktop
    // 的 upgrade-unsupported 同构（error/code/failureClass/reason 四字段对齐）；成因码闭集见
    // upgrade-target.ts。failureClass:'target' 维持批量跳过继续语义（ADR-0026 decision 4 不回退）。
    return { status: 409, payload: { ok: false, error: err.message, code: 'upgrade-unsupported', errorCode: 'UPGRADE_PATH_UNSUPPORTED', failureClass: 'target', reason: { code: err.reason.code, detail: err.reason.detail } } }
  }
  if (err instanceof ToggleError) {
    const status = err.code === 'protected' ? 403 : err.code === 'not-installed' ? 404 : 409
    // #104 Batch 1a：errorCode 派生（四 kebab 码逐字保留）
    const errorCode = LEGACY_CODE_ERROR_CODES[err.code]
    return { status, payload: { ok: false, error: err.message, code: err.code, ...(errorCode ? { errorCode } : {}) } }
  }
  if (err instanceof InstallGuardError) {
    // 装后守卫拦截（M2 Task 3）：结构化投影含 needsRestart/restartSafe/kind——GUI 一键重启只读 restartSafe；
    // 0.9.93 起线格式单源于 toWire（信封 ok/error 本端自拼）
    // ADR-0026：守卫拦截污染变更环境 → systemic（批量短路，issue #10 语义）
    return {
      status: 409,
      payload: {
        ok: false,
        error: err.message,
        failureClass: 'systemic',
        errorCode: 'INSTALL_GUARD_BLOCKED',
        ...err.toWire(),
      },
    }
  }
  if (err instanceof IncompatibleError) {
    // 结构化 issue：GUI 据此弹「仍要安装」确认（forceIncompatible 重试）
    // ADR-0026：peer 不兼容属单包目标级 → target
    return { status: 409, payload: { ok: false, error: err.message, issue: err.issue, errorCode: 'INSTALL_INCOMPATIBLE', failureClass: 'target' } }
  }
  if (err instanceof TransactionError) {
    // detail 白名单投影：结构化事实，不含 raw output（GUI 只读 error，零改动）
    // ADR-0026：事务半残污染 profile → systemic（批量短路）
    // #104 Batch 2（ADR-0042 决策 2/8）：DomainFailure 现成 SCREAMING 闭集（TX_FAILURE_CODES 22 码）
    // 随行派生——快照还原复验未过（manual-repair + snapshotRestoreVerified=false）仍优先专用码
    // TX_RESTORE_VERIFY_MISMATCH（安全信号不降级）；其余 failure.code 在场派生 TX_<code>（词典只收
    // TX 域高频 8 码，其余走客户端泛键回退，detail.failure.code 原文事实不动）；code 缺席防御性 TX_FAILED。
    const r = err.result
    const txErrorCode = r.status === 'manual-repair' && r.snapshotRestoreVerified === false
      ? 'TX_RESTORE_VERIFY_MISMATCH'
      : r.failure.code ? `TX_${r.failure.code}` : 'TX_FAILED'
    return {
      status: 500,
      payload: {
        ok: false,
        error: err.message,
        failureClass: 'systemic',
        errorCode: txErrorCode,
        detail: {
          status: r.status,
          kind: r.kind,
          failure: r.failure,
          healActions: r.healActions,
          snapshotRestoreVerified: r.snapshotRestoreVerified,
          profileConverged: r.profileConverged,
        },
      },
    }
  }
  if (err instanceof HttpError) {
    // #104 Batch 1b（ADR-0042）：上游 HTTP 失败族统一 HTTP_UPSTREAM_FAILED——HttpError 构造点零改动
    //（httpx 14 站），detail 保留原文；信封与既有 500 兜底臂同形（500 + failureClass target）+ errorCode。
    return { status: 500, payload: { ok: false, error: err.message, errorCode: 'HTTP_UPSTREAM_FAILED', failureClass: 'target' } }
  }
  // ADR-0026（评审 F1）：缺省 target——单包网络错（npmLatest/githubLatestTag 裸 Error）、
  // integrity 缺失等一切未具名错误属目标级（B4：跳过继续，不整批停止）。
  // #35：UpgradePathUnsupportedError 已升专属臂（409 + code + reason），不再经本兜底。
  // #104 Batch 2（ADR-0042 决策 2）：未具名错误补 INTERNAL_ERROR 泛码兜底——error 保留
  // 原文字节不变，errorCode 为纯超集键（客户端词典内嵌原文渲染，缺席/未知码回退原文零变化）。
  return { status: 500, payload: { ok: false, error: err instanceof Error ? err.message : String(err), errorCode: 'INTERNAL_ERROR', failureClass: 'target' } }
}

export function createApiDispatcher(ctx: HostApiContext): (req: IncomingMessage, res: ServerResponse, peer?: unknown) => Promise<void> {
  const d = {
    listMarket: ctx.deps?.listMarket ?? listMarket,
    listInstalledWithMeta: ctx.deps?.listInstalledWithMeta ?? listInstalledWithMeta,
    existingMarketIds: ctx.deps?.existingMarketIds ?? existingMarketIds,
    installFromRegistry: ctx.deps?.installFromRegistry ?? installFromRegistry,
    uninstallPlugin: ctx.deps?.uninstallPlugin ?? uninstallPlugin,
    upgradePlugin: ctx.deps?.upgradePlugin ?? upgradePlugin,
    selfUpgrade: ctx.deps?.selfUpgrade ?? selfUpgrade,
    checkRegistryEntries: ctx.deps?.checkRegistryEntries ?? checkRegistryEntries,
    npmLatest: ctx.deps?.npmLatest ?? npmLatest,
    readInstalledPluginReadme: ctx.deps?.readInstalledPluginReadme ?? readInstalledPluginReadme,
    npmPackumentReadme: ctx.deps?.npmPackumentReadme ?? npmPackumentReadme,
    loadPrimaryScreenshots: ctx.deps?.loadPrimaryScreenshots ?? loadPrimaryScreenshots,
    getCommunitySummary: ctx.deps?.getCommunitySummary ?? getCommunitySummary,
    runTransaction: ctx.deps?.runTransaction ?? runProfileTransaction,
    scheduleRestart: ctx.deps?.scheduleRestart ?? scheduleRestart,
    lastRestart: ctx.deps?.lastRestart ?? readLastRestart,
    foldLastRestart: ctx.deps?.foldLastRestart ?? foldLastRestartIntoJournal,
    resolveDshVersion: ctx.deps?.resolveDshVersion ?? resolveDshVersion,
    getService: ctx.deps?.getService,
    toggle: ctx.deps?.togglePlugin ?? togglePlugin,
    desktopInstall: ctx.deps?.desktopInstall ?? desktopInstallFromRegistry,
    desktopToggle: ctx.deps?.desktopToggle ?? desktopToggle,
    desktopUninstall: ctx.deps?.desktopUninstall ?? desktopUninstall,
    desktopUpgrade: ctx.deps?.desktopUpgrade ?? desktopUpgradeFromRegistry,
    desktopSelfUpgradeViaTarball: ctx.deps?.desktopSelfUpgradeViaTarball ?? desktopSelfUpgradeViaTarball,
    routeWebMutation: ctx.deps?.routeWebMutation ?? routeWebMutation,
    readUpgradeIntent: ctx.deps?.readUpgradeIntent ?? readUpgradeIntent,
    resolveUpgradeIntent: ctx.deps?.resolveUpgradeIntent ?? resolveUpgradeIntent,
    writeUpgradeIntent: ctx.deps?.writeUpgradeIntent ?? writeUpgradeIntent,
    npmTarballUrl: ctx.deps?.npmTarballUrl ?? npmTarballUrl,
    listInstalled: ctx.deps?.listInstalled ?? listInstalledPlugins,
    ensureService: ctx.deps?.ensureService,
    listExternalOperations: ctx.deps?.listExternalOperations ?? listExternalOperations,
    clearExternalOperations: ctx.deps?.clearExternalOperations ?? clearExternalOperations,
    removeExternalOperation: ctx.deps?.removeExternalOperation ?? removeExternalOperation,
  }
  const cfg = (): typeof ctx.controller.config => ctx.controller.config
  // 0.10.0：开机对账每进程一次（dispatcher 生命周期 = 宿主一次 apply）
  let selfCheckIntentDone = false
  // 0.9.0：宿主信任检查委派（含 ping 与未知 method，fail-closed）；
  // profile 为 host 生命周期内不可变对象（host.ts apply 期解析一次）
  const rejectRequest: RequestTrustCheck = ctx.deps?.rejectRequest ?? (() => 403)
  const profile = ctx.profile
  // DSH 版本一次性解析，dispatcher 创建即预热（首个 ping 不吃 spawn 回退的延迟）
  const dshVersionP: Promise<string | null> = Promise.resolve()
    .then(() => d.resolveDshVersion())
    .catch(() => null)

  return async function handleApi(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    try {
      const { method, body } = await parseRequest(req, rejectRequest, peer)
      const signal = abort.signal
      let payload: Record<string, unknown>
      switch (method) {
        case 'ping':
          payload = {
            plugin: ctx.pkg.name,
            version: ctx.pkg.version,
            node: process.version,
            boot: BOOT_ID,
            // DSH 运行版本（头部 chip 数据源）；解析失败 → undefined → JSON 序列化时字段缺席
            dshVersion: (await dshVersionP) ?? undefined,
            // 0.9.0 双 profile：GUI/工具展示当前 profile 与能力边界
            profile: { name: profile.name, kind: profile.kind, source: profile.source },
          }
          break

        case 'self-check': {
          // 0.10.0 开机对账（崩溃兜底网，每进程一次）：上进程若死于自升级 promise 悬垂，delegated
          // intent 遗留至此——与本进程实际版本比对收口；本进程内 D3 已就地 resolve 的（或无悬垂）
          // 幂等 no-op。ADR-0018：读写独立 intent ledger，零外部日志。对账自身故障零涟漪。
          let intentResolved: { ok: boolean; target: string; intentVersion: string; fromVersion?: string; installedVersion?: string } | undefined
          if (!selfCheckIntentDone) {
            selfCheckIntentDone = true
            try {
              const rec = await d.readUpgradeIntent()
              if (rec && rec.status === 'delegated') {
                // 0.10.6：匹配放宽为「已到或已超过」（实装 ≥ intent 目标，isNewerVersion rc-aware）——
                // 跨版本滞后记录也能收口，不再反复打扰
                const match = rec.version === ctx.pkg.version || isNewerVersion(ctx.pkg.version, rec.version)
                await d.resolveUpgradeIntent({ ok: match, installedVersion: match ? ctx.pkg.version : undefined })
                intentResolved = {
                  ok: match,
                  target: rec.target,
                  // 0.10.4：intentVersion/fromVersion 透出——client 据此补「对账确认」横幅（成功/未完成双形态）
                  intentVersion: rec.version,
                  ...(rec.fromVersion !== undefined ? { fromVersion: rec.fromVersion } : {}),
                  ...(match ? { installedVersion: ctx.pkg.version } : {}),
                }
              }
            } catch {
              // delegated 残留下次进程再收口；绝不阻塞 self-check
            }
          }
          try {
            const latestP = d.npmLatest(ctx.pkg.name, cfg().timeoutMs ?? 20_000)
            // 2026-12-17 主人裁决：盘上新/进程旧窗口期角标静默——随行读盘上本包版本（与 npm 视图并发；
            // 读盘失败/畸形/本包缺席或与运行一致 → 字段缺席 = 行为回退旧版，绝不牵连 npm 分支）。
            const diskP = d.listInstalled(profile.dir, { patchRows: false }).catch(() => null)
            const latest = await latestP
            const outdated = isNewerVersion(latest.version, ctx.pkg.version)
            // ahead（0.8.0）：本地 dev 版领先 npm 发布——设置页改显「本地开发版」而非误导性的旧「npm 最新」
            const ahead = !outdated && latest.version !== ctx.pkg.version
            const disk = await diskP
            const diskSelf = Array.isArray(disk?.items)
              ? disk.items.find((it) => it.pkg === ctx.pkg.name)?.version
              : undefined
            const pendingRestart = typeof diskSelf === 'string' && diskSelf !== '' && diskSelf !== ctx.pkg.version
              ? !isNewerVersion(latest.version, diskSelf)
              : undefined
            payload = {
              current: ctx.pkg.version,
              latest: latest.version,
              outdated,
              ahead,
              // 窗口判定透出：installedVersion=盘上版本；pendingRestart=盘上 ≥ npm latest 且 ≠ 运行版本
              // （client derive 层据此静默；payload 面不吞 npm 事实，outdated 仍按运行版本判）
              ...(pendingRestart !== undefined ? { installedVersion: diskSelf, pendingRestart } : {}),
              ...(intentResolved ? { intentResolved } : {}),
            }
          } catch (err) {
            payload = { current: ctx.pkg.version, latest: null, outdated: false, ahead: false, error: err instanceof Error ? err.message : String(err), ...(intentResolved ? { intentResolved } : {}) }
          }
          break
        }

        case 'self-upgrade': {
          assertWriteAllowed(profile, 'self-upgrade')
          // ADR-0034（issue #65）：web 执行能力门（desktop kind 零探测直走委派臂）
          const route = profile.kind === 'web'
            ? await d.routeWebMutation({ getService: d.getService as never, ensureService: d.ensureService as never, op: 'self-upgrade' })
            : { route: 'delegate' as const }
          if (route.route === 'refuse') throw route.error
          // 0.10.0 D3 自升级专用通道（desktop）：tarball 直装。0.10.2 实证修订：0.2.1 守卫经
          // specPackageName 对 tarball URL 同样解析包名（自升级写穿后宿主完成路径自触守卫 = post-write
          // 伪失败），由 D3 的账实复读改判兜住；通道分治不变——remove+registry-spec 通用两步仍不达自升级。
          // 恒 panel 语义零外部日志（ADR-0018），intent 预写/收口在 core 层。
          if (profile.kind !== 'web' || route.route === 'delegate') {
            const managed = await d.desktopSelfUpgradeViaTarball(ctx.pkg.name, ctx.pkg.version, {
              timeoutMs: cfg().timeoutMs,
              signal,
              // 0.10.2：账实复读（post-write 伪失败改判）需要 profile 目录
              profileDir: profile.dir,
            }, {
              getService: d.getService,
              ensureService: d.ensureService,
              npmLatest: d.npmLatest,
              npmTarballUrl: d.npmTarballUrl,
              writeUpgradeIntent: d.writeUpgradeIntent,
              resolveUpgradeIntent: d.resolveUpgradeIntent,
              listInstalled: d.listInstalled,
            })
            if ('needsBuildApproval' in managed) {
              // build-blocked（自升级罕见）：结构化透出，不冒充成功
              payload = { ...managed }
              break
            }
            payload = {
              pkg: managed.pkg,
              version: managed.version,
              buildApprovals: managed.buildApprovals ?? [],
              fallbackAllBuilds: false,
              // R10：忠实透传宿主 application——applied/overridden → false；restart-required → true
              needsRestart: managed.needsRestart,
            }
            break
          }
          // M2 Task 3：self-upgrade 收编 market.selfUpgrade（统一 mutation session + 守卫，直调事务旁路封死）
          // ADR-0030：web 分支补 profileDir/profileName（自定义 profile 与 web 名同权，读写同一 dir 权威）
          const result = await d.selfUpgrade(ctx.pkg.name, ctx.pkg.version, cfg(), { signal, channel: 'panel', ...(Array.isArray(body.approvedBuilds) && body.approvedBuilds.length > 0 ? { approvedBuilds: body.approvedBuilds.map(String) } : {}) }, { profileDir: profile.dir, profileName: profile.name })
          if ('needsBuildApproval' in result) {
            // 构建审批未遂（自升级同样可能被拦）：结构化透出，不冒充成功
            payload = { ...result }
            break
          }
          payload = {
            pkg: result.pkg,
            version: result.version,
            buildApprovals: result.buildApprovals ?? [],
            fallbackAllBuilds: result.fallbackAllBuilds === true,
            needsRestart: true as const,
          }
          break
        }

        case 'registry': {
          await ctx.controller.ensureReady()
          const snap = await ctx.controller.snapshot({ force: boolArg(body.force), signal })
          // 社区 summary：primaryEntries 直接取本次 snapshot（displaced 与本次响应同代，不重拉主清单）；
          // 3s 是本 waiter 的等待上限——到点返回 unavailable summary，主清单响应按契约照常返回。
          // 0.9.11：不再透传 force——「强制刷新」语义是精选清单（registry 链），社区目录走自己的
          // TTL/共享 flight；此前 force 连坐会在弱网下把社区卡打成 3s 超时的「不可用」占位
          // （Windows 实机 2026-10-01：点强制刷新 → 社区卡「获取超时」，flight 后台自愈前一直报错）。
          // 0.9.87 FP3：getCommunitySummary 改道 mergedOutcome（L2）——registry 传 snap.loaded
          // 整体（身份键需要 configuredAddress/fetchedAt）；namespace 'host'。
          // issue #107：profile 段随 active profile 名透传（与 market / market-ids-exist / installed
          // 三条读路径同款接线）。此前缺省落 WEB_PROFILE 段，desktop 下摘要臂永远读不到 market 臂
          // 写入的 cache/<profile>/host/awesome/，只能另起整份目录的网络拉取；而摘要 waiter 仅 3s、
          // 回包即 abort（res close → signal），弱网下 flight 被腰斩、web 段缓存永不落盘 → 设置页
          // 社区卡「始终不可用」且强制刷新不自愈。web 宿主 profile.name === WEB_PROFILE，缓存路径
          // 与改道前逐字节同路。
          const community = await d.getCommunitySummary(snap.loaded, cfg(), {
            force: false,
            signal,
            deadlineAt: Date.now() + 3_000,
            namespace: 'host',
            profile: profile.name,
          })
          payload = { plugins: snap.loaded.registry.plugins, registryState: snap.loaded, community }
          break
        }

        case 'primary-screenshots': {
          const id = strArg(body, 'id')
          if (!id) throw fail('API_MISSING_PARAM', '缺少 id')
          await ctx.controller.ensureReady({ signal })
          const snap = await ctx.controller.snapshot({ signal })
          // 只信 active Primary Registry 的精确 id → github 映射；请求体中的 github/url 一律忽略。
          // 本 method 不调用 listMarket/getCommunitySummary，也不加载 Community Catalog。
          const entry = snap.loaded.registry.plugins.find((candidate) => candidate.id === id)
          if (!entry || typeof entry.github !== 'string' || entry.github.trim() === '') {
            payload = { screenshots: [] }
            break
          }
          // 内嵌主源（ADR-0015 决策修订）：registry 内嵌 screenshots 在场即权威——零网络直返，
          // 不调 manifest reader；字段缺席才落下方 loadPrimaryScreenshots 双腿链（评审 F1：分支
          // 必须在 github 收窄之后）。带 screenshots 但无 github 的条目已在上面的早退得空数组。
          if (Array.isArray(entry.screenshots) && entry.screenshots.length > 0) {
            payload = { screenshots: resolveEmbeddedScreenshotUrls(entry.github, entry.screenshots) }
            break
          }
          try {
            payload = { screenshots: await d.loadPrimaryScreenshots(entry.github) }
          } catch {
            // 截图是可选详情元数据；manifest 不可用不应阻塞详情或安装决策。
            payload = { screenshots: [] }
          }
          break
        }

        case 'market': {
          await ctx.controller.ensureReady()
          // GUI policy：忽略客户端 withLatest，固定 true；limit clamp 1..96、缺省 32
          // （0.7.0 Task 7 探测预算决策：96 为 opt-in 页大小，0.9.28 起默认 32 仍低于 0.6.x 默认 50 的探测负载；
          //  最坏情况被 core 60s deadline 框死为 latestError，不阻塞列表，Q46 不动）
          // 0.9.92 三端查询文法：category/source/limit/offset 经 market-query 单一入口归一（与 tools/CLI
          // 同源同语义）；双违例顺序统一 category → source → 端本地参数（红线 #6 注记）。
          let intake: MarketQueryIntake
          try {
            intake = parseMarketQueryInput(
              { category: body.category, source: body.source, limit: body.limit, offset: body.offset },
              { limitMax: 96, limitDefault: 32 },
            )
          } catch (e) {
            if (e instanceof MarketQueryError) throw new ApiProtocolError(400, e.message)
            throw e
          }
          // source 分区 + sort（0.7.0 Task 7）：非法值 400（不静默吞）；primaryOnly 已删除——显式拒绝而非静默忽略（审计 #8）
          if (body.primaryOnly !== undefined) {
            throw fail('API_METHOD_REMOVED', '参数 primaryOnly 已删除：改用 source（primary/community/all）')
          }
          let sort: { field: 'downloads' | 'stars' | 'added'; dir: 'asc' | 'desc' } | undefined
          if (body.sort !== undefined && body.sort !== null) {
            const s = body.sort as { field?: unknown; dir?: unknown }
            if (
              (s.field === 'downloads' || s.field === 'stars' || s.field === 'added') &&
              (s.dir === 'asc' || s.dir === 'desc')
            ) {
              sort = { field: s.field, dir: s.dir }
            } else {
              throw new ApiProtocolError(400, '非法 sort: 需 { field: downloads|stars|added, dir: asc|desc }')
            }
          }
          // probeMode 两态（0.9.45 市场页两段加载，ADR-0013）：GUI 两段式自带；非法值 400（与 source/sort 同款不静默吞）
          const probeModeRaw = typeof body.probeMode === 'string' ? body.probeMode : undefined
          if (probeModeRaw !== undefined && probeModeRaw !== 'full' && probeModeRaw !== 'cache-only') {
            throw new ApiProtocolError(400, `非法 probeMode: ${probeModeRaw}（需 full/cache-only）`)
          }
          const result = await d.listMarket(cfg(), {
            query: strArg(body, 'query'),
            category: intake.category,
            source: intake.source,
            sort,
            // 0.9.26：GUI 跨区搜索精选稳定前置（listMarket 内部仅在 source='all' 且 query 非空时生效）。
            // 本参数仅 GUI 通道携带——tools/CLI 走各自调用面不传，搜索排序三端同序不变。
            curatedFirst: true,
            offset: intake.offset,
            limit: intake.limit,
            force: boolArg(body.force),
            withLatest: true,
            probeMode: probeModeRaw,
            namespace: 'host',
            // 0.9.5 双 profile 读路径接线（实机回归 2026-10-01）：desktop 下市场「已安装」
            // 徽标此前漏传 profile → listMarket 内部落回 webProfileDir，已装徽标恒空。
            profileDir: profile.dir,
            profile: profile.name,
            signal,
          })
          payload = { ...result }
          break
        }

        case 'published-at': {
          // ADR-0031（B5）：GUI 详情弹窗单条取数缝点——磁盘优先（命中零网络），非列表路径，无 withPublishedAt 参与。
          const npm = typeof body.npm === 'string' ? body.npm.trim() : ''
          if (npm === '') throw new ApiProtocolError(400, '参数 npm: 需非空字符串')
          payload = { publishedAt: await fetchPublishedAt(npm, 20_000, signal) }
          break
        }

        case 'market-ids-exist': {
          // 0.9.87 FP2：收藏 stale 检测批量化——一次批量 id 存在性查询取代逐收藏完整 market 扇出。
          // 校验：非空字符串数组 ≤500（trim 后透传）；违例 400（与 source/sort/probeMode 同款不静默吞）。
          const rawIds = body.ids
          if (!Array.isArray(rawIds) || rawIds.length > 500 || rawIds.some((v) => typeof v !== 'string' || v.trim() === '')) {
            throw new ApiProtocolError(400, '非法 ids: 需非空字符串数组（≤500）')
          }
          const ids = (rawIds as string[]).map((v) => v.trim())
          const result = await d.existingMarketIds(ids, cfg(), {
            namespace: 'host',
            profile: profile.name,
            signal,
          })
          // 收藏头像修复（2026-10-31）：icons 随 membership 同批透传（core 既有字段零新 IO）；
          // 桩缺 icons/stats（旧测试/未来桩）时 undefined 经 JSON 序列化自然落键缺席，客户端已判缺容错。
          // 收藏统计新鲜度（2026-11-13）：stats（目录现行 downloads/stars）随 membership 同批透传——
          // 收藏卡经 withFavoriteStats 覆盖收藏时刻的冻结快照（收藏统计接线测试钉三端链路）。
          payload = { present: result.present, icons: result.icons, stats: result.stats }
          break
        }

        case 'installed': {
          await ctx.controller.ensureReady()
          // 0.9.5 双 profile 读路径接线（实机回归 2026-10-01）：desktop 下已装列表此前
          // 漏传 profile → 落回 webProfileDir，已装页恒显「web profile 尚未安装任何插件」。
          // 与 tools.ts dshm_list 同款接线（profile.dir 单一事实源）。
          // 两段加载（ADR-0008）：body.probe === false → 跳过探测段（面板第一段快列表）；
          // 缺省 'full'——工具/CLI/旧客户端行为不变。
          const result = await d.listInstalledWithMeta(cfg(), {
            namespace: 'host',
            profileDir: profile.dir,
            profile: profile.name,
            probeMode: body.probe === false ? 'none' : 'full',
            icon: true,
            signal,
          })
          payload = { ...result }
          break
        }

        case 'installedUpdates': {
          // 两段加载（ADR-0008 修订）第二段：probeMode 'only' → TTL 30min（原 ttlMin=0 先删共享
          // 条目再重探，误伤浏览页缓存 + 每次挂载全量重探耗时显著，issue #59）；force=true 请求级
          // 穿透（设置页强刷第四腿）——全量重探、失败保留旧缓存。响应只保留更新字段且含全部已装
          // 项（latestError 项也在——client 的「检查未完成」依赖它），不携带 items/others 全量负载。
          await ctx.controller.ensureReady()
          const result = await d.listInstalledWithMeta(cfg(), {
            namespace: 'host',
            profileDir: profile.dir,
            profile: profile.name,
            probeMode: 'only',
            icon: false,
            signal,
            // 缺省不落键（字段缺席 = 未透传），true 才透传——测试钉「缺省 undefined」
            ...(body.force === true ? { force: true } : {}),
          })
          payload = {
            updates: result.items.map((it) => ({
              pkg: it.pkg,
              latestVersion: it.latestVersion ?? null,
              latestTag: it.latestTag ?? null,
              latestSha: it.latestSha ?? null,
              outdated: it.outdated,
              latestError: it.latestError ?? null,
              latestErrorCode: it.latestErrorCode ?? null,
            })),
          }
          break
        }

        case 'readme': {
          const target = strArg(body, 'pkg')
          if (!target) throw fail('API_MISSING_PARAM', '缺少 pkg')
          // 0.9.0 双 profile：README 优先只读当前 profile 的 node_modules；
          // 0.9.45 U10b 修复：市场/收藏详情 Modal 的 README 折叠页对「未安装」条目也会发起读取
          // （装前决策场景）——本地未装时回源 npm 兜底（0.9.50 起为 /latest + packument 两腿阶梯）；
          // 0.9.50 语义修订：兜底两腿全败不再只抛原始本地错误——本地错误为主语、附「npm README
          // 兜底失败: <终末腿原因>」摘要，真实死因（如响应超帽）不再被吞。
          let result: PluginReadme
          try {
            result = await d.readInstalledPluginReadme(target, profile.dir, profile.name)
          } catch (localErr) {
            try {
              const fallback = await d.npmPackumentReadme(target)
              result = { pkg: target, name: target, readme: fallback.readme, truncated: false, repo: fallback.repo || undefined }
            } catch (fallbackErr) {
              const localMsg = localErr instanceof Error ? localErr.message : String(localErr)
              const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
              const combined = `${localMsg}（npm README 兜底失败: ${fallbackMsg}）`
              // #104 Batch 1b：本地腿携码（如 PACKUMENT_BAD_NAME）时随组合文案透传——兜底失败不抹码；
              // 信封维持既有 500 + failureClass target 形态，仅增 errorCode。
              if (localErr instanceof ApiFailError) throw fail(localErr.errorCode, combined, 500, 'target')
              throw new Error(combined, { cause: localErr })
            }
          }
          payload = { ...result }
          break
        }

        case 'status':
          payload = { ...publicInstallStatus() }
          break

        case 'install': {
          const id = strArg(body, 'id')
          if (!id) throw fail('API_MISSING_PARAM', '缺少 id')
          // ADR-0034（issue #65）：web 执行能力门——desktop kind 零探测直走委派臂；web 残局委派/结构化拒绝（进事务前）
          const route = profile.kind === 'web'
            ? await d.routeWebMutation({ getService: d.getService as never, ensureService: d.ensureService as never, op: 'install' })
            : { route: 'delegate' as const }
          if (route.route === 'refuse') throw route.error
          // 0.9.0：desktop → 官方 pluginManager 委派（新包）；web 残局 → 同路同账
          if (profile.kind !== 'web' || route.route === 'delegate') {
            assertWriteAllowed(profile, 'install')
            payload = { ...(await d.desktopInstall(id, cfg(), {
              version: typeof body.version === 'string' ? body.version : undefined,
              forceIncompatible: boolArg(body.forceIncompatible),
              ...(Array.isArray(body.approvedBuilds) && body.approvedBuilds.length > 0 ? { approvedBuilds: body.approvedBuilds.map(String) } : {}),
              namespace: 'host',
              profile: profile.name,
              profileDir: profile.dir,
              signal,
              channel: 'panel',
            }, {
              getService: d.getService,
              ensureService: d.ensureService,
              // 0.10.0：R5 previousVersion / SELF_PKG 缝改道注入透传（生产缺省 = 真实现；测试面经 overrides）
              npmLatest: d.npmLatest,
              listInstalled: d.listInstalled,
              npmTarballUrl: d.npmTarballUrl,
              writeUpgradeIntent: d.writeUpgradeIntent,
              resolveUpgradeIntent: d.resolveUpgradeIntent,
            })) }
            break
          }
          const version = typeof body.version === 'string' ? body.version : undefined
          // ADR-0030：web 写分支补 profileDir/profileName（此前缺省落 webProfileDir()——issue #39 写路径错配）
          const result = await d.installFromRegistry(id, cfg(), {
            version,
            forceIncompatible: boolArg(body.forceIncompatible),
            // 安全修订 sfind-5dbc…：web 路径构建审批回显（needsBuildApproval 未遂后的重试通道）
            ...(Array.isArray(body.approvedBuilds) && body.approvedBuilds.length > 0 ? { approvedBuilds: body.approvedBuilds.map(String) } : {}),
            namespace: 'host',
            // web 梯 profile 漏传修复：resolveRegistryEntry 读侧按 opts.profile 分段缓存，此前缺省落 web 段
            profile: profile.name,
            signal,
            channel: 'panel',
          }, { profileDir: profile.dir, profileName: profile.name })
          payload = { ...result }
          break
        }

        case 'uninstall': {
          const target = strArg(body, 'pkg')
          if (!target) throw fail('API_MISSING_PARAM', '缺少 pkg')
          assertWriteAllowed(profile, 'uninstall')
          // ADR-0034（issue #65）：web 执行能力门（desktop kind 零探测直走委派臂）
          const route = profile.kind === 'web'
            ? await d.routeWebMutation({ getService: d.getService as never, ensureService: d.ensureService as never, op: 'uninstall' })
            : { route: 'delegate' as const }
          if (route.route === 'refuse') throw route.error
          // 0.9.8：desktop → 官方管理器 removeBundle（dsh-market 同策略；此前结构化拒绝）
          if (profile.kind !== 'web' || route.route === 'delegate') {
            payload = { ...(await d.desktopUninstall(target, { getService: d.getService, ensureService: d.ensureService, profileDir: profile.dir, channel: 'panel' })) }
            break
          }
          const result = await d.uninstallPlugin(target, cfg(), { namespace: 'host', signal, channel: 'panel' }, { profileDir: profile.dir, profileName: profile.name })
          payload = { ...result }
          break
        }

        case 'set-enabled': {
          const target = strArg(body, 'pkg')
          if (!target) throw fail('API_MISSING_PARAM', '缺少 pkg')
          if (typeof body.enabled !== 'boolean') throw fail('API_MISSING_PARAM', '缺少 enabled（必须为 boolean）')
          // 0.9.0：desktop → 官方管理器委派（服务缺席结构化拒绝，禁 fallback 文件写）
          if (profile.kind !== 'web') {
            assertWriteAllowed(profile, 'set-enabled')
            payload = { ...(await d.desktopToggle(target, body.enabled, { getService: d.getService as never, profileDir: profile.dir, profileName: profile.name, channel: 'panel' })) } // ADR-0030 / issue #43
            break
          }
          const result = await d.toggle(target, body.enabled, { getService: d.getService, channel: 'panel', profileDir: profile.dir, profileName: profile.name }) // ADR-0030 / issue #43
          payload = { ...result }
          break
        }

        case 'upgrade': {
          const target = strArg(body, 'pkg')
          if (!target) throw fail('API_MISSING_PARAM', '缺少 pkg')
          assertWriteAllowed(profile, 'upgrade')
          // ADR-0034（issue #65）：web 执行能力门（desktop kind 零探测直走委派臂）
          const route = profile.kind === 'web'
            ? await d.routeWebMutation({ getService: d.getService as never, ensureService: d.ensureService as never, op: 'upgrade' })
            : { route: 'delegate' as const }
          if (route.route === 'refuse') throw route.error
          // 0.9.8：desktop → 官方管理器覆盖安装（dsh-market 同策略；此前结构化拒绝）
          if (profile.kind !== 'web' || route.route === 'delegate') {
            payload = { ...(await d.desktopUpgrade(target, cfg(), {
              forceIncompatible: boolArg(body.forceIncompatible),
              ...(Array.isArray(body.approvedBuilds) && body.approvedBuilds.length > 0 ? { approvedBuilds: body.approvedBuilds.map(String) } : {}),
              namespace: 'host',
              profile: profile.name,
              profileDir: profile.dir,
              signal,
              channel: 'panel',
            }, {
              getService: d.getService,
              ensureService: d.ensureService,
              // 0.10.0：两步化 previousVersion / SELF_PKG 缝改道 → D3 全链注入透传（生产缺省 = 真实现）
              npmLatest: d.npmLatest,
              listInstalled: d.listInstalled,
              npmTarballUrl: d.npmTarballUrl,
              writeUpgradeIntent: d.writeUpgradeIntent,
              resolveUpgradeIntent: d.resolveUpgradeIntent,
            })) }
            break
          }
          const result = await d.upgradePlugin(target, cfg(), {
            forceIncompatible: boolArg(body.forceIncompatible),
            // 安全修订 sfind-5dbc…：web 路径构建审批回显（needsBuildApproval 未遂后的重试通道）
            ...(Array.isArray(body.approvedBuilds) && body.approvedBuilds.length > 0 ? { approvedBuilds: body.approvedBuilds.map(String) } : {}),
            namespace: 'host',
            // web 梯 profile 漏传修复：resolveUpgradeTarget 梯读 opts.profile 分段缓存，此前缺省落 web 段
            profile: profile.name,
            signal,
            channel: 'panel',
          }, { profileDir: profile.dir, profileName: profile.name })
          payload = { ...result }
          break
        }

        case 'external-operations': {
          // 0.9.79 外部操作记录（ADR-0018）：面板「已结束」overlay 数据源；鉴权走方法分发前的
          // 既有宿主信任检查（零新增特例）
          const records = await d.listExternalOperations()
          payload = { records }
          break
        }

        case 'external-operations-clear': {
          await d.clearExternalOperations()
          payload = {}
          break
        }

        case 'external-operations-remove': {
          // 0.9.82 修订 R2-3：外部 failed 行单条 ✕ 的服务端出口；鉴权同 list/clear（零新增特例）
          if (typeof body.id !== 'string' || body.id === '') throw fail('API_MISSING_PARAM', '缺少 id')
          await d.removeExternalOperation(body.id)
          payload = {}
          break
        }

        case 'restart': {
          // 0.9.0：Desktop 不触发旧 helper（Electron 生命周期归官方；杀子进程=红线）
          assertWriteAllowed(profile, 'restart')
          const result = d.scheduleRestart(servingPort(req), 'panel')
          payload = { ...result }
          break
        }

        case 'last-restart': {
          // #51（ADR-0032）：重启终态读缝点——磁盘读零网络 + 惰性折叠外部通道进 journal。
          // 折叠返回 'fold-failed' 时不反噬读取（B6：宿主仍正常呈现上次终态，下次调用重试折叠）。
          if (d.foldLastRestart) await d.foldLastRestart()
          else await foldLastRestartIntoJournal()
          const state = d.lastRestart ? await d.lastRestart() : await readLastRestart()
          payload = state === null ? { available: false } : { available: true, state }
          break
        }

        case 'registry-config': {
          const snap = await ctx.controller.snapshot()
          payload = { applied: false, ...snapshotPayload(snap, cfg()) }
          break
        }

        case 'registry-config-apply': {
          if (typeof body.registryUrl !== 'string') throw fail('API_MISSING_PARAM', '缺少 registryUrl')
          const snap = await ctx.controller.apply(body.registryUrl, { signal })
          payload = { applied: true, ...snapshotPayload(snap, cfg()) }
          break
        }

        case 'set-community': {
          // 0.8.0 设置页社区开关：live 生效（内存）+ store 持久化；无需主清单重载
          if (typeof body.enabled !== 'boolean') throw fail('API_MISSING_PARAM', '缺少 enabled（必须为 boolean）')
          const snap = await ctx.controller.setCommunity(body.enabled)
          payload = { applied: true, ...snapshotPayload(snap, cfg()) }
          break
        }

        case 'registry-default-download': {
          const loaded = await ctx.controller.loadDefault({ force: true, signal })
          payload = { registry: loaded.registry, registryState: loaded }
          break
        }

        case 'registry-diagnose': {
          await ctx.controller.ensureReady()
          const snap = await ctx.controller.snapshot()
          const check = await d.checkRegistryEntries(snap.loaded.registry, { signal })
          payload = { registryState: snap.loaded, check }
          break
        }

        case 'doctor': {
          // 体检（ADR-0010）：纯 FS 只读，不依赖 registry（清单不可用时照常工作）。
          // runtimeVersion 只用纯 FS 通路（readLauncherPackageVersion；issue #32 起追加
          // readAppAsarVersion 桌面兜底——launcher 在 Electron 内恒 null，asar 补上真实版本）
          // ——spawn 回退仍是 doctor 禁区（无进程派生约束；null 即降级，测试覆盖分工见计划 Task 6）。
          const report = await runDoctor(profile.dir, readLauncherPackageVersion() ?? readAppAsarVersion())
          payload = { report }
          break
        }

        default:
          throw fail('API_UNKNOWN_METHOD', `未知 method: ${method}`, 404)
      }
      sendJson(res, 200, { ok: true, ...payload })
    } catch (err) {
      const { status, payload } = errorStatus(err)
      if (!res.headersSent) sendJson(res, status, payload)
      else res.destroy()
    }
  }
}
