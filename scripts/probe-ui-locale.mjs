#!/usr/bin/env node
// probe-ui-locale.mjs —— 隔离宿主上的界面语言探针（ADR-0041；只读，不改任何文件）。
// 契约同 know-how 049 的 dshm-panel-probe.cjs（rerun-host-matrix.sh 经 PANEL_PROBE 调用）：
//   用法：node scripts/probe-ui-locale.mjs <宿主 URL（含 ?token=）> <前截图> <后截图>
//   必填：CHROME_EXE；可选：PLAYWRIGHT_CORE（缺省本仓 node_modules/playwright-core）、
//   PROBE_TAGS（逗号分隔语种子集，缺省八语）、PROBE_CHECK_BROWSER_INIT=1（全新 profile 无偏好时先测一次 ja-JP 浏览器嗅探）
// 输出 JSON（stdout）。矩阵契约字段：steps.panelOpenedFirst / steps.panelOpened / steps.panelText / consoleErrors /
//   pageErrors / steps.fatal（探针异常**或语言断言失败**——矩阵只认这几项，语言断言失败经 fatal 透出为硬断言失败）。
//   扩展字段：steps.browserInit（可选）、steps.locale[]（每语 id/ok/lang/missing/leaked/bareKeys/screenshot）、steps.liveSwitch。
// 退出码：0 全过；1 参数错误；2 语言断言失败；3 探针异常。
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const { DICTS } = await import(new URL('../src/client/dicts/index.js', import.meta.url))
const require = createRequire(import.meta.url)
const coreEntry = process.env.PLAYWRIGHT_CORE || join(repo, 'node_modules', 'playwright-core')
const EXE = process.env.CHROME_EXE
const [URL_APP, SHOT_PRE, SHOT_POST] = process.argv.slice(2)
if (!EXE || !URL_APP || !SHOT_PRE || !SHOT_POST) {
  console.error('用法：CHROME_EXE=<chrome> node scripts/probe-ui-locale.mjs <URL> <前截图> <后截图>')
  process.exit(1)
}
const SHOT_DIR = dirname(SHOT_POST)
/** 宿主 @deepseek-ai/dsh-client-locale 注册的八语原生标签（与设置页语言下拉项一一对应）。 */
const NATIVE_LABEL = {
  en: 'English', zh: '中文', ja: '日本語', es: 'Español',
  fr: 'Français', de: 'Deutsch', ru: 'Русский', pt: 'Português',
}
const IDS = process.env.PROBE_TAGS ? process.env.PROBE_TAGS.split(',') : Object.keys(NATIVE_LABEL)
const TABS = ['tab.market', 'tab.installed', 'tab.settings']
const BARE_KEYS = Object.keys(DICTS.en).filter((k) => k.length >= 6)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const { chromium } = require(coreEntry)

/** 沿用 049 dshm-panel-probe.cjs：循环关遮罩直到 .dshm-entry 中心命中自身，首点未开再兜底点一次。 */
async function openMarket(page) {
  for (let i = 0; i < 5; i++) {
    const cont = page.getByRole('button', { name: /^(Continue|继续|続行|Continuar|Continuer|Weiter|Продолжить|Continua)$/ })
    if ((await cont.count()) > 0) await cont.first().click({ timeout: 5000 }).catch(() => {})
    else await page.keyboard.press('Escape')
    await sleep(1200)
    const state = await page.evaluate(() => {
      const el = document.querySelector('.dshm-entry')
      if (!el) return 'no-entry'
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return hit === el || el.contains(hit) ? 'clear' : 'blocked'
    })
    if (state === 'clear') break
  }
  try {
    await page.locator('.dshm-entry').first().click({ timeout: 8000 })
  } catch {
    await page.evaluate(() => document.querySelector('.dshm-entry')?.click())
  }
  const first = await page.waitForSelector('.dshm-panel', { timeout: 6000 }).then(() => true).catch(() => false)
  if (!first) {
    await page.locator('.dshm-entry').first().click({ timeout: 8000 }).catch(() => {})
  }
  const opened = first || await page.waitForSelector('.dshm-panel', { timeout: 15000 }).then(() => true).catch(() => false)
  return { first, opened }
}

async function switchHostLocale(page, id) {
  const dlgSel = '[data-shortcut-modal="settings"]'
  // 打开官方设置弹窗：优先快捷键 Control+,；未命中再走 AccountMenu（settings.launcher）或裸 settings.trigger 兜底
  await page.keyboard.press('Control+,')
  const openedByKey = await page.waitForSelector(dlgSel, { timeout: 2500 }).then(() => true).catch(() => false)
  if (!openedByKey) {
    const clickedAccount = await page.evaluate(() => {
      const b = document.querySelector('button[aria-haspopup="menu"][data-signed-out]') || document.querySelector('button[aria-haspopup="dialog"]')
      if (!b) return null
      const kind = b.getAttribute('aria-haspopup')
      b.click()
      return kind
    })
    if (clickedAccount === 'menu') {
      await page.locator('[role="menu"] [role="menuitem"]').first().click({ timeout: 8000, force: true })
    }
    await page.waitForSelector(dlgSel, { timeout: 10000 })
  }
  await page.locator(`${dlgSel} button[aria-haspopup="menu"]`).first().click({ timeout: 8000, force: true })
  await page.locator('[role="menu"] [role="menuitem"]').filter({ hasText: NATIVE_LABEL[id] }).first().click({ timeout: 8000, force: true }).catch(async () => {
    await page.getByText(NATIVE_LABEL[id], { exact: true }).last().click({ timeout: 8000, force: true })
  })
  // 只关设置弹窗（保持背后的 .dshm-panel 打开，验证面板实时重渲染）
  await page.locator(`${dlgSel} [class*="close"]`).first().click({ timeout: 8000, force: true })
  await page.waitForSelector(dlgSel, { state: 'detached', timeout: 8000 }).catch(() => {})
  const wantLang = id === 'zh' ? 'zh-CN' : id
  await page.waitForFunction(
    ({ tab, lang }) => document.documentElement.lang === lang && ((document.querySelector('.dshm-panel') || {}).innerText || '').includes(tab),
    { tab: DICTS[id]['tab.installed'], lang: wantLang },
    { timeout: 15000 },
  )
  await sleep(400)
}

async function checkLocale(page, id) {
  const rec = { id, ok: false, lang: null, missing: [], leaked: [], bareKeys: [], screenshot: null }
  rec.lang = await page.evaluate(() => document.documentElement.lang)
  const wantLang = id === 'zh' ? 'zh-CN' : id
  if (rec.lang !== wantLang) rec.missing.push(`html.lang=${rec.lang}!=${wantLang}`)
  const entryTitle = await page.locator('.dshm-entry').first().getAttribute('title')
  if (entryTitle !== DICTS[id]['market.title']) rec.missing.push(`entry title=${entryTitle}`)
  const panelText = await page.evaluate(() => (document.querySelector('.dshm-panel') || {}).innerText || '')
  const bodyText = await page.evaluate(() => document.body.innerText)
  if (!panelText.includes(DICTS[id]['title.full']) && !panelText.includes(DICTS[id]['title.panel'])) rec.missing.push('title')
  for (const k of TABS) if (!panelText.includes(DICTS[id][k])) rec.missing.push(k)
  if (id !== 'zh') for (const k of TABS) if (panelText.includes(DICTS.zh[k])) rec.leaked.push(k)
  rec.bareKeys = BARE_KEYS.filter((k) => bodyText.includes(k))
  rec.screenshot = join(SHOT_DIR, `locale-${id}.png`)
  await page.screenshot({ path: rec.screenshot, fullPage: false })
  rec.ok = rec.missing.length === 0 && rec.leaked.length === 0 && rec.bareKeys.length === 0
  return { rec, panelText }
}

const out = { consoleErrors: [], pageErrors: [], steps: { fatal: null, panelOpenedFirst: false, panelOpened: false, panelText: '', browserInit: null, locale: [], liveSwitch: null } }
let failed = false
let browser
try {
  browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  // 阶段 A：全新 profile 无偏好时，验证浏览器语言嗅探初始落日语（不落中文）
  if (process.env.PROBE_CHECK_BROWSER_INIT === '1') {
    const ctxInit = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ja-JP' })
    const pInit = await ctxInit.newPage()
    pInit.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(`[init-ja] ${String(m.text()).slice(0, 4000)}`) })
    pInit.on('pageerror', (e) => out.pageErrors.push(`[init-ja] ${String((e && e.message) || e).slice(0, 300)}`))
    await pInit.goto(URL_APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await pInit.waitForFunction(() => !!document.querySelector('.dshm-entry'), { timeout: 60000 })
    await sleep(1500)
    const { opened } = await openMarket(pInit)
    const { rec } = await checkLocale(pInit, 'ja')
    rec.opened = opened
    out.steps.browserInit = rec
    if (!opened || !rec.ok) failed = true
    await ctxInit.close()
  }
  // 阶段 B：单 context 保持面板打开，经设置菜单依次切换八语，同时验证八语矩阵与实时切换
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') out.consoleErrors.push(`[live] ${String(m.text()).slice(0, 4000)}`) })
  page.on('pageerror', (e) => out.pageErrors.push(`[live] ${String((e && e.message) || e).slice(0, 300)}`))
  await page.goto(URL_APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('.dshm-entry'), { timeout: 60000 })
  await sleep(1500)
  await page.screenshot({ path: SHOT_PRE, fullPage: false })
  const { first, opened } = await openMarket(page)
  out.steps.panelOpenedFirst = first
  out.steps.panelOpened = opened
  if (!opened) throw new Error('面板未打开')
  for (const id of IDS) {
    await switchHostLocale(page, id)
    const { rec, panelText } = await checkLocale(page, id)
    out.steps.locale.push(rec)
    if (id === 'en') out.steps.panelText = panelText.slice(0, 600)
    if (id === 'ru') {
      out.steps.liveSwitch = { ok: rec.ok, reason: rec.ok ? null : rec.missing.join(',') }
      await page.screenshot({ path: SHOT_POST, fullPage: false })
    }
    if (!rec.ok) failed = true
  }
  await context.close()
} catch (e) {
  out.steps.fatal = String((e && e.message) || e).slice(0, 300)
}
if (browser) await browser.close()
if (!out.steps.fatal && failed) {
  const bad = out.steps.locale.filter((r) => !r.ok).map((r) => `${r.id}:${[...r.missing, ...r.leaked.map((k) => `leak:${k}`), ...r.bareKeys.map((k) => `bare:${k}`)].join(',')}`)
  const initBad = out.steps.browserInit && !out.steps.browserInit.ok ? `browserInit:${out.steps.browserInit.missing.join(',')}` : ''
  out.steps.fatal = `locale-assertions: ${[initBad, ...bad].filter(Boolean).join(' | ')}`
}
console.log(JSON.stringify(out))
process.exit(out.steps.fatal ? 2 : 0)
