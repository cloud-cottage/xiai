
<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import FilterBar from '../components/FilterBar.vue'
import SealCard from '../components/SealCard.vue'
/* **【單獨列出影像】的影像瀑布流**（裁定件 ③）：只在 `view=img` 分支渲染，与卡片网格互斥。 */
import SealImageMasonry from '../components/SealImageMasonry.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import PlaceholderPanel from '../components/PlaceholderPanel.vue'
import UploadSealDialog from '../components/UploadSealDialog.vue'
import SealFolderPicker from '../components/SealFolderPicker.vue'
/* 管理员专属入口按钮的角标（唯一实现；配 `.btn--admin` 虚线轮廓）。 */
import AdminBadge from '../components/AdminBadge.vue'
/* **頁頭輪播統計**（本單）：把本頁 `statsItems` 發布到 `square` 路由名（頁頭輪播渲染）。
   緩存（24h localStorage）未過期 ⇒ `loadCatalogStats` 直接跳過兩個只為統計行的取數口
   （`catalogStats` ＋ `catalogStatsExtra`）。 */
import { publishHeaderStats, clearHeaderStats, isHeaderStatsCacheFresh } from '../services/headerStats.js'
/* **識別編碼精確查**（§5）：服務層單點（decode ⇒ 按 `no` 等值匹配；查無即「查無此印」）。
   編碼入口已上收**頁頭單框雙態搜索**（`HeaderSearch`）—— 本頁只按 `route.query.code` 精確查，
   不再另設獨立 OTP 控件（全站唯一入口，任何頁面可用、鏈接可分享）。 */
import { findSealByCode } from '../services/seals.js'
import { seals, corrections, points, imageFaces, sealCards, personCards, persons } from '../services/index.js'
/* **印人命中條（本單）**：檢索算法真源 ＝ `personSearch.js`（`buildPersonIndex` /
   `searchPersons`，與 `/persons` 名錄、印面作者選人控件共用同一份）——**不另立第二套搜索**。 */
import { buildPersonIndex, searchPersons } from '../services/personSearch.js'
/* **印人命中條的分期片段（S4-D）**：原「朝代」片段改**派生分期**，判年單點
   `utils/periodFromYear.js::periodLabel`（`mature_year` 能派 ⇒ 用它，否則 `birth_year`；
   派生不出 ⇒ 空串 ⇒ 該片段省略 ⇒ 標籤只餘姓名、**不出空括號**）。 */
import { periodLabel } from '../utils/periodFromYear.js'
import { DYNASTY_OPTIONS, FACE_CONTENT_OPTIONS, FACE_STYLE_OPTIONS, SEAL_CLASS_OPTIONS } from '../data/seed.js'
import { isLoggedIn } from '../data/session.js'
import { saveLocalBinary } from '../utils/file.js'

const route = useRoute()
const router = useRouter()

const logged = isLoggedIn
const dynasty = computed(() => (typeof route.query.dynasty === 'string' ? route.query.dynasty : ''))
/* 四维度筛选（R-34）：朝代 / 印面内容（`seal_type`）/ 印面风格（`face_style`）/ **大類（`seal_class`）**。
   URL 参数名与**服务层参数名逐字一致**（`content` / `style` / `sealClass`），便于取证与分享链接。 */
const content = computed(() => (typeof route.query.content === 'string' ? route.query.content : ''))
const style = computed(() => (typeof route.query.style === 'string' ? route.query.style : ''))
/* **大類**（第 4 维度，与前三者并列）：`seal_class` 是**印面级**键（无回落）。 */
const sealClass = computed(() => (typeof route.query.sealClass === 'string' ? route.query.sealClass : ''))
const keyword = computed(() => (typeof route.query.q === 'string' ? route.query.q.trim() : ''))

/* ============================================================================
   **【單獨列出影像】開關與影像模式（裁定件 ②）**
   ----------------------------------------------------------------------------
   · 開關**只在 URL 帶非空關鍵詞 `q` 時渲染**（無關鍵詞 ⇒ 無開關、也無影像模式 ——
     默認維持「一印章一卡片」）；
   · 狀態由 URL 參數承載：`view=img` ⇒ 影像模式；可分享、可後退；
     打開 `router.replace` **保留既有 query 只加 `view=img`**，關閉時**刪掉 `view`**；
   · 切換 ⇒ 列表**重置到第一页**（與四維篩選 / 關鍵詞變化同一個 watch 分支），
     且**不清空關鍵詞與四維篩選**（`applyQuery` 也保留 `view`，見下）。
   ============================================================================ */
const imageModeOn = computed(() => typeof route.query.view === 'string' && route.query.view === 'img')
/* 影像模式的總開關：`view=img` **且**帶關鍵詞 —— 關鍵詞一旦清空即回到卡片模式，
   不會留下「URL 說是影像模式、卻沒有出口」的死路（開關本來就只在有關鍵詞時渲染）。 */
const imageView = computed(() => imageModeOn.value && keyword.value !== '')
/** 開關渲染判據（裁定件 ②：僅在帶非空關鍵詞時出現）。 */
const showImageToggle = computed(() => keyword.value !== '')

/* ============================================================================
   **印人命中條（本單）**
   ---------------------------------------------------------------------------- · 關鍵詞非空時，用**已有人物索引**算出「姓名相符」的印人：
       行集 ＝ 名録讀面 `persons.listPersons()`（本地 thin 行 ＋ CARD 屬性合併，與
       `/persons` 印家匯徵**同源**）；檢索算法真源 ＝ `services/personSearch.js`
       （`buildPersonIndex` ＋ `searchPersons`）—— **不另立第二套搜索、零新增網絡請求**
       （人物索引 `personCards.loadPersonIndex()` 進頁首屏已預熱，進程內單例）。
   · **名録未落定 ⇒ 用已預熱的 CARD 索引行當替身（本單修）**：名録讀面
     `readCollection` 的 `pending ⇒ 空集` 是**既有凍結口徑**（防「先假後真」，一字未改），
     而整輪水合逐集合**串行**、**末尾才原子發布快照** ⇒ 線上實測名録要 **17〜20 秒**才讀得到
     （索引 1.7 秒就緒）⇒ 改前命中條在冷啟動的十幾秒裡**恆零渲染**，15 秒內看就是「某個關鍵詞
     沒有命中條」。故名録行集為空時退回 `personCards.personIndexRows()`（**同一份已預熱快照**、
     零新請求）；名録一落定即回到名録行（顯示生卒、鏈接 `PR…` 號），穩態行為與改前逐字一致。
   · 索引行**只有九位 `person_id`、沒有 `code`** ⇒ 行編碼取值鏈補末一項 `person_id`；
     詳情頁 `loadPersonDetail` 本就認九位號（`/persons/100000073` 實測可開）⇒ 不上屏死鏈。
   · 索引未就緒 / 載入失敗 ⇒ **靜默零渲染**（不報錯、不影響印章結果）；關鍵詞空 /
     無命中 ⇒ 同樣**零 DOM**（`v-if` 判據，不是 CSS 隱藏 / `disabled`）。
   · 顯示面：`姓名（生卒 · 朝代）`，缺值整段省略（不留空括號 / 雙點）；最多 3 位，
     超出 ⇒ 「共 N 位，查看全部」。鉤子：容器 `data-square-person-hits`、每條
     `data-square-person-hit="<code>"`、鏈接 `data-square-person-hit-link`。
   ============================================================================ */
/** 一條最多列 3 位；超出 ⇒ 「共 N 位，查看全部」。 */
const PERSON_HIT_LIMIT = 3

/** 單值取文本（`null` / `undefined` ⇒ `''`；其餘 trim）。 */
function personHitText(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 顯示名（**單點** `persons.personName`＝數據層 `personDisplayName` 投影；不另立名表）。 */
function personHitNameOf(row) {
  return persons.personName(row) || ''
}

/** 行編碼（詳情路由參數）：`code` ⇒ `id` ⇒ `_id` ⇒ CARD `person_id`。
 *  **末一項 `person_id`（本單補）**：名録未落定時命中條用**已預熱的 CARD 索引行**當替身，
 *  索引行鍵面只有九位 `person_id`、沒有 `code`（`personCards.normalizeIndexRow` 封閉鍵面）
 *  ⇒ 缺這項就把整行過濾掉（線上症狀：冷啟動十幾秒內命中條恆零渲染）。九位號是详情页
 *  `loadPersonDetail` 本就認的編號形態（`getPersonCard` 載荷「九位號或 `PR…` 均可」，
 *  實測 `/persons/100000073` 正常出頁）⇒ 鏈接可開、不是死鏈。 */
function personHitCodeOf(row) {
  if (!row || typeof row !== 'object') return ''
  return (
    personHitText(row.code) ||
    personHitText(row.id) ||
    personHitText(row._id) ||
    personHitText(row.person_id)
  )
}

/** 生卒（兩端 ⇒ `1904–1984`；只一端 ⇒ 該端；皆無 ⇒ 空串 ⇒ 該片段省略）。 */
function personHitLifeOf(row) {
  const birth = personHitText(row && row.birth_year)
  const death = personHitText(row && row.death_year)
  if (birth && death) return `${birth}–${death}`
  return birth || death
}

/** 分期片段（**由 `mature_year`／`birth_year` 派生**；派生不出 ⇒ 空串 ⇒ 該片段省略）。
 *  S4-D：原「朝代」片段（`row.dynasty`）退場 —— 行上無 `dynasty` 鍵也照常工作，
 *  且**不出空括號、不顯 `undefined`**。 */
function personHitPeriodOf(row) {
  const item = row && typeof row === 'object' ? row : {}
  return periodLabel(item.mature_year || item.birth_year)
}

/** 命中行（**全量**；關鍵詞空 / 索引未就緒 ⇒ `[]`）。
 *  **行集（本單修）**：名録讀面 `listPersons()` 為空（`pending` 未落定 / 雲端失敗回落後
 *  本機無名録 / 名録真空）⇒ 退回**已預熱的 CARD 索引行** `personCards.personIndexRows()`
 *  （同一份啟動預熱快照、零新增網絡請求）；名録有行 ⇒ 仍以名録為準（穩態與改前逐字一致，
 *  也避免同一人索引行 / 名録行各出一條）。 */
const personHitRowsAll = computed(() => {
  const kw = keyword.value
  if (!kw) return []
  /* 索引未就緒（載入失敗 / 尚未落定）⇒ 靜默零渲染。 */
  if (!personCards.personIndexReady()) return []
  try {
    const roster = persons.listPersons()
    const source =
      Array.isArray(roster) && roster.length > 0 ? roster : personCards.personIndexRows()
    if (!Array.isArray(source) || source.length === 0) return []
    return searchPersons(buildPersonIndex(source), kw)
  } catch {
    /* 檢索面任何异常一律收斂為零命中：不報錯、不影響印章結果。 */
    return []
  }
})

/** 可上屏的命中（有編碼、有姓名；「共 N 位」計數取索引命中總數）。 */
const personHitRows = computed(() =>
  personHitRowsAll.value.filter((row) => personHitCodeOf(row) && personHitNameOf(row))
)

/** 命中總數（與索引 `searchPersons` 長度同源）。 */
const personHitCount = computed(() => personHitRowsAll.value.length)

/** 上屏條目（最多 `PERSON_HIT_LIMIT` 位）。 */
const personHitItems = computed(() =>
  personHitRows.value.slice(0, PERSON_HIT_LIMIT).map((row) => {
    const name = personHitNameOf(row)
    const parts = [personHitLifeOf(row), personHitPeriodOf(row)].filter(Boolean)
    return {
      code: personHitCodeOf(row),
      label: parts.length > 0 ? `${name}（${parts.join(' · ')}）` : name
    }
  })
)

/** 超出 3 位 ⇒ 「共 N 位，查看全部」入口。 */
const personHitMore = computed(() => personHitCount.value > PERSON_HIT_LIMIT)

/** 命中條渲染判據（關鍵詞空 / 無命中 / 索引未就緒 ⇒ `false` ⇒ **零 DOM**）。 */
const showPersonHits = computed(() => personHitItems.value.length > 0)

/* 任何一次写入后 +1，使下面的派生读数立即重算（服务层读的是已落盘数据）；
   列表侧同样依赖它 ⇒ 上傳 / 清除本機資料後自動**重置到首頁**重拉。 */
const dataVersion = ref(0)

/* 管理员专属「上传印章」按钮：以服务层判定为准（普通用户 / 游客为 false ⇒ 不渲染）。 */
const canUploadSeal = computed(() => seals.canUploadSeal())

/* ============================================================================
   **列表 ＝ 分頁消費 `listSealCards`（本單）**
   ----------------------------------------------------------------------------
   改前：`seals.listSeals()` 在渲染期同步全量組裝（雲端 11,800 行）⇒ 首屏實測 28〜42 秒。
   改後：
     · 首屏只請求 **48 枚**（`SQUARE_PAGE_SIZE`）；滾到底（`IntersectionObserver`，提前
       400px 預取）或按「載入更多」按 **`next_cursor` 續拉**；
     · 續拉觸發條件 ＝ `has_more === true` **且** `next_cursor` 非空 **且** 當前沒有在飛的
       請求（`moreBusy` / `pageLoading` 皆 false）；
     · 四維篩選（朝代 / 印面內容 / 印面風格 / 大類）與**關鍵詞 `q`** 一併**下推**為請求參數
       （映射表真源 ＝ `sealCards.SQUARE_FILTER_PARAMS`；請求恰 **7 鍵**），關鍵詞由服務端
       **全庫**檢索，不再客戶端過濾已載入的頁；
     · 篩選 / 關鍵詞變化或 `dataVersion` 變 ⇒ **重置到首頁**（丟掉舊游標與累積行）；
     · 封面圖取行上的 `thumb_key` / `display_key`（`SealCard` 負責）⇒ **不再依賴全量水合的
       seals / faces 映射**；
     · 無雲端 / 雲端讀失敗 ⇒ 服務層返回本機示範資料（`fallback:true`）＋ 本頁顯式提示。
   · **關鍵詞 `?q=` 仍由 URL 承載**（可分享、可後退）：`route.query.q` trim 後隨請求下推；
     上屏「共 N 枚」一律取服務端 `total`；**不得**再上屏任何「只覆已載入頁」的降級計數
     與其配套提示（規範 §3.81.7 / `AC-723` 判負面）。
   ============================================================================ */
const PAGE_SIZE = sealCards.SQUARE_PAGE_SIZE

/** 累積的卡片行（雲端回包的 16 鍵行 / 本機降級行）。 */
const cards = ref([])
/** 服務端不透明游標（本層不解析、不猜測）。 */
const nextCursor = ref('')
/** 續拉閘門：`has_more` 為真且游標非空才可續拉。 */
const hasMore = ref(false)
/** `total` 取自服務端（本機降級 ⇒ 本機命中總數）。 */
const totalCount = ref(0)
const pageLoading = ref(true)
const moreBusy = ref(false)
const pageError = ref('')
/** 本頁是否為「本機示範資料」兜底（與 `dataSource.failed` 分立：兩者都可能成立）。 */
const fallbackPage = ref(false)
/** 兜底原話（服務層透傳的 `message`；上屏只作補充，不替代既有提示文案）。 */
const fallbackDetail = ref('')
/** 請求代次：篩選連點 / 分頁並發時，**只認最後一代**的回包（丟掉過期結果）。 */
let requestGen = 0

/** 當前的四維篩選 ＋ 關鍵詞（視圖參數名；翻譯成請求參數由服務層單點負責）。 */
function filterArgs() {
  return {
    dynasty: dynasty.value,
    content: content.value,
    style: style.value,
    sealClass: sealClass.value,
    q: keyword.value
  }
}

/** 首屏 / 重置：清空游標與累積行，只拉第 1 頁。 */
async function loadFirstPage() {
  const gen = ++requestGen
  pageLoading.value = true
  moreBusy.value = false
  pageError.value = ''
  cards.value = []
  nextCursor.value = ''
  hasMore.value = false
  totalCount.value = 0
  fallbackPage.value = false
  fallbackDetail.value = ''
  const out = await sealCards.listSealCardPage({ ...filterArgs(), cursor: '', limit: PAGE_SIZE })
  if (gen !== requestGen) return
  pageLoading.value = false
  if (!out.ok) {
    pageError.value = out.message || '雲端藏品資料暫時未能讀取，請稍後再試。'
    return
  }
  cards.value = out.rows
  nextCursor.value = out.next_cursor
  hasMore.value = out.has_more && out.next_cursor !== ''
  totalCount.value = out.total
  fallbackPage.value = out.fallback === true
  fallbackDetail.value = out.fallback ? String(out.message || '') : ''
}

/** 續拉一頁（滾到底 / 「載入更多」同一執行點；並發去重、過期回包丟棄）。 */
async function loadMore() {
  if (!hasMore.value || !nextCursor.value || moreBusy.value || pageLoading.value) return
  const gen = requestGen
  const cursor = nextCursor.value
  moreBusy.value = true
  pageError.value = ''
  const out = await sealCards.listSealCardPage({ ...filterArgs(), cursor, limit: PAGE_SIZE })
  if (gen !== requestGen) return
  moreBusy.value = false
  if (!out.ok) {
    pageError.value = out.message || '載入更多藏品時失敗，請稍後再試。'
    return
  }
  /* 去重（同一 `stamp_id` 只上屏一張）：游標重疊 / 亂序時不漏不重，v-for 的 key 也不會撞。 */
  const seen = new Set(cards.value.map((row) => row.stamp_id))
  const fresh = out.rows.filter((row) => !seen.has(row.stamp_id))
  cards.value = cards.value.concat(fresh)
  nextCursor.value = out.next_cursor
  hasMore.value = out.has_more && out.next_cursor !== ''
  if (out.total > 0) totalCount.value = out.total
  if (out.fallback === true) {
    fallbackPage.value = true
    fallbackDetail.value = String(out.message || '')
  }
}

/* ============================================================================
   **影像模式（`view=img`）的分頁狀態（裁定件 ④：每頁 60 張；與卡片狀態**分立**）
   ----------------------------------------------------------------------------
   · 與卡片模式**互斥**：同一時刻只渲染一種（模板 `v-if / v-else-if` 分支）；
   · `imageTotal` ＝ 服務端 `total` ＝ **命中印章數（枚）**，**不是**影像張數 ——
     上屏一律把「命中 N 枚印章」與「已載入 M 張影像」分開寫，禁止拿 total 冒充張數；
   · 雲端讀不到（`ok:false`）⇒ **不回落本機示範資料**（本機無影像真源）：固定降級原文
     ＋「重新讀取」入口（`imageError`），**不靜默、不上屏 0 張冒充成功**。
   ============================================================================ */
const IMAGE_PAGE_SIZE = sealCards.SEAL_IMAGE_PAGE_SIZE
/** 累積的影像行（13 鍵行；按 `image_id` 去重後上屏）。 */
const imageRows = ref([])
const imageCursor = ref('')
const imageHasMore = ref(false)
/** **命中印章數**（枚；服務端 `total` 的語義 —— 不是影像張數）。 */
const imageTotal = ref(0)
const imageLoading = ref(false)
const imageMoreBusy = ref(false)
/** 影像模式固定降級原文（⑤）；非空 ⇒ 上屏錯誤提示 ＋「重新讀取」。 */
const imageError = ref('')
/** 影像請求代次：只認最後一代的回包（丟掉過期結果）。 */
let imageRequestGen = 0

/** 固定降級原文（與服務層同一句真源，不在視圖另造第二份）。 */
const IMAGE_UNAVAILABLE = sealCards.SEAL_IMAGE_UNAVAILABLE_MESSAGE

/** 按 `image_id` 去重（游標重疊 / 亂序時不漏不重，v-for 的 key 也不會撞）。 */
function dedupeImageRows(rows) {
  const seen = new Set()
  const fresh = []
  for (const row of rows) {
    const id = row && typeof row.image_id === 'string' ? row.image_id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    fresh.push(row)
  }
  return fresh
}

/** 影像模式首頁：清空游標與累積行，只拉第 1 頁（60 張）。 */
async function loadImageFirstPage() {
  const gen = ++imageRequestGen
  imageLoading.value = true
  imageMoreBusy.value = false
  imageError.value = ''
  imageRows.value = []
  imageCursor.value = ''
  imageHasMore.value = false
  imageTotal.value = 0
  const out = await sealCards.listSealImagePage({ ...filterArgs(), cursor: '', limit: IMAGE_PAGE_SIZE })
  if (gen !== imageRequestGen) return
  imageLoading.value = false
  if (!out.ok) {
    imageError.value = out.message || IMAGE_UNAVAILABLE
    return
  }
  imageRows.value = dedupeImageRows(out.rows)
  imageCursor.value = out.next_cursor
  imageHasMore.value = out.has_more && out.next_cursor !== ''
  if (out.total > 0) {
    imageTotal.value = out.total
    /* `total` ＝ 命中印章數（枚）—— 與卡片模式同一把尺，喂給頁頭篩選條的「共 N 枚」。 */
    totalCount.value = out.total
  }
}

/** 影像模式續拉（滾到底 / 「載入更多」同一執行點；並發去重、過期回包丟棄）。 */
async function loadImageMore() {
  if (!imageView.value || !imageHasMore.value || !imageCursor.value) return
  if (imageMoreBusy.value || imageLoading.value) return
  const gen = imageRequestGen
  const cursor = imageCursor.value
  imageMoreBusy.value = true
  imageError.value = ''
  const out = await sealCards.listSealImagePage({ ...filterArgs(), cursor, limit: IMAGE_PAGE_SIZE })
  if (gen !== imageRequestGen) return
  imageMoreBusy.value = false
  if (!out.ok) {
    imageError.value = out.message || IMAGE_UNAVAILABLE
    return
  }
  imageRows.value = dedupeImageRows(imageRows.value.concat(out.rows))
  imageCursor.value = out.next_cursor
  imageHasMore.value = out.has_more && out.next_cursor !== ''
  if (out.total > 0) {
    imageTotal.value = out.total
    totalCount.value = out.total
  }
}

/** 影像模式「重新讀取」（⑤：只重讀影像；**不**靜默、**不**回落本機示範資料）。 */
function retryImageMode() {
  void loadImageFirstPage()
}

/** 開關開 / 關（裁定件 ②）：`router.replace` 保留既有 query，只加 / 刪 `view=img`。 */
function toggleImageView() {
  const query = Object.assign({}, route.query)
  if (imageView.value) delete query.view
  else query.view = 'img'
  const nav = router.replace({ name: 'square', query })
  if (nav && typeof nav.catch === 'function') nav.catch(() => {})
}

/* 篩選 / 關鍵詞變化、寫入後、**影像開關切換** ⇒ 重置到首頁（`q` 與四維篩選**同權**：
   游標清空、列表清空、重拉第 1 頁 —— 關鍵詞由服務端全庫檢索，**不在前端二次過濾**）。
   影像模式（裁定件 ②）：`imageView` 入依賴面 ⇒ 開 / 關開關即**重置到第一页**，
   切換只換列表形態、**不清空關鍵詞與四維篩選**。
   **落點**：本 watch 建在影像狀態（`IMAGE_PAGE_SIZE` / `imageRows` …）**之後** ——
   `immediate:true` 首拍同步執行時不得踩 TDZ。 */
watch(
  () => [dynasty.value, content.value, style.value, sealClass.value, keyword.value, imageView.value, dataVersion.value],
  () => { if (imageView.value) void loadImageFirstPage(); else void loadFirstPage() },
  { immediate: true }
)

/* 滾到底自動續拉：哨兵元素常駐在網格之後；不支援 `IntersectionObserver` 的環境
   仍可用「載入更多」按鈕（同一執行點）。 */
const sentinel = ref(null)
let sentinelObserver = null
/* 庫存總量（頁頭統計行）：失敗 ⇒ `null` ⇒ **整行不渲染**（不上屏「0 枚」冒充）。 */
const stats = ref(null)
/* 頁頭統計行增量計數（`catalogStatsExtra`：`edges` ＝ 【邊款 N 面】）。失敗 ⇒ `null`
   ⇒ 該項數字位顯示佔位 `—`（**不折 0**），其餘三項照常上屏。 */
const statsExtra = ref(null)
/**
 * 頁頭統計行四項（`PageStats` 的 `items`，每項恰三鍵 `{label, value, unit}`、順序固定
 * ＝ 璽印 → 印面 → **邊款** → 影像）。
 * **`stats` 為 `null` ⇒ 空陣列 ⇒ 整行不渲染**（`catalogStats` 是本行的存在性判據）；
 * `edges` 不可得 ⇒ 該項 `value: null` ⇒ 佔位 `—`。
 */
const statsItems = computed(() => {
  const s = stats.value
  if (!s) return []
  const extra = statsExtra.value
  return [
    { label: '璽印', value: s.seals, unit: '枚' },
    { label: '印面', value: s.faces, unit: '個' },
    { label: '邊款', value: extra ? extra.edges : null, unit: '面' },
    { label: '影像', value: s.images, unit: '張' }
  ]
})

/**
 * 讀頁頭統計行（公開只讀 `catalogStats` ＋ `catalogStatsExtra`；兩者載荷空、**恰兩個取數口**）。
 * **失敗不寫 0**：`sealCards.catalogStats()` 失敗回 `null` ⇒ 保持 `stats = null` ⇒ 整行不渲染；
 * `catalogStatsExtra()` 失敗回 `null` ⇒ 【邊款】項佔位 `—`（其餘三項照常），
 * 絕不把「讀不到」上屏成「庫存為零」。兩計數無因果依賴 ⇒ 並行發起。
 */
async function loadCatalogStats() {
  /* 緩存（24h localStorage）未過期 ⇒ 兩個**只為統計行**的取數口（`catalogStats` ＋
     `catalogStatsExtra`）都不發（本單主要收益）；頁頭輪播直接用緩存渲染。
     緩存缺失 / 過期 ⇒ 照常發、渲染、回寫緩存（見 `publishHeaderStats('square', …)`）。 */
  if (isHeaderStatsCacheFresh('square')) return
  const [sealStats, extraStats] = await Promise.all([
    sealCards.catalogStats().catch(() => null),
    sealCards.catalogStatsExtra().catch(() => null)
  ])
  stats.value = sealStats
  statsExtra.value = extraStats
}
watch(dataVersion, () => { void loadCatalogStats() })

/* 頁頭輪播統計（本單）：`statsItems` 落定後發布到 `square`；卸載清除。
   未落定（`stats=null` ⇒ 空 / 取數失敗）⇒ 不發布 ⇒ 顯示層回落緩存值；無緩存 ⇒ 整塊不渲染。 */
watch(statsItems, (items) => publishHeaderStats('square', items), { immediate: true })
onBeforeUnmount(() => clearHeaderStats('square'))

onMounted(() => {
  void loadCatalogStats()
  /* **人物索引在本页首屏预热一次（本单）**：卡片作者显示名要按**已加载**的 CARD 人物索引解析
     （`db.js::resolveAuthorName` 零 `await`、零网络）⇒ 进到广场就触发 `loadPersonIndex`。
     它是**进程内单例**：已加载 ⇒ 直接返回、失败 60s 内不再发请求、并发合并成一次 ⇒
     **不是第二条拉取路径、更不是轮询**（`services/bootstrap.js` 启动引导里预热的也是同一个）。 */
  personCards.loadPersonIndex().catch(() => {})
  if (typeof IntersectionObserver !== 'function') return
  sentinelObserver = new IntersectionObserver(
    (entries) => {
      /* 兩種模式共用同一個哨兵（模板上任一時刻只渲染一個）：影像模式續拉影像，其餘續拉卡片。 */
      if (!entries.some((entry) => entry.isIntersecting)) return
      if (imageView.value) void loadImageMore()
      else void loadMore()
    },
    { rootMargin: '400px 0px' }
  )
  if (sentinel.value) sentinelObserver.observe(sentinel.value)
})
watch(sentinel, (el, prev) => {
  if (!sentinelObserver) return
  if (prev) sentinelObserver.unobserve(prev)
  if (el) sentinelObserver.observe(el)
})
onBeforeUnmount(() => {
  if (sentinelObserver) sentinelObserver.disconnect()
  sentinelObserver = null
})

/* **列表 ＝ 服務端分頁 rows 原樣上屏**：關鍵詞 `q` 已下推為請求第 7 鍵（服務端全庫檢索）
   ⇒ 本層**不再做任何關鍵詞二次過濾**（`filter` / `slice` / `sort` 一律不加），
   「共 N 枚」一律取服務端 `total`。 */

/* **數據源狀態（只讀）**：仍用於「本機示範資料」提示與孤兒行計數，**不再驅動列表水合**。 */
const dataSource = computed(() => seals.dataSourceState())
const hydrating = computed(() => pageLoading.value)
/* **O-1（本單不變）**：雲端讀取失敗已回落本機示範資料 ⇒ 顯式告知 ＋ 重試入口（不靜默）。
   判據兩支：數據層狀態 `failed`，或本頁回包自帶 `fallback`（分頁路徑的失敗兜底）。 */
const demoFallback = computed(() => dataSource.value.failed || fallbackPage.value)

async function retryDataSource() {
  pageError.value = ''
  await seals.retryDataSource()
  await loadFirstPage()
}

/* ============================================================================
   一次性提示（刪印章後跳回廣場｜本單）
   ----------------------------------------------------------------------------
   载体 ＝ 路由 query `notice`（跳转时带上，**读后立即 replace 清除**）：
   ① 只消费一次（刷新 / 返回都不会再弹）；② **不新增全局状态库**（零 store、零持久层）。
   ============================================================================ */
const SQUARE_NOTICES = Object.freeze({
  'seal-deleted': '已刪除印章（編號已釋放）。',
  'local-db-cleared': '本機資料已清除（雲端資料不受影響）。'
})

/* ============================================================================
   識別編碼精確查（口径件 §5｜R-4）
   ----------------------------------------------------------------------------
   · 唯一入口 ＝ **頁頭單框雙態搜索**（`HeaderSearch.vue`：5 / 8 格、首字符自動判型、
     非法字符就地拒、退格至空復原）；本頁**不再渲染**獨立 OTP 控件。
   · 本頁只讀 `route.query.code` ⇒ 服務層 `findSealByCode` decode ⇒ **按 `no` 精確等值匹配**；
     查無 ⇒ `查無此印` **空態**，**絕不回落關鍵詞 `q`、絕不模糊匹配**。
   · 命中 ⇒ 就地 `replace` 直達該印章詳情（`stamp_id` 精確等值路由；R-6：舊碼不受理、
     不加兼容分支；`replace` 使返回鍵不會回到已命中的 `?code=` 頁、避免重導航迴環）。
   ============================================================================ */
const codeQuery = computed(() =>
  typeof route.query.code === 'string' ? route.query.code.trim().toUpperCase() : ''
)
/* 任何一次寫入後 +1 ⇒ 與列表同源重算（服務層讀的是已落盤數據）。 */
const codeLookup = computed(() => {
  void dataVersion.value
  if (!codeQuery.value) return null
  return findSealByCode(codeQuery.value)
})
const codeMiss = computed(() => !!codeLookup.value && !codeLookup.value.ok)
const codeMissDesc = computed(() => {
  const lookup = codeLookup.value
  if (!lookup || lookup.ok) return ''
  return lookup.reason === 'NOT_FOUND'
    ? '查無此印：請核對識別編碼後再試；本入口不會改用關鍵詞檢索，也不做近似匹配。'
    : lookup.message
})

/* `?code=` 落地（頁頭 OTP 提交 / 分享鏈接打開）⇒ 命中即直達詳情；查無則留在本頁顯示空態。
   **與數據層同源重算**：雲端快照是 `shallowRef`（`data/cloudbase.js`），`codeLookup` 讀它 ⇒ 依賴
   被自然追蹤 —— 水合**晚到**時本效應會再跑一次並補做直達（掛載時只查一次的 `watch` 會漏掉這一拍）。 */
watchEffect(() => {
  const lookup = codeLookup.value
  if (!lookup || !lookup.ok) return
  const nav = router.replace({ name: 'seal-detail', params: { id: lookup.seal.stamp_id } })
  /* 冗余導航（本就在目標頁）不製造未處理拒絕；非冗余導航的失敗仍由路由層失敗面承接。 */
  if (nav && typeof nav.catch === 'function') nav.catch(() => {})
})
/* ============================================================================
   筛选条四维度值集（R-21 / R-30 / R-31 / R-34）
   ----------------------------------------------------------------------------
   四维度＝① 朝代 `dynasty`（DYNASTY_OPTIONS 15 类）② 印面内容 `seal_type`
   （FACE_CONTENT_OPTIONS 9 类）③ 印面风格 `face_style`（FACE_STYLE_OPTIONS 23 类）
   ④ **大類 `seal_class`（SEAL_CLASS_OPTIONS 3 类，印面级、无回落）**。
   值集口径 ＝ **只列真源常量**（规范顺序）——**不再 ∪ 库内派生值**、**不生成 `UNKNOWN`
   一类占位项**（与 `UploadSealDialog.vue` / `SealDetailView.vue` 已废除 union 的形态
   **逐字同口径**）。真源缺位 ⇒ 沿用既有**可读降级提示**（不自造第二套常量，也不拿
   库内旧值冒充完整值集）。库内**真源外旧值**由**数据侧**一次性幂等迁移
   （管理员 op `migrateSealValueDomains`）收敛 ⇒ 不再靠上屏面兜底。
   形制（`shape`）**不参与筛选**（印章级固定属性；规范明示不参与）。
   筛选**按印面聚合**由服务层实现，本页只传参。
   ============================================================================ */
const DYNASTY_LISTED = Array.isArray(DYNASTY_OPTIONS) ? DYNASTY_OPTIONS.filter(Boolean) : []
const FACE_CONTENT_LISTED = Array.isArray(FACE_CONTENT_OPTIONS) ? FACE_CONTENT_OPTIONS.filter(Boolean) : []
const FACE_STYLE_LISTED = Array.isArray(FACE_STYLE_OPTIONS) ? FACE_STYLE_OPTIONS.filter(Boolean) : []
/* 大類的 3 值**引真源 `SEAL_CLASS_OPTIONS`**（不硬编码副本）。 */
const SEAL_CLASS_LISTED = Array.isArray(SEAL_CLASS_OPTIONS) ? SEAL_CLASS_OPTIONS.filter(Boolean) : []

/* 真源常量缺位 ⇒ **可读降级提示**（不静默；也不拿库内派生值冒充完整值集）。 */
const FILTER_DEGRADED = computed(() => {
  const missing = []
  if (!FACE_CONTENT_LISTED.length) missing.push('印面內容（FACE_CONTENT_OPTIONS）')
  if (!FACE_STYLE_LISTED.length) missing.push('印面風格（FACE_STYLE_OPTIONS）')
  if (!SEAL_CLASS_LISTED.length) missing.push('大類（SEAL_CLASS_OPTIONS）')
  return missing.length
    ? `篩選選項模塊未就緒：${missing.join('、')} 的真源常量不可用，相應維度的完整值集暫不可用，請稍後重試。`
    : ''
})

/* 四维度值集**只列真源**（旧值不外溢；库内真源外旧值走数据侧 `migrateSealValueDomains` 收敛）。 */
const dynasties = computed(() => DYNASTY_LISTED)
const contents = computed(() => FACE_CONTENT_LISTED)
const styles = computed(() => FACE_STYLE_LISTED)
const sealClasses = computed(() => SEAL_CLASS_LISTED)

const pendingSeal = ref(null)
const feedback = ref('')

/* 一次性提示的消费点（**放在 `feedback` 声明之后**：首拍同步执行时不得踩 TDZ）。 */
watchEffect(() => {
  const notice = typeof route.query.notice === 'string' ? route.query.notice : ''
  if (!notice || !Object.prototype.hasOwnProperty.call(SQUARE_NOTICES, notice)) return
  feedback.value = SQUARE_NOTICES[notice]
  const query = Object.assign({}, route.query)
  delete query.notice
  const nav = router.replace({ name: 'square', query })
  if (nav && typeof nav.catch === 'function') nav.catch(() => {})
})

const uploadOpen = ref(false)
const uploadFeedback = ref('')
const uploadedSeal = ref(null)

function onSealUploaded(result) {
  uploadOpen.value = false
  uploadFeedback.value = result.message
  uploadedSeal.value = result.ok ? result : null
  dataVersion.value += 1
}

const downloadCost = points.DOWNLOAD_COST
/* 下載面的機械讀數（**不上屏技術標識**：以 `data-*` 屬性承載，供取證 / 自證讀取）。 */
const downloadReport = ref(null)
const downloadBusy = ref(false)
const quote = computed(() => {
  if (!pendingSeal.value) return null
  return points.quoteDownload(pendingSeal.value.stamp_id, points.downloadSessionKey())
})
const quoteDetail = computed(() => {
  if (!quote.value) return ''
  if (quote.value.charged) {
    return `本次會話已爲該印章計費，不再扣除金，當前金餘額 ${quote.value.balance} 金。`
  }
  if (!quote.value.ok) {
    return `金餘額不足：下載需要 ${downloadCost} 金，當前 ${quote.value.balance} 金。`
  }
  return `當前金餘額 ${quote.value.balance} 金，確認後剩餘 ${quote.value.balance - downloadCost} 金。`
})

function applyQuery(patch) {
  const nextDynasty = 'dynasty' in patch ? patch.dynasty : dynasty.value
  const nextContent = 'content' in patch ? patch.content : content.value
  const nextStyle = 'style' in patch ? patch.style : style.value
  const nextSealClass = 'sealClass' in patch ? patch.sealClass : sealClass.value
  const query = {}
  if (keyword.value) query.q = keyword.value
  if (nextDynasty) query.dynasty = nextDynasty
  if (nextContent) query.content = nextContent
  if (nextStyle) query.style = nextStyle
  if (nextSealClass) query.sealClass = nextSealClass
  /* **影像模式不因改篩選而掉線**（裁定件 ②：狀態由 URL 承載）：`view=img` 原樣帶過去 —
     改篩選 / 清篩選**不**等於關閉開關（關閉只由開關自己做）。 */
  if (imageView.value) query.view = 'img'
  router.replace({ name: 'square', query })
}

function resetFilter() {
  applyQuery({ dynasty: '', content: '', style: '', sealClass: '' })
}

function askDownload(seal) {
  feedback.value = ''
  if (!logged.value) {
    feedback.value = '登錄後可下載高清原圖；同一枚印章每次會話只扣費一次。'
    router.push({ name: 'login', query: { redirect: `/seal/${seal.stamp_id}` } })
    return
  }
  pendingSeal.value = seal
}

/* ============================================================================
   下載面（「下載高清原圖」｜规范 §3.26 / §3.24.3 ②）
   ----------------------------------------------------------------------------
   产物 ＝ **存儲件的原字節直出**（`image/tiff`；不加水印；不經切分內核；零轉碼 ⇒ byte-verbatim）；
   經 `imageFaces.downloadOriginalFor` 取得（主印面影像 ⇒ 存儲件字節 ⇒ 原字節面端點）。
   **權限與扣費流程不變**：仍走 `points.chargeSealDownload` 的會話計費（同一枚印章同一次會話
   只扣一次）——扣費通過後才取件；取件失敗時**不再扣費**且留在對話框內可直接重試。
   ============================================================================ */
async function confirmDownload() {
  const sealRow = pendingSeal.value
  if (!sealRow || downloadBusy.value) return
  const result = points.chargeSealDownload(sealRow.stamp_id, points.downloadSessionKey(), sealRow.seal_name)
  if (!result.ok) {
    feedback.value = result.message
    pendingSeal.value = null
    return
  }
  downloadBusy.value = true
  const out = await imageFaces.downloadOriginalFor(sealRow.stamp_id)
  downloadBusy.value = false
  downloadReport.value = out.report
  feedback.value = out.message
  if (out.ok) {
    /* 字節原樣落盤（`saveLocalBinary` 不做任何轉碼 / 加水印）。 */
    saveLocalBinary(out.filename, out.bytes, out.mime)
    pendingSeal.value = null
  }
  /* 失敗 ⇒ 對話框保持打開：本次會話已計費，重試不再扣費（不得重複扣費 / 不得產生重複行）。 */
}

/* ============================================================================
   保存入口①（廣場卡片内，v1.21 新增｜规范 §3.21.4 / §3.21.11 / §3.21.12）
   ----------------------------------------------------------------------------
   未登錄点击 ⇒ **给逐字引导**（§3.21.12 第 14 行）**并跳 `/login` 带 `redirect`**
   —— 不静默失败；登錄点击 ⇒ 打开轻量选择器（**必经选择器，不静默存入**）。
   卡片内的按钮**恒渲染**（未登錄不隐藏、不 `disabled` 冒充），故判据面与登录态无关。
   ============================================================================ */
const SAVE_GUIDE = '登錄後即可把印章存入資料夾。'
const saveTarget = ref(null)

function askSaveSeal(seal) {
  feedback.value = ''
  if (!logged.value) {
    feedback.value = SAVE_GUIDE
    router.push({ name: 'login', query: { redirect: `/seal/${seal.stamp_id}` } })
    return
  }
  saveTarget.value = seal
}

/** 保存反馈由选择器内给出（成功 / 幂等 / 失败三类逐字）⇒ 此处只保留选择器打开态。 */
function onSealSaved() {}

/* ============================================================================ *
   **清除本機資料（管理員面）＋ 孤兒印章行提示（Kevin 2026-11-06）**
   ----------------------------------------------------------------------------
   · 入口只按服务层 `seals.canClearLocalData()` 渲染（非管理员 / 游客 ⇒ **不渲染**，
     不得 CSS 隐藏 / `disabled` 冒充）；钩子**只用** `data-action="local-db-clear"`
     （**不新增 `data-admin-action` 取值**，管理员钩子取值集合仍为规范冻结值）。
   · 二次确认文案**必须列明**：清空本機全部印章 / 印面 / 影像行与影像二进制、**不可恢复**、
     **雲端資料不受影響**（另点名保留登录会话 / 账号 / 主题）。
   · 成功 ⇒ **强制从云端重载**（`seals.retryDataSource()`）＋ 回广场带一次性提示
     `?notice=local-db-cleared`；失败 ⇒ **本页如实上屏**（不假报成功）。
   · 孤儿行提示：本机有、云端快照没有的印章行（计数真源＝数据层 `localOrphanSealReadout()`）
     ⇒ 顶部一行「本機有 N 枚印章不在雲端（已不再顯示）」＋同一入口按钮；**不渲染孤儿行**。
   ============================================================================ */
const canClearLocal = computed(() => seals.canClearLocalData())
/** 依赖面必须含**数据源状态**：云端水合晚到 / 重新加载后要重算（与 `list` 同源）。 */
const orphanReadout = computed(() => {
  void dataVersion.value
  void dataSource.value.state
  return seals.localOrphanSealReadout()
})
const orphanCount = computed(() => orphanReadout.value.count)
const clearOpen = ref(false)
const clearBusy = ref(false)

/** 二次确认主文案（**必须列明**：清空范围、不可恢复、云端不受影响）。 */
const CLEAR_MESSAGE =
  '將清空本機全部印章、印面與影像行、影像二進制，以及其餘本機資料行；清除後不可恢復，雲端資料不受影響（登錄會話、帳號與主題會保留）。'

function askClearLocal() {
  clearOpen.value = true
}

/** 确认清除：过服务层执行点；成功 ⇒ 强制从云端重载并回广场带一次性提示，失败 ⇒ 本页上屏。 */
async function confirmClearLocal() {
  if (clearBusy.value) return
  clearBusy.value = true
  let result = null
  try {
    result = await seals.clearLocalDatabase()
  } catch {
    result = { ok: false, messages: ['清除本機資料時發生未預期錯誤。'] }
  }
  clearBusy.value = false
  clearOpen.value = false
  if (!result || result.ok !== true) {
    /* **失败如实上屏**：取数据层 / 存储层原话，不假报成功。 */
    const detail = result && Array.isArray(result.messages) && result.messages.length ? `（${result.messages.join('；')}）` : ''
    feedback.value = `清除本機資料失敗，本次未完成清除。${detail}`
    return
  }
  dataVersion.value += 1
  /* **强制从云端重载**（清完必须重读云端，不拿本机残留充数）。 */
  void seals.retryDataSource()
  const nav = router.push({ name: 'square', query: { notice: 'local-db-cleared' } })
  if (nav && typeof nav.catch === 'function') nav.catch(() => {})
}
</script>

<template>
  <section>
    <div class="page-head square__head">
      <h1>璽印匯類</h1>
      <div class="square__head-actions">
        <button
          v-if="canUploadSeal"
          class="btn btn--primary btn--admin"
          type="button"
          data-admin-action="upload-seal"
          @click="uploadOpen = true"
        >
          <AdminBadge />
          上傳印章
        </button>
        <!-- 「清除本機資料」（管理员专属）：非管理员 / 游客 ⇒ **不渲染**（DOM 零命中；
             不得 CSS 隐藏 / `disabled` 冒充）。钩子只用 `data-action="local-db-clear"`
             （**不新增 `data-admin-action` 取值**，管理员钩子取值集合仍为规范冻结值）。 -->
        <button
          v-if="canClearLocal"
          class="btn btn--ghost btn--admin"
          type="button"
          data-action="local-db-clear"
          @click="askClearLocal"
        >
          <AdminBadge />
          清除本機資料
        </button>
      </div>
    </div>

    <!-- **孤兒印章行提示**（本機有、雲端快照沒有 ⇒ 已不再渲染，只提示＋給同一入口）。
         計數真源＝數據層覆蓋層；雲端未落定時計數為 0 ⇒ 本塊不渲染。 -->
    <div
      v-if="orphanCount > 0"
      class="notice square__notice"
      data-local-orphan="square"
    >
      <span>本機有 {{ orphanCount }} 枚印章不在雲端（已不再顯示）。</span>
      <button
        v-if="canClearLocal"
        class="btn btn--ghost btn--admin"
        type="button"
        data-action="local-db-clear"
        @click="askClearLocal"
      >
        <AdminBadge />
        清除本機資料
      </button>
    </div>

    <div v-if="uploadFeedback" class="notice square__notice" data-admin-feedback="square-upload">
      <span>
        {{ uploadFeedback }}
        <template v-if="uploadedSeal">
          <router-link
            class="square__notice-link"
            :to="{ name: 'seal-detail', params: { id: uploadedSeal.id } }"
          >
            查看「{{ corrections.resolveSealDisplayName(uploadedSeal.seal) }}」
          </router-link>
        </template>
      </span>
    </div>

    <div v-if="feedback" class="notice square__notice" :data-download-report="downloadReport ? JSON.stringify(downloadReport) : null">
      <span>{{ feedback }}</span>
    </div>

    <FilterBar
      :dynasties="dynasties"
      :contents="contents"
      :styles="styles"
      :seal-classes="sealClasses"
      :dynasty="dynasty"
      :content="content"
      :style="style"
      :seal-class="sealClass"
      :total="totalCount"
      :keyword="keyword"
      :degraded="FILTER_DEGRADED"
      @update:dynasty="(value) => applyQuery({ dynasty: value })"
      @update:content="(value) => applyQuery({ content: value })"
      @update:style="(value) => applyQuery({ style: value })"
      @update:seal-class="(value) => applyQuery({ sealClass: value })"
      @reset="resetFilter"
    />

    <!-- **印人命中條（本單）**：位置 ＝ 篩選區下方、結果區上方（與兩者同 24px 節奏）。
         判據 `showPersonHits`（關鍵詞空 / 無命中 / 索引未就緒 ⇒ **零 DOM**，不是 CSS 隱藏）。
         標題 `印人` ＋ 命中數 `共 N 位`；超出 3 位 ⇒ 「共 N 位，查看全部」鏈 `/persons`
         （`PersonIndexView` 只讀 `route.query.propose`、**不支持 `q` 參數** ⇒ 不帶 `q`）。 -->
    <div v-if="showPersonHits" class="square__person-hits" data-square-person-hits>
      <p class="square__person-hits-head">
        <span class="square__person-hits-title">印人</span>
        <router-link
          v-if="personHitMore"
          class="square__person-hits-more"
          data-square-person-hit-more
          to="/persons"
        >共 {{ personHitCount }} 位，查看全部</router-link>
        <span v-else class="square__person-hits-count">共 {{ personHitCount }} 位</span>
      </p>
      <ul class="square__person-hits-list">
        <li
          v-for="item in personHitItems"
          :key="item.code"
          class="square__person-hits-item"
          :data-square-person-hit="item.code"
        >
          <router-link
            class="square__person-hits-link"
            data-square-person-hit-link
            :to="`/persons/${item.code}`"
          >{{ item.label }}</router-link>
        </li>
      </ul>
    </div>

    <!-- 識別編碼入口（§5｜R-4）：**已上收頁頭單框雙態搜索**（`HeaderSearch`），本頁不再另設入口。
         本頁只按 `route.query.code` 精確查、查無即空態，不回落關鍵詞 `q`、不模糊匹配。 -->

    <!-- **關鍵詞已下推服務端全庫檢索**（請求第 7 鍵 `q`）：「共 N 枚」一律取服務端 `total`，
         不再上屏「只覆已載入頁」的降級計數與其配套提示（規範 §3.81.7 / `AC-723`）。
         **卡片模式的獨立搜索摘要行已整行刪除**（AC-1068）：關鍵詞改由篩選區底行
         （`FilterBar` 的 `.filter-bar__foot`）承接，有搜索時該底行逐字
         `檢索「X」· 共 N 枚`；本頁「共 N 枚」只剩底行 ＋ 分頁尾巴兩處。
         **影像模式（裁定件 ④）**：`total` ＝ **命中印章數（枚）**、已載入數 ＝ **影像張數** ——
         兩者分開寫，**禁止**把 `total` 當影像張數上屏；該態命中行（`data-square-keyword`）屬
         影像語義（命中枚數 / 已載入張數，不含「共 N 枚」），保留不動。 -->
    <p
      v-if="keyword && imageView && !imageError && imageTotal > 0"
      class="square__keyword"
      data-square-keyword
    >
      當前檢索「{{ keyword }}」：命中 {{ imageTotal }} 枚印章 · 已載入 {{ imageRows.length }} 張影像
    </p>

    <!-- **【單獨列出影像】開關（裁定件 ②）**：僅在帶非空關鍵詞 `q` 時渲染；狀態由 `?view=img`
         承載（可分享、可後退）。button ＋ `aria-pressed` 表達開 / 關狀態，鉤子
         `data-square-view-toggle`。開啟 ⇒ `router.replace` 保留既有 query 只加 `view=img`；
         關閉 ⇒ 刪掉 `view`；切換時列表重置到第一页（不清空關鍵詞與四維篩選）。 -->
    <div v-if="showImageToggle" class="square__view-toggle">
      <button
        class="btn btn--ghost square__view-toggle-btn"
        :class="{ 'square__view-toggle-btn--on': imageView }"
        type="button"
        data-square-view-toggle
        :aria-pressed="imageView ? 'true' : 'false'"
        @click="toggleImageView"
      >
        單獨列出影像
      </button>
    </div>

    <!-- **O-1**：雲讀失敗已回落本機示範資料 ⇒ 顯式提示 ＋ 重試入口（不靜默；字形同全站）。
         **影像模式不渲染本塊**（⑤：影像模式沒有本機降級，別把「本機示範資料」說到影像頭上）。 -->
    <div
      v-if="demoFallback && !imageView"
      class="notice square__notice"
      data-source-fallback="square"
      :data-fallback-detail="fallbackDetail || null"
    >
      <span>雲端藏品資料暫時未能讀取，目前列出的是本機示範資料；可按「重新讀取」再試一次。</span>
      <button class="btn btn--ghost" type="button" @click="retryDataSource">重新讀取</button>
    </div>

    <!-- 影像模式讀取失敗（裁定件 ⑤）：**固定降級原文** ＋「重新讀取」入口 ——
         不靜默、不回落本機示範資料、不上屏「0 張」冒充成功。 -->
    <div v-if="imageView && imageError" class="notice square__notice" data-image-error>
      <span>{{ imageError }}</span>
      <button class="btn btn--ghost" type="button" data-image-retry @click="retryImageMode">重新讀取</button>
    </div>

    <!-- 讀取失敗（本機也沒有資料可兜底）⇒ **如實上屏原話 ＋ 重試**（不冒充「沒有符合條件的印章」）。
         影像模式不渲染本塊（上面的 `data-image-error` 已承接，兩種模式互斥）。 -->
    <div v-if="pageError && !imageView" class="notice square__notice" data-square-error>
      <span>{{ pageError }}</span>
      <button class="btn btn--ghost" type="button" @click="retryDataSource">重新讀取</button>
    </div>

    <!-- 縮略圖走**縮略面**（規範 §3.27.6：256 長邊**單件**、不經切分內核；卡片內不再按塊渲染）；
         存量 / 非 TIFF 存儲件仍由瀏覽器原生解碼顯示（存量面不得回歸）。
         **本單**：雲端分頁行的封面改取 `thumb_key` / `display_key` 對應對象（見 `SealCard`）。 -->
    <!-- 識別編碼查無 ⇒ **明確空態「查無此印」**（不回落關鍵詞、不模糊匹配；描述取自服務層讀數）。 -->
    <PlaceholderPanel
      v-if="codeMiss"
      glyph="查"
      title="查無此印"
      :desc="codeMissDesc"
    />

    <!-- **影像模式（裁定件 ③）**：與卡片網格**互斥** —— 同一時刻只渲染一種（本分支接在
         `codeMiss` 之後、卡片網格之前）。圖未到 ⇒ 載入態；有錯誤 ⇒ 上面的固定降級提示已承接，
         這裡**不渲染**「沒有符合條件的影像」這類終態（那是在斷言一件還沒讀到的事）。 -->
    <template v-else-if="imageView">
      <SealImageMasonry v-if="imageRows.length" :rows="imageRows" />
      <PlaceholderPanel
        v-else-if="imageLoading"
        glyph="候"
        title="正在讀取影像資料"
        desc="影像瀑布流載入中，就緒後會自動顯示；載入過慢時可按「重新讀取」再試一次。"
      />
      <PlaceholderPanel
        v-else-if="!imageError"
        glyph="覓"
        title="沒有符合條件的影像"
        desc="可調整朝代、印面內容、印面風格或大類，或清空檢索詞後再試。"
      />
    </template>

    <div v-else-if="cards.length" class="square__grid">
      <SealCard
        v-for="card in cards"
        :key="card.stamp_id"
        :seal="card"
        @download="askDownload"
        @save="askSaveSeal"
      />
    </div>

    <!-- **資料尚未到位 ⇒ 載入態**（不得顯示「沒有符合條件的印章」這類終態）。 -->
    <PlaceholderPanel
      v-else-if="hydrating"
      glyph="候"
      title="正在讀取藏品資料"
      desc="雲端藏品資料載入中，就緒後會自動顯示；載入過慢時會自動重試一次。"
    />

    <!-- 空態（本單）：同時有印人命中 ⇒ 文案加一句引導（繁；`N` ＝ 命中印人數），
         無印人命中 ⇒ **原文案逐字不變**。 -->
    <PlaceholderPanel
      v-else
      glyph="覓"
      :title="personHitCount > 0 ? '沒有符合條件的印章；' : '沒有符合條件的印章'"
      :desc="
        personHitCount > 0
          ? `但有 ${personHitCount} 位印人姓名相符，可先看印人，或調整篩選後再試。`
          : '可調整朝代、印面內容、印面風格或大類，或清空檢索詞後再試。'
      "
    />

    <!-- **分頁尾巴**：哨兵元素 ＝ 滾到底自動續拉的觀測點；「載入更多」按鈕走同一執行點
         （不支援 `IntersectionObserver` 時仍可用）。游標空 ⇒ 如實報「已全部載入」。
         **卡片模式**（`!imageView`）：量詞「枚」＝ 印章；與影像尾巴互斥。 -->
    <div
      v-if="!codeMiss && !imageView && cards.length"
      ref="sentinel"
      class="square__more"
      data-square-pager
      :data-square-has-more="hasMore ? '1' : '0'"
    >
      <span data-square-loaded>
        已載入 {{ cards.length }} / 共 {{ totalCount }} 枚
      </span>
      <button
        v-if="hasMore"
        class="btn btn--ghost"
        type="button"
        data-square-more
        :disabled="moreBusy"
        @click="loadMore"
      >
        {{ moreBusy ? '載入中…' : '載入更多' }}
      </button>
      <span v-else>已全部載入</span>
    </div>

    <!-- **影像模式分頁尾巴（裁定件 ④）**：量詞「張」＝ 影像；`total`（命中印章數，枚）
         **不**在這裡冒充影像張數 —— 命中數寫在上面的檢索行裡，這裡只報已載入張數。
         同一個哨兵（`ref="sentinel"`）：兩種模式任一時刻只渲染一個。 -->
    <div
      v-if="!codeMiss && imageView && imageRows.length"
      ref="sentinel"
      class="square__more"
      data-image-pager
      :data-image-has-more="imageHasMore ? '1' : '0'"
    >
      <span data-image-loaded>已載入 {{ imageRows.length }} 張</span>
      <button
        v-if="imageHasMore"
        class="btn btn--ghost"
        type="button"
        data-image-more
        :disabled="imageMoreBusy"
        @click="loadImageMore"
      >
        {{ imageMoreBusy ? '載入中…' : '載入更多' }}
      </button>
      <span v-else>已全部載入</span>
    </div>

    <ConfirmDialog
      v-if="pendingSeal"
      title="下載高清原圖"
      :message="`本次下載將扣除 ${downloadCost} 金；同一枚印章在本次會話內只扣費一次。`"
      :detail="quoteDetail"
      hint="本機存有原檔時直出原檔；雲端暫無原檔時交付展示檔並註明。"
      confirm-text="確認下載"
      @confirm="confirmDownload"
      @cancel="pendingSeal = null"
    />

    <!-- 「清除本機資料」二次确认（**必须列明**：清空范围、不可恢复、雲端資料不受影響）。
         默认不通过；确认走 `confirmClearLocal`（失败本页如实上屏、成功回广场带一次性提示）。 -->
    <ConfirmDialog
      v-if="clearOpen"
      title="清除本機資料"
      :message="CLEAR_MESSAGE"
      hint="此操作只影響本機瀏覽器裡的資料；清除後需重新從雲端載入。"
      confirm-text="確認清除"
      @confirm="confirmClearLocal"
      @cancel="clearOpen = false"
    />

    <UploadSealDialog
      v-if="uploadOpen"
      @close="uploadOpen = false"
      @uploaded="onSealUploaded"
    />

    <!-- 保存入口①的轻量选择器（**必经选择器**：点卡片按钮不直接存入任何夹）。 -->
    <SealFolderPicker
      v-if="saveTarget"
      :seal-id="saveTarget.stamp_id"
      :seal-name="saveTarget.seal_name"
      @close="saveTarget = null"
      @saved="onSealSaved"
    />
  </section>
</template>

<style scoped>
.square__head {
  display: flex;
  /* 窄屏：右端動作組（上傳印章 ＋ 清除本機資料）整組換行回落；1440 檔恆在 h1 同行。 */
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3) var(--s-4);
}

/* h1 行右端：兩顆管理鈕同組（不被 space-between 拆散），間距只用既有令牌。 */
.square__head-actions {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-left: auto;
}

/* 頁頭統計行樣式已**整體遷入**全局單點 `.page-stats`（`src/styles/base.css`，spec §3.110.2）；
   本檔 `<style>` 區**零頁內統計行規則**（不留第二份）。 */

.square__notice-link {
  color: var(--slot-gold-text);
  text-decoration: underline;
}
.square__notice {
  margin-bottom: var(--s-4);
}

.square__keyword {
  margin: var(--s-4) 0;
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

/* 【單獨列出影像】開關：與檢索行同一行節奏；開啟態用金色描邊表達（狀態另由 `aria-pressed` 承載）。 */
.square__view-toggle {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin: 0 0 var(--s-3);
}

.square__view-toggle-btn--on {
  color: var(--slot-gold-text);
  border-color: var(--slot-gold-line);
  background: var(--slot-gold-bg);
}

.square__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: var(--s-4);
  margin-top: var(--s-4);
}

/* **印人命中條（本單）**：位置 ＝ 篩選區下方、結果區上方；上下留白沿用 24px 節奏
   （`--s-5`）。配色只取既有令牌（`--c-surface-sunken` / `--c-line` / `--t-sm` / `--r-sm`）。 */
.square__person-hits {
  margin: var(--s-5) 0;
  padding: var(--s-3) var(--s-4);
  background: var(--c-surface-sunken);
  border: 1px solid var(--c-line);
  border-radius: var(--r-sm);
  font-size: var(--t-sm);
}

.square__person-hits-head {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin: 0;
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

.square__person-hits-title {
  font-weight: 600;
  color: var(--c-text);
}

.square__person-hits-more {
  color: var(--slot-gold-text);
  text-decoration: underline;
}

.square__person-hits-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2) var(--s-4);
  margin: var(--s-2) 0 0;
  padding: 0;
  list-style: none;
}

.square__person-hits-link {
  color: var(--slot-gold-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}

/* 分頁尾巴（已載入 / 共 N 枚 ＋ 「載入更多」）：與網格同列寬、居中；滾到底自動續拉的哨兵。 */
.square__more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--s-3);
  margin: var(--s-5) 0 var(--s-3);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}
</style>
