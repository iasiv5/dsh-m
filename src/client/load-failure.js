// ---------- 加载失败分类（issue #86：/dshm 被宿主栅栏拒绝时的自诊断） ----------
// 病灶：市场/已装/设置三页的数据都经 /dshm 单入口；入口被宿主信任/认证栅栏拒绝时，
// 面板此前只显示裸错误行（设置页甚至整页「—」、零报错），用户无从分辨该修访问配置还是
// 该查插件——issue #86 的整个判据流程（宿主版本 / 纯文本 vs JSON / 判据编号）都因此
// 卡在「用户拿不到可回帖的细节」。本模块把 api() 抛出的失败归一为闭集分类 + 指引键，
// 三页共用同一张判据表，指引文本落 i18n（loadfail.*）。
//
// 闭集（code，7 值）：
//   delegation-unavailable   dsh-m 委派 fail-closed（宿主缺信任检查服务；文案 0.12.27 起专用）
//   framework-trust         宿主框架纯文本 forbidden（Host/Origin/跨站未过）
//   framework-auth          宿主框架纯文本 unauthorized（未登录/凭据失效）
//   framework-auth-unavailable 宿主框架纯文本 authentication unavailable（认证提供方故障）
//   host-trust              dsh-m 文案「请求未通过宿主信任检查（不可信 Host/Origin 或跨站）」
//   host-auth               dsh-m 文案「请求未通过宿主认证（未登录或凭据无效）」
//   unknown                 其余（网络错/其他）——不误导，按通用重试口径
//
// 判据优先级：结构化 code（Error 对象）→ 文案闭集（覆盖调用方 String() 化后只剩文本的形态）。
// 纯逻辑、DOM-free：Node 直测（tests/client-load-failure.test.mjs）。

// dsh-m 侧闭集文案（host-api.ts 字面量，两处改动须同步——测试以字面量钉死）
const DSHM_DELEGATION_UNAVAILABLE = '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）'
const DSHM_HOST_TRUST = '请求未通过宿主信任检查（不可信 Host/Origin 或跨站）'
const DSHM_HOST_AUTH = '请求未通过宿主认证（未登录或凭据无效）'
// 宿主框架闭集原文（ADR-0005 0.12.28 追记：alpha 线拒绝分支只写 Cache-Control，正文即此三值）
const FW_FORBIDDEN = 'forbidden'
const FW_UNAUTHORIZED = 'unauthorized'
const FW_AUTH_UNAVAILABLE = 'authentication unavailable'

const CODE_SET = new Set([
  'delegation-unavailable',
  'framework-trust',
  'framework-auth',
  'framework-auth-unavailable',
  'host-trust',
  'host-auth',
  'unknown',
])

/** 归一输入：Error（code/status/message）与字符串（调用方 String() 化）皆收；null/undefined → unknown。 */
function messageOf(err) {
  if (err instanceof Error) return typeof err.message === 'string' ? err.message : ''
  if (typeof err === 'string') return err
  if (err && typeof err === 'object' && typeof err.message === 'string') return err.message
  return ''
}

/**
 * 分类 api() 失败。返回 { code, guidanceKey }——code 闭集七值；guidanceKey = `loadfail.<code>`
 * （i18n 指引键，键存在性由测试钉死）。未知失败一律 unknown，不猜测成因。
 */
function classifyLoadError(err) {
  // 结构化 code 位（api() 抛 Error；测试/其他调用方可能传纯对象）——闭集值只此一处产出，安全
  if (err && typeof err === 'object' && err.code === 'trust-delegation-unavailable') {
    return { code: 'delegation-unavailable', guidanceKey: 'loadfail.delegation-unavailable' }
  }
  const msg = messageOf(err).trim()
  if (msg === DSHM_DELEGATION_UNAVAILABLE || msg === DSHM_HOST_TRUST) {
    return { code: msg === DSHM_DELEGATION_UNAVAILABLE ? 'delegation-unavailable' : 'host-trust', guidanceKey: `loadfail.${msg === DSHM_DELEGATION_UNAVAILABLE ? 'delegation-unavailable' : 'host-trust'}` }
  }
  if (msg === DSHM_HOST_AUTH) {
    return { code: 'host-auth', guidanceKey: 'loadfail.host-auth' }
  }
  if (msg === FW_FORBIDDEN) return { code: 'framework-trust', guidanceKey: 'loadfail.framework-trust' }
  if (msg === FW_UNAUTHORIZED) return { code: 'framework-auth', guidanceKey: 'loadfail.framework-auth' }
  if (msg === FW_AUTH_UNAVAILABLE) return { code: 'framework-auth-unavailable', guidanceKey: 'loadfail.framework-auth-unavailable' }
  return { code: 'unknown', guidanceKey: 'loadfail.unknown' }
}

export { classifyLoadError, CODE_SET }
