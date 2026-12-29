import { connectDB } from './db.js';
import { ensureIndexes } from './indexes.js';
import { initAuth } from './auth.js';

let initPromise = null;
let initialized = false;

/**
 * Idempotently bootstraps MongoDB connection, indexes, and Better Auth in order.
 * Concurrent cold-start requests share the same in-flight promise.
 * On failure, the cached promise is cleared so later invocations can retry.
 */
export async function ensureAppInitialized(deps = {}) {
  if (initialized && !deps.force) {
    return true;
  }

  if (initPromise && !deps.force) {
    return initPromise;
  }

  const doConnect = deps.connectDB || connectDB;
  const doIndexes = deps.ensureIndexes || ensureIndexes;
  const doAuth = deps.initAuth || initAuth;

  const task = (async () => {
    try {
      const db = await doConnect();
      if (db) {
        await doIndexes(db);
        doAuth();
      }
      initialized = true;
      return Boolean(db);
    } catch (error) {
      initPromise = null;
      initialized = false;
      throw error;
    }
  })();

  if (!deps.force) {
    initPromise = task;
  }

  return task;
}

export function resetBootstrapState() {
  initPromise = null;
  initialized = false;
}
