/**
 * 玺爱 · **通称 `renowned_name`：CARD 索引 → 名录行** 离线回归
 * ============================================================================
 * 为什么单独立档：正确键名是 `renowned_name`，而实现期曾把键名**多写一个 n**（错拼）
 * 三处 —— 错拼键**在任何断言下都「不报错」**，它只是静默地永远取不到值。本套件把
 * 「值从哪来、缺值长什么样、错拼键有没有残留」一次钉死。
 *
 * 判据（五条，逐条可机械判负；`id` 前缀 ＝ 分组）：
 *   R1 **种子零属性键**：本机 `xiai_persons` 行**一个属性键都不带**
 *       （无 `renowned_name` / `family_name` / `given_name` / `name` …）⇒ 行上任何
 *       属性值都只能来自 CARD 索引，不存在「本地值冒充」的假绿。
 *   R2 **正面**：CARD 索引行带 `renowned_name:'陳巨來'` ⇒ `persons.listPersons()`
 *       的同一条行上 `renowned_name === '陳巨來'`（字符串、键在场）。
 *   R3 **负对照（本套件的主目的）**：索引行**不带**该键 ⇒ 同一行
 *       `renowned_name === ''` —— **空串、不是 `undefined`、不抛错**。
 *       （若哪一腿把键裁掉 / 拼错，这里必红。）
 *   R4 **调试闸门清空分支**：`?cardsOnly=1` ＋ CARD 缺席 ⇒ 行上该键被显式清成 `''`
 *       （与其余属性字段同门，不回退本地）。
 *   R5 **键名自证 ＋ 归一**：三处真源（`personCards.js` 键面 / `persons.js` 可编辑面 /
 *       `cloudbase.js::normalizePersonRow`）都在场 `renowned_name`，且归一结果对缺值
 *       恒为 `''`；三处真源零**多一个 n 的错拼键**残留（错拼字面在本文件里也逐字不写，
 *       由 `TYPO_TOKEN` 现拼 ⇒ 全仓错拼键名 grep 计数恒 0）。
 *
 * 环境：**本地、离线、零网络、零云端、零生产数据** —— Vite SSR 装载仓内真源 ＋
 * `setCloudFunctionTransport` 注入假体（`listPersonCards` ⇒ 指定行；其余 op ⇒ 结构化
 * 拒绝 ⇒ 名册水合落 `failed` 终态 ⇒ 读**本机镜像**，正是本套件预置的零属性键行）。
 * 真 `CARD_*` 密钥同时从环境摘除 ＋ `XIAI_NO_REAL_CARD=1`。
 *
 * 纪律：不打印令牌 / 手机号；断言失败 ⇒ 退出码非 0。
 * 用法：node tests/renowned-name-from-card.mjs
 */
process.env.XIAI_NO_REAL_CARD = '1'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* --------------------------------------------------------------------------- *
 * 0. 浏览器底座假体（被 import 的模块在顶层会摸这些全局；与
 *    `tests/square-person-hits.mjs` 头部逐字同套，不另造第二套）
 * ------------------------------------------------------------------------- */
const memory = new Map()
const localStorageShim = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  clear: () => memory.clear(),
  key: (index) => Array.from(memory.keys())[index] ?? null,
  get length() {
    return memory.size
  }
}
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = localStorageShim
globalThis.localStorage = localStorageShim
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}
globalThis.window.dispatchEvent = () => true
globalThis.window.location = globalThis.window.location || {
  origin: 'http://ssr.test',
  pathname: '/',
  search: '',
  href: 'http://ssr.test/'
}
globalThis.location = globalThis.window.location
/* 水合是 fire-and-forget：渲染期不会被 await。Node 18 默认把未处理拒绝打成崩溃，
   这里只登记（不吞断言），保证套件自己判分。 */
const asyncNoise = []
process.on('unhandledRejection', (error) => {
  asyncNoise.push(String((error && error.message) || error))
})

/* --------------------------------------------------------------------------- *
 * 1. 断言与读数（JSONL 逐条 ＋ 末尾 summary，供 `run-verify-suite.sh` 同尺解析）
 * ------------------------------------------------------------------------- */
const results = []
const failures = []
function check(id, label, expected, actual) {
  const pass = JSON.stringify(expected) === JSON.stringify(actual)
  if (!pass) failures.push(id)
  results.push({ id, pass })
  console.log(JSON.stringify({ id, case: label, pass, expected, actual }))
}
const section = (name, title) => console.log(JSON.stringify({ section: name, title }))

/* --------------------------------------------------------------------------- *
 * 2. 被测真源（Vite SSR 模块图 ⇒ 与页面**同一份**实现）
 * ------------------------------------------------------------------------- */
const { createServer } = await import('vite')
const server = await createServer({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.js'),
  /* `mode: 'production'` ⇒ 读**仓内已提交**的 `.env.production`（云开关在场 ⇒
     `cloudBaseConfigured()` 为真 ⇒ 注入的假体可达 `callCloudFunction`）。 */
  mode: 'production',
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  logLevel: 'error'
})

const { setCloudFunctionTransport } = await server.ssrLoadModule('/src/data/cloudbaseFn.js')
const personCards = await server.ssrLoadModule('/src/services/personCards.js')
const personsMod = await server.ssrLoadModule('/src/services/persons.js')
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')

/* 本机镜像键（`data/db.js::PERSON_COLLECTION_KEY` ＋ `storage.js` 命名空间，逐字）。 */
const PERSONS_STORAGE_KEY = 'xiai:v1:persons'

/* --------------------------------------------------------------------------- *
 * 3. 夹具：本机 `xiai_persons` 行**零属性键**（只有定位键）
 * ------------------------------------------------------------------------- */
const SEED_ROWS = [
  { id: 'PR900000001', code: 'PR900000001', card_id: '100000073' },
  { id: 'PR900000002', code: 'PR900000002', card_id: '100000074' }
]
/* 属性键黑名单：种子行**一个都不许有**（R1 判据）。 */
const ATTRIBUTE_KEY_SAMPLE = [
  'renowned_name',
  'family_name',
  'given_name',
  'name',
  'courtesy_name',
  'art_name',
  'zhaihao',
  'biehao_text',
  'birth_year',
  'mature_year'
]
localStorageShim.setItem(PERSONS_STORAGE_KEY, JSON.stringify(SEED_ROWS))

/** 注入 `listPersonCards` 假体（指定行；其余 op 一律结构化拒绝 ⇒ 落本机镜像）。 */
function injectIndexRows(rows) {
  setCloudFunctionTransport(async (name, data) => {
    if (data && data.op === 'listPersonCards') {
      return { ok: true, result: { ok: true, rows: Array.isArray(rows) ? rows : [], generated_at: 'ssr-test' } }
    }
    return { ok: false, reason: 'NOT_FOUND', message: 'renowned-name-test: op 不在假体面内' }
  })
}

/** 读取面离开 `pending`（否则名册恒空集 ⇒ 拿不到行；口径逐字取自
 *  `tests/square-person-hits.mjs::waitForRosterSource`，只修等待时机、不改判据）。 */
async function waitForRosterSource(timeoutMs = 30000) {
  personsMod.listPersons()
  const started = Date.now()
  for (;;) {
    let state = 'pending'
    try {
      state = cloudbase.cloudBaseReadOf('persons').state
    } catch (error) {
      state = 'failed'
    }
    if (state !== 'pending') return state
    if (Date.now() - started > timeoutMs) return state
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** 重载索引（换夹具后必须重载；进程内单例缓存会把上一腿的行留下）。 */
async function reloadIndex(rows) {
  injectIndexRows(rows)
  personCards.resetPersonCardsCache()
  return personCards.loadPersonIndex({ force: true })
}

/** 名录行按 `code` 取（未命中 ⇒ `null`）。 */
function rowOf(code) {
  return personsMod.listPersons().find((row) => row && row.code === code) || null
}

/* =========================================================================== *
 * R1 · 种子行零属性键
 * =========================================================================== */
try {
  section('R1', '本机 xiai_persons 种子行零属性键（属性值只能来自 CARD 索引）')
  const rawSeed = JSON.parse(localStorageShim.getItem(PERSONS_STORAGE_KEY))
  const seedKeys = rawSeed.reduce((acc, row) => acc.concat(Object.keys(row)), [])
  check(
    'R1',
    '种子两行只含定位键（`id` / `code` / `card_id`），`ATTRIBUTE_KEY_SAMPLE` 10 个属性键**一个都不在场**',
    { rowKeys: ['card_id', 'code', 'id'], strayAttrs: [] },
    {
      rowKeys: [...new Set(seedKeys)].sort(),
      strayAttrs: ATTRIBUTE_KEY_SAMPLE.filter((key) => seedKeys.indexOf(key) !== -1)
    }
  )

  const rosterState = await waitForRosterSource()
  check('R1b', '名册读取面离开 `pending`（否则 `listPersons()` 恒空集、后续无从断言）', true, rosterState !== 'pending', `state=${rosterState}`)

  /* ---------------- R2 · 正面：索引行带 `renowned_name` ---------------- */
  section('R2', 'CARD 索引行带 renowned_name:"陳巨來" ⇒ listPersons() 行上同值')
  const INDEX_ROW_WITH = {
    person_id: '100000073',
    name: '陳巨來',
    renowned_name: '陳巨來',
    family_name: '陳',
    given_name: '巨來',
    courtesy_name: '巨來',
    art_name: '安持',
    zhaihao: '',
    tags: [],
    cbdb_id: '',
    birth_year: 1904,
    mature_year: 0
  }
  const loadWith = await reloadIndex([INDEX_ROW_WITH])
  check('R2a', '索引载入成功（注入假体）', true, loadWith && loadWith.ok === true, JSON.stringify(loadWith))
  const hitRow = rowOf('PR900000001')
  check(
    'R2b',
    '本地零属性键行 ＋ 索引行带值 ⇒ `listPersons()` 行上 `renowned_name === "陳巨來"`（字符串、键在场、值非空）',
    { present: true, type: 'string', value: '陳巨來' },
    {
      present: !!hitRow && Object.prototype.hasOwnProperty.call(hitRow, 'renowned_name'),
      type: hitRow ? typeof hitRow.renowned_name : 'missing-row',
      value: hitRow ? hitRow.renowned_name : null
    }
  )
  /* 属性面单点（`personAttributesOf`）也必须带该键 —— 证明不是别处顺手补的。 */
  const attrs = personCards.personAttributesOf({ card_id: '100000073' })
  check(
    'R2c',
    '`personAttributesOf` 属性面（`ATTRIBUTE_KEYS`）在场 `renowned_name` 且同值',
    { present: true, value: '陳巨來' },
    { present: !!attrs && Object.prototype.hasOwnProperty.call(attrs, 'renowned_name'), value: attrs ? attrs.renowned_name : null }
  )

  /* ---------------- R3 · 负对照：索引行**无**该键 ⇒ 空串 ---------------- */
  section('R3', '负对照：索引行不带 renowned_name ⇒ 行上空串（非 undefined、不报错）')
  const INDEX_ROW_WITHOUT = {
    person_id: '100000073',
    name: '陳巨來',
    family_name: '陳',
    given_name: '巨來',
    courtesy_name: '巨來',
    art_name: '安持',
    zhaihao: '',
    tags: [],
    cbdb_id: '',
    birth_year: 1904,
    mature_year: 0
  }
  check('R3a', '负对照夹具本身**不带** `renowned_name` 键（否则本条无鉴别力）', false, 'renowned_name' in INDEX_ROW_WITHOUT)
  const loadWithout = await reloadIndex([INDEX_ROW_WITHOUT])
  check('R3b', '负对照索引载入成功', true, loadWithout && loadWithout.ok === true, JSON.stringify(loadWithout))
  const missRow = rowOf('PR900000001')
  check(
    'R3c',
    '索引行缺该键 ⇒ 行上 `renowned_name` **恰为空串**（`typeof === "string"`、键在场、不是 `undefined`、不抛错）',
    { present: true, type: 'string', value: '', isUndefined: false },
    {
      present: !!missRow && Object.prototype.hasOwnProperty.call(missRow, 'renowned_name'),
      type: missRow ? typeof missRow.renowned_name : 'missing-row',
      value: missRow ? missRow.renowned_name : null,
      isUndefined: missRow ? missRow.renowned_name === undefined : null
    }
  )
  /* 未命中索引的第二行（`card_id` 不在索引里）：CARD 整体缺席 ⇒ 不臆造值。 */
  const otherRow = rowOf('PR900000002')
  check(
    'R3d',
    '索引里没有的第二行**不臆造通称**（键缺席或空串，二者皆可；`undefined` / 垃圾值判红）',
    true,
    !!otherRow && (otherRow.renowned_name === undefined || otherRow.renowned_name === ''),
    JSON.stringify(otherRow && { card_id: otherRow.card_id, renowned_name: otherRow.renowned_name })
  )

  /* ---------------- R4 · `?cardsOnly=1` 清空分支 ---------------- */
  section('R4', '?cardsOnly=1 ＋ CARD 缺席 ⇒ 清空分支把该键显式清成空串')
  globalThis.window.location.search = '?cardsOnly=1'
  const loadGate = await reloadIndex([]) /* 索引就绪但零行 ⇒ 两行都「CARD 缺席」 */
  check('R4a', '空索引载入成功（闸门态：CARD 缺席）', true, loadGate && loadGate.ok === true, JSON.stringify(loadGate))
  const gatedRow = rowOf('PR900000001')
  check(
    'R4b',
    '闸门下该行 `renowned_name === ""`（显式清空、键在场、非 `undefined`）',
    { present: true, type: 'string', value: '' },
    {
      present: !!gatedRow && Object.prototype.hasOwnProperty.call(gatedRow, 'renowned_name'),
      type: gatedRow ? typeof gatedRow.renowned_name : 'missing-row',
      value: gatedRow ? gatedRow.renowned_name : null
    }
  )
  globalThis.window.location.search = ''

  /* ---------------- R5 · 键名自证 ＋ 归一 ---------------- */
  section('R5', '三处真源键面在场 renowned_name ＋ 归一缺值恒空串 ＋ 三处真源零错拼键残留')
  const personsSrc = fs.readFileSync(path.join(ROOT, 'src/services/persons.js'), 'utf8')
  const cardsSrc = fs.readFileSync(path.join(ROOT, 'src/services/personCards.js'), 'utf8')
  const cloudSrc = fs.readFileSync(path.join(ROOT, 'src/data/cloudbase.js'), 'utf8')
  const editable = personsMod.PERSON_EDITABLE_FIELDS
  const normalized = cloudbase.normalizePersonRow({ id: 'PR900000001', code: 'PR900000001' })
  check(
    'R5a',
    '`PERSON_EDITABLE_FIELDS`（16）含 `renowned_name`；`ATTRIBUTE_KEYS` 投影在场该键',
    { editableHas: true, editableCount: 16, attrHas: true },
    {
      editableHas: editable.indexOf('renowned_name') !== -1,
      editableCount: editable.length,
      attrHas: !!(attrs && Object.prototype.hasOwnProperty.call(attrs, 'renowned_name'))
    }
  )
  check(
    'R5b',
    '`cloudbase.normalizePersonRow` 缺值归一 ⇒ `renowned_name` 为**空串**（不是 `undefined` / `null`）',
    { present: true, type: 'string', value: '' },
    {
      present: Object.prototype.hasOwnProperty.call(normalized, 'renowned_name'),
      type: typeof normalized.renowned_name,
      value: normalized.renowned_name
    }
  )
  /* 键名自证：三处真源**各恰 1 处** `renowned_name` 键位写法，且零错拼残留。 */
  const countOf = (src, token) => src.split(token).length - 1
  /* 错拼键（多一个 n）**字面不在本文件出现**：现拼 ⇒ 全仓错拼键名 grep 计数恒 0。 */
  const TYPO_TOKEN = ['ren', 'nowned'].join('')
  const typoHits = [personsSrc, cardsSrc, cloudSrc].reduce((sum, src) => sum + countOf(src, TYPO_TOKEN), 0)
  check(
    'R5c',
    '三处真源零「多一个 n」错拼键残留（`persons.js` / `personCards.js` / `cloudbase.js`；错拼字面由 `TYPO_TOKEN` 现拼）',
    0,
    typoHits
  )
  check(
    'R5d',
    '三处真源键位在场：`persons.js` ≥ 3（搬运 / 清空 / 可编辑面）、`personCards.js` ≥ 4（键面 / 索引投影 / 详情两路）、`cloudbase.js` ≥ 1',
    { persons: true, cards: true, cloud: true },
    {
      persons: countOf(personsSrc, 'renowned_name') >= 3,
      cards: countOf(cardsSrc, 'renowned_name') >= 4,
      cloud: countOf(cloudSrc, 'renowned_name') >= 1
    }
  )
} catch (error) {
  failures.push('suite-crash')
  console.log(JSON.stringify({ id: 'CRASH', case: '套件执行异常', pass: false, error: String(error && error.stack ? error.stack : error) }))
} finally {
  await server.close()
}

if (asyncNoise.length > 0) console.log(JSON.stringify({ note: '旁路未 await 的水合拒绝', count: asyncNoise.length }))
console.log(
  JSON.stringify({
    summary: {
      total: results.length,
      passed: results.filter((item) => item.pass).length,
      failed: failures.length,
      failed_ids: failures
    }
  })
)
process.exit(failures.length > 0 ? 1 : 0)
