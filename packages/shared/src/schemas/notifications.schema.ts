import { z } from 'zod';
import { paginationShape } from './common';

export const notificationTypeSchema = z.enum([
  'EVENT_REMINDER',
  'INVITED_TO_EVENT',
  'INVITED_TO_NOTE',
  'BOOKING_PENDING',
  'BOOKING_ACCEPTED',
  'BOOKING_DECLINED',
  'BOOKING_PROPOSED',
  'BOOKING_CANCELLED',
  'ACCESS_CHANGED',
  'NEW_COMMENT',
  'MENTION',
  'SECURITY_ALERT',
]);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const notificationChannelSchema = z.enum(['IN_APP', 'EMAIL', 'PUSH', 'TELEGRAM', 'ZALO']);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const NOTIFICATION_TYPES = notificationTypeSchema.options;
export const NOTIFICATION_CHANNELS = notificationChannelSchema.options;

export const listNotificationsQuerySchema = z
  .object({
    unread: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    ...paginationShape,
  })
  .strict();
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

export const notificationIdParamsSchema = z.object({ id: z.string().uuid() }).strict();

export const updateNotificationPrefsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            type: notificationTypeSchema,
            channel: notificationChannelSchema,
            isEnabled: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export type UpdateNotificationPrefsInput = z.infer<typeof updateNotificationPrefsSchema>;

export const putEventRemindersSchema = z
  .object({
    offsets: z.array(z.number().int().min(0).max(10080)).max(10),
  })
  .strict();
export type PutEventRemindersInput = z.infer<typeof putEventRemindersSchema>;