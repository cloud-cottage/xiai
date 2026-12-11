'use strict'
/**
 * 玺爱 · **AI 修復档位注册表与协议适配点（唯一）**
 * ============================================================================
 * 职责（本单范围）：`ai-enhance-submit` 的档位（`model`）取值面与**上游协议适配**只在此落地 ——
 *   · 档位 id 常量与合法 id 封闭集（**恰 2 值**：`banana` / `qwen-image-3.0`）；
 *   · `resolveProfile(id, env)` ＝ **唯一档位读点**：返回 `{id, protocol, base_url, model, key,
 *     timeout_ms}` 或结构化拒绝；
 *   · `buildUpstreamRequest` / `readImageOutcome` / `missingImagePhrase` ＝ **唯一协议适配点**。
 * 两档位**共用**调用方（`lib/aiEnhanceTasks.js`）的失败 / 退款 / 落库 / 入册 / 幂等路径 ——
 * **只在上游调用处分支**；本文件零入册、零账本、零任务行、零集合句柄。
 *
 * 档位（**v1.162 改判**：原「qwen 走 DashScope 原生协议 ＋ 独立 env」整段作废）：
 *  ① `banana`（**默认**）：读既有加密配置行 `xiai_ai_upstream` —— 经
 *     `lib/aiUpstream.js::resolveUpstreamSecret` 解出 `base_url / model / 明文 key / timeout_ms`
 *     （**明文 key 永不进回包、不打印、不日志**）；协议 `images_edits` ⇒ `POST {base}/images/edits`，
 *     体**逐字** `{model, prompt, size:'1:1', resolution:'1K', image}` —— **行为与本单改动前逐字不变**。
 *  ② `qwen-image-3.0`（**同一中转、同一把 key**）：`base_url` / `key` / `timeout_ms` **与 `banana`
 *     同读一行**（`resolveUpstreamSecret`），**只把 `model` 换成字面 `qwen-image-3.0`**；协议同为
 *     `images_edits`（中转站的 OpenAI 兼容面）。⇒ **不再有独立的百炼 env**：
 *     原 `~/.config/qianwen/xiai.env` 那把 key 作废，凭据只有 `xiai_ai_upstream` 一行（一份）。
 *  ③ `timeout_ms` **按档位给出**：两档同取配置行的值；调用点仍取
 *     `min(profile.timeout_ms, 提交段 POST 预算)`。
 *  ④ 档位 id 判定（`modelIdOf`，纯函数零 I/O）：**缺位 / 空串 ⇒ 默认 `banana`**；非字符串 ⇒
 *     `INVALID_VALUE`；不在封闭集 ⇒ `INVALID_VALUE`（文案列出两个合法值）。调用点必须落在
 *     **任何读写 / 扣费 / 调上游之前**（零扣费、零写入、未调上游）。
 *
 * 硬口径：拒绝形态恒为**恰 3 键** `{ok:false, reason, message}`（`reason` 只取
 * `lib/config.js::REASONS` 冻结表字面值）；本文件**不打印、不日志**任何 key / 密文 / 载荷。
 * ============================================================================
 */

const { REASONS, deny } = require('./config.js')
/* 上游配置读点单点（两档的 base_url / 明文 key / timeout_ms 只从这里来）。 */
const aiUpstream = require('./aiUpstream.js')
/* 请求体的 `size` / `resolution` 单点（复用导出常量，**不另立数值**）。 */
const aiEnhance = require('./aiEnhance.js')

/* --------------------------------------------------------------------------- *
  常量面（封闭；客户端一律不可改）
 * --------------------------------------------------------------------------- */

/** 档位 id（**恰 2 值**；`banana` ＝ 默认档）。 */
const AI_MODEL_BANANA = 'banana'
const AI_MODEL_QWEN = 'qwen-image-3.0'

/** 合法档位 id 封闭集（顺序封闭；校验与文案都只取本表）。 */
const AI_MODEL_IDS = Object.freeze([AI_MODEL_BANANA, AI_MODEL_QWEN])

/** 缺位 / 空串时的默认档位（＝ `banana`）。 */
const AI_MODEL_DEFAULT = AI_MODEL_BANANA

/** 协议词（本版**恰 1 值**；两档同走中转的 OpenAI 兼容面）。 */
const PROTOCOL_IMAGES_EDITS = 'images_edits'

/** qwen 档发给上游的**模型字面**（v1.162：中转站模型 id，与档位 id 同名）。 */
const QWEN_MODEL = AI_MODEL_QWEN

/** 协议的取图 URL 后缀（**只在此登记**；调用点零字面拼接）。 */
const PROTOCOL_PATHS = Object.freeze({
  [PROTOCOL_IMAGES_EDITS]: '/images/edits'
})

/** 「取不到图」诊断短语（**零新增字面值**：沿用既有「回包缺任務號」）。 */
const MISSING_IMAGE_PHRASES = Object.freeze({
  [PROTOCOL_IMAGES_EDITS]: '回包缺任務號'
})

/* --------------------------------------------------------------------------- *
  小工具（纯函数；零 I/O）
 * --------------------------------------------------------------------------- */

function text(value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/* --------------------------------------------------------------------------- *
  档位 id 判定（纯函数、零 I/O、零读写）
 * --------------------------------------------------------------------------- */

/**
 * **档位 id 判定**（提交载荷 `model` 的值域门；纯函数、零 I/O）：
 *  · **缺位**（`undefined`）或 **空串**（trim 后为空）⇒ `{ok:true, id: AI_MODEL_DEFAULT}`；
 *  · **非字符串**（含 `null` / 数字 / 对象…）⇒ `INVALID_VALUE`；
 *  · **不在封闭集** ⇒ `INVALID_VALUE`，文案**列出两个合法值**。
 * 本函数**不读不写任何存储**；调用点必须在任何读写 / 扣费 / 调上游之前。
 * @param {*} value 载荷里的 `model` 原值
 * @returns {{ok:true, id:string}|{ok:false, reason:string, message:string}}
 */
function modelIdOf(value) {
  if (value === undefined) return { ok: true, id: AI_MODEL_DEFAULT }
  if (typeof value !== 'string') {
    return deny(
      REASONS.INVALID_VALUE,
      `人工智能修復檔位（model）必須是字符串；合法值只有：${AI_MODEL_IDS.join(' / ')}；本次零扣費、零寫入、未調上游。`
    )
  }
  const id = value.trim()
  if (id === '') return { ok: true, id: AI_MODEL_DEFAULT }
  if (AI_MODEL_IDS.indexOf(id) === -1) {
    return deny(
      REASONS.INVALID_VALUE,
      `未知的人工智能修復檔位（model＝${id}）；合法值只有：${AI_MODEL_IDS.join(' / ')}；本次零扣費、零寫入、未調上游。`
    )
  }
  return { ok: true, id }
}

/* --------------------------------------------------------------------------- *
  档位解析（**唯一档位读点**）
 * --------------------------------------------------------------------------- */

/**
 * **解析档位**（唯一注册表读点；只读、零写入）。返回
 * `{ok:true, id, protocol, base_url, model, key(明文), timeout_ms}` 或**结构化拒绝**
 * （恰 3 键 `{ok:false, reason, message}`）—— **该返回值永远不得进入任何 op 回包**。
 *
 * · 两档都读 `lib/aiUpstream.js::resolveUpstreamSecret`（缺 env / 缺配置行 / 密文不可解
 *   ⇒ 其既有 `CONFIG_MISSING` / `STORAGE_UNAVAILABLE` 原样透传、**零扣费**）；
 * · 差别只在 `model`：`banana` 取配置行的模型名、`qwen-image-3.0` 取字面常量；
 * · `id` 非法 ⇒ `modelIdOf` 的结构化拒绝。
 * @param {*} id 档位 id（缺位 ⇒ 默认 `banana`）
 * @param {object} [env] 环境（缺省 `process.env`；离线自检可注入以模拟缺金鑰）
 * @returns {Promise<{ok:true, id:string, protocol:string, base_url:string, model:string,
 *          key:string, timeout_ms:number}|{ok:false, reason:string, message:string}>}
 */
async function resolveProfile(id, env) {
  const picked = modelIdOf(id)
  if (picked.ok === false) return picked
  const upstream = await aiUpstream.resolveUpstreamSecret(env)
  if (!upstream || upstream.ok === false) {
    return upstream || deny(REASONS.CONFIG_MISSING, 'AI 上游未配置；拒絕上游調用。')
  }
  return {
    ok: true,
    id: picked.id,
    protocol: PROTOCOL_IMAGES_EDITS,
    base_url: upstream.base_url,
    model: picked.id === AI_MODEL_QWEN ? QWEN_MODEL : upstream.model,
    key: upstream.key,
    timeout_ms: upstream.timeout_ms
  }
}

/* --------------------------------------------------------------------------- *
  协议适配点（URL ＋ 请求体 ＋ 取图字段 ＋ 诊断短语；**零 I/O**）
 * --------------------------------------------------------------------------- */

/**
 * **上游请求**（协议适配点之一；零 I/O）：`images_edits` ⇒ `{base}/images/edits`，体逐字
 * `{model, prompt, size:'1:1', resolution:'1K', image}`（两档同形，只有 `model` 不同）。
 * @param {{protocol:string, base_url:string, model:string}} profile 已解析档位
 * @param {{prompt:string, imageDataUrl:string}} params `prompt`（单点 `AI_ENHANCE_PROMPT`）与输入图 `data:` URL
 * @returns {{url:string, body:string}}
 */
function buildUpstreamRequest(profile, params) {
  const base = text(profile && profile.base_url).replace(/\/+$/, '')
  const prompt = text(params && params.prompt)
  const image = text(params && params.imageDataUrl)
  return {
    url: `${base}${PROTOCOL_PATHS[PROTOCOL_IMAGES_EDITS]}`,
    body: JSON.stringify({
      model: text(profile && profile.model),
      prompt,
      size: aiEnhance.AI_ENHANCE_SIZE,
      resolution: aiEnhance.AI_ENHANCE_RESOLUTION,
      image
    })
  }
}

/**
 * **回包取图相位**（协议适配点之二；零 I/O —— 下载由调用方按既有相位机制做）。
 * 只看 `data[0]`：`task_id` ＝ 异步入队回执 → `b64_json`（解码后空字节 ⇒ `empty`）→ `url` → `none`。
 * @param {*} payload 上游 2xx 回包
 * @param {{protocol:string}} profile 已解析档位
 * @returns {{kind:'task', task_id:string}|{kind:'bytes', bytes:Buffer}|{kind:'empty'}
 *          |{kind:'url', url:string}|{kind:'none'}}
 */
function readImageOutcome(payload, profile) {
  const first = payload && Array.isArray(payload.data) && payload.data.length > 0 ? payload.data[0] : null
  if (!first || typeof first !== 'object') return { kind: 'none' }
  const taskId = text(first.task_id)
  if (taskId !== '') return { kind: 'task', task_id: taskId }
  if (typeof first.b64_json === 'string' && first.b64_json !== '') {
    const bytes = Buffer.from(first.b64_json, 'base64')
    if (bytes.length > 0) return { kind: 'bytes', bytes }
    return { kind: 'empty' }
  }
  if (typeof first.url === 'string' && first.url !== '') return { kind: 'url', url: first.url }
  return { kind: 'none' }
}

/**
 * **「取不到图」诊断短语**（协议适配点之三；零 I/O、零新增字面值）：调用方按既有形态拼成
 * `<短語>（形狀＝<upstreamShapeOf>`）` —— 沿用既有「回包缺任務號」。
 * @param {{protocol:string}} profile 已解析档位
 * @returns {string}
 */
function missingImagePhrase(profile) {
  const protocol = profile && profile.protocol
  return MISSING_IMAGE_PHRASES[protocol] || MISSING_IMAGE_PHRASES[PROTOCOL_IMAGES_EDITS]
}

module.exports = {
  AI_MODEL_BANANA,
  AI_MODEL_QWEN,
  AI_MODEL_IDS,
  AI_MODEL_DEFAULT,
  PROTOCOL_IMAGES_EDITS,
  QWEN_MODEL,
  modelIdOf,
  resolveProfile,
  buildUpstreamRequest,
  readImageOutcome,
  missingImagePhrase
}
