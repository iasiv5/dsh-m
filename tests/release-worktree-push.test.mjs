// scripts/release.mjs push refspec 的 worktree 语义（2026-12-22 0.13.4 发版实录）。
// 实录：release.mjs 曾写死 `git push origin main`——在基于 origin/main 的临时 worktree（任意分支）
// 里直跑时推的是主检出的本地旧 main，发版提交根本没上远端。修复后 refspec 为 HEAD:main。
// 两臂：① 源结构锚钉住 refspec 形态不被回退；② tmp 夹具直测「worktree 里 push HEAD:main →
// 远端 main 前进、当前分支不动、主检出本地 main 不动」。夹具走 git 本地传输（tmp bare 仓），
// 零网络（git 子进程不在 offline-guard 拦截面：守卫只包 fetch / net.Socket.connect）。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'scripts', 'release.mjs'), 'utf8')
const count = (needle) => src.split(needle).length - 1

// 夹具身份只进逐条 -c，不落全局配置；gpgsign 显式关掉防宿主全局配置干扰
const IDENTITY = ['-c', 'user.name=dsh-m test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false']

describe('release.mjs push refspec：HEAD:main（worktree 语义，2026-12-22 0.13.4 实录）', () => {
  it("refspec 为 'git push origin HEAD:main'（恰好一次），不回退到裸 'git push origin main'", () => {
    assert.equal(count("run('git push origin HEAD:main'"), 1, 'push main 必须用 HEAD:main refspec')
    assert.equal(count("run('git push origin main'"), 0, '裸 main refspec 在 worktree 里推的是主检出的旧 main，不得回退')
  })

  it('夹具直测：worktree 里 push HEAD:main → 远端 main 前进；当前分支与主检出本地 main 均不动', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dshm-wt-push-'))
    const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).toString().trim()
    try {
      // seed 仓造初始提交 → 克隆为 bare 当远端 origin
      const seed = join(dir, 'seed')
      git(['init', '-b', 'main', seed], dir)
      writeFileSync(join(seed, 'seed.txt'), 'seed\n')
      git(['add', '.'], seed)
      git([...IDENTITY, 'commit', '-m', 'seed'], seed)
      const origin = join(dir, 'origin.git')
      git(['clone', '--bare', seed, origin], dir)

      // 主检出 work（main ≡ origin/main）→ 开临时 worktree wt（分支 fix/release-worktree-push 基于 origin/main）
      const work = join(dir, 'work')
      git(['clone', origin, work], dir)
      const mainBefore = git(['rev-parse', 'refs/heads/main'], work)
      const wt = join(dir, 'wt')
      git(['worktree', 'add', '-b', 'fix/release-worktree-push', wt, 'origin/main'], work)

      // worktree 里落一笔发版提交，执行 release.mjs 的 push 序列（HEAD:main + tag）
      writeFileSync(join(wt, 'release.txt'), 'bump\n')
      git(['add', '.'], wt)
      git([...IDENTITY, 'commit', '-m', 'chore(release): fixture bump'], wt)
      const wtHead = git(['rev-parse', 'HEAD'], wt)
      git(['push', 'origin', 'HEAD:main'], wt)
      git(['tag', '-f', 'v0.0.0-wt-fixtures'], wt)
      git(['push', 'origin', 'v0.0.0-wt-fixtures'], wt)

      assert.equal(git(['rev-parse', 'refs/heads/main'], origin), wtHead, '远端 main 前进到 worktree HEAD')
      assert.equal(git(['rev-parse', 'refs/heads/main'], work), mainBefore, '主检出的本地 main 不动')
      assert.equal(git(['symbolic-ref', 'HEAD'], wt), 'refs/heads/fix/release-worktree-push', 'worktree 当前分支不动')
      assert.equal(git(['rev-parse', 'refs/tags/v0.0.0-wt-fixtures'], origin), wtHead, 'tag 落 worktree HEAD')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
