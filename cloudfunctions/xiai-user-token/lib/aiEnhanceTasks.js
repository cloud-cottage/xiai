'use strict'
/**
 * 玺爱 · **管理员「人工智能修復 · 异步两段式」（`ai-enhance-submit` / `ai-enhance-status` /
 * `ai-enhance-list`）唯一实现点**
 * ============================================================================
 * 背景（派单方实测真因）：旧的同步长调用（一次 HTTP 往返跑完「预扣 → 上游入队 → 轮询 90 秒
 * → 下载 / 转码 / 入库」，实测 24〜53 秒）会被 CloudBase 网关约 60 秒掐断回包，而云函数
 * （超时 900 秒）仍在继续跑并写成功 ⇒ 用户看到「本次未寫入」，实际已扣金、候选图已入库。
 * 本单把长任务拆成**两次快调用**：`ai-enhance-submit`（提交：预扣 + 上游入队 ＋ 同步入册，段墙钟预算 50 秒 —— 段内上游 POST 预算 45 秒）
 * 与 `ai-enhance-status`（单轮推进：查上游 + 取图 + 入册，整轮预算 45 秒 —— 三段一律用整轮剩余预算封顶），彻底绕开网关上限；
 * `ai-enhance-list` 为该印面下**未采纳**候选任务的只读清单。
 *
 * **提交段三个预算数（按实测真因调升；演进理由见常量面「提交段三个预算数」注块）**：
 * 上游 POST 预算 **45 秒** ／ 提交段整段硬上限 **50 秒** ／ 收尾宽限 **6 秒**
 * ⇒ 最坏墙钟 **56 秒 < 网关约 60 秒**；起因是该上游 `nano-banana-fast` **同步出图**、
 * 实测 24〜53 秒，旧 25 秒预算卡在真实生成耗时的一半（正常一次生成也必超时退款）。
 *
 * 职责（本单范围）：三 op 的载荷封闭键面 / 管理员门复核 / 幂等预查 / 图源取字节 / 上游配置 /
 * 预扣与退款 / 上游入队与单轮查询 / 取图与入册 / 任务行状态机与清单投影 —— 只在此落地；
 * `lib/ops.js` 只做**注册与薄委派**（不写第二套逻辑）。
 *
 * 冻结契约（逐条）：
 *  ① **新集合 `xiai_ai_enhance_tasks`（服务端专属）**：登记方式与 `lib/ledger.js` 的
 *     `xiai_balances` 同族 —— 集合名字面只活在本文件（`AI_ENHANCE_TASKS_COLLECTION`），
 *     **不进** `lib/ops.js::COLLECTIONS` 登记表、**更不进**前端 `CLOUD_COLLECTIONS` ⇒ 客户端零读面；
 *     读写一律经 `lib/ops.js` 的既有读点（`readRows`）与唯一写点（`persist`）。
 *     行字段（冻结，**本单 19 → 20**）：`_id`（＝对外 `task_id` ＝ `aiet-` ＋ `sha256(uid 竖线 request_id)` 十六进制
 *     **前 16 位**）、`uid`、`request_id`、`source_image_id`、`seal_id`、`face_id`、
 *     `model`（**档位 id 逐字**；**读旧行缺该键 ⇒ 按默认档 `banana` 处理、只读不回填**）、`status`
 *     （**只允许** `SUBMITTED` / `RUNNING` / `READY` / `FAILED` 四个字面值）、`upstream_task_id`、
 *     `upstream_status`（数字）、`product_image_id`、`charge_amount`、`charge_state`
 *     （**恰两字面值** `PENDING`（已落行、尚未扣费）/ `CHARGED`（已扣费）；**读旧行缺该键 ⇒
 *     按 `CHARGED` 处理、历史行一行不改**）、`charge_balance_after`、
 *     `error_reason`、`error_message`、`refunded`（布尔）、`created_at`、`updated_at`、
 *     `deadline_at`；另按派单方明文点名补记 `elapsed_ms`（入册耗时）。
 *  ② **管理员门**：三 op 的**第一行**都是既有的 `ops.adminWhitelistDenial`（零读零写地拒；
 *     缺 env / 非白名单 ⇒ 结构化拒绝，**不因未配置而放行**）。
 *  ③ **`ai-enhance-submit`**：载荷封闭**恰五键** `image_id` / `seal_id` / `face_id` / `request_id`
 *     / `model`（**本单扩面**：必填仍恰四键 —— `model` 缺位或空串 ⇒ 按默认档 `banana`；
 *     非字符串或不在封闭两值集 `banana` / `qwen-image-3.0-pro` ⇒ `INVALID_VALUE`（文案列出两个
 *     合法值）、**零扣费零写入未调上游**；多一键 / 少必填键都拒；`request_id` 必须 8〜64 位
 *     字母数字或下划线横线，否则 `INVALID_VALUE`）
 *     → 幂等预查（同 uid 同 `request_id` 已有行 ⇒ **直接回放该行，零扣费零上游**；行是
 *     `charge_state:'PENDING'` 的中断残留 ⇒ **续做本跳**，不回放半成品）
 *     → 读源影像行与对象字节（与 `lib/aiEnhance.js` ④ 步**同一套拒绝面**，零扣费）
 *     → 解析档位（`aiModelProfiles.resolveProfile`；缺配置则零扣费）→ **先落任务行 `SUBMITTED`（`charge_state:'PENDING'` ＋
 *     `charge_amount:0`）→ 预扣 10 金 → 回写 `charge_amount:10 / charge_state:'CHARGED' /
 *     charge_balance_after`**（`idem_key` 形态沿用 `ai-enhance-<image_id>-<request_id>`）
 *     → 调上游取任务号 / 图（**协议按档位分叉、只在上游调用处分支**：`banana` ＝ `POST /images/edits`、
 *     `qwen-image-3.0-pro` ＝ `POST /images/generations`，入册 / 退款 / 幂等仍同一套；
 *     **上游 POST 预算 45 秒 / 整段墙钟 50 秒**：读源字节 / 解配置 /
 *     落行 / 扣费 / 上游 POST 每步都在段内，超时即**先退款、再把行转 `FAILED(UPSTREAM_ERROR,
 *     「提交超過 45 秒…」)`**、**绝不等网关约 60 秒**；收尾写库另给 ≤6 秒宽限 ⇒ 最坏总时长 ≤ 56 秒）
 *     → 行回写 `upstream_task_id`、`deadline_at` ＝ `created_at` ＋ 20 分钟。成功回包**恰五键**
 *     `ok / task_id / status / source_image_id / charge{amount,balance}`；失败回包**恰四键**
 *     `ok / reason / message / refunded`。上游是同步回图的老形态 ⇒ **submit 内直接完成入库并置
 *     `READY`**，回包形状不变（仍恰五键、**不带 `image_id`** —— `image_id` 只由 status op 给出）。
 *     **任何失败路径 ⇒ 行转 `FAILED` ＋ 退款**（沿用 `refundTen`，`refunded` 照实报；**本次未真扣费
 *     的路径零退款** —— 绝不凭空 +10 金）。
 *  ④ **`ai-enhance-status`**：载荷封闭**恰一键** `task_id` → 读任务行（不存在 ⇒ `INVALID_VALUE`，
 *     文案写明「該修復任務不存在」）→ 已是 `READY` / `FAILED` 终态 ⇒ **直接回放，零上游零扣费**
 *     → 否则**单轮推进**：查上游（单查预算 20 秒）；`pending` / `processing` ⇒ 行置 `RUNNING`
 *     并回 `RUNNING`；`completed` ⇒ 同轮内下载（预算 25 秒）＋ 判容器 ＋ 内容寻址上传 ＋
 *     影像行入册（整段预算 45 秒；`seq` 走既有单点 `nextImageSeqOf`，**绝不自算号**）⇒ 行置
 *     `READY`、记 `product_image_id` 与 `elapsed`；`failed` / `violation`、或已过 `deadline_at`、
 *     或整轮超过预算 ⇒ **退款（只退一次，行上 `refunded` 布尔为护栏）并置 `FAILED`**。
 *     回包三种形态封闭：`RUNNING` **恰四键** `ok / task_id / status / upstream_status`；
 *     `READY` **恰七键** `ok / task_id / status / image_id / preview{mime,sha256} /
 *     charge{amount,balance} / row{候选影像行本体，行读不到时 null}`（v1.158：`row` 供客户端镜像）；`FAILED` **恰五键** `ok(false) / reason / message / refunded / status`。
 *  ⑤ **`ai-enhance-list`**（只读）：载荷封闭**恰一键** `face_id`；回**该印面下所有未采纳的候选
 *     任务**（`READY` 且 `product_image_id` 已被任一印面行 `face_image_id` / `edge_image_ids`
 *     引用者视为**已采纳**、不回）。成功**恰两键** `ok / rows`，每行**恰六键** `task_id / status /
 *     image_id / source_image_id / created_at / error_message`（无值一律空串）；失败**恰三键**。
 *     按 `created_at` 倒序、最多 20 行。
 *  ⑥ **`reason` 零新增**：只用既有冻结值 `UPSTREAM_ERROR` / `INVALID_VALUE` / `FORBIDDEN` /
 *     `MISSING_REQUIRED` / `INVALID_FIELD` / `INSUFFICIENT_POINTS` / `CONFIG_MISSING` /
 *     `STORAGE_UNAVAILABLE`；回包里**绝不出现 `plan` 等内部字段**。
 *  ⑦ **文案繁體**：一切上屏与 `console` 文案均为繁体（自检：简体转繁体后与原文相等）。
 *  ⑧ **写库纪律**：写行一律走 `ops.persist`（载荷不带 `_id`，`persist` 已剥）；读该集合命中
 *     「集合不存在」⇒ 按 `lib/config.js::isCollectionNotExistError` 的既有口径**降级为空集**；
 *     **写面失败绝不吞成成功**（一律结构化失败上报）。
 *  ⑨ **既有 `ai-enhance-face` / `ai-enhance-discard` 逐字不变**（本文件零改动那两个实现点、
 *     两文件互不 require 彼此的主流程）。
 *
 * 复用面（**不写第二套账本 / 第二套读写点**）：预扣与退款走 `lib/ledger.js` 的
 * `chargePoints` / `refundPoints`（＝ `lib/aiEnhance.js::chargeTen` / `refundTen` 的同一账本单点、
 * 同一 `idem_key` 形态）；行读走 `ops.readRows`、行写走 `ops.persist`、对象字节走
 * `ops.readArtifactBytes` / `ops.uploadDisplayArtifactBytes`、`seq` 单点走
 * `ops.nextImageSeqOf` / `ops.imageSeqsOf`、门走 `ops.adminWhitelistDenial`、档位解析与上游协议走
 * `lib/aiModelProfiles.js`（**唯一档位注册表与协议适配点**；`banana` 档内部仍取
 * `lib/aiUpstream.resolveUpstreamSecret`，`qwen-image-3.0-pro` 档取 `XIAI_QIANWEN_API_KEY`）；魔数判容器 / 产物族 / 源键候选 / 幂等键 / 新影像行编号
 * 等纯函数一律取 `lib/aiEnhance.js` **已导出**的单点（`sniffImageMime` / `PRODUCT_MIME_EXT` /
 * `SOURCE_KEY_EXTS` / `SOURCE_KEY_PATTERN` / `SOURCE_MAX_BYTES` / `idemKeyOf` /
 * `imageIdOfIdemKey` / `AI_ENHANCE_SIZE` / `AI_ENHANCE_RESOLUTION` / `AI_ENHANCE_COST` /
 * `REF_TYPE_AI_IMAGE`）。上游 `POST /images/edits` 与 `GET /tasks/<id>` 的**单跳**取用
 * `lib/aiEnhance.js` ⑥ / ⑦ 的同一协议与同一常量（该文件不在本单写集 ⇒ 其内部封装未导出，
 * 此处按同一口径实现，**常量与纯函数全部复用其导出面**，不另立数值）。
 *
 * 存储 / 读点纪律：本文件**零集合句柄字面**（集合句柄调用 0 次；读写一律经 `lib/ops.js` 的
 * 既有导出）；上游明文 key 不打印、不日志、不进回包。
 * ============================================================================
 */

const crypto = require('crypto')
const { REASONS, deny, isCollectionNotExistError } = require('./config.js')
const { AI_ENHANCE_PROMPT } = require('./aiEnhancePrompt.js')
/* 纯函数与常量单点（已导出面）：产物族 / 源键形态 / 幂等键 / 新影像行编号 / 尺寸与分辨率 / 金额。 */
const aiEnhance = require('./aiEnhance.js')
/* 档位注册表与协议适配点单点（本单新增）：`model` 值域门 `modelIdOf` ＋ 档位解析
   `resolveProfile` ＋ 上游请求 / 取图字段 / 诊断短语的协议适配 —— 本文件不写第二套。 */
const aiModelProfiles = require('./aiModelProfiles.js')

/* --------------------------------------------------------------------------- *
  常量面（封闭；客户端一律不可改）
 * --------------------------------------------------------------------------- */

/** 三个 op 名（与 `lib/ops.js::ADMIN_OPS` 注册面逐字一致）。 */
const AI_ENHANCE_SUBMIT_OP = 'ai-enhance-submit'
const AI_ENHANCE_STATUS_OP = 'ai-enhance-status'
const AI_ENHANCE_LIST_OP = 'ai-enhance-list'

/** **新集合（服务端专属）**：登记方式同 `lib/ledger.js::LEDGER_COLLECTIONS`。 */
const AI_ENHANCE_TASKS_COLLECTION = 'xiai_ai_enhance_tasks'

/** 对外任务号前缀（＝ `_id` 前缀；`aiet-` ＋ 十六进制前 16 位）。 */
const TASK_ID_PREFIX = 'aiet-'

/** 任务状态（**只允许这四个字面值**）。 */
const TASK_STATUS = Object.freeze({
  SUBMITTED: 'SUBMITTED',
  RUNNING: 'RUNNING',
  READY: 'READY',
  FAILED: 'FAILED'
})

/** 单张修復成本（金）—— 唯一写值处沿规范 §3.67.2（引用 `lib/aiEnhance.js` 的导出常量）。 */
const AI_ENHANCE_COST = aiEnhance.AI_ENHANCE_COST

/** 任务期限：提交成功起 **20 分钟**（`deadline_at` ＝ 创建时刻 ＋ 本值）。 */
const TASK_DEADLINE_MS = 20 * 60 * 1000

/** `request_id` 形态：**8〜64 位**字母 / 数字 / 下划线 / 横线。 */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

/** 载荷封闭键面（各恰 N 键；未知键 ⇒ `INVALID_FIELD`、缺 / 空 ⇒ `MISSING_REQUIRED`）。
 *  **本单「档位」扩面**：submit 载荷由**恰四键 → 恰五键**（新增可选键 `model`）——
 *  `model` **不进**必填面（缺位 / 空串 ⇒ 按默认档 `banana`），故必填判定仍取
 *  `SUBMIT_REQUIRED_KEYS`（**恰四键，一字不改**）。 */
const SUBMIT_ALLOWED_KEYS = Object.freeze(['image_id', 'seal_id', 'face_id', 'request_id', 'model'])
const SUBMIT_REQUIRED_KEYS = Object.freeze(['image_id', 'seal_id', 'face_id', 'request_id'])
const STATUS_ALLOWED_KEYS = Object.freeze(['task_id'])
const LIST_ALLOWED_KEYS = Object.freeze(['face_id'])

/** 回包键面（封闭）。 */
const SUBMIT_SUCCESS_KEYS = Object.freeze(['ok', 'task_id', 'status', 'source_image_id', 'charge'])
const SUBMIT_FAILURE_KEYS = Object.freeze(['ok', 'reason', 'message', 'refunded'])
const STATUS_RUNNING_KEYS = Object.freeze(['ok', 'task_id', 'status', 'upstream_status'])
const STATUS_READY_KEYS = Object.freeze(['ok', 'task_id', 'status', 'image_id', 'preview', 'charge'])
const STATUS_FAILED_KEYS = Object.freeze(['ok', 'reason', 'message', 'refunded', 'status'])
const LIST_SUCCESS_KEYS = Object.freeze(['ok', 'rows'])
const LIST_FAILURE_KEYS = Object.freeze(['ok', 'reason', 'message'])
const LIST_ROW_KEYS = Object.freeze(['task_id', 'status', 'image_id', 'source_image_id', 'created_at', 'error_message'])

/** 退款流水的幂等键后缀（与原 `CHARGE` 的 `idem_key` 区分；原行不删）。 */
const REFUND_IDEM_SUFFIX = '-refund'

/* --------------------------------------------------------------------------- *
  提交段三个预算数（**按派单方实测真因上调；演进理由逐条**）
 * ---------------------------------------------------------------------------
 * 实测证据（新环境、已部署 `b4e153d`）：
 *   ① `probeAiUpstream` ⇒ `ok / http_status 200 / elapsed_ms 2769 / base_host www.maizitech.ai`
 *      ⇒ **出网正常**（不是平台问题）；
 *   ② 上游 `nano-banana-fast` 是**同步出图**（回包里直接带图、不是回 `task_id`），
 *      历史成功耗时 **24〜53 秒**；
 *   ③ 旧口径 `SUBMIT_POST_BUDGET_MS = 25000` 卡在真实生成耗时的一半 ⇒ 管理员真实提交
 *      （`CHARGE -10` @11:32:58Z）活到 25 秒上限才撞预算 ⇒ 退款 ＋ 置 `FAILED`
 *      （`upstream_task_id` 空、`error_message` = 「提交超過時限（25 秒）」）⇒ **正常一次生成也必超时、永不成功**。
 * ⇒ 只调预算口径、**逻辑一字不动**：
 *   · 上游 POST 预算 **25 → 45 秒**（历史耗时上限 53 秒以内的取值，给同步出图留空间）；
 *   · 提交段整段硬上限 **25 → 50 秒**（＝ POST 45 秒 ＋ 读源 / 落行 / 扣费 / 入册的段内余量）；
 *   · 收尾宽限 **10 → 6 秒**（退款 ＋ 行转 `FAILED` 的写库时间）。
 * ⇒ **最坏墙钟 ＝ 50 ＋ 6 ＝ 56 秒 < 网关约 60 秒掐断线**（原 25 ＋ 10 ＝ 35 秒同理，余量不变式）。
 * --------------------------------------------------------------------------- */

/** 上游 `POST /images/edits` **段内预算**：**50 秒**（超时即退款并置 `FAILED`；该上游为同步出图、
 *  历史成功耗时 24〜53 秒；**v1.161 生产实测两次都恰在 45,008 ms 撞 45 秒预算**（2026-12-10 09:19 / 12-11 04:16）
 *  ⇒ 提到 50 秒，仍留 6 秒给段尾写库 + 网关线）。 */
const SUBMIT_POST_BUDGET_MS = 80000
/** 提交段**整段墙钟硬上限**：**54 秒**（绝对截止 ＝ 提交起始 ＋ 本值；读源字节 / 解配置 / 落行 /
 *  扣费 / 上游 POST / 同步入册 / 行回写**每步都在段内**，到点即停止等待）。 */
const SUBMIT_SEGMENT_BUDGET_MS = 85000
/** 提交段**收尾写库**（退款 ＋ 行转 `FAILED`）宽限：**≤2 秒** —— 绝对截止 ＝ 段截止 ＋ 本值
 *  ⇒ 最坏总时长 ≤ 56 秒（54 ＋ 2，低于客户端 submit 超时 60 秒与网关约 60 秒掐断线）。 */
const SUBMIT_CLEANUP_GRACE_MS = 2000
/** 任务行 `charge_state`（**恰两字面值**）：`PENDING` ＝ 已落行尚未扣费 / `CHARGED` ＝ 已扣费。
 *  **读旧行缺该键 ⇒ 按 `CHARGED` 处理**（历史行一行不改、照旧走退款护栏）。 */
const CHARGE_STATE = Object.freeze({ PENDING: 'PENDING', CHARGED: 'CHARGED' })

/** 提交段**阶段游标**（封闭表；`ai-enhance-submit` 段级超时指纹的 `phase=` **只允许取本表字面值**）。
 *  **零敏感纯枚举** —— 不含 URL / key / 请求体 / 任何载荷。推进顺序（唯一推进点在
 *  `submitEnhanceTask` 内，逐段随流程写入）：
 *  `PRECHECK`（幂等预查读任务行）→ `SOURCE`（读源影像行 / 读源字节）→ `CONFIG`（解上游配置）→
 *  `LAYOUT`（先落任务行 `SUBMITTED`）→ `CHARGE`（预扣 ＋ 扣费实况回写）→ `POST`（上游 POST；
 *  其内「取图下载」相位经回传缝推进到 `DOWNLOAD`）→ `COMMIT`（行回写 `upstream_task_id`）
 *  / `INGEST`（产物入册）→ `COMMIT`（`READY` 行回写）。 */
const SUBMIT_STAGE = Object.freeze({
  PRECHECK: 'PRECHECK',
  SOURCE: 'SOURCE',
  CONFIG: 'CONFIG',
  LAYOUT: 'LAYOUT',
  CHARGE: 'CHARGE',
  POST: 'POST',
  DOWNLOAD: 'DOWNLOAD',
  INGEST: 'INGEST',
  COMMIT: 'COMMIT'
})

/** 单轮推进预算（status op）：单查 20 秒 / 下载 25 秒 / 入册段 45 秒 / **整轮 45 秒**
 *  （整轮 45 秒 ＝ 规范 §3.80.6 / `AC-698`「單次完成（下載 ＋ 轉碼 ＋ 入庫）整體控制在 45 秒以內」；
 *   显著低于 CloudBase 网关约 60 秒掐断线 —— 该上限并不精确（实测 53 秒可回、106 秒必被掐），
 *   故留足余量；**三段一律用整轮剩余预算封顶**（`min(段预算, 剩余预算)`），任何一段都不在
 *   整轮截止之后才发网络请求；整轮超预算 ⇒ 退款并置 `FAILED`）。 */
const STATUS_QUERY_BUDGET_MS = 20000
const STATUS_DOWNLOAD_BUDGET_MS = 25000
const STATUS_INGEST_BUDGET_MS = 45000
const STATUS_ROUND_BUDGET_MS = 45000
/** 开新一段（下载 / 入册）前的整轮剩余预算下限：不足 ⇒ **不退款、不改终态**，
 *  回 `RUNNING` 让下一轮续做（绝不因预算过小直接判死）。 */
const STATUS_MIN_STEP_BUDGET_MS = 5000

/** 整轮剩余预算（毫秒；**≤ 0 ＝ 整轮预算已尽**）。**每段开工前重查** —— 前段吃掉多少，后段就少多少。 */
function remainingRoundBudgetMs(roundStartedAt) {
  return STATUS_ROUND_BUDGET_MS - (Date.now() - roundStartedAt)
}

/** `ai-enhance-list`：返回上限 20 行；单次读取护栏 200 行（读回后服务端排序 / 截断）。 */
const LIST_MAX_ROWS = 20
const LIST_SCAN_LIMIT = 200

/** 引用扫描护栏（采纳判定用；口径同 `lib/aiEnhanceDiscard.js`）。 */
const FACE_REFERENCE_LIMIT = 64
const FACE_EDGE_SCAN_LIMIT = 1000

/** 摘要形态（64 位小写十六进制）。 */
const DIGEST_PATTERN = /^[0-9a-f]{64}$/

/** 上游认证方案词（HTTP `Authorization` 头的谓词；与 `lib/aiEnhance.js` ⑥ / ⑦ 逐字一致）。 */
const AUTH_SCHEME = 'Bearer'

/** 认证头名（**取值单点在 `authorizationValueOf`** —— 头名只在此登记一处）。 */
const AUTH_HEADER_NAME = 'Authorization'

/** 认证头取值（谓词 ＋ 空格 ＋ 解密后的 key；**明文 key 永不进回包、不打印**）。 */
function authorizationValueOf(upstream) {
  return [AUTH_SCHEME, text(upstream.key)].join(' ')
}

/** 认证头（`Content-Type` 可选 ＋ `Authorization` 恒在；取值单点见 `authorizationValueOf`）。 */
function authHeadersOf(upstream, contentType) {
  const headers = {}
  if (contentType) headers['Content-Type'] = contentType
  headers[AUTH_HEADER_NAME] = authorizationValueOf(upstream)
  return headers
}

/* --------------------------------------------------------------------------- *
  注入缝（离线自检 / 宿主用；生产不注入 ⇒ 走全局 `fetch`）
 * --------------------------------------------------------------------------- */

let fetchProvider = null

/**
 * 注入上游 HTTP 实现（`async (url, init) => Response`）；传非函数 ⇒ 清除注入。
 * **仅供离线自检 / 宿主**（回环测试把 `https` 改写成 `http` 再转发；生产走真实 `fetch`）。
 * @param {null|function(string, object):Promise<object>} fn
 */
function setTaskFetchProvider(fn) {
  fetchProvider = typeof fn === 'function' ? fn : null
}

/** 注入缝是否已注入（诊断读数用，**不含任何凭据**）。 */
function taskFetchInjected() {
  return fetchProvider !== null
}

/** 取上游 HTTP 实现（注入缝 → 全局 `fetch`；两者皆无 ⇒ 抛错 ⇒ 调用方转 `UPSTREAM_ERROR`）。 */
function resolveFetch() {
  if (fetchProvider) return fetchProvider
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis)
  throw new Error('AI_ENHANCE_TASK_FETCH_UNAVAILABLE')
}

/* --------------------------------------------------------------------------- *
  小工具（纯函数；零 I/O）
 * --------------------------------------------------------------------------- */

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function nowIso() {
  return new Date().toISOString()
}

/** `data:` URL（上游输入图形态；**回包零 `data:` 前缀** —— 只在服务端内存流转）。 */
function dataUrlOf(mime, bytes) {
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/**
 * **对外任务号（＝文档 `_id`）**：`aiet-` ＋ `sha256(uid 竖线 request_id)` 十六进制前 16 位。
 * 确性 ⇒ 同 uid 同 `request_id` 恒落同一行（幂等预查据此一次命中）。
 * @param {string} uid 服务端派生身份
 * @param {string} requestId 客户端请求号（已过 8〜64 位形态门）
 * @returns {string}
 */
function taskIdOf(uid, requestId) {
  return `${TASK_ID_PREFIX}${sha256Hex(Buffer.from(`${text(uid)}|${text(requestId)}`, 'utf8')).slice(0, 16)}`
}

/** 提交成功回包（**恰 5 键**；`charge` 是嵌套对象 —— 顶层键面即此 5 个）。 */
function submitSuccess(taskId, status, sourceImageId, balance) {
  return {
    ok: true,
    task_id: text(taskId),
    status: text(status),
    source_image_id: text(sourceImageId),
    charge: { amount: AI_ENHANCE_COST, balance: Number(balance) || 0 }
  }
}

/** 提交失败回包（**恰 4 键**；`refunded` 恒布尔）。 */
function submitFailure(reason, message, refunded) {
  return { ok: false, reason, message, refunded: refunded === true }
}

/** 状态失败回包（**恰 5 键**；`status` 恒在 —— 无行 / 被拒一律以终态 `FAILED` 收口，让客户端停止轮询）。 */
function statusFailure(reason, message, refunded, status) {
  return {
    ok: false,
    reason,
    message,
    refunded: refunded === true,
    status: text(status) === '' ? TASK_STATUS.FAILED : text(status)
  }
}

/** 清单失败回包（**恰 3 键**，零 `refunded`）。 */
function listFailure(reason, message) {
  return { ok: false, reason, message }
}

/** 诊断指纹（与 `index.js::errorFingerprint` 同形的最小版；**纯函数、绝不自抛、零密钥**）。 */
function diagnoseOf(error) {
  try {
    const source = error !== null && typeof error === 'object' ? error : {}
    const name = typeof source.name === 'string' && source.name !== '' ? source.name : 'unknown'
    const rawCode = source.code !== undefined && source.code !== null ? source.code : source.errCode
    const code = rawCode !== undefined && rawCode !== null && rawCode !== '' ? String(rawCode) : ''
    const rawMessage = typeof source.message === 'string' ? source.message : ''
    const message = rawMessage.replace(/[A-Za-z0-9+/=]{40,}/g, '<redacted>').slice(0, 60)
    return `${name} / code=${code} / ${message === '' ? 'unknown' : message}`
  } catch {
    return 'unknown'
  }
}

/* --------------------------------------------------------------------------- *
  传输层 `error.cause` 链诊断（**本单主目标**）
 * --------------------------------------------------------------------------- *
 * 生产实况（日志＋任务行双证，2026-11-24 08:15）：`ai-enhance-status` 单轮 10170 ms 卡在
 * `GET {base}/tasks/{id}` 的**传输层**，而失败文案只写了 `error.name`（＝`TypeError`）——
 * `error.cause` 链（`ConnectTimeoutError` / `UND_ERR_CONNECT_TIMEOUT` / `ENOTFOUND` /
 * `ENETUNREACH` / `ECONNRESET` …）整条被丢 ⇒ 看不出真因。本组纯函数把链**脱敏后**拼回文案。
 *
 * 硬口径（逐条）：
 *  ① **纯函数、绝不自抛**：内部任何异常 ⇒ 回**空串** ⇒ 调用方据此让文案**逐字等于改动前**；
 *  ② **最多往下展 3 层**（本层 ＋ 至多三层 `cause`；`cause.errors` 数组形态的 `AggregateError`
 *     在**本层内联**展开子码，不另占层）；
 *  ③ **零敏感**：逐层只取 `name` / `code` / `message` 三个字段 —— **零明文、零 URL**（URL 形态
 *     一律 `<redacted>`）、**零 key**（≥40 位长串一律 `<redacted>`，沿用 `diagnoseOf` /
 *     `upstreamDetailOf` 的 `REDACT` 口径）、**零载荷**；每项截 40 字；
 *  ④ 无链且本层无码 / 无子码 ⇒ 空串（`TypeError` 裸回包不产生 `cause=` 噪声）。
 */

/** 单查轻重试的**退避时长**（毫秒；经 `withinBudget` 封顶 ⇒ 假时钟可注入、离线可测）。 */
const QUERY_RETRY_BACKOFF_MS = 800

/** 传输层错误判据的 `name` 封闭三值（**只判错误形态**；非 2xx 是回包不是异常 ⇒ 永不进重试）。 */
const TRANSPORT_ERROR_NAMES = Object.freeze(['TypeError', 'AbortError', 'TimeoutError'])

/** cause 链**最多往下展 3 层**（本层 ＋ 至多三层 `cause`）。 */
const CAUSE_CHAIN_MAX_HOPS = 3
/** 单项护栏：≥40 位长串抹 `<redacted>`、单项截 40 字。 */
const CAUSE_ITEM_LIMIT = 40
const CAUSE_LONG_RUN = /[A-Za-z0-9+/=]{40,}/g
/** URL 形态一律抹除（`http(s):` / `data:` —— **零 URL**）。 */
const CAUSE_URL_PATTERN = /(?:https?|data):[^\s"'<>]+/gi
/** `AggregateError` 内联子码最多收 4 个（短串护栏；`ECONNREFUSED|ENETUNREACH` 形态在内）。 */
const CAUSE_CHILD_CODE_LIMIT = 4

/** 单项脱敏（URL 抹除 → ≥40 位长串抹除 → 截 40 字）。 */
function causeItemOf(value) {
  const raw = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
  return raw.replace(CAUSE_URL_PATTERN, '<redacted>').replace(CAUSE_LONG_RUN, '<redacted>').slice(0, CAUSE_ITEM_LIMIT)
}

/**
 * 单层渲染：`<name|message|unknown>` ＋（本层子码 `(A|B)` ／ 本层 `code` `(cause:CODE)`）。
 * 形态对齐派单方样例：`ConnectTimeoutError(cause:UND_ERR_CONNECT_TIMEOUT)`、
 * `AggregateError(ECONNREFUSED|ENETUNREACH)`。
 * @param {any} node 链上的一层（对象）
 * @returns {{text:string, extra:boolean}} `extra` ＝ 该层带来了码 / 子码（判定「有没有链」用）
 */
function causeLayerOf(node) {
  const name = causeItemOf(node.name)
  const rawCode = node.code !== undefined && node.code !== null && node.code !== '' ? node.code : node.errCode
  const code = causeItemOf(rawCode)
  const message = causeItemOf(node.message)
  const label = name !== '' ? name : message !== '' ? message : 'unknown'
  const codes = []
  const push = (value) => {
    const item = causeItemOf(value)
    if (item !== '' && codes.indexOf(item) === -1) codes.push(item)
  }
  if (Array.isArray(node.errors)) {
    for (const child of node.errors.slice(0, CAUSE_CHILD_CODE_LIMIT)) {
      if (child && typeof child === 'object') {
        const childCode = causeItemOf(child.code)
        if (childCode !== '') push(childCode)
        else push(child.name)
      } else {
        push(child)
      }
    }
  }
  if (codes.length > 0) return { text: `${label}(${codes.join('|')})`, extra: true }
  if (code !== '') return { text: `${label}(cause:${code})`, extra: true }
  return { text: label, extra: false }
}

/**
 * **传输层 `error.cause` 链**（**纯函数、绝不自抛、零敏感**）：沿 `error.cause` **最多往下展 3 层**
 * （含 `cause.errors` 数组形态的 `AggregateError`），逐层取 `name` / `code` / `message`，拼成
 * `TypeError>ConnectTimeoutError(cause:UND_ERR_CONNECT_TIMEOUT)` /
 * `TypeError>AggregateError(ECONNREFUSED|ENETUNREACH)` 形态的短串。
 * @param {any} error 上游 fetch 抛出的异常（或任何值）
 * @returns {string} 链串；**无链 / 内部异常 ⇒ 空串**（调用方据此让文案逐字等于改动前）
 */
function transportCauseOf(error) {
  try {
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return ''
    const segments = []
    const seen = []
    let extra = false
    let node = error
    for (let hop = 0; hop <= CAUSE_CHAIN_MAX_HOPS && node !== null && node !== undefined; hop += 1) {
      if (typeof node !== 'object' && typeof node !== 'function') break
      if (seen.indexOf(node) !== -1) break /* 环：到此为止（绝不无限展开）。 */
      seen.push(node)
      const layer = causeLayerOf(node)
      segments.push(layer.text)
      if (layer.extra) extra = true
      node = node.cause
    }
    /* 无链且本层无码 / 无子码 ⇒ 空串（裸 `TypeError` 不产生 `cause=` 噪声）。 */
    if (segments.length === 0 || (!extra && segments.length === 1)) return ''
    return segments.join('>')
  } catch {
    return ''
  }
}

/** 传输层错误判据（**只判错误形态**：`name` ∈ 封闭三值，或带 `cause`；**非 2xx 不在此列**）。 */
function isTransportError(error) {
  try {
    const name = error && error.name ? String(error.name) : ''
    if (TRANSPORT_ERROR_NAMES.indexOf(name) !== -1) return true
    return !!(error && typeof error === 'object' && error.cause !== undefined && error.cause !== null)
  } catch {
    return false
  }
}

/* --------------------------------------------------------------------------- *
  读点 / 写点（一律经 `lib/ops.js` 的既有导出；本文件零集合句柄字面）
 * --------------------------------------------------------------------------- */

function opsModule() {
  /* 延迟 require：与 `lib/aiEnhance.js` 同法（打破加载环；离线自检不需要 SDK）。 */
  return require('./ops.js')
}

/**
 * 读任务行（按 `_id`；无行 ⇒ `null`）。
 * **读面降级口径**：命中「集合不存在」（`lib/config.js::isCollectionNotExistError` 的既有判据）
 * ⇒ 视作**空集**（首写前控制台未建集合时读面恒空）；**其余错误原样上抛**（绝不把真存储故障
 * 伪装成「无行」）。
 */
async function readTaskRow(taskId) {
  const ops = opsModule()
  try {
    const rows = await ops.readRows(AI_ENHANCE_TASKS_COLLECTION, { _id: text(taskId) }, { limit: 1 })
    return rows.length > 0 && rows[0] && typeof rows[0] === 'object' ? rows[0] : null
  } catch (error) {
    if (isCollectionNotExistError(error)) return null
    throw error
  }
}

/** 读某印面下的任务行（倒序、带单次护栏；「集合不存在」同降级为空集）。 */
async function readTaskRowsByFace(faceId) {
  const ops = opsModule()
  try {
    const rows = await ops.readRows(
      AI_ENHANCE_TASKS_COLLECTION,
      { face_id: text(faceId) },
      { limit: LIST_SCAN_LIMIT, orderByDesc: 'created_at' }
    )
    return Array.isArray(rows) ? rows : []
  } catch (error) {
    if (isCollectionNotExistError(error)) return []
    throw error
  }
}

/** 任务行落盘（`kind:'set'` ＝ 确定性 `_id` 幂等 upsert；载荷不带 `_id`，`persist` 已剥）。 */
async function persistTaskRow(taskId, doc) {
  const ops = opsModule()
  await ops.persist({
    writes: [{ kind: 'set', collection: AI_ENHANCE_TASKS_COLLECTION, id: text(taskId), doc }]
  })
}

/** 任务行局部更新（按 `_id`；命中 0 行 ⇒ `persist` 抛错 ⇒ 调用方如实上报，**不吞成成功**）。 */
async function updateTaskRow(taskId, doc) {
  const ops = opsModule()
  await ops.persist({
    writes: [
      {
        kind: 'update',
        collection: AI_ENHANCE_TASKS_COLLECTION,
        match: { _id: text(taskId) },
        doc,
        expectAtLeast: 1
      }
    ]
  })
}

/** 读影像行（按 `id` 字段；无行 ⇒ `null`）—— 提交跳 ④ 步拒绝面与终态回放 `preview` 共用此读点。 */
async function readImageRow(imageId) {
  const ops = opsModule()
  const rows = await ops.readRows(ops.COLLECTIONS.images, { id: text(imageId) }, { limit: 1 })
  return rows.length > 0 ? rows[0] : null
}

/* --------------------------------------------------------------------------- *
  资费（预扣 / 退款；单点 `lib/ledger.js` ＝ `lib/aiEnhance.js::chargeTen` / `refundTen` 同参同点）
 * --------------------------------------------------------------------------- */

/**
 * 预扣 10 金（`kind=CHARGE`、`ref_type=AI_IMAGE`、`idem_key` ＝
 * `ai-enhance-<image_id>-<request_id>` 三段封闭 —— 与同步面逐字同形态）。
 * @returns {Promise<{ok:true, balance:number, idempotent:boolean}|{ok:false, reason:string, message:string}>}
 */
async function chargeTen(uid, idemKey, refId) {
  const ops = opsModule()
  const charged = await ops.ledger.chargePoints({
    uid: text(uid),
    amount: AI_ENHANCE_COST,
    kind: 'CHARGE',
    ref_type: aiEnhance.REF_TYPE_AI_IMAGE,
    ref_id: text(refId),
    idem_key: text(idemKey)
  })
  if (!charged || charged.ok !== true) {
    return {
      ok: false,
      reason: (charged && charged.reason) || REASONS.STORAGE_UNAVAILABLE,
      message: (charged && charged.message) || '積分扣減失敗；本次零寫入。'
    }
  }
  return { ok: true, balance: charged.balance_after, idempotent: charged.idempotent === true }
}

/**
 * 全额退款（已预扣才调；原 `CHARGE` 行不删）。
 * @returns {Promise<boolean>} 退款是否成功（失败 ⇒ `refunded: false` 如实上报）
 */
async function refundTen(uid, idemKey, refId) {
  try {
    const ops = opsModule()
    const refunded = await ops.ledger.refundPoints({
      uid: text(uid),
      amount: AI_ENHANCE_COST,
      kind: 'REFUND',
      ref_type: aiEnhance.REF_TYPE_AI_IMAGE,
      ref_id: text(refId),
      idem_key: `${text(idemKey)}${REFUND_IDEM_SUFFIX}`
    })
    return !!(refunded && refunded.ok === true)
  } catch {
    return false
  }
}

/**
 * **读任务行的扣费状态**（读点单点；**缺键 / 未知值 ⇒ 一律按 `CHARGED` 处理** —— 历史行没有
 * `charge_state`、且它们**确实已扣过费** ⇒ 退款护栏照旧生效；本函数**只读不写**、不回填旧行）。
 * @param {object|null} row 已读到的任务行
 * @returns {'PENDING'|'CHARGED'}
 */
function chargeStateOf(row) {
  const value = row && typeof row.charge_state === 'string' ? row.charge_state.trim() : ''
  return value === CHARGE_STATE.PENDING ? CHARGE_STATE.PENDING : CHARGE_STATE.CHARGED
}

/* --------------------------------------------------------------------------- *
  上游调用（配置读取 → POST 取任务号 → 单查任务 → 取图）
 * 口径与 `lib/aiEnhance.js` ⑥ / ⑦ 逐条同（同一 URL / 头 / 体五键 / 状态取值 / 错误摘要）。
 * --------------------------------------------------------------------------- */

/** 上游失败摘要（**零敏感**：状态码 ＋（经抹除截长的）上游原话）。 */
function upstreamFailureMessage(status, detail) {
  const statusText = Number.isInteger(status) && status > 0 ? `HTTP ${status}` : '網絡 / 超時'
  return `AI 修復上游調用失敗（${statusText}${detail ? `：${detail}` : ''}）⇒ 本次未建候選影像行、未改印面指向。`
}

/**
 * **`submitUpstreamTask` 失败的相位指纹**（本单「失败相位指纹」新增；纯函数、绝不自抛、**零敏感**）。
 *
 * 形态（沿用本仓既有 `（診斷：…）` 括注形态，追加在失败 `error_message` **末尾**）：
 * `（診斷：phase=POST|DOWNLOAD|QUERY，HTTP=<status|0>，耗時=<ms>，錯誤=<name>[, cause=<cause 链>]）`
 * —— 下一次重试据此一眼分清卡在「上游 POST 入队」「取图下载」「单查轮询」还是**网络层**
 * （`HTTP=0`），`cause=` 只在 `transportCauseOf(error)` 给出非空链时才出现，不必再猜。
 *
 * 硬口径（逐条）：
 *  ① **只在失败分支追加**：成功回包（`submitSuccess`）与其它任何键面**零变化**；
 *  ② **`reason` 字面值零新增**：本函数只产括注，判定面仍由 `upstreamFailureMessage` 那条
 *     `UPSTREAM_ERROR` 说了算，**不改写既有文案一字**（只在末尾追加）；
 *  ③ 脱敏沿用本文件既有规则：**≥40 位长串一律 `<redacted>`**（同 `diagnoseOf` /
 *     `upstreamDetailOf` 的 `REDACT` 口径），错误名截 40 字；指纹里**只带**相位 / 状态码 /
 *     耗时 / 错误名四个数 —— **不带 URL、不带 key、不带请求体、不带任何载荷**；`cause=` 段只由
 *     `transportCauseOf` 给出（同样零 URL / 零 key / 零载荷，非空才在场）。
 * @param {string} phase 相位字面（**封闭两源**：`submitUpstreamTask` 产 `POST` / `DOWNLOAD`；
 *   段级超时出口产 `SUBMIT_STAGE` 表内九个阶段字面值 —— 两处各只取自自己的封闭表；
 *   `queryUpstreamTask` 单查失败出口产 `QUERY` —— **唯一第三源、仅此一处**）
 * @param {number} httpStatus **本相位**观察到的 HTTP 状态码（网络层 / 未取到 ⇒ 0）
 * @param {number} startedAt 本跳起始时刻（`Date.now()` 尺度）
 * @param {string} [errorName] 异常名（非异常失败如「非 2xx」「缺任务号」⇒ 空 ⇒ 记 `-`）
 * @param {string} [causeChain] `transportCauseOf(error)` 的 cause 链（**非空才追加 `，cause=`**；
 *   空串 / 缺省 ⇒ 括注与本函数改动前**逐字相等**；入参再脱敏一道 —— URL 与 ≥40 位长串抹 `<redacted>`）
 * @returns {string} 括注（内部任何异常 ⇒ 空串 ⇒ 逐字等于追加前，绝不影响判定）
 */
function submitPhaseFingerprint(phase, httpStatus, startedAt, errorName, causeChain) {
  try {
    const status = Number.isInteger(httpStatus) && httpStatus > 0 ? String(httpStatus) : '0'
    const elapsed = Number.isFinite(startedAt) ? Math.max(0, Math.round(Date.now() - startedAt)) : 0
    const tag = typeof phase === 'string' && phase.trim() !== '' ? phase.trim() : 'POST'
    const raw = typeof errorName === 'string' && errorName.trim() !== '' ? errorName.trim() : '-'
    const name = raw.replace(/[A-Za-z0-9+/=]{40,}/g, '<redacted>').slice(0, 40) || '-'
    const cause =
      typeof causeChain === 'string' && causeChain.trim() !== ''
        ? causeChain.replace(/[A-Za-z0-9+/=]{40,}/g, '<redacted>').slice(0, 200)
        : ''
    return `（診斷：phase=${tag}，HTTP=${status}，耗時=${elapsed}，錯誤=${name}${cause === '' ? '' : `，cause=${cause}`}）`
  } catch {
    return ''
  }
}

/** 上游非 2xx 错误体的可读摘要（同 `lib/aiEnhance.js::upstreamDetailOf` 口径的最小版）。 */
function upstreamDetailOf(rawText) {
  const LIMIT = 120
  const REDACT = /[A-Za-z0-9+/=]{40,}/g
  const cut = (value) => {
    const safe = String(value === undefined || value === null ? '' : value).replace(REDACT, '<redacted>')
    return safe.length > LIMIT ? safe.slice(0, LIMIT) : safe
  }
  try {
    const raw = String(rawText === undefined || rawText === null ? '' : rawText).trim()
    if (!raw) return 'body=empty'
    let parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const errorObj = parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error) ? parsed.error : null
      const candidates = [errorObj ? errorObj.message : undefined, parsed.message, parsed.msg, parsed.detail, errorObj ? undefined : parsed.error]
      for (const candidate of candidates) {
        if (typeof candidate !== 'string' && typeof candidate !== 'number' && typeof candidate !== 'boolean') continue
        const out = cut(candidate)
        if (out) return out
      }
    }
    return cut(raw).slice(0, 80)
  } catch {
    return 'unknown'
  }
}

/** 上游 2xx 回包的形状轮廓（只取键名、**零值泄露**；同 `lib/aiEnhance.js::upstreamShapeOf` 口径）。 */
function upstreamShapeOf(parsed) {
  const LIMIT = 240
  const keysOf = (value) => {
    if (!value || typeof value !== 'object') return null
    return Object.keys(value)
      .filter((key) => typeof key === 'string')
      .slice(0, 8)
      .map((key) => (key.length > 24 ? key.slice(0, 24) : key))
      .join(',')
  }
  const layerOf = (name, value) => {
    if (Array.isArray(value)) {
      if (value.length === 0) return `; ${name}[]`
      return `; ${name}[0] 鍵=（${keysOf(value[0]) || ''}）`
    }
    if (value && typeof value === 'object') return `; ${name} 鍵=（${keysOf(value) || ''}）`
    return ''
  }
  try {
    if (!parsed || typeof parsed !== 'object') return 'unknown'
    let out = keysOf(parsed)
    if (out === null) return 'unknown'
    for (const name of ['data', 'output', 'result', 'images']) {
      if (Object.prototype.hasOwnProperty.call(parsed, name)) out += layerOf(name, parsed[name])
    }
    return out.length > LIMIT ? out.slice(0, LIMIT) : out
  } catch {
    return 'unknown'
  }
}

/** 任务查询回包的**状态取值**（顶层 `status` ／ `data.status`（对象或数组首项）两形态；取不到 ⇒ 空串）。 */
function taskStatusOf(parsed) {
  const pick = (value) => {
    if (typeof value !== 'string' && typeof value !== 'number') return ''
    return text(value).toLowerCase()
  }
  try {
    if (!parsed || typeof parsed !== 'object') return ''
    const direct = pick(parsed.status)
    if (direct) return direct
    const data = parsed.data
    if (data && typeof data === 'object' && !Array.isArray(data)) return pick(data.status)
    if (Array.isArray(data) && data.length > 0 && data[0] && typeof data[0] === 'object') return pick(data[0].status)
    return ''
  } catch {
    return ''
  }
}

/** `completed` 任务的**产物 URL 列表**（顶层 / `data` 两形态；只收非空字符串项）。 */
function taskResultUrlsOf(parsed) {
  const pick = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim() !== '') : [])
  try {
    if (!parsed || typeof parsed !== 'object') return []
    const direct = pick(parsed.result_urls)
    if (direct.length > 0) return direct
    const data = parsed.data
    if (data && typeof data === 'object' && !Array.isArray(data)) return pick(data.result_urls)
    if (Array.isArray(data) && data.length > 0 && data[0] && typeof data[0] === 'object') return pick(data[0].result_urls)
    return []
  } catch {
    return []
  }
}

/** `failed` / `violation` 任务的**错误原话 `error_msg`**（顶层 / `data` 两形态；取不到 ⇒ 空串）。 */
function taskErrorOf(parsed) {
  const pick = (value) => (typeof value === 'string' || typeof value === 'number' ? text(value) : '')
  try {
    if (!parsed || typeof parsed !== 'object') return ''
    const direct = pick(parsed.error_msg)
    if (direct) return direct
    const data = parsed.data
    if (data && typeof data === 'object' && !Array.isArray(data)) return pick(data.error_msg)
    if (Array.isArray(data) && data.length > 0 && data[0] && typeof data[0] === 'object') return pick(data[0].error_msg)
    return ''
  } catch {
    return ''
  }
}

/**
 * 调上游**取异步任务号 / 直接取图**（提交跳；**上游 POST 预算 45 秒**）。
 * **协议按档位分叉（本单 · 唯一上游调用处分支点）**：URL 后缀、请求体键面与回包取图字段
 * 一律取 `lib/aiModelProfiles.js` 的协议适配点（`buildUpstreamRequest` / `readImageOutcome` /
 * `missingImagePhrase`），本函数**零第二套拼法** —— 失败 / 退款 / 落库 / 入册 / 幂等仍走
 * 调用方同一套路径：
 *   · `images_edits`（`banana`，**行为逐字不变**）：`POST {base}/images/edits`，体五键
 *     （`model` ＝ 加密行、`prompt` `lib/aiEnhancePrompt.js` 逐字、`size` `1:1`、
 *     `resolution` `1K`、`image` `data:` URL）；回包 `data[0].task_id` ＝ **异步入队回执**
 *     ⇒ 回 `{ok:true, task_id}`（**不轮询**）、`b64_json` / `url` ＝ **同步回图的老形态**
 *     ⇒ 回 `{ok:true, bytes}`（调用方在 submit 内直接完成入库并置 `READY`）、
 *     `data[0].url` ＝ 下载路（相位换 `DOWNLOAD`）；
 *   · `dashscope_multimodal`（`qwen-image-3.0-pro`，DashScope 原生协议）：`POST
 *     {base}/api/v1/services/aigc/multimodal-generation/generation`，体
 *     `{model, input:{messages:[{role:'user', content:[{image}, {text}]}]}, parameters:{size:'1024*1024',
 *     n:1, watermark:false, prompt_extend:false, enable_thinking:false}}`（**`size` 星号形态、
 *     两个开关显式 false**）；取图取 `output.choices[0].message.content[]` 里首个带非空 `image`
 *     的元素 ⇒ `url` 下载（回落 `output.results[0].url`）⇒ 调用方在 submit 内直接完成入库并置
 *     `READY`，**不认 `task_id`、不走 `/tasks/` 单查**；`output` 里取不到任何图字段 ⇒
 *     复用既有「回包缺圖片數據（形狀＝…）」诊断短语；
 *   · 两条都没有 / 非 2xx / 超时 / 网络错 ⇒ `{ok:false, reason: UPSTREAM_ERROR, message}`。
 * 明文 key 永不进回包、不打印。
 * **失败回包的 `message`（＝ 行上的 `error_message`）末尾追加相位指纹**
 * `（診斷：phase=POST|DOWNLOAD，HTTP=<status|0>，耗時=<ms>，錯誤=<name>[，cause=<cause 链>]）`（见
 * `submitPhaseFingerprint`；**只在失败分支追加**，成功回包键面 / 文案零变化，`reason` 零新增；
 * `cause` 段只在 `transportCauseOf(error)` 给出非空链时在场 —— 传输层真因 `ConnectTimeoutError` /
 * `UND_ERR_CONNECT_TIMEOUT` / `ECONNRESET` … 据此一眼可见）。
 * @param {{id:string, protocol:string, base_url:string, model:string, key:string,
 *          timeout_ms:number}} profile `aiModelProfiles.resolveProfile` 解出的档位（明文 key 只在服务端内存流转）
 * @param {string} imageDataUrl 输入图 `data:` URL
 * @param {function(string):void} [onStage] **阶段游标回传缝**（可选；缺省不报 ⇒ 零行为差）：
 *   恰在相位切换点各报一次 `POST` / `DOWNLOAD`（供外层段级超时指纹取 `phase=`；纯字符串回调、零 I/O）
 * @returns {Promise<{ok:true, task_id:string, status:number}|{ok:true, bytes:Buffer, status:number}|{ok:false, reason:string, message:string}>}
 */
async function submitUpstreamTask(profile, imageDataUrl, onStage) {
  const startedAt = Date.now()
  /* **协议适配（唯一分叉点）**：URL ＋ 请求体按 `profile.protocol` 取；`banana` 的体与 URL
     与本单改动前逐字相等（`buildUpstreamRequest` 内 `size` / `resolution` 仍取 `aiEnhance` 导出常量）。 */
  const request = aiModelProfiles.buildUpstreamRequest(profile, { prompt: AI_ENHANCE_PROMPT, imageDataUrl })
  const url = request.url
  const body = request.body
  const configured = Number(profile.timeout_ms) > 0 ? Number(profile.timeout_ms) : 60000
  const timeoutMs = Math.max(1000, Math.min(configured, SUBMIT_POST_BUDGET_MS))
  let status = 0
  /* **相位（本单「失败相位指纹」）**：`POST` ＝ 上游入队调用；`DOWNLOAD` ＝ 取图下载。
     指纹里 `HTTP=` 恒为**本相位**观察到的状态码 —— POST 相位取 `status`、下载相位取
     `downloadStatus`（网络层 / 未取到 ⇒ 0），两相位各记各的、不互相冒充。 */
  let phase = 'POST'
  let downloadStatus = 0
  /* **阶段游标回传缝（可选；缺省不报 ⇒ 零行为差）**：恰在两个相位切换点各报一次，把本函数的
     相位（`POST` → `DOWNLOAD`）同步给调用方的段级阶段游标（段超时指纹用）；纯函数调用、零 I/O。 */
  const reportStage = typeof onStage === 'function' ? onStage : null
  if (reportStage) reportStage(phase)
  /** 失败回包（**唯一失败出口形状**）：既有 `upstreamFailureMessage` 文案**逐字保留**，
   *  只在末尾追加相位指纹；`reason` 仍是既有 `UPSTREAM_ERROR`（零新增字面值）。
   *  `causeChain` 非空 ⇒ 指纹多一段 `，cause=<链>`（`transportCauseOf` 空串 ⇒ 与改动前逐字相等）。 */
  const fail = (message, errorName, causeChain) => ({
    ok: false,
    reason: REASONS.UPSTREAM_ERROR,
    message: `${message}${submitPhaseFingerprint(phase, phase === 'DOWNLOAD' ? downloadStatus : status, startedAt, errorName, causeChain)}`
  })
  try {
    const fetchImpl = resolveFetch()
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: authHeadersOf(profile, 'application/json'),
      body,
      signal: AbortSignal.timeout(timeoutMs)
    })
    status = Number(response && response.status) || 0
    /* 上游 POST 预算 45 秒（**响应到手也超时即拒** —— 后续还要下载 / 落行，不能把预算吃光）。 */
    if (Date.now() - startedAt > SUBMIT_POST_BUDGET_MS) {
      return fail(upstreamFailureMessage(status, `提交超過時限（${Math.round(SUBMIT_POST_BUDGET_MS / 1000)} 秒）`))
    }
    if (!response || response.ok !== true) {
      let raw = ''
      try {
        raw = response && typeof response.text === 'function' ? await response.text() : ''
      } catch {
        raw = ''
      }
      return fail(upstreamFailureMessage(status, upstreamDetailOf(raw)))
    }
    const payload = await response.json()
    /* **取图相位（协议适配点 · 唯一分叉点之二）**：字段判定一律取
       `aiModelProfiles.readImageOutcome` —— `banana`（`images_edits`）＝ `task_id` → `b64_json`
       → `url`（**行为逐字不变**）；`qwen`（`dashscope_multimodal`）＝ 只看 `output`
       （`choices[*].message.content[]` 的 `image` → 回落 `results[0].url`，不认 `task_id` /
       `data[0]` / `b64_json`）。本函数只按 `kind` 分流，**零第二套字段判定**。 */
    const outcome = aiModelProfiles.readImageOutcome(payload, profile)
    if (outcome.kind === 'task') return { ok: true, task_id: outcome.task_id, status }
    if (outcome.kind === 'bytes') return { ok: true, bytes: outcome.bytes, status }
    if (outcome.kind === 'empty') return fail(upstreamFailureMessage(status, '回圖字節為空'))
    if (outcome.kind === 'url') {
      const remain = Math.max(1000, Math.min(STATUS_DOWNLOAD_BUDGET_MS, SUBMIT_POST_BUDGET_MS - (Date.now() - startedAt)))
      let download = null
      /* 取图下载的**传输层异常**（本单）：记下错误本体 ⇒ `cause` 链进 `錯誤=` 旁的 `cause=` 段。 */
      let downloadError = null
      /* 换相位：此后（含外层 catch）指纹只报**取图下载**相位的读数。 */
      phase = 'DOWNLOAD'
      downloadStatus = 0
      if (reportStage) reportStage(phase)
      try {
        download = await fetchImpl(outcome.url, { signal: AbortSignal.timeout(remain) })
        downloadStatus = Number(download && download.status) || 0
      } catch (error) {
        download = null
        downloadStatus = 0
        downloadError = error
      }
      if (!download || download.ok !== true) {
        return fail(
          upstreamFailureMessage(status, '取圖下載失敗'),
          downloadError && downloadError.name ? String(downloadError.name) : undefined,
          transportCauseOf(downloadError)
        )
      }
      let bytes = null
      try {
        bytes = Buffer.from(await download.arrayBuffer())
      } catch (error) {
        bytes = null
        downloadError = error
      }
      if (!bytes || bytes.length === 0) {
        return fail(
          upstreamFailureMessage(status, '取圖下載失敗'),
          downloadError && downloadError.name ? String(downloadError.name) : undefined,
          transportCauseOf(downloadError)
        )
      }
      return { ok: true, bytes, status }
    }
    /* 两条取图路都不成立 ⇒ 诊断短语按档位取（`banana` 逐字既有「回包缺任務號」、
       `qwen` 复用 `lib/aiEnhance.js` 的既有「回包缺圖片數據」），形状轮廓仍取既有单点。 */
    return fail(upstreamFailureMessage(status, `${aiModelProfiles.missingImagePhrase(profile)}（形狀＝${upstreamShapeOf(payload)}）`))
  } catch (error) {
    const name = error && error.name ? String(error.name) : 'error'
    /* **网络类失败带同一 cause 串**（本单）：`transportCauseOf` 空串 ⇒ 括注与改动前逐字相等。 */
    return fail(upstreamFailureMessage(0, name === 'AbortError' || name === 'TimeoutError' ? '超時' : name), name, transportCauseOf(error))
  }
}

/**
 * **单查**上游任务（`GET <base_url>/tasks/<task_id>`；**单次预算 20 秒 ＋ 整轮剩余预算封顶**）。
 *
 * **传输层轻重试（本单「轮询轻重试」）**：`fetch` 抛**传输层错**（`name` ∈ `TypeError` /
 * `AbortError` / `TimeoutError`，或带 `cause`）⇒ **在本轮剩余预算内恰重试一次**（`800ms` 退避，
 * 经本文件既有的 `withinBudget` 封顶 ⇒ 假时钟可注入、离线可测）；**非 2xx 是业务回包、不是传输错
 * ⇒ 一律不重试**；两跳都失败才回 `UPSTREAM_ERROR`。**`reason` 零新增、不延长整轮 45 秒预算**
 * （每跳超时与退避都以 `deadlineAt` ＝ 起点 ＋ 传入预算为绝对截止）。
 *
 * 失败 `message` 末尾追加 `（診斷：phase=QUERY，HTTP=<status|0>，耗時=<ms>，錯誤=<name>，cause=<链>）`
 * （见 `submitPhaseFingerprint`）；**`transportCauseOf` 回空串 ⇒ 文案与本单改动前逐字相等**。
 * @param {number} [budgetMs] 整轮剩余预算（毫秒；status 轮必传 ⇒ 与 20 秒取小者为超时上限）
 * @returns {Promise<{ok:true, state:string, resultUrls:string[], errorText:string, httpStatus:number}
 *          |{ok:false, reason:string, message:string}>}
 *   `state` ∈ `completed` / `failed` / `violation` / 其它（`pending` / `processing` / 读不懂）。
 */
async function queryUpstreamTask(upstream, upstreamTaskId, budgetMs) {
  const url = `${text(upstream.base_url).replace(/\/+$/, '')}/tasks/${encodeURIComponent(text(upstreamTaskId))}`
  const configured = Number(upstream.timeout_ms) > 0 ? Number(upstream.timeout_ms) : 60000
  const roundBudget = Number(budgetMs) > 0 ? Number(budgetMs) : STATUS_QUERY_BUDGET_MS
  /* **单查起始 ＋ 本轮剩余预算的绝对截止**：每跳超时、800ms 退避、重试一概不许越过
     （**不延长整轮 45 秒预算**；单查每跳仍封顶 `STATUS_QUERY_BUDGET_MS` 20 秒）。 */
  const startedAt = Date.now()
  const deadlineAt = startedAt + roundBudget
  let status = 0
  /** 一跳（一次 `GET`）。**非 2xx 原样回包**（业务错 ⇒ 调用方不重试）；异常一律上抛给重试环。 */
  const attemptOnce = async () => {
    status = 0 /* 每跳重置：上一跳观察到的状态码不冒充本跳。 */
    const timeoutMs = Math.max(1000, Math.min(configured, STATUS_QUERY_BUDGET_MS, deadlineAt - Date.now()))
    const fetchImpl = resolveFetch()
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: authHeadersOf(upstream),
      signal: AbortSignal.timeout(timeoutMs)
    })
    status = Number(response && response.status) || 0
    if (!response || response.ok !== true) {
      let raw = ''
      try {
        raw = response && typeof response.text === 'function' ? await response.text() : ''
      } catch {
        raw = ''
      }
      return { ok: false, reason: REASONS.UPSTREAM_ERROR, message: upstreamFailureMessage(status, upstreamDetailOf(raw)) }
    }
    const payload = await response.json()
    return {
      ok: true,
      state: taskStatusOf(payload),
      resultUrls: taskResultUrlsOf(payload),
      errorText: taskErrorOf(payload),
      httpStatus: status
    }
  }
  /* **重试环（恰一发）**：只有「第 1 跳 ＋ 传输层错 ＋ 退避整段落在剩余预算内」才重试；
     第 2 跳仍抛 / 非传输层错 / 预算不够退避 ⇒ 立即收口（**不新增 reason**）。 */
  let failure = null
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await attemptOnce()
    } catch (error) {
      failure = error
      if (attempt !== 1 || !isTransportError(error)) break
      if (Date.now() + QUERY_RETRY_BACKOFF_MS > deadlineAt) break
      const backoff = await withinBudget(new Promise((resolve) => setTimeout(resolve, QUERY_RETRY_BACKOFF_MS)), deadlineAt)
      if (backoff === BUDGET_EXPIRED) break /* 退避越过整轮截止 ⇒ 不重试（不延长预算）。 */
    }
  }
  const name = failure && failure.name ? String(failure.name) : 'error'
  const base = upstreamFailureMessage(status, name === 'AbortError' || name === 'TimeoutError' ? '超時' : name)
  /* **cause 链进失败文案（本单主目标）**：链为空 ⇒ 括注不追加、文案与改动前逐字相等。 */
  const causeChain = transportCauseOf(failure)
  return {
    ok: false,
    reason: REASONS.UPSTREAM_ERROR,
    message: causeChain === '' ? base : `${base}${submitPhaseFingerprint('QUERY', status, startedAt, name, causeChain)}`
  }
}

/**
 * 下载产物字节（**预算 25 秒**）。
 * **本单**：回 `{bytes, error}` —— `error` ＝ 传输层异常本体（供调用方把 `cause` 链写进
 * 「取圖下載失敗」文案；无异常 / 非 2xx / 空字节 ⇒ `error` 为 `null` ⇒ 调用方文案与改动前逐字相等）。
 * @returns {Promise<{bytes:Buffer|null, error:any}>}
 */
async function downloadResultBytes(fetchImpl, resultUrl, budgetMs) {
  const timeoutMs = Math.max(1000, Math.min(STATUS_DOWNLOAD_BUDGET_MS, budgetMs))
  let response = null
  try {
    response = await fetchImpl(resultUrl, { signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    return { bytes: null, error }
  }
  if (!response || response.ok !== true) return { bytes: null, error: null }
  try {
    const bytes = Buffer.from(await response.arrayBuffer())
    return { bytes: bytes && bytes.length > 0 ? bytes : null, error: null }
  } catch (error) {
    return { bytes: null, error }
  }
}

/** 预算耗尽哨兵（`withinBudget` 到点返回；不与任何正常返回值冲突）。 */
const BUDGET_EXPIRED = Symbol('BUDGET_EXPIRED')

/**
 * **段内预算执行**：到点（`deadlineAt`，`Date.now()` 尺度）即**停止等待**并返回 `BUDGET_EXPIRED`。
 * 存储侧调用（`ops.*`）没有中止缝 ⇒ 只能停等待；配合**开工前查预算**（到点不再发新请求）保证
 * 整轮截止之后本函数不再新发网络请求；先挂处理者 ⇒ 迟到的拒绝不会变成未处理拒绝。
 * @param {Promise<any>} promise 段内调用
 * @param {number} deadlineAt 绝对截止时刻；非有限值 ⇒ 不设截止（原样等待）
 * @returns {Promise<any>|Promise<typeof BUDGET_EXPIRED>}
 */
function withinBudget(promise, deadlineAt) {
  if (!Number.isFinite(deadlineAt)) return promise
  const settle = promise.then((value) => ({ value }), (error) => ({ error }))
  const remainingMs = Math.max(0, deadlineAt - Date.now())
  let timer = null
  const expiry = new Promise((resolve) => {
    timer = setTimeout(() => resolve(BUDGET_EXPIRED), remainingMs)
  })
  return Promise.race([settle, expiry]).then((outcome) => {
    clearTimeout(timer)
    if (outcome === BUDGET_EXPIRED) return BUDGET_EXPIRED
    if (outcome && outcome.error) throw outcome.error
    return outcome && outcome.value
  })
}

/* --------------------------------------------------------------------------- *
  产物入册（内容寻址上传 ＋ 影像行入册；`seq` 走既有单点，绝不自算号）
 * --------------------------------------------------------------------------- */

/**
 * 把上游产物字节入册成**新影像行**（与 `lib/aiEnhance.js` ⑧ / ⑨ 同一套：
 * 魔数判容器 → 内容寻址键 → 上传 → `seq` 单点取号 → `doc(id).set` 确定性幂等 upsert；
 * **不挂印面** —— 不写任何 `face_image_id`）。
 * @param {object} params 入册参数；`params.budgetDeadlineAt` ＝ **段内绝对截止时刻**
 *   （status 轮传整轮截止 `roundStartedAt + STATUS_ROUND_BUDGET_MS`；缺省 ⇒ 不设截止 ——
 *   submit 老形态同此）。到点 ⇒ **不再新发存储请求**、**停止等待**并回结构化失败。
 * @returns {Promise<{ok:true, image_id:string, mime:string, sha256:string, bytes:number, elapsed_ms:number}
 *          |{ok:false, reason:string, message:string}>}
 */
async function registerProductImage(params) {
  const ops = opsModule()
  const startedAt = Date.now()
  /* 段内截止（可选）：**开工前查预算**（到点不发新请求）＋ **赛跑到点停等待**（存储侧无中止缝）。 */
  const deadlineAt = Number(params.budgetDeadlineAt) > 0 ? Number(params.budgetDeadlineAt) : Infinity
  const budgetExhausted = () => Date.now() >= deadlineAt
  /* 整轮预算尽 ⇒ 结构化失败（退不退款由调用方按整轮预算裁决）。
     **不断言「未寫入」**（`AC-699`：赛跑期间存储侧可能仍在处理）⇒ 文案只说
     「可能仍在處理 / 稍後重新整理確認」；「未改印面指向」本函数任何路径都为真。 */
  const budgetFail = () => ({
    ok: false,
    reason: REASONS.UPSTREAM_ERROR,
    message: '入冊段在剩餘預算內未完成（整輪預算已盡；雲端可能仍在處理）⇒ 請稍後重新整理確認；本次未改印面指向。'
  })
  const bytes = params.bytes
  const mime = aiEnhance.sniffImageMime(bytes)
  const ext = aiEnhance.PRODUCT_MIME_EXT[mime]
  if (!ext) {
    return {
      ok: false,
      reason: REASONS.UPSTREAM_ERROR,
      message: '上游回圖字節不是本面入册的產物族（png / webp / jpeg）⇒ 本次未建候選影像行、未改印面指向。'
    }
  }
  const sha256 = sha256Hex(bytes)
  const storageKey = `xiai/images/${sha256.slice(0, 2)}/${sha256}.${ext}`
  /* ① 内容寻址上传（开工前查预算 ＋ 赛跑封顶）。 */
  if (budgetExhausted()) return budgetFail()
  try {
    const uploaded = await withinBudget(ops.uploadDisplayArtifactBytes(storageKey, bytes), deadlineAt)
    if (uploaded === BUDGET_EXPIRED) return budgetFail()
  } catch (error) {
    return { ok: false, reason: REASONS.STORAGE_UNAVAILABLE, message: `修復產物上傳失敗（雲端存儲不可用）⇒ 本次未建候選影像行、未改印面指向。（診斷：${diagnoseOf(error)}）` }
  }
  const imageId = aiEnhance.imageIdOfIdemKey(aiEnhance.idemKeyOf(text(params.sourceImageId), text(params.requestId)))
  const now = nowIso()
  /* ② `seq` 单点取号（同上：开工前查预算 ＋ 赛跑封顶；拒绝形态与原实现一致 —— 原样上抛）。 */
  if (budgetExhausted()) return budgetFail()
  const faceImageSeqs = await withinBudget(ops.imageSeqsOf(text(params.sealId), 'FACE'), deadlineAt)
  if (faceImageSeqs === BUDGET_EXPIRED) return budgetFail()
  /* ②′ 印谱归属继承（本单 · AC-891 起）：入册前**一次按 id 读源行** —— 单实现点
     `aiEnhance.readInheritedBookId`（与 `lib/aiEnhance.js::enhanceFace` ⑨′ **共用同一函数**，
     零第二套读取逻辑、每产物行恰一次读 ⇒ 零 N+1）。段内预算沿同文件既有法：**开工前查预算**
     （到点连读请求都不新发）＋ **赛跑到点停等待**（`withinBudget` ＋ `BUDGET_EXPIRED` 哨兵）。
     读抛错 / 超时报预算 / 空集 / 形态不符 ⇒ `null` ＋ `log.warn` ⇒ **不写 `book_id` 键**、
     **绝不阻断入册**（入册是钱路、归属只是展示面）。 */
  const inheritedBookId = await aiEnhance.readInheritedBookId(text(params.sourceImageId), {
    run: (read) => (budgetExhausted() ? BUDGET_EXPIRED : withinBudget(read(), deadlineAt)),
    expired: BUDGET_EXPIRED
  })
  const doc = {
    id: imageId,
    stamp_id: text(params.sealId),
    sealId: text(params.sealId),
    kind: 'FACE',
    /* `seq` 单点：同 `(stamp_id, kind)` 既有行最大值 + 1（本文件**不自算号**）。 */
    seq: ops.nextImageSeqOf(text(params.sealId), 'FACE', faceImageSeqs),
    storage: 'server',
    storage_key: storageKey,
    sha256,
    bytes: bytes.length,
    bytesLength: bytes.length,
    mime,
    width: null,
    height: null,
    source: 'ai_enhance',
    displayOnly: true,
    /* 服务端记载（供回放与诊断；不下发、不参与读面判定）。 */
    source_image_id: text(params.sourceImageId),
    charge_balance_after: Number(params.chargeBalanceAfter) || 0,
    upstream_status: Number(params.upstreamStatus) || 0,
    elapsed_ms: Number.isInteger(params.elapsedMs) ? params.elapsedMs : 0,
    created_at: now
  }
  /* 印谱归属（本单）：源行有合法 `book_id` 才落键 —— `null` ⇒ **不写该键**（既有产物行键面
     逐字不变、绝不写 `book_id: null` / 空串；读面 `text(row.book_id) || null` 自然归一）。
     幂等语义：确定性 `doc(id).set` ⇒ 重放用**当时**读到的源行归属覆盖既有值（既有幂等语义的
     自然延伸 —— 不加锁、不加新状态）。 */
  if (inheritedBookId !== null) doc.book_id = inheritedBookId
  /* ③ 影像行入册（同上：开工前查预算 ＋ 赛跑封顶）。 */
  if (budgetExhausted()) return budgetFail()
  try {
    const persisted = await withinBudget(ops.persist({ writes: [{ kind: 'set', collection: ops.COLLECTIONS.images, id: imageId, doc }] }), deadlineAt)
    if (persisted === BUDGET_EXPIRED) return budgetFail()
  } catch (error) {
    return { ok: false, reason: REASONS.STORAGE_UNAVAILABLE, message: `修復產物影像行入册失敗（權威存儲不可用）⇒ 本次未改印面指向，可重試本操作（同請求號不重複扣費）。（診斷：${diagnoseOf(error)}）` }
  }
  return { ok: true, image_id: imageId, mime, sha256, bytes: bytes.length, elapsed_ms: Date.now() - startedAt }
}

/* --------------------------------------------------------------------------- *
  终态机（退款只退一次：行上 `refunded` 布尔为护栏 ＋ 账本幂等键双保险）
 * --------------------------------------------------------------------------- */

/** 失败文案里的「已退款」断言（**唯一登记处**：`failTask` 各调用方的退款句都以此为面）。 */
const REFUND_CLAIM = `已全額退回 ${AI_ENHANCE_COST} 金`
/** 从未真扣费时替换断言用的事实句（**不含「退款 / 退回」字样** —— 未扣费就不得称退）。 */
const NO_CHARGE_FACT = '本次未扣費（任務行從未進入已扣費狀態）'
/** 退款已尝试但未成时替换断言用的事实句（其后注脚另说「未置 FAILED / 請重試補退款」）。 */
const REFUND_UNDONE_FACT = '退款未能完成'

/**
 * 按事实改写失败文案里的退款断言（断言不在场 ⇒ 原样返回；**绝不放行未改写的断言**）。
 * @param {string} message 调用方失败文案
 * @param {string} fact 替换句（未扣费 / 退款未成两口径）
 * @returns {string}
 */
function rewordRefundClaim(message, fact) {
  const raw = text(message)
  return raw.indexOf(REFUND_CLAIM) === -1 ? raw : raw.split(REFUND_CLAIM).join(fact)
}

/**
 * 置 `FAILED` ＋（**真扣过费且未退过才**）全额退款，回**恰 5 键**的失败回包。
 * 任务行状态写入失败 ⇒ **不谎报 `FAILED`**：回包 `status` 给出**库内实况**（原状态）、
 * `reason` 转 `STORAGE_UNAVAILABLE` 并在文案里带上原失败原因（退款结果照实报）。
 * **退款只对真扣过费的行发生**：`charge_state` 为 `PENDING`（已落行、扣费从未成功）⇒ **零退款**
 * （否则会给未扣费的行凭空 +10 金）；旧行缺该键 ⇒ 按 `CHARGED` 照旧退。
 * **回包第三位与文案按事实分流（T13）**：
 *  · **真退过款**（本次退成 ／ 行上早有历史真退款 `refunded:true`）⇒ 行写 `refunded:true`、
 *    回包 `true`、文案保留「已全額退回」；行上原为 `true` 者**保持 `true`**（历史真退款不被洗掉）、
 *    **不重复退款**（`needsRefund` 已被护栏挡住）；
 *  · **从未扣费**（`charge_state:'PENDING'`）⇒ 零退款、行写 `refunded:false`、回包 `false`、
 *    文案里的退款断言换成「本次未扣費」的事实句（**不出现「已退款 / 已全額退回」**）。
 * `charge_state` 在本函数**只读不写** ⇒ `FAILED` 行上如实保留（`PENDING` 就是 `PENDING`）。
 * 退款已尝试但未成 ⇒ 文案里的退款断言摘换成「退款未能完成」（注脚另说未置终态），回包 `false`。
 */
async function failTask(taskId, row, reason, message) {
  const uid = text(row.uid)
  const idemKey = aiEnhance.idemKeyOf(text(row.source_image_id), text(row.request_id))
  const charged = chargeStateOf(row) === CHARGE_STATE.CHARGED
  const alreadyRefunded = row.refunded === true
  const needsRefund = charged && !alreadyRefunded
  let refunded = alreadyRefunded
  if (needsRefund) refunded = await refundTen(uid, idemKey, text(taskId))
  /* **退款未成 ⇒ 不置终态**：行保持原状态 ⇒ 下一次 `ai-enhance-status` 重试退款
     （行上 `refunded` 仍为 `false` ⇒ 不会重复退；账本幂等键再加一道双保险）。
     `PENDING`（本就未扣费、`needsRefund:false`）不进本分支 —— 直接置终态、`refunded` 恒 `false`。 */
  if (needsRefund && !refunded) {
    return statusFailure(
      REASONS.STORAGE_UNAVAILABLE,
      `${rewordRefundClaim(message, REFUND_UNDONE_FACT)}（退款未能完成 ⇒ 本次**未置 FAILED**、行狀態維持「${text(row.status)}」；請重試本操作以補退款。）`,
      false,
      text(row.status)
    )
  }
  /* 到此只有两态：**真退过款**（本次刚退成 ／ 行上早有历史真退款）⇒ 照实报 `true`；
     **从未扣过费**（`charge_state:'PENDING'`）⇒ 零退款、回 `false`、文案不称退款。 */
  const actuallyRefunded = refunded === true
  const finalMessage = actuallyRefunded ? message : rewordRefundClaim(message, NO_CHARGE_FACT)
  const now = nowIso()
  try {
    await updateTaskRow(taskId, {
      status: TASK_STATUS.FAILED,
      /* 只写事实：`true` ⇔ 真退过款；`false` ⇔ 从未扣费（行上原为 `true` 者此处也写 `true`）。 */
      refunded: actuallyRefunded,
      error_reason: reason,
      error_message: finalMessage,
      updated_at: now
    })
  } catch (error) {
    return statusFailure(
      REASONS.STORAGE_UNAVAILABLE,
      `${finalMessage}（任務行狀態寫入失敗 ⇒ 庫內仍為「${text(row.status)}」，可重試本操作；退款結果：${actuallyRefunded ? '已退' : '本次未扣費、無款可退'}。診斷：${diagnoseOf(error)}）`,
      actuallyRefunded,
      text(row.status)
    )
  }
  return statusFailure(reason, finalMessage, actuallyRefunded, TASK_STATUS.FAILED)
}

/** 终态回放（`READY`：**恰 6 键**）。`preview` 取候选影像行本体（读不到 ⇒ 结构化失败、可重试）。 */
async function readyReply(taskId, row) {
  const productImageId = text(row.product_image_id)
  let imageRow = null
  try {
    imageRow = productImageId === '' ? null : await readImageRow(productImageId)
  } catch (error) {
    return statusFailure(REASONS.STORAGE_UNAVAILABLE, `候選影像行讀取失敗（權威存儲不可用）；本次零扣費、零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`, false, TASK_STATUS.READY)
  }
  return {
    ok: true,
    task_id: text(taskId),
    status: TASK_STATUS.READY,
    image_id: productImageId,
    preview: { mime: text(imageRow && imageRow.mime), sha256: text(imageRow && imageRow.sha256) },
    charge: { amount: Number(row.charge_amount) || AI_ENHANCE_COST, balance: Number(row.charge_balance_after) || 0 },
    /* **候選影像行本体（v1.158）**：客户端右格取图靠 `listImageRows()` 找 meta；云模式下本机不落行、
       云端快照又是开页那一份 ⇒ 新行找不到 ⇒ 回落本机 blobstore ⇒ 报「本機影像庫中暫無該編號的
       圖象文件」。这里把**已经读到的**这一行原样带下去（零额外读），客户端 `readoutKeys` 放行 `row`
       ⇒ `mirrorCandidateRow` 生效，右格立即出图。行读不到 ⇒ **键仍在、值 `null`**（不省略、不补编）。 */
    row: imageRow
  }
}

/** 终态回放（`FAILED`：**恰 5 键**，`ok:false`；`reason` 只取行上记载的冻结值）。 */
function failedReply(taskId, row) {
  return statusFailure(
    text(row.error_reason) || REASONS.UPSTREAM_ERROR,
    text(row.error_message) || '人工智能修復任務已失敗。',
    row.refunded === true,
    TASK_STATUS.FAILED
  )
}

/** 幂等回放（submit；**恰 5 键** —— 回放该行，零扣费零上游；**不带 `image_id`**）。 */
function submitReplay(taskId, row) {
  return submitSuccess(taskId, text(row.status) || TASK_STATUS.SUBMITTED, text(row.source_image_id), row.charge_balance_after)
}

/* --------------------------------------------------------------------------- *
  op ① · `ai-enhance-submit`
 * --------------------------------------------------------------------------- */

/**
 * **提交一次人工智能修復**（管理员面；会計費：单张 10 金；服务端裁决）。
 * 顺序（**判定全部在扣费 / 调上游之前**）：
 *  ⓪ 管理员门（**第一行**；零读零写地拒）→ ① 载荷封闭恰四键 → ② 幂等预查（已有行 ⇒ 回放；
 *     行是 `charge_state:'PENDING'` 的中断残留 ⇒ **续做本跳**）
 *  → ③ 读源影像行 / 拼对象键 / 取字节（拒绝面：零扣费）→ ④ 上游配置（缺 ⇒ 零扣费）
 *  → ⑤a **先落任务行 `SUBMITTED`**（`charge_state:'PENDING'` ＋ `charge_amount:0`）
 *     → ⑤b 预扣 10 金 → ⑤c 回写 `charge_amount:10 / charge_state:'CHARGED' / charge_balance_after`
 *  → ⑥ 调上游取任务号 → ⑦ 行回写 `upstream_task_id`（老形态同步回图 ⇒ 同步入册并置 `READY`）
 *  → ⑧ 成功回包恰 5 键。
 * **上游 POST 预算 45 秒 ／ 整段墙钟硬上限 50 秒**（函数入口取绝对截止 `submitDeadlineAt`）：读源字节 / 解配置 / 落行 /
 * 扣费 / 上游 POST **每步都经 `withinBudget` 封顶** ⇒ 超限即**先退款、再把行转
 * `FAILED(UPSTREAM_ERROR, 「提交超過 45 秒…」)`** 并返回失败（**绝不等网关约 60 秒**）；
 * 收尾写库（退款 ＋ 转 `FAILED`）另给 ≤6 秒宽限 ⇒ **最坏总时长 ≤ 56 秒（50 ＋ 6）**。
 * **段级超时出口带相位指纹（本单）**：上述段超限失败的 `error_message` 末尾追加
 * `（診斷：phase=<SUBMIT_STAGE 阶段游标>，HTTP=0，耗時=<段起点起算>，錯誤=BUDGET_EXPIRED）` ——
 * 前缀文案一字不改、`reason` 零新增、成功回包键面零变化、纯字符串拼接零 I/O（不占收尾宽限）；
 * **不与内层重叠**：外层只在段级出口追加，`submitUpstreamTask` 只在其自身失败回包上追加 ⇒ 一条文案至多一枚括注。
 * **行未落 ⇒ 无失败行可转**（此时尚未扣费 ⇒ 回 4 键失败、`refunded:false`）；**本次未真扣费的
 * 失败路径一律零退款**（不给未扣费的行凭空 +10 金）。
 * @param {object} payload 载荷（封闭四键 `image_id` / `seal_id` / `face_id` / `request_id`）
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number, requestId?:string}} [context]
 * @returns {Promise<object>} 成功恰 5 键 / 失败恰 4 键
 */
async function submitEnhanceTask(payload, identity, context) {
  /* ⓪ 管理员门（既有单点；**第一行**，零读零写地拒）。 */
  const ops = opsModule()
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return submitFailure(identityDenial.reason, identityDenial.message, false)
  /* 本跳起始时刻（老形态同步回图路的 `elapsed_ms` 记账基准）＋ **整段墙钟硬上限 50 秒**
     （函数入口取绝对截止 ⇒ 读源字节 / 解配置 / 落行 / 扣费 / 上游 POST 每步都在其内）。 */
  const submitStartedAt = Date.now()
  const submitDeadlineAt = submitStartedAt + SUBMIT_SEGMENT_BUDGET_MS
  /* 收尾写库（退款 ＋ 行转 `FAILED`）另给 ≤6 秒宽限；绝对截止 ＝ 段截止 ＋ 宽限 ⇒ 最坏总时长 ≤ 56 秒。 */
  const cleanupDeadlineAt = submitDeadlineAt + SUBMIT_CLEANUP_GRACE_MS
  /* 段内每一步：到点即停止等待（`BUDGET_EXPIRED` ＝ 超限哨兵；存储侧调用没有中止缝）。
     **开工前不另查预算** —— 段内任一步到点都会以哨兵收口，不再新发请求。 */
  const budgeted = (promise) => withinBudget(promise, submitDeadlineAt)
  const cleanupBudgeted = (promise) => withinBudget(promise, cleanupDeadlineAt)
  /* **阶段游标（段级超时相位指纹）**：随本提交流程逐段推进（封闭表 `SUBMIT_STAGE`）；
     段级超时出口据此把「卡在哪一步」写进既有文案**末尾**（前缀一字不改）。 */
  let stage = SUBMIT_STAGE.PRECHECK
  /* 段级超时指纹（`submitPhaseFingerprint` 纯函数、零 I/O、**内部异常回空串** ⇒ 原失败判定与
     `reason` 一字不变）：`phase` ＝ 当前阶段游标；`HTTP=0` ＝ 本层未观察到状态码；`耗時` 自
     **段起点** `submitStartedAt`（＝ `submitDeadlineAt` 对应那个起点）计；`錯誤` ＝ 段预算哨兵名。 */
  const stageFingerprint = () => submitPhaseFingerprint(stage, 0, submitStartedAt, 'BUDGET_EXPIRED')
  /* 段超限文案头（回包与行内 `error_message` 同源；**恒以「提交超過 <上游 POST 预算秒> 秒」起头**
     —— 秒数一律由 `SUBMIT_POST_BUDGET_MS` 格式化（**零字面秒数**），括注另给整段硬上限常量）。 */
  const overBudgetHead = `提交超過 ${Math.round(SUBMIT_POST_BUDGET_MS / 1000)} 秒（上游 POST 預算；整段牆鐘硬上限 ${Math.round(SUBMIT_SEGMENT_BUDGET_MS / 1000)} 秒）`
  /* **段级超时出口的指纹追加点（恰此两处 ＋ ⑦b 落行超限一处）**：既有文案逐字保留，只在末尾
     追加相位指纹；`submitUpstreamTask` 自带指纹的失败文案（`posted.message`）**不经过这里**
     ⇒ 一条失败文案至多一枚 `（診斷：…）` 括注（不重叠规则）。 */
  const overBudgetMessage = (refunded) => {
    const head =
      refunded === true
        ? `${overBudgetHead} ⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
        : `${overBudgetHead} ⇒ 退款未能完成，請重試本操作以補退款。`
    return `${head}${stageFingerprint()}`
  }
  /* 段超限且**行未落**（此前零扣费、零上游）。 */
  const overBudgetBeforeRow = () =>
    submitFailure(REASONS.UPSTREAM_ERROR, `${overBudgetHead} ⇒ 本次未扣費、未落任務行、未調上游。${stageFingerprint()}`, false)
  /* 写行结果 → 并入文案的诊断串（`BUDGET_EXPIRED` ＝ 收尾超限，不是抛错）。 */
  const writeNoteOf = (outcome) =>
    outcome === BUDGET_EXPIRED ? '（任務行落盤超過收尾寬限、未完成）' : text(outcome)

  /* ① 载荷封闭恰四键（形态 → 未知键 → 缺 / 空键 → 值域 → 请求号形态；全部早于任何读写）。 */
  if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return submitFailure(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零扣費、零寫入、未調上游。', false)
  }
  const unknown = Object.keys(payload).filter((key) => SUBMIT_ALLOWED_KEYS.indexOf(key) === -1)
  if (unknown.length > 0) {
    return submitFailure(
      REASONS.INVALID_FIELD,
      `載荷含未知欄位：${unknown.join('、')}（AI 修復提交入參封閉五鍵：image_id / seal_id / face_id / request_id / model；金額、prompt、size、resolution 一律由服務端給定）；本次零扣費、零寫入、未調上游。`,
      false
    )
  }
  /* 必填面仍是**恰四键**（`model` 是可选档位键：缺位 / 空串 ⇒ 默认档，不进本判定）。 */
  const missing = SUBMIT_REQUIRED_KEYS.filter(
    (key) => !Object.prototype.hasOwnProperty.call(payload, key) || text(payload[key]) === ''
  )
  if (missing.length > 0) {
    return submitFailure(
      REASONS.MISSING_REQUIRED,
      `人工智能修復提交需要原圖影像編號（image_id）／印章編號（seal_id）／印面編號（face_id）／請求號（request_id）四鍵齊備（缺：${missing.join('、')}）；本次零扣費、零寫入、未調上游。`,
      false
    )
  }
  if (SUBMIT_REQUIRED_KEYS.some((key) => typeof payload[key] !== 'string')) {
    return submitFailure(REASONS.INVALID_VALUE, '四鍵必須都是字符串；本次零扣費、零寫入、未調上游。', false)
  }
  const imageId = text(payload.image_id)
  const sealId = text(payload.seal_id)
  const faceId = text(payload.face_id)
  const requestId = text(payload.request_id)
  if (!REQUEST_ID_PATTERN.test(requestId)) {
    return submitFailure(
      REASONS.INVALID_VALUE,
      '請求號（request_id）必須是 8〜64 位的字母、數字、底線或橫線；本次零扣費、零寫入、未調上游。',
      false
    )
  }
  /* ①′ 档位（`model`，本单新增第五键）：**缺位 / 空串 ⇒ 默认档 `banana`**；非字符串 ⇒
     `INVALID_VALUE`；不在封闭两值集 ⇒ `INVALID_VALUE`（文案列出两个合法值）。
     判定单点 ＝ `lib/aiModelProfiles.js::modelIdOf`（纯函数、零 I/O）；**全部早于任何读写 /
     扣费 / 调上游** ⇒ 未知档位恒「零扣费、零写入、未调上游」。 */
  const modelPick = aiModelProfiles.modelIdOf(payload.model)
  if (modelPick.ok === false) return submitFailure(modelPick.reason, modelPick.message, false)
  const modelId = modelPick.id

  const uid = text(identity && identity.uid)
  const taskId = taskIdOf(uid, requestId)
  const idemKey = aiEnhance.idemKeyOf(imageId, requestId)

  /* ② 幂等预查（同 uid 同 request_id 已有行 ⇒ 直接回放该行：零扣费、零上游、零写入）。
     **例外**：行是「已落行、未扣费」的中断残留（`charge_state:'PENDING'` ＋ 无上游任务号 ＋ 非终态）
     ⇒ 视作**未完成的提交**、续做本跳（扣费 → 上游 → 行回写），不回放半成品。 */
  const existing = await budgeted(readTaskRow(taskId))
  if (existing === BUDGET_EXPIRED) return overBudgetBeforeRow()
  const resumable =
    existing &&
    chargeStateOf(existing) === CHARGE_STATE.PENDING &&
    text(existing.upstream_task_id) === '' &&
    text(existing.status) === TASK_STATUS.SUBMITTED &&
    existing.refunded !== true
  if (existing && !resumable) return submitReplay(taskId, existing)

  /* ③ 读源影像行 → 拼对象键 → 取字节（与同步面 ④ 步同一套拒绝面：全部零扣费、未调上游）。 */
  stage = SUBMIT_STAGE.SOURCE
  const sourceRow = await budgeted(readImageRow(imageId))
  if (sourceRow === BUDGET_EXPIRED) return overBudgetBeforeRow()
  if (!sourceRow) {
    return submitFailure(REASONS.INVALID_VALUE, '原圖影像編號（image_id）在影像行中不存在；本次零扣費、零寫入、未調上游。', false)
  }
  const digest = text(sourceRow.sha256).toLowerCase()
  if (!DIGEST_PATTERN.test(digest)) {
    return submitFailure(REASONS.INVALID_VALUE, '原圖影像行缺少合法摘要（sha256）⇒ 無從定位圖源；本次零扣費、零寫入、未調上游。', false)
  }
  const opsRead = opsModule()
  let sourceBytes = null
  let sourceExpired = false
  for (const ext of aiEnhance.SOURCE_KEY_EXTS) {
    const candidate = `xiai/images/${digest.slice(0, 2)}/${digest}${ext}`
    if (!aiEnhance.SOURCE_KEY_PATTERN.test(candidate)) continue
    try {
      const bytes = await budgeted(opsRead.readArtifactBytes(candidate))
      /* 段预算到点 ⇒ **停止尝试**（不再读下一个候选、不把哨兵当字节）。 */
      if (bytes === BUDGET_EXPIRED) {
        sourceExpired = true
        break
      }
      sourceBytes = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
      break
    } catch {
      /* 该扩展名候选对象不存在 ⇒ 试下一个候选（`.tiff` 源件一律不在候选面内）。 */
    }
  }
  if (sourceExpired) return overBudgetBeforeRow()
  if (!sourceBytes) {
    return submitFailure(
      REASONS.STORAGE_UNAVAILABLE,
      '雲端展示件對象存儲不可用或圖源對象不存在（未讀到 png / webp / jpeg 展示件）；本次零扣費、零寫入、未調上游。',
      false
    )
  }
  const sourceMime = aiEnhance.sniffImageMime(sourceBytes)
  if (!sourceMime) {
    return submitFailure(REASONS.INVALID_VALUE, '圖源字節不是本面認可的影像容器（png / jpeg / webp）；本次零扣費、零寫入、未調上游。', false)
  }
  if (sourceBytes.length > aiEnhance.SOURCE_MAX_BYTES) {
    return submitFailure(
      REASONS.INVALID_VALUE,
      `圖源字節超出上限（${Math.round(aiEnhance.SOURCE_MAX_BYTES / 1024 / 1024)} MiB）；本次零扣費、零寫入、未調上游。`,
      false
    )
  }

  /* ④ 档位解析（缺配置 ⇒ 结构化拒绝 ＋ 零扣费 —— 未预扣即拒）。**单点 ＝
     `lib/aiModelProfiles.js::resolveProfile`**：`banana` 走既有加密配置行
     （`resolveUpstreamSecret` 同一口径）、`qwen-image-3.0-pro` 走 `XIAI_QIANWEN_API_KEY`
     （缺 / 空 ⇒ `CONFIG_MISSING`）；明文 key 只在服务端内部流转、永不进回包。 */
  stage = SUBMIT_STAGE.CONFIG
  const profileOutcome = await budgeted(aiModelProfiles.resolveProfile(modelId))
  if (profileOutcome === BUDGET_EXPIRED) return overBudgetBeforeRow()
  const profile = profileOutcome
  if (!profile || profile.ok === false) {
    return submitFailure(
      (profile && profile.reason) || REASONS.CONFIG_MISSING,
      `${(profile && profile.message) || 'AI 上游未配置'}；本次零扣費、零寫入、未調上游。`,
      false
    )
  }

  /* ⑤a **先落任务行**（`SUBMITTED` ＋ `charge_state:'PENDING'` ＋ `charge_amount:0`）—— 行在扣费之前，
     任何中断最多留下「有行无扣费 / 有行已扣费」，**绝不出现「已扣费却无行」**（后者正是孤儿流水的
     成因；由 `repairOrphanEnhanceCharges` 收口）。落行失败 ⇒ 本次不扣费、不调上游。 */
  const createdAt = nowIso()
  const rowDeadlineAt = new Date(Date.parse(createdAt) + TASK_DEADLINE_MS).toISOString()
  const pendingDoc = {
    uid,
    request_id: requestId,
    source_image_id: imageId,
    seal_id: sealId,
    face_id: faceId,
    /* 档位 id 逐字（本单 · 行字段面 19 → 20；**旧行缺该键一律按 `banana` 读、只读不回填**）。 */
    model: modelId,
    status: TASK_STATUS.SUBMITTED,
    upstream_task_id: '',
    upstream_status: 0,
    product_image_id: '',
    charge_amount: 0,
    charge_state: CHARGE_STATE.PENDING,
    charge_balance_after: 0,
    error_reason: '',
    error_message: '',
    refunded: false,
    created_at: createdAt,
    updated_at: createdAt,
    deadline_at: rowDeadlineAt
  }
  stage = SUBMIT_STAGE.LAYOUT
  try {
    const persisted = await budgeted(persistTaskRow(taskId, pendingDoc))
    if (persisted === BUDGET_EXPIRED) return overBudgetBeforeRow()
  } catch (error) {
    return submitFailure(
      REASONS.STORAGE_UNAVAILABLE,
      `任務行落盤失敗（權威存儲不可用）⇒ 本次未扣費、未調上游、未落行；可重試本操作。（診斷：${diagnoseOf(error)}）`,
      false
    )
  }

  /* 行已在场的失败收口：**先退款**（收尾宽限内；本次未真扣费 ⇒ 零退款）→ 行转 `FAILED` → 恰 4 键。
     `message` 可为字符串或 `(refunded) => string`（段超限文案要按退款结果定稿）。 */
  const failAfterRow = async ({ reason, message, charged, balance, chargeAmount, upstreamStatus }) => {
    let refunded = false
    if (charged) {
      const refundOutcome = await cleanupBudgeted(refundTen(uid, idemKey, taskId))
      refunded = refundOutcome === true
    }
    const finalMessage = typeof message === 'function' ? message(refunded) : message
    const rowNote = await cleanupBudgeted(
      writeFailedTaskRow(
        taskId,
        {
          uid,
          request_id: requestId,
          source_image_id: imageId,
          seal_id: sealId,
          face_id: faceId,
          model: modelId,
          upstream_status: Number(upstreamStatus) || 0,
          charge_balance_after: balance
        },
        reason,
        finalMessage,
        refunded,
        {
          amount: Number(chargeAmount) || 0,
          state: charged ? CHARGE_STATE.CHARGED : CHARGE_STATE.PENDING,
          balance
        }
      )
    )
    return submitFailure(reason, appendWriteNote(finalMessage, writeNoteOf(rowNote)), refunded)
  }

  /* ⑤b 预扣 10 金（`idem_key` 三段封闭；余额不足 ⇒ `INSUFFICIENT_POINTS` ＋ 零扣费）。 */
  stage = SUBMIT_STAGE.CHARGE
  const chargedOutcome = await budgeted(chargeTen(uid, idemKey, taskId))
  if (chargedOutcome === BUDGET_EXPIRED) {
    /* 扣费未在段内返回 ⇒ 结果未知：**先退款**（账本幂等键保证只退一次）再转 `FAILED`。 */
    return await failAfterRow({
      reason: REASONS.UPSTREAM_ERROR,
      message: overBudgetMessage,
      charged: true,
      balance: 0,
      chargeAmount: AI_ENHANCE_COST,
      upstreamStatus: 0
    })
  }
  const charged = chargedOutcome
  if (!charged.ok) {
    /* 扣费失败 ⇒ 行转 `FAILED`（`charge_amount:0` / `charge_state:'PENDING'` ＝ 未扣实况）、
       **零退款**（本次未扣过一分钱）、零上游。 */
    return await failAfterRow({
      reason: charged.reason,
      message: `${charged.message}（本次零扣費、未調上游）`,
      charged: false,
      balance: 0,
      chargeAmount: 0,
      upstreamStatus: 0
    })
  }
  /* 并发同请求号：另一路已持 charge（账本幂等）且**已把行推到扣费后状态** ⇒ 回放它的行（恰一路真跑）。
     行仍是本路写的 `PENDING` ⇒ 说明另一路尚未推进（或本路是 PENDING 残留的续做）⇒ 本路继续。 */
  if (charged.idempotent) {
    const raced = await budgeted(readTaskRow(taskId))
    if (raced === BUDGET_EXPIRED) {
      return await failAfterRow({
        reason: REASONS.UPSTREAM_ERROR,
        message: overBudgetMessage,
        charged: true,
        balance: charged.balance,
        chargeAmount: AI_ENHANCE_COST,
        upstreamStatus: 0
      })
    }
    if (raced && chargeStateOf(raced) === CHARGE_STATE.CHARGED && text(raced.status) !== TASK_STATUS.FAILED) {
      return submitReplay(taskId, raced)
    }
  }

  /* ⑤c 回写扣费实况（`charge_amount:10 / charge_state:'CHARGED' / charge_balance_after`）。
     回写失败 ⇒ **不谎报**：退款（收尾宽限）＋ 行转 `FAILED`（`writeFailedTaskRow` 整行落）。 */
  try {
    const updated = await budgeted(
      updateTaskRow(taskId, {
        charge_amount: AI_ENHANCE_COST,
        charge_state: CHARGE_STATE.CHARGED,
        charge_balance_after: charged.balance
      })
    )
    if (updated === BUDGET_EXPIRED) {
      return await failAfterRow({
        reason: REASONS.UPSTREAM_ERROR,
        message: overBudgetMessage,
        charged: true,
        balance: charged.balance,
        chargeAmount: AI_ENHANCE_COST,
        upstreamStatus: 0
      })
    }
  } catch (error) {
    /* 文案按退款结果定稿（`message` 可为函数）：退款成了才说「已全額退回」。 */
    return await failAfterRow({
      reason: REASONS.STORAGE_UNAVAILABLE,
      message: (refunded) =>
        refunded === true
          ? `扣費實況回寫失敗（權威存儲不可用）⇒ 本次已停止並全額退回 ${AI_ENHANCE_COST} 金；請重新提交。（診斷：${diagnoseOf(error)}）`
          : `扣費實況回寫失敗（權威存儲不可用）⇒ 本次已停止；退款未能完成，請重試本操作以補退款。（診斷：${diagnoseOf(error)}）`,
      charged: true,
      balance: charged.balance,
      chargeAmount: AI_ENHANCE_COST,
      upstreamStatus: 0
    })
  }

  /* ⑥ 调上游取异步任务号（**上游 POST 预算 45 秒 / 整段墙钟 50 秒**：非 2xx / 超时 / 网络错 / 缺任务号 / 段超限
     ⇒ 先退款、再置 `FAILED` —— **绝不等网关约 60 秒**）。 */
  const imageDataUrl = dataUrlOf(sourceMime, sourceBytes)
  stage = SUBMIT_STAGE.POST
  /* 内层相位回传缝（本调用点恒传；**只在相位切换点各报一次**、零 I/O）：把 `POST` / `DOWNLOAD`
     同步进本层阶段游标 ⇒ 段墙钟掐在**取图下载**时，外层指纹也能报 `phase=DOWNLOAD`；
     表外字面值一律忽略（游标封闭在 `SUBMIT_STAGE`）。 */
  const postedOutcome = await budgeted(
    submitUpstreamTask(profile, imageDataUrl, (next) => {
      if (next === SUBMIT_STAGE.POST || next === SUBMIT_STAGE.DOWNLOAD) stage = next
    })
  )
  if (postedOutcome === BUDGET_EXPIRED) {
    return await failAfterRow({
      reason: REASONS.UPSTREAM_ERROR,
      message: overBudgetMessage,
      charged: true,
      balance: charged.balance,
      chargeAmount: AI_ENHANCE_COST,
      upstreamStatus: 0
    })
  }
  const posted = postedOutcome
  if (!posted.ok) {
    return await failAfterRow({
      reason: posted.reason,
      message: posted.message,
      charged: true,
      balance: charged.balance,
      chargeAmount: AI_ENHANCE_COST,
      upstreamStatus: 0
    })
  }

  /* ⑦ 行回写（**只补差量键**：行体由 ⑤a 落定，`created_at` / `deadline_at` 一字不改）。 */
  const chargePatch = {
    upstream_status: Number(posted.status) || 0,
    charge_amount: AI_ENHANCE_COST,
    charge_state: CHARGE_STATE.CHARGED,
    charge_balance_after: charged.balance,
    error_reason: '',
    error_message: '',
    refunded: false
  }

  /* ⑦a 异步入队（老形态不在场）：行回写 `SUBMITTED` ＋ 上游任务号。回写失败 ⇒ 全额退款
     （行上没有任务号 ⇒ 本面无从轮询）。 */
  if (posted.task_id) {
    stage = SUBMIT_STAGE.COMMIT
    try {
      const updated = await budgeted(
        updateTaskRow(
          taskId,
          Object.assign({ status: TASK_STATUS.SUBMITTED, upstream_task_id: posted.task_id, product_image_id: '' }, chargePatch)
        )
      )
      if (updated === BUDGET_EXPIRED) {
        return await failAfterRow({
          reason: REASONS.UPSTREAM_ERROR,
          message: overBudgetMessage,
          charged: true,
          balance: charged.balance,
          chargeAmount: AI_ENHANCE_COST,
          upstreamStatus: Number(posted.status) || 0
        })
      }
    } catch (error) {
      const refundOutcome = await cleanupBudgeted(refundTen(uid, idemKey, taskId))
      const refunded = refundOutcome === true
      return submitFailure(
        REASONS.STORAGE_UNAVAILABLE,
        `任務行落盤失敗（權威存儲不可用）⇒ ${refunded ? `已全額退回 ${AI_ENHANCE_COST} 金` : '退款未能完成'}；上游任務已入隊但行上未記任務號、本面不追蹤，請重新提交。（診斷：${diagnoseOf(error)}）`,
        refunded
      )
    }
    return submitSuccess(taskId, TASK_STATUS.SUBMITTED, imageId, charged.balance)
  }

  /* ⑦b 同步回图的老形态：**submit 内直接完成入库并置 `READY`**（回包形状不变、仍不带 `image_id`）。
     入册段吃**同一段预算**（到点即停等待 ⇒ 由下面统一按段超限收口）。 */
  const elapsedMs = Date.now() - submitStartedAt
  stage = SUBMIT_STAGE.INGEST
  const ingestOutcome = await budgeted(
    registerProductImage({
      bytes: posted.bytes,
      sealId,
      sourceImageId: imageId,
      requestId,
      chargeBalanceAfter: charged.balance,
      upstreamStatus: Number(posted.status) || 0,
      elapsedMs,
      budgetDeadlineAt: submitDeadlineAt
    })
  )
  if (ingestOutcome === BUDGET_EXPIRED || !ingestOutcome.ok) {
    const expired = ingestOutcome === BUDGET_EXPIRED || Date.now() >= submitDeadlineAt
    return await failAfterRow({
      reason: expired ? REASONS.UPSTREAM_ERROR : ingestOutcome.reason,
      message: expired ? overBudgetMessage : ingestOutcome.message,
      charged: true,
      balance: charged.balance,
      chargeAmount: AI_ENHANCE_COST,
      upstreamStatus: Number(posted.status) || 0
    })
  }
  const ingested = ingestOutcome
  stage = SUBMIT_STAGE.COMMIT
  try {
    const updated = await budgeted(
      updateTaskRow(
        taskId,
        Object.assign(
          { status: TASK_STATUS.READY, upstream_task_id: '', product_image_id: ingested.image_id, elapsed_ms: ingested.elapsed_ms },
          chargePatch
        )
      )
    )
    if (updated === BUDGET_EXPIRED) {
      /* 候选影像行已入册（确定性 `_id` ⇒ 重放不建第二行）⇒ **不退款**：重放同 request_id 只补任务行。 */
      return submitFailure(
        REASONS.UPSTREAM_ERROR,
        `${overBudgetHead} ⇒ 候選影像行已入册但任務行落盤未完成；請重放本次提交（同請求號不重複扣費、不重複入册）。${stageFingerprint()}`,
        false
      )
    }
  } catch (error) {
    /* 候选影像行已入册（确定性 `_id` ⇒ 重放不建第二行）⇒ **不退款**：重放同 request_id 只补任务行。 */
    return submitFailure(
      REASONS.STORAGE_UNAVAILABLE,
      `候選影像行已入册但任務行落盤失敗（權威存儲不可用）⇒ 本次**未退款**；請重放本次提交（同請求號不重複扣費、不重複入册）。（診斷：${diagnoseOf(error)}）`,
      false
    )
  }
  return submitSuccess(taskId, TASK_STATUS.READY, imageId, charged.balance)
}

/** 失败路径的 `FAILED` 行落盘（尽力而为；失败 ⇒ 返回诊断串由调用方并入文案，**不吞成成功**）。
 * @param {{amount?:number, state?:string, balance?:number}} [charge] 行上扣费实况
 *   （缺省 ＝ `charge_amount:10 / CHARGED / balance 取 base` —— 即「已扣费」的老口径；
 *   **本次未真扣费的路径必传** `{amount:0, state:CHARGE_STATE.PENDING, balance:0}`）。 */
async function writeFailedTaskRow(taskId, base, reason, message, refunded, charge) {
  const now = nowIso()
  const chargeDoc = charge && typeof charge === 'object' ? charge : {}
  const charged = chargeDoc.state !== CHARGE_STATE.PENDING
  const doc = {
    uid: text(base.uid),
    request_id: text(base.request_id),
    source_image_id: text(base.source_image_id),
    seal_id: text(base.seal_id),
    /* 档位 id 逐字（行字段面 19 → 20；缺省回默认档 —— 本函数只由提交跳调用，`base.model` 恒在场）。 */
    model: text(base.model) || aiModelProfiles.AI_MODEL_DEFAULT,
    face_id: text(base.face_id),
    status: TASK_STATUS.FAILED,
    upstream_task_id: '',
    upstream_status: Number(base.upstream_status) || 0,
    product_image_id: '',
    charge_amount: Number.isFinite(Number(chargeDoc.amount)) ? Number(chargeDoc.amount) : AI_ENHANCE_COST,
    charge_state: charged ? CHARGE_STATE.CHARGED : CHARGE_STATE.PENDING,
    charge_balance_after: Number.isFinite(Number(chargeDoc.balance)) ? Number(chargeDoc.balance) : Number(base.charge_balance_after) || 0,
    error_reason: reason,
    error_message: message,
    refunded: refunded === true,
    created_at: now,
    updated_at: now,
    deadline_at: new Date(Date.parse(now) + TASK_DEADLINE_MS).toISOString()
  }
  try {
    await persistTaskRow(taskId, doc)
    return ''
  } catch (error) {
    return `（任務行落盤失敗：${diagnoseOf(error)}）`
  }
}

/** 把「任务行落盘失败」的诊断并入失败文案（回包键面不变）。 */
function appendWriteNote(message, note) {
  if (!note) return message
  return `${message}${note}`
}

/* --------------------------------------------------------------------------- *
  op ② · `ai-enhance-status`
 * --------------------------------------------------------------------------- */

/**
 * **剩余预算不足以开新一段（下载 / 入册）** ⇒ **不退款、不改终态**：
 * 行置 `RUNNING` ＋ 把说明写进行内 `error_message`（繁体上屏；`READY` 落定的既有路径会清空、
 * `FAILED` 由 `failTask` 覆盖 ⇒ 说明不会漏进终态），回**恰 4 键**的 `RUNNING` ⇒ 客户端续轮询，
 * **下一轮（新预算）续做** —— 绝不因预算过小直接判死。
 * 说明写入失败 ⇒ 如实回**库内原状态**（不谎报 `RUNNING`；`SUBMITTED` / `RUNNING` 客户端都续轮询）。
 * @param {string} taskId 任务号
 * @param {object} row 已读到的任务行
 * @param {number} roundStartedAt 本轮起始时刻
 * @returns {Promise<object>} `RUNNING` 恰 4 键
 */
async function runningContinuation(taskId, row, roundStartedAt) {
  const leftSeconds = Math.round(Math.max(remainingRoundBudgetMs(roundStartedAt), 0) / 100) / 10
  const note = `本輪剩餘預算不足以開下一段（剩餘 ${leftSeconds} 秒）⇒ 本次未退款、未改終態；任務維持推進中，下一輪狀態查詢將續做。`
  try {
    await updateTaskRow(taskId, { status: TASK_STATUS.RUNNING, error_message: note, updated_at: nowIso() })
    return { ok: true, task_id: taskId, status: TASK_STATUS.RUNNING, upstream_status: Number(row.upstream_status) || 0 }
  } catch {
    /* 写入失败 ⇒ 回包给出库内原状态（不谎报）；`SUBMITTED` / `RUNNING` 客户端都续轮询。 */
    return { ok: true, task_id: taskId, status: text(row.status) || TASK_STATUS.RUNNING, upstream_status: Number(row.upstream_status) || 0 }
  }
}

/**
 * **单轮推进一次人工智能修復任务**（管理员面；**零扣费** —— 扣费只发生在 submit）。
 * 顺序：⓪ 管理员门（**第一行**）→ ① 载荷封闭恰一键 `task_id` → ② 读任务行（不存在 ⇒
 * `INVALID_VALUE`「該修復任務不存在」）→ ③ 终态回放（`READY` / `FAILED`：零上游零扣费）
 * → ④ 期限判定（已过 `deadline_at` ⇒ 退款置 `FAILED`）→ ⑤ 单查上游（单查 20 秒 ＋ 整轮剩余
 * 预算封顶）→ ⑥ 按状态分流：`pending` / `processing` ⇒ 置 `RUNNING`；`completed` ⇒ 下载
 * （25 秒 ＋ 剩余预算封顶）＋ 入册（45 秒段 ＋ 剩余预算封顶）⇒ 置 `READY`；`failed` /
 * `violation` ⇒ 退款置 `FAILED`；**整轮超预算（45 秒）⇒ 退款置 `FAILED`**；**开新一段前
 * 剩余预算 < 5 秒 ⇒ 不退款、不改终态，回 `RUNNING` 由下一轮续做**。
 * **退款只退一次**（行上 `refunded` 布尔为护栏 ＋ 账本幂等键双保险）。
 * @param {object} payload 载荷（封闭一键 `task_id`）
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 * @returns {Promise<object>} `RUNNING` 恰 4 键 / `READY` 恰 6 键 / 失败（含 `FAILED`）恰 5 键
 */
async function statusEnhanceTask(payload, identity, context) {
  /* ⓪ 管理员门（既有单点；**第一行**，零读零写地拒）。 */
  const ops = opsModule()
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return statusFailure(identityDenial.reason, identityDenial.message, false, TASK_STATUS.FAILED)

  /* ① 载荷封闭恰一键（形态 → 未知键 → 缺 / 空键 → 值域；全部早于任何读写）。 */
  if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return statusFailure(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零扣費、零寫入。', false, TASK_STATUS.FAILED)
  }
  const unknown = Object.keys(payload).filter((key) => STATUS_ALLOWED_KEYS.indexOf(key) === -1)
  if (unknown.length > 0) {
    return statusFailure(
      REASONS.INVALID_FIELD,
      `載荷含未知欄位：${unknown.join('、')}（AI 修復狀態查詢入參封閉一鍵：task_id）；本次零扣費、零寫入。`,
      false,
      TASK_STATUS.FAILED
    )
  }
  if (!Object.prototype.hasOwnProperty.call(payload, 'task_id') || text(payload.task_id) === '') {
    return statusFailure(REASONS.MISSING_REQUIRED, '人工智能修復狀態查詢需要任務編號（task_id）；本次零扣費、零寫入。', false, TASK_STATUS.FAILED)
  }
  if (typeof payload.task_id !== 'string') {
    return statusFailure(REASONS.INVALID_VALUE, '任務編號（task_id）必須是字符串；本次零扣費、零寫入。', false, TASK_STATUS.FAILED)
  }
  const taskId = text(payload.task_id)

  /* ② 读任务行（不存在 ⇒ `INVALID_VALUE`，文案写明「該修復任務不存在」）。 */
  let row = null
  try {
    row = await readTaskRow(taskId)
  } catch (error) {
    return statusFailure(REASONS.STORAGE_UNAVAILABLE, `任務行讀取失敗（權威存儲不可用）；本次零扣費、零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`, false, TASK_STATUS.FAILED)
  }
  if (!row) {
    return statusFailure(REASONS.INVALID_VALUE, '該修復任務不存在；本次零扣費、零寫入、未調上游。', false, TASK_STATUS.FAILED)
  }

  /* ③ 终态回放（零上游、零扣费、零写入）。 */
  const current = text(row.status)
  if (current === TASK_STATUS.READY) return await readyReply(taskId, row)
  if (current === TASK_STATUS.FAILED) return failedReply(taskId, row)

  /* ④ 期限判定（已过 `deadline_at` ⇒ 退款置 `FAILED`；只退一次）。 */
  const deadlineAt = Date.parse(text(row.deadline_at))
  if (Number.isFinite(deadlineAt) && Date.now() >= deadlineAt) {
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      `人工智能修復任務已過期限（deadline_at 已過）⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    )
  }

  const upstreamTaskId = text(row.upstream_task_id)
  if (upstreamTaskId === '') {
    return statusFailure(
      REASONS.UPSTREAM_ERROR,
      '任務行缺少上游任務號（upstream_task_id）⇒ 無從查詢；本次未退款、未改狀態，可重新提交。',
      false,
      current
    )
  }

  /* ⑤ 档位解析（缺 ⇒ `CONFIG_MISSING`；**不退款不改状态** —— 任务仍可重试，期限兜底）。
     单点 ＝ `aiModelProfiles.resolveProfile(行.model)`：**旧行缺 `model` 键 ⇒ 空串 ⇒ 默认档
     `banana`**（只读、不回填），与本单改动前的 `resolveUpstreamSecret()` 逐字等价；
     单查轮询协议只对 `images_edits`（异步入队）有意义 —— `qwen` 档在 submit 内即同步出图置
     `READY`，行上不会有 `upstream_task_id`（第 ⑤ 步之前已按「缺少上游任務號」收口）。 */
  const profile = await aiModelProfiles.resolveProfile(text(row.model))
  if (!profile || profile.ok === false) {
    return statusFailure(
      (profile && profile.reason) || REASONS.CONFIG_MISSING,
      `${(profile && profile.message) || 'AI 上游未配置'}；本次未退款、未改狀態，可稍後重試。`,
      false,
      current
    )
  }

  const roundStartedAt = Date.now()
  const roundNote = () => `（本輪已用 ${Math.round((Date.now() - roundStartedAt) / 100) / 10} 秒）`

  /* ⑥ 单查上游（单查预算 20 秒 ＋ **整轮剩余预算封顶** —— 段预算与剩余预算取小者）。查询本身
     失败（超时 / 网络 / 坏 JSON / 非 2xx）⇒ **不退款不改状态**（状态未知 ⇒ 保持可重试；期限兜底），
     回结构化失败（文案末尾带 cause 诊断，见 `queryUpstreamTask`）。
     **例外＝整轮预算已尽**：按 ④「整轮超过预算 ⇒ 退款并置 `FAILED`」**同一既有口径**收口
     （`reason` 仍取查询失败的既有值、**零新增**；文案前缀逐字保留、cause 诊断在场）。
     护栏口径注：单查每跳封顶 20 秒 ＋ 800ms 退避 ⇒ 两跳 ≤ 40.8 秒 < 45 秒 ⇒ 生产不可达，
     仅离线推时钟可触发；预算未尽一律走下面的「不退款不改状态」原口径。 */
  const queried = await queryUpstreamTask(profile, upstreamTaskId, remainingRoundBudgetMs(roundStartedAt))
  if (!queried.ok) {
    if (remainingRoundBudgetMs(roundStartedAt) <= 0) {
      return await failTask(
        taskId,
        row,
        queried.reason,
        `${queried.message}；人工智能修復任務單輪推進超過預算（${Math.round(STATUS_ROUND_BUDGET_MS / 1000)} 秒）⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
      )
    }
    return statusFailure(queried.reason, `${queried.message}；本次未退款、未改狀態，可稍後重試。${roundNote()}`, false, current)
  }

  /* ⑥a `pending` / `processing` / 读不懂 ⇒ 行置 `RUNNING` 并回 `RUNNING`（恰 4 键）。 */
  if (queried.state !== 'completed' && queried.state !== 'failed' && queried.state !== 'violation') {
    if (current !== TASK_STATUS.RUNNING) {
      try {
        await updateTaskRow(taskId, { status: TASK_STATUS.RUNNING, updated_at: nowIso() })
      } catch (error) {
        return statusFailure(
          REASONS.STORAGE_UNAVAILABLE,
          `任務狀態寫入失敗（權威存儲不可用）；本次零扣費、零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`,
          false,
          current
        )
      }
    }
    return { ok: true, task_id: taskId, status: TASK_STATUS.RUNNING, upstream_status: Number(row.upstream_status) || 0 }
  }

  /* ⑥b 上游 `failed` / `violation` ⇒ 退款（只退一次）并置 `FAILED`（恰 5 键）。 */
  if (queried.state === 'failed' || queried.state === 'violation') {
    const errorText = queried.errorText
    const detail = errorText ? upstreamDetailOf(errorText) : '上游未給 error_msg'
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      `上游修復任務失敗（狀態＝${queried.state}：${detail}）⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    )
  }

  /* ⑥c `completed` ⇒ 同轮内下载 ＋ 入册。**每段开工前重查 `roundStartedAt`**：
     整轮预算已尽 ⇒ 走现有「整轮超预算」分支退款置 `FAILED`；
     剩余预算 < `STATUS_MIN_STEP_BUDGET_MS`（5 秒）⇒ **不退款、不改终态**，回 `RUNNING`
     让下一轮续做（绝不因预算过小直接判死）。 */
  if (remainingRoundBudgetMs(roundStartedAt) <= 0) {
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      `人工智能修復任務單輪推進超過預算（${Math.round(STATUS_ROUND_BUDGET_MS / 1000)} 秒）⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    )
  }
  const resultUrls = queried.resultUrls
  if (resultUrls.length === 0) {
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      `上游任務已完成但缺 result_urls ⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    )
  }
  /* 下载段（预算 25 秒）：**封顶 ＝ min(段预算, 整轮剩余)**（`downloadResultBytes` 内取小）。 */
  const beforeDownload = remainingRoundBudgetMs(roundStartedAt)
  if (beforeDownload < STATUS_MIN_STEP_BUDGET_MS) {
    return await runningContinuation(taskId, row, roundStartedAt)
  }
  let bytes = null
  let downloadError = null
  const downloadStartedAt = Date.now()
  try {
    const fetchImpl = resolveFetch()
    const downloaded = await downloadResultBytes(fetchImpl, resultUrls[0], beforeDownload)
    bytes = downloaded && downloaded.bytes
    downloadError = downloaded ? downloaded.error : null
  } catch (error) {
    bytes = null
    downloadError = error
  }
  if (!bytes) {
    /* **取图下载失败带 cause 链（本单）**：`transportCauseOf` 空串 ⇒ 文案与改动前逐字相等
       （前缀「取圖下載失敗 ⇒ 已全額退回 10 金；可重新提交。」一字不改，只在末尾追加诊断括注）。 */
    const causeChain = transportCauseOf(downloadError)
    const downloadName = downloadError && downloadError.name ? String(downloadError.name) : ''
    const downloadMessage = `取圖下載失敗 ⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      causeChain === ''
        ? downloadMessage
        : `${downloadMessage}${submitPhaseFingerprint(SUBMIT_STAGE.DOWNLOAD, 0, downloadStartedAt, downloadName, causeChain)}`
    )
  }
  /* 下载后重查（段间重查）：预算已尽 ⇒ 退款置 `FAILED`；仍不足 5 秒 ⇒ 回 `RUNNING` 续做。 */
  if (remainingRoundBudgetMs(roundStartedAt) <= 0) {
    return await failTask(
      taskId,
      row,
      REASONS.UPSTREAM_ERROR,
      `人工智能修復任務單輪推進超過預算（${Math.round(STATUS_ROUND_BUDGET_MS / 1000)} 秒）⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。`
    )
  }
  const beforeIngest = remainingRoundBudgetMs(roundStartedAt)
  if (beforeIngest < STATUS_MIN_STEP_BUDGET_MS) {
    return await runningContinuation(taskId, row, roundStartedAt)
  }

  /* 入册段（段预算 45 秒 ＋ **整轮剩余预算封顶**）：魔数判容器 → 内容寻址上传 → 影像行入册
     （`seq` 单点）。入册失败 ⇒ **不退款不改状态**（同 request_id 重放可自愈：影像行确定性幂等、
     任务行未动），回结构化失败；**整轮预算已尽 ⇒ 走现有超预算分支退款置 `FAILED`**
     （`refunded` 行上护栏 ＋ 账本幂等键 ⇒ 只退一次）；期限兜底会在超时后退款。 */
  const ingested = await registerProductImage({
    bytes,
    sealId: text(row.seal_id),
    sourceImageId: text(row.source_image_id),
    requestId: text(row.request_id),
    chargeBalanceAfter: Number(row.charge_balance_after) || 0,
    upstreamStatus: Number(row.upstream_status) || 0,
    elapsedMs: Date.now() - roundStartedAt,
    /* 段内绝对截止 ＝ min(入册段预算, 整轮预算) 自本轮起点计（两预算现同为 45 秒 ⇒ 同一时刻）。 */
    budgetDeadlineAt: roundStartedAt + Math.min(STATUS_INGEST_BUDGET_MS, STATUS_ROUND_BUDGET_MS)
  })
  if (!ingested.ok) {
    const overBudget = remainingRoundBudgetMs(roundStartedAt) <= 0 || Date.now() - roundStartedAt > STATUS_INGEST_BUDGET_MS
    if (overBudget) {
      return await failTask(
        taskId,
        row,
        ingested.reason,
        `${ingested.message}（入冊段超過 ${Math.round(STATUS_INGEST_BUDGET_MS / 1000)} 秒預算 ⇒ 已全額退回 ${AI_ENHANCE_COST} 金；可重新提交。）`
      )
    }
    return statusFailure(ingested.reason, `${ingested.message}${roundNote()}`, false, current)
  }

  /* 置 `READY` ＋ 记 `product_image_id` 与 `elapsed`（恰 6 键回包）。 */
  try {
    await updateTaskRow(taskId, {
      status: TASK_STATUS.READY,
      product_image_id: ingested.image_id,
      elapsed_ms: Number.isInteger(ingested.elapsed_ms) ? ingested.elapsed_ms : Date.now() - roundStartedAt,
      error_reason: '',
      error_message: '',
      updated_at: nowIso()
    })
  } catch (error) {
    /* 影像行已入册（确定性幂等）⇒ **不退款**：重放 status 只补任务行。 */
    return statusFailure(
      REASONS.STORAGE_UNAVAILABLE,
      `候選影像行已入册但任務行狀態寫入失敗（權威存儲不可用）⇒ 本次未退款；可重試本操作（同任務只入册一次）。（診斷：${diagnoseOf(error)}）`,
      false,
      current
    )
  }
  return await readyReply(taskId, Object.assign({}, row, {
    status: TASK_STATUS.READY,
    product_image_id: ingested.image_id,
    charge_amount: Number(row.charge_amount) || AI_ENHANCE_COST,
    charge_balance_after: Number(row.charge_balance_after) || 0
  }))
}

/* --------------------------------------------------------------------------- *
  op ③ · `ai-enhance-list`（只读）
 * --------------------------------------------------------------------------- */

/** 采纳判定：任一印面行的 `face_image_id` 命中，或任一 `EDGE` 行的 `edge_image_ids` 含该编号。 */
async function adoptedProductIds(productIds) {
  const ops = opsModule()
  const adopted = new Set()
  const pending = []
  for (const productId of productIds) {
    const hits = await ops.readRows(ops.COLLECTIONS.faces, { face_image_id: text(productId) }, { limit: FACE_REFERENCE_LIMIT })
    if (Array.isArray(hits) && hits.length > 0) adopted.add(text(productId))
    else pending.push(text(productId))
  }
  if (pending.length > 0) {
    const edgeRows = await ops.readRows(ops.COLLECTIONS.faces, { kind: 'EDGE' }, { limit: FACE_EDGE_SCAN_LIMIT })
    for (const row of Array.isArray(edgeRows) ? edgeRows : []) {
      const ids = Array.isArray(row && row.edge_image_ids) ? row.edge_image_ids : []
      for (const edgeId of ids) {
        const value = text(edgeId)
        if (pending.indexOf(value) !== -1) adopted.add(value)
      }
    }
  }
  return adopted
}

/** 行投影（**恰 6 键**；无值一律空串 —— 零内部字段、零 `plan`、零 `refunded`）。 */
function projectTaskRow(row) {
  return {
    task_id: text(row && (row._id !== undefined && row._id !== null ? row._id : row.id)),
    status: text(row && row.status),
    image_id: text(row && row.product_image_id),
    source_image_id: text(row && row.source_image_id),
    created_at: text(row && row.created_at),
    error_message: text(row && row.error_message)
  }
}

/**
 * **列出某印面下所有未采纳的候选任务**（管理员面；**只读、零扣费、零写入**）。
 * 顺序：⓪ 管理员门（**第一行**）→ ① 载荷封闭恰一键 `face_id` → ② 读任务行（「集合不存在」
 * 降级为空集；真存储故障 ⇒ 结构化失败，**不伪装成空集**）→ ③ 采纳过滤（`READY` 且产物影像已被
 * 任一印面引用者不回）→ ④ 按 `created_at` 倒序 → ④′ **产物影像行存活过滤**（`READY` 但候选行
 * 已不在者**不出清单**，v1.159；行读失败 ⇒ 结构化失败）→ ⑤ 最多 20 行 → ⑥ 回包恰 2 键。
 * @param {object} payload 载荷（封闭一键 `face_id`）
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 * @returns {Promise<object>} 成功恰 2 键（`rows` 每行恰 6 键）/ 失败恰 3 键
 */
async function listEnhanceTasks(payload, identity, context) {
  /* ⓪ 管理员门（既有单点；**第一行**，零读零写地拒）。 */
  const ops = opsModule()
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return listFailure(identityDenial.reason, identityDenial.message)

  /* ① 载荷封闭恰一键（形态 → 未知键 → 缺 / 空键 → 值域）。 */
  if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return listFailure(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零讀取、零寫入。')
  }
  const unknown = Object.keys(payload).filter((key) => LIST_ALLOWED_KEYS.indexOf(key) === -1)
  if (unknown.length > 0) {
    return listFailure(
      REASONS.INVALID_FIELD,
      `載荷含未知欄位：${unknown.join('、')}（AI 修復候選清單入參封閉一鍵：face_id）；本次零讀取、零寫入。`
    )
  }
  if (!Object.prototype.hasOwnProperty.call(payload, 'face_id') || text(payload.face_id) === '') {
    return listFailure(REASONS.MISSING_REQUIRED, '人工智能修復候選清單需要印面編號（face_id）；本次零讀取、零寫入。')
  }
  if (typeof payload.face_id !== 'string') {
    return listFailure(REASONS.INVALID_VALUE, '印面編號（face_id）必須是字符串；本次零讀取、零寫入。')
  }
  const faceId = text(payload.face_id)

  /* ② 读任务行（「集合不存在」⇒ 空集；真存储故障 ⇒ 结构化失败）。 */
  let rows = []
  try {
    rows = await readTaskRowsByFace(faceId)
  } catch (error) {
    return listFailure(REASONS.STORAGE_UNAVAILABLE, `候選任務讀取失敗（權威存儲不可用）；本次零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`)
  }

  /* ③ 采纳过滤（只对 `READY` 且有产物影像的行做引用判定；引用读失败 ⇒ 结构化失败，不放行错结果）。 */
  const productIds = []
  for (const row of rows) {
    if (text(row && row.status) === TASK_STATUS.READY) {
      const productId = text(row && row.product_image_id)
      if (productId !== '' && productIds.indexOf(productId) === -1) productIds.push(productId)
    }
  }
  let adopted = new Set()
  if (productIds.length > 0) {
    try {
      adopted = await adoptedProductIds(productIds)
    } catch (error) {
      return listFailure(REASONS.STORAGE_UNAVAILABLE, `印面引用讀取失敗（權威存儲不可用）⇒ 無法判定採納狀態；本次零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`)
    }
  }

  /* ④ 未采纳过滤 → `created_at` 倒序（并列取 `_id` 字典序大者）→ **产物行存活过滤** → 最多 20 行。 */
  const ordered = rows
    .filter((row) => {
      if (text(row && row.status) !== TASK_STATUS.READY) return true
      const productId = text(row && row.product_image_id)
      return productId === '' || !adopted.has(productId)
    })
    .sort((left, right) => {
      const atLeft = text(left && left.created_at)
      const atRight = text(right && right.created_at)
      if (atLeft !== atRight) return atRight < atLeft ? -1 : 1
      const idLeft = text(left && (left._id !== undefined && left._id !== null ? left._id : left.id))
      const idRight = text(right && (right._id !== undefined && right._id !== null ? right._id : right.id))
      return idRight < idLeft ? -1 : 1
    })

  /* ④′ **产物影像行存活过滤（v1.159）**：`READY` 却**行已不在**（历史遗留被清理）的候选
     不得再出现在清单里 —— 否则用户点开就是「取不到图」。倒序走、满 20 即停 ⇒ 读次数有界
     （≤ 行数、且成功路径通常 0〜20 次）；行读失败 ⇒ 结构化失败（**不吞、不放行错结果**）。 */
  const live = []
  for (const row of ordered) {
    if (live.length >= LIST_MAX_ROWS) break
    const productId = text(row && row.product_image_id)
    if (text(row && row.status) === TASK_STATUS.READY && productId !== '') {
      let hits = null
      try {
        hits = await ops.readRows(ops.COLLECTIONS.images, { id: productId }, { limit: 1 })
      } catch (error) {
        return listFailure(REASONS.STORAGE_UNAVAILABLE, `候選影像行讀取失敗（權威存儲不可用）⇒ 無法判定候選是否仍可用；本次零寫入，可稍後重試。（診斷：${diagnoseOf(error)}）`)
      }
      /* 行不在 ⇒ 死候选，跳过（不补编、不改判其任务状态）。 */
      if (!Array.isArray(hits) || hits.length === 0) continue
    }
    live.push(row)
  }
  const projected = live.map(projectTaskRow)

  /* ⑤ 成功回包恰 2 键。 */
  return { ok: true, rows: projected }
}

/* --------------------------------------------------------------------------- *
  op ④ · 管理员运维两面（`ADMIN_OPS` 薄委派的**实现点**；本文件零第二套门 / 零新集合）
 *   · `probeAiUpstream`            —— 上游 `GET {base}/models` 连通探测：**零扣费、零写库**；
 *   · `repairOrphanEnhanceCharges` —— 孤儿扣费（`ref_id` ＝ `aiet-…` 却无任务行）补退款。
 * --------------------------------------------------------------------------- */

/** 探测载荷（**封闭恰零键** —— 目标 URL / 方法 / 次数一律服务端给定，客户端零入参）。 */
const PROBE_ALLOWED_KEYS = Object.freeze([])
/** 探测回包键面（**恰 5 键**）。 */
const PROBE_REPLY_KEYS = Object.freeze(['ok', 'http_status', 'elapsed_ms', 'error_class', 'base_host'])
/** 探测硬上限 **8 秒**（`withinBudget` ＝ `Promise.race`；到点即回、绝不拖到网关线）。 */
const PROBE_BUDGET_MS = 8000
/** `error_class` 值域（**封闭五值**；`OK` ＝ 2xx 到手）。 */
const PROBE_ERROR_CLASSES = Object.freeze(['OK', 'TIMEOUT', 'DNS', 'CONNECT', 'TLS', 'HTTP'])

/** 孤儿扣费修復载荷（**封闭恰二键**）。 */
const REPAIR_ORPHAN_ALLOWED_KEYS = Object.freeze(['dry_run', 'limit'])
/** `limit` 缺省 / 值域（1〜200）。 */
const REPAIR_ORPHAN_LIMIT_DEFAULT = 50
const REPAIR_ORPHAN_LIMIT_MAX = 200
/** 单次读 `CHARGE` 流水护栏（工程既有「limit ≤ 1000」惯例；超出存量由派单方调大常量分轮处理）。 */
const REPAIR_ORPHAN_SCAN_LIMIT = 1000
/** 孤儿行回包行面（**恰 3 键**；`amount` ＝ `Math.abs(delta)` —— 流水行**没有 `amount` 键**）。 */
const REPAIR_ORPHAN_ROW_KEYS = Object.freeze(['ref_id', 'idem_key', 'amount'])

/** 上游 `base_url` → **只回 host（可带端口）**；解析不了 ⇒ 空串（**零路径、零查询、零凭据**）。 */
function baseHostOf(baseUrl) {
  const raw = text(baseUrl)
  if (raw === '') return ''
  try {
    return new URL(raw).host
  } catch {
    return ''
  }
}

/**
 * 探测失败分类（**纯函数、零 I/O**；五值封闭 `TIMEOUT / TLS / DNS / CONNECT`，`OK` / `HTTP`
 * 由调用方按状态码给）。**零密钥、零完整路径、零响应体** —— 只吃错误对象的 name / code / message。
 * @param {any} error 上游 fetch 抛出的错误（或任何非 Response 的回值）
 * @returns {'TIMEOUT'|'DNS'|'CONNECT'|'TLS'}
 */
function probeErrorClassOf(error) {
  const name = text(error && error.name)
  const code = text(error && (error.code !== undefined && error.code !== null ? error.code : error.errCode))
  const message = text(error && error.message)
  const blob = `${name} ${code} ${message}`
  if (name === 'TimeoutError' || name === 'AbortError' || /ETIMEDOUT|CONNECT_TIMEOUT|timed?[ -]?out|timeout/i.test(blob)) {
    return 'TIMEOUT'
  }
  if (/ERR_TLS|ERR_SSL|EPROTO|CERT_[A-Z_]+|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED|TLS handshake|SSL routines/i.test(blob)) {
    return 'TLS'
  }
  if (/ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|ENODATA|getaddrinfo|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_|network/i.test(blob)) {
    /* `EAI_*` ＝ DNS 解析族；`ECONN*` ＝ 连不上（连通层）⇒ 归 `CONNECT`。 */
    return /ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|ENODATA|getaddrinfo|EAI_/.test(blob) ? 'DNS' : 'CONNECT'
  }
  return 'CONNECT'
}

/** 探测回包（**恰 5 键**；`error_class` 越值一律归 `CONNECT`，不把未知值漏出封闭值域）。 */
function probeReply(ok, httpStatus, elapsedMs, errorClass, baseHost) {
  return {
    ok: ok === true,
    http_status: Number.isInteger(httpStatus) ? httpStatus : 0,
    elapsed_ms: Number.isInteger(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0,
    error_class: PROBE_ERROR_CLASSES.indexOf(errorClass) === -1 ? 'CONNECT' : errorClass,
    base_host: text(baseHost)
  }
}

/**
 * **探测 AI 上游连通**（管理员面；**零扣费、零写库、零入参**）。
 * 顺序：⓪ 管理员门（**第一行**，零读零写地拒）→ ① 载荷封闭**恰零键** → ② 解上游配置
 * （缺 / `base_url` 非法 ⇒ 3 键拒绝面、**不发请求**）→ ③ 一次 `GET {base}/models`
 * （**硬上限 8 秒**：`withinBudget` ＝ `Promise.race` 到点即回，绝不等网关）→ ④ 回包**恰 5 键**
 * `ok / http_status / elapsed_ms / error_class / base_host`。
 * **零明文密钥**（认证头只在服务端内存流转）、**零完整路径**（只回 `host[:port]`）、
 * **零响应体**（不读 `body` / `json`，只看状态码）。
 * @param {object} payload 载荷（封闭恰零键；请传空对象 `{}`）
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 * @returns {Promise<object>} 探测面恰 5 键 / 拒绝面恰 3 键（既有冻结 `reason`）
 */
async function probeAiUpstream(payload, identity, context) {
  /* ⓪ 管理员门（既有单点；**第一行**，零读零写地拒）。 */
  const ops = opsModule()
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ① 载荷封闭恰零键（未知键 ⇒ `INVALID_FIELD`；缺 / 非对象 ⇒ `MISSING_REQUIRED`）。 */
  if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload；探測入參封閉恰零鍵，請傳空物件）；本次零請求、零扣費、零寫入。')
  }
  const unknown = Object.keys(payload).filter((key) => PROBE_ALLOWED_KEYS.indexOf(key) === -1)
  if (unknown.length > 0) {
    return deny(
      REASONS.INVALID_FIELD,
      `載荷含未知欄位：${unknown.join('、')}（AI 上游連通探測入參封閉恰零鍵；目標、方法、次數一律由服務端給定）；本次零請求、零扣費、零寫入。`
    )
  }
  /* ② 解上游配置（缺 ⇒ 既有 `reason`；`base_url` 缺 / 非法 ⇒ `CONFIG_MISSING`；两者都**不发请求**）。 */
  const aiUpstream = require('./aiUpstream.js')
  const upstream = await aiUpstream.resolveUpstreamSecret()
  if (!upstream || upstream.ok === false) {
    return deny((upstream && upstream.reason) || REASONS.CONFIG_MISSING, `${(upstream && upstream.message) || 'AI 上游未配置'}；本次零請求、零扣費、零寫入。`)
  }
  const baseUrl = text(upstream.base_url)
  const baseHost = baseHostOf(baseUrl)
  if (baseUrl === '' || baseHost === '') {
    return deny(REASONS.CONFIG_MISSING, 'AI 上游 base_url 缺失或不是合法 URL ⇒ 無從探測；本次零請求、零扣費、零寫入。')
  }
  /* ③ 一次 `GET {base}/models`（**硬上限 8 秒**；到点即回、不等响应、不读响应体）。 */
  const startedAt = Date.now()
  const deadlineAt = startedAt + PROBE_BUDGET_MS
  const url = `${baseUrl.replace(/\/+$/, '')}/models`
  let outcome = null
  try {
    const fetchImpl = resolveFetch()
    outcome = await withinBudget(
      fetchImpl(url, { method: 'GET', headers: authHeadersOf(upstream), signal: AbortSignal.timeout(PROBE_BUDGET_MS) }),
      deadlineAt
    )
  } catch (error) {
    outcome = error
  }
  const elapsedMs = Math.max(0, Date.now() - startedAt)
  /* ④ 到点 ⇒ `TIMEOUT`（零状态码）；有状态码 ⇒ `OK`（2xx）/ `HTTP`（非 2xx）；抛错 ⇒ 五值分类。 */
  if (outcome === BUDGET_EXPIRED) return probeReply(false, 0, elapsedMs, 'TIMEOUT', baseHost)
  const status = outcome && typeof outcome.status === 'number' ? Number(outcome.status) : null
  if (status === null) return probeReply(false, 0, elapsedMs, probeErrorClassOf(outcome), baseHost)
  const ok = status >= 200 && status < 300
  return probeReply(ok, status, elapsedMs, ok ? 'OK' : 'HTTP', baseHost)
}

/** 孤儿行投影（**恰 3 键**；`amount` ＝ `Math.abs(delta)` —— 流水行本身没有 `amount` 键）。 */
function projectOrphanChargeRow(row) {
  return {
    ref_id: text(row && row.ref_id),
    idem_key: text(row && row.idem_key),
    amount: Math.abs(Number(row && row.delta))
  }
}

/**
 * **补退孤儿扣费**（管理员面；`kind='CHARGE'` 且 `ref_id` 以 `aiet-` 开头的流水中：
 * `xiai_ai_enhance_tasks` **无该 `_id` 行** 且 该 `idem_key` **无 `REFUND` 流水** ⇒ 补退款）。
 * 顺序：⓪ 管理员门（**第一行**，零读零写地拒）→ ① 载荷封闭**恰二键**
 * `dry_run`（布林，**缺省 `true` ＝ 只读预览**）／ `limit`（1〜200 整数，**缺省 50**）
 * → ② 只读扫描（「集合不存在」按既有判据降级空集；真存储故障 ⇒ 结构化失败、不伪装）
 * → ③ 逐行判定（**有任务行 ⇒ 不选**；**已有 `REFUND` ⇒ 不选**；`delta` 非整数 ⇒ 不选 —— 不猜金额）
 * → ④ `dry_run:true` ⇒ **零写入**、回**恰 4 键** `ok / scanned / eligible / rows`；
 *    `dry_run:false` ⇒ 逐行 `ledger.refundPoints`（幂等键 ＝ 原 `idem_key` ＋ `-refund`、
 *    **必带 `ref_id`**）⇒ 回**恰 5 键** `ok / scanned / written / rows / failed`
 *    （`ok === (failed === 0)`；同键重放回 `idempotent:true` ⇒ **不计 `written` ⇒ 重跑 `written=0`**）。
 * **非 `aiet-` 前缀的流水一律不读不写**；`rows` 元素恒**恰 3 键** `ref_id / idem_key / amount`
 * 且条数 ≤ `limit`（`eligible` 仍报真实孤儿总数）；`reason` **零新增**、**零 `plan`**、**零新集合**。
 * @param {object} payload 载荷（封闭二键 `dry_run` / `limit`）
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 * @returns {Promise<object>} dry_run 恰 4 键 / 真写恰 5 键 / 拒绝面恰 3 键
 */
async function repairOrphanEnhanceCharges(payload, identity, context) {
  /* ⓪ 管理员门（既有单点；**第一行**，零读零写地拒）。 */
  const ops = opsModule()
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ① 载荷封闭恰二键（形态 → 未知键 → 值域；全部早于任何读写）。 */
  if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
  }
  const unknown = Object.keys(payload).filter((key) => REPAIR_ORPHAN_ALLOWED_KEYS.indexOf(key) === -1)
  if (unknown.length > 0) {
    return deny(
      REASONS.INVALID_FIELD,
      `載荷含未知欄位：${unknown.join('、')}（AI 修復孤兒扣費補退入參封閉二鍵：dry_run / limit）；本次零寫入。`
    )
  }
  const dryRun = payload.dry_run === undefined ? true : payload.dry_run
  if (typeof dryRun !== 'boolean') {
    return deny(REASONS.INVALID_VALUE, 'dry_run 必須是布林值（缺省 true ＝ 只讀預覽）；本次零寫入。')
  }
  const limit = payload.limit === undefined ? REPAIR_ORPHAN_LIMIT_DEFAULT : payload.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > REPAIR_ORPHAN_LIMIT_MAX) {
    return deny(REASONS.INVALID_VALUE, `limit 必須是 1〜${REPAIR_ORPHAN_LIMIT_MAX} 之間的整數（缺省 ${REPAIR_ORPHAN_LIMIT_DEFAULT}）；本次零寫入。`)
  }
  /* ② 只读扫描 `CHARGE` 流水（「集合不存在」⇒ 空集；其余错误原样上抛为结构化失败）。 */
  const flowCollection = ops.ledger.LEDGER_COLLECTIONS.flow
  let chargeRows = []
  try {
    chargeRows = await ops.readRows(flowCollection, { kind: ops.ledger.FLOW_KINDS.CHARGE }, { limit: REPAIR_ORPHAN_SCAN_LIMIT })
  } catch (error) {
    if (!isCollectionNotExistError(error)) {
      return deny(REASONS.STORAGE_UNAVAILABLE, `積分流水讀取失敗（權威存儲不可用）；本次零寫入。（診斷：${diagnoseOf(error)}）`)
    }
    chargeRows = []
  }
  /* **范围收窄（先过滤再判定）**：`kind='CHARGE'` ∧ `ref_id` 以 `aiet-` 开头 —— 其余流水零接触。 */
  const scoped = (Array.isArray(chargeRows) ? chargeRows : []).filter(
    (row) => text(row && row.ref_id).indexOf(TASK_ID_PREFIX) === 0
  )
  /* ③ 逐行判定（有任务行 / 已有退款 / 金额不实 ⇒ 一律不选）。 */
  const eligible = []
  for (const row of scoped) {
    const refId = text(row.ref_id)
    const idemKey = text(row.idem_key)
    const delta = Number(row.delta)
    if (idemKey === '' || !Number.isInteger(delta) || delta === 0) continue
    const taskRow = await readTaskRow(refId)
    if (taskRow) continue /* 有任务行 ⇒ 不是孤儿（负对照：有行不选）。 */
    let refunds = []
    try {
      refunds = await ops.readRows(flowCollection, { idem_key: `${idemKey}${REFUND_IDEM_SUFFIX}` }, { limit: 1 })
    } catch (error) {
      if (!isCollectionNotExistError(error)) {
        return deny(REASONS.STORAGE_UNAVAILABLE, `積分流水讀取失敗（權威存儲不可用）；本次零寫入。（診斷：${diagnoseOf(error)}）`)
      }
      refunds = []
    }
    if (Array.isArray(refunds) && refunds.length > 0) continue /* 已有 `REFUND` ⇒ 不重复退。 */
    eligible.push({ row, refId, idemKey, amount: Math.abs(delta) })
  }
  /* ④a `dry_run` ⇒ **零写入**、恰 4 键（`rows` ≤ `limit`、`eligible` 报真实总数）。 */
  if (dryRun) {
    return {
      ok: true,
      scanned: scoped.length,
      eligible: eligible.length,
      rows: eligible.slice(0, limit).map((item) => projectOrphanChargeRow({ ref_id: item.refId, idem_key: item.idemKey, delta: item.row.delta }))
    }
  }
  /* ④b 真写：逐行补退款（幂等键 ＝ 原 `idem_key` ＋ `-refund`、`ref_id` 必带）⇒ 恰 5 键。 */
  const rows = []
  let written = 0
  let failed = 0
  for (const item of eligible.slice(0, limit)) {
    try {
      const refunded = await ops.ledger.refundPoints({
        uid: text(item.row.uid),
        amount: item.amount,
        kind: ops.ledger.FLOW_KINDS.REFUND,
        ref_type: text(item.row.ref_type) || aiEnhance.REF_TYPE_AI_IMAGE,
        ref_id: item.refId,
        idem_key: `${item.idemKey}${REFUND_IDEM_SUFFIX}`
      })
      /* 同键重放 ⇒ 账本回 `idempotent:true` ⇒ **本轮零新写**（重跑 `written=0`）。 */
      if (!refunded || refunded.ok !== true) {
        failed += 1
        continue
      }
      if (refunded.idempotent === true) continue
      written += 1
      rows.push({ ref_id: item.refId, idem_key: item.idemKey, amount: item.amount })
    } catch {
      /* 单行退款失败 ⇒ 如实计 `failed`（不中断整批、不吞成成功）。 */
      failed += 1
    }
  }
  return { ok: failed === 0, scanned: scoped.length, written, rows, failed }
}

module.exports = {
  AI_ENHANCE_SUBMIT_OP,
  AI_ENHANCE_STATUS_OP,
  AI_ENHANCE_LIST_OP,
  AI_ENHANCE_TASKS_COLLECTION,
  AI_ENHANCE_COST,
  TASK_ID_PREFIX,
  TASK_STATUS,
  TASK_DEADLINE_MS,
  REQUEST_ID_PATTERN,
  SUBMIT_ALLOWED_KEYS,
  SUBMIT_REQUIRED_KEYS,
  STATUS_ALLOWED_KEYS,
  LIST_ALLOWED_KEYS,
  SUBMIT_SUCCESS_KEYS,
  SUBMIT_FAILURE_KEYS,
  STATUS_RUNNING_KEYS,
  STATUS_READY_KEYS,
  STATUS_FAILED_KEYS,
  LIST_SUCCESS_KEYS,
  LIST_FAILURE_KEYS,
  LIST_ROW_KEYS,
  SUBMIT_POST_BUDGET_MS,
  SUBMIT_SEGMENT_BUDGET_MS,
  SUBMIT_CLEANUP_GRACE_MS,
  CHARGE_STATE,
  STATUS_QUERY_BUDGET_MS,
  STATUS_DOWNLOAD_BUDGET_MS,
  STATUS_INGEST_BUDGET_MS,
  STATUS_ROUND_BUDGET_MS,
  LIST_MAX_ROWS,
  /* **管理员运维两面（本单新增）**：键面 / 值域 / 预算常量 ＋ 实现点（供离线自检直接断言）。 */
  PROBE_ALLOWED_KEYS,
  PROBE_REPLY_KEYS,
  PROBE_BUDGET_MS,
  PROBE_ERROR_CLASSES,
  REPAIR_ORPHAN_ALLOWED_KEYS,
  REPAIR_ORPHAN_LIMIT_DEFAULT,
  REPAIR_ORPHAN_LIMIT_MAX,
  REPAIR_ORPHAN_ROW_KEYS,
  chargeStateOf,
  setTaskFetchProvider,
  taskFetchInjected,
  taskIdOf,
  projectTaskRow,
  /* **入册段实现点（本单 · 供离线自检直接断言 book_id 继承与段内预算接线）**：
     生产仍只经 `submitEnhanceTask` ⑦b / `statusEnhanceTask` ⑥c 两处调用。 */
  registerProductImage,
  submitEnhanceTask,
  statusEnhanceTask,
  listEnhanceTasks,
  probeAiUpstream,
  repairOrphanEnhanceCharges
}
