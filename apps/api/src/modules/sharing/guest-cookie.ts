import { createHmac } from 'crypto';
import type { Request, Response } from 'express';
import { cfg } from '../../config';
import { safeEqual } from '../../common/http';

export const SHARE_GUEST_COOKIE = 'share_guest';
export const GUEST_TTL_SECONDS = 12 * 3600;

export interface GuestCookiePayload {
  lid: string;
  gid: string;
  pw: boolean;
  exp: number;
}

function sign(data: string): string {
  return createHmac('sha256', `${cfg.jwtAccessSecret}:share-guest`).update(data).digest('hex');
}

export function signGuestPayload(payload: GuestCookiePayload): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${data}.${sign(data)}`;
}

export function readGuestCookie(req: Request): GuestCookiePayload | null {
  const raw = req.cookies?.[SHARE_GUEST_COOKIE];
  if (!raw || typeof raw !== 'string') return null;
  const idx = raw.lastIndexOf('.');
  if (idx <= 0) return null;
  const data = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  if (!safeEqual(sig, sign(data))) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as GuestCookiePayload;
    if (!payload.lid || !payload.gid || typeof payload.pw !== 'boolean' || typeof payload.exp !== 'number') return null;
    if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function writeGuestCookie(res: Response, payload: GuestCookiePayload): void {
  res.cookie(SHARE_GUEST_COOKIE, signGuestPayload(payload), {
    httpOnly: true,
    secure: cfg.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: (payload.exp - Math.floor(Date.now() / 1000)) * 1000,
  });
}