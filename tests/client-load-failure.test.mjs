/**
 * issue #86：/dshm 被宿主栅栏拒绝时的加载失败自诊断（classifyLoadError 闭集 + 三页接线锚）。
 * 物理事实：①闭集七值（code）——指引键 loadfail.<code>；②判据优先级：结构化 code →
 * 文案闭集（覆盖调用方 String() 化后只剩文本的形态）；③指引键双字典在场（i18n 配对）。
 * 接线锚（market/installed/settings 三页 + styles）按 client-filter-outside-close 同款
 * readFileSync 全文出现次数语义——红灯语义是「接线/文本变了」。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyLoadError, CODE_SET } from '../src/client/load-failure.js'
import { ZH, EN } from '../src/client/i18n.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const count = (src, needle) => src.split(needle).length - 1

const GUIDANCE_KEYS = [
  'loadfail.delegation-unavailable',
  'loadfail.framework-trust',
  'loadfail.framework-auth',
  'loadfail.framework-auth-unavailable',
  'loadfail.host-trust',
  'loadfail.host-auth',
  'loadfail.unknown',
]

describe('classifyLoadError：闭集与分类映射', () => {
  it('闭集恰为七值（新增分类须同步闭集与指引键）', () => {
    assert.deepEqual([...CODE_SET].sort(), [
      'delegation-unavailable',
      'framework-auth',
      'framework-auth-unavailable',
      'framework-trust',
      'host-auth',
      'host-trust',
      'unknown',
    ])
  })

  it('结构化 code：trust-delegation-unavailable → delegation-unavailable（Error 与纯对象双形态）', () => {
    assert.deepEqual(classifyLoadError(new Error('请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）')), {
      code: 'delegation-unavailable',
      guidanceKey: 'loadfail.delegation-unavailable',
    })
    assert.deepEqual(classifyLoadError({ code: 'trust-delegation-unavailable', message: 'x', status: 403 }), {
      code: 'delegation-unavailable',
      guidanceKey: 'loadfail.delegation-unavailable',
    })
  })

  it('dsh-m 文案闭集：委派 fail-closed 专用文案与真拒绝文案分流（字面量钉死）', () => {
    assert.equal(classifyLoadError('请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）').code, 'delegation-unavailable')
    assert.equal(classifyLoadError('请求未通过宿主信任检查（不可信 Host/Origin 或跨站）').code, 'host-trust')
    assert.equal(classifyLoadError('请求未通过宿主认证（未登录或凭据无效）').code, 'host-auth')
  })

  it('宿主框架闭集原文：forbidden / unauthorized / authentication unavailable（trim 容错）', () => {
    assert.equal(classifyLoadError('forbidden').code, 'framework-trust')
    assert.equal(classifyLoadError('  unauthorized\n').code, 'framework-auth')
    assert.equal(classifyLoadError('authentication unavailable').code, 'framework-auth-unavailable')
    assert.equal(classifyLoadError(new Error('forbidden')).code, 'framework-trust')
  })

  it('未知失败一律 unknown：空串/null/undefined/网络错/非闭集 code 不猜测成因', () => {
    for (const e of ['', 'network down', null, undefined, {}, new Error('boom'), { code: 'other-code' }]) {
      assert.deepEqual(classifyLoadError(e), { code: 'unknown', guidanceKey: 'loadfail.unknown' }, `input=${JSON.stringify(e)}`)
    }
  })

  it('指引键恒为 loadfail.<code>（七值全覆盖映射）', () => {
    const cases = [
      ['请求未通过宿主信任检查（不可信 Host/Origin 或跨站）', 'host-trust'],
      ['请求未通过宿主认证（未登录或凭据无效）', 'host-auth'],
      ['forbidden', 'framework-trust'],
      ['unauthorized', 'framework-auth'],
      ['authentication unavailable', 'framework-auth-unavailable'],
      ['请求未通过宿主信任检查（宿主信任检查服务不可用，已按 fail-closed 全拒）', 'delegation-unavailable'],
      ['whatever', 'unknown'],
    ]
    for (const [input, code] of cases) {
      assert.equal(classifyLoadError(input).guidanceKey, `loadfail.${code}`, `input=${input}`)
    }
  })
})

describe('指引键双字典在场（issue #86 自诊断文案不裸键）', () => {
  it('七个 loadfail.* 键在 ZH 与 EN 均定义', () => {
    for (const key of GUIDANCE_KEYS) {
      assert.equal(typeof ZH[key], 'string', `ZH 缺键 ${key}`)
      assert.equal(typeof EN[key], 'string', `EN 缺键 ${key}`)
      assert.ok(ZH[key].length > 0 && EN[key].length > 0, `${key} 文案为空`)
    }
  })
})

describe('三页接线锚（classifyLoadError + dshm-err-guide 落地）', () => {
  it('market-tab：分类接线 + 指引块 + 重试出口', () => {
    const src = read('src/client/market-tab.jsx')
    assert.equal(count(src, 'classifyLoadError'), 2, 'import + 调用各一次')
    assert.equal(count(src, 'dshm-err-guide'), 1, '指引块渲染一次')
    assert.ok(src.includes('loadFail.guidanceKey'), '指引键取自分类结果')
  })

  it('installed-tab：分类接线 + 指引块 + 就地重试（此前仅裸错误行）', () => {
    const src = read('src/client/installed-tab.jsx')
    assert.equal(count(src, 'classifyLoadError'), 2, 'import + 调用各一次')
    assert.equal(count(src, 'dshm-err-guide'), 1, '指引块渲染一次')
    assert.ok(src.includes('reload(false)'), '就地重试出口')
  })

  it('settings-tab：此前吞错（整页「—」）现补自诊断块', () => {
    const src = read('src/client/settings-tab.jsx')
    assert.equal(count(src, 'classifyLoadError'), 2, 'import + 调用各一次')
    assert.equal(count(src, 'dshm-err-guide'), 1, '指引块渲染一次')
    assert.ok(src.includes('cfgState.error || reg.error'), 'reg/cfg 双数据源错误取位')
  })

  it('styles：dshm-err-guide 类规则在场', () => {
    const src = read('src/client/styles.js')
    assert.equal(count(src, '.dshm-err-guide{'), 1, '指引行样式规则一次')
  })
})
