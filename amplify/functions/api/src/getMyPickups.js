import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { listOpenRequests } from './lib/queries.js';
import { pickBestRequest } from './lib/matching.js';
import { TABLES, CLAIM_STATUS } from './schema.js';

/**
 * Screen 3 data. Input: { volunteerId } (from the token)
 * - active claims, each flagged `needsChanged` (+ diff + suggestedReroute) if the shelter's need moved
 * - delivered claims still waiting for the shelter to confirm: `awaitingConfirmation: true`
 * Confirmed claims are finished and not listed.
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
  const awaiting = allClaims.filter((c) => c.status === CLAIM_STATUS.DELIVERED);
  if (!claims.length && !awaiting.length) return { pickups: [] };

  const requestIds = [...new Set(claims.map((c) => c.targetRequestId).filter(Boolean))];
  const { Responses } = await ddb.send(
    new BatchGetCommand({
      RequestItems: {
        [TABLES.bundles]: { Keys: [...claims, ...awaiting].map((c) => ({ id: c.bundleId })), ConsistentRead: true },
        ...(requestIds.length && {
          [TABLES.shelterRequests]: { Keys: requestIds.map((id) => ({ id })), ConsistentRead: true },
        }),
      },
    }),
  );
  const bundles = Object.fromEntries((Responses[TABLES.bundles] ?? []).map((b) => [b.id, b]));
  const requests = Object.fromEntries((Responses[TABLES.shelterRequests] ?? []).map((r) => [r.id, r]));
  const openRequests = claims.length ? await listOpenRequests() : [];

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

    const reroute = needsChanged || !claim.targetRequestId ? pickBestRequest(bundle, openRequests) : null;

    return {
      claim, bundle, targetRequest: current, needsChanged, changes,
      suggestedReroute: reroute && { ...reroute.request, distanceKm: reroute.distanceKm },
    };
  });

  const waiting = awaiting.map((claim) => ({
    claim, bundle: bundles[claim.bundleId], awaitingConfirmation: true, needsChanged: false, changes: [],
    shelterName: claim.deliveredToShelterName,
  }));
  return { pickups: [...pickups, ...waiting] };
}
