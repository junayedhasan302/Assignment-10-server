import { ObjectId } from 'mongodb';
import { getAuth, isGoogleAuthEnabled } from '../../config/auth.js';
import { getDB } from '../../config/db.js';
import { sendError, sendSuccess } from '../../utils/response.js';

/**
 * Registers a new user as a pending seller through Better Auth, then updates
 * role='seller' and sellerStatus='pending' and creates a sellerApplication.
 */
export async function registerSeller(req, res, next) {
  try {
    const {
      name,
      email,
      password,
      businessName,
      businessDescription = '',
      nidOrDocument = '',
      phone = '',
      address = '',
    } = req.body || {};

    if (!name || !email || !password || !businessName) {
      return sendError(res, {
        statusCode: 400,
        message: 'Name, email, password, and businessName are required.',
      });
    }

    if (typeof password !== 'string' || password.length < 6) {
      return sendError(res, {
        statusCode: 400,
        message: 'Password must be at least 6 characters long.',
      });
    }

    const auth = getAuth();
    const db = getDB();
    if (!auth || !db) {
      return sendError(res, {
        statusCode: 503,
        message: 'Authentication service is unavailable.',
      });
    }

    const signUpResult = await auth.api.signUpEmail({
      body: {
        name: String(name).trim(),
        email: String(email).trim().toLowerCase(),
        password,
        businessName: String(businessName).trim(),
        businessDescription: String(businessDescription).trim(),
        phone: String(phone).trim(),
        address: String(address).trim(),
      },
    });

    if (!signUpResult?.user) {
      return sendError(res, {
        statusCode: 400,
        message: 'Unable to register seller account.',
      });
    }

    const userId = signUpResult.user.id;
    const now = new Date();
    const userFilter = ObjectId.isValid(userId)
      ? { $or: [{ _id: new ObjectId(userId) }, { id: userId }] }
      : { $or: [{ _id: userId }, { id: userId }] };

    await db.collection('users').updateOne(userFilter, {
      $set: {
        role: 'seller',
        sellerStatus: 'pending',
        businessName: String(businessName).trim(),
        businessDescription: String(businessDescription).trim(),
        phone: String(phone).trim(),
        address: String(address).trim(),
        updatedAt: now,
      },
    });

    await db.collection('sellerApplications').insertOne({
      userId,
      businessName: String(businessName).trim(),
      businessDescription: String(businessDescription).trim(),
      nidOrDocument: String(nidOrDocument).trim(),
      status: 'pending',
      reviewedBy: null,
      reviewedAt: null,
      createdAt: now,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Seller account registered and pending admin approval.',
      data: {
        user: {
          ...signUpResult.user,
          role: 'seller',
          sellerStatus: 'pending',
          businessName: String(businessName).trim(),
          businessDescription: String(businessDescription).trim(),
        },
        token: signUpResult.token || null,
      },
    });
  } catch (error) {
    if (error?.statusCode === 422 || error?.status === 'UNPROCESSABLE_ENTITY' || error?.body?.code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') {
      return sendError(res, {
        statusCode: 409,
        message: 'An account with this email already exists.',
      });
    }
    return next(error);
  }
}

/**
 * Returns the live authenticated user profile from MongoDB.
 */
export async function getCurrentUser(req, res) {
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Authenticated user retrieved.',
    data: { user: req.user },
  });
}

export async function getAuthProviders(req, res) {
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Authentication providers retrieved.',
    data: {
      emailAndPassword: true,
      google: isGoogleAuthEnabled(),
    },
  });
}
