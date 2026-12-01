# 增量件：四頁統一「單一標題層級 ＋ 動作歸位（含 `/persons` 例外）＋ 計數文本落位 ＋ 權限空態卡 ＋ 24px 縱向節奏」→ **v1.151**

- **目標版本**：`v1.150` → **`v1.151`**（現盤升版前基線 ＝ `v1.150` / `120339f` / 最大號 `AC-1052`）
- **新增判据**：**`AC-1053` 〜 `AC-1058`，共 6 條**，落位 **§10.131**
- **新增正文節**：**§3.116**（含 §3.116.0 〜 §3.116.9）
- **角色與寫集**：Jing（規範）｜**只改 `docs/**`**；未碰 `src/**` / `cloudfunctions/**` / `server/**` / `scripts/**` / `package.json`；未連庫、未跑構建、未做任何 git 寫操作
- **第 0 步快照**：`docs/versions/xiai.spec.v1.150.md`（`cp -p` ＋ `cmp` 逐字節一致，md5 `1c65f4a21bf3de9ff4729335e46d44b5` ＝ `git show HEAD:docs/xiai.spec.md` 同值、`wc -l` ＝ 15,264 行 / 7,296,696 B）
- **狀態**：**本增量件已由本包並入主件 `docs/xiai.spec.md`**（並入位置逐項見下「落位清單」）；本件留作派單對照與追溯。

---

## 一、輸入（照登、不改義）

口徑名 ＝ **「單一標題層級 ＋ 動作歸位 ＋ 權限空態卡」**；四頁 ＝ `/`、`/books`、`/persons`、`/publishers`。

實作與推送歸派單方（commit `67c7387` / `c3e7eec` / `eb519c4`）。**本件只寫規範 / 口徑 / 判据；不寫「已實現 / 已部署 / 已上線 / 已驗收」。**

## 二、口徑正文（九組，逐條）

### 1. 說明文案全刪（四段逐字追溯；歸零判据一律 scope `src/**`）

> **本册保留這四段僅作追溯** —— 因此一切「grep 歸零」判据**只 scope `src/**`**，**不得**拿 `docs/**` 的命中判負。

| # | 頁 | 刪前原文（照 `git show 120339f:src/views/<file>`） |
| --- | --- | --- |
| ① | `/` | `<p>歷代印章與印面彙集於此，可按朝代、印面內容、印面風格與大類篩選，亦可查看印面詳情。</p>` |
| ② | `/books` | `<p>印譜（book）資料與影像歸屬關係目前僅{{ ADMIN_LABEL }}可見：一本印譜含書名、作者（印人庫引用）、ISBN、CIP 與首次出版年；一張影像至多歸一本印譜。點卡片開啟詳情，即場改資料、掛圖、選封面。</p>`（上屏渲染「僅**掌書記使**可見」） |
| ③ | `/publishers` | `<p>出版社（publisher）規範行：一家出版機構 / 印社 / 書肆一行，以 `` `PB` `` + 9 位碼為同一性（join 只認 id 不認名字）。社團與出版法人**分列不合并**；ISBN 反查只認出版法人的號段。</p>` |
| ④ | `/persons` | 副標題中 `收錄 … 位印人` 之後的 `<span class="roster__dot">·</span>依姓氏拼音 A–Z 編次<span class="roster__dot">·</span>字 · 號 · 齋號可檢索` 整段 ＋ eyebrow 整條 `<p class="roster__eyebrow">印人 · 名錄</p>` |

**保留面（硬）**：`/persons` 的「收錄 `<b data-roster-total>`N`</b>` 位印人」一字不動（`AC-771` / §3.91.6 口徑不變）。
**邊界（硬）**：`src/views/PersonDetailView.vue` 的 `person__eyebrow`「印人 · 名錄」屬**詳情頁**、不在判面；`src/data/storage.js` 註釋中的「出版社（publisher）規範行的本機鏡像」屬**代碼註釋、非上屏文案**，兩者**均不得據以判負**。

### 2. 單一標題層級（四頁恰一 h1）

四頁主內容頁級標題**恰一個 h1**，字面逐字 ＝ `璽印匯類`（`/`）／`印譜匯觀`（`/books`）／`印家匯徵`（`/persons`）／`梓行匯溯`（`/publishers`）。
`/books` 與 `/publishers` 的**列表區 `h2` 退場**：`印譜清單` / `出版社清單` **不再作為標題出現**。
仍存在的 `h2` 恰為兩類、**不屬列表標題**：① 權限空態卡 `.panel__head h2`（組 6）；② 建立 / 編輯表單對話框標題（`新增印譜` / `新增出版社` / `編輯出版社`）。

### 3. 動作歸位（三頁 h1 行右端）

動作組容器逐字類名 ＝ `.books__head-actions` / `.square__head-actions` / `.publishers__head-actions`；組內樣式逐字相同 ＝ `display: flex; align-items: center; gap: var(--s-3); margin-left: auto;`（**零新增令牌**）。

| 頁 | 容器內成員（逐字鉤） | 門 |
| --- | --- | --- |
| `/` | `[data-admin-action="upload-seal"]`【上傳印章】、`[data-action="local-db-clear"]`【清除本機資料】 | `v-if="canUploadSeal"` / `v-if="canClearLocal"` |
| `/books` | `[data-action="book-create-open"]`【新增印譜】、`span.books__gate[data-books-gate="admin"]`（chip、**恆渲染**） | `v-if="canManage"` |
| `/publishers` | `[data-publishers-create]`【新增出版社】、`span.publishers__gate[data-publishers-gate="admin"]`（chip、**恆渲染**） | `v-if="canManage"` |

- **游態 / 無權態動作鈕 DOM 計數 ＝ 0**（`v-if` 不渲染；**不得**用 `display:none` / `visibility:hidden` / `disabled` 冒充）。
- **與篩選行分離**：h1 行只放動作與 gate chip；**篩選行只留查詢類控件**。
- **DOM 序（硬）**：動作組是 `h1` 的**後繼兄弟**（同一直接父塊內、緊隨 `h1`）；`margin-left: auto` 使其落該行右端；`gap` 計算值 `12px`。

### 4. `/persons` 例外（有意的例外、不是遺漏）

【提交印人提案】（`data-action="person-proposal-open"` ＋ `data-person-proposal-entry="persons-index"`）**仍留在黏頂控制條 `.roster__bar`**。
**為何例外** ＝ `.roster__bar` 是 `position: sticky` 結構、頁首三段（h1 / 收錄行 / 控制條）各自獨立成塊；上移到 h1 行會破壞黏頂條的常駐可达性（長列表翻查時入口隨頁首捲出視口），且與 §3.91「`/persons` 頁面常駐」入口口徑相抵 ⇒ **以結構所限為由保留原位**。
**例外不外擴** ＝ 只適用這一顆鈕；其餘三頁動作仍須歸位；`.roster__bar` 內的搜索框 / 朝代下拉 / 計數不移到 h1 行。

### 5. 計數文本落位（字面不動）

- `/books`：分頁範圍**只在分頁器**（`.books-pager__range`）；原 panel head 的重複展示已刪（`data-books-list` 的 `section.panel` 無 `.panel__head`）。
- `/publishers`：「共 N 家」在**篩選行右端**（`.publishers-filter__count`、字面 `共 {{ totalLabel }} 家`）；表格無分頁器 ⇒ 那是唯一落點；**數值仍全庫行數**（§3.110.9 / `AC-995` 不變，不得取 `visible.length`）。
- `/`：「共 N 枚」**仍在篩選區底部**（`data-square-keyword` / `data-square-loaded` 兩處字面與取數不變，一律服務端 `total`，§3.81.7 / `AC-723` 不變）。
- `/persons`：`data-roster-count` 仍在 `.roster__bar`（本版不動）。

### 6. 載入 / 空態 / 錯誤態（`/books` 為正本、`/publishers` 同理）

- `.books__status`（逐字類名）**僅 `booksState === 'loading'` 渲染**（`正在讀取…`），非 loading 不渲染、不佔位。
- **錯誤條（`booksMessage` / `data-books-feedback="list"`）存在時不渲染空態**（互斥、不疊加）。
- **空態文案逐字 `印譜尚未就緒。`**；既有兩條空態字面（`尚無印譜資料：…` / `目前篩選條件沒有符合的印譜；…`）一字不改。
- `/publishers` 同理：`共 N 家` 與表格空態（`data-publishers-empty`）同落點、同互斥；**不得以 `0` 冒充全庫行數**。

### 7. 權限空態卡（`/books` ＋ `/publishers`）

訪客 / 無權提示由**裸 `p.notice`** 改為 **`section.panel`**（鉤 `data-books-denied` / `data-publishers-denied` 仍在）：
`.panel__head` ＋ `h2`，**標題字面逐字 `需掌書記使權限`**（源碼形態 `需{{ ADMIN_LABEL }}權限`、`ADMIN_LABEL` 單點派生 §3.109.4）；`.panel__body` ＋ `p`，**保留原文**（`denialMessage` 逐字不動）。
**復用既有 panel 外觀、零新令牌**；**門外零請求 / 零讀取**（§3.110.7「不得先取後藏」逐字有效）、門內清單 DOM 0。

### 8. 縱向節奏 24px ＝ `var(--s-5)`（四頁）

四頁 h1（或 h1 所在頁首塊）到**下一可見塊**實測 **24px ＝ `var(--s-5)`**（`tokens.css` `--s-5: 24px`）：
① `/` ＝ `.page-head`（`margin-bottom: var(--s-5)`）→ 下一可見塊 24px；② `/books` 同 ①；③ `/publishers` ＝ **h1 → PageStats 24px**（`.publishers__stats { flex: 1 0 100%; margin-top: var(--s-3) }` ＋ 行距 `--s-3` ＝ 12+12）**且**頁首塊 → 下一塊 24px；④ `/persons` 頁首三段 **h1 / 收錄行 / 控制條各 24px**（`.roster__sub { margin: var(--s-5) 0 0 }` ＋ `.roster__head { margin-bottom: var(--s-5) }`）。

### 9. 鉤子零丟失（逐名；不立「類數」計數面）

`data-page-stats="publisher"`、`data-publishers-gate/-denied/-create/-list/-filter/-table`、`data-roster-total/-bar/-search/-count/-empty`、`data-books-*`（逐名 ＝ `denied` / `empty` / `error` / `feedback` / `filter` / `gate` / `grid` / `grid-empty-slot` / `list` / `pager`）、`data-admin-action="upload-seal"`、`data-action="local-db-clear"`、`data-local-orphan`、`data-admin-feedback`、`data-download-report`、`data-action="book-create-open"`、`data-person-proposal-entry="persons-index"` —— **改前 `120339f` ↔ 改後 `eb519c4` 逐名 `grep -o` 相同、零增減**（本包只讀復核，時點 2026-12-01（CST））。

### 實測讀數（照登派單方 brief ⑨；只作輸入登記、不作驗收結論）

`/publishers` h1 行序 ＝ `[H1, .publishers__head-actions（新增出版社 → 僅掌書記使）, .publishers__stats]`；游態 create DOM ＝ 0；四頁 `scrollWidth == clientWidth`（無橫向溢出）；`/persons` 收錄 575 位。

## 三、落位清單（本件已並入主件的逐處位置）

| # | 落位 | 形態 |
| --- | --- | --- |
| 1 | 表頭「最近修订」块 | 新增 `**v1.151**（2026-12-01｜Jing｜…）` 一行，置於 `**v1.150**` 行之前 |
| 2 | §1.4 追溯码 | 新增「追溯码（v1.151 追加｜上句原文逐字保留、未改）」一行，置於 v1.150 追加之後 |
| 3 | §3.116 | **新增 `### 3.116`（含 §3.116.0 〜 §3.116.9）**，置於 §3.115 末行之後、§3.97 之前 |
| 4 | §3.110 | **追加注（v1.151）**：「說明段」退場後的讀法收口（原文逐字保留） |
| 5 | §3.112 | **追加注（v1.151）**：站頭輪播與四頁標題行「兩塊分立、互不判负」（原文逐字保留） |
| 6 | §10.123 | **表下注（v1.151 追加）**：`AC-991`「標題 ＋ 說明文字之下」讀法收口（行內文字一字未改） |
| 7 | §10.131 | **新增判据節，`AC-1053` 〜 `AC-1058`（共 6 條，各帶變異負對照）** ＋ 表下注 ＋ §10 計數留痕 |
| 8 | §10.7 | **留痕（v1.151 更新）**一行 |
| 9 | §12 变更记录 | 新增 `**v1.151** | 2026-12-01 | …` 一行，置於 `**v1.150**` 行之前 |
| 10 | 页脚 | 新增「頁腳留痕（v1.151 追加 …）」一行，置於 v1.150 留痕之後 |

> **六處版本同步（硬）** ＝ 上表 1 ／ 2 ／ 7（§10.131 表下注＋計數留痕）／ 8 ／ 9 ／ 10。

## 四、与既有条款的关系（只加追加注、不改原文）

- **§3.110**（統計行位置）：`「標題 ＋ 說明文字」之下` 與 `逐頁頭部塊「說明段之下」` **原文逐字保留**，自 v1.151 起改讀為 §3.110 追加注（v1.151）②。
- **§3.112**（頁頭輪播與標題行關係）：**新增追加注（v1.151）** 明寫兩塊分立；§3.112.2 落位、斷點 720、項數 4·3·2、TTL 等**逐字不變**。
- **`AC-991`**（§10.123）：行內文字**一字未改**，讀法由 §10.123 表下注（v1.151 追加）同步。
- **`AC-771` / §3.91.6**（`/persons` 水合期與 `data-roster-total`）：**一字不動**。
- 其餘 §3.1 〜 §3.115、§10.1 〜 §10.130：**原文逐字未改、零刪、零改編號**。

## 五、计数同步清单（改前 → 改後，本包就地實測）

| 計數面 | 改前（`v1.150`） | 改後（`v1.151`） |
| --- | --- | --- |
| §10 判据總數 | 1052（`AC-01` 〜 `AC-1052`） | **1058**（`AC-01` 〜 `AC-1058`） |
| 判据行 `grep -cE '^\| \*\*AC-'` | 1076 | **1082** |
| §10 小節 `grep -c '^### 10\.'` | 130 | **131** |
| §3 小節 `grep -c '^### 3\.'` | 114 | **115** |
| §4 小節 | 6 | 6（不變） |
| W 行 / 有效待裁 | 96 / 71 | 96 / 71（本版不開不閉） |
| `ADMIN_OPS` / `PUBLIC_OPS` / `PUBLIC_WRITE_OPS` | 56 / 9 / 1 | 不變 |
| 集合 / §8.1 路由 / `reason` | 32 / 11 / 13 | 不變 |
| `[data-admin-action]` | 12 値 · 11 類 | 不變（**本版零新增鉤子值**） |
| `MARKABLE_FIELDS` / `BOOK_ROW_KEYS` | 7 / 12 | 不變 |

**紀律** ＝ 只增不删、零刪 AC、零改既有 AC 編號與行內文字（`AC-01` 〜 `AC-1052` 一字未改）、零放寬任何既有閾值、只寫 `docs/**`、不寫「已實現 / 已部署 / 已上線 / 已驗收」。
