import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { idParamSchema, lockNoteSchema, unlockNoteSchema, type LockNoteInput } from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { NoteLockService } from './note-lock.service';
import { NotesService } from './notes.service';

const ParamNoteId = () => Param(new ZodParam(idParamSchema));
const exportQuerySchema = z.object({ format: z.enum(['md', 'json', 'html']).default('md') }).strict();

@ApiTags('notes')
@Controller('notes')
export class NoteExtrasController {
  constructor(
    private readonly locks: NoteLockService,
    private readonly notes: NotesService,
  ) {}

  @Post(':id/lock')
  @HttpCode(200)
  lock(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @Body(new ZodBody(lockNoteSchema)) body: LockNoteInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.locks.lock(user, params.id, body, toActorMeta(meta));
  }

  @Post(':id/unlock')
  @HttpCode(200)
  unlock(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @Body(new ZodBody(unlockNoteSchema)) body: { secret: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.locks.unlock(user, params.id, body.secret, toActorMeta(meta));
  }

  @Delete(':id/lock')
  removeLock(@CurrentUser() user: Actor, @ParamNoteId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.locks.removeLock(user, params.id, toActorMeta(meta));
  }

  @Post(':id/export')
  @HttpCode(200)
  export(
    @CurrentUser() user: Actor,
    @ParamNoteId() params: { id: string },
    @Query(new ZodQuery(exportQuerySchema)) query: { format: 'md' | 'json' | 'html' },
  ) {
    return this.notes.exportNote(user, params.id, query.format);
  }
}