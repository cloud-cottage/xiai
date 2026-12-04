/**
 * 玺爱 · **`listSeals()` 装配量不得随印章数平方增长** 复杂度回归套件
 * ===================================================================
 * 钉住的缺陷（2026-12-04 主线程阻塞单）：改前 `listSeals()` 的逐印 `.map` 里
 * 每章都 `listFaceRows().filter(全量面)` ＋ `listImageRows().filter(全量图)`，
 * 每面又 `images.find(全量图)` ＋ `listSealRows().find(全量章)` ＝ **O(章 × (面+图))**；
 * 同规模（6,034 章 / 15,383 面 / 15,445 图）实测 **186,259,352 次元素访问、1,210 ms/次**。
 *
 * 尺子（**Counting 探针**，`tests/lib/seal-vm-harness.mjs::withVisitCounter`）：
 * 在被测调用期间临时包住数组的扫描型方法，累加**被扫数组的长度** ⇒
 *   · 线性装配 ⇒ 访问量与「章 + 面 + 图」总量同阶；
 *   · 每印一次全量扫描 ⇒ 访问量 ≈ 章 × (面 + 图)，立刻放大几个数量级。
 * 探针在 `finally` 里逐个还原（**不留任何全局改动**），且**比数调用次数更强**：
 * 「每印一次 `listFacesOf`」这种嵌套扫描，调用次数看着是线性的，元素访问量会当场爆掉。
 *
 * 断言（全部可机判；耗时读数一并打印）：
 *   ① `visits ≤ 40 × (章 + 面 + 图)`（两档规模都要过）；
 *   ② `visits < 章 × 面` —— **不得**存在「每印一次全量面扫描」（改前的形态）；
 *   ③ 规模 ×4 时 `visits` 增长 ≤ 8×（线性 ≈ 4×，平方 ⇒ 16×）；
 *   ④ `getSealById()` 的访问量 **< 章 + 面 + 图**（取一章不得先扫一遍全量）；
 *   ⑤ 耗时断言（推荐项）：同两档规模 `listSeals()` 耗时增长 ≤ 10×。
 *
 * 纪律：零网络、零仓内数据（只写本套件自己的 localStorage 假体）、不改数据；
 * 断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/seal-vm-linear.mjs
 */
import { loadSealVm, scaleFixture, withVisitCounter } from './lib/seal-vm-harness.mjs'

let passed = 0
const failures = []

function check(label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`)
    return
  }
  failures.push(label)
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
}

const SMALL = 600
const LARGE = SMALL * 4 /* 规模 ×4：线性 ⇒ ~4×，平方 ⇒ 16× */

const vm = await loadSealVm()
const { seals, seed, close } = vm

/** 跑一档规模：播种 ⇒ **首跑**（读缓存 / 索引都要重建的最坏情况）上取访问量与耗时。 */
function measure(nSeals) {
  const fixture = scaleFixture(nSeals)
  seed(fixture)
  const probe = withVisitCounter(() => seals.listSeals())
  const totals = fixture.seals.length + fixture.faces.length + fixture.images.length
  return {
    nSeals: fixture.seals.length,
    nFaces: fixture.faces.length,
    nImages: fixture.images.length,
    totals,
    visits: probe.visits,
    calls: probe.calls,
    ms: probe.ms
  }
}

console.log(`\n[0] 规模夹具（比例同线上 6,034 : 15,383 : 15,445）：${SMALL} 章 ⇄ ${LARGE} 章`)
const small = measure(SMALL)
const large = measure(LARGE)
console.log(`  小档: ${JSON.stringify(small)}`)
console.log(`  大档: ${JSON.stringify(large)}`)

const ratio = (a, b) => (a > 0 ? b / a : Infinity)

console.log('\n[A] 绝对上界：访问量与「章 + 面 + 图」同阶（≤ 40×）')
for (const [name, r] of [
  [`${SMALL} 章`, small],
  [`${LARGE} 章`, large]
]) {
  check(
    `${name}：visits ≤ 40 × (章+面+图)`,
    r.visits <= 40 * r.totals,
    `visits=${r.visits} 总量=${r.totals} 比=${(r.visits / r.totals).toFixed(1)}×`
  )
}

console.log('\n[B] 不存在「每印一次全量面扫描」（改前的 O(章×面) 形态）')
for (const [name, r] of [
  [`${SMALL} 章`, small],
  [`${LARGE} 章`, large]
]) {
  check(
    `${name}：visits < 章 × 面`,
    r.visits < r.nSeals * r.nFaces,
    `visits=${r.visits} 章×面=${r.nSeals * r.nFaces}`
  )
}

console.log('\n[C] 规模 ×4 ⇒ 装配量增长 ≤ 8×（线性 ≈ 4×；平方 ⇒ 16×）')
const visitRatio = ratio(small.visits, large.visits)
check(`visits 增长 ≤ 8×`, visitRatio <= 8, `${visitRatio.toFixed(2)}×（${small.visits} → ${large.visits}）`)

console.log('\n[D] `getSealById()` 取一章不得先扫一遍全量')
seed(scaleFixture(SMALL))
seals.listSeals() /* 预热：索引已建 —— 取单章本就不该重建 / 全扫 */
const one = withVisitCounter(() => seals.getSealById('S00030'))
check(
  'getSealById 的访问量 < 章+面+图',
  one.visits < small.totals,
  `visits=${one.visits} 总量=${small.totals}（同档 listSeals=${small.visits}）`
)
check('getSealById 命中行', !!one.value, canonId(one.value))

console.log('\n[E] 耗时断言（推荐项）：同两档 `listSeals()` 耗时增长 ≤ 10×')
const timeRatio = ratio(small.ms, large.ms)
check(`耗时增长 ≤ 10×`, timeRatio <= 10, `${timeRatio.toFixed(2)}×（${small.ms.toFixed(1)} ms → ${large.ms.toFixed(1)} ms）`)

function canonId(value) {
  return value ? String(value.stamp_id) : 'null'
}

console.log(`\n结果：${passed} 通过 / ${failures.length} 失败`)
if (failures.length) {
  console.log('失败项：')
  failures.forEach((name) => console.log(`  - ${name}`))
}
await close()
process.exit(failures.length ? 1 : 0)
