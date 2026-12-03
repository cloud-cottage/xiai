'use strict'
/**
 * 玺爱 · **首页印章卡片分页聚合读面（`listSealCards`）＋ 主印面回填（`repairPrimaryFace`）**
 * ============================================================================
 * 背景（线上实测）：首页曾一次性水合全库（1,251 印章 ＋ 1,741 印面 ＋ 6,439 影像 ≈ 11,800 行）
 * ⇒ 首屏 28〜42 秒。本模块把「读面」改成**服务端分页 ＋ 聚合 DTO**：
 *   · 一页只回 ≤60 枚**卡片**（每枚恰 16 键的扁平 DTO），**不回 URL、不回字节**；
 *   · 缩略图 / 展示件键由服务端**按主印面影像行的真实 `storage_key` 派生**（**不是**一律 `.png`）：
 *       - `storage !== 'server'`（如 bundled 占位行 `placeholder/seal-no-image`）⇒
 *         `display_key` / `thumb_key` **皆空串**（云端桶里没有这个对象 ⇒ 前端自渲染本地占位图）；
 *       - `storage_key` 以 `.tiff` 结尾（源件行）⇒ `display_key = xiai/images/<sha 前兩位>/<sha>.png`
 *         （既有派生规则，一字不变）；
 *       - 其余扩展名（`.png` / `.jpg` / `.jpeg` / `.webp`）⇒ `display_key = storage_key` **原样**；
 *       - `thumb_key = xiai/thumb/<sha 前兩位>/<sha>.webp`（**仅当 `display_key` 非空**；
 *         该对象**允许不存在** ⇒ 前端负责三级回落 thumb → display → 本地占位图；
 *         **无真实 `storage_key` 的派生路除外**：两键同为派生 `.png`，见 `coverKeysOf` ④）；
 *       - **无影像行（或行上无 `storage_key`）且面行无 `image_storage_key`** ⇒ 面行仍带
 *         `image_sha256` 时沿用既有派生 `.png`（改前口径不变），连摘要也没有 ⇒ 两键皆空串；
 *     客户端据此自行取图 ⇒ 页面不再需要全库影像行；
 *   · 0 面印章（数据层允许、展示层不列）**一律不进 `rows`**；印章侧 `where` 恒带
 *     **`face_count >= 1`**（＝ `xiai_seals.face_count` 字段；与 rows 侧零面过滤**同一判据**
 *     ＝「非 `EDGE` 面行数 ≥ 1」）⇒ `total` / `has_more` / `next_cursor` / `rows`
 *     **同一命中集**（「共 1251 枚」与实际可加载数不再分叉）。`face_count` 由新建 / 删除
 *     FACE 行的各路径**同批维护**、历史行由管理员 op `repairSealFaceCount` 一次性回填。
 *
 * 契约（**已冻结，一个字不得改**）：
 *   ① 公开读 action：`listSealCards`（**匿名可调**，不验 token）
 *      载荷封闭键面 `{ limit, cursor, dynasty, seal_type, face_style, category, q }`（**恰 7 键**）
 *        · `limit` 整数 1〜60、缺省 48；越界 / 非整数 ⇒ `INVALID_VALUE`（**零读**）
 *        · `cursor` 上一页最后一枚的 `stamp_id`（升序、**不含**）；空串＝首页
 *        · 四个筛选键：空串＝不限；`dynasty` / `category` 过滤 `xiai_seals`，
 *          `seal_type` / `face_style` 过滤**主印面**（`xiai_faces`）
 *        · `q` 关键词（**缺省 ＝ 空串 ＝ 不检索**）：字符串、trim 后长度 > 40 ⇒ `INVALID_VALUE`
 *          （**零读**）；非字符串 ⇒ `INVALID_VALUE`。**服务端全库检索** —— 对 `xiai_seals` 做
 *          大小写不敏感**包含**匹配，字段集**逐字 12 个**（§3.81.4／v1.104 由 9 扩 12）
 *          （`stamp_id / seal_name / seal_wen / seal_wen_chs / transcription / category /
 *          dynasty / seal_yz / seal_yz_person_name / seal_yzzkz / seal_yzzkz_chs / author`；
 *          **印文两键为主**，`transcription` 仅 2 行有值、一并纳入但不作依赖；
 *          **印主原文 `seal_yz`、篆者繁简 `seal_yzzkz` / `seal_yzzkz_chs` 为补搜不到人名的三键**；
 *          数字标志 `seal_zyz`（值恒 `1`、非人名）**不入表** —— 入表只会让含 `1` 的查询误命中），
 *          正则元字符**必须转义**；查询词取
 *          `variants = dedupe([q, s2t(q)])`（简→繁真源 ＝ `lib/authorMatch.js` 同一张逐字表），
 *          **任一形态 × 任一字段命中即命中**（OR），再与四维筛选**叠加 AND**；
 *          `total` ＝ **命中总数**（不是已载入数；＝ 四维 ＋ 关键词命中**且 `face_count >= 1`**
 *          的章数 —— 零面章不计），`has_more` / `next_cursor` 按同一命中集分页。
 *      回包键面封闭 `{ ok:true, rows, next_cursor, has_more, total }`；`ok:false` ⇒ 恰 3 键
 *      `{ ok:false, reason, message }`（`reason` 只用 `lib/config.js::REASONS` 冻结值）。
 *      `rows` 每枚**恰 16 键**：`stamp_id / seal_name / dynasty / category / primary_face_id /
 *      face_count / edge_count / image_id / image_sha256 / image_mime / width / height /
 *      thumb_key / display_key / author_person_id / author_card_id`（**键名与键数冻结**；
 *      `thumb_key` / `display_key` 的**取值规则**见本文件头部「按影像行真实 `storage_key` 派生」
 *      五条 —— bundled 占位行与**无引用的**无影像行两键皆空串，由前端渲染本地占位图；
 *      末两键 ＝ **作者指针翻译**（`author_card_id` ＝ CARD 九位 `person_id`），服务端**不取名**，
 *      指针解析不出 ⇒ 两键皆空串）。
 *   ② 管理员 op：`repairPrimaryFace`（落 `ADMIN_OPS`）—— 扫「有 FACE 面但无任何
 *      `is_primary=true`」的章，把 `face_no` 最小的 FACE 行置 `is_primary:true`；`EDGE` 永不置；
 *      幂等（已有 primary 的章不碰）；`dry_run`（缺省 true）**零写**；回包恰 6 键
 *      `{ ok, scanned, eligible, written, samples, next_cursor }`（`dry_run` 与真写**同形**、
 *      `dry_run` 时 `written` 恒 0；`samples` ≤ 5 条、元素恰 3 键
 *      `{ row_id, face_id, face_no }`）。
 *      载荷封闭**恰 3 键** `{ dry_run, limit, cursor }`：`cursor` ＝ 上轮回包的 `next_cursor`
 *      （字符串、缺省 ＝ 从头；非空长度 1〜64；非字符串 ⇒ `INVALID_VALUE`；未知键 ⇒ `INVALID_FIELD`）；
 *      窗口 ＝ 印章行按 **`_id` 升序、严格大于 `cursor`** 的前 `limit` 行；`next_cursor` ＝
 *      **本窗口最后一条被扫描行的 `_id`**（不是最后一条被写的）、窗口扫空 ⇒ 空串。
 *   ③ 公开读 op：`suggestAuthors`（**匿名可调**，`PUBLIC_OPS` 第 2 成员；§3.82.4）
 *      —— 载荷封闭恰 3 键 `{face_id, name, limit}`、回包恰 4 键 `{ok, query, normalized,
 *      candidates}`（候选元素恰 7 键）；**零写、零扣费**；无命中 ⇒ `ok:true` ＋ `[]`。
 *   ④ 管理员 op：`repairAuthorPersonId`（落 `ADMIN_OPS`；§3.82.5）—— 只扫 `kind='FACE'`
 *      且无 `author_person_id` 的行，四道匹配**阈值 80** 回填 `author_person_id` ＋
 *      `author_match`（恰 5 键）＋ 印章级 `xiai_seal_links` 补条（幂等）；`EDGE` 一律不处理；
 *      `dry_run` 回包恰 6 键 `{ok, scanned, eligible, matched, samples, next_cursor}`、
 *      真写恰 7 键 `{ok, scanned, eligible, matched, written, failed, next_cursor}`
 *      （`samples` ≤ 5 条、元素恰 4 键 `{row_id, query, person_id, score}`；
 *      `failed` 元素恰 2 键 `{_id, reason}`）；**不产 `plan`**。
 *   ⑤ 管理员 op：`repairSealFaceCount`（落 `ADMIN_OPS`；`ADMIN_OPS` 38 → 39）—— **一次性回填
 *      `xiai_seals.face_count`**（＝ 该章**非 `EDGE`** 面行数；新建 / 删除 FACE 行的各路径已同批
 *      维护，本 op 只补历史行与漂移）。载荷封闭**恰 3 键** `{ dry_run, limit, cursor }`
 *      （缺省 `{dry_run:true, limit:200, cursor:''}`；`cursor` **必须随载荷回传** ⇒ 双向分页，
 *      不得只在回包里给 `next_cursor`）；窗口 ＝ `xiai_seals` 按 **`_id` 升序、严格大于 `cursor`**
 *      的前 `limit` 行；**回包恒恰 5 键** `{ ok, scanned, eligible, written, next_cursor }`
 *      （`dry_run` 与真写**同形**、`dry_run` 时 `written` 恒 0）：`scanned` ＝ 本窗口扫到的章数、
 *      `eligible` ＝ 其中「`face_count` 与实况不符」的章数（**已是正确值 ⇒ 不写**，幂等）、
 *      `written` ＝ **整窗读回**确认已落的章数、`next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**
 *      （不是最后一条被写的；窗口扫空 ⇒ 空串）。**零新集合、不产 `plan`、`reason` 零新增**。
 *
 *   ⑥ 公开读 op：`listSealImages`（**匿名可调**，`PUBLIC_OPS` 第 7 成员；`6 → 7`，恒零写）
 *      —— 搜索结果页影像瀑布流的数据源。载荷封闭**恰 7 键**、与 ① **同名同义**
 *      （复用同一张 `LIST_SEAL_CARDS_ALLOWED_KEYS` 键面门与同一组 `limit` / 四维 / `q`
 *      判定，**拒绝语义不写第二套**；只差 `limit` 缺省 60、上界 96）。回包**恰 5 键**
 *      `{ok, rows, next_cursor, has_more, total}` —— **降级轮回同一张表**：DB 不可用 /
 *      未配置 ⇒ `{ok:false, rows:[], next_cursor:, has_more:false, total:0}`
 *      （**不抛异常、不加 `message` 键**）；`rows` 元素**恰 13 键**
 *      （`LIST_SEAL_IMAGES_ROW_KEYS`）；`total` ＝ **命中印章数**（复用 ① 的 `countRows`
 *      同一把尺，**不是影像总张数**）。过滤（整条不出）＝ `hidden` ＋ 非 `server`
 *      占位行 ＋ 印章侧 `face_count >= 1`；分页 ＝ 印章 `_id` 升序开窗逐章展开可见影像、
 *      不透明游标 base64(JSON `{seal_id, image_id}`)（解不开 / 缺字段 ⇒ `INVALID_VALUE`
 *      ＋ **零读**）。
 * 性能口径（**本模块的硬约束**）：
 *   · **零全表扫描做分页** —— 分页一律交给 DB（`cursor` ＋ 升序 ＋ `limit`），服务端只在内存里
 *     处理「一页 ＋ 一个缓冲窗口」；
 *   · 单次请求的集合查询面固定且小：无面筛选 ⇒ 2 次（印章页 ＋ 该页印面）；有面筛选 ⇒ 3 次
 *     （印面候选 ＋ 印章页 ＋ 该页印面）；另有 **1 次 `count()`**（`total`，服务端计数、不传行）
 *     与 **1 次按主印面 `image_id` 的小批量影像读**（≤ `limit` 枚；只为取摘要 / 容器 / 像素尺寸
 *     **与 `visibility`**，**不读字节、不读全库**）。该影像读**恒发**（同批 `in` 查询、零 N+1）：
 *     `visibility` 只活在影像行上 ⇒ 少读一次就等于把「`hidden` 不外泄」这道读面闸门判空
 *     （2026-11-17 读面闸门；见 `CARD_IMAGE_PROJECTION_KEYS` 末位 `visibility`）。
 *   · **关键词 `q` 不新增任何读点**：它只是 `xiai_seals` 的 `where` 片段（`$or` 子句），
 *     与四维筛选同沉一次窗口读 ＋ 一次 `count()`；**绝不在服务端拉全表回内存过滤**。
 *   · **查询次数不变、往返变短（P1-4）**：`count()` 只依赖已定型的 `sealMatch`，与
 *     「窗口读 → 面读 → 影像读」那条因果链无依赖 ⇒ **与整条链并行发出**（2 路）；
 *     每页少一个往返，读次数与命中集口径一字未改。
 *   · **中间层只搬用得上的键（P2-9）**：窗口印章行按 `CARD_SEAL_PROJECTION_KEYS`、影像行按
 *     `CARD_IMAGE_PROJECTION_KEYS` **当场收窄**（印文 / 转录 / 印主 / `bytes` /
 *     容器事实字段不进内存）；**回包仍是那条 16 键卡片 DTO**，键名与取值规则一字未改。
 *   · `has_more` **不由客户端推算**：本轮多取 1 枚卡片（`limit + 1`）作为判据；窗口耗尽且无
 *     多余枚 ⇒ `false`。
 *
 * 主印面口径：`is_primary === true` 的 FACE 面；**无标记时兼容**取 `face_no` 最小的 FACE 面
 * （历史行未回填）。`EDGE`（边款）**永不**参与主印面判定。
 */

const { REASONS, deny, isCollectionNotExistError } = require('./config.js')
/* **P2-8 结构化日志**：打点一律走 `lib/log.js`（单点硬脱敏；本仓别处不再直呼 console）。 */
const log = require('./log.js')
/* **CARD 主库客户端**：人物读面（`listPersonCards` / `getPersonCard`）与两个匹配面
   （`suggestAuthors` / `repairAuthorPersonId`）的**首选源**。本文件只调它的读写封装，
   零集合句柄、零域名（见 `lib/cardApi.js` 头注）。 */
const cardApi = require('./cardApi.js')
/* **作者校验（§3.82）实现单点**：归一 / 四道匹配 / 载荷与回包键面的**纯函数引擎**在
   `lib/authorMatch.js`（零 DB、零写点）；本文件只做**读写接线**（与 `repairPrimaryFace` 同法）。 */
const authorMatch = require('./authorMatch.js')
/* **作者展示名单点（写入路径修复单）**：`repairAuthorPersonId` 面行 `update` 同批写 `author`
   的**唯一取名入口**（不自拼取名、不新建第二个 CARD 客户端）。 */
const authorText = require('./authorText.js')

/** 延迟取 `lib/ops.js`（打破加载环；离线自检不需要 SDK）。 */
function opsOf() {
  return require('./ops.js')
}

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/** 读响应里的行数组（形态容错；认不出 ⇒ `[]`，**明确空集、不猜**）。 */
function rowsOfReply(reply) {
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
 * 行 ⇒ **投影子集**（P2-9：只留下游真读的键；缺键**不补** `undefined`）。
 * 下游一律 `text(row[key])` / `Number(row[key])` 取用 ⇒ 缺键与空值同义，故「不补键」
 * 既不放宽也不收紧任何判定（只减内存与 Map 里搬来搬去的字段）。
 * @param {object} row 整行
 * @param {Array<string>} keys 投影键面（见 `CARD_SEAL_PROJECTION_KEYS`）
 * @returns {object} 新对象（**不改原行**）
 */
function projectRowOf(row, keys) {
  if (!row || typeof row !== 'object') return row
  const out = {}
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) out[key] = row[key]
  }
  return out
}

/** 行数组投影（同一键面；非数组 ⇒ `[]`，**明确空集、不猜**）。 */
function projectRowsOf(rows, keys) {
  return (Array.isArray(rows) ? rows : []).map((row) => projectRowOf(row, keys))
}

/* --------------------------------------------------------------------------
 * 冻结键面（**唯一真源**；`index.js` 的按 op 收窄透传与离线自检都引这里）
 * -------------------------------------------------------------------------- */

/**
 * `listSealCards` 载荷封闭键面（**恰 7 键**；`q` 为本单新增的关键词键）。
 */
const LIST_SEAL_CARDS_ALLOWED_KEYS = Object.freeze([
  'limit',
  'cursor',
  'dynasty',
  'seal_type',
  'face_style',
  'category',
  'q'
])

/** 关键词 `q` 的长度上界（**trim 后 > 40 ⇒ `INVALID_VALUE`（零读）**；非字符串 ⇒ `INVALID_VALUE`）。 */
const LIST_SEAL_CARDS_MAX_QUERY_LENGTH = 40

/**
 * 关键词检索字段集（**逐字 12 个，顺序即契约顺序**；§3.81.4／v1.104 由 9 扩 12）：印文繁体 `seal_wen`
 * ＋ 简体 `seal_wen_chs` 为主键面；`transcription` 全库仅 2 行有值 ⇒ 一并纳入、**不作依赖**；
 * 其余四维同源字段（`category` / `dynasty`）与标识字段（`stamp_id` / `seal_name` /
 * `seal_yz_person_name` / `author`）一并可命中。**本单补的三键**：印主原文 `seal_yz`、
 * 篆者繁体 `seal_yzzkz` ＋ 简体 `seal_yzzkz_chs` —— 缺它们 ⇒ 「搜赵之谦 0 条」
 * （篆者 25/26 枚、印主 381 行有值全落检索外）。数字标志 `seal_zyz`（值恒 `1`、非人名）
 * **不入表**。**大小写不敏感**由 `options:'i'` 给出（服务端实测：`aaaab` / `AAAAB` / `AaAaB` 同命中）。
 */
const LIST_SEAL_CARDS_SEARCH_FIELDS = Object.freeze([
  'stamp_id',
  'seal_name',
  'seal_wen',
  'seal_wen_chs',
  'transcription',
  'category',
  'dynasty',
  'seal_yz',
  'seal_yz_person_name',
  'seal_yzzkz',
  'seal_yzzkz_chs',
  'author'
])

/**
 * 卡片行封闭键面（**恰 16 键**；顺序即回包顺序）。
 *
 * **本单（广场卡片显示作者）追加末两键**：`author_person_id`（本地印人号 `PR…`）＋
 * `author_card_id`（CARD 九位 `person_id`）。**服务端只做指针翻译、不取名**（显示名由前端按
 * 已加载的 CARD 人物索引解析）；两键**同生同灭** —— 指针解析不出（人号 / `card_id` 任一拿不到）
 * ⇒ **两键皆空串**（不落 `null`、不删键，键面恒 16）。
 */
const CARD_ROW_KEYS = Object.freeze([
  'stamp_id',
  'seal_name',
  'dynasty',
  'category',
  'primary_face_id',
  'face_count',
  'edge_count',
  'image_id',
  'image_sha256',
  'image_mime',
  'width',
  'height',
  'thumb_key',
  'display_key',
  'author_person_id',
  'author_card_id'
])

/**
 * **作者指针值域门（本单｜双端同判）**：只有 `PR` ＋ 9 位（本地印人号）或 9 位纯数字
 * （CARD `person_id`）两种**形态**才允许进 `author_person_id` / `author_card_id`。
 *
 * 为什么必须有：`xiai_corrections_public` 的 `field='author'` ∧ `status='ACCEPTED'` 里混着
 * **旧自由文本时代的遗留值**（值是人名，如 `黃士陵`）—— 这类值**当作没有勘误**：退回印面行
 * 原值、**不报错**、**不把人名塞进指针两键**。面行原值同门（形态不合法 ⇒ 视作解析不出 ⇒
 * 两键皆空串）。前端 `src/data/db.js::resolveAuthorName` 走索引取名前判**同一形态**
 * （两侧各一份字面值；云函数与前端不共享模块，故逐字同判）。
 */
const AUTHOR_PERSON_REF_PATTERN = /^(?:PR\d{9}|\d{9})$/

/** `listSealCards` 成功回包键面（**恰 5 键**）。 */
const LIST_SEAL_CARDS_SUCCESS_KEYS = Object.freeze(['ok', 'rows', 'next_cursor', 'has_more', 'total'])

const LIST_SEAL_CARDS_DEFAULT_LIMIT = 48
const LIST_SEAL_CARDS_MAX_LIMIT = 60

/**
 * **热度序（写死的三键，唯一真源）**：`view_count desc` → `created_at desc` → `stamp_id desc`。
 * 第三键**只为稳定序**（同热度同创建时间时防分页重漏），不改变业务语义、不进任何回包。
 * 键属性 `numeric: true` ⇒ 退路按数值比较（字符串数字也换算；缺失 / 非有限数按「最低档」）。
 */
const CARD_SEAL_SORT_KEYS = Object.freeze([
  Object.freeze({ field: 'view_count', direction: 'desc', numeric: true }),
  Object.freeze({ field: 'created_at', direction: 'desc', numeric: false }),
  Object.freeze({ field: 'stamp_id', direction: 'desc', numeric: false })
])

/**
 * 分页游标（**语义 ＝ 偏移量**，不再是「上一页末枚 `stamp_id`」）：形态 `off:<n>`，
 * `n` 为十进制非负整数、**0〜7 位**；空串 ＝ 首页。与前端本机退路的
 * `LOCAL_CURSOR_PREFIX = 'off:'`（`src/services/sealCards.js`）**同形** ⇒ 视图层原样透传即可。
 */
const LIST_SEAL_CARDS_CURSOR_PREFIX = 'off:'
const LIST_SEAL_CARDS_CURSOR_MAX_DIGITS = 7
const LIST_SEAL_CARDS_CURSOR_PATTERN = new RegExp(`^${LIST_SEAL_CARDS_CURSOR_PREFIX}[0-9]{1,${LIST_SEAL_CARDS_CURSOR_MAX_DIGITS}}$`)

/** `repairPrimaryFace` 载荷封闭键面（**恰 3 键**：`dry_run` / `limit` / `cursor`）。 */
const REPAIR_PRIMARY_FACE_ALLOWED_KEYS = Object.freeze(['dry_run', 'limit', 'cursor'])
const REPAIR_PRIMARY_FACE_DEFAULT_LIMIT = 200
const REPAIR_PRIMARY_FACE_MAX_LIMIT = 500
/** `cursor` 长度上界（非空串 1〜64；空串 ＝ 从头、与缺省同义；越界 ⇒ `INVALID_VALUE`）。 */
const REPAIR_PRIMARY_FACE_MAX_CURSOR_LENGTH = 64
/**
 * `repairPrimaryFace` **回包键面（恰 6 键，`dry_run` 与真写同形）**：
 * `{ok, scanned, eligible, written, samples, next_cursor}` —— 本常量**逐字即该 6 键**
 * （含 `ok`；`ok` 与信封同值、`index.js` 叠之幂等）。`index.js` 按 op 收窄透传引这里。
 * 诊断键 `samples` 是排障唯一入口，**不得为凑键数而牺牲**（裁定一）。
 */
const REPAIR_PRIMARY_FACE_READOUT_KEYS = Object.freeze([
  'ok',
  'scanned',
  'eligible',
  'written',
  'samples',
  'next_cursor'
])
/** `repairPrimaryFace` 回包 `samples` 元素封闭键面（**恰 3 键**、最多 5 条）。 */
const REPAIR_PRIMARY_FACE_SAMPLE_KEYS = Object.freeze(['row_id', 'face_id', 'face_no'])

/**
 * 印章侧零面过滤的**唯一阈值**（`face_count >= 1`）：`listSealCards` 的窗口读与 `count()`
 * 共用这一个条件 ⇒ `total` / `has_more` / `next_cursor` / `rows` 同一命中集。
 * **不写第二套**：rows 侧仍按面行实况算（`faceCount < 1 ⇒ continue`，双保险）。
 */
const LIST_SEAL_CARDS_MIN_FACE_COUNT = 1

/** `repairSealFaceCount` 载荷封闭键面（**恰 3 键**：`dry_run` / `limit` / `cursor`）。 */
const REPAIR_SEAL_FACE_COUNT_ALLOWED_KEYS = Object.freeze(['dry_run', 'limit', 'cursor'])
const REPAIR_SEAL_FACE_COUNT_DEFAULT_LIMIT = 200
const REPAIR_SEAL_FACE_COUNT_MAX_LIMIT = 500
/** `cursor` 长度上界（非空串 1〜64；空串 ＝ 从头、与缺省同义；越界 ⇒ `INVALID_VALUE`）。 */
const REPAIR_SEAL_FACE_COUNT_MAX_CURSOR_LENGTH = 64
/**
 * `repairSealFaceCount` **回包键面（恰 5 键，`dry_run` 与真写同形）**：
 * `{ok, scanned, eligible, written, next_cursor}` —— 本常量**逐字即该 5 键**（含 `ok`；
 * `ok` 与信封同值、`index.js` 叠之幂等）。`index.js` 按 op 收窄透传引这里。
 */
const REPAIR_SEAL_FACE_COUNT_READOUT_KEYS = Object.freeze(['ok', 'scanned', 'eligible', 'written', 'next_cursor'])

/**
 * `repairSealViewCount` 载荷封闭键面（**恰 3 键**：`dry_run` / `limit` / `cursor`）——
 * 与 `repairSealFaceCount` **同形同门**（同型回填 op，裁定 §5）。
 */
const REPAIR_SEAL_VIEW_COUNT_ALLOWED_KEYS = Object.freeze(['dry_run', 'limit', 'cursor'])
const REPAIR_SEAL_VIEW_COUNT_DEFAULT_LIMIT = 200
const REPAIR_SEAL_VIEW_COUNT_MAX_LIMIT = 500
/** `cursor` 长度上界（非空串 1〜64；空串 ＝ 从头、与缺省同义；越界 ⇒ `INVALID_VALUE`）。 */
const REPAIR_SEAL_VIEW_COUNT_MAX_CURSOR_LENGTH = 64
/**
 * `repairSealViewCount` **回包键面（恒恰 5 键，`dry_run` 与真写同形）**：
 * `{ok, scanned, eligible, written, next_cursor}` —— 本常量**逐字即该 5 键**（含 `ok`；
 * `ok` 与信封同值、`index.js` 叠之幂等）。`index.js` 按 op 收窄透传引这里。
 */
const REPAIR_SEAL_VIEW_COUNT_READOUT_KEYS = Object.freeze(['ok', 'scanned', 'eligible', 'written', 'next_cursor'])
/** `view_count` 的回填值（数据契约：整数且 ≥ 0，缺省 0）。 */
const REPAIR_SEAL_VIEW_COUNT_FILL_VALUE = 0

/** 一页印章的读取窗口：`limit + 1` 枚卡片之外再留缓冲（0 面印章 / 面筛选不中的会被跳过）。 */
const CARD_SEAL_WINDOW_FACTOR = 3
const CARD_SEAL_WINDOW_MAX = 180
/** 窗口补读轮数（窗口内可展示卡片不足时再读一轮；**上限固定**，绝不循环到全表）。 */
const CARD_SEAL_WINDOW_ROUNDS = 2
/** 面筛选用候选面窗口（只用 `sealId` 排序取子集，**不读全库影像**）。 */
const CARD_FACE_CANDIDATE_CHUNK = 400
/** 单批影像读上限（＝一页卡片的主印面数；`limit ≤ 60`）。 */
const CARD_IMAGE_BATCH_MAX = 60
/** 退路读面（假体无 `command` / `orderBy` / `skip`）的单次扫描上限（**只服务离线自检**）。 */
const CARD_FALLBACK_SCAN_CAP = 5000

/**
 * **投影键面（P2-9 传输瘦身；本文件内部约定，不是回包契约 —— 回包仍是 16 键卡片 DTO）**
 * ============================================================================
 * 列表读面把整行搬进内存之前先按这里收窄：下游（`cardDetailsOfSealRows` /
 * `primaryMatches` / `coverKeysOf`）只读这些键，其余字段一律不进内存、也不随 Map 流转。
 *   · 印章行：`sealKeyOf` 的四级取键（`stamp_id` → `sid` → `id` → `_id`）＋ 卡片四字段
 *     （`seal_name` / `name` / `dynasty` / `category`）；印文 / 转录 / 印主等检索字段
 *     （`seal_wen*` / `transcription` / `seal_yz*`）只在 DB 侧 `where` 用，**不必读回**；
 *   · 影像行：`id` / `_id`（`image_id` 查表键）＋ 摘要 / 容器 / 像素尺寸 ＋ 封面派生两键
 *     （`storage` / `storage_key`）—— `bytes` / `stamp_id` / `kind` / `seq` / `updated_at`
 *     与影像的容器事实字段（`palette*` / `colorType` / `bitDepth` / `neutral`）**一概不搬**
 *     （展示面零用途）。
 * **面行不投影**：`primaryMatches` 以**面筛选键面**（当前的 `seal_type` / `face_style`，
 * 与载荷封闭键面同源）动态取键 ⇒ 投影要与那张筛选表再耦一处，收益又只是几个标量字段，
 * 得不偿失（面行本身不带任何配色 / 容器类大字段）。
 * **新增消费键 ⇒ 必须同步加到这里**（否则投影后该键恒缺 ＝ 静默丢字段）。
 */
const CARD_SEAL_PROJECTION_KEYS = Object.freeze([
  'stamp_id',
  'sid',
  'id',
  '_id',
  'seal_name',
  'name',
  'dynasty',
  'category'
])
const CARD_IMAGE_PROJECTION_KEYS = Object.freeze([
  'id',
  '_id',
  'sha256',
  'mime',
  'width',
  'height',
  'storage',
  'storage_key',
  /* **读面闸门（2026-11-17）**：`visibility` 是「本行是否可对普通用户露出」的**唯一**行级
     判据（`lib/ops.js::imageRowVisibilityOf`），卡片组装必须看得见它 —— 投影漏掉这个键
     ＝ 闸门永远读不到 `hidden`（静默失效）。 */
  'visibility'
])

/** 展示件 / 缩略图对象键的**唯一**派生处（形如 `xiai/images/<sha 前兩位>/<sha>.png`）。 */
const CARD_OBJECT_KEY_PREFIX = 'xiai/images'
/** 缩略件对象键前缀（与 `tools/display-artifacts/transcode.mjs::DEFAULT_THUMB_PREFIX` 逐字同值）。 */
const CARD_THUMB_KEY_PREFIX = 'xiai/thumb'
/** 缩略件扩展名（工具侧恒 webp：长边 ≤256 单件）。 */
const CARD_THUMB_KEY_EXT = 'webp'
/** 影像行 `storage` 的唯一真值（mapping.md §3；其它值 ⇒ 云端桶里没有这个对象）。 */
const CARD_IMAGE_SERVER_STORAGE = 'server'
/** 源件容器（只在源件行上出现；其余容器一律**原样回出**，不转码不改写）。 */
const CARD_SOURCE_TIFF_EXT = /\.tiff$/i
/** 非源件行允许原样回出的展示件扩展名族（与 `IMAGE_OBJECT_KEY_PATTERN` 末位分支同族）。 */
const CARD_DISPLAY_EXT = /\.(png|jpe?g|webp)$/i

/* --------------------------------------------------------------------------
 * 字段存取（行形态容错；**零第二套编号规则**）
 * -------------------------------------------------------------------------- */

/** 印章行 ⇒ 卡片主键（`stamp_id` → `sid` → `id` → `_id`；与其余读面同序）。 */
function sealKeyOf(row) {
  if (!row || typeof row !== 'object') return ''
  return text(row.stamp_id) || text(row.sid) || text(row.id) || text(row._id)
}

/** 印面行 ⇒ 所属印章键（`sealId` 为主 —— 建行侧两键同值同写）。 */
function faceSealKeyOf(row) {
  if (!row || typeof row !== 'object') return ''
  return text(row.sealId) || text(row.stamp_id) || text(row.seal_id)
}

function isEdgeFace(row) {
  return text(row && row.kind) === 'EDGE'
}

function faceNoOf(row) {
  const no = Number(row && row.face_no)
  return Number.isFinite(no) ? no : Number.POSITIVE_INFINITY
}

function faceRowKeyOf(row) {
  if (!row || typeof row !== 'object') return ''
  return text(row._id) || text(row.id)
}

/**
 * 该章的主印面：`is_primary === true` 的 FACE 面（多枚被标记时取 `face_no` 最小者）；
 * **无标记 ⇒ 兼容**取 `face_no` 最小的 FACE 面。`EDGE` 永不入选；无 FACE ⇒ `null`。
 * @param {Array<object>} faces 该章全部印面行
 * @returns {object|null}
 */
function primaryFaceOf(faces) {
  const source = Array.isArray(faces) ? faces.filter((row) => row && typeof row === 'object' && !isEdgeFace(row)) : []
  if (source.length === 0) return null
  const ordered = source.slice().sort((a, b) => faceNoOf(a) - faceNoOf(b))
  const flagged = ordered.find((row) => row.is_primary === true)
  return flagged || ordered[0]
}

/** 摘要 ⇒ 对象键（空摘要 ⇒ 空串；**不拼 URL、不回字节**）。 */
function objectKeyOfDigest(sha256) {
  const sha = text(sha256)
  if (sha === '') return ''
  return `${CARD_OBJECT_KEY_PREFIX}/${sha.slice(0, 2)}/${sha}.png`
}

/** 64 位小写十六进制摘要（空 / 畸形 ⇒ `''`；**不猜、不补零**）。 */
function digestOf(value) {
  const sha = text(value).toLowerCase()
  return /^[0-9a-f]{64}$/.test(sha) ? sha : ''
}

/** 摘要 ⇒ 缩略件对象键（`xiai/thumb/<sha 前兩位>/<sha>.webp`；空摘要 ⇒ 空串）。 */
function thumbKeyOfDigest(sha256) {
  const sha = digestOf(sha256)
  if (sha === '') return ''
  return `${CARD_THUMB_KEY_PREFIX}/${sha.slice(0, 2)}/${sha}.${CARD_THUMB_KEY_EXT}`
}

/**
 * 对象键内嵌的内容寻址摘要（`xiai/images|thumb/<sha 前兩位>/<sha>.<ext>` 且前两位 ≡ 摘要 ⇒ 摘要；
 * 其余形态（含 bundled 占位键 `placeholder/seal-no-image`）⇒ `''`，**不猜**）。
 */
function digestOfObjectKey(key) {
  const matched = /^xiai\/(?:images|thumb)\/([0-9a-f]{2})\/([0-9a-f]{64})\.[a-z0-9]+$/i.exec(text(key))
  if (!matched) return ''
  const sha = matched[2].toLowerCase()
  return matched[1].toLowerCase() === sha.slice(0, 2) ? sha : ''
}

/**
 * **主印面封面两键的唯一派生处**（按影像行**真实** `storage_key`，不是一律 `.png`）。
 *
 * 判序（逐条互斥，任一判不过 ⇒ 两键皆空串）：
 *   ① 影像行在场且 `storage !== 'server'`（bundled 占位行）⇒ 两键皆 `''`
 *      （云端桶里没有这个对象；前端渲染本地占位图）；
 *   ② `storage_key` 以 `.tiff` 结尾（源件行）⇒ `display_key` ＝ 既有派生 `.png`；
 *   ③ 其余扩展名（`.png` / `.jpg` / `.jpeg` / `.webp`）⇒ `display_key` ＝ `storage_key` **原样**；
 *   ④ 其它扩展名（`.gif` / 无扩展名）⇒ 两键皆 `''`（不造键）；**无行无键** ⇒ 面行自带摘要
 *      时沿用既有派生 `.png`（改前口径，`verify-public-ops` P3 钉住；**此路两键同键**），
 *      连摘要也没有 ⇒ 两键皆 `''`；
 *   ⑤ 有真实 `storage_key` 且 `display_key` 非空 ⇒ `thumb_key = xiai/thumb/<sha 前兩位>/<sha>.webp`
 *      （该对象**允许不存在** ⇒ 前端负责三级回落）；取不到摘要 ⇒ `thumb_key` 亦 `''`。
 * 影像行缺席时回落到**面行自带的影像引用**（`image_storage_key` / `image_sha256`）；
 * 连面行引用也没有 ⇒ `''`（**无行无摘要 ＝ 无从派生**，不编造对象键）。
 *
 * @param {object|null} image 主印面影像行（读到才传；缺席传 `null`）
 * @param {object|null} face 主印面行（`image_storage_key` / `image_sha256`）
 * @param {string} digest 卡片级摘要（`image.sha256` ／ 面行 `image_sha256` 已在调用方合并）
 * @returns {{displayKey:string, thumbKey:string}}
 */
function coverKeysOf(image, face, digest) {
  const empty = { displayKey: '', thumbKey: '' }
  const row = image && typeof image === 'object' ? image : null
  /* ① 非 `server` 行（bundled 占位行等）：桶里没有对象 ⇒ 两键皆空。 */
  if (row && text(row.storage).trim().toLowerCase() !== CARD_IMAGE_SERVER_STORAGE) return empty
  /* 键真源：影像行 `storage_key` 优先；行缺席 / 行上无键 ⇒ 面行自带引用。 */
  const storageKey = (row && text(row.storage_key)) || text(face && face.image_storage_key)
  const keySha = digestOfObjectKey(storageKey)
  const rowSha = digestOf(row && row.sha256) || digestOf(digest)
  if (keySha !== '' && rowSha !== '' && keySha !== rowSha) return empty // 键与摘要不一致 ⇒ 不猜不拼
  const sha = keySha || rowSha
  if (storageKey === '') {
    /* ④ 无行无键 ⇒ 面行自带摘要时**沿用既有派生 `.png`**（本模块改前口径；`verify-public-ops` P3
       钉住此形态）；连摘要也没有 ⇒ 两键皆 `''`（**无从派生，不编造对象键**）。
       此路 `thumb_key` 与 `display_key` **同键**（＝派生 `.png`）：只有摘要、没有真实 `storage_key`
       ⇒ **不足以断言** `xiai/thumb/` 产物键面（缩略件由离线转码工具上传，未必跑过这一枚）。 */
    const derived = objectKeyOfDigest(sha)
    return derived === '' ? empty : { displayKey: derived, thumbKey: derived }
  }
  if (CARD_SOURCE_TIFF_EXT.test(storageKey)) {
    /* ② 源件行 ⇒ 派生 `.png`（既有派生规则不变）。 */
    if (sha === '') return empty
    const displayKey = `${CARD_OBJECT_KEY_PREFIX}/${sha.slice(0, 2)}/${sha}.png`
    return { displayKey, thumbKey: thumbKeyOfDigest(sha) }
  }
  if (!CARD_DISPLAY_EXT.test(storageKey)) return empty /* ④ 非展示件族（含 bundled 占位键）。 */
  /* ③ 展示件行 ⇒ `storage_key` 原样；⑤ 摘要在场才给 thumb（允许对象不存在）。 */
  return { displayKey: storageKey, thumbKey: thumbKeyOfDigest(sha) }
}

/** 像素尺寸（未知 ⇒ `null`；**不假装 0**）。 */
function dimensionOf(value) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null
}

/* --------------------------------------------------------------------------
 * DB 适配（主路交给 DB 排序 / 游标；退路只服务离线假体，**绝不改变语义**）
 * -------------------------------------------------------------------------- */

function dbOf() {
  return opsOf().resolveDb()
}

function commandOf(db) {
  const command = db && db.command
  return command && typeof command.gt === 'function' ? command : null
}

/**
 * 退路读面：假体没有 `command` / `orderBy` / `skip` 时，把该集合的分页读回（**上限固定**），
 * 供调用方在内存里做「等值筛选 → 游标 → 排序 → 切片」。**只在注入式假体上发生**；
 * 生产 SDK 恒走主路（服务端排序 ＋ 游标）。
 */
async function readAllBounded(db, collection, cap) {
  const probe = db.collection(collection).where({})
  if (!probe || typeof probe.get !== 'function') throw new Error('DB_QUERY_UNSUPPORTED')
  const limit = Number.isFinite(Number(cap)) && Number(cap) > 0 ? Math.floor(Number(cap)) : CARD_FALLBACK_SCAN_CAP
  if (typeof probe.skip !== 'function') return rowsOfReply(await probe.get()).slice(0, limit)
  const collected = []
  let offset = 0
  for (let page = 0; page < 50; page += 1) {
    let chain = db.collection(collection).where({})
    if (typeof chain.orderBy === 'function') chain = chain.orderBy('_id', 'asc')
    if (offset > 0 && typeof chain.skip === 'function') chain = chain.skip(offset)
    if (typeof chain.limit === 'function') chain = chain.limit(1000)
    const rows = rowsOfReply(await chain.get())
    if (rows.length === 0) break
    collected.push(...rows)
    if (collected.length >= limit) break
    if (rows.length < 1000) break
    offset += rows.length
  }
  return collected.slice(0, limit)
}

/**
 * **有序窗口读**（唯一读点）：按 `idField` 升序、**严格大于 `after`** 取前 `limit` 行。
 * @param {object} db DB 句柄
 * @param {string} collection 集合名（`^xiai_`）
 * @param {object} options `{ match, idField, after, limit, idIn }`
 */
async function readOrderedWindow(db, collection, options) {
  /* **多键排序 ＋ `skip` ＋ 偏移窗口通道（本单 `listSealCards` 热度序）**：调用方给了 `sortKeys`
     ⇒ 走同节下面的 `readSortedOffsetWindow`（主路 `orderBy×N → skip → limit`，退路同一个比较器）。
     未给 `sortKeys` ⇒ 下面既有的「单字段升序 ＋ `after` 游标」路径**逐字不变**。 */
  if (options && Array.isArray(options.sortKeys) && options.sortKeys.length > 0) {
    return readSortedOffsetWindow(db, collection, options)
  }
  const match = options && options.match && typeof options.match === 'object' ? options.match : {}
  const idField = text(options && options.idField) || '_id'
  const after = text(options && options.after)
  const limit = Math.max(1, Math.floor(Number(options && options.limit) || 1))
  const idIn = Array.isArray(options && options.idIn) ? options.idIn.map((value) => text(value)).filter((value) => value !== '') : null
  const command = commandOf(db)
  if (command) {
    const where = Object.assign({}, match)
    let clientFiltered = false
    if (idIn && idIn.length > 0 && typeof command.in === 'function') {
      where[idField] = command.in(idIn)
      clientFiltered = after !== ''
    } else if (after !== '') {
      where[idField] = command.gt(after)
    } else if (idIn && idIn.length > 0) {
      /* 无 `in` 命令 ⇒ 走退路，条件由内存判。 */
      return readOrderedWindowFallback(db, collection, { match, idField, after, limit, idIn })
    }
    let chain = db.collection(collection).where(where)
    if (chain && typeof chain.orderBy === 'function') chain = chain.orderBy(idField, 'asc')
    if (chain && typeof chain.limit === 'function') chain = chain.limit(clientFiltered ? Math.max(limit, idIn.length) : limit)
    const rows = rowsOfReply(await chain.get())
    return sortedWindowOf(rows, idField, after, limit, idIn)
  }
  return readOrderedWindowFallback(db, collection, { match, idField, after, limit, idIn })
}

/** 退路：整桶（有上限）读回后按同尺收口。 */
async function readOrderedWindowFallback(db, collection, options) {
  const rows = await readAllBounded(db, collection, CARD_FALLBACK_SCAN_CAP)
  return sortedWindowOf(rows, options.idField, options.after, options.limit, options.idIn)
}

/** 内存收口（**与主路同尺**：等值条件 → `idIn` → 游标 → 升序 → 切片）。 */
function sortedWindowOf(rows, idField, after, limit, idIn) {
  const cursor = text(after)
  const allow = Array.isArray(idIn) && idIn.length > 0 ? new Set(idIn) : null
  const filtered = (Array.isArray(rows) ? rows : []).filter((row) => {
    const key = text(row && row[idField]) || text(row && row._id)
    if (key === '') return false
    if (allow && !allow.has(key)) return false
    if (cursor !== '' && !(key > cursor)) return false
    return true
  })
  filtered.sort((a, b) => {
    const left = text(a && a[idField]) || text(a && a._id)
    const right = text(b && b[idField]) || text(b && b._id)
    return left < right ? -1 : left > right ? 1 : 0
  })
  return filtered.slice(0, Math.max(1, Math.floor(Number(limit) || 1)))
}

/* --------------------------------------------------------------------------
 * **多键排序 ＋ `skip` ＋ 偏移窗口通道**（`listSealCards` 热度序专用）
 * --------------------------------------------------------------------------
 * 与上一节的「单字段升序 ＋ `after` 游标」通道**并置**：两节共用同一套 DB 适配约定
 * （主路交 DB 排序 / 分页；注入式假体走内存退路），但**排序语义必须一致** —— 否则离线
 * 自检会假绿 / 假红。故内存退路与本文件主路**共用同一个比较器**（`compareBySortKeysOf`），
 * 而不是在自检里另写一套。
 * ------------------------------------------------------------------------ */

/**
 * 排序键归一（`{field, direction, numeric}`）：`field` 空的项丢弃；`direction` 只认
 * `asc` / `desc`（其余一律按 `desc`）；`numeric === true` ⇒ 该键按数值比较（字符串数字
 * 也换算成数；非有限数 ⇒ 与缺失同档）。
 * @param {Array<object>|undefined} value 原始排序键数组
 * @returns {Array<{field:string, direction:string, numeric:boolean}>}
 */
function sortKeysOf(value) {
  if (!Array.isArray(value)) return []
  const keys = []
  for (const raw of value) {
    const field = text(raw && raw.field)
    if (field === '') continue
    keys.push({
      field,
      direction: text(raw && raw.direction).toLowerCase() === 'asc' ? 'asc' : 'desc',
      numeric: !!(raw && raw.numeric === true)
    })
  }
  return keys
}

/**
 * 单值 ⇒ 可比值（**刻意与 Mongo 的跨类型次序同向**：`null` / 缺失 < 数值 / 日期 < 字符串）：
 *  · 缺失 / `null` / 空串 / 非有限数 ⇒ `rank 0`（降序时排最后，与 DB 把缺失当 `null` 一致）；
 *  · 数值 / `Date` ⇒ `rank 1`；`Date` 取毫秒数（与 ISO 字符串同向，跨形态仍可比）；
 *  · 其余 ⇒ `rank 2`，按字符串比较。
 * `numeric === true` 的键（本单 `view_count`）对「字符串数字」也换算成数（DB 里该字段恒数值；
 * 退路不该因为一条脏字符串把整页顺序打乱）。
 */
function sortValueOf(value, numeric) {
  if (value === undefined || value === null) return { rank: 0, value: 0 }
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? { rank: 1, value: time } : { rank: 0, value: 0 }
  }
  if (typeof value === 'number') return Number.isFinite(value) ? { rank: 1, value } : { rank: 0, value: 0 }
  if (numeric) {
    const num = Number(value)
    return Number.isFinite(num) && text(value) !== '' ? { rank: 1, value: num } : { rank: 0, value: 0 }
  }
  const str = String(value)
  return str === '' ? { rank: 0, value: 0 } : { rank: 2, value: str }
}

/** 单键比较（升序语义；`desc` 由 `compareBySortKeysOf` 取反）。 */
function compareSortFieldOf(left, right, key) {
  const a = sortValueOf(left, key && key.numeric === true)
  const b = sortValueOf(right, key && key.numeric === true)
  if (a.rank !== b.rank) return a.rank - b.rank
  if (a.value === b.value) return 0
  return a.value < b.value ? -1 : 1
}

/** 多键比较（**唯一比较器**：主路交 DB，退路用它 ⇒ 两路同一排序语义）。 */
function compareBySortKeysOf(left, right, keys) {
  for (const key of keys) {
    const cmp = compareSortFieldOf(left && left[key.field], right && right[key.field], key)
    if (cmp !== 0) return key.direction === 'asc' ? cmp : -cmp
  }
  return 0
}

/**
 * **内存收口（与主路同尺）**：`match` 筛选（含 `$or` / `$gte` / `$regularExpression`，
 * 与 `matchRows` 同一张判定表）→ 多键排序 → `slice(skip, skip + limit)`。
 * @param {Array<object>} rows 候选行
 * @param {Array<{field:string, direction:string, numeric:boolean}>} keys 排序键
 * @param {number} skip 偏移量（非负整数）
 * @param {number} limit 窗口长度
 * @param {object} [match] 等值 / 子句条件
 * @returns {Array<object>}
 */
function sortedOffsetWindowOf(rows, keys, skip, limit, match) {
  const source = Array.isArray(rows) ? rows : []
  const matched = match && Object.keys(match).length > 0 ? matchRows(source, match) : source.slice()
  matched.sort((a, b) => compareBySortKeysOf(a, b, keys))
  const offset = Math.max(0, Math.floor(Number(skip) || 0))
  return matched.slice(offset, offset + Math.max(1, Math.floor(Number(limit) || 1)))
}

/**
 * **有序偏移窗口读**（唯一的新读点）：`where(match)` → `orderBy(key1) … orderBy(keyN)` →
 * `skip(offset)` → `limit(window)`；**零全表扫描**（分页一律交给 DB）。
 *
 * 退路（**只服务注入式假体**）：链上没有 `orderBy` / `skip`，或主路抛错 ⇒ 有界读回后按
 * `sortedOffsetWindowOf`（同一个比较器）在内存里排同一序、切同一窗。退路读失败仍上抛
 * （**不把真存储故障吞成空页**）。
 * @param {object} db DB 句柄
 * @param {string} collection 集合名（`^xiai_`）
 * @param {object} options `{ match, sortKeys, skip, limit }`
 * @returns {Promise<Array<object>>}
 */
async function readSortedOffsetWindow(db, collection, options) {
  const match = options && options.match && typeof options.match === 'object' ? options.match : {}
  const keys = sortKeysOf(options && options.sortKeys)
  const skip = Math.max(0, Math.floor(Number(options && options.skip) || 0))
  const limit = Math.max(1, Math.floor(Number(options && options.limit) || 1))
  if (keys.length === 0) {
    /* 无排序键（调用方漏给）⇒ 回既有单字段升序通道，语义不外扩。 */
    return readOrderedWindow(db, collection, { match, idField: '_id', after: '', limit })
  }
  try {
    let chain = db.collection(collection).where(match)
    const orderable = chain && typeof chain.orderBy === 'function'
    const skippable = skip === 0 || (chain && typeof chain.skip === 'function')
    if (orderable && skippable) {
      for (const key of keys) chain = chain.orderBy(key.field, key.direction)
      if (skip > 0) chain = chain.skip(skip)
      if (typeof chain.limit === 'function') chain = chain.limit(limit)
      return rowsOfReply(await chain.get())
    }
  } catch (error) {
    /* 主路不可用（假体 / SDK 不支持多字段 `orderBy` ＋ `skip`）⇒ 落内存退路。
       退路自身再失败会原样上抛 ⇒ `index.js` 转 `STORAGE_UNAVAILABLE`（不伪装空页）。 */
    log.warn('sealCards.orderedWindow.degraded', {
      message: '印章頁有序窗口主路不可用（改走內存退路）',
      errorMessage: text(error && error.message)
    })
  }
  const rows = await readAllBounded(db, collection, CARD_FALLBACK_SCAN_CAP)
  return sortedOffsetWindowOf(rows, keys, skip, limit, match)
}

/**
 * 等值筛选（**只用纯值条件**；主路交给 DB，退路在内存判 —— 两条路同一张匹配表）。
 * **本单 `q` 追加**：退路（`countRows` 的计数回落）与主路同尺 —— 也认 `$or` / `$and` / `$nor`
 * 组与 `$regularExpression` 子句（主路把它们原样下发给 DB；不认就会把带关键词的计数
 * **错算成 0**）。纯等值键的判定**一字未改**。
 * @param {Array<object>} rows 候选行
 * @param {object} match 等值条件（可含 `$or` / `$and` / `$nor`）
 */
function matchRows(rows, match) {
  const keys = Object.keys(match || {})
  if (keys.length === 0) return Array.isArray(rows) ? rows.slice() : []
  return (Array.isArray(rows) ? rows : []).filter((row) => rowMatchesQuery(row, match))
}

/** `$or` / `$and` / `$nor` 的子句集（非数组 ⇒ `[]`：`$or` 恒假、`$and` 恒真）。 */
function queryClausesOf(value) {
  return Array.isArray(value) ? value : []
}

/** 关键词正则的内存判（形态＝`{ pattern, options }`；构造失败 ⇒ **永不匹配**，不抛）。 */
function searchRegExpMatcherOf(spec) {
  const pattern = spec && spec.pattern !== undefined && spec.pattern !== null ? String(spec.pattern) : ''
  const options = spec && spec.options !== undefined && spec.options !== null ? String(spec.options) : ''
  try {
    return new RegExp(pattern, options)
  } catch (error) {
    return /\b\B/ /* 元字符未转义等畸形形态 ⇒ 不猜、不命中（主路同样会由 DB 报错）。 */
  }
}

/** 单行判定（`matchRows` 的唯一判定处；键集为空 ⇒ 恒真）。 */
function rowMatchesQuery(row, query) {
  return Object.keys(query || {}).every((key) => {
    const expected = query[key]
    if (key === '$or') return queryClausesOf(expected).some((clause) => rowMatchesQuery(row, clause))
    if (key === '$and') return queryClausesOf(expected).every((clause) => rowMatchesQuery(row, clause))
    if (key === '$nor') return queryClausesOf(expected).every((clause) => !rowMatchesQuery(row, clause))
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && expected.$regularExpression) {
      /* 关键词子句（`db.RegExp` 实例与 wire 字面值**两形态同判** —— 两者都有 `$regularExpression`）。
         **不 trim**：与服务端口径一致（DB 按存储原值做包含匹配；缺字段 ＝ 空串）。 */
      const raw = row && row[key]
      const haystack = raw === undefined || raw === null ? '' : String(raw)
      return searchRegExpMatcherOf(expected.$regularExpression).test(haystack)
    }
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && expected.$gte !== undefined) {
      /* 数值下界子句（**本单 `face_count >= 1`**；主路 `db.command.gte(1)`、退路 wire 字面值
         `{ $gte: 1 }` 两形态同判）。**缺字段 / 非数值 ⇒ 恒假**（`NaN` 不过门 ⇒ 零面章与未回填
         的历史章一律不计入 `total`，与 rows 侧 `faceCount < 1 ⇒ continue` 同尺）。 */
      const num = Number(row && row[key])
      return Number.isFinite(num) && num >= Number(expected.$gte)
    }
    return text(row && row[key]) === text(expected)
  })
}

/** 服务端计数（`total` 口径；**不传行**）。计数不可用时退路为按上限读回后计数。 */
async function countRows(db, collection, match) {
  const where = match && typeof match === 'object' ? match : {}
  try {
    const chain = db.collection(collection).where(where)
    if (chain && typeof chain.count === 'function') {
      const reply = await chain.count()
      const total = reply && (reply.total !== undefined ? reply.total : reply.data && reply.data.total)
      const num = Number(total)
      if (Number.isFinite(num) && num >= 0) return Math.floor(num)
    }
  } catch (error) {
    /* 计数面失败**不影响读页**：退路在下面按上限读回后计数（不把真故障伪装成 0）。 */
  }
  const rows = await readAllBounded(db, collection, CARD_FALLBACK_SCAN_CAP)
  return matchRows(rows, where).length
}

/* --------------------------------------------------------------------------
 * 服务端全库关键词检索（`listSealCards.q`）：转义 → 简繁双形态 → 12 字段包含匹配
 * --------------------------------------------------------------------------
 * **只在服务端做**：本节产出的是 `xiai_seals` 的 `where` 片段（`$or` 子句），
 * 与四维筛选同置一个对象 ⇒ DB 侧 AND 叠加；**绝不把全库拉回内存再过滤**。
 * 三步（逐条与冻结契约同尺）：
 *   ① 正则元字符**转义**（用户会输 `*` `.` `+` `(` `）` …；不转义 ⇒ 服务端
 *      `nothing to repeat` 直接报错，或把字面量当通配符误命中全库 —— 两种都判负）；
 *   ② 形态 ＝ `dedupe([q, s2t(q)])`，简→繁真源**只用 `lib/authorMatch.js` 已带的逐字表**
 *      （本文件**不建第二张表**）—— 既让简体输入命中 `seal_wen_chs`，也让繁体输入命中 `seal_wen`；
 *   ③ 每个形态 × 12 字段一条子句，**全部 OR**（任一形态、任一字段命中即命中）。
 */

/** 正则元字符转义（`* . + ? ^ $ | ( ) [ ] { }` 与反斜杠本身；其余字符原样）。 */
function escapeSearchPattern(value) {
  return text(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/* 简→繁逐字表（懒建；**真源 ＝ `lib/authorMatch.js` 导出的同一张逐字表**，不另造第二张）。 */
let SEARCH_S2T_MAP = null

function searchS2tMap() {
  if (SEARCH_S2T_MAP) return SEARCH_S2T_MAP
  const source = Array.from(authorMatch.S2T_GLYPH_SOURCE).filter((ch) => ch !== '\n' && ch !== ' ' && ch !== '\r')
  const target = Array.from(authorMatch.S2T_GLYPH_TARGET).filter((ch) => ch !== '\n' && ch !== ' ' && ch !== '\r')
  const size = Math.min(source.length, target.length)
  const map = new Map()
  for (let i = 0; i < size; i += 1) map.set(source[i], target[i])
  SEARCH_S2T_MAP = map
  return SEARCH_S2T_MAP
}

/** 简 → 繁（逐字；表未覆盖的字**原样保留、不猜**）。 */
function toTraditionalGlyphs(value) {
  const map = searchS2tMap()
  let out = ''
  for (const ch of text(value)) out += map.get(ch) || ch
  return out
}

/**
 * 查询词形态 ＝ **`dedupe([q, s2t(q)])`**（空串 ⇒ `[]` ＝ 不检索）。
 * 两形态不同才各留一条 ⇒ 去重天然成立（不另写比对）。
 * @param {string} query 已 trim 的关键词
 * @returns {Array<string>} 形态列表（0 或 1〜2 条）
 */
function searchVariantsOf(query) {
  const raw = text(query)
  if (raw === '') return []
  const variants = [raw]
  const traditional = toTraditionalGlyphs(raw)
  if (traditional !== raw) variants.push(traditional)
  return variants
}

/**
 * 单个正则条件的**服务端形态**：优先 `db.RegExp({regexp, options:'i'})`（SDK 公开面）；
 * DB 句柄没有 `RegExp`（注入式假体）⇒ 回落等价 wire 字面值
 * `{ $regularExpression: { pattern, options } }` —— **两者序列化后逐字相同**
 * （真库实测：同词同命中数）。
 */
function searchRegExpOf(db, pattern) {
  if (db && typeof db.RegExp === 'function') return db.RegExp({ regexp: pattern, options: 'i' })
  return { $regularExpression: { pattern, options: 'i' } }
}

/**
 * 关键词 ⇒ 印章侧 `where` 片段（空串 ⇒ `{}`，与加 `q` 前**逐字一致**）。
 * 非空 ⇒ 恰一个 `$or`：`variants.length × 12` 条子句（形态 × 字段，任一命中即命中）；
 * 与 `dynasty` / `category` 同置一对象 ⇒ **服务端 AND 叠加**。
 * @param {object} db DB 句柄（只为取 `db.RegExp`；不读不写）
 * @param {string} query 关键词（已 trim、已过 40 字门）
 * @returns {object} `{}` 或 `{ $or: [...] }`
 */
function keywordMatchOf(db, query) {
  const variants = searchVariantsOf(query)
  if (variants.length === 0) return {}
  const clauses = []
  for (const variant of variants) {
    const pattern = escapeSearchPattern(variant)
    for (const field of LIST_SEAL_CARDS_SEARCH_FIELDS) {
      clauses.push({ [field]: searchRegExpOf(db, pattern) })
    }
  }
  return { $or: clauses }
}

/**
 * **印章侧零面条件（唯一一处）**：`face_count >= 1`。
 *   · 主路：`db.command.gte(1)`（`@cloudbase` / `wx-server-sdk` 公开算子，与既有
 *     `command.gt` / `command.in` 同一张算子表）；
 *   · DB 句柄没有 `gte`（注入式假体）⇒ 回落 wire 字面值 `{ $gte: 1 }` —— 与
 *     `searchRegExpOf` 的回落法逐字同构；退路计数（`matchRows`）已认这一形态。
 * 与四维筛选、关键词 `q` 同置一个 `sealMatch` 对象 ⇒ 窗口读与 `count()` **同一命中集**。
 * @param {object} db DB 句柄（只取 `db.command`；不读不写）
 * @returns {{face_count:object}}
 */
function faceCountMatchOf(db) {
  const command = db && db.command
  if (command && typeof command.gte === 'function') {
    return { face_count: command.gte(LIST_SEAL_CARDS_MIN_FACE_COUNT) }
  }
  return { face_count: { $gte: LIST_SEAL_CARDS_MIN_FACE_COUNT } }
}

/* --------------------------------------------------------------------------
 * 载荷门（**全部判定早于任何读**）
 * -------------------------------------------------------------------------- */

function payloadShapeDenial(payload, allowedKeys) {
  if (payload === undefined || payload === null) return null
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return deny(REASONS.INVALID_FIELD, '載荷形態不合法（應為物件）；本次零讀取。')
  }
  const unknown = Object.keys(payload).filter((key) => allowedKeys.indexOf(key) === -1)
  if (unknown.length > 0) {
    return deny(REASONS.INVALID_FIELD, `載荷含未知欄位：${unknown.join('、')}（如實報回，不靜默丟鍵）；本次零讀取。`)
  }
  return null
}

/**
 * `limit` 字段门（**两个公开读 op 共用**：`listSealCards` ＋ 本单 `listSealImages`）。
 * 判定、`reason` 与文案模板**只此一处** ⇒ 不为新 op 另写一套拒绝语义；缺省值与上界由
 * 调用方给（两 op 只差这两个数：卡片 48 / 60、影像 60 / 96）。
 * @param {object} input 已过键面门的载荷
 * @param {number} defaultLimit 缺省页宽
 * @param {number} maxLimit 页宽上界（越界 / 非整数 ⇒ `INVALID_VALUE`，零读）
 * @returns {{denial:object|null, value:number}}
 */
function limitFieldOf(input, defaultLimit, maxLimit) {
  if (!Object.prototype.hasOwnProperty.call(input, 'limit')) return { denial: null, value: defaultLimit }
  const raw = input.limit
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > maxLimit) {
    return {
      denial: deny(REASONS.INVALID_VALUE, `\`limit\` 必須是 1〜${maxLimit} 的整數；本次零讀取。`),
      value: defaultLimit
    }
  }
  return { denial: null, value: raw }
}

/**
 * 四维筛选字段门（**两个公开读 op 共用**）：空串＝不限；非字符串 ⇒ `INVALID_VALUE`（零读）。
 * @returns {{denial:object|null, filters:{dynasty:string, seal_type:string, face_style:string, category:string}}}
 */
function filterFieldsOf(input) {
  const filters = { dynasty: '', seal_type: '', face_style: '', category: '' }
  for (const key of Object.keys(filters)) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue
    if (typeof input[key] !== 'string') {
      return { denial: deny(REASONS.INVALID_VALUE, `\`${key}\` 必須是字符串（空串＝不限）；本次零讀取。`), filters }
    }
    filters[key] = input[key].trim()
  }
  return { denial: null, filters }
}

/**
 * 关键词 `q` 字段门（**两个公开读 op 共用**）：缺省 ＝ 空串 ＝ 不检索；非字符串 ⇒
 * `INVALID_VALUE`；trim 后长度 > `LIST_SEAL_CARDS_MAX_QUERY_LENGTH` ⇒ `INVALID_VALUE`
 * （**不静默截断、不静默夹取**）；全部判定仍早于任何读。
 * @returns {{denial:object|null, q:string}}
 */
function queryFieldOf(input) {
  if (!Object.prototype.hasOwnProperty.call(input, 'q')) return { denial: null, q: '' }
  if (typeof input.q !== 'string') {
    return { denial: deny(REASONS.INVALID_VALUE, '`q` 必須是關鍵詞字符串（空串＝不檢索）；本次零讀取。'), q: '' }
  }
  const q = input.q.trim()
  if (q.length > LIST_SEAL_CARDS_MAX_QUERY_LENGTH) {
    return {
      denial: deny(
        REASONS.INVALID_VALUE,
        `\`q\` trim 後長度不得超過 ${LIST_SEAL_CARDS_MAX_QUERY_LENGTH} 字（當前 ${q.length} 字）；本次零讀取。`
      ),
      q: ''
    }
  }
  return { denial: null, q }
}

/**
 * `listSealCards` 载荷解析（缺省值见契约；**任一不合 ⇒ 结构化拒绝 ＋ 零读**）。
 * 判定序：键面（未知 / 身份类 ⇒ `INVALID_FIELD`）→ `limit` → `cursor` → 四筛选键 → `q`
 * （`limit` / 四筛选键 / `q` 三段判定**与 `listSealImages` 共用同一组单点函数**）。
 * @param {object} [payload] 载荷
 * @returns {{ok:true, value:{limit:number, cursor:string, offset:number, dynasty:string, seal_type:string, face_style:string, category:string, q:string}}|{ok:false, reason:string, message:string}}
 */
function parseListSealCardsPayload(payload) {
  const shapeDenial = payloadShapeDenial(payload, LIST_SEAL_CARDS_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  const limitField = limitFieldOf(input, LIST_SEAL_CARDS_DEFAULT_LIMIT, LIST_SEAL_CARDS_MAX_LIMIT)
  if (limitField.denial) return limitField.denial
  let cursor = ''
  let offset = 0
  if (Object.prototype.hasOwnProperty.call(input, 'cursor')) {
    if (typeof input.cursor !== 'string') {
      return deny(
        REASONS.INVALID_VALUE,
        '`cursor` 必須是字符串（偏移游標 `off:<非負整數>`；空串＝首頁）；本次零讀取。'
      )
    }
    cursor = input.cursor.trim()
    if (cursor !== '') {
      /* **形态门（零读取）**：只认 `off:<十进制非负整数 0〜7 位>`。旧 `stamp_id` 形态、
         负数、超长、空数字、多余字符一律 `INVALID_VALUE` ＋ **零读**（解析早于任何读）。 */
      if (!LIST_SEAL_CARDS_CURSOR_PATTERN.test(cursor)) {
        return deny(
          REASONS.INVALID_VALUE,
          '`cursor` 形態已變更（須為 `off:<非負整數>`，0〜7 位）；請刷新頁面後重試；本次零讀取。'
        )
      }
      offset = Number(cursor.slice(LIST_SEAL_CARDS_CURSOR_PREFIX.length))
    }
  }
  const filterField = filterFieldsOf(input)
  if (filterField.denial) return filterField.denial
  const queryField = queryFieldOf(input)
  if (queryField.denial) return queryField.denial
  return {
    ok: true,
    value: {
      limit: limitField.value,
      cursor,
      /* **偏移窗口起点**（`cursor` 的数值形态）：`listSealCards` 只用它做 `skip`，
         与 `cursor` 同源（形态已过 `off:<n>` 门）⇒ 单点解析、零二次换算。 */
      offset,
      dynasty: filterField.filters.dynasty,
      seal_type: filterField.filters.seal_type,
      face_style: filterField.filters.face_style,
      category: filterField.filters.category,
      q: queryField.q
    }
  }
}

/* --------------------------------------------------------------------------
 * 卡片组装（**唯一一处**：字段面 / 主印面 / 对象键）
 * -------------------------------------------------------------------------- */

/**
 * 一页印章 ⇒ 卡片 DTO 列表（**0 面印章一律不出**）。
 * @param {object} db DB 句柄
 * @param {Array<object>} sealRows 本页印章行（已按 `stamp_id` 升序）
 * @returns {Promise<Array<object>>} 卡片（每枚恰 16 键）
 */
async function cardsOfSealRows(db, sealRows) {
  const detailed = await cardDetailsOfSealRows(db, sealRows)
  return detailed.map((entry) => entry.card)
}

/**
 * 同尺但**带上该章的面行**（面筛选校验用 —— 避免为每枚卡片再打一次面读）。
 * @returns {Promise<Array<{card:object, faces:Array<object>}>>}
 */
async function cardDetailsOfSealRows(db, sealRows) {
  const ops = opsOf()
  const rows = Array.isArray(sealRows) ? sealRows.filter((row) => row && typeof row === 'object') : []
  if (rows.length === 0) return []
  const ids = rows.map(sealKeyOf).filter((id) => id !== '')
  if (ids.length === 0) return []
  /* ① 该页全部印面（**唯一一次面读**；主印面 ＋ 计数同源 ⇒ 不会自相矛盾）。 */
  const faceRows = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
    match: {},
    idField: 'sealId',
    idIn: ids,
    limit: Math.max(ids.length * 6, 60)
  })
  const facesBySeal = new Map()
  for (const doc of faceRows) {
    const sealId = faceSealKeyOf(doc)
    if (sealId === '') continue
    if (!facesBySeal.has(sealId)) facesBySeal.set(sealId, [])
    facesBySeal.get(sealId).push(doc)
  }
  /* ② 主印面影像行（**只按 `image_id` 小批量读；不读字节**）。
     **无条件读（读面闸门，2026-11-17）**：`visibility` 只活在影像行上，面行没有这个键 ⇒
     任何「面行已自带 `image_sha256` ＋ `image_storage_key` ⇒ 不读影像行」的短路都会把
     `hidden` 判成一个**看不见的空洞**（AI 候選图本不该对普通用户露出）。故本读恒发，
     仍是**同批 `in` 查询**（`idIn` 一次、`limit` ＝ 批内条数）⇒ 逐卡 N+1 依然零。 */
  const pending = []
  for (const sealRow of rows) {
    const faces = facesBySeal.get(sealKeyOf(sealRow)) || []
    const primary = primaryFaceOf(faces)
    const imageId = text(primary && primary.face_image_id)
    if (imageId === '') continue
    pending.push(imageId)
  }
  const imageById = new Map()
  if (pending.length > 0) {
    const unique = [...new Set(pending)].slice(0, CARD_IMAGE_BATCH_MAX)
    /* **影像行当场收窄**（P2-9）：只留 `CARD_IMAGE_PROJECTION_KEYS`，整行（`bytes` /
       容器事实字段等展示无关键）既不进 `imageById`、也不在内存里多留一份。 */
    const imageRows = projectRowsOf(
      await readOrderedWindow(db, ops.COLLECTIONS.images, {
        match: {},
        idField: 'id',
        idIn: unique,
        limit: unique.length
      }),
      CARD_IMAGE_PROJECTION_KEYS
    )
    for (const doc of imageRows) {
      const key = text(doc && doc.id) || text(doc && doc._id)
      if (key !== '') imageById.set(key, doc)
    }
  }
  const detailed = []
  /* ③ **作者指针翻译（本单｜只读、零写）**：本页 ≤60 枚一次性翻完（两次批量 `in`，
     逐卡 N+1 依然零）。解析不出的印章 ⇒ 两键皆空串（见 `authorPointersOf`）。 */
  const authorBySeal = await authorPointersOf(db, rows, facesBySeal)
  for (const sealRow of rows) {
    const stampId = sealKeyOf(sealRow)
    const faces = facesBySeal.get(stampId) || []
    const faceCount = faces.filter((doc) => !isEdgeFace(doc)).length
    if (faceCount < 1) continue // 0 面印章：展示层不列（数据层允许）
    const primary = primaryFaceOf(faces)
    const imageId = text(primary && primary.face_image_id)
    const image = imageId !== '' ? imageById.get(imageId) || null : null
    /* **读面闸门（2026-11-17｜`hidden` 影像一律不外泄）**：主印面影像行逐字 `hidden` ⇒
       卡片的五个影像键（`image_id` / `image_sha256` / `image_mime` / `thumb_key` /
       `display_key`）**全给空串**（**键面仍恰 16 键** —— 不删键、不落 `null`）。
       判据单点 ＝ `lib/ops.js::imageRowVisibilityOf`（缺键 / 表外值一律当 `visible`）。
       `width` / `height` 不在冻结的置空清单内 ⇒ 维持原样（不擅自扩面）。 */
    const imageHidden =
      image !== null && ops.imageRowVisibilityOf(image) === ops.IMAGE_VISIBILITY_HIDDEN
    const sha256 = imageHidden
      ? ''
      : text(image && image.sha256) || text(primary && primary.image_sha256)
    /* 封面两键：**按影像行真实 `storage_key` 派生**（唯一派生处 `coverKeysOf`）；
       `hidden` ⇒ 两键皆空（与上面五个置空键同批，不派生任何对象键）。 */
    const cover = imageHidden ? { displayKey: '', thumbKey: '' } : coverKeysOf(image, primary, sha256)
    /* **作者两键（本单）**：`{personId, cardId}` 同生同灭 —— 拿不到 CARD 九位号 ⇒ 两键皆空串
       （不落 `null`、不删键）。**服务端不取名**（显示名由前端按人物索引解析）。 */
    const author = authorBySeal.get(stampId) || { personId: '', cardId: '' }
    detailed.push({
      faces,
      card: {
        stamp_id: stampId,
        seal_name: text(sealRow.seal_name) || text(sealRow.name),
        dynasty: text(sealRow.dynasty),
        category: text(sealRow.category),
        primary_face_id: text(primary && (primary.id || primary._id)),
        face_count: faceCount,
        edge_count: faces.filter((doc) => isEdgeFace(doc)).length,
        image_id: imageHidden ? '' : imageId,
        image_sha256: sha256,
        image_mime: imageHidden ? '' : text(image && image.mime) || text(primary && primary.image_mime),
        width: dimensionOf(image && image.width),
        height: dimensionOf(image && image.height),
        thumb_key: cover.thumbKey,
        display_key: cover.displayKey,
        author_person_id: author.personId,
        author_card_id: author.cardId
      }
    })
  }
  return detailed
}

/**
 * **作者指针翻译（本单｜只读、零写；唯一实现点）**：把一页印章主印面的人号翻成
 * `{personId, cardId}` 两键。**两次批量 `in` 查询**（本页 ≤60 枚；逐卡 N+1 依然零）：
 *
 *   ① **已采纳作者勘误覆盖**：`xiai_corrections_public` 里 `faceId ∈ 本页主印面` ∧
 *      `field:'author'` ∧ `status:'ACCEPTED'` 的行 —— `value` 字段就是印人号（一面对一值 ⇒
 *      **命中即覆盖**面行原 `author_person_id`）；
 *   ② **人号 → CARD 九位号**：`xiai_persons` 按 `_id ∈ 本页人号` 取 `card_id`；`_id` 未命中的
 *      余量再按业务键 `id` / `code` 各补一批（仍各是**一次** `in`；只补漏、不重复读）。
 *
 * 口径四条：① **值域门**（`AUTHOR_PERSON_REF_PATTERN`）—— 勘误值与面行原值**只认 `PR` ＋ 9 位 /
 * 9 位纯数字**，人名等旧自由文本遗留值**当作没有勘误**（退回面行原值、不报错、不进指针两键）；
 * ② **解析不出 ⇒ 两键皆空串**（键面恒 16，不落 `null`、不删键）；③ 行上字段在**本函数内再判一次**
 * （退路读不判 `match`，不能只信 DB 侧条件）；④ **读失败按空集继续**并 `log.warn` 如实记
 * （不把失败伪装成「有勘误」，也不因一条读失败把整页打成 STORAGE_UNAVAILABLE）。
 * **零写入、零取名、`reason` / 集合零新增。**
 *
 * @param {object} db DB 句柄
 * @param {Array<object>} rows 本页印章行
 * @param {Map<string, Array<object>>} facesBySeal 印章键 ⇒ 该章面行
 * @returns {Promise<Map<string,{personId:string, cardId:string}>>} 键 ＝ 印章键（`stamp_id`）
 */
async function authorPointersOf(db, rows, facesBySeal) {
  const ops = opsOf()
  const out = new Map()
  /* 本页主印面：`faceId`（勘误按面）与原 `author_person_id`（人号）一并先收齐。 */
  const plan = []
  const faceIds = []
  for (const sealRow of rows) {
    const sealKey = sealKeyOf(sealRow)
    if (sealKey === '') continue
    const faces = facesBySeal.get(sealKey) || []
    const primary = primaryFaceOf(faces)
    const faceId = text(primary && (primary.id || primary._id))
    const personId = text(primary && primary.author_person_id)
    if (faceId === '' && personId === '') continue
    plan.push({ sealKey, faceId, personId })
    if (faceId !== '') faceIds.push(faceId)
  }
  if (plan.length === 0) return out
  /* ① 已采纳作者勘误（本页一次 `in`；命中即覆盖）。 */
  const overrideByFace = new Map()
  const uniqueFaceIds = [...new Set(faceIds)]
  if (uniqueFaceIds.length > 0) {
    try {
      const correctionRows = await readOrderedWindow(db, ops.COLLECTIONS.correctionsPublic, {
        match: { field: 'author', status: 'ACCEPTED' },
        idField: 'faceId',
        idIn: uniqueFaceIds,
        limit: Math.max(uniqueFaceIds.length * 4, 60)
      })
      for (const doc of correctionRows) {
        /* 逐行复判（退路读不判 `match`）；一面对一值 ⇒ 先到先得、后到不覆盖。 */
        if (text(doc && doc.field) !== 'author') continue
        if (text(doc && doc.status) !== 'ACCEPTED') continue
        const faceId = text(doc.faceId)
        const value = text(doc.value)
        if (faceId === '' || value === '' || overrideByFace.has(faceId)) continue
        /* **值域门**：形态不成立（人名等旧自由文本遗留值）⇒ **当作没有勘误**：不覆盖、不报错。 */
        if (!AUTHOR_PERSON_REF_PATTERN.test(value)) continue
        overrideByFace.set(faceId, value)
      }
    } catch (error) {
      log.warn('sealCards.authorCorrections.read.failed', {
        message: '讀已採納作者勘誤失敗 ⇒ 本頁按面行原值繼續（不覆蓋、不寫入）',
        errorMessage: text(error && error.message)
      })
    }
  }
  /* ② 人号集合（覆盖值优先）⇒ `xiai_persons.card_id`。 */
  const wanted = new Set()
  const refOf = (item) => {
    const personId = (item.faceId !== '' && overrideByFace.get(item.faceId)) || item.personId
    /* **值域门（面行原值同门）**：形态不成立 ⇒ 视作解析不出（不拿人名 / 垃圾值去查号）。 */
    return AUTHOR_PERSON_REF_PATTERN.test(personId) ? personId : ''
  }
  for (const item of plan) {
    const personId = refOf(item)
    if (personId !== '') wanted.add(personId)
  }
  const cardIdByPerson = new Map()
  if (wanted.size > 0) {
    let missing = [...wanted]
    for (const idField of ['_id', 'id', 'code']) {
      if (missing.length === 0) break
      try {
        const personRows = await readOrderedWindow(db, ops.COLLECTIONS.persons, {
          match: {},
          idField,
          idIn: missing,
          limit: missing.length
        })
        for (const doc of personRows) {
          const key = text(doc && doc[idField]) || text(doc && doc._id)
          const cardId = text(doc && doc.card_id)
          if (key === '' || cardId === '' || !wanted.has(key) || cardIdByPerson.has(key)) continue
          cardIdByPerson.set(key, cardId)
        }
      } catch (error) {
        log.warn('sealCards.personCardId.read.failed', {
          message: `按 \`${idField}\` 批量讀印人 \`card_id\` 失敗 ⇒ 本批按未解析繼續（兩鍵空串）`,
          errorMessage: text(error && error.message)
        })
      }
      missing = missing.filter((personId) => !cardIdByPerson.has(personId))
    }
  }
  /* ③ 落表：**两键同生同灭** —— 拿不到 `card_id` ⇒ 人号一并置空（不落 null、不删键）。 */
  for (const item of plan) {
    const personId = refOf(item)
    const cardId = personId !== '' ? cardIdByPerson.get(personId) || '' : ''
    out.set(item.sealKey, cardId === '' ? { personId: '', cardId: '' } : { personId, cardId })
  }
  return out
}

/** 主印面筛选命中（空筛选 ⇒ 恒真；`EDGE` 从不参与）。 */
function primaryMatches(faces, faceMatch) {
  const keys = Object.keys(faceMatch || {})
  if (keys.length === 0) return true
  const primary = primaryFaceOf(faces)
  if (!primary) return false
  return keys.every((key) => text(primary[key]) === text(faceMatch[key]))
}

/**
 * **面维度筛选的候选印章键**（按 `sealId` 升序、严格大于 `cursor` 取一段）。
 * 只取「`kind=FACE` 且命中面筛选」的面行所属印章 —— **不读影像、不读全表**。
 * @returns {Promise<string[]>} 升序去重的印章键（≤ `CARD_FACE_CANDIDATE_CHUNK`）
 */
async function candidateSealKeysOf(db, faceMatch, cursor) {
  const ops = opsOf()
  const match = Object.assign({ kind: 'FACE' }, faceMatch)
  const rows = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
    match,
    idField: 'sealId',
    after: cursor,
    limit: CARD_FACE_CANDIDATE_CHUNK
  })
  const seen = new Set()
  const keys = []
  for (const doc of rows) {
    const key = faceSealKeyOf(doc)
    if (key === '' || seen.has(key)) continue
    if (cursor !== '' && !(key > cursor)) continue
    seen.add(key)
    keys.push(key)
  }
  keys.sort()
  return keys
}

/* --------------------------------------------------------------------------
 * 公开读 op：`listSealCards`
 * -------------------------------------------------------------------------- */

/**
 * **首页印章卡片分页读（匿名可调｜只读｜零写入）**。
 * @param {object} [payload] 封闭 7 键（缺省值见契约）
 * @returns {Promise<{ok:true, rows:Array<object>, next_cursor:string, has_more:boolean, total:number}|
 *                   {ok:false, reason:string, message:string}>}
 */
async function listSealCards(payload) {
  const parsed = parseListSealCardsPayload(payload)
  if (!parsed.ok) return parsed
  const input = parsed.value
  const ops = opsOf()
  const db = dbOf()
  const sealMatch = {}
  if (input.dynasty !== '') sealMatch.dynasty = input.dynasty
  if (input.category !== '') sealMatch.category = input.category
  /* **服务端全库关键词检索（本单 `q`）**：`q` 非空 ⇒ 追加一个 `$or`（`variants × 12` 字段、
     大小写不敏感、元字符已转义）到**同一个** `sealMatch` 对象 ⇒ 与四维筛选在 DB 侧 **AND** 叠加。
     `q` 空 ⇒ `keywordMatchOf` 回 `{}` ⇒ `sealMatch` 与加 `q` 前**逐字一致**（零回归）。
     本对象同时喂窗口读与 `count()` ⇒ `total` ＝ **命中总数**、`rows` ／ `has_more` ／ `next_cursor`
     按同一命中集分页（三者同尺，不会自相矛盾）。 */
  Object.assign(sealMatch, keywordMatchOf(db, input.q))
  /* **零面章过滤（本单）**：印章侧 `where` 恒追加 `face_count >= 1`（**唯一一处**，与四维 /
     关键词同置一个对象 ⇒ 窗口读与 `count()` 同尺）。零面章与未回填的历史章一律不进
     `total` / `has_more` / `next_cursor` / `rows` —— 「共 N 枚」与实际可加载数**同一命中集**；
     rows 侧既有的 `faceCount < 1 ⇒ continue` 保留为**双保险**（按面行实况判，不读字段）。 */
  Object.assign(sealMatch, faceCountMatchOf(db))
  const faceMatch = {}
  if (input.seal_type !== '') faceMatch.seal_type = input.seal_type
  if (input.face_style !== '') faceMatch.face_style = input.face_style
  const hasFaceFilter = Object.keys(faceMatch).length > 0
  const wanted = input.limit + 1 // 多取 1 枚 ⇒ `has_more` 有判据，不靠客户端推算
  const windowSize = Math.min(CARD_SEAL_WINDOW_MAX, wanted * CARD_SEAL_WINDOW_FACTOR)
  /* 本页起点（偏移窗口）：`cursor` 为 `off:<n>` 时由解析单点给出；空串 ⇒ 0。 */
  const offset = Number.isFinite(Number(input.offset)) && Number(input.offset) > 0 ? Math.floor(Number(input.offset)) : 0
  const cards = []
  /* 卡片 ↔ 其在**整条热度序**上的印章位次（＝ 本页起始 `offset` ＋ 已扫行数）：`next_cursor`
     只由位次推进（`off:<末张卡片位次 + 1>`）。**全命中的常态下**位次 ＋ 1 恒等于
     `offset + rows.length`（一枚印章一张卡片）；面筛选 / 零面双保险**跳过的章**不会把位次
     推多、也不会让下一页重出已发卡片（既有「三页 stamp_id 无重无漏」判据的正因）。 */
  const positions = []
  let scanOffset = offset
  let exhausted = false
  /* **P1-4 热路径并行化（2 路）**：`total` 的 `count()` 只依赖上面已定型的印章侧
     `sealMatch`，与本轮「印章窗口读 → 该页面行 → 主印面影像行」这条**有因果链**
     （面行按印章键取、影像行按主印面 `face_image_id` 取）**没有任何依赖** ⇒ 在页面起点
     先发出去，与整条链并行跑完。改前是「窗口 → 面 → 影像 → 计数」四段串行；改后计数与
     前三段重叠 ⇒ 每页少一个往返。`countRows` 自带「计数面不可用 ⇒ 有界读回计数」的退路，
     两态都在这里落袋（`then` 双分支）⇒ 窗口读先抛时本 promise 也**不会**变成
     unhandled rejection；错误留到最后 `await` 处原样抛出（与改前「先读页、后计数」同语义）。 */
  const totalPending = countRows(db, ops.COLLECTIONS.seals, sealMatch).then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error })
  )
  /* **全态同一热度序**（`CARD_SEAL_SORT_KEYS`：`view_count desc → created_at desc → stamp_id desc`）
     ＋ 印章侧偏移窗口（`skip(offset) → limit(windowSize)`）。面筛选（`seal_type` / `face_style`）
     不再「先读面候选」，而是按裁定 §3 **反转为「先按热度读印章页 → 批量读该页 FACE 行 →
     按主印面命中过滤」**（热度序必须由印章侧决定）。窗口因子 / 上限 / 轮数沿用现值；
     候选未尽而轮数用尽 ⇒ `has_more` 如实为真，**绝不谎报「已到底」**。 */
  for (let round = 0; round < CARD_SEAL_WINDOW_ROUNDS && cards.length < wanted; round += 1) {
    /* 印章窗口行**当场收窄**（P2-9）：只留 `CARD_SEAL_PROJECTION_KEYS`（本窗最多 180 行，
       印文 / 转录 / 印主等大字段不再跟着窗口在内存里流转）。 */
    const sealRows = projectRowsOf(
      await readSortedOffsetWindow(db, ops.COLLECTIONS.seals, {
        match: sealMatch,
        sortKeys: CARD_SEAL_SORT_KEYS,
        skip: scanOffset,
        limit: windowSize
      }),
      CARD_SEAL_PROJECTION_KEYS
    )
    if (sealRows.length === 0) {
      exhausted = true
      break
    }
    /* 印章侧到底（本窗口不满）⇒ 本页凑完即止，**不再多读一轮空窗**。 */
    if (sealRows.length < windowSize) exhausted = true
    /* 该页印面 ＋ 卡片（**唯一一处组装**；主印面校验只用这批已读回的面行，不为每枚卡片补读）。 */
    const details = await cardDetailsOfSealRows(db, sealRows)
    for (let i = 0; i < details.length; i += 1) {
      if (hasFaceFilter && !primaryMatches(details[i].faces, faceMatch)) continue
      if (cards.length >= wanted) break
      cards.push(details[i].card)
      positions.push(scanOffset + i)
    }
    scanOffset += sealRows.length
    if (exhausted) break
  }

  /* `has_more`：多取到第 `limit+1` 枚 ⇒ `true`；未取到但**窗口轮数用尽而印章侧未尽** ⇒ 也按 `true`
     如实上报（下一轮以 `next_cursor` 续取，最多出现一个空页，绝不谎报「已到底」）。 */
  const hasMore = cards.length > input.limit || (!exhausted && cards.length >= input.limit)
  const pageRows = cards.slice(0, input.limit)
  /* `has_more` 为真 ⇒ `off:<末张已发卡片的位次 + 1>`；否则空串（首页）。 */
  const nextCursor = hasMore && pageRows.length > 0 ? `${LIST_SEAL_CARDS_CURSOR_PREFIX}${positions[pageRows.length - 1] + 1}` : ''
  /* `total`：命中**印章侧**筛选（四维 ＋ 关键词 `q` ＋ **`face_count >= 1`**）的印章数
     （服务端计数、不传行）。**零面章与未回填的历史章不计入**（本单修「共 1251 枚、只能加载
     1042 枚」的真因：`total` 曾把不可展示的零面章也算进去）。面维度筛选（`seal_type` /
     `face_style`）只决定 `rows` 与 `has_more`，仍不参与 `total`。 */
  const totalReply = await totalPending
  if (!totalReply.ok) throw totalReply.error
  const total = totalReply.value
  return {
    ok: true,
    rows: pageRows,
    next_cursor: nextCursor,
    has_more: hasMore,
    total
  }
}

/* --------------------------------------------------------------------------
 * 公开写 op：`bumpSealView`（印章浏览量 +1；**匿名可调**）
 * --------------------------------------------------------------------------
 * 裁定 §6：计数 A 轻 —— 匿名也计；同一浏览器 24h 内只计一次的去重职责在**客户端**
 * （`localStorage` 单键 `xiai.sealview.v1`）⇒ 本 op **无幂等**：每次调用都 +1。
 * 写面**只**对命中行做 `command.inc(1)`（原子），不写流水、不计费、不产 `plan`。
 * ------------------------------------------------------------------------ */

/** `bumpSealView` 载荷封闭键面（**恰 1 键**：`stamp_id`）。 */
const BUMP_SEAL_VIEW_ALLOWED_KEYS = Object.freeze(['stamp_id'])
/** `stamp_id` trim 后长度上界（越界 ⇒ `INVALID_VALUE`、零读零写）。 */
const BUMP_SEAL_VIEW_MAX_STAMP_ID_LENGTH = 64

/** 写调用回包的 `updated` 数（认 `{updated}` / `{data:{updated}}`；认不出 ⇒ `null`，不猜）。 */
function updatedCountOf(reply) {
  if (!reply || typeof reply !== 'object') return null
  const raw = reply.updated !== undefined ? reply.updated : reply.data && reply.data.updated
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

/**
 * **印章浏览量 +1（公开写 op｜匿名可调）**。
 *
 * 载荷封闭**恰 1 键** `stamp_id`（非字符串 / trim 空 / 长度 > 64 ⇒ `INVALID_VALUE` ＋
 * **零读**）；印章行不存在 ⇒ `INVALID_VALUE` ＋ 文案「該印章不存在」（**不用 `NOT_FOUND`** ——
 * user-token 侧 `REASONS` 无该值）；写面 = 对命中行 `command.inc(1)`（**原子**，不写流水、
 * 不计费、不产 `plan`）；成功回包**恰 1 键** `{ok:true}`、失败**恰 3 键**
 * `{ok:false, reason, message}`；**无幂等**（每次调用都 +1，去重在客户端）；
 * 存储故障 ⇒ **结构化失败**（不抛 5xx，前端 fail-open）。
 * @param {object} [payload] `{stamp_id:string}`
 * @returns {Promise<{ok:true}|{ok:false, reason:string, message:string}>}
 */
async function bumpSealView(payload) {
  /* ① 载荷门（**全部判定早于任何读**）。 */
  const shapeDenial = payloadShapeDenial(payload, BUMP_SEAL_VIEW_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  if (typeof input.stamp_id !== 'string') {
    return deny(REASONS.INVALID_VALUE, '`stamp_id` 必須是字符串；本次零讀取。')
  }
  const stampId = input.stamp_id.trim()
  if (stampId === '') {
    return deny(REASONS.INVALID_VALUE, '`stamp_id` 不得為空（trim 後）；本次零讀取。')
  }
  if (stampId.length > BUMP_SEAL_VIEW_MAX_STAMP_ID_LENGTH) {
    return deny(
      REASONS.INVALID_VALUE,
      `\`stamp_id\` trim 後長度不得超過 ${BUMP_SEAL_VIEW_MAX_STAMP_ID_LENGTH} 字（當前 ${stampId.length} 字）；本次零讀取。`
    )
  }
  try {
    const ops = opsOf()
    /* ② 读该印章行（`stamp_id` 等值；零全表扫描）。 */
    const rows = await ops.readRows(ops.COLLECTIONS.seals, { stamp_id: stampId }, { limit: 1 })
    const row = (Array.isArray(rows) ? rows : []).find((item) => item && sealKeyOf(item) === stampId) || null
    if (!row) return deny(REASONS.INVALID_VALUE, '該印章不存在；本次零寫入。')
    const rowKey = text(row._id)
    const db = dbOf()
    const command = db && db.command
    const current = Number(row.view_count)
    /* ③ **原子自增**：`db.command.inc(1)`（与 `lib/ops.js::issueCodeNumber` 同一算子表）。
       句柄没有 `inc`（只可能是注入式假体）⇒ 按读到的值 +1 落「算好的新值」，语义同形。 */
    const increment = command && typeof command.inc === 'function'
      ? command.inc(1)
      : (Number.isFinite(current) ? current : 0) + 1
    const reply = await db
      .collection(ops.COLLECTIONS.seals)
      .where(rowKey !== '' ? { _id: rowKey } : { stamp_id: stampId })
      .update({ view_count: increment })
    /* 命中 0 行 ⇒ 行在读写之间被删（如实报「不存在」，不谎报成功）。认不出 `updated` ⇒ 不猜。 */
    if (updatedCountOf(reply) === 0) return deny(REASONS.INVALID_VALUE, '該印章不存在；本次零寫入。')
    return { ok: true }
  } catch (error) {
    /* 存储故障 ⇒ **结构化失败**（`index.js` 不再二次包装；前端 fail-open、静默跳过）。 */
    return deny(
      REASONS.STORAGE_UNAVAILABLE,
      `瀏覽量計數寫入的權威存儲不可用；本次零寫入（詳情：${text(error && error.message) || 'unknown'}）。`
    )
  }
}

/* --------------------------------------------------------------------------
 * 管理员 op：`repairPrimaryFace`（回填 `is_primary`）
 * -------------------------------------------------------------------------- */

/**
 * **主印面回填（幂等管理员 op）**：扫「有 FACE 面但无任何 `is_primary=true`」的章，把
 * `face_no` 最小的 FACE 行置 `is_primary:true`。`EDGE` 永不置；已有 primary 的章不碰。
 *
 * 载荷封闭 `{ dry_run?:boolean, limit?:number, cursor?:string }`（**恰 3 键**）：
 *   · `dry_run` 缺省 `true`（给了但非布林 ⇒ `INVALID_VALUE`）；
 *   · `limit` 1〜500 整数、缺省 200（＝本轮**扫描的印章数**；越界 / 非整数 ⇒ `INVALID_VALUE`）；
 *   · `cursor` ＝ 上轮回包的 `next_cursor`（**缺省 ＝ 从头**；给了但非字符串 ⇒ `INVALID_VALUE`；
 *     非空长度 1〜64、越界 ⇒ `INVALID_VALUE`；空串与缺省同义 ＝ 从头）。
 * 回包恰 6 键 `{ ok, scanned, eligible, written, samples, next_cursor }`
 * （**`dry_run` 与真写同形**；`dry_run` 时 `written` 恒 0）：
 *   · `scanned` ＝ 本轮扫描的印章行数；`eligible` ＝ 其中「有 FACE 但无 primary」的章数；
 *   · `written` ＝ **读回确认为 `is_primary:true` 的目标行数**（`dry_run` 恒 0）；
 *   · `samples` ＝ 本窗口 eligible 目标的诊断样本（**最多 5 条**、元素恰 3 键
 *     `{row_id, face_id, face_no}` ＝ 被扫描印章行 id ／ 将被置主的面行 id ／ 其 `face_no`；
 *     无 eligible ⇒ `[]`）——**排障唯一入口，任何一轮都不得省略**；
 *   · `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（**不是**最后一条被写的；
 *     窗口扫空 ⇒ 空串）；下一轮把上轮回包的 `next_cursor` 原样回传即得**严格递增**的下一窗口。
 *     **幂等**：已修好的章不再 `eligible` ⇒ 同参重放 `written === 0`。
 * @param {object} [payload] `{dry_run?:boolean, limit?:number, cursor?:string}`
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 */
async function repairPrimaryFace(payload, identity, context) {
  const ops = opsOf()
  /* ① 管理员门（**第一行**；缺 env / 非白名单 ⇒ 结构化拒 ＋ 零读零写）。 */
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ② 载荷门（全部判定早于任何读）。 */
  const shapeDenial = payloadShapeDenial(payload, REPAIR_PRIMARY_FACE_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  let dryRun = true
  if (Object.prototype.hasOwnProperty.call(input, 'dry_run')) {
    if (typeof input.dry_run !== 'boolean') {
      return deny(REASONS.INVALID_VALUE, '`dry_run` 必須是布林值（true / false）；本次零寫入。')
    }
    dryRun = input.dry_run
  }
  let limit = REPAIR_PRIMARY_FACE_DEFAULT_LIMIT
  if (Object.prototype.hasOwnProperty.call(input, 'limit')) {
    const raw = input.limit
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > REPAIR_PRIMARY_FACE_MAX_LIMIT) {
      return deny(REASONS.INVALID_VALUE, `\`limit\` 必須是 1〜${REPAIR_PRIMARY_FACE_MAX_LIMIT} 的整數；本次零寫入。`)
    }
    limit = raw
  }
  /* `cursor`：字符串（上轮回包 `next_cursor`）；缺省 / 空串 ＝ 从头；非字符串 ⇒ `INVALID_VALUE`；
     非空长度 1〜64、越界 ⇒ `INVALID_VALUE`。**全部判定仍早于任何读。** */
  let cursor = ''
  if (Object.prototype.hasOwnProperty.call(input, 'cursor')) {
    const rawCursor = input.cursor
    if (typeof rawCursor !== 'string') {
      return deny(REASONS.INVALID_VALUE, '`cursor` 必須是字符串（上一輪回包的 `next_cursor`）；本次零讀取。')
    }
    cursor = rawCursor.trim()
    if (cursor.length > REPAIR_PRIMARY_FACE_MAX_CURSOR_LENGTH) {
      return deny(
        REASONS.INVALID_VALUE,
        `\`cursor\` 非空時長度必須在 1〜${REPAIR_PRIMARY_FACE_MAX_CURSOR_LENGTH} 之間（空串 ＝ 從頭；上一輪回包的 \`next_cursor\`）；本次零讀取。`
      )
    }
  }
  const seconds = Number.isFinite(Number(context && context.nowSeconds))
    ? Math.floor(Number(context.nowSeconds))
    : Math.floor(Date.now() / 1000)
  const at = new Date(seconds * 1000).toISOString()
  const db = dbOf()
  /* ③ 扫描窗口：印章行按 **`_id` 升序、严格大于 `cursor`** 的前 `limit` 行
     （服务端 `command.gt` ＋ `orderBy('_id','asc')` ＋ `limit`；假体无 `command` ⇒ 走退路，
      **同一游标推进式**；零全表扫描）。 */
  const sealRows = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
    match: {},
    idField: '_id',
    after: cursor,
    limit
  })
  const scanned = sealRows.length
  /* `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（不是最后一条被写的）；窗口扫空 ⇒ 空串。 */
  const nextCursor = scanned > 0 ? text(sealRows[scanned - 1] && sealRows[scanned - 1]._id) : ''
  if (scanned === 0) return { ok: true, scanned: 0, eligible: 0, written: 0, samples: [], next_cursor: '' }
  const ids = sealRows.map(sealKeyOf).filter((id) => id !== '')
  const faceRows = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
    match: {},
    idField: 'sealId',
    idIn: ids,
    limit: Math.max(ids.length * 6, 60)
  })
  const facesBySeal = new Map()
  for (const doc of faceRows) {
    const sealId = faceSealKeyOf(doc)
    if (sealId === '') continue
    if (!facesBySeal.has(sealId)) facesBySeal.set(sealId, [])
    facesBySeal.get(sealId).push(doc)
  }
  /* ④ 判定：有 FACE 面、且**没有任何** `is_primary===true` 的 FACE 行 ⇒ eligible。
     目标 ＝ `face_no` 最小的 FACE 行（`EDGE` 永不入选）。 */
  const targets = []
  for (const sealRow of sealRows) {
    const sealId = sealKeyOf(sealRow)
    const faces = facesBySeal.get(sealId) || []
    const faceOnly = faces.filter((doc) => doc && typeof doc === 'object' && !isEdgeFace(doc))
    if (faceOnly.length === 0) continue
    if (faceOnly.some((doc) => doc.is_primary === true)) continue
    const target = faceOnly.slice().sort((a, b) => faceNoOf(a) - faceNoOf(b))[0]
    const rowKey = faceRowKeyOf(target)
    if (rowKey === '') continue
    targets.push({
      rowKey,
      sealId,
      /* 诊断样本用：被扫描印章行 id（`_id` 优先）＋ 目标面 `face_no` 原值（缺 ⇒ `null`，键不落空）。 */
      sealRowId: text(sealRow._id) || sealId,
      faceNo: target.face_no === undefined ? null : target.face_no
    })
  }
  const eligible = targets.length
  /* `samples` ＝ 本窗口 eligible 目标的诊断样本（**最多 5 条**、元素恰 3 键
     `{row_id, face_id, face_no}`；`dry_run` 与真写**同形** —— 诊断键是排障唯一入口）。 */
  const samples = targets.slice(0, 5).map((target) => ({
    row_id: target.sealRowId,
    face_id: target.rowKey,
    face_no: target.faceNo
  }))
  if (dryRun || eligible === 0) {
    /* 预演 / 无事可做 ⇒ **零写入**（`written` 恒 0，不谎报；`samples` 照回）。 */
    return { ok: true, scanned, eligible, written: 0, samples, next_cursor: nextCursor }
  }
  /* ⑤ 真写：逐行 `update`（`is_primary:true` ＋ `updated_at`）；单行失败不中断整批。
     读数**以读回为准**：写完按同一批印章重读面行，只数「目标行的 `is_primary` 已为 true」。 */
  const attempted = []
  for (const target of targets) {
    attempted.push(target)
    try {
      await ops.persist({
        writes: [
          {
            kind: 'update',
            collection: ops.COLLECTIONS.faces,
            match: { _id: target.rowKey },
            doc: { is_primary: true, updated_at: at },
            expectAtLeast: 1
          }
        ]
      })
    } catch (error) {
      log.warn('repairPrimaryFace.write.reportFailed', {
        message: `單行寫回報失敗（讀回定真偽；面行：${target.rowKey}；不中斷整批）`,
        faceId: target.rowKey,
        errorMessage: text(error && error.message)
      })
    }
  }
  let written = 0
  try {
    const after = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
      match: {},
      idField: 'sealId',
      idIn: targets.map((target) => target.sealId),
      limit: Math.max(targets.length * 6, 60)
    })
    const stateByKey = new Map()
    for (const doc of after) stateByKey.set(faceRowKeyOf(doc), doc)
    for (const target of attempted) {
      const row = stateByKey.get(target.rowKey)
      if (row && row.is_primary === true) written += 1
      else log.warn('repairPrimaryFace.row.notApplied', {
        message: `單行未生效（讀回非 is_primary:true；面行：${target.rowKey}）`,
        faceId: target.rowKey
      })
    }
  } catch (error) {
    /* 读回失败 ⇒ **不敢称写入**（宁报 0 不虚报）。 */
    log.warn('repairPrimaryFace.readback.failed', {
      message: '讀回失敗（本輪 written 按 0 如實上報）',
      errorMessage: text(error && error.message)
    })
    written = 0
  }
  /* 回包恰 6 键（`dry_run` 与真写同形）；`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`（不是最后一条被写的）。 */
  return { ok: true, scanned, eligible, written, samples, next_cursor: nextCursor }
}

/* --------------------------------------------------------------------------
 * 管理员 op：`repairSealFaceCount`（一次性回填 `xiai_seals.face_count`）
 * -------------------------------------------------------------------------- */

/**
 * **`face_count` 一次性回填（幂等管理员 op；`ADMIN_OPS` 38 → 39）**：扫 `xiai_seals`，
 * 逐章数**非 `EDGE`** 面行数写回 `face_count`（＝ `listSealCards` 印章侧 `face_count >= 1`
 * 筛选所读的字段）。新建 / 删除 FACE 行的各路径已同批维护该字段，本 op 只补**历史行与漂移**
 * （上线前的存量章一律没有这个字段 ⇒ **必须先跑本 op 再验收计数**）。
 *
 * 计数口径**唯一**＝ 非 `EDGE` 面行数（与 rows 侧 `faceCount < 1 ⇒ continue`、ops 侧
 * 新建面维护同一判据；`EDGE`（边款）永不计入，计数恒 ≥ 0、**不会出现负数**）。
 *
 * 载荷封闭 `{ dry_run?:boolean, limit?:number, cursor?:string }`（**恰 3 键**）：
 *   · `dry_run` 缺省 `true`（给了但非布林 ⇒ `INVALID_VALUE`）；
 *   · `limit` 1〜500 整数、缺省 200（＝ 本轮**扫描的印章数**；越界 / 非整数 ⇒ `INVALID_VALUE`）；
 *   · `cursor` ＝ 上轮回包的 `next_cursor`（**缺省 ＝ 从头**；给了但非字符串 ⇒ `INVALID_VALUE`；
 *     非空长度 1〜64、越界 ⇒ `INVALID_VALUE`；空串与缺省同义 ＝ 从头）—— **载荷必须收它**，
 *     不得只在回包里给 `next_cursor`（单向分页）。
 * 回包**恒恰 5 键** `{ ok, scanned, eligible, written, next_cursor }`（`dry_run` 与真写**同形**）：
 *   · `scanned` ＝ 本轮扫描的印章行数；`eligible` ＝ 其中「`face_count` 与实况不符」的章数
 *     （**已是正确值 ⇒ 不写**；字段缺失 / 非数值一律算不符）；
 *   · `written` ＝ **整窗读回**确认已落的章数（`dry_run` 恒 0）；
 *   · `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（**不是**最后一条被写的；窗口扫空 ⇒
 *     空串）—— 下一轮原样回传即得**严格递增**的下一窗口，逐轮续扫直到 `next_cursor === ''`，
 *     不重不漏；`scanned === 0` 时同样回空串（零读零写）。
 * **幂等**：同参重放 ⇒ `eligible === 0`、`written === 0`。**零新集合、不产 `plan`**
 * （写步在本 op 内逐行 `persist` ＋ 整窗读回 ⇒ `index.js` 无内部落盘计划可外传）、
 * `reason` 零新增。
 * @param {object} [payload] `{dry_run?:boolean, limit?:number, cursor?:string}`
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 */
async function repairSealFaceCount(payload, identity, context) {
  const ops = opsOf()
  /* ① 管理员门（**第一行**；缺 env / 非白名单 ⇒ 结构化拒 ＋ 零读零写）。 */
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ② 载荷门（全部判定早于任何读）。 */
  const shapeDenial = payloadShapeDenial(payload, REPAIR_SEAL_FACE_COUNT_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  let dryRun = true
  if (Object.prototype.hasOwnProperty.call(input, 'dry_run')) {
    if (typeof input.dry_run !== 'boolean') {
      return deny(REASONS.INVALID_VALUE, '`dry_run` 必須是布林值（true / false）；本次零寫入。')
    }
    dryRun = input.dry_run
  }
  let limit = REPAIR_SEAL_FACE_COUNT_DEFAULT_LIMIT
  if (Object.prototype.hasOwnProperty.call(input, 'limit')) {
    const raw = input.limit
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > REPAIR_SEAL_FACE_COUNT_MAX_LIMIT) {
      return deny(REASONS.INVALID_VALUE, `\`limit\` 必須是 1〜${REPAIR_SEAL_FACE_COUNT_MAX_LIMIT} 的整數；本次零寫入。`)
    }
    limit = raw
  }
  /* `cursor`：字符串（上轮回包 `next_cursor`）；缺省 / 空串 ＝ 从头；非字符串 ⇒ `INVALID_VALUE`；
     非空长度 1〜64、越界 ⇒ `INVALID_VALUE`。**全部判定仍早于任何读。** */
  let cursor = ''
  if (Object.prototype.hasOwnProperty.call(input, 'cursor')) {
    const rawCursor = input.cursor
    if (typeof rawCursor !== 'string') {
      return deny(REASONS.INVALID_VALUE, '`cursor` 必須是字符串（上一輪回包的 `next_cursor`）；本次零讀取。')
    }
    cursor = rawCursor.trim()
    if (cursor.length > REPAIR_SEAL_FACE_COUNT_MAX_CURSOR_LENGTH) {
      return deny(
        REASONS.INVALID_VALUE,
        `\`cursor\` 非空時長度必須在 1〜${REPAIR_SEAL_FACE_COUNT_MAX_CURSOR_LENGTH} 之間（空串 ＝ 從頭；上一輪回包的 \`next_cursor\`）；本次零讀取。`
      )
    }
  }
  const db = dbOf()
  /* ③ 扫描窗口：印章行按 **`_id` 升序、严格大于 `cursor`** 的前 `limit` 行
     （服务端 `command.gt` ＋ `orderBy('_id','asc')` ＋ `limit`；假体无 `command` ⇒ 走退路，
      **同一游标推进式**；零全表扫描）。 */
  const sealRows = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
    match: {},
    idField: '_id',
    after: cursor,
    limit
  })
  const scanned = sealRows.length
  /* `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（不是最后一条被写的）；窗口扫空 ⇒ 空串。 */
  const nextCursor = scanned > 0 ? text(sealRows[scanned - 1] && sealRows[scanned - 1]._id) : ''
  if (scanned === 0) return { ok: true, scanned: 0, eligible: 0, written: 0, next_cursor: '' }
  /* ④ 该窗口全部面行（**一次读**；主印面 / 计数同源 ⇒ 不会自相矛盾）。 */
  const ids = sealRows.map(sealKeyOf).filter((id) => id !== '')
  const faceRows = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
    match: {},
    idField: 'sealId',
    idIn: ids,
    limit: Math.max(ids.length * 6, 60)
  })
  const facesBySeal = new Map()
  for (const doc of faceRows) {
    const sealId = faceSealKeyOf(doc)
    if (sealId === '') continue
    if (!facesBySeal.has(sealId)) facesBySeal.set(sealId, [])
    facesBySeal.get(sealId).push(doc)
  }
  /* ⑤ 判定：实况（非 `EDGE` 面行数）≠ 行上 `face_count` ⇒ eligible（缺字段 / 非数值 ⇒ NaN ⇒
     必不符 ⇒ 一次性回填历史行）。**已是正确值的章一个字不写**（幂等）。 */
  const targets = []
  for (const sealRow of sealRows) {
    const sealId = sealKeyOf(sealRow)
    const faces = facesBySeal.get(sealId) || []
    const actual = faces.filter((doc) => doc && typeof doc === 'object' && !isEdgeFace(doc)).length
    const current = Number(sealRow.face_count)
    if (Number.isFinite(current) && current === actual) continue
    const rowKey = text(sealRow._id) || sealId
    if (rowKey === '') continue
    targets.push({ rowKey, actual })
  }
  const eligible = targets.length
  /* 预演 / 无事可做 ⇒ **零写入**（回包仍恰 5 键；`written` 恒 0，不谎报）。 */
  if (dryRun || eligible === 0) {
    return { ok: true, scanned, eligible, written: 0, next_cursor: nextCursor }
  }
  /* ⑥ 真写：逐章 `update`（只写 `face_count` 一个键 —— 不碰其它字段、不写 `updated_at`）；
     单章失败不中断整批。 */
  for (const target of targets) {
    try {
      await ops.persist({
        writes: [
          {
            kind: 'update',
            collection: ops.COLLECTIONS.seals,
            match: { _id: target.rowKey },
            doc: { face_count: target.actual },
            expectAtLeast: 1
          }
        ]
      })
    } catch (error) {
      log.warn('repairSealFaceCount.write.reportFailed', {
        message: `單章寫回報失敗（讀回定真偽；印章：${target.rowKey}；不中斷整批）`,
        sealId: target.rowKey,
        errorMessage: text(error && error.message)
      })
    }
  }
  /* ⑦ 读数**以整窗读回为准**（persist 回报 ≠ 行的终态）：同窗重读，只数「`face_count` 已等于
     实况」的章；读回失败 ⇒ **不敢称写入**（宁报 0 不虚报）。 */
  let written = 0
  try {
    const after = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
      match: {},
      idField: '_id',
      after: cursor,
      limit
    })
    const stateByKey = new Map()
    for (const row of after) stateByKey.set(text(row._id) || sealKeyOf(row), row)
    for (const target of targets) {
      const row = stateByKey.get(target.rowKey)
      if (row && Number(row.face_count) === target.actual) written += 1
      else log.warn('repairSealFaceCount.row.notApplied', {
        message: `單章未生效（讀回 face_count 不符實況；印章：${target.rowKey}）`,
        sealId: target.rowKey
      })
    }
  } catch (error) {
    log.warn('repairSealFaceCount.readback.failed', {
      message: '讀回失敗（本輪 written 按 0 如實上報）',
      errorMessage: text(error && error.message)
    })
    written = 0
  }
  /* 回包恒恰 5 键（`dry_run` 与真写同形）；`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`。 */
  return { ok: true, scanned, eligible, written, next_cursor: nextCursor }
}

/* --------------------------------------------------------------------------
 * 管理员 op：`repairSealViewCount`（前置一次性回填 `xiai_seals.view_count`）
 * -------------------------------------------------------------------------- */

/**
 * **`view_count` 一次性回填（幂等管理员 op）** —— 排序上线**之前**必须先跑（裁定 §5）：
 * 缺字段的行在热度序里与 0 同档，回填只为把「有值行数」拉齐到全量。
 *
 * 载荷封闭 `{ dry_run?:boolean, limit?:number, cursor?:string }`（**恰 3 键**，与
 * `repairSealFaceCount` **同形同门**）：`dry_run` 缺省 `true`（给了但非布林 ⇒ `INVALID_VALUE`）；
 * `limit` 1〜500 整数、缺省 200；`cursor` ＝ 上轮回包 `next_cursor`（`_id` 单向前进，
 * **必须随载荷回传**；缺省 / 空串 ＝ 从头）。
 *
 * 回包**恒恰 5 键** `{ ok, scanned, eligible, written, next_cursor }`（`dry_run` 与真写同形）：
 *   · `scanned` ＝ 本轮扫描的印章行数；
 *   · `eligible` ＝ 其中 **`view_count` 缺失 / 非整数 / < 0** 的行数（裁定 §5 唯一判据）；
 *   · 写入值恒 `0`（`REPAIR_SEAL_VIEW_COUNT_FILL_VALUE`），**只写 `view_count` 一个键**；
 *   · `written` ＝ 由**整窗读回**判定（`view_count` 已为 0 的目标行数；`dry_run` 恒 0）——
 *     不拿 `persist` 的 resolve/reject 冒充成功，读回失败 ⇒ 宁报 0 不虚报；
 *   · `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（不是最后一条被写的；窗口扫空 ⇒ 空串）。
 *   · **幂等**：已回填的行不再 `eligible` ⇒ 同参重放 `written === 0`。
 * @param {object} [payload] `{dry_run?:boolean, limit?:number, cursor?:string}`
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 */
async function repairSealViewCount(payload, identity, context) {
  const ops = opsOf()
  /* ① 管理员门（**第一行**；缺 env / 非白名单 ⇒ 结构化拒 ＋ 零读零写）。 */
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ② 载荷门（全部判定早于任何读）。 */
  const shapeDenial = payloadShapeDenial(payload, REPAIR_SEAL_VIEW_COUNT_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  let dryRun = true
  if (Object.prototype.hasOwnProperty.call(input, 'dry_run')) {
    if (typeof input.dry_run !== 'boolean') {
      return deny(REASONS.INVALID_VALUE, '`dry_run` 必須是布林值（true / false）；本次零寫入。')
    }
    dryRun = input.dry_run
  }
  let limit = REPAIR_SEAL_VIEW_COUNT_DEFAULT_LIMIT
  if (Object.prototype.hasOwnProperty.call(input, 'limit')) {
    const raw = input.limit
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > REPAIR_SEAL_VIEW_COUNT_MAX_LIMIT) {
      return deny(REASONS.INVALID_VALUE, `\`limit\` 必須是 1〜${REPAIR_SEAL_VIEW_COUNT_MAX_LIMIT} 的整數；本次零寫入。`)
    }
    limit = raw
  }
  /* `cursor`：字符串（上轮回包 `next_cursor`）；缺省 / 空串 ＝ 从头；非字符串 ⇒ `INVALID_VALUE`；
     非空长度 1〜64、越界 ⇒ `INVALID_VALUE`。**全部判定仍早于任何读。** */
  let cursor = ''
  if (Object.prototype.hasOwnProperty.call(input, 'cursor')) {
    const rawCursor = input.cursor
    if (typeof rawCursor !== 'string') {
      return deny(REASONS.INVALID_VALUE, '`cursor` 必須是字符串（上一輪回包的 `next_cursor`）；本次零讀取。')
    }
    cursor = rawCursor.trim()
    if (cursor.length > REPAIR_SEAL_VIEW_COUNT_MAX_CURSOR_LENGTH) {
      return deny(
        REASONS.INVALID_VALUE,
        `\`cursor\` 非空時長度必須在 1〜${REPAIR_SEAL_VIEW_COUNT_MAX_CURSOR_LENGTH} 之間（空串 ＝ 從頭；上一輪回包的 \`next_cursor\`）；本次零讀取。`
      )
    }
  }
  const db = dbOf()
  /* ③ 扫描窗口：印章行按 **`_id` 升序、严格大于 `cursor`** 的前 `limit` 行
     （服务端 `command.gt` ＋ `orderBy('_id','asc')` ＋ `limit`；假体无 `command` ⇒ 走退路，
      **同一游标推进式**；零全表扫描 —— 与 `repairSealFaceCount` 逐字同法）。 */
  const sealRows = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
    match: {},
    idField: '_id',
    after: cursor,
    limit
  })
  const scanned = sealRows.length
  /* `next_cursor` ＝ **本窗口最后一条被扫描行的 `_id`**（不是最后一条被写的）；窗口扫空 ⇒ 空串。 */
  const nextCursor = scanned > 0 ? text(sealRows[scanned - 1] && sealRows[scanned - 1]._id) : ''
  if (scanned === 0) return { ok: true, scanned: 0, eligible: 0, written: 0, next_cursor: '' }
  /* ④ 判定：`view_count` **缺失 / 非整数 / < 0** ⇒ eligible（缺失视同 0 的行也算 eligible，
     回填后「有值行数」才拉得齐 —— 裁定 §5）。**已是合法非负整数的行一个字不写**（幂等）。 */
  const targets = []
  for (const sealRow of sealRows) {
    const raw = sealRow && sealRow.view_count
    const isCleanInteger = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    if (isCleanInteger) continue
    const rowKey = text(sealRow && sealRow._id) || sealKeyOf(sealRow)
    if (rowKey === '') continue
    targets.push({ rowKey })
  }
  const eligible = targets.length
  /* 预演 / 无事可做 ⇒ **零写入**（回包仍恰 5 键；`written` 恒 0，不谎报）。 */
  if (dryRun || eligible === 0) {
    return { ok: true, scanned, eligible, written: 0, next_cursor: nextCursor }
  }
  /* ⑤ 真写：逐章 `update`（**只写 `view_count` 一个键** —— 不碰其它字段、不写 `updated_at`）；
     单章失败不中断整批。 */
  for (const target of targets) {
    try {
      await ops.persist({
        writes: [
          {
            kind: 'update',
            collection: ops.COLLECTIONS.seals,
            match: { _id: target.rowKey },
            doc: { view_count: REPAIR_SEAL_VIEW_COUNT_FILL_VALUE },
            expectAtLeast: 1
          }
        ]
      })
    } catch (error) {
      log.warn('repairSealViewCount.write.reportFailed', {
        message: `單章寫回報失敗（讀回定真偽；印章：${target.rowKey}；不中斷整批）`,
        sealId: target.rowKey,
        errorMessage: text(error && error.message)
      })
    }
  }
  /* ⑥ 读数**以整窗读回为准**（persist 回报 ≠ 行的终态）：同窗重读，只数「`view_count` 已落到
     回填值」的章；读回失败 ⇒ **不敢称写入**（宁报 0 不虚报）。 */
  let written = 0
  try {
    const after = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
      match: {},
      idField: '_id',
      after: cursor,
      limit
    })
    const stateByKey = new Map()
    for (const row of after) stateByKey.set(text(row._id) || sealKeyOf(row), row)
    for (const target of targets) {
      const row = stateByKey.get(target.rowKey)
      if (row && Number(row.view_count) === REPAIR_SEAL_VIEW_COUNT_FILL_VALUE) written += 1
      else log.warn('repairSealViewCount.row.notApplied', {
        message: `單章未生效（讀回 view_count 不符回填值；印章：${target.rowKey}）`,
        sealId: target.rowKey
      })
    }
  } catch (error) {
    log.warn('repairSealViewCount.readback.failed', {
      message: '讀回失敗（本輪 written 按 0 如實上報）',
      errorMessage: text(error && error.message)
    })
    written = 0
  }
  /* 回包恒恰 5 键（`dry_run` 与真写同形）；`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`。 */
  return { ok: true, scanned, eligible, written, next_cursor: nextCursor }
}

/* ---------------------------------------------------------------------------
 * 作者校验（§3.82）：公开只读 op `suggestAuthors` ＋ 管理员 op `repairAuthorPersonId`
 * ---------------------------------------------------------------------------
 * 归一 / 四道匹配 / 载荷与回包键面的**纯函数单点 ＝ `lib/authorMatch.js`**；本节只做
 * **读写接线**（读走 `readOrderedWindow` / `ops.readRows`，写走 `ops.persist` 逐行 ＋
 * **整窗读回定真伪** —— 不拿 persist 回报冒充成功）。两个 op 的键面真源都在
 * `lib/authorMatch.js`（`index.js` 按 op 收窄透传引那里）。
 * ------------------------------------------------------------------------ */

/** 印人行读取窗口（分页读全量印人；**有界**，绝不无界循环）。 */
const PERSON_PAGE_SIZE = 500
const PERSON_SCAN_CAP = 5000

/**
 * 按印面编号读面行（`_id` → `id` 两形态；皆不中 ⇒ `null`，**不猜**）。
 * @returns {Promise<object|null>}
 */
async function readFaceRowOf(db, faceId) {
  const ops = opsOf()
  const id = text(faceId)
  if (id === '') return null
  const byPrimaryKey = await ops.readRows(ops.COLLECTIONS.faces, { _id: id }, { limit: 1 })
  if (byPrimaryKey.length > 0) return byPrimaryKey[0]
  const byAppId = await ops.readRows(ops.COLLECTIONS.faces, { id }, { limit: 1 })
  return byAppId.length > 0 ? byAppId[0] : null
}

/**
 * 按印章键读印章行（`stamp_id` → `_id` → `id`；与 `sealKeyOf` 的取键序同尺）。
 * @returns {Promise<object|null>}
 */
async function readSealRowOf(db, sealId) {
  const ops = opsOf()
  const id = text(sealId)
  if (id === '') return null
  const attempts = [{ stamp_id: id }, { _id: id }, { id }]
  for (const match of attempts) {
    const rows = await ops.readRows(ops.COLLECTIONS.seals, match, { limit: 1 })
    if (rows.length > 0) return rows[0]
  }
  return null
}

/**
 * 读全量印人行（`_id` 升序分页；**有界** `PERSON_SCAN_CAP`）—— 匹配面没有服务端检索
 * 索引，四道匹配必须逐人比对 ⇒ 这是本 op 唯一的全集合读（**只读、零写**）。
 * @returns {Promise<Array<object>>}
 */
async function readAllPersons(db) {
  const ops = opsOf()
  const rows = []
  let after = ''
  while (rows.length < PERSON_SCAN_CAP) {
    const want = Math.min(PERSON_PAGE_SIZE, PERSON_SCAN_CAP - rows.length)
    const page = await readOrderedWindow(db, ops.COLLECTIONS.persons, {
      match: {},
      idField: '_id',
      after,
      limit: want
    })
    if (page.length === 0) break
    for (const row of page) rows.push(row)
    const last = text(page[page.length - 1] && page[page.length - 1]._id)
    if (last === '' || last === after) break
    after = last
    if (page.length < want) break
  }
  return rows
}

/**
 * **回源取作者名**（只给 `face_id` 时的查询串）：
 * `faces.author` → 印章 `seal_yz_person_name` → 印章 `author`；三者皆空 ⇒ 空串。
 */
async function authorTextFromFaceOf(db, face) {
  const direct = text(face && face.author)
  if (direct !== '') return direct
  const seal = await readSealRowOf(db, faceSealKeyOf(face))
  if (!seal) return ''
  return text(seal.seal_yz_person_name) || text(seal.author)
}

/**
 * **公开只读 op `suggestAuthors`（匿名可调｜零写零扣费）**：
 * 给姓名（`name`）或印面（`face_id`）⇒ 回一批候选（人 / 朝代 / 命中字段 / 分数）。
 * **无命中不报错**（`ok:true` ＋ `candidates: []`）。
 *
 * 载荷封闭恰 3 键 `{face_id, name, limit}`（未知 / 身份类键 ⇒ `INVALID_FIELD`；
 * `limit` 1〜10 整数缺省 5、越界 ⇒ `INVALID_VALUE`；两键皆空 ⇒ `MISSING_REQUIRED`；
 * **以上判定全部早于任何读**）。回包**恰 4 键** `{ok, query, normalized, candidates}`：
 * `query` ＝ 最终用于匹配的**原文**（入参 `name` 非空 ⇒ 其原文；只给 `face_id` ⇒ 回源取值）、
 * `normalized` ＝ §3.82.1 五步归一形；候选元素**恰 7 键**、`matched_field` 封闭五值。
 *
 * **候选源（本单改口径）**＝ **CARD 索引** `getIndex({include_biehao:true})`（全量索引，
 * 进程内 60s 缓存；现盘 573 行 / 别号面 14 键），**CARD 不可用 ⇒ 只读快照 `xiai_person_snapshots`
 * 降级**（`personMatchSourceOf`；S4-A）。
 * ∴ 候选的 `person_id` **恒为 CARD 主库编号**（九位 —— 快照行的 `_id` / `person_id` 就是 CARD 编号）。
 * `is_current` 仍按「该印面现存的 `author_person_id`」判 —— 旧形态 `PR…` 会先经本地
 * `card_id` 映射再比较（`cardIdOfLocalPerson`），**不因改源而恒 false**。
 * 四道匹配、分数面（100/90/80/70/50）、回填阈值 80 **一个字不改**（只换数据来源）。
 * @param {object} [payload] 封闭 3 键
 * @returns {Promise<{ok:true, query:string, normalized:string, candidates:Array<object>}|
 *                   {ok:false, reason:string, message:string}>}
 */
async function suggestAuthors(payload) {
  const parsed = authorMatch.parseSuggestAuthorsPayload(payload)
  if (!parsed.ok) return parsed
  const input = parsed.value
  const db = dbOf()
  let queryRaw = ''
  let currentPersonId = ''
  if (input.name.trim() !== '') {
    /* 入参 `name` 非空 ⇒ `query` ＝ 其**原文**（逐字）。 */
    queryRaw = input.name
  } else {
    const face = await readFaceRowOf(db, input.face_id)
    if (!face) return deny(REASONS.INVALID_VALUE, '該印面不存在；本次零讀取。')
    /* `is_current` ＝ 该人是否为**当前这枚印面的作者引用**（由真源派生、不编造）。
       旧形态 `PR…` 先经本地 `card_id` 映射（候选的 `person_id` 是 CARD 主库编号）。 */
    currentPersonId = text(face.author_person_id)
    /* **P1-4（2 路）**：下面两枚派生读都只吃**已读回的面行**，彼此**无因果依赖** ——
       ① 旧形态 `PR…` 编号 ⇒ CARD 编号映射（读 `xiai_persons`）；
       ② 回源取作者名（`faces.author` 空时读所属印章 `xiai_seals`）。
       并行取后再组装；**只有两者都真会发生的形态才并行**（`PR…` 编号），其余形态仍是
       一次读 —— 不为了并行凭空多打查询。 */
    if (currentPersonId !== '' && !isCardPersonId(currentPersonId)) {
      const [mappedCardId, authorText] = await Promise.all([
        cardIdOfLocalPerson(db, currentPersonId),
        authorTextFromFaceOf(db, face)
      ])
      currentPersonId = mappedCardId || currentPersonId
      queryRaw = authorText
    } else {
      queryRaw = await authorTextFromFaceOf(db, face)
    }
    if (queryRaw === '') {
      return deny(REASONS.MISSING_REQUIRED, '該印面與其所屬印章皆無作者名 ⇒ 無從匹配；本次零讀取。')
    }
  }
  const normalized = authorMatch.normalizeAuthorName(queryRaw)
  /* **候选源 ＝ CARD 索引**（CARD 不可用 ⇒ 只读快照 `xiai_person_snapshots` 降级）；四道匹配 / 分数 /
     阈值一个字不改（`personMatchSourceOf` 只换数据来源，行面归一在它内部完成）。 */
  const source = await personMatchSourceOf(db)
  const candidates = authorMatch.buildCandidates(normalized, source.rows, input.limit, currentPersonId)
  return { ok: true, query: queryRaw, normalized, candidates }
}

/**
 * **管理员 op `repairAuthorPersonId`（一次性回填；`ADMIN_OPS` 成员）**：
 * 扫 `xiai_faces` 中 **`kind='FACE'` 且 `author_person_id` 空且 `author` 非空** 的行，
 * 按归一后的作者名做四道匹配；**阈值 80**（`name`/`alias`/`courtesy` 命中才回填，
 * `art`(70) / `contains`(50) 只进候选不回填）；`EDGE` 一律不处理。
 *
 * 载荷封闭恰 3 键 `{dry_run:true, limit:200, cursor:''}`（未知 / 身份类键 ⇒
 * `INVALID_FIELD`；`limit` 1〜500 整数缺省 200；判定早于任何读）。
 * 回包（**诊断键保留**）：`dry_run` 恰 6 键 `{ok, scanned, eligible, matched, samples,
 * next_cursor}`；真写恰 7 键 `{ok, scanned, eligible, matched, written, failed,
 * next_cursor}`（`written` ＝ **整窗读回**确认已落的行数；同参重放 ⇒ `written = 0`，幂等）。
 * `samples` ≤ 5 条、元素恰 4 键 `{row_id, query, person_id, score}`（＝本窗口**命中**的目标）；
 * `failed` ＝ 读回**未确认生效**的目标，元素恰 2 键 `{_id, reason}`（`reason` 只用既有冻结值）；
 * 自洽：`written + failed.length === matched`。
 * **`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`**（**不是**最后一条被写的；
 * 窗口扫空 ⇒ 空串）—— 上轮回包原样回传即得**严格递增**的下一窗口，
 * 逐轮续扫直到 `next_cursor === ''`（`scanned === 0` 时同样回空串、零读零写）。
 *
 * 写面（逐条）：① 面行 `author_person_id` ＋ `author_match`（**恰 5 键**
 * `{field, score, query, normalized, at}`），逐行一次 `persist`（`update` ＋
 * `expectAtLeast:1`）；② 读回确认后，为每个命中的面补**印章级** `xiai_seal_links`
 * 行（`kind:'印人'`、`unresolved:false`；同 (`source_seal_id`, `ref_id`, `kind`) 已有行
 * ⇒ 零新增、幂等）。**seals 行一个字不写**（引用只活在印面行 / 关联行，P1-2）；
 * **不产 `plan`**；`reason` 零新增、零新集合。
 * @param {object} [payload] 封闭 3 键
 * @param {{uid:string, phone:string, role?:string}} identity 服务端派生身份
 * @param {{adminPhone?:string, nowSeconds?:number}} [context]
 */
async function repairAuthorPersonId(payload, identity, context) {
  const ops = opsOf()
  /* ① 管理员门（**第一行**；缺 env / 非白名单 ⇒ 结构化拒 ＋ 零读零写）。 */
  const identityDenial = ops.adminWhitelistDenial(identity, context && context.adminPhone)
  if (identityDenial) return identityDenial
  /* ② 载荷门（全部判定早于任何读）。 */
  const parsed = authorMatch.parseRepairAuthorPersonIdPayload(payload)
  if (!parsed.ok) return parsed
  const input = parsed.value
  const seconds = Number.isFinite(Number(context && context.nowSeconds))
    ? Math.floor(Number(context.nowSeconds))
    : Math.floor(Date.now() / 1000)
  const at = new Date(seconds * 1000).toISOString()
  const db = dbOf()
  /* ③ 扫描窗口：`kind='FACE'` 且 `_id` 严格大于 `cursor` 的前 `limit` 行（服务端排序）。
     退路读面（注入式假体）不带 `match` ⇒ 这里**再判一次 `kind`**（防御，不改语义）。 */
  const window = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
    match: { kind: 'FACE' },
    idField: '_id',
    after: input.cursor,
    limit: input.limit
  })
  const faceRows = window.filter((row) => row && typeof row === 'object' && text(row.kind) === 'FACE')
  const scanned = faceRows.length
  /* `next_cursor` ＝ **本窗口最后一条被扫描行（`kind='FACE'`）的 `_id`**（不是最后一条被写的）；
     窗口扫空 ⇒ 空串。主路窗口在 DB 侧已按 `_id` 升序 ＋ `gt(cursor)` 收口 ⇒ 严格递增、
     无跳行无重行；退路（假体）先按 `_id` 取窗再滤 `kind` ⇒ 仍以最后一条 `FACE` 行定游标，
     下一窗从它之后起 ⇒ 已扫过的 `FACE` 行不会重复、也不会被跳过。 */
  const nextCursor = scanned > 0 ? text(faceRows[scanned - 1] && faceRows[scanned - 1]._id) : ''
  /* ④ 判定：`author_person_id` 空 ＋ `author` 非空 ⇒ 待回填（**已有引用的行一律不碰**）。 */
  const eligibleRows = faceRows.filter(
    (row) => text(row.author_person_id) === '' && text(row.author) !== ''
  )
  const eligible = eligibleRows.length
  if (scanned === 0) {
    return input.dry_run
      ? { ok: true, scanned: 0, eligible: 0, matched: 0, samples: [], next_cursor: '' }
      : { ok: true, scanned: 0, eligible: 0, matched: 0, written: 0, failed: [], next_cursor: '' }
  }
  /* **匹配面候选源 ＝ CARD 索引**（本单改口径；CARD 不可用 ⇒ 只读快照 `xiai_person_snapshots` 降级）。
     四道匹配 / 分数面 / 回填阈值 80 一个字不改；命中的 `person_id` **恒为 CARD 主库编号**（九位）。 */
  const source = await personMatchSourceOf(db)
  const persons = source.rows
  const targets = []
  for (const row of eligibleRows) {
    const rowId = text(row._id) || text(row.id)
    if (rowId === '') continue
    const queryRaw = text(row.author)
    const normalized = authorMatch.normalizeAuthorName(queryRaw)
    const hit = authorMatch.bestMatchOf(normalized, persons)
    /* **阈值 80**：`art`(70) / `contains`(50) 命中不进回填面（只可能出现在候选读面）。 */
    if (!hit || hit.score < authorMatch.BACKFILL_MIN_SCORE) continue
    targets.push({
      rowId,
      sealId: faceSealKeyOf(row),
      queryRaw,
      normalized,
      personId: hit.person_id,
      displayName: hit.display_name,
      field: hit.field,
      score: hit.score
    })
  }
  const matched = targets.length
  /* `samples` ＝ 本窗口**命中**目标的诊断样本（**最多 5 条**、元素恰 4 键；
     **只在 `dry_run` 回** —— 真写轮回 `failed`，两形各 6 / 7 键）。 */
  const samples = targets.slice(0, 5).map((target) => ({
    row_id: target.rowId,
    query: target.queryRaw,
    person_id: target.personId,
    score: target.score
  }))
  /* ⑤ 预演轮：**零写入**（回包恰 6 键；`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`）。 */
  if (input.dry_run) {
    return { ok: true, scanned, eligible, matched, samples, next_cursor: nextCursor }
  }
  /* ⑥ 真写：逐行一次 `persist`（`update` ＋ `match:{_id}` ＋ `expectAtLeast:1`）；
     单行失败不中断整批。**读数以整窗读回为准**（persist 回报 ≠ 行的终态）。 */
  const attempted = []
  for (const target of targets) {
    attempted.push(target)
    try {
      /* **同批写 `author`（作者写入路径修复单｜写点 3）**：**行上既有自由文本优先保留**
         （AC-719「不改 `author` 原文」⇒ 既有文字逐字回写、绝不被展示名覆盖）；既有文字为空时
         才经取名单点 `authorTextOf` 取展示名补洞；两者皆取不到 ⇒ **不写该键**（绝不空串覆盖）。 */
      const authorExisting = target.queryRaw
      const authorTextRes =
        authorExisting === '' ? await authorText.authorTextOf(target.personId, { existingText: authorExisting }) : null
      if (authorTextRes !== null && authorTextRes.ok !== true) {
        log.warn('repairAuthorPersonId.authorText.skipped', {
          message: `取不到作者展示名 ⇒ 不寫 author 鍵（行上既有自由文本保留）`,
          faceId: target.rowId,
          personId: target.personId,
          code: authorTextRes.code
        })
      }
      /* **同写行（静态探针判据，恰一行）**：既有自由文本优先回写；空文本才用展示名；皆无 ⇒ 不写该键。 */
      const authorWrite = authorExisting !== '' ? { author: authorExisting } : authorTextRes !== null && authorTextRes.ok === true ? { author: authorTextRes.name } : {}
      await ops.persist({
        writes: [
          {
            kind: 'update',
            collection: ops.COLLECTIONS.faces,
            match: { _id: target.rowId },
            doc: {
              ...authorWrite,
              author_person_id: target.personId,
              author_match: {
                field: target.field,
                score: target.score,
                query: target.queryRaw,
                normalized: target.normalized,
                at
              }
            },
            expectAtLeast: 1
          }
        ]
      })
    } catch (error) {
      /* **此处不下真伪结论**：回报失败 ≠ 没写成 ⇒ 由下方读回定。 */
      log.warn('repairAuthorPersonId.write.reportFailed', {
        message: `單行寫回報失敗（讀回定真偽；面行：${target.rowId}；不中斷整批）`,
        faceId: target.rowId,
        errorMessage: text(error && error.message)
      })
    }
  }
  let written = 0
  /* `failed` ＝ 读回**未确认生效**的已尝试目标（元素恰 2 键 `{_id, reason}`；`reason` 只用
     既有冻结值 `STORAGE_UNAVAILABLE` —— **零新增 `reason` 字面值**）。自洽：
     `written + failed.length === matched`。 */
  const failed = []
  const writtenTargets = []
  try {
    /* 整窗读回（**唯一判据**）：同一窗口语义重读 ⇒ 逐行看终态。 */
    const after = await readOrderedWindow(db, ops.COLLECTIONS.faces, {
      match: { kind: 'FACE' },
      idField: '_id',
      after: input.cursor,
      limit: input.limit
    })
    const stateById = new Map()
    for (const row of after) stateById.set(text(row._id) || text(row.id), row)
    for (const target of attempted) {
      const row = stateById.get(target.rowId)
      const match = row && row.author_match
      const confirmed =
        row &&
        text(row.author_person_id) === target.personId &&
        match &&
        text(match.field) === target.field &&
        Number(match.score) === target.score
      if (confirmed) {
        written += 1
        writtenTargets.push(target)
      } else {
        failed.push({ _id: target.rowId, reason: REASONS.STORAGE_UNAVAILABLE })
        log.warn('repairAuthorPersonId.row.notApplied', {
          message: `單行未生效（讀回不符回填終態；面行：${target.rowId}）`,
          faceId: target.rowId,
          reason: REASONS.STORAGE_UNAVAILABLE
        })
      }
    }
  } catch (error) {
    /* 读回失败 ⇒ **不敢称写入**（宁报 0 不虚报；已尝试行逐条如实进 `failed` ＋ 告警）。 */
    log.warn('repairAuthorPersonId.readback.failed', {
      message: '讀回失敗（本輪 written 按 0 如實上報）',
      errorMessage: text(error && error.message)
    })
    written = 0
    for (const target of attempted) {
      failed.push({ _id: target.rowId, reason: REASONS.STORAGE_UNAVAILABLE })
      log.warn('repairAuthorPersonId.row.unconfirmed', {
        message: `未確認生效（讀回不可得；面行：${target.rowId}）`,
        faceId: target.rowId,
        reason: REASONS.STORAGE_UNAVAILABLE
      })
    }
  }
  /* ⑦ 印章级补条（**幂等**）：只补**读回确认已回填**的面；同 (印章, 印人, `kind`) 已有 ⇒ 零新增。 */
  /* **P1-5**：预查原本在循环内逐目标 `await` 读 `xiai_seal_links`（N+1）⇒ 先按印章去重
     批量预取一次（批宽 8，见 `prefetchSealLinkRowsOf`），循环内只查 `Map`、**零读库**；
     写仍逐条串行（写后再读的判据不在这里，补条本身是幂等 `set`）。 */
  const linkRowsBySeal = await prefetchSealLinkRowsOf(writtenTargets.map((target) => target.sealId))
  for (const target of writtenTargets) {
    await ensureSealLinkOf(db, target, at, linkRowsBySeal)
  }
  /* 回包恰 7 键；`next_cursor` ＝ 本窗口最后一条被扫描行的 `_id`（不是最后一条被写的）。 */
  return { ok: true, scanned, eligible, matched, written, failed, next_cursor: nextCursor }
}

/**
 * 印章级补条的**预查批宽**（同一印章一次读；**批内并行、批间串行**）。
 * 8 路是保守上限：单次查询形态仍是既有的 `source_seal_id` 等值 ＋ `limit: 500`，
 * 只是把「逐目标一次」的 N+1 摊成「按印章去重后的 ⌈M/8⌉ 波」—— 既不放大单条查询，
 * 也不会把 500 枚目标一次打成 500 条并发查询（免得上游限流）。
 */
const SEAL_LINK_PREFETCH_CONCURRENCY = 8

/**
 * **循环外批量预取（P1-5：N+1 → 批量化）**：把「逐目标 `await` 读 `xiai_seal_links`」
 * 收成「按 `sealId` 去重后分批并行取一次 ＋ `Map` 查表」。
 *
 * 每枚印章的检索式与上限**逐字沿用**原实现（`{ source_seal_id }` 等值、`limit: 500`）：
 * 只改**时机**（写前一次，而非每个目标写前各一次）与**并发**（≤ `SEAL_LINK_PREFETCH_CONCURRENCY`），
 * 不换读法 ⇒ 幂等判据（同 (`source_seal_id`, `ref_id`, `kind`) 已有行 ⇒ 零新增）**一字不改**。
 * **为什么不用 `where in` 一次取全**：`ops.readRows` 只吃等值条件；要跨印章批量取，
 * 得自己拼 `command.in` ＋ 一个「每章行数未知」的 `limit` —— CloudBase 单查询有行数硬顶，
 * 取到顶**无法区分「就这么多」与「被截断」**，而这是**判定类**读（缺一行 ⇒ 重复插条）。
 * 判定类读宁可多打几次查询，也不许拿可能被截断的结果下结论（P0-2 同一纪律），故按印章去重。
 *
 * 错误语义逐条对齐原实现：
 *   · 集合不存在 ⇒ 视作零行（幂等预查语义：尚无行 ＝ 尚无重复）；
 *   · 其它读失败 ⇒ 该印章记 `null`（**预查不可得**）＋ 告警，其目标**照旧零写**（不猜）。
 * @param {Array<string>} sealIds 印章键列表（重复项去重；空串丢弃）
 * @returns {Promise<Map<string, Array<object>|null>>} `sealId` ⇒ 已存关联行 / `null`（不可得）
 */
async function prefetchSealLinkRowsOf(sealIds) {
  const ops = opsOf()
  const unique = [...new Set((Array.isArray(sealIds) ? sealIds : []).map((id) => text(id)).filter((id) => id !== ''))]
  const table = new Map()
  for (let start = 0; start < unique.length; start += SEAL_LINK_PREFETCH_CONCURRENCY) {
    const chunk = unique.slice(start, start + SEAL_LINK_PREFETCH_CONCURRENCY)
    await Promise.all(
      chunk.map(async (sealId) => {
        try {
          const rows = await ops.readRows(ops.COLLECTIONS.sealLinks, { source_seal_id: sealId }, { limit: 500 })
          /* 存**副本**：同印章的多个目标共享这条数组，写成功后往里补一行「刚落」的记录
             （见 `ensureSealLinkOf`），原读回结果不被别人改。 */
          table.set(sealId, (Array.isArray(rows) ? rows : []).slice())
        } catch (error) {
          if (isCollectionNotExistError(error)) {
            /* 集合尚未创建 ⇒ 视作零行（幂等预查语义：尚无行 = 尚无重复）。 */
            table.set(sealId, [])
            return
          }
          log.warn('repairAuthorPersonId.linkPrefetch.failed', {
            message: `補條預查失敗（印章：${sealId}）`,
            sealId,
            errorMessage: text(error && error.message)
          })
          table.set(sealId, null)
        }
      })
    )
  }
  return table
}

/**
 * 印章级 `xiai_seal_links` 补条（**幂等**；行面 ＝ `importRelations` 七键 ＋
 * `id`/`source`/`unresolved`/`created_at` ＋ 标记键 `kind:'印人'`）。
 * 幂等判据 ＝ 同 (`source_seal_id`, `ref_id`, `kind='印人'`) 已有行 ⇒ 零新增。
 * 单条失败**不中断整批**（面行回填是主面；补条失败如实告警）。
 * @param {object} db DB 句柄
 * @param {object} target 已读回确认回填的目标（`sealId` / `personId` / `displayName`）
 * @param {string} at 时间戳（ISO）
 * @param {Map<string, Array<object>|null>} [prefetched] 循环外批量预取表（命中 ⇒ **零读**；
 *   记 `null` ⇒ 该印章预查不可得 ⇒ 照旧零写）
 */
async function ensureSealLinkOf(db, target, at, prefetched) {
  const ops = opsOf()
  if (target.sealId === '' || target.personId === '') return
  let existing = []
  if (prefetched instanceof Map && prefetched.has(target.sealId)) {
    /* **命中预查表 ⇒ 零读**（P1-5：N+1 已在循环外批量取，见 `prefetchSealLinkRowsOf`）。 */
    const rows = prefetched.get(target.sealId)
    if (!Array.isArray(rows)) return /* 预查不可得（已告警）⇒ 不写、不猜。 */
    existing = rows
  } else {
    try {
      existing = await ops.readRows(ops.COLLECTIONS.sealLinks, { source_seal_id: target.sealId }, { limit: 500 })
    } catch (error) {
      if (!isCollectionNotExistError(error)) {
        log.warn('repairAuthorPersonId.linkPrefetch.failed', {
          message: `補條預查失敗（印章：${target.sealId}）`,
          sealId: target.sealId,
          errorMessage: text(error && error.message)
        })
        return
      }
      /* 集合尚未创建 ⇒ 视作零行（幂等预查语义：尚无行 = 尚无重复）。 */
      existing = []
    }
  }
  const duplicate = existing.some(
    (row) => row && text(row.ref_id) === target.personId && text(row.kind) === authorMatch.SEAL_LINK_KIND
  )
  if (duplicate) return
  const id =
    authorMatch.SEAL_LINK_ID_PREFIX +
    ops
      .hash16(authorMatch.sealLinkIdInputOf(target.sealId, target.personId))
      .slice(0, authorMatch.SEAL_LINK_ID_HEX_LENGTH)
  const doc = authorMatch.sealLinkRowOf({
    sealId: target.sealId,
    personId: target.personId,
    refName: target.displayName,
    id,
    at
  })
  try {
    await ops.persist({ writes: [{ kind: 'set', collection: ops.COLLECTIONS.sealLinks, id, doc }] })
    /* **同印章后续目标要看见刚落的一行**（改前靠「下一条目标再读一次库」自然看见；
       改后共用预查数组 ⇒ 在这里补一条等价记录）。命中同一 (`sealId`, `personId`) 的
       后续目标 ⇒ 走上面 `duplicate` 早退、零重复写（幂等判据不变）。 */
    existing.push({ ref_id: target.personId, kind: authorMatch.SEAL_LINK_KIND })
  } catch (error) {
    log.warn('repairAuthorPersonId.link.failed', {
      message: `補條失敗（印章：${target.sealId}、印人：${target.personId}；不中斷整批）`,
      sealId: target.sealId,
      personId: target.personId,
      errorMessage: text(error && error.message)
    })
  }
}

/* ---------------------------------------------------------------------------
 * 导出（公开 op 表 ＋ 冻结键面；`index.js` 只做分流与按 op 收窄透传）
 * -------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
 * 人物卡片读面（公开 op `listPersonCards` / `getPersonCard`）：**CARD 优先 ＋ 快照降级**
 * ---------------------------------------------------------------------------
 * 口径：前端读人物（名录 / 详情 / 作者候选）**不依赖 `xiai_persons` 的属性字段** ——
 * 字 / 號 / 齋號 / 朝代 / 別號的**主存储是 CARD**（`card-api`，集合 `card_persons`），
 * 本地 `xiai_persons` 只承担**指针 ＋ 工作流**（提案 / 导入 / 审核）；CARD 之外的**降级源**
 * ＝ 只读快照集合 `xiai_person_snapshots`（`attrs` ＝ CARD 行的全量属性面，S4-A）。两个读 op 的顺序固定：
 *   ① **CARD 可用** ⇒ 直读 CARD（`getIndex` 瘦索引 / `getPerson` 全字段），**逐行收成封闭键面**；
 *   ② **CARD 不可用**（网络 / 超时 / 非 2xx / 未配密钥）⇒ 降级读 `xiai_person_snapshots` 并
 *      投影成**同一键面**，回包**追加 `source:'snapshot'`**（显式标记 ⇒ 前端可提示
 *      「快照 · 主庫暫不可用」）；
 *   ③ **快照也读不到**（集合不存在 / 空）⇒ **维持现状的空集 / 空属性**：名录回
 *      `rows: []` ＋ `source:'snapshot'`、单人回 `INVALID_VALUE`「該印人不存在」——
 *      **不报错、不抛**（集合不存在由 `OPTIONAL_READ_COLLECTIONS` 白名单兜成零行，
 *      见 `readAllPersonSnapshots`）；**云函数 `REASONS` 冻结表里没有 `NOT_FOUND`**（该字面值属客户端 /
 *      `xiai-admin-token` 面）⇒ 按规范口径落 `INVALID_VALUE`，**不新增第 14 个字面值**。
 *
 * 两条硬纪律：
 *   · **绝不用空数组冒充成功** —— 降级必带 `source`；**真存储故障**（非「集合不存在」）
 *     照旧上抛 ⇒ `index.js` 兜底 `STORAGE_UNAVAILABLE`（不是「0 行」）；
 *   · `count` **恒等于** `rows.length`（不采信上游的 `count`：两者分叉就是在撒谎）。
 *
 * 键面（冻结）：
 *   · `listPersonCards` 载荷封闭**恰 1 键** `{include_biehao?: boolean}`（非布尔 ⇒ `INVALID_VALUE`）；
 *     回包恰 4 键 `{ok, generated_at, count, rows}`；降级轮回**恰 5 键**（＋ `source`）；
 *     每行**基 12 键**（S4-C 去 `dynasty`；2026-12-03 补 `renowned_name`）、`include_biehao:true` 时**14 键**（＋ `biehao_text` / `zhaihao_alts`）。
 *   · `getPersonCard` 载荷封闭**恰 1 键** `{person_id}`（非空字符串、≤ 32 字）；
 *     回包恰 2 键 `{ok, person}`；降级轮回**恰 3 键**（＋ `source`）。
 *     `person` 面：CARD 可用 ⇒ **上游全字段原样**；降级 ⇒ 快照 `attrs`（＝ CARD 行属性面）
 *     ＋ `person_id`（**同形**：两条路都是 CARD 行面，不另写第二套映射）。
 * ------------------------------------------------------------------------ */

/** 回包 `source` 字面值：CARD 不可用、只读快照顶上。 */
const PERSON_CARD_SOURCE_SNAPSHOT = 'snapshot'

/** `listPersonCards` 载荷封闭键面（**恰 1 键**）。 */
const LIST_PERSON_CARDS_ALLOWED_KEYS = Object.freeze(['include_biehao'])
/** `listPersonCards` **CARD 路**成功回包键面（**恰 4 键**，顺序即回包顺序）。 */
const LIST_PERSON_CARDS_SUCCESS_KEYS = Object.freeze(['ok', 'generated_at', 'count', 'rows'])
/** 降级轮回**追加**的键（存在性驱动 ⇒ 降级轮恰 5 键、CARD 路仍恰 4 键）。 */
const PERSON_CARD_SOURCE_KEY = 'source'

/** `getPersonCard` 载荷封闭键面（**恰 1 键**）。 */
const GET_PERSON_CARD_ALLOWED_KEYS = Object.freeze(['person_id'])
/** `getPersonCard` **CARD 路**成功回包键面（**恰 2 键**）。 */
const GET_PERSON_CARD_SUCCESS_KEYS = Object.freeze(['ok', 'person'])

/** `person_id` 长度上界（九位数字 / `PR…` 皆远小于此；越界 ⇒ `INVALID_VALUE`，零读）。 */
const PERSON_CARD_MAX_ID_LENGTH = 32

/** 索引行的基键面 / 別號追加键面（**真源在 `lib/cardApi.js`**，此处只做转发 ⇒ 不建第二套）。 */
const PERSON_CARD_ROW_KEYS = cardApi.CARD_INDEX_ROW_KEYS
const PERSON_CARD_BIEHAO_KEYS = cardApi.CARD_INDEX_BIEHAO_KEYS

/** CARD `person_id` 形态（九位数字串）—— 与 `cardApi` 的 `validPersonId` 同尺。 */
const CARD_PERSON_ID_PATTERN = /^\d{1,9}$/

/** 是否 CARD 主库编号（九位数字；`PR…` / 其它本地编号 ⇒ 假）。 */
function isCardPersonId(value) {
  return CARD_PERSON_ID_PATTERN.test(text(value))
}

/** 多行文本 ⇒ 字符串数组（CARD 的 `biehao_text` 形态：一行一个別號）。 */
function multilineTextsOf(value) {
  return text(value)
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/** 字符串数组归一（缺键 / 非数组 ⇒ `[]`；逐项 trim、空值丢弃）。 */
function textsOfValue(value) {
  return Array.isArray(value)
    ? value.map((item) => text(item)).filter((item) => item !== '')
    : []
}

/**
 * **只读快照行（`xiai_person_snapshots`）⇒ CARD 索引同形行**（12 键；`includeBiehao` 时 14 键）。
 *
 * 快照行形态（`scripts/snapshot-persons.mjs` 落的，**只读、本函数零写**）：
 *   `{_id: <CARD 九位 person_id>, person_id, attrs: {…CARD 行全量属性面…}, captured_at, source:'card'}`
 * ⇒ `attrs` 里**没有** `person_id`（落快照时已摘掉）⇒ `person_id` 由**行上**取（`person_id` → `_id`）；
 * 其余键全从 `attrs` 取，末了统一经 `cardApi.cardIndexRowOf` 收成**与 CARD 路逐键同形**的封闭键面
 * （缺键补 `''` / `[]` / 年份 `0`、多出的键丢弃 ⇒ 降级路与主路**没有第二把尺**）。
 *
 * **S4-A 改源**：本函数不再读 `xiai_persons` 的属性键（本地行 S4 后只剩 11 个指针键，
 * 属性已收回 ⇒ 拿它当属性源只会得到空字）；`xiai_persons` 只在**编号映射**（`PR…` → `card_id`）处还被读。
 * @param {object} row 快照行（`attrs` 缺 / 非物件 ⇒ 视作空属性面，**不抛**）
 * @param {boolean} includeBiehao 是否带別號两键
 * @returns {object} 12 或 14 键的行（**与 CARD 路逐键同形**；`attrs` 残留的 `dynasty` 一律剔）
 */
function localPersonIndexRowOf(row, includeBiehao) {
  const src = row && typeof row === 'object' ? row : {}
  const attrs = src.attrs && typeof src.attrs === 'object' && !Array.isArray(src.attrs) ? src.attrs : {}
  return cardApi.cardIndexRowOf(
    Object.assign({}, attrs, { person_id: text(src.person_id) || text(src._id) }),
    includeBiehao
  )
}

/**
 * **读全量快照行**（`_id` 升序分页；**有界** `PERSON_SCAN_CAP`；**只读、零写**）。
 *
 * 「快照读不到 ⇒ 维持现状的空集 / 空属性、**不报错不抛**」的落点：
 *   · **集合不存在** ⇒ `readOrderedWindow` 抛 `DATABASE_COLLECTION_NOT_EXIST` ⇒ 本函数**兜成 `[]`**
 *     （判据单点 `lib/config.js::isCollectionNotExistError`；该错误在生产里就是「快照还没建」）；
 *   · **集合为空** ⇒ 自然回 `[]`；
 *   · **其余真存储故障**（ETIMEDOUT / 权限 / 5xx）**照旧上抛** ⇒ `index.js` 转
 *     `STORAGE_UNAVAILABLE`（**不把真故障伪装成「0 行」**）。
 * @param {object} db DB 句柄
 * @returns {Promise<Array<object>>} 快照行（读不到 ⇒ `[]`）
 */
async function readAllPersonSnapshots(db) {
  const ops = opsOf()
  try {
    const rows = []
    let after = ''
    while (rows.length < PERSON_SCAN_CAP) {
      const want = Math.min(PERSON_PAGE_SIZE, PERSON_SCAN_CAP - rows.length)
      const page = await readOrderedWindow(db, ops.COLLECTIONS.personSnapshots, {
        match: {},
        idField: '_id',
        after,
        limit: want
      })
      if (page.length === 0) break
      for (const row of page) rows.push(row)
      const last = text(page[page.length - 1] && page[page.length - 1]._id)
      if (last === '' || last === after) break
      after = last
      if (page.length < want) break
    }
    return rows
  } catch (error) {
    if (isCollectionNotExistError(error)) return []
    throw error
  }
}

/** 快照全量索引行（**只读**；行面归一在 `localPersonIndexRowOf` 内完成）。 */
async function snapshotPersonIndexRows(db, includeBiehao) {
  const rows = await readAllPersonSnapshots(db)
  return rows.map((row) => localPersonIndexRowOf(row, includeBiehao)).filter((row) => row.person_id !== '')
}

/** 按 CARD 编号读**单条快照行**（`_id` ＝ 九位 `person_id`；读不到 ⇒ `null`，**不抛**）。 */
async function readPersonSnapshotOf(db, personId) {
  const ops = opsOf()
  const id = text(personId)
  if (id === '') return null
  try {
    const rows = await ops.readRows(ops.COLLECTIONS.personSnapshots, { _id: id }, { limit: 1 })
    return rows.length > 0 && rows[0] && typeof rows[0] === 'object' ? rows[0] : null
  } catch (error) {
    if (isCollectionNotExistError(error)) return null
    throw error
  }
}

/**
 * **快照行 ⇒ 单人全字段面**（`getPersonCard` 降级用）。
 *
 * `attrs` 就是** CARD 行的全量属性面**（落快照时只摘掉 `_id` / `person_id`）⇒ 直接铺开 ＋ 补
 * `person_id`（由行上取）即得**与 CARD 路同形**的 `person`（CARD 路回「上游全字段原样」，
 * 降级路回「同一行的快照副本」—— **不另写第二套字段映射**）。
 * `attrs` 缺 / 非物件 ⇒ 视作空属性面（回只有 `person_id` 的行；**不抛**）。
 * @param {object} row 快照行
 * @returns {object} 单人全字段面
 */
function localPersonCardOf(row) {
  const src = row && typeof row === 'object' ? row : {}
  const attrs = src.attrs && typeof src.attrs === 'object' && !Array.isArray(src.attrs) ? src.attrs : {}
  const person = Object.assign({}, attrs)
  person.person_id = text(src.person_id) || text(src._id)
  return person
}

/**
 * 按本地编号（`PR…` / `id` / `_id` / `code`）读 `xiai_persons` 行（**只读**，三形态逐次试）。
 *
 * **S4-A 口径**：`xiai_persons` 只剩 **11 个指针键**（`card_id` / `code` / 溯源 …）⇒ 本函数
 * **只用于编号映射**（`PR…` → CARD 九位 `card_id`，见 `cardIdOfLocalPerson` / `getPersonCard`），
 * **不再**作为属性降级源（属性降级源 ＝ `xiai_person_snapshots`）。
 * @returns {Promise<object|null>}
 */
async function readLocalPersonOf(db, localId) {
  const ops = opsOf()
  const id = text(localId)
  if (id === '') return null
  const attempts = [{ id }, { _id: id }, { code: id }, { card_id: id }]
  for (const match of attempts) {
    const rows = await ops.readRows(ops.COLLECTIONS.persons, match, { limit: 1 })
    if (rows.length > 0) return rows[0]
  }
  return null
}

/**
 * 本地编号 ⇒ CARD `person_id`（经本地行的 `card_id`；无本地行 / 无 `card_id` ⇒ 空串）。
 * 用途：把**旧形态**的 `author_person_id`（`PR…`）与 CARD 编号对齐（`is_current` 判据）。
 * @returns {Promise<string>}
 */
async function cardIdOfLocalPerson(db, localId) {
  const id = text(localId)
  if (id === '' || isCardPersonId(id)) return isCardPersonId(id) ? id : ''
  const row = await readLocalPersonOf(db, id)
  return text(row && row.card_id)
}

/**
 * **公开只读 op `listPersonCards`（匿名可调｜零写）** —— 人名词录的**一屏索引**。
 *
 * 载荷封闭恰 1 键 `{include_biehao?}`（非布尔 ⇒ `INVALID_VALUE`，零读）。
 * 回包：CARD 路恰 4 键 `{ok, generated_at, count, rows}`；降级路恰 5 键（＋`source`）。
 * 行面：基 12 键（`PERSON_CARD_ROW_KEYS`）；`include_biehao:true` 再带
 * `biehao_text` / `zhaihao_alts`（CARD 侧別號最占体积 ⇒ 按需取；名录首屏不带、搜索面才带）。
 * @param {object} [payload] 封闭 1 键
 * @returns {Promise<object>} 见上（失败恰 3 键 `{ok:false, reason, message}`）
 */
async function listPersonCards(payload) {
  const ops = opsOf()
  /* **整份载荷可省缺**（`payload` 缺席 ＝ 名录首屏、不带別號——本 op 唯一的载荷键
     `include_biehao` 是 opt-in）。`undefined` / `null` 先归成空载荷 `{}` **再**跑键面门
     —— 与同文件既有零参读面同一惯例（`payloadShapeDenial` 对缺省载荷不拦）。
     **只放行「缺席」这一形态**，其余门一个字不松：未知键 / 身份类键 ⇒ `INVALID_FIELD`
     （`pointsPayloadDenial` 同一条文案）、非物件载荷（数组 / 字符串 / 数字 …）⇒ 同族形态拒、
     `include_biehao` 非布尔 ⇒ `INVALID_VALUE`（判定仍**早于任何读**）。 */
  const input = payload === undefined || payload === null ? {} : payload
  const denial = ops.pointsPayloadDenial(input, LIST_PERSON_CARDS_ALLOWED_KEYS)
  if (denial) return denial
  const hasBiehaoKey = Object.prototype.hasOwnProperty.call(input, 'include_biehao')
  if (hasBiehaoKey && typeof input.include_biehao !== 'boolean') {
    return deny(REASONS.INVALID_VALUE, '欄位 include_biehao 必須是布林值（true / false）；本次零讀取。')
  }
  const includeBiehao = input.include_biehao === true
  const index = await cardApi.cardGetIndex({ includeBiehao })
  if (index.ok) {
    return { ok: true, generated_at: index.generated_at, count: index.rows.length, rows: index.rows }
  }
  /* 降级：CARD 不可用 ⇒ **只读快照** `xiai_person_snapshots`（**同一键面**；显式 `source` 标记，
     绝不冒充 CARD 结果）。快照读不到（集合不存在 / 空）⇒ `rows: []`、`source` 仍在位 —— **不抛**。 */
  const rows = await snapshotPersonIndexRows(dbOf(), includeBiehao)
  return {
    ok: true,
    generated_at: new Date().toISOString(),
    count: rows.length,
    rows,
    [PERSON_CARD_SOURCE_KEY]: PERSON_CARD_SOURCE_SNAPSHOT
  }
}

/**
 * **公开只读 op `getPersonCard`（匿名可调｜零写）** —— 单人全字段读面。
 *
 * 载荷封闭恰 1 键 `{person_id}`：**九位数字** ⇒ 直接作 CARD `person_id`；
 * **本地编号（`PR…`）** ⇒ 先经本地 `xiai_persons.card_id` 映射再读 CARD。
 * 回包：CARD 路恰 2 键 `{ok, person}`；降级路恰 3 键（＋`source`）；不存在 ⇒
 * `INVALID_VALUE`（云函数 `REASONS` 无 `NOT_FOUND`，见本节头注）。
 * @param {object} [payload] 封闭 1 键
 * @returns {Promise<object>}
 */
async function getPersonCard(payload) {
  const ops = opsOf()
  const denial = ops.pointsPayloadDenial(payload, GET_PERSON_CARD_ALLOWED_KEYS)
  if (denial) return denial
  const rawId = text(payload && payload.person_id)
  if (rawId === '') {
    return deny(REASONS.MISSING_REQUIRED, '缺少必要的載荷欄位（person_id）；本次零讀取。')
  }
  if (rawId.length > PERSON_CARD_MAX_ID_LENGTH) {
    return deny(REASONS.INVALID_VALUE, '欄位 person_id 形態不合法；本次零讀取。')
  }
  const db = dbOf()
  let localRow = null
  let cardId = isCardPersonId(rawId) ? rawId : ''
  if (cardId === '') {
    localRow = await readLocalPersonOf(db, rawId)
    cardId = text(localRow && localRow.card_id)
    if (cardId === '') {
      return deny(REASONS.INVALID_VALUE, `該印人不存在（編號：${rawId}）；本次零讀取。`)
    }
  }
  const got = await readCardPersonOf(cardId)
  if (got.ok) return { ok: true, person: got.person }
  /* CARD 不可用 **或** CARD 侧已无此人 ⇒ 降级**只读快照** `xiai_person_snapshots`
     （先按传入编号、再按映射出的 `card_id` 找快照行）。**快照也读不到**（集合不存在 / 空）
     ⇒ 维持现状的「該印人不存在」`INVALID_VALUE` —— **不报错、不抛**（集合不存在已在
     `readPersonSnapshotOf` 兜成 `null`）。 */
  const snapshot =
    (await readPersonSnapshotOf(db, rawId)) || (await readPersonSnapshotOf(db, cardId))
  if (snapshot) {
    return { ok: true, person: localPersonCardOf(snapshot), [PERSON_CARD_SOURCE_KEY]: PERSON_CARD_SOURCE_SNAPSHOT }
  }
  return deny(REASONS.INVALID_VALUE, `該印人不存在（編號：${rawId}）；本次零讀取。`)
}

/**
 * **单人读的降级安全壳**：`cardApi.cardGetPerson` 在「哨兵已设 ＋ 未注入假传输」时会**抛错**
 * （写面靠那个抛错暴露漏注入）。读面有本地回落 ⇒ 这里把抛错收成结构化失败
 * （`UPSTREAM_ERROR`，**零请求**），由 `getPersonCard` 决定降级；写路径仍直接调
 * `cardApi.cardGetPerson`（不吞抛错）。
 * @param {string} cardId CARD `person_id`
 * @returns {Promise<{ok:true, person:object}|{ok:false, code:string}>}
 */
async function readCardPersonOf(cardId) {
  try {
    return await cardApi.cardGetPerson(cardId)
  } catch (error) {
    return { ok: false, code: 'UPSTREAM_ERROR' }
  }
}

/**
 * **匹配面候选源（两个 op 共用）**：CARD 索引（`includeBiehao:true`）优先；CARD 不可用
 * ⇒ **只读快照** `xiai_person_snapshots`。两条路都归一到 `lib/authorMatch.js` 认的行形状
 * （`id` / `family_name` / `given_name` / `courtesy_names` / `art_names` / `alias_names`），
 * ⇒ 四道匹配、分数面、阈值**一个字不改**（本函数只换数据来源）。
 *
 * 字段落桶（**只换来源、不改分数**）：
 *   · `name`       ⇐ `name`（`姓＋名` 亦由 `family_name` / `given_name` 自然拼出）
 *   · `courtesy`(80) ⇐ `courtesy_name`
 *   · `art`(70)      ⇐ `art_name` ＋ `zhaihao` ＋ `zhaihao_alts`（齋號是號的一支）
 *   · `alias`(90)    ⇐ `biehao_text`（一行一个別號）
 * @param {object} db DB 句柄（仅降级路用）
 * @returns {Promise<{rows:Array<object>, source:string}>} `source` ∈ `card` / `snapshot`
 */
async function personMatchSourceOf(db) {
  const index = await cardApi.cardGetIndex({ includeBiehao: true })
  if (index.ok) return { rows: index.rows.map((row) => personMatchRowOfIndex(row)), source: 'card' }
  const local = await snapshotPersonIndexRows(db, true)
  return { rows: local.map((row) => personMatchRowOfIndex(row)), source: PERSON_CARD_SOURCE_SNAPSHOT }
}

/** CARD 索引同形行 ⇒ `authorMatch` 认的行（四个值数组 ＋ `id` / `dynasty`）。 */
function personMatchRowOfIndex(row) {
  const src = row && typeof row === 'object' ? row : {}
  return {
    id: text(src.person_id),
    family_name: text(src.family_name),
    given_name: text(src.given_name),
    courtesy_names: [text(src.courtesy_name)].filter((item) => item !== ''),
    art_names: [text(src.art_name), text(src.zhaihao)]
      .concat(textsOfValue(src.zhaihao_alts))
      .filter((item) => item !== ''),
    alias_names: multilineTextsOf(src.biehao_text),
    dynasty: text(src.dynasty)
  }
}

/**
 * **库存总量读面**（首页「璽印匯類」页头三计数用）。
 *
 * 契约（逐条）：
 *   · 载荷**封闭**：不接受任何参数；非空对象 ⇒ `INVALID_VALUE` ＋ **零读**；
 *   · 回包**恰 4 键** `{ok, seals, faces, images}`，三值均为非负整数（读失败不可得时**不伪造**，
 *     由信封层回 `STORAGE_UNAVAILABLE`）；
 *   · **只读**：只发 `count()`，恒零写；三个 `count()` 彼此无因果依赖 ⇒ 并行取。
 *   · 口径＝**库存储量**（集合总行数），与列表页「共 N 枚」（`listSealCards.total`，只算有面章）
 *     **不是同一把尺**，故两处数字允许不同 —— 页头这一行明示「庫存」语义。
 */
async function catalogStats(payload) {
  if (payload !== undefined && payload !== null) {
    if (typeof payload !== 'object' || Object.keys(payload).length > 0) {
      return deny(REASONS.INVALID_VALUE, '此操作不接受任何參數；本次零讀取。')
    }
  }
  const db = dbOf()
  const ops = opsOf()
  const [seals, faces, images] = await Promise.all([
    countRows(db, ops.COLLECTIONS.seals),
    countRows(db, ops.COLLECTIONS.faces),
    countRows(db, ops.COLLECTIONS.images)
  ])
  const num = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : 0)
  return { ok: true, seals: num(seals), faces: num(faces), images: num(images) }
}

/* ---------------------------------------------------------------------------
 * 公开读 op：`catalogStatsExtra`（页头统计行增量计数；`PUBLIC_OPS` 第 9 成员）
 * ---------------------------------------------------------------------------
 * 契约（§3.110.12，逐条）：
 *   · 载荷**封闭**：不接受任何参数；非空对象 ⇒ `INVALID_VALUE` ＋ **零读**
 *     （判定早于一切 `count` / `read` 调用，与 `catalogStats` 同门同形）；
 *   · 回包**恰 3 键** `{ok, edges, works}`；两值为**非负整数或 `null`**
 *     （`null` ＝ 该计数不可得，**不得以 0 冒充**）；
 *   · `edges` ＝ **非主印面的面行数（只计带影像者）**（新口径终审）：
 *     ① 按印章键（`faceSealKeyOf` ＝ `sealId` → `stamp_id` → `seal_id`）逐章聚合 FACE 行；
 *     ② 每章取**恰一枚主面**（复用唯一单点 `primaryFaceOf`：`is_primary === true`、
 *        多枚标记取 `face_no` 最小；**该章无此标记 ⇒ `face_no` 最小的 FACE 行**）；
 *     ③ 其余 FACE 行即 side face，**只计带影像者**（`face_image_id` 非空 **或**
 *        `edge_image_ids[]` 非空）；无印章键的面行无法归属任一章 ⇒ 不计（不猜）；
 *     **旧口径作废，依据 §3.110 追加注**：旧口径 `count(xiai_faces, {kind:'EDGE'})`
 *     在 v1.113 迁移把 EDGE 全并进 FACE 后恒回 0（线上实测 `{ok:true,edges:0,works:400}`、
 *     页面显【邊款 0 面】）⇒ 本实现**零残留旧路**（注释亦不以其作数值依据）；
 *   · `works` ＝ **有作者归属的印章数（去重印章、不是面行数）**：投影印章键 ＋
 *     `author_person_id`，作者非空者入集合去重计数；
 *   · **两数共用同一次窗口扫描**（单点 `scanCatalogStatsCounts`：`edges` 按章聚合、
 *     `works` 入 `Set` 去重，一次扫窗同时出两数、**零第二次读**）；**窗口常量冻结**
 *     ＝ 每窗 1000 行、至多 20 窗（常量名与字面值一字未改）；
 *     **窗口未耗尽（末窗仍满窗）⇒ `edges` 与 `works` 同为 `null`**（禁止低估上屏、
 *     禁止拿面行数或 `xiai_seal_links` 行数冒充）；
 *   · **恒零写**（含审计面）；失败由信封层 `index.js::handlePublic` 回
 *     `STORAGE_UNAVAILABLE`（内部故障不伪装其它 `reason`）；匿名可调。
 *     `catalogStats`（恰 4 键）一字未改。
 * ------------------------------------------------------------------------ */

/** 窗口扫描的**每窗行数**（冻结值；不得漂移 —— spec §3.110.11；`edges` / `works` 共用）。 */
const CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE = 1000

/** 窗口扫描的**至多窗数**（冻结值；不得漂移 —— spec §3.110.11；`edges` / `works` 共用）。 */
const CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS = 20

/** 面行是否**带影像**（`face_image_id` 非空 **或** `edge_image_ids[]` 非空；`text()` 归一、滤空）。 */
function faceRowHasImageOf(row) {
  if (text(row && row.face_image_id) !== '') return true
  const ids = Array.isArray(row && row.edge_image_ids) ? row.edge_image_ids : []
  for (const item of ids) {
    if (text(item) !== '') return true
  }
  return false
}

/**
 * `edges` 口径纯函数：逐章聚合的 FACE 行 ⇒ **非主印面且带影像**的面行数。
 * 主面判据复用唯一单点 `primaryFaceOf`（**零第二套**）；主面即同一行对象 ⇒ 恒等比较排除。
 * @param {Map<string, Array<object>>} chapters 印章键 → 该章 FACE 行（窗口序）
 * @returns {number}
 */
function countSideFacesWithImageOf(chapters) {
  let count = 0
  for (const rows of chapters.values()) {
    const primary = primaryFaceOf(rows)
    if (!primary) continue /* 防御：只喂 FACE 行 ⇒ 不会空；空 ⇒ 不计（不猜）。 */
    for (const row of rows) {
      if (row === primary) continue /* 每章恰一枚主面 ⇒ 其余行即 side face。 */
      if (faceRowHasImageOf(row)) count += 1 /* 只计带影像者（无影像 side face 不计）。 */
    }
  }
  return count
}

/**
 * **`edges` ＋ `works` 共用的窗口扫描单点**（一次扫窗同时出两数、零第二次读）：
 * 经 `lib/ops.js::readAscendingWindowOf`（`_id` 升序 ＋ 严格大于游标 ＋ 等值 match 的既有
 * 窗口读能力，**不自建第二套**）按窗扫 `xiai_faces` 中 `kind:'FACE'` 的行；
 * `works` 侧投影印章键 ＋ `author_person_id` 入 `Set` 去重，`edges` 侧按印章键聚合进 `Map`
 * （扫尽后再逐章定主面、计 side face —— 主面判定必须等该章全部行到齐，故先聚合后计）。
 * @returns {Promise<{edges:number, works:number}|null>} 两数；**窗口未耗尽 ⇒ `null`（两值同不可得）**
 */
async function scanCatalogStatsCounts() {
  const ops = opsOf()
  const seen = new Set()
  const chapters = new Map()
  const tally = () => ({ edges: countSideFacesWithImageOf(chapters), works: seen.size })
  let after = ''
  for (let index = 0; index < CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS; index += 1) {
    const rows = await ops.readAscendingWindowOf(
      ops.COLLECTIONS.faces,
      { kind: 'FACE' },
      after,
      CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE
    )
    const list = Array.isArray(rows) ? rows : []
    if (list.length === 0) return tally() /* 空窗 ⇒ 已扫尽。 */
    for (const row of list) {
      const sealKey = faceSealKeyOf(row)
      const author = text(row && row.author_person_id)
      if (author !== '' && sealKey !== '') seen.add(sealKey) /* 作者非空才计入；按印章键去重。 */
      if (sealKey === '') continue /* 无印章键 ⇒ 无法归属任一章 / 无法归属作者，不计（不猜）。 */
      const bucket = chapters.get(sealKey)
      if (bucket) bucket.push(row)
      else chapters.set(sealKey, [row])
    }
    if (list.length < CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE) return tally() /* 末窗不满 ⇒ 已扫尽。 */
    const last = list[list.length - 1]
    after = text(last && last._id)
    /* 末窗仍满窗（可能还有行没扫到）⇒ 两计数皆**不可得**：返回 `null`，绝不回部分计数。 */
    if (after === '' || index === CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS - 1) return null
  }
  return null
}

/**
 * **页头统计行增量计数**（`catalogStatsExtra`｜首页【邊款 N 面】＋ `/persons`【作品 N 枚】）。
 * `edges` / `works` **共用同一次窗口扫描**（单点 `scanCatalogStatsCounts`；恒零写）。
 * @param {object} payload 载荷（**封闭**：非空对象 ⇒ `INVALID_VALUE` ＋ 零读）
 * @returns {Promise<{ok:true, edges:number|null, works:number|null}|
 *                   {ok:false, reason:string, message:string}>}
 */
async function catalogStatsExtra(payload) {
  if (payload !== undefined && payload !== null) {
    if (typeof payload !== 'object' || Object.keys(payload).length > 0) {
      return deny(REASONS.INVALID_VALUE, '此操作不接受任何參數；本次零讀取。')
    }
  }
  /* 一次扫描同时出两数（原「两计数并行」语义由单扫描承担：同批同源、零第二次读）。 */
  const scan = await scanCatalogStatsCounts()
  const num = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : 0)
  /* 窗口未耗尽 ⇒ **两值皆 `null`**（原样透出，**不得折成 0**）。 */
  if (scan === null) return { ok: true, edges: null, works: null }
  return { ok: true, edges: num(scan.edges), works: num(scan.works) }
}

/**
 * **公开读「印章封面表」（`listSealCovers`｜2026-11-17 卡片矩陣單，本表第 6 成员）**
 * —— 薄委派：业务逻辑单点、载荷封闭键面与 `thumb_key` 派生都在 `lib/books.js::listSealCovers`
 * （本处零第二套逻辑；`require` **延迟**以打破加载环 —— `lib/books.js` 亦在调用期
 * `require('./sealCards.js')` 取 `primaryFaceOf` / `thumbKeyOfDigest`，两侧都延迟 ⇒ 加载期无环）。
 * 恒**零写入**；载荷 `{stamp_ids:[≤200]}` → `{ok:true, rows:[{stamp_id, thumb_key}]}`。
 * @param {object} payload `{stamp_ids: string[]}`
 */
async function listSealCovers(payload) {
  const { listSealCovers: runListSealCovers } = require('./books.js')
  return runListSealCovers(payload)
}

/* ---------------------------------------------------------------------------
 * 公开读 op：`listSealImages`（搜索结果页影像瀑布流；`PUBLIC_OPS` 第 7 成员）
 * ---------------------------------------------------------------------------
 * 载荷封闭**恰 7 键**、**与 `listSealCards` 同名同义** —— 键面门直接复用同一张
 * `LIST_SEAL_CARDS_ALLOWED_KEYS`（**不另立第二张**），`limit` / 四维筛选 / `q` 三段判定走
 * 同一组单点函数（`limitFieldOf` / `filterFieldsOf` / `queryFieldOf`）⇒ **拒绝语义不写第二套**；
 * 两 op 只差 `limit` 缺省 **60**、上界 **96**（卡片是 48 / 60）。
 *
 * 回包**恰 5 键** `{ok, rows, next_cursor, has_more, total}`（顺序即上列；
 * **降级轮回同一张表**、**不加 `message` 键**）；`rows` 元素**恰 13 键**
 * （`LIST_SEAL_IMAGES_ROW_KEYS`，顺序冻结）。
 *   · `total` ＝ **命中印章数**（复用 `countRows` 同一把尺：四维 ＋ `q` ＋
 *     `face_count >= 1`；面维度筛选仍只管 `rows` / `has_more`）—— **不是影像总张数**；
 *   · `thumb_key` / `display_key` 复用唯一派生处 `coverKeysOf`、`width` / `height` 复用
 *     `dimensionOf`（未知 ⇒ `null`，不假装 0）；`face_id` / `face_kind` 由**引用该影像的面行**
 *     给（FACE / EDGE），**不被任何面引用的整枚章图两键皆空串**。
 *
 * 过滤（**整条不出**，不置空、不降级）：`visibility === 'hidden'`（读面闸门单点
 * `ops.imageRowVisibilityOf`）；`storage !== 'server'`（bundled 占位行 ⇒ 桶里没有这个对象）；
 * 印章侧 `face_count >= 1`（`faceCountMatchOf`，与卡片模式**同一处、同一尺**）。
 * **恒零写、匿名可调**（落 `PUBLIC_OPS`）。
 *
 * 分页（**不透明游标**；解不开 / 缺字段 ⇒ `INVALID_VALUE` **且零读**）：
 *   · 游标 ＝ base64(JSON `{seal_id, image_id}`)：`seal_id` ＝ 上一枚印章的 `_id`；
 *     `image_id` **非空** ⇒ 从**该章**续取、只发**严格大于**该影像的后续影像；
 *     `image_id` **空串** ⇒ 该章已出完，从 `seal_id` **之后**的下一章起；
 *   · 单页 ＝ 印章按 `_id` 升序**开窗一次读若干枚命中印章** → 逐章展开其**可见**影像，
 *     凑满 `limit` 张即停；末章没出完 ⇒ 游标记该章 id ＋ 最后一张影像 id；
 *     窗口印章全部出完而命中集还有章 ⇒ 游标记窗口末章 id ＋ 影像位空串；
 *   · `has_more` ＝ 本轮之后仍有**剩余影像**（候选 > `limit`）**或剩余命中印章**
 *     （窗口未见底）—— 不靠客户端推算，也**绝不谎报「已到底」**。
 *
 * **失败面**：DB 不可用 / 未配置 ⇒ 回**恰 5 键**
 * `{ok:false, rows:[], next_cursor:'', has_more:false, total:0}`
 * （**不抛异常、不加 `message` 键**）⇒ 前端据此上屏固定降级提示。
 * ------------------------------------------------------------------------ */

/** `listSealImages` 载荷 `limit` 缺省值 / 上界（键面与四维 / `q` 与 `listSealCards` 共用）。 */
const LIST_SEAL_IMAGES_DEFAULT_LIMIT = 60
const LIST_SEAL_IMAGES_MAX_LIMIT = 96

/** 成功回包与降级回包**共用**的 5 键表（顺序即回包顺序）。 */
const LIST_SEAL_IMAGES_SUCCESS_KEYS=Object.freeze([
  'ok',
  'rows',
  'next_cursor',
  'has_more',
  'total'
])

/** 影像行 DTO 封闭键面（**恰 13 键**，顺序即回包顺序）。 */
const LIST_SEAL_IMAGES_ROW_KEYS=Object.freeze([
  'image_id',
  'stamp_id',
  'seal_name',
  'dynasty',
  'category',
  'face_id',
  'face_kind',
  'width',
  'height',
  'image_sha256',
  'image_mime',
  'thumb_key',
  'display_key'
])

/** `cursor` 非空时的长度上界（合法游标 ≈ 100 字符；越界 ⇒ `INVALID_VALUE`，零读）。 */
const LIST_SEAL_IMAGES_MAX_CURSOR_LENGTH = 512

/** 单页印章窗口（`_id` 升序一次读若干枚命中印章；**上限固定**，绝不循环到全表）。 */
const LIST_SEAL_IMAGES_SEAL_WINDOW_MAX = 120
/** 窗口补读轮数（窗口内影像不足时再读一轮；与 `CARD_SEAL_WINDOW_ROUNDS` 同法）。 */
const LIST_SEAL_IMAGES_SEAL_WINDOW_ROUNDS = 2

/**
 * 影像行读取键面 ＝ 既有 `CARD_IMAGE_PROJECTION_KEYS` ＋ 本 op 多读的归属键 `stamp_id`
 * （**不建第二套投影**：摘要 / 容器 / 像素 / `storage` / `storage_key` / `visibility`
 * 逐字沿用卡片那一张，只补「按章取图」必需的归属键）。
 */
const LIST_SEAL_IMAGES_IMAGE_KEYS=Object.freeze([...CARD_IMAGE_PROJECTION_KEYS, 'stamp_id'])

/**
 * 影像行 ⇒ 行键（`id` → `_id`；与 `sortedWindowOf` 的取键序**同尺**）。
 */
function imageKeyOf(row) {
  if (!row || typeof row !== 'object') return ''
  return text(row.id) || text(row._id)
}

/**
 * 单章影像窗口（**唯一按章取图的读点**）：`stamp_id` 等值 ＋ `id` 升序 ＋ `after` 游标。
 *   · 主路（`db.command` 在场）交 DB：`where({stamp_id, id > after}) → orderBy('id','asc')
 *     → limit`（生产侧先排序后截断）；
 *   · 退路（注入式假体无 `command`）：`readOrderedWindow` 的退路**不判 match** ⇒ 本函数
 *     自己收口（有界读回 → 按 `stamp_id` 过滤 → 同一 `sortedWindowOf` 同尺切窗），
 *     **不改变语义**（与本文件别处「退路读不判 match ⇒ 再判一次」同一纪律）。
 * 返回前按 `LIST_SEAL_IMAGES_IMAGE_KEYS` 收窄（P2-9：`bytes` / 容器事实字段不进内存）。
 * @param {object} db DB 句柄
 * @param {string} sealKey 该章业务键（`stamp_id`）
 * @param {string} after 起点（**严格大于**；空串＝该章第一张）
 * @param {number} limit 本章还要几张（含 `has_more` 的 lookahead 位）
 */
async function readSealImageWindow(db, sealKey, after, limit) {
  const ops = opsOf()
  const want = Math.max(1, Math.floor(Number(limit) || 1))
  let rows
  if (commandOf(db)) {
    rows = await readOrderedWindow(db, ops.COLLECTIONS.images, {
      match: { stamp_id: sealKey },
      idField: 'id',
      after,
      limit: want
    })
  } else {
    const all = await readAllBounded(db, ops.COLLECTIONS.images, CARD_FALLBACK_SCAN_CAP)
    rows = sortedWindowOf(
      all.filter((doc) => doc && text(doc.stamp_id) === sealKey),
      'id',
      after,
      want,
      null
    )
  }
  /* 逐行复判 `stamp_id`（主路已在 DB 侧判过，重复判零成本、零语义差）。 */
  return projectRowsOf(
    rows.filter((doc) => doc && text(doc.stamp_id) === sealKey),
    LIST_SEAL_IMAGES_IMAGE_KEYS
  )
}

/**
 * 游标编码（**不透明字符串** ＝ base64(JSON `{seal_id, image_id}`)）。
 * `seal_id` ＝ 已出到的印章 `_id`；`image_id` ＝ 该章已出到的最后一张影像 id
 * （**空串 ＝ 该章已出完**，下一章起）。
 * @param {string} sealId 印章 `_id`
 * @param {string} imageId 影像行 id（可空串）
 * @returns {string}
 */
function encodeSealImagesCursor(sealId, imageId) {
  const json = JSON.stringify({ seal_id: sealId, image_id: imageId })
  return Buffer.from(json, 'utf8').toString('base64')
}

/**
 * 游标解码（**解不开 / 缺字段 ⇒ `null`** ⇒ 调用方 `INVALID_VALUE` ＋ **零读**）。
 * 形态门（全部早于任何读）：字符串、trim 后非空且长度 ≤ `LIST_SEAL_IMAGES_MAX_CURSOR_LENGTH`；
 * 解出 JSON **物件**；`seal_id` / `image_id` **两键都在**且皆为字符串；`seal_id` trim 后非空
 * （`image_id` **允许空串** ＝ 该章已出完）。**不猜、不补缺省**。
 * @param {string} raw 游标原文
 * @returns {{sealId:string, imageId:string}|null}
 */
function decodeSealImagesCursor(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > LIST_SEAL_IMAGES_MAX_CURSOR_LENGTH) return null
  let data = null
  try {
    data = JSON.parse(Buffer.from(trimmed, 'base64').toString('utf8'))
  } catch (error) {
    return null /* 解不开 ⇒ 不猜。 */
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  if (!Object.prototype.hasOwnProperty.call(data, 'seal_id')) return null
  if (!Object.prototype.hasOwnProperty.call(data, 'image_id')) return null
  if (typeof data.seal_id !== 'string' || typeof data.image_id !== 'string') return null
  const sealId = data.seal_id.trim()
  if (sealId === '') return null
  return { sealId, imageId: data.image_id.trim() }
}

/**
 * `listSealImages` 载荷解析（**键面门 / `limit` / 四维 / `q` 全部复用 `listSealCards`
 * 的单点函数** ⇒ 拒绝语义不写第二套；只多一段 `cursor` 形态门）。
 * 判定序：键面（未知 / 身份类 ⇒ `INVALID_FIELD`）→ `limit` → `cursor` → 四筛选键 → `q`
 * —— **任一不合 ⇒ 结构化拒绝 ＋ 零读**（全部判定早于任何读）。
 * @param {object} [payload] 封闭 7 键
 * @returns {{ok:true, value:{limit:number, cursor:{sealId:string,imageId:string}|null, dynasty:string, seal_type:string, face_style:string, category:string, q:string}}|{ok:false, reason:string, message:string}}
 */
function parseListSealImagesPayload(payload) {
  const shapeDenial = payloadShapeDenial(payload, LIST_SEAL_CARDS_ALLOWED_KEYS)
  if (shapeDenial) return shapeDenial
  const input = payload && typeof payload === 'object' ? payload : {}
  const limitField = limitFieldOf(input, LIST_SEAL_IMAGES_DEFAULT_LIMIT, LIST_SEAL_IMAGES_MAX_LIMIT)
  if (limitField.denial) return limitField.denial
  let cursor = null
  if (Object.prototype.hasOwnProperty.call(input, 'cursor')) {
    if (typeof input.cursor !== 'string') {
      return deny(REASONS.INVALID_VALUE, '`cursor` 必須是字符串（空串＝首頁）；本次零讀取。')
    }
    const rawCursor = input.cursor.trim()
    if (rawCursor !== '') {
      cursor = decodeSealImagesCursor(rawCursor)
      if (!cursor) {
        return deny(REASONS.INVALID_VALUE, '`cursor` 形態不合法（解不開或缺欄位）；請刷新頁面後重試；本次零讀取。')
      }
    }
  }
  const filterField = filterFieldsOf(input)
  if (filterField.denial) return filterField.denial
  const queryField = queryFieldOf(input)
  if (queryField.denial) return queryField.denial
  return {
    ok: true,
    value: {
      limit: limitField.value,
      cursor,
      dynasty: filterField.filters.dynasty,
      seal_type: filterField.filters.seal_type,
      face_style: filterField.filters.face_style,
      category: filterField.filters.category,
      q: queryField.q
    }
  }
}

/** 降级回包（**恰 5 键**；每次新建 ⇒ 不共享可变数组；**不加 `message` 键**）。 */
function degradedSealImagesReply() {
  return { ok: false, rows: [], next_cursor: '', has_more: false, total: 0 }
}

/**
 * **公开只读 op `listSealImages`（匿名可调｜零写入）** —— 搜索结果页影像瀑布流的数据源。
 *
 * 载荷封闭**恰 7 键**、与 `listSealCards` 同名同义（复用同一张键面门与同一组字段判定）：
 * `limit` 缺省 60 / 上界 96；四维筛选与 `q` 语义一字不改。
 * 回包**恰 5 键** `{ok, rows, next_cursor, has_more, total}`；`rows` 元素**恰 13 键**
 * （`LIST_SEAL_IMAGES_ROW_KEYS`）；`total` ＝ **命中印章数**（`countRows` 同一把尺）。
 *
 * 过滤（**整条不出**）：`hidden`（`ops.imageRowVisibilityOf` 单点）／ 非 `server` 占位行 /
 * 印章侧 `face_count >= 1`。`thumb_key` / `display_key` 走唯一派生处 `coverKeysOf`、
 * `width` / `height` 走 `dimensionOf`（未知 ⇒ `null`）。
 *
 * 分页：印章按 `_id` 升序开窗 → 逐章展开可见影像 → 凑满 `limit` 即停（**多取 1 张做
 * `has_more` 判据**）；游标不透明（`encodeSealImagesCursor`）。
 * **失败面**：DB 不可用 / 未配置 ⇒ 固定 5 键降级回包，**不抛异常**。
 * @param {object} [payload] 封闭 7 键
 * @returns {Promise<object>} 恰 5 键成功 / 降级回包；载荷不合 ⇒ 恰 3 键结构化拒绝
 */
async function listSealImages(payload) {
  /* ① 载荷门（**全部判定早于任何读**）。 */
  const parsed = parseListSealImagesPayload(payload)
  if (!parsed.ok) return parsed
  const input = parsed.value
  /* ② 读面（DB 不可用 / 未配置 ⇒ 降级回包，**不抛异常**）。 */
  try {
    const ops = opsOf()
    const db = dbOf()
    /* **复筛只在退路生效（本单线上修复）**：`commandOf(db)` 非空 ⇒ 主路（真 SDK
       `where(sealMatch).orderBy.limit`）已由 DB 侧按同一 `sealMatch` 判过命中，读回行直接信任、
       不再逐行 `rowMatchesQuery` 复筛；只有退路（注入式假体无 `command`，此时 `sealMatch` 恰为
       wire 形态、内存判定器认得）才复筛 —— 与 `listSealCards` 主路「DB 已判、不再复筛」同尺。
       **为什么必须分路**：主路上 `sealMatch.face_count` 是 `db.command.gte(1)` 命令对象、关键词是
       `db.RegExp` 对象，`rowMatchesQuery` 只认 wire 形态（`{$gte:1}` / `{$regularExpression:…}`）
       ⇒ 主路复筛会把整窗滤空（线上实测：`total` 正常、`rows` 恒 0）。 */
    const isFallbackDb = !commandOf(db)
    /* 印章侧 where（**与 `listSealCards` 同一套单点**：四维 ＋ `q` ＋ `face_count >= 1`）。 */
    const sealMatch = {}
    if (input.dynasty !== '') sealMatch.dynasty = input.dynasty
    if (input.category !== '') sealMatch.category = input.category
    Object.assign(sealMatch, keywordMatchOf(db, input.q))
    Object.assign(sealMatch, faceCountMatchOf(db))
    /* 面维度筛选（按**主印面**过滤整章；与卡片模式同判）。 */
    const faceMatch = {}
    if (input.seal_type !== '') faceMatch.seal_type = input.seal_type
    if (input.face_style !== '') faceMatch.face_style = input.face_style
    /* `total` 与「窗口 → 面 → 影像」这条因果链无依赖 ⇒ 页面起点并行发出（与卡片同法）。 */
    const totalPending = countRows(db, ops.COLLECTIONS.seals, sealMatch).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error })
    )
    const cursor = input.cursor
    const windowSize = Math.min(LIST_SEAL_IMAGES_SEAL_WINDOW_MAX, Math.max(input.limit, 32))
    /* 续读起点：`image_id` 非空 ⇒ 该章**本身**要进窗口（窗口 `after` 只能严格大于 ⇒
       单独点读一章并入本窗首）；`image_id` 空串 ⇒ 从 `seal_id` **之后**起。 */
    let afterSeal = cursor ? cursor.sealId : ''
    let resumeSealRow = null
    if (cursor && cursor.imageId !== '') {
      const resumeRows = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
        match: sealMatch,
        idField: '_id',
        idIn: [cursor.sealId],
        limit: 1
      })
      /* ① 主路不复筛（DB 侧已按 `sealMatch` 判过）；退路才逐行判（此时 match 为 wire 形态）。 */
      resumeSealRow =
        resumeRows.length > 0 && (!isFallbackDb || rowMatchesQuery(resumeRows[0], sealMatch))
          ? resumeRows[0]
          : null
    }
    /* ③ 逐章展开：候选按「章 `_id` 升序 → 章内影像 `id` 升序」累积，多取 1 张做判据。 */
    const candidates = []
    let windowLastSealId = afterSeal
    let sealExhausted = false
    let rounds = 0
    let done = false
    while (!done && rounds < LIST_SEAL_IMAGES_SEAL_WINDOW_ROUNDS) {
      rounds += 1
      const batch = []
      let rawCount = 0
      if (resumeSealRow) {
        batch.push(resumeSealRow)
        rawCount += 1
        resumeSealRow = null
      }
      const want = windowSize - batch.length
      if (want > 0) {
        const more = await readOrderedWindow(db, ops.COLLECTIONS.seals, {
          match: sealMatch,
          idField: '_id',
          after: afterSeal,
          limit: want
        })
        rawCount += more.length
        /* 窗口游标以**原始读回的末行**推进（退路不判 match 时也绝不回头重读）。 */
        if (more.length > 0) afterSeal = text(more[more.length - 1]._id) || afterSeal
        /* 逐行复筛**只在退路**（`isFallbackDb`）生效：主路 DB 侧已按同一 `sealMatch` 判过命中，
           再用只认 wire 形态的判定器去判 `db.command.gte(1)` 命令对象会把整窗滤空
           （线上 `rows` 恒 0、`total` 正常的真因）。 */
        for (const row of more) if (!isFallbackDb || rowMatchesQuery(row, sealMatch)) batch.push(row)
      }
      if (rawCount === 0) {
        sealExhausted = true
        break
      }
      windowLastSealId = afterSeal
      if (rawCount < windowSize) sealExhausted = true
      if (batch.length === 0) continue
      const sealKeys = batch.map(sealKeyOf).filter((key) => key !== '')
      const faceRows =
        sealKeys.length > 0
          ? await readOrderedWindow(db, ops.COLLECTIONS.faces, {
              match: {},
              idField: 'sealId',
              idIn: sealKeys,
              limit: Math.max(sealKeys.length * 6, 60)
            })
          : []
      const facesBySeal = new Map()
      for (const doc of faceRows) {
        const sealId = faceSealKeyOf(doc)
        if (sealId === '') continue
        if (!facesBySeal.has(sealId)) facesBySeal.set(sealId, [])
        facesBySeal.get(sealId).push(doc)
      }
      for (const sealRow of batch) {
        const sealKey = sealKeyOf(sealRow)
        if (sealKey === '') continue
        const faces = facesBySeal.get(sealKey) || []
        if (!primaryMatches(faces, faceMatch)) continue
        const isResumeSeal = cursor !== null && cursor.imageId !== '' && text(sealRow._id) === cursor.sealId
        let imageAfter = isResumeSeal ? cursor.imageId : ''
        /* 该章「影像 → 引用它的面行」表（**逐章建**；面键升序取首 ⇒ 确定性、可重放）。 */
        const faceByImage = new Map()
        const orderedFaces = faces.slice().sort((a, b) => {
          const left = faceRowKeyOf(a)
          const right = faceRowKeyOf(b)
          return left < right ? -1 : left > right ? 1 : 0
        })
        for (const face of orderedFaces) {
          const ref = text(face && face.face_image_id)
          if (ref !== '' && !faceByImage.has(ref)) faceByImage.set(ref, face)
        }
        /* 本章读到「该章出完」或「候选已过 `limit`」才换下一章 —— 绝不半途换章
           （半途换章会漏掉本章余下的影像）。每轮都严格推进 `imageAfter` ⇒ 必然终止。 */
        while (!done) {
          const wantImages = Math.max(1, input.limit + 1 - candidates.length)
          const imageRows = await readSealImageWindow(db, sealKey, imageAfter, wantImages)
          if (imageRows.length === 0) break
          for (const image of imageRows) {
            /* 读面闸门：`hidden` **整条不出**（不置空、不降级）。 */
            if (ops.imageRowVisibilityOf(image) === ops.IMAGE_VISIBILITY_HIDDEN) continue
            /* 非 `server`（bundled 占位行等）：桶里没有这个对象 ⇒ **整条不出**。 */
            if (text(image.storage).trim().toLowerCase() !== CARD_IMAGE_SERVER_STORAGE) continue
            candidates.push({ image, face: faceByImage.get(imageKeyOf(image)) || null, sealRow, sealKey })
            if (candidates.length > input.limit) {
              done = true
              break
            }
          }
          if (done) break
          if (imageRows.length < wantImages) break /* 本章原始影像已出完。 */
          const lastKey = imageKeyOf(imageRows[imageRows.length - 1])
          if (lastKey === '' || lastKey === imageAfter) break /* 无推进 ⇒ 不空转。 */
          imageAfter = lastKey
        }
        if (done) break
      }
    }
    /* ④ 回包（**恰 5 键**；`rows` 元素恰 13 键）。 */
    const pageRows = candidates.slice(0, input.limit).map((entry) => {
      const image = entry.image
      const face = entry.face
      const sha256 = text(image.sha256) || text(face && face.image_sha256)
      const cover = coverKeysOf(image, face, sha256)
      return {
        image_id: imageKeyOf(image),
        stamp_id: entry.sealKey,
        seal_name: text(entry.sealRow.seal_name) || text(entry.sealRow.name),
        dynasty: text(entry.sealRow.dynasty),
        category: text(entry.sealRow.category),
        face_id: face ? text(face.id) || text(face._id) : '',
        face_kind: face ? text(face.kind) : '',
        width: dimensionOf(image.width),
        height: dimensionOf(image.height),
        image_sha256: sha256,
        image_mime: text(image.mime) || text(face && face.image_mime),
        thumb_key: cover.thumbKey,
        display_key: cover.displayKey
      }
    })
    /* `has_more` ＝ 剩余影像（候选 > `limit`）**或**剩余命中印章（窗口未见底）。 */
    const hasMore = candidates.length > input.limit ? true : !sealExhausted
    let nextCursor = ''
    if (candidates.length > input.limit) {
      /* 末章没出完 ⇒ 游标记该章 `_id` ＋ 最后一张**已发**影像 id（从它之后续）。 */
      const last = candidates[input.limit - 1]
      nextCursor = encodeSealImagesCursor(text(last.sealRow._id), imageKeyOf(last.image))
    } else if (!sealExhausted && windowLastSealId !== '') {
      /* 窗口印章全部出完而命中集还有章 ⇒ 游标标记窗口末章 `_id` ＋影像位空串。 */
      nextCursor = encodeSealImagesCursor(windowLastSealId, '')
    }
    const totalReply = await totalPending
    if (!totalReply.ok) throw totalReply.error
    return { ok: true, rows: pageRows, next_cursor: nextCursor, has_more: hasMore, total: totalReply.value }
  } catch (error) {
    /* 失败面：**固定 5 键降级**（不抛异常、不加 `message` 键、零写入）。 */
    log.warn('sealImages.degraded', {
      message: '影像瀑布流讀面失敗 ⇒ 回固定降級回包（恰 5 键、不加 message 鍵、零寫入）',
      errorMessage: text(error && error.message)
    })
    return degradedSealImagesReply()
  }
}

/**
 * **實物照片公開只讀面（本單新增｜`listSealPhotos`）** —— **薄委派**：业务逻辑单点
 * （载荷封闭键面 ＋ `hidden !== true` 可见性闸门 ＋ `created_at` 升序自排 ＋ 200 上限与
 * `truncated` 如实报 ＋ 12 键公开投影「**零 `created_by**」）全在
 * `lib/ops.js::listSealPhotoRows(payload, false)`（本处零第二套过滤 / 零第二套排序；
 * `opsOf()` **延迟 require** 以打破加载环，与本文件其余 op 同法）。
 * 硬口径：**匿名可调**（`index.js::handlePublic` 只传载荷、不传身份）；**恒零写**；
 * 载荷封闭恰一键 `seal_id`；「集合不存在」按可选读面降级为零行 ⇒ `rows: []`。
 * **公开永远只回可见行** —— 管理员看含 `hidden` 的全量行走独立的
 * `ADMIN_OPS.listSealPhotosAdmin`（公开路径无身份，**不修它**）。
 * @param {object} payload 载荷（封闭恰一键 `seal_id`）
 * @returns {Promise<{ok:true, rows:Array<object>, count:number, truncated:boolean}|
 *                   {ok:false, reason:string, message:string}>}
 */
function listSealPhotos(payload) {
  return opsOf().listSealPhotoRows(payload, false)
}

/**
 * **匿名可调的公开 op 表**（`index.js` 在令牌校验**之前**按这张表分流；
 * 表外的一切 op 仍必须验 token）。**只读**：这里的 op 一律零写。
 * **恰 9 成员**：`listSealCards` ＋ `suggestAuthors`（§3.81.5 追加注 v1.100）
 * ＋ `listPersonCards` / `getPersonCard`（人物读面改吃 CARD 主库；`2 → 4`）
 * ＋ `catalogStats`（首页页头三计数；`4 → 5`）
 * ＋ `listSealCovers`（卡片矩陣：印章封面 `thumb_key` 批量派生；`5 → 6`，恒零写）
 * ＋ `listSealImages`（搜索结果页影像瀑布流；`6 → 7`，恒零写）
 * ＋ `listSealPhotos`（實物照片只读列表；`7 → 8`，恒零写、**只回可见行**）
 * ＋ `catalogStatsExtra`（页头统计行增量计数 `edges` / `works`；`8 → 9`，恒零写）。
 */
const PUBLIC_OPS = Object.freeze({
  listSealCards,
  suggestAuthors,
  listPersonCards,
  getPersonCard,
  catalogStats,
  listSealCovers,
  listSealImages,
  listSealPhotos,
  catalogStatsExtra
})

/**
 * **匿名可调的公开写 op 表**（`index.js` 在令牌 / 会话 / 配置判定**之前**按 `action:'public-write'`
 * 分流；与上面 `PUBLIC_OPS` **两张表分开可判负**）。**恰 1 成员**：`bumpSealView`
 * （印章浏览量 +1；裁定 §6）。表外 op ⇒ `FORBIDDEN` ＋ 零读零写。
 * `PUBLIC_OPS` **现恰 9 成员且恒零写** —— 而本表**恰 1 个写面**；新增的写 op 只能进本表。
 */
const PUBLIC_WRITE_OPS = Object.freeze({
  bumpSealView
})

module.exports = {
  PUBLIC_OPS,
  /* 公开写面（本单新增；与 `PUBLIC_OPS` 分表）：op 本体 ＋ 载荷封闭键面 ＋ 长度上界。 */
  PUBLIC_WRITE_OPS,
  bumpSealView,
  BUMP_SEAL_VIEW_ALLOWED_KEYS,
  BUMP_SEAL_VIEW_MAX_STAMP_ID_LENGTH,
  listSealCards,
  suggestAuthors,
  /* 卡片矩陣（2026-11-17）：公開讀 `listSealCovers`（薄委派 `lib/books.js`）＋
     `thumb_key` 的唯一派生單點（`lib/books.js` 亦取它，**同源不建第二套**）。 */
  listSealCovers,
  thumbKeyOfDigest,
  /* 影像瀑布流（本单 `PUBLIC_OPS` 6 → 7）：op 本体 ＋ 冻结键面（回包 5 键 / 影像行 13 键）
     ＋ `limit` 上下界 ＋ 不透明游标编解码（离线自检直接断言）。 */
  listSealImages,
  /* 實物照片只读列表（本单 `PUBLIC_OPS` 7 → 8）：op 本体（薄委派 `lib/ops.js::listSealPhotoRows`；
     键面 / 过滤 / 排序 / 上限的真源在 `lib/ops.js`，此处零第二套）。 */
  listSealPhotos,
  /* 页头统计行增量计数（本单 `PUBLIC_OPS` 8 → 9）：op 本体 ＋ `edges` / `works` **共用**的
     冻结窗口常量（每窗 1000 行 / 至多 20 窗；离线自检直接断言字面值）。 */
  catalogStatsExtra,
  CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE,
  CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS,
  LIST_SEAL_IMAGES_SUCCESS_KEYS,
  LIST_SEAL_IMAGES_ROW_KEYS,
  LIST_SEAL_IMAGES_DEFAULT_LIMIT,
  LIST_SEAL_IMAGES_MAX_LIMIT,
  LIST_SEAL_IMAGES_MAX_CURSOR_LENGTH,
  encodeSealImagesCursor,
  decodeSealImagesCursor,
  /* 人物读面（本单 `PUBLIC_OPS` 2 → 4）：op 本体 ＋ 冻结键面 ＋ 降级标记。 */
  listPersonCards,
  getPersonCard,
  LIST_PERSON_CARDS_ALLOWED_KEYS,
  LIST_PERSON_CARDS_SUCCESS_KEYS,
  GET_PERSON_CARD_ALLOWED_KEYS,
  GET_PERSON_CARD_SUCCESS_KEYS,
  PERSON_CARD_ROW_KEYS,
  PERSON_CARD_BIEHAO_KEYS,
  PERSON_CARD_SOURCE_KEY,
  PERSON_CARD_SOURCE_SNAPSHOT,
  localPersonIndexRowOf,
  localPersonCardOf,
  personMatchSourceOf,
  repairPrimaryFace,
  repairSealFaceCount,
  repairSealViewCount,
  repairAuthorPersonId,
  /* 冻结键面（供 `index.js` 透传与离线自检直接断言） */
  LIST_SEAL_CARDS_ALLOWED_KEYS,
  LIST_SEAL_CARDS_SUCCESS_KEYS,
  CARD_ROW_KEYS,
  LIST_SEAL_CARDS_DEFAULT_LIMIT,
  LIST_SEAL_CARDS_MAX_LIMIT,
  /* 关键词检索面（本单 `q`）：长度上界 ＋ 12 字段集（逐字断言用）。 */
  LIST_SEAL_CARDS_MAX_QUERY_LENGTH,
  LIST_SEAL_CARDS_SEARCH_FIELDS,
  /* 热度序面（本单）：三键排序真源 ＋ 偏移游标形态 ＋ 有序偏移窗口读（离线自检直接断言）。 */
  CARD_SEAL_SORT_KEYS,
  LIST_SEAL_CARDS_CURSOR_PREFIX,
  LIST_SEAL_CARDS_CURSOR_PATTERN,
  sortKeysOf,
  compareBySortKeysOf,
  sortedOffsetWindowOf,
  readSortedOffsetWindow,
  /* 零面过滤阈值（`face_count >= 1`；窗口读与 `count()` 共用）。 */
  LIST_SEAL_CARDS_MIN_FACE_COUNT,
  REPAIR_PRIMARY_FACE_ALLOWED_KEYS,
  REPAIR_PRIMARY_FACE_READOUT_KEYS,
  REPAIR_PRIMARY_FACE_SAMPLE_KEYS,
  REPAIR_PRIMARY_FACE_DEFAULT_LIMIT,
  REPAIR_PRIMARY_FACE_MAX_LIMIT,
  /* `face_count` 回填面（载荷 3 键 ＋ 回包 5 键 ＋ 上下界）。 */
  REPAIR_SEAL_FACE_COUNT_ALLOWED_KEYS,
  REPAIR_SEAL_FACE_COUNT_READOUT_KEYS,
  REPAIR_SEAL_FACE_COUNT_DEFAULT_LIMIT,
  REPAIR_SEAL_FACE_COUNT_MAX_LIMIT,
  /* `view_count` 回填面（载荷 3 键 ＋ 回包 5 键 ＋ 上下界 ＋ 回填值）。 */
  REPAIR_SEAL_VIEW_COUNT_ALLOWED_KEYS,
  REPAIR_SEAL_VIEW_COUNT_READOUT_KEYS,
  REPAIR_SEAL_VIEW_COUNT_DEFAULT_LIMIT,
  REPAIR_SEAL_VIEW_COUNT_MAX_LIMIT,
  REPAIR_SEAL_VIEW_COUNT_FILL_VALUE,
  /* 纯函数（供离线自检直接断言） */
  parseListSealCardsPayload,
  primaryFaceOf,
  /* 封面两键派生单点（`display_key` / `thumb_key`）—— `lib/books.js::listSealCovers` 同源复用，
     **不建第二套拼法**。 */
  coverKeysOf,
  objectKeyOfDigest,
  sealKeyOf,
  faceSealKeyOf,
  /* 关键词检索纯函数（本单 `q`；离线自检直接断言） */
  escapeSearchPattern,
  searchVariantsOf,
  keywordMatchOf,
  matchRows
}
