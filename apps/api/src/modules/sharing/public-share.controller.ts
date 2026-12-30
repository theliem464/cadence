import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  guestCommentSchema,
  guestUpdateCommentSchema,
  publicAttachmentParamsSchema,
  publicCalendarQuerySchema,
  publicCommentParamsSchema,
  publicEditNoteSchema,
  publicNoteParamsSchema,
  shareTokenParamsSchema,
  unlockShareLinkSchema,
  type GuestCommentInput,
  type PublicCalendarQuery,
  type PublicEditNoteInput,
} from '@cadence/shared';
import { Public, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { PublicHeadersInterceptor } from './public-headers.interceptor';
import { PublicShareService } from './public-share.service';

const TokenParams = () => Param(new ZodParam(shareTokenParamsSchema));
const CommentParams = () => Param(new ZodParam(publicCommentParamsSchema));

@ApiTags('public-share')
@Public()
@UseInterceptors(PublicHeadersInterceptor)
@Controller('public/s')
export class PublicShareController {
  constructor(private readonly publicShare: PublicShareService) {}

  @Get(':token')
  metadata(@TokenParams() params: { token: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.publicShare.metadata(params.token, req, res);
  }

  @Post(':token/unlock')
  @HttpCode(200)
  unlock(
    @TokenParams() params: { token: string },
    @Body(new ZodBody(unlockShareLinkSchema)) body: { password: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.publicShare.unlock(params.token, body.password, req, res, toActorMeta(meta));
  }

  @Get(':token/content')
  content(@TokenParams() params: { token: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.publicShare.content(params.token, req, res);
  }

  @Patch(':token/content')
  editContent(
    @TokenParams() params: { token: string },
    @Body(new ZodBody(publicEditNoteSchema)) body: PublicEditNoteInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.publicShare.editContent(params.token, body, req, res, toActorMeta(meta));
  }

  @Get(':token/notes/:noteId')
  noteContent(
    @Param(new ZodParam(publicNoteParamsSchema)) params: { token: string; noteId: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.noteContent(params.token, params.noteId, req, res);
  }

  @Get(':token/items')
  items(@TokenParams() params: { token: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.publicShare.items(params.token, req, res);
  }

  @Get(':token/calendar')
  calendar(
    @TokenParams() params: { token: string },
    @Query(new ZodQuery(publicCalendarQuerySchema)) query: PublicCalendarQuery,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.calendar(params.token, query, req, res);
  }

  @Get(':token/attachments/:attachmentId/download')
  attachmentDownload(
    @Param(new ZodParam(publicAttachmentParamsSchema)) params: { token: string; attachmentId: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.attachmentDownload(params.token, params.attachmentId, req, res);
  }

  @Get(':token/comments')
  listComments(
    @TokenParams() params: { token: string },
    @Query('noteId') noteId: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.listComments(params.token, noteId, req, res);
  }

  @Post(':token/comments')
  createComment(
    @TokenParams() params: { token: string },
    @Query('noteId') noteId: string | undefined,
    @Body(new ZodBody(guestCommentSchema)) body: GuestCommentInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.publicShare.createComment(params.token, noteId, body, req, res, toActorMeta(meta));
  }

  @Patch(':token/comments/:commentId')
  updateComment(
    @CommentParams() params: { token: string; commentId: string },
    @Query('noteId') noteId: string | undefined,
    @Body(new ZodBody(guestUpdateCommentSchema)) body: { body: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.updateComment(params.token, noteId, params.commentId, body.body, req, res);
  }

  @Delete(':token/comments/:commentId')
  deleteComment(
    @CommentParams() params: { token: string; commentId: string },
    @Query('noteId') noteId: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.publicShare.deleteComment(params.token, noteId, params.commentId, req, res);
  }
}