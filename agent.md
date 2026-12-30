# 自動提交與推送

本專案的提交目的地是 [huang1988pioneer/AutoSignLitVideo](https://github.com/huang1988pioneer/AutoSignLitVideo)。

1. 任務產生檔案變更時，執行相關檢查。檢查通過後，暫存本次任務的變更，以 `git diff --cached` 核對內容，再建立說明修改目的的提交。
2. 確認 `origin` 的推送網址指向上述儲存庫，自動將提交推送到與目前本機分支同名的遠端分支。
3. 確認遠端分支已包含該提交，並在回覆中附上 GitHub 提交連結。若本次任務沒有檔案變更，直接回報任務結果。

# 桌面應用圖標與打包

`LitMediaFlow` 的桌面版一律以帶圖標的 **`LitMedia Flow.app`** 套件交付，不要只把裸執行檔放在桌面或當成捷徑（裸執行檔在 Finder 只會顯示通用執行檔圖示，等於沒有 App 圖標）。

1. 打包 macOS 版時，`LitMedia Flow.app/Contents` 必須包含 `Info.plist`（`CFBundleIconFile` 為 `AppIcon`、`CFBundleExecutable` 為 `LitMediaFlow`）、`Resources/AppIcon.icns`（由 `LitMediaFlow/Assets/app-icon.png` 以 `sips` + `iconutil` 產生）與 `MacOS/LitMediaFlow`。
2. 打包後執行臨時簽章 `codesign --force --deep --sign - "LitMedia Flow.app"`，並以 `codesign --verify --deep --strict "LitMedia Flow.app"` 確認通過；簽章前先刪除套件內所有 `._*`（AppleDouble）檔案。
3. 壓縮 Release 套件時使用 `ditto -c -k --norsrc --noextattr --keepParent "LitMedia Flow.app" <zip>`，確認 zip 內沒有 `._*` 項目，且解壓後 `codesign --verify --deep --strict` 仍通過、`lipo -archs` 顯示正確架構。
4. 交付到桌面或 `Applications` 時只放 `.app` 套件，並先 `xattr -cr` 再重新臨時簽章、驗證；舊版裸執行檔或備份移到 `~/Library/Application Support/LitMediaFlow/backup/`，不要留在桌面。
5. 發佈 GitHub Release 前，確認 macOS 資產是包含上述 `.app` 的 zip，且 `Contents/Resources/AppIcon.icns` 存在並可被 `sips` 解析。
