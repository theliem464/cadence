import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto';

/**
 * TOTP (RFC 6238): HMAC-SHA1, 6 chữ số, bước 30 giây. Tự cài đặt bằng node:crypto
 * để không thêm phụ thuộc otplib.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

// Bảng chữ cái không mơ hồ: bỏ I, O, 0, 1
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_LENGTH = 8; // XXXX-XXXX
const RECOVERY_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Sinh secret TOTP: 20 byte ngẫu nhiên (160 bit) dạng base32, không padding. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  // counter là số bước 30s → luôn nằm trong 53 bit an toàn
  const hi = Math.floor(counter / 0x100000000);
  const lo = counter >>> 0;
  msg.writeUInt32BE(hi >>> 0, 0);
  msg.writeUInt32BE(lo, 4);
  const digest = createHmac('sha1', secret).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function totpStepFor(timestampMs: number = Date.now()): number {
  return Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS);
}

export function totpCode(secretBase32: string, timestampMs: number = Date.now()): string {
  const secret = base32Decode(secretBase32);
  return hotp(secret, totpStepFor(timestampMs));
}

export function verifyTotp(
  secretBase32: string,
  code: string,
  opts: { window?: number; nowMs?: number } = {},
): { valid: boolean; step?: number } {
  const window = opts.window ?? 1;
  const nowMs = opts.nowMs ?? Date.now();
  if (!/^\d{6}$/.test(code)) return { valid: false };
  let secret: Buffer;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return { valid: false };
  }
  const current = totpStepFor(nowMs);
  const given = Buffer.from(code, 'utf8');
  for (let offset = -window; offset <= window; offset++) {
    const step = current + offset;
    if (step < 0) continue;
    const expected = Buffer.from(hotp(secret, step), 'utf8');
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return { valid: true, step };
    }
  }
  return { valid: false };
}

/** Sinh mã khôi phục dạng XXXX-XXXX. */
export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    for (let j = 0; j < RECOVERY_CODE_LENGTH; j++) {
      raw += RECOVERY_CODE_ALPHABET[randomInt(RECOVERY_CODE_ALPHABET.length)];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

/** Chuẩn hóa mã khôi phục: in hoa, bỏ mọi ký tự không phải chữ/số (dấu gạch, khoảng trắng). */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidNormalizedRecoveryCode(normalized: string): boolean {
  return RECOVERY_CODE_RE.test(normalized);
}