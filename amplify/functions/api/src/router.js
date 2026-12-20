// The only place that decides WHO is calling and WHAT they may do.
// Identity always comes from the verified token, never from the request body or query string.
import { claimBundle } from './claimBundle.js';
import { getMyPickups } from './getMyPickups.js';
import { markDelivered } from './markDelivered.js';
import { updateShelterRequest } from './updateShelterRequest.js';
import { listPoints, listRanked, getImpact } from './listings.js';
import { HttpError, CORS, json, parseInput, respond } from './lib/http.js';

const ANY = ['volunteer', 'shelter'];

// `{ ...input, volunteerId: user.sub }` puts the token's identity LAST, so a spoofed body value loses.
const routes = {
  'GET /collection-points': { roles: ANY, run: () => listPoints() },
  'GET /requests': { roles: ANY, run: (input) => listRanked(input) },
  'GET /impact': { roles: ANY, run: () => getImpact() },
  'POST /claim': { roles: ['volunteer'], run: (input, user) => claimBundle({ ...input, volunteerId: user.sub }) },
  'GET /pickups': { roles: ['volunteer'], run: (_input, user) => getMyPickups({ volunteerId: user.sub }) },
  'POST /deliver': { roles: ['volunteer'], run: (input, user) => markDelivered({ ...input, volunteerId: user.sub }) },
  'POST /requests/update': {
    roles: ['shelter'],
    run: (input, user) => updateShelterRequest({ ...input, shelterId: user.shelterId }),
  },
};

async function authenticate(event, verify) {
  const header = event.headers?.authorization ?? event.headers?.Authorization;
  const token = /^Bearer (.+)$/i.exec(header ?? '')?.[1];
  if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
  try {
    return await verify(token); // -> { sub, email, role, shelterId }
  } catch {
    throw new HttpError(401, 'INVALID_TOKEN', 'Your session has expired. Please sign in again.');
  }
}

/** `verify` is injected so tests can pass a fake; handler.js always passes the real Cognito verifier. */
export const createHandler = (verify) => async (event) => {
  const method = event.requestContext?.http?.method ?? 'GET';
  const path = (event.rawPath ?? '/').replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
  if (method === 'OPTIONS') return { statusCode: 204, headers: CORS };

  const route = routes[`${method} ${path}`];
  if (!route) return json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` });

  return respond(async () => {
    const user = await authenticate(event, verify);
    if (!route.roles.includes(user.role)) throw new HttpError(403, 'FORBIDDEN', `This action is not available to ${user.role} accounts.`);
    return route.run(parseInput(event), user);
  });
};
