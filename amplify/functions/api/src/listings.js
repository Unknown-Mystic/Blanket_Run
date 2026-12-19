import { HttpError, lambda } from './lib/http.js';
import { getStockByCollectionPoint, listOpenRequests, scanAll } from './lib/queries.js';
import { rankRequests } from './lib/matching.js';
import { TABLES, CLAIM_STATUS } from './schema.js';

/** Screen 1: collection points with live stock and their available bundles. */
export const points = lambda(() => getStockByCollectionPoint());

/** Screen 2: open requests ranked by urgency + distance. Query: ?lat=..&lng=.. */
export const requests = lambda(async ({ lat, lng }) => {
  const from = { lat: Number(lat), lng: Number(lng) };
  if (!Number.isFinite(from.lat) || !Number.isFinite(from.lng)) throw new HttpError(400, 'BAD_REQUEST', 'lat and lng are required');
  return rankRequests(await listOpenRequests(), from);
});

/** Impact counter: blankets delivered and distinct shelters supported. */
export const impact = lambda(async () => {
  const done = await scanAll({
    TableName: TABLES.claims,
    FilterExpression: '#s = :d',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':d': CLAIM_STATUS.DELIVERED },
  });
  return {
    blankets: done.reduce((n, c) => n + (c.blankets ?? 0), 0),
    shelters: new Set(done.map((c) => c.shelterId).filter((id) => id && id !== 'unknown')).size,
  };
});
