// Run from amplify/ against DynamoDB Local:  npm run tables && npm test
// Uses createHandler() with a FAKE verifier. The deployed Lambda (handler.js) always uses the real Cognito one,
// and there is no environment variable that can swap it, so this cannot be switched on in AWS.
import assert from 'node:assert/strict';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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

// ---- 4. Delivery updates the counts immediately and the shelter is notified -------------------
await seed({ quiet: true });
const deliver = (who, extra = {}) => call(who, 'POST', '/deliver', { body: { bundleId: DEMO.bundleId, ...extra } });
const fx = (body) => body.effects.map((e) => [e.itemType, e.from, e.to]).sort();
assert.equal((await claim('alice')).status, 200);
assert.equal((await deliver('bob')).status, 403, 'only the claimer can deliver');
const d = await deliver('alice');
assert.equal(d.status, 200); assert.equal(d.body.applied, 10);
assert.deepEqual(fx(d.body), [['blanket', 40, 30]]);
const mineReqs = (await call('harbor', 'GET', '/my-requests')).body.find((r) => r.id === DEMO.requestId);
assert.equal(mineReqs.quantityNeeded, 30); assert.equal(mineReqs.quantityReceived, 10); assert.equal(mineReqs.status, 'open');
assert.equal((await deliver('alice')).status, 200, 'repeat delivery is harmless');
assert.equal((await call('harbor', 'GET', '/my-requests')).body.find((r) => r.id === DEMO.requestId).quantityNeeded, 30, 'nothing is applied twice');
assert.equal((await call('alice', 'GET', '/pickups')).body.pickups.length, 0, 'delivered pickups leave the list');

let notes = (await call('harbor', 'GET', '/notifications')).body;
assert.equal(notes.length, 1); assert.equal(notes[0].seen, false);
assert.deepEqual(notes[0].contents, { blanket: 10, jacket: 2 });
assert.deepEqual(fx(notes[0]), [['blanket', 40, 30]]);
assert.equal((await call('haven', 'GET', '/notifications')).body.length, 0, 'other shelters see nothing');
assert.equal((await call('alice', 'GET', '/notifications')).status, 403, 'volunteers have no notification feed');
let imp = (await call('harbor', 'GET', '/impact')).body;
assert.equal(imp.items, 12); assert.equal(imp.shelters, 1); assert.equal(imp.mine.received, 10); assert.equal(imp.mine.unseen, 1);
assert.equal((await call('haven', 'POST', '/notifications/seen')).body.marked, 0, 'cannot mark another shelter\'s notifications');
assert.equal((await call('harbor', 'POST', '/notifications/seen')).body.marked, 1);
notes = (await call('harbor', 'GET', '/notifications')).body;
assert.equal(notes[0].seen, true);
assert.equal((await call('harbor', 'GET', '/impact')).body.mine.unseen, 0);
assert.deepEqual((await call(null, 'GET', '/public/impact')).body, { items: 12, shelters: 1 }, 'public totals have no names or places');
console.log('4. delivery: counts update at once (40 -> 30), shelter notified, read state works, nothing double-applied');

// SEVERAL ITEMS in one bundle: every matching request drops, not just the first
await seed({ quiet: true });
await ddb.send(new UpdateCommand({ TableName: TABLES.bundles, Key: { id: DEMO.bundleId }, UpdateExpression: 'SET contents = :c',
  ExpressionAttributeValues: { ':c': { blanket: 10, jacket: 2, socks: 20 } } })); // Harbor Light asks for blankets AND socks
await claim('alice');
const multi = await deliver('alice');
assert.equal(multi.body.applied, 30);
assert.deepEqual(fx(multi.body), [['blanket', 40, 30], ['socks', 60, 40]], 'both items reduced');
const after = (await call('harbor', 'GET', '/my-requests')).body;
assert.equal(after.find((r) => r.id === DEMO.requestId).quantityNeeded, 30, 'blankets dropped');
assert.equal(after.find((r) => r.id === 'req-02').quantityNeeded, 40, 'socks dropped too');
assert.equal((await call('harbor', 'GET', '/impact')).body.mine.received, 30);
console.log('   multi-item bundle: blankets 40 -> 30 AND socks 60 -> 40 from one delivery');

// two requests for the same item: the most urgent is filled first, the rest spills to the next
await seed({ quiet: true });
await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { quantityNeeded: 4 } } });
const extra = (await call('harbor', 'POST', '/requests', { body: { itemType: 'blanket', quantityNeeded: 8, urgency: 1 } })).body.request;
await claim('alice');
const spill = await deliver('alice');
assert.equal(spill.body.applied, 10);
assert.deepEqual(spill.body.effects.map((e) => [e.requestId, e.to]).sort(), [[DEMO.requestId, 0], [extra.id, 2]].sort());
assert.ok(spill.body.effects.find((e) => e.requestId === DEMO.requestId).fulfilled);
assert.ok(!(await call('alice', 'GET', '/requests', { query: { lat: '40.7', lng: '-74' } })).body.some((x) => x.request.id === DEMO.requestId), 'fulfilled requests leave the list');
assert.equal((await call('harbor', 'POST', '/requests/update', { body: { requestId: extra.id, expectedVersion: 2, changes: { status: 'fulfilled' } } })).status, 400, 'fulfilment is automatic');
console.log('   spill-over: 10 blankets filled the urgent request (4, now fulfilled) and 6 went to the next one');

// reroute: the matched shelter stops needing the bundle; the volunteer delivers to the suggested one
await seed({ quiet: true });
await claim('alice');
await call('harbor', 'POST', '/requests/update', { body: { requestId: DEMO.requestId, expectedVersion: 1, changes: { itemType: 'sleeping_bag' } } });
assert.equal((await deliver('alice')).body.error, 'NEEDS_REROUTE');
const reroute = (await call('alice', 'GET', '/pickups')).body.pickups[0].suggestedReroute;
assert.equal(reroute.shelterId, 'sh-02');
assert.equal((await deliver('alice', { requestId: DEMO.requestId })).status, 400, 'cannot deliver to a request that does not want it');
const rr = await deliver('alice', { requestId: reroute.id });
assert.equal(rr.status, 200); assert.equal(rr.body.applied, 10);
assert.equal((await call('haven', 'GET', '/notifications')).body.length, 1, 'the rerouted shelter is the one notified');
assert.equal((await call('harbor', 'GET', '/notifications')).body.length, 0);
console.log('   reroute: delivery goes to the suggested shelter, its request shrinks and it is notified');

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
