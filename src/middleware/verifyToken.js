import { createLocalJWKSet, jwtVerify } from 'jose';
import { ObjectId } from 'mongodb';
import { getAuth } from '../config/auth.js';
import { getDB } from '../config/db.js';
import { sendError } from '../utils/response.js';

/**
 * Resolves a user document from MongoDB `users` by Better Auth `sub` (which may
 * be an ObjectId string or a string `id` field depending on adapter config).
 */
async function findUserBySub(db, sub) {
  const usersCol = db.collection('users');
  const orConditions = [{ id: sub }];
  if (ObjectId.isValid(sub)) {
    orConditions.push({ _id: new ObjectId(sub) });
  }
  orConditions.push({ _id: sub });
  return usersCol.findOne({ $or: orConditions });
}

/**
 * Verifies a Bearer JWT issued by Better Auth using its JWKS endpoint/keys,
 * then loads the live user record from MongoDB so role, sellerStatus, and
 * ban state are always authoritative.
 */
async function authenticateFromHeader(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { error: { statusCode: 401, message: 'Authentication required. Missing Bearer token.' } };
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return { error: { statusCode: 401, message: 'Authentication required. Empty Bearer token.' } };
  }

  const auth = getAuth();
  const db = getDB();
  if (!auth || !db) {
    return { error: { statusCode: 503, message: 'Authentication service is unavailable.' } };
  }

  try {
    const jwks = await auth.api.getJwks();
    const keySet = createLocalJWKSet(jwks);
    const { payload } = await jwtVerify(token, keySet, {
      clockTolerance: 5,
    });

    if (!payload?.sub || typeof payload.sub !== 'string') {
      return { error: { statusCode: 401, message: 'Invalid token payload.' } };
    }

    const user = await findUserBySub(db, payload.sub);
    if (!user) {
      return { error: { statusCode: 401, message: 'Authenticated user account not found.' } };
    }

    if (user.isBanned) {
      return { error: { statusCode: 403, message: 'Your account has been suspended.' } };
    }

    return {
      user: {
        id: user._id ? user._id.toString() : user.id,
        email: user.email,
        name: user.name,
        role: user.role || 'user',
        sellerStatus: user.sellerStatus || null,
        businessName: user.businessName || '',
        isBanned: Boolean(user.isBanned),
        profileImage: user.profileImage || user.image || '',
      },
    };
  } catch {
    return { error: { statusCode: 401, message: 'Invalid or expired authentication token.' } };
  }
}

export async function verifyToken(req, res, next) {
  const result = await authenticateFromHeader(req.headers.authorization);
  if (result.error) {
    return sendError(res, result.error);
  }
  req.user = result.user;
  return next();
}

export async function optionalAuth(req, _res, next) {
  if (!req.headers.authorization) {
    req.user = null;
    return next();
  }
  const result = await authenticateFromHeader(req.headers.authorization);
  req.user = result.user || null;
  return next();
}
