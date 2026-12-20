import { HttpError } from './http.js';
import { ITEM_TYPES, REQUEST_STATUS } from '../schema.js';

/** Fields a shelter may set on a request, and what a valid value looks like. */
export const EDITABLE = {
  itemType: (v) => ITEM_TYPES.includes(v),
  quantityNeeded: (v) => Number.isInteger(v) && v >= 1 && v <= 1000,
  urgency: (v) => Number.isInteger(v) && v >= 1 && v <= 5,
  status: (v) => v === REQUEST_STATUS.CANCELLED, // 'fulfilled' is set automatically when confirmed deliveries cover the need
};

/** Throws 400 on any unknown field or bad value. Returns the [field, value] pairs. */
export function checkFields(fields) {
  const entries = Object.entries(fields ?? {});
  for (const [field, value] of entries) {
    if (!EDITABLE[field]) throw new HttpError(400, 'BAD_REQUEST', `"${field}" cannot be set`);
    if (!EDITABLE[field](value)) throw new HttpError(400, 'BAD_REQUEST', `Invalid value for "${field}"`);
  }
  return entries;
}
