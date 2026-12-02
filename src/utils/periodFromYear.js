/**
 * 玺爱 · **生年分期（单一真源）** —— 出生年 → 分期名 / 「生于…」上屏文案
 * ================================================================================
 * 本文件是**唯一**的年段表与判定实现：视图（`PersonDetailView.vue` 页首「生年」项 ＋
 * 「成熟年代」项）都读这里，**不各自拼第二套年段**。
 *
 * 双前缀形态（第二字段零成本复用，**已落地**）：
 *   · `PERIOD_RANGES` ＝ 表常量，只存**纯分期名**（`{name, from, to}`，如 `清中叶`），
 *     **不把「生于」「成于」写进表**；
 *   · `periodLabel(year)`       → `清中叶`  （分期名本体；两个字段换前缀时复用）；
 *   · `birthPeriodLabel(year)`  → `生于清中叶` （生年上屏文案；前缀 `BIRTH_PREFIX` 逐字）；
 *   · `maturePeriodLabel(year)` → `成于清中叶` （成熟年代上屏文案；前缀 `MATURE_PREFIX` 逐字，
 *     判定同走 `periodNameOf` ⇒ 与生于**逐桶同源、只差前缀**）。
 *
 * 年段表（**19 桶**，按年份升序；`from` ＝ 该段首年、`to` ＝ 该段**末年（含）**，
 * 相邻段恒 `下一 from ＝ 上一 to ＋ 1` ⇒ 整表连续、无洞、无重叠）：
 *   618–712 唐初 / 713–835 唐中叶 / 836–906 唐末 / 907–959 五代 /
 *   960–1022 宋初 / 1023–1126 宋中叶 / 1127–1270 宋末 /
 *   1271–1320 元初 / 1321–1367 元末 / 1368–1435 明初 / 1436–1566 明中叶 /
 *   1567–1643 明末 / 1644–1722 清初 / 1723–1795 清中叶 / 1796–1911 清末 /
 *   1912–1948 民国 / 1949–1965 文革前 / 1966–1976 文革 / 1977–（开口）当代
 *
 * ★ 关于「左闭右开」：派单文案写的是「左闭右开」，但同一批**边界断言**把 `to` 钉成了
 *   该段末年（`712→唐初`、`1911→清末`、`1948→民国`、`906→唐末`…）⇒ 两者不能同时成立。
 *   按断言实现：**`from` 与 `to` 两端皆含**（等价于左闭右开地把每段写成 `from … to+1`）。
 *   若按字面 `y < to` 实现，上列每个 `to` 年都会掉出表外返空串 ⇒ 该年出生的印人
 *   「生年」整块不渲染，与口径相悖。套件 `verify-person-birth-dynasty.mjs` 逐条钉住。
 *
 * 取值规则（缺值 / 表外一律**空串** ⇒ 视图 `v-if` 整块不渲染）：
 *   · `null` / `undefined` / `''` / 非 number·string 类型 / 非整数 / `<= 0` ⇒ `''`；
 *   · 字符串年份先 `Number()` 归一（`'1994'` 合法 ⇒ 1994）；
 *   · 表外（`600`、`9999`、`99999` 等）⇒ `''`；开口段 `1977–` 有生年上界
 *     `PERIOD_OPEN_END_MAX`（挡 `99999` 一类脏值，正常生年远在其下）。
 */

/**
 * 生年上界（**开口段的脏值门**）：末段 `1977–` 无自然终点，若不设上界，
 * `9999 / 99999` 这类脏值会一路落进「当代」。2100 远高于任何真实生年。
 */
export const PERIOD_OPEN_END_MAX = 2100

/** 「生于」前缀（**只此一处**；表里不带前缀 ⇒ 第二个字段换前缀不必改表）。 */
const BIRTH_PREFIX = '生于'

/** 「成于」前缀（**成熟年代字段单点**；与 `BIRTH_PREFIX` 同形不同字，表里同样不带）。 */
export const MATURE_PREFIX = '成于'

/**
 * 年段表（**19 桶**；按年份升序，便于顺序匹配与通读）。
 * 每桶三键：`name` 纯分期名（无前缀）/ `from` 首年 / `to` 末年（含；`null` ＝ 开口段）。
 * 顺序按年份升序（五代 907 排在唐 618 之后是年份序所致，非笔误）。
 */
export const PERIOD_RANGES = Object.freeze([
  Object.freeze({ name: '唐初', from: 618, to: 712 }),
  Object.freeze({ name: '唐中叶', from: 713, to: 835 }),
  Object.freeze({ name: '唐末', from: 836, to: 906 }),
  Object.freeze({ name: '五代', from: 907, to: 959 }),
  Object.freeze({ name: '宋初', from: 960, to: 1022 }),
  Object.freeze({ name: '宋中叶', from: 1023, to: 1126 }),
  Object.freeze({ name: '宋末', from: 1127, to: 1270 }),
  Object.freeze({ name: '元初', from: 1271, to: 1320 }),
  Object.freeze({ name: '元末', from: 1321, to: 1367 }),
  Object.freeze({ name: '明初', from: 1368, to: 1435 }),
  Object.freeze({ name: '明中叶', from: 1436, to: 1566 }),
  Object.freeze({ name: '明末', from: 1567, to: 1643 }),
  Object.freeze({ name: '清初', from: 1644, to: 1722 }),
  Object.freeze({ name: '清中叶', from: 1723, to: 1795 }),
  Object.freeze({ name: '清末', from: 1796, to: 1911 }),
  Object.freeze({ name: '民國', from: 1912, to: 1948 }),
  Object.freeze({ name: '文革前', from: 1949, to: 1965 }),
  Object.freeze({ name: '文革', from: 1966, to: 1976 }),
  Object.freeze({ name: '当代', from: 1977, to: null })
])

/**
 * 入参归一：字符串年份 `Number()` ；不可派生（缺值 / 非数字 / 非整数 / `<=0`）⇒ `null`。
 * @param {*} value 原始 `birth_year`（数字或数字串）
 * @returns {number|null} 合法生年，或 `null`
 */
function toYear(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const year = typeof value === 'string' ? Number(value) : value
  if (!Number.isInteger(year) || year <= 0) return null
  return year
}

/**
 * 取分期名（内部单点；`periodLabel` / `birthPeriodLabel` 共用）。
 * @param {*} value 生年（数字 / 数字串）
 * @returns {string} 纯分期名（如 `清末`）；表外 / 缺值 ⇒ `''`
 */
function periodNameOf(value) {
  const year = toYear(value)
  if (year === null) return ''
  for (const range of PERIOD_RANGES) {
    if (year < range.from) continue
    /* 开口段：有上界才认（脏值门），否则继续往下走（表已穷尽 ⇒ 落到 `''`）。 */
    if (range.to === null) {
      if (year <= PERIOD_OPEN_END_MAX) return range.name
      continue
    }
    if (year <= range.to) return range.name
  }
  return ''
}

/**
 * 分期名本体（**不带前缀**）—— 第二个「成于…」字段直接复用这一层。
 * @param {*} value 生年（数字 / 数字串）
 * @returns {string} 如 `清中叶`；缺值 / 表外 ⇒ `''`
 */
export function periodLabel(value) {
  return periodNameOf(value)
}

/**
 * 本单上屏文案：`生于` ＋ 分期名（如 `生于清中叶`）。
 * 缺值 / 表外 ⇒ `''`（视图据此整块不渲染）。
 * @param {*} value 生年（数字 / 数字串）
 * @returns {string} 完整文案串，或 `''`
 */
export function birthPeriodLabel(value) {
  const name = periodNameOf(value)
  return name ? `${BIRTH_PREFIX}${name}` : ''
}

/**
 * 成熟年代上屏文案：`成于` ＋ 分期名（如 `成于清中叶`）—— 与 `birthPeriodLabel` **同形**，
 * 同走 `periodNameOf`（**同一张 `PERIOD_RANGES` 表，不另建表**），仅换前缀 `MATURE_PREFIX`。
 * 缺值 / 表外 ⇒ `''`（视图据此整块不渲染）。
 * @param {*} value 成熟年代（数字 / 数字串）
 * @returns {string} 完整文案串，或 `''`
 */
export function maturePeriodLabel(value) {
  const name = periodNameOf(value)
  return name ? `${MATURE_PREFIX}${name}` : ''
}
