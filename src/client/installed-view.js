/**
 * 已装页 pure view（DESIGN.md §4）：InstalledItem → 视图模型。
 * 只产出 i18n key + 参数，不产出成品文案；lookup 留在 main.jsx 调用方。
 * 不依赖 DOM/React/lookup，Node tests 直接 import。
 * 注意：githubRepo/latestLabel 与 main.jsx 937/950/940/959 现行为逐字一致——
 * it.spec 缺失会抛 TypeError（现状如此，本次不加固）。
 */

/** 卸载护栏 key 化（原 uninstallGuard 857-868：confirm/warn 文案改 key+参数）。 */
function uninstallGuardKeys(it) {
  if (it.source === "link") {
    return { confirmKey: "confirm.unlink", warnKey: "warn.unlink", warnParams: { path: it.path } };
  }
  if (it.source === "file") {
    return { confirmKey: "confirm.core", warnKey: "warn.core", warnParams: {} };
  }
  return { confirmKey: "confirm.uninstall", warnKey: null, warnParams: {} };
}

/** 已装卡片视图模型：一次计算，卡片内多处消费（Icon 937 / 徽标 940 / 来源 946 / LinksRow 950 / 详情 959）。 */
export function installedViewModel(it) {
  return {
    githubRepo: it.registryGithub || it.githubRepo || (it.spec.startsWith("github:") ? it.spec.slice(7).split("#")[0] : null),
    sourceLabelKey: { npm: "src.npm", github: "src.github", link: "src.link", file: "src.file", unknown: "src.unknown" }[it.source] || null,
    guard: uninstallGuardKeys(it),
    latestLabel: it.latestTag || (it.latestVersion ? `v${it.latestVersion}` : ""),
    latestLabelDetail: it.latestTag || (it.latestVersion ? `v${it.latestVersion}` : "—"),
    // 0.4.0（Task 17）：运行相位/开关状态的 sub 行渲染原料；相位点 class 映射归 toggle-view
    phaseKey: it.phase ? `phase.${it.phase}` : null,
    enabledLabelKey: it.enabled === false ? "toggle.state.off" : "toggle.state.on",
    // M1 Task 5：社区收录徽标（卡片/已装卡显示「社区收录」）
    community: it.community === true,
    // M1 Task 7 ⑩：检查未完成标注（latestError 行渲染原料；code → 安全化原因由调用方 i18n/lookup）
    latestIssue: it.latestError ? { code: it.latestErrorCode ?? null, note: it.latestError } : null,
    // ADR-0029：收录名主名 + 包名可见。showPkg 判据 = 收录名在写且 ≠ 包名（与包名比较的是收录名
    // 原值，非回退后主名）；registryName 空串已由 core 归 null，此处再兜底 —— 非市场/未命中卡
    // showPkg 恒假：无 byline 节点、title=现名，DOM 与旧版一致（零行为承诺格）。
    displayName: it.registryName || it.name,
    byline: it.registryName && it.registryName !== it.pkg ? [{ text: it.pkg }] : null,
    nameTitleKey: it.registryName && it.registryName !== it.pkg ? "installed.nameTitle" : null,
    nameTitleParams: it.registryName && it.registryName !== it.pkg ? { name: it.registryName, pkg: it.pkg } : null,
    nameTitleText: it.name,
  };
}

/** registryState.source → i18n key（含旧字段兼容，原 regSourceLabel 1001-1016 的 map）；无数据 null（调用方显示 '—'）；未知 source 原样返回（调用方仍 lookup，与现行为一致）。 */
export function registrySourceKey(data) {
  if (!data) return null;
  const map = {
    "default-raw": "src.default.raw",
    "default-jsdelivr": "src.default.jsdelivr",
    "default-cache": "src.default.cache",
    bundled: "src.bundled",
    "custom-url": "src.custom.url",
    "custom-file": "src.custom.file",
    "custom-cache": "src.custom.cache",
    "custom-unavailable": "src.custom.unavailable",
    // 旧字段兼容
    override: "src.override", jsdelivr: "src.jsdelivr", raw: "src.raw", cache: "src.cache",
  };
  return map[data.source] || data.source;
}

/** 停用行沉底（ADR-0033，issue #53/#59）：意图停用（userDisabled）排到列表尾部，
 * 其余保持原相对顺序（稳定分区）。纯展示排序——不改变集合、不影响 batchUpgradeOrder
 * （集合相同顺序无关）；行级「更新」按钮与徽标不受此限。 */
export function sortDisabledLast(items) {
  return [...(Array.isArray(items) ? items : [])].sort(
    (a, b) => (a?.userDisabled === true ? 1 : 0) - (b?.userDisabled === true ? 1 : 0),
  );
}
