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
  return { token, cookie };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_security');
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

describe('Security, Ownership, Notifications & Edge Cases', () => {
  let adminToken;
  let sellerToken;
  let buyerToken;
  let outsiderToken;
  let buyerId;
  let sellerId;
  let categoryId;
  let listingId;
  let orderId;

  it('provisions admin, promoted seller, buyer, and outsider', async () => {
    const admin = await signUpAndGetToken({ name: 'Admin', email: 'sec-admin@test.com' });
    adminToken = admin.token;
    await getDB().collection('users').updateOne({ email: 'sec-admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({ name: 'Buyer', email: 'sec-buyer@test.com' });
    buyerToken = buyer.token;
    const buyerDoc = await getDB().collection('users').findOne({ email: 'sec-buyer@test.com' });
    buyerId = buyerDoc._id.toString();

    const seller = await signUpAndGetToken({ name: 'Seller', email: 'sec-seller@test.com' });
    sellerToken = seller.token;
    const sellerDoc = await getDB().collection('users').findOne({ email: 'sec-seller@test.com' });
    sellerId = sellerDoc._id.toString();

    // Admin promotes seller
    const promoteRes = await fetch(`${baseUrl}/api/users/${sellerId}/promote-seller`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(promoteRes.status, 200);

    const outsider = await signUpAndGetToken({ name: 'Outsider', email: 'sec-outsider@test.com' });
    outsiderToken = outsider.token;
  });

  it('blocks non-admin access to all admin endpoints with 403', async () => {
    const adminEndpoints = [
      ['GET', '/api/users'],
      ['GET', '/api/seller-applications'],
      ['GET', '/api/listings/admin/all'],
      ['GET', '/api/orders'],
      ['GET', '/api/payments'],
      ['GET', '/api/analytics/admin'],
      ['POST', '/api/categories'],
    ];

    for (const [method, path] of adminEndpoints) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${buyerToken}`, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ name: 'Hack' }) : undefined,
      });
      assert.equal(res.status, 403, `Expected 403 on ${method} ${path}`);
    }
  });

  it('blocks banned users with 403 even with a valid JWT', async () => {
    const banRes = await fetch(`${baseUrl}/api/users/${buyerId}/ban`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ isBanned: true }),
    });
    assert.equal(banRes.status, 200);

    const profileRes = await fetch(`${baseUrl}/api/users/profile`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(profileRes.status, 403);

    // Unban buyer for subsequent tests
    const unbanRes = await fetch(`${baseUrl}/api/users/${buyerId}/ban`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ isBanned: false }),
    });
    assert.equal(unbanRes.status, 200);
  });

  it('enforces order ownership, confirmed-order listing edit protection, refund, and notifications', async () => {
    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Audio', description: 'Headphones & speakers' }),
    });
    categoryId = (await catRes.json()).data.category._id;

    const listRes = await fetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({
        title: 'Sony WH-1000XM4',
        description: 'Noise cancelling headphones',
        price: 18000,
        categoryId,
        condition: 'like-new',
        location: 'Dhaka',
      }),
    });
    listingId = (await listRes.json()).data.listing._id;

    await fetch(`${baseUrl}/api/listings/${listingId}/moderate`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'approved' }),
    });

    // Seller should have a listing approval notification
    const sellerNotifs = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerNotifs.status, 200);
    const notifBody = await sellerNotifs.json();
    assert.ok(notifBody.data.unreadCount >= 1);

    // Mark all read
    const readAll = await fetch(`${baseUrl}/api/notifications/read-all`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(readAll.status, 200);

    // Mock Stripe and complete checkout
    const sessions = new Map();
    setStripeClient({
      checkout: {
        sessions: {
          create: async (params) => {
            const id = `cs_sec_${Date.now()}`;
            const s = {
              id,
              url: `https://checkout.stripe.com/pay/${id}`,
              status: 'complete',
              payment_status: 'paid',
              payment_intent: 'pi_sec_1',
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

    const checkout = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Banani, Dhaka' }),
    });
    const checkoutData = (await checkout.json()).data;
    orderId = checkoutData.orderId;

    await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: checkoutData.sessionId }),
    });

    // Outsider cannot view order details
    const outsiderOrder = await fetch(`${baseUrl}/api/orders/${orderId}`, {
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    assert.equal(outsiderOrder.status, 403);

    // Seller cannot edit listing while a confirmed order exists
    const lockedEdit = await fetch(`${baseUrl}/api/listings/${listingId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({ price: 99999 }),
    });
    assert.equal(lockedEdit.status, 409);

    // Admin refunds order
    const refundRes = await fetch(`${baseUrl}/api/orders/${orderId}/refund`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(refundRes.status, 200);
    const refundData = (await refundRes.json()).data.order;
    assert.equal(refundData.status, 'refunded');
    assert.equal(refundData.paymentStatus, 'refunded');

    // Deleting listing after historical order archives it instead of destroying records
    const delListing = await fetch(`${baseUrl}/api/listings/${listingId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(delListing.status, 200);
    const delBody = await delListing.json();
    assert.equal(delBody.data.listing.status, 'removed');
  });
});
