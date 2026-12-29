import { sendError, sendSuccess } from '../../utils/response.js';
import { parsePagination } from '../../utils/query.js';
import { createNotification } from '../notification/notification.model.js';
import {
  createSellerApplication,
  findApplicationsByUser,
  findPendingApplicationByUser,
  listSellerApplications,
  reviewSellerApplicationById,
} from './sellerApplication.model.js';

export async function applyAsSeller(req, res, next) {
  try {
    if (req.user.role === 'admin') {
      return sendError(res, { statusCode: 400, message: 'Admin accounts cannot apply as sellers.' });
    }
    if (req.user.role === 'seller' && req.user.sellerStatus === 'approved') {
      return sendError(res, { statusCode: 400, message: 'You are already an approved seller.' });
    }

    const existingPending = await findPendingApplicationByUser(req.user.id);
    if (existingPending) {
      return sendError(res, { statusCode: 409, message: 'You already have a pending seller application.' });
    }

    const { businessName, businessDescription = '', nidOrDocument = '' } = req.body || {};
    if (!businessName || typeof businessName !== 'string' || !businessName.trim()) {
      return sendError(res, { statusCode: 400, message: 'Business name is required.' });
    }
    const cleanName = businessName.trim();
    const cleanDesc = String(businessDescription || '').trim();
    const cleanDoc = String(nidOrDocument || '').trim();
    if (cleanName.length > 120 || cleanDesc.length > 1000 || cleanDoc.length > 100) {
      return sendError(res, { statusCode: 400, message: 'Application fields exceed maximum allowed length.' });
    }

    const application = await createSellerApplication({
      userId: req.user.id,
      businessName: cleanName,
      businessDescription: cleanDesc,
      nidOrDocument: cleanDoc,
    });

    return sendSuccess(res, {
      statusCode: 201,
      message: 'Seller application submitted and pending admin review.',
      data: { application },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getMySellerApplications(req, res, next) {
  try {
    const applications = await findApplicationsByUser(req.user.id);
    return sendSuccess(res, {
      message: 'Seller applications retrieved.',
      data: { applications },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminListSellerApplications(req, res, next) {
  try {
    const { page, limit, skip } = parsePagination(req.query, 20);
    const { status = '' } = req.query;
    const { items, total } = await listSellerApplications({ status, skip, limit });

    return sendSuccess(res, {
      message: 'Seller applications retrieved.',
      data: { applications: items },
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminReviewSellerApplication(req, res, next) {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!['approved', 'rejected'].includes(status)) {
      return sendError(res, { statusCode: 400, message: 'Status must be "approved" or "rejected".' });
    }

    const updated = await reviewSellerApplicationById(id, {
      status,
      reviewedBy: req.user.id,
    });

    if (!updated) {
      return sendError(res, { statusCode: 404, message: 'Seller application not found.' });
    }

    await createNotification({
      userId: updated.userId,
      type: 'seller_application',
      title: `Seller Application ${status === 'approved' ? 'Approved' : 'Rejected'}`,
      message:
        status === 'approved'
          ? `Your seller application for "${updated.businessName}" has been approved!`
          : `Your seller application for "${updated.businessName}" was not approved.`,
      link: status === 'approved' ? '/dashboard/seller' : '/dashboard/user',
    });

    return sendSuccess(res, {
      message: `Seller application ${status}.`,
      data: { application: updated },
    });
  } catch (error) {
    return next(error);
  }
}
