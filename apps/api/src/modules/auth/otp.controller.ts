import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { otpRequestSchema, otpVerifySchema, type OtpRequestInput, type OtpVerifyInput } from '@cadence/shared';
import { Public } from '../../common/decorators';
import type { RequestWithContext } from '../../common/http';
import { ZodBody } from '../../common/zod.pipe';
import { setAuthCookies } from './cookies';
import { OtpService } from './otp.service';

@ApiTags('auth')
@Controller('auth/otp')
export class OtpController {
  constructor(private readonly otp: OtpService) {}

  private meta(req: RequestWithContext) {
    return { ip: req.ip ?? req.socket?.remoteAddress ?? null, userAgent: (req.headers['user-agent'] as string | undefined) ?? null, requestId: req.requestId ?? '' };
  }

  @Public()
  @Post('request')
  @HttpCode(202)
  request(@Body(new ZodBody(otpRequestSchema)) body: OtpRequestInput, @Req() req: RequestWithContext) {
    return this.otp.request(body, this.meta(req));
  }

  @Public()
  @Post('verify')
  @HttpCode(200)
  async verify(@Body(new ZodBody(otpVerifySchema)) body: OtpVerifyInput, @Req() req: RequestWithContext, @Res({ passthrough: true }) res: Response) {
    const result = await this.otp.verify(body, this.meta(req));
    if (result.kind === '2fa') return { twoFactorRequired: true, challengeToken: result.challengeToken, methods: result.methods };
    setAuthCookies(res, result.tokens);
    return { user: result.user, csrfToken: result.tokens.csrfToken, isNewUser: result.isNewUser };
  }
}