import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { closeDB, connectDB, getDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth, resetAuth } from '../src/config/auth.js';
import { resetRateLimiters } from '../src/middleware/rateLimit.js';
import { setStripeClient } from '../src/module/payment/payment.service.js';

let mongod;
let server;
let baseUrl;
let prevSecret;

before(async () => {
  prevSecret = process.env.STRIPE_WEBHOOK_SECRET;
  resetRateLimiters();
  mongod = await MongoMemoryServer.create();
  const db = await connectDB(mongod.getUri(), 'assignment_10_webhook');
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
  setStripeClient(null);
  if (prevSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = prevSecret;
  resetRateLimiters();
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Stripe Webhook Signature, Idempotency & Out-of-Order Safety', () => {
  let bdtOrderId;
  let bdtPaymentId;
  let bdtListingId;
  let usdOrderId;

  it('rejects requests when webhook secret is missing (503) or signature is invalid (400)', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    setStripeClient({
      webhooks: {
        constructEvent: (rawBody, sig) => {
          if (sig !== 'sig_valid') throw new Error('Invalid signature');
          return JSON.parse(rawBody.toString('utf8'));
        },
      },
    });

    const unconf = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({ id: 'evt_0', type: 'ping' }),
    });
    assert.equal(unconf.status, 503);

    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_local_secret';

    const missingSig = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'evt_0', type: 'ping' }),
    });
    assert.equal(missingSig.status, 400);

    const badSig = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_invalid' },
      body: JSON.stringify({ id: 'evt_0', type: 'ping' }),
    });
    assert.equal(badSig.status, 400);
  });

  it('fulfills BDT order, ignores duplicate event, ignores out-of-order expiry, and rejects mismatch', async () => {
    const db = getDB();
    const now = new Date();

    const listingIns = await db.collection('listings').insertOne({
      title: 'Webhook Camera',
      description: 'Test camera',
      price: 15000,
      status: 'approved',
      sellerId: 'seller_wh_1',
      isFeatured: true,
      createdAt: now,
      updatedAt: now,
    });
    bdtListingId = listingIns.insertedId;

    const orderIns = await db.collection('orders').insertOne({
      buyerId: 'buyer_wh_1',
      sellerId: 'seller_wh_1',
      listingId: bdtListingId.toString(),
      listingTitle: 'Webhook Camera',
      amount: 15000,
      currency: 'bdt',
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Dhaka',
      createdAt: now,
      updatedAt: now,
    });
    bdtOrderId = orderIns.insertedId;

    const payIns = await db.collection('payments').insertOne({
      orderId: bdtOrderId.toString(),
      buyerId: 'buyer_wh_1',
      sellerId: 'seller_wh_1',
      transactionId: 'txn_wh_bdt_1',
      stripeSessionId: 'cs_test_wh_bdt_1',
      amount: 15000,
      currency: 'bdt',
      method: 'stripe',
      status: 'unpaid',
      createdAt: now,
    });
    bdtPaymentId = payIns.insertedId;

    // 1. Mismatched amount rejected with 400
    const badAmt = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_bad_amt',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_wh_bdt_1',
            payment_status: 'paid',
            amount_total: 100,
            currency: 'bdt',
          },
        },
      }),
    });
    assert.equal(badAmt.status, 400);

    // 2. Valid completion fulfills payment, order, listing & notifications
    const ok = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_complete_bdt_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_wh_bdt_1',
            payment_status: 'paid',
            payment_intent: 'pi_wh_1',
            amount_total: 1500000,
            currency: 'bdt',
          },
        },
      }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).data.fulfilled, true);

    assert.equal((await db.collection('payments').findOne({ _id: bdtPaymentId })).status, 'paid');
    assert.equal((await db.collection('orders').findOne({ _id: bdtOrderId })).status, 'confirmed');
    assert.equal((await db.collection('listings').findOne({ _id: bdtListingId })).status, 'sold');
    assert.equal(await db.collection('notifications').countDocuments({ type: 'payment_success' }), 2);

    // 3. Duplicate event delivery is idempotent (no duplicate notifications)
    const dup = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_complete_bdt_1',
        type: 'checkout.session.completed',
        data: { object: { id: 'cs_test_wh_bdt_1', payment_status: 'paid', amount_total: 1500000, currency: 'bdt' } },
      }),
    });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).data.duplicate, true);
    assert.equal(await db.collection('notifications').countDocuments({ type: 'payment_success' }), 2);

    // 4. Out-of-order expired event MUST NOT downgrade paid order/payment
    const exp = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_expired_late',
        type: 'checkout.session.expired',
        data: { object: { id: 'cs_test_wh_bdt_1', status: 'expired', payment_status: 'unpaid' } },
      }),
    });
    assert.equal(exp.status, 200);
    assert.equal((await db.collection('payments').findOne({ _id: bdtPaymentId })).status, 'paid');
    assert.equal((await db.collection('orders').findOne({ _id: bdtOrderId })).paymentStatus, 'paid');
  });

  it('preserves historical USD currency during webhook verification', async () => {
    const db = getDB();
    const now = new Date();
    const orderIns = await db.collection('orders').insertOne({
      buyerId: 'buyer_wh_usd',
      sellerId: 'seller_wh_usd',
      listingId: 'listing_wh_usd',
      listingTitle: 'Legacy USD Camera',
      amount: 500,
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Sylhet',
      createdAt: now,
      updatedAt: now,
    });
    usdOrderId = orderIns.insertedId;

    await db.collection('payments').insertOne({
      orderId: usdOrderId.toString(),
      buyerId: 'buyer_wh_usd',
      sellerId: 'seller_wh_usd',
      transactionId: 'txn_wh_usd_1',
      stripeSessionId: 'cs_test_wh_usd_1',
      amount: 500,
      currency: 'usd',
      method: 'stripe',
      status: 'unpaid',
      createdAt: now,
    });

    const okUsd = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_complete_usd_1',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_wh_usd_1',
            payment_status: 'paid',
            amount_total: 50000,
            currency: 'usd',
          },
        },
      }),
    });
    assert.equal(okUsd.status, 200);
    const updatedOrder = await db.collection('orders').findOne({ _id: usdOrderId });
    assert.equal(updatedOrder.status, 'confirmed');
    assert.equal(Object.hasOwn(updatedOrder, 'currency'), false);
    const updatedPayment = await db.collection('payments').findOne({ stripeSessionId: 'cs_test_wh_usd_1' });
    assert.equal(updatedPayment.status, 'paid');
    assert.equal(updatedPayment.currency, 'usd');
  });

  it('handles concurrent duplicates, failed-event retry recovery, out-of-order async failure, order mismatch, and charge.refunded', async () => {
    const db = getDB();
    const now = new Date();

    const listingIns = await db.collection('listings').insertOne({
      title: 'Concurrent Item',
      description: 'Concurrency test',
      price: 2000,
      status: 'approved',
      sellerId: 'seller_conc',
      isFeatured: false,
      createdAt: now,
      updatedAt: now,
    });
    const orderIns = await db.collection('orders').insertOne({
      buyerId: 'buyer_conc',
      sellerId: 'seller_conc',
      listingId: listingIns.insertedId.toString(),
      listingTitle: 'Concurrent Item',
      amount: 2000,
      currency: 'bdt',
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: 'Dhaka',
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('payments').insertOne({
      orderId: orderIns.insertedId.toString(),
      buyerId: 'buyer_conc',
      sellerId: 'seller_conc',
      transactionId: 'txn_conc_1',
      stripeSessionId: 'cs_test_conc_1',
      amount: 2000,
      currency: 'bdt',
      method: 'stripe',
      status: 'unpaid',
      createdAt: now,
    });

    // 1. Seed a previously failed event record -> retry MUST re-claim and succeed
    await db.collection('webhookEvents').insertOne({
      eventId: 'evt_conc_retry',
      type: 'checkout.session.completed',
      status: 'failed',
      lockedAt: new Date(Date.now() - 60_000),
      createdAt: new Date(Date.now() - 60_000),
    });

    const payload = JSON.stringify({
      id: 'evt_conc_retry',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_conc_1',
          payment_status: 'paid',
          amount_total: 200000,
          currency: 'bdt',
          metadata: { orderId: orderIns.insertedId.toString() },
        },
      },
    });

    // 2. Send two concurrent identical webhook deliveries
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
        body: payload,
      }),
      fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
        body: payload,
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    assert.ok(statuses.includes(200));
    assert.ok(statuses.every((s) => s === 200 || s === 409));

    const notifCount = await db.collection('notifications').countDocuments({ userId: 'buyer_conc', type: 'payment_success' });
    assert.equal(notifCount, 1);

    const evtDoc = await db.collection('webhookEvents').findOne({ eventId: 'evt_conc_retry' });
    assert.equal(evtDoc.status, 'processed');

    // 3. Out-of-order async_payment_failed must NOT downgrade paid payment
    const failLate = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_conc_async_fail_late',
        type: 'checkout.session.async_payment_failed',
        data: { object: { id: 'cs_test_conc_1', payment_status: 'unpaid' } },
      }),
    });
    assert.equal(failLate.status, 200);
    assert.equal((await db.collection('payments').findOne({ stripeSessionId: 'cs_test_conc_1' })).status, 'paid');

    // 4. charge.refunded acknowledged without automatic policy mutation
    const chRef = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_charge_refunded_1',
        type: 'charge.refunded',
        data: { object: { id: 'ch_test_1' } },
      }),
    });
    assert.equal(chRef.status, 200);
    assert.equal((await db.collection('orders').findOne({ _id: orderIns.insertedId })).status, 'confirmed');

    // 5. Mismatched metadata.orderId rejected with 400
    const badOrd = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 'sig_valid' },
      body: JSON.stringify({
        id: 'evt_wrong_order_meta',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_conc_1',
            payment_status: 'paid',
            amount_total: 200000,
            currency: 'bdt',
            metadata: { orderId: '000000000000000000000000' },
          },
        },
      }),
    });
    assert.equal(badOrd.status, 400);
  });
});
