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
};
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
assert.deepEqual([a.status, b.status].sort(), [200, 409], 'exactly one claim wins');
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
assert.equal(results.filter((r) => r.status === 200).length, 1);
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

// ---- 4. Delivery is tied to the token -------------------------------------------------------
assert.equal((await call('bob', 'POST', '/deliver', { body: { bundleId: DEMO.bundleId } })).status, 403);
assert.equal((await call('alice', 'POST', '/deliver', { body: { bundleId: DEMO.bundleId } })).status, 200);
assert.equal((await call('alice', 'GET', '/impact')).body.blankets, 10);
console.log('4. delivery: only the claimer can deliver; impact counter updates');

await seed({ quiet: true });
console.log('\nall good');
