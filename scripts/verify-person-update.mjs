/**
 * 玺爱 · **印人信息补充 / 编辑（`updatePerson`）离线自检**
 * ============================================================================
 * **本地、离线、零网络、零生产读写**：注入**假 DB**（内存行 + 写计数）＋ **本地现签管理员令牌**
 * 直接驱动云函数 `cloudfunctions/xiai-admin-token` 的真实入口 `index.js::main`（＋ 直调
 * `lib/ops.js::OPS.updatePerson` 取 `plan` 读数），**不 require 任何 SDK、不发任何请求**。
 *
 * 覆盖（逐条硬口）：
 *   A  **越权零写入**：非白名单手机号令牌 / 无令牌 / 身份不可用 ⇒ `FORBIDDEN`，
 *      读面与写面**都无 DB 调用**（零读、零写、行原封不动）。
 *   B  **封闭键面**：未知键 ⇒ `INVALID_FIELD`；`card_id` / `created_by` / `_id` /
 *      `name_source` / `proposal_id` ⇒ 拒且**逐字指名**、零写入；缺 `person_id` ⇒ `MISSING_REQUIRED`。
 *   C  **逐字段长度边界**：13 个单值字段（含本单新增 `mature_year`）「恰上限 ⇒ 写入成功 / 上限 +1 ⇒ 拒且零写入」。
 *      **S4 新口径**：「写入成功」＝**双向断言** —— CARD 收到该键值（夹具可读）**且** 本地
 *      update doc **只含 `updated_at`**（属性键不落本地）**且** 本地行该属性原封。
 *      **`name_cht` 例外分支作废**（姓名四键入、`name` / `name_cht` / `dynasty` 出 ⇒ 13 键
 *      **全部同名直映**、零例外 ⇒ 本段恒走「CARD 收到该键值」那一支）。
 *   D  **控制字符与尖括号（实测行为）**：换行只在 `biehao_text` / `biography` 放行；
 *      制表符一律放行；`<` / `>` 与其余 C0 控制字符一律拒（数组项不允许多行）。
 *   E  **数组**：去重保序 ＋ 空项剔除；20 项 / 40 字项边界 ok，21 项 / 41 字项拒且零写入
 *      （ok 那几条同 C 的双向断言：CARD 收数组值 ＋ 本地只推 `updated_at`）。
 *   F  **空串 · `null` ＝ 清除；未传的键一字不改**（二者严格区分）。
 *      **clear 新口径（本单接线）**：清除＝ `changed` 报该键 ＋ **CARD 收到
 *      `clear:['键']` 恰 1 次调用**（清空通道，空值不再「同步不到 CARD」）
 *      ＋ 本地 update doc 只含 `updated_at`（本地行原值原封）；「未传不改」仍由 F4 逐键盯死；
 *      另加 F6「清空 ＋ 有值同单一次调用」与 F7「CARD 清空失败 ⇒ 整单拒」两条负 / 合单对照。
 *   G  **`created_at` / `created_by` / 禁写键不变；`updated_at` 推前**（服务端时钟）。
 *   H  **无实质变化** ⇒ `ok:true` ＋ `changed:[]` ＋ `plan:null` ＋ 零写入。
 *   I  **回包形状**：`plan` **零外传**；`row` 只带 16 白名单字段 ＋ `_id` ＋ `updated_at`。
 *   J  **静态接线**：客户端写面单点恰 1 处（`updatePersonInfo` / `canEditPersonInfo`），
 *      服务端白名单 ⊇ 客户端 `PERSON_EDITABLE_FIELDS`，差集逐字钉死
 *      （两侧 **16 键同集** ⇒ 差集恒 `[]`、键数恒 16 / 16 —— 见 J6）。
 *   K  **负对照（S4）**：CARD 写失败 ⇒ 整单拒、`plan` 不返回、本地零写（零本地写入的反面证据）。
 *
 * 纪律：**不打印任何密钥 / 令牌 / 手机号原文**（只给长度与 sha256 摘要前 12 位）；
 * 密钥缺失时本进程**自签一枚离线密钥**（仅内存、从不落盘、从不打印）⇒ 套件恒可离线跑通；
 * 断言失败 ⇒ 退出码 1。
 */
/* **测试环境保护哨兵（硬防线）**：本套件只跑假 DB ＋ 注入路径，绝不碰真实 CARD / 云端。 */
process.env.XIAI_NO_REAL_CARD = '1'

import { createRequire } from 'node:module'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
/* **本地现签管理员令牌**（真源算法单点；密钥只从环境变量读，缺则本进程自签一枚离线密钥）。 */
import { signAdminToken } from './lib/sign-test-token.mjs'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const FUNCTION_DIR = path.join(ROOT, 'cloudfunctions/xiai-admin-token')

/* --------------------------------------------------------------------------- 0. 断言骨架 */
let total = 0
let passed = 0
const failedIds = []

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
  console.log(JSON.stringify({ id, case: testCase, pass, expected, actual }))
}

const shapeOf = (value) => Object.keys(value || {}).sort().join(',')
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')
const fingerprint = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
const DENIAL_SHAPE = 'message,ok,reason'

/* --------------------------------------------------------------------------- 1. 环境（离线）
   手机号 / 密钥**只从环境变量读**；缺 ⇒ 本进程自签一枚**离线密钥**（randomBytes，仅内存、
   从不打印、从不落盘）—— 本套件测的是**判定与回包形状**，不是密钥材料 ⇒ 恒可离线跑通。 */
const PHONE = String(process.env.XIAI_ADMIN_PHONE || '13000000001').trim()
/* 合成「非白名单」号（形态合法 11 位；与白名单号必不同）。 */
let OUTSIDER = '139' + '0'.repeat(7) + '7'
if (OUTSIDER === PHONE) OUTSIDER = '139' + '0'.repeat(7) + '8'
if (String(process.env.XIAI_ADMIN_TOKEN_SECRET || '').trim() === '') {
  /* 离线自签：随机 32 字符，仅存在于本进程内存（从不打印、从不落盘、不参与任何生产判定）。 */
  process.env.XIAI_ADMIN_TOKEN_SECRET = randomBytes(24).toString('base64url')
}
process.env.XIAI_ADMIN_PHONE = PHONE
process.env.XIAI_ADMIN_TOKEN_VERSION = process.env.XIAI_ADMIN_TOKEN_VERSION || '1'
process.env.XIAI_ADMIN_TOKEN_TTL_SECONDS = process.env.XIAI_ADMIN_TOKEN_TTL_SECONDS || '900'
/* 合成环境 Id：`readConfig` 只做形态门；本套件零网络 ⇒ 无副作用。 */
process.env.TCB_ENV = process.env.TCB_ENV || 'offline-harness-env'
/* 会话优先开关（V6-a）：本套件**恒走令牌路** ⇒ 显式关掉，避免依赖宿主 shell 的开关态。 */
process.env.XIAI_SESSION_AUTHORITY = 'off'

const ADMIN_TOKEN = signAdminToken({ phone: PHONE }).token
const OUTSIDER_TOKEN = signAdminToken({ phone: OUTSIDER }).token
console.log(
  JSON.stringify({
    harness: {
      secretSource: process.env.XIAI_ADMIN_TOKEN_SECRET.length >= 32 ? 'offline-synthesized' : 'env',
      adminTokenFingerprint: fingerprint(ADMIN_TOKEN),
      outsiderTokenFingerprint: fingerprint(OUTSIDER_TOKEN)
    }
  })
)

/* --------------------------------------------------------------------------- 2. 加载被测件 */
const fn = require(path.join(FUNCTION_DIR, 'index.js'))
const ops = require(path.join(FUNCTION_DIR, 'lib/ops.js'))
const configLib = require(path.join(FUNCTION_DIR, 'lib/config.js'))

const PERSON_ID = 'PR-OFFLINE-0001'
const STORE_ID = 'doc-person-1'

/** 基准行（含溯源 / 固定属性键，供「禁写键一字不动」取数）。 */
const BASE = {
  _id: STORE_ID,
  id: PERSON_ID,
  code: 'PR900000001',
  card_id: '900000001',
  name: '黃士陵',
  name_cht: '黃士陵',
  /* 本地 thin 行真有的姓名两键（`PERSON_FIELDS` 面）；繁体位 `*_cht` 本地行通常没有 ⇒ 刻意不加。 */
  family_name: '黃',
  given_name: '士陵',
  dynasty: '清',
  courtesy_name: '牧甫',
  courtesy_alt_names: ['季廣'],
  art_name: '匋齋',
  zhaihao: '師慎軒',
  zhaihao_alts: ['漢廬'],
  biehao_text: '別號一\n別號二',
  native_place: '安徽黟縣',
  birth_year: '1849',
  /* **成熟年代（本单）**：服务端已扩键；前端扩面单尚未落地 ⇒ 本行只作**回包白名单**取数基准。 */
  mature_year: '1850',
  death_year: '1908',
  biography: '小傳原文。',
  created_at: '2026-01-01T00:00:00.000Z',
  created_by: 'u-offline-seed',
  updated_at: '2026-01-02T00:00:00.000Z',
  source: 'seed',
  name_source: 'seed',
  proposal_id: 'pp-seed-1'
}

/* --------------------------------------------------------------------------- 3. 假 DB（内存）
   「零写入」的判据 = `stats.writes.length`；「零读」= `stats.reads`。**唯一写点**仍是被测件
   `lib/ops.js::persist()`（本假体只提供 SDK 同形的 `where().update()` / `doc().set()`）。 */
function createStore(seedRows) {
  const collections = {}
  const stats = { writes: [], reads: 0 }
  const reset = (rows) => {
    collections.xiai_persons = new Map()
    ;(rows || []).forEach((row) => collections.xiai_persons.set(row._id, structuredClone(row)))
    stats.writes.length = 0
    stats.reads = 0
  }
  const begin = () => {
    stats.writes.length = 0
    stats.reads = 0
  }
  const provider = () => ({
    collection(name) {
      const map = (collections[name] = collections[name] || new Map())
      return {
        where(match) {
          const hit = () => [...map.values()].filter((row) => Object.keys(match).every((key) => row[key] === match[key]))
          return {
            async get() {
              stats.reads += 1
              return { data: hit().map((row) => structuredClone(row)) }
            },
            async update(doc) {
              const rows = hit()
              rows.forEach((row) => Object.assign(row, doc))
              /* **S4 新口径取数点**：把 `persist()` 真正下发的 `doc` 一并记账 ⇒ 断言可直接读
                 「本地 update doc **只含 `updated_at`**」（属性键不落本地）。只加键、不改既有键。 */
              stats.writes.push({
                collection: name,
                action: 'update',
                match,
                count: rows.length,
                doc: doc && typeof doc === 'object' ? structuredClone(doc) : doc
              })
              return { updated: rows.length }
            }
          }
        },
        doc(id) {
          return {
            async get() {
              stats.reads += 1
              const row = map.get(id)
              return { data: row ? [structuredClone(row)] : [] }
            },
            async set(doc) {
              map.set(id, structuredClone(doc))
              stats.writes.push({ collection: name, action: 'set', id })
              return { updated: 1 }
            }
          }
        }
      }
    }
  })
  reset(seedRows)
  return {
    stats,
    provider,
    reset,
    begin,
    row: () => structuredClone(collections.xiai_persons.get(STORE_ID))
  }
}

const store = createStore([BASE])
ops.setOpsDbProvider(store.provider)

/* **可映射字段先写 CARD（本单推广；上一单只到 `mature_year`）**：`updatePerson` 里**实际变动且
   能映射到 CARD** 的字段（映射表 `XIAI_TO_CARD_FIELDS`，16 键**零例外**；**空值走 `clear` 通道**）
   会先打 CARD 主库 —— 本套件**离线**（哨兵 `XIAI_NO_REAL_CARD=1` 已置）⇒ 注入**假 transport ＋
   假密钥读点**，零真网；`CARD_CALLS` 留作读数（判读见 `scripts/verify-mature-year.mjs` 的 A / B / C 段）。 */
const cardPersonWrite = require(path.join(FUNCTION_DIR, 'lib/cardPersonWrite.js'))
const CARD_CALLS = []
cardPersonWrite.setCardSecretProvider(async () => ({
  key: 'offline-test-key',
  base_url: 'offline-fake-base',
  source: 'collection'
}))
/** **正路假传输**（恒 `ok:true`）：请求体原样入 `CARD_CALLS` ⇒ 断言可读「CARD 收到该键值」。 */
const okCardTransport = async (url, init) => {
  const body = JSON.parse(init.body)
  CARD_CALLS.push(body)
  return {
    status: 200,
    json: async () => ({
      ok: true,
      person_id: body.payload.person_id,
      version: 2,
      changed: Object.keys(body.payload.fields)
    })
  }
}
cardPersonWrite.setCardTransport(okCardTransport)
/** **负对照专用失败传输**（K 段）：HTTP 5xx ＋ 结构化失败回包（与真上游失败同形）；请求体同样入账。 */
const FAIL_CARD = { count: 0 }
const failCardTransport = async (url, init) => {
  FAIL_CARD.count += 1
  try {
    CARD_CALLS.push(JSON.parse(init.body))
  } catch (error) {
    /* 请求体不可解析也照样失败 —— 只计数、不吞失败语义。 */
  }
  return { status: 500, json: async () => ({ ok: false, code: 'UPSTREAM_ERROR' }) }
}

const nowS = () => Math.floor(Date.now() / 1000)
const ADMIN_IDENTITY = Object.freeze({
  uid: 'u-offline-admin',
  phone: PHONE,
  role: 'admin',
  identity_source: ops.IDENTITY_SOURCES.SERVER_TOKEN
})

/** 云函数入口调用（令牌路；`op:'updatePerson'`）。 */
const call = (payload, token) =>
  fn.main({ action: 'verify', token: token === undefined ? ADMIN_TOKEN : token, op: 'updatePerson', payload })
/** 直调 op 本体（取 `plan` 读数 —— `plan` 由 `index.js` 消费，外层回包恒不带）。 */
const direct = (payload, identity) => ops.OPS.updatePerson(payload, identity === undefined ? ADMIN_IDENTITY : identity, nowS())

/** 一次场景的干净起点：重置行 + 清零读写计数。 */
const fresh = (rows) => store.reset(rows === undefined ? [BASE] : rows)

/* ---------------------------------------------------------------------------
   **S4 新口径取数点**（属性真源只留 CARD；本地 `xiai_persons` 只推 `updated_at`）
   ① CARD 收到该键值 ⇒ 读 `CARD_CALLS` 里那份请求体的 `payload.fields`（夹具可读）；
   ② 本地 update doc **只含 `updated_at`** ⇒ 读假 DB 写账里 `persist()` 真正下发的 `doc`。
   `CARD_CALLS` 只增不清 ⇒ 每次调用**前**先取下标，再切本轮增量。
   --------------------------------------------------------------------------- */
/** 本地 `persist()` 下发的**最近一次** `update` doc（`null` ＝ 至今零本地写）。 */
const lastLocalUpdateDoc = () => {
  const updates = store.stats.writes.filter((entry) => entry.action === 'update')
  return updates.length > 0 ? updates[updates.length - 1].doc : null
}
/** 上述 doc 的键面（字典序；`persist` 未跑 ⇒ `[]`）。 */
const localDocKeys = () => Object.keys(lastLocalUpdateDoc() || {}).sort()
/** 自 `mark` 起新增的 CARD 请求。 */
const cardCallsSince = (mark) => CARD_CALLS.slice(mark)
/** 本轮那次 CARD 请求的 `payload.fields`（本轮零调用 ⇒ `null`）。 */
const cardFieldsOf = (calls) => {
  const last = calls[calls.length - 1]
  return last && last.payload && typeof last.payload === 'object' ? last.payload.fields : null
}
/** 本轮那次 CARD 请求的 `payload.clear`（清空键名单；纯写调用 / 零调用 ⇒ `undefined`）。 */
const cardClearOf = (calls) => {
  const last = calls[calls.length - 1]
  return last && last.payload && typeof last.payload === 'object' ? last.payload.clear : undefined
}

/* ===========================================================================
   A. 越权 ⇒ FORBIDDEN 且**零写入**（读面 / 写面都无 DB 写调用）
   =========================================================================== */
console.log(JSON.stringify({ section: 'A', title: '越权零写入：非管理员 / 无令牌 / 身份不可用' }))
fresh()
const A1 = await call({ person_id: PERSON_ID, courtesy_name: '篡改' }, OUTSIDER_TOKEN)
check('A1', '非白名单手机号令牌 ⇒ FORBIDDEN', 'FORBIDDEN', A1.reason)
check('A2', '拒绝形状恰 3 键', DENIAL_SHAPE, shapeOf(A1))
check('A3', '零读零写（读面 / 写面都无 DB 调用）', { reads: 0, writes: 0 }, { reads: store.stats.reads, writes: store.stats.writes.length })
check('A4', '行原封未动（零写入的行证）', canon(BASE), canon(store.row()))

store.begin()
const A5 = await call({ person_id: PERSON_ID, courtesy_name: '篡改' }, '')
check('A5', '无令牌 ⇒ FORBIDDEN', 'FORBIDDEN', A5.reason)
check('A6', '无令牌 ⇒ 零读零写', { reads: 0, writes: 0 }, { reads: store.stats.reads, writes: store.stats.writes.length })

store.begin()
const A7 = await direct({ person_id: PERSON_ID, courtesy_name: '篡改' }, null)
check('A7', '身份不可用（非管理员身份）⇒ FORBIDDEN', 'FORBIDDEN', A7.reason)
check('A8', '身份门在读行之前 ⇒ 读面 / 写面零 DB 调用', { reads: 0, writes: 0 }, { reads: store.stats.reads, writes: store.stats.writes.length })
check('A9', '拒绝形状恰 3 键 ＋ reason ∈ 冻结表', true, shapeOf(A7) === DENIAL_SHAPE && configLib.REASONS[A7.reason] !== undefined)

store.begin()
const A10 = await call({ person_id: PERSON_ID, courtesy_name: '篡改', uid: 'u-spoof' }, OUTSIDER_TOKEN)
check('A10', '载荷夹带身份类键（`uid`）＋ 非管理员 ⇒ 仍 FORBIDDEN 且零写入', { reason: 'FORBIDDEN', writes: 0 }, { reason: A10.reason, writes: store.stats.writes.length })

/* ===========================================================================
   B. 封闭键面：未知键 / 明令禁写键 ⇒ INVALID_FIELD ＋ 零写入（逐字指名）
   =========================================================================== */
console.log(JSON.stringify({ section: 'B', title: '封闭键面：未知键与禁写键一律拒且零写入' }))
const FORBIDDEN_SAMPLE = ['card_id', 'created_by', '_id', 'name_source', 'proposal_id']
for (const key of FORBIDDEN_SAMPLE) {
  fresh()
  const result = await call({ person_id: PERSON_ID, courtesy_name: '改', [key]: 'spoof' })
  check(`B-${key}`, `禁写键 \`${key}\` ⇒ INVALID_FIELD 且零写入`, { reason: 'INVALID_FIELD', writes: 0 }, { reason: result.reason, writes: store.stats.writes.length })
  check(`B-${key}-named`, `拒绝文案**逐字指名** \`${key}\`（不静默丢键）`, true, String(result.message).includes(key))
}
fresh()
const B_unknown = await call({ person_id: PERSON_ID, totally_unknown: 1 })
check('B-unknown', '未知键 ⇒ INVALID_FIELD 且零写入', { reason: 'INVALID_FIELD', writes: 0 }, { reason: B_unknown.reason, writes: store.stats.writes.length })
fresh()
const B_noId = await call({ courtesy_name: '改' })
check('B-no-id', '缺 `person_id` ⇒ MISSING_REQUIRED 且零写入', { reason: 'MISSING_REQUIRED', writes: 0 }, { reason: B_noId.reason, writes: store.stats.writes.length })
check('B-face', '静态：封闭键面 ＝ 身份键 ＋ 16 可写字段（17）；回包白名单恰 16（姓名四键入、`renowned_name` 补入；`name` / `name_cht` / `dynasty` 出）', { allowed: 17, row: 16 }, { allowed: ops.PERSON_EDIT_ALLOWED_KEYS.length, row: ops.PERSON_EDIT_ROW_KEYS.length })
check('B-face-mature', '静态：`mature_year` 同时在单值表 / 封闭键面 / 回包白名单三面', { limit: 20, allowed: true, row: true }, { limit: ops.PERSON_EDIT_STRING_LIMITS.mature_year, allowed: ops.PERSON_EDIT_ALLOWED_KEYS.indexOf('mature_year') !== -1, row: ops.PERSON_EDIT_ROW_KEYS.indexOf('mature_year') !== -1 })
check('B-forbidden-static', '静态：五个必拒键全部登记在 `PERSON_EDIT_FORBIDDEN_KEYS`', true, FORBIDDEN_SAMPLE.every((key) => ops.PERSON_EDIT_FORBIDDEN_KEYS.indexOf(key) !== -1))

/* ===========================================================================
   C. 逐字段长度边界（13 个单值字段 × 恰上限 ok / 上限+1 拒）
   **S4 新口径**：属性真源只在 CARD ⇒ 「恰上限 ⇒ 写入成功」改成**双向断言** ——
   ① CARD 收到该键值（夹具可读）**且** ② 本地 update doc **只含 `updated_at`**
   （该属性键一字不落本地）**且** ③ 本地行该属性键原封（②的行证）。
   **`name_cht` 例外分支作废（本单）**：姓名四键入、`name` / `name_cht` / `dynasty` 出 ⇒
   13 个单值字段**全部同名直映**、零例外 ⇒ 每条①恒断「CARD 收到该键值 ＋ 恰 1 次调用」。
   =========================================================================== */
console.log(JSON.stringify({ section: 'C', title: '长度边界：恰上限 ⇒ CARD 收到该键值 ＋ 本地只推 updated_at；上限+1 拒且零写入' }))
for (const [key, limit] of Object.entries(ops.PERSON_EDIT_STRING_LIMITS)) {
  fresh()
  const atLimit = '字'.repeat(limit)
  const cardMark = CARD_CALLS.length
  const okResult = await call({ person_id: PERSON_ID, [key]: atLimit })
  const cardCalls = cardCallsSince(cardMark)
  const cardFields = cardFieldsOf(cardCalls)
  check(
    `C-${key}-ok`,
    `${key} 恰 ${limit} 字 ⇒ 写入成功：**CARD 收到该键值**（夹具可读 payload.fields，恰 1 次调用）` +
      ' **且** 本地 update doc 只含 `updated_at`（该属性键不落本地）**且** 本地行该属性原封',
    {
      ok: true,
      changed: true,
      cardCalls: 1,
      cardValue: atLimit,
      localDocKeys: ['updated_at'],
      rowUntouched: true
    },
    {
      ok: okResult.ok === true,
      changed: Array.isArray(okResult.changed) && okResult.changed.indexOf(key) !== -1,
      cardCalls: cardCalls.length,
      cardValue: cardFields ? cardFields[key] : undefined,
      localDocKeys: localDocKeys(),
      rowUntouched: canon(store.row()[key]) === canon(BASE[key])
    }
  )
  fresh()
  const overResult = await call({ person_id: PERSON_ID, [key]: '字'.repeat(limit + 1) })
  check(
    `C-${key}-over`,
    `${key} ${limit + 1} 字 ⇒ INVALID_VALUE 且零写入`,
    { reason: 'INVALID_VALUE', writes: 0 },
    { reason: overResult.reason, writes: store.stats.writes.length }
  )
}

/* ===========================================================================
   D. 控制字符与尖括号（**实测行为**）
   =========================================================================== */
console.log(JSON.stringify({ section: 'D', title: '控制字符 / 尖括号：换行只在多行字段放行、尖括号一律拒' }))
const D_CASES = [
  ['D1', 'family_name 含换行 ⇒ INVALID_VALUE（单行字段禁换行）', { family_name: '甲\n乙' }, 'INVALID_VALUE'],
  ['D2', 'family_name 含制表符 ⇒ **放行**（实测：制表符一律允许）', { family_name: '甲\t乙' }, 'ok'],
  ['D3', 'biography 含换行 ⇒ **放行**（多行字段）', { biography: '甲\n乙' }, 'ok'],
  ['D4', 'biehao_text 含换行 / 回车 ⇒ **放行**（多行字段）', { biehao_text: '甲\r\n乙' }, 'ok'],
  ['D5', 'biography 含 `<` ⇒ INVALID_VALUE（尖括号一律拒）', { biography: '甲<乙' }, 'INVALID_VALUE'],
  ['D6', 'family_name 含 `>` ⇒ INVALID_VALUE（尖括号一律拒）', { family_name: '甲>乙' }, 'INVALID_VALUE'],
  ['D7', 'biography 含 C0 控制字符（BEL）⇒ INVALID_VALUE', { biography: '甲\u0007乙' }, 'INVALID_VALUE'],
  ['D8', '数组项含换行 ⇒ INVALID_VALUE（数组项不允许多行）', { courtesy_alt_names: ['甲\n乙'] }, 'INVALID_VALUE'],
  ['D9', '数组项含 `<` ⇒ INVALID_VALUE', { courtesy_alt_names: ['甲<乙'] }, 'INVALID_VALUE']
]
for (const [id, title, patch, want] of D_CASES) {
  fresh()
  const result = await call(Object.assign({ person_id: PERSON_ID }, patch))
  const actual = want === 'ok' ? (result.ok === true ? 'ok' : result.reason) : result.reason
  check(id, title, want, actual)
  if (want === 'INVALID_VALUE') {
    check(`${id}-zero-write`, `${id}：值域拒绝 ⇒ 零写入`, 0, store.stats.writes.length)
  }
}

/* ===========================================================================
   E. 数组：去重保序 ＋ 去空项 ＋ 项数 / 项长边界
   **S4 新口径**：数组属性同样**只落 CARD** ⇒ 「落库」改成「CARD 收到该数组值 ＋
   本地 update doc 只含 `updated_at` ＋ 本地行该数组原封」；`null` ＝ 清除那条改断
   「`changed` 报该键 ＋ **CARD 收到 `clear:['courtesy_alt_names']` 恰 1 次调用**
   （clear 通道已接线，空值不再「同步不到 CARD」）＋ 本地 doc 只含 `updated_at`」。
   =========================================================================== */
console.log(JSON.stringify({ section: 'E', title: '数组：去重保序、空项剔除、>20 项 / 41 字项拒（CARD 收数组、本地只推 updated_at）' }))
fresh()
const E1_CARD_MARK = CARD_CALLS.length
const E1 = await call({ person_id: PERSON_ID, courtesy_alt_names: ['乙', '甲', '', '乙', '丙', '   '] })
const E1_CARD_CALLS = cardCallsSince(E1_CARD_MARK)
check('E1', '数组去重保序 ＋ 空项剔除 ⇒ **CARD 收到** `["乙","甲","丙"]`（夹具可读 `payload.fields`）**且** 本地 update doc 只含 `updated_at`（数组不落本地）**且** 本地行数组原封', {
  ok: true,
  changed: true,
  cardCalls: 1,
  cardValue: ['乙', '甲', '丙'],
  localDocKeys: ['updated_at'],
  rowUntouched: ['季廣']
}, {
  ok: E1.ok === true,
  changed: Array.isArray(E1.changed) && E1.changed.indexOf('courtesy_alt_names') !== -1,
  cardCalls: E1_CARD_CALLS.length,
  cardValue: (cardFieldsOf(E1_CARD_CALLS) || {}).courtesy_alt_names,
  localDocKeys: localDocKeys(),
  rowUntouched: store.row().courtesy_alt_names
})
check('E1b', '回包 `changed` 含 `courtesy_alt_names`', true, Array.isArray(E1.changed) && E1.changed.indexOf('courtesy_alt_names') !== -1)

fresh()
const E2_CARD_MARK = CARD_CALLS.length
const E2 = await call({ person_id: PERSON_ID, courtesy_alt_names: Array.from({ length: 20 }, (_, i) => `別${i}`) })
const E2_CARD_CALLS = cardCallsSince(E2_CARD_MARK)
check('E2', '恰 20 项 ⇒ ok（项数边界）**且** CARD 收到**恰 20 项** **且** 本地 update doc 只含 `updated_at`', {
  ok: true,
  cardCount: 20,
  localDocKeys: ['updated_at']
}, {
  ok: E2.ok === true,
  cardCount: ((cardFieldsOf(E2_CARD_CALLS) || {}).courtesy_alt_names || []).length,
  localDocKeys: localDocKeys()
})

fresh()
const E3 = await call({ person_id: PERSON_ID, courtesy_alt_names: Array.from({ length: 21 }, (_, i) => `別${i}`) })
check('E3', '21 项 ⇒ INVALID_VALUE 且零写入', { reason: 'INVALID_VALUE', writes: 0 }, { reason: E3.reason, writes: store.stats.writes.length })

fresh()
const E4_CARD_MARK = CARD_CALLS.length
const E4 = await call({ person_id: PERSON_ID, courtesy_alt_names: ['字'.repeat(40)] })
const E4_CARD_CALLS = cardCallsSince(E4_CARD_MARK)
check('E4', '单项恰 40 字 ⇒ ok（项长边界）**且** CARD 收到的首项**恰 40 字** **且** 本地 update doc 只含 `updated_at`', {
  ok: true,
  cardItemLen: 40,
  localDocKeys: ['updated_at']
}, {
  ok: E4.ok === true,
  cardItemLen: (((cardFieldsOf(E4_CARD_CALLS) || {}).courtesy_alt_names || [])[0] || '').length,
  localDocKeys: localDocKeys()
})

fresh()
const E5 = await call({ person_id: PERSON_ID, courtesy_alt_names: ['字'.repeat(41)] })
check('E5', '单项 41 字 ⇒ INVALID_VALUE 且零写入', { reason: 'INVALID_VALUE', writes: 0 }, { reason: E5.reason, writes: store.stats.writes.length })

fresh()
const E6 = await call({ person_id: PERSON_ID, zhaihao_alts: Array.from({ length: 21 }, (_, i) => `齋${i}`) })
check('E6', '`zhaihao_alts` 21 项 ⇒ INVALID_VALUE 且零写入', { reason: 'INVALID_VALUE', writes: 0 }, { reason: E6.reason, writes: store.stats.writes.length })

fresh()
const E7 = await call({ person_id: PERSON_ID, courtesy_alt_names: '不是陣列' })
check('E7', '数组字段传非数组 ⇒ INVALID_VALUE 且零写入', { reason: 'INVALID_VALUE', writes: 0 }, { reason: E7.reason, writes: store.stats.writes.length })

fresh()
const E8_CARD_MARK = CARD_CALLS.length
const E8 = await call({ person_id: PERSON_ID, courtesy_alt_names: null })
const E8_CARD_CALLS = cardCallsSince(E8_CARD_MARK)
check('E8', '数组传 `null` ＝ 清除 ⇒ `changed` 报该键 **且** CARD 收到 `clear:[\"courtesy_alt_names\"]` 恰 1 次调用（`fields` 恒 `{}`）**且** 本地 update doc 只含 `updated_at`（数组不落本地、本地行原封）', {
  ok: true,
  changed: true,
  cardCalls: 1,
  cardClear: ['courtesy_alt_names'],
  cardFields: {},
  localDocKeys: ['updated_at'],
  rowUntouched: ['季廣']
}, {
  ok: E8.ok === true,
  changed: Array.isArray(E8.changed) && E8.changed.indexOf('courtesy_alt_names') !== -1,
  cardCalls: E8_CARD_CALLS.length,
  cardClear: cardClearOf(E8_CARD_CALLS),
  cardFields: cardFieldsOf(E8_CARD_CALLS),
  localDocKeys: localDocKeys(),
  rowUntouched: store.row().courtesy_alt_names
})

/* ===========================================================================
   F. 空串 ＝ 清除；未传 ＝ 一字不改（严格区分）
   **clear 新口径（本单接线）**：清除同样**不落本地**（属性一律不落），但**空值改走 clear 通道**
   ⇒ 清除那几条改断「`changed` 报该键（present 参与判定）＋ **CARD 收到 `clear:['键']` 恰 1 次
   调用** ＋ 本地 update doc 只含 `updated_at` ＋ 本地行原值原封」；「未传不改」仍由 F4 逐键盯死；
   **新增两条**：F6「清空 ＋ 有值同单**一次** CARD 调用（`clear` 与 `fields` 同载荷）」、
   F7「CARD 清空失败 ⇒ **整单拒**（零本地写、不产 plan）」。
   =========================================================================== */
console.log(JSON.stringify({ section: 'F', title: '空串 / null ＝ 清除（changed 报键、CARD 收 clear 1 次调用、本地只推 updated_at）／ 未传不改' }))
fresh()
const F1_CARD_MARK = CARD_CALLS.length
const F1 = await call({ person_id: PERSON_ID, family_name: '' })
const F1_CARD_CALLS = cardCallsSince(F1_CARD_MARK)
check('F1', '空串 ＝ 清除 ⇒ `changed` 含 `family_name` **且** CARD 收到 `clear:[\"family_name\"]` 恰 1 次调用（`fields` 恒 `{}`）**且** 本地 update doc 只含 `updated_at`（`family_name` 不落本地、本地行原值原封）', {
  changed: true,
  cardCalls: 1,
  cardClear: ['family_name'],
  cardFields: {},
  localDocKeys: ['updated_at'],
  stored: BASE.family_name
}, {
  changed: Array.isArray(F1.changed) && F1.changed.indexOf('family_name') !== -1,
  cardCalls: F1_CARD_CALLS.length,
  cardClear: cardClearOf(F1_CARD_CALLS),
  cardFields: cardFieldsOf(F1_CARD_CALLS),
  localDocKeys: localDocKeys(),
  stored: store.row().family_name
})

fresh()
const F2_CARD_MARK = CARD_CALLS.length
const F2 = await call({ person_id: PERSON_ID, family_name: null })
const F2_CARD_CALLS = cardCallsSince(F2_CARD_MARK)
check('F2', '`null` 与空串同义 ＝ 清除 ⇒ `changed` 含 `family_name` **且** CARD 收到 `clear:[\"family_name\"]` 恰 1 次调用 **且** 本地 update doc 只含 `updated_at`（本地行原值原封）', {
  changed: true,
  cardCalls: 1,
  cardClear: ['family_name'],
  localDocKeys: ['updated_at'],
  stored: BASE.family_name
}, {
  changed: Array.isArray(F2.changed) && F2.changed.indexOf('family_name') !== -1,
  cardCalls: F2_CARD_CALLS.length,
  cardClear: cardClearOf(F2_CARD_CALLS),
  localDocKeys: localDocKeys(),
  stored: store.row().family_name
})

fresh()
const F3_CARD_MARK = CARD_CALLS.length
const F3 = await call({ person_id: PERSON_ID, courtesy_alt_names: [] })
const F3_CARD_CALLS = cardCallsSince(F3_CARD_MARK)
check('F3', '空数组 ＝ 清除 ⇒ `changed` 含该键 **且** CARD 收到 `clear:[\"courtesy_alt_names\"]` 恰 1 次调用 **且** 本地 update doc 只含 `updated_at`（本地行数组原封）', {
  changed: true,
  cardCalls: 1,
  cardClear: ['courtesy_alt_names'],
  localDocKeys: ['updated_at'],
  stored: ['季廣']
}, {
  changed: Array.isArray(F3.changed) && F3.changed.indexOf('courtesy_alt_names') !== -1,
  cardCalls: F3_CARD_CALLS.length,
  cardClear: cardClearOf(F3_CARD_CALLS),
  localDocKeys: localDocKeys(),
  stored: store.row().courtesy_alt_names
})

fresh()
await call({ person_id: PERSON_ID, courtesy_name: '改名' })
const untouchedKeys = Object.keys(BASE).filter((key) => key !== 'courtesy_name' && key !== 'updated_at')
const drift = untouchedKeys.filter((key) => canon(store.row()[key]) !== canon(BASE[key]))
check('F4', '只传 `courtesy_name` ⇒ 其余字段（含 `name` / `dynasty` / `biography` / 数组 / 溯源键）**一字不改**', [], drift)

fresh()
const F5_CARD_MARK = CARD_CALLS.length
const F5 = await call({ person_id: PERSON_ID, native_place: '' })
const F5_CARD_CALLS = cardCallsSince(F5_CARD_MARK)
check('F5', '空串清除与「未传不改」严格区分：`native_place` 被 `changed` 报出（present 参与判定）**且** CARD 收到 `clear:[\"native_place\"]` 恰 1 次调用 **且** 本地 update doc 只含 `updated_at`（`native_place` / `name` / `dynasty` 本地原值原封）', {
  changed: true,
  cardCalls: 1,
  cardClear: ['native_place'],
  localDocKeys: ['updated_at'],
  native_place: BASE.native_place,
  name: BASE.name,
  dynasty: BASE.dynasty
}, {
  changed: Array.isArray(F5.changed) && F5.changed.indexOf('native_place') !== -1,
  cardCalls: F5_CARD_CALLS.length,
  cardClear: cardClearOf(F5_CARD_CALLS),
  localDocKeys: localDocKeys(),
  native_place: store.row().native_place,
  name: store.row().name,
  dynasty: store.row().dynasty
})

/* --- F6：清空 ＋ 有值**同单** ⇒ 恰 1 次 CARD 调用（`clear` 与 `fields` 同一载荷） --- */
fresh()
const F6_CARD_MARK = CARD_CALLS.length
const F6 = await call({ person_id: PERSON_ID, family_name: '', courtesy_name: '新號' })
const F6_CARD_CALLS = cardCallsSince(F6_CARD_MARK)
check('F6', '清空 ＋ 有值**同单** ⇒ **恰 1 次** CARD 调用，同一载荷 `clear:[\"family_name\"]` ＋ `fields:{courtesy_name:\"新號\"}`（单文档原子、不拆两次）**且** 本地 update doc 只含 `updated_at`（两键本地原值原封）', {
  ok: true,
  changed: ['courtesy_name', 'family_name'],
  cardCalls: 1,
  cardClear: ['family_name'],
  cardFields: { courtesy_name: '新號' },
  localDocKeys: ['updated_at'],
  stored: { family_name: BASE.family_name, courtesy_name: BASE.courtesy_name }
}, {
  ok: F6.ok === true,
  changed: (F6.changed || []).slice().sort(),
  cardCalls: F6_CARD_CALLS.length,
  cardClear: cardClearOf(F6_CARD_CALLS),
  cardFields: cardFieldsOf(F6_CARD_CALLS),
  localDocKeys: localDocKeys(),
  stored: { family_name: store.row().family_name, courtesy_name: store.row().courtesy_name }
})

/* --- F7：CARD 清空失败 ⇒ 整单拒（零本地写、不产 plan；负对照） --- */
fresh()
const F7_CARD_MARK = CARD_CALLS.length
const F7_FAIL_MARK = FAIL_CARD.count
let F7 = null
cardPersonWrite.setCardTransport(failCardTransport)
try {
  F7 = await call({ person_id: PERSON_ID, family_name: '' })
} finally {
  cardPersonWrite.setCardTransport(okCardTransport)
}
const F7_CARD_CALLS = cardCallsSince(F7_CARD_MARK)
check('F7', 'CARD 清空失败（HTTP 5xx）⇒ **整单拒**：回包恰 3 键 ＋ `reason` ＝ `STORAGE_UNAVAILABLE` ＋ 无 `plan` / 无 `row` ＋ 本地零写且行原封 **且** CARD 确被调用 1 次（`clear` 载荷已发出、失败发生在任何本地写之前）', {
  shape: DENIAL_SHAPE,
  ok: false,
  reason: 'STORAGE_UNAVAILABLE',
  hasPlan: false,
  hasRow: false,
  writes: 0,
  rowUntouched: true,
  cardCalls: 1,
  failCalls: 1
}, {
  shape: shapeOf(F7),
  ok: F7 && F7.ok,
  reason: F7 && F7.reason,
  hasPlan: 'plan' in (F7 || {}),
  hasRow: 'row' in (F7 || {}),
  writes: store.stats.writes.length,
  rowUntouched: canon(store.row()) === canon(BASE),
  cardCalls: F7_CARD_CALLS.length,
  failCalls: FAIL_CARD.count - F7_FAIL_MARK
})

/* ===========================================================================
   G. 时间戳与禁写键
   =========================================================================== */
console.log(JSON.stringify({ section: 'G', title: '`created_at` / `created_by` 不变、`updated_at` 推前、禁写键不动' }))
fresh()
const G1 = await call({ person_id: PERSON_ID, art_name: '改齋' })
const G_ROW = store.row()
check('G1', '`created_at` 与种子逐字相同', BASE.created_at, G_ROW.created_at)
check('G2', '`created_by` 与种子逐字相同', BASE.created_by, G_ROW.created_by)
check(
  'G3',
  '`updated_at` 取服务端时钟：ISO 形态且**推前**于种子',
  true,
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(String(G_ROW.updated_at)) && String(G_ROW.updated_at) > String(BASE.updated_at)
)
check('G4', '回包 `row.updated_at` 与落库行同值（服务端权威）', G_ROW.updated_at, G1.row && G1.row.updated_at)
const IMMUTABLE = ['_id', 'id', 'code', 'card_id', 'source', 'name_source', 'proposal_id', 'created_at', 'created_by']
check('G5', '固定属性 / 溯源键全部与种子逐字相同', [], IMMUTABLE.filter((key) => canon(G_ROW[key]) !== canon(BASE[key])))

/* ===========================================================================
   H. 无实质变化 ⇒ ok:true ＋ changed:[] ＋ plan:null ＋ 零写入
   =========================================================================== */
console.log(JSON.stringify({ section: 'H', title: '无实质变化：不谎报写入、不推 updated_at' }))
fresh()
const H1 = await direct({ person_id: PERSON_ID, family_name: BASE.family_name })
check('H1', '同值写入 ⇒ `ok:true`', true, H1.ok === true)
check('H2', '`changed` 恰 `[]`', [], H1.changed)
check('H3', '`plan` 恰 `null`（无落盘计划）', null, H1.plan)
fresh()
const H4 = await direct({ person_id: PERSON_ID, family_name: BASE.family_name, courtesy_alt_names: ['季廣'] })
check('H4', '数组同值（归一后同形）⇒ 仍无变化', { ok: true, changed: [], plan: null }, { ok: H4.ok === true, changed: H4.changed, plan: H4.plan })
check('H5', '两种无变化路径均零写入', 0, store.stats.writes.length)
fresh()
const H6 = await call({ person_id: PERSON_ID, family_name: BASE.family_name })
check('H6', '云函数入口：无变化 ⇒ `ok:true` ＋ `changed:[]` ＋ 回包**无 `plan` 键** ＋ 零写入', { ok: true, changed: [], hasPlan: false, writes: 0 }, { ok: H6.ok === true, changed: H6.changed, hasPlan: 'plan' in H6, writes: store.stats.writes.length })
check('H7', '无变化不推 `updated_at`（行未被碰）', canon(BASE), canon(store.row()))

/* ===========================================================================
   I. 回包形状：`plan` 零外传、`row` 只带白名单字段
   =========================================================================== */
console.log(JSON.stringify({ section: 'I', title: '回包形状：plan 恒不外传、row 白名单封闭' }))
fresh()
const I1 = await call({ person_id: PERSON_ID, art_name: '改齋' })
check('I1', '成功回包**无 `plan` 键**（`plan` 由 `index.js` 消费）', false, 'plan' in I1)
const EXPECTED_ROW_KEYS = [...ops.PERSON_EDIT_ROW_KEYS, '_id', 'updated_at'].sort()
check('I2', '`row` 键面恰 ＝ 16 白名单字段 ＋ `_id` ＋ `updated_at`', EXPECTED_ROW_KEYS, Object.keys(I1.row || {}).sort())
const LEAK_KEYS = ['code', 'card_id', 'created_by', 'created_at', 'source', 'name_source', 'proposal_id', 'id']
check('I3', '`row` 零内部 / 溯源 / 身份键', [], LEAK_KEYS.filter((key) => key in (I1.row || {})))
check('I4', '`changed` 只含白名单字段名（⊆ 16 字段面）', true, (I1.changed || []).every((key) => ops.PERSON_EDIT_ROW_KEYS.indexOf(key) !== -1))
fresh()
const I5 = await call({ person_id: PERSON_ID, family_name: '字'.repeat(9999) })
check('I5', '拒绝回包无 `row` / 无 `plan`（恰 3 键）', { hasRow: false, hasPlan: false, shape: DENIAL_SHAPE }, { hasRow: 'row' in I5, hasPlan: 'plan' in I5, shape: shapeOf(I5) })
check('I6', '成功回包带 `authority` ＝ `SERVER`（服务端权威行）', 'SERVER', I1.authority)

/* ===========================================================================
   J. 静态接线：客户端写面单点 ＋ 两侧白名单同集（不立第二套）
   =========================================================================== */
console.log(JSON.stringify({ section: 'J', title: '静态接线：写面单点、判定单点、两侧键面同集' }))
const PERSONS_SRC = read('src/services/persons.js')
const ADMIN_SRC = read('src/services/admin.js')
const VIEW_SRC = read('src/views/PersonDetailView.vue')

function countOf(text, needle) {
  return text.split(needle).length - 1
}

/** 剥注释（`<!-- -->` / `/* *\/` / 行首 `//`、`*`）—— 产品件注释里逐字写着这些标识符，
    不剥会把说明当实码（口径照本仓既有套件 `verify-admin-buttons.mjs`）。 */
function stripComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n')
}
const PERSONS_CLEAN = stripComments(PERSONS_SRC)
const VIEW_CLEAN = stripComments(VIEW_SRC)
check('J1', '`updatePersonInfo` 定义恰 1 处（`src/services/persons.js`）', ['src/services/persons.js'], filesWith(/export async function updatePersonInfo\(/))
check('J2', '`canEditPersonInfo` 定义恰 1 处（同一文件）', ['src/services/persons.js'], filesWith(/export function canEditPersonInfo\(/))
check(
  'J3',
  '调用点只有详情页（剥注释后 `persons.updatePersonInfo(` / `persons.canEditPersonInfo(` 恰 1 ＋ 1，零第二处调用）',
  { update: 1, edit: 1, files: ['src/views/PersonDetailView.vue'] },
  {
    update: countOf(VIEW_CLEAN, 'persons.updatePersonInfo('),
    edit: countOf(VIEW_CLEAN, 'persons.canEditPersonInfo('),
    files: filesWith(/persons\.(updatePersonInfo|canEditPersonInfo)\(/)
  }
)
check('J4', '写面单点：只经 `admin.js::adminWriteGate(\'updatePerson\')`，无第二条通道', { gate: 1, directChannel: 0 }, { gate: countOf(PERSONS_CLEAN, "adminWriteGate('updatePerson'"), directChannel: countOf(PERSONS_CLEAN, 'adminTokenChannel.gate(') })
check('J5', '`readoutKeys` 只声明 `changed`（`plan` 恒不索取、`gate.plan` 零读）', { readout: true, planLeak: 0 }, { readout: PERSONS_SRC.includes("readoutKeys: ['changed']"), planLeak: countOf(PERSONS_SRC, 'gate.plan') + countOf(PERSONS_SRC, "readoutKeys: ['plan']") })
const CLIENT_FIELDS = (() => {
  const start = PERSONS_SRC.indexOf('PERSON_EDITABLE_FIELDS = Object.freeze([')
  if (start === -1) return null
  const end = PERSONS_SRC.indexOf('])', start)
  return (PERSONS_SRC.slice(start, end).match(/'([a-z_]+)'/g) || []).map((x) => x.slice(1, -1))
})()
/* **J6（两侧 16 键同集，过渡期钉作废）**：客户端 `PERSON_EDITABLE_FIELDS` 与服务端
   `PERSON_EDIT_ROW_KEYS` 现已**同批改判为 16 键同集** —— 姓名四键（`family_name` /
   `given_name` / `family_name_cht` / `given_name_cht`）**入**，`name` / `name_cht` / `dynasty`
   **出**（S4-D 客户端已先去朝代、本批服务端随删；`mature_year` 两侧均在；
   `renowned_name` 于 2026-12-03 两侧同批补入）。
   ⇒ 断言改钉 **逐字等值**：① 客户端字段**全部**在服务端面内（不许客户端有服务端不认的键）；
   ② 服务端多出的键**恰为 `[]`**（不多不少，不再容 `dynasty` 过渡差集）；
   ③ 两侧键数恰 **16 / 16**。
   ⇒ 任一侧再悄悄增删键 ⇒ 本条**必红**（不静默放行）。 */
check(
  'J6',
  "客户端 `PERSON_EDITABLE_FIELDS` ⊆ 服务端 `PERSON_EDIT_ROW_KEYS`，且差集**恰为 `[]`**（两侧 16 键同集：姓名四键入、`renowned_name` 补入；`name` / `name_cht` / `dynasty` 出）",
  { clientSubset: true, extraExactly: [], server: 16, client: 16 },
  {
    clientSubset: (CLIENT_FIELDS || []).every((key) => ops.PERSON_EDIT_ROW_KEYS.indexOf(key) !== -1),
    extraExactly: ops.PERSON_EDIT_ROW_KEYS.filter((key) => (CLIENT_FIELDS || []).indexOf(key) === -1).sort(),
    server: ops.PERSON_EDIT_ROW_KEYS.length,
    client: (CLIENT_FIELDS || []).length
  }
)
check('J7', '服务层越权文案经 `ADMIN_LABEL` 插值（零硬编码身份词）', { adminJs: true, personsJs: true }, { adminJs: ADMIN_SRC.includes('${ADMIN_LABEL}寫入服務暫不可用'), personsJs: PERSONS_SRC.includes('${ADMIN_LABEL}寫入服務暫不可用') })
check('J8', '详情页入口 `data-action="person-edit"` 恰 1 处 ＋ `useEscToClose` 接线', { action: 1, esc: 1 }, { action: countOf(VIEW_SRC, 'data-action="person-edit"'), esc: countOf(VIEW_SRC, 'useEscToClose(') })
check('J9', '静态：样式补齐（遮罩 / 框 / 四组 / 错误行 / 就地反馈九类选择器齐备）', true, [
  '.person-edit-mask',
  '.person-edit-box {',
  '.person-edit-box__title',
  '.person-edit-box__lede',
  '.person-edit-box__error',
  '.person-edit-box__foot',
  '.person-edit-group {',
  '.person-edit-group__legend',
  '.person__edit-feedback'
].every((needle) => VIEW_SRC.includes(needle)))

/** 全 `src/**` 扫命中某正则的文件（零依赖、递归）。 */
function filesWith(pattern) {
  const hits = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.(js|vue|mjs)$/.test(name) && pattern.test(readFileSync(full, 'utf8'))) {
        hits.push(path.relative(ROOT, full).split(path.sep).join('/'))
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  return hits.sort()
}

/* ===========================================================================
   K. **负对照（S4）**：CARD 写失败 ⇒ 整单拒、`plan` 不返回、本地零写
   —— 「先 CARD、CARD 成功才产本地 plan」这条硬顺序的反面证据（正路读数在 C / E / F 段）。
   假传输换成 HTTP 5xx ＋ `{ok:false}`（与真上游失败同形），跑完**必还原**正路传输。
   =========================================================================== */
console.log(JSON.stringify({ section: 'K', title: '负对照：CARD 写失败 ⇒ 整单拒、plan 不返回、本地零写' }))
fresh()
const K_CARD_MARK = CARD_CALLS.length
const K_FAIL_MARK = FAIL_CARD.count
let K1 = null
cardPersonWrite.setCardTransport(failCardTransport)
try {
  K1 = await call({ person_id: PERSON_ID, courtesy_name: 'CARD必拒' })
} finally {
  cardPersonWrite.setCardTransport(okCardTransport)
}
const K_CARD_CALLS = cardCallsSince(K_CARD_MARK)
check('K1', 'CARD 写失败（HTTP 5xx）⇒ **整单拒**：回包**恰 3 键** ＋ `reason` ＝ `STORAGE_UNAVAILABLE` ＋ 文案**逐字回吐诊断码**（不吐密钥 / 不吐请求体）', {
  shape: DENIAL_SHAPE,
  ok: false,
  reason: 'STORAGE_UNAVAILABLE',
  diagnostic: true
}, {
  shape: shapeOf(K1),
  ok: K1 && K1.ok,
  reason: K1 && K1.reason,
  diagnostic: String((K1 && K1.message) || '').indexOf('UPSTREAM_ERROR') !== -1
})
check('K2', '拒绝回包**无 `plan` 键、无 `row` 键**（`plan` 由 `index.js` 消费 ⇒ 不返回即无落盘计划）', {
  hasPlan: false,
  hasRow: false
}, {
  hasPlan: 'plan' in (K1 || {}),
  hasRow: 'row' in (K1 || {})
})
check('K3', '本地**零写入** ＋ 行原封（写账 0、行 canon ＝ 种子）**且** CARD 确被调用一次（失败发生在任何本地写之前）', {
  writes: 0,
  rowUntouched: true,
  cardCalls: 1,
  failCalls: 1
}, {
  writes: store.stats.writes.length,
  rowUntouched: canon(store.row()) === canon(BASE),
  cardCalls: K_CARD_CALLS.length,
  failCalls: FAIL_CARD.count - K_FAIL_MARK
})

/* --------------------------------------------------------------------------- 汇总 */
ops.setOpsDbProvider(null)
console.log(JSON.stringify({ summary: { total, passed, failed: total - passed, failed_ids: failedIds } }))
if (failedIds.length > 0) process.exit(1)
