/**
 * 测试显式界面语言（ADR-0041 / CODING-STANDARDS「客户端状态机约定」）：node 的 navigator.language 随 LC_ALL/LANG 漂移，
 * 断言文案的测试一律在文件顶部调用本函数钉死语言（断言中文用 "zh"，其余用 "en"）。
 */
import { attachHostLocale } from '../../src/client/locale-state.js'

export function useUiLocale(id) {
  return attachHostLocale({ getSnapshot: () => ({ active: id, locales: [], revision: 1 }), subscribe: () => () => {}, register: () => () => {} })
}
