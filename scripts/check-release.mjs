#!/usr/bin/env node
/**
 * 发版前门禁（0.9.94 retro 落地，validate-registry.mjs 同款独立脚本惯例）。
 * 一条命令跑完 know-how 031/018 检查单的机器可判部分：
 *   1. 版本三处一致：package.json ≡ lock 根两字段；
 *   2. CHANGELOG 双语顶条均含该版本号（顶条版本号此前是人工核对项，现门禁化）；
 *   3. 本地 tag v<version> 存在且指向 HEAD（0.9.94 实录教训：tag 未建先 push 报 refspec 错）；
 *   4. 发布物断言（0.10.7 接线 assert-pack）：pack --dry-run 清单齐备、DESIGN/CHANGELOG 不回潜；
 *   5. 顶条 × tag 区间覆盖（2026-11-18 retro）：行为承载提交（feat/fix/refactor/perf/registry）
 *      须在顶条留痕——#N/ADR-NN/DN 引用号或主体标识符任一命中（release-range-coverage.mjs）。
 *   6. 「实测」条目绑定被验证的提交（retro 2026-11-30 第 2 项）：反引号写出 sha，且该 sha 是 HEAD 祖先、
 *      之后运行时代码未改（changelog-claims.mjs）。
 * 用法：bump 版本 → 建 tag → `npm run check-release` → push。任一项不符 exit 1。
 * tag 门禁的两种模式：预检（缺省）时 tag 尚未打属正常，仅作说明；DSHM_RELEASE=1（release 脚本调用，已先打 tag）时严格要求 tag = HEAD。
 */
import { existsSync, readFileSync } from 'node:fs'
import { execSync, spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { packIssues, extractPackFiles } from './assert-pack.mjs'
import { unapprovedEmails } from './commit-identity.mjs'
import { rangeCoverage, previousVersionTag, BEARING_COMMIT_RE } from './release-range-coverage.mjs'
import { claimsFromBlock, shaClaimVerdict } from './changelog-claims.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const version = pkg.version

const fails = []
const check = (label, cond, detail = '') => {
  console.log(`${cond ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!cond) fails.push(label)
}

check(`package.json version = ${version}`, typeof version === 'string' && version.length > 0)
check('lock 根字段 version 一致', lock.version === version, `lock.version = ${lock.version}`)
check('lock packages."" version 一致', lock.packages?.['']?.version === version, `packages."" = ${lock.packages?.['']?.version}`)

const lines = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split(/\r?\n/)
const topAfter = (marker) => {
  const idx = lines.indexOf(marker)
  return idx === -1 ? null : lines.slice(idx + 1).find((l) => l.startsWith('### '))
}
const zhTop = topAfter('## 中文')
const enTop = topAfter('## English')
check(`CHANGELOG 中文顶条含 ${version}`, Boolean(zhTop && zhTop.includes(version)), zhTop ?? '（未找到条目）')
check(`CHANGELOG English 顶条含 ${version}`, Boolean(enTop && enTop.includes(version)), enTop ?? '（未找到条目）')

// #42 战役 retro（2026-11-03）：插顶条时吞掉相邻条目标题（### 0.12.0 被 edit 吃掉，人工复核才
// 逮住）——顶条存在性检查管不到相邻结构。配对断言：两区块近 10 条版本标题逐对一致。窗口取 10：
// 更早历史存在一次良性漂移（中文 0.10.15 条对英文「Display …」无版本标题），全量配对会被它卡死。
const sectionVersions = (marker, otherMarker) => {
  const start = lines.indexOf(marker)
  if (start === -1) return []
  const otherIdx = lines.indexOf(otherMarker)
  const end = otherIdx > start ? otherIdx : lines.length
  return lines.slice(start + 1, end).filter((l) => l.startsWith('### ')).map((l) => l.replace(/^### /, '').trim().split(/[\s：:（(]/)[0])
}
const PAIR_WINDOW = 10
const zhVersions = sectionVersions('## 中文', '## English')
const enVersions = sectionVersions('## English', '## 中文')
const firstBad = zhVersions.slice(0, PAIR_WINDOW).findIndex((v, i) => v !== enVersions[i])
check(
  `CHANGELOG 双语近 ${PAIR_WINDOW} 条标题配对`,
  firstBad === -1 && zhVersions.length >= PAIR_WINDOW,
  firstBad === -1
    ? `配对：${zhVersions.slice(0, 3).join(' / ')} …`
    : `第 ${firstBad + 1} 条失配：中文「${zhVersions[firstBad] ?? '（缺）'}」对英文「${enVersions[firstBad] ?? '（缺）'}」`,
)

// 0.12.16 retro（issue #57 实录 ×2：顶条测试行引用不存在/已删的测试）：双语顶条「测试/Tests」
// 引用的 tests/*.test.mjs 必须真实存在，且至少引用一条——把证据主张变成可核对的文件引用。
const entryBlock = (marker) => {
  const idx = lines.indexOf(marker)
  if (idx === -1) return null
  const start = lines.findIndex((l, k) => k > idx && l.startsWith('### '))
  if (start === -1) return null
  let end = lines.length
  for (let k = start + 1; k < lines.length; k++) {
    if (lines[k].startsWith('### ') || lines[k].startsWith('## ')) { end = k; break }
  }
  return lines.slice(start, end)
}
const citeCheck = (label, block) => {
  if (block === null) { check(label, false, '未找到顶条'); return }
  const text = block.join('\n')
  const cites = [...new Set([...text.matchAll(/tests\/[A-Za-z0-9._/-]+\.test\.mjs/g)].map((m) => m[0]))]
  const missing = cites.filter((f) => !existsSync(join(root, f)))
  check(
    `${label} 测试引用可核对（引用存在且至少一条）`,
    cites.length >= 1 && missing.length === 0,
    cites.length === 0 ? '未引用任何 tests/*.test.mjs（把主张落成可核对的文件引用）' : `引用 ${cites.join(', ')}${missing.length ? `；缺失：${missing.join(', ')}` : ''}`,
  )
}
citeCheck('CHANGELOG 中文顶条', entryBlock('## 中文'))
citeCheck('CHANGELOG English 顶条', entryBlock('## English'))

// retro 2026-11-30 第 2 项：「实测」条目须绑定被验证的提交（sha 为 HEAD 祖先，且之后运行时代码未改）。
// 历史 bug：「同一份改动」式主张无 sha，修复落在验证之后却照样发版（独立复核 C1）。
const claimCheck = (label, block) => {
  if (block === null) return // 顶条缺失已由 citeCheck 报错
  const gitRun = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  let claims
  try {
    claims = claimsFromBlock(block, gitRun)
  } catch (err) {
    // 形似实测的不规范标记（如 **实测（#N）** 的变体、**实测数据**）：作为门禁项红并给出顶条行号，不让脚本栈崩溃
    check(`${label} 实测条目标记规范`, false, String(err?.message ?? err))
    return
  }
  if (claims.length === 0) {
    check(`${label} 实测条目绑定 sha`, true, '顶条无实测条目——跳过')
    return
  }
  for (const c of claims) {
    const v = shaClaimVerdict(c, gitRun)
    check(`${label} 实测条目绑定 sha`, v.ok, v.detail)
  }
}
claimCheck('CHANGELOG 中文顶条', entryBlock('## 中文'))
claimCheck('CHANGELOG English 顶条', entryBlock('## English'))

// 2026-11-18 retro（0.12.22 首发条目漏区间半场战役，主人审计问出、0f50c92 补正）：顶条对 tag
// 区间的覆盖门禁化——行为承载提交须留痕；纯中文无标识符仅警告（不可机械判定，人工复核）。
let prevReleaseTag = null
try {
  const tags = execSync('git tag --list "v*"', { cwd: root, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
  const prev = previousVersionTag(tags, version)
  prevReleaseTag = prev
  if (prev === null) {
    check('CHANGELOG 区间覆盖（无更早版本 tag）', true, '跳过')
  } else {
    const log = execSync(`git log --oneline ${prev}..HEAD`, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const subjects = log.split(/\r?\n/).filter(Boolean)
    const entry = [entryBlock('## 中文'), entryBlock('## English')]
      .filter((b) => b !== null)
      .map((b) => b.join('\n'))
      .join('\n')
    const { missing, unverifiable } = rangeCoverage(subjects, entry)
    for (const s of unverifiable) console.log(`⚠ 区间提交无法机械核对（纯中文无标识符，人工复核）：${s}`)
    const bearing = subjects.filter((s) => BEARING_COMMIT_RE.test(s.replace(/^[0-9a-f]{7,40} /, ''))).length
    check(
      `CHANGELOG 区间覆盖（${prev}..v${version}，行为提交 ${bearing} 笔）`,
      missing.length === 0,
      missing.length === 0 ? '全部留痕' : `顶条未覆盖：${missing.join('；')}`,
    )
  }
} catch (err) {
  check('CHANGELOG 区间覆盖', false, String(err?.message ?? err))
}

let tagHead = ''
const tagRev = spawnSync('git', ['rev-parse', `v${version}^{commit}`], { cwd: root, encoding: 'utf8' })
if (tagRev.status === 0 && typeof tagRev.stdout === 'string') {
  tagHead = tagRev.stdout.trim()
}
/* status ≠ 0 → tag 不存在，留空，下方判 ✗ */
const head = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim()
// 预检模式（缺省）：tag 尚未打属正常（发版路径由 release 脚本先打 tag 再调用本门禁，DSHM_RELEASE=1 严格要求）
const releasing = process.env.DSHM_RELEASE === '1'
if (tagHead === '' && !releasing) {
  check(`tag v${version}（预检：待发版时打）`, true, '预检模式：tag 尚未打；release 脚本会在本门禁前重钉到 HEAD')
} else {
  check(
    `tag v${version} 存在且指向 HEAD`,
    tagHead === head,
    tagHead === '' ? '本地无此 tag——先 git tag 再 push' : tagHead === head ? 'tag = HEAD' : `tag 指向 ${tagHead.slice(0, 8)} ≠ HEAD ${head.slice(0, 8)}`,
  )
}

// retro S1（2026-10-24）：发版即公开历史——未推提交的 author/committer 必须是核准
// 公开身份（GitHub noreply，或主人核准名单 iasi@163.com，与 dsh-quota-watch 同口径）。
// 只查 origin/main..HEAD：仓库历史已有历史邮箱，不追溯；无未推提交 = 跳过。
try {
  const identityOut = execSync('git log --format=%ae%n%ce origin/main..HEAD', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const lines = identityOut.split(/\r?\n/).filter(Boolean)
  const bad = unapprovedEmails(lines)
  const commitCount = lines.length / 2
  check(
    `提交身份（未推 ${commitCount} 笔）`,
    bad.length === 0,
    lines.length === 0 ? '无未推提交——跳过' : bad.length === 0 ? '全部核准' : `未核准邮箱：${bad.join('、')}（核准名单见 scripts/lib/commit-identity.mjs）`,
  )
} catch (err) {
  check('提交身份', false, String(err?.message ?? err))
}

// 0.10.7：发布物断言接线（assert-pack 同一份规则）——pack --dry-run（含 prepare 构建，~40s）
try {
  const packOut = execSync('npm pack --dry-run --json', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const files = extractPackFiles(packOut)
  if (!files) throw new Error('pack 输出缺少 files 数组')
  const issues = packIssues(files)
  check(`发布物清单（${files.length} 文件；DESIGN/CHANGELOG 移出 + 运行时齐备）`, issues.length === 0, issues.join('；'))
} catch (err) {
  check('发布物清单断言', false, String(err?.message ?? err))
}

// 0.10.9 retro C2（评审 O-3/O-5 两轮实证）：CHANGELOG 顶部条目的测试计数会随增测试静默过期——
// 门禁化：中文顶条含「全量 N/N」时对实测通过数断言（门禁内实跑一遍 npm test，~100s；pack 步
// 的 prepare 已完成构建，此处不重复 build）。
try {
  const zhIdx = lines.indexOf('## 中文')
  const zhBodyEnd = lines.findIndex((l, i) => i > zhIdx && l.startsWith('### ') && i > lines.indexOf(zhTop))
  const zhBody = lines.slice(lines.indexOf(zhTop), zhBodyEnd === -1 ? undefined : zhBodyEnd).join('\n')
  const claimed = zhBody.match(/全量 (\d+)\/\1/)
  if (!claimed) {
    check('CHANGELOG 测试计数新鲜度', true, '中文顶条无「全量 N/N」主张——跳过')
  } else {
    const want = Number(claimed[1])
    const testOut = execSync('node --test tests/*.test.mjs', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const got = Number((testOut.match(/^ℹ pass (\d+)$/m) || [])[1] ?? NaN)
    check(`CHANGELOG 计数新鲜度（主张 ${want} = 实测 ${got}）`, got === want, got === want ? '' : '实测与主张不符——先回写 CHANGELOG 再发版')
  }
} catch (err) {
  check('CHANGELOG 测试计数新鲜度', false, String(err?.message ?? err))
}

// 2026-12-16 retro 落地①：公开仓敏感面门禁（scripts/sensitive-scan.sh，与 review-charter 同源 pattern）
try {
  const baseRef = prevReleaseTag ?? 'origin/main'
  const r = spawnSync('bash', ['scripts/sensitive-scan.sh', baseRef], { cwd: root, encoding: 'utf8' })
  const detail = (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || ''
  check(`敏感面扫描（${baseRef}..HEAD）`, r.status === 0, detail)
} catch (err) {
  check('敏感面扫描', false, String(err?.message ?? err))
}

if (fails.length > 0) {
  console.error(`\n发版门禁未过（${fails.length} 项）：${fails.join('；')}`)
  process.exit(1)
}
console.log('\n发版门禁全过，可推送。')
