/*
 * Satellite imagery source for the map.
 * - With a Google Maps Platform API key (Map Tiles API enabled) in BASEMAP_CONFIG.googleApiKey:
 *   Google satellite 2D tiles + the copyright text from the viewport endpoint.
 * - Without a key, or if Google fails: Esri World Imagery.
 * The map code reads SAT.url(z, x, y), SAT.maxZoom, SAT.label, SAT.copyright
 * and calls SAT.viewport(z, north, south, east, west) when the view changes.
 */
(function () {
  'use strict';
  const cfg = window.BASEMAP_CONFIG || {};
  const key = String(cfg.googleApiKey || '').trim();
  const listeners = [];
  const SAT = {
    provider: null,
    url: null,
    maxZoom: 19,
    label: '',
    copyright: '',
    onChange(fn) { listeners.push(fn); },
    viewport() {},
  };
  const changed = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });

  function useEsri() {
    SAT.provider = 'esri';
    SAT.url = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    SAT.maxZoom = 19;
    SAT.label = 'Esri';
    SAT.copyright = 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community';
    SAT.viewport = () => {};
    changed();
  }

  async function getSession() {
    const cacheKey = 'gmt-sat-session';
    try {
      const c = JSON.parse(localStorage.getItem(cacheKey) || 'null');
      if (c && c.key === key.slice(-6) && Number(c.expiry) * 1000 > Date.now() + 3600e3) return c.session;
    } catch (e) { /* storage unavailable */ }
    const r = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mapType: 'satellite', language: 'mn-MN', region: 'MN' }),
    });
    if (!r.ok) throw new Error('createSession ' + r.status + ' ' + (await r.text()));
    const j = await r.json();
    try { localStorage.setItem(cacheKey, JSON.stringify({ session: j.session, expiry: j.expiry, key: key.slice(-6) })); } catch (e) { /* ignore */ }
    return j.session;
  }

  async function useGoogle() {
    try {
      const session = await getSession();
      const q = `session=${encodeURIComponent(session)}&key=${encodeURIComponent(key)}`;
      SAT.provider = 'google';
      SAT.url = (z, x, y) => `https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?${q}`;
      SAT.maxZoom = 20;
      SAT.label = 'Google Maps';
      SAT.copyright = '';
      let timer = null;
      let last = '';
      SAT.viewport = (z, north, south, east, west) => {
        const k = [z, north, south, east, west].map((v) => Number(v).toFixed(3)).join(',');
        if (k === last) return;
        clearTimeout(timer);
        timer = setTimeout(async () => {
          last = k;
          try {
            const url = `https://tile.googleapis.com/tile/v1/viewport?${q}&zoom=${z}` +
              `&north=${north}&south=${south}&east=${east}&west=${west}`;
            const r = await fetch(url);
            if (!r.ok) return;
            const j = await r.json();
            if (j.copyright !== SAT.copyright) { SAT.copyright = j.copyright || ''; changed(); }
          } catch (e) { /* keep last attribution */ }
        }, 400);
      };
      changed();
    } catch (e) {
      console.warn('[satellite] Google tiles unavailable, using Esri imagery instead.', e);
      useEsri();
    }
  }

  window.SAT = SAT;
  if (key) useGoogle(); else useEsri();
})();
