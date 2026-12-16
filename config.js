/**
 * 路段與排班管理系統 — 雲端設定檔
 * -------------------------------------------------------------------------
 * 網頁程式碼內「完全不放任何公司路段或班別資料」，所有資料皆即時讀寫 Google 試算表。
 *
 * 【啟用步驟（只需設定一次）】
 * 1. 開啟你的 Google 試算表 -> 擴充功能 -> Apps Script
 * 2. 貼上 gas/Code.gs 內容並存檔
 * 3. 點「部署 -> 新增部署作業 -> 網頁應用程式」
 *    - 執行身分：我
 *    - 誰可以存取：所有人
 * 4. 複製產生的 /exec 網址，貼到下方 gasWebAppUrl 即可（或在網頁內「雲端連線設定」貼上）。
 */
window.APP_CONFIG = {
  // 已自動為你建立好的 Google 試算表 ID（方便從網頁一鍵開啟試算表）
  spreadsheetId: '1jn9AY-d_aYO-AMhWIWbrOIz9Zaz8MXRqNfzfSrBavZo',

  // ★ 貼上你部署 Google Apps Script 後產生的 /exec 網址：
  gasWebAppUrl: 'https://script.google.com/macros/s/AKfycbwztlGNBAWviVoASNBsAGJmsjnb-U4eFHQtBxgCqScQs6UecGhksUR2rDMEX0yipso/exec',

  // 選填：內部存取口令（需與 Code.gs 內的 API_KEY 一致；留空代表不啟用口令）
  apiKey: '',

  // 工作表名稱（若未改過試算表分頁名稱請保持預設）
  roadsSheetName: '路段總表',
  shiftsSheetName: '班別路線'
};
