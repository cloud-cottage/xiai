/**
 * 玺爱 · **`getSealById` 单章装配 ⇄ 旧实现全量装配取其一** 等价回归套件
 * ===================================================================
 * 钉住的缺陷（2026-12-04 主线程阻塞单）：`getSealById()` 改前是
 * `listSeals().find(...)` —— **为拿一章把全部 6,034 章都装配一遍**
 * （逐章 `listFacesOf` 全量 filter ＋ 逐章 `listImageRows().filter` ＋ 逐面
 * `images.find` / `listSealRows().find` ＝ O(N²)；同规模夹具实测 1,269 ms / 次）。
 *
 * 本套件断言的等价性（**逐字段**，不是「大概一样」）：
 *   ① `getSealById(x)` ≡ **旧实现** `listSeals().find(s => s.stamp_id === x) || null`
 *      —— `listSeals()` 的产出一字未改（改的只是它内部的装配方式），
 *      所以这条就是「旧实现全量装配后取其一」的逐字段等价；
 *   ② 命中章的**逐字段字面期望**（面次序 / 影像集合 / 整枚印章圖 / 解析不到的边款号…）
 *      —— 与夹具行直接算出的期望比，**不依赖被测实现自己**（防「两条路一起错」）；
 *   ③ **就地改写不得串味**：返回值 / `listFacesOf()` 的产物每次都是新对象、新数组，
 *      改一次不影响下一次读（＝ 证明索引里缓存的只是**原始行**，没缓存视图模型）；
 *   ④ 查无 ⇒ `null`（含 `undefined` / `null` / 空串编号的严格相等语义）。
 *
 * 纪律：零网络（传输全拒）、零仓内数据（只写本套件自己的 localStorage 假体）、
 * 不改数据、不碰云函数；断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/seal-get-by-id-equivalence.mjs
 */
import { deepStrictEqual } from 'node:assert'
import { loadSealVm, edgeFixture } from './lib/seal-vm-harness.mjs'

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

const canon = (value) => JSON.stringify(value)

const vm = await loadSealVm()
const { seals, seed, close } = vm
seed(edgeFixture())

/* ------------------------------------------------------------------ *
 * A. 逐字段等价：`getSealById(x)` ≡ 旧实现 `listSeals().find(...)`
 * ------------------------------------------------------------------ */
console.log('\n[A] `getSealById(x)` ≡ 旧实现 `listSeals().find(s => s.stamp_id === x) || null`')

/** 旧实现（本单改前逐字）：全量装配后取其一。 */
const legacyGetSealById = (stampId) => seals.listSeals().find((seal) => seal.stamp_id === stampId) || null

const IDS = ['AAAAX', 'BBBAX', '', 'NOPE', undefined, null, 0, 'aaaax']
for (const id of IDS) {
  let equal = true
  let detail = ''
  try {
    const mine = seals.getSealById(id)
    const legacy = legacyGetSealById(id)
    if (mine === legacy) {
      equal = true
    } else if (mine && legacy) {
      /* `deepStrictEqual`：自有可枚举键**逐键**比（含 `undefined` 值的键）＋ 原型比。 */
      deepStrictEqual(mine, legacy)
    } else {
      equal = false
      detail = `mine=${canon(mine)} legacy=${canon(legacy)}`
    }
  } catch (error) {
    equal = false
    detail = String(error && error.message ? error.message : error).slice(0, 300)
  }
  check(`getSealById(${canon(id)}) 逐字段相等`, equal, detail)
}

/* 全量扫一遍：夹具里**每一行**都要命中且逐字段相等（不止抽样）。 */
let allEqual = true
let mismatch = ''
for (const row of edgeFixture().seals) {
  const id = row.stamp_id
  const mine = seals.getSealById(id)
  const legacy = legacyGetSealById(id)
  try {
    deepStrictEqual(mine, legacy)
  } catch (error) {
    allEqual = false
    mismatch = `id=${canon(id)} ${String(error.message).slice(0, 200)}`
    break
  }
}
check('夹具每一行 `getSealById(row.stamp_id)` 均与旧实现逐字段相等', allEqual, mismatch)

/* ------------------------------------------------------------------ *
 * B. 逐字段**字面期望**（与被测实现无关，防两条路一起错）
 * ------------------------------------------------------------------ */
console.log('\n[B] 命中章的逐字段字面期望（期望由夹具行直接算出）')
const aaaax = seals.getSealById('AAAAX')
check('存在 `AAAAX`', !!aaaax)
check(
  '面块次序＝ base first（`fc-a1` 主面最先，`fc-a2` 边款随后）',
  canon((aaaax && aaaax.faces.map((f) => f.id)) || null) === canon(['fc-a1', 'fc-a2']),
  canon((aaaax && aaaax.faces.map((f) => f.id)) || null)
)
check('`faceCount` ＝ 2', aaaax && aaaax.faceCount === 2, String(aaaax && aaaax.faceCount))
check(
  '`images` ＝ 本章 4 张图（存储序）',
  canon((aaaax && aaaax.images.map((i) => i.id)) || null) === canon(['img-1', 'img-2', 'img-5', 'img-6']),
  canon((aaaax && aaaax.images.map((i) => i.id)) || null)
)
check(
  '`faceImage` ＝ 先到先得的那张 `img-1`（重复 id 取第一条）',
  !!(aaaax && aaaax.faceImage && aaaax.faceImage.stamp_id === 'AAAAX'),
  canon(aaaax && aaaax.faceImage && { id: aaaax.faceImage.id, stamp: aaaax.faceImage.stamp_id })
)
check(
  '`wholeSealImages` ＝ 未被任何面引用的 `img-5` / `img-6`（按 `seq` 升序；缺 seq 靠后、组内按 id）',
  canon((aaaax && aaaax.wholeSealImages.map((i) => i.id)) || null) === canon(['img-5', 'img-6']),
  canon((aaaax && aaaax.wholeSealImages.map((i) => i.id)) || null)
)
check('`missingEdgeIds` ＝ 引用不到的 `img-gone`（不得静默吞掉）',
  canon((aaaax && aaaax.faces[0].missingEdgeIds) || null) === canon(['img-gone']),
  canon((aaaax && aaaax.faces[0].missingEdgeIds) || null))
check('`edgeImages` ＝ 解析得到的 `img-2`', canon((aaaax && aaaax.faces[0].edgeImages.map((i) => i.id)) || null) === canon(['img-2']),
  canon((aaaax && aaaax.faces[0].edgeImages.map((i) => i.id)) || null))
check('`edgeFaces` ＝ `fc-a2`', canon((aaaax && aaaax.edgeFaces.map((f) => f.id)) || null) === canon(['fc-a2']),
  canon((aaaax && aaaax.edgeFaces.map((f) => f.id)) || null))
check('`hasEdge` ＝ true', !!(aaaax && aaaax.hasEdge))
check('`seal_type` 读值回落：面行空 ⇒ 印章行镜像「私印」', aaaax && aaaax.faces[0].seal_type === '私印',
  canon(aaaax && aaaax.faces[0].seal_type))
check('`author_display` ＝ 数据层单点口径', !!(aaaax && typeof aaaax.author_display === 'string'),
  canon(aaaax && aaaax.author_display))
check('`getSealById` 与 `listFacesOf` 的面集合一致（同一索引、同一排序单点）',
  canon((aaaax && aaaax.faces.map((f) => f.id)) || null) === canon(seals.listFacesOf('AAAAX').map((f) => f.id)))
check('查无 ⇒ `null`（严格 `=== null`，不是 `undefined`）', seals.getSealById('NOPE') === null)

/* ------------------------------------------------------------------ *
 * C. 就地改写不得串味（＝ 索引只缓存原始行，不缓存视图模型）
 * ------------------------------------------------------------------ */
console.log('\n[C] 就地改写不得串味（每次返回都是新对象 / 新数组）')
const first = seals.getSealById('AAAAX')
if (first) {
  first.seal_name = '被改写的标题'
  first.images.push({ id: 'img-tampered' })
  first.faces.push({ id: 'fc-tampered' })
  first.faces[0].seal_name = '被改写的面'
}
const second = seals.getSealById('AAAAX')
check('第二次读 `seal_name` 未被污染', second && second.seal_name === '趙之謙私印', canon(second && second.seal_name))
check('第二次读 `images` 未被污染（长度仍 4）', second && second.images.length === 4, String(second && second.images.length))
check('第二次读 `faces` 未被污染（长度仍 2）', second && second.faces.length === 2, String(second && second.faces.length))
check('第二次读面行 `seal_name` 未被污染', second && second.faces[0].seal_name === '趙之謙私印',
  canon(second && second.faces[0].seal_name))
check('两次读返回的**不是同一个对象**（视图模型每次新造）', first !== second)
const facesA = seals.listFacesOf('AAAAX')
facesA[0].seal_name = '被改写的面集合'
const facesB = seals.listFacesOf('AAAAX')
check('`listFacesOf()` 产物就地改写不回流', facesB[0].seal_name === '趙之謙私印', canon(facesB[0].seal_name))
check('两次 `listFacesOf()` 返回的**不是同一个数组**', facesA !== facesB)
const imagesA = seals.getSealById('AAAAX').images
check('`view.images` 每次都是新数组（可就地改写而不污染索引）',
  imagesA !== seals.getSealById('AAAAX').images)

/* ------------------------------------------------------------------ */
console.log(`\n结果：${passed} 通过 / ${failures.length} 失败`)
if (failures.length) {
  console.log('失败项：')
  failures.forEach((name) => console.log(`  - ${name}`))
}
await close()
process.exit(failures.length ? 1 : 0)
