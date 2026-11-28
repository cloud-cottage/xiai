#!/usr/bin/env node
/**
 * 玺爱 · **印人多值字段（数组欄）归一**离线自检
 * ============================================================================
 * **本地、离线、零网络、零生产读写、零浏览器**（localStorage / window 假体 ＋ 云函数传输缝注入）。
 * 被测件只有 `src/services/persons.js` 的真源导出（**直接 import，不复制任何语义**）：
 * `normalizePersonMultiValue`（纯函数）＋ `PERSON_MULTI_VALUE_FIELDS`（多值字段表）
 * ＋ `updatePersonInfo`（唯一写面，端到端组包面）。
 *
 * 覆盖（逐条硬口）：
 *   A  **归一纯函数真实回值**：多行文本串 ⇒ 数组（尾空行吃掉）；`''` ⇒ `[]`；`null` ⇒ `null`；
 *      已是数组 ⇒ 逐项 trim 去空且**保序**；`\r\n` 同吃；全空白行 ⇒ `[]`（＝清除）；
 *      幂等（预填 `join('\n')` → 拆项来回不漂移）；非字符串标量按既有分支当字符串。
 *   B  **静态接线（读真源）**：多值字段表恰 `{courtesy_alt_names, zhaihao_alts}` 且与服务端
 *      `PERSON_EDIT_ARRAY_LIMITS` **同集合**（不立第二套）；`biehao_text` / `biography`
 *      **绝不在**多值表里（多行**文本**栏不许被拆成数组）；归一函数**恰 1 处调用点**
 *      （单点收口在 `updatePersonInfo`）；视图仍按字串组包、**视图零归一调用**。
 *   C  **端到端组包（注入传输缝，真调 `updatePersonInfo`）**：断言**真正下发到云函数的载荷**
 *      —— `zhaihao_alts` 是数组、`courtesy_alt_names: ''` 是 `[]`（＝清除）、
 *      `biehao_text` 仍是**字符串**、未传的键不出现在载荷里；回包走通、`ok === true`。
 *
 * 纪律：不打印任何令牌 / 手机号原文（只给长度与指纹）；断言失败 ⇒ 退出码 1；
 * **不改任何被测件、不碰云函数、零网络**。
 */
/* **测试环境保护哨兵（硬防线）**：本套件绝不碰真实 CARD / 云端。 */
process.env.XIAI_NO_REAL_CARD = '1'

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/* ---------------------------------------------------------------- 0. 浏览器假体
   必须在 `import()` 任何 `src/**` 模块**之前**落好（本文件对 src 一律用动态 import）。 */
const memory = new Map()
const localStorageShim = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => {
    memory.set(key, String(value))
  },
  removeItem: (key) => {
    memory.delete(key)
  },
  clear: () => memory.clear()
}
globalThis.localStorage = localStorageShim
globalThis.window = globalThis.window || {}
globalThis.window.localStorage = localStorageShim
globalThis.window.addEventListener = () => {}
globalThis.window.removeEventListener = () => {}

/* ---------------------------------------------------------------- 1. 断言骨架 */
let total = 0
let passed = 0
const failedIds = []
let currentSection = 'A'

function canon(value) {
  if (value === undefined) return '"__undefined__"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canon(value[key])}`)
    .join(',')}}`
}

function check(id, testCase, expected, actual) {
  total += 1
  const pass = canon(expected) === canon(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  console.log(JSON.stringify({ id, section: currentSection, case: testCase, pass, expected, actual }))
}
const section = (name) => {
  currentSection = name
  console.log(JSON.stringify({ section: name }))
}
const fingerprint = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 12)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------------------------------------------------------------- 2. 被测件真源 */
const persons = await import('../src/services/persons.js')
const session = await import('../src/data/session.js')
const writeFace = await import('../src/data/writeFaceMode.js')
const cloudbaseFn = await import('../src/data/cloudbaseFn.js')
const cloudbaseAuth = await import('../src/data/cloudbaseAuth.js')

const normalize = persons.normalizePersonMultiValue
const MULTI_FIELDS = persons.PERSON_MULTI_VALUE_FIELDS

check('A0', '归一函数与多值字段表确为导出面（真源 import，非复制）', { fn: 'function', fields: true }, { fn: typeof normalize, fields: Array.isArray(MULTI_FIELDS) && MULTI_FIELDS.length === 2 })

/* ===========================================================================
   A. 归一纯函数的真实回值
   =========================================================================== */
section('A')
check('A1', "字符串 '二金蜨堂\\n苦兼室\\n' ⇒ ['二金蜨堂','苦兼室']（尾空行吃掉、保序）", ['二金蜨堂', '苦兼室'], normalize('二金蜨堂\n苦兼室\n'))
check('A2', "'' ⇒ []（＝清除，与「空串 / 空数组 ＝ 清除」同义）", [], normalize(''))
check('A3', 'null ⇒ null（传 null 即清除，服务端语义原样保留）', null, normalize(null))
check('A4', "已是数组 ⇒ 逐项 trim 去空且保序 [' 乙 ', '', '甲', '  '] ⇒ ['乙','甲']", ['乙', '甲'], normalize([' 乙 ', '', '甲', '  ']))
check('A5', "'\\r\\n' 换行同吃（CRLF）⇒ ['甲','乙']", ['甲', '乙'], normalize('甲\r\n乙'))
check('A6', '全空白行 ⇒ []（等价清除）', [], normalize('  \n \t \n'))
check('A7', 'undefined ⇒ null（与既有单值分支同义）', null, normalize(undefined))
check('A8', '非字符串标量按既有分支当字符串（数字 123 ⇒ ["123"]）', ['123'], normalize(123))
check('A9', '数组项里的 null / undefined ⇒ 去空', ['甲'], normalize(['甲', null, undefined]))
check('A10', '幂等：预填 join("\\n") → 拆项 → 逐字不变（来回不漂移）', ['二金蜨堂', '苦兼室'], normalize(['二金蜨堂', '苦兼室'].join('\n')))
check('A11', '幂等：归一结果再归一逐字不变', canon(normalize('甲\n 乙 \n')), canon(normalize(normalize('甲\n 乙 \n'))))

/* ===========================================================================
   B. 静态接线（读真源；不改被测件）
   =========================================================================== */
section('B')
const PERSONS_SRC = read('src/services/persons.js')
const VIEW_SRC = read('src/views/PersonDetailView.vue')
const OPS_SRC = read('cloudfunctions/xiai-admin-token/lib/ops.js')

/** 剥注释（口径照 `verify-person-update.mjs`）—— 注释里逐字写着这些标识符，不剥会把说明当实码。 */
function stripComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n')
}
const PERSONS_CLEAN = stripComments(PERSONS_SRC)

/* 服务端真源键集（只读，不改云函数）。 */
const limitsBlock = (OPS_SRC.match(/PERSON_EDIT_ARRAY_LIMITS\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/) || [, ''])[1]
const SERVER_ARRAY_KEYS = (limitsBlock.match(/([a-z_]+)\s*:/g) || []).map((x) => x.replace(/[\s:]/g, '')).sort()

check('B1', '多值字段表恰 {courtesy_alt_names, zhaihao_alts}', ['courtesy_alt_names', 'zhaihao_alts'], [...MULTI_FIELDS].sort())
check('B2', '与服务端 PERSON_EDIT_ARRAY_LIMITS **同集合**（不立第二套）', canon(SERVER_ARRAY_KEYS), canon([...MULTI_FIELDS].sort()))
check('B3', 'biehao_text（多行文本串）绝不在多值表 ⇒ 绝不会被拆成数组', true, MULTI_FIELDS.indexOf('biehao_text') === -1)
check('B4', 'biography（多行文本串）绝不在多值表', true, MULTI_FIELDS.indexOf('biography') === -1)
check('B5', '归一函数定义恰 1 处（剥注释后）', 1, PERSONS_CLEAN.split('export function normalizePersonMultiValue(').length - 1)
check('B6', '归一函数**调用点恰 1 处**（单点收口，且落在 updatePersonInfo 内）', true, (() => {
  const withoutDef = PERSONS_CLEAN.replace('export function normalizePersonMultiValue(', '')
  const calls = withoutDef.split('normalizePersonMultiValue(').length - 1
  const defIdx = PERSONS_SRC.indexOf('export function normalizePersonMultiValue(')
  /* 调用点按 `= normalizePersonMultiValue(` 取（**避开定义行自身也含 `normalizePersonMultiValue(value)`**）。 */
  const callIdx = PERSONS_SRC.indexOf('= normalizePersonMultiValue(value)')
  const updIdx = PERSONS_SRC.indexOf('export async function updatePersonInfo(')
  return calls === 1 && defIdx !== -1 && callIdx !== -1 && updIdx !== -1 && callIdx > updIdx
})())
check('B7', '视图仍按字串组包（saveEdit 里 String(editForm[key]) 恰 1 处）', 1, VIEW_SRC.split('String(editForm[key])').length - 1)
check('B8', '视图**零归一调用**（拆项只在服务层，视图不自拆）', 0, stripComments(VIEW_SRC).split('normalizePersonMultiValue').length - 1)
check('B9', '视图 saveEdit 注释已改准（数组欄送多行文本、由服务层单点拆项）', true, VIEW_SRC.includes('服務層單點收口') && VIEW_SRC.includes('多行文本字串'))
check('B10', '服务层注释点名单点拆项（`数组欄单点拆项` 在 updatePersonInfo 内）', true, PERSONS_SRC.indexOf('**数组欄单点拆项**') > PERSONS_SRC.indexOf('export async function updatePersonInfo('))

/* ===========================================================================
   C. 端到端组包（注入传输缝 ⇒ 看真正下发给云函数的载荷）
   =========================================================================== */
section('C')
const OFFLINE_PHONE = '13000000001'
const ADMIN_USER = { id: 'u-offline-admin', phone: OFFLINE_PHONE, role: 'admin', nickname: '離線管理員' }
const calls = []

/* 形态强制云端（否则 adminWriteGate 在本地形态早退，载荷根本发不出去）。 */
const modeNow = writeFace.setWriteFaceModeOverride('cloud')
check('C0', '写面形态覆盖为 cloud（否则本地形态早退、载荷发不出去）', 'cloud', modeNow)

/* 平台会话凭据假体（只换「auth 实例从哪来」，不改任何判定）。 */
cloudbaseAuth.setOtpAuthProvider(async () => ({
  async getSession() {
    return { data: { session: { access_token: 'offline-platform-credential', is_anonymous: false } } }
  },
  async getLoginState() {
    return { credentials: { access_token: 'offline-platform-credential' } }
  }
}))
session.setUser(ADMIN_USER)
check('C1', '管理员会话已就位（渲染门 `canEditPersonInfo` 放行）', true, persons.canEditPersonInfo(undefined, 'PR000000571'))

/* 云函数传输缝：issue ⇒ 发一枚内存令牌；verify ⇒ 记下载荷、回权威行。 */
cloudbaseFn.setCloudFunctionTransport(async (name, data) => {
  const payload = data && typeof data === 'object' ? data : {}
  calls.push({ name, action: payload.action, op: payload.op, payload: payload.payload })
  if (payload.action === 'verify') {
    return {
      ok: true,
      result: {
        ok: true,
        row: { person_id: 'PR000000571' },
        changed: ['zhaihao_alts', 'courtesy_alt_names', 'biehao_text'],
        authority: 'SERVER'
      }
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

/* 场景 1：视图真实组包形态 —— 两个数组欄送多行文本串、多行文本欄送整串、第三键未传。 */
const RESULT_1 = await persons.updatePersonInfo({
  person_id: 'PR000000571',
  zhaihao_alts: '二金蜨堂\n苦兼室\n',
  courtesy_alt_names: '',
  biehao_text: '別號一\n別號二'
})
const VERIFY_CALL_1 = calls.find((entry) => entry.action === 'verify')
const SENT_1 = (VERIFY_CALL_1 && VERIFY_CALL_1.payload) || null

check('C2', '端到端跑通（服务端权威行回传 ⇒ ok:true）', true, RESULT_1.ok === true)
check('C3', '确有一次 `verify` 下发（载荷真的到了云函数调用层）', true, VERIFY_CALL_1 !== undefined)
check('C4', "zhaihao_alts 多行文本串 ⇒ **数组** ['二金蜨堂','苦兼室']", ['二金蜨堂', '苦兼室'], SENT_1 && SENT_1.zhaihao_alts)
check('C5', "courtesy_alt_names '' ⇒ **[]**（＝清除，不再是被拒的字符串）", [], SENT_1 && SENT_1.courtesy_alt_names)
check('C6', 'biehao_text 仍是**字符串**（多行文本栏绝不能被拆成数组）', '別號一\n別號二', SENT_1 && SENT_1.biehao_text)
check('C7', '未传的键不出现在载荷里（未传 ＝ 不改）', true, SENT_1 !== null && !('name' in SENT_1) && !('biography' in SENT_1) && !('zhaihao' in SENT_1))
check('C8', 'person_id 逐字透传', 'PR000000571', SENT_1 && SENT_1.person_id)
check('C9', '载荷零身份类键（不夹带 uid / role）', true, SENT_1 !== null && !('uid' in SENT_1) && !('role' in SENT_1))

/* 场景 2：null ＝ 清除 与 已是数组 两条既有语义原样透传。 */
calls.length = 0
const RESULT_2 = await persons.updatePersonInfo({ person_id: 'PR000000571', zhaihao_alts: null, courtesy_alt_names: ['甲', ' 乙 '] })
const SENT_2 = ((calls.find((entry) => entry.action === 'verify') || {}).payload) || null
check('C10', 'zhaihao_alts null ⇒ 载荷仍是 null（清除语义不被改写）', null, SENT_2 && SENT_2.zhaihao_alts)
check('C11', "已是数组 ⇒ 逐项 trim（['甲',' 乙 '] ⇒ ['甲','乙']）", ['甲', '乙'], SENT_2 && SENT_2.courtesy_alt_names)
check('C12', '场景 2 也跑通', true, RESULT_2.ok === true)

/* 收尾：清注入缝（不影响同进程后续套件）。 */
cloudbaseFn.setCloudFunctionTransport(null)
cloudbaseAuth.setOtpAuthProvider(null)
writeFace.setWriteFaceModeOverride(null)

/* ---------------------------------------------------------------- 汇总 */
console.log(JSON.stringify({ summary: { total, passed, failed: total - passed, failed_ids: failedIds, sample_fingerprint: fingerprint('offline-harness') } }))
if (failedIds.length > 0) process.exit(1)
