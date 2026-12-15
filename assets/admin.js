/* Admin page: add, edit and remove stores shown in the public app. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const BRANDS = ['Номин', 'Carrefour', 'E-mart', 'Оргил', 'Наран', 'Ханбүргэдэй', "O'Resh", 'BSB', 'Баясах', 'Fresco', 'Jetro'];
  const BOUNDS = { minLon: 87.7, maxLon: 119.95, minLat: 41.5, maxLat: 52.2 };

  const state = { added: [], base: [], khoroos: null, editing: null, map: null };

  // ---------- helpers ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('is-error', !!isError);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }
  const num = (v) => Number(String(v ?? '').trim().replace(',', '.'));
  const meters = (aLat, aLon, bLat, bLon) => {
    const r = Math.PI / 180;
    const s = Math.sin((bLat - aLat) * r / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin((bLon - aLon) * r / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(s));
  };
  function parseLoc(text) {
    const t = String(text || '');
    const m = t.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) || t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ||
      t.match(/(-?\d{1,3}\.\d+)[\s,;]+(-?\d{1,3}\.\d+)/);
    if (!m) return null;
    let a = Number(m[1]), b = Number(m[2]);           // usually "lat, lon"
    if (Math.abs(a) > 90 && Math.abs(b) <= 90) [a, b] = [b, a];
    return Number.isFinite(a) && Number.isFinite(b) ? { lat: a, lon: b } : null;
  }
  const brandOf = (name) => BRANDS.find((b) => name.startsWith(b)) || (name.startsWith("O'resh") ? "O'Resh" : 'Бусад');

  async function api(method, url, body) {
    const r = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `Алдаа (${r.status})`); e.status = r.status; throw e; }
    return j;
  }

  // ---------- point in khoroo (same logic as the server) ----------
  function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function locate(lon, lat) {
    if (!state.khoroos) return null;
    const k = state.khoroos.find((k) => k.polys.some(([o, ...holes]) => inRing(lon, lat, o) && !holes.some((h) => inRing(lon, lat, h))));
    return k ? `${k.district} дүүрэг, ${k.khoroo}` : 'Хорооны хилээс гадна (сервер 300 м доторх ойрын хороог оноох эсвэл «УБ-аас гадна» гэж тэмдэглэнэ)';
  }

  // ---------- main ----------
  let started = false;
  async function initApp() {
    renderList();
    if (started) return;
    started = true;
    const sel = $('f-brand');
    sel.replaceChildren(new Option('Автоматаар (нэрээс таних)', ''), ...BRANDS.map((b) => new Option(b, b)), new Option('Бусад', 'Бусад'));
    initMap();
    try {
      const [base, khoroos] = await Promise.all([
        fetch('/data/customers.json').then((r) => r.json()),
        fetch('/data/khoroos.json').then((r) => r.json()),
      ]);
      state.base = base.map((c) => ({ id: c.id, name: c.name, lat: Number(c.lat), lon: Number(c.lon) }));
      state.khoroos = khoroos.map((r) => {
        const g = JSON.parse(r.geom);
        return { district: r.district, khoroo: r.khoroo, polys: g.type === 'Polygon' ? [g.coordinates] : g.coordinates };
      });
      drawMapStores();
      updatePreview();
    } catch (e) { console.error(e); }
  }

  // ---------- map ----------
  let baseLayer, addedLayer, draft;
  function initMap() {
    const map = L.map('admin-map', { zoomControl: true }).setView([47.918, 106.917], 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-ийн оролцогчид',
    }).addTo(map);
    baseLayer = L.layerGroup().addTo(map);
    addedLayer = L.layerGroup().addTo(map);
    draft = L.marker([47.918, 106.917], {
      draggable: true, autoPan: true,
      icon: L.divIcon({ className: '', html: '<div class="draft-pin"></div>', iconSize: [30, 30], iconAnchor: [15, 34] }),
    });
    draft.on('dragend', () => { const p = draft.getLatLng(); setXY(p.lng, p.lat, false); });
    map.on('click', (e) => setXY(e.latlng.lng, e.latlng.lat, false));
    state.map = map;
    drawMapStores();
  }
  function drawMapStores() {
    if (!state.map) return;
    baseLayer.clearLayers();
    addedLayer.clearLayers();
    state.base.forEach((s) => L.circleMarker([s.lat, s.lon], { radius: 4, weight: 1, color: '#fff', fillColor: '#94a3b8', fillOpacity: 0.9 })
      .bindTooltip(s.name, { direction: 'top' }).addTo(baseLayer));
    state.added.forEach((s) => L.circleMarker([s.lat, s.lon], { radius: 6, weight: 1.5, color: '#fff', fillColor: '#1d4ed8', fillOpacity: 1 })
      .bindTooltip(s.name, { direction: 'top' }).on('click', () => startEdit(s.id)).addTo(addedLayer));
  }

  // ---------- form ----------
  function setXY(lon, lat, pan) {
    $('f-x').value = lon.toFixed(6);
    $('f-y').value = lat.toFixed(6);
    updatePreview(pan);
  }
  function currentXY() {
    const x = num($('f-x').value), y = num($('f-y').value);
    return Number.isFinite(x) && Number.isFinite(y) && $('f-x').value.trim() && $('f-y').value.trim() ? { x, y } : null;
  }
  const inMongolia = (lon, lat) => lon >= BOUNDS.minLon && lon <= BOUNDS.maxLon && lat >= BOUNDS.minLat && lat <= BOUNDS.maxLat;

  function updatePreview(pan) {
    const p = currentXY();
    $('preview').hidden = !p;
    $('pv-swap').hidden = true; $('pv-out').hidden = true; $('pv-dup').hidden = true;
    $('f-x').classList.remove('is-bad'); $('f-y').classList.remove('is-bad');
    if (!p) { if (state.map && draft) draft.remove(); return; }
    if (!inMongolia(p.x, p.y)) {
      $('f-x').classList.add('is-bad'); $('f-y').classList.add('is-bad');
      $('pv-loc').textContent = '—';
      if (inMongolia(p.y, p.x)) $('pv-swap').hidden = false; else $('pv-out').hidden = false;
      if (draft) draft.remove();
      return;
    }
    $('pv-loc').textContent = locate(p.x, p.y) || 'Тооцоолж байна…';
    const near = [...state.base, ...state.added]
      .filter((s) => s.id !== state.editing)
      .map((s) => ({ s, d: meters(p.y, p.x, s.lat, s.lon) }))
      .filter((o) => o.d < 60)
      .sort((a, b) => a.d - b.d);
    if (near.length) {
      $('pv-dup').hidden = false;
      $('pv-dup').textContent = `Ойролцоо (${Math.round(near[0].d)} м) аль хэдийн байгаа: ${near.slice(0, 3).map((o) => o.s.name).join(', ')}. Давхардаагүй эсэхийг шалгана уу.`;
    }
    if (state.map) {
      draft.setLatLng([p.y, p.x]).addTo(state.map);
      if (pan) state.map.setView([p.y, p.x], Math.max(state.map.getZoom(), 16));
    }
  }
  ['f-x', 'f-y'].forEach((id) => $(id).addEventListener('input', () => updatePreview(false)));
  ['f-x', 'f-y'].forEach((id) => $(id).addEventListener('change', () => updatePreview(true)));
  $('f-paste').addEventListener('input', () => {
    const ll = parseLoc($('f-paste').value);
    if (ll) { setXY(ll.lon, ll.lat, true); $('f-paste').value = ''; toast('Координатыг буулгалаа.'); }
  });
  $('swap-btn').addEventListener('click', () => {
    const x = $('f-x').value; $('f-x').value = $('f-y').value; $('f-y').value = x;
    updatePreview(true);
  });
  $('f-name').addEventListener('input', () => {
    const sel = $('f-brand');
    sel.options[0].text = `Автоматаар (нэрээс таних)${$('f-name').value.trim() ? ': ' + brandOf($('f-name').value.trim()) : ''}`;
  });

  function resetForm() {
    state.editing = null;
    $('store-form').reset();
    $('f-brand').options[0].text = 'Автоматаар (нэрээс таних)';
    $('form-title').textContent = 'Шинэ дэлгүүр нэмэх';
    $('submit-btn').textContent = 'Нэмэх';
    $('cancel-edit').hidden = true;
    $('form-error').hidden = true;
    updatePreview(false);
    renderList();
  }
  $('clear-btn').addEventListener('click', resetForm);
  $('cancel-edit').addEventListener('click', resetForm);

  function startEdit(id) {
    const s = state.added.find((x) => x.id === id);
    if (!s) return;
    state.editing = id;
    $('f-name').value = s.name;
    $('f-x').value = String(s.lon);
    $('f-y').value = String(s.lat);
    $('f-brand').value = BRANDS.includes(s.brand) || s.brand === 'Бусад' ? s.brand : '';
    $('form-title').textContent = 'Дэлгүүр засах';
    $('submit-btn').textContent = 'Хадгалах';
    $('cancel-edit').hidden = false;
    $('form-error').hidden = true;
    updatePreview(true);
    renderList();
    $('form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('store-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('f-name').value.trim();
    const p = currentXY();
    const err = (m) => { $('form-error').textContent = m; $('form-error').hidden = false; };
    $('form-error').hidden = true;
    if (!name) return err('Дэлгүүрийн нэр оруулна уу.');
    if (!p) return err('X (уртраг), Y (өргөрөг) координатыг оруулна уу.');
    if (!inMongolia(p.x, p.y)) return err(inMongolia(p.y, p.x) ? 'X, Y солигдсон бололтой. «Солих» дарна уу.' : 'Координат Монголын нутгаас гадна байна.');
    const btn = $('submit-btn');
    btn.disabled = true;
    try {
      const body = { name, x: p.x, y: p.y, brand: $('f-brand').value };
      if (state.editing) {
        const j = await api('PUT', '/api/admin/stores', Object.assign({ id: state.editing }, body));
        state.added = state.added.map((s) => (s.id === j.store.id ? j.store : s));
        toast(`«${j.store.name}» хадгалагдлаа.`);
      } else {
        const j = await api('POST', '/api/admin/stores', body);
        state.added.unshift(j.store);
        toast(`«${j.store.name}» нэмэгдлээ — ${j.store.district}${j.store.khoroo ? ', ' + j.store.khoroo : ''}. Сайт дээр хэдэн секундэд харагдана.`);
      }
      drawMapStores();
      resetForm();
    } catch (ex) {
      err(ex.message);
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- list ----------
  function renderList() {
    const q = $('list-q').value.trim().toLowerCase();
    const rows = state.added.filter((s) => !q || s.name.toLowerCase().includes(q) || String(s.district).toLowerCase().includes(q));
    $('count').textContent = String(state.added.length);
    $('list-empty').hidden = state.added.length > 0;
    const tb = $('rows');
    tb.replaceChildren();
    rows.forEach((s) => {
      const tr = el('tr', state.editing === s.id ? 'is-editing' : '');
      const td1 = el('td'); td1.append(el('div', 'cell-name', s.name));
      const td2 = el('td', null, s.brand);
      const td3 = el('td'); td3.append(el('div', null, s.district), el('div', 'cell-sub', s.khoroo || ''));
      const td4 = el('td', 'num', Number(s.lon).toFixed(5));
      const td5 = el('td', 'num', Number(s.lat).toFixed(5));
      const d = new Date(s.updated_at || s.created_at || Date.now());
      const td6 = el('td', 'cell-sub', isNaN(d) ? '' : d.toLocaleDateString('mn-MN'));
      const td7 = el('td', 'actions');
      const view = el('button', 'btn btn-sm', 'Харах');
      view.type = 'button';
      view.addEventListener('click', () => { state.map.setView([s.lat, s.lon], 17); document.querySelector('.map-card').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      const edit = el('button', 'btn btn-sm', 'Засах');
      edit.type = 'button';
      edit.addEventListener('click', () => startEdit(s.id));
      const del = el('button', 'btn btn-sm btn-danger', 'Устгах');
      del.type = 'button';
      let armed = null;
      del.addEventListener('click', async () => {
        if (!del.classList.contains('is-confirm')) {
          del.classList.add('is-confirm'); del.textContent = 'Тийм, устгах';
          armed = setTimeout(() => { del.classList.remove('is-confirm'); del.textContent = 'Устгах'; }, 4000);
          return;
        }
        clearTimeout(armed);
        del.disabled = true;
        try {
          await api('DELETE', `/api/admin/stores?id=${encodeURIComponent(s.id)}`);
          state.added = state.added.filter((x) => x.id !== s.id);
          if (state.editing === s.id) resetForm(); else renderList();
          drawMapStores();
          toast(`«${s.name}» устгагдлаа.`);
        } catch (ex) { toast(ex.message, true); del.disabled = false; }
      });
      td7.append(view, edit, del);
      tr.append(td1, td2, td3, td4, td5, td6, td7);
      tb.append(tr);
    });
  }
  $('list-q').addEventListener('input', renderList);

  $('export-csv').addEventListener('click', () => {
    const cols = ['id', 'name', 'brand', 'district', 'khoroo', 'lon', 'lat', 'created_at'];
    const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = '﻿' + [cols.join(','), ...state.added.map((s) => cols.map((c) => esc(s[c])).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'added-stores.csv';
    document.body.appendChild(a); a.click(); a.remove();
  });

  // ---------- start ----------
  initApp();
  api('GET', '/api/admin/stores')
    .then((r) => { state.added = r.stores || []; renderList(); drawMapStores(); })
    .catch((e) => { toast(e.message, true); });
})();
