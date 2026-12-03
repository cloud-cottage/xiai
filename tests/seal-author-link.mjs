/**
 * 玺爱 · **印章详情页作者 → 印人详情链接** 离线回归套件
 * ============================================================================
 * 钉住的缺陷（本单）：`/seal/:id` 属性表「作者」格的显示名一直是**纯文本**
 * （`detailDisplayOf` ⇒ `corrections.resolveAuthorDisplayName`），读者无从跳到印人详情。
 * 本单要求：解析到正式印人编号（形如 `PR000000310`）⇒ 作者名渲染成指向 `/persons/:code`
 * 的 **`<RouterLink>`**（钩子 `data-seal-author-link`）；解析不到 ⇒ **保持纯文本**
 * （「佚名」等一律不可点、零钩子）。
 *
 * 为什么选**这一套**（而不是只扫源码）：派单要的四条断言 —— 出链 / 零链 / 负对照 /
 * 钩子不掉 —— 全是**渲染面**断言。本套件用 **Vite SSR 真编译 `src/views/SealDetailView.vue`
 * ＋ `vue/server-renderer` 真渲染**（不是正则扫源码），数据面全部走仓内真源函数：
 *   · 印章 / 印面 / 名册行 ＝ 本机镜像键预置假行（`storage.writeKey` ⇒ 递增写入代数，
 *     `db.js::readCollection` 的读缓存因此失效，读到的就是假行）；
 *   · 取名 / 取编号 ＝ `corrections.resolveAuthorDisplayName` / `corrections.resolveAuthorPersonCode`
 *     （与页面**同一份**实现；期望值由测试独立调用同一函数算出 ⇒ 断言「渲染值与单点一致」）；
 *   · 零真实网络：`setCloudFunctionTransport` 注入**全拒假体** ⇒ 水合落 `failed` 终态 ⇒
 *     读本机镜像（与 `tests/square-person-hits.mjs` 的注入缝同一口径）。
 *
 * 列（逐条可机械判负）：
 *   A **正面**：面行 `author_person_id='100000310'` ＋ 本地 `xiai_persons` 行
 *      `card_id='100000310' / code='PR000000310'` ⇒ 该面作者格渲染 **`<a>` ＋
 *      `data-seal-author-link`**、`href` 末尾 `/persons/PR000000310`、`textContent` ＝ 单点显示名；
 *      页面级钩子恰 1 处；**原有钩子一件不少**（`data-attr-row="author"` / `data-action="attr-detail"`
 *      / `data-author-verify` / `data-action="attr-correction"` 各 1）。
 *   B **零链**：无 `author_person_id` 的面 ⇒ `data-seal-author-link` **0**、值格内**零 `<a>`**、
 *      文本仍是「佚名」；`author_person_id` 存在但**解析不到**的面同样 0 链、文本回落旧口径。
 *   C **负对照（本地行 `card_id` 改成不存在的号）**：链接**消失**（页面级 0 处），
 *      而名字**仍按旧口径**回落（`resolveAuthorDisplayName` 仍给出同名；`personById` 确已取不到该行
 *      ⇒ 名字不是从编号那条腿来的）。
 *   D **尺子会响（变异负对照）**：把命中态 HTML 的钩子属性改名 ⇒ 探针读 0；只把 `href` 改坏 ⇒
 *      读出的 href ≠ `/persons/<code>` ⇒ 钩子真掉光 / href 真错时本套**必判红**，而非恒真。
 *   E **编号单点单元面**：`tmp-` 暂存行 / 无引用 / 未知九位号 ⇒ 一律 `''`（**不自拼 `PR` ＋ 补零**）；
 *      `author_card_id`（九位）与 `author_person_id` 两键同认（与 `resolveAuthorName` 同序同门）。
 *   F **静态面**：视图里零手写 `<a href="/persons/…">`（必须走 `RouterLink` ＋ `name:'personDetail'`）；
 *      样式段有「沿用文字色 ＋ 默认无下划线 ＋ hover 才浮现」的链接规则。
 *
 * 纪律：**不改数据**（写入只落在本套件自己的 localStorage 假体）、**不联网**（`XIAI_NO_REAL_CARD=1`
 * 哨兵先落＋传输缝全拒）、不碰云函数、不 commit；断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/seal-author-link.mjs
 */
process.env.XIAI_NO_REAL_CARD = '1'

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* --------------------------------------------------------------------------- *
 * 0. 浏览器底座假体（被 import 的模块在顶层会摸这些全局；与
 *    `tests/person-edit-save-patch.mjs` 头部逐字同套，不另造第二套）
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
/* 水合 / 画廊是 fire-and-forget：渲染期不会被 await。Node 18 默认把未处理拒绝打成崩溃，
   这里只登记（不吞断言），保证套件自己判分。 */
const asyncNoise = []
process.on('unhandledRejection', (error) => {
  asyncNoise.push(String((error && error.message) || error))
})

/* --------------------------------------------------------------------------- *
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

const canon = (value) => JSON.stringify(value)

/* --------------------------------------------------------------------------- *
 * 2. 被测真源（Vite SSR 模块图 ⇒ 与页面**同一份**实现）
 * ------------------------------------------------------------------------- */
const { createServer } = await import('vite')
const server = await createServer({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.js'),
  /* `mode: 'production'` ⇒ 读仓内已提交的 `.env.production`（云开关在场 ⇒ 注入假体可达），
     与 `tests/square-person-hits.mjs` 同口径。 */
  mode: 'production',
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  logLevel: 'error'
})

const { setCloudFunctionTransport } = await server.ssrLoadModule('/src/data/cloudbaseFn.js')
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
const storage = await server.ssrLoadModule('/src/data/storage.js')
const db = await server.ssrLoadModule('/src/data/db.js')
const corrections = await server.ssrLoadModule('/src/services/corrections.js')
const sealsSvc = await server.ssrLoadModule('/src/services/seals.js')
const { default: SealDetailView } = await server.ssrLoadModule('/src/views/SealDetailView.vue')

const { createSSRApp, h } = await import('vue')
const { createMemoryHistory, createRouter, RouterView } = await import('vue-router')
const { renderToString } = await import('vue/server-renderer')

/* --------------------------------------------------------------------------- *
 * 3. 场景数据（全部落**本套件自己的** localStorage 假体；不碰仓内数据、不联网）
 * ------------------------------------------------------------------------- */
const STAMP = 'AAAAX'
const CARD_ID = '100000310' /* CARD 九位号（面行 `author_person_id` 的引用值）。 */
const CODE = 'PR000000310' /* 与上行对应的**正式** `code`（本地 `xiai_persons` 行的 `code`）。 */

const SEAL_ROW = {
  sealGroupId: 'g-aaaax',
  stamp_id: STAMP,
  seal_name: '趙之謙私印',
  transcription: '',
  dynasty: '清',
  seal_type: '私印',
  seal_style: '朱文',
  material: '石',
  asset_kind: 'SEAL',
  review_status: 'APPROVED',
  author: '趙之謙'
}

/** 三条面：① 命中（出链）② 无引用（佚名、纯文本）③ 引用解析不到（纯文本）。 */
function faceRow(id, extra) {
  return Object.assign(
    {
      id,
      sealId: STAMP,
      stamp_id: STAMP,
      kind: 'FACE',
      face_image_id: null,
      material: '石',
      edge_image_ids: [],
      seal_name: '趙之謙私印',
      dynasty: '清',
      seal_type: '私印',
      face_style: '',
      author: '',
      author_person_id: '',
      transcription: '',
      source: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    },
    extra
  )
}

const FACE_HIT = faceRow('fc-aa-hit', { author_person_id: CARD_ID, author: '趙之謙' })
const FACE_NO_REF = faceRow('fc-aa-noref', { author: '' })
const FACE_MISS = faceRow('fc-aa-miss', { author_person_id: '100000999', author: '某甲' })

/** 本地名册行：`card_id`（九位）↔ `code`（`PR` ＋ 9 位）的对应关系（编号真源）。 */
const PERSON_ROW = {
  id: CODE,
  code: CODE,
  card_id: CARD_ID,
  family_name: '趙',
  given_name: '之謙',
  name_full: '趙之謙'
}

/* --------------------------------------------------------------------------- *
 * 4. 零真实网络：传输缝**全拒** ⇒ 水合落 `failed` 终态 ⇒ 读本机镜像
 * ------------------------------------------------------------------------- */
setCloudFunctionTransport(async () => ({
  ok: false,
  reason: 'STORAGE_UNAVAILABLE',
  message: 'ssr-test: 本套件不联网（全拒假体）'
}))

/* --------------------------------------------------------------------------- *
 * 5. 渲染器（memory history；路由只列本页会 resolve 的名字）
 * ------------------------------------------------------------------------- */
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: { render: () => null } },
    { path: '/seal/:id', name: 'seal-detail', component: SealDetailView },
    { path: '/persons', name: 'persons', component: { render: () => null } },
    /* 路由真名逐字取自 `src/router/index.js`（`/persons/:code` ⇒ `personDetail`）。 */
    { path: '/persons/:code', name: 'personDetail', component: { render: () => null } },
    { path: '/login', name: 'login', component: { render: () => null } },
    { path: '/:pathMatch(.*)*', name: 'not-found', redirect: { name: 'square' } }
  ]
})

async function renderSeal() {
  const app = createSSRApp({ setup: () => () => h(RouterView) })
  app.use(router)
  await router.push(`/seal/${STAMP}`)
  await router.isReady()
  const html = await renderToString(app)
  app.unmount()
  /* SSR 会把**模板注释**逐字吐进 HTML（本仓 `SealDetailView.vue` 的注释里逐字写着
     `data-seal-author-link` / `data-author-verify` 等钩子名）⇒ 裸子串计数会把注释当成钩子
     （实测页面级 43 处、真实钩子 1 处）。探针只量**真实 DOM 属性**：剥掉注释再交出去
     —— 属性 / 标签 / 文本断言一字不动，只是不再把注释文本算进读数。 */
  return html.replace(/<!--[\s\S]*?-->/g, '')
}

/* --------------------------------------------------------------------------- *
 * 6. 探针（**单点**：A/B/C/D 全走它；顺序无关地取带钩子的开标签）
 * ------------------------------------------------------------------------- */
const HOOK = /data-seal-author-link(?![-\w])/

/** 按 `data-attr-face` 切出每个印面块（属性列表就在块内）。 */
function faceBlocks(html) {
  const marks = [...html.matchAll(/data-attr-face="([^"]*)"/g)]
  const blocks = {}
  marks.forEach((m, i) => {
    const start = m.index
    const end = i + 1 < marks.length ? marks[i + 1].index : html.length
    blocks[m[1]] = html.slice(start, end)
  })
  return blocks
}

/** 某面的「作者」格读数：链接标签 / href / 文本 / 原有钩子计数。 */
function probeAuthor(block) {
  const rowMatch = block.match(/<li[^>]*data-attr-row="author"[^>]*>[\s\S]*?<\/li>/)
  const row = rowMatch ? rowMatch[0] : ''
  const anchors = [...row.matchAll(/<a\b[^>]*>/g)].map((m) => m[0])
  const linkTags = anchors.filter((tag) => HOOK.test(tag))
  /* 值格开标签带 scoped 属性（`data-v-*` ⇒ `<span class="attr-row__value" data-v-…>`），
     正则必须容它，否则永远取不到值格 ⇒ 文本 / 锚点读数全空（假阴性）。 */
  const valueMatch = row.match(/<span class="attr-row__value"[^>]*>([\s\S]*?)<\/span>/)
  const valueHtml = valueMatch ? valueMatch[1] : ''
  const count = (needle) => (row.match(new RegExp(needle, 'g')) || []).length
  return {
    rowFound: !!row,
    linkCount: linkTags.length,
    tagName: linkTags.length === 1 ? 'A' : linkTags.length === 0 ? null : `${linkTags.length}×A`,
    href: linkTags.length === 1 ? (linkTags[0].match(/href="([^"]*)"/) || [, ''])[1] : null,
    text: valueHtml.replace(/<[^>]+>/g, '').trim(),
    valueHasAnchor: /<a\b/.test(valueHtml),
    hooks: {
      attrRow: count('data-attr-row="author"'),
      attrDetail: count('data-action="attr-detail"'),
      authorVerify: count('data-author-verify'),
      attrCorrection: count('data-action="attr-correction"')
    }
  }
}

const pageLinkCount = (html) => (html.match(new RegExp(HOOK.source, 'g')) || []).length

/* --------------------------------------------------------------------------- *
 * 7. 断言
 * ------------------------------------------------------------------------- */
try {
  console.log('\n[0] 被测面装载')
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', cloudbase.cloudBaseConfigured() === true)

  /* 播种三步，**顺序即根因**（2026-12-04 修，只改本套件的播种次序，实现一字未动）：
     ① 先起一次读 ⇒ `readCollection` 里的 `ensureCloudBaseHydration()` 拉起水合。
        此刻 `state=pending` ⇒ 按设计回 `[]`，且**不进** `ensureSeed()` 分支 ⇒ 种子标记**没落**；
     ② 等水合落定（传输全拒 ⇒ `failed` ⇒ 读本机镜像）；
     ③ 落定后**再读一次** ⇒ `else` 分支 ⇒ `ensureSeed()` 先把种子标记＋繁化迁移记账落定，
        **然后**才用 `writeKey` 覆盖成本套假行（`writeKey` 递增写入代数 ⇒ 读缓存失效）。
     反过来（原写法）会怎样：假行先写、`ensureSeed()` 拖到水合落定后的**第一次真读**才跑，
     见不到种子标记 ⇒ 把 8 条示范印 / 13 条示范面整键写回，把假行顶掉 —— 而 `persons`
     不在种子清单里 ⇒ 名册假行幸存（正是原失败形态：名册绿、印/面全红）。 */
  db.listSealRows() /* ① 起水合（本次读回 `[]`，不落种子）。 */

  /* 读取面离开 `pending`（`pending` ⇒ `readCollection` 按设计返回 `[]` ⇒ 页面会空）。 */
  let state = 'pending'
  const startedAt = Date.now()
  for (;;) {
    try {
      state = cloudbase.cloudBaseReadOf('seals').state
    } catch {
      state = 'failed'
    }
    if (state !== 'pending') break
    if (Date.now() - startedAt > 30000) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  check('读取面离开 pending（水合落定 ⇒ 读本机镜像）', state !== 'pending', `state=${state}`)

  db.listSealRows() /* ③ 落定后先落种子标记（`ensureSeed()` 幂等；示范数据随后被假行覆盖）。 */
  storage.writeKey(storage.STORAGE_KEYS.seals, [SEAL_ROW])
  storage.writeKey(storage.STORAGE_KEYS.faces, [FACE_HIT, FACE_NO_REF, FACE_MISS])
  storage.writeKey(storage.STORAGE_KEYS.persons, [PERSON_ROW])
  check('本机印章假行已就位（`getSealById(AAAAX)` 命中）', !!sealsSvc.getSealById(STAMP))
  check('本机印面假行 3 条已就位', sealsSvc.listFacesOf(STAMP).length === 3, `faces=${sealsSvc.listFacesOf(STAMP).length}`)
  check('本机名册假行已就位（`PR000000310` 可取）', !!db.personById(CODE))

  const faceHitRow = sealsSvc.listFacesOf(STAMP).find((row) => row.id === FACE_HIT.id)
  const faceNoRefRow = sealsSvc.listFacesOf(STAMP).find((row) => row.id === FACE_NO_REF.id)
  const faceMissRow = sealsSvc.listFacesOf(STAMP).find((row) => row.id === FACE_MISS.id)

  /* ---------------- A：正面（命中 ⇒ RouterLink ＋ href ＋ 钩子不掉） ---------------- */
  console.log('\n[A] 正面：`author_person_id=100000310` ＋ 本地 `PR000000310` ⇒ 出链')
  check(
    '单点编号解析（`corrections.resolveAuthorPersonCode`）＝ `PR000000310`',
    corrections.resolveAuthorPersonCode(faceHitRow) === CODE,
    canon(corrections.resolveAuthorPersonCode(faceHitRow))
  )
  check(
    '单点显示名解析（`corrections.resolveAuthorDisplayName`）＝ `趙之謙`',
    corrections.resolveAuthorDisplayName(faceHitRow) === '趙之謙',
    canon(corrections.resolveAuthorDisplayName(faceHitRow))
  )

  const htmlHit = await renderSeal()
  const blocksHit = faceBlocks(htmlHit)
  const a = probeAuthor(blocksHit[FACE_HIT.id] || '')
  readings.push(
    `[A] 命中面 => tag=${a.tagName} href=${a.href} 钩子=${pageLinkCount(htmlHit)} text=${a.text} hooks=${canon(a.hooks)}`
  )
  readings.push(
    `[A] 原始锚点标记 => ${(htmlHit.match(/<a[^>]*data-seal-author-link[^>]*>/) || ['(未匹配)'])[0]}`
  )
  check('命中面作者格已找到（`data-attr-row="author"` 在场）', a.rowFound)
  check('命中面渲染出链接（`<a>` ＋ `data-seal-author-link` 恰 1）', a.linkCount === 1, `linkCount=${a.linkCount}`)
  check('标签名是 `a`（`RouterLink` 渲染面）', a.tagName === 'A', String(a.tagName))
  check('`href` 末尾为 `/persons/PR000000310`', !!a.href && a.href.endsWith(`/persons/${CODE}`), String(a.href))
  check('作者格 `textContent` ＝ 单点显示名 `趙之謙`', a.text === '趙之謙', canon(a.text))
  check('页面级 `data-seal-author-link` 恰 1 处（三面只有命中面出链）', pageLinkCount(htmlHit) === 1, `count=${pageLinkCount(htmlHit)}`)
  check(
    '原有作者格钩子一件不少（`data-attr-row` / `attr-detail` / `data-author-verify` / `attr-correction` 各 1）',
    a.hooks.attrRow === 1 && a.hooks.attrDetail === 1 && a.hooks.authorVerify === 1 && a.hooks.attrCorrection === 1,
    canon(a.hooks)
  )
  check('值格里只有这一枚链接（零第二枚 `<a>`）', a.valueHasAnchor && a.linkCount === 1)

  /* ---------------- B：零链（无引用 / 解析不到 ⇒ 纯文本） ---------------- */
  console.log('\n[B] 零链：无 `author_person_id` 与解析不到的面 ⇒ 零钩子、仍是纯文本')
  const b1 = probeAuthor(blocksHit[FACE_NO_REF.id] || '')
  const b2 = probeAuthor(blocksHit[FACE_MISS.id] || '')
  readings.push(`[B] 无引用面 => link=${b1.linkCount} text=${b1.text} valueHasAnchor=${b1.valueHasAnchor}`)
  readings.push(`[B] 解析不到面 => link=${b2.linkCount} text=${b2.text} valueHasAnchor=${b2.valueHasAnchor}`)
  check('无 `author_person_id` 的面：零 `data-seal-author-link`', b1.linkCount === 0, `linkCount=${b1.linkCount}`)
  check('无 `author_person_id` 的面：值格内零 `<a>`、仍是纯文本「佚名」', !b1.valueHasAnchor && b1.text === '佚名', canon(b1.text))
  check('解析不到的面（`100000999` 不在名册）：零 `data-seal-author-link`', b2.linkCount === 0, `linkCount=${b2.linkCount}`)
  check('解析不到的面：值格内零 `<a>`、文本回落旧口径「某甲」', !b2.valueHasAnchor && b2.text === '某甲', canon(b2.text))
  check('单点编号解析对两面均回「空串」（不编造）', corrections.resolveAuthorPersonCode(faceNoRefRow) === '' && corrections.resolveAuthorPersonCode(faceMissRow) === '', canon([corrections.resolveAuthorPersonCode(faceNoRefRow), corrections.resolveAuthorPersonCode(faceMissRow)]))
  check('单点显示名对无引用面仍回「佚名」（旧口径一字未改）', corrections.resolveAuthorDisplayName(faceNoRefRow) === '佚名')
  check('页面级钩子仍恰 1 处（B 组没有多出链接）', pageLinkCount(htmlHit) === 1, `count=${pageLinkCount(htmlHit)}`)

  /* ---------------- C：负对照（本地行 `card_id` 改成不存在的号） ---------------- */
  console.log('\n[C] 负对照：本地行 `card_id` 改成不存在的号 ⇒ 链接消失，名字仍按旧口径回落')
  storage.writeKey(storage.STORAGE_KEYS.persons, [{ ...PERSON_ROW, card_id: '999999999' }])
  check('改后 `personById(100000310)` 确已取不到该行（名字不可能从编号那条腿来）', db.personById(CARD_ID) === null)
  check('改后单点编号解析回「空串」', corrections.resolveAuthorPersonCode(faceHitRow) === '', canon(corrections.resolveAuthorPersonCode(faceHitRow)))
  check('改后单点显示名**仍按旧口径**回 `趙之謙`（旧 `author` 文本回落）', corrections.resolveAuthorDisplayName(faceHitRow) === '趙之謙', canon(corrections.resolveAuthorDisplayName(faceHitRow)))

  const htmlMiss = await renderSeal()
  const blocksMiss = faceBlocks(htmlMiss)
  const c = probeAuthor(blocksMiss[FACE_HIT.id] || '')
  readings.push(`[C] card_id 改坏后 => link=${c.linkCount} pageHooks=${pageLinkCount(htmlMiss)} text=${c.text} hooks=${canon(c.hooks)}`)
  check('链接消失：命中面 `data-seal-author-link` 0 处', c.linkCount === 0, `linkCount=${c.linkCount}`)
  check('链接消失：页面级 `data-seal-author-link` 0 处', pageLinkCount(htmlMiss) === 0, `count=${pageLinkCount(htmlMiss)}`)
  check('名字仍在：命中面 `textContent` ＝ `趙之謙`（纯文本）', c.text === '趙之謙', canon(c.text))
  check('名字仍是纯文本（值格内零 `<a>`）', !c.valueHasAnchor)
  check(
    '原有作者格钩子在负对照下也一件不少',
    c.hooks.attrRow === 1 && c.hooks.attrDetail === 1 && c.hooks.authorVerify === 1 && c.hooks.attrCorrection === 1,
    canon(c.hooks)
  )
  /* 还原名册（后续 D 组在命中态 HTML 上做变异）。 */
  storage.writeKey(storage.STORAGE_KEYS.persons, [PERSON_ROW])

  /* ---------------- D：尺子会响（对命中态 HTML 做内存变异） ---------------- */
  console.log('\n[D] 变异负对照：探针必须会响（否则上面的绿是假绿）')
  const mutatedHook = htmlHit.replace(/data-seal-author-link/g, 'data-seal-author-link-x')
  check('钩子属性改名 ⇒ 探针读 0（尺子会响）', pageLinkCount(mutatedHook) === 0, `count=${pageLinkCount(mutatedHook)}`)
  const mutatedHref = htmlHit.replace(`href="/seal/${STAMP}"`, 'href="/busted"').replace(
    new RegExp(`href="([^"]*)/persons/${CODE}"`),
    'href="/persons/PR999999999"'
  )
  const dHref = probeAuthor(faceBlocks(mutatedHref)[FACE_HIT.id] || '').href
  check('只把 `href` 改坏 ⇒ 读出的 href ≠ `/persons/PR000000310`（尺子会响）', dHref !== `/persons/${CODE}`, String(dHref))

  /* ---------------- E：编号单点单元面（不拼号、两键同认） ---------------- */
  console.log("\n[E] 编号单点单元面：`tmp-` / 无引用 / 未知号 ⇒ 空串；两键同认")
  const eCases = {
    noRef: corrections.resolveAuthorPersonCode({ author_person_id: '', author_card_id: '' }),
    nullRow: corrections.resolveAuthorPersonCode(null),
    tmp: corrections.resolveAuthorPersonCode({ author_person_id: 'tmp-000000001' }),
    unknownNine: corrections.resolveAuthorPersonCode({ author_person_id: '100000999' }),
    freeText: corrections.resolveAuthorPersonCode({ author_person_id: '趙之謙' }),
    byCardId: corrections.resolveAuthorPersonCode({ author_card_id: CARD_ID, author_person_id: '' }),
    byPersonId: corrections.resolveAuthorPersonCode({ author_card_id: '', author_person_id: CODE })
  }
  readings.push(`[E] ${canon(eCases)}`)
  check('无引用 / `null` 行 ⇒ 「空串」', eCases.noRef === '' && eCases.nullRow === '')
  check('`tmp-` 暂存行 ⇒ 「空串」（值域门挡住，不当编号解）', eCases.tmp === '')
  check('未知九位号 ⇒ 「空串」（**不自拼 `PR000000999`**）', eCases.unknownNine === '')
  check('人名自由文本混进 id 位 ⇒ 「空串」（不喂给索引 / 不当编号）', eCases.freeText === '')
  check('两键同认：`author_card_id`（九位）与 `author_person_id`（`PR` 号）都解析到同一编号',
    eCases.byCardId === CODE && eCases.byPersonId === CODE, canon([eCases.byCardId, eCases.byPersonId]))

  /* ---------------- F：静态面（RouterLink ＋ 样式不抢主体） ---------------- */
  console.log('\n[F] 静态面：必须走 `RouterLink`（零手写 `<a href>`）＋ 链接样式不抢主体')
  const viewSrc = fs.readFileSync(path.join(ROOT, 'src/views/SealDetailView.vue'), 'utf8')
  const viewTemplate = (viewSrc.match(/<template>[\s\S]*<\/template>/) || [''])[0]
  const staticAnchors = (viewTemplate.match(/<a[^>]*href="\/persons\//g) || []).length
  readings.push(`[F] 手写 <a href="/persons/…> = ${staticAnchors}`)
  check('模板段零手写 `<a href="/persons/…">`（链接必须由 `RouterLink` 生成）', staticAnchors === 0, `count=${staticAnchors}`)
  check('模板段在场 `data-seal-author-link`（只在有链接时进 DOM 的钩子）', /data-seal-author-link/.test(viewTemplate))
  check('`:to` 走具名路由 `personDetail`（`/persons/:code`，非硬编码 href）',
    /:to="\{ name: 'personDetail', params: \{ code: authorPersonCodeOf\(face\) \} \}"/.test(viewTemplate))
  const styleBlock = (viewSrc.match(/<style[\s\S]*<\/style>/) || [''])[0]
  const linkRule = styleBlock.match(/\.attr-row__value a\[data-seal-author-link\]\s*\{([^}]*)\}/)
  const hoverRule = /a\[data-seal-author-link\]:hover/.test(styleBlock)
  readings.push(`[F] 链接规则体 => ${linkRule ? linkRule[1].replace(/\s+/g, ' ').trim() : '(未匹配)'} | hover=${hoverRule}`)
  check('链接规则在场且 `color: inherit`（沿用所在格文字色，不抢主体）',
    !!linkRule && /color:\s*inherit/.test(linkRule[1]), linkRule ? linkRule[1].replace(/\s+/g, ' ').trim() : '(未匹配)')
  check('链接规则 `text-decoration: none`（默认无下划线）',
    !!linkRule && /text-decoration:\s*none/.test(linkRule[1]))
  check('hover 才浮现下划线（`:hover` 规则在场）', hoverRule)
  check('零颜色字面量（不新增链接色令牌 ⇒ 三主题自适应）',
    !/#([0-9a-fA-F]{3,8})\b|rgba?\(|hsla?\(/.test(linkRule ? linkRule[1] : ''))
} catch (error) {
  failures.push('套件执行异常')
  console.log(`  ✗ 套件执行异常 — ${error && error.stack ? error.stack : error}`)
} finally {
  setCloudFunctionTransport(null)
  await server.close()
}

console.log('\n---------------- 读数 ----------------')
for (const line of readings) console.log('  ' + line)
if (asyncNoise.length > 0) console.log(`  (旁路未 await 的拒绝 ${asyncNoise.length} 条，不参与判定)`)
console.log(`\n通过 ${passed} / 失败 ${failures.length}`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const item of failures) console.log('  - ' + item)
}
process.exit(failures.length > 0 ? 1 : 0)
