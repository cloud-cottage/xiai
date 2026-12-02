<script setup>
/**
 * 提交印人提案（**全站唯一一份提案表单**）。
 * ============================================================================
 * 来源与归属（2026-11-14 裁定：入口迁出印章详情页）：
 *   本组件由**原印章详情页的内联提案表单**原样抽出（字段、文案、钩子、载荷与行为逐字一致），
 *   三处共用同一实现（**不复制三份表单**）：
 *     A. 作者【勘誤】模态框 —— 作者检索**无命中**时露出入口；
 *     B. 首页【上傳印章】模态框 —— 同上（原来只给「庫中無此人…」的文案、没有路）；
 *     C. 印人名录 `/persons` —— 控制条常驻入口。
 *   **印章详情页不再有该入口**（按钮与内联表单已删除，DOM 里零命中）。
 *
 * 硬口径（逐条沿用，不得放宽）：
 *   · 提交 ⇒ `persons.submitPersonProposal` ⇒ 落 `PENDING` ⇒ 管理员在 `/my/corrections`
 *     「待審印人提案」采纳 / 驳回；**不新增 op、不新增 reason 字面值、不改载荷键面**。
 *   · **全部 14 个文本框都有一个简繁开关图标**（新建的开关图标组件，2026-11-14 選型；
 *     本单新增「成熟年代」框 ⇒ 13 → 14，仍逐框 1 : 1）：
 *     开关式 —— 一个图标反复点按即在简体／繁体之间来回切，**不含撤销**；
 *     繁体录入仍是**软提示、不强制、不拒收、不自动改写**（全空亦可提交），
 *     提交值＝用户所见当前值，逐字（沿「不转用户输入」口径）。
 *   · 登录门在**入口处**（未登录点入口走登录引导，不静默失败）；本组件不再重复引导，
 *     服务层仍会独立拒一次（双保险）。
 *   · ESC ＝ 取消（单一实现 `useEscToClose`，见 `utils/useEscToClose.js`）；**送出中 ESC 不生效**。
 *   · 上屏文案一律繁體（`s2t(x) === x`）。
 *   · 旧的三动作转换钮在本表单内**已全部替换**为开关图标；
 *     该旧组件仍被 `UploadSealDialog` / `AddSealFaceDialog` / `SealFolderPicker` 使用，**本单不动**。
 */

import { ADMIN_LABEL } from '../data/roleLabels.js'
import { reactive, ref } from 'vue'
import TextTransformToggle from './TextTransformToggle.vue'
import { persons } from '../services/index.js'
import { useEscToClose } from '../utils/useEscToClose.js'

const emit = defineEmits(['close', 'submitted'])

/** 提交结果文案（成功 / 跳过 / 失败一律用服务层原文，不受本组件改写）。 */
const feedback = ref('')
/** 送出中（一次性提交守卫 ＋ ESC 失效判据）。 */
const busy = ref(false)

/** 表单字段（与原内联版逐字同键；提交时再映射成载荷键）。 */
const form = reactive({
  familyName: '',
  givenName: '',
  courtesy: '',
  art: '',
  alias: '',
  birthYear: '',
  deathYear: '',
  matureYear: '',
  cbdbId: '',
  nativePlace: '',
  biography: '',
  source: '',
  sourceId: '',
  note: ''
})

function resetForm() {
  form.familyName = ''
  form.givenName = ''
  form.courtesy = ''
  form.art = ''
  form.alias = ''
  form.birthYear = ''
  form.deathYear = ''
  form.matureYear = ''
  form.cbdbId = ''
  form.nativePlace = ''
  form.biography = ''
  form.source = ''
  form.sourceId = ''
  form.note = ''
}

/** 取消：关闭并丢弃未提交输入（**零写请求**）。 */
function close() {
  if (busy.value) return
  emit('close')
}

/**
 * 成熟年代**前端整数校验**（提交前调用；本单，与详情页编辑表单同口径）：
 * 留空 ⇒ 通过（可空）；非整数 / 非四位左右范围（`1000–9999`）⇒ 返回就地错误文案，
 * `submit` 据此**不发任何请求**（走本弹窗既有反馈行 `data-person-proposal-feedback` 上屏）。
 * @param {*} value 表单原值（字符串）
 * @returns {string} 错误文案（可空 ⇒ 通过）
 */
function matureYearInputError(value) {
  const text = value === null || value === undefined ? '' : String(value).trim()
  if (text === '') return ''
  const year = /^\d+$/.test(text) ? Number(text) : NaN
  return Number.isInteger(year) && year >= 1000 && year <= 9999
    ? ''
    : '成熟年代格式不正確：須為 1000–9999 的年份整數（如 1850）；本次未提交。'
}

async function submit() {
  if (busy.value) return
  /* **提交前前端整数校验（本单）**：非整数 / 非四位左右范围 ⇒ 就地错误提示、**零请求**。 */
  const matureError = matureYearInputError(form.matureYear)
  if (matureError) {
    feedback.value = matureError
    return
  }
  busy.value = true
  try {
    /* 写面门在服务层（`userWriteGate('submitPersonProposal', …)`）⇒ 必须 `await`。 */
    const result = await persons.submitPersonProposal({
      targetPersonId: null,
      familyName: form.familyName,
      givenName: form.givenName,
      courtesyNames: form.courtesy,
      artNames: form.art,
      aliasNames: form.alias,
      birthYear: form.birthYear,
      deathYear: form.deathYear,
      /* 成熟年代（本单）：**键名 `mature_year`**，随提案一并提交（服务端键面由服务端单收口）。 */
      mature_year: form.matureYear,
      cbdbId: form.cbdbId,
      /* 四扩字段（正字段，繁体为正）：逐字提交；不强制、不拒收、不自动改写。 */
      nativePlace: form.nativePlace,
      biography: form.biography,
      source: form.source,
      sourceId: form.sourceId,
      note: form.note
    })
    feedback.value = result.message
    if (result.ok) resetForm()
    emit('submitted', result)
  } finally {
    busy.value = false
  }
}

/* ESC ＝ 取消（单点实现）；送出中不生效，且不向底层弹窗穿透。 */
useEscToClose({ onCancel: close, isBusy: () => busy.value })
</script>

<template>
  <div
    class="proposal-mask"
    role="dialog"
    aria-modal="true"
    aria-label="舉薦印人"
    data-person-proposal-dialog
  >
    <div class="proposal-box">
      <h3 class="proposal-box__title">舉薦印人</h3>
      <p class="proposal-box__lede">
        庫中無此人時送出本則舉薦；提交後為待審狀態，經{{ ADMIN_LABEL }}審覈通過即入印人名錄。
      </p>

      <!-- 繁体录入口径：软提示（不强制、不拒收、不自动改写）；逐欄旁的开关图标由用户自行点按。 -->
      <p class="proposal-box__trad-hint" data-person-proposal-trad-hint>
        建議使用繁體字填寫（不強制，留空亦可提交；系統不自動轉換，可用各欄右側圖示切換簡繁）。
      </p>

      <div class="field">
        <label for="pp-family">姓</label>
        <div class="field__row">
          <input id="pp-family" v-model="form.familyName" type="text" data-person-proposal-family />
          <TextTransformToggle v-model="form.familyName" field-label="姓" />
        </div>
      </div>
      <div class="field">
        <label for="pp-given">名</label>
        <div class="field__row">
          <input id="pp-given" v-model="form.givenName" type="text" data-person-proposal-given />
          <TextTransformToggle v-model="form.givenName" field-label="名" />
        </div>
      </div>
      <div class="field">
        <label for="pp-courtesy">字（多個以逗號分隔）</label>
        <div class="field__row">
          <input id="pp-courtesy" v-model="form.courtesy" type="text" data-person-proposal-courtesy />
          <TextTransformToggle v-model="form.courtesy" field-label="字" />
        </div>
      </div>
      <div class="field">
        <label for="pp-art">號（多個以逗號分隔）</label>
        <div class="field__row">
          <input id="pp-art" v-model="form.art" type="text" data-person-proposal-art />
          <TextTransformToggle v-model="form.art" field-label="號" />
        </div>
      </div>
      <div class="field">
        <label for="pp-alias">別名（多個以逗號分隔）</label>
        <div class="field__row">
          <input id="pp-alias" v-model="form.alias" type="text" data-person-proposal-alias />
          <TextTransformToggle v-model="form.alias" field-label="別名" />
        </div>
      </div>
      <div class="field">
        <label for="pp-birth">生年（公元，可空）</label>
        <div class="field__row">
          <input id="pp-birth" v-model="form.birthYear" type="text" data-person-proposal-birth />
          <TextTransformToggle v-model="form.birthYear" field-label="生年" />
        </div>
      </div>
      <div class="field">
        <label for="pp-death">卒年（公元，可空）</label>
        <div class="field__row">
          <input id="pp-death" v-model="form.deathYear" type="text" data-person-proposal-death />
          <TextTransformToggle v-model="form.deathYear" field-label="卒年" />
        </div>
      </div>
      <div class="field">
        <label for="pp-mature-year">成熟年代（公元，可空）</label>
        <div class="field__row">
          <input id="pp-mature-year" v-model="form.matureYear" type="text" data-person-proposal-mature-year />
          <TextTransformToggle v-model="form.matureYear" field-label="成熟年代" />
        </div>
      </div>
      <div class="field">
        <label for="pp-cbdb">CBDB id（可空）</label>
        <div class="field__row">
          <input id="pp-cbdb" v-model="form.cbdbId" type="text" data-person-proposal-cbdb />
          <TextTransformToggle v-model="form.cbdbId" field-label="CBDB id" />
        </div>
      </div>
      <!-- 四扩字段（籍貫 / 傳記 / 來源 / 來源 id）与其余各欄同一口径：逐字收、不强制。 -->
      <div class="field">
        <label for="pp-native-place">籍貫</label>
        <div class="field__row">
          <input id="pp-native-place" v-model="form.nativePlace" type="text" data-person-proposal-native-place />
          <TextTransformToggle v-model="form.nativePlace" field-label="籍貫" />
        </div>
      </div>
      <div class="field">
        <label for="pp-biography">傳記</label>
        <div class="field__row">
          <input id="pp-biography" v-model="form.biography" type="text" data-person-proposal-biography />
          <TextTransformToggle v-model="form.biography" field-label="傳記" />
        </div>
      </div>
      <div class="field">
        <label for="pp-source">來源</label>
        <div class="field__row">
          <input id="pp-source" v-model="form.source" type="text" data-person-proposal-source />
          <TextTransformToggle v-model="form.source" field-label="來源" />
        </div>
      </div>
      <div class="field">
        <label for="pp-source-id">來源 id</label>
        <div class="field__row">
          <input id="pp-source-id" v-model="form.sourceId" type="text" data-person-proposal-source-id />
          <TextTransformToggle v-model="form.sourceId" field-label="來源 id" />
        </div>
      </div>
      <div class="field">
        <label for="pp-note">依據（選填）</label>
        <div class="field__row">
          <input id="pp-note" v-model="form.note" type="text" data-person-proposal-note />
          <TextTransformToggle v-model="form.note" field-label="依據" />
        </div>
      </div>

      <p v-if="feedback" class="proposal-box__feedback" data-person-proposal-feedback>{{ feedback }}</p>

      <div class="proposal-box__foot">
        <button class="btn btn--ghost" type="button" data-action="person-proposal-cancel" :disabled="busy" @click="close">
          取消
        </button>
        <button
          class="btn btn--primary"
          type="button"
          data-action="person-proposal-submit"
          :disabled="busy"
          @click="submit"
        >
          {{ busy ? '送出中…' : '送出舉薦' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 遮罩层级高于其余弹窗（40）：本框会在「提交勘誤」/「上傳印章」之上**嵌套**打开，
   一次 ESC 只关本层（后开先关，见 `utils/useEscToClose.js`）。 */
.proposal-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: var(--s-5);
  overflow-y: auto;
  background: var(--c-overlay);
}

.proposal-box {
  width: 100%;
  max-width: 560px;
  padding: var(--s-5);
  background: var(--c-surface);
  border: 1px solid var(--c-line-strong);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-2);
}

.proposal-box__title {
  margin: 0 0 var(--s-2);
  font-size: var(--t-lg);
  color: var(--c-text);
}

.proposal-box__lede {
  margin: 0 0 var(--s-4);
  color: var(--c-text-muted);
  font-size: var(--t-sm);
}

.proposal-box__trad-hint {
  margin: var(--s-2) 0;
  color: var(--c-text-muted);
  font-size: var(--t-xs);
}

.proposal-box__feedback {
  margin-top: var(--s-3);
  padding: var(--s-2) var(--s-3);
  background: var(--c-surface-sunken);
  border-radius: var(--r-md);
  color: var(--c-text);
  font-size: var(--t-sm);
}

.proposal-box__foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--s-2);
  margin-top: var(--s-4);
}

/* 输入框 ＋ 开关图标**同一行**：`flex-wrap` 让图标的提示行（`flex-basis: 100%`）
   落到下一行，窄屏（375px）下输入框仍可缩到 0、不把行撑出弹窗。 */
.field__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--s-2);
  min-width: 0;
}

.field__row > input {
  flex: 1 1 160px;
  min-width: 0;
}
</style>
