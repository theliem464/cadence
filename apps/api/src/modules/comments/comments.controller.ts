import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  commentIdParamsSchema,
  createCommentSchema,
  listCommentsQuerySchema,
  updateCommentSchema,
  type CreateCommentInput,
  type ListCommentsQuery,
  type UpdateCommentInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { CommentsService } from './comments.service';

const CommentId = () => Param(new ZodParam(commentIdParamsSchema));

@ApiTags('comments')
@Controller('comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listCommentsQuerySchema)) query: ListCommentsQuery) {
    return this.comments.list(user, query);
  }

  @Post()
  create(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(createCommentSchema)) body: CreateCommentInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.create(user, body, toActorMeta(meta));
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @Body(new ZodBody(updateCommentSchema)) body: UpdateCommentInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.remove(user, params.id, toActorMeta(meta));
  }

  @Post(':id/resolve')
  @HttpCode(200)
  resolve(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.setResolved(user, params.id, true, toActorMeta(meta));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  reopen(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.setResolved(user, params.id, false, toActorMeta(meta));
  }

  @Post(':id/hide')
  @HttpCode(200)
  hide(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.setHidden(user, params.id, true, toActorMeta(meta));
  }

  @Post(':id/unhide')
  @HttpCode(200)
  unhide(
    @CurrentUser() user: Actor,
    @CommentId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.comments.setHidden(user, params.id, false, toActorMeta(meta));
  }
}