import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { closeDB, connectDB, getDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';
import { setStripeClient } from '../src/module/payment/payment.service.js';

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
  const db = await connectDB(mongod.getUri(), 'assignment_10_currency_regression');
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
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Legacy Currency Enrichment & Mixed-Currency Analytics', () => {
  let adminToken;
  let sellerToken;
  let buyerToken;
  let buyerId;
  let sellerId;
  let listingId;

  let legacyUsdOrderId;
  let newBdtOrderId;
  let explicitOverrideOrderId;
  let missingPaymentOrderId;
  let legacyVerifyOrderId;

  it('sets up users, approved seller, category, and approved listing', async () => {
    const db = getDB();
    const admin = await signUpAndGetToken({ name: 'Admin', email: 'curr-admin@test.com' });
    adminToken = admin.token;
    await db.collection('users').updateOne({ email: 'curr-admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({ name: 'Buyer', email: 'curr-buyer@test.com' });
    buyerToken = buyer.token;
    buyerId = (await db.collection('users').findOne({ email: 'curr-buyer@test.com' }))._id.toString();

    const seller = await signUpAndGetToken({ name: 'Seller', email: 'curr-seller@test.com' });
    sellerToken = seller.token;
    sellerId = (await db.collection('users').findOne({ email: 'curr-seller@test.com' }))._id.toString();

    await fetch(`${baseUrl}/api/users/${sellerId}/promote-seller`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Electronics', description: 'Phones & Cameras' }),
    });
    const categoryId = (await catRes.json()).data.category._id;

    const listRes = await fetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({
        title: 'BDT Camera Listing',
        description: 'New BDT priced item',
        price: 12000,
        categoryId,
        condition: 'good',
        location: 'Dhaka',
      }),
    });
    listingId = (await listRes.json()).data.listing._id;

    const modRes = await fetch(`${baseUrl}/api/listings/${listingId}/moderate`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(modRes.status, 200);
  });

  it('creates new BDT order and seeds historical USD, explicit override, and missing-payment orders', async () => {
    const db = getDB();
    const ordersCol = db.collection('orders');
    const paymentsCol = db.collection('payments');
    const now = new Date('2026-12-28T10:00:00.000Z');

    // 1. New BDT order via API
    const newOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Dhanmondi, Dhaka' }),
    });
    assert.equal(newOrderRes.status, 201);
    const newOrder = (await newOrderRes.json()).data.order;
    assert.equal(newOrder.currency, 'bdt');
    newBdtOrderId = newOrder._id;

    // Mark it paid for mixed-currency analytics test
    await ordersCol.updateOne(
      { _id: (await ordersCol.findOne({ shippingAddress: 'Dhanmondi, Dhaka' }))._id },
      { $set: { paymentStatus: 'paid', status: 'confirmed', createdAt: now } }
    );

    // 2. Historical USD order WITHOUT order.currency field
    const legacyUsdInsert = await ordersCol.insertOne({
      buyerId,
      sellerId,
      listingId,
      listingTitle: 'Legacy Canon 250D',
      amount: 45000,
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Sylhet',
      createdAt: now,
      updatedAt: now,
    });
    legacyUsdOrderId = legacyUsdInsert.insertedId.toString();
    await paymentsCol.insertOne({
      orderId: legacyUsdOrderId,
      buyerId,
      sellerId,
      transactionId: 'txn_legacy_usd_1',
      amount: 45000,
      currency: 'usd',
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { currency: 'usd' },
      createdAt: now,
    });

    // 3. Explicit order.currency overrides payment fallback
    const overrideInsert = await ordersCol.insertOne({
      buyerId,
      sellerId,
      listingId,
      listingTitle: 'Explicit BDT Order',
      amount: 5000,
      currency: 'bdt',
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Chattogram',
      createdAt: now,
      updatedAt: now,
    });
    explicitOverrideOrderId = overrideInsert.insertedId.toString();
    await paymentsCol.insertOne({
      orderId: explicitOverrideOrderId,
      buyerId,
      sellerId,
      transactionId: 'txn_override_fallback_usd',
      amount: 5000,
      currency: 'usd',
      method: 'stripe',
      status: 'unpaid',
      createdAt: now,
    });

    // 4. Order with NO order.currency and NO payment record
    const missingInsert = await ordersCol.insertOne({
      buyerId,
      sellerId,
      listingId,
      listingTitle: 'No Payment Record Order',
      amount: 2000,
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Khulna',
      createdAt: now,
      updatedAt: now,
    });
    missingPaymentOrderId = missingInsert.insertedId.toString();
  });

  it('enriches orders accurately without mutating stored historical documents', async () => {
    const res = await fetch(`${baseUrl}/api/orders/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(res.status, 200);
    const orders = (await res.json()).data.orders;
    const byId = Object.fromEntries(orders.map((o) => [o._id, o]));

    assert.equal(byId[legacyUsdOrderId].currency, 'usd');
    assert.equal(byId[newBdtOrderId].currency, 'bdt');
    assert.equal(byId[explicitOverrideOrderId].currency, 'bdt');
    assert.equal(byId[missingPaymentOrderId].currency, null);

    // Admin orders list matches too
    const adminRes = await fetch(`${baseUrl}/api/orders`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    const adminById = Object.fromEntries((await adminRes.json()).data.orders.map((o) => [o._id, o]));
    assert.equal(adminById[legacyUsdOrderId].currency, 'usd');
    assert.equal(adminById[missingPaymentOrderId].currency, null);

    // Order details endpoint resolves correctly
    const detailRes = await fetch(`${baseUrl}/api/orders/${legacyUsdOrderId}`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(detailRes.status, 200);
    const detailData = (await detailRes.json()).data;
    assert.equal(detailData.order.currency, 'usd');
    assert.equal(detailData.payment.currency, 'usd');

    // Confirm raw historical MongoDB order document was NOT mutated
    const rawDoc = await getDB().collection('orders').findOne({ listingTitle: 'Legacy Canon 250D' });
    assert.equal(Object.hasOwn(rawDoc, 'currency'), false);
  });

  it('separates mixed USD and BDT totals in user, seller, admin analytics, and seller stats', async () => {
    // User analytics
    const userRes = await fetch(`${baseUrl}/api/analytics/user`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(userRes.status, 200);
    const userData = (await userRes.json()).data;
    assert.equal(userData.totalSpent, null);
    assert.equal(userData.totalSpentCurrency, 'mixed');
    assert.deepEqual(userData.totalSpentByCurrency, { bdt: 12000, usd: 45000 });
    const userLegacy = userData.recentOrders.find((o) => o._id === legacyUsdOrderId);
    assert.equal(userLegacy.currency, 'usd');

    // Seller analytics
    const sellerRes = await fetch(`${baseUrl}/api/analytics/seller`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerRes.status, 200);
    const sellerData = (await sellerRes.json()).data;
    assert.equal(sellerData.totalRevenue, null);
    assert.equal(sellerData.totalRevenueCurrency, 'mixed');
    assert.deepEqual(sellerData.totalRevenueByCurrency, { bdt: 12000, usd: 45000 });
    assert.equal(sellerData.monthlyRevenueByCurrency.length, 2);
    assert.deepEqual(
      sellerData.monthlyRevenueByCurrency.map((r) => ({ currency: r.currency, revenue: r.revenue })),
      [
        { currency: 'bdt', revenue: 12000 },
        { currency: 'usd', revenue: 45000 },
      ]
    );

    // Admin analytics
    const adminRes = await fetch(`${baseUrl}/api/analytics/admin`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminRes.status, 200);
    const adminData = (await adminRes.json()).data;
    assert.equal(adminData.totalRevenue, null);
    assert.equal(adminData.totalRevenueCurrency, 'mixed');
    assert.deepEqual(adminData.totalRevenueByCurrency, { bdt: 12000, usd: 45000 });
    assert.ok(adminData.monthlyOrderTrendsByCurrency.some((r) => r.currency === 'usd' && r.revenue === 45000));
    assert.ok(adminData.monthlyOrderTrendsByCurrency.some((r) => r.currency === 'bdt' && r.revenue === 12000));

    // Admin seller stats
    const statsRes = await fetch(`${baseUrl}/api/users/sellers/stats`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(statsRes.status, 200);
    const sellerStat = (await statsRes.json()).data.sellers.find((s) => s._id === sellerId);
    assert.equal(sellerStat.totalRevenue, null);
    assert.equal(sellerStat.totalRevenueCurrency, 'mixed');
    assert.deepEqual(sellerStat.totalRevenueByCurrency, { bdt: 12000, usd: 45000 });
  });

  it('returns actual payment currency during checkout-verify for a legacy order without order.currency', async () => {
    const db = getDB();
    const now = new Date('2026-12-28T11:00:00.000Z');
    const orderInsert = await db.collection('orders').insertOne({
      buyerId,
      sellerId,
      listingId,
      listingTitle: 'Legacy Verify Item',
      amount: 1000,
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Rajshahi',
      createdAt: now,
      updatedAt: now,
    });
    legacyVerifyOrderId = orderInsert.insertedId.toString();

    await db.collection('payments').insertOne({
      orderId: legacyVerifyOrderId,
      buyerId,
      sellerId,
      transactionId: 'txn_legacy_verify_usd',
      stripeSessionId: 'cs_test_legacy_verify_usd',
      amount: 1000,
      currency: 'usd',
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { currency: 'usd', amountTotal: 100000, paymentStatus: 'paid' },
      createdAt: now,
    });

    setStripeClient({
      checkout: {
        sessions: {
          retrieve: async () => ({
            id: 'cs_test_legacy_verify_usd',
            status: 'complete',
            payment_status: 'paid',
            amount_total: 100000,
            currency: 'usd',
            metadata: {},
          }),
        },
      },
    });

    const verifyRes = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: 'cs_test_legacy_verify_usd' }),
    });
    assert.equal(verifyRes.status, 200);
    const body = (await verifyRes.json()).data;
    assert.equal(body.alreadyVerified, true);
    assert.equal(body.order.currency, 'usd');
    assert.equal(body.payment.currency, 'usd');

    const rawVerifyOrder = await db.collection('orders').findOne({ _id: orderInsert.insertedId });
    assert.equal(Object.hasOwn(rawVerifyOrder, 'currency'), false);
  });
});
