import { sendError } from '../utils/response.js';

/**
 * Restricts access to users whose role is included in `allowedRoles`.
 * Must run after `verifyToken`.
 */
export function verifyRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, { statusCode: 401, message: 'Authentication required.' });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return sendError(res, {
        statusCode: 403,
        message: 'Forbidden: insufficient permissions for this resource.',
      });
    }

    return next();
  };
}

/**
 * Restricts access to approved sellers only.
 * Pending or rejected sellers receive 403 Forbidden.
 */
export function verifyApprovedSeller(req, res, next) {
  if (!req.user) {
    return sendError(res, { statusCode: 401, message: 'Authentication required.' });
  }

  if (req.user.role !== 'seller' || req.user.sellerStatus !== 'approved') {
    return sendError(res, {
      statusCode: 403,
      message: 'Forbidden: an approved seller account is required.',
    });
  }

  return next();
}
