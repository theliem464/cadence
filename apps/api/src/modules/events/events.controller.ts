import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createEventSchema,
  idParamSchema,
  listEventsQuerySchema,
  updateEventSchema,
  type CreateEventInput,
  type ListEventsQuery,
  type UpdateEventInput,
} from '@cadence/shared';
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

  @Get(':id')
  get(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.events.get(user, params.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateEventSchema)) body: UpdateEventInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.events.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.events.remove(user, params.id, toActorMeta(meta));
  }
}