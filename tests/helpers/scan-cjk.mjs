/**
 * 汉字/全角标点字面量扫描器（ADR-0041 守卫的判定核）：TypeScript AST（typescript6 桥，同 scripts/check-client-imports.mjs）
 * 遍历字符串字面量、模板串各段文本与 JSX 文本；注释、正则字面量天然不入扫描面；
 * 开发者控制台诊断面（console.log/warn/error/info/debug 实参）按 AST 规则豁免。
 */
import ts from 'typescript6'

const HAN = /\p{Script=Han}/u
const FULLWIDTH_PUNCT = /[\u3000-\u303f\uff00-\uffef]/u
const CONSOLE_METHODS = new Set(['log', 'warn', 'error', 'info', 'debug'])

function inConsoleCall(node) {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)
      && ts.isIdentifier(cur.expression.expression) && cur.expression.expression.text === 'console'
      && CONSOLE_METHODS.has(cur.expression.name.text)) {
      return true
    }
  }
  return false
}

/** @returns {Array<{kind: 'han'|'punct', line: number, text: string}>} */
export function scanHardcodedCjk(sourceText, fileName) {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, fileName.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.JS)
  const hits = []
  const textOf = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text
    if (ts.isJsxText(node)) return node.text
    return null
  }
  const visit = (node) => {
    const text = textOf(node)
    if (text !== null && !inConsoleCall(node)) {
      const kind = HAN.test(text) ? 'han' : FULLWIDTH_PUNCT.test(text) ? 'punct' : null
      if (kind) hits.push({ kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.trim().slice(0, 60) })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return hits
}
