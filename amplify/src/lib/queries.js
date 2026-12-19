import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './db.js';
import { TABLES, BUNDLE_STATUS, REQUEST_STATUS } from '../schema.js';

// Scans are fine at hackathon scale (tens of items). ConsistentRead matters:
// a conflict suggestion must never point at a bundle that was *just* claimed.
async function scanAll(params) {
  const items = [];
  let key;
  do {
    const res = await ddb.send(new ScanCommand({ ...params, ExclusiveStartKey: key, ConsistentRead: true }));
    items.push(...(res.Items ?? []));
    key = res.LastEvaluatedKey;
  } while (key);
  return items;
}

export const listAvailableBundles = () =>
  scanAll({
    TableName: TABLES.bundles,
    FilterExpression: '#s = :s',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':s': BUNDLE_STATUS.AVAILABLE },
  });

export const listOpenRequests = () =>
  scanAll({
    TableName: TABLES.shelterRequests,
    FilterExpression: '#s = :s',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: { ':s': REQUEST_STATUS.OPEN },
  });

export const listCollectionPoints = () => scanAll({ TableName: TABLES.collectionPoints });

/** Screen 1: live stock per collection point, derived from available bundles. */
export async function getStockByCollectionPoint() {
  const [points, bundles] = await Promise.all([listCollectionPoints(), listAvailableBundles()]);
  return points.map((p) => {
    const stock = {};
    for (const b of bundles.filter((b) => b.collectionPointId === p.id)) {
      for (const [item, qty] of Object.entries(b.contents)) stock[item] = (stock[item] ?? 0) + qty;
    }
    return { ...p, stock, availableBundles: bundles.filter((b) => b.collectionPointId === p.id).length };
  });
}
