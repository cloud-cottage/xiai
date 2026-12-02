#!/usr/bin/env node
/**
 * 玺爱 · **`author` 文字回填**（面行 ＋ 章行｜数据修复单，2026-12-02）
 * ============================================================================
 * 背景：`author_person_id` 已落到印面行，但 `author` 文字（`xiai_faces.author` /
 *   `xiai_seals.author`）大面积为空 ⇒ 广场关键词检索只查文字字段（`seal.author` 等，
 *   见 `cloudfunctions/xiai-user-token/lib/sealCards.js::LIST_SEAL_CARDS_SEARCH_FIELDS`）、
 *   不解析指针 ⇒ 搜「陳巨來」0 命中。
 *
 * 硬口径（逐条）：
 *   · **人名真源 ＝ CARD `card_persons`**：`family_name_cht + given_name_cht`，
 *     二者皆空才回落 `family_name + given_name`；**不得用本地 `xiai_persons` 行**、
 *     **不得自建繁简转换表**。CARD 行按 `sources[]` 里 `system:'xiai'` 的 `id`
 *     （＝本地 `PR…` 号）建索引（`card_persons.person_id` 是 CARD 自己的九位号，
 *     **不是** `PR…`，按它直接查必然 0 命中）。
 *   · **只处理两族行**：
 *       ① `xiai_faces`：`author_person_id` 非空 **且** `author` 为空；
 *       ② `xiai_seals`：`author` 为空 **且** 其主印面行的 `author_person_id`
 *          属于 ① 派生出的人号集合（＝「章行同理」；主印面 ＝ `is_primary === true`，
 *          旧行无该键时回落「`kind='FACE'` 里 `face_no` 最小者」）。
 *   · **只写 `author` 一个字段（＋ `updated_at`）**：`$set` 键面静态断言
 *     ⊆ `{author, updated_at}`，**绝不碰** `author_person_id` / `author_match`
 *     或任何其它键（写前写后整行全键快照，diff 必须 ⊆ 这 2 键）。
 *   · **默认 dry-run**（零写入，打印逐人读数 ＋ 将改行数）；`--apply` 才写。
 *   · **分批 ≤100 行**，`q` 带 CAS（`author` 现值必须仍为空串）；
 *     **每批写完按 `_id` 回读断言 `author === 目标值`**，任一不符 ⇒ 立即停批。
 *   · **基线门**（复算不等即停、零写入）：面目标 657 / 章目标 335 /
 *     人号恰为派单点名的 5 位；已为 0 ⇒ 幂等终态，零写入 exit 0。
 *   · **章行口径的边界（2026-12-02 实测）**：另有 3 方章（`xf-1`/`xf-11`/`xf-14`，
 *     `PR000000091` 黃士陵）满足「章 author 空 ＋ 主印面带人号」，但**该主印面
 *     `author` 已填**、不在 657 面目标集内 ⇒ 按派单给的 335/5 人口径**不写**，
 *     只在 `out_of_scope_seals` 里登记。要一并补需另行裁定。
 *   · **写前整行备份**：`--apply` 每批写前把该批全键行追加进 JSONL
 *     （`--backup <file>`，缺省落 `TMPDIR`），收尾断言行数 ＝ 写入行数。
 *   · **收尾真判据 ＝ 队列回读**：按写入清单逐批回读断言 `author === 目标值`
 *     （`cohort_faces_ok` / `cohort_seals_ok`）；**全表计数只作读数登记** ——
 *     本仓 `xiai_faces` 正被并发导入（本次执行期间 12,721 → 15,383），
 *     「前后全表计数相等 / 恰减写入数」在并发写入下必假红。
 *   · **冲突门**：CARD 名与库里 `seal_yzzkz` 对不上 ⇒ 停下报回，**不自己选**
 *     （比对用**仓内既有**逐字表 `cloudfunctions/xiai-user-token/lib/authorMatch.js`
 *     的 `S2T_GLYPH_SOURCE/TARGET` —— 与广场检索同源，不另造第二张表）。
 *   · **幂等**：重跑 dry-run ⇒ 目标恒 0、写入恒 0。
 *
 * 通道：`@cloudbase/cli@3` 的 `db nosql execute`（只需 CLI 登录态，**不读任何密钥文件**）。
 *
 * 用法：
 *   node scripts/backfill-author-text.mjs                # dry-run（默认，只读）
 *   node scripts/backfill-author-text.mjs --apply        # 真写（分批 100 ＋ 回读断言）
 *   node scripts/backfill-author-text.mjs --env <envId>  # 覆盖环境
 *   node scripts/backfill-author-text.mjs --out <file>   # 读数 JSON 落盘
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const ROOT = path.resolve(HERE, '..')

/** 派单方实测基线（复算不等即停、零写入）。 */
const EXPECTED = Object.freeze({
  faces_with_pid: 722,     // `author_person_id` 非空的面行
  face_targets: 657,       // 其中 `author` 为空
  seal_targets: 335,       // 章行 `author` 空 ＋ 主印面属上述面目标集
  pids: Object.freeze(['PR000000101', 'PR000000260', 'PR000000310', 'PR000000463', 'PR000000574'])
})
/** 每批行数（裁定：分批 ≤100）。 */
const BATCH_SIZE = 100
/** 单次 find 行数上限（`sort:{_id:1}` ＋ `skip` 稳定分页）。 */
const PAGE_SIZE = 2000
/** 回填时刻（**定值**：可重放、可复算；只写 `updated_at`，与运行时钟无关）。 */
const APPLIED_AT = '2026-12-02T00:00:00.000Z'
/** 允许写入的键面（静态断言用）。 */
const WRITE_KEYS = Object.freeze(['author', 'updated_at'])

const argv = process.argv.slice(2)
const hasFlag = (name) => argv.includes(name)
const flagValue = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : ''
}
const APPLY = hasFlag('--apply')
const DRY_RUN = !APPLY
/** 写前整行备份（逐行可回滚）：`--backup <file>` 显式指定，否则落 TMPDIR（本环境 ＝ scratch）。 */
const BACKUP_PATH = APPLY
  ? (flagValue('--backup') || path.join(process.env.TMPDIR || os.tmpdir(),
      `author-backfill-${new Date().toISOString().replace(/[:.]/g, '-')}.backup.jsonl`))
  : ''

const die = (reason, extra = {}, code = 5) => {
  console.log(JSON.stringify({ ok: false, reason, mode: DRY_RUN ? 'dry-run' : 'apply', ...extra }, null, 2))
  process.exit(code)
}

/* ---------------------------------------------------------------- 环境解析 */
function envIdFromDotEnv(fileName) {
  const file = path.join(ROOT, fileName)
  if (!fs.existsSync(file)) return ''
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((r) => /^\s*VITE_XIAI_CB_ENV_ID\s*=/.test(r))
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
if (!ENV_ID.envId) die('ENV_ID_NOT_FOUND', { message: '取不到 envId；零写入。' }, 2)

/* ------------------------------------------------------------- CLI 通道封装 */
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
/** 行值归一：`null` / 缺键 ⇒ 空串；其余转字符串（只去首尾空白）。 */
function val(row, key) {
  const raw = row === null || row === undefined ? undefined : scalar(row[key])
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'object') return JSON.stringify(raw)
  return String(raw).trim()
}
function execute(commandType, command, table) {
  const payload = JSON.stringify([{ TableName: table, CommandType: commandType, Command: JSON.stringify(command) }])
  const args = ['-y', '-p', '@cloudbase/cli@3', 'cloudbase', 'db', 'nosql', 'execute',
    '-e', ENV_ID.envId, '--json', '--command', payload]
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
function readAll(table, projection) {
  const rows = []
  let skip = 0
  for (;;) {
    const results = execute('COMMAND', { find: table, filter: {}, projection, sort: { _id: 1 }, limit: PAGE_SIZE, skip }, table)
    const page = Array.isArray(results[0]) ? results[0] : results
    if (!Array.isArray(page)) throw new Error(`BAD_PAGE: ${JSON.stringify(results).slice(0, 300)}`)
    for (const row of page) rows.push(row)
    if (page.length < PAGE_SIZE) break
    skip += PAGE_SIZE
    if (skip > 300000) throw new Error('PAGER_RUNAWAY')
  }
  return rows
}

/* ------------------------------------- 简→繁逐字表（仓内既有，非自建第二张） */
const requireFromRepo = createRequire(path.join(ROOT, 'package.json'))
const authorMatch = requireFromRepo(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/authorMatch.js'))
const S2T = (() => {
  const isGlyphChar = (ch) => ch !== '\n' && ch !== ' ' && ch !== '\r'
  const source = Array.from(authorMatch.S2T_GLYPH_SOURCE).filter(isGlyphChar)
  const target = Array.from(authorMatch.S2T_GLYPH_TARGET).filter(isGlyphChar)
  if (source.length !== target.length || source.length === 0) {
    die('S2T_TABLE_MISMATCH', { message: '简→繁逐字表长度异常；零写入。' }, 7)
  }
  const map = new Map()
  for (let i = 0; i < source.length; i += 1) map.set(source[i], target[i])
  return map
})()
const s2t = (text) => Array.from(text).map((ch) => S2T.get(ch) || ch).join('')

/* ------------------------------------------------------------------ 读全量 */
const faces = readAll('xiai_faces', {
  _id: 1, sealId: 1, stamp_id: 1, kind: 1, face_no: 1, is_primary: 1,
  author: 1, author_person_id: 1, author_match: 1, updated_at: 1
})
const seals = readAll('xiai_seals', {
  _id: 1, id: 1, stamp_id: 1, sid: 1, face_count: 1, author: 1,
  seal_yzzkz: 1, seal_yzzkz_chs: 1, updated_at: 1
})
const persons = readAll('card_persons', {
  _id: 1, person_id: 1, name: 1, family_name: 1, given_name: 1,
  family_name_cht: 1, given_name_cht: 1, sources: 1
})

/* --------------------------------------------------------- 读数（权威基线） */
const emptyAuthor = (row) => val(row, 'author') === ''
const pidOf = (row) => val(row, 'author_person_id')

const readings = {
  faces_total: faces.length,
  seals_total: seals.length,
  card_persons_total: persons.length,
  faces_with_pid: faces.filter((f) => pidOf(f) !== '').length,
  faces_author_empty: faces.filter(emptyAuthor).length,
  seals_author_empty: seals.filter(emptyAuthor).length,
  seals_author_filled: seals.filter((s) => !emptyAuthor(s)).length
}

/* ------------------------------- 主印面：`is_primary` → `face_no` 最小 FACE → 首面 */
const facesBySeal = new Map()
for (const f of faces) {
  const key = val(f, 'sealId') || val(f, 'stamp_id')
  if (key === '') continue
  if (!facesBySeal.has(key)) facesBySeal.set(key, [])
  facesBySeal.get(key).push(f)
}
function primaryFaceOf(list) {
  if (!list || list.length === 0) return null
  const prim = list.filter((f) => val(f, 'is_primary') === 'true')
  if (prim.length > 0) return prim[0]
  const faceRows = list.filter((f) => val(f, 'kind') === 'FACE')
  const sorted = (faceRows.length > 0 ? faceRows : list).slice().sort((a, b) => {
    const na = Number(val(a, 'face_no'))
    const nb = Number(val(b, 'face_no'))
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
    return String(a._id) < String(b._id) ? -1 : 1
  })
  return sorted[0]
}
const sealKeyOf = (seal) => val(seal, 'stamp_id') || val(seal, 'id') || val(seal, 'sid') || String(seal._id)

/* ------------------------------------------------ ① 面目标 ＋ ② 章目标 */
const faceTargets = faces.filter((f) => pidOf(f) !== '' && emptyAuthor(f))
const targetPids = [...new Set(faceTargets.map(pidOf))].sort()

const sealTargets = []
const outOfScopeSeals = []   // 规则内但人号不在面目标集（＝ brief 口径之外，只报不写）
for (const seal of seals) {
  if (!emptyAuthor(seal)) continue
  const prim = primaryFaceOf(facesBySeal.get(sealKeyOf(seal)) || [])
  if (!prim) continue
  const pid = pidOf(prim)
  if (pid === '') continue
  if (targetPids.includes(pid)) sealTargets.push({ seal, prim, pid })
  else outOfScopeSeals.push({ seal_id: String(seal._id), stamp_id: sealKeyOf(seal), pid, face_author: val(prim, 'author') })
}

/* ------------------------------------------- ③ CARD 取名（真源，fail-closed） */
const cardByXiaiId = new Map()
for (const p of persons) {
  const sources = Array.isArray(p.sources) ? p.sources : []
  for (const one of sources) {
    if (!one || one.system !== 'xiai') continue
    const id = String(one.id || '')
    if (id !== '' && !cardByXiaiId.has(id)) cardByXiaiId.set(id, p)
  }
}
function cardNameOf(pid) {
  const row = cardByXiaiId.get(pid)
  if (!row) return { name: '', source: 'MISSING_IN_CARD', card_person_id: '' }
  const cht = val(row, 'family_name_cht') + val(row, 'given_name_cht')
  if (cht !== '') return { name: cht, source: 'family_name_cht+given_name_cht', card_person_id: val(row, 'person_id') }
  const plain = val(row, 'family_name') + val(row, 'given_name')
  if (plain !== '') return { name: plain, source: 'family_name+given_name', card_person_id: val(row, 'person_id') }
  return { name: '', source: 'EMPTY_IN_CARD', card_person_id: val(row, 'person_id') }
}

/* ------------------------------- ④ 逐人读数 ＋ `seal_yzzkz` 冲突面（只报不选） */
const facesByPid = new Map(targetPids.map((pid) => [pid, []]))
for (const f of faceTargets) facesByPid.get(pidOf(f)).push(f)
const sealsByPid = new Map(targetPids.map((pid) => [pid, []]))
for (const t of sealTargets) sealsByPid.get(t.pid).push(t.seal)

/** 同一人号在**全部**章行（经主印面）上的 `seal_yzzkz` 取值分布。 */
const allSealsByPid = new Map(targetPids.map((pid) => [pid, new Map()]))
for (const seal of seals) {
  const prim = primaryFaceOf(facesBySeal.get(sealKeyOf(seal)) || [])
  if (!prim) continue
  const pid = pidOf(prim)
  if (!allSealsByPid.has(pid)) continue
  const v = val(seal, 'seal_yzzkz')
  const bag = allSealsByPid.get(pid)
  bag.set(v, (bag.get(v) || 0) + 1)
}

const perPerson = []
const conflicts = []
for (const pid of targetPids) {
  const resolved = cardNameOf(pid)
  const target = resolved.name
  const onTargets = new Map()
  for (const seal of sealsByPid.get(pid)) {
    const v = val(seal, 'seal_yzzkz')
    onTargets.set(v, (onTargets.get(v) || 0) + 1)
  }
  const diffs = [...onTargets.entries()].filter(([v]) => v !== '' && v !== target && s2t(v) !== target)
  if (target === '') {
    conflicts.push({ person_id: pid, problem: 'CARD_NAME_EMPTY', source: resolved.source })
  } else if (diffs.length > 0) {
    conflicts.push({ person_id: pid, card_name: target, problem: 'SEAL_YZZKZ_CONFLICT', differing: diffs })
  }
  perPerson.push({
    person_id: pid,
    card_person_id: resolved.card_person_id,
    name: target || '(取不到)',
    name_source: resolved.source,
    faces: facesByPid.get(pid).length,
    seals: sealsByPid.get(pid).length,
    seal_yzzkz_on_targets: [...onTargets.entries()],
    seal_yzzkz_all_of_pid: [...allSealsByPid.get(pid).entries()],
    /* 简繁字形差异（**非冲突**）：`s2t(seal_yzzkz) === CARD 名`。 */
    script_variant_only: [...onTargets.entries()].some(([v]) => v !== '' && v !== target && s2t(v) === target),
    conflict: diffs.length > 0 || target === ''
  })
}

/* ------------------------------------------------------------------ 基线门 */
const gates = []
const pushGate = (name, ok, actual, expected) => { gates.push({ name, ok, actual, expected }); return ok }
pushGate('faces_with_pid', readings.faces_with_pid === EXPECTED.faces_with_pid, readings.faces_with_pid, EXPECTED.faces_with_pid)
pushGate('face_targets', faceTargets.length === 0 || faceTargets.length === EXPECTED.face_targets, faceTargets.length, `0 或 ${EXPECTED.face_targets}`)
pushGate('seal_targets', sealTargets.length === 0 || sealTargets.length === EXPECTED.seal_targets, sealTargets.length, `0 或 ${EXPECTED.seal_targets}`)
const expectedPidSet = [...EXPECTED.pids].sort().join(',')
const actualPidSet = targetPids.join(',')
pushGate('target_pids', targetPids.length === 0 || actualPidSet === expectedPidSet, actualPidSet || '(无)', expectedPidSet)
const unresolved = perPerson.filter((p) => p.name === '(取不到)')
pushGate('card_names_resolved', unresolved.length === 0, unresolved.map((p) => p.person_id), '[]')
pushGate('no_seal_yzzkz_conflict', conflicts.length === 0, conflicts, '[]')

const plan = {
  will_write_faces: faceTargets.length,
  will_write_seals: sealTargets.length,
  batch_size: BATCH_SIZE,
  set_keys: [...WRITE_KEYS],
  applied_at: APPLIED_AT
}

const summary = {
  mode: DRY_RUN ? 'dry-run' : 'apply',
  env: ENV_ID.envId,
  env_source: ENV_ID.source,
  truth_source: 'CARD card_persons（family_name_cht+given_name_cht → family_name+given_name）',
  baseline_expected: { ...EXPECTED, pids: [...EXPECTED.pids] },
  readings,
  per_person: perPerson,
  conflicts,
  out_of_scope_seals: outOfScopeSeals,
  gates,
  plan
}

/* ---------------------------------------------------------- 人读表（先出读数） */
function printTable(list) {
  const head = `  ${'PR 号'.padEnd(13)}${'姓名'.padEnd(8)}${'面'.padStart(5)}${'章'.padStart(5)}  seal_yzzkz(章目标)`
  console.log(head)
  console.log(`  ${'-'.repeat(13)}${'-'.repeat(8)}${'-'.repeat(5)}${'-'.repeat(5)}  ${'-'.repeat(24)}`)
  for (const p of list) {
    const yz = p.seal_yzzkz_on_targets.map(([v, n]) => `${v === '' ? '(空)' : v}×${n}`).join(' ')
    console.log(`  ${p.person_id.padEnd(13)}${p.name.padEnd(8)}${String(p.faces).padStart(5)}${String(p.seals).padStart(5)}  ${yz}`)
  }
}
console.log(`\n[backfill-author-text] mode=${summary.mode}  env=${ENV_ID.envId} (${ENV_ID.source})`)
console.log(`读数：faces=${readings.faces_total}（pid 非空 ${readings.faces_with_pid}、author 空 ${readings.faces_author_empty}）｜`
  + `seals=${readings.seals_total}（author 空 ${readings.seals_author_empty}、非空 ${readings.seals_author_filled}）｜card_persons=${readings.card_persons_total}`)
console.log(`待写：面 ${plan.will_write_faces} 行 ／ 章 ${plan.will_write_seals} 方 ／ 印人 ${perPerson.length} 位`)
printTable(perPerson)
if (outOfScopeSeals.length > 0) {
  console.log(`（口径外不写：主印面有人号但**该面 author 已填**、不在 657 面目标集内的章 ${outOfScopeSeals.length} 方 —— `
    + outOfScopeSeals.map((x) => `${x.stamp_id}/${x.pid}`).join('、') + '）')
}
if (conflicts.length > 0) {
  console.log(`（冲突 ${conflicts.length} 条，已停批；详见下方 conflicts）`)
}

/* ------------------------------------------------------------------ 门（后判） */
const failedGates = gates.filter((g) => !g.ok)
if (conflicts.length > 0) {
  die('SEAL_YZZKZ_CONFLICT', { ...summary, message: 'CARD 名与库里 seal_yzzkz 冲突；停下报回，不自己选。零写入。' }, 7)
}
if (failedGates.length > 0) {
  die('BASELINE_GATE_FAILED', { ...summary, failed_gates: failedGates }, 6)
}

if (DRY_RUN) {
  summary.wrote = { faces: 0, seals: 0, batches: 0, note: 'dry-run：零写入' }
  summary.idempotent = faceTargets.length === 0 && sealTargets.length === 0
  const text = JSON.stringify({ ok: true, ...summary }, null, 2)
  const outFile = flagValue('--out')
  if (outFile) fs.writeFileSync(outFile.endsWith('.json') ? outFile : `${outFile}.json`, text)
  console.log(text)
  process.exit(0)
}

/* ----------------------------------------------------------------- 真写 */
if (faceTargets.length === 0 && sealTargets.length === 0) {
  summary.wrote = { faces: 0, seals: 0, batches: 0, note: '零写入（已是幂等终态）' }
  summary.idempotent = true
  const text = JSON.stringify({ ok: true, ...summary }, null, 2)
  const outFile = flagValue('--out')
  if (outFile) fs.writeFileSync(outFile.endsWith('.json') ? outFile : `${outFile}.json`, text)
  console.log(text)
  process.exit(0)
}

/** 整行全键 diff：返回允许键之外发生变化的键。 */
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

function runBatches(table, items) {
  const batches = []
  for (let i = 0; i < items.length; i += BATCH_SIZE) batches.push(items.slice(i, i + BATCH_SIZE))
  const reports = []
  let wrote = 0
  for (let bi = 0; bi < batches.length; bi += 1) {
    const batch = batches[bi]
    const ids = batch.map((it) => String(it.row._id))

    /* ① 写前整行快照（同 `_id in` 口径，全键）。 */
    const beforeResults = execute('COMMAND', { find: table, filter: { _id: { $in: ids } } }, table)
    const beforeRows = new Map((Array.isArray(beforeResults[0]) ? beforeResults[0] : beforeResults).map((r) => [String(r._id), r]))
    if (beforeRows.size !== ids.length) {
      die('PRE_SNAPSHOT_MISS', { table, batch: bi + 1, expected: ids.length, got: beforeRows.size }, 5)
    }
    /* 写前整行备份（全键 JSONL，逐行可回滚）。 */
    if (BACKUP_PATH) {
      fs.appendFileSync(BACKUP_PATH, [...beforeRows.values()].map((r) => JSON.stringify(r)).join('\n') + '\n')
    }
    /* CAS 前置：写前每一行的 `author` 必须仍为空串（键存在且 == ''）。 */
    for (const id of ids) {
      const row = beforeRows.get(id)
      if (!('author' in row) || val(row, 'author') !== '') {
        die('PRE_CONDITION_DRIFT', { table, id, problem: 'author 不再为空串', stopped_at: `batch ${bi + 1}` }, 5)
      }
    }

    /* ② 按目标值分组 ⇒ 每组一条 `multi:true` 的 CAS UPDATE；键面先过静态断言。 */
    const groups = new Map()
    for (const it of batch) {
      const id = String(it.row._id)
      if (!groups.has(it.target)) groups.set(it.target, [])
      groups.get(it.target).push(id)
    }
    const groupReports = []
    for (const [target, groupIds] of groups) {
      const setDoc = { author: target, updated_at: APPLIED_AT }
      const illegal = Object.keys(setDoc).filter((k) => !WRITE_KEYS.includes(k))
      if (illegal.length > 0) die('ILLEGAL_SET_KEYS', { table, illegal_keys: illegal }, 5)
      const reply = execute('UPDATE', {
        update: table,
        updates: [{ q: { _id: { $in: groupIds }, author: '' }, u: { $set: setDoc }, multi: true }]
      }, table)
      const row = Array.isArray(reply[0]) ? reply[0][0] : reply[0]
      const n = row ? num(row.n) : -1
      const nModified = row ? num(row.nModified) : -1
      groupReports.push({ target, ids: groupIds.length, n, n_modified: nModified, set_keys: Object.keys(setDoc) })
      /* 不以 `updated>=1` 判成功：成败一律以 ③ 回读为准；但 n 不等即停。 */
      if (n !== groupIds.length) {
        die('UPDATE_COUNT_MISMATCH', { table, batch: bi + 1, expected: groupIds.length, n, n_modified: nModified, stopped_at: `batch ${bi + 1}/${batches.length}` }, 5)
      }
      wrote += groupIds.length
    }

    /* ③ 写后按 `_id` 回读：`author === 目标值` ＋ 其余键零变化。 */
    const afterResults = execute('COMMAND', { find: table, filter: { _id: { $in: ids } } }, table)
    const afterRows = new Map((Array.isArray(afterResults[0]) ? afterResults[0] : afterResults).map((r) => [String(r._id), r]))
    const failures = []
    if (afterRows.size !== ids.length) failures.push({ problem: 'READBACK_COUNT', expected: ids.length, got: afterRows.size })
    for (const it of batch) {
      const id = String(it.row._id)
      const prev = beforeRows.get(id)
      const next = afterRows.get(id)
      if (!next) { failures.push({ id, problem: 'READBACK_MISSING' }); continue }
      if (val(next, 'author') !== it.target) {
        failures.push({ id, key: 'author', expected: it.target, actual: val(next, 'author'), problem: 'AUTHOR_MISMATCH' })
      }
      const foreign = diffRow(prev, next, new Set(WRITE_KEYS))
      if (foreign.length > 0) failures.push({ id, changed_keys: foreign, problem: 'UNEXPECTED_KEY_CHANGED' })
      /* 明令不碰的两个键必须逐字未变。 */
      for (const k of ['author_person_id', 'author_match']) {
        if (val(prev, k) !== val(next, k)) failures.push({ id, key: k, problem: 'PROTECTED_KEY_CHANGED' })
      }
    }
    reports.push({ table, batch: bi + 1, rows: batch.length, groups: groupReports, readback_ok: failures.length === 0, failures: failures.slice(0, 10) })
    if (failures.length > 0) {
      console.log(JSON.stringify({ ok: false, reason: 'READBACK_MISMATCH', table, stopped_at: `batch ${bi + 1}/${batches.length}`, batches: reports }, null, 2))
      process.exit(5)
    }
  }
  return { reports, wrote }
}

const faceItems = faceTargets.map((row) => ({ row, target: cardNameOf(pidOf(row)).name }))
const sealItems = sealTargets.map(({ seal, pid }) => ({ row: seal, target: cardNameOf(pid).name }))
if (faceItems.some((i) => i.target === '') || sealItems.some((i) => i.target === '')) {
  die('CARD_NAME_EMPTY_AT_WRITE', { message: '存在取不到 CARD 名的人号；零写入。' }, 7)
}

if (BACKUP_PATH) fs.writeFileSync(BACKUP_PATH, '')
const faceRun = runBatches('xiai_faces', faceItems)
const sealRun = runBatches('xiai_seals', sealItems)

/* --------------------------------------------------------------- 收尾复算 */
const afterFaces = readAll('xiai_faces', { _id: 1, sealId: 1, stamp_id: 1, kind: 1, face_no: 1, is_primary: 1, author: 1, author_person_id: 1 })
const afterSeals = readAll('xiai_seals', { _id: 1, id: 1, stamp_id: 1, sid: 1, face_count: 1, author: 1, seal_yzzkz: 1 })
const afterFacesBySeal = new Map()
for (const f of afterFaces) {
  const key = val(f, 'sealId') || val(f, 'stamp_id')
  if (key === '') continue
  if (!afterFacesBySeal.has(key)) afterFacesBySeal.set(key, [])
  afterFacesBySeal.get(key).push(f)
}
const afterFaceTargets = afterFaces.filter((f) => pidOf(f) !== '' && emptyAuthor(f))
const afterPids = new Set(afterFaceTargets.map(pidOf))
let afterSealTargets = 0
for (const seal of afterSeals) {
  if (!emptyAuthor(seal)) continue
  const prim = primaryFaceOf(afterFacesBySeal.get(sealKeyOf(seal)) || [])
  if (!prim) continue
  if (afterPids.has(pidOf(prim))) afterSealTargets += 1
}

const afterReadings = {
  faces_total: afterFaces.length,
  seals_total: afterSeals.length,
  faces_with_pid: afterFaces.filter((f) => pidOf(f) !== '').length,
  faces_author_empty: afterFaces.filter(emptyAuthor).length,
  seals_author_empty: afterSeals.filter(emptyAuthor).length,
  seals_author_filled: afterSeals.filter((s) => !emptyAuthor(s)).length
}

/** 收尾队列回读：按写入清单逐批 `find`，断言 `author === 目标值`（与并发导入无关的真判据）。 */
function cohortSweep(table, items) {
  const byId = new Map(items.map((it) => [String(it.row._id), it.target]))
  const ids = [...byId.keys()]
  const failures = []
  let checked = 0
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = ids.slice(i, i + BATCH_SIZE)
    const results = execute('COMMAND', { find: table, filter: { _id: { $in: chunk } } }, table)
    const rows = new Map((Array.isArray(results[0]) ? results[0] : results).map((r) => [String(r._id), r]))
    for (const id of chunk) {
      const row = rows.get(id)
      if (!row) { failures.push({ id, problem: 'READBACK_MISSING' }); continue }
      checked += 1
      if (val(row, 'author') !== byId.get(id)) {
        failures.push({ id, key: 'author', expected: byId.get(id), actual: val(row, 'author'), problem: 'AUTHOR_MISMATCH' })
      }
    }
  }
  return { expected: ids.length, checked, ok: failures.length === 0 && checked === ids.length, failures: failures.slice(0, 10) }
}

const faceCohort = cohortSweep('xiai_faces', faceItems)
const sealCohort = cohortSweep('xiai_seals', sealItems)

/* 全局读数只作**情报**（本仓 `xiai_faces` 正被并发导入、总量持续增长，
   「前后全表计数相等 / 恰减写入数」在并发写入下必假红）；真判据＝上面的队列回读
   ＋ 残留目标为 0。 */
const verification = {
  cohort_faces_ok: faceCohort.ok,
  cohort_seals_ok: sealCohort.ok,
  face_targets_zero: afterFaceTargets.length === 0,
  seal_targets_zero: afterSealTargets === 0
}

summary.after_readings = afterReadings
summary.cohort = { faces: faceCohort, seals: sealCohort }
summary.count_delta = {
  faces_total: [readings.faces_total, afterReadings.faces_total],
  faces_author_empty: [readings.faces_author_empty, afterReadings.faces_author_empty],
  faces_author_empty_delta: readings.faces_author_empty - afterReadings.faces_author_empty,
  seals_total: [readings.seals_total, afterReadings.seals_total],
  seals_author_empty: [readings.seals_author_empty, afterReadings.seals_author_empty],
  seals_author_empty_delta: readings.seals_author_empty - afterReadings.seals_author_empty,
  note: '全表计数受并发导入影响，仅作读数登记；判定见 verification.cohort_* / *_targets_zero'
}
summary.batches = [...faceRun.reports, ...sealRun.reports]
summary.wrote = { faces: faceRun.wrote, seals: sealRun.wrote, batches: summary.batches.length }
summary.residual = { face_targets: afterFaceTargets.length, seal_targets: afterSealTargets }
summary.verification = verification

if (BACKUP_PATH) {
  const rows = fs.readFileSync(BACKUP_PATH, 'utf8').split('\n').filter((l) => l.trim() !== '').length
  const expected = faceRun.wrote + sealRun.wrote
  verification.backup_rows_ok = rows === expected
  summary.backup = { path: BACKUP_PATH, rows, expected, bytes: fs.statSync(BACKUP_PATH).size }
}

const ok = Object.values(verification).every((v) => v === true)
const text = JSON.stringify({ ok, ...summary }, null, 2)
const outFile = flagValue('--out')
if (outFile) fs.writeFileSync(outFile.endsWith('.json') ? outFile : `${outFile}.json`, text)
console.log(text)
console.log(`[apply] 写入 面 ${faceRun.wrote} 行 ／ 章 ${sealRun.wrote} 方；`
  + `faces author 空 ${readings.faces_author_empty}→${afterReadings.faces_author_empty}；`
  + `seals author 空 ${readings.seals_author_empty}→${afterReadings.seals_author_empty}；`
  + `残留目标 面 ${afterFaceTargets.length} ／ 章 ${afterSealTargets}`)
process.exit(ok ? 0 : 6)
