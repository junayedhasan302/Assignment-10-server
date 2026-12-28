import { MongoClient } from 'mongodb';

let client = null;
let db = null;

/**
 * Connects to MongoDB using MONGODB_URI and returns the database instance.
 * Returns null if MONGODB_URI is not configured yet so the server can still
 * start for foundation health checks.
 */
export async function connectDB() {
  if (db) {
    return db;
  }

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.MONGODB_DB_NAME || 'assignment_10';

  if (!uri) {
    console.warn('[DB] MONGODB_URI is not set. Skipping database connection.');
    return null;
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
 * Gracefully closes the MongoDB client connection.
 */
export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
