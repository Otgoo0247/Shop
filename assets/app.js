/* Ойрын дэлгүүр — map of customer stores with "nearest to me" search. */
(function () {
  'use strict';

  const CFG = Object.assign({ osmTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', nearDefault: 10 }, window.APP_CONFIG || {});
  const $ = (id) => document.getElementById(id);
  const mqDesktop = window.matchMedia('(min-width: 900px)');

  const BRAND_COLORS = {
    'Номин': '#e4572e', 'Carrefour': '#2e86de', 'E-mart': '#f2a81d', 'Оргил': '#8e44ad', 'Наран': '#16a085',
    'Ханбүргэдэй': '#c0392b', "O'Resh": '#27ae60', 'BSB': '#d35400', 'Баясах': '#34495e', 'Fresco': '#0fb5ae',
    'Jetro': '#7f6aa8', 'Бусад': '#64748b',
  };
  const brandColor = (b) => BRAND_COLORS[b] || '#64748b';

  const state = {
    stores: [], districts: [], khoroos: [],
    user: null,               // {lat, lon, acc, source: 'gps' | 'manual'}
    lastCalc: null,
    n: Number(CFG.nearDefault) || 10,
    q: '',
    district: '', khoroo: '', brands: new Set(),
    base: 'osm', bounds: true,
    picking: false, selected: null,
    watchId: null, wantFit: false, locating: false,
    sheet: 'peek',
  };

  // ---------- helpers ----------
  const rad = Math.PI / 180;
  function meters(aLat, aLon, bLat, bLon) {
    const s = Math.sin((bLat - aLat) * rad / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin((bLon - aLon) * rad / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(s));
  }
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} м` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} км`);
  const walkMin = (m) => Math.max(1, Math.round((m * 1.3) / 80)); // ~4.8 km/h with a 1.3 street detour factor
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function parseLoc(text) {
    const t = String(text || '');
    const m = t.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) || t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ||
      t.match(/^\s*(-?\d{1,3}\.\d+)[\s,;]+(-?\d{1,3}\.\d+)\s*$/);
    if (!m) return null;
    let a = Number(m[1]), b = Number(m[2]);
    if (Math.abs(a) > 90 && Math.abs(b) <= 90) [a, b] = [b, a];
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
    return [a, b];
  }
  const norm = (s) => String(s || '').toLocaleLowerCase('mn').replace(/[’'`]/g, "'").trim();
  const dirUrl = (s) => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=walking`;
  const placeUrl = (s) => `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lon}`;

  let toastTimer = null;
  function toast(msg) {
    let t = $('toast');
    if (!t) {
      t = el('div', 'banner');
      t.id = 'toast';
      t.setAttribute('role', 'status');
      t.style.whiteSpace = 'normal';
      t.style.maxWidth = 'calc(100vw - 32px)';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // ---------- map ----------
  const map = L.map('map', { zoomControl: false, preferCanvas: true, tap: true }).setView([47.918, 106.917], 12);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
  const zoomCtl = L.control.zoom({ position: 'topright', zoomInTitle: 'Томруулах', zoomOutTitle: 'Жижигрүүлэх' });
  const syncZoomCtl = () => { if (mqDesktop.matches) zoomCtl.addTo(map); else zoomCtl.remove(); };

  const bases = {
    osm: L.tileLayer(CFG.osmTileUrl, {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-ийн оролцогчид',
    }),
    sat: L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
    ]),
  };
  bases.osm.addTo(map);

  map.createPane('bounds');
  map.getPane('bounds').style.zIndex = 350;
  map.getPane('bounds').style.pointerEvents = 'none';

  const khorooLayer = L.geoJSON(null, { pane: 'bounds', interactive: false });
  const districtLayer = L.geoJSON(null, { pane: 'bounds', interactive: false });
  const labelLayer = L.layerGroup();
  const storeLayer = L.layerGroup().addTo(map);
  const rankLayer = L.layerGroup().addTo(map);
  const userLayer = L.layerGroup().addTo(map);

  function boundsStyle() {
    const sat = state.base === 'sat';
    khorooLayer.setStyle((f) => {
      const on = state.district && f.properties.district === state.district;
      const sel = on && state.khoroo === f.properties.khoroo;
      return {
        color: sat ? '#ffffff' : '#334155',
        weight: sel ? 2.5 : 0.8,
        opacity: sel ? 0.95 : sat ? 0.55 : 0.35,
        fill: sel, fillColor: '#1d4ed8', fillOpacity: 0.08,
        dashArray: sel ? null : '3 3',
      };
    });
    districtLayer.setStyle((f) => {
      const on = state.district === f.properties.district;
      return {
        color: on ? '#1d4ed8' : sat ? '#ffffff' : '#0f172a',
        weight: on ? 3 : 1.6,
        opacity: on ? 0.95 : sat ? 0.85 : 0.55,
        fill: on && !state.khoroo, fillColor: '#1d4ed8', fillOpacity: 0.05,
      };
    });
  }
  function syncBounds() {
    const show = state.bounds;
    [khorooLayer, districtLayer].forEach((l) => (show ? l.addTo(map) : l.remove()));
    syncLabels();
    boundsStyle();
  }
  function syncLabels() {
    const z = map.getZoom();
    if (state.bounds && z >= 10 && z <= 13) labelLayer.addTo(map); else labelLayer.remove();
  }
  map.on('zoomend', syncLabels);

  // ---------- sheet (mobile bottom sheet / desktop side panel) ----------
  const sheet = $('sheet');
  const SNAP = { min: () => 128, peek: () => Math.round(window.innerHeight * 0.42), full: () => Math.round(window.innerHeight * 0.88) };
  function sheetVisible() { return mqDesktop.matches ? 0 : SNAP[state.sheet](); }
  function setSheet(s) {
    state.sheet = s;
    sheet.dataset.state = s;
    document.body.dataset.sheet = s;
    if (mqDesktop.matches) document.documentElement.style.removeProperty('--sheet-visible');
    else document.documentElement.style.setProperty('--sheet-visible', SNAP[s]() + 'px');
  }
  (function sheetDrag() {
    let startY = 0, startV = 0, dragging = false, moved = false;
    const targets = [$('sheet-handle'), $('sheet-head')];
    const down = (e) => {
      if (mqDesktop.matches || e.target.closest('button:not(#sheet-handle)')) return;
      dragging = true; moved = false; startY = e.clientY; startV = SNAP[state.sheet]();
      sheet.classList.add('is-dragging');
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const move = (e) => {
      if (!dragging) return;
      const v = Math.max(SNAP.min(), Math.min(SNAP.full(), startV - (e.clientY - startY)));
      if (Math.abs(e.clientY - startY) > 4) moved = true;
      document.documentElement.style.setProperty('--sheet-visible', v + 'px');
    };
    const up = (e) => {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('is-dragging');
      if (!moved) { setSheet(state.sheet === 'full' ? 'peek' : state.sheet === 'peek' ? 'full' : 'peek'); return; }
      const v = startV - (e.clientY - startY);
      const best = Object.keys(SNAP).sort((a, b) => Math.abs(SNAP[a]() - v) - Math.abs(SNAP[b]() - v))[0];
      setSheet(best);
    };
    targets.forEach((t) => {
      t.addEventListener('pointerdown', down);
      t.addEventListener('pointermove', move);
      t.addEventListener('pointerup', up);
      t.addEventListener('pointercancel', up);
    });
    $('sheet-handle').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(state.sheet === 'full' ? 'peek' : 'full'); }
    });
  })();

  function fitPadding() {
    const top = $('sheet').getBoundingClientRect();
    if (mqDesktop.matches) return { paddingTopLeft: [top.right + 24, 24], paddingBottomRight: [80, 24] };
    const bar = document.querySelector('.topbar').getBoundingClientRect();
    return { paddingTopLeft: [24, bar.bottom + 24], paddingBottomRight: [72, sheetVisible() + 24] };
  }
  function fitTo(latlngs, maxZoom) {
    if (!latlngs.length) return;
    const b = L.latLngBounds(latlngs);
    map.flyToBounds(b.isValid() && latlngs.length > 1 ? b : L.latLngBounds(latlngs[0], latlngs[0]),
      Object.assign({ maxZoom: maxZoom || 17, duration: 0.6 }, fitPadding()));
  }

  // ---------- data ----------
  function filtered() {
    return state.stores.filter((s) =>
      (!state.district || s.district === state.district) &&
      (!state.khoroo || s.khoroo === state.khoroo) &&
      (!state.brands.size || state.brands.has(s.brand)));
  }

  function currentList() {
    const pool = filtered();
    const u = state.user;
    const withDist = (arr) => arr.map((s) => Object.assign({}, s, { d: u ? meters(u.lat, u.lon, s.lat, s.lon) : null }));
    const q = norm(state.q);
    if (q) {
      const hits = withDist(pool.filter((s) => norm(s.name).includes(q) || norm(s.brand).includes(q)));
      hits.sort((a, b) => (u ? a.d - b.d : a.name.localeCompare(b.name, 'mn')));
      return { mode: 'search', items: hits.slice(0, 50), total: hits.length };
    }
    if (u) {
      const near = withDist(pool).sort((a, b) => a.d - b.d).slice(0, state.n);
      return { mode: 'near', items: near, total: near.length };
    }
    return { mode: 'idle', items: [], total: 0 };
  }

  // ---------- rendering ----------
  let lastList = null;
  function render(opts) {
    opts = opts || {};
    const L1 = currentList();
    lastList = L1;
    const list = $('list');
    list.replaceChildren();
    $('prompt').hidden = L1.mode !== 'idle';
    $('near-n').hidden = L1.mode !== 'near';
    $('empty').hidden = !(L1.mode !== 'idle' && !L1.items.length);
    $('list-foot').hidden = !(state.user && L1.items.length);

    const fc = (state.district ? 1 : 0) + (state.khoroo ? 1 : 0) + (state.brands.size ? 1 : 0);
    $('filter-count').hidden = !fc;
    $('filter-count').textContent = String(fc);
    const filt = fc ? ' · шүүлттэй' : '';
    if (L1.mode === 'near') {
      $('sheet-title').textContent = `Ойрын ${L1.items.length} дэлгүүр`;
      $('sheet-sub').textContent = (state.user.source === 'gps'
        ? `Таны байршлаас${state.user.acc ? ` · ±${Math.round(state.user.acc)} м` : ''}`
        : 'Газрын зураг дээр сонгосон цэгээс') + filt;
    } else if (L1.mode === 'search') {
      $('sheet-title').textContent = `«${state.q.trim()}»`;
      $('sheet-sub').textContent = `${L1.total} дэлгүүр олдлоо${state.user ? ' · ойроос нь' : ''}${filt}`;
    } else {
      $('sheet-title').textContent = 'Ойрын дэлгүүрүүд';
      $('sheet-sub').textContent = `Нийт ${filtered().length} дэлгүүр${filt}`;
    }

    L1.items.forEach((s, i) => {
      const li = el('li', 'item' + (state.selected === s.id ? ' is-selected' : ''));
      li.dataset.id = s.id;
      const main = el('button', 'item-main');
      main.type = 'button';
      const rank = el('span', 'rank' + (L1.mode === 'near' ? ' is-near' : ''), String(i + 1));
      const text = el('span', 'item-text');
      text.append(el('span', 'name', s.name));
      const meta = el('span', 'meta');
      const dot = el('i', 'dot');
      dot.style.background = brandColor(s.brand);
      meta.append(dot, document.createTextNode(`${s.brand} · ${s.district}${s.khoroo ? ', ' + s.khoroo : ''}`));
      text.append(meta);
      main.append(rank, text);
      if (s.d != null) {
        const dist = el('span', 'dist');
        dist.append(el('b', null, fmtDist(s.d)));
        if (s.d < 3000) dist.append(el('small', null, `≈ ${walkMin(s.d)} мин алхана`));
        main.append(dist);
      }
      main.addEventListener('click', () => select(s.id, { fly: true }));
      const dir = el('a', 'dir');
      dir.href = state.user ? dirUrl(s) : placeUrl(s);
      dir.target = '_blank';
      dir.rel = 'noopener';
      dir.setAttribute('aria-label', `${s.name} руу чиглэл авах`);
      dir.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11 21 3l-8 18-2-8-8-2Z"/></svg>';
      li.append(main, dir);
      list.append(li);
    });

    drawStores(L1);
    if (opts.fit) fitCurrent(L1);
  }

  function drawStores(L1) {
    storeLayer.clearLayers();
    rankLayer.clearLayers();
    const listed = new Map(L1.items.map((s, i) => [s.id, i + 1]));
    for (const s of filtered()) {
      if (listed.has(s.id) && L1.mode !== 'idle' && listed.get(s.id) <= 20) continue;
      L.circleMarker([s.lat, s.lon], {
        radius: 6, weight: 1.5, color: '#ffffff', fillColor: brandColor(s.brand), fillOpacity: 0.95,
        bubblingMouseEvents: false,
      }).on('click', () => select(s.id, { fly: false })).addTo(storeLayer);
    }
    L1.items.slice(0, 20).forEach((s, i) => {
      const cls = 'rank-pin' + (i === 0 && L1.mode === 'near' ? ' is-first' : '') + (state.selected === s.id ? ' is-selected' : '');
      L.marker([s.lat, s.lon], {
        icon: L.divIcon({ className: '', html: `<div class="${cls}"><span>${i + 1}</span></div>`, iconSize: [28, 28], iconAnchor: [14, 32] }),
        zIndexOffset: 1000 - i + (state.selected === s.id ? 1000 : 0),
        keyboard: false,
      }).on('click', () => select(s.id, { fly: false })).addTo(rankLayer);
    });
  }

  function fitCurrent(L1) {
    const pts = L1.items.map((s) => [s.lat, s.lon]);
    if (state.user && L1.mode === 'near') pts.push([state.user.lat, state.user.lon]);
    if (pts.length) fitTo(pts, 17);
  }

  // ---------- selection & popup ----------
  const popup = L.popup({ closeButton: true, autoPan: true, offset: [0, -24], maxWidth: 280 });
  function select(id, opts) {
    const s = state.stores.find((x) => x.id === id);
    if (!s) return;
    map.closePopup();
    state.selected = id;
    document.querySelectorAll('.item').forEach((li) => li.classList.toggle('is-selected', Number(li.dataset.id) === id));
    drawStores(lastList || currentList());
    const box = el('div');
    box.append(el('p', 'pop-name', s.name));
    box.append(el('p', 'pop-meta', `${s.brand} · ${s.district}${s.khoroo ? ', ' + s.khoroo : ''}`));
    if (state.user) {
      const d = meters(state.user.lat, state.user.lon, s.lat, s.lon);
      box.append(el('p', 'pop-dist', `${fmtDist(d)}${d < 3000 ? ` · ≈ ${walkMin(d)} мин алхана` : ''}`));
    }
    const actions = el('div', 'pop-actions');
    const a1 = el('a', 'btn btn-primary btn-sm', 'Чиглэл авах');
    a1.href = dirUrl(s); a1.target = '_blank'; a1.rel = 'noopener';
    const a2 = el('a', 'btn btn-sm', 'Google Maps');
    a2.href = placeUrl(s); a2.target = '_blank'; a2.rel = 'noopener';
    actions.append(a1, a2);
    box.append(actions);
    const pad = fitPadding();
    popup.options.autoPanPaddingTopLeft = L.point(pad.paddingTopLeft);
    popup.options.autoPanPaddingBottomRight = L.point(pad.paddingBottomRight);
    if (opts && opts.fly) {
      if (!mqDesktop.matches && state.sheet === 'full') setSheet('peek');
      map.once('moveend', () => popup.setLatLng([s.lat, s.lon]).setContent(box).openOn(map));
      fitTo([[s.lat, s.lon]], Math.max(map.getZoom(), 16));
    } else {
      popup.setLatLng([s.lat, s.lon]).setContent(box).openOn(map);
      const li = document.querySelector(`.item[data-id="${id}"]`);
      if (li) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
  map.on('popupclose', () => {
    state.selected = null;
    document.querySelectorAll('.item.is-selected').forEach((li) => li.classList.remove('is-selected'));
    drawStores(lastList || currentList());
  });

  // ---------- user location ----------
  function drawUser() {
    userLayer.clearLayers();
    const u = state.user;
    if (!u) return;
    if (u.acc && u.acc < 2000) {
      L.circle([u.lat, u.lon], { radius: u.acc, color: '#1a73e8', weight: 1, opacity: 0.4, fillOpacity: 0.08, interactive: false }).addTo(userLayer);
    }
    L.marker([u.lat, u.lon], {
      icon: L.divIcon({ className: '', html: `<div class="user-dot${u.source === 'manual' ? ' is-manual' : ''}"></div>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
      interactive: false, keyboard: false, zIndexOffset: 2000,
    }).addTo(userLayer);
  }
  function setLocating(on) {
    state.locating = on;
    $('btn-locate').classList.toggle('is-loading', on);
  }
  function setTracking(on) { $('btn-locate').classList.toggle('is-active', on); }

  function geoMessage(msg) {
    if (!state.user) { $('geo-msg').textContent = msg; $('geo-msg').hidden = false; setSheet(state.sheet === 'min' ? 'peek' : state.sheet); }
    else toast(msg);
  }
  function startGeo() {
    $('geo-msg').hidden = true;
    if (!('geolocation' in navigator)) return geoMessage('Энэ хөтөч байршил тодорхойлох боломжгүй байна. Газрын зураг дээр дарж байршлаа сонгоно уу.');
    if (!window.isSecureContext) return geoMessage('Байршил зөвхөн HTTPS хаягаар ажиллана.');
    state.wantFit = true;
    if (state.watchId != null) {
      if (state.user && state.user.source === 'gps') { state.wantFit = false; render({ fit: true }); }
      return;
    }
    setLocating(true);
    state.watchId = navigator.geolocation.watchPosition(onPos, onPosErr, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  }
  function stopGeo() {
    if (state.watchId != null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
    setTracking(false);
    setLocating(false);
  }
  function onPos(p) {
    setLocating(false);
    setTracking(true);
    const u = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, source: 'gps' };
    const moved = !state.lastCalc || meters(state.lastCalc.lat, state.lastCalc.lon, u.lat, u.lon) > 25;
    state.user = u;
    drawUser();
    if (moved || state.wantFit) {
      state.lastCalc = { lat: u.lat, lon: u.lon };
      render({ fit: state.wantFit });
      state.wantFit = false;
    }
    try { sessionStorage.setItem('geo-ok', '1'); } catch (e) { /* ignore */ }
  }
  function onPosErr(err) {
    setLocating(false);
    if (err.code === 1) {
      stopGeo();
      geoMessage('Байршлын зөвшөөрөл олгогдоогүй байна. Утасныхаа тохиргоо → хөтөч (Safari/Chrome) → Байршил хэсгээс энэ сайтад зөвшөөрөөд дахин оролдоно уу. Эсвэл газрын зураг дээр дарж сонгоно уу.');
    } else if (!state.user) {
      geoMessage(err.code === 3 ? 'Байршил тогтоох хугацаа хэтэрлээ. Дахин оролдоно уу.' : 'Байршлыг тодорхойлж чадсангүй. GPS асаалттай эсэхийг шалгаад дахин оролдоно уу.');
    }
  }
  function setManual(lat, lon) {
    stopGeo();
    state.user = { lat, lon, acc: 0, source: 'manual' };
    state.lastCalc = { lat, lon };
    drawUser();
    setPicking(false);
    $('geo-msg').hidden = true;
    if (!mqDesktop.matches && state.sheet === 'min') setSheet('peek');
    render({ fit: true });
  }
  function setPicking(on) {
    state.picking = on;
    $('pick-banner').hidden = !on;
    document.body.classList.toggle('is-picking', on);
    if (on && !mqDesktop.matches) setSheet('min');
  }
  map.on('click', (e) => { if (state.picking) setManual(e.latlng.lat, e.latlng.lng); });

  // ---------- filters ----------
  function fillFilters() {
    const dSel = $('f-district');
    const counts = new Map();
    state.stores.forEach((s) => counts.set(s.district, (counts.get(s.district) || 0) + 1));
    const names = state.districts.map((d) => d.district).sort((a, b) => a.localeCompare(b, 'mn'));
    if (counts.has('УБ-аас гадна')) names.push('УБ-аас гадна');
    dSel.replaceChildren(new Option('Бүх дүүрэг', ''), ...names.map((n) => new Option(`${n} (${counts.get(n) || 0})`, n)));
    dSel.value = state.district;
    fillKhoroo();
    const bc = new Map();
    state.stores.forEach((s) => bc.set(s.brand, (bc.get(s.brand) || 0) + 1));
    const brands = [...bc.keys()].sort((a, b) => (a === 'Бусад') - (b === 'Бусад') || bc.get(b) - bc.get(a));
    const wrap = $('f-brands');
    wrap.replaceChildren();
    brands.forEach((b) => {
      const c = el('button', 'chip');
      c.type = 'button';
      c.setAttribute('aria-pressed', String(state.brands.has(b)));
      const dot = el('i', 'dot');
      dot.style.background = brandColor(b);
      c.append(dot, document.createTextNode(b + ' '), el('small', null, String(bc.get(b))));
      c.addEventListener('click', () => {
        map.closePopup();
        if (state.brands.has(b)) state.brands.delete(b); else state.brands.add(b);
        c.setAttribute('aria-pressed', String(state.brands.has(b)));
        render();
      });
      wrap.append(c);
    });
  }
  function fillKhoroo() {
    const kSel = $('f-khoroo');
    const d = state.district;
    const counts = new Map();
    state.stores.forEach((s) => { if (s.district === d) counts.set(s.khoroo, (counts.get(s.khoroo) || 0) + 1); });
    const ks = state.khoroos.filter((k) => k.district === d).sort((a, b) => a.number - b.number);
    kSel.replaceChildren(new Option(d ? 'Бүх хороо' : 'Эхлээд дүүрэг сонгоно уу', ''), ...ks.map((k) => new Option(`${k.khoroo} (${counts.get(k.khoroo) || 0})`, k.khoroo)));
    kSel.disabled = !ks.length;
    kSel.value = state.khoroo;
  }
  function fitArea() {
    if (state.khoroo) {
      khorooLayer.eachLayer((l) => { if (l.feature.properties.district === state.district && l.feature.properties.khoroo === state.khoroo) map.flyToBounds(l.getBounds(), Object.assign({ duration: 0.6 }, fitPadding())); });
    } else if (state.district) {
      let done = false;
      districtLayer.eachLayer((l) => { if (l.feature.properties.district === state.district) { done = true; map.flyToBounds(l.getBounds(), Object.assign({ duration: 0.6 }, fitPadding())); } });
      if (!done) fitTo(filtered().map((s) => [s.lat, s.lon]), 14);
    }
  }
  $('f-district').addEventListener('change', (e) => { map.closePopup(); state.district = e.target.value; state.khoroo = ''; fillKhoroo(); boundsStyle(); render(); });
  $('f-khoroo').addEventListener('change', (e) => { map.closePopup(); state.khoroo = e.target.value; boundsStyle(); render(); });
  $('open-filters').addEventListener('click', () => { $('filters').hidden = false; });
  const closeFilters = () => { $('filters').hidden = true; if (!state.user || state.q) fitArea(); else render({ fit: true }); };
  $('filters-apply').addEventListener('click', closeFilters);
  $('filters-close').addEventListener('click', closeFilters);
  $('filters').addEventListener('click', (e) => { if (e.target === $('filters')) closeFilters(); });
  $('filters-reset').addEventListener('click', () => {
    map.closePopup();
    state.district = ''; state.khoroo = ''; state.brands.clear();
    fillFilters(); boundsStyle(); render();
  });

  // ---------- layers ----------
  $('btn-layers').addEventListener('click', (e) => {
    e.stopPropagation();
    const open = $('layers').hidden;
    $('layers').hidden = !open;
    $('btn-layers').setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!$('layers').hidden && !e.target.closest('#layers') && !e.target.closest('#btn-layers')) { $('layers').hidden = true; $('btn-layers').setAttribute('aria-expanded', 'false'); }
  });
  document.querySelectorAll('#layers .opt').forEach((b) => b.addEventListener('click', () => {
    const base = b.dataset.base;
    if (base === state.base) return;
    map.removeLayer(bases[state.base]);
    bases[base].addTo(map);
    state.base = base;
    document.body.classList.toggle('is-sat', base === 'sat');
    document.querySelectorAll('#layers .opt').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    boundsStyle();
  }));
  $('tg-bounds').addEventListener('change', (e) => { state.bounds = e.target.checked; syncBounds(); });

  // ---------- search & controls ----------
  const q = $('q');
  q.addEventListener('input', () => {
    map.closePopup();
    state.q = q.value;
    $('q-clear').hidden = !q.value;
    if (!mqDesktop.matches && state.sheet === 'min') setSheet('peek');
    render();
  });
  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const ll = parseLoc(q.value);
    if (ll) { q.value = ''; state.q = ''; $('q-clear').hidden = true; setManual(ll[0], ll[1]); return; }
    q.blur();
    render({ fit: true });
  });
  $('q-clear').addEventListener('click', () => { q.value = ''; state.q = ''; $('q-clear').hidden = true; render({ fit: !!state.user }); q.focus(); });
  $('btn-locate').addEventListener('click', startGeo);
  $('btn-start').addEventListener('click', startGeo);
  $('btn-pick').addEventListener('click', () => setPicking(true));
  $('pick-cancel').addEventListener('click', () => setPicking(false));
  document.querySelectorAll('#near-n button').forEach((b) => b.addEventListener('click', () => {
    state.n = Number(b.dataset.n);
    document.querySelectorAll('#near-n button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render({ fit: true });
  }));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('filters').hidden) closeFilters();
    else if (state.picking) setPicking(false);
    else if (!$('layers').hidden) $('layers').hidden = true;
  });
  const onLayout = () => { syncZoomCtl(); setSheet(state.sheet); };
  mqDesktop.addEventListener('change', onLayout);
  window.addEventListener('resize', () => setSheet(state.sheet));

  // ---------- start ----------
  async function load() {
    const get = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); });
    // Stores added from the admin page come from /api/stores; the site still works if that is unavailable.
    const added = fetch('/api/stores', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : { stores: [] })).then((j) => j.stores || []).catch(() => []);
    const [customers, khoroos, districts, extra] = await Promise.all([get('/data/customers.json'), get('/data/khoroos.json'), get('/data/districts.json'), added]);
    state.stores = customers.concat(extra).map((c) => ({
      id: Number(c.id),
      name: c.name === 'Untitled placemark' ? 'Нэр тодорхойгүй цэг' : String(c.name).trim(),
      brand: c.brand, district: c.district, khoroo: c.khoroo || '', khoroo_number: c.khoroo_number,
      lat: Number(c.lat), lon: Number(c.lon),
    }));
    state.khoroos = khoroos.map((k) => ({ district: k.district, khoroo: k.khoroo, number: Number(k.number) }));
    state.districts = districts;
    khorooLayer.addData(khoroos.map((k) => ({ type: 'Feature', properties: { district: k.district, khoroo: k.khoroo }, geometry: JSON.parse(k.geom) })));
    districtLayer.addData(districts.map((d) => ({ type: 'Feature', properties: { district: d.district }, geometry: JSON.parse(d.geom) })));
    districts.forEach((d) => {
      L.tooltip({ permanent: true, direction: 'center', className: 'dlabel', interactive: false })
        .setLatLng([d.label_lat, d.label_lon]).setContent(d.district).addTo(labelLayer);
    });
    syncBounds();
    fillFilters();
    // Default view: the six central districts
    const core = ['Баянгол', 'Баянзүрх', 'Сонгинохайрхан', 'Сүхбаатар', 'Хан-Уул', 'Чингэлтэй'];
    // Default view: where the stores of the six central districts are
    const b = L.latLngBounds(state.stores.filter((s) => core.includes(s.district)).map((s) => [s.lat, s.lon]));
    if (b.isValid()) map.fitBounds(b, Object.assign({ maxZoom: 14 }, fitPadding()));
    render();

    // ?loc=lat,lon opens with that point
    const qs = new URLSearchParams(location.search);
    const ll = parseLoc(qs.get('loc') || '');
    if (ll) { setManual(ll[0], ll[1]); return; }
    // Start tracking right away when the permission was granted before
    try {
      if (navigator.permissions && navigator.permissions.query) {
        const p = await navigator.permissions.query({ name: 'geolocation' });
        if (p.state === 'granted') startGeo();
      } else if (sessionStorage.getItem('geo-ok')) startGeo();
    } catch (e) { /* not supported */ }
  }

  onLayout();
  load().catch((e) => {
    console.error(e);
    toast('Өгөгдөл ачаалж чадсангүй. Хуудсаа дахин ачаална уу.');
  });
})();
