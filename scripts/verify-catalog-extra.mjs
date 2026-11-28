#!/usr/bin/env node
/**
 * 玺爱 · **`catalogStatsExtra` 离线自检**（`PUBLIC_OPS` 第 9 成员：页头统计行增量计数）
 * ============================================================================ *
 * **本地、离线、零网络、零云端、零生产数据**：注入式内存假 DB（与
 * `scripts/verify-public-ops.mjs` 同一套 stub 手法），跑的是
 * `cloudfunctions/xiai-user-token/index.js` 的**真实入口**（`main`）与
 * `lib/sealCards.js` 的**真实函数体**（`catalogStatsExtra` ／ 窗口读单点
 * `lib/ops.js::readAscendingWindowOf` ／ `countRows`）。
 *
 * 断言面（每条可机械判负）：
 *   C1. 载荷 `{}` ⇒ 回包**恰 3 键** `{ok, edges, works}`（无第 4 键）、匿名可调、**零写**；
 *       `edges` ＝ `xiai_faces` 中 `kind:'EDGE'` 行数、`works` ＝ 有作者归属的**去重印章数**。
 *   C2. 载荷 `{limit:1}` ⇒ `INVALID_VALUE` 恰 3 键拒绝 ＋ **零读** ＋ **零写**
 *       （判定早于一切 `count` / `read`）。
 *   C3. **去重口径**：同一章两条 FACE 行同 `author_person_id` ⇒ `works` 只 +1；
 *       `author_person_id` 空串 / 缺键的 FACE 行**不计入**；`kind:'EDGE'` 行不进 `works`。
 *   C4. **`edges` 口径**：造 N 条 `kind:'EDGE'` 行 ⇒ `edges === N`（FACE 行不计）。
 *   C5. **窗口未耗尽 ⇒ `works === null`**：造 20000 条 FACE 行（＝ 20 满窗）⇒
 *       `works` 逐字 `null`（**不是 0、不是部分计数**），`edges` 仍为非负整数。
 *   C6. **窗口常量冻结**：`CATALOG_STATS_EXTRA_WORKS_WINDOW_SIZE === 1000`、
 *       `CATALOG_STATS_EXTRA_WORKS_MAX_WINDOWS === 20`（字面值不漂移）。
 *   C7. 全程**零写入**（假 DB 写账一字不增）。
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

/* 主种子：2 枚印章 ＋ 5 个面行 ——
   · fc-a1 / fc-a2：**同一章两条 FACE 行、同一作者**（去重 ⇒ 只 +1）；
   · fc-a3：FACE 行、`author_person_id` 空串 ⇒ 不计入；
   · fc-a4：FACE 行、**缺 `author_person_id` 键** ⇒ 不计入；
   · fc-b1：FACE 行、无 `sealId` 但有 `stamp_id`（印章键取序第二档）＋ 作者 ⇒ 计入；
   · fc-e1 / fc-e2 / fc-e3：**EDGE 行 3 条**（带作者也不进 `works`，只进 `edges`）。 */
const SEAL_A = 'SLA000000001'
const SEAL_B = 'SLB000000002'
const store = createStore([
  { __collection: 'xiai_seals', _id: SEAL_A, stamp_id: SEAL_A, seal_name: '甲印', face_count: 2 },
  { __collection: 'xiai_seals', _id: SEAL_B, stamp_id: SEAL_B, seal_name: '乙印', face_count: 1 },
  { __collection: 'xiai_faces', _id: 'fc-a1', id: 'fc-a1', sealId: SEAL_A, kind: 'FACE', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-a2', id: 'fc-a2', sealId: SEAL_A, kind: 'FACE', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-a3', id: 'fc-a3', sealId: SEAL_A, kind: 'FACE', author_person_id: '' },
  { __collection: 'xiai_faces', _id: 'fc-a4', id: 'fc-a4', sealId: SEAL_A, kind: 'FACE' },
  { __collection: 'xiai_faces', _id: 'fc-b1', id: 'fc-b1', stamp_id: SEAL_B, kind: 'FACE', author_person_id: 'p-2' },
  { __collection: 'xiai_faces', _id: 'fc-e1', id: 'fc-e1', sealId: SEAL_A, kind: 'EDGE', author_person_id: 'p-1' },
  { __collection: 'xiai_faces', _id: 'fc-e2', id: 'fc-e2', sealId: SEAL_B, kind: 'EDGE' },
  { __collection: 'xiai_faces', _id: 'fc-e3', id: 'fc-e3', sealId: SEAL_B, kind: 'EDGE' }
])
ops.setOpsDbProvider(store.provider)

const publicCall = (op, payload) => fn.main({ action: 'public', op, payload })

/* ===========================================================================
   C6：窗口常量冻结（字面值 1000 / 20，早于一切读断言）
   =========================================================================== */
section('C6', 'works 窗口常量冻结：每窗 1000 行、至多 20 窗')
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
section('C1', '载荷 {} ⇒ 恰 3 键 {ok,edges,works} ＋ edges＝EDGE 行数 3 ＋ works＝去重印章 2 ＋ 零写')
{
  const writesBefore = store.stats.writes.length
  const reply = await publicCall('catalogStatsExtra', {})
  check('C1', '`catalogStatsExtra({})` 回包**恰 3 鍵** `{ok,edges,works}`；`edges`＝EDGE 面行数（3）；`works`＝有作者去重印章数（2 ＝ 甲印 ＋ 乙印）；匿名可调；**零写**', {
    ok: true,
    keys: 'edges,ok,works',
    edges: 3,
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
   C3 / C4：去重口径与 edges 口径（同一批种子上的两个独立读数）
   =========================================================================== */
section('C3 / C4', 'works 去重（同章两面同作者只 +1、空作者不计、EDGE 不进）／ edges＝EDGE 行数')
{
  /* C3：`works` 的四条负对照 —— 同章两 FACE 同作者（去重后 +1）、空串 / 缺键不计、
     EDGE 行带作者也不进 `works` ⇒ 甲印 1 ＋ 乙印 1 ＝ 2（若不去重或把 EDGE 算进来必红）。 */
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

  /* C4：`edges` 恰等于 `kind:'EDGE'` 行数（FACE 行不计；过滤条件只有 kind 一个维度）。 */
  const edgeCount = store.rows('xiai_faces').filter((row) => row.kind === 'EDGE').length
  check('C4', '`edges` ＝ `count(xiai_faces, {kind:`EDGE`})`（造 3 条 EDGE 行 ⇒ 恰 3；FACE 行不计）', {
    edges: 3,
    seedEdgeRows: 3,
    equal: true
  }, {
    edges: reply.edges,
    seedEdgeRows: edgeCount,
    equal: reply.edges === edgeCount
  })
}

/* ===========================================================================
   C5：窗口未耗尽（20 满窗）⇒ works === null、edges 仍为整数
   =========================================================================== */
section('C5', '20 满窗（20000 FACE 行）⇒ works 逐字 null（非 0、非部分计数）、edges 仍为非负整数')
{
  /* 20000 条 FACE 行 ＝ 每窗 1000 行恰满 20 窗 ⇒ 末窗仍满窗、可能还有行没扫到 ⇒
     本计数**不可得** ⇒ 回 `null`（禁止低估上屏）。`_id` 零填充 6 位 ⇒ 字典序 ＝ 数值序。 */
  const bigRows = []
  for (let index = 1; index <= 20000; index += 1) {
    bigRows.push({
      __collection: 'xiai_faces',
      _id: `fc-${String(index).padStart(6, '0')}`,
      id: `fc-${String(index).padStart(6, '0')}`,
      sealId: `SLBIG${String(index).padStart(6, '0')}`,
      kind: 'FACE',
      author_person_id: `p-${index % 7}`
    })
  }
  bigRows.push({ __collection: 'xiai_faces', _id: 'fc-999999', id: 'fc-999999', sealId: 'SLBIGEDGE', kind: 'EDGE' })
  const bigStore = createStore(bigRows)
  ops.setOpsDbProvider(bigStore.provider)
  try {
    const writesBefore = bigStore.stats.writes.length
    const reply = await publicCall('catalogStatsExtra', {})
    check('C5', '窗口未耗尽（末窗仍满窗）⇒ `works` 逐字 `null`（**非 `0`、非部分计数**）；`edges` 仍为非负整数（＝ 1）；**零写**', {
      ok: true,
      keys: 'edges,ok,works',
      works: null,
      worksIsNull: true,
      edges: 1,
      edgesIsInteger: true,
      writes: 0
    }, {
      ok: reply.ok,
      keys: shapeOf(reply),
      works: reply.works,
      worksIsNull: reply.works === null,
      edges: reply.edges,
      edgesIsInteger: Number.isInteger(reply.edges) && reply.edges >= 0,
      writes: bigStore.stats.writes.length - writesBefore
    })
  } finally {
    ops.setOpsDbProvider(store.provider)
  }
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
