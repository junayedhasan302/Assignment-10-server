import { getDB } from '../../config/db.js';
import { toObjectId } from '../../utils/query.js';

/**
 * Creates an in-app notification for a user without throwing if DB is unavailable.
 */
export async function createNotification({ userId, type, title, message, link = '' }) {
  const db = getDB();
  if (!db || !userId) return null;

  const doc = {
    userId: String(userId),
    type,
    title,
    message,
    link,
    isRead: false,
    createdAt: new Date(),
  };

  const result = await db.collection('notifications').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function listUserNotifications(userId, limit = 20) {
  const db = getDB();
  return db
    .collection('notifications')
    .find({ userId: String(userId) })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

export async function markNotificationRead(id, userId) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('notifications').findOneAndUpdate(
    { _id: oid, userId: String(userId) },
    { $set: { isRead: true } },
    { returnDocument: 'after' }
  );
}

export async function markAllNotificationsRead(userId) {
  const db = getDB();
  await db
    .collection('notifications')
    .updateMany({ userId: String(userId), isRead: false }, { $set: { isRead: true } });
}
