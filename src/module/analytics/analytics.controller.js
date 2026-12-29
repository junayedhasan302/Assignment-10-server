import { getDB } from '../../config/db.js';
import { buildUserIdFilter } from '../../utils/query.js';
import { sendSuccess } from '../../utils/response.js';
import { buildOrderCurrencyAggregationStages, enrichOrdersWithCurrency } from '../order/order.model.js';

function formatCurrencySummary(groupedRows = []) {
  const totalsByCurrency = {};
  for (const row of groupedRows) {
    if (!row?.currency) continue;
    totalsByCurrency[row.currency] = Number(row.amount || 0);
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

export async function getUserDashboardAnalytics(req, res, next) {
  try {
    const db = getDB();
    const userId = req.user.id;
    const ordersCol = db.collection('orders');

    const [spentByCurrencyRows, totalOrders, userDoc, rawRecentOrders, recentReviews] = await Promise.all([
      ordersCol
        .aggregate([
          { $match: { buyerId: userId, paymentStatus: 'paid' } },
          ...buildOrderCurrencyAggregationStages(),
          {
            $group: {
              _id: '$resolvedCurrency',
              amount: { $sum: '$amount' },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, currency: '$_id', amount: 1 } },
        ])
        .toArray(),
      ordersCol.countDocuments({ buyerId: userId }),
      db.collection('users').findOne(buildUserIdFilter(userId), { projection: { wishlist: 1 } }),
      ordersCol.find({ buyerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('reviews').find({ reviewerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const recentOrders = await enrichOrdersWithCurrency(rawRecentOrders);
    const spentSummary = formatCurrencySummary(spentByCurrencyRows);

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
    const ordersCol = db.collection('orders');

    const [listingStats, orderCountsRows, revenueByCurrencyRows, monthlyRevenueByCurrency, rawRecentOrders] =
      await Promise.all([
        db
          .collection('listings')
          .aggregate([
            { $match: { sellerId } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $project: { _id: 0, status: '$_id', count: 1 } },
          ])
          .toArray(),
        ordersCol
          .aggregate([
            { $match: { sellerId } },
            {
              $group: {
                _id: null,
                totalOrders: { $sum: 1 },
                pendingShipments: {
                  $sum: { $cond: [{ $eq: ['$status', 'confirmed'] }, 1, 0] },
                },
              },
            },
            { $project: { _id: 0, totalOrders: 1, pendingShipments: 1 } },
          ])
          .toArray(),
        ordersCol
          .aggregate([
            { $match: { sellerId, paymentStatus: 'paid' } },
            ...buildOrderCurrencyAggregationStages(),
            {
              $group: {
                _id: '$resolvedCurrency',
                amount: { $sum: '$amount' },
              },
            },
            { $sort: { _id: 1 } },
            { $project: { _id: 0, currency: '$_id', amount: 1 } },
          ])
          .toArray(),
        ordersCol
          .aggregate([
            { $match: { sellerId, paymentStatus: 'paid' } },
            ...buildOrderCurrencyAggregationStages(),
            {
              $group: {
                _id: {
                  month: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
                  currency: '$resolvedCurrency',
                },
                revenue: { $sum: '$amount' },
                orders: { $sum: 1 },
              },
            },
            { $sort: { '_id.month': 1, '_id.currency': 1 } },
            {
              $project: {
                _id: 0,
                month: '$_id.month',
                currency: '$_id.currency',
                revenue: 1,
                orders: 1,
              },
            },
          ])
          .toArray(),
        ordersCol.find({ sellerId }).sort({ createdAt: -1 }).limit(5).toArray(),
      ]);

    const recentOrders = await enrichOrdersWithCurrency(rawRecentOrders);

    const statusMap = listingStats.reduce((acc, item) => {
      acc[item.status] = item.count;
      return acc;
    }, {});

    const totalListings = listingStats.reduce((sum, item) => sum + item.count, 0);
    const orderCounts = orderCountsRows[0] || { totalOrders: 0, pendingShipments: 0 };
    const revenueSummary = formatCurrencySummary(revenueByCurrencyRows);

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
        totalOrders: orderCounts.totalOrders,
        pendingShipments: orderCounts.pendingShipments,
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
    const ordersCol = db.collection('orders');

    const [
      totalUsers,
      totalSellers,
      pendingSellerApplications,
      totalListings,
      totalOrders,
      revenueByCurrencyRows,
      monthlyOrderTrendsByCurrency,
      popularCategories,
      monthlyListingTrends,
      sellerApprovalTrends,
    ] = await Promise.all([
      db.collection('users').countDocuments({}),
      db.collection('users').countDocuments({ role: 'seller' }),
      db.collection('sellerApplications').countDocuments({ status: 'pending' }),
      db.collection('listings').countDocuments({}),
      ordersCol.countDocuments({}),
      ordersCol
        .aggregate([
          { $match: { paymentStatus: 'paid' } },
          ...buildOrderCurrencyAggregationStages(),
          {
            $group: {
              _id: '$resolvedCurrency',
              amount: { $sum: '$amount' },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, currency: '$_id', amount: 1 } },
        ])
        .toArray(),
      ordersCol
        .aggregate([
          ...buildOrderCurrencyAggregationStages(),
          {
            $group: {
              _id: {
                month: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
                currency: '$resolvedCurrency',
              },
              orders: { $sum: 1 },
              revenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] },
              },
            },
          },
          { $sort: { '_id.month': 1, '_id.currency': 1 } },
          {
            $project: {
              _id: 0,
              month: '$_id.month',
              currency: '$_id.currency',
              orders: 1,
              revenue: 1,
            },
          },
        ])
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

    const revenueSummary = formatCurrencySummary(revenueByCurrencyRows);

    return sendSuccess(res, {
      message: 'Admin analytics retrieved.',
      data: {
        totalUsers,
        totalSellers,
        pendingSellerApplications,
        totalListings,
        totalOrders,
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
