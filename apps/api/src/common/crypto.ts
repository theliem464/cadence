import { randomBytes, createHash, createHmac, createCipheriv, createDecipheriv } from 'crypto';

export function sha256hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Token ngẫu nhiên ≥ 128 bit (mặc định 32 byte = 256 bit), base64url an toàn URL. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function hmacHex(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

export interface EncryptedPayload {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
}

export function encryptGcm(plaintext: string, keyBase64: string, aad?: string): EncryptedPayload {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY phải là 32 byte dạng base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

export function decryptGcm(payload: EncryptedPayload, keyBase64: string, aad?: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY phải là 32 byte dạng base64');
  const decipher = createDecipheriv('aes-256-gcm', key, payload.iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(payload.tag);
  return Buffer.concat([decipher.update(payload.ciphertext), decipher.final()]).toString('utf8');
}

/** Chuẩn hóa IP cho cột inet (bỏ tiền tố IPv4-mapped của IPv6). */
export function normalizeIp(ip: string | undefined | null): string | null {
  if (!ip) return null;
  let v = ip.trim();
  if (v.startsWith('::ffff:')) v = v.slice(7);
  if (v === '::1') return '127.0.0.1';
  // Bỏ cổng nếu có (vd 1.2.3.4:5678) — chỉ với IPv4
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(v);
  if (m) v = m[1];
  // Chỉ nhận IPv4/IPv6 hợp lệ cơ bản
  if (!/^[0-9a-fA-F:.]+$/.test(v)) return null;
  return v;
}