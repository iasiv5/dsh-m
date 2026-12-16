/**
 * 语言解析与回退链（ADR-0041，GLOSSARY「语言解析」「回退链」「内容语言」）。
 * T1：resolveLocale 矩阵 + 句柄挂载/订阅/修订号 + 无宿主嗅探；T2c 追加 lookup/内容语言；T6 追加八语全键可解析。
 * 显式设定语言（CODING-STANDARDS「客户端状态机约定」）：不依赖 node 的 navigator.language。
 */
import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  LOCALES, resolveLocale, attachHostLocale, detachHostLocale, currentLocale,
  localeRevision, subscribeLocale, dateLocaleTag, setBrowserTagForTests,
} from '../src/client/locale-state.js'
import { lookup, translateWith, contentLang, communityLabels } from '../src/client/i18n.js'
import { DICTS } from '../src/client/dicts/index.js'

/** 假宿主语言服务：active 可变，publish 唤起订阅者（镜像宿主 publish→listeners 语义）。 */
const fakeHost = (initial) => {
  let active = initial
  const subs = new Set()
  const service = {
    getSnapshot: () => ({ active, locales: [], revision: 1 }),
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
    register: () => () => {},
  }
  return { service, set: (id) => { active = id }, publish: () => { for (const fn of [...subs]) fn() } }
}

afterEach(() => { detachHostLocale(); setBrowserTagForTests(null) })

describe('resolveLocale：主子标签映射，未命中取英文', () => {
  it('推断不出取英文', () => {
    for (const tag of ['', null, undefined, 'it-IT', 'xx', '   ']) assert.equal(resolveLocale(tag), 'en', `tag=${String(tag)}`)
  })
  it('八语主子标签各自命中（变体归并：zh-TW→zh、pt-BR→pt、en-GB→en、zh_CN→zh）', () => {
    const cases = { zh: 'zh', 'zh-CN': 'zh', 'zh-TW': 'zh', zh_CN: 'zh', en: 'en', 'en-GB': 'en', 'ja-JP': 'ja', 'es-ES': 'es', 'fr-FR': 'fr', 'de-DE': 'de', 'ru-RU': 'ru', 'pt-BR': 'pt' }
    for (const [tag, want] of Object.entries(cases)) assert.equal(resolveLocale(tag), want, `tag=${tag}`)
  })
  it('LOCALES 恰为八语', () => {
    assert.deepEqual([...LOCALES], ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])
  })
})

describe('宿主语言优先与订阅', () => {
  it('宿主语言优先', () => {
    setBrowserTagForTests('de-DE')
    const off = attachHostLocale(fakeHost('ru').service)
    assert.equal(currentLocale(), 'ru')
    off()
    assert.equal(currentLocale(), 'de')
  })
  it('宿主活动语种不在八语内 → 英文（与宿主回退链一致）', () => {
    setBrowserTagForTests('de-DE')
    attachHostLocale(fakeHost('it').service)
    assert.equal(currentLocale(), 'en')
  })
  it('宿主切语言：订阅者被唤起、修订号变化、currentLocale 跟随', () => {
    const h = fakeHost('en')
    attachHostLocale(h.service)
    const seen = []
    const off = subscribeLocale(() => seen.push(localeRevision()))
    const before = localeRevision()
    h.set('fr')
    h.publish()
    assert.equal(seen.length, 1)
    assert.notEqual(localeRevision(), before)
    assert.equal(currentLocale(), 'fr')
    off()
    h.publish()
    assert.equal(seen.length, 1)
  })
  it('挂载与解除都改变修订号', () => {
    const before = localeRevision()
    attachHostLocale(fakeHost('en').service)
    const attached = localeRevision()
    assert.notEqual(attached, before)
    detachHostLocale()
    assert.notEqual(localeRevision(), attached)
  })
})

describe('无宿主：按浏览器语言嗅探', () => {
  it('浏览器语言主子标签映射到词典语种，未命中取英文', () => {
    for (const [tag, want] of [['ja-JP', 'ja'], ['de-DE', 'de'], ['zh-TW', 'zh'], ['it-IT', 'en'], ['', 'en']]) {
      setBrowserTagForTests(tag)
      assert.equal(currentLocale(), want, `tag=${tag}`)
    }
  })
})

describe('dateLocaleTag：与宿主 syncDocumentLanguage 同映射', () => {
  it('zh → zh-CN；其余原样', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(dateLocaleTag(), 'zh-CN')
    attachHostLocale(fakeHost('ru').service)
    assert.equal(dateLocaleTag(), 'ru')
  })
})

describe('lookup：回退链与宿主优先（issue #103）', () => {
  it('回退链', () => {
    const dicts = { ru: { a: 'R' }, en: { a: 'E', b: 'B' } }
    assert.equal(translateWith(dicts, 'ru', 'a'), 'R')
    assert.equal(translateWith(dicts, 'ru', 'b'), 'B')
    assert.equal(translateWith(dicts, 'xx', 'b'), 'B')
    assert.equal(translateWith(dicts, 'ru', 'zz'), 'zz')
  })
  it('非中英浏览器语言不再落入中文词典', () => {
    for (const tag of ['ru-RU', 'ja-JP', 'de-DE', 'it-IT']) {
      setBrowserTagForTests(tag)
      const expected = (DICTS[currentLocale()] ?? DICTS.en)['tab.installed']
      assert.notEqual(lookup('tab.installed'), DICTS.zh['tab.installed'], `tag=${tag}`)
      assert.equal(lookup('tab.installed'), expected, `tag=${tag}`)
    }
  })
  it('宿主当前语言决定词典语种', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(lookup('tab.installed'), DICTS.zh['tab.installed'])
    detachHostLocale()
    attachHostLocale(fakeHost('fr').service)
    assert.equal(lookup('tab.installed'), (DICTS[currentLocale()] ?? DICTS.en)['tab.installed'])
  })
})

describe('内容语言', () => {
  const data = { community: { categoryLabels: { a: '甲', b: '乙' }, categoryLabelsEn: { a: 'A' } } }
  it('界面语言为中文取中文内容', () => {
    attachHostLocale(fakeHost('zh').service)
    assert.equal(contentLang(), 'zh')
    assert.deepEqual(communityLabels(data), { a: '甲', b: '乙' })
  })
  it('其余界面语言取英文内容（缺英文的 id 回退中文）', () => {
    for (const id of LOCALES) {
      if (id === 'zh') continue
      attachHostLocale(fakeHost(id).service)
      assert.equal(contentLang(), 'en', id)
      assert.deepEqual(communityLabels(data), { a: 'A', b: '乙' }, id)
    }
  })
})

describe('八语全键可解析', () => {
  it('每个语种逐键 lookup 不回裸键名', () => {
    for (const id of LOCALES) {
      attachHostLocale(fakeHost(id).service)
      const bare = Object.keys(DICTS.en).filter((k) => lookup(k) === k)
      assert.deepEqual(bare, [], `${id} 回裸键名: ${bare.join(',')}`)
    }
  })
  it('每语 lookup 取到本语词典值', () => {
    for (const id of LOCALES) {
      attachHostLocale(fakeHost(id).service)
      assert.equal(lookup('tab.installed'), DICTS[id]['tab.installed'])
    }
  })
})
