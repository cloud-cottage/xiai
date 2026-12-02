'use strict'
/**
 * 玺爱 · **作者展示名单点 `authorTextOf`**（写面「写 `author_person_id` 必同写 `author`」的唯一取名入口）
 * ============================================================================
 * 本文件回答一个问题：**这条要落 `author_person_id` 的行，它的 `author` 文字该写什么？**
 * 答案恒 ＝ **该人的展示名（繁）**；取不到 ⇒ 返回 `ok:false` ＋ 诊断码，由调用方
 * **不写 `author` 键**（绝不拿空串覆盖既有文字）。
 *
 * 位置口径（派单硬要求）：放在 **已有 CARD 客户端 `lib/cardApi.js` 旁边**（同目录同族），
 * **不新建第二个 CARD 客户端** —— 本文件只 `require('./cardApi.js')` 取读面，
 * 自身零集合句柄、零域名字面、零日志明文（与 `cardApi.js` 同尺）。
 * 集合读一律走 `lib/ops.js` 既有读点 `readPersonRow`（**不自拼查询**）。
 *
 * 解析序（**一处取名、两级来源**；`source` 如实回报）：
 *   ① `options.hint`（调用方已在手的印人行）⇒ 命中即**零读零网络**；
 *   ② 本地 `xiai_persons` 行（`readPersonRow`：`id` / `code` / `_id` / `card_id` 四形态）；
 *   ③ CARD `getPerson`（**只在「需要填洞」时打**：调用方给了既有 `author` 文字 ⇒
 *      **不为改写既有文字而打上游** —— 这同时是 `verify-card-adoption` B1c / B6b / B2e / B3
 *      的「零 CARD 调用」硬口径，**不得放宽**）。
 *
 * 显示名口径（与规范 §3.54.6 同一优先序、**零第二套名表**）：
 *   · 本地 / 匹配行 ＝ `lib/authorMatch.js::personDisplayNameOf`（姓＋名 → 字[0] → 號[0]）
 *     ＋ 整名键补位（`name` / `name_full`；CARD 索引同形行与本机快照常只有整名键）；
 *   · CARD 行 ＝ 整名 `name` → 姓＋名 → `courtesy_name` → `art_name`（同一优先序的行形转发）。
 *
 * 诊断口径：**不新增任何 `REASONS` 冻结字面值** —— 失败只体现在本函数回包的 `code`
 * （`AUTHOR_TEXT_CODES`，非 `reason`）与调用方的 `log.warn` 打点上；回包 / 载荷键面
 * 一个字不改（`repairAuthorPersonId` 恰 6 / 7 键、卡片行恰 16 键等冻结契约不动）。
 *
 * 测试环境保护沿 `cardApi.js` 同尺：哨兵已设而未注入假传输 ⇒ `cardGetPerson` 当场抛错，
 * 本函数**收成 `{ok:false, code:'CARD_UNAVAILABLE'}`**（取名是 best-effort：取不到名只是
 * 「不写 `author` 键」，绝不把一次取名失败放大成整单写入失败）。
 * @module authorText
 */

const cardApi = require('./cardApi.js')
const authorMatch = require('./authorMatch.js')

/**
 * 取名失败的**诊断码**（封闭五值；**不是** `REASONS`、不进任何 `reason` 字段）。
 * 调用方据此分辨「人不存在 / 人行无名 / CARD 不可用 / 读失败」，便于排障。
 */
const AUTHOR_TEXT_CODES = Object.freeze({
  /** 引用为空（无 `author_person_id` ⇒ 本函数不参与）。 */
  EMPTY_ID: 'EMPTY_ID',
  /** 本地无此行，且 CARD 侧亦无此人（或无从查 CARD）。 */
  PERSON_NOT_FOUND: 'PERSON_NOT_FOUND',
  /** 行在，但两级来源都取不出展示名。 */
  NAME_EMPTY: 'NAME_EMPTY',
  /** CARD 不可用（哨兵 / 未注入传输 / `CONFIG_MISSING` / 网络失败 / 上游非 `NOT_FOUND` 错）。 */
  CARD_UNAVAILABLE: 'CARD_UNAVAILABLE',
  /** 本地读点读失败（真存储故障；不吞成「无此行」）。 */
  LOOKUP_FAILED: 'LOOKUP_FAILED'
})

/** CARD `person_id` 形态（九位数字；与 `lib/sealCards.js::CARD_PERSON_ID_PATTERN` 同尺）。 */
const CARD_PERSON_ID_PATTERN = /^\d{1,9}$/

function textOf(value) {
  return value === undefined || value === null ? '' : String(value).trim()
}

/**
 * 印人行（本地行 / 匹配行 / CARD 索引同形行）⇒ 展示名。
 * **单点内复用** `authorMatch.personDisplayNameOf`；仅补读整名键 `name` / `name_full`
 * （不新增任何字典、不新增第二套派生表）。
 * @param {object} row 印人行
 * @returns {string} 展示名；取不出 ⇒ `''`
 */
function rowDisplayNameOf(row) {
  if (!row || typeof row !== 'object') return ''
  const derived = authorMatch.personDisplayNameOf(row)
  if (derived !== '') return derived
  return textOf(row.name) || textOf(row.name_full)
}

/**
 * CARD `getPerson` 回包 `person` ⇒ 展示名（同一优先序的**行形转发**）。
 * @param {object} person CARD 人物行
 * @returns {string} 展示名；取不出 ⇒ `''`
 */
function cardDisplayNameOf(person) {
  const src = person && typeof person === 'object' ? person : {}
  const direct = textOf(src.name)
  if (direct !== '') return direct
  return authorMatch.personDisplayNameOf({
    family_name: src.family_name,
    given_name: src.given_name,
    courtesy_names: [src.courtesy_name],
    art_names: [src.art_name]
  })
}

/**
 * **取某印人的展示名（写面同写 `author` 的唯一入口）**。
 *
 * @param {string} personId `author_person_id`（本地 `PR…` / `code` / `_id` / CARD 九位）
 * @param {{hint?:object, existingText?:string}} [options]
 *   · `hint`         调用方**已在手**的印人行（命中 ⇒ 零读零网络；匹配路 / 引用门已读过行时传它）；
 *   · `existingText` 该行**既有 `author` 文字**：非空 ⇒ 本地取不到名即返回（**不打 CARD**）。
 * @returns {Promise<{ok:true, name:string, code:'', source:string}|
 *                   {ok:false, name:'', code:string, source:string}>}
 *   `source` ∈ `hint` / `local` / `card` / `''`；失败 `code` 见 `AUTHOR_TEXT_CODES`（**非 `reason`**）。
 */
async function authorTextOf(personId, options) {
  const opts = options && typeof options === 'object' ? options : {}
  const id = textOf(personId)
  if (id === '') return { ok: false, name: '', code: AUTHOR_TEXT_CODES.EMPTY_ID, source: '' }

  /* ① 在手行（零读）。 */
  const hint = opts.hint && typeof opts.hint === 'object' ? opts.hint : null
  if (hint) {
    const hinted = rowDisplayNameOf(hint)
    if (hinted !== '') return { ok: true, name: hinted, code: '', source: 'hint' }
  }

  /* ② 本地镜像行（读点单点复用 `lib/ops.js::readPersonRow`；真存储故障 ⇒ 如实 `LOOKUP_FAILED`）。 */
  let row = null
  try {
    const ops = require('./ops.js')
    if (typeof ops.readPersonRow !== 'function') {
      return { ok: false, name: '', code: AUTHOR_TEXT_CODES.LOOKUP_FAILED, source: 'local' }
    }
    row = await ops.readPersonRow(id)
  } catch (error) {
    return { ok: false, name: '', code: AUTHOR_TEXT_CODES.LOOKUP_FAILED, source: 'local' }
  }
  if (row) {
    const localName = rowDisplayNameOf(row)
    if (localName !== '') return { ok: true, name: localName, code: '', source: 'local' }
  }

  /* ③ CARD 兜底 —— **只在「需要填洞」时打**：既有 `author` 文字非空 ⇒ 保留既有文字、
     不为改写而打上游（`verify-card-adoption` B1c / B6b / B2e / B3 的零 CARD 调用口径）。 */
  const existing = textOf(opts.existingText)
  if (existing !== '') {
    return {
      ok: false,
      name: '',
      code: row ? AUTHOR_TEXT_CODES.NAME_EMPTY : AUTHOR_TEXT_CODES.PERSON_NOT_FOUND,
      source: row ? 'local' : ''
    }
  }
  const cardId = textOf(row && row.card_id) || (CARD_PERSON_ID_PATTERN.test(id) ? id : '')
  if (cardId === '') {
    return {
      ok: false,
      name: '',
      code: row ? AUTHOR_TEXT_CODES.NAME_EMPTY : AUTHOR_TEXT_CODES.PERSON_NOT_FOUND,
      source: row ? 'local' : ''
    }
  }
  let got = null
  try {
    got = await cardApi.cardGetPerson(cardId)
  } catch (error) {
    /* 哨兵抛错 / 网络失败一律收成结构化失败：取名是 best-effort，绝不放大成整单失败。 */
    got = { ok: false, code: 'UPSTREAM_ERROR' }
  }
  if (!got || got.ok !== true) {
    const upstreamCode = got && got.code ? String(got.code) : 'UPSTREAM_ERROR'
    return {
      ok: false,
      name: '',
      code: upstreamCode === 'NOT_FOUND' ? AUTHOR_TEXT_CODES.PERSON_NOT_FOUND : AUTHOR_TEXT_CODES.CARD_UNAVAILABLE,
      source: 'card'
    }
  }
  const cardName = cardDisplayNameOf(got.person)
  if (cardName === '') return { ok: false, name: '', code: AUTHOR_TEXT_CODES.NAME_EMPTY, source: 'card' }
  return { ok: true, name: cardName, code: '', source: 'card' }
}

module.exports = {
  AUTHOR_TEXT_CODES,
  authorTextOf,
  rowDisplayNameOf,
  cardDisplayNameOf
}
