// /api/admin/stores — used by the admin page (no login)
//   GET              list added stores
//   POST   {name, x, y, brand?}        add a store (x = longitude, y = latitude)
//   PUT    {id, name, x, y, brand?}    change an added store
//   DELETE ?id=100001                  remove an added store
import { requireStorage, readStoreInput, readJson, send } from '../_lib/common.js';
import { listStores, getStore, saveStore, deleteStore } from '../_lib/store.js';
import { locate } from '../_lib/geo.js';

export default async function handler(req, res) {
  try {
    if (!(await requireStorage(req, res))) return;

    if (req.method === 'GET') return send(res, 200, { stores: await listStores() });

    if (req.method === 'POST' || req.method === 'PUT') {
      const body = await readJson(req);
      const { errors, value } = readStoreInput(body);
      if (errors.length) return send(res, 400, { error: errors.join(' ') });
      let store;
      if (req.method === 'PUT') {
        const prev = await getStore(Number(body.id));
        if (!prev) return send(res, 404, { error: 'Ийм дэлгүүр олдсонгүй.' });
        store = Object.assign(prev, value, locate(value.lon, value.lat), { updated_at: new Date().toISOString() });
      } else {
        store = Object.assign({ id: 0 }, value, locate(value.lon, value.lat), { created_at: new Date().toISOString() });
      }
      await saveStore(store);
      return send(res, req.method === 'POST' ? 201 : 200, { store });
    }

    if (req.method === 'DELETE') {
      const id = Number(new URL(req.url, 'http://x').searchParams.get('id'));
      if (!id) return send(res, 400, { error: 'id шаардлагатай.' });
      const ok = await deleteStore(id);
      return send(res, ok ? 200 : 404, ok ? { deleted: id } : { error: 'Ийм дэлгүүр олдсонгүй.' });
    }

    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Серверийн алдаа. Дахин оролдоно уу.' });
  }
}
