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
  return { token, cookie };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_e2e');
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

describe('Full Marketplace E2E Backend Flows', () => {
  let adminToken;
  let sellerToken;
  let buyerToken;
  let otherSellerToken;
  let categoryId;
  let listingIds = [];
  let orderId;
  let stripeSessionId;

  it('sets up admin, pending seller, second seller, and buyer', async () => {
    const admin = await signUpAndGetToken({ name: 'Admin User', email: 'admin@test.com' });
    adminToken = admin.token;
    await getDB().collection('users').updateOne({ email: 'admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({ name: 'Buyer User', email: 'buyer@test.com' });
    buyerToken = buyer.token;

    const sellerReg = await fetch(`${baseUrl}/api/auth/register-seller`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        name: 'Seller User',
        email: 'seller@test.com',
        password: 'password123',
        businessName: 'Dhaka Gadgets',
        businessDescription: 'Pre-owned phones and laptops',
      }),
    });
    assert.equal(sellerReg.status, 201);

    const sellerSignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'seller@test.com', password: 'password123' }),
    });
    const sellerCookie = sellerSignIn.headers.get('set-cookie');
    const sellerTokRes = await fetch(`${baseUrl}/api/auth/token`, { headers: { Cookie: sellerCookie } });
    sellerToken = (await sellerTokRes.json()).token;

    const otherSeller = await signUpAndGetToken({ name: 'Other Seller', email: 'other@test.com' });
    otherSellerToken = otherSeller.token;
    await getDB()
      .collection('users')
      .updateOne({ email: 'other@test.com' }, { $set: { role: 'seller', sellerStatus: 'approved' } });
  });

  it('blocks pending seller from creating listings and allows admin approval', async () => {
    const catRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'Electronics', description: 'Phones and laptops' }),
    });
    assert.equal(catRes.status, 201);
    categoryId = (await catRes.json()).data.category._id;

    const blockedRes = await fetch(`${baseUrl}/api/listings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
      body: JSON.stringify({
        title: 'iPhone 13',
        description: 'Clean condition',
        price: 28000,
        categoryId,
        condition: 'good',
        location: 'Dhaka',
      }),
    });
    assert.equal(blockedRes.status, 403);

    const appsRes = await fetch(`${baseUrl}/api/seller-applications?status=pending`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(appsRes.status, 200);
    const appId = (await appsRes.json()).data.applications[0]._id;

    const approveRes = await fetch(`${baseUrl}/api/seller-applications/${appId}/review`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ status: 'approved' }),
    });
    assert.equal(approveRes.status, 200);
  });

  it('creates pending listings, enforces moderation, supports search/filter/sort/pagination', async () => {
    const items = [
      { title: 'Used iPhone 12', description: 'Battery 89%', price: 25000, condition: 'good', location: 'Dhaka' },
      { title: 'iPhone 14 Pro', description: 'Like new', price: 65000, condition: 'like-new', location: 'Chattogram' },
      { title: 'ThinkPad X1 Carbon', description: 'Core i7 16GB', price: 42000, condition: 'good', location: 'Dhaka' },
    ];

    for (const item of items) {
      const res = await fetch(`${baseUrl}/api/listings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sellerToken}` },
        body: JSON.stringify({ ...item, categoryId }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.data.listing.status, 'pending');
      listingIds.push(data.data.listing._id);
    }

    // Public search should see 0 before approval
    const beforeApprove = await fetch(`${baseUrl}/api/listings`);
    assert.equal((await beforeApprove.json()).data.listings.length, 0);

    // Approve all 3 and feature the first one
    for (let i = 0; i < listingIds.length; i += 1) {
      const modRes = await fetch(`${baseUrl}/api/listings/${listingIds[i]}/moderate`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ status: 'approved', isFeatured: i === 0 }),
      });
      assert.equal(modRes.status, 200);
    }

    // Cross-seller edit must return 403
    const crossEdit = await fetch(`${baseUrl}/api/listings/${listingIds[0]}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherSellerToken}` },
      body: JSON.stringify({ price: 100 }),
    });
    assert.equal(crossEdit.status, 403);

    // Category deletion with attached listings must return 409
    const delCat = await fetch(`${baseUrl}/api/categories/${categoryId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delCat.status, 409);

    // Search + price filter + location + pagination
    const searchRes = await fetch(`${baseUrl}/api/listings?search=iPhone&maxPrice=30000&location=Dhaka`);
    const searchBody = await searchRes.json();
    assert.equal(searchBody.data.listings.length, 1);
    assert.equal(searchBody.data.listings[0].title, 'Used iPhone 12');

    const page1 = await fetch(`${baseUrl}/api/listings?limit=2&page=1&sort=price_asc`);
    const p1Body = await page1.json();
    assert.equal(p1Body.data.listings.length, 2);
    assert.equal(p1Body.meta.totalPages, 2);

    const page2 = await fetch(`${baseUrl}/api/listings?limit=2&page=2&sort=price_asc`);
    const p2Body = await page2.json();
    assert.equal(p2Body.data.listings.length, 1);
  });

  it('handles Stripe checkout creation, idempotent verification, order lifecycle, and single review', async () => {
    const mockSessions = new Map();
    setStripeClient({
      checkout: {
        sessions: {
          create: async (params) => {
            const id = `cs_test_${Date.now()}`;
            const session = {
              id,
              url: `https://checkout.stripe.com/pay/${id}`,
              status: 'complete',
              payment_status: 'paid',
              payment_intent: 'pi_test_123',
              amount_total: params.line_items[0].price_data.unit_amount,
              currency: params.line_items[0].price_data.currency,
              metadata: params.metadata,
            };
            mockSessions.set(id, session);
            return session;
          },
          retrieve: async (id) => mockSessions.get(id) || null,
        },
      },
    });

    // Wishlist toggle
    const wishRes = await fetch(`${baseUrl}/api/users/wishlist/${listingIds[0]}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal((await wishRes.json()).data.added, true);

    // Create Stripe Checkout Session
    const checkoutRes = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({
        listingId: listingIds[0],
        shippingAddress: 'Dhanmondi, Dhaka',
        price: 1, // Attempted price tampering (must be ignored)
      }),
    });
    assert.equal(checkoutRes.status, 201);
    const checkoutBody = await checkoutRes.json();
    orderId = checkoutBody.data.orderId;
    stripeSessionId = checkoutBody.data.sessionId;

    // Cross-user verification attempt -> 403
    const hijackVerify = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherSellerToken}` },
      body: JSON.stringify({ sessionId: stripeSessionId }),
    });
    assert.equal(hijackVerify.status, 403);

    // Buyer verifies payment
    const verify1 = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: stripeSessionId }),
    });
    assert.equal(verify1.status, 200);
    const v1Body = await verify1.json();
    assert.equal(v1Body.data.order.status, 'confirmed');
    assert.equal(v1Body.data.order.paymentStatus, 'paid');
    assert.equal(v1Body.data.order.amount, 25000);

    // Idempotent second verification
    const verify2 = await fetch(`${baseUrl}/api/payments/checkout-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ sessionId: stripeSessionId }),
    });
    assert.equal(verify2.status, 200);
    assert.equal((await verify2.json()).data.alreadyVerified, true);

    // Cannot review before delivery
    const earlyReview = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, rating: 5, comment: 'Great!' }),
    });
    assert.equal(earlyReview.status, 400);

    // Seller ships -> Buyer delivers -> Buyer reviews
    const shipRes = await fetch(`${baseUrl}/api/orders/${orderId}/ship`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(shipRes.status, 200);

    const deliverRes = await fetch(`${baseUrl}/api/orders/${orderId}/deliver`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(deliverRes.status, 200);

    const revRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, rating: 5, comment: 'Smooth transaction' }),
    });
    assert.equal(revRes.status, 201);

    // Duplicate review blocked with 409
    const dupRev = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, rating: 4, comment: 'Duplicate' }),
    });
    assert.equal(dupRev.status, 409);
  });

  it('computes real MongoDB aggregation analytics and Gemini AI recommendations', async () => {
    const [userAnalytics, sellerAnalytics, adminAnalytics] = await Promise.all([
      fetch(`${baseUrl}/api/analytics/user`, { headers: { Authorization: `Bearer ${buyerToken}` } }),
      fetch(`${baseUrl}/api/analytics/seller`, { headers: { Authorization: `Bearer ${sellerToken}` } }),
      fetch(`${baseUrl}/api/analytics/admin`, { headers: { Authorization: `Bearer ${adminToken}` } }),
    ]);

    assert.equal(userAnalytics.status, 200);
    assert.equal((await userAnalytics.json()).data.totalSpent, 25000);

    assert.equal(sellerAnalytics.status, 200);
    assert.equal((await sellerAnalytics.json()).data.totalRevenue, 25000);

    assert.equal(adminAnalytics.status, 200);
    const adminData = (await adminAnalytics.json()).data;
    assert.equal(adminData.totalRevenue, 25000);
    assert.equal(adminData.totalListings, 3);

    // AI Assistant with mocked Gemini client (recommends only unsold approved listings)
    setGeminiClient({
      models: {
        generateContent: async ({ contents }) => {
          assert.ok(contents.includes('ThinkPad X1 Carbon'));
          assert.ok(!contents.includes('Used iPhone 12'));
          return { text: 'I found ThinkPad X1 Carbon for 42000 in Dhaka.' };
        },
      },
    });

    const aiRes = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'I am looking for a ThinkPad under 50,000 BDT in Dhaka.' }),
    });
    assert.equal(aiRes.status, 200);
    const aiBody = await aiRes.json();
    assert.equal(aiBody.data.aiMode, 'gemini');
    assert.equal(aiBody.data.recommendedListings.length, 1);
  });
});
