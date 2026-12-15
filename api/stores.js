// GET /api/stores — stores added from the admin page (public; the app merges them with data/customers.json).
import { listStores, isConfigured } from './_lib/store.js';
import { send } from './_lib/common.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  if (!isConfigured()) return send(res, 200, { stores: [] }, 'public, s-maxage=60');
  try {
    const stores = (await listStores()).map(({ id, name, brand, district, khoroo, khoroo_number, lat, lon }) =>
      ({ id, name, brand, district, khoroo, khoroo_number, lat, lon }));
    send(res, 200, { stores }, 'public, max-age=0, s-maxage=10, stale-while-revalidate=60');
  } catch (e) {
    console.error(e);
    send(res, 200, { stores: [], error: 'unavailable' }, 'no-store');
  }
}
