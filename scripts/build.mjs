// dsh-m build: tsc (host/core) + esbuild (client, wrapped in __ModuleLoader__.load)
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url)) + '/..'
const lib = join(root, 'lib')

function step(name) {
  console.log(`[dsh-m] build: ${name}`)
}

// 0) clean
rmSync(lib, { recursive: true, force: true })
mkdirSync(lib, { recursive: true })

// 1) host + core + cli: tsc
// Windows 兼容：node_modules/.bin/tsc 是 POSIX sh shim，spawnSync 直接执行会 ENOENT；
// 改用当前 Node 直跑 typescript 的 JS 入口，三平台一致。
step('tsc (host/core/cli)')
execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], {
  cwd: root,
  stdio: 'inherit',
})

// bin 产物确保 shebang（tsc 会保留源码 shebang，此处兜底）
const cliPath = join(lib, 'cli.js')
let cliSrc = readFileSync(cliPath, 'utf8')
if (!cliSrc.startsWith('#!')) {
  writeFileSync(cliPath, '#!/usr/bin/env node\n' + cliSrc)
}

// 2) client: esbuild → CJS bundle with react/react-dom external (resolved via
//    the module-loader's `require` inside the factory), wrapped like skillhub.
step('esbuild (client)')
await build({
  entryPoints: [join(root, 'src/client/main.jsx')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'transform',
  jsxFactory: 'h',
  external: ['react', 'react-dom'],
  legalComments: 'none',
  minify: false,
  // 入口无 export，返回值由 footer 的 `return { inject, apply }` 提供；
  // esbuild 看不到 footer，会把顶层声明当未使用摇掉，必须关掉 tree-shaking。
  treeShaking: false,
  outfile: join(lib, 'client.js'),
  banner: {
    js: [
      'window.__ModuleLoader__.load({',
      '  id: "dsh-m",',
      '  factory: (require) => {',
    ].join('\n'),
  },
  footer: {
    js: ['    return { inject, apply };', '  },', '});', ''].join('\n'),
  },
})

// 2.5) host 侧 vendor：undici 内联进 lib/core/httpx.js（issue #108）。
// profile pnpm（nodeLinker: hoisted）把插件 dependencies 提升进共享树；undici 的精确 pin
// 会与宿主/邻居插件竞争同一根槽位，换版事务后 request.js 局部重求值重写共享 webidl 模块的
// is.Request 断言（#state in arg，私有字段随类求值换代），存活中的旧 Request 在 abort 链
// brandCheck 处失败 → 未捕获异常 → 宿主崩溃（issue #108：五帧栈 undici 8.13.0 逐帧对上 +
// 等价探针复现）。undici 自 0.13.3 移出 dependencies（devDependencies 供类型与测试），
// 构建期内联进唯一消费方 httpx 的产物——发布包零 undici 运行时依赖，不再参与任何
// profile 槽位竞争。守卫与变异登记：tests/package-hygiene.test.mjs + mutants.json
// （undici-dep-restored / httpx-bypass-bundle）。
step('esbuild (vendor undici → lib/core/httpx.js)')
await bundleHttpxVendor()

async function bundleHttpxVendor() {
  await build({
    entryPoints: [join(root, 'lib/core/httpx.js')],
    // 入口与产物同路径（bundle 原地内联）：esbuild 默认拒绝覆写输入文件，显式放行
    allowOverwrite: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    legalComments: 'none',
    minify: false,
    outfile: join(lib, 'core/httpx.js'),
    banner: {
      // esbuild ESM 产物内 CJS 互操作：undici（CJS）对 node: 内置模块的 require 会被
      // 包成 __require 垫片，而 ESM 域内没有裸 require —— 注入 createRequire 补齐
      // （标准姿势；无此垫片加载即抛 Dynamic require of "node:assert" is not supported）。
      js: [
        "import { createRequire as __cjsCreateRequire } from 'node:module'",
        'const require = __cjsCreateRequire(import.meta.url)',
      ].join('\n'),
    },
  })
}

// 3) sanity checks
step('verify')
for (const f of ['host.js', 'client.js', 'cli.js']) {
  const p = join(lib, f)
  statSync(p)
}
const client = readFileSync(join(lib, 'client.js'), 'utf8')
if (!client.startsWith('window.__ModuleLoader__.load({')) {
  throw new Error('client.js is not wrapped in __ModuleLoader__.load')
}
if (!/return \{ inject, apply \};\s*\}\s*,\s*\}\);?\s*$/.test(client)) {
  throw new Error('client.js factory does not return { inject, apply }')
}
for (const marker of ['dshm-overlay', 'MarketPanel', 'InstalledTab', 'SettingsTab', 'RestartBanner']) {
  if (!client.includes(marker)) throw new Error(`client.js 缺少组件标记: ${marker}（tree-shaking 可能未关闭）`)
}
writeFileSync(join(lib, '.keep'), '')
console.log('[dsh-m] build ok: lib/host.js + lib/client.js')
