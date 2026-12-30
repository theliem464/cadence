import { Injectable, Logger } from '@nestjs/common';
import { randomInt, timingSafeEqual } from 'crypto';
import { ApiError } from '../../common/api-error';
import type { ClientMeta, IssuedTokens } from './session.service';
import { hmacHex } from '../../common/crypto';
import { normalizeIp } from '../../common/crypto';
import { parseUserAgent } from '../../common/user-agent';
import { cfg } from '../../config';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { RateLimitService } from '../../infra/rate-limit.service';
import { SettingsService } from '../../infra/settings.service';
import { AuditService } from '../../infra/audit.service';
import { SessionService } from './session.service';
import { toPublicUser, type PublicUser } from '../users/user.mapper';

/** Interface nhà cung cấp gửi OTP (dev/test: Mock ghi ra Redis outbox; production: thay adapter thật). */
export interface OtpProvider {
  send(phone: string, code: string, purpose: string): Promise<void>;
}

@Injectable()
export class MockOtpProvider implements OtpProvider {
  private readonly logger = new Logger('OtpProvider');
  constructor(private readonly redis: RedisService) {}
  async send(phone: string, code: string, purpose: string): Promise<void> {
    // Chỉ dùng cho dev/test: ghi mã vào Redis outbox (không ghi log mã đầy đủ)
    await this.redis.client.lpush('otp:outbox', JSON.stringify({ phone, code, purpose, at: new Date().toISOString() }));
    await this.redis.client.ltrim('otp:outbox', 0, 99);
    this.logger.log(`OTP (${purpose}) cho ${phone.slice(0, 3)}***${phone.slice(-2)}: ******`);
  }
}

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SEC = 60;

export type OtpVerifyResult =
  | { kind: 'session'; user: PublicUser; tokens: IssuedTokens; isNewUser: boolean }
  | { kind: '2fa'; challengeToken: string; methods: string[] };

@Injectable()
export class OtpService {
  private readonly provider: OtpProvider;
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly rateLimit: RateLimitService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
  ) {
    this.provider = new MockOtpProvider(this.redis);
  }

  private hash(phone: string, code: string): string {
    return hmacHex(`${phone}:${code}`, cfg.otpPepper || 'cadence-otp-pepper');
  }

  async request(input: { phone: string; purpose?: 'LOGIN' | 'REGISTER' }, meta: ClientMeta & { ip: string | null }): Promise<{ ok: true }> {
    const phone = input.phone;
    await this.rateLimit.enforce([
      { bucket: 'otp:req:ip', subject: meta.ip ?? 'unknown', limit: 20, windowSec: 900 },
      { bucket: 'otp:req:phone', subject: phone, limit: 5, windowSec: 3600 },
    ]);
    const registrationEnabled = await this.settings.get<boolean>('registration_enabled');
    if (input.purpose === 'REGISTER' && !registrationEnabled) throw ApiError.unprocessable('REGISTRATION_DISABLED');
    const user = await this.prisma.user.findUnique({ where: { phone }, select: { id: true, status: true } });
    const actualPurpose = user ? 'LOGIN' : 'REGISTER';
    if (!user && !registrationEnabled) {
      // Không tiết lộ số có tồn tại hay không: vẫn trả 202 nhưng không gửi mã
      return { ok: true };
    }
    // Giãn cách gửi lại 60 giây cho cùng số
    const cooldownKey = `otp:cooldown:${phone}`;
    const setOk = await this.redis.client.set(cooldownKey, '1', 'EX', RESEND_COOLDOWN_SEC, 'NX');
    if (setOk !== 'OK') {
      const ttl = await this.redis.client.ttl(cooldownKey);
      throw ApiError.tooMany({ retryAfter: ttl > 0 ? ttl : RESEND_COOLDOWN_SEC, reason: 'OTP_COOLDOWN' });
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.prisma.$executeRaw`
      INSERT INTO otp_codes (user_id, phone, purpose, code_hash, expires_at, attempts, max_attempts, last_sent_at)
      VALUES (${user?.id ?? null}::uuid, ${phone}, ${actualPurpose}::otp_purpose, ${this.hash(phone, code)}, ${new Date(Date.now() + OTP_TTL_MS)}, 0, ${OTP_MAX_ATTEMPTS}, now())`;
    await this.provider.send(phone, code, actualPurpose);
    await this.audit.log({ action: 'auth.otp_requested', resourceType: 'otp', changes: { phone: `${phone.slice(0, 3)}***${phone.slice(-2)}`, purpose: actualPurpose }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
    return { ok: true };
  }

  async verify(input: { phone: string; code: string }, meta: ClientMeta & { ip: string | null }): Promise<OtpVerifyResult> {
    const phone = input.phone;
    await this.rateLimit.enforce([
      { bucket: 'otp:verify:ip', subject: meta.ip ?? 'unknown', limit: 30, windowSec: 900 },
      { bucket: 'otp:verify:phone', subject: phone, limit: 20, windowSec: 900 },
    ]);
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; user_id: string | null; purpose: string; code_hash: string; expires_at: Date; attempts: number; max_attempts: number; consumed_at: Date | null }>
    >`
      SELECT id, user_id, purpose::text AS purpose, code_hash, expires_at, attempts, max_attempts, consumed_at
      FROM otp_codes WHERE phone = ${phone} AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`;
    const otp = rows[0];
    if (!otp || otp.expires_at.getTime() <= Date.now()) throw ApiError.badRequest('OTP_INVALID');
    if (otp.attempts >= otp.max_attempts) throw ApiError.tooMany({ reason: 'OTP_MAX_ATTEMPTS' });
    // Ghi nhận lượt thử trước khi so sánh để chống dò song song
    const bumped = await this.prisma.$executeRaw`
      UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ${otp.id}::uuid AND attempts < max_attempts AND consumed_at IS NULL`;
    if (bumped === 0) throw ApiError.tooMany({ reason: 'OTP_MAX_ATTEMPTS' });
    const expected = Buffer.from(otp.code_hash, 'utf8');
    const actual = Buffer.from(this.hash(phone, input.code), 'utf8');
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!matches) {
      if (otp.attempts + 1 >= otp.max_attempts) throw ApiError.tooMany({ reason: 'OTP_MAX_ATTEMPTS' });
      throw ApiError.badRequest('OTP_INVALID');
    }
    const consumed = await this.prisma.$executeRaw`
      UPDATE otp_codes SET consumed_at = now() WHERE id = ${otp.id}::uuid AND consumed_at IS NULL`;
    if (consumed === 0) throw ApiError.badRequest('OTP_INVALID');

    // Tìm hoặc tạo user theo số điện thoại
    let user = await this.prisma.user.findUnique({ where: { phone } });
    let isNewUser = false;
    if (!user) {
      const registrationEnabled = await this.settings.get<boolean>('registration_enabled');
      if (!registrationEnabled) throw ApiError.unprocessable('REGISTRATION_DISABLED');
      const quota = await this.settings.get<number>('default_storage_quota_bytes');
      try {
        user = await this.prisma.$transaction(async (tx) => {
          const created = await tx.user.create({
            data: {
              phone,
              phone_verified_at: new Date(),
              display_name: `Người dùng ${phone.slice(-4)}`,
              storage_quota_bytes: BigInt(quota),
            },
          });
          await tx.userPreference.create({ data: { user_id: created.id } });
          await tx.calendar.create({ data: { owner_id: created.id, name: 'Cá nhân', is_default: true } });
          return created;
        });
        isNewUser = true;
      } catch (err) {
        // Đăng ký đồng thời cùng số → lấy user đã được tạo
        user = await this.prisma.user.findUnique({ where: { phone } });
        if (!user) throw err;
      }
    }
    if (user.deleted_at) throw ApiError.forbidden('ACCOUNT_DISABLED');
    if (user.status === 'LOCKED') throw ApiError.forbidden('ACCOUNT_LOCKED');
    if (user.status === 'DISABLED') throw ApiError.forbidden('ACCOUNT_DISABLED');
    if (user.status === 'PENDING_DELETION') throw ApiError.forbidden('ACCOUNT_PENDING_DELETION');
    if (!user.phone_verified_at) {
      user = await this.prisma.user.update({ where: { id: user.id }, data: { phone_verified_at: new Date() } });
    }

    const totp = await this.prisma.$queryRaw<Array<{ enabled_at: Date | null }>>`
      SELECT enabled_at FROM totp_secrets WHERE user_id = ${user.id}::uuid LIMIT 1`;
    if (totp[0]?.enabled_at) {
      const challengeToken = await this.sessions.createTwoFactorChallenge(user.id, 'OTP');
      // Ghi login_logs thất bại tạm? Chỉ ghi khi hoàn tất 2FA; ở đây chưa tạo phiên.
      return { kind: '2fa', challengeToken, methods: ['totp', 'recovery_code'] };
    }

    const tokens = await this.sessions.createSession(user, meta);
    const ua = parseUserAgent(meta.userAgent);
    await this.prisma.loginLog.create({
      data: {
        user_id: user.id, success: true, method: 'OTP', ip_address: normalizeIp(meta.ip), device_name: ua.deviceName, browser: ua.browser, os: ua.os,
      },
    });
    const updated = await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
    await this.audit.log({ actorId: user.id, actorRole: user.global_role, action: 'auth.login_otp', resourceType: 'user', resourceId: user.id, changes: { isNewUser }, ...meta });
    return { kind: 'session', user: toPublicUser(updated), tokens, isNewUser };
  }
}