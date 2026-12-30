import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  listNotificationsQuerySchema,
  notificationIdParamsSchema,
  updateNotificationPrefsSchema,
  type ListNotificationsQuery,
  type UpdateNotificationPrefsInput,
} from '@cadence/shared';
import { CurrentUser } from '../../common/decorators';
import type { Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { NotificationsService } from './notifications.service';

const ParamId = () => Param(new ZodParam(notificationIdParamsSchema));

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listNotificationsQuerySchema)) query: ListNotificationsQuery) {
    return this.notifications.list(user.id, query);
  }

  @Get('unread-count')
  unreadCount(@CurrentUser() user: Actor) {
    return this.notifications.unreadCount(user.id);
  }

  @Post('read-all')
  @HttpCode(200)
  markAllRead(@CurrentUser() user: Actor) {
    return this.notifications.markAllRead(user.id);
  }

  @Post(':id/read')
  @HttpCode(200)
  markRead(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.notifications.markRead(user.id, params.id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.notifications.remove(user.id, params.id);
  }
}

@ApiTags('me')
@Controller('me/notification-preferences')
export class NotificationPrefsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  get(@CurrentUser() user: Actor) {
    return this.notifications.getPreferences(user.id);
  }

  @Patch()
  update(@CurrentUser() user: Actor, @Body(new ZodBody(updateNotificationPrefsSchema)) body: UpdateNotificationPrefsInput) {
    return this.notifications.updatePreferences(user.id, body);
  }
}