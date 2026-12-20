import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { scanAll } from './lib/queries.js';
import { TABLES, CLAIM_STATUS } from './schema.js';

const needShelter = (shelterId) => {
  if (!shelterId) throw new HttpError(403, 'NO_SHELTER', 'This account is not linked to a shelter');
};
const deliveriesTo = (shelterId) => scanAll({
  TableName: TABLES.claims,
  FilterExpression: 'deliveredToShelterId = :s AND #st = :d',
  ExpressionAttributeNames: { '#st': 'status' },
  ExpressionAttributeValues: { ':s': shelterId, ':d': CLAIM_STATUS.DELIVERED },
});

/** A shelter's notification feed: the latest deliveries made to it, newest first. Built from what delivery stored on the claim. */
export async function listNotifications({ shelterId }) {
  needShelter(shelterId);
  const claims = (await deliveriesTo(shelterId)).sort((a, b) => String(b.deliveredAt).localeCompare(String(a.deliveredAt))).slice(0, 20);
  return claims.map((c) => ({
    bundleId: c.bundleId, volunteerName: c.volunteerName, deliveredAt: c.deliveredAt,
    contents: c.deliveredContents ?? {}, effects: c.deliveredEffects ?? [], seen: Boolean(c.shelterSeen),
  }));
}

/** "Mark all as read" for this shelter only. */
export async function markNotificationsSeen({ shelterId }) {
  needShelter(shelterId);
  const unseen = (await deliveriesTo(shelterId)).filter((c) => !c.shelterSeen);
  await Promise.all(unseen.map((c) => ddb.send(new UpdateCommand({
    TableName: TABLES.claims, Key: { bundleId: c.bundleId },
    UpdateExpression: 'SET shelterSeen = :t', ConditionExpression: 'deliveredToShelterId = :s',
    ExpressionAttributeValues: { ':t': true, ':s': shelterId },
  }))));
  return { marked: unseen.length };
}
