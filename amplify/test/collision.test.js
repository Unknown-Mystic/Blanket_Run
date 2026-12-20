// Run from amplify/ against DynamoDB Local:  npm run tables && npm test
// Uses createHandler() with a FAKE verifier. The deployed Lambda (handler.js) always uses the real Cognito one,
// and there is no environment variable that can swap it, so this cannot be switched on in AWS.
import assert from 'node:assert/strict';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from '../functions/api/src/lib/db.js';
import { TABLES } from '../functions/api/src/schema.js';
import { createHandler } from '../functions/api/src/router.js';
import { seed, DEMO } from '../scripts/seed.js';

// Token string -> identity. Anything else is "invalid".
const PEOPLE = {
  alice: { sub: 'sub-alice', role: 'volunteer' },
  bob: { sub: 'sub-bob', role: 'volunteer' },
  harbor: { sub: 'sub-harbor', role: 'shelter', shelterId: 'sh-01' },     // owns req-demo
  haven: { sub: 'sub-haven', role: 'shelter', shelterId: 'sh-02' },       // a different shelter
  noshelter: { sub: 'sub-x', role: 'shelter' },                           // shelter role but no shelterId
};
process.env.PUBLIC_IMPACT_TTL_MS = '0'; // no caching in tests
const verify = async (t) => {
  if (/^vol\d+$/.test(t)) return { sub: `sub-${t}`, role: 'volunteer' };
  if (!PEOPLE[t]) throw new Error('bad token');
  return PEOPLE[t];
};
const handler = createHandler(verify);

const call = async (who, method, path, { query, body } = {}) => {
  const res = await handler({
    requestContext: { http: { method } }, rawPath: path, queryStringParameters: query,
    headers: who ? { authorization: `Bearer ${who}` } : {}, body: body && JSON.stringify(body),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
};
const getItem = async (TableName, Key) => (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
const claim = (who, extra = {}) => call(who, 'POST', '/claim', { body: { bundleId: DEMO.bundleId, ...extra } });

await seed({ quiet: true });

// ---- 0. Authentication and roles ------------------------------------------------------------
assert.equal((await call(null, 'GET', '/collection-points')).status, 401, 'no token -> 401');
assert.equal((await call('garbage', 'GET', '/collection-points')).status, 401, 'bad token -> 401');
assert.equal((await call('alice', 'GET', '/collection-points')).status, 200);
assert.equal((await call('harbor', 'POST', '/claim', { body: { bundleId: DEMO.bundleId } })).status, 403, 'shelter cannot claim');
assert.equal((await call('alice', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { urgency: 1 } } })).status, 403, 'volunteer cannot edit requests');
assert.equal((await call('haven', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { urgency: 1 } } })).body.error, 'NOT_YOUR_REQUEST', 'other shelter cannot edit');
console.log('0. auth: 401 without a valid token, 403 for wrong role, 403 for someone else\'s shelter request');

// ---- 1. Two volunteers, one bundle (Alice also tries to claim "as Bob") ------------------------
const [a, b] = await Promise.all([claim('alice', { volunteerId: 'sub-bob' }), claim('bob')]);
assert.deepEqual([a.status, b.status].sort(), [200, 409], 'exactly 1 winner. If this fails ONLY on the moto emulator, rerun: moto is not atomic under heavy concurrency. It must always pass on DynamoDB Local or real DynamoDB.');
const winner = a.status === 200 ? a : b;
const loser = a.status === 200 ? b : a;
assert.equal(loser.body.error, 'ALREADY_CLAIMED');
assert.ok(loser.body.suggestion?.bundle);
const bundle = await getItem(TABLES.bundles, { id: DEMO.bundleId });
assert.equal(bundle.claimedBy, a.status === 200 ? 'sub-alice' : 'sub-bob', 'claimedBy is the token identity, not the body');
assert.equal(bundle.version, 2);
console.log(`1. collision: ${bundle.claimedBy} won; spoofed volunteerId in the body was ignored`);

// ---- 2. Ten at once --------------------------------------------------------------------------
await seed({ quiet: true });
const results = await Promise.all(Array.from({ length: 10 }, (_, i) => claim(`vol${i}`)));
assert.equal(results.filter((r) => r.status === 200).length, 1, 'exactly 1 winner. If this fails ONLY on the moto emulator, rerun: moto is not atomic under heavy concurrency. It must always pass on DynamoDB Local or real DynamoDB.');
assert.equal(results.filter((r) => r.status === 409).length, 9);
console.log('2. stampede: 10 simultaneous claims -> 1 winner, 9 conflicts');

// ---- 3. Needs change mid-route ---------------------------------------------------------------
await seed({ quiet: true });
assert.equal((await claim('alice')).status, 200);
let pk = (await call('alice', 'GET', '/pickups')).body.pickups;
assert.equal(pk[0].needsChanged, false);
assert.equal((await call('bob', 'GET', '/pickups')).body.pickups.length, 0, 'Bob cannot see Alice\'s pickups');
const edit = { requestId: DEMO.requestId, expectedVersion: 1, changes: { itemType: 'sleeping_bag', quantityNeeded: 15 } };
assert.equal((await call('harbor', 'POST', '/requests/update', { body: edit })).status, 200);
const stale = await call('harbor', 'POST', '/requests/update', { body: { ...edit, changes: { urgency: 1 } } });
assert.equal(stale.status, 409);
assert.equal(stale.body.current.version, 2);
pk = (await call('alice', 'GET', '/pickups')).body.pickups;
assert.equal(pk[0].needsChanged, true);
assert.ok(pk[0].suggestedReroute);
console.log('3. mid-route: only the owning shelter can edit; stale edit -> 409; Alice sees the banner data');

// ---- 4. Deliver, shelter confirms, request shrinks, auto-fulfils ------------------------------
await seed({ quiet: true });
const deliver = (who, extra = {}) => call(who, 'POST', '/deliver', { body: { bundleId: DEMO.bundleId, ...extra } });
const confirm = (who) => call(who, 'POST', '/confirm', { body: { bundleId: DEMO.bundleId } });
assert.equal((await claim('alice')).status, 200);
assert.equal((await deliver('bob')).status, 403, 'only the claimer can deliver');
const d = await deliver('alice');
assert.equal(d.status, 200); assert.equal(d.body.awaitingConfirmation, true);
assert.equal((await call('alice', 'GET', '/impact')).body.items, 0, 'delivery alone credits nothing');
assert.equal((await call('alice', 'GET', '/pickups')).body.pickups[0].awaitingConfirmation, true);
const inc = (await call('harbor', 'GET', '/incoming')).body;
assert.equal(inc.length, 1); assert.equal(inc[0].amountToApply, 10); assert.equal(inc[0].remainingAfter, 30);
assert.equal((await call('haven', 'GET', '/incoming')).body.length, 0, 'other shelters see nothing');
assert.equal((await confirm('haven')).body.error, 'NOT_YOUR_DELIVERY');
assert.equal((await confirm('alice')).status, 403, 'volunteers cannot confirm');
const ok = await confirm('harbor');
assert.equal(ok.status, 200); assert.equal(ok.body.applied, 10);
assert.equal(ok.body.request.quantityNeeded, 30); assert.equal(ok.body.request.status, 'open');
assert.equal((await confirm('harbor')).status, 409, 'double confirm');
const imp = (await call('harbor', 'GET', '/impact')).body;
assert.equal(imp.items, 12); assert.equal(imp.shelters, 1); assert.equal(imp.mine.received, 10); assert.equal(imp.mine.awaiting, 0);
const pub = await call(null, 'GET', '/public/impact');
assert.deepEqual(pub.body, { items: 12, shelters: 1 }, 'public totals have no names or places');
assert.equal((await call('alice', 'GET', '/pickups')).body.pickups.length, 0, 'confirmed pickups leave the list');
console.log('4. confirm: delivery credits nothing; shelter confirms -> request 40 -> 30; public totals only count confirmed');

// auto-fulfil: the need (5) is smaller than the bundle (10 blankets) -> clamp to 0 and fulfil
await seed({ quiet: true });
assert.equal((await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { quantityNeeded: 5 } } })).status, 200);
await claim('alice'); await deliver('alice');
const full = await confirm('harbor');
assert.equal(full.body.applied, 5); assert.equal(full.body.request.quantityNeeded, 0); assert.equal(full.body.request.status, 'fulfilled');
assert.ok(!(await call('alice', 'GET', '/requests', { query: { lat: '40.7', lng: '-74' } })).body.some((x) => x.request.id === DEMO.requestId), 'fulfilled requests leave the list');
assert.equal((await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { status: 'fulfilled' } } })).status, 400, 'fulfilment is automatic');
console.log('   auto-fulfil: request reached 0 and became fulfilled by itself; manual fulfil is rejected');

// the shelter changed what it wants AFTER delivery: confirm the receipt, subtract nothing
await seed({ quiet: true });
await claim('alice'); await deliver('alice');
await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { itemType: 'sleeping_bag' } } });
const none = await confirm('harbor');
assert.equal(none.status, 200); assert.equal(none.body.applied, 0); assert.ok(none.body.note);
console.log('   item changed after delivery: receipt confirmed, nothing subtracted');

// reroute: the matched shelter stops needing the bundle; the volunteer delivers to the suggested one
await seed({ quiet: true });
await claim('alice');
await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { itemType: 'sleeping_bag' } } });
assert.equal((await deliver('alice')).body.error, 'NEEDS_REROUTE');
const reroute = (await call('alice', 'GET', '/pickups')).body.pickups[0].suggestedReroute;
assert.equal(reroute.shelterId, 'sh-02');
assert.equal((await deliver('alice', { requestId: DEMO.requestId })).status, 400, 'cannot deliver to a request that does not want it');
assert.equal((await deliver('alice', { requestId: reroute.id })).status, 200);
assert.equal((await call('haven', 'GET', '/incoming')).body.length, 1);
assert.equal((await confirm('haven')).body.applied, 10);
console.log('   reroute: delivery goes to the suggested shelter, which confirms and its request shrinks');

// ---- 5. Shelters create, list, edit and cancel their own requests -------------------------------
await seed({ quiet: true });
const make = { itemType: 'jacket', quantityNeeded: 12, urgency: 4 };
assert.equal((await call('alice', 'POST', '/requests', { body: make })).status, 403, 'volunteer cannot post requests');
assert.equal((await call('noshelter', 'POST', '/requests', { body: make })).status, 403, 'shelter role without shelterId is refused');
assert.equal((await call('haven', 'POST', '/requests', { body: { ...make, quantityNeeded: 0 } })).status, 400);
assert.equal((await call('haven', 'POST', '/requests', { body: { ...make, itemType: 'gold' } })).status, 400);
assert.equal((await call('haven', 'POST', '/requests', { body: { itemType: 'jacket' } })).status, 400, 'missing fields');

const made = await call('haven', 'POST', '/requests', { body: { ...make, shelterId: 'sh-01', status: 'fulfilled', version: 99, shelterName: 'Hacked' } });
assert.equal(made.status, 200);
const mine = made.body.request;
assert.equal(mine.shelterId, 'sh-02', 'shelterId comes from the token');
assert.equal(mine.shelterName, "Women's Haven House", 'name comes from the Shelters table');
assert.equal(mine.status, 'open'); assert.equal(mine.version, 1);

const hav = (await call('haven', 'GET', '/my-requests')).body;
assert.ok(hav.some((r) => r.id === mine.id));
assert.ok(hav.every((r) => r.shelterId === 'sh-02'), 'a shelter only sees its own requests');
assert.ok(!(await call('harbor', 'GET', '/my-requests')).body.some((r) => r.id === mine.id));
assert.equal((await call('alice', 'GET', '/my-requests')).status, 403);

const cancel = { requestId: mine.id, expectedVersion: 1, changes: { status: 'cancelled' } };
assert.equal((await call('harbor', 'POST', '/requests/update', { body: cancel })).body.error, 'NOT_YOUR_REQUEST');
assert.equal((await call('haven', 'POST', '/requests/update', { body: cancel })).status, 200);
assert.equal((await call('haven', 'POST', '/requests/update', { body: cancel })).status, 409, 'stale cancel');
assert.ok(!(await call('alice', 'GET', '/requests', { query: { lat: '40.7', lng: '-74' } })).body.some((x) => x.request.id === mine.id), 'cancelled requests leave the volunteer list');
console.log('5. shelters: create (identity from token), list own, cancel; others refused');

// A shelter cancels while a volunteer is en route
assert.equal((await claim('alice')).status, 200);
assert.equal((await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { status: 'cancelled' } } })).status, 200);
pk = (await call('alice', 'GET', '/pickups')).body.pickups;
assert.equal(pk[0].needsChanged, true);
assert.ok(pk[0].changes.some((c) => c.field === 'status' && c.to === 'cancelled'));
assert.notEqual(pk[0].suggestedReroute?.id, DEMO.requestId);
console.log('   cancel mid-route: Alice sees status open -> cancelled with a reroute');

await seed({ quiet: true });
console.log('\nall good');
