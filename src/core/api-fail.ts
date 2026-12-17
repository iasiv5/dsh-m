/**
 * #104 Batch 1b（ADR-0042）：fail() 装配器本体自 host-api.ts 迁至本叶模块。Batch 1b 的域站
 * （registry/packument/npm-integrity/market-mutation/versions/httpx 消费方等核心层）需要抛携码
 * Error——直接 import host-api 会形成「核内 → 调度器」反向依赖环（host-api 聚合 import 全部
 * 域模块）；本模块零依赖，host-api.ts 原样再导出，1a 的导出面与既有测试导入路径字节级不变。
 * 同一管线：errorStatus() 的 ApiFailError 臂仍是唯一投影点。
 */

/**
 * 轻量 Error 携 SCREAMING_UPPER errorCode + status；errorStatus 单臂识别投影
 * { ok, error, errorCode }。#104 Batch 1b：域站自 500 兜底臂（{ error, failureClass: 'target' }）
 * 迁入时经 failureClass 保留既有信封字段——投影为旧形态 + errorCode 的超集，既有字段逐字保留。
 */
export class ApiFailError extends Error {
  readonly errorCode: string
  readonly status: number
  readonly failureClass?: 'target' | 'systemic'
  constructor(errorCode: string, message: string, status = 400, failureClass?: 'target' | 'systemic') {
    super(message)
    this.errorCode = errorCode
    this.status = status
    if (failureClass) this.failureClass = failureClass
  }
}

/** 协议/域失败装配点统一入口（status 缺省 400；failureClass 缺省缺席 = 协议层站点，与 1a 同型）。 */
export function fail(errorCode: string, message: string, status = 400, failureClass?: 'target' | 'systemic'): ApiFailError {
  return new ApiFailError(errorCode, message, status, failureClass)
}
