<script setup>
/**
 * 印人詳情（`/persons/:code`）—— 接名錄頁 vA 的行點擊。
 * ============================================================================
 * 版面：返回鏈（回 `/persons`）→ 頁首（姓名 ＋ 生卒 · 籍貫 ＋ 分期徽標行 ＋
 *      姓名拆分「姓 / 名」· CBDB 編號 · 印人編號）→ 屬性區塊（字 / 別字 / 號 / 齋號 /
 *      別署齋號 / 別號）→ 小傳。
 *
 * 硬口徑（逐條，與名錄頁同一套）：
 *   · **數據面 ＝ CARD 主庫**（本單切換）：`services/personCards.js::loadPersonDetail(code)` ——
 *     由雲函數公開只讀 op `getPersonCard` 取**全字段**（`PR…` 與 CARD 九位號兩種編號皆認）；
 *     CARD 不可用時該服務回退本地行轉同形（`source:'local'`），**本頁不自行拼第二套數據面**。
 *   · **只上屏正字段**：繁體正字段（`courtesy_name` / `courtesy_alt_names` / `art_name` /
 *     `zhaihao` / `zhaihao_alts` / `biehao_text` / `biography`）。
 *     簡體副字段 `native_place_chs` / `biography_chs` **一律不上屏**；
 *     舊三數組（`courtesy_names` / `art_names` / `alias_names`）**不上屏**（僅供檢索兼容）。
 *   · **缺值整塊不渲染**（不是渲染空佔位）：分期徽標行、「姓」/「名」、CBDB 編號、印人編號
 *     缺值一律整項省略（不顯空 `dd`、不顯「—」）。
 *   · **頁首不再展示朝代**（本單：「朝代」`dt` ＋ 對應的 `dd` 鈎子整項退場，頁首零命中）；
 *     **S4-D：人物 `dynasty` 字段整體退場** —— 視圖模型的 `dynasty` / `unknownDynasty`、
 *     預填 `next.dynasty` 與編輯表單「朝代」輸入框（`data-person-edit-field="dynasty"`）
 *     一併註銷，本頁**零 `dynasty` 讀取、零朝代輸入**。
 *   · `biehao_text` 按行展示（全角 `／` 原樣保留），含 `#待核` 核校標記的行**整行剔除** ——
 *     口徑與名錄頁同源：`services/personSearch.js::biehaoLinesOf`。
 *   · 查不到 `code` ⇒ 可讀空態（「查無此印人」＋ 返回名錄鏈），**不白屏、不重定向**；
 *     首屏水合未落定時顯示載入態（不把「還沒讀到」說成「查無此印人」）。
 *   · 上屏文案一律繁體（`s2t(x) === x`）。
 */
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { persons, seals } from '../services/index.js'
import { loadPersonDetail, isBasicInfoOnlyCard, personFamilyNameOf, personGivenNameOf, isPersonSnapshotDegraded, PERSON_SNAPSHOT_NOTICE } from '../services/personCards.js'
import { biehaoLinesOf } from '../services/personSearch.js'
/* 管理員入口文案（身份詞**單點**取字 `data/roleLabels.js`；本頁零硬編碼身份詞）。 */
import { ADMIN_LABEL } from '../data/roleLabels.js'
import AdminBadge from '../components/AdminBadge.vue'
/* 彈窗 ESC ＝ 取消（**全倉單點** `utils/useEscToClose.js`；本頁恰 1 扇自建彈窗 ⇒ 1 層）。 */
import { useEscToClose } from '../utils/useEscToClose.js'
/* 生年分期（**全倉單點** `utils/periodFromYear.js`：年段表 ＋ `birthPeriodLabel`；
   本頁只取文案，不自拼年段）。 */
import { birthPeriodLabel } from '../utils/periodFromYear.js'
/* 成熟年代分期（**同一張表、僅換前缀** `maturePeriodLabel`；與生年各自一行 import，
   兩個前缀函式各取其名、互不混用）。 */
import { maturePeriodLabel } from '../utils/periodFromYear.js'

const route = useRoute()
/* 路由替換（`tmp-` 暂存编号解析成功时 `replace` 而非 `push` —— 不留一条坏历史）。 */
const router = useRouter()

function textOf(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 行編碼（與名錄頁 `codeOf` 同一口徑）：`code` 優先，退 `id`，再退 `_id`，再退 CARD `person_id`。 */
function codeOf(row) {
  if (!row || typeof row !== 'object') return ''
  return textOf(row.code) || textOf(row.id) || textOf(row._id) || textOf(row.person_id)
}

function firstOf(list) {
  if (!Array.isArray(list) || !list.length) return ''
  return textOf(list[0])
}

/** 多值欄位（去空、保序、去重複值）。 */
function valuesOf(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const text = textOf(item)
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

/** 數據源狀態（載入 / 失敗分流；與名錄頁同一讀數）。 */
const source = computed(() => seals.dataSourceState())

const wantedCode = computed(() => textOf(route.params && route.params.code))

/* ------------------------------ 數據面（CARD 主庫） ------------------------------
   `loadPersonDetail` 認兩種編號（`PR…` / CARD 九位號），帶 60 s 緩存、失敗回退本地行；
   本頁只做「取到 ⇒ 上屏、取不到 ⇒ 可讀空態」的形態分流，不自行拼第二套字段面。
   **本單追加**：編輯成功後要把**本次提交的 patch**疊回本行（`editOverlay`），故重讀時**繞過緩存**。 */
const detail = ref(null)
const detailLoading = ref(false)
let detailToken = 0

/**
 * **本次編輯的行疊加層**（`{code, fields}`）：只放**本次提交、且服務端已接受的 patch 白名單字段**。
 * 用途 —— 讀面主庫若不是本地鏡像（CARD 優先），編輯後的值也要**立刻可見**；
 * 這不是第二套判定：值一律取自**已校驗的提交面**，`isBasicInfoOnlyCard` 判定仍單點、一字未改。
 *
 * ★ **為什麼不用回包 `result.row` 疊**（S4 起的硬事實）：回包 `row` ＝
 * `projectPersonEditRow(本地 xiai_persons 舊行)` ＋ `updated_at` —— 自 S4 起本地行**不落屬性**
 * ⇒ 它帶的是**保存前的舊屬性**、且 `*_cht` 常為 `null`；拿它當屬性真源會把剛存的新值**蓋回舊值**
 * 或把 `*_cht` **置空**。可疊的只有兩種來源：**提交的 patch**（本視圖選它，理由見 `saveEdit`）
 * 或**重取一次詳情**（`fetchDetail` 強制繞緩存，本就一直在做）。
 * 換編號（`wantedCode` 變化）即清空。
 */
const editOverlay = ref(null)

/* --------------------------- `tmp-` 暂存编号解析态（本单） ---------------------------
   `resolving` ＝ 解析中的短状态（「正在對照雲端編號…」）；`tempUnresolved` ＝ 解析不到时
   页内的诚实提示（不回跳、不报错、零编辑入口）。正式编号两者恒为 `false`。 */
const resolving = ref(false)
const tempUnresolved = ref(false)

async function fetchDetail() {
  const code = wantedCode.value
  const token = (detailToken += 1)
  if (!code) {
    detail.value = { ok: false, reason: 'MISSING_REQUIRED', message: '' }
    detailLoading.value = false
    return
  }
  const overlay = editOverlay.value && editOverlay.value.code === code ? editOverlay.value.fields : null
  detailLoading.value = true
  const got = await loadPersonDetail(code, overlay ? { force: true } : {})
  if (token !== detailToken) return
  if (overlay && got && got.ok === true && got.person) {
    got.person = Object.assign({}, got.person, overlay)
  }
  detail.value = got
  detailLoading.value = false
}

watch(
  wantedCode,
  async () => {
    editOverlay.value = null
    tempUnresolved.value = false
    const code = wantedCode.value
    /* **`tmp-` 暂存编号先解析正式编号**（服务层单点 `persons.resolveTempPersonCode`，
       走既有读取面、零新网络请求）：命中 ⇒ `router.replace` 到正式 `code`（路由变化会
       重新进本 watch，届时才读详情）；解析不到 ⇒ **不回跳、不报错**，页内诚实提示。
       正式 `PR…` 编号 ⇒ 本分支不进，`fetchDetail` 与改前逐字一致。 */
    if (persons.isTempPersonCode(code)) {
      resolving.value = true
      try {
        const result = await persons.resolveTempPersonCode(code, { router })
        if (result.redirected) return
        tempUnresolved.value = true
      } catch {
        tempUnresolved.value = true
      } finally {
        resolving.value = false
      }
      return
    }
    resolving.value = false
    fetchDetail()
  },
  { immediate: true }
)

/** 命中行（未命中 ⇒ `null`）。 */
const row = computed(() => (detail.value && detail.value.ok === true ? detail.value.person : null))

/** 生卒（兩端皆有 ⇒ `1829–1884`；只有一端 ⇒ 該端；皆無 ⇒ 空串）。 */
function lifeOf(item) {
  const birth = textOf(item && item.birth_year)
  const death = textOf(item && item.death_year)
  if (birth && death) return `${birth}–${death}`
  return birth || death
}

/** 詳情面視圖模型（缺值一律空串 / 空數組 ⇒ 模板按空值整塊省略）。 */
const person = computed(() => {
  const item = row.value
  if (!item) return null
  return {
    code: textOf(wantedCode.value) || codeOf(item),
    name: textOf(item.name) || persons.personName(item) || '',
    /* 通称 / 享名（2026-12-03）：详情行两路（`normalizePersonDetail` / `localPersonDetailOf`）
       都已带 `renowned_name`，缺值 ⇒ 空串 ⇒ 模板走原样单名版式；**取值只此一处**，
       模板只读 `person.renownedName`（不另造第二条取名链）。 */
    renownedName: textOf(item.renowned_name),
    life: lifeOf(item),
    nativePlace: textOf(item.native_place),
    /* 姓 / 名（**取值链单点** `services/personCards.js::personFamilyNameOf` /
       `personGivenNameOf`：繁体面 `*_cht` 优先、缺 ⇒ 空串 ⇒ 模板整項不渲染）。
       **不从 `name` 硬拆**（复姓 / 单名会拆错）。 */
    family: personFamilyNameOf(item),
    given: personGivenNameOf(item),
    cbdbId: textOf(item.cbdb_id),
    courtesy: textOf(item.courtesy_name) || firstOf(item.courtesy_names),
    courtesyAlts: valuesOf(item.courtesy_alt_names),
    art: textOf(item.art_name) || firstOf(item.art_names),
    zhaihao: textOf(item.zhaihao),
    zhaihaoAlts: valuesOf(item.zhaihao_alts),
    biehaoLines: biehaoLinesOf(item),
    biographyLines: textOf(item.biography)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    hasProfile:
      textOf(item.courtesy_name) !== '' ||
      valuesOf(item.courtesy_alt_names).length > 0 ||
      textOf(item.art_name) !== '' ||
      textOf(item.zhaihao) !== '' ||
      valuesOf(item.zhaihao_alts).length > 0 ||
      biehaoLinesOf(item).length > 0
  }
})

const loading = computed(
  () => !person.value && (detailLoading.value || (!detail.value && source.value.pending))
)
/* 生年分期徽標（**由 `birth_year` 派生**，判定單點 `utils/periodFromYear.js::birthPeriodLabel`）：
   缺值 / 表外 ⇒ 空串 ⇒ 模板 `v-if` 整塊不渲染。 */
const birthPeriod = computed(() => birthPeriodLabel(row.value && row.value.birth_year))
/* 成熟年代徽标（**由 `mature_year` 派生**，判定单点 `utils/periodFromYear.js::maturePeriodLabel`，
   与生年**同一张年段表、仅换前缀「成于」**）：
   缺值 / 表外 ⇒ 空串 ⇒ 模板 `v-if` 整塊不渲染。 */
const maturePeriod = computed(() => maturePeriodLabel(row.value && row.value.mature_year))
/* 成熟徽标 hover 提示用的**原始年份**（`mature_year` 原样上屏：数字 / 字符串皆 `String()` 直取，
   **不派生、不加前缀、不套年段表** —— 提示文案「成熟年代 <年>」在模板 `:title` 单点拼）。
   缺值 ⇒ 空串；徽标本身有 `v-if="maturePeriod"` 门 ⇒ 无成熟年代时整枚不渲染、更无提示。 */
const matureYearRaw = computed(() => {
  const value = row.value ? row.value.mature_year : null
  return value === null || value === undefined ? '' : String(value)
})
/* 「僅基礎信息」提示：判定**单点**在 `services/personCards.js::isBasicInfoOnlyCard`
   （名录页同一函数）；本页只喂**原始详情行**（10 键全空 ⇒ 只余姓名 / 朝代）。 */
const basicInfoOnly = computed(() => (row.value ? isBasicInfoOnlyCard(row.value) : false))
/* 快照降级提示（**S4-D 契約**）：详情回包 `source === 'snapshot'`（主庫不可用、讀的是快照）
   ⇒ 一行小字上屏；CARD（`'card'`）/ `'local'` / `'local-fallback'` / 缺 `source` ⇒ `false`
   ⇒ 模板零渲染、**DOM 零命中**。判据与文案皆单点在 `services/personCards.js`
   （`isPersonSnapshotDegraded` / `PERSON_SNAPSHOT_NOTICE`），本頁不另造第二份字面。 */
const snapshotDegraded = computed(() => isPersonSnapshotDegraded(detail.value && detail.value.source))
const unavailable = computed(() => {
  if (person.value || loading.value) return false
  const got = detail.value
  if (!got || got.ok !== false) return false
  /* `INVALID_VALUE` ＝ 云端「該印人不存在」；其余（传输层 / 未配置 / 未预期）⇒ 读不到，非「查无此人」。 */
  return textOf(got.reason) !== 'INVALID_VALUE' && textOf(got.reason) !== 'NOT_FOUND'
})
const missing = computed(() => !person.value && !loading.value && !unavailable.value)

const emptyTitle = computed(() => {
  if (loading.value) return '正在讀取印人資料'
  if (unavailable.value) return '印人資料暫時無法讀取'
  return '查無此印人'
})

const emptyBody = computed(() => {
  if (loading.value) return '雲端印人資料載入中，就緒後會自動顯示，無需手動刷新。'
  if (unavailable.value) return '雲端資料暫時未能讀取，請稍後重新整理本頁。'
  return '此編號未在印家名錄中，或該印人尚未收錄；可返回名錄重新查找。'
})

/* ============================================================================
   管理員 · 補充 / 編輯印人信息（本單）
   ----------------------------------------------------------------------------
   · **入口渲染門**單點 ＝ `services/persons.canEditPersonInfo(undefined, wantedCode)`
     （＝管理員 **且非 `tmp-` 暫存編號**；後者判定單點 `persons.isTempPersonCode`）；
     非管理員 / 遊客 / 本機暫存行 ⇒ **零渲染、零 DOM 命中**（不用 CSS 隱藏 / `disabled`
     冒充）—— 暫存行在雲端沒有這行，彈一個必然失敗的按鈕只會把用戶帶進
     「未找到該印人」的死路。
   · **表單四組**；當前值預填；**只送出使用者改動過的欄** ⇒ 服務端「未傳 ＝ 不改」天然成立
     （讀面沒有的欄不會被空值誤清）。
   · **姓名 ＝「姓 / 名」兩個輸入（本單）**：非空的那一側寫 **plain ＋ 繁體同值兩鍵**
     （`family_name` ＋ `family_name_cht` / `given_name` ＋ `given_name_cht`，四鍵真源在 CARD）；
     **空側一律不送**（＝不動、也不清除）；**兩框皆空 ⇒ 前端攔下、零請求**
     （就地提示「姓與名不可全空」）。`name` / `name_cht` 已退出可編輯面（**讀面照讀**）。
   · **留空 ＝ 清除該欄**（逐欄標注；**姓名兩框除外**，見上一條）；數值欄一行一項（服務端去重保序、去空項）。
   · 保存：`busy` 禁雙擊 ⇒ 成功 ⇒ **就地一行反饋**（`已儲存 N 項變更`）＋ **行刷新**（**提交 patch 疊回**
     ＋ 強制重讀）＋ **關窗** ⇒「僅基礎信息」提示隨字段填上自動消失（判定仍單點
     `isBasicInfoOnlyCard`，本頁**不另寫判定**）；失敗 ⇒ **服務端原文上屏**、窗不關。
   · 彈窗內兩鈕**不帶**管理員虛線樣式（虛線只屬入口）。
   ============================================================================ */

/** 入口渲染門（單點；非管理員 / 遊客 / `tmp-` 暫存編號 ⇒ `false` ⇒ 模板零渲染）。 */
const canEditPerson = computed(() => persons.canEditPersonInfo(undefined, wantedCode.value))

/** 可编辑字段面（＝服務端封閉鍵面的可寫字段，**15 鍵**：本單去 `name` / `name_cht`、加姓名四鍵；转发真源 `services/persons.js`）。 */
const EDIT_FIELDS = persons.PERSON_EDITABLE_FIELDS

const editOpen = ref(false)
const editBusy = ref(false)
/** 失敗文案（**服務端原文**，一字不改）。 */
const editError = ref('')
/** 成功反饋（頁面就地一行；關窗後仍可見）。 */
const editFeedback = ref('')

/** 表單值（鍵面 ＝ `EDIT_FIELDS`；一律字串，數組欄以換行分隔）。 */
const editForm = reactive(EDIT_FIELDS.reduce((acc, key) => Object.assign(acc, { [key]: '' }), {}))
/** 預填基線（**只送改動過的欄**的比對依據）。 */
const editBaseline = ref({})

/** 行 ⇒ 表單值（預填；數組欄以換行分隔，視圖同形取值 `valuesOf` / `firstOf` / `textOf`）。 */
function prefillEditForm() {
  const item = row.value
  const next = {}
  EDIT_FIELDS.forEach((key) => {
    next[key] = ''
  })
  if (item) {
    /* **姓名两框（本单）**：预填取 **繁体位优先**（`family_name_cht || family_name`、
       `given_name_cht || given_name` —— 与页首「姓 / 名」同一取值口径）；两个 `*_cht` 键
       **无独立输入框**，只作基线 / 叠回取值。`name` / `name_cht` 已退场（不再可编辑，读面照读）。 */
    next.family_name = textOf(item.family_name_cht) || textOf(item.family_name)
    next.given_name = textOf(item.given_name_cht) || textOf(item.given_name)
    next.family_name_cht = textOf(item.family_name_cht)
    next.given_name_cht = textOf(item.given_name_cht)
    next.courtesy_name = textOf(item.courtesy_name) || firstOf(item.courtesy_names)
    next.courtesy_alt_names = valuesOf(item.courtesy_alt_names).join('\n')
    next.art_name = textOf(item.art_name) || firstOf(item.art_names)
    next.zhaihao = textOf(item.zhaihao)
    next.zhaihao_alts = valuesOf(item.zhaihao_alts).join('\n')
    next.biehao_text = textOf(item.biehao_text)
    next.native_place = textOf(item.native_place)
    next.birth_year = textOf(item.birth_year)
    next.death_year = textOf(item.death_year)
    next.mature_year = textOf(item.mature_year)
    next.biography = textOf(item.biography)
  }
  EDIT_FIELDS.forEach((key) => {
    editForm[key] = next[key]
  })
  editBaseline.value = next
}

function openEdit() {
  if (!canEditPerson.value) return
  editError.value = ''
  editFeedback.value = ''
  prefillEditForm()
  editOpen.value = true
}

/** 取消：關窗並丟棄未提交輸入（**零寫請求**）。 */
function closeEdit() {
  if (editBusy.value) return
  editOpen.value = false
  editError.value = ''
}

/**
 * **白名單鍵面抽取**（提交載荷 / 行同形；`person_id` 等非可編輯鍵一律不入）。
 * 疊回本行用 —— 輸入是 `saveEdit` 組好的 **patch**（已過前端校驗、已被服務端接受），
 * **不是回包 `result.row`**（S4 起回包行屬性仍來自本地舊行，見 `editOverlay` 說明）。
 */
function pickEditableRow(serverRow) {
  const out = {}
  if (!serverRow || typeof serverRow !== 'object') return out
  EDIT_FIELDS.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(serverRow, key)) out[key] = serverRow[key]
  })
  return out
}

/**
 * **提交 patch ⇒ 疊加層字段**（保存後頁面值的唯一屬性真源；`saveEdit` 單點調用）。
 * ① 過同一把白名單尺（`pickEditableRow`）⇒ `person_id` 等非可編輯鍵不入；
 * ② **數組欄（`courtesy_alt_names` / `zhaihao_alts`）一律不入** —— 提交面是 textarea 的
 *    **多行文本字串**，而上屏取值鏈 `valuesOf` **只吃數組**（字串 ⇒ 出空，反而把值弄丟）；
 *    拆項單點在服務層（`persons.js::updatePersonInfo` 按 `PERSON_MULTI_VALUE_FIELDS` 拆），
 *    本視圖**不自拆** ⇒ 這兩欄一律取自強制重讀的權威行（CARD 已先寫後讀，值即保存值）。
 * @param {object} patch `saveEdit` 組好的提交面（只含改動過的鍵）
 * @returns {object} 可直接疊到重讀行上的白名單字段
 */
function overlayFromPatch(patch) {
  const picked = pickEditableRow(patch)
  const out = {}
  Object.keys(picked).forEach((key) => {
    if (persons.PERSON_MULTI_VALUE_FIELDS.indexOf(key) !== -1) return
    out[key] = picked[key]
  })
  return out
}

/**
 * 成熟年代**前端整数校验**（保存前调用；本单）：留空 ⇒ 通过（留空 ＝ 清除该栏）；
 * 非整数 / 非四位左右范围（`1000–9999`）⇒ 返回就地错误文案，`saveEdit` 据此**不发任何请求**。
 * 与 `utils/periodFromYear.js` 的显示口径分工：这里只挡**格式**；显示面（表内 / 表外）由
 * `maturePeriodLabel` 的 `v-if` 门唯一裁定。
 * @param {*} value 表单原值（字符串）
 * @returns {string} 错误文案（可空 ⇒ 通过）
 */
function matureYearInputError(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (text === '') return ''
  const year = /^\d+$/.test(text) ? Number(text) : NaN
  return Number.isInteger(year) && year >= 1000 && year <= 9999
    ? ''
    : '成熟年代格式不正確：須為 1000–9999 的年份整數（如 1850）；本次未儲存。'
}

async function saveEdit() {
  if (editBusy.value) return
  editError.value = ''
  /* **保存前前端整数校验（本单）**：非整数 / 非四位左右范围 ⇒ 就地错误提示、**零请求**。 */
  const matureError = matureYearInputError(editForm.mature_year)
  if (matureError) {
    editError.value = matureError
    return
  }
  /* **姓名两框（本单）**：① 两框全空 ⇒ **前端拦下、零请求**（服务端判不了「表单这两框
     是不是都空了」—— 只有前端知道；提示就地可见、`data-person-edit-error` 上屏）。
     ② 非空侧 ⇒ **plain ＋ cht 两键同值**一起送（CARD 真源是拆分四键，全名不写）；
     **空侧一律不送** ⇒ 服务端「未传 ＝ 不改」天然成立（＝另一侧不动、也不被空值误清）。
     ③ 与预填基线同值 ⇒ 不送（未改动）。长度上限**不在前端另立**，沿服务端
     `PERSON_EDIT_STRING_LIMITS`（四个姓名键各 40 字），超限由服务端值域门拒。 */
  const nameValue = (key) => String(editForm[key] === undefined || editForm[key] === null ? '' : editForm[key]).trim()
  const family = nameValue('family_name')
  const given = nameValue('given_name')
  if (family === '' && given === '') {
    editError.value = '姓與名不可全空'
    return
  }
  /* **只送改動過的欄**（未改動 ⇒ 鍵不入載荷 ⇒ 服務端「未傳 ＝ 不改」）。
     **數組欄（`courtesy_alt_names` / `zhaihao_alts`）一律送「多行文本字串」**（textarea 原文，
     逐字比對基線也按字串比）——**拆成陣列由服務層單點收口**（`persons.js::updatePersonInfo`
     按 `PERSON_MULTI_VALUE_FIELDS` 拆項）；本視圖不自拆、也不改比對口径。
     `biehao_text` / `biography` 是多行**文本**欄，不屬數組欄，照舊整串下發。 */
  const fields = { person_id: wantedCode.value }
  const base = editBaseline.value
  const baseText = (key) => String(base[key] === undefined || base[key] === null ? '' : base[key])
  if (family !== '' && family !== baseText('family_name')) {
    fields.family_name = family
    fields.family_name_cht = family
  }
  if (given !== '' && given !== baseText('given_name')) {
    fields.given_name = given
    fields.given_name_cht = given
  }
  EDIT_FIELDS.forEach((key) => {
    /* 姓名四键由上文成对分支单点组装（`*_cht` 无输入框 ⇒ 绝不走本通用循环）。 */
    if (persons.PERSON_NAME_EDIT_FIELDS.indexOf(key) !== -1) return
    const value = String(editForm[key])
    if (String(base[key] === undefined || base[key] === null ? '' : base[key]) === value) return
    fields[key] = value
  })
  editBusy.value = true
  try {
    const result = await persons.updatePersonInfo(fields)
    if (!result.ok) {
      /* 失敗：**服務端原文上屏**，不造第二套文案；窗保持打開。 */
      editError.value = result.message
      return
    }
    const count = Array.isArray(result.changed) ? result.changed.length : 0
    editFeedback.value = count > 0 ? `已儲存 ${count} 項變更` : '沒有需要保存的變更'
    /* 行刷新：**疊值只認本次提交的 patch** ＋ 繞過 60 s 緩存重讀（`fetchDetail` 內把 patch 疊到
       重讀行上）⇒「僅基礎信息」提示隨字段填上自動消失（判定仍單點 `isBasicInfoOnlyCard`）。
       ★ **絕不拿回包 `result.row` 當屬性真源**：自 S4 起本地 `xiai_persons` **不落屬性**，
       回包 `row` ＝ `projectPersonEditRow(保存前的本地舊行)` ＋ `updated_at` ⇒ 它帶的是**舊值**、
       `*_cht` 常為 `null`；拿它疊會把剛存的新值**蓋回舊值**、或把 `*_cht` **置空**。
       **為什麼選 patch、而不是「只重取一次詳情」**：保存後頁面值必須與保存值**逐字一致** ——
       重取一旦落回本地薄行 / 讀面抖動，新值當場就丟；patch 是**已過前端校驗、已被服務端接受**
       的那一份 ⇒ 姓名四鍵與其餘已改字段**恒等於保存值**（`*_cht` 與 plain 同值、絕不為 null）；
       又因 patch **只含改動過的鍵**，未改動的字段照舊取自強制重讀的新行，不會把別人的新值蓋回。
       重取照舊做（`fetchDetail`）：兩者疊加，讀面真源仍是權威行。 */
    editOverlay.value = { code: wantedCode.value, fields: overlayFromPatch(fields) }
    await fetchDetail()
    editOpen.value = false
  } finally {
    editBusy.value = false
  }
}

/* ESC ＝ 取消（全倉單點實現；提交中不生效、不向下穿透）。 */
useEscToClose({ isActive: () => editOpen.value, onCancel: closeEdit, isBusy: () => editBusy.value })
</script>

<template>
  <section class="person" data-person-detail>
    <nav class="person__back">
      <RouterLink class="person__back-link" :to="{ name: 'persons' }" data-person-back>← 返回印家名錄</RouterLink>
    </nav>

    <!-- 命中：頁首 ＋ 屬性區塊 ＋ 小傳（缺值整塊不渲染）。 -->
    <template v-if="person">
      <header class="person__head">
        <p class="person__eyebrow">印人 · 名錄</p>
        <!-- 頁首姓名（本單）：**通称 `renowned_name` 有值** ⇒ 通称以 h1 主字号在前（视觉强化）、
             当前姓名小字弱化色在后；**无值 ⇒ 版式与本单之前逐字一致**（单 `span`、字号 / 字重 /
             字距全不动）。`data-person-name` 恆挂在**当前姓名**那个元素上（`textContent` ＝
             `person.name`）；`data-person-renowned` 只在有值时进 DOM（无值 ⇒ 零命中）；
             全页仍恰 1 个 `h1`。 -->
        <h1 class="person__title">
          <span v-if="person.renownedName" data-person-renowned>{{ person.renownedName }}</span>
          <span data-person-name :class="{ 'person__title-alias': person.renownedName }">{{ person.name }}</span>
        </h1>
        <p class="person__sub">
          <span v-if="person.life" data-person-life>{{ person.life }}</span>
          <span v-if="person.life && person.nativePlace" class="person__dot">·</span>
          <span v-if="person.nativePlace" data-person-native>{{ person.nativePlace }}</span>
        </p>
        <!-- 分期徽標一行（本單）：原「生年」「成熟年代」兩個 `dt` 退場 ⇒ 徽標自己成行，
             放在 `person__sub`（生卒 · 籍貫）之後、`person__facts` 之前。
             兩者皆缺 ⇒ `v-if` 恆假 ⇒ **整行不渲染**；只有一者 ⇒ 只渲染那一枚。 -->
        <div v-if="birthPeriod || maturePeriod" class="person__periods" data-person-periods>
          <span v-if="birthPeriod" class="person__period-badge" data-person-birth-dynasty>{{ birthPeriod }}</span>
          <!-- 成熟徽標 hover 提示走**原生 `title`**（零自建浮層 ⇒ 移動端 / 鍵盤都不會掉）；
               年份取**原始** `mature_year`（`matureYearRaw`，非派生文案）；字符串年份原樣上屏。 -->
          <span
            v-if="maturePeriod"
            class="person__period-badge"
            data-person-mature-period
            :title="`成熟年代 ${matureYearRaw}`"
          >{{ maturePeriod }}</span>
        </div>
        <!-- 頁首事實項（本單）：「朝代」整項退場（連 `dt` 與對應的 `dd` 鈎子一起，頁首零命中）；
             「姓 / 名」**移出頁首**（改入下方屬性區第一行的膠囊列，取值鏈不變）⇒ 頁首只留
             編號兩項。兩項皆缺 ⇒ `v-if` 恆假 ⇒ **整個 `dl` 不渲染**（不留空盒留白）。 -->
        <dl v-if="person.cbdbId || person.code" class="person__facts">
          <div v-if="person.cbdbId" class="person__fact">
            <dt>CBDB 編號</dt>
            <dd data-person-cbdb>{{ person.cbdbId }}</dd>
          </div>
          <div v-if="person.code" class="person__fact">
            <dt>印人編號</dt>
            <dd data-person-code>{{ person.code }}</dd>
          </div>
        </dl>
        <!-- 管理員入口（本單）：渲染門單點 `persons.canEditPersonInfo(undefined, wantedCode)`
             ⇒ 非管理員 / 遊客 / `tmp-` 暫存編號 ⇒ `v-if` 恆假 ⇒ **零渲染、零 DOM 命中**
             （不用隱藏 / `disabled` 冒充）。 -->
        <button
          v-if="canEditPerson"
          class="btn btn--ghost btn--admin"
          type="button"
          data-action="person-edit"
          :title="`編輯印人信息（僅${ADMIN_LABEL}可見）`"
          :aria-label="`編輯印人信息（僅${ADMIN_LABEL}可見）`"
          @click="openEdit"
        >
          <AdminBadge />
          編輯信息
        </button>
      </header>

      <!-- 編輯成功反饋（**就地一行**；關窗後仍可見）—— 文案由服務端回包的 `changed` 派生。 -->
      <p v-if="editFeedback" class="notice person__edit-feedback" data-person-edit-feedback>{{ editFeedback }}</p>

      <!-- 快照降級提示（S4-D 契約）：`getPersonCard` 回包 `source === 'snapshot'`（主庫不可用、
           讀的是快照）⇒ 一行小字；CARD / `local` / `local-fallback` / 缺 `source` ⇒ `v-if` 恆假
           ⇒ **DOM 零命中**。判据单点 `personCards.isPersonSnapshotDegraded`、
           文案单点 `personCards.PERSON_SNAPSHOT_NOTICE`（本頁不另造第二份字面）。 -->
      <p
        v-if="snapshotDegraded"
        class="person__notice"
        data-person-snapshot-notice
      >{{ PERSON_SNAPSHOT_NOTICE }}</p>

      <!-- 「僅基礎信息」提示（固定位置＝頁首之後、屬性區塊之前）：10 個詳情類字段全空 ⇒
           整段渲染；判定單點 `services/personCards.js::isBasicInfoOnlyCard`（名錄頁同源）。 -->
      <section v-if="basicInfoOnly" class="panel person__panel">
        <div class="panel__body">
          <p class="person__notice" data-person-basic-info>本卡片僅有基礎信息（姓名／朝代），尚未著錄傳略。</p>
        </div>
      </section>

      <section v-if="person.hasProfile" class="panel person__panel">
        <div class="panel__body person__body">
          <!-- 屬性三行（本單）：每行一個 flex 行容器，行內「字段名（普通小字）＋ 值膠囊」同基線；
               字段名一律無底無框無圓角，**只有值才是膠囊**（單值 `.person__attr-value` 與多值
               `.person__chip` 同一套形制、底色按行分三種淺色）。
               行內一項都缺 ⇒ 行容器 `v-if` 恆假 ⇒ **整行不渲染**；單項缺值 ⇒ 只不渲染那一項。
               取值鏈不變（`person.family / given / courtesy / courtesyAlts / art / zhaihao /
               zhaihaoAlts / biehaoLines`），鈎子一件不少。 -->

          <!-- 第一行：姓 / 名 / 字 / 別字 —— 膠囊第 1 種淺色 -->
          <div
            v-if="person.family || person.given || person.courtesy || person.courtesyAlts.length"
            class="person__attr-row person__attr-row--1"
            data-field="name-courtesy"
          >
            <p v-if="person.family" class="person__attr" data-field="family">
              <span class="person__attr-label">姓</span>
              <span class="person__attr-value" data-person-family>{{ person.family }}</span>
            </p>
            <p v-if="person.given" class="person__attr" data-field="given">
              <span class="person__attr-label">名</span>
              <span class="person__attr-value" data-person-given>{{ person.given }}</span>
            </p>
            <p v-if="person.courtesy" class="person__attr" data-field="courtesy">
              <span class="person__attr-label">字</span>
              <span class="person__attr-value" data-person-courtesy>{{ person.courtesy }}</span>
            </p>
            <div v-if="person.courtesyAlts.length" class="person__attr" data-field="courtesy-alts">
              <span class="person__attr-label">別字</span>
              <ul class="person__chips" data-person-courtesy-alts>
                <li v-for="alt in person.courtesyAlts" :key="alt" class="person__chip">{{ alt }}</li>
              </ul>
            </div>
          </div>

          <!-- 第二行：號 / 別號 —— 膠囊第 2 種淺色；別號與「別字」同形（橫向膠囊列、可換行；
               `／` 原樣保留、`#待核` 行已在 `biehaoLinesOf` 剔除，過濾邏輯不動）。 -->
          <div
            v-if="person.art || person.biehaoLines.length"
            class="person__attr-row person__attr-row--2"
            data-field="art-biehao"
          >
            <p v-if="person.art" class="person__attr" data-field="art">
              <span class="person__attr-label">號</span>
              <span class="person__attr-value" data-person-art>{{ person.art }}</span>
            </p>
            <div v-if="person.biehaoLines.length" class="person__attr" data-field="biehao">
              <span class="person__attr-label">別號</span>
              <ul class="person__chips" data-person-biehao>
                <li
                  v-for="(line, index) in person.biehaoLines"
                  :key="index"
                  class="person__chip"
                  data-biehao-line
                >{{ line }}</li>
              </ul>
            </div>
          </div>

          <!-- 第三行：齋號 / 別署齋號 —— 膠囊第 3 種淺色 -->
          <div
            v-if="person.zhaihao || person.zhaihaoAlts.length"
            class="person__attr-row person__attr-row--3"
            data-field="zhaihao-row"
          >
            <p v-if="person.zhaihao" class="person__attr" data-field="zhaihao">
              <span class="person__attr-label">齋號</span>
              <span class="person__attr-value" data-person-zhaihao>{{ person.zhaihao }}</span>
            </p>
            <div v-if="person.zhaihaoAlts.length" class="person__attr" data-field="zhaihao-alts">
              <span class="person__attr-label">別署齋號</span>
              <ul class="person__chips" data-person-zhaihao-alts>
                <li v-for="alt in person.zhaihaoAlts" :key="alt" class="person__chip">{{ alt }}</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      <!-- 小傳：只上屏 `biography`（簡體副字段不上屏）。 -->
      <section v-if="person.biographyLines.length" class="panel person__panel">
        <div class="panel__body person__body">
          <div class="person__field person__field--wide" data-field="biography">
            <p class="person__key">小傳</p>
            <div class="person__prose" data-person-biography>
              <p v-for="(line, index) in person.biographyLines" :key="index" class="person__para">{{ line }}</p>
            </div>
          </div>
        </div>
      </section>

      <!-- 補充 / 編輯對話框（本單）：**管理員才可能打開** —— 入口不渲染 ⇒ 本節點零命中。
           內部兩鈕只用通用按鈕樣式（**不帶**管理員虛線輪廓）。 -->
      <div
        v-if="editOpen"
        class="person-edit-mask"
        role="dialog"
        aria-modal="true"
        aria-label="編輯印人信息"
        data-person-edit-dialog
      >
        <div class="person-edit-box">
          <h3 class="person-edit-box__title">編輯印人信息</h3>
          <p class="person-edit-box__lede">
            留空 ＝ 清除該欄（**姓名兩框除外**：留空的那一側不送出）；**未改動的欄位不會送出**。數值欄（字 / 別字 / 齋號 / 別號）一行一項，系統自動去重、去空。
          </p>

          <fieldset class="person-edit-group" :disabled="editBusy">
            <legend class="person-edit-group__legend">基本信息</legend>
            <div class="field">
              <label for="pe-family-name">姓</label>
              <input
                id="pe-family-name"
                v-model="editForm.family_name"
                type="text"
                data-person-edit-field="family_name"
                autocomplete="off"
              />
            </div>
            <div class="field">
              <label for="pe-given-name">名</label>
              <input
                id="pe-given-name"
                v-model="editForm.given_name"
                type="text"
                data-person-edit-field="given_name"
                autocomplete="off"
              />
              <p class="field__hint">
                姓名寫回 CARD 的四個鍵（plain ＋ 繁體同值）；留空的那一側<strong>不送出</strong>
                （＝不動、也不清除）；兩框皆空不可送出（上限沿服務端各 40 字）。
              </p>
            </div>
          </fieldset>

          <fieldset class="person-edit-group" :disabled="editBusy">
            <legend class="person-edit-group__legend">別名</legend>
            <div class="field">
              <label for="pe-courtesy">字</label>
              <input id="pe-courtesy" v-model="editForm.courtesy_name" type="text" data-person-edit-field="courtesy_name" />
            </div>
            <div class="field">
              <label for="pe-courtesy-alts">別字（一行一項）</label>
              <textarea id="pe-courtesy-alts" v-model="editForm.courtesy_alt_names" rows="2" data-person-edit-field="courtesy_alt_names"></textarea>
              <p class="field__hint">留空 ＝ 清除；同一行重複只保留首次。</p>
            </div>
            <div class="field">
              <label for="pe-art">號</label>
              <input id="pe-art" v-model="editForm.art_name" type="text" data-person-edit-field="art_name" />
            </div>
            <div class="field">
              <label for="pe-zhaihao">齋號</label>
              <input id="pe-zhaihao" v-model="editForm.zhaihao" type="text" data-person-edit-field="zhaihao" />
            </div>
            <div class="field">
              <label for="pe-zhaihao-alts">別署齋號（一行一項）</label>
              <textarea id="pe-zhaihao-alts" v-model="editForm.zhaihao_alts" rows="2" data-person-edit-field="zhaihao_alts"></textarea>
              <p class="field__hint">留空 ＝ 清除；同一行重複只保留首次。</p>
            </div>
            <div class="field">
              <label for="pe-biehao">別號（一行一項）</label>
              <textarea id="pe-biehao" v-model="editForm.biehao_text" rows="3" data-person-edit-field="biehao_text"></textarea>
              <p class="field__hint">留空 ＝ 清除；按行展示。</p>
            </div>
          </fieldset>

          <fieldset class="person-edit-group" :disabled="editBusy">
            <legend class="person-edit-group__legend">籍貫與生卒</legend>
            <div class="field">
              <label for="pe-native-place">籍貫</label>
              <input id="pe-native-place" v-model="editForm.native_place" type="text" data-person-edit-field="native_place" />
            </div>
            <div class="field">
              <label for="pe-birth-year">生年</label>
              <input id="pe-birth-year" v-model="editForm.birth_year" type="text" data-person-edit-field="birth_year" />
            </div>
            <div class="field">
              <label for="pe-death-year">卒年</label>
              <input id="pe-death-year" v-model="editForm.death_year" type="text" data-person-edit-field="death_year" />
            </div>
            <div class="field">
              <label for="pe-mature-year">成熟年代</label>
              <input
                id="pe-mature-year"
                v-model="editForm.mature_year"
                type="text"
                inputmode="numeric"
                placeholder="如 1850"
                data-person-edit-field="mature_year"
              />
              <p class="field__hint">留空 ＝ 清除；須為 1000–9999 的年份整數（如 1850）。</p>
            </div>
          </fieldset>

          <fieldset class="person-edit-group" :disabled="editBusy">
            <legend class="person-edit-group__legend">傳略</legend>
            <div class="field">
              <label for="pe-biography">小傳</label>
              <textarea id="pe-biography" v-model="editForm.biography" rows="6" data-person-edit-field="biography"></textarea>
              <p class="field__hint">留空 ＝ 清除；允許換行。</p>
            </div>
          </fieldset>

          <!-- 失敗：**服務端原文**上屏（不造第二套文案）。 -->
          <p v-if="editError" class="person-edit-box__error" data-person-edit-error>{{ editError }}</p>

          <div class="person-edit-box__foot">
            <button class="btn btn--ghost" type="button" data-person-edit-cancel :disabled="editBusy" @click="closeEdit">
              取消
            </button>
            <button class="btn btn--primary" type="button" data-person-edit-save :disabled="editBusy" @click="saveEdit">
              {{ editBusy ? '儲存中…' : '儲存變更' }}
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- 未命中 / 載入 / 失敗：可讀空態（不白屏），回到名錄。
         **`tmp-` 暫存編號先分兩支**（本單）：解析中短狀態 / 解析不到的誠實提示 ——
         不把「還沒對照完」或「本機暫存行」說成「查無此印人」，也不給編輯入口。 -->
    <section v-else class="panel person__panel">
      <div class="panel__body person__body">
        <!-- 解析中（短狀態）：就緒後自動 `replace` 到正式編號，無需手動刷新。 -->
        <div v-if="resolving" class="person__empty" data-person-temp-resolving>
          <p class="person__empty-title">正在對照雲端編號…</p>
          <p class="person__empty-body">正在把本機暫存行對照雲端正式印人編號，就緒後會自動跳轉，無需手動刷新。</p>
        </div>
        <!-- 解析不到：**誠實提示**（不回跳、不報錯、零編輯入口；不編造正式編號）。 -->
        <div v-else-if="tempUnresolved" class="person__empty" data-person-temp-row>
          <p class="person__empty-title">本機暫存行尚未取得正式印人編號，暫不可編輯。</p>
          <p class="person__empty-body">此編號是本機鏡像的暫存行，雲端尚無對應的正式印人；可返回名錄重新查找。</p>
          <RouterLink class="btn btn--ghost person__empty-link" :to="{ name: 'persons' }">返回印家名錄</RouterLink>
        </div>
        <div v-else class="person__empty" :data-person-missing="missing ? '1' : '0'">
          <p class="person__empty-title">{{ emptyTitle }}</p>
          <p class="person__empty-body">{{ emptyBody }}</p>
          <RouterLink class="btn btn--ghost person__empty-link" :to="{ name: 'persons' }">返回印家名錄</RouterLink>
        </div>
      </div>
    </section>
  </section>
</template>

<style scoped>
.person {
  position: relative;
}

.person__back {
  padding: var(--s-2) 0 var(--s-1);
}

.person__back-link {
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  letter-spacing: 0.04em;
  text-decoration: none;
}

.person__back-link:hover {
  color: var(--c-brand-strong);
}

.person__head {
  padding: var(--s-2) 0 var(--s-3);
  border-bottom: 1px solid var(--c-line);
}

.person__eyebrow {
  display: inline-block;
  margin: 0;
  padding: 2px var(--s-2);
  border: 1px solid var(--c-line);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.08em;
}

.person__title {
  margin: var(--s-3) 0 0;
  font-size: var(--t-3xl);
  letter-spacing: 0.2em;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

/* 通称有值时的**当前姓名**（小字弱化）：`letter-spacing` 是**绝对值继承**（h1 的 0.2em 在
   这里会按 34px 算死、到小字上反而更散），故按自身字号重设；`margin-left` 只给同行间距
   （不加空白文本 ⇒ 无值分支的 DOM 与版式逐字不变）。窄屏靠 h1 的 `overflow-wrap: anywhere`
   整体换行、不溢出、不截字。 */
.person__title-alias {
  margin-left: 0.4em;
  font-size: 0.65em;
  letter-spacing: 0.1em;
  color: var(--c-text-muted);
}

.person__sub {
  margin: var(--s-2) 0 0;
  color: var(--c-text-muted);
  font-size: var(--t-md);
  letter-spacing: 0.03em;
}

.person__dot {
  margin: 0 var(--s-2);
  color: var(--c-text-muted);
}

.person__facts {
  display: flex;
  align-items: baseline;
  gap: var(--s-4);
  flex-wrap: wrap;
  margin: var(--s-3) 0 0;
}

.person__fact {
  display: flex;
  align-items: baseline;
  gap: var(--s-2);
  min-width: 0;
}

.person__fact dt {
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.person__fact dd {
  margin: 0;
  font-size: var(--t-sm);
  overflow-wrap: anywhere;
}

.person__na {
  color: var(--c-text-muted);
}

/* 分期徽標一行（生年 / 成熟年代；原「生年」「成熟年代」兩個 `dt` 已退場 ⇒ 徽標自己成行）：
   一行 flex，`gap` 走 `--s-2`、`margin-top` 對齊頁首既有節奏（與 `person__facts` 同 `--s-3`）。 */
.person__periods {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--s-2);
  margin-top: var(--s-3);
}

/* 分期徽標（淡色小底：圓角 ＋ 弱化前景；**色值 / 字號全走既有 token，零新色值**）。
   生年 / 成熟年代**共用同一段声明**（一个 `.person__period-badge` 类、两枚徽标，
   **不另立第二份 CSS**）。 */
.person__period-badge {
  display: inline-block;
  padding: 1px var(--s-2);
  border: 1px solid var(--c-line);
  border-radius: var(--r-sm);
  background: var(--c-surface-sunken);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.04em;
}

/* 带原生 `title` 提示的徽標（成熟年代）⇒ 光標 `help`（轻量 hover 反馈，零浮層 JS）。
   选择器走 `[title]` 属性在场、**不引钩子名** ⇒ 钩子在视图源里仍只出现 1 处。 */
.person__period-badge[title] {
  cursor: help;
}

/* ------------------------------ 屬性區塊 ------------------------------ */
.person__panel {
  margin-top: var(--s-4);
}

.person__body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--s-4) var(--s-5);
}

.person__field {
  min-width: 0;
}

.person__field--wide {
  grid-column: 1 / -1;
}

.person__key {
  margin: 0 0 var(--s-2);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.12em;
}

/* ------------------------------ 屬性三行（姓 名 字 別字 / 號 別號 / 齋號 別署齋號） ------------------------------
   行容器＝ `person__body` 网格里的**整行项**（`grid-column: 1 / -1`）；行内 flex ＋ 换行 ⇒
   窄屏行内自己换行、胶囊不被挤压、不横向溢出。行内一项都没有 ⇒ 模板 `v-if` 恆假 ⇒ 整行不渲染。 */
.person__attr-row {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  /* `flex-start` ⇒ 同一行内各项**顶端对齐**（同一 top ⇒ 视觉与测量上都确实同排）；
     行内单项自己仍是「文案胶囊 ＋ 值」基线对齐（见 `.person__attr`）。 */
  align-items: flex-start;
  gap: var(--s-3) var(--s-5);
  min-width: 0;
}

/* 单项＝「字段名 ＋ 值胶囊」同基线；字段名是普通小字（下一段），值才包胶囊，
   二者间距统一 `--s-2`。 */
.person__attr {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s-2);
  margin: 0;
  min-width: 0;
}

/* 字段名（姓 / 名 / 字 / 別字 / 號 / 別號 / 齋號 / 別署齋號）＝ **普通小字**：
   零背景色、零边框、零圆角（`background: transparent` / `border: 0` / `border-radius: 0`），
   **不进**下三段的行底色 —— 底色只给值，字段名与值一眼分得开（不会「名字也是胶囊」）。
   颜色取弱化文字 token，靠字重 + 字距与值区分；三套主题（宣纸 / 墨底 / 拓片）下都可读。 */
.person__attr-label {
  display: inline-block;
  background: transparent;
  border: 0;
  border-radius: 0;
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  font-weight: 600;
  letter-spacing: 0.12em;
  white-space: nowrap;
}

/* 值胶囊：**单值与多值同一套形制** —— 同圆角（`--r-round` ＝ 999px）、同内边距、同字号、
   同无边框（`border: 0` ⇒ `border-top-width: 0`）。
   · 单值 `.person__attr-value`：姓 / 名 / 字 / 號 / 齋號；
   · 多值 `.person__chip`：別字 / 別號 / 別署齋號（横向胶囊列、可换行，见 `.person__chips`）。
   底色不在本规则里 —— 由所在行派生（见下三段）。`display: inline-block` 让 span 的内边距 /
   圆角不吃进相邻文字（`li` 是 flex 项，会被块化成 block，形制不变）。 */
.person__attr-value,
.person__chip {
  display: inline-block;
  margin: 0;
  padding: 2px var(--s-3);
  border: 0;
  border-radius: var(--r-round);
  color: var(--c-text);
  font-size: var(--t-lg);
  letter-spacing: 0.04em;
  overflow-wrap: anywhere;
}

/* 三种浅色：**只由既有 token 派生**，零新造色值（写法同 `PersonPicker.vue` —— 先落一条
   token 兜底，再叠 `color-mix`；不支持 `color-mix` 的浏览器自动丢弃后者、保留兜底）。
   第 1 种＝朱红 10%；第 2 种＝金 14%；第 3 种＝墨灰 16% ⇒ 三行计算后背景各不相同。
   只作用在**值**（单值 + 多值胶囊）上；字段名无底，不在此列。 */
.person__attr-row--1 .person__attr-value,
.person__attr-row--1 .person__chip {
  background: var(--c-brand-soft);
  background: color-mix(in srgb, var(--c-brand) 10%, transparent);
}

.person__attr-row--2 .person__attr-value,
.person__attr-row--2 .person__chip {
  background: var(--c-gold-soft);
  background: color-mix(in srgb, var(--c-gold) 14%, transparent);
}

.person__attr-row--3 .person__attr-value,
.person__attr-row--3 .person__chip {
  background: var(--c-surface-sunken);
  background: color-mix(in srgb, var(--c-text-muted) 16%, transparent);
}

.person__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* 多值胶囊列（別字 / 別號 / 別署齋號 同形）：横向排、可换行；
   胶囊形制（圆角 / 内边距 / 字号 / 无边框）与底色都由上面的 `.person__attr-value, .person__chip`
   共用规则 + 行底色三段给出 —— 单值与多值**同一套**，此处不另立第二套。 */

.person__prose {
  font-size: var(--t-sm);
  line-height: 2;
  letter-spacing: 0.02em;
}

.person__para {
  margin: 0 0 var(--s-2);
  overflow-wrap: anywhere;
}

.person__para:last-child {
  margin-bottom: 0;
}

/* ------------------------------ 僅基礎信息提示 ------------------------------
   令牌一律取既有变量（`--c-line` / `--c-text-muted` / `--s-*` / `--t-*`），不新造颜色。 */
.person__notice {
  margin: 0;
  padding: var(--s-3) var(--s-4);
  border: 1px dashed var(--c-line);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  line-height: 1.9;
  letter-spacing: 0.06em;
  overflow-wrap: anywhere;
}

/* ------------------------------ 空態 ------------------------------ */
.person__empty {
  grid-column: 1 / -1;
  margin: var(--s-6) 0;
  padding: var(--s-6) var(--s-5);
  border: 1px dashed var(--c-line);
  text-align: center;
}

.person__empty-title {
  margin: 0 0 var(--s-2);
  color: var(--c-text);
  font-size: var(--t-lg);
  letter-spacing: 0.16em;
}

.person__empty-body {
  margin: 0 0 var(--s-3);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  line-height: 1.9;
}

.person__empty-link {
  display: inline-block;
  text-decoration: none;
}

/* ------------------------------ 編輯對話框（管理員） ------------------------------
   形態与既有模态**逐字同形**（`ConfirmDialog` / `AddSealFaceDialog` / `PersonProposalDialog`）：
   固定遮罩 ＋ `inset: 0` ＋ `z-index: 40` ＋ grid 居中 ＋ `--c-overlay` 底；
   框体只用既有表面 / 线 / 阴影令牌（`--c-surface` / `--c-line-strong` / `--r-lg` / `--shadow-2`）。
   遮罩**不设**点击关闭 —— 与上述模态同形（关窗只经「取消」钮 ＋ Esc）；
   Esc ＝ 取消走全仓单点 `utils/useEscToClose.js`（提交中不生效），本页恰 1 扇自建弹窗。
   颜色零新增：错误行取既有 `--c-danger`，其余取 `--c-text*` / `--c-line*`。 */
.person-edit-mask {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  padding: var(--s-5);
  overflow-y: auto;
  background: var(--c-overlay);
}

.person-edit-box {
  width: 100%;
  max-width: 560px;
  max-height: 88vh;
  overflow-y: auto;
  padding: var(--s-5);
  background: var(--c-surface);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
}

.person-edit-box__title {
  margin: 0 0 var(--s-2);
  color: var(--c-text);
  font-size: var(--t-lg);
  letter-spacing: 0.08em;
}

.person-edit-box__lede {
  margin: 0 0 var(--s-4);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  line-height: 1.9;
}

/* 失败行：**服务端原文**上屏（文案不在样式层造第二套）；色取既有危险令牌。 */
.person-edit-box__error {
  margin: var(--s-3) 0 0;
  padding: var(--s-2) var(--s-3);
  border-left: 2px solid var(--c-danger);
  color: var(--c-danger);
  font-size: var(--t-sm);
  line-height: 1.8;
  overflow-wrap: anywhere;
}

.person-edit-box__foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--s-2);
  margin-top: var(--s-4);
}

/* 四组字段集：只用既有线色分组（浏览器默认 fieldset 边框 / 内边距在此归零重建）。 */
.person-edit-group {
  min-width: 0;
  margin: 0 0 var(--s-3);
  padding: var(--s-3) var(--s-4) var(--s-1);
  border: 1px solid var(--c-line);
  border-radius: var(--r-md);
}

.person-edit-group:last-of-type {
  margin-bottom: 0;
}

/* 组内末项不再留白（`.field` 自带 `margin-bottom: var(--s-4)`）。 */
.person-edit-group .field:last-child {
  margin-bottom: 0;
}

.person-edit-group__legend {
  padding: 0 var(--s-2);
  color: var(--c-text-muted);
  font-size: var(--t-xs);
  letter-spacing: 0.12em;
}

/* ------------------------------ 编辑就地反馈（页首之下） ------------------------------
   本类只补边距：底色 / 边框 / 字号一律由既有 `.notice`（金底条）给出，不另立第二套配色。 */
.person__edit-feedback {
  margin: var(--s-3) 0 0;
}

/* ------------------------------ 窄屏（≤640px） ------------------------------ */
@media (max-width: 640px) {
  .person__title {
    font-size: var(--t-2xl);
    letter-spacing: 0.14em;
  }

  .person-edit-mask {
    padding: var(--s-3);
    place-items: start center;
  }

  .person-edit-box {
    max-height: 92vh;
    padding: var(--s-4);
  }

  .person__body {
    grid-template-columns: minmax(0, 1fr);
    padding: var(--s-3);
  }

  .person__empty {
    margin: var(--s-4) 0;
    padding: var(--s-5) var(--s-3);
  }
}
</style>
