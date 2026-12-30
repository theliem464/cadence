import { Body, Controller, Get, HttpCode, Headers, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  guestTokenParamsSchema,
  publicBookingSchema,
  publicSlotsQuerySchema,
  publicSlugParamsSchema,
  type PublicBookingInput,
  type PublicSlotsQuery,
} from '@cadence/shared';
import { Public, RequestContext, type RequestMeta } from '../../common/decorators';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { BookingService } from './booking.service';

/**
 * Public booking + guest self-service.
 *
 * Lưu ý định tuyến: `GET /public/booking/:slug` (thông tin booking type) và
 * `GET /public/booking/:token` (xem booking của khách) trùng cùng method + path (một segment).
 * Controller dùng MỘT handler `GET :param` và phân biệt: nếu param là slug hợp lệ và tìm thấy
 * booking type đang hoạt động → trả thông tin booking type; ngược lại coi là guest token
 * (JWT có dấu '.' hoặc token opaque tra theo hash). Không tìm thấy → 404.
 */
@ApiTags('public-booking')
@Controller('public/booking')
export class PublicBookingController {
  constructor(private readonly booking: BookingService) {}

  @Get(':slug/slots')
  @Public()
  slots(
    @Param(new ZodParam(publicSlugParamsSchema)) params: { slug: string },
    @Query(new ZodQuery(publicSlotsQuerySchema)) query: PublicSlotsQuery,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.getPublicSlots(params.slug, query, meta);
  }

  @Post(':slug/book')
  @Public()
  async book(
    @Param(new ZodParam(publicSlugParamsSchema)) params: { slug: string },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body(new ZodBody(publicBookingSchema)) body: PublicBookingInput,
    @RequestContext() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.booking.publicBook(params.slug, idempotencyKey, body, meta);
    res.status(result.status);
    return result.body;
  }

  @Get(':param')
  @Public()
  get(@Param('param') param: string) {
    return this.booking.resolvePublicGet(param);
  }

  @Post(':token/cancel')
  @Public()
  @HttpCode(200)
  guestCancel(
    @Param(new ZodParam(guestTokenParamsSchema)) params: { token: string },
    @Body() body: unknown,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.guestCancel(params.token, body, meta);
  }

  @Post(':token/reschedule')
  @Public()
  @HttpCode(200)
  guestReschedule(
    @Param(new ZodParam(guestTokenParamsSchema)) params: { token: string },
    @Body() body: unknown,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.guestReschedule(params.token, body, meta);
  }

  @Post(':token/proposal/accept')
  @Public()
  @HttpCode(200)
  guestAcceptProposal(
    @Param(new ZodParam(guestTokenParamsSchema)) params: { token: string },
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.guestAcceptProposal(params.token, meta);
  }

  @Post(':token/proposal/decline')
  @Public()
  @HttpCode(200)
  guestDeclineProposal(
    @Param(new ZodParam(guestTokenParamsSchema)) params: { token: string },
    @Body() body: unknown,
    @RequestContext() meta: RequestMeta,
  ) {
    return this.booking.guestDeclineProposal(params.token, body, meta);
  }
}
