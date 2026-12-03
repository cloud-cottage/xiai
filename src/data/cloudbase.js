/**
 * 玺爱 · **CloudBase 数据源（读取面 v1：xiai_seals / xiai_faces / xiai_images 237 行 + 影像展示件）**
 * ----------------------------------------------------------------------------
 * 口径（逐字遵守冻结件，见 `scratch/xiai-cb-migrate/mapping.md` 与 `collections.md`）：
 *   · 环境与 liwu **同源**；envId **不在代码里写死**（唯一真源仍 `liwu/cloudbaserc.json`），
 *     前端只从构建期变量 `VITE_XIAI_CB_ENV_ID` 取；缺省/空 ⇒ **视为未配置 ⇒ 回落本地实现**；
 *   · 集合只碰 `xiai_` 前缀的三个（本单读取面）。安全规则由 Zang 侧落（匿名可读 / 管理员写）；
 *   · 鉴权：**匿名登录**（游客可读）。管理员写面**不在本单**；
 *   · 行形状**按 mapping.md**：源值逐字保留（含旧值 `战国` / `秦汉` / `UNKNOWN` / `DRAFT`），
 *     本层**不做任何业务值改写**（`ZHU_WEN→朱文` 一类是迁移脚本的活，不是读取面的活）；
 *     只做两件事：① NULL → 文本字段 `''`（数字/时间/对象列保 `null`）；② 补齐 xiai 侧既有别名键；
 *   · `provenance` 归档区（内含逐字 `record_json`）**默认不载入内存**（§2.2 明文「不做查询面」），
 *     如需可开 `VITE_XIAI_CB_KEEP_PROVENANCE`；
 *   · 影像展示件：**不做转码、不做切块** —— 直接取**已迁的展示件对象**（PNG / WebP）的临时链接，
 *     取回**整件字节**交给既有本机展示路径（块面 / 缩略面 / TIFF 转码面**另开单**）。
 *
 * 为什么这里 import `vue` 的 `shallowRef`：本单硬约束是「**页面与组件零改动**」，而页面读数据是
 * **同步**的（如 `SquareView` 的 `computed(() => seals.listSeals())`，服务层同步返回数组）。
 * 把云端快照放进一个 `shallowRef`：页面的 computed 求值时经由数据层读到它 ⇒ **依赖被自然追踪**，
 * 快照到位时页面**自动重算**，无需任何页面改动（这是本层唯一的响应式职责）。
 *
 * 失败一律**结构化 + 回落**（`{state, reason, message}`）：绝不拿空值 / 假数据冒充成功。
 */

import { shallowRef } from 'vue'
import { loadCloudBaseSdk } from './cloudbaseSdk.js'
/* **可疑空集判定（§3c）**要读**本地同集合**的现有行数：**只读**、零写入。
   `storage.js` 是全工程唯一碰 localStorage 的模块 ⇒ 本文件**只消费**它，
   **不自立**第二处存储访问实现（R-25）。 */
import { readKey, STORAGE_KEYS } from './storage.js'
/* **item 通道切片 A（v1.61）**：本体 22 字段里 `misc` 的 5 键真源从 `seed.js` 取
   （**不另立第二份**；读面归一按同一真源）。 */
import { ITEM_MISC_FIELDS, SEAL_IMPORT_SOURCE_FIELDS, SEAL_IMPORT_SOURCE_OBJECT_FIELDS } from './seed.js'
/* 容器判定**不自立第二份实现**（R-25）：按字节魔数的那把尺子仍恰 1 处 ＝ `utils/image.js`。 */
import { sniffBytesMime } from '../utils/image.js'

/* ---------------------------------------------------------------------------
   1. 集合与口径常量（唯一一处定义点）
   --------------------------------------------------------------------------- */

/** 本单读取面涉及的四个集合（应用名 → CloudBase 集合名；**逐字**，见 mapping.md §0）。
 *  第 4 个 `correctionsPublic` ＝ **公开只读投影集合**（已采纳勘误的公开投影，
 *  匿名可读；本机镜像键见 `storage.js` 的 `correctionsPublic`）—— 它是「已采纳的勘误值
 *  全站一致展示」的唯一跨浏览器来源（`seals` / `faces` / `images` 三个键的口径一字未改）。 */
export const CLOUD_COLLECTIONS = Object.freeze({
  seals: 'xiai_seals',
  faces: 'xiai_faces',
  images: 'xiai_images',
  correctionsPublic: 'xiai_corrections_public',
  /* **值级公开摘要集合（本单合并面）**：一行 ＝ 一个 `(faceId, field, value)` 键的**值级摘要** ——
     `submits`（未 REJECTED 的提交人数）/ `endorses`（采信人数）/ `status` / `submitter_uids`（不透明
     uid 去重列表）；**零手机号**、uid 允许。它让「未采纳提交的公开摘要面」跨浏览器可见（他人在另一
     浏览器提交的 `PENDING` 值也能被列出并【採信】）；本机镜像键见 `storage.js` 的 `correctionSummaries`。
     取代此前尚未上线的 `xiai_endorsement_counts`（**不留两套公开面**）。 */
  correctionSummaries: 'xiai_correction_summaries',
  /* **印人（person-model-draft-v0.1 §2 / §3）**：正式印人集合（canonical 唯一真源）。
     读面接线在此 —— 印面「作者」选人控件（§4.3）跨浏览器取用；写面由云函数落盘
     （`xiai_persons` 只经采纳路径产生）。本机镜像键见 `data/db.js` 的 `persons`。 */
  persons: 'xiai_persons',
  /* 印人提案 / 审核行集合（提交＝登录用户、采纳 / 驳回＝管理员）。本机镜像键见
     `data/db.js` 的 `person-proposals`。 */
  personProposals: 'xiai_person_proposals',
  /* **item 通道切片 A（v1.61）**：正式印谱（`xiai_items`，canonical；只经采纳路径产生）。
     本机镜像键见 `data/db.js` 的 `items`（**恰好同名**，不经 `CLOUD_KEY_OF_LOCAL` 翻译）。 */
  items: 'xiai_items',
  /* **出版社（publisher）（本单读面接线）**：`xiai_publishers` —— 出版社规范行的正式落点
     （`_id = code` ＝ `^PB[0-9]{9}$`、14 业务键 ＋ `_id`；集合名与云函数侧
     `cloudfunctions/xiai-user-token/lib/ops.js::COLLECTIONS.publishers` 逐字同值）。
     **本表之所以敢收它**：水合已改**逐集合降级**（见 `hydrate()`）—— 集合不存在 / 查询抛错
     ⇒ **仅该集合**置空集 ＋ 诊断量 `publishers_unavailable`，**不回落整轮、不阻断其它集合**
     ⇒ 「新建集合尚未建」不再把整站拖回本机示範資料。
     本机镜像键见 `data/db.js` 的 `publishers`（**恰好同名**，不经 `CLOUD_KEY_OF_LOCAL` 翻译）。 */
  publishers: 'xiai_publishers'
  /* **阶段乙（2026-10-12）撤出三族导入集合**：`personImports` / `sealImports` / `itemImports`
     已自本表**移除**（连同 `db.js::CLOUD_KEY_OF_LOCAL` 的三条映射）—— 外部批量导入的
     「包 / 導入行 / 待審導入批次」＝**本機專屬面**（真源 `docs/local-only-import-plan-2026-10-12.md`
     R-1 / R-3②）：`xiai.plus`（公網面）不可見、不可讀；撤出后这三族本机镜像键走既有本地实现
     （`db.js::readCollection` 的 `off` 分支），**行为一字不改**，未新增任何回落分支。
     三族的云函数侧只读/写通道（阶段甲复用）另单处理，**不在本表**。 */
})

/** 本层接管的本地集合键（其余键**一字不动**，仍走 `data/db.js` 既有本地实现）。 */
export const CLOUD_COLLECTION_KEYS = Object.freeze(Object.keys(CLOUD_COLLECTIONS))

/**
 * 分页页宽（CloudBase 客户端 `.get()` 有默认条数上限 ⇒ **必须分页**，不能假设「一次读完」）。
 *
 * 取 **1000** ＝ 客户端 web SDK 单次 `get()` 的已知上限（本单把 100 提到 1000：全量水合由
 * ≈118 页降到 **≈12 页**，实测约 5 请求/秒 ⇒ 往返从 ≈24 s 降到 ≈2.4 s，45 s 总预算内充裕）。
 *
 * ⚠️ **页宽 1000 只是「请求值」，实际以服务端返回条数为准**（向后兼容 / 容错，一字未改）：
 *   平台把单次返回条数压到更低（20 / 100 …）时**不丢行** —— 游标按**实际返回条数**推进、
 *   收尾判据是**空页**（**不看**「少于请求页宽」）；每页仍带稳定 `_id` 升序。实现见
 *   `fetchAllRowsDetailed`（其头注与循环内注释逐条写了这条口径）。
 */
export const CLOUD_PAGE_SIZE = 1000

/** 分页护栏（防止服务端异常时死循环）。**页数上限仍 100 —— 本单不改大**；按页宽 1000 计
 *  理论封顶 100 × 1000 ＝ 100,000 行，而现有 5 集合合计 ≈11,800 行只需 ≈12 页 ⇒ 护栏仍有
 *  8 倍以上余量（护栏只防死循环，不是行数配额）。 */
export const CLOUD_MAX_PAGES = 100

/* **v2 必修 2（分頁穩定次序）**：分頁**每一頁**都帶穩定次序 —— 按 `_id` 升序。
   為什麼非有不可：`skip/limit` 只在**全序**上才保證「窗口不重不漏」；不帶次序時服務端
   的構造次序一旦抖動，窗口就會重合 / 錯位（質檢實據：237 行讀成 223 唯一 / 14 重 / 14 漏）。 */
export const CLOUD_ORDER_FIELD = '_id'
export const CLOUD_ORDER_DIRECTION = 'asc'

/* **v2 必修 1（超時護欄）／v3 T1 調預算／本單再調 45 秒**：水合的**總預算**（預設 **45 秒**；
   可由構建期變數 `VITE_XIAI_CB_TIMEOUT_MS` 配 —— 缺省 / 非正數 / 非數字一律回落本常量）。覆蓋
   「SDK 裝載 / `init` / 匿名登錄 / 每一頁查詢」全部階段：**任一階段超預算 ⇒ 判失敗**
   （`reason: 'TIMEOUT'`）—— 與 `SDK_UNAVAILABLE` / `ANONYMOUS_LOGIN_FAILED` **同一條失敗狀態機**
   ⇒ 數據層自動回落本地實現。**不得讓頁面無限 pending**（質檢實據：400 ms 後仍 pending ⇒ 長期空態）。

   **預算演進（三段，皆有實據）**：
   · **8 秒（v1）→ 20 秒（v3 T1，線上 E2E 實據 2026-09-28）**：冷緩存首次加載的**最壞路徑**
     ＝「獨立 SDK 塊（實測 758,535 B ＝ 750.5 KiB，另存 `assets/index.esm-*.js`，與主 bundle 分離）
     ＋ `init` ＋ 匿名登錄 ＋ 三集合分頁（每頁 79 行、服務端上限 20 ⇒ 4 頁/集合，共 12 次查詢）」；
     750 KiB 在 3 Mbit/s（≈375 KiB/s）上光下載就 ~2 s、500 kbit/s 上 ~12 s，再疊建連 / 登錄 /
     12 次查詢 ⇒ 典型 3–10 s、冷緩存弱網 15–25 s。8 秒會把「本來能成功」的加載判成 TIMEOUT
     ⇒ 靜默回落 8 行本機示範資料（線上實據：廣場穩定顯示「共 8 枚」而雲端實有 79 枚）。
   · **20 秒 → 45 秒（本單，2026-11 實測）**：數據已從 74 枚長到 **1,251 枚** —— 5 集合行數
     1,251 + 1,741 + 6,439 + 570 + 1,742 ≈ **11,800 行**。舊頁寬 100 ⇒ ≈118 頁，實測約
     **5 請求/秒 ⇒ ≈24 s > 20 s** ⇒ 游客態**必然 TIMEOUT**、整站回落本機示範資料（現場實據：
     131 個請求全 200 卻仍報「雲端資料暫時未能讀取」＝ **命中水合超時，不是集合讀不到**）。
     頁寬提到 1000 後全量水合只需 ≈12 頁（≈2.4 s 往返），但 SDK 塊下載 / 匿名登錄 / 弱網抖動仍要
     餘量 ⇒ **45 秒**；它仍**是有界的**（不會無限 pending）。
   · **取值參照不是猜的**：`VITE_XIAI_CB_TIMEOUT_MS` 由構建期注入，`cloudBaseTimeoutMs()` 只認
     正數有限值（見該函數），配置缺失 / 非法一律回落到本常量 ⇒ **缺省 45 s**。
   · **與重試 / 階段預算對齊（本單）**：重試預算 `CLOUD_HYDRATE_RETRY_BUDGET_MS`（30 s）＋ 首輪
     `sdk-load` 上限（12 s）＋ 重試延遲（0.8 s）≈ **42.8 s ≤ 45 s** ⇒ 兩輪合計仍不越本總預算；
     各階段預算見 `CLOUD_STAGE_BUDGET_MS`（各自再 min 上本輪剩餘 ⇒ 永不超總預算）。 */
export const CLOUD_HYDRATE_TIMEOUT_MS = 45000

/**
 * **CloudBase SDK app 級超時**（傳給本文件 `sdk.init({ timeout })`）。
 *
 * 為什麼要顯式設：官方 FAQ 明言「使用 SDK 時，**SDK 默認超時是 15 秒**，與函數超時取較短者生效」。
 * 也就是說即使我們自己的外層預算放到 120 秒，SDK 內建那道 15 秒仍會先把請求掐掉
 * ⇒ 想讓長跑的呼叫活下來，**只能在 `init` 配置裡覆蓋**（`callFunction(t, e, n)` 不收 per-call
 * timeout，請求層的 `timeout` 全部來自 app 級配置下傳 ⇒ init 是唯一入口）。
 *
 * **對本文件既有行為零變化**（這是本常量的硬約束，不是副作用）：本文件的 `sdk.init` 只服務
 * **讀面水合**（匿名登錄 ＋ 逐集合分頁查詢），每一段 `await` 都被 `withBudget` 釘住——
 * 總預算 `CLOUD_HYDRATE_TIMEOUT_MS`（45 秒）＋ 分階段預算 `CLOUD_STAGE_BUDGET_MS`
 * （`sdk-load` 12 s / `anonymous-login` 8 s / 單頁 `query` 15 s，各自再 min 上本輪剩餘）。
 * 外層到點就抛 `CloudTimeoutError` ⇒ SDK 那層根本沒機會跑到 120 秒。抬高它只是**摘掉一道
 * 會在 15 秒先於外層預算動手的硬上限**，讓「外層還沒判死、SDK 先掐斷」這種錯配不再可能。
 *
 * 注意：**不得**與水合預算 `CLOUD_HYDRATE_TIMEOUT_MS`（45 秒，見其頭注）混為一談——
 * 後者是我們自己的牆鐘預算，前者只是把 SDK 內建的硬上限抬高到「不會先於外層預算掐斷」。
 *
 * ⚠️ **長跑路線不在此文件**：`ai-enhance-face`（要跑 20–60 秒，外層預算 120000 由
 * `services/aiEnhance.js::AI_ENHANCE_TIMEOUT_MS` 透傳）走的是 `data/cloudbaseFn.js` 的
 * `callCloudFunction` → **那份檔案自己的 `sdk.init`（另起一個 app 實例）**。那條路要真正跑完，
 * 需要在 `cloudbaseFn.js` 的 `init` 裡做同樣的覆蓋；**本單按約束只改本文件**，故那一處仍待處理。
 */
export const CLOUD_SDK_TIMEOUT_MS = 120000

/**
 * **按階段預算（v3 T1；本單隨 45 s 總預算對齊）** —— 讓「SDK 塊下載 / 匿名登錄 / 單頁查詢」
 * **各自不被誤判為整體超時**。
 *
 * 形態：`每階段的實際等待上限 ＝ min(該階段預算, 本輪總預算剩餘)`。
 *   · 為什麼要分階段：預算內的失敗**幾乎總發生在 SDK 塊下載**（最大、最慢、冷緩存），
 *     而後面的登錄與查詢根本沒機會跑；只報一句「整體超時」也分不出是**慢**還是**壞**。
 *     分階段後：`CloudTimeoutError.stage`（`sdk-load` / `anonymous-login` / `<集合>@<游標>`）
 *     與狀態上的 `timeoutStage` 直接把**是哪一段**寫清楚。
 *   · 為什麼仍受總預算約束：每階段的上限還要 **min 上「本輪剩餘」** ⇒ 總牆鐘仍被總預算釘住
 *     （不會因為「每階段各自幾秒」把一次加載拖成三分鐘）。
 *   · 取值：`sdk-load` 12000（750 KiB ⇒ 62 KiB/s 的鏈路仍能在本階段內下完）、
 *     `anonymous-login` 8000（匿名登錄是單次往返，8 秒足夠；超過即視為鑑權面異常）、
 *     `query` **15000**（**單頁**查詢；本單把頁寬 100 → 1000 ⇒ 單頁載荷最多 ×10，
 *       8 s 在弱網上會把「還來得及」的單頁誤判成整體超時 ⇒ 抬到 15 s。
 *       仍受 `min(15000, 本輪剩餘)` 約束 ⇒ **抬單頁不抬總預算**，總牆鐘仍 45 s；
 *       多頁 × 15000 也不會發生 —— 總預算會先到）。
 *   · 對齊讀數：三階段上限 12 + 8 + 15 ＝ 35 s ≤ 45 s 總預算；重試輪另見
 *     `CLOUD_HYDRATE_RETRY_BUDGET_MS`（30 s ≤ 45 s 總預算）。
 */
export const CLOUD_STAGE_BUDGET_MS = Object.freeze({
  'sdk-load': 12000,
  'anonymous-login': 8000,
  query: 15000
})

/**
 * **冷啟動自動重試（v3 T1；本單隨 45 s 總預算對齊）**：`sdk-load` 階段超時 ⇒ **自動再來一輪**
 * （預算見下），且**這一輪不寫 `failed`**（狀態維持 `pending / HYDRATING_RETRY` ⇒ 視圖維持載入態，
 * **不回落本地種子**）。為什麼只認 `sdk-load`、只重試一次：
 *   · SDK 塊是**可緩存的靜態資源** ⇒ 第一次超時時那次下載**仍在後台繼續**（`withBudget`
 *     只放棄等待、不取消請求），第二輪多半命中瀏覽器 HTTP 緩存 ⇒ **第二輪是更便宜的一輪**；
 *   · 登錄 / 查詢超時代表**服務端或鑑權面異常**，重試只是把等待翻倍（**不重試**：
 *     立即走既有 `failed / TIMEOUT` ⇒ 回落本地，這正是「不把立即失敗拖成長等待」的守則）；
 *   · 只一次：最壞牆鐘 ＝ 首輪 `sdk-load` 上限 12 s ＋ 等待 0.8 s ＋ 重試輪 30 s ≈ **42.8 s
 *     ≤ 45 s 總預算**（`CLOUD_HYDRATE_TIMEOUT_MS`）⇒ **兩輪合計也不越總預算**，之後仍是既有的
 *     `failed / TIMEOUT` 回落（有界，不會無限重試 / 無限 pending）。
 *
 * **為什麼由 12 s 抬到 30 s（本單）**：重試輪要**重跑整條水合**（SDK 裝載 → 登錄 → 全量分頁）。
 * 舊值 12 s ＝ `sdk-load` 階段上限 12 s ⇒ 重試輪若再次慢在裝載段，**登錄與查詢拿到 0 秒預算**
 * （`min(階段預算, 本輪剩餘)` 一到 0 就立刻判超時）⇒ 重試形同虛設。頁寬 1000後全量水合只要
 * ≈12 頁，30 s 足以讓重試輪真的跑完；且 12 + 0.8 + 30 ≈ 42.8 s 仍 ≤ 45 s ⇒ **重試預算不超過
 * 總預算**（本常量的硬約束：`CLOUD_HYDRATE_RETRY_BUDGET_MS ≤ CLOUD_HYDRATE_TIMEOUT_MS`）。
 */
export const CLOUD_HYDRATE_RETRY_BUDGET_MS = 30000
export const CLOUD_HYDRATE_RETRY_DELAY_MS = 800
/** 只有這幾個階段的超時會觸發自動重試（見上）。 */
export const CLOUD_RETRYABLE_TIMEOUT_STAGES = Object.freeze(['sdk-load'])

/* **Zang 實測裁定（fileID 形態）**：
   ✅ 成功形態 ＝ `cloud://<envId>.<bucket>/<對象鍵>`（真瀏覽器實測：SUCCESS + 簽名鏈接 + `<img>` 真載入）；
   ❌ 失敗形態 ＝ `cloud://<envId>/<對象鍵>` 與**裸對象鍵** ⇒ `STORAGE_FILE_NONEXIST`
   （報的是「文件不存在」而非權限錯 ⇒ 極易被誤當「無圖」靜默吞掉）。
   ⇒ 本層**一律按「envId + bucket + 對象鍵」構造**；bucket **走配置**（`VITE_XIAI_CB_STORAGE_BUCKET`），
   默認值 ＝ 下面這個**唯一一處**字面量（全倉只此一處，散落多處即判負）。 */
export const CLOUD_STORAGE_BUCKET_DEFAULT = '6c69-liwu-cny1313-d1gb2fukyb7cb19bb-1463728495'

/** 影像展示件对象键形态（mapping.md §3：`xiai/images/` 加 sha 前两位 加 `/` 加 sha 加 点加扩展名）。
 *  `jpg` / `jpeg` 为 §3.68 AI 产物引入（AI 修復产物族扩 jpeg；浏览器原生解码，不经服务端转码）。 */
export const IMAGE_OBJECT_KEY_PATTERN = /^xiai\/images\/([0-9a-f]{2})\/([0-9a-f]{64})\.(png|webp|jpg|jpeg)$/

/** 展示件容器 ↔ 扩展名（校验 storage_key 与行内 mime 是否自洽；**不改写**，只判）。
 *  `jpg` / `jpeg` 为 §3.68 AI 产物引入（AI 修復产物族扩 jpeg；浏览器原生解码，不经服务端转码）。
 *  ★ 本表与 `IMAGE_OBJECT_KEY_PATTERN` 的末位扩展名分支是**一对**：改一处必改另一处 ——
 *  `cloudBaseObjectKeyOf` 的一致性校验（`IMAGE_EXT_MIME[ext] !== declared ⇒ ''`）只认这张表，
 *  单边扩展会让**完全合法的行**回空串 ⇒ 读面拿不到对象键 ⇒ 页面「影像暫時無法顯示」
 *  （§3.68 实测事故形态：PATTERN 已扩 jpeg、本表漏扩 ⇒ 数据行正确而影像不显示）。
 *  三处一致性守卫（PATTERN 命中 ＋ 本表有值 ＋ `cloudBaseObjectKeyOf` 拿回原键 ＋ 负对照
 *  ＋ 两集合相等静态门）见 `scripts/verify-object-key-pattern.mjs` C 段。 */
export const IMAGE_EXT_MIME = Object.freeze({
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg'
})

/** 对象字节内存缓存条数上限（同一枚印章的卡片 + 详情页会各取一次 ⇒ 免重复下载）。 */
export const CLOUD_OBJECT_CACHE_LIMIT = 64

/* ---------------------------------------------------------------------------
   2. 构建期配置（字面量取值 ⇒ Vite 静态替换认得；Node 下缺 `import.meta.env` 不报错）
   --------------------------------------------------------------------------- */

function readEnv() {
  const env = import.meta.env || {}
  return {
    source: typeof env.VITE_XIAI_DATA_SOURCE === 'string' ? env.VITE_XIAI_DATA_SOURCE.trim() : '',
    envId: typeof env.VITE_XIAI_CB_ENV_ID === 'string' ? env.VITE_XIAI_CB_ENV_ID.trim() : '',
    region: typeof env.VITE_XIAI_CB_REGION === 'string' ? env.VITE_XIAI_CB_REGION.trim() : '',
    /** 可选：`cloud://<envId>.<bucket>/` **完整前缀覆盖**（最高优先；配了就用它，不再拼 bucket）。 */
    storagePrefix:
      typeof env.VITE_XIAI_CB_STORAGE_PREFIX === 'string' ? env.VITE_XIAI_CB_STORAGE_PREFIX.trim() : '',
    /** bucket 的**原始读数**（`undefined` ＝ 未提供 ⇒ 走默认桶；`''`/空白 ＝ **显式置空 ⇒ 配置错误**）。 */
    storageBucket: env.VITE_XIAI_CB_STORAGE_BUCKET,
    /** 可选：水合总预算（毫秒，字符串取回；解析见 `cloudBaseTimeoutMs()`）。 */
    timeoutMs: typeof env.VITE_XIAI_CB_TIMEOUT_MS === 'string' ? env.VITE_XIAI_CB_TIMEOUT_MS.trim() : '',
    keepProvenance: String(env.VITE_XIAI_CB_KEEP_PROVENANCE || '').toLowerCase() === 'true'
  }
}

/** 配置读数（**不含任何密钥**；envId 不是密钥，但也不在代码里写死 —— 只从构建期变量取）。 */
export function cloudBaseConfig() {
  const env = readEnv()
  return {
    source: env.source === 'cloudbase' ? 'cloudbase' : 'local',
    envId: env.envId,
    region: env.region,
    storagePrefix: env.storagePrefix === '' ? '' : env.storagePrefix.replace(/\/*$/, '/'),
    storageBucket: env.storageBucket,
    timeoutMs: env.timeoutMs,
    keepProvenance: env.keepProvenance
  }
}

/**
 * 影像存储配置读数（**fileID 构造的唯一真源**；诊断 / 取证 / 自检都可读）。
 *
 * 口径（Zang 实测裁定）：
 *   · `VITE_XIAI_CB_STORAGE_PREFIX` 显式给出 ⇒ **完整前缀覆盖**（`source: 'prefix'`），最高优先；
 *   · 否则 ⇒ `cloud://<envId>.<bucket>/`，bucket 取 `VITE_XIAI_CB_STORAGE_BUCKET`
 *     （`source: 'bucket-env'`）或**默认桶** `CLOUD_STORAGE_BUCKET_DEFAULT`（`source: 'bucket-default'`）；
 *   · **bucket 被显式置空 / 空白 ⇒ 配置错误**（`error: 'STORAGE_BUCKET_MISSING'`）：
 *     此时 `cloudBaseFileIdOf()` 返回 `''`、影像读取走**显式结构化失败**（绝不静默成「无图」），
 *     并把该错误**上报到状态**（`cloudBaseStatus().storage.error`），便于线上排障。
 *   · envId 缺位 ⇒ 整体视为未配置（水合根本不启动）。
 * @returns {{envId:string, bucket:string, prefix:string, source:string, error:string, message:string}}
 */
export function cloudBaseStorageConfig() {
  const env = readEnv()
  const explicitPrefix = env.storagePrefix === '' ? '' : env.storagePrefix.replace(/\/*$/, '/')
  if (explicitPrefix) {
    return { envId: env.envId, bucket: '', prefix: explicitPrefix, source: 'prefix', error: '', message: '' }
  }
  const provided = typeof env.storageBucket === 'string'
  const raw = provided ? env.storageBucket.trim() : ''
  if (provided && raw === '') {
    return {
      envId: env.envId,
      bucket: '',
      prefix: '',
      source: 'bucket-env',
      error: 'STORAGE_BUCKET_MISSING',
      message: '影像儲存空間未配置（bucket 被置空），影像暫時無法顯示；請檢查 VITE_XIAI_CB_STORAGE_BUCKET'
    }
  }
  const bucket = raw || CLOUD_STORAGE_BUCKET_DEFAULT
  return {
    envId: env.envId,
    bucket,
    prefix: `cloud://${env.envId}.${bucket}/`,
    source: provided ? 'bucket-env' : 'bucket-default',
    error: '',
    message: ''
  }
}

/**
 * 影像存储配置错误的**结构化拒绝**（`null` ＝ 无错误 ⇒ 放行）。
 * 用途：影像读取路径在**构造 fileID 之前**先过这道门 ⇒ 配置错误**显式失败**，不静默成「无图」。
 * @returns {null|{ok:false, reason:'STORAGE_BUCKET_MISSING', message:string}}
 */
export function cloudBaseFileIdDenial() {
  const storage = cloudBaseStorageConfig()
  if (!storage.error) return null
  return { ok: false, reason: storage.error, message: storage.message }
}

/**
 * 水合总预算（毫秒）。口径：`VITE_XIAI_CB_TIMEOUT_MS` 缺失 / 非正数 / 非数字 ⇒
 * 回落默认 `CLOUD_HYDRATE_TIMEOUT_MS`（**45 秒**；为什么是 45 s 见该常量的头注）；**不设「0 ＝ 無限」的暗门**
 * （那样的配置错误会让页面又变回「无限 pending」）。
 */
export function cloudBaseTimeoutMs() {
  const raw = cloudBaseConfig().timeoutMs
  const parsed = Number(raw)
  if (raw === '' || !Number.isFinite(parsed) || parsed <= 0) return CLOUD_HYDRATE_TIMEOUT_MS
  return Math.round(parsed)
}

/** 是否**已配置** CloudBase 读取面（开关打开 **且** envId 非空）⇒ 未配置即回落本地实现。 */
export function cloudBaseConfigured() {
  const config = cloudBaseConfig()
  return config.source === 'cloudbase' && config.envId !== ''
}

/* ---------------------------------------------------------------------------
   3. 状态（响应式；页面零改动所需）
   --------------------------------------------------------------------------- */

const stateRef = shallowRef('off') /* off | pending | ready | failed */
const snapshotRef = shallowRef(null)
const statusRef = shallowRef({
  state: 'off',
  reason: 'NOT_CONFIGURED',
  message: '未配置 CloudBase 数据源，使用本地实现',
  envId: '',
  counts: { seals: 0, faces: 0, images: 0, correctionsPublic: 0, correctionSummaries: 0, publishers: 0 },
  /* **空集诊断（§3c）**：`emptyVerified` ＝ 诚实空态（云端 0 行 + 本地也空 ⇒ 不回落）；
     `emptySuspect` ＝ 可疑空集（云端 0 行 + 本地有数据 ⇒ 已走失败状态机回落本地）。 */
  emptyVerified: [],
  emptySuspect: [],
  /* **逐集合降级读数（本单）**：一轮水合里「集合不存在 / 查询抛错 ⇒ 仅该集合置空集」的两份同源
     读数 —— `unavailable` ＝ 被降级的**集合键**数组（如 `['publishers']`）；`diagnostics` ＝
     同一事实的**诊断量**（键形如 `publishers_unavailable`、值 `1`）。两者都只在本轮内有效
     （新一轮 `pending` 即清零），**不改变任何 reason 字面值、不进失败状态机**。 */
  unavailable: [],
  diagnostics: {},
  /* **v3 T1（阶段预算 / 冷启动重试）读数**：`attempt` ＝ 本轮是第几轮（1 首轮 / 2 自动重试轮）；
     `timeoutStage` ＝ **最近一次阶段超时的阶段名**（`sdk-load` / `anonymous-login` / `<集合>@<游标>`）。
     生命周期（**与实现的真实取值序列逐字对齐**；读数见 `qa/probes/probe-c-timeoutstage.mjs` 的
     ①②③④ 四处采样，本字段**不采信旧口径**）：
       ① 阶段超时**即写入** —— `scheduleHydrationRetry()`（重试窗口内）与 `fail('TIMEOUT')`（终态）都带它；
       ② **重试窗口内仍看得到**「是哪个阶段触发了本次重试」（如 `sdk-load`）；
       ③ **新一轮起跑即被本轮清空** —— `hydrate()` 的 `pending` 状态写入自带 `timeoutStage: ''`
          ⇒ 重试轮进行中该字段为 `''`（此时归因由 `reason: 'HYDRATING_RETRY'` ＋ `attempt: 2` 承载）；
       ④ 被下一次超时**覆盖**；成功落定（`ready`）或 `resetCloudBaseSource()` 亦清空；
          终态 `failed / TIMEOUT` 上**保留**触发该次失败的那个阶段（排障要看的就是它）。
     空串 ⇒ 当下不在「重试窗口 / 超时终态」位置，或自上次清空以来没有发生过阶段超时。 */
  attempt: 0,
  timeoutStage: '',
  fetchedAt: ''
})

function setStatus(state, patch = {}) {
  stateRef.value = state
  const storage = cloudBaseStorageConfig()
  /* **影像存储配置随状态一并上报**（Zang 裁定）：bucket 被显式置空 ⇒
     `cloudBaseStatus().storage.error === 'STORAGE_BUCKET_MISSING'` 在**每个**状态读数上都看得见
     （不必等「图没出来」才反推；也绝不让配置错误静默成「无图」）。 */
  statusRef.value = {
    ...statusRef.value,
    state,
    storage,
    warnings: storage.error ? [`${storage.error}: ${storage.message}`] : [],
    ...patch
  }
}

/** 数据源状态读数（**响应式**；诊断 / 取证 / 页面空态均可读）。 */
export function cloudBaseStatus() {
  return statusRef.value
}

/** 读取面是否由云端接管（`pending` 也算接管 ⇒ 不回落到本地种子，见 `db.js::readCollection`）。 */
export function cloudBaseActive() {
  const state = stateRef.value
  return state === 'pending' || state === 'ready'
}

/**
 * **数据层读取入口**（`data/db.js` 只消费这一个函数；**同步、零网络**）。
 * @param {string} collectionKey 本地集合键（`seals` / `faces` / `images`）
 * @returns {{state:string, rows:Array<object>|null}} `ready` ⇒ 云端行；其余 ⇒ `rows: null`
 */
export function cloudBaseReadOf(collectionKey) {
  if (!CLOUD_COLLECTION_KEYS.includes(collectionKey)) return { state: 'off', rows: null }
  const state = stateRef.value
  if (state !== 'ready') return { state, rows: null }
  const snapshot = snapshotRef.value
  if (!snapshot) return { state, rows: null }
  const rows = snapshot[collectionKey]
  return { state, rows: Array.isArray(rows) ? rows : [] }
}

/** 云端快照（`ready` 后可用；**只读**）。 */
export function cloudBaseSnapshot() {
  return snapshotRef.value
}

/* ---------------------------------------------------------------------------
   3b. **超时护栏（v2 必修 1 ／ v3 T1 分阶段）**：预算内必须落定；超时即判失败 ⇒ 归入既有失败状态机
   ---------------------------------------------------------------------------
   形态纪律：`withBudget()` 包住**每一个**可能不落定的 await（SDK 装载 / 匿名登录 / 单页查询），
   每阶段的等待上限 ＝ **min(该阶段预算, 总预算剩余)** ⇒ ① 单阶段不会被误判成整体超时
   （见 `CLOUD_STAGE_BUDGET_MS`），② 总墙钟仍被总预算钉住（量级上）＋ 少量计时器开销。
   超时**不向外抛**：`startHydrationRound()` 的 catch 把它转成 `failed / TIMEOUT`
   （`sdk-load` 阶段先自动重试一轮，见 `CLOUD_HYDRATE_RETRY_*`），
   与 `SDK_UNAVAILABLE` / `ANONYMOUS_LOGIN_FAILED` 走**同一条**回落路径（数据层 ⇒ 本地实现）。
   --------------------------------------------------------------------------- */

/** 超时判负的专用错误（**不向外抛**给调用方；只在内部被转成结构化 `failed` 状态）。 */
export class CloudTimeoutError extends Error {
  constructor(stage, budgetMs) {
    super(`CloudBase 階段「${stage}」超時（上限 ${budgetMs} ms）`)
    this.name = 'CloudTimeoutError'
    this.stage = stage
    this.budgetMs = budgetMs
  }
}

/**
 * **阶段预算解析（纯函数，可单测）**：`min(该阶段预算, 本轮总预算剩余)`。
 *
 * 阶段名口径：`sdk-load` / `anonymous-login` / 其余一律按**单页查询**（`<集合>@<游标>`，如
 * `xiai_seals@0`）⇒ 取 `query` 预算。
 * @param {string} stage 阶段名
 * @param {number} remainingMs 本轮的剩余预算（毫秒）
 * @returns {number} 该阶段实际等待上限（毫秒；≤ 0 ⇒ 调用方**立刻**判超时、不发起该阶段）
 */
export function cloudStageBudgetMs(stage, remainingMs) {
  const left = Number(remainingMs)
  if (!Number.isFinite(left) || left <= 0) return 0
  const name = String(stage || '')
  const key = name === 'sdk-load' || name === 'anonymous-login' ? name : 'query'
  const cap = CLOUD_STAGE_BUDGET_MS[key]
  return Math.min(Number.isFinite(cap) && cap > 0 ? cap : left, left)
}

/**
 * 在**阶段预算 ∧ 总预算剩余**内等待某阶段（等待上限见 `cloudStageBudgetMs()`）。
 * 剩余不足（≤ 0）⇒ **立刻**判超时、**不发起**该阶段（避免"超时后还继续发请求"）。
 * `deadline === 0` ⇒ 视为未设预算（不设限；只在测试里出现）。
 */
function withBudget(promise, deadline, stage) {
  if (!deadline) return Promise.resolve(promise)
  const ms = cloudStageBudgetMs(stage, deadline - Date.now())
  if (ms <= 0) return Promise.reject(new CloudTimeoutError(stage, 0))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CloudTimeoutError(stage, ms)), ms)
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

/* ---------------------------------------------------------------------------
   3c. **可疑空集（CLOUD_EMPTY_SUSPECT）**：云端 0 行 ⇒ 必须**分辨**「真空」还是「被挡」
   ---------------------------------------------------------------------------
   为什么非有不可（真环境实测 + TCB 行为）：CloudBase 数据库**安全规则对未授权读不报错，
   而是静默返回 0 行**；而本层原先只在 `QUERY_FAILED`（真抛错）时回落 ⇒ 万一根权限被改 /
   环境配错，线上会稳定显示**空广场且无错误信号**（静默失败面，比报错更难查）。
   判据（机械可判，只看两个读数 —— 云端行数 / 本地同集合行数）：
     · 云端某集合读到 **0 行** 且**本地同集合有数据** ⇒ 判为**可疑** ⇒ reason
       `CLOUD_EMPTY_SUSPECT` ⇒ **走既有失败状态机回落本地实现**（与 `QUERY_FAILED` **同一路径**：
       `fail()` ⇒ `failed` ⇒ `db.js::readCollection` 的非 ready 分支），并把诊断字段
       （集合名 / 云端行数 / 本地行数）**上报到状态**（`status.emptySuspect`）；
     · 云端 **0 行** 且**本地同集合也为空** ⇒ **诚实空态**：`ready`、该集合 0 行、
       **不回落**（本地无数据可信、回落只会把**本机种子数据**当云端数据交出 ⇒ 禁止）；
       只在状态里留痕（`status.emptyVerified`）。
   纪律：本判定**只读不写** —— 读本地走 `readKey()`，**不调** `ensureSeed()`、**不灌**种子、
   **不写** localStorage；不改变 v2 既有语义（超时护栏 / fileID 形态 / 分页稳定次序 /
   本地同 `_id` 覆盖层**一字未动**）；只影响 `seals` / `faces` / `images` 三个集合。
   **例外（r2 读面接线）**：公开投影集合 `correctionsPublic` **豁免**本判定（见
   `CLOUD_EMPTY_VERDICT_EXEMPT`）—— 它的本机行只是自写的展示缓存，云端 0 行是合法空态，
   不得据此判可疑、更不得让整站回落本地。
   --------------------------------------------------------------------------- */

/** 可疑空集的**结构化 reason**（与 `QUERY_FAILED` 共用同一条失败状态机）。 */
export const CLOUD_EMPTY_SUSPECT = 'CLOUD_EMPTY_SUSPECT'

/**
 * **不参与「可疑空集 ⇒ 回落」判定的集合**（r2 读面接线新增）。
 *
 * 为什么：`seals` / `faces` / `images` 是**藏品本体**——云端 0 行而本机有数据，意味着
 * 读权限 / 配置被挡（可疑），必须回落本地而不是显示空广场。而 `correctionsPublic` 是
 * **公开投影面**：它的「本机数据」只是我们自己写的**展示缓存**（采纳镜像），云端 0 行
 * 是**合法空态**（还没有任何采纳，或投影集合尚未建立）⇒ 若按同一判据判可疑，会把
 * 「本机缓存有一行、云端还没同步」误判成权限事故、进而**让整站回落本地种子**（把三个
 * 本体集合一起拖下水）。故本集合**恒走诚实空态**（不回落、不冒充）。
 *
 * **印人集合同此豁免（person-model）**：`persons` / `personProposals` 是**待人工新建**的
 * 新集合（云控制台动作）——集合尚未建立时云端恒 0 行，而本机镜像可能已有采纳 / 提案行；
 * 若判可疑会让**整站**回落本地种子 ⇒ 一律**恒走诚实空态**（印人选人控件退化为空集，
 * 不影响藏品本体展示）。
 */
export const CLOUD_EMPTY_VERDICT_EXEMPT = Object.freeze([
  'correctionsPublic',
  'correctionSummaries',
  'persons',
  'personProposals',
  /* **印人批 2 前置（v1.54）**：`personImports` 亦为**待人工新建**的集合 ——
     集合未建立 / 尚未接线时云端恒 0 行；若判可疑会让整站回落本地种子 ⇒ 一律恒走诚实空态。 */
  'personImports',
  /* **印章批 3（v1.55）**：`sealImports` 亦为**待人工新建**的集合（云控制台动作）——
     集合未建立 / 尚未接线时云端恒 0 行（本机镜像可能已有采纳 / 导入行）；若判可疑会让
     整站回落本地种子 ⇒ 一律恒走诚实空态。 */
  'sealImports',
  /* **item 通道切片 A（v1.61）**：`items` / `itemImports` 亦为**待人工新建**的集合 ——
     集合未建立 / 尚未接线时云端恒 0 行（本机镜像可能已有采纳 / 导入行）；若判可疑会让
     整站回落本地种子 ⇒ 一律恒走诚实空态。 */
  'items',
  'itemImports',
  /* **出版社（publisher）（本单读面接线）**：`xiai_publishers` 是**新建集合**（可能尚未建 /
     尚未播种）⇒ 集合未建立时云端恒 0 行（本机镜像可能已有管理员写入的行）；若判可疑会让
     **整站**回落本地种子 ⇒ 与 `persons` / `items` 同尺**恒走诚实空态**。
     读不到（查询抛错）时另有**逐集合降级**（`hydrate()`：仅该集合置空集 ＋
     `publishers_unavailable` 诊断量），两道都不拖垮整轮。 */
  'publishers'
])

/**
 * 本地同集合的**现有行数**（**只读**：不灌种子、不写存储、不碰其它集合）。
 * @param {string} collectionKey 本地集合键（`seals` / `faces` / `images`）
 * @returns {number} 行数（非本层接管的键 / 非数组 / 缺键 ⇒ 0）
 */
export function cloudBaseLocalRowCount(collectionKey) {
  if (!CLOUD_COLLECTION_KEYS.includes(collectionKey)) return 0
  const storageKey = STORAGE_KEYS[collectionKey]
  if (!storageKey) return 0
  const rows = readKey(storageKey)
  return Array.isArray(rows) ? rows.length : 0
}

/**
 * 云端读数的**空集裁定**（诊断字段：集合名 / 云端行数 / 本地行数）。
 *
 * `exempt`：本集合是否**豁免**可疑判定（见 `CLOUD_EMPTY_VERDICT_EXEMPT` —— 公开投影面
 * 恒走诚实空态）。豁免集合 `suspect` 恒为 `false`。
 * @param {string} collectionKey 本地集合键
 * @param {Array<object>} cloudRows 本次云端读回的行
 * @returns {{key:string, collection:string, cloud:number, local:number, suspect:boolean, exempt:boolean}}
 *   `suspect === true` ⇒ 云端 0 行而本地有数据（可疑 ⇒ 回落）；`cloud === 0 && !suspect`
 *   ⇒ 诚实空态（不回落）。
 */
export function cloudEmptyVerdict(collectionKey, cloudRows) {
  const cloud = Array.isArray(cloudRows) ? cloudRows.length : 0
  const local = cloudBaseLocalRowCount(collectionKey)
  const exempt = CLOUD_EMPTY_VERDICT_EXEMPT.includes(collectionKey)
  return {
    key: collectionKey,
    collection: CLOUD_COLLECTIONS[collectionKey] || '',
    cloud,
    local,
    suspect: !exempt && cloud === 0 && local > 0,
    exempt
  }
}

/* ---------------------------------------------------------------------------
   4. 行形状归一（**按 mapping.md**；只做空值与别名，不做业务值改写）
   --------------------------------------------------------------------------- */

const text = (value) => (value === null || value === undefined ? '' : String(value))
/** 取第一个**确实有值**的键（注意：`0` 是合法值 ⇒ 不得用 `||` 兜底把它吃掉）。 */
const firstOf = (...values) => values.find((value) => value !== undefined && value !== null)
const num = (value) => (value === null || value === undefined || value === '' ? null : Number(value))
const intOrNull = (value) => {
  const parsed = num(value)
  return parsed === null || !Number.isFinite(parsed) ? null : Math.round(parsed)
}
/**
 * **人物年份归一（S4-D）**：整数或 `null`；**缺值的两种形状 `0` 与 `null` 一律归空 `null`**
 * （`0` 不是公元元年，是「缺值」的另一种写法 —— 上屏必须与 `null` 同样返空串 / 空分期）。
 * 与 `intOrNull` 的差别只在 `0`：`intOrNull(0) → 0`，本函数 `0 → null`。
 */
const personYearOrNull = (value) => {
  const parsed = intOrNull(value)
  return parsed === null || parsed === 0 ? null : parsed
}
const boolOrFalse = (value) => value === true

/** 归档区（`provenance`）按开关剥离；**其余键逐字保留**。 */
function withoutArchive(doc, keepProvenance) {
  if (keepProvenance) return { ...doc }
  const out = { ...doc }
  delete out.provenance
  return out
}

/**
 * 印章行（`xiai_seals` → 本地 `seals` 行形状，见 mapping.md §2.1）。
 * `stamp_id` / `id` 一律字符串；文本 NULL ⇒ `''`；`shape` / `author` 缺列 ⇒ `''`（**不臆造**）。
 */
export function normalizeSealRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const stampId = text(firstOf(row.stamp_id, row.id))
  return {
    ...row,
    _id: text(row._id),
    stamp_id: stampId,
    id: stampId,
    sealGroupId: text(row.sealGroupId),
    seal_name: text(row.seal_name),
    name: text(row.seal_name),
    transcription: text(row.transcription),
    dynasty: text(row.dynasty),
    seal_type: text(row.seal_type),
    category: text(row.seal_type),
    seal_style: text(row.seal_style),
    material: text(row.material),
    shape: text(row.shape),
    author: text(row.author),
    asset_kind: text(row.asset_kind),
    review_status: text(row.review_status),
    source: text(row.source),
    uploaded_by: text(row.uploaded_by),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at)
  }
}

/** 印面行（`xiai_faces` → 本地 `faces` 行形状，见 mapping.md §4）。 */
export function normalizeFaceRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const sealId = text(firstOf(row.sealId, row.stamp_id))
  const id = text(firstOf(row.id, row._id))
  return {
    ...row,
    _id: text(row._id),
    id,
    sealId,
    stamp_id: sealId,
    kind: text(row.kind),
    face_image_id: row.face_image_id === null || row.face_image_id === undefined ? null : String(row.face_image_id),
    edge_image_ids: Array.isArray(row.edge_image_ids) ? row.edge_image_ids.map((item) => String(item)) : [],
    material: text(row.material),
    seal_name: text(row.seal_name),
    dynasty: text(row.dynasty),
    seal_type: text(row.seal_type),
    transcription: text(row.transcription),
    face_style: text(row.face_style),
    author: text(row.author),
    /* **影面新增鍵（原樣收，值域不封閉）**：`image_source_kind`（`yt` / `ytsw` / `yzbk`）。 */
    image_source_kind: text(row.image_source_kind),
    created_at: text(row.created_at),
    updated_at: text(firstOf(row.updated_at, row.created_at))
  }
}

/**
 * 影像行（`xiai_images` → 本地 `images` 行形状，见 mapping.md §3）。
 * 关键读取面字段**逐字读回**：`storage`（既有取值 `server`）、`storage_key`、`binary_migrated`、
 * `authority_rel_path`（空串）、`sha256`（digest 锚）；缺列的四个色彩事实键 ⇒ `null`（**不猜**）。
 */
export function normalizeImageRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const stampId = text(firstOf(row.stamp_id, row.sealId))
  const id = text(row.id || row._id)
  return {
    ...row,
    _id: text(row._id),
    id,
    stamp_id: stampId,
    sealId: stampId,
    kind: text(row.kind),
    seq: intOrNull(row.seq),
    sha256: text(row.sha256),
    bytes: num(row.bytes),
    bytesLength: num(firstOf(row.bytesLength, row.bytes)),
    width: num(row.width),
    height: num(row.height),
    colorMode: text(firstOf(row.colorMode, row.color_mode)),
    color_mode: text(firstOf(row.color_mode, row.colorMode)),
    colorType: row.colorType === undefined ? null : row.colorType,
    bitDepth: row.bitDepth === undefined ? null : row.bitDepth,
    paletteEntries: row.paletteEntries === undefined ? null : row.paletteEntries,
    neutral: row.neutral === undefined ? null : row.neutral,
    mime: text(row.mime),
    ownerType: text(row.ownerType),
    ownerId: text(row.ownerId),
    storage: text(row.storage),
    storage_key: text(row.storage_key),
    authority_rel_path: text(row.authority_rel_path),
    binary_migrated: boolOrFalse(row.binary_migrated),
    source: text(row.source),
    uploaded_by: text(row.uploaded_by),
    /* **印譜歸屬（裁定件 `docs/book-catalog-ruling-2026-11-14.md` §1.2｜本單）**：
       `xiai_images.book_id` —— **单值**（一张影像至多一本书；不是数组）。**空值归一为 `null`**
       （`null` / `''` / 缺键一律 `null` ＝ 未归属），**不猜、不补编**。
       **仅管理员可见**：本字段只随影像行读出（管理员读面）；**不得**进入任何普通用户可见的
       卡片 / DTO（与浏览量「卡片不显示」同口径）。 */
    book_id: text(row.book_id) || null,
    /* **影像可见性（2026-11-15 E1 裁定）**：只认逐字 `'hidden'`，缺键 / 空值 / 表外取值一律
       归一为 `'visible'`（旧行不得因本单消失）。判据单点 ＝ `imageVisibilityOf`。 */
    visibility: imageVisibilityOf(row),
    /* **影像准入（2026-11-17 `marked`）**：归一为**布尔**（缺键 ⇒ `false`；哨兵行
       `storage === 'bundled'` ⇒ `true`）。判据单点 ＝ `imageMarkedOf`。
       `marked_by` / `marked_at` 只做空值归一（**不猜、不补**；未标记时为空串）。 */
    marked: imageMarkedOf(row),
    marked_by: text(row.marked_by),
    marked_at: text(row.marked_at),
    created_at: text(row.created_at)
  }
}

/**
 * **影像可见性（`xiai_images.visibility`｜2026-11-15 E1 裁定）**
 * ============================================================================
 * 裁定口径：同一个印面会有**两张图** ——
 *   · **原图（裁切 TIFF）标 `hidden`**（仅管理员可见）；
 *   · **精修件标 `visible`**；
 *   · **没有精修件时，原图必须 `visible`**（不变量，见 `filterImageRowsForViewer` 的提升分支）。
 *
 * 读面纪律（本文件是**唯一**判据点，页面 / 组件不得自判）：
 *   ① **管理员全取**（含 `hidden` 行）；
 *   ② **非管理员**读不到 `visibility === 'hidden'` 的行；
 *   ③ **缺该键的行一律当 `visible`** —— 旧行（`visibility` 键尚未写入）不得因本单突然消失；
 *   ④ 表外取值（`''` / `null` / `'HIDDEN'` / 手改垃圾）**也当 `visible`** —— 只有逐字 `'hidden'`
 *      才藏；这条是「宁可露出也不能凭空少一张」的正向护栏。
 *
 * 不变量实现选择（第 5 条，二选一）：**自动把原图当 visible**（读面提升），理由：
 *   · 写面「结构化拒绝」需要**跨集合**知道该面是否另有 `visible` 行，而两张图是**两次独立写**
 *     （先原图、后精修）⇒ 第一次写时「还没有精修件」恒真 ⇒ 拒绝会让正确流程第一步就走不通；
 *   · 读面提升只在「该 `(stamp_id, kind)` 组**一张 `visible` 都没有**」时才把**序号最小的那张**
 *     当 `visible` 交出（确定性，不随机挑）⇒ 面永远有图可显示，且**不会**把已正确的组改动。
 *     **取数范围（本单 2026-11-25 校正）**：「有没有 `visible`」在**全量行（准入前）**上判 ——
 *     `marked`（准入）与 `visibility`（展示形态）是两道门、**不互相代判**；**提升候选**仍只在
 *     已标记行内取。详见 `filterImageRowsForViewer` ④。
 * ============================================================================
 */

/** 可见性取值（与云函数 `lib/ops.js::IMAGE_VISIBILITY_VALUES` 逐字同值）。 */
export const IMAGE_VISIBILITY = Object.freeze({ VISIBLE: 'visible', HIDDEN: 'hidden' })

/** 可见性值域（封闭二值）。 */
export const IMAGE_VISIBILITY_VALUES = Object.freeze([IMAGE_VISIBILITY.VISIBLE, IMAGE_VISIBILITY.HIDDEN])

/** 缺键 / 表外取值时的**缺省语义**（`visible`；旧行不得消失）。 */
export const IMAGE_VISIBILITY_DEFAULT = IMAGE_VISIBILITY.VISIBLE

/** AI 修復产物的 `source` 字面（与云函数 `lib/aiEnhanceDiscard.js::AI_ENHANCE_SOURCE` 逐字同值）。 */
export const IMAGE_SOURCE_AI_ENHANCE = 'ai_enhance'

/**
 * 行上的可见性（缺键 / 空值 / 表外取值 ⇒ `'visible'`）。
 * @param {object} row 影像行（云行或本机行）
 * @returns {'visible'|'hidden'}
 */
export function imageVisibilityOf(row) {
  const raw = text(row && row.visibility)
  return IMAGE_VISIBILITY_VALUES.indexOf(raw) === -1 ? IMAGE_VISIBILITY_DEFAULT : raw
}

/** 是否 `hidden`（**逐字**才真；`imageVisibilityOf` 已把表外值折叠成 `visible`）。 */
export function isHiddenImageRow(row) {
  return imageVisibilityOf(row) === IMAGE_VISIBILITY.HIDDEN
}

/**
 * 是否「**`hidden` 的 AI 产物**」（`source` 逐字 `'ai_enhance'` 且 `visibility` 逐字 `'hidden'`）。
 *
 * **AC-869（2026-11-25）**：这类行**永不作为读面提升候选** —— 「可见性提升分支不得交出
 * `hidden` 的 AI 产物」。**只挡候选集**：已 `visible` 的 AI 产物照旧原样透传（正对照）；
 * 非 AI 来源的 `hidden` 行提升行为不变（仍只受 `filterImageRowsForViewer` ④ 之二的存在性
 * 判据约束）。`visibility` 缺键 / 表外值仍按 `imageVisibilityOf` 归一为 `visible` ⇒ 不算
 * （「含缺键按 `visible`」的口径一字未改）。
 * @param {object} row 影像行（云行或本机行）
 * @returns {boolean}
 */
export function isHiddenAiEnhanceRow(row) {
  return text(row && row.source) === IMAGE_SOURCE_AI_ENHANCE && isHiddenImageRow(row)
}

/**
 * **影像准入（`xiai_images.marked`｜Kevin 2026-11-17 裁定）**
 * ============================================================================
 * 口径：`visibility` ＝ **展示形态**（主图 `hidden`、精修件 `visible`）；
 * `marked` ＝ **准入**（**xiai 只读取已标记的影像**）。两者**语义不同、必须分开**，
 * 读面要**同时**满足（见 `filterImageRowsForViewer`）：
 *   · 非管理员只拿 `marked === true` 的行 —— **未标记对 xiai 等同「暂无影像」**；
 *   · **缺 `marked` 键的旧行一律当 `false`**（唯一例外见下：哨兵行）；
 *   · **哨兵豁免**：`storage === 'bundled'`（随包占位图 `img-placeholder-seal-no-image`）
 *     **恒视为已标记** —— 它是 UI 兜底，不得因未标记而消失；
 *   · 管理员**全取**（与 `visibility` 同一口径）。
 * 字段契约（三个扁平键，冻结）：`marked`（boolean）／`marked_by`（不透明 uid）／
 * `marked_at`（ISO）。**服务端唯一写点**＝云函数 `registerFaceImage`（客户端不得递）。
 * ============================================================================
 */

/** 准入缺省语义：**缺键一律当 `false`**（不是拒绝、不是抛错；只是「对 xiai 等同暂无影像」）。 */
export const IMAGE_MARKED_DEFAULT = false

/** 哨兵行的存储取值（随包资产，字节来自前端随包文件 ⇒ 恒可展示）。 */
export const IMAGE_STORAGE_BUNDLED = 'bundled'

/**
 * 是否哨兵行（`storage === 'bundled'`）—— **恒视为已标记**（UI 兜底，不得消失）。
 * @param {object} row 影像行
 * @returns {boolean}
 */
export function isBundledImageRow(row) {
  return text(row && row.storage) === IMAGE_STORAGE_BUNDLED
}

/**
 * 行上的准入（**只认布尔 `true`**；缺键 / `false` / 非布尔（`'true'` / `1` / `{}`）⇒ `false`）。
 * 哨兵行（`storage === 'bundled'`）**恒 `true`**。
 * @param {object} row 影像行（云行或本机行）
 * @returns {boolean}
 */
export function imageMarkedOf(row) {
  if (isBundledImageRow(row)) return true
  return Boolean(row && row.marked === true)
}

/** 是否已标记（＝ `imageMarkedOf` 的布尔形态；哨兵行恒真）。 */
export function isMarkedImageRow(row) {
  return imageMarkedOf(row) === true
}

/** 组键（`(stamp_id, kind)`；**未归属 / 占位 `stamp_id` 不成组** ⇒ 不参与提升）。 */
function imageGroupKeyOf(row) {
  const stamp = text(row && row.stamp_id)
  if (stamp === '' || stamp.indexOf('imp-') === 0) return ''
  return `${stamp}|${text(row && row.kind) === 'EDGE' ? 'EDGE' : 'FACE'}`
}

/** 提升候选排序：`seq` 升序（缺 / 非法 `seq` 置后）⇒ 同序按 `id` 升序（确定性）。 */
function promotedOrderOf(a, b) {
  const seqOf = (row) => {
    const value = Number(row && row.seq)
    return Number.isInteger(value) && value > 0 ? value : Number.MAX_SAFE_INTEGER
  }
  const diff = seqOf(a) - seqOf(b)
  if (diff !== 0) return diff
  return text(a && a.id).localeCompare(text(b && b.id))
}

/**
 * **按角色过滤影像行**（读面 / 水合结果的**唯一**可见性 ＋ 准入过滤点）。
 *
 * 判据（顺序即判定序）：
 *   ① `options.isAdmin === true` ⇒ **原数组原样返回**（零分配、零改写；管理员全取）；
 *   ② **准入门（2026-11-17 `marked`）**：非管理员只留 `marked === true` 的行
 *      （缺键旧行按 `false` 处理 ⇒ 不交出）；**哨兵行 `storage === 'bundled'` 恒放行**
 *      （UI 兜底不得消失）；
 *   ③ 非管理员 ⇒ 再去掉 `hidden` 行（`visibility` 语义不变）；
 *   ④ **不变量（单一判据）**：某 `(stamp_id, kind)` 组**一张 `visible` 都没有** ⇒ 把该组
 *      **序号最小的那张**（**候选只在 ② 留下的行里取**）`hidden` 行**当 `visible` 交出**
 *      （交出的是**副本**，`visibility` 改写为 `'visible'` —— 投影 / 界面拿到的行与其语义一致；
 *      原行对象不就地改写）。
 *      「组内**有无** `visible`」这一半在**全量 `list`（准入前）**上取，**不是**只在 `admitted`
 *      上取 —— `marked` 是**准入**（这行能不能交出）、`visibility` 是**展示形态**（这行是否已
 *      归档），两道门**不互相代判**：否则一张**已存在但尚未标记**的精修 / AI 产物会被准入门先
 *      裁掉、让组看起来「一张 `visible` 都没有」，于是把**已归档（`hidden`）的原图重新提升上屏**
 *      （线上实据 2026-11-25：AACQE 匿名详情页「整枚印章圖」区复现 `img-fa4911db3bcf704b`）。
 *      规范口径本就是「**没有精修件**时原图必须 `visible`」（§3.98.5 ①）⇒ 组里**存在**精修 /
 *      AI 产物（`visibility` 归一为 `visible`）即不提升，**与它是否已准入无关**：管理员的归档
 *      决定不因另一张图尚在待审而被读面撤销。
 *      **④ 之三（AC-869，2026-11-25）**：**提升候选**再排除 `source === 'ai_enhance'` 且
 *      `visibility === 'hidden'` 的行（判据单点 `isHiddenAiEnhanceRow`）—— **`hidden` 的 AI
 *      产物永不作为提升候选交出**（「可见性提升分支不得交出 `hidden` 的 AI 产物」）。
 *      只收**候选集**这一处：已 `visible` 的 AI 产物不受影响（原样透传）、非 AI 来源的
 *      `hidden` 行提升行为不变（仍只受 ④ 之二的存在性判据约束）；**不改 `marked` 准入门、
 *      不改回包形状、不在视图 / 组件层另写过滤**（单点仍在本函数）。
 *   ⑤ 其余行身份不变（`visible` 行、缺键旧行**逐字原样**透传）。
 *
 * ⚠️ ② 与 ④ 的先后仍是契约的一部分：**先按准入裁掉未标记行**，再在**留下的行**里挑提升
 * 「候选」—— 否则一张未标记的 `hidden` 行会被提升成「面有图可显示」，等于绕过准入门。
 * 本单变的只有 ④ 的**「组内有无 `visible`」取数范围**（`admitted` → `list`）；提升**候选**、
 * **排序**（`promotedOrderOf`）与「一张组只提升一张」照旧只在 `admitted` 内取。
 * **AC-869 追加（2026-11-25）**：候选集内再多一道排除 —— `hidden` 的 AI 产物（
 * `isHiddenAiEnhanceRow`）**永不入候选**；其余候选判据、排序与「一张组只提升一张」一字未改。
 * @param {Array<object>} rows 影像行
 * @param {{isAdmin?:boolean}} [options] 身份（缺省按非管理员）
 * @returns {Array<object>} 可交给界面 / 水合结果的行
 */
export function filterImageRowsForViewer(rows, options = {}) {
  const list = Array.isArray(rows) ? rows : []
  if (options.isAdmin === true) return list
  /* ② 准入门：未标记 ＝ 对 xiai「暂无影像」；哨兵行（bundled）豁免。 */
  const admitted = list.filter((row) => isMarkedImageRow(row))
  /* ④ 前半（**组内有无 `visible`**）：在**全量 `list`（准入前）**上取一次组键集合。
     为什么不在 `admitted` 上判：`marked` 裁掉的是「这行能不能交出」，不是「这行存不存在 /
     是否已归档」；在 `admitted` 上判会让「已存在但未标记的精修 / AI 产物」被当成「组里没有
     可见行」⇒ 把已归档的 `hidden` 原图提升回上屏（AACQE 线上实据，2026-11-25）。 */
  const groupHasVisible = new Set()
  list.forEach((row) => {
    if (isHiddenImageRow(row)) return
    const key = imageGroupKeyOf(row)
    if (key !== '') groupHasVisible.add(key)
  })
  /* ④ 后半（**提升候选**）：仍只在 `admitted` 里取已 `hidden` 的行（② 的先后契约不变）；
     该组已有任一 `visible` 行（不论准入）⇒ 整组不提升；
     **AC-869（2026-11-25）**：`source === 'ai_enhance'` 且逐字 `hidden` 的 AI 产物
     **永不作为提升候选**（`isHiddenAiEnhanceRow`）—— `hidden` 的 AI 产物不得被读面提升成可见；
     只挡候选集：已 `visible` 的 AI 产物、非 AI 来源的 `hidden` 行一概不受此行影响。 */
  const groups = new Map()
  admitted.forEach((row, index) => {
    if (!isHiddenImageRow(row)) return
    if (isHiddenAiEnhanceRow(row)) return
    const key = imageGroupKeyOf(row)
    if (key === '' || groupHasVisible.has(key)) return
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(index)
  })
  const promoted = new Set()
  groups.forEach((indices) => {
    /* 按 `promotedOrderOf` 排**下标**（与原「排行对象再 indexOf」同序；同序稳定、确定性）。 */
    const ordered = indices.slice().sort((a, b) => promotedOrderOf(admitted[a], admitted[b]))
    promoted.add(ordered[0])
  })
  const out = []
  admitted.forEach((row, index) => {
    if (!isHiddenImageRow(row)) {
      out.push(row)
      return
    }
    if (!promoted.has(index)) return
    out.push({ ...row, visibility: IMAGE_VISIBILITY.VISIBLE })
  })
  return out
}

/**
 * **公开勘误投影行**（`xiai_corrections_public` → 本机 `corrections-public` 行形状）。
 *
 * 口径：本集合是**已采纳勘误的公开投影**（匿名可读、只读），行只承载展示所需的最少字段；
 * 身份 / 奖励 / 审阅人等敏感字段**不在本集合**（由写入侧裁剪，读面不臆造）。
 * 归一（只做空值与别名，不做业务值改写）：
 *   · `faceId` / `sealId` / `stamp_id` 三个归属键补别名（同值）；
 *   · 文本 NULL ⇒ `''`；`reviewed_at` 空 ⇒ 回落 `created_at`；
 *   · `status` **缺键 ⇒ 按 `'ACCEPTED'` 归一**（本集合的契约就是「已采纳投影」；
 *     显式给了别的状态值则**逐字保留** ⇒ 展示侧仍按 `ACCEPTED` 过滤，`PENDING` 不参与）。
 */
export function normalizePublicCorrectionRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const id = text(firstOf(row.id, row._id))
  const faceId = text(firstOf(row.faceId, row.face_id))
  const sealId = text(firstOf(row.sealId, row.seal_id, row.stamp_id))
  return {
    ...row,
    _id: text(row._id),
    id,
    faceId,
    face_id: faceId,
    sealId,
    seal_id: sealId,
    stamp_id: text(firstOf(row.stamp_id, sealId)),
    field: text(row.field),
    field_label: text(row.field_label),
    value: text(row.value),
    status: text(firstOf(row.status, 'ACCEPTED')),
    reviewed_at: text(firstOf(row.reviewed_at, row.updated_at, row.created_at)),
    created_at: text(row.created_at)
  }
}

/**
 * **值级公开摘要行**（`xiai_correction_summaries` → 本机 `correction-summaries` 行形状）。
 *
 * 口径：本集合是**未采纳提交的公开脱敏摘要面**（匿名可读、只读），一行 ＝ 一个
 * `(faceId, field, value)` 键的**值级摘要**（`submits` / `endorses` / `status` / `submitter_uids`）；
 * **零手机号**、uid 允许（`submitter_uids` 是不透明 uid 列表，由写入侧裁剪，读面不臆造）。
 * 归一（只做空值与别名，不做业务值改写）：
 *   · `faceId` / `sealId` / `stamp_id` 三个归属键补别名（同值）；
 *   · 文本 NULL ⇒ `''`；`submits` / `endorses` 缺键 / 非数 ⇒ `0`（**正向数值护栏**，不冒充有计数）；
 *   · `submitter_uids` 归一为字符串数组（缺键 / 非数组 ⇒ `[]`）；
 *   · `status` 缺键 ⇒ `'PENDING'`；`schema` 缺键 ⇒ `'xiai-correction-summaries-v1'`。
 */
export function normalizeCorrectionSummaryRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const faceId = text(firstOf(row.faceId, row.face_id))
  const sealId = text(firstOf(row.sealId, row.seal_id, row.stamp_id))
  const submits = Number(row.submits)
  const endorses = Number(row.endorses)
  const uids = Array.isArray(row.submitter_uids)
    ? row.submitter_uids.map((item) => text(item)).filter((item) => item !== '')
    : []
  return {
    ...row,
    _id: text(row._id),
    faceId,
    face_id: faceId,
    sealId,
    seal_id: sealId,
    stamp_id: text(firstOf(row.stamp_id, sealId)),
    field: text(row.field),
    value: text(row.value),
    submits: Number.isFinite(submits) && submits > 0 ? Math.round(submits) : 0,
    endorses: Number.isFinite(endorses) && endorses > 0 ? Math.round(endorses) : 0,
    status: text(firstOf(row.status, 'PENDING')),
    submitter_uids: uids,
    updated_at: text(firstOf(row.updated_at, row.created_at)),
    schema: text(firstOf(row.schema, 'xiai-correction-summaries-v1'))
  }
}

/**
 * **正式印人行**（`xiai_persons` → 本机 `persons` 行形状；person-model §2）。
 *
 * 归一（只做空值与数组 / 整数归一，**不做业务值改写**）：
 *   · `id` / `code` / `proposal_id` / `created_by` / 时间戳 ⇒ 文本；
 *   · 姓 / 名 / 预留文本键 ⇒ 文本（NULL ⇒ `''`）；
 *   · `字` / `号` / `别名` ⇒ **字符串数组**（缺键 / 非数组 ⇒ `[]`）；
 *   · 生卒 / 享年 ⇒ 整数或 `null`（「不详」＝`null`，**不设特值**）；
 *   · `cbdb_id` / `card_id` ⇒ 文本（**本期不接线、零形态校验**）。
 * **`display_name` 不落盘、不在此产出**（派生单点 ＝ `data/db.js::personDisplayName`）。
 */
export function normalizePersonRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const id = text(firstOf(row.id, row._id))
  const asArray = (value) => (Array.isArray(value) ? value.map((item) => text(item)).filter((item) => item !== '') : [])
  const out = {
    ...row,
    _id: text(row._id),
    id,
    code: text(row.code),
    family_name: text(row.family_name),
    given_name: text(row.given_name),
    /* **通称 / 享名（2026-12-03）**：单值文本（NULL / 缺键 ⇒ `''`）——本地行通常没有该键，
       属性真源在 CARD；此处只保证**读出行键面齐整**（不臆造、不留 `undefined`）。 */
    renowned_name: text(row.renowned_name),
    courtesy_names: asArray(row.courtesy_names),
    art_names: asArray(row.art_names),
    alias_names: asArray(row.alias_names),
    birth_year: personYearOrNull(row.birth_year),
    death_year: personYearOrNull(row.death_year),
    /* **成熟年代（S3/S4）**：与生卒同一归一（`0` / `null` / 缺键 ⇒ `null` ＝空）。 */
    mature_year: personYearOrNull(row.mature_year),
    years_lived: intOrNull(row.years_lived),
    birth_era_text: text(row.birth_era_text),
    death_era_text: text(row.death_era_text),
    /* **v1.108（印人姓名字段契約）**：遷移後的**新真源鍵顯式歸一** —— 不再靠 `...row` 透傳：
       單值（`courtesy_name` / `art_name` / `biehao_text` / `zhaihao`）⇒ 文本（NULL / 缺鍵 ⇒ `''`）；
       多值（`courtesy_alt_names` / `zhaihao_alts`）⇒ 字符串數組（缺鍵 / 非數組 ⇒ `[]`，
       逐項 trim、空值丟棄）。舊三數組（`courtesy_names` / `art_names` / `alias_names`）
       **原文保留、並存兼容**。
       **S4-D：人物朝代字段退場** —— `dynasty` / `dynasty_source` 兩鍵**不再顯式歸一**，
       並在函數尾對 `...row` 透傳過來的殘留鍵**顯式刪除**（見函數末 `delete` 兩行）。 */
    courtesy_name: text(row.courtesy_name),
    courtesy_alt_names: asArray(row.courtesy_alt_names),
    art_name: text(row.art_name),
    biehao_text: text(row.biehao_text),
    zhaihao: text(row.zhaihao),
    zhaihao_alts: asArray(row.zhaihao_alts),
    gender: text(row.gender),
    cbdb_id: text(row.cbdb_id),
    card_id: text(row.card_id),
    /* **批 2 前置（v1.54｜§3.54.13 / §4.1.14 表下注（v1.54））**：四扩字段 ＋ 两繁简副字段。
       归一为**文本**（NULL / 缺键 ⇒ `''`）；**不做任何繁简转换改写**（繁体为正、简体入 `*_chs`）。 */
    native_place: text(row.native_place),
    biography: text(row.biography),
    source: text(row.source),
    source_id: text(row.source_id),
    native_place_chs: text(row.native_place_chs),
    biography_chs: text(row.biography_chs),
    proposal_id: text(row.proposal_id),
    created_by: text(row.created_by),
    created_at: text(row.created_at),
    updated_at: text(firstOf(row.updated_at, row.created_at))
  }
  /* **S4-D：人物朝代字段退场** —— `...row` 会把库里 / 云端残留的 `dynasty` 与 `dynasty_source`
     原样透传过来 ⇒ 在此**显式删除**，保证产出行**键面零朝代**（不依赖「字段已从库里删掉」
     这一外部前提）。年份两鍵（`birth_year` / `death_year`）的 `intOrNull` 归一**一字未动**。 */
  delete out.dynasty
  delete out.dynasty_source
  return out
}

/**
 * **印人提案 / 审核行**（`xiai_person_proposals` → 本机 `person-proposals` 行形状；§3）。
 * 归一：载荷字段同 §2 提交面；`status` 缺键 ⇒ `PENDING`；`target_person_id` 可空。
 * **`submitted_by` 是不透明 uid、`reviewer_id` 亦同**（**零手机号**）。
 */
export function normalizePersonProposalRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const id = text(firstOf(row.id, row._id))
  const asArray = (value) => (Array.isArray(value) ? value.map((item) => text(item)).filter((item) => item !== '') : [])
  return {
    ...row,
    _id: text(row._id),
    id,
    batch_id: text(row.batch_id),
    target_person_id: row.target_person_id === null || row.target_person_id === undefined ? null : text(row.target_person_id),
    status: text(firstOf(row.status, 'PENDING')),
    family_name: text(row.family_name),
    given_name: text(row.given_name),
    courtesy_names: asArray(row.courtesy_names),
    art_names: asArray(row.art_names),
    alias_names: asArray(row.alias_names),
    birth_year: intOrNull(row.birth_year),
    death_year: intOrNull(row.death_year),
    cbdb_id: text(row.cbdb_id),
    card_id: text(row.card_id),
    note: text(row.note),
    submitted_by: text(row.submitted_by),
    submitted_at: text(row.submitted_at),
    reviewed_at: text(row.reviewed_at),
    reviewer_id: text(row.reviewer_id),
    review_note: text(row.review_note),
    dedupe_key: text(row.dedupe_key)
  }
}

/**
 * **外部批量导入行**（`xiai_person_imports` → 本机 `person-imports` 行形状；批 2 前置 §3.54.14 / §4.1.16）。
 * 归一（只做空值 / 数组 / 整数归一，**不做业务值改写、不做繁简转换**）：
 *   · `id` / `batch_id` / `source` / `source_person_id` / 时间戳 ⇒ 文本（NULL ⇒ `''`）；
 *   · 姓 / 名 / 号 / 籍贯 / 传记（＋`*_chs`）/ `nationality` / `cbdb_id` / `source_id` ⇒ 文本；
 *   · `字` / `号` / `别名` ⇒ **字符串数组**（缺键 / 非数组 ⇒ `[]`）；
 *   · 生卒 ⇒ 整数或 `null`（「不详」＝`null`，**不设特值**）；
 *   · `status` **缺键 ⇒ `PENDING`**（恰三态；显式给了别的状态值则逐字保留）；
 *   · `imported_by` / `reviewer_id` 是**不透明 uid**（**零手机号**）。
 *   · **v1.57（§3.54.19）**：`courtesy_names_extraction` / `art_names_extraction` /
 *     `alias_names_extraction` ⇒ 同形数组归一（缺键 ⇒ `[]`）。
 * **不产出任何派生显示名**（显示名派生单点仍是 `data/db.js::personDisplayName`）。
 */
export function normalizePersonImportRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const id = text(firstOf(row.id, row._id))
  const asArray = (value) => (Array.isArray(value) ? value.map((item) => text(item)).filter((item) => item !== '') : [])
  return {
    ...row,
    _id: text(row._id),
    id,
    batch_id: text(row.batch_id),
    source: text(row.source),
    source_person_id: text(row.source_person_id),
    status: text(firstOf(row.status, 'PENDING')),
    name_full: text(row.name_full),
    family_name: text(row.family_name),
    given_name: text(row.given_name),
    courtesy_names: asArray(row.courtesy_names),
    courtesy_names_extraction: asArray(row.courtesy_names_extraction),
    art_names: asArray(row.art_names),
    art_names_extraction: asArray(row.art_names_extraction),
    alias_names: asArray(row.alias_names),
    alias_names_extraction: asArray(row.alias_names_extraction),
    birth_year: intOrNull(row.birth_year),
    death_year: intOrNull(row.death_year),
    native_place: text(row.native_place),
    native_place_chs: text(row.native_place_chs),
    biography: text(row.biography),
    biography_chs: text(row.biography_chs),
    nationality: text(row.nationality),
    cbdb_id: text(row.cbdb_id),
    source_id: text(row.source_id),
    imported_by: text(row.imported_by),
    imported_at: text(row.imported_at),
    reviewed_at: text(row.reviewed_at),
    reviewer_id: text(row.reviewer_id),
    review_note: text(row.review_note)
  }
}

/**
 * **印章外部批量導入行**（`xiai_seal_imports` → 本機 `seal-imports` 行形狀；印章批 3 §3.55.3 / §4.1.17）。
 * 歸一（只做空值 / 數組 / 整數歸一，**不做業務值改寫、不做繁簡轉換**）：
 *   · `id` / `batch_id` / `source` / `source_seal_id` / 時間戳 / `content_fingerprint` ⇒ 文本；
 *   · 印章級字段（`seal_name` / `dynasty` / `seal_type` / `seal_style` / `face_style` /
 *     `seal_class` / `material` / `shape` / `author` / `author_person_id` / `transcription`）⇒ 文本；
 *   · `faces[]` ⇒ 印面數組（**1..N**；`kind` 缺鍵 ⇒ `FACE`；含邊款 `EDGE`）；
 *     每印面 ＝ 印面級字段 ＋ 影像引用（`image_storage_key` / `image_sha256` 為鍵 / 摘要引用；
 *     `image_bytes` 整數、`image_mime` 文本 —— **不塞二進制**）；
 *   · `status` **缺鍵 ⇒ `PENDING`**（恰三態；顯式給了別的值則逐字保留）；
 *   · `imported_by` / `reviewer_id` 是**不透明 uid**（**零手機號**）。
 * **不產出任何派生顯示名**。
 */

/**
 * 印章導入行**源側擴面的單值讀面歸一**（**逐字保留、不臆造**）：字符串 / 整數原樣；
 * `null` / 缺鍵 ⇒ `null`；`misc` ⇒ 對象（拷貝）或 `null`；其它形態（布爾 / 數組 / 別的對象）
 * ⇒ `null`（**不猜、不強轉**）。**`audit_status` 原樣收**（不歸一、不據它過濾）。
 */
const sealSourceValueOf = (key, value) => {
  if (value === undefined || value === null) return null
  if (SEAL_IMPORT_SOURCE_OBJECT_FIELDS.indexOf(key) !== -1) {
    return typeof value === 'object' && !Array.isArray(value) ? { ...value } : null
  }
  return typeof value === 'string' || typeof value === 'number' ? value : null
}

/** 印章導入行源側擴面（51 鍵）從雲行取回（缺鍵 ⇒ `null`；`source_seal_id` ⇒ 文本）。 */
function sealImportSourceOf(row) {
  const out = {}
  SEAL_IMPORT_SOURCE_FIELDS.forEach((key) => {
    out[key] = key === 'source_seal_id' ? text(row.source_seal_id) : sealSourceValueOf(key, row[key])
  })
  return out
}

export function normalizeSealImportRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const id = text(firstOf(row.id, row._id))
  const faces = Array.isArray(row.faces)
    ? row.faces.map((face) => {
        const f = face && typeof face === 'object' ? face : {}
        return {
          ...f,
          kind: text(firstOf(f.kind, 'FACE')),
          seal_name: text(f.seal_name),
          dynasty: text(f.dynasty),
          seal_type: text(f.seal_type),
          face_style: text(f.face_style),
          seal_class: text(f.seal_class),
          author: text(f.author),
          author_person_id: text(f.author_person_id),
          transcription: text(f.transcription),
          image_storage_key: text(f.image_storage_key),
          image_sha256: text(f.image_sha256),
          image_bytes: intOrNull(f.image_bytes),
          image_mime: text(f.image_mime),
          /* **影面新增鍵（原樣收）**：`image_source_kind`（`yt` / `ytsw` / `yzbk`；值域不封閉）。 */
          image_source_kind: text(f.image_source_kind)
        }
      })
    : []
  return {
    ...row,
    _id: text(row._id),
    id,
    batch_id: text(row.batch_id),
    source: text(row.source),
    source_seal_id: text(row.source_seal_id),
    status: text(firstOf(row.status, 'PENDING')),
    seal_name: text(row.seal_name),
    dynasty: text(row.dynasty),
    seal_type: text(row.seal_type),
    seal_style: text(row.seal_style),
    face_style: text(row.face_style),
    seal_class: text(row.seal_class),
    material: text(row.material),
    shape: text(row.shape),
    author: text(row.author),
    author_person_id: text(row.author_person_id),
    transcription: text(row.transcription),
    content_fingerprint: text(row.content_fingerprint),
    faces,
    imported_by: text(row.imported_by),
    imported_at: text(row.imported_at),
    reviewed_at: text(row.reviewed_at),
    reviewer_id: text(row.reviewer_id),
    review_note: text(row.review_note),
    raw_json: row.raw_json === undefined ? null : row.raw_json,
    /* 源側擴面 51 鍵（**逐字保留**：字符串 / 整數 / `null`；`misc` ⇒ 對象或 `null`）。 */
    ...sealImportSourceOf(row)
  }
}

/**
 * **本体文本归一**（item 通道切片 A｜v1.61）：**逐字保留 `null`**（本体字段不强改为空串；
 * 缺值 / `null` ⇒ `null`；有值 ⇒ 字符串）。与 `date_text` 的源侧占位归一（`'N.D.'` ⇒ `null`）
 * 在**导入侧**完成（`services/items.js` / `ops.js`），读面只如读。
 */
const itemTextOrNull = (value) => (value === null || value === undefined ? null : String(value))

/** `misc` 子对象归一（5 键；缺键 ⇒ `null`；非对象 ⇒ 空面）。 */
function normalizeItemMiscShape(value) {
  const src = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const out = {}
  ITEM_MISC_FIELDS.forEach((key) => {
    out[key] = src[key] === undefined ? null : src[key]
  })
  return out
}

/** 印谱本体 22 字段归一（读面共用；`_id` / 行级元数据不在此）。 */
function itemBodyOf(row) {
  return {
    source_item_id: text(row.source_item_id),
    as_book_id: itemTextOrNull(row.as_book_id),
    as_id: itemTextOrNull(row.as_id),
    book_uri: itemTextOrNull(row.book_uri),
    category: itemTextOrNull(row.category),
    title: itemTextOrNull(row.title),
    title_chs: itemTextOrNull(row.title_chs),
    title_other: itemTextOrNull(row.title_other),
    title_other_chs: itemTextOrNull(row.title_other_chs),
    volume_count: intOrNull(row.volume_count),
    date_text: itemTextOrNull(row.date_text),
    date_year: intOrNull(row.date_year),
    publisher: itemTextOrNull(row.publisher),
    abstract: itemTextOrNull(row.abstract),
    abstract_chs: itemTextOrNull(row.abstract_chs),
    abstract_title: itemTextOrNull(row.abstract_title),
    edition: itemTextOrNull(row.edition),
    donor: itemTextOrNull(row.donor),
    has_image: boolOrFalse(row.has_image),
    has_annotation: boolOrFalse(row.has_annotation),
    language: itemTextOrNull(row.language),
    misc: normalizeItemMiscShape(row.misc)
  }
}

/**
 * **正式印谱行**（`xiai_items` → 本机 `items` 行形状；item 通道切片 A｜v1.61）。
 * 归一：本体 22 字段逐字（文本保留 `null`、`volume_count` / `date_year` 整数或 `null`、
 * `has_image` / `has_annotation` 布尔、`misc` 5 键）；`_id` ⇒ 文本。**不做业务值改写、不做繁简转换**。
 */
export function normalizeItemRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  return {
    ...row,
    _id: text(row._id),
    ...itemBodyOf(row)
  }
}

/**
 * **印谱外部批量導入行**（`xiai_item_imports` → 本机 `item-imports` 行形状；v1.61）。
 * 归一：行级元数据（`id` / `batch_id` / `source` / `source_item_id` / `status` / 身份 / 时间戳 /
 * `raw_json`）＋ 本体 22 字段；`status` **缺键 ⇒ `PENDING`**（恰三态；显式给了别的值则逐字保留）；
 * `imported_by` / `reviewer_id` 是**不透明 uid**（**零手机号**）；`raw_json` 原样保留（缺键 ⇒ `null`）。
 */
export function normalizeItemImportRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  return {
    ...row,
    _id: text(row._id),
    id: text(row.id),
    batch_id: text(row.batch_id),
    source: text(row.source),
    status: text(firstOf(row.status, 'PENDING')),
    imported_by: text(row.imported_by),
    imported_at: text(row.imported_at),
    reviewed_at: text(row.reviewed_at),
    reviewer_id: text(row.reviewer_id),
    review_note: text(row.review_note),
    raw_json: row.raw_json === undefined ? null : row.raw_json,
    ...itemBodyOf(row)
  }
}

/**
 * **出版社规范行**（`xiai_publishers` → 本机 `publishers` 行形状；xiai.spec §3.107.2 冻结表）。
 *
 * 归一（**照 `normalizePersonRow` 同形态**：只做空值 / 数组 / 整数归一，**不做业务值改写**）：
 *   · `_id` / `code` / `created_by` / 时间戳 ⇒ 文本（NULL ⇒ `''`）；`_id = code` 恒等
 *     （`^PB[0-9]{9}$`）**不在本层改写、不补编**；
 *   · `name` / `name_cht` / `isbn_prefix` / `isbn_group` / `region` / `note` / `org_type` ⇒ 文本
 *     （NULL ⇒ `''`，与本文件头注「NULL → 文本字段 `''`」同尺）；`name_cht` 的「缺则 ＝ `name`」
 *     是**读侧派生**（单点在 `services/publishers.js::publisherLabel`），本层**不代填**；
 *   · `aliases` ⇒ 字符串数组（缺键 / 非数组 ⇒ `[]`）；`isbn_publisher_codes` ⇒ **对象数组**
 *     （缺键 / 非数组 ⇒ `[]`；元素只留**真对象**、其余键**逐字保留**，值域门在服务层）；
 *   · `founded_year` ⇒ 整数或 `null`（「不详」＝ `null`，**不设特值**）。
 * **不产出任何派生键**（`display_name` / `isbn_full` 一律不在本层产出，§3.107.2 冻结）。
 */
export function normalizePublisherRow(doc, options = {}) {
  const row = withoutArchive(doc || {}, options.keepProvenance === true)
  const code = text(firstOf(row.code, row._id))
  const codes = Array.isArray(row.isbn_publisher_codes)
    ? row.isbn_publisher_codes.filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    : []
  const aliases = Array.isArray(row.aliases) ? row.aliases.map((item) => text(item)).filter((item) => item !== '') : []
  return {
    ...row,
    _id: text(firstOf(row._id, row.code)),
    code,
    name: text(row.name),
    name_cht: text(row.name_cht),
    isbn_prefix: text(row.isbn_prefix),
    isbn_group: text(row.isbn_group),
    isbn_publisher_codes: codes,
    aliases,
    region: text(row.region),
    founded_year: intOrNull(row.founded_year),
    note: text(row.note),
    created_at: text(row.created_at),
    created_by: text(row.created_by),
    updated_at: text(firstOf(row.updated_at, row.created_at)),
    org_type: text(row.org_type)
  }
}

const NORMALIZERS = Object.freeze({
  seals: normalizeSealRow,
  faces: normalizeFaceRow,
  images: normalizeImageRow,
  correctionsPublic: normalizePublicCorrectionRow,
  correctionSummaries: normalizeCorrectionSummaryRow,
  persons: normalizePersonRow,
  personProposals: normalizePersonProposalRow,
  personImports: normalizePersonImportRow,
  sealImports: normalizeSealImportRow,
  items: normalizeItemRow,
  itemImports: normalizeItemImportRow,
  publishers: normalizePublisherRow
})

/* ---------------------------------------------------------------------------
   5. 查询（分页读全表；响应形状容错）
   --------------------------------------------------------------------------- */

/**
 * 从 SDK 的查询响应里取行数组。合法形态：`{data: [...]}` / `{data: {list: [...]}}` /
 * `{result: {data: [...]}}` / `[...]`；认不出 ⇒ `[]`（**明确空集，不猜**）。
 */
export function rowsOfReply(reply) {
  if (!reply) return []
  if (Array.isArray(reply)) return reply
  if (Array.isArray(reply.data)) return reply.data
  const data = reply.data || reply.result || null
  if (data && Array.isArray(data.list)) return data.list
  if (data && Array.isArray(data.data)) return data.data
  if (Array.isArray(reply.list)) return reply.list
  return []
}

/**
 * 分页读某个集合的**全部**行（**v2 必修 2：稳定次序**）。
 *
 * 次序口径：**每一页**都带 `orderBy(_id, asc)`。理由（机械可判）：`skip/limit` 的分页窗口
 * 只有在**全序**上才「无重无漏」——不帶次序时服务端的构造次序一旦抖动，各页窗口会重合
 * （重复）或错位（漏行）。质检实据：237 行读成 **223 唯一 / 14 重复 / 14 漏行**。
 * `orderBy` 是**每次查询**的属性 ⇒ 每页都要重新带上（只在第一页带是无效写法）。
 *
 * **去重网（按 `_id`）**：只收拾「服务端仍越界重发」的残余情况（如跨 skip 页边界重叠）——
 * 它**不是**稳定次序的替代品（去重救不了漏行）；判据以 `ordered === true` 为准。
 * 行无 `_id` ⇒ 不参与去重（无从判重，如实保留）。
 *
 * 收尾判据仍是**空页**（不看「少于页宽」）；游标按**实际返回条数**推进
 * ⇒ 服务端上限低于页宽时也能读全。每页的等待上限＝总预算剩余（超时 ⇒ `CloudTimeoutError`）。
 *
 * **页宽只是请求值（本单口径明文）**：`CLOUD_PAGE_SIZE` ＝ 1000 是**请求**的 `limit`，
 * 服务端因平台限制只回更少（100 / 20 …）时 —— 收尾判据不看页宽比较、游标按**实际返回条数**
 * 推进 ⇒ **不丢行、不重复**（重复另有 `_id` 去重网兜底）。
 *
 * @param {object} db `app.database()`
 * @param {string} collectionName 集合名
 * @param {{deadline?:number, onPage?:(p:{pages:number,rows:number,nextOffset:number})=>void}} [options]
 *   `deadline` ＝ 总预算到点时刻（毫秒时间戳；0 ⇒ 不设限）；`onPage` ＝ **每页读回后**的进度
 *   回调（纯诊断用；回调抛错不影响翻页）。进度读数由 `hydrate()` 记进 `hydrationDiag`
 *   ⇒ 中途超时时 `console.warn` 仍能看到「读到哪、读了几行」。
 * @returns {Promise<{rows:Array<object>, pages:number, duplicatesRemoved:number, ordered:boolean, uniqueIds:number}>}
 */
export async function fetchAllRowsDetailed(db, collectionName, options = {}) {
  const rows = []
  const seen = new Set()
  let duplicatesRemoved = 0
  let offset = 0
  let pages = 0
  let ordered = false
  const deadline = Number(options.deadline) > 0 ? Number(options.deadline) : 0
  for (let page = 0; page < CLOUD_MAX_PAGES; page += 1) {
    let query = db.collection(collectionName)
    /* ① **稳定次序（每页都带）**：拿不到 `orderBy`（形状不对）⇒ 如实记 `ordered: false`
       （不假装有序）；此时仍走去重网，但「无漏行」不再有保证 ⇒ 由调用方如实上报。 */
    if (typeof query.orderBy === 'function') {
      const ordered0 = query.orderBy(CLOUD_ORDER_FIELD, CLOUD_ORDER_DIRECTION)
      if (ordered0 && typeof ordered0.get === 'function') {
        query = ordered0
        ordered = true
      }
    }
    if (offset > 0 && typeof query.skip === 'function') query = query.skip(offset)
    if (typeof query.limit === 'function') query = query.limit(CLOUD_PAGE_SIZE)
    const reply = await withBudget(query.get(), deadline, `${collectionName}@${offset}`)
    const batch = rowsOfReply(reply)
    pages += 1
    /* 收尾判据 ＝ **空页**（不看「少于请求页宽」）：服务端有自己的条数上限（客户端 `.get()`
       常见上限 20），拿「页宽比较」当收尾在**上限低于页宽**时会把第一页就当末页 ⇒ **漏行**。
       游标按**实际返回条数**推进 ⇒ 无论服务端上限多少（10 / 20 / 100 / 1000）都能读全。 */
    if (batch.length === 0) break
    batch.forEach((row) => {
      const id = row && row._id !== undefined && row._id !== null ? String(row._id) : ''
      if (id && seen.has(id)) {
        duplicatesRemoved += 1
        return
      }
      if (id) seen.add(id)
      rows.push(row)
    })
    offset += batch.length
    /* **诊断进度（本单补）**：每页读回即回报一次（已完成页数 / 已取**去重后**行数 / 下一游标）
       ⇒ 中途超时时 `hydrationDiag` 里有「读到哪」的读数。回调抛错**不影响**翻页。 */
    if (typeof options.onPage === 'function') {
      try {
        options.onPage({ pages, rows: rows.length, nextOffset: offset })
      } catch {
        /* 诊断回调绝不污染读数路径。 */
      }
    }
  }
  return { rows, pages, duplicatesRemoved, ordered, uniqueIds: seen.size }
}

/** 兼容入口（既有调用方 / 探针按数组读）：只取行数组。 */
export async function fetchAllRows(db, collectionName, options = {}) {
  const detailed = await fetchAllRowsDetailed(db, collectionName, options)
  return detailed.rows
}

/* ---------------------------------------------------------------------------
   6. 匿名登录（**逐句按 liwu 既有口径**：`packages/shared-utils/cloudbase-auth-runtime.js`）
   --------------------------------------------------------------------------- */

async function resolveCurrentUser(auth) {
  if (!auth) return null
  if (auth.currentUser) return auth.currentUser
  if (typeof auth.getCurrentUser === 'function') {
    try {
      return (await auth.getCurrentUser()) || null
    } catch {
      return null
    }
  }
  return null
}

/**
 * 确保处于（匿名）登录态：已有用户 ⇒ 直接用；已有登录态 ⇒ 解析用户；
 * 都没有 ⇒ `signInAnonymously()`。**并发去重**（同一份 promise）。
 */
export async function ensureAnonymousLogin(auth) {
  const existing = await resolveCurrentUser(auth)
  if (existing) return existing
  let loginState = null
  try {
    loginState =
      typeof auth.hasLoginState === 'function'
        ? auth.hasLoginState()
        : typeof auth.getLoginState === 'function'
          ? await auth.getLoginState()
          : null
  } catch {
    loginState = null
  }
  if (loginState) return await resolveCurrentUser(auth)
  await auth.signInAnonymously()
  return await resolveCurrentUser(auth)
}

/* ---------------------------------------------------------------------------
   7. 影像展示件：对象键 → 临时链接 → 字节（**不做转码、不做切块**）
   --------------------------------------------------------------------------- */

/** 源件（`.tiff` 原图）对象键形态（本单新增；既有 `IMAGE_OBJECT_KEY_PATTERN` 一字不动）。 */
const IMAGE_SOURCE_TIFF_KEY_PATTERN = /^xiai\/images\/([0-9a-f]{2})\/([0-9a-f]{64})\.tiff$/

/**
 * 影像行的**展示件对象键**（机械可判）：
 *   · 行 `storage` 必须**逐字**等于既有取值 `server`（mapping.md §3）；
 *   · 行内 `sha256` 必须 64 位小写十六进制；
 *   · **源件行（本单新增）**：`storage_key` 以 `.tiff` 结尾 ⇒ 返回**派生展示键**
 *     `xiai/images/<sha 前两位>/<sha>.png`（展示件由云函数 `ensureDisplayArtifact`
 *     服务端转码上传，内容寻址同名键）。桶安全规则按扩展名放行（实测）：`.png` 匿名可读、
 *     `.tiff` 匿名拒读 ⇒ 读面永远只取展示件、原图字节不下发前端。键内摘要必须 ≡ 行内
 *     `sha256`（不符 ⇒ 空串，不猜不拼）；
 *   · 其余（`.png` / `.webp` 展示件行）：`storage_key` 必须匹配
 *     `xiai/images/<sha 前两位>/<sha>.<png|webp>`，且 sha 段 ≡ 行内 sha256
 *     （不一致 ⇒ **拒绝**，返回空串 —— 不猜、不拼）；
 *   · 无 `sha256` 的旧行 ⇒ 到不了解派生分支，落到既有模式判定（不匹配 ⇒ 空串）＝
 *     **显式结构化失败，不静默造键**。
 * @param {object|null} row 影像行
 * @returns {string} 对象键；判不过 ⇒ `''`
 */
export function cloudBaseObjectKeyOf(row) {
  if (!row || typeof row !== 'object') return ''
  if (String(row.storage || '').trim().toLowerCase() !== 'server') return ''
  const digest = String(row.sha256 || '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(digest)) return ''
  const key = String(row.storage_key || '').trim()
  /* 【本单新增｜读面单点扩展】源件行 ⇒ 派生展示键（`.png`；键内摘要 ≡ 行内 sha256）。 */
  const tiffMatched = IMAGE_SOURCE_TIFF_KEY_PATTERN.exec(key)
  if (tiffMatched) {
    if (tiffMatched[2] !== digest || tiffMatched[1] !== digest.slice(0, 2)) return ''
    return `xiai/images/${tiffMatched[1]}/${tiffMatched[2]}.png`
  }
  const matched = IMAGE_OBJECT_KEY_PATTERN.exec(key)
  if (!matched) return ''
  if (matched[2] !== digest || matched[1] !== digest.slice(0, 2)) return ''
  const declared = String(row.mime || '').trim().toLowerCase()
  if (declared && IMAGE_EXT_MIME[matched[3]] !== declared) return ''
  return key
}

/**
 * 对象键 → CloudBase **fileID**（**唯一构造点**；形态由 Zang 真浏览器实测钉死）。
 *
 * 形态：`cloud://<envId>.<bucket>/<对象键>`（默认桶见 `CLOUD_STORAGE_BUCKET_DEFAULT`）。
 *   · `VITE_XIAI_CB_STORAGE_PREFIX` 显式配了 ⇒ 用它的**完整前缀**（`source: 'prefix'`）；
 *   · bucket 被显式置空 ⇒ **配置错误** ⇒ 返回 `''`（调用方必须走 `cloudBaseFileIdDenial()` 的**显式失败**）；
 *   · 入参已是 `cloud://` 开头的串 ⇒ **原样返回**（不做二次拼装）。
 * **反面形态永不产出**（实测皆 `STORAGE_FILE_NONEXIST` ⇒ 会被误当「无图」）：裸对象键 / `cloud://<envId>/<键>`。
 * @param {string} objectKey 对象键（如 `xiai/images/ab/<sha>.png`）
 * @returns {string} fileID；空键 / 配置错误 ⇒ `''`（**绝不回落成裸键**）
 */
export function cloudBaseFileIdOf(objectKey) {
  const key = String(objectKey || '').trim()
  if (!key) return ''
  if (/^cloud:\/\//.test(key)) return key
  const storage = cloudBaseStorageConfig()
  if (storage.error || !storage.prefix) return ''
  return `${storage.prefix}${key}`
}

let appRef = null
const tempUrlCache = new Map()
const objectCache = new Map()

function cachePut(cache, key, value, limit) {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) cache.delete(cache.keys().next().value)
}

/**
 * 取展示件对象的**临时链接**（js-sdk `app.getTempFileURL`）。**桶 ACL 保持 PRIVATE 不动**
 * （Zang 实测：匿名临时链接可用，展示件游客可看 ⇒ 无需放宽 ACL）。
 *
 * **配置门在取链接之前**：bucket 被显式置空 ⇒ 直接返回结构化失败 `STORAGE_BUCKET_MISSING`
 * （＋状态上报 `cloudBaseStatus().storage.error`），**绝不当成「无图」静默吞掉**。
 * @returns {Promise<{ok:boolean, url?:string, fileID?:string, reason?:string, message:string}>}
 */
export async function cloudTempUrlOfObjectKey(objectKey) {
  const key = String(objectKey || '').trim()
  if (!key) return { ok: false, reason: 'MISSING_REQUIRED', message: '影像對象鍵缺位，暫時無法顯示' }
  const denial = cloudBaseFileIdDenial()
  if (denial) return denial
  if (tempUrlCache.has(key)) return { ok: true, url: tempUrlCache.get(key), fileID: cloudBaseFileIdOf(key), message: '' }
  if (!appRef || typeof appRef.getTempFileURL !== 'function') {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '影像暫時無法顯示，請稍後再試' }
  }
  let reply = null
  try {
    reply = await appRef.getTempFileURL({ fileList: [cloudBaseFileIdOf(key)] })
  } catch {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '影像暫時無法顯示，請稍後再試' }
  }
  const list = (reply && (reply.fileList || (reply.data && reply.data.fileList))) || []
  const first = list[0] || null
  const url = String((first && (first.tempFileURL || first.download_url || first.downloadUrl)) || '').trim()
  if (!url) {
    /* **「文件不存在」必须与「权限 / 网络问题」分开报**（Zang 实测提醒：两者在服务端都表现成「取不到」，
       而 `STORAGE_FILE_NONEXIST` 会被误当「无图」静默吞掉）⇒ 按 SDK 回的 code **显式区分**。 */
    const code = String((first && (first.code || first.status || first.errCode)) || '').trim()
    if (code === 'STORAGE_FILE_NONEXIST') {
      return {
        ok: false,
        reason: 'STORAGE_FILE_NOT_FOUND',
        fileID: cloudBaseFileIdOf(key),
        code,
        message: '影像檔案在雲端儲存中不存在（fileID 形態或對象鍵不符），請檢查影像儲存配置'
      }
    }
    return { ok: false, reason: 'NOT_IMAGE', fileID: cloudBaseFileIdOf(key), code, message: '影像暫時無法顯示，請稍後再試' }
  }
  cachePut(tempUrlCache, key, url, CLOUD_OBJECT_CACHE_LIMIT)
  return { ok: true, url, fileID: String((first && (first.fileID || first.fileId)) || cloudBaseFileIdOf(key)), message: '' }
}

/**
 * 取展示件对象的**整件字节**（临时链接 → `fetch`）。**零转码**：交出去的就是已迁的展示件字节。
 * 按字節如實判容器（不采信自称值）；同一对象键在内存里缓存一份（卡片 + 详情页不重复下载）。
 * @returns {Promise<{ok:boolean, bytes?:Uint8Array, mime?:string, sha256?:string, objectKey?:string, reason?:string, message:string}>}
 */
export async function cloudObjectBytesOfObjectKey(objectKey, options = {}) {
  const key = String(objectKey || '').trim()
  if (!key) return { ok: false, reason: 'MISSING_REQUIRED', message: '影像對象鍵缺位，暫時無法顯示' }
  const cached = objectCache.get(key)
  if (cached && options.noCache !== true) return { ...cached }
  const temp = await cloudTempUrlOfObjectKey(key)
  if (!temp.ok) return { ok: false, reason: temp.reason, message: temp.message }
  let bytes = null
  try {
    const reply = await fetch(temp.url)
    if (!reply || !reply.ok) return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '影像暫時無法讀取，請稍後再試' }
    bytes = new Uint8Array(await reply.arrayBuffer())
  } catch {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '影像暫時無法讀取，請稍後再試' }
  }
  if (bytes.length === 0) return { ok: false, reason: 'EMPTY_CONTENT', message: '影像暫時無法顯示，請稍後再試' }
  const out = {
    ok: true,
    bytes,
    mime: sniffBytesMime(bytes) || '',
    sha256: String(options.sha256 || '').trim().toLowerCase(),
    objectKey: key,
    message: ''
  }
  cachePut(objectCache, key, out, CLOUD_OBJECT_CACHE_LIMIT)
  return { ...out }
}

/** 影像行 ⇒ 整件展示件字节（对象键由行内 `storage` / `sha256` / `storage_key` 机械判定）。 */
export async function cloudObjectBytesOfRow(row, options = {}) {
  const key = cloudBaseObjectKeyOf(row)
  if (!key) return { ok: false, reason: 'NOT_FOUND', message: '本機影像庫中暫無該編號的圖象文件' }
  return await cloudObjectBytesOfObjectKey(key, {
    ...options,
    sha256: String((row && row.sha256) || '').trim().toLowerCase()
  })
}

/* ---------------------------------------------------------------------------
   8. 水合（一次性把全量行拉进内存快照；并发去重、可重试、绝不抛错）
   --------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   8.0 **失败诊断读数（本单补）**：水合失败时 `console.warn` 必须自带
   「阶段 / 已完成页数 / 已取行数 / 耗时 / 页宽」——否则页面只有一句
   「雲端資料暫時未能讀取」，**水合超时**与**集合读不到（0 行 / 查询真抛错）**
   在线上分不开，下次排障只能靠猜。

   口径（排障先看这条日志，再看状态）：
     · `TIMEOUT` ＋ `stage`（`sdk-load` / `anonymous-login` / `<集合>@<游标>`）＝ **水合超时**：
       `pages` / `rows` 显示**读到哪、读了多少**，`elapsedMs` 是本轮实际耗时；
     · `CLOUD_EMPTY_SUSPECT` ＝ **集合读得到但回 0 行**（权限 / 配置被挡，**不是超时**）；
     · `QUERY_FAILED` ＝ **查询真抛错**（带 `error` 原文）；
     · `SDK_UNAVAILABLE` / `ANONYMOUS_LOGIN_FAILED` / `DATABASE_UNAVAILABLE` ＝ 前置阶段没过。

   纪律：**纯诊断通道** —— 不改任何 `reason` 字面值、不进返回结构、不改变失败状态机与回落
   行为；诊断自身绝不会抛错（`console` 被探针吞掉也不影响 `fail()` 写状态）。
   --------------------------------------------------------------------------- */

/** 本轮水合的诊断容器（每轮 `startHydrationRound()` 重置；页 / 行进度逐页累加）。 */
let hydrationDiag = null

/** 开一轮诊断容器（`attempt` / 本轮预算 / 起点时刻）。 */
function beginHydrationDiag(attempt, budgetMs) {
  hydrationDiag = { attempt, budgetMs, startedAt: Date.now(), current: '', pages: {}, rows: {} }
}

/** 本轮已耗时（毫秒；无读数 ⇒ `null`，调用方按「—」印）。 */
function hydrationElapsedMs() {
  const startedAt = hydrationDiag && Number(hydrationDiag.startedAt) > 0 ? Number(hydrationDiag.startedAt) : 0
  return startedAt ? Date.now() - startedAt : null
}

/** 记录某集合的分页进度（`fetchAllRowsDetailed` 的 `onPage` 回调；**每页都写** ⇒ 中途超时也能看到读到哪）。 */
function noteHydrationProgress(key, progress) {
  if (!hydrationDiag || !progress) return
  hydrationDiag.current = `${key}@${progress.nextOffset}`
  hydrationDiag.pages[key] = progress.pages
  hydrationDiag.rows[key] = progress.rows
}

/** 组一份失败诊断读数（**只用于日志**，不进状态结构）。 */
function hydrationDiagReadout(extra = {}) {
  const diag = hydrationDiag || {}
  return {
    ...extra,
    attempt: diag.attempt,
    budgetMs: diag.budgetMs,
    elapsedMs: hydrationElapsedMs(),
    /* 当前正卡在哪一页（`<集合>@<游标>`）；超时阶段名通常与它同值。 */
    current: diag.current || '',
    pagesDone: diag.pages || {},
    rowsFetched: diag.rows || {},
    pageSize: CLOUD_PAGE_SIZE,
    maxPages: CLOUD_MAX_PAGES,
    stageBudgets: CLOUD_STAGE_BUDGET_MS
  }
}

/**
 * 失败诊断通道（**只打日志**）：标签 `[xiai:cloudbase]` ＋ 一行 JSON 读数。
 * 挂在 `fail()` 单点 ⇒ **每条**失败状态（含超时 / 集合读不到 / 查询抛错）都会留一条读数。
 */
function warnHydrationFailure(reason, extra = {}) {
  try {
    console.warn('[xiai:cloudbase] 水合失败诊断', JSON.stringify(hydrationDiagReadout({ reason, ...extra })))
  } catch {
    /* 诊断通道绝不影响失败状态机。 */
  }
}

let hydration = null
/**
 * **代次守卫（v2 必修 1）**：每轮水合开始时 +1；超时判负时再 +1 ⇒ **作廢本輪**，
 * 這樣「逾時後才落定的僵尸階段」的狀態寫入會被守衛擋掉（不會把 `failed` 覆寫成 `ready`）。
 */
let generation = 0

/* **v3 T1：待重試窗口**（`sdk-load` 超時後的那 0.8 s）。任何新一輪開始時都會把它作廢，
   並把它的 promise **接到新一輪的結論上** ⇒ 不留永不落定的懸空 promise（否則 `await` 它的
   調用方會永久掛住）。 */
let retryTimer = null
let retryResolve = null

/** 写入失败态（**代次守卫**：非本轮 ⇒ 一字不写，避免僵尸阶段覆盖既有结论）。 */
function fail(gen, reason, message, extra = {}) {
  if (gen !== generation) return statusRef.value
  /* **失败诊断（本单补，单点挂载）**：每条失败状态都留一条带
     「阶段 / 页数 / 行数 / 耗时 / 页宽」的 `console.warn` ⇒ 水合超时与
     「集合读不到」下次能一眼分开（读数见 8.0 节）。
     `collection` 是**纯诊断键**（只进日志、不进状态结构 ⇒ 状态键面一字未变）。 */
  const { collection = '', ...statusExtra } = extra
  warnHydrationFailure(reason, {
    ...statusExtra,
    message,
    stage: typeof statusExtra.timeoutStage === 'string' ? statusExtra.timeoutStage : '',
    collection
  })
  setStatus('failed', { reason, message, ...statusExtra })
  appRef = null
  return statusRef.value
}

/**
 * 水合（一次性把 237 行拉进内存快照）。本**轮**预算由 `budget` 决定，`deadline` 是到点时刻。
 * 阶段：SDK 装载 → `sdk.init` → 匿名登录 → 逐集合分页查询 —— **每个 await 都被预算包住**
 * （单阶段上限 ＝ `min(阶段预算, 本轮剩余)`，见 `cloudStageBudgetMs()`）。
 * 超时以 `CloudTimeoutError` **上抛**，由 `startHydrationRound()` 统一转成
 * `failed / TIMEOUT` 或（`sdk-load` 阶段的）自动重试。
 * @param {number} attempt 轮次（1 首轮 / 2 自动重试轮）；随状态上报，便于线上排障
 */
async function hydrate(gen, deadline, budget, attempt = 1) {
  const config = cloudBaseConfig()
  if (!cloudBaseConfigured()) {
    if (gen === generation) setStatus('off', { reason: 'NOT_CONFIGURED', message: '未配置 CloudBase 数据源，使用本地实现', envId: '' })
    return statusRef.value
  }
  if (gen !== generation) return statusRef.value
  setStatus('pending', {
    reason: attempt > 1 ? 'HYDRATING_RETRY' : 'HYDRATING',
    message: attempt > 1 ? `正在重試讀取雲端資料（第 ${attempt} 輪）…` : '正在讀取雲端資料…',
    envId: config.envId,
    timeoutMs: budget,
    attempt,
    timeoutStage: '',
    counts: { seals: 0, faces: 0, images: 0, correctionsPublic: 0, correctionSummaries: 0, publishers: 0 },
    /* **新一轮起跑即清零逐集合降级读数**（与 `timeoutStage` 同生命周期：上一轮的
       `unavailable` / `diagnostics` 不得冒充本轮读数）。 */
    unavailable: [],
    diagnostics: {},
    fetchedAt: ''
  })
  let sdk = null
  try {
    sdk = await withBudget(loadCloudBaseSdk(), deadline, 'sdk-load')
  } catch (err) {
    if (err instanceof CloudTimeoutError) throw err
    sdk = null
  }
  if (!sdk || typeof sdk.init !== 'function') {
    return fail(gen, 'SDK_UNAVAILABLE', 'CloudBase SDK 不可用，已回落到本機示範資料')
  }
  let app = null
  try {
    app = sdk.init({
      env: config.envId,
      /* SDK 默認 15 秒（與函數超時取較短者）—— 見 CLOUD_SDK_TIMEOUT_MS 的頭注。 */
      timeout: CLOUD_SDK_TIMEOUT_MS,
      ...(config.region ? { region: config.region } : {}),
    })
  } catch {
    return fail(gen, 'SDK_UNAVAILABLE', 'CloudBase 初始化失敗，已回落到本機示範資料')
  }
  const auth = app && typeof app.auth === 'function' ? app.auth({ persistence: 'local' }) : null
  if (auth) {
    try {
      const user = await withBudget(ensureAnonymousLogin(auth), deadline, 'anonymous-login')
      if (!user) return fail(gen, 'ANONYMOUS_LOGIN_FAILED', '匿名登錄未取得登錄態，已回落到本機示範資料')
    } catch (err) {
      /* **超时 ⇒ 交给上层统一判 TIMEOUT**（与 SDK_UNAVAILABLE / 匿名登录失败同一条回落路径）。 */
      if (err instanceof CloudTimeoutError) throw err
      return fail(gen, 'ANONYMOUS_LOGIN_FAILED', '匿名登錄失敗，已回落到本機示範資料')
    }
  }
  const db = app && typeof app.database === 'function' ? app.database() : null
  if (!db || typeof db.collection !== 'function') {
    return fail(gen, 'DATABASE_UNAVAILABLE', 'CloudBase 資料庫不可用，已回落到本機示範資料')
  }
  const raw = {}
  const paging = {}
  /* **空集诊断容器（§3c）**：逐集合判定 → 诚实空态 / 可疑空集分别登记。 */
  const emptyVerified = []
  const emptySuspects = []
  /* **逐集合降级容器（本单）**：`unavailable` ＝ 本轮查询抛错 / 集合不存在而被**置空集**的集合键；
     `diagnostics` ＝ 同一事实的**诊断量**（键形如 `publishers_unavailable`、值 `1`）。
     两者随 `ready` / 失败状态一并上报，新一轮 `pending` 清零（见 `setStatus` 的各处 patch）。 */
  const unavailable = []
  const diagnostics = {}
  /* **失败诊断（本单补）**：记下「正在读哪个集合」⇒ 查询抛错时 `fail()` 的
     `console.warn` 能点名是哪一族集合读不到（超时则由 `CloudTimeoutError.stage` 承载）。 */
  let currentCollection = ''
  try {
    for (const [key, collectionName] of Object.entries(CLOUD_COLLECTIONS)) {
      currentCollection = collectionName
      if (hydrationDiag) hydrationDiag.current = `${collectionName}@0`
      let detailed
      try {
        detailed = await fetchAllRowsDetailed(db, collectionName, {
          deadline,
          /* **进度回调（纯诊断）**：每页写一次「已完成页数 / 已取行数 / 下一游标」。 */
          onPage: (progress) => noteHydrationProgress(collectionName, progress)
        })
      } catch (err) {
        /* **超时照旧上抛**：`CloudTimeoutError` 是**总预算**状态机（要走 TIMEOUT / 自动重试），
           不是「某个集合读不到」—— 降级只接手**非超时**的查询失败。 */
        if (err instanceof CloudTimeoutError) throw err
        /* **逐集合降级（本单）**：集合不存在 / 查询真抛错 ⇒ **只**把该集合置空集并登记诊断量
           ⇒ ① **不中断**后续集合的分页读取（`continue` 而非 `return` / `break`）；
              ② **不把整轮回落本机**（本轮照旧可以 `ready`，其余集合的行照常交出）；
              ③ 读不到 ≠ 读回 0 行 ⇒ **不进 §3c 空集裁定**（那条判据只对「真读回 0 行」有效，
                 否则会把「查询抛错」误报成「雲端 0 列」）。
           `collection` / `key` 只进 `console.warn` 与诊断读数，**不改任何 reason 字面值**。 */
        unavailable.push(key)
        diagnostics[`${key}_unavailable`] = 1
        raw[key] = []
        paging[key] = { pages: 0, duplicatesRemoved: 0, ordered: false, uniqueIds: 0 }
        try {
          console.warn(
            '[xiai:cloudbase] 集合逐集合降级（仅该集合置空集，其余集合照常水合）',
            JSON.stringify({
              key,
              collection: collectionName,
              reason: 'QUERY_FAILED',
              message: (err && err.message) || '未知原因'
            })
          )
        } catch {
          /* 诊断通道绝不影响水合状态机（与 `warnHydrationFailure` 同尺）。 */
        }
        continue
      }
      raw[key] = detailed.rows
      /* 分页读数**如实上报**（页数 / 去重网命中数 / 是否真带稳定次序 / 唯一 `_id` 数）。 */
      paging[key] = {
        pages: detailed.pages,
        duplicatesRemoved: detailed.duplicatesRemoved,
        ordered: detailed.ordered,
        uniqueIds: detailed.uniqueIds
      }
      /* **可疑空集判定（§3c）**：云端**静默返回 0 行**不再被当成「真空」——
         本地同集合有数据 ⇒ 可疑（下面走失败状态机回落本地）；本地也空 ⇒ 诚实空态（不回落，
         也**绝不**把本机种子当云端数据）。 */
      const verdict = cloudEmptyVerdict(key, detailed.rows)
      if (verdict.cloud === 0) {
        if (verdict.suspect) emptySuspects.push(verdict)
        else emptyVerified.push(verdict)
      }
    }
  } catch (err) {
    if (err instanceof CloudTimeoutError) throw err
    /* `collection` ＝ 纯诊断键（只进 `console.warn`，不进状态）：点名**哪个集合**读失败。 */
    return fail(gen, 'QUERY_FAILED', `雲端資料讀取失敗（${(err && err.message) || '未知原因'}），已回落到本機示範資料`, {
      collection: currentCollection,
      unavailable,
      diagnostics
    })
  }
  /* **可疑空集 ⇒ 回落（§3c）**：与 `QUERY_FAILED` **同一条失败状态机**（`fail()` ⇒ `failed` ⇒
     `db.js::readCollection` 走既有「非 ready」分支 ⇒ 本地实现）；诊断字段（集合名 / 云端行数 /
     本地行数）随状态上报 ⇒ 线上排障一眼分得清「真空」与「被权限/配置挡了」。 */
  if (emptySuspects.length > 0) {
    return fail(
      gen,
      CLOUD_EMPTY_SUSPECT,
      `雲端資料可疑為空（${emptySuspects
        .map((item) => `${item.collection} 雲端 ${item.cloud} 列 / 本機 ${item.local} 列`)
        .join('、')}），已回落到本機示範資料`,
      { emptySuspect: emptySuspects, emptyVerified, unavailable, diagnostics }
    )
  }
  if (gen !== generation) return statusRef.value
  const snapshot = {
    fetchedAt: new Date().toISOString(),
    provenanceKept: config.keepProvenance,
    orderField: CLOUD_ORDER_FIELD,
    orderDirection: CLOUD_ORDER_DIRECTION,
    paging
  }
  for (const [key, rows] of Object.entries(raw)) {
    snapshot[key] = rows.map((doc) => NORMALIZERS[key](doc, { keepProvenance: config.keepProvenance }))
  }
  appRef = app
  snapshotRef.value = snapshot
  /* 计数按 `CLOUD_COLLECTIONS` 的键面**动态汇总**（新增集合自动纳入，不再写死三个键）。 */
  const counts = {}
  let hydratedRows = 0
  for (const key of Object.keys(CLOUD_COLLECTIONS)) {
    counts[key] = Array.isArray(snapshot[key]) ? snapshot[key].length : 0
    hydratedRows += counts[key]
  }
  setStatus('ready', {
    reason: 'OK',
    message: `雲端資料已就緒（${hydratedRows} 列）`,
    envId: config.envId,
    counts,
    paging,
    attempt,
    timeoutStage: '',
    /* **诚实空态如实登记（§3c）**：云端 0 行且本地同集合也为空 ⇒ **不回落**，但状态留痕；
       可疑空集（已回落）此时恒为空集（有可疑即已 `failed`）。 */
    emptyVerified,
    emptySuspect: [],
    /* **逐集合降级如实登记（本单）**：被降级的集合（如 `publishers`）已置空集并登记诊断量
       （`diagnostics.publishers_unavailable`）—— 整轮**照旧 `ready`**（不回落本机）。 */
    unavailable,
    diagnostics,
    fetchedAt: snapshot.fetchedAt
  })
  return statusRef.value
}

/**
 * **起一輪水合**（唯一入口：首輪 / `sdk-load` 超時後的自動重試輪 / 顯式重試都走這裡）。
 *
 * 任何新一輪都會**作廢待重試窗口**，並把它的 promise 接到本輪結論上（不留懸空 promise）。
 * 超時的分派（v3 T1）：`sdk-load` 階段且是首輪 ⇒ `scheduleHydrationRetry()`
 * （狀態維持 `pending / HYDRATING_RETRY` ⇒ 視圖維持載入態、**不回落本地**）；
 * 其餘一律走既有 `failed / TIMEOUT` 回落路徑（**不拖長**：鑑權 / 查詢面立即失敗就立即回落）。
 * @param {number} budget 本輪總預算（毫秒；0 ⇒ 不設限，僅測試）
 * @param {number} attempt 輪次（1 首輪 / 2 自動重試輪）
 */
function startHydrationRound(budget, attempt) {
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  const supersededResolve = retryResolve
  retryResolve = null
  generation += 1
  const gen = generation
  const deadline = budget > 0 ? Date.now() + budget : 0
  /* **失败诊断（本单补）**：每轮重置读数容器（轮次 / 本轮预算 / 起点）⇒ 失败时的日志
     能给出「第几轮、预算多少、已耗时多少、读到哪、读了几行」。 */
  beginHydrationDiag(attempt, budget)
  /* **同步起跑**（`hydrate()` 是 async 函数 ⇒ 体内首个 await 之前**同步**执行）：
     `pending` 状态必须在**本次调用返回前**就位 —— 否则紧随其后的同步读取会读到 `off`
     ⇒ 走回本地种子（「先假后真」）。 */
  const round = hydrate(gen, deadline, budget, attempt).catch((err) => {
    if (err instanceof CloudTimeoutError) {
      /* **已作廢的輪次**（例如用户已 `retry`）⇒ 本輪的逾時**一字不寫**（不得覆寫新輪的結論）。 */
      if (gen !== generation) return statusRef.value
      if (attempt === 1 && CLOUD_RETRYABLE_TIMEOUT_STAGES.includes(err.stage)) {
        return scheduleHydrationRetry(budget, err)
      }
      /* 先**作廢本輪**（僵尸阶段的后续写入一律被代次守卫挡掉），再写失败态。 */
      generation += 1
      /* **失败文案不误导（本单）**：印「阶段 + 本轮预算 + 已耗时」——
         与 `QUERY_FAILED`（查询真抛错）/ `CLOUD_EMPTY_SUSPECT`（集合回 0 行）三分得开；
         已耗时读数来自 `hydrationDiag`（拿不到 ⇒ 印「—」，不编数）。 */
      const elapsed = hydrationElapsedMs()
      return fail(
        generation,
        'TIMEOUT',
        `雲端資料讀取超時（本輪預算 ${budget} ms，已用 ${elapsed === null ? '—' : elapsed} ms，階段「${err.stage}」未落定），已回落到本機示範資料`,
        { timeoutMs: budget, timeoutStage: err.stage, attempt }
      )
    }
    if (gen !== generation) return statusRef.value
    return fail(gen, 'QUERY_FAILED', `雲端資料讀取失敗（${(err && err.message) || '未知原因'}），已回落到本機示範資料`)
  })
  if (supersededResolve) supersededResolve(round)
  return round
}

/**
 * **`sdk-load` 超時後的自動重試**（见 `CLOUD_HYDRATE_RETRY_*` 头注的理由）。
 * 本函數**不寫 `failed`**：作廢本輪（`generation += 1`，僵屍階段一律被擋）後把狀態留在
 * `pending / HYDRATING_RETRY` ⇒ `db.js::readCollection` 的 `pending` 分支照舊返回空集、
 * **不回落本地種子**（避免把 8 行示範資料當成 79 行藏品展示）；延遲後起重試輪。
 * @returns {Promise<object>} 重試輪的結論（或新一輪的結論，若窗口內被顯式重試取代）
 */
function scheduleHydrationRetry(budget, err) {
  generation += 1 /* 作廢本輪 */
  /* **失败诊断（本单补）**：重试窗口**不写 `failed`**（不走 `fail()`）⇒ 在这里补一条
     `console.warn`，否则「`sdk-load` 超时 → 自动重试」这一段在线上不留痕（读数含
     阶段 / 阶段预算 / 本轮已耗时 / 已完成页数）。 */
  warnHydrationFailure('TIMEOUT', {
    stage: err.stage,
    stageBudgetMs: err.budgetMs,
    timeoutMs: budget,
    retryScheduled: true,
    collection: ''
  })
  setStatus('pending', {
    reason: 'HYDRATING_RETRY',
    /* **D-1**：必须印**该阶段实际耗尽的等待上限**（`CloudTimeoutError.budgetMs`
       ＝ `min(阶段预算, 本輪剩余)`，如 `sdk-load` 的 12000），**不得**印本轮的**总预算**
       （45000）—— 后者会让人误以为「等了 45 秒」，与真实归因不符。 */
    message: `雲端資料載入較慢（階段「${err.stage}」超出 ${err.budgetMs} ms 預算），即將自動重試…`,
    timeoutMs: budget,
    timeoutStage: err.stage,
    retryBudgetMs: CLOUD_HYDRATE_RETRY_BUDGET_MS,
    attempt: 2,
    counts: { seals: 0, faces: 0, images: 0, correctionsPublic: 0, correctionSummaries: 0, publishers: 0 },
    unavailable: [],
    diagnostics: {},
    fetchedAt: ''
  })
  return new Promise((resolve) => {
    retryResolve = resolve
    retryTimer = setTimeout(() => {
      retryTimer = null
      hydration = startHydrationRound(CLOUD_HYDRATE_RETRY_BUDGET_MS, 2)
    }, CLOUD_HYDRATE_RETRY_DELAY_MS)
  })
}

/**
 * 启动/按需触发水合（**幂等**：并发调用共用同一份 promise）。
 * 未配置 ⇒ 立刻回 `off`（一次网络都不发）；失败 ⇒ `failed` ⇒ 数据层自动回落本地实现。
 *
 * **v2 必修 1（超时护栏）／v3 T1（分阶段预算 + 冷启动重试）**：本轮的总预算在**开始时**算出
 * （`deadline = now + 预算`），所有阶段共享它、单阶段另受自己的预算约束（见
 * `cloudStageBudgetMs()`）；超预算 ⇒ 结构化 `failed / TIMEOUT`（或 `sdk-load` 阶段先自动重试
 * 一輪）⇒ **同一条回落路径**。⇒ 页面**不会**停留在 `pending`（质检实据的「长期空态」由此消除），
 * 也不会因为一次冷緩存慢加载就把 79 行藏品静默换成 8 行示范数据。
 * 重试能力保留：`retryCloudBaseHydration()`、以及 `sdk-load` 阶段的一次自动重试。
 */
export function ensureCloudBaseHydration() {
  if (!cloudBaseConfigured()) {
    /* 未配置：**只在状态真的变了才写**（本函数会被数据层的每次读取调用 ⇒ 避免响应式空转）。 */
    if (stateRef.value !== 'off') {
      setStatus('off', { reason: 'NOT_CONFIGURED', message: '未配置 CloudBase 数据源，使用本地实现', envId: '' })
    }
    return Promise.resolve(statusRef.value)
  }
  if (!hydration) hydration = startHydrationRound(cloudBaseTimeoutMs(), 1)
  return hydration
}

/** 重試（已 `failed` / 載入過久時用；清掉一次性状态后重新水合 ⇒ 走同一套预算与回落规则）。 */
export function retryCloudBaseHydration() {
  hydration = null
  generation += 1
  return ensureCloudBaseHydration()
}

/**
 * **仅测试 / 排障用**：清空一次性状态（快照、缓存、注入的 app），让下一轮水合从头开始。
 * 生产代码**不得**调用（正常路径只有启动时那一次水合）。
 */
export function resetCloudBaseSource() {
  generation += 1
  hydration = null
  appRef = null
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  const pendingResolve = retryResolve
  retryResolve = null
  tempUrlCache.clear()
  objectCache.clear()
  snapshotRef.value = null
  setStatus('off', {
    reason: 'NOT_CONFIGURED',
    message: '未配置 CloudBase 数据源，使用本地实现',
    envId: '',
    counts: { seals: 0, faces: 0, images: 0, correctionsPublic: 0, correctionSummaries: 0, publishers: 0 },
    attempt: 0,
    timeoutStage: '',
    emptyVerified: [],
    emptySuspect: [],
    unavailable: [],
    diagnostics: {},
    fetchedAt: ''
  })
  /* 待重試窗口被作廢 ⇒ 它的 promise 接到「已重置」的結論上（不懸空）。 */
  if (pendingResolve) pendingResolve(statusRef.value)
}
