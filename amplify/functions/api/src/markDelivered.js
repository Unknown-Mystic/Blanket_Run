import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError, lambda } from './lib/http.js';
import { TABLES, BUNDLE_STATUS, CLAIM_STATUS } from './schema.js';

/**
 * Volunteer confirms a delivery. Input: { bundleId, volunteerId }
 * Flips the Claim to delivered and the Bundle to delivered in one transaction, and records
 * how many blankets / which shelter it counted for, so the impact counter is a cheap scan.
 */
export async function markDelivered({ bundleId, volunteerId }) {
  if (!bundleId || !volunteerId) throw new HttpError(400, 'BAD_REQUEST', 'bundleId and volunteerId are required');
  const get = async (TableName, Key) => (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;

  const claim = await get(TABLES.claims, { bundleId });
  if (!claim) throw new HttpError(404, 'CLAIM_NOT_FOUND', 'No claim for that bundle');
  if (claim.volunteerId !== volunteerId) throw new HttpError(403, 'NOT_YOUR_CLAIM', 'This pickup belongs to another volunteer');
  if (claim.status === CLAIM_STATUS.DELIVERED) return { delivered: true };

  const [bundle, request] = await Promise.all([
    get(TABLES.bundles, { id: bundleId }),
    claim.targetRequestId ? get(TABLES.shelterRequests, { id: claim.targetRequestId }) : undefined,
  ]);

  try {
    await ddb.send(new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: TABLES.claims, Key: { bundleId },
            UpdateExpression: 'SET #s = :done, deliveredAt = :now, blankets = :b, shelterId = :sh',
            ConditionExpression: '#s = :active',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':done': CLAIM_STATUS.DELIVERED, ':active': CLAIM_STATUS.ACTIVE, ':now': new Date().toISOString(),
              ':b': bundle?.contents?.blanket ?? 0, ':sh': request?.shelterId ?? 'unknown',
            },
          },
        },
        {
          Update: {
            TableName: TABLES.bundles, Key: { id: bundleId },
            UpdateExpression: 'SET #s = :done',
            ConditionExpression: '#s = :claimed',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: { ':done': BUNDLE_STATUS.DELIVERED, ':claimed': BUNDLE_STATUS.CLAIMED },
          },
        },
      ],
    }));
  } catch (err) {
    if (err.name === 'TransactionCanceledException') throw new HttpError(409, 'ALREADY_DELIVERED', 'This pickup was already marked delivered');
    throw err;
  }
  return { delivered: true };
}

export const handler = lambda(markDelivered);
