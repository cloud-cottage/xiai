#!/usr/bin/env node
/**
 * S4-B 一次性数据收口：删人物侧 dynasty 与本地属性键。
 *
 * 前提：
 *   - S4-C 已上线：索引 11 键、写面拒 dynasty/dynasty_source、读面不读本地属性；
 *   - 快照集合 xiai_person_snapshots（579 行）已建；
 *   - 备份：scripts/out/s4-card-dynasty-backup.json、scripts/out/s4-local-person-attrs.json
 *
 * 用法：
 *   node scripts/s4b-drop-person-attrs.mjs           # dry-run（只读、报将删行数）
 *   node scripts/s4b-drop-person-attrs.mjs --apply   # 真删
 */
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const ENV = 'liwu-cny1313-d1gb2fukyb7cb19bb'
const APPLY = process.argv.includes('--apply')
const ROOT = path.resolve(__dirname, '..')
const CARD_BACKUP = path.join(ROOT, 'scripts/out/s4-card-dynasty-backup.json')
const LOCAL_BACKUP = path.join(ROOT, 'scripts/out/s4-local-person-attrs.json')

const CARD_DROP = ['dynasty', 'dynasty_source']
const LOCAL_DROP = [
  'biography', 'birth_year', 'death_year', 'dynasty', 'name', 'name_cht', 'name_source',
  'native_place', 'mature_year', 'zhaihao', 'zhaihao_alts', 'courtesy_name', 'biehao_text'
]
const LOCAL_KEEP = [
  '_id', 'id', 'code', 'card_id', 'source', 'source_id', 'source_person_id',
  'proposal_id', 'created_at', 'updated_at', 'created_by'
]

function creds () {
  const p = path.join(os.homedir(), '.config/.cloudbase/auth.json')
  const j = JSON.parse(fs.readFileSync(p, 'utf8'))
  const c = j.credential || j
  return { secretId: c.secretId, secretKey: c.secretKey }
}

async function main () {
  // 1. 备份完整性先行（缺备份一律拒绝执行，即使 dry-run 也报）
  const cardBackup = JSON.parse(fs.readFileSync(CARD_BACKUP, 'utf8'))
  const localBackup = JSON.parse(fs.readFileSync(LOCAL_BACKUP, 'utf8'))
  const cardRows = Array.isArray(cardBackup) ? cardBackup : (cardBackup.rows || [])
  const localRows = Array.isArray(localBackup) ? localBackup : (localBackup.rows || [])
  const cardWithDyn = cardRows.filter((r) => String(r.dynasty || '').trim()).length
  const cardWithSrc = cardRows.filter((r) => String(r.dynasty_source || '').trim()).length
  const localKeysHit = new Set()
  localRows.forEach((r) => Object.keys(r.attrs || r).forEach((k) => { if (LOCAL_DROP.includes(k)) localKeysHit.add(k) }))

  console.log(JSON.stringify({
    phase: 'backup',
    card_backup_rows: cardRows.length,
    card_backup_dynasty_valued: cardWithDyn,
    card_backup_dynasty_source_valued: cardWithSrc,
    local_backup_rows: localRows.length,
    local_backup_drop_keys_present: [...localKeysHit].sort()
  }))

  if (cardRows.length === 0 || localRows.length === 0) {
    throw new Error('备份为空，拒绝执行')
  }

  const { secretId, secretKey } = creds()
  const db = require('@cloudbase/node-sdk').init({ env: ENV, secretId, secretKey, timeout: 60000 }).database()
  const _ = db.command

  // 2. 当前实际读数
  const cards = []
  for (let skip = 0; ; skip += 1000) {
    const r = await db.collection('card_persons').skip(skip).limit(1000).get()
    cards.push(...r.data)
    if (r.data.length < 1000) break
  }
  const persons = []
  for (let skip = 0; ; skip += 1000) {
    const r = await db.collection('xiai_persons').skip(skip).limit(1000).get()
    persons.push(...r.data)
    if (r.data.length < 1000) break
  }

  const cardHits = CARD_DROP.map((k) => ({ key: k, rows: cards.filter((r) => Object.prototype.hasOwnProperty.call(r, k)).length }))
  const localHits = LOCAL_DROP.map((k) => ({ key: k, rows: persons.filter((r) => Object.prototype.hasOwnProperty.call(r, k)).length }))
    .filter((x) => x.rows > 0)
  const localOdd = persons.filter((r) => Object.keys(r).some((k) => !LOCAL_KEEP.includes(k) && !LOCAL_DROP.includes(k)))
    .map((r) => ({ id: r._id, extra: Object.keys(r).filter((k) => !LOCAL_KEEP.includes(k) && !LOCAL_DROP.includes(k)) }))

  console.log(JSON.stringify({
    phase: 'scan', apply: APPLY,
    card_persons: cards.length, xiai_persons: persons.length,
    card_drop_hits: cardHits, local_drop_hits: localHits,
    local_unexpected_keys: localOdd.length, local_unexpected_sample: localOdd.slice(0, 5)
  }))

  if (!APPLY) {
    console.log(JSON.stringify({ phase: 'dry-run', note: '未写入；加 --apply 才执行' }))
    return
  }

  // 3. 分批删键（card_persons）
  let cardTouched = 0
  for (const doc of cards) {
    const patch = {}
    CARD_DROP.forEach((k) => { if (Object.prototype.hasOwnProperty.call(doc, k)) patch[k] = _.remove() })
    if (Object.keys(patch).length === 0) continue
    await db.collection('card_persons').doc(doc._id).update(patch)
    cardTouched += 1
  }

  // 4. 分批删键（xiai_persons）
  let personsTouched = 0
  for (const doc of persons) {
    const patch = {}
    LOCAL_DROP.forEach((k) => { if (Object.prototype.hasOwnProperty.call(doc, k)) patch[k] = _.remove() })
    if (Object.keys(patch).length === 0) continue
    await db.collection('xiai_persons').doc(doc._id).update(patch)
    personsTouched += 1
  }

  // 5. 回读断言
  const cards2 = []
  for (let skip = 0; ; skip += 1000) {
    const r = await db.collection('card_persons').skip(skip).limit(1000).get()
    cards2.push(...r.data)
    if (r.data.length < 1000) break
  }
  const persons2 = []
  for (let skip = 0; ; skip += 1000) {
    const r = await db.collection('xiai_persons').skip(skip).limit(1000).get()
    persons2.push(...r.data)
    if (r.data.length < 1000) break
  }
  const cardLeft = CARD_DROP.map((k) => ({ key: k, rows: cards2.filter((r) => Object.prototype.hasOwnProperty.call(r, k)).length }))
  const localLeft = LOCAL_DROP.map((k) => ({ key: k, rows: persons2.filter((r) => Object.prototype.hasOwnProperty.call(r, k)).length }))
    .filter((x) => x.rows > 0)
  const keepMissing = LOCAL_KEEP.filter((k) => k === '_id' ? false : persons2.filter((r) => !Object.prototype.hasOwnProperty.call(r, k)).length > 0)
    .map((k) => ({ key: k, rowsMissing: persons2.filter((r) => !Object.prototype.hasOwnProperty.call(r, k)).length }))

  console.log(JSON.stringify({
    phase: 'applied',
    card_touched: cardTouched, persons_touched: personsTouched,
    card_left: cardLeft, local_left: localLeft,
    local_keep_missing: keepMissing,
    sample_card_keys: Object.keys(cards2[0] || {}),
    sample_person_keys: Object.keys(persons2[0] || {})
  }))
}

main().catch((e) => { console.error('FAILED:', e && e.message); process.exit(1) })
