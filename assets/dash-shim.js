/*
 * Minimal standalone runtime for the dashboard page.
 * Provides the small `dash` API the page scripts use:
 *   dash.data, dash.calc, dash.draw, dash.onData, dash.params,
 *   dash.setParams, dash.resetParams, dash.colors (+ no-op setLink, loader, refresh).
 * Data files are listed in DASH_SOURCES (id -> URL of a JSON array of rows).
 * Filters (params) are mirrored in the URL query string, so a view can be shared as a link.
 */
(function () {
  'use strict';

  const SOURCES = window.DASH_SOURCES || {};
  const DEFAULTS = Object.assign({}, window.DASH_PARAMS || {});

  const store = {};       // id -> {status, data, message}
  const calcs = {};       // id -> {inputs, fn}
  let calcCache = {};     // id -> result, cleared on every render
  const draws = [];       // {name, spec}
  const mounted = new WeakMap(); // element -> {name, made}
  const dataFns = [];
  let params = readParamsFromUrl();
  let scheduled = false;
  let lastWidth = 0;

  // ---------- params ----------
  function readParamsFromUrl() {
    const p = Object.assign({}, DEFAULTS);
    const q = new URLSearchParams(location.search);
    for (const k of Object.keys(DEFAULTS)) {
      if (!q.has(k)) continue;
      const v = q.get(k);
      p[k] = typeof DEFAULTS[k] === 'number' ? Number(v) : v;
    }
    return p;
  }
  function writeParamsToUrl() {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== '' && v != null && v !== DEFAULTS[k]) q.set(k, String(v));
    }
    const s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : '') + location.hash);
  }

  // ---------- data ----------
  function loadSources() {
    for (const [id, url] of Object.entries(SOURCES)) {
      store[id] = { status: 'loading', data: [] };
      fetch(url)
        .then((r) => { if (!r.ok) throw new Error(r.status + ' ' + r.statusText); return r.json(); })
        .then((rows) => {
          const data = Array.isArray(rows) ? rows : (rows && (rows.rows || rows.data)) || [];
          store[id] = { status: 'ok', data, columns: data[0] ? Object.keys(data[0]) : [] };
        })
        .catch((e) => { store[id] = { status: 'error', data: [], message: String(e && e.message || e) }; console.error('[dash] ' + id, e); })
        .finally(schedule);
    }
  }

  function data(id) {
    if (calcs[id]) return calcResult(id);
    return store[id] || { status: 'missing', data: [] };
  }

  function calcResult(id) {
    if (calcCache[id]) return calcCache[id];
    const c = calcs[id];
    const inputs = c.inputs.map(data);
    let res;
    if (inputs.some((d) => d.status === 'error' || d.status === 'missing')) res = { status: 'error', data: null };
    else if (inputs.some((d) => d.status !== 'ok')) res = { status: 'loading', data: null };
    else {
      try {
        const out = c.fn(...inputs.map((d) => d.data));
        res = { status: 'ok', data: out, columns: Array.isArray(out) && out[0] ? Object.keys(out[0]) : [] };
      } catch (e) {
        console.error('[dash] calc ' + id, e);
        res = { status: 'error', data: null, message: String(e && e.message || e) };
      }
    }
    calcCache[id] = res;
    return res;
  }

  // ---------- rendering ----------
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(render);
  }

  function render() {
    scheduled = false;
    calcCache = {};
    for (const fn of dataFns) {
      try { fn(); } catch (e) { console.error('[dash] onData', e); }
    }
    for (const d of draws) runDraw(d);
  }

  function runDraw(d) {
    document.querySelectorAll(`[data-draw="${CSS.escape(d.name)}"]`).forEach((el) => {
      try {
        if (typeof d.spec === 'function') { d.spec(el); return; }
        let m = mounted.get(el);
        if (!m) {
          el.replaceChildren();
          m = { made: d.spec.mount ? d.spec.mount(el) : undefined };
          mounted.set(el, m);
        }
        if (d.spec.update) d.spec.update(el, m.made);
      } catch (e) {
        console.error('[dash] draw ' + d.name, e);
      }
    });
  }

  window.dash = {
    colors: ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)'],
    data,
    calc(id, spec) { calcs[id] = { inputs: spec.inputs || [], fn: spec.fn }; },
    loader() {},
    refresh() {},
    setLink() {},
    params() { return Object.assign({}, params); },
    setParams(obj) {
      let changed = false;
      for (const [k, v] of Object.entries(obj || {})) {
        if (params[k] !== v) { params[k] = v; changed = true; }
      }
      if (changed) { writeParamsToUrl(); schedule(); }
    },
    resetParams() { params = Object.assign({}, DEFAULTS); writeParamsToUrl(); schedule(); },
    onData(fn) { dataFns.push(fn); schedule(); },
    draw(name, spec) {
      if (spec === undefined) {
        const d = draws.find((x) => x.name === name);
        if (d) runDraw(d);
        return;
      }
      draws.push({ name, spec });
      schedule();
    },
  };

  // Re-render on width changes (drawings size themselves from clientWidth)
  const ro = new ResizeObserver(() => {
    const w = document.documentElement.clientWidth;
    if (w !== lastWidth) { lastWidth = w; schedule(); }
  });
  ro.observe(document.documentElement);
  window.addEventListener('popstate', () => { params = readParamsFromUrl(); schedule(); });

  loadSources();
})();
