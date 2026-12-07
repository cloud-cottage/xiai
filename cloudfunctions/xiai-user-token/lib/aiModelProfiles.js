'use strict'
/**
 * 玺爱 · **AI 修復档位注册表与协议适配点（唯一）**
 * ============================================================================
 * 职责（本单范围）：`ai-enhance-submit` 的档位（`model`）取值面与**上游协议适配**只在此落地 ——
 *   · 档位 id 常量与合法 id 封闭集（**恰 2 值**：`banana` / `qwen-image-3.0-pro`）；
 *   · `resolveProfile(id, env)` ＝ **唯一档位读点**：返回 `{id, protocol, base_url, model, key,
 *     timeout_ms}` 或结构化拒绝；
 *   · `buildUpstreamRequest` / `readImageOutcome` / `missingImagePhrase` ＝ **唯一协议适配点**：
 *     URL 后缀、请求体键面、回包取图字段与「取不到图」诊断短语按 `protocol` 分叉。
 * 两档位**共用**调用方（`lib/aiEnhanceTasks.js`）的失败 / 退款 / 落库 / 入册 / 幂等路径 ——
 * **只在上游调用处分支**；本文件零入册、零账本、零任务行、零集合句柄。
 *
 * 档位（冻结契约 ①〜④）：
 *  ① `banana`（**默认**）：沿用既有加密配置行 `xiai_ai_upstream` —— 经
 *     `lib/aiUpstream.js::resolveUpstreamSecret` 解出 `base_url / model / 明文 key / timeout_ms`
 *     （**明文 key 永不进回包、不打印、不日志**）；协议 `images_edits` ⇒ `POST {base}/images/edits`，
 *     体**逐字** `{model, prompt, size:'1:1', resolution:'1K', image}`（`size` / `resolution` 复用
 *     `lib/aiEnhance.js` 的导出常量，不另立数值）—— **行为与本单改动前逐字不变**。
 *  ② `qwen-image-3.0-pro`（阿里云百炼 · **DashScope 原生协议**）：`base_url` ＝ 百炼旧域名
 *     （**域名按静态门 D4 拼法**：scheme 常量 ＋ `//` ＋ host 常量拼出，**源码内零整串 URL 字面值**；
 *     实测该域名的 OpenAI 兼容 `/images/generations` 恒 404，故本档**改走原生端点**）；
 *     `model` 逐字 `qwen-image-3.0-pro`；`key` 取环境变量 `XIAI_QIANWEN_API_KEY`
 *     （**缺 / 空 ⇒ `CONFIG_MISSING` 结构化拒绝、零扣费** —— 该档**只此一个** env，无任何 base env）；
 *     协议 `dashscope_multimodal` ⇒ `POST {base}/api/v1/services/aigc/multimodal-generation/generation`，
 *     体 `{model, input:{messages:[{role:'user', content:[{image:<dataUrl>}, {text:<prompt>}]}]},
 *     parameters:{size:'1024*1024', n:1, watermark:false, prompt_extend:false, enable_thinking:false}}`
 *     （**`size` 用星号**、`prompt_extend` / `enable_thinking` **显式 false** —— 实测关掉这两项
 *     把耗时从 179.5 秒压到 8.4 秒，是能否落进 45 秒提交预算的关键）；取图取
 *     `output.choices[0].message.content[]` 中首个带非空 `image` 的元素 ⇒ `url` 下载，
 *     回落 `output.results[0].url`，再无 ⇒ 复用既有「回包缺圖片數據（形狀＝…）」诊断文案；
 *     该档**不认 `task_id`、不走 `/tasks/` 单查**（账号不支持异步，实测 403）。
 *  ③ `timeout_ms` **按档位给出（语义留出）**：qwen 暂与 banana 同用提交段上游 POST 预算
 *     45 秒（调用点仍取 `min(profile.timeout_ms, 提交段 POST 预算)`）；qwen 改异步任务是
 *     **下一单**，本单不做。
 *  ④ 档位 id 判定（`modelIdOf`，纯函数零 I/O）：**缺位 / 空串 ⇒ 默认 `banana`**；非字符串 ⇒
 *     `INVALID_VALUE`；不在封闭集 ⇒ `INVALID_VALUE`（文案列出两个合法值）。调用点必须落在
 *     **任何读写 / 扣费 / 调上游之前**（零扣费、零写入、未调上游）。
 *
 * 硬口径：拒绝形态恒为**恰 3 键** `{ok:false, reason, message}`（`reason` 只取
 * `lib/config.js::REASONS` 冻结表字面值）；本文件**不打印、不日志**任何 key / 密文 / 载荷。
 * ============================================================================
 */

const { REASONS, deny } = require('./config.js')
/* 上游配置读点单点（`banana` 档的 base_url / model / 明文 key / timeout_ms 只从这里来）。 */
const aiUpstream = require('./aiUpstream.js')
/* `banana` 协议体的 `size` / `resolution` 单点（复用导出常量，**不另立数值**）。 */
const aiEnhance = require('./aiEnhance.js')

/* --------------------------------------------------------------------------- *
  常量面（封闭；客户端一律不可改）
 * --------------------------------------------------------------------------- */

/** 档位 id（**恰 2 值**；`banana` ＝ 默认档）。 */
const AI_MODEL_BANANA = 'banana'
const AI_MODEL_QWEN = 'qwen-image-3.0-pro'

/** 合法档位 id 封闭集（顺序封闭；校验与文案都只取本表）。 */
const AI_MODEL_IDS = Object.freeze([AI_MODEL_BANANA, AI_MODEL_QWEN])

/** 缺位 / 空串时的默认档位（＝ `banana`）。 */
const AI_MODEL_DEFAULT = AI_MODEL_BANANA

/** 协议词（**恰 2 值**；`protocol` 只允许这两个字面值）。 */
const PROTOCOL_IMAGES_EDITS = 'images_edits'
const PROTOCOL_DASHSCOPE_MULTIMODAL = 'dashscope_multimodal'

/**
 * `qwen-image-3.0-pro`（DashScope 原生协议）的**上游根地址**（百炼旧域名根，**不含任何 API 路径**）。
 * **域名按静态门 D4 拼法**：scheme 常量 ＋ `//` ＋ host 常量 —— 源码内**零整串 URL 字面值**
 * （与 `lib/aiUpstream.js` 的 `URL_PROTOCOL_PREFIX` 同一把尺）。
 * **零 env base**：官方文档与生产实测一致 —— OpenAI 兼容 `/images/generations` 在该域名恒 404、
 * 业务空间域名对这把 key 回 403，故本档只认这里的常量基址 ＋ 下面登记的原生路径。
 */
const URL_SCHEME_HTTPS = 'https:'
const URL_PROTOCOL_PREFIX = `${URL_SCHEME_HTTPS}//`
const QWEN_HOST = 'dashscope.aliyuncs.com'
const QWEN_BASE_URL = `${URL_PROTOCOL_PREFIX}${QWEN_HOST}`

/** qwen 档的金鑰环境变量名（**只登记名字，本文件不写值**；该档唯一 env）。 */
const QWEN_API_KEY_ENV = 'XIAI_QIANWEN_API_KEY'

/** qwen 档原生端点路径（**唯一登记点**；调用点零字面拼接）。 */
const QWEN_GENERATIONS_PATH = '/api/v1/services/aigc/multimodal-generation/generation'

/** qwen 档请求体的固定值（逐字＝冻结契约 ②：`size` **星号**、两个开关**显式 false**）。 */
const QWEN_MODEL = AI_MODEL_QWEN
const QWEN_SIZE = '1024*1024'
const QWEN_N = 1
const QWEN_WATERMARK = false
const QWEN_PROMPT_EXTEND = false
const QWEN_ENABLE_THINKING = false

/** qwen 档 per-profile 超时（**语义留出**）：取 `aiUpstream` 的同一缺省值；提交段仍由调用点
 *  的 `min(profile.timeout_ms, 提交段 POST 预算 45 秒)` 封顶 ⇒ 两档位当前同用 45 秒。 */
const QWEN_TIMEOUT_MS = aiUpstream.TIMEOUT_DEFAULT_MS

/** 两个协议的取图 URL 后缀（**只在此登记**；调用点零字面拼接）。 */
const PROTOCOL_PATHS = Object.freeze({
  [PROTOCOL_IMAGES_EDITS]: '/images/edits',
  [PROTOCOL_DASHSCOPE_MULTIMODAL]: QWEN_GENERATIONS_PATH
})

/** 「取不到图」诊断短语（**零新增字面值**：`banana` 沿用既有「回包缺任務號」、
 *  `qwen` 复用 `lib/aiEnhance.js` 的既有「回包缺圖片數據」—— 形状轮廓由调用方拼）。 */
const MISSING_IMAGE_PHRASES = Object.freeze({
  [PROTOCOL_IMAGES_EDITS]: '回包缺任務號',
  [PROTOCOL_DASHSCOPE_MULTIMODAL]: '回包缺圖片數據'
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

/** 读 qwen 档金鑰（缺 / 空 ⇒ `''` ⇒ 由 `resolveProfile` fail-closed 转 `CONFIG_MISSING`）。 */
function readQwenKey(env) {
  const source = env || process.env
  const raw = source ? source[QWEN_API_KEY_ENV] : undefined
  return typeof raw === 'string' ? raw.trim() : ''
}

/* --------------------------------------------------------------------------- *
  档位解析（**唯一档位读点**）
 * --------------------------------------------------------------------------- */

/**
 * **解析档位**（唯一注册表读点；只读、零写入）。返回
 * `{ok:true, id, protocol, base_url, model, key(明文), timeout_ms}` 或**结构化拒绝**
 * （恰 3 键 `{ok:false, reason, message}`）—— **该返回值永远不得进入任何 op 回包**。
 *
 * · `banana` ⇒ `lib/aiUpstream.js::resolveUpstreamSecret`（缺 env / 缺配置行 / 密文不可解
 *   ⇒ 其既有 `CONFIG_MISSING` / `STORAGE_UNAVAILABLE` 原样透传、**零扣费**）；
 * · `qwen-image-3.0-pro` ⇒ 读 `XIAI_QIANWEN_API_KEY`（**该档唯一 env**），**缺 / 空 ⇒
 *   `CONFIG_MISSING`（零扣费）**；`base_url` ＝ 本文件常量（D4 拼法）、协议 `dashscope_multimodal`；
 * · `id` 非法 ⇒ `modelIdOf` 的结构化拒绝。
 * @param {*} id 档位 id（缺位 ⇒ 默认 `banana`）
 * @param {object} [env] 环境（缺省 `process.env`；离线自检可注入以模拟缺金鑰）
 * @returns {Promise<{ok:true, id:string, protocol:string, base_url:string, model:string,
 *          key:string, timeout_ms:number}|{ok:false, reason:string, message:string}>}
 */
async function resolveProfile(id, env) {
  const picked = modelIdOf(id)
  if (picked.ok === false) return picked
  if (picked.id === AI_MODEL_BANANA) {
    const upstream = await aiUpstream.resolveUpstreamSecret(env)
    if (!upstream || upstream.ok === false) {
      return upstream || deny(REASONS.CONFIG_MISSING, 'AI 上游未配置；拒絕上游調用。')
    }
    return {
      ok: true,
      id: AI_MODEL_BANANA,
      protocol: PROTOCOL_IMAGES_EDITS,
      base_url: upstream.base_url,
      model: upstream.model,
      key: upstream.key,
      timeout_ms: upstream.timeout_ms
    }
  }
  const key = readQwenKey(env)
  if (key === '') {
    return deny(
      REASONS.CONFIG_MISSING,
      `人工智能修復檔位 ${AI_MODEL_QWEN} 未配置（缺環境變量：${QWEN_API_KEY_ENV}）⇒ 拒絕上游調用；本次零扣費、零寫入、未調上游。`
    )
  }
  return {
    ok: true,
    id: AI_MODEL_QWEN,
    protocol: PROTOCOL_DASHSCOPE_MULTIMODAL,
    base_url: QWEN_BASE_URL,
    model: QWEN_MODEL,
    key,
    timeout_ms: QWEN_TIMEOUT_MS
  }
}

/* --------------------------------------------------------------------------- *
  协议适配点（URL ＋ 请求体 ＋ 取图字段 ＋ 诊断短语；**零 I/O**）
 * --------------------------------------------------------------------------- */

/**
 * **上游请求**（协议适配点之一；零 I/O）：按 `profile.protocol` 给出 URL 与请求体。
 *  · `images_edits` ⇒ `{base}/images/edits`，体逐字
 *    `{model, prompt, size:'1:1', resolution:'1K', image}`（与本单改动前逐字同）；
 *  · `dashscope_multimodal` ⇒ `{base}/api/v1/services/aigc/multimodal-generation/generation`，体
 *    `{model, input:{messages:[{role:'user', content:[{image:<dataUrl>}, {text:<prompt>}]}]},
 *    parameters:{size:'1024*1024', n:1, watermark:false, prompt_extend:false, enable_thinking:false}}`
 *    （**`size` 星号形态**；`prompt_extend` / `enable_thinking` **必须显式 false** —— 实测关掉
 *    把耗时 179.5 秒 → 8.4 秒，是落进 45 秒提交预算的关键）。
 * @param {{protocol:string, base_url:string, model:string}} profile 已解析档位
 * @param {{prompt:string, imageDataUrl:string}} params `prompt`（单点 `AI_ENHANCE_PROMPT`）与输入图 `data:` URL
 * @returns {{url:string, body:string}}
 */
function buildUpstreamRequest(profile, params) {
  const base = text(profile && profile.base_url).replace(/\/+$/, '')
  const prompt = text(params && params.prompt)
  const image = text(params && params.imageDataUrl)
  const protocol = profile && profile.protocol === PROTOCOL_DASHSCOPE_MULTIMODAL
    ? PROTOCOL_DASHSCOPE_MULTIMODAL
    : PROTOCOL_IMAGES_EDITS
  if (protocol === PROTOCOL_DASHSCOPE_MULTIMODAL) {
    return {
      url: `${base}${PROTOCOL_PATHS[PROTOCOL_DASHSCOPE_MULTIMODAL]}`,
      body: JSON.stringify({
        model: text(profile.model),
        input: {
          messages: [{ role: 'user', content: [{ image }, { text: prompt }] }]
        },
        parameters: {
          size: QWEN_SIZE,
          n: QWEN_N,
          watermark: QWEN_WATERMARK,
          prompt_extend: QWEN_PROMPT_EXTEND,
          enable_thinking: QWEN_ENABLE_THINKING
        }
      })
    }
  }
  return {
    url: `${base}${PROTOCOL_PATHS[PROTOCOL_IMAGES_EDITS]}`,
    body: JSON.stringify({
      model: text(profile.model),
      prompt,
      size: aiEnhance.AI_ENHANCE_SIZE,
      resolution: aiEnhance.AI_ENHANCE_RESOLUTION,
      image
    })
  }
}

/**
 * **回包取图相位**（协议适配点之二；零 I/O —— 下载由调用方按既有相位机制做）。
 *  · `images_edits`（`banana`，**行为逐字不变**）：只看 `data[0]`，`task_id` ＝ 异步入队回执 →
 *    `b64_json`（解码后空字节 ⇒ `empty`）→ `url` → `none`；
 *  · `dashscope_multimodal`（`qwen`，**只看 `output`**）：`output.choices[*].message.content[]`
 *    首个带**非空** `image` 的元素 ⇒ `{kind:'url'}`（交既有 url 下载路）→ 回落
 *    `output.results[0].url` → `none`；**不认 `task_id`、不认 `data[0]` / `b64_json`**
 *    （该档不走 `/tasks/` 单查 —— 账号不支持异步，实测 403）。
 * @param {*} payload 上游 2xx 回包
 * @param {{protocol:string}} profile 已解析档位
 * @returns {{kind:'task', task_id:string}|{kind:'bytes', bytes:Buffer}|{kind:'empty'}
 *          |{kind:'url', url:string}|{kind:'none'}}
 */
function readImageOutcome(payload, profile) {
  if (profile && profile.protocol === PROTOCOL_DASHSCOPE_MULTIMODAL) {
    const output = payload && typeof payload.output === 'object' && payload.output !== null ? payload.output : null
    const choices = output && Array.isArray(output.choices) ? output.choices : null
    if (choices) {
      for (const choice of choices) {
        const content = choice && choice.message && Array.isArray(choice.message.content)
          ? choice.message.content
          : null
        if (!content) continue
        for (const item of content) {
          if (!item || typeof item !== 'object') continue
          const url = typeof item.image === 'string' ? text(item.image) : ''
          if (url !== '') return { kind: 'url', url }
        }
      }
    }
    const results = output && Array.isArray(output.results) ? output.results : null
    if (results && results.length > 0 && results[0] && typeof results[0] === 'object') {
      const fallback = typeof results[0].url === 'string' ? text(results[0].url) : ''
      if (fallback !== '') return { kind: 'url', url: fallback }
    }
    return { kind: 'none' }
  }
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
 * `<短語>（形狀＝<upstreamShapeOf>`）` —— `banana` 逐字沿用既有「回包缺任務號」、
 * `qwen` 复用 `lib/aiEnhance.js` 的既有「回包缺圖片數據」。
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
  PROTOCOL_DASHSCOPE_MULTIMODAL,
  QWEN_API_KEY_ENV,
  QWEN_BASE_URL,
  QWEN_TIMEOUT_MS,
  modelIdOf,
  resolveProfile,
  buildUpstreamRequest,
  readImageOutcome,
  missingImagePhrase
}
