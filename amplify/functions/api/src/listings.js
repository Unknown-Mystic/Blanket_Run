import { HttpError } from './lib/http.js';
import { getStockByCollectionPoint, listOpenRequests, scanAll } from './lib/queries.js';
import { rankRequests } from './lib/matching.js';
import { TABLES, CLAIM_STATUS } from './schema.js';

/** Screen 1: collection points with live stock and their available bundles. */
export const listPoints = () => getStockByCollectionPoint();

/** Screen 2: open requests ranked by urgency + distance. Input: { lat, lng } */
export async function listRanked({ lat, lng }) {
  const from = { lat: Number(lat), lng: Number(lng) };
  if (!Number.isFinite(from.lat) || !Number.isFinite(from.lng)) throw new HttpError(400, 'BAD_REQUEST', 'lat and lng are required');
  return rankRequests(await listOpenRequests(), from);
}

const sum = (list, key) => list.reduce((n, c) => n + (c[key] ?? 0), 0);
const totals = (confirmed) => ({
  items: sum(confirmed, 'itemsTotal'),
  blankets: sum(confirmed, 'blankets'),
  shelters: new Set(confirmed.map((c) => c.deliveredToShelterId).filter(Boolean)).size,
});

/** Impact counts CONFIRMED deliveries only. Shelter callers also get their own numbers under `mine`. */
export async function getImpact(user) {
  const claims = await scanAll({ TableName: TABLES.claims });
  const confirmed = claims.filter((c) => c.status === CLAIM_STATUS.CONFIRMED);
  const result = totals(confirmed);
  if (user?.role !== 'shelter' || !user.shelterId) return result;

  const open = await scanAll({
    TableName: TABLES.shelterRequests,
    FilterExpression: 'shelterId = :s AND #st = :o',
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: { ':s': user.shelterId, ':o': 'open' },
  });
  return {
    ...result,
    mine: {
      received: sum(confirmed.filter((c) => c.deliveredToShelterId === user.shelterId), 'confirmedQuantity'),
      awaiting: claims.filter((c) => c.status === CLAIM_STATUS.DELIVERED && c.deliveredToShelterId === user.shelterId).length,
      stillNeeded: sum(open, 'quantityNeeded'),
    },
  };
}

// Public (no login): aggregate totals only, never a name or a place. Cached so a public URL cannot hammer DynamoDB.
let cache = { at: 0, data: null };
export async function getPublicImpact() {
  const ttl = Number(process.env.PUBLIC_IMPACT_TTL_MS ?? 60000);
  if (cache.data && Date.now() - cache.at < ttl) return cache.data;
  const confirmed = await scanAll({
    TableName: TABLES.claims,
    FilterExpression: '#s = :c',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':c': CLAIM_STATUS.CONFIRMED },
  });
  const { items, shelters } = totals(confirmed);
  cache = { at: Date.now(), data: { items, shelters } };
  return cache.data;
}
