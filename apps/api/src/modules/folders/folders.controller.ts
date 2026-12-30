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
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  createFolderSchema,
  idParamSchema,
  listFoldersQuerySchema,
  moveImpactQuerySchema,
  moveResourceSchema,
  updateFolderSchema,
  type CreateFolderInput,
  type MoveResourceInput,
  type UpdateFolderInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { FoldersService } from './folders.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('folders')
@Controller('folders')
export class FoldersController {
  constructor(private readonly folders: FoldersService) {}

  @Get()
  list(
    @CurrentUser() user: Actor,
    @Query(new ZodQuery(listFoldersQuerySchema))
    query: z.infer<typeof listFoldersQuerySchema>,
  ) {
    return this.folders.list(user, query);
  }

  @Post()
  create(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(createFolderSchema)) body: CreateFolderInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.create(user, body, toActorMeta(meta));
  }

  @Get(':id')
  get(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.folders.get(user, params.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateFolderSchema)) body: UpdateFolderInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  softDelete(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.softDelete(user, params.id, toActorMeta(meta));
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.restore(user, params.id, toActorMeta(meta));
  }

  @Delete(':id/permanent')
  permanentDelete(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.permanentDelete(user, params.id, toActorMeta(meta));
  }

  @Get(':id/move-impact')
  moveImpact(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Query(new ZodQuery(moveImpactQuerySchema)) query: { to: string },
  ) {
    return this.folders.getMoveImpact(user, params.id, query.to);
  }

  @Post(':id/move')
  @HttpCode(200)
  move(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(moveResourceSchema)) body: MoveResourceInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.folders.move(user, params.id, body.targetParentId, toActorMeta(meta));
  }
}