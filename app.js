(function () {
  'use strict';

  // =========================================================================
  // 1. 設定與快取（程式碼內零硬編碼業務資料，全走 Google 試算表）
  // =========================================================================
  const STORAGE_KEYS = {
    CONFIG: 'ts_lookup_cfg_v2',
    CACHE: 'ts_lookup_cache_v2',
    RECENT: 'ts_lookup_recent_v1'
  };

  // 預設地區對照表（編輯時直接選地區即可，自動帶出對應區域代號）
  const PRESET_ZONES = [
    { code: '0A100', name: '西門地區' },
    { code: '0A200', name: '南陽地區' },
    { code: '0A600', name: '大同中山區' },
    { code: '0C500', name: '古亭地區' },
    { code: '0F200', name: '大同區' },
    { code: '01214', name: '12-14(萬華區)' }
  ];

  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch (e) { /* ignore */ }
  }

  function safeRemove(key) {
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  function loadConfig() {
    const fileCfg = window.APP_CONFIG || {};
    let saved = {};
    try {
      const raw = safeGet(STORAGE_KEYS.CONFIG);
      if (raw) saved = JSON.parse(raw);
    } catch (e) { /* ignore */ }

    // 支援透過網址 #gas=...&key=...（不經伺服器紀錄）或 ?gas=... 一次性匯入並立即清除網址列
    let hashGas = '';
    let hashKey = '';
    if (window.location.hash && window.location.hash.length > 1) {
      const hp = new URLSearchParams(window.location.hash.slice(1));
      hashGas = (hp.get('gas') || '').trim();
      hashKey = (hp.get('key') || '').trim();
    }
    const qp = new URLSearchParams(window.location.search);
    const paramGas = (hashGas || qp.get('gas') || '').trim();
    const paramKey = (hashKey || qp.get('key') || '').trim();

    const cfg = {
      spreadsheetId: (saved.spreadsheetId || fileCfg.spreadsheetId || '').trim(),
      gasWebAppUrl: (paramGas || saved.gasWebAppUrl || fileCfg.gasWebAppUrl || '').trim(),
      apiKey: (paramKey || saved.apiKey || fileCfg.apiKey || '').trim(),
      roadsSheetName: (saved.roadsSheetName || fileCfg.roadsSheetName || '路段總表').trim(),
      shiftsSheetName: (saved.shiftsSheetName || fileCfg.shiftsSheetName || '班別路線').trim()
    };

    if (paramGas || paramKey) {
      safeSet(STORAGE_KEYS.CONFIG, JSON.stringify(cfg));
      try {
        window.history.replaceState(null, '', window.location.pathname);
      } catch (e) { /* ignore */ }
    }
    return cfg;
  }

  function saveConfig(cfg) {
    safeSet(STORAGE_KEYS.CONFIG, JSON.stringify(cfg));
    state.config = cfg;
    updateSheetLink();
  }

  // =========================================================================
  // 2. 狀態管理
  // =========================================================================
  const state = {
    config: loadConfig(),
    roads: [],
    shifts: [],
    zones: [],
    updatedAt: null,
    activeTab: 'roads',     // roads | shifts
    editMode: false,        // 預設關閉，避免查詢時誤觸編輯

    // 路段查詢條件
    roadQuery: '',
    roadZone: 'all',
    roadVehicle: 'all',
    roadDay: 'all',         // all | weekday | saturday | sunday
    roadLimit: 60,
    browseAllRoads: false,  // 預設清爽待搜，點「展開瀏覽全部」才顯示完整列表
    recentSearches: loadRecentSearches(),

    // 班別路線條件
    shiftQuery: '',
    shiftGroup: 'all',
    shiftDay: 'all',        // all | weekday | saturday | sunday
    focusedShiftId: null,   // 從路段卡片點班別跳過來的聚焦班別
    highlightRoadName: null,

    // 班別視覺化編輯器狀態
    shiftEditorMode: 'visual',
    visualStops: [],
    dragIndex: null,

    // 編輯路段時暫存原本路名與關聯班別數（用於改名提醒）
    editingRoadOrigName: '',
    editingRoadShiftCount: 0,

    // 刪除確認
    confirmCallback: null
  };

  // =========================================================================
  // 3. 智慧文字容錯與雙向關聯引擎
  // =========================================================================
  const REGION_TAGS = ['大同區', '大同地區', '大同中山區', '南陽地區', '西門地區', '古亭地區'];
  const PAREN_NOTE_KEYWORDS = [
    '智慧', '計程車', '不開', '週六不收費', '週日', '計次', '卸貨',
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

  function normalizeDayType(dayType, name) {
    const dt = String(dayType || '').trim();
    const nm = String(name || '').trim();
    if (dt === '週日' || dt === '星期日' || dt === '周日' || nm.includes('週日') || nm.includes('星期日')) return '週日';
    if (dt === '週六' || dt === '星期六' || dt === '周六' || nm.includes('週六') || nm.includes('星期六')) return '週六';
    return '平日';
  }

  function dayClass(dayType) {
    if (dayType === '週日') return 'sunday';
    if (dayType === '週六') return 'saturday';
    return 'weekday';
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
    let regionPrefix = '';

    if (text.includes('週六不收費')) notes.push('週六不收費');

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
      note: Array.from(new Set(notes)).join('・')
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
      r.sundayShifts = [];
      r.derivedNotes = r.note ? [r.note] : [];

      const zKey = r.zoneName || r.zoneCode || '未分類';
      if (!zoneMap.has(zKey)) {
        zoneMap.set(zKey, { code: r.zoneCode || '', name: r.zoneName || '未分類', count: 0 });
      }
      zoneMap.get(zKey).count++;
    });

    state.zones = Array.from(zoneMap.values());

    state.shifts.forEach(function (s) {
      s.dayType = normalizeDayType(s.dayType || (s.isSunday ? '週日' : (s.isSaturday ? '週六' : '平日')), s.name);
      s.isSaturday = s.dayType === '週六';
      s.isSunday = s.dayType === '週日';
      const gm = (s.name || '').match(/([A-E])/i);
      s.group = gm ? gm[1].toUpperCase() : 'OTHER';
      s.parsedItems = [];
      const areaNames = new Set();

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
          s.parsedItems.push({
            cleanName: expName,
            note: info.note,
            matchedRoads: matches
          });

          matches.forEach(function (r) {
            if (r.zoneName) areaNames.add(r.zoneName);
            const entry = { id: s.id, name: s.name, dayType: s.dayType };
            if (s.dayType === '週日') {
              if (!r.sundayShifts.some(function (x) { return x.id === s.id; })) r.sundayShifts.push(entry);
            } else if (s.dayType === '週六') {
              if (!r.saturdayShifts.some(function (x) { return x.id === s.id; })) r.saturdayShifts.push(entry);
            } else {
              if (!r.weekdayShifts.some(function (x) { return x.id === s.id; })) r.weekdayShifts.push(entry);
            }
            if (info.note && !r.derivedNotes.includes(info.note)) {
              r.derivedNotes.push(info.note);
            }
          });
        });
      });

      s.areasSummary = Array.from(areaNames);
    });
  }

  // =========================================================================
  // 4. Google Apps Script 即時讀寫層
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

  function setAuthenticatedNavVisible(visible) {
    document.getElementById('modeTabsNav').classList.toggle('hidden', !visible);
    document.getElementById('btnToggleEdit').classList.toggle('hidden', !visible);
  }

  function showLoginGate(errorMessage) {
    setSyncStatus('idle', '尚未登入連線');
    setAuthenticatedNavVisible(false);
    document.getElementById('loadingBox').classList.add('hidden');
    document.getElementById('panel-roads').classList.add('hidden');
    document.getElementById('panel-shifts').classList.add('hidden');
    document.getElementById('editBar').classList.add('hidden');
    document.getElementById('emptySetupBox').classList.remove('hidden');
    document.getElementById('loginGasUrl').value = state.config.gasWebAppUrl || '';
    document.getElementById('loginApiKey').value = state.config.apiKey || '';
    const errEl = document.getElementById('loginErrorMsg');
    if (errorMessage) {
      errEl.className = 'test-result err';
      errEl.textContent = errorMessage;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  async function apiFetchAll(silent) {
    if (!state.config.gasWebAppUrl) {
      showLoginGate('');
      return;
    }

    document.getElementById('emptySetupBox').classList.add('hidden');
    document.getElementById('errorBar').classList.add('hidden');
    setSyncStatus('syncing', '正在同步 Google 試算表...');
    if (!silent && state.roads.length === 0) {
      document.getElementById('loadingBox').classList.remove('hidden');
      document.getElementById('panel-roads').classList.add('hidden');
    }

    try {
      const res = await fetch(buildGasGetUrl('getAll'), { method: 'GET', redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data.ok) {
        if ((data.error || '').includes('口令')) {
          safeRemove(STORAGE_KEYS.CACHE);
          state.roads = [];
          state.shifts = [];
          showLoginGate('🔒 ' + data.error);
          return;
        }
        throw new Error(data.error || '讀取失敗');
      }

      state.roads = Array.isArray(data.roads) ? data.roads : [];
      state.shifts = Array.isArray(data.shifts) ? data.shifts : [];
      state.updatedAt = data.updatedAt || new Date().toISOString();
      if (data.spreadsheetId) {
        state.config.spreadsheetId = data.spreadsheetId;
        saveConfig(state.config);
      }

      persistCache();
      setAuthenticatedNavVisible(true);
      setSyncStatus('online', 'Google 試算表已同步 · ' + formatTime(state.updatedAt));
      document.getElementById('loadingBox').classList.add('hidden');
      renderAll();
      switchTab(state.activeTab);
      if (state.activeTab === 'roads' && !state.roadQuery) {
        setTimeout(function () {
          const inp = document.getElementById('roadSearchInput');
          if (inp) inp.focus();
        }, 40);
      }
      if (!silent) showToast('已同步最新資料（' + state.roads.length + ' 路段 / ' + state.shifts.length + ' 班別）', 'success');
    } catch (err) {
      document.getElementById('loadingBox').classList.add('hidden');
      setSyncStatus('error', '試算表同步失敗');
      document.getElementById('errorBarText').textContent = '無法連線 Google 試算表：' + (err.message || err);
      document.getElementById('errorBar').classList.remove('hidden');
      if (state.roads.length > 0) {
        renderAll();
        switchTab(state.activeTab);
      } else {
        showLoginGate('無法連線至試算表：' + (err.message || err));
      }
    }
  }

  async function apiMutate(action, payloadOrId) {
    if (!state.config.gasWebAppUrl) {
      openSettingsModal();
      throw new Error('NO_GAS_URL');
    }
    setSyncStatus('syncing', '正在寫入 Google 試算表...');
    const body = {
      action: action,
      roadsSheet: state.config.roadsSheetName || '路段總表',
      shiftsSheet: state.config.shiftsSheetName || '班別路線',
      key: state.config.apiKey || ''
    };
    if (typeof payloadOrId === 'string') body.id = payloadOrId;
    else body.payload = payloadOrId;

    const res = await fetch(state.config.gasWebAppUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data.ok) {
      setSyncStatus('error', '寫入試算表失敗');
      throw new Error(data.error || '寫入失敗');
    }

    state.updatedAt = data.updatedAt || new Date().toISOString();
    setSyncStatus('online', '已即時寫入試算表 · ' + formatTime(state.updatedAt));
    return data;
  }

  function persistCache() {
    safeSet(STORAGE_KEYS.CACHE, JSON.stringify({
      roads: state.roads,
      shifts: state.shifts,
      updatedAt: state.updatedAt
    }));
  }

  function loadCache() {
    if (!state.config.gasWebAppUrl) return false;
    try {
      const raw = safeGet(STORAGE_KEYS.CACHE);
      if (!raw) return false;
      const d = JSON.parse(raw);
      if (Array.isArray(d.roads) && d.roads.length > 0) {
        state.roads = d.roads;
        state.shifts = Array.isArray(d.shifts) ? d.shifts : [];
        state.updatedAt = d.updatedAt || null;
        setAuthenticatedNavVisible(true);
        renderAll();
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  // =========================================================================
  // 5. UI 共用工具
  // =========================================================================
  function formatTime(iso) {
    if (!iso) return '剛剛';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '剛剛';
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function setSyncStatus(status, text) {
    const dot = document.getElementById('syncDot');
    dot.className = 'sync-dot ' + (status === 'idle' ? '' : status);
    document.getElementById('syncText').textContent = text;
  }

  function updateSheetLink() {
    const sid = state.config.spreadsheetId;
    const link = document.getElementById('openSheetLink');
    if (sid) {
      link.href = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sid) + '/edit';
      link.classList.remove('hidden');
    } else {
      link.classList.add('hidden');
    }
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
    }, 2600);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast('✓ 已複製' + (label || '') + '：' + text, 'success');
  }

  function switchTab(tab) {
    if (!state.config.gasWebAppUrl) return;
    state.activeTab = tab;
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.getElementById('panel-roads').classList.toggle('hidden', tab !== 'roads');
    document.getElementById('panel-shifts').classList.toggle('hidden', tab !== 'shifts');
    if (tab === 'shifts') renderShifts();
  }

  function setEditMode(on) {
    if (on && !state.config.gasWebAppUrl) {
      showToast('請先完成內部連線登入', 'error');
      return;
    }
    state.editMode = on;
    const btn = document.getElementById('btnToggleEdit');
    btn.classList.toggle('active', on);
    document.getElementById('editToggleIcon').textContent = on ? '✓' : '✏️';
    document.getElementById('editToggleLabel').textContent = on ? '完成編輯' : '編輯資料';
    document.getElementById('editBar').classList.toggle('hidden', !on);
    renderRoads();
    renderShifts();
  }

  function renderAll() {
    rebuildRelationships();
    document.getElementById('tabRoadCount').textContent = state.roads.length;
    document.getElementById('tabShiftCount').textContent = state.shifts.length;
    renderZoneChips();
    renderRoads();
    renderShifts();
  }

  // =========================================================================
  // 6. 分頁 1：路段查詢渲染
  // =========================================================================
  function renderZoneChips() {
    const wrap = document.getElementById('roadZoneChips');
    const html = [
      '<button type="button" class="zone-chip ' + (state.roadZone === 'all' ? 'active' : '') + '" data-zone="all">全部地區<span class="cnt">(' + state.roads.length + ')</span></button>'
    ];
    state.zones.forEach(function (z) {
      const active = state.roadZone === z.name ? 'active' : '';
      html.push(
        '<button type="button" class="zone-chip ' + active + '" data-zone="' + escapeHtml(z.name) + '" title="' + escapeHtml(z.code) + '">' +
        escapeHtml(z.name) + '<span class="cnt">(' + z.count + ')</span></button>'
      );
    });
    wrap.innerHTML = html.join('');
  }

  function loadRecentSearches() {
    try {
      const raw = safeGet(STORAGE_KEYS.RECENT);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(0, 8) : [];
    } catch (e) { return []; }
  }

  function recordRecentSearch(term) {
    const t = String(term || '').trim();
    if (t.length < 2) return;
    const next = [t].concat(state.recentSearches.filter(function (x) { return x !== t; })).slice(0, 8);
    state.recentSearches = next;
    safeSet(STORAGE_KEYS.RECENT, JSON.stringify(next));
  }

  let recentDebounceTimer = null;

  function renderIdlePanel() {
    const recentSec = document.getElementById('recentSection');
    const recentChips = document.getElementById('recentChips');
    const examplesSec = document.getElementById('idleExamplesSection');
    const browseBtn = document.getElementById('btnBrowseAllRoads');

    browseBtn.textContent = '📂 展開瀏覽全部 ' + state.roads.length + ' 筆路段';

    if (state.recentSearches.length > 0) {
      recentChips.innerHTML = state.recentSearches.map(function (term) {
        return '<button type="button" class="recent-chip" data-try-query="' + escapeHtml(term) + '">' + escapeHtml(term) + '</button>';
      }).join('');
      recentSec.classList.remove('hidden');
      examplesSec.classList.add('hidden');
    } else {
      recentSec.classList.add('hidden');
      examplesSec.classList.remove('hidden');
    }
  }

  function renderRoads() {
    const q = state.roadQuery.trim();
    const normQ = normalizeText(q);
    const normCodeQ = normalizeCode(q);

    document.getElementById('btnClearRoadSearch').classList.toggle('hidden', !q);

    const hasFilter = Boolean(q || state.roadZone !== 'all' || state.roadVehicle !== 'all' || state.roadDay !== 'all');
    const idlePanel = document.getElementById('roadIdlePanel');
    const grid = document.getElementById('roadsGrid');
    const moreWrap = document.getElementById('roadsLoadMoreWrap');
    const shortcutBar = document.getElementById('shiftShortcutBar');

    // 預設清爽待搜狀態：沒有輸入關鍵字、沒選篩選、也沒按「展開瀏覽全部」時不鋪滿卡片
    if (!hasFilter && !state.browseAllRoads) {
      shortcutBar.classList.add('hidden');
      grid.classList.add('hidden');
      moreWrap.classList.add('hidden');
      document.getElementById('roadCountText').innerHTML = '資料庫共 <strong>' + state.roads.length + '</strong> 筆路段（輸入即可查詢）';
      document.getElementById('btnResetRoadFilters').classList.add('hidden');
      renderIdlePanel();
      idlePanel.classList.remove('hidden');
      return;
    }

    idlePanel.classList.add('hidden');
    grid.classList.remove('hidden');

    // 若搜尋字命中某班別（如 A1++），在上方提供一鍵查看該班整條路線
    if (q) {
      const matchedShifts = state.shifts.filter(function (s) {
        return normalizeText(s.name).includes(normQ);
      }).slice(0, 6);
      if (matchedShifts.length > 0) {
        shortcutBar.innerHTML =
          '<span>📋 找到符合的班別路線，點擊直接查看完整路段：</span>' +
          '<div class="shortcut-pills">' +
            matchedShifts.map(function (s) {
              return '<button type="button" class="shift-pill ' + dayClass(s.dayType) + '" data-jump-shift="' + escapeHtml(s.id) + '">' +
                escapeHtml(s.dayType + ' ' + s.name) + '（' + s.parsedItems.length + ' 路段）→</button>';
            }).join('') +
          '</div>';
        shortcutBar.classList.remove('hidden');
      } else {
        shortcutBar.classList.add('hidden');
      }
    } else {
      shortcutBar.classList.add('hidden');
    }

    const filtered = state.roads.filter(function (r) {
      if (state.roadZone !== 'all' && r.zoneName !== state.roadZone) return false;
      if (state.roadVehicle !== 'all' && r.vehicleLabel !== state.roadVehicle) return false;

      if (state.roadDay === 'weekday' && r.weekdayShifts.length === 0) return false;
      if (state.roadDay === 'saturday' && r.saturdayShifts.length === 0) return false;
      if (state.roadDay === 'sunday' && r.sundayShifts.length === 0) return false;

      if (q) {
        const hitCode = r.normCode.includes(normCodeQ);
        const hitName = r.normName.includes(normQ);
        const hitZone = normalizeText(r.zoneCode + r.zoneName).includes(normQ);
        const hitNote = normalizeText(r.derivedNotes.join(' ')).includes(normQ);
        const allShifts = r.weekdayShifts.concat(r.saturdayShifts, r.sundayShifts);
        const hitShift = allShifts.some(function (s) { return normalizeText(s.name).includes(normQ); });
        if (!hitCode && !hitName && !hitZone && !hitNote && !hitShift) return false;
      }
      return true;
    });

    // 若輸入完整代號，精準匹配的排在最前面
    if (q) {
      filtered.sort(function (a, b) {
        const aExact = a.normCode === normCodeQ ? 1 : 0;
        const bExact = b.normCode === normCodeQ ? 1 : 0;
        return bExact - aExact;
      });
    }

    document.getElementById('roadCountText').innerHTML = '共找到 <strong>' + filtered.length + '</strong> 筆路段';
    const resetBtn = document.getElementById('btnResetRoadFilters');
    resetBtn.textContent = (!hasFilter && state.browseAllRoads) ? '收合列表' : '重設篩選';
    resetBtn.classList.toggle('hidden', !hasFilter && !state.browseAllRoads);

    if (filtered.length === 0) {
      const sundayHint = state.roadDay === 'sunday'
        ? '<p>目前尚無「週日」排入的路段。點右上角「✏️ 編輯資料」→「＋ 新增班別」選擇「週日」即可新增！</p>'
        : '<p>找不到符合條件的路段，試著換個關鍵字或點「重設篩選」。</p>';
      grid.innerHTML = '<div class="empty-state">' + sundayHint +
        (state.roadDay === 'sunday' && state.editMode ? '<button type="button" class="btn btn-primary btn-sm" id="btnQuickAddSunday">＋ 立即新增週日班別</button>' : '') +
        '</div>';
      document.getElementById('roadsLoadMoreWrap').classList.add('hidden');
      return;
    }

    const visible = filtered.slice(0, state.roadLimit);
    grid.innerHTML = visible.map(function (r) {
      const shiftBtns = []
        .concat(r.weekdayShifts.map(function (s) {
          return '<button type="button" class="shift-pill weekday" data-jump-shift="' + escapeHtml(s.id) + '" data-hl-road="' + escapeHtml(r.name) + '">平日 · ' + escapeHtml(s.name) + '</button>';
        }))
        .concat(r.saturdayShifts.map(function (s) {
          const label = s.name.includes('週六') ? s.name : ('週六 · ' + s.name);
          return '<button type="button" class="shift-pill saturday" data-jump-shift="' + escapeHtml(s.id) + '" data-hl-road="' + escapeHtml(r.name) + '">' + escapeHtml(label) + '</button>';
        }))
        .concat(r.sundayShifts.map(function (s) {
          const label = s.name.includes('週日') ? s.name : ('週日 · ' + s.name);
          return '<button type="button" class="shift-pill sunday" data-jump-shift="' + escapeHtml(s.id) + '" data-hl-road="' + escapeHtml(r.name) + '">' + escapeHtml(label) + '</button>';
        }));

      const shiftsHtml = shiftBtns.length
        ? shiftBtns.join('')
        : '<span class="no-shift-hint">目前尚無對應班別</span>';

      const noteHtml = r.derivedNotes.length
        ? '<div class="road-note-box">📌 ' + escapeHtml(r.derivedNotes.join(' / ')) + '</div>'
        : '';

      const editFooter = state.editMode
        ? '<div class="card-edit-footer">' +
            '<button type="button" class="btn btn-secondary btn-xs" data-edit-road="' + escapeHtml(r.id) + '">✏️ 編輯</button>' +
            '<button type="button" class="btn btn-danger-soft btn-xs" data-delete-road="' + escapeHtml(r.id) + '">🗑️ 刪除</button>' +
          '</div>'
        : '';

      const zoneLabel = r.zoneName + (r.zoneCode ? ' (' + r.zoneCode + ')' : '');
      return (
        '<article class="road-card">' +
          '<div class="road-card-head">' +
            '<button type="button" class="code-pill" data-copy-code="' + escapeHtml(r.code) + '" title="點擊複製路段代號">' +
              escapeHtml(r.code) + '<span class="copy-icon">⧉</span>' +
            '</button>' +
            '<div class="meta-badges">' +
              '<span class="area-badge">📍 ' + escapeHtml(zoneLabel) + '</span>' +
              '<span class="veh-badge ' + vehicleClass(r.vehicleLabel) + '">' + vehicleIcon(r.vehicleLabel) + ' ' + escapeHtml(r.vehicleLabel) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="road-title">' + escapeHtml(r.name) + '</div>' +
          '<div class="road-shifts-area">' + shiftsHtml + '</div>' +
          noteHtml +
          editFooter +
        '</article>'
      );
    }).join('');

    if (filtered.length > visible.length) {
      moreWrap.classList.remove('hidden');
      document.getElementById('btnLoadMoreRoads').textContent = '顯示更多路段（還有 ' + (filtered.length - visible.length) + ' 筆）';
    } else {
      moreWrap.classList.add('hidden');
    }
  }

  // =========================================================================
  // 7. 分頁 2：班別路線渲染
  // =========================================================================
  function renderShifts() {
    const q = state.shiftQuery.trim();
    const normQ = normalizeText(q);
    document.getElementById('btnClearShiftSearch').classList.toggle('hidden', !q);

    const focusBar = document.getElementById('focusShiftBar');
    let list;
    if (state.focusedShiftId) {
      list = state.shifts.filter(function (s) { return s.id === state.focusedShiftId; });
      if (list.length > 0) {
        document.getElementById('focusShiftText').innerHTML = '📌 正在檢視班別：<strong>' + escapeHtml(list[0].name) + '</strong>（' + escapeHtml(list[0].dayType) + '）';
        focusBar.classList.remove('hidden');
      } else {
        state.focusedShiftId = null;
        focusBar.classList.add('hidden');
        list = state.shifts;
      }
    } else {
      focusBar.classList.add('hidden');
      list = state.shifts.filter(function (s) {
        if (state.shiftGroup !== 'all' && s.group !== state.shiftGroup) return false;
        if (state.shiftDay === 'weekday' && s.dayType !== '平日') return false;
        if (state.shiftDay === 'saturday' && s.dayType !== '週六') return false;
        if (state.shiftDay === 'sunday' && s.dayType !== '週日') return false;

        if (q) {
          const hitName = normalizeText(s.name).includes(normQ);
          const hitNote = normalizeText(s.note).includes(normQ);
          const hitRoute = normalizeText(s.routeContent).includes(normQ);
          const hitCode = s.parsedItems.some(function (item) {
            return item.matchedRoads.some(function (r) { return r.normCode.includes(normalizeCode(q)); });
          });
          if (!hitName && !hitNote && !hitRoute && !hitCode) return false;
        }
        return true;
      });
    }

    const hasFilter = Boolean(q || state.shiftGroup !== 'all' || state.shiftDay !== 'all' || state.focusedShiftId);
    document.getElementById('shiftCountText').innerHTML = '共 <strong>' + list.length + '</strong> 個班別路線';
    document.getElementById('btnResetShiftFilters').classList.toggle('hidden', !hasFilter);

    const grid = document.getElementById('shiftsGrid');
    if (list.length === 0) {
      const msg = state.shiftDay === 'sunday'
        ? '<p>目前尚未建立「週日」班別路線。點右上角「✏️ 編輯資料」→「＋ 新增班別」並選擇日別「週日」即可新增！</p>'
        : '<p>找不到符合條件的班別路線。</p>';
      grid.innerHTML = '<div class="empty-state">' + msg +
        (state.shiftDay === 'sunday' && state.editMode ? '<button type="button" class="btn btn-primary btn-sm" id="btnQuickAddSunday2">＋ 新增週日班別</button>' : '') +
        '</div>';
      return;
    }

    grid.innerHTML = list.map(function (s) {
      const items = Array.isArray(s.parsedItems) ? s.parsedItems : [];
      const areas = Array.isArray(s.areasSummary) ? s.areasSummary : [];
      const multiArea = areas.length > 1;
      const headerAreaChip = areas.length === 1
        ? '<span class="header-chip">📍 ' + escapeHtml(areas[0]) + '</span>'
        : '';

      const handoverHtml = s.note
        ? '<div class="shift-handover">📌 ' + escapeHtml(s.note) + '</div>'
        : '';

      const stopsHtml = items.map(function (item) {
        const isHl = state.highlightRoadName && normalizeText(item.cleanName) === normalizeText(state.highlightRoadName);
        const noteTag = item.note ? '<span class="inline-note">' + escapeHtml(item.note) + '</span>' : '';

        if (item.matchedRoads.length === 0) {
          return (
            '<div class="shift-stop-row ' + (isHl ? 'highlight-stop' : '') + '">' +
              '<div class="stop-left"><div class="stop-name-line"><strong>' + escapeHtml(item.cleanName) + '</strong>' + noteTag + '</div></div>' +
              '<div class="stop-right"><span class="unmatched-tag">未對照代號</span></div>' +
            '</div>'
          );
        }

        const r = item.matchedRoads[0];
        const codesHtml = item.matchedRoads.map(function (mr) {
          return '<button type="button" class="code-pill code-pill-sm" data-copy-code="' + escapeHtml(mr.code) + '" title="點擊複製路段代號">' +
            escapeHtml(mr.code) + '<span class="copy-icon">⧉</span></button>';
        }).join('');

        const areaTag = multiArea
          ? '<span class="area-badge area-badge-green">' + escapeHtml(r.zoneName) + '</span>'
          : '';

        return (
          '<div class="shift-stop-row ' + (isHl ? 'highlight-stop' : '') + '">' +
            '<div class="stop-left">' +
              '<div class="stop-name-line">' +
                '<button type="button" class="stop-name-btn" data-search-road="' + escapeHtml(r.code) + '" title="點此查詢此路段詳細資訊">' + escapeHtml(item.cleanName) + '</button>' +
                noteTag +
              '</div>' +
            '</div>' +
            '<div class="stop-right">' +
              '<span class="veh-badge ' + vehicleClass(r.vehicleLabel) + '">' + vehicleIcon(r.vehicleLabel) + ' ' + escapeHtml(r.vehicleLabel) + '</span>' +
              codesHtml +
              areaTag +
            '</div>' +
          '</div>'
        );
      }).join('');

      const footerHtml = state.editMode
        ? '<div class="shift-card-footer">' +
            '<button type="button" class="btn btn-secondary btn-xs" data-edit-shift="' + escapeHtml(s.id) + '">✏️ 編輯班別</button>' +
            '<button type="button" class="btn btn-danger-soft btn-xs" data-delete-shift="' + escapeHtml(s.id) + '">🗑️ 刪除班別</button>' +
          '</div>'
        : '';

      return (
        '<article class="shift-card">' +
          '<div class="shift-card-header">' +
            '<div class="shift-card-title-group">' +
              '<h3>' + escapeHtml(s.name) + '</h3>' +
              '<span class="header-chip">' + items.length + ' 路段</span>' +
              headerAreaChip +
            '</div>' +
            '<span class="day-badge ' + dayClass(s.dayType) + '">' + escapeHtml(s.dayType) + '</span>' +
          '</div>' +
          handoverHtml +
          '<div class="shift-stops-list">' + (stopsHtml || '<div style="padding:18px 0;color:#94a3b8;text-align:center;">尚無路段</div>') + '</div>' +
          footerHtml +
        '</article>'
      );
    }).join('');
  }

  // =========================================================================
  // 8. 路段新增 / 編輯抽屜（直接選地區，免輸入區域代號）
  // =========================================================================
  function getAvailableZones() {
    const map = new Map();
    PRESET_ZONES.forEach(function (z) { map.set(z.name, z); });
    state.zones.forEach(function (z) {
      if (z.name && !map.has(z.name)) map.set(z.name, { code: z.code || '', name: z.name });
    });
    return Array.from(map.values());
  }

  function populateZoneSelect(selectedName) {
    const sel = document.getElementById('rfZoneSelect');
    const zones = getAvailableZones();
    sel.innerHTML = zones.map(function (z) {
      const label = z.name + (z.code ? '（' + z.code + '）' : '');
      return '<option value="' + escapeHtml(z.name) + '" data-code="' + escapeHtml(z.code) + '">' + escapeHtml(label) + '</option>';
    }).join('') + '<option value="__CUSTOM__">＋ 新增其他地區...</option>';

    if (selectedName && zones.some(function (z) { return z.name === selectedName; })) {
      sel.value = selectedName;
    } else if (state.roadZone !== 'all' && zones.some(function (z) { return z.name === state.roadZone; })) {
      sel.value = state.roadZone;
    }
    toggleCustomZoneFields();
  }

  function toggleCustomZoneFields() {
    const isCustom = document.getElementById('rfZoneSelect').value === '__CUSTOM__';
    document.getElementById('customZoneFields').classList.toggle('hidden', !isCustom);
    document.getElementById('rfCustomZoneName').required = isCustom;
  }

  function checkRoadCodeDuplicate() {
    const curId = document.getElementById('roadFormId').value.trim();
    const rawCode = document.getElementById('rfCode').value.trim();
    const warnEl = document.getElementById('rfDupCodeWarn');
    if (!rawCode) {
      warnEl.classList.add('hidden');
      return;
    }
    const norm = normalizeCode(rawCode);
    const dups = state.roads.filter(function (r) {
      return r.id !== curId && normalizeCode(r.code) === norm;
    });
    if (dups.length > 0) {
      const names = dups.map(function (d) { return d.name + '（' + d.zoneName + '）'; }).join('、');
      warnEl.textContent = '⚠️ 注意：代號「' + rawCode + '」已存在於：' + names + '，請確認是否重複建立。';
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function checkRoadRenameWarning() {
    const warnEl = document.getElementById('rfRenameWarn');
    if (!state.editingRoadOrigName || state.editingRoadShiftCount === 0) {
      warnEl.classList.add('hidden');
      return;
    }
    const curName = document.getElementById('rfName').value.trim();
    if (curName && normalizeText(curName) !== normalizeText(state.editingRoadOrigName)) {
      warnEl.textContent = '💡 提醒：此路段目前關聯 ' + state.editingRoadShiftCount + ' 個班別。若更改路名，儲存後請一併檢查相關班別是否需要同步修改，以免代號配對中斷。';
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function openRoadDrawer(road) {
    const isEdit = Boolean(road);
    document.getElementById('roadDrawerTitle').textContent = isEdit ? '編輯路段' : '新增路段';
    document.getElementById('roadFormId').value = isEdit ? road.id : '';
    populateZoneSelect(isEdit ? road.zoneName : '');
    document.getElementById('rfCustomZoneName').value = '';
    document.getElementById('rfCustomZoneCode').value = '';
    document.getElementById('rfCode').value = isEdit ? road.code : '';
    document.getElementById('rfName').value = isEdit ? road.name : '';
    document.getElementById('rfVehicle').value = isEdit ? road.vehicleLabel : '汽車';
    document.getElementById('rfNote').value = isEdit ? (road.note || '') : '';

    const linkedBox = document.getElementById('rfLinkedShiftsBox');
    if (isEdit) {
      const allLinked = (road.weekdayShifts || []).concat(road.saturdayShifts || [], road.sundayShifts || []);
      state.editingRoadOrigName = road.name || '';
      state.editingRoadShiftCount = allLinked.length;
      if (allLinked.length > 0) {
        const labels = allLinked.map(function (s) { return s.dayType + ' ' + s.name; }).join('、');
        linkedBox.innerHTML = '<strong>📋 目前關聯班別（' + allLinked.length + ' 個）</strong>' + escapeHtml(labels);
        linkedBox.classList.remove('hidden');
      } else {
        linkedBox.classList.add('hidden');
      }
    } else {
      state.editingRoadOrigName = '';
      state.editingRoadShiftCount = 0;
      linkedBox.classList.add('hidden');
    }

    checkRoadCodeDuplicate();
    document.getElementById('rfRenameWarn').classList.add('hidden');

    document.getElementById('roadDrawerBackdrop').classList.remove('hidden');
    setTimeout(function () { document.getElementById(isEdit ? 'rfName' : 'rfCode').focus(); }, 60);
  }

  function closeRoadDrawer() {
    document.getElementById('roadDrawerBackdrop').classList.add('hidden');
  }

  async function handleSaveRoad(e) {
    e.preventDefault();
    const id = document.getElementById('roadFormId').value.trim();
    const sel = document.getElementById('rfZoneSelect');
    let zoneName = '';
    let zoneCode = '';

    if (sel.value === '__CUSTOM__') {
      zoneName = document.getElementById('rfCustomZoneName').value.trim();
      zoneCode = document.getElementById('rfCustomZoneCode').value.trim();
    } else {
      const opt = sel.options[sel.selectedIndex];
      zoneName = sel.value;
      zoneCode = (opt && opt.dataset.code) || '';
    }

    const payload = {
      id: id,
      zoneCode: zoneCode,
      zoneName: zoneName,
      code: document.getElementById('rfCode').value.trim(),
      name: document.getElementById('rfName').value.trim(),
      vehicleLabel: document.getElementById('rfVehicle').value,
      note: document.getElementById('rfNote').value.trim()
    };

    const btn = document.getElementById('btnSaveRoad');
    btn.disabled = true;
    btn.textContent = '⏳ 寫入試算表中...';
    try {
      const res = await apiMutate(id ? 'updateRoad' : 'addRoad', payload);
      if (id) {
        const idx = state.roads.findIndex(function (r) { return r.id === id; });
        if (idx !== -1) state.roads[idx] = res.record;
      } else {
        state.roads.push(res.record);
      }
      persistCache();
      renderAll();
      closeRoadDrawer();
      showToast(id ? '✅ 已更新路段並寫入 Google 試算表' : '✅ 已新增路段並寫入 Google 試算表', 'success');
    } catch (err) {
      if (err.message !== 'NO_GAS_URL') showToast('儲存失敗：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '💾 儲存到試算表';
    }
  }

  // =========================================================================
  // 9. 班別新增 / 編輯抽屜（支援 平日 / 週六 / 週日 + 視覺化選路）
  // =========================================================================
  function parseRouteToVisualStops(routeContent) {
    const tokens = splitByPlusOutsideParens((routeContent || '').replace(/\r?\n/g, '+'));
    const stops = [];
    tokens.forEach(function (tok) {
      const t = tok.trim();
      if (!t) return;
      const info = extractRoadItemInfo(t);
      if (!info.cleanName) return;
      stops.push({ regionPrefix: info.regionPrefix, name: info.cleanName, note: info.note });
    });
    return stops;
  }

  function serializeVisualStops(stops) {
    return stops
      .filter(function (st) { return st.name && st.name.trim(); })
      .map(function (st) {
        let out = (st.regionPrefix || '') + st.name.trim();
        if (st.note && st.note.trim()) out += '【' + st.note.trim() + '】';
        return out;
      })
      .join('+');
  }

  function openShiftDrawer(shift, defaultDayType) {
    const isEdit = Boolean(shift);
    document.getElementById('shiftDrawerTitle').textContent = isEdit ? '編輯班別：' + shift.name : '新增班別路線';
    document.getElementById('shiftFormId').value = isEdit ? shift.id : '';
    document.getElementById('sfDayType').value = isEdit ? shift.dayType : (defaultDayType || '平日');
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
      listEl.innerHTML = '<div style="text-align:center; padding:22px; color:#64748b; font-size:13px;">尚無路段。請在上方搜尋框點選路段加入。</div>';
      return;
    }
    const normMap = buildNormRoadMap();
    listEl.innerHTML = state.visualStops.map(function (st, idx) {
      const expanded = expandMultiRoads(st.name);
      const codes = [];
      let ok = true;
      expanded.forEach(function (en) {
        const m = matchRoadByName(en, normMap, '');
        if (m.length > 0) codes.push(m[0].code);
        else ok = false;
      });
      const stHtml = ok
        ? '<span class="stop-match-ok">✓ 代號 ' + escapeHtml(codes.join(', ')) + '</span>'
        : '<span class="stop-match-err">⚠ 未配對到總表代號</span>';

      return (
        '<div class="visual-stop-row" draggable="true" data-stop-idx="' + idx + '">' +
          '<span class="drag-handle" title="拖拉排序">⋮⋮</span>' +
          '<div class="stop-name-wrap">' +
            '<input type="text" class="stop-name-input" data-stop-name-idx="' + idx + '" value="' + escapeHtml(st.name) + '" />' +
            stHtml +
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
    const el = document.getElementById('sfLivePreview');
    const tokens = splitByPlusOutsideParens(raw.replace(/\r?\n/g, '+')).map(function (t) { return t.trim(); }).filter(Boolean);
    if (!tokens.length) {
      el.innerHTML = '<span style="color:#64748b;font-size:12px;">輸入路段後將即時顯示配對結果</span>';
      return;
    }
    const normMap = buildNormRoadMap();
    const chips = [];
    tokens.forEach(function (tok) {
      const info = extractRoadItemInfo(tok);
      if (!info.cleanName) return;
      expandMultiRoads(info.cleanName).forEach(function (en) {
        const m = matchRoadByName(en, normMap, '');
        if (m.length > 0) chips.push('<span class="preview-chip ok">✓ ' + escapeHtml(en) + ' (' + escapeHtml(m[0].code) + ')</span>');
        else chips.push('<span class="preview-chip err">⚠ ' + escapeHtml(en) + '</span>');
      });
    });
    el.innerHTML = chips.join('');
  }

  function renderRoadPickerDropdown(query) {
    const dd = document.getElementById('routeRoadPickerDropdown');
    const q = query.trim();
    if (!q) { dd.classList.add('hidden'); return; }
    const nq = normalizeText(q);
    const ncq = normalizeCode(q);
    const hits = state.roads.filter(function (r) {
      return r.normName.includes(nq) || r.normCode.includes(ncq) || normalizeText(r.zoneName).includes(nq);
    }).slice(0, 12);

    if (!hits.length) {
      dd.innerHTML = '<div style="padding:10px 12px;color:#64748b;font-size:12.5px;">找不到「' + escapeHtml(q) + '」— 按 Enter 可直接加入</div>';
    } else {
      dd.innerHTML = hits.map(function (r) {
        return '<button type="button" class="picker-option" data-pick-road="' + escapeHtml(r.name) + '">' +
          '<strong>' + escapeHtml(r.name) + '</strong>' +
          '<span class="picker-meta"><code>' + escapeHtml(r.code) + '</code><span>' + escapeHtml(r.zoneName) + '</span><span>' + escapeHtml(r.vehicleLabel) + '</span></span>' +
        '</button>';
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
      dayType: dayType,
      isSaturday: dayType === '週六',
      isSunday: dayType === '週日',
      name: document.getElementById('sfName').value.trim(),
      note: document.getElementById('sfNote').value.trim(),
      routeContent: routeContent
    };

    const btn = document.getElementById('btnSaveShift');
    btn.disabled = true;
    btn.textContent = '⏳ 寫入試算表中...';
    try {
      const res = await apiMutate(id ? 'updateShift' : 'addShift', payload);
      const savedRec = Object.assign({}, res.record, { dayType: dayType, isSaturday: dayType === '週六', isSunday: dayType === '週日' });
      if (id) {
        const idx = state.shifts.findIndex(function (s) { return s.id === id; });
        if (idx !== -1) state.shifts[idx] = savedRec;
      } else {
        state.shifts.push(savedRec);
      }
      persistCache();
      renderAll();
      closeShiftDrawer();
      showToast(id ? '✅ 已更新班別並寫入 Google 試算表' : '✅ 已新增班別並寫入 Google 試算表', 'success');
    } catch (err) {
      if (err.message !== 'NO_GAS_URL') showToast('儲存失敗：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '💾 儲存到試算表';
    }
  }

  // =========================================================================
  // 10. 刪除確認與設定彈窗
  // =========================================================================
  function openConfirm(title, msg, cb) {
    document.getElementById('confirmModalTitle').textContent = title;
    document.getElementById('confirmModalMsg').textContent = msg;
    state.confirmCallback = cb;
    document.getElementById('confirmModalBackdrop').classList.remove('hidden');
  }
  function closeConfirm() {
    document.getElementById('confirmModalBackdrop').classList.add('hidden');
    state.confirmCallback = null;
  }

  function openSettingsModal() {
    document.getElementById('cfgGasUrl').value = state.config.gasWebAppUrl || '';
    document.getElementById('cfgSpreadsheetId').value = state.config.spreadsheetId || '';
    document.getElementById('cfgApiKey').value = state.config.apiKey || '';
    document.getElementById('settingsTestResult').classList.add('hidden');
    document.getElementById('settingsModalBackdrop').classList.remove('hidden');
  }
  function closeSettingsModal() {
    document.getElementById('settingsModalBackdrop').classList.add('hidden');
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const gasUrl = document.getElementById('loginGasUrl').value.trim();
    const apiKey = document.getElementById('loginApiKey').value.trim();
    const errEl = document.getElementById('loginErrorMsg');
    const btn = document.getElementById('btnLoginConnect');

    if (!gasUrl) {
      errEl.className = 'test-result err';
      errEl.textContent = '請輸入 GAS 網頁應用程式網址（/exec）。';
      errEl.classList.remove('hidden');
      return;
    }

    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = '⏳ 正在驗證連線與口令...';

    const testCfg = Object.assign({}, state.config, { gasWebAppUrl: gasUrl, apiKey: apiKey });
    saveConfig(testCfg);

    try {
      const res = await fetch(buildGasGetUrl('ping'), { method: 'GET', redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '驗證失敗');

      if (data.spreadsheetId) {
        testCfg.spreadsheetId = data.spreadsheetId;
        saveConfig(testCfg);
      }
      await apiFetchAll(false);
    } catch (err) {
      errEl.className = 'test-result err';
      errEl.textContent = '❌ 驗證失敗：' + (err.message || err);
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔓 驗證並連線至 Google 試算表';
    }
  }

  function handleLogoutDevice() {
    safeRemove(STORAGE_KEYS.CONFIG);
    safeRemove(STORAGE_KEYS.CACHE);
    state.config = { spreadsheetId: '', gasWebAppUrl: '', apiKey: '', roadsSheetName: '路段總表', shiftsSheetName: '班別路線' };
    state.roads = [];
    state.shifts = [];
    state.editMode = false;
    document.getElementById('btnToggleEdit').classList.remove('active');
    document.getElementById('editToggleIcon').textContent = '✏️';
    document.getElementById('editToggleLabel').textContent = '編輯資料';
    document.getElementById('tabRoadCount').textContent = '0';
    document.getElementById('tabShiftCount').textContent = '0';
    updateSheetLink();
    closeSettingsModal();
    showLoginGate('');
    showToast('已登出並清除此電腦的連線設定與快取', 'success');
  }

  function handleCopyInviteLink() {
    const gas = document.getElementById('cfgGasUrl').value.trim() || state.config.gasWebAppUrl;
    const key = document.getElementById('cfgApiKey').value.trim() || state.config.apiKey;
    if (!gas) {
      showToast('請先填入 GAS 網址', 'error');
      return;
    }
    const base = window.location.origin + window.location.pathname;
    const hashParams = new URLSearchParams();
    hashParams.set('gas', gas);
    if (key) hashParams.set('key', key);
    copyText(base + '#' + hashParams.toString(), '同事快速連線連結');
  }

  async function handleSaveSettings() {
    const newCfg = Object.assign({}, state.config, {
      gasWebAppUrl: document.getElementById('cfgGasUrl').value.trim(),
      spreadsheetId: document.getElementById('cfgSpreadsheetId').value.trim(),
      apiKey: document.getElementById('cfgApiKey').value.trim()
    });
    const resEl = document.getElementById('settingsTestResult');
    if (!newCfg.gasWebAppUrl) {
      resEl.className = 'test-result err';
      resEl.textContent = '請填入 GAS /exec 網址。';
      resEl.classList.remove('hidden');
      return;
    }
    saveConfig(newCfg);
    resEl.className = 'test-result ok';
    resEl.textContent = '正在驗證連線並載入試算表資料...';
    resEl.classList.remove('hidden');
    await apiFetchAll(false);
    closeSettingsModal();
  }

  // =========================================================================
  // 11. 事件綁定
  // =========================================================================
  function bindEvents() {
    // 頂部兩分頁 & 編輯切換 & 重新同步
    document.querySelectorAll('.mode-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.dataset.tab === 'shifts') state.focusedShiftId = null;
        switchTab(btn.dataset.tab);
      });
    });

    document.getElementById('syncPill').addEventListener('click', function () { apiFetchAll(false); });
    document.getElementById('btnRetrySync').addEventListener('click', function () { apiFetchAll(false); });
    document.getElementById('btnToggleEdit').addEventListener('click', function () { setEditMode(!state.editMode); });
    document.getElementById('btnExitEdit').addEventListener('click', function () { setEditMode(false); });
    document.getElementById('btnOpenSettings').addEventListener('click', openSettingsModal);
    document.getElementById('loginConnectForm').addEventListener('submit', handleLoginSubmit);
    document.getElementById('btnLogoutDevice').addEventListener('click', handleLogoutDevice);
    document.getElementById('btnCopyInviteLink').addEventListener('click', handleCopyInviteLink);

    // 路段搜尋與篩選
    document.getElementById('roadSearchInput').addEventListener('input', function (e) {
      state.roadQuery = e.target.value;
      state.roadLimit = 60;
      renderRoads();
      clearTimeout(recentDebounceTimer);
      const val = e.target.value.trim();
      if (val.length >= 2) {
        recentDebounceTimer = setTimeout(function () { recordRecentSearch(val); }, 1100);
      }
    });
    document.getElementById('roadSearchInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && state.roadQuery.trim().length >= 2) {
        recordRecentSearch(state.roadQuery.trim());
      }
    });
    document.getElementById('btnClearRoadSearch').addEventListener('click', function () {
      state.roadQuery = '';
      document.getElementById('roadSearchInput').value = '';
      renderRoads();
      document.getElementById('roadSearchInput').focus();
    });
    document.getElementById('btnBrowseAllRoads').addEventListener('click', function () {
      state.browseAllRoads = true;
      renderRoads();
    });
    document.getElementById('btnClearRecent').addEventListener('click', function () {
      state.recentSearches = [];
      safeRemove(STORAGE_KEYS.RECENT);
      renderIdlePanel();
    });
    document.getElementById('roadZoneChips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-zone]');
      if (!chip) return;
      state.roadZone = chip.dataset.zone;
      state.roadLimit = 60;
      renderZoneChips();
      renderRoads();
    });
    document.getElementById('roadVehicleFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.roadVehicle = btn.dataset.val;
      document.querySelectorAll('#roadVehicleFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderRoads();
    });
    document.getElementById('roadDayFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.roadDay = btn.dataset.val;
      document.querySelectorAll('#roadDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderRoads();
    });
    document.getElementById('btnResetRoadFilters').addEventListener('click', function () {
      state.roadQuery = '';
      state.roadZone = 'all';
      state.roadVehicle = 'all';
      state.roadDay = 'all';
      state.browseAllRoads = false;
      document.getElementById('roadSearchInput').value = '';
      document.querySelectorAll('#roadVehicleFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      document.querySelectorAll('#roadDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      renderZoneChips();
      renderRoads();
    });
    document.getElementById('btnLoadMoreRoads').addEventListener('click', function () { state.roadLimit += 60; renderRoads(); });
    document.getElementById('btnShowAllRoads').addEventListener('click', function () { state.roadLimit = 99999; renderRoads(); });

    // 班別搜尋與篩選
    document.getElementById('shiftSearchInput').addEventListener('input', function (e) {
      state.shiftQuery = e.target.value;
      state.focusedShiftId = null;
      renderShifts();
    });
    document.getElementById('btnClearShiftSearch').addEventListener('click', function () {
      state.shiftQuery = '';
      document.getElementById('shiftSearchInput').value = '';
      renderShifts();
    });
    document.getElementById('shiftGroupFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.shiftGroup = btn.dataset.val;
      state.focusedShiftId = null;
      document.querySelectorAll('#shiftGroupFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderShifts();
    });
    document.getElementById('shiftDayFilter').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-val]');
      if (!btn) return;
      state.shiftDay = btn.dataset.val;
      state.focusedShiftId = null;
      document.querySelectorAll('#shiftDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      renderShifts();
    });
    document.getElementById('btnResetShiftFilters').addEventListener('click', function () {
      state.shiftQuery = '';
      state.shiftGroup = 'all';
      state.shiftDay = 'all';
      state.focusedShiftId = null;
      state.highlightRoadName = null;
      document.getElementById('shiftSearchInput').value = '';
      document.querySelectorAll('#shiftGroupFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      document.querySelectorAll('#shiftDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
      renderShifts();
    });
    document.getElementById('btnClearFocusShift').addEventListener('click', function () {
      state.focusedShiftId = null;
      state.highlightRoadName = null;
      renderShifts();
    });
    document.getElementById('btnBackToRoads').addEventListener('click', function () {
      state.focusedShiftId = null;
      state.highlightRoadName = null;
      switchTab('roads');
    });

    // 新增路段 / 班別
    document.getElementById('btnAddRoad').addEventListener('click', function () { openRoadDrawer(null); });
    document.getElementById('btnAddShift').addEventListener('click', function () {
      const defDay = state.shiftDay === 'sunday' || state.roadDay === 'sunday' ? '週日' : (state.shiftDay === 'saturday' || state.roadDay === 'saturday' ? '週六' : '平日');
      openShiftDrawer(null, defDay);
    });

    // 全域點選委派
    document.addEventListener('click', function (e) {
      const tryChip = e.target.closest('[data-try-query]');
      if (tryChip) {
        const val = tryChip.dataset.tryQuery;
        state.roadQuery = val;
        document.getElementById('roadSearchInput').value = val;
        recordRecentSearch(val);
        renderRoads();
        return;
      }

      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        if (state.roadQuery.trim().length >= 2) recordRecentSearch(state.roadQuery.trim());
        copyText(copyBtn.dataset.copyCode, '路段代號');
        return;
      }

      const jumpShift = e.target.closest('[data-jump-shift]');
      if (jumpShift) {
        state.focusedShiftId = jumpShift.dataset.jumpShift;
        state.highlightRoadName = jumpShift.dataset.hlRoad || null;
        switchTab('shifts');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const searchRoad = e.target.closest('[data-search-road]');
      if (searchRoad) {
        state.roadQuery = searchRoad.dataset.searchRoad;
        state.roadZone = 'all';
        state.roadVehicle = 'all';
        state.roadDay = 'all';
        document.getElementById('roadSearchInput').value = state.roadQuery;
        document.querySelectorAll('#roadVehicleFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
        document.querySelectorAll('#roadDayFilter .seg-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.val === 'all'); });
        renderZoneChips();
        renderRoads();
        switchTab('roads');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const editRoad = e.target.closest('[data-edit-road]');
      if (editRoad) {
        const r = state.roads.find(function (x) { return x.id === editRoad.dataset.editRoad; });
        if (r) openRoadDrawer(r);
        return;
      }

      const delRoad = e.target.closest('[data-delete-road]');
      if (delRoad) {
        const r = state.roads.find(function (x) { return x.id === delRoad.dataset.deleteRoad; });
        if (r) openConfirm('刪除路段', '確定要從 Google 試算表刪除「' + r.code + ' ' + r.name + '」嗎？', async function () {
          await apiMutate('deleteRoad', r.id);
          state.roads = state.roads.filter(function (x) { return x.id !== r.id; });
          persistCache();
          renderAll();
          showToast('🗑️ 已從試算表刪除該路段', 'success');
        });
        return;
      }

      const editShift = e.target.closest('[data-edit-shift]');
      if (editShift) {
        const s = state.shifts.find(function (x) { return x.id === editShift.dataset.editShift; });
        if (s) openShiftDrawer(s);
        return;
      }

      const delShift = e.target.closest('[data-delete-shift]');
      if (delShift) {
        const s = state.shifts.find(function (x) { return x.id === delShift.dataset.deleteShift; });
        if (s) openConfirm('刪除班別', '確定要從 Google 試算表刪除班別「' + s.name + '」嗎？', async function () {
          await apiMutate('deleteShift', s.id);
          state.shifts = state.shifts.filter(function (x) { return x.id !== s.id; });
          if (state.focusedShiftId === s.id) state.focusedShiftId = null;
          persistCache();
          renderAll();
          showToast('🗑️ 已從試算表刪除該班別', 'success');
        });
        return;
      }

      if (e.target.id === 'btnQuickAddSunday' || e.target.id === 'btnQuickAddSunday2') {
        openShiftDrawer(null, '週日');
        return;
      }

      const chip = e.target.closest('.chip-insert');
      if (chip) {
        const inp = document.getElementById(chip.dataset.target);
        const t = chip.dataset.text;
        inp.value = inp.value.trim() ? inp.value.trim() + '；' + t : t;
        inp.focus();
      }
    });

    // 路段抽屜事件
    document.getElementById('rfZoneSelect').addEventListener('change', toggleCustomZoneFields);
    document.getElementById('rfCode').addEventListener('input', checkRoadCodeDuplicate);
    document.getElementById('rfName').addEventListener('input', checkRoadRenameWarning);
    document.getElementById('roadForm').addEventListener('submit', handleSaveRoad);

    // 回頂部懸浮按鈕
    const topBtn = document.getElementById('btnBackToTop');
    window.addEventListener('scroll', function () {
      topBtn.classList.toggle('hidden', window.scrollY < 320);
    }, { passive: true });
    topBtn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('btnCloseRoadDrawer').addEventListener('click', closeRoadDrawer);
    document.getElementById('btnCancelRoadDrawer').addEventListener('click', closeRoadDrawer);
    document.getElementById('roadDrawerBackdrop').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeRoadDrawer(); });

    // 班別抽屜事件
    document.getElementById('shiftForm').addEventListener('submit', handleSaveShift);
    document.getElementById('btnCloseShiftDrawer').addEventListener('click', closeShiftDrawer);
    document.getElementById('btnCancelShiftDrawer').addEventListener('click', closeShiftDrawer);
    document.getElementById('shiftDrawerBackdrop').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeShiftDrawer(); });
    document.getElementById('shiftEditorModeTabs').addEventListener('click', function (e) {
      const b = e.target.closest('[data-mode]');
      if (b) setShiftEditorMode(b.dataset.mode);
    });
    document.getElementById('sfRouteText').addEventListener('input', renderShiftTextPreview);

    const pickerInput = document.getElementById('routeRoadPickerInput');
    const pickerDd = document.getElementById('routeRoadPickerDropdown');
    pickerInput.addEventListener('input', function (e) { renderRoadPickerDropdown(e.target.value); });
    pickerInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const opt = pickerDd.querySelector('[data-pick-road]');
        const name = opt ? opt.dataset.pickRoad : pickerInput.value.trim();
        if (name) {
          state.visualStops.push({ regionPrefix: '', name: name, note: '' });
          renderVisualStops();
          pickerInput.value = '';
          pickerDd.classList.add('hidden');
        }
      }
    });
    pickerDd.addEventListener('click', function (e) {
      const opt = e.target.closest('[data-pick-road]');
      if (!opt) return;
      state.visualStops.push({ regionPrefix: '', name: opt.dataset.pickRoad, note: '' });
      renderVisualStops();
      pickerInput.value = '';
      pickerDd.classList.add('hidden');
      pickerInput.focus();
    });

    const vList = document.getElementById('visualStopsList');
    vList.addEventListener('input', function (e) {
      if (e.target.dataset.stopNameIdx != null) state.visualStops[Number(e.target.dataset.stopNameIdx)].name = e.target.value;
      if (e.target.dataset.stopNoteIdx != null) state.visualStops[Number(e.target.dataset.stopNoteIdx)].note = e.target.value;
    });
    vList.addEventListener('change', function (e) { if (e.target.dataset.stopNameIdx != null) renderVisualStops(); });
    vList.addEventListener('click', function (e) {
      const up = e.target.closest('[data-move-up]');
      if (up) {
        const i = Number(up.dataset.moveUp);
        if (i > 0) { const t = state.visualStops[i - 1]; state.visualStops[i - 1] = state.visualStops[i]; state.visualStops[i] = t; renderVisualStops(); }
        return;
      }
      const dn = e.target.closest('[data-move-down]');
      if (dn) {
        const i = Number(dn.dataset.moveDown);
        if (i < state.visualStops.length - 1) { const t = state.visualStops[i + 1]; state.visualStops[i + 1] = state.visualStops[i]; state.visualStops[i] = t; renderVisualStops(); }
        return;
      }
      const rm = e.target.closest('[data-remove-stop]');
      if (rm) { state.visualStops.splice(Number(rm.dataset.removeStop), 1); renderVisualStops(); }
    });
    vList.addEventListener('dragstart', function (e) {
      const r = e.target.closest('.visual-stop-row');
      if (!r) return;
      state.dragIndex = Number(r.dataset.stopIdx);
      r.classList.add('dragging');
    });
    vList.addEventListener('dragend', function (e) {
      const r = e.target.closest('.visual-stop-row');
      if (r) r.classList.remove('dragging');
      state.dragIndex = null;
    });
    vList.addEventListener('dragover', function (e) { e.preventDefault(); });
    vList.addEventListener('drop', function (e) {
      e.preventDefault();
      const r = e.target.closest('.visual-stop-row');
      if (!r || state.dragIndex == null) return;
      const to = Number(r.dataset.stopIdx);
      if (to === state.dragIndex) return;
      const m = state.visualStops.splice(state.dragIndex, 1)[0];
      state.visualStops.splice(to, 0, m);
      state.dragIndex = null;
      renderVisualStops();
    });

    // 設定 & 刪除確認
    document.getElementById('btnCloseSettingsModal').addEventListener('click', closeSettingsModal);
    document.getElementById('settingsModalBackdrop').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeSettingsModal(); });
    document.getElementById('btnSaveSettings').addEventListener('click', handleSaveSettings);

    document.getElementById('btnCloseConfirmModal').addEventListener('click', closeConfirm);
    document.getElementById('btnCancelConfirm').addEventListener('click', closeConfirm);
    document.getElementById('btnDoConfirm').addEventListener('click', async function () {
      if (!state.confirmCallback) return;
      const btn = document.getElementById('btnDoConfirm');
      btn.disabled = true;
      btn.textContent = '⏳ 刪除中...';
      try {
        await state.confirmCallback();
        closeConfirm();
      } catch (err) {
        if (err.message !== 'NO_GAS_URL') showToast('刪除失敗：' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '確認刪除';
      }
    });

    // 快捷鍵
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeRoadDrawer();
        closeShiftDrawer();
        closeSettingsModal();
        closeConfirm();
        pickerDd.classList.add('hidden');
        return;
      }
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
        e.preventDefault();
        document.getElementById(state.activeTab === 'roads' ? 'roadSearchInput' : 'shiftSearchInput').focus();
      }
    });
  }

  // =========================================================================
  // 12. 啟動
  // =========================================================================
  function init() {
    updateSheetLink();
    bindEvents();
    if (!state.config.gasWebAppUrl) {
      apiFetchAll(false);
      return;
    }
    const hadCache = loadCache();
    if (hadCache) {
      switchTab('roads');
      setSyncStatus('syncing', '正在檢查試算表更新...');
    }
    apiFetchAll(hadCache);
  }

  init();
})();
