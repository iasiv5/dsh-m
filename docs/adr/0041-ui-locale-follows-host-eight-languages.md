# 界面语言跟随宿主与八语词典（issue #103，ADR-0041）

dsh-m issue #103（godOFslaves，2026-12-14）：俄语 Windows + DSH 俄语界面下，插件市场整面板显示为中文。

断裂面事实（0.12.32 源码核实）：
1. **默认分支倒置**：`src/client/i18n.js` 的 `browserLang()` 写死 `/^en\b/i.test(lang) ? "en" : "zh"`——除英文外一切 locale（`ru`/`ja`/`de`/`es`/`fr`/`pt`…）静默落入中文词典，尽管 EN 词典 318 键完整、零缺口。
2. **对宿主 locale 服务「只写不读」**：`main.jsx` 早已在 `ctx.inject(["locale"], …)` 内 `c.locale.register("dshm", { zh: ZH, en: EN })`（侧栏入口与 Agent 集成卡经宿主 `t` 间接跟随），但面板本体的 282 处 `lookup()` 从未读取宿主语言，也不订阅语言变化；而宿主 `@deepseek-ai/dsh-client-locale` 0.3.0-rc.1 原生支持八语（`zh`/`en` 内置 + `ja`/`es`/`fr`/`de`/`ru`/`pt` 全部回退 `en`），公开面为 `register`、`bind`、`getLocale`/`getSnapshot`、`subscribe`（`translate` 是 TS private，无 React hook 导出）。
3. **词典外硬编码**：客户端尚有 19 条用户可见硬编码中文（工具视图标签、操作记录错误文案、入口 tooltip 等）、24 处全角标点胶水与 1 处写死 `toLocaleString("zh-CN")`；测试也隐式依赖 node 的 `navigator.language`（`LC_ALL=ja_JP.UTF-8` 下 `tests/client-render-smoke.test.mjs` 现状即红）。

## 我们决定（2026-12-16，grill 决议 Q1–Q12）

1. **边界分层（Q1）**：本轮只做**界面语言（UI Locale）**完整对齐——八语词典 + 客户端词典外硬编码全部收编（19 条中文、24 处全角标点胶水、日期格式）+ 插件元信息 `locale/*.json` 补六语；**内容语言**定为「界面语言为中文取中文内容，其余一律取英文内容」。**宿主回传文案**（`src/core` 84 处中文 `throw`、`host-api` 中文与 guidance、`host.ts` Config 说明）、**内容语言缺口**（registry 精选条目无英文描述）、**模型面文案**（tools/cli）三层不混入本轮，各立后续 issue。
2. **语言解析与软依赖（Q2）**：语言解析拆为 DOM-free 纯模块 `src/client/locale-state.js`；顶层 `inject` 保持 `["slots"]`，沿用 `ctx.inject(["locale"], …)` 软依赖并挂接模块级句柄（供非 React 模块调用）；manifest `dsh.client.inject` 增 `@deepseek-ai/dsh-client-locale`（仅决定激活顺序），**不新增任何 npm 依赖**（连 peer 都不加，绕开 know-how 041 遮蔽风险），`engines.dsh` 不变；宿主无语言服务时按浏览器语言主子标签映射到八语，未命中取英文；宿主活动语言不在八语内亦取英文（D3）。
3. **实时切换（Q3）**：`src/client/hooks.js` 新增 `useLocaleRevision()`（`useSyncExternalStore` 订阅宿主语言修订号），`MarketPanel` 根首语句调用；已显示的 toast 与已入队操作记录不回译；操作记录错误文案在失败当时按当时界面语言定格写入（D1）；日期格式取当前界面语言标签（`zh`→`zh-CN`，其余原样，D2）。
4. **八语强制对等与零硬编码守卫（Q4）**：`tests/client-i18n.test.mjs` 把 ADR-0026 的 ZH↔EN 对等推广到八语逐键相等，并守卫每键 `{占位符}` 集合一致、无空值、非中日词典零汉字（日语另验假名在场）、动态键与动态前缀证据锚在位、死键反向守卫全覆盖。新增 `tests/client-hardcoded-cjk.test.mjs`（AST 扫描）钉死词典目录外零汉字/全角标点字面量；具名豁免协议匹配常量、`market-state.js` 的 `CURATED_LABELS` 潜在死表（附防腐烂断言，D7）与 `console.*` 开发者诊断文案（AST 规则豁免 + 红队自证）。
5. **译文生产与透明度（Q5）**：27 项领域术语对照表定稿入 `docs/i18n.md`（英文在前、中文在后，D6）；现有 ZH/EN 318 键文案零改动（D4），只新增收编硬编码所需 22 键（共 340 键）；六语机翻初稿过全部机械守卫，CHANGELOG 明标「机器翻译初稿，欢迎修正 PR」，邀请 #103 报告者审校俄语但不阻塞发版。
6. **文档包同步（Q6）**：本 ADR、ADR-0023 修订、`GLOSSARY.md` 七词条、`CODING-STANDARDS.md` 与 `-REVIEW.md` 改写为八语与显式语言口径、`DESIGN.md` 追记、`AGENTS.md` 导航同步。
7. **包体全量内联（Q7）**：八语词典全量内联进 `lib/client.js`，不加包体守卫、不改 esbuild `charset=ascii` 纪律；增量以 0.13.0 CHANGELOG 实测条目为准。
8. **词典分文件（Q8，口径微调 ①）**：每语一文件落于 `src/client/dicts/{zh,en,ja,es,fr,de,ru,pt}.js` + `index.js`（避免与 `i18n.js` 同名目录并存）；`i18n.js` 只留查询门面，`browserLang` 退役；`scripts/check-client-imports.mjs` 改为递归扫描。
9. **测试显式语言与变异门禁（Q9）**：文案断言测试一律显式设定语言（ESM 套件用 `useUiLocale`、esbuild CJS 冒烟用 `setSmokeLocale`），双语容忍退役，`LC_ALL=ja_JP.UTF-8` 下全量 `npm test` 须绿；9 个读 `i18n.js` 源的测试升级为 `DICTS` 结构断言（`client-window-resize` 改读 `dicts/zh.js`）；新增 12 项 mutants 登记进 `scripts/mutants.json`（整套 31/31 killed）。
10. **发版形态与验证时序（Q10–Q12，口径微调 ②③）**：0.13.0 一次发完，逐刀提交 main 每刀全绿（D5）；发前隔离 web 宿主（049 runbook，3095 端口）实测无偏好 `ja-JP` 嗅探 + 单 context 八语设置菜单实时切换 + 裸键名扫描（「无 locale 服务回退」以 node 级用例为据、CHANGELOG 标未验证；Agent 卡由多语 SSR + `agent-card-seat` 契约 + 3080 过目覆盖）→ 上架 → 升级 3080（按 `activation` 判重启 + 只读构建指纹探针）→ 主人过目 → #103 回帖关闭 + 建三个后续 issue。

## Considered Options

- **顶层 `inject` 硬依赖 `locale`**：宿主无该服务时整个插件保持 PENDING 不激活——否决，沿用 `ctx.inject(["locale"])` 软依赖 + 浏览器嗅探回退。
- **不接宿主服务，只把 `browserLang()` 扩成八路**：拿不到宿主回退链与实时切换事件，违背官方指引（`ui-plugin.md`「Route visible UI text through the Client locale service」）——否决。
- **允许新语种缺键、运行时回退英文**：半俄半英的按钮体验差且无法机械验证「全量」——否决，强制八语逐键对等。
- **按语种懒加载分包**：需要额外模块装载机制，且本机宿主插件包不走公网，体积不敏感——否决，全量内联。
- **直接调用宿主 `ctx.locale.translate`**：TS private 内部方法（脆弱）——否决，本地 `translateWith` 读 `DICTS` + 公开 `getSnapshot`/`subscribe`，侧栏与 Agent 卡经公开 `register` 喂宿主。
- **操作记录存文案键而非定格译文**：历史操作记录的错误文案需要跨版本反序列化与参数持久，增加持久化 schema 复杂度——否决，写入时按当时界面语言定格。
- **把 `@deepseek-ai/dsh-client-locale` 写入 `peerDependencies`**：跨代际宿主解析面不可控（know-how 041），且 `ctx.locale` 运行时无需 import——否决，零新增 npm 依赖。

## Consequences

- `GLOSSARY.md` 新增「界面语言」「词典」「语言解析」「回退链」「宿主回传文案」「内容语言」「模型面文案」七词条。
- `docs/CODING-STANDARDS.md`、`docs/CODING-STANDARDS-REVIEW.md` 退役双语容忍、升级为八语对等与显式语言纪律。
- 非中英浏览器用户的默认界面语言由中文变为其本语言（或英文）；英文界面的全角标点胶水与日期格式转为本地习惯。
- `lib/client.js` 全量内联八语词典，实测增量记入 0.13.0 CHANGELOG「实测」条目。
- 范围外三层（宿主回传文案 / 内容语言缺口 / 模型面文案）各立后续 issue 跟踪，不静默丢弃。
- 实施计划：`docs/plans/2026-12-16-issue103-ui-locale-eight-languages-implementation-plan.md`。
