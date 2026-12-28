import { getDB } from '../../config/db.js';
import { toObjectId } from '../../utils/query.js';

export async function createReview({ orderId, reviewerId, reviewerName, sellerId, listingId, rating, comment }) {
  const db = getDB();
  const doc = {
    orderId,
    reviewerId,
    reviewerName,
    sellerId,
    listingId,
    rating,
    comment,
    createdAt: new Date(),
  };
  const result = await db.collection('reviews').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function listReviews(filter = {}, skip = 0, limit = 20) {
  const db = getDB();
  const col = db.collection('reviews');
  const [items, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);
  return { items, total };
}

export async function deleteReviewById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return false;
  const result = await db.collection('reviews').deleteOne({ _id: oid });
  return result.deletedCount > 0;
}
