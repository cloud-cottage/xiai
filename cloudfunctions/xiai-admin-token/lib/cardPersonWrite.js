'use strict'
/**
 * 玺爱 · 管理员编辑面 · **CARD 主库写客户端（精简单写件）**
 * ----------------------------------------------------------------------------
 * 口径（人类裁定，本单硬要求）：印人字段的**主存储是 CARD**（另一 CloudBase 环境里的云函数
 * `card-api`，集合 `card_persons`）；xiai 侧 `xiai_persons` 只是镜像 ＋ 工作流。
 * 因此**管理员编辑 `mature_year`（成熟年代）也必须写回 CARD** —— 否则详情页读 CARD
 * 永远看不到该值。本文件是该写回的**唯一入口**（`lib/ops.js::OPS.updatePerson` 调用）。
 *
 * ① **只写一个键**：`mature_year`（封闭面 `MATURE_YEAR_FIELDS`，恰 1 键）。既有的 13 个可写
 *    字段**一律不走本件**（它们仍只落本地 `xiai_persons`，行为与本单改动前逐字不变）。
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
 */

/** CARD API 入口（运行时配置，代码内零域名；与 `cardApi.js` 同名同值）。 */
const CARD_URL_ENV = 'CARD_API_URL'

/** 单次请求超时（毫秒；与 `cardApi.js` 同值）。 */
const CARD_TIMEOUT_MS = 8000

/** 落 CARD `source` 的本编辑面标记 ⇒ card-api 把它写进 `updated_by`（本单硬要求：`xiai-admin-edit`）。 */
const CARD_UPDATED_BY = 'xiai-admin-edit'

/** 本写件的**封闭字段面**（恰 1 键；越界一律不送 —— 上游 `WRITABLE_FIELDS` 同名同值）。 */
const MATURE_YEAR_FIELDS = Object.freeze(['mature_year'])

/** 结构化判别码（上游同名码逐字透传；`TEST_GUARD` 为本文件独占）。 */
const CARD_CODES = Object.freeze({
  /** 密钥两条取法都没有 ⇒ fail-closed（**不降级**）。 */
  CONFIG_MISSING: 'CONFIG_MISSING',
  /** 网络异常 / 超时 / 非 JSON 回包 / 回包缺 `ok`（上游无此码，本文件独占）。 */
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  /** 入参不合（`person_id` 形态 / 字段面为空 —— 本文件自己的前置校验）。 */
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
   对外唯一写函数
   --------------------------------------------------------------------------- */

/**
 * **把 `mature_year` 写到 CARD 主库（`updatePersonFields`；本单的唯一写入口）**。
 *
 * 载荷 `{person_id, fields:{mature_year:<值>}, source:'xiai-admin-edit'}` —— `source`
 * 由 card-api 落进该行的 `updated_by`（本单硬要求记 `xiai-admin-edit`）。
 * 值**原样透传**（与本地 `patch.mature_year` 同值：整数年份串 / `null`＝清除），
 * **不做任何转写、不夹取、不静默丢** —— 值域判定在 `lib/ops.js::updatePerson` 的②已完成。
 *
 * 失败一律回 `{ok:false, code}`（**不抛**，除⑤哨兵外）⇒ 调用方据此**整单拒、零本地写入**。
 * @param {string} personId CARD `person_id`（来自本地行 `card_id`）
 * @param {string|number|null} value 成熟年代值（`null` ＝ 清除）
 * @returns {Promise<{ok:true, personId:string, changed:Array<string>, version:number, raw:object}
 *          |{ok:false, code:string, raw?:object}>}
 */
async function cardUpdateMatureYear(personId, value) {
  const id = validPersonId(personId)
  /* 本地行没有可用 `card_id` ⇒ **fail-closed**：不猜、不降级成「只写本地」。 */
  if (!id) return { ok: false, code: CARD_CODES.INVALID_ARG }
  const fields = {}
  fields[MATURE_YEAR_FIELDS[0]] = value === undefined ? null : value
  const res = await request('updatePersonFields', {
    person_id: id,
    fields,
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

module.exports = {
  CARD_CODES,
  CARD_URL_ENV,
  CARD_TIMEOUT_MS,
  CARD_UPDATED_BY,
  MATURE_YEAR_FIELDS,
  cardUpdateMatureYear,
  setCardTransport,
  setCardSecretProvider,
  testGuardArmed
}
