# dsh-m agent navigation

This file is a navigation index; repository scripts and [`docs/CODING-STANDARDS.md`](docs/CODING-STANDARDS.md) are the sources of truth. Before changing or reviewing dsh-m code/tests — or writing implementation plans / red-lines for them — read the coding standards (实现者速查在顶部; reviewers also read [`docs/CODING-STANDARDS-REVIEW.md`](docs/CODING-STANDARDS-REVIEW.md)); they define test-anchor, evidence, plan-traceability, and exit-code rules (their evidence-discipline section explicitly governs plans and CHANGELOG claims).

## 批量变更先出清单

`git rm`、删除目录、或大范围改写既有文档等**破坏性批量操作**：先在回复中出示完整文件清单并获明确批准，再执行。「清理 / 整理」类请求以任务直接产物为界，不默认扩大范围（issue #57 战役 2026-11-11 实录：清理请求被扩大为删除 docs/ 下 78 个文件并整体 revert）。

## Owning code and tests

- **Merged materialization / displacement / identity indexes**: `src/core/merged-market.ts`; tests and integration harness: `tests/merged-market.test.mjs`.
- **Market result assembly and filtering**: `src/core/market.ts`; behavior tests: `tests/market.test.mjs`; full-return golden snapshots and reusable `goldDeps` fixture: `tests/market-golden.test.mjs`.
- **变更受理单点（ADR-0043）**: `src/core/intake.ts`——能力表检查、执行能力门、选梯分臂（`createWebLadder`/`createDesktopLadder`）、desktop 依赖拼装、变更会话（`withMutationSession`，FIFO 非重入）的唯一产地；`createIntake(env, binding)` 产出 `{scope, assertAllowed, accept}`；host-api/tools/CLI 三通道写臂一律经 `accept`（通道零 profile 穿线，反向锚 `tests/channel-profile-purity.test.mjs`）。读侧 scope 单一形态（`ReadScope`）。
- **Community catalog chain & cache layout**: `src/core/community.ts`（`runChain` 快路径 / SWR / 共享 flight；`getCommunitySummary` = registry 响应的摘要臂）+ `src/core/env.ts` `cacheRoot`（**web profile 恒走旧路径** `<root>/host/awesome`，非 web 才加 `<root>/<profile>/` 段；TTL 缺省 60 分钟）；npm 权威链**首腿恒走 npmjs**（`src/core/packument.ts` `npmLatestInner`——`DSHM_NPM_REGISTRY` 只管降级腿，夹具钉不住探测）。触缓存的用例给各段置**版本互异**的缓存，红绿两相皆走快路径、零网络（issue #107 实录：两轮夹具真联网）。tests: `tests/community.test.mjs`；registry 臂接线钉 `tests/host-api-profile.test.mjs`。
- **Query input grammar only**: `src/core/market-query.ts` and `tests/market-query.test.mjs`. This suite does not provide a `listMarket` integration harness.
- **cordis.patch.yml 解析三纯函数（行枚举/行覆盖编辑/覆盖行读取）**: `src/core/patch-yaml.ts`。写 patch fixture 前先读它——口径：根非序列/坏 YAML/注释-only 文件 = `readable:false`（不可读），「可读的空 patch」规范形态是 `[]`（2026-11-07 install-guard 壳豁免轮实录：注释-only 夹具多付一轮红）。
- **锁档观测（ADR-0037）**: `src/core/lockfile.ts`；tests: `tests/lockfile.test.mjs`（共享夹具 `tests/fixtures/lockfile-cases.mjs`）。pnpm-lock.yaml 观测唯一产地（包观测/overrides/importers）；`npm-integrity.ts` 是其严格政策消费端（v9 硬门/重复键/歧义 fail-closed，文案与门序冻结）——改 lockfile 观测口径前先读 ADR-0037 六项仲裁。
- **Upgrade-target resolution（升级目标解析，ADR-0028）**: `src/core/upgrade-target.ts`; tests: `tests/upgrade-target.test.mjs`. Sole judge of installed-plugin → installable-entry / unsupported; projection and both upgrade ladders consume it.
- **Market card rendering and badge wiring**: `src/client/market-tab.jsx`; SSR/source-anchor checks: `tests/client-render-smoke.test.mjs`; i18n key coverage: `tests/client-i18n.test.mjs`.
- **UI locale resolution & fallback chain (ADR-0041)**: `src/client/locale-state.js` + `src/client/i18n.js`; tests: `tests/client-locale-state.test.mjs` / `tests/client-locale-wiring.test.mjs`.
- **Eight-locale UI dictionaries (ADR-0041)**: `src/client/dicts/{zh,en,ja,es,fr,de,ru,pt,index}.js`; 8-locale parity/placeholder/dead-key guard: `tests/client-i18n.test.mjs`; zero hardcoded CJK guard: `tests/client-hardcoded-cjk.test.mjs`.
- **Client styles (all CSS)**: `src/client/styles.js`; every `--dsw-alias-*` must exist in the host theme — check names against [`../01_docs/research/dsw-alias-tokens.md`](../01_docs/research/dsw-alias-tokens.md) (name list + dead-token lesson; `ops_grep` skips `node_modules`, verify via the doc's node one-liner). Guard: `tests/client-token-hygiene.test.mjs`.
- **Installed-package enumeration and manifest metadata**: `src/core/installed.ts`; tests: `tests/installed.test.mjs`.
- **dshm_search 输出（含注册表状态行）**: `src/tools.ts`（`renderSearch` / `registryNoteOf`）；tests: `tests/tools-search.test.mjs`.
- **dshm_* 工具注册与 schema 断言**: `src/tools.ts`（`registerTools` 第四参可注入 profile）；`defineTool` 把 parameters 规范化为 JSON Schema `{type, properties, required}`——测试断言打 `parameters.properties.<字段>`，不是 `parameters.<字段>`（0.12.2 #41 实录：断言落空付一次探针）。
- **客户端操作记录模型与泵（queued→running→终态 / 同目标在途去重 / 恢复对账）**: `src/client/operations.js`（store + `createOpsPump` + `isInflightStatus` 权威产地）、`operations-view.js`（视图模型/在途谓词族，import + 再导出）、`panel-ops.js`（面板装配/横幅判定单源）；main.jsx `runOp` 是唯一 `enqueue` 入口（所有 UI 面经它）。tests: `tests/client-operations.test.mjs` / `tests/client-operations-view.test.mjs` / `tests/client-panel-ops.test.mjs`。

## Verification entry points

`package.json` scripts are authoritative. `npm test` = `npm run lint && node scripts/check-client-imports.mjs && node --import ./tests/helpers/offline-guard.mjs --test tests/*.test.mjs`（`pretest` 先 build；以 package.json 为准，retro 2026-11-30 第 5 项：此前本节写成「不含 lint」，已过时）；`npm run typecheck` runs TypeScript checks. Before either gate, follow the workspace AGENTS.md dependency preflight (`test -d node_modules`; recovery details in `01_docs/agent-ops/README.md`「仓内构建与依赖恢复」); preserve the original process exit code when filtering test output.
- **定向跑测试 ≠ 门禁**：`node --test tests/<某套件>` 不含 `npm test` 的 lint（`eslint tests src`）与 check-client-imports 前置——改 tests/ 或 src/ 后、主张完成前必须 `npm run lint` 过一遍（0.12.26 实录：新测试的 no-unused-vars 逃过定向跑、被 publish workflow Gate 拦下一轮 CI）。`npm run release` 已内置 lint、typecheck 与全量 `npm test` 门禁（先于 tag 与 push，retro 2026-11-30 第 1 项）。

- **测试导入约定**：`src/core/*.ts` 没有可直接 import 的 JS，相关测试从 `lib/core/*.js`（构建产物）引入；单文件跑测试前先 `npm run build`，否则测到的是旧产物。`src/client/*.js` 的测试直接引 `src/client/`。定向跑带断网守卫预载 `node --import ./tests/helpers/offline-guard.mjs --test tests/<file>`（`npm test` / mutate / CI 已内置；裸 `node --test` 不拦外网，其绿不作 hermetic 证据）。
- **大 fixture**：`tests/fixtures/search-normalize-corpus.json` 为每行一条用例的 JSON；全文搜索 tests 时排除 `tests/fixtures/**`，需要用例时按行检索。
- **同机避免并发双全量 `npm test`**：进程树终止类用例对载荷敏感——2026-11-14 双全量并发 F1-R/B 假红实录（评审/执行两方各起全量互扰）；多代理协作时全量错峰，或以单套件定向跑替代（变异工作树时尤其如此：全量在飞禁变异）。
- **测试锚计数/存在性探针**：node `src.split(needle).length - 1`（或 `grep -F` 裸子串）——`grep -c` 计 0 即 exit 1 且正则转义易错（退出码卫生的使用现场口径，2026-10-31 retro）。
- **跨面符号普查**（找某符号全部触点）：禁用 `--include=*.ts` 类扩展名过滤——`src/client/` 全是 `.js/.jsx`，会漏整个客户端面（0.12.2 #41 实录：首轮普查漏掉 market-tab.jsx 的 GUI 假成功，恰为 issue 低估的那一半）。

- **web 宿主端到端（隔离实测）**：按 `01_docs/dsh-intall-know-how/049-dshm-scratch-web-host-e2e-runbook.md` 的六步做（官方模板建 profile、装被测版本、bundles 追加插件、`DSHM_*` 三件套隔离、token 正则含连字符、驱动与断言）。在役 3080 不动，只用隔离端口 3095–3098（retro 2026-11-30 第 4 项）。

## Releasing

- 发版走 `npm run release`（脚本头部列出前置条件与步骤，含 lock 三处同步）；门禁 `npm run check-release`。不要手动打 tag：2026-11-01 实录，tag 落在未包含 registry.json 的提交上、lock 未同步，CI 门禁两次失败并两次重打 tag。
- 版本号口径：兼容线内功能批次走 patch（0.12.31/0.12.32 先例）；minor 留给默认行为/兼容面变化的战役（0.13.0 先例）；不显然时先问 owner 再起跑 release。
- 起跑 release 前先跑两个秒级快检：`bash scripts/sensitive-scan.sh <上一 tag>` 与 `node scripts/check-release.mjs`（暴露区间覆盖/敏感面命中；二者在 release 脚本内排在全量门禁之后，带病起跑的发现成本是一轮全量）。
- **发版动作需当轮明确批准**：`npm run release`（push/tag/publish）与 issue 关闭属不可逆公开动作——「批准开工」不默认涵盖发版与关闭步骤，执行到二者前停下等主人确认。（2026-11-02 #42 战役实录：批准开工后被中途叫停一次、回帖草案另送审一次。）
- lock 三处一致判定见 `scripts/release-lock.mjs`；`scripts/release.mjs` 发现不一致时自动同步，同步后的 `package-lock.json` 需纳入发版提交。
- CHANGELOG 顶条（中英都要）必须引用至少一个 `tests/*.test.mjs` 文件（`check-release` 门禁「测试引用可核对」；0.12.25 实录：无文件引用即红一轮）。
- 新增 registry 分类的顺序（先发版 → 宿主升级 → 再推 registry）由 `scripts/validate-registry.mjs` 的分类门禁机械检查（判定逻辑在 `scripts/registry-categories.mjs`）；CHANGELOG 的兼容性说明同步记录。
- **registry.json 增删改的唯一写入方**：`node scripts/registry-style.mjs --fix`（手编/JSON.stringify 整库重排会被 `tests/registry-format.test.mjs` 拦）；**收录三连同笔改**——registry 条目 + `docs/registry-copy-guide.md` 头部计数 + `tests/registry.test.mjs` 条数锚（漏一即 CI 红，2026-12-15 实录）；推前 `node scripts/validate-registry.mjs` 在线校验（GitHub 限额时带 GITHUB_TOKEN）。可见延迟与缓存 namespace 见 GLOSSARY「registry 供应链」。

- 发版前人工核验的热部署一律 `node scripts/hot-deploy.mjs`（client 面，原子替换断硬链接）；宿主面（`lib/core`、host.js）变更的预览 = 发版后正规升级，或 know-how 050 §3 手工原子替换（明确接受盘上/内存混合态）；**禁 tar/cp 原地覆盖**——profile 文件与 pnpm store 硬链接，原地截断连坐改写 store blob（2026-11-14 发版轮实录：手搓 tar 覆盖后才在 retro 发现本工具）。

- **全量门禁先于远端变更**（retro 2026-11-30 第 1 项）：`npm run release` 在 tag 与 push 之前代跑 lint、typecheck 与全量 `npm test`（fail-closed）；publish 工作流的 Gate 在 tag 推送后再跑一遍，作为第二道关。门禁顺序由 `tests/release-gate-order.test.mjs` 守卫。
- **「实测」条目绑定 sha**（retro 2026-11-30 第 2 项）：CHANGELOG 顶条的实测条目（中文 `- **实测**`、English `- **Verification**`）须用反引号写出被验证的提交 sha（反引号包裹的 7–40 位十六进制，且为本仓库的提交）。`check-release` 核验该 sha 是 HEAD 的祖先，且之后运行时代码（src、host.js、locale、registry.json、cordis.patch.yml、build、tsconfig）未改（`scripts/changelog-claims.mjs`）。只写「同一份改动」而无 sha 会失败。
- **上架与镜像**：三阶段监视（workflow 结论 → registry 三键 → tarball 可达性；口径以脚本头注为准）用 `01_docs/dsh-intall-know-how/tools/release-monitor.sh <owner/repo> <tag> <pkg> <ver> publish.yml`（018；禁止手搓单端点轮询），`RELEASE_INSTALLABLE=yes` 再升级；发版后同步镜像 `PUT https://registry-direct.npmmirror.com/<pkg>/sync?sync_upstream=true`。
- **联网 npm 调用前先指缓存**：`npm_config_cache` 指到 `.dsh-research/` 子路径（工作区 agent-ops「npm 调用」）。

## Repository references

- GitHub issue/PR 一律 `gh` 且**显式带仓**：`gh issue view <n> -R iasiv5/dsh-m --json body,title,comments`、`gh issue list -R iasiv5/dsh-m --state open`（网页是 JS 壳，裸 fetch 只有导航）。gh 按 cwd 的远端自动选仓——在工作区根执行会查到 dsh-workspace 仓、空输出 exit 0（2026-12-18 实录：open #107 险些被读成「没有」）；本机 gh 已装已登录。无 gh 的机器走 curl + token（取法与坑位见 `../01_docs/agent-ops/README.md`「gh 远程查询纪律」）。
- 收录 PR 与 bug issue 的评审回复 playbook（收录七段式 / 更新类吸收 / bug issue 回帖定式）：`../01_docs/dsh-m-registry-playbook.md`（私有 01_docs，不进入本仓库）。
