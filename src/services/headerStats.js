/**
 * 頁頭輪播統計的**註冊表 ＋ 跨會話緩存**（單一真源）。
 * ============================================================================
 * 三頁（`/` ＝ `square`、`/persons` ＝ `persons`、`/books` ＝ `books`）各自把已落定的
 * `statsItems` **發布**到這裡；`AppHeader.vue` 按 `route.name` 讀並渲染頁頭輪播
 * （`HeaderStatsRotator.vue`）。
 *
 * **數據通路（零新增取數口）**：本模組不發任何請求 —— 只存儲與發布。三頁仍用各自的
 * `statsItems`（既有 computed）；緩存只是「進頁立即上屏 ＋ TTL 內跳過只為這行的取數口」。
 *
 * **緩存（公共統計、不含任何身份資訊）**：
 *   · 存 `localStorage`（24 小時粒度必須跨標籤頁 / 跨會話），鍵 `xiai:header-stats:v2`，
 *     按 route name 存 `{ items, at }`；`items` 只存 `{label, value, unit}` 三鍵（落地前剝一切其餘鍵）。
 *   · TTL ＝ `HEADER_STATS_TTL_MS`（24 小時；具名常量，一句話可改）。僅鍵版本號升級（v1→v2，
 *     **2026-12-02**：`/persons` 第三項「朝代」改「分期」，舊鍵裡存的是舊標籤 ⇒ 升版讓全體用戶
 *     下次進頁立即重取、不等 24h）或 TTL 過期才**自然失效**；舊版鍵（`v1` 及更早）由
 *     `purgeLegacyCache()` **進頁即刪**（不留殘留、也避免舊標籤再被讀回）；
 *     **不隨退出登錄清除**（公共統計、無身份）。
 *   · 進頁（或全頁刷新）時 `headerStatsOf()` 先讀內存註冊表，缺則讀緩存（**過期也讀回**）⇒ 立即上屏，
 *     避免「取數落定前」的空白幀；頁面 `statsItems` 落定後覆蓋並回寫緩存。
 *
 * **失敗口徑**：取數失敗（頁面 `statsItems` 為空 / 全 `null` ⇒ 未落定）⇒ **不發布**（不覆蓋、
 * 不回寫）⇒ 顯示層回落緩存值；緩存**缺失**才整塊不渲染（不顯 `0`、不顯 `—` 冒充）——
 * **過期不影響上屏**（Kevin 認可「數值允許滯後」：有值就上，取到新值才覆蓋）。
 * 局部失敗（某一項 `null`、其餘已得）照原口徑該項顯 `—`（上屏用新值、不回寫緩存）。
 */
import { reactive, ref } from 'vue'

/** **緩存鍵**（鍵版本號升級（v1→v2）即自然失效全部緩存；2026-12-02 升版 ⇒ 舊標籤「朝代」立即重取）。 */
export const HEADER_STATS_CACHE_KEY = 'xiai:header-stats:v2'

/** **舊版鍵**（`v1`，鍵升版後不再讀寫）：進頁即清，免得舊標籤殘留 24h。 */
const LEGACY_CACHE_KEYS = Object.freeze(['xiai:header-stats:v1'])

/** **TTL（毫秒）**：緩存新鮮窗 ＝ 24 小時（具名常量，一句話可改）。 */
export const HEADER_STATS_TTL_MS = 24 * 60 * 60 * 1000

/** 空項的穩定引用（避免每次返回新數組 ⇒ 計算層多餘重算）。 */
const EMPTY = Object.freeze([])

/* 內存註冊表：route name → 已落定項（發布時寫入；清除時刪除）。`Object.create(null)` 免原型污染。 */
const registry = reactive(Object.create(null))
/* 廢除信號：任一 `clear` 自增 ⇒ 所有讀方重算（補 `delete` 對「從未寫入的鍵」不觸發的空隙）。 */
const epoch = ref(0)

/** 安全取 `localStorage`（隱私模式 / 不可用 ⇒ `null`，不拋）。 */
function storage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * 清掉**舊版**緩存鍵（`v1` 及更早）：鍵版本升級後舊鍵不再被讀寫，這裡**進頁即刪**
 * （不留殘留、也不讓舊標籤「朝代」再被讀回）—— 不必等 24h TTL。
 */
function purgeLegacyCache() {
  const store = storage()
  if (!store) return
  for (const key of LEGACY_CACHE_KEYS) {
    if (key === HEADER_STATS_CACHE_KEY) continue /* 當前鍵不動。 */
    try {
      store.removeItem(key)
    } catch {
      /* 不可用 / 受限 ⇒ 靜默（殘留不影響新鍵讀寫）。 */
    }
  }
}
purgeLegacyCache()

/** 規範化一項為恰三鍵 `{label, value, unit}`（剝一切其餘鍵 —— 不含身份信息）；非法 ⇒ `null`。 */
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.label !== 'string' || typeof raw.unit !== 'string') return null
  const value = raw.value
  if (value !== null && typeof value !== 'number') return null
  return { label: raw.label, value, unit: raw.unit }
}

function normalizeItems(list) {
  if (!Array.isArray(list)) return EMPTY
  const out = []
  for (const raw of list) {
    const item = normalizeItem(raw)
    if (item) out.push(item)
  }
  return out.length ? out : EMPTY
}

/** 讀該 route 的緩存項（`null` ＝ 無 / 形態不符 / 已過期）。
 *  `allowExpired: true` ＝ **不判 TTL**（過期也讀回）—— 只給顯示層「過期仍上屏」的回退用；
 *  其餘讀方（`isHeaderStatsCacheFresh` / `publishHeaderStats` 的鮮值窗判定）一律走默認（判 TTL）。 */
function readCache(routeName, { allowExpired = false } = {}) {
  if (!routeName) return null
  const store = storage()
  if (!store) return null
  let raw = null
  try {
    raw = store.getItem(HEADER_STATS_CACHE_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const entry = data[routeName]
  if (!entry || typeof entry !== 'object') return null
  if (typeof entry.at !== 'number') return null
  if (!allowExpired && Date.now() - entry.at >= HEADER_STATS_TTL_MS) return null
  const items = normalizeItems(entry.items)
  if (!items.length) return null
  return { items, at: entry.at }
}

/** 寫（覆蓋）該 route 的緩存項；其餘 route 的項原樣保留。 */
function writeCache(routeName, items) {
  const store = storage()
  if (!store) return
  let data = Object.create(null)
  let raw = null
  try {
    raw = store.getItem(HEADER_STATS_CACHE_KEY)
  } catch {
    /* 讀不到 ⇒ 當空對象。 */
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') data = parsed
    } catch {
      /* 損壞 ⇒ 當空對象（整體覆寫）。 */
    }
  }
  data[routeName] = { items, at: Date.now() }
  try {
    store.setItem(HEADER_STATS_CACHE_KEY, JSON.stringify(data))
  } catch {
    /* 寫失敗（配額 / 不可用）⇒ 靜默（內存註冊表仍有效）。 */
  }
}

/** 刪該 route 的緩存項（其餘 route 保留）。 */
function dropCache(routeName) {
  const store = storage()
  if (!store) return
  let raw = null
  try {
    raw = store.getItem(HEADER_STATS_CACHE_KEY)
  } catch {
    return
  }
  if (!raw) return
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  if (!data || typeof data !== 'object' || !(routeName in data)) return
  delete data[routeName]
  try {
    store.setItem(HEADER_STATS_CACHE_KEY, JSON.stringify(data))
  } catch {
    /* 靜默。 */
  }
}

/** 該 route 是否**有未過期的緩存**（供頁面「只為統計行的取數口」前置判）。 */
export function isHeaderStatsCacheFresh(routeName) {
  return readCache(routeName) !== null
}

/**
 * 一項集合是否**已落定**：非空且至少一項 `value` 非 `null`（未落定 ＝ 全 `null` / 空 ⇒ 不發布）。
 * @param {Array} items
 * @returns {boolean}
 */
function isSettled(items) {
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.some((i) => i && i.value !== null && i.value !== undefined)
  )
}

/**
 * 發布該 route 的統計項到頁頭輪播。
 *
 * · **未落定**（空 / 全 `null`）⇒ 不發布（不覆蓋、不回寫）⇒ 顯示層回落緩存值；
 * · **緩存未過期** ⇒ 不覆蓋、不回寫（TTL 內即「鮮值」：不因頁內推導的即時值刷新 `at`、
 *   不污染緩存；頁內若得**部分失敗**也不把緩存拉回 `—`）⇒ 顯示層用緩存；
 * · 緩存缺失 / 過期且**全項可得**（無 `null`）⇒ 寫內存註冊表 ＋ 回寫緩存（`at = Date.now()`）；
 * · 緩存缺失 / 過期且**部分失敗**（有 `null`）⇒ 寫內存註冊表（當前即顯，失敗項 `—`）但**不回寫緩存**
 *   （避免把瞬時失敗釘成 24h 的 `—`；下次進頁重新取數）。
 *
 * @param {string} routeName 路由名（`square` / `persons` / `books`）
 * @param {Array<{label:string, value:number|null, unit:string}>} items
 */
export function publishHeaderStats(routeName, items) {
  if (!routeName) return
  const list = Array.isArray(items) ? items : []
  if (!isSettled(list)) return /* 未落定 ⇒ 不發布（回落緩存）。 */
  if (readCache(routeName) !== null) return /* TTL 內不刷新（保「鮮值」窗、不污染緩存）。 */
  const snapshot = list
    .map((i) => ({ label: i.label, value: i.value ?? null, unit: i.unit }))
    /* 只接受形態合規項（防頁面傳入髒值落盤）。 */
    .filter((i) => typeof i.label === 'string' && typeof i.unit === 'string')
  if (!snapshot.length) return
  registry[routeName] = snapshot
  /* 僅全項可得（無 `null` ＝ 無失敗）才回寫緩存；部分失敗只入註冊表（當前即顯 `—`、不釘 24h）。 */
  if (snapshot.every((i) => i.value !== null && i.value !== undefined)) {
    writeCache(routeName, snapshot)
  }
}

/**
 * 清除該 route 的頁頭統計（內存 ＋ 緩存）。
 *
 * 用途：頁面 `onBeforeUnmount`（離頁即不佔顯示）；`/books` 權限門外（非掌書記使 ⇒
 * 不發布、不上屏、清緩存）。退出登錄**不**調本函（公共統計、無身份）。
 *
 * @param {string} routeName
 */
export function clearHeaderStats(routeName) {
  if (!routeName) return
  if (routeName in registry) delete registry[routeName]
  dropCache(routeName)
  epoch.value += 1
}

/**
 * 讀該 route 的頁頭統計項（供 `AppHeader` 渲染）。
 *
 * 讀序：內存註冊表 → 緩存（**過期也讀回**）→ 空（整塊不渲染）。
 * 「過期仍上屏」＝ Kevin已認可的**數值允許滯後**：只要緩存裡有該 route 的值就繼續上屏；
 * 取數成功才由 `publishHeaderStats` 覆蓋（註冊表優先 ＋ 回寫緩存）；**連緩存都沒有**
 * 且取數失敗才整塊不渲染（不顯 `0`、不顯 `—` 冒充）。
 * `epoch` 為依賴項 ⇒ 任一 `clear` 都使讀方重算。
 *
 * @param {string} routeName
 * @returns {Array<{label:string, value:number|null, unit:string}>}
 */
export function headerStatsOf(routeName) {
  void epoch.value
  if (routeName && routeName in registry) return registry[routeName]
  const cached = readCache(routeName, { allowExpired: true })
  return cached ? cached.items : EMPTY
}
