/**
 * Ensures required MongoDB indexes and unique constraints exist across all
 * 7 logical collections.
 */
export async function ensureIndexes(db) {
  if (!db) return;

  await Promise.all([
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('categories').createIndex({ name: 1 }, { unique: true }),
    db.collection('listings').createIndex({ status: 1, isFeatured: -1, createdAt: -1 }),
    db.collection('listings').createIndex({ categoryId: 1, status: 1 }),
    db.collection('listings').createIndex({ sellerId: 1, createdAt: -1 }),
    db.collection('listings').createIndex({ title: 'text', description: 'text' }),
    db.collection('orders').createIndex({ buyerId: 1, createdAt: -1 }),
    db.collection('orders').createIndex({ sellerId: 1, createdAt: -1 }),
    db.collection('orders').createIndex({ listingId: 1 }),
    db.collection('payments').createIndex({ transactionId: 1 }, { unique: true }),
    db.collection('payments').createIndex({ orderId: 1 }),
    db.collection('payments').createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
    db.collection('payments').createIndex({ 'gatewayResponse.paymentIntent': 1 }, { sparse: true }),
    db.collection('reviews').createIndex({ orderId: 1 }, { unique: true }),
    db.collection('reviews').createIndex({ sellerId: 1, createdAt: -1 }),
    db.collection('reviews').createIndex({ listingId: 1 }),
    db.collection('sellerApplications').createIndex({ userId: 1, createdAt: -1 }),
    db.collection('sellerApplications').createIndex({ status: 1 }),
    db.collection('notifications').createIndex({ userId: 1, createdAt: -1 }),
    db.collection('webhookEvents').createIndex({ eventId: 1 }, { unique: true }),
  ]);
}
