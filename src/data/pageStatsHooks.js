/**
 * 頁頭統計**名詞 → 項級鉤子**的**單一真源**（`ITEM_HOOKS`）＋ 數字位上屏尺。
 * ============================================================================
 * 本檔是 `data-page-stats-item` / `data-header-stats-item` 兩處取證鉤子**唯一**的
 * 名詞映射表（封閉恰九值），由 `PageStats.vue` 與 `HeaderStatsRotator.vue` 共同引用
 * —— **不得在任何組件裡再抄第二套**（兩套必然漂移）。
 *
 * 同時收口「數字位上屏」的同一把尺（`countText`）：兩組件逐字同尺 ——
 * `Number(n).toLocaleString('en-US')` 千分位；`null` / 未落定 / 非法 ⇒ 逐字佔位 `—`
 * （**不折 0**、不四捨五入）。
 */

/**
 * 名詞 → 項級鉤子（**封閉恰九值**；單點映射，不入 `[data-admin-action]` 族）。
 *  `印譜影像` 是 `/books` 第二項的**上屏別名**（全站繁體紅線 ⇒ 「印谱影像」→「印譜影像」），
 *  與 `影像` 共用同一鉤子 `images`（同源 `catalogStats().images`、QA 同鉤可定位）—— 別名不增第九值。
 *  `分期`（2026-12-02 S3，`/persons` 第三項由「朝代」改「**分期**」＝派生分期桶去重數）沿用同一
 *  鉤子值 `dynasties` ⇒ **鉤子取值面九值一字不改**，只換名詞（`朝代` 無其它消費方）。
 *  `朝代` ＝ **棄用別名**（v1.155 起改稱「分期」；此別名僅供舊緩存兼容 —— 24h TTL 內的舊緩存
 *  仍存舊標籤「朝代」，無此別名則 `data-header-stats-item` 落空串／探針判「未知項」）。
 *  別名與 `印譜影像` 同例：**不增取值面**（仍恰九值）。 */
export const ITEM_HOOKS = Object.freeze({
  璽印: 'seals',
  印面: 'faces',
  邊款: 'edges',
  影像: 'images',
  印譜影像: 'images',
  印人: 'persons',
  作品: 'works',
  分期: 'dynasties',
  朝代: 'dynasties',
  印譜: 'books',
  梓行: 'publishers'
})

/**
 * 名詞 → 項級鉤子（名詞在封閉清單外 ⇒ 空串，**不猜**）。
 * @param {string} label 統計名詞
 * @returns {string}
 */
export function hookOf(label) {
  return ITEM_HOOKS[label] || ''
}

/**
 * 數字位上屏（千分位；`null` / 未落定 ⇒ 逐字 `—`）。
 * @param {*} value 計數值
 * @returns {string}
 */
export function countText(value) {
  if (value === null || value === undefined) return '—'
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  return Number(num).toLocaleString('en-US')
}

/**
 * 一項的**上屏整串**（無方頭括號）：`<名詞> <數字位> <量詞>`，如 `璽印 6,034 枚`。
 * `PageStats` 的 `【…】` 外殼與本組件的輪播項都吃這個字面 ⇒ 兩處數字位永不各寫一套。
 * @param {{label:string, value:*, unit:string}} item 統計項（恰三鍵）
 * @returns {string}
 */
export function itemText(item) {
  return `${item.label} ${countText(item.value)} ${item.unit}`
}
