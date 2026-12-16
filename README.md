# 路段與排班工作台（內部管理系統）

桌面端優先的內部排班與路段查詢系統。**網頁程式碼內完全不存放任何業務資料**，所有新增、修改、刪除皆透過 Google Apps Script (GAS) **即時讀寫 Google 試算表**，無須手動匯出或匯入 CSV。

## 專案檔案結構

- `index.html` — 主頁面（零建置步驟，可直接推上 GitHub Pages）
- `styles.css` — 桌面端優先介面樣式
- `app.js` — 前端查詢、視覺化排路線、排班核對與即時 GAS 同步邏輯
- `config.js` — 唯一設定檔（填入 GAS `/exec` 網址與試算表 ID）
- `gas/Code.gs` — Google Apps Script 後端程式碼（貼到試算表 Apps Script 部署一次即可）

## 1 分鐘上線步驟

1. 開啟已幫你建立好的 Google 試算表：  
   `https://docs.google.com/spreadsheets/d/1jn9AY-d_aYO-AMhWIWbrOIz9Zaz8MXRqNfzfSrBavZo/edit`
2. 點選上方選單 **擴充功能 → Apps Script**。
3. 刪除預設內容，完整貼上本專案中的 `gas/Code.gs` 並按 `Ctrl + S` 存檔。
4. 點選右上角 **部署 → 新增部署作業**：
   - 類型選 **網頁應用程式**
   - 執行身分選 **我**
   - 誰可以存取選 **所有人**（試算表本身仍維持「不公開」狀態，僅透過你的腳本代理讀寫）
5. 複製部署完成後的 `https://script.google.com/macros/s/.../exec` 網址，貼進 `config.js` 的 `gasWebAppUrl` 欄位，再把整個資料夾推上 GitHub Pages（如 `mjs-wk.github.io/ts/`）即可。
