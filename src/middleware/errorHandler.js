import { sendError } from '../utils/response.js';

/**
 * Custom application error with HTTP status code.
 */
export class AppError extends Error {
  constructor(message, statusCode = 500, errors = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.errors = errors;
  }
}

/**
 * Handles requests to undefined routes.
 */
export function notFoundHandler(req, res) {
  return sendError(res, {
    statusCode: 404,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Centralized Express error-handling middleware.
 */
export function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || (err.type === 'entity.too.large' ? 413 : 500);
  const isProd = process.env.NODE_ENV === 'production';

  let message = err.message || 'Internal server error';
  if (statusCode === 413) {
    message = 'Request payload is too large.';
  } else if (isProd && statusCode >= 500) {
    message = 'Internal server error';
  }

  if (!isProd && statusCode >= 500) {
    console.error('[Server Error]', err);
  }

  return sendError(res, {
    statusCode,
    message,
    errors: isProd && statusCode >= 500 ? null : err.errors || null,
  });
}
