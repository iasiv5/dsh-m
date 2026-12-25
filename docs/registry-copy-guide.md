# Registry 文案规范（registry-copy-guide）

> 管辖范围：`registry.json` 当前 35 条收录条目的 `description` / `descriptionEn`（#105 双语内容语）与 `tags` 写法（0.9.16 严筛后 23→19；后续移除 DSH Docs Panel，19→18；收录 dsh-market，18→19；收录 dsh-mermaid，19→20；移除 dsh-flowglass，20→19；收录 ds-bot，19→20；收录 dsh-mcp-tools，20→21；收录 dsh-archive-trash，21→22；收录 dsh-ops，22→23；收录 dsh-chatlock，23→24；收录 dsh-provider-card，24→25；收录宝玉四件套（baoyu），25→29；收录 dsh-guizang-design（guizang），29→30；收录 dsh-skills（self-dev），30→31；2026-11-01 撤出 dsh-chatlock（安装不可用），dsh-pet 顶替入 watchlist（31 条不变）；2026-11-03 收录 dsh-claude-motion（baoyu），31→32；2026-11-04 收录 qiaomu-rss-dsh（watchlist，github 源），32→33；2026-11-07 收录 dsh-send-later（essentials 主桶＋self-dev 次桶，coupled），33→34；2026-11-07 收录 dsh-media-desk（cui-picks，三方），34→35；2026-11-07 dsh-guizang-design 主桶改 cui-picks（歸藏专区转次桶 alsoCategories），35 条不变；2026-11-07 收录 agentero-dsh（cui-picks，三方），35→36；2026-11-10 收录 dsh-stock-kanban（self-dev，coupled），36→37；2026-11-15 baoyu 5 条纯 npm 化（上游 repo 消失，github/homepage 双删，条目保留）+ 下架 browser-skill-dsh-plugin（tencent-lighthouse，上游退役插件形态），37→36；2026-11-18 收录 dsh-open-artifact（baoyu，npm+github 双源），36→37；2026-11-19 下架 dsh-chat-manager（watchlist，上游 GitHub 仓库 404），37→36；2026-11-19 自研 11 条 description 刷新：DSH 版本句退役（兼容事实归 verified 与 README，见 §4）、品牌词不进描述、自研 icon 钉版改浮动 @major；同日 verified 收敛（自研原则不填，唯一例外 skip-auth）与 homepage 死栏位移除（github+npm 在场时 officialLinks 永不渲染 homepage），36 条不变；2026-12-14 下架宝玉五条（baoyu，主人指令撤出精选收录；继任者 dsh-open-artifact 保留），36→31；同日新建 invest 分区（0.12.31 先发、registry 后推两段式）并收录 dsh-finance（同花顺金融数据，三方，npm+github 双源），31→32；同日 dsh-stock-kanban 增 alsoCategories ["invest"] 次桶（32 条不变）；2026-12-15 收录 dsh-sidebar-pins 与 dsh-pkill-guard（self-dev，作者自用 internal），32→34；2026-12-25 收录 loopforge-dsh（watchlist，npm 源），34→35；2026-12-25 loopforge-dsh 主桶 watchlist→tencent-lighthouse（腾讯轻量云专区，主人指令），35 条不变；策展八桶：essentials/invest/cui-picks/baoyu/guizang/self-dev/tencent-lighthouse/watchlist（0.12.31 新增 invest「投资交易」，主人指定位于装机必备与崔添翼精选之间）。
> schema 硬约束见 `docs/DESIGN.md` §2.2（本规范只管文案，不改 schema）。
> 保鲜机制：自研条目的兼容声明核对已纳入
> `dsh-workspace/01_docs/dsh-intall-know-how/008`（DSH 升级后必查）。

## 1. 为什么要有限制

市场卡片收起态由 CSS `-webkit-line-clamp:2` 截两行；超过两行的描述必然被截出残句。
搜索匹配 `id + name + description + tags` 四字段拼接（服务端子串匹配），描述写全比 tags 堆词更重要。

## 2. 长度预算（硬性）

- **全条 ≤60 全角当量**。当量定义：全角字符 = 1，ASCII 字符 = 0.5（与卡片实际渲染宽度对齐）。`descriptionEn` 同一预算——ASCII 0.5 当量即 ≤120 字符，validate 同门校验。
- 句式模板：〔定位一句〕＋〔1–2 个关键能力〕＋〔前置/集成/解耦关系（如有）〕。
- 细节装不下就归 homepage（仓库 README），不硬塞。
- **无保鲜机制的精确数字不进文案**（如「7 个工具」「N 套皮肤」）；**描述不携带 DSH 版本号**——「已适配」兼容句与「需 DSH ≥x」地板句已退役（2026-11-19，见 §4），兼容事实归 `verified` 数组与各仓 README/COMPATIBILITY，升级必查清单只保鲜数据面。

## 3. 语气与用词

- 中性描述体；不出现口语渲染（「烦人的」「烦人」「一站搞定」类）。
- 统一中文标点；枚举用顿号；品牌中文名可保留在句首（如「流镜：」），兼作中文检索入口。
- `description` 一律中文，`descriptionEn` 一律英文（纯 ASCII，汉字混入 validate 会 warn）；en 内容语取英文描述，其余界面取中文（ADR-0041 contentLang 口径）；专有名词（Copilot、Selkies、xterm…）两侧保留原文。
- `descriptionEn` 句式对应（§4 三句式的英文形态）：`需 <对象>` → `Requires <object>`；`可选集成 <对象>` → `; optional <object>`（紧凑形）；`版本无关，详见仓库` → `Version-independent; see repo.`；`详见仓库` → `See repo.`。中性描述体、句首大写、不写营销渲染，与中文侧同一语气纪律。

## 4. 前置 / 依赖 / 集成 / 解耦声明

统一三种句式，写在描述末句，不进 tags；**DSH 版本号一律不进描述**（2026-11-19）：

| 关系 | 句式 | 示例 |
|---|---|---|
| 部署前置（非版本形态） | `需 <对象/形态>` | `需自建容器与认证反代` |
| 可选集成 | `可选集成 <对象>` | `可选集成 quota-watch` |
| 版本无关（解耦条目） | `版本无关，详见仓库` | `…需自建容器与认证反代。版本无关，详见仓库。` |

- **「已适配 <版本代际>，详见仓库」兼容句退役**（2026-11-19 主人裁决）：描述里的版本句每轮 DSH 升级必腐（008 §1 实证），兼容事实的唯一载体收敛为 coupled 条目的 `verified` 数组（市场详情页展示）与各仓 README 徽章/COMPATIBILITY；文案零维护，升级必查清单只保鲜数据面。
- **「需 DSH ≥x」地板句一并退役**：安装地板由包元数据 engines 机器强制（装不上会结构化报错），文案地板不强制任何东西，且随插件自提门槛无声腐烂；地板事实归 README/包元数据。
- `需 <对象> <版本>` 仍可用于**非 DSH 依赖**（如 `需 better-sidebar ≥0.4.0`）——插件间依赖不随 DSH 升级腐烂。
- 「版本无关」指解耦策展语义（DSH 升级无需为该插件发适配版），不否认包元数据声明的安装地板（如 quota-watch 包元数据 `>=0.2.0-rc.1`）。
- 解耦条目空间不足时允许紧凑形 `版本无关。`（两级均合法，以 validate-registry 的 widthUnits 实测当量为准）。
- **decoupled 条目禁用**「已适配」句式、不填 `verified`（GLOSSARY「解耦条目」：实测数组与解耦语义互斥）；缺失版本号不构成负面信号。
- 部署前置压成短语（如 `需自建容器并挂认证反代`），细节归仓库 deploy/ 文档。

## 5. tags

- 只放功能关键词，≤4 个，中文优先（专有名词除外）。
- **禁止依赖关系 tag**（`需 xxx`、`推荐 xxx`）：关系只活在 §4 的句式里；搜索四字段拼接保证撤出 tags 不损失命中率。
- 不放与 name/id 重复的词。
- 跨桶策展归属使用 schema 字段 `alsoCategories`（如 better-sidebar 主桶 essentials、次桶 cui-picks），**不占用 tags 表达桶归属**；tags 仍只放功能关键词并遵循 4 个软上限。
- **改名/改描述必做检索面复核**：搜索按 `id + name + description + tags` 四字段拼接做**连续子串**匹配——中文复合词撤出 name 后常既非新词子串、也非描述词的连续子串（2026-11-07 实录：「桌宠」不是「桌面宠物」的连续子串，改名「DSH Pet」即丢中文检索）。改前把原品牌词/功能词在拼接全文上逐词复核，不连续的补进 tags（长复合 tag 对其短词天然双向命中）。

## 6. 分级整理深度

- **自研条目**（iasiv5 名下）：逐条对照仓库 README/COMPATIBILITY 核验每个能力声明后才可改写。
- **三方收录**：只做结构统一（§2/§3/§4/§5）与明显过期修正，不深究事实核验、不代改能力声明。
- **三方收录门槛**（2026-10-31，#37 引导转向 vs #38 收录的裁决入册）：入精选需同时满足三条——
  ① 作者本人在 DSH 上实测可加载；② 功能内容无风险（纯本地展示、无付费墙、无托管服务依赖）；
  ③ 投稿事实核对通过（npm/GitHub/homepage/icon 可达、文案过 §2–§5、格式守卫绿）。
  任一不满足 → 引导至社区目录 awesome-dsh-plugin，不进 registry.json。
- **三方条目 `verified` 默认不填**（同裁决）：`verified` 带来逐宿主版本复测义务，而
  registry.json 修改权在仓库侧、三方作者无法持续维护该字段；作者实测记录写入
  PR 描述/合并信息即可，条目本体不做兼容声明（「缺失版本号不构成负面信号」继续适用）。
- **自研条目 `verified` 同口径收敛**（2026-11-19 主人裁决）：原则不填，与三方一致——floor-only
  peer/engines 已由包元数据机器保证向前兼容，逐 rc 复测数组是仪式不是信息；唯一例外
  `dsh-skip-browser-auth`（白名单 fail-closed 机制使实测数组即产品契约——激活表本身）。
  实测信息的产品内可见性由详情弹窗内嵌仓库 README（ReadmeBlock）承接。

## 7. CI 软警告

`scripts/validate-registry.mjs` 对以下情形打 **warn**（不阻断 CI）：description 超 60 当量、
tags 带 `需/推荐` 前缀、描述内出现全角括号包裹的兼容/前置尾巴（应改写为 §4 句式）、
decoupled 条目 description 含「已适配」句式（版本句已退役，应删除，见 §4）。
软警告是提醒不是门禁——三方插件未来需要更长描述时不被机器挡门，但每次 warn 都应在合并前给出理由。
2026-11-19 起「已适配」句式与描述内 DSH 版本号整体退役为**口径禁用**（§4）；validate 同日
新增软警告：**自研条目** description 命中 DSH 版本号或版本句式（含「已适配」「需 DSH」）
即 warn——回潮由机器警告 + 008 升级必查清单的回归项双拦。三方条目不 scope（浅整）。

## 8. 与 package.json 的边界（解耦裁决，2026-09-14）

本规范只管 `registry.json`（**市场页**文案）。**已装页**读的是安装包自身的
`package.json` `description`（`src/core/installed.ts:184`），是另一个数据面：

- 描述元数据归**各插件仓库自管**：自研插件发布时各自维护 package.json 描述
  （建议发版时顺手对齐本规范文案，但独立演进，不做强制、不做同步机制）。
- **禁止**让 dsh-m 在展示层用 registry 覆盖已装页描述——市场与插件解耦，
  不为 5 个（未来更多）自研包建立对 dsh-m 的文案耦合（主人裁决：长痛不如短痛）。
- 三方包的 package.json 描述不管理、不期待。

## 9. 收录决策树（自研条目，2026-10-05）

新自研插件发布后的收录流程：

1. **发 npm**（Trusted Publishing / OIDC；发版纪律见 know-how 018——staged 假绿窗口 17–55 分钟，publish 绿 ≠ 已上架）。
2. **判 audience**：通用价值、可向大众推广 → 缺省 public（不写键）；作者自用 / 内部推广场景 → `audience: "internal"`（GLOSSARY「自用条目」）。
3. **判 decoupled**：问「本次 DSH 升级是否需要为它发适配版？」——需要 → coupled（按实测填 `verified` ＋「已适配」句式，入 know-how 008 核对清单）；大概率不需要 → `decoupled: true` ＋「版本无关」句式、**不填** `verified`（GLOSSARY「解耦条目」）。
4. **文案**：过 §2 的 60 当量预算与 validate-registry 零 warn。
5. **入册**：registry.json 收录（self-dev 桶内「公开在前、内部在后」排序）；know-how 008 升级核对只覆盖 coupled 条目，decoupled 条目仅轻查（句式与字段在位）。落地时同步过 §11 三连 checklist。

## 10. icon 与钉版（2026-10-30）

- icon 只填可解析的 https URL（ADR-0025，守卫 `tests/registry-icon-url.test.mjs`）。
- jsdelivr 钉版一律**浮动大版本** `@<major>`（如 `@iasiv5/dsh-skins@1`、`@iasiv5/dsh-skip-browser-auth@0`）——随发版自动老化，**禁止钉全版本**（retro #4 定案，首例 commit `e21d54e`；2026-10-30 skip-auth 收录轮曾按旧惯例钉 `@0.4.7`，rebase 时发现新方向后看齐）。
- 编辑纪律：registry.json 为紧凑单行风格，手工按行改，禁止 `JSON.parse→JSON.stringify` 整库重排（守卫 `tests/registry-format.test.mjs`，2026-10-30 实录：3 字段改动被重排成 231 行 diff 且 validate 全绿放过）。

## 11. 收录 checklist（三连，2026-10-31 retro 定案）

任何收录（自研/三方）落地时，三处同步改，漏一处即 CI 红。连续两轮实录都漏第三项：
2026-10-28 chatlock 轮事后补断言（`95357fe`）；2026-10-31 provider-card 轮 CI 红后补（`14534f9`）。

- [ ] `registry.json` 新增条目（紧凑单行风格与 icon 钉版见 §10 编辑纪律）
- [ ] 本文件头部「管辖范围」计数 N→N+1，并追加收录 trail（由 `tests/registry-copy-guide.test.mjs` 机械校验：漏改即红）
- [ ] `tests/registry.test.mjs` 条目数断言 N→N+1，并追加 trail（约 L67）

另：若收录 push 恰逢 CI 红，`purge-jsdelivr` 会因 `needs: validate` 被跳过、后续绿 push
未触碰 registry.json 时设计性跳过——CDN 将钉死旧快照。恢复通道：手动 dispatch
`Registry check` workflow（`gh workflow run registry.yml`），validate 全绿后无条件补 purge
（2026-10-31 registry.yml 加固，见该文件 purge-jsdelivr 注释）。
