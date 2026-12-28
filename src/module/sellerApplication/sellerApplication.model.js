import { getDB } from '../../config/db.js';
import { buildUserIdFilter, toObjectId } from '../../utils/query.js';

export async function createSellerApplication({ userId, businessName, businessDescription, nidOrDocument }) {
  const db = getDB();
  const doc = {
    userId,
    businessName,
    businessDescription,
    nidOrDocument,
    status: 'pending',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: new Date(),
  };
  const result = await db.collection('sellerApplications').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function findPendingApplicationByUser(userId) {
  const db = getDB();
  return db.collection('sellerApplications').findOne({ userId, status: 'pending' });
}

export async function findApplicationsByUser(userId) {
  const db = getDB();
  return db.collection('sellerApplications').find({ userId }).sort({ createdAt: -1 }).toArray();
}

export async function listSellerApplications({ status = '', skip = 0, limit = 20 }) {
  const db = getDB();
  const filter = {};
  if (status) {
    filter.status = status;
  }

  const col = db.collection('sellerApplications');
  const [items, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return { items, total };
}

export async function reviewSellerApplicationById(applicationId, { status, reviewedBy }) {
  const db = getDB();
  const oid = toObjectId(applicationId);
  if (!oid) return null;

  const updated = await db.collection('sellerApplications').findOneAndUpdate(
    { _id: oid },
    {
      $set: {
        status,
        reviewedBy,
        reviewedAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) return null;

  const userUpdate =
    status === 'approved'
      ? {
          role: 'seller',
          sellerStatus: 'approved',
          businessName: updated.businessName,
          businessDescription: updated.businessDescription,
          updatedAt: new Date(),
        }
      : {
          sellerStatus: 'rejected',
          updatedAt: new Date(),
        };

  await db.collection('users').updateOne(buildUserIdFilter(updated.userId), { $set: userUpdate });
  return updated;
}
