import crypto from 'node:crypto';
import { getDB, runInTransactionIfSupported } from '../../config/db.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination, toObjectId } from '../../utils/query.js';
import { sanitizeImageUrls } from '../../utils/validate.js';
import { findListingById } from '../listing/listing.model.js';
import { createNotification } from '../notification/notification.model.js';
import { createOrder, enrichOrderWithCurrency, findOrderById } from '../order/order.model.js';
import { getStripeClient } from './payment.service.js';

export const RESERVATION_TTL_MS = 30 * 60 * 1000; // 30 minutes (matches Stripe Checkout default)
export const WEBHOOK_LEASE_MS = 30 * 1000; // 30s lease with UUID fencing token

function getStripeProductImages(images) {
  return sanitizeImageUrls(images).slice(0, 8);
}

async function fetchListingImage(listingId) {
  const oid = toObjectId(listingId);
  if (!oid) return null;
  const listing = await getDB().collection('listings').findOne({ _id: oid }, { projection: { images: 1 } });
  return Array.isArray(listing?.images) && listing.images[0] ? listing.images[0] : null;
}

async function releaseListingReservation(db, listingId, matchField, matchValue) {
  const listingOid = toObjectId(listingId);
  if (!listingOid || !matchValue) return;
  await db.collection('listings').updateOne(
    { _id: listingOid, [matchField]: matchValue },
    { $set: { reservation: null, updatedAt: new Date() } }
  );
}

/**
 * Atomically transitions a payment to `paid`, order to `confirmed`/`paid`,
 * and listing to `sold` (clearing its reservation).
 * Uses a MongoDB multi-document transaction when running on a replica set / Atlas,
 * and falls back cleanly to guarded atomic updates on standalone instances.
 * External Stripe calls and notifications ALWAYS execute outside the transaction.
 */
export async function fulfillPaidPayment({
  db,
  payment,
  order,
  sessionObj,
  actualCurrency,
  eventId = null,
}) {
  const paymentsCol = db.collection('payments');
  const ordersCol = db.collection('orders');
  const listingsCol = db.collection('listings');
  const listingOid = toObjectId(order.listingId);

  const gatewayResponse = {
    sessionId: sessionObj.id,
    paymentIntent: sessionObj.payment_intent || null,
    paymentStatus: sessionObj.payment_status,
    amountTotal: sessionObj.amount_total,
    currency: actualCurrency,
    ...(eventId ? { eventId } : {}),
  };

  const { result, usedTransaction } = await runInTransactionIfSupported(async (mongoSession) => {
    const opts = mongoSession ? { session: mongoSession } : {};
    const updatedPayment = await paymentsCol.findOneAndUpdate(
      { _id: payment._id, status: { $nin: ['paid', 'refunded'] } },
      {
        $set: {
          status: 'paid',
          stripeSessionId: sessionObj.id,
          gatewayResponse,
        },
      },
      { returnDocument: 'after', ...opts }
    );

    if (!updatedPayment) {
      return { didTransition: false, updatedPayment: null, updatedOrder: null };
    }

    const updatedOrder = await ordersCol.findOneAndUpdate(
      { _id: order._id, status: { $nin: ['cancelled', 'refunded'] } },
      {
        $set: {
          paymentStatus: 'paid',
          status: 'confirmed',
          updatedAt: new Date(),
        },
      },
      { returnDocument: 'after', ...opts }
    );

    if (listingOid) {
      await listingsCol.updateOne(
        { _id: listingOid, status: 'approved' },
        {
          $set: {
            status: 'sold',
            isFeatured: false,
            reservation: null,
            updatedAt: new Date(),
          },
        },
        opts
      );
    }

    return { didTransition: true, updatedPayment, updatedOrder };
  });

  // Notifications strictly AFTER commit and ONLY for the winner of the transition.
  if (result.didTransition) {
    await Promise.all([
      createNotification({
        userId: order.buyerId,
        type: 'payment_success',
        title: 'Payment Confirmed',
        message: `Your payment for "${order.listingTitle}" was verified.`,
        link: '/dashboard/user?tab=orders',
      }),
      createNotification({
        userId: order.sellerId,
        type: 'payment_success',
        title: 'Order Paid & Confirmed',
        message: `Payment received for "${order.listingTitle}". Ready to ship.`,
        link: '/dashboard/seller?tab=sales',
      }),
    ]);
  }

  return { ...result, usedTransaction };
}

export async function createCheckoutSession(req, res, next) {
  const db = getDB();
  let claimedListingId = null;
  let claimId = null;
  let paymentInsertId = null;

  try {
    const stripe = getStripeClient();
    if (!stripe) {
      return sendError(res, {
        statusCode: 503,
        message: 'Stripe payment gateway is not configured on the server.',
      });
    }

    const defaultCurrency = (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
    const { orderId, listingId, shippingAddress } = req.body || {};
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RESERVATION_TTL_MS);
    let order = null;
    let stripeImages = [];

    if (orderId) {
      order = await findOrderById(orderId);
      if (!order) {
        return sendError(res, { statusCode: 404, message: 'Order not found.' });
      }
      if (order.buyerId !== req.user.id) {
        return sendError(res, { statusCode: 403, message: 'Forbidden: you do not own this order.' });
      }
      if (order.paymentStatus === 'paid') {
        return sendError(res, { statusCode: 409, message: 'This order has already been paid.' });
      }
      if (['cancelled', 'refunded'].includes(order.status)) {
        return sendError(res, { statusCode: 400, message: `Cannot pay for a ${order.status} order.` });
      }

      const listingOid = toObjectId(order.listingId);
      if (!listingOid) {
        return sendError(res, { statusCode: 404, message: 'Associated listing not found.' });
      }

      claimId = crypto.randomUUID();
      const claimed = await db.collection('listings').findOneAndUpdate(
        {
          _id: listingOid,
          status: 'approved',
          $or: [
            { reservation: { $exists: false } },
            { reservation: null },
            { 'reservation.expiresAt': { $lt: now } },
            { 'reservation.orderId': order._id.toString() },
          ],
        },
        {
          $set: {
            reservation: {
              claimId,
              orderId: order._id.toString(),
              buyerId: req.user.id,
              stripeSessionId: null,
              reservedAt: now,
              expiresAt,
            },
            updatedAt: now,
          },
        },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        return sendError(res, {
          statusCode: 409,
          message: 'This listing is currently reserved for another checkout or is no longer available.',
        });
      }
      claimedListingId = order.listingId;
      stripeImages = getStripeProductImages(claimed.images);
    } else if (listingId) {
      if (!shippingAddress || typeof shippingAddress !== 'string' || !shippingAddress.trim()) {
        return sendError(res, { statusCode: 400, message: 'shippingAddress is required.' });
      }

      const listing = await findListingById(listingId);
      if (!listing || listing.status !== 'approved') {
        return sendError(res, { statusCode: 404, message: 'Approved listing not found.' });
      }
      if (listing.sellerId === req.user.id) {
        return sendError(res, { statusCode: 400, message: 'You cannot purchase your own listing.' });
      }

      // Atomically claim the listing BEFORE creating the order so concurrent buyers get 409 with zero orphan orders.
      claimId = crypto.randomUUID();
      const claimed = await db.collection('listings').findOneAndUpdate(
        {
          _id: listing._id,
          status: 'approved',
          $or: [
            { reservation: { $exists: false } },
            { reservation: null },
            { 'reservation.expiresAt': { $lt: now } },
          ],
        },
        {
          $set: {
            reservation: {
              claimId,
              orderId: null,
              buyerId: req.user.id,
              stripeSessionId: null,
              reservedAt: now,
              expiresAt,
            },
            updatedAt: now,
          },
        },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        return sendError(res, {
          statusCode: 409,
          message: 'This listing is currently reserved for another checkout or is no longer available.',
        });
      }

      claimedListingId = listing._id.toString();
      stripeImages = getStripeProductImages(claimed.images);

      order = await createOrder({
        buyerId: req.user.id,
        sellerId: listing.sellerId,
        listingId: claimedListingId,
        listingTitle: listing.title,
        amount: listing.price,
        currency: defaultCurrency,
        shippingAddress: shippingAddress.trim(),
      });

      await db.collection('listings').updateOne(
        { _id: listing._id, 'reservation.claimId': claimId },
        { $set: { 'reservation.orderId': order._id.toString() } }
      );
    } else {
      return sendError(res, { statusCode: 400, message: 'Either orderId or listingId is required.' });
    }

    const currency = (order.currency || defaultCurrency).toLowerCase();
    const unitAmount = Math.round(Number(order.amount) * 100);
    const transactionId = `txn_${crypto.randomUUID()}`;
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:3000';

    const paymentDoc = {
      orderId: order._id.toString(),
      buyerId: req.user.id,
      sellerId: order.sellerId,
      transactionId,
      amount: order.amount,
      currency,
      method: 'stripe',
      status: 'unpaid',
      gatewayResponse: null,
      createdAt: new Date(),
    };

    const paymentInsert = await db.collection('payments').insertOne(paymentDoc);
    paymentInsertId = paymentInsert.insertedId;
    const paymentId = paymentInsertId.toString();

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          price_data: {
            currency,
            product_data: {
              name: order.listingTitle || 'Marketplace Item',
              ...(stripeImages.length > 0 ? { images: stripeImages } : {}),
            },
            unit_amount: unitAmount,
          },
          quantity: 1,
        },
      ],
      metadata: {
        orderId: order._id.toString(),
        paymentId,
        buyerId: req.user.id,
        transactionId,
      },
      success_url: `${clientUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientUrl}/checkout/cancel?order_id=${order._id.toString()}`,
    });

    await Promise.all([
      db.collection('payments').updateOne(
        { _id: paymentInsertId },
        { $set: { stripeSessionId: session.id } }
      ),
      db.collection('listings').updateOne(
        { _id: toObjectId(claimedListingId), 'reservation.claimId': claimId },
        { $set: { 'reservation.stripeSessionId': session.id } }
      ),
    ]);

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Stripe Checkout session created.',
      data: {
        checkoutUrl: session.url,
        sessionId: session.id,
        orderId: order._id.toString(),
        paymentId,
        transactionId,
        currency,
      },
    });
  } catch (error) {
    // Release our reservation cleanly if Stripe session creation (or anything after claiming) fails.
    if (claimedListingId && claimId) {
      await releaseListingReservation(db, claimedListingId, 'reservation.claimId', claimId).catch(() => {});
    }
    if (paymentInsertId) {
      await db
        .collection('payments')
        .updateOne({ _id: paymentInsertId, status: 'unpaid' }, { $set: { status: 'failed' } })
        .catch(() => {});
    }
    return next(error);
  }
}

export async function verifyCheckoutSession(req, res, next) {
  try {
    const stripe = getStripeClient();
    if (!stripe) {
      return sendError(res, {
        statusCode: 503,
        message: 'Stripe payment gateway is not configured on the server.',
      });
    }

    const { sessionId } = req.body || {};
    if (!sessionId || typeof sessionId !== 'string') {
      return sendError(res, { statusCode: 400, message: 'sessionId is required.' });
    }

    const db = getDB();
    const paymentsCol = db.collection('payments');
    let payment = await paymentsCol.findOne({ stripeSessionId: sessionId });

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!session) {
      return sendError(res, { statusCode: 404, message: 'Stripe Checkout session not found.' });
    }

    if (!payment && session.metadata?.paymentId) {
      const pOid = toObjectId(session.metadata.paymentId);
      if (pOid) payment = await paymentsCol.findOne({ _id: pOid });
    }

    if (!payment) {
      return sendError(res, { statusCode: 404, message: 'Matching payment record not found.' });
    }

    const order = await findOrderById(payment.orderId);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Associated order not found.' });
    }

    if (order.buyerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you do not own this order.' });
    }

    if (['cancelled', 'refunded'].includes(order.status)) {
      return sendError(res, { statusCode: 400, message: `Order is ${order.status} and cannot be paid.` });
    }

    if (payment.status === 'paid' && order.paymentStatus === 'paid') {
      const [enrichedOrder, listingImage] = await Promise.all([
        enrichOrderWithCurrency({
          ...order,
          currency: order.currency || payment.currency || payment.gatewayResponse?.currency || null,
        }),
        fetchListingImage(order.listingId),
      ]);
      return sendSuccess(res, {
        statusCode: 200,
        message: 'Payment already verified.',
        data: { alreadyVerified: true, order: { ...enrichedOrder, listingImage }, payment },
      });
    }

    if (session.status !== 'complete' || session.payment_status !== 'paid') {
      await paymentsCol.updateOne(
        { _id: payment._id, status: { $nin: ['paid', 'refunded'] } },
        {
          $set: {
            status: 'failed',
            gatewayResponse: {
              sessionId: session.id,
              status: session.status,
              paymentStatus: session.payment_status,
            },
          },
        }
      );
      return sendError(res, {
        statusCode: 400,
        message: 'Stripe payment is not completed.',
      });
    }

    if (session.metadata?.orderId && session.metadata.orderId !== order._id.toString()) {
      return sendError(res, {
        statusCode: 400,
        message: 'Stripe session does not match this order.',
      });
    }

    const expectedAmount = Math.round(Number(order.amount) * 100);
    const expectedCurrency = (payment.currency || order.currency || 'bdt').toLowerCase();
    const actualCurrency = String(session.currency || '').toLowerCase();

    if (session.amount_total !== expectedAmount || actualCurrency !== expectedCurrency) {
      return sendError(res, {
        statusCode: 400,
        message: 'Payment amount or currency mismatch detected.',
      });
    }

    const { didTransition, updatedPayment, updatedOrder } = await fulfillPaidPayment({
      db,
      payment,
      order,
      sessionObj: session,
      actualCurrency,
    });

    if (!didTransition) {
      const [freshPayment, freshOrder, listingImage] = await Promise.all([
        paymentsCol.findOne({ _id: payment._id }),
        findOrderById(order._id.toString()),
        fetchListingImage(order.listingId),
      ]);
      const enrichedExisting = await enrichOrderWithCurrency({
        ...(freshOrder || order),
        currency:
          freshOrder?.currency ||
          freshPayment?.currency ||
          freshPayment?.gatewayResponse?.currency ||
          actualCurrency ||
          null,
      });
      return sendSuccess(res, {
        statusCode: 200,
        message: 'Payment already verified.',
        data: {
          alreadyVerified: true,
          order: { ...enrichedExisting, listingImage },
          payment: freshPayment,
        },
      });
    }

    const [enrichedOrder, listingImage] = await Promise.all([
      enrichOrderWithCurrency({
        ...(updatedOrder || order),
        currency:
          updatedOrder?.currency ||
          updatedPayment?.currency ||
          updatedPayment?.gatewayResponse?.currency ||
          actualCurrency ||
          null,
      }),
      fetchListingImage(order.listingId),
    ]);

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Payment verified and order confirmed.',
      data: {
        alreadyVerified: false,
        order: { ...enrichedOrder, listingImage },
        payment: updatedPayment,
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetTransactions(req, res, next) {
  try {
    const db = getDB();
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = '' } = req.query;
    const filter = status ? { status } : {};

    const col = db.collection('payments');
    const [items, total] = await Promise.all([
      col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      col.countDocuments(filter),
    ]);

    return sendSuccess(res, {
      message: 'Transactions retrieved.',
      data: { transactions: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * Stripe Webhook handler (must be mounted with express.raw({ type: 'application/json' })).
 * Uses a UUID fencing token (`leaseToken`) so a slow worker can NEVER overwrite
 * another worker that reclaimed an expired lease.
 */
export async function handleStripeWebhook(req, res, next) {
  try {
    const stripe = getStripeClient();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripe || !webhookSecret || webhookSecret.includes('placeholder')) {
      return sendError(res, {
        statusCode: 503,
        message: 'Stripe webhook is not configured on the server.',
      });
    }

    const signature = req.headers['stripe-signature'];
    if (!signature || typeof signature !== 'string') {
      return sendError(res, { statusCode: 400, message: 'Missing Stripe signature header.' });
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch {
      return sendError(res, { statusCode: 400, message: 'Invalid Stripe webhook signature.' });
    }

    const db = getDB();
    const eventsCol = db.collection('webhookEvents');
    const paymentsCol = db.collection('payments');
    const ordersCol = db.collection('orders');
    const now = new Date();
    const staleCutoff = new Date(Date.now() - WEBHOOK_LEASE_MS);
    const leaseToken = crypto.randomUUID();

    // Atomic, fenced event claim: 'processing' (+ leaseToken) -> 'processed' | 'failed'
    let claimed = false;
    try {
      await eventsCol.insertOne({
        eventId: event.id,
        type: event.type,
        status: 'processing',
        leaseToken,
        lockedAt: now,
        createdAt: now,
      });
      claimed = true;
    } catch (dupErr) {
      if (dupErr?.code !== 11000) throw dupErr;

      const existing = await eventsCol.findOne({ eventId: event.id });
      if (existing?.status === 'processed') {
        return sendSuccess(res, {
          statusCode: 200,
          message: 'Webhook event already processed.',
          data: { received: true, duplicate: true },
        });
      }

      const taken = await eventsCol.findOneAndUpdate(
        {
          eventId: event.id,
          $or: [
            { status: 'failed' },
            { status: 'processing', lockedAt: { $lt: staleCutoff } },
          ],
        },
        { $set: { status: 'processing', leaseToken, lockedAt: now } },
        { returnDocument: 'after' }
      );

      if (!taken) {
        return sendError(res, {
          statusCode: 409,
          message: 'Webhook event is currently being processed.',
        });
      }
      claimed = true;
    }

    const markProcessed = async (outcome = 'ok') => {
      if (!claimed) return;
      // Fenced update: only succeeds if this worker STILL owns the lease!
      await eventsCol.updateOne(
        { eventId: event.id, leaseToken },
        { $set: { status: 'processed', outcome, processedAt: new Date() } }
      );
    };

    try {
      const obj = event.data?.object;
      if (!obj || typeof obj !== 'object') {
        await markProcessed('ignored_empty');
        return sendSuccess(res, { message: 'Webhook ignored.', data: { received: true, ignored: true } });
      }

      // --- Safe refund synchronization (no automatic listing restock, preserves historical amount/currency) ---
      if (event.type === 'charge.refunded') {
        const paymentIntentId = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
        if (!paymentIntentId) {
          await markProcessed('ignored_refund_no_intent');
          return sendSuccess(res, {
            message: 'Refund event has no payment_intent.',
            data: { received: true, ignored: true },
          });
        }

        const payment = await paymentsCol.findOne({ 'gatewayResponse.paymentIntent': paymentIntentId });
        if (!payment) {
          await markProcessed('ignored_refund_no_payment');
          return sendSuccess(res, {
            message: 'No matching payment record for refund event.',
            data: { received: true, ignored: true },
          });
        }

        const totalCharge = Number(obj.amount || 0);
        const amountRefundedMinor = Number(obj.amount_refunded || 0);
        const rawRefundedAmount = Math.max(0, Math.round(amountRefundedMinor) / 100);
        const originalPaidAmount = Number(payment.amount || 0);
        const refundedAmount =
          originalPaidAmount > 0 ? Math.min(originalPaidAmount, rawRefundedAmount) : rawRefundedAmount;
        const isFullRefund =
          Boolean(obj.refunded) || (totalCharge > 0 && amountRefundedMinor >= totalCharge);

        if (isFullRefund) {
          await runInTransactionIfSupported(async (mongoSession) => {
            const opts = mongoSession ? { session: mongoSession } : {};
            const payUpdate = await paymentsCol.findOneAndUpdate(
              { _id: payment._id, status: { $ne: 'refunded' } },
              {
                $set: {
                  status: 'refunded',
                  refundState: 'full',
                  'gatewayResponse.refundEventId': event.id,
                },
                $max: { refundedAmount },
              },
              { returnDocument: 'after', ...opts }
            );
            if (payUpdate) {
              const orderOid = toObjectId(payment.orderId);
              if (orderOid) {
                await ordersCol.updateOne(
                  { _id: orderOid, status: { $ne: 'refunded' } },
                  { $set: { paymentStatus: 'refunded', status: 'refunded', updatedAt: new Date() } },
                  opts
                );
              }
            }
          });
          await markProcessed('synced_full_refund');
          return sendSuccess(res, {
            message: 'Full refund synchronized.',
            data: { received: true, refundState: 'full', refundedAmount },
          });
        }

        if (amountRefundedMinor > 0) {
          // Atomic $max guarantees refundedAmount never decreases even under concurrent out-of-order partial refunds.
          await paymentsCol.updateOne(
            { _id: payment._id, status: 'paid' },
            {
              $set: {
                refundState: 'partial',
                'gatewayResponse.partialRefundEventId': event.id,
              },
              $max: { refundedAmount },
            }
          );
          const refreshed = await paymentsCol.findOne(
            { _id: payment._id },
            { projection: { refundedAmount: 1 } }
          );
          await markProcessed('synced_partial_refund');
          return sendSuccess(res, {
            message: 'Partial refund synchronized.',
            data: {
              received: true,
              refundState: 'partial',
              refundedAmount: Number(refreshed?.refundedAmount || refundedAmount),
            },
          });
        }

        await markProcessed('ignored_zero_refund');
        return sendSuccess(res, { message: 'Zero-amount refund ignored.', data: { received: true, ignored: true } });
      }

      // --- Checkout session events ---
      let payment = obj.id ? await paymentsCol.findOne({ stripeSessionId: obj.id }) : null;
      if (!payment && obj.metadata?.paymentId) {
        const pOid = toObjectId(obj.metadata.paymentId);
        if (pOid) payment = await paymentsCol.findOne({ _id: pOid });
      }

      if (!payment) {
        await markProcessed('ignored_no_payment');
        return sendSuccess(res, {
          message: 'No matching payment record for webhook event.',
          data: { received: true, ignored: true },
        });
      }

      if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
        const order = await findOrderById(payment.orderId);
        // Never downgrade an already paid or refunded payment (handles out-of-order events).
        await paymentsCol.updateOne(
          { _id: payment._id, status: { $nin: ['paid', 'refunded'] } },
          {
            $set: {
              status: 'failed',
              gatewayResponse: {
                sessionId: obj.id,
                status: obj.status,
                paymentStatus: obj.payment_status,
                eventId: event.id,
              },
            },
          }
        );
        // Release ONLY if the listing is still reserved for THIS specific order (never release a newer buyer's reservation!).
        if (order && !['paid', 'refunded'].includes(payment.status)) {
          await releaseListingReservation(db, order.listingId, 'reservation.orderId', order._id.toString());
        }
        await markProcessed('recorded_failure');
        return sendSuccess(res, {
          message: 'Webhook recorded failed/expired payment state.',
          data: { received: true },
        });
      }

      if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const order = await findOrderById(payment.orderId);
        if (!order) {
          await markProcessed('ignored_no_order');
          return sendSuccess(res, {
            message: 'Associated order not found.',
            data: { received: true, ignored: true },
          });
        }

        if (obj.metadata?.orderId && obj.metadata.orderId !== order._id.toString()) {
          await markProcessed('rejected_order_mismatch');
          return sendError(res, {
            statusCode: 400,
            message: 'Webhook session does not match associated order.',
          });
        }

        if (['cancelled', 'refunded'].includes(order.status) || ['paid', 'refunded'].includes(payment.status)) {
          await markProcessed('already_finalized');
          return sendSuccess(res, {
            message: 'Order already finalized; webhook acknowledged.',
            data: { received: true, alreadyPaid: payment.status === 'paid' },
          });
        }

        const expectedAmount = Math.round(Number(order.amount) * 100);
        const expectedCurrency = (payment.currency || order.currency || 'bdt').toLowerCase();
        const actualCurrency = String(obj.currency || '').toLowerCase();

        if (
          obj.payment_status !== 'paid' ||
          obj.amount_total !== expectedAmount ||
          actualCurrency !== expectedCurrency
        ) {
          await markProcessed('rejected_mismatch');
          return sendError(res, {
            statusCode: 400,
            message: 'Webhook payment amount, currency, or status mismatch.',
          });
        }

        const { didTransition } = await fulfillPaidPayment({
          db,
          payment,
          order,
          sessionObj: obj,
          actualCurrency,
          eventId: event.id,
        });

        await markProcessed(didTransition ? 'fulfilled' : 'already_paid');
        return sendSuccess(res, {
          message: 'Webhook payment processed.',
          data: { received: true, fulfilled: didTransition },
        });
      }

      await markProcessed('ignored_unhandled_type');
      return sendSuccess(res, {
        message: 'Unhandled webhook event type ignored.',
        data: { received: true, ignored: true },
      });
    } catch (procErr) {
      // Fenced failure mark: only succeeds if this worker STILL owns the lease!
      await eventsCol
        .updateOne(
          { eventId: event.id, leaseToken },
          {
            $set: {
              status: 'failed',
              lastError: String(procErr?.message || 'Processing error').slice(0, 200),
              failedAt: new Date(),
            },
          }
        )
        .catch(() => {});
      throw procErr;
    }
  } catch (error) {
    return next(error);
  }
}
