#!/usr/bin/env node
/**
 * 玺爱 · **`/persons` 名录页改用「派生分期」（S3）** 离线自检
 * ================================================================================
 * **本地、离线、零网络、零库、零浏览器、零生产读写**。被测件两处（都是**读源 + 真函数**）：
 *   · `src/views/PersonIndexView.vue`（行内徽标 / 朝代筛选器 / 页头统计三处 —— 从 `<script setup>`
 *     **抽出真实表达式**用 `new Function` 求值，不另抄一套实现；模板只做静态接线判定）；
 *   · `src/utils/periodFromYear.js`（派生真源：`PERIOD_RANGES` ＋三个文案函数 —— 真函数直接调用）。
 *
 * **为什么另立新套件、不扩既有套件**：扩既有套件会改它的 `summary.total` ⇒ 与 `git archive HEAD`
 * 基线对拍时 `compare-verify-runs.mjs` 判 `totalsDrift`（形态漂移）⇒ 对拍必红；本套件是**新文件**，
 * 在对拍里落 `scriptsOnlyInWs`（比较器明确不判负），既有套件读数与基线逐字可比。
 *
 * 覆盖（对应派单四条硬口）：
 *   A  **静态接线**：视图只从 `utils/periodFromYear.js` 取判年（**视图内零年份判定**：抽出的
 *      `periodOf` / `periodNameOf` 函数体无任何 3 位以上数字、无 `PERIOD_RANGES`）；
 *      行内徽标 `v-if="entry.card.period"` ＋ `{{ entry.card.period }}` 都在、`cards` 落
 *      `period: periodOf(row)`；筛选器钩子 `data-roster-dynasty` 与「全部朝代」文案保留原名。
 *      **`grep -n 'dynasty'` 自证**：命中的每一行都必须含钩子名 `data-roster-dynasty`
 *      （＝只余钩子名与注释），且 `dynastyOf` / `dynastyPick` / `dynastyOptions` / `EMPTY_DYNASTY` /
 *      `DYNASTY_ORDER` / `unknownDynasty` / `row.dynasty` 类读取**逐字 0 处**。
 *   B  **行内徽标文本与 `PERIOD_RANGES` 一致（抽样 3 人）**：期望值由**测试侧独立复算**
 *      （自己走一遍 `PERIOD_RANGES` 区间，不调 `periodLabel`）＋ 逐字字面双钉；
 *      顺带钉「皆无（`0` / `null` / 缺键）⇒ `''` ⇒ 该片不渲染」。
 *   C  **筛选器选项集合 ＝ 有人的桶且人数对**：期望集合同样测试侧独立复算（按 `PERIOD_RANGES`
 *      年份序、只列非空桶、`label` 带人数）；并验**筛选匹配**按派生分期桶（命中数 ＝ 选项人数）。
 *   D  **页头第三项 label ＝ `分期`**：三项 label 恰 `['印人','作品','分期']`、第三项
 *      `value` ＝ 非空派生分期的**去重桶数**（独立复算对拍）、前两项语义一字未动；
 *      水合期三项一律 `null`（不折 0）。
 *   E  **负对照（内存变异，不写被测件）**：把某人的 `birth_year` 改成 `0` ⇒ 该行徽标由有翻无
 *      ＋ 该筛选桶人数 −1（且桶不凭空增减）；模板 `v-if` 门抹掉 ⇒ 徽标判据由真翻假；
 *      页头第三项标签改回「朝代」 ⇒ 判据由真翻假。
 *
 * 退出码：全绿 0 / 有红 1（对拍惯例）。每条打印一行 JSON。
 */
/* 测试环境保护哨兵（硬防线）：本套件只跑离线真源，绝不联网。 */
process.env.XIAI_NO_REAL_CARD = '1'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
/* 被测件真源（直接 import；本仓 `package.json` `type: module`）。 */
import {
  PERIOD_RANGES,
  PERIOD_OPEN_END_MAX,
  periodLabel,
  maturePeriodLabel,
  birthPeriodLabel
} from '../src/utils/periodFromYear.js'
/* 页头项级鉤子真源（真 import ⇒ 判的是被测件本体，不是源码字面的复制品）。 */
import { ITEM_HOOKS, hookOf } from '../src/data/pageStatsHooks.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const VIEW_SRC = read('src/views/PersonIndexView.vue')
const HOOKS_SRC = read('src/data/pageStatsHooks.js')

/* `<script setup>` / `<template>` 切片：结构性计数只在各自片上做，避开注释里的同名字面。 */
const scriptAt = VIEW_SRC.indexOf('<script setup>')
const scriptEnd = VIEW_SRC.indexOf('</script>', scriptAt)
const SCRIPT_SRC = VIEW_SRC.slice(scriptAt, scriptEnd)
const TPL_SRC = VIEW_SRC.slice(VIEW_SRC.indexOf('<template>'))

/* ---------------------------------------------------------------- 断言骨架 */
let total = 0
let passed = 0
const failedIds = []
let currentSection = 'A'
const sectionStats = {}

function canon(value) {
  if (value === undefined) return '"__undefined__"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canon(value[key])}`)
    .join(',')}}`
}

function check(id, testCase, expected, actual) {
  total += 1
  const pass = canon(expected) === canon(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  const stat = (sectionStats[currentSection] = sectionStats[currentSection] || { total: 0, failed: 0 })
  stat.total += 1
  if (!pass) stat.failed += 1
  console.log(JSON.stringify({ id, case: testCase, pass, expected, actual }))
}

const section = (id, title) => {
  currentSection = id
  console.log(JSON.stringify({ section: id, title }))
}

/* ---------------------------------------------------------------- 源码抽取 */
/** 抽 `function <name>(…) {…}` 整段（花括号配对）。 */
function fnSource(name) {
  const at = SCRIPT_SRC.indexOf(`function ${name}(`)
  if (at < 0) return null
  const open = SCRIPT_SRC.indexOf('{', at)
  if (open < 0) return null
  let depth = 0
  for (let i = open; i < SCRIPT_SRC.length; i += 1) {
    const ch = SCRIPT_SRC[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return SCRIPT_SRC.slice(at, i + 1)
    }
  }
  return null
}

/** 抽 `const <name> = computed(() => {…})` 的**块体语句**（供 `new Function` 直接执行）。 */
function computedBody(name) {
  const marker = `const ${name} = computed(`
  const at = SCRIPT_SRC.indexOf(marker)
  if (at < 0) return null
  const arrow = SCRIPT_SRC.indexOf('=>', at + marker.length)
  if (arrow < 0) return null
  let i = arrow + 2
  while (i < SCRIPT_SRC.length && /\s/.test(SCRIPT_SRC[i])) i += 1
  if (SCRIPT_SRC[i] !== '{') return null
  let depth = 0
  for (let j = i; j < SCRIPT_SRC.length; j += 1) {
    if (SCRIPT_SRC[j] === '{') depth += 1
    else if (SCRIPT_SRC[j] === '}') {
      depth -= 1
      if (depth === 0) return SCRIPT_SRC.slice(i + 1, j)
    }
  }
  return null
}

const textOf = (value) => (value === null || value === undefined ? '' : String(value).trim())

/* 从视图源码**抽出真实实现**再求值：判据跑的是被测件本体，不是测试侧的复制品。 */
const periodNameOf = new Function('periodLabel', `return (${fnSource('periodNameOf')})`)(periodLabel)
const periodOf = new Function(
  'maturePeriodLabel',
  'birthPeriodLabel',
  `return (${fnSource('periodOf')})`
)(maturePeriodLabel, birthPeriodLabel)

const runPeriodOptions = (rows) =>
  new Function('rosterRows', 'periodNameOf', 'PERIOD_RANGES', computedBody('periodOptions'))(
    { value: rows },
    periodNameOf,
    PERIOD_RANGES
  )

const runBaseRows = (rows, pick) =>
  new Function('rosterRows', 'periodPick', 'periodNameOf', 'textOf', computedBody('baseRows'))(
    { value: rows },
    { value: pick },
    periodNameOf,
    textOf
  )

const runStatsItems = (rows, pending, works) =>
  new Function('loading', 'rosterRows', 'statsWorks', 'periodNameOf', computedBody('statsItems'))(
    { value: pending },
    { value: rows },
    { value: works },
    periodNameOf
  )

/* ---------------------------------------------------------------- 测试侧独立复算 */
/**
 * **测试侧**年份 → 分期桶名：自己走一遍 `PERIOD_RANGES` 区间（**不调 `periodLabel`**），
 * 用来与被测件的派生结果对拍（＝「与 `PERIOD_RANGES` 一致」那条判据的独立侧）。
 * @param {*} year 生年 / 成熟年代
 * @returns {string} 桶名；缺值 / 表外 ⇒ `''`
 */
function bucketOf(year) {
  const y = typeof year === 'string' ? Number(year) : year
  if (!Number.isInteger(y) || y <= 0) return ''
  for (const range of PERIOD_RANGES) {
    if (y < range.from) continue
    if (range.to === null) {
      if (y <= PERIOD_OPEN_END_MAX) return range.name
      continue
    }
    if (y <= range.to) return range.name
  }
  return ''
}

/** 测试侧行派生：`mature_year` 能派出桶 ⇒ 用它，否则 `birth_year`（与派单取值序一致）。 */
function bucketOfRow(row) {
  const src = row && typeof row === 'object' ? row : {}
  return bucketOf(src.mature_year) || bucketOf(src.birth_year)
}

/** 测试侧期望选项集合（按 `PERIOD_RANGES` 年份序、只列有人的桶、label 带人数）。 */
function expectedOptions(rows) {
  const counts = new Map()
  for (const row of rows) {
    const name = bucketOfRow(row)
    if (name) counts.set(name, (counts.get(name) || 0) + 1)
  }
  return PERIOD_RANGES.filter((range) => counts.has(range.name)).map((range) => ({
    value: range.name,
    label: `${range.name} ${counts.get(range.name)} 人`
  }))
}

/* ---------------------------------------------------------------- 样本行（假行集） */
const ROWS = [
  { code: 'PR-S3-001', name: '樣本甲', birth_year: 1840, mature_year: 1900 },
  { code: 'PR-S3-002', name: '樣本乙', birth_year: 1750, mature_year: 0 },
  { code: 'PR-S3-003', name: '樣本丙', birth_year: 1690, mature_year: null },
  { code: 'PR-S3-004', name: '樣本丁', birth_year: 0, mature_year: 0 },
  { code: 'PR-S3-005', name: '樣本戊' },
  { code: 'PR-S3-006', name: '樣本己', birth_year: 1760, mature_year: 0 }
]
const SAMPLES = [ROWS[0], ROWS[1], ROWS[2]]

/* =========================================================================== */
section('A', '静态接线：判年单点在 utils/periodFromYear.js、视图零「朝代」字段读取')

check(
  'A1',
  '视图从 `../utils/periodFromYear.js` 引入 `PERIOD_RANGES` ＋ 三个文案函数（判年单点）',
  { perioLabel: true, mature: true, birth: true, table: true },
  {
    table: /import \{ PERIOD_RANGES,/.test(SCRIPT_SRC),
    perioLabel: /import \{[^}]*periodLabel/.test(SCRIPT_SRC),
    mature: /import \{[^}]*maturePeriodLabel/.test(SCRIPT_SRC),
    birth: /import \{[^}]*birthPeriodLabel/.test(SCRIPT_SRC)
  }
)

const periodOfSrc = fnSource('periodOf') || ''
const periodNameOfSrc = fnSource('periodNameOf') || ''
check(
  'A2',
  '抽出的 `periodOf` / `periodNameOf` 函数体**零年份判定**（无 3 位以上数字、无 `PERIOD_RANGES`、只调真源函数）',
  { periodOfClean: true, periodNameOfClean: true, periodOfCalls: true, periodNameOfCalls: true },
  {
    periodOfClean: !/\d{3,}/.test(periodOfSrc) && !periodOfSrc.includes('PERIOD_RANGES'),
    periodNameOfClean: !/\d{3,}/.test(periodNameOfSrc) && !periodNameOfSrc.includes('PERIOD_RANGES'),
    periodOfCalls: /maturePeriodLabel\(row\.mature_year\)/.test(periodOfSrc) &&
      /birthPeriodLabel\(row\.birth_year\)/.test(periodOfSrc),
    periodNameOfCalls: /periodLabel\(row\.mature_year\)/.test(periodNameOfSrc) &&
      /periodLabel\(row\.birth_year\)/.test(periodNameOfSrc)
  }
)

/* `grep -n 'dynasty'` 自证：命中行只允许是钩子名所在行（钩子名 + 注释）。 */
const dynastyLines = VIEW_SRC.split('\n')
  .map((line, index) => ({ line: index + 1, text: line }))
  .filter((item) => /dynasty/i.test(item.text))
check(
  'A3',
  '`grep -n dynasty` 视图自证：命中行逐行都含钩子名 `data-roster-dynasty`（只余钩子名与注释）',
  true,
  dynastyLines.length > 0 && dynastyLines.every((item) => item.text.includes('data-roster-dynasty'))
)

/** 钩子**属性位**计数（只数 `<select … data-roster-dynasty>`；注释里提到钩子名不算第二处）。 */
const hookAttrCount = (src) => (src.match(/<select[^>]*data-roster-dynasty/g) || []).length

const BANNED = ['dynastyOf', 'dynastyPick', 'dynastyOptions', 'EMPTY_DYNASTY', 'DYNASTY_ORDER', 'unknownDynasty']
check(
  'A4',
  '旧「朝代」标识符与字段读取逐字 0 处（`dynastyOf` / `dynastyPick` / `dynastyOptions` / `EMPTY_DYNASTY` / `DYNASTY_ORDER` / `unknownDynasty` / `row.dynasty` 类）',
  { banned: 0, fieldReads: 0, hook: 1 },
  {
    banned: BANNED.reduce((n, token) => n + (VIEW_SRC.split(token).length - 1), 0),
    fieldReads: (VIEW_SRC.match(/\.dynasty\b/g) || []).length,
    hook: hookAttrCount(VIEW_SRC)
  }
)

const cardsBody = computedBody('cards') || ''
check(
  'A5',
  '行卡片落 `period: periodOf(row)`，且模板徽标有 `v-if` 门 ＋ 插值、无旧 `entry.card.dynasty` 与 `--na` 态',
  { cardField: true, gate: true, text: true, legacy: 0 },
  {
    cardField: /period: periodOf\(row\)/.test(cardsBody),
    gate: /v-if="entry\.card\.period"/.test(TPL_SRC),
    text: /\{\{ entry\.card\.period \}\}/.test(TPL_SRC),
    legacy: (TPL_SRC.match(/entry\.card\.dynasty|roster__dyn--na/g) || []).length
  }
)

check(
  'A6',
  '筛选器保留原名原文案：钩子 `data-roster-dynasty` 恰 1 处、`全部朝代` 在场、`v-model="periodPick"`、选项来自 `periodOptions`',
  { hook: 1, allOption: true, vModel: true, loop: true },
  {
    hook: hookAttrCount(TPL_SRC),
    allOption: /<option value="">全部朝代<\/option>/.test(TPL_SRC),
    vModel: /v-model="periodPick"/.test(TPL_SRC),
    loop: /v-for="option in periodOptions"/.test(TPL_SRC)
  }
)

check(
  'A7',
  '页头项级钩子真源同步：`分期` 沿用钩子值 `dynasties`（取值面九值不改）、`朝代` 作**弃用别名**同钩 `dynasties`（v1.155 起改称分期，别名仅供旧缓存兼容）',
  { fenqi: true, chaodaiAlias: true, nineValues: true },
  {
    fenqi: /分期: 'dynasties'/.test(HOOKS_SRC),
    chaodaiAlias: /朝代: 'dynasties'/.test(HOOKS_SRC) &&
      /[弃棄]用[別别]名/.test(HOOKS_SRC) &&
      hookOf('朝代') === 'dynasties' &&
      hookOf('分期') === 'dynasties',
    /* 取值面仍恰九值（别名不增值，与 `印谱影像` 同例）。 */
    nineValues: new Set(Object.values(ITEM_HOOKS)).size === 9
  }
)

/* =========================================================================== */
section('B', '行内派生分期徽标（抽样 3 人；期望由测试侧走 PERIOD_RANGES 独立复算）')

const SAMPLE_EXPECTED = [
  { row: SAMPLES[0], year: 1900, from: 'mature', badge: '成于清末', bucket: '清末' },
  { row: SAMPLES[1], year: 1750, from: 'birth', badge: '生于清中叶', bucket: '清中叶' },
  { row: SAMPLES[2], year: 1690, from: 'birth', badge: '生于清初', bucket: '清初' }
]

SAMPLE_EXPECTED.forEach((item, index) => {
  const actualBadge = periodOf(item.row)
  const actualBucket = periodNameOf(item.row)
  const yearInBucket =
    item.year >= PERIOD_RANGES.find((range) => range.name === item.bucket).from &&
    item.year <= PERIOD_RANGES.find((range) => range.name === item.bucket).to
  check(
    `B${index + 1}`,
    `抽样${'甲乙丙'[index]}（${item.from === 'mature' ? 'mature_year' : 'birth_year'}=${item.year}）徽标与 ` +
      `PERIOD_RANGES 一致：字面 ${item.badge} ＋ 桶名 ∈ 表 ＋ 年份落在该桶区间`,
    { badge: item.badge, bucket: item.bucket, bucketInTable: true, yearInBucket: true },
    {
      badge: actualBadge,
      bucket: actualBucket,
      bucketInTable: PERIOD_RANGES.some((range) => range.name === actualBucket),
      yearInBucket
    }
  )
})

check(
  'B4',
  '缺值组（`0` / `null` / 缺键）⇒ 派生不出 ⇒ 徽标与桶名皆空串（该片整片不渲染）',
  ['', '', ''],
  [periodOf(ROWS[3]), periodOf(ROWS[4]), periodNameOf(ROWS[3])]
)

check(
  'B5',
  '取值序：`mature_year` 能派出分期 ⇒ 用「成于」，`birth_year` 只作兜底（同人 mature 1900 / birth 1840 ⇒ 成于清末）',
  { mature: '成于清末', birth: '生于清末' },
  { mature: periodOf({ mature_year: 1900, birth_year: 1840 }), birth: periodOf({ mature_year: 0, birth_year: 1840 }) }
)

/* =========================================================================== */
section('C', '筛选器选项集合 ＝ 有人的桶且人数对 ＋ 筛选按派生分期匹配')

const actualOptions = runPeriodOptions(ROWS)
const wantOptions = expectedOptions(ROWS)
check(
  'C1',
  '选项集合逐项对拍（独立复算）：只列有人的桶、按 PERIOD_RANGES 年份序、label 带人数',
  wantOptions,
  actualOptions
)

check(
  'C2',
  '选项 `value` 全在 `PERIOD_RANGES.name` 内 ＋ 顺序 ＝ 表序 ＋ 无「待考」空桶',
  { allInTable: true, tableOrder: true, noEmptyBucket: true },
  {
    allInTable: actualOptions.every((option) => PERIOD_RANGES.some((range) => range.name === option.value)),
    tableOrder:
      actualOptions.map((option) => option.value).join('|') ===
      PERIOD_RANGES.filter((range) => actualOptions.some((option) => option.value === range.name))
        .map((range) => range.name)
        .join('|'),
    noEmptyBucket: !actualOptions.some((option) => /待考/.test(option.label) || option.value === '')
  }
)

const qingZhongYe = actualOptions.find((option) => option.value === '清中叶')
const filtered = runBaseRows(ROWS, '清中叶')
check(
  'C3',
  '筛选匹配按派生分期桶：选「清中叶」命中数 ＝ 该选项人数、命中行恰样本乙/己（派生不出的行不进桶）',
  { optionCount: 2, hitCount: 2, codes: ['PR-S3-002', 'PR-S3-006'] },
  {
    optionCount: qingZhongYe ? Number((qingZhongYe.label.match(/(\d+) 人/) || [])[1]) : null,
    hitCount: filtered.length,
    codes: filtered.map((row) => row.code)
  }
)

check(
  'C4',
  '未选中 ⇒ 原样全量（`baseRows` 不过滤）；选中不存在的桶 ⇒ 0 行',
  { none: ROWS.length, missing: 0 },
  { none: runBaseRows(ROWS, '').length, missing: runBaseRows(ROWS, '唐初').length }
)

/* =========================================================================== */
section('D', '页头统计第三项 label ＝ 分期（前两项语义一字未动）')

const items = runStatsItems(ROWS, false, 57)
const distinctBuckets = new Set(ROWS.map((row) => bucketOfRow(row)).filter(Boolean)).size
check(
  'D1',
  '三项 label 恰 `印人 / 作品 / 分期`、单位与前两项语义不动、第三项 value ＝ 非空派生分期去重数',
  { labels: ['印人', '作品', '分期'], units: ['位', '枚', '個'], persons: 6, works: 57, periods: distinctBuckets },
  {
    labels: items.map((item) => item.label),
    units: items.map((item) => item.unit),
    persons: items[0].value,
    works: items[1].value,
    periods: items[2].value
  }
)

check(
  'D2',
  '第三项逐字 label=分期 / value=3 / unit=個（样本 6 人、可派生 3 桶）',
  { label: '分期', value: 3, unit: '個' },
  items[2]
)

const pendingItems = runStatsItems(ROWS, true, null)
check(
  'D3',
  '水合期（pending）三项一律 `null` ⇒ 显 `—`，不得折 0（既有 `AC-771` 口径不破）',
  [null, null, null],
  pendingItems.map((item) => item.value)
)

/* =========================================================================== */
section('E', '负对照（内存变异，不写被测件）')

/* E1 / E2：把样本乙的 `birth_year` 改成 `0` ⇒ 该行徽标由有翻无 ＋ 「清中叶」桶人数 −1。 */
const mutatedRows = ROWS.map((row) => ({ ...row }))
const beforeBadge = periodOf(mutatedRows[1])
const beforeOptions = runPeriodOptions(mutatedRows)
const beforePeriods = runStatsItems(mutatedRows, false, 57)[2].value
mutatedRows[1].birth_year = 0
const afterBadge = periodOf(mutatedRows[1])
const afterOptions = runPeriodOptions(mutatedRows)
const countOfOption = (list, value) => {
  const hit = list.find((option) => option.value === value)
  return hit ? Number((hit.label.match(/(\d+) 人/) || [])[1]) : 0
}
check(
  'E1',
  "负对照①：内存把样本乙 birth_year 改 0 ⇒ 该行徽标由「生于清中叶」翻成空串（该片不渲染）",
  { before: '生于清中叶', after: '' },
  { before: beforeBadge, after: afterBadge }
)
check(
  'E2',
  '负对照②：同一次变异 ⇒ 「清中叶」桶人数 2 → 1（恰好 −1），其余桶人数不变、桶不增不减',
  { before: 2, after: 1, othersSame: true, bucketCountSame: true },
  {
    before: countOfOption(beforeOptions, '清中叶'),
    after: countOfOption(afterOptions, '清中叶'),
    othersSame: ['清末', '清初'].every(
      (value) => countOfOption(beforeOptions, value) === countOfOption(afterOptions, value)
    ),
    bucketCountSame: beforeOptions.length === afterOptions.length
  }
)
/* 「清中叶」桶里还有样本己 ⇒ 单人归零不掉桶（去重数仍 3）；把该桶两人一并归零 ⇒ 桶整只消失 ⇒ 3 → 2。 */
const bucketGoneRows = ROWS.map((row) => ({ ...row }))
bucketGoneRows[1].birth_year = 0
bucketGoneRows[5].birth_year = 0
check(
  'E3',
  '负对照②补：同桶两人 `birth_year` 皆改 `0` ⇒ 页头第三项去重数 3 → 2（派生不出 ⇒ 不计入）；只改一人则桶仍有人 ⇒ 不掉数',
  { before: 3, after: 2, singleRowSame: 3 },
  {
    before: beforePeriods,
    after: runStatsItems(bucketGoneRows, false, 57)[2].value,
    singleRowSame: runStatsItems(mutatedRows, false, 57)[2].value
  }
)

/* E4：模板 `v-if` 门抹掉 ⇒ 徽标判据由真翻假（源码字面变异）。 */
const badgeGateJudge = (src) => /v-if="entry\.card\.period"/.test(src) && /\{\{ entry\.card\.period \}\}/.test(src)
check(
  'E4',
  '负对照③：内存抹掉模板徽标 `v-if` 门 ⇒ 判据由真翻假（读真源、非常量）',
  { original: true, mutated: false },
  { original: badgeGateJudge(VIEW_SRC), mutated: badgeGateJudge(VIEW_SRC.replace('v-if="entry.card.period"', '')) }
)

/* E5：页头第三项标签改回「朝代」 ⇒ 判据由真翻假。 */
const statsLabelJudge = (src) => /\{ label: '分期', value: pending \? null : periods\.size/.test(src)
check(
  'E5',
  '负对照④：内存把第三项标签改回「朝代」 ⇒ 判据由真翻假（标签钉住）',
  { original: true, mutated: false },
  { original: statsLabelJudge(SCRIPT_SRC), mutated: statsLabelJudge(SCRIPT_SRC.replace("label: '分期'", "label: '朝代'")) }
)

/* ---------------------------------------------------------------- 汇总 */
console.log(
  JSON.stringify({
    script: 'verify-person-index-period',
    buckets: PERIOD_RANGES.length,
    summary: { total, passed, failed: total - passed, failed_ids: failedIds },
    sections: sectionStats
  })
)
if (failedIds.length > 0) process.exit(1)
