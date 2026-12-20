import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { checkFields } from './lib/validate.js';
import { TABLES } from './schema.js';

/**
 * A shelter changes what it needs. Optimistic lock on `version`.
 *
 * Input:  { requestId, expectedVersion, changes: {...}, shelterId }   (shelterId comes from the verified token)
 * 403  -> the request belongs to a different shelter
 * 200  -> { request }                       (version is now expectedVersion + 1)
 * 409  -> { error: 'STALE_VERSION', current } (someone else updated it first; re-read and retry)
 * 404  -> request does not exist
 *
 * Volunteers already en route are NOT notified here. Their Claim stores the request version
 * they were matched against, and getMyPickups compares it to the current version.
 */
export async function updateShelterRequest({ requestId, expectedVersion, changes, shelterId }) {
  if (!shelterId) throw new HttpError(403, 'NO_SHELTER', 'This account is not linked to a shelter');
  if (!requestId) throw new HttpError(400, 'BAD_REQUEST', 'requestId is required');
  if (!Number.isInteger(expectedVersion)) {
    throw new HttpError(400, 'BAD_REQUEST', 'expectedVersion (integer) is required');
  }
  const entries = checkFields(changes);
  if (!entries.length) throw new HttpError(400, 'BAD_REQUEST', 'changes must contain at least one field');

  const names = { '#v': 'version' };
  const values = { ':sid': shelterId, ':expected': expectedVersion, ':one': 1, ':now': new Date().toISOString() };
  const sets = ['#v = #v + :one', 'updatedAt = :now'];
  for (const [field, value] of entries) {
    names[`#${field}`] = field;
    values[`:${field}`] = value;
    sets.push(`#${field} = :${field}`);
  }

  try {
    const res = await ddb.send(
      new UpdateCommand({
        TableName: TABLES.shelterRequests,
        Key: { id: requestId },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: 'attribute_exists(id) AND shelterId = :sid AND #v = :expected',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { request: res.Attributes };
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    if (!err.Item) throw new HttpError(404, 'REQUEST_NOT_FOUND', `No shelter request ${requestId}`);
    const current = unmarshall(err.Item);
    if (current.shelterId !== shelterId) throw new HttpError(403, 'NOT_YOUR_REQUEST', 'You can only edit requests that belong to your shelter');
    throw new HttpError(409, 'STALE_VERSION', 'This request was changed by someone else. Reload and try again.', { current });
  }
}

