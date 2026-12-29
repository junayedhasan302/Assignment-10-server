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

async function signUpAndGetToken({ name, email, password = 'password123', extra = {} }) {
  const res = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ name, email, password, ...extra }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie');
  const tokenRes = await fetch(`${baseUrl}/api/auth/token`, { headers: { Cookie: cookie } });
  const { token } = await tokenRes.json();
  const userDoc = await getDB().collection('users').findOne({ email });
  return { token, userId: userDoc._id.toString() };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_agg_verify');
  await ensureIndexes(db);

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      process.env.BETTER_AUTH_URL = baseUrl;
      process.env.CLIENT_URL = baseUrl;
      resetAuth();
      initAuth(true);
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('MongoDB Aggregation Analytics & Admin User Verification', () => {
  let adminToken;
  let buyerToken;
  let buyerId;
  let sellerToken;
  let sellerId;
  let seller2Token;
  let seller2Id;

  it('sets up accounts and confirms empty-dataset analytics return zero cleanly', async () => {
    const db = getDB();
    const admin = await signUpAndGetToken({ name: 'Admin', email: 'agg-admin@test.com' });
    adminToken = admin.token;
    await db.collection('users').updateOne({ email: 'agg-admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({
      name: 'Buyer',
      email: 'agg-buyer@test.com',
      extra: { isVerified: true }, // Must be ignored
    });
    buyerToken = buyer.token;
    buyerId = buyer.userId;

    const seller = await signUpAndGetToken({ name: 'Seller 1', email: 'agg-seller1@test.com' });
    sellerToken = seller.token;
    sellerId = seller.userId;
    const seller2 = await signUpAndGetToken({ name: 'Seller 2', email: 'agg-seller2@test.com' });
    seller2Token = seller2.token;
    seller2Id = seller2.userId;

    await fetch(`${baseUrl}/api/users/${sellerId}/promote-seller`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    await fetch(`${baseUrl}/api/users/${seller2Id}/promote-seller`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const userAn = (await (await fetch(`${baseUrl}/api/analytics/user`, { headers: { Authorization: `Bearer ${buyerToken}` } })).json()).data;
    assert.equal(userAn.totalOrders, 0);
    assert.equal(userAn.totalSpent, 0);
    assert.deepEqual(userAn.totalSpentByCurrency, {});

    const sellerAn = (await (await fetch(`${baseUrl}/api/analytics/seller`, { headers: { Authorization: `Bearer ${sellerToken}` } })).json()).data;
    assert.equal(sellerAn.totalRevenue, 0);
    assert.deepEqual(sellerAn.totalRevenueByCurrency, {});
    assert.deepEqual(sellerAn.monthlyRevenueByCurrency, []);

    const adminAn = (await (await fetch(`${baseUrl}/api/analytics/admin`, { headers: { Authorization: `Bearer ${adminToken}` } })).json()).data;
    assert.equal(adminAn.totalOrders, 0);
    assert.equal(adminAn.totalRevenue, 0);
    assert.deepEqual(adminAn.totalRevenueByCurrency, {});
  });

  it('aggregates BDT-only, USD-only, mixed BDT/USD, legacy USD, missing payment, and excludes refunded orders', async () => {
    const db = getDB();
    const orders = db.collection('orders');
    const payments = db.collection('payments');
    const dec = new Date('2026-12-10T10:00:00.000Z');
    const nov = new Date('2026-11-10T10:00:00.000Z');

    // Seller 1: BDT-only paid order + refunded BDT order (excluded)
    await orders.insertOne({
      buyerId,
      sellerId,
      listingId: 'l_bdt',
      listingTitle: 'BDT Item',
      amount: 10000,
      currency: 'bdt',
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Dhaka',
      createdAt: dec,
      updatedAt: dec,
    });
    await orders.insertOne({
      buyerId,
      sellerId,
      listingId: 'l_refund',
      listingTitle: 'Refunded Item',
      amount: 99999,
      currency: 'bdt',
      status: 'refunded',
      paymentStatus: 'refunded',
      shippingAddress: 'Dhaka',
      createdAt: dec,
      updatedAt: dec,
    });

    // Check BDT-only seller analytics
    const s1An = (await (await fetch(`${baseUrl}/api/analytics/seller`, { headers: { Authorization: `Bearer ${sellerToken}` } })).json()).data;
    assert.equal(s1An.totalRevenue, 10000);
    assert.equal(s1An.totalRevenueCurrency, 'bdt');
    assert.deepEqual(s1An.totalRevenueByCurrency, { bdt: 10000 });
    assert.equal(s1An.monthlyRevenueByCurrency.length, 1);

    // Seller 2: Legacy USD order WITHOUT order.currency
    const legacyIns = await orders.insertOne({
      buyerId,
      sellerId: seller2Id,
      listingId: 'l_usd_legacy',
      listingTitle: 'Legacy USD Item',
      amount: 45000,
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Sylhet',
      createdAt: nov,
      updatedAt: nov,
    });
    await payments.insertOne({
      orderId: legacyIns.insertedId.toString(),
      buyerId,
      sellerId: seller2Id,
      transactionId: 'txn_agg_legacy_usd',
      amount: 45000,
      currency: 'usd',
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { currency: 'usd' },
      createdAt: nov,
    });

    // Check USD-only seller analytics
    const s2An = (await (await fetch(`${baseUrl}/api/analytics/seller`, { headers: { Authorization: `Bearer ${seller2Token}` } })).json()).data;
    assert.equal(s2An.totalRevenue, 45000);
    assert.equal(s2An.totalRevenueCurrency, 'usd');
    assert.deepEqual(s2An.totalRevenueByCurrency, { usd: 45000 });

    // Confirm raw legacy order was NOT mutated
    const rawLegacy = await orders.findOne({ _id: legacyIns.insertedId });
    assert.equal(Object.hasOwn(rawLegacy, 'currency'), false);

    // Paid order with NO currency and NO payment record -> 'unknown'
    await orders.insertOne({
      buyerId,
      sellerId,
      listingId: 'l_unknown',
      listingTitle: 'Unknown Currency Item',
      amount: 2500,
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Khulna',
      createdAt: dec,
      updatedAt: dec,
    });

    // Admin analytics must keep bdt, usd, and unknown completely separate
    const adminAn = (await (await fetch(`${baseUrl}/api/analytics/admin`, { headers: { Authorization: `Bearer ${adminToken}` } })).json()).data;
    assert.equal(adminAn.totalRevenue, null);
    assert.equal(adminAn.totalRevenueCurrency, 'mixed');
    assert.deepEqual(adminAn.totalRevenueByCurrency, { bdt: 10000, unknown: 2500, usd: 45000 });

    // Buyer spending aggregation must also separate bdt, usd, and unknown
    const buyerAn = (await (await fetch(`${baseUrl}/api/analytics/user`, { headers: { Authorization: `Bearer ${buyerToken}` } })).json()).data;
    assert.equal(buyerAn.totalSpent, null);
    assert.equal(buyerAn.totalSpentCurrency, 'mixed');
    assert.deepEqual(buyerAn.totalSpentByCurrency, { bdt: 10000, unknown: 2500, usd: 45000 });

    // Admin seller stats must match pure aggregation results
    const sellerStats = (await (await fetch(`${baseUrl}/api/users/sellers/stats`, { headers: { Authorization: `Bearer ${adminToken}` } })).json()).data.sellers;
    const st1 = sellerStats.find((s) => s._id === sellerId);
    const st2 = sellerStats.find((s) => s._id === seller2Id);
    assert.deepEqual(st1.totalRevenueByCurrency, { bdt: 10000, unknown: 2500 });
    assert.deepEqual(st2.totalRevenueByCurrency, { usd: 45000 });
  });

  it('enforces admin-only user account verification workflow and blocks self-verification', async () => {
    // 1. Signup self-assignment ignored
    const profile1 = (await (await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${buyerToken}` } })).json()).data.user;
    assert.equal(Boolean(profile1.isVerified), false);

    // 2. Profile PATCH cannot self-verify
    await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ name: 'Buyer Updated', isVerified: true }),
    });
    const profile2 = (await (await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${buyerToken}` } })).json()).data.user;
    assert.equal(Boolean(profile2.isVerified), false);

    // 3. Non-admin cannot call /verify (403)
    const unauth = await fetch(`${baseUrl}/api/users/${buyerId}/verify`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ isVerified: true }),
    });
    assert.equal(unauth.status, 403);

    const sellerAttempt = await fetch(`${baseUrl}/api/users/${buyerId}/verify`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({ isVerified: true }),
    });
    assert.equal(sellerAttempt.status, 403);

    // 4. Admin verifies user -> true + notification created
    const vOn = await fetch(`${baseUrl}/api/users/${buyerId}/verify`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ isVerified: true }),
    });
    assert.equal(vOn.status, 200);
    assert.equal((await vOn.json()).data.user.isVerified, true);

    const notifs = (await (await fetch(`${baseUrl}/api/notifications`, { headers: { Authorization: `Bearer ${buyerToken}` } })).json()).data.notifications;
    assert.ok(notifs.some((n) => n.type === 'account_verification' && n.title === 'Account Verified'));

    // 5. Admin unverifies user -> false
    const vOff = await fetch(`${baseUrl}/api/users/${buyerId}/verify`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ isVerified: false }),
    });
    assert.equal(vOff.status, 200);
    assert.equal((await vOff.json()).data.user.isVerified, false);

    // 6. Invalid user ID -> 404
    const badId = await fetch(`${baseUrl}/api/users/000000000000000000000000/verify`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badId.status, 404);
  });
});
