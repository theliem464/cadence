import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { GlobalRole } from '@cadence/shared';
import { ApiError } from './api-error';
import type { RequestWithContext } from './http';

export const IS_PUBLIC_KEY = 'cadence:isPublic';
export const GLOBAL_ROLES_KEY = 'cadence:globalRoles';

/** Endpoint không yêu cầu access token (vẫn phải qua Origin/CsrfGuard). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Yêu cầu global role tối thiểu (SUPER_ADMIN thỏa ADMIN; ADMIN không thỏa SUPER_ADMIN). */
export const GlobalRoles = (...roles: GlobalRole[]) => SetMetadata(GLOBAL_ROLES_KEY, roles);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<RequestWithContext>();
  if (!req.user) throw ApiError.unauthenticated();
  return req.user;
});

export const RequestContext = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<RequestWithContext>();
  return {
    requestId: req.requestId ?? '',
    ip: req.ip ?? req.socket?.remoteAddress ?? null,
    userAgent: req.headers['user-agent'] ?? null,
    acceptLanguage: req.headers['accept-language'] ?? null,
  };
});
export type RequestMeta = { requestId: string; ip: string | null; userAgent: string | null; acceptLanguage: string | null };