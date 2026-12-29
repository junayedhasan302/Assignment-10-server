import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { closeDB, connectDB, getClient } from '../src/config/db.js';
import { ensureAppInitialized, resetBootstrapState } from '../src/config/bootstrap.js';

let mongod;

after(async () => {
  resetBootstrapState();
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Vercel Serverless Bootstrap & MongoDB Connection Lifecycle', () => {
  it('reuses a single MongoClient across concurrent connectDB() cold-start calls and retries after failure', async () => {
    const prevUri = process.env.MONGODB_URI;
    const prevDb = process.env.MONGODB_DB_NAME;

    // 1. Failing URI must reject and clear cached promise so retry works
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/nonexistent?serverSelectionTimeoutMS=250';
    process.env.MONGODB_DB_NAME = 'vercel_retry_test';
    await assert.rejects(() => connectDB());
    assert.equal(getClient(), null);

    // 2. Concurrent valid cold-start calls must share the exact same client
    mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongod.getUri();
    process.env.MONGODB_DB_NAME = 'vercel_concurrent_test';

    const [db1, db2, db3] = await Promise.all([connectDB(), connectDB(), connectDB()]);
    assert.equal(db1, db2);
    assert.equal(db2, db3);
    assert.ok(getClient());

    await closeDB();
    if (prevUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevUri;
    if (prevDb === undefined) delete process.env.MONGODB_DB_NAME;
    else process.env.MONGODB_DB_NAME = prevDb;
  });

  it('runs bootstrap strictly once in order (connect -> indexes -> auth) and retries after failure', async () => {
    resetBootstrapState();
    const calls = [];

    // First attempt fails at ensureIndexes -> promise must be cleared
    await assert.rejects(
      () =>
        ensureAppInitialized({
          connectDB: async () => {
            calls.push('connect');
            return { fake: true };
          },
          ensureIndexes: async () => {
            calls.push('indexes_fail');
            throw new Error('Temporary index error');
          },
          initAuth: () => {
            calls.push('auth');
          },
        }),
      { message: 'Temporary index error' }
    );

    // Second round: 3 concurrent calls must execute strictly once in exact order
    const order = [];
    let connectCount = 0;
    let indexCount = 0;
    let authCount = 0;

    const results = await Promise.all([
      ensureAppInitialized({
        connectDB: async () => {
          connectCount += 1;
          order.push('connect');
          await new Promise((r) => setTimeout(r, 20));
          return { ok: true };
        },
        ensureIndexes: async () => {
          indexCount += 1;
          order.push('indexes');
        },
        initAuth: () => {
          authCount += 1;
          order.push('auth');
        },
      }),
      ensureAppInitialized({
        connectDB: async () => {
          connectCount += 1;
          return { ok: true };
        },
        ensureIndexes: async () => {
          indexCount += 1;
        },
        initAuth: () => {
          authCount += 1;
        },
      }),
      ensureAppInitialized({
        connectDB: async () => {
          connectCount += 1;
          return { ok: true };
        },
        ensureIndexes: async () => {
          indexCount += 1;
        },
        initAuth: () => {
          authCount += 1;
        },
      }),
    ]);

    assert.deepEqual(results, [true, true, true]);
    assert.deepEqual(order, ['connect', 'indexes', 'auth']);
    assert.equal(connectCount, 1);
    assert.equal(indexCount, 1);
    assert.equal(authCount, 1);

    // Subsequent warm call is a no-op
    await ensureAppInitialized({
      connectDB: async () => {
        throw new Error('Should not reconnect when warm');
      },
    });
    resetBootstrapState();
  });

  it('exports Express app cleanly from server.js without calling app.listen() when VERCEL=1', async () => {
    const prevVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      const mod = await import(`../server.js?vercelCheck=${Date.now()}`);
      assert.equal(typeof mod.default, 'function');
      assert.equal(typeof mod.default.handle, 'function');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
    }
  });
});
