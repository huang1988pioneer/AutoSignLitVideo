# CronLitVideo

[English](./README.md) | 中文

以 Playwright 與 GitHub Actions 實作的 LitMedia 每日簽到助手。

## 運作方式

1. 在本機互動登入，並為每個帳號保存 Playwright storage state。
2. 將每個 storage state 存成對應編號的 GitHub Secret。
3. GitHub Actions 每天為已設定的帳號開啟 LitMedia，並在可簽到時點擊每日簽到。
4. （可選）簽到成功後把續期過的 session 回寫到對應 Secret —— 見[自動續期（Secret 回寫）](#自動續期secret-回寫)。

本工具**不會**繞過 CAPTCHA、真人驗證或帳號風控。若 LitMedia 要求重新登入或完成驗證，請在本機重新保存 storage state，並更新對應 Secret。

## 本機設定

```powershell
npm install
npm run auth
```

若 PowerShell 擋下 `npm.ps1`，請改用 `cmd` 執行相同指令：

```powershell
cmd /c npm install
cmd /c npm run auth
```

`npm run auth` 預設開啟 **Chromium**（建議）。登入 LitMedia、確認帳號已顯示後，回到終端機按 Enter。登入狀態會保存到：

```text
auth/litmedia.storageState.json
```

多帳號時請傳入帳號編號，讓每個登入狀態存成獨立檔案：

```powershell
cmd /c npm run auth -- 1
```

帳號 `1` 會保存到：

```text
auth/account-1.storageState.json
```

> **重要：`--` 後面一定要有空格。**
>
> npm 需要 `--`（後面加空格）才能把帳號編號傳給腳本。
>
> | 指令 | 結果 |
> | --- | --- |
> | `cmd /c npm run auth -- 4` | 正確 → 保存 `auth/account-4.storageState.json` |
> | `cmd /c npm run auth --4` | 錯誤 → 編號**沒有**傳入；會保存成 `auth/litmedia.storageState.json` |
>
> `secret` 也一樣：請用 `cmd /c npm run secret -- 4`，不要寫成 `--4`。
> 成功後終端應顯示 `Saved Playwright storage state to auth/account-N.storageState.json`。若看到 `litmedia.storageState.json`，代表帳號編號沒有傳入。

### 瀏覽器選擇（Chromium 預設；Firefox / Edge 備案）

Playwright 可使用 **Chromium**（預設）、**Firefox** 或 **Microsoft Edge**（備案）。登入與簽到請使用同一瀏覽器。

```powershell
# 預設：Chromium
cmd /c npm run auth -- 1

# 備案：Firefox
cmd /c npm run auth -- 1 --browser firefox
# 或：
cmd /c npm run auth:firefox -- 1

# 備案：Microsoft Edge（本機需已安裝 Edge）
cmd /c npm run auth -- 1 --browser edge
# 或：
cmd /c npm run auth:edge -- 1

# 可選：一次安裝支援的瀏覽器
cmd /c npm run browsers
```

環境變數（登入、簽到、CI 共用）：

```text
LITMEDIA_BROWSER=chromium
# 或
LITMEDIA_BROWSER=firefox
# 或
LITMEDIA_BROWSER=edge
```

本機以 Edge 測試簽到：

```powershell
$env:LITMEDIA_BROWSER="edge"
cmd /c npm run checkin:all
```

在 `LitMediaFlow` 桌面端：「建立登入狀態」頁可選 **Chromium（預設）**、**Firefox（備案）** 或 **Edge（備案）**。在瀏覽器完成登入後，回到 App 按「儲存登入狀態」；按「取消登入」可放棄這一次操作。GitHub Actions 請用倉庫變數 `LITMEDIA_BROWSER` 或手動執行時的 workflow 選項保持一致。

## 本機測試簽到

### 單帳號

預設讀取 `auth/litmedia.storageState.json`：

```powershell
npm run checkin
```

PowerShell 執行原則規避寫法：

```powershell
cmd /c npm run checkin
```

### 多帳號（`checkin:all`）

在本機依序跑所有已設定帳號（隔離方式與 GitHub Actions 相同）。對每個帳號 `N`：

1. 優先使用環境變數 `LITMEDIA_STORAGE_STATE_BASE64_N`
2. 否則使用本機檔案 `auth/account-N.storageState.json`
3. 兩者都沒有則跳過該帳號

```powershell
cmd /c npm run checkin:all
```

若 PowerShell 不擋 npm，也可以：

```powershell
npm run checkin:all
```

本機多帳號可選用的環境變數：

```text
LITMEDIA_ACCOUNT_MIN=1
LITMEDIA_ACCOUNT_MAX=33
LITMEDIA_DELAY_MIN_MS=5000
LITMEDIA_DELAY_MAX_MS=15000
LITMEDIA_URL=https://www.litmedia.ai/tw/app/litvideo/home/
LITMEDIA_FAIL_ON_ACCOUNT_ERROR=false
LITMEDIA_BROWSER=chromium
HEADLESS=true
```

範例：只跑帳號 1–5，並顯示瀏覽器視窗：

```powershell
$env:LITMEDIA_ACCOUNT_MIN="1"
$env:LITMEDIA_ACCOUNT_MAX="5"
$env:HEADLESS="false"
cmd /c npm run checkin:all
```

執行摘要會寫到 `test-results/checkin-summary.md`。

### 連續簽到天數紀錄

每次簽到成功或已簽過時，會從 LitMedia API 的 `continue_day` 讀取**連續簽到天數**，並寫入：

| 檔案 | 說明 |
| --- | --- |
| `test-results/checkin-result-N.json` | 單一帳號結果（含 `streakDays`） |
| `test-results/streaks.json` | 全部帳號連續天數彙總（本機 `checkin:all` 或 CI summarize） |
| `test-results/streaks.md` | 同上，Markdown 表格 |

日誌中也會輸出桌面端可解析的格式，例如：

```text
- #6 samafengtu: checked_in reward=+10 streak=4 points=2291 next=2026-11-30
- #4 fengwithting0831: checked_in reward=coupon:10% streak=5 points=895 next=2026-12-01
```

`reward=` 是當日簽到獎勵（點數為 `+N`，折價券為 `coupon:N%`）；`points=` 是網站右上角的使用者剩餘點數；`next=` 是該帳號下次簽到日（折價券為隔月 1 號）。

GitHub Actions 每次排程結束後會上傳 artifact `litmedia-streaks-<run_id>`（含 `streaks.json` / `streaks.md`）。

## GitHub Actions 設定

`LitMediaFlow` 可以從發布後的輸出目錄啟動，因此目前工作目錄不必是 Git
repository。預設使用 `huang1988pioneer/AutoSignLitVideo`；若要使用 fork，
請在啟動桌面程式前設定 `LITMEDIA_GITHUB_REPOSITORY` 為
`owner/repository`。

GitHub Actions 單一 Secret 上限是 **48 KB**。原始 storage state 往往就有 40–50 KB（含第三方追蹤 cookie 與 LitMedia 自己的 `localStorage`），再轉成純 base64 會膨脹約 33%，因此 GitHub 會回 `422 Value is too large`。本專案產生的 Secret 值一律先 **gzip 壓縮再 base64 編碼**（約 12–16 KB）。工作流程腳本同時支援 gzip+base64 與舊版純 base64，既有 Secret 可繼續使用直到下次覆寫。

使用輔助指令：驗證 JSON 並自動複製 GitHub Secret 值（gzip+base64）：

```powershell
cmd /c npm run secret -- 1
```

編號會同時對應本機檔案與 Secret 名稱。例如 `1` 讀取 `auth/account-1.storageState.json`，並複製 `LITMEDIA_STORAGE_STATE_BASE64_1` 的值；`33` 則對應 `auth/account-33.storageState.json` 與 `LITMEDIA_STORAGE_STATE_BASE64_33`。

<details>
<summary>手動 PowerShell 等價寫法（gzip+base64）</summary>

```powershell
$raw = [IO.File]::ReadAllBytes("auth/account-1.storageState.json")
$ms = New-Object IO.MemoryStream
$gz = New-Object IO.Compression.GZipStream($ms, [IO.Compression.CompressionLevel]::Optimal, $true)
$gz.Write($raw, 0, $raw.Length); $gz.Dispose()
[Convert]::ToBase64String($ms.ToArray()) | Set-Clipboard
```

</details>

請為參與每日簽到的帳號（1～22、33）建立對應的倉庫 Secret。

```text
LITMEDIA_STORAGE_STATE_BASE64_1
LITMEDIA_STORAGE_STATE_BASE64_2
...
LITMEDIA_STORAGE_STATE_BASE64_22
LITMEDIA_STORAGE_STATE_BASE64_33
```

將每個帳號複製出的 base64 值貼到對應 Secret。

多帳號請重複：

1. 執行 `cmd /c npm run auth -- <帳號編號>`。
2. 以該 LitMedia 帳號登入。
3. 執行 `cmd /c npm run secret -- <帳號編號>`。
4. 存成 `LITMEDIA_STORAGE_STATE_BASE64_<帳號編號>`。

範例：

```powershell
cmd /c npm run auth -- 1
cmd /c npm run secret -- 1

cmd /c npm run auth -- 2
cmd /c npm run secret -- 2
```

可選倉庫變數：

```text
LITMEDIA_URL=https://www.litmedia.ai/tw/app/litvideo/home/
LITMEDIA_BROWSER=chromium
```

若登入狀態是用 Firefox / Edge 保存的，請設 `LITMEDIA_BROWSER=firefox` 或 `LITMEDIA_BROWSER=edge`。手動執行 workflow 時也可在輸入項選擇 `chromium`、`firefox` 或 `edge`。

### 自動續期（Secret 回寫）

本專案沒有 OAuth refresh token —— 登入狀態是 Playwright storage state。但
workflow 可以做「滾動更新」：簽到成功後，把瀏覽器當下（已被伺服器續期過）的
cookies 回寫到 `LITMEDIA_STORAGE_STATE_BASE64_N`，讓會滑動延期的 session 不必
再手動重登。

此功能**預設關閉**。要啟用，請新增一個 Secret：

```text
LITMEDIA_SECRETS_TOKEN
```

必須是能寫入 Secret 的 personal access token：

- Fine-grained PAT：對本倉庫的 **Secrets: Read and write**（外加 **Metadata: Read**）。
- Classic PAT：`repo` scope。

內建的 `GITHUB_TOKEN` 無法寫入 Secret；沒設這顆 token 時，該步驟只會印出略過訊息，不動原本的 Secret。

回寫的判斷規則：

| 情況 | 結果 |
| --- | --- |
| 簽到成功（`checked_in` / `already_done`） | 以續期後的 session 更新 Secret |
| 簽到失敗或登入過期 | 該步驟不會執行；原 Secret 完全不動 |
| cookies 沒變且到期時間只延長 < 1 小時 | 不寫入（避免無謂的 Secret 更新） |
| 回寫來源為空、沒有 cookie、或全部已過期 | 拒絕寫入並發出警告 |

門檻可用 `LITMEDIA_REFRESH_MIN_GAIN_SECONDS` 調整（預設 `3600` 秒）。該步驟是
`continue-on-error`，回寫失敗不會讓簽到 job 失敗。

本機也能執行同一套回寫，會就地更新 `auth/account-N.storageState.json`：

```powershell
cmd /c npm run checkin
cmd /c npm run secret:refresh -- 1 --dry-run
cmd /c npm run secret:refresh -- 1
```

注意：只有在 LitMedia 採用滑動過期時才有效。若 cookie 是固定期限，或帳號觸發
CAPTCHA／裝置驗證，回寫就只會是 no-op，仍需重跑 `npm run auth` 並更新 Secret。

### 每日自動執行時段（三個台北時段）

GitHub Actions 每天在下列台北時間時段自動執行（也可透過 **Run workflow** 手動啟動）：

| 時段 | 執行方式 |
| --- | --- |
| 05:00–06:00 | 整點觸發後，隨機等待 0–59 分鐘再開始 |
| 13:00–14:00 | 整點觸發後，隨機等待 0–59 分鐘再開始 |
| 21:00–22:00 | 整點觸發後，隨機等待 0–59 分鐘再開始 |

（cron 為 UTC `0 21 * * *`、`0 5 * * *`、`0 13 * * *`；05:00 台北時段對應前一個 UTC 日期。）

### 折價券獎勵跳到隔月 1 號

LitMedia 在 `get-web-sign-list`（`current_rewards_data[].type`）與 `web-checkin`（`data.type`）以 `type` 標示每日獎勵：`1` 為點數，`2` 為折價券（含第 7 天禮物盒，附 `discount_rate`／`discount_type`）。

- **點數獎勵**：維持每日簽到節奏（下次簽到為隔天，台北時間）。
- **折價券獎勵**：該帳號下次簽到跳到**隔月 1 號**（台北時間），本月剩餘的排程時段都會略過此帳號。

`streaks.json` 每個帳號會記錄 `rewardType`、`discountRate`、`nextCheckinDate`（YYYY-MM-DD）。排程執行前，`scripts/checkin-gate.mjs` 會讀取 `results` 分支上已發布的 `streaks.json`，若今天（台北時間）早於該帳號的 `nextCheckinDate` 就略過；被略過的帳號會在摘要中保留該日期。手動 **Run workflow** 不受此限制，可隨時強制簽到。

### 每日簽到帳號

排程或手動啟動工作流程時，都會為**帳號 1～22 和 33** 建立共 **23 個簽到任務**。帳號 1 的啟動延遲為零，之後每個任務的預定啟動時間比前一個晚 5～15 秒，帳號 33 接在 22 之後。各任務可重疊執行，分別使用自己的登入狀態，缺少對應 Secret 的帳號會跳過簽到。

本機 `checkin:all` 仍是**前一個跑完再跑下一個**，並在帳號之間預設隨機等待 `5` 到 `15` 秒（可用環境變數／倉庫變數覆蓋）：

```text
LITMEDIA_DELAY_MIN_MS=5000
LITMEDIA_DELAY_MAX_MS=15000
```

## 疑難排除

- **auth 後沒有 `auth/account-N.storageState.json`：** 多半是執行了 `npm run auth --N`（`--` 後沒空格）。請改用 `cmd /c npm run auth -- N`，並確認日誌顯示的是 `auth/account-N.storageState.json`，而不是 `auth/litmedia.storageState.json`。
- 若 Action 提示找不到 storage state，請確認 GitHub Secrets 中有對應編號，例如 `LITMEDIA_STORAGE_STATE_BASE64_7`。
- 若 Chromium 登入或簽到異常，可改用備案瀏覽器（`--browser firefox` / `--browser edge`，或 `LITMEDIA_BROWSER=firefox|edge`），重新保存登入狀態，並在 CI 使用相同瀏覽器。
- Edge 透過 Playwright channel `msedge` 使用本機 Microsoft Edge（`npx playwright install msedge`）。
- 若登入過期，請重新執行 `npm run auth`（多帳號用 `-- N`），再產生 base64 並更新 Secret。
- 若續期步驟出現 `gh secret set ... failed`，代表 `LITMEDIA_SECRETS_TOKEN` 缺少 **Secrets: Read and write** 權限或已過期。簽到本身不受影響，只是自動續期會停用。
- 若頁面版面變更，請查看失敗 workflow 上傳的 `litmedia-checkin-failure` 截圖 artifact。
