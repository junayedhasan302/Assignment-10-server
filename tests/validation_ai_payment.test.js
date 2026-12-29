import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { closeDB, connectDB, getDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';
import { setStripeClient } from '../src/module/payment/payment.service.js';
import { setGeminiClient } from '../src/module/ai/ai.controller.js';

let mongod;
let server;
let baseUrl;

async function signUpAndGetToken({ name, email, password = 'password123' }) {
  const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, { headers: { Cookie: cookie } });
  const { token } = await tokenRes.json();
  return { token };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_edge');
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
  setStripeClient(null);
  setGeminiClient(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Payment Mismatches, AI Edge Cases & Seller Stats', () => {
  let adminToken;
  let sellerToken;
  let buyerToken;
  let sellerId;
  let listingId;

  it('sets up admin, approved seller, buyer, category, and approved listing', async () => {
    const admin = await signUpAndGetToken({ name: 'Admin', email: 'edge-admin@test.com' });
    adminToken = admin.token;
    await getDB().collection('users').updateOne({ email: 'edge-admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({ name: 'Buyer', email: 'edge-buyer@test.com' });
    buyerToken = buyer.token;

    const seller = await signUpAndGetToken({ name: 'Seller', email: 'edge-seller@test.com' });
    sellerToken = seller.token;
    const sellerDoc = await getDB().collection('users').findOne({ email: 'edge-seller@test.com' });
    sellerId = sellerDoc._id.toString();

    await fetch(`${baseUrl}/api/users/${sellerId}/promote-seller`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Cameras', description: 'DSLR & Mirrorless' }),
    });
    const categoryId = (await catRes.json()).data.category._id;

    const listRes = await fetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({
        title: 'Canon EOS M50',
        description: 'Kit lens included',
        price: 35000,
        categoryId,
        condition: 'good',
        location: 'Sylhet',
        images: ['https://example.com/camera.jpg', 'javascript:alert(1)'],
      }),
    });
    assert.equal(listRes.status, 201);
    const listData = (await listRes.json()).data.listing;
    listingId = listData._id;
    assert.deepEqual(listData.images, ['https://example.com/camera.jpg']);

    await fetch(`${baseUrl}/api/listings/${listingId}/moderate`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'approved' }),
    });
  });

  it('rejects Stripe amount mismatch and unpaid session status during checkout-verify', async () => {
    const sessions = new Map();
    setStripeClient({
      checkout: {
        sessions: {
          create: async (params) => {
            const id = `cs_edge_${Date.now()}_${Math.random()}`;
            const s = {
              id,
              url: `https://checkout.stripe.com/pay/${id}`,
              status: 'open',
              payment_status: 'unpaid',
              amount_total: params.line_items[0].price_data.unit_amount,
              currency: params.line_items[0].price_data.currency,
              metadata: params.metadata,
            };
            sessions.set(id, s);
            return s;
          },
          retrieve: async (id) => sessions.get(id) || null,
        },
      },
    });

    const c1 = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Zindabazar, Sylhet' }),
    });
    const d1 = (await c1.json()).data;
    assert.equal(d1.currency, 'bdt');
    const createdSession = sessions.get(d1.sessionId);
    assert.equal(createdSession.currency, 'bdt');
    assert.equal(createdSession.amount_total, 3500000);

    // Unpaid session must fail with 400
    const v1 = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: d1.sessionId }),
    });
    assert.equal(v1.status, 400);

    // Tampered amount_total on Stripe session must fail with 400
    const tampered = sessions.get(d1.sessionId);
    tampered.status = 'complete';
    tampered.payment_status = 'paid';
    tampered.amount_total = 100;

    const v2 = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: d1.sessionId }),
    });
    assert.equal(v2.status, 400);

    // Currency mismatch (e.g., usd session for a bdt payment) must fail with 400
    tampered.amount_total = 3500000;
    tampered.currency = 'usd';
    const v3 = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: d1.sessionId }),
    });
    assert.equal(v3.status, 400);
  });

  it('handles AI validation, database_fallback mode, and 429 rate-limit errors', async () => {
    setGeminiClient(null);
    const emptyRes = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    });
    assert.equal(emptyRes.status, 400);

    const fallbackRes = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Canon camera in Sylhet under 40000' }),
    });
    assert.equal(fallbackRes.status, 200);
    const fbBody = await fallbackRes.json();
    assert.equal(fbBody.data.aiMode, 'database_fallback');
    assert.equal(fbBody.data.recommendedListings.length, 1);

    setGeminiClient({
      models: {
        generateContent: async () => {
          const err = new Error('Rate limit');
          err.status = 429;
          throw err;
        },
      },
    });
    const rateRes = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Canon camera' }),
    });
    assert.equal(rateRes.status, 429);
  });

  it('returns public seller profile and admin seller stats', async () => {
    const pubRes = await fetch(`${baseUrl}/api/users/${sellerId}/public`);
    assert.equal(pubRes.status, 200);
    const pubBody = await pubRes.json();
    assert.equal(pubBody.data.seller.approvedListingsCount, 1);

    const statsRes = await fetch(`${baseUrl}/api/users/sellers/stats`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(statsRes.status, 200);
    const statsBody = await statsRes.json();
    assert.ok(statsBody.data.sellers.length >= 1);
    assert.equal(statsBody.data.sellers[0].totalListings, 1);
  });

  it('exposes auth providers and validates profile avatar upload without role escalation', async () => {
    const provRes = await fetch(`${baseUrl}/api/auth/providers`);
    assert.equal(provRes.status, 200);
    const provBody = await provRes.json();
    assert.equal(provBody.data.emailAndPassword, true);
    assert.equal(typeof provBody.data.google, 'boolean');

    // Invalid MIME type must fail with 400
    const badAvatar = await fetch(`${baseUrl}/api/users/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ imageData: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    });
    assert.equal(badAvatar.status, 400);

    // Valid PNG base64 avatar succeeds
    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const goodAvatar = await fetch(`${baseUrl}/api/users/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ imageData: validPng }),
    });
    assert.equal(goodAvatar.status, 200);
    const avatarBody = await goodAvatar.json();
    assert.equal(avatarBody.data.profileImage, validPng);
    assert.equal(avatarBody.data.uploadProvider, 'local_fallback');

    // Valid https image URL also succeeds
    const urlAvatar = await fetch(`${baseUrl}/api/users/profile/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ imageUrl: 'https://i.ibb.co/example/avatar.png' }),
    });
    assert.equal(urlAvatar.status, 200);
    const urlBody = await urlAvatar.json();
    assert.equal(urlBody.data.profileImage, 'https://i.ibb.co/example/avatar.png');
    assert.equal(urlBody.data.uploadProvider, 'url');

    // Attempting role escalation during profile update must not change role
    const escRes = await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ name: 'Buyer Updated', role: 'admin', sellerStatus: 'approved' }),
    });
    assert.equal(escRes.status, 200);
    const escBody = await escRes.json();
    assert.equal(escBody.data.user.role, 'user');
    assert.equal(escBody.data.user.sellerStatus, null);
  });
});
