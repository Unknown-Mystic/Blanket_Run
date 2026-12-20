// The only place that decides WHO is calling and WHAT they may do.
// Identity always comes from the verified token, never from the request body or query string.
import { claimBundle } from './claimBundle.js';
import { getMyPickups } from './getMyPickups.js';
import { markDelivered } from './markDelivered.js';
import { updateShelterRequest } from './updateShelterRequest.js';
import { createShelterRequest, listMyRequests } from './shelterRequests.js';
import { listPoints, listRanked, getImpact, getPublicImpact } from './listings.js';
import { listNotifications, markNotificationsSeen } from './notifications.js';
import { HttpError, CORS, json, parseInput, respond } from './lib/http.js';

const ANY = ['volunteer', 'shelter'];

// `{ ...input, volunteerId: user.sub }` puts the token's identity LAST, so a spoofed body value loses.
const routes = {
  'GET /collection-points': { roles: ANY, run: () => listPoints() },
  'GET /requests': { roles: ANY, run: (input) => listRanked(input) },
  'GET /public/impact': { public: true, run: () => getPublicImpact() }, // totals only, no names or places
  'GET /impact': { roles: ANY, run: (_input, user) => getImpact(user) },
  'POST /claim': { roles: ['volunteer'], run: (input, user) => claimBundle({ ...input, volunteerId: user.sub, volunteerName: user.email?.split('@')[0] }) },
  'GET /pickups': { roles: ['volunteer'], run: (_input, user) => getMyPickups({ volunteerId: user.sub }) },
  'POST /deliver': { roles: ['volunteer'], run: (input, user) => markDelivered({ ...input, volunteerId: user.sub }) },
  'GET /notifications': { roles: ['shelter'], needsShelter: true, run: (_input, user) => listNotifications({ shelterId: user.shelterId }) },
  'POST /notifications/seen': { roles: ['shelter'], needsShelter: true, run: (_input, user) => markNotificationsSeen({ shelterId: user.shelterId }) },
  'GET /my-requests': { roles: ['shelter'], needsShelter: true, run: (_input, user) => listMyRequests({ shelterId: user.shelterId }) },
  'POST /requests': { roles: ['shelter'], needsShelter: true, run: (input, user) => createShelterRequest({ ...input, shelterId: user.shelterId }) },
  'POST /requests/update': {
    roles: ['shelter'],
    needsShelter: true,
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

  if (route.public) return respond(async () => route.run(parseInput(event)));

  return respond(async () => {
    const user = await authenticate(event, verify);
    if (!route.roles.includes(user.role)) throw new HttpError(403, 'FORBIDDEN', `This action is not available to ${user.role} accounts.`);
    if (route.needsShelter && !user.shelterId) throw new HttpError(403, 'NO_SHELTER', 'This account is not linked to a shelter.');
    return route.run(parseInput(event), user);
  });
};
