// retro 2026-11-30 第 2 项：CHANGELOG「实测」条目须绑定被验证的提交（scripts/changelog-claims.mjs）。
// 纯函数单测：git 以注入桩代替，覆盖识别、跳过无关条目、非提交单词不误认、判定的全部分支。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { claimsFromBlock, shaClaimVerdict, RUNTIME_PATHS } from '../scripts/changelog-claims.mjs'

// 桩 git：commits 为已知提交全量 sha → 其祖先关系与改动文件表
function fakeGit({ commits = {}, ancestors = new Set(), changed = {} } = {}) {
  return (args) => {
    if (args[0] === 'rev-parse') {
      const spec = args[args.length - 1].replace(/\^\{commit\}$/, '')
      return commits[spec] ? { status: 0, stdout: `${commits[spec]}\n` } : { status: 1, stdout: '' }
    }
    if (args[0] === 'merge-base') {
      return { status: ancestors.has(args[2]) ? 0 : 1, stdout: '' }
    }
    if (args[0] === 'diff') {
      const range = args.find((a) => a.includes('..')) ?? ''
      return { status: 0, stdout: (changed[range] ?? []).join('\n') }
    }
    return { status: 1, stdout: '' }
  }
}

const FULL = '13b98fd0123456789abcdef0123456789abcdef0'
const ZH = '- **实测**：在本版本代码状态（打包自 `13b98fd`）上，于隔离宿主复跑 DSH `0.2.2-rc.5`、`0.2.0-rc.1`。'
const EN = '- **Verification**: on the code state packaged from `13b98fd`, the same change was re-run on isolated hosts.'

describe('claimsFromBlock：识别「实测」条目与 sha', () => {
  it('中英两种标记均被识别，且取到反引号内的 sha', () => {
    const git = fakeGit({ commits: { '13b98fd': FULL } })
    const claims = claimsFromBlock(['- **兼容性**：无关条目', ZH, EN], git)
    assert.equal(claims.length, 2)
    assert.equal(claims[0].sha, '13b98fd')
    assert.equal(claims[1].sha, '13b98fd')
  })

  it('非「实测」条目被忽略', () => {
    assert.deepEqual(claimsFromBlock(['- **兼容性**：`13b98fd`', '- **Tests**: `13b98fd`'], null), [])
  })

  it('反引号里非提交的十六进制单词被跳过，取第一个可解析为提交的 sha', () => {
    const git = fakeGit({ commits: { '13b98fd': FULL } })
    const line = '- **实测**：计数 `decade` 与提交 `13b98fd`'
    assert.equal(claimsFromBlock([line], git)[0].sha, '13b98fd')
  })

  it('无 sha 的实测条目 → sha 为 null（由判定环节报错）', () => {
    const git = fakeGit({})
    assert.equal(claimsFromBlock(['- **实测**：同一份改动，已验证'], git)[0].sha, null)
  })
})

describe('shaClaimVerdict：判定绑定是否成立', () => {
  it('无 sha → 不通过，提示写出 sha', () => {
    const v = shaClaimVerdict({ sha: null }, fakeGit({}))
    assert.equal(v.ok, false)
    assert.match(v.detail, /未写出被验证的提交/)
  })

  it('sha 不是提交 → 不通过', () => {
    const v = shaClaimVerdict({ sha: 'deadbee' }, fakeGit({}))
    assert.equal(v.ok, false)
    assert.match(v.detail, /不是本仓库的提交/)
  })

  it('sha 不是 HEAD 的祖先 → 不通过', () => {
    const v = shaClaimVerdict({ sha: '13b98fd' }, fakeGit({ commits: { '13b98fd': FULL } }))
    assert.equal(v.ok, false)
    assert.match(v.detail, /不是 HEAD 的祖先/)
  })

  it('祖先且之后运行时代码已变 → 不通过，列出文件', () => {
    const git = fakeGit({
      commits: { '13b98fd': FULL },
      ancestors: new Set([FULL]),
      changed: { [`${FULL}..HEAD`]: ['src/client/hooks.js'] },
    })
    const v = shaClaimVerdict({ sha: '13b98fd' }, git)
    assert.equal(v.ok, false)
    assert.match(v.detail, /运行时代码已变（src\/client\/hooks\.js）/)
  })

  it('祖先且之后运行时代码无改动 → 通过', () => {
    const git = fakeGit({
      commits: { '13b98fd': FULL },
      ancestors: new Set([FULL]),
      changed: { [`${FULL}..HEAD`]: [] },
    })
    const v = shaClaimVerdict({ sha: '13b98fd' }, git)
    assert.equal(v.ok, true)
    assert.match(v.detail, /绑定 13b98fd/)
  })

  it('运行时路径集合包含 src 与 host.js（发布面的代码）', () => {
    assert.ok(RUNTIME_PATHS.includes('src'))
    assert.ok(RUNTIME_PATHS.includes('host.js'))
  })
})
