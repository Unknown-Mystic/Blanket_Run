import { defineBackend } from '@aws-amplify/backend';
import { RemovalPolicy } from 'aws-cdk-lib';
import { AttributeType, BillingMode, ProjectionType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { FunctionUrlAuthType } from 'aws-cdk-lib/aws-lambda';
import { auth } from './auth/resource';
import { api } from './functions/api/resource';

// `data` is intentionally gone: it was the unused default todo schema.
const backend = defineBackend({ auth, api });

// Users can set ONLY their email through the app. role and shelterId can be written only by an
// admin (AWS CLI/console), so nobody can sign up as a shelter by editing the signup request.
backend.auth.resources.cfnResources.cfnUserPoolClient.writeAttributes = ['email'];

// ---- DynamoDB tables -------------------------------------------------------------------------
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
const shelters = makeTable('Shelters', 'id');
claims.addGlobalSecondaryIndex({
  indexName: 'byVolunteer',
  partitionKey: { name: 'volunteerId', type: AttributeType.STRING },
  sortKey: { name: 'claimedAt', type: AttributeType.STRING },
  projectionType: ProjectionType.ALL,
});

// ---- Lambda wiring ---------------------------------------------------------------------------
const lambdaFn = backend.api.resources.lambda;
[collectionPoints, bundles, shelterRequests, claims, shelters].forEach((t) => t.grantReadWriteData(lambdaFn));

backend.api.addEnvironment('COLLECTION_POINTS_TABLE', collectionPoints.tableName);
backend.api.addEnvironment('BUNDLES_TABLE', bundles.tableName);
backend.api.addEnvironment('SHELTER_REQUESTS_TABLE', shelterRequests.tableName);
backend.api.addEnvironment('CLAIMS_TABLE', claims.tableName);
backend.api.addEnvironment('SHELTERS_TABLE', shelters.tableName);
// Not secrets: the pool and client IDs only tell the Lambda which tokens to accept.
backend.api.addEnvironment('USER_POOL_ID', backend.auth.resources.userPool.userPoolId);
backend.api.addEnvironment('USER_POOL_CLIENT_ID', backend.auth.resources.userPoolClient.userPoolClientId);

// The URL itself stays open (authType NONE); handler.js rejects any request without a valid token.
// CORS (including the Authorization header) is answered in code by src/lib/http.js, so do NOT
// also add a `cors` block here: browsers reject duplicated CORS headers.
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
      shelters: shelters.tableName,
    },
  },
});
