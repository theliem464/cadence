import { z } from 'zod';
import { COMMON_PASSWORDS, LIMITS } from '../constants';
import { timezoneSchema } from './common';

export function isCommonPassword(pw: string): boolean {
  const lower = pw.toLowerCase();
  const compact = lower.replace(/\s+/g, '');
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(compact)) return true;
  // biến thể kiểu "Password123!" / "password2024"
  const stripped = compact.replace(/[0-9!@#$%^&*._\-]+$/g, '');
  if (stripped.length >= 6 && COMMON_PASSWORDS.has(stripped)) return true;
  // một ký tự lặp lại
  if (/^(.)\1+$/.test(pw)) return true;
  return false;
}

export const passwordSchema = z
  .string()
  .min(LIMITS.PASSWORD_MIN_LENGTH, `Mật khẩu tối thiểu ${LIMITS.PASSWORD_MIN_LENGTH} ký tự`)
  .max(LIMITS.PASSWORD_MAX_LENGTH)
  .refine((v) => !isCommonPassword(v), { message: 'WEAK_PASSWORD' });

export const emailSchema = z.string().trim().toLowerCase().email().max(255);

export const registerSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: z.string().trim().min(1).max(LIMITS.DISPLAY_NAME_MAX),
    timezone: timezoneSchema.optional(),
    locale: z.enum(['vi', 'en']).optional(),
  })
  .strict();
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z
  .object({
    identifier: z.string().trim().min(3).max(255),
    password: z.string().min(1).max(LIMITS.PASSWORD_MAX_LENGTH),
  })
  .strict();
export type LoginInput = z.infer<typeof loginSchema>;

export const verifyEmailSchema = z.object({ token: z.string().min(16).max(256) }).strict();

export const resendVerificationSchema = z.object({ email: emailSchema }).strict();

export const forgotPasswordSchema = z.object({ email: emailSchema }).strict();

export const resetPasswordSchema = z
  .object({ token: z.string().min(16).max(256), newPassword: passwordSchema })
  .strict();
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(LIMITS.PASSWORD_MAX_LENGTH),
    newPassword: passwordSchema,
  })
  .strict();
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** Challenge 2FA (dùng từ Phase 2) */
export const login2faSchema = z
  .object({
    challengeToken: z.string().min(16).max(500),
    code: z.string().trim().min(6).max(32),
  })
  .strict();