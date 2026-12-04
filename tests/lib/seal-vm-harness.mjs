/**
 * 玺爱 · **印章视图模型（seals.js）套件共用底座**
 * ===================================================================
 * 与 `tests/seal-author-link.mjs` 同口径的离线环境：
 *   · 浏览器底座假体（localStorage / window / location）——被 import 的模块顶层会摸这些全局；
 *   · Vite SSR 真模块图（`server.ssrLoadModule`）⇒ 与页面**同一份**实现，不是正则扫源码；
 *   · **零真实网络**：传输缝全拒 ⇒ 水合落 `failed` 终态 ⇒ 读本机镜像；
 *   · 播种三步次序照抄（先起读 ⇒ 等落定 ⇒ 落定后再读一次落种子标记 ⇒ 才写假行），
 *     否则 `ensureSeed()` 会在假行之后把示范数据写回、把假行顶掉。
 *
 * 只写**本进程自己的** localStorage 假体：不碰仓内数据、不联网、不改云函数。
 */
process.env.XIAI_NO_REAL_CARD = '1'

import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

/* ------------------------------ 浏览器底座假体 ------------------------------ */
const memory = new Map()
const localStorageShim = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  clear: () => memory.clear(),
  key: (index) => Array.from(memory.keys())[index] ?? null,
  get length() {
    return memory.size
  }
}
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = localStorageShim
globalThis.localStorage = localStorageShim
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}
globalThis.window.location = globalThis.window.location || {
  origin: 'http://ssr.test',
  pathname: '/',
  search: '',
  href: 'http://ssr.test/'
}
globalThis.location = globalThis.window.location
process.on('unhandledRejection', () => {})

/**
 * 装载被测真源（Vite SSR 模块图）＋ 等水合落定。
 * @returns {Promise<{seals:object, db:object, storage:object, cloudbase:object,
 *   seed:(fixture:{seals:Array,faces:Array,images:Array})=>void, close:()=>Promise<void>}>}
 */
export async function loadSealVm() {
  const { createServer } = await import('vite')
  const server = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.js'),
    mode: 'production',
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    logLevel: 'error'
  })

  const { setCloudFunctionTransport } = await server.ssrLoadModule('/src/data/cloudbaseFn.js')
  const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
  const storage = await server.ssrLoadModule('/src/data/storage.js')
  const db = await server.ssrLoadModule('/src/data/db.js')
  const seals = await server.ssrLoadModule('/src/services/seals.js')

  setCloudFunctionTransport(async () => ({
    ok: false,
    reason: 'STORAGE_UNAVAILABLE',
    message: 'seal-vm 套件：本套不联网（全拒假体）'
  }))

  db.listSealRows() /* ① 起水合（`pending` ⇒ 读回 `[]`，不落种子） */
  const startedAt = Date.now()
  for (;;) {
    let state = 'pending'
    try {
      state = cloudbase.cloudBaseReadOf('seals').state
    } catch {
      state = 'failed'
    }
    if (state !== 'pending') break
    if (Date.now() - startedAt > 30000) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  db.listSealRows() /* ③ 落定后先落种子标记（`ensureSeed()` 幂等） */

  /** 落假行（`writeKey` 递增写入代数 ⇒ 读缓存与视图模型索引一并失效）。 */
  function seed(fixture) {
    storage.writeKey(storage.STORAGE_KEYS.seals, fixture.seals)
    storage.writeKey(storage.STORAGE_KEYS.faces, fixture.faces)
    storage.writeKey(storage.STORAGE_KEYS.images, fixture.images)
  }

  return { seals, db, storage, cloudbase, seed, close: () => server.close() }
}

/* -------------------------------- 夹具 -------------------------------- */

/**
 * **边角夹具**（确定性）：把「逐字不变」最容易漂的形态全塞进去 ——
 * 无 `stamp_id` / 空串编号 / 无归属面 / 重复影像 id（`find` 先到先得）/
 * `is_primary` 三形態 / 引用不到的图 / 缺 `seq` 的图 / 只有 `stamp_id` 没有 `sealId` 的旧行。
 */
export function edgeFixture() {
  const seals = [
    {
      stamp_id: 'AAAAX',
      seal_name: '趙之謙私印',
      dynasty: '清',
      seal_type: '私印',
      seal_style: '朱文',
      seal_class: '朱文',
      material: '',
      shape: '',
      author: '趙之謙'
    },
    { stamp_id: 'BBBAX', seal_name: '無面章', dynasty: '宋', seal_type: '', author: '' },
    { seal_name: '無編號', dynasty: '', author: '' },
    { stamp_id: '', seal_name: '空編號', dynasty: '明', author: '' }
  ]
  const faces = [
    {
      id: 'fc-a1',
      sealId: 'AAAAX',
      stamp_id: 'AAAAX',
      kind: 'FACE',
      face_no: 1,
      is_primary: true,
      face_image_id: 'img-1',
      edge_image_ids: ['img-2', 'img-gone'],
      material: '',
      seal_name: '趙之謙私印',
      dynasty: '',
      seal_type: '',
      face_style: '',
      seal_class: '',
      author: '',
      author_person_id: '',
      transcription: ''
    },
    {
      id: 'fc-a2',
      sealId: 'AAAAX',
      stamp_id: 'AAAAX',
      kind: 'EDGE',
      face_no: 2,
      is_primary: false,
      face_image_id: null,
      edge_image_ids: [],
      material: '石',
      seal_name: '邊款',
      dynasty: '清',
      seal_type: '閒章',
      face_style: '白文',
      seal_class: '白文',
      author: '某甲',
      author_person_id: '',
      transcription: '邊款釋文'
    },
    {
      id: 'fc-b1',
      stamp_id: 'BBBAX',
      kind: 'FACE',
      face_no: 1,
      face_image_id: 'img-1',
      edge_image_ids: [],
      material: '',
      seal_name: '無面章',
      dynasty: '宋',
      seal_type: '姓名印',
      face_style: '',
      seal_class: '',
      author: '',
      author_person_id: '',
      transcription: ''
    },
    {
      id: 'fc-orphan',
      kind: 'FACE',
      is_primary: 1,
      face_image_id: 'img-3',
      edge_image_ids: ['img-4'],
      material: '',
      seal_name: '孤兒面',
      dynasty: '',
      seal_type: '',
      face_style: '',
      seal_class: '',
      author: '',
      author_person_id: '',
      transcription: ''
    },
    {
      id: 'fc-c1',
      sealId: '',
      stamp_id: '',
      kind: 'FACE',
      is_primary: 'true',
      face_image_id: 'img-1',
      edge_image_ids: [],
      material: '',
      seal_name: '空編號',
      dynasty: '明',
      seal_type: '',
      face_style: '',
      seal_class: '',
      author: '',
      author_person_id: '',
      transcription: ''
    }
  ]
  const images = [
    { id: 'img-1', stamp_id: 'AAAAX', seq: 2, kind: 'FACE', marked: true },
    { id: 'img-1', stamp_id: 'BBBAX', seq: 9, kind: 'FACE', marked: true }, /* 重复 id ⇒ 先到先得 */
    { id: 'img-2', stamp_id: 'AAAAX', seq: 1, kind: 'EDGE', marked: true },
    { id: 'img-3', stamp_id: '', seq: 3, kind: 'FACE', marked: true },
    { id: 'img-4', seq: 4, kind: 'FACE', marked: true }, /* 无 `stamp_id`（undefined） */
    { id: 'img-5', stamp_id: 'AAAAX', seq: 'x', kind: 'FACE', marked: true },
    { id: 'img-6', stamp_id: 'AAAAX', kind: 'FACE', marked: true }
  ]
  return { seals, faces, images }
}

/**
 * **规模夹具**（确定性 LCG）：按真实比例 6,034 章 : 15,383 面 : 15,445 图 派生，
 * 字段形态覆盖 `listSeals` 的全部聚合分支（朝代 / 内容 / 风格 / 大类 / 作者空值…）。
 * @param {number} nSeals 印章数
 */
export function scaleFixture(nSeals) {
  const nFaces = Math.round((nSeals * 15383) / 6034)
  const nImages = Math.round((nSeals * 15445) / 6034)
  const DYNASTIES = ['秦', '汉', '魏晋', '唐', '宋', '元', '明', '清', '民国', '']
  const SEAL_TYPES = ['私印', '姓名印', '闲章', '藏书印', '']
  const STYLES = ['朱文', '白文', '']
  const seals = []
  const faces = []
  const images = []
  for (let i = 0; i < nSeals; i += 1) {
    const stamp = `S${String(i).padStart(5, '0')}`
    seals.push({
      sealGroupId: `g-${stamp}`,
      stamp_id: stamp,
      seal_name: `印文${i}`,
      transcription: i % 7 === 0 ? '' : `釋文${i}`,
      dynasty: DYNASTIES[i % DYNASTIES.length],
      seal_type: SEAL_TYPES[i % SEAL_TYPES.length],
      seal_style: STYLES[i % STYLES.length],
      seal_class: i % 5 === 0 ? '白文' : '朱文',
      material: i % 3 === 0 ? '石' : '',
      shape: i % 4 === 0 ? '方' : '',
      author: i % 11 === 0 ? '' : `作者${i % 50}`,
      asset_kind: 'SEAL',
      review_status: 'APPROVED',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    })
  }
  for (let i = 0; i < nFaces; i += 1) {
    const stamp = `S${String(i % nSeals).padStart(5, '0')}`
    const kind = i % 5 === 0 ? 'EDGE' : 'FACE'
    const faceNo = Math.floor(i / nSeals) + 1
    faces.push({
      id: `fc-${i}`,
      sealId: stamp,
      stamp_id: stamp,
      kind,
      face_no: faceNo,
      is_primary: kind === 'FACE' && faceNo === 1 ? true : i % 3 === 0 ? 'true' : false,
      face_image_id: `img-${i % nImages}`,
      edge_image_ids: i % 4 === 0 ? [`img-${(i + 1) % nImages}`] : i % 9 === 0 ? ['img-missing'] : [],
      material: i % 3 === 0 ? '石' : '',
      seal_name: `印文${i % nSeals}`,
      dynasty: DYNASTIES[i % DYNASTIES.length],
      seal_type: SEAL_TYPES[i % SEAL_TYPES.length],
      face_style: STYLES[i % STYLES.length],
      seal_class: i % 5 === 0 ? '白文' : '朱文',
      author: i % 11 === 0 ? '' : `作者${i % 50}`,
      author_person_id: i % 13 === 0 ? `100000${String(i % 900).padStart(3, '0')}` : '',
      transcription: '',
      source: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    })
  }
  for (let i = 0; i < nImages; i += 1) {
    images.push({
      id: `img-${i}`,
      stamp_id: `S${String(i % nSeals).padStart(5, '0')}`,
      seq: (i % 7) + 1,
      kind: 'FACE',
      /* `imageMarkedOf` 只认 `row.marked === true` —— 夹具不标则影像被视图准入门裁掉。 */
      marked: true,
      width: 640,
      height: 640,
      sha256: `sha-${i}`,
      storage_key: `k/${i}`,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    })
  }
  return { seals, faces, images }
}

/**
 * **元素访问量探针**：临时把数组的「扫描型」方法包一层，把**被扫数组长度**累加。
 * 每印一次全量 `filter` / `find`（＝ O(章 × 面 / 图)）会立刻放大到千万上亿，
 * 而线性装配只与「章 + 面 + 图」总量同阶 —— 这就是「装配次数不随印章数平方增长」的可机判尺子。
 * 探针**只在 `fn()` 执行期间**生效，`finally` 里逐个还原（不留全局改动）。
 *
 * @param {Function} fn 被测调用
 * @returns {{value:*, visits:number, calls:number, ms:number}} `visits` ＝ 被扫描元素总数
 */
export function withVisitCounter(fn) {
  const NAMES = ['filter', 'find', 'map', 'forEach', 'reduce', 'some', 'every', 'findIndex', 'reduceRight']
  const originals = {}
  let visits = 0
  let calls = 0
  for (const name of NAMES) {
    originals[name] = Array.prototype[name]
    Array.prototype[name] = function patched(...args) {
      visits += this.length
      calls += 1
      return originals[name].apply(this, args)
    }
  }
  const started = process.hrtime.bigint()
  try {
    const value = fn()
    const ended = process.hrtime.bigint()
    return { value, visits, calls, ms: Number(ended - started) / 1e6 }
  } finally {
    for (const name of NAMES) Array.prototype[name] = originals[name]
  }
}
