import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import type { GlobalRole } from '@cadence/shared';
import { LIMITS } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { normalizeIp, randomToken, sha256hex } from '../../common/crypto';
import { signCsrf } from '../../common/http';
import { parseUserAgent } from '../../common/user-agent';

export type TwoFactorMethod = 'PASSWORD' | 'OTP' | 'OAUTH_GOOGLE' | 'OAUTH_GITHUB' | 'OAUTH_MICROSOFT';

export interface TwoFactorChallengePayload {
  sub: string;
  typ: '2fa';
  method: TwoFactorMethod;
  jti: string;
}

const TWO_FACTOR_METHODS: readonly TwoFactorMethod[] = ['PASSWORD', 'OTP', 'OAUTH_GOOGLE', 'OAUTH_GITHUB', 'OAUTH_MICROSOFT'];

export interface ClientMeta {
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

export interface IssuedTokens {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
}

const REFRESH_TTL_MS = LIMITS.REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000;
const ACTIVE_TTL_SEC = LIMITS.REFRESH_TOKEN_TTL_DAYS * 24 * 3600;
const ACCESS_TTL_SEC = LIMITS.ACCESS_TOKEN_TTL_SECONDS;

type RotateResult =
  | { kind: 'OK'; sessionId: string; userId: string; role: GlobalRole; refreshToken: string; csrfToken: string; accessToken: string }
  | { kind: 'REUSE'; sessionIds: string[]; userId: string | null }
  | { kind: 'INVALID' };

@Injectable()
export class SessionService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async cacheSession(sessionId: string, userId: string, role: GlobalRole): Promise<void> {
    await this.redis.set(`session:active:${sessionId}`, `${userId}:${role}`, ACTIVE_TTL_SEC);
  }

  async clearSession(sessionId: string): Promise<void> {
    await this.redis.del(`session:active:${sessionId}`);
  }

  private async signAccessToken(userId: string, sessionId: string, role: GlobalRole): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId, sid: sessionId, role, typ: 'access', jti: randomUUID() },
      { expiresIn: ACCESS_TTL_SEC, algorithm: 'HS256' },
    );
  }

  /** Tạo phiên mới + refresh token (lưu hash) + cache Redis + access JWT 15 phút. */
  async createSession(user: { id: string; global_role: GlobalRole }, meta: ClientMeta): Promise<IssuedTokens> {
    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
    const ua = parseUserAgent(meta.userAgent);
    const ip = normalizeIp(meta.ip);
    const refreshRaw = randomToken(48);
    await this.prisma.$transaction(async (tx) => {
      await tx.session.create({
        data: {
          id: sessionId,
          family_id: sessionId,
          user_id: user.id,
          device_name: ua.deviceName,
          browser: ua.browser,
          os: ua.os,
          ip_address: ip,
          user_agent: meta.userAgent ? meta.userAgent.slice(0, 500) : null,
          expires_at: expiresAt,
        },
      });
      await tx.refreshToken.create({
        data: {
          session_id: sessionId,
          family_id: sessionId,
          token_hash: sha256hex(refreshRaw),
          expires_at: expiresAt,
        },
      });
    });
    await this.cacheSession(sessionId, user.id, user.global_role);
    const accessToken = await this.signAccessToken(user.id, sessionId, user.global_role);
    return { sessionId, accessToken, refreshToken: refreshRaw, csrfToken: signCsrf(sessionId) };
  }

  /** Tạo JWT challenge 2FA (10 phút) — chỉ dùng sau khi đã xác thực bước 1 (mật khẩu / OAuth). */
  async createTwoFactorChallenge(userId: string, method: TwoFactorMethod): Promise<string> {
    return this.jwt.signAsync(
      { sub: userId, typ: '2fa', method, jti: randomUUID() },
      { expiresIn: 600, algorithm: 'HS256' },
    );
  }

  /** Xác minh chữ ký + hạn + typ của challenge token; trả null nếu không hợp lệ. */
  async verifyTwoFactorChallenge(token: string | undefined): Promise<TwoFactorChallengePayload | null> {
    if (!token) return null;
    try {
      const payload = await this.jwt.verifyAsync<TwoFactorChallengePayload>(token, { algorithms: ['HS256'] });
      if (payload.typ !== '2fa' || !payload.sub) return null;
      if (!TWO_FACTOR_METHODS.includes(payload.method)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  /**
   * Xoay vòng refresh token. Phát hiện token đã dùng/bị thu hồi bị dùng lại → thu hồi cả chuỗi (family).
   * Toàn bộ thao tác trong 1 transaction + khóa dòng token (FOR UPDATE).
   */
  async rotateRefresh(refreshRaw: string, csrfSessionId: string, meta: ClientMeta): Promise<IssuedTokens & { userId: string; role: GlobalRole }> {
    const hash = sha256hex(refreshRaw);
    const result: RotateResult = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          session_id: string;
          family_id: string;
          expires_at: Date;
          used_at: Date | null;
          revoked_at: Date | null;
          user_id: string;
        }>
      >`
        SELECT rt.id, rt.session_id, rt.family_id, rt.expires_at, rt.used_at, rt.revoked_at, s.user_id
        FROM refresh_tokens rt
        JOIN sessions s ON s.id = rt.session_id
        WHERE rt.token_hash = ${hash}
        FOR UPDATE OF rt
      `;
      const token = rows[0];
      if (!token || token.session_id !== csrfSessionId) return { kind: 'INVALID' } as const;

      // Chỉ token ĐÃ ĐƯỢC XOAY VÒNG (used_at) mà bị dùng lại mới là tấn công reuse → thu hồi cả family.
      // Token đã bị thu hồi (revoked_at, ví dụ do logout/đổi mật khẩu) chỉ là token không hợp lệ.
      if (token.revoked_at) return { kind: 'INVALID' } as const;
      if (token.used_at) {
        const sessions = await tx.session.findMany({ where: { family_id: token.family_id }, select: { id: true } });
        const now = new Date();
        await tx.session.updateMany({
          where: { family_id: token.family_id, revoked_at: null },
          data: { revoked_at: now, revoke_reason: 'refresh_reuse' },
        });
        await tx.refreshToken.updateMany({
          where: { family_id: token.family_id, revoked_at: null },
          data: { revoked_at: now },
        });
        return { kind: 'REUSE', sessionIds: sessions.map((s) => s.id), userId: token.user_id } as const;
      }

      if (token.expires_at.getTime() <= Date.now()) return { kind: 'INVALID' } as const;

      const session = await tx.session.findUnique({ where: { id: token.session_id } });
      if (!session || session.revoked_at || session.expires_at.getTime() <= Date.now()) return { kind: 'INVALID' } as const;

      const user = await tx.user.findUnique({ where: { id: session.user_id } });
      if (!user || user.deleted_at || user.status !== 'ACTIVE') return { kind: 'INVALID' } as const;

      const newId = randomUUID();
      const newRaw = randomToken(48);
      const newExpires = new Date(Date.now() + REFRESH_TTL_MS);
      const now = new Date();
      await tx.refreshToken.create({
        data: {
          id: newId,
          session_id: session.id,
          family_id: token.family_id,
          token_hash: sha256hex(newRaw),
          parent_id: token.id,
          expires_at: newExpires,
        },
      });
      // Tạo token mới trước rồi mới trỏ replaced_by_id (FK tự tham chiếu)
      await tx.refreshToken.update({ where: { id: token.id }, data: { used_at: now, replaced_by_id: newId } });
      await tx.session.update({
        where: { id: session.id },
        data: {
          expires_at: newExpires,
          last_active_at: now,
          ip_address: normalizeIp(meta.ip) ?? session.ip_address,
        },
      });
      return {
        kind: 'OK',
        sessionId: session.id,
        userId: user.id,
        role: user.global_role,
        refreshToken: newRaw,
        csrfToken: signCsrf(session.id),
        accessToken: '',
      } as const;
    });

    if (result.kind === 'REUSE') {
      for (const sid of result.sessionIds) await this.clearSession(sid);
      await this.audit.log({
        actorId: result.userId,
        action: 'auth.refresh_reuse_detected',
        resourceType: 'user',
        resourceId: result.userId,
        changes: { revokedSessions: result.sessionIds.length },
        ...meta,
      });
      this.logger.warn(`Refresh token reuse detected — family revoked (sessions=${result.sessionIds.length})`);
      throw ApiError.unauthenticated('REFRESH_REUSE_DETECTED');
    }
    if (result.kind === 'INVALID') throw ApiError.unauthenticated('REFRESH_TOKEN_INVALID');

    await this.cacheSession(result.sessionId, result.userId, result.role);
    const accessToken = await this.signAccessToken(result.userId, result.sessionId, result.role);
    await this.audit.log({
      actorId: result.userId,
      actorRole: result.role,
      action: 'auth.refresh',
      resourceType: 'session',
      resourceId: result.sessionId,
      ...meta,
    });
    return {
      sessionId: result.sessionId,
      accessToken,
      refreshToken: result.refreshToken,
      csrfToken: result.csrfToken,
      userId: result.userId,
      role: result.role,
    };
  }

  async revokeSession(sessionId: string, reason: string): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({ where: { id: sessionId, revoked_at: null }, data: { revoked_at: now, revoke_reason: reason } });
      await tx.refreshToken.updateMany({ where: { session_id: sessionId, revoked_at: null }, data: { revoked_at: now } });
    });
    await this.clearSession(sessionId);
  }

  /** Thu hồi mọi phiên của user (trừ phiên hiện tại nếu được chỉ định). Trả về số phiên bị thu hồi. */
  async revokeAllForUser(userId: string, reason: string, exceptSessionId?: string): Promise<number> {
    const where = { user_id: userId, revoked_at: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) };
    const sessions = await this.prisma.session.findMany({ where, select: { id: true } });
    if (sessions.length === 0) return 0;
    const ids = sessions.map((s) => s.id);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({ where: { id: { in: ids }, revoked_at: null }, data: { revoked_at: now, revoke_reason: reason } });
      await tx.refreshToken.updateMany({ where: { session_id: { in: ids }, revoked_at: null }, data: { revoked_at: now } });
    });
    for (const id of ids) await this.clearSession(id);
    return ids.length;
  }
}