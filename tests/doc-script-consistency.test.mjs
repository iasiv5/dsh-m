// retro 2026-11-30 第 5 项：文档与 package.json 脚本的一致性守卫。
// 漂移案例（同日实录）：AGENTS 写「npm test 不含 lint」，而 package.json 的 test 脚本早已包含 lint——
// 文档过时后，实现者会据此多跑一轮或误判门禁。守卫两条：
//   1. 文档里出现的 `npm run <name>` 必须是 package.json 的脚本名（改名/删脚本即红）；
//   2. AGENTS 必须声明 `npm test` 的定义（「`npm test` = `…`」），且与 package.json 的 test 脚本逐字一致（空白归一后）。
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const scripts = Object.keys(pkg.scripts ?? {})
const DOCS = ['AGENTS.md', 'docs/CODING-STANDARDS.md', 'README.md', 'README.en.md', 'SECURITY_MODEL.md']
const norm = (s) => s.replace(/\s+/g, ' ').trim()

describe('文档与 package.json 脚本一致（retro 2026-11-30 第 5 项）', () => {
  it('文档中出现的 npm run <name> 均为 package.json 的脚本名', () => {
    const unknown = []
    for (const doc of DOCS) {
      const text = readFileSync(join(root, doc), 'utf8')
      for (const m of text.matchAll(/npm run ([A-Za-z0-9:_-]+)/g)) {
        if (!scripts.includes(m[1])) unknown.push(`${doc}: npm run ${m[1]}`)
      }
    }
    assert.deepEqual(unknown, [], '文档引用了不存在的脚本（改名或删除后须同步文档）')
  })

  it('AGENTS 声明 npm test 的定义，且与 package.json 的 test 脚本一致', () => {
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
    const m = agents.match(/`npm test` = `([^`]+)`/)
    assert.ok(m, 'AGENTS.md 须以「`npm test` = `…`」声明 npm test 的定义（守卫的前提，不得删去）')
    assert.equal(norm(m[1]), norm(pkg.scripts.test), 'AGENTS 声明的 npm test 与 package.json 不一致')
  })
})
