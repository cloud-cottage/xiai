<script setup>
/**
 * 頁頭輪播統計容器（本單）。
 * ============================================================================
 * 位置：`AppHeader.vue` 的 `.app-header__search` 容器**內**、`<HeaderSearch />` **之後**
 * （與輸入框同組居中 ⇒ 輪播貼搜索框，剩餘空間落在其與 `.app-header__actions` 之間）。
 * props `items`（每項 `{label, value, unit}`）：空 / `null` ⇒ **整塊不渲染**（不佔位）。
 *
 * · 數字位與項級鉤子（`data-header-stats-item`）走**單一真源** `data/pageStatsHooks.js`
 *   （與 `PageStats.vue` 同一張九值映射、同一把 `countText`，**不另抄一套**）；上屏**無【】**。
 * · **零布局抖動**：`inline-grid` 把全部項疊同一格 ⇒ 容器寬 ＝ 最寬一項（**零 JS 量寬**），
 *   `font-variant-numeric: tabular-nums` ＋ `white-space: nowrap`；非當前項 `opacity:0`
 *   ＋ `visibility:hidden`（仍佔格定寬）。
 * · 輪播：`ROTATE_INTERVAL_MS` 一項（具名常量，一句話可改），交叉淡入淡出 `FADE_MS`（≤400ms）；
 *   `prefers-reduced-motion: reduce` ⇒ 無過渡（直接換、仍輪播）；`document.hidden` 暫停（回前台恢復）；
 *   卸載清定時器。
 * · 可訪性：容器 `aria-label` ＝ 全部項以「、」拼接；可見文本 `aria-hidden="true"`
 *   （讀屏只報容器名 ⇒ 一次播報全表，**不用 `aria-live`** 免每秒噪音）。
 * · 取證鉤子：根 `data-header-stats`；項級 `data-header-stats-item` ＝ 復用 `ITEM_HOOKS` 九值映射。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hookOf, itemText } from '../data/pageStatsHooks.js'

/** 一項停留時長（毫秒）：具名常量，一句話可改。 */
const ROTATE_INTERVAL_MS = 4000
/** 交叉淡入淡出時長（毫秒；上限 400ms）。 */
const FADE_MS = 300

const props = defineProps({
  items: {
    type: Array,
    default: () => []
  }
})

/* 當前可見項下標。 */
const active = ref(0)

/* 容器的可訪問名 ＝ 全部項以「、」拼接（讀屏一次播報全表）。 */
const ariaLabel = computed(() => props.items.map(itemText).join('、'))

/* ------------------------------ 輪播定時器 ------------------------------ */

let timer = 0

function clearTimer() {
  if (timer) {
    clearTimeout(timer)
    timer = 0
  }
}

function schedule() {
  clearTimer()
  /* 僅一項（或空）⇒ 無需輪播。 */
  if (props.items.length < 2) return
  /* 頁面隱藏（切標籤頁 / 最小化）⇒ 暫停；回前台由 visibilitychange 恢復。 */
  if (typeof document !== 'undefined' && document.hidden) return
  timer = setTimeout(tick, ROTATE_INTERVAL_MS)
}

function tick() {
  const len = props.items.length
  if (len < 2) return
  active.value = (active.value + 1) % len
  schedule()
}

function onVisibility() {
  if (typeof document === 'undefined') return
  if (document.hidden) clearTimer()
  else schedule()
}

/* 項數變化 ⇒ 當前項越界則回 0 ＋ 重新排程（內容換、項數不變則照常輪播、不打斷節拍）。 */
watch(
  () => props.items.length,
  () => {
    if (active.value >= props.items.length) active.value = 0
    schedule()
  }
)

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  schedule()
})

onBeforeUnmount(() => {
  clearTimer()
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibility)
  }
})
</script>

<template>
  <div
    v-if="items.length"
    class="header-stats"
    data-header-stats
    role="group"
    :aria-label="ariaLabel"
  >
    <span
      v-for="(item, index) in items"
      :key="item.label"
      class="header-stats__item"
      :class="{ 'is-active': index === active }"
      :data-header-stats-item="hookOf(item.label)"
      aria-hidden="true"
    >{{ itemText(item) }}</span>
  </div>
</template>

<style scoped>
/* `inline-grid` ＋ 全項疊同一格 ⇒ 容器寬 ＝ 最寬一項（零 JS 量寬、輪播不抖）。
   `flex: 0 0 auto` ⇒ 不擠佔搜索框（搜索框 `flex:1`、`min-width:0` 仍優先吸收剩餘）。 */
/* 位置（本單改）：`.header-stats` 現處 `.app-header__search` 容器**內**、`<HeaderSearch />` **之後**
   （與輸入框同組居中 ⇒ 輪播貼搜索框，剩餘空間落在其與 `.app-header__actions` 之間）。
   `margin-left` 沿既有間距令牌 `--s-3`（12px，零新色值 / 零新字面）。
   `align-self: center`：容器 `align-items: normal`（stretch）會把本塊拉到 36px（＝input 高）
   而內容行高僅 16.9px ⇒ 文字貼頂、比輸入框中線高 ~9.5px；置中後容器高 16.89px、與 input 中線 Δ＝0。 */
.header-stats {
  display: inline-grid;
  flex: 0 0 auto;
  align-self: center;
  margin-left: var(--s-3);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* ------------------------------ 窄屏斷點（本單 · 斷點上調 580 → 720） ------------------------------
   實測常量（本機 preview 逐檔實測，`inputW = viewportWidth − C`）：
   · **隱藏態**（不帶輪播）：C ＝ 262.73（游客，580 檔實測 317.27）／
     C ＝ 379.69（**登錄滿配** actions ＝ 194.95px，580 檔實測 200.31）
   · **可見態**（帶輪播 ＋ `margin-left` 12px）：C ＝ 356.34（游客）／
     C ＝ 473.98（**登錄滿配**，581 檔實測 107.02px —— 580 斷點在滿配下判負）
   判據：**登錄滿配下搜索框 ≥ 220px** ⇒ `width − 473.98 ≥ 220` ⇒ `width ≥ 693.98`；
   取整 ＋ 留餘量 ⇒ `max-width: 720px` 起整塊隱藏輪播（`display: none`，不佔位）
   ⇒ 720 檔（隱藏態、滿配）實測 input ＝ 720 − 379.69 ＝ 340.31px（≥ 318）；
   721 檔起輪播可見且滿配 input ＝ 721 − 473.98 ＝ 247.02px ≥ 220（游客同檔更寬）。
   （390 檔的橫向溢出來自 `.seal-card` 網格 —— 預存缺陷、不在本單範圍，隱藏輪播不解決它。） */
@media (max-width: 720px) {
  .header-stats {
    display: none;
  }
}

.header-stats__item {
  grid-area: 1 / 1;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity v-bind(FADE_MS + 'ms') ease,
    visibility 0s linear v-bind(FADE_MS + 'ms');
}

.header-stats__item.is-active {
  opacity: 1;
  visibility: visible;
  transition:
    opacity v-bind(FADE_MS + 'ms') ease,
    visibility 0s linear 0s;
}

@media (prefers-reduced-motion: reduce) {
  .header-stats__item,
  .header-stats__item.is-active {
    transition: none;
  }
}
</style>
