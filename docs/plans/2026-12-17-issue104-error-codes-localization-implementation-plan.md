# issue #104 错误码与宿主回传文案本地化 · Batch 1a 实施计划（2026-12-17）

决策依据：[ADR-0042](../adr/0042-host-copy-error-codes-localization.md)（owner 2026-12-17 拍板全案）。本计划是 ADR-0042 分批策略的第一刀，范围严格限定为「协议键 + 客户端三步接线 + Top 结构化族派生码 + errcode 词典（八语）」。Batch 1b/2 边界见文末。

行号为 2026-12-17 现场复核值（本轮逐文件 read/grep 过），消费时以符号锚优先。

## 0. 现场事实锚（动手前复核口径）

- `src/core/host-api.ts` errorStatus()（:298-371）：BadJson→400（:299）、413（:300）、415（:301）、RegistryConfigError→422（:302，本批不派生）、ApiProtocolError→status+code（:305）、ProfileUnsupportedError→409+code unsupported-on-profile（:306-309）、DesktopOpsError→409+code+failureClass（:310-317）、UpgradePathUnsupportedError→409+code upgrade-unsupported（:318-323）、ToggleError→403/404/409+code（:324-327）、InstallGuardError→409+toWire（:328-341）、IncompatibleError→409+issue（:342-346）、TransactionError→500+detail（:347-367）、默认→500+failureClass target（:368-371）。
- 协议层 throw 站点（grep「缺少」host-api.ts = 11 处；BadJson throw 3 处 + readBody 1 处 + UnsupportedMediaType 1 处 + ApiProtocolError 带 code 可归 API_* 闭集 2 处）——**台账写「缺少 * 13 处」，host-api.ts 协议层实测 11 处**；差额 2 处为 `market-mutation.ts` / `npm-integrity.ts` 的「缺少 dist integrity」「缺少可安装来源」域站（INSTALL_*/PACKUMENT_* 族，Batch 1b），不在本批（严格不扩大）。
- 客户端：`src/client/hooks.js:35` `new Error(data.error || …)`；:37-48 专用通道（err.issue / err.unsupported / err.guard / err.failureClass）零变化；`useAsync` :66、`useMarketData` :140 列表加载臂 `String(err.message)`；消费点 installed-tab.jsx:111 `failed.read`、market-tab.jsx:510 `failed.load` + :515-518 信任分流。
- `src/client/op-outcome.js:71-77` mutationFailed 兜底 `lookup('failed.<verb>', { err: e.message })`。
- `src/client/market-state.js:389-396` 中文子串信任分流（「不可信 Host/Origin」「宿主信任检查服务不可用」）；`tests/client-hardcoded-cjk.test.mjs:21` PROTOCOL 白名单两字面量。
- 词典：`src/client/dicts/{zh,en,ja,es,fr,de,ru,pt}.js` 每语 340 键；动态键/前缀证据锚机制 `tests/client-i18n.test.mjs:88-96`（DYNAMIC_PREFIX_EVIDENCE）+ 死键反向守卫 :109-112。
- ToggleError 码闭集（toggle.ts:55）：`protected/not-installed/unaddressable/unknown-plugin`；DesktopOpsError 码闭集（profile-ops.ts:55-64）：`no-manager/install-refused/enable-failed/remove-failed/verify-failed/release-age-wait/rollback-failed/upgrade-unsupported/no-exec-capability`（**9 码**——台账写「八 kebab 码」，`no-exec-capability`（ADR-0034）未计入；本批给它**不派生** errorCode，见 §5 边缘）；`build-approval-needed` kebab 码**全仓无生产点**（build 审批走 needsBuildApproval 结构化成功载荷，非错误信封）。

## 1. 协议层（src/core/host-api.ts）

### 1.1 fail() 装配器（新增）

```ts
export class ApiFailError extends Error { readonly errorCode: string; readonly status: number }
export function fail(errorCode: string, message: string, status = 400): ApiFailError
```

- 轻量 Error 携 SCREAMING_UPPER 码 + status；errorStatus 单臂识别（`instanceof ApiFailError`）投影 `{ ok:false, error, errorCode }`。
- `BadJsonError` / `BodyTooLargeError` / `UnsupportedMediaTypeError` 三类全仓无其他引用（grep 实测 0 命中）→ 同刀删除，臂随装配器退役。**413/415 的既有 error 文案逐字移到装配点**（『请求体过大』『Content-Type 必须是 application/json』），wire 文案不变。

### 1.2 throw 站点迁移清单（18 处改 fail，8 处保留 ApiProtocolError 原形）

| errorCode | 站点（符号锚） | 处数 |
|---|---|---|
| API_BODY_TOO_LARGE | readBody `reject(new BodyTooLargeError())`（413） | 1 |
| API_UNSUPPORTED_MEDIA | parseRequest `throw new UnsupportedMediaTypeError()`（415） | 1 |
| API_BAD_JSON | parseRequest 三 throw（空体/非法 JSON/顶层非对象，400） | 3 |
| API_MISSING_PARAM | 「缺少 *」11 处：`BadJsonError('缺少 method')`、`ApiProtocolError(400,'缺少 id')`×3、`'缺少 pkg'`×4、`'缺少 enabled（必须为 boolean）'`×2、`'缺少 registryUrl'`×1（全 400） | 11 |
| API_METHOD_REMOVED | `ApiProtocolError(400, '参数 primaryOnly 已删除…')` | 1 |
| API_UNKNOWN_METHOD | switch default `ApiProtocolError(404, \`未知 method: …\`)` | 1 |

保留原形（无新 errorCode）：委派不可用（kebab code 逐字保留）、信任拒绝 401/403、405 只接受 POST、MarketQueryError 透传、非法 sort、非法 probeMode、参数 npm、非法 ids（8 处）——闭集外码本批不造（不扩大）。

### 1.3 errorStatus() 组装层派生（错误类构造点零改动）

新增模块级映射表 `LEGACY_CODE_ERROR_CODES`（kebab→SCREAMING，15 键）：

```
trust-delegation-unavailable→TRUST_DELEGATION_UNAVAILABLE
unsupported-on-profile→PROFILE_UNSUPPORTED
protected→TOGGLE_PROTECTED / not-installed→TOGGLE_NOT_INSTALLED
unaddressable→TOGGLE_UNADDRESSABLE / unknown-plugin→TOGGLE_UNKNOWN_PLUGIN
no-manager→DESKTOP_NO_MANAGER / install-refused→DESKTOP_INSTALL_REFUSED
enable-failed→DESKTOP_ENABLE_FAILED / verify-failed→DESKTOP_VERIFY_FAILED
remove-failed→DESKTOP_REMOVE_FAILED / rollback-failed→DESKTOP_ROLLBACK_FAILED
build-approval-needed→DESKTOP_BUILD_APPROVAL_NEEDED（预置，现无生产点）
release-age-wait→DESKTOP_RELEASE_AGE_WAIT
upgrade-unsupported→UPGRADE_UNSUPPORTED（DesktopOpsError 臂消费）
```

各臂 errorCode 投影（payload 增键，既有字段含 `code`/`failureClass`/`issue`/`detail`/`reason` 全部逐字保留）：

- ApiFailError 臂：`errorCode: err.errorCode`。
- ApiProtocolError 臂：kebab code 查表；**无 code 且 status===403 → TRUST_REJECTED**；401 认证失败不派生（不误标信任拒绝，客户端回原文零变化）；其余（405/400 域站点）不派生。
- ProfileUnsupportedError 臂：`PROFILE_UNSUPPORTED`。
- DesktopOpsError 臂：`err.code` 查表（upgrade-unsupported→UPGRADE_UNSUPPORTED）；`no-exec-capability` 不派生（表外）。
- UpgradePathUnsupportedError 臂：`UPGRADE_PATH_UNSUPPORTED`（固定，不经表——同码 upgrade-unsupported 在该臂语义为「web 梯不支持」）。
- ToggleError 臂：`err.code` 查表。
- InstallGuardError 臂：`INSTALL_GUARD_BLOCKED`。
- IncompatibleError 臂：`INSTALL_INCOMPATIBLE`。
- TransactionError 臂：`status==='manual-repair' && snapshotRestoreVerified===false → TX_RESTORE_VERIFY_MISMATCH`，否则 `TX_FAILED`。
- RegistryConfigError 臂 / 默认 500 臂：本批不派生（REGISTRY_*/INTERNAL_ERROR 归 Batch 1b/2）。

**闭环核对：派生 21 码 + API_* 6 码 = errcode.* 27 键。台账「共 28 码」为算术 slips（21≠28；枚举清单本身 21+6=27），本批以枚举清单为准，差额在最终汇报「边缘」节如实记录。**

## 2. 客户端三步接线（未命中词典 = 字节级回退旧形态）

1. **hooks.js** `api()`：`data.errorCode` 为 string 时挂 `err.errorCode`（既有四专用通道不动）。`useAsync` state 增 `errorCode` 字段（catch 臂取 `err.errorCode`）；`useMarketData` 增平行 `errorCode` state（成功/重开清 null）并在返回对象透出——两者均为加字段，既有消费者零感知。
2. **i18n.js** 新增纯函数 `errorCodeText(lookup, errorCode, detail, fallbackKey, fallbackParams)`：`errcode.<CODE>` 查得（≠裸键名）即返回模板（`{detail}` 嵌宿主原文 message）；键缺席（未知/跨代 code）回退 `lookup(fallbackKey, fallbackParams)`——与旧渲染逐字节一致。
3. **消费点三处**：
   - op-outcome.js mutationFailed 兜底臂 → `errorCodeText(lookup, e?.errorCode, e?.message, PLAIN_FAIL_KEY[verb], { err })`；
   - installed-tab.jsx:111 `failed.read` 臂 → `errorCodeText(lookup, errorCode, error, 'failed.read', { err: error })`；
   - market-tab.jsx:510 `failed.load` 臂同构。
4. **信任分流改码**：market-state.js `isHostTrustRejection/isHostTrustDelegationUnavailable` 判据改为 `errorCode === 'TRUST_REJECTED' / 'TRUST_DELEGATION_UNAVAILABLE'`，两条中文字面量随刀删除；market-tab.jsx :515-518 改传 `errorCode`。errorCode 缺席（旧形态）两判据恒 false → 市场页回退裸错误+重试（既有形态）。
5. **CJK 白名单退役**：tests/client-hardcoded-cjk.test.mjs PROTOCOL 集与防腐烂断言随字面量同刀删除（LATENT 死表豁免不动）。

行为零变化承诺（CODING-STANDARDS 格）： errorCode 缺席/未收录时，三消费点渲染文本与旧版**逐字节一致**、DOM 结构不变（同 className 同节点数）；命中时仅文本变化（特性本体）。几何/样式零改动。

## 3. 词典（八语 × 27 键 = 216 条新增，340→367 键/语）

`errcode.*` 每码一条带 `{detail}` 的模板（占位符集合八语一致=恰 `{detail}`）。zh 语义准确为先；en/ja/es/fr/de/ru/pt 机翻初稿（风格沿 #103：简短英文句式 + ASCII 标点，非中文词典零汉字守卫自动把关）。zh 组示例：`API_MISSING_PARAM→"请求缺少必要参数（{detail}）"`、`TX_RESTORE_VERIFY_MISMATCH→"profile 变更失败，且快照还原复验未通过——可能需要人工修复（{detail}）"`。词典文件尾部增独立注释组块，八语键集逐键相同。

动态键证据锚：`tests/client-i18n.test.mjs` DYNAMIC_PREFIX_EVIDENCE 增 `{ prefix: 'errcode.', anchor: 'errcode.${', where: 'i18n.js errorCodeText（op-outcome/market-tab/installed-tab 消费）' }`；死键反向守卫经前缀自动放行 27 键；parity/占位符/零汉字守卫自动钉。

## 4. 测试重钉清单（预期全绿为门，新增断言钉新行为）

| 文件 | 动作 |
|---|---|
| tests/host-api.test.mjs | 新增 errorCode 断言（每臂代表站点：400/413/415/404/403 信任双分支/toggle 四码/desktop/upgrade-unsupported×2/guard/incompatible/transaction 双码）；既有断言零改动 |
| tests/hooks-api.test.mjs | 新增 2 条：data.errorCode→err.errorCode 透传；errorCode 缺席不挂键 |
| tests/client-op-outcome.test.mjs | 新增 describe：errorCode 命中（errcode 键+{detail}）/未命中（stub 裸键回退 failed.<verb> 字节级旧形态）；既有 8 条不动 |
| tests/issue86-trust-triage.test.mjs | 判据重钉为码判（①②③改 errorCode 入参）+ 服务端映射源锚（host-api.ts 含 `TRUST_REJECTED`/`'trust-delegation-unavailable': 'TRUST_DELEGATION_UNAVAILABLE'` 字面量）+ 八语 err.trust 在场块保持 |
| tests/client-hardcoded-cjk.test.mjs | PROTOCOL 白名单两字面量+防腐烂循环删除 |
| tests/client-i18n.test.mjs | 前缀证据锚 + 已知键抽查补 2 枚 |
| scripts/mutants.json | 信任判据改码登记单点变异一枚（suite=issue86-trust-triage，build 不需——纯 client 源锚） |
| grep 自查 | client-locale-wiring（失败文案锚 0 命中，无需跟随）、client-render-smoke（无 failed.* 锚；SSR 冒烟自动覆盖新渲染路径）、host-api-profile（payload 加键不破坏逐字 guidance 冻结断言，跑绿确认） |

## 5. 边缘（发现但本批不处理）

1. 台账「缺少 * 13 处」vs 协议层实测 11 处（差额 2 处属 Batch 1b 域站）。
2. 台账「28 码」vs 枚举清单实数 27（21 派生 + 6 API）。
3. DesktopOpsError `no-exec-capability`（ADR-0034）不在派生闭集——本批该码无 errorCode，客户端回原文；建议 Batch 1b 增 DESKTOP_NO_EXEC_CAPABILITY。
4. `DESKTOP_BUILD_APPROVAL_NEEDED` 现无错误信封生产点（needsBuildApproval 走结构化成功载荷）——映射表预置 + 词典键到位，前向兼容位。
5. 信任 401（宿主认证失败）不派生 TRUST_REJECTED——避免把「未登录」误标为「不可信来源」；如需区分可后续加 API_UNAUTHORIZED。
6. 400 域 ApiProtocolError（非法 sort/probeMode/ids/npm、405、MarketQueryError 透传）未进闭集——Batch 1b 可增 API_INVALID_PARAM 一条吃同域。

## 6. Batch 1b/2 待办边界（不在本批）

- **Batch 1b（纯 Error 大批迁移）**：REGISTRY_*（registry.ts 13 异文归并 5 码）、PACKUMENT_*、INSTALL_*（含 market-mutation.ts 628/840/1027「缺少 dist integrity/可安装来源」）、HTTP_*（httpx.ts 14 处）、GITHUB_*、杂项（LOCKFILE_VERSION_UNSUPPORTED/MANIFEST_INVALID/PATCH_YAML_INVALID/TAR_CORRUPT/BUILD_APPROVAL_INVALID）、DomainFailure 现成英文闭集 12 码随行、RegistryConfigError 422 臂、默认 500 臂 INTERNAL_ERROR 泛码。
- **Batch 2**：doctor 码族（doctor.ts 27 行 title/detail/hint）、release-age prose 细节、rest 复验细节等低频 ~40-60 处、词典补齐。
- 明确不在本批：Config description 双语合并（ADR-0042 决策 5，独立单文件改动）、上游 LocalizedText 提案、CHANGELOG/registry.json/tools.ts/cli.ts（硬约束禁碰）、commit/push/发版。

## 7. 门禁（唯一完成凭证）

`bash ~/workspace/01_docs/agent-ops/tools/resource-gate.sh` → `npm run lint` → `npm run typecheck` → 全量 `npm test`（基线 2670 例 / 0 fail / 1 skipped；词典加键后用例总数可增，**0 fail 硬门**）。长命令后台执行；过滤输出 `set -o pipefail` 保留原退出码。

## 8. Batch 1b 落地实录（2026-12-17，63d6e0c + d4ec135）

- §6 Batch 1b 全项落地 + 边缘②（API_INVALID_PARAM）与边缘③之 no-exec-capability（DESKTOP_NO_EXEC_CAPABILITY，九码表驱动）；盘点口径差异实测修正：registry 地址形态 14（+1）、market-mutation 14（+1）、versions 4（rate-limit 归 HTTP_UPSTREAM_FAILED）、httpx 14 处实为 HttpError 结构化类（errorStatus 增臂、构造点零改动）、dsh-cli 4 处仅 2 处属 packument 域。
- fail() 装配器迁叶模块 `src/core/api-fail.ts`（域站零反向环），host-api 原样再导出。
- 词典八语 55 errcode 键/语；mutants +`invalid-param-derivation-dropped`。
- **d4ec135 教训**：mutants `expect` 须钉 **it 标题**而非断言 message——failingTitles 只抽标题面；且 mutate.mjs 在 HEAD worktree 跑，未提交的测试拆分不可见（单点红验证须以提交后视角复验）。405/MarketQueryError 断言随刀拆独立 it。

## 9. Batch 2 落地实录（2026-12-17，本批收官）

- **doctor 码族**：DoctorFinding 增可选 `code`（纯超集键，title/detail/hint 原文恒不改字）——DOCTOR_FARM_LINK_DANGLING / DOCTOR_ACCOUNT_MISMATCH / DOCTOR_INSTALL_SOURCE_NON_REGISTRY / DOCTOR_EXCLUDE_RULES_DUPLICATED 四族站点全钉；unknowns 平行 `unknownCodes`（逐索引对齐，同序同长；DOCTOR_RUNTIME_VERSION_UNRESOLVED / DOCTOR_TARGET_VERSION_UNRESOLVED / DOCTOR_LAYOUT_SCAN_LIMITED / DOCTOR_RESIDUE_SCAN_HOISTED_SKIP / DOCTOR_RESIDUE_SCAN_UNKNOWN_SKIP 五码，unknowns 每员恒有码），wire 面仅 unknowns 非空时在场（空数组不发键）。doctor API payload 整包透传，码随行零接线。
- **DOCTOR_* 词典条目本批不进 dicts/**：实测 src/client 零 doctor 消费面（面板不渲染 findings），加键即死键——码为 wire 面向外部消费方的超集键，词典条目推迟到消费面落地时再补（范围修正记录在案）。
- **泛码兜底**：默认 500 臂 INTERNAL_ERROR（error 原文/failureClass target 不变）；RegistryConfigError 422 臂 err.errorCode 缺席 → REGISTRY_CONFIG_INVALID 缺省（error/errors 逐字保留）。两码进词典（客户端 op-outcome/加载臂真实消费）。
- **DomainFailure 随行派生**：TransactionError 臂 failure.code 在场 → `TX_<code>`（快照复验未过仍优先 TX_RESTORE_VERIFY_MISMATCH 安全专用码；缺席防御性 TX_FAILED）——22 码闭集随行，词典按实施提示枚举收 TX 域高频 8 码（PROFILE_MANIFEST_UNREADABLE/INVALID、DEP_MISSING_AFTER_ADD、DEP_VERSION_MISMATCH、LOCKFILE_MISSING、LOCK_INTEGRITY_MISMATCH、POST_MUTATION_CONVERGENCE_FAILED、STILL_PRESENT_AFTER_REMOVE；「七条」系斜杠计数 slips，实为 8 码，词典增量以该枚举为上限），加既有 TX_FAILED/TX_RESTORE_VERIFY_MISMATCH，其余 14 码走客户端泛键回退。
- **长尾哨兵 4 处裁决**：registry :663（pruneCaches 内层 catch 吞转 pruned:false → warning 串）与 npm-integrity :134（atomicWriteFile 重抛后全数被 profile-transaction R2 兜底 catch 收编为 TransactionFailure note）**均不触信封——不迁**；dsh-cli :726/:733 profile 名安全守卫实测**全消费路径不触信封**（add 阶梯 attemptAdd 吞为 RunnerOutcome 文本「永不 throw」、remove 经 makeDshRunner.remove try/catch 收编 rawOutcome、事务侧再转 failure note）——同样不迁，原文保留。
- **测试**：doctor.test 悬空用例 + 码断言、runtime=null 用例 + 对齐契约（同序同长 + SCREAMING 形态 + 逐键抽查）、residue/布局 unknown 对齐与零 unknown 不发键用例；host-api 422 断言改判 + 默认 500 臂 INTERNAL_ERROR 双用例（Error/非 Error）+ TX 派生重钉（rolled-back → TX_LOCK_INTEGRITY_MISMATCH、manual-repair 复验通过 → TX_ROLLBACK_FAILED）；i18n 抽查 +3 键（INTERNAL_ERROR/REGISTRY_CONFIG_INVALID/TX_LOCK_INTEGRITY_MISMATCH）；mutants +`tx-failure-code-derivation-dropped` +`registry-config-default-code-dropped` +`internal-error-fallback-dropped` +`doctor-finding-code-dropped`（expect 均钉 it 标题）。
- **范围外挂账**：desktop 面码穿透（1a 起既有）、release-age prose（release-age-wait 码已派生，prose 随 detail 通道）、上游 Config LocalizedText 提案。
