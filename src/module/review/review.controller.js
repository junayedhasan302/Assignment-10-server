import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination } from '../../utils/query.js';
import { findOrderById } from '../order/order.model.js';
import { createReview, deleteReviewById, listReviews } from './review.model.js';

export async function submitReview(req, res, next) {
  try {
    const { orderId, listingId, rating, comment } = req.body || {};
    if (!orderId || rating === undefined || rating === null || rating === '') {
      return sendError(res, { statusCode: 400, message: 'orderId and rating are required.' });
    }

    const numericRating = Number(rating);
    if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
      return sendError(res, { statusCode: 400, message: 'Rating must be an integer between 1 and 5.' });
    }

    const trimmedComment = typeof comment === 'string' ? comment.trim() : '';
    if (!trimmedComment) {
      return sendError(res, { statusCode: 400, message: 'Review comment is required.' });
    }
    if (trimmedComment.length > 1000) {
      return sendError(res, { statusCode: 400, message: 'Review comment must be 1000 characters or fewer.' });
    }

    const order = await findOrderById(orderId);
    if (!order) {
      return sendError(res, { statusCode: 404, message: 'Order not found.' });
    }
    if (order.buyerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you can only review your own orders.' });
    }
    if (listingId !== undefined && listingId !== null && listingId !== '' && String(listingId) !== String(order.listingId)) {
      return sendError(res, {
        statusCode: 400,
        message: 'Listing does not match the specified order.',
      });
    }
    if (order.status !== 'delivered') {
      return sendError(res, { statusCode: 400, message: 'Only delivered orders can be reviewed.' });
    }

    const review = await createReview({
      orderId: order._id.toString(),
      reviewerId: req.user.id,
      reviewerName: req.user.name,
      sellerId: order.sellerId,
      listingId: order.listingId,
      rating: numericRating,
      comment: trimmedComment,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Review submitted.',
      data: { review },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, { statusCode: 409, message: 'A review has already been submitted for this order.' });
    }
    return next(error);
  }
}

export async function getListingReviews(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 10);
    const { items, total } = await listReviews({ listingId: req.params.listingId }, skip, limit);
    return sendSuccess(res, {
      message: 'Listing reviews retrieved.',
      data: { reviews: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getSellerReviews(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 10);
    const { items, total } = await listReviews({ sellerId: req.params.sellerId }, skip, limit);
    return sendSuccess(res, {
      message: 'Seller reviews retrieved.',
      data: { reviews: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getMyReviews(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { items, total } = await listReviews({ reviewerId: req.user.id }, skip, limit);
    return sendSuccess(res, {
      message: 'Your reviews retrieved.',
      data: { reviews: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetAllReviews(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { items, total } = await listReviews({}, skip, limit);
    return sendSuccess(res, {
      message: 'All reviews retrieved.',
      data: { reviews: items },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminDeleteReview(req, res, next) {
  try {
    const deleted = await deleteReviewById(req.params.id);
    if (!deleted) {
      return sendError(res, { statusCode: 404, message: 'Review not found.' });
    }
    return sendSuccess(res, { message: 'Review removed.' });
  } catch (error) {
    return next(error);
  }
}
