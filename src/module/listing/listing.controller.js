import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination, toObjectId } from '../../utils/query.js';
import { isNonEmptyString, isValidPositiveNumber, sanitizeImageUrls } from '../../utils/validate.js';
import { getDB } from '../../config/db.js';
import { findUserById } from '../user/user.model.js';
import { createNotification } from '../notification/notification.model.js';
import {
  countOrdersForListing,
  createListing,
  deleteListingById,
  findListingById,
  incrementListingViews,
  queryListings,
  updateListingById,
} from './listing.model.js';

const VALID_CONDITIONS = ['new', 'like-new', 'good', 'fair', 'used'];

export async function getPublicListings(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 12);
    const {
      search = '',
      category = '',
      categoryId = '',
      minPrice = '',
      maxPrice = '',
      condition = '',
      location = '',
      featured = '',
      sort = 'newest',
    } = req.query;

    const { items, total } = await queryListings({
      search,
      categoryId: categoryId || category,
      minPrice,
      maxPrice,
      condition,
      location,
      featured,
      status: 'approved',
      sort,
      skip,
      limit,
    });

    return sendSuccess(res, {
      message: 'Listings retrieved.',
      data: { listings: items },
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getListingDetails(req, res, next) {
  try {
    const listing = await findListingById(req.params.id);
    if (!listing) {
      return sendError(res, { statusCode: 404, message: 'Listing not found.' });
    }

    const isOwnerOrAdmin =
      req.user && (req.user.role === 'admin' || req.user.id === listing.sellerId);

    if (listing.status !== 'approved' && !isOwnerOrAdmin) {
      return sendError(res, { statusCode: 404, message: 'Listing not found.' });
    }

    if (listing.status === 'approved' && !isOwnerOrAdmin) {
      await incrementListingViews(req.params.id);
      listing.views = (listing.views || 0) + 1;
    }

    const [seller, category] = await Promise.all([
      findUserById(listing.sellerId),
      toObjectId(listing.categoryId)
        ? getDB().collection('categories').findOne({ _id: toObjectId(listing.categoryId) })
        : null,
    ]);

    return sendSuccess(res, {
      message: 'Listing details retrieved.',
      data: {
        listing,
        seller: seller
          ? {
              id: seller._id ? seller._id.toString() : seller.id,
              name: seller.name,
              businessName: seller.businessName || seller.name,
              profileImage: seller.profileImage || '',
            }
          : null,
        category: category ? { id: category._id.toString(), name: category.name } : null,
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getSellerListings(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = 'all', search = '' } = req.query;
    const { items, total } = await queryListings({
      search,
      status,
      sellerId: req.user.id,
      sort: 'newest',
      skip,
      limit,
    });

    return sendSuccess(res, {
      message: 'Seller listings retrieved.',
      data: { listings: items },
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function createSellerListing(req, res, next) {
  try {
    const { title, description, images = [], price, categoryId, condition, location } = req.body || {};

    if (!isNonEmptyString(title) || !isNonEmptyString(description) || price === undefined || !categoryId || !condition || !isNonEmptyString(location)) {
      return sendError(res, {
        statusCode: 400,
        message: 'Title, description, price, categoryId, condition, and location are required.',
      });
    }

    if (!isValidPositiveNumber(price)) {
      return sendError(res, { statusCode: 400, message: 'Price must be a positive number.' });
    }
    const numericPrice = Number(price);

    const normalizedCondition = String(condition).toLowerCase().trim();
    if (!VALID_CONDITIONS.includes(normalizedCondition)) {
      return sendError(res, {
        statusCode: 400,
        message: `Condition must be one of: ${VALID_CONDITIONS.join(', ')}.`,
      });
    }

    const catOid = toObjectId(categoryId);
    if (!catOid) {
      return sendError(res, { statusCode: 400, message: 'Invalid categoryId.' });
    }
    const category = await getDB().collection('categories').findOne({ _id: catOid, isActive: true });
    if (!category) {
      return sendError(res, { statusCode: 404, message: 'Active category not found.' });
    }

    const normalizedImages = sanitizeImageUrls(images);

    const listing = await createListing({
      title: String(title).trim(),
      description: String(description).trim(),
      images: normalizedImages,
      price: numericPrice,
      categoryId: String(categoryId),
      condition: normalizedCondition,
      location: String(location).trim(),
      sellerId: req.user.id,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Listing created and submitted for admin approval.',
      data: { listing },
    });
  } catch (error) {
    return next(error);
  }
}

export async function updateSellerListing(req, res, next) {
  try {
    const existing = await findListingById(req.params.id);
    if (!existing) {
      return sendError(res, { statusCode: 404, message: 'Listing not found.' });
    }

    if (existing.sellerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you do not own this listing.' });
    }

    const activeOrders = await countOrdersForListing(req.params.id, true);
    if (activeOrders > 0) {
      return sendError(res, {
        statusCode: 409,
        message: 'Cannot edit a listing with active confirmed or shipped orders.',
      });
    }

    const { title, description, images, price, categoryId, condition, location } = req.body || {};
    const updates = {};

    if (typeof title === 'string' && title.trim()) updates.title = title.trim();
    if (typeof description === 'string' && description.trim()) updates.description = description.trim();
    if (typeof location === 'string' && location.trim()) updates.location = location.trim();
    if (Array.isArray(images)) {
      updates.images = images.map((img) => String(img).trim()).filter(Boolean);
    }
    if (price !== undefined) {
      const numericPrice = Number(price);
      if (Number.isNaN(numericPrice) || numericPrice <= 0) {
        return sendError(res, { statusCode: 400, message: 'Price must be a positive number.' });
      }
      updates.price = numericPrice;
    }
    if (condition !== undefined) {
      const normalized = String(condition).toLowerCase().trim();
      if (!VALID_CONDITIONS.includes(normalized)) {
        return sendError(res, { statusCode: 400, message: 'Invalid listing condition.' });
      }
      updates.condition = normalized;
    }
    if (categoryId !== undefined) {
      const catOid = toObjectId(categoryId);
      if (!catOid) {
        return sendError(res, { statusCode: 400, message: 'Invalid categoryId.' });
      }
      updates.categoryId = String(categoryId);
    }

    if (Object.keys(updates).length === 0) {
      return sendError(res, { statusCode: 400, message: 'No valid listing fields provided.' });
    }

    const updated = await updateListingById(req.params.id, updates);
    return sendSuccess(res, {
      message: 'Listing updated.',
      data: { listing: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function removeListing(req, res, next) {
  try {
    const existing = await findListingById(req.params.id);
    if (!existing) {
      return sendError(res, { statusCode: 404, message: 'Listing not found.' });
    }

    const isAdmin = req.user.role === 'admin';
    if (!isAdmin && existing.sellerId !== req.user.id) {
      return sendError(res, { statusCode: 403, message: 'Forbidden: you do not own this listing.' });
    }

    const activeOrders = await countOrdersForListing(req.params.id, true);
    if (activeOrders > 0 && !isAdmin) {
      return sendError(res, {
        statusCode: 409,
        message: 'Cannot delete a listing with active confirmed or shipped orders.',
      });
    }

    const totalOrders = await countOrdersForListing(req.params.id, false);
    if (totalOrders > 0) {
      const archived = await updateListingById(req.params.id, { status: 'removed', isFeatured: false });
      return sendSuccess(res, {
        message: 'Listing archived to preserve historical order records.',
        data: { listing: archived },
      });
    }

    await deleteListingById(req.params.id);
    return sendSuccess(res, { message: 'Listing deleted.' });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetAllListings(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { search = '', status = 'all', categoryId = '', sort = 'newest' } = req.query;
    const { items, total } = await queryListings({
      search,
      categoryId,
      status,
      sort,
      skip,
      limit,
    });

    return sendSuccess(res, {
      message: 'All listings retrieved.',
      data: { listings: items },
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminModerateListing(req, res, next) {
  try {
    const { status, isFeatured } = req.body || {};
    const updates = {};

    if (status !== undefined) {
      if (!['approved', 'rejected', 'pending', 'removed'].includes(status)) {
        return sendError(res, { statusCode: 400, message: 'Invalid listing status.' });
      }
      updates.status = status;
    }

    if (typeof isFeatured === 'boolean') {
      updates.isFeatured = isFeatured;
    }

    if (Object.keys(updates).length === 0) {
      return sendError(res, { statusCode: 400, message: 'No moderation updates provided.' });
    }

    const updated = await updateListingById(req.params.id, updates);
    if (!updated) {
      return sendError(res, { statusCode: 404, message: 'Listing not found.' });
    }

    if (status === 'approved' || status === 'rejected') {
      await createNotification({
        userId: updated.sellerId,
        type: 'listing_moderation',
        title: `Listing ${status === 'approved' ? 'Approved' : 'Rejected'}`,
        message: `Your listing "${updated.title}" has been ${status}.`,
        link: status === 'approved' ? `/listings/${updated._id.toString()}` : '/dashboard/seller?tab=listings',
      });
    }

    return sendSuccess(res, {
      message: 'Listing moderation updated.',
      data: { listing: updated },
    });
  } catch (error) {
    return next(error);
  }
}
