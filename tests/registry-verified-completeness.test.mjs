/**
 * verified 完整性对照纯函数测试（retro 2026-12-16 #6）：
 * sba README 白名单行 ↔ registry verified 差集报告（缺收/多收/skip 三态）。
 * 运行：node --test tests/registry-verified-completeness.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { whitelistVersionsFromReadme, verifiedCompleteness, checkVerifiedCompleteness } from '../scripts/registry-verified-completeness.mjs'

const README = `# title
| 版本对 | profile | 备注 |
| --- | --- | --- |
| \`0.2.1-rc.1\` + \`0.2.1-rc.1\` | \`carrier-neutral-v4\` | ✅ active |
| \`0.3.0-rc.2\` + \`0.3.0-rc.2\` | \`carrier-neutral-v5\` | ✅ active |
| \`0.3.0-rc.3\` + \`0.3.0-rc.3\` | \`carrier-neutral-v5\` | ✅ active |
`

test('whitelistVersionsFromReadme 按 README pair 行提取、去重保序', () => {
  assert.deepEqual(whitelistVersionsFromReadme(README), ['0.2.1-rc.1', '0.3.0-rc.2', '0.3.0-rc.3'])
  assert.deepEqual(whitelistVersionsFromReadme(''), [])
  assert.deepEqual(whitelistVersionsFromReadme(null), [])
})

test('verifiedCompleteness 报缺收与多收', () => {
  const { missing, extra } = verifiedCompleteness(['0.3.0-rc.2', '0.3.0-rc.3', '9.9.9-bad'], ['0.2.1-rc.1', '0.3.0-rc.2', '0.3.0-rc.3'])
  assert.deepEqual(missing, ['0.2.1-rc.1'])
  assert.deepEqual(extra, ['9.9.9-bad'])
  assert.deepEqual(verifiedCompleteness(['0.3.0-rc.2'], ['0.3.0-rc.2']), { missing: [], extra: [] })
})

test('checkVerifiedCompleteness 无 verified / 无 github / 拉取失败 / 无 pair 行均 skip', async () => {
  assert.deepEqual((await checkVerifiedCompleteness({ github: 'a/b' })).skip, '无 verified 数组')
  assert.deepEqual((await checkVerifiedCompleteness({ verified: ['0.3.0-rc.2'] })).skip, '无 github 字段，白名单无权威源')
  const fail = await checkVerifiedCompleteness({ verified: ['0.3.0-rc.2'], github: 'a/b' }, { fetchText: async () => { throw new Error('HTTP 503') } })
  assert.match(fail.skip, /HTTP 503/)
  const noTable = await checkVerifiedCompleteness({ verified: ['0.3.0-rc.2'], github: 'a/b' }, { fetchText: async () => '# no table\n' })
  assert.match(noTable.skip, /未解析到白名单/)
})

test('checkVerifiedCompleteness 正常路径报缺收', async () => {
  const result = await checkVerifiedCompleteness(
    { verified: ['0.3.0-rc.2', '0.3.0-rc.3'], github: 'iasiv5/dsh-skip-browser-auth' },
    { fetchText: async () => README },
  )
  assert.deepEqual(result, { missing: ['0.2.1-rc.1'], extra: [] })
})
