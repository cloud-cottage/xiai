<script setup>
/**
 * 四頁頁頭統計行（**單點渲染**；spec §3.110.2 ／ §3.110.4）。
 * ============================================================================ *
 * 全站**只有這一個**統計行渲染實現（定義 1 ／ 消費 4）：`/`、`/persons`、`/books`、
 * `/publishers` 一律經本組件出數，頁面不得各寫一套。
 *
 * 契約（逐條）：
 *   · `items` 每項**恰三鍵** `{label, value, unit}`（名詞 / 數值 / 量詞）；
 *   · `value` 為 `null`（不可得 / 未落定）⇒ 數字位顯示**佔位逐字 `—`**，
 *     **絕不顯 `0` 冒充**（`0` 只在「真的為零」時由頁面給出）；
 *   · `items` 為空 ⇒ **整行不渲染**（不渲染全 `—` 行、不渲染 `0` 行）；
 *   · 形態逐字 `【<名詞> N <量詞>】`：方頭括號、繁體、千分位
 *     `Number(n).toLocaleString('en-US')`、項間距與弱化前景由全局單點樣式
 *     `.page-stats`（`src/styles/base.css`，只用設計令牌）給；
 *   · 取證鉤子：行級 `data-page-stats`（四值）由**頁面**以屬性透傳落到本組件根節點；
 *     項級 `data-page-stats-item`（封閉九值）由本組件按名詞**單點映射**給出 ——
 *     `items` 因此保持恰三鍵、頁面不各寫鉤子表。
 */

/** 名詞 → 項級鉤子 `data-page-stats-item`（**封閉恰九值**；單點映射，不入 `[data-admin-action]` 族）。 */
const ITEM_HOOKS = Object.freeze({
  璽印: 'seals',
  印面: 'faces',
  邊款: 'edges',
  影像: 'images',
  印人: 'persons',
  作品: 'works',
  朝代: 'dynasties',
  印譜: 'books',
  梓行: 'publishers'
})

defineProps({
  /** 統計項（每項恰三鍵 `{label, value, unit}`；`value` 為 `null` ⇒ 佔位 `—`）。 */
  items: {
    type: Array,
    default: () => []
  }
})

/** 名詞 → 項級鉤子（名詞在封閉清單外 ⇒ 空串，**不猜**）。 */
function hookOf(label) {
  return ITEM_HOOKS[label] || ''
}

/**
 * 數字位上屏（千分位；`null` / 未落定 ⇒ 逐字 `—`）。
 * @param {*} value 計數值
 * @returns {string}
 */
function countText(value) {
  if (value === null || value === undefined) return '—'
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return '—'
  return Number(num).toLocaleString('en-US')
}
</script>

<template>
  <p v-if="items.length" class="page-stats">
    <span v-for="item in items" :key="item.label" :data-page-stats-item="hookOf(item.label)">【{{ item.label }} {{ countText(item.value) }} {{ item.unit }}】</span>
  </p>
</template>
