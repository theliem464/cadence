import { Injectable, Logger } from '@nestjs/common';
import argon2 from 'argon2';
import QRCode from 'qrcode';
import type { ReauthInput } from '@cadence/shared';
import { PrismaService } from '../../infra/prisma.service';
import { RateLimitService } from '../../infra/rate-limit.service';
import { AuditService } from '../../infra/audit.service';
import { ApiError } from '../../common/api-error';
import { decryptGcm, encryptGcm, normalizeIp } from '../../common/crypto';
import { parseUserAgent } from '../../common/user-agent';
import { cfg } from '../../config';
import { hashPassword, type LoginResult } from './auth.service';
import { SessionService, type ClientMeta } from './session.service';
import { toPublicUser } from '../users/user.mapper';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  isValidNormalizedRecoveryCode,
  normalizeRecoveryCode,
  verifyTotp,
} from './totp';

type ActorRole = 'SUPER_ADMIN' | 'ADMIN' | 'USER';
type AuthedUser = { id: string; role: ActorRole; sessionId?: string };
type LoginLogMethod = 'PASSWORD' | 'OTP' | 'RECOVERY_CODE' | 'OAUTH_GOOGLE' | 'OAUTH_GITHUB' | 'OAUTH_MICROSOFT';

interface TotpRow {
  user_id: string;
  secret_ciphertext: Buffer | null;
  secret_iv: Buffer | null;
  secret_tag: Buffer | null;
  enabled_at: Date | null;
  last_used_step: bigint | null;
  failed_attempts: number;
  locked_until: Date | null;
}

const MAX_2FA_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const RECOVERY_CODE_COUNT = 10;

@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger('TwoFactor');

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
  ) {}

  private async getTotpRow(userId: string): Promise<TotpRow | null> {
    const rows = await this.prisma.$queryRaw<TotpRow[]>`
      SELECT user_id, secret_ciphertext, secret_iv, secret_tag, enabled_at, last_used_step, failed_attempts, locked_until
      FROM totp_secrets WHERE user_id = ${userId}::uuid LIMIT 1`;
    return rows[0] ?? null;
  }

  private decryptSecret(row: TotpRow): string {
    if (!row.secret_ciphertext || !row.secret_iv || !row.secret_tag) {
      throw ApiError.unprocessable('INVALID_STATE');
    }
    return decryptGcm(
      {
        ciphertext: Buffer.from(row.secret_ciphertext),
        iv: Buffer.from(row.secret_iv),
        tag: Buffer.from(row.secret_tag),
      },
      cfg.encryptionKey,
    );
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const hashes: string[] = [];
    for (const code of codes) {
      hashes.push(await hashPassword(normalizeRecoveryCode(code)));
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM recovery_codes WHERE user_id = ${userId}::uuid`;
      for (const hash of hashes) {
        await tx.$executeRaw`INSERT INTO recovery_codes (user_id, code_hash) VALUES (${userId}::uuid, ${hash})`;
      }
    });
    return codes;
  }

  // ------------------------------------------------------------------ setup
  async setup(user: AuthedUser, meta: ClientMeta): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string }> {
    const existing = await this.getTotpRow(user.id);
    if (existing?.enabled_at) throw ApiError.conflict('TOTP_ALREADY_ENABLED');

    const secret = generateTotpSecret();
    const encrypted = encryptGcm(secret, cfg.encryptionKey);
    await this.prisma.$executeRaw`
      INSERT INTO totp_secrets (user_id, secret_ciphertext, secret_iv, secret_tag, enabled_at, last_used_step, failed_attempts, locked_until)
      VALUES (${user.id}::uuid, ${encrypted.ciphertext}, ${encrypted.iv}, ${encrypted.tag}, NULL, NULL, 0, NULL)
      ON CONFLICT (user_id) DO UPDATE SET
        secret_ciphertext = EXCLUDED.secret_ciphertext,
        secret_iv = EXCLUDED.secret_iv,
        secret_tag = EXCLUDED.secret_tag,
        enabled_at = NULL,
        last_used_step = NULL,
        failed_attempts = 0,
        locked_until = NULL,
        updated_at = now()`;

    const dbUser = await this.prisma.user.findUnique({ where: { id: user.id }, select: { email: true, phone: true } });
    const label = dbUser?.email ?? dbUser?.phone ?? user.id;
    const otpauthUrl = `otpauth://totp/Cadence:${encodeURIComponent(label)}?secret=${secret}&issuer=Cadence&algorithm=SHA1&digits=6&period=30`;
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl);

    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.2fa_setup',
      resourceType: 'user',
      resourceId: user.id,
      ...meta,
    });
    return { secret, otpauthUrl, qrDataUrl };
  }

  // ------------------------------------------------------------------ enable
  async enable(user: AuthedUser, code: string, meta: ClientMeta): Promise<{ enabled: true; recoveryCodes: string[] }> {
    await this.rateLimit.enforce([{ bucket: '2fa:enable:user', subject: user.id, limit: 10, windowSec: 900 }]);
    const row = await this.getTotpRow(user.id);
    if (!row) throw ApiError.unprocessable('INVALID_STATE');
    if (row.enabled_at) throw ApiError.conflict('TOTP_ALREADY_ENABLED');

    const secret = this.decryptSecret(row);
    const result = verifyTotp(secret, code, { window: 1 });
    if (!result.valid || result.step === undefined) throw ApiError.badRequest('INVALID_2FA_CODE');

    await this.prisma.$executeRaw`
      UPDATE totp_secrets
      SET enabled_at = now(), last_used_step = ${result.step}, failed_attempts = 0, locked_until = NULL, updated_at = now()
      WHERE user_id = ${user.id}::uuid`;
    const recoveryCodes = await this.replaceRecoveryCodes(user.id);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.2fa_enabled',
      resourceType: 'user',
      resourceId: user.id,
      changes: { recoveryCodes: recoveryCodes.length },
      ...meta,
    });
    return { enabled: true, recoveryCodes };
  }

  // ------------------------------------------------------------------ reauth
  private async verifyReauth(userId: string, row: TotpRow, input: ReauthInput): Promise<void> {
    if (input.method === 'password') {
      const dbUser = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!dbUser?.password_hash) throw ApiError.unauthenticated('INVALID_CREDENTIALS');
      const ok = await argon2.verify(dbUser.password_hash, input.password ?? '').catch(() => false);
      if (!ok) throw ApiError.unauthenticated('INVALID_CREDENTIALS');
      return;
    }
    const code = input.code ?? '';
    if (!/^\d{6}$/.test(code)) throw ApiError.unauthenticated('INVALID_2FA_CODE');
    const secret = this.decryptSecret(row);
    const result = verifyTotp(secret, code, { window: 1 });
    const lastUsed = row.last_used_step === null ? -1 : Number(row.last_used_step);
    if (!result.valid || result.step === undefined || result.step <= lastUsed) {
      throw ApiError.unauthenticated('INVALID_2FA_CODE');
    }
    await this.prisma.$executeRaw`
      UPDATE totp_secrets SET last_used_step = ${result.step}, updated_at = now() WHERE user_id = ${userId}::uuid`;
  }

  // ------------------------------------------------------------------ disable
  async disable(user: AuthedUser, input: ReauthInput, meta: ClientMeta): Promise<{ ok: true }> {
    await this.rateLimit.enforce([{ bucket: '2fa:disable:user', subject: user.id, limit: 10, windowSec: 900 }]);
    const row = await this.getTotpRow(user.id);
    if (!row || !row.enabled_at) throw ApiError.unprocessable('INVALID_STATE');
    await this.verifyReauth(user.id, row, input);

    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE totp_secrets
        SET enabled_at = NULL, secret_ciphertext = NULL, secret_iv = NULL, secret_tag = NULL,
            last_used_step = NULL, failed_attempts = 0, locked_until = NULL, updated_at = now()
        WHERE user_id = ${user.id}::uuid`;
      await tx.$executeRaw`DELETE FROM recovery_codes WHERE user_id = ${user.id}::uuid`;
    });
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.2fa_disabled',
      resourceType: 'user',
      resourceId: user.id,
      ...meta,
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ regenerate recovery codes
  async regenerateRecoveryCodes(user: AuthedUser, input: ReauthInput, meta: ClientMeta): Promise<{ recoveryCodes: string[] }> {
    await this.rateLimit.enforce([{ bucket: '2fa:regen:user', subject: user.id, limit: 10, windowSec: 900 }]);
    const row = await this.getTotpRow(user.id);
    if (!row || !row.enabled_at) throw ApiError.unprocessable('INVALID_STATE');
    await this.verifyReauth(user.id, row, input);

    const recoveryCodes = await this.replaceRecoveryCodes(user.id);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.2fa_recovery_regenerated',
      resourceType: 'user',
      resourceId: user.id,
      changes: { recoveryCodes: recoveryCodes.length },
      ...meta,
    });
    return { recoveryCodes };
  }

  // ------------------------------------------------------------------ login step 2
  async login2fa(
    input: { challengeToken: string; code: string },
    meta: ClientMeta,
  ): Promise<LoginResult> {
    // 1) Xác minh chữ ký challenge TRƯỚC khi rate limit theo user (không tin sub chưa xác thực)
    const payload = await this.sessions.verifyTwoFactorChallenge(input.challengeToken);
    if (!payload) throw ApiError.unauthenticated('INVALID_2FA_CODE');

    await this.rateLimit.enforce([
      { bucket: '2fa:ip', subject: meta.ip ?? 'unknown', limit: 20, windowSec: 900 },
      { bucket: '2fa:user', subject: payload.sub, limit: 5, windowSec: 600 },
    ]);

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.deleted_at || user.status !== 'ACTIVE') {
      throw ApiError.unauthenticated('INVALID_2FA_CODE');
    }
    const row = await this.getTotpRow(user.id);
    if (!row || !row.enabled_at) throw ApiError.unauthenticated('INVALID_2FA_CODE');

    const now = new Date();
    if (row.locked_until && row.locked_until.getTime() > now.getTime()) {
      throw ApiError.tooMany({ lockedUntil: row.locked_until.toISOString() });
    }
    let failedAttempts = row.failed_attempts;
    if (row.locked_until && row.locked_until.getTime() <= now.getTime()) {
      // Khóa đã hết hạn → bắt đầu đếm lại
      failedAttempts = 0;
      await this.prisma.$executeRaw`
        UPDATE totp_secrets SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = ${user.id}::uuid`;
    }

    let method: LoginLogMethod = payload.method;
    let success = false;
    const code = input.code.trim();

    // 2a) Thử TOTP (6 chữ số) — chống replay bằng last_used_step
    if (/^\d{6}$/.test(code) && row.secret_ciphertext) {
      const secret = this.decryptSecret(row);
      const result = verifyTotp(secret, code, { window: 1, nowMs: now.getTime() });
      const lastUsed = row.last_used_step === null ? -1 : Number(row.last_used_step);
      if (result.valid && result.step !== undefined && result.step > lastUsed) {
        const claimed = await this.prisma.$executeRaw`
          UPDATE totp_secrets
          SET last_used_step = ${result.step}, failed_attempts = 0, locked_until = NULL, updated_at = now()
          WHERE user_id = ${user.id}::uuid AND (last_used_step IS NULL OR last_used_step < ${result.step})`;
        if (claimed === 1) success = true;
      }
    }

    // 2b) Thử mã khôi phục (XXXX-XXXX, dùng 1 lần)
    if (!success) {
      const normalized = normalizeRecoveryCode(code);
      if (isValidNormalizedRecoveryCode(normalized)) {
        const rows = await this.prisma.$queryRaw<Array<{ id: string; code_hash: string }>>`
          SELECT id, code_hash FROM recovery_codes WHERE user_id = ${user.id}::uuid AND used_at IS NULL`;
        for (const rc of rows) {
          const ok = await argon2.verify(rc.code_hash, normalized).catch(() => false);
          if (!ok) continue;
          const marked = await this.prisma.$executeRaw`
            UPDATE recovery_codes SET used_at = now() WHERE id = ${rc.id}::uuid AND used_at IS NULL`;
          if (marked === 1) {
            success = true;
            method = 'RECOVERY_CODE';
            await this.prisma.$executeRaw`
              UPDATE totp_secrets SET failed_attempts = 0, locked_until = NULL, updated_at = now() WHERE user_id = ${user.id}::uuid`;
          }
          break;
        }
      }
    }

    if (!success) {
      const nextFailed = Math.min(failedAttempts + 1, MAX_2FA_FAILED_ATTEMPTS);
      if (nextFailed >= MAX_2FA_FAILED_ATTEMPTS) {
        const lockedUntil = new Date(now.getTime() + LOCKOUT_MS);
        await this.prisma.$executeRaw`
          UPDATE totp_secrets SET failed_attempts = ${nextFailed}, locked_until = ${lockedUntil}, updated_at = now()
          WHERE user_id = ${user.id}::uuid`;
        this.logger.warn(`2FA locked for user=${user.id} until ${lockedUntil.toISOString()}`);
        throw ApiError.tooMany({ lockedUntil: lockedUntil.toISOString() });
      }
      await this.prisma.$executeRaw`
        UPDATE totp_secrets SET failed_attempts = ${nextFailed}, updated_at = now() WHERE user_id = ${user.id}::uuid`;
      throw ApiError.unauthenticated('INVALID_2FA_CODE');
    }

    // 3) Thành công → tạo phiên, ghi log, audit
    const ua = parseUserAgent(meta.userAgent);
    const ip = normalizeIp(meta.ip);
    const tokens = await this.sessions.createSession(user, meta);
    const loginAt = new Date();
    await this.prisma.loginLog.create({
      data: {
        user_id: user.id,
        email_attempted: user.email,
        success: true,
        method,
        ip_address: ip,
        device_name: ua.deviceName,
        browser: ua.browser,
        os: ua.os,
      },
    });
    const updated = await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: loginAt } });
    await this.rateLimit.reset('2fa:user', user.id);
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.login_2fa',
      resourceType: 'user',
      resourceId: user.id,
      targetUserId: user.id,
      changes: { method },
      ...meta,
    });
    return { user: toPublicUser(updated), ...tokens, newLogin: { isNewIp: false, isNewDevice: false } };
  }
}