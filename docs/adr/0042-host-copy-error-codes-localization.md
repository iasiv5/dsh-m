# 宿主回传文案结构化错误码与本地化（issue #104，ADR-0042）

dsh-m issue #104（2026-12-16，#103/ADR-0041 后续）：0.13.0 已把客户端面板 UI 对齐八语，但宿主进程产出的文本仍是中文并透传进已本地化的客户端模板——错误消息、guidance、Config schema 描述。

断裂面事实（2026-12-17 全量盘点实测；行号为当日源码现场）：

1. **宿主中文文案总量 ≈ 166 个 throw 装配点**：纯 `throw new Error` 87 处（registry 22、market-mutation 13、packument 11、npm-integrity 9、dsh-cli 4、versions 3、ustar 3、profile-transaction 3、installed 3、build-approval 3、community 2、activation 2、散点 7×1，另 2 处多行）；结构化错误类 throw 119 处（DesktopOpsError 30、ApiProtocolError 20、HttpError 14、DomainFailure 12、InstallGuardError 6、RegistryConfigError 5、TransactionError 4、其余各类 ~19），其中约 79 处消息含中文。
2. **客户端只把宿主原文当字符串**：`src/client/hooks.js:35` `new Error(data.error || …)` 直接把宿主中文原文变 `message`；除三条专用通道（`err.issue` / `err.unsupported`（仅 `code==='unsupported-on-profile'`） / `err.guard`）外，**通用 `data.code` 一律丢弃**；`op-outcome.js` 兜底 `lookup('failed.<verb>', { err: e.message })` 把中文内嵌进已本地化模板；`market-state.js:391/:396` 按**中文子串**匹配宿主 403 文案做信任分流（被 `tests/client-hardcoded-cjk.test.mjs` 的 PROTOCOL 白名单合法化）。
3. **仓内已有平铺 code 先例五族**：DomainFailure 的 SCREAMING 英文闭集（`profile-transaction.ts:118-121`，PROFILE_MANIFEST_UNREADABLE 等 12 站点）、ToggleError 四码（kebab）、`unsupported-on-profile`、`upgrade-unsupported`、`trust-delegation-unavailable`、InstallGuard violations code、DesktopOpsError 八码（kebab）——本 ADR 是把既有惯例收编为全量约定，不是新发明。
4. **Config description 无本地化通道**：`host.ts:44-53` 静态注册 7 条 `.description()`（schemastery API 只收静态串，激活时一次性登记）；宿主侧**拿不到可靠生效语种**——`locale.preference` 是可空偏好存储（undefined=跟随浏览器），生效语种只在浏览器侧 `LocaleRuntime`；上游 package-manifest 已有 `LocalizedText = string | {en,[locale]}` 形态但 Config schema description 不走该通道。

## 我们决定（2026-12-17，owner 拍板「全案：错误码 ADR+实现」）

1. **协议形态 = 平铺 `errorCode`，`error` 恒为字符串原文（方案 B）**。宿主响应在既有信封上新增可选 `errorCode` 键；`error` 保留中文原文不动——旧客户端（不识新键）零破坏，新客户端遇未知/缺席 code 回退原文，双向兼容。`errorStatus()`（host-api.ts:298-371）每臂补齐 `errorCode`；已带结构化 code 的错误类由**映射表在组装层派生** errorCode（throw 站点不动既有 `code` 值——保护 #86/#41 分流、failureClass 映射与既有文档）；纯 `Error` 站点改走 `fail(code, message)` 装配器（携带 code 的轻量 Error），分批迁移。既有 `code` 取值域（kebab/串形）**逐字保留**，新增 code 一律 SCREAMING_UPPER 命名空间形。
2. **错误码闭集 = 盘点报告 Top 30 起步，增量滚动**：`TRUST_*`（2）/`API_*`（6，其中 API_MISSING_PARAM 一条吃掉 13 处「缺少 *」）/`PROFILE_UNSUPPORTED`（沿用现值 `unsupported-on-profile` 的语义位）/`TOGGLE_*`（4）/`INSTALL_GUARD_BLOCKED`/`TX_FAILED`+`TX_RESTORE_VERIFY_MISMATCH`（DomainFailure 现成英文闭集随行）/`INSTALL_INCOMPATIBLE`/`UPGRADE_PATH_UNSUPPORTED`/`UPGRADE_UNSUPPORTED`/`DESKTOP_*`（8）/`INSTALL_*`（6）/`REGISTRY_*`（5）/`PACKUMENT_*`（3）/`HTTP_UPSTREAM_FAILED`/`GITHUB_*`（2）与杂项（LOCKFILE_VERSION_UNSUPPORTED/MANIFEST_INVALID/PATCH_YAML_INVALID/TAR_CORRUPT/BUILD_APPROVAL_INVALID）。低频站点（doctor title/hint、release-age prose、restore 复验细节等 ~40-60 处）归域泛码或 `INTERNAL_ERROR`，`detail` 保留原文——**不追求一次穷尽**，code 覆盖与词典分批补齐。
3. **客户端本地化 = 路线 a（每 code × 八语进 dicts/）**：新增 `errcode.<CODE>` 键族，每码一条带 `{detail}` 占位的模板（`{detail}` 内嵌宿主原文细节）；相似站点归并（REGISTRY_URL_INVALID 一条吃 registry.ts 13 条异文）。词条量级 +30~35 码 × 8 语 ≈ 240-280 条，词典 340→~600 键/语；`tests/client-i18n.test.mjs` 八语逐键 parity/占位符守卫自动钉住，机翻初稿流程沿 docs/i18n.md。
4. **客户端接线三步（每步全绿）**：① `hooks.js` 附加 `err.errorCode`（`data.errorCode` 透传，既有专用通道不动）；② `op-outcome.mutationFailed` 与列表加载失败臂改为 **code 优先查 `errcode.*`，未命中回退现行为（字节级不变）**；③ 信任分流 `isHostTrustRejection/isHostTrustDelegationUnavailable` 改判 `errorCode==='TRUST_REJECTED'/'TRUST_DELEGATION_UNAVAILABLE'`，中文子串匹配与 CJK 测试 PROTOCOL 白名单**同刀退役**——信任 403 与面板同进程出品（dsh-m host-api 自serve 客户端 bundle），无跨代际子串兼容需求。
5. **Config description = 双语合并静态串**：`host.ts` 7 条 description 改「中文 / English」形态（单文件改动，#104 内落地）；「Config schema 接受 LocalizedText」作为上游 feature 提案另立跟踪 issue（对外动作，需 owner 当轮批准后再提），本 ADR 不阻塞其上。
6. **doctor 文案 = 第二批次**：doctor.ts 27 行中文 title/detail/hint 走 doctor API 进面板 self-check，属宿主回传文案同族；归 `DOCTOR_*` 码族在第二批补齐，第一批不做。
7. **测试重钉面（盘点 §7 实测）**：profile-ops(32)/host-api(17)/registry(10)/profile-transaction renderFailure legacy 逐字(9)/client-operations(9)/release-age+upgrade-target+exec-route(22)/host-api-profile guidance 逐字冻结(6)/issue86-trust-triage(1)/client-hardcoded-cjk 白名单(1)/hooks-api(5) 及各域散点——随批次同步；ADR-0030「guidance 六条逐字冻结」口径随本 ADR 解冻为「guidance 英文化 + guidance 键随 code 词典化」，在 ADR-0030 加修订注记。
8. **分批实施**：Batch 1 = 协议键 + 客户端三步接线 + Top 30 码核心站点 + errcode 词典（八语）；Batch 2 = doctor 码族 + release-age/prose 细节 + 剩余站点 + 词典补齐。每批独立全绿（lint/typecheck/全量 test），可分开发版。实施计划落 `docs/plans/` 后开工。

## Considered Options

- **方案 A：`error` 变对象 `{code,message}` 嵌套**——旧客户端 hooks.js 直接拿 `data.error` 当字符串，会显示 `[object Object]`，破坏面全量；且 InstallGuardWire「各端信封自拼」惯例被打破——否决。
- **路线 b：code → 既有 failed.* 泛化键映射**——只加 ~10 键，但 registry 22 条异文坍缩成一条泛化文案 + 中文细节，用户可见语义损失大，违背 issue 目标——否决（仅作为未知 code 的 fallback 保留）。
- **激活期读 `locale.preference` 选 Config 描述语言**——偏好可空（跟随浏览器时宿主无从得知），且切换需插件重载；dsh-m 是宿主命脉插件，重启成本不可接受——否决，双语静态串 + 上游通道跟踪。
- **等上游 Config LocalizedText 通道再本地化**——周期不可控，7 条描述的痛点不必等——否决为主路径，立跟踪 issue 并行推进。
- **一次性把 166 站点全部码化**——长尾低频站点收益低、评审面爆炸——否决，Top 30 起步 + 泛码兜底 + 增量滚动。

## Consequences

- 词典键数 340→~600/语，`lib/client.js` 内联增量实测后记入发版 CHANGELOG。
- 旧版客户端/新版宿主、新版客户端/旧版宿主双向零破坏（`error` 恒字符串；`errorCode` 缺席即回退）。
- `market-state.js` 中文子串分流与 `tests/client-hardcoded-cjk.test.mjs` PROTOCOL 白名单同刀退役；宿主文案对 en 用户的可读性由词典模板 + `{detail}` 原文兜底承接。
- ADR-0030 guidance 冻结口径解冻（修订注记）；GLOSSARY 增「错误码」「宿主回传文案本地化」词条。
- 上游 Config LocalizedText 提案与 doctor 第二批次不静默丢弃，分别以跟踪 issue 与 Batch 2 承接。
