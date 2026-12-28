import { getDB } from '../../config/db.js';
import { buildUserIdFilter } from '../../utils/query.js';
import { sendSuccess } from '../../utils/response.js';

export async function getUserDashboardAnalytics(req, res, next) {
  try {
    const db = getDB();
    const userId = req.user.id;

    const [orderStats, userDoc, recentOrders, recentReviews] = await Promise.all([
      db
        .collection('orders')
        .aggregate([
          { $match: { buyerId: userId } },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              totalSpent: {
                $sum: {
                  $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0],
                },
              },
            },
          },
          { $project: { _id: 0, totalOrders: 1, totalSpent: 1 } },
        ])
        .toArray(),
      db.collection('users').findOne(buildUserIdFilter(userId), { projection: { wishlist: 1 } }),
      db.collection('orders').find({ buyerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
      db.collection('reviews').find({ reviewerId: userId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const summary = orderStats[0] || { totalOrders: 0, totalSpent: 0 };

    return sendSuccess(res, {
      message: 'User analytics retrieved.',
      data: {
        totalOrders: summary.totalOrders,
        totalSpent: summary.totalSpent,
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

    const [listingStats, orderStats, monthlyRevenue, recentOrders] = await Promise.all([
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
        .aggregate([
          { $match: { sellerId } },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              pendingShipments: {
                $sum: { $cond: [{ $eq: ['$status', 'confirmed'] }, 1, 0] },
              },
              totalRevenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] },
              },
            },
          },
          { $project: { _id: 0, totalOrders: 1, pendingShipments: 1, totalRevenue: 1 } },
        ])
        .toArray(),
      db
        .collection('orders')
        .aggregate([
          { $match: { sellerId, paymentStatus: 'paid' } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
              revenue: { $sum: '$amount' },
              orders: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, month: '$_id', revenue: 1, orders: 1 } },
        ])
        .toArray(),
      db.collection('orders').find({ sellerId }).sort({ createdAt: -1 }).limit(5).toArray(),
    ]);

    const statusMap = listingStats.reduce((acc, item) => {
      acc[item.status] = item.count;
      return acc;
    }, {});

    const totalListings = listingStats.reduce((sum, item) => sum + item.count, 0);
    const ordersSummary = orderStats[0] || { totalOrders: 0, pendingShipments: 0, totalRevenue: 0 };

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
        totalOrders: ordersSummary.totalOrders,
        pendingShipments: ordersSummary.pendingShipments,
        totalRevenue: ordersSummary.totalRevenue,
        monthlyRevenue,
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
      orderSummary,
      popularCategories,
      monthlyOrderTrends,
      monthlyListingTrends,
      sellerApprovalTrends,
    ] = await Promise.all([
      db.collection('users').countDocuments({}),
      db.collection('users').countDocuments({ role: 'seller' }),
      db.collection('sellerApplications').countDocuments({ status: 'pending' }),
      db.collection('listings').countDocuments({}),
      db
        .collection('orders')
        .aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              totalRevenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] },
              },
            },
          },
          { $project: { _id: 0, totalOrders: 1, totalRevenue: 1 } },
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
        .collection('orders')
        .aggregate([
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
              orders: { $sum: 1 },
              revenue: {
                $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$amount', 0] },
              },
            },
          },
          { $sort: { _id: 1 } },
          { $project: { _id: 0, month: '$_id', orders: 1, revenue: 1 } },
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

    const ordersMeta = orderSummary[0] || { totalOrders: 0, totalRevenue: 0 };

    return sendSuccess(res, {
      message: 'Admin analytics retrieved.',
      data: {
        totalUsers,
        totalSellers,
        pendingSellerApplications,
        totalListings,
        totalOrders: ordersMeta.totalOrders,
        totalRevenue: ordersMeta.totalRevenue,
        popularCategories,
        monthlyOrderTrends,
        monthlyListingTrends,
        sellerApprovalTrends,
      },
    });
  } catch (error) {
    return next(error);
  }
}
