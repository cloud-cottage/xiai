#!/usr/bin/env node
/**
 * S4 **回滚脚本**（只写不跑：默认 dry-run，`--apply` 才执行）
 * ============================================================================
 * S4 删掉两样东西：
 *   ① `xiai_persons` 的**属性键**（回到 11 个指针键）；
 *   ② CARD `card_persons` 的 `dynasty` / `dynasty_source`。
 * 本脚本把它们**按快照原样写回去**：
 *   · ① 从新集合 `xiai_person_snapshots`（`scripts/snapshot-persons.mjs` 产出）把 `attrs`
 *      写回 `xiai_persons` 对应行（按 `card_id` / `code` / `_id` 对齐；只补属性键，
 *      **不碰**快照里的 CARD 元数据键 `sources` / `version` / `*_at` / `updated_by`）；
 *   · ② 从**备份 JSON**（`scripts/out/s4-card-dynasty-backup.json`）恢复
 *      `card_persons.dynasty` / `dynasty_source` —— 走 card-api：
 *      `dynasty` ⇒ `updatePersonFields`（WRITABLE 白名单内、可写空串）；
 *      `dynasty_source` ⇒ `upsertPerson`（它只在 UPSERT 白名单里，`updatePersonFields` 不收，
 *      且空值不覆盖 ⇒ 只恢复**有值**的行）。
 *
 * 默认 **dry-run**：只读、只打印**将恢复的行数 / 键数**（逐项分步），零写入。
 * `--apply` 才真写，且每步写后回读断言；任一断言失败 ⇒ 退出码非 0。
 *
 * 用法：
 *   node scripts/rollback-s4.mjs                       # dry-run（零写入）
 *   node scripts/rollback-s4.mjs --apply               # ①属性回本地 ②dynasty 回 CARD
 *   node scripts/rollback-s4.mjs --apply --attrs-only  # 只做 ①
 *   node scripts/rollback-s4.mjs --apply --dynasty-only # 只做 ②
 *   可选：--backup <json> --api-url <url> --key-file <path> --secret-file <path>
 *         --env <envId> --batch <1..100>
 *
 * 凭据：CloudBase 见 `~/.config/tencent/cloudbase/xiai.env`；CARD 见 `~/.config/card/api.env`。
 * 命令行不接收密钥、不打印密钥。
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const DEFAULT_ENV_ID = 'liwu-cny1313-d1gb2fukyb7cb19bb'
const DEFAULT_SECRET_FILE = path.join(homedir(), '.config', 'tencent', 'cloudbase', 'xiai.env')
const DEFAULT_BACKUP = path.join(ROOT, 'scripts', 'out', 's4-card-dynasty-backup.json')
/** 本地行属性备份（`xiai_persons` 非指针键；CARD 没有的本地专有键靠它还原）。 */
const DEFAULT_LOCAL_BACKUP = path.join(ROOT, 'scripts', 'out', 's4-local-person-attrs.json')
const DEFAULT_KEY_FILE = path.join(homedir(), '.config', 'card', 'api.env')
const DEFAULT_API_URL =
  'https://liwu-cny1313-d1gb2fukyb7cb19bb-1463728495.ap-shanghai.app.tcloudbase.com/card-api'

const SNAPSHOT_COLLECTION = 'xiai_person_snapshots'
const LOCAL_COLLECTION = 'xiai_persons'
const CARD_COLLECTION = 'card_persons'
const PAGE_SIZE = 1000
const DEFAULT_BATCH = 100
const TIMEOUT_MS = 60_000

/** 快照 `attrs` 里属于 **CARD 行元数据**（不是人物属性）的键 —— 回滚**不写**回本地行。 */
const CARD_METADATA_KEYS = new Set([
  '_id',
  'person_id',
  'sources',
  'version',
  'created_at',
  'updated_at',
  'updated_by'
])

function parseArgs(argv) {
  const out = {
    apply: false,
    attrsOnly: false,
    dynastyOnly: false,
    env: process.env.TCB_ENV || process.env.CLOUDBASE_ENV_ID || DEFAULT_ENV_ID,
    secretFile: process.env.XIAI_SECRET_FILE || DEFAULT_SECRET_FILE,
    backup: process.env.S4_BACKUP_JSON || DEFAULT_BACKUP,
    localBackup: process.env.S4_LOCAL_BACKUP_JSON || DEFAULT_LOCAL_BACKUP,
    apiUrl: process.env.CARD_API_URL || DEFAULT_API_URL,
    keyFile: process.env.CARD_KEY_FILE || DEFAULT_KEY_FILE,
    batch: DEFAULT_BATCH,
    help: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (a === '--attrs-only') out.attrsOnly = true
    else if (a === '--dynasty-only') out.dynastyOnly = true
    else if (a === '--help' || a === '-h') out.help = true
    else if (a === '--env') out.env = String(argv[++i] || '')
    else if (a === '--secret-file') out.secretFile = String(argv[++i] || '')
    else if (a === '--backup') out.backup = String(argv[++i] || '')
    else if (a === '--local-backup') out.localBackup = String(argv[++i] || '')
    else if (a === '--api-url') out.apiUrl = String(argv[++i] || '')
    else if (a === '--key-file') out.keyFile = String(argv[++i] || '')
    else if (a === '--batch') out.batch = Number(argv[++i])
    else throw new Error(`未知参数：${a}`)
  }
  if (out.attrsOnly && out.dynastyOnly) throw new Error('--attrs-only 与 --dynasty-only 互斥')
  if (!Number.isInteger(out.batch) || out.batch < 1 || out.batch > 100) {
    throw new Error(`--batch 必须是 1..100 的整数：拿到 ${out.batch}`)
  }
  if (!out.env) throw new Error('缺少 envId（--env / TCB_ENV / CLOUDBASE_ENV_ID）')
  return out
}

function usage() {
  return [
    'usage: node scripts/rollback-s4.mjs [--apply] [--attrs-only | --dynasty-only]',
    '                                    [--backup <json>] [--api-url <url>] [--key-file <path>]',
    '                                    [--secret-file <path>] [--env <id>] [--batch <1..100>]',
    '',
    '  默认 dry-run（零写入，只打印将恢复的行数 / 键数）；--apply 才执行。',
    '  ① xiai_person_snapshots.attrs → xiai_persons；② 备份 JSON → card_persons.dynasty / dynasty_source。'
  ].join('\n')
}

/* ---------------- 凭据 / 客户端 ---------------- */

async function loadCloudSecrets(secretFile) {
  let text
  try {
    text = await readFile(secretFile, 'utf8')
  } catch (err) {
    throw new Error(`读取凭据文件失败（${secretFile}）：${err.code || err.message}`)
  }
  const kv = {}
  for (const raw of text.split('\n')) {
    const m = /^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(raw.trim())
    if (m) kv[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  const secretId = kv.CLOUDBASE_SECRET_ID || kv.TENCENTCLOUD_SECRETID || ''
  const secretKey = kv.CLOUDBASE_SECRET_KEY || kv.TENCENTCLOUD_SECRETKEY || ''
  if (!secretId || !secretKey) throw new Error(`凭据文件缺少 CLOUDBASE_SECRET_ID / CLOUDBASE_SECRET_KEY（${secretFile}）`)
  return { secretId, secretKey }
}

async function loadCardKey(keyFile) {
  let text
  try {
    text = await readFile(keyFile, 'utf8')
  } catch (err) {
    throw new Error(`读取 CARD 密钥失败（${keyFile}）：${err.code || err.message}`)
  }
  const line = text.split('\n').find((l) => /^\s*(export\s+)?CARD_API_KEY\s*=/.test(l))
  if (!line) throw new Error(`密钥文件里没有 CARD_API_KEY（${keyFile}）`)
  const value = line.replace(/^\s*(export\s+)?CARD_API_KEY\s*=\s*/, '').trim().replace(/^["']|["']$/g, '')
  if (!value) throw new Error('CARD_API_KEY 为空')
  return value
}

async function cardCall(apiUrl, key, op, payload) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let body
  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op, key, payload }),
      signal: ctrl.signal
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    body = await res.json()
  } finally {
    clearTimeout(timer)
  }
  return body
}

/* ---------------- 读 ---------------- */

async function readAll(db, collection) {
  const rows = []
  let skip = 0
  for (;;) {
    const res = await db.collection(collection).skip(skip).limit(PAGE_SIZE).get()
    const batch = (res && res.data) || []
    rows.push(...batch)
    if (batch.length < PAGE_SIZE) break
    skip += batch.length
  }
  return rows
}

async function readAllMaybe(db, collection) {
  try {
    return await readAll(db, collection)
  } catch (err) {
    const msg = String((err && err.message) || err)
    if (/not exist|COLLECTION_NOT_EXIST/i.test(msg)) return []
    throw err
  }
}

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

/** 快照行 ⇒ 要写回本地的**属性**补丁（剔除 CARD 元数据键）。 */
function attrPatchOf(snapshot) {
  const attrs = (snapshot && snapshot.attrs) || {}
  const patch = {}
  for (const key of Object.keys(attrs)) {
    if (CARD_METADATA_KEYS.has(key)) continue
    patch[key] = attrs[key]
  }
  return patch
}

/** 本地行与快照的**对齐**：`card_id`（九位）→ `code` / `_id`（PR / 九位）。 */
function localRowOf(localRows, byCardId, personId) {
  const pid = String(personId || '').trim()
  if (!pid) return null
  return byCardId.get(pid) || null
}

/* ---------------- 主流程 ---------------- */

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(String(err.message || err))
    console.error(usage())
    process.exit(2)
  }
  if (opts.help) {
    console.log(usage())
    return
  }

  const secret = await loadCloudSecrets(opts.secretFile)
  const cb = require('@cloudbase/node-sdk')
  const app = cb.init({ env: opts.env, secretId: secret.secretId, secretKey: secret.secretKey })
  const db = app.database()

  const steps = {}
  const plan = { local: [], card: [] }

  /* ---------- ① 快照 → xiai_persons ---------- */
  if (!opts.dynastyOnly) {
    const snapshots = await readAllMaybe(db, SNAPSHOT_COLLECTION)
    if (snapshots.length === 0) {
      throw new Error(`快照集合 ${SNAPSHOT_COLLECTION} 为空 / 不存在 ⇒ 无法回滚属性（先跑 scripts/snapshot-persons.mjs --apply）`)
    }
    const localRows = await readAll(db, LOCAL_COLLECTION)
    const byCardId = new Map()
    const byCode = new Map()
    for (const row of localRows) {
      if (!blank(row.card_id)) byCardId.set(String(row.card_id).trim(), row)
      for (const key of ['code', 'id', '_id']) {
        const v = String(row[key] == null ? '' : row[key]).trim()
        if (v) byCode.set(v, row)
      }
    }

    let matched = 0
    let unmatched = 0
    let restoredFromBackup = 0
    let rowsBackupOnly = 0
    const keyCounts = {}
    let keysTotal = 0

    /* 本地属性键面 / 逐行本地旧值：**优先**用本地备份 JSON（＝ S4 前 `xiai_persons` 的真实键面与值），
       快照 `attrs`（CARD 面）只作缺键兜底 —— 快照没有本地专有键（`name_cht` / `name_source` …），
       也没有本地旧三数组，拿它当唯一源会把 CARD 形状的键（`family_name` / `tags` …）硬塞进本地行。 */
    let localBackup = null
    try {
      localBackup = JSON.parse(await readFile(opts.localBackup, 'utf8'))
    } catch {
      localBackup = null
    }
    const attrKeys =
      localBackup && Array.isArray(localBackup.attr_keys) && localBackup.attr_keys.length > 0
        ? new Set(localBackup.attr_keys)
        : null
    const backupByAny = new Map()
    for (const entry of (localBackup && Array.isArray(localBackup.rows) ? localBackup.rows : [])) {
      for (const k of ['card_id', 'code', '_id']) {
        const v = String(entry[k] == null ? '' : entry[k]).trim()
        if (v) backupByAny.set(v, entry)
      }
    }
    const snapByAny = new Map()
    for (const snap of snapshots) {
      for (const k of ['person_id', '_id']) {
        const v = String(snap[k] == null ? '' : snap[k]).trim()
        if (v) snapByAny.set(v, snap)
      }
    }

    for (const local of localRows) {
      let snap = null
      let backupEntry = null
      for (const k of ['card_id', 'code', 'id', '_id']) {
        const v = String(local[k] == null ? '' : local[k]).trim()
        if (!v) continue
        if (!snap && snapByAny.has(v)) snap = snapByAny.get(v)
        if (!backupEntry && backupByAny.has(v)) backupEntry = backupByAny.get(v)
        if (snap && backupEntry) break
      }
      const snapAttrs = snap ? attrPatchOf(snap) : {}
      const backupAttrs = (backupEntry && backupEntry.attrs) || {}
      const candidates = attrKeys ? Array.from(attrKeys) : Object.keys(snapAttrs)
      const diff = {}
      for (const key of candidates) {
        if (CARD_METADATA_KEYS.has(key)) continue
        const fromBackup = Object.prototype.hasOwnProperty.call(backupAttrs, key)
        const want = fromBackup
          ? backupAttrs[key]
          : attrKeys
            ? undefined
            : Object.prototype.hasOwnProperty.call(snapAttrs, key)
              ? snapAttrs[key]
              : undefined
        if (want === undefined) continue
        const curVal = local[key] === undefined ? '__MISSING__' : JSON.stringify(local[key])
        if (curVal === JSON.stringify(want)) continue
        diff[key] = want
        keyCounts[key] = (keyCounts[key] || 0) + 1
        keysTotal += 1
        if (fromBackup) restoredFromBackup += 1
      }
      if (Object.keys(diff).length > 0) {
        plan.local.push({
          docId: String(local._id || local.id),
          person_id: String(snap ? snap.person_id || snap._id || local.card_id || local.code : local.card_id || local.code),
          patch: diff
        })
        if (!snap) rowsBackupOnly += 1
      }
    }
    for (const snap of snapshots) {
      const pid = String(snap.person_id || snap._id || '').trim()
      if (byCardId.has(pid) || byCode.has(pid)) matched += 1
      else unmatched += 1
    }

    steps.attrs_to_local = {
      snapshot_rows: snapshots.length,
      local_rows: localRows.length,
      matched,
      unmatched,
      rows_would_restore: plan.local.length,
      keys_would_restore: keysTotal,
      keys_from_local_backup: restoredFromBackup,
      rows_restored_from_backup_only: rowsBackupOnly,
      per_key: keyCounts,
      local_backup_json: opts.localBackup,
      local_backup_loaded: !!localBackup,
      local_attr_keys: attrKeys ? Array.from(attrKeys).sort() : null,
      skipped_metadata_keys: Array.from(CARD_METADATA_KEYS).join(',')
    }
  }

  /* ---------- ② 备份 JSON → card_persons.dynasty / dynasty_source ---------- */
  if (!opts.attrsOnly) {
    let backup
    try {
      backup = JSON.parse(await readFile(opts.backup, 'utf8'))
    } catch (err) {
      throw new Error(`读取备份 JSON 失败（${opts.backup}）：${err.code || err.message}`)
    }
    const entries = Array.isArray(backup && backup.rows) ? backup.rows : []
    const cardRows = await readAllMaybe(db, CARD_COLLECTION)
    const cardById = new Map(cardRows.map((r) => [String(r.person_id || r._id || ''), r]))
    let dynastyDiff = 0
    let dynastySourceDiff = 0
    let missingInCard = 0
    for (const entry of entries) {
      const pid = String(entry.person_id || '').trim()
      const cur = cardById.get(pid)
      if (!cur) {
        missingInCard += 1
        continue
      }
      const wantDynasty = entry.dynasty === null ? undefined : entry.dynasty
      const curDynasty = Object.prototype.hasOwnProperty.call(cur, 'dynasty') ? cur.dynasty : undefined
      if (wantDynasty !== undefined && JSON.stringify(wantDynasty) !== JSON.stringify(curDynasty)) {
        dynastyDiff += 1
        plan.card.push({ person_id: pid, field: 'dynasty', value: wantDynasty })
      }
      const wantSource = entry.dynasty_source === null ? undefined : entry.dynasty_source
      const curSource = Object.prototype.hasOwnProperty.call(cur, 'dynasty_source') ? cur.dynasty_source : undefined
      if (wantSource !== undefined && JSON.stringify(wantSource) !== JSON.stringify(curSource)) {
        dynastySourceDiff += 1
        plan.card.push({ person_id: pid, field: 'dynasty_source', value: wantSource })
      }
    }
    steps.card_dynasty_from_backup = {
      backup_json: opts.backup,
      backup_rows: entries.length,
      card_rows: cardRows.length,
      missing_in_card: missingInCard,
      dynasty_would_restore: dynastyDiff,
      dynasty_source_would_restore: dynastySourceDiff
    }
  }

  const summary = { mode: opts.apply ? 'apply' : 'dry-run', env: opts.env, ...steps }

  if (!opts.apply) {
    console.log(JSON.stringify({ ...summary, note: 'dry-run：零写入（以下均为「将恢复」计数）' }, null, 2))
    return
  }

  /* ---------- apply ①：属性写回 xiai_persons ---------- */
  if (!opts.dynastyOnly && plan.local.length > 0) {
    let written = 0
    for (let i = 0; i < plan.local.length; i += opts.batch) {
      const slice = plan.local.slice(i, i + opts.batch)
      for (const item of slice) {
        await db.collection(LOCAL_COLLECTION).doc(item.docId).update(item.patch)
        written += 1
      }
      console.log(`[attrs] ${written}/${plan.local.length}`)
    }
    /* 回读断言：逐行比对补丁键值。 */
    const back = await readAll(db, LOCAL_COLLECTION)
    const backById = new Map(back.map((r) => [String(r._id || r.id), r]))
    const problems = []
    for (const item of plan.local) {
      const row = backById.get(item.docId)
      if (!row) {
        problems.push(`缺行 ${item.docId}`)
        continue
      }
      for (const key of Object.keys(item.patch)) {
        if (JSON.stringify(row[key]) !== JSON.stringify(item.patch[key])) problems.push(`${item.docId}.${key}`)
      }
    }
    summary.attrs_writeback = { written, readback_rows: back.length, problems: problems.slice(0, 10), ok: problems.length === 0 }
    if (problems.length > 0) {
      console.log(JSON.stringify(summary, null, 2))
      console.error(`属性回读断言失败（${problems.length} 项）`)
      process.exit(1)
    }
  } else if (!opts.dynastyOnly) {
    summary.attrs_writeback = { written: 0, note: '无待恢复行' }
  }

  /* ---------- apply ②：dynasty / dynasty_source 回 CARD ---------- */
  if (!opts.attrsOnly && plan.card.length > 0) {
    const key = await loadCardKey(opts.keyFile)
    let ok = 0
    const failed = []
    const dynastyItems = plan.card.filter((p) => p.field === 'dynasty')
    const sourceItems = plan.card.filter((p) => p.field === 'dynasty_source' && !blank(p.value))
    for (const item of dynastyItems) {
      const res = await cardCall(opts.apiUrl, key, 'updatePersonFields', {
        person_id: item.person_id,
        fields: { dynasty: item.value },
        source: 's4-rollback'
      })
      if (res && res.ok === true) ok += 1
      else failed.push({ person_id: item.person_id, field: 'dynasty', code: res && (res.code || res.reason) })
    }
    for (const item of sourceItems) {
      const res = await cardCall(opts.apiUrl, key, 'upsertPerson', {
        source: 's4-rollback',
        person: { person_id: item.person_id, dynasty_source: item.value }
      })
      if (res && res.ok === true) ok += 1
      else failed.push({ person_id: item.person_id, field: 'dynasty_source', code: res && (res.code || res.reason) })
    }
    summary.card_dynasty_writeback = {
      attempted: dynastyItems.length + sourceItems.length,
      ok,
      failed: failed.slice(0, 10),
      failed_total: failed.length,
      skipped_blank_dynasty_source: plan.card.filter((p) => p.field === 'dynasty_source' && blank(p.value)).length
    }
    if (failed.length > 0) {
      console.log(JSON.stringify(summary, null, 2))
      console.error(`CARD 回写失败 ${failed.length} 项`)
      process.exit(1)
    }
  } else if (!opts.attrsOnly) {
    summary.card_dynasty_writeback = { attempted: 0, note: '无待恢复值' }
  }

  console.log(JSON.stringify(summary, null, 2))
}

main().catch((err) => {
  console.error(JSON.stringify({ fatal: String((err && err.message) || err) }))
  process.exit(1)
})
