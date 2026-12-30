import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type ChangePasswordInput,
  type LoginInput,
  type RegisterInput,
  type ResetPasswordInput,
} from '@cadence/shared';
import { cfg } from '../../config';
import { ApiError } from '../../common/api-error';
import { CurrentUser, Public } from '../../common/decorators';
import { verifyCsrfToken, type RequestWithContext } from '../../common/http';
import { ZodBody } from '../../common/zod.pipe';
import { AuthService } from './auth.service';
import type { ClientMeta, IssuedTokens } from './session.service';

type Authed = { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string };

function clientMeta(req: RequestWithContext): ClientMeta {
  return {
    ip: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    requestId: req.requestId ?? '',
  };
}

function cookieBase() {
  return {
    httpOnly: true,
    secure: cfg.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
    ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}),
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  private setAuthCookies(res: Response, tokens: IssuedTokens): void {
    res.cookie('access_token', tokens.accessToken, {
      ...cookieBase(),
      maxAge: 15 * 60 * 1000,
    });
    res.cookie('refresh_token', tokens.refreshToken, {
      ...cookieBase(),
      maxAge: 30 * 24 * 3600 * 1000,
    });
    res.cookie('csrf_token', tokens.csrfToken, {
      ...cookieBase(),
      httpOnly: false, // FE đọc để gửi header X-CSRF-Token
      maxAge: 30 * 24 * 3600 * 1000,
    });
  }

  private clearAuthCookies(res: Response): void {
    const opts = { path: '/', ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}) };
    res.clearCookie('access_token', opts);
    res.clearCookie('refresh_token', opts);
    res.clearCookie('csrf_token', opts);
  }

  @Public()
  @Get('csrf')
  csrf(@Req() req: RequestWithContext) {
    return this.auth.getCsrf(req.cookies?.csrf_token);
  }

  @Public()
  @Post('register')
  @HttpCode(201)
  async register(
    @Body(new ZodBody(registerSchema)) body: RegisterInput,
    @Req() req: RequestWithContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.register(body, clientMeta(req));
    this.setAuthCookies(res, result);
    return { user: result.user, newLogin: result.newLogin, csrfToken: result.csrfToken };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodBody(loginSchema)) body: LoginInput,
    @Req() req: RequestWithContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(body, clientMeta(req));
    this.setAuthCookies(res, result);
    return { user: result.user, newLogin: result.newLogin, csrfToken: result.csrfToken };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: RequestWithContext, @Res({ passthrough: true }) res: Response) {
    const csrf = verifyCsrfToken(req.cookies?.csrf_token);
    if (!csrf) throw ApiError.forbidden('CSRF_TOKEN_INVALID');
    const result = await this.auth.refresh(req.cookies?.refresh_token, csrf.sessionId, clientMeta(req));
    this.setAuthCookies(res, result);
    return { user: result.user, csrfToken: result.csrfToken };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @CurrentUser() user: Authed,
    @Req() req: RequestWithContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.logout(user, clientMeta(req));
    this.clearAuthCookies(res);
    return result;
  }

  @Public()
  @Post('verify-email')
  @HttpCode(200)
  verifyEmail(@Body(new ZodBody(verifyEmailSchema)) body: { token: string }, @Req() req: RequestWithContext) {
    return this.auth.verifyEmail(body.token, clientMeta(req));
  }

  @Public()
  @Post('verify-email/resend')
  @HttpCode(202)
  resendVerification(@Body(new ZodBody(resendVerificationSchema)) body: { email: string }, @Req() req: RequestWithContext) {
    return this.auth.resendVerification(body.email, clientMeta(req));
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  forgotPassword(@Body(new ZodBody(forgotPasswordSchema)) body: { email: string }, @Req() req: RequestWithContext) {
    return this.auth.forgotPassword(body.email, clientMeta(req));
  }

  @Public()
  @Post('password/reset')
  @HttpCode(200)
  resetPassword(@Body(new ZodBody(resetPasswordSchema)) body: ResetPasswordInput, @Req() req: RequestWithContext) {
    return this.auth.resetPassword(body.token, body.newPassword, clientMeta(req));
  }

  @Post('password/change')
  @HttpCode(200)
  changePassword(
    @CurrentUser() user: Authed,
    @Body(new ZodBody(changePasswordSchema)) body: ChangePasswordInput,
    @Req() req: RequestWithContext,
  ) {
    return this.auth.changePassword(user, body, clientMeta(req));
  }
}