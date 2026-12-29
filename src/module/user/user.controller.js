import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination, toObjectId } from '../../utils/query.js';
import { validateAvatarInput } from '../../utils/validate.js';
import { buildOrderCurrencyAggregationStages } from '../order/order.model.js';
import { createNotification } from '../notification/notification.model.js';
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
    if (!user.profileImage && user.image) {
      user.profileImage = user.image;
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
    if (typeof profileImage === 'string') {
      if (profileImage.trim() === '') {
        allowed.profileImage = '';
      } else {
        const avatarCheck = validateAvatarInput(profileImage);
        if (!avatarCheck.valid) {
          return sendError(res, { statusCode: 400, message: avatarCheck.error });
        }
        allowed.profileImage = avatarCheck.value;
      }
    }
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

export async function uploadMyAvatar(req, res, next) {
  try {
    const rawImageUrl = req.body?.imageUrl;
    const rawImageData = req.body?.imageData;
    const rawInput = rawImageUrl ?? rawImageData ?? '';

    const check = validateAvatarInput(rawInput);
    if (!check.valid) {
      return sendError(res, { statusCode: 400, message: check.error });
    }

    let finalProfileImage = check.value;
    let uploadProvider = 'url';

    if (check.value.startsWith('data:image/')) {
      const imgbbKey = process.env.IMGBB_API_KEY;
      if (imgbbKey && !imgbbKey.includes('replace_with')) {
        const base64Payload = check.value.split(',')[1];
        const formBody = new URLSearchParams();
        formBody.set('key', imgbbKey);
        formBody.set('image', base64Payload);

        const imgbbRes = await fetch('https://api.imgbb.com/1/upload', {
          method: 'POST',
          body: formBody,
        });
        const imgbbJson = await imgbbRes.json().catch(() => null);

        if (!imgbbRes.ok || !imgbbJson?.success || !imgbbJson?.data?.url) {
          return sendError(res, {
            statusCode: 502,
            message: imgbbJson?.error?.message || 'ImgBB image upload failed.',
          });
        }

        finalProfileImage = imgbbJson.data.display_url || imgbbJson.data.url;
        uploadProvider = 'imgbb';
      } else {
        uploadProvider = 'local_fallback';
      }
    }

    const updated = await updateUserProfile(req.user.id, { profileImage: finalProfileImage });
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Profile image updated successfully.',
      data: {
        profileImage: updated?.profileImage || finalProfileImage,
        uploadProvider,
        user: updated,
      },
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

export async function adminToggleVerifyUser(req, res, next) {
  try {
    const { id } = req.params;
    const target = await findUserById(id);
    if (!target) {
      return sendError(res, { statusCode: 404, message: 'User not found.' });
    }

    const nextVerified = typeof req.body?.isVerified === 'boolean' ? req.body.isVerified : !target.isVerified;
    const updated = await updateUserByAdmin(id, { isVerified: nextVerified });

    await createNotification({
      userId: id,
      type: 'account_verification',
      title: nextVerified ? 'Account Verified' : 'Account Verification Removed',
      message: nextVerified
        ? 'An administrator has verified your kena-becha account.'
        : 'An administrator has removed verification from your kena-becha account.',
      link: target.role === 'seller' ? '/dashboard/seller?tab=profile' : '/dashboard/user?tab=profile',
    });

    return sendSuccess(res, {
      message: nextVerified ? 'User account verified.' : 'User verification removed.',
      data: { user: updated },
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

export async function getPublicSellerProfile(req, res, next) {
  try {
    const seller = await findUserById(req.params.id);
    if (!seller || seller.role !== 'seller') {
      return sendError(res, { statusCode: 404, message: 'Seller not found.' });
    }

    const db = getDB();
    const sellerId = seller._id ? seller._id.toString() : seller.id;
    const [listingCount, ratingAgg] = await Promise.all([
      db.collection('listings').countDocuments({ sellerId, status: 'approved' }),
      db
        .collection('reviews')
        .aggregate([
          { $match: { sellerId } },
          {
            $group: {
              _id: null,
              averageRating: { $avg: '$rating' },
              reviewCount: { $sum: 1 },
            },
          },
        ])
        .toArray(),
    ]);

    const stats = ratingAgg[0] || { averageRating: 0, reviewCount: 0 };

    return sendSuccess(res, {
      message: 'Public seller profile retrieved.',
      data: {
        seller: {
          id: sellerId,
          name: seller.name,
          businessName: seller.businessName || seller.name,
          businessDescription: seller.businessDescription || '',
          sellerStatus: seller.sellerStatus,
          profileImage: seller.profileImage || '',
          approvedListingsCount: listingCount,
          averageRating: Number((stats.averageRating || 0).toFixed(1)),
          reviewCount: stats.reviewCount || 0,
        },
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminGetSellerStats(req, res, next) {
  try {
    const db = getDB();
    const [sellers, listingCounts, sellerOrderAgg, sellerRevenueAgg] = await Promise.all([
      db
        .collection('users')
        .find({ role: 'seller' }, { projection: { password: 0 } })
        .sort({ createdAt: -1 })
        .toArray(),
      db
        .collection('listings')
        .aggregate([{ $group: { _id: '$sellerId', count: { $sum: 1 } } }])
        .toArray(),
      db
        .collection('orders')
        .aggregate([
          { $group: { _id: '$sellerId', orders: { $sum: 1 } } },
        ])
        .toArray(),
      db
        .collection('orders')
        .aggregate([
          { $match: { paymentStatus: 'paid' } },
          ...buildOrderCurrencyAggregationStages(),
          {
            $group: {
              _id: { sellerId: '$sellerId', currency: '$resolvedCurrency' },
              revenue: { $sum: '$amount' },
            },
          },
          { $sort: { '_id.currency': 1 } },
          {
            $group: {
              _id: '$_id.sellerId',
              entries: { $push: { currency: '$_id.currency', revenue: '$revenue' } },
            },
          },
        ])
        .toArray(),
    ]);

    const listingMap = Object.fromEntries(listingCounts.map((l) => [l._id, l.count]));
    const orderCountMap = Object.fromEntries(sellerOrderAgg.map((o) => [o._id, o.orders]));
    const revenueMap = Object.fromEntries(
      sellerRevenueAgg.map((r) => [
        r._id,
        Object.fromEntries(r.entries.map((e) => [e.currency, e.revenue])),
      ])
    );

    const enriched = sellers.map((s) => {
      const sid = s._id ? s._id.toString() : s.id;
      const revenueByCurrency = revenueMap[sid] || {};
      const currencies = Object.keys(revenueByCurrency);
      const totalRevenue =
        currencies.length === 1 && currencies[0] !== 'unknown'
          ? revenueByCurrency[currencies[0]]
          : currencies.length === 0
            ? 0
            : null;
      return {
        ...s,
        totalListings: listingMap[sid] || 0,
        totalOrders: orderCountMap[sid] || 0,
        totalRevenue,
        totalRevenueCurrency: currencies.length === 1 ? currencies[0] : currencies.length > 1 ? 'mixed' : null,
        totalRevenueByCurrency: revenueByCurrency,
      };
    });

    return sendSuccess(res, {
      message: 'Seller statistics retrieved.',
      data: { sellers: enriched },
    });
  } catch (error) {
    return next(error);
  }
}
