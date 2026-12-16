// 词典目录（GLOSSARY「词典」，ADR-0041）：每语一份文件；键集逐键相同由 tests/client-i18n.test.mjs 守卫。
import { ZH } from "./zh.js";
import { EN } from "./en.js";

const DICTS = Object.freeze({ zh: ZH, en: EN });
const DICT_IDS = Object.freeze(Object.keys(DICTS));

export { DICTS, DICT_IDS, ZH, EN };
