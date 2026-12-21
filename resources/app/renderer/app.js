'use strict';

let state = null;
let logs = [];
let dumps = [];
let logFilter = 'all';
let logQuery = '';
let siteQuery = '';
let siteOnly = true;
let errorsOnly = false;
let busy = {};

const FEATURES = { ssl: true, database: true, newProject: true };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(message, kind) {
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = message;
  $('toastRoot').appendChild(el);
  setTimeout(() => { el.classList.add('out'); }, 4200);
  setTimeout(() => el.remove(), 4500);
}

let modalCloseTimer = null;
function openModal(html) {
  if (modalCloseTimer) { clearTimeout(modalCloseTimer); modalCloseTimer = null; }
  const root = $('modalRoot');
  const box = $('modalBox');
  root.classList.remove('closing');
  box.innerHTML = html;
  const head = box.querySelector('h3');
  if (head && !head.querySelector('.modal-x')) {
    const btn = document.createElement('button');
    btn.className = 'modal-x';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Close');
    btn.textContent = '\u00d7';
    btn.onclick = () => closeModal();
    head.appendChild(btn);
  }
  root.classList.remove('hidden');
}
function closeModal() {
  const root = $('modalRoot');
  if (root.classList.contains('hidden')) return;
  root.classList.add('closing');
  if (api && api.migrateStopTempDb) api.migrateStopTempDb().catch(() => {});
  if (modalCloseTimer) clearTimeout(modalCloseTimer);
  modalCloseTimer = setTimeout(() => {
    root.classList.add('hidden');
    root.classList.remove('closing');
    $('modalBox').innerHTML = '';
    modalCloseTimer = null;
  }, 145);
}

function bindStaticHandlers() {
  $('winMin').onclick = () => api.minimize();
  $('winMax').onclick = () => api.maximize();
  $('winClose').onclick = () => api.close();
  $('modalBackdrop').onclick = () => closeModal();
  $('modalBox').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modalRoot').classList.contains('hidden')) closeModal();
  });
  renderBulkButton();
  $('newSite').onclick = () => newSiteModal();
  const migBtn = $('migrateBtn');
  if (migBtn) migBtn.onclick = () => migrateModal();
  $('emptyNew').onclick = () => newSiteModal();
  $('managePhp').onclick = () => phpModal();
  $('clearLogs').onclick = async () => {
    if (logFilter === 'dumps') { await api.dumpsClear(); dumps = []; renderLogs(); return; }
    await api.clearLogs(); logs = []; renderLogs();
  };
  $('expandLogs').onclick = () => {
    const logsEl = document.querySelector('.logs');
    const siteView = $('siteView');
    const btn = $('expandLogs');
    const on = logsEl.classList.toggle('expanded');
    if (siteView) siteView.classList.toggle('logs-expanded', on);
    if (btn) {
      btn.classList.toggle('active', on);
      btn.title = on ? 'Restore view' : 'Expand logs';
    }
  };
  $('openSite').onclick = () => doOpen('site');
  $('openFolder').onclick = () => doOpen('folder');
  const vscodeBtn = $('openVscode');
  if (vscodeBtn) vscodeBtn.onclick = async () => {
    if (!state || !state.activeSite) return;
    const r = await api.openVscode(state.activeSite.id);
    if (!r.ok) toast(r.message || 'Could not open VS Code', 'err');
  };
  const termBtn = $('openTerminal');
  if (termBtn) termBtn.onclick = async () => {
    if (!state || !state.activeSite) return;
    const r = await api.openTerminal(state.activeSite.id);
    if (!r.ok) toast(r.message || 'Could not open terminal', 'err');
  };
  $('openDb').onclick = () => doOpen('db');
  const shareBtn = $('shareSite');
  if (shareBtn) shareBtn.onclick = () => shareSiteAction();
  $('moreBtn').onclick = () => moreMenu();
  $('editSite').onclick = () => editSiteModal();
  $('openConfig').onclick = async () => {
    const site = state.activeSite;
    if (!site) return;
    const r = await api.openConfig(site.id);
    if (!r.ok) toast(r.message, 'err');
    else toast('Opened ' + r.path, 'ok');
  };

  document.querySelectorAll('#logTabs .tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('#logTabs .tab').forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      logFilter = t.dataset.src;
      renderLogs();
    };
  });
  const logSearch = $('logSearch');
  if (logSearch) logSearch.oninput = () => {
    logQuery = logSearch.value.trim().toLowerCase();
    renderLogs();
  };
  const siteSearch = $('siteSearch');
  if (siteSearch) siteSearch.oninput = () => {
    siteQuery = siteSearch.value.trim().toLowerCase();
    renderSites();
  };
  const logRowsEl = $('logRows');
  if (logRowsEl) logRowsEl.addEventListener('click', (e) => {
    if (window.getSelection && window.getSelection().toString()) return;
    const row = e.target.closest('.log-row');
    if (row) row.classList.toggle('open');
  });
  document.querySelectorAll('[data-ext-url]').forEach((btn) => {
    btn.onclick = () => api.openExternal(btn.dataset.extUrl);
  });
  const siteToggle = $('siteOnly');
  if (siteToggle) {
    siteToggle.classList.toggle('active', siteOnly);
    siteToggle.textContent = siteOnly ? 'This site' : 'All sites';
    siteToggle.onclick = () => {
      siteOnly = !siteOnly;
      siteToggle.classList.toggle('active', siteOnly);
      siteToggle.textContent = siteOnly ? 'This site' : 'All sites';
      renderLogs();
    };
  }
  const errToggle = $('errorsOnly');
  if (errToggle) errToggle.onclick = () => {
    errorsOnly = !errorsOnly;
    errToggle.classList.toggle('active', errorsOnly);
    renderLogs();
  };
}

async function init() {
  api.onState((s) => {
    const first = !state;
    state = s;
    render();
    if (first) window.__larasamReady = true;
  });
  api.onLog((entry) => { logs.push(entry); if (logs.length > 900) logs.shift(); appendLog(entry); });
  api.onDump((entry) => { dumps.push(entry); if (dumps.length > 200) dumps.shift(); if (logFilter === 'dumps') renderLogs(); });
  api.onProgress((p) => updateProgress(p));
  bindStaticHandlers();
  state = await api.getState();
  logs = await api.getLogs();
  dumps = await api.dumpsGet();
  render();
  if (!state.settings.setupDone && !state.catalog.some((c) => c.installed) && !state.php.installed.length) setTimeout(() => setupModal(), 400);
}

/* ------------------------------- render ------------------------------- */

function render() {
  renderBulkButton();
  const webTab = document.querySelector('.tab[data-src="nginx"]');
  if (webTab) webTab.textContent = state.settings.webServer === 'apache' ? 'Apache' : 'Nginx';
  const livePill = $('livePill');
  if (livePill) {
    const anyRunning = (state.services || []).some((s) => s.running);
    livePill.classList.toggle('idle', !anyRunning);
    livePill.innerHTML = '<span class="live-dot"></span>' + (anyRunning ? 'Live' : 'Idle');
  }
  renderServices();
  renderSites();
  renderPhp();
  renderSiteView();
  renderLogs();
  $('tb-site').textContent = state.activeSite ? state.activeSite.domain : 'no site';
}

function renderServices() {
  const list = state.services || [];
  $('serviceList').innerHTML = list.map((s) => {
    const sub = s.state === 'partial'
      ? 'partial download, re-install'
      : s.installed
        ? (s.id === 'php' ? (s.version || '') + ' · fastcgi' : s.version + ' · port ' + s.port)
        : 'not installed';
    return `
      <div class="service ${s.running ? 'running' : 'off'}" data-id="${s.id}">
        <span class="dot"></span>
        <div class="service-main">
          <div class="service-name">${esc(s.name)}</div>
          <div class="service-sub">${esc(sub)}</div>
        </div>
        ${s.id === 'nginx' ? `<select class="ws-select" data-webserver title="Which web server LaraSam runs">
          <option value="nginx" ${s.server === 'apache' ? '' : 'selected'}>Nginx</option>
          <option value="apache" ${s.server === 'apache' ? 'selected' : ''}>Apache</option>
        </select>` : ''}
        ${s.id === 'mailpit' && !s.installed ? `<button class="svc-mini" data-install-mailpit="1" title="Download Mailpit (~15 MB)">Install</button>` : ''}
        ${s.id === 'mailpit' && s.installed ? `<button class="svc-mini" data-mailpit-env="1" title="Copy Laravel MAIL_* .env lines">.env</button>${s.running ? `<button class="svc-mini" data-mailpit-open="1" title="Open Mailpit Web Inbox">Inbox</button>` : ''}` : ''}
        <button class="toggle ${s.running ? 'on' : ''} ${busy[s.id] ? 'busy' : ''}"
          data-toggle="${s.id}" ${s.installed ? '' : 'disabled'} title="${s.running ? 'Stop' : 'Start'} ${esc(s.name)}"></button>
      </div>`;
  }).join('');

  const wsSelect = document.querySelector('[data-webserver]');
  if (wsSelect) wsSelect.onchange = async () => {
    const wanted = wsSelect.value;
    wsSelect.disabled = true;
    const row = state.services.find((x) => x.id === 'nginx') || {};
    const targetInstalled = wanted === row.server ? !!row.installed : !!row.otherInstalled;
    if (!targetInstalled) {
      toast('Installing ' + (wanted === 'apache' ? 'Apache' : 'Nginx') + ', this takes a moment...', 'ok');
      const inst = await api.installRuntime(wanted);
      if (!inst || !inst.ok) {
        toast((inst && inst.message) || 'Install failed', 'err');
        render();
        return;
      }
    }
    const res = await api.setWebServer(wanted);
    if (!res.ok) toast(res.message || 'Could not switch web server', 'err');
    else toast((wanted === 'apache' ? 'Apache' : 'Nginx') + ' is now the web server' + (res.restarted ? ' (restarted)' : ''), 'ok');
    render();
  };

  const mpInstall = document.querySelector('[data-install-mailpit]');
  if (mpInstall) mpInstall.onclick = async (e) => {
    e.stopPropagation();
    mpInstall.disabled = true;
    mpInstall.textContent = '...';
    toast('Downloading Mailpit (~15 MB)...', 'ok');
    const r = await api.installRuntime('mailpit');
    if (r && r.ok) toast('Mailpit installed! Toggle it on to catch local emails.', 'ok');
    else toast((r && r.message) || 'Mailpit install failed', 'err');
    state = await api.getState();
    render();
  };
  const mpOpen = document.querySelector('[data-mailpit-open]');
  if (mpOpen) mpOpen.onclick = async (e) => {
    e.stopPropagation();
    const r = await api.mailpitOpen();
    if (!r.ok) toast(r.message, 'err');
  };
  const mpEnv = document.querySelector('[data-mailpit-env]');
  if (mpEnv) mpEnv.onclick = async (e) => {
    e.stopPropagation();
    await api.mailpitCopyEnv();
    toast('Copied Laravel MAIL_* settings (127.0.0.1:' + ((state.mailpit && state.mailpit.smtpPort) || 1025) + ')', 'ok');
  };

  document.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggle;
      if (busy[id]) return;
      const svc = state.services.find((x) => x.id === id);
      busy[id] = true;
      renderServices();
      const res = svc.running ? await api.stopService(id) : await api.startService(id);
      busy[id] = false;
      if (!res.ok) {
        if (res.portOwner) showPortOwner(svc, res.portOwner, res.message);
        else toast(svc.name + ': ' + (res.message || 'failed'), 'err');
      }
      render();
    };
  });
}

function showPortOwner(svc, owner, message) {
  const label = (owner.name || 'A process') + ' (PID ' + owner.pid + ')';
  openModal(`
    <h3>Port ${esc(owner.port)} is taken</h3>
    <div class="modal-body">
      <div class="notice">${esc(message || label + ' is using port ' + owner.port)}</div>
      ${owner.exe ? `<div class="hint">Program: ${esc(owner.exe)}</div>` : ''}
      <div class="hint">LaraSam did not start that process, so it will not stop it on its own. Stop it, then press Start again. If it is a copy of ${esc(svc.name)} you started by hand, stopping it is safe: LaraSam starts its own with the right configuration.</div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Leave it</button>
      <button class="btn primary" id="portKill">Stop ${esc(owner.name || 'the process')} (PID ${esc(String(owner.pid))})</button>
    </div>`);
  const kill = $('portKill');
  if (kill) kill.onclick = async () => {
    kill.disabled = true;
    kill.textContent = 'Stopping...';
    const r = await api.stopPort(svc.id);
    closeModal();
    toast(r.message, r.ok ? 'ok' : 'err');
    render();
  };
}

async function startAll() {
  if (!state) return;
  await bulk('start');
}

let bulkBusy = false;

function bulkState() {
  const list = (state.services || []).filter((s) => s.installed);
  const running = list.filter((s) => s.running).length;
  return { allRunning: list.length > 0 && running === list.length, running, total: list.length };
}

function renderBulkButton() {
  const btn = $('startAll');
  if (!btn || !state) return;
  const { allRunning } = bulkState();
  btn.innerHTML = allRunning
    ? '<span class="play">&#9632;</span> Stop all'
    : '<span class="play">&#9654;</span> Start all';
  btn.disabled = bulkBusy;
  btn.title = allRunning ? 'Stop every running service' : 'Start every installed service';
  btn.onclick = () => bulk(allRunning ? 'stop' : 'start');
}

async function bulk(mode) {
  if (bulkBusy || !state) return;
  bulkBusy = true;
  renderBulkButton();
  let res;
  if (mode === 'stop') res = await api.stopAll();
  else res = await api.startAll();
  bulkBusy = false;
  const failed = Object.keys(res || {}).filter((k) => res[k] && res[k].ok === false && !res[k].skipped);
  if (failed.length) toast('Could not ' + mode + ': ' + failed.join(', '), 'err');
  else toast(mode === 'stop' ? 'All services stopped' : 'All services started', 'ok');
  state = await api.getState();
  render();
}

function renderSites() {
  const sites = state.sites || [];
  $('siteCount').textContent = sites.length;
  const search = $('siteSearch');
  if (search) search.classList.toggle('hidden', sites.length <= 5 && !siteQuery);
  if (!sites.length) {
    $('siteList').innerHTML = `<div class="hint" style="padding:6px 10px">No sites yet</div>`;
    return;
  }
  const filtered = siteQuery
    ? sites.filter((s) => (s.domain + ' ' + s.name + ' ' + s.framework).toLowerCase().includes(siteQuery))
    : sites;
  if (!filtered.length) {
    $('siteList').innerHTML = `<div class="hint" style="padding:6px 10px">No matching sites</div>`;
    return;
  }
  $('siteList').innerHTML = filtered.map((s) => `
    <div class="site-row ${s.id === state.activeSiteId ? 'active' : ''}" data-site="${s.id}">
      <div class="site-row-main">
        <div class="site-name">${esc(s.domain)}</div>
        <div class="site-sub">PHP ${esc(s.php)} · ${esc(s.framework)}${s.system ? ' · <span class="sys-badge">system</span>' : ''}</div>
      </div>
      <span class="chev">&#8250;</span>
    </div>`).join('');
  document.querySelectorAll('[data-site]').forEach((row) => {
    row.onclick = async () => { await api.selectSite(row.dataset.site); };
  });
}

function renderPhp() {
  const installed = (state.php && state.php.installed) || [];
  const available = (state.php && state.php.available) || [];
  const activePhp = state.activeSite ? state.activeSite.php : null;
  const chips = available.map((v) => {
    const on = installed.includes(v.minor);
    const cur = on && activePhp === v.minor;
    const tip = cur
      ? 'Active for ' + state.activeSite.domain + ' (PHP ' + v.version + ')'
      : on
        ? 'Switch site to PHP ' + v.version
        : 'Install PHP ' + v.version;
    return `<button class="php-chip ${on ? 'installed' : ''} ${cur ? 'active' : ''}" data-php="${v.minor}" title="${esc(tip)}">${v.minor}</button>`;
  }).join('');
  $('phpChips').innerHTML = chips + `<button class="php-chip add" id="addPhp">+ Add</button>`;
  const add = $('addPhp');
  if (add) add.onclick = () => phpModal();
  document.querySelectorAll('[data-php]').forEach((chip) => {
    chip.onclick = async () => {
      const site = state.activeSite;
      const minor = chip.dataset.php;
      if (!installed.includes(minor)) { phpModal(); return; }
      if (!site || site.php === minor) return;
      const r = await api.updateSite({ id: site.id, changes: { php: minor } });
      if (r.ok) toast(site.domain + ' now runs PHP ' + minor, 'ok');
      else toast(r.message, 'err');
    };
  });
}

function sslLabel(site) {
  if (!site.ssl) return 'Not enabled';
  return (state.ssl && state.ssl.trusted) ? 'Local certificate · trusted' : 'Local certificate · not trusted yet';
}

function sslButtons(site) {
  if (!site.ssl) return '<button class="mini-btn" id="sslEnable">Enable HTTPS</button>';
  const st = state.ssl || {};
  const bits = [];
  if (!st.trusted) bits.push('<button class="mini-btn" id="sslTrust">Trust certificate</button>');
  bits.push('<button class="mini-btn ghost" id="sslDisable">Turn off</button>');
  return bits.join('');
}

let lastRenderedSiteId = null;

function renderSiteView() {
  const site = state.activeSite;
  if (!site) {
    $('emptyState').classList.remove('hidden');
    $('siteView').classList.add('hidden');
    lastRenderedSiteId = null;
    return;
  }
  $('emptyState').classList.add('hidden');
  const sv = $('siteView');
  sv.classList.remove('hidden');
  if (lastRenderedSiteId && lastRenderedSiteId !== site.id) {
    sv.classList.remove('anim-switch');
    void sv.offsetWidth;
    sv.classList.add('anim-switch');
  }
  lastRenderedSiteId = site.id;

  $('siteName').textContent = site.domain;
  const phpVersion = (state.php.available.find((p) => p.minor === site.php) || {}).version || site.php;
  $('siteMeta').innerHTML = [
    'PHP ' + esc(phpVersion),
    esc(site.framework),
    (site.ssl ? 'https://' : 'http://') + esc(site.domain),
    site.ssl ? 'Local SSL' : 'No SSL yet',
  ].join('<span class="sep">·</span>');

  const pin = state.activeSitePin;
  const isPinnedMatch = !!(pin && pin.pinned && pin.minor === site.php);
  const pinUi = site.system ? '' : isPinnedMatch
    ? `<span class="hint" style="color:#4ade80;margin-left:6px">pinned in ${esc(pin.source)}</span>`
    : `<button class="mini-btn ghost" id="pinPhpBtn" style="margin-left:6px" title="Write .php-version in project root so teammates get PHP ${esc(site.php)} automatically">Pin .php-version</button>`;

  $('siteDetails').innerHTML = `
    <div class="detail full"><div class="lbl">Folder</div><div class="val">${esc(site.folder)}</div></div>
    <div class="detail"><div class="lbl">Document root</div><div class="val">${esc(site.docroot === '.' ? '\\' : site.docroot + '\\')}</div></div>
    <div class="detail"><div class="lbl">Framework</div><div class="val plain">${esc(site.framework)}</div></div>
    <div class="detail"><div class="lbl">PHP version</div><div class="val">${esc(phpVersion)} · fastcgi${pinUi}</div></div>
    <div class="detail"><div class="lbl">Database</div><div class="val">${esc(site.database)}</div></div>
    <div class="detail full"><div class="lbl">SSL</div>
      <div class="ssl-row">
        <span class="val plain ${site.ssl && state.ssl.trusted ? 'ok' : ''}">${sslLabel(site)}</span>
        ${FEATURES.ssl ? sslButtons(site) : ''}
      </div>
    </div>`;

  const pinBtn = $('pinPhpBtn');
  if (pinBtn) pinBtn.onclick = async () => {
    const r = await api.pinPhp(site.id);
    if (r.ok) toast('Pinned PHP ' + r.minor + ' in ' + r.file, 'ok');
    else toast(r.message || 'Could not write .php-version', 'err');
  };

  const enable = $('sslEnable');
  if (enable) enable.onclick = async () => {
    enable.disabled = true;
    enable.textContent = 'Creating...';
    const r = await api.sslEnable(site.id);
    if (!r.ok) toast(r.message, 'err');
    else if (r.needsTrust) toast('Certificate created. Trust the LaraSam CA once so the browser stops warning.', 'ok');
    else toast('HTTPS is on for ' + site.domain, 'ok');
  };
  const trust = $('sslTrust');
  if (trust) trust.onclick = async () => {
    trust.disabled = true;
    await trustCaFlow();
    trust.disabled = false;
  };
  const disable = $('sslDisable');
  if (disable) disable.onclick = async () => {
    const r = await api.sslDisable(site.id);
    if (!r.ok) toast(r.message, 'err'); else toast('HTTPS is off for ' + site.domain, 'ok');
  };

  $('vhostBox').innerHTML = highlightVhost(state.vhost || '');
  const hostsOk = state.hostsApplied !== false;
  $('hostsLine').innerHTML = `hosts<span>127.0.0.1 ${esc(site.domain)}</span><span class="${hostsOk ? 'ok' : ''}">${hostsOk ? 'written' : 'not written'}</span>`;

  // Share button state
  const shareBtn = $('shareSite');
  const activeTunnel = (state.tunnels || {})[site.id];
  if (shareBtn) {
    shareBtn.classList.toggle('sharing', !!activeTunnel);
    shareBtn.innerHTML = activeTunnel
      ? '<span class="ico">&#9679;</span> Sharing'
      : '<span class="ico">&#8599;</span> Share';
    shareBtn.title = activeTunnel ? ('Live at ' + activeTunnel.url + ' (click to manage)') : 'Share this site online via Cloudflare Tunnel';
  }

  // Laravel Workers bar
  const wbar = $('workersBar');
  if (wbar) {
    if (site.system) {
      wbar.classList.add('hidden');
    } else {
      wbar.classList.remove('hidden');
      const sw = (state.workers || {})[site.id] || {};
      const items = [
        { kind: 'queue', label: 'Queue', tip: 'php artisan queue:work --tries=3' },
        { kind: 'schedule', label: 'Schedule', tip: 'php artisan schedule:work' },
        { kind: 'reverb', label: 'Reverb', tip: 'php artisan reverb:start' },
        { kind: 'vite', label: 'Vite', tip: 'npm run dev' },
      ];
      wbar.innerHTML = `<span class="workers-lbl">Workers</span>` + items.map((it) => {
        const on = !!(sw[it.kind] && sw[it.kind].running);
        return `<button class="worker-pill ${on ? 'on' : ''}" data-worker="${it.kind}" title="${esc(it.tip)}"><span class="wdot"></span>${it.label}</button>`;
      }).join('') + `
        <span class="workers-sep"></span>
        <span class="workers-lbl">Laravel</span>
        <button class="worker-pill" id="qaSyncEnv" title="Sync APP_URL, DB_*, MAIL_* (Mailpit), and REDIS_* in .env">Sync .env</button>
        <button class="worker-pill" id="qaEditEnv" title="View & edit this project's .env file">.env</button>
        <button class="worker-pill" data-artisan="clear-cache" title="php artisan optimize:clear">Clear Cache</button>
        <button class="worker-pill" data-artisan="migrate" title="php artisan migrate --force">Migrate</button>
        <button class="worker-pill" data-artisan="storage-link" title="php artisan storage:link">Storage Link</button>`;
      wbar.querySelectorAll('[data-worker]').forEach((b) => {
        b.onclick = async () => {
          const kind = b.dataset.worker;
          const on = !!(sw[kind] && sw[kind].running);
          b.disabled = true;
          const r = on
            ? await api.workerStop({ siteId: site.id, kind })
            : await api.workerStart({ siteId: site.id, kind });
          b.disabled = false;
          if (!r.ok) toast(r.message || 'Worker action failed', 'err');
        };
      });
      const syncBtn = $('qaSyncEnv');
      if (syncBtn) syncBtn.onclick = async () => {
        syncBtn.disabled = true;
        const r = await api.laravelSyncEnv(site.id);
        syncBtn.disabled = false;
        if (r.ok) toast('Synced .env (APP_URL, DB, Mailpit, Redis) — backup saved as .env.larasam.bak', 'ok');
        else toast(r.message || 'Could not sync .env', 'err');
      };
      const editBtn = $('qaEditEnv');
      if (editBtn) editBtn.onclick = () => envEditorModal(site);
      wbar.querySelectorAll('[data-artisan]').forEach((b) => {
        b.onclick = async () => {
          const orig = b.textContent;
          b.disabled = true;
          b.textContent = '...';
          const r = await api.laravelAction({ siteId: site.id, actionId: b.dataset.artisan });
          b.disabled = false;
          b.textContent = orig;
          if (r.ok) toast(r.label + ' completed', 'ok');
          else toast(r.message || 'Artisan command failed', 'err');
        };
      });
    }
  }
}

function highlightVhost(text) {
  return String(text || '').split('\n').map((line) => {
    if (/^\s*#/.test(line)) return '<span class="c">' + esc(line) + '</span>';
    const tag = line.match(/^(\s*)(<\/?[A-Za-z_][A-Za-z0-9_-]*)(.*)$/);
    if (tag) return esc(tag[1]) + '<span class="k">' + esc(tag[2]) + '</span><span class="v">' + esc(tag[3]) + '</span>';
    const kv = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_-]*)(\s+.*)$/);
    if (kv) return esc(kv[1]) + '<span class="k">' + esc(kv[2]) + '</span><span class="v">' + esc(kv[3]) + '</span>';
    return esc(line);
  }).join('\n');
}

/* -------------------------------- logs -------------------------------- */

function logMatches(entry) {
  if (logFilter !== 'all') {
    if (logFilter === 'nginx') {
      if (entry.source !== 'nginx' && entry.source !== 'apache') return false;
    } else if (entry.source !== logFilter) {
      return false;
    }
  }
  if (siteOnly) {
    const site = state && state.activeSite;
    if (site) {
      const domain = String(site.domain || '').toLowerCase();
      const esite = String(entry.site || '').toLowerCase();
      if (!esite || (esite !== domain && esite !== 'www.' + domain)) return false;
    }
  }
  if (errorsOnly && !(entry.level === 'error' || entry.level === 'warn' || entry.level === 'slow' || (entry.status && entry.status >= 400))) return false;
  if (logQuery) {
    const hay = [entry.source, entry.site, entry.method, entry.uri, entry.message, entry.status].filter(Boolean).join(' ').toLowerCase();
    if (!hay.includes(logQuery)) return false;
  }
  return true;
}

function logCounts() {
  let errors = 0;
  let slow = 0;
  const site = siteOnly && state && state.activeSite ? String(state.activeSite.domain || '').toLowerCase() : null;
  for (const e of logs) {
    if (site) {
      const es = String(e.site || '').toLowerCase();
      if (!es || (es !== site && es !== 'www.' + site)) continue;
    }
    if (e.level === 'error' || (e.status && e.status >= 500)) errors++;
    if (e.level === 'slow') slow++;
  }
  return { errors, slow };
}

function logRowHtml(entry) {
  const t = new Date(entry.ts);
  const time = isNaN(t.getTime()) ? '--:--:--' : t.toTimeString().slice(0, 8);
  const msg = entry.method ? `${entry.site ? entry.site + ' ' : ''}${entry.method} ${entry.uri || '/'}` : entry.message;
  const ms = entry.ms != null ? ` <span class="ms">— ${entry.ms} ms</span>` : '';
  const code = entry.status ? String(entry.status) : (entry.level === 'slow' ? 'slow' : entry.level === 'warn' ? 'warn' : entry.level === 'error' ? 'err' : '');
  const codeClass = entry.status ? 'c' + String(entry.status)[0] : '';
  return `<div class="log-row ${esc(entry.level || '')}">
    <span class="log-time">${time}</span>
    <span class="log-src">${esc(entry.source)}</span>
    <span class="log-msg">${esc(msg)}${ms}</span>
    <span class="log-code ${codeClass}">${esc(code)}</span>
  </div>`;
}

function renderLogs() {
  const box = $('logRows');
  if (logFilter === 'dumps') {
    const activeDomain = siteOnly && state && state.activeSite ? String(state.activeSite.domain || '').toLowerCase() : null;
    const filtered = dumps.filter((d) => {
      if (activeDomain && d.site && d.site.toLowerCase() !== activeDomain) return false;
      if (logQuery) {
        const txt = (d.label + ' ' + d.site + ' ' + d.file + ' ' + JSON.stringify(d.payload)).toLowerCase();
        if (!txt.includes(logQuery)) return false;
      }
      return true;
    }).slice(-100);
    if (!filtered.length) {
      box.innerHTML = `<div class="log-empty">No dumps yet (listening on <code>http://127.0.0.1:23517</code> — compatible with Ray &amp; <code>ldump()</code>). <button class="mini-btn" id="copyDumpHelper" style="margin-left:8px">Copy PHP helper</button></div>`;
      const ch = $('copyDumpHelper');
      if (ch) ch.onclick = async () => {
        const h = await api.dumpsHelper();
        await api.copyText(h.snippet);
        toast('Copied ldump() PHP helper to clipboard', 'ok');
      };
      return;
    }
    box.innerHTML = `<div style="padding:6px 12px 0;display:flex;justify-content:flex-end"><button class="mini-btn" id="copyDumpHelper">Copy PHP helper</button></div>` +
      filtered.map((d) => {
        const t = new Date(d.ts);
        const time = isNaN(t.getTime()) ? '--:--:--' : t.toTimeString().slice(0, 8);
        const body = typeof d.payload === 'string' ? d.payload : JSON.stringify(d.payload, null, 2);
        return `<div class="dump-card">
          <div class="dump-head">
            <span>${time}</span>
            <span class="dump-lbl">${esc(d.label)}</span>
            ${d.site ? `<span>${esc(d.site)}</span>` : ''}
            ${d.file ? `<span>${esc(d.file)}${d.line ? ':' + d.line : ''}</span>` : ''}
          </div>
          <pre class="dump-body">${esc(body)}</pre>
        </div>`;
      }).join('');
    const ch = $('copyDumpHelper');
    if (ch) ch.onclick = async () => {
      const h = await api.dumpsHelper();
      await api.copyText(h.snippet);
      toast('Copied ldump() PHP helper to clipboard', 'ok');
    };
    box.scrollTop = box.scrollHeight;
    return;
  }
  const rows = logs.filter(logMatches).slice(-300);
  const counts = logCounts();
  const badge = $('logBadge');
  if (badge) {
    const bits = [];
    if (counts.errors) bits.push(counts.errors + ' errors');
    if (counts.slow) bits.push(counts.slow + ' slow');
    badge.textContent = bits.join(' · ');
    badge.classList.toggle('hidden', !bits.length);
  }
  if (!rows.length) {
    const siteLabel = siteOnly && state && state.activeSite ? (' for ' + state.activeSite.domain) : '';
    box.innerHTML = `<div class="log-empty">No log lines yet${esc(siteLabel)}. Open the site or switch to "All sites" for global MySQL/Redis logs.</div>`;
    return;
  }
  box.innerHTML = rows.map(logRowHtml).join('');
  box.scrollTop = box.scrollHeight;
}

function appendLog(entry) {
  if (!logMatches(entry)) return;
  const box = $('logRows');
  const empty = box.querySelector('.log-empty');
  if (empty) box.innerHTML = '';
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.insertAdjacentHTML('beforeend', logRowHtml(entry));
  if (box.lastElementChild) box.lastElementChild.classList.add('live-new');
  while (box.children.length > 300) box.removeChild(box.firstChild);
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

/* ------------------------------- actions ------------------------------ */


async function trustCaFlow() {
  const r = await api.sslTrust();
  if (r.ok) {
    toast('LaraSam certificate authority trusted by Windows', 'ok');
    return;
  }
  const certPath = r.certPath || (state.ssl && state.ssl.caFile) || '';
  openModal(`
    <h3>Windows would not add the certificate</h3>
    <div class="modal-body">
      <div class="notice">${esc(r.message || 'Windows did not say why.')}</div>
      <div class="field"><label>Certificate file</label>
        <input type="text" readonly value="${esc(certPath)}" />
      </div>
      <div class="hint">Install it by hand once, then reload the site:</div>
      <ol class="steps">
        <li>Double-click the certificate file above and choose <b>Install Certificate</b>.</li>
        <li>Choose <b>Local Machine</b>, then Next.</li>
        <li>Choose <b>Place all certificates in the following store</b>, click Browse, pick <b>Trusted Root Certification Authorities</b>.</li>
        <li>Next, Finish, and answer Yes to the Windows warning.</li>
      </ol>
      <div class="field"><label>Or run this in a Command Prompt started as administrator</label>
        <input type="text" readonly id="caCmd" value="${esc(r.command || '')}" />
      </div>
      <div class="hint">After either route, press Trust certificate again: the app reads the Windows store to confirm.</div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Close</button>
      <button class="btn primary" id="caCopy">Copy command</button>
    </div>`);
  const copy = $('caCopy');
  if (copy) copy.onclick = async () => {
    await api.copyText(r.command || certPath);
    toast('Copied', 'ok');
  };
}

async function openDatabase(startDb) {
  const dbs = await api.dbDatabases();
  if (!dbs.ok) { toast(dbs.message, 'err'); return; }
  const creds = await api.dbCredentials(state.activeSite ? state.activeSite.id : null);
  const list = dbs.databases || [];
  const current = startDb && list.includes(startDb) ? startDb : (list[0] || '');
  openModal(`
    <h3>Database</h3>
    <div class="db-creds">
      <span class="db-cred-text">${esc(creds.user)}@${esc(creds.host)}:${esc(creds.port)} · no password</span>
      <span class="spacer"></span>
      ${state.activeSite && !list.includes(state.activeSite.database) ? `<button class="mini-btn" id="dbCreate">Create ${esc(state.activeSite.database)}</button>` : ''}
      <button class="mini-btn" id="dbImportSql" title="Import a .sql dump into the selected database">Import .sql</button>
      <button class="mini-btn" id="dbExportSql" title="Export the selected database to a .sql file">Export .sql</button>
      <button class="mini-btn" id="dbSnapshots" title="Save & restore database snapshots (Time Machine)">Snapshots</button>
      <button class="mini-btn" id="dbPma">phpMyAdmin</button>
      <button class="mini-btn" id="dbCopyEnv">Copy .env</button>
    </div>
    <div class="modal-body db-body">
      <div class="db-layout">
        <aside class="db-side">
          <div class="db-label">Databases</div>
          <div id="dbList">${list.map((d) => `<button class="db-item ${(dbs.system || []).includes(d) ? 'system' : ''} ${d === current ? 'active' : ''}" data-db="${esc(d)}">${esc(d)}</button>`).join('') || '<div class="hint">No databases yet</div>'}</div>
          <div class="db-label" style="margin-top:10px">Tables</div>
          <div id="dbTables"><div class="hint">Pick a database</div></div>
        </aside>
        <section class="db-main">
          <div class="db-toolbar"><span id="dbBreadcrumb">${esc(current || 'no database')}</span><span class="spacer"></span>
            <button class="mini-btn" id="dbPrev" disabled>Prev</button>
            <button class="mini-btn" id="dbNext" disabled>Next 100</button></div>
          <div class="db-grid" id="dbGrid"><div class="log-empty">Pick a table</div></div>
          <div class="db-query">
            <textarea id="dbSql" spellcheck="false" placeholder="SELECT * FROM users LIMIT 20;"></textarea>
            <button class="btn primary" id="dbRun">Run</button>
          </div>
          <div class="db-status" id="dbStatus"></div>
        </section>
      </div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);

  let activeDb = current;
  let activeTable = null;
  let offset = 0;

  const loadTables = async () => {
    const r = await api.dbTables(activeDb);
    const box = $('dbTables');
    if (!r.ok) { box.innerHTML = `<div class="hint">${esc(r.message)}</div>`; return; }
    box.innerHTML = r.tables.length
      ? r.tables.map((t) => `<button class="db-item" data-table="${esc(t)}">${esc(t)}</button>`).join('')
      : '<div class="hint">No tables</div>';
    box.querySelectorAll('[data-table]').forEach((b) => {
      b.onclick = () => {
        box.querySelectorAll('.db-item').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        activeTable = b.dataset.table;
        offset = 0;
        loadRows();
      };
    });
  };

  const renderGrid = (res, label) => {
    const grid = $('dbGrid');
    if (!res.ok) { grid.innerHTML = `<div class="log-empty">${esc(res.message)}</div>`; $('dbStatus').textContent = ''; return; }
    if (!res.columns.length) { grid.innerHTML = '<div class="log-empty">No rows</div>'; }
    else {
      grid.innerHTML = '<table class="db-table"><thead><tr>' + res.columns.map((c) => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>' +
        res.rows.map((row) => '<tr>' + row.map((cell) => `<td>${cell === 'NULL' ? '<span class="null">NULL</span>' : esc(cell)}</td>`).join('') + '</tr>').join('') +
        '</tbody></table>';
    }
    $('dbStatus').textContent = `${res.rows.length} row(s)${res.ms != null ? ' · ' + res.ms + ' ms' : ''}${label ? ' · ' + label : ''}`;
  };

  const loadRows = async () => {
    if (!activeTable) return;
    $('dbBreadcrumb').textContent = activeDb + ' / ' + activeTable;
    const res = await api.dbRows({ database: activeDb, table: activeTable, limit: 100, offset });
    renderGrid(res);
    $('dbPrev').disabled = offset === 0;
    $('dbNext').disabled = res.rows ? res.rows.length < 100 : true;
  };

  document.querySelectorAll('[data-db]').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('[data-db]').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      activeDb = b.dataset.db;
      activeTable = null;
      offset = 0;
      $('dbBreadcrumb').textContent = activeDb;
      $('dbGrid').innerHTML = '<div class="log-empty">Pick a table</div>';
      loadTables();
    };
  });

  $('dbPrev').onclick = () => { offset = Math.max(0, offset - 100); loadRows(); };
  $('dbNext').onclick = () => { offset += 100; loadRows(); };
  $('dbRun').onclick = async () => {
    const sql = $('dbSql').value.trim();
    if (!sql) return;
    $('dbRun').disabled = true;
    const res = await api.dbQuery({ database: activeDb, sql });
    $('dbRun').disabled = false;
    renderGrid(res, 'query');
    if (res.ok) loadTables();
  };

  if (current) loadTables();

  $('dbCopyEnv').onclick = async () => {
    await api.copyText(creds.env);
    toast('.env lines copied: DB_HOST, DB_PORT, DB_DATABASE, DB_USERNAME, DB_PASSWORD', 'ok');
  };

  const impBtn = $('dbImportSql');
  if (impBtn) impBtn.onclick = async () => {
    if (!activeDb) { toast('Pick a database on the left first', 'err'); return; }
    const filePath = await api.pickSql();
    if (!filePath) return;
    impBtn.disabled = true;
    impBtn.textContent = 'Importing...';
    $('dbStatus').textContent = 'Importing ' + filePath + ' into ' + activeDb + '...';
    const r = await api.dbImportSql({ database: activeDb, filePath });
    impBtn.disabled = false;
    impBtn.textContent = 'Import .sql';
    if (!r.ok) {
      toast('Import failed: ' + r.message, 'err');
      $('dbStatus').textContent = r.message;
    } else {
      toast('Imported into ' + activeDb + ' (' + r.ms + ' ms)', 'ok');
      $('dbStatus').textContent = 'Imported into ' + activeDb + ' in ' + r.ms + ' ms';
      loadTables();
    }
  };

  const expBtn = $('dbExportSql');
  if (expBtn) expBtn.onclick = async () => {
    if (!activeDb) { toast('Pick a database on the left first', 'err'); return; }
    const outFilePath = await api.saveSql(activeDb);
    if (!outFilePath) return;
    expBtn.disabled = true;
    expBtn.textContent = 'Exporting...';
    const r = await api.dbExportSql({ database: activeDb, outFilePath });
    expBtn.disabled = false;
    expBtn.textContent = 'Export .sql';
    if (!r.ok) {
      toast('Export failed: ' + r.message, 'err');
    } else {
      const kb = Math.max(1, Math.round((r.bytes || 0) / 1024));
      toast('Exported ' + activeDb + ' (' + kb + ' KB)', 'ok');
      $('dbStatus').textContent = 'Exported to ' + outFilePath + ' (' + kb + ' KB)';
    }
  };

  const snapBtn = $('dbSnapshots');
  if (snapBtn) snapBtn.onclick = () => {
    if (!activeDb) { toast('Pick a database on the left first', 'err'); return; }
    snapshotsModal(activeDb);
  };

  const pmaBtn = $('dbPma');
  if (pmaBtn) pmaBtn.onclick = async () => {
    pmaBtn.disabled = true;
    pmaBtn.textContent = 'Opening...';
    const r = await api.openPma();
    pmaBtn.disabled = false;
    pmaBtn.textContent = 'phpMyAdmin';
    if (r.ok) {
      toast('phpMyAdmin opened at ' + r.domain, 'ok');
    } else if (r.needsHosts) {
      openModal(`
        <h3>phpmyadmin.test does not resolve yet</h3>
        <div class="modal-body">
          <div class="notice">${esc(r.message)}</div>
          <div class="field"><label>Add this line to the hosts file</label>
            <input type="text" readonly id="pmaHostLine" value="${esc(r.hostLine || '')}" />
          </div>
          <div class="hint">File: ${esc(r.hostsFile || '')}<br>Open it with Notepad as administrator, paste the line at the end, save, then press phpMyAdmin again.</div>
        </div>
        <div class="modal-foot">
          <button class="btn" data-close="1">Close</button>
          <button class="btn primary" id="pmaCopyLine">Copy the line</button>
        </div>`);
      const c = $('pmaCopyLine');
      if (c) c.onclick = async () => { await api.copyText(r.hostLine || ''); toast('Copied', 'ok'); };
    } else {
      toast(r.message, 'err');
    }
  };

  const createBtn = $('dbCreate');
  if (createBtn) createBtn.onclick = async () => {
    createBtn.disabled = true;
    const r = await api.createDbForSite(state.activeSite.id);
    createBtn.disabled = false;
    toast(r.ok ? 'Database ' + r.database + ' created' : r.message, r.ok ? 'ok' : 'err');
    if (r.ok) openDatabase(r.database);
  };
}

async function doOpen(what) {
  if (!state) return;
  const site = state.activeSite;
  if (!site) return;
  if (what === 'site') {
    const r = await api.openSite(site.id);
    if (!r.ok) toast(r.message, 'err');
  } else if (what === 'folder') {
    const r = await api.openFolder(site.id);
    if (!r.ok) toast(r.message, 'err');
  } else if (what === 'db') {
    const info = await api.dbInfo();
    if (!info.running) { toast('MySQL is not running. Start it from the services list.', 'err'); return; }
    if (FEATURES.database) { openDatabase(site.database); return; }
    openModal('<h3>Database ' + esc(site.database) + '</h3>' +
      '<div class="modal-body">' +
      '<div class="hint">Host 127.0.0.1, port ' + info.port + ', user root, no password</div>' +
      '<div class="field"><label>Connection</label><input type="text" readonly value="mysql://root@127.0.0.1:' + info.port + '/' + esc(site.database) + '" /></div>' +
      '<div class="hint">The table browser and query runner arrive in phase 5. For now you can create the database for this site and open it with any client.</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn" data-close="1">Close</button>' +
      '<button class="btn primary" id="mkdb">Create database</button></div>');
    document.getElementById('mkdb').onclick = async () => {
      const r = await api.createDbForSite(site.id);
      toast(r.ok ? 'Database ' + r.database + ' is ready' : r.message, r.ok ? 'ok' : 'err');
      closeModal();
    };
    return;
    openModal(`
      <h3>Database · ${esc(site.database)}</h3>
      <div class="modal-body">
        <div class="hint">Host 127.0.0.1 · port ${info.port} · user root · no password</div>
        <div class="field"><label>Connection</label>
          <input type="text" readonly value="mysql://root@127.0.0.1:${info.port}/${esc(site.database)}" />
        </div>
        <div class="hint">The table browser and query runner arrive in phase 5. For now you can create the database for this site and open it with any client.</div>
      </div>
      <div class="modal-foot">
        <button class="btn" data-close="1">Close</button>
        <button class="btn primary" id="mkdb">Create database</button>
      </div>`);
    $('mkdb').onclick = async () => {
      const r = await api.createDbForSite(site.id);
      toast(r.ok ? 'Database ' + r.database + ' is ready' : r.message, r.ok ? 'ok' : 'err');
      closeModal();
    };
  }
}

function newSiteModal() {
  if (!state) return;
  const installed = state.php.installed.length ? state.php.installed : ['8.3'];
  const phpOptions = installed.map((v) => `<option value="${v}">PHP ${v}</option>`).join('');
  openModal(`
    <h3>New site</h3>
    <div class="modal-body">
      ${FEATURES.newProject ? `<div class="mode-switch">
        <button class="mode active" id="modeExisting">Existing folder</button>
        <button class="mode" id="modeNew">New Laravel project</button>
      </div>` : ''}

      <div id="nsExisting">
        <div class="field">
          <label>Project folder</label>
          <div class="row"><input type="text" id="nsFolder" placeholder="C:\\Users\\Eslam\\Code\\my-app" /><button class="btn" id="nsBrowse">Browse</button></div>
        </div>
        <div class="field">
          <label>Site name</label>
          <input type="text" id="nsName" placeholder="my-app" />
          <div class="hint" id="nsDomain">Domain: my-app.test</div>
        </div>
        <div class="field">
          <label>PHP version</label>
          <select id="nsPhp">${phpOptions}</select>
        </div>
        <div class="field">
          <label>Document root</label>
          <input type="text" id="nsDocroot" placeholder="public" />
          <div class="hint">Leave as public for Laravel, use . for plain PHP projects.</div>
        </div>
        <div class="hint">Or <button class="link-btn" id="nsScan" style="padding:0">scan my projects folder</button> and add everything at once.</div>
      </div>

      <div id="nsNew" class="hidden">
        <div class="field">
          <label>Where to put it</label>
          <div class="row"><input type="text" id="npParent" placeholder="C:\\Users\\Eslam\\Code" /><button class="btn" id="npBrowse">Browse</button></div>
        </div>
        <div class="field">
          <label>Project name</label>
          <input type="text" id="npName" placeholder="my-new-app" />
          <div class="hint">Creates <span id="npPath">C:\\...\\my-new-app</span> with composer create-project laravel/laravel</div>
        </div>
        <div class="field">
          <label>PHP version</label>
          <select id="npPhp">${phpOptions}</select>
        </div>
        <div class="hint">Composer needs an internet connection. The first install takes a few minutes.</div>
        <pre class="vhost hidden" id="npLog" style="max-height:130px"></pre>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Cancel</button>
      <button class="btn primary" id="nsCreate">Create site</button>
    </div>`);

  let mode = 'existing';
  const setMode = (m) => {
    mode = m;
    $('modeExisting').classList.toggle('active', m === 'existing');
    $('modeNew').classList.toggle('active', m === 'new');
    $('nsExisting').classList.toggle('hidden', m !== 'existing');
    $('nsNew').classList.toggle('hidden', m !== 'new');
    $('nsCreate').textContent = m === 'existing' ? 'Create site' : 'Create project';
  };
  if (FEATURES.newProject) {
    $('modeExisting').onclick = () => setMode('existing');
    $('modeNew').onclick = () => setMode('new');
  }

  const nameInput = $('nsName');
  const syncDomain = () => {
    const v = (nameInput.value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    $('nsDomain').textContent = 'Domain: ' + (v || 'my-app') + '.' + (state.settings.tld || 'test');
  };
  nameInput.oninput = syncDomain;
  $('nsBrowse').onclick = async () => {
    const folder = await api.pickFolder();
    if (!folder) return;
    $('nsFolder').value = folder;
    const base = folder.split(/[\\/]/).pop();
    nameInput.value = base.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    syncDomain();
    const info = await api.inspectFolder(folder);
    if (info && info.ok) {
      if (info.docroot && !$('nsDocroot').value) $('nsDocroot').value = info.docroot;
      if (info.phpPin && installed.includes(info.phpPin.minor)) {
        $('nsPhp').value = info.phpPin.minor;
        toast('Detected PHP ' + info.phpPin.minor + ' from ' + info.phpPin.source, 'ok');
      }
    }
  };
  $('nsScan').onclick = () => scanModal();

  const parentInput = $('npParent');
  const nameProject = $('npName');
  const syncPath = () => {
    const parent = parentInput.value.trim() || '...';
    const n = (nameProject.value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    $('npPath').textContent = parent + '\\' + (n || 'my-new-app');
  };
  nameProject.oninput = syncPath;
  parentInput.oninput = syncPath;
  $('npBrowse').onclick = async () => {
    const folder = await api.pickFolder();
    if (folder) { parentInput.value = folder; syncPath(); }
  };
  api.onProjectLog((p) => {
    const box = $('npLog');
    if (!box) return;
    box.classList.remove('hidden');
    box.textContent = (box.textContent + '\n' + p.line).split('\n').slice(-8).join('\n');
    box.scrollTop = box.scrollHeight;
  });

  $('nsCreate').onclick = async () => {
    if (mode === 'existing') {
      const folder = $('nsFolder').value.trim();
      const name = $('nsName').value.trim();
      if (!folder) { toast('Choose a project folder first', 'err'); return; }
      const res = await api.createSite({ name, folder, php: $('nsPhp').value, docroot: $('nsDocroot').value.trim() || undefined });
      if (!res.ok) { toast(res.message, 'err'); return; }
      closeModal();
      if (res.hosts && !res.hosts.ok) toast('Site created, but the hosts entry failed: ' + res.hosts.message, 'err');
      else toast('Site ' + res.site.domain + ' created', 'ok');
      return;
    }
    const parent = parentInput.value.trim();
    const name = nameProject.value.trim();
    if (!parent) { toast('Choose where to put the project', 'err'); return; }
    if (!name) { toast('Give the project a name', 'err'); return; }
    const phpMinor = $('npPhp').value;
    const diag = await api.phpDiagnostics(phpMinor);
    if (extensionProblems(diag).length) {
      showPhpProblem(phpMinor, diag);
      return;
    }
    $('nsCreate').disabled = true;
    $('nsCreate').textContent = 'Creating...';
    const res = await api.createProject({ name, parent, php: phpMinor });
    $('nsCreate').disabled = false;
    $('nsCreate').textContent = 'Create project';
    if (!res.ok) { toast(res.message, 'err'); return; }
    closeModal();
    toast('Project and site ' + res.site.domain + ' created', 'ok');
  };
}

async function scanModal() {
  if (!state) return;
  const root = state.settings.projectsRoot;
  if (!root) {
    openModal(`
      <h3>Projects folder</h3>
      <div class="modal-body">
        <div class="field"><label>Folder that holds your projects</label>
          <div class="row"><input type="text" id="prRoot" placeholder="C:\\Users\\Eslam\\Code" /><button class="btn" id="prBrowse">Browse</button></div>
        </div>
        <div class="hint">LaraSam looks one level deep for composer.json, artisan, index.php or wp-config.php.</div>
      </div>
      <div class="modal-foot"><button class="btn" data-close="1">Cancel</button><button class="btn primary" id="prSave">Scan</button></div>`);
    $('prBrowse').onclick = async () => { const f = await api.pickFolder(); if (f) $('prRoot').value = f; };
    $('prSave').onclick = async () => {
      const f = $('prRoot').value.trim();
      if (!f) return;
      await api.setSettings({ projectsRoot: f });
      state = await api.getState();
      scanModal();
    };
    return;
  }

  const res = await api.scanProjects();
  if (!res.ok) { toast(res.message, 'err'); return; }
  if (!res.found.length) { toast('No projects found in ' + root, 'err'); return; }
  openModal(`
    <h3>Projects in ${esc(root)}</h3>
    <div class="modal-body">
      ${res.found.map((p, i) => `
        <label class="rt-row" style="cursor:pointer">
          <input type="checkbox" data-p="${i}" checked />
          <div style="flex:1">
            <div class="rt-name">${esc(p.name)}</div>
            <div class="rt-sub">${esc(p.folder)}</div>
          </div>
          <div class="rt-state">PHP ${esc(p.php)}<br>${esc(p.framework)}</div>
        </label>`).join('')}
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Cancel</button>
      <button class="btn primary" id="scanAdd">Add selected</button>
    </div>`);
  $('scanAdd').onclick = async () => {
    const picked = Array.from(document.querySelectorAll('[data-p]')).filter((c) => c.checked).map((c) => res.found[parseInt(c.dataset.p, 10)]);
    const r = await api.addProjects(picked);
    closeModal();
    toast(r.added + ' site(s) added', r.added ? 'ok' : 'err');
  };
}

function editSiteModal() {
  if (!state) return;
  const site = state.activeSite;
  if (!site) return;
  openModal(`
    <h3>Edit ${esc(site.domain)}</h3>
    <div class="modal-body">
      <div class="field"><label>Domain</label><input type="text" id="edDomain" value="${esc(site.domain)}" /></div>
      <div class="field"><label>Folder</label><div class="row"><input type="text" id="edFolder" value="${esc(site.folder)}" /><button class="btn" id="edBrowse">Browse</button></div></div>
      <div class="field"><label>Document root</label><input type="text" id="edDocroot" value="${esc(site.docroot)}" /></div>
      <div class="field"><label>PHP version</label>
        <select id="edPhp">${(state.php.available || []).map((v) => `<option value="${v.minor}" ${v.minor === site.php ? 'selected' : ''}>PHP ${v.minor}</option>`).join('')}</select>
      </div>
      <div class="field"><label>Database</label><input type="text" id="edDb" value="${esc(site.database)}" /></div>
    </div>
    <div class="modal-foot">
      <button class="btn" id="edDelete" style="margin-right:auto;color:#f28b82">Remove site</button>
      <button class="btn" data-close="1">Cancel</button>
      <button class="btn primary" id="edSave">Save</button>
    </div>`);
  $('edBrowse').onclick = async () => { const f = await api.pickFolder(); if (f) $('edFolder').value = f; };
  $('edSave').onclick = async () => {
    const r = await api.updateSite({ id: site.id, changes: {
      domain: $('edDomain').value.trim(), folder: $('edFolder').value.trim(),
      docroot: $('edDocroot').value.trim() || '.', php: $('edPhp').value, database: $('edDb').value.trim(),
    } });
    if (!r.ok) toast(r.message, 'err'); else { toast('Site updated', 'ok'); closeModal(); }
  };
  $('edDelete').onclick = async () => {
    const r = await api.deleteSite(site.id);
    closeModal();
    toast(r.ok ? 'Site removed from LaraSam (files untouched)' : r.message, r.ok ? 'ok' : 'err');
  };
}

function openConfigModal() {
  const site = state.activeSite;
  if (!site) return;
  openModal(`
    <h3>Virtual host · ${esc(site.domain)}</h3>
    <div class="modal-body">
      <pre class="vhost" style="max-height:340px;border:1px solid #242a33;border-radius:8px">${esc(state.vhost || '')}</pre>
      <div class="hint">File: ${esc(state.paths.data)}\\nginx\\sites\\${esc(site.domain)}.conf</div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);
}

function extensionProblems(d) {
  if (!d || !d.bin) return ['php-cgi'];
  const bad = (d.failures || []).map((f) => f.name);
  for (const name of d.missingDlls || []) if (!bad.includes(name)) bad.push(name);
  return bad;
}

function describeDiagnostics(d) {
  const bad = extensionProblems(d);
  if (!bad.length) return 'extensions ok (' + (d.modules || []).length + ' loaded)';
  return 'extension problem: ' + bad.join(', ');
}

function showPhpProblem(minor, d) {
  const bad = extensionProblems(d);
  const details = (d.failures || []).map((f) => f.name + (f.reason ? ': ' + f.reason : '') + (f.tried ? ' (tried ' + f.tried + ')' : '')).join('\n');
  openModal(`
    <h3>PHP ${esc(minor)} cannot run this</h3>
    <div class="modal-body">
      <div class="notice">Composer needs the zip and openssl extensions. PHP ${esc(minor)} reports: ${esc(bad.join(', '))}.</div>
      ${details ? `<pre class="vhost" style="max-height:150px">${esc(details)}</pre>` : ''}
      <div class="hint">Extension folder: ${esc(d.extDir)}${d.extDirExists ? '' : ' (missing)'}</div>
      <div class="hint">The usual cause on Windows is the missing Microsoft Visual C++ 2015-2022 redistributable (x64), which PHP extensions need. Install it from Microsoft, then press Check again here. PHP 8.1 to 8.3 need the VS16 build, PHP 8.4 the VS17 one.</div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);
}

function phpModal() {
  if (!state) return;
  const installed = state.php.installed;
  openModal(`
    <h3>PHP versions</h3>
    <div class="modal-body">
      ${state.php.available.map((v) => `
        <div class="rt-row">
          <div style="flex:1">
            <div class="rt-name">PHP ${v.minor}</div>
            <div class="rt-sub">${v.version} · Windows x64</div>
            ${installed.includes(v.minor) ? `<div class="rt-sub" data-php-status="${v.minor}">checking extensions...</div>` : ''}
          </div>
          <div class="rt-state">${installed.includes(v.minor) ? 'installed' : ''}</div>
          ${installed.includes(v.minor) ? `<button class="btn" data-php-cfg="${v.minor}" title="Extensions & php.ini settings">Settings</button>` : ''}
          <button class="btn" data-install-php="${v.minor}">${installed.includes(v.minor) ? 'Remove' : 'Install'}</button>
        </div>`).join('')}
      <div class="hint">Each version runs its own FastCGI workers, so sites can use different versions at the same time.</div>
      <div class="path-box" id="pathBox">
        <div class="path-head">
          <div>
            <div class="rt-name">Global terminal PATH (VS Code / PowerShell)</div>
            <div class="rt-sub" id="pathStatusText">Checking User PATH...</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            ${installed.length ? `<select class="ws-select" id="pathPhpSelect">${installed.map((v) => `<option value="${v}">PHP ${v}</option>`).join('')}</select>` : ''}
            <button class="btn" id="pathToggleBtn" disabled>...</button>
          </div>
        </div>
        <div class="hint">Adds the chosen PHP version and MySQL to your Windows User PATH (no admin required) so <code>php</code>, <code>php artisan</code>, and <code>mysql</code> work inside VS Code. Toggle off anytime to stay 100% portable.</div>
      </div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);

  (async () => {
    const st = await api.envPathStatus();
    const box = $('pathBox');
    const txt = $('pathStatusText');
    const btn = $('pathToggleBtn');
    const sel = $('pathPhpSelect');
    if (!box || !txt || !btn) return;
    if (!st || !st.supported) { box.classList.add('hidden'); return; }
    const syncPathUi = (s) => {
      if (sel && s.phpMinor) sel.value = s.phpMinor;
      txt.textContent = s.enabled
        ? ('Enabled · ' + (s.phpMinor ? 'PHP ' + s.phpMinor + ' + MySQL' : 'MySQL') + ' in User PATH')
        : 'Not added to User PATH';
      txt.style.color = s.enabled ? '#4ade80' : '';
      btn.disabled = false;
      btn.textContent = s.enabled ? 'Remove from PATH' : 'Add to PATH';
      btn.className = s.enabled ? 'btn' : 'btn primary';
    };
    syncPathUi(st);
    if (sel) sel.onchange = async () => {
      const cur = await api.envPathStatus();
      if (!cur.enabled) return;
      btn.disabled = true;
      const r = await api.envPathEnable(sel.value);
      if (r.ok) { syncPathUi(r); toast('Global PATH updated to PHP ' + sel.value + '. Reopen terminals to apply.', 'ok'); }
      else { btn.disabled = false; toast(r.message, 'err'); }
    };
    btn.onclick = async () => {
      btn.disabled = true;
      const cur = await api.envPathStatus();
      const r = cur.enabled ? await api.envPathDisable() : await api.envPathEnable(sel ? sel.value : null);
      if (r.ok) {
        syncPathUi(r);
        toast(r.enabled ? 'Added to User PATH. Open a new terminal / VS Code to use php & mysql.' : 'Removed LaraSam from User PATH', 'ok');
      } else {
        btn.disabled = false;
        toast(r.message || 'Could not update User PATH', 'err');
      }
    };
  })();
  document.querySelectorAll('[data-php-status]').forEach(async (el) => {
    const d = await api.phpDiagnostics(el.dataset.phpStatus);
    el.textContent = describeDiagnostics(d);
    el.title = (d.failures || []).map((f) => f.name + (f.reason ? ': ' + f.reason : '')).join('\n');
    el.style.color = extensionProblems(d).length ? '#f2c46b' : '#5f6773';
  });
  document.querySelectorAll('[data-php-cfg]').forEach((b) => {
    b.onclick = () => phpConfigModal(b.dataset.phpCfg);
  });
  document.querySelectorAll('[data-install-php]').forEach((b) => {
    b.onclick = async () => {
      const minor = b.dataset.installPhp;
      if (installed.includes(minor)) {
        const r = await api.removePhp(minor);
        toast(r.ok ? 'PHP ' + minor + ' removed' : r.message, r.ok ? 'ok' : 'err');
      } else {
        b.disabled = true; b.textContent = 'Installing…';
        const r = await api.installPhp(minor);
        toast(r.ok ? 'PHP ' + minor + ' installed' : r.message, r.ok ? 'ok' : 'err');
      }
      closeModal();
    };
  });
}

function moreMenu() {
  if (!state) return;
  openModal(`
    <h3>LaraSam</h3>
    <div class="modal-body">
      <button class="btn primary" id="mMigrate">Migrate from Laragon / XAMPP</button>
      <button class="btn" id="mScan">Scan projects folder</button>
      <button class="btn" id="mRoot">Set projects folder</button>
      <button class="btn" id="mHosts">Rewrite hosts entries</button>
      <button class="btn" id="mSetup">Runtimes and downloads</button>
      <button class="btn" id="mMcp">AI / MCP Server (Cursor · Antigravity · Claude)</button>
      <button class="btn" id="mUpdate">Check for updates</button>
      <button class="btn" id="mCa">${state.ssl && state.ssl.trusted ? 'Certificate authority: trusted (remove)' : 'Certificate authority: trust LaraSam CA'}</button>
      <div class="hint">Data folder: ${esc(state.paths.data)}<br>Hosts file: ${esc(state.hostsFile)}${state.elevation ? '' : ' (needs administrator to write)'}<br>Local CA: ${esc((state.ssl && state.ssl.caFile) || 'not created yet')}${state.ssl && state.ssl.trusted ? ' (trusted)' : ''}</div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);
  $('mMigrate').onclick = () => migrateModal();
  $('mScan').onclick = () => scanModal();
  $('mRoot').onclick = async () => { await api.setSettings({ projectsRoot: '' }); state = await api.getState(); scanModal(); };
  $('mHosts').onclick = async () => { const r = await api.applyHosts(); toast(r.ok ? 'Hosts file updated' : r.message, r.ok ? 'ok' : 'err'); closeModal(); };
  $('mSetup').onclick = () => setupModal();
  $('mMcp').onclick = () => mcpModal();
  $('mUpdate').onclick = () => updateModal();
  $('mCa').onclick = async () => {
    if (state.ssl && state.ssl.trusted) {
      const r = await api.sslUntrust();
      toast(r.message, r.ok ? 'ok' : 'err');
      closeModal();
      return;
    }
    closeModal();
    await trustCaFlow();
  };
}

function setupModal() {
  const rows = state.catalog.map((c) => `
    <div class="rt-row" data-rt="${c.id}">
      <div style="flex:1">
        <div class="rt-name">${esc(c.label)}</div>
        <div class="rt-sub">${c.version} · about ${c.sizeMB} MB</div>
        <div class="rt-bar"><i></i></div>
      </div>
      <div class="rt-state">${c.installed ? '' : ''}</div>
      ${c.state === 'partial' ? `<span class="rt-badge warn">Partial</span><button class="btn" data-install="${c.id}">Re-install</button>` : c.installed ? '<span class="rt-badge">Installed</span>' : `<button class="btn" data-install="${c.id}">Install</button>`}
    </div>`).join('');
  const phpRows = state.php.available.map((v) => `
    <div class="rt-row" data-rt="php:${v.minor}">
      <div style="flex:1">
        <div class="rt-name">PHP ${v.minor}</div>
        <div class="rt-sub">${v.version} · about 32 MB</div>
        <div class="rt-bar"><i></i></div>
      </div>
      <div class="rt-state"></div>
      ${state.php.installed.includes(v.minor) ? '<span class="rt-badge">Installed</span>' : `<button class="btn" data-install="php:${v.minor}">Install</button>`}
    </div>`).join('');
  openModal(`
    <h3>First run · download runtimes</h3>
    <div class="modal-body">
      <div class="hint">LaraSam downloads the real binaries once, into its own folder. Nothing is installed system-wide.</div>
      ${state.previousInstall ? `<div class="notice">An earlier LaraSam install is next to this one: <b>${esc(state.previousInstall.path)}</b>${state.previousInstall.sites ? " with " + state.previousInstall.sites + " site(s)" : ""}. To upgrade, extract the new build over that folder instead of into a new one. Your runtimes, sites and databases stay.</div>` : ""}
      ${rows}
      ${phpRows}
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Later</button>
      <button class="btn primary" id="installAll">Install essentials</button>
    </div>`);
  document.querySelectorAll('[data-install]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Installing…';
      await installOne(b.dataset.install);
      b.textContent = 'Ready';
    };
  });
  $('installAll').onclick = async () => {
    const order = ['nginx', 'redis', 'php:8.3', 'mysql'];
    for (const id of order) await installOne(id);
    closeModal();
    toast('Runtimes ready. Start the services from the left panel.', 'ok');
  };
}

async function installOne(id) {
  const res = id.startsWith('php:') ? await api.installPhp(id.split(':')[1]) : await api.installRuntime(id);
  if (!res.ok) toast((id.startsWith('php:') ? 'PHP ' + id.split(':')[1] : id) + ': ' + res.message, 'err');
  state = await api.getState();
  render();
  if (res.ok) markInstalled(id);
}

function markInstalled(id) {
  const row = document.querySelector(`[data-rt="${id}"]`);
  if (!row) return;
  const btn = row.querySelector('button');
  if (btn) {
    const badge = document.createElement('span');
    badge.className = 'rt-badge';
    badge.textContent = 'Installed';
    btn.replaceWith(badge);
  }
  const bar = row.querySelector('.rt-bar > i');
  if (bar) bar.style.width = '100%';
  const st = row.querySelector('.rt-state');
  if (st) st.textContent = '';
}

function updateProgress(p) {
  const row = document.querySelector(`[data-rt="${p.id}"]`);
  if (!row) return;
  const bar = row.querySelector('.rt-bar > i');
  const stateEl = row.querySelector('.rt-state');
  if (bar) bar.style.width = p.percent + '%';
  if (stateEl) stateEl.textContent = p.phase === 'download' ? p.percent + '%' : p.phase === 'extract' ? 'unpacking' : 'installed';
}

let migrateProgressBound = false;

async function migrateModal(initialTab) {
  if (!state) return;
  const [sources, dbSources] = await Promise.all([api.migrateDetect(), api.migrateDetectDb()]);
  const installed = state.php.installed.length ? state.php.installed : ['8.3'];
  const phpOptions = installed.map((v) => `<option value="${v}">PHP ${v}</option>`).join('');

  openModal(`
    <h3>Migrate from Laragon / XAMPP</h3>
    <div class="modal-body">
      <div class="mode-switch">
        <button class="mode active" id="migTabSites">Projects (Sites)</button>
        <button class="mode" id="migTabDbs">Databases (MySQL)</button>
      </div>

      <div id="migSitesPane" style="display:flex;flex-direction:column;gap:11px">
        ${sources.length ? `
          <div class="field">
            <label>Detected installations</label>
            <div class="mig-chips">
              ${sources.map((s) => `<button class="chip-btn" data-mig-src="${esc(s.path)}">${esc(s.label)}</button>`).join('')}
            </div>
          </div>` : `<div class="hint">No default Laragon, XAMPP, WAMP or Herd folders found on C:/D:/E:. Pick any projects folder below.</div>`}
        <div class="field">
          <label>Projects folder</label>
          <div class="row">
            <input type="text" id="migFolder" placeholder="C:\\laragon\\www or C:\\xampp\\htdocs" value="${sources[0] ? esc(sources[0].path) : ''}" />
            <button class="btn" id="migBrowse">Browse</button>
            <button class="btn" id="migScan">Scan</button>
          </div>
        </div>
        <div class="field">
          <label>PHP version for imported sites</label>
          <select id="migPhp">${phpOptions}</select>
        </div>
        <div id="migProjectsWrap" class="hidden" style="display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <span class="hint" id="migProjCount"></span>
            <div style="display:flex;gap:8px">
              <button class="link-btn" id="migAll">Select all</button>
              <button class="link-btn" id="migNone">None</button>
            </div>
          </div>
          <div class="mig-list" id="migProjectsList"></div>
        </div>
      </div>

      <div id="migDbsPane" class="hidden" style="display:flex;flex-direction:column;gap:11px">
        ${dbSources.length ? `
          <div class="field">
            <label>One-click auto-load (starts old MySQL temporarily on port 33071)</label>
            <div class="mig-chips">
              ${dbSources.map((s) => `<button class="chip-btn" data-mig-dbsrc="${esc(s.id)}">Auto-load ${esc(s.label)}</button>`).join('')}
            </div>
            <div class="hint">Make sure LaraSam MySQL is running and the old tool (Laragon/XAMPP) is stopped so its data folder isn't locked.</div>
          </div>` : `<div class="notice">Transfers databases safely using <b>mysqldump</b>. Start LaraSam MySQL first, then connect to your old MySQL below (or use <b>Import .sql</b> in Database Explorer).</div>`}
        <div class="field-grid">
          <div class="field"><label>Source Host</label><input type="text" id="migDbHost" value="127.0.0.1" /></div>
          <div class="field"><label>Source Port</label><input type="number" id="migDbPort" value="3307" /></div>
          <div class="field"><label>Username</label><input type="text" id="migDbUser" value="root" /></div>
          <div class="field"><label>Password</label><input type="password" id="migDbPass" placeholder="(empty)" /></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <button class="btn" id="migDbConnect">Connect & list databases</button>
          <span class="hint" id="migDbHint"></span>
        </div>
        <div id="migDbWrap" class="hidden" style="display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <span class="hint" id="migDbCount"></span>
            <div style="display:flex;gap:8px">
              <button class="link-btn" id="migDbAll">Select all</button>
              <button class="link-btn" id="migDbNone">None</button>
            </div>
          </div>
          <div class="mig-list" id="migDbList"></div>
          <div class="rt-bar hidden" id="migDbBar"><i></i></div>
          <div class="hint" id="migDbProg"></div>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Close</button>
      <button class="btn primary" id="migRunBtn">Import selected sites</button>
    </div>`);

  let tab = 'sites';
  let foundProjects = [];
  let foundDbs = [];

  const setTab = (next) => {
    tab = next;
    $('migTabSites').classList.toggle('active', tab === 'sites');
    $('migTabDbs').classList.toggle('active', tab === 'dbs');
    $('migSitesPane').classList.toggle('hidden', tab !== 'sites');
    $('migDbsPane').classList.toggle('hidden', tab !== 'dbs');
    $('migRunBtn').textContent = tab === 'sites' ? 'Import selected sites' : 'Transfer selected databases';
  };
  $('migTabSites').onclick = () => setTab('sites');
  $('migTabDbs').onclick = () => setTab('dbs');
  if (initialTab === 'dbs') setTab('dbs');

  const doScan = async (folder) => {
    if (!folder) { toast('Choose a folder to scan first', 'err'); return; }
    $('migFolder').value = folder;
    const r = await api.migrateScan(folder);
    const wrap = $('migProjectsWrap');
    const listEl = $('migProjectsList');
    if (!r.ok) { toast(r.message, 'err'); return; }
    foundProjects = r.projects || [];
    wrap.classList.remove('hidden');
    const newCount = foundProjects.filter((p) => !p.alreadyAdded).length;
    $('migProjCount').textContent = foundProjects.length + ' project(s) found · ' + newCount + ' new';
    if (!foundProjects.length) {
      listEl.innerHTML = '<div class="hint" style="padding:8px">No PHP/Laravel projects found one level inside this folder.</div>';
      return;
    }
    listEl.innerHTML = foundProjects.map((p, idx) => `
      <label class="mig-row ${p.alreadyAdded ? 'dim' : ''}">
        <input type="checkbox" data-mig-proj="${idx}" ${p.alreadyAdded ? 'disabled' : 'checked'} />
        <div class="mig-row-main">
          <div class="mig-row-name">${esc(p.name)}.${esc(state.settings.tld || 'test')} ${p.alreadyAdded ? '<span class="sys-badge">already added</span>' : ''}</div>
          <div class="mig-row-sub">${esc(p.framework)}${p.php ? ' · PHP ' + esc(p.php) + ' (' + esc(p.phpSource) + ')' : ''} · docroot: ${esc(p.docroot)} · ${esc(p.folder)}</div>
        </div>
      </label>`).join('');
  };

  document.querySelectorAll('[data-mig-src]').forEach((b) => {
    b.onclick = () => doScan(b.dataset.migSrc);
  });
  $('migBrowse').onclick = async () => {
    const f = await api.pickFolder();
    if (f) doScan(f);
  };
  $('migScan').onclick = () => doScan($('migFolder').value.trim());
  $('migAll').onclick = () => document.querySelectorAll('[data-mig-proj]:not(:disabled)').forEach((c) => { c.checked = true; });
  $('migNone').onclick = () => document.querySelectorAll('[data-mig-proj]').forEach((c) => { c.checked = false; });

  if (sources.length) doScan(sources[0].path);

  const renderFoundDbs = (list) => {
    foundDbs = list || [];
    $('migDbWrap').classList.remove('hidden');
    $('migDbCount').textContent = foundDbs.length + ' database(s) available';
    $('migDbList').innerHTML = foundDbs.length
      ? foundDbs.map((d) => `
          <label class="mig-row">
            <input type="checkbox" data-mig-db="${esc(d)}" checked />
            <div class="mig-row-main"><div class="mig-row-name">${esc(d)}</div></div>
          </label>`).join('')
      : '<div class="hint" style="padding:8px">No user databases found on this server.</div>';
  };

  document.querySelectorAll('[data-mig-dbsrc]').forEach((btn) => {
    btn.onclick = async () => {
      const orig = btn.textContent;
      document.querySelectorAll('[data-mig-dbsrc]').forEach((b) => { b.disabled = true; });
      btn.textContent = 'Starting temporary MySQL...';
      $('migDbHint').textContent = 'Starting old MySQL on temporary port 33071...';
      const r = await api.migrateStartTempDb({ sourceId: btn.dataset.migDbsrc, password: $('migDbPass').value || '' });
      document.querySelectorAll('[data-mig-dbsrc]').forEach((b) => { b.disabled = false; });
      btn.textContent = orig;
      if (!r.ok) {
        if (r.started && r.port) $('migDbPort').value = String(r.port);
        $('migDbHint').textContent = r.message;
        toast(r.message, 'err');
        return;
      }
      $('migDbHost').value = '127.0.0.1';
      $('migDbPort').value = String(r.port);
      $('migDbHint').textContent = 'Loaded ' + r.databases.length + ' database(s) from ' + r.label + ' (temp port ' + r.port + ')';
      renderFoundDbs(r.databases);
    };
  });

  $('migDbConnect').onclick = async () => {
    const btn = $('migDbConnect');
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    $('migDbHint').textContent = '';
    const r = await api.migrateProbeDb({
      host: $('migDbHost').value.trim() || '127.0.0.1',
      port: parseInt($('migDbPort').value, 10) || 3306,
      user: $('migDbUser').value.trim() || 'root',
      password: $('migDbPass').value || '',
    });
    btn.disabled = false;
    btn.textContent = 'Connect & list databases';
    if (!r.ok) {
      $('migDbHint').textContent = r.message;
      toast(r.message, 'err');
      return;
    }
    renderFoundDbs(r.databases);
  };
  $('migDbAll').onclick = () => document.querySelectorAll('[data-mig-db]').forEach((c) => { c.checked = true; });
  $('migDbNone').onclick = () => document.querySelectorAll('[data-mig-db]').forEach((c) => { c.checked = false; });

  if (!migrateProgressBound) {
    migrateProgressBound = true;
    api.onMigrateProgress((p) => {
      const bar = $('migDbBar');
      const txt = $('migDbProg');
      if (!bar || !txt) return;
      bar.classList.remove('hidden');
      const pct = p.total ? Math.round((p.index / p.total) * 100) : 0;
      const fill = bar.querySelector('i');
      if (fill) fill.style.width = pct + '%';
      txt.textContent = p.phase === 'running'
        ? ('Transferring ' + p.database + ' (' + (p.index + 1) + '/' + p.total + ')...')
        : p.phase === 'error'
          ? ('Failed: ' + p.database + ' — ' + p.message)
          : ('Done: ' + p.database + ' (' + p.index + '/' + p.total + ')');
    });
  }

  $('migRunBtn').onclick = async () => {
    const runBtn = $('migRunBtn');
    if (tab === 'sites') {
      const picked = [];
      document.querySelectorAll('[data-mig-proj]:checked').forEach((c) => {
        const p = foundProjects[parseInt(c.dataset.migProj, 10)];
        if (p) {
          const pickedPhp = (p.php && installed.includes(p.php)) ? p.php : $('migPhp').value;
          picked.push(Object.assign({}, p, { php: pickedPhp }));
        }
      });
      if (!picked.length) { toast('Select at least one project to import', 'err'); return; }
      runBtn.disabled = true;
      runBtn.textContent = 'Importing...';
      const r = await api.addProjects(picked);
      runBtn.disabled = false;
      runBtn.textContent = 'Import selected sites';
      if (r && r.added) {
        toast('Imported ' + r.added.length + ' site(s) into LaraSam', 'ok');
        closeModal();
      } else {
        toast((r && r.message) || 'No sites were imported', 'err');
      }
      return;
    }

    const dbs = [];
    document.querySelectorAll('[data-mig-db]:checked').forEach((c) => dbs.push(c.dataset.migDb));
    if (!dbs.length) { toast('Connect and select at least one database first', 'err'); return; }
    runBtn.disabled = true;
    runBtn.textContent = 'Transferring...';
    const r = await api.migrateTransferDb({
      host: $('migDbHost').value.trim() || '127.0.0.1',
      port: parseInt($('migDbPort').value, 10) || 3306,
      user: $('migDbUser').value.trim() || 'root',
      password: $('migDbPass').value || '',
      databases: dbs,
    });
    runBtn.disabled = false;
    runBtn.textContent = 'Transfer selected databases';
    if (r.ok) {
      await api.migrateStopTempDb();
      toast('Migrated ' + r.migrated.length + ' database(s) into LaraSam', 'ok');
    } else {
      toast(r.message || 'Database migration failed', 'err');
    }
  };
}

async function shareSiteAction() {
  if (!state || !state.activeSite) return;
  const site = state.activeSite;
  const existing = (state.tunnels || {})[site.id];
  if (existing) {
    showTunnelModal(site, existing.url);
    return;
  }
  const btn = $('shareSite');
  if (btn) { btn.disabled = true; btn.textContent = 'Sharing...'; }
  toast('Starting Cloudflare Quick Tunnel (first time downloads cloudflared)...', 'ok');
  const r = await api.tunnelStart(site.id);
  if (btn) btn.disabled = false;
  state = await api.getState();
  render();
  if (!r.ok) {
    toast(r.message || 'Could not start tunnel', 'err');
    return;
  }
  await api.copyText(r.url);
  showTunnelModal(site, r.url);
}

function showTunnelModal(site, url) {
  openModal(`
    <h3>Live Tunnel · ${esc(site.domain)}</h3>
    <div class="modal-body">
      <div class="notice">Your local site is live on a temporary public HTTPS URL (copied to clipboard). Great for testing webhooks or showing a client.</div>
      <div class="field">
        <label>Public URL</label>
        <div class="row">
          <input type="text" readonly id="tunUrl" value="${esc(url)}" />
          <button class="btn" id="tunCopy">Copy</button>
          <button class="btn primary" id="tunOpen">Open</button>
        </div>
      </div>
      <div class="hint">The tunnel stays active until you click Stop sharing or quit LaraSam.</div>
    </div>
    <div class="modal-foot">
      <button class="btn" id="tunStop">Stop sharing</button>
      <button class="btn primary" data-close="1">Keep running</button>
    </div>`);
  $('tunCopy').onclick = async () => { await api.copyText(url); toast('URL copied', 'ok'); };
  $('tunOpen').onclick = () => api.openExternal(url);
  $('tunStop').onclick = async () => {
    await api.tunnelStop(site.id);
    toast('Stopped sharing ' + site.domain, 'ok');
    closeModal();
  };
}

async function phpConfigModal(minor) {
  const cfg = await api.phpConfigGet(minor);
  if (!cfg) return;
  const enabledSet = new Set(cfg.enabledExtensions || []);
  openModal(`
    <h3>PHP ${esc(minor)} · Extensions & php.ini</h3>
    <div class="modal-body">
      <div class="field-grid">
        <div class="field"><label>memory_limit</label><input type="text" id="pcMem" value="${esc(cfg.memory_limit)}" /></div>
        <div class="field"><label>upload_max_filesize</label><input type="text" id="pcUp" value="${esc(cfg.upload_max_filesize)}" /></div>
        <div class="field"><label>post_max_size</label><input type="text" id="pcPost" value="${esc(cfg.post_max_size)}" /></div>
        <div class="field"><label>max_execution_time (sec)</label><input type="text" id="pcTime" value="${esc(cfg.max_execution_time)}" /></div>
      </div>
      <div class="path-box">
        <div class="path-head">
          <div>
            <div class="rt-name">Xdebug (VS Code / PhpStorm · port 9003)</div>
            <div class="rt-sub">${cfg.hasXdebug ? 'php_xdebug.dll found in ext/' : 'php_xdebug.dll not found — drop it into ' + esc(cfg.extDir)}</div>
          </div>
          <input type="checkbox" id="pcXdebug" ${cfg.xdebug ? 'checked' : ''} ${cfg.hasXdebug ? '' : 'disabled'} style="accent-color:var(--accent);width:16px;height:16px" />
        </div>
      </div>
      <div class="field">
        <label>Extensions (${cfg.availableExtensions.length} available in ext/)</label>
        <div class="ext-grid" id="pcExtGrid">
          ${cfg.availableExtensions.map((name) => `
            <label class="ext-item">
              <input type="checkbox" data-ext="${esc(name)}" ${enabledSet.has(name) ? 'checked' : ''} />
              <span>${esc(name)}</span>
            </label>`).join('')}
        </div>
      </div>
      <div class="hint">Saving rewrites php.ini and restarts PHP workers automatically if running.</div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Cancel</button>
      <button class="btn primary" id="pcSave">Save & apply</button>
    </div>`);
  $('pcSave').onclick = async () => {
    const btn = $('pcSave');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    const extensions = [];
    document.querySelectorAll('[data-ext]:checked').forEach((c) => extensions.push(c.dataset.ext));
    const r = await api.phpConfigSave({
      minor,
      memory_limit: $('pcMem').value.trim(),
      upload_max_filesize: $('pcUp').value.trim(),
      post_max_size: $('pcPost').value.trim(),
      max_execution_time: $('pcTime').value.trim(),
      xdebug: !!$('pcXdebug').checked,
      extensions,
    });
    btn.disabled = false;
    btn.textContent = 'Save & apply';
    if (r.ok) {
      toast('Saved PHP ' + minor + ' settings' + (r.restarted ? ' (PHP restarted)' : ''), 'ok');
      closeModal();
    } else {
      toast(r.message || 'Could not save PHP settings', 'err');
    }
  };
}

async function envEditorModal(site) {
  const r = await api.laravelReadEnv(site.id);
  if (!r.ok) { toast(r.message || 'Could not read .env', 'err'); return; }
  openModal(`
    <h3>.env · ${esc(site.domain)}</h3>
    <div class="modal-body">
      ${!r.exists ? `<div class="notice">.env does not exist yet${r.fromExample ? ' (loaded from .env.example)' : ''}. Click Save to create it.</div>` : ''}
      <textarea class="env-editor" id="envText" spellcheck="false">${esc(r.content || '')}</textarea>
      <div class="hint">File: ${esc(r.file)} · Saving creates a backup at .env.larasam.bak.</div>
    </div>
    <div class="modal-foot">
      <button class="btn" id="envSyncNow">Sync with LaraSam</button>
      <span class="spacer"></span>
      <button class="btn" data-close="1">Cancel</button>
      <button class="btn primary" id="envSave">Save .env</button>
    </div>`);
  $('envSyncNow').onclick = async () => {
    const sr = await api.laravelSyncEnv(site.id);
    if (!sr.ok) { toast(sr.message, 'err'); return; }
    const fresh = await api.laravelReadEnv(site.id);
    if (fresh.ok && $('envText')) $('envText').value = fresh.content;
    toast('Synced APP_URL, DB, Mailpit & Redis in .env', 'ok');
  };
  $('envSave').onclick = async () => {
    const wr = await api.laravelWriteEnv({ siteId: site.id, content: $('envText').value });
    if (wr.ok) { toast('Saved .env', 'ok'); closeModal(); }
    else toast(wr.message || 'Could not save .env', 'err');
  };
}

async function snapshotsModal(database) {
  const load = async () => {
    const r = await api.snapList(database);
    const list = (r && r.snapshots) || [];
    openModal(`
      <h3>Database Snapshots · ${esc(database)}</h3>
      <div class="modal-body">
        <div class="field">
          <label>Create new snapshot</label>
          <div class="row">
            <input type="text" id="snapLabel" placeholder="before-migration" />
            <button class="btn primary" id="snapCreate">Save Snapshot</button>
          </div>
          <div class="hint">Saved as a .sql snapshot under data\\snapshots\\${esc(database)}\\</div>
        </div>
        <div class="mig-list" id="snapList">
          ${list.length ? list.map((s) => `
            <div class="mig-row" style="cursor:default">
              <div class="mig-row-main">
                <div class="mig-row-name">${esc(s.label)}</div>
                <div class="mig-row-sub">${esc(new Date(s.createdAt).toLocaleString())} · ${Math.max(1, Math.round(s.bytes / 1024))} KB</div>
              </div>
              <button class="mini-btn" data-snap-restore="${esc(s.file)}">Restore</button>
              <button class="mini-btn ghost" data-snap-del="${esc(s.file)}">Delete</button>
            </div>`).join('') : '<div class="hint" style="padding:8px">No snapshots yet for this database.</div>'}
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" id="snapBack">Back to Database</button>
        <button class="btn" data-close="1">Close</button>
      </div>`);
    $('snapBack').onclick = () => openDatabase(database);
    $('snapCreate').onclick = async () => {
      const btn = $('snapCreate');
      btn.disabled = true; btn.textContent = 'Saving...';
      const label = ($('snapLabel').value || '').trim() || 'snapshot';
      const res = await api.snapCreate({ database, label });
      if (res.ok) { toast('Snapshot "' + res.label + '" saved', 'ok'); load(); }
      else { btn.disabled = false; btn.textContent = 'Save Snapshot'; toast(res.message, 'err'); }
    };
    document.querySelectorAll('[data-snap-restore]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Restoring...';
        const res = await api.snapRestore({ database, file: b.dataset.snapRestore });
        b.disabled = false; b.textContent = 'Restore';
        if (res.ok) toast('Restored ' + database + ' (' + res.ms + ' ms)', 'ok');
        else toast(res.message || 'Restore failed', 'err');
      };
    });
    document.querySelectorAll('[data-snap-del]').forEach((b) => {
      b.onclick = async () => {
        await api.snapRemove({ database, file: b.dataset.snapDel });
        toast('Snapshot deleted', 'ok');
        load();
      };
    });
  };
  await load();
}

async function mcpModal() {
  const cfg = await api.mcpConfig();
  openModal(`
    <h3>AI / MCP Server</h3>
    <div class="modal-body">
      <div class="notice">Connect Cursor, Antigravity, Claude Code, or Windsurf directly to LaraSam so your AI assistant can list sites, read per-site Laravel/Web logs, and inspect MySQL tables.</div>
      <div class="field">
        <label>MCP Server configuration (paste into your AI editor's MCP settings)</label>
        <pre class="vhost" style="max-height:200px;border:1px solid #242a33;border-radius:8px">${esc(cfg.snippet || '')}</pre>
      </div>
      <div class="hint">Exposed tools: <code>larasam_list_sites</code>, <code>larasam_site_logs</code>, <code>larasam_list_databases</code>, <code>larasam_list_tables</code></div>
    </div>
    <div class="modal-foot">
      <button class="btn" data-close="1">Close</button>
      <button class="btn primary" id="mcpCopy">Copy JSON config</button>
    </div>`);
  $('mcpCopy').onclick = async () => {
    await api.copyText(cfg.snippet || '');
    toast('MCP config copied to clipboard', 'ok');
  };
}

async function updateModal() {
  openModal(`
    <h3>Check for updates</h3>
    <div class="modal-body">
      <div class="hint" id="updStatus">Checking GitHub releases (eslamar3y/LaraSam)...</div>
    </div>
    <div class="modal-foot"><button class="btn" data-close="1">Close</button></div>`);
  const r = await api.checkUpdate();
  const body = document.querySelector('#modalBox .modal-body');
  const foot = document.querySelector('#modalBox .modal-foot');
  if (!body || !foot) return;
  if (!r.ok) {
    body.innerHTML = `<div class="notice">Could not check for updates: ${esc(r.message)}</div><div class="hint">Current version: v${esc(r.current)}</div>`;
    return;
  }
  if (!r.hasUpdate) {
    body.innerHTML = `<div class="notice">You are running the latest version: <b>v${esc(r.current)}</b> (latest on GitHub: v${esc(r.latest)}).</div>`;
    return;
  }
  body.innerHTML = `
    <div class="notice">New version available: <b>v${esc(r.latest)}</b> (you have v${esc(r.current)}). Extract the new zip over your LaraSam folder — your data\\ and runtime\\ stay intact.</div>
    ${r.notes ? `<pre class="vhost" style="max-height:180px;border:1px solid #242a33;border-radius:8px">${esc(r.notes)}</pre>` : ''}`;
  foot.innerHTML = `<button class="btn" data-close="1">Later</button><button class="btn primary" id="updDownload">Download v${esc(r.latest)}</button>`;
  $('updDownload').onclick = () => api.openExternal(r.downloadUrl || r.releaseUrl);
}

init();
