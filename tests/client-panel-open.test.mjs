/**
 * 面板打开态会话级持久化直测（panel-open.js，2026-12-22 自升级弹窗消失修复）：
 * sessionStorage 镜像语义（恰 '1' 视为打开）+ 容错矩阵（storage 缺席/异常静默降级）
 * + 读写往返。DOM-free 纯逻辑，node:test 直测（仓库惯例同 two-step / toggle-view）。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PANEL_OPEN_KEY, readPanelOpen, writePanelOpen } from '../src/client/panel-open.js'

/** 内存 storage 桩（可注入故障）。 */
function memStorage({ getItemThrows = false, setItemThrows = false, removeItemThrows = false } = {}) {
  const map = new Map()
  return {
    map,
    getItem: (k) => {
      if (getItemThrows) throw new Error('quota exceeded')
      return map.has(k) ? map.get(k) : null
    },
    setItem: (k, v) => {
      if (setItemThrows) throw new Error('quota exceeded')
      map.set(k, String(v))
    },
    removeItem: (k) => {
      if (removeItemThrows) throw new Error('quota exceeded')
      map.delete(k)
    },
  }
}

describe('readPanelOpen：恰 \'1\' 视为打开', () => {
  it('storage 缺席（null/undefined）→ false（SSR/探针零操作）', () => {
    assert.equal(readPanelOpen(null), false)
    assert.equal(readPanelOpen(undefined), false)
  })

  it('getItem 缺席（非 Storage 形状）→ false', () => {
    assert.equal(readPanelOpen({}), false)
    assert.equal(readPanelOpen('string'), false)
  })

  it('键恰为 \'1\' → true', () => {
    const s = memStorage()
    s.map.set(PANEL_OPEN_KEY, '1')
    assert.equal(readPanelOpen(s), true)
  })

  it('\'0\'/null/空串/垃圾值 → false（非恰 \'1\' 一律关闭）', () => {
    for (const v of ['0', null, '', 'true', 1, ' 1']) {
      const s = memStorage()
      if (v !== null) s.map.set(PANEL_OPEN_KEY, v)
      assert.equal(readPanelOpen(s), false, `value=${JSON.stringify(v)}`)
    }
  })

  it('getItem 抛错（隐私模式）→ false 不抛', () => {
    assert.equal(readPanelOpen(memStorage({ getItemThrows: true })), false)
  })
})

describe('writePanelOpen：true 落 \'1\'、false 清键', () => {
  it('open=true → setItem \'1\'，roundtrip 读回 true', () => {
    const s = memStorage()
    writePanelOpen(s, true)
    assert.equal(s.map.get(PANEL_OPEN_KEY), '1')
    assert.equal(readPanelOpen(s), true)
  })

  it('open=false → removeItem（不留 \'0\' 尸位），roundtrip 读回 false', () => {
    const s = memStorage()
    writePanelOpen(s, true)
    writePanelOpen(s, false)
    assert.equal(s.map.has(PANEL_OPEN_KEY), false)
    assert.equal(readPanelOpen(s), false)
  })

  it('storage 缺席/非 Storage 形状 → 静默零操作', () => {
    assert.doesNotThrow(() => writePanelOpen(null, true))
    assert.doesNotThrow(() => writePanelOpen({}, false))
  })

  it('setItem/removeItem 抛错 → 静默不抛（开合主流程不受影响）', () => {
    assert.doesNotThrow(() => writePanelOpen(memStorage({ setItemThrows: true }), true))
    const s = memStorage({ removeItemThrows: true })
    s.map.set(PANEL_OPEN_KEY, '1')
    assert.doesNotThrow(() => writePanelOpen(s, false))
    // removeItem 抛错时旧值保留——尽力而为语义的如实边界
    assert.equal(s.map.get(PANEL_OPEN_KEY), '1')
  })
})

describe('重载恢复时序（宿主换装重载 client 的镜像语义）', () => {
  it('打开 → （模拟重载：新读同一 storage）→ 自动重开', () => {
    const s = memStorage()
    writePanelOpen(s, true)
    // 新一轮挂载 = 新的 readPanelOpen 调用（MarketEntry useState 初始化）
    assert.equal(readPanelOpen(s), true)
  })

  it('用户主动关闭 → 清标记 → 重载后不弹开', () => {
    const s = memStorage()
    writePanelOpen(s, true)
    writePanelOpen(s, false)
    assert.equal(readPanelOpen(s), false)
  })

  it('键名钉死：PANEL_OPEN_KEY = \'dshm-panel-open\'（dshm- 前缀族，与既有 localStorage 键命名共存不撞）', () => {
    assert.equal(PANEL_OPEN_KEY, 'dshm-panel-open')
  })
})
