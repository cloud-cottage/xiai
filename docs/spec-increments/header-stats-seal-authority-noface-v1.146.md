# 规范增量 v1.146 —— 页头统计轮播容器 ＋ `seal_class`/`seal_type`/`dynasty` 权威在印章行 ＋ 零面章数据面收尾

- 作者：Jing（本单只写规范，不改 `src/**`、不改库、不跑质检、不 commit）
- 日期：2026-11-30（CST）
- 输入：派单方（总监）本单 brief 三组，逐条照登、不改义、不自行发明；实现事实一律只读核码（`src/**` 与提交 `0150eb5`），数据读数照登派单方已核实输入、本单未连库
- 主件：`docs/xiai.spec.md` 升 **v1.145 → v1.146**；第 0 步快照 `docs/versions/xiai.spec.v1.145.md`（`cp -p`、`cmp` 逐字节一致，md5 `c1902a4b984418ff0254d4d8a4d8e5c2` / 14,878 行 / 7,061,489 B）
- AC：**`AC-1022` 〜 `AC-1035`，共 14 条**（紧接 `AC-1021`、连续、无跳号、无重号），落位 **§10.126**

## 计数（本增量后）

| 项 | 前 | 后 |
|---|---|---|
| §10 验收判据（最大号） | 1021（`AC-1021`） | **1035（`AC-1035`）** |
| 判据行 `grep -cE '^\| \*\*AC-'` | 1045 | **1059** |
| `grep -c '^### 10\.'` | 125 | **126** |
| `grep -c '^### 3\.'` | 110 | **112** |
| `grep -c '^### 4\.'` | 5 | **6** |
| `grep -c '^\| \*\*W-'`（有效待裁 71） | 96 | **96（不开不闭）** |
| 集合 / §8.1 路由 / `PUBLIC_OPS` / `PUBLIC_WRITE_OPS` / `ADMIN_OPS` / `reason` / `MARKABLE_FIELDS` / `BOOK_ROW_KEYS` | 32 項 / 11 條 / 9 / 1 / 不變 / 13 值 / 7 項 / 12 鍵 | **全部不变（零新增）** |
| `[data-admin-action]` | 恰 12 值 · 归并 11 类 | **不变**；新增取证钩子属性名恰二（`data-header-stats` / `data-header-stats-item`，**均不入该族**） |

## §3.112 頁頭統計輪播容器（新增）

1. **落位与钩子**：`HeaderStatsRotator.vue` 插在 `AppHeader.vue` 的 `.app-header__search` 与 `.app-header__actions` **之间**（同层、DOM 顺序 search → 轮播 → actions，消费点恰 1 处）；根钩 **`data-header-stats`**（空 ⇒ 整块不渲染、不占位）；项级钩 **`data-header-stats-item`**，取值由 `src/data/pageStatsHooks.js::hookOf(label)` **单点派生**（封闭九值），全 `src/**` 绑定源恰 1 处；`headerStatsOf(route.name)` 只可能对 `square` / `persons` / `books` 回非空，其余路由（含 `/publishers`）DOM 0 命中。
2. **逐路由项数与顺序**：`square` 恰 4 ＝ `seals → faces → edges → images`（`璽印`/`枚`、`印面`/`個`、`邊款`/`面`、`影像`/`張`）；`persons` 恰 3 ＝ `persons → works → dynasties`（`印人`/`位`、`作品`/`枚`、`朝代`/`個`）；`books` 恰 2 ＝ `books → images`（`印譜`/`部`、**`印譜影像`**/`張`）。**`印譜影像` 是 `影像` 的上屏别名、同钩 `images`、不增钩子值**（字面来源照登＝由「印谱影像」繁化而来、全站繁体上屏红线）。
3. **上屏字面**：每次恰一项可见（`.is-active` 恰 1、`inline-grid` 叠格、非当前项 `opacity:0`＋`visibility:hidden`）；字面 ＝ `<名詞> <數字位> <量詞>`，**无【】**，格式样例（非基线）`璽印 6,034 枚`；数字位 ＝ `Number(n).toLocaleString('en-US')`，`null` ⇒ 逐字 `—`（不折 0）；`ROTATE_INTERVAL_MS = 4000`、`FADE_MS ≤ 400`；`aria-label` ＝ 全项以「、」拼接、可见文本 `aria-hidden="true"`、不用 `aria-live`。
4. **零新增取数请求**：`src/services/headerStats.js` 本体零网络调用（只存储与发布）；三页仍用各自既有 `statsItems`；TTL 内 `isHeaderStatsCacheFresh` 命中 ⇒ **跳过只为该行的取数口**（`/`：`catalogStats`＋`catalogStatsExtra` 都不发；`/books`：`catalogStats().images` 不发、`listBooks.total` 照旧）；**不得为轮播新增第 3 个取数口**。
5. **缓存契约**：键逐字 `xiai:header-stats:v1`（全站仅此一个）；按 route name 分桶、每桶恰 `{items, at}`、`items` 元素恰三键 `{label, value, unit}`、**不含身份信息**；**TTL ＝ `HEADER_STATS_TTL_MS = 86,400,000 ms ＝ 24 小时`**；读序 ＝ **注册表 → 缓存（`allowExpired:true`、过期也读回）→ 空（整块不渲染）**；取数失败但有缓存 ⇒ **继续显示缓存值，不显 `0`、不整块隐藏**；键版本升级（v1→v2）自然失效。
6. **响应式 / 动效 / 后台**：`@media (max-width: 580px)` 内 `.header-stats { display: none; }`（判据照登：带轮播 `inputW = viewportWidth − 361` ⇒ **581px 档搜索框恰 ≥ 220px**；580 档隐藏后回到 `width − 263`）；`prefers-reduced-motion: reduce` ⇒ `transition: none` 但**仍轮播**；`document.hidden === true` ⇒ 停表（`clearTimeout`、不再排程），`visibilitychange` 回前台恢复；卸载必清定时器。
7. **`/publishers` 不动**：仍 `<PageStats v-if="canManage" … data-page-stats="publisher" />`、`.page-stats` 单点仍在 `base.css`、门外不渲染且零读取；`publishHeaderStats('publishers'` / `clearHeaderStats('publishers'` 于 `src/**` 0 命中；三页模板 `PageStats` 引用 0 命中（`PageStats.vue` 不删）。
8. **§3.110 适用域收窄（追加注 v1.146）**：「页内统计行（PageStats 单点渲染）」条款**只适用于 `/publishers`**；三页改由页头轮播承载、数值语义与取数口逐字不变；`data-page-stats` 取值面收窄为恰一值 `publisher`；`data-catalog-stats` 于 `src/**` 0 命中（原文逐字保留、以追加注收窄）；**为何不硬编码数字 ＝ 库存量随补印面 / 删章 / 导入而变（例：6,034 → 6,027），写死即刻过期且无法机械验真**。
9. **AC 落位**：`AC-1022`（落位与根钩）、`AC-1023`（项数 4/3/2 ＋ `data-page-stats` 只剩 `publisher`）、`AC-1024`（单项可见＋无【】＋4000ms）、`AC-1025`（零新增取数）、`AC-1026`（缓存键/条目/TTL 86400000/读序）、`AC-1027`（580·581 断点＋reduce＋后台暂停）、`AC-1028`（`/publishers` 不动）、`AC-1029`（§3.110 适用域收窄）。

## §3.113 三键权威位置在印章行（新增）

1. **输入（照登）**：① 复旦导入 **219 枚**在 `xiai_seals` 行写入 `seal_class='流派印'`、`seal_type='閒章'`、`dynasty='晚清'`；② 新建面行（`xiai_faces`）也带同名三键且**从印章行读入（不另行推断）**；③ 权威位置 ＝ 印章行；面行三键 ＝ **快照副本**、只允许由印章行派生、**不得在面行上独立编辑**；④ `null` / 空串语义与展示回退 ＝ **空 ⇒ 显示「待考」类占位，不是伪造值**。
2. **权威（硬）**：三键权威行 ＝ `xiai_seals`；面行同名三键 ＝ 快照副本、**不是第二权威源**；派生方向唯一 ＝ **印章行 → 面行**（单向），不得反向、不得对面行独立推断。
3. **写入纪律**：新建 / 补建面行时三键取值源 ＝ 所属印章行同名键（同一来源）；印章行为空 ⇒ 面行落空，**不得替它猜值**；**不得在面行上独立编辑 ＝ 值变更先写印章行、面行随之派生（**待实现**）**。
4. **不改面**：`updateFaceAttributes` 的 `patch` 封闭 9 字段（含三键）一字不改、`MARKABLE_FIELDS` 7 条与显示名不改、值域门 3/9/14 三套不改、§3.14.4 筛选按印面聚合不改；**在「待实现」项落地前不得据此判既有 op / 既有 AC 负**；存量面行值一律不改写（旧值不改写）、本节零回填零迁移。
5. **空值展示回退（硬）**：三键任一为空（`null` 或 `''`）⇒ 上屏占位逐字 **`待考`**（单点、三键同一占位源）；**不得**显示任何具体推定值（`雜項` / `未分類` / 任一朝代名）、不得显示 `undefined` / `null`、不得折 0；与 v1.66「空串 ＝ 未分類」的**值层**口径不互判负（值语义面 vs 展示回退面）；空值不参与任何具体值的筛选命中。
6. **与 §3.51.2 的关系**：§3.51.2 两句「层级＝印面级／不得在印章实体存镜像作为读取真源」及两处判负形态，**原文逐字保留、自 v1.146 起就「权威写入位置」面被取代**（追加注 v1.146）；值域、值域门、筛选聚合、可标记属性 7 条与显示名**逐字仍有效**。
7. **未裁面（明写、不代裁）**：① `seal_class` 层级标签是否由「印面级」整体改判为「印章级」；② 勘误采纳后三键的写回落点（面行 vs 印章行再派生）；③ 存量面行与印章行不等值时的回填 —— **三项均待派单方 / 总监裁定，不得由实现侧自行择一落地**。
8. **AC 落位**：`AC-1030`（权威位置 ＋ 219 枚抽样逐行相等）、`AC-1031`（快照派生 / 不得独立编辑，修改面**待实现**）、`AC-1032`（空值 ⇒ `待考`、不伪造）。

## §4.6 零面章数据面收尾（新增，数据章）

1. **补面收尾（照登）**：199 枚零面章按「试点同法」补完印面 —— 面行 **23 键**、影像行 **29 键**、`marked = true`（游客可见）、章行 `face_count` **0 → 1**。
2. **删章（照登）**：随后 **7 枚无印面章被物理删除**（上游坏图 / 脏数据）⇒ `xiai_seals` **6,034 → 6,027**（−7）、**`face_count = 0` 的章数归零（＝ 0）**。
3. **计数关系（硬）**：`face_count = 0` 行数 ＝ **0**（持续断言）；`face_count` 按该章 `FACE` 行数**实算**写回（§3.89.1 追加注（v1.113）不改）；零面章过滤 §3.81.1 / `AC-706` 与 `listSealCards` `face_count >= 1` 口径**一字不改**；6,034 / 6,027 是**时点读数、不是上屏字面**。
4. **号段可空不回收（硬）**：`xiai_counters`（`_id ∈ seal / face`、`seq` 单调自增、服务端专用）**不因删章 / 删面而递减**；**号段允许空号、空号永不回收**；**已登记永久空号 ＝ `face_no = 7130`**。
5. **禁止反向修改计数器（硬、判负）**：不得以「编号连续性 / 补洞 / 对齐总数」把 `seq` 改小、回拨、人工补号；不得把 `7130` 重新分配；不得把空号写进 `released` 冒充已释放（`released` 口径 ＝ §3.72，只登记**真实删除**释放的号）。
6. **`test` / 占位值脏行（硬；**待实现**）**：`seal_name` 经 `trim()` 后**逐字 `test`**（本版唯一已核字面）⇒ 脏数据：① 不得据此生成面行（不补面 / 不建面 / 不消耗 `face_no`）；② 不得上屏（不进 `listSealCards` 的 `rows` / `total`、首页卡片与搜索结果）；③ 判定谓词**恰 1 处**（单点）；④ **「占位值」其余字面本版未封闭（不代裁）** ⇒ 只认已封闭字面，**不得**把未列字面当脏数据清洗（沿「不得臆测映射」）。
7. **AC 落位**：`AC-1033`（计数关系）、`AC-1034`（号段可空不回收 ＋ `7130` 永久空号）、`AC-1035`（`test` 脏行，②③**待实现**）。

## AC 判据表（§10.126，`AC-1022` 〜 `AC-1035`）

| 编号 | 判据（摘要；正本以 `docs/xiai.spec.md` §10.126 为准） |
|---|---|
| `AC-1022` | `[data-header-stats]` 三路由恰 1、其余路由 0；位置在 `.app-header__search` 与 `.app-header__actions` 之间；项级钩绑定源恰 1 处、取值 ∈ 九值 |
| `AC-1023` | `square` 4（`seals→faces→edges→images`）／`persons` 3（`persons→works→dynasties`）／`books` 2（`books→images`）；`data-page-stats` 只在 `PublisherIndexView.vue` 且取值 `publisher`；`/books` 第二项字面 `印譜影像` |
| `AC-1024` | `.is-active` 恰 1；字面正则 `^[^\s【】]+ [\d,]+ [^\s【】]+$`（无【】、千分位）；`ROTATE_INTERVAL_MS === 4000`、`FADE_MS <= 400`；`aria-label` 拼接、无 `aria-live` |
| `AC-1025` | `headerStats.js` 内网络调用 0；缓存新鲜时 `/` 两口、`/books` 的 `catalogStats().images` 请求数 0；删键后恢复；`PUBLIC_OPS` 仍 9 |
| `AC-1026` | 键 `xiai:header-stats:v1` 恰 1 值；桶恰 `{items, at}`、项恰三键、无身份键；`HEADER_STATS_TTL_MS === 86400000`；读序 注册表 → 缓存（过期也读回）→ 空；失败有缓存不显 `0` |
| `AC-1027` | `@media (max-width: 580px)` 内 `display:none`；581px 档搜索框 ≥ 220px；reduce 下 `transition: none` 仍轮播；`document.hidden` 停表、回前台恢复；卸载清定时器 |
| `AC-1028` | `/publishers` 仍 `PageStats` ＋ `data-page-stats="publisher"` ＋ `v-if="canManage"`；门外 0 命中且 `listPublishers()` 不被调用；该页不接轮播发布；`.page-stats` 恰一处 |
| `AC-1029` | §3.110 追加注（v1.146）命中「只适用于 `/publishers`」；§10.112 / §10.123 表下注（v1.146 追加）各 1 处；`PageStats` 消费点恰 1；`data-catalog-stats` 于 `src/**` 0 命中 |
| `AC-1030` | §3.113 ＋ §3.51.2 追加注在册；复旦 219 枚印章行三键字面照登；该 219 枚全部面行三键逐行等于印章行同名键（差 0 行） |
| `AC-1031` | 面行三键取值源 ＝ 印章行同名键、无第二推断源（可现判）；修改面「先写印章行、面行派生」**待实现**；`updateFaceAttributes` 9 字段 / `MARKABLE_FIELDS` 7 条 / 值域门 / 聚合一字不改 |
| `AC-1032` | 三键为空 ⇒ 上屏占位逐字 `待考`、占位定义恰 1 处；空值不显示具体值 / `undefined` / `null`、不折 0；空值不进具体值筛选；与 v1.66 值语义不互判负 |
| `AC-1033` | 199 枚补面（面行 23 键 / 影像行 29 键 / `marked=true` / `face_count` 0→1）；7 枚删除 ⇒ `seals` 6,034 → 6,027；`face_count = 0` 行数 ＝ 0；`AC-706` 与实算口径不改；6,027 不得写成上屏字面 |
| `AC-1034` | 无任何把 `xiai_counters` `seq` 写小 / 回拨 / 补号的路径；删章路径不写 `face` 的 `seq`；`face_no = 7130` 不再分配、不进 `released`；§4.6 命中「号段可空不回收」与「7130」 |
| `AC-1035` | 髒行判定 ＝ `seal_name.trim() === 'test'`、谓词恰 1 处；不得据此生成面行（**待实现**）、不上屏（**待实现**）；未封闭字面不得当髒数据清洗 |

## 纪律与未动作

- 只增不删：不改历史行、不删 AC、不改任何既有 AC 编号与行内文字（`AC-01` 〜 `AC-1021` 一字未改）；零放宽阈值；冲突一律以追加注收窄读法、原文逐字保留（落位 ＝ §3.110 追加注（v1.146）、§3.51.2 追加注（v1.146）、§10.112 表下注（v1.146 追加）、§10.123 表下注（v1.146 追加））。
- 零新增面：op / `reason` 字面值 / 载荷键 / 回包键 / 集合 / 路由 / `status` 字面值 / `[data-admin-action]` 取值 / 权限矩阵全部不变；新增取证钩子属性名恰二（`data-header-stats` / `data-header-stats-item`，均不入 `[data-admin-action]` 族）；W 行 96 · 有效待裁 71（不开不闭）。
- 状态：只写规范 / 口径 / 判据；**不含落地结论、不含验收结论、不写「已实现 / 已部署 / 已上线 / 已验收」**；数据读数（219 / 199 / 7 / 6,034 → 6,027 / `face_no=7130`）一律照登派单方已核实输入，本单未连库、不作验收基线。
- 未动作：未碰 `src/**`、`cloudfunctions/**`、`server/**`、`scripts/**`、`package.json`；未跑构建、未跑任何 `verify-*` 套件、未连库、未部署；未做任何 git 写操作（不 `git add` / 不 `git commit` / 不 `git push`）。

## 需总监拍板（本版不代裁，已在 §3.51.2 追加注 ⑤ 与 §3.113.5 登记）

1. `seal_class` 的**层级标签**是否由「印面级」整体改判为「印章级」（牵动 §3.51.2 标题、§3.6 表下注 9、§4.1.2 / §4.3 表、§3.14.4 聚合读法）。
2. **勘误采纳后这三键的写回落点**（直接写面行 vs 写印章行再派生面行）——现行 `updateFaceAttributes` 仍收这三键（9 字段 patch 一字未改），与「不得在面行上独立编辑」存在张力。
3. **存量面行与印章行不等值时是否回填**（本版零回填、零迁移）。
4. **「占位值」脏值字面清单**未封闭（本版只认 `test`），是否补一份封闭清单。
5. `/books` 第二项上屏字面按现盘为 **`印譜影像`**（brief 写作「印譜/影像」）——以哪个为准，若须改回 `影像` 请一句话裁定。
