#!/usr/bin/env node
/**
 * 玺爱 · **印人详情页页首（分期徽标行 ＋ 姓名拆分「姓 / 名」）** 离线自检
 * ============================================================================
 * **本地、离线、零网络、零库、零浏览器、零生产数据**。被测件三处 ——
 *   · `src/views/PersonDetailView.vue`（页首模板 / computed / 样式，**静态接线**，不执行视图）；
 *   · `src/services/personCards.js`（姓名取值链 `personFamilyNameOf` / `personGivenNameOf`
 *     **真函数直接调用** ＋ 详情投影两处 normalize 静态接线）；
 *   · `src/utils/periodFromYear.js`（分期文案**真函数直接调用**，单点不另拼）。
 *
 * 为什么单独立档（与 `verify-person-mature-period.mjs` 同一取舍）：扩既有套件会改它的
 * `summary.total` ⇒ 与 `git archive HEAD` 基线对拍判 `totalsDrift`；本套件是**新文件**，
 * 在对拍里落 `scriptsOnlyInWs`（比较器明确不判负），既有套件读数保持可比。
 *
 * 覆盖（逐条硬口）：
 *   A  **分期徽标行**（原单 ①–⑤）
 *      ① `data-person-periods` 恰 1 处（且是 `class="person__periods"` 的块）；
 *      ② 生年徽标文本真跑 `birthPeriodLabel(1904)` ⇒ `生于清末`；成熟徽标文本真跑
 *         `maturePeriodLabel(1930)` ⇒ `成于` ＋ 同表分期名；`title` 表达式**从模板抽出真跑**
 *         （`matureYearRaw='1930'`）⇒ **逐字 `成熟年代 1930`**（年份取**原始** `mature_year`）；
 *      ③ `[data-person-dynasty]` 在详情页源里 **0 处**（「朝代」整项退场）；
 *      ④ 无生年无成熟的行 ⇒ 三道 `v-if` 门**在场**、真函数缺值返回 `''` ⇒ 徽标行
 *         `rowRenders:false` ⇒ **三钩子全 0**；负对照 A8b：删掉 `person__periods` 的
 *         `v-if` ⇒ 判据翻假；
 *      ⑤ 负对照 A11：把 `title` 改成不带年份 / 改成别字 ⇒ **受控求值**（try/catch 折成
 *         `{ok:false}`）后**由真翻假** —— 判红、绝不 crash（内存变异，不写被测件）。
 *      结构性计数一律在 `TPL_SRC`（自 `<template>` 起、含 `<style>`）上做，避开 `<script>`
 *      注释里的同名字面。
 *   B  **姓名拆分「姓 / 名」**（追加单；本单起两项已从页首移入**属性区第一行**的胶囊行）
 *      `data-person-family` / `data-person-given` 各恰 1 处；取值链**繁体面优先**
 *      （`family_name_cht` → `family_name`）；**绝不从 `name` 硬拆**；缺值 ⇒ `''` ⇒ 整項不渲染；
 *      详情投影 `normalizePersonDetail` / `localPersonDetailOf` 两处透传 `*_cht` 两键；
 *      负对照两条：① 取值链改成简体优先 ⇒ 翻红；② 取值链接成 `name` 硬拆 ⇒ 翻红。
 *   C  **页首姓名：通称 `renowned_name` 有值 / 无值两态**（本单追加两条；A/B 原本无 h1 结构断言）
 *      C1 有通称 ⇒ h1 内**双 span**、`data-person-renowned` 在前（`v-if` 门 ＋ 绑定在场）、
 *         `data-person-name` 在后且内容 ＝ `{{ person.name }}`；取值单点（VM 恰 1 行
 *         `textOf(item.renowned_name)`、h1 块零 snake 键）；**全页恰 1 个 h1**。
 *      C2 无通称 ⇒ 静态等价渲染（抠掉门控 span）后 `data-person-renowned` **零命中**、
 *         `data-person-name` 恰 1、h1 仍恰 1；负对照：内存删掉 `v-if` 门 ⇒ 由真翻假。
 *
 * 环境（与 `verify-card-author.mjs` 同一套假体，逐字取用、不另造第二套）：
 *   `import.meta.env` 构建期假体 ＋ `localStorage / window` 假体 ⇒ `personCards.js` 可在 Node 下
 *   真导入；`XIAI_NO_REAL_CARD=1` 哨兵 ⇒ 漏注入即当场抛错、零请求。
 *
 * 退出码：全绿 0 / 有红 1（对拍惯例）。每条打印一行 JSON（`{id, pass, …}`）。
 */
/* 测试环境保护哨兵（硬防线 1）：本套件只跑离线真源，绝不联网。 */
process.env.XIAI_NO_REAL_CARD = '1'

import { register } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ------------------------------ 构建期 env 假体（必须早于任何 `src/**` 的 import） */
globalThis.__XIAI_TEST_ENV__ = {
  VITE_XIAI_DATA_SOURCE: 'cloudbase',
  VITE_XIAI_CB_ENV_ID: 'xiai-selfcheck-env'
}
register(pathToFileURL(path.join(HERE, 'lib', 'import-meta-env-shim.mjs')).href)

/* ------------------------------ `localStorage / window` 假体（同 verify-card-author） */
const memory = new Map()
const localStorageShim = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  clear: () => memory.clear()
}
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = localStorageShim
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}
globalThis.window.dispatchEvent = () => true

/* --------------------------------------------- 断言骨架（JSONL ⇒ 跑手能收 failed_ids） */
let total = 0
let passed = 0
const failedIds = []

function check(id, title, expected, actual, input) {
  total += 1
  const pass = JSON.stringify(expected) === JSON.stringify(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  console.log(
    JSON.stringify({
      id,
      case: title,
      pass,
      expected,
      actual,
      ...(input === undefined ? {} : { input })
    })
  )
  return pass
}
const section = (name, title) => console.log(JSON.stringify({ section: name, title }))

/* 与 `personCards.js::textOf` 同形的取值器（负对照里注入被抠出的函数体用）。 */
const cardTextOf = (value) => (value === null || value === undefined ? '' : String(value).trim())

/* --------------------------------------------------------------------- 被测件真源 */
const VIEW_SRC = read('src/views/PersonDetailView.vue')
/* 模板 ＋ 样式段（自 `<template>` 起，含 `<style>`）：**结构性计数只在这里做** ——
   `<script>` 段的注释里也会提到 `v-if="maturePeriod"` 之类的字面，拿整文件计数会把注释
   一起算进去（本套件 A8 首跑就栽在这上面：注释 1 处 ＋ 模板 1 处 ⇒ 判成 2）。 */
const TPL_SRC = VIEW_SRC.slice(VIEW_SRC.indexOf('<template>'))
const CARDS_SRC = read('src/services/personCards.js')
const periodFromYear = await import(pathToFileURL(path.join(ROOT, 'src/utils/periodFromYear.js')).href)
const personCards = await import(pathToFileURL(path.join(ROOT, 'src/services/personCards.js')).href)
const { birthPeriodLabel, maturePeriodLabel, periodLabel } = periodFromYear

/** 视图里抠出的成熟徽标 `title` 表达式（从钩子起往后的第一个 `:title="…"`）。 */
function matureTitleExpr(src) {
  const i = src.indexOf('data-person-mature-period')
  if (i === -1) return ''
  const m = /:title="([^"]*)"/.exec(src.slice(i))
  return m ? m[1] : ''
}

/**
 * **受控求值**：把模板里的 `title` 表达式当 JS 真跑（与浏览器同一套求值规则）。
 * 表达式被改成裸标识符 / 别字 ⇒ 抛 `ReferenceError` 或返回非预期值 ⇒ 一律折成
 * `{ok:false}`（**判红，绝不 crash** —— 负对照的失败必须表现为 FAIL 行，不是堆栈）。
 * @returns {{ok:boolean, value:string|null}}
 */
function evalTitle(expr, raw) {
  if (!expr) return { ok: false, value: null }
  try {
    const value = new Function('matureYearRaw', `return ${expr}`)(raw)
    return { ok: typeof value === 'string', value }
  } catch {
    return { ok: false, value: null }
  }
}

/** 视图里所有 `<dt>` 文案（按源序）。 */
const dts = (VIEW_SRC.match(/<dt>[^<]*<\/dt>/g) || [])

/* ===========================================================================
   A · 分期徽标行（原单 ①–⑤）
   =========================================================================== */
section('A', '页首分期徽标行：钩子 / 文案 / title / 朝代退场 / 缺值全 0 / 负对照')

check('A1', '① `data-person-periods` 恰 1 处，且挂在 `class="person__periods"` 上', [1, 1], [
  (VIEW_SRC.match(/data-person-periods/g) || []).length,
  (VIEW_SRC.match(/class="person__periods"/g) || []).length
])

check('A2', '① 三个钩子各恰 1 处（periods / birth / mature）', [1, 1, 1], [
  (VIEW_SRC.match(/data-person-periods/g) || []).length,
  (VIEW_SRC.match(/data-person-birth-dynasty/g) || []).length,
  (VIEW_SRC.match(/data-person-mature-period/g) || []).length
])

check(
  'A3',
  '页首源序：`person__sub` → 分期徽标行 `person__periods` → `person__facts`',
  true,
  (() => {
    const sub = VIEW_SRC.indexOf('class="person__sub"')
    const periods = VIEW_SRC.indexOf('data-person-periods')
    const facts = VIEW_SRC.indexOf('class="person__facts"')
    return sub > -1 && sub < periods && periods < facts
  })()
)

check(
  'A4',
  '② 生年徽标：绑定 `{{ birthPeriod }}` ＋ `v-if` 门在场，真跑 `birthPeriodLabel(1904)` ⇒ 逐字 `生于清末`',
  [true, true, '生于清末'],
  [
    /data-person-birth-dynasty[^]*?\{\{ birthPeriod \}\}/.test(TPL_SRC),
    (TPL_SRC.match(/v-if="birthPeriod"/g) || []).length === 1,
    birthPeriodLabel(1904)
  ],
  '1904（PR000000101 样本）'
)

check(
  'A5',
  '② 成熟徽标：绑定 `{{ maturePeriod }}` ＋ `v-if` 门在场，真跑 `maturePeriodLabel(1930)` ⇒ `成于` ＋ 同表分期名',
  [true, true, `成于${periodLabel(1930)}`],
  [
    /data-person-mature-period[^]*?\{\{ maturePeriod \}\}/.test(TPL_SRC),
    (TPL_SRC.match(/v-if="maturePeriod"/g) || []).length === 1,
    maturePeriodLabel(1930)
  ],
  '1930（带 mature_year 的行）'
)

const TITLE_EXPR = matureTitleExpr(VIEW_SRC)
check(
  'A6',
  '② `title` 从模板抽出真跑（`matureYearRaw=1930`）⇒ 逐字 `成熟年代 1930`；且取**原始年份**（引 `matureYearRaw`、不引派生 `maturePeriod`）',
  ['成熟年代 1930', true],
  [evalTitle(TITLE_EXPR, '1930').value, TITLE_EXPR.includes('matureYearRaw') && !TITLE_EXPR.includes('maturePeriod')],
  TITLE_EXPR
)

check(
  'A7',
  '② `matureYearRaw` 由 `row.value.mature_year` 原样派生（`String(value)`，字符串年份不改写）',
  [true, true],
  [
    /const matureYearRaw = computed\(\(\) => \{[\s\S]{0,200}?row\.value \? row\.value\.mature_year : null/.test(VIEW_SRC),
    /return value === null \|\| value === undefined \? '' : String\(value\)/.test(VIEW_SRC)
  ]
)

check(
  'A8',
  '④ 无生年无成熟 ⇒ 三道 `v-if` 门**在场**、两枚分期皆空串 ⇒ 徽标行 `rowRenders:false` ⇒ 三钩子全 0',
  { gates: [true, true, true], empty: ['', ''], rowRenders: false, hooksAtZero: true },
  (() => {
    /* `gates`＝三道门**在源码模板里都在**（结构性）；缺值 ⇒ 真函数返空串 ⇒ 三道 `v-if`
       求值全假 ⇒ `person__periods` 整行不渲染 ⇒ 三个钩子 DOM 0（`rowRenders:false`）。 */
    const gates = [
      TPL_SRC.includes('v-if="birthPeriod || maturePeriod"'),
      (TPL_SRC.match(/v-if="birthPeriod"/g) || []).length === 1,
      (TPL_SRC.match(/v-if="maturePeriod"/g) || []).length === 1
    ]
    const empty = [birthPeriodLabel(null), maturePeriodLabel(null)]
    const rowRenders = empty.some((v) => v !== '')
    return {
      gates,
      empty,
      rowRenders,
      hooksAtZero: gates.every(Boolean) && !rowRenders && empty.every((v) => v === '')
    }
  })(),
  'birth_year=null, mature_year=null'
)

check(
  'A8b',
  '负对照：内存删掉 `person__periods` 的 `v-if` ⇒ 「三道门在场」判据由真翻假（读真源、不写被测件）',
  { original: true, mutated: false },
  (() => {
    const judge = (src) => src.includes('v-if="birthPeriod || maturePeriod"')
    return { original: judge(TPL_SRC), mutated: judge(TPL_SRC.replace(' v-if="birthPeriod || maturePeriod"', '')) }
  })()
)

check(
  'A9',
  '③ 「朝代」整项退场：`<dt>朝代</dt>` 0 处、`[data-person-dynasty]` 在详情页源里 0 处（DOM 0 的静态等价）',
  [0, 0],
  [
    (TPL_SRC.match(/<dt>朝代<\/dt>/g) || []).length,
    (TPL_SRC.match(/data-person-dynasty/g) || []).length
  ]
)

check(
  'A10',
  '页首事实项只剩两 `<dt>`（CBDB 編號 / 印人編號，源序）；「姓 / 名」**已移入属性区第一行**（标签各恰 1 处、第一行 `v-if` 门含 family / given）',
  [['<dt>CBDB 編號</dt>', '<dt>印人編號</dt>'], 1, 1, true],
  [
    dts,
    (TPL_SRC.match(/<span class="person__attr-label">姓<\/span>/g) || []).length,
    (TPL_SRC.match(/<span class="person__attr-label">名<\/span>/g) || []).length,
    /v-if="person\.family \|\| person\.given \|\| person\.courtesy \|\| person\.courtesyAlts\.length"/.test(TPL_SRC)
  ]
)

check(
  'A10b',
  '`person__facts` 两个编号项皆缺 ⇒ 整个 `dl` 不渲染（门覆盖 cbdbId / code 两键；姓 / 名已移出页首 ⇒ 门不再含 family / given）',
  [true, true],
  [
    TPL_SRC.includes('<dl v-if="person.cbdbId || person.code" class="person__facts">'),
    !TPL_SRC.includes('<dl v-if="person.family')
  ]
)

check(
  'A11',
  '⑤ 负对照：内存把 `title` 改成不带年份 / 改成别字 ⇒ **受控求值**后由真翻假（判红、不 crash）',
  { original: true, mutatedNoYear: false, mutatedTypo: false },
  (() => {
    const judge = (src) => {
      const r = evalTitle(matureTitleExpr(src), '1930')
      return r.ok && r.value === '成熟年代 1930'
    }
    return {
      original: judge(TPL_SRC),
      /* ① 抹掉年份插值 ⇒ 只剩「成熟年代」⇒ 与期望不等 ⇒ 红（不抛错）。 */
      mutatedNoYear: judge(TPL_SRC.replace(TITLE_EXPR, '`成熟年代`')),
      /* ② 「年代」改「年份」的别字 ⇒ 文案不等 ⇒ 红。 */
      mutatedTypo: judge(TPL_SRC.replace(TITLE_EXPR, '`成熟年份 ${matureYearRaw}`'))
    }
  })(),
  TITLE_EXPR
)

check(
  'A12',
  '样式：`person__periods` 一行 flex（`gap` / `margin-top` 走 token）、徽标 `.person__period-badge` 单段、带 `title` 的徽标 `cursor: help`',
  [1, 1, 1],
  [
    (VIEW_SRC.match(/^\.person__periods \{/gm) || []).length,
    (VIEW_SRC.match(/^\.person__period-badge \{/gm) || []).length,
    (VIEW_SRC.match(/cursor: help/g) || []).length
  ]
)

check(
  'A13',
  '徽标样式零新色值（只引既有 token）且 `person__periods` 的 `gap` ＝ `var(--s-2)`、`margin-top` ＝ `var(--s-3)`',
  true,
  (() => {
    const badge = VIEW_SRC.match(/\.person__period-badge \{[^}]*\}/)
    const row = VIEW_SRC.match(/\.person__periods \{[^}]*\}/)
    if (!badge || !row) return false
    const hexish = (badge[0].match(/#[0-9a-fA-F]{3,8}|rgba?\(/g) || []).length
    return hexish === 0 && /var\(--c-line\)/.test(badge[0]) && /gap: var\(--s-2\)/.test(row[0]) && /margin-top: var\(--s-3\)/.test(row[0])
  })()
)

/* ===========================================================================
   B · 姓名拆分「姓 / 名」（追加单）
   =========================================================================== */
section('B', '属性区第一行「姓 / 名」（原页首）：钩子 / 取值链繁体优先 / 不硬拆 name / 投影两键 / 两条负对照')

const FAMILY_HOOK = 'data-person-family'
const GIVEN_HOOK = 'data-person-given'

check('B1', '钩子 `data-person-family` / `data-person-given` 各恰 1 处', [1, 1], [
  (TPL_SRC.match(new RegExp(FAMILY_HOOK, 'g')) || []).length,
  (TPL_SRC.match(new RegExp(GIVEN_HOOK, 'g')) || []).length
])

check(
  'B2',
  '取值链单点在 `personCards.js`（两个 `export function` 各 1 处）且视图各调 1 次、import 里两人都在',
  [1, 1, 1, 1],
  [
    (CARDS_SRC.match(/export function personFamilyNameOf\(/g) || []).length,
    (CARDS_SRC.match(/export function personGivenNameOf\(/g) || []).length,
    (VIEW_SRC.match(/personFamilyNameOf\(item\)/g) || []).length,
    (VIEW_SRC.match(/personGivenNameOf\(item\)/g) || []).length
  ]
)

check(
  'B3',
  '繁体面优先：给定 `family_name:"陈"` ＋ `family_name_cht:"陳"` ⇒ 「姓」显示 `陳`（真函数直跑）',
  '陳',
  personCards.personFamilyNameOf({ family_name: '陈', family_name_cht: '陳' }),
  '{family_name:"陈", family_name_cht:"陳"}'
)

check(
  'B4',
  '负对照①：内存把取值链改成**简体优先** ⇒ 探针由真翻假（真函数体源码直跑，不写被测件）',
  { original: '陳', mutated: '陈' },
  (() => {
    const bodyOf = (src) => {
      const m = /export function personFamilyNameOf\(row\) \{([\s\S]*?)\n\}/.exec(src)
      return m ? m[1] : ''
    }
    const run = (src, row) => new Function('textOf', 'row', bodyOf(src))(cardTextOf, row)
    const row = { family_name: '陈', family_name_cht: '陳' }
    const mutated = CARDS_SRC.replace(
      'textOf(src.family_name_cht) || textOf(src.family_name)',
      'textOf(src.family_name) || textOf(src.family_name_cht)'
    )
    return { original: run(CARDS_SRC, row), mutated: run(mutated, row) }
  })()
)

check(
  'B5',
  '不硬拆 `name`：只有 `name:"潘磊"`（无 family/given 两键）⇒ 姓 / 名都得空串 ⇒ 两项都不渲染',
  ['', ''],
  [personCards.personFamilyNameOf({ name: '潘磊' }), personCards.personGivenNameOf({ name: '潘磊' })],
  '{name:"潘磊"}'
)

check(
  'B6',
  '负对照②：内存把取值链接成 `name` 硬拆 ⇒ 探针由真翻假（空串翻成按字切的首字）',
  { original: ['', ''], mutated: ['潘', '磊'] },
  (() => {
    const bodyOf = (src, name) => {
      const m = new RegExp(`export function ${name}\\(row\\) \\{([\\s\\S]*?)\\n\\}`).exec(src)
      return m ? m[1] : ''
    }
    const run = (src, fn, row) => new Function('textOf', 'row', bodyOf(src, fn))(cardTextOf, row)
    const row = { name: '潘磊' }
    const mutated = CARDS_SRC
      .replace('textOf(src.family_name_cht) || textOf(src.family_name)', 'textOf(src.name).slice(0, 1)')
      .replace('textOf(src.given_name_cht) || textOf(src.given_name)', 'textOf(src.name).slice(1)')
    return {
      original: [run(CARDS_SRC, 'personFamilyNameOf', row), run(CARDS_SRC, 'personGivenNameOf', row)],
      mutated: [run(mutated, 'personFamilyNameOf', row), run(mutated, 'personGivenNameOf', row)]
    }
  })()
)

check(
  'B7',
  '缺值 ⇒ 整項不渲染：真函数空行返空串，模板两道 `v-if` 门在场（不显空值、不显「—」）',
  ['', '', true, true],
  [
    personCards.personFamilyNameOf({}),
    personCards.personGivenNameOf({}),
    (TPL_SRC.match(/v-if="person\.family"/g) || []).length === 1,
    (TPL_SRC.match(/v-if="person\.given"/g) || []).length === 1
  ],
  '{}'
)

check(
  'B8',
  '详情投影透传繁体姓名面：`normalizePersonDetail` 与 `localPersonDetailOf` 两处都带 `family_name_cht` / `given_name_cht`',
  [true, true],
  [
    /family_name_cht: familyCht,\s*\n\s*given_name_cht: givenCht,/.test(CARDS_SRC),
    /family_name_cht: row && row\.family_name_cht,\s*\n\s*given_name_cht: row && row\.given_name_cht,/.test(CARDS_SRC)
  ]
)

check(
  'B9',
  '取值链顺序静态钉住：两个函数体里 `*_cht` 回退项都排在简体项**之前**（繁体优先）',
  [true, true],
  [
    /textOf\(src\.family_name_cht\) \|\| textOf\(src\.family_name\)/.test(CARDS_SRC),
    /textOf\(src\.given_name_cht\) \|\| textOf\(src\.given_name\)/.test(CARDS_SRC)
  ]
)

/* ===========================================================================
   C · 页首姓名：通称 `renowned_name` 有值 ⇒ 双 span（通称在前）／无值 ⇒ 零命中
   （本单追加；A/B 无 h1 结构断言 ⇒ 这里一并把 `h1` 恰一钉住）
   =========================================================================== */
section('C', '页首 h1 姓名：有通称双 span（通称在前）／无通称零命中 ＋ 全页恰 1 个 h1')

/* h1 整块（含开闭标签；注释在它之前 ⇒ 不掺进结构计数）。 */
const H1_SRC = (() => {
  const start = TPL_SRC.indexOf('<h1')
  const end = TPL_SRC.indexOf('</h1>', start)
  return start === -1 || end === -1 ? '' : TPL_SRC.slice(start, end + '</h1>'.length)
})()

/** **无值分支的静态等价渲染**：把 `v-if="person.renownedName"` 门控的那一枚 span 抠掉
 *  （只吃单行、只吃本仓这一处写法 ⇒ 写法一改就抠不掉、判红，不会静默绿）。 */
const renderNoRenowned = (src) =>
  src.replace(/^[ \t]*<span v-if="person\.renownedName"[^\n]*<\/span>[ \t]*\n?/gm, '')

check(
  'C1',
  '有通称 ⇒ h1 内**双 span** 且 `data-person-renowned` 在前（`v-if="person.renownedName"` 门 ＋ `{{ person.renownedName }}` 绑定）、`data-person-name` 在后且内容 ＝ `{{ person.name }}`；取值单点（视图 VM 恰 1 行 `textOf(item.renowned_name)`、h1 块零 snake 键）；全页恰 1 个 h1',
  { spanCount: 2, renownedFirst: true, gate: true, nameBinding: true, vmSource: 1, snakeInH1: false, h1Count: 1 },
  (() => {
    const spans = H1_SRC.match(/<span[\s\S]*?<\/span>/g) || []
    const idxR = H1_SRC.indexOf('data-person-renowned')
    const idxN = H1_SRC.indexOf('data-person-name')
    return {
      spanCount: spans.length,
      renownedFirst: idxR > -1 && idxN > -1 && idxR < idxN,
      gate:
        (H1_SRC.match(/<span v-if="person\.renownedName" data-person-renowned>\{\{ person\.renownedName \}\}<\/span>/g) ||
          []).length === 1,
      nameBinding:
        spans.length === 2 && spans[1].includes('data-person-name') && spans[1].includes('{{ person.name }}'),
      /* 取值单点：VM 恰 1 行；h1 块只读 camelCase 面、零第二套 snake 取名链。 */
      vmSource: (VIEW_SRC.match(/renownedName: textOf\(item\.renowned_name\),/g) || []).length,
      snakeInH1: H1_SRC.includes('renowned_name'),
      h1Count: (TPL_SRC.match(/<h1/g) || []).length
    }
  })()
)

check(
  'C2',
  '无通称 ⇒ 静态渲染后 `data-person-renowned` **零命中**、`data-person-name` 恰 1（内容 ＝ `{{ person.name }}`）、h1 仍恰 1；负对照：内存删掉 `v-if` 门 ⇒ 零命中判据由真翻假',
  { renowned: 0, name: 1, h1Count: 1, nameBinding: true, mutatedRenowned: 1 },
  (() => {
    const rendered = renderNoRenowned(H1_SRC)
    const spans = rendered.match(/<span[\s\S]*?<\/span>/g) || []
    const mutated = renderNoRenowned(H1_SRC.replace(' v-if="person.renownedName"', ''))
    return {
      renowned: (rendered.match(/data-person-renowned/g) || []).length,
      name: (rendered.match(/data-person-name/g) || []).length,
      h1Count: (rendered.match(/<h1/g) || []).length,
      nameBinding: spans.length === 1 && spans[0].includes('{{ person.name }}'),
      mutatedRenowned: (mutated.match(/data-person-renowned/g) || []).length
    }
  })()
)

/* --------------------------------------------------------------------- 汇总 */
const summary = { total, passed, failed: total - passed, failed_ids: failedIds }
console.log(
  JSON.stringify({
    script: 'verify-person-header',
    summary,
    note: '离线：视图 / personCards 静态接线 ＋ 真函数直跑（periodFromYear / personFamilyNameOf）；零网络、零库、零浏览器。'
  })
)
process.exit(failedIds.length > 0 ? 1 : 0)
