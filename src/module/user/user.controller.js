import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination, toObjectId } from '../../utils/query.js';
import { getDB } from '../../config/db.js';
import {
  findUserById,
  getUserWishlistListings,
  listUsers,
  toggleUserWishlist,
  updateUserByAdmin,
  updateUserProfile,
} from './user.model.js';

export async function getMyProfile(req, res, next) {
  try {
    const user = await findUserById(req.user.id);
    if (!user) {
      return sendError(res, { statusCode: 404, message: 'User not found.' });
    }
    return sendSuccess(res, {
      message: 'Profile retrieved.',
      data: { user },
    });
  } catch (error) {
    return next(error);
  }
}

export async function updateMyProfile(req, res, next) {
  try {
    const allowed = {};
    const { name, profileImage, phone, address, businessName, businessDescription } = req.body || {};

    if (typeof name === 'string' && name.trim()) allowed.name = name.trim();
    if (typeof profileImage === 'string') allowed.profileImage = profileImage.trim();
    if (typeof phone === 'string') allowed.phone = phone.trim();
    if (typeof address === 'string') allowed.address = address.trim();

    if (req.user.role === 'seller') {
      if (typeof businessName === 'string' && businessName.trim()) {
        allowed.businessName = businessName.trim();
      }
      if (typeof businessDescription === 'string') {
        allowed.businessDescription = businessDescription.trim();
      }
    }

    if (Object.keys(allowed).length === 0) {
      return sendError(res, { statusCode: 400, message: 'No valid profile fields provided.' });
    }

    const updated = await updateUserProfile(req.user.id, allowed);
    return sendSuccess(res, {
      message: 'Profile updated successfully.',
      data: { user: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getMyWishlist(req, res, next) {
  try {
    const listings = await getUserWishlistListings(req.user.id);
    return sendSuccess(res, {
      message: 'Wishlist retrieved.',
      data: { listings },
    });
  } catch (error) {
    return next(error);
  }
}

export async function toggleWishlistItem(req, res, next) {
  try {
    const { listingId } = req.params;
    const oid = toObjectId(listingId);
    if (!oid) {
      return sendError(res, { statusCode: 400, message: 'Invalid listing ID.' });
    }

    const listing = await getDB().collection('listings').findOne({ _id: oid, status: 'approved' });
    if (!listing) {
      return sendError(res, { statusCode: 404, message: 'Approved listing not found.' });
    }

    const result = await toggleUserWishlist(req.user.id, listingId);
    return sendSuccess(res, {
      message: result.added ? 'Added to wishlist.' : 'Removed from wishlist.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetUsers(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { search = '', role = '', sellerStatus = '', isBanned = '' } = req.query;
    const { items, total } = await listUsers({ search, role, sellerStatus, isBanned, skip, limit });

    return sendSuccess(res, {
      message: 'Users retrieved.',
      data: { users: items },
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

export async function adminToggleBan(req, res, next) {
  try {
    const { id } = req.params;
    if (id === req.user.id) {
      return sendError(res, { statusCode: 400, message: 'You cannot ban your own admin account.' });
    }

    const target = await findUserById(id);
    if (!target) {
      return sendError(res, { statusCode: 404, message: 'User not found.' });
    }

    const nextBanState = typeof req.body?.isBanned === 'boolean' ? req.body.isBanned : !target.isBanned;
    const updated = await updateUserByAdmin(id, { isBanned: nextBanState });

    return sendSuccess(res, {
      message: nextBanState ? 'User has been banned.' : 'User has been unbanned.',
      data: { user: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminPromoteSeller(req, res, next) {
  try {
    const { id } = req.params;
    const target = await findUserById(id);
    if (!target) {
      return sendError(res, { statusCode: 404, message: 'User not found.' });
    }
    if (target.role === 'admin') {
      return sendError(res, { statusCode: 400, message: 'Cannot change an admin role to seller.' });
    }

    const updated = await updateUserByAdmin(id, {
      role: 'seller',
      sellerStatus: 'approved',
    });

    return sendSuccess(res, {
      message: 'User promoted to approved seller.',
      data: { user: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminSuspendSeller(req, res, next) {
  try {
    const { id } = req.params;
    const target = await findUserById(id);
    if (!target) {
      return sendError(res, { statusCode: 404, message: 'Seller not found.' });
    }

    const updated = await updateUserByAdmin(id, {
      sellerStatus: 'rejected',
    });

    return sendSuccess(res, {
      message: 'Seller has been suspended.',
      data: { user: updated },
    });
  } catch (error) {
    return next(error);
  }
}
