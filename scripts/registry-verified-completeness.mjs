/**
 * verified 完整性对照（retro 2026-12-16 #6，warn 级，know-how 008/022 的门禁化补充）：
 * 从插件仓库 README 兼容表提取白名单 pair 版本（sba 仓 docs-sync 测试钉死 README 行 =
 * GATE_VERSIONS，忠实代理），与 registry verified 数组做差集——缺收（白名单有、verified
 * 未记实测）与多收（verified 有、白名单已退役）都报。纯逻辑 + deps 注入，tests 直测。
 */

/** README 兼容表行形：`| \`v\` + \`v\` | \`profile-id\` |`（docs-sync 契约的行首形状）。 */
export function whitelistVersionsFromReadme(readme) {
  const versions = [];
  const re = /^\s*\|\s*`([\w.+-]+)`\s*\+\s*`\1`\s*\|\s*`(legacy-web-v1|carrier-neutral-v\d+)`\s*\|/gm;
  for (const m of String(readme ?? '').matchAll(re)) {
    if (!versions.includes(m[1])) versions.push(m[1]);
  }
  return versions;
}

export function verifiedCompleteness(verified, whitelist) {
  const have = new Set(verified ?? []);
  const want = new Set(whitelist ?? []);
  const missing = [...want].filter((v) => !have.has(v));
  const extra = [...have].filter((v) => !want.has(v));
  return { missing, extra };
}

/**
 * 单条目检查：无 verified/无 github → skip；README 拉取失败 → skip（网络 fail-open）；
 * README 无 pair 行 → skip（表格式漂移，人工核）。deps.fetchText 可注入（tests 直测）。
 */
export async function checkVerifiedCompleteness(entry, deps = {}) {
  const fetchText = deps.fetchText ?? ((url) => fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))));
  if (!Array.isArray(entry?.verified) || entry.verified.length === 0) return { skip: '无 verified 数组' };
  if (typeof entry?.github !== 'string' || entry.github.trim() === '') return { skip: '无 github 字段，白名单无权威源' };
  const url = `https://raw.githubusercontent.com/${entry.github.trim()}/main/README.md`;
  let readme;
  try {
    readme = await fetchText(url);
  } catch (err) {
    return { skip: `README 拉取失败（网络 fail-open）：${err instanceof Error ? err.message : err}` };
  }
  const whitelist = whitelistVersionsFromReadme(readme);
  if (whitelist.length === 0) return { skip: 'README 未解析到白名单 pair 行（表格式漂移？人工核）' };
  return verifiedCompleteness(entry.verified, whitelist);
}
