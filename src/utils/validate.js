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

const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2MB

/**
 * Validates a profile avatar input (either an http/https URL or a base64
 * data URL for jpeg/png/webp up to 2MB).
 */
export function validateAvatarInput(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return { valid: false, error: 'Image data or URL is required.' };
  }

  const trimmed = value.trim();
  if (isValidHttpUrl(trimmed)) {
    return { valid: true, value: trimmed };
  }

  const match = trimmed.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return {
      valid: false,
      error: 'Only JPEG, PNG, or WebP images (or valid http/https URLs) are allowed.',
    };
  }

  const mime = match[1];
  if (!ALLOWED_IMAGE_MIME.includes(mime)) {
    return { valid: false, error: 'Unsupported image format.' };
  }

  const approxBytes = Math.ceil((match[2].length * 3) / 4);
  if (approxBytes > MAX_AVATAR_BYTES) {
    return { valid: false, error: 'Profile image must be 2MB or smaller.' };
  }

  return { valid: true, value: trimmed };
}
