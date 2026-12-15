# 收录面维护台账

registry.json 条目的收录后生命周期记录：上游变动触发的链接降级与下架，逐次一行一条，含依据与回滚路径。收录标准与政策见 [CONTRIBUTING](../CONTRIBUTING.md)；条目文案规范见 [registry-copy-guide](./registry-copy-guide.md)。

| 日期 | 条目 | 动作 | 依据（当场实测） | 回滚 |
|---|---|---|---|---|
| 2026-11-15 | `dsh-claude-slides` / `dsh-claude-design` / `dsh-claude-design-system` / `dsh-claude-dashboard` / `dsh-claude-motion`（baoyu 分类） | **纯 npm 化**：删 `github` + `homepage` 双字段，安装/升级/README 全走 npm 通道不变 | 上游仓库 `JimLiu/baoyu-design` 已从 GitHub 公开面消失（API 404 无重定向 = 删除或转私，改名会 301）；npm 侧五包均 2.16.0、作者 jimliu 本人 2026-11-13 仍在发版，安装面不受影响；repo 内容有第三方镜像存档（agent-skills-mirror `mirrors/repos/JimLiu@baoyu-design/`）。0.12.17 发版评估（2026-11-15）由 Registry check 联网段揪出 | 作者仓库恢复公开后单 commit 改回 github/homepage，并可经 `scripts/sync-registry-screenshots.mjs` 挂内嵌截图 |
| 2026-11-15 | `browser-skill-dsh-plugin`（tencent-lighthouse 分类，3→2 条） | **下架** | 上游 0.5.0（2026-11-12 发布官方 npm 包装后一天）随 [#731](https://github.com/Tencent/BrowserSkill/pull/731) 主动退役插件形态：上游 CHANGELOG 明文 "Retired and removed `packages/dsh-plugin-browserskill` … DeepSeek Harness now uses the standard skill installation path"；官方接棒通道 = `bsk install-skill --harness dsh`（技能形态，不在插件市场范畴）。npm 包装包 0.5.0 为终版（源码目录已删，不再更新），对 0.5.0 后 daemon（protocol 2.0 基线）的可用性未实证——精选面不背书上游已弃的冻结形态 | `git revert` 单条恢复；npm 包 `@wxg-prc-cpg/browser-skill-dsh-plugin` 仍在，已装用户升级面不受影响 |
| 2026-11-18 | `dsh-claude-slides` / `dsh-claude-design` / `dsh-claude-design-system` / `dsh-claude-dashboard` / `dsh-claude-motion`（baoyu 分类）维持纯 npm；新增 `dsh-open-artifact`（baoyu，npm + github 双源，继任者条目） | **不恢复旧 5 条的 github / homepage**；2026-11-15 行「作者恢复后单 commit 改回」的回滚路径失效（原仓库名已被新项目占用） | 旧名 `JimLiu/baoyu-design` API 301 → 仓库 ID 1460814476 = `JimLiu/open-artifact`（created 2026-11-17；默认分支 16 个提交，最早为 "Initial commit: Open Artifact (formerly baoyu-design)"；默认分支历史中从未出现 `dsh-plugins/` 路径）；其 `artifact-types` 仅 design-system / design / slides / whiteboard，无 dashboard / motion 对应；npm `dsh-open-artifact` 0.7.0（2026-11-17，`repository.directory = plugins/dsh`，engines.dsh ≥0.2.0-0、node ≥22.18，icon@0 可达）；旧 5 包 npm 2.16.0 未弃用，`repository` 仍指向旧 `dsh-plugins/` 路径 | 撤回新增：删除 `dsh-open-artifact` 条目，并把 copy-guide 与 registry.test 计数锚回退 37→36；若作者重新公开发布 `dsh-plugins/` 源码，可单 commit 改回旧 5 条的 github / homepage |
| 2026-11-19 | `dsh-chat-manager`（watchlist 分类，37→36 条） | **下架** | 上游 GitHub 仓库 `WSL043/dsh-chat-manager` 当场复核为 API 404（`gh api` 认证请求，非速率限制；`private`/`archived` 字段不可读）。npm 包 `dsh-chat-manager` 的 `latest` 元数据仍可读，即「源仓库不可访问、包仍可装」，下架依据是上游源不可达、不是包已失效。CI Registry Check 2026-11-19 连续三次推送红，唯一失败项即此条（`✗ [dsh-chat-manager] GitHub 仓库 … → HTTP 404`）。与 browser-skill 下架的「上游主动退役插件形态」依据不同 | `git revert` 单条恢复条目（`registry.json`）与两处计数 / 豁免名单（`tests/registry.test.mjs`、`tests/registry-icon-url.test.mjs`）；若上游仓库恢复公开，可单 commit 改回 github / homepage。npm 包仍在线，已装用户不受影响 |
| 2026-12-14 | `dsh-claude-slides` / `dsh-claude-design` / `dsh-claude-design-system` / `dsh-claude-dashboard` / `dsh-claude-motion`（baoyu 分类，36→31 条） | **下架**（主人指令：宝玉专区前五条撤出精选收录） | 2026-12-14 主人逐条点名撤出（市场截图对应卡片：Claude 幻灯片 / 画布设计 / 设计系统 / 数据看板 / 动效）；非上游失效驱动——npm 侧五包 2.16.0 均未弃用、安装升级通道完好，纯策展面收缩；继任者条目 `dsh-open-artifact` 保留，宝玉专区收窄为 1 条 | `git revert` 单 commit 恢复五条目与两处计数锚（`tests/registry.test.mjs`、本文件）；五包仍在 npm，已装用户升级面不受影响 |
| 2026-12-14 | `@hithink-tech/dsh-finance`（invest 分区首条，31→32 条）；`dsh-stock-kanban` 增 `alsoCategories: ["invest"]` 次桶（条数不变） | **收录**（主人指令：新建投资交易分区并收录）＋ 次桶扩区 | 收录三门槛：① 本机 Host A 已装 0.1.3 实运行（会话内 hithink 工具在役）；② 同花顺官方（Hithink-Tech-Org org，maintainers @myhexin.com；功能依赖同花顺云服务 OAuth/API Key 账号——服务型依赖如实备案，qiaomu-rss / dsh-weknora 同型先例）；③ 事实核对：npm latest 0.1.3（2026-12-02，engines.dsh ≥0.2.0-rc.1，peer 依赖 @deepseek-ai/* 均 floor-only，`dsh.bundle` manifest 在位）、GitHub 仓库公开活跃（MIT，5.5k+ stars，pushed 2026-12-14）、icon jsDelivr 浮动 `@0` 可达、homepage `fuyao.aicubes.cn` 200。分类门禁时序：`invest` 常量随 v0.12.31 先发，本条 registry 推送在上架生效之后（0.11.8 两段式，`scripts/validate-registry.mjs` 分类发布态门禁机械检查） | 撤回：删条目 + 两处计数锚回退（`tests/registry.test.mjs`、copy-guide 头部）；stock-kanban 次桶删单键即回 |

## 记账口径

- **历史文档不追溯修订**：本台账只记「动作发生时点」的事实。ADR-0025 图标缺席名单、CHANGELOG 0.11.x 收录条目中的 baoyu-design 提述均为当时点历史记录，保持原样。
- **`client-operations.test.mjs` 与 search 语料夹具中的 baoyu-design/browser-skill 字符串是合成测试锚**（不读 registry.json），随条目下架/降级不联动修改。
- 迁移面：条目删 `github` 后，升级/操作匹配不受影响（`opAppliesTo` 按 pkg/npm/registryId 匹配，不读 github 键）；卡片图标回退首字母块（`icon-view.js` 候选链为空时的既有行为）。

## 2026-12-15 收录两条自研（self-dev，作者自用 internal）

- `dsh-sidebar-pins`（@iasiv5/dsh-sidebar-pins，iasiv5/dsh-sidebar-pins）：侧栏插件取消固定的持久化，locale 图标与中文说明齐整，registry 无 screenshots/homepage（内部条目口径），icon 走 jsDelivr 浮动 @major。
- `dsh-pkill-guard`（dsh-pkill-guard，iasiv5/dsh-pkill-guard）：pkill/pgrep/pidwait -f 自匹配执行前守卫，同口径。
- 两条均无 `verified`（自研原则不填，2026-11-19 裁决），实测信息由详情弹窗内嵌 README 承接。

- 2026-12-15 改名（市场卡片截断）：`DSH Sidebar Pins` → `Sidebar Pins`，`DSH Pkill Guard` → `Pkill Guard`。iasi 自研专区的卡片标签较多（作者自用 / 已安装 / npm），挤占名称宽度后两条在卡片上被截断；去掉 `DSH` 前缀，检索面复核通过（原名英文词在 id + name + description + tags 拼接全文中仍可子串命中；`dsh` 仍由 id 提供）。
