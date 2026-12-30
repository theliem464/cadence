import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  convertToTemplateSchema,
  createTemplateSchema,
  idParamSchema,
  listTemplatesQuerySchema,
  updateTemplateSchema,
  useTemplateSchema,
  type CreateTemplateInput,
  type UpdateTemplateInput,
  type UseTemplateInput,
} from '@cadence/shared';
import type { z } from 'zod';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { TemplatesService } from './templates.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('templates')
@Controller()
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get('templates')
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listTemplatesQuerySchema)) query: z.infer<typeof listTemplatesQuerySchema>) {
    return this.templates.list(user, query);
  }

  @Post('templates')
  create(@CurrentUser() user: Actor, @Body(new ZodBody(createTemplateSchema)) body: CreateTemplateInput, @RequestContext() meta: RequestMeta) {
    return this.templates.create(user, body, toActorMeta(meta));
  }

  @Get('templates/:id')
  getOne(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.templates.getOne(user, params.id);
  }

  @Patch('templates/:id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateTemplateSchema)) body: UpdateTemplateInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.templates.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete('templates/:id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.templates.remove(user, params.id, toActorMeta(meta));
  }

  @Post('templates/:id/use')
  use(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(useTemplateSchema)) body: UseTemplateInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.templates.use(user, params.id, body, toActorMeta(meta));
  }

  @Post('notes/:id/convert-to-template')
  @HttpCode(201)
  convert(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(convertToTemplateSchema)) body: z.infer<typeof convertToTemplateSchema>,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.templates.convertFromNote(user, params.id, body, toActorMeta(meta));
  }
}