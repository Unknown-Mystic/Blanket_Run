import { BatchGetCommand, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { scanAll } from './lib/queries.js';
import { TABLES, CLAIM_STATUS, REQUEST_STATUS } from './schema.js';

const needShelter = (shelterId) => {
  if (!shelterId) throw new HttpError(403, 'NO_SHELTER', 'This account is not linked to a shelter');
};
const get = async (TableName, Key) => (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
const amountFor = (request, bundle) =>
  request && request.status === REQUEST_STATUS.OPEN ? Math.min(bundle?.contents?.[request.itemType] ?? 0, request.quantityNeeded) : 0;

/**
 * The receiving shelter confirms ONE specific bundle. Input: { bundleId, shelterId (token) }
 * One transaction: claim delivered -> confirmed (only if this shelter is the recipient, only once),
 * AND the request's remaining quantity drops by the bundle's count of the item it still asks for.
 * When the remainder hits 0 the request becomes `fulfilled` automatically.
 * If the request was cancelled/fulfilled or changed item meanwhile, the claim is still confirmed but nothing is subtracted.
 */
export async function confirmDelivery({ bundleId, shelterId }) {
  needShelter(shelterId);
  if (!bundleId) throw new HttpError(400, 'BAD_REQUEST', 'bundleId is required');

  const claim = await get(TABLES.claims, { bundleId });
  if (!claim) throw new HttpError(404, 'CLAIM_NOT_FOUND', 'No delivery for that bundle');
  if (claim.deliveredToShelterId !== shelterId) throw new HttpError(403, 'NOT_YOUR_DELIVERY', 'This delivery was not made to your shelter');
  if (claim.status === CLAIM_STATUS.CONFIRMED) throw new HttpError(409, 'ALREADY_CONFIRMED', 'You already confirmed this delivery');
  if (claim.status !== CLAIM_STATUS.DELIVERED) throw new HttpError(409, 'NOT_DELIVERED', 'The volunteer has not marked this bundle as delivered yet');
  const bundle = await get(TABLES.bundles, { id: bundleId });

  for (let attempt = 0; attempt < 3; attempt++) {
    const request = await get(TABLES.shelterRequests, { id: claim.deliveredToRequestId });
    const applied = amountFor(request, bundle);
    const remaining = applied ? request.quantityNeeded - applied : request?.quantityNeeded;

    const items = [{
      Update: {
        TableName: TABLES.claims, Key: { bundleId },
        UpdateExpression: 'SET #s = :confirmed, confirmedAt = :now, confirmedQuantity = :applied',
        ConditionExpression: '#s = :delivered AND deliveredToShelterId = :sid',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':confirmed': CLAIM_STATUS.CONFIRMED, ':delivered': CLAIM_STATUS.DELIVERED, ':sid': shelterId, ':now': new Date().toISOString(), ':applied': applied },
      },
    }];
    if (applied) {
      const done = remaining === 0;
      items.push({
        Update: {
          TableName: TABLES.shelterRequests, Key: { id: request.id },
          UpdateExpression: `SET quantityNeeded = :q, quantityReceived = if_not_exists(quantityReceived, :zero) + :applied, #v = #v + :one, updatedAt = :now${done ? ', #s = :fulfilled' : ''}`,
          ConditionExpression: '#v = :expected AND #s = :open',
          ExpressionAttributeNames: { '#v': 'version', '#s': 'status' },
          ExpressionAttributeValues: {
            ':q': remaining, ':applied': applied, ':zero': 0, ':one': 1, ':now': new Date().toISOString(),
            ':expected': request.version, ':open': REQUEST_STATUS.OPEN, ...(done && { ':fulfilled': REQUEST_STATUS.FULFILLED }),
          },
        },
      });
    }
    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: items }));
      return {
        confirmed: true,
        applied,
        request: applied ? { ...request, quantityNeeded: remaining, version: request.version + 1, ...(remaining === 0 && { status: REQUEST_STATUS.FULFILLED }) } : request ?? null,
        note: applied ? undefined : 'Receipt confirmed. Nothing was subtracted because that request is closed or no longer asks for these items.',
      };
    } catch (err) {
      if (err.name !== 'TransactionCanceledException') throw err;
      const [claimReason] = err.CancellationReasons ?? [];
      if (claimReason?.Code === 'ConditionalCheckFailed') throw new HttpError(409, 'ALREADY_CONFIRMED', 'You already confirmed this delivery');
      // otherwise the request changed under us (version moved): loop and recompute from the fresh copy
    }
  }
  throw new HttpError(409, 'TRY_AGAIN', 'The request was changing at the same moment. Please try again.');
}

/** Deliveries waiting for this shelter's confirmation, with a preview of what confirming will do. */
export async function listIncoming({ shelterId }) {
  needShelter(shelterId);
  const claims = await scanAll({
    TableName: TABLES.claims,
    FilterExpression: 'deliveredToShelterId = :s AND #st = :d',
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: { ':s': shelterId, ':d': CLAIM_STATUS.DELIVERED },
  });
  if (!claims.length) return [];
  const { Responses } = await ddb.send(new BatchGetCommand({
    RequestItems: {
      [TABLES.bundles]: { Keys: claims.map((c) => ({ id: c.bundleId })), ConsistentRead: true },
      [TABLES.shelterRequests]: { Keys: [...new Set(claims.map((c) => c.deliveredToRequestId))].map((id) => ({ id })), ConsistentRead: true },
    },
  }));
  const bundles = Object.fromEntries(Responses[TABLES.bundles].map((b) => [b.id, b]));
  const requests = Object.fromEntries(Responses[TABLES.shelterRequests].map((r) => [r.id, r]));
  return claims
    .sort((a, b) => String(a.deliveredAt).localeCompare(String(b.deliveredAt)))
    .map((c) => {
      const request = requests[c.deliveredToRequestId] ?? null;
      const amountToApply = amountFor(request, bundles[c.bundleId]);
      return {
        bundleId: c.bundleId, volunteerName: c.volunteerName, deliveredAt: c.deliveredAt,
        contents: bundles[c.bundleId]?.contents ?? {},
        request: request && { id: request.id, itemType: request.itemType, quantityNeeded: request.quantityNeeded, status: request.status },
        amountToApply, remainingAfter: request ? request.quantityNeeded - amountToApply : null,
      };
    });
}
