/**
 * 玺爱 · **首页印章卡片作者＝通称 `renowned_name` 优先** 离线回归（套件）
 * ============================================================================
 * 为什么单独立档：本单把「作者显示名」的取值链在**唯一单点**里加了一层**通称优先**
 * （`data/db.js::preferredPersonName`：`renowned_name` trim 非空 ⇒ 用它，否则回落
 * `personDisplayName`），而**名录页 / 详情页 h1 的显示名不走这条链**（仍走
 * `personDisplayName`，本单一字未改）⇒ 必须有正 / 负对照同时固化，证明「只改了作者取值链、
 * 没污染全局显示名」。
 *
 * 断言（六组，逐条可机械判负）：
 *   R1 **通称优先**：面行的印人索引行带 `renowned_name:'陳巨來'`（现名 `陳斝`）⇒
 *      `resolveAuthorName({author_card_id:'100000073'})` ＝ `陳巨來`；
 *      **负对照** `personDisplayName(indexRow)` 仍 ＝ `陳斝`（现名一字未改）。
 *   R2 **空值 / 缺键回落 `personDisplayName`**：`renowned_name:''` ⇒ 现名 `吳讓之`；
 *      键整个缺失 ⇒ 现名 `趙叔孺`（两形状同判、不抛错）。
 *   R3 **两者皆无 ⇒ 旧 `author` 文本**（索引未命中 ＋ 本地行未命中）；
 *      **皆空 ⇒「佚名」**（含 `row === null`，永不回空串）。
 *   R4 **本地行腿（两腿同改）**：本地 `xiai_persons` 行带 `renowned_name` ⇒ 第二级也取通称；
 *      同一条行去掉该键 ⇒ 回落现名（证明第二级不是漏改）。
 *   R5 **作者编号读面不受影响**：`resolveAuthorPersonCode` 取的是**编号**不是名字 ——
 *      通称在场 / 不在场，返回的 `code` 逐字不变。
 *   C  **组件层（卡片作者胶囊）**：真编译 `SealCard.vue` 真渲染，读
 *      `.seal-card__tag--author` 的 `textContent` —— 通称卡 `陳巨來` / 空串回落 `吳讓之` /
 *      缺键回落 `趙叔孺` / 旧文本 `舊作者甲` / 皆空 `佚名`；并静态确认该胶囊绑的正是
 *      `corrections.resolveAuthorDisplayName`（**全站作者显示名单点**，视图里零第二套）。
 *
 * 为什么组件层直接渲染 `SealCard` 而不是整页 `SquareView`：首帧渲染发生在 `setup()` 同步段内，
 * 而列表是 `await listSealCardPage(...)` 之后才填进 `cards` ⇒ SSR 首帧**恒为载入态**（探针实测
 * `author tags = 0`），任何「整页读胶囊」的离线断言都只能读到载入态 ⇒ 假红 / 假绿。胶囊元素本身
 * 由 `SealCard` 恒定渲染（`<span class="seal-card__tag seal-card__tag--author">`），本套件直接对
 * **那个元素**断言；线上真数据读数由 preview 实测管（`qa-recheck/`）。
 *
 * 纪律：不改数据（写入只落本套件自己的 localStorage 假体）、零真实网络（云函数走注入缝）、
 * 不碰云函数、不 commit；断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/square-card-author-renowned.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* ---------------------------------------------------------------------------
 * 0. 浏览器底座假体（被 import 的模块在顶层会摸这些全局）
 * ------------------------------------------------------------------------- */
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
const asyncNoise = []
process.on('unhandledRejection', (error) => {
  asyncNoise.push(String((error && error.message) || error))
})

/* ---------------------------------------------------------------------------
 * 1. 断言与读数
 * ------------------------------------------------------------------------- */
let passed = 0
const failures = []
const readings = []

function check(label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`)
    return
  }
  failures.push(label)
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
}
function section(title) {
  console.log(`\n${title}`)
}

/* ---------------------------------------------------------------------------
 * 2. 被测真源（Vite SSR 模块图 ⇒ 与页面**同一份**实现）
 * ------------------------------------------------------------------------- */
const { createServer } = await import('vite')
const server = await createServer({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.js'),
  /* `mode: 'production'` ⇒ 读仓内已提交的 `.env.production`（云开关在场 ⇒ 注入假体可达）。 */
  mode: 'production',
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  logLevel: 'error'
})

const { setCloudFunctionTransport } = await server.ssrLoadModule('/src/data/cloudbaseFn.js')
const personCards = await server.ssrLoadModule('/src/services/personCards.js')
const personsMod = await server.ssrLoadModule('/src/services/persons.js')
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
/* **本机镜像写口**：写名册行必须经 `storage.writeKey`（它会递增**写入代数**）——
   直接改 localStorage 假体不递增代数 ⇒ `db.js::readCollection` 的读缓存不失效。 */
const storage = await server.ssrLoadModule('/src/data/storage.js')
const db = await server.ssrLoadModule('/src/data/db.js')
const { default: SealCard } = await server.ssrLoadModule('/src/components/SealCard.vue')

const { createSSRApp, h } = await import('vue')
const { createRouter, createMemoryHistory } = await import('vue-router')
const { renderToString } = await import('vue/server-renderer')

/* ---------------------------------------------------------------------------
 * 3. 夹具
 * ------------------------------------------------------------------------- */
/** CARD 索引行三张：① 有通称（现名 ≠ 通称 ⇒ 有鉴别力）；② 通称空串；③ 无该键。 */
const INDEX_ROWS = [
  {
    person_id: '100000073',
    name: '陳斝',
    family_name_cht: '陳',
    given_name_cht: '斝',
    courtesy_name: '',
    art_name: '',
    renowned_name: '陳巨來'
  },
  {
    person_id: '100000074',
    name: '吳讓之',
    family_name_cht: '吳',
    given_name_cht: '讓之',
    courtesy_name: '',
    art_name: '',
    renowned_name: ''
  },
  /* 键**整个缺失**（与空串两种缺值形状都要回落）。 */
  { person_id: '100000075', name: '趙叔孺', family_name_cht: '趙', given_name_cht: '叔孺' }
]

/** 16 键卡片行（键面 = `sealCards.SEAL_CARD_ROW_KEYS`；末两键是作者指针）。 */
function cardRow(patch) {
  return {
    stamp_id: 'SLRA',
    seal_name: '甲印',
    dynasty: '清',
    category: '元朱文',
    primary_face_id: 'f1',
    face_count: 1,
    edge_count: 0,
    image_id: '',
    image_sha256: '',
    image_mime: '',
    width: 0,
    height: 0,
    thumb_key: '',
    display_key: '',
    author_person_id: '',
    author_card_id: '',
    ...patch
  }
}

/** 卡片行四张（①通称 / ②空串 / ②缺键 / ④皆空 ⇒ 佚名）。 */
const CARD_ROWS = [
  cardRow({ stamp_id: 'SLRA', seal_name: '甲印', author_card_id: '100000073' }),
  cardRow({ stamp_id: 'SLRB', seal_name: '乙印', author_card_id: '100000074' }),
  cardRow({ stamp_id: 'SLRC', seal_name: '丙印', author_card_id: '100000075' }),
  cardRow({ stamp_id: 'SLRD', seal_name: '丁印' })
]

/** 本机名册行（**本地行腿**用；索引里没有这个人 ⇒ 必然走 `personById` 那一腿）。 */
const LOCAL_PERSON_WITH = {
  id: 'PR000000901',
  code: 'PR000000901',
  card_id: '',
  family_name: '現',
  given_name: '名',
  renowned_name: '通稱甲'
}
const LOCAL_PERSON_WITHOUT = {
  id: 'PR000000901',
  code: 'PR000000901',
  card_id: '',
  family_name: '現',
  given_name: '名'
}

/** 注入假体：`listPersonCards` ⇒ 索引行；`listSealCards` ⇒ 卡片行；其余 ⇒ 结构化拒绝。 */
function injectTransport() {
  setCloudFunctionTransport(async (name, data) => {
    if (data && data.op === 'listPersonCards') {
      return { ok: true, result: { ok: true, rows: INDEX_ROWS, generated_at: 'ssr-test' } }
    }
    if (data && data.op === 'listSealCards') {
      return { ok: true, result: { ok: true, rows: CARD_ROWS, next_cursor: '', has_more: false, total: CARD_ROWS.length } }
    }
    return { ok: false, reason: 'NOT_FOUND', message: 'ssr-test: op 不在假体面内' }
  })
}

/* ---------------------------------------------------------------------------
 * 4. 渲染器（卡片胶囊：真编译 `SealCard.vue` 真渲染）
 * ------------------------------------------------------------------------- */
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: { render: () => null } },
    { path: '/seal/:id', name: 'seal-detail', component: { render: () => null } },
    { path: '/persons', name: 'persons', component: { render: () => null } },
    { path: '/persons/:code', name: 'person-detail', component: { render: () => null } },
    { path: '/login', name: 'login', component: { render: () => null } },
    { path: '/:pathMatch(.*)*', name: 'not-found', redirect: { name: 'square' } }
  ]
})

/** 渲染一张卡，取作者胶囊 `textContent`（**探钢单点**：C 组全走它）。
 *  SSR 应用**不 mount** ⇒ 不调 `app.unmount()`（会打 `Cannot unmount` 警告）。 */
async function authorCapsuleOf(row) {
  const app = createSSRApp({ render: () => h(SealCard, { seal: row }) })
  app.use(router)
  const html = await renderToString(app)
  const hits = [...html.matchAll(/seal-card__tag--author[^>]*>([^<]*)</g)].map((m) => m[1].trim())
  return { html, count: hits.length, text: hits.length > 0 ? hits[0] : null }
}

/** 读取面离开 `pending`（否则名册恒空集 ⇒ 本地行腿读不到行）。 */
async function waitForRosterSource(timeoutMs = 30000) {
  personsMod.listPersons() /* 真读一次 ⇒ 同步把水合拉起来 */
  const started = Date.now()
  for (;;) {
    let state = 'pending'
    try {
      state = cloudbase.cloudBaseReadOf('persons').state
    } catch (error) {
      state = 'failed'
    }
    if (state !== 'pending') return state
    if (Date.now() - started > timeoutMs) return state
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/* ---------------------------------------------------------------------------
 * 5. 断言
 * ------------------------------------------------------------------------- */
try {
  console.log('\n[0] 被测面装载')
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', cloudbase.cloudBaseConfigured() === true)
  const rosterState = await waitForRosterSource()
  check('名册读取面离开 pending', rosterState !== 'pending', `state=${rosterState}`)
  injectTransport()
  const loaded = await personCards.loadPersonIndex({ force: true })
  check(
    '人物索引载入成功（注入 3 行：通称 / 空串 / 缺键）',
    loaded && loaded.ok === true && personCards.personIndexReady() === true,
    JSON.stringify(loaded)
  )

  /* ---------------- R1 · 通称优先 ＋ 负对照（现名一字未改） ---------------- */
  section('[R1] 通称优先：索引行带 renowned_name ⇒ 作者取通称；personDisplayName 仍返现名')
  const indexRow = personCards.indexRowOfPrId('100000073')
  check('索引行在场且带 `renowned_name` 键', !!indexRow && indexRow.renowned_name === '陳巨來', JSON.stringify(indexRow && { person_id: indexRow.person_id, name: indexRow.name, renowned_name: indexRow.renowned_name }))
  const r1Author = db.resolveAuthorName({ author_card_id: '100000073', author_person_id: '', author: '' })
  check('R1 `resolveAuthorName` ＝ 通称 `陳巨來`', r1Author === '陳巨來', `实际=${r1Author}`)
  const r1Display = db.personDisplayName(indexRow)
  check('R1 负对照：`personDisplayName(indexRow)` 仍 ＝ 现名 `陳斝`（全局显示名未被污染）', r1Display === '陳斝', `实际=${r1Display}`)
  const r1Preferred = db.preferredPersonName(indexRow)
  check('R1 `preferredPersonName` 单点同值（通称优先）', r1Preferred === '陳巨來', `实际=${r1Preferred}`)

  /* ---------------- R2 · 空串 / 缺键回落 ---------------- */
  section('[R2] 通称空串 / 键缺失 ⇒ 回落 personDisplayName（现名）')
  const r2Empty = db.resolveAuthorName({ author_card_id: '100000074', author_person_id: '', author: '' })
  check('R2a `renowned_name:""` ⇒ 现名 `吳讓之`', r2Empty === '吳讓之', `实际=${r2Empty}`)
  const r2Missing = db.resolveAuthorName({ author_card_id: '100000075', author_person_id: '', author: '' })
  check('R2b 键缺失 ⇒ 现名 `趙叔孺`（不抛错）', r2Missing === '趙叔孺', `实际=${r2Missing}`)
  check(
    'R2c 两种缺值形状下 `personDisplayName` 与回落值逐字相同（回落真来自现名链）',
    db.personDisplayName(personCards.indexRowOfPrId('100000074')) === r2Empty &&
      db.personDisplayName(personCards.indexRowOfPrId('100000075')) === r2Missing,
    `空串腿=${r2Empty} 缺键腿=${r2Missing}`
  )

  /* ---------------- R3 · 两者皆无 ⇒ 旧 author 文本 ⇒ 皆空 ⇒ 佚名 ---------------- */
  section('[R3] 索引未命中 ＋ 本地行未命中 ⇒ 旧 `author` 文本；皆空 ⇒「佚名」')
  storage.writeKey('persons', [])
  const r3Legacy = db.resolveAuthorName({ author_card_id: '999999999', author_person_id: 'PR000000999', author: '舊作者甲' })
  check('R3a 两腿皆未命中 ⇒ 旧 `author` 文本 `舊作者甲`', r3Legacy === '舊作者甲', `实际=${r3Legacy}`)
  const r3Empty = db.resolveAuthorName({ author_card_id: '', author_person_id: '', author: '' })
  check('R3b 皆空 ⇒「佚名」', r3Empty === '佚名', `实际=${r3Empty}`)
  const r3Null = db.resolveAuthorName(null)
  check('R3c `row === null` ⇒「佚名」（永不回空串、不抛错）', r3Null === '佚名', `实际=${r3Null}`)

  /* ---------------- R4 · 本地行腿（两腿同改） ---------------- */
  section('[R4] 本地行腿：xiai_persons 行带 renowned_name ⇒ 第二级也取通称；去键 ⇒ 回落现名')
  storage.writeKey('persons', [LOCAL_PERSON_WITH])
  const r4With = db.resolveAuthorName({ author_card_id: '', author_person_id: 'PR000000901', author: '' })
  check('R4a 本地行带 `renowned_name:"通稱甲"` ⇒ `通稱甲`（第二级不是漏改）', r4With === '通稱甲', `实际=${r4With}`)
  storage.writeKey('persons', [LOCAL_PERSON_WITHOUT])
  const r4Without = db.resolveAuthorName({ author_card_id: '', author_person_id: 'PR000000901', author: '' })
  check('R4b 同一行去键 ⇒ 回落现名 `現名`', r4Without === '現名', `实际=${r4Without}`)

  /* ---------------- R5 · 作者编号读面不受影响 ---------------- */
  section('[R5] resolveAuthorPersonCode 取编号不取名：通称在场 / 不在场，code 逐字不变')
  storage.writeKey('persons', [LOCAL_PERSON_WITH])
  const r5Code = db.resolveAuthorPersonCode({ author_card_id: '', author_person_id: 'PR000000901' })
  check('R5a 通称在场 ⇒ `code` 仍 `PR000000901`（不是通称、不是现名）', r5Code === 'PR000000901', `实际=${r5Code}`)
  storage.writeKey('persons', [LOCAL_PERSON_WITHOUT])
  const r5CodeNoKey = db.resolveAuthorPersonCode({ author_card_id: '', author_person_id: 'PR000000901' })
  check('R5b 去键 ⇒ `code` 逐字相同（编号读面零变化）', r5CodeNoKey === r5Code, `实际=${r5CodeNoKey}`)
  const r5IndexOnly = db.resolveAuthorPersonCode({ author_card_id: '100000073', author_person_id: '' })
  check('R5c 索引行只有九位 `person_id`、无 `code` ⇒ `""`（不自拼、不编造）', r5IndexOnly === '', `实际=${JSON.stringify(r5IndexOnly)}`)
  storage.writeKey('persons', [])

  /* ---------------- C · 组件层：卡片作者胶囊 ---------------- */
  section('[C] 卡片作者胶囊（真编译 SealCard.vue 真渲染，读 .seal-card__tag--author）')
  const capsuleSource = await server.ssrLoadModule('/src/components/SealCard.vue?raw').catch(() => null)
  const capsuleOk =
    !!capsuleSource &&
    /seal-card__tag--author/.test(capsuleSource.default || '') &&
    /resolveAuthorDisplayName/.test(capsuleSource.default || '')
  check(
    'C0 静态面：胶囊 class 在场且绑 `corrections.resolveAuthorDisplayName`（全站作者显示名单点）',
    capsuleOk
  )

  const capsuleCases = [
    { row: CARD_ROWS[0], expect: '陳巨來', label: 'C1 通称卡（索引行带 renowned_name＝陳巨來、现名 陳斝）' },
    { row: CARD_ROWS[1], expect: '吳讓之', label: 'C2 通称空串 ⇒ 回落现名' },
    { row: CARD_ROWS[2], expect: '趙叔孺', label: 'C3 通称键缺失 ⇒ 回落现名' },
    { row: CARD_ROWS[3], expect: '佚名', label: 'C4 两键皆空 ⇒「佚名」' },
    {
      row: cardRow({ stamp_id: 'SLRE', seal_name: '戊印', author: '舊作者甲' }),
      expect: '舊作者甲',
      label: 'C5 指针皆空 ＋ 旧 `author` 文本 ⇒ 旧文本（详情同形行）'
    }
  ]
  for (const item of capsuleCases) {
    const out = await authorCapsuleOf(item.row)
    readings.push(`[${item.row.stamp_id}] 胶囊 => count=${out.count} text=${JSON.stringify(out.text)}`)
    check(`${item.label} ⇒ 胶囊 textContent ＝ \`${item.expect}\``, out.count === 1 && out.text === item.expect, `count=${out.count} text=${JSON.stringify(out.text)}`)
  }
  /* 负对照（变异）：把胶囊 class 合成改名 ⇒ 探针必须读不到（证明上面读的真是那个元素）。 */
  const mutantHtml = (await authorCapsuleOf(CARD_ROWS[0])).html.split('seal-card__tag--author').join('seal-card__tag--hack')
  const mutantHits = (mutantHtml.match(/seal-card__tag--author[^>]*>([^<]*)</g) || []).length
  check('C6 负对照（变异）：胶囊 class 改名后探针读 0 ⇒ 探针能报红', mutantHits === 0, `count=${mutantHits}`)
} catch (error) {
  failures.push('套件执行异常')
  console.log(`  ✗ 套件执行异常 — ${error && error.stack ? error.stack : error}`)
} finally {
  await server.close()
}

console.log('\n---------------- 读数 ----------------')
for (const line of readings) console.log('  ' + line)
if (asyncNoise.length > 0) console.log(`  (旁路未 await 的水合/分页拒绝 ${asyncNoise.length} 条，不参与判定)`)
console.log(`\n通过 ${passed} / 失败 ${failures.length}`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const item of failures) console.log('  - ' + item)
}
process.exit(failures.length > 0 ? 1 : 0)
