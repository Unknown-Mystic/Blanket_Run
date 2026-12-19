import { REQUEST_STATUS } from '../schema.js';

/** Each urgency level is worth this many km when ranking shelters. Tune freely. */
export const URGENCY_WEIGHT_KM = 2;

export function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const round1 = (n) => Math.round(n * 10) / 10;

/** Lower score = better match. Close + urgent wins. */
export const requestScore = (request, from) =>
  haversineKm(from, request.location) - URGENCY_WEIGHT_KM * request.urgency;

/** Best open shelter request this bundle can actually serve (it must contain that item type). */
export function pickBestRequest(bundle, requests, from = bundle.location) {
  const eligible = requests.filter(
    (r) => r.status === REQUEST_STATUS.OPEN && (bundle.contents?.[r.itemType] ?? 0) > 0,
  );
  if (!eligible.length) return null;
  const best = eligible.reduce((a, b) => (requestScore(a, from) <= requestScore(b, from) ? a : b));
  return { request: best, distanceKm: round1(haversineKm(from, best.location)) };
}

/** Screen 2: open requests sorted by urgency + distance. */
export const rankRequests = (requests, from) =>
  requests
    .filter((r) => r.status === REQUEST_STATUS.OPEN)
    .map((r) => ({ request: r, distanceKm: round1(haversineKm(from, r.location)), score: requestScore(r, from) }))
    .sort((a, b) => a.score - b.score);

/** Closest available bundle to `from`, skipping `excludeId`. */
export function nearestBundle(bundles, from, excludeId) {
  const candidates = bundles.filter((b) => b.id !== excludeId);
  if (!candidates.length) return null;
  const best = candidates.reduce((a, b) =>
    haversineKm(from, a.location) <= haversineKm(from, b.location) ? a : b,
  );
  return { bundle: best, distanceKm: round1(haversineKm(from, best.location)) };
}
