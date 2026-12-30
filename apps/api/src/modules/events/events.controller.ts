import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createEventSchema,
  eventMutationQuerySchema,
  eventNoteLinkSchema,
  eventNoteParamsSchema,
  eventOccurrenceQuerySchema,
  idParamSchema,
  listEventsQuerySchema,
  putEventRemindersSchema,
  rsvpSchema,
  updateEventSchema,
  type CreateEventInput,
  type EventMutationQuery,
  type ListEventsQuery,
  type PutEventRemindersInput,
  type RsvpInput,
  type UpdateEventInput,
} from '@cadence/shared';

type EventNoteLinkInput = { noteId: string };
type EventOccurrenceQuery = { occurrence?: string };
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { EventsService } from './events.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listEventsQuerySchema)) query: ListEventsQuery) {
    return this.events.list(user, query);
  }

  @Post()
  create(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(createEventSchema)) body: CreateEventInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.create(user, body, toActorMeta(meta));
  }

  @Get(':id/attendees')
  attendees(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.events.listAttendees(user, params.id);
  }

  @Post(':id/rsvp')
  @HttpCode(200)
  rsvp(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(rsvpSchema)) body: RsvpInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.rsvp(user, params.id, body, toActorMeta(meta));
  }

  @Get(':id/reminders')
  getReminders(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.events.getReminders(user, params.id);
  }

  @Put(':id/reminders')
  putReminders(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(putEventRemindersSchema)) body: PutEventRemindersInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.putReminders(user, params.id, body, toActorMeta(meta));
  }

  @Get(':id/notes')
  listNotes(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.events.listNotes(user, params.id);
  }

  @Post(':id/notes')
  linkNote(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(eventNoteLinkSchema)) body: EventNoteLinkInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.linkNote(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id/notes/:noteId')
  unlinkNote(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(eventNoteParamsSchema)) params: { id: string; noteId: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.unlinkNote(user, params.id, params.noteId, toActorMeta(meta));
  }

  @Get(':id')
  get(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Query(new ZodQuery(eventOccurrenceQuerySchema)) query: EventOccurrenceQuery,
  ) {
    return this.events.get(user, params.id, query);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateEventSchema)) body: UpdateEventInput,
    @Query(new ZodQuery(eventMutationQuerySchema)) query: EventMutationQuery,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.update(user, params.id, body, toActorMeta(meta), query);
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Query(new ZodQuery(eventMutationQuerySchema)) query: EventMutationQuery,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.remove(user, params.id, toActorMeta(meta), query);
  }
}