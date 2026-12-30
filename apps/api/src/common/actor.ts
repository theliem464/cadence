import type { GlobalRole } from '@cadence/shared';
import type { RequestMeta } from './decorators';

export interface Actor {
  id: string;
  role: GlobalRole;
  sessionId?: string;
}

export interface ActorMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

export function toActorMeta(meta: RequestMeta): ActorMeta {
  return { ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
}

export type ImpactUser = { userId: string; displayName: string | null; email: string | null };
export type MoveImpact = { loses: ImpactUser[]; gains: ImpactUser[] };