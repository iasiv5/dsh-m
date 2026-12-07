/**
 * CHANGELOG「实测」条目绑定被验证的提交（retro 2026-11-30 第 2 项）。
 *
 * 约定：条目行以 `- **实测**`（中文）或 `- **Verification**`（English）起首，并在行内用反引号写出
 * 被验证的提交（7–40 位十六进制，可解析为提交）。
 * 判定：该提交须是 HEAD 的祖先，且 sha..HEAD 之间运行时代码（RUNTIME_PATHS）无改动——
 * 即顶条的实测结论仍适用于将要发布的代码。依赖变更不在此判定内（package.json 含版本号，必然变动），
 * 依赖变更须在实测条目里另行说明。
 *
 * 纯函数 + 注入的 git 调用（git(args) → { status, stdout }），便于单测（tests/changelog-claims.test.mjs）。
 */

export const RUNTIME_PATHS = ['src', 'host.js', 'locale', 'registry.json', 'cordis.patch.yml', 'scripts/build.mjs', 'tsconfig.json']

// 实测标记：`- **实测**` / `- **Verification**`，允许括注后缀（`- **实测（issue #93）**`）。
// 旧正则 `^- \*\*(实测|Verification)\*\*` 遇括注即不匹配 → 门禁显示「顶条无实测条目——跳过」，sha 绑定静默免检
// （issue #93 发版轮实录）。现在：括注形态识别；形似实测但不规范的标记（如 **实测数据**）抛错指出行号，不许静默跳过。
const MARKER_RE = /^- \*\*(实测|Verification)(\s*[（(][^（）()]*[）)])?\*\*/
const LOOSE_MARKER_RE = /^- \*\*(实测|Verification)/
const SHA_TOKEN_RE = /`([0-9a-f]{7,40})`/g

/** 从顶条行块中取出全部「实测」条目；sha 为其中第一个可解析为提交的反引号十六进制串（无则 null）。 */
export function claimsFromBlock(lines, git = null) {
  const claims = []
  lines.forEach((line, i) => {
    if (!MARKER_RE.test(line)) {
      if (LOOSE_MARKER_RE.test(line)) {
        throw new Error(`实测条目标记不规范（顶条第 ${i + 1} 行）：须为「- **实测**」或「- **实测（说明）**」——形似实测的标记不再静默跳过（issue #93 实录）`)
      }
      return
    }
    const tokens = [...line.matchAll(SHA_TOKEN_RE)].map((m) => m[1])
    let sha = null
    for (const t of tokens) {
      if (git === null) { sha = t; break }
      const r = git(['rev-parse', '--verify', '--quiet', `${t}^{commit}`])
      if (r.status === 0) { sha = t; break }
    }
    claims.push({ line: i, label: line.replace(/`[^`]*`/g, '').slice(0, 40).trim(), sha })
  })
  return claims
}

/** 判定单条「实测」条目：返回 { ok, detail }。 */
export function shaClaimVerdict(claim, git) {
  if (!claim.sha) return { ok: false, detail: '实测条目未写出被验证的提交（反引号写出 sha，如 `13b98fd`，且须为本仓库的提交）' }
  const resolved = git(['rev-parse', '--verify', '--quiet', `${claim.sha}^{commit}`])
  if (resolved.status !== 0) return { ok: false, detail: `sha ${claim.sha} 不是本仓库的提交` }
  const full = resolved.stdout.trim()
  const anc = git(['merge-base', '--is-ancestor', full, 'HEAD'])
  if (anc.status !== 0) return { ok: false, detail: `sha ${claim.sha} 不是 HEAD 的祖先` }
  const changed = git(['diff', '--name-only', `${full}..HEAD`, '--', ...RUNTIME_PATHS])
  const files = String(changed.stdout ?? '').split(/\r?\n/).filter(Boolean)
  if (files.length > 0) {
    const head = files.slice(0, 5).join('、') + (files.length > 5 ? '…' : '')
    return { ok: false, detail: `${claim.sha.slice(0, 7)} 之后运行时代码已变（${head}）——须重新实测并改写顶条` }
  }
  return { ok: true, detail: `绑定 ${full.slice(0, 7)}；之后运行时代码无改动` }
}
