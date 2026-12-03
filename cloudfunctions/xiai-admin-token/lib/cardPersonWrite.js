'use strict'
/**
 * 玺爱 · 管理员编辑面 · **CARD 主库写客户端（多字段写回件）**
 * ----------------------------------------------------------------------------
 * 口径（人类裁定，本单硬要求）：印人字段的**主存储是 CARD**（另一 CloudBase 环境里的云函数
 * `card-api`，集合 `card_persons`）；xiai 侧 `xiai_persons` 只是镜像 ＋ 工作流。
 * 因此**管理员编辑的可映射属性也必须写回 CARD** —— 否则详情页 `getPersonCard`（CARD 优先）
 * 永远看不到该值。本文件是该写回的**唯一入口**（`lib/ops.js::OPS.updatePerson` 调用）。
 *
 * ① **字段映射表单点（本文件独占；调用方不得自造第二套）**：`XIAI_TO_CARD_FIELDS`
 *    （xiai 管理员可写键 ⇒ CARD `WRITABLE_FIELDS` 键）。上一轮只写 `mature_year` 一个键
 *    （`MATURE_YEAR_FIELDS`，已并入本表）；**本单推广到全部可映射字段**。
 * ② **只经 HTTP 通道**访问 CARD（跨环境 ⇒ 不能 `callFunction`）。请求形如
 *    `POST <CARD_API_URL>  {op:'updatePersonFields', key, payload}`；回包一律带 `ok`，
 *    错误为 `{ok:false, code, msg}`（上游码逐字透传）。
 * ③ **密钥 / 基址取法照 `xiai-user-token/lib/cardApi.js` 同一条链，不新造第二套**：
 *    密钥 ① `process.env.CARD_API_KEY` ② 集合 `xiai_server_secrets` 文档 `card_api` 的 `key`；
 *    基址 ① `process.env.CARD_API_URL` ② 同一文档的 `base_url`。
 *    **两者都没有 ⇒ `{ok:false, code:'CONFIG_MISSING'}`**（fail-closed：**绝不静默降级成
 *    「只写 xiai 本地」**）。集合读点由 `lib/ops.js` 经 `setCardSecretProvider()` 注入 ——
 *    本文件零集合句柄、零 SDK 字面（admin 侧唯一持有句柄的地方是 `lib/ops.js`）。
 * ④ **密钥永不入日志 / 永不入回包**：本文件**零日志输出**；`key` 只在请求体里出现一次，
 *    任何错误只回结构化 code，不含 key、不含请求体。
 * ⑤ **测试环境保护**：`XIAI_NO_REAL_CARD=1`（或 `NODE_ENV=test`）而**未注入**假传输 ⇒
 *    本文件**直接抛错、零请求**（防止测试进程误打生产 CARD；抛错由 `index.js` 转
 *    `STORAGE_UNAVAILABLE` ⇒ 依然零本地写入）。
 *
 * 顺序（硬定，由 `lib/ops.js` 保证）：**先 CARD、成功后再落本地 plan 写**；
 * CARD 失败 ⇒ 整单拒、零本地写入。本文件**只负责把 CARD 那一步做掉**，不碰任何本地写。
 *
 * ============================================================================
 * 字段映射表（xiai 键 ⇒ CARD 键）—— **单点可查**（真源＝下方 `XIAI_TO_CARD_FIELDS`）
 * ----------------------------------------------------------------------------
 * ┌────────────────────┬────────────────────┬──────────────────────────────────┐
 * │ xiai 键            │ CARD 键            │ 说明                             │
 * ├────────────────────┼────────────────────┼──────────────────────────────────┤
 * │ family_name        │ family_name        │ 同名直映（plain【姓】）          │
 * │ given_name         │ given_name         │ 同名直映（plain【名】）          │
 * │ family_name_cht    │ family_name_cht    │ 同名直映（繁体【姓】）           │
 * │ given_name_cht     │ given_name_cht     │ 同名直映（繁体【名】）           │
 * │ renowned_name      │ renowned_name      │ 同名直映（通称 / 享名）          │
 * │ courtesy_name      │ courtesy_name      │ 同名直映                         │
 * │ art_name           │ art_name           │ 同名直映                         │
 * │ zhaihao            │ zhaihao            │ 同名直映                         │
 * │ zhaihao_alts       │ zhaihao_alts       │ 同名直映（数组）                 │
 * │ native_place       │ native_place       │ 同名直映                         │
 * │ biehao_text        │ biehao_text        │ 同名直映                         │
 * │ biography          │ biography          │ 同名直映                         │
 * │ birth_year         │ birth_year         │ 同名直映                         │
 * │ mature_year        │ mature_year        │ 同名直映（上一单；已并入本表）   │
 * │ death_year         │ death_year         │ 同名直映                         │
 * │ courtesy_alt_names │ courtesy_alt_names │ 同名直映（数组）                 │
 * └────────────────────┴────────────────────┴──────────────────────────────────┘
 * ⇒ 恰 16 个 xiai 管理员可写键全部登记在册（**全部同名直映、零例外**），**无遗漏**；
 *   `scripts/verify-mature-year.mjs` 的 `S12` 机械断言 `PERSON_EDIT_ROW_KEYS` ⊆ 本表键面，
 *   xiai 侧再扩键而本表未跟 ⇒ 断言当场报红（不让映射静默漂移）。
 *
 * **姓名四键（本单改判；原 `name` / `name_cht` / `dynasty` 三键退场）**：详情页表单由
 * 「姓名」单框改成 **姓 / 名两框**，输入值**同值写入 plain ＋ 繁体两键** ⇒ CARD 收
 * `family_name` ＋ `family_name_cht`（或 `given_name` ＋ `given_name_cht`）**四键同值**。
 * 原来的 `name_cht` 例外（全名不猜拆字 ⇒ 不写 CARD）**随之作废** —— 拆字已由**表单侧**
 * 完成（用户明着填姓 / 名，本件零猜测）；全名 `name` 由姓＋名拼出，**不再作为可写键**。
 * `dynasty` 同批从服务端写面删除（S4-D 只删了客户端，至此**两侧键面逐字同集**）。
 *
 * **值类型**：**年份字段（`birth_year` / `mature_year` / `death_year`）以本地原样
 * （字符串或数字）送**，CARD 不校验（已知口径：card-api 把它们与 `birth_year` 走同一条
 * 无类型门的路径）；数组原样送；**本件不做任何转写、不夹取、不静默丢**。
 *
 * ============================================================================
 * **空值不写 ⇒ 「清空」无法同步到 CARD（已知局限，不隐藏）**
 * ----------------------------------------------------------------------------
 * xiai 语义：空串 / `null`（数组 `null` / `[]`）＝ **清除** ⇒ 本地落 `null`（数组落 `[]`）。
 * 本写件**不写空值覆盖**：`cardFieldsFromXiai()` 单点过滤掉空值（口径照 card-api 的
 * `isBlankValue`：`undefined` / `null` / 空串 / 纯空白 / 空数组 / 非有限数字）⇒
 * **清空只落本地，CARD 保留原值** ⇒ 详情页（CARD 优先）**仍显示旧值**，清空**同步不到 CARD**。
 * 要让清空也同步，必须另行开单（本单不猜、不写空值覆盖）。
 *
 * 如实记（免得把上游行为说错）：card-api `updatePersonFields` 里的 `isBlankValue` 跳过
 * **只作用于 `STRING_FIELDS`**（`gender` / `cbdb_id` / `years_lived` / `birth_era_text` /
 * `death_era_text` / `native_place_chs` / `biography_chs` / `family_name_cht` /
 * `given_name_cht` / `renowned_name`）—— 本表 16 个映射键里**恰有三个在其中**
 * （`family_name_cht` / `given_name_cht` / `renowned_name`：上游自己就不写空值），
 * 其余 13 键**不在** `STRING_FIELDS` 里，即 card-api
 * 对它们其实**接受 `null`**（会真的清掉 CARD 值）。所以「清空同步不到 CARD」是**本写件侧
 * 自加的口径**，不是上游强制；上游强制的那半边只覆盖 `STRING_FIELDS`（与本表的交集恰是
 * 上述三键）。
 */

/** CARD API 入口（运行时配置，代码内零域名；与 `cardApi.js` 同名同值）。 */
const CARD_URL_ENV = 'CARD_API_URL'

/** 单次请求超时（毫秒；与 `cardApi.js` 同值）。 */
const CARD_TIMEOUT_MS = 8000

/** 落 CARD `source` 的本编辑面标记 ⇒ card-api 把它写进 `updated_by`（本单硬要求：`xiai-admin-edit`）。 */
const CARD_UPDATED_BY = 'xiai-admin-edit'

/**
 * **字段映射表（xiai 键 ⇒ CARD 键）—— 唯一真源、单点可查**（表格式注释见文件头）。
 *
 * **零 `null` 例外**：16 键**全部同名直映**（原 `name_cht: null` 例外已随「姓 / 名两框」
 * 作废 —— 拆字由表单侧完成，本件零猜测）。
 * 键面＝ xiai 管理员可写全集 16 键（`xiai-admin-token/lib/ops.js::PERSON_EDIT_ROW_KEYS`）。
 * **通称 / 享名（2026-12-03）**：`renowned_name` 同名直映（不参与 `name` 重算）。
 * @type {Readonly<Record<string, string>>}
 */
const XIAI_TO_CARD_FIELDS = Object.freeze({
  /* **姓名四键（本单）**：plain 面 ＋ 繁体位各两键，同值直映；全名 `name` 不在表内。 */
  family_name: 'family_name',
  given_name: 'given_name',
  family_name_cht: 'family_name_cht',
  given_name_cht: 'given_name_cht',
  /* **通称 / 享名（2026-12-03）**：同名直映；空值走 `clear` 显式通道（不冲已有值）。 */
  renowned_name: 'renowned_name',
  courtesy_name: 'courtesy_name',
  art_name: 'art_name',
  zhaihao: 'zhaihao',
  zhaihao_alts: 'zhaihao_alts',
  native_place: 'native_place',
  biehao_text: 'biehao_text',
  biography: 'biography',
  birth_year: 'birth_year',
  mature_year: 'mature_year',
  death_year: 'death_year',
  courtesy_alt_names: 'courtesy_alt_names'
})

/**
 * 本写件的**封闭 CARD 字段面**（＝映射表的全部目标键，**恰 16 键**；由映射表派生，
 * **不另抄第二份**）。越界键一律不送：`cardUpdateFields` 见到面外键 ⇒ `INVALID_ARG`
 * （fail-closed —— 静默丢键会造出「本地有、CARD 无」的漂移，正是本单要修的病）。
 * 与上游 `card-api/lib/ops.js::WRITABLE_FIELDS` 的交集关系：这 16 键**逐字都在**其内
 * （`family_name_cht` / `given_name_cht` 于 2026-11-15 经 `STRING_FIELDS` 并入，见
 * `docs/card-person-cht-fields-ruling-2026-11-15.md`；`renowned_name` 于 2026-12-03
 * 双列基 `WRITABLE_FIELDS` ＋ `STRING_FIELDS`）。仓内镜像
 * `xiai-user-token/lib/cardApi.js::CARD_WRITABLE_FIELDS` 同批补 `renowned_name`。
 * @type {Readonly<string[]>}
 */
const CARD_WRITE_FACE = Object.freeze(Object.values(XIAI_TO_CARD_FIELDS).filter((key) => typeof key === 'string'))

/** 结构化判别码（上游同名码逐字透传；`TEST_GUARD` 为本文件独占）。 */
const CARD_CODES = Object.freeze({
  /** 密钥两条取法都没有 ⇒ fail-closed（**不降级**）。 */
  CONFIG_MISSING: 'CONFIG_MISSING',
  /** 网络异常 / 超时 / 非 JSON 回包 / 回包缺 `ok`（上游无此码，本文件独占）。 */
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  /** 入参不合（`person_id` 形态 / 字段面越界或为空 —— 本文件自己的前置校验）。 */
  INVALID_ARG: 'INVALID_ARG',
  /** 测试环境保护：设了哨兵（`XIAI_NO_REAL_CARD=1` / `NODE_ENV=test`）却未注入 transport ⇒ 抛错。 */
  TEST_GUARD: 'TEST_GUARD'
})

/**
 * **测试环境保护哨兵（硬防线）**：`XIAI_NO_REAL_CARD=1`（或 `NODE_ENV=test`）而
 * `setCardTransport()` **未注入** ⇒ **直接抛错、绝不发请求**（与 `cardApi.js` 同尺：
 * 静默失败会被断言吞掉，必须当场打断）。生产不设该变量 ⇒ 行为逐字不变。
 */
function testGuardError() {
  const error = new Error(
    'CARD_NETWORK_GUARD: 设了 XIAI_NO_REAL_CARD / NODE_ENV=test 但未注入 CARD transport —— 拒绝发起任何真实请求（测试必须注入假 CARD）。'
  )
  error.code = CARD_CODES.TEST_GUARD
  return error
}

/** 是否处于「禁止真网」的测试环境保护态（只看环境变量，不看其它状态）。 */
function testGuardArmed() {
  const env = process.env || {}
  return env.XIAI_NO_REAL_CARD === '1' || env.NODE_ENV === 'test'
}

/* ---------------------------------------------------------------------------
   注入缝（离线自检 / 宿主用；生产不注入 ⇒ 走真实 `fetch` ＋ `lib/ops.js` 供的密钥读点）
   --------------------------------------------------------------------------- */

let transport = null
let secretProvider = null

/**
 * 注入 HTTP 传输实现（`(url, init) => Promise<Response-like>`；传非函数 ⇒ 清除注入）。
 * @param {null|function(string, object):Promise<object>} fn
 */
function setCardTransport(fn) {
  transport = typeof fn === 'function' ? fn : null
}

/**
 * 注入密钥 / 基址读取实现（`async () => ({key, base_url, source})`；传非函数 ⇒ 清除注入）。
 * 生产由 `lib/ops.js` 在模块加载时注册（那里能取集合句柄；本文件不能）。
 * @param {null|function():Promise<{key:string, base_url?:string, source?:string}>} fn
 */
function setCardSecretProvider(fn) {
  secretProvider = typeof fn === 'function' ? fn : null
}

/* ---------------------------------------------------------------------------
   小工具（本文件自用；零循环依赖）
   --------------------------------------------------------------------------- */

function text(value) {
  if (value === undefined || value === null) return ''
  return String(value).trim()
}

/** CARD `person_id` 形态（九位数字串；`PR…` 形态属 xiai 本地编号，**不是** CARD 主键）。 */
function validPersonId(value) {
  const id = text(value)
  return /^\d{1,9}$/.test(id) ? id : ''
}

/**
 * **空值判定（口径照 card-api `isBlankValue`）**：`undefined` / `null` / 空串 / 纯空白 /
 * 空数组 / 非有限数字 ⇒ 空。**空值一律不写 CARD**（见文件头「空值不写」局限说明）。
 * @param {*} value
 * @returns {boolean}
 */
function isBlankCardValue(value) {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'number') return !Number.isFinite(value)
  return false
}

/* ---------------------------------------------------------------------------
   配置解析（按序：① env ② 注入的读点 ⇒ 集合 `xiai_server_secrets#card_api`）
   --------------------------------------------------------------------------- */

/**
 * 解析 CARD 运行期配置（**本文件唯一的配置读取点**；与 `cardApi.js::resolveCardConfig` 同链同序）。
 * 密钥：① `process.env.CARD_API_KEY` ② 注入读点的 `key`；基址：① `process.env.CARD_API_URL`
 * ② 注入读点的 `base_url`。**读点抛错 ⇒ 降级成「空」⇒ 调用方 `CONFIG_MISSING`（fail-closed）。**
 * @returns {Promise<{ok:true, key:string, baseUrl:string}>}
 */
async function resolveCardConfig() {
  const env = process.env || {}
  const envKey = text(env.CARD_API_KEY)
  const envBase = text(env[CARD_URL_ENV])
  let row = {}
  if (secretProvider) {
    try {
      const got = await secretProvider()
      row = got && typeof got === 'object' ? got : { key: got }
    } catch (error) {
      /* 读密钥失败**不**降级成真网（fail-closed）；错误文本里不含密钥 ⇒ 可安全丢弃。 */
      row = {}
    }
  }
  return {
    ok: true,
    key: envKey || text(row.key),
    baseUrl: envBase || text(row.base_url) || text(row.baseUrl)
  }
}

/* ---------------------------------------------------------------------------
   单次请求（唯一出口）：超时 / 网络异常 / 非 JSON ⇒ `UPSTREAM_ERROR`；上游码逐字透传
   --------------------------------------------------------------------------- */

/**
 * 调一次 CARD API（出口顺序与 `cardApi.js::request` 逐字同构：
 * ① 哨兵未注入 transport ⇒ **抛错**；② 密钥 / 基址缺 ⇒ `CONFIG_MISSING`（零请求）；
 * ③ 注入 transport 优先，否则真 `fetch` 打运行时基址）。
 * @param {string} op CARD op 名
 * @param {object} payload op 载荷
 * @returns {Promise<{ok:true, raw:object}|{ok:false, code:string, raw?:object}>}
 */
async function request(op, payload) {
  /* ① 硬防线：测试环境保护态下未注入假传输 ⇒ 当场抛错（**绝不**悄悄打生产）。 */
  if (!transport && testGuardArmed()) throw testGuardError()
  const config = await resolveCardConfig()
  if (!config.key) return { ok: false, code: CARD_CODES.CONFIG_MISSING }
  let doFetch = transport
  if (!doFetch) {
    /* ② 真网路径必须显式配好基址（代码内零域名 ⇒ 不配即拒绝，不猜）。 */
    if (!config.baseUrl) return { ok: false, code: CARD_CODES.CONFIG_MISSING }
    doFetch = typeof fetch === 'function' ? fetch : null
    if (!doFetch) return { ok: false, code: CARD_CODES.UPSTREAM_ERROR }
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), CARD_TIMEOUT_MS) : null
  let reply = null
  try {
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op, key: config.key, payload: payload && typeof payload === 'object' ? payload : {} })
    }
    if (controller) init.signal = controller.signal
    reply = await doFetch(config.baseUrl, init)
  } catch (error) {
    /* 超时与网络异常同一码；**错误对象不回吐**（防任何形态的密钥泄漏）。 */
    return { ok: false, code: CARD_CODES.UPSTREAM_ERROR }
  } finally {
    if (timer) clearTimeout(timer)
  }
  /* **HTTP 状态门（只判存在的状态码；注入式假体不设 `status` ⇒ 逐字跳过）**：
     非 2xx 一律 `UPSTREAM_ERROR` —— 网关 5xx / 404 的响应体常常**也是合法 JSON**。 */
  if (reply && typeof reply.status === 'number' && (reply.status < 200 || reply.status >= 300)) {
    return { ok: false, code: CARD_CODES.UPSTREAM_ERROR }
  }
  let body = null
  try {
    if (reply && typeof reply.json === 'function') body = await reply.json()
    else if (reply && typeof reply.text === 'function') body = JSON.parse(await reply.text())
    else body = reply
  } catch (error) {
    return { ok: false, code: CARD_CODES.UPSTREAM_ERROR }
  }
  if (!body || typeof body !== 'object') return { ok: false, code: CARD_CODES.UPSTREAM_ERROR }
  if (body.ok !== true) {
    return { ok: false, code: text(body.code) || CARD_CODES.UPSTREAM_ERROR, raw: body }
  }
  return { ok: true, raw: body }
}

/* ---------------------------------------------------------------------------
   对外写函数
   --------------------------------------------------------------------------- */

/**
 * **xiai 补丁 ⇒ CARD 字段面（映射 ＋ 空值过滤；本文件的投影单点）**。
 *
 * 按 `XIAI_TO_CARD_FIELDS` 把 xiai 键换成 CARD 键；两处**一律不送**：
 *   ① **未登记的键**（本表已零例外 ⇒ 只剩「表外键」这一种；后者由
 *      `scripts/verify-mature-year.mjs::S12` 的键面覆盖断言兜住，不靠这里猜）；
 *   ② **空值**（`isBlankCardValue`）—— **不写空值覆盖**；由此产生「清空同步不到 CARD」的
 *      已知局限（见文件头）。**空值过滤只在本函数单点做**，`cardUpdateFields` 不再二次过滤
 *      （二次过滤会把「清除」误判成 `fields 不能为空` ⇒ 整单被拒，那是错的）。
 *
 * 值**原样透传**（年份字段以本地字符串 / 数字原样送；数组原样送），**不做任何转写、不夹取**。
 * @param {Record<string, *>} patch **已判定为实际变动（`changed`）**的 xiai 键值对
 * @returns {Record<string, *>} CARD 键值对（可能为空对象 ＝ 「无字段可写 CARD」）
 */
function cardFieldsFromXiai(patch) {
  const out = {}
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out
  for (const key of Object.keys(patch)) {
    const target = XIAI_TO_CARD_FIELDS[key]
    if (typeof target !== 'string') continue /* 未登记键（表外键）⇒ 不写 CARD。 */
    if (isBlankCardValue(patch[key])) continue /* 空值不写覆盖 ⇒ 清空只落本地（已知局限）。 */
    out[target] = patch[key]
  }
  return out
}

/**
 * **清空集投影（与 `cardFieldsFromXiai` 同尺、同映射表单点）**：从**已判定为实际变动**的
 * xiai 补丁里挑出「映射到 CARD ＋ 值为空」的键，给出**待清空的 CARD 键名单**。
 *
 * 与 `cardFieldsFromXiai` 恰好互补（同一张 `XIAI_TO_CARD_FIELDS`、同一套空值口径
 * `isBlankCardValue`）：非空值 ⇒ 进 `fields`；空值 ⇒ 进 `clear`；表外键 ⇒ 两边都不进。
 * ⇒ 一次 `updatePerson` 里「清空 ＋ 有值」可合成**一次 CARD 调用**同时携带两者。
 * @param {Record<string, *>} patch **已判定为实际变动（`changed`）**的 xiai 键值对
 * @returns {string[]} CARD 键名单（可能为空数组 ＝ 「无键需清空」；去重保序）
 */
function cardClearKeysFromXiai(patch) {
  const out = []
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out
  for (const key of Object.keys(patch)) {
    const target = XIAI_TO_CARD_FIELDS[key]
    if (typeof target !== 'string') continue /* 表外键 ⇒ 不送 CARD。 */
    if (!isBlankCardValue(patch[key])) continue /* 非空值不进清空名单（它走 `fields`）。 */
    if (out.indexOf(target) === -1) out.push(target)
  }
  return out
}

/**
 * **把一组已映射到 CARD 键的字段写到 CARD 主库（`updatePersonFields`；本单唯一写入口）**。
 *
 * 载荷 `{person_id, fields, source:'xiai-admin-edit'}` —— `source` 由 card-api 落进该行的
 * `updated_by`（硬要求记 `xiai-admin-edit`）。字段值**原样透传**（值域判定在
 * `lib/ops.js::updatePerson` 的②已完成；空值过滤在 `cardFieldsFromXiai` 单点已完成）。
 *
 * 三道前置门（任一不过 ⇒ `{ok:false, code:'INVALID_ARG'}`，**零请求**）：
 *   ① `person_id` 形态（本地行没有可用 `card_id` ⇒ **fail-closed**：不猜、不降级成「只写本地」）；
 *   ② 每个键 ∈ `CARD_WRITE_FACE`（面外键 ⇒ 拒，**不静默丢**）；
 *   ③ 字段面非空（与上游 `fields 不能为空` 同尺）。
 *
 * 失败一律回 `{ok:false, code}`（**不抛**，除⑤哨兵外）⇒ 调用方据此**整单拒、零本地写入**。
 * @param {string} personId CARD `person_id`（来自本地行 `card_id`）
 * @param {Record<string, *>} fields **已映射**的 CARD 键值对（来自 `cardFieldsFromXiai`）
 * @returns {Promise<{ok:true, personId:string, changed:Array<string>, version:number, raw:object}
 *          |{ok:false, code:string, raw?:object}>}
 */
async function cardUpdateFields(personId, fields) {
  const id = validPersonId(personId)
  /* 本地行没有可用 `card_id` ⇒ **fail-closed**：不猜、不降级成「只写本地」。 */
  if (!id) return { ok: false, code: CARD_CODES.INVALID_ARG }
  const send = {}
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    for (const key of Object.keys(fields)) {
      /* 面外键 ⇒ 拒（**不静默丢**：静默丢会造出「本地有、CARD 无」的漂移）。 */
      if (CARD_WRITE_FACE.indexOf(key) === -1) return { ok: false, code: CARD_CODES.INVALID_ARG }
      send[key] = fields[key]
    }
  }
  if (Object.keys(send).length === 0) return { ok: false, code: CARD_CODES.INVALID_ARG }
  const res = await request('updatePersonFields', {
    person_id: id,
    fields: send,
    source: CARD_UPDATED_BY
  })
  if (!res.ok) return { ok: false, code: res.code, raw: res.raw }
  return {
    ok: true,
    personId: validPersonId(res.raw.person_id) || id,
    changed: Array.isArray(res.raw.changed) ? res.raw.changed : [],
    version: Number(res.raw.version) || 0,
    raw: res.raw
  }
}

/**
 * **显式清空通道（`updatePersonFields` 的 `clear` 载荷；本单新增）** —— 与
 * `cardUpdateFields` **同鉴权 / 同错误形状**（三道前置门 ＋ 失败一律 `{ok:false, code}` 不抛）：
 *   ① `person_id` 形态（无可用 `card_id` ⇒ fail-closed，**不降级成「只写本地」**）；
 *   ② 每个键 ∈ `CARD_WRITE_FACE`（面外键 ⇒ 拒，**不静默丢**）；
 *   ③ 清空名单**非空**（空名单 ⇒ `INVALID_ARG`，与上游「没实质变更」同尺）。
 *
 * 载荷 `{person_id, fields, clear, source:'xiai-admin-edit'}` —— **一次调用同时携带
 * 「清空 ＋ 有值」**（`fields` 可为 `{}` ＝ 纯清空；`clear` 非空 ⇒ 上游允许 `fields` 为空），
 * 上游把两者合并进**同一份 `update`、单次 `doc.update()`** ⇒ 单文档原子、不部分成功。
 * **CARD 失败 ⇒ 调用方整单拒、零本地写入**（与 `cardUpdateFields` 同一条硬顺序）。
 * @param {string} personId CARD `person_id`（来自本地行 `card_id`）
 * @param {string[]} keys **已映射**的待清空 CARD 键（来自 `cardClearKeysFromXiai`）
 * @param {Record<string, *>} [fields] 同单要写的**非空**键值对（可选；缺省 `{}` ＝ 纯清空）
 * @returns {Promise<{ok:true, personId:string, changed:Array<string>, version:number, raw:object}
 *          |{ok:false, code:string, raw?:object}>}
 */
async function cardClearFields(personId, keys, fields) {
  const id = validPersonId(personId)
  /* 本地行没有可用 `card_id` ⇒ **fail-closed**：不猜、不降级成「只写本地」。 */
  if (!id) return { ok: false, code: CARD_CODES.INVALID_ARG }
  const sendClear = []
  if (Array.isArray(keys)) {
    for (const key of keys) {
      /* 面外键 ⇒ 拒（**不静默丢**：静默丢会造出「CARD 没清、本地以为清了」的漂移）。 */
      if (CARD_WRITE_FACE.indexOf(key) === -1) return { ok: false, code: CARD_CODES.INVALID_ARG }
      if (sendClear.indexOf(key) === -1) sendClear.push(key)
    }
  }
  /* ③ 清空名单非空 —— 空名单不打 CARD（零实质变更不发请求）。 */
  if (sendClear.length === 0) return { ok: false, code: CARD_CODES.INVALID_ARG }
  const sendFields = {}
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    for (const key of Object.keys(fields)) {
      if (CARD_WRITE_FACE.indexOf(key) === -1) return { ok: false, code: CARD_CODES.INVALID_ARG }
      sendFields[key] = fields[key]
    }
  }
  const res = await request('updatePersonFields', {
    person_id: id,
    fields: sendFields,
    clear: sendClear,
    source: CARD_UPDATED_BY
  })
  if (!res.ok) return { ok: false, code: res.code, raw: res.raw }
  return {
    ok: true,
    personId: validPersonId(res.raw.person_id) || id,
    changed: Array.isArray(res.raw.changed) ? res.raw.changed : [],
    version: Number(res.raw.version) || 0,
    raw: res.raw
  }
}

/**
 * **兼容包装（上一单的单键写入口；现仅测试 / 旧调用点在用）**：`mature_year` 单键写。
 * 语义＝ `cardUpdateFields(personId, {mature_year: value})` —— 注意它是**裸写**：
 * 值为 `null` 时**会**送到 CARD（`mature_year` 不在上游 `STRING_FIELDS`，card-api 接受 `null`
 * ⇒ 真的清掉 CARD 值）。生产路径一律走 `cardFieldsFromXiai` ＋ `cardUpdateFields`，
 * 空值在投影阶段就被滤掉，**不会**走到这里。
 * @param {string} personId CARD `person_id`
 * @param {string|number|null} value 成熟年代值
 * @returns {Promise<{ok:true, personId:string, changed:Array<string>, version:number, raw:object}
 *          |{ok:false, code:string, raw?:object}>}
 */
async function cardUpdateMatureYear(personId, value) {
  const fields = {}
  fields.mature_year = value === undefined ? null : value
  return cardUpdateFields(personId, fields)
}

module.exports = {
  CARD_CODES,
  CARD_URL_ENV,
  CARD_TIMEOUT_MS,
  CARD_UPDATED_BY,
  XIAI_TO_CARD_FIELDS,
  CARD_WRITE_FACE,
  cardFieldsFromXiai,
  cardClearKeysFromXiai,
  cardUpdateFields,
  cardClearFields,
  cardUpdateMatureYear,
  setCardTransport,
  setCardSecretProvider,
  testGuardArmed
}
