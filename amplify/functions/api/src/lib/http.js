/** Small helpers so every response has the same JSON shape. */

export class HttpError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', ...CORS },
  body: JSON.stringify(body),
});

/** Merge query string and JSON body. The router overrides identity fields afterwards. */
export function parseInput(event = {}) {
  let body = event.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { throw new HttpError(400, 'BAD_JSON', 'Request body is not valid JSON'); }
  }
  return { ...event.queryStringParameters, ...event.pathParameters, ...body };
}

/** Run some work and turn the result or any error into an HTTP response. */
export const respond = async (work) => {
  try {
    return json(200, await work());
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { error: err.code, message: err.message, ...err.details });
    console.error(err);
    return json(500, { error: 'INTERNAL', message: 'Something went wrong' });
  }
};

export const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
