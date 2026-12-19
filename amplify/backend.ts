import { defineBackend } from '@aws-amplify/backend';
import { RemovalPolicy } from 'aws-cdk-lib';
import { AttributeType, BillingMode, ProjectionType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { FunctionUrlAuthType } from 'aws-cdk-lib/aws-lambda';
import { auth } from './auth/resource'; // remove these two lines (and from defineBackend)
import { data } from './data/resource'; // if your project has no auth/data folders
import { api } from './functions/api/resource';

const backend = defineBackend({ auth, data, api });

// DynamoDB tables (names must match src/schema.js keys; the real names are passed in as env vars below)
const stack = backend.createStack('BlanketRunTables');
const makeTable = (id: string, pk: string) =>
  new Table(stack, id, {
    partitionKey: { name: pk, type: AttributeType.STRING },
    billingMode: BillingMode.PAY_PER_REQUEST,
    removalPolicy: RemovalPolicy.DESTROY, // hackathon: tables are deleted with the sandbox
  });

const collectionPoints = makeTable('CollectionPoints', 'id');
const bundles = makeTable('Bundles', 'id');
const shelterRequests = makeTable('ShelterRequests', 'id');
const claims = makeTable('Claims', 'bundleId');
claims.addGlobalSecondaryIndex({
  indexName: 'byVolunteer',
  partitionKey: { name: 'volunteerId', type: AttributeType.STRING },
  sortKey: { name: 'claimedAt', type: AttributeType.STRING },
  projectionType: ProjectionType.ALL,
});

// Permissions (transactions use the same PutItem/UpdateItem permissions) + table names for the Lambda
const lambdaFn = backend.api.resources.lambda;
[collectionPoints, bundles, shelterRequests, claims].forEach((t) => t.grantReadWriteData(lambdaFn));
backend.api.addEnvironment('COLLECTION_POINTS_TABLE', collectionPoints.tableName);
backend.api.addEnvironment('BUNDLES_TABLE', bundles.tableName);
backend.api.addEnvironment('SHELTER_REQUESTS_TABLE', shelterRequests.tableName);
backend.api.addEnvironment('CLAIMS_TABLE', claims.tableName);

// Public URL (no login) - fine for a hackathon demo, not for production.
const url = lambdaFn.addFunctionUrl({ authType: FunctionUrlAuthType.NONE });

backend.addOutput({
  custom: {
    apiUrl: url.url,
    region: stack.region,
    tables: {
      collectionPoints: collectionPoints.tableName,
      bundles: bundles.tableName,
      shelterRequests: shelterRequests.tableName,
      claims: claims.tableName,
    },
  },
});
