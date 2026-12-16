/**
 * =========================================================================
 * 路段與排班內部管理系統 — Google Apps Script 即時讀寫後端 (Code.gs)
 * =========================================================================
 * 特點：
 * 1. 試算表維持「不公開」即可運作（腳本以試算表擁有者身分執行）。
 * 2. 採用「單筆列級讀寫 + LockService 並發鎖」，新增/修改/刪除即時同步，
 *    絕不清空整張表，多人同時微調也不會互相覆蓋。
 * 3. 若有人直接在 Google 試算表手動加列而忘記填「系統ID」，讀取時會自動補發 ID。
 *
 * 【部署步驟】
 * 1. 開啟 Google 試算表 -> 上方選單「擴充功能」->「Apps Script」。
 * 2. 刪除原本的 myFunction，將本檔完整貼上並按 Ctrl+S 存檔。
 * 3. 右上角「部署」->「新增部署作業」-> 左側齒輪選「網頁應用程式」。
 *    - 執行身分：我
 *    - 誰可以存取：所有人（僅代表可透過 API 存取，試算表本身仍為私人）
 * 4. 點「部署」並完成授權，複製產生的 /exec 網址貼到網頁的 config.js 或「雲端連線設定」。
 * =========================================================================
 */

// 選填：公司內部存取口令（若設定非空字串，網頁端需輸入相同口令才能讀寫）
const API_KEY = '';

const DEFAULT_ROADS_SHEET = '路段總表';
const DEFAULT_SHIFTS_SHEET = '班別路線';

const ROAD_HEADERS = ['區域號', '區域', '路段號', '路段', '車種', '備註', '系統ID'];
const SHIFT_HEADERS = ['日別', '班別', '路線內容', '備註', '系統ID'];

/**
 * GET：讀取所有資料（?action=getAll）或連線測試（?action=ping）
 */
function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (!verifyKey_(params.key)) {
      return jsonOutput_({ ok: false, error: '存取口令錯誤，請確認內部口令設定。' });
    }

    const action = params.action || 'getAll';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      return jsonOutput_({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetId: ss.getId(),
        serverTime: new Date().toISOString()
      });
    }

    const roadsSheetName = params.roadsSheet || DEFAULT_ROADS_SHEET;
    const shiftsSheetName = params.shiftsSheet || DEFAULT_SHIFTS_SHEET;

    const roads = readRoads_(ss, roadsSheetName);
    const shifts = readShifts_(ss, shiftsSheetName);

    return jsonOutput_({
      ok: true,
      spreadsheetName: ss.getName(),
      spreadsheetId: ss.getId(),
      updatedAt: new Date().toISOString(),
      roads: roads,
      shifts: shifts
    });
  } catch (err) {
    return jsonOutput_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * POST：即時新增 / 修改 / 刪除單筆路段或班別（自動加 LockService 鎖）
 * 前端請以 Content-Type: text/plain;charset=utf-8 傳送 JSON，避免瀏覽器觸發 CORS 預檢。
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (lockErr) {
    return jsonOutput_({ ok: false, error: '目前有其他同仁正在儲存資料，請稍候 2 秒再試。' });
  }

  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    if (!verifyKey_(body.key)) {
      return jsonOutput_({ ok: false, error: '存取口令錯誤，無法寫入資料。' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const roadsSheetName = body.roadsSheet || DEFAULT_ROADS_SHEET;
    const shiftsSheetName = body.shiftsSheet || DEFAULT_SHIFTS_SHEET;
    const action = body.action;

    let result;
    switch (action) {
      case 'addRoad':
        result = addRoad_(ss, roadsSheetName, body.payload);
        break;
      case 'updateRoad':
        result = updateRoad_(ss, roadsSheetName, body.payload);
        break;
      case 'deleteRoad':
        result = deleteById_(ss, roadsSheetName, 7, body.id);
        break;
      case 'addShift':
        result = addShift_(ss, shiftsSheetName, body.payload);
        break;
      case 'updateShift':
        result = updateShift_(ss, shiftsSheetName, body.payload);
        break;
      case 'deleteShift':
        result = deleteById_(ss, shiftsSheetName, 5, body.id);
        break;
      case 'ping':
        result = { ok: true, spreadsheetName: ss.getName() };
        break;
      default:
        result = { ok: false, error: '不支援的操作類型：' + action };
    }

    result.updatedAt = new Date().toISOString();
    return jsonOutput_(result);
  } catch (err) {
    return jsonOutput_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

// =========================================================================
// 讀取邏輯（含自動補齊缺失的系統ID）
// =========================================================================
function readRoads_(ss, sheetName) {
  const sheet = getOrCreateSheet_(ss, sheetName, ROAD_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const values = sheet.getRange(2, 1, lastRow - 1, 7).getDisplayValues();
  const missingIdUpdates = [];
  const roads = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const zoneCode = (row[0] || '').trim();
    const zoneName = (row[1] || '').trim();
    const code = (row[2] || '').trim();
    const name = (row[3] || '').trim();
    const vehicleLabel = (row[4] || '').trim();
    const note = (row[5] || '').trim();
    let id = (row[6] || '').trim();

    if (!code && !name) continue;
    if (!id) {
      id = generateId_('R');
      missingIdUpdates.push({ rowNum: i + 2, id: id });
    }

    roads.push({
      id: id,
      zoneCode: zoneCode,
      zoneName: zoneName,
      code: code,
      name: name,
      vehicleLabel: vehicleLabel || '汽車',
      note: note
    });
  }

  // 若有人在試算表手動加列漏填系統ID，自動補寫回去
  missingIdUpdates.forEach(function (u) {
    sheet.getRange(u.rowNum, 7).setValue(u.id);
  });

  return roads;
}

function readShifts_(ss, sheetName) {
  const sheet = getOrCreateSheet_(ss, sheetName, SHIFT_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const values = sheet.getRange(2, 1, lastRow - 1, 5).getDisplayValues();
  const missingIdUpdates = [];
  const shifts = [];

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const dayType = (row[0] || '').trim();
    const name = (row[1] || '').trim();
    const routeContent = (row[2] || '').trim();
    const note = (row[3] || '').trim();
    let id = (row[4] || '').trim();

    if (!name && !routeContent) continue;
    if (!id) {
      id = generateId_('S');
      missingIdUpdates.push({ rowNum: i + 2, id: id });
    }

    const normalizedDay = normalizeDayType_(dayType, name);
    shifts.push({
      id: id,
      dayType: normalizedDay,
      isSaturday: normalizedDay === '週六',
      isSunday: normalizedDay === '週日',
      name: name,
      routeContent: routeContent,
      note: note
    });
  }

  missingIdUpdates.forEach(function (u) {
    sheet.getRange(u.rowNum, 5).setValue(u.id);
  });

  return shifts;
}

// =========================================================================
// 單筆寫入 / 修改 / 刪除
// =========================================================================
function addRoad_(ss, sheetName, p) {
  if (!p || !p.code || !p.name) {
    return { ok: false, error: '路段號與路段名稱為必填欄位。' };
  }
  const sheet = getOrCreateSheet_(ss, sheetName, ROAD_HEADERS);
  const id = generateId_('R');
  const rowData = [
    String(p.zoneCode || '').trim(),
    String(p.zoneName || '').trim(),
    String(p.code || '').trim(),
    String(p.name || '').trim(),
    String(p.vehicleLabel || '汽車').trim(),
    String(p.note || '').trim(),
    id
  ];
  const nextRow = sheet.getLastRow() + 1;
  // 以純文字格式寫入，防止開頭為 0 的區域號/路段號被試算表吃掉
  sheet.getRange(nextRow, 1, 1, 7).setNumberFormat('@').setValues([rowData]);

  return {
    ok: true,
    record: {
      id: id,
      zoneCode: rowData[0],
      zoneName: rowData[1],
      code: rowData[2],
      name: rowData[3],
      vehicleLabel: rowData[4],
      note: rowData[5]
    }
  };
}

function updateRoad_(ss, sheetName, p) {
  if (!p || !p.id) return { ok: false, error: '缺少系統ID，無法更新。' };
  const sheet = getOrCreateSheet_(ss, sheetName, ROAD_HEADERS);
  const rowIndex = findRowById_(sheet, 7, p.id);
  if (rowIndex === -1) {
    return { ok: false, error: '在試算表中找不到此筆路段（可能已被刪除），請先重新整理。' };
  }

  const rowData = [
    String(p.zoneCode || '').trim(),
    String(p.zoneName || '').trim(),
    String(p.code || '').trim(),
    String(p.name || '').trim(),
    String(p.vehicleLabel || '汽車').trim(),
    String(p.note || '').trim(),
    String(p.id).trim()
  ];
  sheet.getRange(rowIndex, 1, 1, 7).setNumberFormat('@').setValues([rowData]);

  return {
    ok: true,
    record: {
      id: rowData[6],
      zoneCode: rowData[0],
      zoneName: rowData[1],
      code: rowData[2],
      name: rowData[3],
      vehicleLabel: rowData[4],
      note: rowData[5]
    }
  };
}

function addShift_(ss, sheetName, p) {
  if (!p || !p.name) {
    return { ok: false, error: '班別名稱為必填欄位。' };
  }
  const sheet = getOrCreateSheet_(ss, sheetName, SHIFT_HEADERS);
  const id = generateId_('S');
  const dayType = normalizeDayType_(p.dayType || (p.isSaturday ? '週六' : '平日'), p.name);
  const rowData = [
    dayType,
    String(p.name || '').trim(),
    String(p.routeContent || '').trim(),
    String(p.note || '').trim(),
    id
  ];
  const nextRow = sheet.getLastRow() + 1;
  sheet.getRange(nextRow, 1, 1, 5).setNumberFormat('@').setValues([rowData]);

  return {
    ok: true,
    record: {
      id: id,
      dayType: dayType,
      isSaturday: dayType === '週六',
      isSunday: dayType === '週日',
      name: rowData[1],
      routeContent: rowData[2],
      note: rowData[3]
    }
  };
}

function updateShift_(ss, sheetName, p) {
  if (!p || !p.id) return { ok: false, error: '缺少系統ID，無法更新。' };
  const sheet = getOrCreateSheet_(ss, sheetName, SHIFT_HEADERS);
  const rowIndex = findRowById_(sheet, 5, p.id);
  if (rowIndex === -1) {
    return { ok: false, error: '在試算表中找不到此班別（可能已被刪除），請先重新整理。' };
  }

  const dayType = normalizeDayType_(p.dayType || (p.isSaturday ? '週六' : '平日'), p.name);
  const rowData = [
    dayType,
    String(p.name || '').trim(),
    String(p.routeContent || '').trim(),
    String(p.note || '').trim(),
    String(p.id).trim()
  ];
  sheet.getRange(rowIndex, 1, 1, 5).setNumberFormat('@').setValues([rowData]);

  return {
    ok: true,
    record: {
      id: rowData[4],
      dayType: dayType,
      isSaturday: dayType === '週六',
      isSunday: dayType === '週日',
      name: rowData[1],
      routeContent: rowData[2],
      note: rowData[3]
    }
  };
}

function deleteById_(ss, sheetName, idColIndex, id) {
  if (!id) return { ok: false, error: '缺少系統ID，無法刪除。' };
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return { ok: false, error: '找不到工作表：' + sheetName };

  const rowIndex = findRowById_(sheet, idColIndex, id);
  if (rowIndex === -1) {
    return { ok: false, error: '找不到指定資料列（可能已被刪除）。' };
  }
  sheet.deleteRow(rowIndex);
  return { ok: true, deletedId: id };
}

// =========================================================================
// 工具函式
// =========================================================================
function findRowById_(sheet, idColIndex, targetId) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const ids = sheet.getRange(2, idColIndex, lastRow - 1, 1).getDisplayValues();
  const cleanTarget = String(targetId).trim();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === cleanTarget) {
      return i + 2;
    }
  }
  return -1;
}

function getOrCreateSheet_(ss, sheetName, headers) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function normalizeDayType_(dayType, name) {
  const dt = String(dayType || '').trim();
  const nm = String(name || '').trim();
  if (dt === '週日' || dt === '星期日' || dt === '周日' || nm.indexOf('週日') !== -1 || nm.indexOf('星期日') !== -1) {
    return '週日';
  }
  if (dt === '週六' || dt === '星期六' || dt === '周六' || nm.indexOf('週六') !== -1 || nm.indexOf('星期六') !== -1) {
    return '週六';
  }
  return '平日';
}

function generateId_(prefix) {
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  return prefix + '_' + ts + '_' + rnd;
}

function verifyKey_(providedKey) {
  if (!API_KEY) return true;
  return String(providedKey || '') === String(API_KEY);
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
