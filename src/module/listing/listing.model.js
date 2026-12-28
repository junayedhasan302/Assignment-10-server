import { getDB } from '../../config/db.js';
import { escapeRegex, toObjectId } from '../../utils/query.js';

const SORT_MAP = {
  price_asc: { price: 1, createdAt: -1 },
  price_desc: { price: -1, createdAt: -1 },
  newest: { createdAt: -1 },
  popular: { views: -1, createdAt: -1 },
};

export async function queryListings({
  search = '',
  categoryId = '',
  minPrice = '',
  maxPrice = '',
  condition = '',
  location = '',
  featured = '',
  status = 'approved',
  sellerId = '',
  sort = 'newest',
  skip = 0,
  limit = 12,
}) {
  const db = getDB();
  const filter = {};

  if (status && status !== 'all') {
    filter.status = status;
  }
  if (sellerId) {
    filter.sellerId = sellerId;
  }
  if (categoryId) {
    filter.categoryId = String(categoryId);
  }
  if (condition) {
    filter.condition = String(condition).toLowerCase();
  }
  if (featured === 'true') {
    filter.isFeatured = true;
  }
  if (location) {
    filter.location = new RegExp(escapeRegex(location.trim()), 'i');
  }

  const min = Number(minPrice);
  const max = Number(maxPrice);
  if ((minPrice !== '' && !Number.isNaN(min)) || (maxPrice !== '' && !Number.isNaN(max))) {
    filter.price = {};
    if (minPrice !== '' && !Number.isNaN(min)) filter.price.$gte = min;
    if (maxPrice !== '' && !Number.isNaN(max)) filter.price.$lte = max;
  }

  if (search && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ title: regex }, { description: regex }, { location: regex }];
  }

  const sortOrder = SORT_MAP[sort] || SORT_MAP.newest;
  const col = db.collection('listings');

  const [items, total] = await Promise.all([
    col.find(filter).sort(sortOrder).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return { items, total };
}

export async function findListingById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('listings').findOne({ _id: oid });
}

export async function incrementListingViews(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return;
  await db.collection('listings').updateOne({ _id: oid }, { $inc: { views: 1 } });
}

export async function createListing(data) {
  const db = getDB();
  const now = new Date();
  const doc = {
    ...data,
    status: 'pending',
    isFeatured: false,
    views: 0,
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection('listings').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function updateListingById(id, updates) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('listings').findOneAndUpdate(
    { _id: oid },
    { $set: { ...updates, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
}

export async function countOrdersForListing(listingId, activeOnly = false) {
  const db = getDB();
  const filter = { listingId: String(listingId) };
  if (activeOnly) {
    filter.status = { $in: ['confirmed', 'shipped'] };
  }
  return db.collection('orders').countDocuments(filter);
}

export async function deleteListingById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return false;
  const result = await db.collection('listings').deleteOne({ _id: oid });
  return result.deletedCount > 0;
}
