// One Lambda behind one Function URL. Routes match the frontend's src/api.js.
import { handler as claim } from './src/claimBundle.js';
import { handler as pickups } from './src/getMyPickups.js';
import { handler as updateRequest } from './src/updateShelterRequest.js';
import { handler as deliver } from './src/markDelivered.js';
import { points, requests, impact } from './src/listings.js';
import { json, CORS } from './src/lib/http.js';

const routes = {
  'GET /collection-points': points,
  'GET /requests': requests,
  'POST /claim': claim,
  'GET /pickups': pickups,
  'POST /requests/update': updateRequest,
  'POST /deliver': deliver,
  'GET /impact': impact,
};

export const handler = async (event) => {
  const method = event.requestContext?.http?.method ?? 'GET';
  const path = (event.rawPath ?? '/').replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
  if (method === 'OPTIONS') return { statusCode: 204, headers: CORS };
  const route = routes[`${method} ${path}`];
  return route ? route(event) : json(404, { error: 'NOT_FOUND', message: `No route ${method} ${path}` });
};
