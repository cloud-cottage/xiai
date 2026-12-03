<script setup>
/**
 * 印家匯徵（`/persons`）—— vA 名錄列表（本單改造）。
 * ============================================================================
 * 版面（對照 `xiai-persons-design/vA.html`；**2026-12-01 變體 B** 與另三頁同骨架）：
 *   頁首（h1 `印家匯徵` ＋ 行右端動作【提交印人提案】，副標題整行退場）→ panel（控制條：
 *   搜索框 ＋ 朝代篩選 ＋ 計數，**panel 內、不黏頂**）→ A–Z 分組列表（組頭黏頂，只出有人的
 *   字母 ＋ 末尾 `#`）→ 右側 A–Z 豎索引（點擊跳轉 ＋ 滾動高亮；≤640px 轉橫排黏頂）。
 *
 * 檢索口徑**不在此另立一套**：算法真源 ＝ `services/personSearch.js`（與印面「作者」選人控件
 * `components/PersonPicker.vue` 共用同一份「簡繁歸一 ＋ 跨欄位拼接 ＋ 三檔相關度」）：
 *   · 分組列表（無搜索）＝ `buildPersonIndex` ＋ `groupPersonsByInitial`；
 *   · 搜索態 ＝ 扁平相關度列表（`searchPersons`）⇒ **隱藏組頭與索引條**，空態文案繁體。
 *
 * 行內容（缺字段整段省略）：「姓名 · 生卒 · 分期徽標 · 字X · 號Y · 齋Z」；**別號不上主行**
 * （只入檢索面，見 `personSearch.js` 的 `biehao_text` token 口徑）。
 * 行點擊 ⇒ `/persons/:code`（路由 `personDetail`）。
 *
 * **S3（2026-12-02）：行內原「朝代」位改派生分期徽標**（`成于清中叶` / `生于清末`）——
 * 派生真源單點 `utils/periodFromYear.js`（`mature_year` 能派出分期 ⇒ 用它，否則 `birth_year`；
 * 皆無 ⇒ `''` ⇒ 該片不渲染，**不再用「待考」**），本視圖**零「朝代」字段讀取**
 * （自證：除鉤子名 `data-roster-dynasty` 與注釋外零命中）。
 *
 * 篩選器**文案仍叫「朝代」**（`全部朝代`、鉤子 `data-roster-dynasty` 保留原名），但選項集合
 * ＝**派生分期桶**（`PERIOD_RANGES` 的 `name`，只列有人的桶、每項帶人數）；全員皆派生不出
 * ⇒ 整個篩選器不渲染。
 *
 * 保留既有約定：`[data-person-roster]` 容器；`[data-collect-action]` 恰一處。
 * 提案入口（2026-11-14 裁定；**2026-12-01 變體 B**：常駐位由控制條改到 **h1 行右端**
 * `.roster__head-actions`，仍**常駐**）：「提交印人提案」＋ 底部【徵集印家】，二者同走
 * `openProposalEntry` —— **與登錄態解耦**（未登錄照常渲染可點，點擊走登錄引導帶 `redirect` 回本頁；
 * 已登錄就地打開共用提案框 `components/PersonProposalDialog.vue`）。表单不在本頁重建。
 * 水合未落定時數字位顯示占位「—」，**不得**說成「0 位」（panel 條的「共 <b>—</b> 位」同理）。
 * 快照降級提示（**S4-D**）：`data-person-snapshot-notice` 一行小字；判据与文案**单点**在
 * `services/personCards.js`（`isPersonSnapshotDegraded` / `PERSON_SNAPSHOT_NOTICE`），
 * 读数 ＝ `personIndexStatus().source`（`bootstrap.js` 启动预热、零新增请求）⇒ CARD 正常 ⇒ **DOM 零命中**。
 * 上屏文案一律繁體（`*_chs` 副字段不上屏）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isLoggedIn } from '../data/session.js'
import { persons, sealCards, seals } from '../services/index.js'
import PersonProposalDialog from '../components/PersonProposalDialog.vue'
/* **頁頭輪播統計**（本單）：把本頁 `statsItems` 發布到 `persons` 路由名（頁頭輪播渲染）。
   緩存（24h localStorage）未過期 ⇒ 跳過只為統計行的 `catalogStatsExtra`（名錄取數照舊）。 */
import { publishHeaderStats, clearHeaderStats, isHeaderStatsCacheFresh } from '../services/headerStats.js'
/* 「僅基礎信息」徽标：判定**单点**在 `personCards.isBasicInfoOnlyCard`（详情页同一函数）。 */
/* **快照降级提示（S4-D 名录侧）**：判定单点 `isPersonSnapshotDegraded`、文案单点
   `PERSON_SNAPSHOT_NOTICE`、读数单点 `personIndexStatus()` —— 与详情页同一份字面，
   本頁不另造第二份。 */
import {
  isBasicInfoOnlyCard,
  personIndexStatus,
  isPersonSnapshotDegraded,
  PERSON_SNAPSHOT_NOTICE
} from '../services/personCards.js'
/* **派生分期（單點真源）**：`utils/periodFromYear.js` —— 年段表 `PERIOD_RANGES` 與判年
   （`periodLabel` / `maturePeriodLabel` / `birthPeriodLabel`）都在那一處，**本視圖不另寫判年**。 */
import { PERIOD_RANGES, periodLabel, maturePeriodLabel, birthPeriodLabel } from '../utils/periodFromYear.js'
import {
  buildPersonIndex,
  searchPersons,
  groupPersonsByInitial,
  normalizeSearchText
} from '../services/personSearch.js'

const router = useRouter()
const route = useRoute()

/* ------------------------------ 提案入口（與登錄態解耦；未登錄 ⇒ 引導登錄） ------------------------------ */
const proposalOpen = ref(false)

function openProposalEntry() {
  if (!isLoggedIn.value) {
    /* 未登錄 ⇒ 入口照常渲染、可點（不得 CSS 隱藏 / disabled 冒充），點擊走**登錄引導**
       （帶 `redirect` 回本頁），不靜默失敗。 */
    router.push({ name: 'login', query: { redirect: route.fullPath } })
    return
  }
  /* 已登錄 ⇒ 就地打開共用提案框（`components/PersonProposalDialog.vue`，全站唯一一份表單；
     本頁**不自建第二個表單**）。提交仍落 `PENDING`，管理員在 `/my/corrections` 審覈。 */
  proposalOpen.value = true
}

/* **深链（本單）**：`/persons?propose=1` ⇒ **直接打开** `PersonProposalDialog`
   （读到 query 就打开，**不是只滚动定位**）。`immediate` 覆盖首屏落地；query 变化（含登录回跳后
   带 `redirect=/persons?propose=1` 回本页）同样触发。值非 `'1'` ⇒ 不动（与既有入口行为一致）。 */
watch(
  () => route.query.propose,
  (value) => {
    if (String(value) === '1') openProposalEntry()
  },
  { immediate: true }
)

/* ------------------------------ 數據面（只讀） ------------------------------ */

/** 正式印人行（雲端快照 / 本機鏡像；`readCollection` 已做讀緩存，逐次讀取不重解析）。 */
const rosterRows = computed(() => persons.listPersons())

/* 數據源狀態：首屏水合未落定時 `listPersons()` 回空集 —— 此刻**不得**把「還沒讀到」說成
   「名錄暫無資料」，故讀數據層的狀態讀數（`pending` ⇒ 載入態 / `failed` ⇒ 可重試失敗態）。 */
const source = computed(() => seals.dataSourceState())

/* ------------------------------ 快照降级提示（S4-D 名录侧） ------------------------------
   名录行来自本机镜像（`listPersons()` 行上**无 `source` 键**）⇒ 名录侧唯一带
   `source === 'snapshot'` 的读数是 `personCards.personIndexStatus().source`
   （由 `services/bootstrap.js::loadPersonIndex` 启动预热 ⇒ **零新增网络请求**）。
   判据单点 `isPersonSnapshotDegraded`（＝ `source === 'snapshot'`）：
   CARD 正常 ⇒ `card` ⇒ `v-if` 恒假 ⇒ **DOM 零命中**；索引未落定 ⇒ `source: ''` ⇒ 同样零渲染。
   `indexState` 是 `shallowRef` ⇒ 在本 computed 内读即被追踪（索引落定 / 失败都会重算）。 */
const snapshotDegraded = computed(() => isPersonSnapshotDegraded(personIndexStatus().source))

/* ------------------------------ 行派生（只讀） ------------------------------ */

function textOf(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 行編碼（詳情頁路由參數）：`code` 優先，退 `id`，再退 `_id`。 */
function codeOf(row) {
  if (!row || typeof row !== 'object') return ''
  return textOf(row.code) || textOf(row.id) || textOf(row._id)
}

function firstOf(list) {
  if (!Array.isArray(list) || !list.length) return ''
  return textOf(list[0])
}

/** 顯示名（派生單點在數據層；服務層 `persons.personName` 即其投影）。 */
function nameOf(row) {
  return persons.personName(row) || ''
}

/** 生卒（兩端皆有 ⇒ `1829–1884`；只有一端 ⇒ 該端；皆無 ⇒ 空串）。 */
function lifeOf(row) {
  const birth = textOf(row && row.birth_year)
  const death = textOf(row && row.death_year)
  if (birth && death) return `${birth}–${death}`
  return birth || death
}

/**
 * 行的派生分期**桶名**（篩選 / 聚合 / 統計用；**不帶前綴**）。
 * 取值鏈與徽標文案**同一條**：`mature_year` 能派出分期 ⇒ 用它的分期，否則 `birth_year` 的分期；
 * 兩者皆無（`0` / `null` 都算無）⇒ `''`（**不再用「待考」**）。判年單點在 `periodFromYear.js`。
 * @param {object} row 名錄行
 * @returns {string} 如 `清中叶`；派生不出 ⇒ `''`
 */
function periodNameOf(row) {
  if (!row || typeof row !== 'object') return ''
  return periodLabel(row.mature_year) || periodLabel(row.birth_year)
}

/**
 * 行內**派生分期徽標**文案（上屏；與 `periodNameOf` 同鏈，只換真源給的前綴
 * `成于…` / `生于…`）：派生不出 ⇒ `''` ⇒ 該片**整片不渲染**。
 * @param {object} row 名錄行
 * @returns {string} 如 `成于清中叶`；派生不出 ⇒ `''`
 */
function periodOf(row) {
  if (!row || typeof row !== 'object') return ''
  return maturePeriodLabel(row.mature_year) || birthPeriodLabel(row.birth_year)
}

/* 新口徑單值欄位（遷移後真源）優先；舊數組僅在真源缺失時兜底（遷移未覆蓋的行仍能顯示）。 */
function courtesyOf(row) {
  return textOf(row && row.courtesy_name) || firstOf(row && row.courtesy_names)
}

function artOf(row) {
  return textOf(row && row.art_name) || firstOf(row && row.art_names)
}

function zhaihaoOf(row) {
  return textOf(row && row.zhaihao)
}

/* ------------------------------ 檢索 / 篩選 ------------------------------ */

const query = ref('')
/* 篩選選項值 ＝ **派生分期桶名**（鉤子 `data-roster-dynasty` 與「朝代」文案保留原名）。 */
const periodPick = ref('')
const searching = computed(() => textOf(query.value) !== '')

/* **篩選是否生效**（搜索詞非空 **或** 分期已選）：決定 note（唯一「命中」落點）要不要渲染。
   panel 計數位恒只顯「共 N 位」⇒ 同屏「命中」恒恰一處（常態 0）。 */
const filtering = computed(() => searching.value || textOf(periodPick.value) !== '')

/**
 * 朝代篩選選項（**文案仍叫「朝代」**；`{value,label}` 形狀與模板逐字不變）。
 * 選項集合 ＝ **派生分期桶**：按 `PERIOD_RANGES` 年份序只列**有人**的桶，`value` ＝桶名、
 * `label` 帶人數（如 `清中叶 52 人`）；全員皆派生不出 ⇒ 空數組 ⇒ 整個篩選器不渲染。
 */
const periodOptions = computed(() => {
  const counts = new Map()
  for (const row of rosterRows.value) {
    const name = periodNameOf(row)
    if (name) counts.set(name, (counts.get(name) || 0) + 1)
  }
  if (!counts.size) return []
  return PERIOD_RANGES.filter((range) => counts.has(range.name)).map((range) => ({
    value: range.name,
    label: `${range.name} ${counts.get(range.name)} 人`
  }))
})

/** 朝代篩選後的行（按**派生分期桶名**匹配；派生不出的行不進任何桶）。 */
const baseRows = computed(() => {
  const pick = textOf(periodPick.value)
  if (!pick) return rosterRows.value
  return rosterRows.value.filter((row) => periodNameOf(row) === pick)
})

/** 候選側歸一索引（一次性預計算；算法真源見 `services/personSearch.js`）。 */
const personIndex = computed(() => buildPersonIndex(baseRows.value))

const visibleRows = computed(() =>
  searching.value ? searchPersons(personIndex.value, query.value) : baseRows.value
)

/* ------------------------------ 顯示卡片（一次性派生） ------------------------------ */

/**
 * 搜索命中高亮切片：候選與查詢詞**兩邊同走**逐字 s2t 歸一（長度不變 ⇒ 下標可回投原文）。
 * @param {string} value 原文
 * @param {string} keyword 已歸一（`normalizeSearchText`）的關鍵詞
 * @returns {Array<{text:string, hit:boolean}>}
 */
function markParts(value, keyword) {
  const source_ = value === null || value === undefined ? '' : String(value)
  if (!keyword) return [{ text: source_, hit: false }]
  const fold = normalizeSearchText(source_)
  const at = fold.indexOf(keyword)
  if (at === -1) return [{ text: source_, hit: false }]
  const parts = []
  if (at > 0) parts.push({ text: source_.slice(0, at), hit: false })
  parts.push({ text: source_.slice(at, at + keyword.length), hit: true })
  const tail = source_.slice(at + keyword.length)
  if (tail) parts.push({ text: tail, hit: false })
  return parts
}

const cards = computed(() => {
  const keyword = searching.value ? normalizeSearchText(textOf(query.value)) : ''
  return visibleRows.value.map((row) => {
    const name = nameOf(row)
    return {
      code: codeOf(row),
      name,
      nameParts: markParts(name, keyword),
      life: lifeOf(row),
      /* 派生分期徽標（`periodOf` 單點；派生不出 ⇒ `''` ⇒ 行內該片不渲染）。 */
      period: periodOf(row),
      courtesy: courtesyOf(row),
      art: artOf(row),
      zhaihao: zhaihaoOf(row),
      /* 只读派生：不进排序 / 分组 / 搜索 / 计数（命中数与索引条逐字不变）。 */
      basicInfoOnly: isBasicInfoOnlyCard(row)
    }
  })
})

/** 組內卡片（行物件 → 卡片）：分組按原行排序（`groupPersonsByInitial` 的次序），不另排。 */
const cardOfRow = computed(() => {
  const map = new Map()
  visibleRows.value.forEach((row, index) => map.set(row, cards.value[index]))
  return map
})

const groups = computed(() => {
  if (searching.value) return []
  return groupPersonsByInitial(visibleRows.value, { personName: nameOf }).map((group) => ({
    initial: group.initial,
    cards: group.rows.map((row) => cardOfRow.value.get(row)).filter(Boolean)
  }))
})

/**
 * 渲染条目（單一 `v-for` 出「組頭 ＋ 行」）：搜索態 ⇒ 全扁平行、無組頭；
 * 非搜索態 ⇒ 每組一個組頭（`[data-roster-group]`，豎索引的跳轉錨點）＋ 該組行。
 */
const entries = computed(() => {
  if (searching.value) {
    return cards.value.map((card, index) => ({ key: `r${index}`, kind: 'row', card }))
  }
  const out = []
  for (const group of groups.value) {
    out.push({ key: `h${group.initial}`, kind: 'head', initial: group.initial, count: group.cards.length })
    for (const card of group.cards) out.push({ key: `r${card.code}`, kind: 'row', card })
  }
  return out
})

/* ------------------------------ A–Z 豎索引（只列有人的字母 ＋ `#`） ------------------------------ */

const indexLetters = computed(() => (searching.value ? [] : groups.value.map((group) => group.initial)))
const activeInitial = ref('')

/** 高亮當前組：取最後一個「已滾過參考線」的組頭。
    參考線跟著組頭黏頂位走 —— 黏頂取消控制條後組頭只受站頭遮（`--layout-header-h` 60px），
    故參考線由 `128`（＝ 60 ＋ 舊控制條 68）收到 `64`。 */
const SPY_OFFSET = 64
function syncActive() {
  if (searching.value) return
  let current = ''
  document.querySelectorAll('[data-roster-group]').forEach((head) => {
    if (head.getBoundingClientRect().top <= SPY_OFFSET) {
      const value = head.getAttribute('data-roster-group')
      if (value) current = value
    }
  })
  activeInitial.value = current
}

function jumpTo(initial) {
  const value = textOf(initial)
  if (!value) return
  const head = document.querySelector(`[data-roster-group="${value}"]`)
  if (!head) return
  activeInitial.value = value
  head.scrollIntoView({ block: 'start' })
}

onMounted(() => {
  window.addEventListener('scroll', syncActive, { passive: true })
  syncActive()
  /* 頁頭輪播統計【作品 N 枚】：讀一次公開只讀 `catalogStatsExtra`（載荷空）；
     失敗回 `null` ⇒ 該項佔位 `—`（不拋、不造 0）。
     **緩存未過期 ⇒ 跳過**（只為統計行的取數口；名錄取數不受影響）。 */
  if (!isHeaderStatsCacheFresh('persons')) {
    sealCards
      .catalogStatsExtra()
      .then((result) => {
        statsWorks.value = result ? result.works : null
      })
      .catch(() => {
        statsWorks.value = null
      })
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', syncActive)
})
/* 數據落定 / 篩選變化後組頭重生 ⇒ 重新判定一次高亮（不輪詢、不定時）。 */
watch(indexLetters, () => nextTick(syncActive))

/* ------------------------------ 空態文案（繁體） ------------------------------ */

const loading = computed(() => rosterRows.value.length === 0 && source.value.pending)
const unavailable = computed(() => rosterRows.value.length === 0 && source.value.failed)

/* 水合期（首屏數據未落定）**不得**把「還沒讀到」說成「收錄 0 位」：數字位顯示占位「—」，
   落定後顯示真實數（空集則照實顯示 0）。 */
const totalLabel = computed(() => (loading.value ? '—' : String(rosterRows.value.length)))
const visibleLabel = computed(() => (loading.value ? '—' : String(visibleRows.value.length)))

/* ------------------------------ 頁頭統計行（spec §3.110.5 ②） ------------------------------ */

/* 【作品 N 枚】＝ `catalogStatsExtra().works`（**本頁唯一新增請求**，恰好一次；
   失敗 / 未落定 ⇒ `null` ⇒ 佔位 `—`，**不折成 0**）。 */
const statsWorks = ref(null)

/**
 * 統計行三項（`PageStats` 的 `items`，每項恰三鍵、順序固定 ＝ 印人 → **作品** → **分期**）。
 *   · `印人` ＝ roster 行數、`分期` ＝ **非空派生分期的去重桶數**（`periodNameOf` 去重；
 *     `0` / `null` / 表外皆派生不出 ⇒ 不計入）—— **本地推導、零新增請求**；
 *     `印人` 與頁頭「收錄 N 位印人」**同源同數**（同用 `loading` 佔位：水合期皆 `—`，守 `AC-771`）；
 *   · 水合期（`loading`）**三項一律 `null` ⇒ 皆顯 `—`**（不得顯 `0`）。
 */
const statsItems = computed(() => {
  const pending = loading.value
  const rows = rosterRows.value
  const periods = new Set()
  if (!pending) {
    for (const row of rows) {
      const name = periodNameOf(row)
      if (name) periods.add(name) /* 派生不出（空串 / 缺鍵）不計入、去重生效。 */
    }
  }
  return [
    { label: '印人', value: pending ? null : rows.length, unit: '位' },
    { label: '作品', value: pending ? null : statsWorks.value, unit: '枚' },
    { label: '分期', value: pending ? null : periods.size, unit: '個' }
  ]
})

/* 頁頭輪播統計（本單）：`statsItems` 落定後發布到 `persons`；卸載清除。
   · 全部取數皆不可得（名錄讀面失敗且空集 ＋ 增量計數不可得）⇒ 不發布 ⇒ 顯示層回落
     緩存值；無緩存 ⇒ 整塊不渲染（守原「整行不渲染」口徑）。
   · 緩存未過期 ⇒ `publishHeaderStats` 內部不覆蓋、不回寫（保鮮值窗）⇒ 顯示層用緩存。
   · 水合期（`loading`）三項皆 `null` ⇒ 未落定 ⇒ 不發布 ⇒ 緩存值或整塊不渲染。 */
watch(
  statsItems,
  (items) => {
    if (unavailable.value && statsWorks.value === null) return
    publishHeaderStats('persons', items)
  },
  { immediate: true }
)
onBeforeUnmount(() => clearHeaderStats('persons'))

const emptyTitle = computed(() => {
  if (searching.value || textOf(periodPick.value)) return '查無所獲'
  if (loading.value) return '正在讀取印人資料'
  if (unavailable.value) return '印人資料暫時無法讀取'
  return '名錄暫無資料'
})

const emptyBody = computed(() => {
  if (loading.value) return '雲端印人資料載入中，就緒後會自動顯示，無需手動刷新。'
  if (unavailable.value) return '雲端資料暫時未能讀取（目前顯示的是本機資料），請稍後重新整理本頁。'
  if (searching.value) return '姓名、字、號、齋號皆可檢索，簡體繁體互通；可試：趙之謙 · 悲盦 · 二金蜨堂。'
  if (textOf(periodPick.value)) return '此朝代暫無收錄，可切回「全部朝代」瀏覽。'
  return '印家名錄暫時留空，稍後補充。'
})
</script>

<template>
  <section class="roster">
    <!-- 頁首（變體 B）：h1 恰一，行右端＝頁級動作【提交印人提案】（**常駐、無 `v-if` 門** ——
         人人可提，與登錄態解耦）。副標題「收錄 N 位印人」整行退場；`data-roster-total` 鉤子
         **換宿主**到 panel 條右端的「共 N 位」（語義不變：總量、與頁頭輪播同源同數）。 -->
    <header class="roster__head">
      <h1 class="roster__title">印家匯徵</h1>
      <div class="roster__head-actions">
        <button
          class="btn btn--primary roster__submit"
          type="button"
          data-action="person-proposal-open"
          data-person-proposal-entry="persons-index"
          @click="openProposalEntry"
        >
          舉薦印人
        </button>
      </div>
    </header>

    <section class="panel roster__panel">
      <!-- 控制條：搜索 ＋ 朝代篩選 ＋ 計數 —— 在 **panel 內、名錄之上**，
           `position: sticky` 及其 `top` / `z-index` / 背景遮蓋已隨「黏頂取消」退場
           （與另三頁「篩選條在 panel 裡、不黏頂」一致）。 -->
      <div class="roster__bar" data-roster-bar>
        <label class="roster__search">
          <span class="roster__search-icon" aria-hidden="true">搜</span>
          <input
            v-model.trim="query"
            class="roster__input"
            type="search"
            data-roster-search
            placeholder="搜尋姓名、字、號、齋號（簡繁皆可）"
            aria-label="搜尋印人"
            autocomplete="off"
          >
          <button v-if="query" class="roster__clear" type="button" aria-label="清除" @click="query = ''">×</button>
        </label>
        <!-- 朝代篩選：**文案仍叫「朝代」**、鉤子 `data-roster-dynasty` 保留原名；
             選項集合 ＝ 派生分期桶（`periodOptions`，只列有人的桶、label 帶人數）。 -->
        <label v-if="periodOptions.length" class="roster__filter">
          <select v-model="periodPick" class="roster__select" data-roster-dynasty aria-label="朝代篩選">
            <option value="">全部朝代</option>
            <option v-for="option in periodOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <!-- 計數（右端）：恆顯**總量** `共 N 位`（`data-roster-total` 換宿主到此）。
             「命中 M 位」**不在 tally** —— 只在下方 note（`AC-1068`：同屏「命中」恒恰一處）。 -->
        <div class="roster__tally">
          <span class="roster__total">共 <b data-roster-total>{{ totalLabel }}</b> 位</span>
        </div>
      </div>

      <!-- 快照降级提示（S4-D 契约）：`personIndexStatus().source === 'snapshot'`（主庫不可用、
           讀的是快照）⇒ 一行小字；CARD 正常 / `card` / `local-fallback` / 缺 `source` /
           索引未落定 ⇒ `v-if` 恆假 ⇒ **DOM 零命中**（實測四頁快照提示命中數應為 0）。
           判据单点 `personCards.isPersonSnapshotDegraded`、文案单点
           `personCards.PERSON_SNAPSHOT_NOTICE`（本頁不另造第二份字面）。 -->
      <p
        v-if="snapshotDegraded"
        class="roster__snapshot"
        data-person-snapshot-notice
      >{{ PERSON_SNAPSHOT_NOTICE }}</p>

      <!-- A–Z 豎索引：只列有人的字母（含末尾 `#`）；搜索態整個不渲染。 -->
      <nav v-if="indexLetters.length" class="roster__rail" aria-label="姓氏首字母索引">
        <button
          v-for="letter in indexLetters"
          :key="letter"
          class="roster__rail-btn"
          :class="{ 'roster__rail-btn--on': letter === activeInitial }"
          type="button"
          :data-roster-index="letter"
          :aria-label="`跳至 ${letter} 組`"
          @click="jumpTo(letter)"
        >
          {{ letter }}
        </button>
      </nav>

      <!-- note ＝ **唯一**「命中 M 位」落點（panel 計數位恒只顯「共 N 位」）：
           搜索態保留現句；朝代態（非搜索）顯「朝代：X · 命中 M 位」；
           兩態皆未生效 ⇒ 整段不渲染、`data-roster-count` 隨段 DOM 0。 -->
      <p v-if="filtering" class="roster__note" data-roster-note><template v-if="searching">檢索「<b>{{ query }}</b>」<span class="roster__dot">·</span></template><template v-else>朝代：{{ periodPick }} · </template>命中 <span class="roster__count" data-roster-count><b>{{ visibleLabel }}</b> 位</span><template v-if="searching"><span class="roster__dot">·</span>依相關度排序</template></p>
      <div class="panel__body roster__body" data-person-roster>
        <div v-if="!visibleRows.length" class="roster__empty" data-roster-empty>
          <p class="roster__empty-title">{{ emptyTitle }}</p>
          <p class="roster__empty-body">{{ emptyBody }}</p>
        </div>
        <template v-else>
          <template v-for="entry in entries" :key="entry.key">
            <!-- 組頭（A–Z ＋ 人數）：黏頂；`[data-roster-group]` 是豎索引的跳轉錨點。 -->
            <div v-if="entry.kind === 'head'" class="roster__group" :data-roster-group="entry.initial">
              <span class="roster__letter">{{ entry.initial }}</span>
              <span class="roster__gcount">{{ entry.count }} 位</span>
              <span class="roster__rule"></span>
            </div>
            <!-- 行：姓名 · 生卒 · 分期徽標 · 字 · 號 · 齋（缺字段省略；別號不上主行）。 -->
            <button
              v-else
              class="roster__row"
              type="button"
              :data-person-code="entry.card.code"
              @click="router.push({ name: 'personDetail', params: { code: entry.card.code } })"
            >
              <span class="roster__row-main">
                <span class="roster__nameline">
                  <span class="roster__name">
                    <template v-for="(part, index) in entry.card.nameParts" :key="index">
                      <mark v-if="part.hit" class="roster__mark">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                  <span v-if="entry.card.life" class="roster__life">{{ entry.card.life }}</span>
                  <!-- 僅基礎信息徽标（判定单点 `personCards.isBasicInfoOnlyCard`，与详情页同源）。 -->
                  <span
                    v-if="entry.card.basicInfoOnly"
                    class="roster__badge"
                    data-person-basic-info-badge
                  >僅基礎信息</span>
                </span>
                <span class="roster__meta">
                  <!-- 派生分期徽標（原朝代位）：`periodOf` 單點派生；派生不出 ⇒ `v-if` 假 ⇒ 整片不渲染。 -->
                  <span v-if="entry.card.period" class="roster__dyn">{{ entry.card.period }}</span>
                  <span v-if="entry.card.courtesy" class="roster__seg"><span class="roster__k">字</span>{{ entry.card.courtesy }}</span>
                  <span v-if="entry.card.art" class="roster__seg"><span class="roster__k">號</span>{{ entry.card.art }}</span>
                  <span v-if="entry.card.zhaihao" class="roster__seg"><span class="roster__k">齋</span>{{ entry.card.zhaihao }}</span>
                </span>
              </span>
            </button>
          </template>
        </template>
      </div>
    </section>

    <!-- 徵集入口：與登錄態解耦（未登錄仍渲染、可點，點擊引導登錄）；已登錄即開共用提案框。 -->
    <section class="panel roster__collect">
      <div class="panel__body roster__collect-body">
        <button
          class="btn btn--primary"
          type="button"
          data-collect-action="person-collect"
          @click="openProposalEntry"
        >
          徵集印家
        </button>
      </div>
    </section>

    <!-- 共用印人提案框（全站唯一一份表單；本頁由 h1 行右端常駐入口 / 底部徵集入口打開）。 -->
    <PersonProposalDialog v-if="proposalOpen" @close="proposalOpen = false" />
  </section>
</template>

<style scoped>
.roster {
  --roster-rail-h: 42px;
  position: relative;
}

.roster__head {
  /* 頁首塊與另三頁 `.page-head` 同形：flex 一行（h1 ＋ 行右端動作組），**上下不加內邊距**
     （h1 自身 `margin: 0`）—— h1 底邊 → panel 頂邊的 24px 只由本塊 `margin-bottom` 給
     （＝ `var(--s-5)`），不與 `.roster__panel` 的邊距疊加。 */
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3) var(--s-4);
  margin-bottom: var(--s-5);
}

.roster__title {
  /* 與另三頁 `.page-head h1` **逐值同形**（變體 B 收口，現取 `base.css` 的 `.page-head h1` ＋
     `h1` 重置實測值）：字號 `--t-2xl` ＝ 26px、字距 `0.04em` ＝ 1.04px、字重 600。
     原 `--t-3xl`（34px）／ `0.24em`（8.16px）退場。 */
  margin: 0;
  font-size: var(--t-2xl);
  letter-spacing: 0.04em;
  font-weight: 600;
}

/* h1 行右端：頁級動作【提交印人提案】單獨成組（不被 `space-between` 拆散）；
   組內逐字 `display:flex; align-items:center; gap:var(--s-3); margin-left:auto`（與
   `.square__head-actions` / `.books__head-actions` / `.publishers__head-actions` 同規）。 */
.roster__head-actions {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-left: auto;
}

.roster__dot {
  margin: 0 var(--s-2);
  color: var(--c-text-muted);
}

/* ------------------------------ 控制條（panel 內、不黏頂） ------------------------------ */
.roster__bar {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex-wrap: wrap;
  padding: var(--s-3) 0;
}

.roster__search {
  position: relative;
  flex: 1 1 260px;
  max-width: 420px;
  display: block;
}

.roster__search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.04em;
  pointer-events: none;
}

.roster__input {
  width: 100%;
  height: 40px;
  padding: 0 32px 0 34px;
  background: var(--c-surface);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-sm);
  color: var(--c-text);
  font-family: inherit;
  font-size: var(--t-md);
  outline: none;
  appearance: none;
}

.roster__input:focus {
  border-color: var(--c-brand);
}

.roster__input::placeholder {
  color: var(--c-text-muted);
}

.roster__clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 26px;
  height: 26px;
  border: 0;
  background: none;
  color: var(--c-text-muted);
  font-size: var(--t-lg);
  line-height: 1;
  cursor: pointer;
}

.roster__select {
  height: 40px;
  padding: 0 var(--s-3);
  background: var(--c-surface);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-sm);
  color: var(--c-text);
  font-family: inherit;
  font-size: var(--t-md);
  cursor: pointer;
}

/* 計數（panel 條右端）：`.roster__tally` 恆顯**總量**（不含命中段）；
   `data-roster-count` 掛在 **note** 的「命中」段內（只有 `filtering` 真時 note 才渲染
   ⇒ 鉤子隨段不渲染，常態 DOM 0、同屏命中恒一處）。 */
.roster__tally {
  display: flex;
  align-items: baseline;
  gap: var(--s-2);
  margin-left: auto;
  color: var(--c-text-muted);
  font-size: var(--t-md);
  white-space: nowrap;
}

.roster__tally b {
  color: var(--c-text);
  font-size: var(--t-lg);
}

/* ------------------------------ A–Z 豎索引 ------------------------------ */
.roster__rail {
  position: fixed;
  right: var(--s-3);
  top: 50%;
  transform: translateY(-50%);
  z-index: 18;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--s-2) var(--s-1);
  background: var(--c-surface);
  border: 1px solid var(--c-line);
  border-radius: var(--r-sm);
}

.roster__rail-btn {
  width: 26px;
  height: 21px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--c-text-muted);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  border-radius: var(--r-xs);
}

.roster__rail-btn:hover {
  color: var(--c-text);
  background: var(--c-brand-soft);
}

.roster__rail-btn--on {
  background: var(--c-brand);
  color: var(--slot-tag-text);
}

/* ------------------------------ 結果提示 / 空態 ------------------------------ */
.roster__note {
  margin: 0;
  padding: var(--s-3) 0 var(--s-2);
  border-bottom: 1px solid var(--c-line);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

.roster__note b {
  color: var(--c-brand-strong);
}

/* 快照降级小字（S4-D 名录侧）：与 `.roster__note` 同号同色，只少一道分隔线 ——
   「快照 · 主庫暫不可用」不抢主信息。恒 `v-if` 门 ⇒ 常态零 DOM。 */
.roster__snapshot {
  margin: 0;
  padding: var(--s-2) 0 0;
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

.roster__panel {
  /* `margin-top: 0`：h1 底邊 → panel 頂邊的 24px 全由 `.roster__head` 的 `margin-bottom`
     （`var(--s-5)`）給，不與本塊邊距疊加（變體 B ②）。 */
  margin-top: 0;
  padding: var(--s-2) var(--s-4) var(--s-4);
}

.roster__body {
  padding: 0;
}

.roster__empty {
  margin: var(--s-6) 0;
  padding: var(--s-6) var(--s-5);
  border: 1px dashed var(--c-line);
  text-align: center;
}

.roster__empty-title {
  margin: 0 0 var(--s-2);
  color: var(--c-text);
  font-size: var(--t-lg);
  letter-spacing: 0.16em;
}

.roster__empty-body {
  margin: 0;
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  line-height: 1.9;
}

/* ------------------------------ 組頭 ------------------------------ */
.roster__group {
  /* 組頭黏頂只避**站頭**：控制條已不黏頂（`.roster__bar` 並入 panel 且去 `sticky`），
     故 `top` / `scroll-margin-top` 由 `calc(header + 舊控制條 68px)` 收到 `header` 本身。 */
  position: sticky;
  top: var(--layout-header-h);
  z-index: 10;
  display: flex;
  align-items: baseline;
  gap: var(--s-3);
  padding: var(--s-3) 0 var(--s-2);
  background: var(--slot-panel-bg);
  border-bottom: 1px solid var(--c-line);
  scroll-margin-top: calc(var(--layout-header-h) - 2px);
}

.roster__letter {
  font-size: var(--t-xl);
  font-weight: 600;
  letter-spacing: 0.12em;
}

.roster__gcount {
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.05em;
}

.roster__rule {
  flex: 1;
  height: 1px;
  background: var(--c-line);
  margin-bottom: 4px;
}

/* ------------------------------ 行 ------------------------------ */
.roster__row {
  display: flex;
  align-items: flex-start;
  gap: var(--s-4);
  width: 100%;
  padding: var(--s-3) var(--s-2);
  border: 0;
  border-bottom: 1px solid var(--c-line);
  background: none;
  color: var(--c-text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.roster__row:hover {
  background: var(--c-brand-soft);
}

.roster__row-main {
  flex: 1;
  min-width: 0;
}

.roster__nameline {
  display: flex;
  align-items: baseline;
  gap: var(--s-3);
  flex-wrap: wrap;
}

.roster__name {
  font-size: var(--t-lg);
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 1.4;
}

.roster__mark {
  background: var(--c-brand-soft);
  color: var(--c-brand-strong);
  padding: 0 1px;
}

.roster__life {
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.03em;
}

/* 僅基礎信息徽标：只取既有令牌（`--c-line` / `--c-text-muted` / `--r-xs` / `--t-xs`）。 */
.roster__badge {
  padding: 1px var(--s-2);
  border: 1px dashed var(--c-line);
  border-radius: var(--r-xs);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.roster__meta {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
  margin-top: var(--s-1);
  font-size: var(--t-sm);
  color: var(--c-text-muted);
}

.roster__dyn {
  min-width: 38px;
  padding: 0 6px;
  border: 1px solid var(--c-line);
  border-radius: var(--r-xs);
  color: var(--c-text);
  font-size: var(--t-xs);
  letter-spacing: 0.06em;
  text-align: center;
}

.roster__seg {
  white-space: nowrap;
}

.roster__k {
  margin-right: 4px;
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}

/* ------------------------------ 徵集入口 ------------------------------ */
.roster__collect {
  margin-top: var(--s-5);
}

.roster__collect-body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--s-2);
}

.roster__submit {
  flex: none;
  white-space: nowrap;
}

/* ------------------------------ 窄屏（≤640px）：索引轉橫排黏頂 ------------------------------ */
@media (max-width: 640px) {
  /* 控制條已不黏頂 ⇒ 原 `position: static`（關黏頂用）退場，只留窄屏內邊距微調。 */
  .roster__bar {
    padding: var(--s-2) 0 var(--s-3);
  }

  /* 計數整組回落一行、靠右（原 `.roster__count` 窄屏口徑，宿主換成 `.roster__tally`）。 */
  .roster__tally {
    margin-left: 0;
    width: 100%;
    justify-content: flex-end;
  }

  .roster__rail {
    position: sticky;
    top: var(--layout-header-h);
    right: auto;
    transform: none;
    flex-direction: row;
    align-items: center;
    gap: 0;
    width: 100%;
    padding: var(--s-1) var(--s-2);
    overflow-x: auto;
    background: var(--c-bg);
    border: 0;
    border-bottom: 1px solid var(--c-line);
    border-radius: 0;
    scrollbar-width: none;
  }

  .roster__rail::-webkit-scrollbar {
    display: none;
  }

  .roster__rail-btn {
    flex: none;
    width: 26px;
    height: 30px;
  }

  .roster__group {
    top: calc(var(--layout-header-h) + var(--roster-rail-h));
    scroll-margin-top: calc(var(--layout-header-h) + var(--roster-rail-h));
  }

  .roster__panel {
    padding: var(--s-1) var(--s-2) var(--s-3);
  }

  .roster__row {
    padding: var(--s-3) var(--s-1);
  }
}
</style>
