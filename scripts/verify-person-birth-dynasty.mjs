#!/usr/bin/env node
/**
 * 玺爱 · **生年分期（19 桶年段表 ＋ 页首「生年」项）** 离线自检
 * ============================================================================
 * **本地、离线、零网络、零库、零浏览器**。被测件两处 ——
 *   · `src/utils/periodFromYear.js`（**单一真源**：`PERIOD_RANGES` ＋ `periodLabel` ／
 *     `birthPeriodLabel`）—— 真函数直接调用；
 *   · `src/views/PersonDetailView.vue`（静态接线：`dt` 文案 / `data-*` 钩子 / `v-if` 门 /
 *     computed / 样式类；**不执行视图**）。
 *
 * 覆盖（逐条硬口）：
 *   A  表结构：**恰 19 桶**、按年份升序、相邻段 `下一 from ＝ 上一 to ＋ 1`（连续无洞无重叠）、
 *      19 个分期名**逐字**钉住、表内**不带**「生于」前缀（前缀单点在 `BIRTH_PREFIX`）。
 *   B  **边界断言**（派单逐条点名；含 26 条主边界 ＋ 宋元五代新增 ＋ 表外组）：
 *      618/712/713/835/836/906/907/959/960/1022/1023/1126/1127/1270/1271/1320/1321/1367/
 *      1368/1435/1436/1566/1567/1643/1644/1722/1723/1795/1796/1911/1912/1948/1949/1965/
 *      1966/1976/1977/1994 ＋ 600 / 9999 / 99999 ⇒ 表外空串。
 *   C  缺值组：`null` / `undefined` / `''` / `'abc'` / `-5` / `0` ⇒ `''`；`'1994'`（字符串）⇒ 当代。
 *   D  双前缀形态：每桶 `from` / `to` 两端 `periodLabel` ⇒ 纯分期名、
 *      `birthPeriodLabel` ＝ `生于` ＋ 同名（第二字段「成于…」可直接复用表）。
 *   E  样本：`1904`（`PR000000101`）⇒ `生于清末`。
 *   F  静态接线（**本单更新**）：「生年」`dt` 已退场（0 处）而徽标钩子恰 1 处、
 *      页首源序 `person__sub` → 分期徽标行 `person__periods` → `person__facts`、
 *      `v-if` 门在场、样式类模板 / `<style>` 两处都在（共用 `person__period-badge`）、
 *      **S4-D：人物 `dynasty` 字段整体退场 ⇒ 视图零 `dynasty` 读取**（剥注释后仅剩
 *      分期徽标钩子 `data-person-birth-dynasty`，朝代输入框 / 旧朝代钩子 0 处）、
 *      视图内零「生于」字面（文案单点）、`periodFromYear` 全 `src/**` 恰 1 个定义。
 *   G  负对照（**内存变异，不写被测件**）：改表里的一个 `to` / 把徽标钩子改名 ⇒ 对应判据由真翻假。
 *
 * 退出码：全绿 0 / 有红 1（对拍惯例）。每条打印 `输入 → 输出`。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
/* 被测件真源（直接 import；本仓 `package.json` `type: module`）。 */
import { PERIOD_RANGES, PERIOD_OPEN_END_MAX, periodLabel, birthPeriodLabel } from '../src/utils/periodFromYear.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const VIEW_SRC = read('src/views/PersonDetailView.vue')
const UTIL_SRC = read('src/utils/periodFromYear.js')

/* ---------------------------------------------------------------- 断言骨架 */
let total = 0
let passed = 0
const failedIds = []

function check(id, title, expected, actual, input) {
  total += 1
  const pass = JSON.stringify(expected) === JSON.stringify(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  const tail = input === undefined ? '' : ` | ${input} → ${JSON.stringify(actual)}`
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${title}${pass ? '' : ` | expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}${tail}`)
  return pass
}

/* ------------------------------------------------------- 期望表（逐字钉住） */
const EXPECTED_NAMES = [
  '唐初', '唐中叶', '唐末', '五代', '宋初', '宋中叶', '宋末', '元初', '元末',
  '明初', '明中叶', '明末', '清初', '清中叶', '清末', '民國', '文革前', '文革', '当代'
]

/* ---------------------------------------------------------------- A 表结构 */
check('A1', '表桶数恰 19', 19, PERIOD_RANGES.length)
check('A2', '分期名 19 条逐字（升序表）', EXPECTED_NAMES, PERIOD_RANGES.map((r) => r.name))
check('A3', '按年份升序（`from` 严格递增）', true, PERIOD_RANGES.every((r, i) => i === 0 || r.from > PERIOD_RANGES[i - 1].from))
check(
  'A4',
  '相邻段连续：`下一 from ＝ 上一 to ＋ 1`（无洞、无重叠）',
  true,
  PERIOD_RANGES.every((r, i) => {
    if (i === 0) return true
    const prev = PERIOD_RANGES[i - 1]
    return prev.to !== null && r.from === prev.to + 1
  })
)
check('A5', '前 18 桶 `to` 为数字、末桶 `to === null`（开口 `1977–`）', [true, null], [
  PERIOD_RANGES.slice(0, 18).every((r) => Number.isInteger(r.to)),
  PERIOD_RANGES[PERIOD_RANGES.length - 1].to
])
check('A6', '首桶 `618`／末桶 `from` `1977`', [618, 1977], [PERIOD_RANGES[0].from, PERIOD_RANGES[18].from])
check('A7', '表内**不带**「生于」前缀（前缀单点在函数侧）', [], EXPECTED_NAMES.filter((n) => n.startsWith('生于')))
check('A8', '表常量冻结（`Object.freeze`）', true, Object.isFrozen(PERIOD_RANGES) && PERIOD_RANGES.every((r) => Object.isFrozen(r)))
check('A9', '开口段脏值门常量在场（`99999` 不得落进「当代」）', 'number', typeof PERIOD_OPEN_END_MAX)

/* ------------------------------------------------------- B 边界断言（逐条） */
const BOUNDARY_CASES = [
  [618, '生于唐初'], [712, '生于唐初'], [713, '生于唐中叶'], [835, '生于唐中叶'],
  [836, '生于唐末'], [906, '生于唐末'], [907, '生于五代'], [959, '生于五代'],
  [960, '生于宋初'], [1022, '生于宋初'], [1023, '生于宋中叶'], [1126, '生于宋中叶'],
  [1127, '生于宋末'], [1270, '生于宋末'], [1271, '生于元初'], [1320, '生于元初'],
  [1321, '生于元末'], [1367, '生于元末'], [1368, '生于明初'], [1435, '生于明初'],
  [1436, '生于明中叶'], [1566, '生于明中叶'], [1567, '生于明末'], [1643, '生于明末'],
  [1644, '生于清初'], [1722, '生于清初'], [1723, '生于清中叶'], [1795, '生于清中叶'],
  [1796, '生于清末'], [1911, '生于清末'], [1912, '生于民國'], [1948, '生于民國'],
  [1949, '生于文革前'], [1965, '生于文革前'], [1966, '生于文革'], [1976, '生于文革'],
  [1977, '生于当代'], [1994, '生于当代'],
  /* 表外（早于 618 / 开口段上界之外）⇒ 空串 ⇒ 视图整块不渲染。 */
  [600, ''], [9999, ''], [99999, '']
]
BOUNDARY_CASES.forEach(([input, expected], i) => {
  check(`B${String(i + 1).padStart(2, '0')}`, `边界 ${input}`, expected, birthPeriodLabel(input), input)
})

/* ------------------------------------------------------------- C 缺值组 */
const MISSING_CASES = [
  [null, ''], [undefined, ''], ['', ''], ['abc', ''], [-5, ''], [0, ''],
  ['1994', '生于当代'], ['  ', ''], [true, ''], [[1994], '']
]
MISSING_CASES.forEach(([input, expected], i) => {
  check(`C${i + 1}`, `缺值 / 非法入参 ${JSON.stringify(input)}`, expected, birthPeriodLabel(input), JSON.stringify(input))
})

/* ------------------------------------- D 双前缀（`periodLabel` ／ `birthPeriodLabel`） */
PERIOD_RANGES.forEach((range, i) => {
  const id = `D${String(i + 1).padStart(2, '0')}`
  check(
    id,
    `双前缀 ${range.name}（${range.from}–${range.to === null ? '开口' : range.to}）`,
    [range.name, `生于${range.name}`],
    [periodLabel(range.from), birthPeriodLabel(range.from)],
    `${range.from}`
  )
  check(
    `${id}b`,
    `双前缀（末年）${range.name}`,
    [range.name, `生于${range.name}`],
    [periodLabel(range.to === null ? range.from : range.to), birthPeriodLabel(range.to === null ? range.from : range.to)],
    `${range.to === null ? range.from : range.to}`
  )
})
check('D99', '表外同样返空串（双前缀一致）', ['', ''], [periodLabel(600), birthPeriodLabel(600)], 600)

/* ---------------------------------------------------------------- E 样本 */
check('E1', '`PR000000101`（生 1904）⇒ `生于清末`', '生于清末', birthPeriodLabel(1904), 1904)
check('E2', '同上：`periodLabel(1904)` ⇒ `清末`', '清末', periodLabel(1904), 1904)

/* --------------------------------------------------------- F 静态接线（视图） */
const HOOK = 'data-person-birth-dynasty'
check('F1', '视图引入 `birthPeriodLabel`（单点 `utils/periodFromYear.js`）', true, /import\s*\{\s*birthPeriodLabel\s*\}\s*from\s*'\.\.\/utils\/periodFromYear\.js'/.test(VIEW_SRC))
check('F2', 'computed `birthPeriod` 由 `row.value.birth_year` 派生', true, VIEW_SRC.includes('const birthPeriod = computed(() => birthPeriodLabel(row.value && row.value.birth_year))'))
check('F3', '钩子 `data-person-birth-dynasty` 在模板中恰 1 处', 1, (VIEW_SRC.match(new RegExp(HOOK, 'g')) || []).length)
/* 本单：「生年」`dt` 退场 ⇒ 断言翻成**负向**（dt 0 处），徽标钩子仍恰 1 处。 */
check('F4', '「生年」`dt` 已退场（0 处）且徽标钩子恰 1 处（本单预期）', [0, 1], [
  (VIEW_SRC.match(/<dt>生年<\/dt>/g) || []).length,
  (VIEW_SRC.match(new RegExp(HOOK, 'g')) || []).length
])
check(
  'F5',
  '渲染顺序：`person__sub` → 分期徽标行 `person__periods` → `person__facts`（源序）',
  true,
  (() => {
    const sub = VIEW_SRC.indexOf('class="person__sub"')
    const periods = VIEW_SRC.indexOf('data-person-periods')
    const facts = VIEW_SRC.indexOf('class="person__facts"')
    return sub > -1 && sub < periods && periods < facts
  })()
)
check('F6', '缺值整块不渲染：`v-if="birthPeriod"` 门在场', true, VIEW_SRC.includes('v-if="birthPeriod"'))
/* 本单：徽标改用共用类 `person__period-badge`（两枚徽标共用一段 CSS）⇒ 模板 2 处 / 样式 1 段。 */
check('F7', '样式类模板与 `<style>` 两处都在（`person__period-badge` 改类必同批）', [2, 1], [
  (VIEW_SRC.match(/class="person__period-badge"/g) || []).length,
  (VIEW_SRC.match(/^\.person__period-badge \{/gm) || []).length
])
check(
  'F8',
  '徽标样式零新色值（只引既有 token：`--c-line` / `--c-surface-sunken` / `--c-text-muted` / `--t-xs` / `--r-sm` / `--s-2`）',
  true,
  (() => {
    const block = VIEW_SRC.match(/\.person__period-badge \{[^}]*\}/)
    if (!block) return false
    const hexish = (block[0].match(/#[0-9a-fA-F]{3,8}|rgba?\(/g) || []).length
    return hexish === 0 && /var\(--c-line\)/.test(block[0]) && /var\(--c-text-muted\)/.test(block[0])
  })()
)
/* S4-D：人物 `dynasty` 字段整体退场 ⇒ 断言翻成**正向「零 dynasty」**：
   剥掉注释（HTML 注释 ＋ JS 块注释）后，视图里 `dynasty` 字面**只剩分期徽标钩子**
   `data-person-birth-dynasty`（该钩子按 F3 必须恰 1 处、不得误伤），字段读取 / 朝代输入框 /
   旧朝代钩子逐项 0 处。 */
const VIEW_CODE = VIEW_SRC.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
check(
  'F9',
  '人物 `dynasty` 零读取（剥注释后 `dynasty` 字面只剩分期钩子；字段读取 / 朝代输入框 / 旧朝代钩子全 0 处）',
  [1, 1, 0, 0, 0],
  [
    (VIEW_CODE.match(/dynasty/gi) || []).length,
    (VIEW_CODE.match(/data-person-birth-dynasty/g) || []).length,
    (VIEW_CODE.match(/(?:item|row|person|entry|next|unknown)\s*\.\s*dynasty|dynasty\s*:/gi) || []).length,
    (VIEW_CODE.match(/data-person-edit-field="dynasty"/g) || []).length,
    (VIEW_CODE.match(/data-person-dynasty/g) || []).length
  ]
)
check('F10', '视图内零「生于」字面（文案单点在工具函数，不在视图拼）', 0, (VIEW_SRC.match(/生于/g) || []).length)
check(
  'F11',
  '`periodFromYear` 全 `src/**` 恰 1 个定义（不立第二套年段）',
  ['src/utils/periodFromYear.js'],
  (() => {
    const hits = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.(js|vue|mjs)$/.test(entry.name) && /export function birthPeriodLabel\(/.test(fs.readFileSync(full, 'utf8'))) {
          hits.push(path.relative(ROOT, full).split(path.sep).join('/'))
        }
      }
    }
    walk(path.join(ROOT, 'src'))
    return hits.sort()
  })()
)
check(
  'F12',
  '红线：`services/persons.js` 字段白名单与 `cloudfunctions/**` 零引用（不入库、不改白名单）',
  [0, 0],
  [
    (read('src/services/persons.js').match(/periodFromYear|birthPeriodLabel/g) || []).length,
    (() => {
      let n = 0
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) walk(full)
          else if (/\.js$/.test(entry.name)) n += (fs.readFileSync(full, 'utf8').match(/periodFromYear|birthPeriodLabel/g) || []).length
        }
      }
      walk(path.join(ROOT, 'cloudfunctions'))
      return n
    })()
  ]
)

/* ----------------------------------------------------- G 负对照（内存变异） */
const tableJudge = (src) => /name: '清末', from: 1796, to: 1911/.test(src)
check(
  'G1',
  '负对照①：内存改表里清末的 `to` ⇒ 判据由真翻假（读真源、非常量）',
  { original: true, mutated: false },
  { original: tableJudge(UTIL_SRC), mutated: tableJudge(UTIL_SRC.replace('from: 1796, to: 1911', 'from: 1796, to: 1910')) }
)
/* 本单：「生年」`dt` 已退场 ⇒ 负对照②改钉**徽标钩子**（内存改名 ⇒ 判据由真翻假）。 */
const hookJudge = (src) => (src.match(/data-person-birth-dynasty/g) || []).length === 1
check(
  'G2',
  '负对照②：内存把徽标钩子改名 ⇒ 判据由真翻假（钩子逐字钉住）',
  { original: true, mutated: false },
  {
    original: hookJudge(VIEW_SRC),
    mutated: hookJudge(VIEW_SRC.replace('data-person-birth-dynasty', 'data-person-birth-era'))
  }
)

/* ---------------------------------------------------------------- 汇总 */
const summary = { total, passed, failed: total - passed, failed_ids: failedIds }
console.log(JSON.stringify({ script: 'verify-person-birth-dynasty', buckets: PERIOD_RANGES.length, boundary_cases: BOUNDARY_CASES.length, summary }))
process.exit(failedIds.length > 0 ? 1 : 0)
