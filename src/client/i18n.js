// ---------- i18n（ADR-0041：词典在 ./dicts/，每语一份；语种由 locale-state 语言解析决定） ----------
import { DICTS } from "./dicts/index.js";
import { currentLocale } from "./locale-state.js";

function interpolate(tpl, params) {
  if (!params) return String(tpl)
  return String(tpl).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : `{${k}}`))
}

/** 回退链（GLOSSARY「回退链」）：当前语种词典 → 英文 → 裸键名。纯函数，供测试直接验证回退次序。 */
function translateWith(dicts, locale, key, params) {
  const dict = dicts[locale] || dicts.en;
  return interpolate(dict[key] ?? dicts.en[key] ?? key, params);
}

/** 面板文案查询：语种由语言解析决定（宿主当前语言，缺席时按浏览器语言嗅探）。 */
function lookup(key, params) {
  return translateWith(DICTS, currentLocale(), key, params);
}

/**
 * #104 Batch 1a（ADR-0042）errorCode 优先文案：`errcode.<CODE>` 模板（{detail} 占位嵌宿主原文）
 * 在词典在场时优先渲染；键缺席（未知/跨代 code，回退链尽头裸键名形态）即回退泛键现行为——
 * 未命中路径与既有渲染逐字节一致。errorCode 缺席（旧宿主/非 API 错误）直接走泛键。
 */
function errorCodeText(lookup, errorCode, detail, fallbackKey, fallbackParams) {
  if (!errorCode) return lookup(fallbackKey, fallbackParams);
  const key = `errcode.${errorCode}`;
  const localized = lookup(key, { detail: detail == null ? "" : String(detail) });
  return localized === key ? lookup(fallbackKey, fallbackParams) : localized;
}

/** 内容语言（GLOSSARY「内容语言」）：界面语言为中文取中文内容，其余一律取英文内容。 */
function contentLang() {
  return currentLocale() === "zh" ? "zh" : "en";
}

// 社区分类标签按内容语言取值：英文覆盖中文映射（缺 en 的 id 回退中文）
function communityLabels(data) {
  const c = data && data.community && typeof data.community === "object" ? data.community : {};
  const zh = c.categoryLabels && typeof c.categoryLabels === "object" ? c.categoryLabels : {};
  if (contentLang() !== "en") return zh;
  const en = c.categoryLabelsEn && typeof c.categoryLabelsEn === "object" ? c.categoryLabelsEn : {};
  return { ...zh, ...en };
}

export { interpolate, translateWith, lookup, errorCodeText, contentLang, communityLabels };
