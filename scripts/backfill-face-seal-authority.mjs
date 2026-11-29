#!/usr/bin/env node
/**
 * 玺爱 · **面行三键按印章行回填**（`seal_class` / `seal_type` / `dynasty`｜裁定 B，2026-11-30）
 * ============================================================================
 * 背景：规范 v1.146 §3.113 裁定三键**权威行 ＝ `xiai_seals`**，面行同名三键只是
 *   **快照副本**（只允许由印章行派生）。存量面行与印章行不等值的，按**印章行回填**。
 *
 * 硬口径（逐条）：
 *   · **只读优先**：不带 `--apply` 一律 **dry-run（零写入）** —— 输出不等值行数按字段
 *     分列 ＋ 10 条样本 ＋ 五读数；
 *   · **只改三键**：`$set` 只含 `seal_class` / `seal_type` / `dynasty` ＋ `updated_at`，
 *     **其余任何键一律不碰**（写前写后逐行全键快照比对，diff 必须 ⊆ 这 4 键）；
 *   · **不等值才写**：逐 (行, 键) 分三类 —— `equal`（相等，零写）／
 *     `mismatch`（印章行有值且 ≠ 面行 ⇒ **回填**）／
 *     `authority_empty`（**印章行该键为空 ⇒ 不参与回填**，绝不用面行值反向污染印章行）；
 *   · **分批 25 条**：每批按 **`_id in`** 分组下发（同批内按目标三元组分组 ⇒ 每组一条
 *     `multi:true` 的 UPDATE）；**写完立即读回**，逐行逐键比对 —— 任一不符 ⇒ **停手报错**，
 *     **绝不以 `updated >= 1` 判成功**；
 *   · **幂等**：重跑 dry-run ⇒ `mismatch` 恒 0（回填后只剩 `equal` ＋ `authority_empty`）；
 *   · **不碰计数器 / 不删行**：`xiai_counters` 零读写；行数、`face_no` / `fid` 唯一性前后必须不变。
 *
 * 通道：`@cloudbase/cli@3` 的 `db nosql execute`（**只它**：不需要密钥文件、不需要
 *   cloudbaserc.json；入参 = MgoCommands 数组，`Command` 为字符串化 JSON，
 *   `find` 用 `filter` / `projection` / `sort` / `limit` / `skip`，数值回包为 MongoDB 扩展 JSON）。
 *
 * 用法：
 *   node scripts/backfill-face-seal-authority.mjs               # dry-run（默认，只读）
 *   node scripts/backfill-face-seal-authority.mjs --apply       # 真写（分批 25 ＋ 读回比对）
 *   node scripts/backfill-face-seal-authority.mjs --env <envId> # 覆盖环境
 *   node scripts/backfill-face-seal-authority.mjs --out <file>  # 读数 JSON 落盘
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const ROOT = path.resolve(HERE, '..')

/** 回填的三个键（权威行 ＝ `xiai_seals`；面行只是快照）。 */
const KEYS = Object.freeze(['seal_class', 'seal_type', 'dynasty'])
/** 每批行数（裁定：分批 25 条、按 `_id in` 下发）。 */
const BATCH_SIZE = 25
/** 单次 find 行数上限（实测 2000 可用；分页用 `skip` ＋ `sort:{_id:1}` 保证稳定序）。 */
const PAGE_SIZE = 2000
/** 回填时刻（**定值**：可重放、可复算；只写 `updated_at`，与运行时钟无关）。 */
const APPLIED_AT = '2026-11-30T00:00:00.000Z'

const argv = process.argv.slice(2)
const hasFlag = (name) => argv.includes(name)
const flagValue = (name) => {
  const index = argv.indexOf(name)
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : ''
}
const APPLY = hasFlag('--apply')
const DRY_RUN = !APPLY

/* ---------------------------------------------------------------- 环境解析 */
function envIdFromDotEnv(fileName) {
  const file = path.join(ROOT, fileName)
  if (!fs.existsSync(file)) return ''
  const line = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((row) => /^\s*VITE_XIAI_CB_ENV_ID\s*=/.test(row))
  return line ? line.replace(/^\s*VITE_XIAI_CB_ENV_ID\s*=\s*/, '').trim().replace(/^["']|["']$/g, '') : ''
}

const ENV_ID = (() => {
  const explicit = flagValue('--env')
  if (explicit) return { envId: explicit, source: '--env' }
  if (process.env.XIAI_CB_ENV_ID) return { envId: String(process.env.XIAI_CB_ENV_ID).trim(), source: 'XIAI_CB_ENV_ID' }
  const prod = envIdFromDotEnv('.env.production')
  if (prod) return { envId: prod, source: '.env.production:VITE_XIAI_CB_ENV_ID' }
  const local = envIdFromDotEnv('.env.local')
  if (local) return { envId: local, source: '.env.local:VITE_XIAI_CB_ENV_ID' }
  if (process.env.XIAI_CB_ENV) return { envId: String(process.env.XIAI_CB_ENV).trim(), source: 'XIAI_CB_ENV' }
  return { envId: 'liwu-cny1313-d1gb2fukyb7cb19bb', source: 'DEFAULT_ENV_ID（派单 brief 点名的云库）' }
})()

if (ENV_ID.envId === '') {
  console.error(JSON.stringify({ ok: false, reason: 'ENV_ID_NOT_FOUND', message: '取不到 envId；零写入。' }))
  process.exit(2)
}

/* ------------------------------------------------------------- CLI 通道封装 */
/** 解 MongoDB 扩展 JSON 数值（`{"$numberInt":"79"}` / `$numberLong` / 裸值）。 */
function num(value) {
  if (value === null || value === undefined) return 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Number(value) || 0
  if (typeof value === 'object') {
    for (const key of ['$numberInt', '$numberLong', '$numberDouble', '$numberDecimal']) {
      if (Object.prototype.hasOwnProperty.call(value, key)) return Number(value[key]) || 0
    }
  }
  return 0
}

/** 标量归一：MongoDB 扩展 JSON（`{"$numberInt":"7"}` / `$numberLong` / `$numberDouble` / `$numberDecimal`）⇒ 裸值；其余原样。 */
function scalar(value) {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value
  for (const key of ['$numberInt', '$numberLong', '$numberDouble', '$numberDecimal']) {
    if (Object.prototype.hasOwnProperty.call(value, key)) return Number(value[key])
  }
  if (Object.prototype.hasOwnProperty.call(value, '$date')) return value.$date
  return value
}

/** 行值归一（比对用）：`null` / 缺键 ⇒ 空串；其余转字符串（**不 trim 语义改写**，只去首尾空白）。 */
function val(row, key) {
  const raw = row === null || row === undefined ? undefined : scalar(row[key])
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'object') return JSON.stringify(raw)
  return String(raw).trim()
}

function execute(commandType, command, table) {
  const payload = JSON.stringify([
    { TableName: table, CommandType: commandType, Command: JSON.stringify(command) }
  ])
  const args = [
    '-y', '-p', '@cloudbase/cli@3', 'cloudbase', 'db', 'nosql', 'execute',
    '-e', ENV_ID.envId, '--json', '--command', payload
  ]
  let stdout = ''
  try {
    stdout = execFileSync('npx', args, { encoding: 'utf8', timeout: 280000, maxBuffer: 128 * 1024 * 1024 })
  } catch (error) {
    const captured = `${(error && error.stdout) || ''}${(error && error.stderr) || ''}`
    throw new Error(`CLI_FAILED: ${String(captured).slice(-600) || (error && error.message)}`)
  }
  const start = stdout.indexOf('{')
  if (start < 0) throw new Error(`NO_JSON: ${stdout.slice(-400)}`)
  const data = JSON.parse(stdout.slice(start))
  if (!data.data) throw new Error(`CLI_ERROR: ${JSON.stringify(data.error || data).slice(0, 600)}`)
  const results = data.data.results
  if (!Array.isArray(results)) throw new Error(`NO_RESULTS: ${JSON.stringify(data).slice(0, 600)}`)
  return results
}

const countOf = (table, query) => {
  const results = execute('COMMAND', { count: table, query }, table)
  const first = Array.isArray(results[0]) ? results[0][0] : results[0]
  if (!first) throw new Error('NO_COUNT_ROW')
  return num(first.n)
}

/** 分页读全量（`sort:{_id:1}` ＋ `skip`；返回行数组）。 */
function readAll(table, projection) {
  const rows = []
  let skip = 0
  for (;;) {
    const results = execute(
      'COMMAND',
      { find: table, filter: {}, projection, sort: { _id: 1 }, limit: PAGE_SIZE, skip },
      table
    )
    const page = Array.isArray(results[0]) ? results[0] : results
    if (!Array.isArray(page)) throw new Error(`BAD_PAGE: ${JSON.stringify(results).slice(0, 300)}`)
    for (const row of page) rows.push(row)
    if (page.length < PAGE_SIZE) break
    skip += PAGE_SIZE
    if (skip > 200000) throw new Error('PAGER_RUNAWAY')
  }
  return rows
}

/* -------------------------------------------------------------- 读数与比对 */
const FACE_PROJECTION = Object.freeze({
  _id: 1, id: 1, sealId: 1, stamp_id: 1, kind: 1, face_no: 1, fid: 1,
  seal_class: 1, seal_type: 1, dynasty: 1, seal_name: 1, author: 1, transcription: 1,
  face_style: 1, face_image_id: 1, edge_image_ids: 1, updated_at: 1, created_at: 1
})
const SEAL_PROJECTION = Object.freeze({
  _id: 1, id: 1, stamp_id: 1, sid: 1, seal_no: 1, face_count: 1,
  seal_class: 1, seal_type: 1, dynasty: 1, updated_at: 1
})

/** 五读数：`seals` / `faces` ＋ `face_count` 分桶（0 / 1 / ≥2）。 */
function readings(seals, faces, sealFaceCountActual) {
  const buckets = { fc0: 0, fc1: 0, fc2: 0 }
  for (const row of seals) {
    const n = num(row.face_count)
    if (n === 0) buckets.fc0 += 1
    else if (n === 1) buckets.fc1 += 1
    else buckets.fc2 += 1
  }
  const computed = { fc0: 0, fc1: 0, fc2: 0 }
  for (const n of sealFaceCountActual.values()) {
    if (n === 0) computed.fc0 += 1
    else if (n === 1) computed.fc1 += 1
    else computed.fc2 += 1
  }
  return {
    seals: seals.length,
    faces: faces.length,
    ...buckets,
    /* 交叉核对：按面行实算的 `FACE` 行数分桶（§4.6.3 口径）；与存储 `face_count` 分桶同值才自洽。 */
    fc_actual: computed
  }
}

/** `face_no` / `fid` 重复读数（重复 id 的种类数与涉及行数；期望恒 0）。 */
function duplicateStats(faces) {
  const byFaceNo = new Map()
  const byFid = new Map()
  for (const row of faces) {
    const rawFaceNo = scalar(row.face_no)
    const rawFid = scalar(row.fid)
    const faceNo = rawFaceNo === null || rawFaceNo === undefined ? '' : String(rawFaceNo)
    const fid = rawFid === null || rawFid === undefined ? '' : String(rawFid)
    if (faceNo !== '') byFaceNo.set(faceNo, (byFaceNo.get(faceNo) || 0) + 1)
    if (fid !== '') byFid.set(fid, (byFid.get(fid) || 0) + 1)
  }
  const dupes = (map) => {
    const ids = [...map.entries()].filter(([, n]) => n > 1).map(([k, n]) => ({ key: k, n }))
    return { distinct: map.size, dup_keys: ids.length, dup_rows: ids.reduce((s, x) => s + x.n, 0), samples: ids.slice(0, 5) }
  }
  return { face_no: dupes(byFaceNo), fid: dupes(byFid) }
}

/** 按 (行, 键) 分类：`equal` / `mismatch`（回填）/ `authority_empty`（印章行空 ⇒ 不动）。 */
function classify(faces, sealIndex) {
  const perField = {}
  for (const key of KEYS) perField[key] = { equal: 0, mismatch: 0, authority_empty: 0 }
  const mismatches = []           // {face, patch:{key:value}}
  const authorityEmpty = []       // {face_id, stamp_id, key, face_value}
  let sealMissing = 0
  const sealMissingIds = new Set()

  for (const face of faces) {
    const stamp = String(face.sealId || face.stamp_id || '')
    const seal = stamp ? sealIndex.get(stamp) : null
    if (!seal) {
      sealMissing += 1
      if (stamp) sealMissingIds.add(stamp)
      continue
    }
    const patch = {}
    for (const key of KEYS) {
      const sealVal = val(seal, key)
      const faceVal = val(face, key)
      if (sealVal === faceVal) {
        perField[key].equal += 1
      } else if (sealVal === '') {
        /* 印章行该键为空 ⇒ **不参与回填**（记 authority_empty；不得反向用面行值污染印章行）。 */
        perField[key].authority_empty += 1
        authorityEmpty.push({ face_id: String(face._id), stamp_id: stamp, key, face_value: faceVal })
      } else {
        perField[key].mismatch += 1
        patch[key] = sealVal
      }
    }
    if (Object.keys(patch).length > 0) mismatches.push({ face, patch })
  }
  return { perField, mismatches, authorityEmpty, sealMissing, sealMissingIds: [...sealMissingIds] }
}

/* ------------------------------------------------------------------ 执行面 */
const beforeFaces = readAll('xiai_faces', FACE_PROJECTION)
const beforeSeals = readAll('xiai_seals', SEAL_PROJECTION)

/* 印章行索引：`stamp_id` / `id` / `sid` / `_id` 四形态同指一行。 */
const sealIndex = new Map()
for (const seal of beforeSeals) {
  for (const key of [seal.stamp_id, seal.id, seal.sid, seal._id]) {
    const k = key === undefined || key === null ? '' : String(key)
    if (k !== '' && !sealIndex.has(k)) sealIndex.set(k, seal)
  }
}

/* 面行按章实算 `FACE` 行数（§4.6.3 口径，用于 fc_actual 交叉核对）。 */
const sealFaceCountActual = new Map()
for (const face of beforeFaces) {
  if (String(face.kind || '') !== 'FACE') continue
  const stamp = String(face.sealId || face.stamp_id || '')
  if (stamp === '') continue
  sealFaceCountActual.set(stamp, (sealFaceCountActual.get(stamp) || 0) + 1)
}
for (const seal of beforeSeals) {
  const k = String(seal.stamp_id || seal.id || seal._id || '')
  if (k !== '' && !sealFaceCountActual.has(k)) sealFaceCountActual.set(k, 0)
}

const cls = classify(beforeFaces, sealIndex)
const before = {
  readings: readings(beforeSeals, beforeFaces, sealFaceCountActual),
  duplicates: duplicateStats(beforeFaces),
  face_count_total: countOf('xiai_faces', {}),
  seal_count_total: countOf('xiai_seals', {})
}

const samples = cls.mismatches.slice(0, 10).map((entry) => ({
  face_id: String(entry.face._id),
  stamp_id: String(entry.face.sealId || entry.face.stamp_id || ''),
  keys: Object.fromEntries(
    Object.keys(entry.patch).map((key) => [
      key,
      { face: val(entry.face, key), seal: entry.patch[key] }
    ])
  )
}))

const summary = {
  mode: DRY_RUN ? 'dry-run' : 'apply',
  env: ENV_ID.envId,
  env_source: ENV_ID.source,
  authority: 'xiai_seals（v1.146 §3.113）',
  keys: [...KEYS],
  before,
  mismatch_rows: cls.mismatches.length,
  mismatch_by_field: Object.fromEntries(KEYS.map((key) => [key, cls.perField[key].mismatch])),
  equal_by_field: Object.fromEntries(KEYS.map((key) => [key, cls.perField[key].equal])),
  authority_empty_by_field: Object.fromEntries(KEYS.map((key) => [key, cls.perField[key].authority_empty])),
  authority_empty_rows: cls.authorityEmpty.length,
  /* `authority_empty` **全清单**（行·键粒度；只读统计，不参与回填）。 */
  authority_empty_list: cls.authorityEmpty,
  seal_missing_rows: cls.sealMissing,
  seal_missing_ids: cls.sealMissingIds.slice(0, 20),
  samples
}

/* --------------------------------------------------------------- dry-run 出口 */
if (DRY_RUN) {
  summary.plan = {
    will_write_rows: cls.mismatches.length,
    batch_size: BATCH_SIZE,
    set_keys: [...KEYS, 'updated_at'],
    applied_at: APPLIED_AT,
    note: 'dry-run：零写入（未下发任何 UPDATE）'
  }
  summary.wrote = { rows: 0, batches: 0, note: 'dry-run：零写入' }
  const outFile = flagValue('--out')
  const text = JSON.stringify({ ok: true, ...summary }, null, 2)
  if (outFile) fs.writeFileSync(outFile.endsWith('.json') ? outFile : `${outFile}.json`, text)
  console.log(text)
  process.exit(0)
}

/* ----------------------------------------------------------------- 真写（--apply） */
if (cls.mismatches.length === 0) {
  summary.plan = { will_write_rows: 0, note: '已是幂等终态（无 mismatch）' }
  summary.wrote = { rows: 0, batches: 0, note: '零写入（无需回填）' }
  summary.verification = { idempotent: true, mismatch_now: 0 }
  console.log(JSON.stringify({ ok: true, ...summary }, null, 2))
  process.exit(0)
}

/** 全键快照比对：diff 必须 ⊆ {变更的三键} ∪ {updated_at}。 */
function diffRow(beforeRow, afterRow, allowedKeys) {
  const keys = new Set([...Object.keys(beforeRow || {}), ...Object.keys(afterRow || {})])
  const changed = []
  for (const key of keys) {
    const a = JSON.stringify(beforeRow === undefined ? undefined : beforeRow[key])
    const b = JSON.stringify(afterRow === undefined ? undefined : afterRow[key])
    if (a !== b) changed.push(key)
  }
  return changed.filter((key) => !allowedKeys.has(key))
}

const batches = []
for (let i = 0; i < cls.mismatches.length; i += BATCH_SIZE) {
  batches.push(cls.mismatches.slice(i, i + BATCH_SIZE))
}

const batchReports = []
let wroteRows = 0

for (let bi = 0; bi < batches.length; bi += 1) {
  const batch = batches[bi]
  const ids = batch.map((entry) => String(entry.face._id))

  /* ① 写前全键快照（同一 `find` `_id in` 口径）。 */
  const beforeResults = execute('COMMAND', { find: 'xiai_faces', filter: { _id: { $in: ids } } }, 'xiai_faces')
  const beforeRows = new Map(
    (Array.isArray(beforeResults[0]) ? beforeResults[0] : beforeResults).map((row) => [String(row._id), row])
  )
  if (beforeRows.size !== ids.length) {
    console.log(JSON.stringify({ ok: false, reason: 'PRE_SNAPSHOT_MISS', batch: bi + 1, expected: ids.length, got: beforeRows.size }, null, 2))
    process.exit(5)
  }

  /* ② 按目标三元组分组 ⇒ 每组一条 `multi:true` 的 `_id in` UPDATE。 */
  const groups = new Map()
  for (const entry of batch) {
    const id = String(entry.face._id)
    const signature = JSON.stringify(KEYS.map((key) => (key in entry.patch ? entry.patch[key] : null)))
    if (!groups.has(signature)) groups.set(signature, { patch: entry.patch, ids: [] })
    groups.get(signature).ids.push(id)
  }
  const groupReports = []
  for (const [, group] of groups) {
    const setDoc = {}
    for (const key of KEYS) {
      if (key in group.patch) setDoc[key] = group.patch[key]
    }
    setDoc.updated_at = APPLIED_AT
    const reply = execute(
      'UPDATE',
      {
        update: 'xiai_faces',
        updates: [{ q: { _id: { $in: group.ids } }, u: { $set: setDoc }, multi: true }]
      },
      'xiai_faces'
    )
    const row = Array.isArray(reply[0]) ? reply[0][0] : reply[0]
    const n = row ? num(row.n) : -1
    const nModified = row ? num(row.nModified) : -1
    groupReports.push({ ids: group.ids.length, n, nModified, set_keys: Object.keys(setDoc) })
    /* **不以 `updated >= 1` 判成功**：这里只登记读数，成败一律以③读回逐行逐键比对为准。 */
    if (n !== group.ids.length) {
      console.log(JSON.stringify({
        ok: false, reason: 'UPDATE_COUNT_MISMATCH', batch: bi + 1,
        expected: group.ids.length, n, n_modified: nModified
      }, null, 2))
      process.exit(5)
    }
    wroteRows += group.ids.length
  }

  /* ③ 写后读回：逐行逐键比对（期望值 ＋ 「其余键零变化」）。 */
  const afterResults = execute('COMMAND', { find: 'xiai_faces', filter: { _id: { $in: ids } } }, 'xiai_faces')
  const afterRows = new Map(
    (Array.isArray(afterResults[0]) ? afterResults[0] : afterResults).map((row) => [String(row._id), row])
  )
  const failures = []
  for (const entry of batch) {
    const id = String(entry.face._id)
    const prev = beforeRows.get(id)
    const next = afterRows.get(id)
    if (!next) {
      failures.push({ face_id: id, problem: 'READBACK_MISSING' })
      continue
    }
    /* 逐键：patch 内的键必须等于印章行目标值；patch 外的三键必须原值不动。 */
    for (const key of KEYS) {
      const expected = key in entry.patch ? entry.patch[key] : val(prev, key)
      const actual = val(next, key)
      if (actual !== expected) {
        failures.push({ face_id: id, key, expected, actual, problem: 'KEY_VALUE_MISMATCH' })
      }
    }
    /* 其余任何键零变化（允许的只有本次 patch 的三键 ＋ `updated_at`）。 */
    const allowed = new Set([...Object.keys(entry.patch), 'updated_at'])
    const foreign = diffRow(prev, next, allowed)
    if (foreign.length > 0) {
      failures.push({ face_id: id, changed_keys: foreign, problem: 'UNEXPECTED_KEY_CHANGED' })
    }
  }
  if (afterRows.size !== ids.length) {
    failures.push({ problem: 'READBACK_COUNT', expected: ids.length, got: afterRows.size })
  }

  batchReports.push({
    batch: bi + 1,
    rows: batch.length,
    groups: groupReports,
    readback_ok: failures.length === 0,
    failures: failures.slice(0, 10)
  })

  if (failures.length > 0) {
    summary.batches = batchReports
    summary.stopped_at = `batch ${bi + 1}/${batches.length}`
    console.log(JSON.stringify({ ok: false, reason: 'READBACK_MISMATCH', ...summary }, null, 2))
    process.exit(5)
  }
}

/* --------------------------------------------------------------- 回填后复算 */
const afterFaces = readAll('xiai_faces', FACE_PROJECTION)
const afterSeals = readAll('xiai_seals', SEAL_PROJECTION)
const afterSealIndex = new Map()
for (const seal of afterSeals) {
  for (const key of [seal.stamp_id, seal.id, seal.sid, seal._id]) {
    const k = key === undefined || key === null ? '' : String(key)
    if (k !== '' && !afterSealIndex.has(k)) afterSealIndex.set(k, seal)
  }
}
const afterCls = classify(afterFaces, afterSealIndex)
const afterActual = new Map()
for (const face of afterFaces) {
  if (String(face.kind || '') !== 'FACE') continue
  const stamp = String(face.sealId || face.stamp_id || '')
  if (stamp === '') continue
  afterActual.set(stamp, (afterActual.get(stamp) || 0) + 1)
}
for (const seal of afterSeals) {
  const k = String(seal.stamp_id || seal.id || seal._id || '')
  if (k !== '' && !afterActual.has(k)) afterActual.set(k, 0)
}
const after = {
  readings: readings(afterSeals, afterFaces, afterActual),
  duplicates: duplicateStats(afterFaces),
  face_count_total: countOf('xiai_faces', {}),
  seal_count_total: countOf('xiai_seals', {})
}

/** 回填后仍不等值的行键总数（应为 0；`authority_empty` 不计入 —— 它不是可回填差异）。 */
const residualMismatch = KEYS.reduce((sum, key) => sum + afterCls.perField[key].mismatch, 0)

const verification = {
  mismatch_now: residualMismatch,
  mismatch_zero: residualMismatch === 0,
  face_rows_unchanged: after.readings.faces === before.readings.faces,
  seal_rows_unchanged: after.readings.seals === before.readings.seals,
  readings_unchanged:
    JSON.stringify({ ...before.readings, fc_actual: undefined }) ===
    JSON.stringify({ ...after.readings, fc_actual: undefined }),
  fc_actual_unchanged: JSON.stringify(before.readings.fc_actual) === JSON.stringify(after.readings.fc_actual),
  face_no_unique_unchanged:
    before.duplicates.face_no.dup_keys === after.duplicates.face_no.dup_keys &&
    before.duplicates.face_no.dup_rows === after.duplicates.face_no.dup_rows,
  fid_unique_unchanged:
    before.duplicates.fid.dup_keys === after.duplicates.fid.dup_keys &&
    before.duplicates.fid.dup_rows === after.duplicates.fid.dup_rows,
  authority_empty_residual: afterCls.authorityEmpty.length
}

summary.after = after
summary.batches = batchReports
summary.batch_count = batches.length
summary.wrote = { rows: wroteRows, batches: batches.length }
summary.mismatch_after = residualMismatch
summary.authority_empty_after = afterCls.authorityEmpty.length
summary.verification = verification

const outFile = flagValue('--out')
const text = JSON.stringify({ ok: Object.values(verification).every((v) => v !== false), ...summary }, null, 2)
if (outFile) fs.writeFileSync(outFile.endsWith('.json') ? outFile : `${outFile}.json`, text)
console.log(text)

const passed =
  verification.mismatch_zero &&
  verification.face_rows_unchanged &&
  verification.seal_rows_unchanged &&
  verification.readings_unchanged &&
  verification.face_no_unique_unchanged &&
  verification.fid_unique_unchanged
process.exit(passed ? 0 : 6)
