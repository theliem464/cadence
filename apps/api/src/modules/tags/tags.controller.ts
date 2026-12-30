import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  createTagSchema,
  idParamSchema,
  listTagsQuerySchema,
  updateTagSchema,
  type CreateTagInput,
  type UpdateTagInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { TagsService } from './tags.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('tags')
@Controller('tags')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listTagsQuerySchema)) query: z.infer<typeof listTagsQuerySchema>) {
    return this.tags.list(user, query);
  }

  @Post()
  create(@CurrentUser() user: Actor, @Body(new ZodBody(createTagSchema)) body: CreateTagInput, @RequestContext() meta: RequestMeta) {
    return this.tags.create(user, body, toActorMeta(meta));
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateTagSchema)) body: UpdateTagInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.tags.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.tags.remove(user, params.id, toActorMeta(meta));
  }
}