import { getDB } from '../../config/db.js';
import { toObjectId } from '../../utils/query.js';

export async function listCategories({ includeInactive = false } = {}) {
  const db = getDB();
  const filter = includeInactive ? {} : { isActive: true };
  return db.collection('categories').find(filter).sort({ name: 1 }).toArray();
}

export async function findCategoryById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('categories').findOne({ _id: oid });
}

export async function createCategory({ name, description = '', image = '', isActive = true }) {
  const db = getDB();
  const doc = {
    name: name.trim(),
    description: String(description).trim(),
    image: String(image).trim(),
    isActive: Boolean(isActive),
    createdAt: new Date(),
  };
  const result = await db.collection('categories').insertOne(doc);
  return { _id: result.insertedId, ...doc };
}

export async function updateCategoryById(id, updates) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  return db.collection('categories').findOneAndUpdate(
    { _id: oid },
    { $set: updates },
    { returnDocument: 'after' }
  );
}

export async function countListingsInCategory(categoryId) {
  const db = getDB();
  return db.collection('listings').countDocuments({ categoryId: String(categoryId) });
}

export async function deleteCategoryById(id) {
  const db = getDB();
  const oid = toObjectId(id);
  if (!oid) return null;
  const result = await db.collection('categories').deleteOne({ _id: oid });
  return result.deletedCount > 0;
}
