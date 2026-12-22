/**
 * 面板打开态会话级持久化（DOM-free 纯逻辑，node:test 直测——tests/client-panel-open.test.mjs）。
 *
 * 背景（2026-12-22 主人报告「更新自己的时候弹出窗口自己消失」+ 0.13.2→0.13.3 scratch 宿主实测）：
 * 自升级 pnpm 事务 committed 后宿主换装重载 dsh-m client（0.10.2 真机事件与 0.10.3 dogfood
 * 两轮实证的同一机制），旧 React 树连同打开中的市场面板一起卸载；新 client 挂载后 MarketEntry
 * 的 open 是初始 false 的易失组件 state——面板保持关闭，升级结果（intentResolved 补报 toast、
 * 重启横幅）全部不可见，用户视角即「弹窗自己消失、没有任何结果展示」。
 *
 * 修复语义：open 状态镜像进 sessionStorage（key `dshm-panel-open`）。client 重载（宿主 HMR /
 * 页面刷新，同一 tab 会话）后读标记自动重开面板；用户主动关闭（×、Esc、backdrop、边界兜底）
 * 即清标记，之后的刷新/新会话不会弹开。选 sessionStorage 不选 localStorage：面板打开态是
 * per-tab 的视口状态（同 favorites 的 localStorage 收藏不同），跨 tab 共享会把一个 tab 的
 * 关闭动作泄漏成另一个 tab 的自动弹开。
 *
 * 容错口径与 operations.js storageOf 同款：storage 缺席（SSR/探针/jsdom 之外的环境）、
 * getter/setter 抛错（隐私模式、配额）一律静默降级——恢复语义尽力而为，绝不影响开合主流程。
 */

export const PANEL_OPEN_KEY = 'dshm-panel-open'

/** 读打开态标记：仅恰为 '1' 视为打开（'0'/null/垃圾值/读异常 → 关闭）。 */
export function readPanelOpen(storage) {
  if (!storage || typeof storage.getItem !== 'function') return false
  try {
    return storage.getItem(PANEL_OPEN_KEY) === '1'
  } catch {
    return false
  }
}

/** 写打开态标记：open=true 落 '1'；false 清键（removeItem，不留 '0' 尸位）。写异常静默。 */
export function writePanelOpen(storage, open) {
  if (!storage || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') return
  try {
    if (open) storage.setItem(PANEL_OPEN_KEY, '1')
    else storage.removeItem(PANEL_OPEN_KEY)
  } catch {
    /* 隐私模式/配额：放弃持久化，会话内状态仍由组件 state 承载 */
  }
}
