import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { openRequestsFor, planEffects, effectSummary } from './lib/effects.js';
import { TABLES, BUNDLE_STATUS, CLAIM_STATUS, REQUEST_STATUS } from './schema.js';

/**
 * Volunteer delivers a bundle. Input: { bundleId, volunteerId (token), requestId? }
 * `requestId` is the shelter the volunteer is really delivering to (e.g. the suggested reroute);
 * it defaults to the shelter the bundle was matched to at claim time.
 *
 * ONE transaction does everything: the claim and bundle become `delivered`, and EVERY item in the bundle
 * reduces that shelter's matching open requests (a request reaching 0 becomes `fulfilled`). The shelter does not
 * confirm anything; it gets a notification (see notifications.js) built from the data stored on the claim.
 */
export async function markDelivered({ bundleId, volunteerId, requestId }) {
  if (!bundleId || !volunteerId) throw new HttpError(400, 'BAD_REQUEST', 'bundleId and volunteerId are required');
  const get = async (TableName, Key) => (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;

  const claim = await get(TABLES.claims, { bundleId });
  if (!claim) throw new HttpError(404, 'CLAIM_NOT_FOUND', 'No claim for that bundle');
  if (claim.volunteerId !== volunteerId) throw new HttpError(403, 'NOT_YOUR_CLAIM', 'This pickup belongs to another volunteer');
  if (claim.status !== CLAIM_STATUS.ACTIVE) { // already delivered: harmless repeat, nothing is applied twice
    return { delivered: true, shelterName: claim.deliveredToShelterName, applied: claim.deliveredQuantity ?? 0, effects: claim.deliveredEffects ?? [] };
  }

  const destId = requestId ?? claim.targetRequestId;
  if (!destId) throw new HttpError(400, 'NO_DESTINATION', 'Pick a shelter to deliver to');
  const [bundle, dest] = await Promise.all([get(TABLES.bundles, { id: bundleId }), get(TABLES.shelterRequests, { id: destId })]);

  const wants = dest && dest.status === REQUEST_STATUS.OPEN && (bundle?.contents?.[dest.itemType] ?? 0) > 0;
  if (!wants) {
    if (requestId) throw new HttpError(400, 'BAD_DESTINATION', 'That shelter is not asking for anything in this bundle');
    throw new HttpError(409, 'NEEDS_REROUTE', 'That shelter no longer needs this bundle. Deliver to the suggested shelter instead.');
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const effects = planEffects(await openRequestsFor(dest.shelterId), bundle);
    const applied = effects.reduce((n, e) => n + e.applied, 0);
    const now = new Date().toISOString();

    const items = [
      {
        Update: {
          TableName: TABLES.claims, Key: { bundleId },
          UpdateExpression: 'SET #s = :done, deliveredAt = :now, deliveredToRequestId = :rid, deliveredToShelterId = :sid, deliveredToShelterName = :sn, deliveredContents = :contents, itemsTotal = :items, blankets = :b, deliveredQuantity = :applied, deliveredEffects = :fx, shelterSeen = :no',
          ConditionExpression: '#s = :active',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: {
            ':done': CLAIM_STATUS.DELIVERED, ':active': CLAIM_STATUS.ACTIVE, ':now': now,
            ':rid': dest.id, ':sid': dest.shelterId, ':sn': dest.shelterName, ':contents': bundle.contents,
            ':items': Object.values(bundle.contents).reduce((n, q) => n + q, 0), ':b': bundle.contents.blanket ?? 0,
            ':applied': applied, ':fx': effects.map(effectSummary), ':no': false,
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
      ...effects.map((e) => ({
        Update: {
          TableName: TABLES.shelterRequests, Key: { id: e.request.id },
          UpdateExpression: `SET quantityNeeded = :q, quantityReceived = if_not_exists(quantityReceived, :zero) + :applied, #v = #v + :one, updatedAt = :now${e.to === 0 ? ', #s = :fulfilled' : ''}`,
          ConditionExpression: '#v = :expected AND #s = :open',
          ExpressionAttributeNames: { '#v': 'version', '#s': 'status' },
          ExpressionAttributeValues: {
            ':q': e.to, ':applied': e.applied, ':zero': 0, ':one': 1, ':now': now,
            ':expected': e.request.version, ':open': REQUEST_STATUS.OPEN, ...(e.to === 0 && { ':fulfilled': REQUEST_STATUS.FULFILLED }),
          },
        },
      })),
    ];

    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: items }));
      return { delivered: true, shelterName: dest.shelterName, applied, effects: effects.map(effectSummary) };
    } catch (err) {
      if (err.name !== 'TransactionCanceledException') throw err;
      const [claimReason, bundleReason] = err.CancellationReasons ?? [];
      if (claimReason?.Code === 'ConditionalCheckFailed' || bundleReason?.Code === 'ConditionalCheckFailed') {
        throw new HttpError(409, 'ALREADY_DELIVERED', 'This pickup was already marked delivered');
      }
      // a request changed under us (its version moved): loop and plan again from fresh data
    }
  }
  throw new HttpError(409, 'TRY_AGAIN', "The shelter's requests were changing at the same moment. Please try again.");
}
