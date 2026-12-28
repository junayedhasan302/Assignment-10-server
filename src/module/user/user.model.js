import { getDB } from '../../config/db.js';
import { buildUserIdFilter, escapeRegex, toObjectId } from '../../utils/query.js';

const PUBLIC_USER_PROJECTION = {
  password: 0,
};

export async function findUserById(userId) {
  const db = getDB();
  return db.collection('users').findOne(buildUserIdFilter(userId), {
    projection: PUBLIC_USER_PROJECTION,
  });
}

export async function updateUserProfile(userId, updates) {
  const db = getDB();
  const result = await db.collection('users').findOneAndUpdate(
    buildUserIdFilter(userId),
    { $set: { ...updates, updatedAt: new Date() } },
    { returnDocument: 'after', projection: PUBLIC_USER_PROJECTION }
  );
  return result;
}

export async function toggleUserWishlist(userId, listingId) {
  const db = getDB();
  const user = await findUserById(userId);
  if (!user) return null;

  const currentWishlist = Array.isArray(user.wishlist) ? user.wishlist : [];
  const exists = currentWishlist.includes(listingId);

  const updateOp = exists
    ? { $pull: { wishlist: listingId }, $set: { updatedAt: new Date() } }
    : { $addToSet: { wishlist: listingId }, $set: { updatedAt: new Date() } };

  const updated = await db.collection('users').findOneAndUpdate(
    buildUserIdFilter(userId),
    updateOp,
    { returnDocument: 'after', projection: PUBLIC_USER_PROJECTION }
  );

  return {
    added: !exists,
    wishlist: updated?.wishlist || [],
  };
}

export async function getUserWishlistListings(userId) {
  const db = getDB();
  const user = await findUserById(userId);
  const wishlistIds = Array.isArray(user?.wishlist) ? user.wishlist : [];
  if (wishlistIds.length === 0) return [];

  const objectIds = wishlistIds.map(toObjectId).filter(Boolean);
  if (objectIds.length === 0) return [];

  return db
    .collection('listings')
    .find({ _id: { $in: objectIds }, status: 'approved' })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function listUsers({ search = '', role = '', sellerStatus = '', isBanned = '', skip = 0, limit = 20 }) {
  const db = getDB();
  const filter = {};

  if (search) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: regex }, { email: regex }, { businessName: regex }];
  }
  if (role) {
    filter.role = role;
  }
  if (sellerStatus) {
    filter.sellerStatus = sellerStatus;
  }
  if (isBanned === 'true' || isBanned === 'false') {
    filter.isBanned = isBanned === 'true';
  }

  const col = db.collection('users');
  const [items, total] = await Promise.all([
    col.find(filter, { projection: PUBLIC_USER_PROJECTION }).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);

  return { items, total };
}

export async function updateUserByAdmin(userId, updates) {
  const db = getDB();
  return db.collection('users').findOneAndUpdate(
    buildUserIdFilter(userId),
    { $set: { ...updates, updatedAt: new Date() } },
    { returnDocument: 'after', projection: PUBLIC_USER_PROJECTION }
  );
}
