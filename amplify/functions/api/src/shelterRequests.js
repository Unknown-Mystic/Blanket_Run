import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb } from './lib/db.js';
import { HttpError } from './lib/http.js';
import { checkFields } from './lib/validate.js';
import { scanAll } from './lib/queries.js';
import { TABLES, REQUEST_STATUS } from './schema.js';

const needShelter = (shelterId) => {
  if (!shelterId) throw new HttpError(403, 'NO_SHELTER', 'This account is not linked to a shelter');
};

/**
 * A shelter posts a new request. Input: { itemType, quantityNeeded, urgency, shelterId (from the token) }
 * Name, address and location are copied from the Shelters table, never taken from the client.
 */
export async function createShelterRequest({ shelterId, itemType, quantityNeeded, urgency }) {
  needShelter(shelterId);
  const fields = { itemType, quantityNeeded, urgency };
  for (const [k, v] of Object.entries(fields)) if (v === undefined) throw new HttpError(400, 'BAD_REQUEST', `${k} is required`);
  checkFields(fields);

  const { Item: shelter } = await ddb.send(new GetCommand({ TableName: TABLES.shelters, Key: { id: shelterId } }));
  if (!shelter) throw new HttpError(404, 'SHELTER_NOT_FOUND', 'Your shelter profile is not set up yet. Ask the Blanket Run team.');

  const now = new Date().toISOString();
  const request = {
    id: `req-${randomUUID().slice(0, 8)}`,
    shelterId,
    shelterName: shelter.name,
    address: shelter.address,
    location: shelter.location,
    ...fields,
    status: REQUEST_STATUS.OPEN,
    quantityReceived: 0,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  await ddb.send(new PutCommand({ TableName: TABLES.shelterRequests, Item: request, ConditionExpression: 'attribute_not_exists(id)' }));
  return { request };
}

/** All of this shelter's requests (any status): open ones first, then newest. */
export async function listMyRequests({ shelterId }) {
  needShelter(shelterId);
  const items = await scanAll({
    TableName: TABLES.shelterRequests,
    FilterExpression: 'shelterId = :s',
    ExpressionAttributeValues: { ':s': shelterId },
  });
  const rank = (r) => (r.status === REQUEST_STATUS.OPEN ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
