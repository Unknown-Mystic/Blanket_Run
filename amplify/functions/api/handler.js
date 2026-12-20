// Lambda entry point. Verifies the Cognito ID token, then hands off to the router.
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { createHandler } from './src/router.js';

// Set from amplify/backend.ts. If either is missing, the Lambda fails at startup (on purpose).
const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID,
  clientId: process.env.USER_POOL_CLIENT_ID,
  tokenUse: 'id',
});

const ROLES = ['volunteer', 'shelter'];

export const handler = createHandler(async (token) => {
  const claims = await verifier.verify(token); // throws if signature, expiry, issuer or audience is wrong
  const role = ROLES.includes(claims['custom:role']) ? claims['custom:role'] : 'volunteer'; // missing -> volunteer
  return { sub: claims.sub, email: claims.email, role, shelterId: claims['custom:shelterId'] };
});
