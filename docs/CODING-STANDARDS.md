# CODING-STANDARDS.md — dsh-m 编码与测试纪律

实现与评审共读。评审以本文件与 `CODING-STANDARDS-REVIEW.md`（检查单）为准绳；实现侧先读下方速查。
来源：ADR-0021 配套实施计划三轮独立评审（2026-10-15）沉淀的方法论条款。

## 实现者速查（先读这一节；评审清单见 CODING-STANDARDS-REVIEW.md）

- 主张完成前：`npm run lint`（tests 与 src）与 `npm test`（含 lint，并经 build）；定向单测不构成门禁。
- 发版：`npm run release` 在打 tag 之前代跑 typecheck 与全量 `npm test`；不要手动打 tag。
- 测试锚：needle 按全文出现次数计（`split(needle).length - 1`）；源串锚禁 `\n`；中文文案走源结构锚，bundle 只用 ASCII。
- 关键守卫：新增或改动守卫后，在 `scripts/mutants.json` 登记单点变异（`expect` 指向预期变红的用例），运行 `node scripts/mutate.mjs` 须全部 killed。修复自带两条防御机制时先变异互证取舍单一承载——互为冗余 belt 时任一根的变异都无法红，守卫不可证（retro 2026-11-30 第 13 项 #87 实录：survived 与 killed-unrelated 各付一枚，定形单一承载后 4/4）；`expect` 以 `--only` 单点实跑红为准再整套登记（同轮实录：守卫分工证据出现后 expect 登记错对象一枚）。
- 新 describe 自带夹具与 helpers，不引用兄弟 describe 闭包；自带夹具含 env/路由钉位——文件级 `setRoute`/env 跨 describe 残留，`beforeEach` 只清缓存不复位路由（retro 2026-11-30 第 14 项 #87 实录：生效源非 npmjs 时首腿失败降级备腿，null TypeError 假红）；i18n 直接量与动态键都须落字典并有八语在场断言（ADR-0041）。
- 测试输出经管道过滤时 `set -o pipefail`；`grep -c` 计 0 即 exit 1，不得直接进 `&&` 链。
- 证据：计划与 CHANGELOG 中关于现状的断言须有当场证据；「实测」条目写出被验证的 commit sha（check-release 核验）。
- 行为零变化：改既有组件时分别声明几何、样式、DOM 节点数是否与旧版一致，不虚报「逐像素一致」。

## 测试锚纪律（构建产物的五条物理事实）

本仓库构建（`scripts/build.mjs`）的非默认设定，加上工作树的检出形态，衍生五类**确定性为假**的测试断言/验证判读：

1. **`treeShaking: false`** —— 未调用的标识符同样进入 `lib/client.js`。
   ⇒ 禁止「bundle 中 grep 不到某标识符」类负向预言（未调用 ≠ 不在场）。
   差分/负向锚只用两种合法形态：**源结构锚**（grep `src/**`，如「解构 1 处 → 加调用点后 ≥2 处」）或 bundle 中 **ASCII 字面量**的在场/缺席。
2. **esbuild 默认 `charset=ascii`** —— bundle 内一切非 ASCII（i18n 中文、CSS 模板串内中文）转义为 `\uXXXX`（注释除外）。
   ⇒ **中文文案锚一律走源结构锚**；bundle 锚只允许 ASCII 字面量。
3. **工作树行尾随检出平台（CRLF/LF）** —— Windows 检出盘上源文件为 `\r\n`，Linux/CI 检出为 LF（同仓不同机 2026-11-14 实测）。
   ⇒ **源串锚禁含 `\n` 转义**（CRLF 内容上恒不匹配 = 恒真/恒假皆错；LF 机虽可匹配亦不移植）；多行语义改用切片锚（`indexOf`/`slice` 边界）或单行计数锚，判据落地前以 `awk '/\r$/' <file>` 抽验本机检出形态。守卫：`tests/source-anchor-hygiene.test.mjs`；028 §4 第 3 项（两例实证）。

4. **tsc 语义错误不阻止 emit**（`noEmitOnError` 默认 false）—— build 中 tsc 报语义错（TS2xxx）时 lib/ 仍是**完整的新产物**（含报错文件），单套件验证结果可信；build 失败 ≠ lib 不可用。0.11.5 retro 实证：TS2345 门红后单套件照常绿且产物含新代码。
5. **tsc 语法错误（TS1005 类）会级联掩盖语义错误** —— 语法错文件不 emit 且 tsc 停止后续语义检查，同批语义问题在语法错修复前**不可见**（0.11.5 retro 实证：修 1 条 TS1005 后错误从 1 条浮出为 16 条）。 ⇒ 门红时**先修语法级、再看语义级清单**，勿以首屏错误数定性改动健康度。

量化断言一律**出现次数语义**（`grep -o … | wc -l` 或 `str.split(锚).length - 1`），不用 `grep -c`（行数语义，随打包行合并漂移）。
测试源锚计数一律 **needle 全文出现次数**（`src.split(needle).length - 1`），不用行首锚定的 grep 行数语义（同上 CRLF/多键行漂移）。

## vm 沙箱用例纪律（issue #51）

- vm 侧诊断走**宿主可见通道**：sandbox 注入数组回传（`__errs`/`stateWrites` 式）或宿主桩内先打印后记录；vm 侧 `console.error` 在 node --test 捕获下不可达，视为即焚。（issue #51 实录：finish 抛 ReferenceError 被 catch 吞、main-resolve 打点全部丢失，4 轮探针改走宿主数组才拿真值。）
- vm 用例调试**在桩内加宿主可见 DBG**（writeFileSync/mkdirSync 桩先打印后记录）；勿抽独立脚本——独立抽取两次失败于 import 路径与正则边界。

## 客户端状态机约定

- 面板手势类逻辑（拖拽/resize/后续同类）一律拆 **DOM-free 纯逻辑模块**（`src/client/window-*.js`，ESM 具名导出，禁 `module.exports`）+ node:test 直测（契约锚 + 数学矩阵 + 存取语义三件套）。
- 面板接线逻辑（泵上下文装配、恢复对账编排、横幅判定）同上拆 DOM-free 模块（先例 `src/client/panel-ops.js`，ADR-0023）：判定/编排以纯函数导出直测，副作用（setState/notify/落盘）留在组件内的薄 effect 适配器。
- DOM/React 接线层不写行为级 node 单测、不引入 jsdom：组件文件具名导出、可被测试直接 require，首渲染由渲染冒烟（SSR renderToString）覆盖；bundle/源锚仅覆盖无缝可走的物理事实（ADR-0023 三桶政策：「有缝即接口测试，源锚只留给无缝可走的物理事实」）。手势纪律逐条镜像既有先例（ADR-0017/0021：rAF 帧内写、手势帧零 setState、释放收口、setPointerCapture、主键门卫、多指守卫、卸载清理）。
- 真 lookup（i18n 纯字典）的 client 测试一律**显式设定界面语言**（ESM 套件用 `tests/helpers/ui-locale.mjs` 的 `useUiLocale(id)`，esbuild CJS 冒烟用 `setSmokeLocale(id)`：断言中文用 `"zh"`、其余用 `"en"`），不依赖 node 的 `navigator.language`（它随 `LC_ALL`/`LANG` 漂移；完成判据之一是 `LC_ALL=ja_JP.UTF-8` 下全量仍绿）。双语容忍写法退役（ADR-0041）。
- `tests/client-render-smoke.test.mjs` 经 esbuild 分别打出两份 CJS bundle（`render-smoke.cjs`、`render-smoke-components.cjs`），各自内联独立模块实例——涉及模块级状态（store/locale/pump）的用例须经两份临时入口的 `__*` 导出同步注入两份 CJS 副本，勿靠 ESM import 注入（2026-12-16 ADR-0041 评审 R13 实录）。
- resize 拖拽路径**零动画**：不给 width/height/grid/flex-wrap 挂任何 transition（跟手 1:1 优先于装饰）。

## 行为零变化承诺（每特性必填格）

改动既有组件时，计划与 ADR 必须写明「缺省态/无记忆态与旧版的一致性口径」——几何一致、样式一致、DOM 节点数是否变化要分别如实声明；验收时按口径核验，不虚报「逐像素一致」。

## 证据纪律（计划与红线里的事实断言）

计划、语义等价红线、CHANGELOG 中关于「现状如何」的陈述，写入时就要有当场证据；四条全部可由评审执行：

- **行为断言必实测**：描述某输入今日的实际流转（函数返回值、钳制/floor 发生在哪层），以最小 `node -e` 探针或现有测试输出为据；读码推断的运行时行为按未验证处理。（0.9.92 红线 #3 两次写错教训：clamp 钳制值、clampLimit 归因。）
- **引用测试锚先读**：声称「某套件钉住 X」之前读过该文件当前版本；按文件名或记忆猜的锚按虚报处理。（0.9.92 计划曾虚称 tools-summary 有 systemPrompt 锚。）
- **行号锚写入即复核**：行段锚写进计划那一刻 grep 过现场——早前会话的行号按过期处理；消费时符号锚优先。（两役评审共抓出行号漂移 4+ 次。）
- **永真判据防呆**：git-diff 类判据的对象被 .gitignore 排除时**恒空**（0.10.9 二轮 O-7 实证：lib/ 不入库 → 「重建后 git diff -- lib/ 为空」永真）——产物一致性核证用 md5/构建指纹对照，评审见到 diff 判据先查对象是否入库。（retro C3。）相等断言（`===`/`deepEqual`）两侧在红相可能同为 `undefined`/缺席时恒真——相等断言本身不作红信号，红驱动必须前置 `typeof`/存在性断言。（2026-11-18 实录：计划评审抓出 P8 `!== true` 永真后，同日执行 Task 1 测试② 同型复发 `second === first` 双 undefined，红相自纠。）
- **搬移脚本不变量**：脚本搬移代码后，源文件 diff 必须只含「删除行 + 已知插入」——出现无对应搬运的删除 = 脚本边界 bug（0.10.9 T11 实证：闭合扫描把单行 const 块误判块尾、吞掉无关代码），先修脚本再继续，不做手工补救。（retro C4。）
- **锚普查产出以符号锚表达**：普查/盘点类工具与文档把「文件 + 唯一内容锚/标识符」作为第一表达，行号仅作时点参考注记——0.10.9 评审 O-2 实证（普查行号快照里一处类名笔误 `dsvm-/dshm-` 混入，符号锚表达可在写入时即被内容校验拦住）。（评审 S-2。）
- **搬移/出仓/收编符号：计划期全 tests/ 锚普查**——对被搬符号与被改签名 `grep -rn '<符号>' tests/`，命中锚全部进计划的源锚迁移表；执行期 tests 红优先怀疑锚普查遗漏而非测试本身。0.11.5 轮实证：upgrade-flow 出仓计划期只 grep `doUpgrade`，`enqueue-meta 形态`/`mutationFailed`/`opUpgradeMeta(r)` 三组锚全靠跑红才发现，多付三轮红绿循环。（#36 计划评审批量 3 / 实施批量 1。）
- **退出码卫生**：测试输出经过过滤管道（grep/head/tail）时，Bash 启用 `set -o pipefail`，PowerShell 在过滤前保存 `$LASTEXITCODE`；以原测试进程退出码判定，过滤器有输出 ≠ 测试通过。（0.9.93 A1 红测试曾被管道掩盖后 commit。）另防两类管道陷阱（0.12.2 #41 实录）：`… | tee log; echo $?` 无 pipefail 时报 tee 的 0——release 实际 status 1 被读成「已发版」；`sed -n "$(grep …)"` 构造 grep 未命中时地址为空 → sed 全文打印（344 行计划文档整页灌进上下文）——先判空再 sed，或改 `grep -A`。**门禁与计数是两回事**：拿「计数 0」当通过/失败门时，`grep -o … | wc -l` 在 pipefail 下整管道 exit 1（grep 的 1 透传）——门禁一律恒稳形态 `! grep -q …` 或 `test "$(…)" = 0`，计数交由输出值表达。（#42 计划评审三连实证：脆弱门禁、needle 缺字符的永假判据、追溯表残留同款形态。）
- **环境既有失败 vs 回归的判别用结构化工具**：本机套件带环境既有失败（know-how 028 清单）时，回归判别一律跑 `node scripts/test-baseline.mjs`（stash → 基线全量 → 失败按名对照 → pop，显式退出码），禁止手搓管道对照——手工 ritual 的管道尾吞退出码是已被踩过的坑（0.10.11 轮实证一次），工具化后判据从「记得检查」变成「跑脚本看二元结论」。（retro S2。）
- **注入型测试的夹具形态镜像生产调用点**：生产只传顶层（或缺省）的字段，测试夹具不得额外注入内层缺省对象——双处注入会掩盖「内层字段缺失即回退缺省值」类 bug，红绿全绿是假绿。（0.12.0 issue #39 实录：计划 T9.1 规定夹具把 profileDir 同时注进 transaction 内层，掩盖了 install/upgrade/selfUpgrade 三处事务 deps 漏并顶层 profileDir——dsh 子进程按 `--profile aqua` 写目标目录而快照/回滚落 webProfileDir()，直到产出评审用生产形态探针才暴露。）
- **「无既有测试覆盖」主张用行为关键词复搜**：报错文案锚会漏行为断言用例（测试可以只断 exit code 与 stderr 行为、不含任何报错字符串）。以 flag 名/命令名/方法名复搜，零命中才可下此结论。（0.12.0 issue #39 实录：计划评审与执行同以「仅作用于 web profile」文案搜索判「CLI 门禁无测试」，doctor.test.mjs / market.test.mjs 两个行为断言用例双双漏网，T11 全量才炸出。）**复搜对象清单 = 表面标识符 ∪ 产出该数据的函数/接口名 ∪ 关键字段名**——只搜表面标识符（工具名/组件名/文案）不算复搜完：按「谁产出这条数据」复搜 core 层，钉覆盖的测试常在 core 面不在面层标识符上。（2026-11-18 实录：计划宣称「golden 不钉 dshm_list」只 grep 工具名字样，漏掉 market-golden 钉 core 层 `listInstalledWithMeta` 全量输出，计划评审抓出为阻断 P1——0.12.0 漏网形态第二次。）
- **源锚红测试落红前做「基线对表」**：每根 needle 对 `git show HEAD:<file>` 核对预期计数方向——退役锚 HEAD>0、新增锚 HEAD=0；预期红却绿即假绿（CRLF 折行使跨行语义的单行 needle 恒不匹配，0.12.11 实录：`searching ? [] :` 假绿一轮），预期绿却红即锚词撞车。退役/接线锚取**形态锚**（规则首段、`className` 字面量），注释性历史提述不携锚词（0.12.11 实录：全词计数锚撞自家注释假红一轮）。
- **计数新鲜度**：对外主张的测试计数一律当轮复跑取数，禁引历史轮次、既往评审或上下文摘要里的数字——回退/追加会使旧数字失真（issue #57 0.12.15 实录：顶条沿用 R1 时代 28/74，实测 22/68）。引用时附文件组合（tests/<file>），让主张可核对。
- **grep 计数主张「pattern 逐字随账」**：把 grep/rg 命中数作为证据引用时，落账形态 = pattern 原文逐字 + 命中数 + 取数日期；集合运算主张（差集/总数差）分述并给两侧明细——禁止把一次检索的计数转述到另一次检索的引文上，或把总数差写成集合差（2026-11-18 计划评审 Q1/Q6 实录：pattern A 的 80 处配到 pattern B 的引文、相差 15 处；总数差 15 误写「差集 15」而实际 B 独有 46 处——两起均靠评审复跑才揭穿）。计数类主张一律可由读者原样复跑。
- **守卫类交付同 commit 自证**：commit message 声明「新增守卫/门禁」时，该守卫的可执行用例须随同一 commit 落地并可跑（红队双向：构造违规应红、基线应绿）——round-2 P8 实录：a45373b 声明的 i18n 死键反向守卫未随 diff 落地，跨两轮评审才补齐，期间 16 枚死键无防线。
- **代理判据改造 / 判据字段 population 变更 → 全仓普查该代理的全部消费点**：用某字段形态充当分类判据（实录：`typeof it.owner === "string"` 代理「社区截图源」）时，该字段的 population 语义一旦变更（ADR-0036 Task 3 给精选条目派生 owner），代理全数失效——R9（37e28bb）只修了收藏徽章消费点、同轮漏了 detail-modal 截图门，0.12.17 发版前人工核验才炸出（精选卡截图条恒空）。改造此类判据或引入同族字段时，`grep -rn '<判据表达式>' src/` 清点消费点并逐个表态（改判据/留原样/加守卫钉），产出随评审红线可核对。
- **取舍三件套**：在代码或计划里写下「有意为之」的取舍（含「勿当 bug 修」类禁改注记）时，同处写全三件——①**前提**（可观测的行为断言 + 实测证据或 sha；读码推断须标「未验证」）②**失效判据**（观察到什么即前提破产）③**影响面**（约束哪些 profile / 入口 / 臂）。缺项注记按未验证处理：后来者可修复并作废，作废时写明破产的前提。机械在场检查：`scripts/check-tradeoff-notes.mjs`（`tests/check-tradeoff-notes.test.mjs` 对 `src/` 实树断言零缺项）。（issue #107 实录：FP3「registry 臂恒不传 profile、desktop 各建各代、语义无害」的前提从未在非 web profile 实测，注记却令 0.9.5 读路径扫修漏掉 registry 臂，bug 自 0.9.87 存活到 0.13.2。）
- **测试零外网由守卫保证**：`npm test` / mutate / CI 预载 `tests/helpers/offline-guard.mjs`，非 loopback 的 fetch 与 socket 连接当场抛 `TEST_NETWORK_BLOCKED`。行为级用例的**红相也要走确定性路径**——给各缓存段置版本互异的夹具、用环回源，不以「miss → 探测失败」判红（`npmLatestInner` 首腿恒走 npmjs，`DSHM_NPM_REGISTRY` 钉不住；issue #107 实录：红相真联网拉整份目录，快网络上假绿、慢网络上 flaky）。定向单跑同样带 `--import` 预载。
