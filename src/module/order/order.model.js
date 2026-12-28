import { getDB } from '../../config/db.js';
import { escapeRegex, toObjectId } from '../../utils/query.js';

export async function createOrder({ buyerId, sellerId, listingId, listingTitle, amount, shippingAddress }) {
  const db = getDB();
  const now = new Date();
  const doc = {
    buyerId,
    sellerId,
    listingId,
    listingTitle,
    amount,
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
  const [items, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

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
