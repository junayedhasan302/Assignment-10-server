import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { closeDB, connectDB, getDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';

let mongod;
let server;
let baseUrl;

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_test');
  await ensureIndexes(db);

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      process.env.BETTER_AUTH_URL = baseUrl;
      process.env.CLIENT_URL = baseUrl;
      resetAuth();
      initAuth(true);
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeDB();
  if (mongod) {
    await mongod.stop();
  }
});

describe('Auth, JWT/JWKS, and RBAC Foundation', () => {
  it('GET /api/health reports database connected and auth configured', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.database, 'connected');
    assert.equal(body.data.auth, 'configured');
  });

  it('registers a buyer with role=user (ignoring self-assigned admin), issues JWT, and verifies via JWKS', async () => {
    const signUpRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        name: 'Buyer One',
        email: 'buyer1@example.com',
        password: 'password123',
        role: 'admin',
        sellerStatus: 'approved',
      }),
    });
    assert.equal(signUpRes.status, 200);
    const cookie = signUpRes.headers.get('set-cookie');
    assert.ok(cookie, 'Expected session cookie from Better Auth');

    const tokenRes = await fetch(`${baseUrl}/api/auth/token`, {
      headers: { Cookie: cookie },
    });
    assert.equal(tokenRes.status, 200);
    const { token } = await tokenRes.json();
    assert.ok(token, 'Expected JWT from /api/auth/token');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.data.user.email, 'buyer1@example.com');
    assert.equal(meBody.data.user.role, 'user');
    assert.equal(meBody.data.user.sellerStatus, null);
  });

  it('registers a seller with role=seller and sellerStatus=pending and creates sellerApplication', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register-seller`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Seller One',
        email: 'seller1@example.com',
        password: 'password123',
        businessName: 'Dhaka Tech Hub',
        businessDescription: 'Quality pre-owned electronics',
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.data.user.role, 'seller');
    assert.equal(body.data.user.sellerStatus, 'pending');

    const db = getDB();
    const appDoc = await db.collection('sellerApplications').findOne({ businessName: 'Dhaka Tech Hub' });
    assert.ok(appDoc);
    assert.equal(appDoc.status, 'pending');
  });

  it('rejects missing or invalid Bearer tokens with 401', async () => {
    const noAuth = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: 'Bearer invalid.jwt.token' },
    });
    assert.equal(badAuth.status, 401);
  });
});
