# dsh-m — Plugin Marketplace for DeepSeek Harness

[![Registry Check](https://img.shields.io/github/actions/workflow/status/iasiv5/dsh-m/registry.yml?branch=main&label=Registry%20Check)](https://github.com/iasiv5/dsh-m/actions/workflows/registry.yml)
[![npm](https://img.shields.io/npm/v/dsh-m?label=npm)](https://www.npmjs.com/package/dsh-m)
[![License](https://img.shields.io/github/license/iasiv5/dsh-m?label=License)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.1_%7C_0.3.0--rc.2_%7C_0.3.0--rc.3_verified-2563eb)](#compatibility--faq)

English · [中文](./README.md)

dsh-m brings **plugin discovery, installation, management, and updates** into one DeepSeek Harness (DSH) panel. Search the community directory and hand-curated picks together. The sidebar panel, seven Agent tools, and the `dshm` CLI share marketplace data. No additional marketplace server or account is needed; the local DSH host performs plugin operations.

![Plugin Marketplace: curated zone, categories, and plugin cards](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/marketplace.webp)

## Quick start

In DSH's official **Plugin Manager → Add plugin**, enter `dsh-m`, select an installation source reachable from your network, and install. **Restart DSH Web and refresh the page; on Desktop, quit and reopen the app.** Open “Plugin Marketplace” at the bottom of the sidebar.

![Installing dsh-m with DSH's official plugin manager](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/official-plugin-install.webp)

On a headless Web host, you can also run `dsh plugin --profile web add dsh-m` (**do not use this on Desktop** — the command hardcodes the `web` profile and anything installed there is never loaded; Desktop installs go through the official plugin page above). Requires Node.js ≥ 22.19.0; see the [compatibility table](#compatibility--faq). `npm install -g dsh-m` installs **only the standalone `dshm` CLI**, not the marketplace plugin in a DSH profile.

> In-place update support in the official plugin manager depends on the host version. If it explicitly says updates are unsupported, follow its guidance to uninstall the old version and install the new one. Uninstall does not silently erase plugin data.

## Browse, search, install

- **Community + Curated**: the community directory is on by default, with 6,000+ listings (grows with the upstream catalog; the panel shows the live count). Curated picks are organized into eight buckets: Essentials / Investing & Trading / Cui Picks / Baoyu Picks / Guizang Picks / iasi Self-dev / Tencent Lighthouse / Watchlist. Curated wins for same-name entries: cross-catalog search shows only the curated version, while Community browsing keeps such entries marked with a "Curated" badge.
- **Zoned browsing, global search**: each zone remembers its own category, sort (the Community zone sorts by downloads / stars / date added), and pagination. A Chinese or English query searches both catalogs and shows their separate hit counts. Favorites live in browser localStorage — they are not part of the profile or the server.
- **Inspect before installing**: cards show origin, installation status, and version; icons prefer the declared catalog/package icon and fall back to the GitHub avatar or a first-letter tile. Details show the description, compatibility information, and installation entry point. Badges like "Author's own" and "Version-independent" are audience/adaptation hints, not security or quality endorsements. npm installs pin an **exact version with integrity verification**; GitHub installs pin a **commit SHA**. Peer-incompatible installs require explicit risk acknowledgment.

| Community categories | Curated buckets |
|---|---|
| ![Community directory and open category filters](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/community-catalog.webp) | ![The seven curated marketplace buckets](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/curated-registry.webp) |

![Cross-catalog search for skins: curated matches first, community matches grouped below](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/search-results.webp)

![Plugin details: category, version, origin, install command, and install action](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/plugin-detail.webp)

> **Community listing is not a security review.** With 6,000+ entries from varied sources, inspect the author, code, and requested capabilities before installing. Missing capability data means “not scanned,” **not** “no risks found.”

## Installed plugins & settings

**Installed** reflects the current host profile's actual packages: marketplace/non-marketplace origin, runtime phase, available updates, toggles, upgrades, "Update all", and confirmed uninstall — batch updates run serially, stop at the first real failure, and always upgrade dsh-m itself last. Operation progress and results are tracked together. A toggle may apply live or require a restart; follow the returned result. Uninstall removes the package reference without silently deleting user data and reports possible leftover paths separately.

![Installed plugins: version, origin, runtime state, toggles; local profile path redacted](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/installed.webp)

**Settings** shows the community catalog's version, fetch route, and cache state, and lets you disable or pin its version. You can download the default curated registry, provide a custom address, and **validate before replacing the Curated zone as a whole** (the Community zone is unaffected). Failed validation preserves the active configuration; successful apply and restore-default are live, without a restart.

![Settings: community-catalog status and curated-registry configuration](https://raw.githubusercontent.com/iasiv5/dsh-m/main/docs/images/settings.webp)

A custom registry may come from HTTPS, a local absolute path, or `file://` (HTTP is for loopback debugging only); limits are 2 MiB and 1,000 entries. A custom source is an independent snapshot and **does not sync automatically** with the default curated registry. If it fails, its own last good cache remains in use; dsh-m never silently switches back to the default. See the [registry copy guide](https://github.com/iasiv5/dsh-m/blob/main/docs/registry-copy-guide.md) and [design document](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md) for the full rules.

## Customizing the footer entry geometry

Since 0.12.11 the sidebar footer's market entry exposes seven CSS variables (defaults equal the shipped values — unset means zero drift). Override them from the host's custom CSS (e.g. dsh-skins' custom-style entry); no need to touch plugin files:

| Variable | Default | Notes |
|---|---|---|
| `--dshm-entry-height` | `42px` | Expanded height; must be ≥ line-height + 2px (text clipping) and ≥ 20px (click-target floor) |
| `--dshm-entry-margin-y` | `4px` | Vertical margins (default footprint 50px, matching sibling slot entries) |
| `--dshm-entry-radius` | host `--dsw-radius-md` (12px) | Corner radius |
| `--dshm-entry-font-size` | `14px` | Font size |
| `--dshm-entry-line-height` | `22px` | Line height |
| `--dshm-entry-icon` | `16px` | Icon size |
| `--dshm-entry-rail` | `36px` | Collapsed (rail) circle size |

Example — compact tier (36px footprint, no clipping):

```css
:root { --dshm-entry-height: 32px; --dshm-entry-margin-y: 2px; }
```

The entry itself rides the host row scale (content starts at 20px, aligned with official panel/settings rows; dsh-skins ≥ 1.5.30 matches).

## Agent tools & CLI

| Agent tools | Purpose |
|---|---|
| `dshm_search` | Search community and curated catalogs; render cards in the conversation |
| `dshm_list` | List installed plugins in the current profile, with market membership and update status |
| `dshm_install` · `dshm_upgrade` · `dshm_uninstall` | Install, upgrade, and uninstall after confirmation; surface compatibility risks first |
| `dshm_toggle` · `dshm_restart` | Toggle runtime state; restart Web with the user's consent |

```sh
dshm search --query theme --source all
dshm list
dshm outdated
dshm registry
dshm doctor                # read-only health check; --profile desktop targets the desktop profile
dshm install --id dsh-web-search
dshm upgrade --pkg dsh-web-search --yes
dshm uninstall --pkg dsh-web-search --yes
dshm toggle --pkg dsh-web-search --off --yes
dshm restart --yes
```

The GUI and Agent tools manage the **current host profile** (Web or Desktop). The standalone CLI, by contrast, targets the web profile; the only exception is the read-only `dshm doctor --profile desktop` health check — other commands reject `--profile desktop`, and Desktop plugin management goes through the official plugin page. `--force` may be used with install/upgrade after the user accepts a peer-compatibility risk. If the catalog is unavailable, `registry`, `search`, and `outdated` fail explicitly while `list` still lists installed packages. See the [design document](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md) for full parameters and runtime policy.

### Session switch (dshm_* tools and prompt injection)

On the official **plugin page** (sidebar "Plugins" → dsh-m), the **AI session integration** card has one switch: **Agent tools (dshm_*) and system prompt injection**, on by default. It controls two things together:

- whether the **7 `dshm_*` Agent tools** (search, list installed with update status, install, toggle, uninstall, upgrade, restart Web) are available in conversation;
- the **usage-guidance section in the system prompt**, which routes plugin requests to the dshm tools before web search or the shell.

When off, **new conversations** no longer get these tools or the guidance; the market page and the `dshm` CLI are unaffected. In a conversation that is already open, the AI also stops being able to call these tools from the next reply; content that has already happened (including the prompt injected earlier) is not scrubbed, so start a new conversation if you want it fully clean.

Notes: while the tools are off, asking the AI to install or upgrade plugins in conversation is unavailable — use the market page buttons, or turn the switch back on; on hosts with an unrecognized settings shape, changes apply after the plugin reloads. Underneath, `sessionTools` and `sessionPrompt` remain two independent config fields and the switch writes both; if you hand-edit the config to turn off only `sessionPrompt`, the tools stay available but the switch shows as off.

## Compatibility & FAQ

| DSH Web generation | Settings path | Verification |
|---|---|---|
| `0.1.2-rc.1` | cordis config-file fallback | Contract checked |
| `0.1.5-rc.1 / rc.2` | `register()` scope | Checked; rc.1 also page-tested |
| `0.1.7-rc.1 / rc.2` | `.volatile()` + `settings.update` | Checked |
| `0.2.0-rc.1 / rc.2` | Same as 0.1.7 | rc.2 and restart path live-tested |
| `0.2.1-rc.2` | Same as 0.2.0 | Install/upgrade and D3 self-upgrade dogfooded (0.10.x line) |
| `0.2.1-rc.3` | Same as 0.2.0 | Last fully verified on dsh-m 0.10.11 (link-installed: 1719/1719 tests green + seven-item compatibility checklist); newer versions not re-verified |
| `0.2.1-rc.4` | Same as 0.2.0 | Dogfood host of the 0.11.x line (dsh-m 0.11.0 resident on the local web profile); 0.11.1 shipped with 1841/1841 tests green + release gates all green; official contract verified against both rc.3/rc.4 (ADR-0027) |
| `0.2.1-rc.5` | Same as 0.2.0 | Contract-surface equivalent re-release (host web-app patch zero-diff against rc.4); rc.4 verification carries over by equivalence; the 0.11.x dogfood web profile now runs rc.5 with the host upgrade |
| `0.2.2-rc.1` | Same as 0.2.0 | First release of a new minor line (host web-app patch carries UI bundle row changes — not an equivalent re-release); the 0.12.x dogfood web profile now runs rc.1 with the host upgrade (2026-11-04 live acceptance: marketplace panel, settings path, and full client-bundle delivery all healthy) |
| `0.2.2-rc.2 / rc.3` | Same as 0.2.0 | The 0.12.x dogfood host now runs rc.3 after upgrading with the host (dsh-m 0.12.17 resident; live-verified in the 2026-11-14 release round with all gates green) |
| `0.2.2-rc.5` | `configForms.whileServed` / `slots.inject` (checked against rc.5 source) | The 0.12.x dogfood host (local web profile) now runs rc.5 with the host upgrade; 2026-11-19 headless-browser check: dsh-m 0.12.22 client loads on the rc.5 host page and the settings-page seat registration path runs |
| `0.3.0-rc.1` | First release of the host 0.3.0 line (runtime moves to Node 24; the redundant-sandbox escalation false positive is fixed upstream) | The 0.12.x dogfood host (local web profile) now runs rc.1 with the host upgrade (dsh-m 0.12.30 resident; 2026-12-14 upgrade-round checks: marketplace panel, settings path, and journal/HTTP probes healthy) |
| `0.3.0-rc.2` | Same path as rc.1 | The 0.13.0 dogfood host runs rc.2 with the host upgrade (the CHANGELOG 0.13.0 verification entry is bound to `6c9520e`: eight-locale browser sniffing and the settings-menu path on an isolated web host per the 049 runbook; doctor's full-scope farm scan and PROTECTED_MODULES alignment to the official rc.2 landed in the same round) |
| `0.3.0-rc.3` | Same path as rc.1 | The 0.13.0 dogfood host runs rc.3 with the host upgrade (2026-12-16 upgrade round: `dshm doctor` 394 links / 0 dangling / 0 errors, `dshm_upgrade` succeeded for two plugins (sba 0.5.5, sidebar-pins 0.2.2), dsh search healthy; the registry validate's new verified-completeness check hit the missing 0.2.1-rc.1 live; full gate 2659/2659) |

> Each generation's verification reflects the dsh-m of its era: the 0.10.x line is fully verified only against DSH 0.2.1-rc.2 / rc.3, the 0.11.x line against 0.2.1-rc.4 (rc.5 is a contract-surface equivalent re-release; conclusions carry over by equivalence), and the 0.12.x line against 0.2.2-rc.1 (since 2026-11-04) plus rc.2/rc.3 (with the host upgrade, live-verified 2026-11-14) , rc.5 (headless-browser check 2026-11-19), and `0.3.0-rc.1` (with the host upgrade, live-verified 2026-12-14), plus `0.3.0-rc.2` / `0.3.0-rc.3` (0.13.0 line with the host upgrade, live-verified 2026-12-14 / 2026-12-16). Older generations have not been re-tested with the current version and are not a claim that current dsh-m runs on them.

> **DSH 0.2.3 alpha line**: `0.2.3-alpha.2` and `0.2.3-alpha.3` were verified in the maintainer's isolated environment (trust layer and panel mounting). That line removed `connection.requestRejection`; since dsh-m 0.12.28 the framework admission peer takes its place (see [ADR-0005](docs/adr/0005-dual-profile-support.md), 0.12.28 addendum). The compatibility table still relies mainly on rc generations; `dsh.engines.dsh` is declared floor-only (`>=0.2.0-rc.1`, no ceiling). Alpha versions not listed here are not guaranteed to work; if something breaks, include the full host version in the issue.

**Is Desktop identical to Web?** No. Desktop browsing, new-package installation, and toggles act on the desktop profile. Upgrades and uninstalls require capabilities from the official host `pluginManager`; if absent, dsh-m returns a structured refusal and guidance. Desktop uses the official app lifecycle rather than Web's one-click restart; quit and reopen as instructed. Favorites, operations, and installed states are separate between profiles.

**When do installs or updates take effect?** On Web, follow the activation result: a client-only update needs a refresh; operations marked restart-required need consent before the host restarts, followed by background reconnection. Restarts hand control back to the service manager, which restarts per its Restart policy; systemd deployments should configure `Restart=on-failure` or `Restart=always`, and other deployments use their own restart method.

**Why don't GitHub updates follow `main`?** Intermediate commits may be unstable. dsh-m tracks releases/tags and pins their commit SHAs. Because anonymous GitHub API quota is limited, an incomplete passive check is labeled as such rather than “all up to date.”

**What if my custom registry goes down?** Its last successful cache is used first. Without any cache, the registry is reported unavailable while installed plugins remain manageable. Fix the address or restore the default in Settings.

**A plugin panel reports 「请求未通过宿主信任检查（不可信 Host/Origin 或跨站）」 (host trust check failed)?** The DSH host's browser-trust fence rejected that plugin's API requests (since 0.9.0, dsh-m delegates entry trust checks to the host's official implementation). The fence has three legs: ① the `Host` header must be a loopback name, the IP literal bound via `dsh web --host`, or an authority declared with `--trusted-host` (by default only the first two are trusted); ② `Sec-Fetch-Site: cross-site` is refused; ③ an attached `Origin` must name the same authority as `Host`. For remote access via a domain/IP, declare the authority your browser's address bar actually uses and restart:

```bash
dsh web --trusted-host <your-domain-or-ip>   # repeatable; a port-less entry matches any port
```

`--public-url` only advertises an address and grants no trust — pair it with `--trusted-host`. If a reverse proxy rewrites `Host`, `Origin` must be rewritten to match (nginx: `proxy_set_header Host 127.0.0.1:3080; proxy_set_header Origin http://127.0.0.1:3080;`), or the proxy passes the real `Host` through and that authority is declared with `--trusted-host`. If chat and the rest of the app work while only a plugin panel 403s, tell the two sources of 403 apart: (1) the error text reads 宿主信任检查服务不可用 (“host trust-check service unavailable”, since 0.12.27) → the host lacks the trust-check service; this is dsh-m's delegated fail-closed, so attach the host version; (2) the response body is plain text (not JSON) from the host framework, common on the DSH 0.2.3 alpha line: `forbidden` (403) means the Host/Origin/cross-site trust check failed — the access address is not in `--trusted-host`, or a reverse proxy rewrote Host/Origin; follow the pairing and proxy rules above. `unauthorized` (401) means authentication failed (not logged in, or invalid credentials); sign in again with the host's login method, then retry. `authentication unavailable` (503) means the host's authentication provider failed; check the host service log. Attach the host version and the access address.

Full history: [CHANGELOG](https://github.com/iasiv5/dsh-m/blob/main/CHANGELOG.md). Architecture and development details: [DESIGN](https://github.com/iasiv5/dsh-m/blob/main/docs/DESIGN.md), [ADRs](https://github.com/iasiv5/dsh-m/tree/main/docs/adr). Coding and test discipline (required reading for reviews): [CODING-STANDARDS](https://github.com/iasiv5/dsh-m/blob/main/docs/CODING-STANDARDS.md). Contribution and listing policy: [CONTRIBUTING](./CONTRIBUTING.md). Listing maintenance (demotion and delisting ledger): [registry-maintenance](./docs/registry-maintenance.md). Screenshots were taken from a Web instance; panel version, catalog counts, and installation states vary over time and by profile. To reproduce from the source checkout, run `npm install && npm run capture:readme` with dsh-m installed on the Web host. The development-only capture script is not distributed in the npm plugin package.

## License

[MIT](./LICENSE)
