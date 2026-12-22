#!/usr/bin/env node
/**
 * 发布编排（0.10.7；0.12.29 起全量门禁由本脚本代跑，不再依赖人工前置）：一条命令收尾，消灭手搓八步的机械错误面
 * （0.10.2–0.10.6 五轮发布实录：tag 重钉舞步、日志文件险些入库、推错分支、网络断连手搓重试）。
 *
 * 前置（人工部分）：版本三处已 bump（031）、CHANGELOG 双语顶条已写。全量门禁由本脚本代跑（typecheck + npm test，fail-closed，先于任何远端变更；retro 2026-11-30 第 1 项）。
 * 步骤：lock 三处同步（不一致时自动同步，并要求纳入发版提交）→ 干净树检查 → lint → typecheck + npm test（全量）→ push 预检（fetch + 快进判定）→ tag 重钉 HEAD（幂等）→ check-release 门禁（版本三处/双语顶条/tag=HEAD/发布物断言/实测条目 sha；DSHM_RELEASE=1 时 tag 缺失即失败）
 *       → push main（HEAD:main——主检出行为不变，基于 origin/main 的临时 worktree 亦可直跑本脚本；3 次退避重试）→ push tag（同）→ 打印轮询与 sync 指引（018：绿 ≠ 已上架）。
 * 任一步失败 exit 1（push 幂等可重跑；tag 已重钉则按门禁口径处理）。
 */
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lockVersionMismatch } from './release-lock.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const run = (cmd, tries = 1, env = undefined) => {
  for (let i = 1; i <= tries; i++) {
    try {
      console.log(`+ ${cmd}${tries > 1 ? `（第 ${i} 次）` : ''}`)
      return execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) }).trim()
    } catch (err) {
      if (i === tries) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000) // 5s 退避（跨平台；原 `ping -n` 为 Windows 专供，Linux 重试路径必炸——2026-10-26 retro）
    }
  }
}

// lock 三处同步（retro 2026-11-01；0.11.8 实录：lock 未同步致 CI 门禁红）：不一致则自动同步，
// 并要求把 package-lock.json 纳入发版提交——避免在版本不一致或脏树上打 tag
{
  const pkgJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lockJson = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const mismatch = lockVersionMismatch(pkgJson, lockJson)
  if (mismatch) {
    console.log(`[lock] 版本三处不一致（${mismatch}），自动同步：npm install --package-lock-only --ignore-scripts`)
    // 0.12.2 发版实录：npm 11.19 EALLOWSCRIPTS 一过性（~/.npmrc allow-scripts 触发 policy 检查），
    // release 内失败、同命令手动重跑即过——lock 同步是发版最贵失败点，吃 5s 退避重试
    run('npm install --package-lock-only --ignore-scripts', 3)
    const after = lockVersionMismatch(pkgJson, JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')))
    if (after) throw new Error(`lock 同步后仍不一致：${after}`)
    if (run('git status --porcelain -- package-lock.json') !== '') {
      throw new Error('已同步 package-lock.json 的版本号，请先把它纳入发版提交（git add package-lock.json && git commit）后重跑 release')
    }
  }
}

const status = run('git status --porcelain')
if (status !== '') throw new Error(`工作树不干净，先提交或清理：\n${status}`)

// [lint] 快速门禁（0.12.26 实录：publish workflow Gate 的 eslint 在本地逃逸——定向
// `node --test tests/...` 不含 npm test 的 lint 前置；本地先红省一轮 CI + tag 重钉重发）
console.log('[lint] npm run lint（eslint tests src，~2s）……')
run('npm run lint')

// [test] 全量门禁（retro 2026-11-30 第 1 项）：publish 工作流的 Gate 在 tag 推送之后才跑，红了远端已有 tag，
// 恢复只能重推 tag。这里在任何远端变更之前 fail-closed；输出直接透传（约 5 分钟，便于观察进度）。
console.log('[test] npm run typecheck && npm test（全量；红即中止，远端尚未变更）……')
execSync('npm run typecheck', { cwd: root, stdio: 'inherit' })
execSync('npm test', { cwd: root, stdio: 'inherit' })

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
console.log('[0] push 预检：fetch + 快进判定（retro 2026-10-31：远端漂移此前要烧完整 tag 舞步才失败）……')
run('git fetch origin main')
try {
  execSync('git merge-base --is-ancestor origin/main HEAD', { cwd: root, stdio: 'ignore' })
} catch {
  throw new Error('origin/main 有本地没有的提交（非快进）——先 `git pull --rebase origin main` 重验后再发')
}
run(`git tag -f v${version}`) // 幂等重钉：发布前多笔增量提交后 tag 始终落最终 HEAD
run('npm run check-release', 1, { DSHM_RELEASE: '1' }) // 门禁（含 tag=HEAD）；失败直接抛，中止发布
// refspec 用 HEAD:main 而非裸 main：推当前 HEAD 到 origin/main，与「哪个分支被检出」无关——
// 主检出（HEAD=main）行为不变；临时 worktree（任意分支基于 origin/main）直跑时推的是发版提交
// （2026-12-22 0.13.4 发版实录：worktree 里裸 main 推的是主检出的旧 main，发版提交根本没上去）
run('git push origin HEAD:main', 3)
run(`git push origin v${version}`, 3)

console.log(`\n✓ v${version} 已推送。`)
console.log('下一步（018：绿 ≠ 已上架）：')
console.log('  1. gh run list --repo iasiv5/dsh-m → 等 Publish to npm 绿')
console.log(`  2. 轮询 https://registry.npmjs.org/dsh-m 出现 ${version}`)
console.log('  3. PUT https://registry-direct.npmmirror.com/dsh-m/sync?sync_upstream=true → 轮询镜像')
