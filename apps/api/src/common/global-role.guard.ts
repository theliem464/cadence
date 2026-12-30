import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { GlobalRole } from '@cadence/shared';
import { GLOBAL_ROLES_KEY } from './decorators';
import { ApiError } from './api-error';
import type { RequestWithContext } from './http';

@Injectable()
export class GlobalRoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<GlobalRole[] | undefined>(GLOBAL_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    if (!req.user) throw ApiError.unauthenticated();
    const role = req.user.role;
    const effective: GlobalRole[] = role === 'SUPER_ADMIN' ? ['SUPER_ADMIN', 'ADMIN'] : role === 'ADMIN' ? ['ADMIN'] : ['USER'];
    if (!required.some((r) => effective.includes(r))) throw ApiError.forbidden();
    return true;
  }
}