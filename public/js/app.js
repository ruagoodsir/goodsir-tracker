(() => {
  const GOODSIR_QUIPS = [
    '账目清爽，续费不漏。',
    '好先生提醒：记得看看 5 天内即将续费的账号。',
    '不确定价格或日期？先填 0 以后再改。',
    '交付后记得填好邮箱和账号状态（ON/OFF）。',
    '多人同时协作自动同步，修改冲突会主动提醒。',
  ];

  const PLAN_OPTIONS_MAP = {
    Claude: ['Pro', 'Max', 'Ultra'],
    Gemini: ['Pro', 'Ultra 5X', 'Ultra 20X'],
    ChatGPT: ['Plus', 'Pro 100', 'Pro 200', 'Pro 500'],
    Grok: ['Premium', 'Super', 'Ultra'],
    TBD: [],
  };

  const ALLOWED_PLANS = Object.keys(PLAN_OPTIONS_MAP);
  const ALLOWED_ACCOUNT_STATUS = ['ON', 'OFF'];

  const FIELD_LABELS = {
    name: 'Name/称号',
    wechat: '微信号',
    phone: '电话',
    plan: '购买方案',
    planDetail: '具体计划',
    price: '方案价格',
    currency: '币种',
    paid: '是否支付',
    delivered: '是否交付',
    deliveryEmail: '交付号邮箱',
    accountStatus: '账号状态',
    startDate: '方案开始时间',
    nextRenewalDate: '下次续费时间',
    updatedBy: '操作人',
  };

  const PLAN_RANK = { TBD: 0, Grok: 1, ChatGPT: 2, Gemini: 3, Claude: 4 };
  const AUTO_REFRESH_INTERVAL_MS = 30000;
  const MIN_VISIBILITY_REFRESH_GAP_MS = 5000;
  const TOKEN_STORAGE_KEY = 'goodsir_auth_token';

  const runtimeConfig = window.GOODSIR_CONFIG || {};
  const isLocalHost =
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === '::1';

  const DIRECT_APPS_SCRIPT_MODE =
    runtimeConfig.apiMode === 'apps-script' ||
    (runtimeConfig.apiMode !== 'node' && !isLocalHost && Boolean(runtimeConfig.appsScriptUrl));

  function getSavedToken() {
    try {
      return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  function saveToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
      else localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  const state = {
    user: null,
    storage: null,
    activeTab: 'register',
    records: [],
    admins: [],
    sortField: null,
    sortDir: 'asc',
    filters: {
      search: '',
      plan: 'ALL',
      paid: 'ALL',
      delivered: 'ALL',
      upcomingRenewal: false,
    },
    editingUpdatedAt: null,
    conflictLatestRecord: null,
    deletingId: null,
    quipIndex: 0,
    lastSyncAt: 0,
    autoRefreshTimer: null,
    isLoadingRecords: false,
  };

  const $ = (id) => document.getElementById(id);

  function showToast(message, type = 'info') {
    const container = $('toast-container');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const icon = type === 'success' ? '✓' : type === 'error' ? '!' : '🎩';
    el.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 3000);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateDDMMYYYY(date) {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${date.getFullYear()}`;
  }

  function getTodayDDMMYYYY() {
    return formatDateDDMMYYYY(new Date());
  }

  function addOneMonthFromDDMMYYYY(baseValue) {
    let baseDate = new Date();
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(baseValue || '').trim());
    if (match && isValidStartDate(baseValue.trim())) {
      baseDate = new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
    }
    const targetDay = baseDate.getDate();
    const next = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 1);
    const maxDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(targetDay, maxDay));
    return formatDateDDMMYYYY(next);
  }

  function formatTimeHHMMSS(date = new Date()) {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function isValidStartDate(value) {
    if (value === '0') return true;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
    if (!match) return false;
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    if (year < 1900 || year > 2199 || month < 1 || month > 12) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
  }

  function isValidEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  function parseDateForSort(value) {
    if (!value || value === '0') return null;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value).trim());
    if (!match) return null;
    return Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  }

  /**
   * Returns local calendar day difference from today (0 = today, 1 = tomorrow, 5 = in 5 days).
   * Returns null if date is "0" or invalid.
   */
  function getRenewalDaysDiff(nextRenewalDate) {
    const str = String(nextRenewalDate || '').trim();
    if (!str || str === '0') return null;
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(str);
    if (!match || !isValidStartDate(str)) return null;
    const now = new Date();
    const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const targetUtc = Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
    return Math.round((targetUtc - todayUtc) / 86400000);
  }

  function isUpcomingRenewal(record) {
    const diff = getRenewalDaysDiff(record.nextRenewalDate);
    return diff !== null && diff >= 0 && diff <= 5;
  }

  function renderRenewalBadgeHtml(nextRenewalDate) {
    const diff = getRenewalDaysDiff(nextRenewalDate);
    if (diff === null || diff < 0 || diff > 5) return '';
    const text = diff === 0 ? '今天续费' : `剩 ${diff} 天`;
    return `<span class="renewal-soon-tag">${text}</span>`;
  }

  function formatPrice(price) {
    const num = Number(price);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  async function copyToClipboard(text, label) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        tmp.remove();
      }
      showToast(`已复制${label}：${text}`, 'success');
    } catch {
      showToast('复制失败，请手动长按复制', 'error');
    }
  }

  // --- API Layer (Node.js Local OR Direct Google Apps Script) ---
  async function callAppsScriptDirect(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const token = getSavedToken();

    let payload = null;
    if (url === '/api/auth/me' && method === 'GET') {
      if (!token) return { ok: true, authenticated: false };
      payload = { action: 'me', token };
    } else if (url === '/api/auth/login' && method === 'POST') {
      payload = { action: 'login', username: body.username, password: body.password };
    } else if (url === '/api/auth/logout' && method === 'POST') {
      saveToken('');
      return { ok: true, message: '已退出登录' };
    } else if (url === '/api/records' && method === 'GET') {
      payload = { action: 'listRecords', token };
    } else if (url === '/api/records' && method === 'POST') {
      payload = { action: 'createRecord', token, data: body };
    } else if (/^\/api\/records\/([^/]+)$/.test(url) && method === 'PUT') {
      const id = decodeURIComponent(url.match(/^\/api\/records\/([^/]+)$/)[1]);
      payload = {
        action: 'updateRecord',
        token,
        id,
        data: body,
        expectedUpdatedAt: body.expectedUpdatedAt || null,
      };
    } else if (/^\/api\/records\/([^/]+)$/.test(url) && method === 'DELETE') {
      const id = decodeURIComponent(url.match(/^\/api\/records\/([^/]+)$/)[1]);
      payload = { action: 'deleteRecord', token, id };
    } else if (url === '/api/admins' && method === 'GET') {
      payload = { action: 'listAdmins', token };
    } else if (url === '/api/admins' && method === 'POST') {
      payload = {
        action: 'addAdmin',
        token,
        username: body.username,
        password: body.password,
      };
    } else if (/^\/api\/admins\/([^/]+)$/.test(url) && method === 'DELETE') {
      const username = decodeURIComponent(url.match(/^\/api\/admins\/([^/]+)$/)[1]);
      payload = { action: 'removeAdmin', token, username };
    } else {
      throw new Error(`不支持的接口: ${method} ${url}`);
    }

    const res = await fetch(runtimeConfig.appsScriptUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('无法解析 Google Sheet 返回数据，请确认 Apps Script 已更新并部署为最新版本。');
    }

    if (payload.action === 'login' && data.ok && data.token) {
      saveToken(data.token);
    }

    const status = data.status || (data.ok === false ? 400 : res.status);
    if (status === 401 && url !== '/api/auth/login') {
      saveToken('');
      enterLoginView();
      throw new Error(data.message || '登录已过期，请重新登录');
    }
    if (!res.ok || data.ok === false) {
      const err = new Error(data.message || `请求失败 (${status})`);
      err.errors = data.errors;
      err.status = status;
      err.code = data.code;
      err.currentRecord = data.currentRecord;
      throw err;
    }
    return data;
  }

  async function apiRequest(url, options = {}) {
    if (DIRECT_APPS_SCRIPT_MODE) {
      return callAppsScriptDirect(url, options);
    }
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && url !== '/api/auth/login') {
      enterLoginView();
      throw new Error(data.message || '登录已过期，请重新登录');
    }
    if (!res.ok) {
      const err = new Error(data.message || `请求失败 (${res.status})`);
      err.errors = data.errors;
      err.status = res.status;
      err.code = data.code;
      err.currentRecord = data.currentRecord;
      throw err;
    }
    return data;
  }

  // --- Auto-Refresh Lifecycle ---
  function startAutoRefresh() {
    stopAutoRefresh();
    state.autoRefreshTimer = setInterval(() => {
      if (!state.user || document.visibilityState !== 'visible') return;
      loadRecords({ silent: true });
    }, AUTO_REFRESH_INTERVAL_MS);
  }

  function stopAutoRefresh() {
    if (state.autoRefreshTimer) {
      clearInterval(state.autoRefreshTimer);
      state.autoRefreshTimer = null;
    }
  }

  function updateSyncTimestamp() {
    state.lastSyncAt = Date.now();
    const el = $('last-sync-text');
    if (el) {
      el.textContent = `已同步 ${formatTimeHHMMSS()}`;
    }
  }

  // --- View Switching ---
  function enterLoginView() {
    stopAutoRefresh();
    state.user = null;
    ['edit-modal', 'delete-modal', 'sheets-modal', 'admins-modal'].forEach(closeModal);
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    $('login-password').value = '';
    setTimeout(() => $('login-username').focus(), 40);
  }

  function enterAppView(user, storage) {
    state.user = user;
    state.storage = storage;
    $('current-admin-name').textContent = user.username;
    renderStorageStatus(storage);
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    updatePreviewSlip();
    loadRecords();
    startAutoRefresh();
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.menu-btn, .bottom-nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    $('panel-register').classList.toggle('hidden', tabName !== 'register');
    $('panel-register').classList.toggle('active', tabName === 'register');
    $('panel-records').classList.toggle('hidden', tabName !== 'records');
    $('panel-records').classList.toggle('active', tabName === 'records');

    window.scrollTo({ top: 0, behavior: 'instant' });

    if (tabName === 'records') {
      renderRecordsTable();
      if (Date.now() - state.lastSyncAt > MIN_VISIBILITY_REFRESH_GAP_MS) {
        loadRecords({ silent: true });
      }
    }
  }

  function renderStorageStatus(storage) {
    if (!storage) return;
    const btn = $('storage-status-btn');
    const txt = $('storage-status-text');
    btn.classList.toggle('status-sheets', storage.mode === 'sheets');
    btn.classList.toggle('status-local', storage.mode !== 'sheets');
    txt.textContent = storage.mode === 'sheets' ? 'Google Sheets' : '本地模式';

    const banner = $('sheets-status-banner');
    banner.classList.toggle('is-connected', storage.mode === 'sheets');
    banner.innerHTML = `
      <div><strong>当前模式：</strong>${escapeHtml(storage.label)}</div>
      <div style="margin-top:6px;">${escapeHtml(storage.message)}</div>
      <div style="margin-top:6px;color:var(--green);font-weight:700;">并发保护：${escapeHtml(storage.concurrencyProtection || '写操作串行锁 + 冲突检测已启用')}</div>
      ${
        storage.sheetIdPreview
          ? `<div style="margin-top:6px;font-family:var(--font-mono);font-size:0.82rem;">来源: ${escapeHtml(storage.sheetIdPreview)} · 工作表: ${escapeHtml(storage.sheetName)}</div>`
          : `<div style="margin-top:6px;font-family:var(--font-mono);font-size:0.82rem;">本地数据文件: ${escapeHtml(storage.storagePath || 'data/records.json')}</div>`
      }
    `;
  }

  // --- Auth Logic ---
  async function checkSession() {
    try {
      const data = await apiRequest('/api/auth/me', { method: 'GET' });
      if (data.authenticated) {
        enterAppView(data.user, data.storage);
      } else {
        enterLoginView();
      }
    } catch {
      enterLoginView();
    }
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const errorBox = $('login-error');
    const submitBtn = $('login-submit-btn');
    errorBox.classList.add('hidden');

    const username = $('login-username').value.trim();
    const password = $('login-password').value;

    if (!username || !password) {
      errorBox.textContent = '请输入账号和密码';
      errorBox.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      showToast(data.message || '登录成功', 'success');
      enterAppView(data.user, data.storage);
    } catch (err) {
      errorBox.textContent = err.message || '账号或密码错误';
      errorBox.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      const data = await apiRequest('/api/auth/logout', { method: 'POST' });
      showToast(data.message || '已退出登录', 'info');
    } catch {
      // ignore
    }
    enterLoginView();
  }

  // --- Admin Accounts Management ---
  async function openAdminsModal() {
    $('add-admin-error').classList.add('hidden');
    $('add-admin-form').reset();
    $('admins-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    await loadAdmins();
  }

  async function loadAdmins() {
    const listEl = $('admins-list');
    listEl.innerHTML = `<div class="muted-note">正在加载管理员列表...</div>`;
    try {
      const data = await apiRequest('/api/admins', { method: 'GET' });
      state.admins = Array.isArray(data.admins) ? data.admins : [];
      renderAdminsList();
    } catch (err) {
      listEl.innerHTML = `<div class="form-alert">${escapeHtml(err.message || '加载失败')}</div>`;
    }
  }

  function renderAdminsList() {
    const listEl = $('admins-list');
    const current = state.user ? state.user.username.toLowerCase() : '';
    listEl.innerHTML = state.admins
      .map((a) => {
        const isCurrent = a.username.toLowerCase() === current;
        const sourceTag =
          a.source === 'env'
            ? `<span class="admin-source-tag">内置</span>`
            : `<span class="admin-source-tag">新增${a.createdBy ? ` · ${escapeHtml(a.createdBy)}` : ''}</span>`;
        const currentTag = isCurrent
          ? `<span class="admin-source-tag admin-source-current">当前登录</span>`
          : '';
        const deleteBtn =
          a.source === 'dynamic' && !isCurrent
            ? `<button type="button" class="btn btn-danger btn-xs" data-delete-admin="${escapeHtml(a.username)}">移除</button>`
            : '';
        return `
          <div class="admin-row-item">
            <div class="admin-row-info">
              <span>🎩</span>
              <span class="admin-row-name">${escapeHtml(a.username)}</span>
              ${currentTag}
              ${sourceTag}
            </div>
            ${deleteBtn}
          </div>
        `;
      })
      .join('');
  }

  async function handleAddAdminSubmit(e) {
    e.preventDefault();
    const errBox = $('add-admin-error');
    const btn = $('add-admin-submit-btn');
    errBox.classList.add('hidden');

    const username = $('new-admin-username').value.trim();
    const password = $('new-admin-password').value;
    if (!username || password.length < 6) {
      errBox.textContent = !username ? '请填写用户名' : '密码至少需要 6 位字符';
      errBox.classList.remove('hidden');
      return;
    }

    btn.disabled = true;
    try {
      const data = await apiRequest('/api/admins', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      $('add-admin-form').reset();
      showToast(data.message || '新增管理员成功', 'success');
      await loadAdmins();
    } catch (err) {
      errBox.textContent = err.message || '添加失败';
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleRemoveAdmin(username) {
    try {
      const data = await apiRequest(`/api/admins/${encodeURIComponent(username)}`, {
        method: 'DELETE',
      });
      showToast(data.message || '已移除管理员', 'info');
      await loadAdmins();
    } catch (err) {
      showToast(err.message || '移除失败', 'error');
    }
  }

  // --- Dynamic Plan Detail & Conditional Delivery Fields ---
  function renderPlanDetailControl(prefix, plan, currentValue = '') {
    const labelEl = $(`${prefix}-plan-detail-label`);
    const containerEl = $(`${prefix}-plan-detail-container`);
    if (!labelEl || !containerEl) return;

    const options = PLAN_OPTIONS_MAP[plan] || [];
    if (plan === 'TBD') {
      labelEl.innerHTML = '具体计划 / 备注（Comment） <span class="opt-badge">选填</span>';
      containerEl.innerHTML = `
        <textarea
          id="${prefix}-planDetail"
          name="planDetail"
          maxlength="300"
          placeholder="请输入待定方案说明或备注（如客户需求、意向等）"
        >${escapeHtml(currentValue)}</textarea>
      `;
      return;
    }

    labelEl.innerHTML = `具体计划（${escapeHtml(plan)}） <span class="req-badge">必填</span>`;
    const normalizedVal = plan === 'Grok' && currentValue === 'Preimum' ? 'Premium' : currentValue;
    const chosen = options.includes(normalizedVal) ? normalizedVal : options[0] || '';
    containerEl.innerHTML = `
      <div class="detail-selector" role="radiogroup" aria-label="${escapeHtml(plan)} 具体计划">
        ${options
          .map(
            (opt) => `
          <label class="detail-chip">
            <input type="radio" name="planDetail" value="${escapeHtml(opt)}" ${opt === chosen ? 'checked' : ''} />
            <span>${escapeHtml(opt)}</span>
          </label>
        `
          )
          .join('')}
      </div>
    `;
  }

  function syncDeliveryExtraVisibility(prefix, deliveredValue) {
    const extraBox = $(`${prefix}-delivery-extra`);
    if (!extraBox) return;
    const isDelivered = deliveredValue === '是';
    extraBox.classList.toggle('hidden', !isDelivered);

    if (isDelivered) {
      const form = prefix === 'reg' ? $('register-form') : $('edit-form');
      const checkedStatus = form.querySelector('input[name="accountStatus"]:checked');
      if (!checkedStatus) {
        const onRadio = form.querySelector('input[name="accountStatus"][value="ON"]');
        if (onRadio) onRadio.checked = true;
      }
    }
  }

  // --- Form Extraction & Client Validation ---
  function readFormValues(formEl) {
    const fd = new FormData(formEl);
    const delivered = String(fd.get('delivered') ?? '').trim();
    return {
      name: String(fd.get('name') ?? '').trim(),
      wechat: String(fd.get('wechat') ?? '').trim(),
      phone: String(fd.get('phone') ?? '').trim(),
      plan: String(fd.get('plan') ?? '').trim(),
      planDetail: String(fd.get('planDetail') ?? '').trim(),
      price: String(fd.get('price') ?? '').trim(),
      currency: String(fd.get('currency') ?? '').trim().toUpperCase(),
      paid: String(fd.get('paid') ?? '').trim(),
      delivered,
      deliveryEmail: delivered === '是' ? String(fd.get('deliveryEmail') ?? '').trim() : '',
      accountStatus:
        delivered === '是' ? String(fd.get('accountStatus') ?? '').trim().toUpperCase() : '',
      startDate: String(fd.get('startDate') ?? '').trim(),
      nextRenewalDate: String(fd.get('nextRenewalDate') ?? '').trim(),
    };
  }

  function validateClientPayload(values) {
    const errors = {};
    if (!values.name) errors.name = '请填写 Name/称号';
    if (!ALLOWED_PLANS.includes(values.plan)) {
      errors.plan = '购买方案请五选一：Claude / Gemini / ChatGPT / Grok / TBD';
    } else {
      const allowedDetails = PLAN_OPTIONS_MAP[values.plan] || [];
      if (values.plan === 'TBD') {
        if (values.planDetail.length > 300) {
          errors.planDetail = 'TBD 备注最多 300 个字符';
        }
      } else if (!allowedDetails.includes(values.planDetail)) {
        errors.planDetail = `请选择 ${values.plan} 的具体计划（${allowedDetails.join(' / ')}）`;
      }
    }
    if (values.price === '') {
      errors.price = '请填写方案价格（不确定先填 0）';
    } else {
      const num = Number(values.price);
      if (!Number.isFinite(num) || num < 0) {
        errors.price = '方案价格需为大于或等于 0 的数字';
      }
    }
    if (!values.currency) {
      errors.currency = '请填写币种（如 CNY / USD / SGD）';
    }
    if (!['是', '否'].includes(values.paid)) {
      errors.paid = '请选择是否支付';
    }
    if (!['是', '否'].includes(values.delivered)) {
      errors.delivered = '请选择是否交付';
    }
    if (values.delivered === '是') {
      if (!values.deliveryEmail) {
        errors.deliveryEmail = '已交付时，请填写交付号邮箱';
      } else if (!isValidEmail(values.deliveryEmail)) {
        errors.deliveryEmail = '请输入有效的邮箱格式（如 user@gmail.com）';
      }
      if (!ALLOWED_ACCOUNT_STATUS.includes(values.accountStatus)) {
        errors.accountStatus = '请选择账号状态（ON / OFF）';
      }
    }
    if (!values.startDate) {
      errors.startDate = '请填写方案开始时间（DD/MM/YYYY 或 0）';
    } else if (!isValidStartDate(values.startDate)) {
      errors.startDate = '格式需为有效日期 DD/MM/YYYY（如 09/12/2026），不确定请填 0';
    }
    if (!values.nextRenewalDate) {
      errors.nextRenewalDate = '请填写下次续费时间（DD/MM/YYYY 或 0）';
    } else if (!isValidStartDate(values.nextRenewalDate)) {
      errors.nextRenewalDate = '格式需为有效日期 DD/MM/YYYY（如 09/01/2027），不确定请填 0';
    }
    return errors;
  }

  function renderFormErrors(formEl, errorAttr, errors) {
    let firstInvalidInput = null;
    formEl.querySelectorAll(`[${errorAttr}]`).forEach((span) => {
      const field = span.getAttribute(errorAttr);
      span.textContent = errors[field] || '';
    });
    formEl.querySelectorAll('input, textarea').forEach((input) => {
      if (input.name && errors[input.name]) {
        input.classList.add('input-invalid');
        if (!firstInvalidInput && input.type !== 'radio' && input.type !== 'hidden') {
          firstInvalidInput = input;
        }
      } else {
        input.classList.remove('input-invalid');
      }
    });
    if (firstInvalidInput) {
      firstInvalidInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // --- Live Preview (Desktop) ---
  function updatePreviewSlip() {
    const form = $('register-form');
    if (!form) return;
    const v = readFormValues(form);
    $('preview-name').textContent = v.name || '未填写';
    const planLabel =
      v.plan === 'TBD'
        ? 'TBD'
        : v.planDetail
          ? `${v.plan} · ${v.planDetail}`
          : v.plan || 'Claude';
    $('preview-plan').textContent = planLabel;

    const wechatTxt = v.wechat ? `微信：${v.wechat}` : '微信：—';
    const phoneTxt = v.phone ? `电话：${v.phone}` : '电话：—';
    $('preview-contact').textContent = `${wechatTxt} · ${phoneTxt}`;

    const cur = v.currency || 'CNY';
    const priceText = v.price === '' ? '未填写' : v.price === '0' ? '0（待定）' : formatPrice(v.price);
    $('preview-price').textContent = `${cur} ${priceText}`;

    const paidEl = $('preview-paid');
    paidEl.textContent = v.paid === '是' ? '已支付' : '未支付';
    paidEl.className = `wax-stamp ${v.paid === '是' ? 'stamp-paid' : 'stamp-unpaid'}`;

    const delivEl = $('preview-delivered');
    delivEl.textContent = v.delivered === '是' ? '已交付' : '未交付';
    delivEl.className = `wax-stamp ${v.delivered === '是' ? 'stamp-delivered' : 'stamp-pending'}`;

    const statusEl = $('preview-status');
    const emailRow = $('preview-email-row');
    if (v.delivered === '是') {
      statusEl.classList.remove('hidden');
      statusEl.textContent = `状态：${v.accountStatus || 'ON'}`;
      statusEl.className = `wax-stamp ${v.accountStatus === 'OFF' ? 'stamp-pending' : 'stamp-paid'}`;
      emailRow.classList.remove('hidden');
      $('preview-email').textContent = v.deliveryEmail || '待填写';
    } else {
      statusEl.classList.add('hidden');
      emailRow.classList.add('hidden');
    }

    $('preview-date').textContent = v.startDate === '0' ? '0（待定）' : v.startDate || '未填写';
    $('preview-renewal').textContent =
      v.nextRenewalDate === '0' ? '0（待定）' : v.nextRenewalDate || '未填写';

    let comment = '核对无误后点击「提交登记」即可保存。';
    if (v.plan === 'TBD' && v.planDetail) {
      comment = `TBD 备注：${v.planDetail}`;
    } else if (v.delivered === '是' && v.accountStatus === 'OFF') {
      comment = '已交付账号当前为 OFF 状态。';
    } else if (v.paid === '是' && v.delivered === '否') {
      comment = '已支付但未交付，记得后续跟进交付。';
    } else if (v.paid === '是' && v.delivered === '是') {
      comment = '已支付并完成交付，记录清晰完整。';
    }
    $('preview-comment').textContent = comment;
  }

  // --- CRUD Operations ---
  async function loadRecords({ notify = false, silent = false } = {}) {
    if (state.isLoadingRecords) return;
    state.isLoadingRecords = true;
    try {
      const data = await apiRequest('/api/records', { method: 'GET' });
      state.records = Array.isArray(data.records) ? data.records : [];
      if (data.storage) {
        state.storage = data.storage;
        renderStorageStatus(data.storage);
      }
      updateSyncTimestamp();
      renderKpisAndBadge();
      renderRecordsTable();
      if (notify) {
        showToast('数据已刷新', 'info');
      }
    } catch (err) {
      if (!silent) {
        showToast(err.message || '加载失败', 'error');
      }
    } finally {
      state.isLoadingRecords = false;
    }
  }

  function resetRegisterForm(keepCurrency = 'CNY') {
    const form = $('register-form');
    form.reset();
    $('reg-currency').value = keepCurrency || 'CNY';
    renderPlanDetailControl('reg', 'Claude', 'Pro');
    syncDeliveryExtraVisibility('reg', '否');
    renderFormErrors(form, 'data-error-for', {});
    updatePreviewSlip();
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    const form = $('register-form');
    const values = readFormValues(form);
    const clientErrors = validateClientPayload(values);
    renderFormErrors(form, 'data-error-for', clientErrors);
    if (Object.keys(clientErrors).length > 0) {
      showToast(Object.values(clientErrors)[0], 'error');
      return;
    }

    const btn = $('submit-register-btn');
    btn.disabled = true;
    try {
      const data = await apiRequest('/api/records', {
        method: 'POST',
        body: JSON.stringify({
          ...values,
          price: Number(values.price),
        }),
      });
      state.records.push(data.record);
      updateSyncTimestamp();
      renderKpisAndBadge();
      renderRecordsTable();
      resetRegisterForm(values.currency || 'CNY');
      showToast(data.message || '登记成功', 'success');
    } catch (err) {
      if (err.errors) {
        renderFormErrors(form, 'data-error-for', err.errors);
      }
      showToast(err.message || '登记失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function populateEditForm(record) {
    const form = $('edit-form');
    renderFormErrors(form, 'data-edit-error-for', {});
    $('edit-conflict-banner').classList.add('hidden');
    state.conflictLatestRecord = null;
    state.editingUpdatedAt = record.updatedAt || null;

    $('edit-id').value = record.id;
    $('edit-name').value = record.name || '';
    $('edit-wechat').value = record.wechat || '';
    $('edit-phone').value = record.phone || '';
    $('edit-price').value = String(record.price ?? 0);
    $('edit-currency').value = record.currency || 'CNY';
    $('edit-deliveryEmail').value = record.deliveryEmail || '';
    $('edit-startDate').value = record.startDate || '0';
    $('edit-nextRenewalDate').value = record.nextRenewalDate || '0';

    const selectedPlan = ALLOWED_PLANS.includes(record.plan) ? record.plan : 'TBD';
    form.querySelectorAll('input[name="plan"]').forEach((r) => {
      r.checked = r.value === selectedPlan;
    });
    const fallbackComment =
      !ALLOWED_PLANS.includes(record.plan) && record.plan
        ? [record.plan, record.planDetail].filter(Boolean).join(' - ')
        : record.planDetail || '';
    renderPlanDetailControl('edit', selectedPlan, fallbackComment);

    form.querySelectorAll('input[name="paid"]').forEach((r) => {
      r.checked = r.value === record.paid;
    });
    form.querySelectorAll('input[name="delivered"]').forEach((r) => {
      r.checked = r.value === record.delivered;
    });

    const acctVal = ALLOWED_ACCOUNT_STATUS.includes(record.accountStatus)
      ? record.accountStatus
      : 'ON';
    form.querySelectorAll('input[name="accountStatus"]').forEach((r) => {
      r.checked = r.value === acctVal;
    });

    syncDeliveryExtraVisibility('edit', record.delivered);
  }

  function openEditModal(recordId) {
    const record = state.records.find((r) => r.id === recordId);
    if (!record) return;
    populateEditForm(record);
    $('edit-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    const form = $('edit-form');
    const id = $('edit-id').value;
    const values = readFormValues(form);
    const clientErrors = validateClientPayload(values);
    renderFormErrors(form, 'data-edit-error-for', clientErrors);
    if (Object.keys(clientErrors).length > 0) {
      showToast(Object.values(clientErrors)[0], 'error');
      return;
    }

    const btn = $('save-edit-btn');
    btn.disabled = true;
    try {
      const data = await apiRequest(`/api/records/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...values,
          price: Number(values.price),
          expectedUpdatedAt: state.editingUpdatedAt,
        }),
      });
      const idx = state.records.findIndex((r) => r.id === id);
      if (idx !== -1) state.records[idx] = data.record;
      updateSyncTimestamp();
      renderKpisAndBadge();
      renderRecordsTable();
      closeModal('edit-modal');
      showToast(data.message || '修改已保存', 'success');
    } catch (err) {
      if (err.status === 409 && err.code === 'CONFLICT' && err.currentRecord) {
        const latest = err.currentRecord;
        state.conflictLatestRecord = latest;
        const idx = state.records.findIndex((r) => r.id === latest.id);
        if (idx !== -1) state.records[idx] = latest;
        renderKpisAndBadge();
        renderRecordsTable();
        $('edit-conflict-text').textContent = err.message;
        $('edit-conflict-banner').classList.remove('hidden');
        $('edit-conflict-banner').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        showToast('检测到修改冲突，请先加载最新数据', 'error');
        return;
      }
      if (err.errors) {
        renderFormErrors(form, 'data-edit-error-for', err.errors);
      }
      showToast(err.message || '保存失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function openDeleteModal(recordId) {
    const record = state.records.find((r) => r.id === recordId);
    if (!record) return;
    state.deletingId = recordId;
    $('delete-target-name').textContent = `「${record.name}」`;
    $('delete-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  async function confirmDelete() {
    if (!state.deletingId) return;
    const btn = $('confirm-delete-btn');
    btn.disabled = true;
    try {
      const data = await apiRequest(`/api/records/${encodeURIComponent(state.deletingId)}`, {
        method: 'DELETE',
      });
      state.records = state.records.filter((r) => r.id !== state.deletingId);
      state.deletingId = null;
      updateSyncTimestamp();
      renderKpisAndBadge();
      renderRecordsTable();
      closeModal('delete-modal');
      showToast(data.message || '已删除', 'info');
    } catch (err) {
      showToast(err.message || '删除失败', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function closeModal(modalId) {
    const el = $(modalId);
    if (!el) return;
    el.classList.add('hidden');
    const anyOpen = ['edit-modal', 'delete-modal', 'sheets-modal', 'admins-modal'].some(
      (id) => $(id) && !$(id).classList.contains('hidden')
    );
    if (!anyOpen) {
      document.body.style.overflow = '';
    }
  }

  // --- KPIs, Upcoming Renewal Filter & Table/Cards Rendering ---
  function syncRenewalFilterUI() {
    const active = state.filters.upcomingRenewal;
    const chip = $('filter-upcoming-renewal-btn');
    const kpiCard = $('kpi-renewal-card');
    if (chip) {
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
    if (kpiCard) {
      kpiCard.classList.toggle('kpi-active', active);
    }
  }

  function renderKpisAndBadge() {
    const total = state.records.length;
    const paidCount = state.records.filter((r) => r.paid === '是').length;
    const unpaidCount = total - paidCount;
    const deliveredCount = state.records.filter((r) => r.delivered === '是').length;
    const undeliveredCount = total - deliveredCount;
    const paidUndelivered = state.records.filter((r) => r.paid === '是' && r.delivered === '否').length;
    const upcomingCount = state.records.filter(isUpcomingRenewal).length;

    const claudeCount = state.records.filter((r) => r.plan === 'Claude').length;
    const geminiCount = state.records.filter((r) => r.plan === 'Gemini').length;
    const chatgptCount = state.records.filter((r) => r.plan === 'ChatGPT').length;
    const grokCount = state.records.filter((r) => r.plan === 'Grok').length;
    const tbdCount = state.records.filter((r) => r.plan === 'TBD').length;

    $('records-count-badge').textContent = String(total);
    $('mobile-records-count-badge').textContent = String(total);
    $('kpi-total').textContent = String(total);
    $('kpi-tbd-sub').textContent =
      `Claude ${claudeCount} · Gemini ${geminiCount} · GPT ${chatgptCount} · Grok ${grokCount}${tbdCount ? ` · TBD ${tbdCount}` : ''}`;
    $('kpi-paid').textContent = String(paidCount);
    $('kpi-unpaid-sub').textContent = `未支付 ${unpaidCount}`;
    $('kpi-delivered').textContent = String(deliveredCount);
    $('kpi-undelivered-sub').textContent = `未交付 ${undeliveredCount}`;
    $('kpi-renewal-count').textContent = String(upcomingCount);
    $('filter-renewal-badge').textContent = String(upcomingCount);
    $('kpi-renewal-sub').textContent =
      upcomingCount > 0 ? '点击筛选 5 天内续费' : '未来 5 天暂无续费';

    let summary = '支持按任意字段排序、筛选即将续费账号，并随时修改或删除。';
    if (total === 0) {
      summary = '目前还没有用户记录，可以先登记第一位客户。';
    } else if (upcomingCount > 0) {
      summary = `🎩 好先生提醒：有 ${upcomingCount} 个账号将在 5 天内续费${paidUndelivered > 0 ? `，另有 ${paidUndelivered} 位已支付待交付` : ''}。`;
    } else if (paidUndelivered > 0) {
      summary = `当前有 ${paidUndelivered} 位已支付但未交付，${unpaidCount} 位未支付。`;
    } else if (unpaidCount > 0) {
      summary = `当前有 ${unpaidCount} 位未支付，未来 5 天暂无续费提醒。`;
    } else {
      summary = '所有客户状态清晰，未来 5 天暂无续费任务。';
    }
    $('ledger-humor-comment').textContent = summary;
  }

  function getFilteredAndSortedRecords() {
    const q = state.filters.search.trim().toLowerCase();
    let list = state.records.filter((r) => {
      if (state.filters.upcomingRenewal && !isUpcomingRenewal(r)) return false;
      if (state.filters.plan !== 'ALL' && r.plan !== state.filters.plan) return false;
      if (state.filters.paid !== 'ALL' && r.paid !== state.filters.paid) return false;
      if (state.filters.delivered !== 'ALL' && r.delivered !== state.filters.delivered) return false;
      if (q) {
        const hay = [
          r.name,
          r.wechat,
          r.phone,
          r.plan,
          r.planDetail,
          r.currency,
          String(r.price),
          r.deliveryEmail,
          r.accountStatus,
          r.startDate,
          r.nextRenewalDate,
          r.updatedBy,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sortField) {
      const field = state.sortField;
      const mult = state.sortDir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => compareByField(a, b, field) * mult);
    } else if (state.filters.upcomingRenewal) {
      // When viewing 即将续费 without explicit sort, default to soonest renewal first
      list = [...list].sort((a, b) => compareByField(a, b, 'nextRenewalDate'));
    }
    return list;
  }

  function compareByField(a, b, field) {
    if (field === 'price') {
      return (Number(a.price) || 0) - (Number(b.price) || 0);
    }
    if (field === 'plan') {
      return (PLAN_RANK[a.plan] ?? -1) - (PLAN_RANK[b.plan] ?? -1);
    }
    if (field === 'startDate' || field === 'nextRenewalDate') {
      const ta = parseDateForSort(a[field]);
      const tb = parseDateForSort(b[field]);
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;
      if (tb === null) return -1;
      return ta - tb;
    }
    if (field === 'paid' || field === 'delivered') {
      const va = a[field] === '是' ? 1 : 0;
      const vb = b[field] === '是' ? 1 : 0;
      return va - vb;
    }
    if (field === 'accountStatus') {
      const rank = { ON: 2, OFF: 1, '': 0 };
      return (rank[a.accountStatus || ''] ?? 0) - (rank[b.accountStatus || ''] ?? 0);
    }
    const sa = String(a[field] ?? '');
    const sb = String(b[field] ?? '');
    if (!sa && sb) return 1;
    if (sa && !sb) return -1;
    return sa.localeCompare(sb, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  }

  function updateSortControlsUI() {
    document.querySelectorAll('.sort-btn').forEach((btn) => {
      const field = btn.dataset.sortField;
      const arrow = btn.querySelector('.sort-arrow');
      if (field === state.sortField) {
        btn.classList.add('sort-active');
        arrow.textContent = state.sortDir === 'asc' ? '▲' : '▼';
      } else {
        btn.classList.remove('sort-active');
        arrow.textContent = '⇅';
      }
    });

    const mobileSelect = $('mobile-sort-select');
    const mobileDirBtn = $('mobile-sort-dir-btn');
    if (mobileSelect && mobileDirBtn) {
      mobileSelect.value = state.sortField || '';
      mobileDirBtn.disabled = !state.sortField;
      mobileDirBtn.textContent = state.sortDir === 'asc' ? '升序 ▲' : '降序 ▼';
    }

    const indicator = $('table-sort-indicator');
    if (!state.sortField) {
      indicator.textContent = state.filters.upcomingRenewal ? '排序：最近续费优先' : '排序：默认';
    } else {
      const dirLabel = state.sortDir === 'asc' ? '升序 ▲' : '降序 ▼';
      indicator.textContent = `排序：${FIELD_LABELS[state.sortField]}（${dirLabel}）`;
    }
  }

  function renderRecordsTable() {
    syncRenewalFilterUI();
    updateSortControlsUI();
    const list = getFilteredAndSortedRecords();
    const tbody = $('records-tbody');
    const mobileList = $('records-mobile-list');
    const emptyEl = $('records-empty');
    const tableEl = $('records-table');

    const renewalPrefix = state.filters.upcomingRenewal ? '【即将续费】' : '';
    $('table-showing-text').textContent = `${renewalPrefix}显示 ${list.length} / ${state.records.length} 条记录`;

    if (list.length === 0) {
      tbody.innerHTML = '';
      mobileList.innerHTML = '';
      tableEl.classList.add('hidden');
      mobileList.classList.add('hidden');
      emptyEl.classList.remove('hidden');
      const descEl = $('empty-state-desc');
      if (descEl) {
        descEl.textContent = state.filters.upcomingRenewal
          ? '未来 5 天内暂无需要续费的账号，点「重置」可查看全部用户。'
          : '当前没有匹配的用户记录，可调整筛选或登记一位新用户。';
      }
      return;
    }

    tableEl.classList.remove('hidden');
    mobileList.classList.remove('hidden');
    emptyEl.classList.add('hidden');

    tbody.innerHTML = list
      .map((r) => {
        const soon = isUpcomingRenewal(r);
        const wechatHtml = r.wechat
          ? `<span>${escapeHtml(r.wechat)}</span>`
          : `<span class="cell-muted">—</span>`;
        const phoneHtml = r.phone
          ? `<span class="cell-mono">${escapeHtml(r.phone)}</span>`
          : `<span class="cell-muted">—</span>`;
        const priceHtml =
          Number(r.price) === 0
            ? `<span class="cell-muted">0（待定）</span>`
            : `${escapeHtml(formatPrice(r.price))}`;
        const dateHtml =
          r.startDate === '0'
            ? `<span class="cell-muted">0</span>`
            : `<span class="cell-mono">${escapeHtml(r.startDate)}</span>`;
        const renewalHtml =
          !r.nextRenewalDate || r.nextRenewalDate === '0'
            ? `<span class="cell-muted">0</span>`
            : `<span class="cell-mono">${escapeHtml(r.nextRenewalDate)}</span>${renderRenewalBadgeHtml(r.nextRenewalDate)}`;
        const emailHtml =
          r.delivered === '是' && r.deliveryEmail
            ? `<span class="cell-email" title="${escapeHtml(r.deliveryEmail)}">${escapeHtml(r.deliveryEmail)}</span>`
            : `<span class="cell-muted">—</span>`;
        const statusHtml =
          r.delivered === '是' && r.accountStatus
            ? `<span class="acct-badge ${r.accountStatus === 'ON' ? 'acct-on' : 'acct-off'}">${r.accountStatus === 'ON' ? '● ON' : '○ OFF'}</span>`
            : `<span class="cell-muted">—</span>`;
        const operatorHtml = r.updatedBy
          ? `<span class="cell-muted">${escapeHtml(r.updatedBy)}</span>`
          : `<span class="cell-muted">—</span>`;
        const planDetailHtml = r.planDetail
          ? `<span class="plan-detail-tag" title="${escapeHtml(r.planDetail)}">${escapeHtml(r.planDetail)}</span>`
          : `<span class="cell-muted">—</span>`;

        return `
          <tr data-record-id="${escapeHtml(r.id)}" class="${soon ? 'row-renewal-soon' : ''}">
            <td class="cell-name">${escapeHtml(r.name)}</td>
            <td>${wechatHtml}</td>
            <td>${phoneHtml}</td>
            <td><span class="plan-pill plan-${escapeHtml(r.plan)}">${escapeHtml(r.plan)}</span></td>
            <td>${planDetailHtml}</td>
            <td class="cell-price">${priceHtml}</td>
            <td class="cell-mono"><strong>${escapeHtml(r.currency)}</strong></td>
            <td>
              <span class="yn-badge ${r.paid === '是' ? 'yn-yes' : 'yn-no'}">
                ${r.paid === '是' ? '是' : '否'}
              </span>
            </td>
            <td>
              <span class="yn-badge ${r.delivered === '是' ? 'yn-yes' : 'yn-no'}">
                ${r.delivered === '是' ? '是' : '否'}
              </span>
            </td>
            <td>${emailHtml}</td>
            <td>${statusHtml}</td>
            <td>${dateHtml}</td>
            <td>${renewalHtml}</td>
            <td>${operatorHtml}</td>
            <td>
              <div class="row-actions">
                <button type="button" class="btn btn-outline btn-xs" data-action="edit" data-id="${escapeHtml(r.id)}">
                  修改
                </button>
                <button type="button" class="btn btn-danger btn-xs" data-action="delete" data-id="${escapeHtml(r.id)}">
                  删除
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    mobileList.innerHTML = list
      .map((r) => {
        const soon = isUpcomingRenewal(r);
        const priceText =
          Number(r.price) === 0
            ? `${escapeHtml(r.currency)} 0（待定）`
            : `${escapeHtml(r.currency)} ${escapeHtml(formatPrice(r.price))}`;
        const dateText = r.startDate === '0' ? '0（待定）' : escapeHtml(r.startDate);
        const renewalText =
          !r.nextRenewalDate || r.nextRenewalDate === '0'
            ? '0（待定）'
            : `${escapeHtml(r.nextRenewalDate)}${renderRenewalBadgeHtml(r.nextRenewalDate)}`;
        const operatorText = r.updatedBy ? escapeHtml(r.updatedBy) : '—';
        const wechatHtml = r.wechat
          ? `<button type="button" class="mc-copy-btn" data-copy-text="${escapeHtml(r.wechat)}" data-copy-label="微信号"><span>${escapeHtml(r.wechat)}</span><span class="mc-copy-hint">复制</span></button>`
          : `<span class="cell-muted">未填</span>`;
        const phoneHtml = r.phone
          ? `<a class="mc-link cell-mono" href="tel:${escapeHtml(r.phone.replace(/\s+/g, ''))}">${escapeHtml(r.phone)}</a>`
          : `<span class="cell-muted">未填</span>`;
        const planDetailTopHtml =
          r.plan !== 'TBD' && r.planDetail
            ? `<span class="plan-detail-tag">${escapeHtml(r.planDetail)}</span>`
            : '';
        const acctBadgeHtml =
          r.delivered === '是' && r.accountStatus
            ? `<span class="acct-badge ${r.accountStatus === 'ON' ? 'acct-on' : 'acct-off'}">${r.accountStatus === 'ON' ? '● ON' : '○ OFF'}</span>`
            : '';
        const deliveryEmailRowHtml =
          r.delivered === '是' && r.deliveryEmail
            ? `
              <div class="mc-meta-item mc-meta-item-full">
                <span class="mc-meta-label">交付号邮箱</span>
                <span class="mc-meta-val">
                  <button type="button" class="mc-copy-btn cell-mono" data-copy-text="${escapeHtml(r.deliveryEmail)}" data-copy-label="交付号邮箱">
                    <span>${escapeHtml(r.deliveryEmail)}</span><span class="mc-copy-hint">复制</span>
                  </button>
                </span>
              </div>
            `
            : '';
        const tbdCommentRowHtml =
          r.plan === 'TBD' && r.planDetail
            ? `
              <div class="mc-meta-item mc-meta-item-full">
                <span class="mc-meta-label">TBD 备注</span>
                <span class="mc-meta-val">${escapeHtml(r.planDetail)}</span>
              </div>
            `
            : '';

        return `
          <article class="record-mobile-card ${soon ? 'card-renewal-soon' : ''}" data-record-id="${escapeHtml(r.id)}">
            <div class="mc-top">
              <div class="mc-name">${escapeHtml(r.name)}</div>
              <div class="mc-plan-group">
                <span class="plan-pill plan-${escapeHtml(r.plan)}">${escapeHtml(r.plan)}</span>
                ${planDetailTopHtml}
              </div>
            </div>

            <div class="mc-price-row">
              <span class="mc-price">${priceText}</span>
              <div class="mc-badges">
                <span class="yn-badge ${r.paid === '是' ? 'yn-yes' : 'yn-no'}">支付：${r.paid === '是' ? '是' : '否'}</span>
                <span class="yn-badge ${r.delivered === '是' ? 'yn-yes' : 'yn-no'}">交付：${r.delivered === '是' ? '是' : '否'}</span>
                ${acctBadgeHtml}
              </div>
            </div>

            <div class="mc-meta-grid">
              ${deliveryEmailRowHtml}
              ${tbdCommentRowHtml}
              <div class="mc-meta-item">
                <span class="mc-meta-label">方案开始时间</span>
                <span class="mc-meta-val cell-mono">${dateText}</span>
              </div>
              <div class="mc-meta-item">
                <span class="mc-meta-label">下次续费时间</span>
                <span class="mc-meta-val cell-mono">${renewalText}</span>
              </div>
              <div class="mc-meta-item">
                <span class="mc-meta-label">微信号</span>
                <span class="mc-meta-val">${wechatHtml}</span>
              </div>
              <div class="mc-meta-item">
                <span class="mc-meta-label">电话</span>
                <span class="mc-meta-val">${phoneHtml}</span>
              </div>
              <div class="mc-meta-item mc-meta-item-full">
                <span class="mc-meta-label">最后操作人</span>
                <span class="mc-meta-val">${operatorText}</span>
              </div>
            </div>

            <div class="mc-actions">
              <button type="button" class="btn btn-outline btn-sm" data-action="edit" data-id="${escapeHtml(r.id)}">
                修改
              </button>
              <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-id="${escapeHtml(r.id)}">
                删除
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function cycleQuip() {
    state.quipIndex = (state.quipIndex + 1) % GOODSIR_QUIPS.length;
    $('quip-bubble').textContent = GOODSIR_QUIPS[state.quipIndex];
  }

  function toggleUpcomingRenewalFilter() {
    state.filters.upcomingRenewal = !state.filters.upcomingRenewal;
    renderRecordsTable();
  }

  // --- Event Wiring ---
  function bindEvents() {
    $('login-form').addEventListener('submit', handleLoginSubmit);
    $('toggle-password-btn').addEventListener('click', () => {
      const input = $('login-password');
      input.type = input.type === 'password' ? 'text' : 'password';
    });
    $('logout-btn').addEventListener('click', handleLogout);

    $('admins-manage-btn').addEventListener('click', openAdminsModal);
    $('add-admin-form').addEventListener('submit', handleAddAdminSubmit);
    $('admins-list').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-admin]');
      if (!delBtn) return;
      handleRemoveAdmin(delBtn.dataset.deleteAdmin);
    });

    $('reload-conflict-record-btn').addEventListener('click', () => {
      if (state.conflictLatestRecord) {
        populateEditForm(state.conflictLatestRecord);
        showToast('已加载最新数据，可重新编辑保存', 'info');
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (
        document.visibilityState === 'visible' &&
        state.user &&
        Date.now() - state.lastSyncAt > MIN_VISIBILITY_REFRESH_GAP_MS
      ) {
        loadRecords({ silent: true });
      }
    });

    document.querySelectorAll('.menu-btn, .bottom-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    $('goto-register-btn').addEventListener('click', () => switchTab('register'));
    $('empty-register-btn').addEventListener('click', () => switchTab('register'));
    $('refresh-records-btn').addEventListener('click', () => loadRecords({ notify: true }));

    $('goodsir-avatar-btn').addEventListener('click', () => {
      cycleQuip();
      showToast(GOODSIR_QUIPS[state.quipIndex], 'info');
    });
    $('quip-bubble').addEventListener('click', cycleQuip);

    $('storage-status-btn').addEventListener('click', () => {
      $('sheets-modal').classList.remove('hidden');
      document.body.style.overflow = 'hidden';
    });

    const forceUpdateBtn = $('force-update-btn');
    if (forceUpdateBtn) {
      forceUpdateBtn.addEventListener('click', forceClearCacheAndReload);
    }

    // Register form cascading controls
    const regForm = $('register-form');
    renderPlanDetailControl('reg', 'Claude', 'Pro');
    syncDeliveryExtraVisibility('reg', '否');
    regForm.addEventListener('submit', handleRegisterSubmit);
    regForm.addEventListener('input', updatePreviewSlip);
    regForm.addEventListener('change', (e) => {
      if (e.target && e.target.name === 'plan') {
        renderPlanDetailControl('reg', e.target.value, '');
      }
      if (e.target && e.target.name === 'delivered') {
        syncDeliveryExtraVisibility('reg', e.target.value);
      }
      updatePreviewSlip();
    });
    $('reset-register-btn').addEventListener('click', () => {
      resetRegisterForm('CNY');
      showToast('表单已清空', 'info');
    });

    // Global helper buttons (set 0, set today, +1 month, currency pill, copy, close modal)
    document.addEventListener('click', (e) => {
      const setTargetBtn = e.target.closest('[data-set-target]');
      if (setTargetBtn) {
        const input = $(setTargetBtn.dataset.setTarget);
        if (input) {
          input.value = setTargetBtn.dataset.setValue;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }

      const todayBtn = e.target.closest('[data-set-today]');
      if (todayBtn) {
        const input = $(todayBtn.dataset.setToday);
        if (input) {
          input.value = getTodayDDMMYYYY();
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }

      const plusMonthBtn = e.target.closest('[data-plus-month-for]');
      if (plusMonthBtn) {
        const targetInput = $(plusMonthBtn.dataset.plusMonthFor);
        const baseInput = $(plusMonthBtn.dataset.baseDate);
        if (targetInput) {
          targetInput.value = addOneMonthFromDDMMYYYY(baseInput ? baseInput.value : '');
          targetInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }

      const curBtn = e.target.closest('[data-currency-for]');
      if (curBtn) {
        const input = $(curBtn.dataset.currencyFor);
        if (input) {
          input.value = curBtn.dataset.val;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }

      const copyBtn = e.target.closest('[data-copy-text]');
      if (copyBtn) {
        copyToClipboard(copyBtn.dataset.copyText, copyBtn.dataset.copyLabel || '内容');
        return;
      }

      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }

      if (e.target.classList && e.target.classList.contains('modal-overlay')) {
        closeModal(e.target.id);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ['edit-modal', 'delete-modal', 'sheets-modal', 'admins-modal'].forEach(closeModal);
      }
    });

    // Sorting
    document.querySelectorAll('.sort-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.sortField;
        if (state.sortField === field) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortField = field;
          state.sortDir = 'asc';
        }
        renderRecordsTable();
      });
    });

    $('mobile-sort-select').addEventListener('change', (e) => {
      const val = e.target.value;
      state.sortField = val || null;
      state.sortDir = 'asc';
      renderRecordsTable();
    });
    $('mobile-sort-dir-btn').addEventListener('click', () => {
      if (!state.sortField) return;
      state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      renderRecordsTable();
    });

    // Filters & Upcoming Renewal Toggle
    $('filter-upcoming-renewal-btn').addEventListener('click', toggleUpcomingRenewalFilter);
    $('kpi-renewal-card').addEventListener('click', toggleUpcomingRenewalFilter);

    $('search-input').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderRecordsTable();
    });
    $('filter-plan').addEventListener('change', (e) => {
      state.filters.plan = e.target.value;
      renderRecordsTable();
    });
    $('filter-paid').addEventListener('change', (e) => {
      state.filters.paid = e.target.value;
      renderRecordsTable();
    });
    $('filter-delivered').addEventListener('change', (e) => {
      state.filters.delivered = e.target.value;
      renderRecordsTable();
    });
    $('clear-filters-btn').addEventListener('click', () => {
      state.filters = {
        search: '',
        plan: 'ALL',
        paid: 'ALL',
        delivered: 'ALL',
        upcomingRenewal: false,
      };
      state.sortField = null;
      state.sortDir = 'asc';
      $('search-input').value = '';
      $('filter-plan').value = 'ALL';
      $('filter-paid').value = 'ALL';
      $('filter-delivered').value = 'ALL';
      renderRecordsTable();
      showToast('已重置筛选和排序', 'info');
    });

    // Edit & Delete
    const handleRecordActionClick = (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'edit') openEditModal(id);
      if (action === 'delete') openDeleteModal(id);
    };
    $('records-tbody').addEventListener('click', handleRecordActionClick);
    $('records-mobile-list').addEventListener('click', handleRecordActionClick);

    $('edit-form').addEventListener('change', (e) => {
      if (e.target && e.target.name === 'plan') {
        renderPlanDetailControl('edit', e.target.value, '');
      }
      if (e.target && e.target.name === 'delivered') {
        syncDeliveryExtraVisibility('edit', e.target.value);
      }
    });
    $('edit-form').addEventListener('submit', handleEditSubmit);
    $('confirm-delete-btn').addEventListener('click', confirmDelete);
  }

  async function forceClearCacheAndReload() {
    showToast('正在清除缓存并拉取最新版...', 'info');
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore
    }
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('refresh', String(Date.now()));
    window.location.replace(nextUrl.toString());
  }

  function registerPwaServiceWorker() {
    if (!('serviceWorker' in navigator) || window.location.protocol === 'file:') return;

    let reloading = false;
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || !hadController) return;
      reloading = true;
      window.location.reload();
    });

    let lastSwUpdateCheck = 0;
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => {
          reg.update().catch(() => {});
          lastSwUpdateCheck = Date.now();

          document.addEventListener('visibilitychange', () => {
            if (
              document.visibilityState === 'visible' &&
              Date.now() - lastSwUpdateCheck > 60000
            ) {
              lastSwUpdateCheck = Date.now();
              reg.update().catch(() => {});
            }
          });
        })
        .catch(() => {});
    });
  }

  bindEvents();
  registerPwaServiceWorker();
  checkSession();
})();
