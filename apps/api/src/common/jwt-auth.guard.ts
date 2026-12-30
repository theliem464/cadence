import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { GlobalRole } from '@cadence/shared';
import { RedisService } from '../infra/redis.service';
import { ApiError } from './api-error';
import { IS_PUBLIC_KEY } from './decorators';
import { safeEqual, type RequestWithContext } from './http';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  role: GlobalRole;
  typ: 'access';
}

/**
 * Guard toàn cục thứ hai: xác thực access token (cookie HttpOnly hoặc Bearer) và
 * kiểm tra trạng thái phiên trong Redis (bị thu hồi / user bị khóa / đổi mật khẩu → 401 ngay).
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]) === true;

    const token = this.extractToken(req);
    if (!token) {
      if (isPublic) return true;
      throw ApiError.unauthenticated();
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      if (payload.typ !== 'access' || !payload.sub || !payload.sid) throw new Error('bad payload');
    } catch (err) {
      if (isPublic) return true;
      const expired = (err as { name?: string })?.name === 'TokenExpiredError';
      throw ApiError.unauthenticated(expired ? 'TOKEN_EXPIRED' : 'UNAUTHENTICATED');
    }

    const active = await this.redis.get(`session:active:${payload.sid}`);
    if (!active) {
      if (isPublic) return true;
      // Phiên đã bị thu hồi/hết hạn hoặc user bị khóa/đổi mật khẩu
      throw ApiError.unauthenticated('TOKEN_EXPIRED');
    }
    const [userId, role] = active.split(':');
    if (userId !== payload.sub || !role) {
      if (isPublic) return true;
      throw ApiError.unauthenticated('TOKEN_EXPIRED');
    }

    req.user = { id: userId, role: role as GlobalRole, sessionId: payload.sid };

    // CSRF token phải gắn đúng phiên đang xác thực (chống dùng token phiên khác)
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const csrf = req.cookies?.csrf_token as string | undefined;
      if (csrf && csrf.includes('.')) {
        const sid = csrf.slice(0, csrf.lastIndexOf('.'));
        if (!safeEqual(sid, payload.sid)) throw ApiError.forbidden('CSRF_TOKEN_INVALID');
      }
    }
    return true;
  }

  private extractToken(req: RequestWithContext): string | null {
    const cookie = req.cookies?.access_token;
    if (typeof cookie === 'string' && cookie.length > 0) return cookie;
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);
    return null;
  }
}