import * as mock from './mock.js';

// Every call resolves to { status, data } - the same shape the Lambda handlers return.
const BASE = import.meta.env.VITE_API_URL;
const http = (method, path, body) =>
  fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, data: await r.json() }));

const real = {
  points: () => http('GET', '/collection-points'),                       // [{...point, stock, bundles:[available]}]
  requests: ({ lat, lng }) => http('GET', `/requests?lat=${lat}&lng=${lng}`), // [{request, distanceKm}] ranked
  claim: (b) => http('POST', '/claim', b),                               // claimBundle
  myPickups: ({ volunteerId }) => http('GET', `/pickups?volunteerId=${volunteerId}`), // getMyPickups
  updateRequest: (b) => http('POST', '/requests/update', b),             // updateShelterRequest
  deliver: (b) => http('POST', '/deliver', b),                           // markDelivered (not built yet)
  impact: () => http('GET', '/impact'),                                  // { blankets, shelters } (not built yet)
  subscribe: (cb) => { const t = setInterval(cb, 3000); return () => clearInterval(t); }, // swap for Streams/AppSync later
};

export const MOCK = !BASE;
export const api = MOCK ? mock : real;
