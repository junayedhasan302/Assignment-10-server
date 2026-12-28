import { sendError, sendSuccess } from '../../utils/response.js';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './notification.model.js';

export async function getMyNotifications(req, res, next) {
  try {
    const notifications = await listUserNotifications(req.user.id, 30);
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    return sendSuccess(res, {
      message: 'Notifications retrieved.',
      data: { notifications, unreadCount },
    });
  } catch (error) {
    return next(error);
  }
}

export async function readNotification(req, res, next) {
  try {
    const updated = await markNotificationRead(req.params.id, req.user.id);
    if (!updated) {
      return sendError(res, { statusCode: 404, message: 'Notification not found.' });
    }
    return sendSuccess(res, {
      message: 'Notification marked as read.',
      data: { notification: updated },
    });
  } catch (error) {
    return next(error);
  }
}

export async function readAllNotifications(req, res, next) {
  try {
    await markAllNotificationsRead(req.user.id);
    return sendSuccess(res, { message: 'All notifications marked as read.' });
  } catch (error) {
    return next(error);
  }
}
