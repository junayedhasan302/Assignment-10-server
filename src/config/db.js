import dns from 'node:dns';
import { MongoClient } from 'mongodb';

let client = null;
let db = null;
let connectPromise = null;

/**
 * Connects to MongoDB using MONGODB_URI (or an optional override URI for tests).
 * Reuses both warm connections and in-flight connection promises so concurrent
 * serverless cold-start invocations never open duplicate MongoClient instances.
 */
export async function connectDB(overrideUri = null, overrideDbName = null) {
  if (db && !overrideUri) {
    return db;
  }

  if (connectPromise && !overrideUri) {
    return connectPromise;
  }

  const uri = overrideUri || process.env.MONGODB_URI;
  const dbName = overrideDbName || process.env.MONGODB_DB_NAME || 'assignment_10';

  if (!uri) {
    console.warn('[DB] MONGODB_URI is not set. Skipping database connection.');
    return null;
  }

  // Only override DNS servers locally on Windows where Node SRV lookup can fail;
  // Vercel and Linux production runtimes use native DNS.
  if (uri.startsWith('mongodb+srv://') && process.platform === 'win32' && !process.env.VERCEL) {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  }

  const task = (async () => {
    const nextClient = new MongoClient(uri);
    try {
      await nextClient.connect();
      const nextDb = nextClient.db(dbName);
      client = nextClient;
      db = nextDb;
      console.log(`[DB] Connected to MongoDB database: ${dbName}`);
      return nextDb;
    } catch (error) {
      await nextClient.close().catch(() => {});
      if (!overrideUri) {
        connectPromise = null;
        client = null;
        db = null;
      }
      throw error;
    }
  })();

  if (!overrideUri) {
    connectPromise = task;
  }

  return task;
}

/**
 * Returns the active MongoDB database instance, or null if not connected.
 */
export function getDB() {
  return db;
}

/**
 * Returns the active MongoDB client instance, or null if not connected.
 */
export function getClient() {
  return client;
}

/**
 * Runs `work(session)` inside a MongoDB transaction when the deployment supports
 * transactions (replica set / mongos, e.g., MongoDB Atlas M0+).
 * Falls back cleanly to running `work(null)` on standalone MongoDB instances
 * (e.g., default local MongoMemoryServer) where transactions are unavailable.
 * Ordinary errors are always rethrown without fallback retry.
 */
export async function runInTransactionIfSupported(work) {
  if (!client) {
    return { result: await work(null), usedTransaction: false };
  }

  let usedTransaction = false;
  const session = client.startSession();
  try {
    let result;
    try {
      await session.withTransaction(async () => {
        usedTransaction = true;
        result = await work(session);
      });
      return { result, usedTransaction };
    } catch (err) {
      const msg = String(err?.message || '');
      const origMsg = String(err?.errorResponse?.originalError?.message || err?.originalError?.message || '');
      const unsupported =
        err?.code === 20 ||
        err?.code === 263 ||
        err?.errorResponse?.originalError?.code === 20 ||
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('does not support retryable writes') ||
        msg.includes('sessions are not supported') ||
        origMsg.includes('Transaction numbers are only allowed on a replica set');

      if (!unsupported) {
        throw err;
      }

      // Standalone MongoDB fallback: execute with atomic per-document guards.
      result = await work(null);
      return { result, usedTransaction: false };
    }
  } finally {
    await session.endSession();
  }
}

/**
 * Gracefully closes the MongoDB client connection and resets cached promises.
 */
export async function closeDB() {
  connectPromise = null;
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
