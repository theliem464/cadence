import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { cfg } from '../config';
import { ApiError } from './api-error';
import { safeEqual, verifyCsrfToken, type RequestWithContext } from './http';

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Các endpoint công khai không có phiên cookie nên chỉ cần kiểm tra Origin (không cần CSRF token). */
const CSRF_EXEMPT_SUFFIXES = [
  '/auth/register',
  '/auth/login',
  '/auth/otp/request',
  '/auth/otp/verify',
  '/auth/password/forgot',
  '/auth/password/reset',
  '/auth/verify-email',
  '/auth/verify-email/resend',
];
// Khách công khai (public share / public booking) không có phiên đăng nhập & không có csrf_token:
// các endpoint dưới /public/ chỉ được bảo vệ bằng kiểm tra Origin + rate limit, và không bao giờ
// hành động thay cho tài khoản đang đăng nhập (danh tính guest đến từ cookie share riêng).

/**
 * Guard toàn cục thứ nhất:
 *  1) Mọi request thay đổi dữ liệu phải có Origin (hoặc Referer) thuộc allowlist.
 *  2) Request dùng phiên cookie phải có X-CSRF-Token khớp cookie csrf_token và chữ ký HMAC hợp lệ.
 */
@Injectable()
export class OriginCsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    if (!UNSAFE.has(req.method.toUpperCase())) return true;

    const origin = this.resolveOrigin(req);
    if (!origin || !cfg.corsOrigins.includes(origin)) {
      throw ApiError.forbidden('ORIGIN_NOT_ALLOWED');
    }

    if (this.isCsrfExempt(req.path)) return true;

    const cookieToken = req.cookies?.csrf_token as string | undefined;
    const headerToken = req.headers['x-csrf-token'];
    if (!cookieToken || typeof headerToken !== 'string' || !safeEqual(cookieToken, headerToken)) {
      throw ApiError.forbidden('CSRF_TOKEN_INVALID');
    }
    if (!verifyCsrfToken(cookieToken)) throw ApiError.forbidden('CSRF_TOKEN_INVALID');
    return true;
  }

  private resolveOrigin(req: Request): string | null {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) return origin;
    const referer = req.headers.referer;
    if (typeof referer === 'string') {
      try {
        return new URL(referer).origin;
      } catch {
        return null;
      }
    }
    return null;
  }

  private isCsrfExempt(path: string): boolean {
    const p = path.replace(/\/+$/, '');
    if (p.includes('/public/')) return true;
    // Presigned URL mô phỏng của driver lưu trữ local (bảo vệ bằng chữ ký HMAC trong token, không dùng phiên)
    if (p.includes('/storage/local/')) return true;
    return CSRF_EXEMPT_SUFFIXES.some((suffix) => p === suffix || p.endsWith(suffix) || p.includes(`${suffix}/`));
  }
}