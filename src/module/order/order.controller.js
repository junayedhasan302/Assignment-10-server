import { getDB } from '../../config/db.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination } from '../../utils/query.js';
import { findListingById } from '../listing/listing.model.js';
import { createNotification } from '../notification/notification.model.js';
import {
  createOrder,
  enrichOrderWithCurrency,
  findOrderById,
  listOrders,
  pickPaymentCurrency,
  updateOrderById,
} from './order.model.js';

export async function placeOrder(req, res, next) {
  try {
    const { listingId, shippingAddress } = req.body || {};
    if (!listingId || !shippingAddress || typeof shippingAddress !== 'string' || !shippingAddress.trim()) {
      return sendError(res, {
        statusCode: 400,
        message: 'listingId and shippingAddress are required.',
      });
    }

    const listing = await findListingById(listingId);
    if (!listing || listing.status !== 'approved') {
      return sendError(res, { statusCode: 404, message: 'Approved listing not found.' });
    }

    if (listing.sellerId === req.user.id) {
      return sendError(res, { statusCode: 400, message: 'You cannot purchase your own listing.' });
    }

    const order = await createOrder({
      buyerId: req.user.id,
      sellerId: listing.sellerId,
      listingId: listing._id.toString(),
      listingTitle: listing.title,
      amount: listing.price,
      currency: (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase(),
      shippingAddress: shippingAddress.trim(),
    });

    await createNotification({
      userId: listing.sellerId,
      type: 'order_new',
      title: 'New Order Received',
      message: `A buyer placed an order for "${listing.title}".`,
      link: '/dashboard/seller?tab=sales',
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Order created and awaiting payment.',
      data: { order },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getMyOrders(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = '' } = req.query;
    const { items, total } = await listOrders({ buyerId: req.user.id, status, skip, limit });

    // Attach accurate review status per order in a single batched query (no N+1)
    const orderIds = items.map((o) => o?._id?.toString()).filter(Boolean);
    const reviewMap = new Map();
    if (orderIds.length > 0) {
      const reviewDocs = await getDB()
        .collection('reviews')
        .find(
          { orderId: { $in: orderIds } },
          { projection: { _id: 1, orderId: 1, rating: 1 } }
        )
        .toArray();
      for (const rev of reviewDocs) {
        reviewMap.set(String(rev.orderId), { id: rev._id.toString(), rating: rev.rating });
      }
    }

    const ordersWithReviewStatus = items.map((order) => {
      const oid = order?._id?.toString();
      const reviewInfo = oid ? reviewMap.get(oid) : null;
      return {
        ...order,
        hasReview: Boolean(reviewInfo),
        reviewRating: reviewInfo ? reviewInfo.rating : null,
      };
    });

    return sendSuccess(res, {
      message: 'Orders retrieved.',
      data: { orders: ordersWithReviewStatus },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getSellerOrders(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = '' } = req.query;
    const { items, total } = await listOrders({ sellerId: req.user.id, status, skip, limit });

    return sendSuccess(res, {
      message: 'Seller orders retrieved.',
      data: { orders: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getOrderDetails(req, res, next) {
  try {
    const order = await findOrderById(req.params.id);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }

    const isAllowed =
      req.user.role === 'admin' ||
      order.buyerId === req.user.id ||
      order.sellerId === req.user.id;

    if (!isAllowed) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you do not have access to this order.' });
    }

    const payments = await getDB()
      .collection('payments')
      .find({ orderId: order._id.toString() })
      .sort({ createdAt: -1 })
      .toArray();
    const payment =
      payments.find((p) => p.status === 'paid') ||
      payments.find((p) => p.status === 'refunded') ||
      payments[0] ||
      null;

    const explicitCurrency =
      typeof order.currency === 'string' && order.currency.trim() && order.currency.trim().toLowerCase() !== 'unknown'
        ? order.currency.trim().toLowerCase()
        : null;
    const listing = await findListingById(order.listingId);
    const listingImage = Array.isArray(listing?.images) && listing.images[0] ? listing.images[0] : null;
    const resolvedCurrency = explicitCurrency || pickPaymentCurrency(payments);
    const enrichedOrder = { ...order, currency: resolvedCurrency, listingImage };

    return sendSuccess(res, {
      message: 'Order details retrieved.',
      data: { order: enrichedOrder, payment },
    });
  } catch (error) {
    return next(error);
  }
}

export async function markOrderShipped(req, res, next) {
  try {
    const order = await findOrderById(req.params.id);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }
    if (order.sellerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: only the order seller can ship this order.' });
    }
    if (order.status !== 'confirmed' || order.paymentStatus !== 'paid') {
      return sendError(res, {
        statusCode: 400,
        message: 'Only paid and confirmed orders can be marked as shipped.',
      });
    }

    const updated = await updateOrderById(req.params.id, { status: 'shipped' });
    await createNotification({
      userId: order.buyerId,
      type: 'order_status',
      title: 'Order Shipped',
      message: `Your order for "${order.listingTitle}" has been marked as shipped.`,
      link: '/dashboard/user?tab=orders',
    });
    return sendSuccess(res, {
      message: 'Order marked as shipped.',
      data: { order: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function markOrderDelivered(req, res, next) {
  try {
    const order = await findOrderById(req.params.id);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }
    if (order.buyerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: only the buyer can mark delivery.' });
    }
    if (order.status !== 'shipped') {
      return sendError(res, {
        statusCode: 400,
        message: 'Only shipped orders can be marked as delivered.',
      });
    }

    const updated = await updateOrderById(req.params.id, { status: 'delivered' });
    await createNotification({
      userId: order.sellerId,
      type: 'order_status',
      title: 'Order Delivered',
      message: `Buyer confirmed delivery for "${order.listingTitle}".`,
      link: '/dashboard/seller?tab=sales',
    });
    return sendSuccess(res, {
      message: 'Order marked as delivered.',
      data: { order: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function cancelOrder(req, res, next) {
  try {
    const order = await findOrderById(req.params.id);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }

    const isAdmin = req.user.role === 'admin';
    if (!isAdmin && order.buyerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you cannot cancel this order.' });
    }

    if (order.paymentStatus === 'paid' && !isAdmin) {
      return sendError(res, {
        statusCode: 400,
        message: 'Paid orders cannot be cancelled directly; request an admin refund.',
      });
    }

    if (['delivered', 'cancelled', 'refunded'].includes(order.status)) {
      return sendError(res, { statusCode: 400, message: `Order is already ${order.status}.` });
    }

    const updated = await updateOrderById(req.params.id, { status: 'cancelled' });
    return sendSuccess(res, {
      message: 'Order cancelled.',
      data: { order: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetOrders(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = '', search = '', startDate = '', endDate = '' } = req.query;
    const { items, total } = await listOrders({ status, search, startDate, endDate, skip, limit });

    return sendSuccess(res, {
      message: 'All orders retrieved.',
      data: { orders: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminRefundOrder(req, res, next) {
  try {
    const order = await findOrderById(req.params.id);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }
    if (order.paymentStatus !== 'paid') {
      return sendError(res, { statusCode: 400, message: 'Only paid orders can be refunded.' });
    }

    const updated = await updateOrderById(req.params.id, {
      status: 'refunded',
      paymentStatus: 'refunded',
    });

    await getDB().collection('payments').updateMany(
      { orderId: order._id.toString(), status: 'paid' },
      { $set: { status: 'refunded' } }
    );

    const { toObjectId } = await import('../../utils/query.js');
    const listingOid = toObjectId(order.listingId);
    if (listingOid) {
      await getDB().collection('listings').updateOne(
        { _id: listingOid, status: 'sold' },
        { $set: { status: 'approved', updatedAt: new Date() } }
      );
    }

    return sendSuccess(res, {
      message: 'Order refunded.',
      data: { order: updated },
    });
  } catch (error) {
    return next(error);
  }
}
