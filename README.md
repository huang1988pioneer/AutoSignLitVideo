# CronLitVideo

English | [中文](./README.zh-CN.md)

LitMedia daily check-in helper powered by Playwright and GitHub Actions.

## Desktop helper (Avalonia)

`LitMediaFlow` is a small Windows desktop companion inspired by AutoSignOiiOii. It keeps the existing Playwright workflow intact while making per-account sign-in state easier to prepare:

```powershell
dotnet run --project LitMediaFlow/LitMediaFlow.csproj
```

Choose an account, open the interactive login flow, then copy its Base64 storage state to the matching `LITMEDIA_STORAGE_STATE_BASE64_N` GitHub Secret. Passwords are never stored by the app; OTP, CAPTCHA, and risk checks must still be completed manually.

## How it works

1. Run an interactive login locally and save Playwright storage state for each account.
2. Store each storage state as a numbered GitHub Secret.
3. GitHub Actions opens LitMedia for each configured account every day and clicks the daily check-in button when it is available.
4. Optionally, a successful run writes the renewed session back over its secret — see [Automatic session renewal](#automatic-session-renewal-secret-write-back).

This does not bypass CAPTCHA, human verification, or account risk checks. If LitMedia requires a fresh login or verification challenge, refresh the saved storage state locally and update the secret.

## Local setup

```powershell
npm install
npm run auth
```

If PowerShell blocks `npm.ps1`, run the same commands through `cmd`:

```powershell
cmd /c npm install
cmd /c npm run auth
```

`npm run auth` opens **Chromium** by default (recommended). Log in to LitMedia, make sure your account is visible, then return to the terminal and press Enter. The login state is saved to:

```text
auth/litmedia.storageState.json
```

For numbered multi-account setup, pass the account number so each login state is saved to a separate file:

```powershell
cmd /c npm run auth -- 1
```

That saves account `1` to:

```text
auth/account-1.storageState.json
```

> **Important: put a space after `--`.**
>
> npm needs `--` (with a space after it) to pass the account number into the script.
>
> | Command | Result |
> | --- | --- |
> | `cmd /c npm run auth -- 4` | Correct → saves `auth/account-4.storageState.json` |
> | `cmd /c npm run auth --4` | Wrong → number is **not** passed; saves `auth/litmedia.storageState.json` instead |
>
> The same rule applies to `secret`: use `cmd /c npm run secret -- 4`, not `--4`.
> After a successful auth, the terminal should print `Saved Playwright storage state to auth/account-N.storageState.json`. If you see `litmedia.storageState.json`, the account number was not passed.

### Browser choice (Chromium default; Firefox / Edge fallbacks)

Playwright can use **Chromium** (default), **Firefox**, or **Microsoft Edge** (fallbacks). Use the same browser for login and check-in.

```powershell
# Default: Chromium
cmd /c npm run auth -- 1

# Fallback: Firefox
cmd /c npm run auth -- 1 --browser firefox
# or:
cmd /c npm run auth:firefox -- 1

# Fallback: Microsoft Edge (requires Edge on this machine)
cmd /c npm run auth -- 1 --browser edge
# or:
cmd /c npm run auth:edge -- 1

# Optional: preinstall supported browsers
cmd /c npm run browsers
```

Environment variable (auth + check-in + CI):

```text
LITMEDIA_BROWSER=chromium
# or
LITMEDIA_BROWSER=firefox
# or
LITMEDIA_BROWSER=edge
```

PowerShell example for local Edge check-in:

```powershell
$env:LITMEDIA_BROWSER="edge"
cmd /c npm run checkin:all
```

In `LitMediaFlow`, open **建立登入狀態** and pick **Chromium（預設）**, **Firefox（備案）**, or **Edge（備案）** before starting login. After signing in in the browser, return to the app and click **儲存登入狀態**. **取消登入** discards the current attempt. Keep GitHub Actions on the same browser via repository variable `LITMEDIA_BROWSER` or the manual workflow input.

Test the check-in locally (single account; default file `auth/litmedia.storageState.json`):

```powershell
npm run checkin
```

PowerShell execution policy workaround:

```powershell
cmd /c npm run checkin
```

To run all configured accounts locally in sequence (same isolation model as GitHub Actions), use `checkin:all`. For each account `N` it prefers the env secret `LITMEDIA_STORAGE_STATE_BASE64_N`, otherwise the local file `auth/account-N.storageState.json`. Accounts with neither are skipped.

```powershell
cmd /c npm run checkin:all
```

Or, if PowerShell does not block npm:

```powershell
npm run checkin:all
```

Optional environment variables for local multi-account runs:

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

Example: only accounts 1–5, with a visible browser:

```powershell
$env:LITMEDIA_ACCOUNT_MIN="1"
$env:LITMEDIA_ACCOUNT_MAX="5"
$env:HEADLESS="false"
cmd /c npm run checkin:all
```

A run summary is written to `test-results/checkin-summary.md`.

## GitHub Actions setup

`LitMediaFlow` can be launched from its published output directory, so it does
not require the current working directory to be a Git checkout. It uses
`huang1988pioneer/AutoSignLitVideo` by default. To use a fork, set
`LITMEDIA_GITHUB_REPOSITORY` to an `owner/repository` value before launching the
desktop app.

GitHub Actions caps a single secret at **48 KB**. A raw storage state is easily
40–50 KB (it includes third-party tracking cookies and LitMedia's own
`localStorage`), and plain base64 inflates it by another 33%, which makes
GitHub reject the secret with `422 Value is too large`. Every value produced by
this repo is therefore **gzip-compressed, then base64-encoded** (about 12–16 KB).
The workflow scripts decode both gzip+base64 and legacy plain-base64 secrets,
so existing secrets keep working until they are rewritten.

Copy the GitHub Secret value (gzip+base64) automatically:

```powershell
cmd /c npm run secret -- 1
```

The number maps to both the local storage file and the secret name. For example, `1` reads `auth/account-1.storageState.json` and copies the value for `LITMEDIA_STORAGE_STATE_BASE64_1`; `33` reads `auth/account-33.storageState.json` and copies the value for `LITMEDIA_STORAGE_STATE_BASE64_33`.

<details>
<summary>Manual PowerShell equivalent (gzip+base64)</summary>

```powershell
$raw = [IO.File]::ReadAllBytes("auth/account-1.storageState.json")
$ms = New-Object IO.MemoryStream
$gz = New-Object IO.Compression.GZipStream($ms, [IO.Compression.CompressionLevel]::Optimal, $true)
$gz.Write($raw, 0, $raw.Length); $gz.Dispose()
[Convert]::ToBase64String($ms.ToArray()) | Set-Clipboard
```

</details>

Create a numbered repository secret for each account you use in the daily workflow (1–22 and 33).

```text
LITMEDIA_STORAGE_STATE_BASE64_1
LITMEDIA_STORAGE_STATE_BASE64_2
...
LITMEDIA_STORAGE_STATE_BASE64_22
LITMEDIA_STORAGE_STATE_BASE64_33
```

Paste each account's copied base64 value into its matching secret.

For multiple accounts, repeat this flow:

1. Run `cmd /c npm run auth -- <account-number>`.
2. Log in as the next LitMedia account.
3. Run `cmd /c npm run secret -- <account-number>`.
4. Save it as `LITMEDIA_STORAGE_STATE_BASE64_<account-number>`.

Example:

```powershell
cmd /c npm run auth -- 1
cmd /c npm run secret -- 1

cmd /c npm run auth -- 2
cmd /c npm run secret -- 2
```

Optional repository variables:

```text
LITMEDIA_URL=https://www.litmedia.ai/tw/app/litvideo/home/
LITMEDIA_BROWSER=chromium
```

Set `LITMEDIA_BROWSER=firefox` or `LITMEDIA_BROWSER=edge` if you saved login state with that browser. Manual runs can also pick the browser from the workflow dispatch input (`chromium`, `firefox`, or `edge`).

### Automatic session renewal (secret write-back)

There is no OAuth refresh token here — the login is a Playwright storage state.
What the workflow can do instead is roll that state forward: after a successful
check-in it writes the browser's post-run cookies back over
`LITMEDIA_STORAGE_STATE_BASE64_N`, so a session LitMedia keeps extending never
has to be re-created by hand.

This is **off by default**. To enable it, add one more repository secret:

```text
LITMEDIA_SECRETS_TOKEN
```

It must be a personal access token that can write secrets:

- Fine-grained PAT: repository permission **Secrets: Read and write** (plus **Metadata: Read**) on this repository.
- Classic PAT: `repo` scope.

The built-in `GITHUB_TOKEN` cannot write secrets, so without this token the step
just logs that it is skipping and leaves the secret alone.

What the write-back will and will not do:

| Situation | Result |
| --- | --- |
| Check-in succeeded (`checked_in` / `already_done`) | Secret updated with the renewed session |
| Check-in failed, or login expired | Step never runs; the stored secret is left untouched |
| Cookies unchanged and expiry moved < 1 hour | No write (avoids pointless secret churn) |
| Refreshed state is empty, cookie-less, or fully expired | Refused with a warning |

Tune the write threshold with `LITMEDIA_REFRESH_MIN_GAIN_SECONDS` (default
`3600`). The step is `continue-on-error`, so a failed renewal never fails the
check-in job.

Run the same write-back locally, which refreshes `auth/account-N.storageState.json`
in place after a local check-in:

```powershell
cmd /c npm run checkin
cmd /c npm run secret:refresh -- 1 --dry-run
cmd /c npm run secret:refresh -- 1
```

Caveat: this only helps if LitMedia uses sliding expiry. If its cookies have a
fixed lifetime, or the account hits a CAPTCHA or device check, the write-back
becomes a no-op and you still need `npm run auth` plus a fresh secret.

### Daily schedule (three Taipei windows)

GitHub Actions runs every day in these Asia/Taipei windows (and can also be started manually):

| Window (Taipei) | How it starts |
| --- | --- |
| 05:00–06:00 | Fires on the hour, then waits a random 0–59 minutes |
| 13:00–14:00 | Fires on the hour, then waits a random 0–59 minutes |
| 21:00–22:00 | Fires on the hour, then waits a random 0–59 minutes |

(cron is UTC `0 21 * * *`, `0 5 * * *`, and `0 13 * * *`. The 05:00 Taipei slot falls on the preceding UTC date.)

### Coupon rewards jump to the 1st of next month

LitMedia marks each daily reward with `type` in both `get-web-sign-list` (`current_rewards_data[].type`) and `web-checkin` (`data.type`): `1` is points (點數) and `2` is a coupon (折價券, including the day-7 gift box, with `discount_rate` / `discount_type`).

- **Points reward:** the next check-in stays on the daily schedule (next Taipei day).
- **Coupon reward:** the next check-in for that account jumps to the **1st day of next month** (Asia/Taipei). The rest of the month's scheduled windows skip that account.

Each account row in `streaks.json` records `rewardType`, `discountRate` and `nextCheckinDate` (YYYY-MM-DD). Before a scheduled run, `scripts/checkin-gate.mjs` reads the `streaks.json` published on the `results` branch and skips the account while today (Taipei) is earlier than its `nextCheckinDate`. Skipped accounts keep that date in the summary. Manual **Run workflow** runs bypass the gate, so a check-in can always be forced.

### Daily check-in accounts

Scheduled and manual workflow runs create **23 account jobs** for accounts **1–22 and 33**. Account 1 has no start delay. Each following job is scheduled 5–15 seconds after the previous one, including account 33 after account 22. Jobs can overlap. Each uses its own login state and skips check-in when its numbered secret is missing.

Local `checkin:all` still runs accounts one after another and waits a random `5` to `15` seconds **between** finished runs (override with repository / env variables):

```text
LITMEDIA_DELAY_MIN_MS=5000
LITMEDIA_DELAY_MAX_MS=15000
```

### Streak days (continuous check-in)

Each successful or already-done check-in records LitMedia’s `continue_day` as **streak days**:

| File | Purpose |
| --- | --- |
| `test-results/checkin-result-N.json` | Per-account result including `streakDays` |
| `test-results/streaks.json` | Aggregate registry (local `checkin:all` or CI summarize) |
| `test-results/streaks.md` | Same data as a Markdown table |

Logs also emit a desktop-parsable compact line, for example:

```text
- #6 samafengtu: checked_in reward=+10 streak=4 points=2291 next=2026-11-30
- #4 fengwithting0831: checked_in reward=coupon:10% streak=5 points=895 next=2026-12-01
```

`reward=` is the daily check-in tier (`+N` points, or `coupon:N%` for a 折價券). `points=` is the remaining user-point balance shown in the LitMedia header. `next=` is the next scheduled check-in date for that account (the 1st of next month after a coupon).

Scheduled GitHub Actions runs upload artifact `litmedia-streaks-<run_id>` with the streak registry.

## Troubleshooting

- **Missing `auth/account-N.storageState.json` after auth:** you likely ran `npm run auth --N` (no space). Use `cmd /c npm run auth -- N` with a space after `--`. Check the terminal log: it must say `auth/account-N.storageState.json`, not `auth/litmedia.storageState.json`.
- If the action says the storage state is missing, confirm the matching numbered secret exists in GitHub Secrets, such as `LITMEDIA_STORAGE_STATE_BASE64_7`.
- If login expired, rerun `npm run auth` (with `-- N` for numbered accounts), regenerate the base64 value, and update the secret.
- If the renewal step logs `gh secret set ... failed`, the `LITMEDIA_SECRETS_TOKEN` PAT is missing the **Secrets: Read and write** permission (or has expired). Check-ins keep working; only the automatic renewal is disabled.
- If Chromium login or check-in fails oddly, try a fallback browser (`--browser firefox` / `--browser edge`, or `LITMEDIA_BROWSER=firefox|edge`), re-save the storage state, and use the same browser in CI.
- Edge uses the installed Microsoft Edge via Playwright channel `msedge` (`npx playwright install msedge`).
- If the page layout changes, check the uploaded `litmedia-checkin-failure` screenshot artifact from the failed workflow run.
