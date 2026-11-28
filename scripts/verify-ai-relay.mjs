/**
 * 玺爱 · **自检：AI 中转端点**（`api/ai/v1/images/*.js` 两个薄壳 ＋ `api/_lib/aiRoute.js` ＋ `api/_lib/aiRelay.js`）
 * ============================================================================ *
 * **本地、离线**（除本机回环上自起的「假上游」外零外部网络、零云端、零生产数据）：
 *
 *   · **真 handler ＋ 真 `http.createServer`**：被测件就是 Vercel 路由的
 *     `createHandler(deps)`（与生产同一份实现），起在 `127.0.0.1:<随机口>`；
 *   · **假上游**：另起一个真 `http.createServer`（`base_url` 落 `https://127.0.0.1:<口>/v1`，
 *     注入的 `fetch` 只把回环地址的协议改写成 `http` 再转发 ⇒ `resolveUpstreamSecret`
 *     的 https 值域门与离线真跑两不误）；
 *   · **注入 store / clock / fetch / 图片签名链**：四个 lib 的既有注入缝接内存假 DB；
 *     `now` 固定、`resolveImageUrl` 回签名链假值（**不连云、不下载字节**）。
 *
 * 断言面（本套 **89** 条 ＝ 基线 38 ＋ v1.74 data_url 面 10 ＋ 嘗試序號冪等鍵面 5 ＋ 路由形態面 2
 * 〔F6/F7：薄壳文件在场且各自导出 handler ＋ `fixedPath` 分支被走 ⇒ 非白名单 url 打真薄壳得 401 而非 404〕
 * ＋ 密鑰變量名面 3〔S1〜S3：`secretPairOf` 純函數層、不連雲〕
 * ＋ 形狀診斷面 4〔T1〜T4：上游 2xx 無圖 ⇒ message 只帶**鍵名輪廓**（`shapeOutlineOf` 零值泄露、
 * 鍵集不變）、正常回包透傳不破〕
 * ＋ 非 2xx 錯誤體摘要面 4〔U1〜U4：上游非 2xx 且拿到響應體 ⇒ message 末尾附**錯誤體摘要**
 * （`upstreamErrorDigestOf`：可讀 message / code / type、長隨機串/base64 一律 `<redacted>`、
 * 截 120 字、零敏感）；摘要空 ⇒ **診斷回退**：體空 `body=empty`、體非空附抹除後原文前 80 字
 * （U2；2026-10-30 診斷補丁單改判）；超時/網絡錯 ⇒ 文案逐字不變〕
 * ＋ FastAPI 風格錯誤體與空體回退面 4〔Q1〜Q4（2026-10-30 診斷補丁單）：`{"detail":…}` 末位回退
 * ⇒ 摘要含 `Insufficient balance`；空體 ⇒ `body=empty`；非 JSON ⇒ 原文前 80 字回退生效；
 * 摘要非空（`{error:{message,code}}`）⇒ **仍只走摘要**（含 `code=9`、零 `body=`、不疊加）〕
 * ＋ **參數如實透傳面 6〔P1〜P6（2026-10-30 單）：`size` / `resolution` 有給就逐字送上游、
 * 不給就不帶、不替調用方補缺省值；成功回包 `upstream_request.sent_keys` **逐字等於**
 * 實際上游體鍵集（只回鍵名、零值）；`resolution` 1〜16 字非空字符串的值域門（17 字 /
 * 非字符串 ⇒ 400 ＋ 零扣費）〕**＋ 異步任務輪詢面 12〔R0〜R7 既有 8 ＋ R8〜R11 派單方
 * 2026-11-03 點名新增四例：同步不變 / `pending`×2→`completed` / 始終 `processing` 超時 /
 * `failed` 零洩露〕，
 * 覆盖派单方点名的 ①〜⑭ 与 v1.75 AC-604 / AC-605）：
 *   A. 路由面：① 无 / 错 scheme / 错前缀 / 未知金鑰 ⇒ **同一** 401 `KEY_INVALID`
 *      （不泄露具体原因）；③ 非白名单 path ⇒ 404、GET ⇒ 405；② 缺 / 短 / 超长 `X-Request-Id`
 *      ⇒ 400 且**零扣费**。
 *   B. 入参封闭键面：④ edits 缺 image、`n=2`、未知键、缺 prompt、超长 prompt、非 JSON、
 *      image 多键、`data:` 直塞、generations 带 image ⇒ 全 400 ＋ **零写入**。
 *   C. 限额与余额：⑤ 日限满 ⇒ 429 `LIMIT_DAY` ＋ `Retry-After` ＋ **流水行数不变**；
 *      ⑥ 分钟限满 ⇒ 429 `LIMIT_MINUTE` ＋ 零写入；⑦ 余额不足 ⇒ 402 ＋ **零写入**。
 *   D. 上游失败与退款：⑧ 上游 5xx ⇒ 502 ＋ **退款流水存在且余额复原**；⑨ 超时 ⇒ 502
 *      （`status:0`）同理退款；另加缺配置 ⇒ 503、200 缺图片字段 ⇒ 502。
 *   E. 成功与幂等：⑩ 200 ＋ 扣 10 金 ＋ usage 日 / 分钟各 +1 ＋ 回包**恰 6 键**
 *      （**v-next：新增 `upstream_request.sent_keys`**）；
 *      ⑪ 同 `X-Request-Id` 重放 ⇒ **余额只扣一次**（流水行数不增）＋ `idempotent:true`
 *      ＋ **上游被重新调用**；⑫ 回包 / 响应头 / 日志**零上游 key 字面**（逐字搜索 count=0）；
 *      ⑬ 400 / 401 / 429 三类错误回包键集**恰 3**；⑭ 上游请求体的 `image` 是**签名链**
 *      （非 `data:` 前缀、非本函数下载的字节）。
 *   F. 交付面静态门：`@cloudbase/node-sdk` 落 dependencies、`vercel.json`
 *      `functions.maxDuration=60` 且既有段一字未动、路由默认导出是函数、本套为第 33 个脚本（基线 26 ＋ ai-relay / ai-connect-page / ai-enhance / ai-enhance-discard / cloudfn-transport / object-key-pattern / ai-enhance-wire）、
 *      核心源码零 `data:image` 字面 / 零字节下载面。
 *   G. **data_url 转存面（v1.74 AC-601〜603）**：① `data_url` 成功（上傳恰 1 次、
 *      上游拿到的 `image` 是簽名鏈、回包恰 6 鍵、上傳字節＝解碼字節、鍵＝內容尋址族）；
 *      ② `storage_key` ＋ `data_url` 同給 ⇒ 400 ＋ **零扣費**；③ 前綴非法
 *      （`data:text/plain`）／mime 出封閉面（`image/jpg`）⇒ 400；④ 解碼後 > 2 MiB
 *      （恰 2 MiB＋1 合成圖）⇒ 400 ＋ 零扣費，恰 2 MiB ⇒ 放行；⑤ 魔數與 mime 不一致
 *      ⇒ 400；⑥ **全部回包与日志零命中 `data:` ＋ `image/` 拼裝前綴**（逐字搜索 count=0）；
 *      ⑦ 上傳失敗 ⇒ 503 `CONFIG_MISSING` 且 `message` 含「存儲」**不含**「配置」＋
 *      審計行 `{stage:'upload', key_prefix, bytes}`；另加：上游 500 ⇒ 502 ＋ 退款 ＋
 *      **不刪已上傳對象**（源碼零刪除調用面）、generations 帶 `data_url` ⇒ 400、
 *      base64 形態非法 ⇒ 400。
 *   H. **嘗試序號冪等鍵（v1.75 §3.67.7 補登注①(b)；AC-604 / AC-605）**：① 首筆**已退款**
 *      ⇒ 同 `X-Request-Id` 再到 ＝ **全新可計費嘗試**（重扣 10 金、`idempotent` 假、重新調
 *      上游 ——「先製造失敗拿退款、再重放拿成功圖」的 0 成本白嫖面封堵）；② 首筆**未退款**
 *      重放 ⇒ 不重扣、`idempotent` 真（旧行為不回退）；③ 連敗 N 次後成功 ⇒ **淨扣恰 10**
 *      （每敗一條 `REFUND`、原 `CHARGE` 行保留，流水逐字可審計）；④ 分 `X-Request-Id`
 *      互不影響 ＋「rid ＋ `:序號`」偽造鍵對抗樣本（派生鏈折一輪 sha256 ⇒ 不撞鍵）；
 *      ⑤ 嘗試序號讀不出（流水面故障）⇒ fail-closed 503 ＋ 零扣費（**絕不猜序號**）。
 *   S. **密鑰變量名（`secretPairOf` 純函數層、零 I/O、不連雲）**：① 只給
 *      `CLOUDBASE_SECRET_ID/KEY` ⇒ 解析出該對（兩族同給仍取 CLOUDBASE 優先）；
 *      ② 只給 `TENCENTCLOUD_SECRETID/KEY` ⇒ 回退成功（兩族都缺 ⇒ 空對、不拋）；
 *      ③ 兩族混給（甲族 id ＋ 乙族 key，兩方向）⇒ **不得拼成一對**（均回空對）＋
 *      兩個調用點只經唯一解析點、只在同族成對時帶憑據（無可用對時與舊版一致：
 *      不帶 `secretId` / `secretKey` 地 init）。
 *
 * 纪律：断言失败 ⇒ 退出码 1；**不打印任何明文金鑰 / 上游 key / 密文 / 令牌**（只打印长度与指纹）。
 */
/* **测试环境保护哨兵（硬防线）** —— 本套件只跑离线假 CARD：置 `XIAI_NO_REAL_CARD=1`。
   若哪个调用点漏注入假传输，`lib/cardApi.js` 会**当场抛错、零请求**（绝不悄悄打生产 CARD）。
   跑任何套件前**不得** export 真 `CARD_API_KEY`（见 `scripts/README-test-net.md`）。 */
process.env.XIAI_NO_REAL_CARD = '1'


import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const ledger = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/ledger.js'))
const aiKeys = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/aiKeys.js'))
const aiUpstream = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/aiUpstream.js'))
const aiUsage = require(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/aiUsage.js'))

/* 被测件（ESM）：共享路由工厂 ＋ 两个白名单薄壳路由（path 编码在文件名里）。 */
const routeModule = await import(pathToFileURL(path.join(ROOT, 'api/_lib/aiRoute.js')).href)
const editsRouteModule = await import(pathToFileURL(path.join(ROOT, 'api/ai/v1/images/edits.js')).href)
const generationsRouteModule = await import(pathToFileURL(path.join(ROOT, 'api/ai/v1/images/generations.js')).href)
const core = await import(pathToFileURL(path.join(ROOT, 'api/_lib/aiRelay.js')).href)

/* --------------------------------------------------------------------------- 0. 断言 / 读数
   --------------------------------------------------------------------------- */

let total = 0
let passed = 0
const failedIds = []
const sectionStats = {}

function section(name, title) {
  if (!sectionStats[name]) sectionStats[name] = { total: 0, passed: 0 }
  console.log(JSON.stringify({ section: name, title }))
}

function check(id, title, expected, actual) {
  total += 1
  const sec = id.slice(0, 1)
  if (!sectionStats[sec]) sectionStats[sec] = { total: 0, passed: 0 }
  const pass = JSON.stringify(expected) === JSON.stringify(actual)
  if (pass) passed += 1
  else failedIds.push(id)
  sectionStats[sec].total += 1
  if (pass) sectionStats[sec].passed += 1
  console.log(JSON.stringify({ id, case: title, pass, expected, actual }))
}

const shapeOf = (value) => Object.keys(value || {}).sort().join(',')
const sha256 = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex')
const randomHex = (tag) => sha256(`${tag}-${Date.now()}-${randomBytes(8).toString('hex')}`)
/** 回包内**逐字搜索**某串的出现次数（0 ＝ 完全不出现）。 */
const countIn = (text, needle) => (needle === '' ? -1 : String(text).split(needle).length - 1)

/* 凭据字面一律**拼装**（仓内不落整串；也避免自检源码里出现凭据形态的连续字面）。 */
const AUTH_HEADER = 'Author' + 'ization'
const BEARER_SCHEME = 'Bear' + 'er'
const KEY_PREFIX = 'sk-' + 'xiai-'

/* --------------------------------------------------------------------------- 1. 内存假 DB
   （形状对齐真实 SDK 使用面；`where(...).update(...)` 在**执行时**按过滤条件匹配 ＝
    单文档条件更新语义；`stats.writes` ＝ **零写入 / 零扣费**的机械判据）
   --------------------------------------------------------------------------- */

const tick = () => new Promise((resolve) => setImmediate(resolve))
const rowMatches = (row, match) => Object.keys(match).every((key) => row[key] === match[key])

function createFakeDb() {
  const buckets = new Map()
  const stats = { writes: 0, reads: 0, writeLog: [] }
  const bucketOf = (name) => {
    if (!buckets.has(name)) buckets.set(name, new Map())
    return buckets.get(name)
  }
  function makeQuery(map, state) {
    return {
      async get() {
        await tick()
        stats.reads += 1
        const rows = [...map.values()].filter((row) => rowMatches(row, state.match || {})).map((row) => Object.assign({}, row))
        return { data: rows }
      },
      async update(patch) {
        await tick()
        let updated = 0
        for (const row of map.values()) {
          if (rowMatches(row, state.match || {})) {
            Object.assign(row, patch)
            updated += 1
          }
        }
        stats.writes += 1
        stats.writeLog.push({ action: 'update', match: state.match, updated })
        return { updated }
      }
    }
  }
  const db = {
    stats,
    bucketOf,
    collection(name) {
      const map = bucketOf(name)
      return {
        doc(id) {
          return {
            async get() {
              await tick()
              stats.reads += 1
              const row = map.get(id)
              return { data: row ? Object.assign({}, row) : null }
            },
            async set(doc) {
              await tick()
              /* SDK 同款约束（与 verify-ai-keys 同尺）：载荷带 `_id` ⇒ 抛「不能更新_id的值」
                 `code='INVALID_PARAM'`（真 SDK document.js 判据）；`add()` 不拦。 */
              if (doc && typeof doc === 'object' && Object.prototype.hasOwnProperty.call(doc, '_id')) {
                const error = new Error('不能更新_id的值')
                error.code = 'INVALID_PARAM'
                throw error
              }
              map.set(id, Object.assign({ _id: id }, doc))
              stats.writes += 1
              stats.writeLog.push({ action: 'set', id })
              return { updated: 1 }
            }
          }
        },
        async add(doc) {
          await tick()
          const id = typeof doc._id === 'string' && doc._id !== '' ? doc._id : `gen-${map.size + 1}-${Math.random().toString(36).slice(2, 8)}`
          if (map.has(id)) throw new Error('FAKE_DUPLICATE_ID')
          map.set(id, Object.assign({ _id: id }, doc))
          stats.writes += 1
          stats.writeLog.push({ action: 'add', id })
          return { _id: id }
        },
        where(match) {
          return makeQuery(map, { match })
        }
      }
    }
  }
  return db
}

const fakeDb = createFakeDb()
const writesNow = () => fakeDb.stats.writes
const flowRows = () => [...fakeDb.bucketOf('xiai_points_flow').values()]
const balanceOf = (uid) => {
  const row = fakeDb.bucketOf('xiai_balances').get(`bl-${uid}`)
  return row ? row.points : null
}
const usageCount = (uid, window) => {
  const bucket = window === 'DAY' ? aiUsage.dayBucketOf(new Date()) : aiUsage.minuteBucketOf(new Date())
  const row = fakeDb.bucketOf('xiai_ai_usage').get(aiUsage.usageIdOf(uid, window, bucket))
  return row ? row.count : 0
}

/* --------------------------------------------------------------------------- 2. 环境 / 金鑰 / 上游配置
   --------------------------------------------------------------------------- */

/* 合成环境（**脚本内不写任何真实密钥** —— secret 与上游 key 走运行期随机）。 */
const ENV_SECRET = randomHex('ai-relay-env')
const ENV = { XIAI_AI_UPSTREAM_SECRET: ENV_SECRET }
const UPSTREAM_KEY = randomHex('ai-upstream-key')
const IMG_URL = 'https://img.example.com/relay/sample-001.png'
const UPSTREAM_B64 = Buffer.from('offline-b64-payload', 'utf8').toString('base64')
const SIGNED_BASE = 'https://signed.example.com/xai-relay'

/* 四处注入（同一只读 / 单文档更新面；与 `verify-ai-keys` 同尺）。 */
const stores = {
  balances: fakeDb.collection('xiai_balances'),
  flow: fakeDb.collection('xiai_points_flow'),
  keys: fakeDb.collection('xiai_ai_keys'),
  upstream: fakeDb.collection('xiai_ai_upstream'),
  usage: fakeDb.collection('xiai_ai_usage')
}

/* **四处注入缝**（与 `verify-ai-keys` 同尺；`createHandler(deps)` 之后会以同一假体再接一次）。 */
ledger.setLedgerStoreProvider(() => ({ balances: stores.balances, flow: stores.flow }))
aiKeys.setAiKeyStoreProvider(() => ({ keys: stores.keys }))
aiUpstream.setUpstreamStoreProvider(() => ({ upstream: stores.upstream }))
aiUsage.setAiUsageStoreProvider(() => ({ usage: stores.usage, keys: stores.keys }))

const issued = {}
issued.ok = await aiKeys.issueAiKey({ uid: 'u-ok', label: '自检-主路', day_limit: 100, minute_limit: 60 })
issued.day = await aiKeys.issueAiKey({ uid: 'u-day', label: '自检-日限', day_limit: 1, minute_limit: 5 })
issued.min = await aiKeys.issueAiKey({ uid: 'u-min', label: '自检-分钟限', day_limit: 10, minute_limit: 1 })
issued.poor = await aiKeys.issueAiKey({ uid: 'u-poor', label: '自检-余额不足', day_limit: 100, minute_limit: 60 })
if (![issued.ok, issued.day, issued.min, issued.poor].every((r) => r && r.ok)) {
  console.log(JSON.stringify({ fatal: 'ISSUE_KEY_FAILED' }))
  process.exit(1)
}

/* 预置余额（**避免初始 50 发奖的写入混进零写入判据**）：主路 50、余额不足 5。 */
fakeDb.bucketOf('xiai_balances').set('bl-u-ok', { _id: 'bl-u-ok', uid: 'u-ok', points: 50, updated_at: 'seed' })
fakeDb.bucketOf('xiai_balances').set('bl-u-poor', { _id: 'bl-u-poor', uid: 'u-poor', points: 5, updated_at: 'seed' })

/* 预置用量行（日限满 / 分钟限满）。 */
const seedUsage = (uid, window, count) => {
  const bucket = window === 'DAY' ? aiUsage.dayBucketOf(new Date()) : aiUsage.minuteBucketOf(new Date())
  const id = aiUsage.usageIdOf(uid, window, bucket)
  fakeDb.bucketOf('xiai_ai_usage').set(id, { _id: id, uid, window, bucket: String(bucket), count, updated_at: 'seed' })
}
seedUsage('u-day', 'DAY', 1)
seedUsage('u-min', 'MINUTE', 1)

/* 上游配置（**真 `setUpstream` 写、真 `resolveUpstreamSecret` 读**；密文落假 DB）。 */
const UPSTREAM_TIMEOUT_MS = 2000

/* --------------------------------------------------------------------------- 3. 假上游（真 http 服务）
   --------------------------------------------------------------------------- */

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

let upstreamMode = 'url'
const upstreamHits = []
const hangingResponses = []
/* 異步任務輪詢面（`aa9b461`）：`GET /tasks/<id>` 按**腳本逐步**回（每次 shift 一步；
   只剩一步時重複回它 ⇒ 「始終 pending」可用）；取圖下載回真字節（不連外網）。 */
let taskSteps = []

const upstreamServer = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = null
  }
  upstreamHits.push({
    method: req.method,
    url: req.url,
    auth: String(req.headers.authorization || ''),
    raw,
    body: parsed
  })
  const json = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload))
  }
  /* 異步任務：`GET <base_url>/tasks/<id>` 按腳本逐步回；`/fake-task-image*` 回下載字節。
     （兩支都在 `upstreamMode` 分派**之前** ⇒ 與既有 POST 模式互不干擾；仍記進 `upstreamHits`。） */
  if (req.method === 'GET' && String(req.url).indexOf('/tasks/') !== -1) {
    const step = taskSteps.length > 1 ? taskSteps.shift() : taskSteps[0]
    return json(200, step || { status: 'pending' })
  }
  if (req.method === 'GET' && String(req.url).indexOf('/fake-task-image') !== -1) {
    res.writeHead(200, { 'Content-Type': 'image/png' })
    return res.end('offline-task-image-bytes')
  }
  if (upstreamMode === 'hang') {
    hangingResponses.push(res) /* 永不回 ⇒ 由 `timeout_ms` 触发中止 */
    return
  }
  if (upstreamMode === '500') return json(500, { error: { message: 'upstream exploded' } })
  if (upstreamMode === 'non-json') {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    return res.end('<html>not json</html>')
  }
  if (upstreamMode === 'no-image') return json(200, { data: [] })
  /* U 段（非 2xx 錯誤體摘要面）：402 帶錯誤 JSON ／ 400 純文本（非 JSON）／402 帶 48 位長隨機串。 */
  if (upstreamMode === 'err-402') return json(402, { error: { message: 'insufficient quota', type: 'insufficient_quota', code: '402' } })
  if (upstreamMode === 'err-400-text') {
    res.writeHead(400, { 'Content-Type': 'text/plain' })
    return res.end('<html>upstream bad request</html>')
  }
  if (upstreamMode === 'err-402-leak') return json(402, { message: 'sk-' + 'a'.repeat(48) })
  /* Q 段（2026-10-30 診斷補丁單）：FastAPI `detail` / 空體 / 非 JSON / `error` 字符串 —— 四發均 402。 */
  if (upstreamMode === 'err-402-detail') return json(402, { detail: 'Insufficient balance' })
  if (upstreamMode === 'err-402-empty') {
    res.writeHead(402, { 'Content-Type': 'text/plain' })
    return res.end('')
  }
  if (upstreamMode === 'err-402-text') {
    res.writeHead(402, { 'Content-Type': 'text/plain' })
    return res.end('Internal error')
  }
  if (upstreamMode === 'err-402-error') return json(402, { error: { message: 'x', code: '9' } })
  if (upstreamMode === 'b64') return json(200, { data: [{ b64_json: UPSTREAM_B64, mime: 'image/png', sha256: sha256('offline') }] })
  /* T 段（形狀診斷面）：两份 2xx 無圖回包 ＋ 一份正常回包（鍵名診斷 / 零值泄露 / 既有行為不破）。 */
  if (upstreamMode === 'shape-task') return json(200, { code: 0, message: 'ok', data: { task_id: 't-1', status: 'pending' } })
  /* 異步入隊回執（`data[0].task_id` 非空 ⇒ 輪詢路）／「確實無 `task_id`」對照（維持舊診斷）。 */
  if (upstreamMode === 'task-enqueue') return json(200, { code: 0, message: 'ok', data: [{ task_id: 't-relay-0001', status: 'pending' }] })
  if (upstreamMode === 'no-task') return json(200, { code: 0, message: 'ok', data: [{ status: 'queued' }] })
  if (upstreamMode === 'shape-item') return json(200, { data: [{ image_url: 'https://x/y.png' }] })
  if (upstreamMode === 'shape-ok') return json(200, { data: [{ url: 'https://x/y.png' }] })
  return json(200, { data: [{ url: IMG_URL }] })
})

const upstreamPort = await listen(upstreamServer)
const BASE_URL = `https://127.0.0.1:${upstreamPort}/v1`
/* 用真 `setUpstream` 重写成实际端口（同一行整行 set，键面不变）。 */
const setupFinal = await aiUpstream.setUpstream(
  { actor_uid: 'u-relay-selfcheck', base_url: BASE_URL, model: 'model-under-test', key: UPSTREAM_KEY, timeout_ms: UPSTREAM_TIMEOUT_MS },
  ENV
)
if (!setupFinal || setupFinal.ok !== true) {
  console.log(JSON.stringify({ fatal: 'UPSTREAM_CONFIG_FAILED', reason: setupFinal && setupFinal.reason }))
  process.exit(1)
}

/* --------------------------------------------------------------------------- 4. 被测件（真路由 handler）＋ 注入缝
   --------------------------------------------------------------------------- */

const fetchLog = []
const injectedFetch = async (url, init) => {
  fetchLog.push({ url: String(url), method: (init && init.method) || 'GET' })
  /* `base_url` 必须 https（值域门）；回环假上游是 http ⇒ 只改写协议，**不改主机与路径**。 */
  const target = String(url).replace('https://127.0.0.1', 'http://127.0.0.1')
  return globalThis.fetch(target, init)
}

const injectedResolveImageUrlCalls = []
const injectedResolveImageUrl = async (storageKey) => {
  injectedResolveImageUrlCalls.push(String(storageKey))
  return `${SIGNED_BASE}/${encodeURIComponent(String(storageKey))}?sig=offline`
}

/* `data_url` 转存假体：**同内容寻址口径**（`xiai/images/` ＋ sha256 前 2 位 ＋ 斜線 ＋
   sha256 ＋ 擴展名）；只记字节数与键面，**不打印任何字节**。 */
const FAKE_ENV_ID = 'xiai-env-selfcheck'
const sha256Bytes = (buf) => createHash('sha256').update(buf).digest('hex')
const uploadCalls = []
const injectedUploadImage = async (bytes, ext) => {
  const buf = Buffer.from(bytes)
  const digest = sha256Bytes(buf)
  const cloudPath = `xiai/images/${digest.slice(0, 2)}/${digest}${ext}`
  uploadCalls.push({ ext: String(ext), bytes: buf.length, cloudPath, head: buf.subarray(0, 8).toString('hex') })
  return { fileID: `${FAKE_ENV_ID}/${cloudPath}`, cloudPath }
}

/* 全部回包原文（供 G 段「回包零命中」逐字搜索）。 */
const allRaws = []

const logs = []
let fixedNowMs = 1_800_000_000_000

const deps = {
  stores,
  env: ENV,
  fetch: injectedFetch,
  now: () => fixedNowMs,
  resolveImageUrl: injectedResolveImageUrl,
  uploadImage: injectedUploadImage,
  logger: { log: (line) => logs.push(String(line)) }
}

const sutHandler = routeModule.createHandler(deps)
const configMissingHandler = routeModule.createHandler(Object.assign({}, deps, { env: {} }))
/* 上傳失敗面（G 段⑦）：同一份实现、只把 `uploadImage` 换成必抛假体（**不连云端**）。 */
const uploadFailHandler = routeModule.createHandler(
  Object.assign({}, deps, {
    uploadImage: async () => {
      throw new Error('FAKE_UPLOAD_UNAVAILABLE')
    }
  })
)

const sutServer = createServer((req, res) => {
  Promise.resolve(sutHandler(req, res)).catch(() => {
    try {
      res.statusCode = 503
      res.end(JSON.stringify({ ok: false, reason: 'CONFIG_MISSING', message: 'handler threw' }))
    } catch {
      /* 响应已发出 */
    }
  })
})
const sutPort = await listen(sutServer)

/** 观察到的错误面（reason → status）；E8 与冻结表逐条对照。 */
const observed = {}

/**
 * 打一发请求（真 HTTP 到被测路由）。
 * @param {{method?:string, routePath?:string, key?:string|null, rawAuth?:string,
 *          requestId?:string|null, body?:object, rawBody?:string, handler?:function}} [options]
 */
async function call(options = {}) {
  const {
    method = 'POST',
    routePath = '/api/ai/v1/images/generations',
    key = issued.ok.key,
    rawAuth,
    requestId = 'rid-default-01',
    body,
    rawBody,
    handler
  } = options
  const headers = {}
  if (rawAuth !== undefined) headers[AUTH_HEADER] = rawAuth
  else if (key !== null && key !== undefined) headers[AUTH_HEADER] = `${BEARER_SCHEME} ${key}`
  if (requestId !== null && requestId !== undefined) headers['X-Request-Id'] = requestId
  const payload = rawBody !== undefined ? rawBody : JSON.stringify(body || { prompt: '刻一枚閒章：心安即是歸處' })
  const target = `http://127.0.0.1:${sutPort}${routePath}`
  const init = { method, headers }
  if (method !== 'GET') init.body = payload
  const run = handler || sutHandler
  let res = null
  if (run === sutHandler) {
    res = await globalThis.fetch(target, init)
  } else {
    /* 配置缺失这一发走同一台服务器的另一份 handler（直接在本进程内造一对假 req / res）。 */
    res = await runDirect(run, { method, url: routePath, headers }, init.body)
  }
  const textBody = await res.text()
  let json = null
  try {
    json = JSON.parse(textBody)
  } catch {
    json = null
  }
  const entry = {
    status: res.status,
    reason: json && json.reason ? json.reason : null,
    body: json,
    raw: textBody,
    headers:
      res.headers && typeof res.headers.entries === 'function'
        ? Object.fromEntries(res.headers.entries())
        : Object.assign({}, res.headers)
  }
  allRaws.push(textBody)
  if (entry.reason) observed[entry.reason] = entry.status
  return entry
}

/** 直调另一份 handler（不占端口）：用最小 req / res 适配层跑真 handler。 */
function runDirect(handler, reqLike, bodyText) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) {
        this.headers[String(key).toLowerCase()] = value
      },
      end(payload) {
        chunks.push(Buffer.from(String(payload)))
        resolve({
          status: this.statusCode,
          headers: this.headers,
          text: async () => Buffer.concat(chunks).toString('utf8')
        })
      }
    }
    const req = Object.assign({}, reqLike, {
      body: bodyText,
      on() {
        /* readBody 只在 `req.on` 存在时走流；这里直接给 `body` ⇒ 不会进流分支 */
      }
    })
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

const balanceSnapshot = () => ({ ok: balanceOf('u-ok'), poor: balanceOf('u-poor') })
const flowSnapshot = () => flowRows().length
const writeSnapshot = () => writesNow()

/* ===========================================================================
   A 段：路由面（方法 / path / 鉴权 / X-Request-Id）
   =========================================================================== */
section('A', '路由面：405 / 404 / 同一 401 / X-Request-Id 400 ＋ 零扣费')

const A1 = await call({ method: 'GET', requestId: 'rid-A01-0001' })
check('A1', 'GET ⇒ 405 METHOD_NOT_ALLOWED（Allow: POST）＋ 错误回包恰 3 键', { status: 405, reason: 'METHOD_NOT_ALLOWED', allow: 'POST', keys: 'message,ok,reason' }, { status: A1.status, reason: A1.reason, allow: A1.headers.allow, keys: shapeOf(A1.body) })

const A2 = await call({ routePath: '/api/ai/v1/models', requestId: 'rid-A02-0001' })
const A3 = await call({ routePath: '/api/ai/v1/images/edits/extra', requestId: 'rid-A03-0001' })
const A4 = await call({ routePath: '/api/ai/v1/', requestId: 'rid-A04-0001' })
check('A3', '非白名单 path（models / 多段 / 空）⇒ 一律 404 PATH_NOT_ALLOWED', { models: [404, 'PATH_NOT_ALLOWED'], multi: [404, 'PATH_NOT_ALLOWED'], empty: [404, 'PATH_NOT_ALLOWED'] }, { models: [A2.status, A2.reason], multi: [A3.status, A3.reason], empty: [A4.status, A4.reason] })

const A5 = await call({ key: null, requestId: 'rid-A05-0001' })
const A6 = await call({ rawAuth: 'Feicui ' + 'token-abc12345', requestId: 'rid-A06-0001' })
const A7 = await call({ rawAuth: `${BEARER_SCHEME} ${'sk-other-'}${'a'.repeat(24)}`, requestId: 'rid-A07-0001' })
const A8 = await call({ key: `${KEY_PREFIX}${'f'.repeat(32)}`, requestId: 'rid-A08-0001' })
check('A5', '① 无 / 错 scheme / 错前缀 / 未知金鑰 ⇒ **同一** 401 KEY_INVALID（message 逐字相同、恰 3 键、不泄露原因）', { codes: [401, 401, 401, 401], reasons: 'KEY_INVALID', sameMessage: true, keys: 'message,ok,reason' }, { codes: [A5.status, A6.status, A7.status, A8.status], reasons: [A5.reason, A6.reason, A7.reason, A8.reason].filter((r) => r === 'KEY_INVALID').length === 4 ? 'KEY_INVALID' : 'DIFF', sameMessage: new Set([A5.body && A5.body.message, A6.body && A6.body.message, A7.body && A7.body.message, A8.body && A8.body.message]).size === 1, keys: shapeOf(A5.body) })

const writesBeforeA9 = writeSnapshot()
const flowBeforeA9 = flowSnapshot()
const A9 = await call({ requestId: null })
check('A9', '② 缺 X-Request-Id ⇒ 400 INVALID_ARGUMENT ＋ **零扣费**（写计数与流水行数均不变）', { status: 400, reason: 'INVALID_ARGUMENT', writes: 0, flow: 0 }, { status: A9.status, reason: A9.reason, writes: writeSnapshot() - writesBeforeA9, flow: flowSnapshot() - flowBeforeA9 })

const A10a = await call({ requestId: 'short12' })
const A10b = await call({ requestId: 'x'.repeat(65) })
check('A10', 'X-Request-Id 长度界（7 字 / 65 字）⇒ 均 400 INVALID_ARGUMENT（8〜64 才放行）', { short: [400, 'INVALID_ARGUMENT'], long: [400, 'INVALID_ARGUMENT'] }, { short: [A10a.status, A10a.reason], long: [A10b.status, A10b.reason] })

/* ===========================================================================
   B 段：入参封闭键面（全部在任何写入之前）
   =========================================================================== */
section('B', '入参封闭键面：edits 缺 image / n=2 / 未知键 / prompt 形态 / 非 JSON / image 形态')

const writesBeforeB = writeSnapshot()
const flowBeforeB = flowSnapshot()
const EDITS = '/api/ai/v1/images/edits'
const GOOD_IMAGE = { storage_key: 'cloud://env-test/relay/ref-001.png' }

const B1 = await call({ routePath: EDITS, body: { prompt: '幫我刻一枚閒章' }, requestId: 'rid-B01-0001' })
const B2 = await call({ body: { prompt: '刻印', n: 2 }, requestId: 'rid-B02-0001' })
const B3 = await call({ body: { prompt: '刻印', foo: 1 }, requestId: 'rid-B03-0001' })
const B4 = await call({ body: {}, requestId: 'rid-B04-0001' })
const B5 = await call({ body: { prompt: 'a'.repeat(2001) }, requestId: 'rid-B05-0001' })
const B6 = await call({ rawBody: '<html>not json</html>', requestId: 'rid-B06-0001' })
const B7 = await call({ routePath: EDITS, body: { prompt: '刻印', image: Object.assign({}, GOOD_IMAGE, { mime: 'image/png' }) }, requestId: 'rid-B07-0001' })
const B8 = await call({ routePath: EDITS, body: { prompt: '刻印', image: { storage_key: 'data:image/png;base64,QUFBQQ==' } }, requestId: 'rid-B08-0001' })
const B9 = await call({ body: { prompt: '刻印', image: GOOD_IMAGE }, requestId: 'rid-B09-0001' })

check('B1', '④ edits 缺 image ⇒ 400', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B1.status, reason: B1.reason })
check('B2', '④ n=2 ⇒ 400（n 只能为 1）', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B2.status, reason: B2.reason })
check('B3', '④ 未知键 ⇒ 400（封闭键面，不静默丢）', { status: 400, reason: 'INVALID_ARGUMENT', mentions: true }, { status: B3.status, reason: B3.reason, mentions: countIn(B3.body && B3.body.message, 'foo') === 1 })
check('B4', '④ 缺 prompt ⇒ 400', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B4.status, reason: B4.reason })
check('B5', '④ prompt 2001 字 ⇒ 400（上限 2000）', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B5.status, reason: B5.reason })
check('B6', '④ 非 JSON 请求体 ⇒ 400', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B6.status, reason: B6.reason })
check('B7', '④ image 多一个键（storage_key ＋ mime）⇒ 400', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B7.status, reason: B7.reason })
check('B8', '④ image 用 data: 直塞 ⇒ 400（不接受 base64 直塞）', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B8.status, reason: B8.reason })
check('B9', '④ generations 带 image ⇒ 400（image 只适用 images/edits）', { status: 400, reason: 'INVALID_ARGUMENT' }, { status: B9.status, reason: B9.reason })
check('B10', '④ 整段 B（9 发）⇒ **零写入、零流水行**（判定全在任何写入之前）', { writes: 0, flow: 0 }, { writes: writeSnapshot() - writesBeforeB, flow: flowSnapshot() - flowBeforeB })

/* ===========================================================================
   C 段：限额与余额（零扣费）
   =========================================================================== */
section('C', '限额与余额：日限满 / 分钟限满 / 余额不足 ⇒ 拒且零扣费')

const writesBeforeC = writeSnapshot()
const flowBeforeC = flowSnapshot()
const C1 = await call({ key: issued.day.key, requestId: 'rid-C01-0001' })
check('C1', '⑤ 日限满 ⇒ 429 LIMIT_DAY ＋ Retry-After 秒数 ＋ **流水行数不变**', { status: 429, reason: 'LIMIT_DAY', retryAfterOk: true, writes: 0, flow: 0, keys: 'message,ok,reason' }, { status: C1.status, reason: C1.reason, retryAfterOk: /^\d+$/.test(C1.headers['retry-after'] || '') && Number(C1.headers['retry-after']) >= 1, writes: writeSnapshot() - writesBeforeC, flow: flowSnapshot() - flowBeforeC, keys: shapeOf(C1.body) })

const C2 = await call({ key: issued.min.key, requestId: 'rid-C02-0001' })
check('C2', '⑥ 分钟限满 ⇒ 429 LIMIT_MINUTE ＋ Retry-After ＋ **零写入**', { status: 429, reason: 'LIMIT_MINUTE', retryAfterOk: true, writes: 0 }, { status: C2.status, reason: C2.reason, retryAfterOk: /^\d+$/.test(C2.headers['retry-after'] || '') && Number(C2.headers['retry-after']) >= 1, writes: writeSnapshot() - writesBeforeC })

const C3 = await call({ key: issued.poor.key, requestId: 'rid-C03-0001' })
check('C3', '⑦ 余额不足（5 金 < 10 金）⇒ 402 INSUFFICIENT_POINTS ＋ **零写入**（余额仍 5）', { status: 402, reason: 'INSUFFICIENT_POINTS', writes: 0, balance: 5 }, { status: C3.status, reason: C3.reason, writes: writeSnapshot() - writesBeforeC, balance: balanceOf('u-poor') })

/* ===========================================================================
   D 段：上游失败与退款（退款流水 ＋ 余额复原）
   =========================================================================== */
section('D', '上游失败与退款：5xx / 超时 / 缺配置 / 200 缺图片 ⇒ 502·503 ＋ 退款')

const EDITS_BODY = { prompt: '刻一枚朱文閒章', image: GOOD_IMAGE }

/* D1：上游 500。 */
upstreamMode = '500'
const writesBeforeD1 = writeSnapshot()
const D1 = await call({ routePath: EDITS, body: EDITS_BODY, requestId: 'rid-D01-0001' })
const d1Charge = flowRows().filter((r) => r.kind === 'CHARGE' && String(r.ref_id).includes('rid-D01-0001'))
const d1Refund = flowRows().filter((r) => r.kind === 'REFUND' && String(r.ref_id).includes('rid-D01-0001'))
check('D1', '⑧ 上游 5xx ⇒ 502 UPSTREAM_ERROR（带上游状态码 500）＋ **退款流水存在**（同 ref_id、delta=+10、kind=REFUND）＋ **余额复原 50**', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 500, chargeRows: 1, refundRows: 1, refundDelta: 10, refundRefIdMatches: true, balance: 50, keys: 'message,ok,reason,status' }, { status: D1.status, reason: D1.reason, upstreamStatus: D1.body && D1.body.status, chargeRows: d1Charge.length, refundRows: d1Refund.length, refundDelta: d1Refund[0] ? d1Refund[0].delta : null, refundRefIdMatches: Boolean(d1Charge[0] && d1Refund[0] && d1Refund[0].ref_id === d1Charge[0].ref_id && d1Refund[0].ref_type === 'AI_IMAGE'), balance: balanceOf('u-ok'), keys: shapeOf(D1.body) })

/* D2：上游超时（永不回 ⇒ `timeout_ms` 2000ms 触发中止）。 */
upstreamMode = 'hang'
const D2 = await call({ routePath: EDITS, body: EDITS_BODY, requestId: 'rid-D02-0001' })
upstreamMode = 'url'
for (const res of hangingResponses.splice(0)) {
  try {
    res.destroy()
  } catch {
    /* 已断开 */
  }
}
const d2Refund = flowRows().filter((r) => r.kind === 'REFUND' && String(r.ref_id).includes('rid-D02-0001'))
check('D2', '⑨ 上游超时 ⇒ 502 UPSTREAM_ERROR（status=0）＋ **退款流水存在** ＋ 余额复原 50', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 0, refundRows: 1, refundDelta: 10, balance: 50 }, { status: D2.status, reason: D2.reason, upstreamStatus: D2.body && D2.body.status, refundRows: d2Refund.length, refundDelta: d2Refund[0] ? d2Refund[0].delta : null, balance: balanceOf('u-ok') })

/* D3：上游配置缺失（env 空 ⇒ 真 `resolveUpstreamSecret` fail-closed）。 */
const writesBeforeD3 = writeSnapshot()
const flowBeforeD3 = flowSnapshot()
const D3 = await call({ requestId: 'rid-D03-0001', handler: configMissingHandler })
check('D3', '缺上游主密钥（env 空）⇒ 503 CONFIG_MISSING ＋ **零扣费**（写计数与流水行数均不变）', { status: 503, reason: 'CONFIG_MISSING', writes: 0, flow: 0, balance: 50 }, { status: D3.status, reason: D3.reason, writes: writeSnapshot() - writesBeforeD3, flow: flowSnapshot() - flowBeforeD3, balance: balanceOf('u-ok') })

/* D4：上游 200 但缺图片字段。 */
upstreamMode = 'no-image'
const D4 = await call({ routePath: EDITS, body: EDITS_BODY, requestId: 'rid-D04-0001' })
upstreamMode = 'url'
const d4Refund = flowRows().filter((r) => r.kind === 'REFUND' && String(r.ref_id).includes('rid-D04-0001'))
check('D4', '上游 200 却缺图片字段 ⇒ 502（status=200，不伪装成功）＋ 退款 ＋ 余额复原 50', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 200, refundRows: 1, balance: 50 }, { status: D4.status, reason: D4.reason, upstreamStatus: D4.body && D4.body.status, refundRows: d4Refund.length, balance: balanceOf('u-ok') })

/* ===========================================================================
  T 段：上游 2xx 無圖的**鍵名診斷**（派單方診斷單 · `shapeOutlineOf` 純函數零值泄露）
  =========================================================================== */
section('T', '上游 200 但無圖：message 附鍵名輪廓（只帶鍵名、零值泄露、鍵集仍恰 4、成功面不破）')

/* 獨立 uid ＋ 預置 50 金（不動 u-ok 的餘額 / 用量基線）。 */
issued.shape = await aiKeys.issueAiKey({ uid: 'u-shape', label: '自检-形状诊断', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-shape', { _id: 'bl-u-shape', uid: 'u-shape', points: 50, updated_at: 'seed' })

/* T1：上游 200 回「任務輪詢形」（`data` 是物件、無圖）⇒ 502，message 帶 `data` 與
   `task_id` / `status` **鍵名**；回包鍵集仍恰 `message,ok,reason,status`（診斷不加鍵）。 */
upstreamMode = 'shape-task'
const T1 = await call({ key: issued.shape.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-T01-0001' })
upstreamMode = 'url'
console.log(JSON.stringify({ DEBUG_T1_LOGS: logs.slice(-6) }))
check('T1', '① 上游 200 但回「任務輪詢形」（無圖）⇒ 502 UPSTREAM_ERROR（status=200）＋ message 含 `data` 與 `task_id` / `status` **鍵名**＋ 回包鍵集不變', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 200, keys: 'message,ok,reason,status', hasData: true, hasTaskId: true, hasStatusKey: true }, { status: T1.status, reason: T1.reason, upstreamStatus: T1.body && T1.body.status, keys: shapeOf(T1.body), hasData: countIn(T1.body && T1.body.message, 'data') >= 1, hasTaskId: countIn(T1.body && T1.body.message, 'task_id') >= 1, hasStatusKey: countIn(T1.body && T1.body.message, 'status') >= 1 })

/* T2：上游 200 回 `{data:[{image_url}]}`（`imageOf` 不認此鍵）⇒ 502，message 帶 `image_url` 鍵名。 */
upstreamMode = 'shape-item'
const T2 = await call({ key: issued.shape.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-T02-0001' })
upstreamMode = 'url'
check('T2', '② 上游 200 但回 `{data:[{image_url}]}`（`imageOf` 不認）⇒ 502 ＋ message 含 `image_url` 鍵名', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 200, hasImageUrl: true }, { status: T2.status, reason: T2.reason, upstreamStatus: T2.body && T2.body.status, hasImageUrl: countIn(T2.body && T2.body.message, 'image_url') >= 1 })

/* T3：**零泄露**：上述兩份 502 回包（錯誤體 ＋ 響應頭序列化成字符串）逐字搜索
   `https://x/y.png`（shape-item 的值）與 `t-1`（shape-task 的值）⇒ count=0（證明只帶鍵名）。 */
const t3LeakText = JSON.stringify(T1.body) + JSON.stringify(T1.headers) + JSON.stringify(T2.body) + JSON.stringify(T2.headers)
check('T3', '③ 零泄露：兩份診斷回包（錯誤體 ＋ 響應頭序列化）逐字搜索 `https://x/y.png` 與 `t-1` ⇒ count=0（只帶鍵名、絕無值）', { imageUrlValues: 0, taskIdValues: 0 }, { imageUrlValues: countIn(t3LeakText, 'https://x/y.png'), taskIdValues: countIn(t3LeakText, 't-1') })

/* T4：正常回包（`{data:[{url}]}`）⇒ 仍 200 且 `image.url` 逐字透傳（既有行為不被診斷改動破壞）。 */
upstreamMode = 'shape-ok'
const T4 = await call({ key: issued.shape.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-T04-0001' })
upstreamMode = 'url'
check('T4', '④ 正常 `{data:[{url}]}` 回包 ⇒ 仍 200 且 `image.url` 逐字透傳（成功面恰 6 鍵 **v-next：新增 upstream_request.sent_keys**、診斷面零侵擾）', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', url: 'https://x/y.png', ok: true }, { status: T4.status, keys: shapeOf(T4.body), url: T4.body && T4.body.image && T4.body.image.url, ok: T4.body && T4.body.ok })

/* ===========================================================================
  U 段：上游**非 2xx 錯誤體摘要**（派單方診斷單 · `upstreamErrorDigestOf` 純函數、
  零敏感：長隨機串/base64 一律 `<redacted>`、截 120 字；非 JSON / 超時不附、文案不變）
  =========================================================================== */
section('U', '上游非 2xx：message 附錯誤體摘要（可讀 message / code / type；零敏感、鍵集仍恰 4、超時文案逐字不變）')

/* 獨立 uid ＋ 預置 50 金（不動 u-ok / u-shape 的餘額與用量軌跡；四發均失敗退款 ⇒ 淨額 50）。 */
issued.diag = await aiKeys.issueAiKey({ uid: 'u-diag', label: '自检-错误体摘要', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-diag', { _id: 'bl-u-diag', uid: 'u-diag', points: 50, updated_at: 'seed' })

/* U1：上游 402 ＋ 錯誤 JSON ⇒ 502（status=402）＋ message 含 `insufficient quota` 與 `insufficient_quota`。 */
upstreamMode = 'err-402'
const U1 = await call({ key: issued.diag.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-U01-0001' })
upstreamMode = 'url'
check('U1', '① 上游 402（`{error:{message,type,code}}`）⇒ 502 UPSTREAM_ERROR（status=402）＋ message 含 `insufficient quota` 與 `insufficient_quota` ＋ 鍵集不變', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 402, keys: 'message,ok,reason,status', hasMessage: true, hasType: true }, { status: U1.status, reason: U1.reason, upstreamStatus: U1.body && U1.body.status, keys: shapeOf(U1.body), hasMessage: countIn(U1.body && U1.body.message, 'insufficient quota') >= 1, hasType: countIn(U1.body && U1.body.message, 'insufficient_quota') >= 1 })

/* U2：上游 400 ＋ 純文本（非 JSON、摘要空）⇒ 502，message ＝ 現有文案＋**原文前 80 字回退**
   （2026-10-30 診斷補丁單改判：原「逐字等於現有文案」編碼的是摘要單之前的語義 —— 體非空但摘要空
   時現在必須附 `body=` 回退，否則「空體」與「有體讀不懂」無法區分；仍不崩、無巨型原文）。 */
upstreamMode = 'err-400-text'
const U2 = await call({ key: issued.diag.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-U02-0001' })
upstreamMode = 'url'
check('U2', '② 上游 400 ＋ 純文本（非 JSON、摘要空）⇒ 502 且 message ＝ 現有文案＋`（診斷：上游 400；body=…）` 原文回退（截 80 字、抹除後；有界、零亂碼、不崩）', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 400, hasBaseCopy: true, hasBodyFallback: true, bounded: true }, { status: U2.status, reason: U2.reason, upstreamStatus: U2.body && U2.body.status, hasBaseCopy: countIn(U2.body && U2.body.message, 'AI 上游調用失敗；本次已退款。') >= 1, hasBodyFallback: countIn(U2.body && U2.body.message, '（診斷：上游 400；body=') >= 1 && countIn(U2.body && U2.body.message, 'upstream bad request') >= 1, bounded: String(U2.body && U2.body.message).length <= 160 })

/* U3：上游 402 ＋ `{message:"sk-"+48×a}` ⇒ message 裡那串 48 位**必須被 `<redacted>`**。 */
const LEAK_NEEDLE = 'a'.repeat(48)
upstreamMode = 'err-402-leak'
const U3 = await call({ key: issued.diag.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-U03-0001' })
upstreamMode = 'url'
check('U3', '③ 上游 402（message 帶 `sk-`＋48 位長隨機串）⇒ message 含 `<redacted>` 且 48 位串逐字搜索 count=0（零敏感）', { status: 502, upstreamStatus: 402, hasRedacted: true, leakHits: 0, skHits: 0 }, { status: U3.status, upstreamStatus: U3.body && U3.body.status, hasRedacted: countIn(U3.body && U3.body.message, '<redacted>') >= 1, leakHits: countIn(U3.body && U3.body.message, LEAK_NEEDLE), skHits: countIn(U3.body && U3.body.message, 'sk-' + LEAK_NEEDLE) })

/* U4：超時（永不回 ⇒ `timeout_ms` 觸發中止 ⇒ fetch catch 分支）⇒ message **逐字等於**現有文案。 */
upstreamMode = 'hang'
const U4 = await call({ key: issued.diag.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-U04-0001' })
upstreamMode = 'url'
for (const res of hangingResponses.splice(0)) {
  try {
    res.destroy()
  } catch {
    /* 已断开 */
  }
}
check('U4', '④ 上游超時（fetch catch 分支；網絡錯同支）⇒ 502（status=0）＋ message **逐字等於現有文案**（不得被新診斷污染）', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 0, message: 'AI 上游調用失敗；本次已退款。' }, { status: U4.status, reason: U4.reason, upstreamStatus: U4.body && U4.body.status, message: U4.body && U4.body.message })

/* ===========================================================================
  Q 段：FastAPI 風格錯誤體與空體診斷回退（2026-10-30 診斷補丁單）
  `upstreamErrorDigestOf` 末位追加 `detail` / 字符串 `error` 兩檔；摘要空 ⇒
  `body=empty`（體空）/ 抹除後原文前 80 字（體非空）——**有摘要只用摘要、不疊加**）
  =========================================================================== */
section('Q', 'FastAPI detail ／ 字符串 error ／ 空體 body=empty ／ 原文前 80 字回退（有摘要仍只走摘要、不疊加）')

/* 專用 uid ＋ 預置 50 金（四發均失敗退款 ⇒ 淨額 50；不動 u-ok / u-diag / u-shape 餘額與用量軌跡）。 */
issued.q = await aiKeys.issueAiKey({ uid: 'u-diag-q', label: '自检-detail回退', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-diag-q', { _id: 'bl-u-diag-q', uid: 'u-diag-q', points: 50, updated_at: 'seed' })

/* Q1：上游 402 ＋ `{"detail":"Insufficient balance"}`（FastAPI 風格）⇒ 摘要取 `detail` 檔。 */
upstreamMode = 'err-402-detail'
const Q1 = await call({ key: issued.q.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-Q01-0001' })
upstreamMode = 'url'
check('Q1', '① 上游 402 ＋ `{\"detail\":\"Insufficient balance\"}`（FastAPI 風格）⇒ 502 UPSTREAM_ERROR（status=402）＋ message 含 `Insufficient balance`（`detail` 末位回退生效）', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 402, hasDetail: true, bodyFallbackHits: 0 }, { status: Q1.status, reason: Q1.reason, upstreamStatus: Q1.body && Q1.body.status, hasDetail: countIn(Q1.body && Q1.body.message, 'Insufficient balance') >= 1, bodyFallbackHits: countIn(Q1.body && Q1.body.message, 'body=') })

/* Q2：上游 402 ＋ **空體** ⇒ 摘要空 ＋ 體空 ⇒ message 含 `body=empty`（空體可與「有體讀不懂」區分）。 */
upstreamMode = 'err-402-empty'
const Q2 = await call({ key: issued.q.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-Q02-0001' })
upstreamMode = 'url'
check('Q2', '② 上游 402 ＋ 空體 ⇒ 502 ＋ message 含 `body=empty`（「空體」與「有體但我讀不懂」可區分）', { status: 502, upstreamStatus: 402, hasBodyEmpty: true }, { status: Q2.status, upstreamStatus: Q2.body && Q2.body.status, hasBodyEmpty: countIn(Q2.body && Q2.body.message, 'body=empty') >= 1 })

/* Q3：上游 402 ＋ 非 JSON `Internal error` ⇒ 摘要空 ＋ 體非空 ⇒ **原文前 80 字回退**。 */
upstreamMode = 'err-402-text'
const Q3 = await call({ key: issued.q.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-Q03-0001' })
upstreamMode = 'url'
check('Q3', '③ 上游 402 ＋ 非 JSON `Internal error` ⇒ 502 ＋ message 含 `Internal error`（原文前 80 字回退生效）', { status: 502, upstreamStatus: 402, hasRawHead: true }, { status: Q3.status, upstreamStatus: Q3.body && Q3.body.status, hasRawHead: countIn(Q3.body && Q3.body.message, 'Internal error') >= 1 })

/* Q4：上游 402 ＋ `{error:{message:"x",code:"9"}}` ⇒ 摘要**非空**（`code=9; message=x`）⇒
   仍優先走摘要：message 含 `code=9`、**不得**出現 `body=`（證明新加的原文回退不降級既有摘要面）。 */
upstreamMode = 'err-402-error'
const Q4 = await call({ key: issued.q.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-Q04-0001' })
upstreamMode = 'url'
check('Q4', '④ 上游 402 ＋ `{\"error\":{\"message\":\"x\",\"code\":\"9\"}}` ⇒ 摘要非空 ⇒ **仍優先走摘要**（message 含 `code=9`、**不含** `body=`；原文回退不疊加、不降級）', { status: 502, upstreamStatus: 402, hasCode: true, bodyFallbackHits: 0 }, { status: Q4.status, upstreamStatus: Q4.body && Q4.body.status, hasCode: countIn(Q4.body && Q4.body.message, 'code=9') >= 1, bodyFallbackHits: countIn(Q4.body && Q4.body.message, 'body=') })

/* ===========================================================================
   E 段：成功 / 幂等 / 回包形状 / 零泄露 / 图片不 base64 直塞
   =========================================================================== */
section('E', '成功回包恰 6 键（v-next：新增 upstream_request.sent_keys） / 扣 10 金 / usage 各 +1 / 幂等只扣一次 / 零 key 字面 / 签名链')

/* E1：url 形成功。 */
const E1 = await call({ body: { prompt: '刻一枚白文閒章' }, requestId: 'rid-E01-0001' })
check('E1', '⑩ 成功 ⇒ 200 ＋ 回包**恰 6 键**（**v-next：新增 upstream_request.sent_keys**） ＋ charge.points=10 ＋ 余额 50→40 ＋ usage 日 / 分钟各 +1 ＋ 图 url 逐字透传', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', points: 10, balanceAfter: 40, todayUsed: 1, minuteUsed: 1, url: IMG_URL, idempotent: false, ok: true }, { status: E1.status, keys: shapeOf(E1.body), points: E1.body && E1.body.charge && E1.body.charge.points, balanceAfter: E1.body && E1.body.charge && E1.body.charge.balance_after, todayUsed: E1.body && E1.body.usage && E1.body.usage.today && E1.body.usage.today.used, minuteUsed: E1.body && E1.body.usage && E1.body.usage.minute && E1.body.usage.minute.used, url: E1.body && E1.body.image && E1.body.image.url, idempotent: E1.body && E1.body.idempotent, ok: E1.body && E1.body.ok })

/* E2：b64 形成功（**不重编码**）。 */
upstreamMode = 'b64'
const E2 = await call({ body: { prompt: '刻一枚朱文閒章' }, requestId: 'rid-E02-0001' })
upstreamMode = 'url'
check('E2', '上游回 b64 ⇒ 回包 `image.b64` **逐字等于**上游值（不自己再编码一次）＋ 恰 6 键（**v-next：新增 upstream_request.sent_keys**） ＋ 余额 40→30 ＋ usage 日 +1', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', b64: UPSTREAM_B64, b64CountInRaw: 1, balanceAfter: 30, todayUsed: 2, mime: 'image/png' }, { status: E2.status, keys: shapeOf(E2.body), b64: E2.body && E2.body.image && E2.body.image.b64, b64CountInRaw: countIn(E2.raw, UPSTREAM_B64), balanceAfter: E2.body && E2.body.charge && E2.body.charge.balance_after, todayUsed: E2.body && E2.body.usage && E2.body.usage.today && E2.body.usage.today.used, mime: E2.body && E2.body.image && E2.body.image.mime })

/* E3：同 X-Request-Id 重放。 */
const E3_RID = 'rid-E03-0001'
const flowBeforeE3 = flowSnapshot()
const hitsBeforeE3 = upstreamHits.length
const E3a = await call({ body: { prompt: '刻一枚長方印' }, requestId: E3_RID })
const flowAfterFirst = flowSnapshot()
const hitsAfterFirst = upstreamHits.length
const E3b = await call({ body: { prompt: '刻一枚長方印' }, requestId: E3_RID })
const e3Charge = flowRows().filter((r) => r.kind === 'CHARGE' && String(r.ref_id).includes(E3_RID))
check('E3', '⑪ 同 X-Request-Id 重放 ⇒ **余额只扣一次**（流水行数不增、CHARGE 恰 1 行）＋ idempotent:true ＋ **上游被重新调用** ＋ idem_key=sha256(key_id:rid)；重放回包亦**恰 6 键**（**v-next：新增 upstream_request.sent_keys**）', { firstStatus: 200, firstBalance: 20, replayStatus: 200, replayBalance: 20, replayIdempotent: true, replayKeys: 'charge,idempotent,image,ok,upstream_request,usage', flowDeltaFirst: 1, flowDeltaReplay: 0, chargeRows: 1, upstreamCalls: [1, 1], idemKeyOk: true, todayUsed: 4 }, { firstStatus: E3a.status, firstBalance: E3a.body && E3a.body.charge && E3a.body.charge.balance_after, replayStatus: E3b.status, replayBalance: E3b.body && E3b.body.charge && E3b.body.charge.balance_after, replayIdempotent: E3b.body && E3b.body.idempotent, replayKeys: shapeOf(E3b.body), flowDeltaFirst: flowAfterFirst - flowBeforeE3, flowDeltaReplay: flowSnapshot() - flowAfterFirst, chargeRows: e3Charge.length, upstreamCalls: [hitsAfterFirst - hitsBeforeE3, upstreamHits.length - hitsAfterFirst], idemKeyOk: Boolean(e3Charge[0] && e3Charge[0].idem_key === sha256(`${issued.ok.key_id}:${E3_RID}`)), todayUsed: E3b.body && E3b.body.usage && E3b.body.usage.today && E3b.body.usage.today.used })

/* E4：回包 ＋ 响应头 ＋ 日志零上游 key 字面（成功与失败各一发）。 */
const e3RawAll = E3b.raw + JSON.stringify(E3b.headers)
const d1RawAll = D1.raw + JSON.stringify(D1.headers)
const logText = logs.join('\n')
check('E4', '⑫ 回包与响应头**零上游 key 字面**（成功 / 502 两发逐字搜索 count=0）＋ 日志零上游 key、零客户端金鑰', { upstreamInSuccess: 0, upstreamIn502: 0, upstreamInLogs: 0, clientKeyInLogs: 0 }, { upstreamInSuccess: countIn(e3RawAll, UPSTREAM_KEY), upstreamIn502: countIn(d1RawAll, UPSTREAM_KEY), upstreamInLogs: countIn(logText, UPSTREAM_KEY), clientKeyInLogs: countIn(logText, issued.ok.key) })

/* E5：400 / 401 / 429 错误回包键集恰 3。 */
check('E5', '⑬ 400 / 401 / 429 三类错误回包键集**恰 3 键**（ok / reason / message）', { e400: 'message,ok,reason', e401: 'message,ok,reason', e429: 'message,ok,reason' }, { e400: shapeOf(B3.body), e401: shapeOf(A5.body), e429: shapeOf(C1.body) })

/* E6 / E7：上游请求体的 image 是签名链；上游 URL / 方法 / 凭据形态。 */
upstreamMode = 'url'
const E6 = await call({ routePath: EDITS, body: EDITS_BODY, requestId: 'rid-E06-0001' })
const lastHit = upstreamHits[upstreamHits.length - 1]
const expectedSigned = `${SIGNED_BASE}/${encodeURIComponent(GOOD_IMAGE.storage_key)}?sig=offline`
check('E6', '⑭ 发往上游的请求体 `image` 是**签名链**（非 data: 前缀、逐字等于注入的换链结果）＋ 请求体零 base64 图片字节', { status: 200, imageIsSigned: true, imageIsData: false, imageExact: true, hasBase64Bytes: false, imageKeyCount: 1 }, { status: E6.status, imageIsSigned: String(lastHit.body.image).startsWith('https://'), imageIsData: String(lastHit.body.image).slice(0, 5) === 'data:', imageExact: lastHit.body.image === expectedSigned, hasBase64Bytes: /"image"\s*:\s*"[A-Za-z0-9+/=]{100,}"/.test(lastHit.raw), imageKeyCount: Object.keys(lastHit.body).filter((k) => k === 'image').length })

check('E7', '上游请求形态：URL ＝ base_url ＋ `/images/edits`、方法 POST、凭据只进上游头、body 带 model / n=1', { url: `${BASE_URL}/images/edits`, method: 'POST', authCount: 1, model: 'model-under-test', n: 1, promptOk: true }, { url: `https://127.0.0.1:${upstreamPort}${lastHit.url}`, method: lastHit.method, authCount: countIn(lastHit.auth, UPSTREAM_KEY), model: lastHit.body.model, n: lastHit.body.n, promptOk: lastHit.body.prompt === EDITS_BODY.prompt })

/* E8：八个错误面（九个 reason 字面）与冻结表逐条对照，且**没有第九个**。 */
const sortedMap = (value) =>
  Object.keys(value)
    .sort()
    .reduce((acc, key) => {
      acc[key] = value[key]
      return acc
    }, {})
check('E8', '8 个错误面（400/401/402/404/405/429×2/502/503）实测与冻结表逐条相等、零额外 reason', sortedMap(core.ERROR_SURFACE), sortedMap(observed))

/* E9：核心源码的图片面静态门（零 data:image 字面、零字节下载面、有 getTempFileURL 换链面）。 */
const coreSource = readFileSync(path.join(ROOT, 'api/_lib/aiRelay.js'), 'utf8')
check('E9', '核心源码：零 `data:image` 直塞字面、零图片字节下载面、`getTempFileURL` 换链面在场', { dataImage: 0, byteDownloads: 0, tempFileUrl: true }, { dataImage: countIn(coreSource, 'data:image'), byteDownloads: countIn(coreSource, 'downloadFile') + countIn(coreSource, 'createReadStream'), tempFileUrl: countIn(coreSource, 'getTempFileURL') >= 1 })

/* E10：日志只给布尔与状态码（零 prompt、零图片链接）。 */
check('E10', '日志零 prompt、零签名链、零 uid 之外的凭据形态（只给布尔与状态码）', { prompt: 0, signedLink: 0, hasTag: true }, { prompt: countIn(logText, '刻一枚'), signedLink: countIn(logText, SIGNED_BASE), hasTag: countIn(logText, 'xiai-ai-relay') >= 1 })

/* ===========================================================================
   G 段：data_url 转存面（v1.74 AC-601〜603）
   =========================================================================== */
section('G', 'data_url：三形态 / 兩者同給 400 / 前綴·mime·魔數門 / 2 MiB 界 / 上傳轉存 / 零命中')

/* 专用金鑰与余额（**不占用 u-ok 的余额轨迹** ⇒ E 段既有断言不受影响）。 */
issued.du = await aiKeys.issueAiKey({ uid: 'u-du', label: '自检-data_url', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-du', { _id: 'bl-u-du', uid: 'u-du', points: 100, updated_at: 'seed' })
if (!issued.du || issued.du.ok !== true) {
  console.log(JSON.stringify({ fatal: 'ISSUE_KEY_DU_FAILED' }))
  process.exit(1)
}
const DU_KEY = issued.du.key
const duBalance = () => balanceOf('u-du')

/* 合成图（**真实 1×1 PNG**；另备恰好 2 MiB、2 MiB＋1 与「JPEG 魔數冒充 PNG」的合成字节）。 */
const PNG_1PX_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const pngBytes = Buffer.from(PNG_1PX_B64, 'base64')
const pngDataUrl = `data:image/png;base64,${PNG_1PX_B64}`
const PNG_MAGIC_HEX = '89504e470d0a1a0a'
const pngDigest = sha256Bytes(pngBytes)
const pngCloudPath = `xiai/images/${pngDigest.slice(0, 2)}/${pngDigest}.png`
const pngFileID = `${FAKE_ENV_ID}/${pngCloudPath}`

/* G1：① `data_url` 成功（上傳恰 1 次、上游拿簽名鏈、回包恰 6 鍵）。 */
upstreamMode = 'url'
const g1UploadsBefore = uploadCalls.length
const g1HitsBefore = upstreamHits.length
const g1ResolvesBefore = injectedResolveImageUrlCalls.length
const G1 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '參考圖走 data_url 轉存', image: { data_url: pngDataUrl } }, requestId: 'rid-G01-0001' })
const g1Upload = uploadCalls[uploadCalls.length - 1]
const g1Hit = upstreamHits[upstreamHits.length - 1]
check('G1', '① `data_url` 成功 ⇒ 200 ＋ **上傳恰 1 次**（字節＝解碼字節、魔數＝PNG、鍵＝內容尋址族）＋ 上游 `image` 是**簽名鏈**（fileID 經 resolve 換鏈、非 `data:`、零 base64 字節）＋ 回包**恰 6 鍵**（**v-next：新增 upstream_request.sent_keys**） ＋ 扣 10 金', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', uploads: 1, uploadedBytes: pngBytes.length, uploadedHead: PNG_MAGIC_HEX, cloudPathExact: true, family: 'xiai/images/', upstreamCalls: 1, upstreamImageExact: true, upstreamImageIsData: false, upstreamRawDataPrefix: 0, upstreamRawB64: 0, resolveGotFileID: true, points: 10, balanceAfter: 90 }, { status: G1.status, keys: shapeOf(G1.body), uploads: uploadCalls.length - g1UploadsBefore, uploadedBytes: g1Upload && g1Upload.bytes, uploadedHead: g1Upload && g1Upload.head, cloudPathExact: Boolean(g1Upload && g1Upload.cloudPath === pngCloudPath), family: String(g1Upload && g1Upload.cloudPath).slice(0, core.IMAGE_KEY_FAMILY.length), upstreamCalls: upstreamHits.length - g1HitsBefore, upstreamImageExact: g1Hit.body.image === `${SIGNED_BASE}/${encodeURIComponent(pngFileID)}?sig=offline`, upstreamImageIsData: String(g1Hit.body.image).slice(0, 5) === 'data:', upstreamRawDataPrefix: countIn(g1Hit.raw, 'data:' + 'image/'), upstreamRawB64: countIn(g1Hit.raw, PNG_1PX_B64), resolveGotFileID: injectedResolveImageUrlCalls[g1ResolvesBefore] === pngFileID, points: G1.body && G1.body.charge && G1.body.charge.points, balanceAfter: duBalance() })

/* G2：② 两者同給 ⇒ 400 ＋ 零扣費（writes / flow / upload 三零）。 */
const g2Writes = writeSnapshot()
const g2Flow = flowSnapshot()
const g2Uploads = uploadCalls.length
const G2 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '兩鍵同給', image: { storage_key: 'cloud://env-selfcheck/relay/ref.png', data_url: pngDataUrl } }, requestId: 'rid-G02-0001' })
check('G2', '② `storage_key` ＋ `data_url` 同給 ⇒ 400 INVALID_ARGUMENT ＋ **零扣費**（写计数 / 流水行 / 上傳调用均不变）', { status: 400, reason: 'INVALID_ARGUMENT', writes: 0, flow: 0, uploads: 0 }, { status: G2.status, reason: G2.reason, writes: writeSnapshot() - g2Writes, flow: flowSnapshot() - g2Flow, uploads: uploadCalls.length - g2Uploads })

/* G3 / G3b：③ 前綴非法（`data:text/plain`）与 mime 出封闭面（`image/jpg`）⇒ 400。 */
const g3Writes = writeSnapshot()
const g3Flow = flowSnapshot()
const g3Uploads = uploadCalls.length
const G3 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '前綴非法', image: { data_url: 'data:text/plain;base64,SGVsbG8=' } }, requestId: 'rid-G03-0001' })
const G3b = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: 'mime 出封閉面', image: { data_url: `data:image/jpg;base64,${PNG_1PX_B64}` } }, requestId: 'rid-G03b-001' })
check('G3', '③ 前綴非法（`data:text/plain`）／mime 出封闭面（`image/jpg`）⇒ 均 400 ＋ **零扣費**（判定全在任何写入与上傳之前）', { prefix: [400, 'INVALID_ARGUMENT'], mime: [400, 'INVALID_ARGUMENT'], writes: 0, flow: 0, uploads: 0 }, { prefix: [G3.status, G3.reason], mime: [G3b.status, G3b.reason], writes: writeSnapshot() - g3Writes, flow: flowSnapshot() - g3Flow, uploads: uploadCalls.length - g3Uploads })

/* G4 / G4b：④ 解碼後 > 2 MiB（恰 2 MiB＋1）⇒ 400 ＋ 零扣費；恰 2 MiB ⇒ 放行。 */
const overBytes = Buffer.concat([pngBytes.subarray(0, 8), Buffer.alloc(core.IMAGE_DATA_URL_MAX_BYTES + 1 - 8, 0x41)])
const exactBytes = Buffer.concat([pngBytes.subarray(0, 8), Buffer.alloc(core.IMAGE_DATA_URL_MAX_BYTES - 8, 0x41)])
const g4Writes = writeSnapshot()
const g4Flow = flowSnapshot()
const g4Uploads = uploadCalls.length
const G4 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '超過 2 MiB', image: { data_url: `data:image/png;base64,${overBytes.toString('base64')}` } }, requestId: 'rid-G04-0001' })
/* **立刻**取 2 MiB＋1 那一发的零写入判据（再往下 G4b 是合法成功、会写入）。 */
const g4OverWrites = writeSnapshot() - g4Writes
const g4OverFlow = flowSnapshot() - g4Flow
const g4OverUploads = uploadCalls.length - g4Uploads
const g4bUploads = uploadCalls.length
const G4b = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '恰 2 MiB 邊界', image: { data_url: `data:image/png;base64,${exactBytes.toString('base64')}` } }, requestId: 'rid-G04b-0001' })
const g4bUpload = uploadCalls[uploadCalls.length - 1]
check('G4', '④ 解碼後 2 MiB＋1（合成 PNG 魔數）⇒ 400 ＋ **零扣費·零上傳**；**恰 2 MiB ⇒ 放行**（200 ＋ 上傳 2097152 字節）', { over: [400, 'INVALID_ARGUMENT'], overWrites: 0, overFlow: 0, overUploads: 0, exactStatus: 200, exactUploads: 1, exactBytes: 2097152, exactBalanceAfter: 80 }, { over: [G4.status, G4.reason], overWrites: g4OverWrites, overFlow: g4OverFlow, overUploads: g4OverUploads, exactStatus: G4b.status, exactUploads: uploadCalls.length - g4bUploads, exactBytes: g4bUpload && g4bUpload.bytes, exactBalanceAfter: duBalance() })

/* G5：⑤ 魔數與 mime 不一致（JPEG 魔數冒充 PNG）⇒ 400。 */
const jpegMagicBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const g5Writes = writeSnapshot()
const g5Flow = flowSnapshot()
const g5Uploads = uploadCalls.length
const G5 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '魔數與 mime 不符', image: { data_url: `data:image/png;base64,${jpegMagicBytes.toString('base64')}` } }, requestId: 'rid-G05-0001' })
check('G5', '⑤ 魔數與 mime 不一致（JPEG 魔數冒充 `image/png`）⇒ 400 ＋ **零扣費·零上傳**', { status: 400, reason: 'INVALID_ARGUMENT', writes: 0, flow: 0, uploads: 0 }, { status: G5.status, reason: G5.reason, writes: writeSnapshot() - g5Writes, flow: flowSnapshot() - g5Flow, uploads: uploadCalls.length - g5Uploads })

/* G10：base64 形態非法（字符面出封闭集）⇒ 400。 */
const g10Writes = writeSnapshot()
const G10 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: 'base64 形態非法', image: { data_url: 'data:image/png;base64,QUFB*QQ==' } }, requestId: 'rid-G10-0001' })
check('G10', 'base64 形態非法（字符面出封闭集）⇒ 400 ＋ 零扣費', { status: 400, reason: 'INVALID_ARGUMENT', writes: 0 }, { status: G10.status, reason: G10.reason, writes: writeSnapshot() - g10Writes })

/* G9：generations 帶 `data_url` ⇒ 400（保持現行：image 只適用 edits）。 */
const g9Uploads = uploadCalls.length
const G9 = await call({ key: DU_KEY, body: { prompt: 'generations 帶 data_url', image: { data_url: pngDataUrl } }, requestId: 'rid-G09-0001' })
check('G9', '`images/generations` 帶 `data_url` ⇒ 400（保持現行：image 只適用 images/edits）＋ 零上傳', { status: 400, reason: 'INVALID_ARGUMENT', uploads: 0 }, { status: G9.status, reason: G9.reason, uploads: uploadCalls.length - g9Uploads })

/* G7：⑦ 上傳失敗 ⇒ 503 折疊面（reason 仍是 CONFIG_MISSING）＋ message 含「存儲」不含「配置」＋ 零扣費 ＋ 審計行。 */
const g7Writes = writeSnapshot()
const g7Flow = flowSnapshot()
const g7LogLen = logs.length
const G7 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '上傳失敗面', image: { data_url: pngDataUrl } }, requestId: 'rid-G07-0001', handler: uploadFailHandler })
const g7Audit = logs.slice(g7LogLen).filter((line) => countIn(line, '"stage":"upload"') >= 1)
const g7Line = g7Audit[g7Audit.length - 1] || ''
check('G7', '⑦ 上傳失敗 ⇒ **503** 且 reason 仍走既有 8 面（`CONFIG_MISSING`）＋ `message` 含「存儲」**不含**「配置」＋ **零扣費** ＋ 審計行恰 `{stage:upload, key_prefix, bytes}`（零 data_url 片段、零字节）', { status: 503, reason: 'CONFIG_MISSING', mentionsStorage: true, mentionsConfig: false, keys: 'message,ok,reason', writes: 0, flow: 0, auditLines: 1, keyPrefixOk: true, bytesOk: true, auditFragments: 0 }, { status: G7.status, reason: G7.reason, mentionsStorage: countIn(G7.body && G7.body.message, '存儲') >= 1, mentionsConfig: countIn(G7.body && G7.body.message, '配置') >= 1, keys: shapeOf(G7.body), writes: writeSnapshot() - g7Writes, flow: flowSnapshot() - g7Flow, auditLines: g7Audit.length, keyPrefixOk: countIn(g7Line, `"key_prefix":"xiai/images/${pngDigest.slice(0, 2)}"`) === 1, bytesOk: countIn(g7Line, `"bytes":${pngBytes.length},"detail"`) === 1, auditFragments: countIn(g7Line, 'data:') + countIn(g7Line, 'base64') + countIn(g7Line, PNG_1PX_B64.slice(0, 12)) })

/* G8：上游 500（data_url 路径）⇒ 502 ＋ 退款 ＋ **不刪已上傳對象**（源碼零刪除調用面）＋ 審計行在場。 */
upstreamMode = '500'
const g8Uploads = uploadCalls.length
const g8Hits = upstreamHits.length
const g8LogLen = logs.length
const G8 = await call({ routePath: EDITS, key: DU_KEY, body: { prompt: '上游失敗不刪半成品', image: { data_url: pngDataUrl } }, requestId: 'rid-G08-0001' })
upstreamMode = 'url'
const g8Refund = flowRows().filter((r) => r.kind === 'REFUND' && String(r.ref_id).includes('rid-G08-0001'))
const g8Audit = logs.slice(g8LogLen).filter((line) => countIn(line, '"stage":"upload"') >= 1)
const g8Line = g8Audit[g8Audit.length - 1] || ''
check('G8', '上游 500（data_url 路径）⇒ 502 ＋ 退款流水 ＋ 余额复原 ＋ **已上傳對象不刪**（源碼零刪除調用面）＋ 審計行 `{stage:upload, key_prefix, bytes}` 恆在場（回收半成品可溯源）', { status: 502, reason: 'UPSTREAM_ERROR', upstreamStatus: 500, uploads: 1, upstreamCalls: 1, refundRows: 1, refundDelta: 10, balance: 80, deleteCallsInCore: 0, auditLines: 1, keyPrefixOk: true, bytesOk: true, auditFragments: 0 }, { status: G8.status, reason: G8.reason, upstreamStatus: G8.body && G8.body.status, uploads: uploadCalls.length - g8Uploads, upstreamCalls: upstreamHits.length - g8Hits, refundRows: g8Refund.length, refundDelta: g8Refund[0] ? g8Refund[0].delta : null, balance: duBalance(), deleteCallsInCore: countIn(coreSource, 'deleteFile'), auditLines: g8Audit.length, keyPrefixOk: countIn(g8Line, `"key_prefix":"xiai/images/${pngDigest.slice(0, 2)}"`) === 1, bytesOk: countIn(g8Line, `"bytes":${pngBytes.length}}`) === 1, auditFragments: countIn(g8Line, 'data:') + countIn(g8Line, 'base64') + countIn(g8Line, PNG_1PX_B64.slice(0, 12)) })

/* G6：⑥ 全部回包与日志**零命中** `data:image/`（逐字搜索 count=0）；上游请求体同尺。 */
const g6RawAll = allRaws.join('\n')
const g6LogAll = logs.join('\n')
const g6UpstreamAll = upstreamHits.map((hit) => hit.raw).join('\n')
check('G6', '⑥ **全部回包**（含成功 / 400 / 502 / 503 共用本会话全部回包）与**全部日志**逐字搜索 `data:image/` **count=0**；上游请求体同为 0（原始字节与 data_url 一律不外流）', { responses: 0, logs: 0, upstream: 0, pngB64InLogs: 0 }, { responses: countIn(g6RawAll, 'data:' + 'image/'), logs: countIn(g6LogAll, 'data:' + 'image/'), upstream: countIn(g6UpstreamAll, 'data:' + 'image/'), pngB64InLogs: countIn(g6LogAll, PNG_1PX_B64) })

/* ===========================================================================
  P 段：**參數如實透傳**（2026-10-30 單：`size` / `resolution` 逐字送上游
  ＋ 成功回包回顯實際上游體的**鍵名清單** `upstream_request.sent_keys`）
  ——①只給 size ②只給 resolution ③兩者都給 ④兩者都不給 ⑤回顯鍵集逐字等於實際上游體
  ⑥ resolution 值域門（17 字 / 非字符串 ⇒ 400 ＋ 零扣費）
  =========================================================================== */
section('P', '參數如實透傳：size / resolution 逐字送上游（有給就帶、不給就不帶）＋ 回包 upstream_request.sent_keys 逐字等於實際上游體鍵集 ＋ resolution 值域門零扣費')

/* 專用金鑰與餘額（**不佔用 u-ok / u-du / u-m-idem 的軌跡** ⇒ 既有斷言不受影響）。 */
issued.pass = await aiKeys.issueAiKey({ uid: 'u-pass', label: '自检-参数透传', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-pass', { _id: 'bl-u-pass', uid: 'u-pass', points: 200, updated_at: 'seed' })
if (!issued.pass || issued.pass.ok !== true) {
  console.log(JSON.stringify({ fatal: 'ISSUE_KEY_PASS_FAILED' }))
  process.exit(1)
}
const P_KEY = issued.pass.key
const pBalance = () => balanceOf('u-pass')
const hasKey = (obj, key) => Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key))

/* P1：① 只給 `size` ⇒ 上游體**含** `size`（逐字）且**不含** `resolution`。 */
upstreamMode = 'url'
const p1HitsBefore = upstreamHits.length
const P1 = await call({ key: P_KEY, body: { prompt: 'P1 只給 size', size: '1024x1024' }, requestId: 'rid-P01-0001' })
const p1Hit = upstreamHits[upstreamHits.length - 1]
check('P1', '① 只給 `size` ⇒ 200 ＋ 上游體**含** `size`（值逐字透傳、不轉換）且**不含** `resolution`（不替調用方補、不猜）', { status: 200, upstreamCalls: 1, hasSize: true, sizeExact: true, hasResolution: false, sentKeys: ['prompt', 'model', 'n', 'size'] }, { status: P1.status, upstreamCalls: upstreamHits.length - p1HitsBefore, hasSize: hasKey(p1Hit.body, 'size'), sizeExact: p1Hit.body && p1Hit.body.size === '1024x1024', hasResolution: hasKey(p1Hit.body, 'resolution'), sentKeys: P1.body && P1.body.upstream_request && P1.body.upstream_request.sent_keys })

/* P2：② 只給 `resolution` ⇒ 反之（含 resolution、不含 size）。 */
const p2HitsBefore = upstreamHits.length
const P2 = await call({ key: P_KEY, body: { prompt: 'P2 只給 resolution', resolution: '1K' }, requestId: 'rid-P02-0001' })
const p2Hit = upstreamHits[upstreamHits.length - 1]
check('P2', '② 只給 `resolution` ⇒ 200 ＋ 上游體**含** `resolution`（值逐字透傳、不轉換成 `size`）且**不含** `size`', { status: 200, upstreamCalls: 1, hasResolution: true, resolutionExact: true, hasSize: false, sentKeys: ['prompt', 'model', 'n', 'resolution'] }, { status: P2.status, upstreamCalls: upstreamHits.length - p2HitsBefore, hasResolution: hasKey(p2Hit.body, 'resolution'), resolutionExact: p2Hit.body && p2Hit.body.resolution === '1K', hasSize: hasKey(p2Hit.body, 'size'), sentKeys: P2.body && P2.body.upstream_request && P2.body.upstream_request.sent_keys })

/* P3：③ 兩者都給 ⇒ 兩者都在上游體（各自逐字）。 */
const P3 = await call({ key: P_KEY, body: { prompt: 'P3 兩者都給', size: '1:1', resolution: '2K' }, requestId: 'rid-P03-0001' })
const p3Hit = upstreamHits[upstreamHits.length - 1]
check('P3', '③ `size` ＋ `resolution` 都給 ⇒ 200 ＋ 上游體**兩者都在**（各自逐字透傳；`1:1` / `2K` 這種上游自家形態亦不被改寫）', { status: 200, hasSize: true, hasResolution: true, sizeExact: true, resolutionExact: true, hasImage: false }, { status: P3.status, hasSize: hasKey(p3Hit.body, 'size'), hasResolution: hasKey(p3Hit.body, 'resolution'), sizeExact: p3Hit.body && p3Hit.body.size === '1:1', resolutionExact: p3Hit.body && p3Hit.body.resolution === '2K', hasImage: hasKey(p3Hit.body, 'image') })

/* P4：④ 兩者都不給 ⇒ 上游體**兩者都不在**（不替調用方補缺省值）。 */
const P4 = await call({ key: P_KEY, body: { prompt: 'P4 兩者都不給' }, requestId: 'rid-P04-0001' })
const p4Hit = upstreamHits[upstreamHits.length - 1]
check('P4', '④ 兩者都不給 ⇒ 200 ＋ 上游體**兩者都不在**（恆帶 prompt / model / n:1；不替調用方補缺省值）', { status: 200, hasSize: false, hasResolution: false, hasPrompt: true, hasModel: true, n: 1, keys: 'model,n,prompt' }, { status: P4.status, hasSize: hasKey(p4Hit.body, 'size'), hasResolution: hasKey(p4Hit.body, 'resolution'), hasPrompt: hasKey(p4Hit.body, 'prompt'), hasModel: hasKey(p4Hit.body, 'model'), n: p4Hit.body && p4Hit.body.n, keys: p4Hit.body ? Object.keys(p4Hit.body).sort().join(',') : null })

/* P5：⑤ 成功回包 `upstream_request.sent_keys` **逐字等於**實際上游體的鍵集（P3 那發：
   `prompt` / `model` / `n` / `size` / `resolution` 恰 5 鍵；**只回鍵名、零值**）。 */
const p3SentKeys = P3.body && P3.body.upstream_request && P3.body.upstream_request.sent_keys
check('P5', '⑤ 成功回包 `upstream_request.sent_keys` **逐字等於實際上游體的鍵集**（P3 發：prompt/model/n/size/resolution 恰 5 鍵、順序亦同）＋ 回包鍵面恰 6 鍵（v-next：新增 upstream_request.sent_keys）＋ 回包內零 `1:1` / `2K` 值', { sentKeysExact: true, upstreamKeys: 'model,n,prompt,resolution,size', sentKeys: ['prompt', 'model', 'n', 'size', 'resolution'], replyKeys: 'charge,idempotent,image,ok,upstream_request,usage', valueLeaks: 0 }, { sentKeysExact: JSON.stringify(p3SentKeys) === JSON.stringify(Object.keys(p3Hit.body)), upstreamKeys: Object.keys(p3Hit.body).sort().join(','), sentKeys: p3SentKeys, replyKeys: shapeOf(P3.body), valueLeaks: countIn(P3.raw, '1:1') + countIn(P3.raw, '"2K"') })

/* P6：⑥ `resolution` 值域門：17 字 / 非字符串 ⇒ 400 `INVALID_ARGUMENT` ＋ **零扣費**
   （寫計數 / 流水行 / 上游呼叫 / 餘額四面嚴格不變）；恰 16 字 ⇒ 放行（界 1〜16）。 */
const p6Writes = writeSnapshot()
const p6Flow = flowSnapshot()
const p6Hits = upstreamHits.length
const p6Balance = pBalance()
const P6a = await call({ key: P_KEY, body: { prompt: 'P6a 超 16 字', resolution: 'a'.repeat(17) }, requestId: 'rid-P06-0001' })
const P6b = await call({ key: P_KEY, body: { prompt: 'P6b 非字符串', resolution: 1 }, requestId: 'rid-P06-0002' })
const p6RejectWrites = writeSnapshot() - p6Writes
const p6RejectFlow = flowSnapshot() - p6Flow
const p6RejectUpstream = upstreamHits.length - p6Hits
const p6RejectBalance = pBalance() - p6Balance
const P6c = await call({ key: P_KEY, body: { prompt: 'P6c 恰 16 字', resolution: 'b'.repeat(16) }, requestId: 'rid-P06-0003' })
const p6cHit = upstreamHits[upstreamHits.length - 1]
check('P6', '⑥ `resolution` 17 字 / 非字符串 ⇒ 均 400 `INVALID_ARGUMENT` ＋ **零扣費**（寫計數、流水行、上游呼叫、餘額四面嚴格不變）；恰 16 字 ⇒ 放行（界是 1〜16）且逐字送上游', { over17: [400, 'INVALID_ARGUMENT'], nonString: [400, 'INVALID_ARGUMENT'], writes: 0, flow: 0, upstreamCalls: 0, balanceDelta: 0, exact16: 200, exact16ResolutionExact: true }, { over17: [P6a.status, P6a.reason], nonString: [P6b.status, P6b.reason], writes: p6RejectWrites, flow: p6RejectFlow, upstreamCalls: p6RejectUpstream, balanceDelta: p6RejectBalance, exact16: P6c.status, exact16ResolutionExact: p6cHit.body && p6cHit.body.resolution === 'b'.repeat(16) })

/* ===========================================================================
  M 段：嘗試序號冪等鍵（v1.75 §3.67.7 補登注①(b)；AC-604 / AC-605）
  ——「首筆已退款 ⇒ 同 X-Request-Id 再到＝全新可計費嘗試」＋ 未退款重放不回退
  =========================================================================== */
section('M', '嘗試序號冪等鍵：退款後重放重扣（H5 白嫖面）/ 未退款重放不重扣 / 連敗 N 次淨扣恰 10 / 分 rid 隔離')

/* 專用金鑰與餘額（**不佔用 u-ok / u-du 的軌跡** ⇒ 既有斷言不受影響；限額取合法域：日 100 / 分 30）。 */
issued.m = await aiKeys.issueAiKey({ uid: 'u-m-idem', label: '自检-尝试序号', day_limit: 100, minute_limit: 30 })
fakeDb.bucketOf('xiai_balances').set('bl-u-m-idem', { _id: 'bl-u-m-idem', uid: 'u-m-idem', points: 100, updated_at: 'seed' })
if (!issued.m || issued.m.ok !== true) {
  console.log(JSON.stringify({ fatal: 'ISSUE_KEY_M_FAILED' }))
  process.exit(1)
}
const M_KEY = issued.m.key
const mBalance = () => balanceOf('u-m-idem')
const mRows = (rid) => flowRows().filter((r) => r.ref_id === `images/generations:${issued.m.key_id}:${rid}`)

/* M1：H5 白嫖場景 —— 上游先 500（502 ＋ 退款、餘額復原）⇒ 同 request_id 再發且上游 200。 */
const M1_RID = 'rid-M01-0001'
upstreamMode = '500'
const m1HitsBefore = upstreamHits.length
const M1a = await call({ key: M_KEY, body: { prompt: 'M1 先敗' }, requestId: M1_RID })
const m1BalanceAfterFail = mBalance()
upstreamMode = 'url'
const M1b = await call({ key: M_KEY, body: { prompt: 'M1 再發轉成功' }, requestId: M1_RID })
const m1RowsAll = mRows(M1_RID)
const m1Charges = m1RowsAll.filter((r) => r.kind === 'CHARGE')
const m1Refunds = m1RowsAll.filter((r) => r.kind === 'REFUND')
check('M1', '① H5 場景：上游 500（502 ＋ 退款、餘額復原 100）⇒ **同 X-Request-Id 再發**且上游 200 ⇒ 餘額比初始**少恰 10**（90）、回包 `idempotent` **假**、帶圖、上游**被重調**；流水 2 CHARGE（首筆鍵＝sha256(key_id:rid)、次筆＝派生新鍵）＋ 1 REFUND（只退首筆、原 CHARGE 行保留）', { failStatus: 502, failUpstreamStatus: 500, balanceAfterFail: 100, replayStatus: 200, replayIdempotent: false, balanceFinal: 90, netFromInitial: 10, imageUrl: IMG_URL, upstreamCalls: 2, chargeRows: 2, refundRows: 1, firstKeyIsBase: true, secondKeyIsDerived: true, refundOnlyFirst: true }, { failStatus: M1a.status, failUpstreamStatus: M1a.body && M1a.body.status, balanceAfterFail: m1BalanceAfterFail, replayStatus: M1b.status, replayIdempotent: M1b.body && M1b.body.idempotent, balanceFinal: mBalance(), netFromInitial: 100 - mBalance(), imageUrl: M1b.body && M1b.body.image && M1b.body.image.url, upstreamCalls: upstreamHits.length - m1HitsBefore, chargeRows: m1Charges.length, refundRows: m1Refunds.length, firstKeyIsBase: Boolean(m1Charges[0] && m1Charges[0].idem_key === sha256(`${issued.m.key_id}:${M1_RID}`)), secondKeyIsDerived: Boolean(m1Charges[1] && m1Charges[1].idem_key === core.chargeIdemKeyOf(issued.m.key_id, M1_RID, 2) && m1Charges[1].idem_key !== m1Charges[0].idem_key), refundOnlyFirst: Boolean(m1Refunds[0] && m1Charges[0] && m1Refunds[0].idem_key === `${m1Charges[0].idem_key}:refund` && m1Refunds[0].delta === 10 && m1Refunds[0].ref_id === m1Charges[0].ref_id) })

/* M2：首筆直接成功 ⇒ 同鍵重放（AC-604 回歸保護：旧行為不回退）。 */
const M2_RID = 'rid-M02-0001'
const m2FlowBefore = flowSnapshot()
const m2HitsBefore = upstreamHits.length
const M2a = await call({ key: M_KEY, body: { prompt: 'M2 首筆成功' }, requestId: M2_RID })
const m2BalanceFirst = mBalance()
const m2FlowAfterFirst = flowSnapshot()
const m2HitsAfterFirst = upstreamHits.length
const M2b = await call({ key: M_KEY, body: { prompt: 'M2 同鍵重放' }, requestId: M2_RID })
const m2Charges = mRows(M2_RID).filter((r) => r.kind === 'CHARGE')
check('M2', '② 首筆直接成功 ⇒ 同鍵重放 ⇒ 餘額**再未減少**（80→80）、`idempotent` 真、零新流水行、上游**仍被重調**；首筆鍵逐字＝ sha256(key_id:rid)（旧行為不回退）', { firstStatus: 200, firstIdempotent: false, balanceFirst: 80, replayStatus: 200, replayIdempotent: true, balanceReplay: 80, flowDeltaFirst: 1, flowDeltaReplay: 0, chargeRows: 1, upstreamCalls: [1, 1], keyIsBase: true }, { firstStatus: M2a.status, firstIdempotent: M2a.body && M2a.body.idempotent, balanceFirst: m2BalanceFirst, replayStatus: M2b.status, replayIdempotent: M2b.body && M2b.body.idempotent, balanceReplay: mBalance(), flowDeltaFirst: m2FlowAfterFirst - m2FlowBefore, flowDeltaReplay: flowSnapshot() - m2FlowAfterFirst, chargeRows: m2Charges.length, upstreamCalls: [m2HitsAfterFirst - m2HitsBefore, upstreamHits.length - m2HitsAfterFirst], keyIsBase: Boolean(m2Charges[0] && m2Charges[0].idem_key === sha256(`${issued.m.key_id}:${M2_RID}`)) })

/* M3：連續兩敗（各一條退款行、原 CHARGE 行不刪）後成功 ⇒ 淨扣恰 10。 */
const M3_RID = 'rid-M03-0001'
const m3BalanceBefore = mBalance()
upstreamMode = '500'
const M3a = await call({ key: M_KEY, body: { prompt: 'M3 第一敗' }, requestId: M3_RID })
const M3b = await call({ key: M_KEY, body: { prompt: 'M3 第二敗' }, requestId: M3_RID })
upstreamMode = 'url'
const M3c = await call({ key: M_KEY, body: { prompt: 'M3 第三發成功' }, requestId: M3_RID })
const m3RowsAll = mRows(M3_RID)
const m3Lines = m3RowsAll.map((r) => `${r.kind} ${r.delta > 0 ? '+' : ''}${r.delta}`)
const m3Charges = m3RowsAll.filter((r) => r.kind === 'CHARGE')
const m3Refunds = m3RowsAll.filter((r) => r.kind === 'REFUND')
const m3ChargeKeys = m3Charges.map((r) => r.idem_key)
const m3RefundKeys = m3Refunds.map((r) => r.idem_key)
check('M3', '③ 連續兩敗（各一條 REFUND、原 CHARGE 行保留不刪）後成功 ⇒ **淨扣恰 10**（80→70，不是 10×3）；流水**恰 5 行逐字**＝「CHARGE -10, REFUND +10, CHARGE -10, REFUND +10, CHARGE -10」；3 個 CHARGE 各自新鍵、2 個 REFUND 各退各的、ref_id 五行同一', { statuses: [502, 502, 200], idempotentThird: false, balanceBefore: 80, balanceFinal: 70, netDeducted: 10, rows: 5, lines: 'CHARGE -10,REFUND +10,CHARGE -10,REFUND +10,CHARGE -10', chargeRows: 3, refundRows: 2, distinctChargeKeys: 3, refundKeysMatch: true, sameRefId: true }, { statuses: [M3a.status, M3b.status, M3c.status], idempotentThird: M3c.body && M3c.body.idempotent, balanceBefore: m3BalanceBefore, balanceFinal: mBalance(), netDeducted: m3BalanceBefore - mBalance(), rows: m3RowsAll.length, lines: m3Lines.join(','), chargeRows: m3Charges.length, refundRows: m3Refunds.length, distinctChargeKeys: new Set(m3ChargeKeys).size, refundKeysMatch: m3Refunds.every((r) => m3ChargeKeys.some((k) => r.idem_key === `${k}:refund`)) && m3RefundKeys.every((k) => m3ChargeKeys.some((c) => k === `${c}:refund`)), sameRefId: new Set(m3RowsAll.map((r) => r.ref_id)).size === 1 })

/* M4：不同 X-Request-Id 互不影響（兩發各扣 10）＋「rid ＋ ":序號"」偽造鍵對抗樣本。 */
const M4_R1 = 'rid-M04-0001'
const M4_R2 = 'rid-M04-0002'
const m4BalanceBefore = mBalance()
const M4a = await call({ key: M_KEY, body: { prompt: 'M4 甲' }, requestId: M4_R1 })
const m4aDeducted = m4BalanceBefore - mBalance()
const m4BalanceMid = mBalance()
const M4b = await call({ key: M_KEY, body: { prompt: 'M4 乙' }, requestId: M4_R2 })
const m4bDeducted = m4BalanceMid - mBalance()
/* 對抗樣本：rid' ＝ M1 的 rid ＋ ":2"。若序號**直拼**在 rid 之後，此 rid 的序號 1 鍵會撞
   M1 序號 2 的鍵（該筆未退款 ⇒ 回放免扣）⇒ 白嫖面重開；派生鏈折一輪 sha256 ⇒ 必為全新鍵。 */
const M4_FORGED_RID = `${M1_RID}:2`
const m4BalanceBeforeForged = mBalance()
const M4c = await call({ key: M_KEY, body: { prompt: 'M4 偽造 rid' }, requestId: M4_FORGED_RID })
const m4cDeducted = m4BalanceBeforeForged - mBalance()
const m4cCharges = mRows(M4_FORGED_RID).filter((r) => r.kind === 'CHARGE')
check('M4', '④ 不同 X-Request-Id 互不影響（兩發各扣 10、各恰 1 行 CHARGE、各自 `idempotent` 假）；「rid ＋ `:序號`」偽造鍵（`rid-M01-0001:2`）**撞不出** M1 序號 2 的鍵 ⇒ 仍是全新扣費（不重放、不免扣）', { pairStatuses: [200, 200], pairDeducted: [10, 10], pairChargeRows: [1, 1], pairIdempotent: [false, false], forgedStatus: 200, forgedIdempotent: false, forgedDeducted: 10, forgedKeyIsBase: true, forgedKeyNotM1A2: true, forgedChargeRows: 1, balanceFinal: 40 }, { pairStatuses: [M4a.status, M4b.status], pairDeducted: [m4aDeducted, m4bDeducted], pairChargeRows: [mRows(M4_R1).filter((r) => r.kind === 'CHARGE').length, mRows(M4_R2).filter((r) => r.kind === 'CHARGE').length], pairIdempotent: [M4a.body && M4a.body.idempotent, M4b.body && M4b.body.idempotent], forgedStatus: M4c.status, forgedIdempotent: M4c.body && M4c.body.idempotent, forgedDeducted: m4cDeducted, forgedKeyIsBase: Boolean(m4cCharges[0] && m4cCharges[0].idem_key === sha256(`${issued.m.key_id}:${M4_FORGED_RID}`)), forgedKeyNotM1A2: Boolean(m4cCharges[0] && m1Charges[1] && m4cCharges[0].idem_key !== m1Charges[1].idem_key), forgedChargeRows: m4cCharges.length, balanceFinal: mBalance() })

/* M5（加固面）：嘗試序號讀不出 ⇒ fail-closed 503 ＋ 零扣費（**絕不猜序號** —— 猜 1 會重放
   已退款鍵 ⇒ 白嫖面重開）。同一份實現示，只把 `flow` 換成必拋假體（`listFlow` 讀不出）。
   **本段放最後**：建構該 handler 會以故障流水面重接全局注入縫，其後不得再打真路由。 */
const brokenFlowHandler = routeModule.createHandler(
  Object.assign({}, deps, {
    stores: Object.assign({}, stores, {
      flow: {
        where() {
          return {
            async get() {
              throw new Error('FAKE_FLOW_UNAVAILABLE')
            }
          }
        }
      }
    })
  })
)
const m5Writes = writeSnapshot()
const m5Flow = flowSnapshot()
const M5 = await call({ requestId: 'rid-M05-0001', handler: brokenFlowHandler })
check('M5', '⑤ 嘗試序號讀不出（流水面故障）⇒ **fail-closed 503** CONFIG_MISSING ＋ 零扣費（寫計數與流水行數均不變）；不新增第九個 reason', { status: 503, reason: 'CONFIG_MISSING', writes: 0, flow: 0, keys: 'message,ok,reason' }, { status: M5.status, reason: M5.reason, writes: writeSnapshot() - m5Writes, flow: flowSnapshot() - m5Flow, keys: shapeOf(M5.body) })

/* ===========================================================================
  R 段：上游**異步任務輪詢**（`aa9b461`：`data[0].task_id` ⇒ `GET <base_url>/tasks/<id>`；
  間隔 4s ／ 總預算 45s〔自首次 POST 發出〕／ 單查 20s ／ 最多 12 次；
  **零真睡**（`sleep` 注入假睡並推進時鐘 ⇒ 預算判據可被機械走完）、**零真網絡**（全走假上游回環））
  =========================================================================== */
section('R', '異步任務輪詢：task_id ⇒ completed 一次 / pending→processing→completed 三次 / failed 帶原話 / 始終 pending 超預算 / 無 task_id 仍「上游 200 但無圖」 ＋ 新增四例（同步不變 / pending×2→completed / 始終 processing 超時 / failed 零洩露）')

/* 專屬 uid ＋ 預置 50 金（不動其餘段的餘額 / 用量基線）。 */
issued.task = await aiKeys.issueAiKey({ uid: 'u-task', label: '自检-异步任务', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-task', { _id: 'bl-u-task', uid: 'u-task', points: 50, updated_at: 'seed' })

const TASK_IMG_URL = `https://127.0.0.1:${upstreamPort}/fake-task-image.png`
const resetTask = (steps) => {
  taskSteps = steps.slice()
}
const taskQueryHits = () => upstreamHits.filter((hit) => hit.method === 'GET' && String(hit.url).indexOf('/tasks/') !== -1).length
const flowOfRid = (rid, kind) => flowRows().filter((row) => row.kind === kind && String(row.ref_id).includes(rid))

/* 專屬 handler：**假睡推進時鐘** ⇒ 「總預算 45 秒」這條護欄在零真睡下也能真實走到。 */
let taskClockMs = 1_800_000_000_000
const taskHandler = routeModule.createHandler(
  Object.assign({}, deps, {
    now: () => taskClockMs,
    sleep: async (ms) => {
      taskClockMs += Math.max(0, Number(ms) || 0)
    }
  })
)

/* R0：**同步取图路基线**（同 body、同 handler）⇒ 用来证明异步路的 `sent_keys` 一字未改。 */
upstreamMode = 'url'
const R0 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R00-0001', handler: taskHandler })
const r0SentKeys = R0.body && R0.body.upstream_request && R0.body.upstream_request.sent_keys
const r0LastPost = upstreamHits.slice().reverse().find((hit) => hit.method === 'POST')
check('R0', '基线：**同步取图路**（同 `EDITS_BODY`、同 handler）⇒ 200 ＋ `sent_keys` 逐字等于实际上游体键集', { status: 200, matchesUpstreamBody: true, sentKeys: ['prompt', 'model', 'n', 'image'] }, { status: R0.status, matchesUpstreamBody: JSON.stringify(r0SentKeys) === JSON.stringify(Object.keys((r0LastPost && r0LastPost.body) || {})), sentKeys: r0SentKeys })

/* R1：`task_id` ⇒ `completed` —— 一次查询即取图成功。 */
resetTask([{ status: 'completed', result_urls: [TASK_IMG_URL] }])
upstreamMode = 'task-enqueue'
const r1QueriesBefore = taskQueryHits()
const R1 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R01-0001', handler: taskHandler })
upstreamMode = 'url'
const r1SentKeys = R1.body && R1.body.upstream_request && R1.body.upstream_request.sent_keys
check('R1', '① 上游回 `data[0].task_id` ⇒ 走轮询路：`completed` **一次查询**即取图成功（200 ＋ 回包恰 6 鍵 ＋ `sent_keys` 逐字同同步路 ＋ 任务查询恰 1 次）', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', taskQueries: 1, sentKeysSame: true, url: TASK_IMG_URL }, { status: R1.status, keys: shapeOf(R1.body), taskQueries: taskQueryHits() - r1QueriesBefore, sentKeysSame: JSON.stringify(r1SentKeys) === JSON.stringify(r0SentKeys), url: R1.body && R1.body.image && R1.body.image.url })

/* R2：`pending` → `processing` → `completed` —— 三次查询（中间各假睡一次、零真睡）。 */
resetTask([{ status: 'pending' }, { status: 'processing' }, { status: 'completed', result_urls: [TASK_IMG_URL] }])
upstreamMode = 'task-enqueue'
const r2QueriesBefore = taskQueryHits()
const R2 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R02-0001', handler: taskHandler })
upstreamMode = 'url'
check('R2', '② `pending` → `processing` → `completed` **三次查询**（非终态睡后续查、零真睡）⇒ 200 ＋ 任务查询恰 3 次 ＋ 回包恰 6 鍵', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', taskQueries: 3 }, { status: R2.status, keys: shapeOf(R2.body), taskQueries: taskQueryHits() - r2QueriesBefore })

/* R3：`failed` ⇒ 502 ＋ 文案带 **`error_msg` 原话** ＋ 退款恰 1 次。 */
const TASK_FAIL_MSG = '違反內容政策_測試原話'
resetTask([{ status: 'failed', error_msg: TASK_FAIL_MSG }])
upstreamMode = 'task-enqueue'
const r3QueriesBefore = taskQueryHits()
const R3 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R03-0001', handler: taskHandler })
upstreamMode = 'url'
const r3Refund = flowOfRid('rid-R03-0001', 'REFUND')
check('R3', '③ `failed` ⇒ 502 `UPSTREAM_ERROR` ＋ message 含 **`error_msg` 原话**（抹除规则不误伤）＋ 任务查询恰 1 次 ＋ **退款恰 1 次**', { status: 502, reason: 'UPSTREAM_ERROR', keys: 'message,ok,reason,status', taskQueries: 1, refundRows: 1, hasOriginal: true }, { status: R3.status, reason: R3.reason, keys: shapeOf(R3.body), taskQueries: taskQueryHits() - r3QueriesBefore, refundRows: r3Refund.length, hasOriginal: countIn(R3.body && R3.body.message, TASK_FAIL_MSG) >= 1 })

/* R4：始终 `pending` ⇒ **超预算**（假睡推进时钟 ⇒ 45 秒护栏真实走到）。 */
resetTask([{ status: 'pending' }])
upstreamMode = 'task-enqueue'
const r4QueriesBefore = taskQueryHits()
const R4 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R04-0001', handler: taskHandler })
upstreamMode = 'url'
const r4Refund = flowOfRid('rid-R04-0001', 'REFUND')
const r4Message = (R4.body && R4.body.message) || ''
check('R4', '④ 始终 `pending` ⇒ **超预算**：message 含「未在 45 秒內完成」（且带最后状态）**且不含**「上游 200 但無圖」＋ 任务查询恰 12 次上限 ＋ 退款恰 1 次 ＋ reason 仍 `UPSTREAM_ERROR`', { status: 502, reason: 'UPSTREAM_ERROR', hasBudgetText: true, hasNoImageText: false, hasLastState: true, taskQueries: 12, refundRows: 1 }, { status: R4.status, reason: R4.reason, hasBudgetText: countIn(r4Message, '未在 45 秒內完成') >= 1, hasNoImageText: countIn(r4Message, '上游 200 但無圖') >= 1, hasLastState: countIn(r4Message, '最後狀態＝') >= 1, taskQueries: taskQueryHits() - r4QueriesBefore, refundRows: r4Refund.length })

/* R5：確實**無 `task_id`**（`data[0]` 無該鍵）⇒ 維持既有「上游 200 但無圖」診斷、零任務查詢。 */
upstreamMode = 'no-task'
const r5QueriesBefore = taskQueryHits()
const R5 = await call({ key: issued.task.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R05-0001', handler: taskHandler })
upstreamMode = 'url'
const r5Refund = flowOfRid('rid-R05-0001', 'REFUND')
const r5Message = (R5.body && R5.body.message) || ''
check('R5', '⑤ 確實無 `task_id` ⇒ 仍報「上游 200 但無圖；形狀＝…」（舊文案一字不改）＋ **零任務查詢** ＋ 退款恰 1 次 ＋ reason 仍 `UPSTREAM_ERROR`', { status: 502, reason: 'UPSTREAM_ERROR', hasNoImage: true, hasShape: true, taskQueries: 0, refundRows: 1 }, { status: R5.status, reason: R5.reason, hasNoImage: countIn(r5Message, '上游 200 但無圖；形狀＝') >= 1, hasShape: countIn(r5Message, '形狀＝') >= 1, taskQueries: taskQueryHits() - r5QueriesBefore, refundRows: r5Refund.length })

/* R6：异步成功回包键集与 `sent_keys` 与同步路**逐字一致**（诊断面零侵扰）。 */
check('R6', '⑥ 异步成功回包键集**仍恰 6 鍵**、且 `upstream_request.sent_keys` **逐字等于**同步路（R0 基线）的值（R1 / R2 两发均同）', { keys: 'charge,idempotent,image,ok,upstream_request,usage', r1Same: true, r2Same: true }, { keys: shapeOf(R2.body), r1Same: JSON.stringify(r1SentKeys) === JSON.stringify(r0SentKeys), r2Same: JSON.stringify(R2.body && R2.body.upstream_request && R2.body.upstream_request.sent_keys) === JSON.stringify(r0SentKeys) })

/* R7：本段三发失败**各退款恰 1 次**、reason 零新增；末余额可由三发净额机械反推。 */
check('R7', '⑦ 三发失败（failed ／ 超预算 ／ 无 task_id）**各退款恰 1 次**、reason 仍 `UPSTREAM_ERROR`（reason 零新增）；段末余额 ＝ 50 − 3 次成功扣费 ＝ 20', { refunds: [1, 1, 1], reasons: ['UPSTREAM_ERROR', 'UPSTREAM_ERROR', 'UPSTREAM_ERROR'], balance: 20 }, { refunds: [r3Refund.length, r4Refund.length, r5Refund.length], reasons: [R3.reason, R4.reason, R5.reason], balance: balanceOf('u-task') })

/* ===========================================================================
  R 段·续：**派单方 2026-11-03 点名新增四例**（R0〜R7 一字未改、条数只增）
  ① 同步上游（`data[0].url`）行为不变 ② `pending`×2 → `completed`（图＝上游
  `result_urls[0]`、1 提交 ＋ ≥2 轮询、扣费恰 1）③ 始终 `processing` ⇒ 超时 502 ＋ 退款恰 1
  ④ `status=failed` ⇒ 502 ＋ 退款恰 1 ＋ 回包 / 日志零 `task_id`、零任务 URL、零金鑰
  =========================================================================== */

/* 專屬 uid ＋ 預置 50 金（與 u-task 分開記账 ⇒ R7 的段末餘額断言不受影响）。 */
issued.task2 = await aiKeys.issueAiKey({ uid: 'u-task2', label: '自检-异步任务v2', day_limit: 100, minute_limit: 60 })
fakeDb.bucketOf('xiai_balances').set('bl-u-task2', { _id: 'bl-u-task2', uid: 'u-task2', points: 50, updated_at: 'seed' })
const t2Balance = () => balanceOf('u-task2')
const postHits = () => upstreamHits.filter((hit) => hit.method === 'POST').length

/* R8：① 同步取图路行为不变（200、图逐字、零轮询、扣费恰 1）。 */
upstreamMode = 'url'
const r8PostsBefore = postHits()
const r8QueriesBefore = taskQueryHits()
const R8 = await call({ key: issued.task2.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R08-0001', handler: taskHandler })
const r8Charge = flowOfRid('rid-R08-0001', 'CHARGE')
const r8Refund = flowOfRid('rid-R08-0001', 'REFUND')
check('R8', '① 同步上游（`data[0].url`）行为不变：200 ＋ `image.url` 逐字 ＋ 回包恰 6 鍵 ＋ `sent_keys` 同 R0 基线 ＋ 上游恰 1 次提交 ＋ **零任务查询** ＋ 扣费恰 1（退款 0、余额 50→40）', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', url: IMG_URL, sentKeysSame: true, postSubmits: 1, taskQueries: 0, chargeRows: 1, refundRows: 0, balance: 40 }, { status: R8.status, keys: shapeOf(R8.body), url: R8.body && R8.body.image && R8.body.image.url, sentKeysSame: JSON.stringify(R8.body && R8.body.upstream_request && R8.body.upstream_request.sent_keys) === JSON.stringify(r0SentKeys), postSubmits: postHits() - r8PostsBefore, taskQueries: taskQueryHits() - r8QueriesBefore, chargeRows: r8Charge.length, refundRows: r8Refund.length, balance: t2Balance() })

/* R9：② `pending` → `pending` → `completed`（图＝腳本裡那一步的 `result_urls[0]` 逐字）。 */
const r9Steps = [{ status: 'pending' }, { status: 'pending' }, { status: 'completed', result_urls: [TASK_IMG_URL] }]
const r9ScriptedUrl = r9Steps[2].result_urls[0]
resetTask(r9Steps)
upstreamMode = 'task-enqueue'
const r9PostsBefore = postHits()
const r9QueriesBefore = taskQueryHits()
const R9 = await call({ key: issued.task2.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R09-0001', handler: taskHandler })
upstreamMode = 'url'
const r9Charge = flowOfRid('rid-R09-0001', 'CHARGE')
const r9Refund = flowOfRid('rid-R09-0001', 'REFUND')
const r9Reply = R9.raw + JSON.stringify(R9.headers)
const r9Queries = taskQueryHits() - r9QueriesBefore
check('R9', '② 异步 `pending`×2 → `completed`：200 ＋ 客户端 `image.url` **逐字等于上游 `result_urls[0]`** ＋ 上游恰 **1 次提交** ＋ **≥2 次轮询**（實測 3）＋ **扣费恰 1**（CHARGE 1 / REFUND 0、余额 40→30）＋ 回包恰 6 鍵 ＋ 回包零 `task_id`・零任务 URL', { status: 200, keys: 'charge,idempotent,image,ok,upstream_request,usage', urlIsResultUrls0: true, postSubmits: 1, taskQueries: 3, atLeastTwoPolls: true, chargeRows: 1, refundRows: 0, balance: 30, taskIdHits: 0, taskUrlHits: 0 }, { status: R9.status, keys: shapeOf(R9.body), urlIsResultUrls0: Boolean(R9.body && R9.body.image && R9.body.image.url === r9ScriptedUrl), postSubmits: postHits() - r9PostsBefore, taskQueries: r9Queries, atLeastTwoPolls: r9Queries >= 2, chargeRows: r9Charge.length, refundRows: r9Refund.length, balance: t2Balance(), taskIdHits: countIn(r9Reply, 't-relay-0001'), taskUrlHits: countIn(r9Reply, '/tasks/') })

/* R10：③ 始终 `processing` ⇒ **超预算**（假睡推进时钟 ⇒ 45 秒护栏真实走到）。 */
resetTask([{ status: 'processing' }])
upstreamMode = 'task-enqueue'
const r10QueriesBefore = taskQueryHits()
const r10BalanceBefore = t2Balance()
const R10 = await call({ key: issued.task2.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R10-0001', handler: taskHandler })
upstreamMode = 'url'
const r10Charge = flowOfRid('rid-R10-0001', 'CHARGE')
const r10Refund = flowOfRid('rid-R10-0001', 'REFUND')
const r10Message = (R10.body && R10.body.message) || ''
const r10Queries = taskQueryHits() - r10QueriesBefore
check('R10', '③ 异步超时（任务始终 `processing`）⇒ 502 `UPSTREAM_ERROR` ＋ **退款恰 1 次**（扣费恰 1、余额复原）＋ 确实走过轮询（任务查询 ≥1）＋ message 含超预算文案、**不含**「上游 200 但無圖」', { status: 502, reason: 'UPSTREAM_ERROR', refundRows: 1, chargeRows: 1, balanceRestored: true, balance: 30, polled: true, hasBudgetText: true, hasNoImageText: false }, { status: R10.status, reason: R10.reason, refundRows: r10Refund.length, chargeRows: r10Charge.length, balanceRestored: t2Balance() === r10BalanceBefore, balance: t2Balance(), polled: r10Queries >= 1, hasBudgetText: countIn(r10Message, '未在 45 秒內完成') >= 1, hasNoImageText: countIn(r10Message, '上游 200 但無圖') >= 1 })

/* R11：④ `status=failed`（**不带** `error_msg`）⇒ 502 ＋ 退款恰 1 ＋ 零泄露。 */
resetTask([{ status: 'failed' }])
upstreamMode = 'task-enqueue'
const r11QueriesBefore = taskQueryHits()
const R11 = await call({ key: issued.task2.key, routePath: EDITS, body: EDITS_BODY, requestId: 'rid-R11-0001', handler: taskHandler })
upstreamMode = 'url'
const r11Charge = flowOfRid('rid-R11-0001', 'CHARGE')
const r11Refund = flowOfRid('rid-R11-0001', 'REFUND')
const r11Reply = R11.raw + JSON.stringify(R11.headers)
const r11Logs = logs.join('\n')
check('R11', '④ 异步失败（`status=failed`、无 `error_msg`）⇒ 502 `UPSTREAM_ERROR` ＋ **退款恰 1 次**（扣费恰 1、余额复原 30）＋ 任务查询恰 1 ＋ **回包与日志零 `task_id`、零任务 URL、零上游金鑰**', { status: 502, reason: 'UPSTREAM_ERROR', refundRows: 1, chargeRows: 1, balance: 30, taskQueries: 1, taskIdHits: 0, taskUrlHits: 0, keyInReply: 0, keyInLogs: 0 }, { status: R11.status, reason: R11.reason, refundRows: r11Refund.length, chargeRows: r11Charge.length, balance: t2Balance(), taskQueries: taskQueryHits() - r11QueriesBefore, taskIdHits: countIn(r11Reply, 't-relay-0001') + countIn(r11Logs, 't-relay-0001'), taskUrlHits: countIn(r11Reply, '/tasks/') + countIn(r11Logs, '/tasks/'), keyInReply: countIn(r11Reply, UPSTREAM_KEY), keyInLogs: countIn(r11Logs, UPSTREAM_KEY) })

/* ===========================================================================
   F 段：交付面静态门
   =========================================================================== */
section('F', '交付面：依赖落 dependencies / vercel.json functions ＋ rewrites 单条兜底 ＋ redirects 三条 / 路由导出 / 62 脚本')

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
check('F1', '`@cloudbase/node-sdk` 已从 devDependencies 移入 dependencies（版本沿用 ^3.18.3）', { inDeps: '^3.18.3', notInDev: true }, { inDeps: (pkg.dependencies || {})['@cloudbase/node-sdk'], notInDev: !((pkg.devDependencies || {})['@cloudbase/node-sdk']) })

const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
/* F2：`functions` 段 ＋ `vercel.json` 形态面。**判据更正（本批，按现盘真值改写）**：
   `vite.config.js` 的 `base` 已回 `'/'` ⇒ 构建回 `npm run build`、产物落 `dist/`
   （`buildCommand` 期望由 `npm run build -- --outDir dist/xiai` 改回 `npm run build`）；
   `/xiai` 深链改由 **3 条 `redirects`（均 `statusCode:301`）** 在边缘先行改写，
   `rewrites` 收敛为**单条兜底**（4 → 1）。计数 4 → 1 是判据过期、非产品漂移；
   redirects 三条的顺序 / source / destination / statusCode 在本条一并钉住，逐条兜底形态另由 F2b 钉住。 */
check('F2', '`vercel.json` `functions` 段为 `api/ai/v1/images/*.js`（maxDuration 60）且 framework / installCommand / outputDirectory 未动；`buildCommand` ＝ **`npm run build`**；`rewrites` 现为 **1** 条兜底（详见 F2b）；`redirects` 现为 **3** 条且**顺序 / source / destination / statusCode(301) 逐条钉住**（`/xiai` 深链的边缘改写）', { maxDuration: 60, glob: 'api/ai/v1/images/*.js', oldGlobGone: true, installCommand: 'npm install', buildCommand: 'npm run build', outputDirectory: 'dist', rewriteCount: 1, framework: 'vite', redirectCount: 3, redirects: [{ source: '/xiai/:path*', destination: '/:path*', statusCode: 301 }, { source: '/xiai/', destination: '/', statusCode: 301 }, { source: '/xiai', destination: '/', statusCode: 301 }] }, { maxDuration: vercel.functions && vercel.functions['api/ai/v1/images/*.js'] && vercel.functions['api/ai/v1/images/*.js'].maxDuration, glob: Object.keys(vercel.functions || {})[0], oldGlobGone: !((vercel.functions || {})['api/ai/v1/*.js']), installCommand: vercel.installCommand, buildCommand: vercel.buildCommand, outputDirectory: vercel.outputDirectory, rewriteCount: Array.isArray(vercel.rewrites) ? vercel.rewrites.length : -1, framework: vercel.framework, redirectCount: Array.isArray(vercel.redirects) ? vercel.redirects.length : -1, redirects: (Array.isArray(vercel.redirects) ? vercel.redirects : []).map((row) => ({ source: (row || {}).source === undefined ? null : (row || {}).source, destination: (row || {}).destination === undefined ? null : (row || {}).destination, statusCode: (row || {}).statusCode })) })

/* F2b：`rewrites` **现为单条兜底**（顺序敏感）——把「只数条数」升级为「钉住这一条」，
   并从兜底正则里**抽出排除集**逐项断言：`/assets/`（构建产物）与 `/yinyuan/`（另站）与
   `/api/*`（云函数路由）必须都在排除集里 —— 兜底一旦漏掉任一前缀就会把真实文件 / 另站 /
   API 路由吞进 `index.html`（按序取首个命中，兜底必须**居末位**）。 */
const f2bRw = Array.isArray(vercel.rewrites) ? vercel.rewrites : []
const f2bRow = (i) => ({ source: (f2bRw[i] || {}).source || null, destination: (f2bRw[i] || {}).destination || null })
const f2bSource = String((f2bRw[0] || {}).source || '')
const f2bExclusion = (((/\(\?!([^)]*)\)/.exec(f2bSource) || [])[1]) || '').split('|').filter((item) => item !== '')
check('F2b', '`vercel.json` `rewrites` **逐条形态**（顺序敏感，现为 **1** 条）：兜底正则 `/((?!assets/|yinyuan/|api/).*)` → `/index.html` 且**居末位**（按序取首个命中，前移会吞掉 `/api/*` `/yinyuan/*` `/assets/*`）；并**从排除集抽出断言** `/assets/` 与 `/yinyuan/` 与 `/api/` **均在排除集内**', { count: 1, row1: { source: '/((?!assets/|yinyuan/|api/).*)', destination: '/index.html' }, catchAllIsLast: true, exclusions: ['assets/', 'yinyuan/', 'api/'], excludesAssets: true, excludesYinyuan: true, excludesApi: true }, { count: f2bRw.length, row1: f2bRow(0), catchAllIsLast: f2bRw.length === 1 && (f2bRw[f2bRw.length - 1] || {}).source === '/((?!assets/|yinyuan/|api/).*)', exclusions: f2bExclusion, excludesAssets: f2bExclusion.indexOf('assets/') !== -1, excludesYinyuan: f2bExclusion.indexOf('yinyuan/') !== -1, excludesApi: f2bExclusion.indexOf('api/') !== -1 })

check('F3', '路由默认导出是真 handler 函数（`createHandler` 工厂在场）', { defaultType: 'function', factory: 'function' }, { defaultType: typeof routeModule.default, factory: typeof routeModule.createHandler })

/* F4 计数口径（2026-11-28 改判）：**以 git 跟踪为准** —— 旧口径 `readdirSync` 数的是**磁盘目录**，
   别的会话在途**未跟踪**文件（现：`verify-local-maintenance.mjs`）会直接把读数顶上去，而期望值只能按
   「已入册」写 ⇒ 恒漂移。取法：`git rev-parse --show-toplevel` 定根 → `git ls-files -- scripts/verify-*.mjs`
   取跟踪文件名（通配带 `--` 且路径相对仓根）；**拿不到 git**（不在仓 / 无 git 可执行 / git 抛错）⇒ **回退
   `readdirSync`**，套件离线可跑、不因此崩（回退读数＝磁盘数，与 git 口径可能不同）。只取 basename，
   与现有序用法（`verifyScripts.length` / `indexOf`）兼容。 */
const verifyScripts = (() => {
  try {
    const { execFileSync } = require('node:child_process')
    const git = (args, cwd) => String(execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
    const toplevel = git(['rev-parse', '--show-toplevel'], ROOT).trim()
    return git(['ls-files', '--', 'scripts/verify-*.mjs'], toplevel)
      .split('\n').map((line) => line.trim()).filter((line) => line !== '')
      .map((line) => path.basename(line)).sort()
  } catch {
    return readdirSync(path.join(ROOT, 'scripts')).filter((name) => /^verify-.*\.mjs$/.test(name))
  }
})()
check('F4', '本套为第 53 个 `scripts/verify-*.mjs`（基线 26 ＋ ai-relay ＋ ai-connect-page ＋ ai-enhance ＋ ai-enhance-discard ＋ cloudfn-transport ＋ object-key-pattern ＋ ai-enhance-wire ＋ ai-enhance-mirror ＋ correction-duplicate-skip〔v1.83 新增〕＋ correction-readonly〔v1.84 新增：勘误只读面 AC-636〜639〕＋ seal-view-count〔v1.110 新增：印章浏览量 view_count ＋ 首页热度排序〕＋ add-seal-face〔v1.111 新增：詳情頁新增印面 addSealFace〕＋ face-layer〔v1.112 新增：base face / side face / 整枚印章圖，AC-748〜753〕＋ modal-esc〔v1.114 新增：模态框 ESC＝取消 ＋ 印人提案入口三处落点，AC-763〜771〕＋ transform-toggle〔v1.115 新增：提案表單簡繁圖標開關，AC-772〜779〕＋ attr-panel〔2026-11-14 裁定：詳情頁屬性區重構，AC-780〜787〕＋ admin-buttons〔2026-11-14 裁定：管理員按鈕樣式區分 ＋ 勘誤作者改印人選擇器〕＋ books〔2026-11-14 裁定：印譜匯觀（book 数据 ＋ 影像归属印谱）〕＋ feicui-device-token〔本单：斐萃设备令牌签发 op `issueFeicuiDeviceToken`，跨仓契约 §13.2〕＋ feicui-device-token-ui〔本单：管理員入口【斐萃桌面授權】——令牌内存-only ＋ 複製 ＋ 到期本地化，跨仓契约 §13.2〕＋ image-visibility〔本单：影像可见性 visible/hidden —— 服务端白名单只加一键 / 读面按角色过滤 ＋ 组内提升 / 分享投影零 hidden，18 条全离线〕＋ verify-session〔本单：只读会话验签 action `verifySession`（斐萃影子库服务端代验，浏览器登录态授权）——零落盘 / 不签发 / 不续期，uid 由已验签 sub 派生，回包恰 3 键，35 条全离线〕＋ image-marked〔2026-11-17 裁定：影像准入 marked —— 读面/投影只取已标记（哨兵 bundled 豁免）/ 写面白名单 8→9 ＋ 布尔门 ＋ by·at 服务端取，21 条全离线〕＋ feicui-session-endpoints〔本单：/connect 桥 meta 带 refresh_token ＋ 两个换签端点，37 条全离线〕＋ feicui-app-bridge〔本单：斐萃桌面版「登錄即授權」通道 —— `issueFeicuiDeviceToken` 可选 `ttl_seconds`（整数 `[300, 604800]`，缺省仍 30 天）/ `/connect` 第二按钮 168 小時会话 / 宿主橋交付（pywebview → wails → 通用 → 回退複製）＋ 交付即清 DOM，52 条全离线；F4 计数随之 52 → 53，不漏登〕＋ ai-enhance-book-id〔2026-11-24 `9e15e93` 新增：修复产物影像默认继承源影像的印谱归属 `book_id` —— 上一轮计数定格之后入册、本批补登〕＋ ai-enhance-sweep〔2026-11-24 `8438307` 新增：无人认领产物 72h 清扫（定时触发器）＋ 弃置删行删对象抽单实现点 —— 上一轮计数定格之后入册、本批补登〕＋ book-follow〔2026-11-25 `b04b57f` 新增：新入册影像自动跟随同印面的唯一印谱归属 `book_id` —— 上一轮计数定格之后入册、本批补登〕＋ verify-photo-cloud〔2026-11-27 本单：实物照片云端化前端收尾 —— 合并去重（同摘要只留云端份 / 云端在前 / 本机行 local:true）／ hidden 可见性（非管理员零 hidden、管理员带已隱藏徽标）／ 两步上传停写 IndexedDB（任一步失败零写、文案含登記失敗）／ 管理三钮按行收窄（只对 storage 为 cloud 的行渲染，本机遗留行零管理钮），30 条全离线；F4 计数随之 75 → 76，不漏登〕＋ verify-seal-code-collision〔2026-11-27 本单：新建印章撞码覆盖修复 —— 三层防线（避让谓词看码 ／ 产计划前硬校验 `_id` ／ `persist` 新增 `kind:\'create\'` 分派）＋ 两条内存变异负对照（谓词只看 `seal_no` ⇒ A3 红；创建写步回 `set` ⇒ D*o1 红），60 条全离线；F4 计数随之 76 → 77，不漏登〕＋ verify-admin-containers〔本单：/my/corrections 管理员卡片（容器）虚线边框 —— `.panel--admin` 单点规则只改线型（`border-style: dashed`）/ 零 `border:` 简写 / 零颜色字面量 / 零 `:hover`，`.btn--admin` 块一字未改；`MyCorrectionsView.vue` 恰 4 处 `panel--admin` 与四扇管理员门（canReview / canReviewProposals / 导入面三合一 / canSyncReview）按开标签一一对应、非管理员段零误加；8 条全离线（A2 / B3 / C3，含三条内存变异负对照）；F4 计数随之 77 → 78，不漏登〕＋ verify-ai-enhance-entry〔本单：【人工智能修復】入口从印面块标题旁 `.face-block__admin-actions` 迁入印面影像卡 `figure[data-face-image-card]`（紧跟【刪除】同排；修復对象是**影像**不是印面）—— 落位在卡内 / 不在标题栏内 / 同级含 `image-delete` / 属性与文案逐字不变 / `data-admin-action` 仍 12 值 · `ADMIN_GATES` 仍 11 门，12 条全离线（含两条内存变异负对照）；F4 计数随之 78 → 79，不漏登〕；其余既有套件（基线段）未逐项登记，计数一律以 **git 跟踪**（`git ls-files -- scripts/verify-*.mjs`）为准）。**计数口径自本次起改为 git 跟踪**：未跟踪的在途文件（他会话在途、尚未 `git add`）不再影响读数，期望值只按「已入册」写。**补登两条**：`verify-catalog-extra.mjs`（`7c770b7` 入册后漏登）＋ `verify-ai-enhance-entry.mjs`（本单：修復入口迁入影像卡）', { count: 80, includesSelf: true }, { count: verifyScripts.length, includesSelf: verifyScripts.indexOf('verify-ai-relay.mjs') !== -1 })
check('F4i', '新增套 `verify-attr-panel.mjs` 亦在册（2026-11-14 裁定：詳情頁屬性區重構 —— 三塊歸零 / 行本體真 button 不嵌套 / 行尾勘誤可聚焦（opacity ＋ pointer-events，非 visibility） / 詳情框三欄與舊表同口徑 / 單條鎖定 / 標題排多條入口無 admin 門 / admin 12 值 / 鉤子改名；F4 计数随之 44 → 45，不漏登）', true, verifyScripts.indexOf('verify-attr-panel.mjs') !== -1)
check('F4j', '新增套 `verify-admin-buttons.mjs` 亦在册（2026-11-14 裁定：管理員專屬按鈕虛線邊框＋鎖形角標＋懸停提示；勘誤作者改 PersonPicker 只選不填；普通按鈕零誤加；admin 12 值；F4 計數隨之 45 → 46，不漏登）', true, verifyScripts.indexOf('verify-admin-buttons.mjs') !== -1)
check('F4k', '新增套 `verify-books.mjs` 亦在册（2026-11-14 裁定：印譜匯觀 —— book 三 op（`createBook` / `listBooks` / `setImageBook`）载荷封闭键面 / 五字段门（`name` `author_person_id` 必填、年份 1000〜当年）/ 作者必须是已收录印人 / 服务端发号五位递增＋幂等 / `setImageBook` 读回比对 / 菜单与 `/books` 仅管理员 / 详情页挂书只 `data-action` / 卡片 16 键零 `book_id`；静态 22 条（A 14 / B 3 / C 5）＋ 离线桩行为 14 条（D 9 / E 5，含五条变异负对照），共 36 条；F4 计数随之 46 → 47，不漏登）', true, verifyScripts.indexOf('verify-books.mjs') !== -1)
check('F4m', '新增套 `verify-feicui-device-token-ui.mjs` 亦在册（本单：管理員入口【斐萃桌面授權】——`/connect` 页内 `v-if="admin"` 条件渲染的卡片（**不是** disabled / CSS 隐藏）/ 入口契约 `{action:\'verify\', op, payload:{}}` / 令牌只在组件内存（localStorage·sessionStorage·IndexedDB·cookie 四类零写入 ＋ 不入 console ＋ 不进 URL）/ 失败路径零令牌（非 admin ⇒ NOT_ADMIN 零往返、服务端 FORBIDDEN 原样透传）；F4 计数随之 48 → 49，不漏登）', true, verifyScripts.indexOf('verify-feicui-device-token-ui.mjs') !== -1)
check('F4h', '新增套 `verify-transform-toggle.mjs` 亦在册（v1.115 提案表單簡繁圖標開關：13 框 1 : 1 / 开关双向可逆 / 空值禁用 / 在途无假进度 / 失败不静默 / 舊三鈕三處未改 / 鉤子二值 / admin 12 值；F4 计数随之 43 → 44，不漏登）', true, verifyScripts.indexOf('verify-transform-toggle.mjs') !== -1)
check('F4g', '新增套 `verify-modal-esc.mjs` 亦在册（v1.114 模态框 ESC＝取消 ＋ 提案入口三处落点，AC-763〜771；F4 计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-modal-esc.mjs') !== -1)
check('F4f', '新增套 `verify-face-layer.mjs` 亦在册（v1.112 seal/face 層口徑 base face / side face / 整枚印章圖；F4 计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-face-layer.mjs') !== -1)
check('F4e', '新增套 `verify-add-seal-face.mjs` 亦在册（v1.111 詳情頁新增印面 `addSealFace`；F4 计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-add-seal-face.mjs') !== -1)
check('F4b', '新增套 `verify-ai-connect-page.mjs` 亦在册（脚本计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-ai-connect-page.mjs') !== -1)
check('F4c', '新增套 `verify-correction-readonly.mjs` 亦在册（v1.84 勘误只读面；F4 计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-correction-readonly.mjs') !== -1)
check('F4d', '新增套 `verify-seal-view-count.mjs` 亦在册（v1.110 印章浏览量 view_count ＋ 首页热度排序；F4 计数随之 +1，不漏登）', true, verifyScripts.indexOf('verify-seal-view-count.mjs') !== -1)

check('F4n', '新增套 `verify-feicui-app-bridge.mjs` 亦在册（本单：斐萃桌面版「登錄即授權」——`ttl_seconds` 载荷边界 299/300/604800/604801/1.5/字符串 / 168 小時会话按钮与 30 天按钮并存 / 宿主橋 pywebview → wails → 通用 → 回退複製 / 桥抛错不丢令牌 / 交付后 DOM 零明文 / 零存储·零 URL·零日志 / 非管理员零往返 / 刷新无残留；F4 计数随之 52 → 53，不漏登）', true, verifyScripts.indexOf('verify-feicui-app-bridge.mjs') !== -1)

check('F5', '核心只经四个 lib 的既有注入缝取集合（零取句柄字面）与零上游凭据字面', { seamCalls: 4, keyLiteral: 0 }, { seamCalls: ['setLedgerStoreProvider', 'setAiKeyStoreProvider', 'setUpstreamStoreProvider', 'setAiUsageStoreProvider'].filter((name) => countIn(coreSource, name) >= 1).length, keyLiteral: countIn(coreSource, UPSTREAM_KEY) })

/* F6：路由形態面 —— 白名單**直接編碼進文件名**：兩個薄殼文件在場且各自導出真 handler。 */
check('F6', '路由形態面：`api/ai/v1/images/{edits,generations}.js` 两个薄壳在场且各自默认导出真 handler 函数（方括号 catch-all 已迁 `api/_lib/aiRoute.js`，不再是函数文件）', { edits: 'function', generations: 'function', sharedFactory: 'function', catchAllGone: true }, { edits: typeof editsRouteModule.default, generations: typeof generationsRouteModule.default, sharedFactory: typeof routeModule.createHandler, catchAllGone: !existsSync(path.join(ROOT, 'api/ai/v1/[...path].js')) })

/* F7：`fixedPath` 分支被走 —— 用真薄殼 handler 直调：url 故意给**非白名單**（`/api/ai/v1/models`），
   若 path 仍从 `pathOf(req)` 推 ⇒ 404 PATH_NOT_ALLOWED；fixedPath 生效 ⇒ path 恆为白名單值 ⇒ 越過
   path 门、落在鉴权门 ⇒ **401 KEY_INVALID**（无 Authorization 头，stage=header 早退、零 store 访问）。 */
const f7Parse = async (res) => JSON.parse(await res.text())
const f7EditsRes = await runDirect(editsRouteModule.default, { method: 'POST', url: '/api/ai/v1/models', headers: {} }, JSON.stringify({ prompt: 'x' }))
const f7GenRes = await runDirect(generationsRouteModule.default, { method: 'POST', url: '/api/ai/v1/models', headers: {} }, JSON.stringify({ prompt: 'x' }))
const f7Edits = { status: f7EditsRes.status, body: await f7Parse(f7EditsRes) }
const f7Gen = { status: f7GenRes.status, body: await f7Parse(f7GenRes) }
check('F7', '`fixedPath` 分支被走：真薄壳 handler 直调（url 给非白名单 `/api/ai/v1/models`、无凭据）⇒ path 恆为文件名编码的白名单值 ⇒ 越过 404 path 门、落在 401 KEY_INVALID（两壳一致；零扣费）', { edits: [401, 'KEY_INVALID'], generations: [401, 'KEY_INVALID'] }, { edits: [f7Edits.status, f7Edits.body && f7Edits.body.reason], generations: [f7Gen.status, f7Gen.body && f7Gen.body.reason] })

/* ===========================================================================
  S 段：密鑰變量名解析（`secretPairOf` 唯一解析點；**純函數層、零 I/O、不連雲**）
   ① CLOUDBASE 優先 ② TENCENTCLOUD 回退 ③ 兩族混給不得拼成一對
   （`defaultResolveImageUrl` / `defaultUploadImage` 兩調用點已改走它）
  =========================================================================== */
section('S', '密鑰變量名：CLOUDBASE 優先 ／ TENCENTCLOUD 回退 ／ 兩族混給不成對（純函數、不連雲）')

/* 合成凭据字面（**非真实密钥**；只用于解析面断言，不进任何网络面）。 */
const CB_ID = 'offline-' + 'cloudbase-secret-id'
const CB_KEY = 'offline-' + 'cloudbase-secret-key'
const TC_ID = 'offline-' + 'tencent-secret-id'
const TC_KEY = 'offline-' + 'tencent-secret-key'

/* S1：① 只給 CLOUDBASE 對 ⇒ 解析出該對；兩族同給 ⇒ 仍取 CLOUDBASE 對（優先序 ① 恆先）。 */
const s1Only = core.secretPairOf({ CLOUDBASE_SECRET_ID: CB_ID, CLOUDBASE_SECRET_KEY: CB_KEY })
const s1Both = core.secretPairOf({
  CLOUDBASE_SECRET_ID: CB_ID,
  CLOUDBASE_SECRET_KEY: CB_KEY,
  TENCENTCLOUD_SECRETID: TC_ID,
  TENCENTCLOUD_SECRETKEY: TC_KEY
})
check('S1', '只給 `CLOUDBASE_SECRET_ID/KEY` ⇒ 解析出該對；兩族同給 ⇒ 仍取 CLOUDBASE 對（優先序 ① 恆先、不被回退族覆蓋）', { only: { secretId: CB_ID, secretKey: CB_KEY }, both: { secretId: CB_ID, secretKey: CB_KEY } }, { only: s1Only, both: s1Both })

/* S2：② 只給 TENCENTCLOUD 對 ⇒ 回退成功；兩族都缺 ⇒ 空對（不報錯、不拋 ⇒ 舊行為）。 */
const s2Fallback = core.secretPairOf({ TENCENTCLOUD_SECRETID: TC_ID, TENCENTCLOUD_SECRETKEY: TC_KEY })
const s2None = core.secretPairOf({})
check('S2', '只給 `TENCENTCLOUD_SECRETID/KEY` ⇒ 回退成功；兩族都缺 ⇒ 空對（調用方仍不帶 secretId / secretKey 地 init，與舊版一致、零拋錯）', { fallback: { secretId: TC_ID, secretKey: TC_KEY }, none: { secretId: '', secretKey: '' } }, { fallback: s2Fallback, none: s2None })

/* S3：③ 兩族混給（甲族 id ＋ 乙族 key，兩方向）⇒ **不得拼成一對**（均回空對）；
   另以靜態門釘住「唯一解析點＋成對守衛」：`source.*SECRETKEY` 直讀各恰 1 處（只在
   `secretPairOf` 內）、`secretPairOf(source)` 調用恰 2 處（兩個默認實現）、成對守衛
   `if (pair.secretId && pair.secretKey)` 恆 2 處 ⇒ 無可用對時 init 與舊版逐字一致。
   **2026-10-29 单**：`secretPairOf` 定義點遷至 `cloudfunctions/xiai-user-token/lib/config.js`
   （`lib/ops.js::initClientFromEnv` 共用同一解析点）—— 本判据**机制一字不动**，只把
   「直讀 / 定義點」兩組計數改指新家（`configSource`），`core.secretPairOf` 現行引用
   路径（重新导出）继续可用。 */
const configSource = readFileSync(path.join(ROOT, 'cloudfunctions/xiai-user-token/lib/config.js'), 'utf8')
const s3MixA = core.secretPairOf({ CLOUDBASE_SECRET_ID: CB_ID, TENCENTCLOUD_SECRETKEY: TC_KEY })
const s3MixB = core.secretPairOf({ TENCENTCLOUD_SECRETID: TC_ID, CLOUDBASE_SECRET_KEY: CB_KEY })
check('S3', '兩族混給（CLOUDBASE id ＋ TENCENT key ／ 反之）⇒ **不得拼成一對**（均回空對）＋ 兩調用點只經唯一解析點（`source.*SECRETKEY` 直讀各恰 1 處〔新家 `lib/config.js`〕、`secretPairOf(source)` 恆 2 處、成對守衛恆 2 處 ⇒ 無對即不帶憑據 init，與舊版一致；定義點恰 1 處於 config、核心零重複定義）', { mixCloudbaseIdTencentKey: { secretId: '', secretKey: '' }, mixTencentIdCloudbaseKey: { secretId: '', secretKey: '' }, callSitesViaPairOf: 2, cloudbaseKeyDirectReads: 1, tencentKeyDirectReads: 1, pairGuards: 2, definedInConfig: 1, definedInCore: 0 }, { mixCloudbaseIdTencentKey: s3MixA, mixTencentIdCloudbaseKey: s3MixB, callSitesViaPairOf: countIn(coreSource, 'secretPairOf(source)'), cloudbaseKeyDirectReads: countIn(configSource, 'source.CLOUDBASE_SECRET_KEY'), tencentKeyDirectReads: countIn(configSource, 'source.TENCENTCLOUD_SECRETKEY'), pairGuards: countIn(coreSource, 'if (pair.secretId && pair.secretKey)'), definedInConfig: countIn(configSource, 'function secretPairOf('), definedInCore: countIn(coreSource, 'function secretPairOf(') })

/* --------------------------------------------------------------------------- 收尾
   --------------------------------------------------------------------------- */
console.log(
  JSON.stringify({
    summary: { total, passed, failed: total - passed },
    sections: sectionStats,
    failed_ids: failedIds,
    note: '离线自检：真路由 handler ＋ 真 http.createServer ＋ 假上游；不连云端、不碰真上游、不写生产数据；明文金鑰 / 上游 key 一律不打印（只打印长度与指纹）。'
  })
)

try {
  if (typeof sutServer.closeAllConnections === 'function') sutServer.closeAllConnections()
  if (typeof upstreamServer.closeAllConnections === 'function') upstreamServer.closeAllConnections()
  sutServer.close()
  upstreamServer.close()
} catch {
  /* 端口回收失败不影响断言结果 */
}
process.exit(failedIds.length === 0 ? 0 : 1)