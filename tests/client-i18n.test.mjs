/**
 * i18n 完整性审计（0.10.5 建；ADR-0041 升级为八语）：client 侧全部 lookup("key") 直接量必须落在
 * 词典定义内；八语键集逐键相等（ADR-0026 的 ZH↔EN 对等推广到八语）；每键占位符集合八语一致；
 * 无空值；非中文词典零汉字（抓漏翻）；死键反向守卫覆盖全部词典与递归 consumer 扫描（豁免词典目录）。
 * 运行：npm test 自动发现（node --test tests/）。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DICTS, DICT_IDS } from '../src/client/dicts/index.js'
import { LOCALES } from '../src/client/locale-state.js'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '../src/client')
const norm = (p) => p.split(sep).join('/')
const inDicts = (p) => norm(relative(clientDir, p)).startsWith('dicts/')
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

describe('八语词典结构', () => {
  it('词典目录恰为八语，与语言解析的 LOCALES 一致', () => {
    assert.deepEqual([...DICT_IDS].sort(), [...LOCALES].sort())
    assert.equal(DICT_IDS.length, 8)
  })
  it('八语键集逐键相等（中英同步防回归门的推广）', () => {
    const enKeys = Object.keys(DICTS.en).sort()
    for (const id of DICT_IDS) assert.deepEqual(Object.keys(DICTS[id]).sort(), enKeys, `${id} 键集与 en 不等`)
  })
  it('每键占位符集合八语一致', () => {
    for (const key of Object.keys(DICTS.en)) {
      for (const id of DICT_IDS) assert.deepEqual(placeholders(DICTS[id][key]), placeholders(DICTS.en[key]), `${id}:${key}`)
    }
  })
  it('无空值且全为字符串', () => {
    for (const id of DICT_IDS) for (const [key, value] of Object.entries(DICTS[id])) assert.ok(typeof value === 'string' && value !== '', `${id}:${key}`)
  })
  it('非中文词典零汉字（抓漏翻）', () => {
    for (const id of DICT_IDS) {
      // 日语正当使用汉字（Unicode Kanji ∈ Script=Han），另验假名在场防整份抄中文；其余五语零汉字
      if (id === 'zh') continue
      if (id === 'ja') {
        const kanaKeys = Object.values(DICTS.ja).filter((v) => /[\u3040-\u30ff]/.test(v)).length
        assert.ok(kanaKeys >= 200, `ja 含假名键数过低（${kanaKeys}），疑似漏翻`)
        continue
      }
      const leak = Object.entries(DICTS[id]).filter(([, v]) => /\p{Script=Han}/u.test(v)).map(([k]) => k)
      assert.deepEqual(leak, [], `${id} 含汉字: ${leak.join(',')}`)
    }
  })
})

const auditTargets = [
  '../src/client/main.jsx', '../src/client/op-outcome.js', '../src/client/operations.js', '../src/client/chrome.jsx', '../src/client/card.jsx',
  '../src/client/favorite-zone.jsx', '../src/client/zone-chips.jsx', '../src/client/operations-card.jsx',
  '../src/client/version-chip.jsx', '../src/client/detail-modal.jsx', '../src/client/installed-tab.jsx',
  '../src/client/market-tab.jsx', '../src/client/settings-tab.jsx',
]

for (const file of auditTargets) {
  const src = readFileSync(new URL(file, import.meta.url), 'utf8')
  const used = new Set()
  for (const m of src.matchAll(/lookup\((["'])([^"'`]+)\1/g)) {
    const k = m[2]
    if (!k.endsWith('.')) used.add(k)
  }
  describe(`i18n 完整性审计：${file.replace('../src/client/', '')}`, () => {
    it('全部 lookup 直接量键均有字典定义（防裸键名 toast 回归）', () => {
      const missing = [...used].filter((k) => !(k in DICTS.en)).sort()
      assert.deepEqual(missing, [], `缺失字典定义的键: ${missing.join(', ')}`)
    })
  })
}

describe('动态键八语在场', () => {
  it('抽查已知键在册（八语）', () => {
    for (const k of ['common.ok', 'notify.selfupgraded', 'failed.upgrade', 'guard.blocked', 'op.degraded', 'notify.buildApprovalPending', 'notify.verb.upgrade', 'notify.verb.install', 'restart.done.ok', 'restart.done.assumed', 'restart.done.failed', 'op.kind.restart', 'err.trust.rejected', 'err.trust.unavailable', 'installed.nameTitle', 'errcode.API_MISSING_PARAM', 'errcode.DESKTOP_RELEASE_AGE_WAIT', 'errcode.API_INVALID_PARAM', 'errcode.HTTP_UPSTREAM_FAILED', 'errcode.INTERNAL_ERROR', 'errcode.REGISTRY_CONFIG_INVALID', 'errcode.TX_LOCK_INTEGRITY_MISMATCH']) {
      for (const id of DICT_IDS) assert.ok(k in DICTS[id], `${id} 缺 ${k}`)
    }
  })
  it('动态前缀键每语至少一员', () => {
    for (const prefix of ['cat.', 'op.kind.', 'op.status.', 'op.channel.', 'settings.status.', 'installed.upgradeBatch.skipped.', 'notify.toggled']) {
      for (const id of DICT_IDS) assert.ok(Object.keys(DICTS[id]).some((k) => k.startsWith(prefix)), `${id} 缺前缀 ${prefix}`)
    }
  })
})

const DYNAMIC_PREFIX_EVIDENCE = [
  { prefix: 'cat.', anchor: 'labelKey: `cat.${id}`', where: 'market-state.js（zone-chips.jsx 经 lookup(c.labelKey) 消费）' },
  { prefix: 'op.kind.', anchor: 'lookup("op.kind." + r.kind)', where: 'operations-card.jsx' },
  { prefix: 'op.status.', anchor: 'lookup("op.status." + r.status)', where: 'operations-card.jsx' },
  { prefix: 'op.channel.', anchor: 'op.channel.${', where: 'operations-view.js（返回键串，main.jsx lookup 承接）' },
  { prefix: 'settings.status.', anchor: 'lookup(`settings.status.${', where: 'settings-tab.jsx' },
  { prefix: 'installed.upgradeBatch.skipped.', anchor: 'lookup(`installed.upgradeBatch.skipped.${', where: 'installed-updates.js' },
  { prefix: 'notify.toggled.', anchor: 'textKey: `notify.toggled.${', where: 'toggle-view.js' },
  { prefix: 'errcode.', anchor: 'const key = `errcode.${errorCode}`', where: 'i18n.js errorCodeText（op-outcome.js mutationFailed / market-tab.jsx failed.load / installed-tab.jsx failed.read 消费，#104 Batch 1a）' },
]

describe('i18n 死键反向守卫', () => {
  const consumers = walk(clientDir).filter((p) => /\.(js|jsx)$/.test(p) && !inDicts(p))
  const all = consumers.map((p) => readFileSync(p, 'utf8')).join('\n')

  it('动态前缀证据锚在位（前缀名单不烂尾）', () => {
    assert.ok(consumers.length >= 44, `consumer 扫描面 ${consumers.length}`)
    for (const { prefix, anchor, where } of DYNAMIC_PREFIX_EVIDENCE) {
      assert.ok(all.includes(anchor), `证据锚腐化：${where} 应含 ${anchor}——前缀 ${prefix} 的消费点已迁移，须同步更新名单`)
    }
  })

  it('每个键都有消费者（直接量或动态前缀）', () => {
    const dead = Object.keys(DICTS.en).filter((k) => !DYNAMIC_PREFIX_EVIDENCE.some((d) => k.startsWith(d.prefix)) && !all.includes(`"${k}"`) && !all.includes(`'${k}'`) && !all.includes('`' + k + '`'))
    assert.deepEqual(dead, [], `死键: ${dead.join(',')}`)
  })
})
