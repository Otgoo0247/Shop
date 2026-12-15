// Storage for stores added from the admin page.
// Production: Upstash Redis over its REST API (Vercel Marketplace sets KV_REST_API_URL / KV_REST_API_TOKEN,
// or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). No npm packages needed.
// Local development only: LOCAL_STORE_FILE=.data/store.json keeps the same data in a JSON file.
import fs from 'node:fs';
import path from 'node:path';

const REST_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REST_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const LOCAL_FILE = process.env.LOCAL_STORE_FILE || '';

const HASH = 'stores:added';
const SEQ = 'stores:seq';
const FIRST_ID = 100000;

export function isConfigured() {
  return Boolean((REST_URL && REST_TOKEN) || LOCAL_FILE);
}

export async function redis(...args) {
  if (REST_URL && REST_TOKEN) {
    const r = await fetch(REST_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REST_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(String)),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`Redis: ${j.error || r.status}`);
    return j.result;
  }
  if (LOCAL_FILE) return localCommand(args.map(String));
  throw new Error('STORE_NOT_CONFIGURED');
}

// Minimal file-backed stand-in for the few Redis commands used here (local development only).
function localCommand([cmd, key, ...rest]) {
  const file = path.resolve(LOCAL_FILE);
  let db = { strings: {}, hashes: {} };
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db, null, 1)); };
  const h = (db.hashes[key] = db.hashes[key] || {});
  switch (cmd.toUpperCase()) {
    case 'GET': return db.strings[key] ?? null;
    case 'INCR': { const v = Number(db.strings[key] || 0) + 1; db.strings[key] = String(v); save(); return v; }
    case 'EXPIRE': return 1;
    case 'DEL': { const had = key in db.strings || key in db.hashes; delete db.strings[key]; delete db.hashes[key]; save(); return had ? 1 : 0; }
    case 'HSET': { h[rest[0]] = rest[1]; save(); return 1; }
    case 'HGET': return h[rest[0]] ?? null;
    case 'HDEL': { const had = rest[0] in h; delete h[rest[0]]; save(); return had ? 1 : 0; }
    case 'HGETALL': return Object.entries(h).flat();
    default: throw new Error('Unsupported local command ' + cmd);
  }
}

export async function listStores() {
  const flat = (await redis('HGETALL', HASH)) || [];
  const out = [];
  for (let i = 0; i < flat.length; i += 2) {
    try { out.push(JSON.parse(flat[i + 1])); } catch { /* skip broken row */ }
  }
  return out.sort((a, b) => b.id - a.id);
}

export async function getStore(id) {
  const raw = await redis('HGET', HASH, id);
  return raw ? JSON.parse(raw) : null;
}

export async function saveStore(store) {
  if (!store.id) store.id = FIRST_ID + Number(await redis('INCR', SEQ));
  await redis('HSET', HASH, store.id, JSON.stringify(store));
  return store;
}

export async function deleteStore(id) {
  return Number(await redis('HDEL', HASH, id)) > 0;
}
