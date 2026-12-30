import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  idParamSchema,
  listVersionsQuerySchema,
  versionDiffQuerySchema,
  versionParamsSchema,
  type ListVersionsQuery,
  type VersionDiffQuery,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodParam, ZodQuery } from '../../common/zod.pipe';
import { VersionsService } from './versions.service';

const ParamNoteId = () => Param(new ZodParam(idParamSchema));
const ParamVersion = () => Param(new ZodParam(versionParamsSchema));

@ApiTags('notes')
@Controller('notes')
export class VersionsController {
  constructor(private readonly versions: VersionsService) {}

  @Get(':id/versions')
  list(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @Query(new ZodQuery(listVersionsQuerySchema)) query: ListVersionsQuery,
  ) {
    return this.versions.list(user, params.id, query);
  }

  @Get(':id/versions/diff')
  diff(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @Query(new ZodQuery(versionDiffQuerySchema)) query: VersionDiffQuery,
  ) {
    return this.versions.diff(user, params.id, query);
  }

  @Get(':id/versions/:versionId')
  getOne(@CurrentUser() user: Actor, @ParamVersion() params: { id: string; versionId: string }) {
    return this.versions.getOne(user, params.id, params.versionId);
  }

  @Post(':id/versions')
  snapshot(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.versions.snapshotManual(user, params.id, toActorMeta(meta));
  }

  @Post(':id/versions/:versionId/rollback')
  @HttpCode(200)
  rollback(
    @CurrentUser() user: Actor,
    @ParamVersion() params: { id: string; versionId: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.versions.rollback(user, params.id, params.versionId, toActorMeta(meta));
  }
}