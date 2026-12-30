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
  availabilityRuleIdParamsSchema,
  availabilityRuleInputSchema,
  bookingIdParamsSchema,
  bookingTypeIdParamsSchema,
  bookingTypesQuerySchema,
  createBookingTypeSchema,
  hostCancelSchema,
  hostDeclineSchema,
  hostProposeSchema,
  listBookingsQuerySchema,
  overrideIdParamsSchema,
  overrideInputSchema,
  overridesQuerySchema,
  putAvailabilityRulesSchema,
  updateBookingTypeSchema,
  type AvailabilityRuleInput,
  type CreateBookingTypeInput,
  type OverrideInput,
  type PutAvailabilityRulesInput,
  type UpdateBookingTypeInput,
} from '@cadence/shared';
import { z } from 'zod';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { toActorMeta, type Actor } from '../../common/actor';
import { ZodBody, ZodParam, ZodQuery, parseOrThrow } from '../../common/zod.pipe';
import {
  BookingService,
  availabilityRulePatchSchema,
  type AvailabilityRulePatch,
  type ListBookingsQuery,
} from './booking.service';

type OverrideQuery = z.infer<typeof overridesQuerySchema>;
type BookingTypesQuery = z.infer<typeof bookingTypesQuerySchema>;

@ApiTags('availability')
@Controller('availability')
export class AvailabilityController {
  constructor(private readonly booking: BookingService) {}

  @Get()
  get(@CurrentUser() user: Actor, @Query() query: { from?: string; to?: string }) {
    const from = typeof query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : undefined;
    const to = typeof query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : undefined;
    return this.booking.getAvailability(user.id, { from, to });
  }

  @Put('rules')
  @HttpCode(200)
  putRules(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(putAvailabilityRulesSchema)) body: PutAvailabilityRulesInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.putRules(user, body, toActorMeta(meta));
  }

  @Post('rules')
  createRule(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(availabilityRuleInputSchema)) body: AvailabilityRuleInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.createRule(user, body, toActorMeta(meta));
  }

  @Patch('rules/:id')
  updateRule(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(availabilityRuleIdParamsSchema)) params: { id: string },
    @Body(new ZodBody(availabilityRulePatchSchema)) body: AvailabilityRulePatch,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.updateRule(user, params.id, body, toActorMeta(meta));
  }

  @Delete('rules/:id')
  deleteRule(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(availabilityRuleIdParamsSchema)) params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.deleteRule(user, params.id, toActorMeta(meta));
  }

  @Get('overrides')
  listOverrides(
    @CurrentUser() user: Actor,
    @Query(new ZodQuery(overridesQuerySchema)) query: OverrideQuery,
  ) {
    return this.booking.listOverrides(user, query);
  }

  @Post('overrides')
  createOverride(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(overrideInputSchema)) body: OverrideInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.createOverride(user, body, toActorMeta(meta));
  }

  @Patch('overrides/:id')
  updateOverride(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(overrideIdParamsSchema)) params: { id: string },
    @Body(new ZodBody(overrideInputSchema)) body: OverrideInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.updateOverride(user, params.id, body, toActorMeta(meta));
  }

  @Delete('overrides/:id')
  deleteOverride(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(overrideIdParamsSchema)) params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.deleteOverride(user, params.id, toActorMeta(meta));
  }
}

@ApiTags('booking-types')
@Controller('booking-types')
export class BookingTypesController {
  constructor(private readonly booking: BookingService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(bookingTypesQuerySchema)) query: BookingTypesQuery) {
    return this.booking.listTypes(user, query);
  }

  @Post()
  create(
    @CurrentUser() user: Actor,
    @Body(new ZodBody(createBookingTypeSchema)) body: CreateBookingTypeInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.createType(user, body, toActorMeta(meta));
  }

  @Get(':id')
  get(@CurrentUser() user: Actor, @Param(new ZodParam(bookingTypeIdParamsSchema)) params: { id: string }) {
    return this.booking.getType(user, params.id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingTypeIdParamsSchema)) params: { id: string },
    @Body(new ZodBody(updateBookingTypeSchema)) body: UpdateBookingTypeInput,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.updateType(user, params.id, body, toActorMeta(meta));
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingTypeIdParamsSchema)) params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.deleteType(user, params.id, toActorMeta(meta));
  }
}

@ApiTags('bookings')
@Controller('bookings')
export class BookingsController {
  constructor(private readonly booking: BookingService) {}

  @Get()
  list(@CurrentUser() user: Actor, @Query(new ZodQuery(listBookingsQuerySchema)) query: ListBookingsQuery) {
    return this.booking.listBookings(user, query);
  }

  @Get(':id')
  get(@CurrentUser() user: Actor, @Param(new ZodParam(bookingIdParamsSchema)) params: { id: string }) {
    return this.booking.getBooking(user, params.id);
  }

  /** Chấp nhận booking PENDING → ACCEPTED. Body tùy chọn (có thể rỗng). */
  @Post(':id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingIdParamsSchema)) params: { id: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.acceptBooking(user, params.id, toActorMeta(meta));
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingIdParamsSchema)) params: { id: string },
    @Body() body: unknown,
    @RequestContext() meta: RequestMeta,
  ) {
    const input = parseOrThrow(hostDeclineSchema, body ?? {});
    return this.booking.declineBooking(user, params.id, input, toActorMeta(meta));
  }

  @Post(':id/propose-time')
  @HttpCode(200)
  propose(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingIdParamsSchema)) params: { id: string },
    @Body(new ZodBody(hostProposeSchema)) body: z.infer<typeof hostProposeSchema>,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.proposeTime(user, params.id, body, toActorMeta(meta));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: Actor,
    @Param(new ZodParam(bookingIdParamsSchema)) params: { id: string },
    @Body() body: unknown,
    @RequestContext() meta: RequestMeta,
  ) {
    const input = parseOrThrow(hostCancelSchema, body ?? {});
    return this.booking.cancelBooking(user, params.id, input, toActorMeta(meta));
  }
}
