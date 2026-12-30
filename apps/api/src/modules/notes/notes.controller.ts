import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createNoteSchema,
  idParamSchema,
  listNotesQuerySchema,
  moveImpactQuerySchema,
  moveResourceSchema,
  putNoteTagsSchema,
  updateNoteSchema,
  updateNoteStateSchema,
  type CreateNoteInput,
  type ListNotesQuery,
  type MoveResourceInput,
  type PutNoteTagsInput,
  type UpdateNoteInput,
  type UpdateNoteStateInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { NotesService } from './notes.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('notes')
@Controller('notes')
export class NotesController {
  constructor(private readonly notes: NotesService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listNotesQuerySchema)) query: ListNotesQuery) {
    return this.notes.list(user, query);
  }

  @Post()
  create(@CurrentUser() user: Actor, @Body(new ZodBody(createNoteSchema)) body: CreateNoteInput, @RequestContext() meta: RequestMeta) {
    return this.notes.create(user, body, toActorMeta(meta));
  }

  @Get(':id')
  get(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.notes.get(user, params.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateNoteSchema)) body: UpdateNoteInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.update(user, params.id, body, toActorMeta(meta));
  }

  @Put(':id/state')
  updateState(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateNoteStateSchema)) body: UpdateNoteStateInput,
  ) {
    return this.notes.updateState(user, params.id, body);
  }

  @Delete(':id')
  softDelete(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.softDelete(user, params.id, toActorMeta(meta));
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.restore(user, params.id, toActorMeta(meta));
  }

  @Delete(':id/permanent')
  permanentDelete(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.permanentDelete(user, params.id, toActorMeta(meta));
  }

  @Get(':id/move-impact')
  moveImpact(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Query(new ZodQuery(moveImpactQuerySchema)) query: { to: string },
  ) {
    return this.notes.getMoveImpact(user, params.id, query.to);
  }

  @Post(':id/move')
  @HttpCode(200)
  move(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(moveResourceSchema)) body: MoveResourceInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.move(user, params.id, body.targetParentId, toActorMeta(meta));
  }

  @Put(':id/tags')
  putTags(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(putNoteTagsSchema)) body: PutNoteTagsInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.notes.putTags(user, params.id, body.tagIds, toActorMeta(meta));
  }
}