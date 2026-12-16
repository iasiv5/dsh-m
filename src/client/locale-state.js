/**
 * 语言解析（GLOSSARY「语言解析」「回退链」，ADR-0041）：界面语言以宿主当前语言为准；
 * 宿主未提供语言服务时按浏览器语言的主子标签推断，推断不出取英文——任何非中文的未命中
 * 情形都落英文，不落中文。DOM-free：document/navigator 仅在 sniffedTag 内以 typeof 守卫读取。
 * Node tests 直接 import（tests/client-locale-state.test.mjs）。
 */

/** 宿主支持的八语（与 @deepseek-ai/dsh-client-locale 的语言目录一致：zh、en 内置 + 六种附加语言）。 */
const LOCALES = Object.freeze(["zh", "en", "ja", "es", "fr", "de", "ru", "pt"]);

/** 语言标签 → 词典语种：取主子标签（zh-TW→zh、pt-BR→pt、en-GB→en），未命中取英文。 */
function resolveLocale(tag) {
  const primary = String(tag == null ? "" : tag).trim().toLowerCase().split("-")[0].split("_")[0];
  return LOCALES.includes(primary) ? primary : "en";
}

const state = { host: null, offHost: null, tagOverride: null, listeners: new Set(), revision: 0 };

function notify() {
  state.revision += 1;
  for (const fn of [...state.listeners]) {
    try {
      fn();
    } catch (e) {
      console.error("[dsh-m] locale listener crashed", e);
    }
  }
}

/** 解除宿主语言服务句柄（幂等；未挂接时不通知）。 */
function detachHostLocale() {
  if (state.offHost) {
    try {
      state.offHost();
    } catch {
      // 宿主解绑器异常不外溢
    }
  }
  state.offHost = null;
  if (state.host) {
    state.host = null;
    notify();
  }
}

/**
 * 挂接宿主语言服务（仅经 ctx.inject(["locale"], c => …) 回调注入；服务缺席 = 不调用，界面语言走嗅探）。
 * 返回解绑函数，交给 ctx.effect 作清理器。
 */
function attachHostLocale(service) {
  detachHostLocale();
  state.host = service || null;
  state.offHost = service && typeof service.subscribe === "function" ? service.subscribe(notify) : null;
  notify();
  return detachHostLocale;
}

function sniffedTag() {
  if (state.tagOverride != null) return state.tagOverride;
  if (typeof document !== "undefined" && document.documentElement && document.documentElement.lang) return document.documentElement.lang;
  if (typeof navigator !== "undefined" && navigator.language) return navigator.language;
  return "";
}

/** 当前界面语言的词典语种（八语之一）。 */
function currentLocale() {
  const host = state.host;
  if (host && typeof host.getSnapshot === "function") {
    try {
      return resolveLocale(host.getSnapshot()?.active);
    } catch {
      // 服务快照异常：按缺席处理，走嗅探
    }
  }
  return resolveLocale(sniffedTag());
}

/** 订阅快照（React useSyncExternalStore 用）：宿主挂载/解除与宿主语言变化时改变。 */
function localeRevision() {
  return `${state.host ? "h" : "n"}:${state.revision}`;
}

function subscribeLocale(fn) {
  state.listeners.add(fn);
  return () => {
    state.listeners.delete(fn);
  };
}

/** 日期格式化的 BCP 47 标签，与宿主 syncDocumentLanguage 的映射一致（zh→zh-CN，其余原样）。 */
function dateLocaleTag() {
  const id = currentLocale();
  return id === "zh" ? "zh-CN" : id;
}

/** 测试专用：钉死浏览器语言标签（null = 恢复真实嗅探）。生产代码不得调用。 */
function setBrowserTagForTests(tag) {
  state.tagOverride = tag == null ? null : String(tag);
  notify();
}

export { LOCALES, resolveLocale, attachHostLocale, detachHostLocale, currentLocale, localeRevision, subscribeLocale, dateLocaleTag, setBrowserTagForTests };
