/**
 * issue #86 回归：市场加载 403（宿主信任检查）的客户端分流指引。
 * 病灶：/dshm 两分支 403 文案共享前缀「请求未通过宿主信任检查（…）」，市场面板只回显裸错误 +
 * 重试——用户（含 issue 截图）无从得知「不可信 Host/Origin」分支该修访问配置（远程访问来源未
 * 声明可信）、「服务不可用」分支该修宿主版本，问题以「插件市场加载失败」形态反复上报。
 * 修法沿革：0.12.x 按文案子串分流；#104 Batch 1a（ADR-0042）起服务端组装层派生结构化 errorCode
 * （真拒绝 = TRUST_REJECTED、委派 fail-closed = TRUST_DELEGATION_UNAVAILABLE），客户端
 * market-state.js 改判码——中文子串匹配与 client-hardcoded-cjk PROTOCOL 白名单同刀退役
 * （信任 403 与面板同进程出品，无跨代际子串兼容需求）。errorCode 缺席（旧形态）两判据恒 false。
 * 本文件钉三层耦合：①分流判据对两个结构化码的判定（含互斥与零误判）；
 * ②i18n 双字典在册；③服务端派生源锚（core/host-api.ts LEGACY_CODE_ERROR_CODES 与 403 臂）。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { isHostTrustRejection, isHostTrustDelegationUnavailable } from '../src/client/market-state.js'
import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'

// 服务端两分支派生的结构化码（SCREAMING_UPPER；与 host-api.ts LEGACY_CODE_ERROR_CODES / 403 臂同源）
const CODE_HOST_REJECTED = 'TRUST_REJECTED'
const CODE_DELEGATION_UNAVAILABLE = 'TRUST_DELEGATION_UNAVAILABLE'

describe('issue #86：宿主信任检查 403 客户端分流判据（#104 起判 errorCode）', () => {
  it('真拒绝码判 rejected 且不误判 unavailable', () => {
    assert.equal(isHostTrustRejection(CODE_HOST_REJECTED), true)
    assert.equal(isHostTrustDelegationUnavailable(CODE_HOST_REJECTED), false, '真拒绝不得落入「修宿主版本」分支')
  })

  it('委派 fail-closed 码判 unavailable 且不误判 rejected', () => {
    assert.equal(isHostTrustDelegationUnavailable(CODE_DELEGATION_UNAVAILABLE), true)
    assert.equal(isHostTrustRejection(CODE_DELEGATION_UNAVAILABLE), false, '委派不可用不得误导用户改访问配置')
  })

  it('非字符串、旧形态原文与未知码零误判（err.errorCode 为串或 null；kebab code 非 errorCode）', () => {
    for (const v of [null, undefined, '', 'API 403', '只接受 POST', 403, 'trust-delegation-unavailable', 'TRUST_UNKNOWN_FUTURE_CODE']) {
      assert.equal(isHostTrustRejection(v), false, `rejected 判据误判: ${String(v)}`)
      assert.equal(isHostTrustDelegationUnavailable(v), false, `unavailable 判据误判: ${String(v)}`)
    }
  })
})

describe('issue #86：分流指引八语在场', () => {
  it('每语均含 err.trust.rejected 与 err.trust.unavailable', () => {
    for (const k of ['err.trust.rejected', 'err.trust.unavailable']) {
      for (const id of DICT_IDS) assert.ok(k in DICTS[id], `${id} 缺 ${k}`)
    }
  })
})

describe('issue #86：服务端派生源锚（core/host-api.ts 组装层映射判据耦合）', () => {
  const hostApiSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/core/host-api.ts'), 'utf8')

  it('LEGACY_CODE_ERROR_CODES 仍把 trust-delegation-unavailable 映射为 TRUST_DELEGATION_UNAVAILABLE（漂移即客户端分流失效）', () => {
    assert.ok(hostApiSrc.includes(`'trust-delegation-unavailable': '${CODE_DELEGATION_UNAVAILABLE}'`), 'core/host-api.ts 映射漂移：须同步 market-state.js 判据与本测试常量')
  })

  it('无 code 且 403 的 ApiProtocolError 臂仍派生 TRUST_REJECTED（真拒绝分支）', () => {
    assert.ok(hostApiSrc.includes(`'${CODE_HOST_REJECTED}'`), 'core/host-api.ts TRUST_REJECTED 派生漂移：须同步 market-state.js 判据与本测试常量')
  })
})
