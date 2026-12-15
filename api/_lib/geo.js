// Find the district and khoroo a point falls in, from data/khoroos.json.
import fs from 'node:fs';
import path from 'node:path';

let KHOROOS = null;
function khoroos() {
  if (!KHOROOS) {
    const rows = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'khoroos.json'), 'utf8'));
    KHOROOS = rows.map((r) => {
      const g = JSON.parse(r.geom);
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      return { district: r.district, khoroo: r.khoroo, number: Number(r.number), polys };
    });
  }
  return KHOROOS;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPolys = (x, y, polys) => polys.some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some((h) => inRing(x, y, h)));

// Distance in metres from a point to a polygon edge (local equirectangular approximation).
function edgeMeters(x, y, polys) {
  const kx = 111320 * Math.cos((y * Math.PI) / 180), ky = 110540;
  let best = Infinity;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 1; i < ring.length; i++) {
      const ax = (ring[i - 1][0] - x) * kx, ay = (ring[i - 1][1] - y) * ky;
      const bx = (ring[i][0] - x) * kx, by = (ring[i][1] - y) * ky;
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

export function locate(lon, lat) {
  const all = khoroos();
  const hit = all.find((k) => inPolys(lon, lat, k.polys));
  if (hit) return { district: hit.district, khoroo: hit.khoroo, khoroo_number: hit.number };
  let near = null, d = Infinity;
  for (const k of all) {
    const m = edgeMeters(lon, lat, k.polys);
    if (m < d) { d = m; near = k; }
  }
  if (near && d < 300) return { district: near.district, khoroo: near.khoroo, khoroo_number: near.number };
  return { district: 'УБ-аас гадна', khoroo: '', khoroo_number: null };
}
