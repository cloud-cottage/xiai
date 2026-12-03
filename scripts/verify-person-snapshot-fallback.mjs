#!/usr/bin/env node
/**
 * 玺爱 · **快照降级套件（S4-A）** —— `xiai_person_snapshots` 只读降级读面
 * ============================================================================
 * **本地、离线、零网络、零云端、零生产数据**：注入式内存假 DB（含快照行夹具）＋
 * **假 CARD**（`scripts/fixtures/fake-card.mjs`，可切失败模式）跑
 * `cloudfunctions/xiai-user-token/index.js` 的**真实入口 `main`** 与
 * `lib/sealCards.js` / `lib/cardApi.js` 的**真实函数体**。
 *
 * 为什么单开一套件：`verify-card-read` 管的是「键面 / 行数 / 缓存」等既有面，
 * 本套件只盯 **S4-A 降级源** 的三条硬口径 ＋ 一条负对照（每条可机械判负）：
 *   S1. **负对照（CARD 正常）**：`listPersonCards` 回包**无 `source` 键**
 *       （更不含 `source:'snapshot'`）、行数 ＝ CARD 行数（不是快照行数）。
 *   S2. **CARD 失败 ⇒ 快照**：回包**追加 `source:'snapshot'`**、行数 ＝ 快照行数、
 *       每行**恰 12 键**（与 CARD 路**逐键同形**：S4-C 索引面 12 → 11 去 `dynasty`、2026-12-03 补 `renowned_name` ⇒ 11 → 12）、
 *       两个年份键在场且值为数字、赵之謙行 `birth_year=1829` / `mature_year=0`（缺值补 `0`）；
 *       **S2c（本单新增）**：快照 `attrs` 即使带 `dynasty`，输出行也**不得含该键**。
 *   S3. **`getPersonCard` CARD 失败 ⇒ 快照**：`source:'snapshot'` ＋ 恰 3 键 ＋
 *       `person` 全字段面（`courtesy_name` / `biography` 在场）。
 *   S4. **快照也缺 ⇒ 不抛**：快照集合为空 ⇒ `listPersonCards` 仍 `ok:true`
 *       ＋ `rows:[]` ＋ `source:'snapshot'`；快照缺该人 ⇒ `getPersonCard`
 *       结构化失败（`ok:false` ＋ `INVALID_VALUE`，恰 3 键）—— 两路都**零抛**。
 *   S5. **只读**：全程 `xiai_person_snapshots` **零写**（快照由
 *       `scripts/snapshot-persons.mjs` 单点落，本函数零写）。
 *
 * 纪律：不打印任何密钥 / 令牌；断言失败 ⇒ 退出码 1。
 * 用法：`env -u CARD_API_KEY node scripts/verify-person-snapshot-fallback.mjs`
 * （套件自带哨兵 `XIAI_NO_REAL_CARD=1` ＋ 假传输 ⇒ 漏注入会当场抛错、零请求。）
 */

/* **测试环境保护哨兵（硬防线）** —— 本套件只跑离线假 CARD：置 `XIAI_NO_REAL_CARD=1`。 */
process.env.XIAI_NO_REAL_CARD = '1'

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* --------------------------------------------------------------------------- 0. 断言骨架 */
const results = []
let failures = 0
const canon = (value) => {
  if (value === undefined) return '"__undefined__"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canon(value[key])}`)
    .join(',')}}`
}
function check(id, testCase, expected, actual) {
  const pass = canon(expected) === canon(actual)
  if (!pass) failures += 1
  results.push({ id, pass })
  console.log(JSON.stringify({ id, case: testCase, pass, expected, actual }))
}
const section = (name, title) => console.log(JSON.stringify({ section: name, title }))
const shapeOf = (value) => Object.keys(value || {}).sort().join(',')

/* --------------------------------------------------------------------------- 1. 环境假体
   （只为让 ESM 真源在本机 Node 下可导入；本套件不读它们）。 */
const memory = new Map()
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  clear: () => memory.clear()
}
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}

/* --------------------------------------------------------------------------- 2. 注入式内存假 DB
   匹配器与本仓既有套件同尺：认等值键 ＋ `command.gt` / `command.in` 哨兵
   （`readOrderedWindow` 主路下发的就是这两种）。 */
function createStore(seedRows) {
  const collections = new Map()
  const stats = { writes: [], reads: 0 }
  const mapOf = (name) => {
    if (!collections.has(name)) collections.set(name, new Map())
    return collections.get(name)
  }
  ;(seedRows || []).forEach((row) => {
    const name = row.__collection
    const copy = Object.assign({}, row)
    delete copy.__collection
    const map = mapOf(name)
    const key = String(copy._id || copy.id || `${name}-${map.size + 1}`)
    map.set(key, Object.assign({ _id: key }, copy))
  })
  const command = {
    gt: (value) => ({ __op: 'gt', value }),
    in: (values) => ({ __op: 'in', values: Array.isArray(values) ? values.slice() : [] })
  }
  const literal = (value) => (value === undefined || value === null ? '' : String(value))
  const matches = (row, match) =>
    Object.keys(match || {}).every((key) => {
      const expected = match[key]
      if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        if (expected.__op === 'gt') return literal(row[key]) > literal(expected.value)
        if (expected.__op === 'in') return expected.values.map((value) => String(value)).indexOf(String(row[key])) !== -1
        return false
      }
      return row[key] === expected
    })
  const provider = () => ({
    command,
    collection(name) {
      const map = mapOf(name)
      const all = () => [...map.values()].map((row) => Object.assign({}, row))
      const hit = (match) => all().filter((row) => matches(row, match))
      return {
        where(match) {
          let limit = 0
          const api = {
            limit(n) {
              limit = Number(n)
              return api
            },
            async get() {
              stats.reads += 1
              const rows = hit(match)
              return { data: limit > 0 ? rows.slice(0, limit) : rows }
            },
            async update(doc) {
              const rows = hit(match)
              rows.forEach((row) => {
                const key = String(row._id || row.id)
                map.set(key, Object.assign({}, map.get(key), doc))
              })
              stats.writes.push({ collection: name, action: 'update', match, count: rows.length })
              return { updated: rows.length }
            }
          }
          return api
        },
        async get() {
          stats.reads += 1
          return { data: all() }
        },
        doc(id) {
          return {
            async get() {
              stats.reads += 1
              const row = map.get(String(id))
              return { data: row ? [Object.assign({}, row)] : [] }
            },
            async set(doc) {
              map.set(String(id), Object.assign({ _id: String(id) }, doc))
              stats.writes.push({ collection: name, action: 'set', id: String(id) })
              return { updated: 1 }
            },
            async remove() {
              map.delete(String(id))
              stats.writes.push({ collection: name, action: 'remove', id: String(id) })
              return { deleted: 1 }
            }
          }
        },
        async add(doc) {
          const id = String(doc && doc._id ? doc._id : `auto-${map.size + 1}`)
          map.set(id, Object.assign({ _id: id }, doc))
          stats.writes.push({ collection: name, action: 'add', id })
          return { id }
        }
      }
    }
  })
  return { stats, provider, rows: (name) => [...mapOf(name).values()].map((row) => Object.assign({}, row)) }
}

/* --------------------------------------------------------------------------- 3. 被测件 ＋ 夹具 */
const ops = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/ops.js'))
const sealCards = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/sealCards.js'))
const fn = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/index.js'))
const cardApi = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/cardApi.js'))
const { createFakeCard, installFakeCard } = await import(path.join(HERE, 'fixtures/fake-card.mjs'))

const ZHAO_CARD_ID = '900000310'
const ZHAO_COURTESY = '撝叔'
const CARD_ONLY_ID = '900000571'

/* CARD 侧 **3 行**（含只在 CARD 的 `錢坫`）—— 与快照行数**故意不同尺** ⇒ 行数即判源。 */
const cardRows = [
  {
    person_id: ZHAO_CARD_ID,
    name: '趙之謙',
    family_name: '趙',
    given_name: '之謙',
    courtesy_name: ZHAO_COURTESY,
    art_name: '悲盦',
    zhaihao: '二金蜨堂',
    birth_year: 1829,
    mature_year: 0,
    dynasty: '清',
    tags: ['清代'],
    cbdb_id: '17696'
  },
  { person_id: '900000001', name: '測甲', family_name: '測', given_name: '甲', courtesy_name: '', art_name: '', zhaihao: '', dynasty: '清', tags: [], cbdb_id: '' },
  {
    person_id: CARD_ONLY_ID,
    name: '錢坫',
    family_name: '錢',
    given_name: '坫',
    courtesy_name: '獻之',
    art_name: '十蘭',
    zhaihao: '篆秋艸堂',
    dynasty: '清',
    tags: [],
    cbdb_id: ''
  }
]

/* 快照侧 **5 行**（行形逐字取 `scripts/snapshot-persons.mjs`：
   `{_id, person_id, attrs, captured_at, source:'card'}`，`attrs` ＝ CARD 行去掉 `person_id`）。
   快照**不含**只在 CARD 的 `錢坫`（离线口径：快照 ＝ 已落盘的属性面镜像）。 */
const SNAPSHOT_ATTRS = [
  {
    /* 赵之謙：`mature_year` **故意缺席** ⇒ 降级路必须补 `0`（与 CARD 路同尺）。 */
    name: '趙之謙',
    family_name: '趙',
    given_name: '之謙',
    courtesy_name: ZHAO_COURTESY,
    art_name: '悲盦',
    zhaihao: '二金蜨堂',
    biehao_text: '冷君\n憨寮',
    zhaihao_alts: ['勇廬'],
    birth_year: 1829,
    death_year: 1884,
    native_place: '浙江會稽人。',
    biography: '趙之謙，字撝叔。',
    dynasty: '清',
    tags: ['清代'],
    cbdb_id: '17696'
  },
  { name: '測甲', family_name: '測', given_name: '甲', courtesy_name: '', art_name: '', zhaihao: '', dynasty: '清', tags: [], cbdb_id: '' },
  { name: '測乙', family_name: '測', given_name: '乙', courtesy_name: '', art_name: '', zhaihao: '', dynasty: '明', tags: [], cbdb_id: '' },
  { name: '測丙', family_name: '測', given_name: '丙', courtesy_name: '', art_name: '', zhaihao: '', dynasty: '宋', tags: [], cbdb_id: '' },
  { name: '測丁', family_name: '測', given_name: '丁', courtesy_name: '', art_name: '', zhaihao: '', dynasty: '漢', tags: [], cbdb_id: '' }
]
const SNAPSHOT_IDS = [ZHAO_CARD_ID, '900000001', '900000002', '900000003', '900000004']
const snapshotRows = SNAPSHOT_ATTRS.map((attrs, index) => ({
  __collection: 'xiai_person_snapshots',
  _id: SNAPSHOT_IDS[index],
  person_id: SNAPSHOT_IDS[index],
  attrs: Object.assign({}, attrs),
  captured_at: '2026-11-30T00:00:00.000Z',
  source: 'card'
}))

const store = createStore(snapshotRows)
ops.setOpsDbProvider(store.provider)
const emptyStore = createStore([])
const fakeCard = installFakeCard(createFakeCard({ persons: cardRows }))

const publicCall = (op, payload) => fn.main({ action: 'public', op, payload })
const TWELVE_KEYS = [
  'art_name',
  'birth_year',
  'cbdb_id',
  'courtesy_name',
  'family_name',
  'given_name',
  'mature_year',
  'name',
  'person_id',
  'renowned_name',
  'tags',
  'zhaihao'
]

/* ===========================================================================
   S1：负对照 —— CARD 正常 ⇒ 无 `source`、行数 ＝ CARD 行数（不是快照行数）
   =========================================================================== */
section('S1', '负对照：CARD 正常 ⇒ 回包无 source、行数走 CARD（3 ≠ 快照 5）')
{
  fakeCard.setMode('ok')
  cardApi.resetCardIndexCache()
  const reply = await publicCall('listPersonCards')
  const rows = Array.isArray(reply.rows) ? reply.rows : []
  check('S1', '`listPersonCards`（CARD 正常）⇒ 回包**恰 4 键**、**无 `source`**（更无 `source:"snapshot"`）、行数 ＝ CARD 3 行', {
    keys: 'count,generated_at,ok,rows',
    ok: true,
    hasSource: false,
    count: 3,
    rowCount: 3,
    jsonHasSnapshot: false
  }, {
    keys: shapeOf(reply),
    ok: reply.ok,
    hasSource: Object.prototype.hasOwnProperty.call(reply, 'source') && reply.source === 'snapshot',
    count: reply.count,
    rowCount: rows.length,
    jsonHasSnapshot: JSON.stringify(reply).indexOf('"snapshot"') !== -1
  })
}

/* ===========================================================================
   S2：CARD 失败 ⇒ 快照（`source:'snapshot'` ＋ 12 键面完整 ＋ 年份键同尺）
   =========================================================================== */
section('S2', 'CARD 失败 ⇒ source="snapshot"、5 行、每行恰 12 键、年份键为数字')
{
  fakeCard.setMode('abort')
  cardApi.resetCardIndexCache()
  const reply = await publicCall('listPersonCards')
  const rows = Array.isArray(reply.rows) ? reply.rows : []
  const zhao = rows.find((row) => row.person_id === ZHAO_CARD_ID) || null
  check('S2', '`listPersonCards`（CARD 超时）⇒ **`source="snapshot"`**、回包恰 5 键、**5 行 × 恰 12 键**（与 CARD 路逐键同形：S4-C 索引面 12 → 11 去 `dynasty`、2026-12-03 补 `renowned_name` ⇒ 11 → 12）、两个年份键在场且为数字、赵之謙 `birth_year=1829` / `mature_year=0`（快照缺键补 `0`）', {
    keys: 'count,generated_at,ok,rows,source',
    ok: true,
    source: 'snapshot',
    count: 5,
    rowCount: 5,
    countEqualsRows: true,
    rowShapes: ['art_name,birth_year,cbdb_id,courtesy_name,family_name,given_name,mature_year,name,person_id,renowned_name,tags,zhaihao'],
    rowsWithBothYearKeys: 5,
    yearValuesAllNumbers: true,
    zhaoBirthYear: 1829,
    zhaoMatureYear: 0
  }, {
    keys: shapeOf(reply),
    ok: reply.ok,
    source: reply.source,
    count: reply.count,
    rowCount: rows.length,
    countEqualsRows: reply.count === rows.length,
    rowShapes: [...new Set(rows.map((row) => shapeOf(row)))],
    rowsWithBothYearKeys: rows.filter((row) => typeof row.birth_year === 'number' && typeof row.mature_year === 'number').length,
    yearValuesAllNumbers: rows.every((row) => typeof row.birth_year === 'number' && typeof row.mature_year === 'number'),
    zhaoBirthYear: zhao && zhao.birth_year,
    zhaoMatureYear: zhao && zhao.mature_year
  })
  /* 12 键面**逐字**（不只看个数）：行键集合 ＝ 冻结表集合。 */
  check('S2b', '降级行键面与 `PERSON_CARD_ROW_KEYS` **逐字同集合**（12 键、不多不少）', true,
    rows.every((row) => shapeOf(row) === TWELVE_KEYS.slice().sort().join(',')))
  /* **S2c（S4-C 新增）**：快照 `attrs` 逐字带 `dynasty`（夹具就是生产快照的真实形态 ——
     `snapshot-persons.mjs` 落的是全量属性面、含朝代），但降级输出行**一个都不许透出**。 */
  const zhaoSnapshotAttrs = (snapshotRows.find((row) => row._id === ZHAO_CARD_ID) || { attrs: {} }).attrs
  check('S2c', '快照 `attrs` 即使带 `dynasty`（赵之謙夹具 ＝ `清`，与落盘快照同形）⇒ 降级输出行**不得含该键**（S4-C 索引面 12 → 11；`renowned_name` 补入后行面 12）', {
    attrsHasKey: true,
    attrsValue: '清',
    rowsWithDynastyKey: 0,
    rowKeyCount: 12
  }, {
    attrsHasKey: Object.prototype.hasOwnProperty.call(zhaoSnapshotAttrs, 'dynasty'),
    attrsValue: zhaoSnapshotAttrs.dynasty,
    rowsWithDynastyKey: rows.filter((row) => Object.prototype.hasOwnProperty.call(row, 'dynasty')).length,
    rowKeyCount: rows.length > 0 ? Object.keys(rows[0]).length : -1
  })
}

/* ===========================================================================
   S3：`getPersonCard` CARD 失败 ⇒ 快照单人面（恰 3 键）
   =========================================================================== */
section('S3', 'getPersonCard：CARD 失败 ⇒ source="snapshot"、恰 3 键、全字段面在场')
{
  fakeCard.setMode('down')
  cardApi.resetCardIndexCache()
  const reply = await publicCall('getPersonCard', { person_id: ZHAO_CARD_ID })
  check('S3', '`getPersonCard`（CARD 不可用）⇒ **`source="snapshot"`**、恰 3 键、`person` 取快照全字段面（`courtesy_name="撝叔"`、`biography` 在场、`person_id` 九位号）', {
    keys: 'ok,person,source',
    ok: true,
    source: 'snapshot',
    personId: ZHAO_CARD_ID,
    courtesy: ZHAO_COURTESY,
    hasBiography: true
  }, {
    keys: shapeOf(reply),
    ok: reply.ok,
    source: reply.source,
    personId: reply.person && reply.person.person_id,
    courtesy: reply.person && reply.person.courtesy_name,
    hasBiography: Boolean(reply.person && reply.person.biography)
  })
  fakeCard.setMode('ok')
  cardApi.resetCardIndexCache()
}

/* ===========================================================================
   S4：快照也缺 ⇒ **不抛**（空集合 ＋ 缺人两形态）
   =========================================================================== */
section('S4', '快照也缺 ⇒ 不抛：空快照回空集、缺人回结构化失败')
{
  /* ① 快照集合**整空**（≈ 生产里集合还没建）：`listPersonCards` 仍 `ok:true`。 */
  ops.setOpsDbProvider(emptyStore.provider)
  cardApi.resetCardIndexCache()
  fakeCard.setMode('abort')
  let listReply = null
  let listThrew = false
  try {
    listReply = await publicCall('listPersonCards')
  } catch (error) {
    listThrew = true
  }
  check('S4', '快照集合为空 ＋ CARD 失败 ⇒ `listPersonCards` **不抛**：`ok:true` ＋ `rows:[]` ＋ `source="snapshot"`（不回空数组冒充 CARD、也不 500）', {
    threw: false,
    keys: 'count,generated_at,ok,rows,source',
    ok: true,
    source: 'snapshot',
    count: 0,
    rowCount: 0
  }, {
    threw: listThrew,
    keys: listReply ? shapeOf(listReply) : '',
    ok: listReply && listReply.ok,
    source: listReply && listReply.source,
    count: listReply && listReply.count,
    rowCount: listReply && Array.isArray(listReply.rows) ? listReply.rows.length : -1
  })

  /* ② 快照**缺该人**（集合非空、`_id` 不命中）：`getPersonCard` 结构化失败、恰 3 键、零抛。 */
  const missReply = await (async () => {
    try {
      return { threw: false, reply: await publicCall('getPersonCard', { person_id: '900000999' }) }
    } catch (error) {
      return { threw: true, reply: null }
    }
  })()
  check('S4b', '快照缺该人（CARD 亦不可用）⇒ `getPersonCard` **不抛**：`ok:false` ＋ `INVALID_VALUE`（冻结 reason 表无 `NOT_FOUND`）＋ 恰 3 键', {
    threw: false,
    ok: false,
    reason: 'INVALID_VALUE',
    keys: 'message,ok,reason'
  }, {
    threw: missReply.threw,
    ok: missReply.reply && missReply.reply.ok,
    reason: missReply.reply && missReply.reply.reason,
    keys: missReply.reply ? shapeOf(missReply.reply) : ''
  })

  /* ③ 负对照（本组的反面）：**CARD 恢复** ⇒ 同一空快照下回 CARD 结果（无 `source`）。 */
  ops.setOpsDbProvider(store.provider)
  fakeCard.setMode('ok')
  cardApi.resetCardIndexCache()
  const recovered = await publicCall('listPersonCards')
  check('S4c', '负对照：CARD 恢复 ⇒ 空快照不影响主路 —— 回 CARD 3 行、**无 `source`**', {
    ok: true,
    count: 3,
    hasSource: false
  }, {
    ok: recovered.ok,
    count: recovered.count,
    hasSource: Object.prototype.hasOwnProperty.call(recovered, 'source')
  })
}

/* ===========================================================================
   S5：只读 —— 全程 `xiai_person_snapshots` 零写（快照只由快照脚本单点落）
   =========================================================================== */
section('S5', '只读：全程对 xiai_person_snapshots 零写')
check('S5', '降级读面**零写**（快照写点唯一在 `scripts/snapshot-persons.mjs`）', 0, store.stats.writes.length)

/* --------------------------------------------------------------------------- 收尾 */
fakeCard.setMode('ok')
console.log(JSON.stringify({ summary: { total: results.length, passed: results.length - failures, failed: failures, failed_ids: results.filter((r) => !r.pass).map((r) => r.id) } }))
process.exit(failures === 0 ? 0 : 1)
