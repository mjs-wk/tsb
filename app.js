(function () {
  'use strict';

  // =========================================================================
  // 1. 組態與本機快取（僅存設定與最後同步快取，程式碼內零硬編碼業務資料）
  // =========================================================================
  const STORAGE_KEYS = {
    CONFIG: 'ts_dispatch_cfg_v1',
    CACHE: 'ts_dispatch_cache_v1'
  };

  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch (e) { /* ignore */ }
  }

  function loadConfig() {
    const fileCfg = window.APP_CONFIG || {};
    let saved = {};
    try {
      const raw = safeGet(STORAGE_KEYS.CONFIG);
      if (raw) saved = JSON.parse(raw);
    } catch (e) { /* ignore */ }

    // 支援透過網址參數 ?gas=... 快速帶入（方便公司內部群組分享連結）
    const urlParams = new URLSearchParams(window.location.search);
    const paramGas = urlParams.get('gas') || '';
    const paramKey = urlParams.get('key') || '';

    return {
      spreadsheetId: (saved.spreadsheetId || fileCfg.spreadsheetId || '').trim(),
      gasWebAppUrl: (paramGas || saved.gasWebAppUrl || fileCfg.gasWebAppUrl || '').trim(),
      apiKey: (paramKey || saved.apiKey || fileCfg.apiKey || '').trim(),
      roadsSheetName: (saved.roadsSheetName || fileCfg.roadsSheetName || '路段總表').trim(),
      shiftsSheetName: (saved.shiftsSheetName || fileCfg.shiftsSheetName || '班別路線').trim()
    };
  }

  function saveConfig(cfg) {
    safeSet(STORAGE_KEYS.CONFIG, JSON.stringify(cfg));
    state.config = cfg;
    updateSheetLinks();
  }

  // =========================================================================
  // 2. 應用狀態
  // =========================================================================
  const state = {
    config: loadConfig(),
    roads: [],
    shifts: [],
    zones: [],
    updatedAt: null,
    spreadsheetName: '',
    syncStatus: 'idle', // idle | syncing | online | error
    activeView: 'roads',

    // 路段總表篩選與檢視
    roadQuery: '',
    roadZone: 'all',
    roadVehicle: 'all',
    roadStatus: 'all',
    roadLayout: 'table', // table | cards
    roadSortKey: 'zoneCode',
    roadSortAsc: true,
    roadLimit: 120,
    highlightRoadId: null,

    // 班別工作台篩選與選取
    shiftQuery: '',
    shiftDay: 'all',
    shiftGroup: 'all',
    selectedShiftId: null,
    highlightShiftRoadName: null,

    // 核對異常頁
    auditTab: 'unmatched',
    auditZone: 'all',
    auditData: {
      unmatched: [],
      noWeekday: [],
      noSat: [],
      anomalies: []
    },

    // 視覺化路線編輯暫存
    shiftEditorMode: 'visual',
    visualStops: [],
    dragIndex: null,

    // 刪除確認回呼
    confirmCallback: null
  };

  // =========================================================================
  // 3. 智慧正規化與路段 <-> 班別雙向關聯引擎
  // =========================================================================
  const REGION_TAGS = ['大同區', '大同地區', '大同中山區', '南陽地區', '西門地區', '古亭地區'];
  const PAREN_NOTE_KEYWORDS = [
    '智慧', '計程車', '不開', '週六不收費', '計次', '卸貨',
    '身障', '限時', '車柱', '入口', '忠孝西路', '車格', '承德左', '承德右'
  ];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeText(str) {
    if (!str) return '';
    return String(str)
      .toUpperCase()
      .replace(/[\s　]+/g, '')
      .replace(/一段/g, '1段').replace(/二段/g, '2段').replace(/三段/g, '3段').replace(/四段/g, '4段').replace(/五段/g, '5段')
      .replace(/内/g, '內').replace(/峨嵋/g, '峨眉').replace(/臺/g, '台')
      .replace(/機车/g, '機車').replace(/微車/g, '機車').replace(/停车/g, '停車').replace(/场/g, '場')
      .replace(/轱/g, '牯').replace(/营光/g, '莒光').replace(/茗光/g, '莒光')
      .replace(/西圈/g, '西園').replace(/雙速/g, '雙連').replace(/撫頂/g, '撫順')
      .replace(/提外/g, '堤外').replace(/大瀧/g, '大龍').replace(/民業/g, '民樂')
      .replace(/天祥點/g, '天祥路').replace(/大原路/g, '太原路').replace(/寶興興/g, '寶興')
      .replace(/重慶慶南/g, '重慶南')
      .replace(/[（）()【】\[\]「」]/g, '')
      .replace(/[-~～]/g, '');
  }

  function normalizeCode(code) {
    if (!code) return '';
    return String(code).toUpperCase().replace(/O/g, '0').replace(/\s+/g, '');
  }

  function detectVehicleLabel(name, explicit) {
    if (explicit && ['汽車', '機車', '大車', '汽機車共用'].includes(explicit)) return explicit;
    const s = String(name || '');
    if (s.includes('含機車')) return '汽機車共用';
    if (s.includes('機車') || s.includes('(機)') || s.includes('微車') || s.includes('機车')) return '機車';
    if (s.includes('大車') || s.includes('大客車') || s.includes('大型車')) return '大車';
    return '汽車';
  }

  function vehicleClass(label) {
    if (label === '機車') return 'veh-moto';
    if (label === '大車') return 'veh-large';
    if (label === '汽機車共用') return 'veh-both';
    return 'veh-car';
  }

  function vehicleIcon(label) {
    if (label === '機車') return '🛵';
    if (label === '大車') return '🚌';
    if (label === '汽機車共用') return '🔀';
    return '🚗';
  }

  function splitByPlusOutsideParens(str) {
    const res = [];
    let cur = '';
    let depth = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '(' || ch === '（' || ch === '【') depth++;
      else if (ch === ')' || ch === '）' || ch === '】') depth = Math.max(0, depth - 1);
      else if (ch === '+' && depth === 0) {
        res.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur) res.push(cur);
    return res;
  }

  function extractRoadItemInfo(rawToken) {
    let text = String(rawToken || '').trim();
    const notes = [];
    let satFree = false;
    let regionPrefix = '';

    if (text.includes('週六不收費')) {
      satFree = true;
      notes.push('週六不收費');
    }

    text = text.replace(/【([^】]+)】/g, function (m, inner) {
      if (REGION_TAGS.includes(inner)) {
        regionPrefix = '【' + inner + '】';
        return '';
      }
      notes.push(inner);
      return '';
    });

    text = text.replace(/[（(]([^）)]+)[）)]/g, function (m, inner) {
      if (PAREN_NOTE_KEYWORDS.some(function (kw) { return inner.includes(kw); })) {
        notes.push(inner);
        return '';
      }
      return m;
    });

    if (text.includes('不開立空車單')) {
      notes.push('不開立空車單');
      text = text.replace(/不開立空車單/g, '');
    }

    return {
      regionPrefix: regionPrefix,
      cleanName: text.trim(),
      note: Array.from(new Set(notes)).join('・'),
      satFree: satFree
    };
  }

  function expandMultiRoads(cleanName) {
    const m = cleanName.match(/^(.+?)([A-Z])(?:[、,]([A-Z]))+$/);
    if (m) {
      const prefix = m[1];
      const letters = cleanName.slice(prefix.length).split(/[、,]/).filter(Boolean);
      return letters.map(function (l) { return prefix + l; });
    }
    return [cleanName];
  }

  function buildNormRoadMap() {
    const map = new Map();
    state.roads.forEach(function (r) {
      const n = normalizeText(r.name);
      r.normName = n;
      r.normCode = normalizeCode(r.code);
      if (!map.has(n)) map.set(n, []);
      map.get(n).push(r);
    });
    return map;
  }

  function matchRoadByName(name, normRoadMap, regionHint) {
    const targetNorm = normalizeText(name);
    if (!targetNorm) return [];
    let matches = normRoadMap.get(targetNorm) || [];
    if (matches.length === 0) {
      const noLu = targetNorm.replace(/路/g, '');
      matches = state.roads.filter(function (r) {
        return r.normName.replace(/路/g, '') === noLu;
      });
    }
    if (matches.length > 1 && regionHint) {
      const hinted = matches.filter(function (r) {
        return (r.zoneName || '').includes(regionHint);
      });
      if (hinted.length > 0) matches = hinted;
    }
    return matches;
  }

  function rebuildRelationships() {
    const zoneMap = new Map();
    const normRoadMap = buildNormRoadMap();

    state.roads.forEach(function (r) {
      r.vehicleLabel = detectVehicleLabel(r.name, r.vehicleLabel);
      r.weekdayShifts = [];
      r.saturdayShifts = [];
      r.derivedNotes = r.note ? [r.note] : [];
      r.satFree = (r.note || '').includes('週六不收費');

      const zKey = r.zoneCode || '未分類';
      if (!zoneMap.has(zKey)) {
        zoneMap.set(zKey, { code: r.zoneCode || '', name: r.zoneName || '未分類', count: 0 });
      }
      zoneMap.get(zKey).count++;
    });

    state.zones = Array.from(zoneMap.values());

    state.shifts.forEach(function (s) {
      s.isSaturday = Boolean(s.isSaturday || s.dayType === '週六' || (s.name || '').includes('週六'));
      s.dayType = s.isSaturday ? '週六' : '平日';
      const gm = (s.name || '').match(/([A-E])/i);
      s.group = gm ? gm[1].toUpperCase() : 'OTHER';
      s.parsedItems = [];
      s.unmatchedCount = 0;
      const zoneSet = new Map();

      const rawTokens = splitByPlusOutsideParens((s.routeContent || '').replace(/\r?\n/g, '+'));
      let regionHint = '';

      rawTokens.forEach(function (tok) {
        const t = tok.trim();
        if (!t) return;
        const regM = t.match(/【(大同區|大同地區|大同中山區|南陽地區|西門地區|古亭地區)】/);
        if (regM) regionHint = regM[1].replace('地區', '');

        const info = extractRoadItemInfo(t);
        if (!info.cleanName) return;

        expandMultiRoads(info.cleanName).forEach(function (expName) {
          const matches = matchRoadByName(expName, normRoadMap, regionHint);
          if (matches.length === 0) s.unmatchedCount++;

          s.parsedItems.push({
            cleanName: expName,
            note: info.note,
            satFree: info.satFree,
            matchedRoads: matches
          });

          matches.forEach(function (r) {
            if (r.zoneCode) zoneSet.set(r.zoneCode, r.zoneName);
            if (s.isSaturday) {
              if (!r.saturdayShifts.some(function (x) { return x.id === s.id; })) {
                r.saturdayShifts.push({ id: s.id, name: s.name });
              }
            } else {
              if (!r.weekdayShifts.some(function (x) { return x.id === s.id; })) {
                r.weekdayShifts.push({ id: s.id, name: s.name });
              }
            }
            if (info.satFree) r.satFree = true;
            if (info.note && !r.derivedNotes.includes(info.note)) {
              r.derivedNotes.push(info.note);
            }
          });
        });
      });

      s.zonesSummary = Array.from(zoneSet.entries()).map(function (kv) {
        return { code: kv[0], name: kv[1] };
      });
    });

    buildAuditData();
  }

  function buildAuditData() {
    const unmatched = [];
    state.shifts.forEach(function (s) {
      s.parsedItems.forEach(function (item, idx) {
        if (item.matchedRoads.length === 0) {
          unmatched.push({
            shiftId: s.id,
            shiftName: s.name,
            dayType: s.dayType,
            stopIndex: idx + 1,
            roadName: item.cleanName,
            note: item.note
          });
        }
      });
    });

    const noWeekday = state.roads.filter(function (r) { return r.weekdayShifts.length === 0; });
    const noSat = state.roads.filter(function (r) { return r.saturdayShifts.length === 0; });

    const codeCounter = new Map();
    state.roads.forEach(function (r) {
      const k = (r.code || '').trim().toUpperCase();
      codeCounter.set(k, (codeCounter.get(k) || 0) + 1);
    });

    const anomalies = [];
    state.roads.forEach(function (r) {
      const reasons = [];
      if (/O/i.test(r.code || '')) reasons.push('代號含英文字母 O（疑似數字 0）');
      if ((codeCounter.get((r.code || '').trim().toUpperCase()) || 0) > 1) reasons.push('路段代號重複');
      if (/[车场]|智慧往|重慶慶/.test((r.name || '') + (r.note || ''))) reasons.push('簡體或疑似錯字');
      if (reasons.length > 0) {
        anomalies.push({ road: r, reasons: reasons });
      }
    });

    state.auditData = { unmatched: unmatched, noWeekday: noWeekday, noSat: noSat, anomalies: anomalies };
  }

  // =========================================================================
  // 4. Google Apps Script 即時讀寫 API 層（零手動匯入）
  // =========================================================================
  function buildGasGetUrl(action) {
    const cfg = state.config;
    const url = new URL(cfg.gasWebAppUrl);
    url.searchParams.set('action', action);
    url.searchParams.set('roadsSheet', cfg.roadsSheetName || '路段總表');
    url.searchParams.set('shiftsSheet', cfg.shiftsSheetName || '班別路線');
    if (cfg.apiKey) url.searchParams.set('key', cfg.apiKey);
    url.searchParams.set('_t', String(Date.now()));
    return url.toString();
  }

  async function apiFetchAll(silent) {
    const cfg = state.config;
    if (!cfg.gasWebAppUrl) {
      setSyncUI('idle', '尚未連線試算表', '請先設定 GAS /exec 網址');
      showEmptySetup(true);
      return;
    }

    showEmptySetup(false);
    hideErrorBanner();
    setSyncUI('syncing', '正在同步試算表...', '讀取最新資料中');
    if (!silent && state.roads.length === 0) {
      document.getElementById('loadingState').classList.remove('hidden');
      document.getElementById('view-roads').classList.add('hidden');
    }

    try {
      const res = await fetch(buildGasGetUrl('getAll'), { method: 'GET', redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '試算表回應異常');

      state.roads = Array.isArray(data.roads) ? data.roads : [];
      state.shifts = Array.isArray(data.shifts) ? data.shifts : [];
      state.updatedAt = data.updatedAt || new Date().toISOString();
      state.spreadsheetName = data.spreadsheetName || '';
      if (data.spreadsheetId && !state.config.spreadsheetId) {
        state.config.spreadsheetId = data.spreadsheetId;
        updateSheetLinks();
      }

      // 儲存最新快取以便下次秒開
      safeSet(STORAGE_KEYS.CACHE, JSON.stringify({
        roads: state.roads,
        shifts: state.shifts,
        updatedAt: state.updatedAt,
        spreadsheetName: state.spreadsheetName
      }));

      setSyncUI('online', 'Google 試算表即時同步', '上次同步 ' + formatTime(state.updatedAt));
      document.getElementById('loadingState').classList.add('hidden');
      switchView(state.activeView, true);
      renderAll();
      if (!silent) showToast('已從 Google 試算表載入 ' + state.roads.length + ' 筆路段、' + state.shifts.length + ' 個班別', 'success');
    } catch (err) {
      document.getElementById('loadingState').classList.add('hidden');
      setSyncUI('error', '雲端同步失敗', err.message || '無法連線');
      showErrorBanner('無法連線至 Google 試算表：' + (err.message || err));
      if (state.roads.length > 0) {
        switchView(state.activeView, true);
        renderAll();
      }
    }
  }

  async function apiMutate(action, payloadOrId) {
    const cfg = state.config;
    if (!cfg.gasWebAppUrl) {
      showToast('尚未設定 GAS 雲端網址，請先完成連線設定', 'error');
      openSettingsModal();
      throw new Error('NO_GAS_URL');
    }

    setSyncUI('syncing', '正在寫入 Google 試算表...', '即時同步中');
    const body = {
      action: action,
      roadsSheet: cfg.roadsSheetName || '路段總表',
      shiftsSheet: cfg.shiftsSheetName || '班別路線',
      key: cfg.apiKey || ''
    };
    if (typeof payloadOrId === 'string') body.id = payloadOrId;
    else body.payload = payloadOrId;

    // 使用 text/plain 避免瀏覽器觸發 GAS 不支援的 CORS OPTIONS 預檢
    const res = await fetch(cfg.gasWebAppUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data.ok) {
      setSyncUI('error', '寫入失敗', data.error || '請重試');
      throw new Error(data.error || '寫入 Google 試算表失敗');
    }

    state.updatedAt = data.updatedAt || new Date().toISOString();
    setSyncUI('online', 'Google 試算表即時同步', '已於 ' + formatTime(state.updatedAt) + ' 寫入');
    return data;
  }

  function persistLocalCache() {
    safeSet(STORAGE_KEYS.CACHE, JSON.stringify({
      roads: state.roads,
      shifts: state.shifts,
      updatedAt: state.updatedAt,
      spreadsheetName: state.spreadsheetName
    }));
  }

  function loadInitialCacheIfAvailable() {
    if (!state.config.gasWebAppUrl) return false;
    try {
      const raw = safeGet(STORAGE_KEYS.CACHE);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.roads) && parsed.roads.length > 0) {
        state.roads = parsed.roads;
        state.shifts = Array.isArray(parsed.shifts) ? parsed.shifts : [];
        state.updatedAt = parsed.updatedAt || null;
        state.spreadsheetName = parsed.spreadsheetName || '';
        renderAll();
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  // =========================================================================
  // 5. UI 輔助（同步狀態、Toast、連結、時間格式化）
  // =========================================================================
  function formatTime(iso) {
    if (!iso) return '剛剛';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '剛剛';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss;
  }

  function setSyncUI(status, label, meta) {
    state.syncStatus = status;
    const dot = document.getElementById('syncDot');
    dot.className = 'sync-dot ' + (status === 'idle' ? '' : status);
    document.getElementById('syncLabel').textContent = label;
    document.getElementById('syncMeta').textContent = meta;
  }

  function showEmptySetup(show) {
    document.getElementById('emptySetupView').classList.toggle('hidden', !show);
    document.getElementById('setupBanner').classList.toggle('hidden', !show);
    if (show) {
      document.getElementById('view-roads').classList.add('hidden');
      document.getElementById('view-shifts').classList.add('hidden');
      document.getElementById('view-audit').classList.add('hidden');
    }
  }

  function showErrorBanner(msg) {
    const el = document.getElementById('errorBanner');
    document.getElementById('errorBannerMsg').textContent = msg;
    el.classList.remove('hidden');
  }

  function hideErrorBanner() {
    document.getElementById('errorBanner').classList.add('hidden');
  }

  function updateSheetLinks() {
    const sid = state.config.spreadsheetId;
    const url = sid ? 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sid) + '/edit' : '#';
    ['openSheetLink', 'emptyOpenSheetLink'].forEach(function (id) {
      const a = document.getElementById(id);
      if (!a) return;
      a.href = url;
      a.classList.toggle('hidden', !sid);
    });
  }

  function showToast(msg, type) {
    const stack = document.getElementById('toastStack');
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(function () { el.remove(); }, 260);
    }, 2800);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('✓ 已複製' + (label || '') + '：' + text, 'success');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('✓ 已複製' + (label || '') + '：' + text, 'success');
    }
  }

  // =========================================================================
  // 6. 視圖切換與總渲染
  // =========================================================================
  function switchView(viewName, force) {
    state.activeView = viewName;
    document.querySelectorAll('.nav-item').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    if (!state.config.gasWebAppUrl && !force) return;

    ['roads', 'shifts', 'audit'].forEach(function (v) {
      document.getElementById('view-' + v).classList.toggle('hidden', v !== viewName);
    });
    document.getElementById('sidebar').classList.remove('open');

    if (viewName === 'shifts') renderShiftsView();
    if (viewName === 'audit') renderAuditView();
  }

  function renderAll() {
    rebuildRelationships();
    updateSidebarCounters();
    updateDatalists();
    renderRoadZoneChips();
    renderRoadsView();
    renderShiftsView();
    renderAuditView();
  }

  function updateSidebarCounters() {
    document.getElementById('navRoadCount').textContent = state.roads.length;
    document.getElementById('navShiftCount').textContent = state.shifts.length;
    const issueCount = state.auditData.unmatched.length + state.auditData.anomalies.length;
    document.getElementById('navAuditCount').textContent = issueCount;
  }

  function updateDatalists() {
    const zcList = document.getElementById('zoneCodeList');
    const znList = document.getElementById('zoneNameList');
    zcList.innerHTML = state.zones.map(function (z) {
      return '<option value="' + escapeHtml(z.code) + '">' + escapeHtml(z.name) + '</option>';
    }).join('');
    znList.innerHTML = state.zones.map(function (z) {
      return '<option value="' + escapeHtml(z.name) + '">' + escapeHtml(z.code) + '</option>';
    }).join('');

    const az = document.getElementById('auditZoneFilter');
    const prev = az.value;
    az.innerHTML = '<option value="all">全部區域</option>' + state.zones.map(function (z) {
      return '<option value="' + escapeHtml(z.code) + '">' + escapeHtml(z.code + ' ' + z.name) + '</option>';
    }).join('');
    if (prev) az.value = prev;
  }

  // =========================================================================
  // 7. VIEW 1：路段總表查詢
  // =========================================================================
  function renderRoadZoneChips() {
    const wrap = document.getElementById('roadZoneChips');
    const parts = [
      '<button type="button" class="zone-chip ' + (state.roadZone === 'all' ? 'active' : '') + '" data-zone="all">全部區域<span class="chip-count">(' + state.roads.length + ')</span></button>'
    ];
    state.zones.forEach(function (z) {
      const active = state.roadZone === z.code ? 'active' : '';
      parts.push(
        '<button type="button" class="zone-chip ' + active + '" data-zone="' + escapeHtml(z.code) + '">' +
        escapeHtml((z.code ? z.code + ' ' : '') + z.name) +
        '<span class="chip-count">(' + z.count + ')</span></button>'
      );
    });
    wrap.innerHTML = parts.join('');
  }

  function getFilteredRoads() {
    const q = state.roadQuery.trim();
    const normQ = normalizeText(q);
    const normCodeQ = normalizeCode(q);

    const list = state.roads.filter(function (r) {
      if (state.roadZone !== 'all' && r.zoneCode !== state.roadZone) return false;
      if (state.roadVehicle !== 'all' && r.vehicleLabel !== state.roadVehicle) return false;

      if (state.roadStatus === 'hasWeekday' && r.weekdayShifts.length === 0) return false;
      if (state.roadStatus === 'hasSat' && r.saturdayShifts.length === 0) return false;
      if (state.roadStatus === 'noWeekday' && r.weekdayShifts.length > 0) return false;
      if (state.roadStatus === 'noSat' && r.saturdayShifts.length > 0) return false;
      if (state.roadStatus === 'hasNote' && r.derivedNotes.length === 0) return false;

      if (q) {
        const hitCode = r.normCode.includes(normCodeQ);
        const hitName = r.normName.includes(normQ);
        const hitZone = normalizeText(r.zoneCode + r.zoneName).includes(normQ);
        const hitNote = normalizeText(r.derivedNotes.join(' ')).includes(normQ);
        const hitShift = r.weekdayShifts.concat(r.saturdayShifts).some(function (s) {
          return normalizeText(s.name).includes(normQ);
        });
        if (!hitCode && !hitName && !hitZone && !hitNote && !hitShift) return false;
      }
      return true;
    });

    const key = state.roadSortKey;
    const dir = state.roadSortAsc ? 1 : -1;
    list.sort(function (a, b) {
      const av = String(a[key] || '');
      const bv = String(b[key] || '');
      if (av !== bv) return av.localeCompare(bv, 'zh-Hant') * dir;
      return String(a.code || '').localeCompare(String(b.code || '')) * dir;
    });

    return list;
  }

  function renderRoadsView() {
    const filtered = getFilteredRoads();
    const hasFilter = state.roadQuery || state.roadZone !== 'all' || state.roadVehicle !== 'all' || state.roadStatus !== 'all';
    document.getElementById('roadResultCount').innerHTML = '共 <strong>' + filtered.length + '</strong> 筆路段' + (hasFilter ? '（已篩選）' : '');
    document.getElementById('btnResetRoadFilters').classList.toggle('hidden', !hasFilter);
    document.getElementById('btnClearRoadSearch').classList.toggle('hidden', !state.roadQuery);

    // 排序指標
    document.querySelectorAll('#roadsTableWrap th.sortable').forEach(function (th) {
      const ind = th.querySelector('.sort-ind');
      if (th.dataset.sort === state.roadSortKey) {
        ind.textContent = state.roadSortAsc ? '▲' : '▼';
      } else {
        ind.textContent = '';
      }
    });

    const visible = filtered.slice(0, state.roadLimit);
    const isTable = state.roadLayout === 'table';
    document.getElementById('roadsTableWrap').classList.toggle('hidden', !isTable);
    document.getElementById('roadsCardsWrap').classList.toggle('hidden', isTable);

    if (isTable) {
      const tbody = document.getElementById('roadsTableBody');
      if (visible.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:40px; color:#64748b;">找不到符合條件的路段，請嘗試調整關鍵字或重設篩選。</td></tr>';
      } else {
        tbody.innerHTML = visible.map(function (r) {
          const weekdayHtml = r.weekdayShifts.length
            ? r.weekdayShifts.map(function (s) {
                return '<button type="button" class="shift-link-pill weekday" data-jump-shift="' + escapeHtml(s.id) + '" data-road-name="' + escapeHtml(r.name) + '">' + escapeHtml(s.name) + '</button>';
              }).join('')
            : '<span class="empty-dash">—</span>';

          const satHtml = r.saturdayShifts.length
            ? r.saturdayShifts.map(function (s) {
                return '<button type="button" class="shift-link-pill saturday" data-jump-shift="' + escapeHtml(s.id) + '" data-road-name="' + escapeHtml(r.name) + '">' + escapeHtml(s.name) + '</button>';
              }).join('')
            : '<span class="empty-dash">—</span>';

          const notesHtml = r.derivedNotes.length
            ? r.derivedNotes.map(function (n) { return '<span class="note-badge">' + escapeHtml(n) + '</span>'; }).join(' ')
            : '<span class="empty-dash">—</span>';

          const hl = state.highlightRoadId === r.id ? 'row-highlight' : '';
          return (
            '<tr class="' + hl + '" data-road-row="' + escapeHtml(r.id) + '">' +
              '<td><button type="button" class="code-pill" data-copy-code="' + escapeHtml(r.code) + '" title="點擊複製路段代號">' + escapeHtml(r.code) + '<span class="copy-glyph">⧉</span></button></td>' +
              '<td><span class="zone-tag">' + escapeHtml((r.zoneCode ? r.zoneCode + ' ' : '') + r.zoneName) + '</span></td>' +
              '<td><span class="road-name-main">' + escapeHtml(r.name) + '</span></td>' +
              '<td><span class="veh-badge ' + vehicleClass(r.vehicleLabel) + '">' + vehicleIcon(r.vehicleLabel) + ' ' + escapeHtml(r.vehicleLabel) + '</span></td>' +
              '<td><div class="shift-chips-cell">' + weekdayHtml + '</div></td>' +
              '<td><div class="shift-chips-cell">' + satHtml + '</div></td>' +
              '<td><div class="shift-chips-cell">' + notesHtml + '</div></td>' +
              '<td><div class="row-actions">' +
                '<button type="button" class="icon-btn" data-edit-road="' + escapeHtml(r.id) + '" title="編輯此路段（即時寫入試算表）">✏️</button>' +
                '<button type="button" class="icon-btn icon-btn-danger" data-delete-road="' + escapeHtml(r.id) + '" title="刪除此路段">🗑️</button>' +
              '</div></td>' +
            '</tr>'
          );
        }).join('');
      }

      const pagBar = document.getElementById('roadsPaginationBar');
      if (filtered.length > visible.length) {
        pagBar.classList.remove('hidden');
        document.getElementById('roadsShownInfo').textContent = '目前顯示前 ' + visible.length + ' 筆，尚有 ' + (filtered.length - visible.length) + ' 筆';
      } else {
        pagBar.classList.add('hidden');
      }
    } else {
      const cardsWrap = document.getElementById('roadsCardsWrap');
      if (visible.length === 0) {
        cardsWrap.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:48px; color:#64748b;">找不到符合條件的路段。</div>';
      } else {
        cardsWrap.innerHTML = visible.map(function (r) {
          const shiftsHtml = r.weekdayShifts.map(function (s) {
            return '<button type="button" class="shift-link-pill weekday" data-jump-shift="' + escapeHtml(s.id) + '" data-road-name="' + escapeHtml(r.name) + '">平日 ' + escapeHtml(s.name) + '</button>';
          }).concat(r.saturdayShifts.map(function (s) {
            return '<button type="button" class="shift-link-pill saturday" data-jump-shift="' + escapeHtml(s.id) + '" data-road-name="' + escapeHtml(r.name) + '">' + escapeHtml(s.name) + '</button>';
          })).join('') || '<span class="muted-text">尚未排入班別</span>';

          const notesHtml = r.derivedNotes.length
            ? '<div class="shift-chips-cell">' + r.derivedNotes.map(function (n) { return '<span class="note-badge">📌 ' + escapeHtml(n) + '</span>'; }).join('') + '</div>'
            : '';

          return (
            '<article class="road-card">' +
              '<div class="road-card-top">' +
                '<button type="button" class="code-pill" data-copy-code="' + escapeHtml(r.code) + '">' + escapeHtml(r.code) + '<span class="copy-glyph">⧉</span></button>' +
                '<div class="road-card-badges">' +
                  '<span class="zone-tag">' + escapeHtml(r.zoneName) + '</span>' +
                  '<span class="veh-badge ' + vehicleClass(r.vehicleLabel) + '">' + vehicleIcon(r.vehicleLabel) + ' ' + escapeHtml(r.vehicleLabel) + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="road-card-title">' + escapeHtml(r.name) + '</div>' +
              notesHtml +
              '<div class="road-card-footer">' +
                '<div class="shift-chips-cell">' + shiftsHtml + '</div>' +
                '<div class="row-actions">' +
                  '<button type="button" class="icon-btn" data-edit-road="' + escapeHtml(r.id) + '" title="編輯">✏️</button>' +
                  '<button type="button" class="icon-btn icon-btn-danger" data-delete-road="' + escapeHtml(r.id) + '" title="刪除">🗑️</button>' +
                '</div>' +
              '</div>' +
            '</article>'
          );
        }).join('');
      }
    }
  }

  // =========================================================================
  // 8. VIEW 2：班別排班工作台 (Master-Detail)
  // =========================================================================
  function getFilteredShifts() {
    const q = state.shiftQuery.trim();
    const normQ = normalizeText(q);

    return state.shifts.filter(function (s) {
      if (state.shiftDay === 'weekday' && s.isSaturday) return false;
      if (state.shiftDay === 'saturday' && !s.isSaturday) return false;
      if (state.shiftGroup !== 'all' && s.group !== state.shiftGroup) return false;

      if (q) {
        const hitName = normalizeText(s.name).includes(normQ);
        const hitNote = normalizeText(s.note).includes(normQ);
        const hitRoute = normalizeText(s.routeContent).includes(normQ);
        const hitCode = s.parsedItems.some(function (item) {
          return item.matchedRoads.some(function (r) {
            return r.normCode.includes(normalizeCode(q));
          });
        });
        if (!hitName && !hitNote && !hitRoute && !hitCode) return false;
      }
      return true;
    });
  }

  function renderShiftsView() {
    const list = getFilteredShifts();
    document.getElementById('shiftListCount').textContent = '共 ' + list.length + ' 個班別';
    document.getElementById('btnClearShiftSearch').classList.toggle('hidden', !state.shiftQuery);

    if (list.length > 0 && !list.some(function (s) { return s.id === state.selectedShiftId; })) {
      state.selectedShiftId = list[0].id;
    }

    const master = document.getElementById('shiftMasterList');
    if (list.length === 0) {
      master.innerHTML = '<div style="padding:28px 14px; text-align:center; color:#64748b; font-size:13px;">沒有符合的班別。</div>';
      document.getElementById('shiftDetailEmpty').classList.remove('hidden');
      document.getElementById('shiftDetailContent').classList.add('hidden');
      return;
    }

    master.innerHTML = list.map(function (s) {
      const active = s.id === state.selectedShiftId ? 'active' : '';
      const dayCls = s.isSaturday ? 'saturday' : 'weekday';
      const warn = s.unmatchedCount > 0 ? '<span class="warn-dot" title="有 ' + s.unmatchedCount + ' 站未對照代號">⚠ ' + s.unmatchedCount + '</span>' : '';
      const subText = s.zonesSummary.map(function (z) { return z.name; }).join('・') || '尚無配對區域';
      return (
        '<button type="button" class="shift-list-item ' + active + '" data-select-shift="' + escapeHtml(s.id) + '">' +
          '<div class="shift-item-left">' +
            '<div class="shift-item-name">' + escapeHtml(s.name) + '</div>' +
            '<div class="shift-item-sub">' + s.parsedItems.length + ' 站 · ' + escapeHtml(subText) + '</div>' +
          '</div>' +
          '<div class="shift-item-right">' +
            warn +
            '<span class="day-pill ' + dayCls + '">' + escapeHtml(s.dayType) + '</span>' +
          '</div>' +
        '</button>'
      );
    }).join('');

    renderShiftDetail(list.find(function (s) { return s.id === state.selectedShiftId; }));
    const activeEl = master.querySelector('.shift-list-item.active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderShiftDetail(shift) {
    if (!shift) {
      document.getElementById('shiftDetailEmpty').classList.remove('hidden');
      document.getElementById('shiftDetailContent').classList.add('hidden');
      return;
    }
    document.getElementById('shiftDetailEmpty').classList.add('hidden');
    document.getElementById('shiftDetailContent').classList.remove('hidden');

    document.getElementById('detailShiftName').textContent = shift.name;
    const dayBadge = document.getElementById('detailDayBadge');
    dayBadge.textContent = shift.dayType;
    dayBadge.className = 'day-pill ' + (shift.isSaturday ? 'saturday' : 'weekday');
    document.getElementById('detailStopCount').textContent = shift.parsedItems.length + ' 個路段';

    const zonesLine = document.getElementById('detailZoneBadges');
    zonesLine.innerHTML = shift.zonesSummary.map(function (z) {
      return '<span class="zone-tag">' + escapeHtml(z.code + ' ' + z.name) + '</span>';
    }).join('');

    const handoverBox = document.getElementById('detailHandoverBox');
    if (shift.note) {
      handoverBox.classList.remove('hidden');
      document.getElementById('detailHandoverText').textContent = shift.note;
    } else {
      handoverBox.classList.add('hidden');
    }

    const tbody = document.getElementById('detailStopsBody');
    if (shift.parsedItems.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:36px; color:#64748b;">此班別尚未設定路段，請點擊右上角「編輯班別與路線」。</td></tr>';
      return;
    }

    tbody.innerHTML = shift.parsedItems.map(function (item, idx) {
      const isMatch = item.matchedRoads.length > 0;
      const isHl = state.highlightShiftRoadName && normalizeText(item.cleanName) === normalizeText(state.highlightShiftRoadName);

      if (!isMatch) {
        return (
          '<tr class="' + (isHl ? 'row-highlight' : '') + '">' +
            '<td style="text-align:center"><span class="stop-index">' + (idx + 1) + '</span></td>' +
            '<td><span class="road-name-main">' + escapeHtml(item.cleanName) + '</span></td>' +
            '<td>' + (item.note ? '<span class="note-badge">' + escapeHtml(item.note) + '</span>' : '<span class="empty-dash">—</span>') + '</td>' +
            '<td><span class="unmatched-badge">⚠ 未對照代號</span></td>' +
            '<td><span class="empty-dash">—</span></td>' +
            '<td><span class="empty-dash">—</span></td>' +
            '<td style="text-align:right"><button type="button" class="link-btn" data-quick-create-road="' + escapeHtml(item.cleanName) + '">＋ 補建路段</button></td>' +
          '</tr>'
        );
      }

      const codesHtml = item.matchedRoads.map(function (r) {
        return '<button type="button" class="code-pill" data-copy-code="' + escapeHtml(r.code) + '" title="點擊複製代號">' + escapeHtml(r.code) + '<span class="copy-glyph">⧉</span></button>';
      }).join(' ');

      const zonesHtml = Array.from(new Set(item.matchedRoads.map(function (r) { return r.zoneName; }))).map(function (zn) {
        return '<span class="zone-tag">' + escapeHtml(zn) + '</span>';
      }).join(' ');

      const vehHtml = Array.from(new Set(item.matchedRoads.map(function (r) { return r.vehicleLabel; }))).map(function (vl) {
        return '<span class="veh-badge ' + vehicleClass(vl) + '">' + vehicleIcon(vl) + ' ' + escapeHtml(vl) + '</span>';
      }).join(' ');

      const roadNotes = Array.from(new Set([item.note].concat(item.matchedRoads.map(function (r) { return r.note; })).filter(Boolean)));
      const notesHtml = roadNotes.length
        ? roadNotes.map(function (n) { return '<span class="note-badge">' + escapeHtml(n) + '</span>'; }).join(' ')
        : '<span class="empty-dash">—</span>';

      const firstRoad = item.matchedRoads[0];
      return (
        '<tr class="' + (isHl ? 'row-highlight' : '') + '">' +
          '<td style="text-align:center"><span class="stop-index">' + (idx + 1) + '</span></td>' +
          '<td><span class="road-name-main">' + escapeHtml(item.cleanName) + '</span></td>' +
          '<td><div class="shift-chips-cell">' + notesHtml + '</div></td>' +
          '<td><div class="shift-chips-cell">' + codesHtml + '</div></td>' +
          '<td><div class="shift-chips-cell">' + zonesHtml + '</div></td>' +
          '<td><div class="shift-chips-cell">' + vehHtml + '</div></td>' +
          '<td style="text-align:right"><button type="button" class="link-btn" data-jump-road="' + escapeHtml(firstRoad.id) + '">看總表 →</button></td>' +
        '</tr>'
      );
    }).join('');
  }

  // =========================================================================
  // 9. VIEW 3：排班核對與異常
  // =========================================================================
  function renderAuditView() {
    const ad = state.auditData;
    document.getElementById('kpiUnmatched').textContent = ad.unmatched.length;
    document.getElementById('kpiNoWeekday').textContent = ad.noWeekday.length;
    document.getElementById('kpiNoSat').textContent = ad.noSat.length;
    document.getElementById('kpiAnomalies').textContent = ad.anomalies.length;

    document.querySelectorAll('.kpi-card').forEach(function (card) {
      card.classList.toggle('active', card.dataset.auditTab === state.auditTab);
    });

    const thead = document.getElementById('auditTableHead');
    const tbody = document.getElementById('auditTableBody');
    const titleEl = document.getElementById('auditSectionTitle');
    const countEl = document.getElementById('auditCountText');
    const zoneFilter = document.getElementById('auditZoneFilter');

    const showZoneFilter = state.auditTab === 'noWeekday' || state.auditTab === 'noSat';
    zoneFilter.classList.toggle('hidden', !showZoneFilter);

    if (state.auditTab === 'unmatched') {
      titleEl.textContent = '班別中「未對照代號」的站點（建議統一寫法或補建路段）';
      countEl.textContent = '共 ' + ad.unmatched.length + ' 處';
      thead.innerHTML = '<tr><th style="width:78px">日別</th><th style="width:120px">所屬班別</th><th style="width:86px; white-space:nowrap">站序</th><th>未配對的路段名稱</th><th>單站備註</th><th style="width:185px; text-align:right">快速處理</th></tr>';
      if (ad.unmatched.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:36px; color:#059669; font-weight:600;">🎉 太棒了！所有班別站點都已完整對應到路段總表代號。</td></tr>';
      } else {
        tbody.innerHTML = ad.unmatched.map(function (u) {
          const dayCls = u.dayType === '週六' ? 'saturday' : 'weekday';
          return (
            '<tr>' +
              '<td><span class="day-pill ' + dayCls + '">' + escapeHtml(u.dayType) + '</span></td>' +
              '<td><strong>' + escapeHtml(u.shiftName) + '</strong></td>' +
              '<td style="white-space:nowrap">第 ' + u.stopIndex + ' 站</td>' +
              '<td><span class="unmatched-badge">' + escapeHtml(u.roadName) + '</span></td>' +
              '<td>' + (u.note ? '<span class="note-badge">' + escapeHtml(u.note) + '</span>' : '<span class="empty-dash">—</span>') + '</td>' +
              '<td style="text-align:right">' +
                '<button type="button" class="link-btn" data-edit-shift="' + escapeHtml(u.shiftId) + '">改班別路名</button> · ' +
                '<button type="button" class="link-btn" data-quick-create-road="' + escapeHtml(u.roadName) + '">＋ 補建到總表</button>' +
              '</td>' +
            '</tr>'
          );
        }).join('');
      }
    } else if (state.auditTab === 'noWeekday' || state.auditTab === 'noSat') {
      const isSat = state.auditTab === 'noSat';
      titleEl.textContent = isSat ? '週六尚未排入任何班別的路段' : '平日尚未排入任何班別的路段';
      const raw = isSat ? ad.noSat : ad.noWeekday;
      const list = state.auditZone === 'all' ? raw : raw.filter(function (r) { return r.zoneCode === state.auditZone; });
      countEl.textContent = '共 ' + list.length + ' 筆';
      thead.innerHTML = '<tr><th style="width:130px">路段代號</th><th style="width:150px">區域</th><th>路段名稱</th><th style="width:95px">車種</th><th>備註</th><th style="width:120px; text-align:right">操作</th></tr>';
      if (list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:36px; color:#059669; font-weight:600;">此篩選條件下沒有漏排路段。</td></tr>';
      } else {
        tbody.innerHTML = list.map(function (r) {
          return (
            '<tr>' +
              '<td><button type="button" class="code-pill" data-copy-code="' + escapeHtml(r.code) + '">' + escapeHtml(r.code) + '<span class="copy-glyph">⧉</span></button></td>' +
              '<td><span class="zone-tag">' + escapeHtml(r.zoneCode + ' ' + r.zoneName) + '</span></td>' +
              '<td><span class="road-name-main">' + escapeHtml(r.name) + '</span></td>' +
              '<td><span class="veh-badge ' + vehicleClass(r.vehicleLabel) + '">' + vehicleIcon(r.vehicleLabel) + ' ' + escapeHtml(r.vehicleLabel) + '</span></td>' +
              '<td>' + (r.note ? '<span class="note-badge">' + escapeHtml(r.note) + '</span>' : '<span class="empty-dash">—</span>') + '</td>' +
              '<td style="text-align:right"><button type="button" class="link-btn" data-edit-road="' + escapeHtml(r.id) + '">✏️ 編輯</button></td>' +
            '</tr>'
          );
        }).join('');
      }
    } else {
      titleEl.textContent = '疑似代號含字母 O、重複代號或錯字提醒';
      countEl.textContent = '共 ' + ad.anomalies.length + ' 筆';
      thead.innerHTML = '<tr><th style="width:130px">路段代號</th><th style="width:145px">區域</th><th>路段名稱</th><th>異常原因</th><th style="width:110px; text-align:right">操作</th></tr>';
      if (ad.anomalies.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:36px; color:#059669; font-weight:600;">🎉 沒有偵測到異常代號或錯字。</td></tr>';
      } else {
        tbody.innerHTML = ad.anomalies.map(function (a) {
          return (
            '<tr>' +
              '<td><button type="button" class="code-pill" data-copy-code="' + escapeHtml(a.road.code) + '">' + escapeHtml(a.road.code) + '<span class="copy-glyph">⧉</span></button></td>' +
              '<td><span class="zone-tag">' + escapeHtml(a.road.zoneName) + '</span></td>' +
              '<td><span class="road-name-main">' + escapeHtml(a.road.name) + '</span></td>' +
              '<td>' + a.reasons.map(function (rs) { return '<span class="note-badge">' + escapeHtml(rs) + '</span>'; }).join(' ') + '</td>' +
              '<td style="text-align:right"><button type="button" class="link-btn" data-edit-road="' + escapeHtml(a.road.id) + '">✏️ 立即修正</button></td>' +
            '</tr>'
          );
        }).join('');
      }
    }
  }

  // =========================================================================
  // 10. 路段新增 / 編輯抽屜（即時寫入 Google 試算表）
  // =========================================================================
  function openRoadDrawer(road, prefillName) {
    const isEdit = Boolean(road);
    document.getElementById('roadDrawerTitle').textContent = isEdit ? '編輯路段' : '新增路段';
    document.getElementById('roadFormId').value = isEdit ? road.id : '';
    document.getElementById('rfZoneCode').value = isEdit ? road.zoneCode : (state.roadZone !== 'all' ? state.roadZone : '');
    const matchedZone = state.zones.find(function (z) { return z.code === document.getElementById('rfZoneCode').value; });
    document.getElementById('rfZoneName').value = isEdit ? road.zoneName : (matchedZone ? matchedZone.name : '');
    document.getElementById('rfCode').value = isEdit ? road.code : '';
    document.getElementById('rfName').value = isEdit ? road.name : (prefillName || '');
    document.getElementById('rfVehicle').value = isEdit ? road.vehicleLabel : '汽車';
    document.getElementById('rfNote').value = isEdit ? (road.note || '') : '';

    document.getElementById('roadDrawerBackdrop').classList.remove('hidden');
    setTimeout(function () {
      (isEdit ? document.getElementById('rfName') : document.getElementById('rfCode')).focus();
    }, 60);
  }

  function closeRoadDrawer() {
    document.getElementById('roadDrawerBackdrop').classList.add('hidden');
  }

  async function handleSaveRoad(e) {
    e.preventDefault();
    const id = document.getElementById('roadFormId').value.trim();
    const payload = {
      id: id,
      zoneCode: document.getElementById('rfZoneCode').value.trim(),
      zoneName: document.getElementById('rfZoneName').value.trim(),
      code: document.getElementById('rfCode').value.trim(),
      name: document.getElementById('rfName').value.trim(),
      vehicleLabel: document.getElementById('rfVehicle').value,
      note: document.getElementById('rfNote').value.trim()
    };

    const btn = document.getElementById('btnSaveRoad');
    btn.disabled = true;
    btn.textContent = '⏳ 正在寫入 Google 試算表...';

    try {
      const action = id ? 'updateRoad' : 'addRoad';
      const res = await apiMutate(action, payload);
      if (id) {
        const idx = state.roads.findIndex(function (r) { return r.id === id; });
        if (idx !== -1) state.roads[idx] = res.record;
      } else {
        state.roads.push(res.record);
      }
      persistLocalCache();
      renderAll();
      closeRoadDrawer();
      showToast(id ? '✅ 路段已即時更新至 Google 試算表' : '✅ 已新增路段並寫入 Google 試算表', 'success');
    } catch (err) {
      if (err.message !== 'NO_GAS_URL') {
        showToast('儲存失敗：' + err.message, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '💾 儲存並寫入試算表';
    }
  }

  // =========================================================================
  // 11. 班別新增 / 編輯抽屜（視覺化拖拉點選 + 純文字雙向同步）
  // =========================================================================
  function parseRouteToVisualStops(routeContent) {
    const tokens = splitByPlusOutsideParens((routeContent || '').replace(/\r?\n/g, '+'));
    const stops = [];
    tokens.forEach(function (tok) {
      const t = tok.trim();
      if (!t) return;
      const info = extractRoadItemInfo(t);
      if (!info.cleanName) return;
      stops.push({
        regionPrefix: info.regionPrefix,
        name: info.cleanName,
        note: info.note
      });
    });
    return stops;
  }

  function serializeVisualStops(stops) {
    return stops
      .filter(function (st) { return st.name && st.name.trim(); })
      .map(function (st) {
        let out = (st.regionPrefix || '') + st.name.trim();
        if (st.note && st.note.trim()) {
          out += '【' + st.note.trim() + '】';
        }
        return out;
      })
      .join('+');
  }

  function openShiftDrawer(shift) {
    const isEdit = Boolean(shift);
    document.getElementById('shiftDrawerTitle').textContent = isEdit ? '編輯班別：' + shift.name : '新增班別路線';
    document.getElementById('shiftFormId').value = isEdit ? shift.id : '';
    document.getElementById('sfDayType').value = isEdit ? shift.dayType : '平日';
    document.getElementById('sfName').value = isEdit ? shift.name : '';
    document.getElementById('sfNote').value = isEdit ? (shift.note || '') : '';
    document.getElementById('sfRouteText').value = isEdit ? (shift.routeContent || '') : '';

    state.visualStops = parseRouteToVisualStops(isEdit ? shift.routeContent : '');
    setShiftEditorMode('visual');
    renderVisualStops();
    renderShiftTextPreview();

    document.getElementById('routeRoadPickerInput').value = '';
    document.getElementById('routeRoadPickerDropdown').classList.add('hidden');
    document.getElementById('shiftDrawerBackdrop').classList.remove('hidden');
  }

  function closeShiftDrawer() {
    document.getElementById('shiftDrawerBackdrop').classList.add('hidden');
  }

  function setShiftEditorMode(mode) {
    if (mode === 'text' && state.shiftEditorMode === 'visual') {
      document.getElementById('sfRouteText').value = serializeVisualStops(state.visualStops);
      renderShiftTextPreview();
    } else if (mode === 'visual' && state.shiftEditorMode === 'text') {
      state.visualStops = parseRouteToVisualStops(document.getElementById('sfRouteText').value);
      renderVisualStops();
    }
    state.shiftEditorMode = mode;

    document.querySelectorAll('#shiftEditorModeTabs .seg-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    document.getElementById('shiftVisualEditor').classList.toggle('hidden', mode !== 'visual');
    document.getElementById('shiftTextEditor').classList.toggle('hidden', mode !== 'text');
  }

  function renderVisualStops() {
    const listEl = document.getElementById('visualStopsList');
    if (state.visualStops.length === 0) {
      listEl.innerHTML = '<div style="text-align:center; padding:24px; color:#64748b; font-size:13px;">尚無路段。請在上方搜尋框挑選路段加入，或切換「純文字批量貼上」。</div>';
      return;
    }

    const normMap = buildNormRoadMap();
    listEl.innerHTML = state.visualStops.map(function (st, idx) {
      const expanded = expandMultiRoads(st.name);
      const matchedCodes = [];
      let allMatched = true;
      expanded.forEach(function (en) {
        const m = matchRoadByName(en, normMap, '');
        if (m.length > 0) matchedCodes.push(m[0].code);
        else allMatched = false;
      });
      const statusHtml = allMatched
        ? '<span class="stop-match-status stop-match-ok">✓ 代號 ' + escapeHtml(matchedCodes.join(', ')) + '</span>'
        : '<span class="stop-match-status stop-match-err">⚠ 未配對到總表代號</span>';

      return (
        '<div class="visual-stop-row" draggable="true" data-stop-idx="' + idx + '">' +
          '<span class="drag-handle" title="拖拉排序">⋮⋮</span>' +
          '<div class="stop-name-wrap">' +
            '<input type="text" class="stop-name-input" data-stop-name-idx="' + idx + '" value="' + escapeHtml(st.name) + '" />' +
            statusHtml +
          '</div>' +
          '<input type="text" class="stop-note-input" data-stop-note-idx="' + idx + '" value="' + escapeHtml(st.note || '') + '" placeholder="單站備註（選填）" />' +
          '<div class="stop-row-btns">' +
            '<button type="button" data-move-up="' + idx + '" title="上移"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" data-move-down="' + idx + '" title="下移"' + (idx === state.visualStops.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '<button type="button" data-remove-stop="' + idx + '" title="移除">✕</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderShiftTextPreview() {
    const raw = document.getElementById('sfRouteText').value;
    const previewEl = document.getElementById('sfLivePreview');
    const tokens = splitByPlusOutsideParens(raw.replace(/\r?\n/g, '+')).map(function (t) { return t.trim(); }).filter(Boolean);
    if (tokens.length === 0) {
      previewEl.innerHTML = '<span class="muted-text">輸入路段後將即時顯示配對結果</span>';
      return;
    }

    const normMap = buildNormRoadMap();
    const chips = [];
    tokens.forEach(function (tok) {
      const info = extractRoadItemInfo(tok);
      if (!info.cleanName) return;
      expandMultiRoads(info.cleanName).forEach(function (en) {
        const m = matchRoadByName(en, normMap, '');
        if (m.length > 0) {
          chips.push('<span class="preview-chip ok">✓ ' + escapeHtml(en) + ' (' + escapeHtml(m[0].code) + ')</span>');
        } else {
          chips.push('<span class="preview-chip err">⚠ ' + escapeHtml(en) + '（未配對）</span>');
        }
      });
    });
    previewEl.innerHTML = chips.join('');
  }

  function renderRoadPickerDropdown(query) {
    const dd = document.getElementById('routeRoadPickerDropdown');
    const q = query.trim();
    if (!q) {
      dd.classList.add('hidden');
      return;
    }
    const nq = normalizeText(q);
    const ncq = normalizeCode(q);
    const hits = state.roads.filter(function (r) {
      return r.normName.includes(nq) || r.normCode.includes(ncq) || normalizeText(r.zoneName).includes(nq);
    }).slice(0, 14);

    if (hits.length === 0) {
      dd.innerHTML = '<div style="padding:10px 12px; color:#64748b; font-size:12.5px;">找不到「' + escapeHtml(q) + '」— 按 Enter 可直接加入自訂站名</div>';
    } else {
      dd.innerHTML = hits.map(function (r) {
        return (
          '<button type="button" class="picker-option" data-pick-road-name="' + escapeHtml(r.name) + '">' +
            '<strong>' + escapeHtml(r.name) + '</strong>' +
            '<span class="picker-option-meta"><code>' + escapeHtml(r.code) + '</code><span>' + escapeHtml(r.zoneName) + '</span><span>' + escapeHtml(r.vehicleLabel) + '</span></span>' +
          '</button>'
        );
      }).join('');
    }
    dd.classList.remove('hidden');
  }

  async function handleSaveShift(e) {
    e.preventDefault();
    const id = document.getElementById('shiftFormId').value.trim();
    const dayType = document.getElementById('sfDayType').value;
    const routeContent = state.shiftEditorMode === 'visual'
      ? serializeVisualStops(state.visualStops)
      : document.getElementById('sfRouteText').value.trim().replace(/\r?\n+/g, '+');

    const payload = {
      id: id,
      isSaturday: dayType === '週六',
      dayType: dayType,
      name: document.getElementById('sfName').value.trim(),
      note: document.getElementById('sfNote').value.trim(),
      routeContent: routeContent
    };

    const btn = document.getElementById('btnSaveShift');
    btn.disabled = true;
    btn.textContent = '⏳ 正在寫入 Google 試算表...';

    try {
      const action = id ? 'updateShift' : 'addShift';
      const res = await apiMutate(action, payload);
      if (id) {
        const idx = state.shifts.findIndex(function (s) { return s.id === id; });
        if (idx !== -1) state.shifts[idx] = res.record;
      } else {
        state.shifts.push(res.record);
      }
      state.selectedShiftId = res.record.id;
      persistLocalCache();
      renderAll();
      closeShiftDrawer();
      showToast(id ? '✅ 班別路線已即時更新至 Google 試算表' : '✅ 已新增班別並寫入 Google 試算表', 'success');
    } catch (err) {
      if (err.message !== 'NO_GAS_URL') {
        showToast('儲存失敗：' + err.message, 'error');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '💾 儲存並寫入試算表';
    }
  }

  // =========================================================================
  // 12. 刪除確認彈窗（即時從試算表刪除該列）
  // =========================================================================
  function openConfirmModal(title, message, onConfirm) {
    document.getElementById('confirmModalTitle').textContent = title;
    document.getElementById('confirmModalMsg').textContent = message;
    state.confirmCallback = onConfirm;
    document.getElementById('confirmModalBackdrop').classList.remove('hidden');
  }

  function closeConfirmModal() {
    document.getElementById('confirmModalBackdrop').classList.add('hidden');
    state.confirmCallback = null;
  }

  function confirmDeleteRoad(roadId) {
    const road = state.roads.find(function (r) { return r.id === roadId; });
    if (!road) return;
    openConfirmModal(
      '確認刪除路段',
      '確定要將「' + road.code + ' ' + road.name + '」從 Google 試算表中永久刪除嗎？',
      async function () {
        await apiMutate('deleteRoad', road.id);
        state.roads = state.roads.filter(function (r) { return r.id !== road.id; });
        persistLocalCache();
        renderAll();
        showToast('🗑️ 已從 Google 試算表刪除該路段', 'success');
      }
    );
  }

  function confirmDeleteShift(shiftId) {
    const shift = state.shifts.find(function (s) { return s.id === shiftId; });
    if (!shift) return;
    openConfirmModal(
      '確認刪除班別',
      '確定要將班別「' + shift.name + '」從 Google 試算表中永久刪除嗎？',
      async function () {
        await apiMutate('deleteShift', shift.id);
        state.shifts = state.shifts.filter(function (s) { return s.id !== shift.id; });
        if (state.selectedShiftId === shift.id) state.selectedShiftId = null;
        persistLocalCache();
        renderAll();
        showToast('🗑️ 已從 Google 試算表刪除該班別', 'success');
      }
    );
  }

  // =========================================================================
  // 13. 雲端連線設定彈窗
  // =========================================================================
  function openSettingsModal() {
    document.getElementById('cfgGasUrl').value = state.config.gasWebAppUrl || '';
    document.getElementById('cfgSpreadsheetId').value = state.config.spreadsheetId || '';
    document.getElementById('cfgApiKey').value = state.config.apiKey || '';
    document.getElementById('cfgRoadsSheet').value = state.config.roadsSheetName || '路段總表';
    document.getElementById('cfgShiftsSheet').value = state.config.shiftsSheetName || '班別路線';
    document.getElementById('settingsTestResult').classList.add('hidden');
    document.getElementById('settingsModalBackdrop').classList.remove('hidden');
  }

  function closeSettingsModal() {
    document.getElementById('settingsModalBackdrop').classList.add('hidden');
  }

  async function handleSaveAndTestSettings() {
    const newCfg = {
      gasWebAppUrl: document.getElementById('cfgGasUrl').value.trim(),
      spreadsheetId: document.getElementById('cfgSpreadsheetId').value.trim(),
      apiKey: document.getElementById('cfgApiKey').value.trim(),
      roadsSheetName: document.getElementById('cfgRoadsSheet').value.trim() || '路段總表',
      shiftsSheetName: document.getElementById('cfgShiftsSheet').value.trim() || '班別路線'
    };

    const resBox = document.getElementById('settingsTestResult');
    if (!newCfg.gasWebAppUrl) {
      resBox.className = 'test-result err';
      resBox.textContent = '請先填入 Google Apps Script 產生的 /exec 網址。';
      resBox.classList.remove('hidden');
      return;
    }

    saveConfig(newCfg);
    const btn = document.getElementById('btnSaveAndTestSettings');
    btn.disabled = true;
    btn.textContent = '⏳ 測試連線中...';
    resBox.classList.add('hidden');

    try {
      const resp = await fetch(buildGasGetUrl('ping'), { method: 'GET', redirect: 'follow' });
      const data = await resp.json();
      if (!data.ok) throw new Error(data.error || '無法連線');

      if (data.spreadsheetId && !newCfg.spreadsheetId) {
        newCfg.spreadsheetId = data.spreadsheetId;
        saveConfig(newCfg);
        document.getElementById('cfgSpreadsheetId').value = data.spreadsheetId;
      }

      resBox.className = 'test-result ok';
      resBox.textContent = '✅ 連線成功！已連接試算表：「' + (data.spreadsheetName || 'Google 試算表') + '」，正在載入資料...';
      resBox.classList.remove('hidden');

      await apiFetchAll(false);
      setTimeout(closeSettingsModal, 700);
    } catch (err) {
      resBox.className = 'test-result err';
      resBox.textContent = '❌ 連線失敗：' + (err.message || err) + '（請確認網址為 /exec 結尾，且部署存取權選「所有人」）';
      resBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔗 儲存並測試連線';
    }
  }

  function handleCopyConfigJs() {
    const snippet = [
      'window.APP_CONFIG = {',
      "  spreadsheetId: '" + (document.getElementById('cfgSpreadsheetId').value.trim() || '') + "',",
      "  gasWebAppUrl: '" + (document.getElementById('cfgGasUrl').value.trim() || '') + "',",
      "  apiKey: '" + (document.getElementById('cfgApiKey').value.trim() || '') + "',",
      "  roadsSheetName: '" + (document.getElementById('cfgRoadsSheet').value.trim() || '路段總表') + "',",
      "  shiftsSheetName: '" + (document.getElementById('cfgShiftsSheet').value.trim() || '班別路線') + "'",
      '};'
    ].join('\n');
    copyText(snippet, ' config.js 內容');
  }

  // =========================================================================
  // 14. 事件綁定
  // =========================================================================
  function bindEvents() {
    // 側欄選單
    document.querySelectorAll('.nav-item').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchView(btn.dataset.view);
      });
    });

    document.getElementById('btnToggleSidebar').addEventListener('click', function () {
      document.getElementById('sidebar').classList.toggle('open');
    });

    // 同步與設定按鈕
    document.getElementById('btnRefreshData').addEventListener('click', function () { apiFetchAll(false); });
    document.getElementById('btnRetryLoad').addEventListener('click', function () { apiFetchAll(false); });
    ['btnQuickSettings', 'btnOpenSettings', 'btnMobileSettings', 'btnBannerSetup', 'btnEmptyOpenSettings'].forEach(function (id) {
      document.getElementById(id).addEventListener('click', openSettingsModal);
    });

    // 路段總表控制項
    document.getElementById('roadSearchInput').addEventListener('input', function (e) {
      state.roadQuery = e.target.value;
      state.roadLimit = 120;
      renderRoadsView();
    });
    document.getElementById('btnClearRoadSearch').addEventListener('click', function () {
      state.roadQuery = '';
      document.getElementById('roadSearchInput').value = '';
      renderRoadsView();
    });
    document.getElementById('roadZoneChips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-zone]');
      if (!chip) return;
      state.roadZone = chip.dataset.zone;
      state.roadLimit = 120;
      renderRoadZoneChips();
      renderRoadsView();
    });
    document.getElementById('roadVehicleFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.roadVehicle = btn.dataset.val;
      document.querySelectorAll('#roadVehicleFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderRoadsView();
    });
    document.getElementById('roadStatusFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.roadStatus = btn.dataset.val;
      document.querySelectorAll('#roadStatusFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderRoadsView();
    });
    document.querySelectorAll('[data-road-layout]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.roadLayout = btn.dataset.roadLayout;
        document.querySelectorAll('[data-road-layout]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        renderRoadsView();
      });
    });
    document.getElementById('btnResetRoadFilters').addEventListener('click', function () {
      state.roadQuery = '';
      state.roadZone = 'all';
      state.roadVehicle = 'all';
      state.roadStatus = 'all';
      document.getElementById('roadSearchInput').value = '';
      document.querySelectorAll('#roadVehicleFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      document.querySelectorAll('#roadStatusFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      renderRoadZoneChips();
      renderRoadsView();
    });

    // 表格欄位排序
    document.querySelectorAll('#roadsTableWrap th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        const key = th.dataset.sort;
        if (state.roadSortKey === key) state.roadSortAsc = !state.roadSortAsc;
        else { state.roadSortKey = key; state.roadSortAsc = true; }
        renderRoadsView();
      });
    });

    document.getElementById('btnLoadMoreRoads').addEventListener('click', function () {
      state.roadLimit += 120;
      renderRoadsView();
    });
    document.getElementById('btnShowAllRoads').addEventListener('click', function () {
      state.roadLimit = 99999;
      renderRoadsView();
    });

    // 新增按鈕
    document.getElementById('btnAddRoad').addEventListener('click', function () { openRoadDrawer(null); });
    document.getElementById('btnAddShift').addEventListener('click', function () { openShiftDrawer(null); });

    // 班別工作台控制項
    document.getElementById('shiftSearchInput').addEventListener('input', function (e) {
      state.shiftQuery = e.target.value;
      renderShiftsView();
    });
    document.getElementById('btnClearShiftSearch').addEventListener('click', function () {
      state.shiftQuery = '';
      document.getElementById('shiftSearchInput').value = '';
      renderShiftsView();
    });
    document.getElementById('shiftDayFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.shiftDay = btn.dataset.val;
      document.querySelectorAll('#shiftDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderShiftsView();
    });
    document.getElementById('shiftGroupFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.shiftGroup = btn.dataset.val;
      document.querySelectorAll('#shiftGroupFilter .group-pill').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderShiftsView();
    });
    document.getElementById('shiftMasterList').addEventListener('click', function (e) {
      const item = e.target.closest('[data-select-shift]');
      if (!item) return;
      state.selectedShiftId = item.dataset.selectShift;
      state.highlightShiftRoadName = null;
      renderShiftsView();
    });

    document.getElementById('btnEditSelectedShift').addEventListener('click', function () {
      const s = state.shifts.find(function (x) { return x.id === state.selectedShiftId; });
      if (s) openShiftDrawer(s);
    });
    document.getElementById('btnDeleteSelectedShift').addEventListener('click', function () {
      if (state.selectedShiftId) confirmDeleteShift(state.selectedShiftId);
    });
    document.getElementById('btnCopyShiftRoute').addEventListener('click', function () {
      const s = state.shifts.find(function (x) { return x.id === state.selectedShiftId; });
      if (!s) return;
      const lines = ['【' + s.name + '（' + s.dayType + '）】'];
      if (s.note) lines.push('備註：' + s.note);
      s.parsedItems.forEach(function (item, i) {
        const code = item.matchedRoads.length ? item.matchedRoads.map(function (r) { return r.code; }).join('/') : '未對照';
        lines.push((i + 1) + '. ' + item.cleanName + ' [' + code + ']' + (item.note ? '（' + item.note + '）' : ''));
      });
      copyText(lines.join('\n'), '班別路線');
    });

    // 核對頁 KPI 與區域篩選
    document.querySelectorAll('.kpi-card').forEach(function (card) {
      card.addEventListener('click', function () {
        state.auditTab = card.dataset.auditTab;
        renderAuditView();
      });
    });
    document.getElementById('auditZoneFilter').addEventListener('change', function (e) {
      state.auditZone = e.target.value;
      renderAuditView();
    });

    // 全域事件委派（複製代號、跳轉班別、跳轉總表、編輯、刪除、補建路段）
    document.addEventListener('click', function (e) {
      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        copyText(copyBtn.dataset.copyCode, '路段代號');
        return;
      }

      const jumpShift = e.target.closest('[data-jump-shift]');
      if (jumpShift) {
        state.selectedShiftId = jumpShift.dataset.jumpShift;
        state.highlightShiftRoadName = jumpShift.dataset.roadName || null;
        state.shiftQuery = '';
        state.shiftDay = 'all';
        state.shiftGroup = 'all';
        document.getElementById('shiftSearchInput').value = '';
        document.querySelectorAll('#shiftDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
        document.querySelectorAll('#shiftGroupFilter .group-pill').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
        switchView('shifts');
        return;
      }

      const jumpRoad = e.target.closest('[data-jump-road]');
      if (jumpRoad) {
        const road = state.roads.find(function (r) { return r.id === jumpRoad.dataset.jumpRoad; });
        if (road) {
          state.roadQuery = road.code;
          state.roadZone = 'all';
          state.roadVehicle = 'all';
          state.roadStatus = 'all';
          state.highlightRoadId = road.id;
          document.getElementById('roadSearchInput').value = road.code;
          switchView('roads');
          renderRoadZoneChips();
          renderRoadsView();
        }
        return;
      }

      const editRoadBtn = e.target.closest('[data-edit-road]');
      if (editRoadBtn) {
        const road = state.roads.find(function (r) { return r.id === editRoadBtn.dataset.editRoad; });
        if (road) openRoadDrawer(road);
        return;
      }

      const delRoadBtn = e.target.closest('[data-delete-road]');
      if (delRoadBtn) {
        confirmDeleteRoad(delRoadBtn.dataset.deleteRoad);
        return;
      }

      const editShiftBtn = e.target.closest('[data-edit-shift]');
      if (editShiftBtn) {
        const shift = state.shifts.find(function (s) { return s.id === editShiftBtn.dataset.editShift; });
        if (shift) openShiftDrawer(shift);
        return;
      }

      const quickCreate = e.target.closest('[data-quick-create-road]');
      if (quickCreate) {
        openRoadDrawer(null, quickCreate.dataset.quickCreateRoad);
        return;
      }

      const chipInsert = e.target.closest('.chip-insert');
      if (chipInsert) {
        const input = document.getElementById(chipInsert.dataset.target);
        const txt = chipInsert.dataset.text;
        input.value = input.value.trim() ? input.value.trim() + '；' + txt : txt;
        input.focus();
      }
    });

    // 路段表單：區域代號 <-> 區域名稱自動聯動
    document.getElementById('rfZoneCode').addEventListener('change', function (e) {
      const z = state.zones.find(function (x) { return x.code === e.target.value.trim(); });
      if (z) document.getElementById('rfZoneName').value = z.name;
    });
    document.getElementById('rfZoneName').addEventListener('change', function (e) {
      const z = state.zones.find(function (x) { return x.name === e.target.value.trim(); });
      if (z) document.getElementById('rfZoneCode').value = z.code;
    });

    document.getElementById('roadForm').addEventListener('submit', handleSaveRoad);
    document.getElementById('btnCloseRoadDrawer').addEventListener('click', closeRoadDrawer);
    document.getElementById('btnCancelRoadDrawer').addEventListener('click', closeRoadDrawer);
    document.getElementById('roadDrawerBackdrop').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeRoadDrawer();
    });

    // 班別表單與視覺化編輯器
    document.getElementById('shiftForm').addEventListener('submit', handleSaveShift);
    document.getElementById('btnCloseShiftDrawer').addEventListener('click', closeShiftDrawer);
    document.getElementById('btnCancelShiftDrawer').addEventListener('click', closeShiftDrawer);
    document.getElementById('shiftDrawerBackdrop').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeShiftDrawer();
    });
    document.getElementById('shiftEditorModeTabs').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-mode]');
      if (btn) setShiftEditorMode(btn.dataset.mode);
    });
    document.getElementById('sfRouteText').addEventListener('input', renderShiftTextPreview);

    // 視覺化搜尋挑選路段
    const pickerInput = document.getElementById('routeRoadPickerInput');
    const pickerDropdown = document.getElementById('routeRoadPickerDropdown');
    pickerInput.addEventListener('input', function (e) {
      renderRoadPickerDropdown(e.target.value);
    });
    pickerInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const firstOpt = pickerDropdown.querySelector('[data-pick-road-name]');
        const nameToAdd = firstOpt ? firstOpt.dataset.pickRoadName : pickerInput.value.trim();
        if (nameToAdd) {
          state.visualStops.push({ regionPrefix: '', name: nameToAdd, note: '' });
          renderVisualStops();
          pickerInput.value = '';
          pickerDropdown.classList.add('hidden');
        }
      }
    });
    pickerDropdown.addEventListener('click', function (e) {
      const opt = e.target.closest('[data-pick-road-name]');
      if (!opt) return;
      state.visualStops.push({ regionPrefix: '', name: opt.dataset.pickRoadName, note: '' });
      renderVisualStops();
      pickerInput.value = '';
      pickerDropdown.classList.add('hidden');
      pickerInput.focus();
    });

    // 視覺化站點清單：修改名稱/備註、上下移動、刪除、拖拉排序
    const visualList = document.getElementById('visualStopsList');
    visualList.addEventListener('input', function (e) {
      if (e.target.dataset.stopNameIdx != null) {
        state.visualStops[Number(e.target.dataset.stopNameIdx)].name = e.target.value;
      } else if (e.target.dataset.stopNoteIdx != null) {
        state.visualStops[Number(e.target.dataset.stopNoteIdx)].note = e.target.value;
      }
    });
    visualList.addEventListener('change', function (e) {
      if (e.target.dataset.stopNameIdx != null) renderVisualStops();
    });
    visualList.addEventListener('click', function (e) {
      const up = e.target.closest('[data-move-up]');
      if (up) {
        const i = Number(up.dataset.moveUp);
        if (i > 0) {
          const tmp = state.visualStops[i - 1];
          state.visualStops[i - 1] = state.visualStops[i];
          state.visualStops[i] = tmp;
          renderVisualStops();
        }
        return;
      }
      const down = e.target.closest('[data-move-down]');
      if (down) {
        const i = Number(down.dataset.moveDown);
        if (i < state.visualStops.length - 1) {
          const tmp = state.visualStops[i + 1];
          state.visualStops[i + 1] = state.visualStops[i];
          state.visualStops[i] = tmp;
          renderVisualStops();
        }
        return;
      }
      const rem = e.target.closest('[data-remove-stop]');
      if (rem) {
        state.visualStops.splice(Number(rem.dataset.removeStop), 1);
        renderVisualStops();
      }
    });

    visualList.addEventListener('dragstart', function (e) {
      const row = e.target.closest('.visual-stop-row');
      if (!row) return;
      state.dragIndex = Number(row.dataset.stopIdx);
      row.classList.add('dragging');
    });
    visualList.addEventListener('dragend', function (e) {
      const row = e.target.closest('.visual-stop-row');
      if (row) row.classList.remove('dragging');
      state.dragIndex = null;
    });
    visualList.addEventListener('dragover', function (e) {
      e.preventDefault();
    });
    visualList.addEventListener('drop', function (e) {
      e.preventDefault();
      const targetRow = e.target.closest('.visual-stop-row');
      if (!targetRow || state.dragIndex == null) return;
      const toIdx = Number(targetRow.dataset.stopIdx);
      if (toIdx === state.dragIndex) return;
      const moved = state.visualStops.splice(state.dragIndex, 1)[0];
      state.visualStops.splice(toIdx, 0, moved);
      state.dragIndex = null;
      renderVisualStops();
    });

    // 設定彈窗
    document.getElementById('btnCloseSettingsModal').addEventListener('click', closeSettingsModal);
    document.getElementById('settingsModalBackdrop').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeSettingsModal();
    });
    document.getElementById('btnSaveAndTestSettings').addEventListener('click', handleSaveAndTestSettings);
    document.getElementById('btnCopyConfigJs').addEventListener('click', handleCopyConfigJs);

    // 確認刪除彈窗
    document.getElementById('btnCloseConfirmModal').addEventListener('click', closeConfirmModal);
    document.getElementById('btnCancelConfirm').addEventListener('click', closeConfirmModal);
    document.getElementById('btnDoConfirm').addEventListener('click', async function () {
      if (!state.confirmCallback) return;
      const btn = document.getElementById('btnDoConfirm');
      btn.disabled = true;
      btn.textContent = '⏳ 正在刪除...';
      try {
        await state.confirmCallback();
        closeConfirmModal();
      } catch (err) {
        if (err.message !== 'NO_GAS_URL') showToast('刪除失敗：' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '確認刪除並同步試算表';
      }
    });

    // 快捷鍵：/ 聚焦搜尋、Esc 關閉抽屜/彈窗
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeRoadDrawer();
        closeShiftDrawer();
        closeSettingsModal();
        closeConfirmModal();
        pickerDropdown.classList.add('hidden');
        return;
      }
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        if (state.activeView === 'roads') document.getElementById('roadSearchInput').focus();
        else if (state.activeView === 'shifts') document.getElementById('shiftSearchInput').focus();
      }
    });
  }

  // =========================================================================
  // 15. 啟動初始化
  // =========================================================================
  function init() {
    updateSheetLinks();
    bindEvents();

    if (!state.config.gasWebAppUrl) {
      showEmptySetup(true);
      setSyncUI('idle', '尚未連線試算表', '請點下方「設定」貼上 GAS 網址');
      return;
    }

    const hadCache = loadInitialCacheIfAvailable();
    if (hadCache) {
      switchView('roads', true);
      setSyncUI('syncing', '正在檢查試算表更新...', '已載入本機快取');
    }
    apiFetchAll(hadCache);
  }

  init();
})();
