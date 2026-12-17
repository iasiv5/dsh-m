/**
 * renderUpgrade × 生效判定三态（生效判定 T5 / 0.9.22）。
 * 运行：npm run build && node --test tests/tools-upgrade-message.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { renderUpgrade } from '../lib/tools.js'

const base = { pkg: 'x', version: '2.0.0', fromVersion: '1.0.0', buildApprovals: [], fallbackAllBuilds: false }

describe('renderUpgrade × 生效判定三态（0.9.22）', () => {
  it('client-only → 明示刷新生效且禁止询问 dshm_restart', () => {
    const text = renderUpgrade({ ...base, activation: 'client-only' })
    assert.match(text, /✅ x upgraded \(v1\.0\.0 → v2\.0\.0\)/)
    assert.match(text, /Client-only update: a page refresh applies it, no restart needed/)
    assert.match(text, /do not offer dshm_restart/)
  })

  it('unknown → 保守建议重启并询问', () => {
    const text = renderUpgrade({ ...base, activation: 'unknown' })
    assert.match(text, /Activation check incomplete \(network or parse failure\): a restart is recommended/)
    assert.match(text, /ask whether to dshm_restart/)
  })

  it('restart-required 与字段缺席 → 现状文案', () => {
    for (const activation of ['restart-required', undefined]) {
      const text = renderUpgrade({ ...base, activation })
      assert.match(text, /required to take effect — ask whether to dshm_restart/)
    }
  })

  it('guard 分支回归：不受 activation 影响', () => {
    const text = renderUpgrade({ pkg: 'x', guard: true, message: 'm', compensation: { status: 'rolled-back', note: 'n' }, restartSafe: false })
    assert.match(text, /⛔ Upgrade blocked by the post-install guard/)
    assert.match(text, /never say it "upgraded successfully"/)
    assert.doesNotMatch(text, /^✅/)
  })
})

describe('renderUpgrade × needsBuildApproval 未遂（issue #41）', () => {
  const blocked = { ok: false, needsBuildApproval: true, id: 'dsh-x', pkg: 'plug-a', spec: 'plug-a@1.2.3', pendingBuilds: ['plug-a@1.2.3', 'esbuild-dep'], message: '该插件需要执行构建脚本（plug-a@1.2.3）。确认后带同样的包名名单重试（approvedBuilds）；dsh-m 不做全量放行（ADR-0002 同语义）' }

  it('① 未遂 → ⛔ 升级未完成（名单/处理路径/目标版本），无 ✅ 无重启尾巴', () => {
    const text = renderUpgrade(blocked)
    assert.match(text, /^⛔ Upgrade incomplete: build script approval required/)
    assert.match(text, /Pending approval:/)
    assert.match(text, /- plug-a@1\.2\.3/)
    assert.match(text, /- esbuild-dep/)
    assert.match(text, /Target version: plug-a@1\.2\.3 \(not installed\)/)
    assert.match(text, /retry this tool/)
    assert.match(text, /official Settings → Plugins/)
    assert.match(text, /Current version unchanged/)
    assert.doesNotMatch(text, /^✅/)
    assert.ok(!text.includes('required to take effect') && !text.includes('ask whether to dshm_restart'), '未遂不得带成功臂重启尾巴（尾巴句式：required to take effect / ask whether to dshm_restart）')
  })

  it('② ok:false 兜底 → ⛔ 操作未完成，永不渲染成功', () => {
    const text = renderUpgrade({ ok: false, message: '未知形态' })
    assert.match(text, /⛔ Operation incomplete/)
    assert.match(text, /Never claim success to the user/)
    assert.doesNotMatch(text, /^✅/)
  })

  it('③ 臂序回归：guard 优先于未遂，双标志并存走守卫文案', () => {
    const text = renderUpgrade({ ok: false, guard: true, needsBuildApproval: true, message: 'm', compensation: { status: 'rolled-back', note: 'n' } })
    assert.match(text, /post-install guard/)
    assert.ok(!text.includes('build script approval required'), '双标志并存不得落入未遂臂')
  })
})
