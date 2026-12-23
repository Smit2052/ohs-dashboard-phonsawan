(function () {
  'use strict';

  // Master Google Apps Script Web App URL (Production — Phonsawan Hospital OHS)
  const GAS_API_URL = 'https://script.google.com/macros/s/AKfycbyTj7Uj2JH_oQWkRNcW8nxeyZ6VHEJxKpgqtMqaKo9LSdhfHu1v7kOx-M_HvRvTKD4R/exec';
  const STORAGE_TOKEN_KEY = 'ohs_phonsawan_session_token_v2';

  const MENU_CATALOG = Object.freeze([
    { id: 'dashboard', label: 'แดชบอร์ดรวม', short: 'แดชบอร์ดรวม', badge: 'bg-emerald-100 text-emerald-800 border-emerald-200', signupAllowed: false },
    { id: 'report', label: 'ดึงรายงานข้อมูล', short: 'รายงานข้อมูล', badge: 'bg-teal-100 text-teal-800 border-teal-200', signupAllowed: true },
    { id: 'pm25', label: 'ค่าฝุ่น PM2.5', short: 'PM2.5', badge: 'bg-amber-100 text-amber-800 border-amber-200', signupAllowed: true },
    { id: 'fire', label: 'ตรวจเช็คถังดับเพลิง', short: 'ถังดับเพลิง', badge: 'bg-rose-100 text-rose-800 border-rose-200', signupAllowed: true },
    { id: 'emergency', label: 'ตรวจเช็คไฟฉุกเฉิน', short: 'ไฟฉุกเฉิน', badge: 'bg-yellow-100 text-yellow-800 border-yellow-200', signupAllowed: true },
    { id: 'restroom-check', label: 'บันทึกความสะอาดห้องน้ำ', short: 'ความสะอาดห้องน้ำ', badge: 'bg-sky-100 text-sky-800 border-sky-200', signupAllowed: true },
    { id: 'restroom-cert', label: 'ใบรับรองส้วม HAS', short: 'ใบรับรองส้วม', badge: 'bg-orange-100 text-orange-800 border-orange-200', signupAllowed: true },
    { id: 'chemical', label: 'คัดกรองสารเคมี', short: 'คัดกรองสารเคมี', badge: 'bg-purple-100 text-purple-800 border-purple-200', signupAllowed: true },
    { id: 'chlorine', label: 'ตรวจคลอรีนน้ำประปา', short: 'คลอรีนน้ำประปา', badge: 'bg-cyan-100 text-cyan-800 border-cyan-200', signupAllowed: true },
    { id: 'settings', label: 'การตั้งค่า (Admin)', short: 'ผู้ดูแลระบบ', badge: 'bg-slate-200 text-slate-800 border-slate-300', signupAllowed: false }
  ]);

  const PRESETS = Object.freeze({
    all: MENU_CATALOG.map((m) => m.id),
    safety: ['dashboard', 'report', 'pm25', 'fire', 'emergency', 'chemical', 'chlorine'],
    cleaner: ['dashboard', 'restroom-check', 'restroom-cert'],
    basic: ['dashboard']
  });

  // Private Encapsulated State (NEVER exposed on window)
  let sessionToken = '';
  let currentUser = null;
  let currentView = 'dashboard';
  let loadedViews = {};
  let charts = {};
  let pendingDeleteFn = null;
  let cachedAdminUsers = [];
  let cachedPm25Payload = null;
  let cachedPm25History = [];
  let cachedFireTanks = [];
  let cachedEmergencyLights = [];
  let cachedRestroomZones = [];
  let cachedCerts = [];
  let cachedChemicals = [];
  let cachedReportRows = [];
  let chlorineCtrl = null;
  let toastTimer = null;

  /* ================= SECURITY & UTILITY HELPERS ================= */

  function escapeHTML(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sanitizeForSheet(val) {
    if (val === null || val === undefined) return '';
    const s = String(val).trim();
    return /^[\t\r\n]*[=+\-@]/.test(s) ? "'" + s : s;
  }

  async function sha256Hex(message) {
    const data = new TextEncoder().encode(String(message));
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function showToast(message, isError = false) {
    const el = document.getElementById('system-toast');
    if (!el) return;
    el.textContent = message;
    el.className = `no-print fixed bottom-5 right-5 z-[300] max-w-sm px-4 py-3 rounded-xl shadow-lg text-sm font-semibold text-white transition-all ${isError ? 'bg-rose-600' : 'bg-slate-900'}`;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3800);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('hidden');
    el.classList.add('flex');
    refreshIcons();
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('flex');
  }

  function confirmDelete(label, onConfirm) {
    pendingDeleteFn = onConfirm;
    document.getElementById('confirm-delete-desc').textContent = `ต้องการลบ "${label}" ออกจากฐานข้อมูล Google Sheets ใช่หรือไม่?`;
    openModal('modal-confirm-delete');
  }

  function hasPermission(menuId) {
    if (!currentUser || !Array.isArray(currentUser.permissions)) return false;
    if (menuId === 'settings') return currentUser.permissions.includes('settings');
    return currentUser.permissions.includes(menuId) || currentUser.permissions.includes('settings');
  }

  /* ================= MASTER GAS API TRANSPORT ================= */

  async function callApi(payload) {
    const bodyObj = Object.assign({}, payload);
    if (sessionToken) bodyObj.sessionToken = sessionToken;

    const res = await fetch(GAS_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(bodyObj)
    });
    if (!res.ok) throw new Error(`เซิร์ฟเวอร์ตอบกลับ HTTP ${res.status}`);
    const json = await res.json();
    if (!json || typeof json !== 'object') throw new Error('รูปแบบข้อมูลตอบกลับไม่ถูกต้อง');

    if (json.status === 'error' && (json.code === 'UNAUTHORIZED' || json.code === 'SUSPENDED')) {
      clearSessionAndShowLogin(json.message);
      throw new Error(json.message || 'กรุณาเข้าสู่ระบบใหม่');
    }
    return json;
  }

  /* ================= AUTHENTICATION & SESSION ================= */

  function switchAuthTab(tab) {
    const isLogin = tab === 'login';
    document.getElementById('login-form').classList.toggle('hidden', !isLogin);
    document.getElementById('register-form').classList.toggle('hidden', isLogin);
    document.getElementById('auth-tab-login').className = isLogin
      ? 'py-2 rounded-xl text-sm font-bold bg-white text-emerald-700 shadow-xs transition flex items-center justify-center gap-1.5'
      : 'py-2 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-700 transition flex items-center justify-center gap-1.5';
    document.getElementById('auth-tab-register').className = !isLogin
      ? 'py-2 rounded-xl text-sm font-bold bg-white text-teal-700 shadow-xs transition flex items-center justify-center gap-1.5'
      : 'py-2 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-700 transition flex items-center justify-center gap-1.5';
  }

  function renderRegisterTaskCheckboxes() {
    const container = document.getElementById('reg-task-checkboxes');
    if (!container) return;
    container.innerHTML = MENU_CATALOG.filter((m) => m.signupAllowed).map((m) => `
      <label class="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-2.5 py-2 cursor-pointer hover:border-teal-400 transition">
        <input type="checkbox" name="reg-task" value="${escapeHTML(m.id)}" class="rounded text-teal-600 focus:ring-teal-500">
        <span class="font-medium text-slate-700 truncate">${escapeHTML(m.short)}</span>
      </label>
    `).join('');
  }

  function showLoginError(msg) {
    const box = document.getElementById('login-error-box');
    const txt = document.getElementById('login-error-text');
    if (!msg) { box.classList.add('hidden'); return; }
    txt.textContent = msg;
    box.classList.remove('hidden');
  }

  function showRegMessage(msg, isSuccess = false) {
    const box = document.getElementById('reg-message-box');
    const txt = document.getElementById('reg-message-text');
    if (!msg) { box.classList.add('hidden'); return; }
    box.className = `px-4 py-3 rounded-xl text-xs sm:text-sm flex items-start gap-2 border ${isSuccess ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'}`;
    txt.textContent = msg;
    box.classList.remove('hidden');
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    showLoginError('');
    const username = document.getElementById('login-username').value.trim().toLowerCase();
    const password = document.getElementById('login-password').value;
    const btn = document.getElementById('login-submit-btn');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'กำลังตรวจสอบสิทธิ์...';

    try {
      const passwordHash = await sha256Hex(password);
      const resp = await callApi({ action: 'login', username, passwordHash });
      if (resp.status !== 'success' || !resp.sessionToken || !resp.user) {
        showLoginError(resp.message || 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง');
        return;
      }
      sessionToken = resp.sessionToken;
      try { localStorage.setItem(STORAGE_TOKEN_KEY, sessionToken); } catch (err) {}
      document.getElementById('login-password').value = '';
      enterMainApp(resp.user);
    } catch (err) {
      showLoginError(err.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      btn.disabled = false;
      btn.querySelector('span').textContent = 'เข้าสู่ระบบ';
    }
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    showRegMessage('');
    const name = document.getElementById('reg-name').value.trim();
    const roleDisplay = document.getElementById('reg-role').value.trim();
    const username = document.getElementById('reg-username').value.trim().toLowerCase();
    const pass = document.getElementById('reg-password').value;
    const pass2 = document.getElementById('reg-password-confirm').value;
    const requestedPermissions = Array.from(document.querySelectorAll('input[name="reg-task"]:checked')).map((el) => el.value);

    if (pass.length < 6) { showRegMessage('รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร'); return; }
    if (pass !== pass2) { showRegMessage('รหัสผ่านและการยืนยันรหัสผ่านไม่ตรงกัน'); return; }

    const btn = document.getElementById('reg-submit-btn');
    btn.disabled = true;
    btn.querySelector('span').textContent = 'กำลังสมัครสมาชิก...';
    try {
      const passwordHash = await sha256Hex(pass);
      const resp = await callApi({
        action: 'register',
        name: sanitizeForSheet(name),
        roleDisplay: sanitizeForSheet(roleDisplay),
        username,
        passwordHash,
        requestedPermissions
      });
      if (resp.status !== 'success') {
        showRegMessage(resp.message || 'ไม่สามารถสมัครสมาชิกได้');
        return;
      }
      showRegMessage(resp.message || 'สมัครสมาชิกสำเร็จ! สามารถเข้าสู่ระบบได้ทันที', true);
      document.getElementById('register-form').reset();
      document.getElementById('login-username').value = username;
    } catch (err) {
      showRegMessage(err.message || 'เกิดข้อผิดพลาดในการสมัครสมาชิก');
    } finally {
      btn.disabled = false;
      btn.querySelector('span').textContent = 'ยืนยันการสมัครสมาชิก';
    }
  }

  async function handleLogout() {
    try {
      if (sessionToken) await callApi({ action: 'logout' });
    } catch (e) {}
    clearSessionAndShowLogin();
    showToast('ออกจากระบบเรียบร้อยแล้ว');
  }

  function clearSessionAndShowLogin(notice) {
    sessionToken = '';
    currentUser = null;
    loadedViews = {};
    try { localStorage.removeItem(STORAGE_TOKEN_KEY); } catch (e) {}
    document.getElementById('main-layout').classList.add('hidden', 'opacity-0');
    document.getElementById('login-overlay').classList.remove('hidden');
    if (notice) showLoginError(notice);
  }

  function enterMainApp(user) {
    currentUser = user;
    loadedViews = {};

    document.getElementById('user-name-display').textContent = user.name || user.username;
    document.getElementById('user-role-display').textContent = user.roleDisplay || 'เจ้าหน้าที่';
    const badge = document.getElementById('user-avatar-badge');
    badge.textContent = (user.name || user.username || 'U').trim().charAt(0).toUpperCase();
    badge.style.backgroundColor = user.avatarColor || '#059669';

    // Apply RBAC visibility to sidebar
    MENU_CATALOG.forEach((m) => {
      const btn = document.getElementById(`menu-${m.id}`);
      if (btn) btn.classList.toggle('hidden', !hasPermission(m.id));
    });
    const adminDiv = document.getElementById('admin-section-divider');
    if (adminDiv) adminDiv.classList.toggle('hidden', !hasPermission('settings'));

    document.getElementById('login-overlay').classList.add('hidden');
    const mainEl = document.getElementById('main-layout');
    mainEl.classList.remove('hidden');
    requestAnimationFrame(() => mainEl.classList.remove('opacity-0'));

    if (!chlorineCtrl && typeof window.__OHS_CHLORINE_INIT__ === 'function') {
      chlorineCtrl = window.__OHS_CHLORINE_INIT__({
        callApi,
        toast: showToast,
        confirmDelete,
        onDataMutated: () => { loadedViews = {}; loadDashboardSummary(true); }
      });
    }

    switchView('dashboard');
    refreshIcons();
  }

  async function restoreSessionOnBoot() {
    let saved = '';
    try { saved = localStorage.getItem(STORAGE_TOKEN_KEY) || ''; } catch (e) {}
    if (!saved) return;
    sessionToken = saved;
    try {
      const resp = await callApi({ action: 'session' });
      if (resp.status === 'success' && resp.user) {
        enterMainApp(resp.user);
      } else {
        clearSessionAndShowLogin();
      }
    } catch (e) {
      clearSessionAndShowLogin();
    }
  }

  /* ================= NAVIGATION & LAZY LOADING ================= */

  function switchView(viewId) {
    if (!hasPermission(viewId)) {
      showToast('คุณไม่มีสิทธิ์เข้าถึงเมนูนี้', true);
      return;
    }
    currentView = viewId;

    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `view-${viewId}`);
    });
    document.querySelectorAll('.menu-btn[data-view]').forEach((btn) => {
      const active = btn.dataset.view === viewId;
      btn.classList.toggle('bg-emerald-600', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('shadow', active);
      if (!active) btn.classList.add('hover:bg-slate-800', 'hover:text-white');
    });

    const meta = MENU_CATALOG.find((m) => m.id === viewId);
    document.getElementById('header-title').textContent = meta ? meta.label : 'OHS Dashboard';
    toggleMobileSidebar(false);

    // Lazy load view data only when opened
    if (viewId === 'dashboard') loadDashboardSummary(!loadedViews.dashboard);
    else if (viewId === 'pm25' && !loadedViews.pm25) loadPm25View(false);
    else if (viewId === 'fire' && !loadedViews.fire) loadFireView(false);
    else if (viewId === 'emergency' && !loadedViews.emergency) loadEmergencyView(false);
    else if (viewId === 'restroom-check' && !loadedViews['restroom-check']) loadRestroomView(false);
    else if (viewId === 'restroom-cert' && !loadedViews['restroom-cert']) loadCertView(false);
    else if (viewId === 'chemical' && !loadedViews.chemical) loadChemicalView(false);
    else if (viewId === 'chlorine' && chlorineCtrl && !loadedViews.chlorine) {
      loadedViews.chlorine = true;
      chlorineCtrl.load(false);
    }
    else if (viewId === 'settings') loadAdminSettingsView(true);
    else if (viewId === 'report' && !loadedViews.report) loadReportView();
  }

  function toggleMobileSidebar(show) {
    const sb = document.getElementById('sidebar');
    const bd = document.getElementById('mobile-sidebar-backdrop');
    if (show) {
      sb.classList.remove('-translate-x-full');
      bd.classList.remove('hidden');
    } else {
      sb.classList.add('-translate-x-full');
      bd.classList.add('hidden');
    }
  }

  function renderChart(canvasId, config) {
    const canvas = document.getElementById(canvasId);
    if (!canvas || typeof window.Chart === 'undefined') return;
    if (charts[canvasId]) {
      charts[canvasId].destroy();
    }
    charts[canvasId] = new window.Chart(canvas.getContext('2d'), config);
  }

  /* ================= VIEW 1: OVERVIEW DASHBOARD ================= */

  async function loadDashboardSummary(nocache = false) {
    try {
      const resp = await callApi({ action: 'summary', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message || 'โหลดแดชบอร์ดไม่สำเร็จ');
      loadedViews.dashboard = true;
      const d = resp.data;
      const k = d.kpi;

      document.getElementById('dash-updated-at').textContent = (d.updatedAt || '').replace('T', ' ').slice(0, 19);

      // 1. Fire
      document.getElementById('kpi-fire').textContent = String(k.fire.total);
      document.getElementById('kpi-fire-sub').textContent = `ตรวจเดือนนี้ ${k.fire.inspectedThisMonth} | พร้อมใช้ ${k.fire.ready} | รอตรวจ ${k.fire.pending} | ชำรุด ${k.fire.damaged}`;

      // 2. Emergency
      document.getElementById('kpi-emergency').textContent = String(k.emergency.total);
      document.getElementById('kpi-emergency-sub').textContent = k.emergency.total === 0
        ? 'ยังไม่มีข้อมูลบันทึก (พร้อมใช้งานจริง)'
        : `ปกติ ${k.emergency.normal} จุด | ชำรุด/ไม่ปกติ ${k.emergency.broken} จุด`;

      // 3. PM2.5
      document.getElementById('kpi-pm25').textContent = k.pm25.current ? Number(k.pm25.current).toFixed(1) : '0';
      document.getElementById('kpi-pm25-sub').textContent = `${k.pm25.levelLabel} (AQI ${k.pm25.aqi} • เฉลี่ย 24 ชม. ${Number(k.pm25.avg24hr || 0).toFixed(1)})`;

      // 4. Restroom
      document.getElementById('kpi-restroom').textContent = String(k.restroom.totalZones);
      document.getElementById('kpi-restroom-sub').textContent = `ทำความสะอาดวันนี้ ${k.restroom.cleanedToday} ครั้ง | สะสม ${k.restroom.totalReports} รายงาน | พบปัญหา ${k.restroom.issues}`;

      // 5. Cert HAS
      document.getElementById('kpi-cert').textContent = String(k.cert.all);
      document.getElementById('kpi-cert-sub').textContent = `ผ่านมาตรฐาน HAS ${k.cert.approved} แห่ง | รอตรวจ ${k.cert.pending + k.cert.processing}`;

      // 6. Chemical
      document.getElementById('kpi-chemical').textContent = String(k.chemical.total);
      document.getElementById('kpi-chemical-sub').textContent = k.chemical.total === 0
        ? 'ยังไม่มีข้อมูลคัดกรองในฐานข้อมูล'
        : `ปกติ ${k.chemical.normal} | มีความเสี่ยง ${k.chemical.atRisk} | ไม่ปลอดภัย ${k.chemical.unsafe}`;

      // 7. Chlorine
      document.getElementById('kpi-chlorine').textContent = String(k.chlorine.monthCount);
      document.getElementById('kpi-chlorine-rate').textContent = `ครั้ง (ผ่านเกณฑ์ ${k.chlorine.passRate}% • สะสม ${k.chlorine.total} ครั้ง)`;

      // Trend Chart
      const trend = d.monthlyTrend || [];
      renderChart('mainTrendChart', {
        type: 'bar',
        data: {
          labels: trend.map((m) => m.label),
          datasets: [
            { label: 'ถังดับเพลิง', data: trend.map((m) => m.fire), backgroundColor: '#f43f5e', borderRadius: 6 },
            { label: 'ไฟฉุกเฉิน', data: trend.map((m) => m.emergency), backgroundColor: '#f59e0b', borderRadius: 6 },
            { label: 'คลอรีนน้ำประปา', data: trend.map((m) => m.chlorine), backgroundColor: '#06b6d4', borderRadius: 6 },
            { label: 'ความสะอาดห้องน้ำ', data: trend.map((m) => m.restroom), backgroundColor: '#3b82f6', borderRadius: 6 }
          ]
        },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
      });

      // Readiness Chart
      const r = d.readiness || {};
      renderChart('mainReadinessChart', {
        type: 'bar',
        data: {
          labels: ['ถังดับเพลิง', 'ไฟฉุกเฉิน', 'ห้องน้ำ', 'ส้วม HAS', 'คลอรีน'],
          datasets: [{
            label: 'ร้อยละ (%)',
            data: [r.fire || 0, r.emergency || 0, r.restroom || 0, r.cert || 0, r.chlorine || 0],
            backgroundColor: ['#f43f5e', '#f59e0b', '#0ea5e9', '#10b981', '#06b6d4'],
            borderRadius: 6
          }]
        },
        options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { min: 0, max: 100 } } }
      });

      // Real Alerts Table
      const alerts = d.alerts || [];
      document.getElementById('dash-alert-count').textContent = `${alerts.length} รายการ`;
      const tbody = document.getElementById('dash-alerts-tbody');
      if (alerts.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="py-8 text-center text-emerald-600 font-medium">ไม่พบรายการชำรุดหรือค่าไม่ผ่านเกณฑ์ในขณะนี้</td></tr>';
      } else {
        tbody.innerHTML = alerts.map((a) => `
          <tr class="hover:bg-slate-50">
            <td class="py-3 px-4 font-semibold text-slate-800">${escapeHTML(a.system)}</td>
            <td class="py-3 px-4 text-slate-700">${escapeHTML(a.item)}</td>
            <td class="py-3 px-4 text-slate-600">${escapeHTML(a.detail)}</td>
            <td class="py-3 px-4 text-slate-500 text-xs">${escapeHTML(a.date)}</td>
            <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-bold ${a.severity === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'}">${a.severity === 'critical' ? 'เร่งด่วน' : 'เฝ้าระวัง'}</span></td>
          </tr>
        `).join('');
      }
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลแดชบอร์ดรวมได้', true);
    }
  }

  /* ================= VIEW 3: PM2.5 NATIVE DASHBOARD ================= */

  async function loadPm25View(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'pm25', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews.pm25 = true;
      applyPm25Payload(resp.data);
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูล PM2.5 ได้', true);
    }
  }

  async function syncPm25TambonNow() {
    const btn = document.getElementById('btn-sync-pm25-tambon');
    if (btn) {
      btn.disabled = true;
      btn.querySelector('span').textContent = 'กำลังบันทึกลงชีท...';
    }
    try {
      const resp = await callApi({ action: 'pm25SyncTambon' });
      if (resp.status !== 'success') throw new Error(resp.message || 'บันทึกรายตำบลไม่สำเร็จ');
      if (resp.data) applyPm25Payload(resp.data);
      showToast(resp.message || 'บันทึกข้อมูลรายตำบลลง Google Sheets เรียบร้อยแล้ว');
    } catch (err) {
      showToast(err.message || 'ไม่สามารถบันทึกข้อมูลรายตำบลได้', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.querySelector('span').textContent = 'บันทึกรายตำบลลงชีท';
      }
    }
  }

  function applyPm25Payload(d) {
    cachedPm25Payload = d;
    const st = d.station || {};

    document.getElementById('pm25-updated-at').textContent = st.date ? `${st.date} ${st.time} น.` : (d.fetchedAt || '-');
    document.getElementById('pm25-temp').textContent = d.weather && d.weather.temperature !== undefined ? Number(d.weather.temperature).toFixed(1) : '-';
    document.getElementById('pm25-weather-sub').textContent = d.weather
      ? `ลม ${d.weather.windSpeed} กม./ชม. • โอกาสฝน ${d.weather.precipProb}%`
      : 'ข้อมูลสภาพอากาศจากระบบต้นทาง';

    const sheetBadge = document.getElementById('pm25-master-sheet-badge');
    if (sheetBadge) {
      const ms = d.masterSheetStats || {};
      const lastTxt = ms.lastSyncAt ? String(ms.lastSyncAt).replace('T', ' ').slice(0, 16) : '-';
      const prefix = ms.separateSheet ? 'ชีทแยกรายตำบล' : 'บันทึกรายตำบลในชีท';
      sheetBadge.textContent = `${prefix}: ${ms.hourlyCount || 0} รายชั่วโมง • ${ms.dailyCount || 0} รายวัน (ซิงค์ ${lastTxt})`;
    }

    renderPm25BySelectedTambon();
  }

  function getSelectedTambonMeta(tid) {
    const list = (cachedPm25Payload && Array.isArray(cachedPm25Payload.tambons)) ? cachedPm25Payload.tambons : [];
    const found = list.find((t) => t.id === tid);
    if (found) return { id: found.id, label: `ต.${found.name} (${found.id})`, shortLabel: `ต.${found.name}` };
    return { id: 'all', label: 'ภาพรวม อ.โพนสวรรค์', shortLabel: 'อ.โพนสวรรค์' };
  }

  function renderPm25BySelectedTambon() {
    if (!cachedPm25Payload) return;
    const d = cachedPm25Payload;
    const selEl = document.getElementById('pm25-tambon-select');
    const selectedTid = selEl ? selEl.value : 'all';
    const meta = getSelectedTambonMeta(selectedTid);

    // 1. Update Hero KPI for selected Tambon or District primary station
    const stations = Array.isArray(d.nearbyStations) ? d.nearbyStations : [];
    let activeStation = d.station || {};
    if (selectedTid !== 'all') {
      const match = stations.find((s) => String(s.stationID || '').replace(/\.0$/, '') === selectedTid || String(s.nameTH || '').includes(meta.shortLabel.replace('ต.', '')));
      if (match) activeStation = match;
    }

    document.getElementById('pm25-station-name').textContent = selectedTid === 'all' ? (activeStation.nameTH || 'ต.โพนสวรรค์') : meta.shortLabel;
    document.getElementById('pm25-current-val').textContent = activeStation.pm25 !== undefined ? Number(activeStation.pm25).toFixed(1) : '-';
    const lvlColor = (activeStation.level && activeStation.level.hex) ? activeStation.level.hex : getPm25LevelColor(activeStation.pm25);
    const lvlBadge = document.getElementById('pm25-level-badge');
    lvlBadge.textContent = (activeStation.level && activeStation.level.label) ? activeStation.level.label : 'ไม่มีข้อมูล';
    lvlBadge.style.backgroundColor = `${lvlColor}22`;
    lvlBadge.style.color = lvlColor;
    document.getElementById('pm25-avg24').textContent = activeStation.pm25Avg24hr ? Number(activeStation.pm25Avg24hr).toFixed(1) : '-';
    document.getElementById('pm25-aqi').textContent = activeStation.aqi !== undefined ? String(activeStation.aqi) : '-';

    // 2. Select Hourly & Daily series for selected Tambon (or District)
    let hourly = [];
    let fc = [];
    let dailyChrono = [];

    if (selectedTid === 'all') {
      hourly = d.recentHourly || [];
      fc = d.forecast || [];
      dailyChrono = (d.dailyHistory || []).slice().reverse();
    } else {
      hourly = (d.tambonHourly && Array.isArray(d.tambonHourly[selectedTid])) ? d.tambonHourly[selectedTid] : [];
      fc = selectedTid === '481001' ? (d.forecast || []) : [];
      dailyChrono = (d.tambonDaily && Array.isArray(d.tambonDaily[selectedTid])) ? d.tambonDaily[selectedTid].slice() : [];
    }

    document.getElementById('pm25-days-count').textContent = String(dailyChrono.length || 0);
    const hScope = document.getElementById('pm25-hourly-scope');
    if (hScope) hScope.textContent = meta.shortLabel;
    const dScope = document.getElementById('pm25-daily-scope');
    if (dScope) dScope.textContent = meta.shortLabel;

    // 3. Chart 1: Hourly (+ 6h forecast when available)
    const hLabels = hourly.map((x) => `${x.time}`).concat(fc.map((f) => `+${f.horizonHours}h (${f.time})`));
    const actualSeries = hourly.map((x) => x.pm25).concat(fc.map(() => null));
    const datasetsHourly = [
      { label: `PM2.5 รายชั่วโมง (${meta.shortLabel})`, data: actualSeries.length ? actualSeries : [0], borderColor: '#f59e0b', backgroundColor: '#f59e0b22', fill: true, tension: 0.3 }
    ];
    if (fc.length > 0 && hourly.length > 0) {
      const fcSeries = hourly.map((_, i) => (i === hourly.length - 1 ? hourly[i].pm25 : null)).concat(fc.map((f) => f.pm25));
      datasetsHourly.push({ label: 'พยากรณ์ล่วงหน้า 6 ชม.', data: fcSeries, borderColor: '#6366f1', borderDash: [5, 5], tension: 0.3 });
    }
    renderChart('pm25HourlyChart', {
      type: 'line',
      data: { labels: hLabels.length ? hLabels : ['ไม่มีข้อมูลรายชั่วโมง'], datasets: datasetsHourly },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
    });

    // 4. Chart 2: Daily (chronological)
    cachedPm25History = dailyChrono;
    renderChart('pm25DailyChart', {
      type: 'line',
      data: {
        labels: dailyChrono.length ? dailyChrono.map((x) => x.date.slice(5)) : ['ไม่มีข้อมูลรายวัน'],
        datasets: [
          { label: `เฉลี่ยรายวัน (${meta.shortLabel})`, data: dailyChrono.length ? dailyChrono.map((x) => x.avg) : [0], borderColor: '#059669', backgroundColor: '#05966920', fill: true, tension: 0.25 },
          { label: 'สูงสุดรายวัน', data: dailyChrono.length ? dailyChrono.map((x) => x.max) : [0], borderColor: '#ef4444', tension: 0.25 }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
    });

    // 5. Charts 3 & 4: Monthly + Yearly
    populatePm25YearFilter(dailyChrono);
    renderPm25MonthlyAndYearlyCharts(dailyChrono);

    // 6. Clickable Nearby Subdistricts Grid (highlights active Tambon)
    const grid = document.getElementById('pm25-nearby-grid');
    if (stations.length === 0) {
      grid.innerHTML = '<p class="text-xs text-slate-400 col-span-full">กำลังซิงค์ข้อมูลรายตำบล</p>';
    } else {
      grid.innerHTML = stations.map((s) => {
        const sid = String(s.stationID || '').replace(/\.0$/, '').trim();
        const isTambon = /^48100[1-7]$/.test(sid);
        const isSelected = isTambon && sid === selectedTid;
        const cardCls = isSelected
          ? 'border-amber-500 bg-amber-50/90 ring-2 ring-amber-200 shadow-xs'
          : (isTambon ? 'border-slate-200 bg-slate-50/70 hover:border-amber-400 hover:bg-white cursor-pointer' : 'border-slate-200 bg-slate-50/40');
        const tCount = isTambon && d.tambonDaily && d.tambonDaily[sid] ? d.tambonDaily[sid].length : 0;
        const tag = isTambon ? `data-tambon-card="${escapeHTML(sid)}"` : '';
        return `
          <div ${tag} class="p-3 rounded-xl border transition ${cardCls}">
            <div class="flex items-center justify-between gap-1">
              <p class="text-xs font-bold text-slate-800 truncate">${escapeHTML(s.nameTH)}</p>
              ${isTambon ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-500 shrink-0">${tCount} วัน</span>` : '<span class="text-[10px] text-slate-400 shrink-0">อ้างอิง</span>'}
            </div>
            <p class="text-xl font-extrabold mt-1" style="color:${escapeHTML((s.level && s.level.hex) || '#334155')}">${Number(s.pm25 || 0).toFixed(1)} <span class="text-[11px] font-normal text-slate-500">µg/m³</span></p>
            <p class="text-[11px] text-slate-500">AQI ${escapeHTML(s.aqi)} • 24h: ${Number(s.pm25Avg24hr || 0).toFixed(1)}</p>
          </div>
        `;
      }).join('');
    }

    // 7. Daily History Table (for selected Tambon or District)
    const tbody = document.getElementById('pm25-history-tbody');
    const tableRows = dailyChrono.slice().reverse();
    tbody.innerHTML = tableRows.length === 0
      ? '<tr><td colspan="7" class="py-8 text-center text-slate-400">ไม่พบประวัติค่าฝุ่น PM2.5 สำหรับพื้นที่ที่เลือก</td></tr>'
      : tableRows.map((r) => `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHTML(r.date)}</td>
          <td class="py-2.5 px-4 text-slate-600">${escapeHTML(r.tambonName ? 'ต.' + r.tambonName : (r.stationName || meta.shortLabel))}</td>
          <td class="py-2.5 px-4 font-bold text-slate-800">${Number(r.avg).toFixed(1)}</td>
          <td class="py-2.5 px-4 text-slate-600">${Number(r.min).toFixed(1)} – ${Number(r.max).toFixed(1)}</td>
          <td class="py-2.5 px-4 text-slate-500">${escapeHTML(r.peakTime || '-')}</td>
          <td class="py-2.5 px-4 font-semibold">${escapeHTML(r.aqiMax)}</td>
          <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">${escapeHTML(r.levelLabel)}</span></td>
        </tr>
      `).join('');
  }

  function getPm25LevelColor(val) {
    const v = Number(val);
    if (isNaN(v)) return '#94a3b8';
    if (v <= 15.0) return '#0ea5e9'; // ดีมาก (ฟ้า)
    if (v <= 25.0) return '#22c55e'; // ดี (เขียว)
    if (v <= 37.5) return '#eab308'; // ปานกลาง (เหลือง)
    if (v <= 75.0) return '#f97316'; // เริ่มมีผลกระทบ (ส้ม)
    return '#ef4444';                // มีผลกระทบ (แดง)
  }

  function populatePm25YearFilter(hist) {
    const sel = document.getElementById('pm25-year-filter');
    if (!sel) return;
    const prev = sel.value;
    const years = Array.from(new Set(
      (hist || [])
        .map((r) => String(r.date || '').slice(0, 4))
        .filter((y) => /^\d{4}$/.test(y))
    )).sort();
    sel.innerHTML = '<option value="">ทุกปี พ.ศ.</option>' + years.map((y) => {
      const be = Number(y) + 543;
      return `<option value="${escapeHTML(y)}">ปี พ.ศ. ${escapeHTML(be)}</option>`;
    }).join('');
    if (years.includes(prev)) sel.value = prev;
  }

  function renderPm25MonthlyAndYearlyCharts(hist) {
    const thaiShortMonths = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    const yearFilterEl = document.getElementById('pm25-year-filter');
    const selectedYear = yearFilterEl ? yearFilterEl.value : '';

    const validRows = (hist || []).filter((r) => /^\d{4}-\d{2}-\d{2}/.test(String(r.date || '')));

    // ---- 1. Monthly Aggregation ----
    const monthlyRows = selectedYear ? validRows.filter((r) => r.date.startsWith(selectedYear + '-')) : validRows;
    const monthMap = {};
    monthlyRows.forEach((r) => {
      const ym = r.date.slice(0, 7); // YYYY-MM
      if (!monthMap[ym]) {
        monthMap[ym] = { ym, sumAvg: 0, count: 0, min: Infinity, max: -Infinity, exceedDays: 0 };
      }
      const b = monthMap[ym];
      const avgVal = Number(r.avg) || 0;
      const minVal = Number(r.min);
      const maxVal = Number(r.max);
      b.sumAvg += avgVal;
      b.count += 1;
      if (!isNaN(minVal) && minVal < b.min) b.min = minVal;
      if (!isNaN(maxVal) && maxVal > b.max) b.max = maxVal;
      if (avgVal > 37.5) b.exceedDays += 1;
    });

    const monthKeys = Object.keys(monthMap).sort();
    const mList = monthKeys.map((ym) => {
      const b = monthMap[ym];
      const [yStr, mStr] = ym.split('-');
      const beShort = String(Number(yStr) + 543).slice(-2);
      const avg = b.count > 0 ? Math.round((b.sumAvg / b.count) * 10) / 10 : 0;
      return {
        ym,
        label: `${thaiShortMonths[Number(mStr) - 1]} ${beShort}`,
        avg,
        min: b.min === Infinity ? 0 : Math.round(b.min * 10) / 10,
        max: b.max === -Infinity ? 0 : Math.round(b.max * 10) / 10,
        days: b.count,
        exceedDays: b.exceedDays
      };
    });

    const mMeta = document.getElementById('pm25-monthly-meta');
    if (mMeta) {
      mMeta.textContent = mList.length > 0
        ? `ข้อมูลจริง ${mList.length} เดือน (${monthlyRows.length} วัน)${selectedYear ? ` • ปี พ.ศ. ${Number(selectedYear) + 543}` : ''}`
        : 'ยังไม่มีข้อมูลรายเดือนในช่วงที่เลือก';
    }

    renderChart('pm25MonthlyChart', {
      type: 'bar',
      data: {
        labels: mList.length ? mList.map((m) => m.label) : ['ไม่มีข้อมูล'],
        datasets: [
          {
            label: 'ค่าเฉลี่ยรายเดือน (µg/m³)',
            data: mList.length ? mList.map((m) => m.avg) : [0],
            backgroundColor: mList.length ? mList.map((m) => getPm25LevelColor(m.avg)) : ['#cbd5e1'],
            borderRadius: 6,
            order: 2
          },
          {
            label: 'ค่าสูงสุดรายเดือน (µg/m³)',
            type: 'line',
            data: mList.length ? mList.map((m) => m.max) : [0],
            borderColor: '#ef4444',
            backgroundColor: '#ef4444',
            pointRadius: 4,
            tension: 0.25,
            order: 1
          },
          {
            label: 'ค่าต่ำสุดรายเดือน (µg/m³)',
            type: 'line',
            data: mList.length ? mList.map((m) => m.min) : [0],
            borderColor: '#0ea5e9',
            backgroundColor: '#0ea5e9',
            borderDash: [4, 4],
            pointRadius: 3,
            tension: 0.25,
            order: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true } },
        plugins: {
          tooltip: {
            callbacks: {
              afterBody: (items) => {
                if (!items.length || !mList[items[0].dataIndex]) return '';
                const info = mList[items[0].dataIndex];
                return [`บันทึกแล้ว: ${info.days} วัน`, `เกินมาตรฐาน (>37.5): ${info.exceedDays} วัน`];
              }
            }
          }
        }
      }
    });

    // ---- 2. Yearly Aggregation ----
    const yearMap = {};
    validRows.forEach((r) => {
      const y = r.date.slice(0, 4);
      if (!yearMap[y]) {
        yearMap[y] = { y, sumAvg: 0, count: 0, min: Infinity, max: -Infinity, exceedDays: 0 };
      }
      const b = yearMap[y];
      const avgVal = Number(r.avg) || 0;
      const minVal = Number(r.min);
      const maxVal = Number(r.max);
      b.sumAvg += avgVal;
      b.count += 1;
      if (!isNaN(minVal) && minVal < b.min) b.min = minVal;
      if (!isNaN(maxVal) && maxVal > b.max) b.max = maxVal;
      if (avgVal > 37.5) b.exceedDays += 1;
    });

    const yearKeys = Object.keys(yearMap).sort();
    const yList = yearKeys.map((y) => {
      const b = yearMap[y];
      const be = Number(y) + 543;
      const avg = b.count > 0 ? Math.round((b.sumAvg / b.count) * 10) / 10 : 0;
      return {
        yearAD: y,
        yearBE: be,
        label: `พ.ศ. ${be}`,
        avg,
        min: b.min === Infinity ? 0 : Math.round(b.min * 10) / 10,
        max: b.max === -Infinity ? 0 : Math.round(b.max * 10) / 10,
        days: b.count,
        exceedDays: b.exceedDays
      };
    });

    const yMeta = document.getElementById('pm25-yearly-meta');
    if (yMeta) {
      yMeta.textContent = yList.length > 0
        ? `ข้อมูลสะสม ${yList.length} ปี (รวม ${validRows.length} วัน จาก Google Sheets จริง)`
        : 'ยังไม่มีข้อมูลรายปี';
    }

    renderChart('pm25YearlyChart', {
      type: 'bar',
      data: {
        labels: yList.length ? yList.map((y) => y.label) : ['ไม่มีข้อมูล'],
        datasets: [
          {
            label: 'ค่าต่ำสุดรายปี (µg/m³)',
            data: yList.length ? yList.map((y) => y.min) : [0],
            backgroundColor: '#38bdf8',
            borderRadius: 6
          },
          {
            label: 'ค่าเฉลี่ยรายปี (µg/m³)',
            data: yList.length ? yList.map((y) => y.avg) : [0],
            backgroundColor: yList.length ? yList.map((y) => getPm25LevelColor(y.avg)) : ['#cbd5e1'],
            borderRadius: 6
          },
          {
            label: 'ค่าสูงสุดรายปี (µg/m³)',
            data: yList.length ? yList.map((y) => y.max) : [0],
            backgroundColor: '#f87171',
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true } },
        plugins: {
          tooltip: {
            callbacks: {
              afterBody: (items) => {
                if (!items.length || !yList[items[0].dataIndex]) return '';
                const info = yList[items[0].dataIndex];
                return [`จำนวนวันที่มีข้อมูล: ${info.days} วัน`, `วันเกินมาตรฐาน (>37.5): ${info.exceedDays} วัน`];
              }
            }
          }
        }
      }
    });

    const yBadges = document.getElementById('pm25-yearly-badges');
    if (yBadges) {
      yBadges.innerHTML = yList.map((y) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
          <strong>${escapeHTML(y.label)}:</strong>
          เฉลี่ย <strong style="color:${escapeHTML(getPm25LevelColor(y.avg))}">${y.avg.toFixed(1)}</strong> µg/m³
          • สูงสุด <strong class="text-rose-600">${y.max.toFixed(1)}</strong>
          • บันทึก ${y.days} วัน (เกินเกณฑ์ ${y.exceedDays} วัน)
        </span>
      `).join('');
    }
  }

  /* ================= VIEW 4: FIRE EXTINGUISHER ================= */

  async function loadFireView(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'fire', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews.fire = true;
      const d = resp.data;
      cachedFireTanks = d.tanks || [];

      document.getElementById('fire-stat-total').textContent = String(d.stats.total);
      document.getElementById('fire-stat-inspected').textContent = String(d.stats.inspectedThisMonth);
      document.getElementById('fire-stat-ready').textContent = String(d.stats.ready);
      document.getElementById('fire-stat-pending-note').textContent = `(รอตรวจ ${d.stats.pending} ถัง)`;
      document.getElementById('fire-stat-damaged').textContent = String(d.stats.damaged);

      // Populate Building Filter
      const bldgSel = document.getElementById('fire-building-filter');
      const curVal = bldgSel.value;
      const bldgs = Object.keys(d.byBuilding || {});
      bldgSel.innerHTML = '<option value="">ทุกอาคาร</option>' + bldgs.map((b) => `<option value="${escapeHTML(b)}">${escapeHTML(b)}</option>`).join('');
      if (bldgs.includes(curVal)) bldgSel.value = curVal;

      // Charts
      renderChart('fireBarChart', {
        type: 'bar',
        data: { labels: bldgs, datasets: [{ label: 'จำนวนถัง', data: bldgs.map((b) => d.byBuilding[b]), backgroundColor: '#f43f5e', borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
      });
      const types = Object.keys(d.byType || {});
      renderChart('fireDoughnutChart', {
        type: 'doughnut',
        data: { labels: types, datasets: [{ data: types.map((t) => d.byType[t]), backgroundColor: ['#f43f5e', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'] }] },
        options: { responsive: true, maintainAspectRatio: false }
      });

      renderFireTable();
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลถังดับเพลิงได้', true);
    }
  }

  function renderFireTable() {
    const q = (document.getElementById('fire-search').value || '').toLowerCase();
    const bldg = document.getElementById('fire-building-filter').value;
    const rows = cachedFireTanks.filter((t) => {
      if (bldg && t.building !== bldg) return false;
      if (q && !`${t.id} ${t.type} ${t.building} ${t.location} ${t.status}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const tbody = document.getElementById('fire-registry-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="py-8 text-center text-slate-400">ไม่พบข้อมูลถังดับเพลิง</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((t) => {
      const stCls = t.status.includes('ชำรุด') ? 'bg-rose-100 text-rose-700' : (t.status.includes('รอตรวจ') ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700');
      const srcBadge = t.origin === 'source' ? '<span class="text-[11px] text-slate-500">FireCheck DB</span>' : '<span class="text-[11px] text-rose-700 font-semibold">OHS Master</span>';
      const delBtn = t.origin === 'master'
        ? `<button type="button" data-fire-del="${escapeHTML(t.id)}" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold">ลบ</button>`
        : '';
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-bold text-slate-800">${escapeHTML(t.id)}</td>
          <td class="py-3 px-4">${escapeHTML(t.type)}</td>
          <td class="py-3 px-4">${escapeHTML(t.size)}</td>
          <td class="py-3 px-4">${escapeHTML(t.building)}</td>
          <td class="py-3 px-4">${escapeHTML(t.location)}</td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${stCls}">${escapeHTML(t.status)}</span></td>
          <td class="py-3 px-4">${srcBadge}</td>
          <td class="py-3 px-4 text-center space-x-1">
            <button type="button" data-fire-edit="${escapeHTML(t.id)}" class="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold">แก้ไข</button>
            ${delBtn}
          </td>
        </tr>
      `;
    }).join('');
  }

  /* ================= VIEW 5: EMERGENCY LIGHTING ================= */

  async function loadEmergencyView(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'emergency', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews.emergency = true;
      const d = resp.data;
      cachedEmergencyLights = d.lights || [];

      document.getElementById('em-stat-total').textContent = String(d.stats.total);
      document.getElementById('em-stat-inspected').textContent = String(d.stats.inspectedThisMonth);
      document.getElementById('em-stat-normal').textContent = String(d.stats.normal);
      document.getElementById('em-stat-broken').textContent = String(d.stats.broken);

      renderChart('emergencyBarChart', {
        type: 'bar',
        data: {
          labels: ['ทั้งหมด', 'ตรวจเดือนนี้', 'ปกติ', 'ชำรุด/แบตเสื่อม'],
          datasets: [{ label: 'จำนวนจุด', data: [d.stats.total, d.stats.inspectedThisMonth, d.stats.normal, d.stats.broken], backgroundColor: ['#64748b', '#f59e0b', '#10b981', '#f43f5e'], borderRadius: 6 }]
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
      });

      renderEmergencyTable();
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลไฟฉุกเฉินได้', true);
    }
  }

  function renderEmergencyTable() {
    const q = (document.getElementById('emergency-search').value || '').toLowerCase();
    const rows = cachedEmergencyLights.filter((l) => !q || `${l.id} ${l.type} ${l.building} ${l.location} ${l.status}`.toLowerCase().includes(q));
    const tbody = document.getElementById('emergency-registry-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-slate-400">ยังไม่มีรายการไฟฉุกเฉินในฐานข้อมูล (0 รายการ — กดปุ่ม "ลงทะเบียนไฟฉุกเฉินใหม่" เพื่อเพิ่มข้อมูลจริง)</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((l) => {
      const stCls = l.status.includes('ชำรุด') || l.status.includes('ไม่ปกติ') ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700';
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-bold text-slate-800">${escapeHTML(l.id)}</td>
          <td class="py-3 px-4">${escapeHTML(l.type)}</td>
          <td class="py-3 px-4">${escapeHTML(l.building)}</td>
          <td class="py-3 px-4">${escapeHTML(l.location)}</td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${stCls}">${escapeHTML(l.status)}</span></td>
          <td class="py-3 px-4 text-center space-x-1">
            <button type="button" data-em-edit="${escapeHTML(l.id)}" class="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold">แก้ไข</button>
            <button type="button" data-em-del="${escapeHTML(l.id)}" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold">ลบ</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  /* ================= VIEW 6: RESTROOM CLEANING ================= */

  async function loadRestroomView(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'restroom', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews['restroom-check'] = true;
      const d = resp.data;
      cachedRestroomZones = d.zones || [];

      document.getElementById('rr-stat-zones').textContent = String(d.stats.totalZones);
      document.getElementById('rr-stat-today').textContent = String(d.stats.cleanedToday);
      document.getElementById('rr-stat-month').textContent = `/ เดือนนี้ ${d.stats.cleanedThisMonth} ครั้ง (สะสม ${d.stats.totalReports})`;
      document.getElementById('rr-stat-clean').textContent = String(d.stats.cleanReady);
      document.getElementById('rr-stat-issues').textContent = String(d.stats.issues);

      const dates = Object.keys(d.dailyCounts || {}).sort();
      renderChart('restroomBarChart', {
        type: 'bar',
        data: {
          labels: dates.length ? dates : ['ยังไม่มีบันทึก'],
          datasets: [{ label: 'จำนวนครั้งที่ทำความสะอาด', data: dates.length ? dates.map((dt) => d.dailyCounts[dt]) : [0], backgroundColor: '#0ea5e9', borderRadius: 6 }]
        },
        options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
      });

      renderRestroomTable();
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลห้องน้ำได้', true);
    }
  }

  function renderRestroomTable() {
    const q = (document.getElementById('restroom-search').value || '').toLowerCase();
    const rows = cachedRestroomZones.filter((z) => !q || `${z.id} ${z.type} ${z.building} ${z.location} ${z.maid} ${z.status}`.toLowerCase().includes(q));
    const tbody = document.getElementById('restroom-registry-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-8 text-center text-slate-400">ไม่พบข้อมูลจุดตรวจห้องน้ำ</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((z) => {
      const stCls = z.status.includes('ปัญหา') ? 'bg-rose-100 text-rose-700' : (z.status.includes('สะอาด') ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800');
      const actions = z.origin === 'master'
        ? `<button type="button" data-rr-edit="${escapeHTML(z.id)}" class="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold">แก้ไข</button>
           <button type="button" data-rr-del="${escapeHTML(z.id)}" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold">ลบ</button>`
        : '<span class="text-[11px] text-slate-400">ระบบต้นทาง</span>';
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-bold text-slate-800">${escapeHTML(z.id)}</td>
          <td class="py-3 px-4">${escapeHTML(z.type)}</td>
          <td class="py-3 px-4">${escapeHTML(z.building)}</td>
          <td class="py-3 px-4">${escapeHTML(z.location)}</td>
          <td class="py-3 px-4">${escapeHTML(z.maid || '-')}</td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${stCls}">${escapeHTML(z.status)}</span></td>
          <td class="py-3 px-4 text-center space-x-1">${actions}</td>
        </tr>
      `;
    }).join('');
  }

  /* ================= VIEW 7: THAI RESTROOM CERT (HAS) ================= */

  async function loadCertView(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'cert', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews['restroom-cert'] = true;
      const d = resp.data;
      cachedCerts = d.certs || [];

      document.getElementById('cert-stat-all').textContent = String(d.stats.all);
      document.getElementById('cert-stat-approved').textContent = String(d.stats.approved);
      document.getElementById('cert-stat-pending').textContent = String(d.stats.pending + d.stats.processing);
      document.getElementById('cert-stat-incomplete').textContent = String(d.stats.incomplete);

      const cats = Object.keys(d.byCategory || {});
      renderChart('certDoughnutChart', {
        type: 'doughnut',
        data: { labels: cats.length ? cats : ['ไม่มีข้อมูล'], datasets: [{ data: cats.length ? cats.map((c) => d.byCategory[c]) : [1], backgroundColor: ['#10b981', '#f59e0b', '#3b82f6', '#8b5cf6', '#f43f5e'] }] },
        options: { responsive: true, maintainAspectRatio: false }
      });

      renderCertTable();
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลใบรับรองส้วมได้', true);
    }
  }

  function renderCertTable() {
    const q = (document.getElementById('cert-search').value || '').toLowerCase();
    const stFilter = document.getElementById('cert-status-filter').value;
    const rows = cachedCerts.filter((c) => {
      if (stFilter && !c.status.includes(stFilter)) return false;
      if (q && !`${c.certNo} ${c.placeName} ${c.category} ${c.status}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const tbody = document.getElementById('cert-registry-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="py-8 text-center text-slate-400">ไม่พบรายการใบรับรองมาตรฐานส้วม</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((c) => {
      const cls = c.status.includes('ผ่าน') ? 'bg-emerald-100 text-emerald-700' : (c.status.includes('ไม่ครบ') ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800');
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-bold text-slate-800">${escapeHTML(c.certNo)}</td>
          <td class="py-3 px-4">${escapeHTML(c.placeName)}</td>
          <td class="py-3 px-4">${escapeHTML(c.category)}</td>
          <td class="py-3 px-4 text-slate-500">${escapeHTML(c.issuedDate || '-')}</td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${cls}">${escapeHTML(c.status)}</span></td>
        </tr>
      `;
    }).join('');
  }

  /* ================= VIEW 8: CHEMICAL SCREENING ================= */

  async function loadChemicalView(nocache = false) {
    try {
      const resp = await callApi({ action: 'getData', system: 'chemical', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews.chemical = true;
      const d = resp.data;
      cachedChemicals = d.records || [];

      document.getElementById('chem-stat-total').textContent = String(d.stats.total);
      document.getElementById('chem-stat-normal').textContent = String(d.stats.normal);
      document.getElementById('chem-stat-risk').textContent = String(d.stats.atRisk);
      document.getElementById('chem-stat-unsafe').textContent = String(d.stats.unsafe);
      renderChemicalTable();
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลคัดกรองสารเคมีได้', true);
    }
  }

  function renderChemicalTable() {
    const q = (document.getElementById('chemical-search').value || '').toLowerCase();
    const risk = document.getElementById('chemical-risk-filter').value;
    const rows = cachedChemicals.filter((r) => {
      if (risk && r.riskLevel !== risk) return false;
      if (q && !`${r.recordId} ${r.fullName} ${r.groupType} ${r.riskLevel} ${r.result}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const tbody = document.getElementById('chemical-registry-tbody');
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-8 text-center text-slate-400">ยังไม่มีข้อมูลผู้คัดกรองสารเคมี (0 คน)</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map((r) => {
      const cls = r.riskLevel === 'ไม่ปลอดภัย' ? 'bg-rose-100 text-rose-700' : (r.riskLevel === 'มีความเสี่ยง' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700');
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-bold text-slate-800">${escapeHTML(r.recordId)}</td>
          <td class="py-3 px-4 text-slate-500">${escapeHTML(r.date)}</td>
          <td class="py-3 px-4 font-semibold">${escapeHTML(r.fullName)}</td>
          <td class="py-3 px-4">${escapeHTML(r.groupType)}</td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${cls}">${escapeHTML(r.riskLevel)}</span></td>
          <td class="py-3 px-4 text-slate-600">${escapeHTML(r.result || '-')}</td>
          <td class="py-3 px-4 text-center">
            <button type="button" data-chem-del="${escapeHTML(r.recordId)}" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold">ลบ</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  /* ================= VIEW 2: REPORTING CENTER ================= */

  async function loadReportView() {
    const reportSystem = document.getElementById('report-system-select').value;
    const startDate = document.getElementById('report-start-date').value;
    const endDate = document.getElementById('report-end-date').value;
    try {
      const resp = await callApi({ action: 'getData', system: 'report', data: { reportSystem, startDate, endDate } });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      loadedViews.report = true;
      cachedReportRows = resp.data.rows || [];
      document.getElementById('report-row-count').textContent = `${cachedReportRows.length} รายการ`;
      const tbody = document.getElementById('report-results-tbody');
      if (cachedReportRows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-slate-400">ไม่พบข้อมูลตามเงื่อนไขที่เลือก</td></tr>';
        return;
      }
      tbody.innerHTML = cachedReportRows.map((r) => `
        <tr class="hover:bg-slate-50">
          <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHTML(r.system)}</td>
          <td class="py-2.5 px-4 text-slate-500">${escapeHTML(r.date)}</td>
          <td class="py-2.5 px-4 font-mono text-xs">${escapeHTML(r.code)}</td>
          <td class="py-2.5 px-4">${escapeHTML(r.title)}</td>
          <td class="py-2.5 px-4 text-slate-600">${escapeHTML(r.detail)}</td>
          <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">${escapeHTML(r.status)}</span></td>
        </tr>
      `).join('');
    } catch (err) {
      showToast(err.message || 'ไม่สามารถดึงรายงานข้อมูลได้', true);
    }
  }

  function exportReportCsv() {
    if (cachedReportRows.length === 0) {
      showToast('กรุณากด "แสดงรายงานข้อมูลจริง" ก่อนส่งออก CSV', true);
      return;
    }
    const cell = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
    const lines = [['ระบบ', 'วันที่', 'รหัสอ้างอิง', 'รายการ/สถานที่', 'รายละเอียด', 'สถานะ'].map(cell).join(',')];
    cachedReportRows.forEach((r) => {
      lines.push([r.system, r.date, r.code, r.title, r.detail, r.status].map(cell).join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ohs_report_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('ส่งออกไฟล์ CSV (UTF-8 BOM) เรียบร้อยแล้ว');
  }

  /* ================= VIEW 10: ADMIN PANEL (RBAC + DATA SOURCES + AUDIT) ================= */

  async function loadAdminSettingsView(nocache = true) {
    try {
      const resp = await callApi({ action: 'getData', system: 'settings', nocache });
      if (resp.status !== 'success' || !resp.data) throw new Error(resp.message);
      cachedAdminUsers = resp.data.users || [];

      // Init task filter select once
      const filterSel = document.getElementById('settings-task-filter');
      if (filterSel && filterSel.options.length <= 1) {
        MENU_CATALOG.forEach((m) => {
          const o = document.createElement('option');
          o.value = m.id;
          o.textContent = m.label;
          filterSel.appendChild(o);
        });
      }

      renderTaskCoverageCards();
      renderSettingsUsersTable();

      // Data Sources table
      const dsTbody = document.getElementById('settings-datasources-tbody');
      const dsList = resp.data.dataSources || [];
      dsTbody.innerHTML = dsList.map((ds) => `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4 font-semibold text-slate-800">${escapeHTML(ds.systemName)}</td>
          <td class="py-3 px-4 font-mono text-xs text-slate-500">${escapeHTML(ds.spreadsheetId)}</td>
          <td class="py-3 px-4 text-xs text-slate-600">${escapeHTML(ds.tabNames)}</td>
          <td class="py-3 px-4"><span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700">${escapeHTML(ds.syncStatus)} (${ds.recordCount})</span></td>
          <td class="py-3 px-4 text-xs text-slate-500">${escapeHTML((ds.lastSyncAt || '').replace('T', ' ').slice(0, 19))}</td>
        </tr>
      `).join('');

      // Audit Logs table
      const alTbody = document.getElementById('settings-audit-tbody');
      const logs = resp.data.auditLogs || [];
      alTbody.innerHTML = logs.length === 0
        ? '<tr><td colspan="5" class="py-6 text-center text-slate-400">ยังไม่มีบันทึก Audit Logs</td></tr>'
        : logs.map((l) => `
          <tr class="hover:bg-slate-50">
            <td class="py-2 px-4 text-slate-500">${escapeHTML((l.timestamp || '').replace('T', ' ').slice(0, 19))}</td>
            <td class="py-2 px-4 font-semibold text-slate-700">${escapeHTML(l.username)}</td>
            <td class="py-2 px-4"><span class="px-2 py-0.5 rounded text-[11px] font-bold ${l.action.includes('DENIED') || l.action.includes('FAIL') || l.action.includes('LOCK') ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-700'}">${escapeHTML(l.action)}</span></td>
            <td class="py-2 px-4 text-slate-600">${escapeHTML(l.system)}</td>
            <td class="py-2 px-4 text-slate-600">${escapeHTML(l.detail)}</td>
          </tr>
        `).join('');
    } catch (err) {
      showToast(err.message || 'ไม่สามารถโหลดข้อมูลหน้าผู้ดูแลระบบได้', true);
    }
  }

  function renderTaskCoverageCards() {
    const wrap = document.getElementById('settings-task-overview');
    const selectedTask = document.getElementById('settings-task-filter').value;
    wrap.innerHTML = MENU_CATALOG.map((m) => {
      const holders = cachedAdminUsers.filter((u) => u.status === 'active' && (u.permissions.includes(m.id) || (m.id !== 'settings' && u.permissions.includes('settings'))));
      const isSelected = selectedTask === m.id;
      return `
        <button type="button" data-task-card="${escapeHTML(m.id)}" class="text-left p-3 rounded-xl border transition ${isSelected ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-200' : 'border-slate-200 bg-slate-50 hover:bg-white'}">
          <p class="text-xs font-bold text-slate-800 truncate">${escapeHTML(m.short)}</p>
          <p class="text-lg font-extrabold text-emerald-700 mt-0.5">${holders.length} <span class="text-[11px] font-normal text-slate-500">คน</span></p>
          <p class="text-[11px] text-slate-500 truncate">${escapeHTML(holders.slice(0, 2).map((u) => u.name).join(', ') || '-')}</p>
        </button>
      `;
    }).join('');
  }

  function renderSettingsUsersTable() {
    const q = (document.getElementById('settings-user-search').value || '').toLowerCase();
    const taskFilter = document.getElementById('settings-task-filter').value;
    const list = cachedAdminUsers.filter((u) => {
      if (taskFilter && !u.permissions.includes(taskFilter)) return false;
      if (q && !`${u.username} ${u.name} ${u.roleDisplay}`.toLowerCase().includes(q)) return false;
      return true;
    });
    document.getElementById('settings-user-count-badge').textContent = `${list.length} คน`;

    const tbody = document.getElementById('settings-users-tbody');
    tbody.innerHTML = list.map((u) => {
      const badges = (u.permissions || []).map((pid) => {
        const meta = MENU_CATALOG.find((m) => m.id === pid);
        return meta ? `<span class="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border ${meta.badge}">${escapeHTML(meta.short)}</span>` : '';
      }).join(' ');
      const reqHtml = (u.requestedPermissions && u.requestedPermissions.length > 0)
        ? `<div class="mt-1.5 flex flex-wrap items-center gap-1.5 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 text-[11px] text-amber-900">
             <span class="font-bold">ขอสิทธิ์เพิ่ม:</span>
             <span>${escapeHTML(u.requestedPermissions.map((id) => (MENU_CATALOG.find((m) => m.id === id) || {}).short || id).join(', '))}</span>
             <button type="button" data-quick-approve="${escapeHTML(u.username)}" class="ml-auto px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold">อนุมัติทันที</button>
           </div>`
        : '';
      const delBtn = u.username !== 'admin' && u.username !== currentUser.username
        ? `<button type="button" data-user-del="${escapeHTML(u.username)}" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold">ลบ</button>`
        : '';
      return `
        <tr class="hover:bg-slate-50">
          <td class="py-3 px-4">
            <p class="font-bold text-slate-800">${escapeHTML(u.name)}</p>
            <p class="text-xs text-slate-500">@${escapeHTML(u.username)} • ${escapeHTML(u.roleDisplay)}</p>
          </td>
          <td class="py-3 px-4"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${u.status === 'active' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">${u.status === 'active' ? 'ใช้งานปกติ' : 'ระงับชั่วคราว'}</span></td>
          <td class="py-3 px-4"><div class="flex flex-wrap gap-1">${badges}</div>${reqHtml}</td>
          <td class="py-3 px-4 text-center whitespace-nowrap space-x-1">
            <button type="button" data-user-edit="${escapeHTML(u.username)}" class="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold">กำหนดสิทธิ์</button>
            ${delBtn}
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderPermissionCheckboxes(containerId, selected, isPrimaryAdmin) {
    const el = document.getElementById(containerId);
    el.innerHTML = MENU_CATALOG.map((m) => {
      const checked = selected.includes(m.id) || m.id === 'dashboard' || (isPrimaryAdmin && m.id === 'settings');
      const disabled = m.id === 'dashboard' || (isPrimaryAdmin && m.id === 'settings');
      return `
        <label class="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer hover:bg-white">
          <input type="checkbox" value="${escapeHTML(m.id)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} class="perm-chk rounded text-blue-600">
          <span class="text-xs font-semibold text-slate-700">${escapeHTML(m.label)}</span>
        </label>
      `;
    }).join('');
  }

  function openEditUserModal(username) {
    const u = cachedAdminUsers.find((x) => x.username === username);
    if (!u) return;
    document.getElementById('perm-edit-username').value = u.username;
    document.getElementById('perm-edit-name').value = u.name;
    document.getElementById('perm-edit-role').value = u.roleDisplay;
    document.getElementById('perm-edit-status').value = u.status;
    document.getElementById('perm-edit-status').disabled = (u.username === 'admin');

    const reqBox = document.getElementById('perm-requested-box');
    if (u.requestedPermissions && u.requestedPermissions.length > 0) {
      document.getElementById('perm-requested-list').textContent = u.requestedPermissions.map((id) => (MENU_CATALOG.find((m) => m.id === id) || {}).short || id).join(', ');
      reqBox.classList.remove('hidden');
    } else {
      reqBox.classList.add('hidden');
    }
    renderPermissionCheckboxes('perm-checkboxes-grid', u.permissions || ['dashboard'], u.username === 'admin');
    openModal('modal-user-permissions');
  }

  /* ================= CRUD MODAL SUBMIT HANDLERS ================= */

  function bindAllEvents() {
    // Auth Tabs & Forms
    document.getElementById('auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
    document.getElementById('auth-tab-register').addEventListener('click', () => switchAuthTab('register'));
    document.getElementById('login-form').addEventListener('submit', handleLoginSubmit);
    document.getElementById('register-form').addEventListener('submit', handleRegisterSubmit);
    document.getElementById('btn-logout').addEventListener('click', handleLogout);

    // Sidebar Navigation & Collapse
    document.querySelectorAll('.menu-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.getElementById('btn-sidebar-collapse').addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('collapsed');
    });
    document.getElementById('btn-mobile-sidebar-open').addEventListener('click', () => toggleMobileSidebar(true));
    document.getElementById('btn-mobile-sidebar-close').addEventListener('click', () => toggleMobileSidebar(false));
    document.getElementById('mobile-sidebar-backdrop').addEventListener('click', () => toggleMobileSidebar(false));

    // Close Modal Buttons
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    // Confirm Delete Execute
    document.getElementById('btn-confirm-delete-execute').addEventListener('click', async () => {
      if (!pendingDeleteFn) return;
      const fn = pendingDeleteFn;
      pendingDeleteFn = null;
      closeModal('modal-confirm-delete');
      try { await fn(); } catch (err) { showToast(err.message || 'ลบข้อมูลไม่สำเร็จ', true); }
    });

    // Refresh Buttons
    document.getElementById('btn-refresh-dashboard').addEventListener('click', () => loadDashboardSummary(true));
    document.getElementById('btn-refresh-pm25').addEventListener('click', () => loadPm25View(true));
    document.getElementById('btn-refresh-fire').addEventListener('click', () => loadFireView(true));
    document.getElementById('btn-refresh-emergency').addEventListener('click', () => loadEmergencyView(true));
    document.getElementById('btn-refresh-restroom').addEventListener('click', () => loadRestroomView(true));
    document.getElementById('btn-refresh-cert').addEventListener('click', () => loadCertView(true));

    // Search & Filters
    document.getElementById('pm25-search').addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      document.querySelectorAll('#pm25-history-tbody tr').forEach((tr) => {
        tr.classList.toggle('hidden', !tr.textContent.toLowerCase().includes(q));
      });
    });
    const pm25YearFilter = document.getElementById('pm25-year-filter');
    if (pm25YearFilter) {
      pm25YearFilter.addEventListener('change', () => renderPm25MonthlyAndYearlyCharts(cachedPm25History));
    }
    const pm25TambonSel = document.getElementById('pm25-tambon-select');
    if (pm25TambonSel) {
      pm25TambonSel.addEventListener('change', renderPm25BySelectedTambon);
    }
    const btnSyncTambon = document.getElementById('btn-sync-pm25-tambon');
    if (btnSyncTambon) {
      btnSyncTambon.addEventListener('click', syncPm25TambonNow);
    }
    const btnTambonAll = document.getElementById('btn-pm25-tambon-all');
    if (btnTambonAll) {
      btnTambonAll.addEventListener('click', () => {
        if (pm25TambonSel) pm25TambonSel.value = 'all';
        renderPm25BySelectedTambon();
      });
    }
    const nearbyGrid = document.getElementById('pm25-nearby-grid');
    if (nearbyGrid) {
      nearbyGrid.addEventListener('click', (e) => {
        const card = e.target.closest('[data-tambon-card]');
        if (!card || !pm25TambonSel) return;
        pm25TambonSel.value = card.dataset.tambonCard;
        renderPm25BySelectedTambon();
      });
    }
    document.getElementById('fire-search').addEventListener('input', renderFireTable);
    document.getElementById('fire-building-filter').addEventListener('change', renderFireTable);
    document.getElementById('emergency-search').addEventListener('input', renderEmergencyTable);
    document.getElementById('restroom-search').addEventListener('input', renderRestroomTable);
    document.getElementById('cert-search').addEventListener('input', renderCertTable);
    document.getElementById('cert-status-filter').addEventListener('change', renderCertTable);
    document.getElementById('chemical-search').addEventListener('input', renderChemicalTable);
    document.getElementById('chemical-risk-filter').addEventListener('change', renderChemicalTable);

    // Report Center
    document.getElementById('btn-load-report').addEventListener('click', loadReportView);
    document.getElementById('btn-export-report-csv').addEventListener('click', exportReportCsv);

    // Fire CRUD
    document.getElementById('btn-open-fire-add').addEventListener('click', () => {
      document.getElementById('form-fire').reset();
      document.getElementById('fire-original-id').value = '';
      document.getElementById('modal-fire-title').textContent = 'ลงทะเบียนถังดับเพลิงใหม่';
      openModal('modal-fire');
    });
    document.getElementById('form-fire').addEventListener('submit', async (e) => {
      e.preventDefault();
      const orig = document.getElementById('fire-original-id').value;
      const data = {
        originalId: orig,
        id: sanitizeForSheet(document.getElementById('fire-input-id').value),
        size: document.getElementById('fire-input-size').value,
        type: document.getElementById('fire-input-type').value,
        building: sanitizeForSheet(document.getElementById('fire-input-bldg').value),
        location: sanitizeForSheet(document.getElementById('fire-input-loc').value),
        installDate: document.getElementById('fire-input-date').value,
        status: document.getElementById('fire-input-status').value
      };
      try {
        const resp = await callApi({ action: orig ? 'update' : 'create', system: 'fire', data });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-fire');
        showToast(resp.message);
        await loadFireView(true);
        loadedViews.dashboard = false;
      } catch (err) { showToast(err.message, true); }
    });
    document.getElementById('fire-registry-tbody').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-fire-edit]');
      if (editBtn) {
        const t = cachedFireTanks.find((x) => x.id === editBtn.dataset.fireEdit);
        if (!t) return;
        document.getElementById('fire-original-id').value = t.id;
        document.getElementById('fire-input-id').value = t.id;
        document.getElementById('fire-input-type').value = t.type;
        document.getElementById('fire-input-size').value = t.size;
        document.getElementById('fire-input-bldg').value = t.building;
        document.getElementById('fire-input-loc').value = t.location;
        document.getElementById('fire-input-date').value = t.installDate || '';
        document.getElementById('fire-input-status').value = t.status;
        document.getElementById('modal-fire-title').textContent = `แก้ไขข้อมูลถังดับเพลิง (${t.id})`;
        openModal('modal-fire');
        return;
      }
      const delBtn = e.target.closest('[data-fire-del]');
      if (delBtn) {
        const id = delBtn.dataset.fireDel;
        confirmDelete(`ถังดับเพลิง ${id}`, async () => {
          const resp = await callApi({ action: 'delete', system: 'fire', data: { id } });
          if (resp.status !== 'success') throw new Error(resp.message);
          showToast(resp.message);
          await loadFireView(true);
          loadedViews.dashboard = false;
        });
      }
    });

    // Emergency Lighting CRUD
    document.getElementById('btn-open-emergency-add').addEventListener('click', () => {
      document.getElementById('form-emergency').reset();
      document.getElementById('em-original-id').value = '';
      document.getElementById('modal-emergency-title').textContent = 'ลงทะเบียนไฟฉุกเฉินใหม่';
      openModal('modal-emergency');
    });
    document.getElementById('form-emergency').addEventListener('submit', async (e) => {
      e.preventDefault();
      const orig = document.getElementById('em-original-id').value;
      const data = {
        originalId: orig,
        id: sanitizeForSheet(document.getElementById('em-input-id').value),
        type: document.getElementById('em-input-type').value,
        building: sanitizeForSheet(document.getElementById('em-input-bldg').value),
        location: sanitizeForSheet(document.getElementById('em-input-loc').value),
        installDate: document.getElementById('em-input-date').value,
        status: document.getElementById('em-input-status').value
      };
      try {
        const resp = await callApi({ action: orig ? 'update' : 'create', system: 'emergency', data });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-emergency');
        showToast(resp.message);
        await loadEmergencyView(true);
        loadedViews.dashboard = false;
      } catch (err) { showToast(err.message, true); }
    });
    document.getElementById('emergency-registry-tbody').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-em-edit]');
      if (editBtn) {
        const l = cachedEmergencyLights.find((x) => x.id === editBtn.dataset.emEdit);
        if (!l) return;
        document.getElementById('em-original-id').value = l.id;
        document.getElementById('em-input-id').value = l.id;
        document.getElementById('em-input-type').value = l.type;
        document.getElementById('em-input-bldg').value = l.building;
        document.getElementById('em-input-loc').value = l.location;
        document.getElementById('em-input-date').value = l.installDate || '';
        document.getElementById('em-input-status').value = l.status;
        document.getElementById('modal-emergency-title').textContent = `แก้ไขข้อมูลไฟฉุกเฉิน (${l.id})`;
        openModal('modal-emergency');
        return;
      }
      const delBtn = e.target.closest('[data-em-del]');
      if (delBtn) {
        const id = delBtn.dataset.emDel;
        confirmDelete(`ไฟฉุกเฉิน ${id}`, async () => {
          const resp = await callApi({ action: 'delete', system: 'emergency', data: { id } });
          if (resp.status !== 'success') throw new Error(resp.message);
          showToast(resp.message);
          await loadEmergencyView(true);
          loadedViews.dashboard = false;
        });
      }
    });

    // Restroom CRUD
    document.getElementById('btn-open-restroom-add').addEventListener('click', () => {
      document.getElementById('form-restroom').reset();
      document.getElementById('rr-original-id').value = '';
      document.getElementById('modal-restroom-title').textContent = 'ลงทะเบียนจุดตรวจห้องน้ำใหม่';
      openModal('modal-restroom');
    });
    document.getElementById('form-restroom').addEventListener('submit', async (e) => {
      e.preventDefault();
      const orig = document.getElementById('rr-original-id').value;
      const data = {
        originalId: orig,
        id: sanitizeForSheet(document.getElementById('rr-input-id').value),
        type: document.getElementById('rr-input-type').value,
        building: sanitizeForSheet(document.getElementById('rr-input-bldg').value),
        location: sanitizeForSheet(document.getElementById('rr-input-loc').value),
        maid: sanitizeForSheet(document.getElementById('rr-input-maid').value),
        status: document.getElementById('rr-input-status').value
      };
      try {
        const resp = await callApi({ action: orig ? 'update' : 'create', system: 'restroom', data });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-restroom');
        showToast(resp.message);
        await loadRestroomView(true);
        loadedViews.dashboard = false;
      } catch (err) { showToast(err.message, true); }
    });
    document.getElementById('restroom-registry-tbody').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-rr-edit]');
      if (editBtn) {
        const z = cachedRestroomZones.find((x) => x.id === editBtn.dataset.rrEdit);
        if (!z) return;
        document.getElementById('rr-original-id').value = z.id;
        document.getElementById('rr-input-id').value = z.id;
        document.getElementById('rr-input-type').value = z.type;
        document.getElementById('rr-input-bldg').value = z.building;
        document.getElementById('rr-input-loc').value = z.location;
        document.getElementById('rr-input-maid').value = z.maid;
        document.getElementById('rr-input-status').value = z.status;
        document.getElementById('modal-restroom-title').textContent = `แก้ไขจุดตรวจห้องน้ำ (${z.id})`;
        openModal('modal-restroom');
        return;
      }
      const delBtn = e.target.closest('[data-rr-del]');
      if (delBtn) {
        const id = delBtn.dataset.rrDel;
        confirmDelete(`จุดตรวจห้องน้ำ ${id}`, async () => {
          const resp = await callApi({ action: 'delete', system: 'restroom', data: { id } });
          if (resp.status !== 'success') throw new Error(resp.message);
          showToast(resp.message);
          await loadRestroomView(true);
          loadedViews.dashboard = false;
        });
      }
    });

    // Chemical CRUD
    document.getElementById('btn-open-chemical-add').addEventListener('click', () => {
      document.getElementById('form-chemical').reset();
      document.getElementById('chem-input-date').value = new Date().toISOString().slice(0, 10);
      openModal('modal-chemical');
    });
    document.getElementById('form-chemical').addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = {
        date: document.getElementById('chem-input-date').value,
        groupType: document.getElementById('chem-input-group').value,
        fullName: sanitizeForSheet(document.getElementById('chem-input-name').value),
        riskLevel: document.getElementById('chem-input-risk').value,
        result: sanitizeForSheet(document.getElementById('chem-input-result').value)
      };
      try {
        const resp = await callApi({ action: 'create', system: 'chemical', data });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-chemical');
        showToast(resp.message);
        await loadChemicalView(true);
        loadedViews.dashboard = false;
      } catch (err) { showToast(err.message, true); }
    });
    document.getElementById('chemical-registry-tbody').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-chem-del]');
      if (!delBtn) return;
      const id = delBtn.dataset.chemDel;
      confirmDelete(`รายการคัดกรองสารเคมี ${id}`, async () => {
        const resp = await callApi({ action: 'delete', system: 'chemical', data: { id } });
        if (resp.status !== 'success') throw new Error(resp.message);
        showToast(resp.message);
        await loadChemicalView(true);
        loadedViews.dashboard = false;
      });
    });

    // Admin Settings Events
    document.getElementById('settings-user-search').addEventListener('input', renderSettingsUsersTable);
    document.getElementById('settings-task-filter').addEventListener('change', () => { renderTaskCoverageCards(); renderSettingsUsersTable(); });
    document.getElementById('btn-settings-clear-filter').addEventListener('click', () => {
      document.getElementById('settings-task-filter').value = '';
      renderTaskCoverageCards();
      renderSettingsUsersTable();
    });
    document.getElementById('settings-task-overview').addEventListener('click', (e) => {
      const card = e.target.closest('[data-task-card]');
      if (!card) return;
      document.getElementById('settings-task-filter').value = card.dataset.taskCard;
      renderTaskCoverageCards();
      renderSettingsUsersTable();
    });
    document.getElementById('settings-users-tbody').addEventListener('click', async (e) => {
      const approveBtn = e.target.closest('[data-quick-approve]');
      if (approveBtn) {
        const u = cachedAdminUsers.find((x) => x.username === approveBtn.dataset.quickApprove);
        if (!u) return;
        const merged = Array.from(new Set((u.permissions || ['dashboard']).concat(u.requestedPermissions || [])));
        try {
          const resp = await callApi({ action: 'adminUserUpdate', data: { username: u.username, name: u.name, roleDisplay: u.roleDisplay, status: u.status, permissions: merged, clearRequested: true } });
          if (resp.status !== 'success') throw new Error(resp.message);
          showToast(`อนุมัติสิทธิ์ตามคำขอให้ ${u.username} เรียบร้อยแล้ว`);
          await loadAdminSettingsView(true);
        } catch (err) { showToast(err.message, true); }
        return;
      }
      const editBtn = e.target.closest('[data-user-edit]');
      if (editBtn) { openEditUserModal(editBtn.dataset.userEdit); return; }
      const delBtn = e.target.closest('[data-user-del]');
      if (delBtn) {
        const uname = delBtn.dataset.userDel;
        confirmDelete(`บัญชีผู้ใช้งาน @${uname}`, async () => {
          const resp = await callApi({ action: 'adminUserDelete', data: { username: uname } });
          if (resp.status !== 'success') throw new Error(resp.message);
          showToast(resp.message);
          await loadAdminSettingsView(true);
        });
      }
    });

    document.querySelectorAll('.preset-perm-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.target;
        const list = PRESETS[btn.dataset.preset] || ['dashboard'];
        const isPrimary = targetId === 'perm-checkboxes-grid' && document.getElementById('perm-edit-username').value === 'admin';
        renderPermissionCheckboxes(targetId, list, isPrimary);
      });
    });

    document.getElementById('btn-apply-requested-perms').addEventListener('click', () => {
      const uname = document.getElementById('perm-edit-username').value;
      const u = cachedAdminUsers.find((x) => x.username === uname);
      if (!u) return;
      const merged = Array.from(new Set((u.permissions || ['dashboard']).concat(u.requestedPermissions || [])));
      renderPermissionCheckboxes('perm-checkboxes-grid', merged, uname === 'admin');
    });

    document.getElementById('form-user-permissions').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('perm-edit-username').value;
      const perms = Array.from(document.querySelectorAll('#perm-checkboxes-grid .perm-chk:checked')).map((c) => c.value);
      try {
        const resp = await callApi({
          action: 'adminUserUpdate',
          data: {
            username,
            name: sanitizeForSheet(document.getElementById('perm-edit-name').value),
            roleDisplay: sanitizeForSheet(document.getElementById('perm-edit-role').value),
            status: document.getElementById('perm-edit-status').value,
            permissions: perms,
            clearRequested: true
          }
        });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-user-permissions');
        showToast(resp.message);
        await loadAdminSettingsView(true);
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('btn-open-admin-add-user').addEventListener('click', () => {
      document.getElementById('form-admin-add-user').reset();
      renderPermissionCheckboxes('admin-add-checkboxes-grid', ['dashboard'], false);
      openModal('modal-admin-add-user');
    });
    document.getElementById('form-admin-add-user').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = document.getElementById('admin-add-password').value;
      if (pass.length < 6) { showToast('รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร', true); return; }
      const perms = Array.from(document.querySelectorAll('#admin-add-checkboxes-grid .perm-chk:checked')).map((c) => c.value);
      try {
        const passwordHash = await sha256Hex(pass);
        const resp = await callApi({
          action: 'adminUserCreate',
          data: {
            name: sanitizeForSheet(document.getElementById('admin-add-name').value),
            roleDisplay: sanitizeForSheet(document.getElementById('admin-add-role').value),
            username: document.getElementById('admin-add-username').value.trim().toLowerCase(),
            passwordHash,
            permissions: perms
          }
        });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-admin-add-user');
        showToast(resp.message);
        await loadAdminSettingsView(true);
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('btn-admin-sync-all').addEventListener('click', async () => {
      showToast('กำลังซิงค์ข้อมูลจริงจากทั้ง 5 ระบบย่อยและอัปเดตแท็บ Dashboard...');
      try {
        const resp = await callApi({ action: 'adminSyncAll' });
        if (resp.status !== 'success') throw new Error(resp.message);
        loadedViews = {};
        showToast(resp.message);
        await loadAdminSettingsView(true);
      } catch (err) { showToast(err.message, true); }
    });

    // Change Password
    document.getElementById('btn-open-change-password').addEventListener('click', () => {
      document.getElementById('form-change-password').reset();
      openModal('modal-change-password');
    });
    document.getElementById('form-change-password').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cur = document.getElementById('cp-current').value;
      const nw = document.getElementById('cp-new').value;
      const cf = document.getElementById('cp-confirm').value;
      if (nw.length < 6) { showToast('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร', true); return; }
      if (nw !== cf) { showToast('ยืนยันรหัสผ่านใหม่ไม่ตรงกัน', true); return; }
      try {
        const resp = await callApi({
          action: 'changePassword',
          currentPasswordHash: await sha256Hex(cur),
          newPasswordHash: await sha256Hex(nw)
        });
        if (resp.status !== 'success') throw new Error(resp.message);
        closeModal('modal-change-password');
        showToast(resp.message);
      } catch (err) { showToast(err.message, true); }
    });
  }

  /* ================= BOOTSTRAP ================= */
  document.addEventListener('DOMContentLoaded', () => {
    renderRegisterTaskCheckboxes();
    bindAllEvents();
    refreshIcons();
    restoreSessionOnBoot();
  });
})();
