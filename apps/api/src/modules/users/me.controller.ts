import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  deleteMeSchema,
  idParamSchema,
  paginationShape,
  updateMeSchema,
  updatePreferencesSchema,
  type UpdateMeInput,
  type UpdatePreferencesInput,
} from '@cadence/shared';
import { cfg } from '../../config';
import { CurrentUser, RequestContext, type RequestMeta } from '../../common/decorators';
import { ZodBody, ZodParam, ZodQuery } from '../../common/zod.pipe';
import { MeService } from './me.service';
import type { ClientMeta } from '../auth/session.service';

const paginationQuerySchema = z.object({ ...paginationShape }).strict();
const ParamId = () => Param(new ZodParam(idParamSchema));

type Authed = { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string };

function meta(req: RequestMeta): ClientMeta {
  return { ip: req.ip, userAgent: req.userAgent, requestId: req.requestId };
}

@ApiTags('me')
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  getMe(@CurrentUser() user: Authed) {
    return this.me.getMe(user.id);
  }

  @Patch()
  updateMe(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(updateMeSchema)) body: UpdateMeInput,
    @RequestContext() req: RequestMeta,
  ) {
    return this.me.updateMe(user, body, meta(req));
  }

  @Get('preferences')
  getPreferences(@CurrentUser() user: Authed) {
    return this.me.getPreferences(user.id);
  }

  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(updatePreferencesSchema)) body: UpdatePreferencesInput,
    @RequestContext() req: RequestMeta,
  ) {
    return this.me.updatePreferences(user, body, meta(req));
  }

  @Get('sessions')
  listSessions(
    @CurrentUser() user: Authed,
    @Query(new ZodQuery(paginationQuerySchema)) query: { cursor?: string; limit: number },
  ) {
    return this.me.listSessions(user.id, user.sessionId, query);
  }

  @Delete('sessions/:id')
  revokeSession(
    @CurrentUser() user: Authed,
    @ParamId() params: { id: string },
    @RequestContext() req: RequestMeta,
  ) {
    return this.me.revokeSession(user, params.id, meta(req));
  }

  @Delete('sessions')
  revokeOtherSessions(@CurrentUser() user: Authed, @RequestContext() req: RequestMeta) {
    return this.me.revokeOtherSessions(user, meta(req));
  }

  @Get('login-logs')
  loginLogs(
    @CurrentUser() user: Authed,
    @Query(new ZodQuery(paginationQuerySchema)) query: { cursor?: string; limit: number },
  ) {
    return this.me.listLoginLogs(user.id, query);
  }

  @Delete()
  @HttpCode(200)
  async deleteAccount(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(deleteMeSchema)) body: { password?: string },
    @RequestContext() req: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.me.deleteAccount(user, body.password, meta(req));
    const opts = { path: '/', ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}) };
    res.clearCookie('access_token', opts);
    res.clearCookie('refresh_token', opts);
    res.clearCookie('csrf_token', opts);
    return result;
  }
}