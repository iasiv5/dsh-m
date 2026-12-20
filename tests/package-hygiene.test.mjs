/**
 * 依赖卫生守卫（issue #7 方案 3；issue #108 扩面）：`dependencies` 白名单恰为
 * semver+yaml——
 * - `@deepseek-ai/*` 会被 profile pnpm（nodeLinker: hoisted）提升到 profile 顶层
 *   node_modules，按「同名目录必赢」遮蔽应用自带核心包（官方 health 判危「遮蔽启动
 *   必需包」、启动壳拦重启；dsh-atomic-write@0.1.7-rc.2 遮蔽应用 0.2.1-rc.1 实案）。
 * - undici 等宿主/邻居插件共享的第三方包同样参与槽位竞争：换版事务后 request.js
 *   局部重求值重写共享 webidl 模块的 is.Request 断言（#state in arg），存活旧实例
 *   在 abort 链 brandCheck 处崩掉整个宿主（issue #108 实案：五帧栈 undici 8.13.0
 *   逐帧对上 + 等价探针复现）。白名单外一律拒绝——新增运行时依赖须显式改本守卫
 *   并登记变异过红。undici 已内联进 lib/core/httpx.js（build.mjs vendor pass），
 *   构建产物另设双断言（零裸引用 / 内联标记在场）。
 * peerDependencies 不受限——既有的 cordis/dsh-tools/schemastery peers 是兼容预检的
 * 载重结构（dshm_install 按它做安装前 peer 预检），且版本一致时 health 仅记「注意」。
 * devDependencies 不受限（不入发布面、不进 profile——undici@8.14.1 供类型与测试）。
 * 运行：node --test tests/package-hygiene.test.mjs
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, globSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

describe('package.json 依赖卫生（issue #7）', () => {
  it('dependencies 白名单恰为 semver+yaml（@deepseek-ai/* 遮蔽与 undici 换版共享槽位零容忍，issue #108）', () => {
    const keys = Object.keys(manifest.dependencies ?? {}).sort()
    assert.deepEqual(keys, ['semver', 'yaml'], `dependencies 白名单外出现依赖（found=${keys.join('、')}）`)
  })

  it('src/** 零 `@deepseek-ai/dsh-atomic-write` import（已 vendor 进 core/atomic-write.ts）', () => {
    const files = globSync(join(root, 'src', '**', '*.ts'))
    let hits = 0
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      hits += text.split(`from '@deepseek-ai/dsh-atomic-write'`).length - 1
      hits += text.split(`from "@deepseek-ai/dsh-atomic-write"`).length - 1
    }
    assert.equal(hits, 0, `src 内不得再 import @deepseek-ai/dsh-atomic-write（实测 ${hits} 处）`)
  })

  it('vendor 模块在位且导出齐（writeFileAtomic / withFileLock）', async () => {
    const mod = await import('../lib/core/atomic-write.js')
    assert.equal(typeof mod.writeFileAtomic, 'function')
    assert.equal(typeof mod.withFileLock, 'function')
    const source = readFileSync(join(root, 'src', 'core', 'atomic-write.ts'), 'utf8')
    assert.ok(source.includes('0.2.1-rc.1'), 'vendor 头必须锚定上游版本号（跟版 diff 依据）')
    assert.ok(source.includes('MIT'), 'vendor 头必须带上游许可证标注')
  })

  it('lib 构建产物零裸 undici 模块引用（vendor 内联判据，issue #108）', () => {
    const files = globSync(join(root, 'lib', '**', '*.js'))
    let hits = 0
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const needle of [`from 'undici'`, `from "undici"`, `require('undici')`, `require("undici")`]) {
        hits += text.split(needle).length - 1
      }
    }
    assert.equal(hits, 0, `lib 内不得残留裸 undici 引用（实测 ${hits} 处——vendor 内联未生效或被回退）`)
  })

  it('httpx bundle 内联 undici 标记在场（ASCII 锚，issue #108）', () => {
    const text = readFileSync(join(root, 'lib', 'core', 'httpx.js'), 'utf8')
    assert.ok(text.includes('Illegal invocation'), 'lib/core/httpx.js 缺内联 undici 标记（bundle 未生效或产物退化）')
  })
})
