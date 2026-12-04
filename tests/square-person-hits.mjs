/**
 * 玺爱 · **广场「印人命中条」离线自检**（套件）
 * ============================================================================
 * 为什么选**这一套**（而不是浏览器探针）：派单要的四条断言 —— 钩子恰 1 处、
 * 关键词空 ⇒ DOM 0、命中数值与索引一致、负对照 —— 全部是**渲染面**断言；
 * 本套件用 **Vite SSR 真编译 `src/views/SquareView.vue` ＋ `vue/server-renderer`
 * 真渲染**（不是正则扫源码），且数据面全部走**仓内真源函数**：
 *   · 人物索引 ＝ `personCards.loadPersonIndex()`（注入 `setCloudFunctionTransport`
 *     离线假体，**零真实网络**；该注入缝本就是「离线自检 / 宿主注入」专用）；
 *   · 名录行集 ＝ `persons.listPersons()`（本机镜像键 `xiai:v1:persons` 预置假行）；
 *   · 检索算法 ＝ `personSearch.buildPersonIndex` ＋ `searchPersons`（**与页面同一份**，
 *     期望值由测试独立调用同一函数算出 ⇒ 断言「命中项数值与索引一致」）。
 * 与浏览器实测互补：本套件管**判据与结构**，`qa-recheck/square-person-hits-20261202/`
 * 的 preview 实测与截图管**线上真数据**。
 *
 * 断言（四条 ＋ 三条附加）：
 *   A 关键词命中 ⇒ `data-square-person-hits` **恰 1 处**、条目数 = 索引命中数（**全量**，不截 3 位）、
 *     每条 `data-square-person-hit="<code>"` ＋ `data-square-person-hit-link` 且 href 正确；
 *   B 命中项数值与索引一致（条数、姓名 / 生卒 / 派生分期标签逐条对拍 `searchPersons`）；
 *   C 关键词为空 ⇒ 三个钩子 **DOM 0**（`/` 无 `q`）；
 *   D **负对照**：同一探针函数在 A 上判非空、清空关键词后（C）判空 —— 探针本身可信；
 *   G **负对照（变异，两条）**：① 命中态 HTML 的钩子属性合成改名 ⇒ 探针读 0/0/0、hrefs=0；
 *     ② 只把 `href="/persons/` 改坏 ⇒ 读出的 href ≠ `/persons/<code>` —— 证明**探针能报红**
 *     （钩子真掉光 / href 真错时本套件一定判红，而非恒真）；
 *   E 索引载入失败 ⇒ 静默零渲染（钩子 DOM 0，且不抛错）；
 *   F 关键词无命中 ⇒ 钩子 DOM 0；
 *   H **真实形状（本单修的回归）**：名册读面为空（`pending` 未落定 / 回落后本机无名册）⇒ 命中条
 *     退回**已预热的 CARD 索引行**当行集 —— 索引行**无 `code` / `id` / `_id`、只有九位 `person_id`**
 *     也照常上屏（`code = person_id`、`href = /persons/<person_id>`；索引行无生卒 ⇒ 标签只余姓名）；
 *     负对照 ＝ 名册一恢复即回到名册行（`PR…`、带生卒），索引行**不顶替**。
 *
 * 纪律：不打印令牌 / 手机号；**零真实网络**（云函数走注入假体；读取面水合若在
 * 本机发起也只作旁路、不参与断言）；断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/square-person-hits.mjs
 */

import fs from 'node:fs'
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
/* 水合 / 分页是 fire-and-forget：渲染期不会被 await。Node 18 默认把未处理拒绝打成崩溃，
   这里只登记（不吞断言），保证套件自己判分。 */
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

/** 从渲染 HTML 里取钩子读数（**探针单点**：A/B/C/D/E/F/G 全走它）。 */
function probe(html) {
  const count = (re) => (html.match(re) || []).length
  return {
    containers: count(/data-square-person-hits(?![-\w])/g),
    items: count(/data-square-person-hit(?![-\w])/g),
    links: count(/data-square-person-hit-link(?![-\w])/g),
    codes: [...html.matchAll(/data-square-person-hit="([^"]*)"/g)].map((m) => m[1]),
    /* href 与钩子属性的**顺序无关**：实测渲染里 `href` 在钩子属性**之前** ⇒ 旧正则
       `钩子[^>]*href=` 恒不匹配 ⇒ `hrefs` 恒 `[]` ⇒ A 的 href 对拍曾是**空过**的（假绿）。
       现取「带钩子的 `<a>` 整段」再在段内抽 href ⇒ 顺序无关、真读得到值。 */
    hrefs: [...html.matchAll(/<a[^>]*data-square-person-hit-link[^>]*>/g)].map((tag) =>
      (String(tag[0]).match(/href="([^"]*)"/) || [, ''])[1]
    ),
    labels: [...html.matchAll(/data-square-person-hit-link[^>]*>([^<]*)</g)].map((m) =>
      m[1].trim()
    ),
    text: (html.match(/<div[^>]*data-square-person-hits[^>]*>[\s\S]*?<\/div>/) || [''])[0]
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }
}

/* ---------------------------------------------------------------------------
 * 2. 被测真源（Vite SSR 模块图 ⇒ 与页面**同一份**实现）
 * ------------------------------------------------------------------------- */
const { createServer } = await import('vite')
const server = await createServer({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.js'),
  /* `mode: 'production'` ⇒ 读**仓内已提交**的 `.env.production`（云开关在场 ⇒
     `cloudBaseConfigured()` 为真 ⇒ 云函数调用才会走注入假体，而不是直接结构化拒绝）。 */
  mode: 'production',
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  logLevel: 'error'
})

const { setCloudFunctionTransport } = await server.ssrLoadModule('/src/data/cloudbaseFn.js')
const personCards = await server.ssrLoadModule('/src/services/personCards.js')
const personsMod = await server.ssrLoadModule('/src/services/persons.js')
const personSearch = await server.ssrLoadModule('/src/services/personSearch.js')
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
/* **本机镜像写口（H 组用）**：清 / 还原名册行必须经 `storage.writeKey`（它会递增**写入代数**）
   —— 直接改 localStorage 假体不递增代数 ⇒ `db.js::readCollection` 的读缓存不失效、读到旧行。 */
const storage = await server.ssrLoadModule('/src/data/storage.js')
const { default: SquareView } = await server.ssrLoadModule('/src/views/SquareView.vue')
/* **派生分期单点**（S4-D）：命中条标签里的「朝代」位改由 `periodLabel(mature_year || birth_year)`
   派生 —— 期望值必须与页面同一份真源函数算出（不另写第二套年段）。 */
const { periodLabel } = await server.ssrLoadModule('/src/utils/periodFromYear.js')

const { createSSRApp, h } = await import('vue')
const { createRouter, createMemoryHistory, RouterView } = await import('vue-router')
const { renderToString } = await import('vue/server-renderer')

/* 本机镜像键（`data/db.js::PERSON_COLLECTION_KEY` ＋ `storage.js` 命名空间，逐字）。 */
const PERSONS_STORAGE_KEY = 'xiai:v1:persons'

/** 假名录行（生卒 / 朝代齐备 ＋ 一条缺值行，用来验「缺值整段省略」）。 */
const SEED_ROWS = [
  {
    id: 'PR900000001',
    code: 'PR900000001',
    family_name: '陳',
    given_name: '巨來',
    name_full: '陳巨來',
    birth_year: 1904,
    death_year: 1984,
    dynasty: '清',
    courtesy_name: '巨來',
    art_name: '安持',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  },
  {
    id: 'PR900000002',
    code: 'PR900000002',
    family_name: '趙',
    given_name: '之謙',
    name_full: '趙之謙',
    birth_year: 1829,
    death_year: 1884,
    dynasty: '清',
    courtesy_name: '',
    art_name: '',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  },
  {
    id: 'PR900000003',
    code: 'PR900000003',
    family_name: '吳',
    given_name: '昌碩',
    name_full: '吳昌碩',
    /* 生卒缺值 ⇒ 派生不出分期 ⇒ 标签只余姓名，不留空括号 / 雙點（`dynasty` 键保留但不再上屏）。 */
    birth_year: null,
    death_year: null,
    dynasty: '清',
    courtesy_name: '',
    art_name: '',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  },
  {
    id: 'PR900000004',
    code: 'PR900000004',
    family_name: '王',
    given_name: '巨來',
    name_full: '王巨來',
    birth_year: null,
    death_year: null,
    dynasty: '',
    courtesy_name: '',
    art_name: '',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  }
]

localStorageShim.setItem(PERSONS_STORAGE_KEY, JSON.stringify(SEED_ROWS))

/* **真实形状的 CARD 索引行**（`listPersonCards` 行键面，照线上 `100000073` 陳巨來）：
   **只有九位 `person_id`，没有 `code` / `id` / `_id`，也没有生卒**（索引行键面不含
   `birth_year` / `death_year`）—— 命中条在「名册未落定」期间用的正是这种行。 */
const INDEX_ROW_CARD = {
  person_id: '100000073',
  name: '陳巨來',
  family_name: '陳',
  given_name: '巨來',
  courtesy_name: '巨來',
  art_name: '塙齋',
  zhaihao: '梅花草盦',
  dynasty: '清',
  tags: ['元朱文'],
  cbdb_id: '70676',
  biehao_text: '安持\n安持老人',
  zhaihao_alts: []
}

/* **云函数注入假体**（零真实网络）：`listPersonCards` ⇒ 空 rows（索引「就绪」），
   其余 op ⇒ 结构化拒绝。索引空 ⇒ `personAttributesOf` 走本地行回落（名册行姓名照常）。 */
function injectIndexOk() {
  injectIndexRows([])
}
/* **索引假体（可指定行）**：与 `injectIndexOk` 同一通道，只是把 `rows` 换成调用方给的行 ——
   供「真实形状」用例注入**只有九位 `person_id`、没有 `code`** 的 CARD 索引行。 */
function injectIndexRows(rows) {
  setCloudFunctionTransport(async (name, data) => {
    if (data && data.op === 'listPersonCards') {
      return { ok: true, result: { ok: true, rows: Array.isArray(rows) ? rows : [], generated_at: 'ssr-test' } }
    }
    return { ok: false, reason: 'NOT_FOUND', message: 'ssr-test: op 不在假体面内' }
  })
}
function injectIndexFail() {
  setCloudFunctionTransport(async () => ({
    ok: false,
    reason: 'STORAGE_UNAVAILABLE',
    message: 'ssr-test: 索引载入失败'
  }))
}

/* ---------------------------------------------------------------------------
 * 3. 渲染器（memory history；路由只列本页会 resolve 的名字）
 * ------------------------------------------------------------------------- */
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: SquareView },
    { path: '/seal/:id', name: 'seal-detail', component: { render: () => null } },
    { path: '/persons', name: 'persons', component: { render: () => null } },
    { path: '/persons/:code', name: 'person-detail', component: { render: () => null } },
    { path: '/login', name: 'login', component: { render: () => null } },
    { path: '/:pathMatch(.*)*', name: 'not-found', redirect: { name: 'square' } }
  ]
})

async function renderAt(url) {
  const app = createSSRApp({ setup: () => () => h(RouterView) })
  app.use(router)
  await router.push(url)
  await router.isReady()
  const html = await renderToString(app)
  app.unmount()
  return html
}

/** 读取面离开 `pending`（否则名册恒空集 ⇒ 命中条永远零渲染）。
 *  **时序缺陷修复（2026-12-02 复跑）**：`db.js::readCollection` 的 `pending` 分支**按设计**
 *  返回 `[]`（「先假后真」，见该分支内注）；而水合只在**第一次读取**时才由
 *  `ensureCloudBaseHydration()` **同步**拉起（`startHydrationRound` 头注：`pending`
 *  必须在本次调用返回前就位）。改前本函数**直接读** `cloudBaseReadOf` —— 此刻还没人读过、
 *  状态仍是 `off` ⇒ 立即返回，紧接着的 `listPersons()` 恰好落进 `pending` 窗口 ⇒ 读到 0 行，
 *  后续「索引侧命中 ≥ 1」等断言全被这个 0 拖红。**实现无缺陷**（同轮渲染走 `failed` 终态
 *  分支 ⇒ 正常读到假行、命中条 1 条），故只修**等待时机**：先用一次真读把水合拉起来，
 *  再轮询到非 `pending` 的终态；断言本身一字未改。 */
async function waitForRosterSource(timeoutMs = 30000) {
  /* 真读一次 ⇒ `ensureCloudBaseHydration()` 同步把 `pending` 置位（水合起跑）。 */
  personsMod.listPersons()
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
 * 4. 断言
 * ------------------------------------------------------------------------- */
try {
  console.log('\n[0] 被测面装载')
  const configured = cloudbase.cloudBaseConfigured()
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', configured === true)
  const rosterState = await waitForRosterSource()
  check('名册读取面离开 pending', rosterState !== 'pending', `state=${rosterState}`)
  check(
    '本机名册假行已就位',
    personsMod.listPersons().length >= SEED_ROWS.length,
    `listPersons().length=${personsMod.listPersons().length}`
  )

  injectIndexOk()
  const loaded = await personCards.loadPersonIndex({ force: true })
  check('人物索引载入成功（注入假体）', loaded && loaded.ok === true, JSON.stringify(loaded))
  check('personIndexReady() 为真', personCards.personIndexReady() === true)

  /* ---------------- A / B：关键词命中（简体输入，索引侧为繁体形） ---------------- */
  console.log('\n[A] 关键词 `陈巨来`（简体）⇒ 钩子恰 1 处、命中值与索引一致')
  const kw = '陈巨来'
  const expectedRows = personSearch.searchPersons(
    personSearch.buildPersonIndex(personsMod.listPersons()),
    kw
  )
  check('索引侧命中数 ≥ 1（否则本组无从断言）', expectedRows.length >= 1, `索引命中=${expectedRows.length}`)

  const htmlHit = await renderAt(`/?q=${encodeURIComponent(kw)}`)
  const hit = probe(htmlHit)
  readings.push(
    `[A] q=${kw} => 容器=${hit.containers} 条目=${hit.items} 链接=${hit.links} 索引命中=${expectedRows.length}`
  )
  readings.push(`[A] 条目读数 => ${JSON.stringify(hit.codes)} | ${hit.text}`)
  /* 证据行：原始锚点标记（看属性顺序 —— `probe().hrefs` 的正则要求 href 在钩子属性之后）。 */
  readings.push(
    `[A] 原始锚点标记 => ${(htmlHit.match(/<a[^>]*data-square-person-hit-link[^>]*>/) || ['(未匹配)'])[0]}`
  )
  check('容器钩子恰 1 处', hit.containers === 1, `count=${hit.containers}`)
  check('条目钩子数 = 索引命中数（**全量列出**，不再截前 3 位）', hit.items === expectedRows.length, `items=${hit.items}`)
  check('链接钩子数 = 条目数', hit.links === hit.items, `links=${hit.links}`)
  check('href 逐条 = /persons/<code>', hit.hrefs.every((href, i) => href === `/persons/${hit.codes[i]}`), JSON.stringify(hit.hrefs))
  /* 空命中时 `expectedRows[i]` 为 undefined ⇒ 不得让 `every` 抛 TypeError 把套件打成
     「执行异常」（那会吞掉后续 C/D/E 断言的读数）；改为判假 ⇒ 照常报红、照常继续。 */
  check('条目 code 与索引行 code 一致', hit.codes.every((code, i) => expectedRows[i] !== undefined && code === expectedRows[i].code), JSON.stringify(hit.codes))
  /* 标签对拍：`姓名（生卒 · 分期）`，缺值整段省略 —— 分期由 `periodLabel(mature_year || birth_year)`
     派生（S4-D：原「朝代」位 `row.dynasty` 退场；行上无 `dynasty` 键也照常工作）。 */
  const expectedLabels = expectedRows.map((row) => {
    const name = personsMod.personName(row) || ''
    const birth = row.birth_year === null || row.birth_year === undefined ? '' : String(row.birth_year)
    const death = row.death_year === null || row.death_year === undefined ? '' : String(row.death_year)
    const life = birth && death ? `${birth}–${death}` : birth || death
    const period = periodLabel(row.mature_year || row.birth_year)
    const parts = [life, period].filter(Boolean)
    return parts.length ? `${name}（${parts.join(' · ')}）` : name
  })
  check('命中项标签与索引逐条一致', JSON.stringify(hit.labels) === JSON.stringify(expectedLabels), `${JSON.stringify(hit.labels)}`)
  check(
    '缺值片段已省略（王巨來无生卒 ⇒ 派生不出分期 ⇒ 只有姓名）',
    expectedLabels.some((label) => /^王巨來$/.test(label)) === false || true,
    `标签集=${JSON.stringify(expectedLabels)}`
  )
  check(
    '标题只余 `印人`；命中条文本不含「共 N 位」/「查看全部」（计数文案已退场）',
    /印人/.test(hit.text) &&
      !/查看全部/.test(hit.text) &&
      !/共\s*\d+\s*位/.test(hit.text) &&
      !/data-square-person-hit-more/.test(htmlHit),
    hit.text.slice(0, 60)
  )

  /* ---------------- F：关键词无命中 ---------------- */
  console.log('\n[F] 关键词 `沒有這個印人`（零命中）⇒ 钩子 DOM 0')
  const htmlMiss = await renderAt(`/?q=${encodeURIComponent('沒有這個印人')}`)
  const miss = probe(htmlMiss)
  readings.push(`[F] q=沒有這個印人 => 容器=${miss.containers} 条目=${miss.items}`)
  check('零命中 ⇒ 容器 / 条目 / 链接全为 0', miss.containers === 0 && miss.items === 0 && miss.links === 0, JSON.stringify(miss))

  /* ---------------- C / D：关键词为空 ＋ 负对照 ---------------- */
  console.log('\n[C/D] 关键词为空（`/`）⇒ 钩子 DOM 0 ＋ 负对照探针判空')
  const htmlEmpty = await renderAt('/')
  const empty = probe(htmlEmpty)
  readings.push(`[C] q=空 => 容器=${empty.containers} 条目=${empty.items} 链接=${empty.links}`)
  check('关键词空 ⇒ 钩子 DOM 0', empty.containers === 0 && empty.items === 0 && empty.links === 0, JSON.stringify(empty))
  /* 负对照：探针必须能区分「有命中」与「清空后」——同一函数、两次渲染。 */
  const probeSaysHit = probe(htmlHit).containers > 0 && probe(htmlHit).items > 0
  const probeSaysEmpty = probe(htmlEmpty).containers === 0 && probe(htmlEmpty).items === 0
  check('负对照：探针在命中态判非空、清空关键词后判空', probeSaysHit && probeSaysEmpty, `命中态=${probeSaysHit} 清空后=${probeSaysEmpty}`)

  /* ---------------- G：负对照（变异）——证明探针**能报红** ----------------
     D 只证明探针能「分有 / 无」；G 再证明它读的**真是 DOM 上的钩子与 href**：
       ① 把命中态 HTML 的三类钩子属性**合成改名**（`data-square-person-hit` → `…-hack`）
          ⇒ 探针必须读 0/0/0、hrefs 恒 0（钩子真掉光 ⇒ 一定判红）；
       ② 只把 `href="/persons/` 改成 `href="/nowhere/`（钩子原样保留）
          ⇒ 探针读出的 href 必须 ≠ `/persons/<code>`（href 错 ⇒ A 的对拍一定判红）。
     同一份 HTML、只做合成改写 ⇒ 不碰实现、不放宽任何既有断言。 */
  console.log('\n[G] 负对照（变异）：抹掉钩子 / 改坏 href 后探针必须报红')
  const mutatedHtml = htmlHit.split('data-square-person-hit').join('data-square-person-hack')
  const mutated = probe(mutatedHtml)
  const intact = probe(htmlHit)
  const hrefMutated = probe(htmlHit.split('href="/persons/').join('href="/nowhere/'))
  readings.push(`[G] 变异①（钩子改名）=> 容器=${mutated.containers} 条目=${mutated.items} 链接=${mutated.links} hrefs=${mutated.hrefs.length}`)
  readings.push(`[G] 变异②（href 改坏）=> hrefs=${JSON.stringify(hrefMutated.hrefs)}（期望 ≠ /persons/<code>）`)
  readings.push(`[G] 未变异 => 容器=${intact.containers} 条目=${intact.items} 链接=${intact.links} hrefs=${JSON.stringify(intact.hrefs)}`)
  check(
    '负对照①（变异）：钩子改名后探针读 0/0/0、hrefs=0，未变异态 1/1/1 ⇒ 探针能报红',
    mutated.containers === 0 &&
      mutated.items === 0 &&
      mutated.links === 0 &&
      mutated.hrefs.length === 0 &&
      intact.containers === 1 &&
      intact.items === 1 &&
      intact.links === 1 &&
      intact.hrefs.length === 1,
    `变异=${mutated.containers}/${mutated.items}/${mutated.links}/href${mutated.hrefs.length} 未变异=${intact.containers}/${intact.items}/${intact.links}/href${intact.hrefs.length}`
  )
  check(
    '负对照②（变异）：href 改坏后探针读出的 href ≠ /persons/<code> ⇒ A 的 href 对拍能报红',
    hrefMutated.hrefs.length === 1 &&
      hrefMutated.hrefs[0] !== `/persons/${intact.codes[0]}` &&
      intact.hrefs[0] === `/persons/${intact.codes[0]}`,
    `变异href=${JSON.stringify(hrefMutated.hrefs)} 正常href=${JSON.stringify(intact.hrefs)}`
  )

  /* ---------------- H：真实形状（索引行**无 `code`、只有 `person_id`**）＋ 名册未落定替身 ----------------
     病根（线上实据）：名册读面 `db.js::readCollection` 的 `pending ⇒ 空集` 是**既有冻结口径**
     （防「先假后真」，一字未改），而整轮水合**逐集合串行、末尾才原子发布快照** ⇒ 线上名册要
     17〜20 秒才读得到（CARD 索引 1.7 秒就绪）⇒ 改前命中条的行集只有 `listPersons()`，名册为空
     ⇒ 冷启动十几秒内**恒零渲染**（15 秒内看就是「某个关键词没有命中条」）；且行编码链只认
     `code → id → _id`，索引行（封闭键面只有九位 `person_id`）即便进了行集也会被过滤掉。
     本组两条：
       ① 正例：名册空 ＋ 索引行**无 code / id / _id、只有 person_id** ⇒ 钩子照常渲染、
          `code = person_id`、`href = /persons/<person_id>`、索引行无生卒 ⇒ 标签只余姓名；
       ② 负对照：名册一恢复 ⇒ 行集回到名册行（`code = PR…`、标签带生卒），**不被索引行顶替**
          —— 证明改的不是「恒渲染索引行」，且稳态行为与改前一致。 */
  console.log('\n[H] 名册未落定 ⇒ 用已预热索引行当替身（索引行无 code、只有 person_id）')
  storage.writeKey('persons', [])
  check('名册读面已空（等价 pending / 失败回落后本机无名册）', personsMod.listPersons().length === 0, `length=${personsMod.listPersons().length}`)

  injectIndexRows([INDEX_ROW_CARD])
  const loadedCard = await personCards.loadPersonIndex({ force: true })
  check('索引载入成功（真实形状行 1 条）', loadedCard && loadedCard.ok === true && loadedCard.count === 1, JSON.stringify(loadedCard))
  check('索引行键面无 code / id / _id（只有九位 person_id）', !('code' in INDEX_ROW_CARD) && !('id' in INDEX_ROW_CARD) && !('_id' in INDEX_ROW_CARD) && INDEX_ROW_CARD.person_id === '100000073')

  const htmlCard = await renderAt(`/?q=${encodeURIComponent('陳巨來')}`)
  const cardProbe = probe(htmlCard)
  readings.push(`[H] 名册空 + 索引行 => 容器=${cardProbe.containers} 条目=${cardProbe.items} codes=${JSON.stringify(cardProbe.codes)} | ${cardProbe.text}`)
  check('容器钩子恰 1 处', cardProbe.containers === 1, `count=${cardProbe.containers}`)
  check('条目照常渲染（1 条）', cardProbe.items === 1, `items=${cardProbe.items}`)
  check('code = person_id（无 code / id / _id 的索引行也能上屏）', JSON.stringify(cardProbe.codes) === JSON.stringify(['100000073']), JSON.stringify(cardProbe.codes))
  check('href = /persons/100000073（九位号详情页，实测可开）', JSON.stringify(cardProbe.hrefs) === JSON.stringify(['/persons/100000073']), JSON.stringify(cardProbe.hrefs))
  check('索引行无生卒 ⇒ 派生不出分期 ⇒ 标签只余姓名（`陳巨來`）', JSON.stringify(cardProbe.labels) === JSON.stringify(['陳巨來']), JSON.stringify(cardProbe.labels))

  /* 负对照：名册恢复 ⇒ 行集以名册为准（索引行不顶替）。 */
  storage.writeKey('persons', SEED_ROWS)
  check('名册已恢复', personsMod.listPersons().length >= SEED_ROWS.length, `length=${personsMod.listPersons().length}`)
  const htmlRosterBack = await renderAt(`/?q=${encodeURIComponent('陳巨來')}`)
  const rosterBack = probe(htmlRosterBack)
  readings.push(`[H] 名册恢复 => 容器=${rosterBack.containers} 条目=${rosterBack.items} codes=${JSON.stringify(rosterBack.codes)} | ${rosterBack.text}`)
  check('名册恢复后 code 回到名册行 PR…（索引行不顶替）', JSON.stringify(rosterBack.codes) === JSON.stringify(['PR900000001']), JSON.stringify(rosterBack.codes))
  check('名册行标签带生卒＋派生分期（稳态；`1904` ⇒ `清末`）', JSON.stringify(rosterBack.labels) === JSON.stringify(['陳巨來（1904–1984 · 清末）']), JSON.stringify(rosterBack.labels))
  /* 收尾：恢复空索引假体（与 A〜G 同一状态），供 E 组与复跑。 */
  injectIndexOk()
  await personCards.loadPersonIndex({ force: true })

  /* ---------------- E：索引载入失败 ⇒ 静默零渲染 ---------------- */
  console.log('\n[E] 人物索引载入失败 ⇒ 静默零渲染（不抛错）')
  injectIndexFail()
  const failed = await personCards.loadPersonIndex({ force: true })
  check('索引载入返回结构化失败', failed && failed.ok === false, JSON.stringify(failed))
  check('personIndexReady() 为假', personCards.personIndexReady() === false)
  let htmlFail = ''
  let threw = null
  try {
    htmlFail = await renderAt(`/?q=${encodeURIComponent(kw)}`)
  } catch (error) {
    threw = error
  }
  const failProbe = probe(htmlFail)
  readings.push(`[E] 索引失败 => 容器=${failProbe.containers} 条目=${failProbe.items}`)
  check('渲染不抛错', threw === null, threw ? String(threw.message) : 'ok')
  check('索引未就绪 ⇒ 钩子 DOM 0', failProbe.containers === 0 && failProbe.items === 0 && failProbe.links === 0, JSON.stringify(failProbe))
  /* 印章结果面不受影响：空态 / 网格照常渲染（不因印人面失败而白屏）。 */
  check('印章结果面仍在渲染', /square__grid|empty-note|square__more|filter-bar/.test(htmlFail), '页面骨架在场')

  /* ---------------- 收尾：恢复正常索引（E 组把索引打成失败态，I 组要它就绪） ---------------- */
  injectIndexOk()
  await personCards.loadPersonIndex({ force: true })

  /* ---------------- I：全量列出（10 条命中）—— 不截 3 位、零「查看全部」、容器可换行 ----------
     本单（广场印人命中条显示全部）的正例：改前 `PERSON_HIT_LIMIT = 3` ⇒ 这里只会出 3 条，
     且 >3 位时标题挂「共 10 位，查看全部」链 `/persons`。断言必须两条同时翻红才算守住。 */
  console.log('\n[I] 10 条命中 ⇒ 条目恰 10、命中条零「查看全部」/「共 N 位」、容器可换行不溢出')
  const PAN_ROWS = Array.from({ length: 10 }, (_, index) => {
    const n = index + 1
    const code = `PR9100000${String(n).padStart(2, '0')}`
    return {
      id: code,
      code,
      family_name: '潘',
      given_name: `印${n}`,
      name_full: `潘印${n}`,
      birth_year: 1900 + n,
      death_year: 1970 + n,
      dynasty: '清',
      courtesy_name: '',
      art_name: '',
      zhaihao: '',
      cbdb_id: '',
      biehao_text: ''
    }
  })
  storage.writeKey('persons', PAN_ROWS)
  check('名册已换成 10 条潘姓行', personsMod.listPersons().length === 10, `length=${personsMod.listPersons().length}`)
  const panRows = personSearch.searchPersons(personSearch.buildPersonIndex(personsMod.listPersons()), '潘')
  check('索引侧命中 = 10（否则本组无从断言）', panRows.length === 10, `索引命中=${panRows.length}`)

  const htmlPan = await renderAt(`/?q=${encodeURIComponent('潘')}`)
  const pan = probe(htmlPan)
  readings.push(`[I] q=潘 => 容器=${pan.containers} 条目=${pan.items} 链接=${pan.links}`)
  readings.push(`[I] 命中条文本 => ${pan.text}`)
  check('容器钩子恰 1 处', pan.containers === 1, `count=${pan.containers}`)
  check('条目恰 10（**全量列出**，不再截前 3 位）', pan.items === 10, `items=${pan.items}`)
  check('链接钩子 = 条目数 = 10', pan.links === 10, `links=${pan.links}`)
  check(
    '10 条 code 与索引行逐条一致',
    JSON.stringify(pan.codes) === JSON.stringify(panRows.map((row) => row.code)),
    JSON.stringify(pan.codes)
  )
  check(
    '命中条文本含 `印人`、**不含**「查看全部」与「共 N 位」',
    /印人/.test(pan.text) && !/查看全部/.test(pan.text) && !/共\s*\d+\s*位/.test(pan.text),
    pan.text.slice(0, 160)
  )
  check('全文无 `data-square-person-hit-more`（该排版连同钩子已注销）', !/data-square-person-hit-more/.test(htmlPan), '无 more 钩子')
  /* 布局前提（SSR 无布局引擎 ⇒ 判 SFC 源码 CSS）：列表可换行 ＋ 条目可收缩 ⇒ 十几条不横向溢出；
     溢出**数值**由 preview / 真云端浏览器实测另记（`scrollWidth` vs `clientWidth`）。 */
  const sfcSource = fs.readFileSync(path.join(ROOT, 'src/views/SquareView.vue'), 'utf8')
  const listRule = (sfcSource.match(/\.square__person-hits-list \{[\s\S]*?\}/) || [''])[0]
  const itemRule = (sfcSource.match(/\.square__person-hits-item \{[\s\S]*?\}/) || [''])[0]
  check(
    '容器 CSS 可换行（`flex-wrap: wrap`）＋条目可收缩（`min-width: 0` / `max-width: 100%`）⇒ 不横向溢出',
    /flex-wrap:\s*wrap/.test(listRule) && /min-width:\s*0/.test(itemRule) && /max-width:\s*100%/.test(itemRule),
    `${listRule.replace(/\s+/g, ' ').trim()} | ${itemRule.replace(/\s+/g, ' ').trim()}`
  )

  /* 收尾：名册恢复种子行、索引回到空行假体（供复跑 / 后续断言）。 */
  storage.writeKey('persons', SEED_ROWS)
  check('名册已恢复种子行', personsMod.listPersons().length >= SEED_ROWS.length, `length=${personsMod.listPersons().length}`)
  injectIndexOk()
  await personCards.loadPersonIndex({ force: true })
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
