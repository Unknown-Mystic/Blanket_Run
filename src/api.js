import { fetchAuthSession } from 'aws-amplify/auth';
import * as mock from './mock.js';
import outputs from './outputs.js';

// API URL: .env override first, otherwise the one the sandbox/hosted build wrote to amplify_outputs.json.
const BASE = (import.meta.env.VITE_API_URL || outputs.custom?.apiUrl || '').replace(/\/$/, '');
export const MOCK = import.meta.env.VITE_USE_MOCK === '1' || !BASE;

// Every call resolves to { status, data }. No volunteerId is ever sent: the server reads it from the token.
const http = async (method, path, body) => {
  const { tokens } = await fetchAuthSession(); // refreshes an expired token automatically
  const token = tokens?.idToken?.toString();
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
};

const real = {
  points: () => http('GET', '/collection-points'),
  requests: ({ lat, lng }) => http('GET', `/requests?lat=${lat}&lng=${lng}`),
  claim: ({ bundleId }) => http('POST', '/claim', { bundleId }),
  myPickups: () => http('GET', '/pickups'),
  myRequests: () => http('GET', '/my-requests'),
  createRequest: (b) => http('POST', '/requests', b),
  updateRequest: (b) => http('POST', '/requests/update', b),
  deliver: ({ bundleId, requestId }) => http('POST', '/deliver', { bundleId, requestId }),
  notifications: () => http('GET', '/notifications'),
  markSeen: () => http('POST', '/notifications/seen', {}),
  impact: () => http('GET', '/impact'),
  // Login page stats: no token on purpose. The server returns totals only.
  publicImpact: () => fetch(BASE + '/public/impact').then(async (r) => ({ status: r.status, data: await r.json() })),
  subscribe: (cb) => { const t = setInterval(cb, 3000); return () => clearInterval(t); },
};

// Mock mode has no login, so ?v=alice / ?v=bob still picks which volunteer you are.
const mockVolunteer = `vol-${(new URLSearchParams(location.search).get('v') ?? 'alice').toLowerCase()}`;
const mocked = {
  ...mock,
  publicImpact: async () => ({ status: 200, data: (await mock.impact()).data }),
  claim: (b) => mock.claim({ ...b, volunteerId: mockVolunteer }),
  myPickups: () => mock.myPickups({ volunteerId: mockVolunteer }),
  deliver: (b) => mock.deliver({ ...b, volunteerId: mockVolunteer }),
};

export const api = MOCK ? mocked : real;
