/**
 * 玺爱 · **保存后「用提交 patch 叠值」离线自检**（`PersonDetailView` 属性盖回缺陷的回归套件）
 * ============================================================================
 * 钉住的缺陷（S4 起）：`updatePerson` 回包 `row` ＝ `projectPersonEditRow(本地 xiai_persons
 * 舊行)` ＋ `updated_at` —— 自 S4 起本地行**不落属性** ⇒ 回包行带的是**保存前的旧属性**、
 * `*_cht` 常为 `null`。若保存后拿它当属性真源叠回 `editOverlay`，就会
 *   · 把刚改的姓名 / 字段**盖回旧值**；
 *   · 把 `family_name_cht` / `given_name_cht` **置成 `null`**（页首「姓 / 名」整项消失）。
 *
 * 本套件两面（全部走仓内真源：Vite SSR 真编译 ＋ 真跑视图 `setup()` ＋ 真调 `saveEdit`）：
 *   · **静态**：保存路径**零** `result.row` 消费、叠值只认 `overlayFromPatch(fields)`、
 *     仍强制重读；`data-action="person-edit"` / `-dialog` / `-field` / `-error` / `-cancel` /
 *     `-save` / `-feedback` 七钩子一件不少；「姓 / 名」两框 ＋ 「姓與名不可全空」校验在场。
 *   · **行为**：真开窗 → 改「姓」→ 真发 `updatePerson`（回包给的是**旧值 + `*_cht: null`
 *     的脏行**）⇒ 断言 ① 下发载荷四键同值；② `editOverlay` 恰 ＝ 提交 patch（未动键不入、
 *     零 `null`）；③ 保存后页面值 ＝ 保存值、`*_cht` 非 `null`；④ 未动字段取自**强制重读**行。
 *
 * 纪律：**零真实网络**（`setCloudFunctionTransport` 注入假体：`getPersonCard` ⇒ 保存前/后两版行、
 * `updatePerson` ⇒ 脏回包行、其余 ⇒ 管理员令牌）；`XIAI_NO_REAL_CARD=1` 哨兵先落；
 * 断言失败 ⇒ 退出码非 0；**不改被测件、不碰云函数、不 commit**。
 *
 * 用法：node tests/person-edit-save-patch.mjs
 */
process.env.XIAI_NO_REAL_CARD = '1'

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

const canon = (value) => JSON.stringify(value)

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
const cloudbase = await server.ssrLoadModule('/src/data/cloudbase.js')
const cloudbaseAuth = await server.ssrLoadModule('/src/data/cloudbaseAuth.js')
const session = await server.ssrLoadModule('/src/data/session.js')
const writeFace = await server.ssrLoadModule('/src/data/writeFaceMode.js')
const persons = await server.ssrLoadModule('/src/services/persons.js')
const personCards = await server.ssrLoadModule('/src/services/personCards.js')
const { default: PersonDetailView } = await server.ssrLoadModule('/src/views/PersonDetailView.vue')

const { createSSRApp, h } = await import('vue')
const { createMemoryHistory, createRouter } = await import('vue-router')
const { renderToString } = await import('@vue/server-renderer')

/* --------------------------------------------------------------------------- *
 * 3. 场景数据：保存前的权威行 / 保存后的权威行 / **脏回包行**（旧值 ＋ `*_cht: null`）
 * ------------------------------------------------------------------------- */
const CODE = 'PR980000001'
const ADMIN_USER = { id: 'u-offline-admin', phone: '13000000001', role: 'admin', nickname: '離線管理員' }

/** 保存前：CARD 权威行（页面预填基线来自它）。 */
const PRE_ROW = {
  person_id: '900000001',
  name: '陳巨來',
  family_name: '陳',
  family_name_cht: '陳',
  given_name: '巨來',
  given_name_cht: '巨來',
  courtesy_name: '巨來',
  courtesy_names: ['巨來'],
  courtesy_alt_names: [],
  art_name: '',
  art_names: [],
  zhaihao: '',
  zhaihao_alts: [],
  biehao_text: '',
  native_place: '浙江',
  biography: '',
  birth_year: null,
  death_year: null,
  mature_year: null,
  cbdb_id: '',
  tags: []
}
/** 保存后：服务端**先写 CARD**（⑤-b）⇒ 强制重读应读到新姓。 */
const POST_ROW = Object.assign({}, PRE_ROW, {
  name: '新姓巨來',
  family_name: '新姓',
  family_name_cht: '新姓'
})
/**
 * **脏回包行**（`updatePerson` 回包 `row` 的真实形状）：属性仍来自**保存前的本地旧行** ——
 * 姓是旧值、`*_cht` 为 `null`、未动的 `native_place` 也丢了（本地行不落属性）。
 */
const STALE_ROW = {
  person_id: '900000001',
  family_name: '陳',
  family_name_cht: null,
  given_name: '巨來',
  given_name_cht: null,
  courtesy_name: '巨來',
  courtesy_alt_names: null,
  art_name: null,
  zhaihao: null,
  zhaihao_alts: null,
  biehao_text: null,
  native_place: null,
  birth_year: null,
  death_year: null,
  mature_year: null,
  biography: null,
  _id: 'doc-1',
  updated_at: '2026-12-03T00:00:00.000Z'
}

let detailRow = PRE_ROW
const verifyPayloads = []

/* --------------------------------------------------------------------------- *
 * 4. 零真实网络：传输缝（读 ⇒ 两版权威行；写 ⇒ 脏回包行；其余 ⇒ 管理员令牌）
 * ------------------------------------------------------------------------- */
setCloudFunctionTransport(async (name, data) => {
  const payload = data && typeof data === 'object' ? data : {}
  if (payload.op === 'getPersonCard') {
    return { ok: true, result: { ok: true, person: detailRow, source: 'card' } }
  }
  if (payload.action === 'verify') {
    verifyPayloads.push(payload.payload)
    /* 服务端顺序硬定：CARD 先写成功 ⇒ 才落本地指针 ⇒ 重读读到新值。 */
    detailRow = POST_ROW
    return {
      ok: true,
      result: { ok: true, row: STALE_ROW, changed: ['family_name', 'family_name_cht'], authority: 'SERVER' }
    }
  }
  return {
    ok: true,
    result: {
      ok: true,
      token: 'offline-admin-token',
      expiresAt: Math.floor(Date.now() / 1000) + 900,
      issuedAt: Math.floor(Date.now() / 1000),
      ttlSeconds: 900,
      sub: 'offline-sub',
      uid: 'u-offline-admin',
      ver: '1'
    }
  }
})

/* 写面形态强制云端 ＋ 管理员会话 ＋ 平台凭据假体（口径照 `verify-person-multi-field.mjs`）。 */
const modeNow = writeFace.setWriteFaceModeOverride('cloud')
cloudbaseAuth.setOtpAuthProvider(async () => ({
  async getSession() {
    return { data: { session: { access_token: 'offline-platform-credential', is_anonymous: false } } }
  },
  async getLoginState() {
    return { credentials: { access_token: 'offline-platform-credential' } }
  }
}))
session.setUser(ADMIN_USER)

/* --------------------------------------------------------------------------- *
 * 5. 跑真视图：`PersonDetailView.setup()`（SSR 内取绑定）⇒ 真开窗、真保存
 * ------------------------------------------------------------------------- */
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: { render: () => null } },
    { path: '/persons/:code', name: 'persons', component: { render: () => null } },
    { path: '/persons/:code/detail', name: 'person-detail', component: { render: () => null } },
    { path: '/:pathMatch(.*)*', name: 'not-found', redirect: { name: 'square' } }
  ]
})

let B = null
const Host = {
  setup() {
    B = PersonDetailView.setup({}, { attrs: {}, slots: {}, emit() {}, expose() {} })
    return () => h('div')
  }
}

try {
  console.log('\n[0] 被测面装载')
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', cloudbase.cloudBaseConfigured() === true)
  check('写面形态覆盖为 cloud（否则 adminWriteGate 本地早退、载荷发不出去）', 'cloud', modeNow)

  const app = createSSRApp(Host)
  app.use(router)
  await router.push(`/persons/${CODE}`)
  await router.isReady()
  await renderToString(app)
  check('视图 `setup()` 跑通（拿到 `saveEdit` / `editOverlay` / `person` 等绑定）', !!B && typeof B.saveEdit === 'function')

  await B.fetchDetail()
  check('详情读到（`source: card`、命中行就位）', B.detail.value && B.detail.value.ok === true, `source=${B.detail.value && B.detail.value.source}`)
  check('管理员渲染门放行（`canEditPersonInfo`）', B.canEditPerson.value === true)

  /* ---------------- A. 静态：保存路径的叠值来源 ---------------- */
  console.log('\n[A] 静态：保存后叠值只认提交 patch，回包 `row` 零消费')
  const viewSrc = fs.readFileSync(path.join(ROOT, 'src/views/PersonDetailView.vue'), 'utf8')
  const viewCode = viewSrc
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n')
  const hookCount = (needle) => (viewCode.match(new RegExp(needle, 'g')) || []).length
  readings.push(`[A] result.row 消费=${(viewCode.match(/result\.row/g) || []).length} | overlayFromPatch(fields)=${(viewCode.match(/overlayFromPatch\(fields\)/g) || []).length}`)

  check('剥注释后 `result.row` 消费恰 0 处（回包行不再当属性真源）', (viewCode.match(/result\.row/g) || []).length === 0)
  check('剥注释后 `pickEditableRow(result.row)` 恰 0 处', (viewCode.match(/pickEditableRow\(result\.row\)/g) || []).length === 0)
  check('保存成功 ⇒ `overlayFromPatch(fields)`（提交 patch）恰 1 处', (viewCode.match(/overlayFromPatch\(fields\)/g) || []).length === 1)
  check('保存后仍强制重读（`await fetchDetail()` 在 `saveEdit` 内）', (viewCode.match(/await fetchDetail\(\)/g) || []).length >= 1)
  check('叠值仍按 `EDIT_FIELDS` 白名单收口（`pickEditableRow` 被 `overlayFromPatch` 复用）', viewCode.includes('const picked = pickEditableRow(patch)'))

  /* 七钩子 ＋ 两框 ＋ 校验（一件不少）。 */
  const hooks = {
    'data-action="person-edit"': hookCount('data-action="person-edit"'),
    'data-person-edit-dialog': hookCount('data-person-edit-dialog'),
    'data-person-edit-field': hookCount('data-person-edit-field="([a-z_]+)"'),
    'data-person-edit-error': hookCount('data-person-edit-error'),
    'data-person-edit-cancel': hookCount('data-person-edit-cancel'),
    'data-person-edit-save': hookCount('data-person-edit-save'),
    'data-person-edit-feedback': hookCount('data-person-edit-feedback')
  }
  readings.push(`[A] 钩子=${JSON.stringify(hooks)}`)
  check('`data-action="person-edit"` 恰 1 处', hooks['data-action="person-edit"'] === 1)
  check('`data-person-edit-dialog` 恰 1 处', hooks['data-person-edit-dialog'] === 1)
  check('`data-person-edit-field` 恰 13 处（两框 ＋ 11 件单行/多行）', hooks['data-person-edit-field'] === 13, String(hooks['data-person-edit-field']))
  check('`data-person-edit-error` / `-cancel` / `-save` / `-feedback` 各 1 处', hooks['data-person-edit-error'] === 1 && hooks['data-person-edit-cancel'] === 1 && hooks['data-person-edit-save'] === 1 && hooks['data-person-edit-feedback'] === 1, JSON.stringify(hooks))
  check('两框真源在场（`family_name` / `given_name` 两个输入框）', hooks['data-person-edit-field'] >= 1 && viewSrc.includes('data-person-edit-field="family_name"') && viewSrc.includes('data-person-edit-field="given_name"'))
  check('「姓與名不可全空」前端校验保留（两框全空 ⇒ 零请求）', viewSrc.includes("'姓與名不可全空'") && viewSrc.includes("if (family === '' && given === '')"))
  check('姓名非空侧 plain ＋ `*_cht` 同值两键一起送（四键真源在 CARD）', viewSrc.includes('fields.family_name_cht = family') && viewSrc.includes('fields.given_name_cht = given'))

  /* ---------------- B. 行为：真开窗 → 改姓 → 真保存 ---------------- */
  console.log('\n[B] 行为：真跑 `saveEdit`，回包给脏行（旧值 ＋ `*_cht: null`）')
  check('脏回包行前提真实（`family_name_cht === null` 且 `family_name` 是旧值）',
    STALE_ROW.family_name_cht === null && STALE_ROW.family_name === '陳',
    canon({ family_name_cht: STALE_ROW.family_name_cht, family_name: STALE_ROW.family_name }))

  B.openEdit()
  check('开窗预填基线 ＝ 保存前权威行（姓 陳 / 名 巨來）',
    B.editForm.family_name === '陳' && B.editForm.given_name === '巨來',
    canon({ family: B.editForm.family_name, given: B.editForm.given_name }))

  B.editForm.family_name = '新姓'
  await B.saveEdit()

  const patch = B.editOverlay.value ? B.editOverlay.value.fields : null
  readings.push(`[B] 下发载荷=${JSON.stringify(verifyPayloads[0])} | overlay=${JSON.stringify(patch)} | feedback=${B.editFeedback.value}`)
  check('保存跑通（`ok` ⇒ 反馈行 `已儲存 2 項變更`）', B.editFeedback.value === '已儲存 2 項變更', B.editFeedback.value)
  check('服务端真收到了提交面（一次 `updatePerson` 下发）', verifyPayloads.length === 1, String(verifyPayloads.length))
  check('下发载荷：`family_name` ＋ `family_name_cht` 同值「新姓」（未动的名不送）',
    verifyPayloads[0] && verifyPayloads[0].family_name === '新姓' && verifyPayloads[0].family_name_cht === '新姓' && !('given_name' in verifyPayloads[0]),
    canon(verifyPayloads[0]))
  check('叠值来源 ＝ 提交 patch（`editOverlay.fields` 恰 {family_name, family_name_cht}）',
    canon(Object.keys(patch || {}).sort()) === canon(['family_name', 'family_name_cht']),
    canon(patch))
  check('叠值逐字 ＝ 保存值（`family_name` ＝ `family_name_cht` ＝「新姓」）',
    patch && patch.family_name === '新姓' && patch.family_name_cht === '新姓', canon(patch))
  check('叠值零 `null`（`*_cht` 不被置空；未动键不入 ⇒ 不会把别人的新值盖回）',
    !!patch && Object.keys(patch).every((key) => patch[key] !== null && patch[key] !== undefined))
  check('回包脏行没进叠值层（`native_place` / `given_name_cht` 等一律不在）',
    !!patch && !('native_place' in patch) && !('given_name_cht' in patch) && !('courtesy_name' in patch))

  const shown = B.detail.value && B.detail.value.ok === true ? B.detail.value.person : null
  readings.push(`[B] 保存后页面行=${canon(shown && { family_name: shown.family_name, family_name_cht: shown.family_name_cht, given_name: shown.given_name, given_name_cht: shown.given_name_cht, native_place: shown.native_place })}`)
  check('保存后页面「姓」＝ 保存值（不被旧值盖回）', B.person.value && B.person.value.family === '新姓', B.person.value && B.person.value.family)
  check('保存后页面行 `family_name_cht` ＝「新姓」且非 `null`',
    !!shown && shown.family_name_cht === '新姓' && shown.family_name_cht !== null, canon(shown && shown.family_name_cht))
  check('未动的「名」不被盖（`given_name_cht` 仍「巨來」、非 `null`）',
    !!shown && shown.given_name_cht === '巨來' && shown.given_name !== null, canon(shown && { given_name: shown.given_name, given_name_cht: shown.given_name_cht }))
  check('页首取值链出片（`person.family` / `person.given` 皆非空）',
    !!B.person.value && B.person.value.family === '新姓' && B.person.value.given === '巨來',
    canon({ family: B.person.value && B.person.value.family, given: B.person.value && B.person.value.given }))
  check('未动字段取自**强制重读**行（`native_place` ＝「浙江」，回包行是 `null` ⇒ 证明没拿回包行叠）',
    !!shown && shown.native_place === '浙江', canon(shown && shown.native_place))

  /* 保存后再手动重取一次（用户刷新页面的路径）：值仍一致、`*_cht` 仍非 null。 */
  await B.fetchDetail()
  const shown2 = B.detail.value && B.detail.value.ok === true ? B.detail.value.person : null
  check('保存后再重取（刷新页面路径）：页面值仍 ＝ 保存值、`*_cht` 仍非 `null`',
    !!shown2 && shown2.family_name === '新姓' && shown2.family_name_cht === '新姓' && shown2.given_name_cht === '巨來',
    canon(shown2 && { family_name: shown2.family_name, family_name_cht: shown2.family_name_cht, given_name_cht: shown2.given_name_cht }))
  check('取值链单点未变（`personFamilyNameOf` / `personGivenNameOf` 出的就是页面两框）',
    personCards.personFamilyNameOf(shown2) === '新姓' && personCards.personGivenNameOf(shown2) === '巨來')

  /* 反面探针：把**脏回包行**当属性真源会怎样（证明本套件确实逮得住原缺陷）。 */
  const dirtyOverlay = Object.assign({}, shown2, STALE_ROW)
  check('反面探针：若拿回包 `row` 叠值 ⇒ 「姓」退回旧值「陳」、`*_cht` 变 `null`（原缺陷形态）',
    personCards.personFamilyNameOf(dirtyOverlay) === '陳' && dirtyOverlay.family_name_cht === null,
    canon({ family: personCards.personFamilyNameOf(dirtyOverlay), cht: dirtyOverlay.family_name_cht }))
} catch (error) {
  failures.push('套件执行异常')
  console.log(`  ✗ 套件执行异常 — ${error && error.stack ? error.stack : error}`)
} finally {
  setCloudFunctionTransport(null)
  cloudbaseAuth.setOtpAuthProvider(null)
  writeFace.setWriteFaceModeOverride(null)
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
