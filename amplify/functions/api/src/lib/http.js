/** Small helpers so every Lambda handler returns the same JSON shape. */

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
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json', ...CORS },
  body: JSON.stringify(body),
});

/** Merge path params, query string and JSON body (also accepts a bare object for direct invokes). */
export function parseInput(event = {}) {
  let body = event.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { throw new HttpError(400, 'BAD_JSON', 'Request body is not valid JSON'); }
  }
  const looksLikeHttpEvent = 'body' in event || 'queryStringParameters' in event || 'pathParameters' in event || 'requestContext' in event;
  return { ...(looksLikeHttpEvent ? {} : event), ...event.queryStringParameters, ...event.pathParameters, ...body };
}

/** Wrap a (input) => result function into a Lambda handler. */
export const lambda = (fn) => async (event) => {
  try {
    return json(200, await fn(parseInput(event)));
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { error: err.code, message: err.message, ...err.details });
    console.error(err);
    return json(500, { error: 'INTERNAL', message: 'Something went wrong' });
  }
};

export const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));
