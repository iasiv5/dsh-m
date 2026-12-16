/**
 * issue #86 回归：市场加载 403（宿主信任检查）的客户端分流指引。
 * 病灶：/dshm 两分支 403 文案共享前缀「请求未通过宿主信任检查（…）」，市场面板只回显裸错误 +
 * 重试——用户（含 issue 截图）无从得知「不可信 Host/Origin」分支该修访问配置（远程访问来源未
 * 声明可信）、「服务不可用」分支该修宿主版本，问题以「插件市场加载失败」形态反复上报。
 * 修法（ADR-0005 wire 格式逐字不变）：客户端 market-state.js 按文案子串分流（isHostTrustRejection /
 * isHostTrustDelegationUnavailable），market-tab 错误行就地渲染指引（i18n err.trust.rejected /
 * err.trust.unavailable 双字典）。
 * 本文件钉三层耦合：①分流判据对两条服务端文案的判定；②i18n 双字典在册；
 * ③服务端文案源锚（core/host-api.ts throw 字面量）——改文案须同步判据与字典。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { isHostTrustRejection, isHostTrustDelegationUnavailable } from '../src/client/market-state.js'
import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'

// 服务端两条 403 文案以字面量钉死（与 host-api.test.mjs 同款评审纪律：import 常量自身断言属恒真形态）
const MSG_HOST_REJECTED = '请求未通过宿主信任检查（不可信 Host/Origin 或跨站）'
const MSG_DELEGATION_UNAVAILABLE = '请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）'

describe('issue #86：宿主信任检查 403 客户端分流判据', () => {
  it('真拒绝文案判 rejected 且不误判 unavailable', () => {
    assert.equal(isHostTrustRejection(MSG_HOST_REJECTED), true)
    assert.equal(isHostTrustDelegationUnavailable(MSG_HOST_REJECTED), false, '真拒绝不得落入「修宿主版本」分支')
  })

  it('委派 fail-closed 文案判 unavailable 且不误判 rejected', () => {
    assert.equal(isHostTrustDelegationUnavailable(MSG_DELEGATION_UNAVAILABLE), true)
    assert.equal(isHostTrustRejection(MSG_DELEGATION_UNAVAILABLE), false, '委派不可用不得误导用户改访问配置')
  })

  it('非字符串与普通错误零误判（err 为 Error.message 串或 null）', () => {
    for (const v of [null, undefined, '', 'API 403', '只接受 POST', 403]) {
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

describe('issue #86：服务端文案源锚（core/host-api.ts 两分支 throw 判据耦合）', () => {
  const hostApiSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/core/host-api.ts'), 'utf8')

  it('真拒绝 throw 仍含「不可信 Host/Origin」判据子串（漂移即客户端分流失效）', () => {
    assert.ok(hostApiSrc.includes(MSG_HOST_REJECTED), 'core/host-api.ts 真拒绝文案漂移：须同步 market-state.js 判据与本测试字面量')
  })

  it('委派 fail-closed 常量文案仍含「宿主信任检查服务不可用」判据子串', () => {
    assert.ok(hostApiSrc.includes(MSG_DELEGATION_UNAVAILABLE), 'core/host-api.ts 委派不可用文案漂移：须同步 market-state.js 判据与本测试字面量')
  })
})
