import { redis, isConfigured } from './store.js';

// Chains recognised from the start of a store's name (same list as scripts/prep.py).
export const BRANDS = [
  ['Номин', 'Номин'], ['Carrefour', 'Carrefour'], ['E-mart', 'E-mart'], ['Оргил', 'Оргил'], ['Наран', 'Наран'],
  ['Ханбүргэдэй', 'Ханбүргэдэй'], ["O'Resh", "O'Resh"], ["O'resh", "O'Resh"], ['BSB', 'BSB'], ['Баясах', 'Баясах'],
  ['Fresco', 'Fresco'], ['Jetro', 'Jetro'],
];
export const brandOf = (name) => (BRANDS.find(([pre]) => name.startsWith(pre)) || [null, 'Бусад'])[1];

// Mongolia's bounding box, to catch swapped or mistyped coordinates.
export const BOUNDS = { minLon: 87.7, maxLon: 119.95, minLat: 41.5, maxLat: 52.2 };

export function send(res, status, body, cache = 'no-store') {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache);
  res.end(JSON.stringify(body));
}

// The admin API has no login. It only checks that storage is connected, and limits how many
// changes one IP can send per hour so a script cannot flood the list.
export async function requireStorage(req, res) {
  if (!isConfigured()) {
    send(res, 503, { error: 'Өгөгдлийн сан (Upstash Redis) холбогдоогүй байна.' });
    return false;
  }
  if (req.method !== 'GET') {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const key = `rate:write:${ip}`;
    const n = Number(await redis('INCR', key));
    if (n === 1) await redis('EXPIRE', key, 3600);
    if (n > 120) {
      send(res, 429, { error: 'Нэг цагт хэт олон өөрчлөлт илгээлээ. Түр хүлээгээд дахин оролдоно уу.' });
      return false;
    }
  }
  return true;
}

// Validate and normalise a store sent from the admin page.
export function readStoreInput(body) {
  const errors = [];
  const name = String(body?.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) errors.push('Дэлгүүрийн нэр оруулна уу.');
  if (name.length > 120) errors.push('Нэр 120 тэмдэгтээс урт байна.');
  const x = Number(String(body?.x ?? '').replace(',', '.'));
  const y = Number(String(body?.y ?? '').replace(',', '.'));
  if (!Number.isFinite(x) || !Number.isFinite(y)) errors.push('X, Y координатыг тоогоор оруулна уу.');
  else if (x < BOUNDS.minLon || x > BOUNDS.maxLon || y < BOUNDS.minLat || y > BOUNDS.maxLat) {
    const swapped = y >= BOUNDS.minLon && y <= BOUNDS.maxLon && x >= BOUNDS.minLat && x <= BOUNDS.maxLat;
    errors.push(swapped ? 'X, Y солигдсон бололтой: X нь уртраг (≈106.9), Y нь өргөрөг (≈47.9).' : 'Координат Монголын нутаг дэвсгэрээс гадна байна.');
  }
  let brand = String(body?.brand ?? '').trim().slice(0, 40);
  if (!brand) brand = brandOf(name);
  return { errors, value: { name, lon: Math.round(x * 1e6) / 1e6, lat: Math.round(y * 1e6) / 1e6, brand } };
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}
