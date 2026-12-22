// retro 2026-11-30 第 1 项：发版脚本必须在任何远端变更（tag、push）之前代跑全量门禁，fail-closed。
// 源结构锚（scripts/release.mjs 是发版编排的唯一产地）；量化断言一律 needle 全文出现次数语义。
// 红绿验证：变异工作树删除 `execSync('npm test', …)` 或把门禁挪到 push 之后，本套件须红
// （由 scripts/mutate.mjs 清单 release-gate-test 自动覆盖，见 CODING-STANDARDS 评审检查单）。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = readFileSync(join(root, 'scripts', 'release.mjs'), 'utf8')
const count = (needle) => src.split(needle).length - 1
const at = (needle) => src.indexOf(needle)

describe('release.mjs：全量门禁代跑且先于远端变更（retro 2026-11-30 第 1 项）', () => {
  it("全量门禁 execSync('npm test', …) 恰好出现一次", () => {
    assert.equal(count("execSync('npm test', "), 1, '门禁必须存在且唯一')
  })

  it("typecheck 门禁 execSync('npm run typecheck', …) 恰好出现一次", () => {
    assert.equal(count("execSync('npm run typecheck', "), 1, 'typecheck 门禁必须存在且唯一')
  })

  it('顺序：lint → typecheck → npm test → tag 重钉 → push（全部远端变更之前）', () => {
    const lint = at("run('npm run lint')")
    const typecheck = at("execSync('npm run typecheck', ")
    const test = at("execSync('npm test', ")
    const tag = at('run(`git tag -f v')
    const pushMain = at("run('git push origin HEAD:main'")
    assert.ok(lint >= 0 && typecheck >= 0 && test >= 0 && tag >= 0 && pushMain >= 0, '锚点均须存在')
    assert.ok(lint < typecheck, 'lint 先于 typecheck')
    assert.ok(typecheck < test, 'typecheck 先于 npm test')
    assert.ok(test < tag, '全量门禁先于 tag 重钉（远端 tag 不得在测试未绿时产生）')
    assert.ok(test < pushMain, '全量门禁先于推送 main')
  })

  it("check-release 以 DSHM_RELEASE=1 调用（发版路径要求 tag 已存在）", () => {
    assert.equal(count("run('npm run check-release', 1, { DSHM_RELEASE: '1' })"), 1)
  })

  it('全量门禁失败即中止：execSync 同步抛错，不得以 try/catch 吞掉', () => {
    assert.equal(count("try { execSync('npm test'"), 0, '门禁不得被 try 包住')
  })
})
