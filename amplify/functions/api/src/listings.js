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
const totals = (delivered) => ({
  items: sum(delivered, 'itemsTotal'),
  blankets: sum(delivered, 'blankets'),
  shelters: new Set(delivered.map((c) => c.deliveredToShelterId).filter(Boolean)).size,
});

/** Impact counts delivered bundles. Shelter callers also get their own numbers under `mine`. */
export async function getImpact(user) {
  const claims = await scanAll({ TableName: TABLES.claims });
  const delivered = claims.filter((c) => c.status === CLAIM_STATUS.DELIVERED);
  const result = totals(delivered);
  if (user?.role !== 'shelter' || !user.shelterId) return result;

  const open = await scanAll({
    TableName: TABLES.shelterRequests,
    FilterExpression: 'shelterId = :s AND #st = :o',
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: { ':s': user.shelterId, ':o': 'open' },
  });
  const mine = delivered.filter((c) => c.deliveredToShelterId === user.shelterId);
  return {
    ...result,
    mine: { received: sum(mine, 'deliveredQuantity'), unseen: mine.filter((c) => !c.shelterSeen).length, stillNeeded: sum(open, 'quantityNeeded') },
  };
}

// Public (no login): aggregate totals only, never a name or a place. Cached so a public URL cannot hammer DynamoDB.
let cache = { at: 0, data: null };
export async function getPublicImpact() {
  const ttl = Number(process.env.PUBLIC_IMPACT_TTL_MS ?? 60000);
  if (cache.data && Date.now() - cache.at < ttl) return cache.data;
  const delivered = await scanAll({
    TableName: TABLES.claims,
    FilterExpression: '#s = :d',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':d': CLAIM_STATUS.DELIVERED },
  });
  const { items, shelters } = totals(delivered);
  cache = { at: Date.now(), data: { items, shelters } };
  return cache.data;
}
