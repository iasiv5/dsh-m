/**
 * 测试进程断网守卫（retro 2026-12-18 S2；issue #107 战役红相两轮触网实录）。
 *
 * 作用：预载进 `node --test` 的每个测试文件进程（runner 自动透传 execArgv 的 `--import`），把
 * `globalThis.fetch` 与 `net.Socket.prototype.connect` 包一层——目标主机非 loopback 即拒绝并抛
 * `TEST_NETWORK_BLOCKED`，让「隐藏外网依赖」在套件里当场变红，而不是在快网络上静默通过、在无网
 * CI 或慢网络上变 flaky。loopback（127.0.0.0/8、localhost、::1）与 Unix socket 路径不受影响。
 *
 * 实录（为什么需要它）：`npmLatestInner` 首腿恒走 npmjs 权威源（`DSHM_NPM_REGISTRY` 只管降级腿），
 * 一条行为级用例的红相靠「缓存 miss → 探测失败」判红，实测在快网络上 1 秒拉完整份目录、真联网
 * 通过；同日另一处夹具把 web profile 缓存写成带 `web` 段的路径，同样落到网络拉取——两轮都靠
 * 事后探针才发现，套件本身零感知。
 *
 * 覆盖面：本进程 + 测试 spawn 的 node 子进程（安装时向 NODE_OPTIONS 追加 `--import`，子进程继承；
 * 子进程显式清空 env 的不在覆盖内）。`npm test` / ci.yml / scripts/mutate.mjs 已内置本守卫；
 * 定向单跑请带 `node --import ./tests/helpers/offline-guard.mjs --test tests/<file>`。
 * 关闭：仅限本地调试（`DSHM_TEST_OFFLINE_GUARD=0`），不得带关提交。
 */
import net from 'node:net'

export const GUARD_FLAG = 'TEST_NETWORK_BLOCKED'
const GUARD_URL = new URL(import.meta.url).href
const STATE_KEY = '__DSHM_OFFLINE_GUARD__'

/** loopback 判定（主机名大小写不敏感；无主机 = Unix socket 路径 / listen，放行）。 */
export function isLoopbackHost(host) {
  if (host === undefined || host === null) return true
  const h = String(host).trim().toLowerCase().replace(/\.$/, '')
  if (h === '' || h === 'localhost' || h.endsWith('.localhost')) return true
  if (h === '::1' || h === '[::1]' || h === '0.0.0.0' || h === '::ffff:127.0.0.1') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

/**
 * `net.Socket.prototype.connect(...args)` 取主机：options / (port, host) / (port) / path 四形态，
 * 外加 `net.connect()` 内部形态——它以 `normalizeArgs` 的结果（`[options, cb]` 数组）调 `socket.connect`
 * （实测自测首跑漏网：数组被当「无主机」放行，真连到 example.com:443）。
 */
export function connectHostOf(args) {
  const [raw0, raw1] = args
  const [a0, a1] = Array.isArray(raw0) ? [raw0[0], raw0[1]] : [raw0, raw1]
  if (a0 !== null && typeof a0 === 'object') return a0.host
  if (typeof a0 === 'number' || (typeof a0 === 'string' && /^\d+$/.test(a0))) {
    return typeof a1 === 'string' && a1 !== '' ? a1 : 'localhost'
  }
  return undefined
}

function blockedError(transport, host) {
  const err = new Error(
    `${GUARD_FLAG}: tests must stay offline — ${transport} to ${host} blocked (loopback only). ` +
      'Stub the route with a loopback server or an injected fetch; see tests/helpers/offline-guard.mjs.',
  )
  err.code = GUARD_FLAG
  err.host = host
  return err
}

/** fetch 包装：URL 主机非 loopback → 以拒绝 promise 返回（与 fetch 自身错误形态同构）。 */
export function wrapFetch(originalFetch) {
  return function offlineGuardFetch(input, init) {
    let host
    try {
      const raw = typeof input === 'string' || input instanceof URL ? input : input?.url
      host = new URL(raw, typeof input?.baseUri === 'string' ? input.baseUri : undefined).hostname
    } catch {
      host = undefined // 非法 URL：交回原 fetch 报它自己的错
    }
    if (!isLoopbackHost(host)) return Promise.reject(blockedError('fetch', host))
    return originalFetch.call(this, input, init)
  }
}

let netPatched = false
function patchNetConnect() {
  if (netPatched) return
  const originalConnect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function offlineGuardConnect(...args) {
    const host = connectHostOf(args)
    if (!isLoopbackHost(host)) throw blockedError('connect', host)
    return originalConnect.apply(this, args)
  }
  netPatched = true
}

/**
 * 安装守卫（幂等）：包装 target.fetch（缺省 globalThis）+ net 连接；env 非空时向 NODE_OPTIONS
 * 追加 `--import=<本模块 file URL>` 让测试 spawn 的 node 子进程继承。
 */
export function installOfflineGuard(target = globalThis, env = process.env) {
  if (target[STATE_KEY]) return target[STATE_KEY]
  patchNetConnect()
  const originalFetch = target.fetch
  if (typeof originalFetch === 'function') target.fetch = wrapFetch(originalFetch)
  const state = { originalFetch, guardUrl: GUARD_URL }
  target[STATE_KEY] = state
  if (env) {
    const flag = `--import=${GUARD_URL}`
    const current = typeof env.NODE_OPTIONS === 'string' ? env.NODE_OPTIONS : ''
    if (!current.includes(flag)) env.NODE_OPTIONS = [current, flag].filter(Boolean).join(' ')
  }
  return state
}

if (process.env.DSHM_TEST_OFFLINE_GUARD !== '0') installOfflineGuard()
