import dns from 'node:dns';
import { MongoClient } from 'mongodb';

let client = null;
let db = null;

/**
 * Connects to MongoDB using MONGODB_URI (or an optional override URI for tests)
 * and returns the database instance.
 */
export async function connectDB(overrideUri = null, overrideDbName = null) {
  if (db && !overrideUri) {
    return db;
  }

  const uri = overrideUri || process.env.MONGODB_URI;
  const dbName = overrideDbName || process.env.MONGODB_DB_NAME || 'assignment_10';

  if (!uri) {
    console.warn('[DB] MONGODB_URI is not set. Skipping database connection.');
    return null;
  }

  if (uri.startsWith('mongodb+srv://')) {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  }

  client = new MongoClient(uri);
  await client.connect();
  db = client.db(dbName);
  console.log(`[DB] Connected to MongoDB database: ${dbName}`);
  return db;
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
 * Gracefully closes the MongoDB client connection.
 */
export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
