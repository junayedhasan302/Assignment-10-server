/**
 * Shared input validation helpers for Express controllers.
 */
export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isValidPositiveNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0;
}

export function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeImageUrls(images) {
  if (!Array.isArray(images)) return [];
  return images
    .map((img) => String(img || '').trim())
    .filter((img) => isValidHttpUrl(img));
}
