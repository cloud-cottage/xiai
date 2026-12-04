/**
 * 玺爱 · 本地数据仓库（纯前端 mock，零后端、零外部请求）
 *
 * 职责：种子灌入与增量迁移、集合读写、以及**数据层级的权限拒绝**。
 * 注意：本文件是 services 层的下游；组件不得直接 import 本文件。
 *
 * 层级：印章 `seal` 1 对 N 印面 `face`；边款是 `kind = EDGE` 的特殊印面。
 * 属性归属（**R-32 起**）：
 *   - **印面级**固定属性（印面图片 / 边款图片 ID）写在**印面行**上；
 *   - **印章级**固定属性（形制 `shape` / 材质 `material`）写在**印章行**上
 *     （材质 R-32 自印面级移入；**既有印面行上的旧 `material` 值保留不改写**，
 *     读路径回落见 `sealMaterialValue`）；
 *   - 可标记属性（印文 / 朝代 / 印面内容 `seal_type` / 印面风格 `face_style` / 作者 /
 *     印文释义）在**印面**上；印章行上的同名字段只是**主印面镜像**。
 *     **R-59（2026-09-21）**：【印文简体字】字段已**整体退役** —— 印章行与印面行都不再有
 *     该键（新建行不写、既有行由 `migrateTraditionalData()` 一次性幂等清除）。
 */

import { ADMIN_LABEL } from './roleLabels.js'
import {
  readKey,
  writeKey,
  STORAGE_KEYS,
  /* **K4（收口单）**：回滚副本键族的**代际路径** —— 登记表 / 代际表 / 路由判据 / 逐代读，
     全部只在 `storage.js` 里有一份真源；本文件**只消费**，**不自造名字、不写死键名字面量**。 */
  migrationBackupWriteKey,
  readMigrationBackups,
  MIGRATION_BACKUP_GENERATIONS,
  /* **本單（读缓存）**：写入代数 —— `readCollection` 的缓存失效判据之一（另一支是云端快照换代）。 */
  storageGeneration,
  /* **清除本機資料（Kevin 2026-11-06）**：localStorage 那一半的鍵面枚舉 / 刪除與保留清單，
     真源在 `storage.js`（全工程唯一碰 localStorage 的模組），本文件只調用、不自寫第二份。 */
  clearLocalDataKeys,
  LOCAL_DATA_PRESERVE_KEYS
} from './storage.js'
import {
  putBlob,
  getBlob,
  deleteBlob,
  hasBlob,
  assetBlobKey,
  photoBlobKey,
  listBlobKeys,
  blobstoreInfo,
  /* **清除本機資料**：IndexedDB 那一半要用的**庫名 / 版本 / 物件倉名**（真源在 `blobstore.js`）。
     本文件**不寫死**這些字面量 —— 倉名一律由 `db.objectStoreNames` **現列現清**。 */
  BLOBSTORE_DB_NAME,
  BLOBSTORE_DB_VERSION,
  BLOBSTORE_STORE
} from './blobstore.js'
import { normalizeImagePayload, bytesToDataUrl, dataUrlToBytes, imageSize, sha256Hex, toUint8Array } from './assetmeta.js'
/* **识别编码（sid / fid）纯函数单点**：`src/utils/codeId.js`（与云函数副本**逐字节相同**）。
   该文件是**双端同段代码**（不写 `export`，见其文件头「双端可载纪律」）⇒ 前端只能**副作用导入**、
   API 挂 `globalThis.__XIAI_CODE_ID__`（本文件只取 encode 两枚；decode 由服务层 / 视图自行取）。 */
import '../utils/codeId.js'
const { encodeSealCode, encodeFaceCode } = globalThis.__XIAI_CODE_ID__
/* **身份标识（uid）单点**：`u-` ＋ sha256(手机号) 前 16 位，不可反推手机号。 */
import { uidOf } from './uid.js'
/* **CloudBase 讀取面（v1）**：雲端快照的**唯一讀入口**（同步、零網絡）。
   本文件在 `readCollection` 裏**只讀它** —— 是否接管、接管到哪一步（pending / ready / failed）
   全部由 `cloudbase.js` 自己判；本文件**不碰** SDK、**不發**請求、**不自立**第二處判據。
   另經 `cloudBaseSnapshot()` 拿**同一份快照對象**做「上傳成功後併入」（`mergeCloudSnapshotRows`）：
   仍是**同一個單點的讀口**，不新增判據、不發請求；併入只替換集合數組身份以失效讀緩存。 */
import { cloudBaseReadOf, cloudBaseSnapshot, ensureCloudBaseHydration, CLOUD_COLLECTION_KEYS, filterImageRowsForViewer, isHiddenImageRow, isMarkedImageRow } from './cloudbase.js'
/* **影像可见性（2026-11-15 E1 裁定）的**身份来源**：`session.js` 的 `isAdmin` 是登录态唯一真源
   （角色 `role === 'admin'`）。本文件**只读该标志**，不另立第二套判据、不碰写入面。
   单向依赖（`session.js` 不 import 本文件）⇒ 无加载环。 */
import { isAdmin as isAdminSessionRef } from './session.js'
/* **雲模式停寫本機鏡像行（本單）**：`writeFaceMode()` 是「寫入口形態」的**唯一判據來源**
   （`data/writeFaceMode.js` 文件頭明文：頁面 / 服務不得各自判斷）；本文件只讀它。 */
import { writeFaceMode, WRITE_FACE_MODES } from './writeFaceMode.js'
/* **K-P5b（2026-09-23｜寫入面切遠端）**：新增產物的容器 ＝ **單頁 8bit Deflate TIFF**（`STORAGE_MIME`，
   字面定義點仍恰 1 處 ＝ `utils/tiff.js::TIFF_MIME`，本處**只 import 轉口**、不另立同值字面量）。 */
import { STORAGE_MIME } from '../utils/image.js'
/* **K-P5b（2026-09-23｜寫入面切遠端）**：新增影像行的二進制一律先交**服務端權威存儲**
   （`POST /api/image/store`，經同源代理 ⇒ 不失為一處實現）；客戶端真源恰 1 處 ＝
   `src/services/imageAuthority.js`（本文件只調用，**不自建第二套端點 / 摘要口徑**）。 */
import { storeArtifactBytes, AUTHORITY_STORAGE_SERVER } from '../services/imageAuthority.js'
/* **人物属性读面切 CARD（本单）**：字 / 號 / 齋號 / 別號 / 朝代 的**主存储是 CARD**（集合
   `card_persons`）。`personDisplayName` 因此先取 CARD 索引（服务层 `services/personCards.js`
   的**已加载快照**，同步只读、零 `await`），CARD 缺席才回退本地属性字段。
   注：data → services 的 import 在本文件已有先例（上一行的 `imageAuthority.js`）。 */
/* **作者指针单点（本单）**：`resolveAuthorName` 第一级「按 id 取索引行」只经
   `indexRowOfPrId`（先 CARD 九位号 `author_card_id`、再 `author_person_id`），**取名经
   `preferredPersonName`**（通称 `renowned_name` trim 非空 ⇒ 用它，否则回落 `personDisplayName`
   —— 现名派生一字未改）—— 两边都只在**函数体内**使用对方导出，与既有 `personAttributesOf`
   循环同族（见 `services/personCards.js` 头注）。 */
import { personAttributesOf, cardsOnlyMode, indexRowOfPrId } from '../services/personCards.js'
import {
  SEED_SEALS,
  SEED_FACES,
  SEED_IMAGES,
  SEED_USERS,
  FIXED_ATTR_FIELDS,
  FACE_KIND,
  ADMIN_PHONE,
  ADMIN_NICKNAME,
  DYNASTY_OPTIONS,
  FACE_CONTENT_OPTIONS,
  FACE_STYLE_OPTIONS,
  SEAL_CLASS_OPTIONS,
  SEAL_SHAPE_FIELD,
  SEAL_MATERIAL_FIELD,
  SEAL_FIXED_ATTR_FIELDS,
  SLICE_META_FIELD,
  isKnownDynasty,
  isKnownFaceContent,
  isKnownFaceStyle,
  isKnownSealClass,
  formatPersonCode
} from './seed.js'

/**
 * **切割 / 拼接真源＝TileSplicer 内核**（R-98）：本文件只**转调**（`metaFor` / `windowsOf`），
 * 不再自持切位派生、刀向序列、块阵或逐块几何（单一真源；`sliceMetaOf` / `sliceWindowsOf`
 * 的**导出名与签名逐字不变**，否则会打穿既有探针）。
 */
import * as TileSplicer from '../tilesplicer/index.js'

/**
 * 供服务层复用的**纯函数**转口（不碰任何浏览器存储）：
 * 摘要 / mime 嗅探 / 尺寸解析 / 字节归一。服务层只认 `db.js` 这一个数据层入口，
 * 不必（也不应）再 import `../data/assetmeta.js`。
 */
export { sha256Hex, sniffMime, imageSize, toUint8Array } from './assetmeta.js'

/**
 * 种子版本。v1 → v2 的迁移内容：
 *   ① 新增印面集合 `faces`（canonical 一等实体）；
 *   ② 影像集合按 id 增量补齐（只增不改，不丢已有行）；
 *   ③ 旧版挂在印章行上的固定属性搬到对应印面上；
 *   ④ 旧勘误状态字面值 `APPROVED` 归一为 `ACCEPTED`（见 listCorrectionRows）。
 * 迁移只做加法，不触碰用户数据（勘误 / 照片 / 积分 / 登录态）。
 */
const SEED_VERSION = 2

/** 旧枚举字面值 → 规范冻结值（规范冻结三态：PENDING / ACCEPTED / REJECTED）。 */
const LEGACY_CORRECTION_STATUS = { APPROVED: 'ACCEPTED' }

export function normalizeCorrectionStatus(status) {
  return LEGACY_CORRECTION_STATUS[status] || status
}

/** 旧版挂印章行上的固定属性 → 搬到对应印面（避免旧装的编辑结果变成“死数据”）。 */
function migrateLegacyFixedAttributes(sealRows, faceRows) {
  const next = faceRows.map((row) => ({ ...row }))
  /**
   * 取该印章**首个 `kind` 命中**的行下标（本迁移里只用于 `kind = EDGE` 的边款行）；无 ⇒ `-1`。
   *
   * **本函数与「主印面」口径无关**（Zang 裁定 / R-44 澄清）：主印面（`kind = FACE` 中
   * **存储顺序第一个**）**只在 `primaryFaceIn` 单点实现**；本函数只回答「边款影像该挂哪一行」，
   * 既不实现、也不代表「主印面」语义，**不得**被读成第二处主印面判定，**不得**被用来选主印面。
   */
  const firstIndexByKind = (sealId, kind) =>
    next.findIndex((row) => row.sealId === sealId && row.kind === kind)

  sealRows.forEach((seal) => {
    if (!seal || !seal.stamp_id) return
    /* **R-44（主印面单点实现）**：主印面**必须经 `primaryFaceIn` 取**（范围按 `sealId` 限定，
       下标用 `indexOf` 反查）—— 改前这里自写了一份 `findIndex(… kind === FACE)` 同义实现，
       现收敛到单点实现；行为逐行不变（`indexOf(首个 FACE)` ≡ `findIndex(首个 FACE)`）。 */
    const primary = primaryFaceIn(next.filter((row) => row.sealId === seal.stamp_id))
    if (!primary) return
    const faceIndex = next.indexOf(primary)
    const edgeIndex = firstIndexByKind(seal.stamp_id, FACE_KIND.EDGE)
    const patchOf = (index, patch) => {
      if (index < 0 || Object.keys(patch).length === 0) return
      next[index] = { ...next[index], ...patch }
    }
    const facePatch = {}
    if (seal.face_image_id && seal.face_image_id !== next[faceIndex].face_image_id) {
      facePatch.face_image_id = seal.face_image_id
    }
    if (typeof seal.material === 'string' && seal.material && seal.material !== next[faceIndex].material) {
      facePatch.material = seal.material
    }
    patchOf(faceIndex, facePatch)
    if (Array.isArray(seal.edge_image_ids) && seal.edge_image_ids.length > 0) {
      patchOf(edgeIndex >= 0 ? edgeIndex : faceIndex, { edge_image_ids: seal.edge_image_ids })
    }
  })
  return next
}

/* ---------------------- 管理员账号唯一性（老库就地纠正） ---------------------- */

/**
 * 按管理员手机号唯一真源（`seed.js` 的 `ADMIN_PHONE`）**就地纠正**已落盘的 `users`。
 *
 * 规则（**三值模型**；2026-11-18 增第三支）：
 *   ① 手机号 == `ADMIN_PHONE` 的账号 ⇒ `role` 强制 `admin`；该账号不存在则创建并写回；
 *   ② 手机号 ≠ `ADMIN_PHONE` 而 `role` 仍为 `admin` 的账号 ⇒ 降为 `user`（防冒用）；
 *   ③ **`role === 'sub-admin'`（掌書記）⇒ 原样保留** —— 它是服务端授予的真实身份
 *      （`xiai_roles` 行），纠正逻辑**不得**把它当「非管理员」洗成 `user`；
 *   ④ 其余未知值 ⇒ 降为 `user`（fail-closed 到最低权）。
 *
 * ⚠️ 分支顺序是判据的一部分：`sub-admin` 的判定必须在「`role === 'admin'` ⇒ 降 user」**之外**，
 * 因为它是**独立身份**而不是 admin 的变体；把两条合成一条（例如 `role !== 'user' ⇒ 'user'`）
 * 会静默抹掉这个身份，而界面上只会表现成「掌書記變回普通用戶」。
 *
 * 权限面**不受本函数影响**：`isAdmin` / 数据层 `forbiddenFor` / 服务端各门仍然是逐字
 * `role === 'admin'` ⇒ `sub-admin` **不获得**任何管理员能力。
 *
 * 兼容硬约束：**只改 `role` 一个字段**（必要时补建缺失的管理员账号），用户行本身不删，
 * 其它集合（勘误 / 照片 / 积分流水 / 登录态 / 已改过的印面）一律不碰
 * ⇒ 老库**就地纠正**，不依赖清库、不依赖升命名空间版本。
 * 幂等：纠正后再跑不产生任何写入。
 * @returns {Array<object>} 纠正后的用户行（发生过纠正时即落盘内容）。
 */
export function reconcileAdminRoles() {
  const raw = readKey(STORAGE_KEYS.users)
  /* 老库 users 缺失或为空（例如被手改空）时以种子重建，再走同一套纠正。 */
  const rebuild = !Array.isArray(raw) || raw.length === 0
  const users = (rebuild ? SEED_USERS : raw).map((row) => ({ ...row }))
  let changed = rebuild

  if (!users.some((row) => row && row.phone === ADMIN_PHONE)) {
    users.push({
      id: uidOf(ADMIN_PHONE),
      phone: ADMIN_PHONE,
      nickname: ADMIN_NICKNAME,
      role: 'admin',
      points: 50, // 与 services 层 GOLD_INITIAL（新账号初始金）一致
      created_at: new Date().toISOString()
    })
    changed = true
  }

  users.forEach((row) => {
    if (!row || !row.phone) return
    if (row.phone === ADMIN_PHONE) {
      if (row.role !== 'admin') {
        row.role = 'admin'
        changed = true
      }
      return
    }
    /* ③ 掌書記（`sub-admin`）：服务端授予的真实身份 ⇒ **原样保留**（不洗成 user）。 */
    if (row.role === 'sub-admin') return
    /* ② 冒用 admin ⇒ 降 user；④ 其余未知值同样降到最低权。 */
    if (row.role !== 'user') {
      row.role = 'user'
      changed = true
    }
  })

  if (changed) writeKey(STORAGE_KEYS.users, users)
  return users
}

function ensureSeed() {
  const marker = readKey(STORAGE_KEYS.seeded)
  /* 种子版本已是最新时不再灌种子，但**仍要**走到末尾的角色纠正（老库同样要纠正）。 */
  if (!marker || marker.version !== SEED_VERSION) {
    if (!marker) {
      /* 全新安装：整套种子一次写入。
         **R-87**：影像行落盘时补 `slice_meta`（确定性派生；种子数组里不写字面量）。 */
      writeKey(STORAGE_KEYS.seals, SEED_SEALS)
      writeKey(STORAGE_KEYS.faces, SEED_FACES)
      writeKey(STORAGE_KEYS.images, withSliceMeta(SEED_IMAGES))
      writeKey(STORAGE_KEYS.users, SEED_USERS)
      writeKey(STORAGE_KEYS.corrections, [])
      writeKey(STORAGE_KEYS.photos, [])
      writeKey(STORAGE_KEYS.points, [])
      writeKey(STORAGE_KEYS.downloaded, [])
    } else {
      /* 旧安装：只补新集合与新影像，用户数据一律不动。 */
      const rawSeals = readKey(STORAGE_KEYS.seals)
      const sealRows = Array.isArray(rawSeals) && rawSeals.length > 0 ? rawSeals : SEED_SEALS
      if (!Array.isArray(rawSeals) || rawSeals.length === 0) writeKey(STORAGE_KEYS.seals, sealRows)

      const rawImages = readKey(STORAGE_KEYS.images)
      const imageRows = Array.isArray(rawImages) ? rawImages : []
      const missingImages = SEED_IMAGES.filter((seed) => !imageRows.some((row) => row.id === seed.id))
      /* **R-87**：补写的新影像行同样带 `slice_meta`；**既有影像行一字不动**
         （它们无需迁移 —— 派生即可复现，见 `sliceMetaOf`）。 */
      if (missingImages.length > 0) writeKey(STORAGE_KEYS.images, [...imageRows, ...withSliceMeta(missingImages)])

      const rawFaces = readKey(STORAGE_KEYS.faces)
      if (!Array.isArray(rawFaces) || rawFaces.length === 0) {
        writeKey(STORAGE_KEYS.faces, migrateLegacyFixedAttributes(sealRows, SEED_FACES))
      }
    }

    writeKey(STORAGE_KEYS.seeded, { at: 'seed', version: SEED_VERSION })
  }

  /* 无论种子版本是否最新，每次引导都按 ADMIN_PHONE 纠正一次角色（幂等）。 */
  reconcileAdminRoles()

  /* **R-56〜R-61**：繁体化与字段退役迁移（幂等；记账命中时只读一次记账即返回）。 */
  migrateTraditionalData()
}

/* ============================================================================
   **本地同 `_id` 覆盖层（v2 必修 3：云模式下「写后读可见」）**
   ----------------------------------------------------------------------------
   背景（质检实据）：云模式下写入仍落 localStorage，而读走云端快照 ⇒ 写后读**不可见**
   （管理员的编辑静默丢失）。口径（Zang 裁定，逐条执行）：
     · **只管读取面接管的集合**（`CLOUD_COLLECTION_KEYS` ＝ `seals` / `faces` / `images`
       ＋ 公开投影面 `correctionsPublic`）；
       其余 10 个集合的读 / 写路径**一律不变**（仍走既有本地实现）；
     · 读 = **云端快照 ∪ 本地同 `_id` 覆盖（本地优先）**：同 `_id` 的行**逐键合并、本地键优先**
       （本地行未携带的云端键保留 ⇒ 不会因为一条本地编辑而静默丢字段）；
     · 本地有、云端没有的行**也要能读到**（本地行；按本地形态原样交出，**不**再走云端归一器）；
     · **不得把本地种子数据混入云端集合**：与种子行**逐字（JSON 全等）相同**的本地行视为
       本机示范种子 ⇒ **不并入**；管理员改过 / 本地新建的行与种子行不等 ⇒ 照常可见。
   本层**只读**：不写 localStorage、不改云端行、不动其它集合。
   ============================================================================ */

/** 参与覆盖层的集合键（真源＝`cloudbase.js` 的 `CLOUD_COLLECTION_KEYS`，不另立一份字面量）。 */
const OVERLAY_COLLECTION_KEYS = CLOUD_COLLECTION_KEYS

/**
 * **本机镜像键 → 云集合键**（仅**两处键名不同**者登记；同名的直用）。
 *
 * 为什么需要这张表：云读面（`cloudBaseReadOf`）与覆盖层（`OVERLAY_COLLECTION_KEYS`）认的都是
 * **云集合键**（`CLOUD_COLLECTIONS` 的驼峰名，如 `personProposals`），而数据层各读入口是按
 * **本机镜像键**（`STORAGE_KEYS` 的值，如 `person-proposals`）调用 `readCollection` 的。
 * 两键同名的集合直用；异名者经 `cloudKeyOfLocal` 翻译。
 *
 * **阶段乙（2026-10-12）**：三族导入集合（`person-imports` / `seal-imports` / `item-imports`）
 * 连同其云键一并**撤出云读面**（见 `cloudbase.js::CLOUD_COLLECTIONS` 尾注）⇒ 本表**只余 3 条**
 * 异名映射。撤出后这三族的本机镜像键经本表**原样返回**（不再翻译）⇒ `cloudBaseReadOf` 恒判
 * `off` ⇒ `readCollection` 走既有本地实现（`readKey`），**行为一字不改**、未新增回落分支。
 * 未登记的键原样返回 ⇒ 非接管集合（`users` / `corrections` / …）行为一字未变。
 */
const CLOUD_KEY_OF_LOCAL = Object.freeze({
  'corrections-public': 'correctionsPublic',
  'correction-summaries': 'correctionSummaries',
  'person-proposals': 'personProposals'
})

/** 本机镜像键 → 云集合键（未登记 / 翻译后仍非云键 ⇒ 原样返回）。 */
function cloudKeyOfLocal(localKey) {
  const mapped = CLOUD_KEY_OF_LOCAL[localKey]
  return mapped && CLOUD_COLLECTION_KEYS.includes(mapped) ? mapped : localKey
}

const firstPresent = (...values) => values.find((value) => value !== undefined && value !== null)

/**
 * 行身份键（覆盖层的**唯一配对依据**）：`_id` 优先 ⇒ `id` ⇒ `stamp_id`。
 * 云端行一律带 `_id`（`normalizeSealRow` / `normalizeFaceRow` / `normalizeImageRow` 都落该键）；
 * 云模式下写回 localStorage 的行也是**云端行**（带 `_id`）⇒ 同 `_id` 配对成立。
 * 本地新建（本机生成 `XA…` / `fc-…`）的行没有 `_id` ⇒ 用 `id` 配对，恰好「云端无 ⇒ 本地行」。
 */
function overlayIdentityOf(row) {
  if (!row || typeof row !== 'object') return ''
  const raw = firstPresent(row._id, row.id, row.stamp_id)
  return raw === null || raw === undefined ? '' : String(raw)
}

/** 种子行的逐字指纹（＝**落盘形态**：影像行按 `withSliceMeta` 补 `slice_meta` 后再比）。 */
const SEED_FINGERPRINT_CACHE = new Map()
function seedFingerprints(key) {
  if (SEED_FINGERPRINT_CACHE.has(key)) return SEED_FINGERPRINT_CACHE.get(key)
  const rows =
    key === STORAGE_KEYS.seals
      ? SEED_SEALS
      : key === STORAGE_KEYS.faces
        ? SEED_FACES
        : key === STORAGE_KEYS.images
          ? /* 影像行两种历史形态都算种子：**落盘形态**（`ensureSeed` 补 `slice_meta`）与**种子原形**
               （`slice_meta` 是确定性派生键，缺它的历史行同属本机示范数据）。 */
            [...withSliceMeta(SEED_IMAGES), ...SEED_IMAGES]
          : []
  const fingerprints = new Set((Array.isArray(rows) ? rows : []).map((row) => JSON.stringify(row)))
  SEED_FINGERPRINT_CACHE.set(key, fingerprints)
  return fingerprints
}

/** 该本地行是否与种子行**逐字相同**（⇒ 本机示范种子，不得并入云端集合）。 */
function isVerbatimSeedRow(key, row) {
  return seedFingerprints(key).has(JSON.stringify(row))
}

/**
 * 云端行 ∪ 本地同 `_id` 覆盖（本地优先）。非覆盖层集合 ⇒ **原样返回云端行**。
 *
 * 读法（**确定性、与调用次序无关**）：先按云端行序输出（同 `_id` 的行逐键合并、本地优先），
 * 再把「本地有、云端没有」的行**按本地行序追加**在尾部。
 *
 * @param {string} key 集合键
 * @param {Array<object>} cloudRows 云端快照行
 * @param {string} [localKey] 本机镜像键（**默认同 `key`**）—— 覆盖层成员判据用云集合键 `key`，
 *   而读本机镜像 / 比种子指纹用 `localKey`（两键异名的集合如 `personImports` ↔ `person-imports`）。
 * @returns {Array<object>} 合并后的行（**新数组**；云端行对象只在被覆盖时新建）
 */
function withLocalOverlay(key, cloudRows, localKey = key) {
  const cloud = Array.isArray(cloudRows) ? cloudRows : []
  if (!OVERLAY_COLLECTION_KEYS.includes(key)) return cloud
  /* **不调 `ensureSeed()`**：云模式下一行种子都不许写进 localStorage；这里只读**已有**的本地行。 */
  const local = readKey(localKey)
  if (!Array.isArray(local) || local.length === 0) {
    /* 本機沒有行 ⇒ 孤兒印章行必為 0（**早退也要歸零**，否則清庫後計數會殘留）。 */
    if (key === ORPHAN_TRACKED_CLOUD_KEY) setOrphanSeals([])
    return cloud
  }
  const overlays = new Map()
  local.forEach((row) => {
    const id = overlayIdentityOf(row)
    if (!id) return
    if (isVerbatimSeedRow(localKey, row)) return // 本机示范种子 ⇒ 不并入（见本节头注）
    overlays.set(id, row)
  })
  if (overlays.size === 0) {
    if (key === ORPHAN_TRACKED_CLOUD_KEY) setOrphanSeals([])
    return cloud
  }
  const out = []
  const matched = new Set()
  cloud.forEach((row) => {
    const id = overlayIdentityOf(row)
    if (id && overlays.has(id)) {
      matched.add(id)
      /* **本地优先**：同 `_id` ⇒ 逐键合并（本地行有的键取本地值；云端独有的键保留）。 */
      out.push({ ...row, ...overlays.get(id) })
      return
    }
    out.push(row)
  })
  /* **本機有、雲端沒有的行（孤兒行）**：
     · 印章行（`seals`）⇒ **不再渲染**（本單 Kevin 2026-11-06：雲端是唯一權威；
       「本機有 N 枚印章不在雲端（已不再顯示）」的計數即取自這裡）；
       ⚠️ 取代本節頭注「本地有、云端没有的行也要能读到」那條舊口徑 —— 舊口徑會把
       已刪 / 未上雲的本機行當正常資料上屏，正是本單要收掉的「雲端無、本機有」孤兒行。
     · 其餘覆蓋層鍵（印面 / 影像 / 公開勘誤投影）**照舊交出**：它們不獨立渲染，
       只經已顯示的印章 join，動它們只會多冒讀取風險（本單不動）。 */
  const orphans = []
  overlays.forEach((row, id) => {
    /* 匹配行：**已在上面的雲端迴圈裡以「逐鍵合併」的形態輸出過 ⇒ 這裡不再推**
       （推了會把同一枚印章渲染成兩張卡；實測過一次，正是這行寫錯）。 */
    if (matched.has(id)) return
    if (key === ORPHAN_TRACKED_CLOUD_KEY) {
      orphans.push(id)
      return
    }
    out.push(row)
  })
  if (key === ORPHAN_TRACKED_CLOUD_KEY) setOrphanSeals(orphans)
  return out
}

/* ============================================================================
   **上傳成功後的雲端快照併入（唯一單點｜本單）**
   ----------------------------------------------------------------------------
   缺陷（線上實測）：雲端形態上傳成功後，本機鏡像三表已寫入，但**當前雲端快照**裏沒有這幾行
   ⇒ `withLocalOverlay('seals', …)` 按「本機有、雲端沒有」把新章判成**孤兒行**、不再渲染
   ⇒ 立刻點 `/seal/<新號>` 看到「未找到這枚印章」，必須手動刷新（等下一輪水合）才看得到。
   本函數把**服務端下發的 seal / face / image 行**就地併入當前內存快照，讓新章**立即可開**。
   純度：只改 `cloudbase.js` 交出的快照對象（**不發網絡、不改雲端、不寫 localStorage**）；
   快照缺席（未配置 / 未落定 / 已回落）⇒ **空操作**返回（本地讀路徑本來就看得到本機行）。
   併入後**替換集合數組身份**（`snapshot[key] = [...]`）⇒ `readCollection` 的讀緩存
   （判 `cloudRows` 身份）自動失效，下一次讀即拿到合併後的行 —— **不另立第二套失效口**。
   去重按行身份（`overlayIdentityOf`：`_id` ⇒ `id` ⇒ `stamp_id`）⇒ 重複調用冪等；
   **不臆造 `_id`**（本機行本來就沒有它，讀路徑 `id` 配對已足）。
   ============================================================================ */

/**
 * 把服務端下發的行併入當前雲端快照（**上傳成功後的唯一併入點**）。
 * @param {{seals?:Array<object>, faces?:Array<object>, images?:Array<object>}} incoming 本次新增的行
 * @returns {{merged:boolean, counts:object}} `merged`＝快照真的被改寫；`counts`＝逐集合新增行數
 */
export function mergeCloudSnapshotRows(incoming = {}) {
  const snapshot = cloudBaseSnapshot()
  if (!snapshot || typeof snapshot !== 'object') return { merged: false, counts: {} }
  let merged = false
  const counts = {}
  for (const key of CLOUD_COLLECTION_KEYS) {
    counts[key] = 0
    const rows = Array.isArray(incoming[key]) ? incoming[key] : []
    if (rows.length === 0) continue
    const base = Array.isArray(snapshot[key]) ? snapshot[key] : []
    const seen = new Set()
    base.forEach((row) => {
      const id = overlayIdentityOf(row)
      if (id) seen.add(id)
    })
    const additions = []
    rows.forEach((row) => {
      const id = overlayIdentityOf(row)
      if (!id || seen.has(id)) return
      seen.add(id)
      additions.push(row)
    })
    if (additions.length === 0) continue
    /* **新數組身份** ⇒ 讀緩存（`readCollection` 的 `cloudRows` 判據）自動失效。 */
    snapshot[key] = [...base, ...additions]
    counts[key] = additions.length
    merged = true
  }
  return { merged, counts }
}

/* ============================================================================
   **雲端快照行就地改寫（唯一單點｜本單）—— 與 `mergeCloudSnapshotRows` **同族**
   ----------------------------------------------------------------------------
   缺陷（線上實測）：管理员在详情页【人工智能修復】并【取】用新图后，服务端已把本印面行的
   `face_image_id` 改写，但**當前內存雲端快照**裏那一行還是舊指向 ⇒ 緊接著 `dataVersion + 1`
   觸發的重讀仍讀回**舊圖**；而同一刻 `retryDataSource()` 又把讀取面置 `pending`
   （`readCollection` 的 pending 分支 ⇒ 空集，**本單一字未改**）⇒ 新圖非得等下一輪水合落定
   才上屏。本函數把**單行的若乾鍵**就地蓋進快照裡的**既有行**，讓「服務端已生效、快照還沒
   跟上」這段窗口在**當帧**閉合（調用序：先蓋 ⇒ 再 `dataVersion + 1` ⇒ 才 `retryDataSource()`）。
   與哪個單點同形（逐條對齊 `mergeCloudSnapshotRows`）：
     · 行身份**同一把尺** `overlayIdentityOf`（`_id` ⇒ `id` ⇒ `stamp_id`）——配對不另立判據；
     · 改寫後**替換集合數組身份**（`snapshot[key] = [...]`）⇒ `readCollection` 的讀緩存
       （判 `cloudRows` 身份）自動失效 —— **不另立第二套失效口**；
     · 純度同族：只改 `cloudbase.js` 交出的快照對象 —— **不寫 localStorage、不發網絡、
       不改雲端、不臆造 `_id`**；快照缺席（未配置 / 未落定 / 已回落）⇒ **空操作**早退；
     · `patched` 與 `merged` 同義：**快照真的被改寫**才算 true（重複蓋同一批鍵 ⇒ 第二次
       是空操作 ⇒ 冪等）。
   與併入的差別（本函數的本分）：併入只**補新行**（行不在才加），本函數**只改已存在行** ——
   行不在快照裡 ⇒ **不追加**（半截行比缺行更害人：只有 `face_image_id` 的印面行會被讀路徑
   當成真行渲染），照舊交回空操作、由既有下一輪水合補齊。
   ============================================================================ */

/**
 * 把 `row` 裏的鍵就地蓋進當前雲端快照的**同身份既有行**（**改已存在行的唯一單點**）。
 * @param {string} key 雲集合鍵（`CLOUD_COLLECTION_KEYS` 之外 ⇒ 空操作，不往快照塞野鍵）
 * @param {object} row 行身份（`overlayIdentityOf`，與併入同一把尺）＋ 要覆蓋的鍵；
 *   值為 `undefined` 的鍵**不參與覆蓋**（避免把既有 `_id` 抹成空缺 —— 不臆造也不抹除）
 * @returns {{patched:boolean}} `patched`＝快照真的被改寫
 */
export function patchCloudSnapshotRow(key, row) {
  const snapshot = cloudBaseSnapshot()
  if (!snapshot || typeof snapshot !== 'object') return { patched: false }
  if (!CLOUD_COLLECTION_KEYS.includes(key)) return { patched: false }
  if (!row || typeof row !== 'object') return { patched: false }
  const id = overlayIdentityOf(row)
  if (!id) return { patched: false }
  const base = Array.isArray(snapshot[key]) ? snapshot[key] : null
  if (!base) return { patched: false }
  const index = base.findIndex((item) => overlayIdentityOf(item) === id)
  if (index < 0) return { patched: false }
  const current = base[index]
  const patch = {}
  Object.keys(row).forEach((name) => {
    if (row[name] !== undefined) patch[name] = row[name]
  })
  const merged = { ...current, ...patch }
  /* **身份不得被改寫**：蓋完若身份尺讀出另一個值（例如把 `_id` 蓄成空串）⇒ 拒寫交回
     空操作 —— 身份是配對依據，改了它這一行就再也配不上（本函數寧可不改）。 */
  if (overlayIdentityOf(merged) !== id) return { patched: false }
  /* **冪等**：行內容沒變 ⇒ 不動快照（也就不用白換一次數組身份）。行是 `normalize*Row`
     出來的純 JSON 行，`{...current, ...patch}` 的鍵序＝原行鍵序（覆蓋不改位置、新鍵才
     追加在尾）⇒ 逐字序列比即可判定「真的改過」。 */
  if (JSON.stringify(merged) === JSON.stringify(current)) return { patched: false }
  const next = base.slice()
  next[index] = merged
  /* **新數組身份** ⇒ 讀緩存失效（與 `mergeCloudSnapshotRows` 同一條）。 */
  snapshot[key] = next
  return { patched: true }
}

/* ============================================================================
   **孤兒印章行讀數（本單）**
   ----------------------------------------------------------------------------
   `orphanSealState` 只由 `withLocalOverlay('seals', …)` 寫（雲端快照 ready 才會跑到那裡）；
   快照沒落定 / 本機沒行 ⇒ 計數 0（**不得**在讀不到雲端時把本機行報成孤兒）。
   ============================================================================ */

/** 孤兒追蹤的雲集合鍵（＝`CLOUD_COLLECTION_KEYS` 裏的 `seals`；真源不另立字面量副本。） */
const ORPHAN_TRACKED_CLOUD_KEY = 'seals'

/** 孤兒印章行讀數（計數 + id 清單；**只讀**，不寫任何存儲）。 */
let orphanSealState = { count: 0, ids: Object.freeze([]) }

function setOrphanSeals(ids) {
  orphanSealState = { count: ids.length, ids: Object.freeze(ids.slice()) }
}

/**
 * **本機有、雲端快照沒有**的印章行讀數（視圖頂部提示用）。
 * @returns {{count:number, ids:string[]}}
 */
export function localOrphanSealReadout() {
  return { count: orphanSealState.count, ids: orphanSealState.ids }
}

/* ============================================================================
   **集合读入口（CloudBase 读取面 v2 的唯一接线点）**
   ----------------------------------------------------------------------------
   读序（**机械可判，三支互斥**）：
     ① 云端 `ready` ⇒ **云端快照 ∪ 本地同 `_id` 覆盖**（`seals` / `faces` / `images` 三个键；
        见上方「本地覆盖层」）；
     ② 云端已配置但快照未到（`pending`）⇒ **返回空集** ——
        此刻**绝不回落本地种子**：回落会让 24 枚本机示范印章先上屏、云端 79 枚再替换
        （先假后真，且会往 localStorage 里灌一份本机种子）。
        **v2 必修 1**：`pending` 带**超时护栏**（总预算，默认 8 秒）⇒ 超时即转 `failed` ⇒ 走 ③，
        页面**不会**长期停在空态；
     ③ 其余（未配置 `off` / 失败 `failed` / 非本层接管的键）⇒ **既有本地实现一字未改**
        （`ensureSeed()` ⇒ `readKey(key)`）。
   ============================================================================ */
/** **集合读缓存（本单）**：`key -> {gen, state, cloudRows, admin, rows}`；失效判据见 `readCollection` 内注。 */
const collectionReadCache = new Map()

/** 当前读面身份是否管理员（`session.js::isAdmin` 唯一真源；缺值 ⇒ 非管理员）。 */
function viewerIsAdmin() {
  return isAdminSessionRef.value === true
}

function readCollection(key, fallback) {
  /* **启动兜底**：`main.js` 不在本单接线面内 ⇒ 首次读取顺带把水合拉起来（幂等；未配置时零成本）。
     这样即使启动引导链被改动，云端接管也不会静默失效。 */
  ensureCloudBaseHydration()
  /* **本机镜像键 → 云集合键**：`cloudBaseReadOf` / 覆盖层认的是 **云集合键**（`CLOUD_COLLECTION_KEYS`
     的驼峰名）；而本函数由数据层各读入口按 **本机镜像键** 调用（如 `person-imports`）。
     两键同名的集合（`seals`/`faces`/`images`/`persons`）直用；异名者经 `cloudKeyOfLocal` 翻译。 */
  const cloudKey = cloudKeyOfLocal(key)
  const cloud = cloudBaseReadOf(cloudKey)
  /* ========================================================================
     **读缓存（本单｜主线程卡死修复）**
     ------------------------------------------------------------------------
     为什么：改前**每一次** `readCollection` 都要 `JSON.parse` 整个镜像键（`faces` ≈ 1 MB），
     并重跑 `ensureSeed()`（`seeded` + `users` 各解析一次）；而视图每渲染一行会调
     `seals.getSeals…/faceLabelOf/resolve…DisplayName` 若干次 ⇒ 实测**单次
     `listSeals()` = 12.7 s、`getSealById()` = 13.0 s**（79 印 / 2,370 面 / 800 影像的本机镜像），
     32 行 × 两处表格 ≈ 60+ 次调用 ⇒ 主线程被同步渲染占死（连 `document.readyState` 都无法求值）。
     口径（失效点**可枚举，恰两支**）：
       ① **写入代数**：`storage.js` 每次 `writeKey` / `removeKey` 递增（本文件不自造失效时机）；
       ② **云端快照换代**：`cloud.state` 或 `cloud.rows`（行数组身份）变化。
     空集归一：`cloudBaseReadOf` 在「快照缺该集合」时每次回**新 `[]`** ⇒ 空集一律按 `null`
     参与身份比较（空 ⇒ 结果相同；本地覆盖层由 ① 判失效），否则缓存永远不命中。
     云模式下**仍不调 `ensureSeed()`**（与改前逐字一致：云模式一行种子都不写进 localStorage）。
     ======================================================================== */
  const cloudRows = Array.isArray(cloud.rows) && cloud.rows.length > 0 ? cloud.rows : null
  /* **影像可见性（2026-11-15 E1 裁定）**：`images` 是唯一受身份影响的集合 ⇒ 缓存键**多一条**
     身份判据（`admin`）—— 否则匿名读（已滤掉 hidden）会被管理员复用、hidden 行永不出现
     （反之更糟）。其余集合 `admin` 不参与比较（值恒等于自身，不改变任何命中率）。 */
  const admin = viewerIsAdmin()
  const cached = collectionReadCache.get(key)
  if (
    cached &&
    cached.gen === storageGeneration() &&
    cached.state === cloud.state &&
    cached.cloudRows === cloudRows &&
    cached.admin === admin
  ) {
    return cached.rows
  }
  let rows
  if (cloud.state === 'ready' && Array.isArray(cloud.rows)) {
    rows = withLocalOverlay(cloudKey, cloud.rows, key)
  } else if (cloud.state === 'pending') {
    rows = []
  } else {
    ensureSeed()
    const value = readKey(key)
    rows = Array.isArray(value) ? value : fallback
  }
  /* **本单（影像可见性）**：`images` 一族在**交出之前**按角色过滤（单点
     `cloudbase.js::filterImageRowsForViewer`：非管理员去 `hidden`、缺键旧行当 `visible`、
     「一组只剩 hidden」时把序号最小的原图当 `visible`）。空集 / 非 images 键零改动。 */
  if (key === STORAGE_KEYS.images && rows.length > 0 && !admin) {
    rows = filterImageRowsForViewer(rows, { isAdmin: false })
  }
  /* 代数在 `ensureSeed()` **之后**取：种子写盘会递增代数，缓存必须记「写盘后的那一档」。 */
  collectionReadCache.set(key, { gen: storageGeneration(), state: cloud.state, cloudRows, admin, rows })
  return rows
}

function writeCollection(key, rows) {
  ensureSeed()
  writeKey(key, rows)
  return rows
}

/** 读印面并回填兼容别名（`stamp_id` ＝ `sealId`）。
 *  **本单（读缓存）**：别名回填只在**底层行换代**时重算一次（`src` 身份变化即失效）——
 *  改前每次调用都对全量印面行做一次对象展开（`listSeals()` 内被调 79 次 / 轮）。 */
let faceRowsCache = { src: null, rows: null }
function readFaceCollection() {
  const src = readCollection(STORAGE_KEYS.faces, [])
  if (faceRowsCache.src === src) return faceRowsCache.rows
  const rows = src.map((row) => ({
    ...row,
    stamp_id: row.sealId || row.stamp_id || '',
    updated_at: row.updated_at || row.created_at || ''
  }))
  faceRowsCache = { src, rows }
  return rows
}

/* ============================================================================
   **R-56〜R-61（2026-09-21｜繁体化与字段退役｜数据面）**
   ----------------------------------------------------------------------------
   口径（逐字执行 Zang 冻结口径）：
     - **R-57 转换算法＝OpenCC `s2t`**（纯字形；**不用** `s2tw` / `s2twp`，不引入台湾词汇）。
       本文件与 `seed.js` 里**上屏的字符串字面量**已在**开发期**用 `s2t` **逐字面量**转换
       （不是整文件盲转；注释与 `docs/**` 未动）；库内既有**自由文本**在**运行期**由
       `toTraditionalText()` 转换 —— 它的表 `S2T_GLYPH_*` 同样出自 OpenCC（`STCharacters`
       的**逐字**条目，且只收「该字在繁→簡方向不变」的条目 ⇒ 绝不会改动已是繁体的字），
       并**剔除全部「上下文相关字」**（词组层才能定形 ⇒ 逐字会转错，实测 `里居`）；
       开发期生成、零运行时依赖（本工程不新增依赖）。
     - **R-58 三套枚举目标值＝`seed.js` 的三个真源常量**（本文件不另立第二套）；
       值域门（`dynastyValueDenial` / `faceContentValueDenial` / `faceStyleValueDenial`）
       引的就是它们。
     - **R-59「印文简体字」字段整体退役**：新建行不写该键；既有行（印章行 + 印面行）的该键
       由本段的迁移清除（Kevin 明确授权改写历史行，**本字段是唯一例外**）。
     - **R-60 旧值繁化的边界**：**枚举字段**一律走**显式值映射表** `LEGACY_ENUM_SOURCES`
       （＋各真源值本身的恒等项）——**不得**用 `s2t` 盲转字，因为 `s2t` 给的是 `鑑藏印`，
       而库内旧值是异体 `鑒藏印`；**自由文本**只转**非用户来源行**（无 `uploaded_by`），
     - **R-61 显示名链**＝`seal_name`（印文）⇒ 空则「佚名」（见 `sealDisplayName`）。
   纪律：迁移**幂等**（记账写进 `seeded` 的 `trad_migration`）、**逐条留痕**（`report.changes` /
   `report.unmapped`）、**先落一份回滚副本**（键 `TRAD_MIGRATION_BACKUP_KEY`，原始行数组）。
   ============================================================================ */

/** 退役字段（**R-59**）：迁移把既有印章行 / 印面行上的这些键**整体删除**（值一并清除）。 */
const RETIRED_FIELD_KEYS = ['transcription_simplified']

const TRAD_MIGRATION_VERSION = 3

/**
 * 回滚副本键（**R-60**：迁移动手前先落原始行数组）。
 *
 * 真源＝`storage.js` 的 `STORAGE_KEYS.migrationBackupTrad`（键登记表）；本常量只是它的
 * **对外别名**，字面值与登记前**逐字一致**（`migration-backup:r57trad`）⇒ 老库已落的
 * 副本键照旧可读。经 `storage.js` 的 `writeKey` 写入
 * （命名空间仍是 `xiai:v1:`，全工程唯一碰 localStorage 的模块仍是 `storage.js`）。
 * 单值有上限（见 `TRAD_MIGRATION_BACKUP_MAX_BYTES`）：超限时按比例保留前缀行并**如实登记**
 * 丢弃行数（`truncated` / `dropped`），绝不假装副本完整。
 */
export const TRAD_MIGRATION_BACKUP_KEY = STORAGE_KEYS.migrationBackupTrad

/** 回滚副本的单值上限（留出余量，避免单键值触到 64KiB 的存储判负线）。 */
const TRAD_MIGRATION_BACKUP_MAX_BYTES = 48 * 1024

/** 三套枚举字段 → 行内字段名 / 值域名（R-58 真源；迁移与值域门共用同一处）。 */
const ENUM_ROW_FIELDS = {
  seal: [
    ['dynasty', 'dynasty'],
    ['seal_type', 'seal_type'],
    ['category', 'seal_type'], // 印章行上的同一语义别名
    ['face_style', 'face_style']
  ],
  face: [
    ['dynasty', 'dynasty'],
    ['seal_type', 'seal_type'],
    ['face_style', 'face_style']
  ]
}

/** 值域真源（按域名字取；一律指向 `seed.js` 的常量，不复制值）。 */
const ENUM_DOMAINS = {
  dynasty: DYNASTY_OPTIONS,
  seal_type: FACE_CONTENT_OPTIONS,
  face_style: FACE_STYLE_OPTIONS
}

/**
 * **显式值映射表（R-60）**：来源侧＝库内既有的枚举旧形态，目标侧＝R-58 的新枚举值。
 *
 * 来源侧的每一行都是**逐一列出的既有旧值**，不是「盲转字」：
 *   - 各值的**简体来源形态**（由 `s2t` 的逆向 `t2s` 逐一得出，可复算）；
 *   - 库内实测的**异体**旧形态（`鑒藏印` ⇒ `鑑藏印` —— `s2t` 逐字转换**不会**得到该结果，
 *     故必须显式列入；这条正是本表存在的理由）。
 * 各真源值**自身**（如 `漢` / `吉語印` / `閒章`）由 `enumValueMap()` 以恒等项补齐，
 * 故本表只列**会真正改变字面**的来源形态。
 * **映射不到**的旧值（如朝代 `戰國` / `明` / `清` / `近現代`）**保留原样并登记**（禁猜）。
 */
const LEGACY_ENUM_SOURCES = {
  dynasty: {
    汉: '漢',
    魏晋: '魏晉',
    民国: '民國',
    新中国: '新中國',
    当代: '當代',
  },
  seal_type: {
    斋馆印: '齋館印',
    鉴藏印: '鑑藏印',
    吉语印: '吉語印',
    闲章: '閒章',
    鑒藏印: '鑑藏印',
  },
  face_style: {
    三晋古玺: '三晉古璽',
    楚古玺: '楚古璽',
    燕古玺: '燕古璽',
    齐古玺: '齊古璽',
    汉白文铸印: '漢白文鑄印',
    汉玉印: '漢玉印',
    将军急就章: '將軍急就章',
    汉朱文: '漢朱文',
    朱白相间印: '朱白相間印',
    魏晋印: '魏晉印',
    隋唐九叠篆印: '隋唐九疊篆印',
    邓派: '鄧派',
    吴让之印风: '吳讓之印風',
    赵之谦印风: '趙之謙印風',
    黄牧甫印风: '黃牧甫印風',
    吴昌硕印风: '吳昌碩印風',
    赵叔孺印风: '趙叔孺印風',
    陈巨来印风: '陳巨來印風',
    来楚生印风: '來楚生印風',
  }
}

/* --------------- **R-60 扩展（2026-09-21｜收口单 B）：迁移面扩到其它集合** ---------------
   首版（版本 1）只覆盖「印章行 + 印面行」。本段把迁移面扩到**其它「上屏且非用户来源」**的
   数据，三条纪律逐字执行：
     ① 枚举字段 / 系统字面值一律走**显式值映射表**（`SOURCE_TEXT_MAPS`）——**不盲转字**；
     ② **绝不转换任何用户输入文本**（用户改过的昵称、勘误依据 / 用户提交值……一律逐字不动）；
     ③ 幂等（记账版本 + 二次跑零写入）、逐条留痕（`report.changes` / `report.user_text_untouched`）、
        回滚副本（先落**原始**行数组，见 `TRAD_MIGRATION_BACKUP_KEY`）。

   逐集合判定（`report.collections` 里逐集合登记 scanned/changed，★＝本单新扩）：
     - ★ `users.nickname`（页头 / 登录页 / 我的勘误上屏）：**种子 / 系统来源才转**。
       判据＝当前值命中「已知系统昵称」＝`seed.js` 的 `ADMIN_NICKNAME` / `SEED_USERS[*].nickname`
       （含其旧形态）或系统生成形态 `印友<手机号后四位>`（`services/auth.js`）；
       一律不动」同口径）。本单实测旧形态只有 `库守 ⇒ 庫守`（`印友` 繁简同形）。
     - ★ `points.type` / `points.ref_label`（流水页直接上屏 `row.type`）：`type` 走映射表
       （`初始赠送/下载消耗/勘误奖励 ⇒ 初始贈送/下載消耗/勘誤獎勵`）。`ref_label` **只在系统来源下转**：
         · `ref_type = account`（系统字面值 `新用户初始赠送`）⇒ 走映射表；
         · `ref_type = seal` ⇒ 该值是**印章行自由文本的快照**，**仅当被引印章行非用户来源**时
           随印章行一道繁化（与印章行同一口径）；引不到该印章行 ⇒ 不转 + 登记；
         · `ref_type = correction` ⇒ 该行 `ref_label` 为空（`services/points.js` 未传）；
         · 其它情况 ⇒ 不转 + 登记（禁猜）。
     - ★ `corrections.field_label`（我的勘误上屏经 `corrections.markableLabelOf(row)` 派生：现行 label 优先，库内旧行 `field_label` 不改写）：系统派生字段名
       ⇒ 走映射表（`印面内容/印面风格/印文释义 ⇒ 印面內容/印面風格/印文釋義`）。
     - `seals` / `faces`：首版已覆盖（清退役键 + 枚举映射 + 非用户行自由文本），本版沿用。
     - `photos`（**不转**）：`note` / `file_name` 是用户上传时填的 ⇒ 用户输入；`status` 是 ASCII 枚举；
       上屏文案（印章名 / 尺寸 / 时间）全来自其它集合 ⇒ 本集合零可转字段。
     - `downloaded`（**不转**）：`id` / `user_id` / `stamp_id` / `session_key` 是 ASCII 标识，
       `cost` 是数字 ⇒ 无上屏 CJK。
     - `images`（**不转**）：`id` / `stamp_id` / `kind` / `sha256` / `bytes` / 尺寸 / `color_mode`
       全是 ASCII 元数据 ⇒ 无上屏 CJK。
     - `session`（**不转**）：本工程只存 `{ userId }`（见 `session.js`）⇒ 无文本。
     - `theme` / `seeded`（**不转**）：主题代号与迁移记账，非展示文本。
   ---------------------------------------------------------------------------- */

/**
 * `services/points.js` 的 `LEDGER_TYPE` **只读字面值副本**。
 *
 * 为什么复制：数据层是服务层的**下游**（`services/**` 都 import 本文件）⇒ 本文件**不得**
 * 反向 import 服务层（会成环、且在模块求值时取到未初始化的绑定）。故这里的三个值与
 * `services/corrections.js` 的 `MARKABLE_FIELDS[*].label` 一样是**跨层只读引用**，
 * 由自测逐字断言两侧相等（`qa-recheck/kong-r7close-b-20260921/maps.json`）防漂移 ——
 * 这是本单**唯一的规范缺口**（跨层常量无编译期守恒手段）。
 */
const LEDGER_TYPE_CURRENT = {
  INITIAL: '初始贈送',
  DOWNLOAD: '下載消耗',
  CORRECTION_REWARD: '勘誤獎勵'
}

/** 初始赠送流水的系统 `ref_label`（`services/points.js` 的 `grantInitialGold`）。 */
const LEDGER_TYPE_INITIAL_LABEL = '新用戶初始贈送'

/** `services/corrections.js` 的 `MARKABLE_FIELDS[*].label` **只读字面值副本**（同上，跨层引用）。 */
const MARKABLE_FIELD_LABELS = ['內容', '朝代', '印面內容', '印面風格', '作者', '印文釋義']

/**
 * **显式值映射表（R-60 扩展）**：`集合 → 字段 → {旧形态: 目标形态}`。
 *
 * 表里**只列会真正改变字面**的旧形态；各字段的**恒等项**（＝当前形态）由
 * `sourceTextIdentity()` 从真源常量取（`user.nickname` 直接取 `seed.js`，不复制值）。
 * 表外的值一律**不转**（`unknown` ⇒ 登记，禁猜）——**尤其**：这些字段**不得**交给
 * `toTraditionalText()` 盲转（异体字与跨层称名都可能转错，与首版 `鑒藏印` 同理）。
 * 旧形态的取得方式：对当前形态做 `t2s`（OpenCC 繁→简）逐一得出、可复算。
 */
const SOURCE_TEXT_MAPS = {
  /** `users.nickname`：真源＝`seed.js` 的 `ADMIN_NICKNAME` / `SEED_USERS`。 */
  user: {
    nickname: {
      库守: '庫守'
    }
  },
  /** `points.type` / `points.ref_label`：真源＝`services/points.js` 的 `LEDGER_TYPE`。 */
  point: {
    type: {
      初始赠送: '初始贈送',
      下载消耗: '下載消耗',
      勘误奖励: '勘誤獎勵'
    },
    ref_label: {
      新用户初始赠送: '新用戶初始贈送'
    }
  },
  /** `corrections.field_label`：真源＝`services/corrections.js` 的 `MARKABLE_FIELDS`。 */
  correction: {
    field_label: {
      印面内容: '印面內容',
      印面风格: '印面風格',
      印文释义: '印文釋義'
    }
  }
}

/** 走显式值映射表的**系统来源**字段（集合 → 字段清单）。 */
const SOURCE_TEXT_FIELDS = {
  user: ['nickname'],
  point: ['type'],
  correction: ['field_label']
}

/**
 * 各 `集合|字段` 的**恒等值集合**（当前形态；命中 ⇒ 已是目标形态、零变更）。
 * `user.nickname` 直接取 `seed.js` 真源（可 import ⇒ 不复制值）；其余为跨层只读副本。
 */
function sourceTextIdentity(kind, field) {
  if (kind === 'user' && field === 'nickname') {
    return new Set([ADMIN_NICKNAME, ...SEED_USERS.map((row) => row.nickname)].filter(hasText))
  }
  if (kind === 'point' && field === 'type') return new Set(Object.values(LEDGER_TYPE_CURRENT))
  if (kind === 'point' && field === 'ref_label') return new Set([LEDGER_TYPE_INITIAL_LABEL])
  if (kind === 'correction' && field === 'field_label') return new Set(MARKABLE_FIELD_LABELS)
  return new Set()
}

/**
 * 单值映射（**只用于系统 / 种子来源**的文本）。
 * @returns {{state:'mapped'|'identity'|'unknown', to:string}} `mapped`=旧形态命中并改字；
 *   `identity`=已是目标形态（零变更）；`unknown`=表外值（**不转**，调用方登记）。
 */
function mapSourceText(kind, field, text) {
  const map = (SOURCE_TEXT_MAPS[kind] || {})[field]
  if (map && Object.prototype.hasOwnProperty.call(map, text)) return { state: 'mapped', to: map[text] }
  if (sourceTextIdentity(kind, field).has(text)) return { state: 'identity', to: text }
  return { state: 'unknown', to: text }
}

/**
 * 系统**生成**的昵称形态（`services/auth.js` 自动建号时写的 `印友<手机号后四位>`）。
 * 这些字繁简同形、又不在映射表里 ⇒ 判为「系统来源、零变更」，**不算**「映射不到的旧值」。
 */
const SYSTEM_NICKNAME_PATTERN = /^印友\d{4}$/

/**
 * 是否**种子 / 系统来源**昵称（＝非用户输入）。命中三类之一才算：
 * ① 已知系统昵称的**当前形态**（`ADMIN_NICKNAME` / `SEED_USERS`）；② 其**旧形态**（映射表键）；
 * ③ 系统生成形态 `印友<4 位数字>`（`services/auth.js` 自动建号）。其余 ⇒ 用户改过的昵称。
 */
function isSystemNickname(text) {
  const value = String(text)
  if (sourceTextIdentity('user', 'nickname').has(value)) return true
  const legacy = SOURCE_TEXT_MAPS.user.nickname
  if (Object.prototype.hasOwnProperty.call(legacy, value)) return true
  return SYSTEM_NICKNAME_PATTERN.test(value)
}

/** 迁移用的**完整映射表导出**（自测 / 质检：全表可枚举、可复算）。 */
export function tradSourceTextMaps() {
  const out = {}
  Object.keys(SOURCE_TEXT_MAPS).forEach((kind) => {
    Object.keys(SOURCE_TEXT_MAPS[kind]).forEach((field) => {
      const identity = [...sourceTextIdentity(kind, field)]
      const identityRows = identity.map((value) => ({ from: value, to: value, kind: 'identity' }))
      const legacyRows = Object.entries(SOURCE_TEXT_MAPS[kind][field]).map(([from, to]) => ({ from, to, kind: 'legacy' }))
      out[`${kind}.${field}`] = [...legacyRows, ...identityRows]
    })
  })
  return out
}

/**
 * **逐集合的「转 / 不转」清单**（自测 / 质检 / 报告用；判据与实现同处，不是另写一份说明）。
 * 只列**本单枚举过**的上屏集合；`converted` 为 `false` 的项在 `reason` 里写明为何不转。
 */
export function tradCollectionPlan() {
  return [
    { collection: 'seals', converted: true, reason: '首版已覆蓋：退役鍵 + 枚舉映射 + 非用戶來源行自由文本' },
    { collection: 'faces', converted: true, reason: '首版已覆蓋：退役鍵 + 枚舉映射 + 非用戶來源行自由文本' },
    { collection: 'users', converted: true, fields: ['nickname'], reason: '種子 / 系統來源暱稱走映射表；用戶改過的一律不動' },
    { collection: 'points', converted: true, fields: ['type', 'ref_label'], reason: 'type 走映射表；ref_label 僅系統來源（account 字面值 / 非用戶來源印章的快照）' },
    { collection: 'corrections', converted: true, fields: ['field_label'], reason: '系統派生字段名走映射表；value / basis 是用戶輸入，一律不動' },
    { collection: 'photos', converted: false, reason: 'note / file_name 是用戶上傳時填寫 ⇒ 用戶輸入；status 爲 ASCII 枚舉；展示文案來自其它集合' },
    { collection: 'downloaded', converted: false, reason: '全爲 ASCII 標識與數字（id / user_id / stamp_id / session_key / cost）⇒ 無上屏 CJK' },
    { collection: 'images', converted: false, reason: '全爲 ASCII 元數據（id / stamp_id / kind / sha256 / bytes / 尺寸 / color_mode）⇒ 無上屏 CJK' },
    { collection: 'session', converted: false, reason: '只存 { userId }（見 session.js）⇒ 無文本' },
    { collection: 'theme', converted: false, reason: '主題代號（a / b），非展示文本' },
    { collection: 'seeded', converted: false, reason: '種子與遷移記賬（本遷移自己寫）⇒ 非展示文本' }
  ]
}

/**
 * **简繁转换（逐字表 / 词组表 / 四个契约）已下沉到 `src/utils/traditional.js`**（R-8 trad 单）。
 *
 * 本文件**不再持有任何表**（**禁复制第二份** —— 表只此一份，即「单一真源」）：这里只
 * **import + re-export 转发**，`toTraditionalText()` 等对外名字与语义**完全不变**，
 * 调用方（本文件的迁移逻辑、服务层、另一单的界面）都不必改一行。
 *
 * 迁移仍然只用**同步的逐字表**口径（`toTraditionalText`，上下文相关字原样保留并登记）；
 * 词组层（`toTraditionalFull` / `toSimplifiedFull`）是**异步 + 按需加载**，与本迁移无关，
 * 故本文件的迁移行为**逐字未变**（对照证据见 `qa-recheck/kong-r8trad-20260921/`）。
 *
 * 层级说明：数据层此前不 import `utils/**`；本单按指令把「上屏文案繁化」这块**工具**
 * 下沉到 utils 作单一真源，故此处破例（已登记为规范缺口）。
 */
import {
  toTraditionalText,
  toSimplifiedText,
  toTraditionalFull,
  toSimplifiedFull,
  contextSensitiveCharsIn,
  s2tGlyphTableInfo,
  s2tGlyphTable
} from '../utils/traditional.js'

/** re-export 转发（保调用方不变；**不是**第二份实现）。 */
export {
  S2T_GLYPH_SOURCE,
  S2T_GLYPH_TARGET,
  S2T_CONTEXT_SENSITIVE_CHARS,
  toTraditionalText,
  toSimplifiedText,
  toTraditionalFull,
  toSimplifiedFull,
  contextSensitiveCharsIn,
  s2tGlyphTableInfo,
  s2tGlyphTable
} from '../utils/traditional.js'

/** 三套枚举的**完整**有效映射表（恒等项 + 显式映射项；自测 / 质检用）。 */
export function enumValueMapTable() {
  const out = {}
  Object.keys(ENUM_DOMAINS).forEach((domain) => {
    const rows = ENUM_DOMAINS[domain].map((value) => ({ from: value, to: value, kind: 'identity' }))
    Object.entries(LEGACY_ENUM_SOURCES[domain] || {}).forEach(([from, to]) => {
      rows.push({ from, to, kind: 'legacy' })
    })
    out[domain] = rows
  })
  return out
}

/** 单值映射：命中 ⇒ 目标值；未命中 ⇒ `null`（调用方据此登记「映射不到的旧值」）。 */
function mapEnumValue(domain, text) {
  const options = ENUM_DOMAINS[domain]
  if (!Array.isArray(options)) return null
  const source = String(text)
  if (options.includes(source)) return source // 恒等：旧值本身已是 R-58 目标值
  const legacy = LEGACY_ENUM_SOURCES[domain] || {}
  return Object.prototype.hasOwnProperty.call(legacy, source) ? legacy[source] : null
}

/** 自由文本字段（R-60）：**只转非用户来源行**（用户行一律不动）。 */
const FREE_TEXT_ROW_FIELDS = {
  seal: ['seal_name', 'name', 'author', 'transcription', 'seal_style', 'material', 'shape'],
  face: ['seal_name', 'author', 'transcription']
}

/**
 * 是否**用户创建行**（R-60 的判据＝有 `uploaded_by`）。
 * 用户行的**自由文本一律不动**（用户自行输入的内容不繁化）；枚举字段仍走映射表。
 */
function isUserSourceRow(row) {
  return !!(row && hasText(row.uploaded_by))
}

/**
 * 超限时的回滚副本构造：按比例保留各集合的**前缀行** + 如实登记丢弃行数。
 *
 * **本单扩展**：迁移面扩到 `users` / `points` / `corrections` 后，副本必须一并落这些集合
 * （否则「回滚」只回滚得了印章 / 印面）。集合清单由调用方传入 ⇒ 加集合不必再改本函数。
 * 各集合用**同一个比例**截断（口径统一、可复算），丢弃行数逐个集合如实登记。
 * @param {string} at 迁移时刻（ISO）
 * @param {Record<string, Array<object>>} source 集合名 → 原始行数组（集合名与 `STORAGE_KEYS` 同名）
 */
function buildTradMigrationBackup(at, source) {
  const names = Object.keys(source)
  const totals = {}
  const dropped = {}
  names.forEach((name) => {
    totals[name] = source[name].length
    dropped[name] = 0
  })
  const build = (keep) => ({
    at,
    version: TRAD_MIGRATION_VERSION,
    keys: names.map((name) => STORAGE_KEYS[name] || name),
    counts: { ...totals },
    truncated: names.some((name) => dropped[name] > 0),
    dropped: { ...dropped },
    ...keep
  })
  const sliceAt = (scale) => {
    const keep = {}
    names.forEach((name) => {
      keep[name] = source[name].slice(0, Math.floor(source[name].length * scale))
      dropped[name] = source[name].length - keep[name].length
    })
    return keep
  }
  const full = sliceAt(1)
  const fullText = JSON.stringify(build(full))
  if (fullText.length <= TRAD_MIGRATION_BACKUP_MAX_BYTES) return { payload: build(full), bytes: fullText.length }
  let low = 0
  let high = 1
  let keep = sliceAt(0)
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) / 2
    const trial = sliceAt(mid)
    if (JSON.stringify(build(trial)).length <= TRAD_MIGRATION_BACKUP_MAX_BYTES) {
      keep = trial
      low = mid
    } else {
      high = mid
    }
  }
  names.forEach((name) => {
    dropped[name] = source[name].length - keep[name].length
  })
  const payload = build(keep)
  return { payload, bytes: JSON.stringify(payload).length }
}

/** 追加一条逐条留痕（`report.changes` 上限 200 条，其余只计数）。 */
const TRAD_REPORT_CHANGE_LIMIT = 200

function recordTradChange(report, kind, row, diffs) {
  report.changes_total += 1
  if (report.changes.length >= TRAD_REPORT_CHANGE_LIMIT) {
    report.changes_truncated = true
    return
  }
  report.changes.push({
    collection: kind,
    id: String(row.id || row.stamp_id || ''),
    diffs
  })
}

/** 登记「映射不到的枚举旧值」（按 `集合|字段|值` 去重，附计数与样例行号）。 */
function recordUnmappedEnum(report, kind, row, field, value) {
  const key = `${kind}|${field}|${value}`
  let entry = report.unmapped.find((item) => item.key === key)
  if (!entry) {
    entry = { key, collection: kind, field, value, count: 0, sample_ids: [] }
    report.unmapped.push(entry)
  }
  entry.count += 1
  const id = String(row.id || row.stamp_id || '')
  if (entry.sample_ids.length < 5 && !entry.sample_ids.includes(id)) entry.sample_ids.push(id)
}

/**
 * 登记「上下文相关字」（原样保留、未逐字转的字；按 `集合|字段|字` 去重）。
 * 留痕口径与 `recordUnmappedEnum` 同一套：计数 + 样例行号，便于逐条复核。
 */
function recordContextSensitive(report, kind, row, field, char) {
  const key = `${kind}|${field}|${char}`
  let entry = report.context_sensitive.find((item) => item.key === key)
  if (!entry) {
    entry = { key, collection: kind, field, char, count: 0, sample_ids: [] }
    report.context_sensitive.push(entry)
  }
  entry.count += 1
  const id = String(row.id || row.stamp_id || '')
  if (entry.sample_ids.length < 5 && !entry.sample_ids.includes(id)) entry.sample_ids.push(id)
}

/**
 * 登记「用户输入 ⇒ **故意未转**」的字段（逐条留痕，上限与 `report.changes` 同）。
 * 本单硬约束：**绝不转换用户输入文本** —— 不转也要留痕，便于质检逐条复核。
 */
function recordUserTextUntouched(report, kind, row, field, value, reason) {
  report.user_text_untouched_total += 1
  if (report.user_text_untouched.length >= TRAD_REPORT_CHANGE_LIMIT) {
    report.user_text_untouched_truncated = true
    return
  }
  report.user_text_untouched.push({
    collection: kind,
    id: String(row.id || row.stamp_id || ''),
    field,
    value,
    reason
  })
}

/**
 * `points.ref_label`（**本单扩展**）：该字段是「这条流水挂在什么上」的展示文案。
 * **只在系统来源下转**，用户输入的文案一律不动：
 *   - `ref_type = account`：系统字面值（`services/points.js` 传 `新用戶初始贈送`）⇒ 走映射表；
 *   - `ref_type = seal`：值是**印章行自由文本的快照**（`chargeSealDownload` 传 `sealName`）
 *     ⇒ **仅当被引印章行非用户来源**时随印章行一道繁化（与印章行同一口径）；
 *     被引印章行是用户上传的 ⇒ 用户输入，不转；引不到该印章行 ⇒ 来源不明，不转 + 登记；
 *   - 其余（含 `ref_type = correction`：该处 `ref_label` 为空串）⇒ 不转 + 登记（禁猜）。
 */
function migrateLedgerRefLabel(next, report, diffs, ctx) {
  const before = String(next.ref_label)
  const refType = String(next.ref_type || '')
  if (refType === 'account') {
    const mapped = mapSourceText('point', 'ref_label', before)
    if (mapped.state === 'unknown') {
      recordUnmappedEnum(report, 'point', next, 'ref_label', before)
      return
    }
    if (mapped.state === 'mapped') {
      next.ref_label = mapped.to
      report.source_text_mapped += 1
      diffs.push({ field: 'ref_label', from: before, to: mapped.to })
    }
    return
  }
  if (refType === 'seal') {
    const userOwned = ctx && ctx.sealSourceById instanceof Map ? ctx.sealSourceById.get(String(next.ref_id || '')) : undefined
    if (userOwned === true) {
      recordUserTextUntouched(report, 'point', next, 'ref_label', before, 'user-seal-label')
      return
    }
    if (userOwned !== false) {
      recordUnmappedEnum(report, 'point', next, 'ref_label', before)
      return
    }
    const after = toTraditionalText(before)
    if (after !== before) {
      next.ref_label = after
      report.free_text_converted += 1
      diffs.push({ field: 'ref_label', from: before, to: after })
    }
    contextSensitiveCharsIn(before).forEach((char) => recordContextSensitive(report, 'point', next, 'ref_label', char))
    return
  }
  recordUnmappedEnum(report, 'point', next, 'ref_label', before)
}

/**
 * 单行繁化（R-59 清键 + R-60 枚举映射 / 非用户行自由文本 + **本单扩展的集合**），
 * 返回新行与留痕。
 * @param {object} row 原始行
 * @param {'seal'|'face'|'user'|'point'|'correction'} kind 集合
 * @param {object} report 迁移报告（累加留痕）
 * @param {{sealSourceById?:Map<string,boolean>}} [ctx] 迁移上下文（`points.ref_label` 判来源用）
 */
function migrateTradRow(row, kind, report, ctx) {
  if (!row || typeof row !== 'object') return row
  const next = { ...row }
  const diffs = []

  /* ① R-59：退役字段整体删除（**含用户行** —— Kevin 明确授权改写历史行）。 */
  RETIRED_FIELD_KEYS.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(next, key)) {
      const from = next[key]
      delete next[key]
      report.keys_removed += 1
      diffs.push({ field: key, from, to: null, removed: true })
    }
  })

  /* ② R-60：枚举字段走**显式值映射表**（所有行，含用户行 —— 枚举不是自由文本）。 */
  ;(ENUM_ROW_FIELDS[kind] || []).forEach(([field, domain]) => {
    const value = next[field]
    if (!hasText(value)) return
    const text = String(value)
    const mapped = mapEnumValue(domain, text)
    if (mapped === null) {
      recordUnmappedEnum(report, kind, next, field, text)
      return
    }
    if (mapped !== text) {
      next[field] = mapped
      report.enums_mapped += 1
      diffs.push({ field, from: text, to: mapped })
    }
  })

  /* ②b **本单扩展**：系统 / 种子来源的显式值映射
     （`users.nickname` / `points.type` / `corrections.field_label`）。
     用户昵称先判**来源**：不是种子 / 系统来源 ⇒ 用户自己改过 ⇒ **逐字不动 + 留痕**，绝不进映射表。 */
  ;(SOURCE_TEXT_FIELDS[kind] || []).forEach((field) => {
    if (!hasText(next[field])) return
    const before = String(next[field])
    if (kind === 'user' && !isSystemNickname(before)) {
      report.user_rows_skipped += 1
      recordUserTextUntouched(report, kind, next, field, before, 'user-edited-nickname')
      return
    }
    const mapped = mapSourceText(kind, field, before)
    if (mapped.state === 'unknown') {
      /* 系统生成形态（`印友<4 位数字>`）繁简同形、且无表项 ⇒ 零变更，不算「映射不到」。 */
      if (!(kind === 'user' && SYSTEM_NICKNAME_PATTERN.test(before))) {
        recordUnmappedEnum(report, kind, next, field, before)
      }
      return
    }
    if (mapped.state === 'mapped') {
      next[field] = mapped.to
      report.source_text_mapped += 1
      diffs.push({ field, from: before, to: mapped.to })
    }
  })

  /* ②c **本单扩展**：`points.ref_label`（只转系统来源；见函数注释）。 */
  if (kind === 'point' && hasText(next.ref_label)) migrateLedgerRefLabel(next, report, diffs, ctx)


  /* ③ R-60：自由文本 —— 只对**印章 / 印面行**做，且**只转非用户来源行**；
     用户行一律不动（逐字保留）。其它集合（users / points / corrections）的文本字段
     要么已在 ②b / ②c 按映射表或来源判过，要么是用户输入（本单不碰）。 */
  if (kind === 'seal' || kind === 'face') {
    if (isUserSourceRow(next)) {
      report.user_rows_skipped += 1
      if (diffs.length > 0) recordTradChange(report, kind, next, diffs)
      return diffs.length > 0 ? next : row
    }
    ;(FREE_TEXT_ROW_FIELDS[kind] || []).forEach((field) => {
      if (!hasText(next[field])) return
      const before = String(next[field])
      const after = toTraditionalText(before)
      if (after !== before) {
        next[field] = after
        report.free_text_converted += 1
        diffs.push({ field, from: before, to: after })
      }
      /* 上下文相关字：本迁移**不转**这些字（词组层才能定形）⇒ 逐条留痕，便于规范侧复核。 */
      contextSensitiveCharsIn(before).forEach((char) => recordContextSensitive(report, kind, next, field, char))
    })
    /* 来源追踪（`source`）里的字符串同属上屏自由文本：只转字符串值、结构不动。 */
    if (next.source && typeof next.source === 'object' && !Array.isArray(next.source)) {
      const source = { ...next.source }
      let sourceTouched = false
      Object.keys(source).forEach((key) => {
        if (typeof source[key] !== 'string') return
        const after = toTraditionalText(source[key])
        if (after !== source[key]) {
          diffs.push({ field: `source.${key}`, from: source[key], to: after })
          source[key] = after
          sourceTouched = true
          report.free_text_converted += 1
        }
        contextSensitiveCharsIn(source[key]).forEach((char) => recordContextSensitive(report, kind, next, `source.${key}`, char))
      })
      if (sourceTouched) next.source = source
    }
  }

  if (diffs.length > 0) {
    recordTradChange(report, kind, next, diffs)
    return next
  }
  return row
}

/**
 * **一次性、幂等**的繁体化与字段退役迁移（R-56〜R-61 + **R-60 扩展**）。由 `ensureSeed()`
 * 在每次引导时调用，记账命中即直接返回（**零写入**）。
 *
 * 迁移面（版本 2）：`seals` / `faces`（首版）+ **`users` / `points` / `corrections`**（本单扩展）；
 * 其余集合在**报告里逐个登记**为「判过、不转」（见 `report.collections` 与 `report.plan`）。
 * 动作顺序：**先落回滚副本（各集合原始行数组）→ 再逐行迁移（清退役键 + 枚举 / 系统字面值映射
 * + 非用户行自由文本繁化）→ 只在确有变更时写回**该集合** → 最后写记账**。
 * 幂等口径：二次调用返回 `{skipped:true, changed:0}` 且不产生任何写入。
 * @returns {{ok:boolean, skipped:boolean, changed:number, message:string, report?:object}}
 */
export function migrateTraditionalData() {
  const marker = readKey(STORAGE_KEYS.seeded)
  const book = marker && typeof marker === 'object' ? marker : {}
  if (Number(book.trad_migration || 0) >= TRAD_MIGRATION_VERSION) {
    return {
      ok: true,
      skipped: true,
      changed: 0,
      message: '繁體化遷移此前已完成，本次未做任何寫入'
    }
  }

  const rawSeals = readKey(STORAGE_KEYS.seals)
  const rawFaces = readKey(STORAGE_KEYS.faces)
  const rawUsers = readKey(STORAGE_KEYS.users)
  const rawPoints = readKey(STORAGE_KEYS.points)
  const rawCorrections = readKey(STORAGE_KEYS.corrections)
  const seals = Array.isArray(rawSeals) ? rawSeals : []
  const faces = Array.isArray(rawFaces) ? rawFaces : []
  const users = Array.isArray(rawUsers) ? rawUsers : []
  const points = Array.isArray(rawPoints) ? rawPoints : []
  const corrections = Array.isArray(rawCorrections) ? rawCorrections : []
  const at = nowIso()

  /* ① 回滚副本（**各集合的原始行数组**）—— 先落，再动任何一行。
     **K4**：落点不再写死 —— 真正落点＝`storage.js` 的**代际路由**结果
     （`migrationBackupWriteKey`；本文件不自造键名、不写死键名字面量）。
     v3 这一代落**本代自己的键**，旧代（v1 / v2）的副本留在它自己那一代 ⇒ 两代共存、旧代不被取代。 */
  const backup = buildTradMigrationBackup(at, { seals, faces, users, points, corrections })
  const backupKey = migrationBackupWriteKey(TRAD_MIGRATION_BACKUP_KEY, backup.payload) // **实落点**
  const backupGeneration = MIGRATION_BACKUP_GENERATIONS.find((gen) => gen.key === backupKey) || null
  /* 「取代」判据＝**实落点**那个键上此前有没有值（只有同键再写才谈得上取代）。
     路由到别的代 ⇒ 该键此前为空 ⇒ **不取代**（与「保留旧代」的实况一致）。 */
  const previousBackupAtTarget = readKey(backupKey)
  const previousBackupAtCallerKey = readKey(TRAD_MIGRATION_BACKUP_KEY)
  const backupWritten = writeKey(TRAD_MIGRATION_BACKUP_KEY, backup.payload)
  /* 兼容镜像：`storage.js::writeKey` 在「实落点 ≠ 调用方给的键」且**调用方那个键此刻为空**时
     补写同一份副本（已有值则**绝不覆盖**）⇒ 这里回读实况如实上报，不假定它一定写成功。 */
  const mirrorKey = backupKey === TRAD_MIGRATION_BACKUP_KEY ? null : TRAD_MIGRATION_BACKUP_KEY
  const backupsAfter = readMigrationBackups()
  const versionAt = (payload) =>
    payload && typeof payload === 'object' && payload.version !== undefined ? payload.version : null

  const report = {
    at,
    version: TRAD_MIGRATION_VERSION,
    /* **K4**：**实落点** —— 逐字等于本次在 localStorage 里真正写入的副本键名。 */
    backup_key: backupKey,
    /* 本代标签（取自 `storage.js` 的代际表；路由不到任何代 ⇒ `null`）＋调用方给的键。 */
    backup_generation: backupGeneration ? backupGeneration.label : null,
    backup_key_caller: TRAD_MIGRATION_BACKUP_KEY,
    /* 兼容镜像：写没写、写在哪个键。**判据＝写前调用方那个键为空**（已有值则 `storage.js`
       绝不覆盖 ⇒ 镜像没发生，那个键上的是旧代自己的副本）。 */
    backup_mirror_key: mirrorKey,
    backup_mirror_written: mirrorKey !== null && previousBackupAtCallerKey === null && backupsAfter[mirrorKey] !== null,
    /* 调用方那个键写前**已有旧代副本**（⇒ 镜像不发生、旧代副本原样保留）。 */
    backup_caller_key_preexisting: previousBackupAtCallerKey !== null && previousBackupAtCallerKey !== undefined,
    /* 本次写入后**逐代副本键的物理在位清单**（证明旧代副本仍在，不是只报一个新键就完事）。 */
    backup_keys_present_after: Object.keys(backupsAfter).filter(
      (key) => backupsAfter[key] !== null && backupsAfter[key] !== undefined
    ),
    backup_bytes: backup.bytes,
    backup_written: backupWritten === true,
    backup_truncated: backup.payload.truncated === true,
    backup_dropped: backup.payload.dropped,
    /* **K4 收口**：真实行为＝「**保留旧代 + 新代新键**」⇒ 旧副本**不被取代**。
       判据＝实落点那个键此前是否有值（见上）⇒ 本场景恒 `false`。字段名保留（既有消费方照旧可读），
       语义与实况一致（不再因「读到过旧副本」就谎报 `true`）。 */
    backup_supersedes_previous: previousBackupAtTarget !== null && previousBackupAtTarget !== undefined,
    /* 实落点键上**此前**的副本版本（＝真正被本键取代过的那个）；路由到新代 ⇒ `null`。 */
    previous_backup_version: versionAt(previousBackupAtTarget),
    /* 调用方给的键上**此前**的副本版本（老库＝v1 / v2 那一代；供排障对照，不参与取代判定）。 */
    previous_backup_version_caller: versionAt(previousBackupAtCallerKey),
    /* **逐集合** scanned / changed（本单要求：哪些集合转了、哪些不转，逐集合报回）。 */
    collections: {},
    rows_scanned: seals.length + faces.length + users.length + points.length + corrections.length,
    rows_changed: 0,
    keys_removed: 0,
    enums_mapped: 0,
    source_text_mapped: 0,
    free_text_converted: 0,
    user_rows_skipped: 0,
    user_text_untouched_total: 0,
    user_text_untouched_truncated: false,
    changes_total: 0,
    changes_truncated: false,
    changes: [],
    /* 用户输入 ⇒ 故意未转（逐条留痕；本单硬约束）。 */
    user_text_untouched: [],
    unmapped: [],
    /* 「上下文相关字」留痕：原样保留、未逐字转（词组层才能定形）。 */
    context_sensitive: [],
    /* 本次用到的**显式映射表全表**（逐字段：旧形态 + 恒等项）。 */
    maps: tradSourceTextMaps(),
    /* 逐集合「转 / 不转」清单（判据与实现同处，不是另写一份说明）。 */
    plan: tradCollectionPlan()
  }

  /** 逐集合迁移；`changed === 0` ⇒ 该集合**零写入**。逐集合登记 scanned / changed。 */
  const convert = (name, rows, kind, ctx) => {
    let changed = 0
    const next = rows.map((row) => {
      const out = migrateTradRow(row, kind, report, ctx)
      if (out !== row) changed += 1
      return out
    })
    report.collections[name] = { scanned: rows.length, changed, converted: true, kind }
    report.rows_changed += changed
    return { rows: next, changed }
  }

  /* `points.ref_label` 判来源用：印章行 id → 是否**用户上传**（`uploaded_by`）。 */
  const sealSourceById = new Map()
  seals.forEach((row) => {
    if (!row || typeof row !== 'object') return
    const id = String(row.stamp_id || row.sealId || row.id || '')
    if (id) sealSourceById.set(id, isUserSourceRow(row))
  })
  const ctx = { sealSourceById }

  const outSeals = convert('seals', seals, 'seal', ctx)
  const outFaces = convert('faces', faces, 'face', ctx)
  const outUsers = convert('users', users, 'user', ctx)
  const outPoints = convert('points', points, 'point', ctx)
  const outCorrections = convert('corrections', corrections, 'correction', ctx)

  /* ② 枚举过但**不转**的集合：只登记 scanned（证明逐集合判过，不是漏了）。 */
  ;['photos', 'downloaded', 'images', 'session', 'theme', 'seeded'].forEach((name) => {
    const raw = readKey(STORAGE_KEYS[name])
    report.collections[name] = {
      scanned: Array.isArray(raw) ? raw.length : raw === null || raw === undefined ? 0 : 1,
      changed: 0,
      converted: false
    }
  })

  /* ③ 只在**确有变更**时写回该集合（零变更 ⇒ 集合零写入）。 */
  if (outSeals.changed > 0) writeKey(STORAGE_KEYS.seals, outSeals.rows)
  if (outFaces.changed > 0) writeKey(STORAGE_KEYS.faces, outFaces.rows)
  if (outUsers.changed > 0) writeKey(STORAGE_KEYS.users, outUsers.rows)
  if (outPoints.changed > 0) writeKey(STORAGE_KEYS.points, outPoints.rows)
  if (outCorrections.changed > 0) writeKey(STORAGE_KEYS.corrections, outCorrections.rows)

  /* ④ 记账（幂等凭据）：保留 `seeded` 原有字段，只追加本迁移的版本与报告。 */
  const base = Object.keys(book).length > 0 ? book : { at: 'seed', version: SEED_VERSION }
  writeKey(STORAGE_KEYS.seeded, { ...base, trad_migration: TRAD_MIGRATION_VERSION, trad_report: report })

  const changedNames = Object.keys(report.collections).filter((name) => report.collections[name].changed > 0)
  return {
    ok: true,
    skipped: false,
    changed: report.rows_changed,
    report,
    message:
      report.rows_changed > 0
        ? `繁體化遷移完成（v${TRAD_MIGRATION_VERSION}）：${report.rows_changed} 行改動，涉及 ${changedNames.join('、') || '（無）'}（清退役鍵 ${report.keys_removed} 處、枚舉歸一 ${report.enums_mapped} 處、系統字面值歸一 ${report.source_text_mapped} 處、自由文本繁化 ${report.free_text_converted} 處；用戶輸入未動 ${report.user_rows_skipped} 行／${report.user_text_untouched_total} 處；映射不到的舊值 ${report.unmapped.length} 類；上下文相關字原樣保留 ${report.context_sensitive.length} 類）`
        : `繁體化遷移已執行（v${TRAD_MIGRATION_VERSION}）：本次無需改動任何行（二次執行零變更）`
  }
}

/** 读回到当前库的繁体化迁移报告（自测 / 质检；未跑过 ⇒ `null`）。 */
export function tradMigrationReport() {
  const marker = readKey(STORAGE_KEYS.seeded)
  return marker && typeof marker === 'object' && marker.trad_report ? marker.trad_report : null
}

/* ============================================================================
   **R-98（2026-09-21｜Kong-T1 内核收敛）**：切片元数据（切割 / 拼接真源）
   ----------------------------------------------------------------------------
   真源常量在 `seed.js`（`SLICE_META_FIELD`）；**切割 / 拼接的计算真源＝`src/tilesplicer/`
   （TileSplicer 内核）** —— 本文件**只转调，不再持有一份同义实现**（R-98「真源恰 1 处」）：
     - `sliceMetaOf(imageId, kind)`：**导出名 / 签名逐字不变**（既有探针 66/66、86/86 依赖其名），
       内部转调内核 `metaFor` —— 切位派生（`offsetRatio`）、刀向序列、刀数、`cols` / `rows`
       一律来自内核；**未登记类别按印面族（4 块）** 的历史容忍口径由内核的
       `tolerateUnregisteredKind` 选项承载（本文件**不**另写一套刀数策略）；
     - `sliceWindowsOf(meta)`：**导出名 / 签名逐字不变**，内部转调内核 `windowsOf`。
       相邻块**共用同一个边界数**值 ⇒ 天生**无缝隙、无重叠、并集＝整图**（R-87「拼接必须
       视觉无缝」的实现口径；前端现场切分 / 拼接按本函数口径即可）。
   纪律：**不得**在本文件再写切向序列 / 切位派生 / 逐块几何（单一真源）；**不抛未捕获异常**
   （非法输入一律走内核的确定性退化值）。
   ============================================================================ */

/**
 * **切片元数据（R-87 / R-88）：确定性派生**（纯函数，不碰任何存储）。
 *
 * 实现真源＝**TileSplicer 内核**（`src/tilesplicer/core.js::metaFor`）：本函数**只转调**，
 * 不含切位 / 刀向 / 块阵的任何计算。
 *
 * 形状**逐字冻结**为 `{directions, ratios, cols, rows, cuts}`（键序亦冻结）：
 *   - `directions`：刀向序列（刀 1 向 A、刀 2 ⊥A、**刀 3 回 A 向**）；
 *   - `ratios`：逐刀切位（`offsetRatio`，归一化 0〜1）；
 *   - `cols` / `rows`：块阵（由刀向序列推得）⇒ 印面 2×2（4 块）、实拍 4×2（8 块）；
 *   - `cuts`：刀数（＝`directions.length`）。
 *
 * **确定性**：只由 `imageId`（经 `sha256Hex` 摘要）与 `kind` 决定 —— 同一 id 连算 N 次结果
 * 全等，且**与时间 / 随机 / 调用顺序无关**；换 id ⇒ 切位必然另行派生。既有行**无需迁移**
 * （派生即可复现），新建影像行由 `insertImageRow` 落盘该键。
 *
 * **历史容忍（导出名 / 签名逐字不变的原因）**：未登记类别（含空值 / `null` / 未知字面值）
 * 一律按**印面族**口径派生（2 刀 / 4 块），**不抛错、不改返回形状** —— 既有探针与历史调用方
 * 依赖该行为；内核的严格值域（`UNKNOWN_KIND`）只在**冻结入口 `planFor`** 生效。
 *
 * @param {string} imageId 影像编号（`asset.id`）
 * @param {string} [kind] 切片类别（`FACE` 印面族 / `PHOTO` 实拍族；缺省按印面 4 块）
 * @returns {{directions:string[], ratios:number[], cols:number, rows:number, cuts:number}}
 */
export function sliceMetaOf(imageId, kind = FACE_KIND.FACE) {
  const id = imageId === null || imageId === undefined ? '' : String(imageId)
  /* 真源＝内核；`tolerateUnregisteredKind` ⇒ 未登记类别按印面族（历史口径，见函数注释）。 */
  const derived = TileSplicer.metaFor(id, kind, { tolerateUnregisteredKind: true })
  return derived.meta
}

/**
 * 由切片元数据派生**逐块窗口**（纯函数；归一化坐标 `x0/y0/x1/y1`，左上原点）。
 * 实现真源＝**TileSplicer 内核**（`src/tilesplicer/core.js::windowsOf`）：本函数**只转调**。
 *
 * 几何保证（R-87「拼接必须视觉无缝」的机械口径）：
 *   - **并集＝整图**：窗口覆盖 `[0,1] × [0,1]` 全幅；
 *   - **两两不交**：相邻块的边界**取同一个数**（同一数组元素）⇒ 既无缝隙也不重叠；
 *   - 顺序＝行主序（`index = row * cols + col`），`cols` / `rows` 与元数据一致。
 *
 * 非法 / 残缺元数据 ⇒ 走内核的确定性退化（缺失方向被忽略、切位夹到 `[0,1]`），**不抛错**。
 * @param {{directions?:string[], ratios?:number[]}} meta 切片元数据（`sliceMetaOf` 的产物）
 * @returns {Array<{index:number, col:number, row:number, x0:number, y0:number, x1:number, y1:number}>}
 */
export function sliceWindowsOf(meta) {
  return TileSplicer.windowsOf(meta)
}

/**
 * **补切片元数据（R-87 落盘口径）**：种子影像行在**落盘时**按同一派生函数补 `slice_meta`
 * （种子数组里**不写死字面量** ⇒ 「种子值」与「派生真源」不会两处漂移）；
 * **已有该键的行不覆盖**（落盘行＝真源，派生只负责补缺）。
 */
function withSliceMeta(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) =>
    row && Object.prototype.hasOwnProperty.call(row, SLICE_META_FIELD)
      ? row
      : {
          ...row,
          [SLICE_META_FIELD]: sliceMetaOf(
            row ? row.id : '',
            row && row.kind ? row.kind : FACE_KIND.FACE
          )
        }
  )
}

export function listSealRows() {
  return readCollection(STORAGE_KEYS.seals, [])
}

/* ============================================================================
   **雲模式停寫本機鏡像行（本單｜Kevin 2026-11-06「本地不要留數據庫了」）**
   ----------------------------------------------------------------------------
   口徑（逐條）：
     · `writeFaceMode() === 'cloud'` ⇒ **印章行 / 印面行 / 影像行一律不寫本機**，
       收口點就是下面三個 `save*Rows`（`insertSealRow` / `insertFaceRow` /
       `insertImageRow` 與各服務層回寫**全部經它們** ⇒ 收口在此，不再逐處加門）；
     · **返回成功形狀**（與 `writeCollection` 逐字同形：回傳 `rows`、不回 `false`）——
       既有呼叫方的 `=== false` 判錯、回滾分支、`{ok}` 形狀**一字不改**；
     · `local-dev` 形態**一字不改**（相機 / 本機 dev 的本地行為照舊）；
     · 圖片二進制與展示件緩存（`putImageBinary` / `readImageDataUrl` 一族）**本單不動**
       （讀面性能依賴它）；
     · **本機行不再更新 ⇒ 孤兒行**（雲端快照裡找不到的本機印章行）由
       `withLocalOverlay()` **不再渲染** + `localOrphanSealReadout()` 出計數，
       視圖頂部提示「本機有 N 枚印章不在雲端（已不再顯示）」。
   ============================================================================ */

/** 當前是否「雲模式」⇒ 本機鏡像行**停寫**（唯一判據＝`writeFaceMode()`）。 */
function cloudMirrorWriteSkipped() {
  return writeFaceMode() === WRITE_FACE_MODES.CLOUD
}

export function saveSealRows(rows) {
  if (cloudMirrorWriteSkipped()) return rows
  return writeCollection(STORAGE_KEYS.seals, rows)
}

/* ---------------------------- 印面与影像 ---------------------------- */

export function listFaceRows() {
  return readFaceCollection()
}

export function saveFaceRows(rows) {
  if (cloudMirrorWriteSkipped()) return rows
  return writeCollection(STORAGE_KEYS.faces, rows)
}

/** **影像行读缓存（本单）**：`src` 身份变化即失效（判据同 `collectionReadCache`）。 */
let imageRowsCache = { src: null, rows: null, admin: null }

/* ============================================================================

   **候選行「雲端快照內存 upsert」（本單｜零落盤）
   ----------------------------------------------------------------------------
   背景（本單根因）：`ai-enhance-face` 成功回包的 `row` 由服務端已落庫，但雲模式下
   `saveImageRows` 停寫本機（提交 `b98bc47`）⇒ 整表鏡像步**什麼都沒寫** ⇒
   `listImageRows()` 裡沒有這一行 ⇒ `seals.js::loadImageDataUrl` 取不到 meta ⇒
   回落本機 blobstore ⇒ 右格報「影像二進制不在本地存儲中」。

   口徑（逐條，**只影響內存 / 快照緩存**）：
     · **零落盤**：不寫 localStorage、**不寫 IndexedDB**（本機停寫口徑一字不動）；
       行只存在本模塊的 `Map` 裏，頁面刷新即消失（雲端快照落定後由雲端行接管）；
     · **讀面合併**：`listImageRows()` 讀時把內存行**補在尾部**，身份已在底層行
       （雲端快照 / 本機鏡像）裏的**不重複追加** ⇒ 底層（雲端）優先、**冪等不重行**；
     · **只補缺、不覆蓋**：既有的 `imageRowsCache` 讀緩存失效判據**只多一條**
       （內存代數 `imageRowMemoryGen` 變了才重算），其餘失效點一字未改；
     · `clearLocalDatabase()` 清的是本機存儲 ⇒ **不清這份內存行**（它們是雲端權威行，
       不是本機資料）；讀緩存仍照舊以 `src: null` 失效。
   ============================================================================ */

/** **內存影像行（雲端快照補位）**：身份鍵 → 行；**只在本模塊內存**，永不落盤。 */
const imageRowMemory = new Map()

/** 內存行**代數**（`listImageRows` 讀緩存的失效判據之一；只在真的變動時 +1）。 */
let imageRowMemoryGen = 0

/**
 * 把一行 upsert 進**雲端快照內存緩存**（本單單點；**零落盤**）。
 *
 * 為什麼在數據層：雲模式下 `saveImageRows` 停寫本機（本檔上方「雲模式停寫本機鏡像行」），
 * 而 `loadImageDataUrl` 的雲端分支前提是 `listImageRows()` 找得到該行 ⇒ 需要一個
 * **只影響讀面快照**的補位單點（服務層不得自己另存一份行）。
 *
 * @param {*} row 服務端回包的影像行（已落庫的那一行本身）
 * @returns {boolean} 是否已成立（行非對象 / 無身份鍵 ⇒ `false`；**不拋**）
 */
export function upsertImageRowCache(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const id = overlayIdentityOf(row)
  if (id === '') return false
  const existing = imageRowMemory.get(id)
  if (existing === row) return true /* 逐字同一行 ⇒ 代數不動（冪等；不引發重算）。 */
  imageRowMemory.set(id, row)
  imageRowMemoryGen += 1
  return true
}

/**
 * 讀面合併：底層行（雲端快照 ∪ 本機鏡像）**優先**，內存 upsert 的行**只補缺**
 * （身份已存在 ⇒ 不追加、不覆蓋）；內存為空 ⇒ **原數組原樣交出**（零額外分配）。
 * @param {Array<object>} src 底層影像行（`readCollection` 的產出）
 * @returns {Array<object>} 合併後的行（新數組；`src` 為空且無內存行時原樣返回）
 */
function withImageRowMemoryOverlay(src) {
  if (imageRowMemory.size === 0) return src
  const present = new Set()
  src.forEach((row) => {
    const id = overlayIdentityOf(row)
    if (id) present.add(id)
  })
  const extra = []
  imageRowMemory.forEach((row, id) => {
    if (!present.has(id)) extra.push(row)
  })
  return extra.length === 0 ? src : src.concat(extra)
}

/*
 * **影像行（讀取面）** —— 真源容器 `slice_meta` 的 **讀路徑補缺**。
 *
 * 為什麼要有：切分元數據（張數 / 刀向 / 切位）的真源恰一處 ＝ 行上的 `slice_meta`
 * （`SLICE_META_FIELD`，容器形狀由本檔的 `sliceMetaOf()` 由 `id` ＋ `kind` **確定性派生**）。
 * 落盤面（`ensureSeed()` / `insertImageRow()`）都會補這個鍵，但**雲端快照行不是本機落盤行**
 * （遷移進 `xiai_images` 的文檔只有 `kind` / `width` / `height` / `sha256` / `storage_key` 等
 * 機械欄位，沒有 `slice_meta`）⇒ 讀出來的行缺真源容器，展示層（`SliceImage.vue` 經
 * `sliceMetaOf()`）只能結構化拒絕 ⇒ **線上實據（2026-09-28）：詳情頁「印面影像」塊穩定顯示
 * 「影像暫時無法顯示」，而同桶同源的廣場卡片（走 `<img>` ＋ dataURL，不經切分元數據）能出圖**
 * —— 也就是說這不是桶 / 權限 / 時序問題，而是**讀出來的行缺真源**。
 *
 * 口徑：與落盤補缺**同一份派生函數**（`withSliceMeta`，**已有該鍵的行不覆蓋**）⇒ 種子值、
 * 落盤值、雲端行三者不會漂移；本函數**只讀**，不改寫 localStorage / 不動任何行。
 */
export function listImageRows() {
  /* **本单（读缓存）**：`withSliceMeta` 对**缺 `slice_meta` 的行**（云端快照行、种子行）每次都要
     按 `sha256Hex(id)` 现派生切位 —— 实测单次 `listSeals()` 里 `sha256Hex` 占 **60.2%（15.8 s /
     26.3 s 采样）**，因为 `listImageRows()` 在一轮里被调 2,449 次 × 800 行。改为**底层行换代才重算**
     （`src` 身份变化即失效）；读语义不变（只读、不写存储）。 */
  const src = readCollection(STORAGE_KEYS.images, [])
  /* **本單（內存 upsert 失效）**：`imageRowMemoryGen` 變了（雲端候選行剛補進來）⇒ 重算一次；
     與上面 `src` 身份判據**並列**，不新增任何其它失效時機。
     **影像可见性（2026-11-15 E1 裁定）**：內存補位行**不經** `readCollection` ⇒ 這裡再過一次
     同一個過濾單點（冪等：底層已是可見行原樣透傳）；身份同樣是緩存失效判據之一。 */
  const admin = viewerIsAdmin()
  if (imageRowsCache.src === src && imageRowsCache.gen === imageRowMemoryGen && imageRowsCache.admin === admin) {
    return imageRowsCache.rows
  }
  const merged = withImageRowMemoryOverlay(src)
  const visible = admin || merged.length === 0 ? merged : filterImageRowsForViewer(merged, { isAdmin: false })
  const rows = withSliceMeta(visible)
  imageRowsCache = { src, rows, gen: imageRowMemoryGen, admin }
  return rows
}

export function saveImageRows(rows) {
  if (cloudMirrorWriteSkipped()) return rows
  return writeCollection(STORAGE_KEYS.images, rows)
}

/**
 * **投影侧真源查询（`isImageRowHidden` / `imageRowMarkedStateOf` 共用）**：不经读面过滤地把
 * 某影像行**原样**取回来（`{found, row}`）。
 *
 * 为什么不能用 `listImageRows()`：那两个判据要判「面行指向的那张图**是不是**被藏 / 未标记」，
 * 而读面过滤已经把藏起 / 未标记的行摘掉了 ⇒ 「查不到」与「被藏」不可分辨。
 * 故直接查三处**未过滤**真源：① 内存补位行；② 云端快照原始行；③ 本机镜像行（离线 / 本机形态）。
 * @param {string} imageRowId 影像行 id
 * @returns {{found:boolean, row:object|null}}
 */
function imageRowFactsOf(imageRowId) {
  const id = imageRowId === null || imageRowId === undefined ? '' : String(imageRowId)
  if (id === '') return { found: false, row: null }
  /* ① 內存補位行（雲端候選行剛補進來的那一批）。 */
  const memoryRow = imageRowMemory.get(id)
  if (memoryRow) return { found: true, row: memoryRow }
  /* ② 云端快照的原始行（`readCollection` 的过滤只作用于交出的副本，快照本体未改）。 */
  const cloud = cloudBaseReadOf('images')
  const cloudRows = cloud && Array.isArray(cloud.rows) ? cloud.rows : []
  const cloudHit = cloudRows.find((row) => String((row && (row.id || row._id)) || '') === id)
  if (cloudHit) return { found: true, row: cloudHit }
  if (cloud && cloud.state === 'ready') return { found: false, row: null }
  /* ③ 雲端未接管（`off` / `pending` / `failed`）⇒ 本機鏡像行（離線驗收 / 本機調試用；
     生產雲模式下本機鏡像停寫，本支恆走不到）。 */
  ensureSeed()
  const local = readKey(STORAGE_KEYS.images)
  const localHit = Array.isArray(local) ? local.find((row) => String((row && (row.id || row._id)) || '') === id) : null
  return localHit ? { found: true, row: localHit } : { found: false, row: null }
}

/**
 * **投影侧判据：某影像行是否被可见性藏起**（`resolveShare` 专用；**不吃读面过滤**）。
 * @param {string} imageRowId 影像行 id
 * @returns {boolean} `true` ＝ 该行存在且 `visibility === 'hidden'`；不存在 / 缺键 ⇒ `false`
 */
export function isImageRowHidden(imageRowId) {
  const facts = imageRowFactsOf(imageRowId)
  return facts.found ? isHiddenImageRow(facts.row) : false
}

/**
 * **投影侧判据：某影像行的准入状态**（`resolveShare` 专用；**不吃读面过滤**）。
 *
 * 三态分明（`resolveShare` 必须能区分「未标记」与「读不到」）：
 *   · `{found:true, marked:true}`  ⇒ 已标记（**含哨兵行 `storage === 'bundled'`**，恒真）；
 *   · `{found:true, marked:false}` ⇒ 未标记（缺键旧行亦落此档）⇒ 投影**不得交出该 id**；
 *   · `{found:false, marked:false}` ⇒ 该 id 在三处真源都查不到（如快照未就绪）⇒
 *     **不得据此判「未标记」**（「查不到 ≠ 未标记」，同 `isImageRowHidden` 的既有口径）。
 * @param {string} imageRowId 影像行 id
 * @returns {{found:boolean, marked:boolean}}
 */
export function imageRowMarkedStateOf(imageRowId) {
  const facts = imageRowFactsOf(imageRowId)
  return { found: facts.found, marked: facts.found ? isMarkedImageRow(facts.row) : false }
}

/* ============================================================================
   **清除本機資料（Kevin 2026-11-06「本地不要留數據庫了，直接清掉」）**
   ----------------------------------------------------------------------------
   一次做完兩半：
     ① **localStorage 資料鍵** —— 調 `storage.js::clearLocalDataKeys()`（真源在那裡：
       枚舉、保留清單 `LOCAL_DATA_PRESERVE_KEYS` ＝ 登錄會話 / 帳號憑據 / 主題 / 種子記帳）；
     ② **IndexedDB 全部物件倉** —— **先列庫、再逐庫現列 `objectStoreNames`、再逐倉 `clear()`**
       （**不寫死任何倉名**；`blobstore.js` 的庫名 / 倉名是真源常量，只用來保證本應用自己的
       影像庫一定在枚舉結果裡，不是拿來猜倉名）。
   清完**讀緩存一律失效**（`collectionReadCache` / 影像行 / 印面行 / 種子指紋 / 孤兒計數）
   ⇒ 下一次讀必重讀，不得拿舊快照充數。
   失敗**如實回報**（`ok:false` ＋ 逐項 `messages`），絕不假報成功。
   ============================================================================ */

/** 取 IndexedDB factory（與 `blobstore.js` 同一容錯口徑；不支持 ⇒ `null`）。 */
function idbFactory() {
  if (typeof indexedDB !== 'undefined' && indexedDB) return indexedDB
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB) return globalThis.indexedDB
  return null
}

/** 枚舉本源（origin）下已存在的 IndexedDB 庫名；老實現不支持 `databases()` ⇒ 回空陣列。 */
async function listIndexedDbNames(factory) {
  if (typeof factory.databases !== 'function') return []
  try {
    const list = await factory.databases()
    if (!Array.isArray(list)) return []
    return list.map((entry) => (entry && typeof entry.name === 'string' ? entry.name : '')).filter(Boolean)
  } catch {
    return []
  }
}

/** 打開一個庫（不傳版本＝沿用現有版本；本應用影像庫缺失時按真源補建結構）。 */
function openIndexedDb(factory, name) {
  return new Promise((resolve) => {
    let request
    try {
      request = name === BLOBSTORE_DB_NAME ? factory.open(name, BLOBSTORE_DB_VERSION) : factory.open(name)
    } catch (err) {
      resolve({ ok: false, message: `本機存儲庫打開失敗（${name}）：${(err && err.message) || '未知原因'}` })
      return
    }
    request.onupgradeneeded = () => {
      /* 只對**本應用自己的影像庫**按真源補建物件倉；其它庫不臆造結構。 */
      const db = request.result
      if (name === BLOBSTORE_DB_NAME && !db.objectStoreNames.contains(BLOBSTORE_STORE)) {
        db.createObjectStore(BLOBSTORE_STORE)
      }
    }
    request.onsuccess = () => resolve({ ok: true, db: request.result })
    request.onerror = () =>
      resolve({ ok: false, message: `本機存儲庫打開失敗（${name}）：${(request.error && request.error.message) || '未知原因'}` })
    request.onblocked = () => resolve({ ok: false, message: `本機存儲庫被其它標籤頁佔用（${name}），請關閉其它標籤頁後重試` })
  })
}

/** 清空**一個**物件倉（名字由呼叫方從 `objectStoreNames` 現列現傳）。 */
function clearIndexedDbStore(db, storeName) {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    let tx
    try {
      tx = db.transaction(storeName, 'readwrite')
    } catch (err) {
      done({ ok: false, message: `物件倉「${storeName}」清除失敗：${(err && err.message) || '未知原因'}` })
      return
    }
    try {
      const store = tx.objectStore(storeName)
      const request = store.clear()
      if (request) {
        request.onerror = () =>
          done({ ok: false, message: `物件倉「${storeName}」清除失敗：${(request.error && request.error.message) || '未知原因'}` })
      }
      tx.oncomplete = () => done({ ok: true })
      tx.onabort = () => done({ ok: false, message: `物件倉「${storeName}」清除中止：${(tx.error && tx.error.message) || '存儲空間狀態異常'}` })
      tx.onerror = () => done({ ok: false, message: `物件倉「${storeName}」清除失敗：${(tx.error && tx.error.message) || '未知原因'}` })
    } catch (err) {
      done({ ok: false, message: `物件倉「${storeName}」清除失敗：${(err && err.message) || '未知原因'}` })
    }
  })
}

/**
 * 清空**全部** IndexedDB 物件倉（先列庫 → 逐庫列倉 → 逐倉清；**倉名零硬編碼**）。
 * @returns {Promise<{ok:boolean, available:boolean, databases:Array<{name:string, stores:string[]}>,
 *   cleared:string[], failed:string[], messages:string[]}>}
 */
async function clearAllIndexedDbStores() {
  const factory = idbFactory()
  const report = { ok: false, available: factory !== null, databases: [], cleared: [], failed: [], messages: [] }
  if (!factory) {
    report.messages.push('IndexedDB 不可用（當前環境不支持），本機影像二進制未能清除。')
    return report
  }
  const names = new Set(await listIndexedDbNames(factory))
  /* 兜底：老實現不提供 `databases()` 時，至少覆蓋本應用自己的影像庫（庫名取真源常量）。 */
  names.add(BLOBSTORE_DB_NAME)
  for (const name of names) {
    const opened = await openIndexedDb(factory, name)
    if (!opened.ok) {
      report.failed.push(name)
      report.messages.push(opened.message)
      continue
    }
    const db = opened.db
    let storeNames = []
    try {
      storeNames = Array.from(db.objectStoreNames)
    } catch (err) {
      report.failed.push(name)
      report.messages.push(`本機存儲庫（${name}）的物件倉清單不可讀：${(err && err.message) || '未知原因'}`)
      try {
        db.close()
      } catch {
        /* 關庫失敗不影響已回報的失敗。 */
      }
      continue
    }
    report.databases.push({ name, stores: storeNames.slice() })
    for (const storeName of storeNames) {
      const out = await clearIndexedDbStore(db, storeName)
      if (out.ok) report.cleared.push(`${name}::${storeName}`)
      else {
        report.failed.push(`${name}::${storeName}`)
        report.messages.push(out.message)
      }
    }
    try {
      db.close()
    } catch {
      /* 關庫失敗不影響清除結果。 */
    }
  }
  report.ok = report.failed.length === 0
  if (!report.ok && report.messages.length === 0) report.messages.push('本機影像存儲清除失敗（原因未知）。')
  return report
}

/**
 * **清除本機資料**（管理員入口「清除本機資料」的唯一執行點）。
 * @returns {Promise<{ok:boolean, keys:object, idb:object, messages:string[]}>}
 */
export async function clearLocalDatabase() {
  const report = { ok: false, keys: null, idb: null, messages: [] }
  /* ① localStorage 資料鍵（保留清單見 `storage.js::LOCAL_DATA_PRESERVE_KEYS`）。 */
  const keys = clearLocalDataKeys()
  report.keys = {
    scanned: keys.scanned,
    removed: keys.removed,
    kept: keys.kept,
    failed: keys.failed
  }
  if (!keys.ok) report.messages.push(`本機資料鍵清除失敗（${keys.failed.join('、')}）。`)
  /* ② IndexedDB 全部物件倉。 */
  report.idb = await clearAllIndexedDbStores()
  report.messages.push(...report.idb.messages)
  /* ③ 讀緩存一律失效 ⇒ 下一次讀必重讀（不得拿舊快照充數）。 */
  collectionReadCache.clear()
  imageRowsCache = { src: null, rows: null, admin: null }
  faceRowsCache = { src: null, rows: null }
  SEED_FINGERPRINT_CACHE.clear()
  setOrphanSeals([])
  report.ok = keys.ok && report.idb.ok
  return report
}

/* ============================================================================
   **影像色彩元数据的「读时现判」（K4 收口｜2026-09-21）**
   ----------------------------------------------------------------------------
   背景：`assetmeta.js::imageSize` 从 R-91 起就能给出 `colorType` / `bitDepth` /
   `paletteEntries` / `neutral`（索引色 PNG 可判「8 級灰 / 無彩色 / 位深 4」），
   但**既有影像行**是按老形态落盘的（只有 `colorMode` / `color_mode`）⇒ 落盘面上无字段可判。

   口径（本单硬约束，逐条执行）：
     - **既有行不回填**（不强制大迁移、不动历史值、不写任何一行）；
     - **读取时**若该行缺键 ⇒ **按字节现判**（从影像库取回二进制 → `imageSize`）；
     - **读不出就如实报 `unknown`**（二进制不在库 / 认不出的字节 ⇒ 四键一律 `null`），
     - `source` 字段如实标注该读数的**来历**：`'stored'`（行里已落盘，逐字读回）/
       `'derived'`（本次按字节现判）/ `'unknown'`（二进制不可得 ⇒ 四键全 `null`）。
   本段**只读**（`listImageRows` + `getImageBinary`），**不调用任何写入口**。
   ============================================================================ */

/** 影像色彩元数据的四个**可判键**（K4 落盘口径＝读时现判口径，同一组名字）。 */
export const IMAGE_COLOR_FACT_FIELDS = ['colorType', 'bitDepth', 'paletteEntries', 'neutral']

const ownsColorFact = (row, key) => Object.prototype.hasOwnProperty.call(row || {}, key)

/** 该行是否**四个键都在**（缺任一 ⇒ 视为「既有行」，走现判）。 */
function hasAllColorFacts(row) {
  return IMAGE_COLOR_FACT_FIELDS.every((key) => ownsColorFact(row, key))
}

/** 逐键读回已落盘的值（**缺键如实 `null`**，不用别的键顶替）。 */
function storedColorFacts(row) {
  const out = {}
  IMAGE_COLOR_FACT_FIELDS.forEach((key) => {
    out[key] = ownsColorFact(row, key) ? row[key] : null
  })
  return out
}

const emptyColorFacts = () => {
  const out = {}
  IMAGE_COLOR_FACT_FIELDS.forEach((key) => {
    out[key] = null
  })
  return out
}

/**
 * **单条影像行的色彩元数据读数**：行里已落盘 ⇒ 逐字读回（`source: 'stored'`）；
 * 缺键 ⇒ 按**字节现判**（`source: 'derived'`）；二进制取不回 ⇒ 四键 `null`（`source: 'unknown'`）。
 *
 * **只读**：不写回、不回填、不改任何历史值（本单硬约束）。
 * @param {string} assetId 影像 id（也接受 `stamp_id` 形态的唯一匹配）
 * @returns {Promise<{ok:boolean, id:string, source:'stored'|'derived'|'unknown', facts:object,
 *   reason?:string, message?:string, width?:number, height?:number, colorMode?:string,
 *   bytes?:number, mime?:string}>}
 */
export async function imageColorFacts(assetId) {
  const rows = listImageRows()
  const row = rows.find((item) => item && (item.id === assetId || item.assetId === assetId))
  if (!row) {
    return {
      ok: false,
      id: String(assetId || ''),
      source: 'unknown',
      facts: emptyColorFacts(),
      reason: 'NOT_FOUND',
      message: '影像行不存在，無法判定色彩元數據'
    }
  }
  const id = String(row.id || row.assetId || '')
  if (hasAllColorFacts(row)) {
    return {
      ok: true,
      id,
      source: 'stored',
      facts: storedColorFacts(row),
      width: row.width,
      height: row.height,
      colorMode: row.colorMode || row.color_mode || '',
      bytes: row.bytes,
      mime: row.mime || ''
    }
  }
  /* 既有行（缺键）⇒ 按**字节现判**。取不回二进制 ⇒ 如实 unknown，四键全 null（不猜）。 */
  const bin = await getImageBinary(id)
  if (!bin.ok || !bin.bytes) {
    return {
      ok: false,
      id,
      source: 'unknown',
      facts: emptyColorFacts(),
      reason: bin.reason || 'BINARY_UNAVAILABLE',
      message: '影像二進制不在本地存儲 ⇒ 四鍵如實爲 null（不猜）'
    }
  }
  const size = imageSize(bin.bytes)
  return {
    ok: true,
    id,
    source: 'derived',
    facts: {
      colorType: size.colorType,
      bitDepth: size.bitDepth,
      paletteEntries: size.paletteEntries,
      neutral: size.neutral
    },
    /* 现判出的其余读数一并交出，便于对拍（行里的历史值**一律不改**）。 */
    width: size.width,
    height: size.height,
    colorMode: size.colorMode,
    row_width: row.width,
    row_height: row.height,
    bytes: bin.bytesLength,
    mime: bin.mime || ''
  }
}

/**
 * **全量影像行的色彩元数据读数**（既有行**读时现判**，不回填）。逐行 `source` 如实标注，
 * 供「数据面是否可判」的自证与排障。
 * @returns {Promise<{ok:boolean, total:number, rows:object[], counts:object, unavailable:string[]}>}
 */
export async function listImageRowsWithColorFacts() {
  const rows = listImageRows()
  const out = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    /* 顺序逐条（`await` 在循环内）⇒ 读数与行一一对应，不并发乱序。 */
    const facts = await imageColorFacts(row.id || row.assetId)
    out.push({
      id: String(row.id || row.assetId || ''),
      stamp_id: row.stamp_id || '',
      kind: row.kind || '',
      source: facts.source,
      facts: facts.facts,
      width: row.width,
      height: row.height,
      colorMode: row.colorMode || row.color_mode || '',
      reason: facts.reason || ''
    })
  }
  const counts = { stored: 0, derived: 0, unknown: 0 }
  out.forEach((item) => {
    counts[item.source] = (counts[item.source] || 0) + 1
  })
  return {
    ok: true,
    total: out.length,
    rows: out,
    counts,
    unavailable: out.filter((item) => item.source === 'unknown').map((item) => item.id)
  }
}

/* ============================================================================
   **读路径回落（R-30 / R-31 / R-32｜兼容旧数据，只读、绝不写）**
   ----------------------------------------------------------------------------
   为什么需要回落：库内既有行是按**旧形态**落盘的（印面行可能没有 `seal_type`、
   印章行可能没有 `material`、印面行一律没有 `face_style`）。回落**只改变读出的值**，
   回落方向（冻结契约）：
     - 【印面内容】印面行 `seal_type` 空 ⇒ 回落**该印章行**的 `seal_type` 镜像；仍空 ⇒ `''`；
     - 【印面风格】**无回落**（新字段；旧行一律 `''`）；
     - 【材质】印章行 `material` 空 ⇒ 回落**主印面**（`kind = FACE`，取第一个）的旧
       `material`；仍空 ⇒ `''`。
   三个函数都是**纯函数**（不读存储、不写存储），供 `services/seals.js` 的视图模型与
   聚合筛选复用同一套口径。

   印面中，**存储顺序第一个**」（＝既有实现的现状；旧数据下与「最早创建」结果一致，故数据
   不反向改写）。这条规则**只在本文件实现一次**（`primaryFaceIn`），五处消费方
   （`sealMaterialValue` / `writeFixedAttributes` / `services/seals.js::primaryFaceOf` /
   `services/seals.js::faceLabelOf` / `services/seals.js::listSeals`）一律调用它，
   ============================================================================ */

/** 非空判定：`null` / `undefined` / 仅空白 一律算「空」（空值才触发回落）。 */
function hasText(value) {
  return value !== null && value !== undefined && String(value).trim() !== ''
}

/** 取文本原值（**不去空白、不归一** —— 读路径不得改写既有值的形态）。 */
function rawText(value) {
  return value === null || value === undefined ? '' : String(value)
}

/**
 * 【印面内容】读值：印面行 `seal_type` 空 ⇒ 回落该印章行的 `seal_type` 镜像 ⇒ 仍空 ⇒ `''`。
 * **不做值域校验**（R-21 / R-32：旧值如 `吉語印` / `鑒藏印` / `閒章` 必须照读不误）。
 * @param {object|null} faceRow 印面行（缺失 ⇒ 只用印章行镜像）
 * @param {object|null} sealRow 所属印章行（镜像来源）
 */
export function faceContentValue(faceRow, sealRow) {
  const onFace = faceRow ? faceRow.seal_type : ''
  if (hasText(onFace)) return rawText(onFace)
  return rawText(sealRow ? sealRow.seal_type : '')
}

/**
 * 【印面风格】读值：**无回落** —— 只读印面行 `face_style`，缺失 / 空 ⇒ `''`
 * （旧行没有该字段；**不得**回落 `seal_style` 或印章行 —— 那是另一套口径的旧字段）。
 */
export function faceStyleValue(faceRow) {
  const onFace = faceRow ? faceRow.face_style : ''
  return hasText(onFace) ? rawText(onFace) : ''
}

/**
 * 【大類】读值：**无回落** —— 只读印面行 `seal_class`，缺失 / 空 ⇒ `''`
 * （**不得**从印章行或其它键取任何值 —— 那会等于编造；旧行一律无该键）。
 */
export function sealClassValue(faceRow) {
  const onFace = faceRow ? faceRow.seal_class : ''
  return hasText(onFace) ? rawText(onFace) : ''
}

/**
 * 主印面（**R-44 冻结口径 ＋ 本單 `is_primary` 优先**）：给定一串印面（**原始行或视图模型皆可**，
 * 只要带 `kind`），取主印面；一个 `FACE` 都没有 ⇒ `null`。
 *
 * 取值顺序（**逐级回落，只在有据可依时前进**）：
 *   ① `kind = 'FACE'` 且 `is_primary === true` 的行 ⇒ **主印面**（服务端新行可能带该键）；
 *   ② 旧行没有 `is_primary` ⇒ 取 `face_no` **最小**的 `FACE` 行（`face_no` 缺失 / 非数值的行
 *      不参与比较）；
 *   ③ 连 `face_no` 都没有（历史种子）⇒ 沿用「**存储顺序第一个 `FACE`**」（改前口径，行为不变）。
 *
 * 口径纪律：本函数**只做这一件事**（选主印面），调用方自行负责把序列限定在该印章范围内。
 * 收敛的就是这条规则：`sealMaterialValue` / `writeFixedAttributes` /
 * `services/seals.js::primaryFaceOf` / `services/seals.js::faceLabelOf` /
 * `services/seals.js::listSeals` 五处一律调它，**不得各自再写一份 `find(kind === 'FACE')`**。
 * @param {Array<object>} rows 印面序列（原始行 / 视图模型）
 * @returns {object|null} 主印面（无 `FACE` 时 `null`）
 */
export function primaryFaceIn(rows) {
  const list = Array.isArray(rows) ? rows : []
  const faces = list.filter((row) => row && row.kind === FACE_KIND.FACE)
  if (faces.length === 0) return null
  /* ① 服务端显式主印面（`is_primary` 只认真值三种形态：`true` / `'true'` / `1`）。 */
  const flagged = faces.find(
    (row) => row.is_primary === true || row.is_primary === 'true' || row.is_primary === 1
  )
  if (flagged) return flagged
  /* ② 旧行没有 `is_primary` ⇒ 按 `face_no` 最小兼容。 */
  let best = null
  let bestNo = Infinity
  faces.forEach((row) => {
    const no = Number(row.face_no)
    if (!Number.isFinite(no)) return
    if (no < bestNo) {
      bestNo = no
      best = row
    }
  })
  if (best) return best
  /* ③ 历史行无 `face_no` ⇒ 存储顺序第一个 `FACE`（**改前口径逐字不变**）。 */
  return faces[0]
}

/**
 * 【材质】读值（**印章级**，R-32）：印章行 `material` 空 ⇒ 回落**主印面**（`kind = FACE`
 * 的第一个）的旧 `material` ⇒ 仍空 ⇒ `''`。
 * @param {object|null} sealRow 印章行（真源）
 * @param {Array<object>} [faceRows] 该印章的印面行；缺省则自行按印章读取
 */
export function sealMaterialValue(sealRow, faceRows) {
  const onSeal = sealRow ? sealRow.material : ''
  if (hasText(onSeal)) return rawText(onSeal)
  const rows = Array.isArray(faceRows)
    ? faceRows
    : sealRow
      ? listFaceRows().filter((row) => (row.sealId || row.stamp_id) === (sealRow.stamp_id || sealRow.id))
      : []
  const primary = primaryFaceIn(rows)
  const onFace = primary ? primary.material : ''
  return hasText(onFace) ? rawText(onFace) : ''
}

/* -------------------------------- 用户 -------------------------------- */

export function listUserRows() {
  return readCollection(STORAGE_KEYS.users, [])
}

export function saveUserRows(rows) {
  return writeCollection(STORAGE_KEYS.users, rows)
}

/* ------------------------------ 业务集合 ------------------------------ */

/**
 * 读勘误。旧装里可能残留旧枚举字面值 `APPROVED`，
 * 这里统一归一为规范冻结的 `ACCEPTED` 并**回写落盘**，
 * 否则旧数据会变成不可识别的状态。
 */
export function listCorrectionRows() {
  const rows = readCollection(STORAGE_KEYS.corrections, [])
  let migrated = false
  const next = rows.map((row) => {
    const status = normalizeCorrectionStatus(row.status)
    if (status === row.status) return row
    migrated = true
    return { ...row, status, status_migrated_from: row.status }
  })
  if (migrated) writeCollection(STORAGE_KEYS.corrections, next)
  return next
}

export function saveCorrectionRows(rows) {
  return writeCollection(STORAGE_KEYS.corrections, rows)
}

/**
 * 读**公开勘误投影行**（云端公开只读集合 `xiai_corrections_public` 的读面）。
 *
 * 读序与既有集合一致（`readCollection`）：云端 `ready` ⇒ 云端快照 ∪ 本机同 `_id` 覆盖；
 * 其余 ⇒ 本机 `corrections-public` 键。行是**已采纳勘误的公开投影**（`status` 缺键按
 * `ACCEPTED` 归一，见 `cloudbase.js::normalizePublicCorrectionRow`），**只在展示面使用**。
 * 本函数**只读**（不灌种子、不写存储）。
 */
export function listPublicCorrectionRows() {
  return readCollection(STORAGE_KEYS.correctionsPublic, [])
}

/**
 * 读**公开投影行的本机镜像**（**只读本机 `corrections-public` 键**，不过云端快照）。
 * 用途：采纳写面同步镜像时做**幂等 upsert**（按 `id` 覆盖）——若走
 * `listPublicCorrectionRows()`（含云端行）会把云端行一并写回本机键，故此处只读本机。
 */
export function listPublicCorrectionMirrorRows() {
  const rows = readKey(STORAGE_KEYS.correctionsPublic)
  return Array.isArray(rows) ? rows : []
}

/** 写**公开投影行的本机镜像**（整键覆盖写；调用方负责先合并成幂等结果）。 */
export function savePublicCorrectionRows(rows) {
  return writeCollection(STORAGE_KEYS.correctionsPublic, rows)
}

/**
 * 读**采信（採信）私有行的本机镜像**（**只读本机 `endorsements` 键**）。
 * 用途：本机判定「我是否已对该 `(faceId, field, value)` 采信」（幂等 / 按钮态）；
 * 行是**本人**的采信行（含 `user_id`），**不是**公开面。云端权威行落在私有集合
 * `xiai_endorsements`（只能由云函数写）。
 */
export function listEndorsementRows() {
  const rows = readKey(STORAGE_KEYS.endorsements)
  return Array.isArray(rows) ? rows : []
}

/** 写**采信私有行的本机镜像**（整键覆盖写；调用方负责先合并成幂等结果）。 */
export function saveEndorsementRows(rows) {
  return writeCollection(STORAGE_KEYS.endorsements, rows)
}

/**
 * 读**值级公开摘要行**（云端公开只读集合 `xiai_correction_summaries` 的读面）。
 *
 * 读序与既有集合一致（`readCollection`）：云端 `ready` ⇒ 云端快照 ∪ 本机同 `_id` 覆盖；
 * 其余 ⇒ 本机 `correction-summaries` 键。行是**值级公开摘要**（`submits` / `endorses` /
 * `status` / `submitter_uids`；**零手机号**、uid 允许），**详情页候选值列表的唯一数据源**
 * ⇒ 跨浏览器可见（它不依赖本机 `corrections` 镜像）。本函数**只读**（不灌种子、不写存储）。
 */
export function listCorrectionSummaryRows() {
  return readCollection(STORAGE_KEYS.correctionSummaries, [])
}

/**
 * 读**值级公开摘要行的本机镜像**（**只读本机 `correction-summaries` 键**，不过云端快照）。
 * 用途：写面同步镜像时做**幂等 upsert**（按 `_id` / `(faceId,field,value)` 覆盖）。
 */
export function listCorrectionSummaryMirrorRows() {
  const rows = readKey(STORAGE_KEYS.correctionSummaries)
  return Array.isArray(rows) ? rows : []
}

/** 写**值级公开摘要行的本机镜像**（整键覆盖写；调用方负责先合并成幂等结果）。 */
export function saveCorrectionSummaryRows(rows) {
  return writeCollection(STORAGE_KEYS.correctionSummaries, rows)
}

/* ============================================================================
   **印人（person）集合读写（person-model-draft-v0.1 §2 / §3）**
   ----------------------------------------------------------------------------
   新增两集合：`xiai_persons`（正式印人 / A 支）与 `xiai_person_proposals`（提案 / 审核行）。
   **单写者（冻结）**：`xiai_persons` **只经采纳路径**产生（`services/persons.js` 的采纳分支）；
   **不开放任何直写入口**（含管理员直写 ⇒ `FORBIDDEN` ＋ 零写入）。
   显示名派生**恰一处**（`personDisplayName`）＋ 作者显示名链**恰一处**（`resolveAuthorName`）
   —— 卡片 / 详情 / 导出 / 文本导出**一律经它**，**零第二套名表**。
   **本机键登记（按现态校正）**：全工程「存储键登记表」的唯一落点 ＝ `data/storage.js::STORAGE_KEYS`
   —— 现态**已登记两枚新键**：`persons` 与 `personProposals`（真实键名 `persons` /
   `person-proposals`），登记表**共 23 项**（既往 21 ＋ 本模型 2）。本处本机键名常量与
   `STORAGE_KEYS` 同名同值；读写仍经 `readCollection` / `writeCollection`（键在 `xiai:v1:` 命名空间下）。
   ============================================================================ */

/** 正式印人本机集合键（真实键名 `xiai:v1:persons`；代际登记见本节头注）。 */
const PERSON_COLLECTION_KEY = 'persons'

/** 印人提案 / 审核行本机集合键（真实键名 `xiai:v1:person-proposals`）。 */
const PERSON_PROPOSAL_COLLECTION_KEY = 'person-proposals'

/** 读正式印人行（云模式 ⇒ 云端快照；否则本机）。 */
export function listPersonRows() {
  return readCollection(PERSON_COLLECTION_KEY, [])
}

/** 写正式印人行（**仅采纳路径调用**；低层无直写入口）。 */
export function savePersonRows(rows) {
  return writeCollection(PERSON_COLLECTION_KEY, rows)
}

/** 读印人提案行。 */
export function listPersonProposalRows() {
  return readCollection(PERSON_PROPOSAL_COLLECTION_KEY, [])
}

/** 写印人提案行。 */
export function savePersonProposalRows(rows) {
  return writeCollection(PERSON_PROPOSAL_COLLECTION_KEY, rows)
}

/* ============================================================================
   **出版社（publisher）集合读写（xiai.spec §3.107 / §4.1.22｜v1.133 入册）
   ----------------------------------------------------------------------------
   落点 ＝ 新集合 `xiai_publishers`（集合清單 30 → 31；`xiai_` 前綴）的**本機鏡像**
   （真实键名 `xiai:v1:publishers`；**代际登记**见 `data/storage.js::STORAGE_KEYS` 的
   `publishers` 项 —— 全工程「存储键登记表」唯一落点仍是那一处，本处只放同名同值的常量）。
   · 行面 ＝ **14 業務鍵 ＋ `_id`**（逐字 §3.107.2 冻结表；`_id = code` 恒等、`^PB[0-9]{9}$`）；
     影子库侧对侧集合 ＝ `feicui_publishers`（另加 `_shadow`），**不进本键**。
   · **读写只经本节两个助手**（服务层 `services/publishers.js` 是唯一业务入口）；
     **不在数据层做任何判权 / 值域判定**（判权在服务层 `isAdmin`，值域门在服务层）。
   · 本集合**已登记进** `cloudbase.js::CLOUD_COLLECTIONS`（`publishers: 'xiai_publishers'`，
     与云函数侧 `COLLECTIONS.publishers` 逐字同值）；云读面**逐集合降级**（集合不存在 / 查询抛错
     ⇒ **仅本集合**置空集 ＋ 诊断量 `publishers_unavailable`，**不回落整轮、不阻断其它集合**，
     口径见 xiai.spec §3.107.7）⇒ 云端未建集合时本机镜像仍是该集合的兜底读面，
     如实登记、不假装云端有行。
   ============================================================================ */

/** 出版社本机集合键（真实键名 `xiai:v1:publishers`；代际登记见 `storage.js::STORAGE_KEYS`）。 */
const PUBLISHER_COLLECTION_KEY = 'publishers'

/** 读出版社行（本机镜像；云读面已接管 `publishers` ⇒ 走既有 `readCollection`（云快照 ∪ 本机覆盖层），
 *  集合不存在时按上条逐集合降级回本机镜像，键面与行为与其余集合一字同）。 */
export function listPublisherRows() {
  return readCollection(PUBLISHER_COLLECTION_KEY, [])
}

/** 写出版社行（**唯一写点**＝服务层 `upsertPublisher` / `addIsbnCode` / `removeIsbnCode`）。 */
export function savePublisherRows(rows) {
  return writeCollection(PUBLISHER_COLLECTION_KEY, rows)
}

/* ---------------------------------------------------------------------------
   **印人批 2 前置（v1.54｜§3.54.14 〜 §3.54.16 / §4.1.16）：外部批量导入行 ＋ 单写者门**
   ---------------------------------------------------------------------------
   · `xiai_person_imports` 的**本机镜像**（键 `person-imports`）：只经「外部批量导入」通道与
     采纳路径写 —— 低层读取 / 写入助手**仅供该通道调用**，**不开放任何直写入口**；
   · 幂等键 ＝ `source_person_id`（采纳落 `xiai_persons` 时按它幂等；重复采纳**不改写既有行**）；
   · **直写门**：任何绕过导入通道 / 采纳路径的直写（含**管理员直写**）一律
     `FORBIDDEN` ＋ **零写入**（沿 §3.54.3 / §3.54.16）。
   --------------------------------------------------------------------------- */

/** 外部导入行本机集合键（真实键名 `xiai:v1:person-imports`）。 */
const PERSON_IMPORT_COLLECTION_KEY = 'person-imports'

/** 读外部导入行（云模式 ⇒ 云端快照；否则本机）。 */
export function listPersonImportRows() {
  return readCollection(PERSON_IMPORT_COLLECTION_KEY, [])
}

/** 写外部导入行（**仅外部导入通道与采纳路径调用**；低层无直写入口）。 */
export function savePersonImportRows(rows) {
  return writeCollection(PERSON_IMPORT_COLLECTION_KEY, rows)
}

/**
 * **两集合的单写者面（硬要求｜§3.54.3 / §3.54.14 / §3.54.16）**：`xiai_persons` 与
 * `xiai_person_imports` **均只经采纳路径 / 外部导入通道写** —— **不开放任何直写入口**
 * （**含管理员直写**）。任何试图「直接写这两集合」的入口经本门 ⇒ `FORBIDDEN` ＋ **零写入**。
 * 返回值恒为 `null`（该键不属单写者集合，交由既有读写路径）或结构化拒绝对象。
 * @param {string} collectionKey 集合键（`persons` / `person-imports`）
 * @returns {null|{ok:false, reason:'FORBIDDEN', message:string}} 放行 ⇒ `null`
 */
export function personDirectWriteDenial(collectionKey) {
  const key = collectionKey === null || collectionKey === undefined ? '' : String(collectionKey).trim()
  if (key === PERSON_COLLECTION_KEY || key === PERSON_IMPORT_COLLECTION_KEY) {
    return {
      ok: false,
      reason: 'FORBIDDEN',
      message:
        `集合（${key}）為單寫者：只經採納路徑 / 外部導入通道寫，不開放任何直寫入口` +
        `（含${ADMIN_LABEL}直寫）⇒ 已拒絕；本次零寫入。`
    }
  }
  return null
}

/** 按 `source_person_id` 取正式印人行（**采纳幂等键**；未命中 ⇒ `null`）。 */
export function personBySourceId(sourcePersonId) {
  const id = sourcePersonId === null || sourcePersonId === undefined ? '' : String(sourcePersonId).trim()
  if (!id) return null
  return (
    listPersonRows().find((row) => row && String(row.source_person_id || '') === id) || null
  )
}

/** 按 `source_person_id` 取导入行（幂等 / 去重用；未命中 ⇒ `null`）。 */
export function personImportBySourceId(sourcePersonId) {
  const id = sourcePersonId === null || sourcePersonId === undefined ? '' : String(sourcePersonId).trim()
  if (!id) return null
  return (
    listPersonImportRows().find((row) => row && String(row.source_person_id || '') === id) || null
  )
}

/* ---------------------------------------------------------------------------
   **印章批 3 前置（v1.55｜§3.55 ＋ §4.1.17）：印章外部批量導入行 ＋ 單寫者門**
   ---------------------------------------------------------------------------
   · `xiai_seal_imports` 的**本機鏡像**（鍵 `seal-imports`）：只經「外部批量導入」通道與
     管理員採納路徑寫 —— 低層讀取 / 寫入助手**僅供該通道調用**，**不開放任何直寫入口**；
   · 冪等鍵 ＝ `source` ＋ `source_seal_id`（採納落 `xiai_seals` 時按它冪等；
     重複採納**不改寫既有行**）；
   · **直寫門**：任何繞過導入通道 / 採納路徑的直寫（含**管理員直寫**）一律
     `FORBIDDEN` ＋ **零寫入**（沿 §3.55.4 / §3.55.5 / §3.55.10）。
   --------------------------------------------------------------------------- */

/** 印章外部導入行本機集合鍵（真實鍵名 `xiai:v1:seal-imports`）。 */
const SEAL_IMPORT_COLLECTION_KEY = 'seal-imports'

/** 讀印章外部導入行（云模式 ⇒ 云端快照；否則本機）。 */
export function listSealImportRows() {
  return readCollection(SEAL_IMPORT_COLLECTION_KEY, [])
}

/** 寫印章外部導入行（**僅外部導入通道與管理員採納路徑調用**；低層無直寫入口）。 */
export function saveSealImportRows(rows) {
  return writeCollection(SEAL_IMPORT_COLLECTION_KEY, rows)
}

/**
 * **印章導入集合的單寫者面（硬要求｜§3.55.4 / §3.55.5 / §3.55.10）**：`xiai_seal_imports`
 * **只經管理員採納路徑 / 外部導入通道寫** —— **不開放任何直寫入口**（**含管理員直寫**）。
 * 任何試圖「直接寫本集合」的入口經本門 ⇒ `FORBIDDEN` ＋ **零寫入**。
 * 返回值恆為 `null`（該鍵不屬單寫者集合，交由既有讀寫路徑）或結構化拒絕對象。
 * @param {string} collectionKey 集合鍵（`seal-imports`）
 * @returns {null|{ok:false, reason:'FORBIDDEN', message:string}} 放行 ⇒ `null`
 */
export function sealImportDirectWriteDenial(collectionKey) {
  const key = collectionKey === null || collectionKey === undefined ? '' : String(collectionKey).trim()
  if (key === SEAL_IMPORT_COLLECTION_KEY) {
    return {
      ok: false,
      reason: 'FORBIDDEN',
      message:
        `集合（${key}）為單寫者：只經${ADMIN_LABEL}採納路徑 / 外部導入通道寫，不開放任何直寫入口` +
        `（含${ADMIN_LABEL}直寫）⇒ 已拒絕；本次零寫入。`
    }
  }
  return null
}

/** 冪等鍵归一：`{ source, sourceSealId }`（`source` 可空，`source_seal_id` 必有）。 */
function sealSourceKeyOf(source, sourceSealId) {
  const s = source === null || source === undefined ? '' : String(source).trim()
  const sid = sourceSealId === null || sourceSealId === undefined ? '' : String(sourceSealId).trim()
  return { source: s, sourceSealId: sid }
}

/** 按 `source` ＋ `source_seal_id` 取導入行（幂等 / 去重用；未命中 ⇒ `null`）。 */
export function sealImportBySourceKey(source, sourceSealId) {
  const { source: s, sourceSealId: sid } = sealSourceKeyOf(source, sourceSealId)
  if (!sid) return null
  return (
    listSealImportRows().find(
      (row) =>
        row &&
        String(row.source_seal_id || '') === sid &&
        String(row.source || '') === s
    ) || null
  )
}

/** 按 `source` ＋ `source_seal_id` 取已採納的正式印章行（採納冪等鍵；未命中 ⇒ `null`）。 */
export function sealBySourceKey(source, sourceSealId) {
  const { source: s, sourceSealId: sid } = sealSourceKeyOf(source, sourceSealId)
  if (!sid) return null
  return (
    listSealRows().find(
      (row) =>
        row &&
        String(row.source_seal_id || '') === sid &&
        String(row.source || '') === s
    ) || null
  )
}

/* ---------------------------------------------------------------------------
   **item 通道切片 A（v1.61）：正式印谱（item）＋ 印谱外部批量導入行 ＋ 單寫者門**
   ---------------------------------------------------------------------------
   · `xiai_items`（正式）／ `xiai_item_imports`（導入暫存）的**本機鏡像**：只經「外部批量導入」
     通道與管理員採納路徑寫 —— 低層讀取 / 寫入助手**僅供該通道調用**，**不開放任何直寫入口**；
   · 冪等鍵 ＝ `source_item_id`（採納落 `xiai_items` 時按它冪等；重複採納**不改寫既有行**）；
   · **直寫門**：任何繞過導入通道 / 採納路徑的直寫（含**管理員直寫**）一律
     `FORBIDDEN` ＋ **零寫入**。
   --------------------------------------------------------------------------- */

/** 正式印谱本机集合键（真实键名 `xiai:v1:items`；与云键 `items` 同名）。 */
const ITEM_COLLECTION_KEY = 'items'

/** 印谱外部導入行本机集合键（真实键名 `xiai:v1:item-imports`；云键 `itemImports`）。 */
const ITEM_IMPORT_COLLECTION_KEY = 'item-imports'

/** 讀正式印谱行（云模式 ⇒ 云端快照；否則本機）。 */
export function listItemRows() {
  return readCollection(ITEM_COLLECTION_KEY, [])
}

/** 寫正式印谱行（**僅採納路徑調用**；低層無直寫入口）。 */
export function saveItemRows(rows) {
  return writeCollection(ITEM_COLLECTION_KEY, rows)
}

/** 讀印谱外部導入行（云模式 ⇒ 云端快照；否則本機）。 */
export function listItemImportRows() {
  return readCollection(ITEM_IMPORT_COLLECTION_KEY, [])
}

/** 寫印谱外部導入行（**僅外部導入通道與採納路徑調用**；低層無直寫入口）。 */
export function saveItemImportRows(rows) {
  return writeCollection(ITEM_IMPORT_COLLECTION_KEY, rows)
}

/**
 * **两集合的單寫者面（硬要求）**：`xiai_items` 與 `xiai_item_imports` **均只經採納路徑 /
 * 外部導入通道寫** —— **不開放任何直寫入口**（**含管理員直寫**）。任何試圖「直接寫這兩集合」
 * 的入口經本門 ⇒ `FORBIDDEN` ＋ **零寫入**。
 * 返回值恒為 `null`（該鍵不屬單寫者集合，交由既有讀寫路徑）或結構化拒絕對象。
 * @param {string} collectionKey 集合键（`items` / `item-imports`）
 * @returns {null|{ok:false, reason:'FORBIDDEN', message:string}} 放行 ⇒ `null`
 */
export function itemDirectWriteDenial(collectionKey) {
  const key = collectionKey === null || collectionKey === undefined ? '' : String(collectionKey).trim()
  if (key === ITEM_COLLECTION_KEY || key === ITEM_IMPORT_COLLECTION_KEY) {
    return {
      ok: false,
      reason: 'FORBIDDEN',
      message:
        `集合（${key}）為單寫者：只經採納路徑 / 外部導入通道寫，不開放任何直寫入口` +
        `（含${ADMIN_LABEL}直寫）⇒ 已拒絕；本次零寫入。`
    }
  }
  return null
}

/** 按 `source_item_id` 取正式印谱行（**採納冪等鍵**；未命中 ⇒ `null`）。 */
export function itemBySourceId(sourceItemId) {
  const id = sourceItemId === null || sourceItemId === undefined ? '' : String(sourceItemId).trim()
  if (!id) return null
  return listItemRows().find((row) => row && String(row.source_item_id || '') === id) || null
}

/** 按 `source_item_id` 取導入行（幂等 / 去重用；未命中 ⇒ `null`）。 */
export function itemImportBySourceId(sourceItemId) {
  const id = sourceItemId === null || sourceItemId === undefined ? '' : String(sourceItemId).trim()
  if (!id) return null
  return (
    listItemImportRows().find((row) => row && String(row.source_item_id || '') === id) || null
  )
}

/**
 * **影像引用存在性讀面（§3.55.6｜复用既有影像讀面、不新增第二套讀法）**：
 * 在**既有** `images` 讀面（`listImageRows`，即 `xiai_images`）中按（摘要 / 內容尋址鍵）
 * 查引用對象；命中 ⇒ 回該行，否則 ⇒ `null`（缺引用 ⇒ 採納時該條拒絕 ＋ 零寫入）。
 * @param {{image_sha256?:string, image_storage_key?:string}} ref 影像引用（鍵 / 摘要）
 * @returns {object|null}
 */
export function imageRowByRef(ref) {
  const r = ref && typeof ref === 'object' ? ref : {}
  const sha = String(r.image_sha256 === undefined || r.image_sha256 === null ? '' : r.image_sha256).trim()
  const key = String(r.image_storage_key === undefined || r.image_storage_key === null ? '' : r.image_storage_key).trim()
  if (!sha && !key) return null
  return (
    listImageRows().find(
      (row) =>
        row &&
        ((sha && String(row.sha256 || '') === sha) || (key && String(row.storage_key || '') === key))
    ) || null
  )
}

/* **採納路徑複用既有 id 派生（既有實現，非第二套）**：印章編號（**R-5 起 ＝ `sid`**，
   5 位 base-22，由 `seal_no` 重算）與印面編號（`<stampId>-<FACE|EDGE><序>`；`stampSerial`
   對 5 位字母輸入的退化形態**已登記為允許並存**）的派生真源仍在下方既有函數
   （本處只把它們導出，**不另寫一份**）。
   **補未落項（窄單）**：導入採納的本機鏡像路徑（`services/seals.js::buildAcceptedSeal`）
   需要**同一件**的號源規劃 ⇒ 一併導出 `reserveSealNo` / `planFaceNumbers`（仍不另寫第二套）。 */
export { nextSealStampId, nextFaceId, reserveSealNo, planFaceNumbers }

/** 取数组首非空文本（`字` / `号` 等数组的取首值口径）。 */
function firstTextOf(list) {
  if (!Array.isArray(list)) return ''
  const hit = list.find((item) => hasText(item))
  return hit ? String(hit) : ''
}

/**
 * **印人显示名派生（单点，冻结；§2「派生不落盘」）**：
 *   **CARD 优先**（`family_name + given_name` → 缺则 `name` → 缺则 `courtesy_name`（字）→
 *   缺则 `art_name`（號））；CARD 未就绪 / 无此人 ⇒ **本地字段同一条链**（fallback）；
 *   皆空 ⇒ `''`（上屏一律回「佚名」）。
 *
 * **同步、零 `await`**（本函数在渲染路径上被每张卡调用）：只读 `services/personCards.js`
 * 的**已加载索引快照**；快照到位时该快照是 `shallowRef` ⇒ 读它的 `computed` 自动重算重渲。
 *
 * **落第二份显示名 ⇒ 判负**：本函数是**唯一**派生点，**不得**在 persons 行或印章行落
 * 第二份显示名 / 引用副本。
 * @param {object|null} row 印人行（带 `id` / `code` 即可定位 CARD 索引行）
 * @returns {string} 派生显示名（皆空 ⇒ `''`）
 */
export function personDisplayName(row) {
  if (!row || typeof row !== 'object') return ''
  /* ① CARD（主存储）：索引行按本地编号 `id` → `card_id` 映射，命中则用其姓 / 名 / 字 / 號。 */
  const attrs = personAttributesOf(row)
  if (attrs) {
    /* **2026-11-15｜繁体优先**：`family_name_cht` / `given_name_cht` 是 xiai 专用繁体面，
       旧 `family_name` / `given_name` 属「简体标识面」（jiapu 等其它项目用，可能被写成简体）
       ⇒ 显示名一律先吃 `*_cht`，**仅在尚未回填时**回落旧字段。 */
    const chtFamily = hasText(attrs.family_name_cht) ? String(attrs.family_name_cht) : ''
    const chtGiven = hasText(attrs.given_name_cht) ? String(attrs.given_name_cht) : ''
    const cardFull = `${chtFamily || (hasText(attrs.family_name) ? String(attrs.family_name) : '')}${
      chtGiven || (hasText(attrs.given_name) ? String(attrs.given_name) : '')
    }`
    if (cardFull) return cardFull
    if (hasText(attrs.name)) return String(attrs.name)
    if (hasText(attrs.courtesy_name)) return String(attrs.courtesy_name)
    if (hasText(attrs.art_name)) return String(attrs.art_name)
  }
  /* `?cardsOnly=1`（仅调试用，规范待登记）：CARD 缺席 ⇒ 不显示（不回退本地字段）。 */
  if (cardsOnlyMode()) return ''
  /* ② 本地 fallback（**既有口径一字未改**）。 */
  const family = hasText(row.family_name) ? String(row.family_name) : ''
  const given = hasText(row.given_name) ? String(row.given_name) : ''
  const full = `${family}${given}`
  if (full) return full
  const courtesy = firstTextOf(row.courtesy_names)
  if (courtesy) return courtesy
  return firstTextOf(row.art_names)
}

/**
 * 按 `id` / `code` / 九位 CARD 编号（`card_id`）取正式印人行（未命中 ⇒ `null`）。
 *
 * **三种编号同一口径、恰一处判定**：本地 `PR` 号（`id` ／ `code`）与 CARD 九位号（`card_id`）
 * 在引用字段里**等价**（服务端 `createSealUpload` / 勘误提交两者都认）⇒ 客户端前置门必须同认，
 * 否则「作者填九位 CARD 号」会被误判为「庫中沒有對應的印人」。空值（`''` / `null` /
 * `undefined` / 缺省 `card_id`）**一律不匹配**（先归一成空串即返回 `null`，不进匹配）。
 */
export function personById(personId) {
  const id = personId === null || personId === undefined ? '' : String(personId).trim()
  if (!id) return null
  return (
    listPersonRows().find(
      (row) =>
        row &&
        (String(row.id || '') === id ||
          String(row.code || '') === id ||
          String(row.card_id || '') === id)
    ) || null
  )
}

/** 该 id 是否指向库中既有正式印人（**引用值域门**用；纯读）。 */
export function personExistsById(personId) {
  return personById(personId) !== null
}

/**
 * **作者引用值域门（§4.1｜写前判定 ＋ 零写入）**：非空引用必须指向库中**既有**正式印人。
 * 空值 ⇒ 合法（作者**选填**）。reason 取**既有冻结字面值**（`NOT_FOUND`）——**不新增任何
 * reason 字面值**（沿 §3.12.10 / §3.25.10 冻结表）。
 * @returns {null|{ok:false, reason:'NOT_FOUND', message:string}} 放行 ⇒ `null`
 */
export function personReferenceDenial(personId) {
  const id = personId === null || personId === undefined ? '' : String(personId).trim()
  if (!id) return null
  /* **临时 id 不可引用**（本单硬口径）：`tmp-` 前缀是前端本机镜像的暂存行编号、不是正式
     印人号（通常也不在库中）⇒ 一律结构化拒绝，别再让它进任何引用字段。 */
  if (id.indexOf('tmp-') === 0) {
    return {
      ok: false,
      reason: 'NOT_FOUND',
      message:
        `作者所引用的印人（${id}）是本地暫存標識（非正式印人編號）⇒ 已拒絕寫入；` +
        '請改選既有印人（雲端名錄中的「PR ＋ 9 位」或九位 CARD 編號）。'
    }
  }
  if (personExistsById(id)) return null
  return {
    ok: false,
    reason: 'NOT_FOUND',
    message:
      `作者所引用的印人（${id}）在庫中不存在 ⇒ 已拒絕寫入；` +
      `請改選既有印人，或先舉薦印人、經${ADMIN_LABEL}審覈通過後再選。`
  }
}

/**
 * **作者指针值域门（与云函数 `lib/sealCards.js::AUTHOR_PERSON_REF_PATTERN` 逐字同判）**：
 * 只有 `PR` ＋ 9 位（本地印人号）或 9 位纯数字（CARD `person_id`）才**走索引取名** ——
 * 形态不成立（人名等旧自由文本遗留值混进了 id 位）⇒ **当作没这个 id**，直接回落，
 * **绝不把人名喂给索引 / 当 id 解**。云函数侧的同一道门保证正常链路里这两个键恒是 id 形态；
 * 本端这道是**防御性同判**（两侧各一份字面值：云函数是 CJS、前端是 ESM，不共享模块）。
 */
const AUTHOR_PERSON_REF_PATTERN = /^(?:PR\d{9}|\d{9})$/

/**
 * **作者显示名的「通称优先」一层（单点，冻结）**：`renowned_name`（通称 / 享名，**trim 非空**）
 * ⇒ 直接用它；否则原样交给 `personDisplayName`（现名派生链 —— 繁体姓＋名 → 旧
 * `family_name`/`given_name` → `name` → 字 → 號，**本函数一字未改它**）。
 *
 * 为什么只加在**作者链**上：名录页 / 详情页 h1 的显示名仍走 `personDisplayName`（那是另一条
 * 冻结口径，本单不动）；本单只让**卡片 / 详情 / 导出的作者胶囊**优先显示通称。
 *
 * **两腿同改**：`resolveAuthorName` 的索引行腿与本地行腿都经本函数 ⇒ 视图层不得另写一套通称
 * 判定。本地 `xiai_persons` 行已无属性键（S4-D）⇒ 该腿通常无 `renowned_name`，自然回落
 * `personDisplayName`（索引未就绪 / 缺键一律不报错、不编造）。
 * @param {object|null} row 索引行（`indexRowOfPrId` 产物）/ 本地印人行（`personById` 产物）
 * @returns {string} 通称 / 现名派生（皆无 ⇒ `''`，交由调用方继续回落）
 */
export function preferredPersonName(row) {
  if (!row || typeof row !== 'object') return ''
  const renowned = row.renowned_name
  if (hasText(renowned)) return String(renowned).trim()
  return personDisplayName(row)
}

/**
 * **作者显示名解析（§4.1｜单点，冻结）**：
 *   ① **已加载的 CARD 人物索引快照**（`personCards.indexRowOfPrId`；**同步、零 `await`、零新增
 *      网络**）：先看卡片行的 `author_card_id`（CARD 九位 `person_id`，本单新增键）、再看
 *      `author_person_id` —— **两键都先过值域门**，命中索引行 ⇒ **取名走 `preferredPersonName`**
 *      （通称 `renowned_name` trim 非空 ⇒ 用它；否则 `personDisplayName`：繁体姓＋名 → 旧
 *      `family_name`/`given_name` → `name` → 字 → 號）。
 *      **索引未就绪 / 该人不在索引 ⇒ 本帧回落到 ②**（不编造名字、不缓存假值；`shallowRef`
 *      快照到位后由响应式重算自动补上正确值）。
 *   ② **既有链一字未改（取名同经 `preferredPersonName`）**：`author_person_id` → 本地印人行
 *      `personById` → 通称优先 / 现名派生。
 *   ③ 旧 `author` 自由文本 → 皆空 ⇒「佚名」。
 * **解析恰一处、零第二套名表**；卡片 / 详情 / 导出（`sealExport.js`）/ 文本导出（`utils/file.js`）
 * **一律经本函数**取名，**不得各自再实现一套**。
 * @param {object|null} row 印面行 / 印章行 / 卡片行（带可空 `author_card_id`、
 *   `author_person_id` 与历史 `author` 文本）
 * @returns {string} 印人显示名（通称优先）/ 旧作者文本 /「佚名」（**永不回空串**）
 */
export function resolveAuthorName(row) {
  const rawCardId = row ? row.author_card_id : ''
  const cardId = rawCardId === null || rawCardId === undefined ? '' : String(rawCardId).trim()
  const pid = row ? row.author_person_id : ''
  const personId = pid === null || pid === undefined ? '' : String(pid).trim()
  /* ① 已加载的人物索引快照（**先过值域门**；`indexRowOfPrId` 未就绪 / 未命中 ⇒ `null` ⇒ 本帧回落）。 */
  const indexed =
    (cardId !== '' && AUTHOR_PERSON_REF_PATTERN.test(cardId) ? indexRowOfPrId(cardId) : null) ||
    (personId !== '' && AUTHOR_PERSON_REF_PATTERN.test(personId) ? indexRowOfPrId(personId) : null)
  if (indexed) {
    const indexedName = preferredPersonName(indexed)
    if (indexedName) return indexedName
  }
  /* ② 既有链（本地镜像；**取名同经「通称优先」单点** `preferredPersonName`）。 */
  if (personId) {
    const person = personById(personId)
    const derived = person ? preferredPersonName(person) : ''
    if (derived) return derived
  }
  const legacy = row ? row.author : ''
  return hasText(legacy) ? String(legacy) : '佚名'
}

/** **正式印人编号形态**（`PR` ＋ 9 位）：只用来**校验**已存在的 `code`，**绝不用于拼号**。 */
const PERSON_CODE_PATTERN = /^PR\d{9}$/

/**
 * **作者 → 正式印人编号 `code`（§4.1 同链的第二读面｜单点）**：
 *   与 `resolveAuthorName` **同一套归一链** —— 同一把值域门 `AUTHOR_PERSON_REF_PATTERN`、
 *   同一顺序（先 `author_card_id` 再 `author_person_id`、先过门再取行），**只是取的不是名字、
 *   而是该印人的正式编号**：命中本地印人行 ⇒ 该行 `code`（形如 `PR000000310`）。
 *   · **编号真源是本地 `xiai_persons` 行的 `code`**（CARD 索引行只有九位 `person_id`、
 *     没有 `code` ⇒ 索引命中也必须回到本地行才拿得到编号；`card_id` 与 `code` 是同一条行
 *     的两个定位键，`personById` 三键同认）；
 *   · **未命中 / `tmp-` 暂存行 / 无引用 / `code` 非正式形态 ⇒ 一律 `''`**
 *     （`''` ＝「没有可跳的正式编号」，调用方据此**不渲染链接**）；
 *   · **不得自己拼 `PR` ＋ 补零**：发号只在服务端（见 `nextPersonCode` 头注的硬口径），
 *     前端拼出来的号是「本地有行、云端没有」的幻影编号。
 * **解析恰一处、零第二套编号表**；`services/corrections.js::resolveAuthorPersonCode`
 * 只做「已采纳作者勘误按引用型并入」的转发，不另写查找逻辑。
 * @param {object|null} row 印面行 / 印章行 / 卡片行（带可空 `author_card_id`、`author_person_id`）
 * @returns {string} 正式印人编号（`PR` ＋ 9 位）；解析不到 ⇒ `''`（**永不抛、不编造**）
 */
export function resolveAuthorPersonCode(row) {
  const rawCardId = row ? row.author_card_id : ''
  const cardId = rawCardId === null || rawCardId === undefined ? '' : String(rawCardId).trim()
  const pid = row ? row.author_person_id : ''
  const personId = pid === null || pid === undefined ? '' : String(pid).trim()
  /* 与 `resolveAuthorName` **同序同门**：`author_card_id` → `author_person_id`；门不过 ⇒ 不取行。 */
  const refs = [cardId, personId].filter((id) => id !== '' && AUTHOR_PERSON_REF_PATTERN.test(id))
  for (const ref of refs) {
    const person = personById(ref)
    if (!person) continue
    const code = person.code === null || person.code === undefined ? '' : String(person.code).trim()
    /* 形态不成立（空 / 残缺）⇒ 当作没有这个编号，继续下一键；**不补零、不改写**。 */
    if (PERSON_CODE_PATTERN.test(code)) return code
    const fallbackId = person.id === null || person.id === undefined ? '' : String(person.id).trim()
    if (PERSON_CODE_PATTERN.test(fallbackId)) return fallbackId
  }
  return ''
}

/**
 * 由既有印人行派生**下一个印人编号**：`PR` ＋ 9 位零填充（跳过已占用；只认 `^PR\d{9}$`）。
 *
 * ⚠️ **不得用于发放正式号**（本单硬口径）：前端曾用它在提案 / 导入采纳的本机镜像路径**自己
 * 发正式 `PR` 号**，造出「本地有行、云端没有」的幻影印人 ⇒ 上传印章时被选中 ⇒ 服务端作者
 * 引用门拒（`author_person_id：PR000000571`）。正式号只由服务端发放；前端暂存行一律
 * `services/persons.js::nextTempPersonId`（`tmp-` 前缀，不可引用）。**本仓现无调用点**，
 * 保留仅为形态单点 / 调试与预览用途 —— 新增调用点前先问「这是不是又在前端发正式号」。
 */
export function nextPersonCode(rows) {
  const list = Array.isArray(rows) ? rows : []
  let max = 0
  list.forEach((row) => {
    const matched = /^PR(\d{9})$/.exec(String((row && row.code) || ''))
    if (matched) max = Math.max(max, Number(matched[1]))
  })
  const taken = new Set(list.map((row) => String((row && row.code) || '')))
  let index = max + 1
  while (taken.has(formatPersonCode(index))) index += 1
  return formatPersonCode(index)
}

export function listPhotoRows() {
  return readCollection(STORAGE_KEYS.photos, [])
}

export function savePhotoRows(rows) {
  return writeCollection(STORAGE_KEYS.photos, rows)
}

/**
 * 读积分流水。
 *
 * **幂等比较的兼容判定（本单）**：`services/points.js` 的 `awardCorrectionReward` 用
 * `row.type === LEDGER_TYPE.CORRECTION_REWARD` 判「该勘误的奖励此前是否已发放」——
 * 该比较处**不在本单可改范围**（`services/**` 冻结），故这里在**数据层读路径**补一道
 * **兼容归一**：把历史行的旧 `type`（如 `勘误奖励`）按**同一张显式映射表**归一到现行值
 * （`勘誤獎勵`）并回写。
 *
 * 与既有的 `listCorrectionRows()` 把旧状态字面值 `APPROVED` 归一为 `ACCEPTED` 是**同一套做法**。
 * 两侧一致由此**两处**共同保证：① 迁移（`migrateTraditionalData`，版本 2）会把历史行一次性归一；
 * ② 万一迁移被跳过（记账被手改、或将来新增读取路径），读路径仍归一到同一值。
 * 归一用的表就是迁移那张（`SOURCE_TEXT_MAPS.point.type`）⇒ 只有一处值、不会漂移。
 */
export function listPointRows() {
  const rows = readCollection(STORAGE_KEYS.points, [])
  let changed = false
  const next = rows.map((row) => {
    if (!row || typeof row !== 'object') return row
    if (!hasText(row.type)) return row
    const before = String(row.type)
    const mapped = mapSourceText('point', 'type', before)
    if (mapped.state !== 'mapped') return row
    changed = true
    return { ...row, type: mapped.to, type_migrated_from: before }
  })
  if (changed) writeCollection(STORAGE_KEYS.points, next)
  return next
}

export function savePointRows(rows) {
  return writeCollection(STORAGE_KEYS.points, rows)
}

export function listDownloadRows() {
  return readCollection(STORAGE_KEYS.downloaded, [])
}

export function saveDownloadRows(rows) {
  return writeCollection(STORAGE_KEYS.downloaded, rows)
}

/* --------------------------- 数据层权限拒绝 --------------------------- */

export class PermissionError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PermissionError'
  }
}

/**
 * 越权写的**数据层结构化拒绝**（§3.12.10(c)：`FORBIDDEN` 为数据层与服务层**同字面值**）。
 *
 * 为什么不再抛 `PermissionError`（2026-09-20 修｜质检 N-1 / AC-30）：AC-30 / §3.12.10(e)⑥ 的判负
 * 形态是「**拒绝路径抛未捕获异常（非结构化拒绝）**」。越权是**业务上的合法拒绝**（调用方据此渲染
 * 可读提示），不是程序错误 ⇒ 一律返回 `{ok:false, reason:'FORBIDDEN', message}`，零写入。
 * `PermissionError` 类**保留导出**（服务层既有导入方与自检仍 import，不删）。
 * @returns {null|{ok:false, reason:'FORBIDDEN', message:string}} 管理员 ⇒ `null`（放行）
 */
function forbiddenFor(actor, message) {
  if (actor && actor.role === 'admin') return null
  return { ok: false, reason: 'FORBIDDEN', message }
}

/**
 * 影像 reason 的**显式透传**（数据层｜2026-09-20 收口；依据规范 v1.6 `M-6`）。
 *
 * 上游 `normalizeImagePayload` 在部分形态下（载荷缺失 / 非 dataURL 字符串 / 空字节）只给 `message`
 * 而**不给 `reason`** ⇒ 此处**显式**回落到 §3.12.10(c) 冻结表**数据层**字面值 `UNRECOGNIZED_IMAGE`
 * （即表下注（v1.6 追加）② 的「正确形态：缺失时按本表回落」）。
 *
 * 为什么不再用「上游 `reason` ‖ 兜底默认值」的写法（2026-09-20 收口｜规范 v1.6 `M-6`）：那个兜底字面值已
 * **裁定退役**（与 `UNRECOGNIZED_IMAGE` / `NOT_IMAGE` 语义完全重叠 ＝ 同义异名，属 (c) 表冻结纪律所禁）
 * ——它**不得再作任何层的对外 reason**，**也不得再作 reason 透传的兜底默认值**。
 * 透传改写一律走本函数 ⇒ **显式且可审计**（(c) 表冻结纪律）。
 * @param {{reason?:string}} image 上游解析结果
 * @returns {string} 上游给出的 reason；缺失时回落数据层冻结值 `UNRECOGNIZED_IMAGE`
 */
function imageReasonOf(image) {
  return image && image.reason ? image.reason : 'UNRECOGNIZED_IMAGE'
}

/**
 * 写入口的**字段白名单校验**（＝ §3.12.10 表下注（v1.6 追加）① 冻结的 `INVALID_FIELD`）。
 *
 * 为何用 `INVALID_FIELD` 而不套用既有值（2026-09-20 收口｜规范 v1.6 `M-5`）：`UNRECOGNIZED_IMAGE`
 * 判的是「字节魔数认不出」（内容面）、`MISSING_REQUIRED` 判的是「该给的没给」（必填面），而本条判的是
 * 「**多给了不该给的键**」（字段面）⇒ 三者语义互不覆盖；规范明文该字面值**数据层与对外面同值**
 * （该类拒绝无跨层语义差）。同义异名（`BAD_FIELD` / `UNKNOWN_FIELD` 之流）即判负。
 *
 * 形态纪律（同上注）：**结构化拒绝、不得抛未捕获异常、不得静默、拒绝时零写入**。
 *
 * **R-49（2026-09-20｜低层写入口的两道门）**：上面这条「多给了不该给的键」之门，自本裁定起
 * **不限于固定属性入口** —— **凡低层写入口（实体级单表写）都要过它**，且在第 2 条「值域门」
 * 之前、在**任何写入之前**判定：**拒绝 ⇒ 整个调用零写入（不得部分写入）**；一经发现即
 * **一律不得静默丢弃键**（既不拒、又不落库＝禁止形态）。故本函数被提取为**通用键白名单门**，
 * 由各实体入口各传自己的键面（`scopeLabel` 用于拼出与既有句式一致的文案）：
 *   - 印章实体 ⇒ `SEAL_INSERT_INPUT_FIELDS`（`insertSealRow`）；
 *   - 印面实体 ⇒ `FACE_INSERT_INPUT_FIELDS`（`insertFaceRow`）；
 *   - 影像实体 ⇒ `IMAGE_INSERT_INPUT_FIELDS`（`insertImageRow`）；
 *   - 组合入口 ⇒ `SEAL_COMPOSITE_INPUT_FIELDS`（`createSealWithFaceRows`）；
 *   - 固定属性 ⇒ 既有 `FIXED_ATTR_FIELDS` / `SEAL_FIXED_ATTR_FIELDS`（两套互不覆盖，R-23）。
 * @param {object} patch 待写入的字段集合
 * @param {string[]} allowed 白名单（＝**该入口真正会写的键**；能收下却不写的键**不得**留在白名单里）
 * @returns {null|{ok:false, reason:'INVALID_FIELD', message:string}} 合法 ⇒ `null`（放行）
 */
function assertKnownKeys(patch, allowed, scopeLabel) {
  const unknown = Object.keys(patch || {}).filter((key) => !allowed.includes(key))
  if (unknown.length === 0) return null
  return {
    ok: false,
    reason: 'INVALID_FIELD',
    message: `${scopeLabel}之外的字段不可通過此入口寫入：${unknown.join('、')}`
  }
}

/**
 * 印面级 / 印章级**固定属性**的字段白名单门（**R-23 / R-32**：两套白名单互不覆盖）。
 * 实现与句式**同源** `assertKnownKeys`（R-25：同一语义不得多处各自实现）。
 * @returns {null|{ok:false, reason:'INVALID_FIELD', message:string}} 合法 ⇒ `null`（放行）
 */
function assertKnownFields(patch, allowed = FIXED_ATTR_FIELDS) {
  return assertKnownKeys(patch, allowed, '固定屬性')
}

/**
 * **朝代值域门**（R-20 / R-24 冻结字面值 `INVALID_VALUE`）：凡**写入** `dynasty` 的行都要过这道门。
 *
 * 语义边界（与另两个 reason 互不覆盖）：
 *   - 空值**不走本门**（「该给的没给」由 `MISSING_REQUIRED` 判，必填门在前）；
 *   - 非空且 ∉ 15 类 ⇒ `{ok:false, reason:'INVALID_VALUE'}` + **零写入** + 可读文案。
 *
 * **R-21 边界（务必遵守）**：本门只拦**写入**。**读路径、迁移、归一一律不调本门**，
 * 既有行的 `dynasty` **保留原样**（不映射、不归一、不重写）——否则旧值 `漢` / `戰國` / `明` /
 * `清` / `近現代` 会因新值域而读不出来（那等于编造 / 丢数据）。
 * @returns {null|{ok:false, reason:'INVALID_VALUE', message:string}} 放行 ⇒ `null`
 */
function dynastyValueDenial(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text || isKnownDynasty(text)) return null
  return {
    ok: false,
    reason: 'INVALID_VALUE',
    message:
      `朝代「${text}」不在允許的 ${DYNASTY_OPTIONS.length} 類之內（${DYNASTY_OPTIONS.join('、')}），已拒絕寫入；` +
      '既有行的舊值保留原樣、不受影響。'
  }
}

/**
 * **印面内容值域门（R-30 / R-24 冻结字面值 `INVALID_VALUE`）**：凡**新写入**的
 * `seal_type`（印面内容）都必须 `∈` `FACE_CONTENT_OPTIONS`（9 值，真源＝`seed.js`）。
 *
 * 边界与朝代门同一套纪律：
 *   - 空值**不走本门**（「该给的没给」由 `MISSING_REQUIRED` 判，必填门在前）；
 *   - **只拦显式传入的值 / 采纳写回的值**：从既有印章行**继承**下来的旧值**原样照抄**
 *     （R-21 同款：旧值不改写，也不得因新值域而挡住「给旧印章加印面」）；
 *   - **读路径、迁移、归一一律不调本门**（旧值 `吉語印` / `鑒藏印` / `閒章` 照读不误）。
 * @returns {null|{ok:false, reason:'INVALID_VALUE', message:string}} 放行 ⇒ `null`
 */
function faceContentValueDenial(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text || isKnownFaceContent(text)) return null
  return {
    ok: false,
    reason: 'INVALID_VALUE',
    message:
      `印面內容「${text}」不在允許的 ${FACE_CONTENT_OPTIONS.length} 類之內（${FACE_CONTENT_OPTIONS.join('、')}），已拒絕寫入；` +
      '既有行的舊值保留原樣、不受影響。'
  }
}

/**
 * **印面风格值域门（R-31 / R-24 冻结字面值 `INVALID_VALUE`）**：凡**新写入**的
 * `face_style` 都必须 `∈` `FACE_STYLE_OPTIONS`（23 值，真源＝`seed.js`）。
 * 空值不走本门（未填＝合法）；旧行无该字段 ⇒ 读值空串，不受影响。
 * @returns {null|{ok:false, reason:'INVALID_VALUE', message:string}} 放行 ⇒ `null`
 */
function faceStyleValueDenial(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text || isKnownFaceStyle(text)) return null
  return {
    ok: false,
    reason: 'INVALID_VALUE',
    message:
      `印面風格「${text}」不在允許的 ${FACE_STYLE_OPTIONS.length} 類之內（${FACE_STYLE_OPTIONS.join('、')}），已拒絕寫入；` +
      '既有行的舊值保留原樣、不受影響。'
  }
}

/**
 * **印章大類值域门（3 值｜冻结字面值 `INVALID_VALUE`）**：凡**新写入**的
 * `seal_class` 都必须 `∈` `SEAL_CLASS_OPTIONS`（3 值，真源＝`seed.js`）。
 *
 * 口径与 `faceStyleValueDenial` 同一套纪律：
 *   - 空值不走本门（未填＝合法、落空串）；
 *   - 只拦**显式传入**的值（不采信任何回落；旧行无该键 ⇒ 读值空串，不受影响）；
 *   - **读路径、迁移、归一一律不调本门**。
 * @returns {null|{ok:false, reason:'INVALID_VALUE', message:string}} 放行 ⇒ `null`
 */
function sealClassValueDenial(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text || isKnownSealClass(text)) return null
  return {
    ok: false,
    reason: 'INVALID_VALUE',
    message:
      `大類「${text}」不在允許的 ${SEAL_CLASS_OPTIONS.length} 類之內（${SEAL_CLASS_OPTIONS.join('、')}），已拒絕寫入；` +
      '既有行的舊值保留原樣、不受影響。'
  }
}

/**
 * 形制归一：**自由文本**，只做首尾去空白（**与「材质」同待遇**，不枚举、不查词表）。
 * 空值 / `null` ⇒ 空串（＝未设置；**不回落任何默认文字**）。
 */
function normalizeShape(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/**
 * 材质归一（**R-32 起属印章级**）：口径与 `normalizeShape` **同一套** —— 自由文本、
 * 只去首尾空白、**不枚举、不查词表**（与旧印面级实现一字不差 ⇒ 既有值形态不变）；
 * 空值 / `null` ⇒ 空串（＝未设置，**不回落任何默认文字**）。
 */
function normalizeMaterial(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}


function normalizeEdgeIds(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (typeof value === 'string') {
    return value.split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean)
  }
  return []
}

export function writeFaceFixedAttributes(actor, faceId, patch) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以修改印面的固定屬性`)
  if (denied) return denied
  /* 字段白名单不通过 ⇒ **结构化拒绝**（`INVALID_FIELD`），零写入、不抛错。 */
  const invalid = assertKnownFields(patch)
  if (invalid) return invalid
  const rows = readFaceCollection()
  const target = rows.find((row) => row.id === faceId)
  if (!target) throw new Error(`未找到該印面：${faceId}`)
  const clean = { ...patch }
  if ('edge_image_ids' in clean) clean.edge_image_ids = normalizeEdgeIds(clean.edge_image_ids)
  const next = rows.map((row) =>
    row.id === faceId
      ? { ...row, ...clean, stamp_id: row.sealId, updated_at: new Date().toISOString() }
      : row
  )
  saveFaceRows(next)
  return next.find((row) => row.id === faceId)
}

/**
 * 兼容入口：旧调用方按**印章编号**定位固定属性并一次提交。
 * 按印面归属拆分落库：`face_image_id` → 该印章的主印面（`kind = FACE`）；
 * `edge_image_ids` → 该印章的边款印面（`kind = EDGE`，缺失时退回主印面）；
 * **R-32 起 `material` 不再接受**（已不在印面级白名单内 ⇒ `INVALID_FIELD`）：材质是
 * **印章级**固定属性，请走 `writeSealFixedAttributes(actor, stampId, { material })`。
 * 单印面逐个编辑请用 `writeFaceFixedAttributes`。
 * @returns 更新后的主印面行（带 `stamp_id` 兼容别名）。
 */
export function writeFixedAttributes(actor, stampId, patch) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以修改印面的固定屬性`)
  if (denied) return denied
  /* 先做整份 patch 的白名单校验：不通过 ⇒ **结构化拒绝**（`INVALID_FIELD`），零写入、不抛错。 */
  const invalid = assertKnownFields(patch)
  if (invalid) return invalid
  const rows = readFaceCollection()
  /* 主印面行选择**收敛到 `primaryFaceIn`（R-44）**：范围仍按 `sealId` 限定（与改前同谓词）。 */
  const face = primaryFaceIn(rows.filter((row) => row.sealId === stampId))
  if (!face) throw new Error(`未找到該印章的主印面：${stampId}`)
  const edge = rows.find((row) => row.sealId === stampId && row.kind === FACE_KIND.EDGE)
  /* 只有 `edge_image_ids` 归边款面；其余（`face_image_id` 一类）都落主印面。 */
  const { edge_image_ids: edgeIds, ...facePatch } = patch || {}
  if (Object.keys(facePatch).length > 0) writeFaceFixedAttributes(actor, face.id, facePatch)
  if (edgeIds !== undefined) {
    writeFaceFixedAttributes(actor, (edge || face).id, { edge_image_ids: edgeIds })
  }
  return listFaceRows().find((row) => row.id === face.id)
}

/* ----------------------------------------------------------------------------
   印章级固定属性（R-22 / R-23 / **R-32**）
   ----------------------------------------------------------------------------
   与上面**印面级**的 `writeFaceFixedAttributes` / `writeFixedAttributes` 并列，**互不覆盖**：
   形制与材质是「**整枚印章一个**」的属性，写在**印章行**上；印面级入口的白名单里没有 `shape`，
   `['shape','material']`（塞 `dynasty` / `seal_type` 等 ⇒ `INVALID_FIELD`）。
   ---------------------------------------------------------------------------- */

/**
 * 写入**印章级**固定属性（canonical 入口，按印章归属）。白名单 `['shape','material']`
 * （形制 R-22/R-23；**材质 R-32 自印面级移入本层**）。
 *
 * 权限：**仅管理员可改**——数据层硬拦截（不依赖 UI 隐藏入口），非管理员一律**结构化拒绝**
 * `{ok:false, reason:'FORBIDDEN'}` 且**零写入**。
 *
 * 拒绝形态（一律结构化、零写入、**不抛未捕获异常**，§3.12.10 表下注 ④）：
 *   非管理员 ⇒ `FORBIDDEN`；多给了不该给的键（如 `dynasty` / `seal_type` / `face_style`）
 *   ⇒ `INVALID_FIELD`；没给印章编号 ⇒ `MISSING_REQUIRED`；印章不存在 ⇒ `NOT_FOUND`。
 *
 * 口径：`shape` / `material` ＝**自由文本**（不强制枚举、不查词表），**首尾去空白**，
 * 允许空串（＝清空 / 未设置，**不回落任何默认文字**）；两者都不参与广场筛选。
 *
 * ⚠️ **旧值不改写（R-32）**：本入口**只写传入的键**，既不把印面行上的旧 `material`
 * 搬过来、也不清空它（移级＝移动真源与白名单，**不是**数据搬迁）。读路径的回落见
 * `sealMaterialValue`（印章行空 ⇒ 回落主印面旧值）。
 *
 * @param {object|null} actor 操作者（须为管理员）
 * @param {string} stampId 目标印章编号（`stamp_id` / `id` 同值）
 * @param {{shape?:string, material?:string}} patch 印章级固定属性（白名单 `SEAL_FIXED_ATTR_FIELDS`）
 * @returns {{ok:true, stampId:string, seal:object, shape:string, material:string, message:string}
 *   |{ok:false, reason:string, missing?:string[], message:string}}
 *   成功时 `seal` 为**落盘后的印章行**（`shape` / `material` 为写入后的现值）。
 */
export function writeSealFixedAttributes(actor, stampId, patch) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以修改印章的固定屬性（形制 / 材質）`)
  if (denied) return denied
  /* 印章级白名单：不通过 ⇒ 结构化拒绝（`INVALID_FIELD`），零写入、不抛错。 */
  const invalid = assertKnownFields(patch, SEAL_FIXED_ATTR_FIELDS)
  if (invalid) return invalid
  const id = String(stampId || '').trim()
  if (!id) {
    return {
      ok: false,
      reason: 'MISSING_REQUIRED',
      missing: ['印章編號'],
      message: '請給出要修改的印章編號（patch 裏帶 stampId），本次未寫入任何內容'
    }
  }
  const rows = listSealRows()
  const index = rows.findIndex((row) => String((row && (row.stamp_id || row.id)) || '') === id)
  if (index < 0) return { ok: false, reason: 'NOT_FOUND', message: `未找到該印章：${id}` }

  const clean = {}
  if (Object.prototype.hasOwnProperty.call(patch || {}, SEAL_SHAPE_FIELD)) {
    clean[SEAL_SHAPE_FIELD] = normalizeShape(patch[SEAL_SHAPE_FIELD])
  }
  if (Object.prototype.hasOwnProperty.call(patch || {}, SEAL_MATERIAL_FIELD)) {
    clean[SEAL_MATERIAL_FIELD] = normalizeMaterial(patch[SEAL_MATERIAL_FIELD])
  }
  const readBack = (row) => ({
    shape: typeof row.shape === 'string' ? row.shape : '',
    material: typeof row.material === 'string' ? row.material : ''
  })
  /* 空 patch ⇒ 无字段可写：**不落盘**（零写入），如实回报当前值。 */
  if (Object.keys(clean).length === 0) {
    const current = rows[index]
    return {
      ok: true,
      stampId: String(current.stamp_id || current.id || id),
      seal: current,
      ...readBack(current),
      message: '本次未提交任何字段，印章固定屬性未變更'
    }
  }
  const next = rows.map((row, i) =>
    i === index ? { ...row, ...clean, updated_at: nowIso() } : row
  )
  saveSealRows(next)
  const updated = next[index]
  return {
    ok: true,
    stampId: String(updated.stamp_id || updated.id || id),
    seal: updated,
    ...readBack(updated),
    message: '印章固定屬性已保存'
  }
}

/* ============================================================================
   影像二进制（**数据层唯一出口**）
   ----------------------------------------------------------------------------
   分层纪律（§3.2 收口注 ① / §4.1.3 表下注）：**只有数据层碰浏览器存储**（含 IndexedDB）。
   二进制的唯一入口在本节；服务层只能调这里的导出，**不得**直接 import `./blobstore.js`。
   所有失败一律返回可读结果，**绝不向上抛未捕获异常**。
   ============================================================================ */

/** 影像二进制键口径（＝`asset:<影像 id>`，与 §4.1.3 的 `asset.id` 一一对应）。 */
export function imageBinaryKey(assetId) {
  return assetBlobKey(assetId)
}

export async function putImageBinary(assetId, data) {
  return putBlob(assetBlobKey(assetId), data)
}

export async function getImageBinary(assetId) {
  return getBlob(assetBlobKey(assetId))
}

export async function hasImageBinary(assetId) {
  return hasBlob(assetBlobKey(assetId))
}

export async function deleteImageBinary(assetId) {
  return deleteBlob(assetBlobKey(assetId))
}

/** 自测 / 排障：枚举影像库键（只读，不改数据）。 */
export async function listImageBinaryKeys() {
  return listBlobKeys()
}

/** 自测 / 排障：上报影像库可用性与库名（只读）。 */
export function imageStoreInfo() {
  return blobstoreInfo()
}

/**
 * 二进制 → dataURL。**仅供运行时渲染**（落盘一律走二进制，见 §4.1.3 表下注）。
 *
 * **字段语义（K-P4aF2 收口，2026-09-23）**：`bytes` ＝ **真实字节**（`Uint8Array`，与
 * `blobstore.getBlob()` 的 `bytes` 同物同义）；**长度只有一个出口** `bytesLength`（`number`）。
 * 修前此处把 `out.bytesLength`（一个 Number）交到 `bytes` 上，下游
 * `services/displayImage.js::transcodeStoredToDisplay` 的 `new Uint8Array(bytes || [])`
 * 会照该数字分配**等长全零缓冲** ⇒ 服务端 415 `NOT_IMAGE` ⇒ 凡存储件为 TIFF 的影像
 * （＝所有新上传印面）一律显示不出来。**不得**再把长度放进 `bytes`。
 */
export async function readImageDataUrl(assetId) {
  const out = await getImageBinary(assetId)
  if (!out.ok) return out
  return {
    ok: true,
    dataUrl: bytesToDataUrl(out.bytes, out.mime),
    bytes: out.bytes,
    bytesLength: out.bytesLength
  }
}

/* ----------------------------------------------------------------------------
   实物照片二进制（**只增不改**：与「印面 / 边款影像」同一套底座与同一个库，
   只是键前缀换成 `photo:`；上列 `*ImageBinary` 一族的行为与键口径一字未动）。
   ----------------------------------------------------------------------------
   为什么实物照片也必须走这里：AC-33 的唯一不通过项就是「整张照片 dataURL 直存
   `localStorage`」（`xiai:v1:photos` 单值 200.99 KiB ≥ 64 KiB 判负）。改为
   ---------------------------------------------------------------------------- */

/** 实物照片二进制键口径（＝`photo:<照片 id>`）。 */
export function photoBinaryKey(photoId) {
  return photoBlobKey(photoId)
}

export async function putPhotoBinary(photoId, data) {
  return putBlob(photoBlobKey(photoId), data)
}

export async function getPhotoBinary(photoId) {
  return getBlob(photoBlobKey(photoId))
}

export async function hasPhotoBinary(photoId) {
  return hasBlob(photoBlobKey(photoId))
}

export async function deletePhotoBinary(photoId) {
  return deleteBlob(photoBlobKey(photoId))
}

/**
 * 取回实物照片二进制并转 dataURL（**仅供运行时渲染**，落盘一律走二进制）。
 * `mime` 由调用方从**元数据行**传入（库里只存字节，不猜格式）。
 * 字段语义与 `readImageDataUrl` 一致（K-P4aF2）：`bytes` ＝ **真实字节**（`Uint8Array`）、
 * `bytesLength` ＝ **字节数**（`number`）。
 * @returns {Promise<{ok:boolean, dataUrl?:string, bytes?:Uint8Array, bytesLength?:number, mime?:string, message?:string}>}
 */
export async function readPhotoDataUrl(photoId, mime = '') {
  const out = await getPhotoBinary(photoId)
  if (!out.ok) return out
  /* **不伪造 mime**：元数据行 / Blob 都给不出 mime 时不再回落 `'image/webp'`（那是「认不出也冒充」
     的同类写法）；交给 `bytesToDataUrl` **按字节魔数如实得出**，认不出就是
     `application/octet-stream`（如实说明「不是已知图片」），绝不假装成某种图片格式。 */
  const claimed = String(mime || '').trim() || String(out.mime || '').trim()
  const dataUrl = bytesToDataUrl(out.bytes, claimed)
  /* 回报的 `mime` 与 dataURL 前缀**同源**（都出自 `bytesToDataUrl`），不另立第二套回落值。 */
  const actual = dataUrl.slice(5, dataUrl.indexOf(';'))
  return { ok: true, dataUrl, bytes: out.bytes, bytesLength: out.bytesLength, mime: actual }
}

/** 自测 / 排障：枚举实物照片二进制键（只读，不改数据）。 */
export async function listPhotoBinaryKeys() {
  const keys = await listBlobKeys()
  return keys.filter((key) => key.startsWith('photo:'))
}

/**
 * **旧行迁移专用的 mime 判定 —— 逐字保留「写入口径收紧前」的行为，不得随之一起改。**
 *
 * 为什么必须单独留一份（而不是直接改用 `sniffMime`）：迁移的**可观测行为**
 * （`migrated` / `total` / `leftovers` 计数、读回的 `mime`、幂等性）是本单硬约束。
 * 收紧前的 `sniffMime` 与新的 `sniffMime` 对**历史行**的判定会在两处不同：
 *   ① 认不出时：旧 `'image/png'` vs 新 `''`（垃圾字节的历史行读回值会变）；
 *   ② WebP 判定：旧只要求 `RIFF` + `[8] === 'W'`（`RIFF....WAVE` 会命中）vs 新要求
 *      `RIFF....WEBP` 四字节全中（`WAVE` 判为认不出）。
 * 历史行的二进制**早已在库**，把它们的 mime 判定「事后改口径」既拦不住新脏数据、
 * 又会改变读回值与迁移计数 ⇒ 无收益、有回归。**新写入**一律走
 * `normalizeImagePayload` 的字节魔数硬校验（认不出即拒，见 `assetmeta.js`）。
 */
function legacyMigrateMime(bytes) {
  const v = toUint8Array(bytes)
  if (v.length >= 8 && v[0] === 0x89 && v[1] === 0x50 && v[2] === 0x4e && v[3] === 0x47) return 'image/png'
  if (v.length >= 3 && v[0] === 0xff && v[1] === 0xd8 && v[2] === 0xff) return 'image/jpeg'
  if (v.length >= 6 && v[0] === 0x47 && v[1] === 0x49 && v[2] === 0x46) return 'image/gif'
  if (v.length >= 12 && v[0] === 0x52 && v[1] === 0x49 && v[2] === 0x46 && v[3] === 0x46 && v[8] === 0x57) return 'image/webp'
  return 'image/png'
}

/**
 * **老库就地纠正（AC-33 收口）**：把旧实现写下的「整张 dataURL 直存 `localStorage`」行迁到分层存储。
 *
 * 为什么必须做：AC-33 的判定方式之一是「全量枚举 `localStorage`，检索 value 是否含
 * `data:image/...;base64,`」。**旧库里的历史行不会因为新代码不再这么写而消失**——
 * 不迁移，则「老库」在质检里仍然判负（且画廊渲染拿到的是没有二进制的死行）。
 *
 * 口径（与「管理员手机号老库就地纠正」同一套纪律）：
 *   - **不删行、不清库、不动命名空间版本**（避免丢用户数据）；
 *   - 逐行把 `image`（dataURL）解码成字节 → 写入 IndexedDB（键 `photo:<照片 id>`）→
 *     行内改为**只留元数据**（`mime` / `width` / `height` / `bytes` / `sha256` / `storage` / `storage_key`），
 *     并留 `migrated_at` 时间戳与来源标记；
 *   - 解不开的 dataURL：**仍把 `image` 从行里摘掉**（它正是 AC-33 判负源）并留
 *     `migrated_note` 如实记明，**不静默装作成功**；
 *   - 二进制写入失败 ⇒ **保留原行不动**（宁可留旧行，也不丢照片），如实回报条数；
 *   - **幂等**：迁移后再跑不产生任何写入；
 *   - **mime 判定保持收紧前口径**（`legacyMigrateMime(bytes)`，见上函数注释）：
 *     本单只收紧**新写入**的写入口径，不动历史行的判定；
 *   - **`bytes` / `width` / `height` / `sha256` / `mime` 一律以二进制真值回填**（AC-43⑥，见下方循环内注释）：
 *     旧行自带值与真值不一致时以真值覆盖，其余字段不动 ⇒ 计数 / 幂等逐字不变。
 * @returns {Promise<{ok:boolean, migrated:number, total:number, leftovers:number, message:string}>}
 */
export async function migrateLegacyPhotoRows() {
  const rows = listPhotoRows()
  const next = []
  let migrated = 0
  let leftovers = 0

  for (const row of rows) {
    const legacy = row && typeof row.image === 'string' && row.image.startsWith('data:image')
    if (!legacy) {
      next.push(row)
      continue
    }
    const parsed = dataUrlToBytes(row.image)
    const { image, ...rest } = row
    if (!parsed.ok) {
      /* 解不开：摘掉 dataURL（判负源），如实留痕。 */
      next.push({ ...rest, migrated_at: new Date().toISOString(), migrated_note: `舊數據地址無法解析：${parsed.message}` })
      migrated += 1
      leftovers += 1
      continue
    }
    const stored = await putPhotoBinary(row.id, parsed.bytes)
    if (!stored.ok) {
      /* 写库失败：**保留原行**（不丢照片），由调用方决定是否重试。 */
      next.push(row)
      leftovers += 1
      continue
    }
    const size = imageSize(parsed.bytes)
    /* **以二进制真值为准回填**（2026-09-20 修｜质检 N-4 / AC-43⑥）：
       旧行自带的 `bytes` / `width` / `height` / `mime` / `sha256` 与二进制解析结果不一致时，
       `ph-legacy-3` 旧行自带 `bytes:1234` 而二进制实为 10,349 B，被 AC-43⑥
       「读回的 mime / bytes / sha256 与元数据不一致」判负）。
       纪律：**只覆盖这五个由二进制派生的字段**；`rest`（`note` / `user_id` / `created_at` / …）一律不动；
       `mime` 沿用**迁移专用**标签回落函数 `legacyMigrateMime`（§3.12.10(d) 历史行豁免口径未变）。 */
    next.push({
      ...rest,
      mime: legacyMigrateMime(parsed.bytes),
      width: size.width,
      height: size.height,
      bytes: parsed.bytes.length,
      sha256: sha256Hex(parsed.bytes),
      storage: 'indexeddb',
      storage_key: photoBinaryKey(row.id),
      migrated_at: new Date().toISOString(),
      migrated_from: 'localStorage:dataUrl'
    })
    migrated += 1
  }

  if (migrated > 0) savePhotoRows(next)
  return {
    ok: true,
    migrated,
    total: rows.length,
    leftovers,
    message:
      migrated > 0
        ? `已把 ${migrated} 條舊格式實物照片（整張 dataURL 直存 localStorage）遷入本地影像庫，localStorage 只留元數據`
        : '無需遷移：實物照片已全部爲「元數據 + 二進制分層」形態'
  }
}

/* ============================================================================
   上传印章（能力 6）：canonical 必填校验 + 防重 + `source` / `uploaded_by` /
   `created_at` 落位 + **五类写的权限拒绝**
   ----------------------------------------------------------------------------
   权限口径（§3.7 / §6.1 第 6 行，与第 5 行同规格）：**仅管理员**；游客与普通用户
   直调数据层写方法一律得到**结构化拒绝** `{ok:false, reason:'FORBIDDEN', message}`（**零写入**，
   不再是抛 `PermissionError` —— 见 `forbiddenFor` 的注释与 §3.12.10(c)/(e)⑥）。
   五类写 ＝ ① 新增印章 ② 新增印面 ③ 上传印面图 ④ 编辑固定属性 ⑤ 审核勘误。
   数据层不负责「入口不可见」（那是 UI 的事，见 §6.2 第 1 条两条独立要求）。
   ============================================================================ */

/** `source` 取值：管理员用「上传印章」新增（区别于斐萃汇入）。 */
export const MANUAL_SOURCE = 'manual'

/**
 * canonical 必填项（缺失即拒，**不产生半成品记录**；见 §4.1.1 表下注 ③ / AC-34）。
 *
 * 本单口径②：**「印章名称」概念删除，名称＝印文**。
 * ⇒ 印文（`seal_name`，与平台 `sealName` 同源）**新建必填**（v1.105 硬口径；人类裁定「新建时
 *    印文必选」—— 留空的行在广场 / 检索里是搜不到的幽灵章）。**读面仍允许空**：存量行 /
 *    导入采纳行不受本表约束，空印文照旧走 `sealDisplayName` ⇒ 显示「佚名」。
 * 必填＝ **印文 / 朝代 / 分类**（广场筛选维度）；**印面图**的必填校验在组合写里单独做
 * （`createSealWithFaceRows` / `insertFaceRow`）。
 *
 * **作用面只有「新建 / 上传」**：`missingSealFields` 的三个调用点（`insertSealRow` /
 * `insertFaceRow` / `planSealWithFaceInput`）全是新建写前门；导入（`seals.submitSealImport`）
 * 与采纳（`applySealImportDecision` → `buildAcceptedSeal`）**不复用本表**（各自自有键面与门序，
 * 服务端同口径亦明令这两道门**不外溢**到导入通道），故无需豁免分支。
 */
export const REQUIRED_SEAL_FIELDS = [
  { key: 'seal_name', label: '印文', aliases: ['seal_name', 'name', 'wen'] },
  { key: 'dynasty', label: '朝代', aliases: ['dynasty'] },
  { key: 'category', label: '分類', aliases: ['type', 'category', 'seal_type'] }
]

/**
 * **印章显示名（R-61 冻结链 ＋ r2 读面接线扩展）**：
 *   **采纳值 → 原始 `seal_name`（印文） → 「佚名」**。
 *
 * - `acceptedName`（第 2 参，**可选**）：由**勘误汇总单点**（`services/corrections.js::resolveMarkable`，
 *   只认 `ACCEPTED`；同值取出现次数最多、次数相同取最近）算出的「印文」采纳值；
 *   非空 ⇒ **优先于**原始 `seal_name`（这就是「采纳后的标题修正」）。缺省 / 空 ⇒ 走原始链。
 * - `seal_name` 的键名**不变**；链上**不再有**「印文简体字」这一环（该字段 R-59 起整体退役）。
 * - 本函数是**数据层显示名的单点实现**（对印章行与印面行同样适用 —— 两者都带 `seal_name`）；
 *   视图 / 服务层**不得**再内联 `seal_name || '佚名'`。
 * @param {object|null} row 印章行 / 印面行
 * @param {string} [acceptedName=''] 勘误汇总单点给出的「印文」采纳值（无采纳 ⇒ 空串）
 * @returns {string} 采纳值 / 原始印文；两者皆空则「佚名」
 */
export function sealDisplayName(row, acceptedName = '') {
  if (hasText(acceptedName)) return String(acceptedName)
  const name = row ? row.seal_name : ''
  return hasText(name) ? String(name) : '佚名'
}

/* ============================================================================
   **R-49（2026-09-20｜低层写入口的键面冻结）**：各实体入口「**真正会写的键**」清单
   ----------------------------------------------------------------------------
   为什么要有这份清单：缺陷根因是「入口把不认得的键**静默丢掉**」——
   调用方看见 `ok:true`，以为写上了，库里却一个字都没有（既不可判、也不可读）。
   自 R-49 起：**清单之外的键 ⇒ `{ok:false, reason:'INVALID_FIELD'}` ＋ 零写入**。
   纪律（务必遵守）：
     ① 清单是「**会写**」的键面 —— 收下却不写的键**不得**留在清单里（那仍是静默丢弃）；
     ② 别名（如 `type` / `category` / `seal_type`）可以并列，但都必须**真的被读到**；
     ③ 相邻实体 / 相邻层级的键**不得**混入（如印章实体的清单里不得有 `face_style` ——
        它是**印面实体**的键，`insertSealRow` 收到它必须判 `INVALID_FIELD`）。
   ============================================================================ */

/** **印章实体**输入键面（`insertSealRow` 会写的键；别名并列）。 */
const SEAL_INSERT_INPUT_FIELDS = [
  'seal_name', // 印文（旧键 `name` 为兼容别名）
  'name',
  'dynasty',
  'type', // 分类（印面内容）三写兼容：type / category / seal_type
  'category',
  'seal_type',
  'material', // 印章级固定属性（R-32 移入）
  'shape', // 印章级固定属性（R-22）
  /* ⚠️ **印章实体不接受 `author_person_id`（P1-2）**：引用只活在**印面行** ⇒ 该键属**印面实体**
     键面（`FACE_INSERT_INPUT_FIELDS`），**不在此清单**（印章行不落引用副本，避免双写漂移；
     R-49 明文「收下却不写的键不得留在清单里」）。组合入口仍收该键（见 `SEAL_COMPOSITE_INPUT_FIELDS`），
     由组合写把它派给**印面行**。旧 `author`（自由文本）保留作历史回落、不得被引用 id 污染。 */
  'author',
  'transcription',
  'seal_style', // 旧键：风格（与印面级 `face_style` 不是同一口径，R-31）
  'style',
  /* **识别编码（口径件 §3｜R-5）**：`seal_no` ＝ 权威自增整数（**本地 dev 形态**允许调用方指定；
     云端权威形态由云函数 `xiai_counters` 发号、以服务端回包为准）；`sid` ＝ 由 `seal_no`
     **恒重算**的 5 位字母码（**传入一律不采信**：覆盖并如实回显）。 */
  'seal_no',
  'sid'
]

/** **印面实体**输入键面（`insertFaceRow` 会写的键；含影像入参）。 */
const FACE_INSERT_INPUT_FIELDS = [
  'sealId', // 所属印章三写兼容：sealId / stampId / stamp_id
  'stampId',
  'stamp_id',
  'kind', // FACE / EDGE（值域门另判）
  'id', // 指定印面编号（缺省按口径派生）
  'faceImageId', // 指定既有影像编号（face_image_id 为规范名）
  'face_image_id',
  'faceImage', // 现传影像字节（别名为 image）
  'image',
  'edgeImageIds', // 边款影像编号（规范名 edge_image_ids）
  'edge_image_ids',
  'seal_name',
  'name',
  'dynasty',
  'type',
  'category',
  'seal_type',
  'face_style', // 【印面风格】R-31：**印面级**新键（别名为 faceStyle）
  'faceStyle',
  'seal_class', // 【大類】（**印面级**新键，别名为 sealClass）
  'sealClass',
  'author',
  'author_person_id', // **印面「作者」＝ 引用型（person-model §4.1）**：选填、填则必须指向既有印人
  'transcription',
  /* **识别编码（口径件 §3｜R-5）**：`face_no` 权威自增号（本地 dev 可指定）、`fid` 由其**恒重算**。 */
  'face_no',
  'fid'
]

/** **影像实体**输入键面（`insertImageRow` 会写的键）。 */
const IMAGE_INSERT_INPUT_FIELDS = [
  'sealId',
  'stampId',
  'stamp_id',
  'kind', // FACE / EDGE（值域门另判）
  'faceId', // 归属印面编号（仅记入元数据 ownerId）
  'image', // 影像字节（别名为 dataUrl）
  'dataUrl'
]

/**
 * **组合入口**（`createSealWithFaceRows`）输入键面＝**印章实体键 ∪ 印面级键 ∪ 影像入参键**。
 * 组合写把载荷分派给三个实体 ⇒ 它自己的键面是三者之并集（各实体的门仍各自再判一次）。
 */
const SEAL_COMPOSITE_INPUT_FIELDS = [
  ...SEAL_INSERT_INPUT_FIELDS,
  'author_person_id', // 印面级引用（P1-2）：落**印面行**；印章实体键面已不含它（见 `SEAL_INSERT_INPUT_FIELDS` 注）
  'face_style', // 印面级（落在印面上，R-31）
  'faceStyle',
  'seal_class', // 印面级（落印面，无回落）
  'sealClass',
  'faceImage', // 印面图入参（必填门另判）
  'image',
  'edgeImage', // 边款图入参（可选）
  'face_no', // 识别编码（印面号；**本地 dev 形态**可指定，权威号源＝云函数计数器）
  'fid' // 识别编码（由 `face_no` **恒重算**，传入即覆盖、如实回显）
]

/** 从组合入口载荷里**只挑印章实体键**（其余键归印面 / 影像面，由组合写自己消费）。 */
function pickSealInsertPayload(payload) {
  const out = {}
  SEAL_INSERT_INPUT_FIELDS.forEach((key) => {
    if (payload && Object.prototype.hasOwnProperty.call(payload, key)) out[key] = payload[key]
  })
  return out
}

/**
 * **印面类别值域门**（R-49 第 2 条：键属该实体而值不在值域 ⇒ `INVALID_VALUE`）。
 * 真源＝`FACE_KIND`（`FACE` / `EDGE`）；空值＝未传 ⇒ 走既有缺省（**不判负**）。
 * 为什么必须有：改前 `kind` 是「**非 EDGE 一律当 FACE**」的**静默归一** ——
 * 传 `'edge'` / `'EDGE '` / 任意字符串都会被悄悄当成印面写下去。
 * @returns {null|{ok:false, reason:'INVALID_VALUE', message:string}} 放行 ⇒ `null`
 */
function faceKindValueDenial(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (!text) return null
  if (text === FACE_KIND.FACE || text === FACE_KIND.EDGE) return null
  return {
    ok: false,
    reason: 'INVALID_VALUE',
    message:
      `印面類別「${text}」不在允許的 2 類之內（${FACE_KIND.FACE}、${FACE_KIND.EDGE}），已拒絕寫入；` +
      '本次未寫入任何內容。'
  }
}

function nowIso() {
  return new Date().toISOString()
}

function pickText(source, keys) {
  if (!source) return ''
  for (const key of keys) {
    const value = source[key]
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text) return text
  }
  return ''
}

/**
 * 归一上游（页面 / 服务层）传来的印章载荷：`type` / `category` / `seal_type` 三写兼容。
 * 印文键口径：**`seal_name` 为准**（与平台 `sealName` 同源），旧键 `name` 保留为兼容别名。
 *
 * **R-31（2026-09-20）**：新增【印面风格】`face_style`（**印面级新键**）—— 录入面按它赋值，
 * 落库时写在**印面行**上；它与旧键 `seal_style`（白文 / 朱文 之流）**不是同一口径**，
 * 互不覆盖、互不回落。
 */
function normalizeSealPayload(payload = {}) {
  return {
    seal_name: pickText(payload, ['seal_name', 'name']), // 印文（**可空**；空则显示「佚名」）
    dynasty: pickText(payload, ['dynasty']),
    category: pickText(payload, ['type', 'category', 'seal_type']), // 印面内容（R-30）
    material: pickText(payload, ['material']),
    /* 形制（R-22）：**印章级固定属性、自由文本**（与「材质」同待遇；可空）。 */
    shape: pickText(payload, ['shape']),
    author: pickText(payload, ['author']),
    /* **作者引用型（person-model §4.1）**：新键 `author_person_id`（印面级；选填）。
       值域门由各入口在写之前判（`personReferenceDenial`），此处只归一取值。 */
    authorPersonId: pickText(payload, ['author_person_id']),
    /* R-59：【印文简体字】已退役，本归一器不再产出该字段（入口键面里也已无该键
       ⇒ 调用方仍传会被 `assertKnownKeys` 判 `INVALID_FIELD`，不静默丢弃）。 */
    transcription: pickText(payload, ['transcription']),
    sealStyle: pickText(payload, ['seal_style', 'style']),
    /* 印面风格（R-31）：**新键 `face_style`**（印面级），与旧 `seal_style` 互不回落。 */
    faceStyle: pickText(payload, ['face_style', 'faceStyle']),
    /* 印章大類：**新键 `seal_class`**（印面级；**无回落**，与 `face_style` 同口型）。 */
    sealClass: pickText(payload, ['seal_class', 'sealClass'])
  }
}

/** 缺失的必填项标签（空数组 ⇒ 全部齐备）。 */
function missingSealFields(clean) {
  return REQUIRED_SEAL_FIELDS.filter((field) => !clean[field.key]).map((field) => field.label)
}

/* --------------------------- id 生成（不得与既有冲突，§4.1.1 表下注 ②） --------------------------- */

/**
 * **识别编码口径（口径件 §3 / §4；R-5 全量重编）**：
 *   · `seal_no`（权威自增整数）→ `sid`（定长 5 位 base-22）；新印章 `stamp_id` 的值 **＝ `sid`**。
 *   · **`XA` + 9 位格式器已随 R-5 删除**：`formatSealStampId` 不再存在 ⇒ 仓内**不再产出** `XA…`
 *     新值（AC-98「已定义未使用」不命中）；旧种子 `XAI-0001`…`XAI-0008` 与旧纯数字形态
 *     **只读不写**，仅用于识别旧序号参与递增（§8.6 换算）。
 */
/** 旧口径 `XA` + 9 位（**只用于容错识别旧序号**；不产生新值）。 */
const SEAL_STAMP_ID_PATTERN = /^XA(\d{9})$/
/** 旧口径 `XAI-<数字>`：**只用于容错识别**（不参与新序号的递增）。 */
const LEGACY_STAMP_ID_PATTERN = /^XAI-(\d+)$/
/** 旧纯数字形态（云端实测 `stamp_id` ＝ `"1"`…`"79"`）：**只用于容错识别旧序号**。 */
const LEGACY_NUMERIC_STAMP_ID_PATTERN = /^(\d{1,12})$/

function uniqueId(base, taken) {
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

/**
 * **旧序号换算（§8.6 纯函数）**：旧 `stamp_id` ⇒ 参与新号递增的整数序号；认不出 ⇒ `null`。
 * 覆盖三种历史形态：纯数字 `"N"` / `XA` + 9 位 / `XAI-N`。**不改写任何旧行**，只取序号。
 */
function legacySealSerialOf(stampId) {
  const raw = String(stampId === undefined || stampId === null ? '' : stampId).trim()
  if (!raw) return null
  const numeric = LEGACY_NUMERIC_STAMP_ID_PATTERN.exec(raw)
  if (numeric) return Number(numeric[1])
  const xa = SEAL_STAMP_ID_PATTERN.exec(raw)
  if (xa) return Number(xa[1])
  const legacy = LEGACY_STAMP_ID_PATTERN.exec(raw)
  if (legacy) return Number(legacy[1])
  return null
}

/**
 * 下一个**印章自增号** `seal_no`（≥1）＝「既有 `seal_no`」与「可识别的旧序号」两者的最大值 +1。
 * 旧行的旧 `stamp_id` **一律不改写**（既有本地行的就地纠正走 bootstrap，不在本单）。
 */
function nextSealNo(rows) {
  let max = 0
  rows.forEach((row) => {
    const own = Number(row && row.seal_no)
    if (Number.isInteger(own) && own > max) max = own
    const legacy = legacySealSerialOf(row && row.stamp_id)
    if (legacy !== null && legacy > max) max = legacy
  })
  return max + 1
}

/**
 * 认领一个 `seal_no`：给了就用给的（**本地 dev 形态**），没给就 `nextSealNo`；**撞号顺延**。
 * 号域越界由调用方按 `encodeSealCode` 的结构化拒绝处理（此处不回绕、不截断）。
 */
function reserveSealNo(rows, providedNo) {
  const taken = new Set(rows.map((row) => String((row && row.stamp_id) || '')))
  let no = providedNo === null ? nextSealNo(rows) : providedNo
  let encoded = encodeSealCode(no)
  while (encoded.ok && taken.has(encoded.code)) {
    no += 1
    encoded = encodeSealCode(no)
  }
  return no
}

/**
 * 下一个印章编号：**＝ `sid`（R-5）** —— 定长 5 位 base-22，由 `seal_no` 重算。
 * （改前是 `XA` + 9 位序号；`formatSealStampId` 随之删除 ⇒ 仓内不再产出 `XA…` 新值。）
 */
function nextSealStampId(rows) {
  const encoded = encodeSealCode(nextSealNo(rows))
  return encoded.ok ? encoded.code : ''
}

/** 印章序号（用于派生印面 / 影像 id 的 `<序号>` 位，编号模板本身不变）。 */
function stampSerial(stampId) {
  const matched = SEAL_STAMP_ID_PATTERN.exec(String(stampId || ''))
  if (matched) return matched[1]
  const legacy = LEGACY_STAMP_ID_PATTERN.exec(String(stampId || ''))
  if (legacy) return legacy[1]
  return String(stampId || '').replace(/[^0-9A-Za-z]/g, '')
}

/** 印面 id：`fc-<印章序号>-<f|e><n>`（同类递增，冲突则继续挑）。 */
function nextFaceId(stampId, kind, taken) {
  const letter = kind === FACE_KIND.EDGE ? 'e' : 'f'
  const serial = stampSerial(stampId)
  let index = 1
  while (taken.has(`fc-${serial}-${letter}${index}`)) index += 1
  return `fc-${serial}-${letter}${index}`
}

/**
 * 下一个**印面自增号** `face_no`（≥1）＝既有 `face_no` 最大值 +1（无既有号 ⇒ 1）。
 * 旧行没有该键 ⇒ **不参与**递增（旧 `fc-…` 内部 id 与 `faceId` 一律不动，口径件 §3 末条）。
 */
function nextFaceNo(rows) {
  let max = 0
  rows.forEach((row) => {
    const own = Number(row && row.face_no)
    if (Number.isInteger(own) && own > max) max = own
  })
  return max + 1
}

/** 影像 id：`img-<印章序号><f|e>`（同类冲突则追加序号）。 */
function nextImageId(stampId, kind, taken) {
  const letter = kind === FACE_KIND.EDGE ? 'e' : 'f'
  return uniqueId(`img-${stampSerial(stampId)}${letter}`, taken)
}

/* ------------------------------- 内部工具 ------------------------------- */

/**
 * 取载荷里的**自增号（本地 dev 形态）**。
 * 缺省 ⇒ `{ok:true, value:null}`（走本地自增）；非法（非整数 / <1 / 非数字）
 * ⇒ `{ok:false, reason:'INVALID_VALUE', message}`（**结构化拒绝 ＋ 零写入**，判定在任何写入之前）。
 * @param {unknown} raw 载荷原值
 * @param {string} label 上屏标签（繁體）
 */
function parseProvidedNo(raw, label) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null }
  let value = null
  if (typeof raw === 'number' && Number.isInteger(raw)) value = raw
  else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) value = Number(raw.trim())
  if (value === null || value < 1) {
    return {
      ok: false,
      reason: 'INVALID_VALUE',
      message:
        `${label}必須是 ≥ 1 的整數（本地 dev 形態才可指定；權威號源是雲端計數器）；` +
        '已結構化拒絕，本次零寫入。'
    }
  }
  return { ok: true, value }
}

/**
 * **写之前**一次算清本次要落的印面号（`count` 个；给定首个号则从它起，缺省 `nextFaceNo`）。
 * 撞号顺延；号域越界 ⇒ 结构化拒绝（`INVALID_VALUE`，**零写入**）。
 * @returns {{ok:true, nos:number[]}|{ok:false, reason:string, message:string}}
 */
function planFaceNumbers(existingRows, providedFirstNo, count) {
  const taken = new Set(
    existingRows.map((row) => Number(row && row.face_no)).filter((n) => Number.isInteger(n) && n > 0)
  )
  let cursor = providedFirstNo === null ? nextFaceNo(existingRows) : providedFirstNo
  const nos = []
  while (nos.length < count) {
    while (taken.has(cursor)) cursor += 1
    const encoded = encodeFaceCode(cursor)
    if (!encoded.ok) return { ok: false, reason: 'INVALID_VALUE', message: encoded.message }
    nos.push(cursor)
    taken.add(cursor)
    cursor += 1
  }
  return { ok: true, nos }
}

function snapshotCollections() {
  return { seals: listSealRows(), faces: listFaceRows(), images: listImageRows() }
}

function restoreCollections(snapshot) {
  saveSealRows(snapshot.seals)
  saveFaceRows(snapshot.faces)
  saveImageRows(snapshot.images)
}

/** 回滚：把三个集合还原，并删掉本次新落盘的影像二进制（不留孤儿）。 */
async function rollbackTo(snapshot, beforeImageIds) {
  const fresh = listImageRows().filter((row) => !beforeImageIds.has(row.id))
  for (const row of fresh) {
    /* 只删本次新增行的二进制；复用既有影像行的情况不会出现在这里（不会新增行）。 */
    await deleteImageBinary(row.id)
  }
  restoreCollections(snapshot)
}

function imageRowSha(row, images) {
  if (!row) return ''
  const found = images.find((item) => item.id === row.face_image_id)
  return found ? String(found.sha256 || '') : ''
}

/**
 * **防重键（实现自选口径，规范只要求可机械判负）**：
 *   ① 印面级 ＝ `(sealId, kind, sha256(印面图二进制))` —— 语义等价的印面（同印章 · 同类别 · 同图内容）
 *      只保留 1 个；重复提交返回 `deduped: true`，**不新增印面行、不新增影像行、不重复落二进制**。
 *   ② 印章级 ＝ `(印文, 朝代, 分类, sha256(印面图))` —— 整枚印章意义上的语义等价（同一张图重复提交
 *      「上传印章」）同样不新增。**印文即 `seal_name`（本单口径②：名称概念删除、印文可空）**，
 *      印文为空串时按空串参与比较。
 *   ③ 二进制级 ＝ IndexedDB 键 `asset:<影像 id>`；同印章同 sha 命中既有影像行时**复用该行**，不重复写库。
 */
function findFaceByDedupe(sealId, kind, sha) {
  if (!sha) return null
  const images = listImageRows()
  return (
    listFaceRows().find(
      (row) =>
        (row.sealId || row.stamp_id) === sealId &&
        row.kind === kind &&
        imageRowSha(row, images) === sha
    ) || null
  )
}

function findEquivalentSeal(clean, sha) {
  const images = listImageRows()
  const faces = listFaceRows()
  /* 印章级防重键（本单口径②）：`(印文, 朝代, 分类, sha256(印面图))` —— **印文可为空串**。 */
  const seal = listSealRows().find(
    (row) =>
      String(row.seal_name || '') === clean.seal_name &&
      String(row.dynasty || '') === clean.dynasty &&
      String(row.seal_type || '') === clean.category
  )
  if (!seal) return null
  const face = faces.find(
    (row) =>
      (row.sealId || row.stamp_id) === seal.stamp_id &&
      row.kind === FACE_KIND.FACE &&
      imageRowSha(row, images) === sha
  )
  if (!face) return null
  const image = images.find((item) => item.id === face.face_image_id) || null
  return { seal, face, imageId: image ? image.id : '' }
}

/* --------------------------- ① 新增印章（管理员） --------------------------- */

/**
 * 新增印章行（数据层写方法①）。必填缺失即拒、**不落任何记录**。
 * `source = 'manual'` / `uploaded_by` / `created_at` 三处必落（§4.1.1 表下注 ①）。
 *
 * **R-49（2026-09-20｜键白名单门）**：本入口只写**印章实体**的键（`SEAL_INSERT_INPUT_FIELDS`）；
 * 其它键（典型：**印面级的 `face_style`**、`faceImage` 之流）⇒ 结构化
 * `{ok:false, reason:'INVALID_FIELD'}` ＋ **零写入**。改前它们是**静默丢弃**（`ok:true` 却什么都没写）
 * —— 缺陷根因；canonical 组合入口 `createSealWithFaceRows` 有门，故**只有低层单表入口漏了**。
 * 组合入口传进来的载荷已在 `pickSealInsertPayload` 里**只挑印章键**，故本门不影响它。
 * @returns {{ok:boolean, row?:object, stampId?:string, reason?:string, missing?:string[], message:string}}
 */
export function insertSealRow(actor, payload = {}) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以上傳印章（新增進藏品庫）`)
  if (denied) return denied
  /* **R-49 第 1 条（键白名单门）**：在任何写入之前判定 ⇒ 拒绝即零写入。 */
  const invalidField = assertKnownKeys(payload, SEAL_INSERT_INPUT_FIELDS, '印章實體')
  if (invalidField) return invalidField
  const clean = normalizeSealPayload(payload)
  const missing = missingSealFields(clean)
  if (missing.length > 0) {
    return {
      ok: false,
      reason: 'MISSING_REQUIRED',
      missing,
      message: `請補全必填項：${missing.join('、')}`
    }
  }
  /* 第二道门（R-20）：朝代值域 —— 必填门在前（空值已按 `MISSING_REQUIRED` 拒），此处判“值在不在集合内”。 */
  const dynastyDenied = dynastyValueDenial(clean.dynasty)
  if (dynastyDenied) return dynastyDenied
  /* 第二道门（R-30）：**印面内容**值域 —— 新写入的 `seal_type` 必须 ∈ 9 类
     （既有行的旧值不受影响，本门只拦新写入）。 */
  const contentDenied = faceContentValueDenial(clean.category)
  if (contentDenied) return contentDenied
  /* ⚠️ **P1-2**：印章行**不落引用副本** ⇒ 本入口（印章实体）**不判**、不写 `author_person_id`
     —— 该键已不在 `SEAL_INSERT_INPUT_FIELDS`（传进来会先被键白名单门判 `INVALID_FIELD`）。
     引用的值域门（`personReferenceDenial`）由**印面级入口 / 组合入口**在写前判。 */
  const rows = listSealRows()
  /* **识别编码（口径件 §3；R-5）** —— `stamp_id` 的值 **＝ `sid`**（5 位字母）：
     · `seal_no`：**本地 dev 形态**允许调用方指定（**dev 降级**，返回里 `number_source` 如实标注；
       云端权威形态由云函数 `xiai_counters` 原子发号、以服务端回包为准，前端不得自证权威）；
       未指定 ⇒ 本地自增 `nextSealNo`；**撞号顺延**。
     · `sid`：**恒由 `seal_no` 重算** —— 载荷里的 `sid` 一律**不采信**（覆盖并如实回显）。
     · 号域越界 ⇒ **结构化拒绝 ＋ 零写入**（判定在 `saveSealRows` 之前）。 */
  const providedSealNo = parseProvidedNo(payload.seal_no, '印章自增號')
  if (!providedSealNo.ok) return providedSealNo
  const sealNo = reserveSealNo(rows, providedSealNo.value)
  const encodedSeal = encodeSealCode(sealNo)
  if (!encodedSeal.ok) return { ok: false, reason: 'INVALID_VALUE', message: encodedSeal.message }
  const stampId = encodedSeal.code
  const numberSource = providedSealNo.value === null ? 'LOCAL_AUTO' : 'DEV_CLIENT'
  const providedSid = pickText(payload, ['sid'])
  const at = nowIso()
  const row = {
    seal_no: sealNo, // 识别编码：权威自增号（R-5）
    sid: stampId, // 识别编码：由 `seal_no` **恒重算**（不独立分配）
    sealGroupId: `g-${stampSerial(stampId)}`,
    stamp_id: stampId, // **R-5：值 ＝ `sid`**（旧 `XA…` / 纯数字形态不再产生）
    id: stampId, // §4.1.1 规范字段名（R-5 起 ＝ `sid`）
    seal_name: clean.seal_name, // 印文（**可空**；空则对外显示「佚名」）
    name: clean.seal_name, // 兼容别名（＝印文）
    transcription: clean.transcription,
    dynasty: clean.dynasty, // 广场筛选维度（必填）
    seal_type: clean.category, // 广场筛选维度（必填）
    category: clean.category,
    seal_style: clean.sealStyle,
    material: clean.material,
    shape: clean.shape, // 印章级固定属性【形制】（R-22：自由文本，可空 ⇒ 视图模型给空串）
    asset_kind: 'SEAL',
    review_status: 'APPROVED', // 管理员上传即生效（与实物照片同口径，不进审核队列）
    /* R-59：不写【印文简体字】键（逐键输出无该键）。 */
    author: clean.author,
    /* ⚠️ **P1-2**：印章行**不落** `author_person_id`（引用只在**印面行**存在，避免双写漂移）；
       旧 `author`（自由文本）逐字保留作历史回落。 */
    source: MANUAL_SOURCE,
    uploaded_by: actor.id,
    created_at: at,
    updated_at: at
  }
  saveSealRows([...rows, row])
  return {
    ok: true,
    row,
    stampId,
    /* **如实回显识别编码**（口径件 §3：调用方传的 `sid` 一律被重算值覆盖）。 */
    code: { seal_no: sealNo, sid: stampId, number_source: numberSource, provided_sid: providedSid },
    message: `已新增印章《${sealDisplayName(clean)}》（${stampId}）`
  }
}

/* --------------------------- ② 上传印面图（管理员） --------------------------- */

/**
 * 上传影像（数据层写方法②的影像一侧；`kind` 只取 `FACE` / `EDGE`）。
 * 二进制 → IndexedDB；**元数据（标量）→ localStorage**（§4.1.3 表下注）。
 * 同印章同内容（同 `sha256`）的影像**复用既有行**，不重复落库。
 *
 * **R-49**：① 键白名单门 —— 只收 `IMAGE_INSERT_INPUT_FIELDS`，其余键 ⇒ `INVALID_FIELD` ＋ 零写入；
 * ② 值域门 —— `kind` 不在 `FACE_KIND` 之内 ⇒ `INVALID_VALUE` ＋ 零写入（改前是**静默归一**成 `FACE`）。
 */
export async function insertImageRow(actor, payload = {}) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以上傳印面圖`)
  if (denied) return denied
  /* **R-49 第 1 条**：键白名单门。 */
  const invalidField = assertKnownKeys(payload, IMAGE_INSERT_INPUT_FIELDS, '影像實體')
  if (invalidField) return invalidField
  /* **R-49 第 2 条**：`kind` 值域门（不在 `FACE_KIND` 之内 ⇒ 拒，不得静默当印面）。 */
  const kindDenied = faceKindValueDenial(payload.kind)
  if (kindDenied) return kindDenied
  const sealId = pickText(payload, ['sealId', 'stampId', 'stamp_id'])
  if (!sealId) {
    return { ok: false, reason: 'MISSING_REQUIRED', missing: ['所屬印章'], message: '請補全必填項：所屬印章' }
  }
  const kind = String(payload.kind || '').trim() === FACE_KIND.EDGE ? FACE_KIND.EDGE : FACE_KIND.FACE
  const input = payload.image !== undefined ? payload.image : payload.dataUrl
  const image = normalizeImagePayload(input)
  if (!image.ok) return { ok: false, reason: imageReasonOf(image), message: image.message }

  const images = listImageRows()
  const existing = images.find((row) => row.stamp_id === sealId && row.sha256 === image.sha256 && row.kind === kind)
  if (existing) {
    return {
      ok: true,
      deduped: true,
      row: existing,
      message: '該影像此前已上傳（內容相同），已複用既有影像，未重複落庫'
    }
  }

  const assetId = nextImageId(sealId, kind, new Set(images.map((row) => row.id)))
  /* ---------------------------------------------------------------------------
     **K-P5b（2026-09-23）｜寫入面切遠端**：
     新增產物（存儲件容器 ＝ 單頁 8bit Deflate TIFF）⇒ **先交服務端權威存儲**（內容尋址）
     取得 `sha256` / `bytesLength`，**行內只存 digest ＋ 體量 ＋ 容器**，
     **二進制不再寫 IndexedDB**（`storage` 如實記為 `server`）；
     **失敗 ⇒ 結構化失敗 ＋ 零寫入**（不落行、不落二進制、不產重複行 / 半寫行）。
     存量 / 非源面容器（含舊 8 色索引 PNG）⇒ **既有本機影像庫寫入路徑一行未改**。
     --------------------------------------------------------------------------- */
  const storedBytesLength = Number(image.bytesLength)
  let authority = null
  if (image.mime === STORAGE_MIME) {
    const remote = await storeArtifactBytes(image.bytes)
    if (!remote.ok) {
      return {
        ok: false,
        reason: remote.reason || 'STORAGE_UNAVAILABLE',
        message: `影像入庫失敗：${remote.message}（本次未寫入任何影像行 / 二進制，可重試）`
      }
    }
    authority = remote
  } else {
    const stored = await putImageBinary(assetId, image.bytes)
    if (!stored.ok) {
      return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: `影像庫寫入失敗：${stored.message}` }
    }
  }
  const digest = authority ? authority.sha256 : image.sha256
  const bytesLength = authority ? authority.bytesLength : storedBytesLength
  const at = nowIso()
  const row = {
    id: assetId, // §4.1.3 asset.id
    assetId,
    stamp_id: sealId, // 兼容别名（既落盘服务按它定位），勿删
    sealId,
    ownerType: 'face',
    ownerId: payload.faceId || '',
    kind, // 仍只取 FACE / EDGE（不因存储分层新增第三种）
    sha256: digest,
    bytes: bytesLength, // 既有语义（number）**未回退**
    /* **K-P5b**：显式体量键（与 `bytes` 同值同义，供读取面分流 / 取证直读）。 */
    bytesLength,
    width: image.width,
    height: image.height,
    colorMode: image.colorMode,
    color_mode: image.colorMode, // 兼容既落盘视图用字
    /* **K4 收口（2026-09-21）**：`assetmeta.js` 早已能从字节判出这四个键，但本行此前**只落**
       `colorMode`/`color_mode` ⇒ AC-96「数据面必须能判」只在**返回值**可判、**落盘不可判**。
       新建行**一并落这四个键**（来源＝`normalizeImagePayload` 从**字节**得出的统一形状，
       取不到即 `null` / `0` —— **不猜**）；与 `color_mode` 同处、同一份真源，不另立第二套判据。
       ⚠️ 这四个键是**影像编码口径**（像素怎么存的），**不是**印面上色信息（R-135 起
       「配色類型」整体退场、上色面随之退场）。 */
    colorType: image.colorType,
    bitDepth: image.bitDepth,
    paletteEntries: image.paletteEntries,
    neutral: image.neutral,
    mime: image.mime,
    /* **K-P5b**：二進制去向如實記 —— `server` ＝ 服務端權威庫（本單新寫入的行，**本機零二進制**）；
       `indexeddb` ＝ 既有本機影像庫（存量 / 非源面容器，路徑一字未改）。 */
    storage: authority ? AUTHORITY_STORAGE_SERVER : 'indexeddb',
    /* **M-1（2026-10-08）**：`storage_key` 由權威方的回包決定 ——
       A 路（本機權威庫）⇒ 回包 `storageKey` 為空串 ⇒ 行上仍 `''`（**既有口徑一字未改**）；
       B 路（客戶端直傳雲存儲）⇒ ＝ 對象鍵 `xiai/images/<sha 前兩位>/<sha>.tiff`
       （與既有展示件行的 `storage_key` 同族；**讀面仍只走既有那一族機制**）。 */
    storage_key: authority ? String(authority.storageKey || '') : assetBlobKey(assetId),
    /* **K-P5b**：權威庫的**相對路徑形狀**（`<sha256[:2]>/<sha256>.tiff`；**不含絕對路徑**）。 */
    authority_rel_path: authority ? authority.relPath : '',
    /* **R-87（2026-09-21｜Kong-I1）**：**切片元数据**（`{directions, ratios, cols, rows, cuts}`）
       —— 新建影像行**落盘**该键；内容由 `sliceMetaOf(assetId, kind)` **确定性派生**
       （同 id 必同结果 ⇒ 既有行无需迁移，派生即可复现；DB 仍只存**完整源图 + 元数据**，R-88）。 */
    [SLICE_META_FIELD]: sliceMetaOf(assetId, kind),
    source: MANUAL_SOURCE,
    uploaded_by: actor.id,
    created_at: at
  }
  saveImageRows([...images, row])
  return {
    ok: true,
    deduped: false,
    row,
    /* **上屏如實（§3.28.4）**：入庫面如實說出容器（單頁 8bit Deflate TIFF）與二進制去向。 */
    message: authority
      ? `印面圖已上傳（單頁 8bit Deflate TIFF 已交服務端權威存儲；影像行只存摘要 sha256、體量與容器類型，本機不再留存二進制）`
      : '印面圖已上傳（二進制已落本地影像庫）'
  }
}

export async function insertFaceRow(actor, payload = {}) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以在印章下新增印面`)
  if (denied) return denied
  /* **R-49 第 1 条（键白名单门）**：先判 `material`（R-32 移级，有**更具体的指路文案**），
     再判通用键白名单 —— 两者都是 `INVALID_FIELD` ＋ 零写入。
  if (Object.prototype.hasOwnProperty.call(payload, 'material')) {
    const given = normalizeMaterial(payload.material)
    return {
      ok: false,
      reason: 'INVALID_FIELD',
      message:
        '【材質】屬印章級固定屬性（R-32 已從印面級移入印章級），印面級入口不接受該字段；' +
        `請改用印章級入口（writeSealFixedAttributes / services.updateSealAttributes）寫「${given === '' ? '（空值）' : given}」`
    }
  }
  const invalidField = assertKnownKeys(payload, FACE_INSERT_INPUT_FIELDS, '印面實體')
  if (invalidField) return invalidField
  /* **R-49 第 2 条（值域门）**：`kind` 不在 `FACE_KIND` 之内 ⇒ `INVALID_VALUE`（改前静默当 FACE）。 */
  const kindDenied = faceKindValueDenial(payload.kind)
  if (kindDenied) return kindDenied
  const sealId = pickText(payload, ['sealId', 'stampId', 'stamp_id'])
  if (!sealId) {
    return { ok: false, reason: 'MISSING_REQUIRED', missing: ['所屬印章'], message: '請補全必填項：所屬印章' }
  }
  const kind = String(payload.kind || '').trim() === FACE_KIND.EDGE ? FACE_KIND.EDGE : FACE_KIND.FACE
  const sealRow = listSealRows().find((row) => row.stamp_id === sealId)
  if (!sealRow) return { ok: false, reason: 'UNKNOWN_SEAL', message: `未找到該印章：${sealId}` }

  /* 第二道门（R-20）：**只判“显式传入”的朝代**（新值必须 ∈ 15 类）；
     继承自所属印章的旧值**原样照抄**（R-21：旧值不改写，不得因新值域而挡住既有印章加印面）。 */
  const explicitDynasty = pickText(payload, ['dynasty'])
  if (explicitDynasty) {
    const dynastyDenied = dynastyValueDenial(explicitDynasty)
    if (dynastyDenied) return dynastyDenied
  }
  /* 第二道门（R-30 / R-31）：**只判“显式传入”的印面内容与印面风格**（新值必须 ∈ 9 / 23 类）；
     继承自所属印章的旧 `seal_type` **原样照抄**（R-21 / R-32：旧值不改写，不得因新值域
     而挡住「给旧印章加印面」）；`face_style` 是新字段，旧行没有 ⇒ 无继承、只有显式传入。 */
  const explicitContent = pickText(payload, ['type', 'category', 'seal_type'])
  if (explicitContent) {
    const contentDenied = faceContentValueDenial(explicitContent)
    if (contentDenied) return contentDenied
  }
  const explicitFaceStyle = pickText(payload, ['face_style', 'faceStyle'])
  if (explicitFaceStyle) {
    const styleDenied = faceStyleValueDenial(explicitFaceStyle)
    if (styleDenied) return styleDenied
  }
  /* 第二道门（大類）：**只判“显式传入”的 `seal_class`**（新值必须 ∈ 3 类）；无回落、旧行无该键。 */
  const explicitSealClass = pickText(payload, ['seal_class', 'sealClass'])
  if (explicitSealClass) {
    const classDenied = sealClassValueDenial(explicitSealClass)
    if (classDenied) return classDenied
  }
  /* **R-32（材质移级）**：印面级已无 `material` 字段 —— 本入口在**开头**就已按「多给了
     不该给的键」判 `INVALID_FIELD` ＋ **零写入**（见函数首段；R-49 起改为**按键存在**判定）。

  /* 印面的可标记属性：显式传入优先，缺则继承所属印章。 */
  /* **P1-2 修正**：印章行**不落引用副本** ⇒ 引用继承源改为**该印章的主印面**的印面级引用
     （单点 `primaryFaceIn`），**不再读 `sealRow.author_person_id`**（该键已不存在）。 */
  const sealPrimaryFace = primaryFaceIn(
    listFaceRows().filter((row) => (row.sealId || row.stamp_id) === sealId)
  )
  const inherit = {
    seal_name: sealRow.seal_name, // 印文（可空）
    dynasty: sealRow.dynasty,
    type: sealRow.seal_type,
    author: sealRow.author,
    author_person_id: (sealPrimaryFace && sealPrimaryFace.author_person_id) || '',
    transcription: sealRow.transcription
  }
  const explicit = { ...payload }
  /* 旧键 `name` 仅作兼容别名：显式给了就按印文等同处理，且**优先于继承值**。 */
  if (explicit.seal_name === undefined && explicit.name !== undefined) explicit.seal_name = explicit.name
  const clean = normalizeSealPayload({ ...inherit, ...explicit })
  /* 第二道门（person-model §4.1）：**作者引用值域**（显式传入优先、缺则继承）——
     非空引用必须指向既有印人；写之前判定 ⇒ 拒绝即零写入。 */
  const personDenied = personReferenceDenial(clean.authorPersonId)
  if (personDenied) return personDenied
  const missing = missingSealFields(clean)
  if (missing.length > 0) {
    return { ok: false, reason: 'MISSING_REQUIRED', missing, message: `請補全必填項：${missing.join('、')}` }
  }

  /* 影像：现传 / 指定既有编号二选一；FACE 必须有图。 */
  const before = snapshotCollections()
  const beforeImageIds = new Set(before.images.map((row) => row.id))
  let faceImageId = pickText(payload, ['faceImageId', 'face_image_id'])
  let newImageRow = null
  const imageInput = payload.faceImage !== undefined ? payload.faceImage : payload.image
  if (imageInput !== undefined && imageInput !== null && imageInput !== '') {
    const stored = await insertImageRow(actor, { sealId, kind, image: imageInput, faceId: payload.id || '' })
    if (!stored.ok) return stored
    newImageRow = stored.row
    faceImageId = stored.row.id
  } else if (faceImageId && !listImageRows().some((row) => row.id === faceImageId)) {
    return { ok: false, reason: 'UNKNOWN_IMAGE', message: `未找到編號爲「${faceImageId}」的影像，無法作爲印面圖片` }
  }
  if (kind === FACE_KIND.FACE && !faceImageId) {
    return { ok: false, reason: 'MISSING_REQUIRED', missing: ['印面圖'], message: '請補全必填項：印面圖' }
  }

  /* 防重：同印章 · 同类别 · 同图内容 ⇒ 语义等价印面只保留 1 个。 */
  const images = listImageRows()
  const sha = newImageRow ? newImageRow.sha256 : imageRowSha({ face_image_id: faceImageId }, images)
  const duplicate = findFaceByDedupe(sealId, kind, sha)
  if (duplicate) {
    if (newImageRow) await rollbackTo(before, beforeImageIds)
    return {
      ok: true,
      deduped: true,
      row: duplicate,
      message: '該印面已存在（同一印章 · 同一類別 · 同一圖），本次未重複新增'
    }
  }

  const faces = listFaceRows()
  const faceId = uniqueId(pickText(payload, ['id']) || nextFaceId(sealId, kind, new Set(faces.map((row) => row.id))), new Set(faces.map((row) => row.id)))
  /* **识别编码（口径件 §3；印面侧）**：`face_no` 本地 dev 可指定（dev 降级、撞号顺延），
     `fid` **恒由 `face_no` 重算**（载荷里的 `fid` 不采信）；号域越界 ⇒ 零写入。 */
  const providedFaceNo = parseProvidedNo(payload.face_no, '印面自增號')
  if (!providedFaceNo.ok) return providedFaceNo
  const plannedFace = planFaceNumbers(faces, providedFaceNo.value, 1)
  if (!plannedFace.ok) return plannedFace
  const faceNo = plannedFace.nos[0]
  const encodedFace = encodeFaceCode(faceNo)
  const faceNumberSource = providedFaceNo.value === null ? 'LOCAL_AUTO' : 'DEV_CLIENT'
  const at = nowIso()
  const row = {
    id: faceId,
    sealId,
    stamp_id: sealId, // 兼容别名，勿删
    face_no: faceNo, // 识别编码：印面自增号（R-5）
    fid: encodedFace.code, // 识别编码：由 `face_no` 恒重算
    kind,
    face_image_id: faceImageId || null,
    /* **R-32 / AC-67**：新建印面**不写印面级 `material` 键**（材质真源在印章行 ⇒
       **该键不出现在新建行里**，逐键输出无 `material`）；既有印面行上的旧值**保留不改写**。
       显式传 material 已在上方按「键存在」判 `INVALID_FIELD`。 */
    edge_image_ids: normalizeEdgeIds(
      /* **R-49**：规范名 `edge_image_ids` 与旧别名 `edgeImageIds` **都真读**（改前只读旧别名
         ⇒ 传规范名会被静默丢弃）。 */
      payload.edgeImageIds !== undefined ? payload.edgeImageIds : payload.edge_image_ids
    ),
    /* R-59：不写【印文简体字】键（逐键输出无该键）。 */
    seal_name: clean.seal_name,
    dynasty: clean.dynasty,
    seal_type: clean.category,
    face_style: clean.faceStyle, // 印面风格（R-31：新键，印面级）
    seal_class: clean.sealClass, // 印章大類（**印面级**新键；**无回落**，空值即落空串）
    author: clean.author,
    /* **作者引用型（person-model §4.1）**：印面行落可空引用（**旧 author 文本一字不改**）。 */
    author_person_id: clean.authorPersonId,
    transcription: clean.transcription,
    source: MANUAL_SOURCE,
    uploaded_by: actor.id,
    created_at: at,
    updated_at: at
  }
  saveFaceRows([...faces, row])
  return {
    ok: true,
    deduped: false,
    row,
    /* **如实回显识别编码**（`fid` 恒由 `face_no` 重算，传入值一律被覆盖）。 */
    code: { face_no: faceNo, fid: encodedFace.code, number_source: faceNumberSource },
    message: `已新增${kind === FACE_KIND.EDGE ? 'side face' : '印面'}（${faceId}）`
  }
}

/* ============================================================================
   印面影像替换（**原子**）：新增影像行 + 改印面指向，**旧影像一律保留**
   ----------------------------------------------------------------------------
   为什么是「新增 + 改指向」而不是「覆盖旧影像」：替换印面图是**不可逆**的外观改动，
   旧影像（行 + 二进制）是评审 / 回溯的唯一凭据 ⇒ 一律不删、不改写；
   本函数对既有集合**只增不改**（除目标印面自身的 `face_image_id` / `updated_at`）。
   去重口径沿用 `insertImageRow`（同印章 · 同类别 · 同 sha256 ⇒ 复用既有行，不重复落库）。
   ============================================================================ */

/**
 * **原子**替换某个印面的印面图。
 *
 * 顺序：**先校验（权限 / 印面存在 / 影像可解析）→ 再落盘**；落盘分两步
 * （① 新增影像行 + 二进制 ② 改印面 `face_image_id`），任一步失败 ⇒ **回滚**
 * （三个集合还原 + 删除**本次新增行**的二进制）⇒ 不留半成品影像行 / 半成品二进制。
 *
 * 权限：非管理员一律**结构化拒绝** `{ok:false, reason:'FORBIDDEN'}`，
 * 且**不写任何一行、不落任何二进制**（数据层独立拒绝越权写，不依赖 UI 隐藏入口）。
 *
 * 影像类别 `kind`：取目标印面自身的类别（`FACE` 印面 ⇒ `FACE` 影像 / 边款印面 ⇒ `EDGE` 影像），
 * 与「边款是 `kind = EDGE` 的特殊印面」的既有模型一致。
 *
 * 影像元数据（尺寸 / mime / 摘要 / 体量）一律**由字节解析得出**（`normalizeImagePayload`），
 * 不采信调用方的声称值；调用方传入的 `width` / `height` 如有出入，在 `message` 里如实并列。
 *
 * @param {object|null} actor 操作者（须为管理员）
 * @param {string} faceId 目标印面编号
 * @param {Uint8Array|ArrayBuffer|string|{bytes:Uint8Array, mime?:string, width?:number, height?:number}} imageInput
 *        影像内容（二进制 / `data:image/...;base64,...`；也接受带 `bytes` 的载荷对象）
 * @returns {Promise<{ok:boolean, faceImageId?:string, previousFaceImageId:string|null, faceId?:string,
 *   sealId?:string, face?:object, image?:object, deduped?:boolean,
 *   claimed?:{width:number,height:number}, reason?:string, message:string}>}
 *   - 成功：`faceImageId` ＝ 新指向的影像编号，`previousFaceImageId` ＝ 替换前的编号（原本无图则为 `null`）；
 *     旧影像行与二进制**仍然在库**（`previousFaceImageId` 可读回）。
 *   - 拒绝：非管理员 ⇒ `reason:'FORBIDDEN'`；印面不存在 ⇒ `UNKNOWN_FACE`；
 *     影像不可解析 ⇒ `UNRECOGNIZED_IMAGE`；二进制写库失败 ⇒ `STORAGE_UNAVAILABLE`（已回滚）。
 */
export async function replaceFaceImage(actor, faceId, imageInput) {
  /* ① 权限（数据层硬拦截）：非管理员 ⇒ **结构化拒绝**（`reason:'FORBIDDEN'`），**不产生任何写入**。 */
  const deniedByRole = forbiddenFor(actor, `僅${ADMIN_LABEL}可以重新上傳印面圖`)
  if (deniedByRole) {
    return { ...deniedByRole, previousFaceImageId: null }
  }

  const id = pickText({ faceId }, ['faceId'])
  if (!id) {
    return { ok: false, reason: 'MISSING_FACE', previousFaceImageId: null, message: '未指定要替換影像的印面' }
  }
  const target = readFaceCollection().find((row) => row.id === id)
  if (!target) {
    return { ok: false, reason: 'UNKNOWN_FACE', previousFaceImageId: null, message: `未找到該印面：${id}` }
  }
  const previousFaceImageId = target.face_image_id || null
  const sealId = target.sealId || target.stamp_id || ''
  if (!sealId) {
    return {
      ok: false,
      reason: 'UNKNOWN_SEAL',
      previousFaceImageId,
      message: `印面 ${id} 未掛到任何印章上，無法新增影像`
    }
  }

  /* ② 影像内容：**先解析（含必填 / 体积 / 形态校验）**，解析不过 ⇒ 一行都不写。 */
  const payload = imageInput && typeof imageInput === 'object' && !ArrayBuffer.isView(imageInput)
    ? imageInput
    : { bytes: imageInput }
  const claimed = {
    width: Number.isFinite(Number(payload.width)) ? Math.round(Number(payload.width)) : 0,
    height: Number.isFinite(Number(payload.height)) ? Math.round(Number(payload.height)) : 0
  }
  const raw = payload.bytes !== undefined ? payload.bytes : payload.dataUrl !== undefined ? payload.dataUrl : imageInput
  const image = normalizeImagePayload(raw)
  if (!image.ok) {
    return { ok: false, reason: imageReasonOf(image), previousFaceImageId, message: image.message }
  }

  /* ③ 落盘（原子）：新增影像行 → 改印面指向；任一步失败即回滚。 */
  const before = snapshotCollections()
  const beforeImageIds = new Set(before.images.map((row) => row.id))
  try {
    const stored = await insertImageRow(actor, {
      sealId,
      kind: target.kind === FACE_KIND.EDGE ? FACE_KIND.EDGE : FACE_KIND.FACE,
      image: image.bytes,
      faceId: id
    })
    if (!stored.ok) {
      await rollbackTo(before, beforeImageIds)
      return { ...stored, previousFaceImageId }
    }
    /* 元数据「写了但没落盘」的兜底（localStorage 满 / 被禁用时 `writeKey` 只返回 false，
       `insertImageRow` 无从察觉）：**回读校验**新影像行确实在库，否则回滚 ⇒
       绝不把印面指向一个不存在的影像行（「有指向无图」比失败更糟）。 */
    if (!listImageRows().some((row) => row.id === stored.row.id)) {
      /* 新行的二进制此刻**已经落盘**，但行没落盘 ⇒ 先按裸键删掉它（此时它不在任何集合里，
         `rollbackTo` 的「新增行」枚举不到它），再回滚集合 ⇒ 不留孤儿二进制。 */
      await deleteImageBinary(stored.row.id)
      await rollbackTo(before, beforeImageIds)
      return {
        ok: false,
        reason: 'STORAGE_UNAVAILABLE',
        previousFaceImageId,
        message: '影像元數據未能落盤（本地存儲不可寫），本次替換已回滾，未產生半成品影像'
      }
    }

    const written = writeFaceFixedAttributes(actor, id, { face_image_id: stored.row.id })
    const fresh = listImageRows().find((row) => row.id === stored.row.id) || stored.row
    const sameAsBefore = stored.deduped === true && previousFaceImageId === stored.row.id
    /* **K-P5b5（2026-09-23｜D2 修）**：尺寸的真源只有一个 ＝ 存储件的字節。
       `fresh.width` / `fresh.height` 为 0 ⇒ 语义是**本次没解析出尺寸**（容器不被字節解析器认
       得时的兜底值），**不是**「尺寸就是 0」。
       改前的文案在这一档上不实：既把 0 当尺寸印出来，又说「以解析值爲準」（把一个**没解析出来**
       的值说成已解析的裁决值）。⇒ 尺寸读数与「声称值对照」两处一律分档如实：
       解析出 ⇒ 印数字（双方不等时并列并可判「以解析值爲準」）；解析不出 ⇒ 明说未解析、不采任何一方。 */
    const parsedDims = fresh.width > 0 && fresh.height > 0
    const claimedGiven = claimed.width > 0 && claimed.height > 0
    const dimsNote = !claimedGiven
      ? ''
      : parsedDims
        ? (claimed.width !== fresh.width || claimed.height !== fresh.height
            ? `（調用方聲稱 ${claimed.width} × ${claimed.height}，按字節解析實爲 ${fresh.width} × ${fresh.height}，以解析值爲準）`
            : '')
        : `（調用方聲稱 ${claimed.width} × ${claimed.height}，但按字節未解析出尺寸（容器 ${fresh.mime || '認不出'}）——此行尺寸如實留待字節解析可用時再判，不採任何一方）`
    const dimsText = parsedDims ? `${fresh.width} × ${fresh.height}` : `尺寸未解析（容器 ${fresh.mime || '認不出'}）`
    return {
      ok: true,
      deduped: stored.deduped === true,
      sealId,
      faceId: id,
      faceImageId: stored.row.id,
      previousFaceImageId,
      image: fresh,
      face: written,
      claimed,
      message: sameAsBefore
        ? `本次所選圖與當前印面圖內容相同（影像編號 ${stored.row.id}），未新增影像行，印面指向未變`
        : `印面圖已替換：影像編號 ${previousFaceImageId || '（原無）'} → ${stored.row.id}；` +
          `舊影像行與二進制保留未刪。新影像 ${dimsText} · ${fresh.mime} · ${fresh.bytes} 字節${dimsNote}`
    }
  } catch (err) {
    await rollbackTo(before, beforeImageIds)
    return {
      ok: false,
      reason: 'ERROR',
      previousFaceImageId,
      message: `替換印面圖失敗：${(err && err.message) || '未知原因'}（已回滾，未產生半成品影像）`
    }
  }
}

/* ------------------ 组合写：新增印章 + 印面 + 印面图（原子，无半成品） ------------------ */

/**
 * 「上传印章」的**写前校验面**（**零副作用、零写入**）—— 本地形态（`local-dev`）与云端形态
 * （`cloud`）**共用同一道门**，不长出第二套判据：键白名单（R-49）→ 归一 → 必填 → 朝代 / 印面内容 /
 * 印面风格 / 大類值域门 → 作者引用值域门 → 影像可解析（印面必填、边款可选）→ 印面号规划 →
 * 印章级语义防重。
 *
 * **本机号源只归本地形态**：`plannedFaceNos` 是 `local-dev` 形态用的；云端形态**一律不采信**
 * （`seal_no` / `face_no` 由云函数 `xiai_counters` 发放，以服务端回包为准）。
 * @param {{id:string, role:string}|null} actor
 * @param {object} payload 组合入口载荷（键面 `SEAL_COMPOSITE_INPUT_FIELDS`）
 * @returns {{ok:true, clean:object, faceImage:object, faceInput:any, edgeInput:any,
 *            edgeImage:object|null, plannedFaceNos:object, equivalent:object|null}
 *          |{ok:false, reason:string, message:string, missing?:string[]}}
 */
export function planSealWithFaceInput(actor, payload = {}) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以上傳印章（新增進藏品庫）`)
  if (denied) return denied
  /* **R-49 第 1 条（键白名单门）**：在任何副作用（影像解析 / 落盘）之前拒绝（零写入）。 */
  const invalidField = assertKnownKeys(payload, SEAL_COMPOSITE_INPUT_FIELDS, '新增印章入口')
  if (invalidField) return invalidField
  const clean = normalizeSealPayload(payload)
  const missing = missingSealFields(clean)
  if (missing.length > 0) {
    return { ok: false, reason: 'MISSING_REQUIRED', missing, message: `請補全必填項：${missing.join('、')}` }
  }
  /* 第二道门（R-20）：朝代值域 —— 在任何副作用（影像解析 / 落盘）之前拒绝（零写入）。 */
  const dynastyDenied = dynastyValueDenial(clean.dynasty)
  if (dynastyDenied) return dynastyDenied
  /* 第二道门（R-30）：印面内容值域 —— 同样在任何副作用之前（零写入）。 */
  const contentDenied = faceContentValueDenial(clean.category)
  if (contentDenied) return contentDenied
  /* 第二道门（R-31）：印面风格值域 —— 只判**显式传入**的值（未填 ⇒ 合法、落空串）。 */
  if (clean.faceStyle) {
    const styleDenied = faceStyleValueDenial(clean.faceStyle)
    if (styleDenied) return styleDenied
  }
  /* 第二道门（大類）：印章大類值域 —— 只判**显式传入**的值（未填 ⇒ 合法、落空串）。 */
  if (clean.sealClass) {
    const classDenied = sealClassValueDenial(clean.sealClass)
    if (classDenied) return classDenied
  }
  /* 第二道门（person-model §4.1）：**作者引用值域** —— 非空 `author_person_id` 必须指向
     既有印人；在任何副作用（影像解析 / 落盘）之前判定 ⇒ 拒绝即零写入。 */
  const authorRefDenied = personReferenceDenial(clean.authorPersonId)
  if (authorRefDenied) return authorRefDenied
  const faceInput = payload.faceImage !== undefined ? payload.faceImage : payload.image
  if (faceInput === undefined || faceInput === null || faceInput === '') {
    return { ok: false, reason: 'MISSING_REQUIRED', missing: ['印面圖'], message: '請補全必填項：印面圖' }
  }
  const faceImage = normalizeImagePayload(faceInput)
  if (!faceImage.ok) return { ok: false, reason: imageReasonOf(faceImage), message: faceImage.message }
  let edgeInput = ''
  let edgeImage = null
  if (payload.edgeImage !== undefined && payload.edgeImage !== null && payload.edgeImage !== '') {
    edgeImage = normalizeImagePayload(payload.edgeImage)
    if (!edgeImage.ok) return { ok: false, reason: imageReasonOf(edgeImage), message: `side face 圖：${edgeImage.message}` }
    edgeInput = payload.edgeImage
  }

  /* **识别编码（口径件 §3；印面侧）**：**写之前**一次算清本次要落的 `face_no`
     （`face_no` 本地 dev 可指定 ⇒ dev 降级；撞号顺延、号域越界 ⇒ **零写入**）。
     权威形态下号由云函数计数器发号、以服务端回包为准。 */
  const providedFaceNo = parseProvidedNo(payload.face_no, '印面自增號')
  if (!providedFaceNo.ok) return providedFaceNo
  const plannedFaceNos = planFaceNumbers(listFaceRows(), providedFaceNo.value, edgeInput ? 2 : 1)
  if (!plannedFaceNos.ok) return plannedFaceNos

  /* 防重（印章级）：语义等价的整枚印章不重复新增。 */
  const equivalent = findEquivalentSeal(clean, faceImage.sha256)
  return { ok: true, clean, faceImage, faceInput, edgeInput, edgeImage, plannedFaceNos, equivalent }
}

/**
 * 「上传印章」的一次性组合写（数据层入口，服务层 `seals.createSealWithFace` 调它）。
 * 顺序：**先校验（必填 / 防重 / 影像可解析）→ 再落盘**；中途任何失败**回滚**
 * （三个集合还原 + 删除本次新写的二进制）⇒ 不产生半成品记录（AC-34）。
 *
 * **R-49**：本入口是**组合入口**（一次写印章 / 印面 / 影像三个实体），键面＝三者之并集
 * （`SEAL_COMPOSITE_INPUT_FIELDS`）—— 之外的键 ⇒ `INVALID_FIELD` ＋ 零写入；
 * 分派给各实体时**由各实体入口各自再判一次自己的门**（`insertSealRow` 只收印章键，
 * 故这里用 `pickSealInsertPayload` 只挑印章键传下去，**不把印面级的键硬塞给印章级入口**）。
 *
 * **本机号源只在此形态生效**（`local-dev`）：云端形态不走本函数，号由云函数发放。
 */
export async function createSealWithFaceRows(actor, payload = {}) {
  const planned = planSealWithFaceInput(actor, payload)
  if (!planned.ok) return planned
  const { clean, faceImage, faceInput, edgeInput, plannedFaceNos, equivalent } = planned
  if (equivalent) {
    return {
      ok: true,
      deduped: true,
      seal: equivalent.seal,
      face: equivalent.face,
      imageId: equivalent.imageId,
      message: '該印章與印面圖此前已上傳，本次未重複新增'
    }
  }

  const before = snapshotCollections()
  const beforeImageIds = new Set(before.images.map((row) => row.id))
  try {
    const sealWritten = insertSealRow(actor, pickSealInsertPayload(payload))
    if (!sealWritten.ok) return sealWritten
    const stampId = sealWritten.row.stamp_id
    const faceId = nextFaceId(stampId, FACE_KIND.FACE, new Set(listFaceRows().map((row) => row.id)))
    const edgeFaceId = edgeInput
      ? nextFaceId(stampId, FACE_KIND.EDGE, new Set([...listFaceRows().map((row) => row.id), faceId]))
      : ''

    const faceImageRow = await insertImageRow(actor, { sealId: stampId, kind: FACE_KIND.FACE, image: faceInput, faceId })
    if (!faceImageRow.ok) {
      await rollbackTo(before, beforeImageIds)
      return faceImageRow
    }
    let edgeImageRow = null
    if (edgeInput) {
      edgeImageRow = await insertImageRow(actor, { sealId: stampId, kind: FACE_KIND.EDGE, image: edgeInput, faceId: edgeFaceId })
      if (!edgeImageRow.ok) {
        await rollbackTo(before, beforeImageIds)
        return edgeImageRow
      }
    }

    const at = nowIso()
    const writeFace = (id, kind, faceImageId, edgeImageIds, faceNo) => ({
      id,
      sealId: stampId,
      stamp_id: stampId,
      kind,
      face_no: faceNo, // 识别编码：印面自增号（R-5；由写前规划给定）
      fid: encodeFaceCode(faceNo).code, // 识别编码：由 `face_no` **恒重算**
      face_image_id: faceImageId,
      /* **R-32 / AC-67（材质移级）**：新建印面**不写**印面级 `material` 键（真源＝印章行，
         见上面 `insertSealRow` 落下的 `material`）—— 新建行**逐键输出无 `material`**；
         既有印面行上的旧值**保留不改写**（读路径 `sealMaterialValue` 对「无该键」的行返回空串）。 */
      edge_image_ids: edgeImageIds,
      /* R-59：不写【印文简体字】键（新建行逐键输出无该键）。 */
      seal_name: clean.seal_name,
      dynasty: clean.dynasty, // 广场筛选维度：真实写入
      seal_type: clean.category, // 印面内容（R-30）：印面级真源
      face_style: clean.faceStyle, // 印面风格（R-31）：新键，印面级
      seal_class: clean.sealClass, // 印章大類（**印面级**新键；**无回落**）
      author: clean.author,
      /* **作者引用型（person-model §4.1）**：新建印面落可空引用。 */
      author_person_id: clean.authorPersonId,
      transcription: clean.transcription,
      source: MANUAL_SOURCE,
      uploaded_by: actor.id,
      created_at: at,
      updated_at: at
    })
    const faceRows = [writeFace(faceId, FACE_KIND.FACE, faceImageRow.row.id, [], plannedFaceNos.nos[0])]
    if (edgeImageRow) {
      faceRows.push(writeFace(edgeFaceId, FACE_KIND.EDGE, null, [edgeImageRow.row.id], plannedFaceNos.nos[1]))
    }
    saveFaceRows([...listFaceRows(), ...faceRows])

    const images = [...listImageRows()]
    return {
      ok: true,
      deduped: false,
      seal: sealWritten.row,
      face: faceRows[0],
      faces: faceRows,
      images: images.filter((row) => row.stamp_id === stampId),
      stampId,
      faceId,
      edgeFaceId: edgeFaceId || '',
      /* **如实回显识别编码**：印章号（重算值）＋ 逐印面号（`fid` 恒由 `face_no` 重算）。 */
      code: Object.assign({}, sealWritten.code, {
        faces: faceRows.map((row) => ({ id: row.id, face_no: row.face_no, fid: row.fid }))
      }),
      message: `已新增印章《${sealDisplayName(clean)}》（${stampId}）與 ${faceRows.length} 個印面`
    }
  } catch (err) {
    await rollbackTo(before, beforeImageIds)
    return {
      ok: false,
      reason: 'ERROR',
      message: `上傳印章失敗：${(err && err.message) || '未知原因'}（已回滾，未產生半成品記錄）`
    }
  }
}

/* --------------------------- ④ 审核勘误（管理员） --------------------------- */

/**
 * 全部用户的 `PENDING` 勘误（管理员审核队列）。
 *
 * **读入口改为结构化拒绝**（2026-09-20 收口｜Zang 裁定）：非管理员**不再抛 `PermissionError`**，
 * 改返回 `{ok:false, reason:'FORBIDDEN', message}` —— 依据 §3.12.10(c)（`FORBIDDEN` 为越权**唯一**
 * 字面值、服务层与数据层**同字面值**）＋ §3.12.10 表下注 ④（**一切拒绝须为结构化拒绝**，
 * 不得以未捕获异常替代）。
 *
 * 返回形状：**两个分支都是结构化的**（不是「数组 or 对象」的联合形态）。
 * 唯一消费方 `services/corrections.js::listPendingForAdmin` 已同步解包，**对外仍是数组**，
 * 故 `MyCorrectionsView.vue` 等调用点**不破**（逐处登记见 `qa-recheck/kong-fix2-20260920/`）。
 * @returns {{ok:true, rows:Array<object>}|{ok:false, reason:'FORBIDDEN', message:string}}
 */
export function listPendingCorrectionRowsForAdmin(actor) {
  if (!actor || actor.role !== 'admin') {
    return { ok: false, reason: 'FORBIDDEN', message: `僅${ADMIN_LABEL}可以查看全部用戶的待審勘誤` }
  }
  const rows = listCorrectionRows()
    .filter((row) => normalizeCorrectionStatus(row.status) === 'PENDING')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  return { ok: true, rows }
}

/**
 * 审核勘误的状态写（数据层写方法⑤）：仅管理员；只允许 `PENDING → ACCEPTED / REJECTED`。
 * **奖励的发放不在这里**（`points.awardCorrectionReward` 负责幂等，服务层 `review` 串起来）。
 *
 * 第 4 参 `note`（**可选，默认空串**）：**仅「驳回且有理由」**时把新键 `review_note` 写进行上；
 * 采纳 / 单条驳回不传理由 ⇒ 行上**不出现该键**（读路径须容忍「无 `review_note` 键」的行）。
 * `note` 非字符串 / 去空白后超 200 字 ⇒ `INVALID_VALUE` ＋ **零写入**（判定在任何写入之前）。
 * 既有三态语义 / 幂等 / reason 字面值 / 零写入纪律**逐字不变**。
 * @param {string} [note=''] 驳回理由（≤200 字；仅驳回时落盘）
 * @returns {{ok:boolean, row?:object, status?:string, accepted?:boolean, reason?:string, message:string}}
 */
export function writeCorrectionDecision(actor, correctionId, decision, note = '') {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以審覈勘誤`)
  if (denied) return denied
  /* 理由值域门（**写之前**）：非文字 / 超 200 字 ⇒ 结构化拒绝 ＋ 零写入。
     与「单条驳回不写理由」不冲突：默认空串放行，且空串不落 `review_note` 键。 */
  const rawNote = note === null || note === undefined ? '' : note
  if (typeof rawNote !== 'string') {
    return { ok: false, reason: 'INVALID_VALUE', message: '駁回理由必須是文字；該勘誤狀態未變更。' }
  }
  const noteText = rawNote.trim()
  if (noteText.length > 200) {
    return { ok: false, reason: 'INVALID_VALUE', message: '駁回理由不得超過 200 字；該勘誤狀態未變更。' }
  }
  const rows = listCorrectionRows()
  const target = rows.find((row) => row.id === correctionId)
  if (!target) return { ok: false, reason: 'NOT_FOUND', message: '未找到該勘誤' }
  if (normalizeCorrectionStatus(target.status) !== 'PENDING') {
    return { ok: false, reason: 'ALREADY_REVIEWED', message: '該勘誤已審覈，不可重複處理' }
  }
  /* **R-49 第 2 条（值域门）**：`decision` 不在冻结三态的可迁移值之内 ⇒ `INVALID_VALUE` ＋ 零写入。
     改前是 `normalizeCorrectionStatus(decision) === 'ACCEPTED'` 的**二者择一**写法 ⇒ 传
     `'ACEPTED'` 这类错字会被**静默当「驳回」写进去**（管理员以为采纳了，勘误却被驳回）——
     与「静默丢弃键」同族（**静默归一**），故一并纳入本单。 */
  const normalizedDecision = normalizeCorrectionStatus(
    decision === null || decision === undefined ? '' : String(decision).trim()
  )
  if (normalizedDecision !== 'ACCEPTED' && normalizedDecision !== 'REJECTED') {
    return {
      ok: false,
      reason: 'INVALID_VALUE',
      message:
        `審覈決定「${String(decision === null || decision === undefined ? '' : decision)}」不在允許的 2 類之內` +
        '（ACCEPTED 採納 / REJECTED 駁回；舊字面值 APPROVED 按採納兼容），已拒絕寫入；該勘誤狀態未變更。'
    }
  }
  const accepted = normalizedDecision === 'ACCEPTED'
  /* 第二道门（R-20 / R-30 / R-31：勘误**采纳后写回**面）：被采纳的值必须 ∈ 真源。
     旧勘误单里遗留的非值域值（如朝代的 `漢`、印面内容的 `吉語印`）**不得**被采纳写回
     ⇒ 结构化拒绝 `INVALID_VALUE` + 零写入；管理员应改判「驳回」（驳回不受本门约束）。
     R-21 / R-32 保护的是**既有行的值**，不是新采纳值。 */
  if (accepted) {
    const field = String(target.field || '')
    const fieldDenial =
      field === 'dynasty'
        ? dynastyValueDenial(target.value)
        : field === 'seal_type'
          ? faceContentValueDenial(target.value)
          : field === 'face_style'
            ? faceStyleValueDenial(target.value)
            : null
    if (fieldDenial) {
      return {
        ok: false,
        reason: fieldDenial.reason,
        correctionId: target.id,
        field: target.field,
        value: String(target.value === undefined || target.value === null ? '' : target.value),
        message: `${fieldDenial.message}（該勘誤建議「駁回」）`
      }
    }
  }
  const status = accepted ? 'ACCEPTED' : 'REJECTED'
  const at = nowIso()
  /* **仅驳回且有理由**才落 `review_note`（采纳 / 空理由不出现该键）。 */
  const writeNote = !accepted && noteText !== ''
  const decidedRow = {
    ...target,
    status,
    reviewed_at: at,
    reviewer_id: actor.id,
    ...(writeNote ? { review_note: noteText } : {})
  }
  saveCorrectionRows(rows.map((row) => (row.id === correctionId ? decidedRow : row)))
  return {
    ok: true,
    row: decidedRow,
    status,
    accepted,
    message: accepted ? '已採納該勘誤' : '已駁回該勘誤'
  }
}

/** 给已采纳的勘误打「奖励已发」标记（同一勘误只发一次，见 §7.4）。 */
export function markCorrectionRewarded(actor, correctionId, at = nowIso()) {
  const denied = forbiddenFor(actor, `僅${ADMIN_LABEL}可以審覈勘誤`)
  if (denied) return denied
  const rows = listCorrectionRows()
  if (!rows.some((row) => row.id === correctionId)) {
    return { ok: false, reason: 'NOT_FOUND', message: '未找到該勘誤' }
  }
  saveCorrectionRows(rows.map((row) => (row.id === correctionId ? { ...row, rewarded_at: at } : row)))
  return { ok: true, message: '已記錄勘誤獎勵發放' }
}

export { ensureSeed }
