import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createCalendarSchema,
  idParamSchema,
  updateCalendarSchema,
  type CreateCalendarInput,
  type UpdateCalendarInput,
} from '@cadence/shared';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam } from '../../common/zod.pipe';
import { CalendarsService } from './calendars.service';

const ParamId = () => Param(new ZodParam(idParamSchema));

@ApiTags('calendars')
@Controller('calendars')
export class CalendarsController {
  constructor(private readonly calendars: CalendarsService) {}

  @Get()
  list(@CurrentUser() user: Actor) {
    return this.calendars.list(user);
  }

  @Post()
  create(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(createCalendarSchema)) body: CreateCalendarInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.calendars.create(user, body, toActorMeta(meta));
  }

  @Get(':id')
  get(@CurrentUser() user: Actor, @ParamId() params: { id: string }) {
    return this.calendars.get(user, params.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @ParamId() params: { id: string },
    @Body(new ZodBody(updateCalendarSchema)) body: UpdateCalendarInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.calendars.update(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  remove(@CurrentUser() user: Actor, @ParamId() params: { id: string }, @RequestContext() meta: RequestMeta) {
    return this.calendars.remove(user, params.id, toActorMeta(meta));
  }
}