/**
 * compat-check 契约（plan Task 6）：
 * - workspace:^/~/ * 视为运行时版本（rc.2 上全部通过）；
 * - ^0.1.5 vs 0.1.7-rc.2：includePrerelease 命中（0.1.7-rc.2 满足 ^0.1.5）；
 * - 精确 '0.1.5' vs 0.1.7-rc.2 不满足；'~0.1.5' 同样不满足（minor 锁定）；
 * - 非 @deepseek-ai/dsh* 键忽略；空 range 不满足；
 * - runtimeVersion null → precheck 放行（不拦）；
 * - registry 参数透传 npmVersion（预检跟随元数据源）。
 * 运行：npm run build && node --test tests/compat-check.test.mjs tests/dsh-version.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { evaluateDshCompat, evaluatePeers, IncompatibleError, precheckNpmCompat } from '../lib/core/compat-check.js'

describe('evaluatePeers：官方语义移植', () => {
  it('workspace 三形态视为运行时版本 → 满足', () => {
    for (const spec of ['workspace:^', 'workspace:~', 'workspace:*']) {
      assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh': spec }, '0.1.7-rc.2'), {}, spec)
    }
  })

  it('^0.1.5 vs 0.1.7-rc.2 → includePrerelease 命中（兼容）', () => {
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh-tools': '^0.1.5' }, '0.1.7-rc.2'), {})
  })

  it('精确 0.1.5 / <=0.1.6 vs 0.1.7-rc.2 → 不满足', () => {
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh-tools': '0.1.5' }, '0.1.7-rc.2'), {
      '@deepseek-ai/dsh-tools': '0.1.5',
    })
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh-tools': '<=0.1.6' }, '0.1.7-rc.2'), {
      '@deepseek-ai/dsh-tools': '<=0.1.6',
    })
  })

  it('~0.1.5 vs 0.1.7-rc.2 → 满足（semver 语义：prerelease 在 0.1.x 区间内，官方同判）', () => {
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh-tools': '~0.1.5' }, '0.1.7-rc.2'), {})
  })

  it('peer 升高方向（^0.2.0）vs 0.1.7 → 不满足', () => {
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh': '^0.2.0' }, '0.1.7-rc.2'), {
      '@deepseek-ai/dsh': '^0.2.0',
    })
  })

  it('非 @deepseek-ai/dsh* 键忽略（react/cordis 等不检）', () => {
    assert.deepEqual(
      evaluatePeers({ react: '^18.0.0', '@deepseek-ai/cordis': '^4.0.0', '@other/dsh-x': '*' }, '0.1.7-rc.2'),
      {},
    )
  })

  it('空 range 不满足', () => {
    assert.deepEqual(evaluatePeers({ '@deepseek-ai/dsh-tools': '' }, '0.1.7-rc.2'), {
      '@deepseek-ai/dsh-tools': '',
    })
  })

  it('裸名 @deepseek-ai/dsh 与前缀族都在检查范围', () => {
    const failing = evaluatePeers({ '@deepseek-ai/dsh': '^9.0.0', '@deepseek-ai/dsh-hmr': '^9.0.0' }, '0.1.7-rc.2')
    assert.deepEqual(Object.keys(failing).sort(), ['@deepseek-ai/dsh', '@deepseek-ai/dsh-hmr'])
  })
})

describe('IncompatibleError', () => {
  it('携带结构化 issue 且 message 可读', () => {
    const issue = { pkg: 'demo', version: '1.0.0', runtimeVersion: '0.1.7-rc.2', peers: { '@deepseek-ai/dsh': '^9' } }
    const err = new IncompatibleError(issue)
    assert.equal(err.issue.pkg, 'demo')
    assert.equal(err.message.includes('demo@1.0.0'), true)
    assert.equal(err.message.includes('0.1.7-rc.2'), true)
  })
})

describe('precheckNpmCompat', () => {
  const stubMeta = (peers) => async (pkg, version) => ({ version, peers })

  it('runtimeVersion null → 放行（不拦，不触达元数据）', async () => {
    let touched = false
    const result = await precheckNpmCompat('demo-pkg', '1.0.0', {
      timeoutMs: 1,
      runtimeVersion: null,
      fetchVersion: async () => {
        touched = true
        return { version: '1.0.0', peers: {} }
      },
    })
    assert.equal(result, null)
    assert.equal(touched, false)
  })

  it('peers 全满足 → null', async () => {
    const result = await precheckNpmCompat('demo-pkg', '1.0.0', {
      timeoutMs: 1,
      runtimeVersion: '0.1.7-rc.2',
      fetchVersion: stubMeta({ '@deepseek-ai/dsh-tools': '^0.1.5', react: '^18' }),
    })
    assert.equal(result, null)
  })

  it('不满足 → CompatIssue（含 runtimeVersion 与 failing peers）', async () => {
    const result = await precheckNpmCompat('demo-pkg', '2.0.0', {
      timeoutMs: 1,
      runtimeVersion: '0.1.7-rc.2',
      fetchVersion: stubMeta({ '@deepseek-ai/dsh': '<=0.1.6' }),
    })
    assert.deepEqual(result, {
      pkg: 'demo-pkg',
      version: '2.0.0',
      runtimeVersion: '0.1.7-rc.2',
      peers: { '@deepseek-ai/dsh': '<=0.1.6' },
    })
  })
})

// ---------- issue #126：engines.dsh 参与判定（官方 engines-else-peers 口径） ----------
// 案例元数据 = npm 真实响应核对（2026-12-27 npm view，亲核）：
// dsh-brief-sidebar@0.9.90/0.9.89 engines.dsh 均为 ">=0.1.0-rc.2 <0.4.0-0"（两版相同 →
// 官方对回装旧版同样拒绝）；dsh-connect-trae@4.20.2/4.20.1 无 engines.dsh、8 个
// @deepseek-ai/dsh-* peers 均为 ">=0.1.7-rc.1 <0.4.0-0"（两版相同）。
describe('evaluateDshCompat：官方 engines-else-peers 口径（issue #126）', () => {
  const BRIEF_ENGINES = { dsh: '>=0.1.0-rc.2 <0.4.0-0', node: '>=20' }
  const BRIEF_PEERS = {
    react: '^18.2.0 || ^19.0.0',
    'dsh-better-sidebar': '>=0.18.1',
    '@deepseek-ai/cordis': '^4.0.2 || ^4.0.4',
    '@deepseek-ai/dsh-client-locale': '>=0.1.0-rc.2 <0.4.0-0',
    '@deepseek-ai/dsh-system-prompt': '>=0.1.0-rc.2 <0.4.0-0',
  }
  const TRAE_PEERS = {
    react: '^18.2.0 || ^19.3.1',
    'react-dom': '^18.2.0 || ^19.3.1',
    '@deepseek-ai/cordis': '>=4.0.4 <5.0.0',
    '@deepseek-ai/dsh-llm': '>=0.1.7-rc.1 <0.4.0-0',
    '@earendil-works/pi-ai': '>=0.85.1 <2.0.0',
    '@deepseek-ai/schemastery': '>=3.18.4 <4.0.0',
    '@deepseek-ai/dsh-settings': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-llm-pi-ai': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-attachment': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-home-paths': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-atomic-write': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-host-webserver': '>=0.1.7-rc.1 <0.4.0-0',
    '@deepseek-ai/dsh-client-ui-primitives': '>=0.1.7-rc.1 <0.4.0-0',
  }

  it('engines.dsh-only 不兼容（dsh-brief-sidebar@0.9.90 案例）：0.4.0-alpha.1 / 0.4.0-rc.1 均被拒', () => {
    assert.deepEqual(evaluateDshCompat({ engines: BRIEF_ENGINES, peers: BRIEF_PEERS }, '0.4.0-alpha.1'), {
      'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0',
    })
    assert.deepEqual(evaluateDshCompat({ engines: BRIEF_ENGINES, peers: BRIEF_PEERS }, '0.4.0-rc.1'), {
      'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0',
    })
  })

  it('engines 在场时它单独决定：满足 → 兼容，即使 peers 同样不满足（官方忽略 peers）', () => {
    // 0.3.9 满足 engines；此时 peers 的 <0.4.0-0 上界对 0.3.9 全部满足——换一个必然不满足的
    // peers 组合验证「peers 被忽略」：engines 命中即空返回，不进 peers 检查
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: '>=0.1.0' }, peers: { '@deepseek-ai/dsh-llm': '^9.0.0' } }, '0.4.0-alpha.1'), {})
  })

  it('peers-only 不兼容（dsh-connect-trae@4.20.2 案例）：8 个 dsh peers 逐条报出', () => {
    const unmet = evaluateDshCompat({ engines: { node: '^22.19.0 || >=24.0.0' }, peers: TRAE_PEERS }, '0.4.0-alpha.1')
    assert.deepEqual(Object.keys(unmet).sort(), [
      '@deepseek-ai/dsh-atomic-write', '@deepseek-ai/dsh-attachment', '@deepseek-ai/dsh-client-ui-primitives',
      '@deepseek-ai/dsh-home-paths', '@deepseek-ai/dsh-host-webserver', '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-llm-pi-ai', '@deepseek-ai/dsh-settings',
    ].sort())
    assert.deepEqual(unmet, {
      '@deepseek-ai/dsh-llm': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-settings': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-llm-pi-ai': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-attachment': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-home-paths': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-atomic-write': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-host-webserver': '>=0.1.7-rc.1 <0.4.0-0',
      '@deepseek-ai/dsh-client-ui-primitives': '>=0.1.7-rc.1 <0.4.0-0',
    })
  })

  it('上游放宽后自动恢复兼容（期望 2 的判定侧）：范围放宽为接受 0.4.x → 空 unmet', () => {
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: '>=0.1.0-rc.2 <0.5.0-0' }, peers: BRIEF_PEERS }, '0.4.0-alpha.1'), {})
    const relaxed = Object.fromEntries(Object.entries(TRAE_PEERS).map(([k, v]) => [k, v.replace('<0.4.0-0', '<0.5.0-0')]))
    assert.deepEqual(evaluateDshCompat({ engines: {}, peers: relaxed }, '0.4.0-alpha.1'), {})
  })

  it('prerelease 排除实测锚：<0.4.0-0 上界对 0.3.9 满足、对 0.4.0 稳定版也不满足（semver 语义）', () => {
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: '>=0.1.0-rc.2 <0.4.0-0' } }, '0.3.9'), {})
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: '>=0.1.0-rc.2 <0.4.0-0' } }, '0.4.0'), { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' })
  })

  it('engines.dsh 空 range / workspace: 前缀 → 不满足（官方口径：workspace: engines.dsh unmet）', () => {
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: '' } }, '0.4.0-rc.1'), { 'engines.dsh': '' })
    assert.deepEqual(evaluateDshCompat({ engines: { dsh: 'workspace:*' } }, '0.4.0-rc.1'), { 'engines.dsh': 'workspace:*' })
  })

  it('engines.dsh 非字符串 → 抛错（官方 malformed 口径；读侧判定点自行 fail-open）', () => {
    assert.throws(() => evaluateDshCompat({ engines: { dsh: 42 } }, '0.4.0-rc.1'), /must be a string/)
  })
})

describe('precheckNpmCompat：engines 覆盖（issue #126 写路径）', () => {
  it('engines.dsh-only 不兼容 → CompatIssue（键 = engines.dsh；此前只检 peers 时此类漏拦）', async () => {
    const result = await precheckNpmCompat('dsh-brief-sidebar', '0.9.90', {
      timeoutMs: 1,
      runtimeVersion: '0.4.0-alpha.1',
      fetchVersion: async (pkg, version) => ({
        version,
        enginesDsh: '>=0.1.0-rc.2 <0.4.0-0',
        peers: { react: '^18.2.0 || ^19.0.0' },
      }),
    })
    assert.deepEqual(result, {
      pkg: 'dsh-brief-sidebar',
      version: '0.9.90',
      runtimeVersion: '0.4.0-alpha.1',
      peers: { 'engines.dsh': '>=0.1.0-rc.2 <0.4.0-0' },
    })
  })

  it('engines 满足且 peers 兼容 → null（上游放宽后恢复可升级）', async () => {
    const result = await precheckNpmCompat('demo-pkg', '1.0.0', {
      timeoutMs: 1,
      runtimeVersion: '0.4.0-rc.1',
      fetchVersion: async (pkg, version) => ({
        version,
        enginesDsh: '>=0.1.0-rc.2 <0.5.0-0',
        peers: { '@deepseek-ai/dsh-llm': '>=0.1.7-rc.1 <0.5.0-0' },
      }),
    })
    assert.equal(result, null)
  })
})
