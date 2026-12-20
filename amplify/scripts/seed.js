import { PutCommand, ScanCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { fileURLToPath } from 'node:url';
import { ddb } from '../functions/api/src/lib/db.js';
import { TABLES, BUNDLE_STATUS, REQUEST_STATUS } from '../functions/api/src/schema.js';

// Change this to your city; everything below is placed relative to it.
const CENTER = { lat: 40.7128, lng: -74.006 };
const at = (dLat, dLng) => ({ lat: +(CENTER.lat + dLat).toFixed(5), lng: +(CENTER.lng + dLng).toFixed(5) });

/** Fixed IDs for the live demo. */
export const DEMO = {
  bundleId: 'bundle-demo',       // two volunteers fight over this one
  requestId: 'req-demo',         // the shelter request that changes mid-route
  collectionPointId: 'cp-01',
};

const COLLECTION_POINTS = [
  { id: 'cp-01', name: 'Maple Street Library', address: '214 Maple St', location: at(0.010, 0.012) },
  { id: 'cp-02', name: 'Union Station Info Desk', address: '1 Union Plaza', location: at(-0.004, 0.006) },
  { id: 'cp-03', name: 'Hillcrest Community Center', address: '88 Hillcrest Ave', location: at(0.034, -0.015) },
  { id: 'cp-04', name: 'Fire Station 7', address: '402 Ridge Rd', location: at(-0.026, -0.022) },
  { id: 'cp-05', name: 'Greenway Coffee Co.', address: '19 Greenway Blvd', location: at(0.018, 0.035) },
  { id: 'cp-06', name: 'Riverside Rec Center', address: '650 River Walk', location: at(-0.038, 0.028) },
  { id: 'cp-07', name: 'Oakwood Elementary', address: '77 Oakwood Ln', location: at(0.044, 0.010) },
  { id: 'cp-08', name: 'Central Methodist Hall', address: '5 Church Sq', location: at(0.002, -0.030) },
  { id: 'cp-09', name: 'Harbor Hardware', address: '300 Dockside Dr', location: at(-0.012, 0.045) },
  { id: 'cp-10', name: 'Westend Fitness Club', address: '910 West Ave', location: at(-0.030, -0.048) },
];

const SHELTERS = [
  {
    id: 'sh-01', name: 'Harbor Light Shelter', address: '12 Pier Rd', location: at(0.015, 0.010),
    requests: [
      { id: DEMO.requestId, itemType: 'blanket', quantityNeeded: 40, urgency: 5 },
      { id: 'req-02', itemType: 'socks', quantityNeeded: 60, urgency: 3 },
    ],
  },
  {
    id: 'sh-02', name: "Women's Haven House", address: '45 Cedar Ct', location: at(-0.020, 0.018),
    requests: [{ id: 'req-03', itemType: 'blanket', quantityNeeded: 25, urgency: 4 }],
  },
  {
    id: 'sh-03', name: 'Northside Family Shelter', address: '230 North Pkwy', location: at(0.040, -0.008),
    requests: [
      { id: 'req-04', itemType: 'jacket', quantityNeeded: 30, urgency: 4 },
      { id: 'req-05', itemType: 'blanket', quantityNeeded: 50, urgency: 3 },
    ],
  },
  {
    id: 'sh-04', name: 'Veterans Rest Stop', address: '8 Memorial Dr', location: at(-0.008, -0.034),
    requests: [{ id: 'req-06', itemType: 'sleeping_bag', quantityNeeded: 15, urgency: 5 }],
  },
  {
    id: 'sh-05', name: 'Youth Crossroads Shelter', address: '61 College Ave', location: at(-0.034, 0.002),
    requests: [{ id: 'req-07', itemType: 'jacket', quantityNeeded: 20, urgency: 2 }],
  },
];

// Deterministic RNG so everyone's seed data (and demo) looks identical.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildData() {
  const rng = mulberry32(2024);
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const now = new Date().toISOString();

  const bundles = [];
  for (const cp of COLLECTION_POINTS) {
    const count = int(3, 5);
    for (let n = 1; n <= count; n++) {
      const contents = { blanket: int(4, 12) };
      if (rng() > 0.5) contents.jacket = int(2, 6);
      if (rng() > 0.7) contents.socks = int(10, 24);
      if (rng() > 0.9) contents.sleeping_bag = int(1, 3);
      bundles.push({
        id: `bundle-${cp.id}-${n}`,
        collectionPointId: cp.id,
        collectionPointName: cp.name,
        location: cp.location,
        contents,
        status: BUNDLE_STATUS.AVAILABLE,
        version: 1,
        createdAt: now,
      });
    }
  }
  // Pin the demo bundle: replaces the first bundle at the first collection point.
  const demo = bundles.find((b) => b.id === 'bundle-cp-01-1');
  demo.id = DEMO.bundleId;
  demo.contents = { blanket: 10, jacket: 2 };

  const requests = SHELTERS.flatMap((s) =>
    s.requests.map((r) => ({
      ...r,
      shelterId: s.id,
      shelterName: s.name,
      address: s.address,
      location: s.location,
      status: REQUEST_STATUS.OPEN,
      version: 1,
      createdAt: now,
      updatedAt: now,
    })),
  );

  return { collectionPoints: COLLECTION_POINTS.map((c) => ({ ...c, createdAt: now })), bundles, requests };
}

async function clearTable(TableName, keyName) {
  const { Items = [] } = await ddb.send(new ScanCommand({ TableName, ConsistentRead: true }));
  await Promise.all(Items.map((i) => ddb.send(new DeleteCommand({ TableName, Key: { [keyName]: i[keyName] } }))));
}

/** Idempotent: wipes claims, resets every bundle/request to version 1. Run it between demo takes. */
export async function seed({ quiet = false } = {}) {
  const data = buildData();
  await clearTable(TABLES.claims, 'bundleId');
  await clearTable(TABLES.bundles, 'id'); // also removes stray bundles from earlier runs
  await clearTable(TABLES.shelterRequests, 'id'); // also removes requests shelters created during rehearsals

  const put = (TableName, Item) => ddb.send(new PutCommand({ TableName, Item }));
  await Promise.all([
    ...data.collectionPoints.map((i) => put(TABLES.collectionPoints, i)),
    ...data.bundles.map((i) => put(TABLES.bundles, i)),
    ...data.requests.map((i) => put(TABLES.shelterRequests, i)),
    ...SHELTERS.map((x) => put(TABLES.shelters, { id: x.id, name: x.name, address: x.address, location: x.location })),
  ]);

  if (!quiet) {
    console.log(`seeded ${data.collectionPoints.length} collection points, ${data.bundles.length} bundles,`);
    console.log(`       ${SHELTERS.length} shelters, ${data.requests.length} requests`);
    console.log(`demo bundle: ${DEMO.bundleId}   demo shelter request: ${DEMO.requestId}`);
  }
  return data;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await seed();
