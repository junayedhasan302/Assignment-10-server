import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { jwt } from 'better-auth/plugins';
import { getClient, getDB } from './db.js';

let authInstance = null;

/**
 * Initializes (or returns the cached) Better Auth instance bound to the active
 * MongoDB database. Returns null if the database is not connected.
 */
export function initAuth(forceReinit = false) {
  if (authInstance && !forceReinit) {
    return authInstance;
  }

  const db = getDB();

  if (!db) {
    return null;
  }

  const baseURL = process.env.BETTER_AUTH_URL || `http://localhost:${process.env.PORT || 5000}`;
  const secret = process.env.BETTER_AUTH_SECRET || 'dev-only-change-this-secret-before-production-32chars';
  const trustedOrigin = process.env.CLIENT_URL || 'http://localhost:3000';

  authInstance = betterAuth({
    database: mongodbAdapter(db),
    baseURL,
    secret,
    trustedOrigins: [trustedOrigin, baseURL],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
    },
    user: {
      modelName: 'users',
      additionalFields: {
        profileImage: { type: 'string', required: false, defaultValue: '' },
        phone: { type: 'string', required: false, defaultValue: '' },
        address: { type: 'string', required: false, defaultValue: '' },
        role: { type: 'string', required: false, defaultValue: 'user', input: false },
        sellerStatus: { type: 'string', required: false, defaultValue: null, input: false },
        businessName: { type: 'string', required: false, defaultValue: '' },
        businessDescription: { type: 'string', required: false, defaultValue: '' },
        isBanned: { type: 'boolean', required: false, defaultValue: false, input: false },
        wishlist: { type: 'string[]', required: false, defaultValue: [], input: false },
      },
    },
    plugins: [
      jwt({
        jwt: {
          expirationTime: '7d',
          definePayload: ({ user }) => ({
            sub: user.id,
            email: user.email,
            name: user.name,
            role: user.role || 'user',
            sellerStatus: user.sellerStatus || null,
          }),
        },
      }),
    ],
  });

  return authInstance;
}

export function getAuth() {
  return authInstance || initAuth();
}

export function resetAuth() {
  authInstance = null;
}
