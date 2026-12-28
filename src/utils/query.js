import { ObjectId } from 'mongodb';

/**
 * Safely converts a string to a MongoDB ObjectId if valid, otherwise returns null.
 */
export function toObjectId(value) {
  if (!value) return null;
  if (value instanceof ObjectId) return value;
  if (typeof value === 'string' && ObjectId.isValid(value)) {
    return new ObjectId(value);
  }
  return null;
}

/**
 * Builds a filter matching either ObjectId _id, string _id, or Better Auth string id.
 */
export function buildUserIdFilter(id) {
  const oid = toObjectId(id);
  const orConditions = [{ _id: id }, { id }];
  if (oid) {
    orConditions.unshift({ _id: oid });
  }
  return { $or: orConditions };
}

/**
 * Parses and clamps pagination parameters from query strings.
 */
export function parsePagination(query = {}, defaultLimit = 12, maxLimit = 50) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const rawLimit = Number.parseInt(query.limit, 10) || defaultLimit;
  const limit = Math.min(maxLimit, Math.max(1, rawLimit));
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

/**
 * Escapes special regex characters in user-supplied search strings.
 */
export function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
