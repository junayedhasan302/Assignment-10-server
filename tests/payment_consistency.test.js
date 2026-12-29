import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { closeDB, connectDB, getDB, runInTransactionIfSupported } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';
import { resetRateLimiters } from '../src/middleware/rateLimit.js';
import { setStripeClient } from '../src/module/payment/payment.service.js';

let mongod;
let server;
let baseUrl;
let prevWebhookSecret;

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
  const userDoc = await getDB().collection('users').findOne({ email });
  return { token, userId: userDoc._id.toString() };
}

before(async () => {
  prevWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_consistency';
  resetRateLimiters();

  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_pay_consistency');
  await ensureIndexes(db);

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      process.env.BETTER_AUTH_URL = baseUrl;
      process.env.CLIENT_URL = baseUrl;
      process.env.STRIPE_CURRENCY = 'bdt';
      resetAuth();
      initAuth(true);
      resolve();
    });
  });
});

after(async () => {
  setStripeClient(null);
  if (prevWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = prevWebhookSecret;
  resetRateLimiters();
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Payment Consistency, Listing Reservations, Fencing & Refund Sync', () => {
  let buyer1;
  let buyer2;
  let sellerId = 'seller_pc_1';
  const sessions = new Map();
  let failStripeCreate = false;

  it('sets up two buyers and mock Stripe client', async () => {
    buyer1 = await signUpAndGetToken({ name: 'Buyer One', email: 'pc-b1@test.com' });
    buyer2 = await signUpAndGetToken({ name: 'Buyer Two', email: 'pc-b2@test.com' });

    setStripeClient({
      checkout: {
        sessions: {
          create: async (params) => {
            if (failStripeCreate) throw new Error('Simulated Stripe outage');
            const id = `cs_test_pc_${sessions.size + 1}`;
            const item = params.line_items[0].price_data;
            const sess = {
              id,
              url: `https://checkout.stripe.com/pay/${id}`,
              currency: item.currency,
              amount_total: item.unit_amount,
              status: 'open',
              payment_status: 'unpaid',
              payment_intent: `pi_pc_${sessions.size + 1}`,
              metadata: params.metadata || {},
            };
            sessions.set(id, sess);
            return sess;
          },
          retrieve: async (id) => sessions.get(id) || null,
        },
      },
      webhooks: {
        constructEvent: (rawBody, sig) => {
          if (sig !== 'sig_ok') throw new Error('Bad signature');
          return JSON.parse(rawBody.toString('utf8'));
        },
      },
    });
  });

  it('allows only one buyer to reserve a listing concurrently (409 for loser, zero orphan order)', async () => {
    const db = getDB();
    const now = new Date();
    const listingIns = await db.collection('listings').insertOne({
      title: 'Single Stock Camera',
      description: 'Race test',
      price: 10000,
      status: 'approved',
      sellerId,
      createdAt: now,
      updatedAt: now,
    });
    const listingId = listingIns.insertedId.toString();

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1.token}` },
        body: JSON.stringify({ listingId, shippingAddress: 'Dhaka' }),
      }),
      fetch(`${baseUrl}/api/payments/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer2.token}` },
        body: JSON.stringify({ listingId, shippingAddress: 'Sylhet' }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const ordersCount = await db.collection('orders').countDocuments({ listingId });
    assert.equal(ordersCount, 1);

    const listingAfter = await db.collection('listings').findOne({ _id: listingIns.insertedId });
    assert.ok(listingAfter.reservation?.orderId);
  });

  it('releases reservation when Stripe Checkout session creation fails', async () => {
    const db = getDB();
    const now = new Date();
    const listingIns = await db.collection('listings').insertOne({
      title: 'Stripe Fail Item',
      description: 'Should release',
      price: 5000,
      status: 'approved',
      sellerId,
      createdAt: now,
      updatedAt: now,
    });
    const listingId = listingIns.insertedId.toString();

    failStripeCreate = true;
    const failRes = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1.token}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Dhaka' }),
    });
    failStripeCreate = false;
    assert.equal(failRes.status, 500);

    const released = await db.collection('listings').findOne({ _id: listingIns.insertedId });
    assert.equal(released.reservation, null);

    // Another buyer can immediately reserve it now
    const okRes = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer2.token}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Chattogram' }),
    });
    assert.equal(okRes.status, 201);
  });

  it('never lets an expired old session release a newer buyer reservation', async () => {
    const db = getDB();
    const now = new Date();
    const listingIns = await db.collection('listings').insertOne({
      title: 'Reservation Guard Item',
      description: 'Old expiry test',
      price: 7000,
      status: 'approved',
      sellerId,
      createdAt: now,
      updatedAt: now,
    });
    const listingId = listingIns.insertedId.toString();

    // Buyer 2 holds active reservation
    const newRes = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer2.token}` },
      body: JSON.stringify({ listingId, shippingAddress: 'Dhaka' }),
    });
    assert.equal(newRes.status, 201);
    const newOrderId = (await newRes.json()).data.orderId;

    // Seed an older expired payment for Buyer 1 pointing to the same listing
    const oldOrderIns = await db.collection('orders').insertOne({
      buyerId: buyer1.userId,
      sellerId,
      listingId,
      listingTitle: 'Reservation Guard Item',
      amount: 7000,
      currency: 'bdt',
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Old',
      createdAt: new Date(Date.now() - 3600_000),
      updatedAt: new Date(Date.now() - 3600_000),
    });
    await db.collection('payments').insertOne({
      orderId: oldOrderIns.insertedId.toString(),
      buyerId: buyer1.userId,
      sellerId,
      transactionId: 'txn_old_exp',
      stripeSessionId: 'cs_test_old_exp',
      amount: 7000,
      currency: 'bdt',
      method: 'stripe',
      status: 'unpaid',
      createdAt: new Date(Date.now() - 3600_000),
    });

    const expRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_old_exp_guard',
        type: 'checkout.session.expired',
        data: { object: { id: 'cs_test_old_exp', status: 'expired', payment_status: 'unpaid' } },
      }),
    });
    assert.equal(expRes.status, 200);

    const listingAfter = await db.collection('listings').findOne({ _id: listingIns.insertedId });
    assert.equal(listingAfter.reservation?.orderId, newOrderId);
  });

  it('prevents duplicate fulfillment/notifications when webhook and checkout-verify race concurrently', async () => {
    const db = getDB();
    const now = new Date();
    const listingIns = await db.collection('listings').insertOne({
      title: 'Race Fulfillment Item',
      description: 'Webhook vs redirect race',
      price: 8000,
      status: 'approved',
      sellerId,
      createdAt: now,
      updatedAt: now,
    });
    const createRes = await fetch(`${baseUrl}/api/payments/create-checkout-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1.token}` },
      body: JSON.stringify({ listingId: listingIns.insertedId.toString(), shippingAddress: 'Dhaka' }),
    });
    const { sessionId, orderId } = (await createRes.json()).data;

    // Mark session paid on mock Stripe
    const sess = sessions.get(sessionId);
    sess.status = 'complete';
    sess.payment_status = 'paid';

    const [vRes, wRes] = await Promise.all([
      fetch(`${baseUrl}/api/payments/checkout-verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1.token}` },
        body: JSON.stringify({ sessionId }),
      }),
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
        body: JSON.stringify({
          id: 'evt_race_winner',
          type: 'checkout.session.completed',
          data: { object: sess },
        }),
      }),
    ]);

    assert.equal(vRes.status, 200);
    assert.equal(wRes.status, 200);

    // Strictly ONE payment_success notification per party (buyer + seller)
    const buyerNotifs = await db.collection('notifications').countDocuments({
      userId: buyer1.userId,
      type: 'payment_success',
      message: { $regex: 'Race Fulfillment Item' },
    });
    assert.equal(buyerNotifs, 1);

    const listingFinal = await db.collection('listings').findOne({ _id: listingIns.insertedId });
    assert.equal(listingFinal.status, 'sold');
    assert.equal(listingFinal.reservation, null);

    const orderFinal = await db.collection('orders').findOne({ _id: (await db.collection('orders').findOne({ listingTitle: 'Race Fulfillment Item' }))._id });
    assert.equal(orderFinal.status, 'confirmed');
    assert.equal(orderFinal.paymentStatus, 'paid');
    assert.equal(orderFinal._id.toString(), orderId);
  });

  it('fences stale webhook lease tokens so a reclaimed event cannot be overwritten', async () => {
    const db = getDB();
    // Seed a stale processing lock owned by old worker
    await db.collection('webhookEvents').insertOne({
      eventId: 'evt_fence_test',
      type: 'charge.refunded',
      status: 'processing',
      leaseToken: 'old_stale_token',
      lockedAt: new Date(Date.now() - 60_000),
      createdAt: new Date(Date.now() - 60_000),
    });

    // Worker B reclaims the stale lease via webhook delivery
    const reclaimRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_fence_test',
        type: 'charge.refunded',
        data: { object: { id: 'ch_none' } },
      }),
    });
    assert.equal(reclaimRes.status, 200);

    const docAfterB = await db.collection('webhookEvents').findOne({ eventId: 'evt_fence_test' });
    assert.equal(docAfterB.status, 'processed');
    assert.notEqual(docAfterB.leaseToken, 'old_stale_token');

    // Old worker A attempts to overwrite with old_stale_token -> 0 matched!
    const staleWrite = await db.collection('webhookEvents').updateOne(
      { eventId: 'evt_fence_test', leaseToken: 'old_stale_token' },
      { $set: { status: 'failed' } }
    );
    assert.equal(staleWrite.matchedCount, 0);
    assert.equal((await db.collection('webhookEvents').findOne({ eventId: 'evt_fence_test' })).status, 'processed');
  });

  it('synchronizes partial and full Stripe refunds without restocking listings or altering historical USD currency', async () => {
    const db = getDB();
    const now = new Date();
    const listingIns = await db.collection('listings').insertOne({
      title: 'Refund Sync USD Item',
      description: 'Legacy USD paid',
      price: 500,
      status: 'sold',
      sellerId,
      createdAt: now,
      updatedAt: now,
    });
    const orderIns = await db.collection('orders').insertOne({
      buyerId: buyer1.userId,
      sellerId,
      listingId: listingIns.insertedId.toString(),
      listingTitle: 'Refund Sync USD Item',
      amount: 500,
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Sylhet',
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('payments').insertOne({
      orderId: orderIns.insertedId.toString(),
      buyerId: buyer1.userId,
      sellerId,
      transactionId: 'txn_ref_usd',
      stripeSessionId: 'cs_ref_usd',
      amount: 500,
      currency: 'usd',
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { paymentIntent: 'pi_ref_usd', currency: 'usd' },
      createdAt: now,
    });

    // 1. Partial refund (200 USD out of 500 USD)
    const pRef = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_partial_usd_1',
        type: 'charge.refunded',
        data: { object: { payment_intent: 'pi_ref_usd', amount: 50000, amount_refunded: 20000, refunded: false, currency: 'usd' } },
      }),
    });
    assert.equal(pRef.status, 200);
    let payDoc = await db.collection('payments').findOne({ transactionId: 'txn_ref_usd' });
    assert.equal(payDoc.status, 'paid');
    assert.equal(payDoc.refundState, 'partial');
    assert.equal(payDoc.refundedAmount, 200);
    assert.equal(payDoc.amount, 500);
    assert.equal(payDoc.currency, 'usd');

    // 2. Full refund (500 USD)
    const fRef = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_full_usd_1',
        type: 'charge.refunded',
        data: { object: { payment_intent: 'pi_ref_usd', amount: 50000, amount_refunded: 50000, refunded: true, currency: 'usd' } },
      }),
    });
    assert.equal(fRef.status, 200);
    payDoc = await db.collection('payments').findOne({ transactionId: 'txn_ref_usd' });
    assert.equal(payDoc.status, 'refunded');
    assert.equal(payDoc.refundState, 'full');
    assert.equal(payDoc.refundedAmount, 500);
    assert.equal(payDoc.currency, 'usd');

    const ordDoc = await db.collection('orders').findOne({ _id: orderIns.insertedId });
    assert.equal(ordDoc.status, 'refunded');
    assert.equal(ordDoc.paymentStatus, 'refunded');
    assert.equal(Object.hasOwn(ordDoc, 'currency'), false);

    // Listing must NOT be automatically restocked!
    assert.equal((await db.collection('listings').findOne({ _id: listingIns.insertedId })).status, 'sold');

    // 3. Out-of-order late partial refund must NOT downgrade full refund
    const latePart = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_partial_usd_late',
        type: 'charge.refunded',
        data: { object: { payment_intent: 'pi_ref_usd', amount: 50000, amount_refunded: 10000, refunded: false, currency: 'usd' } },
      }),
    });
    assert.equal(latePart.status, 200);
    payDoc = await db.collection('payments').findOne({ transactionId: 'txn_ref_usd' });
    assert.equal(payDoc.status, 'refunded');
    assert.equal(payDoc.refundState, 'full');
    assert.equal(payDoc.refundedAmount, 500);
  });

  it('allows exactly one buyer to atomically reclaim an expired reservation without an expiry webhook', async () => {
    const db = getDB();
    const past = new Date(Date.now() - 60_000);
    const listingIns = await db.collection('listings').insertOne({
      title: 'Expired Reservation Item',
      description: 'Reclaim test',
      price: 4000,
      status: 'approved',
      sellerId,
      reservation: {
        claimId: 'old_claim_expired',
        orderId: 'old_order_expired',
        buyerId: 'old_buyer_expired',
        stripeSessionId: 'cs_expired_old',
        reservedAt: new Date(Date.now() - 3600_000),
        expiresAt: past,
      },
      createdAt: past,
      updatedAt: past,
    });
    const listingId = listingIns.insertedId.toString();

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer1.token}` },
        body: JSON.stringify({ listingId, shippingAddress: 'Dhaka' }),
      }),
      fetch(`${baseUrl}/api/payments/create-checkout-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyer2.token}` },
        body: JSON.stringify({ listingId, shippingAddress: 'Sylhet' }),
      }),
    ]);

    assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
    assert.equal(await db.collection('orders').countDocuments({ listingId }), 1);
  });

  it('clamps over-refunds to original paid amount and keeps partial refunds monotonic under concurrency', async () => {
    const db = getDB();
    const now = new Date();
    const orderIns = await db.collection('orders').insertOne({
      buyerId: buyer1.userId,
      sellerId,
      listingId: 'listing_bdt_clamp',
      listingTitle: 'BDT Refund Clamp Item',
      amount: 1000,
      currency: 'bdt',
      status: 'confirmed',
      paymentStatus: 'paid',
      shippingAddress: 'Dhaka',
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('payments').insertOne({
      orderId: orderIns.insertedId.toString(),
      buyerId: buyer1.userId,
      sellerId,
      transactionId: 'txn_bdt_clamp',
      stripeSessionId: 'cs_bdt_clamp',
      amount: 1000,
      currency: 'bdt',
      method: 'stripe',
      status: 'paid',
      gatewayResponse: { paymentIntent: 'pi_bdt_clamp', currency: 'bdt' },
      createdAt: now,
    });

    // Fire 3 concurrent out-of-order partial refunds (200, 600, 400)
    await Promise.all([
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
        body: JSON.stringify({
          id: 'evt_clamp_p1',
          type: 'charge.refunded',
          data: { object: { payment_intent: 'pi_bdt_clamp', amount: 100000, amount_refunded: 20000, refunded: false, currency: 'bdt' } },
        }),
      }),
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
        body: JSON.stringify({
          id: 'evt_clamp_p2',
          type: 'charge.refunded',
          data: { object: { payment_intent: 'pi_bdt_clamp', amount: 100000, amount_refunded: 60000, refunded: false, currency: 'bdt' } },
        }),
      }),
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
        body: JSON.stringify({
          id: 'evt_clamp_p3',
          type: 'charge.refunded',
          data: { object: { payment_intent: 'pi_bdt_clamp', amount: 100000, amount_refunded: 40000, refunded: false, currency: 'bdt' } },
        }),
      }),
    ]);

    let doc = await db.collection('payments').findOne({ transactionId: 'txn_bdt_clamp' });
    assert.equal(doc.status, 'paid');
    assert.equal(doc.refundState, 'partial');
    assert.equal(doc.refundedAmount, 600);

    // Full over-refund (1500 reported for 1000 paid) must clamp to 1000
    await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_ok' },
      body: JSON.stringify({
        id: 'evt_clamp_overfull',
        type: 'charge.refunded',
        data: { object: { payment_intent: 'pi_bdt_clamp', amount: 100000, amount_refunded: 150000, refunded: true, currency: 'bdt' } },
      }),
    });
    doc = await db.collection('payments').findOne({ transactionId: 'txn_bdt_clamp' });
    assert.equal(doc.status, 'refunded');
    assert.equal(doc.refundState, 'full');
    assert.equal(doc.refundedAmount, 1000);
    assert.equal(doc.amount, 1000);
    assert.equal(doc.currency, 'bdt');
  });

  it('rethrows ordinary errors from runInTransactionIfSupported without swallowing or falling back', async () => {
    let calls = 0;
    await assert.rejects(
      async () => {
        await runInTransactionIfSupported(async () => {
          calls += 1;
          throw new Error('Ordinary business error');
        });
      },
      { message: 'Ordinary business error' }
    );
    assert.equal(calls, 1);
  });
});
