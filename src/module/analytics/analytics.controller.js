import { getDB } from '../../config/db.js';
import { buildUserIdFilter } from '../../utils/query.js';
import { sendSuccess } from '../../utils/response.js';
import { enrichOrdersWithCurrency } from '../order/order.model.js';

function currencyBucketKey(currency) {
  return currency ? String(currency).trim().toLowerCase() : 'unknown';
}

function summarizeTotalsByCurrency(orders = []) {
  const totalsByCurrency = {};
  for (const order of orders) {
    if (order.paymentStatus !== 'paid') continue;
    const key = currencyBucketKey(order.currency);
    totalsByCurrency[key] = (totalsByCurrency[key] || 0) + Number(order.amount || 0);
  }
  const currencies = Object.keys(totalsByCurrency);
  const singleCurrency = currencies.length === 1 && currencies[0] !== 'unknown' ? currencies[0] : null;
  const totalSingle = singleCurrency ? totalsByCurrency[singleCurrency] : currencies.length === 0 ? 0 : null;
  return {
    totalsByCurrency,
    currency: singleCurrency || (currencies.length > 1 ? 'mixed' : currencies[0] || null),
    totalSingle,
  };
}

function buildMonthlyTrendsByCurrency(orders = [], { paidOnly = false } = {}) {
  const map = new Map();
  for (const order of orders) {
    if (paidOnly && order.paymentStatus !== 'paid') continue;
    const createdAt = order.createdAt ? new Date(order.createdAt) : null;
    if (!createdAt || Number.isNaN(createdAt.getTime())) continue;
    const month = createdAt.toISOString().slice(0, 7);
    const currency = currencyBucketKey(order.currency);
    const key = `${month}::${currency}`;
    if (!map.has(key)) {
      map.set(key, { month, currency, orders: 0, revenue: 0 });
    }
    const bucket = map.get(key);
    bucket.orders += 1;
    if (order.paymentStatus === 'paid') {
      bucket.revenue += Number(order.amount || 0);
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.month !== b.month) return a.month.localeCompare(b.month);
    return a.currency.localeCompare(b.currency);
  });
}

export async function getUserDashboardAnalytics(req, res, next) {
  try {
    const db = getDB();
    const userId = req.user.id;

    const [rawPaidOrders, totalOrders, userDoc, rawRecentOrders, recentReviews] = await Promise.all([
      db
        .collection('orders')
        .find({ buyerId: userId, paymentStatus: 'paid' }, { projection: { amount: 1, currency: 1, paymentStatus: 1 } })
        .toArray(),
      db.collection('orders').countDocuments({ buyerId: userId }),
      db.collection('users').findOne(buildUserIdFilter(userId), { projection: { wishlist: 1 } }),
      db.collection('orders').find({ buyerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('reviews').find({ reviewerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const [paidOrders, recentOrders] = await Promise.all([
      enrichOrdersWithCurrency(rawPaidOrders),
      enrichOrdersWithCurrency(rawRecentOrders),
    ]);

    const spentSummary = summarizeTotalsByCurrency(paidOrders);

    return sendSuccess(res, {
      message: 'User analytics retrieved.',
      data: {
        totalOrders,
        totalSpent: spentSummary.totalSingle,
        totalSpentCurrency: spentSummary.currency,
        totalSpentByCurrency: spentSummary.totalsByCurrency,
        wishlistCount: Array.isArray(userDoc?.wishlist) ? userDoc.wishlist.length : 0,
        recentOrders,
        recentReviews,
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getSellerDashboardAnalytics(req, res, next) {
  try {
    const db = getDB();
    const sellerId = req.user.id;

    const [listingStats, allSellerOrders, rawRecentOrders] = await Promise.all([
      db
        .collection('listings')
        .aggregate([
          { $match: { sellerId } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ])
        .toArray(),
      db
        .collection('orders')
        .find(
          { sellerId },
          { projection: { amount: 1, currency: 1, status: 1, paymentStatus: 1, createdAt: 1 } }
        )
        .toArray(),
      db.collection('orders').find({ sellerId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const [enrichedOrders, recentOrders] = await Promise.all([
      enrichOrdersWithCurrency(allSellerOrders),
      enrichOrdersWithCurrency(rawRecentOrders),
    ]);

    const statusMap = listingStats.reduce((acc, item) => {
      acc[item.status] = item.count;
      return acc;
    }, {});

    const totalListings = listingStats.reduce((sum, item) => sum + item.count, 0);
    const totalOrders = enrichedOrders.length;
    const pendingShipments = enrichedOrders.filter((o) => o.status === 'confirmed').length;
    const revenueSummary = summarizeTotalsByCurrency(enrichedOrders);
    const monthlyRevenueByCurrency = buildMonthlyTrendsByCurrency(enrichedOrders, { paidOnly: true });

    return sendSuccess(res, {
      message: 'Seller analytics retrieved.',
      data: {
        totalListings,
        listingStatusDistribution: {
          approved: statusMap.approved || 0,
          pending: statusMap.pending || 0,
          rejected: statusMap.rejected || 0,
          removed: statusMap.removed || 0,
        },
        totalOrders,
        pendingShipments,
        totalRevenue: revenueSummary.totalSingle,
        totalRevenueCurrency: revenueSummary.currency,
        totalRevenueByCurrency: revenueSummary.totalsByCurrency,
        monthlyRevenue: monthlyRevenueByCurrency,
        monthlyRevenueByCurrency,
        recentOrders,
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getAdminDashboardAnalytics(req, res, next) {
  try {
    const db = getDB();

    const [
      totalUsers,
      totalSellers,
      pendingSellerApplications,
      totalListings,
      allOrders,
      popularCategories,
      monthlyListingTrends,
      sellerApprovalTrends,
    ] = await Promise.all([
      db.collection('users').countDocuments({}),
      db.collection('users').countDocuments({ role: 'seller' }),
      db.collection('sellerApplications').countDocuments({ status: 'pending' }),
      db.collection('listings').countDocuments({}),
      db
        .collection('orders')
        .find({}, { projection: { amount: 1, currency: 1, paymentStatus: 1, createdAt: 1 } })
        .toArray(),
      db
        .collection('listings')
        .aggregate([
          { $match: { status: 'approved' } },
          { $group: { _id: '$categoryId', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
          { $limit: 6 },
          {
            $addFields: {
              categoryObjId: {
                $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null },
              },
            },
          },
          {
            $lookup: {
              from: 'categories',
              localField: 'categoryObjId',
              foreignField: '_id',
              as: 'category',
            },
          },
          {
            $project: {
              _id: 0,
              categoryId: '$_id',
              name: { $ifNull: [{ $arrayElemAt: ['$category.name', 0] }, 'Uncategorized'] },
              count: 1,
            },
          },
        ])
        .toArray(),
      db
        .collection('listings')
        .aggregate([
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
              listings: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, month: '$_id', listings: 1 } },
        ])
        .toArray(),
      db
        .collection('sellerApplications')
        .aggregate([
          { $group: { _id: '$status', count: { $sum: 1 } } },
          { $project: { _id: 0, status: '$_id', count: 1 } },
        ])
        .toArray(),
    ]);

    const enrichedOrders = await enrichOrdersWithCurrency(allOrders);
    const revenueSummary = summarizeTotalsByCurrency(enrichedOrders);
    const monthlyOrderTrendsByCurrency = buildMonthlyTrendsByCurrency(enrichedOrders, { paidOnly: false });

    return sendSuccess(res, {
      message: 'Admin analytics retrieved.',
      data: {
        totalUsers,
        totalSellers,
        pendingSellerApplications,
        totalListings,
        totalOrders: enrichedOrders.length,
        totalRevenue: revenueSummary.totalSingle,
        totalRevenueCurrency: revenueSummary.currency,
        totalRevenueByCurrency: revenueSummary.totalsByCurrency,
        popularCategories,
        monthlyOrderTrends: monthlyOrderTrendsByCurrency,
        monthlyOrderTrendsByCurrency,
        monthlyListingTrends,
        sellerApprovalTrends,
      },
    });
  } catch (error) {
    return next(error);
  }
}
