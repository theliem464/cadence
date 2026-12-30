import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  enable2faSchema,
  login2faSchema,
  reauthSchema,
  type Enable2faInput,
  type ReauthInput,
} from '@cadence/shared';
import { CurrentUser, Public } from '../../common/decorators';
import type { RequestWithContext } from '../../common/http';
import { ZodBody } from '../../common/zod.pipe';
import { TwoFactorService } from './twofactor.service';
import { clearTwofaChallengeCookie, setAuthCookies } from './cookies';
import type { ClientMeta } from './session.service';

type Authed = { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string };

function clientMeta(req: RequestWithContext): ClientMeta {
  return {
    ip: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    requestId: req.requestId ?? '',
  };
}

@ApiTags('auth')
@Controller('auth')
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Public()
  @Post('login/2fa')
  @HttpCode(200)
  async login2fa(
    @Body(new ZodBody(login2faSchema)) body: { challengeToken: string; code: string },
    @Req() req: RequestWithContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.twoFactor.login2fa(body, clientMeta(req));
    setAuthCookies(res, result);
    clearTwofaChallengeCookie(res);
    return { user: result.user, csrfToken: result.csrfToken, newLogin: result.newLogin };
  }

  @Post('2fa/setup')
  @HttpCode(200)
  setup(@CurrentUser() user: Authed, @Req() req: RequestWithContext) {
    return this.twoFactor.setup(user, clientMeta(req));
  }

  @Post('2fa/enable')
  @HttpCode(200)
  enable(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(enable2faSchema)) body: Enable2faInput,
    @Req() req: RequestWithContext,
  ) {
    return this.twoFactor.enable(user, body.code, clientMeta(req));
  }

  @Post('2fa/disable')
  @HttpCode(200)
  disable(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(reauthSchema)) body: ReauthInput,
    @Req() req: RequestWithContext,
  ) {
    return this.twoFactor.disable(user, body, clientMeta(req));
  }

  @Post('2fa/recovery-codes/regenerate')
  @HttpCode(200)
  regenerateRecoveryCodes(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(reauthSchema)) body: ReauthInput,
    @Req() req: RequestWithContext,
  ) {
    return this.twoFactor.regenerateRecoveryCodes(user, body, clientMeta(req));
  }
}