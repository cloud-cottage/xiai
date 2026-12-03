'use strict'
/**
 * 玺爱 · 管理员写面 · **权威落盘**（写面 Phase 2：勘误审核 `reviewCorrection`）
 * ----------------------------------------------------------------------------
 * 本文件是**本函数唯一的持久化路径**（静态扫描判据：`collection(` 只在本文件出现，
 * 且集合名一律 `^xiai_` ⇒ **绝不碰 liwu 集合**）。
 *
 * 硬口径（逐条）：
 *   ① **审核人身份以服务端为准** ✗ 不采信前端自称：`identity` 由 `index.js` 从**令牌声明**派生
 *      （`uid = uidOf(sub)`＝`u-<手机号>`、`phone = sub`），载荷里的任何身份类键一律 ⇒ `INVALID_FIELD`；
 *   ② **判定全部在写之前**（载荷键面 / 单号 / 决定值域 / 理由长度 / 私有行存在性 / 状态门 /
 *      采纳值域门 —— 任一不过 ⇒ 返回拒绝，**不触库写**）；读私有行不是写；
 *   ③ **落库用管理端凭据**（`@cloudbase/node-sdk` 在函数运行环境内取凭据，**不入仓、不下发前端**）；
 *      `xiai_corrections` 的 ACL 是 `PRIVATE` ⇒ **只能这样写**，前端直连 SDK 写必被拒；
 *      新公开集合 `xiai_corrections_public` 是**脱敏投影**（**零身份字段**：无 userId / user_id /
 *      user_phone / reviewer_id / identity_source / basis / created_at），供全站只读展示；
 *   ④ **本文件不写任何密钥 / 手机号 / 验证码字面值**；`reviewer_id` 只落**派生结果**（`u-<手机号>`）；
 *   ⑤ **失败一律结构化**、**不抛未捕获异常**（异常由 `index.js` 转 `STORAGE_UNAVAILABLE`，
 *      **绝不伪装 `FORBIDDEN`**）。
 */

const { REASONS, deny, normalizePhone, isDocNotExistError } = require('./config.js')
/* **识别编码（sid / fid）纯函数单点**：`lib/codeId.js` 与前端 `src/utils/codeId.js`、
   `xiai-user-token/lib/codeId.js` **三副本逐字节相同**（`cmp` 自证；R-7 要求 admin 侧也落一份）。
   本文件只 `require` 它（纯函数、零 SDK、零存储）。 */
const codeId = require('./codeId.js')
/* **成熟年代（本單）**：管理员编辑面的 **CARD 主库写客户端**（精简单写件：只写 `mature_year` 一个键）。
   密钥 / 基址取法**照 `xiai-user-token/lib/cardApi.js` 同一条链**（env → 集合 `xiai_server_secrets#card_api`），
   读点由本文件注入（**不新造第二套密钥读取方式**）；本文件自身零集合句柄、零域名字面。 */
const cardPersonWrite = require('./cardPersonWrite.js')
/* **V6-a**：调用者平台会话身份判权（additive）；标记 / 可用判据单点自 `sessionAuthority.js`。 */
const { IDENTITY_SOURCES, isSessionIdentity, identitySourceOf, identityUsable, setAuthApiChannelProvider } = require('./sessionAuthority.js')

/* ---------------------------------------------------------------------------
   **V6-a 探测（additive）**：`sessionProbe` 的诊断通道读取器 —— **本单修正**：自两 `index.js` **迁回本文件**
   （`lib/ops.js`），使 `index.js` 保持**零 SDK 字面**、**恢复 C3 / C6 / A15 三条静态门**；
   探针语义与两 `sessionAuthority.js` 副本逐字节同不变。本文件因此＝两个写面函数**唯一的 SDK 落点**。
   口径：**延迟 require ＋ 懒解析**（离线 / 无 SDK ⇒ 通道为 null ⇒ 探针三读数零值回显；解析只发生一次、
   且只在探针被调时发生）；通道在探针内**只读**使用（`getAuthContext` 只解析 context 形状与环境注入、
   零网络零写入）、**绝不参与任何判权路径**；任何失败都被探针的 try/catch 与 3s 超时护栏兜住 ⇒ 不影响写面主路。
   --------------------------------------------------------------------------- */

let authApiChannelResolved = false
let authApiChannel = null

/** 会话探针的诊断通道读取器（**同步**返回 `channel | null`；懒解析、只解析一次；抛错由探针侧兜零值）。 */
function resolveAuthApiChannel() {
  if (!authApiChannelResolved) {
    authApiChannelResolved = true
    try {
      const tcb = require('@cloudbase/node-sdk')
      const envId = process.env.TCB_ENV || process.env.SCF_NAMESPACE || process.env.CLOUDBASE_ENV_ID || ''
      authApiChannel = (envId ? tcb.init({ env: envId }) : tcb.init()).auth()
    } catch {
      authApiChannel = null
    }
  }
  return authApiChannel
}

setAuthApiChannelProvider(resolveAuthApiChannel)

/**
 * 集合白名单（封闭；**一律 `xiai_` 前缀**）。
 * 私有真源映射 ＝ `src/data/storage.js` 的 `STORAGE_KEYS.corrections`（'corrections'）＋ `xiai_` 前缀；
 * `correctionsPublic` 为本单**新增**的公开只读脱敏投影集合。
 */
const COLLECTIONS = Object.freeze({
  corrections: 'xiai_corrections',
  correctionsPublic: 'xiai_corrections_public',
  /* **V6-a 新增**：平台会话身份 → 角色（服务器私有；判权读点，见 `readRoleRow`）。 */
  roles: 'xiai_roles',
  /* **印人（person-model §2 / §3）**：正式印人（canonical；**只经采纳路径写**）＋ 提案 / 审核行。 */
  persons: 'xiai_persons',
  personProposals: 'xiai_person_proposals',
  /* **印人批 2 前置（v1.54｜§3.54.14 / §4.1.16）**：外部批量导入暂存 / PENDING 集合
     （单写者；只经外部导入通道与采纳路径写；不开放任何直写入口）。 */
  personImports: 'xiai_person_imports',
  /* **印章批 3（v1.55｜§3.55 ＋ §4.1.17）**：印章外部批量導入暫存集合（單寫者；只經外部導入
     通道與採納路徑寫；不開放任何直寫入口），以及**既有正式落點** `seals` / `faces`（採納整條落）
     與影像讀面 `images`（採納時逐條校驗引用對象存在）。 */
  sealImports: 'xiai_seal_imports',
  seals: 'xiai_seals',
  faces: 'xiai_faces',
  images: 'xiai_images',
  /* **CARD 主庫憑證（成熟年代本單）**：`xiai_server_secrets`（`xiai_` 前綴；**服務端專屬私有**）
     —— 与 `xiai-user-token/lib/ops.js::COLLECTIONS.serverSecrets` **同名同值**（同一集合，
     两个云函数各按自己的集合表读同一份凭据）。本文件只**讀**其中 `card_api` 文檔的
     `key` / `base_url` 兩字段；**零寫入口**、**不進**任何客户端云读面。 */
  serverSecrets: 'xiai_server_secrets'
})

/** 勘误三态（与 `src/services/corrections.js::CORRECTION_STATUS` **逐字同值**）。 */
const CORRECTION_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED'
})

/** 旧决定字面值 → 规范值（与数据层 `LEGACY_CORRECTION_STATUS` **同口径**：`APPROVED` 按采纳兼容）。 */
const LEGACY_DECISION = Object.freeze({ APPROVED: 'ACCEPTED' })

/** 允许的两种终端决定（可迁移值；此外一律 `INVALID_VALUE` ＋ 零写入）。 */
const DECISIONS = Object.freeze(['ACCEPTED', 'REJECTED'])

/** 印人提案三态（与 `src/services/persons.js::PERSON_STATUS` 逐字同值）。 */
const PERSON_PROPOSAL_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED'
})

/** 印人提案审核载荷允许键（**封闭键面**：单号 / 决定 / 理由）。 */
const PERSON_REVIEW_ALLOWED_KEYS = Object.freeze(['proposal_id', 'decision', 'note'])

/* **印人批 2 前置（v1.54｜§3.54.14 / §3.54.15）**：外部批量导入审核（管理员批量采纳通道）。 */

/** 外部导入行三态（与 `src/services/persons.js::PERSON_IMPORT_STATUS` 逐字同值）。 */
const PERSON_IMPORT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED'
})

/** 外部导入审核载荷允许键（**封闭键面**：批次 / 单行 / 决定 / 理由）。 */
const PERSON_IMPORT_REVIEW_ALLOWED_KEYS = Object.freeze(['batch_id', 'import_id', 'decision', 'note'])

/* ============================================================================
   **印人信息補充 / 編輯（本單）**：管理员直写 `xiai_persons` 的**封闭键面** ＋ **值域门**
   ----------------------------------------------------------------------------
   硬口径（逐条）：
     ① 载荷 **恰一身份键** `person_id` ＋ 16 个可写字段（下两表的并集）；**封闭** ——
        任何不在键面内的键（含固定属性 / 溯源 / 身份类键）⇒ `INVALID_FIELD` ＋ 零写入，
        文案**逐字指名**每一个越界键（不静默丢键）。
     ② 值域门**全部在写之前**：单值字段 trim 后逐字段长度上限；数组字段项数上限 ＋
        每项长度上限 ＋ **去重保序** ＋ **去空项**；一律禁 `<` / `>`（防注入）与
        制表符／换行回车**以外**的控制字符（`biehao_text` / `biography` 额外允许换行回车）。
     ③ **空串 / 空数组 ＝ 清除**（单值落 `null`、数组落 `[]`，与仓内现形一致）；
        **未传该键 ＝ 不改**（二者严格区分）。
     ④ 零新增 `reason`：一律沿用 `lib/config.js::REASONS` 的既有冻结字面值。
   ============================================================================ */

/** `updatePerson` 载荷的**唯一身份键**（恰一；缺 / 空 ⇒ `MISSING_REQUIRED`）。 */
const PERSON_EDIT_ID_KEY = 'person_id'

/** 可写**单值**字段 → 长度上限（trim 后逐字段判定）。
 *  **姓名落点改判（本单）**：去 `name` / `name_cht` / `dynasty`，加**拆分四键**
 *  `family_name` / `given_name` / `family_name_cht` / `given_name_cht`（各 40 字，与原
 *  `name` 同尺）—— CARD 真源是这四键，全名 `name` 由姓＋名拼出、**不再可写**；
 *  `dynasty` 由本单从服务端写面删除（S4-D 只删了客户端，至此**两侧逐字同集**）。
 *  **成熟年代（上一单）**：`mature_year: 20` —— 与 `birth_year` / `death_year` 同一条
 *  **字符串值域路径**（长度 / 尖括号 / 控制字符；本表**不设**整数型门，口径与既有年份字段逐字一致）。
 *  **通称 / 享名（2026-12-03）**：`renowned_name: 40` —— 长度与 `name` / 姓名四键同尺，
 *  走同一条单值字符串值域路径；空串 / `null` ＝ 清除（走 CARD `clear` 显式通道）。
 *  ⇒ `PERSON_EDIT_ALLOWED_KEYS` 与 `PERSON_EDIT_ROW_KEYS` 由本表派生，**15 → 16**。 */
const PERSON_EDIT_STRING_LIMITS = Object.freeze({
  family_name: 40,
  given_name: 40,
  family_name_cht: 40,
  given_name_cht: 40,
  /* **通称 / 享名（2026-12-03）**：紧贴姓名四键（同为「名」面）；长度与 `name` 同尺 40。 */
  renowned_name: 40,
  courtesy_name: 40,
  art_name: 40,
  zhaihao: 40,
  native_place: 60,
  biehao_text: 1000,
  biography: 5000,
  birth_year: 20,
  mature_year: 20,
  death_year: 20
})

/** 可写**数组**字段 → 项数上限（传非数组 ⇒ `INVALID_VALUE`）。 */
const PERSON_EDIT_ARRAY_LIMITS = Object.freeze({
  courtesy_alt_names: 20,
  zhaihao_alts: 20
})

/** 数组**每项**长度上限（trim 后）。 */
const PERSON_EDIT_ARRAY_ITEM_LIMIT = 40

/** 允许换行 / 回车的字段（**仅此两个**；其余单值字段一律单行）。 */
const PERSON_EDIT_MULTILINE_KEYS = Object.freeze(['biehao_text', 'biography'])

/** `updatePerson` 的**封闭键面**（身份键 ＋ 16 个可写字段；本單：姓名四键替 `name` / `name_cht`、`dynasty` 删除）。 */
const PERSON_EDIT_ALLOWED_KEYS = Object.freeze([
  PERSON_EDIT_ID_KEY,
  ...Object.keys(PERSON_EDIT_STRING_LIMITS),
  ...Object.keys(PERSON_EDIT_ARRAY_LIMITS)
])

/** 回包 `row` 的**白名单字段面**（＝16 个可写字段；**零内部 / 溯源 / 身份键**）。 */
const PERSON_EDIT_ROW_KEYS = Object.freeze([
  ...Object.keys(PERSON_EDIT_STRING_LIMITS),
  ...Object.keys(PERSON_EDIT_ARRAY_LIMITS)
])

/**
 * `updatePerson` 的**明令禁写键**（防御性登记 ⇒ 拒绝文案可逐字指名）。
 * 与 `IDENTITY_KEYS` 的区别：本表是**印人行的固定属性 / 溯源键**（`_id` / `code` / `card_id` …），
 * `IDENTITY_KEYS` 是**身份类键**（`uid` / `phone` / `userId` …）；两者并集才构成「逐字指名」的判据。
 */
const PERSON_EDIT_FORBIDDEN_KEYS = Object.freeze([
  '_id',
  'id',
  'code',
  'card_id',
  'created_by',
  'created_at',
  'proposal_id',
  'name_source',
  'source',
  'source_id'
])

/* **印章批 3（v1.55｜§3.55 ＋ §4.1.17）**：印章外部批量導入審核通道（管理员写面）。
   与 `src/data/seed.js` / `src/services/seals.js` / `xiai-user-token/lib/ops.js` 的冻结面**逐字同值**。 */

/** 印章導入行三态（与 `src/services/seals.js::SEAL_IMPORT_STATUS_EXPORT` / `seed.js::SEAL_IMPORT_STATUS` 逐字同值）。 */
const SEAL_IMPORT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED'
})

/** 印章编号前缀（与 `src/data/db.js::SEAL_STAMP_ID_PREFIX` 逐字同值）。 */
const SEAL_STAMP_ID_PREFIX = 'XA'

/** 印章導入行**印章級字段面**（逐字沿 `src/data/seed.js::SEAL_IMPORT_SEAL_FIELDS`；不另立第二套）。 */
const SEAL_IMPORT_SEAL_FIELDS = Object.freeze([
  'seal_name',
  'dynasty',
  'seal_type',
  'seal_style',
  'material',
  'shape',
  'author',
  'transcription'
])

/** 印章導入行**印面級字段面**（每印面；含影像引用键 / 摘要；边款 `kind=EDGE` 须在列）。 */
const SEAL_IMPORT_FACE_FIELDS = Object.freeze([
  'kind',
  'seal_name',
  'dynasty',
  'seal_type',
  'face_style',
  'seal_class',
  'author',
  'author_person_id',
  'transcription',
  'image_storage_key',
  'image_sha256',
  'image_bytes',
  'image_mime',
  /* **影面新增鍵**（E-2｜对齐 `src/data/seed.js` / `xiai-user-token` 副本）：`image_source_kind`
     （`yt` / `ytsw` / `yzbk`；**值域不封閉**、原样收）。 */
  'image_source_kind'
])

/**
 * **印章導入行「源側擴面」字段真源副本（恰 51 鍵）** —— 与
 * `src/data/seed.js::SEAL_IMPORT_SOURCE_FIELDS` / `xiai-user-token/lib/ops.js` 的冻结面**逐字同值**
 * （本次收口：末次擴面單遗留于此副本未同步）。
 */
const SEAL_IMPORT_SOURCE_FIELDS = Object.freeze([
  'source_seal_id',
  'seal_uri',
  'category',
  'seal_wen',
  'seal_wen_chs',
  'seal_wen_pinyin',
  'seal_wen_wzly',
  'seal_wen_wzly_chs',
  'seal_wen_yssw',
  'seal_wen_yssw_chs',
  'seal_wen_wyz',
  'seal_wen_zjsw',
  'seal_wen_zjsw_chs',
  'seal_ys_xz',
  'seal_ys_label',
  'seal_ys_kf',
  'seal_ys_st',
  'seal_zyz',
  'seal_yz',
  'seal_yz_person_name',
  'seal_yz_person_name_chs',
  'seal_yz_name',
  'seal_yz_ref_id',
  'seal_yzzkz',
  'seal_yzzkz_chs',
  'seal_yzzkz_id',
  'seal_bk',
  'seal_bk_chs',
  'seal_bkzkz',
  'seal_bkzkz_chs',
  'seal_bkzkz_id',
  'as_book_id',
  'related_book',
  'seal_yt_url',
  'seal_ytsw_url',
  'seal_yzbk_url',
  'seal_yzqt_url',
  'seal_threed_url',
  'seal_title',
  'seal_title_chs',
  'seal_org',
  'seal_org_name',
  'seal_cz',
  'seal_cc',
  'seal_ly',
  'seal_yn',
  'seal_yksj_lsjn',
  'seal_yksj_lsjn_chs',
  'seal_yksj_gyjn',
  'audit_status',
  'misc'
])

/** 源側擴面中**對象（或 `null`）** 的字段（原样落；与 seed / user-token 副本同值）。 */
const SEAL_IMPORT_SOURCE_OBJECT_FIELDS = Object.freeze(['misc'])

/** 印章导入审核载荷允许键（**封闭键面**：批次 / 单行 / 决定 / 理由）。 */
const SEAL_IMPORT_REVIEW_ALLOWED_KEYS = Object.freeze(['batch_id', 'import_id', 'decision', 'note'])

/** 印人编号前缀（与 `src/data/seed.js::PERSON_CODE_PREFIX` 逐字同值）。 */
const PERSON_CODE_PREFIX = 'PR'

/**
 * 可勘误字段表（键 → 上屏顯示名）。
 * **真源 ＝ `src/services/corrections.js::MARKABLE_FIELDS`**；本表是**服务端副本**
 * （服务端要自己填 `field_label`，不能采信客户端给的显示名）。
 * ⇒ 该「同值」由 `scripts/verify-admin-review-op.mjs` 的 `D2` **机械断言**（两表逐字相等），
 *   新增字段时两处必须同改，否则断言立即失败（**不让副本静默漂移**）。
 */
const MARKABLE_FIELDS = Object.freeze({
  seal_name: '內容',
  dynasty: '朝代',
  seal_type: '印面內容',
  face_style: '印面風格',
  seal_class: '大類',
  author: '作者',
  transcription: '印文釋義'
})

/* ---------------------------------------------------------------------------
   值域真源副本（**采纳**时必须 ∈ 真源 —— 与数据层 `writeCorrectionDecision`
   的第二道门 R-20 / R-30 / R-31 同口径）。
   真源 ＝ `src/data/seed.js` 的 `DYNASTY_OPTIONS` / `FACE_CONTENT_OPTIONS` / `FACE_STYLE_OPTIONS`；
   本处是服务端副本，由 `scripts/verify-admin-review-op.mjs` 的 `D4` **逐字断言相等**（不让副本漂移）。
   --------------------------------------------------------------------------- */
const DYNASTY_OPTIONS = Object.freeze([
  '商周暨春秋',
  '戰國',
  '秦',
  '漢',
  '魏晉',
  '隋唐',
  '宋元',
  '明早中期',
  '晚明',
  '清初',
  '清中期',
  '晚清',
  '民國',
  '新中國',
  '當代'
])

const FACE_CONTENT_OPTIONS = Object.freeze([
  '官印',
  '私印',
  '姓名印',
  '齋館印',
  '鑑藏印',
  '吉語印',
  '肖形印',
  '花押印',
  '閒章'
])

const FACE_STYLE_OPTIONS = Object.freeze([
  '三晉古璽',
  '楚古璽',
  '燕古璽',
  '齊古璽',
  '秦印',
  '漢白文鑄印',
  '漢玉印',
  '將軍急就章',
  '漢朱文',
  '朱白相間印',
  '魏晉印',
  '隋唐九疊篆印',
  '元朱文',
  '浙派',
  '鄧派',
  '歙派',
  '吳讓之印風',
  '趙之謙印風',
  '黃牧甫印風',
  '吳昌碩印風',
  '趙叔孺印風',
  '陳巨來印風',
  '來楚生印風'
])

/* 【大類】值域真源副本（真源 ＝ `src/data/seed.js::SEAL_CLASS_OPTIONS`；3 值封闭集合）。 */
const SEAL_CLASS_OPTIONS = Object.freeze(['古璽', '流派印', '雜項'])

/** 需值域门约束的字段 → 冻结真源（逐字段一对一；其余字段不受第二道门约束）。 */
const VALUE_DOMAINS = Object.freeze({
  dynasty: DYNASTY_OPTIONS,
  seal_type: FACE_CONTENT_OPTIONS,
  face_style: FACE_STYLE_OPTIONS,
  seal_class: SEAL_CLASS_OPTIONS
})

/** 载荷允许键（**固定属性 / 身份类键都不在其中**）。 */
const ALLOWED_KEYS = Object.freeze(['correction_id', 'decision', 'note'])

/**
 * 明令不可由载荷提供的业务键（防御性登记 ⇒ 报告里可逐字列出；不在 `ALLOWED_KEYS` 里即已拒绝，
 * 本表用于**把「身份类键」与「普通未知键」在文案上分开**，便于排障与取证）。
 */
const IDENTITY_KEYS = Object.freeze([
  'userId',
  'user_id',
  'user_phone',
  'uid',
  'phone',
  'role',
  'status',
  'created_at',
  'reviewed_at',
  'reviewer_id',
  'rewarded_at',
  'identity_source',
  'review_note'
])

/**
 * **公开投影明令禁止的键**（真正的身份面 ＋ 用户自由文本 `basis`）。
 * 公开集合是「**零身份字段**」的脱敏投影 ⇒ 其键面必须与本表**交集为空**
 * （由 `scripts/verify-admin-review-op.mjs` 的 `D4` / `B2c` 机械断言）。
 * 与 `IDENTITY_KEYS` 的区别：后者是**载荷防御性登记**（面更宽，含 `status` / `reviewed_at`
 * 一类**服务端受控**键 —— 它们会正常出现在投影里，只是不接受载荷提供）；本表只取「身份 / 私密」面。
 */
const IDENTITY_PROJECTION_KEYS = Object.freeze([
  'userId',
  'user_id',
  'user_phone',
  'uid',
  'phone',
  'reviewer_id',
  'identity_source',
  'basis'
])

/** 驳回理由上限（与数据层 `writeCorrectionDecision` / 服务层 `MAX_REVIEW_NOTE_LENGTH` **同值**）。 */
const MAX_NOTE_LENGTH = 200

/** 勘误单号上限（防无界；超限 ⇒ `INVALID_VALUE`）。 */
const MAX_ID_LENGTH = 128

/**
 * 公开只读投影行字段面（**封闭**；**零身份字段**）。
 * 由 `scripts/verify-admin-review-op.mjs` 的 `A?`/`D5` 机械断言：投影键集恒等本表，
 * 且与 `IDENTITY_KEYS` 交集为空（**任何身份字段都进不了公开集合**）。
 */
const PUBLIC_PROJECTION_KEYS = Object.freeze([
  'correction_id',
  'faceId',
  'sealId',
  'stamp_id',
  'field',
  'field_label',
  'value',
  'status',
  'reviewed_at',
  'updated_at',
  'schema'
])

/** 公开投影 schema 版本（投影行的自述版本；读面据此判形态）。 */
const PUBLIC_SCHEMA = 'xiai-corrections-public-v1'

/** 公开投影行 id 前缀（`cp-<勘误单号>` ⇒ **确定性**，同单重放恒同一行 ⇒ 天然幂等 upsert）。 */
const PUBLIC_ID_PREFIX = 'cp-'

/* ---------------------------------------------------------------------------
   DB 注入缝（**离线自检 / 宿主用**；生产不注入 ⇒ 走真实 `@cloudbase/node-sdk`）
   --------------------------------------------------------------------------- */

let dbProvider = null

/**
 * 注入 DB 实现（`() => database`；传非函数 ⇒ 清除注入）。
 * @param {null|function():object} fn
 */
function setOpsDbProvider(fn) {
  dbProvider = typeof fn === 'function' ? fn : null
}

/** 是否已注入（诊断读数用，**不含任何凭据**）。 */
function opsDbInjected() {
  return dbProvider !== null
}

/**
 * 取 DB 句柄。
 * 凭据来源：**函数运行环境注入的角色凭据**（node-sdk 自行读取）——本文件**不传任何密钥**；
 * envId 取运行期环境变量（缺位 ⇒ 交给 SDK 的「当前环境」语义，**不写死**）。
 */
function resolveDb() {
  if (dbProvider) return dbProvider()
  /* 延迟 require：离线自检（注入 DB）时**不需要**装 `@cloudbase/node-sdk`。 */
  const tcb = require('@cloudbase/node-sdk')
  const envId = process.env.TCB_ENV || process.env.SCF_NAMESPACE || process.env.CLOUDBASE_ENV_ID || ''
  const app = envId ? tcb.init({ env: envId }) : tcb.init()
  return app.database()
}

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/** 归一化一行 `where(...).get()` / `doc(...).get()` 的返回（兼容 `{data:[...]}` 与裸数组）。 */
function rowsOf(result) {
  if (Array.isArray(result)) return result
  if (result && Array.isArray(result.data)) return result.data
  if (result && result.data && typeof result.data === 'object') return [result.data]
  return []
}

/** 归一化 `where(...).update(...)` 的返回为「受影响行数」（读不出 ⇒ `null`，不作强判）。 */
function updatedCountOf(result) {
  if (!result || typeof result !== 'object') return null
  const candidates = [result.updated, result.modified, result.matched, result.data && result.data.updated]
  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value)
  }
  return null
}

/**
 * **CARD 憑據讀點（注入給 `lib/cardPersonWrite.js`；成熟年代本單）** —— 取法**与
 * `xiai-user-token/lib/ops.js` 的同名读点逐字同链**（**不新造第二套**）：
 *   ① `process.env.CARD_API_KEY` / `CARD_API_URL`（由 `cardPersonWrite` 自己先讀，這裡只管 ②）；
 *   ② 集合 `xiai_server_secrets` 文檔 `card_api` 的 `key` / `base_url` 兩字段。
 * **讀不到 ⇒ 空串 ⇒ `CONFIG_MISSING` ⇒ 整单拒（零本地写）**（fail-closed：**绝不静默降级成
 * 「只写 xiai 本地」**）。本读点**不回吐、不打印**密钥。
 * ⇒ 本文件是 admin 侧**唯一**持有集合句柄的地方，`cardPersonWrite` 因此零集合句柄字面。 */
cardPersonWrite.setCardSecretProvider(async () => {
  const reply = await resolveDb().collection(COLLECTIONS.serverSecrets).doc('card_api').get()
  const rows = rowsOf(reply)
  const row = rows.length > 0 && rows[0] && typeof rows[0] === 'object' ? rows[0] : {}
  return { key: text(row.key), base_url: text(row.base_url), source: 'collection' }
})

/**
 * **CARD 主库写失败 ⇒ 整单拒（零本地写入）**（成熟年代本單；`updatePerson` 的⑤-b 分支专用）。
 *
 * `reason` 沿用本函数**既有冻结表**（`lib/config.js::REASONS` 恰 5 值，**零新增字面值**）取
 * `STORAGE_UNAVAILABLE` —— CARD 是印人字段的**权威主库**，其不可写即「权威存储不可用」；
 * **绝不**伪装 `FORBIDDEN`。文案繁體、如實、只回**结构化诊断码**（`CONFIG_MISSING` /
 * `UPSTREAM_ERROR` / `INVALID_ARG` / `NOT_FOUND` …），**不回吐密钥、不回吐请求体**。
 * @param {{ok:false, code?:string}} cardResult `lib/cardPersonWrite.js` 的失败回包
 * @returns {{ok:false, reason:string, message:string}}
 */
function cardEditCardDenial(cardResult) {
  const code = text(cardResult && cardResult.code) || 'UPSTREAM_ERROR'
  return deny(
    REASONS.STORAGE_UNAVAILABLE,
    `印人主庫（CARD）寫入失敗，本次整單拒絕、零本地寫入；請稍後重試。（診斷：${code}）`
  )
}

/* ---------------------------------------------------------------------------
   读私有行（**只读、非写**）——审核判定的依据
   --------------------------------------------------------------------------- */

/**
 * 按勘误单号读**私有**行（`xiai_corrections`）。
 * 先按业务键 `id` 检索；未命中再按文档 `_id` 兜底（兼容以文档 id 直接落库的历史行）。
 * **只读**：不产生任何写入。
 * @param {string} correctionId
 * @returns {Promise<{row:object, match:object}|null>} `match` ＝ 命中所用的检索式（更新时复用同一检索式）
 */
async function readCorrectionRow(correctionId) {
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.corrections)
  const byId = await collection.where({ id: correctionId }).get()
  const rowsById = rowsOf(byId)
  if (rowsById.length > 0) return { row: rowsById[0], match: { id: correctionId } }
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余照旧上抛（绝不把真故障吞成「无行」）。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(correctionId).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return { row: rowsByDoc[0], match: { _id: correctionId } }
  return null
}

/**
 * **V6-a**：按平台会话 uid 读**角色行**（集合 `xiai_roles`；判权读点、**只读**）。
 * 先按等值键 `uid` 检索；未命中再按文档 `_id` ＝ uid 兜底。**读失败 ⇒ 抛错**（由
 * `sessionAuthority.resolveSessionAuthority` 转 `STORAGE_UNAVAILABLE`，**绝不伪装 `FORBIDDEN`**）；
 * **无行 ⇒ 返回 `null`**（由判权侧 fail-closed 处理）。
 * @param {string} uid 平台会话 uid
 * @returns {Promise<object|null>}
 */
async function readRoleRow(uid) {
  const id = text(uid)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.roles)
  const byField = await collection.where({ uid: id }).get()
  const rowsByField = rowsOf(byField)
  if (rowsByField.length > 0) return rowsByField[0]
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余（连接 / 权限 / 5xx …）照旧上抛，绝不把真存储故障吞成「无行」。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return rowsByDoc[0]
  return null
}

/**
 * **印人读点（person-model §4.1 / §4.2；只读）**：按 `id` / `code` / 文档 `_id` 兜底读正式印人行。
 * @param {string} ref 引用（`author_person_id` 或印人 id / code）
 * @returns {Promise<object|null>}
 */
async function readPersonRow(ref) {
  const id = text(ref)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.persons)
  const byId = await collection.where({ id }).get()
  const rowsById = rowsOf(byId)
  if (rowsById.length > 0) return rowsById[0]
  const byCode = await collection.where({ code: id }).get()
  const rowsByCode = rowsOf(byCode)
  if (rowsByCode.length > 0) return rowsByCode[0]
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余（连接 / 权限 / 5xx …）照旧上抛，绝不把真存储故障吞成「无行」。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return rowsByDoc[0]
  return null
}

/* ---------------------------------------------------------------------------
   **印人信息編輯（本單）**：读点 ＋ 值域门纯函数 ＋ 回包投影（**零写入**；写只经 `plan`）
   --------------------------------------------------------------------------- */

/**
 * **印人信息編輯读点（只读）**：按 `id` / `code` / `card_id` / 文档 `_id` 逐次试，
 * 命中即回 `{row, match}`（`match` ＝ 命中所用检索式；更新时复用同一检索式 ⇒ 幂等）。
 * **只读**：不产生任何写入。读失败（网络 / 内部）⇒ **抛**（由 `index.js` 转
 * `STORAGE_UNAVAILABLE`，绝不伪装 `FORBIDDEN`）。
 * @param {string} personId 印人标识（`PR…` / `id` / `code` / CARD 九位号）
 * @returns {Promise<{row:object, match:object}|null>}
 */
async function readPersonRowForEdit(personId) {
  const id = text(personId)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.persons)
  const attempts = [{ id }, { code: id }, { card_id: id }]
  for (const match of attempts) {
    const rows = rowsOf(await collection.where(match).get())
    if (rows.length > 0) return { row: rows[0], match }
  }
  /* doc() 兜底（与本文件其余读点同口径）：只吞「不存在」类，其余照旧上抛。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return { row: rowsByDoc[0], match: { _id: id } }
  return null
}

/** 是否数组可写字段。 */
function isPersonEditArrayKey(key) {
  return Object.prototype.hasOwnProperty.call(PERSON_EDIT_ARRAY_LIMITS, key)
}

/**
 * **控制字符门**：制表符一律放行；换行 / 回车**只**在多行字段放行；
 * 其余 C0 控制字符与 DEL **一律拒绝**。
 * @param {string} value 已 trim 的值
 * @param {boolean} allowBreak 是否多行字段
 * @returns {{index:number, code:number}|null} `null` ＝ 通过
 */
function personEditControlCharOf(value, allowBreak) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    const isControl = code < 0x20 || code === 0x7f
    if (!isControl) continue
    const char = value.charAt(index)
    if (char === '\t') continue
    if (allowBreak && (char === '\n' || char === '\r')) continue
    return { index, code }
  }
  return null
}

/** 数组现值归一（逐项 trim、去空、**去重保序**）；非数组 ⇒ `[]`。 */
function personEditArrayOf(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const entry = text(item)
    if (entry !== '' && out.indexOf(entry) === -1) out.push(entry)
  }
  return out
}

/**
 * 行内某字段的**规范现值**（比较与回包投影共用，**不另立第二套**）。
 * 单值：`null` ⇔ 空；数组：归一后的数组。
 */
function personEditValueOf(row, key) {
  const raw = row && typeof row === 'object' ? row[key] : undefined
  if (isPersonEditArrayKey(key)) return personEditArrayOf(raw)
  const value = text(raw)
  return value === '' ? null : value
}

/**
 * **回包 `row` 投影**（**封闭键面**：15 个白名单字段 ＋ `_id` ＋ `updated_at`）。
 * 任何内部 / 溯源 / 身份键（`code` / `card_id` / `created_by` / `source` …）**一律不外传**。
 */
function projectPersonEditRow(row) {
  const source = row && typeof row === 'object' ? row : {}
  const out = {}
  PERSON_EDIT_ROW_KEYS.forEach((key) => {
    out[key] = personEditValueOf(source, key)
  })
  out._id = source._id === undefined ? null : source._id
  out.updated_at = source.updated_at === undefined ? null : source.updated_at
  return out
}

/**
 * **印人提案读点（§3；只读）**：按业务键 `id` / 文档 `_id` 兜底读提案行。
 * @param {string} proposalId
 * @returns {Promise<{row:object, match:object}|null>}
 */
async function readPersonProposalRow(proposalId) {
  const id = text(proposalId)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.personProposals)
  const byId = await collection.where({ id }).get()
  const rowsById = rowsOf(byId)
  if (rowsById.length > 0) return { row: rowsById[0], match: { id } }
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余（连接 / 权限 / 5xx …）照旧上抛，绝不把真存储故障吞成「无行」。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return { row: rowsByDoc[0], match: { _id: id } }
  return null
}

/**
 * **外部导入行读点（§3.54.14；只读）**：按业务键 `id` / 文档 `_id` 兜底读导入行。
 * @param {string} importId
 * @returns {Promise<{row:object, match:object}|null>}
 */
async function readPersonImportRow(importId) {
  const id = text(importId)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.personImports)
  const byId = await collection.where({ id }).get()
  const rowsById = rowsOf(byId)
  if (rowsById.length > 0) return { row: rowsById[0], match: { id } }
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余（连接 / 权限 / 5xx …）照旧上抛，绝不把真存储故障吞成「无行」。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return { row: rowsByDoc[0], match: { _id: id } }
  return null
}

/* ---------------------------------------------------------------------------
   **印章批 3（v1.55）**：印章導入行读点 ＋ 归一面 ＋ 幂等落行派生（与用户函数 / 前端逐字同构）
   --------------------------------------------------------------------------- */

/** **印章導入行读点（§3.55.3；只读）**：按业务键 `id` / 文档 `_id` 兜底读导入行。 */
async function readSealImportRow(importId) {
  const id = text(importId)
  if (!id) return null
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.sealImports)
  const byId = await collection.where({ id }).get()
  const rowsById = rowsOf(byId)
  if (rowsById.length > 0) return { row: rowsById[0], match: { id } }
  /* doc() 兜底：`doc(id).get()` 在**文档不存在**时抛错（404）而非回空 ⇒ 这里**仅**吞「不存在」类
     （判据见 lib/config.js::isDocNotExistError —— 与 user-token 侧逐字同义、因部署单元独立而各存一份），
     其余（连接 / 权限 / 5xx …）照旧上抛，绝不把真存储故障吞成「无行」。 */
  let rowsByDoc = []
  try {
    rowsByDoc = rowsOf(await collection.doc(id).get())
  } catch (error) {
    if (!isDocNotExistError(error)) throw error
  }
  if (rowsByDoc.length > 0) return { row: rowsByDoc[0], match: { _id: id } }
  return null
}

/** 归一刻章级字段面（逐键取 `SEAL_IMPORT_SEAL_FIELDS`；缺值 ⇒ 空串）。 */
function pickSealImportSealFields(payload) {
  const out = {}
  SEAL_IMPORT_SEAL_FIELDS.forEach((key) => {
    out[key] = text(payload === undefined || payload === null ? '' : payload[key])
  })
  return out
}

/** 源側擴面**單值归一**（原样保留：字符串 / 整數 / `null`；`misc` ⇒ 對象或 `null`；缺值 ⇒ `null`）。 */
function sealSourceValueOf(key, value) {
  if (value === undefined || value === null) return null
  if (SEAL_IMPORT_SOURCE_OBJECT_FIELDS.indexOf(key) !== -1) {
    return typeof value === 'object' && !Array.isArray(value) ? { ...value } : null
  }
  return typeof value === 'string' || typeof value === 'number' ? value : null
}

/** 源側擴面（51 鍵）从導入行取（原样：字符串 / 整數 / `null`；`misc` 對象；缺值 ⇒ `null`）。 */
function sealSourceFieldsOf(row) {
  const src = row && typeof row === 'object' ? row : {}
  const out = {}
  SEAL_IMPORT_SOURCE_FIELDS.forEach((key) => {
    out[key] = key === 'source_seal_id' ? text(src.source_seal_id) : sealSourceValueOf(key, src[key])
  })
  return out
}

/** 归一单印面（`kind` 默认 `FACE`；`image_bytes` 默认 `0`；其余文本）。 */
function normalizeSealImportFace(face) {
  const f = face && typeof face === 'object' ? face : {}
  const out = {}
  SEAL_IMPORT_FACE_FIELDS.forEach((key) => {
    if (key === 'kind') {
      out[key] = text(f.kind) === 'EDGE' ? 'EDGE' : 'FACE'
      return
    }
    if (key === 'image_bytes') {
      const n = Number(f.image_bytes)
      out[key] = Number.isFinite(n) && n > 0 ? Math.round(n) : 0
      return
    }
    out[key] = text(f[key])
  })
  return out
}

/** 印章序号（`XA` ＋ 9 位；用于派生印面 id 的 `<序号>` 位）。 */
function sealStampSerialOf(stampId) {
  const matched = new RegExp(`^${SEAL_STAMP_ID_PREFIX}(\\d{9})$`).exec(text(stampId))
  if (matched) return matched[1]
  return text(stampId).replace(/[^0-9A-Za-z]/g, '')
}

/**
 * 下一印章编号 —— **R-5 / R-7 起 ＝ `sid`**（定长 5 位 base-22，由 `seal_no` 重算）。
 * ⚠️ **本函数原发 `XA` ＋ 9 位序号**，与口径件 R-5「`stamp_id` 的值改为 sid」冲突 ⇒ **R-7 同批改发 `sid`**
 * （与 `db.js::nextSealStampId`、`xiai-user-token/lib/ops.js` 同口径；改前形态只作**旧号识别**，不再产出）。
 * 号序（**只读取号、不改写任何既有行**，与 `migrateCodeNumbers` 的换算同一套）：
 *   ① 既有 `seal_no`；② 可识别的旧序号（纯数字 `"N"` / `XA`＋9 位 / `XAI-N`）；③ 由既有 `stamp_id` 反解的 sid
 * 三者取最大值 ＋1，再**跳过已被占用的 `stamp_id`** ⇒ 与既有行不重号、幂等可重放。
 * 号域越界 ⇒ `encodeSealCode` 结构化拒绝 ⇒ 返回 `''`（**不回绕、不截断**），由调用方拒绝该条（零写入）。
 */
function nextSealStampIdOf(rows) {
  const list = Array.isArray(rows) ? rows : []
  const taken = new Set()
  let max = 0
  list.forEach((row) => {
    const own = Number(row && row.seal_no)
    if (Number.isInteger(own) && own > max) max = own
    const raw = text(row && row.stamp_id)
    if (raw) taken.add(raw)
    const numeric = /^(\d{1,12})$/.exec(raw)
    if (numeric) max = Math.max(max, Number(numeric[1]))
    const matched = new RegExp(`^${SEAL_STAMP_ID_PREFIX}(\\d{9})$`).exec(raw)
    if (matched) max = Math.max(max, Number(matched[1]))
    const legacy = /^XAI-(\d+)$/.exec(raw)
    if (legacy) max = Math.max(max, Number(legacy[1]))
    const decoded = codeId.decodeSealCode(raw)
    if (decoded.ok) max = Math.max(max, decoded.no)
  })
  let no = max + 1
  for (;;) {
    const encoded = codeId.encodeSealCode(no)
    if (!encoded.ok) return '' // 号域越界：结构化拒绝由调用方兜（不静默回绕）
    if (taken.has(encoded.code)) {
      no += 1
      continue
    }
    return encoded.code
  }
}

/** 印面 id：`fc-<印章序号>-<f|e><n>`（同类递增，冲突则继续挑；与 `db.js::nextFaceId` 同口径）。 */
function nextFaceIdOf(stampId, kind, taken) {
  const letter = text(kind) === 'EDGE' ? 'e' : 'f'
  const serial = sealStampSerialOf(stampId)
  let index = 1
  while (taken.has(`fc-${serial}-${letter}${index}`)) index += 1
  return `fc-${serial}-${letter}${index}`
}

/**
 * **影像引用存在性读点（§3.55.6｜复用既有 `xiai_images` 集合；只读）**：
 * 按（摘要 / 内容寻址键）查引用对象；命中 ⇒ 回该行，否则 ⇒ `null`（缺失 ⇒ 采纳时该条拒绝）。
 */
async function findSealImportImageRow(face) {
  const db = resolveDb()
  const collection = db.collection(COLLECTIONS.images)
  const sha = text(face && face.image_sha256)
  const key = text(face && face.image_storage_key)
  if (sha) {
    const rows = rowsOf(await collection.where({ sha256: sha }).get())
    if (rows.length > 0) return rows[0]
  }
  if (key) {
    const rows = rowsOf(await collection.where({ storage_key: key }).get())
    if (rows.length > 0) return rows[0]
  }
  return null
}

/* ---------------------------------------------------------------------------
   公开投影（**脱敏**：从源行的白名单字段重建，绝不透传整行）
   --------------------------------------------------------------------------- */

/**
 * 由私有行 + 决定构造**公开只读投影行**（**封闭键面**；**零身份字段**）。
 * 只取展示所需：所属印面 / 属性 / 值 / 决定 / 审核时间；身份类与用户自由文本（`basis`）一律**不投影**。
 */
function buildProjection(row, decision, at, correctionId) {
  const field = text(row.field)
  return {
    correction_id: text(row.id) || text(correctionId),
    faceId: text(row.faceId),
    sealId: text(row.sealId || row.stamp_id),
    stamp_id: text(row.stamp_id || row.sealId),
    field,
    field_label: text(row.field_label) || MARKABLE_FIELDS[field] || '',
    value: text(row.value),
    status: decision,
    reviewed_at: at,
    updated_at: at,
    schema: PUBLIC_SCHEMA
  }
}

/* ---------------------------------------------------------------------------
   op 注册面（本单新增 reviewCorrection；每个 op 只**产出落盘计划**，落库在 `persist()`）
   --------------------------------------------------------------------------- */

const OPS = Object.freeze({
  /**
   * 审核勘误（**管理员写路径**；两处落盘：私有状态 ＋ 公开脱敏投影）。
   * 判定顺序（**全部在写之前**）：① 载荷形态 / 键面 → ② 单号 / 决定值域 / 理由长度 →
   * ③ 审核人身份（服务端派生）→ ④ 读私有行 → ⑤ 存在性 / 状态门（仅 `PENDING` 可审）→
   * ⑥ 采纳值域门（R-20 / R-30 / R-31）。
   * @param {object} payload 载荷（允许键见 `ALLOWED_KEYS`）
   * @param {{uid:string, phone:string}} identity **服务端派生**的身份（唯一来源；载荷里的身份键无效）
   * @param {number} nowSeconds 服务端时钟（秒；本函数唯一时源）
   * @returns {Promise<{ok:true, op:string, row:object, projection:object,
   *          plan:{op:string, writes:Array<object>}}|{ok:false, reason:string, message:string}>}
   */
  async reviewCorrection(payload, identity, nowSeconds) {
    if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
    }
    const unknown = Object.keys(payload).filter((key) => ALLOWED_KEYS.indexOf(key) === -1)
    if (unknown.length > 0) {
      const identityKeys = unknown.filter((key) => IDENTITY_KEYS.indexOf(key) !== -1)
      const hint =
        identityKeys.length > 0
          ? `其中身份類欄位（${identityKeys.join('、')}）由服務端記錄，一律不採信前端自稱`
          : '如實報回，不靜默丟鍵'
      return deny(REASONS.INVALID_FIELD, `載荷含未知欄位：${unknown.join('、')}（${hint}）；本次零寫入。`)
    }
    const correctionId = text(payload.correction_id)
    if (!correctionId) {
      return deny(REASONS.MISSING_REQUIRED, '缺少勘誤單號（correction_id）⇒ 拒絕審覈；本次零寫入。')
    }
    if (correctionId.length > MAX_ID_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `勘誤單號超出上限（${MAX_ID_LENGTH} 字）⇒ 拒絕審覈；本次零寫入。`)
    }
    const rawDecision = text(payload.decision)
    const decision = LEGACY_DECISION[rawDecision] || rawDecision
    if (DECISIONS.indexOf(decision) === -1) {
      return deny(
        REASONS.INVALID_VALUE,
        `審覈決定「${rawDecision || '（空）'}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回；` +
          '舊字面值 APPROVED 按採納兼容）⇒ 拒絕寫入；本次零寫入。'
      )
    }
    const rawNote = payload.note === undefined || payload.note === null ? '' : payload.note
    if (typeof rawNote !== 'string') {
      return deny(REASONS.INVALID_VALUE, '駁回理由必須是文字 ⇒ 拒絕審覈；本次零寫入。')
    }
    const noteText = rawNote.trim()
    if (noteText.length > MAX_NOTE_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `駁回理由不得超過 ${MAX_NOTE_LENGTH} 字 ⇒ 拒絕審覈；本次零寫入。`)
    }
    if (!identityUsable(identity)) {
      return deny(REASONS.FORBIDDEN, '缺少可驗證的審核人身份；本次零寫入。')
    }

    /* ④ 读私有行（**只读**；网络 / 内部异常由此函数抛出，由 `index.js` 转 `STORAGE_UNAVAILABLE`）。 */
    const found = await readCorrectionRow(correctionId)
    if (!found) {
      return deny(REASONS.INVALID_VALUE, `未找到該勘誤單（correction_id）：${correctionId}；本次零寫入。`)
    }
    const row = found.row
    const currentStatus = text(row.status)
    if (currentStatus !== CORRECTION_STATUS.PENDING) {
      return deny(
        REASONS.INVALID_VALUE,
        `該勘誤已審覈（當前狀態：${currentStatus || '（空）'}）⇒ 不可重複處理（終態不回退）；本次零寫入。`
      )
    }

    const accepted = decision === CORRECTION_STATUS.ACCEPTED
    /* ⑥ 采纳值域门（**写之前**）：被采纳的值必须 ∈ 冻结真源；不在 ⇒ 结构化拒绝 ＋ 零写入
       （旧勘误单里遗留的非值域值不得被采纳写回；建议管理员改判「驳回」）。 */
    if (accepted) {
      const domain = Object.prototype.hasOwnProperty.call(VALUE_DOMAINS, text(row.field))
        ? VALUE_DOMAINS[text(row.field)]
        : null
      if (domain && domain.indexOf(text(row.value)) === -1) {
        return deny(
          REASONS.INVALID_VALUE,
          `採納被拒：建議值不在「${MARKABLE_FIELDS[text(row.field)] || text(row.field)}」的凍結值域內（該勘誤建議「駁回」）；本次零寫入。`
        )
      }
    }

    /* 落盘计划：**先公开投影（派生、确定性 id ⇒ 幂等 upsert）、后私有状态（权威）**。
       公开写在先：其失败 ⇒ 私有零写入（干净零半成品）；私有写在后、且为权威判据。 */
    const at = new Date(Math.floor(Number(nowSeconds)) * 1000).toISOString()
    const projection = buildProjection(row, decision, at, correctionId)
    const privatePatch = {
      status: decision,
      reviewed_at: at,
      reviewer_id: identity.uid
    }
    /* **僅駁回且有理由**才落 `review_note`（采納 / 空理由不出现该键）。 */
    if (!accepted && noteText !== '') privatePatch.review_note = noteText
    const decidedRow = Object.assign({}, row, privatePatch)
    return {
      ok: true,
      op: 'reviewCorrection',
      row: decidedRow,
      projection,
      plan: {
        op: 'reviewCorrection',
        writes: [
          {
            collection: COLLECTIONS.correctionsPublic,
            action: 'set',
            id: `${PUBLIC_ID_PREFIX}${correctionId}`,
            doc: projection
          },
          {
            collection: COLLECTIONS.corrections,
            action: 'update',
            match: found.match,
            doc: privatePatch,
            expectAtLeast: 1
          }
        ]
      }
    }
  },

  /**
   * **审核印人提案（管理员；person-model §3）**：① 载荷键面 → ② 单号 / 决定值域 / 理由长度 →
   * ③ 审核人身份（服务端派生）→ ④ 读提案行 → ⑤ 状态门（仅 `PENDING` 可审）→
   * ⑥ 采纳 ⇒ **幂等**生成 `xiai_persons` 行（`proposal_id` 溯源；重复采纳不新增 / 不改写）；
   * 驳回 ⇒ **零写入**（仅提案行状态）。reason 一律沿用既有冻结字面值（**不新增**）。
   * @param {object} payload 载荷（允许键见 `PERSON_REVIEW_ALLOWED_KEYS`）
   * @param {{uid:string, phone:string}} identity **服务端派生**的身份（唯一来源）
   * @param {number} nowSeconds 服务端时钟（秒；本函数唯一时源）
   * @returns {Promise<{ok:true, op:string, row:object, person:object|null,
   *          plan:{op:string, writes:Array<object>}}|{ok:false, reason:string, message:string}>}
   */
  async reviewPersonProposal(payload, identity, nowSeconds) {
    if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
    }
    const unknown = Object.keys(payload).filter((key) => PERSON_REVIEW_ALLOWED_KEYS.indexOf(key) === -1)
    if (unknown.length > 0) {
      const identityKeys = unknown.filter((key) => IDENTITY_KEYS.indexOf(key) !== -1)
      const hint =
        identityKeys.length > 0
          ? `其中身份類欄位（${identityKeys.join('、')}）由服務端記錄，一律不採信前端自稱`
          : '如實報回，不靜默丟鍵'
      return deny(REASONS.INVALID_FIELD, `載荷含未知欄位：${unknown.join('、')}（${hint}）；本次零寫入。`)
    }
    const proposalId = text(payload.proposal_id)
    if (!proposalId) {
      return deny(REASONS.MISSING_REQUIRED, '缺少印人舉薦單號（proposal_id）⇒ 拒絕審覈；本次零寫入。')
    }
    if (proposalId.length > MAX_ID_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `印人舉薦單號超出上限（${MAX_ID_LENGTH} 字）⇒ 拒絕審覈；本次零寫入。`)
    }
    const rawDecision = text(payload.decision)
    const decision = LEGACY_DECISION[rawDecision] || rawDecision
    if (DECISIONS.indexOf(decision) === -1) {
      return deny(
        REASONS.INVALID_VALUE,
        `審覈決定「${rawDecision || '（空）'}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回）⇒ 拒絕寫入；本次零寫入。`
      )
    }
    const rawNote = payload.note === undefined || payload.note === null ? '' : payload.note
    if (typeof rawNote !== 'string') {
      return deny(REASONS.INVALID_VALUE, '駁回理由必須是文字 ⇒ 拒絕審覈；本次零寫入。')
    }
    const noteText = rawNote.trim()
    if (noteText.length > MAX_NOTE_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `駁回理由不得超過 ${MAX_NOTE_LENGTH} 字 ⇒ 拒絕審覈；本次零寫入。`)
    }
    if (!identityUsable(identity)) {
      return deny(REASONS.FORBIDDEN, '缺少可驗證的審核人身份；本次零寫入。')
    }
    const found = await readPersonProposalRow(proposalId)
    if (!found) {
      return deny(REASONS.NOT_FOUND, `未找到該舉薦（proposal_id）：${proposalId}；本次零寫入。`)
    }
    const row = found.row
    if (text(row.status) !== PERSON_PROPOSAL_STATUS.PENDING) {
      return deny(
        REASONS.INVALID_VALUE,
        `該舉薦已審覈（當前狀態：${text(row.status) || '（空）'}）⇒ 不可重複處理（終態不回退）；本次零寫入。`
      )
    }
    const accepted = decision === PERSON_PROPOSAL_STATUS.ACCEPTED
    const at = new Date(Math.floor(Number(nowSeconds)) * 1000).toISOString()
    const privatePatch = { status: decision, reviewed_at: at, reviewer_id: identity.uid }
    if (!accepted && noteText !== '') privatePatch.review_note = noteText
    const writes = [
      { collection: COLLECTIONS.personProposals, action: 'update', match: found.match, doc: privatePatch, expectAtLeast: 1 }
    ]
    let person = null
    if (accepted && !row.target_person_id) {
      const persons = rowsOf(await resolveDb().collection(COLLECTIONS.persons).get())
      const existing = persons.find((item) => text(item && item.proposal_id) === proposalId)
      if (existing) {
        person = existing
      } else {
        let max = 0
        persons.forEach((item) => {
          const matched = new RegExp(`^${PERSON_CODE_PREFIX}(\\d{9})$`).exec(text(item && item.code))
          if (matched) max = Math.max(max, Number(matched[1]))
        })
        const taken = new Set(persons.map((item) => text(item && item.code)))
        let index = max + 1
        while (taken.has(`${PERSON_CODE_PREFIX}${String(index).padStart(9, '0')}`)) index += 1
        const code = `${PERSON_CODE_PREFIX}${String(index).padStart(9, '0')}`
        person = {
          id: code,
          code,
          family_name: text(row.family_name),
          given_name: text(row.given_name),
          courtesy_names: Array.isArray(row.courtesy_names) ? row.courtesy_names : [],
          art_names: Array.isArray(row.art_names) ? row.art_names : [],
          alias_names: Array.isArray(row.alias_names) ? row.alias_names : [],
          birth_year: row.birth_year === undefined ? null : row.birth_year,
          death_year: row.death_year === undefined ? null : row.death_year,
          years_lived: null,
          birth_era_text: '',
          death_era_text: '',
          dynasty: '',
          gender: '',
          cbdb_id: text(row.cbdb_id),
          card_id: text(row.card_id),
          /* **批 2（v1.54｜§3.54.13 / §4.1.16）**：采纳提案落 `xiai_persons` 行时带上六扩字段
             （四正字段 ＋ 两繁简副字段；值来自提案行，**不做任何转换改写**）。 */
          native_place: text(row.native_place),
          biography: text(row.biography),
          source: text(row.source),
          source_id: text(row.source_id),
          native_place_chs: text(row.native_place_chs),
          biography_chs: text(row.biography_chs),
          proposal_id: proposalId,
          created_by: identity.uid,
          created_at: at,
          updated_at: at
        }
        writes.push({ collection: COLLECTIONS.persons, action: 'set', id: code, doc: person })
      }
    }
    return {
      ok: true,
      op: 'reviewPersonProposal',
      row: Object.assign({}, row, privatePatch),
      person,
      plan: { op: 'reviewPersonProposal', writes }
    }
  },

  /**
   * **審核外部導入行（採納 / 駁回；§3.54.15）**：① 載荷鍵面 → ② 批次 / 單行 / 決定值域 / 理由長度 →
   * ③ 審核人身份（服務端派生）→ ④ 讀導入行（批次或單行；只讀）→
   * **採納** ⇒ 對每條 `PENDING` 行按 `source_person_id` **冪等**落 `xiai_persons`
   * （重複採納**不改寫既有行**；幂等键缺失的行**保持 `PENDING` 且零寫入**）；
   * **駁回** ⇒ **零寫入**（僅導入行狀態）。三態單向、終態不回退。reason 一律沿用既有凍結字面值。
   * @param {object} payload 载荷（允许键见 `PERSON_IMPORT_REVIEW_ALLOWED_KEYS`）
   * @param {{uid:string, phone:string}} identity **服务端派生**的身份（唯一来源）
   * @param {number} nowSeconds 服务端时钟（秒；本函数唯一时源）
   */
  async reviewPersonImport(payload, identity, nowSeconds) {
    if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
    }
    const unknown = Object.keys(payload).filter((key) => PERSON_IMPORT_REVIEW_ALLOWED_KEYS.indexOf(key) === -1)
    if (unknown.length > 0) {
      const identityKeys = unknown.filter((key) => IDENTITY_KEYS.indexOf(key) !== -1)
      const hint =
        identityKeys.length > 0
          ? `其中身份類欄位（${identityKeys.join('、')}）由服務端記錄，一律不採信前端自稱`
          : '如實報回，不靜默丟鍵'
      return deny(REASONS.INVALID_FIELD, `載荷含未知欄位：${unknown.join('、')}（${hint}）；本次零寫入。`)
    }
    const batchId = text(payload.batch_id)
    const importId = text(payload.import_id)
    if (!batchId && !importId) {
      return deny(REASONS.MISSING_REQUIRED, '缺少導入批次號（batch_id）或導入行號（import_id）⇒ 拒絕審覈；本次零寫入。')
    }
    const rawDecision = text(payload.decision)
    const decision = LEGACY_DECISION[rawDecision] || rawDecision
    if (DECISIONS.indexOf(decision) === -1) {
      return deny(
        REASONS.INVALID_VALUE,
        `審覈決定「${rawDecision || '（空）'}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回）⇒ 拒絕寫入；本次零寫入。`
      )
    }
    const rawNote = payload.note === undefined || payload.note === null ? '' : payload.note
    if (typeof rawNote !== 'string') {
      return deny(REASONS.INVALID_VALUE, '駁回理由必須是文字 ⇒ 拒絕審覈；本次零寫入。')
    }
    const noteText = rawNote.trim()
    if (noteText.length > MAX_NOTE_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `駁回理由不得超過 ${MAX_NOTE_LENGTH} 字 ⇒ 拒絕審覈；本次零寫入。`)
    }
    if (!identityUsable(identity)) {
      return deny(REASONS.FORBIDDEN, '缺少可驗證的審核人身份；本次零寫入。')
    }
    /* ④ 读导入行（批次或单行；**只读** —— 不是写）。 */
    let targets = []
    if (importId) {
      const found = await readPersonImportRow(importId)
      if (found) targets = [found.row]
    } else {
      targets = rowsOf(await resolveDb().collection(COLLECTIONS.personImports).where({ batch_id: batchId }).get())
    }
    if (targets.length === 0) {
      return deny(REASONS.NOT_FOUND, `未找到匹配的外部導入行（batch_id：${batchId || '（空）'} / import_id：${importId || '（空）'}）；本次零寫入。`)
    }
    const accepted = decision === PERSON_IMPORT_STATUS.ACCEPTED
    const at = new Date(Math.floor(Number(nowSeconds)) * 1000).toISOString()
    const writes = []
    const acceptedIds = []
    const rejectedIds = []
    const skipped = []
    const failed = []
    let personsCache = null
    const personsOf = async () => {
      if (personsCache === null) personsCache = rowsOf(await resolveDb().collection(COLLECTIONS.persons).get())
      return personsCache
    }
    for (const row of targets) {
      const rid = text(row && row.id)
      const current = text(row && row.status) || PERSON_IMPORT_STATUS.PENDING
      const privatePatch = { status: decision, reviewed_at: at, reviewer_id: identity.uid }
      if (!accepted && noteText !== '') privatePatch.review_note = noteText
      /* 终态不回退：已审行**跳过**（幂等重放场景不改写既有终态）。 */
      if (current !== PERSON_IMPORT_STATUS.PENDING) {
        skipped.push(rid)
        continue
      }
      if (!accepted) {
        writes.push({ collection: COLLECTIONS.personImports, action: 'update', match: { id: rid }, doc: privatePatch, expectAtLeast: 1 })
        rejectedIds.push(rid)
        continue
      }
      const sourceId = text(row && row.source_person_id)
      if (!sourceId) {
        /* 幂等键缺失 ⇒ **该行失败、保持 PENDING 且零写入**（不动 person、不改本行）。 */
        failed.push(rid)
        continue
      }
      const persons = await personsOf()
      const existing = persons.find((item) => text(item && item.source_person_id) === sourceId)
      if (!existing) {
        let max = 0
        persons.forEach((item) => {
          const matched = new RegExp(`^${PERSON_CODE_PREFIX}(\\d{9})$`).exec(text(item && item.code))
          if (matched) max = Math.max(max, Number(matched[1]))
        })
        const taken = new Set(persons.map((item) => text(item && item.code)))
        let index = max + 1
        while (taken.has(`${PERSON_CODE_PREFIX}${String(index).padStart(9, '0')}`)) index += 1
        const code = `${PERSON_CODE_PREFIX}${String(index).padStart(9, '0')}`
        const person = {
          id: code,
          code,
          family_name: text(row.family_name),
          given_name: text(row.given_name),
          courtesy_names: Array.isArray(row.courtesy_names) ? row.courtesy_names : [],
          art_names: Array.isArray(row.art_names) ? row.art_names : [],
          alias_names: Array.isArray(row.alias_names) ? row.alias_names : [],
          birth_year: row.birth_year === undefined ? null : row.birth_year,
          death_year: row.death_year === undefined ? null : row.death_year,
          years_lived: null,
          birth_era_text: '',
          death_era_text: '',
          dynasty: '',
          gender: '',
          cbdb_id: text(row.cbdb_id),
          card_id: '',
          /* **person 六扩字段（值来自采纳的导入行；不做任何转换改写）**。 */
          native_place: text(row.native_place),
          biography: text(row.biography),
          source: text(row.source),
          source_id: text(row.source_id),
          native_place_chs: text(row.native_place_chs),
          biography_chs: text(row.biography_chs),
          source_person_id: sourceId, // **幂等键（溯源）**
          proposal_id: '',
          created_by: identity.uid,
          created_at: at,
          updated_at: at
        }
        persons.push(person)
        writes.push({ collection: COLLECTIONS.persons, action: 'set', id: code, doc: person })
      }
      writes.push({ collection: COLLECTIONS.personImports, action: 'update', match: { id: rid }, doc: privatePatch, expectAtLeast: 1 })
      acceptedIds.push(rid)
    }
    return {
      ok: true,
      op: 'reviewPersonImport',
      accepted,
      accepted_ids: acceptedIds,
      rejected_ids: rejectedIds,
      skipped,
      failed,
      plan: { op: 'reviewPersonImport', writes }
    }
  },

  /**
   * **補充 / 編輯印人信息（管理员直写 `xiai_persons`；本單）**。
   * 判定顺序（**全部在写之前**，任一不过 ⇒ 结构化拒绝 ＋ 零写入）：
   *   ① 载荷形态 ＋ **封闭键面**（恰一身份键 `person_id` ＋ 14 个可写字段；
   *      键面外的键 —— 含固定属性 / 溯源 / 身份类键 —— ⇒ `INVALID_FIELD`，文案**逐字指名**）
   *   → ② **值域门**（逐字段长度上限 / 数组形态 ＋ 项数 ＋ 去重保序去空 / 尖括号 / 控制字符；
   *      **空串 · 空数组 ＝ 清除，未传 ＝ 不改**）
   *   → ③ 服务端身份（`identityUsable`；载荷里的身份键已在①被拒）
   *   → ④ 读行（只读）→ ⑤ 存在性门 → ⑥ 实质变化判定 → **`changed` 里实际变动且能映射到 CARD
   *      的字段 ⇒ 先写 CARD（`lib/cardPersonWrite.js::cardUpdateFields`，映射表单点；失败 ⇒
   *      整单拒、零本地写）** → ⑦ 产出落盘计划（落库在 `persist()`）。
   * **`created_at` / `created_by` 一字不动**；`updated_at` 取**服务端时钟**；
   * **无实质变化 ⇒ `ok:true` ＋ `changed:[]` ＋ 无落盘计划**（不谎报写入）。
   * 回包 `row` **只带白名单字段 ＋ `_id` ＋ `updated_at`**（`plan` 由 `index.js` 消费、**恒不外传**）。
   * @param {object} payload 载荷（允许键见 `PERSON_EDIT_ALLOWED_KEYS`）
   * @param {{uid:string, phone:string}} identity **服务端派生**的身份（唯一来源）
   * @param {number} nowSeconds 服务端时钟（秒；本函数唯一时源）
   * @returns {Promise<{ok:true, op:string, row:object, changed:string[], plan:object|null}
   *          |{ok:false, reason:string, message:string}>}
   */
  async updatePerson(payload, identity, nowSeconds) {
    /* ① 载荷形态 ＋ **封闭键面**。 */
    if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
    }
    const unknown = Object.keys(payload).filter((key) => PERSON_EDIT_ALLOWED_KEYS.indexOf(key) === -1)
    if (unknown.length > 0) {
      const forbidden = unknown.filter(
        (key) => PERSON_EDIT_FORBIDDEN_KEYS.indexOf(key) !== -1 || IDENTITY_KEYS.indexOf(key) !== -1
      )
      const hint =
        forbidden.length > 0
          ? `其中${forbidden.join('、')}屬禁寫欄位（固定屬性 / 溯源 / 身份），由服務端記錄，一律不採信前端自稱`
          : '如實報回，不靜默丟鍵'
      return deny(REASONS.INVALID_FIELD, `載荷含未知或禁寫欄位：${unknown.join('、')}（${hint}）；本次零寫入。`)
    }
    const personId = text(payload[PERSON_EDIT_ID_KEY])
    if (!personId) {
      return deny(REASONS.MISSING_REQUIRED, '缺少印人標識（person_id）⇒ 拒絕編輯；本次零寫入。')
    }
    if (personId.length > MAX_ID_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `印人標識超出上限（${MAX_ID_LENGTH} 字）⇒ 拒絕編輯；本次零寫入。`)
    }

    /* ② **值域门**（逐字段；长度上限 / 尖括号 / 控制字符 / 数组形态 —— 全部在写之前）。 */
    const patch = {}
    const present = []
    for (const key of Object.keys(PERSON_EDIT_STRING_LIMITS)) {
      if (!Object.prototype.hasOwnProperty.call(payload, key)) continue
      present.push(key)
      const raw = payload[key]
      /* `null` 与空串同义 ＝ **清除**（未传该键 ⇒ 不进本分支 ⇒ 不改）。 */
      if (raw === null) {
        patch[key] = null
        continue
      }
      if (typeof raw !== 'string') {
        return deny(REASONS.INVALID_VALUE, `欄位 ${key} 必須是文字（或 null ＝清除）；本次零寫入。`)
      }
      const value = raw.trim()
      const limit = PERSON_EDIT_STRING_LIMITS[key]
      if (value.length > limit) {
        return deny(
          REASONS.INVALID_VALUE,
          `欄位 ${key} 不得超過 ${limit} 字（實測 ${value.length} 字）；本次零寫入。`
        )
      }
      if (value.indexOf('<') !== -1 || value.indexOf('>') !== -1) {
        return deny(REASONS.INVALID_VALUE, `欄位 ${key} 含不允許的尖括號（< 或 >）；本次零寫入。`)
      }
      const multiline = PERSON_EDIT_MULTILINE_KEYS.indexOf(key) !== -1
      if (personEditControlCharOf(value, multiline)) {
        return deny(
          REASONS.INVALID_VALUE,
          `欄位 ${key} 含不允許的控制字符（僅允許制表符${multiline ? '／換行／回車' : ''}）；本次零寫入。`
        )
      }
      patch[key] = value === '' ? null : value
    }
    for (const key of Object.keys(PERSON_EDIT_ARRAY_LIMITS)) {
      if (!Object.prototype.hasOwnProperty.call(payload, key)) continue
      present.push(key)
      const raw = payload[key]
      /* `null` 与空数组同义 ＝ **清除**（落 `[]`）。 */
      if (raw === null) {
        patch[key] = []
        continue
      }
      if (!Array.isArray(raw)) {
        return deny(REASONS.INVALID_VALUE, `欄位 ${key} 必須是文字陣列（或 null ＝清除）；本次零寫入。`)
      }
      const limit = PERSON_EDIT_ARRAY_LIMITS[key]
      if (raw.length > limit) {
        return deny(
          REASONS.INVALID_VALUE,
          `欄位 ${key} 不得超過 ${limit} 項（實測 ${raw.length} 項）；本次零寫入。`
        )
      }
      const items = []
      for (const item of raw) {
        if (typeof item !== 'string') {
          return deny(REASONS.INVALID_VALUE, `欄位 ${key} 的每一項都必須是文字；本次零寫入。`)
        }
        const value = item.trim()
        /* **去空项**（trim 后为空 ⇒ 丢弃）。 */
        if (value === '') continue
        if (value.length > PERSON_EDIT_ARRAY_ITEM_LIMIT) {
          return deny(
            REASONS.INVALID_VALUE,
            `欄位 ${key} 的每一項不得超過 ${PERSON_EDIT_ARRAY_ITEM_LIMIT} 字（實測 ${value.length} 字）；本次零寫入。`
          )
        }
        if (value.indexOf('<') !== -1 || value.indexOf('>') !== -1) {
          return deny(REASONS.INVALID_VALUE, `欄位 ${key} 的每一項含不允許的尖括號（< 或 >）；本次零寫入。`)
        }
        if (personEditControlCharOf(value, false)) {
          return deny(REASONS.INVALID_VALUE, `欄位 ${key} 的每一項含不允許的控制字符（僅允許制表符）；本次零寫入。`)
        }
        /* **去重保序**（首次出现者保留）。 */
        if (items.indexOf(value) === -1) items.push(value)
      }
      patch[key] = items
    }

    /* ③ 服务端身份（令牌路 ＝ 已验签声明派生；会话路 ＝ 平台注入 uid ＋ `xiai_roles`）。 */
    if (!identityUsable(identity)) {
      return deny(REASONS.FORBIDDEN, '缺少可驗證的管理員身份；本次零寫入。')
    }

    /* ④ 读行（**只读、非写**；网络 / 内部异常由此抛出 ⇒ `index.js` 转 `STORAGE_UNAVAILABLE`）。 */
    const found = await readPersonRowForEdit(personId)
    if (!found) {
      /* **reason 取舍（回件说明）**：`lib/config.js::REASONS` 是**恰 5 值**的冻结表、
         **没有 `NOT_FOUND`** ⇒ 按本单口径落既有 `INVALID_VALUE`（前端 `personCards.js` /
         `PersonDetailView.vue` 亦以 `INVALID_VALUE` 表「該印人不存在」），**零新增 reason**。 */
      return deny(REASONS.INVALID_VALUE, `未找到該印人（person_id）：${personId}；本次零寫入。`)
    }
    const row = found.row

    /* ⑤ **实质变化判定**（未传的键不参与；现值与新值规范同形 ⇒ 视为无变化）。 */
    const changed = present.filter((key) => {
      const current = personEditValueOf(row, key)
      const next = patch[key]
      if (isPersonEditArrayKey(key)) return JSON.stringify(current) !== JSON.stringify(next)
      return (current === null ? '' : current) !== (next === null ? '' : next)
    })
    const at = new Date(Math.floor(Number(nowSeconds)) * 1000).toISOString()

    /* ⑤-b **可映射字段先写 CARD（本單硬口径；顺序硬定）**：**`changed` 里实际变动、且能映射到
       CARD 的字段**（映射表 `lib/cardPersonWrite.js::XIAI_TO_CARD_FIELDS` 单点：16 个可写键
       **全部同名直映**，含姓名四键 `family_name` / `given_name` / `family_name_cht` /
       `given_name_cht` 与通称 `renowned_name`）按**值的空 / 非空**分成**两集**、在本处单点拆开：
       **非空值 ⇒ `fields`**（`cardFieldsFromXiai`）；**空值 ⇒ `clear`**（`cardClearKeysFromXiai`）
       ⇒ **两者任一非空就打 CARD 恰一次** —— 有 `clear` 走 `cardClearFields(id, clearKeys, fields)`
       （**一次调用同时携带清空与有值**，上游合并进同一份 `update` ⇒ 单文档原子、不部分成功）；
       只有 `fields` 则仍走 `cardUpdateFields`（**同样恰一次**）。
       **成功之后**才允许产出本地落盘计划（⑦）；**CARD 失败（网络 / 非 ok / 未配置 /
       该人不在 CARD）⇒ 整单拒**（结构化拒绝 ＋ **零本地写入**，`plan` 恒不返回）——
       **不得本地写完再补 CARD**（那会让详情页读 CARD 永远看不到该值，形成「xiai 有、CARD 无」
       的双主库漂移）。
       **零清空且零可写 ⇒ 零 CARD 调用、直接落本地**：`changed` 为空（无实质变化）／变动键全是
       **表外键**（映射不到 CARD）—— 两种情形都不打 CARD（**保持「无实质变更不打 CARD」**；
       落本地面自 S4 起亦只推指针 / 元数据键，属性不落本地，见 ⑥-b）。
       **本地行无 `card_id` 而确有可写或可清空字段 ⇒ `INVALID_ARG` 整单拒**（与上一单 `mature_year`
       那条既有行为**逐字一致**：不猜、不降级成「只写本地」）。 */
    const changedPatch = {}
    changed.forEach((key) => {
      changedPatch[key] = patch[key]
    })
    /* 两集拆分：非空 ⇒ `fields`；空值 ⇒ `clear`（两个投影单点在 `cardPersonWrite.js`）。 */
    const cardFields = cardPersonWrite.cardFieldsFromXiai(changedPatch)
    const clearKeys = cardPersonWrite.cardClearKeysFromXiai(changedPatch)
    /* **恰一次 CARD 调用**：有 `clear` ⇒ `cardClearFields`（同时携带 `fields`，单文档原子）；
       无 `clear` 而有 `fields` ⇒ `cardUpdateFields`；两集皆空 ⇒ **零 CARD 调用**（哨兵
       `{ok:true}` 占位，保持「无实质变更不打 CARD」）。失败 ⇒ 整单拒（零本地写、不产 plan）。 */
    let cardWrite = { ok: true }
    if (clearKeys.length > 0) {
      cardWrite = await cardPersonWrite.cardClearFields(text(row.card_id), clearKeys, cardFields)
    } else if (Object.keys(cardFields).length > 0) {
      cardWrite = await cardPersonWrite.cardUpdateFields(text(row.card_id), cardFields)
    }
    if (!cardWrite.ok) return cardEditCardDenial(cardWrite)

    /* ⑥-a **无实质变化** ⇒ `ok:true` ＋ `changed:[]` ＋ **无落盘计划**（零写入、不推 `updated_at`）。 */
    if (changed.length === 0) {
      return { ok: true, op: 'updatePerson', row: projectPersonEditRow(row), changed: [], plan: null }
    }

    /* ⑥-b 落盘计划（**唯一写点仍是 `persist()`**）：**只推指针 / 元数据键**（`updated_at`；
       属性键面真源 ＝ CARD（⑤-b 已先写 CARD 成功）⇒ 本地 `xiai_persons` **不再承载属性值**，
       变动字段一律不落本地（避免本地 / CARD 双主库漂移）；
       `created_at` / `created_by` / `code` / `card_id` / `source` … **一字不动**。 */
    const writeDoc = { updated_at: at }
    const match = text(row && row._id) ? { _id: text(row._id) } : found.match
    const outRow = Object.assign({}, projectPersonEditRow(row), writeDoc)
    return {
      ok: true,
      op: 'updatePerson',
      row: outRow,
      changed,
      plan: {
        op: 'updatePerson',
        writes: [
          { collection: COLLECTIONS.persons, action: 'update', match, doc: writeDoc, expectAtLeast: 1 }
        ]
      }
    }
  },

  /**
   * **審核印章外部導入行（採納 / 駁回；§3.55.4 / §3.55.5）**：① 載荷鍵面 → ② 批次 / 單行 / 决定值域 /
   * 理由长度 → ③ 審核人身份（服务端派生）→ ④ 讀導入行（批次或單行；只讀）→
   * **採納** ⇒ 對每條 `PENDING` 行按 `source` ＋ `source_seal_id` **冪等**整條落
   * `xiai_seals` ＋ `xiai_faces`（`review_status='APPROVED'`；重複採納**不改寫既有行**）；
   * **採納時逐條校驗影像引用對象存在**（缺失 ⇒ 該條拒絕 ＋ 零寫入；`kind=FACE` 無引用亦拒）；
   * **駁回** ⇒ **零寫入**（僅導入行狀態）。三態單向、終態不回退。reason 一律沿用既有凍結字面值。
   * **落庫鍵集與 `xiai-user-token` 的同名 op 逐字对齐**。
   * @param {object} payload 载荷（允许键见 `SEAL_IMPORT_REVIEW_ALLOWED_KEYS`）
   * @param {{uid:string, phone:string}} identity **服务端派生**的身份（唯一来源）
   * @param {number} nowSeconds 服务端时钟（秒；本函数唯一时源）
   */
  async reviewSealImport(payload, identity, nowSeconds) {
    if (payload === undefined || payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷（payload）；本次零寫入。')
    }
    const unknown = Object.keys(payload).filter((key) => SEAL_IMPORT_REVIEW_ALLOWED_KEYS.indexOf(key) === -1)
    if (unknown.length > 0) {
      const identityKeys = unknown.filter((key) => IDENTITY_KEYS.indexOf(key) !== -1)
      const hint =
        identityKeys.length > 0
          ? `其中身份類欄位（${identityKeys.join('、')}）由服務端記錄，一律不採信前端自稱`
          : '如實報回，不靜默丟鍵'
      return deny(REASONS.INVALID_FIELD, `載荷含未知欄位：${unknown.join('、')}（${hint}）；本次零寫入。`)
    }
    const batchId = text(payload.batch_id)
    const importId = text(payload.import_id)
    if (!batchId && !importId) {
      return deny(REASONS.MISSING_REQUIRED, '缺少導入批次號（batch_id）或導入行號（import_id）⇒ 拒絕審覈；本次零寫入。')
    }
    const rawDecision = text(payload.decision)
    const decision = LEGACY_DECISION[rawDecision] || rawDecision
    if (DECISIONS.indexOf(decision) === -1) {
      return deny(
        REASONS.INVALID_VALUE,
        `審覈決定「${rawDecision || '（空）'}」不在允許的 2 類之內（ACCEPTED 採納 / REJECTED 駁回）⇒ 拒絕寫入；本次零寫入。`
      )
    }
    const rawNote = payload.note === undefined || payload.note === null ? '' : payload.note
    if (typeof rawNote !== 'string') {
      return deny(REASONS.INVALID_VALUE, '駁回理由必須是文字 ⇒ 拒絕審覈；本次零寫入。')
    }
    const noteText = rawNote.trim()
    if (noteText.length > MAX_NOTE_LENGTH) {
      return deny(REASONS.INVALID_VALUE, `駁回理由不得超過 ${MAX_NOTE_LENGTH} 字 ⇒ 拒絕審覈；本次零寫入。`)
    }
    if (!identityUsable(identity)) {
      return deny(REASONS.FORBIDDEN, '缺少可驗證的審核人身份；本次零寫入。')
    }
    /* ④ 读导入行（批次或单行；**只读** —— 不是写）。 */
    let targets = []
    if (importId) {
      const found = await readSealImportRow(importId)
      if (found) targets = [found.row]
    } else {
      targets = rowsOf(await resolveDb().collection(COLLECTIONS.sealImports).where({ batch_id: batchId }).get())
    }
    if (targets.length === 0) {
      return deny(REASONS.NOT_FOUND, `未找到匹配的印章外部導入行（batch_id：${batchId || '（空）'} / import_id：${importId || '（空）'}）；本次零寫入。`)
    }
    const accepted = decision === SEAL_IMPORT_STATUS.ACCEPTED
    const at = new Date(Math.floor(Number(nowSeconds)) * 1000).toISOString()
    const writes = []
    const acceptedIds = []
    const rejectedIds = []
    const skipped = []
    const failed = []
    let sealsCache = null
    let facesCache = null
    const sealsOf = async () => {
      if (sealsCache === null) sealsCache = rowsOf(await resolveDb().collection(COLLECTIONS.seals).get())
      return sealsCache
    }
    const facesOf = async () => {
      if (facesCache === null) facesCache = rowsOf(await resolveDb().collection(COLLECTIONS.faces).get())
      return facesCache
    }
    for (const row of targets) {
      const rid = text(row && row.id)
      const current = text(row && row.status) || SEAL_IMPORT_STATUS.PENDING
      const privatePatch = { status: decision, reviewed_at: at, reviewer_id: identity.uid }
      if (!accepted && noteText !== '') privatePatch.review_note = noteText
      /* 终态不回退：已审行**跳过**（幂等重放场景不改写既有终态）。 */
      if (current !== SEAL_IMPORT_STATUS.PENDING) {
        skipped.push(rid)
        continue
      }
      if (!accepted) {
        writes.push({ collection: COLLECTIONS.sealImports, action: 'update', match: { id: rid }, doc: privatePatch, expectAtLeast: 1 })
        rejectedIds.push(rid)
        continue
      }
      const sourceSealId = text(row && row.source_seal_id)
      if (!sourceSealId) {
        /* 幂等键缺失 ⇒ **该行失败、保持 PENDING 且零写入**（不动正式行、不改本行）。 */
        failed.push(rid)
        continue
      }
      const seals = await sealsOf()
      const existing = seals.find((item) => text(item && item.source_seal_id) === sourceSealId && text(item && item.source) === text(row && row.source))
      if (!existing) {
        /* **影像引用校验**：逐条校验引用对象存在（缺失 ⇒ 该条拒绝 ＋ 零写入）。 */
        const faceDefs = Array.isArray(row && row.faces) ? row.faces.map(normalizeSealImportFace) : []
        const resolvedFaces = []
        let dangling = false
        for (const face of faceDefs) {
          const hasRef = text(face.image_sha256) !== '' || text(face.image_storage_key) !== ''
          if (!hasRef) {
            if (face.kind === 'FACE') {
              dangling = true
              break
            }
            resolvedFaces.push({ face, image: null })
            continue
          }
          const image = await findSealImportImageRow(face)
          if (!image) {
            dangling = true
            break
          }
          resolvedFaces.push({ face, image })
        }
        if (dangling) {
          /* 该条失败：保持 PENDING 且零写入（不动 seals / faces、不改本行）。 */
          failed.push(rid)
          continue
        }
        const stampId = nextSealStampIdOf(seals)
        /* **R-5 / R-7**：取不到号（号域越界 ⇒ 返回 `''`）⇒ 该条失败、保持 PENDING 且零写入，
           **不落空 `stamp_id`**（`stamp_id` 恒 ＝ `sid`，旧 `XA…` 形态不再产出）。 */
        if (!stampId) {
          failed.push(rid)
          continue
        }
        const serial = sealStampSerialOf(stampId)
        const source = text(row && row.source)
        const sealName = text(row && row.seal_name)
        const sealDoc = {
          /* **源側擴面 51 鍵整條落正式行**（E-3；`category` 由下方平台別名覆盖 ⇒ 见注）。 */
          ...sealSourceFieldsOf(row),
          sealGroupId: `g-${serial}`,
          stamp_id: stampId,
          id: stampId,
          seal_name: sealName,
          name: sealName,
          transcription: text(row && row.transcription),
          dynasty: text(row && row.dynasty),
          seal_type: text(row && row.seal_type),
          category: text(row && row.seal_type),
          seal_style: text(row && row.seal_style),
          material: text(row && row.material),
          shape: text(row && row.shape),
          asset_kind: 'SEAL',
          /* **同置**：採納 ⇒ 正式行 `review_status='APPROVED'`（与导入行 `status='ACCEPTED'` 同时推进）。 */
          review_status: 'APPROVED',
          author: text(row && row.author),
          source,
          source_seal_id: sourceSealId,
          uploaded_by: identity.uid,
          created_at: at,
          updated_at: at
        }
        seals.push(sealDoc)
        writes.push({ collection: COLLECTIONS.seals, action: 'set', id: stampId, doc: sealDoc })
        const allFaces = await facesOf()
        const taken = new Set(allFaces.map((item) => text(item && item.id)))
        for (const { face, image } of resolvedFaces) {
          const faceId = nextFaceIdOf(stampId, face.kind, taken)
          taken.add(faceId)
          const isEdge = face.kind === 'EDGE'
          const faceDoc = {
            id: faceId,
            sealId: stampId,
            stamp_id: stampId,
            kind: face.kind,
            face_image_id: !isEdge && image ? text(image.id) : null,
            edge_image_ids: isEdge && image ? [text(image.id)] : [],
            seal_name: text(face.seal_name) || sealName,
            dynasty: text(face.dynasty) || text(row && row.dynasty),
            seal_type: text(face.seal_type),
            face_style: text(face.face_style),
            seal_class: text(face.seal_class),
            author: text(face.author),
            author_person_id: text(face.author_person_id),
            transcription: text(face.transcription),
            /* **影面新增鍵**（原样收；值域不封閉）—— 与 user-token 副本对齐。 */
            image_source_kind: text(face.image_source_kind),
            source,
            uploaded_by: identity.uid,
            created_at: at,
            updated_at: at
          }
          writes.push({ collection: COLLECTIONS.faces, action: 'set', id: faceId, doc: faceDoc })
          allFaces.push(faceDoc)
        }
      }
      writes.push({ collection: COLLECTIONS.sealImports, action: 'update', match: { id: rid }, doc: privatePatch, expectAtLeast: 1 })
      acceptedIds.push(rid)
    }
    return {
      ok: true,
      op: 'reviewSealImport',
      accepted,
      accepted_ids: acceptedIds,
      rejected_ids: rejectedIds,
      skipped,
      failed,
      plan: { op: 'reviewSealImport', writes }
    }
  }
})

/**
 * 落盘（**唯一写点**）。
 * 顺序执行计划里的写入；任一写失败 ⇒ 抛错（由调用方转 `STORAGE_UNAVAILABLE`）。
 * @param {{op:string, writes:Array<object>}} plan
 * @returns {Promise<Array<object>>} 逐写的读数（集合名 / 动作 / 受影响行数）
 */
async function persist(plan) {
  if (!plan || !Array.isArray(plan.writes) || plan.writes.length === 0) {
    throw new Error('empty-persist-plan')
  }
  const db = resolveDb()
  const readouts = []
  for (const write of plan.writes) {
    if (!write || typeof write !== 'object') throw new Error('malformed-persist-write')
    if (write.action === 'set') {
      await db.collection(write.collection).doc(write.id).set(write.doc)
      readouts.push({ collection: write.collection, action: 'set', id: write.id })
      continue
    }
    if (write.action === 'update') {
      const result = await db.collection(write.collection).where(write.match).update(write.doc)
      const updated = updatedCountOf(result)
      if (typeof write.expectAtLeast === 'number' && updated !== null && updated < write.expectAtLeast) {
        /* 命中 0 行 ⇒ 并发改动 / 单号不存在 ⇒ 结构化失败（**不伪装 FORBIDDEN**）。 */
        throw new Error(`update-matched-too-few:${updated}`)
      }
      readouts.push({ collection: write.collection, action: 'update', updated })
      continue
    }
    throw new Error(`unknown-persist-action:${String(write.action)}`)
  }
  return readouts
}

module.exports = {
  COLLECTIONS,
  CORRECTION_STATUS,
  LEGACY_DECISION,
  DECISIONS,
  MARKABLE_FIELDS,
  DYNASTY_OPTIONS,
  FACE_CONTENT_OPTIONS,
  FACE_STYLE_OPTIONS,
  SEAL_CLASS_OPTIONS,
  VALUE_DOMAINS,
  ALLOWED_KEYS,
  IDENTITY_KEYS,
  IDENTITY_PROJECTION_KEYS,
  MAX_NOTE_LENGTH,
  MAX_ID_LENGTH,
  PUBLIC_PROJECTION_KEYS,
  PUBLIC_SCHEMA,
  PUBLIC_ID_PREFIX,
  /* 外部批量導入審核面（批 2 前置 §3.54.14 / §3.54.15；供离线自检直接断言）。 */
  PERSON_IMPORT_REVIEW_ALLOWED_KEYS,
  PERSON_IMPORT_STATUS,
  /* **印人信息補充 / 編輯面（本單）**：封闭键面 / 值域上限 / 禁写键（供离线自检直接断言）。 */
  PERSON_EDIT_ID_KEY,
  PERSON_EDIT_ALLOWED_KEYS,
  PERSON_EDIT_STRING_LIMITS,
  PERSON_EDIT_ARRAY_LIMITS,
  PERSON_EDIT_ARRAY_ITEM_LIMIT,
  PERSON_EDIT_MULTILINE_KEYS,
  PERSON_EDIT_ROW_KEYS,
  PERSON_EDIT_FORBIDDEN_KEYS,
  /* 印章外部批量導入審核面（批 3 前置 §3.55.5 / §4.1.17；供离线自检直接断言）。 */
  SEAL_IMPORT_REVIEW_ALLOWED_KEYS,
  SEAL_IMPORT_STATUS,
  SEAL_IMPORT_SEAL_FIELDS,
  SEAL_IMPORT_FACE_FIELDS,
  OPS,
  setOpsDbProvider,
  opsDbInjected,
  resolveDb,
  readCorrectionRow,
  readPersonImportRow,
  readSealImportRow,
  readRoleRow,
  IDENTITY_SOURCES,
  isSessionIdentity,
  identitySourceOf,
  identityUsable,
  buildProjection,
  persist,
  normalizePhone
}
