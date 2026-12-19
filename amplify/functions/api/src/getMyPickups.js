import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError, lambda } from './lib/http.js';
import { listOpenRequests } from './lib/queries.js';
import { pickBestRequest } from './lib/matching.js';
import { TABLES, CLAIM_STATUS } from './schema.js';

/**
 * Screen 3 data: a volunteer's active claims, each flagged if the shelter's need changed
 * since the claim was made ("needs changed" banner + suggested reroute).
 *
 * Input: { volunteerId }
 */
export async function getMyPickups({ volunteerId }) {
  if (!volunteerId) throw new HttpError(400, 'BAD_REQUEST', 'volunteerId is required');

  const { Items: allClaims = [] } = await ddb.send(
    new QueryCommand({
      TableName: TABLES.claims,
      IndexName: 'byVolunteer',
      KeyConditionExpression: 'volunteerId = :v',
      ExpressionAttributeValues: { ':v': volunteerId },
    }),
  );
  const claims = allClaims.filter((c) => c.status === CLAIM_STATUS.ACTIVE);
  if (!claims.length) return { pickups: [] };

  const requestIds = [...new Set(claims.map((c) => c.targetRequestId).filter(Boolean))];
  const { Responses } = await ddb.send(
    new BatchGetCommand({
      RequestItems: {
        [TABLES.bundles]: { Keys: claims.map((c) => ({ id: c.bundleId })), ConsistentRead: true },
        ...(requestIds.length && {
          [TABLES.shelterRequests]: { Keys: requestIds.map((id) => ({ id })), ConsistentRead: true },
        }),
      },
    }),
  );
  const bundles = Object.fromEntries((Responses[TABLES.bundles] ?? []).map((b) => [b.id, b]));
  const requests = Object.fromEntries((Responses[TABLES.shelterRequests] ?? []).map((r) => [r.id, r]));
  const openRequests = await listOpenRequests();

  const pickups = claims.map((claim) => {
    const bundle = bundles[claim.bundleId];
    const current = claim.targetRequestId ? requests[claim.targetRequestId] ?? null : null;

    const needsChanged = Boolean(claim.targetRequestId) && (!current || current.version !== claim.targetRequestVersion);
    const changes = !needsChanged
      ? []
      : current
        ? Object.keys(claim.targetSnapshot ?? {})
            .filter((f) => claim.targetSnapshot[f] !== current[f])
            .map((f) => ({ field: f, from: claim.targetSnapshot[f], to: current[f] }))
        : [{ field: 'status', from: claim.targetSnapshot?.status, to: 'removed' }];

    // Re-run the match whenever the target changed (or there never was one).
    const reroute = needsChanged || !claim.targetRequestId ? pickBestRequest(bundle, openRequests) : null;

    return {
      claim,
      bundle,
      targetRequest: current,
      needsChanged,
      changes,
      suggestedReroute: reroute && { ...reroute.request, distanceKm: reroute.distanceKm },
    };
  });

  return { pickups };
}

export const handler = lambda(getMyPickups);
