import type { Response } from 'express';
import { cfg } from '../../config';
import type { IssuedTokens } from './session.service';

/** Thuộc tính cookie xác thực — giữ nguyên đặc tả Phase 1. */
export function cookieBase() {
  return {
    httpOnly: true,
    secure: cfg.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
    ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}),
  };
}

export function setAuthCookies(res: Response, tokens: IssuedTokens): void {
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

export function clearAuthCookies(res: Response): void {
  const opts = { path: '/', ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}) };
  res.clearCookie('access_token', opts);
  res.clearCookie('refresh_token', opts);
  res.clearCookie('csrf_token', opts);
}

/** Cookie challenge 2FA sau OAuth redirect (FE đọc để gửi lên /auth/login/2fa). */
export const TWOFA_CHALLENGE_COOKIE = 'twofa_challenge';

export function setTwofaChallengeCookie(res: Response, challengeToken: string): void {
  res.cookie(TWOFA_CHALLENGE_COOKIE, challengeToken, {
    httpOnly: false,
    secure: cfg.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: 10 * 60 * 1000,
    ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}),
  });
}

export function clearTwofaChallengeCookie(res: Response): void {
  const opts = { path: '/', ...(cfg.cookieDomain ? { domain: cfg.cookieDomain } : {}) };
  res.clearCookie(TWOFA_CHALLENGE_COOKIE, opts);
}