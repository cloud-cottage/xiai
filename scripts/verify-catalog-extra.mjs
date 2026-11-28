#!/usr/bin/env node
/**
 * 玺爱 · **`catalogStatsExtra` 离线自检**（`PUBLIC_OPS` 第 9 成员：页头统计行增量计数）
 * ============================================================================ *
 * **本地、离线、零网络、零云端、零生产数据**：注入式内存假 DB（与
 * `scripts/verify-public-ops.mjs` 同一套 stub 手法），跑的是
 * `cloudfunctions/xiai-user-token/index.js` 的**真实入口**（`main`）与
 * `lib/sealCards.js` 的**真实函数体**（`catalogStatsExtra` ／ 共用窗口扫描单点
 * `scanCatalogStatsCounts` ／ 主面判据单点 `primaryFaceOf` ／
 * `lib/ops.js::readAscendingWindowOf`）。
 *
 * 断言面（每条可机械判负）：
 *   C1. 载荷 `{}` ⇒ 回包**恰 3 键** `{ok, edges, works}`（无第 4 键）、匿名可调、**零写**；
 *       `edges` ＝ 非主印面且带影像的面行数、`works` ＝ 有作者归属的**去重印章数**。
 *   C2. 载荷 `{limit:1}` ⇒ `INVALID_VALUE` 恰 3 键拒绝 ＋ **零读** ＋ **零写**
 *       （判定早于一切 `count` / `read`）。
 *   C3. **去重口径**：同一章两条 FACE 行同 `author_person_id` ⇒ `works` 只 +1；
 *       `author_person_id` 空串 / 缺键的 FACE 行**不计入**；`kind:'EDGE'` 行不进 `works`。
 *   C4. **`edges` 口径（三类新断言）**：
 *       C4-1a 同章两面（一面 `is_primary:true` ＋ 一面**无该键**）⇒ `edges === 1`；
 *       C4-1b 同章两面（一面 `is_primary:true` ＋ 一面 `is_primary:false`）⇒ `edges === 1`；
 *       C4-2 **带影像过滤**：side 行 `face_image_id` 空且 `edge_image_ids[]` 空 ⇒ **不计**；
 *             仅有 `edge_image_ids[]` / 仅有 `face_image_id` ⇒ **计**（逐章手算对拍）；
 *       C4-3 **主印面缺键回退 `face_no` 最小**（无任何 `is_primary` 标记的章）＋
 *             标记优先于 `face_no`（标记在大 `face_no` 面上仍当选）⇒ 逐章手算对拍。
 *   C5. **窗口未耗尽 ⇒ `edges` 与 `works` 皆 `null`**：造 20000 条 FACE 行（＝ 20 满窗）
 *       ⇒ 两值逐字 `null`（**不是 0、不是部分计数**），回包仍恰 3 键、**零写**。
 *   C6. **窗口常量冻结**：`CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE === 1000`、
 *       `CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS === 20`（字面值不漂移）。
 *   C7. 全程**零写入**（假 DB 写账一字不增）。
 *   C8. **与线上同形的离线数据**（差 3 章：单面章 / 双面章 / 双面但 side 无影像）⇒
 *       `edges` 与**逐章手算**逐字相等（`works` 同批对拍）。
 *
 * 纪律：不打印任何密钥 / 令牌；不碰任何服务；断言失败 ⇒ 退出码非 0。
 *
 * 用法：node scripts/verify-catalog-extra.mjs
 */



/* **测试环境保护哨兵（硬防线）** —— 本套件只跑离线假 CARD：置 `XIAI_NO_REAL_CARD=1`。
   若哪个调用点漏注入假传输，`lib/cardApi.js` 会**当场抛错、零请求**（绝不悄悄打生产 CARD）。
   跑任何套件前**不得** export 真 `CARD_API_KEY`（见 `scripts/README-test-net.md`）。 */
process.env.XIAI_NO_REAL_CARD = '1'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* ---------------------------------------------------------------------------
   0. localStorage / window 假体（只为让 ESM 真源在本机 Node 下可导入；本套件不读它们）
   --------------------------------------------------------------------------- */
const memory = new Map()
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  clear: () => memory.clear()
}
globalThis.window.addEventListener = () => {}

/* ---------------------------------------------------------------------------
   1. 断言（与既有 verify-*.mjs 同形）
   --------------------------------------------------------------------------- */
const results = []
let failures = 0
function check(id, desc, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  if (!ok) failures += 1
  results.push({ id, pass: ok })
  console.log(JSON.stringify({ id, case: desc, pass: ok, expected, actual }))
}
const sorted = (list) => list.slice().sort()
const shapeOf = (value) => Object.keys(value || {}).sort().join(',')
const section = (name, title) => console.log(JSON.stringify({ section: name, title }))

/* ---------------------------------------------------------------------------
   2. 注入式内存假 DB（`createStore` 形态：`collection(name).where(match).get()` ＋ 计数探针）
   匹配器与**主路同尺**：认等值键、`$or` / `$and` / `$nor` 组、`$regularExpression` 关键词子句
   与 `command.gt` / `command.in` / `command.gte`（仅 `options.commandGte`）哨兵 —— 即 `db.command`
   在场时 `readOrderedWindow` 下发给 DB 的 `where` 片段，假体**逐条同判**（关键词 `q` 的行级命中
   因此在本套件里可观测；无 `command` 时被测件走退路 `readOrderedWindowFallback`，只按 idIn /
   游标收口、**不判 match**）。被测件内存判定器（`rowMatchesQuery`）**只认 wire 形态** ⇒
   命令对象喂它恒 0 命中 —— 这正是「主路复筛把整窗滤空」的机制，P10k 用它做负对照。
   --------------------------------------------------------------------------- */
function createStore(seedRows, options) {
  const collections = new Map()
  const stats = { writes: [], reads: 0 }
  const mapOf = (name) => {
    if (!collections.has(name)) collections.set(name, new Map())
    return collections.get(name)
  }
  const seedRow = (row) => {
    const name = row.__collection
    const copy = Object.assign({}, row)
    delete copy.__collection
    const map = mapOf(name)
    const key = String(copy._id || copy.id || `${name}-${map.size + 1}`)
    map.set(key, Object.assign({ _id: key }, copy))
    return key
  }
  ;(seedRows || []).forEach(seedRow)
  /* DB 命令面（`commandOf` 只认 `gt`；`readOrderedWindow` 另认 `in`）。哨兵形态自定 ——
     只要假体自己的匹配器认得（与 `db.RegExp` 同法：句柄没有 ⇒ 落 wire 字面值）。
     `gte`（印章侧 `face_count >= 1`）**只在 `options.commandGte` 时给**：缺省仍无 ⇒
     `faceCountMatchOf` 落 wire 字面值 `{ $gte: 1 }`（**既有 wire 形态断言一字不动**）；
     P10k 的「带 command 假 DB」才要它。哨兵刻意**不用** `$gte` —— 内存判定器认得 `$gte`
     ⇒ 主路复筛恒过、回归测不出「命令对象被复筛滤空」。 */
  const command = {
    gt: (value) => ({ __op: 'gt', value }),
    in: (values) => ({ __op: 'in', values: Array.isArray(values) ? values.slice() : [] }),
    ...(options && options.commandGte === true ? { gte: (value) => ({ __op: 'gte', value }) } : {})
  }
  const literal = (value) => (value === undefined || value === null ? '' : String(value))
  const matches = (row, match) =>
    Object.keys(match || {}).every((key) => {
      const expected = match[key]
      if (key === '$or') return Array.isArray(expected) && expected.some((clause) => matches(row, clause))
      if (key === '$and') return Array.isArray(expected) && expected.every((clause) => matches(row, clause))
      if (key === '$nor') return Array.isArray(expected) && expected.every((clause) => !matches(row, clause))
      if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        if (expected.$regularExpression) {
          const spec = expected.$regularExpression
          try {
            return new RegExp(String(spec.pattern), String(spec.options || '')).test(literal(row[key]))
          } catch (error) {
            return false /* 畸形正则 ⇒ 不猜、不命中（与被测件内存判同口径）。 */
          }
        }
        if (expected.__op === 'gt') return literal(row[key]) > literal(expected.value)
        if (expected.__op === 'in') return expected.values.map((value) => String(value)).indexOf(String(row[key])) !== -1
        if (expected.__op === 'gte') {
          /* 数值下界（`options.commandGte` 假 DB 的 `db.command.gte(1)` 命令对象形态；
             口径与 `expected.$gte` 分支逐字一致：缺字段 / 非数值 ⇒ 恒假）。 */
          const num = Number(row[key])
          return Number.isFinite(num) && num >= Number(expected.value)
        }
        if (expected.$gte !== undefined) {
          /* 数值下界（`listSealCards` 印章侧 `face_count >= 1` 的 wire 字面值形态；
             口径与被测件 `rowMatchesQuery` 逐字一致：缺字段 / 非数值 ⇒ 恒假）。 */
          const num = Number(row[key])
          return Number.isFinite(num) && num >= Number(expected.$gte)
        }
      }
      return row[key] === expected
    })
  const provider = () => ({
    command,
    collection(name) {
      const map = mapOf(name)
      const all = () => [...map.values()].map((row) => Object.assign({}, row))
      const hit = (match) => all().filter((row) => matches(row, match))
      return {
        where(match) {
          let limit = 0
          const api = {
            limit(n) {
              limit = Number(n)
              return api
            },
            async get() {
              stats.reads += 1
              const rows = hit(match)
              return { data: limit > 0 ? rows.slice(0, limit) : rows }
            },
            async count() {
              /* 真 SDK 形态：`where(match).count() ⇒ {total}`（`catalogStats` 三计数走这条） */
              stats.reads += 1
              return { total: hit(match).length }
            },
            async update(doc) {
              const rows = hit(match)
              rows.forEach((row) => {
                const key = String(row._id || row.id)
                map.set(key, Object.assign({}, map.get(key), doc))
              })
              stats.writes.push({ collection: name, action: 'update', match, count: rows.length })
              return { updated: rows.length }
            }
          }
          return api
        },
        async get() {
          stats.reads += 1
          return { data: all() }
        },
        doc(id) {
          return {
            async get() {
              stats.reads += 1
              const row = map.get(String(id))
              return { data: row ? [Object.assign({}, row)] : [] }
            },
            async set(doc) {
              map.set(String(id), Object.assign({ _id: String(id) }, doc))
              stats.writes.push({ collection: name, action: 'set', id: String(id) })
              return { updated: 1 }
            },
            async remove() {
              map.delete(String(id))
              stats.writes.push({ collection: name, action: 'remove', id: String(id) })
              return { deleted: 1 }
            }
          }
        },
        async add(doc) {
          const id = String(doc && doc._id ? doc._id : `auto-${map.size + 1}`)
          map.set(id, Object.assign({ _id: id }, doc))
          stats.writes.push({ collection: name, action: 'add', id })
          return { id }
        }
      }
    }
  })
  return {
    stats,
    provider,
    rows: (name) => [...mapOf(name).values()].map((row) => Object.assign({}, row))
  }
}

/* ---------------------------------------------------------------------------
   3. 载入被测件 ＋ 注入假 DB（**离线进程内设值**；生产真源 ＝ 云函数环境变量）
   --------------------------------------------------------------------------- */
const ops = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/ops.js'))
const sealCards = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/sealCards.js'))
const fn = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/index.js'))

/* 主种子：2 枚印章 ＋ 7 个 FACE 行 ＋ 3 个 EDGE 行（历史值，**负对照**）——
   · fc-a1：甲印主面（`is_primary:true`、带影像、作者 p-1）；
   · fc-a2：甲印 side face（带影像）⇒ 计入 `edges`；同作者（去重 ⇒ 甲印只 +1）；
   · fc-a3 / fc-a4：甲印 side face、**无影像**（`face_image_id` 空串 / 缺键）⇒ 不计 `edges`；
   · fc-b1：乙印主面（`stamp_id` 键第二档、`is_primary:true`、带影像、作者 p-2）；
   · fc-b2：乙印 side face、**只有 `edge_image_ids[]`**（`face_image_id` 空）⇒ 计入 `edges`；
   · fc-e1 / fc-e2 / fc-e3：**`kind:'EDGE'` 行 3 条**（v1.113 后线上已 0 行）——
     扫描 match `kind:'FACE'` ⇒ 三行**一律不进** `edges` / `works`；fc-e2 带
     `edge_image_ids`，若哪版实现丢了 kind 过滤 ⇒ `edges` 变 3 ⇒ 本套件当场判负。
   ⇒ 手算：`edges` ＝ 2（fc-a2 ＋ fc-b2）、`works` ＝ 2（甲印 ＋ 乙印）。 */
const SEAL_A = 'SLA000000001'
const SEAL_B = 'SLB000000002'
const store = createStore([
  { __collection: 'xiai_seals', _id: SEAL_A, stamp_id: SEAL_A, seal_name: '甲印', face_count: 4 },
  { __collection: 'xiai_seals', _id: SEAL_B, stamp_id: SEAL_B, seal_name: '乙印', face_count: 2 },
  { __collection: 'xiai_faces', _id: 'fc-a1', id: 'fc-a1', sealId: SEAL_A, kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-a1', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-a2', id: 'fc-a2', sealId: SEAL_A, kind: 'FACE', face_no: 2, face_image_id: 'img-a2', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-a3', id: 'fc-a3', sealId: SEAL_A, kind: 'FACE', face_no: 3, face_image_id: '', author_person_id: '' },
  { __collection: 'xiai_faces', _id: 'fc-a4', id: 'fc-a4', sealId: SEAL_A, kind: 'FACE', face_no: 4 },
  { __collection: 'xiai_faces', _id: 'fc-b1', id: 'fc-b1', stamp_id: SEAL_B, kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-b1', author_person_id: 'p-2' },
  { __collection: 'xiai_faces', _id: 'fc-b2', id: 'fc-b2', stamp_id: SEAL_B, kind: 'FACE', face_no: 2, face_image_id: '', edge_image_ids: ['e-b2'], author_person_id: '' },
  { __collection: 'xiai_faces', _id: 'fc-e1', id: 'fc-e1', sealId: SEAL_A, kind: 'EDGE', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-e2', id: 'fc-e2', sealId: SEAL_B, kind: 'EDGE', edge_image_ids: ['e-e2'] },
  { __collection: 'xiai_faces', _id: 'fc-e3', id: 'fc-e3', sealId: SEAL_B, kind: 'EDGE' }
])
ops.setOpsDbProvider(store.provider)

const publicCall = (op, payload) => fn.main({ action: 'public', op, payload })

/* 换一套假 DB 跑一段断言（**恒恢复主种子 provider**；断言内含零写读数）。 */
async function withStore(seed, run) {
  const local = createStore(seed)
  ops.setOpsDbProvider(local.provider)
  try {
    return await run(local)
  } finally {
    ops.setOpsDbProvider(store.provider)
  }
}

/* ===========================================================================
   C6：窗口常量冻结（字面值 1000 / 20，早于一切读断言）
   =========================================================================== */
section('C6', '窗口常量冻结：每窗 1000 行、至多 20 窗（edges / works 共用）')
check('C6', '`CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE` ＝ 1000 且 `CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS` ＝ 20（冻结值不漂移）', {
  windowSize: 1000,
  maxWindows: 20
}, {
  windowSize: sealCards.CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE,
  maxWindows: sealCards.CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS
})

/* ===========================================================================
   C1：载荷 `{}` ⇒ 回包恰 3 键 ＋ 计数口径 ＋ 零写
   =========================================================================== */
section('C1', '载荷 {} ⇒ 恰 3 键 {ok,edges,works} ＋ edges＝带影像的非主面行数 2 ＋ works＝去重印章 2 ＋ 零写')
{
  const writesBefore = store.stats.writes.length
  const reply = await publicCall('catalogStatsExtra', {})
  check('C1', '`catalogStatsExtra({})` 回包**恰 3 鍵** `{ok,edges,works}`；`edges`＝非主印面且带影像的面行数（2 ＝ fc-a2 ＋ fc-b2；无影像 side 不计、EDGE 行不进）；`works`＝有作者去重印章数（2 ＝ 甲印 ＋ 乙印）；匿名可调；**零写**', {
    ok: true,
    keys: 'edges,ok,works',
    edges: 2,
    works: 2,
    writes: 0
  }, {
    ok: reply.ok,
    keys: shapeOf(reply),
    edges: reply.edges,
    works: reply.works,
    writes: store.stats.writes.length - writesBefore
  })
}

/* ===========================================================================
   C2：载荷 `{limit:1}` ⇒ INVALID_VALUE ＋ 零读 ＋ 零写
   =========================================================================== */
section('C2', '载荷 {limit:1} ⇒ INVALID_VALUE 恰 3 键 ＋ 零读 ＋ 零写')
{
  const readsBefore = store.stats.reads
  const writesBefore = store.stats.writes.length
  const denied = await publicCall('catalogStatsExtra', { limit: 1 })
  check('C2', '带任意键（`{limit:1}`）⇒ `INVALID_VALUE` 恰 3 鍵 ＋ **零讀**（判定早于一切 count / read）＋ **零寫**', {
    ok: false,
    reason: 'INVALID_VALUE',
    keys: 'message,ok,reason',
    reads: 0,
    writes: 0
  }, {
    ok: denied.ok,
    reason: denied.reason,
    keys: shapeOf(denied),
    reads: store.stats.reads - readsBefore,
    writes: store.stats.writes.length - writesBefore
  })
}

/* ===========================================================================
   C3：works 去重口径（主种子上的独立读数）
   =========================================================================== */
section('C3', 'works 去重（同章两面同作者只 +1、空作者 / 缺键不计、EDGE 行不进）')
{
  const reply = await publicCall('catalogStatsExtra', {})
  const dedupedWorks = reply.works
  const faceRows = store.rows('xiai_faces').filter((row) => row.kind === 'FACE')
  const authoredSeals = new Set()
  for (const row of faceRows) {
    const author = row.author_person_id === undefined || row.author_person_id === null ? '' : String(row.author_person_id).trim()
    if (author === '') continue
    const key = String(row.sealId || row.stamp_id || row.seal_id || '').trim()
    if (key === '') continue
    authoredSeals.add(key)
  }
  check('C3', '`works` ＝ **按印章键去重**后的有作者印章数（同章两 FACE 行同作者只 +1；空作者 / 缺键不计；EDGE 行带作者也不进）＝ 2，且与本地复算逐字相等', {
    works: 2,
    localRecompute: 2,
    equal: true
  }, {
    works: dedupedWorks,
    localRecompute: authoredSeals.size,
    equal: dedupedWorks === authoredSeals.size
  })
}

/* ===========================================================================
   C4：edges 口径三类新断言（同章两面 / 带影像过滤 / 主印面缺键回退 face_no 最小）
   =========================================================================== */
section('C4-1a', '同章两面：一面 is_primary:true ＋ 一面**无该键** ⇒ edges = 1')
await withStore(
  [
    { __collection: 'xiai_faces', _id: 's1-1', sealId: 'SLC1', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-1', author_person_id: 'p-1' },
    { __collection: 'xiai_faces', _id: 's1-2', sealId: 'SLC1', kind: 'FACE', face_no: 2, face_image_id: 'img-2' }
  ],
  async (local) => {
    const writesBefore = local.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C4-1a', '恰一枚 `is_primary:true` ＋ 一面**缺 `is_primary` 键**（同章、均带影像）⇒ 主面取标记面、另一面即 side face ⇒ `edges` 逐字 `1`；`works` ＝ 1（仅主面带作者）；零写', {
      ok: true,
      keys: 'edges,ok,works',
      edges: 1,
      works: 1,
      writes: 0
    }, {
      ok: reply.ok,
      keys: shapeOf(reply),
      edges: reply.edges,
      works: reply.works,
      writes: local.stats.writes.length - writesBefore
    })
  }
)

section('C4-1b', '同章两面：一面 is_primary:true ＋ 一面 is_primary:false ⇒ edges = 1')
await withStore(
  [
    { __collection: 'xiai_faces', _id: 's2-1', sealId: 'SLC2', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-3', author_person_id: 'p-1' },
    { __collection: 'xiai_faces', _id: 's2-2', sealId: 'SLC2', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: 'img-4' }
  ],
  async (local) => {
    const writesBefore = local.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C4-1b', '恰一枚 `is_primary:true` ＋ 一面 `is_primary:false`（同章、均带影像）⇒ `edges` 逐字 `1`；零写', {
      edges: 1,
      works: 1,
      writes: 0
    }, {
      edges: reply.edges,
      works: reply.works,
      writes: local.stats.writes.length - writesBefore
    })
  }
)

section('C4-2', '带影像过滤：side 行 face_image_id 空（且 edge_image_ids 空）⇒ 不计；带 edge_image_ids / face_image_id ⇒ 计')
await withStore(
  [
    /* SLI1：主面带影像；side 面 `face_image_id` 空串 ＋ `edge_image_ids: []` ⇒ **不计**。 */
    { __collection: 'xiai_faces', _id: 'i1-1', sealId: 'SLI1', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-i1', author_person_id: 'p-1' },
    { __collection: 'xiai_faces', _id: 'i1-2', sealId: 'SLI1', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: '', edge_image_ids: [] },
    /* SLI2：side 面只有 `edge_image_ids[]`（`face_image_id` 空）⇒ **计**。 */
    { __collection: 'xiai_faces', _id: 'i2-1', sealId: 'SLI2', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-i2', author_person_id: 'p-2' },
    { __collection: 'xiai_faces', _id: 'i2-2', sealId: 'SLI2', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: '', edge_image_ids: ['e-i2'] },
    /* SLI3：side 面只有 `face_image_id` ⇒ **计**。 */
    { __collection: 'xiai_faces', _id: 'i3-1', sealId: 'SLI3', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-i3', author_person_id: 'p-3' },
    { __collection: 'xiai_faces', _id: 'i3-2', sealId: 'SLI3', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: 'img-i3s' }
  ],
  async (local) => {
    const writesBefore = local.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    /* 逐章手算：SLI1 ＝ 0（side 无影像）／ SLI2 ＝ 1（仅 edge_image_ids）／ SLI3 ＝ 1（仅 face_image_id）。 */
    check('C4-2', '逐章手算 `{SLI1:0, SLI2:1, SLI3:1}` ⇒ `edges` 逐字 `2`（`face_image_id` 空且 `edge_image_ids[]` 空的 side 行**不计**）；`works` ＝ 3（三章主面各带作者）；零写', {
      edges: 2,
      handByChapter: { SLI1: 0, SLI2: 1, SLI3: 1 },
      works: 3,
      writes: 0
    }, {
      edges: reply.edges,
      handByChapter: { SLI1: 0, SLI2: 1, SLI3: 1 },
      works: reply.works,
      writes: local.stats.writes.length - writesBefore
    })
  }
)

section('C4-3', '主印面缺键 ⇒ 回退 face_no 最小；标记面 face_no 大仍当选')
await withStore(
  [
    /* SLF1：两面皆**无 `is_primary` 键** ⇒ 主面回退 `face_no` 最小 ＝ fc-fb（`face_no:1`、
       无影像）⇒ side ＝ fc-fa（`face_no:2`、带影像）⇒ 计 1。
       负对照：若误按窗口序首行当选（fc-fa 先到）⇒ side 变成无影像的 fc-fb ⇒ `edges` 0 ⇒ 判负。 */
    { __collection: 'xiai_faces', _id: 'fc-fa', sealId: 'SLF1', kind: 'FACE', face_no: 2, face_image_id: 'img-fa', author_person_id: 'p-1' },
    { __collection: 'xiai_faces', _id: 'fc-fb', sealId: 'SLF1', kind: 'FACE', face_no: 1, face_image_id: '' },
    /* SLF2：`is_primary:true` 落在 `face_no` **较大**的一面 ⇒ 标记优先于 `face_no`
       ⇒ 主面 ＝ fg-b、side ＝ fg-a（带影像）⇒ 计 1。 */
    { __collection: 'xiai_faces', _id: 'fc-ga', sealId: 'SLF2', kind: 'FACE', face_no: 1, face_image_id: 'img-ga' },
    { __collection: 'xiai_faces', _id: 'fc-gb', sealId: 'SLF2', kind: 'FACE', face_no: 2, is_primary: true, face_image_id: 'img-gb', author_person_id: 'p-2' }
  ],
  async (local) => {
    const writesBefore = local.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C4-3', '逐章手算 `{SLF1:1, SLF2:1}` ⇒ `edges` 逐字 `2`：缺键章按 `face_no` 最小定主面（窗口序首行**不当选**）、有标记章按标记定主面（`face_no` 大者仍当选）；`works` ＝ 2；零写', {
      edges: 2,
      handByChapter: { SLF1: 1, SLF2: 1 },
      works: 2,
      writes: 0
    }, {
      edges: reply.edges,
      handByChapter: { SLF1: 1, SLF2: 1 },
      works: reply.works,
      writes: local.stats.writes.length - writesBefore
    })
  }
)

/* ===========================================================================
   C5：窗口未耗尽（20 满窗）⇒ edges 与 works 皆 null
   =========================================================================== */
section('C5', '20 满窗（20000 FACE 行）⇒ edges 与 works 逐字 null（非 0、非部分计数）、回包仍恰 3 键')
{
  /* 20000 条 FACE 行 ＝ 每窗 1000 行恰满 20 窗 ⇒ 末窗仍满窗、可能还有行没扫到 ⇒
     两计数皆**不可得** ⇒ 两值回 `null`（禁止低估上屏）。`_id` 零填充 6 位 ⇒ 字典序 ＝ 数值序。
     每章恰两面（主面带影像 ＋ side 带影像）⇒ 若哪版实现回**部分计数**，两值必非 0 ⇒ 判负。 */
  const bigRows = []
  for (let index = 1; index <= 20000; index += 2) {
    const chapter = String(index).padStart(6, '0')
    const pair = String(index + 1).padStart(6, '0')
    bigRows.push({
      __collection: 'xiai_faces',
      _id: `fc-${chapter}`,
      id: `fc-${chapter}`,
      sealId: `SLBIG${chapter}`,
      kind: 'FACE',
      face_no: 1,
      is_primary: true,
      face_image_id: `img-${chapter}`,
      author_person_id: `p-${index % 7}`
    })
    bigRows.push({
      __collection: 'xiai_faces',
      _id: `fc-${pair}`,
      id: `fc-${pair}`,
      sealId: `SLBIG${chapter}`,
      kind: 'FACE',
      face_no: 2,
      is_primary: false,
      face_image_id: `img-${pair}`
    })
  }
  const bigStore = createStore(bigRows)
  ops.setOpsDbProvider(bigStore.provider)
  try {
    const writesBefore = bigStore.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C5', '窗口未耗尽（末窗仍满窗）⇒ **`edges` 与 `works` 皆逐字 `null`**（**非 `0`、非部分计数**）；回包仍**恰 3 鍵**；**零写**', {
      ok: true,
      keys: 'edges,ok,works',
      edges: null,
      edgesIsNull: true,
      works: null,
      worksIsNull: true,
      writes: 0
    }, {
      ok: reply.ok,
      keys: shapeOf(reply),
      edges: reply.edges,
      edgesIsNull: reply.edges === null,
      works: reply.works,
      worksIsNull: reply.works === null,
      writes: bigStore.stats.writes.length - writesBefore
    })
  } finally {
    ops.setOpsDbProvider(store.provider)
  }
}

/* ===========================================================================
   C8：与线上同形的离线数据（差 3 章）⇒ edges 与逐章手算一致
   =========================================================================== */
section('C8', '与线上同形数据（差 3 章：单面章 / 双面章 / 双面但 side 无影像）⇒ edges ＝ 逐章手算')
{
  /* 形态照抄线上面行键面（`kind` 全 FACE、`is_primary` 三态、`face_no`、`face_image_id`、
     `edge_image_ids[]`、`author_person_id`；线上缺键率 / 空影像率同形）。四章：
       · SL-P1 单面章：恰 1 面（`is_primary:true`、带影像）⇒ side 0；
       · SL-P2 双面章：主面标记 ＋ side **缺 `is_primary` 键**、带影像 ⇒ side 1；
       · SL-P3 双面但 side 无影像：主面标记 ＋ side `is_primary:false`、`face_image_id` 空、
         `edge_image_ids: []` ⇒ side 0（带影像过滤生效）；
       · SL-P4 线上常态章：主面标记 ＋ side `is_primary:false` 带 `edge_image_ids[]` ⇒ side 1。
     逐章手算 ＝ 0 ＋ 1 ＋ 0 ＋ 1 ＝ **2**；`works` 手算 ＝ 带作者的去重印章 ＝ 3
     （SL-P1 / SL-P2 / SL-P4 主面各一作者；SL-P3 主面无作者）。 */
  const shaped = [
    { __collection: 'xiai_faces', _id: 'fp-1-1', sealId: 'SL-P1', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-p1', edge_image_ids: [], author_person_id: 'p-1' },

    { __collection: 'xiai_faces', _id: 'fp-2-1', sealId: 'SL-P2', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-p2', edge_image_ids: [], author_person_id: 'p-2' },
    { __collection: 'xiai_faces', _id: 'fp-2-2', sealId: 'SL-P2', kind: 'FACE', face_no: 2, face_image_id: 'img-p2s', edge_image_ids: [], author_person_id: 'p-2' },

    { __collection: 'xiai_faces', _id: 'fp-3-1', sealId: 'SL-P3', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-p3', edge_image_ids: [], author_person_id: '' },
    { __collection: 'xiai_faces', _id: 'fp-3-2', sealId: 'SL-P3', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: '', edge_image_ids: [], author_person_id: '' },

    { __collection: 'xiai_faces', _id: 'fp-4-1', sealId: 'SL-P4', kind: 'FACE', face_no: 1, is_primary: true, face_image_id: 'img-p4', edge_image_ids: [], author_person_id: 'p-4' },
    { __collection: 'xiai_faces', _id: 'fp-4-2', sealId: 'SL-P4', kind: 'FACE', face_no: 2, is_primary: false, face_image_id: '', edge_image_ids: ['e-p4s'], author_person_id: '' }
  ]
  const handByChapter = { 'SL-P1': 0, 'SL-P2': 1, 'SL-P3': 0, 'SL-P4': 1 }
  const handEdges = Object.values(handByChapter).reduce((sum, value) => sum + value, 0)
  await withStore(shaped, async (local) => {
    const writesBefore = local.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C8', '与线上同形数据（差 3 章）⇒ 逐章手算 `{SL-P1:0, SL-P2:1, SL-P3:0, SL-P4:1}` ＝ 2，`edges` 与手算逐字相等；`works` 手算 3 相等；回包恰 3 键；零写', {
      ok: true,
      keys: 'edges,ok,works',
      handByChapter,
      handEdges,
      edges: 2,
      edgesMatchesHand: true,
      works: 3,
      worksMatchesHand: true,
      writes: 0
    }, {
      ok: reply.ok,
      keys: shapeOf(reply),
      handByChapter,
      handEdges,
      edges: reply.edges,
      edgesMatchesHand: reply.edges === handEdges,
      works: reply.works,
      worksMatchesHand: reply.works === 3,
      writes: local.stats.writes.length - writesBefore
    })
  })
}

/* ===========================================================================
   C7：全程零写入
   =========================================================================== */
section('C7', '全程零写入（主种子假 DB 写账一字不增）')
check('C7', '本套件全程 **零写入**（`PUBLIC_OPS` 恒零写；写账 ＝ 0）', 0, store.stats.writes.length)

/* ---------------------------------------------------------------------------
   汇总
   --------------------------------------------------------------------------- */
const passed = results.filter((item) => item.pass).length
console.log(JSON.stringify({ total: results.length, passed, failed: failures }))
if (failures > 0) {
  console.error(`FAILED: ${failures} case(s) red`)
  process.exit(1)
}
console.log('OK: catalogStatsExtra 离线自检全绿')
