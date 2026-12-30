import { z } from 'zod';

export const totpCodeSchema = z.string().regex(/^\d{6}$/, 'Mã xác thực gồm 6 chữ số');

export const enable2faSchema = z.object({ code: totpCodeSchema }).strict();
export type Enable2faInput = z.infer<typeof enable2faSchema>;

/** Xác thực lại để tắt 2FA / tạo lại recovery codes / gỡ khóa (mật khẩu HOẶC mã TOTP). */
export const reauthSchema = z
  .object({
    method: z.enum(['password', 'totp']),
    password: z.string().min(1).max(128).optional(),
    code: z.string().trim().min(6).max(32).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.method === 'password' && !v.password) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'Password is required' });
    }
    if (v.method === 'totp' && !v.code) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['code'], message: 'TOTP code is required' });
    }
  });
export type ReauthInput = z.infer<typeof reauthSchema>;

export const disable2faSchema = reauthSchema;
export const regenerateRecoveryCodesSchema = reauthSchema;

export const oauthProviderParamsSchema = z.object({ provider: z.enum(['google', 'github', 'microsoft']) }).strict();
export type OAuthProviderName = z.infer<typeof oauthProviderParamsSchema>['provider'];