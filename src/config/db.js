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
 * Gracefully closes the MongoDB client connection.
 */
export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
