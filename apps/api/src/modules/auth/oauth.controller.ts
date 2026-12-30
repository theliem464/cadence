import { Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Public } from '../../common/decorators';
import type { RequestWithContext } from '../../common/http';
import { OAuthService } from './oauth.service';
import { setAuthCookies, setTwofaChallengeCookie } from './cookies';
import type { ClientMeta } from './session.service';

type Authed = { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string };

function clientMeta(req: RequestWithContext): ClientMeta {
  return {
    ip: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    requestId: req.requestId ?? '',
  };
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

@ApiTags('auth')
@Controller('auth/oauth')
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Public()
  @Get('providers')
  providers() {
    return this.oauth.providers();
  }

  @Public()
  @Get(':provider')
  async start(@Param('provider') provider: string, @Res() res: Response): Promise<void> {
    const { authorizeUrl } = await this.oauth.startLogin(provider);
    res.redirect(302, authorizeUrl);
  }

  @Post(':provider/link')
  @HttpCode(200)
  link(@CurrentUser() user: Authed, @Param('provider') provider: string) {
    return this.oauth.startLink(user.id, provider);
  }

  @Public()
  @Get(':provider/callback')
  async callback(
    @Param('provider') provider: string,
    @Query() query: Record<string, unknown>,
    @Req() req: RequestWithContext,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.oauth.callback(
      provider,
      {
        code: queryString(query.code),
        state: queryString(query.state),
        error: queryString(query.error),
      },
      clientMeta(req),
    );
    if (result.tokens) setAuthCookies(res, result.tokens);
    if (result.twofaChallengeToken) setTwofaChallengeCookie(res, result.twofaChallengeToken);
    res.redirect(302, result.redirectUrl);
  }

  @Delete(':provider')
  @HttpCode(200)
  unlink(@CurrentUser() user: Authed, @Param('provider') provider: string, @Req() req: RequestWithContext) {
    return this.oauth.unlink(user, provider, clientMeta(req));
  }
}