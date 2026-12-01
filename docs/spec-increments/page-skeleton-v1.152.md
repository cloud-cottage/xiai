# 增量件：五頁同骨架「頁骨架（五頁通用）」→ **v1.152**

- **目標版本**：`v1.151` → **`v1.152`**（現盤升版前基線 ＝ `v1.151` / `ec3737a` / 最大號 `AC-1058`）
- **新增判据**：**`AC-1059` 〜 `AC-1065`，共 7 條**，落位 **§10.132**
- **新增正文節**：**§3.117**（含 §3.117.0 〜 §3.117.12，共 13 個小節）
- **例外條款**：**恰 3 條**（E-1 `/publishers` `PageStats` 獨占一行；E-2 `/persons` A–Z 索引在 panel 內；E-3 四個分區 / 內容標題 `h2` 保留）
- **追加注 / 行下注收口**：**5 處**（§3.116.4 追加注、§3.116 尾部追加注、`AC-771` 行下注、`AC-1054` 行下注、`AC-1058` 行下注）
- **角色與寫集**：Jing（規範）｜**只改 `docs/**`**；未碰 `src/**` / `cloudfunctions/**` / `server/**` / `scripts/**` / `package.json`；未連庫、未跑構建、未做任何 git 寫操作
- **第 0 步快照**：`docs/versions/xiai.spec.v1.151.md`（`cp -p` ＋ `cmp` 逐字節一致，md5 `3de1c14116a235e0fa21e513dd4fe2ab` ＝ `git show HEAD:docs/xiai.spec.md` 同值、`wc -l` ＝ 15,388 行 / 7,352,512 B；建前 `git status --porcelain docs/` 為空）
- **狀態**：**本增量件已由本包並入主件 `docs/xiai.spec.md`**（並入位置逐項見下「落位清單」）；本件留作派單對照與追溯。
- **本件不寫**「已實現 / 已部署 / 已上線 / 已驗收」（落地歸實現單、驗收歸 Neng）。

---

## 一、輸入（照登、不改義）

口徑名 ＝ **「頁骨架（五頁通用）」**；五頁 ＝ `/`、`/books`、`/persons`、`/publishers`、`/my/drive`。

實作與推送歸派單方（commit `d1db5ec`（`/my/drive` 併入骨架）／`94d7c40`（`/persons` 變體 B））。**本件只寫規範 / 口徑 / 判据；不寫「已實現 / 已部署 / 已上線 / 已驗收」。**

本版輸入＝ 派單方本單 brief **十組**：① 頁級 h1 恰一；② h1 三值單一真源；③ h1 行右端頁級動作組；④ 說明段一律不設（五段逐字追溯）；⑤ 清單類標題不得作頁內 h2；⑥ 計數文本每頁唯一落點；⑦ 內容一律在 panel 內；⑧ 縱向節奏 24px；⑨ 權限空態卡形態；⑩ 篩選條在 panel 內、不黏頂 —— **逐條照登、不改義、不自行發明**。

## 二、口徑正文（十組 ＋ 例外三條，逐條）

### 1. 頁級 h1 恰一（§3.117.1）

五頁主內容頁級標題**恰一個 h1**，字面逐字 ＝ `璽印匯類`（`/`）／`印譜匯觀`（`/books`）／`印家匯徵`（`/persons`）／`梓行匯溯`（`/publishers`）／`我的雲盤`（`/my/drive`）。取樣域 ＝ 該路由頁面主內容區 DOM；**站頭 `.app-header` 不產生任何 heading**（§3.112 追加注（v1.151）③）。內容標題 / 分區標題（`panel__head h2`、權限空態卡 `h2`、表單對話框標題）**不計**。

### 2. h1 三值單一真源（§3.117.2）

真源 ＝ `src/styles/base.css` 的 **`.page-head h1 { font-size: var(--t-2xl); }`** ＋ `h1, h2, h3, h4` 重置（`font-weight: 600; letter-spacing: 0.04em;`）；**現盤 computed 三值 ＝ `26px / 1.04px / 600`（`line-height` 41.6px）**。五頁 h1 三值**逐值相等**、各頁**不得旁開字號 / 字距 / 字重**、不得新增第二套 h1 字體規則。`/persons` 的 `h1.roster__title` 以同一令牌落值（原 `--t-3xl` 34px ／ `0.24em` 8.16px 退場）；`/my/drive` 的 h1 走 `.page-head`（`class="page-head drive__head"`）⇒ 同源。

### 3. h1 行右端頁級動作組（§3.117.3）

容器逐頁封閉 ＝ `.square__head-actions` / `.books__head-actions` / `.roster__head-actions` / `.publishers__head-actions` / `.drive__head-actions`；組內逐字 `display: flex; align-items: center; gap: var(--s-3); margin-left: auto;`（`gap` 12px、零新令牌）；皆為 `h1` **後繼兄弟**（父塊：四頁 `.page-head`、`/persons` 為 `header.roster__head`）。

| 頁 | 容器內成員（逐字鉤） | 門 |
| --- | --- | --- |
| `/` | `[data-admin-action="upload-seal"]`【上傳印章】、`[data-action="local-db-clear"]`【清除本機資料】 | `v-if="canUploadSeal"` / `v-if="canClearLocal"` |
| `/books` | `[data-action="book-create-open"]`【新增印譜】、`span.books__gate[data-books-gate="admin"]`（chip、**恆渲染**） | `v-if="canManage"` |
| `/persons` | `[data-action="person-proposal-open"]`【提交印人提案】＋ `data-person-proposal-entry="persons-index"` | **無 `v-if` 門**（恆渲染） |
| `/publishers` | `[data-publishers-create]`【新增出版社】、`span.publishers__gate[data-publishers-gate="admin"]`（chip、**恆渲染**） | `v-if="canManage"` |
| `/my/drive` | `[data-drive-action="new-folder"]`【新增資料夾】 | **無 `v-if` 門**（恆渲染） |

**帶權限門者必 `v-if`、游態 / 無權態 DOM 計數 0**（不得 `display:none` / `visibility:hidden` / `disabled` / `opacity:0` 冒充）；**無門兩顆恆渲染**；h1 行只放動作與 chip，**篩選行 / 控制條只留查詢類控件**。

### 4. 說明段一律不設（五段逐字追溯；§3.117.4）

| # | 頁 | 刪前原文（來源） |
| --- | --- | --- |
| ① | `/` | `<p>歷代印章與印面彙集於此，可按朝代、印面內容、印面風格與大類篩選，亦可查看印面詳情。</p>` |
| ② | `/books` | `<p>印譜（book）資料與影像歸屬關係目前僅{{ ADMIN_LABEL }}可見：一本印譜含書名、作者（印人庫引用）、ISBN、CIP 與首次出版年；一張影像至多歸一本印譜。點卡片開啟詳情，即場改資料、掛圖、選封面。</p>` |
| ③ | `/publishers` | `<p>出版社（publisher）規範行：一家出版機構 / 印社 / 書肆一行，以 `` `PB` `` + 9 位碼為同一性（join 只認 id 不認名字）。社團與出版法人**分列不合并**；ISBN 反查只認出版法人的號段。</p>` |
| ④ | `/persons` | 副標題中 `收錄 … 位印人` 之後的 `依姓氏拼音 A–Z 編次` ＋ `字 · 號 · 齋號可檢索` 整段 ＋ eyebrow 整條 `<p class="roster__eyebrow">印人 · 名錄</p>` |
| ⑤ | `/my/drive` | `資料夾只存放印章的引用：存入不複製印章本體，移出只移出引用，印章仍在藏品庫中；同一個資料夾內的印章按加入時間倒序排列。`（來源 ＝ `git show d1db5ec:src/views/MyDriveView.vue`） |

**一切「grep 歸零」判据一律 scope `src/**`**（本册保留五段僅作追溯，不得拿 `docs/**` 命中判負）。**§3.116.1「保留面」的「收錄 N 位印人」一句原文逐字保留、自 v1.152 起被取代**（`data-roster-total` 只換宿主、不換語義）。

### 5. 清單類標題不得作頁內 h2（§3.117.5）

封閉字面 ＝ `印譜清單`、`出版社清單`、**`我的資料夾`**（形如 `xxx清單` / `清單`）**不得作為頁內標題元素出現**（掃描先剝 `<!-- -->`）。仍存 `h2` 只兩類：① 權限空態卡 `.panel__head h2`；② 分區 / 內容標題（見例外 E-3）。服務層提示語與代碼註釋**不在判面**。

### 6. 計數文本每頁唯一落點（§3.117.6）

| 頁 | 唯一落點（逐字） |
| --- | --- |
| `/` | 篩選區底部「共 N 枚」（`data-square-keyword` ＋ `data-square-loaded` 兩處字面；取數一律服務端 `total`，`AC-723` 不變） |
| `/books` | 分頁器 `pageRangeText`（`.books-pager__range`）；`data-books-list` 的 panel **不設 `.panel__head`** |
| `/persons` | panel 條右端 `.roster__tally`：恆顯「共 N 位」（`data-roster-total` **新宿主**）＋**僅篩選生效時**「· 命中 M 位」（`data-roster-count` 隨 `v-if="filtering"` 該段渲染，無篩選時該段與鉤子都不渲染）；與頁頭輪播同源同數 |
| `/publishers` | 篩選行右端「共 N 家」（`.publishers-filter__count`；數值口徑逐字沿 `AC-996`、與統計行兩把尺並存） |
| `/my/drive` | `panel__body` 首行「共 N 個資料夾（矩陣 5 × 10 ＝ 50 位）」（`--c-text-muted` / `--t-sm`） |

### 7. 內容一律在 panel 內（§3.117.7）

列表 / 矩陣 / 詳情內容一律落 `section.panel`；`.panel__head` **只留分區 / 內容標題**、不放清單類標題與重複計數；`.panel__body` 承載內容與計數首行。逐頁照登 ＝ `/books` `data-books-list`、`/publishers` `data-publishers-list`、`/persons` `section.panel.roster__panel`、`/my/drive` 清單 panel。

**`/` 無 panel（照登事實、不作義務、不判負）** ＝ `SquareView.vue` 內 `panel` 字面命中 **0**、全檔唯一 `<section>` 無類名 ⇒ 該頁照讀數表讀，**不得判「缺 panel」為缺陷**。

### 8. 縱向節奏 24px（§3.117.8）

h1（或頁首塊）→ 下一可見塊 **24px ＝ `var(--s-5)`**（真源 `tokens.css` `--s-5: 24px`），**由令牌承載、不得硬編碼 `24px` 字面**。五頁逐頁 ＝ `/` 24px、`/books` 24px、`/persons` 24px（h1 → panel）、`/publishers` 24px（＋ PageStats 例外 E-1）、`/my/drive` 24px（h1 行底邊 → 首個 panel）。

### 9. 權限空態卡形態（§3.117.9）

`/books` 與 `/publishers` 為 **`section.panel`**（非裸 `p.notice`）；`.panel__head h2` 逐字 `需掌書記使權限`（源碼 `需{{ ADMIN_LABEL }}權限`、單點派生）、`.panel__body p` 保留原文；鉤 `data-books-denied` / `data-publishers-denied` 各恰 1；零新令牌；門外零請求、門內清單 DOM 0。**沿 §3.116.7 逐字不改**。

### 10. 篩選條在 panel 內、不黏頂（§3.117.10）

- **不黏頂（五頁）**：篩選 / 控制條容器一律不得 `position: sticky`；`/persons` 的 `.roster__bar` 移入 panel 並退 sticky，**連帶修** ＝ `--roster-bar-h` 變量退場（組頭 `top` / `scroll-margin-top` 不再引用）、`SPY_OFFSET` **128 → 64**、bar 下邊框退場。
- **在 panel 內** ＝ `data-books-filter` ∈ `data-books-list` panel、`data-publishers-filter` ∈ `data-publishers-list` panel、`.roster__bar` ∈ `roster__panel`。
- **`/` 照登不判負**（該頁無 panel；「不黏頂」仍適用、該檔 `position: sticky` 零命中）。
- **不在判面** ＝ `/persons` 的**組頭**與 **A–Z 索引條** `.roster__rail` 仍 sticky（分組導航 / 索引、**不是篩選條**）。

### 例外三條（§3.117.11，硬）

- **E-1** ＝ `/publishers` 的 `PageStats`（`data-page-stats="publisher"`）**仍在頁首塊獨占一行（§3.110.3）**，不因「內容在 panel 內」被搬走；h1 → PageStats 24px、頁首塊 → 下塊 24px；取值面仍恰一值 `publisher`。
- **E-2** ＝ `/persons` 的 **A–Z 索引在 panel 內**（`.roster__rail`、`data-roster-index`，只列有人的字母含末尾 `#`、搜索態整個不渲染）；其 sticky 不判本節負。
- **E-3** ＝ 四個 `h2` 屬分區 / 內容標題、**保留**：`新增印譜`、`新增出版社`、`新增資料夾`、`資料夾名`（＋權限空態卡 `h2` 與 `編輯出版社`）。

**例外恰此三條、不得外擴；新增例外必須升版。**

### 實測讀數集（照登派單方 brief；只作輸入登記、不作驗收結論）

| 頁 | h1 | h1 行右端 | 說明段 | 清單類 h2 | 計數落點 | h1→下塊 |
| --- | --- | --- | --- | --- | --- | --- |
| `/` | 璽印匯類 | `.square__head-actions`（上傳印章·清除本機資料，門控） | 無 | — | 篩選區底部「共 N 枚」 | 24px |
| `/books` | 印譜匯觀 | `.books__head-actions`（新增印譜，門控） | 無 | 刪「印譜清單」 | 分頁器 `pageRangeText` | 24px |
| `/persons` | 印家匯徵 | `.roster__head-actions`（提交印人提案，無門） | 無（含副標題） | — | panel 條「共 N 位·命中 M 位」 | 24px |
| `/publishers` | 梓行匯溯 | `.publishers__head-actions`（新增出版社，門控） | 無 | 刪「出版社清單」 | 篩選行右端「共 N 家」 | 24px（PageStats 在 h1 下同塊獨占一行） |
| `/my/drive` | 我的雲盤 | `.drive__head-actions`（新增資料夾，無門） | 無 | 刪「我的資料夾」 | panel body 首行「共 N 個資料夾（矩陣…）」 | 24px |

鉤子面（照登 brief）：`data-drive-*` 改前 ↔ 改後 **48 → 48、差集空**；`data-roster-total` 綁定仍恰 1 處（宿主改 panel 條）；`data-person-proposal-entry="persons-index"` / `data-action="person-proposal-open"` 逐字保留。**本册判据取「逐名零增減」、不取「出現次數」**（次數隨掃描 pattern 漂移）。

## 三、落位清單（本件已並入主件的逐處位置）

| # | 落位 | 形態 |
| --- | --- | --- |
| 1 | 表頭版本摘要行 | 新增 `**v1.152**（2026-12-01｜Jing｜…）` 一行，置於 `**v1.151**` 行之前 |
| 2 | §1.4 追溯码 | 新增「追溯码（v1.152 追加｜上句原文逐字保留、未改）」一行，置於 v1.151 追加之後 |
| 3 | §3.116.4 | **追加注（v1.152）**：`/persons` 變體 B 推翻「提案鈕留 `.roster__bar`」例外（原文逐字保留），置於 §3.116.5 標題之前 |
| 4 | §3.116 尾部 | **追加注（v1.152）**：四頁 → 五頁擴面、五處受影響原文逐字指認、`我的資料夾` 退場、計數換宿主（原文逐字保留），置於 §3.116.9 末行之後 |
| 5 | §3.117 | **新增 `### 3.117`（含 §3.117.0 〜 §3.117.12，13 個小節）**，置於「§3.116 尾部追加注（v1.152）」之後、§3.97 之前 |
| 6 | §10.98（`AC-771`） | **行下注（v1.152 追加）**：計數位宿主已換 + 判据改判「綁定恰 1 處 且 值 == 輪播印人數」（行內文字一字未改） |
| 7 | §10.131（`AC-1054` / `AC-1058`） | **兩處行下注（v1.152 追加）**：`AC-1054`「保留面」被取代、`AC-1058`「例外」被推翻（兩行行內文字一字未改） |
| 8 | §10.132 | **新增判据節，`AC-1059` 〜 `AC-1065`（共 7 條，各帶變異負對照）** ＋ 表下注 ＋ §10 計數留痕，置於 §10.131 計數留痕之後、登記紀律之前 |
| 9 | §10.7 | **留痕（v1.152 更新）**一行 |
| 10 | §12 变更记录 | 新增 v1.152 版本列（四欄 ＝ 版本 / 日期 / 摘要 / 修訂人）一行，置於 `**v1.151**` 行之前 |
| 11 | 页脚 | 新增「頁腳留痕（v1.152 追加 …）」一行，置於 v1.151 留痕之後 |

> **六處版本同步（硬）** ＝ 上表 **1（表頭「最近修订」＝版本摘要行）／ 2 ／ 8（§10.132 表下注＋計數留痕）／ 9 ／ 10 ／ 11**。上表 3 〜 7 為**正文追加注 / 行下注**，不屬版本同步面。

## 四、与既有条款的关系（只加追加注、不改原文）

- **§3.116.4**（`/persons` 例外）：**新增追加注（v1.152）** 收口；全節原文逐字保留、自 v1.152 起按 §3.117 讀。
- **§3.116 尾部**：**新增追加注（v1.152）** 收口四頁域、`保留面` 句、`我的資料夾`、`data-roster-count` 落點、四頁節奏、鉤子面；§3.116.6 / §3.116.7 / §3.116.9 逐字仍有效。
- **`AC-771` / §3.91.6**：行內文字**一字未改**；計數位宿主與判据由 `AC-771` 行下注（v1.152 追加）收口（水合佔位 `—`、DOM 零「0 位」逐字不變）。
- **`AC-1054`**：行內文字**一字未改**；「保留面」句由行下注（v1.152 追加）取代，五段歸零與 scope `src/**` 逐字不變，第五段（`/my/drive`）納入 `AC-1060`。
- **`AC-1058`**：行內文字**一字未改**；落位斷言由行下注（v1.152 追加）取代，兩鉤逐字與「例外不外擴」逐字不變。
- **`AC-1053` / `AC-1055` / `AC-1056` / `AC-1057`**：**四頁面判据逐字仍然有效**，§10.132 只把判面擴到五頁。
- **`AC-991` / `AC-995` / `AC-996` / `AC-997` / `AC-723`**：數值與位置口徑**逐字不變**。
- 其餘 §3.1 〜 §3.116、§10.1 〜 §10.131：**原文逐字未改、零刪、零改編號**（`git diff` 刪除行 ＝ 0）。

## 五、计数同步清单（改前 → 改後，本包就地實測）

| 計數面 | 改前（`v1.151`） | 改後（`v1.152`） |
| --- | --- | --- |
| §10 判据總數 | 1058（`AC-01` 〜 `AC-1058`） | **1065**（`AC-01` 〜 `AC-1065`） |
| 判据行 `grep -cE '^\| \*\*AC-'` | 1082 | **1089** |
| §10 小節 `grep -c '^### 10\.'` | 131 | **132** |
| §3 小節 `grep -c '^### 3\.'` | 115 | **116** |
| §4 小節 | 6 | 6（不變） |
| §3.117 小節 `grep -c '^#### 3\.117\.'` | 0 | **13**（§3.117.0 〜 §3.117.12） |
| W 行 / 有效待裁 | 96 / 71 | 96 / 71（本版不開不閉） |
| `ADMIN_OPS` / `PUBLIC_OPS` / `PUBLIC_WRITE_OPS` | 56 / 9 / 1 | 不變（**本包現取**：56 / 9 / 1） |
| 集合 / §8.1 路由 / `reason` | 32 / 11 / 13 | 不變（沿 v1.151 登記、本版零改） |
| `[data-admin-action]` | 12 値 · 11 類 | 不變（**本包現取 12 値**；本版零新增鉤子值） |
| `MARKABLE_FIELDS` / `BOOK_ROW_KEYS` | 7 / 12 | 不變 |
| 主件 `git diff`（`docs/xiai.spec.md`） | — | **159 增 / 0 刪**（純追加） |

**落位前零命中複核** ＝ `v1.152` / `AC-1059` / `AC-1065` / `§10.132` / `§3.117` 於改前 `grep -c` 皆 0。

**既有跳號（沿 v1.151 既有事實、非本版引入）** ＝ 判据行內 `AC-219` 無對應列（改前快照同值），本版不補、不重編。

**紀律** ＝ 只增不删、零刪 AC、零改既有 AC 編號與行內文字（`AC-01` 〜 `AC-1058` 一字未改）、零放寬任何既有閾值、只寫 `docs/**`、不寫「已實現 / 已部署 / 已上線 / 已驗收」。
