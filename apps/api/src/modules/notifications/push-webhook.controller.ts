import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createPushSubscriptionSchema,
  createWebhookSchema,
  idParamSchema,
  updateWebhookSchema,
  type CreatePushSubscriptionInput,
  type CreateWebhookInput,
  type UpdateWebhookInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import type { Actor } from '../../common/actor';
import { ZodBody, ZodParam } from '../../common/zod.pipe';
import { PushService } from './push.service';
import { WebhooksService } from '../webhooks/webhooks.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('me')
@Controller('me/push-subscriptions')
export class PushSubscriptionsController {
  constructor(private readonly push: PushService) {}

  @Get('vapid-public-key')
  vapidKey() {
    return this.push.getVapidPublicKey();
  }

  @Get()
  list(@CurrentUser() user: Actor) {
    return this.push.list(user.id);
  }

  @Post()
  subscribe(@CurrentUser() user: Actor, @Body(new ZodBody(createPushSubscriptionSchema)) body: CreatePushSubscriptionInput) {
    return this.push.subscribe(user.id, body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.push.remove(user.id, params.id);
  }
}

@ApiTags('me')
@Controller('me/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  list(@CurrentUser() user: Actor) {
    return this.webhooks.list(user.id);
  }

  @Post()
  create(@CurrentUser() user: Actor, @Body(new ZodBody(createWebhookSchema)) body: CreateWebhookInput, @RequestContext() meta: RequestMeta) {
    return this.webhooks.create(user.id, body, { ...meta, actorId: user.id, actorRole: user.role });
  }

  @Patch(':id')
  update(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @Body(new ZodBody(updateWebhookSchema)) body: UpdateWebhookInput) {
    return this.webhooks.update(user.id, params.id, body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.webhooks.remove(user.id, params.id);
  }

  @Post(':id/test')
  @HttpCode(200)
  test(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.webhooks.test(user.id, params.id);
  }
}