#!/usr/bin/env node
/**
 * 玺爱 · **成熟年代（`mature_year` → 「成于X」分期徽标）** 离线自检
 * ============================================================================
 * **本地、离线、零网络、零库、零浏览器**。被测件五处 ——
 *   · `src/utils/periodFromYear.js`（`MATURE_PREFIX` ＋ `maturePeriodLabel`；真函数直接调用）；
 *   · `src/views/PersonDetailView.vue`（页首徽标 / 管理员编辑表单静态接线）；
 *   · `src/components/PersonProposalDialog.vue`（提案输入 / 载荷键 / 校验静态接线）；
 *   · `src/services/personCards.js`（读面投影：`ATTRIBUTE_KEYS` ＋ 两处 normalize）；
 *   · `src/services/persons.js`（键面 `PERSON_EDITABLE_FIELDS` ＋ 提案载荷转发）。
 *
 * **为什么另立新套件、不扩 `verify-person-birth-dynasty.mjs`**（二选一的取舍）：
 *   扩既有套件会改变它的 `summary.total` ⇒ 与 `git archive HEAD` 基线对拍时
 *   `compare-verify-runs.mjs` 判 `totalsDrift`（形态漂移）⇒ 对拍必红；新套件在对拍里落
 *   `scriptsOnlyInWs`（比较器明确**不判负**），且生年套件的读数与基线逐字保持可比。
 *
 * 覆盖（逐条硬口，对应派单 ① 〜 ⑤）：
 *   A  **前缀与同表**：`MATURE_PREFIX ＝ '成于'` 逐字、表仍**恰 19 桶**、
 *      全 `src/**` 只有这一张年段表（不另建表）、表内不带前缀。
 *   B  **逐桶同源（①）**：19 桶 × `from` / `to` 两端 —— `maturePeriodLabel` ＝ `成于` ＋ 分期名、
 *      `birthPeriodLabel` ＝ `生于` ＋ 同名、`periodLabel` ＝ 纯名 ⇒ **只差前缀、判定同源**。
 *   C  **缺值 / 表外 ⇒ 空串（②）**：`null` / `undefined` / `''` / 空白 / 非数 / 非整数 /
 *      `<=0` / 表外（600、9999、99999、2101）一律 `''`；字符串 `'1850'` 合法。
 *   D  **键面（③）**：`PERSON_EDITABLE_FIELDS`（16）与 `ATTRIBUTE_KEYS`（14）含 `mature_year`；
 *      `normalizePersonDetail` / `localPersonDetailOf` 两处投影含 `mature_year`；
 *      提案服务层载荷转发 `mature_year`。
 *   E  **视图与两表单接线（④ ＋ 派单 3 / 4）**：`data-person-mature-period` 恰 1 处且与
 *      `data-person-birth-dynasty` 是**两个不同钩子**（各挂自己的 `<span>`）；
 *      **本单更新**：`dt` 成熟年代已退场（0 处）、徽标行落在 `person__periods` 内且源序在
 *      生年徽标之后、「CBDB 編號」之前；`v-if` 门 / 计算属性在场；徽标样式**共用**
 *      （`.person__period-badge` 单段、模板 2 处，零第二份 CSS）；管理员输入五件套与保存前
 *      校验、提案输入与提交前校验均在场且**校验排在请求之前**。
 *   F  **负对照（⑤，内存变异、不写被测件）**：把表里清末的 `to` 改一位（1911 → 1910）⇒
 *      `maturePeriodLabel(1911)` 由 `成于清末` 翻 `''`；把 `MATURE_PREFIX` 改一个字 ⇒ 文案翻假。
 *
 * 退出码：全绿 0 / 有红 1（对拍惯例）。每条打印 `输入 → 输出`。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
/* 被测件真源（直接 import；本仓 `package.json` `type: module`）。 */
import {
  PERIOD_RANGES,
  MATURE_PREFIX,
  periodLabel,
  birthPeriodLabel,
  maturePeriodLabel
} from '../src/utils/periodFromYear.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const VIEW_SRC = read('src/views/PersonDetailView.vue')
const DIALOG_SRC = read('src/components/PersonProposalDialog.vue')
const UTIL_SRC = read('src/utils/periodFromYear.js')
const PERSONS_SRC = read('src/services/persons.js')
const CARDS_SRC = read('src/services/personCards.js')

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
  console.log(
    `${pass ? 'PASS' : 'FAIL'} ${id} ${title}${pass ? '' : ` | expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`}${tail}`
  )
  return pass
}

/** 从源码里切一段（`start` 起，到 `endMark` 止；找不到 ⇒ `''`）。 */
function sliceBetween(src, start, endMark) {
  const i = src.indexOf(start)
  if (i === -1) return ''
  const j = src.indexOf(endMark, i + start.length)
  return j === -1 ? src.slice(i) : src.slice(i, j)
}

/* ---------------------------------------- 期望表（与生年套件同一份 19 桶名，逐字钉住） */
const EXPECTED_NAMES = [
  '唐初', '唐中叶', '唐末', '五代', '宋初', '宋中叶', '宋末', '元初', '元末',
  '明初', '明中叶', '明末', '清初', '清中叶', '清末', '民國', '文革前', '文革', '当代'
]

/* ------------------------------------------------------- A 前缀与同表（不另建表） */
check('A1', '`MATURE_PREFIX` 逐字 `成于`（且为导出常量）', '成于', MATURE_PREFIX)
check('A2', '同一张表：仍**恰 19 桶**、分期名逐字与生年套件同表', EXPECTED_NAMES, PERIOD_RANGES.map((r) => r.name))
check(
  'A3',
  '全 `src/**` 恰 1 张年段表（`Object.freeze({ name:` 恰 19 处 ⇒ 不另建表）',
  19,
  (UTIL_SRC.match(/Object\.freeze\(\{ name:/g) || []).length
)
check('A4', '`maturePeriodLabel` 是导出函数（真函数可直接调用）', 'function', typeof maturePeriodLabel)
check(
  'A5',
  '表内**不带**前缀（`成于` / `生于` 皆不入表名）',
  [],
  PERIOD_RANGES.filter((r) => r.name.startsWith(MATURE_PREFIX) || r.name.startsWith('生于')).map((r) => r.name)
)

/* ------------------------------- B 逐桶同源（①：19 桶 × from/to，只差前缀） */
check('B0', '逐桶同源遍历覆盖 19 桶', 19, PERIOD_RANGES.length)
PERIOD_RANGES.forEach((range, i) => {
  const id = `B${String(i + 1).padStart(2, '0')}`
  const toYear = range.to === null ? range.from : range.to
  /* 首年：`periodLabel` 纯名 / `birthPeriodLabel` ＝ 生于＋同名 / `maturePeriodLabel` ＝ 成于＋同名。 */
  check(
    `${id}a`,
    `同源（首年）${range.name}（${range.from}）`,
    [range.name, `生于${range.name}`, `成于${range.name}`],
    [periodLabel(range.from), birthPeriodLabel(range.from), maturePeriodLabel(range.from)],
    `${range.from}`
  )
  /* 末年（开口段取 `from`）：同一结果，只差前缀。 */
  check(
    `${id}b`,
    `同源（末年）${range.name}（${toYear}）`,
    [range.name, `生于${range.name}`, `成于${range.name}`],
    [periodLabel(toYear), birthPeriodLabel(toYear), maturePeriodLabel(toYear)],
    `${toYear}`
  )
})
check(
  'B99',
  '表外（600）两个前缀一致返空串；`maturePeriodLabel` ＝ `MATURE_PREFIX` ＋ `periodLabel` 恒等',
  { triple: ['', '', ''], equiv: true },
  {
    triple: [periodLabel(600), birthPeriodLabel(600), maturePeriodLabel(600)],
    equiv: [618, 712, 1850, 1911, 1977, 2100].every(
      (y) => maturePeriodLabel(y) === `${MATURE_PREFIX}${periodLabel(y)}`
    )
  },
  '600'
)

/* ------------------------------------- C 缺值 / 表外 ⇒ 空串（②） */
const MISSING_CASES = [
  [null, ''], [undefined, ''], ['', ''], ['   ', ''], ['abc', ''], ['1850.5', ''],
  [-5, ''], [0, ''], [true, ''], [[1850], ''],
  /* 表外：早于首桶 / 开口段脏值门之外 / 未来年 ⇒ 一律空串。 */
  [600, ''], [9999, ''], [99999, ''], [2101, ''],
  /* 合法面：字符串年份归一、开口段内。 */
  ['1850', '成于清末'], [2100, '成于当代']
]
MISSING_CASES.forEach(([input, expected], i) => {
  check(`C${i + 1}`, `缺值 / 表外 / 合法面 ${JSON.stringify(input)}`, expected, maturePeriodLabel(input), JSON.stringify(input))
})

/* ------------------------------------------------ D 键面（③：四处投影含 `mature_year`） */
const CLIENT_FIELDS = (() => {
  const start = PERSONS_SRC.indexOf('PERSON_EDITABLE_FIELDS = Object.freeze([')
  if (start === -1) return null
  const end = PERSONS_SRC.indexOf('])', start)
  return (PERSONS_SRC.slice(start, end).match(/'([a-z_]+)'/g) || []).map((x) => x.slice(1, -1))
})()
check(
  'D1',
  '`PERSON_EDITABLE_FIELDS` 含 `mature_year`（16 键：姓名四键入、`renowned_name` 补入；`name` / `name_cht` / `dynasty` 出）',
  { has: true, count: 16 },
  { has: (CLIENT_FIELDS || []).indexOf('mature_year') !== -1, count: (CLIENT_FIELDS || []).length }
)
const ATTRIBUTE_KEYS = (() => {
  const start = CARDS_SRC.indexOf('const ATTRIBUTE_KEYS = ')
  if (start === -1) return null
  const end = CARDS_SRC.indexOf('])', start)
  return (CARDS_SRC.slice(start, end).match(/'([a-z_]+)'/g) || []).map((x) => x.slice(1, -1))
})()
check(
  'D2',
  '`ATTRIBUTE_KEYS` 含 `mature_year`（13 → 14：S4-D 去 `dynasty` 后补 `birth_year` 年份键；2026-12-03 补 `renowned_name` ⇒ 读面不裁键）',
  { has: true, count: 14 },
  { has: (ATTRIBUTE_KEYS || []).indexOf('mature_year') !== -1, count: (ATTRIBUTE_KEYS || []).length }
)
const NORMALIZE_BODY = sliceBetween(CARDS_SRC, 'function normalizePersonDetail(', '/** 本地行 ⇒ 详情同形')
check(
  'D3',
  '`normalizePersonDetail`（CARD 路）返回面含 `mature_year`',
  true,
  /mature_year:\s*src\.mature_year/.test(NORMALIZE_BODY)
)
const LOCAL_BODY = sliceBetween(CARDS_SRC, 'function localPersonDetailOf(', '/** 本地 thin 行')
check(
  'D4',
  '`localPersonDetailOf`（本地降级路）入参含 `mature_year`（与 CARD 路逐键同形）',
  true,
  /mature_year:\s*row && row\.mature_year/.test(LOCAL_BODY)
)
check(
  'D5',
  '提案服务层载荷转发 `mature_year`（形参 ＋ 载荷键两处在场）',
  [true, true],
  [
    /mature_year = ''/.test(PERSONS_SRC),
    /mature_year: mature,/.test(PERSONS_SRC)
  ]
)

/* ---------------------------------- E 视图与两表单接线（④ ＋ 派单 3 / 4） */
const MATURE_HOOK = 'data-person-mature-period'
const BIRTH_HOOK = 'data-person-birth-dynasty'
check('E1', '钩子 `data-person-mature-period` 在视图中恰 1 处', 1, (VIEW_SRC.match(new RegExp(MATURE_HOOK, 'g')) || []).length)
check('E2', '既有钩子 `data-person-birth-dynasty` 仍恰 1 处（未被顶替）', 1, (VIEW_SRC.match(new RegExp(BIRTH_HOOK, 'g')) || []).length)
check(
  'E3',
  '两个钩子是**不同钩子**且各挂在自己的 span 上（不是同一元素换名）',
  { distinct: true, matureSpan: 1, birthSpan: 1 },
  {
    distinct: MATURE_HOOK !== BIRTH_HOOK && VIEW_SRC.indexOf(MATURE_HOOK) !== VIEW_SRC.indexOf(BIRTH_HOOK),
    matureSpan: (VIEW_SRC.match(/<span[^>]*data-person-mature-period/g) || []).length,
    birthSpan: (VIEW_SRC.match(/<span[^>]*data-person-birth-dynasty/g) || []).length
  }
)
check(
  'E4',
  '页首：`dt` 成熟年代已退场（0 处），徽标仍在 `person__periods` 行内、排在生年徽标之后、「CBDB 編號」之前（源序）',
  [0, true],
  [
    (VIEW_SRC.match(/<dt>成熟年代<\/dt>/g) || []).length,
    (() => {
      const periods = VIEW_SRC.indexOf('data-person-periods')
      const birth = VIEW_SRC.indexOf(BIRTH_HOOK)
      const mature = VIEW_SRC.indexOf(MATURE_HOOK)
      const cbdb = VIEW_SRC.indexOf('data-person-cbdb')
      return periods > -1 && periods < birth && birth < mature && mature < cbdb
    })()
  ]
)
check('E5', '缺值整块不渲染：`v-if="maturePeriod"` 门在场', true, VIEW_SRC.includes('v-if="maturePeriod"'))
check(
  'E6',
  '计算属性由 `row.value.mature_year` 派生（与 `birthPeriod` 同形）',
  true,
  VIEW_SRC.includes('const maturePeriod = computed(() => maturePeriodLabel(row.value && row.value.mature_year))')
)
check(
  'E7',
  '徽标样式**复用**：两枚徽标共用 `.person__period-badge` 同一段声明（样式单段、模板 2 处，零第二份 CSS）',
  { ownBlocks: 0, badgeBlocks: 1, badgeSpans: 2 },
  {
    ownBlocks: (VIEW_SRC.match(/^\.person__mature-period \{/gm) || []).length,
    badgeBlocks: (VIEW_SRC.match(/^\.person__period-badge \{/gm) || []).length,
    badgeSpans: (VIEW_SRC.match(/class="person__period-badge"/g) || []).length
  }
)
check(
  'E8',
  '工具引入：`maturePeriodLabel` 自 `utils/periodFromYear.js` 引入（单点，不自拼）',
  true,
  /import\s*\{\s*maturePeriodLabel\s*\}\s*from\s*'\.\.\/utils\/periodFromYear\.js'/.test(VIEW_SRC)
)
/* 管理员编辑表单（派单 3）。 */
check(
  'E9',
  '管理员输入五件套：`id="pe-mature-year"` / `data-person-edit-field="mature_year"` / `type="text"` / `inputmode="numeric"` / `placeholder="如 1850"`',
  [1, 1, 1, 1, 1],
  [
    (VIEW_SRC.match(/id="pe-mature-year"/g) || []).length,
    (VIEW_SRC.match(/data-person-edit-field="mature_year"/g) || []).length,
    (VIEW_SRC.match(/<input[^>]*id="pe-mature-year"[^>]*type="text"/g) || []).length,
    (VIEW_SRC.match(/<input[^>]*id="pe-mature-year"[^>]*inputmode="numeric"/g) || []).length,
    (VIEW_SRC.match(/<input[^>]*id="pe-mature-year"[^>]*placeholder="如 1850"/g) || []).length
  ]
)
check(
  'E10',
  '预填：`next.mature_year = textOf(item.mature_year)`（`pickEditableRow` 同形走 `EDIT_FIELDS`）',
  true,
  VIEW_SRC.includes('next.mature_year = textOf(item.mature_year)')
)
check(
  'E11',
  '保存前整数校验：`matureYearInputError(editForm.mature_year)` 排在 `persons.updatePersonInfo(` **之前**且写入 `editError`（不发请求）',
  true,
  (() => {
    const guard = VIEW_SRC.indexOf('matureYearInputError(editForm.mature_year)')
    const request = VIEW_SRC.indexOf('persons.updatePersonInfo(')
    return guard > -1 && request > -1 && guard < request && VIEW_SRC.includes('editError.value = matureError')
  })()
)
check(
  'E12',
  '校验口径：留空通过、非整数 / 非 1000–9999 就地报错（两处表单同口径）',
  [true, true],
  [
    VIEW_SRC.includes('year >= 1000 && year <= 9999'),
    DIALOG_SRC.includes('year >= 1000 && year <= 9999')
  ]
)
/* 普通用户提案弹窗（派单 4）。 */
check(
  'E13',
  '提案输入：钩子 `data-person-proposal-mature-year` 恰 1 处 ＋ 同行开关图标（与其余字段同形）',
  [1, 1],
  [
    (DIALOG_SRC.match(/data-person-proposal-mature-year/g) || []).length,
    (DIALOG_SRC.match(/<input id="pp-mature-year" v-model="form\.matureYear" type="text" data-person-proposal-mature-year \/>/g) || []).length
  ]
)
check(
  'E14',
  '提案表单态：`form.matureYear` 在 `reactive` 初值与 `resetForm` 各 1 处',
  [1, 1],
  [
    (DIALOG_SRC.match(/^  matureYear: ''[,]?$/gm) || []).length,
    (DIALOG_SRC.match(/^  form\.matureYear = ''$/gm) || []).length
  ]
)
check(
  'E15',
  '提交载荷含键 `mature_year`（`mature_year: form.matureYear`）且排在 `persons.submitPersonProposal(` 调用内',
  true,
  (() => {
    const call = DIALOG_SRC.indexOf('persons.submitPersonProposal({')
    const key = DIALOG_SRC.indexOf('mature_year: form.matureYear')
    return call > -1 && key > call
  })()
)
check(
  'E16',
  '提交前整数校验：`matureYearInputError(form.matureYear)` 排在 `persons.submitPersonProposal(` **之前**且写入 `feedback`（不发请求）',
  true,
  (() => {
    const guard = DIALOG_SRC.indexOf('matureYearInputError(form.matureYear)')
    const request = DIALOG_SRC.indexOf('persons.submitPersonProposal(')
    return guard > -1 && request > -1 && guard < request && DIALOG_SRC.includes('feedback.value = matureError')
  })()
)

/* --------------------------------- F 负对照（⑤：内存变异，不写被测件） */
const tableJudge = (src) => /name: '清末', from: 1796, to: 1911/.test(src)
check(
  'F1',
  '负对照①：内存把表里清末的 `to` 改一位（1911 → 1910）⇒ 同源判据由真翻假（读真源、非常量）',
  { original: true, mutated: false },
  { original: tableJudge(UTIL_SRC), mutated: tableJudge(UTIL_SRC.replace('from: 1796, to: 1911', 'from: 1796, to: 1910')) }
)
/* 真执行面：把变异副本写进临时目录、动态 import、直接调它的 `maturePeriodLabel`
   （`periodFromYear.js` 零依赖 ⇒ 副本可独立执行；跑完即删，不碰被测件）。 */
{
  const mutatedSrc = UTIL_SRC.replace('from: 1796, to: 1911', 'from: 1796, to: 1910')
  const tmp = path.join(os.tmpdir(), `mature-period-mut-${process.pid}.mjs`)
  fs.writeFileSync(tmp, mutatedSrc, 'utf8')
  let mutated = null
  try {
    const mod = await import(pathToFileURL(tmp).href)
    mutated = mod.maturePeriodLabel(1911)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 清理失败不影响判据。 */
    }
  }
  check(
    'F2',
    '负对照①执行面：变异副本（清末 `to` 1910）真跑 `maturePeriodLabel(1911)` ⇒ 由 `成于清末` 翻空串',
    { original: '成于清末', mutated: '' },
    { original: maturePeriodLabel(1911), mutated },
    '1911'
  )
}
{
  const mutatedSrc = UTIL_SRC.replace("export const MATURE_PREFIX = '成于'", "export const MATURE_PREFIX = '成於'")
  const tmp = path.join(os.tmpdir(), `mature-period-prefix-${process.pid}.mjs`)
  fs.writeFileSync(tmp, mutatedSrc, 'utf8')
  let mutated = null
  try {
    const mod = await import(pathToFileURL(tmp).href)
    mutated = mod.maturePeriodLabel(1850)
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 清理失败不影响判据。 */
    }
  }
  check(
    'F3',
    '负对照②：`MATURE_PREFIX` 改一个字（成于 → 成於）⇒ 文案由真翻假（前缀单点钉住）',
    { original: '成于清末', mutated: '成於清末' },
    { original: maturePeriodLabel(1850), mutated },
    '1850'
  )
}

/* ---------------------------------------------------------------- 汇总 */
const summary = { total, passed, failed: total - passed, failed_ids: failedIds }
console.log(
  JSON.stringify({
    script: 'verify-person-mature-period',
    buckets: PERIOD_RANGES.length,
    prefix: MATURE_PREFIX,
    samples: {
      '618': maturePeriodLabel(618),
      '1750': maturePeriodLabel(1750),
      '1850': maturePeriodLabel(1850),
      '1994': maturePeriodLabel(1994),
      '600': maturePeriodLabel(600)
    },
    summary
  })
)
process.exit(failedIds.length > 0 ? 1 : 0)
