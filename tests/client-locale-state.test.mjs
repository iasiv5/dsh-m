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
