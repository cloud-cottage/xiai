#!/usr/bin/env node
/**
 * S4 准备 · **CARD 人物属性只读快照**（`card_persons` → 新集合 `xiai_person_snapshots`）
 * ============================================================================
 * 为什么有这个脚本：S4 要废掉人物 `dynasty`、并把 `xiai_persons` 收回 11 个指针键。
 * **先建快照、后删数据** —— 本脚本是那道「先」：把 CARD 侧全量属性原样抄一份进独立集合，
 * 外加一份本地 JSON 备份（回滚脚本恢复 `card_persons.dynasty` 用）。
 *
 * 读面（**唯一真源 = CARD `card_persons`**）：
 *   · 直读 `card_persons` 全量行（CloudBase node-sdk，分页 1000/页）；
 *   · **绝不**拿本地 `xiai_persons` 当属性源（本地行 S4 后只剩指针键，不可信）。
 * 写面（**只写新集合 `xiai_person_snapshots`**）：
 *   · 每行 `{_id: <person_id 九位号或 PR 号>, person_id, attrs, captured_at, source:'card'}`；
 *   · `attrs` ＝ 该 CARD 行去掉 `_id` / `person_id` 的**全量**其余键（含 `dynasty` / `dynasty_source`）；
 *   · 分批写、**批 ≤ 100**；写后按 `_id` 全量回读断言（行数 / `source` / `attrs` 逐行相等）。
 *
 * 幂等：`_id` 恒定 ⇒ 重跑**默认跳过已存在行**（不重复写、不改 `captured_at`）；
 *       `--force-refresh` 才按新 `captured_at` 覆写。
 *
 * 默认 **dry-run**（零云端写，只报将写行数）；`--apply` 才真写。
 * 集合不存在时先用 `@cloudbase/manager-node::createCollectionIfNotExists` 建
 * （**它接临时凭据时的键名是 `token`** —— 见 `--session-token` / 环境变量；长期密钥可不给）。
 *
 * 红线：**只写这一个新集合**；不碰 `card_persons` / `xiai_persons` / 白名单 / 云函数代码。
 *
 * 用法：
 *   node scripts/snapshot-persons.mjs                       # dry-run（零云端写）
 *   node scripts/snapshot-persons.mjs --apply               # 建集合（如缺）＋ 写 ＋ 回读断言
 *   node scripts/snapshot-persons.mjs --apply --force-refresh
 *   可选：--env <envId> --secret-file <path> --batch <1..100> --backup <json 路径>
 *         --session-token <token>（manager-node 临时凭据；键名即 `token`）
 *
 * 凭据：`~/.config/tencent/cloudbase/xiai.env` 的 `CLOUDBASE_SECRET_ID` / `CLOUDBASE_SECRET_KEY`
 * （命令行不接收密钥、不打印密钥）。
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(fileURLToPath(import.meta.url))
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const DEFAULT_ENV_ID = 'liwu-cny1313-d1gb2fukyb7cb19bb'
const DEFAULT_SECRET_FILE = path.join(homedir(), '.config', 'tencent', 'cloudbase', 'xiai.env')
const DEFAULT_BACKUP = path.join(ROOT, 'scripts', 'out', 's4-card-dynasty-backup.json')
/** 本地行属性备份（`xiai_persons` 的**非指针键**；CARD 没有的本地专有键靠它才能逐键还原）。 */
const DEFAULT_LOCAL_BACKUP = path.join(ROOT, 'scripts', 'out', 's4-local-person-attrs.json')
const CARD_COLLECTION = 'card_persons'
const LOCAL_COLLECTION = 'xiai_persons'
const SNAPSHOT_COLLECTION = 'xiai_person_snapshots'
/** `xiai_persons` 的 **KEEP 11 指针键**（S4 后唯一保留面；其余键＝将删的属性键）。 */
const KEEP_KEYS = new Set([
  '_id',
  'id',
  'code',
  'card_id',
  'source',
  'source_id',
  'source_person_id',
  'proposal_id',
  'created_at',
  'updated_at',
  'created_by'
])
const PAGE_SIZE = 1000
const DEFAULT_BATCH = 100
const PR_PATTERN = /^PR\d{9}$/

function parseArgs(argv) {
  const out = {
    apply: false,
    forceRefresh: false,
    env: process.env.TCB_ENV || process.env.CLOUDBASE_ENV_ID || DEFAULT_ENV_ID,
    secretFile: process.env.XIAI_SECRET_FILE || DEFAULT_SECRET_FILE,
    batch: DEFAULT_BATCH,
    backup: DEFAULT_BACKUP,
    localBackup: DEFAULT_LOCAL_BACKUP,
    sessionToken: process.env.TCB_SESSION_TOKEN || process.env.CLOUDBASE_SESSION_TOKEN || '',
    help: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--apply') out.apply = true
    else if (a === '--force-refresh') out.forceRefresh = true
    else if (a === '--help' || a === '-h') out.help = true
    else if (a === '--env') out.env = String(argv[++i] || '')
    else if (a === '--secret-file') out.secretFile = String(argv[++i] || '')
    else if (a === '--backup') out.backup = String(argv[++i] || '')
    else if (a === '--local-backup') out.localBackup = String(argv[++i] || '')
    else if (a === '--session-token') out.sessionToken = String(argv[++i] || '')
    else if (a === '--batch') out.batch = Number(argv[++i])
    else throw new Error(`未知参数：${a}`)
  }
  if (!Number.isInteger(out.batch) || out.batch < 1 || out.batch > 100) {
    throw new Error(`--batch 必须是 1..100 的整数（分批 ≤100）：拿到 ${out.batch}`)
  }
  if (!out.env) throw new Error('缺少 envId（--env / TCB_ENV / CLOUDBASE_ENV_ID）')
  return out
}

function usage() {
  return [
    'usage: node scripts/snapshot-persons.mjs [--apply] [--force-refresh] [--env <id>]',
    '                                          [--secret-file <path>] [--backup <json>] [--batch <1..100>]',
    '',
    '  默认 dry-run（零云端写，只报将写行数 + 本地备份 JSON）；--apply 才写新集合 xiai_person_snapshots。',
    '  属性源恒为 CARD card_persons（不读本地行当源）；幂等：重跑跳过已存在 _id，--force-refresh 才覆写。'
  ].join('\n')
}

/* ---------------- 凭据（只读文件、绝不打印） ---------------- */

async function loadSecrets(secretFile) {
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
  if (!secretId || !secretKey) {
    throw new Error(`凭据文件缺少 CLOUDBASE_SECRET_ID / CLOUDBASE_SECRET_KEY（${secretFile}）`)
  }
  return { secretId, secretKey }
}

/* ---------------- 读 CARD ---------------- */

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

/** 集合读（不存在 ⇒ 空数组，不抛）。 */
async function readAllMaybe(db, collection) {
  try {
    return await readAll(db, collection)
  } catch (err) {
    const msg = String((err && err.message) || err)
    if (/not exist|COLLECTION_NOT_EXIST|not exist/i.test(msg)) return []
    throw err
  }
}

/** CARD 行 ⇒ 快照 `_id`：优先九位 `person_id`，否则 `PR…`（sources / id / code 兜底）。 */
function snapshotIdOf(row) {
  const pid = String(row && row.person_id != null ? row.person_id : '').trim()
  if (/^\d{9}$/.test(pid)) return pid
  if (PR_PATTERN.test(pid)) return pid
  const candidates = [
    row && row.id,
    row && row.code,
    ...((Array.isArray(row && row.sources) ? row.sources : []).map((s) => s && s.id))
  ]
  for (const c of candidates) {
    const v = String(c == null ? '' : c).trim()
    if (/^\d{9}$/.test(v) || PR_PATTERN.test(v)) return v
  }
  return ''
}

/** CARD 行 ⇒ 快照行（`attrs` 去掉 `_id` / `person_id`，其余原样全量保留）。 */
function snapshotRowOf(row, capturedAt) {
  const id = snapshotIdOf(row)
  if (!id) return null
  const attrs = {}
  for (const key of Object.keys(row)) {
    if (key === '_id' || key === 'person_id') continue
    attrs[key] = row[key]
  }
  return { _id: id, person_id: String(row.person_id == null ? '' : row.person_id).trim() || id, attrs, captured_at: capturedAt, source: 'card' }
}

/* ---------------- 建集合（manager-node 首选） ---------------- */

/**
 * 建集合（不存在才建）。首选 `@cloudbase/manager-node::createCollectionIfNotExists`
 * （仓内装在 `scripts/migration/node_modules`）；不可用则回退 node-sdk `createCollection`。
 * **临时凭据的键名是 `token`**（manager-node 构造参数逐字），长期密钥可不传。
 */
async function ensureCollection(opts, secret) {
  const report = { via: '', created: false, existsResult: null, error: '' }
  let CloudBase = null
  try {
    const mgrRequire = createRequire(path.join(ROOT, 'scripts', 'migration', 'package.json'))
    CloudBase = mgrRequire('@cloudbase/manager-node')
  } catch (err) {
    report.error = `manager-node 不可用（${err.code || err.message}）`
  }
  if (CloudBase) {
    try {
      const manager = CloudBase.init({
        secretId: secret.secretId,
        secretKey: secret.secretKey,
        ...(opts.sessionToken ? { token: opts.sessionToken } : {}),
        envId: opts.env
      })
      const res = await manager.database.createCollectionIfNotExists(SNAPSHOT_COLLECTION)
      report.via = 'manager-node::createCollectionIfNotExists'
      report.created = !!(res && res.IsCreated)
      report.existsResult = res && res.ExistsResult ? { Exists: res.ExistsResult.Exists } : null
      return report
    } catch (err) {
      report.error = `manager-node 建集合失败（${err.code || err.message}）；回退 node-sdk`
    }
  }
  const cb = require('@cloudbase/node-sdk')
  const app = cb.init({ env: opts.env, secretId: secret.secretId, secretKey: secret.secretKey })
  try {
    await app.database().createCollection(SNAPSHOT_COLLECTION)
    report.via = 'node-sdk::createCollection'
    report.created = true
    return report
  } catch (err) {
    const msg = String((err && err.message) || err)
    if (/exist/i.test(msg)) {
      report.via = 'node-sdk::createCollection'
      report.created = false
      return report
    }
    throw new Error(`${report.error || ''}；node-sdk 建集合也失败：${msg}`)
  }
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

  const startedAt = new Date().toISOString()
  const secret = await loadSecrets(opts.secretFile)
  const cb = require('@cloudbase/node-sdk')
  const app = cb.init({ env: opts.env, secretId: secret.secretId, secretKey: secret.secretKey })
  const db = app.database()

  /* ① 读 CARD 全量（唯一属性源）。 */
  const cardRows = await readAll(db, CARD_COLLECTION)
  const capturedAt = startedAt
  const built = []
  const missingId = []
  for (const row of cardRows) {
    const snap = snapshotRowOf(row, capturedAt)
    if (snap) built.push(snap)
    else missingId.push(String((row && row.person_id) || row._id || '?'))
  }

  /* ② 本地备份 JSON（回滚脚本恢复 card_persons.dynasty / dynasty_source 用；本地文件、非云端写）。 */
  const backupDoc = {
    generated_at: capturedAt,
    source: CARD_COLLECTION,
    note: 'S4 回滚用：card_persons 的 dynasty / dynasty_source 全量备份（person_id → 值）',
    rows: cardRows.map((row) => ({
      person_id: String(row.person_id == null ? '' : row.person_id).trim() || snapshotIdOf(row),
      dynasty: Object.prototype.hasOwnProperty.call(row, 'dynasty') ? row.dynasty : null,
      dynasty_source: Object.prototype.hasOwnProperty.call(row, 'dynasty_source') ? row.dynasty_source : null
    }))
  }
  await mkdir(path.dirname(opts.backup), { recursive: true })
  await writeFile(opts.backup, JSON.stringify(backupDoc, null, 2) + '\n', 'utf8')

  /* ②-b 本地行属性备份（**只读** `xiai_persons`）：CARD 没有的本地专有键（`name_cht` /
     `name_source` / 旧三数组 …）只有这里留了底，回滚才能逐键还原 —— 快照 `attrs` 是 CARD 面，
     不含这些键。`attr_keys` ＝ 非 KEEP 键清单（＝ S4 将删的本地属性键）。 */
  const localRows = await readAllMaybe(db, LOCAL_COLLECTION)
  const attrKeySet = new Set()
  for (const row of localRows) {
    for (const k of Object.keys(row)) if (!KEEP_KEYS.has(k)) attrKeySet.add(k)
  }
  const localBackupDoc = {
    generated_at: capturedAt,
    source: LOCAL_COLLECTION,
    note: 'S4 回滚用：xiai_persons 非指针（属性）键全量备份；attrs 即 S4 将删的键面',
    keep_keys: Array.from(KEEP_KEYS),
    attr_keys: Array.from(attrKeySet).sort(),
    rows: localRows.map((row) => {
      const attrs = {}
      for (const k of Object.keys(row)) if (!KEEP_KEYS.has(k)) attrs[k] = row[k]
      return {
        _id: String(row._id == null ? '' : row._id),
        code: String(row.code == null ? '' : row.code),
        card_id: String(row.card_id == null ? '' : row.card_id),
        attrs
      }
    })
  }
  await mkdir(path.dirname(opts.localBackup), { recursive: true })
  await writeFile(opts.localBackup, JSON.stringify(localBackupDoc, null, 2) + '\n', 'utf8')

  /* ③ 既有快照行（幂等判定）。 */
  const existing = await readAllMaybe(db, SNAPSHOT_COLLECTION)
  const existingIds = new Set(existing.map((r) => String(r._id)))
  const toWrite = built.filter((r) => !existingIds.has(r._id))
  const alreadyPresent = built.length - toWrite.length
  const overwrite = opts.forceRefresh ? built.filter((r) => existingIds.has(r._id)) : []

  const summary = {
    mode: opts.apply ? 'apply' : 'dry-run',
    env: opts.env,
    collection: SNAPSHOT_COLLECTION,
    captured_at: capturedAt,
    card_rows: cardRows.length,
    snapshot_rows_built: built.length,
    missing_snapshot_id: missingId.length,
    already_present: alreadyPresent,
    will_write: opts.apply ? toWrite.length : toWrite.length,
    will_overwrite: opts.apply ? overwrite.length : overwrite.length,
    existing_rows_in_collection: existing.length,
    backup_json: opts.backup,
    backup_rows: backupDoc.rows.length,
    backup_dynasty_nonempty: backupDoc.rows.filter((r) => r.dynasty != null && String(r.dynasty).trim() !== '').length,
    backup_dynasty_source_nonempty: backupDoc.rows.filter((r) => r.dynasty_source != null && String(r.dynasty_source).trim() !== '').length,
    local_rows: localRows.length,
    local_attr_keys: localBackupDoc.attr_keys,
    local_backup: opts.localBackup,
    collection_created: false
  }

  if (!opts.apply) {
    console.log(JSON.stringify({ ...summary, note: 'dry-run：零云端写（仅写本地备份 JSON）' }, null, 2))
    return
  }

  /* ④ 建集合（如缺）。 */
  const ensure = await ensureCollection(opts, secret)
  summary.collection_created = ensure.created
  summary.collection_via = ensure.via
  if (ensure.error && !ensure.via) throw new Error(ensure.error)

  /* ⑤ 分批写（批 ≤ 100）；--force-refresh 才覆写既有行。 */
  const plan = opts.forceRefresh ? built : toWrite
  let written = 0
  for (let i = 0; i < plan.length; i += opts.batch) {
    const slice = plan.slice(i, i + opts.batch)
    for (const doc of slice) {
      /* `set` 的载荷里**不带 `_id`**（node-sdk 会拒「更新 _id 的值」）；id 由 `.doc(_id)` 给定。 */
      const { _id, ...data } = doc
      await db.collection(SNAPSHOT_COLLECTION).doc(_id).set(data)
      written += 1
    }
    console.log(`[write] ${written}/${plan.length}`)
  }
  summary.written = written
  summary.overwritten = opts.forceRefresh ? overwrite.length : 0

  /* ⑥ 按 `_id` 全量回读断言。 */
  const back = await readAll(db, SNAPSHOT_COLLECTION)
  const backById = new Map(back.map((r) => [String(r._id), r]))
  const problems = []
  for (const doc of plan) {
    const hit = backById.get(doc._id)
    if (!hit) {
      problems.push(`缺行：${doc._id}`)
      continue
    }
    if (hit.source !== 'card') problems.push(`source 不符：${doc._id}=${hit.source}`)
    if (String(hit.captured_at || '') !== doc.captured_at) problems.push(`captured_at 不符：${doc._id}`)
    if (JSON.stringify(hit.attrs) !== JSON.stringify(doc.attrs)) problems.push(`attrs 不符：${doc._id}`)
  }
  summary.readback_rows = back.length
  const expectedIds = new Set(existingIds)
  for (const doc of plan) expectedIds.add(doc._id)
  summary.readback_expected = expectedIds.size
  summary.readback_problems = problems.slice(0, 10)
  summary.ok = problems.length === 0 && back.length === expectedIds.size

  console.log(JSON.stringify(summary, null, 2))
  if (!summary.ok) {
    console.error(`回读断言失败（${problems.length} 项）`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ fatal: String((err && err.message) || err) }))
  process.exit(1)
})
