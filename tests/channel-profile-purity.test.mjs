import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { equal } from 'node:assert'

const EXPECT = {
  // 值 = needle 全文出现次数（split(needle).length - 1）。记账锚：每处出现都是已批准的绑定读，
  // 新增出现即红。host-api：profile.dir×3 = doctor / self-check / readme 三处绑定读（readme 为
  // R1 普查遗漏的合法绑定读——0.9.50 profile-aware 文案的 dir/name 透传，执行期扩展 2→3 并列偏差）；
  // profile.name×2 = ping 回显 + readme 文案名。tools：profile.name×1 = 错误文案读。cli：全零。
  'src/core/host-api.ts': { 'profile.dir': 3, 'profile.name': 2 },
  'src/tools.ts': { 'profile.dir': 0, 'profile.name': 1 },
  'src/cli.ts': { 'profile.dir': 0, 'profile.name': 0 },
}

describe('ADR-0043 通道纯度反向锚', () => {
  for (const [file, needles] of Object.entries(EXPECT)) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const [needle, count] of Object.entries(needles)) {
      it(`${file} 中 '${needle}' 出现次数 = ${count}`, () => {
        equal(src.split(needle).length - 1, count)
      })
    }
  }
})
