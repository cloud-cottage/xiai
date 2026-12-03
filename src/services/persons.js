/**
 * 玺爱 · 印人（person）服务（person-model-draft-v0.1 §2 / §3 / §4.3）
 * ----------------------------------------------------------------------------
 * 归属 ＝ **玺爱 canonical 唯一真源**。本服务是**印人提案**的提交 / 采纳 / 驳回 / 查询入口，
 * 以及正式印人的**只读**检索面（供印面「作者」选人控件取用）。
 *
 * 硬口径（逐条）：
 *   · **正式印人只经采纳路径产生**（`reviewPersonProposal(..., 'ACCEPTED')` 的幂等生成）；
 *     **不开放任何直写入口**（含管理员直写 ⇒ `FORBIDDEN` ＋ 零写入）。
 *     【**本单追加注**（只收窄读法、不改上句）】上句指**本机 / 数据层**的裸直写；
 *     **印人信息補充 / 編輯**是**服务端权威**的管理员写面（op `updatePerson` 在
 *     `xiai-admin-token` 的 `OPS`，载荷封闭键面 ＋ 值域门 ＋ 服务端身份门全在写之前），
 *     客户端唯一入口是本文件的 `updatePersonInfo`（经 `admin.js::adminWriteGate`），
 *     **本机仍无任何裸直写**（`personDirectWriteDenial` 逐字不变）。
 *   · **提交 ＝ 任何登录用户**；**采纳 / 驳回 ＝ 管理员**（`role === 'admin'`）。
 *   · 状态机三态**单向、终态不回退**（`PENDING` / `ACCEPTED` / `REJECTED`）。
 *   · **防重键**（§3）：同 `(target_person_id, 姓名, 生卒, cbdb_id)` **只允许一人提交**；
 *     重复 ⇒ 结构化拒绝 `{ok:false, reason:'DUPLICATE_VALUE'}` ＋ **零写入**。
 *   · **零新增 reason 字面值**：一律沿用既有冻结表字面值
 *     （`FORBIDDEN` / `MISSING_REQUIRED` / `INVALID_VALUE` / `NOT_FOUND` / `DUPLICATE_VALUE` /
 *     `ALREADY_REVIEWED`）。
 *   · **显示名（单点）**：`display_name` **派生不落盘** —— 只读面用数据层单点
 *     `db.personDisplayName` / `db.resolveAuthorName`，**本服务不另立第二套名表**。
 *   · **编号**：正式号 `PR` ＋ 9 位零填充，**发放权只属服务端**（`seed.js::formatPersonCode`
 *     只定义形态、不定义发放者）。**前端不得再发正式号**（本单硬口径，见下方
 *     「正式印人编号的发放权只属于服务端」一节）：本机镜像里的暂存行一律 `tmp-` 临时 id。
 *
 * **写面接线（本单）**：
 *   · 两个写 op（`submitPersonProposal` / `reviewPersonProposal`）**已经 `userWriteGate` 接到既有
 *     云函数通道**（与 `corrections.submitCorrection` / `corrections.review` **同一通道**：含令牌自愈 /
 *     `dev`·離線 與 雲端 两形态 / 失败零写入 / 本机镜像回写）。云端命中：
 *     `submitPersonProposal` ∈ `xiai-user-token` 的 `OPS`；`reviewPersonProposal` ∈ 同函数 `ADMIN_OPS`
 *     （登录令牌 ＋ 手机号白名单）。两 `index.js` 皆为 `hasOwnProperty` 动态派发 ⇒ **未动云函数**。
 *   · **未覆盖（如实登记）**：**两集合尚待人工新建**（云控制台动作）⇒ **云端落库路径不可达**；
 *     故云端形态的端到端验证**当前不可验**（依赖未建集合 / 未部署）。本机（dev / 離線）形态可验。
 */

import { ADMIN_LABEL } from '../data/roleLabels.js'
import { currentUser } from '../data/session.js'
import {
  listPersonRows,
  savePersonRows,
  listPersonProposalRows,
  savePersonProposalRows,
  personById,
  personDisplayName,
  /* **批 2 前置（v1.54）**：外部批量导入行的读 / 写 ＋ 幂等键 ＋ 单写者门。 */
  listPersonImportRows,
  savePersonImportRows,
  personBySourceId,
  personImportBySourceId,
  personDirectWriteDenial
} from '../data/db.js'
import { PERSON_PROPOSAL_STATUS, emptyPersonFields, PERSON_IMPORT_STATUS, PERSON_IMPORT_ID_PREFIX, emptyPersonImportPayload } from '../data/seed.js'
/* **登录令牌写面门（同一通道）**：与 `corrections.js` / `endorsements.js` / `admin.js` 的写 op
   一律经 `userWriteGate` —— 先保证有一枚可携带的令牌（必要时静默补签），再过云端门
   （`xiai-user-token` 的 `verify`）。**身份由服务端从令牌派生**，载荷里的身份类键由服务端拒。 */
import { userWriteGate } from './userWrite.js'
/* **管理员直写通道（本单）**：印人信息補充 / 編輯的 op `updatePerson` 注册在 `xiai-admin-token`
   ⇒ 只能走 `admin.js` 的**管理员令牌写面门**（该通道在服务层的**唯一出口**）。
   **不自建第二条通道**：本文件不直接 import `token.js` / 不直调云函数。 */
import { adminWriteGate, isAdminSession } from './admin.js'
/* **人物属性读面（CARD 主库）**：姓名 / 字 / 號 / 齋號 / 別署齋號 / 別號 / 朝代 / CBDB 的
   **主存储已是 CARD**，本地 `xiai_persons` 降为 fallback ⇒ 本服务的只读检索面一律先经此合并。 */
import * as personCards from './personCards.js'
/* 別號 token 拆分（检索面口径真源；纯函数、零副作用）—— 不在此另写第二套拆法。 */
import { biehaoTokensOf } from './personSearch.js'
import { cloudBaseConfigured, cloudBaseStatus } from '../data/cloudbase.js'
/* **E-4/E-5（阶段乙｜2026-10-12）**：写面形态真源（`local-dev` ⇒ 本机面 ＝ 本机权威；
   `cloud` ⇒ 只认服务端回包）。**不自造第二套判据**。 */
import { WRITE_FACE_MODES } from '../data/writeFaceMode.js'

/** 印人提案三态（转发真源 `seed.js::PERSON_PROPOSAL_STATUS`；单向、终态不回退）。 */
export const PERSON_STATUS = PERSON_PROPOSAL_STATUS

/** 提案单号上限（服务层本地护栏；与既有勘误口径同规格）。 */
export const MAX_PROPOSAL_ID_LENGTH = 128

/** 驳回理由上限（与勘误同值 200 字）。 */
export const MAX_REVIEW_NOTE_LENGTH = 200

function nowIso() {
  return new Date().toISOString()
}

function makeProposalId() {
  return `pp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 归一为字符串数组（去空、保序；非数组 ⇒ `[]`）。 */
function toArray(value) {
  if (Array.isArray(value)) return value.map((item) => String(item === null || item === undefined ? '' : item).trim()).filter((item) => item !== '')
  if (typeof value === 'string') return value.split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean)
  return []
}

/** 归一为「整数或 null」：非数 / 空 ⇒ `null`（「不详」＝空，**不设特值**）。 */
function toIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? Math.round(num) : null
}

/** 提案状态归一（旧 / 缺值 ⇒ `PENDING`）。 */
function normalizeProposalStatus(status) {
  const text = String(status || '').trim()
  if (text === PERSON_PROPOSAL_STATUS.ACCEPTED || text === PERSON_PROPOSAL_STATUS.REJECTED) return text
  return PERSON_PROPOSAL_STATUS.PENDING
}

/** 审核决定归一：`ACCEPTED` / `REJECTED` 之外 ⇒ `''`（非法，调用方结构化拒绝）。 */
function normalizeDecision(decision) {
  const text = String(decision === null || decision === undefined ? '' : decision).trim()
  return text === PERSON_PROPOSAL_STATUS.ACCEPTED || text === PERSON_PROPOSAL_STATUS.REJECTED ? text : ''
}

/* ============================================================================
   **正式印人编号的发放权只属于服务端**（本单硬口径）
   ----------------------------------------------------------------------------
   真因（线上实據）：提案采纳 / 导入采纳的**本机镜像**路径曾用 `db.nextPersonCode()`
   **在前端自己发正式号**（`PR` ＋ 9 位）。发出来的行只活在本地镜像里、云端 `xiai_persons`
   根本没有这行 ⇒ 上传印章时选择器把它列出来、用户一选 ⇒ 载荷带一个**云端不存在**的
   `author_person_id` ⇒ 服务端作者引用门拒（症状：「作者（印人）引用不存在（author_person_id：
   PR000000571）」）。Phase 3 之后本地只剩指针行、不再有属性兜底 ⇒ 该问题必现。

   现口径（两条，不得破）：
     ① 前端**不再生产**正式 `PR` 号 —— 本地暂存行一律用 `tmp-` 前缀的**临时 id**；
     ② **临时 id 不得进入任何引用字段**（`author_person_id` / `card_id` / `face.author` …）
        —— 数据层 `db.personReferenceDenial` 对 `tmp-` 开头的引用**结构化拒绝**，选择器
        （`referablePersons`）也不列出这类行。
   正式号的两个来源：① 云端采纳（`reviewPersonProposal` / `reviewPersonImport` 服务端发号）；
   ② 上传印章时提交**九位 CARD id**（服务端 `createSealUpload` 自动建指针行并发正式号）。
   ============================================================================ */

/** 本地暂存印人行 id 前缀（**临时 id，永不可引用**）。 */
export const TEMP_PERSON_ID_PREFIX = 'tmp-'

/** 正式印人编号形态（`PR` ＋ 9 位）。 */
const FORMAL_PERSON_ID_PATTERN = /^PR\d{9}$/

/** CARD 人物编号形态（九位数字；`card_persons.person_id`）。 */
const CARD_PERSON_ID_PATTERN = /^\d{9}$/

/**
 * 下一个**本地暂存 id**（`tmp-` 前缀）：仅用于「本机镜像里先把行摆出来」的显示用途，
 * **不是正式编号**、**不得进入任何引用字段**（见上注）。
 * @param {Array<object>} rows 既有印人行（含已暂存行）
 * @returns {string}
 */
function nextTempPersonId(rows) {
  const list = Array.isArray(rows) ? rows : []
  const taken = new Set(list.map((row) => String((row && row.id) || '')))
  let index = 1
  while (taken.has(`${TEMP_PERSON_ID_PREFIX}${String(index).padStart(6, '0')}`)) index += 1
  return `${TEMP_PERSON_ID_PREFIX}${String(index).padStart(6, '0')}`
}

/**
 * **可引用的印人行**（上传弹窗选择器唯一判据；本服务单点，视图不得再写第二份）。
 *
 * 可引用的三条件（**逐条必要**）：
 *   ① `id` 非空且**不是** `tmp-*` 临时 id；
 *   ② 有 `card_id`（CARD 已收錄）⇒ 服务端 `createSealUpload` 能按九位号核到人；或
 *   ③ `id` 是 `PR` ＋ 9 位**且该行来自云快照**（行上带云文档键 `_id`）⇒ 云端 `xiai_persons`
 *      确有这行；本地自造的号（旧 `nextPersonCode` 路径）**没有 `_id`** ⇒ 被滤掉。
 * @param {object} row 本机印人行（thin / 合并后均可）
 * @returns {boolean}
 */
export function isReferablePersonRow(row) {
  const id = String((row && row.id) || (row && row.code) || '').trim()
  if (!id) return false
  if (id.indexOf(TEMP_PERSON_ID_PREFIX) === 0) return false
  if (String((row && row.card_id) || '').trim()) return true
  if (!FORMAL_PERSON_ID_PATTERN.test(id)) return false
  /* 云快照行判据：CloudBase 文档恒带 `_id`，本地自造行不带。 */
  return String((row && row._id) || '').trim() !== ''
}

/** 开发期提示只打一次（生产构建 `DEV === false` ⇒ 一行不打、零 UI）。 */
let referableWarned = false

/** 是否开发构建（`vite dev` / 测试进程里的 `import.meta.env` 可能缺位 ⇒ 全程可选链）。 */
function isDevBuild() {
  try {
    return Boolean(import.meta && import.meta.env && import.meta.env.DEV === true)
  } catch (error) {
    return false
  }
}

/**
 * **可引用的印人候选**（上传印章 / 作者选择器读面）：`listPersons()` 的行集经
 * `isReferablePersonRow` 收敛。被滤掉的行数 > 0 时**开发期 `console.warn` 一次**
 * （生产不弹 UI、不打断流程）—— 那是「前端曾在本地造号」的残留证据，供排查取证。
 * @returns {Array<object>}
 */
export function referablePersons() {
  const rows = listPersons()
  const kept = rows.filter((row) => isReferablePersonRow(row))
  const dropped = rows.length - kept.length
  if (dropped > 0 && !referableWarned && isDevBuild()) {
    referableWarned = true
    console.warn(
      `[xiai:persons] 印人候選已收斂：${dropped} 行不可引用（無 card_id 且非雲快照行 / tmp- 臨時行）已過濾；` +
        `可選 ${kept.length} 位。`
    )
  }
  return kept
}

/** 该引用是否**九位 CARD 编号**（上传印章可直接引用；服务端自动建指针行）。 */
export function isCardPersonId(value) {
  return CARD_PERSON_ID_PATTERN.test(String(value === null || value === undefined ? '' : value).trim())
}

/* ============================================================================
   **详情页读取 / 导航面（本单）**：`tmp-` 暂存编号 ⇒ 正式编号解析
   ----------------------------------------------------------------------------
   病根（线上实据）：详情页 `wantedCode` 直接取路由 `code` ⇒ 用户从本机镜像的暂存行
   链接进来 ⇒ URL 停在 `/persons/tmp-000002`（云端 `xiai_persons` 没有这行）⇒ 页面照常
   渲染、还给出管理员编辑入口 ⇒ 一保存就撞服务端 `updatePerson` 的存在性门
   （「未找到該印人（person_id）：tmp-000002；本次零寫入。」—— 那是**正确的拒绝**，
   服务端一字不改）。口径（三条）：
     ① `tmp-` 编号 ⇒ **先走既有读取面** `listPersons()`（云模式 ＝ 云端快照 ∪ 本机同
        `_id` 覆盖；**零新网络请求**）找同行：`proposal_id` 完全相等**优先**，次之
        `card_id` 完全相等 ⇒ 命中正式 `code` ⇒ `router.replace`（**替换而非 push**，
        不留一条指向 `tmp-` 的坏历史）；
     ② 解析不到 ⇒ **不回跳、不报错**，详情页给诚实提示（`data-person-temp-row`），
        且渲染门关掉（编辑入口零渲染）；
     ③ 正式 `PR…` 编号 ⇒ **一个字不改**（不触发任何解析、不读行集）。
   ============================================================================ */

/** 归一为去空白字符串（`null` / `undefined` ⇒ `''`）。 */
function textValue(value) {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 行上的印人编号（`code` 优先，退 `id`，再退 `_id` —— 与详情页 `codeOf` 同口径）。 */
function personRowCode(row) {
  if (!row || typeof row !== 'object') return ''
  return textValue(row.code) || textValue(row.id) || textValue(row._id)
}

/**
 * **`tmp-` 暂存编号判定**（本单；前缀单点 ＝ 既有 `TEMP_PERSON_ID_PREFIX`，
 * **不新造第二套前缀字面**）：本机镜像的暂存行编号不是正式印人编号，
 * 不得作为 `person_id` 送出、不得据此渲染编辑入口。
 * @param {string|null|undefined} code
 * @returns {boolean}
 */
export function isTempPersonCode(code) {
  return textValue(code).indexOf(TEMP_PERSON_ID_PREFIX) === 0
}

/**
 * 解析 `tmp-` 暂存编号对应的**正式印人编号**（纯函数、假数据可测、**零网络**）。
 *
 * 优先级（**机械可判**）：① 源行 `proposal_id` 完全相等 ⇒ 取该行编号；
 * ② 源行无 `proposal_id`（或 ① 未命中）⇒ `card_id` 完全相等；③ 皆未命中 ⇒ `null`。
 * **不编造**：源行不在行集里 / 只命中 `tmp-` 行 / 两键皆空或皆不中 ⇒ 一律 `null`；
 * 正式编号入参 ⇒ **不解析**（直接 `null`，连行集都不读）。
 * @param {string} tempCode 路由上的编号
 * @param {Array<object>} [rows] 行集（缺省 ⇒ 全量行集 `listAllPersonRows()`，**未走去重**）
 * @returns {string|null} 正式编号；解析不到 ⇒ `null`
 */
export function resolveFormalPersonCode(tempCode, rows) {
  const code = textValue(tempCode)
  if (!isTempPersonCode(code)) return null
  /* **缺省行集 ＝ 全量（未去重）行集**：名録读面 `listPersons()` 已滤掉被正式行遮蔽的
     `tmp-` 行（本单去重），但深链 `/persons/tmp-…` 仍须看见暂存行本身 —— 否则解析不到
     源行 ⇒ 上一单的 `router.replace` 会失效。解析**逻辑**（proposal 优先 / card 次之 /
     皆无 ⇒ `null`）一字未改。 */
  const list = Array.isArray(rows) ? rows : listAllPersonRows()
  const source = list.find((row) => personRowCode(row) === code)
  if (!source) return null
  const proposalId = textValue(source.proposal_id)
  const cardId = textValue(source.card_id)
  /* 候选 ＝ **非临时、非自身**的行（解析目标恒为正式编号，绝不跳回另一个 `tmp-`）。 */
  const candidates = list.filter((row) => {
    const hit = personRowCode(row)
    return hit !== '' && hit !== code && !isTempPersonCode(hit)
  })
  if (proposalId) {
    const hit = candidates.find((row) => textValue(row.proposal_id) === proposalId)
    if (hit) return personRowCode(hit)
  }
  if (cardId) {
    const hit = candidates.find((row) => textValue(row.card_id) === cardId)
    if (hit) return personRowCode(hit)
  }
  return null
}

/**
 * **详情页 `tmp-` 编号解析 ＋ `router.replace`**（`router` **注入** ⇒ 离线自检可断言
 * 调用次数与参数；解析失败 ⇒ `replace` **0 次**，不回跳、不报错）。
 * 解析成功 ⇒ `replace({ name:'personDetail', params:{ code: 正式编号 } })` 恰 1 次。
 * @param {string} tempCode 路由上的编号
 * @param {{router?:{replace:Function}, rows?:Array<object>}} [options]
 * @returns {Promise<{temp:boolean, code:string, formal:string|null, redirected:boolean}>}
 */
export async function resolveTempPersonCode(tempCode, options = {}) {
  const code = textValue(tempCode)
  if (!isTempPersonCode(code)) return { temp: false, code, formal: null, redirected: false }
  const formal = resolveFormalPersonCode(code, options && options.rows)
  if (!formal) return { temp: true, code, formal: null, redirected: false }
  const router = options && options.router
  if (!router || typeof router.replace !== 'function') return { temp: true, code, formal, redirected: false }
  await router.replace({ name: 'personDetail', params: { code: formal } })
  return { temp: true, code, formal, redirected: true }
}

/**
 * **防重键（§3）**：`(target_person_id, 姓名, 生卒, cbdb_id)` 的确定性拼接。
 * 「姓名」取 `family_name + given_name`（与显示名派生同源，但**不落第二份显示名** —— 本键只是
 * 去重标识，不是展示名）。
 * @returns {string}
 */
export function personProposalDedupeKey({ targetPersonId = null, familyName = '', givenName = '', birthYear = null, deathYear = null, cbdbId = '' } = {}) {
  const target = targetPersonId === null || targetPersonId === undefined ? '' : String(targetPersonId).trim()
  const name = `${String(familyName || '').trim()}${String(givenName || '').trim()}`
  const birth = birthYear === null || birthYear === undefined ? '' : String(birthYear)
  const death = deathYear === null || deathYear === undefined ? '' : String(deathYear)
  return [target, name, birth, death, String(cbdbId || '').trim()].join('|')
}

/* ------------------------------ 只读检索面 ------------------------------ */

/**
 * **CARD 属性覆盖后的行**（读面单点）：本地 thin 行 ＋ `personCards.personAttributesOf(row)` 覆盖。
 *
 * 口径：**有 CARD 值就用 CARD 值**（逐字段非空优先），CARD 缺席才回落本地属性字段 ——
 * 这样「本地属性字段被置空」时全站仍显示正确（Phase 3 闸门判据）。
 * `?cardsOnly=1`（仅调试用，规范待登记）时 CARD 缺席 ⇒ **清空属性字段**（宁可不显示也不回退），
 * 否则该闸门无法暴露「仍在偷读本地字段」的遗漏面。
 * @param {object} row 本地印人行（thin）
 * @returns {object} 覆盖后的新行（**不改写入参**）
 */
function rowWithCardAttributes(row) {
  if (!row || typeof row !== 'object') return row
  const attrs = personCards.personAttributesOf(row)
  const merged = { ...row }
  if (!attrs) {
    if (!personCards.cardsOnlyMode()) return merged
    /* 调试闸门：CARD 缺席 ⇒ 属性字段一律清空（九位号 / CARD 快照未就绪时暴露遗漏依赖）。 */
    merged.family_name = ''
    merged.given_name = ''
    /* **通称 / 享名（2026-12-03）**：与其余属性字段同门 —— CARD 缺席 ⇒ 清空。 */
    merged.renowned_name = ''
    merged.courtesy_name = ''
    merged.art_name = ''
    merged.zhaihao = ''
    merged.cbdb_id = ''
    merged.biehao_text = ''
    merged.zhaihao_alts = []
    merged.birth_year = null
    merged.mature_year = null
    return merged
  }
  merged.family_name = attrs.family_name
  merged.given_name = attrs.given_name
  /* **通称 / 享名（2026-12-03）**：本地行零该键 ⇒ 必须在此显式搬运，否则名录行永远读不到
     （CARD 索引行带值 ⇒ 原样上行；索引行缺键 ⇒ `attributesOfCardRow` 已归一成空串）。 */
  merged.renowned_name = attrs.renowned_name
  merged.courtesy_name = attrs.courtesy_name
  merged.art_name = attrs.art_name
  merged.zhaihao = attrs.zhaihao
  merged.cbdb_id = attrs.cbdb_id
  merged.biehao_text = attrs.biehao_text
  merged.zhaihao_alts = attrs.zhaihao_alts
  /* **年份（S4-B 补）**：本地属性退场后，名录分期徽标 / 「分期 N 個」/ 朝代筛选器全依赖
     这两键 —— 此前它们来自本地行，不在此处搬运就会整体归零（实测 2026-12-03）。 */
  merged.birth_year = attrs.birth_year
  merged.mature_year = attrs.mature_year
  /* `name_full` 是旧检索面字段：用 CARD 合并名喂它（缺名 ⇒ 保留本地值，不落空）。 */
  if (attrs.name) merged.name_full = attrs.name
  return merged
}

/* ============================================================================
   **名録去重（本单）**：被正式行遮蔽的 `tmp-` 暂存行不再单列一条
   ----------------------------------------------------------------------------病根（线上实据）：本机镜像里同一位印人同时存在**云端正式行**（`PR000000571`，
   `card_id` `100000574`、`proposal_id` `pp-mwh3srta-2uidjx`）与**前端暂存行**
   （`tmp-000002`，同键同人）⇒ 名録 `/persons` 把两行各列一条，搜「刘垚」命中 **2 条**、
   点进去却是同一位。
   口径（三条，不得破）：
     ① 遮蔽判定**单点** `isShadowedTempRow`：只对 `tmp-` 行生效；`proposal_id` **完全相等**
        优先，次之 `card_id` **完全相等** ⇒ 被遮蔽；两键皆空 / 只与另一条 `tmp-` 行相同 /
        云端确无对应正式行 ⇒ **不遮蔽（保留）**；
     ② **正式行之间不去重**（即使 `card_id` 相同）；**未成对的 `tmp-` 行必须保留**（那是
        尚未采纳的草稿，删了用户就找不到了）；
     ③ 只收窄**名録读面** `listPersons()` ⇒ 搜索命中数与「收錄 N 位」计数**同源**去重、
        顺序不变（`filter` 保序）；详情页 `tmp-` 深链解析读**全量行集** `listAllPersonRows()`
        （逻辑一字未改），`personReferenceDenial` / 写面 / 服务端**零触碰**。
   ============================================================================ */

/**
 * **`tmp-` 暂存行遮蔽判定**（去重单点；纯函数、假行集可测、**零网络**）。
 *
 * 与详情页解析 `resolveFormalPersonCode` **同一优先级**：① `proposal_id` 非空且与某条
 * **非 `tmp-` 行**完全相等 ⇒ 遮蔽；否则 ② `card_id` 非空且与某条非 `tmp-` 行完全相等 ⇒
 * 遮蔽；否则 ③ **不遮蔽**（两键皆空 / 只与另一条 `tmp-` 行相同 / 无正式行 ⇒ 保留）。
 * **恒不遮蔽**两种入参：非 `tmp-` 行（正式行之间不去重）、`null` / 非对象。
 * @param {object} tmpRow 本机印人行
 * @param {Array<object>} formalRows 正式行集（**已排除 `tmp-` 行**；本函数内再挡一层）
 * @returns {boolean}
 */
export function isShadowedTempRow(tmpRow, formalRows) {
  if (!tmpRow || typeof tmpRow !== 'object') return false
  if (!isTempPersonCode(personRowCode(tmpRow))) return false
  const list = Array.isArray(formalRows) ? formalRows : []
  /* **双保险**：即便调用方误传混集，`tmp-` 行也绝不充当遮蔽源（暂存行之间不去重）。 */
  const formal = list.filter((row) => row && !isTempPersonCode(personRowCode(row)))
  const proposalId = textValue(tmpRow.proposal_id)
  if (proposalId && formal.some((row) => textValue(row.proposal_id) === proposalId)) return true
  const cardId = textValue(tmpRow.card_id)
  if (cardId && formal.some((row) => textValue(row.card_id) === cardId)) return true
  return false
}

/**
 * **名録去重**（`listPersons()` 的唯一步骤；纯函数、假行集可测、**零网络**）：
 * 先算正式行集（非 `tmp-`），再滤掉被遮蔽的暂存行 —— **顺序不变**（`filter` 保序）、
 * **未成对的 `tmp-` 行保留**。
 * @param {Array<object>} rows 行集（含 `tmp-` 暂存行）
 * @returns {Array<object>}
 */
export function dedupeShadowedTempRows(rows) {
  const list = Array.isArray(rows) ? rows : []
  const formalRows = list.filter((row) => row && !isTempPersonCode(personRowCode(row)))
  return list.filter((row) => !isShadowedTempRow(row, formalRows))
}

/**
 * **全量行集**（本地 thin 行 ＋ CARD 属性合并；**未走去重**）。
 * 仅供 `listPersons()` 与详情页 `tmp-` 深链解析取数 —— 名録 / 搜索 / 计数一律走
 * `listPersons()`（去重后的名録面）。
 * @returns {Array<object>}
 */
function listAllPersonRows() {
  const rows = listPersonRows()
  if (!Array.isArray(rows)) return []
  return rows.map((row) => rowWithCardAttributes(row))
}

/**
 * 取正式印人行（本地 thin 行 ＋ CARD 属性覆盖；显示名请经 `personName`）。
 *
 * **名録去重（本单）**：被正式行遮蔽的 `tmp-` 暂存行在此滤掉 ⇒ `/persons` 的
 * 「收錄 N 位」计数、搜索命中数、朝代筛选三者同源去重；**顺序与改前逐字一致**。
 */
export function listPersons() {
  return dedupeShadowedTempRows(listAllPersonRows())
}

/**
 * **印人显示名**（转发数据层单点 `personDisplayName`；不另立第二套名表）。
 * 名字取合并后的 `family_name + given_name`（数据层单点自己会再经 CARD 取一次，口径一致）。
 */
export function personName(row) {
  return personDisplayName(row)
}

/** 按 id 取正式印人（未命中 ⇒ `null`）。 */
export function person(id) {
  return personById(id)
}

/** 按 id 取印人显示名（未命中 ⇒ `''`）。 */
export function personNameOfId(id) {
  const row = personById(id)
  return row ? personDisplayName(row) : ''
}

/**
 * **印人检索**（供印面「作者」选人控件；§4.3）：关键字面扩到 `姓` / `名` / `字` / `号` / `别名` /
 * `cbdb_id`（子串、大小写不敏感）。空关键字 ⇒ 全量（调用方可自截断）。
 *
 * **匹配面 ＝ 合并后的行**（本地 thin 行 ＋ CARD 属性）：CARD 的 `courtesy_name` / `art_name` /
 * `zhaihao` / `biehao_text`（按行与全角 `／` 双拆 token）一并入 Hay；旧三数组原文保留并存兼容。
 * 归一（小写）与优先级（纯过滤、保持入参顺序）**不变** —— 只加命中面，不改判定口径。
 * @param {string} keyword
 * @returns {Array<object>} 命中的印人行
 */
export function searchPersons(keyword = '') {
  const kw = String(keyword || '').trim().toLowerCase()
  const rows = listPersons()
  if (!kw) return rows
  const hayOf = (row) => {
    const parts = [
      row && row.family_name,
      row && row.given_name,
      row && row.name_full,
      row && row.courtesy_name,
      row && row.art_name,
      row && row.zhaihao,
      ...(Array.isArray(row && row.courtesy_names) ? row.courtesy_names : []),
      ...(Array.isArray(row && row.art_names) ? row.art_names : []),
      ...(Array.isArray(row && row.alias_names) ? row.alias_names : []),
      ...(Array.isArray(row && row.courtesy_alt_names) ? row.courtesy_alt_names : []),
      ...(Array.isArray(row && row.zhaihao_alts) ? row.zhaihao_alts : []),
      ...biehaoTokensOf(row),
      row && row.cbdb_id
    ]
    return parts
      .map((item) => String(item === null || item === undefined ? '' : item).toLowerCase())
      .join('\u0001')
  }
  return rows.filter((row) => hayOf(row).includes(kw))
}

/* ------------------------------ 提案：提交 ------------------------------ */

/** 当前（或指定）账号是否可审核印人提案 —— 供 `/my/corrections` 决定是否渲染采纳 / 驳回。 */
export function canReviewPersonProposals(actor) {
  const who = actor || currentUser()
  return who !== null && who !== undefined && who.role === 'admin'
}

/**
 * **提交印人提案**（任何登录用户；§3）。
 *
 * 判定顺序（**全部在写之前**，拒绝即零写入）：① 登录门 → ② 目标印人（修改既有）存在性 →
 * ③ 至少一处姓名 / 字 / 号 / 别名 → ④ **防重键**（同键已有未驳回提案 ⇒ `DUPLICATE_VALUE`）→
 * ⑤ **写面门**（`userWriteGate('submitPersonProposal', …)`；dev·離線 ⇒ 本地落盘，雲端 ⇒ 服务端落盘后镜像）。
 * @returns {Promise<{ok:true, row:object, message:string}|{ok:false, reason?:string, message:string}>}
 */
export async function submitPersonProposal({
  batchId = '',
  targetPersonId = null,
  familyName = '',
  givenName = '',
  courtesyNames = [],
  artNames = [],
  aliasNames = [],
  birthYear = null,
  deathYear = null,
  /* **成熟年代（本单）**：键名 `mature_year`（提案通道 18 → 19 键，与服务端封闭面同名）；
     值域整数或空（提交前表单已做整数校验），此处**逐字透传**、不改写。 */
  mature_year = '',
  cbdbId = '',
  cardId = '',
  /* **批 2（v1.54｜§3.54.13 / §4.1.16；人类已拍 ①）**：用户提案表单亦收四扩字段
     （籍贯 / 传记 / 来源 / 来源 id）＋ 两繁简副字段。**只接收、不转改**（零繁简转换）。 */
  nativePlace = '',
  biography = '',
  source = '',
  sourceId = '',
  nativePlaceChs = '',
  biographyChs = '',
  note = ''
} = {}) {
  const user = currentUser()
  if (!user) return { ok: false, message: '請先登錄後再舉薦印人' }

  const family = String(familyName || '').trim()
  const given = String(givenName || '').trim()
  const courtesy = toArray(courtesyNames)
  const art = toArray(artNames)
  const alias = toArray(aliasNames)
  if (!family && !given && courtesy.length === 0 && art.length === 0 && alias.length === 0) {
    return { ok: false, reason: 'MISSING_REQUIRED', message: '請至少填寫姓名、字、號或別名之一；本次零寫入。' }
  }

  const batch = String(batchId || '').trim()
  if (batch.length > MAX_PROPOSAL_ID_LENGTH) {
    return { ok: false, reason: 'INVALID_VALUE', message: `提交單號超出上限（${MAX_PROPOSAL_ID_LENGTH} 字）；本次零寫入。` }
  }

  const target = targetPersonId === null || targetPersonId === undefined ? null : String(targetPersonId).trim() || null
  if (target && !personById(target)) {
    return { ok: false, reason: 'NOT_FOUND', message: `要修改的印人（${target}）不存在；本次零寫入。` }
  }

  const birth = toIntOrNull(birthYear)
  const death = toIntOrNull(deathYear)
  /* 成熟年代：`null` / `undefined` / 空（含纯空白）⇒ `''`（服务端归一 `null` ＝ 未填）；其余原样透传。 */
  const mature = mature_year === null || mature_year === undefined ? '' : String(mature_year).trim()
  const cbdb = String(cbdbId || '').trim()
  const card = String(cardId || '').trim()

  const dedupe = personProposalDedupeKey({ targetPersonId: target, familyName: family, givenName: given, birthYear: birth, deathYear: death, cbdbId: cbdb })
  const duplicate = listPersonProposalRows().some(
    (row) => String((row && row.dedupe_key) || '') === dedupe && normalizeProposalStatus(row && row.status) !== PERSON_PROPOSAL_STATUS.REJECTED
  )
  if (duplicate) {
    return {
      ok: false,
      reason: 'DUPLICATE_VALUE',
      message: '同一印人（姓名 ＋ 生卒 ＋ cbdb_id）已有待審舉薦 ⇒ 只允許一人提交；本次零寫入。'
    }
  }

  /* **写面接线（本单）**：与既有写 op（`corrections.submitCorrection`）**同一通道** ——
     经登录令牌写面门 `userWriteGate`（含令牌自愈）。载荷键面**逐字**取服务端封闭面
     （云函数 `xiai-user-token/lib/ops.js::PERSON_PROPOSAL_ALLOWED_KEYS`：`batch_id` /
     `target_person_id` / `family_name` / `given_name` / `courtesy_names` / `art_names` /
     `alias_names` / `birth_year` / `death_year` / `mature_year` / `cbdb_id` / `card_id` /
     `native_place` / `biography` / `source` / `source_id` / `native_place_chs` / `biography_chs` / `note`
     —— **恰 19 键，与云函数逐字同集**；批 2 由 12 键扩为 18 键、本单 18 → 19（＋`mature_year`））；
     **提交人由服务端从令牌派生**（载荷里的身份类键被服务端拒 ⇒ `INVALID_FIELD` ＋ 零写入）。 */
  const payload = {
    batch_id: batch,
    target_person_id: target,
    family_name: family,
    given_name: given,
    courtesy_names: courtesy,
    art_names: art,
    alias_names: alias,
    birth_year: birth,
    death_year: death,
    /* **成熟年代（本单）**：键名 `mature_year`，随提案一并提交（`''` ⇒ 服务端归一 `null`）。 */
    mature_year: mature,
    cbdb_id: cbdb,
    card_id: card,
    /* **四扩字段（正字段，繁体为正）＋ 两繁简副字段**：逐字透传，**不做任何转换改写**。 */
    native_place: String(nativePlace || ''),
    biography: String(biography || ''),
    source: String(source || ''),
    source_id: String(sourceId || ''),
    native_place_chs: String(nativePlaceChs || ''),
    biography_chs: String(biographyChs || ''),
    note: String(note || '').trim()
  }
  const gate = await userWriteGate('submitPersonProposal', payload)
  if (!gate.ok) return { ok: false, reason: gate.reason, message: gate.message }

  if (gate.mode === 'local-dev') {
    /* dev / 離線形態：本地落盤（**非正式寫入路徑**；身份 ＝ 本地 `user.id`）。 */
    const at = nowIso()
    const row = {
      id: makeProposalId(),
      batch_id: batch,
      target_person_id: target, // null ＝ 新增；非空 ＝ 修改既有（字段级粒度 ⇒ §8 待裁 W-f）
      status: PERSON_PROPOSAL_STATUS.PENDING,
      family_name: family,
      given_name: given,
      courtesy_names: courtesy,
      art_names: art,
      alias_names: alias,
      birth_year: birth,
      death_year: death,
      /* **成熟年代（本单）**：与云端提案行同形 —— 整数年份或 `null`（`''` ⇒ `null`）。 */
      mature_year: mature === '' ? null : /^[+-]?\d+$/.test(mature) ? Number(mature) : mature,
      cbdb_id: cbdb,
      card_id: card,
      /* **四扩字段 ＋ 两繁简副字段**（local-dev 本地权威行；逐字透传，零转换）。 */
      native_place: String(nativePlace || ''),
      biography: String(biography || ''),
      source: String(source || ''),
      source_id: String(sourceId || ''),
      native_place_chs: String(nativePlaceChs || ''),
      biography_chs: String(biographyChs || ''),
      note: String(note || '').trim(),
      submitted_by: user.id, // **不透明 uid；零手机号**
      submitted_at: at,
      reviewed_at: null,
      reviewer_id: null,
      review_note: '',
      dedupe_key: dedupe
    }
    savePersonProposalRows([...listPersonProposalRows(), row])
    return {
      ok: true,
      row,
      authority: 'LOCAL_DEV',
      message: `已舉薦印人，待${ADMIN_LABEL}審覈（dev / 離線形態，非正式寫入路徑）`
    }
  }

  /* 雲端形態：**服務端已落盤** ⇒ 本地只寫服務端回傳的那一行（鏡像；身份／時間／狀態皆為服務端值）。 */
  const serverRow = gate.row
  if (!serverRow || typeof serverRow !== 'object') {
    return {
      ok: false,
      reason: 'STORAGE_UNAVAILABLE',
      message: '雲端回傳缺少權威行，無法確認寫入內容；本機未鏡像（雲端是否已寫入未知）。'
    }
  }
  savePersonProposalRows([...listPersonProposalRows(), serverRow])
  return {
    ok: true,
    row: serverRow,
    authority: 'SERVER',
    docId: gate.docId,
    message: `已舉薦印人，待${ADMIN_LABEL}審覈`
  }
}

/* ------------------------------ 提案：读面 ------------------------------ */

/** 我的印人提案（提交人 ＝ 当前登录态）。 */
export function listMyPersonProposals() {
  const user = currentUser()
  if (!user) return []
  return listPersonProposalRows()
    .filter((row) => String((row && row.submitted_by) || '') === user.id)
    .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))
}

/**
 * **管理员可见的待审印人提案**（全部用户的 `PENDING`）。
 * 非管理员 ⇒ **结构化拒绝**（`FORBIDDEN`；与勘误读面**同字面值**，不以空集冒充拒绝）。
 * @returns {{ok:true, rows:Array<object>}|{ok:false, reason:string, message:string}}
 */
export function listPendingPersonProposalsForAdmin(actor) {
  const who = actor || currentUser()
  if (!canReviewPersonProposals(who)) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以查看全部用戶的待審舉薦` }
  }
  const rows = listPersonProposalRows()
    .filter((row) => normalizeProposalStatus(row && row.status) === PERSON_PROPOSAL_STATUS.PENDING)
    .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))
  return { ok: true, rows }
}

/** 提交人展示名（`暱稱（uid 短碼）` 之流由视图提供；此处只回 uid，避免第二套名表）。 */
export function proposalSubmitterId(row) {
  return String((row && row.submitted_by) || '')
}

/* ------------------------------ 提案：采纳 / 驳回 ------------------------------ */

/**
 * **采纳路径的幂等生成 / 更新（§3）**：`ACCEPTED` ⇒ 幂等生成 `xiai_persons` 行
 * （`proposal_id` 溯源；**重复采纳不改写既有行**）。
 *
 * **★ 本地镜像非权威（Phase 3）**：本函数只在 **local-dev** 形态（本机镜像）里跑，产出的行
 * 属于**本地开发镜像**，不是权威数据。服务端（`cloudfunctions/xiai-user-token/lib/ops.js`）
 * 已改为**两件式**：属性面送 CARD 主库（`cardUpsertPerson`），`xiai_persons` **只写 KEEP 11 键**
 * （`id` / `code` / `card_id` / 溯源键 / 时间戳 / `created_by`）。故这里带属性值是**镜像形态**，
 * 不得据它反推「权威行也带属性」；云端采纳后属性只从 CARD 读。
 *
 * **本期只落「新增」形态**（`target_person_id === null`）：「修改既有印人」的**字段级粒度**
 * 属 §8 待裁 `W-f` ⇒ **本期不改写既有印人行**（如实登记，不擅自发明口径）。
 * @returns {object|null} 生成 / 命中的印人行；修改型裁定未落 ⇒ `null`
 */
function acceptPersonProposal(proposal, actor, at) {
  const persons = listPersonRows()
  /* 幂等：同一提案已产出印人行 ⇒ 原样返回（不新增第二行、不改写既有行）。 */
  const existing = persons.find((row) => String((row && row.proposal_id) || '') === String((proposal && proposal.id) || ''))
  if (existing) return existing
  if (proposal && proposal.target_person_id) {
    /* 修改既有：§8 待裁 W-f（字段级 vs 整行）⇒ 本期不改写既有行。
       目标印人**经单点 `personById`** 取（`PR…` ／ 九位 CARD 号同口径；不另写第二套匹配）。 */
    return personById(proposal.target_person_id)
  }
  /* **本机镜像不发正式号（本单硬口径）**：正式 `PR` 号只由服务端发放（云端提案采纳 /
     导入采纳 / 上传印章时的 CARD 指针行）。此处产出的只是**本地暂存行**（`tmp-` 前缀的
     临时 id），只用于本机镜像里先把行摆出来；**临时 id 不得进入任何引用字段**
     （引用型字段只接受云端存在的 `PR…` 或九位 CARD id）。 */
  const code = nextTempPersonId(persons)
  const row = {
    id: code, // 行主键（与 `code` 同值；系统生成、只读）
    code,
    ...emptyPersonFields(),
    family_name: String((proposal && proposal.family_name) || ''),
    given_name: String((proposal && proposal.given_name) || ''),
    courtesy_names: toArray(proposal && proposal.courtesy_names),
    art_names: toArray(proposal && proposal.art_names),
    alias_names: toArray(proposal && proposal.alias_names),
    birth_year: toIntOrNull(proposal && proposal.birth_year),
    death_year: toIntOrNull(proposal && proposal.death_year),
    cbdb_id: String((proposal && proposal.cbdb_id) || ''),
    card_id: String((proposal && proposal.card_id) || ''),
    /* **批 2（v1.54｜§3.54.13 / §4.1.16）**：采纳提案落 `xiai_persons` 行时**带上六扩字段**
       （四正字段 ＋ 两繁简副字段；值来自提案行，**不做任何转换改写**）。 */
    native_place: String((proposal && proposal.native_place) || ''),
    biography: String((proposal && proposal.biography) || ''),
    source: String((proposal && proposal.source) || ''),
    source_id: String((proposal && proposal.source_id) || ''),
    native_place_chs: String((proposal && proposal.native_place_chs) || ''),
    biography_chs: String((proposal && proposal.biography_chs) || ''),
    proposal_id: String((proposal && proposal.id) || ''), // 溯源：产出本行的采纳提案
    created_by: actor && actor.id ? actor.id : '', // **不透明 uid；零手机号**
    created_at: at,
    updated_at: at
  }
  savePersonRows([...persons, row])
  return row
}

/**
 * **审核印人提案（采纳 / 驳回）**（管理员；§3）。
 *
 * 判定顺序（**全部在写之前**）：① 管理员门（非管理员 ⇒ `FORBIDDEN` ＋ 零写入）→
 * ② 提案存在性 → ③ 状态门（仅 `PENDING` 可审；`ALREADY_REVIEWED`）→ ④ 决定值域门。
 * `ACCEPTED` ⇒ 幂等生成印人行（`proposal_id` 溯源）；`REJECTED` ⇒ **零写入**（仅提案行状态）。
 * @returns {Promise<{ok:boolean, status?:string, accepted?:boolean, row?:object|null, reconciled?:boolean, reason?:string, message:string}>}
 */
export async function reviewPersonProposal(actor, proposalId, decision, note = '') {
  const who = actor || currentUser()
  if (!canReviewPersonProposals(who)) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以審覈舉薦` }
  }
  /* **写面接线（本单）**：与 `corrections.review` **同一通道** —— 登录令牌写面门 `userWriteGate`
     （含令牌自愈）。载荷键面**逐字**取服务端封闭面
     （云函数 `xiai-user-token/lib/ops.js::PERSON_REVIEW_ALLOWED_KEYS` ＝ `proposal_id` / `decision` / `note`）；
     **审核人由服务端从令牌派生**（登录令牌 ＋ 手机号 ∈ 管理员白名单）。失败 ⇒ 零写入。 */
  const gate = await userWriteGate('reviewPersonProposal', {
    proposal_id: String(proposalId === null || proposalId === undefined ? '' : proposalId),
    decision: String(decision === null || decision === undefined ? '' : decision),
    note: String(note === null || note === undefined ? '' : note)
  })
  if (!gate.ok) return { ok: false, reason: gate.reason, message: gate.message }

  /* ② 本機鏡像（dev / 離線 ＝ 本地權威；雲端 ＝ 服務端權威後的本機鏡像）。 */
  const decided = applyPersonProposalDecision(who, proposalId, decision, note)
  /* ②-a **雲端權威優先**：雲端門已成功落盤，但本機鏡像未成功（`NOT_FOUND` / `ALREADY_REVIEWED`…）
     ⇒ **不得當失敗返回**：以服務端權威行更正本機鏡像行（本機無該行 ⇒ 如實回本地判定，不編造）。 */
  if (!decided.ok && gate.mode === 'cloud' && gate.row && typeof gate.row === 'object') {
    const reconciled = mirrorPersonProposalFromAuthority(gate.row)
    if (reconciled) {
      const accepted = reconciled.status === PERSON_PROPOSAL_STATUS.ACCEPTED
      return {
        ok: true,
        status: reconciled.status,
        accepted,
        row: null,
        reconciled: true,
        message: `雲端已${accepted ? '採納' : '駁回'}舉薦；本機鏡像已按雲端權威更正。`
      }
    }
  }
  return decided
}

/**
 * 本地審覈判定（**不經寫面門**）：供 `reviewPersonProposal` 過門後回寫本機鏡像 /
 * 在 dev·離線形態作**本地權威**。返回形狀與接线前**逐字一致**。
 * @returns {{ok:boolean, status?:string, accepted?:boolean, row?:object|null, reason?:string, message:string}}
 */
function applyPersonProposalDecision(who, proposalId, decision, note) {
  const rawNote = note === null || note === undefined ? '' : note
  if (typeof rawNote !== 'string') {
    return { ok: false, reason: 'INVALID_VALUE', message: '駁回理由必須是文字；本次零寫入。' }
  }
  const noteText = rawNote.trim()
  if (noteText.length > MAX_REVIEW_NOTE_LENGTH) {
    return { ok: false, reason: 'INVALID_VALUE', message: `駁回理由不得超過 ${MAX_REVIEW_NOTE_LENGTH} 字；本次零寫入。` }
  }
  const id = String(proposalId === null || proposalId === undefined ? '' : proposalId).trim()
  if (!id) return { ok: false, reason: 'MISSING_REQUIRED', message: '缺少要審覈的印人舉薦標識；本次零寫入。' }
  const normalized = normalizeDecision(decision)
  if (!normalized) {
    return {
      ok: false,
      reason: 'INVALID_VALUE',
      message: `審覈決定「${String(decision === null || decision === undefined ? '' : decision)}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回）；本次零寫入。`
    }
  }
  const rows = listPersonProposalRows()
  const target = rows.find((row) => String((row && row.id) || '') === id)
  if (!target) return { ok: false, reason: 'NOT_FOUND', message: '未找到該舉薦；本次零寫入。' }
  if (normalizeProposalStatus(target.status) !== PERSON_PROPOSAL_STATUS.PENDING) {
    return { ok: false, reason: 'ALREADY_REVIEWED', message: '該舉薦已審覈，不可重複處理（終態不回退）；本次零寫入。' }
  }
  const accepted = normalized === PERSON_PROPOSAL_STATUS.ACCEPTED
  const at = nowIso()
  /* 先算采纳产物（幂等）—— 再落提案行状态；dev / 离线形态下两者都在本地。 */
  let personRow = null
  if (accepted) personRow = acceptPersonProposal(target, who, at)
  const decided = {
    ...target,
    status: normalized,
    reviewed_at: at,
    reviewer_id: who.id,
    review_note: !accepted && noteText !== '' ? noteText : target.review_note || ''
  }
  savePersonProposalRows(rows.map((row) => (String((row && row.id) || '') === id ? decided : row)))
  return {
    ok: true,
    status: normalized,
    accepted,
    row: personRow,
    message: accepted ? '已採納舉薦並生成正式印人' : '已駁回舉薦'
  }
}

/**
 * **本機鏡像更正（雲端權威優先）**：用服務端回傳的權威提案行覆蓋本機同名行（`id` 配对；逐键合并、
 * 服務端优先）。本機無該行 ⇒ 返回 `null`（**不編造**，调用方退回本地判定）。
 * @param {object} serverRow 服務端權威行（`gate.row`）
 * @returns {object|null} 更正后的本机行；本机无该行 ⇒ `null`
 */
function mirrorPersonProposalFromAuthority(serverRow) {
  const id = String((serverRow && serverRow.id) || '').trim()
  if (!id) return null
  const rows = listPersonProposalRows()
  const index = rows.findIndex((row) => String((row && row.id) || '') === id)
  if (index === -1) return null
  const merged = { ...rows[index], ...serverRow }
  const next = rows.slice()
  next[index] = merged
  savePersonProposalRows(next)
  return merged
}

/* ============================================================================
   **印人批 2 前置（v1.54｜§3.54.13 〜 §3.54.16 / §4.1.16）：外部批量导入通道 ＋ 管理员批量采纳通道**
   ----------------------------------------------------------------------------
   · 导入（提交）＝ **外部批量导入通道**（服务端 / 采集侧）：经 `userWriteGate('submitPersonImport', …)`
     落 `xiai_person_imports` 的 `PENDING` 行（**幂等键 `source_person_id`**；重复导入不改写既有行）。
   · 采纳 / 驳回 ＝ **管理员**（登录令牌 ＋ 手机号白名单，沿 §3.48；缺 env ⇒ 安全拒 ＋ 零写入）。
     `ACCEPTED` ⇒ **幂等**落 `xiai_persons`（按 `source_person_id` 幂等；重复采纳**不改写既有行**，
     并带上 person 六扩字段）；`REJECTED` ⇒ **零写入**（仅导入行状态）。三态单向、终态不回退。
   · **采纳粒度（W-77 拟案）**：**两个入口都实现** —— 按批次（`batchId`）与按单行（`importId`）；
     部分失败 ⇒ **失败行保持 `PENDING` 且零写入**、成功行落库；成功面**可重放且幂等**。
   · **零新增 `reason` 字面值**（一律沿用既有冻结表）。
   ============================================================================ */

/** 导入行三态（转发真源 `seed.js::PERSON_IMPORT_STATUS`；单向、终态不回退）。 */
export const PERSON_IMPORT_STATUS_EXPORT = PERSON_IMPORT_STATUS

/** 当前（或指定）账号是否可审核外部导入批次 —— 供 `/my/corrections` 决定是否渲染采纳 / 驳回。 */
export function canReviewPersonImports(actor) {
  const who = actor || currentUser()
  return who !== null && who !== undefined && who.role === 'admin'
}

/** 归一化载荷 → 导入行载荷面（数组 / 整数 / 文本；**不做繁简转换**）。
 *  **v1.57（§3.54.19）**：3 個 extraction 鍵（`courtesy_names_extraction` / `art_names_extraction` /
 *  `alias_names_extraction`）**僅在載荷顯式提供時**帶上（缺鍵 ⇒ 不擴載荷面；沿「舊 18 鍵形態必須
 *  仍被接受」，亦避免以默認空陣列冒充「已提供」而在雲端觸發等長校驗）。*/
function normalizeImportPayload(source) {
  const src = source && typeof source === 'object' ? source : {}
  const out = {
    name_full: String(src.name_full || '').trim(),
    family_name: String(src.family_name || '').trim(),
    given_name: String(src.given_name || '').trim(),
    courtesy_names: toArray(src.courtesy_names),
    art_names: toArray(src.art_names),
    alias_names: toArray(src.alias_names),
    birth_year: toIntOrNull(src.birth_year),
    death_year: toIntOrNull(src.death_year),
    native_place: String(src.native_place || ''),
    native_place_chs: String(src.native_place_chs || ''),
    biography: String(src.biography || ''),
    biography_chs: String(src.biography_chs || ''),
    nationality: String(src.nationality || '').trim(),
    cbdb_id: String(src.cbdb_id || '').trim(),
    source_id: String(src.source_id || '').trim()
  }
  /* **v1.57（§3.54.19）**：3 個 extraction 鍵 —— 僅在載荷顯式提供時帶上（值域不封閉）。 */
  ;[
    'courtesy_names_extraction',
    'art_names_extraction',
    'alias_names_extraction'
  ].forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = toArray(src[key])
  })
  return out
}

/**
 * 导入行 → person 行（**采纳落行**：带上 person 四扩字段 ＋ 两副字段 ＋ 幂等键 `source_person_id`）。
 *
 * **★ 本地镜像非权威（Phase 3）**：同 `acceptPersonProposal` —— 本函数只服务 **local-dev**
 * 本机镜像；服务端采纳已改为「属性面送 CARD ＋ 本地只写 KEEP 11 键」
 * （`ops.js::buildPersonDocFromImport` 只产出 `id` / `code` / `card_id` / 溯源键 / 时间戳 /
 * `created_by`）。此处带属性值属镜像形态，**不得**据此断言权威行也带属性。
 */
function buildPersonRowFromImport(importRow, persons, actor, at) {
  /* 同 `acceptPersonProposal`：本机镜像**不发正式号**，只落 `tmp-` 临时 id 的暂存行
     （正式 `PR` 号由服务端在采纳时发放；临时 id 不得进入任何引用字段）。 */
  const code = nextTempPersonId(persons)
  return {
    id: code,
    code,
    ...emptyPersonFields(),
    family_name: String((importRow && importRow.family_name) || ''),
    given_name: String((importRow && importRow.given_name) || ''),
    courtesy_names: toArray(importRow && importRow.courtesy_names),
    art_names: toArray(importRow && importRow.art_names),
    alias_names: toArray(importRow && importRow.alias_names),
    birth_year: toIntOrNull(importRow && importRow.birth_year),
    death_year: toIntOrNull(importRow && importRow.death_year),
    cbdb_id: String((importRow && importRow.cbdb_id) || ''),
    card_id: '',
    /* **person 六扩字段（值来自采纳的导入行；不做任何转换改写）**。 */
    native_place: String((importRow && importRow.native_place) || ''),
    biography: String((importRow && importRow.biography) || ''),
    source: String((importRow && importRow.source) || ''),
    source_id: String((importRow && importRow.source_id) || ''),
    native_place_chs: String((importRow && importRow.native_place_chs) || ''),
    biography_chs: String((importRow && importRow.biography_chs) || ''),
    source_person_id: String((importRow && importRow.source_person_id) || ''), // **幂等键（溯源）**
    proposal_id: '', // 导入通道产出（非提案通道）⇒ 空
    created_by: actor && actor.id ? actor.id : '', // **不透明 uid；零手机号**
    created_at: at,
    updated_at: at
  }
}

/* ------------------------------ 导入：提交（外部通道） ------------------------------ */

/**
 * **提交外部导入行**（导入通道；任何登录用户。§3.54.14 / §3.54.15）。
 *
 * 判定顺序（**全部在写之前**，拒绝即零写入）：① 登录门 → ② 幂等键（`source_person_id`）必有 /
 * 形态 → ③ **幂等**（同 `source_person_id` 已有行 ⇒ 原样返回、**不改写既有行**）→
 * ④ 至少一处姓名 / 字 / 号 / 别名 → ⑤ **写面门**（`userWriteGate('submitPersonImport', …)`）。
 * @returns {Promise<{ok:true, row:object, authority:string, idempotent?:boolean, message:string}|{ok:false, reason?:string, message:string}>}
 */
export async function submitPersonImport({
  batchId = '',
  source = '',
  sourcePersonId = '',
  payload = {}
} = {}) {
  const user = currentUser()
  if (!user) return { ok: false, message: '請先登錄後再提交外部導入行' }

  const batch = String(batchId || '').trim()
  if (batch.length > MAX_PROPOSAL_ID_LENGTH) {
    return { ok: false, reason: 'INVALID_VALUE', message: `導入批次號超出上限（${MAX_PROPOSAL_ID_LENGTH} 字）；本次零寫入。` }
  }
  const src = String(source || '').trim()
  const sourceId = String(sourcePersonId || '').trim()
  if (!sourceId) {
    return { ok: false, reason: 'MISSING_REQUIRED', message: '缺少外部冪等鍵（source_person_id）⇒ 拒絕導入；本次零寫入。' }
  }
  if (sourceId.length > MAX_PROPOSAL_ID_LENGTH) {
    return { ok: false, reason: 'INVALID_VALUE', message: `外部冪等鍵超出上限（${MAX_PROPOSAL_ID_LENGTH} 字）；本次零寫入。` }
  }
  const norm = normalizeImportPayload(payload)
  if (
    !norm.family_name &&
    !norm.given_name &&
    norm.courtesy_names.length === 0 &&
    norm.art_names.length === 0 &&
    norm.alias_names.length === 0
  ) {
    return { ok: false, reason: 'MISSING_REQUIRED', message: '導入行請至少帶姓名、字、號或別名之一；本次零寫入。' }
  }

  /* **v1.57（§3.54.19）**：3 個 extraction 鍵形態校驗 —— **僅在載荷提供了該鍵時**校驗
     （`string[]` ＋ 元素為非空字串 ＋ 與對應值陣列等長；**值域不封閉**）。違形態 ⇒
     `INVALID_VALUE` ＋ 零寫入（沿既有凍結 reason 表）。 */
  {
    const rawSource = payload && typeof payload === 'object' ? payload : {}
    const extractionPairs = [
      ['courtesy_names_extraction', norm.courtesy_names],
      ['art_names_extraction', norm.art_names],
      ['alias_names_extraction', norm.alias_names]
    ]
    for (const [key, counterpart] of extractionPairs) {
      if (!Object.prototype.hasOwnProperty.call(rawSource, key)) continue
      const value = rawSource[key]
      if (!Array.isArray(value)) {
        return { ok: false, reason: 'INVALID_VALUE', message: `載荷 ${key} 必須是陣列（string[]）；本次零寫入。` }
      }
      if (value.some((item) => typeof item !== 'string' || item.trim() === '')) {
        return { ok: false, reason: 'INVALID_VALUE', message: `載荷 ${key} 的元素必須是非空字串；本次零寫入。` }
      }
      if (value.length !== counterpart.length) {
        return { ok: false, reason: 'INVALID_VALUE', message: `載荷 ${key} 必須與對應值陣列等長（${value.length} ≠ ${counterpart.length}）；本次零寫入。` }
      }
    }
  }

  /* **幂等**（§3.54.14）：同 `source_person_id` 已有導入行 ⇒ 原樣返回（不改寫既有行）。 */
  const existing = personImportBySourceId(sourceId)
  if (existing) {
    return { ok: true, row: existing, authority: 'LOCAL_IDEMPOTENT', idempotent: true, message: '該外部冪等鍵（source_person_id）已存在導入行 ⇒ 未改寫（冪等）。' }
  }

  const writePayload = {
    batch_id: batch,
    source: src,
    source_person_id: sourceId,
    ...norm
  }
  const gate = await userWriteGate('submitPersonImport', writePayload)
  if (!gate.ok) return { ok: false, reason: gate.reason, message: gate.message }

  if (gate.mode === 'local-dev') {
    const at = nowIso()
    const row = {
      id: `${PERSON_IMPORT_ID_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      batch_id: batch,
      source: src,
      source_person_id: sourceId,
      status: PERSON_IMPORT_STATUS.PENDING,
      ...norm,
      imported_by: user.id, // **不透明 uid；零手机号**
      imported_at: at,
      reviewed_at: null,
      reviewer_id: null,
      review_note: ''
    }
    savePersonImportRows([...listPersonImportRows(), row])
    return { ok: true, row, authority: 'LOCAL_DEV', message: `已提交外部導入行，待${ADMIN_LABEL}審覈（dev / 離線形態，非正式寫入路徑）` }
  }

  const serverRow = gate.row
  if (!serverRow || typeof serverRow !== 'object') {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '雲端回傳缺少權威行，無法確認寫入內容；本機未鏡像（雲端是否已寫入未知）。' }
  }
  savePersonImportRows([...listPersonImportRows(), serverRow])
  return { ok: true, row: serverRow, authority: 'SERVER', docId: gate.docId, message: `已提交外部導入行，待${ADMIN_LABEL}審覈` }
}

/* ------------------------------ 导入：读面（管理员） ------------------------------ */

/**
 * **管理员可见的待审外部导入行**（全部用户的 `PENDING`）。
 * 非管理员 ⇒ **结构化拒绝**（`FORBIDDEN`；不以空集冒充拒绝）。
 *
 * **不静默显示 0**：云读取面已配置但**未落定 / 读取失败**（`pending` / `failed`）时，
 * **零行**不再是「事实空集」—— 显式返回可读降级文案（`ok:false` ＋ `message`），
 * 由视图的既有 `importNotice` 位渲染。理由：云读取面被权限 / 配置拦下时 `query` 可能
 * **静默返回 0 行**（见 `data/cloudbase.js` §3c 头注），若此处照旧交出 `{ok:true, rows:[]}`，
 * 管理员会把「读不到」误判成「没有待审批次」。`reason` **不新增字面值**（转发数据源的既有 reason）。
 * 有任何本机镜像行可列时**照常返回**（不因云端未落定而隐藏本机已知行）。
 * @returns {{ok:true, rows:Array<object>}|{ok:false, reason:string, message:string}}
 */
export function listPendingPersonImportsForAdmin(actor) {
  const who = actor || currentUser()
  if (!canReviewPersonImports(who)) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以查看全部用戶的外部導入批次` }
  }
  const rows = listPersonImportRows()
    .filter((row) => String((row && row.status) || '') === PERSON_IMPORT_STATUS.PENDING || !(row && row.status))
    .sort((a, b) => String(b.imported_at).localeCompare(String(a.imported_at)))
  if (rows.length === 0) {
    const degraded = importReadDegradedMessage()
    if (degraded) return { ok: false, reason: cloudBaseStatus().reason || '', message: degraded }
  }
  return { ok: true, rows }
}

/**
 * **数据源未落定 / 读取失败**时的可读降级文案（正常 / 未配置 ⇒ `''`）。
 * 判据收口在数据层 `cloudBaseStatus()`（**不自立第二份判据**）。
 */
function importReadDegradedMessage() {
  if (!cloudBaseConfigured()) return ''
  const status = cloudBaseStatus() || {}
  if (status.state === 'pending') return '雲端資料載入中，待審導入批次稍後自動出現；請稍候再試。'
  if (status.state === 'failed') {
    return `雲端資料讀取失敗（${status.message || '未知原因'}），暫時無法列出全部待審導入批次；請稍後重試。`
  }
  return ''
}

/* ------------------------------ E-3 取行（本機面｜只讀、僅內存） ------------------------------ */

/* ============================================================================
   **E-3 取行（本機面｜K-乙-4｜2026-10-12｜形态①）**：雲端待審導入行**單向取回**，**僅駐內存**
   ----------------------------------------------------------------------------
   · 判据：本 op 走**同一登录令牌写面门** `userWriteGate('pullImportRows', …)`（与本文件的
     `reviewPersonImport` / `submitPersonImport` **同一通道**：含令牌自愈 / dev·離線 與雲端两形态 /
     失败零写入）；`collection` 字面**逐字** ∈ `personImports` / `sealImports` / `itemImports`。
   · **只讀**：雲函數側不產出 `plan` ⇒ 零寫入；本層**不寫任何本地集合**（**無** localStorage /
     IndexedDB 落點 —— R-8：3,679 行 ≈16 MB > 配額，且 `storage.writeKey` 的 catch 會**靜默吞掉**）。
   · **分頁**：單次 `limit` ≤ 1000（雲側硬上限）；逐輪按行 `id` 去重（**有效新行為 0** ⇒ 服務端
     無偏移面 ⇒ 再取只回同一批 ⇒ 停），最多 10 輪 —— 取滿即如實標 `maybeMore: true`
     （**不得報成全部**）。
   · `rows` / `count` 鍵名**逐字凍結**（與雲函數回包同形）；`rows` 缺席 ⇒ 結構化
     `STORAGE_UNAVAILABLE`（**不臆造空集、不填 0 冒充**）。
   ============================================================================ */

/** 本機面取行的集合鍵（**逐字**；雲函數值域恰三選一）。 */
export const PERSON_IMPORT_COLLECTION_KEY = 'personImports'

/** 取行單次上限（沿雲側硬上限 `IMPORT_REPAIR_SCAN_LIMIT` ＝ 1000）。 */
export const PULL_IMPORT_ROWS_LIMIT = 1000

/** 取行輪數上限（護欄；見上「分頁」注 —— 無偏移面時第 2 輪即停）。 */
const PULL_IMPORT_ROWS_MAX_ROUNDS = 10

/**
 * 取行門回包的結構化判讀（**只認 `ok` / `rows`**；不改寫真因、不編造假讀數）。
 * @returns {null|{ok:false, reason:string, message:string}} `null` ＝ 放行
 */
function pullPersonImportRowsDenial(gate) {
  if (!gate || typeof gate !== 'object') {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '取行回傳形狀不可辨識；本次零讀取。' }
  }
  if (gate.ok !== true) {
    return { ok: false, reason: gate.reason || 'STORAGE_UNAVAILABLE', message: gate.message || '取行被拒；本次零讀取。' }
  }
  if (gate.mode === WRITE_FACE_MODES.LOCAL_DEV) {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '本機寫入形態下無服務端可讀（取行需雲數據源）；本次零讀取。' }
  }
  if (!Array.isArray(gate.rows)) {
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '雲端回包未帶取行結果（rows）；本次零讀取。' }
  }
  return null
}

/**
 * **取回印人外部導入行（本機面｜只讀、僅內存）**。
 *
 * 載荷鍵面**封閉**（雲側恰認 `batch_id` / `collection` / `status` / `limit`）：`status` 只在
 * **非空**時落鍵（送空串會被雲側判 `INVALID_VALUE`）；`limit` 恒为 1 〜 1000 的整數。
 * @param {{id?:string, role?:string}|null} actor 管理員
 * @param {{batchId?:string, status?:string, limit?:number}} [options]
 * @returns {Promise<{ok:true, rows:Array<object>, count:number, maybeMore:boolean, limit:number, collection:string}
 *   |{ok:false, reason:string, message:string}>}
 */
export async function pullPersonImportRows(actor, options = {}) {
  const who = actor || currentUser()
  if (!canReviewPersonImports(who)) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以取回全部用戶的外部導入批次` }
  }
  const batch = String((options && options.batchId) || '').trim()
  const statusText = String((options && options.status) || '').trim()
  const requested =
    options && options.limit !== undefined && options.limit !== null ? Number(options.limit) : PULL_IMPORT_ROWS_LIMIT
  const limit =
    Number.isInteger(requested) && requested > 0 ? Math.min(requested, PULL_IMPORT_ROWS_LIMIT) : PULL_IMPORT_ROWS_LIMIT
  const seen = new Set()
  const rows = []
  let full = false
  for (let round = 0; round < PULL_IMPORT_ROWS_MAX_ROUNDS; round += 1) {
    const payload = { collection: PERSON_IMPORT_COLLECTION_KEY, batch_id: batch, limit }
    if (statusText) payload.status = statusText
    const gate = await userWriteGate('pullImportRows', payload)
    const denial = pullPersonImportRowsDenial(gate)
    if (denial) return denial
    const page = gate.rows
    let fresh = 0
    page.forEach((row) => {
      const id = String((row && (row.id || row._id)) || '')
      if (id && seen.has(id)) return
      if (id) seen.add(id)
      rows.push(row)
      fresh += 1
    })
    full = page.length >= limit
    /* 未取滿 ⇒ 已取完；取滿 ⇒ 可能还有更多（故如實標 `maybeMore`）；有效新行為 0 ⇒ 再取無益 ⇒ 停。 */
    if (!full || fresh === 0) break
  }
  return { ok: true, rows, count: rows.length, maybeMore: full, limit, collection: PERSON_IMPORT_COLLECTION_KEY }
}

/* ------------------------------ 导入：采纳 / 驳回（管理员） ------------------------------ */

/* ============================================================================
   **E-4 / E-5（阶段乙｜2026-10-12）**：审核＝**回包真值 ＋ 循环推进**；本机镜像写入**不得静默**
   ----------------------------------------------------------------------------
   · E-4：服务端按 `op` 收窄透传顶层键 `accepted_ids` / `rejected_ids` / `skipped` / `failed` /
     `done` / `remaining`（**键名逐字冻结，不改名**）。云端模式下**只认回包**报数，
     **不得**再用本机全量判定冒充对外读数；到达 `remaining == 0` 即该批处理完毕。
   · E-5：本机镜像写入**只落本批行**（只改动回包权威给出的那一批行）⇒ 写后**回读校验**
     （比条数 ＋ JSON 长度）；不一致 ⇒ 结构化 `STORAGE_UNAVAILABLE` ＋ 如实上屏，
     **本次写入结果以服务端回包为准**（`storage.js` 是全工程唯一落点，**本单不改它**）。
   ============================================================================ */

/** **E-5**：本机镜像写入失败的结构化拒绝（**不得静默**）。 */
const IMPORT_MIRROR_WRITE_FAILED = Object.freeze({
  ok: false,
  reason: 'STORAGE_UNAVAILABLE',
  message: '本機鏡像寫入未生效（可能超出瀏覽器儲存配額）；本次寫入結果以服務端回包為準。'
})

/**
 * **E-5**：写本机镜像并**回读校验**（只落本批行 ⇒ 逐轮只改动回包权威给出的那一批行）。
 * 读回比较「**条数 ＋ JSON 长度**」；一致 ⇒ `null`（放行）；不一致 ⇒ 结构化拒绝。
 * 读写仍经数据层单点（`savePersonImportRows` / `listPersonImportRows` ⇒ 底层 `readKey`），
 * **不自立第二处存储访问**（R-25）。
 * @param {Array<object>} nextRows 合并后的镜像行（仅本批行被改动；其余行**原样**）
 * @returns {null|{ok:false, reason:'STORAGE_UNAVAILABLE', message:string}}
 */
function personImportMirrorWriteDenial(nextRows) {
  const rows = Array.isArray(nextRows) ? nextRows : []
  const expectedCount = rows.length
  const expectedLength = JSON.stringify(rows).length
  savePersonImportRows(rows)
  const back = listPersonImportRows()
  if (Array.isArray(back) && back.length === expectedCount && JSON.stringify(back).length === expectedLength) return null
  return { ...IMPORT_MIRROR_WRITE_FAILED }
}

/**
 * **E-4**：服务端回包读数（键名逐字冻结）。
 * 回包可能落在门的**顶层**或 `value` 容器（管道透传槽）—— 两处都认（**不改键名、不臆造**）；
 * 缺席 ⇒ `hasAny:false`（调用方**如实回报、不虚构计数**）。
 */
function personImportReviewEnvelopeOf(gate) {
  const top = gate && typeof gate === 'object' ? gate : {}
  const value = top.value && typeof top.value === 'object' && !Array.isArray(top.value) ? top.value : {}
  const KEYS = ['accepted_ids', 'rejected_ids', 'skipped', 'failed', 'done', 'remaining']
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
  const pick = (key) => (has(top, key) ? top[key] : has(value, key) ? value[key] : undefined)
  const asIds = (v) => (Array.isArray(v) ? v.map((item) => String(item)) : [])
  const asNum = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
  return {
    hasAny: KEYS.some((key) => has(top, key) || has(value, key)),
    serverMessage: String(top.message || value.message || '').trim(),
    accepted_ids: asIds(pick('accepted_ids')),
    rejected_ids: asIds(pick('rejected_ids')),
    skipped: asIds(pick('skipped')),
    failed: Array.isArray(pick('failed')) ? pick('failed') : [],
    done: asNum(pick('done')),
    remaining: asNum(pick('remaining'))
  }
}

/** **E-4**：云端模式下由回包权威 id **就地更新**本机镜像（终态不回退；只改本批行）。 */
function syncPersonImportMirrorFromEnvelope(who, env) {
  const decided = new Map()
  env.accepted_ids.forEach((id) => decided.set(id, PERSON_IMPORT_STATUS.ACCEPTED))
  env.rejected_ids.forEach((id) => decided.set(id, PERSON_IMPORT_STATUS.REJECTED))
  if (decided.size === 0) return { ok: true, rows: [] }
  const at = nowIso()
  const next = listPersonImportRows().map((row) => {
    const id = String((row && row.id) || '')
    if (!decided.has(id)) return row
    if (String((row && row.status) || PERSON_IMPORT_STATUS.PENDING) !== PERSON_IMPORT_STATUS.PENDING) return row
    return { ...row, status: decided.get(id), reviewed_at: at, reviewer_id: (who && who.id) || '' }
  })
  const denial = personImportMirrorWriteDenial(next)
  if (denial) return denial
  return { ok: true, rows: next.filter((row) => decided.has(String((row && row.id) || ''))) }
}

/**
 * **本地采纳 / 驳回判定（不經写面门）**：供 `reviewPersonImport` 过门后回写本机镜像 /
 * 在 dev·離線 形态作**本地权威**。
 * 采纳粒度：按批次（`batchId`）或按单行（`importId`）二选一（**两个入口都实现**）。
 * **部分失败**：失败行保持 `PENDING` 且零写入；成功行落库；成功面**可重放且幂等**。
 * @returns {{ok:boolean, accepted?:boolean, accepted_ids?:string[], rejected_ids?:string[], skipped?:string[], failed?:Array<object>, done?:number, remaining?:number, rows?:Array<object>, reason?:string, message:string}}
 */
function applyPersonImportDecision(who, { batchId = '', importId = '', decision = '', note = '' } = {}) {
  const rawNote = note === null || note === undefined ? '' : note
  if (typeof rawNote !== 'string') {
    return { ok: false, reason: 'INVALID_VALUE', message: '駁回理由必須是文字；本次零寫入。' }
  }
  const noteText = rawNote.trim()
  if (noteText.length > MAX_REVIEW_NOTE_LENGTH) {
    return { ok: false, reason: 'INVALID_VALUE', message: `駁回理由不得超過 ${MAX_REVIEW_NOTE_LENGTH} 字；本次零寫入。` }
  }
  const batch = String(batchId || '').trim()
  const single = String(importId || '').trim()
  if (!batch && !single) {
    return { ok: false, reason: 'MISSING_REQUIRED', message: '缺少導入批次號（batch_id）或導入行號（import_id）⇒ 拒絕審覈；本次零寫入。' }
  }
  const normalized = normalizeDecision(decision)
  if (!normalized) {
    return {
      ok: false,
      reason: 'INVALID_VALUE',
      message: `審覈決定「${String(decision === null || decision === undefined ? '' : decision)}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回）；本次零寫入。`
    }
  }
  const accepted = normalized === PERSON_IMPORT_STATUS.ACCEPTED
  const at = nowIso()
  const imports = listPersonImportRows()
  /* 选目标：单行优先（指定 `importId`）；否则全批次内 `PENDING` 行。 */
  const targets = imports.filter((row) => {
    if (!row) return false
    if (single) return String(row.id || '') === single
    return String(row.batch_id || '') === batch
  })
  if (targets.length === 0) {
    return { ok: false, reason: 'NOT_FOUND', message: '未找到匹配的外部導入行（批次 / 單行）；本次零寫入。' }
  }

  const acceptedIds = []
  const rejectedIds = []
  const skipped = []
  const failed = []
  const persons = listPersonRows()
  const nextPersons = persons.slice()
  const decidedById = new Map()

  targets.forEach((row) => {
    const current = String(row.status || PERSON_IMPORT_STATUS.PENDING)
    if (current !== PERSON_IMPORT_STATUS.PENDING) {
      /* 终态不回退：已审行**跳过**（幂等重放 / 部分失败场景均不改写既有终态）。 */
      skipped.push(String(row.id || ''))
      return
    }
    if (!accepted) {
      rejectedIds.push(String(row.id || ''))
      decidedById.set(String(row.id || ''), {
        ...row,
        status: PERSON_IMPORT_STATUS.REJECTED,
        reviewed_at: at,
        reviewer_id: who.id,
        review_note: noteText !== '' ? noteText : row.review_note || ''
      })
      return
    }
    /* **ACCEPTED**：按 `source_person_id` 幂等落 `xiai_persons`（重复采纳不改写既有行）。 */
    const sourceId = String(row.source_person_id || '').trim()
    if (!sourceId) {
      /* 幂等键缺失 ⇒ **该行失败、保持 PENDING 且零写入**（不动 person、不改本行）。 */
      failed.push({ id: String(row.id || ''), reason: 'MISSING_REQUIRED', message: '該導入行缺少冪等鍵（source_person_id）⇒ 未採納；本行保持 PENDING。' })
      return
    }
    const existingPerson = personBySourceId(sourceId)
    if (!existingPerson) {
      const built = buildPersonRowFromImport(row, nextPersons, who, at)
      nextPersons.push(built)
    }
    acceptedIds.push(String(row.id || ''))
    decidedById.set(String(row.id || ''), {
      ...row,
      status: PERSON_IMPORT_STATUS.ACCEPTED,
      reviewed_at: at,
      reviewer_id: who.id,
      review_note: row.review_note || ''
    })
  })

  /* **成功面**：先落采纳产物（冪等）—— 再落导入行状态；两者都在本地（dev / 離線 ＝ 本地权威）。 */
  if (acceptedIds.length > 0) savePersonRows(nextPersons)
  const done = acceptedIds.length + rejectedIds.length
  /* **剩余（E-4）**：本批（或該單行）内**仍为 `PENDING`** 的行数 —— 失败行保持 `PENDING`
     ⇒ 如实计入「剩餘」（视图据此循环推进，**不虚报整批已完成**）。 */
  const remaining = targets.filter((row) => {
    const id = String((row && row.id) || '')
    if (decidedById.has(id)) return false
    return String((row && row.status) || PERSON_IMPORT_STATUS.PENDING) === PERSON_IMPORT_STATUS.PENDING
  }).length
  const resultRows = targets.map((row) => decidedById.get(String(row.id || '')) || row)
  if (decidedById.size > 0) {
    /* **E-5**：只改本批行 ＋ 写后**回读校验**；未生效 ⇒ 结构化 `STORAGE_UNAVAILABLE`
       （**不得静默**），但仍如实回报本批计数供上屏。 */
    const denial = personImportMirrorWriteDenial(imports.map((row) => {
      const id = String((row && row.id) || '')
      return decidedById.has(id) ? decidedById.get(id) : row
    }))
    if (denial) {
      return { ...denial, accepted, accepted_ids: acceptedIds, rejected_ids: rejectedIds, skipped, failed, rows: resultRows, done, remaining }
    }
  }
  return {
    ok: true,
    accepted,
    accepted_ids: acceptedIds,
    rejected_ids: rejectedIds,
    skipped,
    failed,
    done,
    remaining,
    rows: resultRows,
    message: accepted
      ? `已採納 ${acceptedIds.length} 條外部導入行並冪等生成正式印人（失敗 ${failed.length} / 跳過 ${skipped.length}）`
      : `已駁回 ${rejectedIds.length} 條外部導入行（跳過 ${skipped.length}）`
  }
}

/**
 * **审核外部导入行（采纳 / 驳回）**（管理员；§3.54.15）。
 *
 * 判定顺序（**全部在写之前**）：① 管理员门（非管理员 ⇒ `FORBIDDEN` ＋ 零写入）→
 * ② 经登录令牌写面门 `userWriteGate('reviewPersonImport', …)`（缺 env ⇒ 安全拒 ＋ 零写入）。
 * `ACCEPTED` ⇒ 幂等落 `xiai_persons`（按 `source_person_id`）；`REJECTED` ⇒ 零写入。
 * **两个入口都实现**：按批次（`batchId`）与按单行（`importId`）。
 *
 * **E-4（阶段乙｜2026-10-12）**：按**写面形态**分派 ——
 *   · `local-dev`（本机面）⇒ **本机权威**：`applyPersonImportDecision`（本机一次处理完整批）；
 *   · `cloud`（公网面）⇒ **只认服务端回包**：把 `accepted_ids` / `rejected_ids` / `skipped` /
 *     `failed` / `done` / `remaining` **逐字透传**给调用方，并由回包权威 id **就地更新**本机镜像；
 *     **不再**用本机全量判定当对外报数（那是「假成功」的病根）。
 * @param {{id?:string, role?:string}|null} actor 管理员
 * @param {{batchId?:string, importId?:string, decision?:string, note?:string}} [options]
 * @returns {Promise<{ok:boolean, accepted?:boolean, accepted_ids?:string[], rejected_ids?:string[], skipped?:string[], failed?:Array<object>, done?:number, remaining?:number|null, rows?:Array<object>, reason?:string, message:string}>}
 */
export async function reviewPersonImport(actor, options = {}) {
  const who = actor || currentUser()
  if (!canReviewPersonImports(who)) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以審覈外部導入批次` }
  }
  const gate = await userWriteGate('reviewPersonImport', {
    batch_id: String((options && options.batchId) || ''),
    import_id: String((options && options.importId) || ''),
    decision: String((options && options.decision) || ''),
    note: String((options && options.note) || '')
  })
  if (!gate.ok) return { ok: false, reason: gate.reason, message: gate.message }
  /* **本机面（local-dev）**：本机即权威 ⇒ 走本机判定（一次处理完整批；`done` / `remaining` 如实回报）。 */
  if (gate.mode === WRITE_FACE_MODES.LOCAL_DEV) {
    return applyPersonImportDecision(who, options)
  }
  /* **公网面（cloud）**：**只认服务端回包**（本机镜像只做映射，**不重算对外读数**）。 */
  const accepted = String((options && options.decision) || '') === PERSON_IMPORT_STATUS.ACCEPTED
  const env = personImportReviewEnvelopeOf(gate)
  const sync = syncPersonImportMirrorFromEnvelope(who, env)
  if (!sync.ok) {
    /* **E-5**：本机镜像未生效 ⇒ **不得静默**；仍带回归包权威计数供上屏。 */
    return { ...sync, accepted, accepted_ids: env.accepted_ids, rejected_ids: env.rejected_ids, skipped: env.skipped, failed: env.failed, done: env.done, remaining: env.remaining }
  }
  const tail = env.remaining === null ? '' : ` / 剩餘 ${env.remaining}`
  return {
    ok: true,
    accepted,
    accepted_ids: env.accepted_ids,
    rejected_ids: env.rejected_ids,
    skipped: env.skipped,
    failed: env.failed,
    done: env.done,
    remaining: env.remaining,
    rows: sync.rows,
    message: env.serverMessage || (accepted
      ? `已採納 ${env.accepted_ids.length} 條外部導入行（失敗 ${env.failed.length} / 跳過 ${env.skipped.length}${tail}）`
      : `已駁回 ${env.rejected_ids.length} 條外部導入行（跳過 ${env.skipped.length}${tail}）`)
  }
}

/** 单写者门转发（供视图 / 自检直调；两集合均不开放直写入口）。 */
export function personSingleWriterDenial(collectionKey) {
  return personDirectWriteDenial(collectionKey)
}

/** 导入行提交人展示 uid（**零手机号**；此处只回 uid，避免第二套名表）。 */
export function importSubmitterId(row) {
  return String((row && row.imported_by) || '')
}

/** 导入载荷默认面（转发真源 `seed.js::emptyPersonImportPayload`；供构造 / 自检复用）。 */
export { emptyPersonImportPayload }

/* ============================================================================
   **印人信息補充 / 編輯（本单）**：`canEditPersonInfo` ＋ `updatePersonInfo`
   ----------------------------------------------------------------------------
   硬口径（逐条）：
     · **渲染门单点** `canEditPersonInfo(actor, personCode)`：＝管理员（`services/admin.js::isAdminSession`
       这一处判定）**且编号非 `tmp-` 暂存号**（判定单点 `isTempPersonCode`）；页面**不得**自写任何
       角色字面、**不得**再判一次 `role`、**不得**自写第二套 `tmp-` 前缀字面。
     · **写面单点** `updatePersonInfo(fields)`：经 `admin.js::adminWriteGate`（＝ `xiai-admin-token`
       通道的**唯一出口**）——**不自建第二条通道**、不直调云函数、不碰数据层裸写。
     · **失败恒不抛**：任何异常都收成 `{ok:false, reason, message}`（`reason` ∈ 既有冻结表）；
       **服务端原文一个字不改写**（上屏文案不另造第二套）。
     · **未传该键 ＝ 不改、空串 / 空数组 ＝ 清除**（语义由服务端唯一裁定，本层只如实转发）。
     · 零新增 `reason` 字面值。
   ============================================================================ */

/**
 * **可编辑字段面（16 个）** —— 与服务端 `PERSON_EDIT_ALLOWED_KEYS`（除 `person_id`）
 * **同值**；客户端只按本表挑键转发（**未传的键根本不出现在载荷里**
 * ⇒ 服务端「未传 ＝ 不改」）。
 *
 * **姓名落点改判（本单）**：`name` / `name_cht` **不再是可编辑字段** —— CARD 的真源是
 * **拆分四键**（`family_name` / `given_name` ＝ plain 面、`family_name_cht` / `given_name_cht`
 * ＝ 繁体位），全名 `name` 可由姓＋名拼出（读面照读，本表只管**写**）。详情页表单因此由
 * 「姓名 / 姓名（繁體）」两个单框改成 **「姓 / 名」两个输入**（`data-person-edit-field`
 * ＝ `family_name` / `given_name`），输入值**同值写入 plain ＋ cht 两键 ⇒ 四键同值**；
 * 两框全空 ⇒ 前端拦（提示「姓與名不可全空」）。
 * 本表随之 **13 → 15**：去 `name` / `name_cht`、加四个姓名键；`dynasty` 早于本单退场
 * （S4-D），服务端写面亦已同步删除 ⇒ **两侧键面逐字同集（15）**。
 * **通称 / 享名（2026-12-03）**：补 `renowned_name` ⇒ 本表 **15 → 16**，与服务端
 * `PERSON_EDIT_ROW_KEYS` 仍**逐字同集（16）**（`name` / `name_cht` / `dynasty` 依旧不出）。
 * ★ 长度上限不在本层复制：一律沿服务端 `PERSON_EDIT_STRING_LIMITS`（四个姓名键各 40 字），
 *   超限由服务端值域门拒（前端只拦「两框全空」这一条服务端无法替前端判的规则）。
 */
export const PERSON_EDITABLE_FIELDS = Object.freeze([
  'family_name',
  'given_name',
  'family_name_cht',
  'given_name_cht',
  /* **通称 / 享名（2026-12-03）**：与服务端 `PERSON_EDIT_ROW_KEYS` 同批补入（15 → 16），
     位置紧随姓名四键、与服务端键序逐字一致（J6 只按集合对拍，但键序照抄便于肉眼对拍）。 */
  'renowned_name',
  'courtesy_name',
  'courtesy_alt_names',
  'art_name',
  'zhaihao',
  'zhaihao_alts',
  'biehao_text',
  'native_place',
  'birth_year',
  'death_year',
  'mature_year',
  'biography'
])

/**
 * **姓名两框的键面**（＝ 上表前四键；**表单只渲染 `family_name` / `given_name` 两个输入**，
 * `*_cht` 两位由输入值同值补齐、无独立输入框）。
 * 为什么单列：`saveEdit` 要对这四键走**专门的成对写入规则**（非空侧写 plain ＋ cht 两键、
 * 空侧一律不送 ⇒「另一侧不动」、两框全空 ⇒ 拦下），与其余字段的「只送改動過的欄」通用
 * 循环分支不同 ⇒ 单点可查、离线可断言。
 */
export const PERSON_NAME_EDIT_FIELDS = Object.freeze([
  'family_name',
  'given_name',
  'family_name_cht',
  'given_name_cht'
])

/**
 * **多值字段（数组欄）面** —— 与服务端 `cloudfunctions/xiai-admin-token/lib/ops.js::PERSON_EDIT_ARRAY_LIMITS`
 * **同集合**（真源在服务端：`courtesy_alt_names` / `zhaihao_alts`，上限 20 项、单项 40 字，
 * 由服务端值域门唯一裁定；**本表只用于形状归一，不复制上限、不改服务端字段表**）。
 *
 * 为什么必须有它：详情页表单对这两个字段送的是 **textarea 多行文本（换行分隔的字符串）**
 * （视图 `saveEdit()` 仍按「数组欄送多行文本」组包）⇒ 而服务端值域门只收 `Array` 或 `null`
 * ⇒ 若原样下发，保存必报 `欄位 X 必須是文字陣列（或 null ＝清除）；本次零寫入。`
 * ⇒ **在唯一写面 `updatePersonInfo` 里单点拆项**（见 `normalizePersonMultiValue`）。
 *
 * **单行字段与多行文本字段（`biehao_text` / `biography`）一律不在本表** ⇒ 它们永远按字符串下发，
 * 绝不会被拆成数组。
 */
export const PERSON_MULTI_VALUE_FIELDS = Object.freeze(['courtesy_alt_names', 'zhaihao_alts'])

/**
 * **多值字段值归一（纯函数；导出以便离线验证 `scripts/verify-person-multi-field.mjs`）。**
 *
 * 形状口径（与服务端 `PERSON_EDIT_ARRAY_LIMITS` 的接受面逐条对齐）：
 *   · **数组** ⇒ 逐项 `String` → `trim` → 去空项（**保序**；去重由服务端裁定，本层不去重）；
 *   · **字符串** ⇒ 按换行拆（`/\r?\n/`，`\n` 与 `\r\n` 同吃）→ 逐项 `trim` → 去空项 ⇒ 数组；
 *     **空串 ⇒ `[]`**（＝清除，与既有「空串 / 空数组 ＝ 清除」口径同义）；
 *   · **`null`** ⇒ `null`（传 `null` 即清除，服务端已有该语义，本层不代改）；
 *   · **其他类型（数字 / 布尔 / 对象）** ⇒ **不猜语义**，按既有单值分支当字符串处理
 *     （`String(value)` 后走同一条拆行路径）——值域最终仍由服务端值域门裁定，本层不代裁；
 *   · **显式 `undefined`** ⇒ `null`（与 `updatePersonInfo` 既有分支同义）。
 *
 * 幂等：归一结果再过一次本函数逐字不变 ⇒ 视图「预填 `join('\n')` → 提交拆项」来回不漂移。
 *
 * @param {*} value 调用方 / 表单原始值
 * @returns {string[]|null} 可直接下发给服务端值域门的形状
 */
export function normalizePersonMultiValue(value) {
  if (value === null || value === undefined) return null
  const parts = Array.isArray(value) ? value : String(value).split(/\r?\n/)
  const out = []
  for (const item of parts) {
    const text = item === null || item === undefined ? '' : String(item).trim()
    if (text !== '') out.push(text)
  }
  return out
}

/**
 * 当前（或指定）账号是否可补充 / 编辑印人信息 —— 详情页据此决定**是否渲染入口**
 * （非管理员 / 游客 / `tmp-` 暂存编号 ⇒ 零渲染、零 DOM 命中）。
 *
 * **单点**：管理员判定唯一取 `services/admin.js::isAdminSession()`（本地会话 `role`）；
 * 显式传 `actor` 时按同一口径核对其 `role`（与 `canReviewPersonProposals` 同形）。
 * **`tmp-` 暂存编号恒不可编辑**（判定单点 `isTempPersonCode`，前缀仍取既有
 * `TEMP_PERSON_ID_PREFIX`）：那行只活在本机镜像、云端 `xiai_persons` 没有它 ⇒ 保存
 * 必然撞服务端存在性门 ⇒ 本机上不许弹一个必然失败的按钮。
 * **它只是渲染门**：真正的授权判据在服务端（令牌验签 ＋ 白名单 ＋ 值域门）。
 * @param {{role?:string}|null} [actor] 缺省取当前登录用户
 * @param {string} [personCode] 详情页路由上的印人编号（缺省 ⇒ 不按编号收窄，旧调用逐字不变）
 * @returns {boolean}
 */
export function canEditPersonInfo(actor, personCode) {
  if (isTempPersonCode(personCode)) return false
  if (actor === undefined || actor === null) return isAdminSession()
  return actor !== null && actor !== undefined && actor.role === 'admin'
}

/**
 * **补充 / 编辑印人信息**（管理员；服务端权威落 `xiai_persons`）。
 *
 * 判定顺序（拒绝即**零写入**）：① 管理员渲染门 → ② 载荷构造（**只挑白名单键**；
 * `person_id` 必填）→ ③ `admin.js::adminWriteGate('updatePerson', …)`
 * （取证 → 过门；服务端依次跑**封闭键面 → 值域门 → 身份门 → 读行 → 存在性门 → 写入**）。
 *
 * @param {object} fields 载荷面：`person_id` ＋ 16 个可写字段（**未传的键 ＝ 不改**；
 *   空串 / 空数组 ＝ 清除）。数组欄（`PERSON_MULTI_VALUE_FIELDS`）在本层**单点拆项**：
 *   多行文本字符串 ⇒ 数组、空串 ⇒ `[]`、`null` ⇒ `null`（见 `normalizePersonMultiValue`）
 * @returns {Promise<{ok:true, row:object, changed:string[]}
 *                  |{ok:false, reason:string, message:string}>} **恒不抛**
 */
export async function updatePersonInfo(fields) {
  /* ① 管理员门（服务层与渲染门同源；服务端另有一道，双保险）。 */
  if (!canEditPersonInfo()) {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以編輯印人信息；本次零寫入。` }
  }
  const source = fields !== null && typeof fields === 'object' && !Array.isArray(fields) ? fields : {}
  /* ② 载荷构造：只挑白名单键；`person_id` 必填；其余键**缺席即不改**。 */
  const payload = {}
  const rawId = Object.prototype.hasOwnProperty.call(source, 'person_id') ? source.person_id : null
  payload.person_id = rawId === null || rawId === undefined ? '' : String(rawId).trim()
  if (payload.person_id === '') {
    return { ok: false, reason: 'MISSING_REQUIRED', message: '缺少印人標識（person_id）；本次零寫入。' }
  }
  for (const key of PERSON_EDITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    const value = source[key]
    /* **数组欄单点拆项**：视图对 `courtesy_alt_names` / `zhaihao_alts` 送的是换行分隔的多行文本
       字符串 ⇒ 服务端值域门只收 `Array` / `null` ⇒ 必须在此拆成数组，否则必拒（零写入）。
       **只走本表**（`PERSON_MULTI_VALUE_FIELDS` ＝ 服务端 `PERSON_EDIT_ARRAY_LIMITS` 同集合）⇒
       `biehao_text` / `biography` 等多行文本字段**不入本支**，照旧按字符串下发。 */
    if (PERSON_MULTI_VALUE_FIELDS.indexOf(key) !== -1) {
      payload[key] = normalizePersonMultiValue(value)
      continue
    }
    if (Array.isArray(value)) {
      payload[key] = value.map((item) => (item === null || item === undefined ? '' : String(item)))
      continue
    }
    payload[key] = value === undefined ? null : value === null ? null : String(value)
  }
  /* ③ 过门（**服务端原文透传**；本层不改写 `reason` / `message`、不造第二套文案）。 */
  let gate = null
  try {
    gate = await adminWriteGate('updatePerson', payload, { readoutKeys: ['changed'] })
  } catch {
    gate = null
  }
  if (!gate || gate.ok !== true) {
    return {
      ok: false,
      reason: (gate && gate.reason) || 'STORAGE_UNAVAILABLE',
      message: (gate && gate.message) || `${ADMIN_LABEL}寫入服務暫不可用；本次零寫入。`
    }
  }
  const row = gate.row !== null && typeof gate.row === 'object' ? gate.row : null
  if (row === null) {
    /* 服务端放行却没回权威行 ⇒ **不当成功**（不编造行、不谎报写入）。 */
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: '雲端未回傳更新後的印人行；本次結果不予採信；本次零寫入。' }
  }
  return { ok: true, row, changed: Array.isArray(gate.changed) ? gate.changed : [] }
}
