#!/usr/bin/env node
/**
 * 玺爱 · **人工智能修復入口落位（印面影像卡内 · 与【刪除】同排）** 回归套件（离线静态）
 * ==============================================================================
 * 单：`/seal/:id` 详情页把 `data-admin-action="ai-enhance-face"` 的【人工智能修復】按钮
 *     从**印面块标题旁**的 `.face-block__admin-actions` 挪进 **`figure[data-face-image-card]`
 *     影像卡片内部**、紧跟管理员影像级【刪除】（`data-action="image-delete"`）之后同级同排。
 * 理由：修復的对象是**那张印面影像（img）**，不是印面 / 印章本身 ⇒ 入口随影像卡走。
 *
 * 扫描口径（照本仓既有套件 `verify-admin-buttons.mjs` / `verify-attr-panel.mjs`）：
 *   · **先剥注释再判**（`<!-- -->` / `/* *\/`；引号感知、保留偏移与换行）—— 产品件注释里
 *     逐字写着 `data-admin-action="ai-enhance-face"` 等「解释性字样」，不剥会把说明当实码。
 *   · 开标签解析**引号感知**：属性值里的 `>`（如 `v-if="… > 0"`）不得当标签结束。
 *   · 落位按 **元素范围**（开标签 → 配对闭标签）判，**不按行号**（行号随并行单漂移）。
 *
 * 判据分段：
 *   A 落位：按钮开标签落在 `figure[data-face-image-card]` 范围内、**不在**
 *     `class="face-block__admin-actions"` 范围内；其**同级**紧跟 `data-action="image-delete"`
 *     （其间只有空白，无第三个元素）；属性与文案逐字不变（`class` / `type` /
 *     `:data-face-id` / `:title` / `:aria-label` / `@click` / `<AdminBadge />` / 文案）；
 *     `figure` 的 `v-if="face.face_image_id"` 在场 ⇒ 按钮不必重复写该条件。
 *     **A6（本单新增）**：按钮**右侧同排**的档位下拉 `<select data-ai-enhance-model>`（admin-only
 *     同门、选项恰两项、`v-model` 组件级 ref、`@click` 把所选值传进 `openAiEnhance(face, model)`）。
 *   B 不可动项：全仓 `[data-admin-action]` 仍**恰 12 值**；`verify-admin-buttons.mjs` 的
 *     `ADMIN_GATES` 仍 **11 门**；`canAiEnhanceFace` 门后紧跟的 class 仍带 `btn--admin`
 *     （与 `verify-admin-buttons` B3 **同一把尺子**：`v-if="gate(?![A-Za-z0-9_$])` 后 320 字内
 *     取 `class=`；**本单该门出现恰 2 次** —— 按钮与档位下拉，两次都须带 `btn--admin`）；
 *     弹窗面 `data-admin-dialog="ai-enhance-face"` / `openAiEnhance(face, …)` 调用点 /
 *     `function openAiEnhance(` 各 1；标题栏内其余四枚按钮一枚不少。
 *   C 变异负对照（C1〜C2）：判据必须会响（只在**内存副本**上改，不写被测件）。
 *     另有一次**真盘变异**（真改 `SealDetailView.vue` → 跑本套必红 → 按 sha256 还原）
 *     在本单验收里执行，读数随回件交付。
 *
 * 零网络、零浏览器、零生产读写；只读 `src/**` 与 `scripts/verify-admin-buttons.mjs`。
 */
import fs from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const ROOT = path.resolve(HERE, '..')
const VIEW_REL = 'src/views/SealDetailView.vue'
const SERVICE_REL = 'src/services/aiEnhance.js'
const ADMIN_BTNS_REL = 'scripts/verify-admin-buttons.mjs'

/** 被搬按钮的钩子（全仓该值恰 1 处出现在模板实码里）。 */
const AI_HOOK = 'data-admin-action="ai-enhance-face"'
/** 影像卡内的同级【刪除】钩子（`data-action` 族，不进 `[data-admin-action]`）。 */
const DEL_HOOK = 'data-action="image-delete"'
/** 标题旁那排（按钮**不得**落此范围）。 */
const BAR_CLASS = 'class="face-block__admin-actions"'
/** 影像卡片标记（按钮**必须**落此 `figure` 范围内）。 */
const CARD_ATTR = 'data-face-image-card'

/* 全仓 `[data-admin-action]` 冻结表（与 `verify-attr-panel` G1 / `verify-sidebar-nav` S6a 同源）。 */
const ADMIN_ACTION_EXPECTED = [
  'ai-enhance-face',
  'correction-accept',
  'correction-reject',
  'edit-ai-upstream',
  'edit-fixed-attributes',
  'edit-invite-reward',
  'edit-seal-attributes',
  'export-seal-data',
  'person-import-review',
  'person-proposal-review',
  'replace-face-image',
  'upload-seal'
]

/* ---------------------------------------------------------------- 断言骨架 */
const results = []
let failures = 0
const sectionStats = {}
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

function check(id, desc, expected, actual) {
  const pass = canon(expected) === canon(actual)
  if (!pass) failures += 1
  const stat = sectionStats[currentSection] || (sectionStats[currentSection] = { total: 0, failed: 0 })
  stat.total += 1
  if (!pass) stat.failed += 1
  results.push({ id, desc, pass, expected, actual })
  console.log(JSON.stringify({ id, case: desc, pass, expected, actual }))
}

const section = (id, title) => {
  currentSection = id
  console.log(JSON.stringify({ section: id, title }))
}
const sorted = (arr) => [...arr].slice().sort()
const countOf = (text, needle) => text.split(needle).length - 1
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* --------------------------------------------- 去注释（引号感知，保留偏移） */
function stripComments(text) {
  const chars = [...text]
  const blank = (from, to) => {
    for (let k = Math.max(0, from); k < Math.min(to, chars.length); k += 1) {
      if (chars[k] !== '\n') chars[k] = ' '
    }
  }
  let i = 0
  while (i < chars.length) {
    const c = chars[i]
    if (c === '<' && chars[i + 1] === '!' && chars[i + 2] === '-' && chars[i + 3] === '-') {
      let j = i + 4
      while (j < chars.length && !(chars[j] === '-' && chars[j + 1] === '-' && chars[j + 2] === '>')) j += 1
      blank(i, j + 3)
      i = j + 3
      continue
    }
    if (c === '/' && chars[i + 1] === '*') {
      let j = i + 2
      while (j < chars.length && !(chars[j] === '*' && chars[j + 1] === '/')) j += 1
      blank(i, j + 2)
      i = j + 2
      continue
    }
    // 引号串：整段跳过（防脚本里的 `/*` 字面量把尾巴吃掉）
    if (c === "'" || c === '"' || c === '`') {
      const quote = c
      let j = i + 1
      while (j < chars.length) {
        if (chars[j] === '\\') {
          j += 2
          continue
        }
        if (chars[j] === quote) break
        j += 1
      }
      i = j + 1
      continue
    }
    i += 1
  }
  return chars.join('')
}

/* ------------------------------------------------- 开标签解析（引号感知） */
/** 从 `start`（指向 `<`）引号感知地找该开标签结束的 `>`；未闭合返回 -1。 */
function tagEndAt(text, start) {
  if (text[start] !== '<') return -1
  let i = start + 1
  let quote = null
  while (i < text.length) {
    const c = text[i]
    if (quote) {
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === quote) quote = null
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c
    } else if (c === '>') {
      return i
    }
    i += 1
  }
  return -1
}

/** 含 `marker` 的那个元素开标签：回溯到最近的 `<`，引号感知取到 `>`。 */
function openTagOf(text, marker) {
  const at = text.indexOf(marker)
  if (at < 0) return null
  const lt = text.lastIndexOf('<', at)
  if (lt < 0) return null
  const gt = tagEndAt(text, lt)
  if (gt < 0) return null
  return { start: lt, end: gt, raw: text.slice(lt, gt + 1) }
}

/** `figure[data-face-image-card]` 的范围（开标签 → 首个 `</figure>`）。 */
function cardRange(text) {
  const open = openTagOf(text, CARD_ATTR)
  if (!open) return null
  const closeAt = text.indexOf('</figure>', open.end)
  if (closeAt < 0) return null
  return { open, innerStart: open.end + 1, innerEnd: closeAt }
}

/** `.face-block__admin-actions` 的范围（按 `<div` / `</div>` 配对，防嵌套误判）。 */
function barRange(text) {
  const open = openTagOf(text, BAR_CLASS)
  if (!open) return null
  let depth = 1
  const re = /<div\b|<\/div>/g
  re.lastIndex = open.end + 1
  let m
  while ((m = re.exec(text))) {
    if (m[0] === '</div>') {
      depth -= 1
      if (depth === 0) return { open, innerStart: open.end + 1, innerEnd: m.index }
    } else {
      depth += 1
    }
  }
  return null
}

/** `<button …data-admin-action="ai-enhance-face" …>` 的开/闭标签位置（剥注释后文本）。 */
function aiButton(clean) {
  const open = openTagOf(clean, AI_HOOK)
  if (!open) return null
  const closeAt = clean.indexOf('</button>', open.end)
  if (closeAt < 0) return null
  return { open, closeAt, closeEnd: closeAt + '</button>'.length, inner: clean.slice(open.end + 1, closeAt) }
}

function deleteButton(clean) {
  const open = openTagOf(clean, DEL_HOOK)
  if (!open) return null
  const closeAt = clean.indexOf('</button>', open.end)
  if (closeAt < 0) return null
  return { open, closeAt, closeEnd: closeAt + '</button>'.length }
}

/* ============================ 判据：纯函数（便于 C 段变异复用） ============ */
function judge(raw) {
  const clean = stripComments(raw)
  const card = cardRange(clean)
  const bar = barRange(clean)
  const ai = aiButton(clean)
  const del = deleteButton(clean)
  const tag = ai ? ai.open.raw : ''
  const attr = (name) => {
    const m = tag.match(new RegExp(`${name}="([^"]*)"`))
    return m ? m[1] : null
  }
  const inCard = !!(ai && card && ai.open.start > card.innerStart && ai.closeAt < card.innerEnd)
  const inBar = !!(ai && bar && ai.open.start >= bar.innerStart && ai.open.start < bar.innerEnd)
  const delInCard = !!(del && card && del.open.start > card.innerStart && del.closeAt < card.innerEnd)
  const afterDelete = !!(ai && del && ai.open.start > del.closeEnd)
  const gap = afterDelete ? clean.slice(del.closeEnd, ai.open.start) : null
  const inner = ai ? ai.inner : ''
  /* `verify-admin-buttons` B3 同一把尺子：`v-if="gate(?![A-Za-z0-9_$])` 后 320 字内取 `class=`。 */
  const gateRe = /v-if="canAiEnhanceFace(?![A-Za-z0-9_$])/
  const gateHit = clean.match(gateRe)
  const gateClass = gateHit
    ? (clean.slice(gateHit.index, gateHit.index + 320).match(/class="([^"]*)"/) || [])[1] ?? null
    : null
  /* 全部命中处的 class（本单该门恰 2 次：按钮 ＋ 档位下拉 ⇒ 两处都须带 `btn--admin`）。 */
  const gateClassesAll = []
  const gateReAll = /v-if="canAiEnhanceFace(?![A-Za-z0-9_$])/g
  let gateMatch = null
  while ((gateMatch = gateReAll.exec(clean)) !== null) {
    const cls = clean.slice(gateMatch.index, gateMatch.index + 320).match(/class="([^"]*)"/)
    gateClassesAll.push(cls ? cls[1] : null)
  }
  const barSlice = bar ? clean.slice(bar.innerStart, bar.innerEnd) : ''
  /* A6（本单）：按钮右侧的档位下拉 —— 按元素范围取（开标签 → `</select>`），不按行号。 */
  const modelSel = openTagOf(clean, 'data-ai-enhance-model')
  const modelSelClose = modelSel ? clean.indexOf('</select>', modelSel.end) : -1
  const modelSelTag = modelSel ? modelSel.raw : ''
  const modelSelInner = modelSel && modelSelClose >= 0 ? clean.slice(modelSel.end + 1, modelSelClose) : ''
  return {
    aiHookHits: countOf(clean, AI_HOOK),
    cardFound: !!card,
    barFound: !!bar,
    inCard,
    inBar,
    delInCard,
    afterDelete,
    gapOnlyWs: gap !== null && /^\s*$/.test(gap),
    gapHasTag: gap !== null && /<[a-z]/i.test(gap),
    cls: attr('class'),
    type: attr('type'),
    dataFaceId: /:data-face-id="face\.id"/.test(tag),
    title: attr(':title'),
    aria: attr(':aria-label'),
    click: /@click="openAiEnhance\(face\)"/.test(tag),
    gateVif: attr('v-if'),
    badgeCount: countOf(inner, '<AdminBadge'),
    label: inner.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(),
    cardVif: card ? (card.open.raw.match(/v-if="([^"]*)"/) || [])[1] ?? null : null,
    gateClass,
    gateClassesAll,
    barButtonCount: countOf(barSlice, '<button'),
    barHasCorrection: barSlice.includes('data-action="face-correction-multi"'),
    barHasEditFixed: barSlice.includes('data-admin-action="edit-fixed-attributes"'),
    barHasReplace: barSlice.includes('data-admin-action="replace-face-image"'),
    barHasSetBase: barSlice.includes('data-action="set-base-face"'),
    dialogHits: countOf(clean, 'data-admin-dialog="ai-enhance-face"'),
    clickSites: countOf(clean, '@click="openAiEnhance(face)"'),
    fnDef: countOf(clean, 'function openAiEnhance('),
    /* A6（本单）：按钮右侧的档位下拉。 */
    modelSelectHits: countOf(clean, 'data-ai-enhance-model'),
    modelSelectGate: (modelSelTag.match(/v-if="([^"]*)"/) || [])[1] ?? null,
    modelSelectVModel: /v-model="aiEnhanceRunModel"/.test(modelSelTag),
    modelSelectDisabledGate: /:disabled="aiEnhanceStatus !== 'confirm'"/.test(modelSelTag),
    modelSelInDialog: !!(modelSel && clean.indexOf('data-admin-dialog="ai-enhance-face"') >= 0 &&
      modelSel.start > clean.indexOf('data-admin-dialog="ai-enhance-face"')),
    modelOptionCount: countOf(modelSelInner, '<option'),
    modelOptionsFromConst: countOf(modelSelInner, ':value="aiEnhance.AI_ENHANCE_MODEL_'),
    modelRefHits: countOf(viewSrc, 'const aiEnhanceModel = ref('),
    modelRunRefHits: countOf(viewSrc, 'const aiEnhanceRunModel = ref('),
    modelSelInCard: !!(modelSel && card && modelSel.start > card.innerStart && modelSelClose < card.innerEnd),
    modelSelAfterAi: !!(modelSel && ai && modelSel.start > ai.closeEnd)
  }
}

/* ------------------------------------------------ 变异（只在内存副本上改） */
/** 同 `openTagOf`，但**逐个候选**校验回溯到的开标签真是 `<tag>` ——
 *  源码注释里逐字写着 `data-action="image-delete"`，按裸字面量取会切到注释上（变异假绿）。 */
function openTagOfType(text, marker, tagName) {
  const re = new RegExp(`^<${tagName}\\b`)
  let from = 0
  for (;;) {
    const at = text.indexOf(marker, from)
    if (at < 0) return null
    from = at + 1
    const lt = text.lastIndexOf('<', at)
    if (lt < 0 || !re.test(text.slice(lt, lt + tagName.length + 8))) continue
    const gt = tagEndAt(text, lt)
    if (gt < 0) continue
    return { start: lt, end: gt, raw: text.slice(lt, gt + 1) }
  }
}
/** 取被搬按钮在**源码**里的整块（开标签 → 配对 `</button>`）。
 *  `data-admin-action="ai-enhance-face"` 在源码里还出现在文件头的块注释（入口说明）里
 *  ⇒ 必须**逐个候选**校验回溯到的开标签真是 `<button`，否则会切错块（变异假绿）。 */
function aiBlockRange(raw) {
  const open = openTagOfType(raw, AI_HOOK, 'button')
  if (!open) return null
  const close = raw.indexOf('</button>', open.end)
  if (close < 0) return null
  return { start: open.start, end: close + '</button>'.length }
}

/** 变异 ①：把按钮**放回** `.face-block__admin-actions`（＝搬迁前的旧位置）。 */
function moveBackToBar(raw) {
  const blk = aiBlockRange(raw)
  if (!blk) return null
  const block = raw.slice(blk.start, blk.end)
  const rest = raw.slice(0, blk.start) + raw.slice(blk.end)
  const bar = openTagOfType(rest, BAR_CLASS, 'div')
  if (!bar) return null
  const close = rest.indexOf('</div>', bar.end)
  if (close < 0) return null
  return rest.slice(0, close) + '\n' + block + '\n          ' + rest.slice(close)
}

/** 变异 ②：仍在影像卡内，但挪到【刪除】**之前**（同级、顺序颠倒）。 */
function putBeforeDelete(raw) {
  const blk = aiBlockRange(raw)
  if (!blk) return null
  const block = raw.slice(blk.start, blk.end)
  const rest = raw.slice(0, blk.start) + raw.slice(blk.end)
  const del = openTagOfType(rest, DEL_HOOK, 'button')
  if (!del) return null
  return rest.slice(0, del.start) + block + '\n            ' + rest.slice(del.start)
}

/* ======================= 计数器（与位置无关，独立成判） ==================== */
function adminActionValues() {
  const found = new Set()
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(vue|js|mjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8')
        for (const m of text.matchAll(/data-admin-action="([a-z-]+)"/g)) found.add(m[1])
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  return sorted([...found])
}

/** `verify-admin-buttons.mjs` 的 `ADMIN_GATES` 冻结表（剥块注释后取标识符）。 */
function adminGateIds() {
  const src = read(ADMIN_BTNS_REL)
  const block = (/const ADMIN_GATES = \[([\s\S]*?)\]/.exec(src) || [])[1] || ''
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, '')
  return sorted(stripped.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [])
}

/* ================================= 读取真源 =============================== */
const viewSrc = read(VIEW_REL)
const viewJudge = judge(viewSrc)
const serviceSrc = read(SERVICE_REL)
const adminActions = adminActionValues()
const gateIds = adminGateIds()

/** 取服务层 `export const NAME = '…'` 的实值（取不到 ⇒ `null`）。 */
const constValueOf = (name) => {
  const m = new RegExp(`export const ${name} = '([^']*)'`).exec(serviceSrc)
  return m ? m[1] : null
}
/** 取别名常量（`export const NAME = OTHER`）指向的实值（二级解析；取不到 ⇒ `null`）。 */
const aliasValueOf = (name) => {
  const m = new RegExp(`export const ${name} = ([A-Za-z_$][A-Za-z0-9_$]*)`).exec(serviceSrc)
  return m ? constValueOf(m[1]) : null
}

/* --------------------------------- A 落位 -------------------------------- */
section('A', '落位：【人工智能修復】在 figure[data-face-image-card] 影像卡内、不在 .face-block__admin-actions 标题栏内、紧跟【刪除】同级同排、属性与文案逐字不变')

check('A1', '`data-admin-action="ai-enhance-face"` 的 `<button>` **恰 1 处**，且其开/闭标签整块落在 `figure[data-face-image-card]` 范围内（搬进影像卡 ⇒ 必红缺位）', {
  aiHookHits: 1,
  cardFound: true,
  inCard: true
}, { aiHookHits: viewJudge.aiHookHits, cardFound: viewJudge.cardFound, inCard: viewJudge.inCard })

check('A2', '该按钮**不在** `class="face-block__admin-actions"`（印面块标题旁那排）范围内（留在原地 ⇒ 必红；`barFound` 钉死 ⇒ 取不到范围不算绿）', {
  barFound: true,
  inBar: false
}, { barFound: viewJudge.barFound, inBar: viewJudge.inBar })

check('A3', '同级关系：按钮紧跟 `data-action="image-delete"`【刪除】**之后**（两枚都是 `figure` 直接子元素；其间只有空白、无第三个元素）', {
  delInCard: true,
  afterDelete: true,
  gapOnlyWs: true,
  gapHasTag: false
}, {
  delInCard: viewJudge.delInCard,
  afterDelete: viewJudge.afterDelete,
  gapOnlyWs: viewJudge.gapOnlyWs,
  gapHasTag: viewJudge.gapHasTag
})

check('A4', '属性与文案**逐字不变**：`class="btn btn--ghost btn--admin"` ＋ `type="button"` ＋ `:data-face-id="face.id"` ＋ `:title` / `:aria-label`（含「僅${ADMIN_LABEL}可見」）＋ `@click="openAiEnhance(face)"`（v1.162：档位选择器已迁入弹窗，按钮不再带档位）＋ `v-if="canAiEnhanceFace && !face.isEdge"', {
  cls: 'btn btn--ghost btn--admin',
  type: 'button',
  dataFaceId: true,
  title: '`人工智能修復（僅${ADMIN_LABEL}可見）`',
  aria: '`人工智能修復（僅${ADMIN_LABEL}可見）`',
  click: true,
  gateVif: 'canAiEnhanceFace && !face.isEdge'
}, {
  cls: viewJudge.cls,
  type: viewJudge.type,
  dataFaceId: viewJudge.dataFaceId,
  title: viewJudge.title,
  aria: viewJudge.aria,
  click: viewJudge.click,
  gateVif: viewJudge.gateVif
})

check('A5', '按钮体不变：`<AdminBadge />` 恰 1 ＋ 文案恰为「人工智能修復」；且 `figure` 的 `v-if="face.face_image_id"` 在场（⇒ 按钮不必重复写该条件，与【刪除】同理）', {
  badgeCount: 1,
  label: '人工智能修復',
  cardVif: 'face.face_image_id'
}, { badgeCount: viewJudge.badgeCount, label: viewJudge.label, cardVif: viewJudge.cardVif })

check('A6', '档位选择器（**v1.162 迁入弹窗**）：`data-ai-enhance-model` **恰 1 处**、落在 `data-admin-dialog="ai-enhance-face"` 弹窗内（**按钮右侧不再挂下拉**）、**无 `v-if` 门**（弹窗本身即管理员门）、`v-model="aiEnhanceRunModel"`、`:disabled="aiEnhanceStatus !== \'confirm\'"`（点【開始修復】后锁定）、选项**恰 2 项**且 value 一律取 `aiEnhance.AI_ENHANCE_MODEL_*` 常量（视图零 id 字面值）、组件级 ref 恰 1（本次下发，零浏览器存储）', {
  selectHits: 1,
  inDialog: true,
  inCard: false,
  afterAiButton: true,
  gate: null,
  vModel: true,
  disabledGate: true,
  optionCount: 2,
  optionsFromConst: 2,
  modelRefHits: 0,
  runRefHits: 1
}, {
  selectHits: viewJudge.modelSelectHits,
  inDialog: viewJudge.modelSelInDialog,
  inCard: viewJudge.modelSelInCard,
  afterAiButton: viewJudge.modelSelAfterAi,
  gate: viewJudge.modelSelectGate,
  vModel: viewJudge.modelSelectVModel,
  disabledGate: viewJudge.modelSelectDisabledGate,
  optionCount: viewJudge.modelOptionCount,
  optionsFromConst: viewJudge.modelOptionsFromConst,
  modelRefHits: viewJudge.modelRefHits,
  runRefHits: viewJudge.modelRunRefHits
})

/* --------------------------------- A7 档位常量（本单 P4-e / P4-f） ---------------------- */
check('A7', '档位常量（本单）：**e** 下拉默认档 —— 服务层 `AI_ENHANCE_MODEL_DEFAULT` 实值逐字 `banana`（经别名二级解析到实值），且视图该 ref 取 `aiEnhance.AI_ENHANCE_MODEL_DEFAULT`；**f** 两个上屏 label 常量实值逐字 ＝ `NanoBanana Fast` / `Qwen Image 3.0`、选项 `<option>` 的 value 与文案**都走常量**、视图内档位 id **零字面值**', {
  defaultModel: 'banana',
  viewUsesDefaultConst: 1,
  bananaLabel: 'NanoBanana Fast',
  qwenLabel: 'Qwen Image 3.0',
  optionValuesFromConst: 2,
  optionLabelsFromConst: 2,
  viewIdLiterals: 0
}, {
  defaultModel: aliasValueOf('AI_ENHANCE_MODEL_DEFAULT'),
  viewUsesDefaultConst: countOf(viewSrc, 'ref(aiEnhance.AI_ENHANCE_MODEL_DEFAULT)'),
  bananaLabel: constValueOf('AI_ENHANCE_MODEL_BANANA_LABEL'),
  qwenLabel: constValueOf('AI_ENHANCE_MODEL_QWEN_LABEL'),
  optionValuesFromConst: countOf(viewSrc, ':value="aiEnhance.AI_ENHANCE_MODEL_'),
  optionLabelsFromConst: countOf(viewSrc, '{{ aiEnhance.AI_ENHANCE_MODEL_'),
  viewIdLiterals: countOf(viewSrc, "'banana'") + countOf(viewSrc, "'qwen-image-3.0'") + countOf(viewSrc, "'qwen-image-3.0-pro'")
})

/* ------------------------- A8：候選行镜像通道（v1.158） ------------------------- */
const svcCode = serviceSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const readoutBlock = (/const STATUS_READOUT_KEYS = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(svcCode) || [])[1] || ''
check('A8', '候選影像行镜像（v1.158）：服务层 `STATUS_READOUT_KEYS` 白名单**含 `row`**（否则服务端给了也被剥掉）＋ `successOf` 仍调 `mirrorCandidateRow(gate.row)`（既有镜像入口，不改写）', {
  readoutHasRow: true,
  mirrorCallFromGate: true
}, {
  readoutHasRow: /'row'/.test(readoutBlock),
  mirrorCallFromGate: (svcCode.match(/mirrorCandidateRow\(gate\.row\)/g) || []).length === 1
})

/* ---------------------- A9：对象缺失单列（终态，不重拉） ---------------------- */
check('A9', '候选图对象缺失（`STORAGE_FILE_NOT_FOUND`）**单列终态**：右格按 `kind=candidate` 交「请重新修复」话术，且**不再**为它整轮 `retryDataSource()`（重拉治不了、还白等）', {
  candidateKind: true,
  retryGated: true,
  actionableMessage: true
}, {
  candidateKind: (/aiPaneOf\(id, 'candidate'\)/g).exec(viewSrc) !== null && /async function aiPaneOf\(imageId, kind = 'source'\)/.test(viewSrc),
  retryGated: /pane\.reason !== 'STORAGE_FILE_NOT_FOUND'/.test(viewSrc),
  actionableMessage: /請重新修復/.test(viewSrc) && /請管理員重新上傳印面圖/.test(viewSrc)
})
section('B', '不可动项：admin 12 值 / ADMIN_GATES 11 门 / canAiEnhanceFace 门后仍紧跟 btn--admin / 弹窗与 openAiEnhance 零改 / 标题栏其余四枚按钮一枚不少')

check('B1', '全 `src/**` 的 `[data-admin-action]` 去重取值集合逐字 ＝ 冻结表（**恰 12 值**，本单不增不减）', sorted(ADMIN_ACTION_EXPECTED), adminActions)

check('B2', '`verify-admin-buttons.mjs` 的 `ADMIN_GATES` 仍**恰 11 门**（含 `canAiEnhanceFace`；本单不增不减）', { count: 11, hasAi: true }, {
  count: gateIds.length,
  hasAi: gateIds.includes('canAiEnhanceFace')
})

check('B3', '`verify-admin-buttons` B3 同一把尺子：`v-if="canAiEnhanceFace…"` 后 320 字内取到的 `class=` 均含 `btn--admin`（**v1.162 起该门恰 1 次** —— 只有按钮；下拉已迁入弹窗、不再挂该门；命中数仍钉死，防「没取到样本」冒充全绿）', { hitCount: 1, allClassesAdmin: true }, {
  hitCount: viewJudge.gateClassesAll.length,
  allClassesAdmin:
    viewJudge.gateClassesAll.length === 1 && viewJudge.gateClassesAll.every((cls) => cls && /\bbtn--admin\b/.test(cls))
})

check('B4', '弹窗与函数零改：`data-admin-dialog="ai-enhance-face"` 恰 1、`@click="openAiEnhance(face)"` 恰 1（v1.162：档位不再随 click 传入）、`function openAiEnhance(` 恰 1', {
  dialogHits: 1,
  clickSites: 1,
  fnDef: 1
}, { dialogHits: viewJudge.dialogHits, clickSites: viewJudge.clickSites, fnDef: viewJudge.fnDef })

check('B5', '标题栏 `.face-block__admin-actions` 内其余四枚一枚不少（編輯固定屬性 / 重新上傳印面圖 / 設為 base face / 勘誤）＋ 按钮数恰 4（只搬走一枚）', {
  barButtonCount: 4,
  barHasCorrection: true,
  barHasEditFixed: true,
  barHasReplace: true,
  barHasSetBase: true
}, {
  barButtonCount: viewJudge.barButtonCount,
  barHasCorrection: viewJudge.barHasCorrection,
  barHasEditFixed: viewJudge.barHasEditFixed,
  barHasReplace: viewJudge.barHasReplace,
  barHasSetBase: viewJudge.barHasSetBase
})

/* --------------------------------- C 变异负对照 -------------------------- */
section('C', '变异负对照：判据必须会响（只在内存副本上改，不写被测件；另有真盘变异按 sha256 还原）')

const c1raw = moveBackToBar(viewSrc)
const c1 = c1raw ? judge(c1raw) : null
check('C1', '负对照 ①（＝真盘变异同一形态）：把按钮**放回** `.face-block__admin-actions` ⇒ A1 与 A2 必红（在卡内 / 不在栏内两条同时失守）', {
  applied: true,
  inCard: false,
  inBar: true
}, c1 ? { applied: true, inCard: c1.inCard, inBar: c1.inBar } : { applied: false, inCard: true, inBar: false })

const c2raw = putBeforeDelete(viewSrc)
const c2 = c2raw ? judge(c2raw) : null
check('C2', '负对照 ②：仍在影像卡内但挪到【刪除】**之前**（同级顺序颠倒）⇒ A3 必红（「紧跟其后」不是恒真）', {
  applied: true,
  inCard: true,
  afterDelete: false
}, c2 ? { applied: true, inCard: c2.inCard, afterDelete: c2.afterDelete } : { applied: false, inCard: false, afterDelete: false })

/* ---------------------------------------------------------------- 收尾 */
const total = results.length
const failedIds = results.filter((r) => !r.pass).map((r) => r.id)
console.log(
  JSON.stringify({
    summary: { total, passed: total - failedIds.length, failed: failedIds.length },
    sections: sectionStats,
    failed_ids: failedIds,
    note:
      '离线静态自检：只读 src/** 与 scripts/verify-admin-buttons.mjs，零网络、零浏览器、零生产读写；' +
      '静态扫描先剥注释（引号感知）、开标签解析引号感知、落位按元素范围判不按行号；' +
      'C 段变异只在内存字符串上做，不写被测件（真盘变异另按 sha256 还原）。'
  })
)
process.exit(failedIds.length === 0 ? 0 : 1)
