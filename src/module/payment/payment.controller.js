import crypto from 'node:crypto';
import { getDB } from '../../config/db.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination, toObjectId } from '../../utils/query.js';
import { findListingById } from '../listing/listing.model.js';
import { createNotification } from '../notification/notification.model.js';
import { createOrder, enrichOrderWithCurrency, findOrderById, updateOrderById } from '../order/order.model.js';
import { getStripeClient } from './payment.service.js';

function getStripeProductImages(images) {
  if (!Array.isArray(images)) return [];
  return images
    .filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url.trim()))
    .map((url) => url.trim())
    .slice(0, 8);
}

async function fetchListingImage(listingId) {
  const oid = toObjectId(listingId);
  if (!oid) return null;
  const listing = await getDB().collection('listings').findOne({ _id: oid }, { projection: { images: 1 } });
  return Array.isArray(listing?.images) && listing.images[0] ? listing.images[0] : null;
}

export async function createCheckoutSession(req, res, next) {
  try {
    const stripe = getStripeClient();
    if (!stripe) {
      return sendError(res, {
        statusCode: 503,
        message: 'Stripe payment gateway is not configured on the server.',
      });
    }

    const defaultCurrency = (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
    const db = getDB();
    const { orderId, listingId, shippingAddress } = req.body || {};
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
      const existingListing = await findListingById(order.listingId);
      stripeImages = getStripeProductImages(existingListing?.images);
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

      stripeImages = getStripeProductImages(listing.images);
      order = await createOrder({
        buyerId: req.user.id,
        sellerId: listing.sellerId,
        listingId: listing._id.toString(),
        listingTitle: listing.title,
        amount: listing.price,
        currency: defaultCurrency,
        shippingAddress: shippingAddress.trim(),
      });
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
    const paymentId = paymentInsert.insertedId.toString();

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

    await db.collection('payments').updateOne(
      { _id: paymentInsert.insertedId },
      { $set: { stripeSessionId: session.id } }
    );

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

    // Idempotency guard: already verified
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
        { _id: payment._id },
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

    const expectedAmount = Math.round(Number(order.amount) * 100);
    const expectedCurrency = (payment.currency || order.currency || 'bdt').toLowerCase();
    const actualCurrency = String(session.currency || '').toLowerCase();

    if (session.amount_total !== expectedAmount || actualCurrency !== expectedCurrency) {
      return sendError(res, {
        statusCode: 400,
        message: 'Payment amount or currency mismatch detected.',
      });
    }

    const updatedPayment = await paymentsCol.findOneAndUpdate(
      { _id: payment._id, status: { $ne: 'paid' } },
      {
        $set: {
          status: 'paid',
          stripeSessionId: session.id,
          gatewayResponse: {
            sessionId: session.id,
            paymentIntent: session.payment_intent || null,
            paymentStatus: session.payment_status,
            amountTotal: session.amount_total,
            currency: actualCurrency,
          },
        },
      },
      { returnDocument: 'after' }
    );

    const updatedOrder = await updateOrderById(order._id.toString(), {
      paymentStatus: 'paid',
      status: 'confirmed',
    });

    const listingOid = toObjectId(order.listingId);
    if (listingOid) {
      await db.collection('listings').updateOne(
        { _id: listingOid, status: 'approved' },
        { $set: { status: 'sold', isFeatured: false, updatedAt: new Date() } }
      );
    }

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

    const finalPayment = updatedPayment || (await paymentsCol.findOne({ _id: payment._id }));
    const [enrichedOrder, listingImage] = await Promise.all([
      enrichOrderWithCurrency({
        ...updatedOrder,
        currency:
          updatedOrder?.currency ||
          finalPayment?.currency ||
          finalPayment?.gatewayResponse?.currency ||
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
        payment: finalPayment,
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
