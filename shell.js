/* Maybe UI — shared desktop shell.
 *
 * A repo (maybe-personal / maybe-newdi) supplies `window.MaybeConfig` BEFORE this script runs,
 * then registers feature plugins. The shell owns the chrome: header tabs, the desktop tile grid,
 * per-app sections (screen / log viewer), the alerts bell, routing and the 3s poll loop.
 *
 *   window.MaybeConfig = {
 *     title:        '메이비',                    // shown in <title> and toasts
 *     appsUrl:      '/api/apps',                 // app list endpoint (default)
 *     greetingSub:  '앱을 누르면 켜지며 열려요',   // desktop sub-line
 *     appIcons:     { home:{g:['#0ea371','#34d399'], svg:'…'}, … },
 *     routeAlias:   id => id==='net' ? 'settings' : null,   // optional legacy-path remap
 *     alertAddHtml: alApp => '…',                // optional alerts "add a to-do" form
 *     plugins:      [ sharePlugin, settingsPlugin ],
 *   };
 *
 * A plugin is a plain object — every field but `id` is optional:
 *   {
 *     id:'share', navSide:'left'|'right',
 *     navHtml(){…},        // a header <a data-id="share"> tab (string)
 *     sectionHtml(){…},    // inner HTML of <section id="s-share">
 *     onOpen(){…},         // called each time the section is routed to (wire your own listeners here)
 *     onClick(e){…},       // delegated click handler bound to the plugin's <section>
 *     deskTile(){…},       // an extra tile on the desktop grid (string)
 *     init(){…},           // called once, right after the shell builds
 *     onAlertGo(rest){…},  // an alert's "보기 →" link points at this plugin (/<id><rest>); runs before routing
 *   }
 * App extras ({key,label,whenRunning}) are tile buttons; whenRunning:false keeps one usable while the app is off.
 * Plugins talk back through the exposed Maybe.* surface (Maybe.$, Maybe.go, Maybe.toast, …).
 */
window.Maybe = (function () {
  const cfg = Object.assign({
    title: '메이비', appsUrl: '/api/apps', greetingSub: '앱을 누르면 켜지며 열려요',
    appIcons: {}, routeAlias: null, alertAddHtml: null, plugins: [],
  }, window.MaybeConfig || {});

  const H = { 'X-Manager': '1', 'Content-Type': 'application/json' };
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let apps = [], cur = null, built = false;
  const logPick = {};            // chosen log per app
  const view = {};               // apps with a screen: 'page' | 'log'
  const wasRunning = {};
  const prevRun = {};            // was it running just before (to decide where to go when a tab closes)
  const subPath = {};            // embedded-screen sub-path per app
  const plugins = cfg.plugins.slice();
  const APP_ICON = Object.assign({}, cfg.appIcons);
  const pluginById = id => plugins.find(p => p.id === id);

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500);
  }

  async function poll() {
    try { apps = await (await fetch(cfg.appsUrl)).json(); }
    catch { toast(`${cfg.title} 서버에 연결되지 않아요`); return; }
    if (!built) build();
    apps.forEach(update);
  }

  function build() {
    built = true;
    const navLeft = plugins.filter(p => p.navHtml && p.navSide !== 'right').map(p => p.navHtml()).join('');
    const navRight = plugins.filter(p => p.navHtml && p.navSide === 'right').map(p => p.navHtml()).join('');
    $('#nav').innerHTML = navLeft
      + apps.map(a => `<a href="/${a.id}" data-id="${a.id}" hidden><span class="dot run"></span>${esc(a.name)}</a>`).join('')
      + navRight;
    document.addEventListener('click', e => {
      const a = e.target.closest('a[data-id]'); if (!a) return;
      e.preventDefault(); go(a.dataset.id, true);
    });
    $('#main').innerHTML = `<section id="s-all">${allHtml()}</section>`
      + plugins.map(p => `<section id="s-${p.id}">${p.sectionHtml ? p.sectionHtml() : ''}</section>`).join('')
      + apps.map(a => `<section id="s-${a.id}">${sectionHtml(a)}</section>`).join('')
      + `<section id="s-alerts">${alShell()}</section>`;
    $('#s-alerts').addEventListener('click', alClick);
    $('#s-all').addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (b) { doAction(apps.find(x => x.id === b.closest('[data-row]').dataset.row), b.dataset.act, b); return; }
      const f = e.target.closest('[data-open]');
      if (f) { e.preventDefault(); openApp(f.dataset.open); }
    });
    plugins.forEach(p => { if (p.onClick) $(`#s-${p.id}`).addEventListener('click', p.onClick); });
    apps.forEach(a => {
      logPick[a.id] = a.logs[0]?.key;
      view[a.id] = a.embed ? 'page' : 'log';
      const s = $(`#s-${a.id}`);
      s.addEventListener('click', e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        const act = b.dataset.act;
        if (act === 'log') { logPick[a.id] = b.dataset.key; markChips(a.id); loadLog(a.id); }
        else if (act === 'refresh') loadLog(a.id);
        else if (act === 'view') { view[a.id] = b.dataset.v; showView(a.id); }
        else if (act === 'start' || act === 'stop') doAction(a, act, b);
      });
      markChips(a.id); showView(a.id);
    });
    plugins.forEach(p => p.init && p.init());
    const start = location.pathname.split('/')[1] || '';
    const rest = location.pathname.slice(1 + start.length) + location.search;
    if (apps.some(a => a.id === start && a.embed) && rest && rest !== '/') subPath[start] = rest;
    go(resolveRoute(start), false);
  }

  function resolveRoute(id) {
    if (cfg.routeAlias) { const r = cfg.routeAlias(id); if (r) id = r; }
    if (apps.some(a => a.id === id) || id === 'alerts' || pluginById(id)) return id;
    return 'all';
  }

  // Embedded-screen path sync (12-03): an app posts {type:'path', path} when its screen changes.
  const fullPath = id => id === 'all' ? '/' : `/${id}${subPath[id] || ''}`;
  window.addEventListener('message', e => {
    if (e.data?.type !== 'path') return;
    const a = apps.find(x => x.embed && new URL(x.embed).origin === e.origin);
    if (!a) return;
    const p = String(e.data.path || '/');
    subPath[a.id] = p === '/' ? '' : p;
    if (cur === a.id && location.pathname + location.search !== fullPath(a.id)) history.replaceState(null, '', fullPath(a.id));
  });

  // ---------- 🖥 Desktop (all): apps as icon tiles ----------
  const ICON_FALLBACK = { g: ['#64748b', '#94a3b8'], svg: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/></svg>' };
  const PWR_SVG = '<svg viewBox="0 0 24 24"><path d="M12 3.5v8"/><path d="M6.8 6.8a7.5 7.5 0 1 0 10.4 0"/></svg>';
  function tileIcon(id) { const i = APP_ICON[id] || ICON_FALLBACK; return `<span class="ticon" style="--g1:${i.g[0]};--g2:${i.g[1]}">${i.svg}</span>`; }

  function appTile(a) {
    return `<div class="tile" data-row="${a.id}">
        ${a.canStop ? `<button class="tpow" data-act="stop" title="끄기" hidden>${PWR_SVG}</button>` : ''}
        <a class="tface" href="/${a.id}" data-open="${a.id}">
          ${tileIcon(a.id)}
          <b class="tname">${esc(a.name)}</b>
          <span class="tsub">${esc(a.detail)}</span>
          <span class="tpill" data-role="pill"><span class="dot"></span><span></span></span>
        </a>
        ${a.extras.length ? `<div class="textra${a.extras.some(x => x.whenRunning === false) ? ' always' : ''}">${a.extras.map(x =>
          `<button class="btn" data-act="${x.key}" data-extra="${x.whenRunning === false ? 0 : 1}">${esc(x.label)}</button>`).join('')}</div>` : ''}
      </div>`;
  }

  function allHtml() {
    const h = new Date().getHours();
    const hi = h < 6 ? '늦은 밤이에요' : h < 11 ? '좋은 아침이에요' : h < 18 ? '좋은 오후예요' : '좋은 저녁이에요';
    const tiles = plugins.filter(p => p.deskTile).map(p => p.deskTile()).join('') + apps.map(appTile).join('');
    return `<div class="desk">
      <div class="desk-h"><h1>${hi}</h1><p>${esc(cfg.greetingSub)}</p></div>
      <div class="grid">${tiles}</div>
    </div>`;
  }

  // Click an icon: if off, turn on while opening; if on, just open.
  function openApp(id) {
    const a = apps.find(x => x.id === id);
    if (a && a.installed && !a.running && a.canStart) {
      fetch(`/api/apps/${id}/start`, { method: 'POST', headers: H })
        .then(r => r.json()).then(r => { if (!r.ok) toast(r.message || '못 켰어요'); })
        .catch(() => toast('요청을 보내지 못했어요'));
      toast(`${a.name} 켜는 중…`);
      setTimeout(poll, 600); setTimeout(poll, 2500);
    }
    go(id, true);
  }

  function sectionHtml(a) {
    const logs = !a.logs.length ? '' : `<div class="panel log"><div class="panel-head">
        ${a.logs.map(l => `<button class="chip" data-act="log" data-key="${l.key}">${esc(l.label)}</button>`).join('')}
        <span class="grow"></span><span class="small" data-role="when"></span>
        <button class="btn" data-act="refresh">새로고침</button></div><pre data-role="log"></pre></div>`;
    const bar = `<div class="bar">
        <div><h2>${esc(a.name)}</h2><div class="proj">${esc(a.project)}</div></div>
        <div class="state" data-role="state"><span class="dot"></span><span></span></div>
        <span class="grow"></span>
        ${a.embed && a.logs.length ? `<div class="view-switch"><button class="chip" data-act="view" data-v="page">화면</button><button class="chip" data-act="view" data-v="log">기록</button></div>` : ''}
      </div>`;
    if (a.embed) return bar + `<div class="panel page"><iframe data-role="frame" title="${esc(a.name)}"></iframe>
        <div class="off" data-role="offmsg" hidden><div><b>지금 꺼져 있어요</b>켜면 여기 화면이 떠요.<br><button class="btn primary" data-act="start" style="margin-top:10px">켜기</button></div></div></div>` + logs;
    return bar + (logs || `<div class="panel"><div class="off"><div><b>${esc(a.detail || '')}</b></div></div></div>`);
  }

  function go(id, push) {
    cur = id;
    document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.id === id));
    document.querySelectorAll('section').forEach(s => s.classList.toggle('on', s.id === `s-${id}`));
    $('#bell').classList.toggle('on', id === 'alerts');
    if (push) history.pushState(null, '', fullPath(id));
    const a = apps.find(x => x.id === id);
    document.title = id === 'alerts' ? `알림 · ${cfg.title}` : a ? `${a.name} · ${cfg.title}` : cfg.title;
    if (id === 'alerts') al ? renderAlerts() : loadAlerts();
    const p = pluginById(id); if (p && p.onOpen) p.onOpen();
    if (a && view[id] === 'log') loadLog(id);
  }
  window.onpopstate = () => {
    let id = location.pathname.split('/')[1] || '';
    go(resolveRoute(id), false);
  };

  function update(a) {
    $(`nav a[data-id="${a.id}"]`).hidden = !a.running;
    if (prevRun[a.id] && !a.running && cur === a.id) go('all', true);
    prevRun[a.id] = a.running;
    const s = $(`#s-${a.id}`), tile = $(`#s-all [data-row="${a.id}"]`);
    const sst = $('[data-role="state"]', s);
    if (sst) {
      sst.classList.toggle('run', a.running);
      $('.dot', sst).classList.toggle('run', a.running);
      $('span:last-child', sst).textContent = !a.installed ? '설치되지 않음' : (a.running ? a.on : a.off) + (a.detail ? ' · ' + a.detail : '');
    }
    if (tile) {
      tile.classList.toggle('run', a.running);
      tile.classList.toggle('off', a.installed && !a.running);
      tile.classList.toggle('na', !a.installed);
      const pill = $('[data-role="pill"]', tile);
      if (pill) $('span:last-child', pill).textContent = !a.installed ? '없음' : a.running ? '켜짐' : '꺼짐';
      const stop = $('[data-act="stop"]', tile);
      if (stop) stop.hidden = !a.running;
      tile.querySelectorAll('[data-extra="1"]').forEach(b => b.disabled = !a.running);
    }
    if (a.embed) {
      const f = $('[data-role="frame"]', s);
      if (a.running && (!wasRunning[a.id] || !f.src)) setTimeout(() => { f.src = a.embed.replace(/\/$/, '') + (subPath[a.id] || '/'); }, wasRunning[a.id] === false ? 1500 : 0);
      if (!a.running) f.removeAttribute('src');
      wasRunning[a.id] = a.running;
      showView(a.id);
    }
  }

  function showView(id) {
    const a = apps.find(x => x.id === id), s = $(`#s-${id}`);
    if (!a.embed) return;
    const page = view[id] === 'page';
    s.querySelectorAll('[data-act="view"]').forEach(b => b.classList.toggle('on', b.dataset.v === view[id]));
    const log = $('.panel.log', s);
    $('.panel.page', s).style.display = page || !log ? '' : 'none';
    if (!log) return showFrame(s, a);
    log.style.display = page ? 'none' : '';
    showFrame(s, a);
    if (!page && cur === id && !$('[data-role="log"]', s).textContent) loadLog(id);
  }

  function showFrame(s, a) {
    $('[data-role="frame"]', s).hidden = !a.running;
    $('[data-role="offmsg"]', s).hidden = a.running;
  }

  function markChips(id) {
    $(`#s-${id}`).querySelectorAll('[data-act="log"]').forEach(b => b.classList.toggle('on', b.dataset.key === logPick[id]));
  }

  async function loadLog(id) {
    const key = logPick[id]; if (!key) return;
    const s = $(`#s-${id}`), pre = $('[data-role="log"]', s), when = $('[data-role="when"]', s);
    const a = apps.find(x => x.id === id), live = a.logs.find(l => l.key === key)?.live;
    if (!pre.textContent) pre.textContent = '읽는 중…';
    when.textContent = '읽는 중…';
    try {
      const r = await fetch(`/api/apps/${id}/logs/${key}`);
      const text = await r.text();
      if (logPick[id] !== key) return;
      const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
      pre.textContent = text;
      if (live && (atBottom || pre.dataset.key !== key)) pre.scrollTop = pre.scrollHeight;
      else if (pre.dataset.key !== key) pre.scrollTop = 0;
      pre.dataset.key = key;
      when.textContent = new Date().toLocaleTimeString('ko-KR') + (live ? ' · 5초마다' : '');
    } catch { when.textContent = '못 읽음'; }
  }

  setInterval(() => {
    if (document.hidden || !cur || view[cur] !== 'log') return;
    const a = apps.find(x => x.id === cur);
    if (a?.logs.find(l => l.key === logPick[cur])?.live) loadLog(cur);
  }, 5000);

  async function doAction(a, act, btn) {
    if (act === 'stop' && !confirm(`${a.name}을(를) 끌까요?`)) return;
    btn.disabled = true;
    try {
      const r = await (await fetch(`/api/apps/${a.id}/${act}`, { method: 'POST', headers: H })).json();
      if (!r.ok) toast(r.message || '못 했어요');
      else toast(`${a.name}: ${btn.textContent} 요청을 보냈어요`);
    } catch { toast('요청을 보내지 못했어요'); }
    setTimeout(poll, 600); setTimeout(poll, 2500);
  }

  // ---------- 🔔 Alerts (shared infra) ----------
  let al = null, alApp = 'all';
  const alOpen = a => !a.closed && !a.later;

  function alShell() {
    return `<div class="bar"><div><h2>🔔 알림</h2><div class="proj">앱마다 챙길 것을 한곳에 · 기한 있는 것은 7일 전부터 보여요</div></div>
      <span class="grow"></span><button class="btn" data-al="reload">새로고침</button></div>
      <div class="panel-head al-filter" id="al-filter"></div>
      <div class="al-wrap"><div class="al-in" id="al-body"><div class="al-empty">읽는 중…</div></div></div>`;
  }

  async function loadAlerts() {
    try { al = await (await fetch('/api/alerts?all=1')).json(); }
    catch { al = { ok: false, alerts: [], sources: [] }; }
    bellCount();
    if (cur === 'alerts') renderAlerts();
    alToast();
  }

  function bellCount() {
    const open = (al?.alerts || []).filter(alOpen), b = $('#bell');
    b.querySelector('.n')?.remove();
    if (open.length) b.insertAdjacentHTML('beforeend', `<span class="n">${open.length}</span>`);
    b.classList.toggle('over', open.some(a => a.kind === 'over'));
    b.title = open.length ? `알림 ${open.length}개` : '알림';
  }

  function alCard(a) {
    const cls = a.closed ? 'closed' : a.kind === 'over' ? 'over' : a.kind === 'todo' ? 'todo' : a.days != null && a.days <= 3 ? 'soon' : '';
    const dd = a.days == null ? '' : `<span class="dday ${a.days < 0 ? 'over' : a.days <= 3 ? 'soon' : ''}">${a.days < 0 ? -a.days + '일 지남' : a.days === 0 ? '오늘' : 'D-' + a.days}</span>`;
    const x = !a.closable ? '' : a.closed
      ? `<button class="al-x" data-al="undo" data-app="${esc(a.app)}" data-key="${esc(a.key)}" title="다시 보이기">↺</button>`
      : `<button class="al-x" data-al="close" data-app="${esc(a.app)}" data-key="${esc(a.key)}" title="닫기 (다시 안 보임)">✕</button>`;
    return `<div class="al-item ${cls}"><div class="al-ic">${esc(a.icon)}</div>
      <div class="al-main"><div class="al-t">${esc(a.title)}</div>${a.body ? `<div class="al-b">${esc(a.body)}</div>` : ''}
        <div class="al-meta">${dd}${a.due ? `<span>기한 ${esc(a.due)}</span>` : ''}<span class="al-app">${esc(a.appName)}</span>
          ${a.link ? `<a class="al-go" href="${esc(a.link)}" data-al="go">보기 →</a>` : ''}</div></div>${x}</div>`;
  }

  function renderAlerts() {
    const all = al?.alerts || [], srcs = al?.sources || [];
    const cnt = id => all.filter(a => alOpen(a) && (id === 'all' || a.app === id)).length;
    $('#al-filter').innerHTML = [['all', '전체'], ...srcs.map(s => [s.app, s.name])]
      .map(([id, n]) => `<button class="chip${alApp === id ? ' on' : ''}" data-al="app" data-app="${esc(id)}">${esc(n)}<span class="c">${cnt(id)}</span></button>`).join('');
    const mine = all.filter(a => alApp === 'all' || a.app === alApp), open = mine.filter(alOpen);
    const over = open.filter(a => a.kind === 'over'), due = open.filter(a => a.kind === 'due'), todo = open.filter(a => a.kind === 'todo');
    const later = mine.filter(a => a.later && !a.closed), closed = mine.filter(a => a.closed);
    const bad = srcs.filter(s => !s.ok && (alApp === 'all' || s.app === alApp));
    const sec = (title, sub, list, empty) => `<div class="al-sec">${title}<span class="small">${sub}</span></div>`
      + (list.map(alCard).join('') || `<div class="al-empty">${empty}</div>`);
    const addHtml = cfg.alertAddHtml ? (cfg.alertAddHtml(alApp) || '') : '';
    $('#al-body').innerHTML =
      bad.map(s => `<div class="al-item over"><div class="al-ic">⚠</div><div class="al-main"><div class="al-t">${esc(s.name)} 알림을 읽지 못했어요</div><div class="al-b">${esc(s.message || '')}</div></div></div>`).join('')
      + (over.length ? sec('⏰ 기한 지남', `${over.length}개 · 바로 챙겨 주세요`, over, '') : '')
      + sec('📅 다가오는 기한', `${due.length}개 · 7일 안`, due, '7일 안에 다가온 기한이 없어요')
      + sec('📌 할 일', `${todo.length}개`, todo, '챙길 할 일이 없어요 👍')
      + (later.length ? `<details class="al-more"><summary>앞으로 올 기한 ${later.length}개</summary>${later.map(alCard).join('')}</details>` : '')
      + addHtml
      + (closed.length ? `<details class="al-more"><summary>닫은 알림 ${closed.length}개</summary>${closed.map(alCard).join('')}</details>` : '');
  }

  async function alPost(path, body) {
    try {
      const r = await (await fetch(path, { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
      if (!r.ok) { toast(r.message || '못 했어요'); return false; }
      return true;
    } catch { toast('요청을 보내지 못했어요'); return false; }
  }

  async function alClick(e) {
    const b = e.target.closest('[data-al]'); if (!b) return;
    const act = b.dataset.al;
    if (act === 'reload') return loadAlerts();
    if (act === 'app') { alApp = b.dataset.app; return renderAlerts(); }
    if (act === 'go') { e.preventDefault(); e.stopPropagation(); return alGo(b.getAttribute('href')); }
    if (act === 'close' || act === 'undo') {
      b.disabled = true;
      if (await alPost('/api/alerts/dismiss', { app: b.dataset.app, key: b.dataset.key, undo: act === 'undo' })) toast(act === 'undo' ? '다시 보여요' : '닫았어요');
      return loadAlerts();
    }
    if (act === 'add') {
      const f = $('#al-form');
      b.disabled = true;
      const ok = await alPost('/api/alerts/note', { title: f.elements.t.value, body: f.elements.b.value, due: f.elements.d.value });
      b.disabled = false;
      if (ok) { toast('더했어요'); loadAlerts(); }
    }
  }

  function alToast() {
    const today = new Date().toLocaleDateString('sv');
    if (!al || localStorage.getItem('alToastDay') === today) return;
    const open = al.alerts.filter(alOpen);
    localStorage.setItem('alToastDay', today);
    if (!open.length) return;
    const el = document.createElement('div'); el.className = 'al-toast';
    el.innerHTML = `<button class="al-x" title="닫기">✕</button><b>🔔 챙길 것 ${open.length}개</b>`
      + open.slice(0, 3).map(a => `<div>${esc(a.icon)} ${esc(a.title)}</div>`).join('') + (open.length > 3 ? `<div class="small">외 ${open.length - 3}개</div>` : '');
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); };
    el.querySelector('.al-x').onclick = e => { e.stopPropagation(); close(); };
    el.onclick = () => { close(); go('alerts', true); };
    setTimeout(close, 15000);
  }

  function alGo(link) {
    const id = link.split('/')[1], rest = link.slice(1 + id.length), a = apps.find(x => x.id === id);
    const p = pluginById(id);
    if (p) { if (p.onAlertGo) p.onAlertGo(rest); return go(id, true); }
    if (!a) return;
    if (a.embed && rest) {
      subPath[id] = rest;
      view[id] = 'page'; showView(id);
      if (a.running) $(`#s-${id} [data-role="frame"]`).src = a.embed.replace(/\/$/, '') + rest;
    }
    go(id, true);
  }

  function start() {
    poll();
    setInterval(() => { if (!document.hidden) poll(); }, 3000);
    loadAlerts();
    setInterval(() => { if (!document.hidden) loadAlerts(); }, 60000);
  }

  return {
    register: p => plugins.push(p),
    start, go, poll, toast, loadLog, showView,
    $, esc, H, cfg,
    get apps() { return apps; }, get cur() { return cur; },
    subPath, view, APP_ICON, tileIcon,
  };
})();
