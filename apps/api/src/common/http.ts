import { randomUUID } from 'crypto';
import { createHmac, timingSafeEqual } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { CSRF_SECRET } from '../config';

export interface RequestWithContext extends Request {
  requestId?: string;
  user?: { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string };
}

export function requestIdMiddleware(req: RequestWithContext, res: Response, next: NextFunction): void {
  const id = randomUUID();
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
}

/** HMAC-SHA256(sessionId) — CSRF token dạng `${sessionId}.${hmac}`. */
export function signCsrf(sessionId: string): string {
  const mac = createHmac('sha256', CSRF_SECRET()).update(sessionId).digest('hex');
  return `${sessionId}.${mac}`;
}

export function verifyCsrfToken(token: string | undefined): { sessionId: string } | null {
  if (!token || typeof token !== 'string') return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const sessionId = token.slice(0, idx);
  const mac = token.slice(idx + 1);
  const expected = createHmac('sha256', CSRF_SECRET()).update(sessionId).digest('hex');
  const a = Buffer.from(mac, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { sessionId };
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}