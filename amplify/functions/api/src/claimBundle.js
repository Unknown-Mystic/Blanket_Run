import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError, pick } from './lib/http.js';
import { listAvailableBundles, listOpenRequests } from './lib/queries.js';
import { nearestBundle, pickBestRequest } from './lib/matching.js';
import { TABLES, BUNDLE_STATUS, CLAIM_STATUS } from './schema.js';

/**
 * Claim a bundle for a volunteer. Exactly one concurrent caller can win.
 *
 * Input:  { bundleId, volunteerId, expectedVersion?, volunteerLocation? }
 * 200  -> { claim, bundle, targetShelter }
 * 409  -> { error: 'ALREADY_CLAIMED' | 'STALE_VERSION', message, bundle, suggestion }
 *
 * How the race is decided: one DynamoDB transaction that
 *   (1) flips the Bundle to `claimed` ONLY IF status = available (and version = expectedVersion,
 *       when the client sends one) and bumps `version`, and
 *   (2) writes the Claim record ONLY IF none exists for that bundle (second safety net).
 * Both succeed or neither does, so there is never a "claimed bundle with no claim".
 */
export async function claimBundle({ bundleId, volunteerId, volunteerName, expectedVersion, volunteerLocation }) {
  if (!bundleId || !volunteerId) {
    throw new HttpError(400, 'BAD_REQUEST', 'bundleId and volunteerId are required');
  }
  if (expectedVersion !== undefined && !Number.isInteger(expectedVersion)) {
    throw new HttpError(400, 'BAD_REQUEST', 'expectedVersion must be an integer');
  }

  const { Item: bundle } = await ddb.send(new GetCommand({ TableName: TABLES.bundles, Key: { id: bundleId } }));
  if (!bundle) throw new HttpError(404, 'BUNDLE_NOT_FOUND', `No bundle ${bundleId}`);

  const from = volunteerLocation ?? bundle.location;

  // Fast path: already taken before we even try. (The transaction below is what actually guarantees safety.)
  if (bundle.status !== BUNDLE_STATUS.AVAILABLE) {
    throw await conflict('ALREADY_CLAIMED', bundle, from);
  }

  // Match this bundle to the best shelter now, and snapshot the request so we can detect later changes.
  const match = pickBestRequest(bundle, await listOpenRequests());
  const target = match?.request;
  const now = new Date().toISOString();

  const claim = {
    bundleId,
    volunteerId,
    volunteerName, // shown to the shelter when it confirms receipt
    claimedAt: now,
    collectionPointId: bundle.collectionPointId,
    status: CLAIM_STATUS.ACTIVE,
    targetRequestId: target?.id,
    targetRequestVersion: target?.version,
    targetSnapshot: target && pick(target, ['itemType', 'quantityNeeded', 'urgency', 'status']),
  };

  const useVersion = expectedVersion !== undefined;
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: TABLES.bundles,
              Key: { id: bundleId },
              UpdateExpression: 'SET #s = :claimed, claimedBy = :vol, claimedAt = :now, #v = #v + :one',
              ConditionExpression: useVersion ? '#s = :available AND #v = :expected' : '#s = :available',
              ExpressionAttributeNames: { '#s': 'status', '#v': 'version' },
              ExpressionAttributeValues: {
                ':claimed': BUNDLE_STATUS.CLAIMED,
                ':available': BUNDLE_STATUS.AVAILABLE,
                ':vol': volunteerId,
                ':now': now,
                ':one': 1,
                ...(useVersion && { ':expected': expectedVersion }),
              },
              ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
            },
          },
          {
            Put: {
              TableName: TABLES.claims,
              Item: claim,
              ConditionExpression: 'attribute_not_exists(bundleId)',
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (err.name !== 'TransactionCanceledException') throw err;
    const [bundleReason, claimReason] = err.CancellationReasons ?? [];

    if (bundleReason?.Code === 'ConditionalCheckFailed') {
      const current = bundleReason.Item ? unmarshall(bundleReason.Item) : null;
      // Still available but version moved => someone edited the bundle, not claimed it.
      const code = current?.status === BUNDLE_STATUS.AVAILABLE ? 'STALE_VERSION' : 'ALREADY_CLAIMED';
      throw await conflict(code, current ?? { id: bundleId }, from);
    }
    // Another claim transaction is mid-flight on this very bundle, or the claim row already exists.
    if (bundleReason?.Code === 'TransactionConflict' || claimReason?.Code === 'ConditionalCheckFailed') {
      throw await conflict('ALREADY_CLAIMED', { id: bundleId }, from);
    }
    throw err;
  }

  return {
    claim,
    bundle: { ...bundle, status: BUNDLE_STATUS.CLAIMED, claimedBy: volunteerId, claimedAt: now, version: bundle.version + 1 },
    targetShelter: match ? { ...match.request, distanceKm: match.distanceKm } : null,
  };
}

/** Build the friendly 409: "someone just claimed this, here's the next closest one". */
async function conflict(code, currentBundle, from) {
  const available = await listAvailableBundles();
  const suggestion = nearestBundle(available, from, currentBundle.id);
  const message =
    code === 'STALE_VERSION'
      ? 'This bundle was just updated. Refresh to see the latest contents.'
      : suggestion
        ? 'Someone just claimed this bundle. Here is the next closest one.'
        : 'Someone just claimed this bundle, and no others are available right now.';
  return new HttpError(409, code, message, {
    bundle: pick(currentBundle, ['id', 'status', 'version', 'contents']),
    suggestion,
  });
}

