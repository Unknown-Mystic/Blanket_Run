import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { ddb } from './lib/db.js';
import { HttpError, lambda } from './lib/http.js';
import { TABLES, ITEM_TYPES, REQUEST_STATUS } from './schema.js';

const EDITABLE = {
  itemType: (v) => ITEM_TYPES.includes(v),
  quantityNeeded: (v) => Number.isInteger(v) && v > 0,
  urgency: (v) => Number.isInteger(v) && v >= 1 && v <= 5,
  status: (v) => Object.values(REQUEST_STATUS).includes(v),
};

/**
 * A shelter changes what it needs. Optimistic lock on `version`.
 *
 * Input:  { requestId, expectedVersion, changes: { itemType?, quantityNeeded?, urgency?, status? } }
 * 200  -> { request }                       (version is now expectedVersion + 1)
 * 409  -> { error: 'STALE_VERSION', current } (someone else updated it first; re-read and retry)
 * 404  -> request does not exist
 *
 * Volunteers already en route are NOT notified here. Their Claim stores the request version
 * they were matched against, and getMyPickups compares it to the current version.
 */
export async function updateShelterRequest({ requestId, expectedVersion, changes }) {
  if (!requestId) throw new HttpError(400, 'BAD_REQUEST', 'requestId is required');
  if (!Number.isInteger(expectedVersion)) {
    throw new HttpError(400, 'BAD_REQUEST', 'expectedVersion (integer) is required');
  }
  const entries = Object.entries(changes ?? {});
  if (!entries.length) throw new HttpError(400, 'BAD_REQUEST', 'changes must contain at least one field');
  for (const [field, value] of entries) {
    if (!EDITABLE[field]) throw new HttpError(400, 'BAD_REQUEST', `"${field}" cannot be updated`);
    if (!EDITABLE[field](value)) throw new HttpError(400, 'BAD_REQUEST', `Invalid value for "${field}"`);
  }

  const names = { '#v': 'version' };
  const values = { ':expected': expectedVersion, ':one': 1, ':now': new Date().toISOString() };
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
        ConditionExpression: 'attribute_exists(id) AND #v = :expected',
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
    throw new HttpError(409, 'STALE_VERSION', 'This request was changed by someone else. Reload and try again.', {
      current: unmarshall(err.Item),
    });
  }
}

export const handler = lambda(updateShelterRequest);
