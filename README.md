# dsh-m — DeepSeek Harness 插件市场

[![Registry Check](https://img.shields.io/github/actions/workflow/status/iasiv5/dsh-m/registry.yml?branch=main&label=Registry%20Check)](https://github.com/iasiv5/dsh-m/actions/workflows/registry.yml)
[![npm](https://img.shields.io/npm/v/dsh-m?label=npm)](https://www.npmjs.com/package/dsh-m)
[![License](https://img.shields.io/github/license/iasiv5/dsh-m?label=License)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.1_%7C_0.3.0--rc.2_%7C_0.3.0--rc.3_verified-2563eb)](#兼容与常见问题)

[English](./README.en.md) · 中文

dsh-m 把 DeepSeek Harness（DSH）的插件**发现、安装、管理与更新**放进同一个界面。社区目录与人工精选同时可搜；侧栏面板、7 个 Agent 工具和 `dshm` CLI 共用一套市场数据。无需额外的市场服务器或账号，插件操作仍由本机 DSH 宿主管理。

![侧栏插件市场：精选分区、分类与插件卡片](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/marketplace.webp)

## 30 秒上手

在 DSH 官方「插件管理 → 添加插件」中输入 `dsh-m`，选择可用的安装源并安装。**Web 重启服务并刷新页面；Desktop 退出并重新打开应用**。随后从侧栏底部进入「插件市场」。

![在 DSH 官方插件管理界面安装 dsh-m](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/official-plugin-install.webp)

无图形界面的 Web 宿主也可执行 `dsh plugin --profile web add dsh-m`（**桌面应用请勿使用**——该命令写死 `web` profile，装进去不会被加载；桌面插件请走上方官方插件管理页）。Node.js 需 ≥ 22.19.0；支持的 DSH 代际见[兼容表](#兼容与常见问题)。`npm install -g dsh-m` **仅安装独立 `dshm` CLI**，不会把市场插件注册到 DSH profile。

> 官方插件管理界面的就地更新能力以宿主版本和界面提示为准；如果明确提示不支持，请按提示卸载旧版后重新安装。卸载不会自动清除插件数据。

## 浏览、搜索与安装

- **社区 + 精选**：社区目录默认开启，收录 6,000+ 个条目（随上游目录持续增长，实际以面板计数为准）；精选清单按「装机必备 / 投资交易 / 崔添翼精选 / 宝玉专区 / 歸藏专区 / iasi自研 / 腾讯轻量云专区 / 观察区」八桶策展。重名条目以精选为准：跨区搜索只呈现精选版本，社区浏览则会保留这类条目并以「精选」徽章标注。
- **分区浏览、全局搜索**：分类、排序（社区区可按下载量 / Stars / 收录日期）和分页在各区独立保留；输入中文或英文关键词时，同时搜索社区与精选，并分别展示命中数。收藏保存在浏览器本地（localStorage），不进 profile、不上服务端。
- **安装前先看详情**：卡片显示来源、安装状态与版本，图标优先取目录或包内声明、缺失时回退 GitHub 头像或首字母占位；详情展示说明、兼容信息和可用的安装入口。「作者自用」「版本无关」等徽章是受众与适配提示，不代表安全或质量背书。npm 包锁定**精确版本并校验 integrity**，GitHub 来源锁定 **commit SHA**；peer 不兼容时先提示风险，未经确认不强行安装。

| 社区分类 | 精选策展 |
|---|---|
| ![社区目录与开放分类筛选](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/community-catalog.webp) | ![精选清单的八桶策展分区](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/curated-registry.webp) |

![跨区搜索「皮肤」：精选命中置顶，社区命中分组呈现](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/search-results.webp)

![插件详情：分类、版本、来源、安装命令和安装入口](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/plugin-detail.webp)

> **社区收录不是安全审查。** 6,000+ 条目录来源广泛，安装前请核对作者、代码与所需能力；能力字段缺失表示「未扫描」，不表示「未发现风险」。

## 已装插件与设置

「**已装**」只反映当前宿主 profile 的实际插件：区分市场/非市场来源，显示运行相位与可用更新，并提供开关、升级、「全部更新」和确认后卸载——批量更新逐项串行执行、遇真实失败即停，dsh-m 自身固定最后升级。相关操作进度与结果会统一记录。开关可能即时生效或需要重启，应以操作结果为准。卸载只移除插件引用，不会默默删除用户数据，疑似残留路径会单独报告。

![已装页：版本、来源、运行状态与开关；截图已隐藏本机 profile 路径](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/installed.webp)

「**设置**」可查看社区目录的版本、获取线路和缓存状态，开关或锁定社区目录版本；也可下载默认精选清单、填入自定义地址并**校验后整体替换精选区**（社区区不变）。校验失败不改当前生效配置；恢复默认或成功应用均无需重启。

![设置页：社区目录状态与精选清单配置](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/settings.webp)

自定义地址支持 HTTPS、本机绝对路径或 `file://`（HTTP 仅限 loopback 调试），清单大小 ≤ 2 MiB、条目 ≤ 1,000。自定义源是独立快照，**不会自动同步默认精选**；源失效时保留该源最近的成功缓存，不会暗中切回默认。添加精选条目或了解完整校验规则，请看 [清单文案指南](https://github.com/iasiv5/dsh-m/blob/main/docs/registry-copy-guide.md)与[设计文档](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md)。

## 自定义页脚入口几何

0.12.11 起，侧栏页脚的市场入口提供七个 CSS 变量（缺省值=现值，不写零漂移）。在宿主自定义 CSS（如 dsh-skins 的自定义样式入口）覆写即可，无需改插件文件：

| 变量 | 缺省 | 说明 |
|---|---|---|
| `--dshm-entry-height` | `42px` | 展开态高度；须 ≥ 行高+2px（否则文字被裁切）且 ≥ 20px（可点区下限） |
| `--dshm-entry-margin-y` | `4px` | 上下外边距（缺省总占用 50px，与同槽位条目一致） |
| `--dshm-entry-radius` | 宿主 `--dsw-radius-md`（12px） | 圆角 |
| `--dshm-entry-font-size` | `14px` | 字号 |
| `--dshm-entry-line-height` | `22px` | 行高 |
| `--dshm-entry-icon` | `16px` | 图标尺寸 |
| `--dshm-entry-rail` | `36px` | 收起态圆形尺寸 |

示例——紧凑档（总占用 36px，不裁字）：

```css
:root { --dshm-entry-height: 32px; --dshm-entry-margin-y: 2px; }
```

入口本身已对齐宿主行刻度（内容起点 20px，与官方面板行/设置行一致；dsh-skins ≥ 1.5.30 同刻度）。

## Agent 工具与 CLI

| Agent 工具 | 能做什么 |
|---|---|
| `dshm_search` | 同时搜索社区与精选，在对话内展示插件卡片 |
| `dshm_list` | 列当前 profile 已装插件，含市场归属与更新状态 |
| `dshm_install` · `dshm_upgrade` · `dshm_uninstall` | 安装、升级、确认后卸载；兼容风险先行提示 |
| `dshm_toggle` · `dshm_restart` | 切换运行状态；经用户同意后重启 Web |

```sh
dshm search --query 主题 --source all
dshm list
dshm outdated
dshm registry
dshm doctor                # 只读体检；--profile desktop 检查 desktop profile
dshm install --id dsh-web-search
dshm upgrade --pkg dsh-web-search --yes
dshm uninstall --pkg dsh-web-search --yes
dshm toggle --pkg dsh-web-search --off --yes
dshm restart --yes
```

GUI 与 Agent 工具始终跟随**当前宿主 profile**（Web / Desktop）；独立 CLI 则操作 web profile，唯一例外是只读体检 `dshm doctor --profile desktop`，其余命令的 `--profile desktop` 会被拒绝——Desktop 插件管理走官方插件管理页。`--force` 可在用户已确认 peer 不兼容风险后用于安装或升级。`registry`、`search`、`outdated` 在清单不可用时明确失败，`list` 仍可列已装插件。完整参数与运行策略见[设计文档](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md)。

### 会话开关（dshm_* 工具与提示词注入）

官方**插件页**（侧栏「插件」→ dsh-m）设置区的**「AI 会话集成」卡**里有一个开关：**Agent 工具（dshm_*）与系统提示词注入**，缺省开启。它同时控制两项：

- **7 个 `dshm_*` Agent 工具**（搜索、列出已装与更新状态、安装、切换运行状态、卸载、升级、重启 Web）能否在对话中使用；
- **系统提示词里的用法引导段**：让插件类请求优先走 dshm 工具，而不是网页搜索或命令行。

关闭后，**新开的对话**不再提供这些工具，也不再携带引导段；市场页面与 `dshm` 命令行不受影响。已打开的对话里，AI 从下一次回复起也不能再调用这些工具；已经发生的对话内容（包括之前注入的提示词）不会被清洗，想要完全干净请开新对话。

注意：会话工具关闭期间，对话里让 AI 安装或升级插件不可用，可走市场页面按钮，或重新打开开关；settings 形态未识别的老宿主上，开关变化在插件重载后生效。底层仍是 `sessionTools` / `sessionPrompt` 两个独立配置字段，开关同时写入两者；手改配置只关 `sessionPrompt` 时工具仍可用，但开关会显示为关。

## 兼容与常见问题

| DSH Web 代际 | 设置通路 | 核验情况 |
|---|---|---|
| `0.1.2-rc.1` | cordis 配置降级 | 契约核对 |
| `0.1.5-rc.1 / rc.2` | `register()` scope | 已核对；rc.1 另有页面实测 |
| `0.1.7-rc.1 / rc.2` | `.volatile()` + `settings.update` | 已核对 |
| `0.2.0-rc.1 / rc.2` | 同 0.1.7 通路 | rc.2 与重启链路实测 |
| `0.2.1-rc.2` | 同 0.2.0 通路 | 装机/升级与 D3 自升级 dogfood 实测（0.10.x 线） |
| `0.2.1-rc.3` | 同 0.2.0 通路 | 最后完整实测于 dsh-m 0.10.11（link 装机：测试 1719/1719 零失败 + 七项兼容清单）；后续版本未复测 |
| `0.2.1-rc.4` | 同 0.2.0 通路 | 0.11.x 线 dogfood 宿主（本机 web 档 dsh-m 0.11.0 常驻运行）；0.11.1 发版（全量测试 1841/1841 + 发版门禁全绿）；官方契约核对取自 rc.3/rc.4 双版（ADR-0027） |
| `0.2.1-rc.5` | 同 0.2.0 通路 | 契约面等价重发布（宿主 web-app patch 相对 rc.4 零 diff）；rc.4 的核验结论按等价口径承接；0.11.x 线 dogfood 宿主已随宿主升级运行于 rc.5 |
| `0.2.2-rc.1` | 同 0.2.0 通路 | 新 minor 线首轮（宿主 web-app patch 含 UI bundle 行增删，非等价重发布）；0.12.x 线 dogfood 宿主已随宿主升级运行于 rc.1（2026-11-04 实机验收：市场面板、设置通路与全量客户端产物下发均正常） |
| `0.2.2-rc.2 / rc.3` | 同 0.2.0 通路 | 0.12.x 线 dogfood 宿主已随宿主升级常驻运行于 rc.3（dsh-m 0.12.17 实机常驻；2026-11-14 发版轮实机核验 + 全量门禁全绿） |
| `0.2.2-rc.5` | `configForms.whileServed` / `slots.inject`（rc.5 源码核对） | 0.12.x 线 dogfood 宿主（本机 web 档）已随宿主升级运行于 rc.5；2026-11-19 无头浏览器实测：dsh-m 0.12.22 客户端在 rc.5 宿主页面加载，设置页座位注册路径实际执行 |
| `0.3.0-rc.1` | 宿主 0.3.0 线首轮（runtime 升 Node 24 线；冗余沙箱升级误报上游已修） | 0.12.x 线 dogfood 宿主（本机 web 档）已随宿主升级运行于 rc.1（dsh-m 0.12.30 实机常驻；2026-12-14 升级轮核对：市场面板、设置通路与 journal/HTTP 探针正常） |
| `0.3.0-rc.2` | 同 rc.1 通路 | 0.13.0 线 dogfood 宿主已随宿主升级常驻运行于 rc.2（CHANGELOG 0.13.0 实测条目绑定 `6c9520e`：隔离 web 宿主 049 runbook 八语嗅探 + 设置菜单通路；doctor 农场全作用域扫描与 PROTECTED_MODULES 对齐官方 rc.2 同轮落地） |
| `0.3.0-rc.3` | 同 rc.1 通路 | 0.13.0 线 dogfood 宿主已随宿主升级常驻运行于 rc.3（2026-12-16 升级轮：`dshm doctor` 394 链悬空 0 / errors 0、`dshm_upgrade` 两插件成功（sba 0.5.5、sidebar-pins 0.2.2）、dshm search 正常；registry validate 新增 verified 完整性对照实机命中 0.2.1-rc.1 缺席；全量门禁 2659/2659） |

> 表中各代核验对应其时点的 dsh-m 版本：0.10.x 线的完整实测仅覆盖 DSH 0.2.1-rc.2 / rc.3，0.11.x 线覆盖 0.2.1-rc.4（rc.5 为契约面等价重发布，核验结论按等价口径外推），0.12.x 线覆盖 0.2.2-rc.1（2026-11-04 起）与 rc.2/rc.3（随宿主升级，2026-11-14 实机核验）、rc.5（2026-11-19 无头浏览器实测）、`0.3.0-rc.1`（随宿主升级，2026-12-14 实机核验）与 `0.3.0-rc.2` / `0.3.0-rc.3`（0.13.0 线随宿主升级，2026-12-14 / 2026-12-16 实机核验）；更老代际未经当前版本复测，不代表当前 dsh-m 可在其上运行。

> **DSH 0.2.3 alpha 线**：`0.2.3-alpha.2` 与 `0.2.3-alpha.3` 已在维护者的隔离环境中验证（信任层与面板挂载）。该线删除了 `connection.requestRejection`，dsh-m 0.12.28 起以框架准入 peer 代替（见 [ADR-0005](docs/adr/0005-dual-profile-support.md) 0.12.28 追记）。兼容表仍以 rc 代际为主要核验依据；`dsh.engines.dsh` 为 floor-only 声明（`>=0.2.0-rc.1` 无上盖），未列出的 alpha 版本不保证可用，如遇异常请在 issue 中注明宿主完整版本号。

**Desktop 与 Web 完全一样吗？** 不是。Desktop 的浏览、安装新包和开关作用于 desktop profile；升级/卸载等操作需宿主官方 `pluginManager` 提供相应能力，缺失时返回结构化拒绝和指引。Desktop 不提供 Web 的一键重启；变更需按应用提示退出并重新打开。两边的收藏、操作记录和已装状态互不串联。

**安装、更新后何时生效？** Web 按操作返回的激活要求处理：仅客户端更新可刷新页面；需要重启时先征得同意，再由宿主完成重启与后台重连。重启优先交还服务管理器按其 Restart 策略自动拉起；systemd 部署建议配置 `Restart=on-failure` 或 `Restart=always`，其余部署按各自方式重启。

**为什么 GitHub 插件的更新不跟踪 `main`？** 中间提交可能不稳定，dsh-m 跟踪 release / tag，并锁定其 commit SHA。匿名 GitHub 配额有限，未完成的检查会如实显示，不冒充「全部最新」。

**自定义清单不可用怎么办？** 优先使用该源上次成功的缓存；没有缓存时会提示清单不可用，已装管理仍能工作。修正地址或在设置页恢复默认即可。

**插件面板报「请求未通过宿主信任检查（不可信 Host/Origin 或跨站）」？** 这是 DSH 宿主的浏览器信任栅栏拒绝了该插件的 API 请求（dsh-m 自 0.9.0 起把入口信任检查委派宿主官方实现）。栅栏三条腿：① `Host` 头须是 loopback、`dsh web --host` 绑定的 IP 字面量、或 `--trusted-host` 声明的 authority（默认只信前两者）；② 不得带 `Sec-Fetch-Site: cross-site`；③ 带 `Origin` 时须与 `Host` 同 authority。远程域名/IP 访问时，按浏览器地址栏实际使用的 authority 补声明并重启：

```bash
dsh web --trusted-host <你的域名或IP>   # 可重复传多个；不带端口 = 该主机任意端口
```

`--public-url` 只做地址播报、不授予信任，需与 `--trusted-host` 配对。反向代理改写了 `Host` 时，须保证 `Origin` 与改写后的 `Host` 一致（nginx：`proxy_set_header Host 127.0.0.1:3080; proxy_set_header Origin http://127.0.0.1:3080;`），或代理透传真实 `Host` 并把该 authority 加进 `--trusted-host`。若同会话聊天等其他功能正常而仅插件面板 403，需区分 403 的来源：① 错误文案为「宿主信任检查服务不可用」（0.12.27 起）→ 宿主缺少信任检查服务，属 dsh-m 委派 fail-closed，附宿主版本号即可；② 响应体为纯文本（不是 JSON），来自宿主框架，常见于 DSH 0.2.3 alpha 线：`forbidden`（403）表示 Host/Origin/跨站信任检查未通过，即访问地址不在 `--trusted-host` 中、或反代改写了 Host/Origin，按上文的配对与反代要求排查；`unauthorized`（401）表示未通过宿主的认证（未登录或凭据失效），请按宿主的登录方式重新认证后再试；`authentication unavailable`（503）表示宿主的认证提供方故障，看宿主服务日志。请附宿主版本号与访问地址。

完整沿革见 [CHANGELOG](https://github.com/iasiv5/dsh-m/blob/main/CHANGELOG.md)，设计与开发细节见 [DESIGN](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md)、[ADR](https://github.com/iasiv5/dsh-m/tree/main/docs/adr)；编码与测试纪律（评审必读）见 [CODING-STANDARDS](https://github.com/iasiv5/dsh-m/blob/main/docs/CODING-STANDARDS.md)；贡献与收录政策见 [CONTRIBUTING](./CONTRIBUTING.md)；收录面维护（条目降级与下架台账）见 [registry-maintenance](./docs/registry-maintenance.md)。截图取自 Web 实例；面板版本、条目数与安装状态会随时间和 profile 变化。在源码仓库运行 `npm install && npm run capture:readme` 可复现截图（需 Web 实例已装 dsh-m；此开发脚本不随 npm 插件包分发）。

## License

[MIT](./LICENSE)
