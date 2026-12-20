import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { TABLES, BUNDLE_STATUS, CLAIM_STATUS, REQUEST_STATUS } from './schema.js';

/**
 * Volunteer says "delivered". Input: { bundleId, volunteerId (token), requestId? }
 * Nothing is credited yet: the claim waits for the receiving shelter to confirm (see confirmDelivery.js).
 * `requestId` is the shelter the volunteer is really delivering to (e.g. the suggested reroute).
 * It defaults to the shelter the bundle was matched to when it was claimed.
 */
export async function markDelivered({ bundleId, volunteerId, requestId }) {
  if (!bundleId || !volunteerId) throw new HttpError(400, 'BAD_REQUEST', 'bundleId and volunteerId are required');
  const get = async (TableName, Key) => (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;

  const claim = await get(TABLES.claims, { bundleId });
  if (!claim) throw new HttpError(404, 'CLAIM_NOT_FOUND', 'No claim for that bundle');
  if (claim.volunteerId !== volunteerId) throw new HttpError(403, 'NOT_YOUR_CLAIM', 'This pickup belongs to another volunteer');
  if (claim.status !== CLAIM_STATUS.ACTIVE) return { delivered: true, awaitingConfirmation: claim.status === CLAIM_STATUS.DELIVERED, shelterName: claim.deliveredToShelterName };

  const destId = requestId ?? claim.targetRequestId;
  if (!destId) throw new HttpError(400, 'NO_DESTINATION', 'Pick a shelter to deliver to');
  const [bundle, dest] = await Promise.all([get(TABLES.bundles, { id: bundleId }), get(TABLES.shelterRequests, { id: destId })]);

  const wants = dest && dest.status === REQUEST_STATUS.OPEN && (bundle?.contents?.[dest.itemType] ?? 0) > 0;
  if (!wants) {
    if (requestId) throw new HttpError(400, 'BAD_DESTINATION', 'That shelter is not asking for anything in this bundle');
    throw new HttpError(409, 'NEEDS_REROUTE', 'That shelter no longer needs this bundle. Deliver to the suggested shelter instead.');
  }

  try {
    await ddb.send(new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: TABLES.claims, Key: { bundleId },
            UpdateExpression: 'SET #s = :done, deliveredAt = :now, deliveredToRequestId = :rid, deliveredToShelterId = :sid, deliveredToShelterName = :sn, itemsTotal = :items, blankets = :b',
            ConditionExpression: '#s = :active',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':done': CLAIM_STATUS.DELIVERED, ':active': CLAIM_STATUS.ACTIVE, ':now': new Date().toISOString(),
              ':rid': dest.id, ':sid': dest.shelterId, ':sn': dest.shelterName,
              ':items': Object.values(bundle.contents).reduce((n, q) => n + q, 0), ':b': bundle.contents.blanket ?? 0,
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
  return { delivered: true, awaitingConfirmation: true, shelterName: dest.shelterName };
}
