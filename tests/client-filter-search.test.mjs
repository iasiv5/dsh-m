// issue #56 搜索态筛选「排序两组放回 + 说明行」源锚（client-entry-css.test.mjs 同款惯例：
// readFileSync + needle 全文出现次数语义，红灯语义是「接线/文本变了」而非「行为变了」）。
// 三块物理事实：0.9.25 的 searching 门控退役；搜索态说明行挂现成 .dshm-hint（先例
// community.fallback）；filter.searchhint 双字典落键（client-i18n.test.mjs 直接量审计 +
// ZH/EN 键集配对守卫自动收编，此处再钉出现次数=2 防单语漂移）。
// 行为语义不在此钉：相关性第一关键字由 tests/market.test.mjs「相关性优先于用户排序」锚承重，
// 默认同分 tie-break=downloads 降序缺省序由同文件 0.9.68 score-once 组承重——本改动均不触碰。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DICTS, DICT_IDS } from "../src/client/dicts/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const marketTabSrc = readFileSync(join(root, "src/client/market-tab.jsx"), "utf8");
const count = (src, needle) => src.split(needle).length - 1;

test("issue #56：0.9.25 搜索态排序隐藏门控退役（...(searching 展开包装出现次数 0）", () => {
  assert.equal(
    count(marketTabSrc, "...(searching"),
    0,
    "searching 展开包装退役——排序字段/排列方向两组在搜索态照常渲染（updateQuery({sort}) 与 resetPageOnFilterChange 接线原样）；needle 取单行形态（CRLF 检出下跨行锚恒不匹配=假绿）",
  );
});

test("issue #56：搜索态说明行——挂现成 .dshm-hint，仅 searching 态渲染（单行形态锚）", () => {
  assert.equal(
    count(
      marketTabSrc,
      'searching ? h("div", { className: "dshm-hint", key: "searchhint" }, lookup("filter.searchhint")) : null,',
    ),
    1,
    "说明行在浮层顶部、仅搜索态出现（直接量 lookup 键同时进 client-i18n 审计面）",
  );
});

test("issue #56：filter.searchhint 各语词典落键", () => {
  for (const id of DICT_IDS) {
    assert.equal(typeof DICTS[id]["filter.searchhint"], "string", `${id} 缺 filter.searchhint`);
  }
});

test("bug #3（点外部即收）：DOM 背板退役 + 文档级守卫接线（判定模块单测在 client-filter-outside-close.test.mjs）", () => {
  assert.equal(
    count(marketTabSrc, 'className: "dsvm-filterback"'),
    0,
    "背板元素退役——dsh-skins frost 给 .dsvm-chipswrap 加 backdrop-filter 后其成为 fixed 后代包含块，背板塌缩失效（headless 探针矩阵定谳）",
  );
  assert.equal(
    count(readFileSync(join(root, "src/client/styles.js"), "utf8"), ".dsvm-filterback{position:fixed"),
    0,
    "背板 CSS 规则同步退役（needle 取规则首段形态，注释性历史提述不误伤）",
  );
  assert.equal(
    count(marketTabSrc, "createOutsideCloseGuard"),
    2,
    "守卫接线在（import + 调用恰好各 1；判定逻辑本体由 client-filter-outside-close.test.mjs 承重）",
  );
  assert.equal(
    count(marketTabSrc, "filterWrapRef"),
    3,
    "wrap ref 全链在（声明 + effect 闭包 + JSX ref 挂点）",
  );
});
