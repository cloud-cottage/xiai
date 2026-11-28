
<script setup>
/**
 * 我的勘误记录。
 *
 * - 普通用户 / 游客：只看到**自己**提交的勘误，**没有任何审核按钮**。
 * - 管理员：本页是勘误审核的载体（不再是独立页面 / 页签）——上方列出**全部用户**的
 *   待审勘误，每条带「采纳 / 驳回」按钮；下方仍可看到自己的提交明细。
 *   审核动作是奖励的唯一触发路径（采纳 +10 金且每条只奖一次）。
 * 按钮一律**条件渲染**（`v-if`），判定来自服务层 `canReviewCorrections(actor)`；
 * 数据层对越权写另有独立拒绝，不因界面变化而放宽。
 */

import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import PlaceholderPanel from '../components/PlaceholderPanel.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { corrections, persons, points, seals, items, sync } from '../services/index.js'
import { currentUser } from '../data/session.js'
/* **形態①（K-乙-4｜2026-10-12｜更正 R-2）**：本机面判据的**唯一真源** —— 外部批量导入＝
   本机专属面，判据是**本机构建开关** `VITE_XIAI_LOCAL_IMPORT_FACE`（字面取键；值 ∈ {'1','true'}），
   **不再**用 `writeFaceMode() === local-dev`：那样本机站既看不到云端的包、采纳也落不了云
   （与 R-4「采纳后正式行仍落云端」冲突）。
   生产构建（无该开关）⇒ `isLocalImportFace()` 恒 false ⇒「待審導入批次」区块**不渲染**
   （DOM 零命中，不以 CSS 隐藏冒充）**且不發任何取行請求**。**不自造第二套判据、不在本文件读 env。** */
import { isLocalImportFace, diagFaceMode } from '../data/writeFaceMode.js'
import { statusLabel, formatDateTime, importReviewFeedbackText } from '../utils/format.js'

/* 任何一次审核 / 提交后 +1，使下面的派生读数重算。 */
const dataVersion = ref(0)

/* ============================================================================
   **受控诊断面（`?diag=1`）**：仅 URL 带 `diag=1` 时渲染（无该参数 ⇒ `v-if` 恒
   false ⇒ DOM 零命中、零行为变化）。面板只读：不发请求、不写存储、不定时轮询。
   ============================================================================ */
const route = useRoute()
const diagOn = computed(() => String(route.query.diag || '') === '1')
/** 一轮勘误读数走完（`finally`）后 +1 ⇒ 面板重读观测缓冲（**无定时器**）。 */
const diagTick = ref(0)
/** 最近 20 条里程碑（服务层 `correctionsReadout()`，从旧到新）。 */
const diagLines = computed(() => {
  void diagTick.value
  return corrections.correctionsReadout()
})
/** 当前读 / 写形态（`cloud` / `local-dev` …）。 */
const diagMode = computed(() => diagFaceMode())
/** 主包文件名（`index-<hash>.js`）；取不到写 `unknown`（**不编造**）。 */
const diagBundle = computed(() => {
  void diagTick.value
  try {
    const script = document.querySelector('script[src*="/assets/index-"]')
    if (script) {
      const match = String(script.getAttribute('src') || '').match(/\/assets\/([^/?#]+)/)
      if (match) return match[1]
    }
    const entries = (typeof performance !== 'undefined' && performance.getEntriesByType('resource')) || []
    for (const entry of entries) {
      const name = String((entry && entry.name) || '')
      const bundle = name.match(/\/assets\/(index-[^/?#]+)/)
      if (bundle) return bundle[1]
      /* dev 形态没有 `/assets/index-*.js` ⇒ 主包是入口 `/src/main.js`（只认入口，不逐模块）。 */
      if (/\/src\/main\.js(?:[?#]|$)/.test(name)) return 'main.js'
    }
  } catch (err) {
    /* 取不到就写 unknown；诊断面永不抛错。 */
  }
  return 'unknown'
})
/** 「复制到剪贴板」的全文（包名 ＋ 形态 ＋ 里程碑）。 */
const diagText = computed(
  () => `bundle=${diagBundle.value}\nmode=${diagMode.value}\n${diagLines.value.join('\n')}`
)
/** 一键复制（`navigator.clipboard.writeText`；失败**不报错**、不上屏）。 */
async function copyDiagText() {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(diagText.value)
    }
  } catch (err) {
    /* 复制失败静默；诊断面零副作用。 */
  }
}
const feedback = ref('')
/* **E-4**：循環審核期間的進度讀數（`已處理 N · 剩餘 M`）；空串 ⇒ 不顯示。 */
const importReviewProgress = ref('')

/* ============================================================================
   **E-3 取行（本機面｜K-乙-4｜2026-10-12｜形態①）—— 數據源切到「取回結果（僅內存）」
   ----------------------------------------------------------------------------
   本機面（`isLocalImportFace()` ⇒ true）下，三個待審導入列表的數據源**不再**是雲快照 /
   本機鏡像，而是 `pullImportRows` 取回的結果：
     · **僅內存**（本文件的 `ref`；**禁** localStorage / IndexedDB —— R-8：3,679 行 ≈16 MB
       > 配額，且 `storage.writeKey` 的 catch 會靜默吞掉）；
     · **刷新即重取**（掛載時取一次；見 `onMounted`）；
     · **審後刷新**（三處審核循環結束後**重新取行**，**不再**靠 `dataVersion` 重讀舊快照）；
     · **未取完如實上屏**「已取 N 條（可能還有更多）」，**不得報成全部**。
   生產面（`isLocalImportFace()` ⇒ false）：**零取行**（不發請求、不進內存）＋ 區塊不渲染
   ⇒ 與改前**零回歸**。
   ============================================================================ */
const localImportLoading = ref(false)
const localImportPulled = ref(false)
/** 三族待審導入行（取回結果；**僅內存**）。 */
const localImportRowsByFamily = ref({ persons: [], seals: [], items: [] })
/** 逐族「可能還有更多」（該輪取滿 ⇒ 如實標；**不得報成全部**）。 */
const localImportMaybeMoreByFamily = ref({ persons: false, seals: false, items: false })
/** 取行降級 / 未取完的可讀文案（正常路徑為空串）。 */
const localImportPullNotice = ref('')

const LOCAL_IMPORT_FAMILY_LABELS = { persons: '印人導入', seals: '印章導入', items: '印谱導入' }

/**
 * **重新取行**（本機面；僅內存）。三族並行；任一族的失敗**如實上屏**（不靜默、不以空集冒充）。
 */
async function refreshLocalImportRows() {
  if (!isLocalImportFace()) {
    localImportRowsByFamily.value = { persons: [], seals: [], items: [] }
    localImportMaybeMoreByFamily.value = { persons: false, seals: false, items: false }
    localImportPullNotice.value = ''
    localImportPulled.value = false
    return
  }
  localImportLoading.value = true
  try {
    /* 待審面 ⇒ 逐族取 `PENDING`（`status` 空串不落鍵；非空才落 —— 雲側鍵面封閉）。 */
    const responses = await Promise.all([
      persons.pullPersonImportRows(actor.value, { status: 'PENDING' }),
      seals.pullSealImportRows(actor.value, { status: 'PENDING' }),
      items.pullItemImportRows(actor.value, { status: 'PENDING' })
    ])
    const families = ['persons', 'seals', 'items']
    const rowsByFamily = { persons: [], seals: [], items: [] }
    const maybeMoreByFamily = { persons: false, seals: false, items: false }
    const parts = []
    families.forEach((family, index) => {
      const result = responses[index]
      if (result && result.ok === true) {
        rowsByFamily[family] = Array.isArray(result.rows) ? result.rows : []
        maybeMoreByFamily[family] = result.maybeMore === true
        if (maybeMoreByFamily[family]) {
          parts.push(`${LOCAL_IMPORT_FAMILY_LABELS[family]} 已取 ${rowsByFamily[family].length} 條（可能還有更多）`)
        }
        return
      }
      parts.push(`${LOCAL_IMPORT_FAMILY_LABELS[family]}：${(result && result.message) || '取行失敗'}`)
    })
    localImportRowsByFamily.value = rowsByFamily
    localImportMaybeMoreByFamily.value = maybeMoreByFamily
    localImportPullNotice.value = parts.join('；')
    localImportPulled.value = true
  } finally {
    localImportLoading.value = false
  }
}

/* 刷新即重取（R-8：僅內存 ⇒ 不持久化、不緩存）。 */
onMounted(() => {
  void refreshLocalImportRows()
  /* **勘误只读面（本单｜W-54）**：挂载时异步取一次「我的提交 ＋ 待审队列」（云行 ∪ 本机镜像）。 */
  void refreshCorrectionReads()
})

/* ============================================================================
   **V3 撤除「校驗碼彈窗」**（2026-10-04）
   ----------------------------------------------------------------------------
   采纳 / 驳回已收敛到「一枚登录令牌 ＋ 手机号白名单」⇒ **不再有校驗碼弹窗 / 输入位**；
   令牌的「取 / 补签（刷新后）」收口在服务层单点（`services/userWrite.js`），
   本页**直接调** `corrections.review / reviewBatch`（零弹窗、零校驗碼输入位钩子）。
   ============================================================================ */

const actor = computed(() => currentUser())
/* 管理员专属「采纳 / 驳回」按钮的渲染条件（服务层判定；普通用户 / 游客 ⇒ false）。 */
const canReview = computed(() => corrections.canReviewCorrections(actor.value))

/* ============================================================================
   **印人提案审核区块（person-model §4.3.3 / §3.54；本单新增）**
   ----------------------------------------------------------------------------
   管理员视角在**本页**新增「待審印人提案（全部用戶）」的采纳 / 驳回区块 ——
   **复用既有按钮形态**、**不新开路由 / 不新建管理员专区**（落点 ＝ §3.9 追加注（v1.53））。
   - 采纳 / 驳回 ＝ **管理员**：入口仅管理员渲染（非管理员 ⇒ DOM 零命中，不得 CSS 隐藏冒充）；
     服务层 / 数据层对越权另有**独立拒绝**（`FORBIDDEN` ＋ 零写入）。
   - 钩子族：新增**恰 1 个** `data-admin-action` 取值 `person-proposal-review`
     （采纳 / 驳回**共用**；**不复用既有 `correction-accept` 等字面值承载新实体**）
     ⇒ `[data-admin-action]` 由 8 值 / 归并 7 类 变为 **9 值 / 归并 8 类**。
   ============================================================================ */
const canReviewProposals = computed(() => persons.canReviewPersonProposals(actor.value))
/** 待审印人提案（结构化结果：拒绝 ⇒ `ok:false`，**不以空集冒充拒绝**）。 */
const proposalResult = computed(() => {
  void dataVersion.value
  return persons.listPendingPersonProposalsForAdmin(actor.value)
})
const proposals = computed(() => (proposalResult.value.ok ? proposalResult.value.rows : []))
const proposalNotice = computed(() => (proposalResult.value.ok ? '' : proposalResult.value.message))

/** 提案提交人展示名（沿服务层单点 `submitterLabelOf`：`暱稱（uid 短碼）`，零手机号）。 */
function proposalSubmitterOf(row) {
  return corrections.submitterLabelOf(persons.proposalSubmitterId(row))
}

/** 提案印人显示名（服务层单点 `personName`；空 ⇒ 空串，模板显示「（未命名）」）。 */
function proposalNameOf(row) {
  return persons.personName(row)
}

/** 生卒上屏（「不详」＝空，不设特值；两端皆空 ⇒ 「—」）。 */
function proposalYearsOf(row) {
  const birth = row && row.birth_year !== null && row.birth_year !== undefined ? String(row.birth_year) : ''
  const death = row && row.death_year !== null && row.death_year !== undefined ? String(row.death_year) : ''
  if (!birth && !death) return '—'
  return `${birth || '?'}～${death || '?'}`
}

/** 采纳 / 驳回一条印人提案（服务层判定与幂等生成 / 更新；`message` 原文上屏）。
 *
 *  `reviewPersonProposal` 已改 **`async`**（经登录令牌写面门 `userWriteGate` 同一通道，与
 *  `corrections.review` 同径）⇒ 宿主函数亦须 `async` 并 `await`；否则拿到的是 Promise
 *  （`result.message` 恒 `undefined`，且 `dataVersion` 在落盘前即自增 ⇒ UI 不按结果更新）。
 *  返回契约（`persons.js::reviewPersonProposal`）：成功 / 失败皆回 `{ok, …, message}`——
 *  `ACCEPTED` ⇒ `{ok:true, status, accepted:true, row, message:'已採納…'}`；`REJECTED` ⇒
 *  `{ok:true, status, accepted:false, row:null, message:'已駁回…'}`；`FORBIDDEN` /
 *  `ALREADY_REVIEWED` / `NOT_FOUND` 等 ⇒ `{ok:false, reason, message}`。故一律以
 *  `result.message` 原文上屏，**拒绝不折回「假成功」**（沿用既有 `runReview` 口径）。 */
async function decideProposal(row, decision) {
  const result = await persons.reviewPersonProposal(actor.value, row.id, decision, '')
  feedback.value = result.message
  dataVersion.value += 1
}

/* ============================================================================
   **待審導入批次審核區塊（印人批 2｜§3.54.15 / §4.1.16 / AC-490；本单新增）**
   ----------------------------------------------------------------------------
   管理员视角在**本页**新增「待審導入批次（外部批量導入）」的采纳 / 驳回区块 ——
   **复用既有采纳 / 驳回形态与二次确认体例（沿 §3.44.10 / W-78）**；**不新开路由 / 专区**。
   - 采纳 / 驳回 ＝ **管理员**：入口仅管理员渲染（非管理员 ⇒ DOM 零命中，不得 CSS 隐藏冒充）；
     服务层 / 数据层对越权另有**独立拒绝**（`FORBIDDEN` ＋ 零写入）。
   - 钩子族：新增**恰 1 个** `data-admin-action` 取值 `person-import-review`
     （采纳 / 驳回**共用**；**不复用既有字面值**）＋ `data-action`（person-import-accept / reject）
     ⇒ `[data-admin-action]` 由 9 值 / 归并 8 类 变为 **10 值 / 归并 9 类**（v1.54）。
   - 采纳粒度（W-77 拟案）：**两个入口都实现** —— 按批次（整批）与按单行（逐条）。
   ============================================================================ */
const canReviewImports = computed(() => persons.canReviewPersonImports(actor.value))
/** 待审外部导入行（结构化结果：拒绝 ⇒ `ok:false`，不以空集冒充拒绝）。 */
const importResult = computed(() => {
  void dataVersion.value
  return persons.listPendingPersonImportsForAdmin(actor.value)
})
/* **形態①**：本機面 ⇒ 數據源 ＝ E-3 取回結果（僅內存；見 `refreshLocalImportRows`）；
   公網面 ⇒ 既有服務層讀面**逐字不變**。 */
const importRows = computed(() =>
  isLocalImportFace() ? localImportRowsByFamily.value.persons : importResult.value.ok ? importResult.value.rows : []
)
const importNotice = computed(() =>
  isLocalImportFace() ? '' : importResult.value.ok ? '' : importResult.value.message
)
/** 按批次（`batch_id`）分组（视图层分组；单批内逐条采纳仍保留）。 */
const importBatches = computed(() => {
  const groups = new Map()
  importRows.value.forEach((row) => {
    const key = String((row && row.batch_id) || '（無批次）')
    if (!groups.has(key)) groups.set(key, { key, batchId: String((row && row.batch_id) || ''), rows: [] })
    groups.get(key).rows.push(row)
  })
  return [...groups.values()]
})
/** 导入行外部来源 id（幂等键；零手机号）。 */
function importSourceIdOf(row) {
  return String((row && row.source_person_id) || '')
}
/** 导入行导入人展示名（服务层单点：`暱稱（uid 短碼）`，零手机号）。 */
function importSubmitterOf(row) {
  return corrections.submitterLabelOf(persons.importSubmitterId(row))
}
/** 导入行姓名上屏（服务层单点派生；空 ⇒ 回落 `name_full`）。 */
function importNameOf(row) {
  return persons.personName(row) || String((row && row.name_full) || '')
}

/** 二次确认状态（`null` ＝ 未打开）；粒度：按批次（`batch`）/ 按单行（`row`）。 */
const importDialog = ref(null)
const importNote = ref('')
const importBusy = ref(false)

function askImport(target, decision) {
  importNote.value = ''
  importDialog.value = { batch: target.batch || null, row: target.row || null, decision }
}

function cancelImport() {
  importDialog.value = null
}

const importConfirmText = computed(() =>
  importDialog.value && importDialog.value.decision === persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED ? '確認採納' : '確認駁回'
)
const importDialogTitle = computed(() => {
  if (!importDialog.value) return ''
  const scope = importDialog.value.row ? '單行' : '整批'
  return `${scope}${importDialog.value.decision === persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'}`
})
const importDialogMessage = computed(() => {
  if (!importDialog.value) return ''
  const { batch, row, decision } = importDialog.value
  const verb = decision === persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'
  const count = row ? 1 : batch ? batch.rows.length : 0
  const who = row ? importSourceIdOf(row) : batch ? batch.key : ''
  return `這將對「${who}」的 ${count} 條外部導入行全部${verb}，此操作不可撤銷。`
})
/** 弹窗内按钮的 `data-action`（**只用 `data-action`**，不带 `data-admin-action`）。 */
const importConfirmAction = computed(() => {
  if (!importDialog.value) return ''
  return importDialog.value.decision === persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED
    ? 'person-import-confirm-accept'
    : 'person-import-confirm-reject'
})
const IMPORT_CANCEL_ACTION = 'person-import-cancel'

/* **E-4（阶段乙｜2026-10-12）**：整批 / 單行審核的**循環推進**（≤5 輪、≤60 s 預算）。
   每輪只認**回包**的權威計數（鍵名逐字凍結：`accepted_ids` / `rejected_ids` / `skipped` /
   `failed` / `done` / `remaining`）—— 服務層已把雲端回包透傳（本機面下即本機權威回包，同一條路）。
   逐輪上屏「已處理 N · 剩餘 M」，並令本機鏡像就地更新（落盤由服務層承擔 ⇒ 此處只 `dataVersion += 1`
   觸發重算）。
   **F-1（2026-10-12｜本單修）**：終態反饋**改累計口徑** —— 逐輪把 `accepted_ids.length` /
   `rejected_ids.length` 累加（**只由回包陣列長度派生**，不另立真源）、並記**實際完成**（`ok === true`）
   的調用次數；終態文案交純函式 `importReviewFeedbackText`（`src/utils/format.js`）拼裝 ⇒
   `本輪共{採納|駁回} {n} 條（共 {rounds} 次調用）` ＋（未收斂時）`；剩餘 {remaining} 條，可再次點擊續審。`
   動詞隨 `options.decision`（**不寫死「駁回」**）；`remaining` 缺席 ⇒ **不填 0**（不寫「剩餘」一句）。
   任一輪 `ok !== true` ⇒ **即時中斷**、該輪 `reason` / `message` **原文上屏**（真因不吞）、
   **該輪條數不計入累計**、**不報成成功**。
   **F-2（2026-10-12｜本單修）**：**入口分叉**（視圖層判定，**不新增參數到服務層**；判定用
   `options.importId` 非空）——「單行」入口一次只決定**一行**，跑滿 5 輪就是拿同一行去服務端
   反覆打（服務端逐輪 `skipped` 1 ⇒ 4 次無謂往返 ＋ 文案「共 5 次調用；跳過 4」對「只駁一行」
   屬誤導）、且「剩餘 N 條，可再次點擊續審」不是單行入口的語義 ⇒ 單行改為**恰 1 次調用**
   （`maxRounds === 1`）＋ 終態**不附**剩餘一句（向純函式傳 `remaining: null`，**不填 0**）。
   整批入口（`batchId`）**一字不改**（≤5 輪 / ≤60 s 預算 / 累計口徑 / 真因回補 / 剩餘提示）。 */
const IMPORT_REVIEW_MAX_ROUNDS = 5
const IMPORT_REVIEW_BUDGET_MS = 60000
/** 單行入口的循環上限（**恰 1 次調用**；F-2）。 */
const IMPORT_REVIEW_SINGLE_ROW_ROUNDS = 1

async function runImportReviewLoop(reviewFn, options) {
  /* **F-2 入口分叉**（逐字照口徑）：非空 `importId` ⇒ 單行；否則 ⇒ 整批。 */
  const singleRow = !!(options && options.importId)
  const maxRounds = singleRow ? IMPORT_REVIEW_SINGLE_ROW_ROUNDS : IMPORT_REVIEW_MAX_ROUNDS
  const deadline = Date.now() + IMPORT_REVIEW_BUDGET_MS
  let processed = 0
  let rounds = 0
  let skippedCount = 0
  let failedCount = 0
  let remaining = null
  let message = ''
  let serverMessage = ''
  let ok = true
  importReviewProgress.value = ''
  for (let round = 0; round < maxRounds; round += 1) {
    const result = await reviewFn(actor.value, options)
    if (!result || result.ok !== true) {
      ok = false
      /* **F-1**：失敗 / 中斷輪 ⇒ 照舊**即時中斷**；該輪原文上屏；**該輪條數不入累計**、不報成成功。 */
      message = (result && result.message) || message
      if (result && Number.isFinite(Number(result.remaining))) remaining = Number(result.remaining)
      break
    }
    rounds += 1
    processed +=
      (Array.isArray(result.accepted_ids) ? result.accepted_ids.length : 0) +
      (Array.isArray(result.rejected_ids) ? result.rejected_ids.length : 0)
    /* **F-1 補（真因累計）**：逐輪（僅 `ok === true`）累加回包 `skipped` / `failed` 的**陣列長度**
       （**唯一真源**；不得由 `done` / `remaining` 推）⇒ 多輪下 `rounds > 1` 時由純函式回補
       「失敗 N · 跳過 M」。失敗 / 中斷輪不入累計（見上 `break` 分支）。 */
    skippedCount += Array.isArray(result.skipped) ? result.skipped.length : 0
    failedCount += Array.isArray(result.failed) ? result.failed.length : 0
    remaining = result.remaining === undefined || result.remaining === null ? null : Number(result.remaining)
    if (result.message) serverMessage = result.message
    importReviewProgress.value = `已處理 ${processed} · 剩餘 ${remaining === null ? '—' : remaining}`
    dataVersion.value += 1
    if (remaining === null || remaining <= 0) break
    if (Date.now() >= deadline) break
  }
  if (ok) {
    /* **F-1**：**累計**口徑（非末輪）；動詞隨 `options.decision`；服務端 `message` 與**真因累計**
       由純函式按規則處置（單輪原文自帶失敗/跳過 ⇒ 不重複報；多輪補回）。
       **F-2**：單行入口 ⇒ `remaining` 傳 `null`（**不附**「剩餘 N 條，可再次點擊續審」；
       **不填 0**）；整批入口 ⇒ 照舊傳真實 `remaining`。 */
    message = importReviewFeedbackText({
      decision: options && options.decision,
      count: processed,
      rounds,
      remaining: singleRow ? null : remaining,
      serverMessage,
      skippedCount,
      failedCount
    })
  }
  return { ok, message, remaining }
}

async function confirmImport() {
  const dialog = importDialog.value
  if (!dialog || importBusy.value) return
  const note = dialog.decision === persons.PERSON_IMPORT_STATUS_EXPORT.REJECTED ? importNote.value : ''
  importBusy.value = true
  try {
    /* 两个入口：按单行（`importId`）优先；否则按批次（`batchId`）。回包 `message` 原文上屏。 */
    const options = dialog.row
      ? { importId: String(dialog.row.id || ''), decision: dialog.decision, note }
      : { batchId: String((dialog.batch && dialog.batch.batchId) || ''), decision: dialog.decision, note }
    const outcome = await runImportReviewLoop(persons.reviewPersonImport, options)
    feedback.value = outcome.message
    importDialog.value = null
    /* **形態①**：審核循環結束 ⇒ **重新取行**（內存刷新）；**不**靠雲快照 / `dataVersion` 重讀舊數據。 */
    if (isLocalImportFace()) await refreshLocalImportRows()
    dataVersion.value += 1
  } finally {
    importBusy.value = false
  }
}

/* ============================================================================
   **印章導入待審行（批 3｜v1.55 §3.55.8 / §4.1.17；本单新增）**
   ----------------------------------------------------------------------------
   与上方「印人导入」区块**同屏、合并为一个区块**（人类 2026-10-10 拍定）：
   - 待审源 ＝ 服务层既有 `seals.listPendingSealImportsForAdmin(actor)`；
     采纳 / 驳回走服务层既有 `seals.reviewSealImport(actor, {...})`（**视图不重建业务逻辑**）。
   - **共用同一钩子值** `person-import-review` ⇒ `[data-admin-action]` **不新增取值**
     （仍恰 10 值 / 归并 9 类）。
   - 非管理员 ⇒ **不渲染**（条件渲染；不得 CSS 隐藏 / `disabled` 冒充）。
   - 驳回理由上限用服务层单点 `seals.MAX_SEAL_REVIEW_NOTE_LENGTH`。
   ============================================================================ */
const canReviewSealImports = computed(() => seals.canReviewSealImports(actor.value))
const sealImportResult = computed(() => {
  void dataVersion.value
  return seals.listPendingSealImportsForAdmin(actor.value)
})
const sealImportRows = computed(() =>
  isLocalImportFace() ? localImportRowsByFamily.value.seals : sealImportResult.value.ok ? sealImportResult.value.rows : []
)
const sealImportNotice = computed(() =>
  isLocalImportFace() ? '' : sealImportResult.value.ok ? '' : sealImportResult.value.message
)
/** 按批次（`batch_id`）分组（视图层分组；单批内逐条采纳仍保留，与印人导入同型）。 */
const sealImportBatches = computed(() => {
  const groups = new Map()
  sealImportRows.value.forEach((row) => {
    const key = String((row && row.batch_id) || '（無批次）')
    if (!groups.has(key)) groups.set(key, { key, batchId: String((row && row.batch_id) || ''), rows: [] })
    groups.get(key).rows.push(row)
  })
  return [...groups.values()]
})
/** 印章導入行外部来源 id（幂等键；零手机号）。 */
function sealImportSourceIdOf(row) {
  return String((row && row.source_seal_id) || '')
}
/** 印章導入行导入人展示名（服务层单点：`暱稱（uid 短碼）`，零手机号）。 */
function sealImportSubmitterOf(row) {
  return corrections.submitterLabelOf(seals.sealImportSubmitterId(row))
}
/** 印章導入行印名上屏（缺 ⇒ 模板回落「（未命名）」）。 */
function sealImportNameOf(row) {
  return String((row && row.seal_name) || '')
}
/** 印章導入行印面数（同屏读数；缺 ⇒ 0）。 */
function sealImportFaceCountOf(row) {
  return Array.isArray(row && row.faces) ? row.faces.length : 0
}

/** 印章导入二次确认状态（`null` ＝ 未打开）；粒度：按批次（`batch`）/ 按单行（`row`）。 */
const sealImportDialog = ref(null)
const sealImportNote = ref('')
const sealImportBusy = ref(false)

function askSealImport(target, decision) {
  sealImportNote.value = ''
  sealImportDialog.value = { batch: target.batch || null, row: target.row || null, decision }
}

function cancelSealImport() {
  sealImportDialog.value = null
}

const sealImportConfirmText = computed(() =>
  sealImportDialog.value && sealImportDialog.value.decision === seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED ? '確認採納' : '確認駁回'
)
const sealImportDialogTitle = computed(() => {
  if (!sealImportDialog.value) return ''
  const scope = sealImportDialog.value.row ? '單行' : '整批'
  return `${scope}${sealImportDialog.value.decision === seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'}`
})
const sealImportDialogMessage = computed(() => {
  if (!sealImportDialog.value) return ''
  const { batch, row, decision } = sealImportDialog.value
  const verb = decision === seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'
  const count = row ? 1 : batch ? batch.rows.length : 0
  const who = row ? sealImportSourceIdOf(row) : batch ? batch.key : ''
  return `這將對「${who}」的 ${count} 條印章外部導入行全部${verb}，此操作不可撤銷。`
})
/** 弹窗内按钮的 `data-action`（**只用 `data-action`**，不带 `data-admin-action`）。 */
const sealImportConfirmAction = computed(() => {
  if (!sealImportDialog.value) return ''
  return sealImportDialog.value.decision === seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED
    ? 'seal-import-confirm-accept'
    : 'seal-import-confirm-reject'
})
const SEAL_IMPORT_CANCEL_ACTION = 'seal-import-cancel'
/** 驳回理由上限（服务层单点 `MAX_SEAL_REVIEW_NOTE_LENGTH`；不在视图另立数值）。 */
const SEAL_IMPORT_NOTE_MAX = seals.MAX_SEAL_REVIEW_NOTE_LENGTH

async function confirmSealImport() {
  const dialog = sealImportDialog.value
  if (!dialog || sealImportBusy.value) return
  const note = dialog.decision === seals.SEAL_IMPORT_STATUS_EXPORT.REJECTED ? sealImportNote.value : ''
  sealImportBusy.value = true
  try {
    /* 服务层单点：按单行（`importId`）优先；否则按批次（`batchId`）。回包 `message` 原文上屏。 */
    const options = dialog.row
      ? { importId: String(dialog.row.id || ''), decision: dialog.decision, note }
      : { batchId: String((dialog.batch && dialog.batch.batchId) || ''), decision: dialog.decision, note }
    const outcome = await runImportReviewLoop(seals.reviewSealImport, options)
    feedback.value = outcome.message
    sealImportDialog.value = null
    /* **形態①**：審核循環結束 ⇒ **重新取行**（內存刷新）；**不**靠雲快照 / `dataVersion` 重讀舊數據。 */
    if (isLocalImportFace()) await refreshLocalImportRows()
    dataVersion.value += 1
  } finally {
    sealImportBusy.value = false
  }
}

/* ============================================================================
   **印谱導入待審行（第三類｜v1.62；本单新增）**
   ----------------------------------------------------------------------------
   在既有「待審導入批次」區塊內新增**第三塊**（前两块 ＝ 印人导入 / 印章导入），
   形态**逐项照搬既有两块**：
   - 待审源 ＝ 服务层既有 `items.listPendingItemImportsForAdmin(actor)`（已含「不静默显示 0」降级）；
     采纳 / 驳回走服务层既有 `items.reviewItemImport(actor, {...})`（**视图不重建业务逻辑**）。
   - **共用同一钩子值** `person-import-review` ⇒ `[data-admin-action]` **不新增取值**。
   - 非管理员 ⇒ **不渲染**（条件渲染；不得 CSS 隐藏 / `disabled` 冒充）。
   - **列面只展示正字段（繁体）**，**不展示 `*_chs` 副字段**。
   - 驳回理由上限用服务层单点 `items.MAX_ITEM_REVIEW_NOTE_LENGTH`。
   - **两态终态行仍能显示**：行渲染不假设 `PENDING`（`data-item-import-status` 标记当前状态），
     终态行照常上屏、置灰（`is-terminal` class），**不因终态而报错**。
   ============================================================================ */
const canReviewItemImports = computed(() => items.canReviewItemImports(actor.value))
const itemImportResult = computed(() => {
  void dataVersion.value
  return items.listPendingItemImportsForAdmin(actor.value)
})
const itemImportRows = computed(() =>
  isLocalImportFace() ? localImportRowsByFamily.value.items : itemImportResult.value.ok ? itemImportResult.value.rows : []
)
const itemImportNotice = computed(() =>
  isLocalImportFace() ? '' : itemImportResult.value.ok ? '' : itemImportResult.value.message
)
/** 按批次（`batch_id`）分组（视图层分组；单批内逐条采纳仍保留，与印人 / 印章导入同型）。 */
const itemImportBatches = computed(() => {
  const groups = new Map()
  itemImportRows.value.forEach((row) => {
    const key = String((row && row.batch_id) || '（無批次）')
    if (!groups.has(key)) groups.set(key, { key, batchId: String((row && row.batch_id) || ''), rows: [] })
    groups.get(key).rows.push(row)
  })
  return [...groups.values()]
})
/** 印谱導入行外部来源 id（幂等键；零手机号）。 */
function itemImportSourceIdOf(row) {
  return String((row && row.source_item_id) || '')
}
/** 印谱導入行导入人展示名（服务层单点：`暱稱（uid 短碼）`，零手机号）。 */
function itemImportSubmitterOf(row) {
  return corrections.submitterLabelOf(items.itemImportSubmitterId(row))
}
/** 印谱導入行题名上屏（**正字段 `title`**；缺 ⇒ 模板回落「（未命名）」）。 */
function itemImportTitleOf(row) {
  return String((row && row.title) || '')
}
/** 印谱導入行年代上屏（**正字段 `date_text`**；空 ⇒ 「—」）。 */
function itemImportDateTextOf(row) {
  const t = row && row.date_text
  return t === null || t === undefined || t === '' ? '—' : String(t)
}
/** 印谱導入行卷數上屏（**正字段 `volume_count`**；空 ⇒ 「—」）。 */
function itemImportVolumeCountOf(row) {
  const v = row && row.volume_count
  return v === null || v === undefined ? '—' : String(v)
}
/** 终态行（`ACCEPTED` / `REJECTED`）⇒ 置灰标记（**不因终态而报错**）。 */
function itemImportIsTerminal(row) {
  const status = String((row && row.status) || '')
  return status === items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED || status === items.ITEM_IMPORT_STATUS_EXPORT.REJECTED
}

/** 印谱导入二次确认状态（`null` ＝ 未打开）；粒度：按批次（`batch`）/ 按单行（`row`）。 */
const itemImportDialog = ref(null)
const itemImportNote = ref('')
const itemImportBusy = ref(false)

function askItemImport(target, decision) {
  itemImportNote.value = ''
  itemImportDialog.value = { batch: target.batch || null, row: target.row || null, decision }
}

function cancelItemImport() {
  itemImportDialog.value = null
}

const itemImportConfirmText = computed(() =>
  itemImportDialog.value && itemImportDialog.value.decision === items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED ? '確認採納' : '確認駁回'
)
const itemImportDialogTitle = computed(() => {
  if (!itemImportDialog.value) return ''
  const scope = itemImportDialog.value.row ? '單行' : '整批'
  return `${scope}${itemImportDialog.value.decision === items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'}`
})
const itemImportDialogMessage = computed(() => {
  if (!itemImportDialog.value) return ''
  const { batch, row, decision } = itemImportDialog.value
  const verb = decision === items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED ? '採納' : '駁回'
  const count = row ? 1 : batch ? batch.rows.length : 0
  const who = row ? itemImportSourceIdOf(row) : batch ? batch.key : ''
  return `這將對「${who}」的 ${count} 條印谱外部導入行全部${verb}，此操作不可撤銷。`
})
/** 弹窗内按钮的 `data-action`（**只用 `data-action`**，不带 `data-admin-action`）。 */
const itemImportConfirmAction = computed(() => {
  if (!itemImportDialog.value) return ''
  return itemImportDialog.value.decision === items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED
    ? 'item-import-confirm-accept'
    : 'item-import-confirm-reject'
})
const ITEM_IMPORT_CANCEL_ACTION = 'item-import-cancel'
/** 驳回理由上限（服务层单点 `MAX_ITEM_REVIEW_NOTE_LENGTH`；不在视图另立数值）。 */
const ITEM_IMPORT_NOTE_MAX = items.MAX_ITEM_REVIEW_NOTE_LENGTH

async function confirmItemImport() {
  const dialog = itemImportDialog.value
  if (!dialog || itemImportBusy.value) return
  const note = dialog.decision === items.ITEM_IMPORT_STATUS_EXPORT.REJECTED ? itemImportNote.value : ''
  itemImportBusy.value = true
  try {
    /* 服务层单点：按单行（`importId`）优先；否则按批次（`batchId`）。回包 `message` 原文上屏。 */
    const options = dialog.row
      ? { importId: String(dialog.row.id || ''), decision: dialog.decision, note }
      : { batchId: String((dialog.batch && dialog.batch.batchId) || ''), decision: dialog.decision, note }
    const outcome = await runImportReviewLoop(items.reviewItemImport, options)
    feedback.value = outcome.message
    itemImportDialog.value = null
    /* **形態①**：審核循環結束 ⇒ **重新取行**（內存刷新）；**不**靠雲快照 / `dataVersion` 重讀舊數據。 */
    if (isLocalImportFace()) await refreshLocalImportRows()
    dataVersion.value += 1
  } finally {
    itemImportBusy.value = false
  }
}

/* ============================================================================
   **勘误只读面（本单｜W-54）：由 `computed` 同步读本机镜像 ⇒ `ref` ＋ 异步云读**
   ----------------------------------------------------------------------------
   · 改前两处都是 `computed` 同步读**本机 localStorage 镜像** ⇒ 云端形态下别人提交的行、
     本人换设备后的行都读不到（在册缺口 W-54）；
   · 现在**挂载时异步取一次**（云行 ∪ 本机镜像），**审核后重取**（`dataVersion` 自增 ⇒ watcher）；
   · **加载中如实上屏**、**云读失败上屏可读降级文案** —— 两者都**不得显示「0 條 / 暫無」**；
   · 「可能還有更多」＝ 服务层按 `count === limit` 派生的 `maybeMore` ⇒ 上屏
     「已取 N 條（可能還有更多）」；**不新增任何 `data-admin-action` 取值**。
   ============================================================================ */

/** 我的提交（所有登录用户都能看到自己的记录；初始为空、挂载后覆盖）。 */
const rows = ref([])
/** 「我的提交」汇总（**仍是同一服务层函数** `summarizeCorrections`）。 */
const summary = computed(() => corrections.summarizeCorrections(rows.value))
/** 我的读数加载中（如实上屏；初值 `true` ⇒ 首屏不显示「暫無」空态）。 */
const myLoading = ref(true)
/** 我的读数降级文案（正常路径为空串；有值 ⇒ 模板上屏、**不渲染空态占位**）。 */
const myNotice = ref('')
/** 我的读数「可能還有更多」（服务层按 `count === limit` 派生）。 */
const myMaybeMore = ref(false)

/** 管理员：全部用户的待审勘误。服务层返回**结构化结果**（`{ok:true,rows}` /
 *  `{ok:false,reason,message}`）—— 这里按 `result.ok ? result.rows : []` 取数，
 *  并把 `message` 作为可读空态文案渲染（见模板 `data-correction-queue-notice`），**不静默**。 */
const pendingResult = ref({ ok: true, rows: [], count: 0, maybeMore: false })
/** 队列读数：拒绝时为空集（**不把「拒绝」渲染成「就是没有数据」**）。 */
const queue = computed(() => (pendingResult.value.ok ? pendingResult.value.rows : []))
/** 队列拒绝理由（正常路径为空串）；模板里作为可读文案展示，不做静默吞掉。 */
const queueNotice = computed(() => (pendingResult.value.ok ? '' : pendingResult.value.message))
/** 队列「可能還有更多」（服务层按 `count === limit` 派生）。 */
const queueMaybeMore = computed(() => pendingResult.value.ok && pendingResult.value.maybeMore === true)
/** 队列读数加载中（初值 `true` ⇒ 首屏不显示「當前沒有待審覈的勘誤」空态）。 */
const queueLoading = ref(true)

/* ----------------------------------------------------------------------------
   管理態三頁簽：**待審 / 已採納 / 已駁回**（裁 2026-11-15｜admin-correction-history）
   ----------------------------------------------------------------------------
   · 默认落「待審」⇒ 与改前**逐字一致**（同一个 `listPendingForAdmin` 默认值）；
   · 切页签 ⇒ 按对应 `status` **重新取数**（上限仍 `CORRECTION_ROWS_LIMIT`＝200）；
   · **先清空旧列表再加载**：绝不把上个页签的行接着展示（避免串数据）；
   · 普通用户面零变化（页签只在 `canReview` 区块内渲染）。
   -------------------------------------------------------------------------- */
const queueTabs = Object.freeze([
  { value: corrections.CORRECTION_STATUS.PENDING, label: '待審' },
  { value: corrections.CORRECTION_STATUS.ACCEPTED, label: '已採納' },
  { value: corrections.CORRECTION_STATUS.REJECTED, label: '已駁回' }
])
/** 当前队列页签（默认「待審」）。 */
const queueStatus = ref(corrections.CORRECTION_STATUS.PENDING)
/** 当前页签是否「待審」（只有待審面渲染动作按钮与批次分组）。 */
const isPendingTab = computed(() => queueStatus.value === corrections.CORRECTION_STATUS.PENDING)
/** 当前页签的上屏名（加载 / 空态文案用）。 */
const queueStatusLabel = computed(() => {
  const hit = queueTabs.find((tab) => tab.value === queueStatus.value)
  return hit ? hit.label : '待審'
})
/** 「僅看我審的」：纯前端按 `reviewer_id === 当前 uid` 过滤，**默认关**。 */
const onlyMineReviewed = ref(false)
/** 当前登录 uid（用于上面的纯前端过滤）。 */
const myUid = computed(() => String((actor.value && actor.value.id) || ''))
/** 页签读数（未开开关 ⇒ 原样；开了 ⇒ 仅 reviewer_id 命中的行）。 */
const queueRows = computed(() => {
  const list = queue.value
  /* 待審面不受该开关影响（待審行没有 `reviewer_id`，过滤会误清空）。 */
  if (isPendingTab.value || !onlyMineReviewed.value) return list
  const uid = myUid.value
  if (!uid) return []
  return list.filter((row) => String(row.reviewer_id || row.reviewerId || '') === uid)
})
/** 队列取数序号（切页签 ⇒ 自增；迟到回包按序号丢弃，绝不写进新页签）。 */
let queueSeq = 0

/* ----------------------------------------------------------------------------
   按提交单（batch）分组 + 组级批量审核（R-B3 / R-B4 / R-B7）
   ----------------------------------------------------------------------------
   分组口径**只在服务层**（`listPendingBatchesForAdmin`）；视图层不另写第二套。
   组级按钮 `data-admin-action` **复用** `correction-accept` / `correction-reject`
   ⇒ `[data-admin-action]` 取值集合不变；另加 `data-action` / `data-correction-batch` 区分。
   -------------------------------------------------------------------------- */
const batchResult = ref({ ok: true, batches: [] })
/** 待审提交单（拒绝 ⇒ 空集，**不把「拒绝」渲染成「就是没有数据」**）。 */
const batches = computed(() => (batchResult.value.ok ? batchResult.value.batches : []))
/** 待审条数合计（用于标题读数）。 */
const batchRowCount = computed(() => batches.value.reduce((sum, batch) => sum + batch.count, 0))

/**
 * **重新取「我的提交 ＋ 待审队列 ＋ 待审批次」**（异步云读 ∪ 本机镜像）。
 * 三者并行；任一失败**如实上屏**（结构化失败 ＋ 可读文案，**不静默、不以空集冒充**）。
 * 批次分组**复用同一次待审读数**（服务层第 2 参）⇒ 管理员面只发一次云读。
 *
 * **重入防护（在飞合并）**：已有一轮在飞 ⇒ 直接复用同一个 promise（不并发发两轮云读）；
 * 只有当前无在飞时才起新轮，结束时清空指针让下一轮正常发起。
 */
/** 在飞的那一轮重取（`null` ＝ 无在飞）。 */
let refreshCorrectionInFlight = null

function refreshCorrectionReads() {
  if (refreshCorrectionInFlight) return refreshCorrectionInFlight
  refreshCorrectionInFlight = runCorrectionReads().finally(() => {
    refreshCorrectionInFlight = null
  })
  return refreshCorrectionInFlight
}

async function runCorrectionReads() {
  myLoading.value = true
  queueLoading.value = true
  /* 本轮所取的页签状态 ＋ 序号（切页签会让序号自增 ⇒ 本轮队列回包按序号判定是否仍有效）。 */
  const status = queueStatus.value
  const seq = ++queueSeq
  try {
    const [mine, pending] = await Promise.all([
      corrections
        .listMyCorrections()
        .catch((error) => ({
          ok: false,
          reason: 'STORAGE_UNAVAILABLE',
          message: `讀取我的勘誤記錄失敗：${(error && error.message) || '未知錯誤'}`,
          rows: rows.value
        })),
      corrections
        .listPendingForAdmin(actor.value, status)
        .catch((error) => ({ ok: false, reason: 'STORAGE_UNAVAILABLE', message: `讀取待審勘誤失敗：${(error && error.message) || '未知錯誤'}` }))
    ])
    /* 我的提交：成功 ⇒ 服务层已合并「云行 ∪ 本机镜像」；失败 ⇒ 服务层随行回本机镜像 ＋ 降级文案。 */
    rows.value = Array.isArray(mine && mine.rows) ? mine.rows : []
    myMaybeMore.value = !!(mine && mine.ok && mine.maybeMore === true)
    myNotice.value = mine && mine.ok ? '' : (mine && mine.message) || '讀取我的勘誤記錄失敗。'
    /* 队列回包：切换过页签（序号已变）⇒ **丢弃本轮队列结果**，由新页签自己那一轮上屏。 */
    if (seq !== queueSeq) return
    pendingResult.value =
      pending && typeof pending === 'object'
        ? pending
        : { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '讀取待審勘誤回傳形狀不可辨識。' }
    /* 分组口径**只在服务层**：复用同一次待审读数（不另开第二条读路径）；已审页签无批次分组。 */
    batchResult.value = !isPendingTab.value
      ? { ok: true, batches: [] }
      : await corrections
          .listPendingBatchesForAdmin(actor.value, pendingResult.value)
          .catch(() => ({ ok: false, reason: 'STORAGE_UNAVAILABLE', message: '讀取待審勘誤分組失敗。' }))
  } catch (error) {
    /* 兜底（**不外抛、不静默**）：任何未预期异常都要有可读文案。 */
    if (!myNotice.value) myNotice.value = `讀取勘誤記錄失敗：${(error && error.message) || '未知錯誤'}`
    if (seq === queueSeq && pendingResult.value.ok) {
      pendingResult.value = { ok: false, reason: 'STORAGE_UNAVAILABLE', message: `讀取待審勘誤失敗：${(error && error.message) || '未知錯誤'}` }
      batchResult.value = pendingResult.value
    }
  } finally {
    myLoading.value = false
    if (seq === queueSeq) queueLoading.value = false
    /* 受控诊断面：本轮 `listMyCorrections` / `listPendingForAdmin` 的里程碑已落缓冲 ⇒
       此刻 +1 让面板重读（无定时器、无请求）。 */
    diagTick.value += 1
  }
}

/**
 * **仅重取队列**（切页签专用）：先把旧列表清空、亮起加载态，再按新页签的 `status` 取数 ——
 * 保证「上一个页签的行」**一刻都不停留**在新页签上（不串数据）。
 * 我的提交（`rows`）不动：切页签与「我的勘誤」无关，不重发那条读。
 */
async function loadQueueOnly() {
  const status = queueStatus.value
  const seq = ++queueSeq
  queueLoading.value = true
  try {
    const pending = await corrections.listPendingForAdmin(actor.value, status).catch((error) => ({
      ok: false,
      reason: 'STORAGE_UNAVAILABLE',
      message: `讀取${queueStatusLabel.value}勘誤失敗：${(error && error.message) || '未知錯誤'}`
    }))
    if (seq !== queueSeq) return /* 迟到的旧页签回包 ⇒ 丢弃 */
    pendingResult.value =
      pending && typeof pending === 'object'
        ? pending
        : { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '讀取勘誤回傳形狀不可辨識。' }
    batchResult.value = !isPendingTab.value
      ? { ok: true, batches: [] }
      : await corrections
          .listPendingBatchesForAdmin(actor.value, pendingResult.value)
          .catch(() => ({ ok: false, reason: 'STORAGE_UNAVAILABLE', message: '讀取待審勘誤分組失敗。' }))
  } finally {
    if (seq === queueSeq) queueLoading.value = false
    diagTick.value += 1
  }
}

/** 切页签：**先清空旧列表**（不接着展示上个页签的数据）再按新 `status` 重新取数。 */
function switchQueueStatus(status) {
  if (status === queueStatus.value) return
  queueStatus.value = status
  pendingResult.value = { ok: true, rows: [], count: 0, maybeMore: false }
  batchResult.value = { ok: true, batches: [] }
  queueLoading.value = true
  void loadQueueOnly()
}

/* **审核后重取**：任何一次审核 / 提交把 `dataVersion` 自增 ⇒ 重读云端 ＋ 本机镜像
   （与改前 `computed` 依赖 `dataVersion` 的语义对齐，只是从同步读改成异步取）。 */
watch(dataVersion, () => {
  void refreshCorrectionReads()
})

/** 批量审核的二次确认状态（`null` ＝ 未打开）。 */
const batchDialog = ref(null)
/** 批量驳回的可选理由（≤200 字；默认空 ⇒ 不落 `review_note`）。 */
const batchNote = ref('')
const batchBusy = ref(false)

function askBatch(batch, decision) {
  batchNote.value = ''
  batchDialog.value = { batch, decision }
}

function cancelBatch() {
  batchDialog.value = null
}

const batchConfirmText = computed(() =>
  batchDialog.value && batchDialog.value.decision === corrections.CORRECTION_STATUS.ACCEPTED ? '確認採納' : '確認駁回'
)
const batchDialogTitle = computed(() => {
  if (!batchDialog.value) return ''
  return batchDialog.value.decision === corrections.CORRECTION_STATUS.ACCEPTED ? '全部採納' : '全部駁回'
})
const batchDialogMessage = computed(() => {
  if (!batchDialog.value) return ''
  const { batch, decision } = batchDialog.value
  const verb = decision === corrections.CORRECTION_STATUS.ACCEPTED ? '採納' : '駁回'
  return `這將對「${batch.submitterLabel}」本次提交的 ${batch.count} 條勘誤全部${verb}，此操作不可撤銷。`
})
/** 弹窗内按钮的 `data-action`（**只用 `data-action`**，不带 `data-admin-action`）。 */
const batchConfirmAction = computed(() => {
  if (!batchDialog.value) return ''
  return batchDialog.value.decision === corrections.CORRECTION_STATUS.ACCEPTED
    ? 'correction-batch-confirm-accept'
    : 'correction-batch-confirm-reject'
})
const BATCH_CANCEL_ACTION = 'correction-batch-cancel'

async function confirmBatch() {
  const dialog = batchDialog.value
  if (!dialog || batchBusy.value) return
  const note = dialog.decision === corrections.CORRECTION_STATUS.REJECTED ? batchNote.value : ''
  batchBusy.value = true
  try {
    /* V3：登录令牌写面门（必要时**静默补签**）由服务层单点承担 ⇒ 本页**直接批量审核**、零弹窗。 */
    const result = await corrections.reviewBatch(
      actor.value,
      dialog.batch.rows.map((row) => row.id),
      dialog.decision,
      note
    )
    /* **驳回结果如实上屏（本单）**：不用服务层合并文案，改按**三数实报**——
       `成功 N 條（採納 a / 駁回 b）· 失敗 M 條`，M>0 ⇒ 附**首条失败文案**。 */
    feedback.value = formatReviewFeedback(reviewTallyOf(result, dialog.decision))
    batchDialog.value = null
    /* **审核后重取**：由 `dataVersion` 自增改为**直接 await**（读完才放 `batchBusy`）⇒
       按钮回到可点时读数已更新（在飞合并防并发两轮云读）。 */
    await refreshCorrectionReads()
  } finally {
    batchBusy.value = false
  }
}

const reward = points.CORRECTION_REWARD

/* ============================================================================
   **显示标签「每行只算一次」（本单｜主线程卡死修复）**
   ----------------------------------------------------------------------------
   改前：模板每渲染一格就同步调 `seals.getSealById()`（内部 `listSeals()` 装配**全部**印章）、
   `faceLabelOfRow` / `valueLabelOf` / `submitterOf`（各自全量读镜像）⇒ 32 行 × 两处表格
   ≈ 60+ 次重型装配；实测单次 `getSealById()` = 13.0 s（79 印 / 2,370 面镜像）⇒ 页面卡死。
   现在：**一次数据变化只算一遍**（`computed`），模板内只做 `Map` 查表（O(1)）；
   查不到才回落原计算函数（正常路径不走，保证不出现错字）。
   依赖面：`rows`（我的提交）＋ `batches`（待审批次内行）—— 二者只由
   `refreshCorrectionReads` 覆盖 ⇒ 每次审核后自动重算一次。
   ============================================================================ */

/** 待渲染的全部勘误行（我的提交 ＋ 待审批次内行）——显示标签的唯一计算源。 */
const labeledRows = computed(() => [...rows.value, ...batches.value.flatMap((batch) => batch.rows)])

/** 印章显示名表（`sealId → 采纳值 / 原始印文 /「佚名」`；服务层单点 `resolveSealDisplayName`）。 */
const sealLabelMap = computed(() => {
  const map = new Map()
  const need = new Set()
  batches.value.forEach((batch) => need.add(batch.sealId))
  labeledRows.value.forEach((row) => need.add(sealKeyOf(row)))
  if (need.size === 0) return map
  /* 印章视图模型**只装配一次**（`listSeals()` 恰一次），再逐印取显示名。 */
  const views = new Map()
  seals.listSeals().forEach((seal) => views.set(seal.stamp_id, seal))
  need.forEach((id) => {
    const view = id ? views.get(id) : null
    map.set(id, view ? corrections.resolveSealDisplayName(view) : '未知印章')
  })
  return map
})

/** 逐行标签表（印面归属 / 提交值 / 提交人；键＝行 id）。 */
const rowLabelMap = computed(() => {
  const face = new Map()
  const value = new Map()
  const submitter = new Map()
  labeledRows.value.forEach((row) => {
    face.set(row.id, seals.faceLabelOf(faceIdOfRow(row), sealKeyOf(row)))
    value.set(row.id, computeValueLabel(row))
    submitter.set(row.id, corrections.submitterLabelOf(row.user_id || row.userId))
  })
  return { face, value, submitter }
})

function sealLabel(sealId) {
  const cached = sealLabelMap.value.get(sealId)
  if (cached !== undefined) return cached
  const seal = sealId ? seals.getSealById(sealId) : null /* 兜底（正常路径不走） */
  return seal ? corrections.resolveSealDisplayName(seal) : '未知印章'
}

function sealKeyOf(row) {
  /* IMAGE 行（云端权威行）可能只带 `seal_id` ⇒ 一并兜底；字段型行行为逐字不变。 */
  return row.sealId || row.stamp_id || row.seal_id || ''
}

/** 印面归属：字段型行 `faceId`；IMAGE 行（云端）可能为 `face_id`。 */
function faceIdOfRow(row) {
  return row.faceId || row.face_id || ''
}

/** 勘误挂在印面上：列出所属印面，旧数据（无 faceId）按主印面标注。 */
function faceLabelOfRow(row) {
  const cached = rowLabelMap.value.face.get(row.id)
  return cached !== undefined ? cached : seals.faceLabelOf(faceIdOfRow(row), sealKeyOf(row))
}

/** 屬性列：IMAGE 行显示动作标签（「影像勘誤 · 刪除」／「影像勘誤 · 替換」），字段型行逐字不变。
 *  字段型行显示名**单点收口**：现行 `MARKABLE_FIELDS` label 优先（库中旧行的 `field_label`
 *  可能仍是改名前的字面 ⇒ 不改写库、但上屏取现行名）⇒ 再兜底行内 `field_label` ⇒ 再兜底 `field`。 */
function attributeLabelOf(row) {
  return corrections.isImageCorrectionRow(row)
    ? corrections.imageCorrectionLabelOf(row)
    : corrections.markableLabelOf(row)
}

/** 提交值列是否为 IMAGE 行（模板据此改渲染目标影像编号 ＋ 备注）。 */
function isImageCorrectionRow(row) {
  return corrections.isImageCorrectionRow(row)
}

/** 目标影像读数（IMAGE 行专用；上屏读数单点在服务层）。 */
function imageTargetOf(row) {
  return corrections.imageCorrectionTargetOf(row)
}

/** 备注（IMAGE 行专用；空串 ⇒ 不渲染）。 */
function imageNoteOf(row) {
  return corrections.imageCorrectionNoteOf(row)
}

function statusClass(status) {
  if (status === corrections.CORRECTION_STATUS.ACCEPTED) return 'chip--adopted'
  if (status === corrections.CORRECTION_STATUS.REJECTED) return 'chip--rejected'
  return 'chip--pending'
}

/**
 * **审核人上屏（已审行）**：`reviewer_id` 是不透明 uid ⇒ 走**既有单点** `submitterLabelOf`
 * （`暱稱（uid 短碼）`，查无账号仍给短碼，**不显示手机号**）；无审核人 ⇒ `—`。
 * 复用同一格式化单点 ⇒ 不另立第二套 uid → 展示名映射。
 */
function reviewerOf(row) {
  const id = String((row && (row.reviewer_id || row.reviewerId)) || '')
  return id ? corrections.submitterLabelOf(id) : '—'
}

function submitterOf(row) {
  const cached = rowLabelMap.value.submitter.get(row.id)
  /* **上屏不显示他人手机号**（人类口径 ④）：一律用服务层单点 `submitterLabelOf` ⇒
     `暱稱（uid 短碼）`；**不得**再拼 `user.phone`。 */
  return cached !== undefined ? cached : corrections.submitterLabelOf(row.user_id || row.userId)
}

/**
 * **提交值上屏（原始计算）**：`author` 自 person-model §4.2 起为**引用型**（值是 `author_person_id`）
 * ⇒ 经**显示名单点链**（`corrections.resolveAuthorDisplayName`：引用命中 ⇒ 印人名 →
 * 未命中 ⇒ 旧文本 →「佚名」）渲染为印人名，便于审核人判读；其余字段原样。
 * 历史行（值为旧自由文本）经同一链回落到原文本，不被吞掉。
 * 注：**只在 `rowLabelMap` 装配时被调用一次**；模板走下面的查表版 `valueLabelOf`。
 */
function computeValueLabel(row) {
  const value = row && row.value !== undefined && row.value !== null ? String(row.value) : ''
  if (row && row.field === 'author') {
    return corrections.resolveAuthorDisplayName({ author_person_id: value, author: value })
  }
  return value
}

/**
 * **提交值上屏（模板调用）**：优先 `rowLabelMap` O(1) 查表（一次数据变化只算一遍）；
 * 查不到（表外行 / 表尚未装配）才回落 `computeValueLabel` 逐行计算，**不出现错字**。
 */
function valueLabelOf(row) {
  const cached = rowLabelMap.value.value.get(row.id)
  return cached !== undefined ? cached : computeValueLabel(row)
}

/* ============================================================================
   **审核反馈三数实报（本单｜驳回失败如实上屏）**
   ----------------------------------------------------------------------------
   不再单显示服务层合并文案，一律上屏「成功 N 條（採納 a / 駁回 b）· 失敗 M 條」；
   M>0 时**附首条失败文案**（`failed[0].message`，缺则 `reason`）⇒ 失败不被合并句吞掉。
   ============================================================================ */

/** 从审核回包派生三数 ＋ 失败列表（键面服务层冻结：批量 `decided`/`failed`；单条 `ok`/`message`）。 */
function reviewTallyOf(result, decision) {
  if (result && result.decided && Array.isArray(result.failed)) {
    const accepted = Number(result.decided.accepted) || 0
    const rejected = Number(result.decided.rejected) || 0
    return { success: accepted + rejected, accepted, rejected, failed: result.failed }
  }
  /* 单条（`review`）：成功 ⇒ 按所作决定记 1 條；失败 ⇒ 计 1 條失败并带上原文案。 */
  const ok = !!(result && result.ok)
  const accepted = ok && decision === corrections.CORRECTION_STATUS.ACCEPTED ? 1 : 0
  return {
    success: ok ? 1 : 0,
    accepted,
    rejected: ok ? 1 - accepted : 0,
    failed: ok
      ? []
      : [{ id: '', reason: (result && result.reason) || 'ERROR', message: (result && result.message) || '審覈失敗' }]
  }
}

/** 统一反馈拼装：`成功 N 條（採納 a / 駁回 b）· 失敗 M 條` ＋（M>0）首条失败文案。 */
function formatReviewFeedback(tally) {
  let text = `成功 ${tally.success} 條（採納 ${tally.accepted} / 駁回 ${tally.rejected}）· 失敗 ${tally.failed.length} 條`
  if (tally.failed.length > 0) {
    const first = tally.failed[0] || {}
    text += `；首條失敗：${first.message || first.reason || '未知錯誤'}`
  }
  return text
}

/** 跑一次审核；反馈按**三数实报**（见上），结果原样回传供调用方判断。
 *  **IMAGE 行（§3.77）**：显式声明走影像勘誤审核路径；采纳后把服务端 additive 回包
 *  `image_action` 的读数接在三数实报之后上屏（无该键 ⇒ 不接、不编造）。 */
async function runReview(row, decision) {
  const result = await corrections.review(actor.value, row.id, decision, '', {
    image: corrections.isImageCorrectionRow(row)
  })
  const readout = corrections.imageCorrectionReadoutOf(result && result.image_action)
  feedback.value = formatReviewFeedback(reviewTallyOf(result, decision)) + (readout ? `；${readout}` : '')
  dataVersion.value += 1
  return result
}

/**
 * 采纳 / 驳回（单条）：V3 起**直接调** —— 登录令牌写面门在服务层单点承担
 * 「无令牌 ⇒ 静默补签」，**零弹窗、不需要第二个码**；dev / 離線形态亦零行为变化。
 */
async function decide(row, decision) {
  await runReview(row, decision)
}

/* ============================================================================
   **撤销采纳（本单｜管理员 · 「我的提交」内）**
   ----------------------------------------------------------------------------
   · 触发面**极窄**：仅「我的提交」里 `status === ACCEPTED` 且当前账号为**管理员**的行
     才渲染「撤銷採納」按钮（`v-if` 双条件 ⇒ 非管理员 / 非已采纳行 **DOM 零命中**）；
   · 二次确认复用 `ConfirmDialog`（显式、可取消、默认不通过）＋ **可选理由**（≤200 字）；
   · 钩子：按钮 `data-action="correction-revoke"`；弹窗 `correction-revoke-confirm` /
     `correction-revoke-cancel` —— **只用 `data-action`，不新增 `[data-admin-action]` 取值**；
   · 成功 ⇒ **重取读面** ＋ 上屏「已撤銷採納…」；失败 ⇒ **如实上屏原因**（reason ＋ 原文案）。
   ============================================================================ */

/** 撤销二次确认状态（`null` ＝ 未打开）。 */
const revokeDialog = ref(null)
/** 撤销的可选理由（≤200 字；默认空 ⇒ 云端不落 `revoke_note`）。 */
const revokeNote = ref('')
/** 撤销在飞（防重入；二次点击直接返回）。 */
const revokeBusy = ref(false)
const REVOKE_DIALOG_TITLE = '撤銷採納'
const REVOKE_CONFIRM_TEXT = '確認撤銷'
/** 弹窗内按钮的 `data-action`（**只用 `data-action`**，不带 `data-admin-action`）。 */
const REVOKE_CONFIRM_ACTION = 'correction-revoke-confirm'
const REVOKE_CANCEL_ACTION = 'correction-revoke-cancel'

function askRevoke(row) {
  revokeNote.value = ''
  revokeDialog.value = { row }
}

function cancelRevoke() {
  if (revokeBusy.value) return
  revokeDialog.value = null
}

const revokeDialogMessage = computed(() => {
  const row = revokeDialog.value && revokeDialog.value.row
  if (!row) return ''
  /* IMAGE 行（§3.77.4 撤销面）：只改状态与 `revoked` 审计标记，不回滚影像面。 */
  if (corrections.isImageCorrectionRow(row)) {
    return (
      `這將把該條「${corrections.imageCorrectionLabelOf(row)}」（${corrections.imageCorrectionTargetOf(row)}）` +
      '的已採納狀態撤銷為「駁回」；不重建影像行、不恢復物件、不回退印面指向。' +
      `已發放的 ${reward} 金獎勵不扣回。`
    )
  }
  /* 字段型行同 `attributeLabelOf` 收口：显示名走服务层单点（现行名优先）。 */
  const label = corrections.markableLabelOf(row)
  const faceLabel = faceLabelOfRow(row)
  return (
    `這將把「${faceLabel}·${label}」的已採納狀態撤銷為「駁回」，展示值不再計入該勘誤` +
    `（撤銷為終態，之後不可再重新採納）。已發放的 ${reward} 金獎勵不扣回。`
  )
})

/** 执行撤销：成功 ⇒ 重取读面 ＋ 上屏「已撤銷採納…」；失败 ⇒ 如实上屏原因。 */
async function confirmRevoke() {
  const dialog = revokeDialog.value
  if (!dialog || revokeBusy.value) return
  revokeBusy.value = true
  try {
    const result = await corrections.revokeAcceptance(actor.value, dialog.row.id, revokeNote.value)
    revokeDialog.value = null
    if (result && result.ok) {
      feedback.value = result.message || '已撤銷採納該勘誤。'
      /* **成功后重取读面**（在飞合并 ⇒ 不会并发两轮云读）。 */
      await refreshCorrectionReads()
    } else {
      feedback.value = `撤銷失敗（${(result && result.reason) || 'ERROR'}）：${(result && result.message) || '未知原因'}`
    }
  } catch (error) {
    /* 未预期异常（传输层）⇒ 按工程口径如实上屏 `STORAGE_UNAVAILABLE`，不伪装成别的 reason。 */
    revokeDialog.value = null
    feedback.value = `撤銷失敗（STORAGE_UNAVAILABLE）：${(error && error.message) || '未知錯誤'}`
  } finally {
    revokeBusy.value = false
  }
}

/* ============================================================================
   **來自斐萃的待審變更（本單新增｜任務 C）**
   ----------------------------------------------------------------------------
   - 审阅口**复用本页**（Kevin 裁定：不新建 `/admin/sync` 路由）；服务层单点
     `services/sync.js`（op 名 / 载荷键面 / 深链解析 / admin 渲染门全在那边）。
   - **仅管理员渲染**：`canSyncReview` 取 `sync.canReviewSync()`（判权单点 ＝
     `data/session.js::isAdmin`）⇒ 非管理员 `v-if` 恒 false ⇒ **DOM 零命中**、
     **零取行请求**（不以 CSS 隐藏冒充）。
   - **逐项**：每行自己的【通過並寫入】/【駁回】；**不提供全选一键通过**
     （Kevin 红线：可批量列出、不许批量直通）。
   - **两步失败即停**：`approveAndApply` ＝ `approveQueue` → `applyUp`，任一步失败
     ⇒ 结构化 `reason` 上屏 ＋ **本地状态逐字不变**（`sync.nextSyncRow` 失败返回原行）。
   - **深链**：`?from=feicui&entity=<复数形全量八值>&key=<业务键>` 进页即定位
     （目标行排到首位 ＋ 高亮；其它行仍在 ⇒ 过滤 / 高亮两种读法都成立）。
   ============================================================================ */

/** 审阅段渲染门（服务层单点；非管理员 ⇒ 恒 false）。 */
const canSyncReview = computed(() => sync.canReviewSync())

/** 待审行（来自 `sync.listToXiai`；**仅内存**，刷新即重取）。 */
const syncRows = ref([])
/** 取行中（上屏「正在取回…」）。 */
const syncLoading = ref(false)
/** 取行 / 深链定位提示。 */
const syncNotice = ref('')
/** 动作反馈（通过并写入 / 驳回的成功与失败都走这里，**失败带 reason**）。 */
const syncFeedback = ref('')
/** 在飞行的 `queue_id`（防重入；空串 ⇒ 无在飞）。 */
const syncBusyKey = ref('')
/** 深链定位目标（`{from, entity, key}`；无深链 ⇒ `null`）。 */
const syncTarget = ref(null)
/** 「僅顯示待審」开关（**默认开** ⇒ 表只列 `PENDING`；关 ⇒ 列出全部行）。 */
const syncPendingOnly = ref(true)
/** 行分流（服务层纯函数 `sync.partitionSyncRows`；只读派生，**不改 `syncRows`**）。 */
const syncPartition = computed(() => sync.partitionSyncRows(syncRows.value))
/** 上屏行（开 ⇒ 只列待审；关 ⇒ 全部，保序同原数组）。 */
const syncVisibleRows = computed(() => (syncPendingOnly.value ? syncPartition.value.pending : syncRows.value))
/** 「另有 N 條已處理」的 N（开关关时不上屏 —— 关时全部已在表内，「另有」不成立）。 */
const syncSettledCount = computed(() => syncPartition.value.settled.length)

/** 操作列文案（`create` / `update`；未知值原样上屏，**不猜**）。 */
const SYNC_OP_LABELS = Object.freeze({ create: '新建', update: '更新' })
/** 状态列文案（云队列六态 ＋ 未入队空态）。 */
const SYNC_STATUS_LABELS = Object.freeze({
  PENDING: '待審',
  APPROVED: '已通過（待寫入）',
  REJECTED: '已駁回',
  APPLIED: '已寫入',
  FAILED: '失敗',
  CONFLICT: '衝突'
})

function syncOpLabel(op) {
  const key = String(op === undefined || op === null ? '' : op).trim()
  return key === '' ? '—' : SYNC_OP_LABELS[key] || key
}

function syncStatusLabel(status) {
  const key = String(status === undefined || status === null ? '' : status).trim()
  if (key === '') return '未入隊'
  return SYNC_STATUS_LABELS[key] || key
}

/** 该行是否命中深链目标（实体 ＋ 业务键；业务键同时比差异项 `key` 与队列 `subject_id`）。 */
function isSyncTarget(row) {
  const target = syncTarget.value
  if (!target || !row) return false
  if (row.entity !== target.entity) return false
  return row.key === target.key || row.subject_id === target.key
}

/** 清除深链定位（显示全部；**不改任何数据**）。 */
function clearSyncTarget() {
  syncTarget.value = null
  void refreshSyncRows()
}

/**
 * 解析深链（服务层单点 `sync.parseSyncDeepLink`）。
 * 不是斐萃深链 ⇒ 静默清目标（普通进页零提示）；是深链但参数不合 ⇒ 结构化原因上屏。
 */
function applySyncDeepLink(query) {
  const parsed = sync.parseSyncDeepLink(query)
  if (parsed.ok === true) {
    syncTarget.value = parsed.item
    return parsed
  }
  syncTarget.value = null
  if (parsed.reason !== 'NO_DEEP_LINK') {
    syncFeedback.value = `斐萃深鏈解析失敗（${parsed.reason}）：${parsed.msg}`
  }
  return parsed
}

/**
 * 取回「來自斐萃的待審變更」（只读；**非管理员零请求**）。
 * 成功 ⇒ 行落位 ＋ 深链目标行排首位；失败 ⇒ **不以空集冒充**，结构化 `reason` 上屏。
 */
async function refreshSyncRows() {
  if (!canSyncReview.value) {
    syncRows.value = []
    syncNotice.value = ''
    return
  }
  syncLoading.value = true
  try {
    const target = syncTarget.value
    const result = await sync.listToXiai(target ? { entity: target.entity } : {})
    if (result.ok !== true) {
      syncRows.value = []
      syncNotice.value = `取回失敗（${result.reason}）：${result.msg}`
      return
    }
    const items = result.item && Array.isArray(result.item.items) ? result.item.items : []
    /* 深链定位：目标行排到首位（**不丢其它行** ⇒ 过滤与高亮两种读法都成立）。 */
    const located = target ? items.filter((row) => isSyncTarget(row)) : []
    const rest = target ? items.filter((row) => !isSyncTarget(row)) : items
    syncRows.value = located.concat(rest)
    syncNotice.value = target
      ? `已定位斐萃深鏈：${target.entity} ／ ${target.key}（共 ${items.length} 條）`
      : result.msg
  } finally {
    syncLoading.value = false
  }
}

/** 【通過並寫入】：逐项两步（`approveQueue` → `applyUp`）；任一步失败即停并上屏 reason。 */
async function approveSyncRow(row) {
  const id = String((row && row.queue_id) || '')
  if (id === '' || syncBusyKey.value !== '') return
  syncBusyKey.value = id
  syncFeedback.value = ''
  try {
    /* `currentStatus` 带上本行读数 ⇒ 服务端回 `CONFLICT` 且该项其实已写入时判**幂等成功**。 */
    const result = await sync.approveAndApply(id, { currentStatus: row.status })
    if (result.ok === true) {
      /* 本地状态先按纯函数推进（幂等回包 `item.status='APPLIED'` ⇒ 该行落到 `APPLIED`），
         再整表刷新（服务端回读才是最终真源）。 */
      syncRows.value = syncRows.value.map((item) => (item.queue_id === id ? sync.nextSyncRow(item, result) : item))
      /* 幂等回包**不是失败**：单独上屏幂等文案（不带 `未寫入` / `reason`）。 */
      syncFeedback.value =
        result.item && result.item.idempotent === true ? '該項已寫入（無需重複操作）' : `已通過並寫入：${result.msg}`
      await refreshSyncRows()
      return
    }
    /* 失败即停：**本地状态逐字不变**（`nextSyncRow` 对失败返回原行）＋ 结构化 reason 上屏。 */
    syncRows.value = syncRows.value.map((item) => (item.queue_id === id ? sync.nextSyncRow(item, result) : item))
    syncFeedback.value = `未寫入（${result.reason}）：${result.msg}`
  } catch (error) {
    syncFeedback.value = `未寫入（STORAGE_UNAVAILABLE）：${(error && error.message) || '未知錯誤'}`
  } finally {
    syncBusyKey.value = ''
  }
}

/** 【駁回】：逐项单步（`rejectQueue`）；成功刷新、失败上屏 reason（本地状态不动）。 */
async function rejectSyncRow(row) {
  const id = String((row && row.queue_id) || '')
  if (id === '' || syncBusyKey.value !== '') return
  syncBusyKey.value = id
  syncFeedback.value = ''
  try {
    const result = await sync.reject(id)
    if (result.ok === true) {
      syncRows.value = syncRows.value.map((item) => (item.queue_id === id ? sync.nextSyncRow(item, result) : item))
      syncFeedback.value = `已駁回：${result.msg}`
      await refreshSyncRows()
      return
    }
    syncFeedback.value = `駁回失敗（${result.reason}）：${result.msg}`
  } catch (error) {
    syncFeedback.value = `駁回失敗（STORAGE_UNAVAILABLE）：${(error && error.message) || '未知錯誤'}`
  } finally {
    syncBusyKey.value = ''
  }
}

/* 深链 ＋ 首次取行（`immediate` ⇒ 进页即定位；query 变化重跑。非管理员 ⇒ 零请求）。 */
watch(
  () => [route.query.from, route.query.entity, route.query.key],
  () => {
    applySyncDeepLink(route.query)
    void refreshSyncRows()
  },
  { immediate: true }
)

/* **角色是异步到位的**（`services/roles.js::fetchMyRole` 走云端 op，登录/刷新后才合并进登录态）⇒
   挂载瞬间 `canSyncReview` 常为 false（`state.user.role` 还是本机行的 'user'）⇒ 上面那次取行
   被门挡下、`syncRows` 留在 `[]`；而角色随后变成 admin 时**没有任何东西再取一次** ⇒
   审阅区渲染出来了却是空的、且**零提示**（实测 2026-11-27 真机：队列里明明有一条 PENDING，
   页面上「什么都没有」，既没错误也没行）。
   ⇒ 门一开就补取一次（只在 false→true 跳变时触发，不重复打）。 */
watch(canSyncReview, (open, wasOpen) => {
  if (open === true && wasOpen !== true) void refreshSyncRows()
})
</script>

<template>
  <section>
    <!-- 受控诊断面：**仅 `?diag=1`** 渲染（无该参数 ⇒ `v-if` 恒 false ⇒ DOM 零命中）。
         只读取证：包名 / 读写形态 / 勘误服务层最近 20 条里程碑 ＋ 一键复制。 -->
    <div
      v-if="diagOn"
      data-diag-panel
      class="notice review__notice"
      style="font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5"
    >
      <div style="display: flex; gap: 8px; align-items: center; justify-content: space-between">
        <strong>診斷面（?diag=1）</strong>
        <button class="btn btn--ghost" type="button" @click="copyDiagText">複製到剪貼板</button>
      </div>
      <div>包名：{{ diagBundle }}</div>
      <div>讀寫形態：{{ diagMode }}</div>
      <div style="max-height: 240px; overflow: auto; white-space: pre">
        <div v-for="(line, index) in diagLines" :key="index">{{ line }}</div>
        <div v-if="!diagLines.length">（尚無里程碑）</div>
      </div>
    </div>
    <div class="page-head">
      <h1>我的勘誤記錄</h1>
      <p v-if="canReview">
        這裏列出你提交的全部勘誤；上方另列出全部用戶的勘誤（待審 / 已採納 / 已駁回），
        待審項可直接採納或駁回。採納後提交者獲得 {{ reward }} 金獎勵，駁回不改變積分。
      </p>
      <p v-else>這裏列出你提交的全部勘誤，審覈通過後會獲得金獎勵。</p>
    </div>

    <p v-if="feedback" class="notice review__notice" data-review-feedback>{{ feedback }}</p>
    <!-- **E-4**：循環審核進度（`已處理 N · 剩餘 M`）；僅本機面且循環進行中才顯示。 -->
    <p
      v-if="isLocalImportFace() && importReviewProgress"
      class="notice review__notice"
      data-import-review-progress
    >{{ importReviewProgress }}</p>

    <!-- 管理態三頁簽（裁 2026-11-15 已裁定）：**待審 / 已採納 / 已駁回**。
         页签只在管理员区块内渲染（`canReview` 外不出现 ⇒ 普通用户面零变化）；
         切页签**先清空旧列表再按 `status` 重新取数**（上限 200），不串数据。
         钩子只用新增的 `data-correction-status` / `data-correction-only-mine`，
         **不新增管理员动作钩子的任何取值**（动作按钮集合仍是既有 12 值）。 -->
    <section v-if="canReview" class="panel panel--admin">
      <div class="panel__head">
        <h2>勘誤審覈（全部用戶）</h2>
        <!-- 计数行**如实三态**：加载中 / 认证读数不可用 / 正常读数（**不以「共 0 條」冒充读数不可用**）。 -->
        <span v-if="queueLoading" class="muted-hint" data-correction-queue-loading>正在讀取…</span>
        <span v-else-if="!pendingResult.ok" class="muted-hint" data-correction-queue-unavailable>讀數不可用</span>
        <span v-else-if="isPendingTab" class="muted-hint">共 {{ queueRows.length }} 條 · {{ batches.length }} 批</span>
        <span v-else class="muted-hint" data-correction-queue-count>共 {{ queueRows.length }} 條</span>
      </div>
      <div class="panel__body">
        <div class="review__tabs" role="tablist" aria-label="勘誤審覈狀態" data-correction-status-tabs>
          <button
            v-for="tab in queueTabs"
            :key="tab.value"
            type="button"
            role="tab"
            class="btn"
            :class="tab.value === queueStatus ? 'btn--primary' : 'btn--ghost'"
            :aria-selected="tab.value === queueStatus ? 'true' : 'false'"
            :data-correction-status="tab.value"
            @click="switchQueueStatus(tab.value)"
          >
            {{ tab.label }}
          </button>
        </div>
        <!-- 「僅看我審的」：**纯前端过滤**（`reviewer_id === 当前 uid`），默认关；
             仅已审页签有意义（待審行没有 `reviewer_id`）。 -->
        <label v-if="!isPendingTab" class="review__only-mine" data-correction-only-mine-row>
          <input v-model="onlyMineReviewed" type="checkbox" data-correction-only-mine />
          僅看我審的
        </label>
        <template v-if="isPendingTab">
        <!-- **本单（W-54）**：服务层按 `count === limit` 派生「可能還有更多」⇒ 如实上屏，不报成全部。 -->
        <p v-if="queueMaybeMore" class="notice review__notice" data-correction-queue-more>
          已取 {{ queue.length }} 條（可能還有更多）
        </p>
        <!-- 按提交单（batch）分组：组级「全部採納 / 全部駁回」＋ 批内逐条按钮（保留）。
             组级按钮 `data-admin-action` **复用** correction-accept / correction-reject
             ⇒ `[data-admin-action]` 取值集合不变；另加 `data-action` ＋ `data-correction-batch` 区分。 -->
        <div v-if="batches.length" class="batch-list">
          <article
            v-for="batch in batches"
            :key="batch.key"
            class="batch"
            :data-correction-batch="batch.key"
            :data-correction-batch-id="batch.batchId"
            :data-correction-batch-count="batch.count"
          >
            <header class="batch__head">
              <div class="batch__meta">
                <strong class="batch__submitter">{{ batch.submitterLabel }}</strong>
                <span class="muted-hint">
                  · {{ sealLabel(batch.sealId) }} · {{ batch.faceLabel }} · {{ formatDateTime(batch.createdAt) }}
                </span>
                <span class="chip chip--pending">共 {{ batch.count }} 條</span>
              </div>
              <div class="review__ops">
                <button
                  class="btn btn--primary"
                  type="button"
                  data-admin-action="correction-accept"
                  data-action="correction-batch-accept"
                  :data-correction-batch="batch.key"
                  @click="askBatch(batch, corrections.CORRECTION_STATUS.ACCEPTED)"
                >
                  全部採納
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  data-admin-action="correction-reject"
                  data-action="correction-batch-reject"
                  :data-correction-batch="batch.key"
                  @click="askBatch(batch, corrections.CORRECTION_STATUS.REJECTED)"
                >
                  全部駁回
                </button>
              </div>
            </header>
            <table class="list-table">
              <thead>
                <tr>
                  <th>印章</th>
                  <th>印面</th>
                  <th>屬性</th>
                  <th>提交值</th>
                  <th>提交人</th>
                  <th>提交時間</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in batch.rows" :key="row.id">
                  <td>
                    <router-link
                      class="list-table__link"
                      :to="{ name: 'seal-detail', params: { id: sealKeyOf(row) } }"
                    >
                      {{ sealLabel(sealKeyOf(row)) }}
                    </router-link>
                    <span class="list-table__meta">{{ sealKeyOf(row) }}</span>
                  </td>
                  <td>{{ faceLabelOfRow(row) }}</td>
                  <td>{{ attributeLabelOf(row) }}</td>
                  <td>
                    <template v-if="isImageCorrectionRow(row)">
                      <span data-image-correction-target>{{ imageTargetOf(row) }}</span>
                      <span v-if="imageNoteOf(row)" class="review__note" data-image-correction-note>
                        備註：{{ imageNoteOf(row) }}
                      </span>
                    </template>
                    <template v-else>{{ valueLabelOf(row) }}</template>
                  </td>
                  <td>{{ submitterOf(row) }}</td>
                  <td>{{ formatDateTime(row.created_at) }}</td>
                  <td class="review__ops">
                    <button
                      class="btn btn--primary"
                      type="button"
                      data-admin-action="correction-accept"
                      :data-correction-id="row.id"
                      @click="decide(row, corrections.CORRECTION_STATUS.ACCEPTED)"
                    >
                      採納
                    </button>
                    <button
                      class="btn btn--ghost"
                      type="button"
                      data-admin-action="correction-reject"
                      :data-correction-id="row.id"
                      @click="decide(row, corrections.CORRECTION_STATUS.REJECTED)"
                    >
                      駁回
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </article>
        </div>
        <p v-else-if="queueLoading" class="muted-hint" data-correction-queue-loading-body>
          正在讀取待審勘誤…
        </p>
        <p v-else-if="queueNotice" class="notice review__notice" data-correction-queue-notice>
          {{ queueNotice }}
        </p>
        <p v-else class="muted-hint">當前沒有待審覈的勘誤。</p>
        </template>
        <!-- 已審面（已採納 / 已駁回）：**只读** —— 不渲染採納/駁回按钮（已终态）；
             已审行多两列：审核时间 `reviewed_at` ＋ 审核人 `reviewer_id`。 -->
        <template v-else>
          <table v-if="queueRows.length" class="list-table" data-correction-reviewed-table>
            <thead>
              <tr>
                <th>印章</th>
                <th>印面</th>
                <th>屬性</th>
                <th>提交值</th>
                <th>提交人</th>
                <th>提交時間</th>
                <th>審核時間</th>
                <th>審核人</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in queueRows" :key="row.id" :data-correction-id="row.id">
                <td>
                  <router-link
                    class="list-table__link"
                    :to="{ name: 'seal-detail', params: { id: sealKeyOf(row) } }"
                  >
                    {{ sealLabel(sealKeyOf(row)) }}
                  </router-link>
                  <span class="list-table__meta">{{ sealKeyOf(row) }}</span>
                </td>
                <td>{{ faceLabelOfRow(row) }}</td>
                <td>{{ attributeLabelOf(row) }}</td>
                <td>
                  <template v-if="isImageCorrectionRow(row)">
                    <span data-image-correction-target>{{ imageTargetOf(row) }}</span>
                    <span v-if="imageNoteOf(row)" class="review__note" data-image-correction-note>
                      備註：{{ imageNoteOf(row) }}
                    </span>
                  </template>
                  <template v-else>{{ valueLabelOf(row) }}</template>
                </td>
                <td>{{ submitterOf(row) }}</td>
                <td>{{ formatDateTime(row.created_at) }}</td>
                <td data-correction-reviewed-at>{{ formatDateTime(row.reviewed_at) }}</td>
                <td data-correction-reviewer>{{ reviewerOf(row) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else-if="queueLoading" class="muted-hint" data-correction-queue-loading-body>
            正在讀取{{ queueStatusLabel }}勘誤…
          </p>
          <p v-else-if="queueNotice" class="notice review__notice" data-correction-queue-notice>
            {{ queueNotice }}
          </p>
          <p v-else class="muted-hint" data-correction-queue-empty>
            共 0 條 · 暫無{{ queueStatusLabel }}記錄
          </p>
        </template>
      </div>
    </section>

    <!-- **印人提案审核区块（本单新增）**：管理员专属（非管理员 ⇒ 不渲染，DOM 零命中）；
         采纳 / 驳回复用既有按钮形态；**不新开路由 / 专区**（落点＝本页，沿 §3.9 追加注（v1.53））。
         钩子族新增**恰 1 个**取值 `person-proposal-review`（采纳 / 驳回共用，不复用既有字面值）。 -->
    <section v-if="canReviewProposals" class="panel panel--admin">
      <div class="panel__head">
        <h2>待審印人提案（全部用戶）</h2>
        <span class="muted-hint">共 {{ proposals.length }} 條</span>
      </div>
      <div class="panel__body">
        <table v-if="proposals.length" class="list-table">
          <thead>
            <tr>
              <th>印人</th>
              <th>姓</th>
              <th>名</th>
              <th>字 / 號 / 別名</th>
              <th>生卒</th>
              <th>提交人</th>
              <th>提交時間</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in proposals" :key="row.id">
              <td>{{ proposalNameOf(row) || '（未命名）' }}</td>
              <td>{{ row.family_name || '—' }}</td>
              <td>{{ row.given_name || '—' }}</td>
              <td>
                {{ [...(row.courtesy_names || []), ...(row.art_names || []), ...(row.alias_names || [])].join('、') || '—' }}
              </td>
              <td>{{ proposalYearsOf(row) }}</td>
              <td>{{ proposalSubmitterOf(row) }}</td>
              <td>{{ formatDateTime(row.submitted_at) }}</td>
              <td class="review__ops">
                <button
                  class="btn btn--primary"
                  type="button"
                  data-admin-action="person-proposal-review"
                  data-action="person-proposal-accept"
                  :data-person-proposal-id="row.id"
                  @click="decideProposal(row, persons.PERSON_STATUS.ACCEPTED)"
                >
                  採納
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  data-admin-action="person-proposal-review"
                  data-action="person-proposal-reject"
                  :data-person-proposal-id="row.id"
                  @click="decideProposal(row, persons.PERSON_STATUS.REJECTED)"
                >
                  駁回
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-else-if="proposalNotice" class="notice review__notice" data-person-proposal-notice>
          {{ proposalNotice }}
        </p>
        <p v-else class="muted-hint">當前沒有待審覈的印人提案。</p>
      </div>
    </section>

    <!-- **待審導入批次審核區塊（印人批 2 ＋ 印章批 3 ＋ 印谱批 4｜同屏合并）**：管理员专属（非管理员 ⇒ 不渲染，DOM 零命中）；
         采纳 / 驳回复用既有按钮形态与**二次确认体例（沿 §3.44.10 / W-78）**；不新开路由 / 专区。
         **三类导入行同屏**（印人导入 ＋ 印章导入 ＋ 印谱导入），**共用同一钩子值** `person-import-review`
         （采纳 / 驳回共用，不复用既有字面值，也不新增取值 ⇒ 取值集合不增）。
         粒度（W-77）：按批次（整批）＋ 按单行（逐条）两个入口都实现（三类同型）。 -->
    <section v-if="isLocalImportFace() && (canReviewImports || canReviewSealImports || canReviewItemImports)" class="panel panel--admin">
      <div class="panel__head">
        <h2>待審導入批次（外部批量導入）</h2>
        <span class="muted-hint">印人導入 共 {{ importRows.length }} 條 · {{ importBatches.length }} 批</span>
        <span class="muted-hint">印章導入 共 {{ sealImportRows.length }} 條 · {{ sealImportBatches.length }} 批</span>
        <span class="muted-hint">印谱導入 共 {{ itemImportRows.length }} 條 · {{ itemImportBatches.length }} 批</span>
      </div>
      <div class="panel__body">
        <!-- **形態①（E-3 取行）**：本機面下三族待審行來自 `pullImportRows` 取回結果（**僅內存**）。
             未取完時如實上屏「已取 N 條（可能還有更多）」；取行失敗如實上屏（**不靜默、不以空集冒充**）。
             「重新取行」＝ 手動刷新（刷新即重取；不持久化）。 -->
        <p v-if="localImportPullNotice" class="notice review__notice" data-import-pull-notice>
          {{ localImportPullNotice }}
        </p>
        <div class="review__ops">
          <button
            class="btn btn--ghost"
            type="button"
            data-import-pull-refresh
            :disabled="localImportLoading"
            @click="refreshLocalImportRows"
          >
            {{ localImportLoading ? '取行中…' : '重新取行' }}
          </button>
        </div>
        <div v-if="importBatches.length" class="batch-list">
          <article
            v-for="batch in importBatches"
            :key="batch.key"
            class="batch"
            :data-person-import-batch="batch.key"
          >
            <header class="batch__head">
              <div class="batch__meta">
                <strong class="batch__submitter">批次 {{ batch.batchId || '（無批次）' }}</strong>
                <span class="chip chip--pending">共 {{ batch.rows.length }} 條</span>
              </div>
              <div class="review__ops">
                <button
                  class="btn btn--primary"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="person-import-accept"
                  :data-person-import-batch="batch.key"
                  @click="askImport({ batch }, persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED)"
                >
                  整批採納
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="person-import-reject"
                  :data-person-import-batch="batch.key"
                  @click="askImport({ batch }, persons.PERSON_IMPORT_STATUS_EXPORT.REJECTED)"
                >
                  整批駁回
                </button>
              </div>
            </header>
            <table class="list-table">
              <thead>
                <tr>
                  <th>印人</th>
                  <th>姓</th>
                  <th>名</th>
                  <th>來源 id</th>
                  <th>導入人</th>
                  <th>導入時間</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in batch.rows" :key="row.id">
                  <td>{{ importNameOf(row) || '（未命名）' }}</td>
                  <td>{{ row.family_name || '—' }}</td>
                  <td>{{ row.given_name || '—' }}</td>
                  <td>{{ importSourceIdOf(row) }}</td>
                  <td>{{ importSubmitterOf(row) }}</td>
                  <td>{{ formatDateTime(row.imported_at) }}</td>
                  <td class="review__ops">
                    <button
                      class="btn btn--primary"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="person-import-accept"
                      :data-person-import-id="row.id"
                      @click="askImport({ row }, persons.PERSON_IMPORT_STATUS_EXPORT.ACCEPTED)"
                    >
                      採納
                    </button>
                    <button
                      class="btn btn--ghost"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="person-import-reject"
                      :data-person-import-id="row.id"
                      @click="askImport({ row }, persons.PERSON_IMPORT_STATUS_EXPORT.REJECTED)"
                    >
                      駁回
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </article>
        </div>
        <p v-else-if="importNotice" class="notice review__notice" data-person-import-notice>
          {{ importNotice }}
        </p>

        <!-- **印章導入（第二类｜同屏、共用同一钩子值 `person-import-review`）**：
             待审源 ＝ `seals.listPendingSealImportsForAdmin`；采纳 / 驳回走 `seals.reviewSealImport`。 -->
        <div v-if="sealImportBatches.length" class="batch-list" data-seal-import-list>
          <article
            v-for="batch in sealImportBatches"
            :key="'seal:' + batch.key"
            class="batch"
            :data-seal-import-batch="batch.key"
          >
            <header class="batch__head">
              <div class="batch__meta">
                <strong class="batch__submitter">批次 {{ batch.batchId || '（無批次）' }}</strong>
                <span class="chip chip--pending">共 {{ batch.rows.length }} 條</span>
              </div>
              <div class="review__ops">
                <button
                  class="btn btn--primary"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="seal-import-accept"
                  :data-seal-import-batch="batch.key"
                  @click="askSealImport({ batch }, seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED)"
                >
                  整批採納
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="seal-import-reject"
                  :data-seal-import-batch="batch.key"
                  @click="askSealImport({ batch }, seals.SEAL_IMPORT_STATUS_EXPORT.REJECTED)"
                >
                  整批駁回
                </button>
              </div>
            </header>
            <table class="list-table">
              <thead>
                <tr>
                  <th>印章</th>
                  <th>來源 id</th>
                  <th>印面數</th>
                  <th>導入人</th>
                  <th>導入時間</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in batch.rows" :key="row.id">
                  <td>{{ sealImportNameOf(row) || '（未命名）' }}</td>
                  <td>{{ sealImportSourceIdOf(row) }}</td>
                  <td>{{ sealImportFaceCountOf(row) }}</td>
                  <td>{{ sealImportSubmitterOf(row) }}</td>
                  <td>{{ formatDateTime(row.imported_at) }}</td>
                  <td class="review__ops">
                    <button
                      class="btn btn--primary"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="seal-import-accept"
                      :data-seal-import-id="row.id"
                      @click="askSealImport({ row }, seals.SEAL_IMPORT_STATUS_EXPORT.ACCEPTED)"
                    >
                      採納
                    </button>
                    <button
                      class="btn btn--ghost"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="seal-import-reject"
                      :data-seal-import-id="row.id"
                      @click="askSealImport({ row }, seals.SEAL_IMPORT_STATUS_EXPORT.REJECTED)"
                    >
                      駁回
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </article>
        </div>
        <p v-else-if="sealImportNotice" class="notice review__notice" data-seal-import-notice>
          {{ sealImportNotice }}
        </p>

        <!-- **印谱導入（第三類｜同屏、共用同一钩子值 `person-import-review`）**：
             待审源 ＝ `items.listPendingItemImportsForAdmin`；采纳 / 驳回走 `items.reviewItemImport`。
             列面**只展示正字段（繁体）**（`title` / `as_book_id` / `volume_count` / `date_text`），
             **不展示 `*_chs` 副字段**；终态行照常上屏并置灰（`is-terminal`）。 -->
        <div v-if="itemImportBatches.length" class="batch-list" data-item-import-list>
          <article
            v-for="batch in itemImportBatches"
            :key="'item:' + batch.key"
            class="batch"
            :data-item-import-batch="batch.key"
          >
            <header class="batch__head">
              <div class="batch__meta">
                <strong class="batch__submitter">批次 {{ batch.batchId || '（無批次）' }}</strong>
                <span class="chip chip--pending">共 {{ batch.rows.length }} 條</span>
              </div>
              <div class="review__ops">
                <button
                  class="btn btn--primary"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="item-import-accept"
                  :data-item-import-batch="batch.key"
                  @click="askItemImport({ batch }, items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED)"
                >
                  整批採納
                </button>
                <button
                  class="btn btn--ghost"
                  type="button"
                  data-admin-action="person-import-review"
                  data-action="item-import-reject"
                  :data-item-import-batch="batch.key"
                  @click="askItemImport({ batch }, items.ITEM_IMPORT_STATUS_EXPORT.REJECTED)"
                >
                  整批駁回
                </button>
              </div>
            </header>
            <table class="list-table">
              <thead>
                <tr>
                  <th>印譜</th>
                  <th>書號</th>
                  <th>卷數</th>
                  <th>年代</th>
                  <th>來源 id</th>
                  <th>導入人</th>
                  <th>導入時間</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in batch.rows"
                  :key="row.id"
                  :data-item-import-status="row.status"
                  :class="{ 'is-terminal': itemImportIsTerminal(row) }"
                >
                  <td>{{ itemImportTitleOf(row) || '（未命名）' }}</td>
                  <td>{{ row.as_book_id || '—' }}</td>
                  <td>{{ itemImportVolumeCountOf(row) }}</td>
                  <td>{{ itemImportDateTextOf(row) }}</td>
                  <td>{{ itemImportSourceIdOf(row) }}</td>
                  <td>{{ itemImportSubmitterOf(row) }}</td>
                  <td>{{ formatDateTime(row.imported_at) }}</td>
                  <td class="review__ops">
                    <button
                      class="btn btn--primary"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="item-import-accept"
                      :data-item-import-id="row.id"
                      @click="askItemImport({ row }, items.ITEM_IMPORT_STATUS_EXPORT.ACCEPTED)"
                    >
                      採納
                    </button>
                    <button
                      class="btn btn--ghost"
                      type="button"
                      data-admin-action="person-import-review"
                      data-action="item-import-reject"
                      :data-item-import-id="row.id"
                      @click="askItemImport({ row }, items.ITEM_IMPORT_STATUS_EXPORT.REJECTED)"
                    >
                      駁回
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </article>
        </div>
        <p v-else-if="itemImportNotice" class="notice review__notice" data-item-import-notice>
          {{ itemImportNotice }}
        </p>

        <!-- **合并空态**：三类皆空、无提示文案、且**取行已落定**（非取行中）时才显示（可读、繁體、不白屏）。 -->
        <p
          v-if="localImportPulled && !localImportLoading && !importBatches.length && !sealImportBatches.length && !itemImportBatches.length && !importNotice && !sealImportNotice && !itemImportNotice && !localImportPullNotice"
          class="muted-hint"
          data-import-empty
        >
          當前沒有待審覈的印人 / 印章 / 印谱外部導入批次。
        </p>
      </div>
    </section>

    <!-- **來自斐萃的待審變更（本單新增｜任務 C）**：审阅口复用本页（**不新建 `/admin/sync` 路由**）。
         仅管理员渲染（`v-if="canSyncReview"` ⇒ 非管理员 **DOM 零命中**，不以 CSS 隐藏冒充）；
         渲染面收单 **八实体**（`books` / `persons` / `publishers` / `seals` / `faces` /
         `images` / `relations` / `pdfs`，经服务层 `ENTITY_CLOUD_OF` 归一；显式入参
         ＝ `SYNC_ENTITIES` 复数形全量八值，单数形继续兼容）；
         **逐项**【通過並寫入】/【駁回】——
         **不提供全选一键通过**（Kevin 红线：可批量列出、不许批量直通）；
         深链 `?from=feicui&entity=…&key=…` 进页即定位（目标行排首位 ＋ 高亮）。 -->
    <section v-if="canSyncReview" class="panel panel--admin" data-sync-review>
      <div class="panel__head">
        <h2>來自斐萃的待審變更</h2>
        <span class="muted-hint">實體 books / persons / publishers / seals / faces / images / relations / pdfs · 共 {{ syncRows.length }} 條</span>
        <!-- 「僅顯示待審」（**默认开**）：开 ⇒ 表只列 `PENDING`（`partitionSyncRows` 分流），
             关 ⇒ 列出全部；已处理条数另起一行如实给（不置灰、不占位）。 -->
        <label class="review__only-mine">
          <input v-model="syncPendingOnly" type="checkbox" data-sync-pending-only />
          僅顯示待審
        </label>
        <button
          class="btn btn--ghost"
          type="button"
          data-action="sync-refresh"
          :disabled="syncLoading"
          @click="refreshSyncRows"
        >
          {{ syncLoading ? '正在取回…' : '重新整理' }}
        </button>
      </div>
      <div class="panel__body">
        <p v-if="syncTarget" class="notice review__notice" data-sync-target-notice>
          已定位斐萃深鏈：{{ syncTarget.entity }} ／ {{ syncTarget.key }}
          <button class="btn btn--ghost" type="button" data-action="sync-clear-target" @click="clearSyncTarget">
            顯示全部
          </button>
        </p>
        <p v-if="syncFeedback" class="notice review__notice" data-sync-feedback>{{ syncFeedback }}</p>
        <p v-else-if="syncNotice" class="notice review__notice" data-sync-notice>{{ syncNotice }}</p>

        <table v-if="syncVisibleRows.length" class="list-table" data-sync-table>
          <thead>
            <tr>
              <th>實體</th>
              <th>業務鍵</th>
              <th>操作</th>
              <th>差異欄位數</th>
              <th>入隊時間</th>
              <th>狀態</th>
              <th>審核</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in syncVisibleRows"
              :key="row.queue_id || `${row.entity}|${row.key}`"
              :class="{ 'is-sync-target': isSyncTarget(row) }"
              :data-sync-entity="row.entity"
              :data-sync-key="row.key"
            >
              <td>{{ row.entity }}</td>
              <td>{{ row.key }}</td>
              <td>{{ syncOpLabel(row.op) }}</td>
              <td>{{ row.diff_count }}</td>
              <td>{{ row.queued_at ? formatDateTime(row.queued_at) : '—' }}</td>
              <td>{{ syncStatusLabel(row.status) }}</td>
              <td class="review__ops">
                <!-- **状态门（本单）**：两颗按钮只在 `PENDING` 行出现；已落定行改渲染状态字样
                     （复用 `syncStatusLabel`，带 `data-sync-settled`）—— **不置灰按钮、不占位**。 -->
                <button
                  v-if="row.status === 'PENDING'"
                  class="btn btn--primary"
                  type="button"
                  data-action="sync-approve"
                  :data-sync-queue-id="row.queue_id"
                  :disabled="!row.queue_id || syncBusyKey === row.queue_id"
                  @click="approveSyncRow(row)"
                >
                  通過並寫入
                </button>
                <button
                  v-if="row.status === 'PENDING'"
                  class="btn btn--ghost"
                  type="button"
                  data-action="sync-reject"
                  :data-sync-queue-id="row.queue_id"
                  :disabled="!row.queue_id || syncBusyKey === row.queue_id"
                  @click="rejectSyncRow(row)"
                >
                  駁回
                </button>
                <span v-if="row.status !== 'PENDING'" class="muted-hint" data-sync-settled>
                  {{ syncStatusLabel(row.status) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-else-if="syncLoading" class="muted-hint" data-sync-loading>正在取回斐萃待審變更…</p>
        <p v-else class="muted-hint" data-sync-empty>當前沒有來自斐萃的待審變更。</p>
        <!-- 「僅顯示待審」开着 ⇒ 表下如实给一行已处理条数（关时全部已在表内 ⇒「另有」不成立，不给）。 -->
        <p v-if="syncPendingOnly && syncSettledCount > 0" class="muted-hint" data-sync-settled-count>
          另有 {{ syncSettledCount }} 條已處理
        </p>
      </div>
    </section>

    <!-- 批量审核二次确认（复用 ConfirmDialog；显式、可取消、默认不通过；文案写明批内条数 ＋ 提交人）。
         批量驳回时弹窗内提供**可选**理由（textarea，≤200 字）；弹窗按钮**只用 `data-action`**。 -->
    <ConfirmDialog
      v-if="batchDialog"
      :title="batchDialogTitle"
      :message="batchDialogMessage"
      :confirm-text="batchConfirmText"
      :confirm-action="batchConfirmAction"
      :cancel-action="BATCH_CANCEL_ACTION"
      @confirm="confirmBatch"
      @cancel="cancelBatch"
    >
      <div
        v-if="batchDialog.decision === corrections.CORRECTION_STATUS.REJECTED"
        class="batch__note"
      >
        <label class="batch__note-label" for="correction-batch-note">駁回理由（可選，最多 200 字）</label>
        <textarea
          id="correction-batch-note"
          v-model="batchNote"
          class="batch__note-input"
          maxlength="200"
          rows="3"
          data-correction-batch-note
        ></textarea>
        <span class="batch__note-hint">填寫後將一併記錄到該批每條勘誤，提交者可在「我的提交」中看到。</span>
      </div>
    </ConfirmDialog>

    <!-- **導入批次審核的二次确认（本单新增）**：显式、可取消、默认不通过；文案写明粒度 ＋ 条数；
         驳回时提供**可选**理由（≤200 字）；弹窗按钮**只用 `data-action`**（不带 `data-admin-action`）。 -->
    <ConfirmDialog
      v-if="importDialog"
      :title="importDialogTitle"
      :message="importDialogMessage"
      :confirm-text="importConfirmText"
      :confirm-action="importConfirmAction"
      :cancel-action="IMPORT_CANCEL_ACTION"
      @confirm="confirmImport"
      @cancel="cancelImport"
    >
      <div
        v-if="importDialog.decision === persons.PERSON_IMPORT_STATUS_EXPORT.REJECTED"
        class="batch__note"
      >
        <label class="batch__note-label" for="person-import-note">駁回理由（可選，最多 200 字）</label>
        <textarea
          id="person-import-note"
          v-model="importNote"
          class="batch__note-input"
          maxlength="200"
          rows="3"
          data-person-import-note
        ></textarea>
      </div>
    </ConfirmDialog>

    <!-- **印章導入審核的二次确认（本单新增）**：显式、可取消、默认不通过；文案写明粒度 ＋ 条数；
         驳回理由上限引服务层单点 `MAX_SEAL_REVIEW_NOTE_LENGTH`；弹窗按钮**只用 `data-action`**。 -->
    <ConfirmDialog
      v-if="sealImportDialog"
      :title="sealImportDialogTitle"
      :message="sealImportDialogMessage"
      :confirm-text="sealImportConfirmText"
      :confirm-action="sealImportConfirmAction"
      :cancel-action="SEAL_IMPORT_CANCEL_ACTION"
      @confirm="confirmSealImport"
      @cancel="cancelSealImport"
    >
      <div
        v-if="sealImportDialog.decision === seals.SEAL_IMPORT_STATUS_EXPORT.REJECTED"
        class="batch__note"
      >
        <label class="batch__note-label" for="seal-import-note">駁回理由（可選，最多 {{ SEAL_IMPORT_NOTE_MAX }} 字）</label>
        <textarea
          id="seal-import-note"
          v-model="sealImportNote"
          class="batch__note-input"
          :maxlength="SEAL_IMPORT_NOTE_MAX"
          rows="3"
          data-seal-import-note
        ></textarea>
      </div>
    </ConfirmDialog>

    <!-- **印谱導入審核的二次确认（本单新增）**：显式、可取消、默认不通过；文案写明粒度 ＋ 条数；
         驳回理由上限引服务层单点 `MAX_ITEM_REVIEW_NOTE_LENGTH`；弹窗按钮**只用 `data-action`**。 -->
    <ConfirmDialog
      v-if="itemImportDialog"
      :title="itemImportDialogTitle"
      :message="itemImportDialogMessage"
      :confirm-text="itemImportConfirmText"
      :confirm-action="itemImportConfirmAction"
      :cancel-action="ITEM_IMPORT_CANCEL_ACTION"
      @confirm="confirmItemImport"
      @cancel="cancelItemImport"
    >
      <div
        v-if="itemImportDialog.decision === items.ITEM_IMPORT_STATUS_EXPORT.REJECTED"
        class="batch__note"
      >
        <label class="batch__note-label" for="item-import-note">駁回理由（可選，最多 {{ ITEM_IMPORT_NOTE_MAX }} 字）</label>
        <textarea
          id="item-import-note"
          v-model="itemImportNote"
          class="batch__note-input"
          :maxlength="ITEM_IMPORT_NOTE_MAX"
          rows="3"
          data-item-import-note
        ></textarea>
      </div>
    </ConfirmDialog>

    <!-- **撤销采纳二次确认（本单）**：显式、可取消、默认不通过；文案写明「采纳 → 驳回」的
         后果（展示值不再计入、撤销为终态）＋ **已发奖励不扣回**（如实）；
         可选理由 ≤200 字（空 ⇒ 云端不落 `revoke_note`）；
         弹窗按钮**只用 `data-action`**（**不新增 `[data-admin-action]` 取值**）。 -->
    <ConfirmDialog
      v-if="revokeDialog"
      :title="REVOKE_DIALOG_TITLE"
      :message="revokeDialogMessage"
      :confirm-text="REVOKE_CONFIRM_TEXT"
      :confirm-action="REVOKE_CONFIRM_ACTION"
      :cancel-action="REVOKE_CANCEL_ACTION"
      @confirm="confirmRevoke"
      @cancel="cancelRevoke"
    >
      <div class="batch__note">
        <label class="batch__note-label" for="correction-revoke-note">
          撤銷理由（可選，最多 200 字）
        </label>
        <textarea
          id="correction-revoke-note"
          v-model="revokeNote"
          class="batch__note-input"
          maxlength="200"
          rows="3"
          data-correction-revoke-note
        ></textarea>
        <span class="batch__note-hint">填寫後記錄在該條勘誤的撤銷理由（revoke_note），雲端與本機一致。</span>
      </div>
    </ConfirmDialog>

    <!-- **本单（W-54）**：加载中 / 云读失败都**如实上屏**；两者都不得落到「暫無勘誤記錄」空态
         （失败时服务层随行回本机镜像 ⇒ 表格照常渲染，文案写明「以下為本機鏡像」）。 -->
    <p v-if="myNotice" class="notice review__notice" data-correction-my-notice>{{ myNotice }}</p>
    <p v-else-if="myLoading" class="notice review__notice" data-correction-my-loading>正在讀取我的勘誤記錄…</p>
    <p v-if="myMaybeMore" class="notice review__notice" data-correction-my-more>
      已取 {{ rows.length }} 條（可能還有更多）
    </p>

    <section v-if="rows.length" class="panel">
      <div class="panel__head">
        <h2>我的提交</h2>
      </div>
      <div class="panel__body">
        <div class="stat-row">
          <div class="stat">
            <span class="stat__num">{{ summary.total }}</span>
            <span class="stat__label">累計提交</span>
          </div>
          <div class="stat">
            <span class="stat__num">{{ summary.pending }}</span>
            <span class="stat__label">待審覈</span>
          </div>
          <div class="stat">
            <span class="stat__num">{{ summary.accepted }}</span>
            <span class="stat__label">已採納</span>
          </div>
          <div class="stat">
            <span class="stat__num">{{ summary.rejected }}</span>
            <span class="stat__label">駁回</span>
          </div>
        </div>

        <table class="list-table">
          <thead>
            <tr>
              <th>印章</th>
              <th>印面</th>
              <th>屬性</th>
              <th>提交值</th>
              <th>依據</th>
              <th>狀態</th>
              <th>提交時間</th>
              <!-- 管理员专属操作列（非管理员 ⇒ `v-if` 恒 false ⇒ 整列 DOM 零命中）。 -->
              <th v-if="canReview">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td>
                <router-link class="list-table__link" :to="{ name: 'seal-detail', params: { id: sealKeyOf(row) } }">
                  {{ sealLabel(sealKeyOf(row)) }}
                </router-link>
                <span class="list-table__meta">{{ sealKeyOf(row) }}</span>
              </td>
              <td>{{ faceLabelOfRow(row) }}</td>
              <td>{{ attributeLabelOf(row) }}</td>
              <td>
                <template v-if="isImageCorrectionRow(row)">
                  <span data-image-correction-target>{{ imageTargetOf(row) }}</span>
                  <span v-if="imageNoteOf(row)" class="review__note" data-image-correction-note>
                    備註：{{ imageNoteOf(row) }}
                  </span>
                </template>
                <template v-else>{{ valueLabelOf(row) }}</template>
              </td>
              <td>{{ row.basis || '—' }}</td>
              <td>
                <span class="chip" :class="statusClass(row.status)">{{ statusLabel(row.status) }}</span>
                <!-- R-B11：驳回理由（`review_note`）在狀態列内附一行弱化说明；有才渲染。 -->
                <span v-if="row.review_note" class="review__note" data-correction-note>{{ row.review_note }}</span>
              </td>
              <td>{{ formatDateTime(row.created_at) }}</td>
              <!-- **撤销采纳（本单）**：仅「已采纳 × 管理员」渲染；钩子只用 `data-action`
                   （**不新增 `[data-admin-action]` 取值**）。 -->
              <td v-if="canReview" class="review__ops">
                <button
                  v-if="row.status === corrections.CORRECTION_STATUS.ACCEPTED"
                  class="btn btn--ghost"
                  type="button"
                  data-action="correction-revoke"
                  :data-correction-id="row.id"
                  :disabled="revokeBusy"
                  @click="askRevoke(row)"
                >
                  撤銷採納
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 空态占位**只在真·空**时渲染（加载中 / 云读失败 ⇒ 由上方文案承接，**不显示「暫無」冒充**）。 -->
    <PlaceholderPanel
      v-else-if="!myLoading && !myNotice"
      glyph="勘"
      title="暫無勘誤記錄"
      desc="在印章詳情頁對可標記屬性提交勘誤後，會在此處顯示審覈進度。"
    >
      <router-link class="btn btn--ghost" :to="{ name: 'square' }">去璽印匯類看看</router-link>
    </PlaceholderPanel>
  </section>
</template>

<style scoped>
.review__notice {
  margin-bottom: var(--s-4);
}

.muted-hint {
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

.review__ops {
  display: flex;
  gap: var(--s-2);
}

/* 管理態三頁簽（待審 / 已採納 / 已駁回） */
.review__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
  margin-bottom: var(--s-3);
}

/* 「僅看我審的」开关（已審頁簽专用，默认关） */
.review__only-mine {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
  margin-bottom: var(--s-3);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
  cursor: pointer;
}

.stat-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: var(--s-3);
  margin-bottom: var(--s-4);
}

.stat {
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
  padding: var(--s-4);
  background: var(--c-surface);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-lg);
}

.stat__num {
  font-family: var(--font-serif);
  font-size: var(--t-2xl);
  color: var(--c-brand-strong);
}

.stat__label {
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}

.list-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--t-sm);
}

.list-table th,
.list-table td {
  padding: var(--s-2) var(--s-3);
  border-bottom: 1px solid var(--c-line);
  text-align: left;
  vertical-align: top;
}

.list-table th {
  color: var(--c-text-muted);
  font-weight: 500;
}

.list-table__link {
  color: var(--c-text);
  text-decoration: underline;
}

.list-table__meta {
  display: block;
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}

/* 终态導入行（`ACCEPTED` / `REJECTED`）置灰标记（**不因终态而报错**）。 */
.is-terminal {
  opacity: 0.55;
}

.chip {
  display: inline-block;
  padding: 1px var(--s-2);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-sm);
  font-size: var(--t-xs);
  white-space: nowrap;
}

.chip--pending {
  background: var(--c-gold-soft);
  border-color: var(--c-gold);
  color: var(--c-gold-strong);
}

.chip--adopted {
  background: var(--c-brand-soft);
  border-color: var(--c-brand);
  color: var(--c-brand-strong);
}

.chip--rejected {
  color: var(--c-text-muted);
}

/* 按提交单分组（批量审核） */
.batch-list {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
}

.batch {
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-lg);
  overflow: hidden;
}

.batch__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  flex-wrap: wrap;
  padding: var(--s-3) var(--s-3);
  background: var(--c-surface-sunken);
  border-bottom: 1px solid var(--c-line);
}

.batch__meta {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-wrap: wrap;
}

.batch__submitter {
  color: var(--c-text);
}

.batch__note {
  display: flex;
  flex-direction: column;
  gap: var(--s-1);
  margin-top: var(--s-3);
}

.batch__note-label {
  color: var(--c-text);
  font-size: var(--t-sm);
}

.batch__note-input {
  width: 100%;
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-md);
  font: inherit;
  resize: vertical;
}

.batch__note-hint {
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}

/* 驳回理由弱化说明（R-B11：狀態列内附一行） */
.review__note {
  display: block;
  margin-top: 2px;
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}
</style>
