/**
 * 玺爱 · **「无 `dynasty` 形状」离线自检**（S4-D 新用例）
 * ============================================================================
 * 为什么有这一套：人物 `dynasty` 字段在 S4-D 整体退场（索引行 / 名录行 / 详情视图 /
 * 编辑表单 / 作者候选全去朝代），但**本机镜像与线上存量行仍可能带 `dynasty` 键** —— 真正要
 * 钉住的是**反面**：**行上根本没有 `dynasty` 键**时，四个消费面全部照常出片，
 * 且**不出空括号、不显 `undefined`、不把缺值说成 `—`**。
 *
 * 被测四面（全部走仓内真源，Vite SSR 真编译 ＋ `vue/server-renderer` 真渲染）：
 *   ① **名录徽标** `views/PersonIndexView.vue`：`periodOf` 派生分期徽标（`roster__dyn`）；
 *   ② **命中条标签** `views/SquareView.vue`：`personHitPeriodOf` 派生的 `（生卒 · 分期）`；
 *   ③ **选择器** `components/PersonPicker.vue`：`periodOf` 选中态片段（弹层列表同门，见下）；
 *   ④ **编辑表单** `views/PersonDetailView.vue`：`data-person-edit-field` 字段面恰 13
 *      ＋ 姓名两框同值派生两枚 `*_cht` ＋ `renowned_name`（可编辑面 16；视图输入框由
 *      详情页 UI 另一单补）⇒ 与 `PERSON_EDITABLE_FIELDS` 逐字同集、零朝代输入。
 *
 * 纪律：**零真实网络** —— `setCloudFunctionTransport` 在**装载后立刻**注入：
 *   · `listPersonCards` ⇒ `{ok:true, rows:[]}`（索引就绪、`source:'card'`）；
 *   · 其余 op（含名册水合）⇒ 结构化拒绝 ⇒ `readCollection` 落 `failed` 终态 ⇒ 读**本机镜像**
 *     （正是本套件预置的无 `dynasty` 行）。真密钥同时从环境摘除。
 * 断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/no-dynasty-shape.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/* --------------------------------------------------------------------------- *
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

/** 「脏上屏」三条：`undefined` / 空括号 `（）` / 裸 `null`。 */
function dirtyOf(text) {
  const source = String(text || '')
  return {
    undefinedHits: (source.match(/undefined/g) || []).length,
    emptyParenHits: (source.match(/（）|\(\)/g) || []).length,
    nullHits: (source.match(/(?<![A-Za-z_])null(?![A-Za-z_])/g) || []).length
  }
}

/* --------------------------------------------------------------------------- *
 * 2. 被测真源（Vite SSR 模块图 ⇒ 与页面同一份实现）
 * ------------------------------------------------------------------------- */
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
const personCards = await server.ssrLoadModule('/src/services/personCards.js')
const personsMod = await server.ssrLoadModule('/src/services/persons.js')
const personSearch = await server.ssrLoadModule('/src/services/personSearch.js')
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
/* **本机镜像写口**（`storage.writeKey` 会递增写入代数 ⇒ `db.js::readCollection` 的读缓存失效；
   直接改 localStorage 假体不递增代数 ⇒ 读到旧行 —— 与 `tests/square-person-hits.mjs` 同一条缝）。 */
const storage = await server.ssrLoadModule('/src/data/storage.js')
const { periodLabel } = await server.ssrLoadModule('/src/utils/periodFromYear.js')
const { default: SquareView } = await server.ssrLoadModule('/src/views/SquareView.vue')
const { default: PersonIndexView } = await server.ssrLoadModule('/src/views/PersonIndexView.vue')
const { default: PersonPicker } = await server.ssrLoadModule('/src/components/PersonPicker.vue')

/* **零真实网络**（装载后立刻注入，早于任何水合 / 索引读取）。 */
setCloudFunctionTransport(async (name, data) => {
  if (data && data.op === 'listPersonCards') {
    return { ok: true, result: { ok: true, rows: [], generated_at: 'no-dynasty-shape' } }
  }
  return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: 'no-dynasty-shape: 离线假体（结构化拒绝）' }
})

const { createSSRApp, h } = await import('vue')
const { createRouter, createMemoryHistory, RouterView } = await import('vue-router')
const { renderToString } = await import('vue/server-renderer')

/* --------------------------------------------------------------------------- *
 * 3. **无 `dynasty` 的行**（本用例的形状前提：逐行**没有** `dynasty` 键）
 * ------------------------------------------------------------------------- */
const NO_DYNASTY_ROWS = [
  {
    id: 'PR980000001',
    code: 'PR980000001',
    family_name: '陳',
    given_name: '巨來',
    name_full: '陳巨來',
    birth_year: 1904,
    death_year: 1984,
    courtesy_name: '巨來',
    art_name: '安持',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  },
  {
    id: 'PR980000002',
    code: 'PR980000002',
    family_name: '王',
    given_name: '巨來',
    name_full: '王巨來',
    /* 全无年份 ⇒ 派生不出分期 ⇒ 该片整片不渲染（不留空括号 / `undefined`）。 */
    birth_year: null,
    death_year: null,
    courtesy_name: '',
    art_name: '',
    zhaihao: '',
    cbdb_id: '',
    biehao_text: ''
  }
]

check(
  '形状前提：两行都**没有 `dynasty` 键**（本用例的核心前提）',
  NO_DYNASTY_ROWS.every((row) => !('dynasty' in row)),
  JSON.stringify(NO_DYNASTY_ROWS.map((row) => Object.keys(row).includes('dynasty')))
)

/* --------------------------------------------------------------------------- *
 * 4. 渲染器
 * ------------------------------------------------------------------------- */
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: SquareView },
    { path: '/persons', name: 'persons', component: PersonIndexView },
    { path: '/persons/:code', name: 'person-detail', component: { render: () => null } },
    { path: '/seal/:id', name: 'seal-detail', component: { render: () => null } },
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

/** 单独渲染选择器（弹层默认关闭 ⇒ SSR 出的是**当前选中态**；列表态见下方静态门断言）。 */
async function renderPicker(props) {
  const app = createSSRApp({ setup: () => () => h(PersonPicker, props) })
  const html = await renderToString(app)
  app.unmount()
  return html
}

/** 名册读面离开 `pending`（否则 `listPersons()` 恒空集 ⇒ 名录页 / 命中条都零渲染）。 */
async function waitForRosterSource(timeoutMs = 30000) {
  personsMod.listPersons()
  const started = Date.now()
  for (;;) {
    let state = 'pending'
    try {
      state = cloudbase.cloudBaseReadOf('persons').state
    } catch {
      state = 'failed'
    }
    if (state !== 'pending') return state
    if (Date.now() - started > timeoutMs) return state
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/* 本机镜像写口（集合键 `persons` 经 `storage.writeKey`）。 */
const writeKey = typeof storage.writeKey === 'function' ? storage.writeKey : null

try {
  console.log('\n[0] 被测面装载')
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', cloudbase.cloudBaseConfigured() === true)
  const rosterState = await waitForRosterSource()
  check('名册读取面离开 pending（落 failed 终态 ⇒ 读本机镜像）', rosterState !== 'pending', `state=${rosterState}`)

  if (writeKey) writeKey('persons', NO_DYNASTY_ROWS)
  else localStorageShim.setItem('xiai:v1:persons', JSON.stringify(NO_DYNASTY_ROWS))
  const roster = personsMod.listPersons()
  check('本机镜像无 `dynasty` 行已就位（2 行）', roster.length >= 2, `listPersons().length=${roster.length}`)
  check(
    '读到的行确实无 `dynasty` 键',
    roster.slice(0, 2).every((row) => !row || !('dynasty' in row)),
    JSON.stringify(roster.slice(0, 2).map((row) => (row ? 'dynasty' in row : 'null')))
  )

  const indexLoaded = await personCards.loadPersonIndex({ force: true })
  check('人物索引载入成功（注入假体 ⇒ `source: card`）', indexLoaded && indexLoaded.ok === true, JSON.stringify(indexLoaded))

  /* ---------------- ① 名录徽标 ---------------- */
  console.log('\n[① 名录] 无 `dynasty` 行 ⇒ 派生分期徽标照常、缺值行整片不渲染')
  const htmlRoster = await renderAt('/persons')
  const rosterSlice = (() => {
    const from = htmlRoster.indexOf('data-person-roster')
    if (from === -1) return ''
    const to = htmlRoster.indexOf('roster__collect', from)
    return htmlRoster.slice(from, to === -1 ? undefined : to)
  })()
  const rosterCodes = [...htmlRoster.matchAll(/data-person-code="([^"]*)"/g)].map((m) => m[1])
  const rosterBadges = [...rosterSlice.matchAll(/class="roster__dyn"[^>]*>([^<]*)</g)].map((m) => m[1].trim())
  const rosterDirty = dirtyOf(rosterSlice)
  readings.push(`[①] 名录行 codes=${JSON.stringify(rosterCodes)} | 分期徽标=${JSON.stringify(rosterBadges)}`)
  check('名录两行都渲染（`data-person-code` 恰 2 处）', rosterCodes.length === 2, JSON.stringify(rosterCodes))
  check('有生年行 ⇒ 徽标恰 1 枚、文案 `生于清末`（1904 派生）', JSON.stringify(rosterBadges) === JSON.stringify(['生于清末']), JSON.stringify(rosterBadges))
  check('缺年行 ⇒ 无徽标（整片不渲染，不留空片）', rosterBadges.length === 1)
  check('名录片段零 `undefined` / 零空括号 / 零裸 `null`', rosterDirty.undefinedHits === 0 && rosterDirty.emptyParenHits === 0 && rosterDirty.nullHits === 0, JSON.stringify(rosterDirty))
  check('名录徽标文案必是派生分期（`生于…`/`成于…` 前缀），不是裸朝代名',
    rosterBadges.length === 1 && rosterBadges.every((text) => /^(生于|成于)/.test(text)), JSON.stringify(rosterBadges))
  check('快照提示 DOM 命中 0（CARD 正常 ⇒ `source: card`）', (htmlRoster.match(/data-person-snapshot-notice/g) || []).length === 0)

  /* ---------------- ② 命中条标签 ---------------- */
  console.log('\n[② 命中条] 无 `dynasty` 行 ⇒ 标签 `姓名（生卒 · 分期）`、缺值整段省略')
  const kw = '巨來'
  const expectedRows = personSearch.searchPersons(personSearch.buildPersonIndex(personsMod.listPersons()), kw)
  const expectedLabels = expectedRows.map((row) => {
    const name = personsMod.personName(row) || ''
    const birth = row.birth_year === null || row.birth_year === undefined ? '' : String(row.birth_year)
    const death = row.death_year === null || row.death_year === undefined ? '' : String(row.death_year)
    const life = birth && death ? `${birth}–${death}` : birth || death
    const period = periodLabel(row.mature_year || row.birth_year)
    const parts = [life, period].filter(Boolean)
    return parts.length ? `${name}（${parts.join(' · ')}）` : name
  })
  const htmlHit = await renderAt(`/?q=${encodeURIComponent(kw)}`)
  const hitBlock = (htmlHit.match(/<div[^>]*data-square-person-hits[^>]*>[\s\S]*?<\/div>/) || [''])[0]
  const hitLabels = [...hitBlock.matchAll(/data-square-person-hit-link[^>]*>([^<]*)</g)].map((m) => m[1].trim())
  const hitDirty = dirtyOf(hitBlock)
  readings.push(`[②] 命中条标签=${JSON.stringify(hitLabels)} | 期望=${JSON.stringify(expectedLabels)}`)
  check('命中条容器恰 1 处', (htmlHit.match(/data-square-person-hits(?![-\w])/g) || []).length === 1)
  check('两条命中都渲染（条目恰 2 处）', (hitBlock.match(/data-square-person-hit(?![-\w])/g) || []).length === 2)
  check('标签与独立期望逐字一致', JSON.stringify(hitLabels) === JSON.stringify(expectedLabels), JSON.stringify(hitLabels))
  check(
    '命中条文本不含「共 N 位」/「查看全部」（计数与「查看全部」入口已随全量列出退场）',
    !/查看全部/.test(hitBlock) && !/共\s*\d+\s*位/.test(hitBlock),
    hitBlock.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
  )
  check(
    '标签字面：带年行 `陳巨來（1904–1984 · 清末）`、缺年行 `王巨來`（无空括号）',
    hitLabels.includes('陳巨來（1904–1984 · 清末）') && hitLabels.includes('王巨來'),
    JSON.stringify(hitLabels)
  )
  check('命中条零 `undefined` / 零空括号 / 零裸 `null`', hitDirty.undefinedHits === 0 && hitDirty.emptyParenHits === 0 && hitDirty.nullHits === 0, JSON.stringify(hitDirty))

  /* ---------------- ③ 选择器 ---------------- */
  console.log('\n[③ 选择器] 无 `dynasty` 行 ⇒ 选中态片段照常 / 缺值整片不渲染 ＋ 列表态同门')
  const pickerHtmlWithYear = await renderPicker({ persons: NO_DYNASTY_ROWS, modelValue: 'PR980000001' })
  const pickerHtmlNoYear = await renderPicker({ persons: NO_DYNASTY_ROWS, modelValue: 'PR980000002' })
  const pickerDirtyWith = dirtyOf(pickerHtmlWithYear)
  const pickerDirtyWithout = dirtyOf(pickerHtmlNoYear)
  readings.push(`[③] 选中带年 ⇒ pp__dynasty=${JSON.stringify((pickerHtmlWithYear.match(/class="pp__dynasty"[^>]*>([^<]*)</g) || []).map((s) => s.replace(/^[^>]*>/, '').replace(/<$/, '')))}`)
  check('选中带年行 ⇒ `pp__dynasty` 恰 1 枚、文案 `清末`（`periodLabel(1904)` 派生，非朝代 `清`）', /class="pp__dynasty"[^>]*>清末</.test(pickerHtmlWithYear), (pickerHtmlWithYear.match(/class="pp__dynasty"[^>]*>[^<]*/) || ['(无)'])[0])
  check('选中缺年行 ⇒ `pp__dynasty` 0 枚（整片不渲染，不留空片）', !pickerHtmlNoYear.includes('pp__dynasty'), (pickerHtmlNoYear.match(/pp__dynasty[^>]*/) || ['(无)'])[0])
  check('选择器零 `undefined` / 零空括号 / 零裸 `null`（两种选中态）',
    pickerDirtyWith.undefinedHits === 0 && pickerDirtyWith.emptyParenHits === 0 && pickerDirtyWith.nullHits === 0 &&
    pickerDirtyWithout.undefinedHits === 0 && pickerDirtyWithout.emptyParenHits === 0 && pickerDirtyWithout.nullHits === 0,
    JSON.stringify({ with: pickerDirtyWith, without: pickerDirtyWithout }))
  /* 列表态（弹层 `v-if="open"`，SSR 默认关 ⇒ 点不开）：钉**同一扇门**在三处模板位都在 ——
     选中态 ＋ 分组列表 ＋ 搜索态扁平列表，一律 `v-if="periodOf(...)"`；且组件零朝代读取。 */
  const pickerSrc = fs.readFileSync(path.join(ROOT, 'src/components/PersonPicker.vue'), 'utf8')
  const pickerCode = pickerSrc.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const periodCalls = (pickerCode.match(/periodOf\(/g) || []).length
  const periodGates = (pickerCode.match(/v-if="periodOf\(/g) || []).length
  const periodRenders = (pickerCode.match(/\{\{\s*periodOf\(/g) || []).length
  check('选择器模板三处 `periodOf` 全部 `v-if` 门（选中态 ＋ 分组列表 ＋ 搜索态列表；插值与门同位）',
    periodGates === 3 && periodRenders === 3 && periodCalls === 7,
    `v-if门=${periodGates} 插值=${periodRenders} 总调用=${periodCalls}`)
  check('选择器零朝代读取（`row.dynasty` / `dynasty:` 全 0 处）',
    (pickerCode.match(/(?:row|item|selectedRow|option)\s*\.\s*dynasty|dynasty\s*:/gi) || []).length === 0)

  /* ---------------- ④ 编辑表单 ---------------- */
  console.log('\n[④ 编辑表单] 输入框 13 ＋ 姓名两框派生两键 ＋ `renowned_name`（视图待补）= 可编辑面 16、零朝代输入、零朝代预填')
  const detailSrc = fs.readFileSync(path.join(ROOT, 'src/views/PersonDetailView.vue'), 'utf8')
  const detailCode = detailSrc.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const editFields = [...detailCode.matchAll(/data-person-edit-field="([a-z_]+)"/g)].map((m) => m[1])
  const clientFields = personsMod.PERSON_EDITABLE_FIELDS
  readings.push(`[④] 编辑表单字段=${JSON.stringify(editFields)} | PERSON_EDITABLE_FIELDS=${JSON.stringify(clientFields)}`)
  /* 姓名四键**不设四个输入框**：`family_name_cht` / `given_name_cht` 由「姓 / 名」两框
     **同值派生**（视图内成对分支单点组装：`fields.family_name_cht = family` /
     `fields.given_name_cht = given`）⇒ 表单输入 13 件 ＋ 派生两键 ＝ 15 件；
     **通称 `renowned_name`（2026-12-03 入可编辑面 16）的输入框由详情页 UI 另一单补** ⇒
     本单把「表单未覆盖的键」**逐字钉死为恰此一键**（不是放宽成 ⊆ / 只看个数）：
     视图补上输入框后本条必红、必须回来改判（届时 `EDIT_FORM_GAP` 收成 `[]`）。 */
  const DERIVED_CHT = ['family_name_cht', 'given_name_cht']
  const derivedCht =
    detailCode.includes('fields.family_name_cht = family') &&
    detailCode.includes('fields.given_name_cht = given')
  const coveredFields = [...editFields, ...DERIVED_CHT].sort()
  const EDIT_FORM_GAP = ['renowned_name']
  const uncoveredFields = clientFields.filter((key) => coveredFields.indexOf(key) === -1).sort()
  const strayFields = coveredFields.filter((key) => clientFields.indexOf(key) === -1)
  check('编辑表单输入恰 13 件 ＋ 两枚 `*_cht` 由姓名两框同值派生 ＋ `renowned_name`（视图另一单补框）⇒ 与 `PERSON_EDITABLE_FIELDS`（16 键）逐字同集（差集恰 `renowned_name`、零表外键）',
    editFields.length === 13 &&
      new Set(editFields).size === 13 &&
      derivedCht &&
      clientFields.length === 16 &&
      JSON.stringify(uncoveredFields) === JSON.stringify(EDIT_FORM_GAP) &&
      JSON.stringify(strayFields) === JSON.stringify([]) &&
      JSON.stringify([...coveredFields, ...EDIT_FORM_GAP].sort()) === JSON.stringify([...clientFields].sort()),
    `${editFields.length}+${DERIVED_CHT.length}+${EDIT_FORM_GAP.length} vs ${clientFields.length} | derived=${derivedCht} | gap=${JSON.stringify(uncoveredFields)} | stray=${JSON.stringify(strayFields)}`)
  check('编辑表单零朝代输入（`data-person-edit-field="dynasty"` 0 处）', !editFields.includes('dynasty'))
  check('`PERSON_EDITABLE_FIELDS` 零 `dynasty`（16 键）', clientFields.length === 16 && !clientFields.includes('dynasty'), JSON.stringify(clientFields))
  check('视图转发真源（`EDIT_FIELDS = persons.PERSON_EDITABLE_FIELDS`）', detailCode.includes('const EDIT_FIELDS = persons.PERSON_EDITABLE_FIELDS'))
  check('视图零朝代预填 / 零朝代写值（`next.dynasty` / `editForm.dynasty` / `dynasty:` 全 0 处）',
    (detailCode.match(/next\.dynasty|editForm\.dynasty|dynasty\s*:/gi) || []).length === 0)
} catch (error) {
  failures.push('套件执行异常')
  console.log(`  ✗ 套件执行异常 — ${error && error.stack ? error.stack : error}`)
} finally {
  await server.close()
}

console.log('\n---------------- 读数 ----------------')
for (const line of readings) console.log('  ' + line)
if (asyncNoise.length > 0) console.log(`  (旁路未 await 的水合拒绝 ${asyncNoise.length} 条，不参与判定)`)
console.log(`\n通过 ${passed} / 失败 ${failures.length}`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const item of failures) console.log('  - ' + item)
}
process.exit(failures.length > 0 ? 1 : 0)
