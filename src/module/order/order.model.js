import { getDB } from '../../config/db.js';
import { escapeRegex, toObjectId } from '../../utils/query.js';

function normalizeCurrency(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === 'unknown') return null;
  return trimmed;
}

const PAYMENT_STATUS_PRIORITY = {
  paid: 3,
  refunded: 2,
};

export function pickPaymentCurrency(payments = []) {
  if (!Array.isArray(payments) || payments.length === 0) return null;

  const candidates = payments
    .map((p) => ({
      currency: normalizeCurrency(p?.currency) || normalizeCurrency(p?.gatewayResponse?.currency),
      priority: PAYMENT_STATUS_PRIORITY[p?.status] || 1,
      createdAt: p?.createdAt ? new Date(p.createdAt).getTime() : 0,
    }))
    .filter((c) => Boolean(c.currency));

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.createdAt - a.createdAt;
  });

  return candidates[0].currency;
}

/**
 * Enriches orders with a resolved `currency` field without mutating stored DB documents.
 * Priority: explicit order.currency > paid/refunded/latest matching payment currency > null.
 * Uses a single batched query (no N+1).
 */
export async function enrichOrdersWithCurrency(orders = []) {
  if (!Array.isArray(orders) || orders.length === 0) return orders;

  const missingIds = [];
  for (const order of orders) {
    if (!order) continue;
    const explicit = normalizeCurrency(order.currency);
    if (!explicit && order._id) {
      missingIds.push(order._id.toString());
    }
  }

  const paymentMap = new Map();
  if (missingIds.length > 0) {
    const db = getDB();
    const payments = await db
      .collection('payments')
      .find(
        { orderId: { $in: [...new Set(missingIds)] } },
        {
          projection: {
            orderId: 1,
            currency: 1,
            status: 1,
            createdAt: 1,
            'gatewayResponse.currency': 1,
          },
        }
      )
      .toArray();

    for (const p of payments) {
      const key = String(p.orderId);
      if (!paymentMap.has(key)) paymentMap.set(key, []);
      paymentMap.get(key).push(p);
    }
  }

  return orders.map((order) => {
    if (!order) return order;
    const explicit = normalizeCurrency(order.currency);
    if (explicit) {
      return { ...order, currency: explicit };
    }
    const orderKey = order._id ? order._id.toString() : '';
    const fallback = orderKey ? pickPaymentCurrency(paymentMap.get(orderKey)) : null;
    return { ...order, currency: fallback };
  });
}

export async function enrichOrderWithCurrency(order) {
  if (!order) return order;
  const [enriched] = await enrichOrdersWithCurrency([order]);
  return enriched;
}

/**
 * MongoDB aggregation stages that attach `resolvedCurrency` to each order document
 * without mutating stored records.
 * Priority: explicit order.currency > paid > refunded > latest payment currency > 'unknown'.
 */
export function buildOrderCurrencyAggregationStages() {
  return [
    {
      $addFields: {
        _orderIdStr: { $toString: '$_id' },
      },
    },
    {
      $lookup: {
        from: 'payments',
        let: { oid: '$_orderIdStr' },
        pipeline: [
          { $match: { $expr: { $eq: ['$orderId', '$$oid'] } } },
          {
            $addFields: {
              _priority: {
                $switch: {
                  branches: [
                    { case: { $eq: ['$status', 'paid'] }, then: 3 },
                    { case: { $eq: ['$status', 'refunded'] }, then: 2 },
                  ],
                  default: 1,
                },
              },
              _rawCurrency: {
                $ifNull: ['$currency', '$gatewayResponse.currency'],
              },
            },
          },
          { $match: { _rawCurrency: { $type: 'string', $ne: '' } } },
          { $sort: { _priority: -1, createdAt: -1 } },
          { $limit: 1 },
          {
            $project: {
              _id: 0,
              currency: { $toLower: { $trim: { input: '$_rawCurrency' } } },
            },
          },
        ],
        as: '_paymentCurrencyMatch',
      },
    },
    {
      $addFields: {
        _explicitCurrency: {
          $cond: [
            { $eq: [{ $type: '$currency' }, 'string'] },
            { $toLower: { $trim: { input: '$currency' } } },
            '',
          ],
        },
        _fallbackCurrency: {
          $ifNull: [{ $arrayElemAt: ['$_paymentCurrencyMatch.currency', 0] }, 'unknown'],
        },
      },
    },
    {
      $addFields: {
        resolvedCurrency: {
          $cond: [
            {
              $and: [
                { $ne: ['$_explicitCurrency', ''] },
                { $ne: ['$_explicitCurrency', 'unknown'] },
              ],
            },
            '$_explicitCurrency',
            {
              $cond: [
                { $ne: ['$_fallbackCurrency', ''] },
                '$_fallbackCurrency',
                'unknown',
              ],
            },
          ],
        },
      },
    },
    {
      $unset: ['_orderIdStr', '_paymentCurrencyMatch', '_explicitCurrency', '_fallbackCurrency'],
    },
  ];
}

export async function createOrder({ buyerId, sellerId, listingId, listingTitle, amount, currency = 'bdt', shippingAddress }) {
  const db = getDB();
  const now = new Date();
  const doc = {
    buyerId,
    sellerId,
    listingId,
    listingTitle,
    amount,
    currency: normalizeCurrency(currency) || 'bdt',
    status: 'pending',
    paymentStatus: 'unpaid',
    shippingAddress,
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection('orders').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function findOrderById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('orders').findOne({ _id: oid });
}

export async function listOrders({
  buyerId = '',
  sellerId = '',
  status = '',
  search = '',
  startDate = '',
  endDate = '',
  skip = 0,
  limit = 20,
}) {
  const db = getDB();
  const filter = {};
  if (buyerId) filter.buyerId = buyerId;
  if (sellerId) filter.sellerId = sellerId;
  if (status) filter.status = status;

  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }

  if (search && search.trim()) {
    const trimmed = search.trim();
    const oid = toObjectId(trimmed);
    const regex = new RegExp(escapeRegex(trimmed), 'i');
    filter.$or = [{ listingTitle: regex }, { buyerId: trimmed }, { sellerId: trimmed }];
    if (oid) filter.$or.push({ _id: oid });
  }

  const col = db.collection('orders');
  const [rawItems, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  const items = await enrichOrdersWithCurrency(rawItems);
  return { items, total };
}

export async function updateOrderById(id, updates) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('orders').findOneAndUpdate(
    { _id: oid },
    { $set: { ...updates, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
}
