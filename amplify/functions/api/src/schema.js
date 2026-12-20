// ---------------------------------------------------------------------------
// Blanket Run – data schema
// ---------------------------------------------------------------------------

export const ITEM_TYPES = ['blanket', 'jacket', 'sleeping_bag', 'socks'];

export const BUNDLE_STATUS = { AVAILABLE: 'available', CLAIMED: 'claimed', DELIVERED: 'delivered' };
export const REQUEST_STATUS = { OPEN: 'open', FULFILLED: 'fulfilled', CANCELLED: 'cancelled' };
// active -> delivered (volunteer says done, nothing credited yet) -> confirmed (the receiving shelter agrees)
export const CLAIM_STATUS = { ACTIVE: 'active', DELIVERED: 'delivered', CONFIRMED: 'confirmed' };

export const TABLES = {
  collectionPoints: process.env.COLLECTION_POINTS_TABLE ?? 'CollectionPoints',
  bundles: process.env.BUNDLES_TABLE ?? 'Bundles',
  shelterRequests: process.env.SHELTER_REQUESTS_TABLE ?? 'ShelterRequests',
  claims: process.env.CLAIMS_TABLE ?? 'Claims',
  shelters: process.env.SHELTERS_TABLE ?? 'Shelters',
};

/**
 * @typedef {{ lat: number, lng: number }} LatLng
 *
 * @typedef {Object} CollectionPoint
 * @property {string} id                    PK
 * @property {string} name
 * @property {string} address
 * @property {LatLng} location
 * NOTE: there is deliberately NO stock field. Stock = sum of the contents of
 * that point's `available` bundles (see getStockByCollectionPoint). Storing a
 * counter would drift and make every claim at a point contend on one item.
 *
 * @typedef {Object} Bundle
 * @property {string} id                    PK
 * @property {string} collectionPointId
 * @property {string} collectionPointName   denormalised for the UI
 * @property {LatLng} location              denormalised from the collection point
 * @property {Record<string, number>} contents   e.g. { blanket: 8, jacket: 2 }
 * @property {'available'|'claimed'|'delivered'} status
 * @property {string} [claimedBy]
 * @property {string} [claimedAt]
 * @property {number} version               optimistic lock, starts at 1
 * @property {string} createdAt
 *
 * @typedef {Object} ShelterRequest
 * @property {string} id                    PK
 * @property {string} shelterId
 * @property {string} shelterName
 * @property {string} address
 * @property {LatLng} location
 * @property {string} itemType
 * @property {number} quantityNeeded
 * @property {number} urgency               1 (low) .. 5 (critical)
 * @property {'open'|'fulfilled'|'cancelled'} status
 * @property {number} version               optimistic lock, starts at 1
 * @property {string} createdAt
 * @property {string} updatedAt
 *
 * @typedef {Object} Claim
 * @property {string} bundleId              PK (one claim per bundle)
 * @property {string} volunteerId           GSI byVolunteer (PK)
 * @property {string} claimedAt             GSI byVolunteer (SK)
 * @property {string} collectionPointId
 * @property {'active'|'delivered'} status
 * @property {string} [targetRequestId]     shelter this bundle was matched to
 * @property {number} [targetRequestVersion] request version at claim time
 * @property {{itemType:string, quantityNeeded:number, urgency:number, status:string}} [targetSnapshot]
 */

/** DynamoDB table definitions (used by scripts/createTables.js). */
export const TABLE_DEFINITIONS = [
  {
    TableName: TABLES.collectionPoints,
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
    BillingMode: 'PAY_PER_REQUEST',
  },
  {
    TableName: TABLES.bundles,
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
    BillingMode: 'PAY_PER_REQUEST',
  },
  {
    TableName: TABLES.shelterRequests,
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
    BillingMode: 'PAY_PER_REQUEST',
  },
  {
    TableName: TABLES.claims,
    KeySchema: [{ AttributeName: 'bundleId', KeyType: 'HASH' }],
    AttributeDefinitions: [
      { AttributeName: 'bundleId', AttributeType: 'S' },
      { AttributeName: 'volunteerId', AttributeType: 'S' },
      { AttributeName: 'claimedAt', AttributeType: 'S' },
    ],
    GlobalSecondaryIndexes: [
      {
        IndexName: 'byVolunteer',
        KeySchema: [
          { AttributeName: 'volunteerId', KeyType: 'HASH' },
          { AttributeName: 'claimedAt', KeyType: 'RANGE' },
        ],
        Projection: { ProjectionType: 'ALL' },
      },
    ],
    BillingMode: 'PAY_PER_REQUEST',
  },
  {
    // One row per shelter account: the trusted source for name/address/location when it posts a request.
    TableName: TABLES.shelters,
    KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
    BillingMode: 'PAY_PER_REQUEST',
  },
];
