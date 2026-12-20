// In-memory backend that mirrors the real handlers' contracts (claim conflict, versions, needsChanged).
// State lives in localStorage, so two browser tabs share it and the `storage` event gives live updates.
const KEY = 'blanketrun:v1';
const CENTER = { lat: 40.7128, lng: -74.006 };
const at = (a, b) => ({ lat: CENTER.lat + a, lng: CENTER.lng + b });
const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const r1 = (n) => Math.round(n * 10) / 10;
const ok = (data) => ({ status: 200, data });

const CPS = [['Maple Street Library', .010, .012], ['Union Station Info Desk', -.004, .006], ['Hillcrest Community Center', .034, -.015], ['Fire Station 7', -.026, -.022], ['Greenway Coffee Co.', .018, .035], ['Riverside Rec Center', -.038, .028], ['Oakwood Elementary', .044, .010], ['Central Methodist Hall', .002, -.030], ['Harbor Hardware', -.012, .045], ['Westend Fitness Club', -.030, -.048]];
const SHELTERS = [['Harbor Light Shelter', .015, .010], ["Women's Haven House", -.020, .018], ['Northside Family Shelter', .040, -.008], ['Veterans Rest Stop', -.008, -.034], ['Youth Crossroads Shelter', -.034, .002]];
const REQS = [[0, 'blanket', 40, 5], [0, 'socks', 60, 3], [1, 'blanket', 25, 4], [2, 'jacket', 30, 4], [2, 'blanket', 50, 3], [3, 'sleeping_bag', 15, 5], [4, 'jacket', 20, 2]];

function fresh() {
  const points = CPS.map(([name, a, b], i) => ({ id: `cp-${i + 1}`, name, location: at(a, b) }));
  const bundles = points.flatMap((p, i) =>
    Array.from({ length: 3 + (i % 3) }, (_, n) => ({
      id: i === 0 && n === 0 ? 'bundle-demo' : `b-${p.id}-${n + 1}`,
      collectionPointId: p.id, collectionPointName: p.name, location: p.location,
      contents: { blanket: 4 + ((i * 5 + n * 3) % 9), ...(n % 2 === 0 && { jacket: 2 + ((i + n) % 4) }), ...(n === 1 && { socks: 12 }) },
      status: 'available', version: 1,
    })));
  const requests = REQS.map(([s, itemType, quantityNeeded, urgency], i) => ({
    id: i === 0 ? 'req-demo' : `req-${i + 1}`, shelterId: `sh-${s + 1}`, shelterName: SHELTERS[s][0],
    location: at(SHELTERS[s][1], SHELTERS[s][2]), itemType, quantityNeeded, urgency, status: 'open', version: 1,
  }));
  return { points, bundles, requests, claims: [] };
}
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
export const reset = () => { const s = fresh(); save(s); return ok({}); };
const load = () => { try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch {} const s = fresh(); save(s); return s; };

const best = (bundle, requests, from = bundle.location) => {
  const list = requests.filter((r) => r.status === 'open' && (bundle.contents[r.itemType] ?? 0) > 0);
  if (!list.length) return null;
  const score = (r) => km(from, r.location) - 2 * r.urgency;
  const request = list.reduce((a, b) => (score(a) <= score(b) ? a : b));
  return { request, distanceKm: r1(km(from, request.location)) };
};
const nearest = (bundles, from) => {
  if (!bundles.length) return null;
  const bundle = bundles.reduce((a, b) => (km(from, a.location) <= km(from, b.location) ? a : b));
  return { bundle, distanceKm: r1(km(from, bundle.location)) };
};
const snap = (r) => ({ itemType: r.itemType, quantityNeeded: r.quantityNeeded, urgency: r.urgency, status: r.status });

export const points = async () => {
  const s = load();
  return ok(s.points.map((p) => {
    const bundles = s.bundles.filter((b) => b.collectionPointId === p.id && b.status === 'available');
    const stock = {};
    bundles.forEach((b) => Object.entries(b.contents).forEach(([k, v]) => (stock[k] = (stock[k] ?? 0) + v)));
    return { ...p, stock, bundles };
  }));
};

export const requests = async (from) => {
  const s = load();
  return ok(s.requests.filter((r) => r.status === 'open')
    .map((request) => ({ request, distanceKm: r1(km(from, request.location)), score: km(from, request.location) - 2 * request.urgency }))
    .sort((a, b) => a.score - b.score));
};

export const claim = async ({ bundleId, volunteerId }) => {
  const s = load();
  const b = s.bundles.find((x) => x.id === bundleId);
  if (!b) return { status: 404, data: { error: 'BUNDLE_NOT_FOUND', message: 'That bundle no longer exists.' } };
  if (b.status !== 'available') {
    const suggestion = nearest(s.bundles.filter((x) => x.status === 'available' && x.id !== b.id), b.location);
    return { status: 409, data: { error: 'ALREADY_CLAIMED', suggestion,
      message: suggestion ? 'Someone just claimed this bundle. Here is the next closest one.' : 'Someone just claimed this bundle, and no others are available right now.' } };
  }
  const m = best(b, s.requests);
  Object.assign(b, { status: 'claimed', claimedBy: volunteerId, version: b.version + 1 });
  s.claims.push({ bundleId, volunteerId, volunteerName: volunteerId.replace('vol-', ''), status: 'active', targetRequestId: m?.request.id, targetRequestVersion: m?.request.version, targetSnapshot: m && snap(m.request) });
  save(s);
  return ok({ bundle: b, targetShelter: m && { ...m.request, distanceKm: m.distanceKm } });
};

export const myPickups = async ({ volunteerId }) => {
  const s = load();
  const pickups = s.claims.filter((c) => c.volunteerId === volunteerId && c.status === 'active').map((claim) => {
    const bundle = s.bundles.find((b) => b.id === claim.bundleId);
    const cur = s.requests.find((r) => r.id === claim.targetRequestId) ?? null;
    const needsChanged = Boolean(claim.targetRequestId) && (!cur || cur.version !== claim.targetRequestVersion);
    const changes = !needsChanged ? [] : cur
      ? Object.keys(claim.targetSnapshot).filter((f) => claim.targetSnapshot[f] !== cur[f]).map((f) => ({ field: f, from: claim.targetSnapshot[f], to: cur[f] }))
      : [{ field: 'status', from: 'open', to: 'removed' }];
    const re = needsChanged ? best(bundle, s.requests) : null;
    return { claim, bundle, targetRequest: cur, needsChanged, changes, suggestedReroute: re && { ...re.request, distanceKm: re.distanceKm } };
  });
  return ok({ pickups });
};

export const updateRequest = async ({ requestId, expectedVersion, changes }) => {
  const s = load();
  const r = s.requests.find((x) => x.id === requestId);
  if (!r) return { status: 404, data: { error: 'REQUEST_NOT_FOUND', message: 'No such request.' } };
  if (r.version !== expectedVersion) return { status: 409, data: { error: 'STALE_VERSION', message: 'This request was changed by someone else. Reload and try again.', current: r } };
  Object.assign(r, changes, { version: r.version + 1, updatedAt: new Date().toISOString() });
  save(s);
  return ok({ request: r });
};

// Spread every item in the bundle over the shelter's open requests (most urgent first, leftovers spill over).
const plan = (s, shelterId, b) => {
  const open = s.requests.filter((r) => r.shelterId === shelterId && r.status === 'open').sort((x, y) => y.urgency - x.urgency);
  const out = [];
  for (const [itemType, qty] of Object.entries(b.contents)) {
    let left = qty;
    for (const r of open.filter((x) => x.itemType === itemType)) {
      if (left <= 0) break;
      const applied = Math.min(left, r.quantityNeeded);
      if (applied > 0) { out.push({ r, itemType, applied, from: r.quantityNeeded, to: r.quantityNeeded - applied }); left -= applied; }
    }
  }
  return out;
};

export const deliver = async ({ bundleId, volunteerId, requestId }) => {
  const s = load();
  const c = s.claims.find((x) => x.bundleId === bundleId && x.volunteerId === volunteerId);
  if (!c) return { status: 404, data: { error: 'CLAIM_NOT_FOUND', message: 'No claim for that bundle.' } };
  if (c.status !== 'active') return ok({ delivered: true, effects: c.deliveredEffects ?? [] });
  const b = s.bundles.find((x) => x.id === bundleId);
  const dest = s.requests.find((r) => r.id === (requestId ?? c.targetRequestId));
  if (!dest || dest.status !== 'open' || !(b.contents[dest.itemType] > 0)) {
    return { status: 409, data: { error: 'NEEDS_REROUTE', message: 'That shelter no longer needs this bundle. Deliver to the suggested shelter instead.' } };
  }
  const now = new Date().toISOString();
  const fx = plan(s, dest.shelterId, b);
  fx.forEach(({ r, applied, to }) => {
    r.quantityNeeded = to; r.quantityReceived = (r.quantityReceived ?? 0) + applied; r.version += 1; r.updatedAt = now;
    if (to === 0) r.status = 'fulfilled';
  });
  const effects = fx.map((e) => ({ requestId: e.r.id, itemType: e.itemType, applied: e.applied, from: e.from, to: e.to, fulfilled: e.to === 0 }));
  const applied = effects.reduce((n, e) => n + e.applied, 0);
  Object.assign(c, { status: 'delivered', deliveredAt: now, deliveredToRequestId: dest.id, deliveredToShelterId: dest.shelterId, deliveredToShelterName: dest.shelterName,
    deliveredContents: b.contents, itemsTotal: Object.values(b.contents).reduce((n, q) => n + q, 0), blankets: b.contents.blanket ?? 0,
    deliveredQuantity: applied, deliveredEffects: effects, shelterSeen: false });
  b.status = 'delivered';
  save(s);
  return ok({ delivered: true, shelterName: dest.shelterName, applied, effects });
};

// Mock mode has no login: the shelter is always Harbor Light (sh-01).
export const notifications = async () => {
  const s = load();
  return ok(s.claims.filter((c) => c.status === 'delivered' && c.deliveredToShelterId === 'sh-01')
    .sort((x, y) => String(y.deliveredAt).localeCompare(String(x.deliveredAt))).slice(0, 20)
    .map((c) => ({ bundleId: c.bundleId, volunteerName: c.volunteerName, deliveredAt: c.deliveredAt, contents: c.deliveredContents, effects: c.deliveredEffects, seen: Boolean(c.shelterSeen) })));
};

export const markSeen = async () => {
  const s = load();
  const unseen = s.claims.filter((c) => c.status === 'delivered' && c.deliveredToShelterId === 'sh-01' && !c.shelterSeen);
  unseen.forEach((c) => { c.shelterSeen = true; });
  save(s);
  return ok({ marked: unseen.length });
};

export const impact = async () => {
  const s = load();
  const sum = (list, k) => list.reduce((n, c) => n + (c[k] ?? 0), 0);
  const done = s.claims.filter((c) => c.status === 'delivered');
  const mine = done.filter((c) => c.deliveredToShelterId === 'sh-01');
  return ok({
    items: sum(done, 'itemsTotal'), blankets: sum(done, 'blankets'), shelters: new Set(done.map((c) => c.deliveredToShelterId)).size,
    mine: { received: sum(mine, 'deliveredQuantity'), unseen: mine.filter((c) => !c.shelterSeen).length,
      stillNeeded: sum(s.requests.filter((r) => r.shelterId === 'sh-01' && r.status === 'open'), 'quantityNeeded') },
  });
};

export const subscribe = (cb) => {
  const on = (e) => e.key === KEY && cb();
  window.addEventListener('storage', on);
  return () => window.removeEventListener('storage', on);
};

// Mock mode has no login: the shelter is always Harbor Light (sh-01). Use /?role=shelter to see the shelter pages.
export const myRequests = async () => {
  const s = load();
  const mine = s.requests.filter((r) => r.shelterId === 'sh-01');
  return ok(mine.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || String(b.updatedAt).localeCompare(String(a.updatedAt))));
};

export const createRequest = async ({ itemType, quantityNeeded, urgency }) => {
  const s = load();
  const [shelterName, a, b] = SHELTERS[0];
  const request = { id: `req-${Date.now().toString(36)}`, shelterId: 'sh-01', shelterName, location: at(a, b),
    itemType, quantityNeeded, urgency, status: 'open', version: 1, updatedAt: new Date().toISOString() };
  s.requests.push(request);
  save(s);
  return ok({ request });
};
