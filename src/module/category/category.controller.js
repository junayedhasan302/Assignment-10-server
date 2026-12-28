import { sendError, sendSuccess } from '../../utils/response.js';
import {
  countListingsInCategory,
  createCategory,
  deleteCategoryById,
  findCategoryById,
  listCategories,
  updateCategoryById,
} from './category.model.js';

export async function getCategories(req, res, next) {
  try {
    const includeInactive = req.user?.role === 'admin' && req.query.includeInactive === 'true';
    const categories = await listCategories({ includeInactive });
    return sendSuccess(res, {
      message: 'Categories retrieved.',
      data: { categories },
    });
  } catch (error) {
    return next(error);
  }
}

export async function getCategoryById(req, res, next) {
  try {
    const category = await findCategoryById(req.params.id);
    if (!category) {
      return sendError(res, { statusCode: 404, message: 'Category not found.' });
    }
    return sendSuccess(res, {
      message: 'Category retrieved.',
      data: { category },
    });
  } catch (error) {
    return next(error);
  }
}

export async function adminCreateCategory(req, res, next) {
  try {
    const { name, description = '', image = '', isActive = true } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return sendError(res, { statusCode: 400, message: 'Category name is required.' });
    }

    const category = await createCategory({ name, description, image, isActive });
    return sendSuccess(res, {
      statusCode: 201,
      message: 'Category created.',
      data: { category },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, { statusCode: 409, message: 'A category with this name already exists.' });
    }
    return next(error);
  }
}

export async function adminUpdateCategory(req, res, next) {
  try {
    const { name, description, image, isActive } = req.body || {};
    const updates = {};
    if (typeof name === 'string' && name.trim()) updates.name = name.trim();
    if (typeof description === 'string') updates.description = description.trim();
    if (typeof image === 'string') updates.image = image.trim();
    if (typeof isActive === 'boolean') updates.isActive = isActive;

    if (Object.keys(updates).length === 0) {
      return sendError(res, { statusCode: 400, message: 'No valid category fields provided.' });
    }

    const updated = await updateCategoryById(req.params.id, updates);
    if (!updated) {
      return sendError(res, { statusCode: 404, message: 'Category not found.' });
    }

    return sendSuccess(res, {
      message: 'Category updated.',
      data: { category: updated },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, { statusCode: 409, message: 'A category with this name already exists.' });
    }
    return next(error);
  }
}

export async function adminDeleteCategory(req, res, next) {
  try {
    const existing = await findCategoryById(req.params.id);
    if (!existing) {
      return sendError(res, { statusCode: 404, message: 'Category not found.' });
    }

    const attachedCount = await countListingsInCategory(req.params.id);
    if (attachedCount > 0) {
      return sendError(res, {
        statusCode: 409,
        message: `Cannot delete category with ${attachedCount} attached listing(s).`,
      });
    }

    await deleteCategoryById(req.params.id);
    return sendSuccess(res, { message: 'Category deleted.' });
  } catch (error) {
    return next(error);
  }
}
