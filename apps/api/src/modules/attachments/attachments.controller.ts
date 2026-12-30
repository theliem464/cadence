import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  attachmentParamsSchema,
  attachmentPresignSchema,
  avatarCompleteSchema,
  avatarPresignSchema,
  idParamSchema,
  noteAttachmentParamsSchema,
  type AttachmentPresignInput,
  type AvatarCompleteInput,
  type AvatarPresignInput,
} from '@cadence/shared';
import { CurrentUser } from '../../common/decorators';
import type { Actor } from '../../common/actor';
import { ZodBody, ZodParam } from '../../common/zod.pipe';
import { AttachmentsService } from './attachments.service';

@ApiTags('attachments')
@Controller()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get('notes/:id/attachments')
  list(@CurrentUser() user: Actor, @Param(new ZodParam(idParamSchema)) params: { id: string }) {
    return this.attachments.list(user, params.id);
  }

  @Post('notes/:id/attachments/presign')
  presign(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(idParamSchema)) params: { id: string },
    @Body(new ZodBody(attachmentPresignSchema)) body: AttachmentPresignInput,
  ) {
    return this.attachments.presign(user, params.id, body);
  }

  @Post('notes/:id/attachments/:attachmentId/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: Actor, @Param(new ZodParam(noteAttachmentParamsSchema)) params: { id: string; attachmentId: string }) {
    return this.attachments.complete(user, params.id, params.attachmentId);
  }

  @Get('attachments/:id/download')
  download(@CurrentUser() user: Actor, @Param(new ZodParam(attachmentParamsSchema)) params: { id: string }) {
    return this.attachments.download(user, params.id);
  }

  @Delete('attachments/:id')
  remove(@CurrentUser() user: Actor, @Param(new ZodParam(attachmentParamsSchema)) params: { id: string }) {
    return this.attachments.remove(user, params.id);
  }
}

@ApiTags('me')
@Controller('me/avatar')
export class AvatarController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get()
  get(@CurrentUser() user: Actor) {
    return this.attachments.getAvatar(user);
  }

  @Post('presign')
  @HttpCode(200)
  presign(@CurrentUser() user: Actor, @Body(new ZodBody(avatarPresignSchema)) body: AvatarPresignInput) {
    return this.attachments.presignAvatar(user, body);
  }

  @Post('complete')
  @HttpCode(200)
  complete(@CurrentUser() user: Actor, @Body(new ZodBody(avatarCompleteSchema)) body: AvatarCompleteInput) {
    return this.attachments.completeAvatar(user, body);
  }

  @Delete()
  remove(@CurrentUser() user: Actor) {
    return this.attachments.removeAvatar(user);
  }
}
