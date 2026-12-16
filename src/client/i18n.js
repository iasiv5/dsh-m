// ---------- i18n（skillhub 同款：host locale.register + client lookup + {param} 插值） ----------
import { ZH, EN } from "./dicts/index.js";
function browserLang() {
  const lang = (typeof document !== "undefined" && document.documentElement.lang)
    || (typeof navigator !== "undefined" && navigator.language)
    || "zh";
  return /^en\b/i.test(String(lang)) ? "en" : "zh";
}
function interpolate(tpl, params) {
  if (!params) return String(tpl)
  return String(tpl).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? String(params[k]) : `{${k}}`))
}
function lookup(key, params) {
  const dict = browserLang() === "en" ? EN : ZH;
  return interpolate(dict[key] ?? ZH[key] ?? key, params);
}
// 社区分类标签按界面语言取值（i18n）：en 用服务端 categoryLabelsEn 覆盖中文映射（缺 en 的 id 回退中文）
function communityLabels(data) {
  const c = data && data.community && typeof data.community === "object" ? data.community : {};
  const zh = c.categoryLabels && typeof c.categoryLabels === "object" ? c.categoryLabels : {};
  if (browserLang() !== "en") return zh;
  const en = c.categoryLabelsEn && typeof c.categoryLabelsEn === "object" ? c.categoryLabelsEn : {};
  return { ...zh, ...en };
}

export { ZH, EN, browserLang, interpolate, lookup, communityLabels };
