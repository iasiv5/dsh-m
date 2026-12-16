# issue #103 界面语言跟随宿主 + 八语词典实施计划（ADR-0041，2026-12-16）

设计来源：2026-12-16 `/grill-with-docs` 共识（Q1–Q12 + 七条默认口径 + 术语对照表，见附录 A）；术语已入 `GLOSSARY.md`「界面语言」「词典」「语言解析」「回退链」「宿主回传文案」「内容语言」「模型面文案」七词条。执行纪律与证据规则以 `docs/CODING-STANDARDS.md`、`docs/CODING-STANDARDS-REVIEW.md` 为准。

## 目标

市场面板的**界面语言**跟随 DSH 宿主当前语言（八语：zh en ja es fr de ru pt），非中英环境的用户不再落入中文界面；词典之外零硬编码文案；宿主未提供语言服务时按浏览器语言推断、未命中取英文。**范围外**（各立后续 issue，T14 创建）：宿主回传文案（`src/core` 84 处中文 `throw`、`host-api` 中文与 guidance、Config 说明）、内容语言（收录数据只有中英）、模型面文案（tools/cli）。

## 架构快照

```
src/client/locale-state.js   语言解析（纯函数 + 模块级句柄/订阅）：resolveLocale(tag)、attachHostLocale(service)、
                             currentLocale()、localeRevision()/subscribeLocale()、dateLocaleTag()、setBrowserTagForTests()
src/client/dicts/            词典目录：每语一文件（zh.js … pt.js），index.js 汇成 DICTS / DICT_IDS
src/client/i18n.js           查询门面：lookup / translateWith（回退链：当前语种 → 英文 → 裸键名）/ contentLang / communityLabels
src/client/hooks.js          + useLocaleRevision()（useSyncExternalStore 订阅语言修订号）
src/client/main.jsx          ctx.inject(["locale"]) 内挂句柄 + 八语注册；MarketPanel 根调用 useLocaleRevision()
客户端其余文件               硬编码中文与全角标点胶水收编为词典键（tool-view.js / installed-view.js 只产出键 + 参数）
package.json                 dsh.client.inject 增 @deepseek-ai/dsh-client-locale（仅决定激活顺序）；零新增 npm 依赖
```

宿主侧事实（`@deepseek-ai/dsh-client-locale` 0.3.0-rc.1 源码核实）：公开面为 `register(ns, dicts)`、`bind(ns)`、`getLocale()/getSnapshot()`、`subscribe(fn)`；`translate` 是 TS private（不用）；无 React hook 导出；八语全部回退到 en；`ctx.locale` 读取要求 `inject` 含 `locale`——顶层 `inject` 加它会让整个插件在缺服务的宿主上不激活，故沿用 `ctx.inject(["locale"], …)` 软依赖（`practices.md` 第 20 条）；`dsh.client.inject` 条目只决定激活顺序（`practices.md` 第 36 条）。

**对共识口径的三处微调（审阅时请确认）**：① Q8 所说「`src/client/i18n/` 下每语一个文件」落为 `src/client/dicts/`——避免目录 `i18n/` 与文件 `i18n.js` 同名并存；② Q11 所说隔离实测覆盖「无 locale 服务的回退」改为 **node 级证据**（解析矩阵 + 无宿主嗅探用例）——真实宿主关掉 locale 插件会连带打挂官方 slot 的 `t` 座位，不是可复现的环境，CHANGELOG 实测条目如实标注「未验证」；③ Q11 所说「Agent 卡」多语言由 T5 的 `AgentCard` 多语 SSR 用例（en/zh/ru）+ 既有 `agent-card-seat` 的 `locale: "dshm"` 契约测试 + T14.2 主人在 3080 过目覆盖，隔离探针不耦合官方插件详情页的内部 DOM 选择器。

## 全局约束（逐字继承共识）

1. `engines.dsh` 保持 `>=0.2.0-rc.1` 不变；**不新增任何 npm 依赖**（dependencies / peerDependencies / devDependencies 均不加 `@deepseek-ai/dsh-client-locale`）。
2. 现有 ZH / EN 词典**值零改动**（T2b 逐字节搬移；T4 只追加新键）。
3. 词典**每语一个文件**；八语键集逐键相等、每键占位符集合一致、无空值、非中文词典零汉字。
4. 测试语言**显式设定**，不依赖 node 的 `navigator.language`；完成判据之一是 `LC_ALL=ja_JP.UTF-8` 下全量 `npm test` 仍绿。
5. 顶层 `inject` 保持 `["slots"]`；宿主语言服务只经 `ctx.inject(["locale"], …)` 软依赖。
6. 中文文案锚一律走源结构锚，bundle 只用 ASCII 字面量；源串锚禁含 `\n` 转义；量化为出现次数语义。
7. 发版形态：0.13.0 一次发完；发版、回帖、关闭 issue、创建 issue、3080 重启均为**公开不可逆动作，执行前停下等主人批准**。
8. 在役 3080 只读；隔离实测只用 3095–3098；重进程串行且先过资源门禁。
9. 临时与证据产物放 `$WS/.dsh-research/tmp-issue103/`（任何沙箱模式可写）。
10. `market-state.js` 的协议匹配常量（两条服务端 403 文案判据）与 `CURATED_LABELS` 潜在死表（被 `labelKey` 遮蔽、从不渲染）**原样保留**，在零汉字守卫里具名豁免并加防腐烂断言。

## 现状事实（当场取证，HEAD `fa397b4`，2026-12-16 14:58–15:10 CST）

- `src/client/i18n.js`：`ZH`（L2–141）与 `EN`（L142–279）内联，各 318 键；`browserLang()`（L280–285）= `document.documentElement.lang || navigator.language || "zh"` → `/^en\b/ ? "en" : "zh"`；`lookup()`（L290–293）回退 `ZH[key]`。
- `LC_ALL=ja_JP.UTF-8` 下 `lookup("tab.installed")` 返回「已装」（`navigator.language = ja-JP`）——issue #103 的红相。
- `browserLang` 在 `src/client` 出现 8 行（pattern `browserLang`）：i18n.js 4、market-tab.jsx 2（L16 导入、L433）、detail-modal.jsx 2（L9 导入、L180）。
- `main.jsx:1144` 已 `c.locale.register("dshm", { zh: ZH, en: EN })`（位于 `ctx.inject(["locale"], …)` 内），**无任何读取路径**；侧栏入口（L1161 `locale: "dshm"`）与 Agent 卡经宿主 `t` 间接跟随。面板标题两键 `title.full` / `title.panel`（main.jsx:762–763）按宽度只显示其一。
- 9 个测试文件以 `readFileSync` 读取 `src/client/i18n.js` 源文本（pattern `readFileSync.*i18n\.js`，含 `client-window-resize.test.mjs`）；3 个文件 `import` `i18n.js`（`client-i18n`、`issue86-trust-triage` 导入 `{ ZH, EN }`，`client-upgrade-flow` 导入 `{ lookup }`）。
- `scripts/check-client-imports.mjs` 非递归（L31 `readdirSync(dir)`），现报 43 个文件——`src/client` 子目录是它的盲区。
- `LC_ALL=ja_JP.UTF-8 node --test tests/client-render-smoke.test.mjs` → exit 1（红：「SSR：缺省开——标题/单开关 checked/描述（EN 字面，#41 纪律）」）；`C.UTF-8` 下 exit 0。
- 词典外硬编码（非注释，原样扫描器实跑取数）：用户可见带词中文 **19 条**——main.jsx 4 条（L978/1048/1058/1125）、installed-tab.jsx 1 条（L211）、tool-view.js 9 条（L35 三条、L47–L64 六条）、operations.js 5 条（L361/364/396/468/492）；另有 `main.jsx` 开发者控制台诊断文案 4 条（L912/930/958/975，`console.warn`/`console.error` 实参，非用户可见面，扫描器按 AST 规则豁免）；全角标点胶水 **24 处 / 12 行**——chrome.jsx:147（1）、detail-modal.jsx:229/239/245（6）、installed-tab.jsx:55（3）、installed-view.js:40（2）、op-outcome.js:28（2）、settings-tab.jsx:214/253/267/270（9）、main.jsx:1052（1）；`hooks.js:56` 写死 `toLocaleString("zh-CN")`。`styles.js` 的 3858 个汉字全在注释内（去块注释余 66、再去行注释余 0）。`market-state.js:15–24` `CURATED_LABELS` 八条中文标签只流入 `label` 字段，两个消费点（zone-chips.jsx:18、:163）均优先 `labelKey`；无测试钉 `label` 值（pattern `label: ['"](装机必备|精选|投资交易)` 零命中）。
- 既有可复用键：`badge.installed`（已安装/Installed）、`detail.latest`（最新/Latest）、`action.install`（安装/Install）、`market.title`（插件市场/Plugin Marketplace）。
- `locale/` 仅 `en.json`、`zh.json`（`{"meta":{"title","description"}}`）；`scripts/assert-pack.mjs` L24–25 REQUIRED 含这两个。`locale` 目录属 `scripts/changelog-claims.mjs` 的 RUNTIME_PATHS——元信息必须先于 CHANGELOG「实测」sha 提交。
- `scripts/mutate.mjs`：`killed` = 套件 exit≠0 且某失败标题含 `expect` 子串（其他用例同红无妨）；作用于 HEAD 的独立 worktree——登记前先提交。

## 文件结构与职责

| 文件 | 动作 | 职责 |
|---|---|---|
| `src/client/locale-state.js` | 新建 | 语言解析纯函数 + 模块级句柄/订阅；DOM 仅在 `sniffedTag` 内 typeof 守卫 |
| `src/client/dicts/{zh,en,ja,es,fr,de,ru,pt}.js` | 新建 | 每语词典，`export const XX = {…}`，键序与 zh 一致 |
| `src/client/dicts/index.js` | 新建 | `DICTS`（冻结）、`DICT_IDS`、逐语再导出 |
| `src/client/i18n.js` | 改写 | 词典移出；lookup 走语言解析；`browserLang`/`ZH`/`EN` 导出退役；新增 `translateWith`、`contentLang` |
| `src/client/hooks.js` | 改 | +`useLocaleRevision`；`fmtDate` 用 `dateLocaleTag()` |
| `src/client/main.jsx` | 改 | 句柄挂接、八语注册、manifest、MarketPanel 订阅、6 处硬编码收编 |
| `src/client/market-tab.jsx`、`detail-modal.jsx` | 改 | `browserLang() === "en"` → `contentLang() === "en"`；detail-modal 3 处胶水 |
| `src/client/tool-view.js`、`installed-view.js` | 改 | 行模型只产出键 + 参数（不产出成品文案） |
| `src/client/operations.js` | 改 | 5 条错误文案经 `lookup`（写入时定格） |
| `src/client/installed-tab.jsx`、`chrome.jsx`、`op-outcome.js`、`settings-tab.jsx` | 改 | 胶水与硬编码收编 |
| `scripts/check-client-imports.mjs` | 改 | 递归扫描子目录 |
| `scripts/assert-pack.mjs` | 改 | REQUIRED 补六个 locale 文件 |
| `scripts/probe-ui-locale.mjs` | 新建 | 隔离宿主八语探针（与 049 面板探针同契约） |
| `scripts/mutants.json` | 改 | 新守卫登记 |
| `tests/helpers/ui-locale.mjs`、`tests/helpers/scan-cjk.mjs` | 新建 | 测试显式语言设定口；汉字字面量扫描器 |
| `tests/client-locale-state.test.mjs`、`client-locale-wiring.test.mjs`、`client-hardcoded-cjk.test.mjs` | 新建 | 解析/回退链/订阅；接线源锚；零硬编码守卫 |
| `tests/client-i18n.test.mjs`、9 个读 i18n.js 源的测试、`issue86-trust-triage.test.mjs`、`client-tool-view-list.test.mjs`、`client-upgrade-flow.test.mjs` | 改 | 见「源锚迁移表」 |
| `locale/{ja,es,fr,de,ru,pt}.json` | 新建 | 插件元信息 |
| `package.json` | 改 | `dsh.client.inject`；T9 bump 0.13.0 |
| `docs/adr/0041-ui-locale-follows-host-eight-languages.md` | 新建 | 决议记录 |
| `docs/adr/0023-*.md`、`docs/CODING-STANDARDS.md`、`-REVIEW.md`、`docs/DESIGN.md`、`docs/i18n.md`、`AGENTS.md`、`GLOSSARY.md` | 改 | 文档同步（T6、T8） |
| `CHANGELOG.md` | 改 | 0.13.0 双语顶条（T12） |

必须一起变化的边界：词典文件 ↔ i18n.js ↔ 读 i18n.js 源文本的测试（T2b 同一提交，拆开必红）；硬编码收编 ↔ 新键（zh/en）↔ 钉这些中文的测试（T4 同一提交）；八语守卫 ↔ 六语词典 ↔ 插件元信息（T6 同一提交）。接口依赖：T2c/T3/T4/T6 的测试消费 T1 的 `attachHostLocale/setBrowserTagForTests/detachHostLocale` 与 T2c 的 `lookup/translateWith/contentLang`、T2b 的 `DICTS/DICT_IDS`。

## 任务清单

每任务末尾的验证全部通过才提交；提交信息按任务类型使用常规前缀（`feat`/`refactor`/`test`/`chore`/`docs`），正文注明 ADR-0041 与任务号。

**环境变量约定**（任务清单通用，执行者先在 shell 里设好）：`REPO` = 本仓根目录；`WS` = 本仓所在工作区根（`$REPO` 的上两级）；`L="$WS/.dsh-research/tmp-issue103"`；`DSH_BIN` = 所装 DSH 运行时的 `node_modules/.bin/dsh`（本机为 `$HOME/.local/share/dsh-runtime/node_modules/.bin/dsh`）；`CHROME_EXE` = playwright 缓存内的 chromium（`ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | sort -V | tail -1`）；pnpm 不在 PATH 时用 `$HOME/.local/share/pnpm/pnpm`。

### T0 前置门禁与基线全量（无代码）

1. `cd "$REPO" && test -d node_modules && bash $WS/01_docs/agent-ops/tools/resource-gate.sh`——退出码 0。
2. chrome 清零：`c=$(pgrep -c chrome || true); test "$c" = 0`。
3. 基线全量（后台、日志落盘、退出码写末行）：
   `L="$WS/.dsh-research/tmp-issue103"; mkdir -p "$L"; (nice -n 19 ionice -c3 npm test > "$L/T0-baseline.log" 2>&1; echo "EXIT=$?" >> "$L/T0-baseline.log") &`
   完成后 `tail -3 "$L/T0-baseline.log"` 须见 `EXIT=0`；记下 `# pass`/`# fail` 行供 T12 对照（**禁引历史数字**）。
- 预期：门禁 0、chrome 0、基线全绿。基线红则停下报告（环境既有失败走 `node scripts/test-baseline.mjs` 判别）。

### T1 语言解析纯模块 `src/client/locale-state.js`（红驱动）

**Consumes**：无。**Produces**：`LOCALES`、`resolveLocale(tag)`、`attachHostLocale(service)`、`detachHostLocale()`、`currentLocale()`、`localeRevision()`、`subscribeLocale(fn)`、`dateLocaleTag()`、`setBrowserTagForTests(tag)`。

1. 写红测试 `tests/client-locale-state.test.mjs`（完整文件；T2c、T6 只在其末尾追加 describe）：

```js
/**
 * 语言解析与回退链（ADR-0041，GLOSSARY「语言解析」「回退链」「内容语言」）。
 * T1：resolveLocale 矩阵 + 句柄挂载/订阅/修订号 + 无宿主嗅探；T2c 追加 lookup/内容语言；T6 追加八语全键可解析。
 * 显式设定语言（CODING-STANDARDS「客户端状态机约定」）：不依赖 node 的 navigator.language。
 */
import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  LOCALES, resolveLocale, attachHostLocale, detachHostLocale, currentLocale,
  localeRevision, subscribeLocale, dateLocaleTag, setBrowserTagForTests,
} from '../src/client/locale-state.js'

/** 假宿主语言服务：active 可变，publish 唤起订阅者（镜像宿主 publish→listeners 语义）。 */
const fakeHost = (initial) => {
  let active = initial
  const subs = new Set()
  const service = {
    getSnapshot: () => ({ active, locales: [], revision: 1 }),
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
    register: () => () => {},
  }
  return { service, set: (id) => { active = id }, publish: () => { for (const fn of [...subs]) fn() } }
}

afterEach(() => { detachHostLocale(); setBrowserTagForTests(null) })

describe('resolveLocale：主子标签映射，未命中取英文', () => {
  it('推断不出取英文', () => {
    for (const tag of ['', null, undefined, 'it-IT', 'xx', '   ']) assert.equal(resolveLocale(tag), 'en', `tag=${String(tag)}`)
  })
  it('八语主子标签各自命中（变体归并：zh-TW→zh、pt-BR→pt、en-GB→en、zh_CN→zh）', () => {
    const cases = { zh: 'zh', 'zh-CN': 'zh', 'zh-TW': 'zh', zh_CN: 'zh', en: 'en', 'en-GB': 'en', 'ja-JP': 'ja', 'es-ES': 'es', 'fr-FR': 'fr', 'de-DE': 'de', 'ru-RU': 'ru', 'pt-BR': 'pt' }
    for (const [tag, want] of Object.entries(cases)) assert.equal(resolveLocale(tag), want, `tag=${tag}`)
  })
  it('LOCALES 恰为八语', () => {
    assert.deepEqual([...LOCALES], ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
  })
})

describe('宿主语言优先与订阅', () => {
  it('宿主语言优先', () => {
    setBrowserTagForTests('de-DE')
    const off = attachHostLocale(fakeHost('ru').service)
    assert.equal(currentLocale(), 'ru')
    off()
    assert.equal(currentLocale(), 'de')
  })
  it('宿主活动语种不在八语内 → 英文（与宿主回退链一致）', () => {
    setBrowserTagForTests('de-DE')
    attachHostLocale(fakeHost('it').service)
    assert.equal(currentLocale(), 'en')
  })
  it('宿主切语言：订阅者被唤起、修订号变化、currentLocale 跟随', () => {
    const h = fakeHost('en')
    attachHostLocale(h.service)
    const seen = []
    const off = subscribeLocale(() => seen.push(localeRevision()))
    const before = localeRevision()
    h.set('fr')
    h.publish()
    assert.equal(seen.length, 1)
    assert.notEqual(localeRevision(), before)
    assert.equal(currentLocale(), 'fr')
    off()
    h.publish()
    assert.equal(seen.length, 1)
  })
  it('挂载与解除都改变修订号', () => {
    const before = localeRevision()
    attachHostLocale(fakeHost('en').service)
    const attached = localeRevision()
    assert.notEqual(attached, before)
    detachHostLocale()
    assert.notEqual(localeRevision(), attached)
  })
})

describe('无宿主：按浏览器语言嗅探', () => {
  it('浏览器语言主子标签映射到词典语种，未命中取英文', () => {
    for (const [tag, want] of [['ja-JP', 'ja'], ['de-DE', 'de'], ['zh-TW', 'zh'], ['it-IT', 'en'], ['', 'en']]) {
      setBrowserTagForTests(tag)
      assert.equal(currentLocale(), want, `tag=${tag}`)
    }
  })
})

describe('dateLocaleTag：与宿主 syncDocumentLanguage 同映射', () => {
  it('zh → zh-CN；其余原样', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(dateLocaleTag(), 'zh-CN')
    attachHostLocale(fakeHost('ru').service)
    assert.equal(dateLocaleTag(), 'ru')
  })
})
```

2. 红确认：`node --test tests/client-locale-state.test.mjs` → exit 1，首条错误含 `ERR_MODULE_NOT_FOUND`（基线已实测：`src/client/locale-state.js` 不存在）。
3. 新建 `src/client/locale-state.js`：

```js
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
```

4. 绿确认：`node --test tests/client-locale-state.test.mjs` → exit 0；`npm run lint` → exit 0；`node scripts/check-client-imports.mjs` → 「44 个文件零未解析引用」。
5. 提交 `feat(i18n): 语言解析纯模块 locale-state（ADR-0041 T1）`。

### T2a 自由变量守卫递归（独立小任务，先于词典出仓）

**Consumes**：无。**Produces**：`scripts/check-client-imports.mjs` 扫描 `src/client` 全部子目录。

1. 红探针：`mkdir -p src/client/zz-dir && printf 'void freeVarProbe;\n' > src/client/zz-dir/zz-probe.js && node scripts/check-client-imports.mjs; echo "exit=$?"` → 见 `✓ … 44 个文件零未解析引用` 且 `exit=0`（盲区实证：子目录未被扫）。
2. 被替换原文（L30–31）：

```js
const dir = join(root, 'src/client')
const files = readdirSync(dir).filter((f) => f.endsWith('.js') || f.endsWith('.jsx'))
```

   替换为：

```js
const dir = join(root, 'src/client')
// 递归扫描（ADR-0041 T2a）：词典出仓到 src/client/dicts/ 后，非递归 readdirSync 成盲区
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
const files = walk(dir).filter((f) => f.endsWith('.js') || f.endsWith('.jsx'))
```

   同文件：`readFileSync(join(dir, f), 'utf8')` → `readFileSync(f, 'utf8')`；`ts.createSourceFile(f, text, …)` → `ts.createSourceFile(relative(dir, f), text, …)`（`relative` 并入顶部 `node:path` 导入）。
3. 绿探针：再次 `node scripts/check-client-imports.mjs; echo "exit=$?"` → `✗ 客户端自由变量守卫：1 个文件存在未解析引用` 且含 `zz-dir/zz-probe.js: freeVarProbe`、`exit=1`；`rm -r src/client/zz-dir` 后再跑 → `✓ … 44 个文件零未解析引用`。
4. 提交 `chore(guard): check-client-imports 递归扫描子目录（ADR-0041 T2a）`。

### T2b 词典出仓（zh/en 逐字节搬移）+ 源锚迁移（同一提交，拆开必红）

**Consumes**：T2a。**Produces**：`src/client/dicts/index.js` 导出 `DICTS`、`DICT_IDS`、`ZH`、`EN`；`i18n.js` 过渡期继续 `export { ZH, EN, browserLang, interpolate, lookup, communityLabels }`（T2c 退役）。

1. 新建 `src/client/dicts/zh.js`：首行注释 `// 词典·中文（GLOSSARY「词典」，ADR-0041）：与各语键集逐键相同；改键须八语同改。`，随后把 `i18n.js` L2–141 的 `const ZH = {…};` **逐字节**搬为 `export const ZH = {…};`。同法 `en.js`（L142–279 → `export const EN`）。`i18n.js` 删除两个对象，顶部改为 `import { ZH, EN } from "./dicts/index.js";`。
   核对：`node --input-type=module -e 'const a=await import("./src/client/dicts/index.js");const {ZH,EN}=await import("./src/client/i18n.js");console.log(Object.keys(a.DICTS.zh).length,Object.keys(ZH).length,JSON.stringify(a.DICTS.zh)===JSON.stringify(ZH),JSON.stringify(a.DICTS.en)===JSON.stringify(EN))'` → `318 318 true true`。
2. 新建 `src/client/dicts/index.js`（T6 再加六语）：

```js
// 词典目录（GLOSSARY「词典」，ADR-0041）：每语一份文件；键集逐键相同由 tests/client-i18n.test.mjs 守卫。
import { ZH } from "./zh.js";
import { EN } from "./en.js";

const DICTS = Object.freeze({ zh: ZH, en: EN });
const DICT_IDS = Object.freeze(Object.keys(DICTS));

export { DICTS, DICT_IDS, ZH, EN };
```

3. 源锚迁移（11 个文件，逐处见「源锚迁移表」第 1–11 行；删除各文件闲置的 `i18nSrc` 读取行与随之闲置的导入，`npm run lint` 把关）。
4. 验证：`npm run build` → exit 0；`node scripts/check-client-imports.mjs` → 「47 个文件零未解析引用」；`node --test tests/client-filter-search.test.mjs tests/client-installed-updates.test.mjs tests/client-installed-view.test.mjs tests/client-operations.test.mjs tests/client-render-smoke.test.mjs tests/client-self-check.test.mjs tests/client-img-chain.test.mjs tests/client-operations-view.test.mjs tests/client-window-resize.test.mjs tests/client-i18n.test.mjs tests/issue86-trust-triage.test.mjs` → exit 0；`npm run lint` → exit 0；全量 `npm test`（后台落盘）→ `EXIT=0`。
5. 提交 `refactor(i18n): 词典出仓到 src/client/dicts，源锚迁移（ADR-0041 T2b）`。

### T2c 查询门面改造：lookup 走语言解析、browserLang 退役、宿主句柄、manifest

**Consumes**：T1 `attachHostLocale`；T2b `DICTS`。**Produces**：`i18n.js` 导出 `{ interpolate, translateWith, lookup, contentLang, communityLabels }`。

1. 在 `tests/client-locale-state.test.mjs` 末尾追加（红：HEAD 上「非中英浏览器语言不再落入中文词典」返回「已装」——基线已实测）：

```js
import { lookup, translateWith, contentLang, communityLabels } from '../src/client/i18n.js'
import { DICTS } from '../src/client/dicts/index.js'

describe('lookup：回退链与宿主优先（issue #103）', () => {
  it('回退链', () => {
    const dicts = { ru: { a: 'R' }, en: { a: 'E', b: 'B' } }
    assert.equal(translateWith(dicts, 'ru', 'a'), 'R')
    assert.equal(translateWith(dicts, 'ru', 'b'), 'B')
    assert.equal(translateWith(dicts, 'xx', 'b'), 'B')
    assert.equal(translateWith(dicts, 'ru', 'zz'), 'zz')
  })
  it('非中英浏览器语言不再落入中文词典', () => {
    for (const tag of ['ru-RU', 'ja-JP', 'de-DE', 'it-IT']) {
      setBrowserTagForTests(tag)
      const expected = (DICTS[currentLocale()] ?? DICTS.en)['tab.installed']
      assert.notEqual(lookup('tab.installed'), DICTS.zh['tab.installed'], `tag=${tag}`)
      assert.equal(lookup('tab.installed'), expected, `tag=${tag}`)
    }
  })
  it('宿主当前语言决定词典语种', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(lookup('tab.installed'), DICTS.zh['tab.installed'])
    detachHostLocale()
    attachHostLocale(fakeHost('fr').service)
    assert.equal(lookup('tab.installed'), (DICTS[currentLocale()] ?? DICTS.en)['tab.installed'])
  })
})

describe('内容语言', () => {
  const data = { community: { categoryLabels: { a: '甲', b: '乙' }, categoryLabelsEn: { a: 'A' } } }
  it('界面语言为中文取中文内容', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(contentLang(), 'zh')
    assert.deepEqual(communityLabels(data), { a: '甲', b: '乙' })
  })
  it('其余界面语言取英文内容（缺英文的 id 回退中文）', () => {
    for (const id of LOCALES) {
      if (id === 'zh') continue
      attachHostLocale(fakeHost(id).service)
      assert.equal(contentLang(), 'en', id)
      assert.deepEqual(communityLabels(data), { a: 'A', b: '乙' }, id)
    }
  })
})
```

（两条新 import 并入文件顶部 import 块。）
2. 红确认：`node --test tests/client-locale-state.test.mjs` → exit 1，ESM 具名导入链接期抛 `SyntaxError`（`i18n.js` 尚未导出 `translateWith`），整文件红。
3. `src/client/i18n.js` 全文替换为：

```js
// ---------- i18n（ADR-0041：词典在 ./dicts/，每语一份；语种由 locale-state 语言解析决定） ----------
import { DICTS, EN } from "./dicts/index.js";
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

export { interpolate, translateWith, lookup, contentLang, communityLabels };
```

4. 消费点（`browserLang` 8 处全部表态；STANDARDS「代理判据改造 → 全仓普查消费点」）：
   - `main.jsx` L27 `const { lookup, ZH, EN } = require("./i18n.js");` → `const { lookup } = require("./i18n.js");`（`main.jsx` 不消费 `contentLang`，多解构会触 eslint `no-unused-vars`），其下一行加 `const { DICTS } = require("./dicts/index.js");` 与 `const { attachHostLocale } = require("./locale-state.js");`；L4 注释「中文，跟随 DSH Web 深色主题。」→「界面语言跟随宿主（八语，ADR-0041），跟随 DSH Web 深色主题。」
   - `main.jsx` L1139–1149 被替换原文：

```js
  // 双语：向宿主注册 locale 字典（侧栏 label 随系统语言切换）
  ctx.inject(["locale"], (c) => {
    if (!c.locale || typeof c.locale.register !== "function") return;
    c.effect(() => {
      try {
        return c.locale.register("dshm", { zh: ZH, en: EN });
      } catch {
        return () => {};
      }
    }, "dshm-locale");
  });
```

   替换为：

```js
  // 界面语言（ADR-0041）：八语词典注册进宿主 locale（侧栏入口与 Agent 卡经宿主 t 取词）；
  // 句柄供面板本体 lookup 读取宿主当前语言（软依赖：宿主无 locale 服务时走浏览器语言嗅探）
  ctx.inject(["locale"], (c) => {
    if (!c.locale || typeof c.locale.register !== "function") return;
    c.effect(() => attachHostLocale(c.locale), "dshm-locale-handle");
    c.effect(() => {
      try {
        return c.locale.register("dshm", DICTS);
      } catch {
        return () => {};
      }
    }, "dshm-locale");
  });
```

   - `market-tab.jsx` L16 `import { lookup, browserLang, communityLabels } from "./i18n.js";` → `import { lookup, contentLang, communityLabels } from "./i18n.js";`；L433 `browserLang() === "en"` → `contentLang() === "en"`。
   - `detail-modal.jsx` L9 → `import { lookup, contentLang } from "./i18n.js";`；L180 同上替换。
   - `package.json` `dsh.client.inject` 数组末尾加 `"@deepseek-ai/dsh-client-locale"`。
   - i18n.js 内 3 处随门面改写退役；`ZH`/`EN` 导出退役。
5. 两个导入方迁移：`tests/client-i18n.test.mjs` L12 → `import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'`，L15 `dictKeys = new Set(DICT_IDS.flatMap((id) => Object.keys(DICTS[id])))`，其余 `ZH`→`DICTS.zh`、`EN`→`DICTS.en`（T6 再整体改写为八语守卫）；`tests/issue86-trust-triage.test.mjs` L20 → `import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'`，L45–52 的 describe 改为：

```js
describe('issue #86：分流指引八语在场', () => {
  it('每语均含 err.trust.rejected 与 err.trust.unavailable', () => {
    for (const k of ['err.trust.rejected', 'err.trust.unavailable']) {
      for (const id of DICT_IDS) assert.ok(k in DICTS[id], `${id} 缺 ${k}`)
    }
  })
})
```

6. 验证：`npm run build`；`node --test tests/client-locale-state.test.mjs tests/client-i18n.test.mjs tests/issue86-trust-triage.test.mjs` → exit 0；`node -e 'const p=require("./package.json");process.exit(p.dsh.client.inject.includes("@deepseek-ai/dsh-client-locale")?0:1)'` → exit 0；`test "$(grep -rn "browserLang" src/client | wc -l)" = 0` → exit 0（基线 8）；`npm run lint`；全量 `npm test` 后台落盘 → `EXIT=0`。
7. 提交 `feat(i18n): lookup 跟随宿主语言，八语注册，browserLang 退役（issue #103，ADR-0041 T2c）`。

### T3 实时切换：`useLocaleRevision` + 面板根接线 + 接线源锚

**Consumes**：T1 `subscribeLocale`、`localeRevision`、`attachHostLocale`；T2c `DICTS`。**Produces**：`hooks.js` 导出 `useLocaleRevision`；守卫 `tests/client-locale-wiring.test.mjs`。

1. 写红测试 `tests/client-locale-wiring.test.mjs`（完整文件；T4 追加一项）：

```js
/**
 * 宿主语言接线源锚（ADR-0041）：句柄挂接、八语注册、面板根订阅、内容语言判定——这些接线在 SSR 首渲染
 * 与 DOM-free 测试里不可见，源锚是唯一自动防线（CODING-STANDARDS「有缝即接口测试，源锚只留给物理事实」）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = join(root, 'src/client')
const read = (p) => readFileSync(join(clientDir, p), 'utf8')
const count = (src, needle) => src.split(needle).length - 1
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))

describe('宿主语言接线（ADR-0041）', () => {
  it('挂接句柄：main.jsx 经 ctx.inject(["locale"]) 挂接宿主语言服务', () => {
    assert.equal(count(read('main.jsx'), 'c.effect(() => attachHostLocale(c.locale), "dshm-locale-handle")'), 1)
    assert.equal(count(read('main.jsx'), 'const { attachHostLocale } = require("./locale-state.js")'), 1)
  })
  it('注册八语词典', () => {
    assert.equal(count(read('main.jsx'), 'c.locale.register("dshm", DICTS)'), 1)
    assert.equal(count(read('main.jsx'), 'const { DICTS } = require("./dicts/index.js")'), 1)
  })
  it('browserLang 退役：src/client 零出现（负向锚——机制：符号已删，注释同清）', () => {
    const all = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p)).map((p) => readFileSync(p, 'utf8')).join('\n')
    assert.equal(count(all, 'browserLang'), 0)
  })
  it('内容语言判定改走 contentLang()', () => {
    assert.equal(count(read('market-tab.jsx'), 'contentLang() === "en" && typeof it.descriptionEn'), 1)
    assert.equal(count(read('detail-modal.jsx'), 'contentLang() === "en" && typeof it.descriptionEn'), 1)
  })
  it('manifest：dsh.client.inject 含 locale 包且零新增 npm 依赖', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
    for (const field of ['dependencies', 'peerDependencies', 'devDependencies']) {
      assert.equal(field in pkg && '@deepseek-ai/dsh-client-locale' in pkg[field], false, `${field} 不得含 locale 包`)
    }
  })
  it('面板根订阅语言修订号', () => {
    const main = read('main.jsx')
    const i = main.indexOf('function MarketPanel({ onClose }) {')
    assert.ok(i > 0, 'MarketPanel 定义在场')
    assert.ok(main.slice(i, i + 200).includes('useLocaleRevision();'), 'MarketPanel 首语句订阅语言修订号')
    assert.equal(count(read('hooks.js'), 'useSyncExternalStore(subscribeLocale, localeRevision, localeRevision)'), 1)
  })
})
```

2. 红确认：`node --test tests/client-locale-wiring.test.mjs` → exit 1，红仅在「面板根订阅语言修订号」（首败断言为 `MarketPanel 首语句订阅语言修订号`）；前五项现状即绿（T2c 已落地，mutants 证其判别力）。
3. `src/client/hooks.js`：顶部加 `import { subscribeLocale, localeRevision } from "./locale-state.js";`；L8 `import { useState, useEffect, useCallback, useRef } from "react";` → 加 `useSyncExternalStore`；`useScrollableContain` 定义之后、`export` 之前加：

```js
/** 订阅界面语言修订号（ADR-0041）：面板根调用；宿主切语言或句柄挂载变化 → 重渲染，渲染期 lookup() 取新词典。 */
function useLocaleRevision() {
  return useSyncExternalStore(subscribeLocale, localeRevision, localeRevision);
}
```

   L188 导出行加 `useLocaleRevision`。`main.jsx` L36 解构加 `useLocaleRevision`；`function MarketPanel({ onClose }) {` 的下一行插入 `  useLocaleRevision();`（hooks 规则：首语句、无条件）。
4. 绿确认：`node --test tests/client-locale-wiring.test.mjs` → exit 0；`npm run build`；`node --test tests/client-render-smoke.test.mjs` → exit 0（SSR 走 `getServerSnapshot` 不抛）；`npm run lint`。
5. 提交 `feat(i18n): 面板根订阅语言修订号，宿主切语言实时重渲染（ADR-0041 T3）`。

### T4 硬编码收编（守卫先行；收编 ↔ 新键 ↔ 相关测试同一提交）

**Consumes**：T1–T3。**Produces**：`tests/helpers/scan-cjk.mjs`（`scanHardcodedCjk(sourceText, fileName)`）、`tests/helpers/ui-locale.mjs`（`useUiLocale(id)`）、22 个新键（zh/en）、`hooks.js` 导入 `dateLocaleTag`。

1. 守卫先行。新建 `tests/helpers/scan-cjk.mjs`：

```js
/**
 * 汉字/全角标点字面量扫描器（ADR-0041 守卫的判定核）：TypeScript AST（typescript6 桥，同 scripts/check-client-imports.mjs）
 * 遍历字符串字面量、模板串各段文本与 JSX 文本；注释、正则字面量天然不入扫描面；
 * 开发者控制台诊断面（console.log/warn/error/info/debug 实参）按 AST 规则豁免。
 */
import ts from 'typescript6'

const HAN = /\p{Script=Han}/u
const FULLWIDTH_PUNCT = /[\u3000-\u303f\uff00-\uffef]/u
const CONSOLE_METHODS = new Set(['log', 'warn', 'error', 'info', 'debug'])

function inConsoleCall(node) {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)
      && ts.isIdentifier(cur.expression.expression) && cur.expression.expression.text === 'console'
      && CONSOLE_METHODS.has(cur.expression.name.text)) {
      return true
    }
  }
  return false
}

/** @returns {Array<{kind: 'han'|'punct', line: number, text: string}>} */
export function scanHardcodedCjk(sourceText, fileName) {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, fileName.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.JS)
  const hits = []
  const textOf = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text
    if (ts.isJsxText(node)) return node.text
    return null
  }
  const visit = (node) => {
    const text = textOf(node)
    if (text !== null && !inConsoleCall(node)) {
      const kind = HAN.test(text) ? 'han' : FULLWIDTH_PUNCT.test(text) ? 'punct' : null
      if (kind) hits.push({ kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.trim().slice(0, 60) })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return hits
}
```

   新建 `tests/client-hardcoded-cjk.test.mjs`：

```js
/**
 * 零硬编码文案守卫（ADR-0041）：词典目录（src/client/dicts/）之外，客户端源码不得出现汉字或全角标点字面量——
 * 用户可见文案一律经 lookup()。两类具名豁免：协议判据常量（与服务端报错文本逐字匹配）、
 * 潜在死表（被 labelKey 遮蔽、从不渲染）——各有防腐烂断言。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanHardcodedCjk } from './helpers/scan-cjk.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientDir = join(root, 'src/client')
const norm = (p) => p.split(sep).join('/')
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
const inDicts = (p) => norm(relative(clientDir, p)).startsWith('dicts/')
const read = (p) => readFileSync(join(clientDir, p), 'utf8')

/** 协议耦合常量白名单（market-state.js 对服务端 403 文案的子串判据），不得走词典。 */
const PROTOCOL = new Set(['不可信 Host/Origin', '宿主信任检查服务不可用'])
/** 潜在死表 market-state.js CURATED_LABELS：只流入 label 字段，消费点一律优先 labelKey（下一项断言钉住这一点）。 */
const LATENT = new Set(['装机必备', '投资交易', '崔添翼精选', '宝玉专区', '歸藏专区', 'iasi自研', '腾讯轻量云专区', '观察区'])

describe('扫描器红队自证', () => {
  it('扫描器红队自证', () => {
    assert.equal(scanHardcodedCjk('const a = "中文"; // 注释不算', 'p.js').length, 1)
    assert.equal(scanHardcodedCjk('const b = `x中${y}`;', 'p.js').length, 1)
    assert.equal(scanHardcodedCjk('const t = <div>拖边角</div>;', 'p.jsx').length, 1)
    assert.equal(scanHardcodedCjk('const p = "（x）";', 'p.js')[0].kind, 'punct')
    assert.deepEqual(scanHardcodedCjk('const ok = "plain"; const re = /[\\u4e00-\\u9fff]/;', 'p.js'), [])
    assert.deepEqual(scanHardcodedCjk('console.warn("[dsh-m] 诊断文案"); console.error("错误");', 'p.js'), [])
    assert.equal(scanHardcodedCjk('notify("非控制台中文");', 'p.js').length, 1)
  })
})

describe('词典目录之外零汉字/全角标点字面量（ADR-0041）', () => {
  const files = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p) && !inDicts(p))
  it('扫描面覆盖全部客户端源文件（含子目录）', () => {
    assert.ok(files.length >= 44, `实际 ${files.length}`)
  })
  it('词典目录之外零汉字/全角标点字面量', () => {
    const offenders = []
    for (const f of files) {
      const rel = norm(relative(clientDir, f))
      if (rel === 'styles.js') continue // CSS 模板串：注释内的汉字由下一项单独把关
      const latentOk = rel === 'market-state.js'
      for (const h of scanHardcodedCjk(readFileSync(f, 'utf8'), f)) {
        if (h.kind === 'han' && PROTOCOL.has(h.text)) continue
        if (h.kind === 'han' && latentOk && LATENT.has(h.text)) continue
        offenders.push(`${relative(root, f)}:${h.line} [${h.kind}] ${h.text}`)
      }
    }
    assert.deepEqual(offenders, [], `硬编码文案（应收编进词典）:\n${offenders.join('\n')}`)
  })
  it('styles.js 去注释后零汉字、content 声明无汉字', () => {
    const css = read('styles.js')
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    assert.equal(/\p{Script=Han}/u.test(stripped), false)
    assert.equal(/content\s*:\s*"[^"]*\p{Script=Han}/u.test(css), false)
  })
  it('豁免项防腐烂：协议常量在场、消费点仍优先 labelKey', () => {
    const ms = read('market-state.js')
    for (const lit of PROTOCOL) assert.ok(ms.includes(`'${lit}'`), `协议常量已不在 market-state.js：${lit}`)
    for (const lit of LATENT) assert.ok(ms.includes(`'${lit}'`), `死表项已不在 market-state.js（若已收编词典，请同步删 LATENT）：${lit}`)
    assert.equal(read('zone-chips.jsx').split('c.labelKey ? lookup(c.labelKey) : c.label').length - 1, 2, '两处消费点必须优先 labelKey（否则 LATENT 标签会渲染）')
  })
})
```

   新建 `tests/helpers/ui-locale.mjs`：

```js
/**
 * 测试显式界面语言（ADR-0041 / CODING-STANDARDS「客户端状态机约定」）：node 的 navigator.language 随 LC_ALL/LANG 漂移，
 * 断言文案的测试一律在文件顶部调用本函数钉死语言（断言中文用 "zh"，其余用 "en"）。
 */
import { attachHostLocale } from '../../src/client/locale-state.js'

export function useUiLocale(id) {
  return attachHostLocale({ getSnapshot: () => ({ active: id, locales: [], revision: 1 }), subscribe: () => () => {}, register: () => () => {} })
}
```

   红确认：`node --test tests/client-hardcoded-cjk.test.mjs` → exit 1，红在「词典目录之外零汉字/全角标点字面量」，offenders 含 **19 条 `han`**（main.jsx 4、installed-tab.jsx 1、tool-view.js 9、operations.js 5；`console.*` 诊断文案 4 条与 `market-state.js` 常量/死表已豁免）与 **24 处 `punct`（12 行）**；其余四项现状即绿。
2. 新键（追加到 `dicts/zh.js` 与 `dicts/en.js` 的最后一个键之后，每键一行；T6 六语同键同序）：

| 键 | zh | en |
|---|---|---|
| `toolview.market.market` | 市场 | Market |
| `toolview.market.nonmarket` | 非市场 | Non-market |
| `toolview.market.unknown` | 未知 | Unknown |
| `toolview.update.upgradable` | 可升级 → {target} | Upgrade available → {target} |
| `toolview.update.upgradableLatest` | 可升级 → 最新 | Upgrade available → Latest |
| `toolview.update.upgradableNoTarget` | 可升级 | Upgrade available |
| `toolview.update.unchecked` | 未检查 | Not checked |
| `toolview.update.incomplete` | 检查未完成 | Check incomplete |
| `toolview.list.disabledIntent` | 意图停用 | Disabled on purpose |
| `installed.noDesc` | （无描述） | (no description) |
| `installed.nameTitle` | {name}（{pkg}） | {name} ({pkg}) |
| `op.restore.superseded` | 恢复时前提消失（校验不成立） | Precondition no longer holds at restore (check failed) |
| `op.restore.inputUnrecoverable` | 待决确认不可恢复，请重新发起 | Pending confirmation cannot be restored; start again |
| `op.restore.interrupted` | 进程重启中断 | Interrupted by restart |
| `op.run.superseded` | 执行时前提消失（已手动处理？） | Precondition no longer holds at run time (already handled manually?) |
| `op.run.noContext` | 无执行上下文（面板未挂载） | No execution context (panel not mounted) |
| `punct.colon` | ： | `: ` |
| `punct.comma` | ， | `, ` |
| `punct.listsep` | ； | `; ` |
| `punct.join` | 、 | `, ` |
| `punct.paren.l` | （ | ` (` |
| `punct.paren.r` | ） | `)` |

（共 22 键 → 340 键。「已安装」复用 `badge.installed`；「安装」复用 `action.install`；入口 tooltip 复用 `market.title`。）
3. 逐处替换（被替换原文 → 新文）：
   - `main.jsx` L978 `      title: "插件市场",` → `      title: lookup("market.title"),`
   - `main.jsx` L1048 `        it.installed ? h("span", { className: "dshm-badge" }, "已安装") : null,` → `…h("span", { className: "dshm-badge" }, lookup("badge.installed")) : null,`
   - `main.jsx` L1052 `      h("div", { className: "dshm-sub" }, \`${it.id} · ${(it.tags || []).join("、") || it.category}\`),` → 同行把 `join("、")` 改 `join(lookup("punct.join"))`
   - `main.jsx` L1058 `busy ? h(Spin) : "安装")` → `busy ? h(Spin) : lookup("action.install"))`
   - `main.jsx` L1123 `        h("span", { className: r.marketClass }, r.marketLabel),` → `        h("span", { className: r.marketClass }, lookup(r.marketLabelKey)),`
   - `main.jsx` L1124 `        r.updateLabel ? h("span", { className: r.updateClass }, r.updateLabel) : null,` → `        r.update ? h("span", { className: r.updateClass }, lookup(r.update.key, r.update.params)) : null,`
   - `main.jsx` L1125 `…h("span", { className: "dshm-badge info" }, "意图停用") : null,` → `…lookup("toolview.list.disabledIntent")) : null,`
   - `tool-view.js` L35–L71 被替换原文（节选首尾，整段连续）：

```js
const MARKET_LABEL = { market: "市场", "non-market": "非市场", unknown: "未知" };
const MARKET_CLASS = { market: "dshm-badge", "non-market": "dshm-badge info", unknown: "dshm-badge warn" };
```

```js
    const target = it.latestTag ? it.latestTag : it.latestVersion ? `v${it.latestVersion}` : "最新";
    let updateLabel = null;
    let updateClass = "dshm-badge warn";
    if (typeof it.update === "string") {
      if (it.update === "upgradable") updateLabel = `可升级 → ${target}`;
      else if (it.update === "unchecked") {
        updateLabel = "未检查";
        updateClass = "dshm-badge info";
      } else if (it.update === "incomplete") updateLabel = "检查未完成";
    } else if (it.outdated === true) {
      updateLabel = `可升级${it.latestVersion ? ` → v${it.latestVersion}` : ""}`;
    }
```

```js
      marketLabel: MARKET_LABEL[market] ?? "未知",
      marketClass: MARKET_CLASS[market] ?? "dshm-badge warn",
      updateLabel,
```

   替换为（L35 两常量；L47–L58 整段；返回对象三行）：

```js
const MARKET_LABEL_KEY = { market: "toolview.market.market", "non-market": "toolview.market.nonmarket", unknown: "toolview.market.unknown" };
const MARKET_CLASS = { market: "dshm-badge", "non-market": "dshm-badge info", unknown: "dshm-badge warn" };
```

```js
    const target = it.latestTag ? it.latestTag : it.latestVersion ? `v${it.latestVersion}` : null;
    let update = null;
    let updateClass = "dshm-badge warn";
    if (typeof it.update === "string") {
      if (it.update === "upgradable") update = target ? { key: "toolview.update.upgradable", params: { target } } : { key: "toolview.update.upgradableLatest" };
      else if (it.update === "unchecked") {
        update = { key: "toolview.update.unchecked" };
        updateClass = "dshm-badge info";
      } else if (it.update === "incomplete") update = { key: "toolview.update.incomplete" };
    } else if (it.outdated === true) {
      update = it.latestVersion ? { key: "toolview.update.upgradable", params: { target: `v${it.latestVersion}` } } : { key: "toolview.update.upgradableNoTarget" };
    }
```

```js
      marketLabelKey: MARKET_LABEL_KEY[market] ?? "toolview.market.unknown",
      marketClass: MARKET_CLASS[market] ?? "dshm-badge warn",
      update,
```

     文件头注释「不依赖 DOM/React，Node tests 直接 import。」后加「行模型只产出 i18n 键 + 参数，不产出成品文案（ADR-0041）。」
   - `operations.js`：头注释块（L21 `*/`）之后加 `import { lookup } from './i18n.js'`；L361 `error: '恢复时前提消失（校验不成立）'` → `error: lookup('op.restore.superseded')`；L364 `error: '待决确认不可恢复，请重新发起'` → `error: lookup('op.restore.inputUnrecoverable')`；L396 `error: '进程重启中断'` → `error: lookup('op.restore.interrupted')`；L468 `finalize({ status: 'superseded', error: '执行时前提消失（已手动处理？）' })` → `finalize({ status: 'superseded', error: lookup('op.run.superseded') })`；L492 `err = new Error('无执行上下文（面板未挂载）')` → `err = new Error(lookup('op.run.noContext'))`。
   - `installed-view.js` L40 `    nameTitle: it.registryName && it.registryName !== it.pkg ? \`${it.registryName}（${it.pkg}）\` : it.name,` → 三字段：

```js
    nameTitleKey: it.registryName && it.registryName !== it.pkg ? "installed.nameTitle" : null,
    nameTitleParams: it.registryName && it.registryName !== it.pkg ? { name: it.registryName, pkg: it.pkg } : null,
    nameTitleText: it.name,
```

   - `installed-tab.jsx` L196 `          nameTitle: vm.nameTitle,` → `          nameTitle: vm.nameTitleKey ? lookup(vm.nameTitleKey, vm.nameTitleParams) : vm.nameTitleText,`；L211 `          desc: it.description || "（无描述）",` → `          desc: it.description || lookup("installed.noDesc"),`；L55 `const extra = (res.warnings && res.warnings.length ? \`（${res.warnings.join("；")}）\` : "");` → `const extra = (res.warnings && res.warnings.length ? \`${lookup("punct.paren.l")}${res.warnings.join(lookup("punct.listsep"))}${lookup("punct.paren.r")}\` : "");`
   - `chrome.jsx` L147 `\`${lookup("detail.links")}：\`` → `\`${lookup("detail.links")}${lookup("punct.colon")}\``
   - `detail-modal.jsx` L229：`（` → `${lookup("punct.paren.l")}`、`）` → `${lookup("punct.paren.r")}`；L239：`（`/`）` 同上，且 `` `，${lookup("modal.checkedat")} ${it.downloadsCheckedAt}` `` → `` `${lookup("punct.comma")}${lookup("modal.checkedat")} ${it.downloadsCheckedAt}` ``；L245 `it.verified.join("、")` → `it.verified.join(lookup("punct.join"))`。
   - `op-outcome.js` L28：仅把 `（`/`）` 换成 `${lookup('punct.paren.l')}`/`${lookup('punct.paren.r')}`，`: ` 原样（ASCII，zh 字节不变）。
   - `settings-tab.jsx` L214 `communitySummary.errors.join("；")` → `communitySummary.errors.join(lookup("punct.listsep"))`；L253 `：` → `${lookup("punct.colon")}`、`（`/`）` → paren 键、`.join("；")` → `.join(lookup("punct.listsep"))`；L267、L270 同法（colon + listsep）。
   - `hooks.js` L56 `d.toLocaleString("zh-CN", { hour12: false })` → `d.toLocaleString(dateLocaleTag(), { hour12: false })`，并把 `dateLocaleTag` 并入 T3 的 locale-state 导入行。
4. 相关测试迁移：`tests/client-tool-view-list.test.mjs` L19 与 L58 改断 `rows.map((r) => r.marketLabelKey)` 为 `['toolview.market.market', 'toolview.market.nonmarket', 'toolview.market.unknown', 'toolview.market.market']` 与 `['toolview.market.market', 'toolview.market.nonmarket']`；L20–L23 改断 `rows[0].update === null`、`rows[1].update.key === 'toolview.update.upgradable'` 且 `rows[1].update.params.target === 'v2.0.0'`、`rows[2].update.key === 'toolview.update.unchecked'`、`rows[3].update.key === 'toolview.update.incomplete'`；L39 改断 key `'toolview.update.upgradable'` 且 `params.target === 'v3.0.0'`；L59–L60 改断 `{ key: 'toolview.update.upgradable', params: { target: 'v2.0.0' } }` 与 `null`。文件顶部 `import { useUiLocale } from './helpers/ui-locale.mjs'` 与 `import { lookup } from '../src/client/i18n.js'`，新增 describe：

```js
describe('listRowsOf：文案经 lookup（显式英文）', () => {
  useUiLocale('en')
  it('键 + 参数渲染为英文文案；缺目标用 upgradableLatest', () => {
    const rows = listRowsOf(wrap([
      { pkg: 'a', name: 'A', version: '1.0.0', market: 'market', registryId: 'a', update: 'upgradable', latestVersion: '2.0.0' },
      { pkg: 'b', name: 'B', version: '1.0.0', market: 'market', registryId: 'b', update: 'upgradable' },
      { pkg: 'c', name: 'C', version: '1.0.0', market: 'market', registryId: 'c', update: 'unchecked' },
    ]))
    assert.equal(lookup(rows[0].marketLabelKey), 'Market')
    assert.equal(lookup(rows[0].update.key, rows[0].update.params), 'Upgrade available → v2.0.0')
    assert.equal(lookup(rows[1].update.key, rows[1].update.params), 'Upgrade available → Latest')
    assert.equal(lookup(rows[2].update.key, rows[2].update.params), 'Not checked')
  })
})
```

   `tests/client-operations.test.mjs` 顶部 `import { useUiLocale } from './helpers/ui-locale.mjs'` 与 `useUiLocale('zh')`（L114/396/473 的中文字面断言原样保留）。`tests/client-installed-view.test.mjs` L71/77/83 改断三字段：L71 → `assert.equal(vm.nameTitleKey, 'installed.nameTitle'); assert.deepEqual(vm.nameTitleParams, { name: 'DSH Skins', pkg: '@iasiv5/dsh-skins' })`；L77、L83 → `assert.equal(vm.nameTitleKey, null); assert.equal(vm.nameTitleText, 'My Tool')`。`tests/client-render-smoke.test.mjs` L199 锚串 `nameTitle: vm.nameTitle` → `nameTitleKey: vm.nameTitleKey ? lookup(vm.nameTitleKey, vm.nameTitleParams) : vm.nameTitleText`（计数 ≥1）。
5. `tests/client-locale-wiring.test.mjs` 追加一项：

```js
  it('operations 错误文案经 lookup', () => {
    assert.equal(count(read('operations.js'), "import { lookup } from './i18n.js'"), 1)
    assert.equal(count(read('operations.js'), "lookup('op.restore.interrupted')"), 1)
  })
```

6. 验证：`node --test tests/client-hardcoded-cjk.test.mjs` → exit 0；`npm run build`；`node --test tests/client-tool-view-list.test.mjs tests/client-operations.test.mjs tests/client-installed-view.test.mjs tests/client-render-smoke.test.mjs tests/client-locale-wiring.test.mjs tests/client-i18n.test.mjs` → exit 0（死键守卫：22 新键均有消费者）；`npm run lint`；全量 `npm test` 后台落盘 → `EXIT=0`。
7. 提交 `feat(i18n): 收编词典外硬编码文案与全角标点胶水，零硬编码守卫（ADR-0041 T4）`。

### T5 测试语言确定性

**Consumes**：T4 `useUiLocale`。**Produces**：全部文案断言测试显式设定语言；`LC_ALL=ja_JP` 全量绿。

1. ESM 直连测试：在 `tests/client-upgrade-flow.test.mjs`（L157–161 双语容忍保留但从此确定）与 `tests/client-installed-view.test.mjs`（L61 中文缺席负向锚）顶部（import 之后）加 `import { useUiLocale } from './helpers/ui-locale.mjs'` 与 `useUiLocale('en')`。
2. `tests/client-render-smoke.test.mjs`（含 L705–713「EN 字面」用例）经 esbuild `bundle: true, format: 'cjs'` 分别打出 `render-smoke.cjs`（`__MarketPanel`）与 `render-smoke-components.cjs`（`__AgentCard` 等），各自内联独立一份 `locale-state.js` 实例——ESM `useUiLocale` 触达不到这两份 CJS 副本。零侵入修法：
   - L47 被替换原文 `'module.exports = { __MarketPanel: MarketPanel };\n',` → `'module.exports = { __MarketPanel: MarketPanel, __attachHostLocale: attachHostLocale };\n',`（`attachHostLocale` 已在 T2c 的 `main.jsx` 作用域内）；
   - L60–61 在 `AgentCard` require 之后追加 `'const { attachHostLocale } = require("./locale-state.js");\n'`，并在 `module.exports` 追加 `__attachHostLocale: attachHostLocale`；
   - L98（`const h = React.createElement`）之后定义并立即钉死默认语言：

```js
const setSmokeLocale = (id) => {
  const stub = { getSnapshot: () => ({ active: id, locales: [], revision: 1 }), subscribe: () => () => {}, register: () => () => {} }
  mod.mod.__attachHostLocale(stub)
  mod.comps.__attachHostLocale(stub)
}
setSmokeLocale('en')
```

   - 在 `issue57 R3：Agent 集成卡` describe 内追加多语 SSR 用例（覆盖 Q11「Agent 卡」跟随宿主语言；`DICTS` 已在 T2b 顶部导入）：

```js
  it('SSR：多语言跟随宿主（zh / ru；T5 阶段 ru 经回退链落英文，T6 后取俄语词典）', () => {
    const store = components.__createSessionGateStore()
    store.attach(stubController({ sessionTools: true, sessionPrompt: true }))
    try {
      for (const id of ['zh', 'ru']) {
        setSmokeLocale(id)
        const html = renderToString(h(components.__AgentCard, { store }))
        const dict = DICTS[id] ?? DICTS.en
        assert.ok(html.includes(dict['settings.agent.title']), `${id} 标题缺失`)
        assert.ok(html.includes(dict['settings.agent.label']), `${id} 标签缺失`)
        assert.ok(html.includes(dict['settings.agent.desc']), `${id} 描述缺失`)
      }
    } finally {
      setSmokeLocale('en')
    }
  })
```

3. 注释同步：`client-render-smoke.test.mjs` L284「node 环境 browserLang()=en」→「文件顶部 setSmokeLocale('en') 钉死」；L310 同理；`client-upgrade-flow.test.mjs` L156「browserLang()」→「文件顶部 useUiLocale('en') 钉死」。
4. 环境无关判据（红→绿）：`LC_ALL=ja_JP.UTF-8 LANG=ja_JP.UTF-8 node --test tests/client-render-smoke.test.mjs; echo "exit=$?"`——T5 前 exit 1（基线实测：红在「EN 字面」用例），T5 后 exit 0。再跑全量：`(LC_ALL=ja_JP.UTF-8 LANG=ja_JP.UTF-8 nice -n 19 ionice -c3 npm test > "$L/T5-ja.log" 2>&1; echo "EXIT=$?" >> "$L/T5-ja.log") &` → `EXIT=0`；红到的文件按同法补 `useUiLocale` 后重跑。
5. `npm run lint`；提交 `test(i18n): 文案断言测试显式设定界面语言，环境无关（ADR-0041 T5）`。

### T6 八语落地（守卫升级 → 术语表文档 → 六语词典 → 插件元信息；同一提交）

**Consumes**：T2–T5。**Produces**：`DICTS` 八语、`DICT_IDS` 八项；`locale/{ja,es,fr,de,ru,pt}.json`；`docs/i18n.md`。

1. 守卫先行：`tests/client-i18n.test.mjs` 全文替换为：

```js
/**
 * i18n 完整性审计（0.10.5 建；ADR-0041 升级为八语）：client 侧全部 lookup("key") 直接量必须落在
 * 词典定义内；八语键集逐键相等（ADR-0026 的 ZH↔EN 对等推广到八语）；每键占位符集合八语一致；
 * 无空值；非中文词典零汉字（抓漏翻）；死键反向守卫覆盖全部词典与递归 consumer 扫描（豁免词典目录）。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'
import { LOCALES } from '../src/client/locale-state.js'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '../src/client')
const norm = (p) => p.split(sep).join('/')
const inDicts = (p) => norm(relative(clientDir, p)).startsWith('dicts/')
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('八语词典结构', () => {
  it('词典目录恰为八语，与语言解析的 LOCALES 一致', () => {
    assert.deepEqual([...DICT_IDS].sort(), [...LOCALES].sort())
    assert.equal(DICT_IDS.length, 8)
  })
  it('八语键集逐键相等（中英同步防回归门的推广）', () => {
    const enKeys = Object.keys(DICTS.en).sort()
    for (const id of DICT_IDS) assert.deepEqual(Object.keys(DICTS[id]).sort(), enKeys, `${id} 键集与 en 不等`)
  })
  it('每键占位符集合八语一致', () => {
    for (const key of Object.keys(DICTS.en)) {
      for (const id of DICT_IDS) assert.deepEqual(placeholders(DICTS[id][key]), placeholders(DICTS.en[key]), `${id}:${key}`)
    }
  })
  it('无空值且全为字符串', () => {
    for (const id of DICT_IDS) for (const [key, value] of Object.entries(DICTS[id])) assert.ok(typeof value === 'string' && value !== '', `${id}:${key}`)
  })
  it('非中文词典零汉字（抓漏翻）', () => {
    for (const id of DICT_IDS) {
      if (id === 'zh') continue
      const leak = Object.entries(DICTS[id]).filter(([, v]) => /\p{Script=Han}/u.test(v)).map(([k]) => k)
      assert.deepEqual(leak, [], `${id} 含汉字: ${leak.join(',')}`)
    }
  })
})

const auditTargets = [
  '../src/client/main.jsx', '../src/client/op-outcome.js', '../src/client/operations.js', '../src/client/chrome.jsx', '../src/client/card.jsx',
  '../src/client/favorite-zone.jsx', '../src/client/zone-chips.jsx', '../src/client/operations-card.jsx',
  '../src/client/version-chip.jsx', '../src/client/detail-modal.jsx', '../src/client/installed-tab.jsx',
  '../src/client/market-tab.jsx', '../src/client/settings-tab.jsx',
]

for (const file of auditTargets) {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8')
  const used = new Set()
  for (const m of src.matchAll(/lookup\((["'])([^"'`]+)\1/g)) {
    const k = m[2]
    if (!k.endsWith('.')) used.add(k)
  }
  describe(`i18n 完整性审计：${file.replace('../src/client/', '')}`, () => {
    it('全部 lookup 直接量键均有字典定义（防裸键名 toast 回归）', () => {
      const missing = [...used].filter((k) => !(k in DICTS.en)).sort()
      assert.deepEqual(missing, [], `缺失字典定义的键: ${missing.join(', ')}`)
    })
  })
}

describe('动态键八语在场', () => {
  it('抽查已知键在册（八语）', () => {
    for (const k of ['common.ok', 'notify.selfupgraded', 'failed.upgrade', 'guard.blocked', 'op.degraded', 'notify.buildApprovalPending', 'notify.verb.upgrade', 'notify.verb.install', 'restart.done.ok', 'restart.done.assumed', 'restart.done.failed', 'op.kind.restart', 'err.trust.rejected', 'err.trust.unavailable', 'installed.nameTitle']) {
      for (const id of DICT_IDS) assert.ok(k in DICTS[id], `${id} 缺 ${k}`)
    }
  })
  it('动态前缀键每语至少一员', () => {
    for (const prefix of ['cat.', 'op.kind.', 'op.status.', 'op.channel.', 'settings.status.', 'installed.upgradeBatch.skipped.', 'notify.toggled']) {
      for (const id of DICT_IDS) assert.ok(Object.keys(DICTS[id]).some((k) => k.startsWith(prefix)), `${id} 缺前缀 ${prefix}`)
    }
  })
})

const DYNAMIC_PREFIX_EVIDENCE = [
  { prefix: 'cat.', anchor: 'labelKey: `cat.${id}`', where: 'market-state.js（zone-chips.jsx 经 lookup(c.labelKey) 消费）' },
  { prefix: 'op.kind.', anchor: 'lookup("op.kind." + r.kind)', where: 'operations-card.jsx' },
  { prefix: 'op.status.', anchor: 'lookup("op.status." + r.status)', where: 'operations-card.jsx' },
  { prefix: 'op.channel.', anchor: 'op.channel.${', where: 'operations-view.js（返回键串，main.jsx lookup 承接）' },
  { prefix: 'settings.status.', anchor: 'lookup(`settings.status.${', where: 'settings-tab.jsx' },
  { prefix: 'installed.upgradeBatch.skipped.', anchor: 'lookup(`installed.upgradeBatch.skipped.${', where: 'installed-updates.js' },
  { prefix: 'notify.toggled.', anchor: 'textKey: `notify.toggled.${', where: 'toggle-view.js' },
]

describe('i18n 死键反向守卫', () => {
  const consumers = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p) && !inDicts(p))
  const all = consumers.map((p) => readFileSync(p, 'utf8')).join('\n')

  it('动态前缀证据锚在位（前缀名单不烂尾）', () => {
    assert.ok(consumers.length >= 44, `consumer 扫描面 ${consumers.length}`)
    for (const { prefix, anchor, where } of DYNAMIC_PREFIX_EVIDENCE) {
      assert.ok(all.includes(anchor), `证据锚腐化：${where} 应含 ${anchor}——前缀 ${prefix} 的消费点已迁移，须同步更新名单`)
    }
  })

  it('每个键都有消费者（直接量或动态前缀）', () => {
    const dead = Object.keys(DICTS.en).filter((k) => !DYNAMIC_PREFIX_EVIDENCE.some((d) => k.startsWith(d.prefix)) && !all.includes(`"${k}"`) && !all.includes(`'${k}'`) && !all.includes('`' + k + '`'))
    assert.deepEqual(dead, [], `死键: ${dead.join(',')}`)
  })
})
```

   红确认：`node --test tests/client-i18n.test.mjs` → exit 1，红在「词典目录恰为八语」（`DICT_IDS.length` 为 2）。
2. 新建 `docs/i18n.md`（英文在前、中文在后）：① Locale status table（zh/en 人工；ja/es/fr/de/ru/pt 机器翻译初稿，欢迎修正 PR）；② 术语对照表 = 附录 A 原样；③ 配套约定（专名保留、代码/路径原样、占位符随语序、按钮动词/通知完成态、标点习惯）；④ 加键流程（八语同改，守卫清单）；⑤ 修译文流程（改 `src/client/dicts/<locale>.js` 一个文件，`node --test tests/client-i18n.test.mjs`）。
3. 六语词典：新建 `src/client/dicts/ja.js`、`es.js`、`fr.js`、`de.js`、`ru.js`、`pt.js`，各 `export const JA = {…}` 等，**键与键序逐行同 `en.js`（340 键）**，按 `docs/i18n.md` 术语表与配套约定翻译；`index.js` 改为：

```js
// 词典目录（GLOSSARY「词典」，ADR-0041）：每语一份文件；键集逐键相同由 tests/client-i18n.test.mjs 守卫。
import { ZH } from "./zh.js";
import { EN } from "./en.js";
import { JA } from "./ja.js";
import { ES } from "./es.js";
import { FR } from "./fr.js";
import { DE } from "./de.js";
import { RU } from "./ru.js";
import { PT } from "./pt.js";

const DICTS = Object.freeze({ zh: ZH, en: EN, ja: JA, es: ES, fr: FR, de: DE, ru: RU, pt: PT });
const DICT_IDS = Object.freeze(Object.keys(DICTS));

export { DICTS, DICT_IDS, ZH, EN, JA, ES, FR, DE, RU, PT };
```

4. 在 `tests/client-locale-state.test.mjs` 末尾追加：

```js
describe('八语全键可解析', () => {
  it('每个语种逐键 lookup 不回裸键名', () => {
    for (const id of LOCALES) {
      attachHostLocale(fakeHost(id).service)
      const bare = Object.keys(DICTS.en).filter((k) => lookup(k) === k)
      assert.deepEqual(bare, [], `${id} 回裸键名: ${bare.join(',')}`)
    }
  })
  it('每语 lookup 取到本语词典值', () => {
    for (const id of LOCALES) {
      attachHostLocale(fakeHost(id).service)
      assert.equal(lookup('tab.installed'), DICTS[id]['tab.installed'])
    }
  })
})
```

5. 插件元信息：新建 `locale/ja.json`、`es.json`、`fr.json`、`de.json`、`ru.json`、`pt.json`，结构同 `en.json`（`{"meta":{"title","description"}}`），title 以「Plugin Marketplace (dsh-m)」为基按术语表本地化并保留「(dsh-m)」，description 翻译 `en.json` 的英文描述；`scripts/assert-pack.mjs` REQUIRED 的 `'locale/zh.json',` 之后补六行 `'locale/ja.json',` 等。
6. 验证：`node --test tests/client-i18n.test.mjs tests/client-locale-state.test.mjs tests/client-locale-wiring.test.mjs tests/client-hardcoded-cjk.test.mjs` → exit 0；`export npm_config_cache=$WS/.dsh-research/npm-cache-dshm; node scripts/assert-pack.mjs` → exit 0；`node scripts/check-client-imports.mjs` → 「53 个文件零未解析引用」；`npm run build`；`LC_ALL=ja_JP.UTF-8 LANG=ja_JP.UTF-8 node --input-type=module -e 'const {lookup}=await import("./src/client/i18n.js");console.log(lookup("tab.installed"))'` → 输出 ja 词典的 `tab.installed` 值（非「已装」）；`npm run lint`；全量 `npm test` → `EXIT=0`。
7. 提交 `feat(i18n): 八语词典与插件元信息，八语对等守卫（issue #103，ADR-0041 T6）`。

### T7 mutants 登记与全杀（须先提交 T6）

向 `scripts/mutants.json` 的 `mutants` 数组追加（needle 须在文件中恰好出现一次；三个词典变异的 needle 在执行时取各语文件中对应整行原文）：

| id | file | needle → replacement | suite | expect |
|---|---|---|---|---|
| `locale-unresolved-falls-to-zh` | `src/client/locale-state.js` | `return LOCALES.includes(primary) ? primary : "en";` → `…"zh";` | client-locale-state | 推断不出取英文 |
| `host-locale-ignored` | `src/client/locale-state.js` | `if (host && typeof host.getSnapshot === "function") {` → `if (false) {` | client-locale-state | 宿主语言优先 |
| `lookup-fallback-drops-english` | `src/client/i18n.js` | `return interpolate(dict[key] ?? dicts.en[key] ?? key, params);` → `return interpolate(dict[key] ?? key, params);` | client-locale-state | 回退链 |
| `content-lang-always-english` | `src/client/i18n.js` | `return currentLocale() === "zh" ? "zh" : "en";` → `return "en";` | client-locale-state | 界面语言为中文取中文内容 |
| `lookup-ignores-active-locale` | `src/client/i18n.js` | `return translateWith(DICTS, currentLocale(), key, params);` → `return translateWith(DICTS, "en", key, params);` | client-locale-state | 每语 lookup 取到本语词典值 |
| `host-handle-dropped` | `src/client/main.jsx` | `c.effect(() => attachHostLocale(c.locale), "dshm-locale-handle");` → `void 0;` | client-locale-wiring | 挂接句柄 |
| `register-only-two-locales` | `src/client/main.jsx` | `return c.locale.register("dshm", DICTS);` → `return c.locale.register("dshm", { zh: DICTS.zh, en: DICTS.en });` | client-locale-wiring | 注册八语词典 |
| `panel-locale-subscription-dropped` | `src/client/main.jsx` | `useLocaleRevision();` → `void 0;` | client-locale-wiring | 面板根订阅语言修订号 |
| `cjk-scanner-regex-dead` | `tests/helpers/scan-cjk.mjs` | `const HAN = /\p{Script=Han}/u;` → `const HAN = /\p{Script=Han}(?!x)x/u;` | client-hardcoded-cjk | 扫描器红队自证 |
| `dict-parity-ja-extra-key` | `src/client/dicts/ja.js` | `"market.title":` 所在整行 → 同行追加 `"zz.probe": "x",` | client-i18n | 八语键集逐键相等 |
| `dict-placeholder-ru-drift` | `src/client/dicts/ru.js` | 任一含 `{n}` 的键整行 → 把 `{n}` 改 `{m}` | client-i18n | 每键占位符集合八语一致 |
| `dict-han-leak-in-en` | `src/client/dicts/en.js` | `"tab.installed": "Installed",` → `"tab.installed": "已装",` | client-i18n | 非中文词典零汉字 |

`suite` 写法：`["tests/<file>.test.mjs"]`。每项先 `node scripts/mutate.mjs --only <id>` 见 `killed`，再整套 `node scripts/mutate.mjs --json "$L/T7-mutants.json"` → exit 0、整套 **31/31 killed**（既有 19 + 本次新增 12；与全量 `npm test` 不同机并发；跑前 chrome 清零）。提交 `test(i18n): 八语守卫 mutants 登记（ADR-0041 T7）`。

### T8 文档包

1. 新建 `docs/adr/0041-ui-locale-follows-host-eight-languages.md`，沿用 ADR-0026 形式：标题 `# 界面语言跟随宿主与八语词典（issue #103，ADR-0041）`；背景（#103 事实 + 宿主 locale 公开面 + 「只写不读」现状）；`## 我们决定（2026-12-16，grill 决议 Q1–Q12）` 列 12 条（逐条对应共识摘要，含七条默认口径与本计划「三处微调」）；`## Considered Options`（硬依赖宿主 locale / 只扩嗅探不接服务 / 允许缺键回退英文 / 按语种懒加载分包 / 用 private 的 translate / 操作记录存键而非定格译文 / peer 依赖 locale 包——各写否决理由）；`## Consequences`（GLOSSARY 七词条；CODING-STANDARDS 改写；测试显式语言；非中英用户界面语言变化；包体全量内联，增量以 0.13.0 CHANGELOG 实测条目为准；范围外三层立 issue；计划指针 `docs/plans/2026-12-16-issue103-ui-locale-eight-languages-implementation-plan.md`）。
2. `docs/adr/0023-client-shell-component-seams.md` 文末追加：`## 修订（2026-12-16，ADR-0041）`——词典出仓至 `src/client/dicts/` 每语一文件，`i18n.js` 只留查询门面，`browserLang` 退役，语言解析另立 `src/client/locale-state.js`。
3. `docs/CODING-STANDARDS.md`：L12 句尾「并有双字典在场断言」→「并有八语在场断言（ADR-0041）」；L45 整行替换为：「- 真 lookup（i18n 纯字典）的 client 测试一律**显式设定界面语言**（`tests/helpers/ui-locale.mjs` 的 `useUiLocale(id)`：断言中文用 `"zh"`、其余用 `"en"`），不依赖 node 的 `navigator.language`（它随 `LC_ALL`/`LANG` 漂移；完成判据之一是 `LC_ALL=ja_JP.UTF-8` 下全量仍绿）。双语容忍写法退役（ADR-0041）。」
4. `docs/CODING-STANDARDS-REVIEW.md`：L13「须同役补双字典 `in` 断言」→「须同役补八语 `in` 断言」；L21 →「- [ ] i18n 八语键集同步（守卫 `tests/client-i18n.test.mjs`）；词典目录之外零汉字/全角标点字面量（守卫 `tests/client-hardcoded-cjk.test.mjs`）；文案改动有源锚」。
5. `docs/DESIGN.md` L103 与 L95「UI 完整双语字典」后各加「（2026-12-16 追记：已由 ADR-0041 落地为八语跟随宿主）」。
6. `AGENTS.md`「Owning code and tests」加两行：语言解析与回退链 = `src/client/locale-state.js` + `src/client/i18n.js`（tests: `tests/client-locale-state.test.mjs`、`client-locale-wiring.test.mjs`）；词典目录 `src/client/dicts/`（八语对等守卫 `tests/client-i18n.test.mjs`、零硬编码守卫 `tests/client-hardcoded-cjk.test.mjs`）。
7. `GLOSSARY.md`（已改）与本计划文件 `docs/plans/2026-12-16-issue103-ui-locale-eight-languages-implementation-plan.md` 一并提交（确保 T13 `release.mjs` 干净树检查通过，REVIEW 第 28 条）。验证：`npm run lint` → exit 0。提交 `docs(i18n): ADR-0041 与编码标准、术语表、计划、导航同步（issue #103）`。

### T9 版本 bump 0.13.0

1. `package.json` `version` → `0.13.0`；`export npm_config_cache=$WS/.dsh-research/npm-cache-dshm; npm install --package-lock-only --ignore-scripts` 同步 lock 两处；`node --input-type=module -e 'import { readFileSync } from "node:fs"; import { lockVersionMismatch } from "./scripts/release-lock.mjs"; console.log(lockVersionMismatch(JSON.parse(readFileSync("./package.json","utf8")), JSON.parse(readFileSync("./package-lock.json","utf8"))) ?? "lock 一致")'` → `lock 一致`。
2. 验证后提交 `chore(release): 0.13.0`。

### T10 八语探针脚本 `scripts/probe-ui-locale.mjs`

**Consumes**：T6 `DICTS`。**Produces**：与 know-how 049 `dshm-panel-probe.cjs` 同契约的探针（供 `rerun-host-matrix.sh` 的 `PANEL_PROBE` 调用；`steps.fatal` 兼作语言断言失败的透出通道）。设计要点：宿主 `setLocale` 会持久化偏好到用户设置文档（后续 context 被 `adopt(host)` 覆盖），故**阶段 A**（`PROBE_CHECK_BROWSER_INIT=1`，仅首次全新 profile）单测一次无偏好时的浏览器嗅探（`ja-JP` → 日语）；**阶段 B**在单个 context 内保持面板打开，经设置菜单依次切换八语并验证面板实时更新（同时覆盖八语矩阵与实时切换，单 context 远低于矩阵 240s 超时）；`openMarket` 完整沿用 049 `dshm-panel-probe.cjs` 的 `sleep(1200)` + `elementFromPoint` `clear` 判定 + 首点失败二次点击兜底。

```js
#!/usr/bin/env node
// probe-ui-locale.mjs —— 隔离宿主上的界面语言探针（ADR-0041；只读，不改任何文件）。
// 契约同 know-how 049 的 dshm-panel-probe.cjs（rerun-host-matrix.sh 经 PANEL_PROBE 调用）：
//   用法：node scripts/probe-ui-locale.mjs <宿主 URL（含 ?token=）> <前截图> <后截图>
//   必填：CHROME_EXE；可选：PLAYWRIGHT_CORE（缺省本仓 node_modules/playwright-core）、
//   PROBE_TAGS（逗号分隔语种子集，缺省八语）、PROBE_CHECK_BROWSER_INIT=1（全新 profile 无偏好时先测一次 ja-JP 浏览器嗅探）
// 输出 JSON（stdout）。矩阵契约字段：steps.panelOpenedFirst / steps.panelOpened / steps.panelText / consoleErrors /
//   pageErrors / steps.fatal（探针异常**或语言断言失败**——矩阵只认这几项，语言断言失败经 fatal 透出为硬断言失败）。
//   扩展字段：steps.browserInit（可选）、steps.locale[]（每语 id/ok/lang/missing/leaked/bareKeys/screenshot）、steps.liveSwitch。
// 退出码：0 全过；1 参数错误；2 语言断言失败；3 探针异常。
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const { DICTS } = await import(new URL('../src/client/dicts/index.js', import.meta.url))
const require = createRequire(import.meta.url)
const coreEntry = process.env.PLAYWRIGHT_CORE || join(repo, 'node_modules', 'playwright-core')
const EXE = process.env.CHROME_EXE
const [URL_APP, SHOT_PRE, SHOT_POST] = process.argv.slice(2)
if (!EXE || !URL_APP || !SHOT_PRE || !SHOT_POST) {
  console.error('用法：CHROME_EXE=<chrome> node scripts/probe-ui-locale.mjs <URL> <前截图> <后截图>')
  process.exit(1)
}
const SHOT_DIR = dirname(SHOT_POST)
/** 宿主 @deepseek-ai/dsh-client-locale 注册的八语原生标签（与设置页语言下拉项一一对应）。 */
const NATIVE_LABEL = {
  en: 'English', zh: '中文', ja: '日本語', es: 'Español',
  fr: 'Français', de: 'Deutsch', ru: 'Русский', pt: 'Português',
}
const IDS = process.env.PROBE_TAGS ? process.env.PROBE_TAGS.split(',') : Object.keys(NATIVE_LABEL)
const TABS = ['tab.market', 'tab.installed', 'tab.settings']
const BARE_KEYS = Object.keys(DICTS.en).filter((k) => k.length >= 6)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const { chromium } = require(coreEntry)

/** 沿用 049 dshm-panel-probe.cjs：循环关遮罩直到 .dshm-entry 中心命中自身，首点未开再兜底点一次。 */
async function openMarket(page) {
  for (let i = 0; i < 5; i++) {
    const cont = page.getByRole('button', { name: /^(Continue|继续|続行|Continuar|Continuer|Weiter|Продолжить|Continua)$/ })
    if ((await cont.count()) > 0) await cont.first().click({ timeout: 5000 }).catch(() => {})
    else await page.keyboard.press('Escape')
    await sleep(1200)
    const state = await page.evaluate(() => {
      const el = document.querySelector('.dshm-entry')
      if (!el) return 'no-entry'
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return hit === el || el.contains(hit) ? 'clear' : 'blocked'
    })
    if (state === 'clear') break
  }
  try {
    await page.locator('.dshm-entry').first().click({ timeout: 8000 })
  } catch {
    await page.evaluate(() => document.querySelector('.dshm-entry')?.click())
  }
  const first = await page.waitForSelector('.dshm-panel', { timeout: 6000 }).then(() => true).catch(() => false)
  if (!first) {
    await page.locator('.dshm-entry').first().click({ timeout: 8000 }).catch(() => {})
  }
  const opened = first || await page.waitForSelector('.dshm-panel', { timeout: 15000 }).then(() => true).catch(() => false)
  return { first, opened }
}

async function switchHostLocale(page, id) {
  await page.locator('button[aria-haspopup="dialog"]').first().click({ timeout: 8000 })
  await page.waitForSelector('[role="dialog"][aria-modal="true"]', { timeout: 10000 })
  await page.locator('[role="dialog"] button[aria-haspopup="menu"]').first().click({ timeout: 8000 })
  await page.locator('[role="menu"] [role="menuitem"]').filter({ hasText: NATIVE_LABEL[id] }).first().click({ timeout: 8000 }).catch(async () => {
    await page.getByText(NATIVE_LABEL[id], { exact: true }).last().click({ timeout: 8000 })
  })
  await page.keyboard.press('Escape')
  const wantLang = id === 'zh' ? 'zh-CN' : id
  await page.waitForFunction(
    ({ tab, lang }) => document.documentElement.lang === lang && ((document.querySelector('.dshm-panel') || {}).innerText || '').includes(tab),
    { tab: DICTS[id]['tab.installed'], lang: wantLang },
    { timeout: 15000 },
  )
  await sleep(400)
}

async function checkLocale(page, id) {
  const rec = { id, ok: false, lang: null, missing: [], leaked: [], bareKeys: [], screenshot: null }
  rec.lang = await page.evaluate(() => document.documentElement.lang)
  const wantLang = id === 'zh' ? 'zh-CN' : id
  if (rec.lang !== wantLang) rec.missing.push(`html.lang=${rec.lang}!=${wantLang}`)
  const entryTitle = await page.locator('.dshm-entry').first().getAttribute('title')
  if (entryTitle !== DICTS[id]['market.title']) rec.missing.push(`entry title=${entryTitle}`)
  const panelText = await page.evaluate(() => (document.querySelector('.dshm-panel') || {}).innerText || '')
  const bodyText = await page.evaluate(() => document.body.innerText)
  if (!panelText.includes(DICTS[id]['title.full']) && !panelText.includes(DICTS[id]['title.panel'])) rec.missing.push('title')
  for (const k of TABS) if (!panelText.includes(DICTS[id][k])) rec.missing.push(k)
  if (id !== 'zh') for (const k of TABS) if (panelText.includes(DICTS.zh[k])) rec.leaked.push(k)
  rec.bareKeys = BARE_KEYS.filter((k) => bodyText.includes(k))
  rec.screenshot = join(SHOT_DIR, `locale-${id}.png`)
  await page.screenshot({ path: rec.screenshot, fullPage: false })
  rec.ok = rec.missing.length === 0 && rec.leaked.length === 0 && rec.bareKeys.length === 0
  return { rec, panelText }
}

const out = { consoleErrors: [], pageErrors: [], steps: { fatal: null, panelOpenedFirst: false, panelOpened: false, panelText: '', browserInit: null, locale: [], liveSwitch: null } }
let failed = false
let browser
try {
  browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  // 阶段 A：全新 profile 无偏好时，验证浏览器语言嗅探初始落日语（不落中文）
  if (process.env.PROBE_CHECK_BROWSER_INIT === '1') {
    const ctxInit = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ja-JP' })
    const pInit = await ctxInit.newPage()
    pInit.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(`[init-ja] ${String(m.text()).slice(0, 4000)}`) })
    pInit.on('pageerror', (e) => out.pageErrors.push(`[init-ja] ${String((e && e.message) || e).slice(0, 300)}`))
    await pInit.goto(URL_APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await pInit.waitForFunction(() => !!document.querySelector('.dshm-entry'), { timeout: 60000 })
    await sleep(1500)
    const { opened } = await openMarket(pInit)
    const { rec } = await checkLocale(pInit, 'ja')
    rec.opened = opened
    out.steps.browserInit = rec
    if (!opened || !rec.ok) failed = true
    await ctxInit.close()
  }
  // 阶段 B：单 context 保持面板打开，经设置菜单依次切换八语，同时验证八语矩阵与实时切换
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(`[live] ${String(m.text()).slice(0, 4000)}`) })
  page.on('pageerror', (e) => out.pageErrors.push(`[live] ${String((e && e.message) || e).slice(0, 300)}`))
  await page.goto(URL_APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('.dshm-entry'), { timeout: 60000 })
  await sleep(1500)
  await page.screenshot({ path: SHOT_PRE, fullPage: false })
  const { first, opened } = await openMarket(page)
  out.steps.panelOpenedFirst = first
  out.steps.panelOpened = opened
  if (!opened) throw new Error('面板未打开')
  for (const id of IDS) {
    await switchHostLocale(page, id)
    const { rec, panelText } = await checkLocale(page, id)
    out.steps.locale.push(rec)
    if (id === 'en') out.steps.panelText = panelText.slice(0, 600)
    if (id === 'ru') {
      out.steps.liveSwitch = { ok: rec.ok, reason: rec.ok ? null : rec.missing.join(',') }
      await page.screenshot({ path: SHOT_POST, fullPage: false })
    }
    if (!rec.ok) failed = true
  }
  await context.close()
} catch (e) {
  out.steps.fatal = String((e && e.message) || e).slice(0, 300)
}
if (browser) await browser.close()
if (!out.steps.fatal && failed) {
  const bad = out.steps.locale.filter((r) => !r.ok).map((r) => `${r.id}:${[...r.missing, ...r.leaked.map((k) => `leak:${k}`), ...r.bareKeys.map((k) => `bare:${k}`)].join(',')}`)
  const initBad = out.steps.browserInit && !out.steps.browserInit.ok ? `browserInit:${out.steps.browserInit.missing.join(',')}` : ''
  out.steps.fatal = `locale-assertions: ${[initBad, ...bad].filter(Boolean).join(' | ')}`
}
console.log(JSON.stringify(out))
process.exit(out.steps.fatal ? 2 : 0)
```

验证：`node --check scripts/probe-ui-locale.mjs` → exit 0；`CHROME_EXE=x node scripts/probe-ui-locale.mjs`（缺参）→ exit 1 且打印用法。提交 `test(i18n): 八语界面语言探针 scripts/probe-ui-locale.mjs（ADR-0041 T10）`。

### T11 预发版隔离实测（049 runbook；先过资源门禁 `bash 01_docs/agent-ops/tools/resource-gate.sh --port 3095`）

1. 隔离 profile（首次模板启动因 3080 被占用而 `EADDRINUSE`——049 预期；profile 仍被建出）：

```bash
L="$WS/.dsh-research/tmp-issue103"; mkdir -p "$L/pack" "$L/state"
DSH_BIN=$HOME/.local/share/dsh-runtime/node_modules/.bin/dsh
export DSH_HOME="$L/iso-home"; timeout 120 "$DSH_BIN" issue103 --from-default-profile web > "$L/profile-create.log" 2>&1; unset DSH_HOME
test -f "$L/iso-home/profiles/issue103/cordis.yml" && test -f "$L/iso-home/profiles/issue103/pnpm-workspace.yaml" && echo "profile 就绪"
(cd "$L/iso-home/profiles/issue103" && $HOME/.local/share/pnpm/pnpm add dsh-m > "$L/pnpm-add.log" 2>&1)
node -e 'const f=process.argv[1]+"/package.json";const p=require(f);p.dsh=p.dsh||{};p.dsh.profile=p.dsh.profile||{};p.dsh.profile.bundles=[...new Set([...(p.dsh.profile.bundles||[]),"dsh-m"])];require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\n")' "$L/iso-home/profiles/issue103"
export npm_config_cache=$WS/.dsh-research/npm-cache-dshm
cd "$REPO" && npm pack --pack-destination "$L/pack" > "$L/pack.log" 2>&1 && tar -xzf "$L/pack/dsh-m-0.13.0.tgz" -C "$L/pack"
```

2. 矩阵 + 探针（后台托管，串行）：

```bash
ISO_HOME="$L/iso-home" PROFILE=issue103 PORT=3095 DSH_BIN="$DSH_BIN" LABEL=pre-0.13.0 \
PKG_DIR="$L/pack/package" CHROME_EXE=$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | sort -V | tail -1) \
PANEL_PROBE=$REPO/scripts/probe-ui-locale.mjs PROBE_CHECK_BROWSER_INIT=1 OUT_ROOT="$L/rerun-out" \
bash $WS/01_docs/dsh-intall-know-how/tools/rerun-host-matrix.sh > "$L/matrix-pre.log" 2>&1; echo "EXIT=$?" >> "$L/matrix-pre.log"
```

   判据：`matrix-pre.log` 尾 `EXIT=0` 且含「✓ 硬断言全部通过」；`$L/rerun-out/pre-0.13.0/panel.json` 的 `steps.browserInit.ok:true`、`steps.locale` 八项 `ok:true`、`steps.liveSwitch.ok:true`、`consoleErrors`/`pageErrors` 皆空；`summary.json` 的 `verdict: "PASS"`、`installed: "0.13.0"`。截图 `locale-*.png` 留档。探针红或选择器失配（如 `settings.launcher` 被他插件接管）→ 停下报告，不改断言凑绿。
3. 包体实测：`ls -l lib/client.js`，把 `(字节数 − 377427) / 1024` 取整写入 `$L/bundle-size.txt`（T12 引用）。
4. chrome 清零 `test "$(pgrep -c chrome || true)" = 0`；端口释放 `test "$(ss -ltn | grep -c ':3095 ' || true)" = 0`。

### T12 CHANGELOG 0.13.0 双语顶条 + 发版预检

**前置**：运行时代码（`src`、`locale`、`package.json`、`scripts/build.mjs`）自 T11 实测起不再变——「实测」sha 绑定要求。

1. 取数：`S=$(git rev-parse --short HEAD)`（须等于 T11 实测时的 HEAD）；T7 mutants 的 `killed/total`；T11 的八语结果与包体增量。
2. `CHANGELOG.md` 中文区（`## 中文` 之后、0.12.32 之前）与英文区（`## English` 之后）各插一条（**分项计数，不写全量总数**；中英对齐；`S` 与增量按上一步实数填入）：

```markdown
### 0.13.0 新增：界面语言跟随宿主八语 + 词典外硬编码清零（issue #103，ADR-0041）

- **feat(i18n)**：市场面板界面语言跟随 DSH 宿主当前语言，八语词典（zh/en/ja/es/fr/de/ru/pt）逐键对等；宿主未提供语言服务时按浏览器语言推断，推断不出取英文——非中英环境不再落入中文界面。ja/es/fr/de/ru/pt 为机器翻译初稿，欢迎修正 PR（流程见 `docs/i18n.md`）。
- **feat(i18n)**：词典之外的客户端硬编码文案与全角标点胶水全部收编为词典键；日期格式随界面语言。
- **修复（issue #103）**：`browserLang()` 二分判定退役；侧栏入口、面板、工具卡片视图、Agent 集成卡同语种。
- **兼容性**：manifest `dsh.client.inject` 增 `@deepseek-ai/dsh-client-locale`（仅决定激活顺序）；零新增 npm 依赖；`engines.dsh` 不变；宿主无 locale 服务时走浏览器语言嗅探。用户可见变化：非中英浏览器语言的界面由中文变为英文（或其本语言）；英文界面的全角标点改半角。回退面：revert 本版本提交 + 版本递增。
- **已知限制**：宿主回传的错误文案/指引、收录条目描述与分类标签、工具结果里的模型面文案仍为中英或中文（另立 issue）。
- **测试**：新增守卫 3 个文件（`tests/client-locale-state.test.mjs`、`tests/client-locale-wiring.test.mjs`、`tests/client-hardcoded-cjk.test.mjs`），`tests/client-i18n.test.mjs` 升级为八语对等/占位符/零汉字/死键守卫；源锚迁移 12 个测试文件；新增 mutants 12 项，整套 31/31 killed（ADR-0041）。
- **实测**：在打包自 `S` 的代码状态上：(1) 隔离 web 宿主（049 runbook，端口 3095）无偏好 `ja-JP` 嗅探 ok、八语逐一切换 `steps.locale` 8/8 ok、面板开着时切到 Русский 实时生效、零 pageErrors/consoleErrors；(2) `LC_ALL=ja_JP.UTF-8` 下全量 `npm test` 通过；(3) bundle 增量 X KB（377,427 → Y 字节）。**未验证**：宿主缺少 locale 服务的真实旧版本宿主（以 node 级回退用例为据）。
```

   英文镜像（`### 0.13.0 Added: UI locale follows the host in eight languages (issue #103, ADR-0041)`），`- **Verification**:` 行内含反引号 `S`。
3. `npm run check-release`（无 `DSHM_RELEASE`）：除「tag 缺失」类提示外零错误；`npm run lint` → exit 0。提交 `docs(changelog): 0.13.0 双语顶条（issue #103，ADR-0041）`。

### T13 🛑 发版（公开动作——执行到此停下，等主人批准）

```bash
cd "$REPO" && export npm_config_cache=$WS/.dsh-research/npm-cache-dshm
L="$WS/.dsh-research/tmp-issue103"
set -o pipefail; npm run release 2>&1 | tee "$L/release.log"; echo "EXIT=${PIPESTATUS[0]}"
```

判据 `EXIT=0`。随后 `bash $WS/01_docs/dsh-intall-know-how/tools/release-monitor.sh iasiv5/dsh-m v0.13.0 dsh-m 0.13.0 publish.yml` 至三阶段通过；镜像同步 `curl -s -X PUT "https://registry-direct.npmmirror.com/dsh-m/sync?sync_upstream=true"`。一过性 `EALLOWSCRIPTS` 先同命令复跑。

### T14 🛑 发版后验证与公开动作（三个批准点）

1. **上架版本复测**（隔离，无需批准；先过资源门禁）：`(cd "$L/iso-home/profiles/issue103" && $HOME/.local/share/pnpm/pnpm add dsh-m@0.13.0)`；同 T11 第 2 步命令但**不带 `PKG_DIR`、不设 `PROBE_CHECK_BROWSER_INIT`**、`LABEL=post-0.13.0`；判据：`matrix-post.log` 尾 `EXIT=0` 且含「`B 版本核对：dsh-m 0.13.0`」与「✓ 硬断言全部通过」，`panel.json` 的 `steps.locale` 八项 `ok:true`、`steps.liveSwitch.ok:true`、零错误，`summary.json` 的 `verdict: "PASS"`（无 `PKG_DIR` 时 `installed` 字段为 `null`，属矩阵脚本既有行为）。
2. **🛑 批准点 A——升级在役 3080**：待 dist-tag 翻转后 `dshm_upgrade(pkg="dsh-m")`；重启与否以 `dshm_upgrade` 返回的 `activation` 字段为准（`client-only` → 硬刷新即生效；`restart-required`/`unknown` → 征得主人同意后调用 `dshm_restart`，当轮收尾、核验放下一轮）。生效后先跑 **3080 只读构建指纹探针**（037 §7 取数口，已实测免认证 GET 200；升级前基线 `dshm-locale-handle` = 0、`toolview.update.upgradableLatest` = 0、`"dshm-locale"` = 1）：

```bash
curl -s -m 15 http://127.0.0.1:3080/ > "$L/p3080.html"
U=$(grep -oE 'plugins/\?\?[^"]*dsh-m/client\.js[^"]*' "$L/p3080.html" | head -1 | sed 's/&amp;/\&/g')
curl -s -m 30 "http://127.0.0.1:3080/$U" > "$L/p3080-bundle.js"
grep -q 'dshm-locale-handle' "$L/p3080-bundle.js" && grep -q 'toolview.update.upgradableLatest' "$L/p3080-bundle.js" && echo "✓ 3080 已下发 0.13.0 构建"
```

   指纹通过后，主人在 3080 上切到 Русский 开一次市场（及官方插件页看 Agent 卡）再切回（两分钟过目）。
3. **🛑 批准点 B——#103 回帖与关闭**：先读 `01_docs/dsh-m-registry-playbook.md`「bug issue 回帖定式」（L154 起）起草，内容含根因、0.13.0 已修、八语跟随宿主、俄语为机翻初稿并链接 `docs/i18n.md` 邀请修正、第二点（工具输出中文）**未修**及后续 issue 链接；草案送主人批准后发布，随后关闭（注明「升级后仍见中文请重开」）。
4. **🛑 批准点 C——三个后续 issue**：标题与正文草案送审后创建：(a) 宿主回传文案本地化（`src/core` 84 处中文 `throw` + `host-api` 中文/guidance + `host.ts` Config 说明，需错误码协议）；(b) 内容语言缺口（registry.json 精选条目无英文描述；社区条目仅 en/zh）；(c) 模型面文案（tools/cli 中文提示语）。

### T15 清理与收尾

观察期后 `rm -rf "$L/iso-home"`（证据 `rerun-out/`、日志保留至 14 天清理）；核对 `ss -ltn | grep -c ':3095 '` 为 0；`git status --porcelain` 为空。

## 源锚迁移表（STANDARDS「搬移符号：计划期全 tests/ 锚普查」）

| # | 文件:行 | 被替换的断言 | 新断言 |
|---|---|---|---|
| 1 | client-filter-search:38–39 | `count(i18nSrc, '"filter.searchhint": "') === 2` | `for id of DICT_IDS: typeof DICTS[id]['filter.searchhint'] === 'string'`；标题改「八语落键」 |
| 2 | client-installed-updates:164–166 | i18n.js 含 zh 整句 + `"op.degraded":` 计 2 | `DICTS.zh['op.degraded'] === '<zh 整句>'` + 每语 string |
| 3 | client-installed-view:189–190 | `"installed.upgradeAll.selfLast"` 计 2 | 每语 string |
| 4 | client-operations:489–490 | `"upgrade.reconciled.done": "` 计 2 | 每语 string |
| 5 | client-render-smoke:503–505 | `"${k}":` 在 i18nSrc 且计 2（3 键循环） | 每语 string（3 键循环） |
| 6 | client-render-smoke:564–565 | `"byline.statsTitle":` 计 2；`"byline.verified":` 不在 | 每语 string；每语 `'byline.verified' in DICTS[id] === false` |
| 7 | client-render-smoke:694 | `"badge.inCurated": "精选"` 且 `"Curated"` | `DICTS.zh[…] === '精选' && DICTS.en[…] === 'Curated'` |
| 8 | client-self-check:163–164、191–193 | `!i18nSrc.includes('selfupgrade.confirm')`；两键计 2 | 每语 `in` 为 false；每语 string |
| 9 | client-img-chain:184–185 | ZH/EN 三键逐字在 i18nSrc | `DICTS.zh`/`DICTS.en` 三键逐字相等 |
| 10 | client-operations-view:263–270 | `"op.channel.host-tool": "Agent 工具"` 等三键逐字；五键名在场 | zh 三键逐字相等；五键每语 string |
| 11 | client-window-resize:133 | 读 `src/client/i18n.js` 找「拖边角调大小」 | 改读 `src/client/dicts/zh.js`（保持「中文走源结构锚、bundle 只验 ASCII 转义」纪律） |
| 12 | client-i18n:12、15 | `import { ZH, EN }`；键集并集 | T2c：`import { DICTS, DICT_IDS }`；T6：全文改写 |
| 13 | issue86-trust-triage:20、45–52 | `import { ZH, EN }`；`k in ZH && k in EN` | `import { DICTS, DICT_IDS }`；每语 `in`（T2c 给出完整替换块） |
| 14 | client-render-smoke:199 | `nameTitle: vm.nameTitle` 计 ≥1 | `nameTitleKey: vm.nameTitleKey ? lookup(vm.nameTitleKey, vm.nameTitleParams) : vm.nameTitleText` 计 ≥1 |
| 15 | client-tool-view-list:19–23、39、58–60 | `marketLabel`/`updateLabel` 中文字面 | 键 + 参数断言 + `useUiLocale('en')` 文本级 describe |
| 16 | client-operations:114–115、396、473 | 中文字面断言 | 断言原样 + 文件顶部 `useUiLocale('zh')` |
| 17 | client-installed-view:71、77、83 | `vm.nameTitle === '…（…）'` | 三字段断言 |
| 18 | client-render-smoke:284、310；client-upgrade-flow:156 | 注释提述 `browserLang()` | 注释改提述 `useUiLocale`（配合负向锚「browserLang 零出现」） |
| 19 | hooks-api:79、82；issue86:23–34、57–63；agent-card-seat:153 | 服务端协议文案直通 / `locale === 'dshm'` | **留原样**（非词典面） |

## 红绿矩阵

| 用例 | 类型 | 开工前（HEAD） | 落地后 |
|---|---|---|---|
| client-locale-state 全文件 | 红驱动 | exit 1（`ERR_MODULE_NOT_FOUND`，基线实测） | exit 0 |
| 「非中英浏览器语言不再落入中文词典」 | 红驱动 | `lookup("tab.installed")` = 已装（基线实测） | ≠ 中文值 |
| check-client-imports 子目录探针 | 红绿探针 | 子目录自由变量不被报（exit 0） | 报 `zz-dir/zz-probe.js: freeVarProbe` exit 1；删除后绿 |
| client-locale-wiring「面板根订阅语言修订号」 | 红驱动 | `MarketPanel` 无首语句订阅（首败断言） | exit 0 |
| client-locale-wiring「browserLang 退役」 | 负向锚（现状即红：符号尚在 8 行） | 计 8 | 计 0 |
| client-hardcoded-cjk「零汉字/全角标点」 | 红驱动 | offenders：19 han + 24 处 punct（12 行） | `[]` |
| client-i18n「词典目录恰为八语」 | 红驱动 | `DICT_IDS.length` = 2 | 8 |
| render-smoke「EN 字面」用例在 `LC_ALL=ja_JP` | 环境判据 | exit 1（基线实测） | exit 0 |
| 全量 `npm test` 在 `LC_ALL=ja_JP` | 环境判据 | 预期红（同上机理） | `EXIT=0` |
| 隔离探针八语 + 实时切换 | 实测 | 不适用 | 8/8 ok、liveSwitch ok、零错误 |

## 判据命令（含已实跑基线；pattern 逐字随账，取数 2026-12-16）

| 判据 | 命令 | 基线值 | 目标 |
|---|---|---|---|
| 字典键数 | `node --input-type=module -e 'const {DICTS}=await import("./src/client/dicts/index.js");console.log(Object.keys(DICTS.en).length)'` | 318（i18n.js） | 340 |
| browserLang 残留 | `grep -rn "browserLang" src/client \| wc -l` | 8 | 0 |
| 读 i18n.js 源的测试 | `grep -rlE "readFileSync.*i18n\.js" tests/ \| wc -l` | 9 | 0（window-resize 改读 dicts/zh.js，其余 8 个改 import） |
| 自由变量守卫 | `node scripts/check-client-imports.mjs` | 43 文件 | T2b 后 47、T6 后 53 |
| 词典外含汉字的客户端文件（粗筛，去注释） | 对 `src/client/*.js*`（除 i18n.js、styles.js）逐个去注释后测 `/[\u4e00-\u9fff]/` | 5 个文件（installed-tab、main、market-state、operations、tool-view） | 仅 market-state（豁免项） |
| manifest | `node -e 'const p=require("./package.json");process.exit(p.dsh.client.inject.includes("@deepseek-ai/dsh-client-locale")?0:1)'` | exit 1 | exit 0 |
| 环境无关 | `LC_ALL=ja_JP.UTF-8 LANG=ja_JP.UTF-8 node --test tests/client-render-smoke.test.mjs; echo $?` | 1（实测） | 0 |
| 全量门禁 | `npm test`（后台落盘，`tail` 见 `EXIT=0`） | 绿（T0 取数） | 绿，ja 环境亦绿 |
| 变异 | `node scripts/mutate.mjs --json "$L/T7-mutants.json"` | 19/19 | exit 0，31/31 killed（既有 19 + 新增 12） |
| 隔离实测 | T11 第 2 步矩阵命令 | — | `EXIT=0`、`verdict: PASS` |
| 发版预检 | `npm run check-release` | 未 bump | 除 tag 项外零错误 |

退出码卫生：表中带 `\|` 的过滤只用于取数显示，不作门禁；门禁用 `test "$(… || true)" = 0` 或原进程退出码；`npm test`/release 一律 `set -o pipefail` + `tee` 后读 `${PIPESTATUS[0]}`。

## 行为零变化承诺（缺省态/无记忆态与旧版的一致性口径）

| 面 | zh 用户 | en 用户 | 非中英浏览器语言用户 |
|---|---|---|---|
| 既有 318 键文案 | 字节不变（词典值零改动；胶水键复现同一字符） | 字节不变，**例外**：全角标点胶水改半角（`Links：`→`Links: `、`（…）`→` (…)`） | 界面语言由中文变为英文或其本语言（本次目的） |
| DOM 节点数 / 几何 / 样式 | 不变（同元素，只换文案来源；CSS 零改动） | 不变 | 不变 |
| 操作记录错误文案 | 文本不变，但改为**失败当时**的界面语言定格写入 | 由中文变为英文 | 随界面语言 |
| 已装卡主名 tooltip | 不变 | `名（包）`→`名 (包)` | 随界面语言 |
| 工具卡片行标签（dshm_list 视图） | 不变 | 由中文变为英文 | 随界面语言 |
| 日期格式 | `zh-CN` 不变 | 由 `zh-CN` 格式变为 `en` 格式 | 随界面语言 |
| 宿主无 locale 服务 | 走浏览器语言嗅探（原「非 en 即 zh」，现「非 zh 命中即 en」） | 同左 | 同左 |
| 包体 | 377,427 字节 → 增量见 T11 实测 | | |

## 文档同步（随实现同批）

T6 `docs/i18n.md` + T8 全部 + T12 CHANGELOG + T10 探针头注；`01_docs/dsh-intall-know-how/049` 不改（探针经 `PANEL_PROBE` 参数复用）。

## 发版步骤闭合（REVIEW 第 28 条）

版本 bump 与 lock 同步（T9，提交）→ 探针脚本提交（T10）→ 隔离实测（T11，此后的 HEAD 即实测 sha）→ CHANGELOG 实测条目绑 sha（T12）→ `npm run release`（T13：代跑 lint/typecheck/全量 test → lock 核对 → 干净树 → tag → check-release → push）→ monitor 三阶段 → 镜像同步 → 3080 升级（T14）。

## 执行纪律

- 开始实现前先批判性复查本计划；发现缺项、矛盾、命名不一致或判据无效，先修计划再动手。
- 逐任务顺序执行，不无声跳步、合并或改目标；每任务验证全过才提交；main 上直接提交（主人已同意，逐刀全绿）。
- 重进程（全量 test、build、变异、浏览器、宿主）串行；每个重进程前过资源门禁，build/test 前 chrome 清零；全量一律后台 + `nice -n 19 ionice -c3` + 日志落盘 + 末行退出码。
- 遇阻塞、重复失败或计划与仓库现实不符（如探针选择器失配、测试红不在矩阵内）：立即停下说明，不猜、不改断言凑绿。
- 公开不可逆动作（release、回帖、关闭 issue、创建 issue、3080 重启）一律停在批准点。
- 引用测试计数当轮复跑取数；grep 计数主张 pattern 逐字随账。

## 最终验证

1. `git status --porcelain` 为空；`git log --oneline v0.12.32..HEAD` 逐笔可归因到任务号。
2. `npm test`（`C.UTF-8`）与 `LC_ALL=ja_JP.UTF-8 npm test` 均 `EXIT=0`；`npm run typecheck` exit 0；`node scripts/mutate.mjs` 31/31 killed（既有 19 + 新增 12）。
3. 隔离矩阵 `summary.json`：pre 与 post 两次 `verdict: PASS`，八语 8/8、liveSwitch ok、零错误。
4. CHANGELOG 顶条中英对齐、含 `S` sha 与测试文件引用；`npm run check-release` 通过。
5. 发版后：npm dist-tag `latest` = 0.13.0、镜像同步、3080 装机版本 0.13.0；#103 已回帖关闭；三个后续 issue 已建。

## 审阅 Checkpoint（评审逐条可核对）

- [ ] 追溯：每条验收项能映射到改动文件、测试名与复现命令（上表「判据命令」）。
- [ ] 关键接线锚（挂句柄 / 八语注册 / 面板订阅）各有 mutant 且 killed。
- [ ] 负向锚「browserLang 退役」现状即红的机制理由已写明（符号尚在）。
- [ ] 行为零变化承诺按口径验收（zh 字节级抽检、en 标点差异、DOM 节点数不变）。
- [ ] 三处共识口径微调（词典目录名 `dicts/`；无 locale 服务回退改 node 级证据；Agent 卡由多语 SSR + 契约测试 + 3080 过目覆盖）与 `CURATED_LABELS` / `console.*` 诊断面豁免经主人确认。
- [ ] 发版步骤闭合（REVIEW 第 28 条）；公开动作批准点未越过。

## 附录 A 术语对照表（写入 `docs/i18n.md`；⚑ 为非直译判断题，已经主人确认）

| 中文 | English | 日本語 | Español | Français | Deutsch | Русский | Português |
|---|---|---|---|---|---|---|---|
| 插件 | plugin | プラグイン | plugin | plugin | Plugin | плагин | plugin |
| 插件市场 | Plugin Marketplace | プラグインマーケット | Mercado de plugins | Marché de plugins | Plugin-Marketplace | Маркетплейс плагинов | Marketplace de plugins |
| 市场（页签） | Market | マーケット | Mercado | Marché | Markt | Маркетплейс | Marketplace |
| 精选 | Curated | 精選 | Selección | Sélection | Kuratiert | Подборка | Seleção |
| 社区 | Community | コミュニティ | Comunidad | Communauté | Community | Сообщество | Comunidade |
| 收录 ⚑ | listed / listing | 収録 | listado / inclusión | référencé / référencement | gelistet / Aufnahme | в каталоге / включение | listado / inclusão |
| 条目 | entry / listing | 項目 | entrada | entrée | Eintrag | запись | item |
| 分类 | category | カテゴリ | categoría | catégorie | Kategorie | категория | categoria |
| 安装 | install | インストール | instalar | installer | installieren | установить | instalar |
| 卸载 | uninstall | アンインストール | desinstalar | désinstaller | deinstallieren | удалить | desinstalar |
| 升级 | upgrade | アップグレード | actualizar | mettre à jour | aktualisieren | обновить | atualizar |
| 启用 / 停用 | enable / disable | 有効化 / 無効化 | activar / desactivar | activer / désactiver | aktivieren / deaktivieren | включить / отключить | ativar / desativar |
| 重启 | restart | 再起動 | reiniciar | redémarrer | neu starten | перезапустить | reiniciar |
| 兼容性 | compatibility | 互換性 | compatibilidad | compatibilité | Kompatibilität | совместимость | compatibilidade |
| 构建脚本 | build script | ビルドスクリプト | script de compilación | script de compilation | Build-Skript | скрипт сборки | script de compilação |
| 批准 | approval | 承認 | aprobación | approbation | Genehmigung | одобрение | aprovação |
| profile | profile | プロファイル | perfil | profil | Profil | профиль | perfil |
| 来源 | source | 入手元 | origen | source | Quelle | источник | origem |
| 镜像 ⚑ | mirror | ミラー | espejo | miroir | Spiegel | зеркало | espelho |
| 收藏 | Favorites / Bookmark | お気に入り | Favoritos | Favoris | Favoriten / Merken | Избранное / В избранное | Favoritos |
| 操作记录 | operations | 操作記録 | operaciones | opérations | Vorgänge | операции | operações |
| 自升级 ⚑ | self-upgrade | 自己アップデート | autoactualización | auto-mise à jour | Selbst-Update | самообновление | autoatualização |
| 宿主 ⚑ | host | ホスト | host | hôte | Host | хост | host |
| 会话工具 | session tools | セッションツール | herramientas de sesión | outils de session | Sitzungstools | инструменты сессии | ferramentas de sessão |
| 系统提示词 | system prompt | システムプロンプト | prompt del sistema | prompt système | Systemprompt | системный промпт | prompt do sistema |
| 守卫 ⚑ | guard | ガード | protección | contrôle | Schutz | защита | proteção |
| 对账 ⚑ | reconciliation | 照合 | reconciliación | vérification | Abgleich | сверка | verificação |
| 标点（colon / comma / listsep / join / paren）：`：` `，` `；` `、` `（` `）` | `: ` `, ` `; ` `, ` ` (` `)` | `：` `、` `；` `、` `（` `）` | `: ` `, ` `; ` `, ` ` (` `)` | ` : ` `, ` ` ; ` `, ` ` (` `)` | `: ` `, ` `; ` `, ` ` (` `)` | `: ` `, ` `; ` `, ` ` (` `)` | `: ` `, ` `; ` `, ` ` (` `)` |

配套约定：人名/品牌类分类名（崔添翼精选、宝玉专区、歸藏专区、iasi 自研、腾讯轻量云专区）保留专名、只译通名（沿「Cui Picks」基线）；`dshm_*`、`Settings → Plugins`、路径、包名、版本号原样保留；`{占位符}` 位置随目标语语序调整；按钮用动词、通知用完成态（ja 丁寧語、de 敬称 Sie、ru 按钮不定式）。
