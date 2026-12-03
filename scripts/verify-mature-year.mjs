/**
 * 玺爱 · **成熟年代（`mature_year`）三通道扩键离线自检**
 * ============================================================================
 * **本地、离线、零网络、零生产读写**：注入**假 DB**（内存行 ＋ 写计数 ＋ 时间线）与
 * **假 CARD transport**（记录每次请求体），直接驱动两个云函数的真实模块
 * （`xiai-user-token/lib/ops.js` ＋ `cardApi.js`、`xiai-admin-token/lib/ops.js` ＋
 * `lib/cardPersonWrite.js`）。**不 require 任何 SDK、不发任何请求**。
 *
 * 判据（id 前缀 ＝ 分段）：
 *   S  **静态键面**：提案封闭键面 **18 → 19**、管理员编辑封闭键面 **16 可写字段**（允许键 17）、
 *      `CARD_WRITABLE_FIELDS`（17 → 18，紧貼 `birth_year`：**S4-C** 移出 `dynasty` ＋ 补镜像两键 `*_cht`
 *      ＋ 2026-12-03 补 `renowned_name`）与 `cardFieldsOf`
 *      投影**都含** `mature_year`；`personCardInputOf` 属性面含它；admin 侧 CARD 客户端
 *      **零集合句柄 / 零域名字面 / 零日志**；**字段映射表 `XIAI_TO_CARD_FIELDS` 覆盖 xiai
 *      全部 16 个可写键**（**零例外**：姓名四键入、`renowned_name` 补入；`name` / `name_cht` / `dynasty` 出）
 *      且 16 个直映目标**全在**镜像 `CARD_WRITABLE_FIELDS` 内（`S12` / `S13`）。
 *   A  **管理员编辑先 CARD 后本地**：CARD 请求在本地写**之前**（时间线首项 ＝ `card`）、
 *      `source='xiai-admin-edit'`、CARD 成功后本地 `persist` 落 `mature_year`。
 *   B  **CARD 失败 ⇒ 整单拒、零本地写**：上游 `ok:false` / 网络抛错 / 密钥缺失（`CONFIG_MISSING`）
 *      / 本地行无 `card_id`（`INVALID_ARG`）四支**全部**结构化拒绝 ＋ `plan` 缺席 ＋ 本地写计数 0；
 *      **不回退成「只写本地」**。
 *   C  **全字段推广（本单）**：载荷改 **3 个可映射属性**（含 `mature_year`）⇒ CARD 写面恰收
 *      **3 键** ＋ 本地 plan 恰落 **1 键 `updated_at`**（先 CARD 后本地、属性不落本地）；
 *      **退场键 `name` / `name_cht` ⇒ `INVALID_FIELD` 整单拒**（原「`name_cht` 例外」分支作废）；
 *      只清空 ⇒ CARD 收 `clear` 1 次调用；无实质变化 ⇒ **零 CARD 调用**；
 *      无 `card_id` ＋ 可映射字段 ⇒ `INVALID_ARG` 整单拒（与 `mature_year` 既有行为一致）。
 *   D  **提案通道值域**：整数（数 / 串）⇒ 归一成整数落提案行；小数 / 非数 / 布尔 ⇒
 *      `INVALID_VALUE` ＋ 零写入；空串 / 缺键 ⇒ `null`。
 *   E  **采纳路**：提案行的 `mature_year` 经 `personCardInputOf` ⇒ `cardFieldsOf` ⇒ CARD
 *      `upsertPerson.fields.mature_year`（**先 CARD、后本地**）；本地正式行**不带**该键（属性只在 CARD）。
 *   F  **测试环境保护哨兵**：`XIAI_NO_REAL_CARD=1` 而未注入 transport ⇒ `cardPersonWrite`
 *      **当场抛 `TEST_GUARD`、零请求**；本进程 `globalThis.fetch` 被替换成「一调用即抛」的阻断器，
 *      全程真网调用计数恒 0。
 *
 * 纪律：**不打印任何密钥 / 令牌原文**；断言失败 ⇒ 退出码 1。
 */
/* **测试环境保护哨兵（硬防线）**：本套件只跑离线假 CARD：置 `XIAI_NO_REAL_CARD=1`。 */
process.env.XIAI_NO_REAL_CARD = '1'
/* 会话权威显式关掉（本套件一律走令牌路身份，不依赖宿主 shell 开关态）。 */
process.env.XIAI_SESSION_AUTHORITY = 'off'
/* 真密钥先从本进程摘掉（与 `run-verify-suite.sh` 的 `env -u` 同尺）。 */
delete process.env.CARD_API_KEY
delete process.env.CARD_API_URL

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const USER_FN = path.join(ROOT, 'cloudfunctions/xiai-user-token')
const ADMIN_FN = path.join(ROOT, 'cloudfunctions/xiai-admin-token')

/* --------------------------------------------------------------------------- 0. 断言骨架 */
let total = 0
let passed = 0
const failedIds = []
function canon(value) {
  if (value === undefined) return '"__undefined__"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canon(value[key])}`).join(',')}}`
}
function check(id, testCase, expected, actual) {
  total += 1
  const pass = canon(expected) === canon(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  console.log(JSON.stringify({ id, case: testCase, pass, expected, actual }))
}
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const lineOf = (src, needle) => {
  const index = src.indexOf(needle)
  return index === -1 ? -1 : src.slice(0, index).split('\n').length
}

/* --------------------------------------------------------------------------- 1. 真网阻断器
   把 `globalThis.fetch` 换成「一调用即抛」的哨兵：任何漏注入的真网路径都会当场炸红，
   并计入 `REAL_FETCH_CALLS`（收尾断言恒 0）。 */
let REAL_FETCH_CALLS = 0
globalThis.fetch = async () => {
  REAL_FETCH_CALLS += 1
  throw new Error('real-network-blocked-by-verify-mature-year')
}

/* --------------------------------------------------------------------------- 2. 加载被测件 */
const adminOps = require(path.join(ADMIN_FN, 'lib/ops.js'))
const adminConfig = require(path.join(ADMIN_FN, 'lib/config.js'))
const cardPersonWrite = require(path.join(ADMIN_FN, 'lib/cardPersonWrite.js'))
const userOps = require(path.join(USER_FN, 'lib/ops.js'))
const cardApi = require(path.join(USER_FN, 'lib/cardApi.js'))

const adminSrc = read('cloudfunctions/xiai-admin-token/lib/ops.js')
const cardWriteSrc = read('cloudfunctions/xiai-admin-token/lib/cardPersonWrite.js')
const userSrc = read('cloudfunctions/xiai-user-token/lib/ops.js')
const cardApiSrc = read('cloudfunctions/xiai-user-token/lib/cardApi.js')

/* --------------------------------------------------------------------------- 3. 注入式假 DB
   形状对齐 ops.js 的 `collection(name).where(match).get()|.update(doc)` / `.get()` / `.add(doc)`
   / `.doc(id).get()|.set(doc)`（多出的 `limit` / `orderBy` 直接自返，供 `readAllGuarded` 翻页）。 */
function makeFakeDb(seed = {}, journal = { writes: [] }) {
  const collections = new Map()
  Object.keys(seed).forEach((name) => {
    collections.set(name, new Map((seed[name] || []).map((row, i) => [String(row._id || row.id || `${name}-${i}`), Object.assign({}, row)])))
  })
  const mapOf = (name) => {
    if (!collections.has(name)) collections.set(name, new Map())
    return collections.get(name)
  }
  const record = (entry) => {
    journal.writes.push(entry)
    TIMELINE.push(entry)
  }
  const provider = () => ({
    collection(name) {
      const map = mapOf(name)
      const chain = {
        where(match) {
          const hits = () => [...map.values()].filter((row) => Object.keys(match || {}).every((k) => row[k] === match[k]))
          return {
            async get() { return { data: hits().map((row) => Object.assign({}, row)) } },
            async update(doc) {
              const rows = hits()
              rows.forEach((row) => Object.assign(row, doc))
              record({ kind: 'local', collection: name, action: 'update', count: rows.length })
              return { updated: rows.length }
            },
            limit() { return this },
            orderBy() { return this }
          }
        },
        async get() { return { data: [...map.values()].map((row) => Object.assign({}, row)) } },
        async add(doc) {
          const id = String((doc && doc._id) || `${name}-${map.size + 1}`)
          map.set(id, Object.assign({}, doc, { _id: id }))
          record({ kind: 'local', collection: name, action: 'add', id })
          return { id }
        },
        doc(id) {
          const key = String(id)
          return {
            async get() { return { data: map.has(key) ? [Object.assign({}, map.get(key))] : [] } },
            async set(doc) {
              map.set(key, Object.assign({}, doc, { _id: key }))
              record({ kind: 'local', collection: name, action: 'set', id: key })
              return { updated: 1 }
            },
            async delete() {
              const had = map.delete(key)
              if (had) record({ kind: 'local', collection: name, action: 'delete', id: key })
              return { deleted: had ? 1 : 0 }
            }
          }
        },
        limit() { return this },
        orderBy() { return this }
      }
      return chain
    }
  })
  const rows = (name) => [...(collections.get(name) || new Map()).values()].map((row) => Object.assign({}, row))
  return { provider, rows }
}

/* **时间线**：`card` 与 `local` 两类事件按发生顺序压栈 ⇒ 「先 CARD 后本地」就是 `timeline[0].kind`。 */
const TIMELINE = []
const ADMIN_JOURNAL = { writes: [] }
const USER_JOURNAL = { writes: [] }
/* 默认种子行名（B 段断言与种子**共用同一字面**，避免拿默认种子名去比覆盖种子）。 */
const DEFAULT_ROW_NAME = '黃士陵'
const adminSeed = (extra = {}) =>
  Object.assign(
    {
      xiai_persons: [
        {
          _id: 'doc-person-1',
          id: 'PR000000001',
          code: 'PR000000001',
          card_id: '100000123',
          name: DEFAULT_ROW_NAME,
          birth_year: '1849',
          created_at: '2026-01-01T00:00:00.000Z',
          created_by: 'u-seed',
          updated_at: '2026-01-02T00:00:00.000Z'
        }
      ],
      xiai_server_secrets: [{ _id: 'card_api', id: 'card_api', key: 'OFFLINE-TEST-KEY-0123456789' }]
    },
    extra
  )
let adminRows = () => []
let userRows = () => []
const resetAdmin = (extra = {}) => {
  ADMIN_JOURNAL.writes.length = 0
  TIMELINE.length = 0
  const fake = makeFakeDb(adminSeed(extra), ADMIN_JOURNAL)
  adminRows = fake.rows
  adminOps.setOpsDbProvider(fake.provider)
}
const resetUser = (seed = {}) => {
  USER_JOURNAL.writes.length = 0
  TIMELINE.length = 0
  const fake = makeFakeDb(seed, USER_JOURNAL)
  userRows = fake.rows
  userOps.setOpsDbProvider(fake.provider)
}

/* --------------------------------------------------------------------------- 4. 假 CARD transport
   一个可切模式的传输：`ok` / `not-ok`（上游业务失败）/ `throw`（网络异常）。 */
const CARD_KEY = 'OFFLINE-TEST-KEY-0123456789'
let cardMode = 'ok'
const CARD_CALLS = []
const adminTransport = async (url, init) => {
  const body = JSON.parse(init.body)
  TIMELINE.push({ kind: 'card', op: body.op })
  CARD_CALLS.push(body)
  if (cardMode === 'throw') throw new Error('network-down')
  if (cardMode === 'not-ok') {
    return { status: 200, json: async () => ({ ok: false, code: 'UPSTREAM_ERROR', msg: 'boom' }) }
  }
  return {
    status: 200,
    json: async () => ({ ok: true, person_id: body.payload.person_id, version: 2, changed: Object.keys(body.payload.fields || {}) })
  }
}
const resetCard = (mode = 'ok') => {
  cardMode = mode
  CARD_CALLS.length = 0
}
cardPersonWrite.setCardTransport(adminTransport)

const ADMIN_IDENTITY = Object.freeze({
  uid: 'u-offline-admin',
  phone: '13800000000',
  role: 'admin',
  identity_source: adminOps.IDENTITY_SOURCES.SERVER_TOKEN
})
const nowS = 1765000000
const adminUpdate = (payload) => adminOps.OPS.updatePerson(payload, ADMIN_IDENTITY, nowS)

/* ===========================================================================
   S. 静态：三个封闭键面 ＋ CARD 投影面都含 `mature_year`
   =========================================================================== */
console.log(JSON.stringify({ section: 'S', title: '静态键面：提案 19 / 管理员 17 / CARD 18 ＋ 投影面 ＋ 字段映射表' }))
{
  const PROPOSAL_EXPECTED = [
    'batch_id', 'target_person_id', 'family_name', 'given_name', 'courtesy_names', 'art_names',
    'alias_names', 'birth_year', 'mature_year', 'death_year', 'cbdb_id', 'card_id', 'native_place',
    'biography', 'source', 'source_id', 'native_place_chs', 'biography_chs', 'note'
  ]
  check('S1', '提案封闭键面 `PERSON_PROPOSAL_ALLOWED_KEYS` **18 → 19** 且恰含 `mature_year`（逐字同集）',
    { size: 19, same: true }, { size: userOps.PERSON_PROPOSAL_ALLOWED_KEYS.length, same: canon([...userOps.PERSON_PROPOSAL_ALLOWED_KEYS].sort()) === canon(PROPOSAL_EXPECTED.slice().sort()) })
  check('S2', '管理员单值表 `PERSON_EDIT_STRING_LIMITS.mature_year` ＝ 20',
    20, adminOps.PERSON_EDIT_STRING_LIMITS.mature_year)
  check('S3', '管理员封闭键面 **16 可写字段**：允许键 17 ＝ 身份键 1 ＋ 16；回包白名单 16（姓名四键入、`renowned_name` 补入；`name` / `name_cht` / `dynasty` 出）',
    { allowed: 17, row: 16, inAllowed: true, inRow: true },
    {
      allowed: adminOps.PERSON_EDIT_ALLOWED_KEYS.length,
      row: adminOps.PERSON_EDIT_ROW_KEYS.length,
      inAllowed: adminOps.PERSON_EDIT_ALLOWED_KEYS.indexOf('mature_year') !== -1,
      inRow: adminOps.PERSON_EDIT_ROW_KEYS.indexOf('mature_year') !== -1
    })
  check('S4', 'CARD 可写字段 `CARD_WRITABLE_FIELDS` **17 → 18**（**S4-C** 移出 `dynasty`、补镜像两键 `family_name_cht` / `given_name_cht`；2026-12-03 补 `renowned_name`）且 `mature_year` **紧貼 `birth_year` 之后**',
    { size: 18, adjacent: true },
    {
      size: cardApi.CARD_WRITABLE_FIELDS.length,
      adjacent: cardApi.CARD_WRITABLE_FIELDS.indexOf('mature_year') === cardApi.CARD_WRITABLE_FIELDS.indexOf('birth_year') + 1
    })
  check('S5', '`cardFieldsOf` 投影含 `mature_year`（整数进面；脏值 / 空值不进面 ⇒ 不覆盖 CARD 既有值）',
    { value: 1850, junkAbsent: true, emptyAbsent: true },
    {
      value: cardApi.cardFieldsOf({ mature_year: 1850, family_name: '郭', given_name: '照' }).mature_year,
      junkAbsent: !('mature_year' in cardApi.cardFieldsOf({ mature_year: 'abc' })),
      emptyAbsent: !('mature_year' in cardApi.cardFieldsOf({ mature_year: '' }))
    })
  check('S6', '采纳属性面 `personCardInputOf()` 含 `mature_year`（源码单点；非整数归 `null`）',
    { present: true, defensive: true },
    {
      present: /mature_year:\s*Number\.isInteger\(src\.mature_year\)/.test(userSrc),
      defensive: userSrc.includes('mature_year: Number.isInteger(src.mature_year) ? src.mature_year : null')
    })
  check('S7', 'admin CARD 客户端**零集合句柄 / 零 SDK / 零日志 / 零域名字面**（`verify-card-adoption` S1/S7 同尺）',
    { collection: false, database: false, sdk: false, logs: false, domain: false },
    {
      collection: /collection\s*\(/.test(cardWriteSrc),
      database: /database\s*\(/.test(cardWriteSrc),
      sdk: /@cloudbase\/node-sdk/.test(cardWriteSrc),
      logs: /console\s*\./.test(cardWriteSrc),
      domain: /https?:\/\//.test(cardWriteSrc)
    })
  check('S8', '密钥读取**不新造第二套**：admin `lib/ops.js` 注入 `setCardSecretProvider` 读 `xiai_server_secrets#card_api` 的 `key`＋`base_url`',
    { injected: true, collection: 'xiai_server_secrets', doc: 'card_api', key: true, base: true },
    {
      injected: adminSrc.includes('cardPersonWrite.setCardSecretProvider('),
      collection: adminOps.COLLECTIONS.serverSecrets,
      /* 断言面要的是**文档 id 字面**在位（原写法回布尔 `includes`、期望却写字面量 `'card_api'`
         ⇒ 两者 canon 恒不等、实现其实已在位（`ops.js` 的 `.doc('card_api')`）⇒ 这里回 id 本身。 */
      doc: adminSrc.includes(".doc('card_api')") ? 'card_api' : '',
      key: adminSrc.includes('text(row.key)'),
      base: adminSrc.includes('text(row.base_url)')
    })
  check('S9', '先 CARD 后本地（**静态判序**）：CARD 调用行号 ＜ 本地 plan 构造行号，且其间有「失败即整单拒」的门',
    { cardLine: true, order: true, guard: true },
    (() => {
      const cardLine = lineOf(adminSrc, 'cardPersonWrite.cardUpdateFields(')
      const localLine = lineOf(adminSrc, 'const writeDoc = { updated_at: at }')
      return {
        cardLine: cardLine > 0,
        order: cardLine > 0 && localLine > 0 && cardLine < localLine,
        guard: adminSrc.includes('if (!cardWrite.ok) return cardEditCardDenial(cardWrite)')
      }
    })())
  check('S10', '触发条件＝`changed` 里**实际变动且可映射**的字段（投影单点 ＋ 非空门），**不是**「键在不在」',
    { project: true, gate: true, fromChanged: true },
    {
      project: adminSrc.includes('cardPersonWrite.cardFieldsFromXiai(changedPatch)'),
      gate: adminSrc.includes('if (Object.keys(cardFields).length > 0)'),
      fromChanged: adminSrc.includes('changedPatch[key] = patch[key]')
    })
  check('S11', '本套件哨兵在位：`XIAI_NO_REAL_CARD=1` ＋ `NODE_ENV=test` 由套件驱动器叠加', '1', process.env.XIAI_NO_REAL_CARD)
  /* --- 字段映射表（本单）：单点、全覆盖、目标键全在上游写面内 --- */
  const MAP_KEYS = Object.keys(cardPersonWrite.XIAI_TO_CARD_FIELDS)
  check('S12', '字段映射表 `XIAI_TO_CARD_FIELDS` **覆盖全部 16 个管理员可写键**（零遗漏）且恰 16 键、`name_cht` **已不在表内**（例外分支作废 ⇒ 16 键零例外同名直映）',
    { size: 16, missing: [], nameChtAbsent: true },
    {
      size: MAP_KEYS.length,
      missing: adminOps.PERSON_EDIT_ROW_KEYS.filter((key) => MAP_KEYS.indexOf(key) === -1),
      nameChtAbsent: cardPersonWrite.XIAI_TO_CARD_FIELDS.name_cht === undefined
    })
  check('S13', 'CARD 写面 `CARD_WRITE_FACE`（由映射表派生、恰 16 键）**全在**镜像 `CARD_WRITABLE_FIELDS` 内（已补 `family_name_cht` / `given_name_cht` 两镜像键 ＋ `renowned_name`），且**不含** `name_cht`',
    { size: 16, subset: true, noNameCht: true, chtKeys: true },
    (() => {
      const face = cardPersonWrite.CARD_WRITE_FACE
      return {
        size: face.length,
        subset: face.every((key) => cardApi.CARD_WRITABLE_FIELDS.indexOf(key) !== -1),
        noNameCht: face.indexOf('name_cht') === -1,
        chtKeys:
          cardApi.CARD_WRITABLE_FIELDS.indexOf('family_name_cht') !== -1 &&
          cardApi.CARD_WRITABLE_FIELDS.indexOf('given_name_cht') !== -1
      }
    })())
  check('S14', '`cardFieldsFromXiai` 单点：**表外键**（`name` / `name_cht` / `dynasty` 已出面）＋ 空串 / `null` / 空数组一律不进 CARD 写面（空值改走 `clear`），其余同名直映原样过',
    ['family_name', 'mature_year'],
    Object.keys(
      cardPersonWrite.cardFieldsFromXiai({
        name: '改',
        name_cht: '改',
        mature_year: '1850',
        dynasty: '宋',
        family_name: '郭',
        courtesy_name: '',
        biography: null,
        zhaihao_alts: []
      })
    ).sort())
}

/* ===========================================================================
   A. 管理员编辑：先 CARD（`source='xiai-admin-edit'`）后本地 plan
   =========================================================================== */
console.log(JSON.stringify({ section: 'A', title: '管理员编辑 mature_year：先 CARD、后本地' }))
resetAdmin()
resetCard('ok')
const A1 = await adminUpdate({ person_id: 'PR000000001', mature_year: '1850' })
check('A1', '载荷含 `mature_year` ⇒ `ok:true` ＋ `changed` 恰 `["mature_year"]`',
  { ok: true, changed: ['mature_year'] }, { ok: A1.ok === true, changed: A1.changed })
check('A2', 'CARD 恰 1 次 `updatePersonFields`：`person_id` 来自本地 `card_id`、`fields.mature_year` 原样、`source` ＝ `xiai-admin-edit`',
  { ops: ['updatePersonFields'], personId: '100000123', field: '1850', source: 'xiai-admin-edit' },
  {
    ops: CARD_CALLS.map((c) => c.op),
    personId: CARD_CALLS[0] && CARD_CALLS[0].payload.person_id,
    field: CARD_CALLS[0] && CARD_CALLS[0].payload.fields.mature_year,
    source: CARD_CALLS[0] && CARD_CALLS[0].payload.source
  })
check('A3', '顺序：CARD 请求是时间线**首项**，且此刻**零本地写**（先 CARD、后本地）',
  { first: 'card', localWrites: 0 }, { first: TIMELINE[0] && TIMELINE[0].kind, localWrites: ADMIN_JOURNAL.writes.length })
check('A4', 'CARD 之前**零本地写**（写计数 0 ⇒ 「先 CARD」不是嘴上说的）', 0, ADMIN_JOURNAL.writes.length)
{
  const persisted = await adminOps.persist(A1.plan)
  const row = adminRows('xiai_persons').find((item) => item.id === 'PR000000001')
  check('A4b', '`persist` 回 1 条更新读数 ＋ 本地 plan **只含元数据键 `updated_at`**（属性不落本地 ⇒ 本地行 `mature_year` 仍缺席）（读数键是 `updated`，与 `persist()` 回包形态逐字同形；`count` 是假 DB **写账**的键，两者不可混）',
    { readouts: [{ collection: 'xiai_persons', action: 'update', updated: 1 }], planDocKeys: ['updated_at'], stored: undefined, updated: true },
    {
      readouts: persisted,
      planDocKeys: Object.keys((A1.plan && A1.plan.writes && A1.plan.writes[0] && A1.plan.writes[0].doc) || {}).sort(),
      stored: row && row.mature_year,
      updated: !!(row && row.updated_at)
    })
  check('A4c', '时间线恰 `card` → `local`（CARD 先、本地后，全程仅这两次动作）',
    ['card', 'local'], TIMELINE.map((e) => e.kind))
}
check('A5', '成功回包 `row` **只带指针 / 元数据**（属性真源 CARD ⇒ `row.mature_year` 恒 `null`）＋ `plan`（`plan` 只由 `index.js` 消费、此处直取读数）',
  { mature: null, hasPlan: true }, { mature: A1.row && A1.row.mature_year, hasPlan: !!A1.plan })
check('A6', '回包拒绝形状恒恰 3 键（复用冻结 reason 表，**零新增 reason**）',
  { reasons: 5, hasStorage: true },
  { reasons: Object.keys(adminConfig.REASONS).length, hasStorage: adminConfig.REASONS.STORAGE_UNAVAILABLE === 'STORAGE_UNAVAILABLE' })

/* ===========================================================================
   B. CARD 失败 ⇒ 整单拒（零本地写、`plan` 缺席）—— **不回退成只写本地**
   =========================================================================== */
console.log(JSON.stringify({ section: 'B', title: 'CARD 四支失败：整单拒、零本地写、不回退本地' }))
const B_CASES = [
  ['B1', '上游业务失败（`ok:false` / `UPSTREAM_ERROR`）', 'not-ok', 'xiai_server_secrets'],
  ['B2', '网络异常（transport 抛错）', 'throw', 'xiai_server_secrets'],
  ['B3', '密钥 / 基址全缺（`CONFIG_MISSING`，fail-closed）', 'ok', 'xiai_server_secrets_missing'],
  ['B4', '本地行无 `card_id`（`INVALID_ARG`，不猜、不降级）', 'ok', 'xiai_server_secrets']
]
/* 每支**预期诊断码**（拒绝文案 `（診斷：X）` 里的码）：B1 上游非 ok / B2 transport 抛错 ⇒ 同落
   `UPSTREAM_ERROR`；B3 密钥全缺 ⇒ `CONFIG_MISSING`（**在发请求之前**就返回 ⇒ 零 CARD 调用才是
   fail-closed 的正确读数，原夹具写 1 是错的）；B4 本地行无 `card_id` ⇒ `INVALID_ARG`（同样零请求）。 */
const B_EXPECTED_CODE = { B1: 'UPSTREAM_ERROR', B2: 'UPSTREAM_ERROR', B3: 'CONFIG_MISSING', B4: 'INVALID_ARG' }
/* B4 的覆盖种子行**故意**无 `card_id`，其 `name` 只是个案标记 ⇒ 断言必须比对**种子自己的名字**。
   原断言拿默认种子的 `黃士陵` 去比 B4 覆盖种子 ⇒ 恒红。 */
const B4_ROW_NAME = '無卡指針'
/* 四支的**实测**回包（B5 按实测计数，不用用例数自证 —— 原写 `B_CASES.length` 是恒真断言）。 */
const B_RESULTS = []
for (const [id, label, mode, secretsKey] of B_CASES) {
  const extra = secretsKey === 'xiai_server_secrets_missing' ? { xiai_server_secrets: [] } : {}
  if (id === 'B4') extra.xiai_persons = [{ _id: 'doc-person-1', id: 'PR000000001', code: 'PR000000001', card_id: '', name: B4_ROW_NAME }]
  resetAdmin(extra)
  resetCard(mode)
  const result = await adminUpdate({ person_id: 'PR000000001', mature_year: '1850' })
  B_RESULTS.push(result)
  /* **守卫漏出即真跑 `persist`**：绿态下无 `plan` ⇒ 这里零执行、写计数恒 0；一旦守卫失效、
     漏出落盘计划 ⇒ 真落盘、`localWrites` 立刻 >0 ＋ 行上 `mature_year` 被写脏 ⇒ 当场打红
     （否则「零本地写」只因没人调 `persist` 而恒真）。 */
  if (result.plan) await adminOps.persist(result.plan)
  const localWrites = ADMIN_JOURNAL.writes.length
  const diag = typeof result.message === 'string' ? (result.message.match(/（診斷：([A-Z_]+)）/) || [])[1] : undefined
  check(id, `${label} ⇒ 结构化拒绝 ＋ 零本地写 ＋ 无落盘计划（回包 ok 直取，不与「是否拒单」的布尔表达式混用）`,
    {
      ok: false,
      reason: 'STORAGE_UNAVAILABLE',
      code: B_EXPECTED_CODE[id],
      hasPlan: false,
      localWrites: 0,
      cardCalls: id === 'B1' || id === 'B2' ? 1 : 0
    },
    {
      ok: result.ok,
      reason: result.reason,
      code: diag,
      hasPlan: 'plan' in result,
      localWrites,
      cardCalls: CARD_CALLS.length
    })
  check(`${id}-diag`, `${label}：拒绝文案含**结构化诊断码**（不回吐密钥 / 请求体）`,
    true, typeof result.message === 'string' && /（診斷：[A-Z_]+）/.test(result.message) && !result.message.includes(CARD_KEY))
  const personRow = adminRows('xiai_persons').find((item) => item.id === 'PR000000001')
  check(`${id}-row`, `${label}：本地行**原封未动**（\`mature_year\` 仍未落、\`name\` / \`updated_at\` 未变）`,
    { mature: undefined, name: id === 'B4' ? B4_ROW_NAME : DEFAULT_ROW_NAME },
    { mature: personRow && personRow.mature_year, name: personRow && personRow.name })
}
check('B5', '四支失败合计：**零本地写**（写计数 0）且**无一例**退化成「只写本地」（拒单数按**实测回包**计）',
  { writes: 0, denials: 4 },
  {
    writes: ADMIN_JOURNAL.writes.length,
    denials: B_RESULTS.filter((item) => item && item.ok === false && !('plan' in item)).length
  })

/* ===========================================================================
   C. 全字段推广（本单）：`changed` 里可映射的字段一律**先 CARD、后本地**（**零例外**）
   =========================================================================== */
console.log(JSON.stringify({ section: 'C', title: '可映射字段先 CARD 后本地：3 键写面 ＋ 退场键整单拒 ＋ clear 通道' }))

/* --- C1–C7：载荷改 **3 个可映射属性**（含 `mature_year`）⇒ CARD 写面收 3 键、本地 plan **只有 `updated_at`**（属性不落本地） --- */
resetAdmin()
resetCard('ok')
const C3_KEYS = ['courtesy_name', 'mature_year', 'native_place']
const C1 = await adminUpdate({ person_id: 'PR000000001', courtesy_name: '改號後', native_place: '改籍', mature_year: '1850' })
check('C1', '改 3 个可映射属性（含 `mature_year`）⇒ `ok:true` ＋ `changed` 恰 3 键',
  { ok: true, changed: C3_KEYS },
  { ok: C1.ok === true, changed: (C1.changed || []).slice().sort() })
const CARD_FIELDS_1 = CARD_CALLS[0] && CARD_CALLS[0].payload.fields
check('C2', 'CARD **恰 1 次** `updatePersonFields`：`person_id`＝本地 `card_id`、`source`＝`xiai-admin-edit`、**字段面恰 3 键**',
  { calls: 1, op: 'updatePersonFields', personId: '100000123', source: 'xiai-admin-edit', keys: C3_KEYS },
  {
    calls: CARD_CALLS.length,
    op: CARD_CALLS[0] && CARD_CALLS[0].op,
    personId: CARD_CALLS[0] && CARD_CALLS[0].payload.person_id,
    source: CARD_CALLS[0] && CARD_CALLS[0].payload.source,
    keys: Object.keys(CARD_FIELDS_1 || {}).sort()
  })
check('C3', '三个值**原样过**（年份以本地字符串原样送 —— CARD 不校验，已知口径）',
  { courtesy_name: '改號後', native_place: '改籍', mature_year: '1850' },
  {
    courtesy_name: CARD_FIELDS_1 && CARD_FIELDS_1.courtesy_name,
    native_place: CARD_FIELDS_1 && CARD_FIELDS_1.native_place,
    mature_year: CARD_FIELDS_1 && CARD_FIELDS_1.mature_year
  })
check('C4', '顺序：CARD 请求是时间线**首项**，且此刻**零本地写**（先 CARD、后本地）',
  { first: 'card', localWrites: 0 }, { first: TIMELINE[0] && TIMELINE[0].kind, localWrites: ADMIN_JOURNAL.writes.length })
{
  const planDoc = C1.plan && C1.plan.writes && C1.plan.writes[0] && C1.plan.writes[0].doc
  check('C5', '本地 plan **恰 1 个元数据键 `updated_at`**（CARD 那 3 键**不落本地** ⇒ 属性真源唯一在 CARD）',
    ['updated_at'], Object.keys(planDoc || {}).sort())
  const persisted = await adminOps.persist(C1.plan)
  const row = adminRows('xiai_persons').find((item) => item.id === 'PR000000001')
  check('C6', '`persist` 回 1 条更新 ＋ 本地行**三个变动属性一字未落**（属性真源 CARD ⇒ 本地只推 `updated_at`）',
    { readouts: [{ collection: 'xiai_persons', action: 'update', updated: 1 }], courtesy: undefined, native: undefined, mature: undefined },
    { readouts: persisted, courtesy: row && row.courtesy_name, native: row && row.native_place, mature: row && row.mature_year })
  check('C7', '时间线恰 `card` → `local`（CARD 先、本地后，全程仅这两次动作）',
    ['card', 'local'], TIMELINE.map((e) => e.kind))
}

/* --- C8–C11：**退场键 `name` / `name_cht` 整单拒**（原「`name_cht` 例外：不进 CARD 载荷、
       却照落本地」分支**作废** —— 键面已收成 16 键，退场键连载荷都进不了门） --- */
resetAdmin()
resetCard('ok')
const C8 = await adminUpdate({ person_id: 'PR000000001', name: '改名後', name_cht: '改名後', mature_year: '1850' })
const C8_SHAPE = Object.keys(C8).sort().join(',')
check('C8', '载荷含**已退场键** `name` ＋ `name_cht`（夹带合法键 `mature_year`）⇒ `INVALID_FIELD` **整单拒**（键面封闭、不静默丢键）',
  { ok: false, reason: 'INVALID_FIELD', shape: 'message,ok,reason' },
  { ok: C8.ok, reason: C8.reason, shape: C8_SHAPE })
check('C9', '该拒单**零 CARD 调用** ＋ **零本地写**（同载荷里的合法键也一并不出门 —— 不部分放行）',
  { cardCalls: 0, localWrites: 0 },
  { cardCalls: CARD_CALLS.length, localWrites: ADMIN_JOURNAL.writes.length })
check('C10', '该拒单回包**无 `plan`、无 `row`**（落盘计划恒不产出）',
  { hasPlan: false, hasRow: false },
  { hasPlan: 'plan' in C8, hasRow: 'row' in C8 })

resetAdmin()
resetCard('ok')
const C11 = await adminUpdate({ person_id: 'PR000000001', name_cht: '改' })
check('C11', '**只**动 `name_cht` ⇒ 同样 `INVALID_FIELD` 整单拒 ＋ 零 CARD 调用 ＋ 零本地写（退场键不再「算实际变动」）',
  { ok: false, reason: 'INVALID_FIELD', cardCalls: 0, localWrites: 0 },
  { ok: C11.ok, reason: C11.reason, cardCalls: CARD_CALLS.length, localWrites: ADMIN_JOURNAL.writes.length })

/* --- C12：**清空通道（本单接线）**：空值改走 `clear` ⇒ 清空不再「两头都无处落」 --- */
resetAdmin()
resetCard('ok')
const C12 = await adminUpdate({ person_id: 'PR000000001', birth_year: '' })
const C12_CALL = CARD_CALLS[0]
check('C12', '清空 `birth_year`（空串；种子行唯一有值的可写键）⇒ **CARD 收到 `clear:[\"birth_year\"]` 恰 1 次调用**（`fields` 恒 `{}`）**且** 本地 plan 恰 1 键 `updated_at`、不落该属性 —— 原「空值不写覆盖 ⇒ 清空同步不到 CARD」局限作废',
  { ok: true, changed: ['birth_year'], cardCalls: 1, cardClear: ['birth_year'], cardFields: {}, planKeys: ['updated_at'], local: undefined },
  {
    ok: C12.ok === true,
    changed: C12.changed,
    cardCalls: CARD_CALLS.length,
    cardClear: C12_CALL && C12_CALL.payload && C12_CALL.payload.clear,
    cardFields: C12_CALL && C12_CALL.payload && C12_CALL.payload.fields,
    planKeys: Object.keys((C12.plan && C12.plan.writes && C12.plan.writes[0] && C12.plan.writes[0].doc) || {}).sort(),
    local: C12.plan && C12.plan.writes && C12.plan.writes[0] && C12.plan.writes[0].doc.birth_year
  })

/* --- C13：无实质变化 ⇒ 零 CARD 调用（触发条件是「变动」，不是「键在不在」） --- */
resetAdmin()
resetCard('ok')
const C13 = await adminUpdate({ person_id: 'PR000000001', birth_year: '1849' })
check('C13', '`birth_year` 同值写入 ⇒ 无实质变化（`changed:[]` ＋ `plan:null`）且**零 CARD 调用**',
  { ok: true, changed: [], hasPlan: false, cardCalls: 0 },
  {
    ok: C13.ok === true,
    changed: C13.changed,
    hasPlan: C13.plan !== undefined && C13.plan !== null ? true : false,
    cardCalls: CARD_CALLS.length
  })

/* --- C14：无 `card_id` ＋ **可映射字段** ⇒ 整单拒（与 `mature_year` 那条既有行为一致） --- */
resetAdmin({ xiai_persons: [{ _id: 'doc-person-1', id: 'PR000000001', code: 'PR000000001', card_id: '', name: '無卡指針' }] })
resetCard('ok')
const C14 = await adminUpdate({ person_id: 'PR000000001', biography: '改' })
/* 守卫漏出即真跑 `persist`：绿态下无 `plan` ⇒ 零执行、写计数恒 0（与 B 段同尺）。 */
if (C14.plan) await adminOps.persist(C14.plan)
check('C14', '本地行无 `card_id` ＋ 可映射字段（`biography`）⇒ `INVALID_ARG` 整单拒 ＋ 零本地写（**与 `mature_year` 既有行为一致**）',
  { ok: false, reason: 'STORAGE_UNAVAILABLE', code: 'INVALID_ARG', hasPlan: false, localWrites: 0, cardCalls: 0 },
  {
    ok: C14.ok,
    reason: C14.reason,
    code: typeof C14.message === 'string' ? (C14.message.match(/（診斷：([A-Z_]+)）/) || [])[1] : undefined,
    hasPlan: 'plan' in C14,
    localWrites: ADMIN_JOURNAL.writes.length,
    cardCalls: CARD_CALLS.length
  })

/* ===========================================================================
   D. 提案通道：值域归一（整数或空；非整数 ⇒ 拒）
   =========================================================================== */
console.log(JSON.stringify({ section: 'D', title: '提案通道 mature_year 值域：整数或空' }))
const PROPOSAL_IDENTITY = Object.freeze({ uid: 'u-proposer', phone: '13900000001', identity_source: userOps.IDENTITY_SOURCES.SERVER_TOKEN })
const proposalPayload = (patch) => Object.assign({ family_name: '郭', given_name: '照', mature_year: undefined }, patch)
const submit = (payload) => {
  const body = Object.assign({}, payload)
  if (body.mature_year === undefined) delete body.mature_year
  return userOps.OPS.submitPersonProposal(body, PROPOSAL_IDENTITY)
}
const D_SEED = () => ({ xiai_person_proposals: [], xiai_persons: [], xiai_server_secrets: [{ _id: 'card_api', key: CARD_KEY }] })
{
  resetUser(D_SEED())
  const ok1 = await submit(proposalPayload({ mature_year: 1850 }))
  check('D1', '整数（number）⇒ `ok:true` ＋ 提案行 `mature_year` ＝ 1850（number）',
    { ok: true, mature: 1850, type: 'number' },
    { ok: ok1.ok === true, mature: ok1.row && ok1.row.mature_year, type: ok1.row && typeof ok1.row.mature_year })
}
{
  resetUser(D_SEED())
  const ok2 = await submit(proposalPayload({ mature_year: '1850' }))
  check('D2', '整数串 `"1850"` ⇒ 归一成**整数** 1850 落提案行（不原样塞串）',
    { ok: true, mature: 1850, type: 'number' },
    { ok: ok2.ok === true, mature: ok2.row && ok2.row.mature_year, type: ok2.row && typeof ok2.row.mature_year })
}
{
  resetUser(D_SEED())
  const empty = await submit(proposalPayload({ mature_year: '' }))
  check('D3', '空串 ⇒ `null`（＝未填；仍产 plan、不拒）', { ok: true, mature: null },
    { ok: empty.ok === true, mature: empty.row && empty.row.mature_year })
}
{
  resetUser(D_SEED())
  const absent = await submit(proposalPayload({}))
  check('D4', '缺键 ⇒ 提案行 `mature_year` ＝ `null`（键面已收，不报 `INVALID_FIELD`）',
    { ok: true, mature: null }, { ok: absent.ok === true, mature: absent.row && absent.row.mature_year })
}
for (const [id, value, label] of [
  ['D5', 1850.5, '小数 1850.5'],
  ['D6', 'abc', '非数字串 `abc`'],
  ['D7', true, '布尔 `true`']
]) {
  resetUser(D_SEED())
  const bad = await submit(proposalPayload({ mature_year: value }))
  check(id, `${label} ⇒ \`INVALID_VALUE\` ＋ 零写入（不四捨五入、不静默丢）`,
    { ok: false, reason: 'INVALID_VALUE', hasPlan: false },
    /* 回包 `ok` **直取**（`false` 才是拒单）。原写 `bad.ok === false` 却把期望写成 `false`
       ⇒ 「拒单」被算成 `true`、期望却是 `false` ⇒ 实现已拒单却恒红。 */
    { ok: bad.ok, reason: bad.reason, hasPlan: 'plan' in bad })
}

/* ===========================================================================
   E. 采纳路：提案行的 `mature_year` 随属性面送 CARD（先 CARD 后本地）
   =========================================================================== */
console.log(JSON.stringify({ section: 'E', title: '采纳：mature_year 经 personCardInputOf ⇒ CARD' }))
const CARD_TRANSPORT = async (url, init) => {
  const body = JSON.parse(init.body)
  TIMELINE.push({ kind: 'card', op: body.op })
  CARD_CALLS.push(body)
  if (body.op === 'exportPersons') return { status: 200, json: async () => ({ ok: true, rows: [] }) }
  if (body.op === 'upsertPerson') return { status: 200, json: async () => ({ ok: true, person_id: '100000777', created: true }) }
  if (body.op === 'getPerson') return { status: 200, json: async () => ({ ok: false, code: 'NOT_FOUND', msg: 'x' }) }
  return { status: 200, json: async () => ({ ok: true, person_id: body.payload.person_id, version: 1, changed: [] }) }
}
{
  const proposal = {
    _id: 'P1', id: 'P1', status: 'PENDING',
    family_name: '郭', given_name: '照', courtesy_names: [], art_names: [], alias_names: [],
    birth_year: 1827, mature_year: 1850, death_year: 1895, cbdb_id: '', card_id: '',
    native_place: '', biography: '', source: '', source_id: ''
  }
  resetUser({ xiai_person_proposals: [proposal], xiai_persons: [], xiai_server_secrets: [{ _id: 'card_api', key: CARD_KEY }] })
  CARD_CALLS.length = 0
  cardApi.setCardTransport(CARD_TRANSPORT)
  const res = await userOps.ADMIN_OPS.reviewPersonProposal(
    { proposal_id: 'P1', decision: 'ACCEPTED' },
    { uid: 'u-admin', phone: '13800000000' },
    { adminPhone: '13800000000', nowSeconds: nowS }
  )
  check('E1', '采纳 `ok:true` 且产印人行 `set` 写步',
    { ok: true, hasPersonSet: true },
    { ok: res.ok === true, hasPersonSet: ((res.plan && res.plan.writes) || []).some((w) => (w.kind || w.action) === 'set' && /xiai_persons$/.test(w.collection)) })
  const upsert = CARD_CALLS.find((c) => c.op === 'upsertPerson')
  check('E2', 'CARD `upsertPerson.fields.mature_year` ＝ 1850（提案行 → `personCardInputOf` → `cardFieldsOf` 一路带过去）',
    1850, upsert && upsert.payload.person.mature_year)
  check('E3', '顺序：CARD 调用先于本地写（时间线首项 ＝ `card`）', 'card', TIMELINE[0] && TIMELINE[0].kind)
  const personWrite = ((res.plan && res.plan.writes) || []).find((w) => /xiai_persons$/.test(w.collection))
  check('E4', '本地正式行**不带**属性键 `mature_year`（属性只在 CARD；本地只落指针 ＋ 溯源）',
    false, personWrite && Object.prototype.hasOwnProperty.call(personWrite.doc, 'mature_year'))
  const before = USER_JOURNAL.writes.length
  await userOps.persist(res.plan)
  /* 采纳路的落盘计划**恒 2 步**（提案行 `update` 翻 ACCEPTED ＋ 印人行 `set`）—— 与兄弟套件
     `verify-card-adoption.mjs` A1e「落盘写步 ≥ 2」同口径。原断言写 `after: 1` 漏算了提案行那步
     ⇒ 恒红；这里改成**精确 2 步并钉死两步身份**（不是放宽成 ≥2）。 */
  check('E5', 'CARD 成功后 `persist` 才落本地（恰 2 步：提案行 `update` ＋ 印人 `set`；CARD 之前为 0）',
    { before: 0, after: 2, steps: ['xiai_person_proposals:update', 'xiai_persons:set'] },
    {
      before,
      after: USER_JOURNAL.writes.length,
      steps: USER_JOURNAL.writes.map((item) => `${item.collection}:${item.action}`)
    })
}

/* ===========================================================================
   F. 测试环境保护哨兵 ＋ 零真网
   =========================================================================== */
console.log(JSON.stringify({ section: 'F', title: '哨兵：未注入 transport ⇒ 抛 TEST_GUARD、零请求；全程零真网' }))
{
  cardPersonWrite.setCardTransport(null)
  let thrown = null
  let requests = 0
  const countingFetch = async () => { requests += 1; throw new Error('should-not-happen') }
  const originalFetch = globalThis.fetch
  globalThis.fetch = countingFetch
  try {
    await cardPersonWrite.cardUpdateMatureYear('100000123', 1850)
  } catch (error) {
    thrown = error
  }
  globalThis.fetch = originalFetch
  check('F1', '哨兵在位 ＋ 未注入 transport ⇒ `cardPersonWrite` 当场抛 `TEST_GUARD`（不静默降级）',
    'TEST_GUARD', thrown && thrown.code)
  check('F2', '抛错路径**零请求**（`fetch` 一次都没被调用）', 0, requests)
  check('F3', '全程真网调用计数恒 0（阻断器未被触发）', 0, REAL_FETCH_CALLS)
  /* 恢复注入，避免影响任何后续读数。 */
  cardPersonWrite.setCardTransport(adminTransport)
}

/* --------------------------------------------------------------------------- 汇总 */
console.log(JSON.stringify({ summary: { total, passed, failed: total - passed, failed_ids: failedIds, real_fetch_calls: REAL_FETCH_CALLS } }))
if (failedIds.length > 0 || REAL_FETCH_CALLS > 0) process.exit(1)
