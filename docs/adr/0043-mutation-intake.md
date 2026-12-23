# 变更受理：Profile 变更的单点受理——profile 绑定、分臂与会话收拢（ADR-0043，2026-12-23）

发起自 2026-12-23 架构评审（单项，钢人裁决）与随后的 /grill-with-docs 对齐。事实一：同一套编排——能力表检查 → 执行能力门 → 选梯（web 文件事务 / 官方管理器委派）→ 传 profile → 拼 desktop 依赖——在面板（`src/core/host-api.ts`）、agent 工具（`src/tools.ts`）、CLI（`src/cli.ts`）三个通道各写一遍；profile 以三种键名（`profile` / `profileName` / `profileDir`）、两个袋子（opts / deps）和若干位置参数手工穿过约 60 个调用点，namespace 以字面量穿线；core 入口在漏传时静默落回 web（30 个导出入口带可选或缺省的 profile 类参数）。

事实二：后果是一类反复出现的 bug——通道漏传上下文，core 落回 web；开发机只有 web profile，按定义看不见，desktop 与自定义名 profile 上才暴露。2026-10-01 至 12-18 至少 8 笔修复（a7b618e、36b212c、f2bf5be、ae2b49f、3483bb6、646b6e2、6a31f1c、c20dc29、aac2f4b；issue #39 #42 #43 #107），三轮「全量接线」后仍有漏网：web 梯 install / upgrade 的清单与社区目录查找不带 profile（`src/core/host-api.ts:887`、`:965`，`src/tools.ts:369`、`:494`，`src/cli.ts:405`、`:442`），`dshm registry` 同类（`src/cli.ts:382`）。既有守卫是源码文本计数锚（`tests/host-api-profile.test.mjs:688` 钉 13 次、`tests/tools-install.test.mjs:186` 钉 10 次），数的是「在场」，对漏传不红；通道层测试用的是不检查实参的假件。

## 我们决定（2026-12-23，架构评审钢人裁决 + /grill-with-docs 共识）

1. **完成判据（五条，均可机械核对）**：
   - core 入口不再接受可选的 profile 实参，也不再有「缺省落回 web」；不传就调不到。
   - 能力表检查、执行能力门、选梯、desktop 依赖拼装只在一个 module 里。
   - 三个通道文件里，除 `ping` 回显外不再出现 `profile.dir` / `profile.name`。
   - 漏网修掉，并有「真实 core + 非 web profile」的用例钉住。
   - 两枚计数锚退役。
2. **范围：读写都纳入**。写路径经单点受理完成选梯；读写全部 core 入口的 profile 与 namespace 改成必填、单一形态。理由：同一类 bug 的 8 笔修复里 4 笔在读路径，只做写路径挡不住下一个 #107。
3. **变更会话收拢**。变更会话（`withMutationSession`）由受理点获取一次，内部函数不再获取；「非重入、不得重复获取」由构造保证，不再只写在注释里。随之接受一处行为变化：desktop 的卸载与开关（现于会话外）此后与安装、升级串行。
4. **外部操作记账不进第一刀**。22 处手写 `journalExternalOperation` 与记录形态（ADR-0018）本刀不动；受理点为记账留位置，收拢记账作为第二刀单独评审。
5. **CLI 走同一个受理点**。配置为「不过执行能力门、只走 web 梯」；ADR-0034「CLI 不加门」与 CLI 拒绝 desktop 名的既定口径不变。
6. **行为口径**：除两处外逐字节不变——错误信封、错误码、指引文案、工具返回结构、记账记录、CLI 输出。例外：① 漏网修复（自定义名 profile 下 install / upgrade 的清单查找带 profile）；② 第 3 条的 desktop 卸载与开关进会话。通道间的既有差异留在通道里（面板把装后守卫拦截映射成 409 信封，工具转成结构化结果）；「先过门后查能力表」与相反次序已核等价，受理点内统一。
7. **交付切分**：热修先行（两处漏网 + 真实 core 非 web profile 用例，单独 PR，发 0.13.5）；重构为文档先行（本 ADR + 术语表词条 + 实施计划）与实现 PR，零行为变化、不带版本号，搭下一次发版。
8. **验证口径**：热修在隔离 web 宿主（know-how 049，profile 名 `issue51e2e`，即自定义名形态）实测；重构靠契约测试与全量门禁，另在隔离宿主冒烟；desktop 装机面本机不可验，CHANGELOG 如实写「未验证」。
9. **接口形状（design-it-twice 三稿裁决，owner 2026-12-23 拍板）**：以端口与适配器稿为骨架，附四处修订——① 删 `env.reads`（读侧覆盖维持逐调用 deps，面板读覆盖留在 dispatcher 小袋）；② 通道测试缝（`RecordingLadder` 或 stub `accept`）由实施计划期定；③ 两枚源码计数锚（host-api 13 / tools 11）退役，改反向零提及源锚（三通道文件不含 `profile.dir`/`profile.name`、不 import 写核模块）；④ 管理器类型统一为 `DesktopManagerLike`，13 处 `as never` 桥退役。接口概要：`createIntake(env, binding)` 产出 `{ scope, assertAllowed(action), accept(req) }`；binding = { profile: ActiveProfile, namespace, channel, policy: 'host'|'cli' }（CLI = 不过执行能力门、只走 web 文件事务）；请求为闭联合（install/upgrade/uninstall/set-enabled/self-upgrade，cfg 与 signal 逐调用）；三具名端口 PluginManagerPort / RegistryNetPort / LadderPort，前两者生产 + 测试两适配器，LadderPort 的两个生产适配器即 web 文件事务与官方管理器委派；变更会话由 `accept` 获取一次；restart 不进受理（能力表判定经 `assertAllowed` 复用，执行留在各通道）。三稿全文存评审 scratch（不入库）；三稿合计约 20 条「行为零变化」陷阱清单由实施计划逐条核对。
10. **与 ADR-0030 的关系**：ADR-0030 决策 3 的目标（写路径全量接线）不变；达成方式由「枚举调用点 + 源结构锚计数」改为「构造保证」。ADR-0030 另加修订注记指向本 ADR，旧 ADR 不删。

## Considered Options

- **A 最小面（`mutate(scope, req, deps)` 单函数）**：接口最小、读侧拒绝并成假深的 `read()`，但 deps 并集袋（~22 字段）类型不表达「哪个字段对哪个 op 生效」，且未解决双管理器接口问题（13 处 `as never`）——否决为骨架；其发现（`runTransaction` 死注入位、CLI 须显式关门、读侧不并 `read()` 的判断）并入。
- **B 绑定对象（`createIntake(binding, ports)` 出对象，每动词一方法 + 八个读方法）**：调用方手感最好、统一管理器类型、反向锚方案讲得最清楚，但读方法长在 Intake 上构成「第二市场门面」（自认漂移风险），binding 内 profile 与 ctx 三字段重复——否决为骨架；其反向零提及锚方案与管理器类型统一并入。
- **维持现状 + 加固计数锚**：对「漏传」类缺陷结构性无效——锚数的是「在场」，漏一处计数不变；8 笔修复 / 4 个 issue（#39 #42 #43 #107）的复发史直接否决。

## Consequences

- **行为变化（唯二，逐字节之外）**：① 两处漏网修复——自定义名 profile 下 web 臂 install/upgrade 的清单与社区目录查找带 profile、`dshm registry` 带 profile；② desktop 卸载与开关进入变更会话串行。错误信封、错误码、指引文案、工具返回结构、CLI 输出、记账记录均逐字节不变。
- **测试面变化**：读侧 ~140 处缺省调用机械改形（估算，窗口法）；通道参数捕获假件迁到端口假件 / `RecordingLadder`；五个「缺省落 web」钉例（toggle.test.mjs:105、installed.test.mjs:234/:244 等）改写为显式 scope 断言；mutant `registry-summary-profile-dropped` 随接线迁锚；desktop 串行化补显式钉例。
- **规模（三稿估计）**：src 约 11 个文件（host-api.ts 约 −230 行）；tests 约 28 个文件、约 250 个调用点。
- **文档面**：术语表新增「变更受理」「能力表」两条，「外部通道」词条一句随改；ADR-0030 加修订注记。
- **回退面**：revert 实现 PR + 版本递增即回现状；无数据迁移、无环境残留。

## 修订注记（2026-12-23，R1 计划评审）

决策 3「三个通道文件里，除 `ping` 回显外不再出现 `profile.dir` / `profile.name`」的口径修订为**记账锚**口径：通道三文件的上述字面出现点收敛为已批准的绑定读集合——host-api `profile.dir`×2（doctor 与 self-check 两案例的现状绑定读原样保留，非手工穿线）与 `profile.name`×1（ping 回显）、tools `profile.name`×1（错误文案的 scope 读）、cli 全零；实施计划以精确计数锚钉住该集合，新增出现即红。修订原因：首轮独立评审实证 doctor/self-check 两案例的合法绑定读被原口径误伤；「无手工穿线」的意图不变。
