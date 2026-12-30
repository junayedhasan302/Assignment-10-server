import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ObjectId } from 'mongodb';
import app from '../src/app.js';
import { closeDB, connectDB, getDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';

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

async function seedOrder(db, { buyerId, sellerId, listingId, listingTitle, status, paymentStatus = 'paid' }) {
  const doc = {
    buyerId,
    sellerId,
    listingId,
    listingTitle,
    amount: 5000,
    currency: 'bdt',
    status,
    paymentStatus,
    shippingAddress: 'Dhaka, Bangladesh',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const res = await db.collection('orders').insertOne(doc);
  return res.insertedId.toString();
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_reviews_workflow');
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
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Complete Buyer Review Workflow & Security', () => {
  let adminToken;
  let buyerToken;
  let otherBuyerToken;
  let sellerToken;
  let buyerId;
  let sellerId;
  let listingId;
  let otherListingId;
  let deliveredOrderId;
  let createdReviewId;

  it('sets up admin, seller, two buyers, and approved listings', async () => {
    const db = getDB();

    const admin = await signUpAndGetToken({ name: 'Rev Admin', email: 'rev-admin@test.com' });
    adminToken = admin.token;
    await db.collection('users').updateOne({ email: 'rev-admin@test.com' }, { $set: { role: 'admin' } });

    const buyer = await signUpAndGetToken({ name: 'Rev Buyer', email: 'rev-buyer@test.com' });
    buyerToken = buyer.token;
    const buyerDoc = await db.collection('users').findOne({ email: 'rev-buyer@test.com' });
    buyerId = buyerDoc._id.toString();

    const otherBuyer = await signUpAndGetToken({ name: 'Other Buyer', email: 'rev-other@test.com' });
    otherBuyerToken = otherBuyer.token;

    const seller = await signUpAndGetToken({ name: 'Rev Seller', email: 'rev-seller@test.com' });
    sellerToken = seller.token;
    const sellerDoc = await db.collection('users').findOne({ email: 'rev-seller@test.com' });
    sellerId = sellerDoc._id.toString();
    await db.collection('users').updateOne(
      { _id: new ObjectId(sellerId) },
      { $set: { role: 'seller', sellerStatus: 'approved', businessName: 'Rev Shop' } }
    );

    const catRes = await db.collection('categories').insertOne({
      name: 'Electronics',
      description: 'Test category',
      isActive: true,
      createdAt: new Date(),
    });
    const categoryId = catRes.insertedId.toString();

    const l1 = await db.collection('listings').insertOne({
      title: 'Test Camera',
      description: 'Great camera',
      images: [],
      price: 5000,
      categoryId,
      condition: 'good',
      location: 'Dhaka',
      sellerId,
      status: 'approved',
      isFeatured: false,
      views: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    listingId = l1.insertedId.toString();

    const l2 = await db.collection('listings').insertOne({
      title: 'Other Listing',
      description: 'Unrelated item',
      images: [],
      price: 3000,
      categoryId,
      condition: 'good',
      location: 'Dhaka',
      sellerId,
      status: 'approved',
      isFeatured: false,
      views: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    otherListingId = l2.insertedId.toString();

    deliveredOrderId = await seedOrder(db, {
      buyerId,
      sellerId,
      listingId,
      listingTitle: 'Test Camera',
      status: 'delivered',
      paymentStatus: 'paid',
    });
  });

  it('rejects unauthenticated review submission with 401', async () => {
    const res = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: deliveredOrderId, rating: 5, comment: 'Great!' }),
    });
    assert.equal(res.status, 401);
  });

  it('rejects review attempts on pending, confirmed, shipped, cancelled, and refunded orders', async () => {
    const db = getDB();
    const ineligible = [
      { status: 'pending', paymentStatus: 'unpaid' },
      { status: 'confirmed', paymentStatus: 'paid' },
      { status: 'shipped', paymentStatus: 'paid' },
      { status: 'cancelled', paymentStatus: 'unpaid' },
      { status: 'refunded', paymentStatus: 'refunded' },
    ];

    for (const spec of ineligible) {
      const oid = await seedOrder(db, {
        buyerId,
        sellerId,
        listingId,
        listingTitle: 'Test Camera',
        ...spec,
      });
      const res = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          orderId: oid,
          listingId,
          rating: 5,
          comment: `Trying on ${spec.status}`,
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for order status "${spec.status}"`);
    }
  });

  it('rejects review attempt by a different buyer with 403', async () => {
    const res = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherBuyerToken}`,
      },
      body: JSON.stringify({
        orderId: deliveredOrderId,
        listingId,
        rating: 5,
        comment: 'Not my order!',
      }),
    });
    assert.equal(res.status, 403);
  });

  it('rejects invalid ratings (0, 6, 3.5, non-numeric) with 400', async () => {
    for (const badRating of [0, 6, 3.5, 'abc', null, '']) {
      const res = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          orderId: deliveredOrderId,
          listingId,
          rating: badRating,
          comment: 'Testing invalid rating',
        }),
      });
      assert.equal(res.status, 400, `Expected 400 for rating ${JSON.stringify(badRating)}`);
    }
  });

  it('rejects empty, whitespace-only, and overlong (>1000 char) comments with 400', async () => {
    for (const badComment of ['', '   ', 'x'.repeat(1001)]) {
      const res = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          orderId: deliveredOrderId,
          listingId,
          rating: 4,
          comment: badComment,
        }),
      });
      assert.equal(res.status, 400);
    }
  });

  it('rejects mismatched listingId / orderId association with 400', async () => {
    const res = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        orderId: deliveredOrderId,
        listingId: otherListingId,
        rating: 5,
        comment: 'Trying wrong listing ID',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('submits review successfully on delivered order and reflects in orders, listing, seller profile, and my reviews', async () => {
    const submitRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        orderId: deliveredOrderId,
        listingId,
        rating: 5,
        comment: 'Excellent condition camera, fast delivery!',
      }),
    });
    assert.equal(submitRes.status, 201);
    const submitBody = await submitRes.json();
    createdReviewId = submitBody.data.review._id;
    assert.equal(submitBody.data.review.orderId, deliveredOrderId);
    assert.equal(submitBody.data.review.listingId, listingId);
    assert.equal(submitBody.data.review.sellerId, sellerId);
    assert.equal(submitBody.data.review.rating, 5);

    // Appears on listing reviews
    const listingRevRes = await fetch(`${baseUrl}/api/reviews/listing/${listingId}`);
    assert.equal(listingRevRes.status, 200);
    const listingRevBody = await listingRevRes.json();
    assert.equal(listingRevBody.data.reviews.length, 1);
    assert.equal(listingRevBody.data.reviews[0].comment, 'Excellent condition camera, fast delivery!');

    // Appears in buyer's own reviews
    const myRevRes = await fetch(`${baseUrl}/api/reviews/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(myRevRes.status, 200);
    const myRevBody = await myRevRes.json();
    assert.equal(myRevBody.data.reviews.length, 1);

    // Buyer dashboard orders report accurate hasReview & reviewRating
    const myOrdRes = await fetch(`${baseUrl}/api/orders/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(myOrdRes.status, 200);
    const myOrdBody = await myOrdRes.json();
    const deliveredOrd = myOrdBody.data.orders.find((o) => o._id === deliveredOrderId);
    assert.equal(deliveredOrd.hasReview, true);
    assert.equal(deliveredOrd.reviewRating, 5);

    // Public seller profile rating summary stays consistent
    const sellerProfileRes = await fetch(`${baseUrl}/api/users/${sellerId}/public`);
    assert.equal(sellerProfileRes.status, 200);
    const sellerProfileBody = await sellerProfileRes.json();
    assert.equal(sellerProfileBody.data.seller.averageRating, 5);
    assert.equal(sellerProfileBody.data.seller.reviewCount, 1);
  });

  it('prevents duplicate review submission on the same order with 409', async () => {
    const dupRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${buyerToken}`,
      },
      body: JSON.stringify({
        orderId: deliveredOrderId,
        listingId,
        rating: 4,
        comment: 'Duplicate attempt',
      }),
    });
    assert.equal(dupRes.status, 409);
  });

  it('enforces admin-only review listing and deletion moderation', async () => {
    // Non-admins blocked from GET /api/reviews and DELETE /api/reviews/:id
    const buyerListRes = await fetch(`${baseUrl}/api/reviews`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(buyerListRes.status, 403);

    const sellerDelRes = await fetch(`${baseUrl}/api/reviews/${createdReviewId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerDelRes.status, 403);

    // Admin can list and remove the review
    const adminListRes = await fetch(`${baseUrl}/api/reviews`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminListRes.status, 200);
    const adminListBody = await adminListRes.json();
    assert.equal(adminListBody.data.reviews.length, 1);

    const adminDelRes = await fetch(`${baseUrl}/api/reviews/${createdReviewId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminDelRes.status, 200);

    // Listing reviews now empty and order hasReview resets to false
    const listingRevRes = await fetch(`${baseUrl}/api/reviews/listing/${listingId}`);
    const listingRevBody = await listingRevRes.json();
    assert.equal(listingRevBody.data.reviews.length, 0);

    const myOrdRes = await fetch(`${baseUrl}/api/orders/my`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    const myOrdBody = await myOrdRes.json();
    const deliveredOrd = myOrdBody.data.orders.find((o) => o._id === deliveredOrderId);
    assert.equal(deliveredOrd.hasReview, false);
    assert.equal(deliveredOrd.reviewRating, null);
  });
});
