(function () {
  'use strict';

  const UNKNOWN_ACTOR_TEXT = 'Unknown / not supplied by event source';
  const NO_BEFORE_TEXT = 'Previous values unavailable';
  const TOKEN_KEY = 'ml_jwt_token';

  const istFmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
    hour12: false,
  });

  const state = {
    token: sessionStorage.getItem(TOKEN_KEY) || '',
    user: null,
    stores: [],
    cursorStack: [null], // index = pageIndex, value = cursor to fetch that page
    pageIndex: 0,
    nextCursor: null,
    liveOn: false,
    sseAbort: null,
    lastFocused: null,
  };

  const $ = (id) => document.getElementById(id);

  function fmtIst(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : `${istFmt.format(d)} IST`;
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = String(v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function formatVal(v) {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'object') return JSON.stringify(v, null, 2);
    return String(v);
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { ...opts, headers });
    if (res.status === 401 && path !== '/api/auth/login') {
      logout();
      throw new Error('Session expired. Please sign in again.');
    }
    if (!res.ok) {
      let msg = `Request failed (${res.status})`;
      try {
        const j = await res.json();
        if (j?.error?.message) msg = j.error.message;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res;
  }

  function showError(msg) {
    const b = $('status-banner');
    if (!msg) { b.hidden = true; b.textContent = ''; return; }
    b.textContent = msg;
    b.hidden = false;
  }

  function getFilters() {
    const p = new URLSearchParams();
    const map = [
      ['store_id', $('f-store').value],
      ['from', $('f-from').value],
      ['to', $('f-to').value],
      ['category', $('f-category').value],
      ['action', $('f-action').value],
      ['actor_type', $('f-actor').value],
      ['q', $('f-q').value.trim()],
    ];
    for (const [k, v] of map) if (v) p.set(k, v);
    return p;
  }

  // ---- Auth ----
  async function login(email, password) {
    const errEl = $('login-error');
    errEl.hidden = true;
    const btn = $('login-submit');
    btn.disabled = true;
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      state.token = data.token;
      sessionStorage.setItem(TOKEN_KEY, data.token);
      await bootAuthenticated();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  function logout() {
    stopLive();
    state.token = '';
    state.user = null;
    sessionStorage.removeItem(TOKEN_KEY);
    $('app-view').hidden = true;
    $('login-view').hidden = false;
    closeDrawer();
  }

  async function bootAuthenticated() {
    const meRes = await api('/api/auth/me');
    state.user = await meRes.json();
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    $('user-chip').textContent = `${state.user.email} (${state.user.role})`;
    $('export-btn').hidden = state.user.role !== 'admin';

    const storesRes = await api('/api/stores');
    const storesJson = await storesRes.json();
    state.stores = storesJson.data || [];
    const sel = $('f-store');
    sel.replaceChildren(el('option', { value: '', text: `All accessible stores (${state.stores.length})` }));
    for (const s of state.stores) {
      sel.appendChild(el('option', { value: s.id, text: `${s.store_name} (${s.shop_domain})` }));
    }

    resetPagination();
    await Promise.all([loadSummary(), loadActivities()]);
  }

  // ---- Summary ----
  async function loadSummary() {
    try {
      const p = new URLSearchParams();
      for (const k of ['store_id', 'from', 'to']) {
        const v = getFilters().get(k);
        if (v) p.set(k, v);
      }
      const res = await api(`/api/activities/summary?${p.toString()}`);
      const s = await res.json();
      $('stat-total').textContent = String(s.total ?? 0);
      $('stat-stores').textContent = `${(s.by_store || []).length} store(s) with events`;
      $('stat-unknown').textContent = String(s.unknown_actor_count ?? 0);
      const topCat = s.by_category?.[0];
      const topAct = s.by_action?.[0];
      $('stat-top-category').textContent = topCat ? `${topCat.key} (${topCat.count})` : '—';
      $('stat-top-action').textContent = topAct ? `Top action: ${topAct.key} (${topAct.count})` : 'No activity yet';

      const spark = $('stat-sparkline');
      spark.replaceChildren();
      const bars = s.last_24h || [];
      const max = Math.max(1, ...bars.map((b) => b.count));
      let sum24 = 0;
      for (const b of bars) {
        sum24 += b.count;
        const pct = b.count ? Math.max(12, Math.round((b.count / max) * 100)) : 6;
        const bar = el('span', {
          className: `sparkline__bar${b.count ? '' : ' sparkline__bar--zero'}`,
          title: `${fmtIst(b.hour_utc)}: ${b.count} event(s)`,
        });
        bar.style.height = `${pct}%`;
        spark.appendChild(bar);
      }
      $('stat-24h-total').textContent = `${sum24} event(s) in last 24h`;
    } catch (err) {
      showError(err.message);
    }
  }

  // ---- Activities Table ----
  function resetPagination() {
    state.cursorStack = [null];
    state.pageIndex = 0;
    state.nextCursor = null;
  }

  function renderActorCell(a) {
    const isUnknown = a.actor_type === 'unknown' || (!a.actor_display && a.actor_type === 'unknown');
    const primary = isUnknown
      ? UNKNOWN_ACTOR_TEXT
      : (a.actor_display || (a.actor_type.startsWith('staff_or') ? 'Staff or collaborator (unnamed)' : a.actor_type));
    const badges = el('div', { className: 'badges' },
      el('span', { className: `badge ${isUnknown ? 'badge--warn' : 'badge--neutral'}`, text: a.actor_type }),
    );
    if (a.flags?.includes('incomplete_attribution')) {
      badges.appendChild(el('span', { className: 'badge badge--warn', text: 'Incomplete attribution' }));
    }
    return el('td', null,
      el('div', { className: 'cell-title', text: primary }),
      badges,
    );
  }

  function renderFlags(a) {
    const wrap = el('div', { className: 'badges' });
    if (a.is_simulated) wrap.appendChild(el('span', { className: 'badge badge--sim', text: 'Simulated' }));
    if (a.flags?.includes('high_risk')) wrap.appendChild(el('span', { className: 'badge badge--danger', text: 'High risk' }));
    if (a.flags?.includes('outside_approved_window')) wrap.appendChild(el('span', { className: 'badge badge--warn', text: 'Outside deploy window' }));
    if (a.is_out_of_order) wrap.appendChild(el('span', { className: 'badge badge--warn', text: 'Out of order' }));
    return wrap.childNodes.length ? wrap : null;
  }

  async function loadActivities() {
    showError('');
    const tbody = $('activities-body');
    tbody.replaceChildren(el('tr', null, el('td', { colspan: '6', className: 'empty-cell', text: 'Loading activities…' })));

    const p = getFilters();
    p.set('limit', '25');
    const cursor = state.cursorStack[state.pageIndex];
    if (cursor) p.set('cursor', cursor);

    try {
      const res = await api(`/api/activities?${p.toString()}`);
      const json = await res.json();
      const rows = json.data || [];
      state.nextCursor = json.next_cursor || null;

      $('page-info').textContent = `Page ${state.pageIndex + 1} · showing ${rows.length} record(s)`;
      $('prev-page').disabled = state.pageIndex === 0;
      $('next-page').disabled = !state.nextCursor;

      if (!rows.length) {
        tbody.replaceChildren(el('tr', null, el('td', { colspan: '6', className: 'empty-cell', text: 'No activities match the current filters.' })));
        return;
      }

      const frag = document.createDocumentFragment();
      for (const a of rows) {
        const tr = el('tr', {
          className: `activity-row${a.actor_type === 'unknown' ? ' activity-row--unknown' : ''}`,
          tabindex: '0',
          'aria-label': `View details for ${a.description}`,
          onClick: () => openDetail(a.id),
          onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(a.id); } },
        },
          el('td', null,
            el('div', { className: 'cell-title', text: a.store_name }),
            el('div', { className: 'cell-sub mono', text: a.shop_domain }),
          ),
          el('td', null,
            el('div', { className: 'cell-title', text: a.description }),
            el('div', { className: 'cell-sub', text: `${a.resource_type}${a.resource_name ? ` · ${a.resource_name}` : ''}${a.resource_id ? ` (#${a.resource_id})` : ''}` }),
            renderFlags(a),
          ),
          renderActorCell(a),
          el('td', null,
            el('div', { className: 'cell-title', text: a.category }),
            el('div', { className: 'cell-sub', text: a.action }),
          ),
          el('td', { className: 'ts-cell', text: fmtIst(a.event_timestamp_utc) }),
          el('td', null,
            el('div', { className: 'cell-title', text: a.surface || 'Unknown' }),
            el('div', { className: 'cell-sub mono', text: a.source }),
          ),
        );
        frag.appendChild(tr);
      }
      tbody.replaceChildren(frag);
    } catch (err) {
      showError(err.message);
      tbody.replaceChildren(el('tr', null, el('td', { colspan: '6', className: 'empty-cell', text: 'Failed to load activities.' })));
    }
  }

  // ---- Detail Drawer ----
  function renderDiffSection(a) {
    const sec = el('section', { className: 'detail-section' }, el('h3', { text: 'Before / After Changes' }));
    if (a.before_after_note) {
      sec.appendChild(el('p', { className: 'alert alert--warn', text: a.before_after_note }));
    }
    const changed = a.changed_fields || [];
    const prev = a.previous_values;
    const next = a.updated_values;

    if (changed.length && prev && next) {
      const table = el('table', { className: 'diff-table' },
        el('thead', null, el('tr', null, el('th', { text: 'Field' }), el('th', { text: 'Previous' }), el('th', { text: 'Updated' }))),
      );
      const tb = el('tbody');
      for (const f of changed) {
        tb.appendChild(el('tr', null,
          el('td', { className: 'mono', text: f }),
          el('td', { className: 'diff-prev', text: formatVal(prev[f]) }),
          el('td', { className: 'diff-next', text: formatVal(next[f]) }),
        ));
      }
      table.appendChild(tb);
      sec.appendChild(table);
    } else if (prev && !next) {
      sec.appendChild(el('p', { className: 'muted', text: 'Last known snapshot before deletion:' }));
      sec.appendChild(el('pre', { className: 'json-box', text: JSON.stringify(prev, null, 2) }));
    } else if (next && !prev) {
      if (!a.before_after_note) {
        sec.appendChild(el('p', { className: 'alert alert--warn', text: NO_BEFORE_TEXT }));
      }
      sec.appendChild(el('p', { className: 'muted', text: 'Recorded values:' }));
      sec.appendChild(el('pre', { className: 'json-box', text: JSON.stringify(next, null, 2) }));
    } else if (!a.before_after_note) {
      sec.appendChild(el('p', { className: 'muted', text: NO_BEFORE_TEXT }));
    }
    return sec;
  }

  async function openDetail(id) {
    state.lastFocused = document.activeElement;
    $('drawer-backdrop').hidden = false;
    $('detail-drawer').hidden = false;
    $('drawer-title').textContent = 'Loading…';
    $('drawer-body').replaceChildren(el('p', { className: 'muted', text: 'Fetching activity details…' }));
    $('drawer-close').focus();

    try {
      const res = await api(`/api/activities/${id}`);
      const { data: a } = await res.json();
      $('drawer-eyebrow').textContent = `${a.store_name} · ${a.category} / ${a.action}`;
      $('drawer-title').textContent = a.description;

      const body = $('drawer-body');
      body.replaceChildren();

      const flagRow = renderFlags(a);
      if (flagRow) body.appendChild(flagRow);

      // Overview
      const actorText = a.actor_type === 'unknown'
        ? UNKNOWN_ACTOR_TEXT
        : (a.actor_display || (a.actor_type.startsWith('staff_or') ? 'Staff or collaborator (unnamed)' : a.actor_type));

      const kv = el('dl', { className: 'kv-grid' },
        el('dt', { text: 'Store' }), el('dd', { text: `${a.store_name} (${a.shop_domain})` }),
        el('dt', { text: 'Resource' }), el('dd', { text: `${a.resource_type}${a.resource_name ? ` · ${a.resource_name}` : ''}${a.resource_id ? ` (${a.resource_id})` : ''}` }),
        el('dt', { text: 'Actor' }), el('dd', { text: `${actorText} [${a.actor_type}]` }),
        el('dt', { text: 'Source / Surface' }), el('dd', { text: `${a.surface} (${a.source})` }),
        el('dt', { text: 'Event Time (IST)' }), el('dd', { text: fmtIst(a.event_timestamp_utc) }),
        el('dt', { text: 'Event Time (UTC)' }), el('dd', { className: 'mono', text: a.event_timestamp_utc }),
        el('dt', { text: 'Received (IST)' }), el('dd', { text: fmtIst(a.received_at_utc) }),
        el('dt', { text: 'Ingest Delay' }), el('dd', { text: a.ingest_delay_seconds !== null ? `${a.ingest_delay_seconds}s` : '—' }),
        el('dt', { text: 'Processing Delay' }), el('dd', { text: a.processing_delay_seconds !== null ? `${a.processing_delay_seconds}s` : '—' }),
      );
      body.appendChild(el('section', { className: 'detail-section' }, el('h3', { text: 'Event Metadata' }), kv));

      if (a.attribution_note) {
        body.appendChild(el('section', { className: 'detail-section' },
          el('h3', { text: 'Attribution Note' }),
          el('p', { className: 'alert alert--warn', text: a.attribution_note }),
        ));
      }

      body.appendChild(renderDiffSection(a));

      if (a.delivery) {
        const d = a.delivery;
        body.appendChild(el('section', { className: 'detail-section' },
          el('h3', { text: 'Webhook Delivery' }),
          el('dl', { className: 'kv-grid' },
            el('dt', { text: 'Topic' }), el('dd', { className: 'mono', text: d.topic }),
            el('dt', { text: 'Delivery ID' }), el('dd', { className: 'mono', text: d.delivery_id }),
            el('dt', { text: 'API Version' }), el('dd', { className: 'mono', text: d.api_version || '—' }),
            el('dt', { text: 'Status / Retries' }), el('dd', { text: `${d.processing_status} (${d.retry_count} retries)` }),
          ),
        ));
      }

      if (a.raw_payload_redacted) {
        const det = el('details', null,
          el('summary', { className: 'muted', text: 'View redacted payload (JSON)' }),
          el('pre', { className: 'json-box', text: JSON.stringify(a.raw_payload_redacted, null, 2) }),
        );
        body.appendChild(el('section', { className: 'detail-section' }, det));
      }
    } catch (err) {
      $('drawer-body').replaceChildren(el('p', { className: 'alert alert--error', text: err.message }));
    }
  }

  function closeDrawer() {
    $('drawer-backdrop').hidden = true;
    $('detail-drawer').hidden = true;
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') state.lastFocused.focus();
  }

  // ---- CSV Export ----
  async function exportCsv() {
    try {
      const p = getFilters();
      const res = await api(`/api/activities/export?${p.toString()}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'activities.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showError(err.message);
    }
  }

  // ---- SSE Live Refresh (uses fetch stream so JWT stays in Authorization header, never in URL) ----
  function setLiveUi(on) {
    state.liveOn = on;
    $('live-toggle').setAttribute('aria-pressed', String(on));
    $('live-label').textContent = on ? 'Live: On' : 'Live: Off';
    $('live-dot').className = `status-dot${on ? ' status-dot--on' : ''}`;
  }

  function stopLive() {
    if (state.sseAbort) { state.sseAbort.abort(); state.sseAbort = null; }
    setLiveUi(false);
  }

  async function startLive() {
    stopLive();
    const ac = new AbortController();
    state.sseAbort = ac;
    setLiveUi(true);
    try {
      const res = await fetch('/api/activities/stream', {
        headers: { Authorization: `Bearer ${state.token}` },
        signal: ac.signal,
      });
      if (!res.ok || !res.body) throw new Error('Live stream unavailable');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (buf.includes('event: activity')) {
          buf = '';
          if (state.pageIndex === 0) {
            loadSummary();
            loadActivities();
          }
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') setLiveUi(false);
    }
  }

  // ---- Wire Events ----
  $('login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    login($('login-email').value.trim(), $('login-password').value);
  });
  $('logout-btn').addEventListener('click', logout);
  $('filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    resetPagination();
    loadSummary();
    loadActivities();
  });
  $('reset-filters').addEventListener('click', () => {
    $('filter-form').reset();
    resetPagination();
    loadSummary();
    loadActivities();
  });
  $('refresh-btn').addEventListener('click', () => { loadSummary(); loadActivities(); });
  $('export-btn').addEventListener('click', exportCsv);
  $('live-toggle').addEventListener('click', () => (state.liveOn ? stopLive() : startLive()));
  $('prev-page').addEventListener('click', () => {
    if (state.pageIndex > 0) { state.pageIndex--; loadActivities(); }
  });
  $('next-page').addEventListener('click', () => {
    if (state.nextCursor) {
      state.pageIndex++;
      state.cursorStack[state.pageIndex] = state.nextCursor;
      loadActivities();
    }
  });
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('detail-drawer').hidden) closeDrawer();
  });

  // Boot
  if (state.token) {
    bootAuthenticated().catch(() => logout());
  }
})();

