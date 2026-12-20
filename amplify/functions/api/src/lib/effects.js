import { scanAll } from './queries.js';
import { TABLES, REQUEST_STATUS } from '../schema.js';

/** This shelter's open requests, most urgent first, then oldest. */
export async function openRequestsFor(shelterId) {
  const open = await scanAll({
    TableName: TABLES.shelterRequests,
    FilterExpression: 'shelterId = :s AND #st = :o',
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: { ':s': shelterId, ':o': REQUEST_STATUS.OPEN },
  });
  return open.sort((a, b) => b.urgency - a.urgency || String(a.createdAt).localeCompare(String(b.createdAt)));
}

/**
 * Spread EVERY item in the bundle over the shelter's open requests for that item.
 * Most urgent request first; leftovers spill into the next request for the same item.
 * Items nobody asked for are simply not tracked. Returns [{ request, itemType, applied, from, to }].
 */
export function planEffects(open, bundle) {
  const effects = [];
  for (const [itemType, qty] of Object.entries(bundle?.contents ?? {})) {
    let left = qty;
    for (const request of open.filter((r) => r.itemType === itemType)) {
      if (left <= 0) break;
      const applied = Math.min(left, request.quantityNeeded);
      if (applied <= 0) continue;
      effects.push({ request, itemType, applied, from: request.quantityNeeded, to: request.quantityNeeded - applied });
      left -= applied;
    }
  }
  return effects;
}

export const effectSummary = (e) => ({ requestId: e.request.id, itemType: e.itemType, applied: e.applied, from: e.from, to: e.to, fulfilled: e.to === 0 });
