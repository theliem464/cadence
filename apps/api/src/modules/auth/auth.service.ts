import { Injectable, Logger } from '@nestjs/common';
import argon2 from 'argon2';
import { Prisma } from '@cadence/db';
import {
  LIMITS,
  type ChangePasswordInput,
  type LoginInput,
  type RegisterInput,
} from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RateLimitService } from '../../infra/rate-limit.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';
import { MailService } from '../../infra/mail.service';
import { adminPasswordLinkTemplate, resetPasswordTemplate, verifyEmailTemplate } from '../../infra/mail-templates';
import { ApiError } from '../../common/api-error';
import { normalizeIp, randomToken, sha256hex } from '../../common/crypto';
import { parseUserAgent } from '../../common/user-agent';
import { SessionService, type ClientMeta, type IssuedTokens } from './session.service';
import { NotificationsService } from '../notifications/notifications.service';
import { toPublicUser, type PublicUser } from '../users/user.mapper';

// Argon2id đúng đặc tả: m = 19 MiB, t = 2, p = 1
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('timing-equalizer-not-a-real-password');
  return dummyHashPromise;
}

export interface LoginResult extends IssuedTokens {
  user: PublicUser;
  newLogin: { isNewIp: boolean; isNewDevice: boolean };
}

export interface TwoFactorChallengeResult {
  twoFactorRequired: true;
  challengeToken: string;
  methods: ['totp', 'recovery_code'];
}

export type LoginOutcome = LoginResult | TwoFactorChallengeResult;

export function isTwoFactorChallenge(result: LoginOutcome): result is TwoFactorChallengeResult {
  return 'twoFactorRequired' in result;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------ register
  async register(input: RegisterInput, meta: ClientMeta): Promise<LoginResult> {
    await this.rateLimit.enforce([
      { bucket: 'register:ip', subject: meta.ip ?? 'unknown', limit: 10, windowSec: 3600 },
    ]);
    const enabled = await this.settings.get<boolean>('registration_enabled');
    if (!enabled) throw ApiError.unprocessable('REGISTRATION_DISABLED');

    const email = input.email.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw ApiError.conflict('EMAIL_TAKEN');

    const passwordHash = await hashPassword(input.password);
    const quota = await this.settings.get<number>('default_storage_quota_bytes');
    const timezone = input.timezone ?? 'Asia/Ho_Chi_Minh';
    const locale = input.locale ?? 'vi';

    let user;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email,
            password_hash: passwordHash,
            display_name: input.displayName,
            storage_quota_bytes: BigInt(quota),
          },
        });
        await tx.userPreference.create({
          data: { user_id: created.id, timezone, locale, date_format: 'DD/MM/YYYY', time_format: '24h', week_start: 'Mon' },
        });
        // Mỗi user có sẵn 1 calendar mặc định
        await tx.calendar.create({
          data: {
            owner_id: created.id,
            name: locale === 'en' ? 'Personal' : 'Cá nhân',
            timezone,
            is_default: true,
          },
        });
        return created;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw ApiError.conflict('EMAIL_TAKEN');
      }
      throw err;
    }

    await this.issueVerificationEmail(user.id, user.email!, user.display_name);
    const tokens = await this.sessions.createSession(user, meta);
    const now = new Date();
    await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: now } });
    await this.prisma.loginLog.create({
      data: {
        user_id: user.id,
        email_attempted: email,
        success: true,
        method: 'PASSWORD',
        ip_address: normalizeIp(meta.ip),
        device_name: parseUserAgent(meta.userAgent).deviceName,
        browser: parseUserAgent(meta.userAgent).browser,
        os: parseUserAgent(meta.userAgent).os,
      },
    });
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.register',
      resourceType: 'user',
      resourceId: user.id,
      ...meta,
    });
    return { user: toPublicUser(user), ...tokens, newLogin: { isNewIp: false, isNewDevice: false } };
  }

  // ------------------------------------------------------------------ login
  async login(input: LoginInput, meta: ClientMeta): Promise<LoginOutcome> {
    const identifier = input.identifier.trim();
    const acctKey = identifier.toLowerCase();
    await this.rateLimit.enforce([
      { bucket: 'login:ip', subject: meta.ip ?? 'unknown', limit: 60, windowSec: 900 },
      { bucket: 'login:acct', subject: acctKey, limit: 10, windowSec: 900 },
    ]);

    const isEmail = identifier.includes('@');
    const user = isEmail
      ? await this.prisma.user.findUnique({ where: { email: identifier.toLowerCase() } })
      : await this.prisma.user.findUnique({ where: { phone: normalizePhone(identifier) } });

    const ua = parseUserAgent(meta.userAgent);
    const ip = normalizeIp(meta.ip);
    const logFailure = async (userId: string | null, reason: string) => {
      await this.prisma.loginLog.create({
        data: {
          user_id: userId,
          email_attempted: isEmail ? identifier.toLowerCase() : null,
          success: false,
          method: 'PASSWORD',
          ip_address: ip,
          device_name: ua.deviceName,
          browser: ua.browser,
          os: ua.os,
          failure_reason: reason,
        },
      });
    };

    if (!user || !user.password_hash) {
      // Giả lập kiểm tra hash để giảm lệch thời gian (timing) giữa tài khoản tồn tại/không tồn tại
      await argon2.verify(await getDummyHash(), input.password).catch(() => false);
      await logFailure(user?.id ?? null, 'unknown_account');
      throw ApiError.unauthenticated('INVALID_CREDENTIALS');
    }
    if (user.deleted_at) {
      await logFailure(user.id, 'deleted');
      throw ApiError.unauthenticated('INVALID_CREDENTIALS');
    }
    if (user.status === 'LOCKED') {
      await logFailure(user.id, 'locked');
      throw ApiError.forbidden('ACCOUNT_LOCKED');
    }
    if (user.status === 'DISABLED') {
      await logFailure(user.id, 'disabled');
      throw ApiError.forbidden('ACCOUNT_DISABLED');
    }
    if (user.status === 'PENDING_DELETION') {
      await logFailure(user.id, 'pending_deletion');
      throw ApiError.forbidden('ACCOUNT_PENDING_DELETION');
    }

    const ok = await argon2.verify(user.password_hash, input.password).catch(() => false);
    if (!ok) {
      await logFailure(user.id, 'bad_password');
      throw ApiError.unauthenticated('INVALID_CREDENTIALS');
    }

    // Bật 2FA TOTP → chưa tạo phiên/cookie, chỉ phát challenge JWT (10 phút)
    const totpRows = await this.prisma.$queryRaw<Array<{ enabled_at: Date | null }>>`
      SELECT enabled_at FROM totp_secrets WHERE user_id = ${user.id}::uuid LIMIT 1`;
    if (totpRows[0]?.enabled_at) {
      const challengeToken = await this.sessions.createTwoFactorChallenge(user.id, 'PASSWORD');
      return { twoFactorRequired: true, challengeToken, methods: ['totp', 'recovery_code'] };
    }

    // Cảnh báo IP / thiết bị mới: so với lịch sử đăng nhập thành công trước đó
    const prev = await this.prisma.loginLog.findMany({
      where: { user_id: user.id, success: true },
      select: { ip_address: true, device_name: true },
      orderBy: { created_at: 'desc' },
      take: 200,
    });
    const isNewIp = prev.length > 0 && !prev.some((p) => p.ip_address === ip);
    const isNewDevice = prev.length > 0 && !prev.some((p) => p.device_name === ua.deviceName);

    const tokens = await this.sessions.createSession(user, meta);
    await this.prisma.loginLog.create({
      data: {
        user_id: user.id,
        email_attempted: isEmail ? identifier.toLowerCase() : null,
        success: true,
        method: 'PASSWORD',
        ip_address: ip,
        device_name: ua.deviceName,
        browser: ua.browser,
        os: ua.os,
        is_new_ip: isNewIp,
        is_new_device: isNewDevice,
      },
    });
    const updated = await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
    await this.rateLimit.reset('login:acct', acctKey);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
      changes: { isNewIp, isNewDevice, browser: ua.browser, os: ua.os },
      ...meta,
    });
    // Cảnh báo bảo mật khi đăng nhập từ IP/thiết bị mới: luôn gửi (bỏ qua công tắc & giờ yên tĩnh)
    if (isNewIp || isNewDevice) {
      await this.notifications.notify({
        userId: user.id,
        type: 'SECURITY_ALERT',
        title: 'Cảnh báo đăng nhập từ IP/thiết bị mới',
        body: `Tài khoản của bạn vừa đăng nhập từ ${ua.deviceName}${isNewIp ? ' — IP mới' : ''}${isNewDevice ? ' — thiết bị mới' : ''}. Nếu không phải bạn, hãy đổi mật khẩu và thu hồi các phiên đăng nhập.`,
        data: { isNewIp, isNewDevice, url: '/settings' },
        isSecurity: true,
        dedupeKey: `security-login:${user.id}:${Date.now()}`,
        email: true,
      });
    }
    return { user: toPublicUser(updated), ...tokens, newLogin: { isNewIp, isNewDevice } };
  }

  // ------------------------------------------------------------------ refresh
  async refresh(refreshRaw: string | undefined, csrfSessionId: string, meta: ClientMeta): Promise<LoginResult> {
    if (!refreshRaw) throw ApiError.unauthenticated('REFRESH_TOKEN_INVALID');
    const rotated = await this.sessions.rotateRefresh(refreshRaw, csrfSessionId, meta);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: rotated.userId } });
    return {
      user: toPublicUser(user),
      sessionId: rotated.sessionId,
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      csrfToken: rotated.csrfToken,
      newLogin: { isNewIp: false, isNewDevice: false },
    };
  }

  // ------------------------------------------------------------------ logout
  async logout(user: { id: string; sessionId: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER' }, meta: ClientMeta): Promise<{ ok: true }> {
    await this.sessions.revokeSession(user.sessionId, 'logout');
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.logout',
      resourceType: 'session',
      resourceId: user.sessionId,
      ...meta,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ email verification
  async issueVerificationEmail(userId: string, email: string, displayName: string): Promise<void> {
    const raw = randomToken(32);
    const expiresAt = new Date(Date.now() + LIMITS.EMAIL_VERIFY_TTL_HOURS * 3600 * 1000);
    await this.prisma.verificationToken.create({
      data: { user_id: userId, type: 'EMAIL_VERIFY', token_hash: sha256hex(raw), expires_at: expiresAt },
    });
    const link = `${this.publicWebUrl()}/verify-email?token=${encodeURIComponent(raw)}`;
    try {
      await this.mail.send({ to: email, ...verifyEmailTemplate(link, displayName) });
    } catch (err) {
      this.logger.error(`Không gửi được email xác thực: ${(err as Error).message}`);
    }
  }

  private publicWebUrl(): string {
    return (process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
  }

  async verifyEmail(token: string, meta: ClientMeta): Promise<{ verified: true }> {
    await this.rateLimit.enforce([{ bucket: 'verify-email:ip', subject: meta.ip ?? 'unknown', limit: 30, windowSec: 900 }]);
    const vt = await this.prisma.verificationToken.findUnique({ where: { token_hash: sha256hex(token) } });
    if (!vt || vt.type !== 'EMAIL_VERIFY' || vt.used_at || vt.expires_at.getTime() <= Date.now()) {
      throw ApiError.badRequest('TOKEN_INVALID_OR_EXPIRED');
    }
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.verificationToken.updateMany({ where: { id: vt.id, used_at: null }, data: { used_at: now } });
      if (claimed.count === 0) return false;
      const user = await tx.user.findUnique({ where: { id: vt.user_id } });
      if (!user || user.deleted_at) return false;
      if (!user.email_verified_at) {
        await tx.user.update({ where: { id: user.id }, data: { email_verified_at: now } });
      }
      return true;
    });
    if (!result) throw ApiError.badRequest('TOKEN_INVALID_OR_EXPIRED');
    await this.audit.log({ actorId: vt.user_id, action: 'auth.email_verified', resourceType: 'user', resourceId: vt.user_id, ...meta });
    return { verified: true };
  }

  async resendVerification(emailInput: string, meta: ClientMeta): Promise<{ ok: true }> {
    await this.rateLimit.enforce([
      { bucket: 'verify-resend:ip', subject: meta.ip ?? 'unknown', limit: 10, windowSec: 900 },
      { bucket: 'verify-resend:acct', subject: emailInput.toLowerCase(), limit: 3, windowSec: 900 },
    ]);
    const user = await this.prisma.user.findUnique({ where: { email: emailInput.toLowerCase() } });
    if (user && !user.deleted_at && user.email && !user.email_verified_at) {
      await this.issueVerificationEmail(user.id, user.email, user.display_name);
    }
    return { ok: true };
  }

  // ------------------------------------------------------------------ password reset
  async forgotPassword(emailInput: string, meta: ClientMeta): Promise<{ ok: true }> {
    const email = emailInput.toLowerCase();
    await this.rateLimit.enforce([
      { bucket: 'forgot:ip', subject: meta.ip ?? 'unknown', limit: 15, windowSec: 3600 },
      { bucket: 'forgot:acct', subject: email, limit: 5, windowSec: 3600 },
    ]);
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Luôn trả 202; chỉ gửi thư nếu tài khoản tồn tại & đang hoạt động
    if (user && !user.deleted_at && user.status === 'ACTIVE' && user.email) {
      await this.createPasswordResetTokenAndSend(user.id, user.email, user.display_name);
      await this.audit.log({
        action: 'auth.password_reset_requested',
        resourceType: 'user',
        resourceId: user.id,
        targetUserId: user.id,
        ...meta,
      });
    }
    return { ok: true };
  }

  async createPasswordResetTokenAndSend(userId: string, email: string, displayName: string): Promise<void> {
    const raw = randomToken(32);
    await this.prisma.verificationToken.create({
      data: {
        user_id: userId,
        type: 'PASSWORD_RESET',
        token_hash: sha256hex(raw),
        expires_at: new Date(Date.now() + LIMITS.PASSWORD_RESET_TTL_MINUTES * 60 * 1000),
      },
    });
    const link = `${this.publicWebUrl()}/reset-password?token=${encodeURIComponent(raw)}`;
    try {
      await this.mail.send({ to: email, ...resetPasswordTemplate(link, displayName) });
    } catch (err) {
      this.logger.error(`Không gửi được email đặt lại mật khẩu: ${(err as Error).message}`);
    }
  }

  async sendAdminPasswordLink(userId: string, email: string, displayName: string): Promise<void> {
    const raw = randomToken(32);
    await this.prisma.verificationToken.create({
      data: {
        user_id: userId,
        type: 'PASSWORD_RESET',
        token_hash: sha256hex(raw),
        expires_at: new Date(Date.now() + LIMITS.PASSWORD_RESET_TTL_MINUTES * 60 * 1000),
      },
    });
    const link = `${this.publicWebUrl()}/reset-password?token=${encodeURIComponent(raw)}`;
    await this.mail.send({ to: email, ...adminPasswordLinkTemplate(link, displayName) });
  }

  async resetPassword(token: string, newPassword: string, meta: ClientMeta): Promise<{ ok: true }> {
    await this.rateLimit.enforce([
      { bucket: 'reset:ip', subject: meta.ip ?? 'unknown', limit: 30, windowSec: 3600 },
      { bucket: 'reset:token', subject: sha256hex(token), limit: 10, windowSec: 3600 },
    ]);
    const vt = await this.prisma.verificationToken.findUnique({ where: { token_hash: sha256hex(token) } });
    if (!vt || vt.type !== 'PASSWORD_RESET' || vt.used_at || vt.expires_at.getTime() <= Date.now()) {
      throw ApiError.badRequest('TOKEN_INVALID_OR_EXPIRED');
    }
    const user = await this.prisma.user.findUnique({ where: { id: vt.user_id } });
    if (!user || user.deleted_at || user.status !== 'ACTIVE') throw ApiError.badRequest('TOKEN_INVALID_OR_EXPIRED');

    const newHash = await hashPassword(newPassword);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.verificationToken.updateMany({ where: { id: vt.id, used_at: null }, data: { used_at: now } });
      if (claimed.count === 0) throw ApiError.badRequest('TOKEN_INVALID_OR_EXPIRED');
      await tx.user.update({ where: { id: user.id }, data: { password_hash: newHash, password_changed_at: now } });
    });
    const revoked = await this.sessions.revokeAllForUser(user.id, 'password_reset');
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.password_reset',
      resourceType: 'user',
      resourceId: user.id,
      targetUserId: user.id,
      changes: { revokedSessions: revoked },
      ...meta,
    });
    return { ok: true };
  }

  async changePassword(
    user: { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER'; sessionId: string },
    input: ChangePasswordInput,
    meta: ClientMeta,
  ): Promise<{ ok: true }> {
    await this.rateLimit.enforce([
      { bucket: 'change-password:user', subject: user.id, limit: 10, windowSec: 900 },
    ]);
    const dbUser = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!dbUser.password_hash) throw ApiError.unprocessable('INVALID_CREDENTIALS');
    const ok = await argon2.verify(dbUser.password_hash, input.currentPassword).catch(() => false);
    if (!ok) throw ApiError.unauthenticated('INVALID_CREDENTIALS');
    if (input.currentPassword === input.newPassword) {
      throw ApiError.unprocessable('WEAK_PASSWORD', null, 'Mật khẩu mới phải khác mật khẩu hiện tại.');
    }
    const newHash = await hashPassword(input.newPassword);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password_hash: newHash, password_changed_at: new Date() },
    });
    // Thu hồi mọi phiên khác; giữ phiên hiện tại
    const revoked = await this.sessions.revokeAllForUser(user.id, 'password_change', user.sessionId);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.password_change',
      resourceType: 'user',
      resourceId: user.id,
      targetUserId: user.id,
      changes: { revokedSessions: revoked },
      ...meta,
    });
    return { ok: true };
  }

  async getCsrf(cookieToken: string | undefined): Promise<{ csrfToken: string | null }> {
    return { csrfToken: cookieToken ?? null };
  }
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-().]/g, '');
}