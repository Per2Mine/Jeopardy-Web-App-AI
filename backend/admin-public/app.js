// Global State
let activeTab = 'dashboard';
let dashboardMode = 'all'; // 'all' | 'jeopardy' | 'was_letzte_preis'
let quizMode = 'all'; // 'all' | 'jeopardy' | 'was_letzte_preis'
let users = [];
let quizzes = [];
let stats = {};
let adminToken = localStorage.getItem('jeopardy_admin_token') || '';
let setupRequired = false;
let userSortColumn = 'created_at';
let userSortDirection = 'desc';
let growthChart = null;
let growthChartMode = 'cumulative'; // 'cumulative' or 'daily'
let wlpActivityChart = null;
let wlpModeCompareChart = null;
let refreshIntervalId = null;

// Confirm Modal Callback
let confirmCallback = null;

let isFetchingData = false;

// Initialize Dashboard
document.addEventListener('DOMContentLoaded', () => {
  // Init Lucide Icons
  lucide.createIcons();
  
  // Setup Auto-Refresh Listeners
  const autoRefreshToggle = document.getElementById('autoRefreshToggle');
  autoRefreshToggle.addEventListener('change', toggleAutoRefresh);

  // Delegated click handler for dynamic table buttons (prevents inline onclick XSS)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'reset-password') {
      triggerResetPassword(btn.dataset.email);
    } else if (action === 'delete-user') {
      triggerDeleteUser(btn.dataset.email);
    } else if (action === 'quiz-detail') {
      showQuizDetail(btn.dataset.id);
    } else if (action === 'toggle-public') {
      togglePublicQuiz(btn.dataset.id);
    } else if (action === 'delete-quiz') {
      triggerDeleteQuiz(btn.dataset.id, btn.dataset.name);
    } else if (action === 'switch-branch') {
      switchBranch(btn.dataset.branch);
    } else if (action === 'revert-commit') {
      revertToCommit(btn.dataset.hash, btn.dataset.label);
    }
  });
  
  // Check access requirement first
  checkAccess();
});

// Switch Tab logic
function switchTab(tabId, triggerEl) {
  activeTab = tabId;
  
  // Update nav buttons
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.remove('active');
    const onclickAttr = btn.getAttribute('onclick') || '';
    if (triggerEl ? btn === triggerEl : onclickAttr.includes(`'${tabId}'`)) {
      btn.classList.add('active');
    }
  });

  // Update sections
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.remove('active');
  });
  document.getElementById(`tab-${tabId}`).classList.add('active');

  // Update Page Title
  const titles = {
    dashboard: 'Dashboard Overview',
    wlp: '„Was letzte Preis?“ Statistik',
    users: 'Benutzer-Verwaltung',
    quizzes: 'Quiz-Bibliothek',
    git: 'Versions-Verwaltung & Git',
    system: 'System & Logs'
  };
  document.getElementById('pageTitle').textContent = titles[tabId] || 'Admin';

  // Toggle dashboard range filter visibility
  const rangeFilter = document.getElementById('dashboard-range-filter');
  if (rangeFilter) {
    rangeFilter.style.display = (tabId === 'dashboard' || tabId === 'wlp') ? 'flex' : 'none';
  }

  // Fetch updated data for target tab
  fetchData();
}

function normalizeModeParam(mode) {
  return (mode === 'jeopardy' || mode === 'was_letzte_preis') ? mode : 'all';
}

function updateModePills(containerId, activeMode) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.querySelectorAll('.mode-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === activeMode);
  });
}

function setDashboardMode(mode) {
  dashboardMode = normalizeModeParam(mode);
  updateModePills('dashboard-mode-pills', dashboardMode);
  fetchData();
}

function setQuizMode(mode) {
  quizMode = normalizeModeParam(mode);
  const selectEl = document.getElementById('quizModeFilter');
  if (selectEl) selectEl.value = quizMode;
  updateModePills('quiz-mode-pills', quizMode);
  if (activeTab === 'quizzes') {
    fetchData();
  } else {
    filterQuizzes();
  }
}

function openWlpInQuizzes() {
  quizMode = 'was_letzte_preis';
  const selectEl = document.getElementById('quizModeFilter');
  if (selectEl) selectEl.value = quizMode;
  updateModePills('quiz-mode-pills', quizMode);
  switchTab('quizzes');
}

// Fetch helper with headers
async function adminFetch(url, options = {}) {
  options.headers = {
    ...options.headers,
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${adminToken}`
  };
  
  const response = await fetch(url, options);
  
  if (response.status === 401) {
    showLoginModal();
    throw new Error('Unauthorized');
  }
  
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `HTTP error ${response.status}`);
  }
  
  return response.json();
}

// Check if setup is required or if we have a valid token
async function checkAccess() {
  try {
    const res = await fetch('/api/admin/setup-status');
    const data = await res.json();
    
    setupRequired = data.setupRequired;

    const modalTitle = document.getElementById('loginModalTitle');
    const modalDesc = document.getElementById('loginModalDesc');
    const confirmGroup = document.getElementById('adminConfirmGroup');
    const submitBtn = document.getElementById('loginSubmitBtn');
    const loginIcon = document.getElementById('loginIcon');

    if (setupRequired) {
      // Setup Mode
      if (modalTitle) modalTitle.textContent = 'Admin-Konto einrichten';
      if (modalDesc) modalDesc.textContent = 'Erstelle das erste Administrations-Konto für diesen Server.';
      if (confirmGroup) confirmGroup.style.display = 'block';
      if (submitBtn) submitBtn.textContent = 'Admin-Konto erstellen & anmelden';
      if (loginIcon) loginIcon.setAttribute('data-lucide', 'shield-plus');
      lucide.createIcons();
      showLoginModal();
    } else {
      // Standard Login Mode
      if (modalTitle) modalTitle.textContent = 'Admin-Verifizierung';
      if (modalDesc) modalDesc.textContent = 'Bitte melde dich mit deinen Admin-Zugangsdaten an.';
      if (confirmGroup) confirmGroup.style.display = 'none';
      if (submitBtn) submitBtn.textContent = 'Anmelden';
      if (loginIcon) loginIcon.setAttribute('data-lucide', 'shield-check');
      lucide.createIcons();

      document.getElementById('sys-passcode-status').innerHTML = '<span class="badge badge-success">Aktiv (Benutzer-Datenbank)</span>';

      if (adminToken) {
        // Verify current token
        try {
          await adminFetch('/api/admin/stats');
          hideLoginModal();
          fetchData();
          startAutoRefresh();
        } catch (e) {
          // Token invalid, show login
          showLoginModal();
        }
      } else {
        showLoginModal();
      }
    }
  } catch (err) {
    console.error('Setup status verification failed:', err);
    showLoginModal();
  }
}

// Login & Setup form handler
async function handleAuthSubmit(event) {
  event.preventDefault();
  const usernameField = document.getElementById('adminUsername');
  const passwordField = document.getElementById('adminPassword');
  const confirmPasswordField = document.getElementById('adminConfirmPassword');
  const errorMsg = document.getElementById('loginError');

  const username = usernameField.value;
  const password = passwordField.value;

  if (setupRequired) {
    // Validate confirm password
    const confirmPassword = confirmPasswordField.value;
    if (password !== confirmPassword) {
      errorMsg.style.display = 'block';
      errorMsg.textContent = 'Die Passwörter stimmen nicht überein.';
      return;
    }

    try {
      const res = await fetch('/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      const data = await res.json();

      if (res.ok) {
        adminToken = data.token;
        localStorage.setItem('jeopardy_admin_token', adminToken);
        hideLoginModal();
        errorMsg.style.display = 'none';
        
        usernameField.value = '';
        passwordField.value = '';
        confirmPasswordField.value = '';
        setupRequired = false;

        fetchData();
        startAutoRefresh();
      } else {
        errorMsg.style.display = 'block';
        errorMsg.textContent = data.error || 'Setup fehlgeschlagen.';
      }
    } catch (err) {
      errorMsg.style.display = 'block';
      errorMsg.textContent = 'Server-Verbindung fehlgeschlagen.';
    }
  } else {
    // Standard Login
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      const data = await res.json();

      if (res.ok) {
        adminToken = data.token;
        localStorage.setItem('jeopardy_admin_token', adminToken);
        hideLoginModal();
        errorMsg.style.display = 'none';
        
        usernameField.value = '';
        passwordField.value = '';

        fetchData();
        startAutoRefresh();
      } else {
        errorMsg.style.display = 'block';
        errorMsg.textContent = data.error || 'Falsche Anmeldedaten.';
      }
    } catch (err) {
      errorMsg.style.display = 'block';
      errorMsg.textContent = 'Server-Verbindung fehlgeschlagen.';
    }
  }
}

function showLoginModal() {
  document.getElementById('loginModal').classList.add('active');
  document.getElementById('loginModal').style.display = 'flex';
  stopAutoRefresh();
}

function hideLoginModal() {
  document.getElementById('loginModal').classList.remove('active');
  document.getElementById('loginModal').style.display = 'none';
}

// Fetch all resources
async function fetchData() {
  if (isFetchingData) return;
  isFetchingData = true;
  const refreshIcon = document.getElementById('refreshIcon');
  if (refreshIcon) refreshIcon.classList.add('spinning');

  try {
    // 1. Stats
    if (activeTab === 'dashboard' || activeTab === 'wlp' || activeTab === 'system') {
      const range = document.getElementById('statRange')?.value || 'days';
      const mode = activeTab === 'dashboard' ? dashboardMode : 'all';
      const statsData = await adminFetch(`/api/admin/stats?range=${encodeURIComponent(range)}&mode=${encodeURIComponent(mode)}`);
      stats = statsData;
      renderDashboardStats();
      renderWlpStats();
    }

    // 2. Users
    if (activeTab === 'users') {
      users = await adminFetch('/api/admin/users');
      filterUsers();
    }

    // 3. Quizzes
    if (activeTab === 'quizzes') {
      quizzes = await adminFetch(`/api/admin/quizzes?mode=${encodeURIComponent(quizMode)}`);
      filterQuizzes();
    }

    // 4. Git
    if (activeTab === 'git') {
      await fetchGitData();
    }
  } catch (err) {
    console.error('Fetch error:', err);
  } finally {
    isFetchingData = false;
    setTimeout(() => {
      const icon = document.getElementById('refreshIcon');
      if (icon) icon.classList.remove('spinning');
    }, 500);
  }
}

function formatCurrencyEur(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0,00 €';
  return num.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}

function formatDecimal(val, digits = 1) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('de-DE', { maximumFractionDigits: digits });
}

function setTextIfPresent(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

// Render Dashboard
function renderDashboardStats() {
  if (!stats || !stats.totals) return;

  const totals = stats.totals;
  const wlpQuizzes = Number(totals.wlpQuizzes || 0);
  const jeopardyQuizzes = totals.jeopardyQuizzes !== undefined
    ? Number(totals.jeopardyQuizzes || 0)
    : Math.max(0, Number(totals.quizzes || 0) - wlpQuizzes);

  const wlpPublic = Number(totals.wlpPublicQuizzes || 0);
  const jeopardyPublic = totals.jeopardyPublicQuizzes !== undefined
    ? Number(totals.jeopardyPublicQuizzes || 0)
    : Math.max(0, Number(totals.publicQuizzes || 0) - wlpPublic);

  const wlpLobbies = Number(totals.wlpLobbies || 0);
  const jeopardyLobbies = totals.jeopardyLobbies !== undefined
    ? Number(totals.jeopardyLobbies || 0)
    : Math.max(0, Number(totals.lobbies || 0) - wlpLobbies);

  // Numbers (respect dashboardMode filter)
  setTextIfPresent('stat-users', totals.users);
  setTextIfPresent('stat-requests', totals.requests);

  if (dashboardMode === 'jeopardy') {
    setTextIfPresent('stat-quizzes-label', 'Jeopardy Quizzes');
    setTextIfPresent('stat-quizzes', jeopardyQuizzes);
    setTextIfPresent('stat-quizzes-breakdown', 'Gefiltert: ⚡ Jeopardy!');
    setTextIfPresent('stat-public-label', 'Öffentliche Jeopardy');
    setTextIfPresent('stat-public', jeopardyPublic);
    setTextIfPresent('stat-public-breakdown', 'Gefiltert: ⚡ Jeopardy!');
    setTextIfPresent('stat-lobbies-label', 'Jeopardy Lobbys');
    setTextIfPresent('stat-lobbies', jeopardyLobbies);
    setTextIfPresent('stat-lobbies-breakdown', 'Gefiltert: ⚡ Jeopardy!');
  } else if (dashboardMode === 'was_letzte_preis') {
    setTextIfPresent('stat-quizzes-label', 'WLP Sets');
    setTextIfPresent('stat-quizzes', wlpQuizzes);
    setTextIfPresent('stat-quizzes-breakdown', 'Gefiltert: 🏷️ Was letzte Preis?');
    setTextIfPresent('stat-public-label', 'Öffentliche WLP Sets');
    setTextIfPresent('stat-public', wlpPublic);
    setTextIfPresent('stat-public-breakdown', 'Gefiltert: 🏷️ Was letzte Preis?');
    setTextIfPresent('stat-lobbies-label', 'WLP Lobbys');
    setTextIfPresent('stat-lobbies', wlpLobbies);
    setTextIfPresent('stat-lobbies-breakdown', 'Gefiltert: 🏷️ Was letzte Preis?');
  } else {
    setTextIfPresent('stat-quizzes-label', 'Quizzes insgesamt');
    setTextIfPresent('stat-quizzes', totals.quizzes);
    setTextIfPresent('stat-quizzes-breakdown', `Jeopardy: ${jeopardyQuizzes} • Preis: ${wlpQuizzes}`);
    setTextIfPresent('stat-public-label', 'Öffentliche Quizzes');
    setTextIfPresent('stat-public', totals.publicQuizzes);
    setTextIfPresent('stat-public-breakdown', `Jeopardy: ${jeopardyPublic} • Preis: ${wlpPublic}`);
    setTextIfPresent('stat-lobbies-label', 'Erstellte Lobbys');
    setTextIfPresent('stat-lobbies', totals.lobbies);
    setTextIfPresent('stat-lobbies-breakdown', `Jeopardy: ${jeopardyLobbies} • Preis: ${wlpLobbies}`);
  }

  // Compact WLP summary strip on Dashboard
  const wlp = stats.wlpStats || {};
  setTextIfPresent('dash-wlp-sets', wlp.totalQuizzes || 0);
  setTextIfPresent('dash-wlp-sets-sub', `Öffentlich: ${wlp.publicQuizzes || 0} • Privat: ${wlp.privateQuizzes || 0}`);
  setTextIfPresent('dash-wlp-lobbies-7d', wlp.lobbiesLast7Days || 0);
  setTextIfPresent('dash-wlp-lobbies-total', `Gesamt: ${wlp.totalLobbies || 0} (Heute: ${wlp.lobbiesToday || 0})`);
  setTextIfPresent('dash-wlp-products', wlp.totalProducts || 0);
  setTextIfPresent('dash-wlp-products-avg', `Ø ${formatDecimal(wlp.avgProductsPerQuiz)} / Set`);
  setTextIfPresent('dash-wlp-avg-price', formatCurrencyEur(wlp.avgProductPrice));
  setTextIfPresent('dash-wlp-price-range', `Min: ${formatCurrencyEur(wlp.minProductPrice)} • Max: ${formatCurrencyEur(wlp.maxProductPrice)}`);
  setTextIfPresent('dash-wlp-desc', `${wlp.productsWithDescription || 0} mit Text`);
  setTextIfPresent('dash-wlp-img', `Mit Bild: ${wlp.productsWithImage || 0}`);

  // DB Size
  setTextIfPresent('sys-db-size', totals.dbSize);

  // Environment mode
  const envBadge = document.getElementById('env-badge');
  if (envBadge) {
    envBadge.style.display = 'block';
    if (stats.env === 'production') {
      envBadge.className = 'badge badge-info';
      envBadge.textContent = 'Live-System';
    } else {
      envBadge.className = 'badge badge-warning';
      envBadge.textContent = 'Dev-System';
    }
  }

  // Recent Users Table
  const tbody = document.getElementById('recent-users-body');
  if (tbody) {
    if (!stats.recentUsers || stats.recentUsers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="text-center">Keine Registrierungen vorhanden.</td></tr>';
    } else {
      tbody.innerHTML = stats.recentUsers.map(user => `
        <tr>
          <td>${escapeHtml(user.username)}</td>
          <td>${escapeHtml(user.email)}</td>
          <td>${formatDate(user.created_at)}</td>
        </tr>
      `).join('');
    }
  }

  // Draw/Update Growth Chart
  drawGrowthChart(stats.signupStats || [], stats.quizStats || []);

  // Draw/Update Activity Chart
  drawActivityChart(stats.lobbyStats || [], stats.trafficStats || []);
}

// Render Dedicated "Was letzte Preis?" Statistics Tab
function renderWlpStats() {
  if (!stats) return;
  const wlp = stats.wlpStats || {};

  const totalQuizzes = Number(wlp.totalQuizzes || 0);
  const completeQuizzes = Number(wlp.completeQuizzes || 0);
  const draftQuizzes = Math.max(0, totalQuizzes - completeQuizzes);
  const publicQuizzes = Number(wlp.publicQuizzes || 0);
  const privateQuizzes = Number(wlp.privateQuizzes || 0);

  setTextIfPresent('wlp-stat-quizzes', totalQuizzes);
  setTextIfPresent('wlp-stat-quizzes-sub', `Vollständig: ${completeQuizzes} • Entwurf: ${draftQuizzes}`);

  setTextIfPresent('wlp-stat-visibility', `${publicQuizzes} / ${privateQuizzes}`);
  setTextIfPresent('wlp-stat-visibility-sub', `${publicQuizzes} öffentlich • ${privateQuizzes} privat`);

  setTextIfPresent('wlp-stat-lobbies', Number(wlp.totalLobbies || 0));
  setTextIfPresent(
    'wlp-stat-lobbies-sub',
    `Heute: ${Number(wlp.lobbiesToday || 0)} • 7 Tage: ${Number(wlp.lobbiesLast7Days || 0)} • 30 Tage: ${Number(wlp.lobbiesLast30Days || 0)}`
  );

  setTextIfPresent('wlp-stat-products', Number(wlp.totalProducts || 0));
  setTextIfPresent('wlp-stat-products-sub', `Ø ${formatDecimal(wlp.avgProductsPerQuiz)} Produkte / Set`);

  setTextIfPresent('wlp-stat-avg-price', formatCurrencyEur(wlp.avgProductPrice));
  setTextIfPresent(
    'wlp-stat-price-range',
    `Min: ${formatCurrencyEur(wlp.minProductPrice)} • Max: ${formatCurrencyEur(wlp.maxProductPrice)}`
  );

  setTextIfPresent('wlp-stat-descriptions', `${Number(wlp.productsWithDescription || 0)} mit Text`);
  setTextIfPresent('wlp-stat-images', `${Number(wlp.productsWithImage || 0)} mit Produktbild`);

  // Charts
  drawWlpActivityChart(stats.wlpQuizStats || [], stats.wlpLobbyStats || []);
  drawWlpModeCompareChart(stats.jeopardyLobbyStats || [], stats.wlpLobbyStats || []);

  // Breakdowns
  renderBreakdownBars(
    'wlp-top-categories',
    wlp.topCategories || [],
    'Noch keine Produkt-Kategorien erfasst.',
    false
  );
  renderBreakdownBars(
    'wlp-top-platforms',
    wlp.topPlatforms || [],
    'Noch keine Plattformen erfasst.',
    true
  );

  // Recent WLP Quizzes Table
  const tbody = document.getElementById('wlp-recent-quizzes-body');
  if (tbody) {
    const recent = Array.isArray(wlp.recentWlpQuizzes) ? wlp.recentWlpQuizzes : [];
    if (recent.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center">Keine „Was letzte Preis?“ Sets vorhanden.</td></tr>';
    } else {
      tbody.innerHTML = recent.map(q => {
        const statusBadge = q.isComplete
          ? '<span class="badge badge-success">Vollständig</span>'
          : '<span class="badge badge-warning">Entwurf</span>';
        const visBadge = q.isPublic
          ? '<span class="badge badge-success">Öffentlich</span>'
          : '<span class="badge badge-danger">Privat</span>';
        return `
          <tr>
            <td>
              <span style="margin-right: 8px; font-size: 1.1rem;">${escapeHtml(q.icon || '🏷️')}</span>
              <span class="font-weight-medium">${escapeHtml(q.name || 'Unbenannt')}</span>
            </td>
            <td>
              <div>${escapeHtml(q.creator || '-')}</div>
              ${q.creatorEmail ? `<div class="text-muted" style="font-size: 0.75rem;">${escapeHtml(q.creatorEmail)}</div>` : ''}
            </td>
            <td>${Number(q.productCount || 0)}</td>
            <td>${statusBadge}</td>
            <td>${visBadge}</td>
            <td>${formatDate(q.created_at)}</td>
            <td class="text-right">
              <button class="btn btn-secondary btn-sm" data-action="quiz-detail" data-id="${escapeHtml(q.id || '')}" title="Details ansehen">
                <i data-lucide="eye" class="btn-icon-sz"></i> Details
              </button>
            </td>
          </tr>
        `;
      }).join('');
      lucide.createIcons();
    }
  }
}

function renderBreakdownBars(containerId, items, emptyText, isPlatform) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (!Array.isArray(items) || items.length === 0) {
    container.innerHTML = `<p class="text-muted text-center" style="padding: 18px 0;">${escapeHtml(emptyText)}</p>`;
    return;
  }

  const maxCount = Math.max(1, ...items.map(i => Number(i.count || 0)));
  const totalCount = items.reduce((sum, i) => sum + Number(i.count || 0), 0);

  container.innerHTML = `
    <div class="breakdown-list">
      ${items.map(item => {
        const count = Number(item.count || 0);
        const widthPct = Math.max(4, Math.round((count / maxCount) * 100));
        const sharePct = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0;
        const fillClass = isPlatform ? 'breakdown-bar-fill platform-fill' : 'breakdown-bar-fill';
        return `
          <div class="breakdown-item">
            <div class="breakdown-item-head">
              <span class="font-weight-medium">${escapeHtml(String(item.name || 'Unbekannt'))}</span>
              <span class="badge ${isPlatform ? 'badge-info' : 'badge-success'}">${count} (${sharePct}%)</span>
            </div>
            <div class="breakdown-bar-track">
              <div class="${fillClass}" style="width: ${widthPct}%;"></div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function drawWlpActivityChart(wlpQuizData, wlpLobbyData) {
  const ctx = document.getElementById('wlpActivityChart');
  if (!ctx) return;

  const range = document.getElementById('statRange')?.value || 'days';
  const titleMap = {
    days: 'WLP Lobbies & WLP Sets (Letzte 30 Tage)',
    weeks: 'WLP Lobbies & WLP Sets (Letzte 12 Wochen)',
    years: 'WLP Lobbies & WLP Sets (Letzte 5 Jahre)'
  };
  setTextIfPresent('wlpActivityChartTitle', titleMap[range] || 'WLP Lobbies & WLP Sets über Zeit');

  const safeQuizzes = Array.isArray(wlpQuizData) ? wlpQuizData : [];
  const safeLobbies = Array.isArray(wlpLobbyData) ? wlpLobbyData : [];
  const datesSet = new Set();
  safeQuizzes.forEach(d => datesSet.add(d.date));
  safeLobbies.forEach(d => datesSet.add(d.date));
  const sortedDates = Array.from(datesSet).sort();

  const quizCounts = sortedDates.map(date => {
    const found = safeQuizzes.find(d => d.date === date);
    return found ? found.count : 0;
  });
  const lobbyCounts = sortedDates.map(date => {
    const found = safeLobbies.find(d => d.date === date);
    return found ? found.count : 0;
  });

  if (wlpActivityChart) {
    wlpActivityChart.destroy();
  }

  wlpActivityChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: sortedDates.map(d => formatDateShort(d)),
      datasets: [
        {
          label: 'Erstellte WLP Lobbys',
          data: lobbyCounts,
          backgroundColor: 'rgba(16, 185, 129, 0.65)',
          borderColor: '#10b981',
          borderWidth: 1.5,
          borderRadius: 4
        },
        {
          label: 'Erstellte WLP Sets',
          data: quizCounts,
          backgroundColor: 'rgba(6, 182, 212, 0.65)',
          borderColor: '#06b6d4',
          borderWidth: 1.5,
          borderRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#f3f4f6', font: { family: 'Outfit' } }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' } }
        },
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', precision: 0, font: { family: 'Outfit' } }
        }
      }
    }
  });
}

function drawWlpModeCompareChart(jeopardyLobbyData, wlpLobbyData) {
  const ctx = document.getElementById('wlpModeCompareChart');
  if (!ctx) return;

  const range = document.getElementById('statRange')?.value || 'days';
  const titleMap = {
    days: 'Modus-Vergleich: Lobbys (Letzte 30 Tage)',
    weeks: 'Modus-Vergleich: Lobbys (Letzte 12 Wochen)',
    years: 'Modus-Vergleich: Lobbys (Letzte 5 Jahre)'
  };
  setTextIfPresent('wlpModeCompareChartTitle', titleMap[range] || 'Modus-Vergleich: Lobbys');

  const safeJeopardy = Array.isArray(jeopardyLobbyData) ? jeopardyLobbyData : [];
  const safeWlp = Array.isArray(wlpLobbyData) ? wlpLobbyData : [];
  const datesSet = new Set();
  safeJeopardy.forEach(d => datesSet.add(d.date));
  safeWlp.forEach(d => datesSet.add(d.date));
  const sortedDates = Array.from(datesSet).sort();

  const jeopardyCounts = sortedDates.map(date => {
    const found = safeJeopardy.find(d => d.date === date);
    return found ? found.count : 0;
  });
  const wlpCounts = sortedDates.map(date => {
    const found = safeWlp.find(d => d.date === date);
    return found ? found.count : 0;
  });

  if (wlpModeCompareChart) {
    wlpModeCompareChart.destroy();
  }

  wlpModeCompareChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: sortedDates.map(d => formatDateShort(d)),
      datasets: [
        {
          label: '⚡ Jeopardy! Lobbys',
          data: jeopardyCounts,
          borderColor: '#6366f1',
          backgroundColor: 'rgba(99, 102, 241, 0.12)',
          borderWidth: 2,
          tension: 0.3,
          fill: true
        },
        {
          label: '🏷️ Was letzte Preis? Lobbys',
          data: wlpCounts,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.14)',
          borderWidth: 2,
          tension: 0.3,
          fill: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#f3f4f6', font: { family: 'Outfit' } }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' } }
        },
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', precision: 0, font: { family: 'Outfit' } }
        }
      }
    }
  });
}

// Render Growth Chart
function drawGrowthChart(signupData, quizData) {
  const ctx = document.getElementById('growthChart');
  if (!ctx) return;

  const range = document.getElementById('statRange')?.value || 'days';
  const safeSignups = Array.isArray(signupData) ? signupData : [];
  const safeQuizzes = Array.isArray(quizData) ? quizData : [];

  const modeSuffix = dashboardMode === 'jeopardy'
    ? ' — Jeopardy!'
    : (dashboardMode === 'was_letzte_preis' ? ' — Was letzte Preis?' : '');

  // Set title dynamically in the card header
  const titleMap = {
    days: `Registrierungen & Quizzes (Letzte 30 Tage)${modeSuffix}`,
    weeks: `Registrierungen & Quizzes (Letzte 12 Wochen)${modeSuffix}`,
    years: `Registrierungen & Quizzes (Letzte 5 Jahre)${modeSuffix}`
  };
  const titleEl = document.getElementById('growthChartTitle');
  if (titleEl) titleEl.textContent = titleMap[range] || `Registrierungen & Quizzes${modeSuffix}`;

  // Align dates
  const datesSet = new Set();
  safeSignups.forEach(d => datesSet.add(d.date));
  safeQuizzes.forEach(d => datesSet.add(d.date));
  const sortedDates = Array.from(datesSet).sort();

  // Map to counts
  const userCounts = sortedDates.map(date => {
    const found = safeSignups.find(d => d.date === date);
    return found ? found.count : 0;
  });

  const quizCounts = sortedDates.map(date => {
    const found = safeQuizzes.find(d => d.date === date);
    return found ? found.count : 0;
  });

  const isCumulative = growthChartMode === 'cumulative';

  // Calculate cumulative sums
  let userCumulative = 0;
  const userCumulativeData = userCounts.map(count => {
    userCumulative += count;
    return userCumulative;
  });

  let quizCumulative = 0;
  const quizCumulativeData = quizCounts.map(count => {
    quizCumulative += count;
    return quizCumulative;
  });

  const userPlotData = isCumulative ? userCumulativeData : userCounts;
  const quizPlotData = isCumulative ? quizCumulativeData : quizCounts;

  const userLabel = isCumulative ? 'Registrierte Benutzer (Gesamt)' : 'Registrierte Benutzer (Neu)';
  const quizBaseLabel = dashboardMode === 'was_letzte_preis'
    ? 'Erstellte WLP Sets'
    : (dashboardMode === 'jeopardy' ? 'Erstellte Jeopardy Quizzes' : 'Erstellte Quizzes');
  const quizLabel = isCumulative ? `${quizBaseLabel} (Gesamt)` : `${quizBaseLabel} (Neu)`;

  if (growthChart) {
    growthChart.destroy();
  }

  growthChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: sortedDates.map(d => formatDateShort(d)),
      datasets: [
        {
          label: userLabel,
          data: userPlotData,
          borderColor: '#6366f1',
          backgroundColor: 'rgba(99, 102, 241, 0.1)',
          borderWidth: 2,
          tension: 0.3,
          fill: true
        },
        {
          label: quizLabel,
          data: quizPlotData,
          borderColor: dashboardMode === 'was_letzte_preis' ? '#10b981' : '#06b6d4',
          backgroundColor: dashboardMode === 'was_letzte_preis' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(6, 182, 212, 0.1)',
          borderWidth: 2,
          tension: 0.3,
          fill: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#f3f4f6', font: { family: 'Outfit' } }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' } }
        },
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', precision: 0, font: { family: 'Outfit' } }
        }
      }
    }
  });
}

function toggleGrowthChartMode(mode) {
  growthChartMode = mode;

  const btnCum = document.getElementById('btn-chart-cumulative');
  const btnDaily = document.getElementById('btn-chart-daily');

  if (mode === 'cumulative') {
    if (btnCum) { btnCum.className = 'btn btn-primary btn-sm'; }
    if (btnDaily) { btnDaily.className = 'btn btn-secondary btn-sm'; }
  } else {
    if (btnCum) { btnCum.className = 'btn btn-secondary btn-sm'; }
    if (btnDaily) { btnDaily.className = 'btn btn-primary btn-sm'; }
  }

  if (stats && stats.signupStats && stats.quizStats) {
    drawGrowthChart(stats.signupStats, stats.quizStats);
  }
}

// Render Activity Chart (Lobbies & Traffic)
let activityChart = null;
function drawActivityChart(lobbyData, trafficData) {
  const ctx = document.getElementById('activityChart');
  if (!ctx) return;

  const range = document.getElementById('statRange')?.value || 'days';
  const safeLobbies = Array.isArray(lobbyData) ? lobbyData : [];
  const safeTraffic = Array.isArray(trafficData) ? trafficData : [];

  // Align dates
  const datesSet = new Set();
  safeLobbies.forEach(d => datesSet.add(d.date));
  safeTraffic.forEach(d => datesSet.add(d.date));
  const sortedDates = Array.from(datesSet).sort();

  // Map to counts
  const lobbyCounts = sortedDates.map(date => {
    const found = safeLobbies.find(d => d.date === date);
    return found ? found.count : 0;
  });

  const trafficCounts = sortedDates.map(date => {
    const found = safeTraffic.find(d => d.date === date);
    return found ? found.count : 0;
  });

  if (activityChart) {
    activityChart.destroy();
  }

  const modeSuffix = dashboardMode === 'jeopardy'
    ? ' — Jeopardy!'
    : (dashboardMode === 'was_letzte_preis' ? ' — Was letzte Preis?' : '');

  // Set title dynamically in the card header
  const titleMap = {
    days: `Lobby-Erstellungen & Server-Anfragen (Letzte 30 Tage)${modeSuffix}`,
    weeks: `Lobby-Erstellungen & Server-Anfragen (Letzte 12 Wochen)${modeSuffix}`,
    years: `Lobby-Erstellungen & Server-Anfragen (Letzte 5 Jahre)${modeSuffix}`
  };
  const titleEl = document.getElementById('activityChartTitle');
  if (titleEl) titleEl.textContent = titleMap[range] || `Lobby-Erstellungen & Server-Anfragen${modeSuffix}`;

  const lobbyLabel = dashboardMode === 'was_letzte_preis'
    ? 'Erstellte WLP Lobbys'
    : (dashboardMode === 'jeopardy' ? 'Erstellte Jeopardy Lobbys' : 'Erstellte Lobbys');

  activityChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: sortedDates.map(d => formatDateShort(d)),
      datasets: [
        {
          label: lobbyLabel,
          data: lobbyCounts,
          backgroundColor: dashboardMode === 'was_letzte_preis' ? 'rgba(16, 185, 129, 0.6)' : 'rgba(168, 85, 247, 0.6)',
          borderColor: dashboardMode === 'was_letzte_preis' ? '#10b981' : '#a855f7',
          borderWidth: 1.5,
          borderRadius: 4
        },
        {
          label: 'Server-Anfragen (Traffic)',
          data: trafficCounts,
          backgroundColor: 'rgba(20, 184, 166, 0.6)',
          borderColor: '#14b8a6',
          borderWidth: 1.5,
          borderRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: { color: '#f3f4f6', font: { family: 'Outfit' } }
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', font: { family: 'Outfit' } }
        },
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#9ca3af', precision: 0, font: { family: 'Outfit' } }
        }
      }
    }
  });
}

// Render Users list
function renderUsersTable(filteredList = users) {
  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;

  if (filteredList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center">Keine Benutzer gefunden.</td></tr>';
    return;
  }

  tbody.innerHTML = filteredList.map(user => `
    <tr>
      <td class="font-weight-medium">${escapeHtml(user.username)}</td>
      <td>${escapeHtml(user.email)}</td>
      <td>${user.last_login_at ? formatDate(user.last_login_at) : '<span class="text-muted">Nie</span>'}</td>
      <td>${formatDate(user.created_at)}</td>
      <td class="text-right">
        <div class="actions-cell">
          <button class="btn btn-secondary btn-sm" data-action="reset-password" data-email="${escapeHtml(user.email)}" title="Passwort zurücksetzen">
            <i data-lucide="key" class="btn-icon-sz"></i> Passwort zurücksetzen
          </button>
          <button class="btn btn-danger btn-sm" data-action="delete-user" data-email="${escapeHtml(user.email)}" title="Konto löschen">
            <i data-lucide="trash-2" class="btn-icon-sz"></i> Löschen
          </button>
        </div>
      </td>
    </tr>
  `).join('');

  lucide.createIcons();
}

// Render Quizzes list
function renderQuizzesTable(filteredList = quizzes) {
  const tbody = document.getElementById('quizzes-table-body');
  if (!tbody) return;

  if (filteredList.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center">Keine Quizzes gefunden.</td></tr>';
    return;
  }

  tbody.innerHTML = filteredList.map(quiz => {
    const isWlp = quiz.gameMode === 'was_letzte_preis';
    const modeBadge = isWlp
      ? '<span class="badge badge-success" style="background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35);">🏷️ Was letzte Preis?</span>'
      : '<span class="badge badge-info">⚡ Jeopardy!</span>';

    const publicBadge = quiz.isPublic
      ? '<span class="badge badge-success">Öffentlich</span>'
      : '<span class="badge badge-danger">Privat</span>';
      
    const completeBadge = quiz.isComplete
      ? '<span class="badge badge-success">Vollständig</span>'
      : '<span class="badge badge-warning">Entwurf</span>';

    return `
      <tr>
        <td>
          <span style="margin-right: 8px; font-size: 1.15rem;">${escapeHtml(quiz.icon)}</span>
          <span class="font-weight-medium">${escapeHtml(quiz.name)}</span>
        </td>
        <td>${modeBadge}</td>
        <td>
          <div class="text-monospace" style="font-size: 0.8rem;">${escapeHtml(quiz.creatorEmail)}</div>
          <div class="text-muted" style="font-size: 0.75rem;">@${escapeHtml(quiz.creatorName)}</div>
        </td>
        <td>${isWlp ? '-' : quiz.categoriesCount}</td>
        <td>${quiz.questionsCount}</td>
        <td>${completeBadge}</td>
        <td>${publicBadge}</td>
        <td>${formatDate(quiz.createdAt)}</td>
        <td class="text-right">
          <div class="actions-cell">
            <button class="btn btn-secondary btn-sm" data-action="quiz-detail" data-id="${escapeHtml(quiz.id)}" title="Details ansehen">
              <i data-lucide="eye" class="btn-icon-sz"></i> Details
            </button>
            <button class="btn btn-secondary btn-sm" data-action="toggle-public" data-id="${escapeHtml(quiz.id)}" title="Sichtbarkeit umschalten">
              <i data-lucide="shuffle" class="btn-icon-sz"></i> Freigabe
            </button>
            <button class="btn btn-danger btn-sm" data-action="delete-quiz" data-id="${escapeHtml(quiz.id)}" data-name="${escapeHtml(quiz.name)}" title="Quiz löschen">
              <i data-lucide="trash-2" class="btn-icon-sz"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  lucide.createIcons();
}

// User Filter/Search
function filterUsers() {
  const query = document.getElementById('userSearch').value.toLowerCase().trim();
  const filterVal = document.getElementById('userFilter').value;

  let filtered = [...users];

  if (query) {
    filtered = filtered.filter(u => 
      u.username.toLowerCase().includes(query) || 
      u.email.toLowerCase().includes(query)
    );
  }

  if (filterVal === 'today') {
    const today = new Date().toDateString();
    filtered = filtered.filter(u => parseSqliteUtc(u.created_at).toDateString() === today);
  } else if (filterVal === 'week') {
    const oneWeekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    filtered = filtered.filter(u => parseSqliteUtc(u.created_at).getTime() >= oneWeekAgo);
  }

  // Sort users
  filtered.sort((a, b) => {
    let valA = a[userSortColumn];
    let valB = b[userSortColumn];

    if (valA === null || valA === undefined) valA = '';
    if (valB === null || valB === undefined) valB = '';

    if (typeof valA === 'string') {
      return userSortDirection === 'asc'
        ? valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' })
        : valB.localeCompare(valA, undefined, { numeric: true, sensitivity: 'base' });
    } else {
      return userSortDirection === 'asc' ? valA - valB : valB - valA;
    }
  });

  // Update sort icons in the DOM
  const cols = ['username', 'email', 'last_login_at', 'created_at'];
  cols.forEach(col => {
    const el = document.getElementById(`sort-icon-${col}`);
    if (el) {
      if (col === userSortColumn) {
        el.textContent = userSortDirection === 'asc' ? ' ▲' : ' ▼';
        el.style.opacity = '1';
      } else {
        el.textContent = ' ↕';
        el.style.opacity = '0.3';
      }
    }
  });

  renderUsersTable(filtered);
}

function sortUsers(column) {
  if (userSortColumn === column) {
    userSortDirection = userSortDirection === 'asc' ? 'desc' : 'asc';
  } else {
    userSortColumn = column;
    userSortDirection = 'asc';
  }
  filterUsers();
}

// Quiz Filter/Search
function filterQuizzes() {
  const query = document.getElementById('quizSearch').value.toLowerCase().trim();
  const filterVal = document.getElementById('quizFilter').value;
  const modeVal = document.getElementById('quizModeFilter')?.value || 'all';

  let filtered = quizzes;

  if (modeVal !== 'all') {
    filtered = filtered.filter(q => (q.gameMode || 'jeopardy') === modeVal);
  }

  if (query) {
    filtered = filtered.filter(q => 
      q.name.toLowerCase().includes(query) || 
      q.creatorEmail.toLowerCase().includes(query)
    );
  }

  if (filterVal === 'public') {
    filtered = filtered.filter(q => q.isPublic);
  } else if (filterVal === 'private') {
    filtered = filtered.filter(q => !q.isPublic);
  } else if (filterVal === 'complete') {
    filtered = filtered.filter(q => q.isComplete);
  } else if (filterVal === 'incomplete') {
    filtered = filtered.filter(q => !q.isComplete);
  }

  renderQuizzesTable(filtered);
}

// Action: Reset password
function triggerResetPassword(email) {
  showConfirmModal(`Möchtest du das Passwort für den Benutzer <strong>${escapeHtml(email)}</strong> wirklich zurücksetzen? Dadurch wird ein neues Passwort generiert und die Sicherheitsfrage gelöscht.`, async () => {
    try {
      const data = await adminFetch('/api/admin/users/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email })
      });
      
      // Open Passwort modal displaying the new password
      document.getElementById('tempPasswordText').textContent = data.tempPassword;
      document.getElementById('passwordResetModal').classList.add('active');
      document.getElementById('passwordResetModal').style.display = 'flex';
      
      fetchData(); // reload
    } catch (err) {
      alert('Passwort-Reset fehlgeschlagen: ' + err.message);
    }
  });
}

function closePasswordResetModal() {
  document.getElementById('passwordResetModal').classList.remove('active');
  document.getElementById('passwordResetModal').style.display = 'none';
  document.getElementById('copySuccessMsg').style.display = 'none';
}

function copyPasswordToClipboard() {
  const passwordText = document.getElementById('tempPasswordText').textContent;
  navigator.clipboard.writeText(passwordText).then(() => {
    document.getElementById('copySuccessMsg').style.display = 'block';
  }).catch(err => {
    console.error('Could not copy text: ', err);
  });
}

// Action: Delete user
function triggerDeleteUser(email) {
  showConfirmModal(`Möchtest du das Konto von <strong>${escapeHtml(email)}</strong> wirklich löschen? Dies löscht auch alle Quizzes und Favoriten dieses Benutzers unwiderruflich!`, async () => {
    try {
      const data = await adminFetch(`/api/admin/users/${encodeURIComponent(email)}`, {
        method: 'DELETE'
      });
      fetchData();
    } catch (err) {
      alert('Fehler beim Löschen des Benutzers: ' + err.message);
    }
  });
}

// // Action: Delete quiz
function triggerDeleteQuiz(id, name) {
  showConfirmModal(`Möchtest du das Quiz <strong>${escapeHtml(name)}</strong> wirklich löschen? Diese Aktion kann nicht rückgängig gemacht werden.`, async () => {
    try {
      await adminFetch(`/api/admin/quizzes/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      fetchData();
    } catch (err) {
      alert('Fehler beim Löschen des Quizzes: ' + err.message);
    }
  });
}

// Action: Toggle visibility
async function togglePublicQuiz(id) {
  try {
    await adminFetch(`/api/admin/quizzes/toggle-public/${encodeURIComponent(id)}`, {
      method: 'POST'
    });
    fetchData();
  } catch (err) {
    alert('Fehler beim Ändern des Sichtbarkeitsstatus: ' + err.message);
  }
}

// Action: Show Quiz details
async function showQuizDetail(id) {
  let quiz = quizzes.find(q => q.id === id);
  if (!quiz) {
    try {
      const fetched = await adminFetch('/api/admin/quizzes');
      if (Array.isArray(fetched)) {
        quizzes = fetched;
        quiz = quizzes.find(q => q.id === id);
      }
    } catch (err) {
      console.error('Failed to load quiz details:', err);
    }
  }
  if (!quiz) return;

  document.getElementById('detailQuizName').textContent = `${quiz.icon || '📝'} ${quiz.name || ''}`;
  
  let html = '';
  if (!quiz.categories || quiz.categories.length === 0) {
    html = '<p class="text-center text-muted">Dieses Quiz enthält keine Inhalte.</p>';
  } else if (quiz.gameMode === 'was_letzte_preis') {
    const items = quiz.categories[0]?.questions || [];
    html = `
      <div class="cat-preview-box">
        <h4>🏷️ Produkte (${items.length})</h4>
        <div class="questions-preview-list">
          ${items.length > 0 ? items.map((item, idx) => {
            const metaBadges = [];
            if (item.category) metaBadges.push(`<span class="badge badge-success">${escapeHtml(String(item.category))}</span>`);
            if (item.platform) metaBadges.push(`<span class="badge badge-info">${escapeHtml(String(item.platform))}</span>`);
            if (item.condition) metaBadges.push(`<span class="badge badge-warning">${escapeHtml(String(item.condition))}</span>`);
            if (item.location) metaBadges.push(`<span class="badge badge-info">${escapeHtml(String(item.location))}</span>`);
            if (item.image) metaBadges.push('<span class="badge badge-info"><i data-lucide="image" class="btn-icon-sz"></i> Produktbild</span>');
            return `
              <div class="q-item">
                <div class="q-label">Produkt ${idx + 1}: ${escapeHtml(item.text || 'Unbenannt')} — <strong>${escapeHtml(formatCurrencyEur(item.value))}</strong>${item.isNegotiable ? ' (VB)' : ''}</div>
                ${item.description ? `<div class="q-answer">${escapeHtml(item.description)}</div>` : ''}
                ${item.answer ? `<div class="q-answer" style="opacity: 0.75;">Info: ${escapeHtml(item.answer)}</div>` : ''}
                ${metaBadges.length > 0 ? `<div class="media-badges" style="flex-wrap: wrap;">${metaBadges.join(' ')}</div>` : ''}
              </div>
            `;
          }).join('') : '<p class="text-muted">Keine Produkte eingetragen.</p>'}
        </div>
      </div>
    `;
  } else {
    html = quiz.categories.map(cat => {
      const questionsHtml = cat.questions && cat.questions.length > 0
        ? cat.questions.map((q, idx) => {
            const mediaBadges = [];
            if (q.image) mediaBadges.push('<span class="badge badge-info"><i data-lucide="image" class="btn-icon-sz"></i> Bild</span>');
            if (q.audio) mediaBadges.push('<span class="badge badge-info"><i data-lucide="music" class="btn-icon-sz"></i> Audio</span>');
            
            return `
              <div class="q-item">
                <div class="q-label">Frage ${idx + 1} (${Number(q.value) || (idx + 1) * 100} Pkt): ${escapeHtml(q.text || 'Kein Text')}</div>
                <div class="q-answer">Antwort: ${escapeHtml(q.answer || 'Keine Antwort')}</div>
                ${mediaBadges.length > 0 ? `<div class="media-badges">${mediaBadges.join(' ')}</div>` : ''}
              </div>
            `;
          }).join('')
        : '<p class="text-muted">Keine Fragen in dieser Kategorie.</p>';

      return `
        <div class="cat-preview-box">
          <h4>Kategorie: ${escapeHtml(cat.name)}</h4>
          <div class="questions-preview-list">
            ${questionsHtml}
          </div>
        </div>
      `;
    }).join('');
  }

  document.getElementById('detailQuizContent').innerHTML = html;
  
  // Render Lucide inside detail modal
  lucide.createIcons();

  document.getElementById('quizDetailModal').classList.add('active');
  document.getElementById('quizDetailModal').style.display = 'flex';
}

function closeQuizDetailModal() {
  document.getElementById('quizDetailModal').classList.remove('active');
  document.getElementById('quizDetailModal').style.display = 'none';
}

// Confirm Dialog control
function showConfirmModal(text, callback) {
  document.getElementById('confirmText').innerHTML = text;
  confirmCallback = callback;
  const submitBtn = document.getElementById('confirmSubmitBtn');
  if (submitBtn) submitBtn.disabled = false;
  
  document.getElementById('confirmModal').classList.add('active');
  document.getElementById('confirmModal').style.display = 'flex';
}

function closeConfirmModal() {
  document.getElementById('confirmModal').classList.remove('active');
  document.getElementById('confirmModal').style.display = 'none';
  confirmCallback = null;
  const submitBtn = document.getElementById('confirmSubmitBtn');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Ja, löschen';
    submitBtn.className = 'btn btn-danger';
  }
}

// Bind the confirm button (guarded against double-clicks)
document.getElementById('confirmSubmitBtn').addEventListener('click', async () => {
  const submitBtn = document.getElementById('confirmSubmitBtn');
  if (!confirmCallback || (submitBtn && submitBtn.disabled)) return;
  const fn = confirmCallback;
  confirmCallback = null;
  if (submitBtn) submitBtn.disabled = true;
  try {
    await fn();
  } finally {
    closeConfirmModal();
  }
});

// Auto-Refresh polling control
function startAutoRefresh() {
  stopAutoRefresh();
  refreshIntervalId = setInterval(() => {
    fetchData();
  }, 10000);
}

function stopAutoRefresh() {
  if (refreshIntervalId) {
    clearInterval(refreshIntervalId);
    refreshIntervalId = null;
  }
}

function toggleAutoRefresh() {
  const isChecked = document.getElementById('autoRefreshToggle').checked;
  if (isChecked) {
    startAutoRefresh();
  } else {
    stopAutoRefresh();
  }
}

// Parse SQLite CURRENT_TIMESTAMP (UTC without 'Z') cleanly
function parseSqliteUtc(dateStr) {
  if (!dateStr) return new Date(NaN);
  if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(dateStr)) {
    return new Date(dateStr.replace(' ', 'T') + 'Z');
  }
  return new Date(dateStr);
}

// Utility formatting functions
function formatDate(dateStr) {
  if (!dateStr) return '';
  const date = parseSqliteUtc(dateStr);
  if (isNaN(date.getTime())) return escapeHtml(String(dateStr));
  return date.toLocaleString('de-DE', { 
    day: '2-digit', 
    month: '2-digit', 
    year: 'numeric',
    hour: '2-digit', 
    minute: '2-digit' 
  });
}

function formatDateShort(dateStr) {
  if (!dateStr) return '';
  if (dateStr.includes('-W') || dateStr.length === 4) {
    return dateStr;
  }
  const date = parseSqliteUtc(dateStr);
  if (isNaN(date.getTime())) return escapeHtml(String(dateStr));
  return date.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

function escapeHtml(unsafe) {
  if (typeof unsafe !== 'string') return '';
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// --- GIT MANAGEMENT TAB ---
async function fetchGitData() {
  try {
    const status = await adminFetch('/api/admin/git/status');

    if (!status.available) {
      document.getElementById('git-unavailable-alert').style.display = 'block';
      document.getElementById('git-unavailable-reason').textContent = status.reason;
      document.getElementById('git-content').style.display = 'none';
      return;
    }

    document.getElementById('git-unavailable-alert').style.display = 'none';
    document.getElementById('git-content').style.display = 'flex';

    // Update Overview Cards
    document.getElementById('git-active-branch').textContent = status.activeBranch;
    document.getElementById('git-active-commit').textContent = status.activeCommit;

    const statusBg = document.getElementById('git-status-icon-bg');
    const statusIcon = document.getElementById('git-status-icon');
    const statusText = document.getElementById('git-working-dir-status');

    if (status.isClean) {
      statusText.innerHTML = '<span class="badge badge-success">Sauber</span>';
      if (statusBg) {
        statusBg.className = 'stat-icon green-bg';
      }
      if (statusIcon) {
        statusIcon.setAttribute('data-lucide', 'check-circle');
      }
    } else {
      statusText.innerHTML = '<span class="badge badge-warning">Geändert</span>';
      if (statusBg) {
        statusBg.className = 'stat-icon amber-bg';
      }
      if (statusIcon) {
        statusIcon.setAttribute('data-lucide', 'alert-circle');
      }
    }

    // Render Branches
    const branchesBody = document.getElementById('git-branches-body');
    if (branchesBody) {
      if (!status.branches || status.branches.length === 0) {
        branchesBody.innerHTML = '<tr><td colspan="3" class="text-center">Keine Branches gefunden.</td></tr>';
      } else {
        branchesBody.innerHTML = status.branches.map(branch => {
          const typeBadge = branch.isRemote 
            ? '<span class="badge badge-info">Remote</span>' 
            : '<span class="badge badge-success">Lokal</span>';
            
          const currentBadge = branch.isCurrent
            ? '<span class="badge badge-success" style="margin-left: 8px;">Aktuell</span>'
            : '';

          const actionBtn = branch.isCurrent
            ? '<button class="btn btn-secondary btn-sm" disabled>Aktiv</button>'
            : `<button class="btn btn-primary btn-sm" data-action="switch-branch" data-branch="${escapeHtml(branch.name)}">Wechseln</button>`;

          return `
            <tr>
              <td>
                <span class="font-weight-medium text-monospace">${escapeHtml(branch.displayName)}</span>
                ${currentBadge}
              </td>
              <td>${typeBadge}</td>
              <td class="text-right">${actionBtn}</td>
            </tr>
          `;
        }).join('');
      }
    }

    // Render Tags (Releases)
    const tagsBody = document.getElementById('git-tags-body');
    if (tagsBody) {
      const tags = await adminFetch('/api/admin/git/tags');
      if (!tags || tags.length === 0) {
        tagsBody.innerHTML = '<tr><td colspan="3" class="text-center">Keine veröffentlichten Versionen (Tags) gefunden.</td></tr>';
      } else {
        tagsBody.innerHTML = tags.map(tag => {
          const isActive = status.activeCommit.startsWith(tag.shortHash);
          const currentBadge = isActive
            ? '<span class="badge badge-success" style="margin-left: 8px;">Aktuell</span>'
            : '';

          const actionBtn = isActive
            ? '<button class="btn btn-secondary btn-sm" disabled>Aktiv</button>'
            : `<button class="btn btn-primary btn-sm" data-action="revert-commit" data-hash="${escapeHtml(tag.hash)}" data-label="${escapeHtml(tag.name)}">Wechseln</button>`;

          return `
            <tr>
              <td>
                <span class="font-weight-medium text-monospace" style="color: var(--accent-indigo); font-weight: 600;">${escapeHtml(tag.name)}</span>
                ${currentBadge}
                <div class="text-muted" style="font-size: 0.72rem; margin-top: 4px;">Commit: ${escapeHtml(tag.shortHash)}</div>
              </td>
              <td style="max-width: 200px; word-break: break-word;">
                <div style="font-weight: 500;">${escapeHtml(tag.message)}</div>
                <div class="text-muted" style="font-size: 0.72rem; margin-top: 4px;">${escapeHtml(tag.date)} von ${escapeHtml(tag.author)}</div>
              </td>
              <td class="text-right">${actionBtn}</td>
            </tr>
          `;
        }).join('');
      }
    }

    // Render Commits Log
    const commitsBody = document.getElementById('git-commits-body');
    if (commitsBody) {
      const commits = await adminFetch('/api/admin/git/commits');
      if (!commits || commits.length === 0) {
        commitsBody.innerHTML = '<tr><td colspan="3" class="text-center">Keine Commits vorhanden.</td></tr>';
      } else {
        commitsBody.innerHTML = commits.map(commit => {
          return `
            <tr>
              <td>
                <div class="text-monospace" style="font-weight: 600; color: var(--accent-blue);">${escapeHtml(commit.shortHash)}</div>
                <div class="text-muted" style="font-size: 0.75rem; margin-top: 4px;">${escapeHtml(commit.date)} von ${escapeHtml(commit.author)}</div>
              </td>
              <td style="max-width: 220px; word-break: break-word;">${escapeHtml(commit.message)}</td>
              <td class="text-right">
                <button class="btn btn-secondary btn-sm" data-action="revert-commit" data-hash="${escapeHtml(commit.hash)}" data-label="${escapeHtml(commit.shortHash)}">
                  <i data-lucide="history" class="btn-icon-sz"></i> Wechseln
                </button>
              </td>
            </tr>
          `;
        }).join('');
      }
    }

    // Create Lucide Icons for dynamic content
    lucide.createIcons();

  } catch (err) {
    console.error('Error fetching git info:', err);
  }
}

async function switchBranch(branchName, force = false) {
  const confirmMsg = force
    ? `Achtung: Du hast ungespeicherte Änderungen! Möchtest du den Wechsel zum Branch <strong>${escapeHtml(branchName)}</strong> wirklich ERZWINGEN? Lokale Änderungen gehen verloren.`
    : `Möchtest du wirklich zum Branch <strong>${escapeHtml(branchName)}</strong> wechseln?`;

  showConfirmModal(confirmMsg, async () => {
    try {
      const res = await adminFetch('/api/admin/git/checkout', {
        method: 'POST',
        body: JSON.stringify({ target: branchName, force })
      });
      alert(res.message || 'Branch erfolgreich gewechselt.');
      fetchData();
    } catch (err) {
      if (err.message.includes('ungespeicherte') || err.message.includes('uncommitted') || err.message.includes('Arbeitsverzeichnis nicht sauber') || err.message.includes('Dirty')) {
        setTimeout(() => {
          showConfirmModal(`Wechsel fehlgeschlagen wegen ungespeicherter Änderungen.<br/><br/>Möchtest du den Wechsel zum Branch <strong>${escapeHtml(branchName)}</strong> erzwingen? (Achtung: Lokale Änderungen werden überschrieben!)`, () => {
            switchBranch(branchName, true);
          });
        }, 300);
      } else {
        alert('Fehler beim Branch-Wechsel: ' + err.message);
      }
    }
  });
}

async function revertToCommit(commitHash, shortHash, force = false) {
  const safeLabel = escapeHtml(shortHash);
  const confirmMsg = force
    ? `Achtung: Du hast ungespeicherte Änderungen! Möchtest du das Zurücksetzen auf Version <strong>${safeLabel}</strong> wirklich ERZWINGEN? Lokale Änderungen gehen verloren.`
    : `Möchtest du wirklich auf die Version <strong>${safeLabel}</strong> zurücksetzen? (Detached HEAD)`;

  showConfirmModal(confirmMsg, async () => {
    try {
      const res = await adminFetch('/api/admin/git/checkout', {
        method: 'POST',
        body: JSON.stringify({ target: commitHash, force })
      });
      alert(res.message || 'Erfolgreich auf Version zurückgesetzt.');
      fetchData();
    } catch (err) {
      if (err.message.includes('ungespeicherte') || err.message.includes('uncommitted') || err.message.includes('Arbeitsverzeichnis nicht sauber') || err.message.includes('Dirty')) {
        setTimeout(() => {
          showConfirmModal(`Zurücksetzen fehlgeschlagen wegen ungespeicherter Änderungen.<br/><br/>Möchtest du das Zurücksetzen auf Version <strong>${safeLabel}</strong> erzwingen? (Achtung: Lokale Änderungen werden überschrieben!)`, () => {
            revertToCommit(commitHash, shortHash, true);
          });
        }, 300);
      } else {
        alert('Fehler beim Zurücksetzen: ' + err.message);
      }
    }
  });
}

async function controlSystem(action) {
  const isRestart = action === 'restart';
  const confirmMsg = isRestart
    ? 'Möchtest du den Server wirklich neu starten? Das lädt alle Backend- und Frontend-Dienste neu.'
    : 'Möchtest du den Server wirklich stoppen? Die Anwendung ist danach offline, bis sie manuell neu gestartet wird.';

  showConfirmModal(confirmMsg, async () => {
    try {
      // Use standard fetch call since adminFetch might trigger alerts on connection loss
      const response = await fetch(`/api/admin/system/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${adminToken}`
        }
      });
      
      const result = await response.json();
      
      if (response.ok) {
        // Show an overlay warning that the server is shutting down
        document.body.innerHTML = `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; background: #0b0f19; color: #f3f4f6; font-family: 'Outfit', sans-serif; text-align: center; padding: 24px;">
            <div style="margin-bottom: 24px; font-size: 3rem;">
              ${isRestart ? '🔄' : '🛑'}
            </div>
            <h1 style="font-size: 2rem; margin-bottom: 16px; font-weight: 700;">${isRestart ? 'System startet neu...' : 'System heruntergefahren'}</h1>
            <p style="color: #9ca3af; max-width: 480px; font-size: 1rem; line-height: 1.5;">
              ${isRestart 
                ? 'Das System wird neu gestartet. Bitte warte ca. 10 Sekunden und lade die Seite dann neu.' 
                : 'Das System wurde erfolgreich gestoppt. Das Browser-Fenster kann jetzt geschlossen werden.'}
            </p>
            ${isRestart ? '<button onclick="location.reload()" class="btn btn-primary" style="margin-top: 24px; padding: 8px 20px;">Seite neu laden</button>' : ''}
          </div>
        `;
      } else {
        alert(result.error || 'Fehler beim Steuern des Systems.');
      }
    } catch (err) {
      // For restart, network error is expected because the server immediately terminates
      if (isRestart) {
        document.body.innerHTML = `
          <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; background: #0b0f19; color: #f3f4f6; font-family: 'Outfit', sans-serif; text-align: center; padding: 24px;">
            <div style="margin-bottom: 24px; font-size: 3rem;">🔄</div>
            <h1 style="font-size: 2rem; margin-bottom: 16px; font-weight: 700;">System startet neu...</h1>
            <p style="color: #9ca3af; max-width: 480px; font-size: 1rem; line-height: 1.5;">
              Das System wird neu gestartet. Bitte warte ca. 10 Sekunden und lade die Seite dann neu.
            </p>
            <button onclick="location.reload()" class="btn btn-primary" style="margin-top: 24px; padding: 8px 20px;">Seite neu laden</button>
          </div>
        `;
      } else {
        alert('Verbindungsfehler: ' + err.message);
      }
    }
  });

  // Customize confirm submit button
  const submitBtn = document.getElementById('confirmSubmitBtn');
  if (submitBtn) {
    submitBtn.textContent = isRestart ? 'Ja, neu starten' : 'Ja, stoppen';
    submitBtn.className = isRestart ? 'btn btn-primary' : 'btn btn-danger';
  }
}

