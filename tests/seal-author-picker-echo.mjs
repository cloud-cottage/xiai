/**
 * 玺爱 · **详情页【作者】字段 `PersonPicker` 回显通称优先（prop 默认关）** 离线回归（套件）
 * ============================================================================
 * 为什么单独立档：作者语义读值已全部单点走 `resolveAuthorName`，但**选人控件触发器**
 * （`span.pp__name`）走的是 `personName`（现名链）⇒ 详情页作者选定态会回显现名 `陳斝`。
 * 本单给 `PersonPicker` 加**可选** prop `displayNameOf`（缺省 `null` ＝ 关）：
 *   · 只作用于**当前选中态回显**（`.pp__name` ＋ 字号片的去重判据）；
 *   · **选项列表恒走 `nameOf`（现名）** —— 名单面不是作者展示面，一字不改；
 *   · 全站**只在 `SealDetailView` 的【作者】字段那一处传开**，其余调用点逐字不变。
 *
 * 断言（五组，逐条可机械判负）：
 *   ① **页面级回显**：真编译 `SealDetailView`（探针变体，见下）真渲染、作者已选定
 *      ⇒ `.pp__name` ＝ 通称 `陳巨來`；字号片仍 `巨來`（不把现名当字号漏出去）。
 *   ② **无通称行 ⇒ 现名**：索引行 `renowned_name` 置空重渲染 ⇒ `.pp__name` 回落 `陳斝`。
 *   ③ **负对照（默认关）**：不传 prop 的 `PersonPicker` 回显仍是现名；**传了 prop 选项列表
 *      仍是现名**（回显与名单两面分离）；静态面 `display-name-of` 全站恰 1 处调用点。
 *   ④ **详情页 SSR 全文扫描**：`陳斝` 只允许出现在点名的豁免节点
 *      （`data-author-verify-candidate-name` / `-candidate-value` 候选行 ＋ 审计副行
 *      `data-attr-detail-original` 的「原始值：…」），**其余节点零出现**；
 *      并给一把会响的尺（把一枚 `陳斝` 注入非豁免节点 ⇒ 必须判红）。
 *   ⑤ **静态面**：`displayNameOf` 缺省 `null`、触发器绑 `echoNameOf`、选项绑 `nameOf`。
 *
 * **探针变体（本套件唯一读「弹窗开」状态的手段）**：SSR 首帧所有弹窗 `v-if` 恒关，
 * 而 ①/④ 要读的正是「勘誤弹窗已开＋作者已选」「校驗作者候选」「屬性詳情副行」三个状态。
 * 本套件在 `tests/fixtures/` **生成**两份探针 SFC（源文件一字不改，只翻几个初始 `ref` ＋
 * 把相对导入改指回 `src/`），跑完即删；每处替换都要求**恰命中一次**，源码漂移 ⇒ 直接判红
 * （不会静默渲染成另一个状态）。真源 `src/views/SealDetailView.vue` 与
 * `src/components/PersonPicker.vue` 在本套件里**只读**。
 *
 * 纪律：不改数据（写入只落本套件自己的 localStorage 假体）、零真实网络
 * （传输缝只放行 `listPersonCards`、其余全拒）、不碰云函数、不 commit、跑完删探针；
 * 断言失败 ⇒ 退出码非 0。
 *
 * 用法：node tests/seal-author-picker-echo.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const FIXTURES = path.join(HERE, 'fixtures')
const REAL_VIEW = path.join(ROOT, 'src/views/SealDetailView.vue')
const REAL_PICKER = path.join(ROOT, 'src/components/PersonPicker.vue')
const PROBE_VIEW = path.join(FIXTURES, 'echo-probe-SealDetailView.vue')
const PROBE_PICKER = path.join(FIXTURES, 'echo-probe-PersonPicker-open.vue')

/* --------------------------------------------------------------------------- *
 * 0. 浏览器底座假体（与 `tests/seal-author-link.mjs` 头部逐字同套，不另造第二套）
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
function section(title) {
  console.log(`\n${title}`)
}
const canon = (value) => JSON.stringify(value)

/* --------------------------------------------------------------------------- *
 * 2. 探针变体生成（源文件只读；每处替换恰命中一次，漂移 ⇒ 抛错判红）
 * ------------------------------------------------------------------------- */
function replaceOnce(src, needle, repl, what) {
  const index = src.indexOf(needle)
  if (index < 0) throw new Error(`探针补丁未命中：${what}（${needle}）`)
  if (src.indexOf(needle, index + 1) >= 0) throw new Error(`探针补丁不唯一：${what}（${needle}）`)
  return src.slice(0, index) + repl + src.slice(index + needle.length)
}

function replaceAfter(src, anchor, needle, repl, what) {
  const at = src.indexOf(anchor)
  if (at < 0) throw new Error(`探针锚点未命中：${what}（${anchor}）`)
  const index = src.indexOf(needle, at)
  if (index < 0) throw new Error(`探针补丁未命中：${what}（${needle}）`)
  return src.slice(0, index) + repl + src.slice(index + needle.length)
}

/** 相对导入改指回 `src/`（探针住在 `tests/fixtures/`；只动 `from '../` 形态的说明符）。 */
function repointImports(src) {
  const out = src.replace(/(from\s+')\.\.\//g, '$1../../src/')
  /* 注意：改指后的 `../../src/` 本身也以 `../` 开头 ⇒ 守卫必须排除它，否则恒定假红。 */
  if (/from\s+'\.\.\/(?!\.\.\/src\/)/.test(out)) throw new Error('探针相对导入仍有未改指的 `from \'../`')
  return out
}

const FACE_ID = 'fc-echo-1'
const CODE = 'PR000000310' /* 本地正式印人号（picker `modelValue` / 面行 `author_person_id`）。 */
const CARD_ID = '100000073' /* CARD 九位号（索引行 `person_id` / 本地行 `card_id`）。 */

/** 校驗作者候选行（键面 = `normalizeAuthorCandidate` 收窄后的六键；两处名字位都要露现名）。 */
const CANDIDATE = {
  person_id: CARD_ID,
  display_name: '陳斝',
  matched_field: 'name',
  matched_value: '陳斝',
  score: 1,
  is_current: true
}

function buildProbes() {
  fs.mkdirSync(FIXTURES, { recursive: true })
  /* 先清上一次异常退出可能留下的残件（本套件跑完也会删）。 */
  fs.rmSync(PROBE_VIEW, { force: true })
  fs.rmSync(PROBE_PICKER, { force: true })

  let view = fs.readFileSync(REAL_VIEW, 'utf8')
  view = replaceOnce(view, 'const formOpen = ref(false)', 'const formOpen = ref(true)', '勘誤弹窗开')
  view = replaceOnce(view, `const formFaceId = ref('')`, `const formFaceId = ref('${FACE_ID}')`, '勘誤目标面')
  view = replaceAfter(view, 'const form = reactive({', `  author: '',`, `  author: '${CODE}',`, '作者字段已选定')
  view = replaceOnce(view, 'const authorVerifyOpen = ref(false)', 'const authorVerifyOpen = ref(true)', '校驗作者弹窗开')
  view = replaceOnce(view, `const authorVerifyFaceId = ref('')`, `const authorVerifyFaceId = ref('${FACE_ID}')`, '校驗目标面')
  view = replaceOnce(
    view,
    'const authorVerifyCandidates = ref([])',
    `const authorVerifyCandidates = ref([${JSON.stringify(CANDIDATE)}])`,
    '校驗候选行'
  )
  view = replaceOnce(
    view,
    'const attrDetail = ref(null)',
    `const attrDetail = ref(${JSON.stringify({
      faceId: FACE_ID,
      key: 'author',
      label: '作者',
      value: '陳巨來',
      original: '原始值：陳斝',
      source: '已採納勘誤（1 條）',
      pending: '0 條'
    })})`,
    '屬性詳情副行（审计原始值）'
  )
  fs.writeFileSync(PROBE_VIEW, repointImports(view), 'utf8')

  /* 弹层列表态探针：只把 `PersonPicker` 的 `open` 初值翻成 `true`（SSR 首帧才渲染得出选项）。 */
  let picker = fs.readFileSync(REAL_PICKER, 'utf8')
  picker = replaceOnce(picker, 'const open = ref(false)', 'const open = ref(true)', '选择器弹层开')
  fs.writeFileSync(PROBE_PICKER, repointImports(picker), 'utf8')

  return {
    viewBytes: fs.statSync(PROBE_VIEW).size,
    pickerBytes: fs.statSync(PROBE_PICKER).size
  }
}

/* --------------------------------------------------------------------------- *
 * 3. 场景数据（全部落**本套件自己的** localStorage 假体；不碰仓内数据）
 * ------------------------------------------------------------------------- */
const STAMP = 'AAAAX'

const SEAL_ROW = {
  sealGroupId: 'g-aaaax',
  stamp_id: STAMP,
  seal_name: '陳巨來私印',
  transcription: '',
  dynasty: '清',
  seal_type: '私印',
  seal_style: '朱文',
  material: '石',
  asset_kind: 'SEAL',
  review_status: 'APPROVED',
  author: '陳斝'
}

const FACE_ROW = {
  id: FACE_ID,
  sealId: STAMP,
  stamp_id: STAMP,
  kind: 'FACE',
  face_image_id: null,
  material: '石',
  edge_image_ids: [],
  seal_name: '陳巨來私印',
  dynasty: '清',
  seal_type: '私印',
  face_style: '',
  /* 面行作者引用：`PR` 号 ＋ 旧 `author` 文本（现名），与上一手实测口径同形。 */
  author_person_id: CODE,
  author: '陳斝',
  transcription: '',
  source: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z'
}

/** 本地名册两行：① 有通称的人（`card_id` 指向索引行 ⇒ 合并后带 `renowned_name`）；② 无通称。 */
const PERSON_WITH = {
  id: CODE,
  code: CODE,
  card_id: CARD_ID,
  family_name: '陳',
  given_name: '斝',
  name_full: '陳斝',
  /* 字号片走**本地行**的三数组（`rowWithCardAttributes` 只搬单值键）⇒ 触发器会印出字号片。 */
  courtesy_names: ['巨來']
}
const PERSON_OTHER = {
  id: 'PR000000902',
  code: 'PR000000902',
  card_id: '100000074',
  family_name: '吳',
  given_name: '讓之',
  name_full: '吳讓之'
}

/** CARD 索引行两行：① 现名 `陳斝` ＋ 通称 `陳巨來`（有鉴别力）；② 现名 `吳讓之`、通称空串。 */
const INDEX_ROWS_WITH = [
  {
    person_id: CARD_ID,
    name: '陳斝',
    family_name: '陳',
    given_name: '斝',
    family_name_cht: '陳',
    given_name_cht: '斝',
    courtesy_name: '巨來',
    art_name: '',
    renowned_name: '陳巨來'
  },
  {
    person_id: '100000074',
    name: '吳讓之',
    family_name: '吳',
    given_name: '讓之',
    family_name_cht: '吳',
    given_name_cht: '讓之',
    courtesy_name: '',
    art_name: '',
    renowned_name: ''
  }
]
/** ② 的索引面：同一批行、通称整列置空（**缺值形状走空串**，与 `renowned-name-from-card` R3 同尺）。 */
const INDEX_ROWS_BLANK = INDEX_ROWS_WITH.map((row) => ({ ...row, renowned_name: '' }))

/* --------------------------------------------------------------------------- *
 * 4. 零真实网络：传输缝**只放行 `listPersonCards`**，其余全拒（印 / 面 / 名册读本机镜像）
 * ------------------------------------------------------------------------- */
let indexRows = INDEX_ROWS_WITH
function injectTransport(setCloudFunctionTransport) {
  setCloudFunctionTransport(async (name, data) => {
    if (data && data.op === 'listPersonCards') {
      return { ok: true, result: { ok: true, rows: indexRows, generated_at: 'ssr-test' } }
    }
    return { ok: false, reason: 'STORAGE_UNAVAILABLE', message: 'ssr-test: 本套件不联网（除人物索引外全拒）' }
  })
}

/* --------------------------------------------------------------------------- *
 * 5. 被测真源（Vite SSR 模块图 ⇒ 与页面**同一份**实现）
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
const storage = await server.ssrLoadModule('/src/data/storage.js')
const db = await server.ssrLoadModule('/src/data/db.js')
const sealsSvc = await server.ssrLoadModule('/src/services/seals.js')
const { default: PersonPicker } = await server.ssrLoadModule('/src/components/PersonPicker.vue')

const { createSSRApp, h } = await import('vue')
const { createMemoryHistory, createRouter, RouterView } = await import('vue-router')
const { renderToString } = await import('vue/server-renderer')

/* --------------------------------------------------------------------------- *
 * 6. 探针装载（先生成文件，再进 SSR 模块图）
 * ------------------------------------------------------------------------- */
const probeSizes = buildProbes()
const { default: ProbeView } = await server.ssrLoadModule(PROBE_VIEW)
const { default: PickerOpenProbe } = await server.ssrLoadModule(PROBE_PICKER)

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'square', component: { render: () => null } },
    { path: '/seal/:id', name: 'seal-detail', component: ProbeView },
    { path: '/persons', name: 'persons', component: { render: () => null } },
    { path: '/persons/:code', name: 'personDetail', component: { render: () => null } },
    { path: '/login', name: 'login', component: { render: () => null } },
    { path: '/:pathMatch(.*)*', name: 'not-found', redirect: { name: 'square' } }
  ]
})

/** 真渲染详情页（探针变体）；SSR 会把模板注释逐字吐出 ⇒ 先剥注释再交探针。 */
async function renderSeal() {
  const app = createSSRApp({ setup: () => () => h(RouterView) })
  app.use(router)
  await router.push(`/seal/${STAMP}`)
  await router.isReady()
  const html = await renderToString(app)
  return html.replace(/<!--[\s\S]*?-->/g, '')
}

/** 单独渲染一个选择器（回显态：弹层默认关 ⇒ 出的就是当前选中态）。 */
async function renderPicker(component, props) {
  const app = createSSRApp({ setup: () => () => h(component, props) })
  return renderToString(app)
}

/** `.pp__name` 回显文案（列表为空 ⇒ `null`）。 */
function echoTextOf(html) {
  const hits = [...html.matchAll(/class="pp__name"[^>]*>([^<]*)</g)].map((m) => m[1].trim())
  return hits.length === 1 ? hits[0] : hits.length === 0 ? null : `${hits.length}×${hits.join('|')}`
}
/** 选项名列表（弹层探针用）。 */
function optionNamesOf(html) {
  return [...html.matchAll(/class="pp__option-name"[^>]*>([^<]*)</g)].map((m) => m[1].trim())
}

/* --------------------------------------------------------------------------- *
 * 7. 全文扫描器（④ 单点；对注释已剥的 HTML 逐枚 `陳斝` 判「所在开标签」）
 * ------------------------------------------------------------------------- */
const EXEMPT_HOOKS = ['data-author-verify-candidate-name', 'data-author-verify-candidate-value', 'data-attr-detail-original']

function scanName(html, needle) {
  const hits = []
  let from = 0
  for (;;) {
    const at = html.indexOf(needle, from)
    if (at < 0) break
    const openStart = html.lastIndexOf('<', at)
    const openEnd = html.indexOf('>', at)
    const tag = openStart >= 0 && openEnd > openStart ? html.slice(openStart, openEnd + 1) : ''
    const hook = EXEMPT_HOOKS.find((name) => tag.includes(name)) || null
    hits.push({ at, hook, tag: tag.slice(0, 160) })
    from = at + needle.length
  }
  return hits
}

/* --------------------------------------------------------------------------- *
 * 8. 断言
 * ------------------------------------------------------------------------- */
try {
  console.log('\n[0] 被测面装载')
  check('云开关在场（`.env.production` ⇒ 注入假体可达 `callCloudFunction`）', cloudbase.cloudBaseConfigured() === true)
  check(
    '探针变体已生成（视图 / 选择器各一份，跑完即删）',
    probeSizes.viewBytes > 1000 && probeSizes.pickerBytes > 1000,
    `view=${probeSizes.viewBytes}B picker=${probeSizes.pickerBytes}B`
  )

  injectTransport(setCloudFunctionTransport)

  /* 播种三步（次序即根因，与 `tests/seal-author-link.mjs` 同口径）。 */
  db.listSealRows() /* ① 起水合（本次读回 `[]`，不落种子）。 */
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
  check('读取面离开 pending（传输全拒 ⇒ 落 `failed` ⇒ 读本机镜像）', state !== 'pending', `state=${state}`)

  db.listSealRows() /* ③ 落定后先落种子标记，随后被本套假行覆盖。 */
  storage.writeKey(storage.STORAGE_KEYS.seals, [SEAL_ROW])
  storage.writeKey(storage.STORAGE_KEYS.faces, [FACE_ROW])
  storage.writeKey(storage.STORAGE_KEYS.persons, [PERSON_WITH, PERSON_OTHER])
  check('本机印章假行已就位（`getSealById(AAAAX)` 命中）', !!sealsSvc.getSealById(STAMP))
  check('本机印面假行已就位', Array.isArray(sealsSvc.listFacesOf(STAMP)) && sealsSvc.listFacesOf(STAMP).length === 1)

  const loaded = await personCards.loadPersonIndex({ force: true })
  check(
    '人物索引载入成功（注入 2 行：通称 `陳巨來` ／ 通称空串）',
    loaded && loaded.ok === true && personCards.personIndexReady() === true,
    canon(loaded)
  )

  const merged = personsMod.listPersons().find((row) => row.card_id === CARD_ID) || null
  check('本地行合并 CARD 属性后在场 `renowned_name`', !!merged && merged.renowned_name === '陳巨來', canon(merged && { id: merged.id, name: personsMod.personName(merged), renowned_name: merged.renowned_name }))
  check('数据面前提：`personName`（现名）＝ `陳斝`', personsMod.personName(merged) === '陳斝', canon(personsMod.personName(merged)))
  check('数据面前提：`preferredPersonName`（通称优先）＝ `陳巨來`', db.preferredPersonName(merged) === '陳巨來', canon(db.preferredPersonName(merged)))
  check('数据面前提：`personDisplayName` 本体仍是现名（未被改）', db.personDisplayName(merged) === '陳斝', canon(db.personDisplayName(merged)))

  /* ---------------- ① 页面级：作者字段 picker 回显＝通称 ---------------- */
  section('[①] 作者字段 picker 回显（探针真渲染详情页：勘誤弹窗开 ＋ 作者已选定）')
  const htmlWith = await renderSeal()
  readings.push(`[①] pp__name => ${JSON.stringify(echoTextOf(htmlWith))}`)
  readings.push(`[①] 通称出现 ${((htmlWith.match(/陳巨來/g)) || []).length} 处 ／ 现名出现 ${((htmlWith.match(/陳斝/g)) || []).length} 处`)
  check('探针真的渲染出开窗态（`data-correction-field="author"` 在场 ⇒ 不是拿未打补丁的页面糊弄）', htmlWith.includes('data-correction-field="author"'))
  check('作者字段选择器已选定（`data-person-current="PR000000310"`）', htmlWith.includes(`data-person-current="${CODE}"`))
  check('① 触发器 `pp__name` ＝ 通称 `陳巨來`（不再是现名）', echoTextOf(htmlWith) === '陳巨來', JSON.stringify(echoTextOf(htmlWith)))
  check('字号片仍是 `巨來`（没把现名当字号漏出去、也没重复印通称）', /class="pp__art"[^>]*>巨來</.test(htmlWith))
  check('字号片里零 `陳斝`', !/class="pp__art"[^>]*>[^<]*陳斝/.test(htmlWith))

  /* ---------------- ④ 详情页 SSR 全文扫描（豁免位点名） ---------------- */
  section('[④] 详情页 SSR 全文扫描：`陳斝` 只允许落在点名的豁免节点')
  const hits = scanName(htmlWith, '陳斝')
  const byHook = {}
  hits.forEach((hit) => {
    const key = hit.hook || '(非豁免)'
    byHook[key] = (byHook[key] || 0) + 1
  })
  readings.push(`[④] 陳斝 出现 ${hits.length} 处 ⇒ ${canon(byHook)}`)
  readings.push(`[④] 陳巨來 出现 ${((htmlWith.match(/陳巨來/g)) || []).length} 处`)
  check(
    '候选行两处名字位各恰 1 处 `陳斝`（`-candidate-name` / `-candidate-value`）',
    byHook['data-author-verify-candidate-name'] === 1 && byHook['data-author-verify-candidate-value'] === 1,
    canon(byHook)
  )
  check('审计副行 `data-attr-detail-original`（「原始值：陳斝」）恰 1 处', byHook['data-attr-detail-original'] === 1, canon(byHook))
  check('非豁免节点零 `陳斝`（合计恰 3 处、全在豁免位）', hits.length === 3 && hits.every((hit) => hit.hook), canon(byHook))
  check('页面确实在展示通称（`陳巨來` ≥ 4 处：属性值格 / 提示语 / 触发器 / 属性詳情）', (htmlWith.match(/陳巨來/g) || []).length >= 4, String((htmlWith.match(/陳巨來/g) || []).length))
  /* 尺子会响：往非豁免节点注入一枚 `陳_GRAVE`…（同字）⇒ 扫描器必须报红。 */
  const mutated = htmlWith.replace('class="pp__caret"', 'class="pp__caret">陳斝<')
  const mutatedHits = scanName(mutated, '陳斝')
  check(
    '负对照（变异）：把一枚 `陳斝` 注入非豁免节点 ⇒ 扫描器读到 1 处非豁免（尺子会响）',
    mutatedHits.filter((hit) => !hit.hook).length === 1,
    canon(mutatedHits.filter((hit) => !hit.hook).map((hit) => hit.tag))
  )

  /* ---------------- ② 无通称行 ⇒ 回落现名 ---------------- */
  section('[②] 无通称行（索引 `renowned_name` 置空重载）⇒ 回显回落现名 `陳斝`')
  indexRows = INDEX_ROWS_BLANK
  const reloaded = await personCards.loadPersonIndex({ force: true })
  check('索引已按「通称空串」重载', reloaded && reloaded.ok === true, canon(reloaded))
  const mergedBlank = personsMod.listPersons().find((row) => row.card_id === CARD_ID) || null
  check('合并行 `renowned_name` 已是空串', !!mergedBlank && mergedBlank.renowned_name === '', canon(mergedBlank && mergedBlank.renowned_name))
  check('数据面前提：`preferredPersonName` 回落现名 `陳斝`', db.preferredPersonName(mergedBlank) === '陳斝', canon(db.preferredPersonName(mergedBlank)))
  const htmlBlank = await renderSeal()
  readings.push(`[②] pp__name => ${JSON.stringify(echoTextOf(htmlBlank))}`)
  check('② 触发器 `pp__name` ＝ 现名 `陳斝`（通称缺 ⇒ 不编造、回落现名）', echoTextOf(htmlBlank) === '陳斝', JSON.stringify(echoTextOf(htmlBlank)))
  /* 复位（后续组按通称态读）。 */
  indexRows = INDEX_ROWS_WITH
  await personCards.loadPersonIndex({ force: true })

  /* ---------------- ③ 负对照：默认关 / 名单面不动 ---------------- */
  section('[③] 负对照：不传 prop 回显现名；传了 prop 选项名单仍是现名')
  const personsNow = personsMod.referablePersons()
  const baseProps = { modelValue: CODE, persons: personsNow, personName: personsMod.personName, label: '作者' }

  const htmlDefault = await renderPicker(PersonPicker, baseProps)
  readings.push(`[③a] 默认（不传 prop）pp__name => ${JSON.stringify(echoTextOf(htmlDefault))}`)
  check('③a 不传 `displayNameOf` ⇒ 回显仍是现名 `陳斝`（默认关，行为逐字未变）', echoTextOf(htmlDefault) === '陳斝', JSON.stringify(echoTextOf(htmlDefault)))
  check('③a 默认态字号片仍 `巨來`（原判据未被改写）', /class="pp__art"[^>]*>巨來</.test(htmlDefault))

  const htmlPropOn = await renderPicker(PersonPicker, { ...baseProps, displayNameOf: db.preferredPersonName })
  readings.push(`[③b] 传 prop pp__name => ${JSON.stringify(echoTextOf(htmlPropOn))}`)
  check('③b 传 `displayNameOf` ⇒ 组件级回显 ＝ 通称 `陳巨來`（prop 生效面单点）', echoTextOf(htmlPropOn) === '陳巨來', JSON.stringify(echoTextOf(htmlPropOn)))

  const optsDefault = optionNamesOf(await renderPicker(PickerOpenProbe, baseProps))
  const optsPropOn = optionNamesOf(await renderPicker(PickerOpenProbe, { ...baseProps, displayNameOf: db.preferredPersonName }))
  readings.push(`[③c] 选项（默认）=> ${canon(optsDefault)}`)
  readings.push(`[③d] 选项（传 prop）=> ${canon(optsPropOn)}`)
  check('③c 弹层选项列表在场（探针变体真渲染得出列表态）', optsDefault.length >= 2, canon(optsDefault))
  check('③d **传了 prop 选项仍是现名**（名单面零改动）', optsDefault.length > 0 && optsDefault.every((name) => name === '陳斝' || name === '吳讓之'), canon(optsPropOn))
  check('③e 传 / 不传 prop 的选项列表**逐字相同**（prop 只碰回显、不碰名单）', canon(optsDefault) === canon(optsPropOn), `${canon(optsDefault)} vs ${canon(optsPropOn)}`)
  check('③f 选项里没有通称（`陳巨來` 零命中 ⇒ 名单面确实没被通称污染）', !optsDefault.includes('陳巨來') && !optsPropOn.includes('陳巨來'))

  /* ---------------- ⑤ 静态面 ---------------- */
  section('[⑤] 静态面：prop 默认关 ＋ 全站唯一调用点 ＋ 选项仍绑 `nameOf`')
  const pickerSrc = fs.readFileSync(REAL_PICKER, 'utf8')
  check('`displayNameOf` 缺省 `null`（默认关）', /displayNameOf:\s*\{\s*type:\s*Function,\s*default:\s*null\s*\}/.test(pickerSrc))
  check('触发器回显绑 `echoNameOf(selectedRow)`', /class="pp__name">\{\{ echoNameOf\(selectedRow\) \}\}/.test(pickerSrc))
  check('选项名仍绑 `nameOf(row)`（名单面单点未动）', /class="pp__option-name">\{\{ nameOf\(row\) \}\}/.test(pickerSrc))
  check('字号片判据走 `artVisibleOf`（未传 prop 时与旧判据逐字同值）', /v-if="artVisibleOf\(selectedRow\)"/.test(pickerSrc))

  /* 全站 `<PersonPicker` 调用点扫描：`display-name-of` 恰 1 处、且在 SealDetailView。 */
  const callSites = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(vue|js|mjs)$/.test(entry.name)) {
        const src = fs.readFileSync(full, 'utf8')
        let at = src.indexOf('<PersonPicker')
        while (at >= 0) {
          callSites.push({ file: path.relative(ROOT, full), line: src.slice(0, at).split('\n').length })
          at = src.indexOf('<PersonPicker', at + 1)
        }
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  const withProp = callSites.filter((site) => {
    const src = fs.readFileSync(path.join(ROOT, site.file), 'utf8')
    return /display-name-of/.test(src)
  })
  readings.push(`[⑤] <PersonPicker 调用点 ${callSites.length} 处：${canon(callSites.map((s) => s.file))}`)
  readings.push(`[⑤] 含 display-name-of 的文件：${canon([...new Set(withProp.map((s) => s.file))])}`)
  check('全站 `<PersonPicker` 调用点 ≥ 3 处（默认关的覆盖面有实质）', callSites.length >= 3, String(callSites.length))
  check(
    '含 `display-name-of` 的文件恰 1 个 ＝ `src/views/SealDetailView.vue`（只在作者字段那一处传开）',
    [...new Set(withProp.map((s) => s.file))].length === 1 && withProp[0].file === 'src/views/SealDetailView.vue',
    canon([...new Set(withProp.map((s) => s.file))])
  )
  const viewSrc = fs.readFileSync(REAL_VIEW, 'utf8')
  check('详情页传的是数据层单点 `preferredPersonName`（不另写通称判定）', /:display-name-of="preferredPersonName"/.test(viewSrc))
  check('真源视图未被探针改写（`formOpen` 初值仍 `false`）', /const formOpen = ref\(false\)/.test(viewSrc))
  check('真源选择器未被探针改写（`open` 初值仍 `false`）', /const open = ref\(false\)/.test(pickerSrc))
  check('`personDisplayName` 本体零改动（仍只由 `data/db.js` 单点派生）', db.personDisplayName(mergedBlank) === '陳斝')
} catch (error) {
  failures.push('套件执行异常')
  console.log(`  ✗ 套件执行异常 — ${error && error.stack ? error.stack : error}`)
} finally {
  setCloudFunctionTransport(null)
  await server.close()
  /* 探针是本套件的临时件：无论成败一律删干净。 */
  try {
    fs.rmSync(PROBE_VIEW, { force: true })
    fs.rmSync(PROBE_PICKER, { force: true })
  } catch (error) {
    console.log(`  ! 探针清理失败（请手工删除 tests/fixtures/echo-probe-*.vue）：${error && error.message}`)
  }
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
