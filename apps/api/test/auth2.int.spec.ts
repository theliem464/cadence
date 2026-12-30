import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import {
  API,
  ORIGIN,
  STRONG_PASSWORD,
  clearRateLimits,
  createTestApp,
  expectError,
  makeClient,
  registerUser,
  uniqueEmail,
  type TestClient,
  type TestContext,
} from './helpers';
import { decryptGcm } from '../src/common/crypto';
import { totpCode, verifyTotp } from '../src/modules/auth/totp';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await clearRateLimits(ctx);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers['set-cookie'];
  return Array.isArray(raw) ? (raw as string[]) : raw ? [String(raw)] : [];
}

function findCookie(res: { headers: Record<string, unknown> }, name: string): string | undefined {
  return setCookies(res).find((c) => c.startsWith(`${name}=`));
}

function invalidTotp(secret: string): string {
  for (const candidate of ['000000', '111111', '222222', '333333', '444444', '555555', '666666']) {
    if (!verifyTotp(secret, candidate, { window: 1 }).valid) return candidate;
  }
  throw new Error('no invalid TOTP candidate');
}

/** Mã TOTP của bước kế tiếp — khác bước đã dùng khi enable nên không bị chặn replay. */
function nextTotp(secret: string): string {
  return totpCode(secret, Date.now() + 30_000);
}

async function setup2fa(client: TestClient): Promise<{ secret: string; enableCode: string }> {
  const res = await client.post(`${API}/auth/2fa/setup`);
  expect(res.status).toBe(200);
  return { secret: res.body.secret, enableCode: totpCode(res.body.secret) };
}

async function enable2fa(client: TestClient): Promise<{ secret: string; recoveryCodes: string[] }> {
  const { secret, enableCode } = await setup2fa(client);
  const res = await client.post(`${API}/auth/2fa/enable`, { code: enableCode });
  expect(res.status).toBe(200);
  return { secret, recoveryCodes: res.body.recoveryCodes };
}

async function loginChallenge(email: string, password: string): Promise<{ res: any; client: TestClient; challengeToken: string }> {
  const client = makeClient(ctx);
  const res = await client.post(`${API}/auth/login`, { identifier: email, password });
  return { res, client, challengeToken: res.body?.challengeToken };
}

describe('2FA TOTP: vòng đời setup → enable → login → recovery → disable', () => {
  it('setup lưu secret mã hóa, enable, login 2 bước, chống replay, recovery code dùng 1 lần', async () => {
    const { client, email, userId } = await registerUser(ctx, 'tfa');

    // --- setup
    const setup = await client.post(`${API}/auth/2fa/setup`);
    expect(setup.status).toBe(200);
    const secret: string = setup.body.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/Cadence:/);
    expect(setup.body.otpauthUrl).toContain(`secret=${secret}`);
    expect(setup.body.otpauthUrl).toContain('issuer=Cadence');
    expect(setup.body.otpauthUrl).toContain('algorithm=SHA1');
    expect(setup.body.otpauthUrl).toContain('digits=6');
    expect(setup.body.otpauthUrl).toContain('period=30');
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    // secret trong DB được mã hóa AES-256-GCM, không lưu plaintext
    const rows = await ctx.prisma.$queryRaw<
      Array<{ secret_ciphertext: Buffer | null; secret_iv: Buffer | null; secret_tag: Buffer | null; enabled_at: Date | null }>
    >`SELECT secret_ciphertext, secret_iv, secret_tag, enabled_at FROM totp_secrets WHERE user_id = ${userId}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0].enabled_at).toBeNull();
    const ct = Buffer.from(rows[0].secret_ciphertext!);
    expect(ct.toString('utf8')).not.toContain(secret);
    expect(ct.toString('utf8')).not.toBe(secret);
    const decrypted = decryptGcm(
      { ciphertext: ct, iv: Buffer.from(rows[0].secret_iv!), tag: Buffer.from(rows[0].secret_tag!) },
      process.env.ENCRYPTION_KEY!,
    );
    expect(decrypted).toBe(secret);

    // --- enable với mã sai → 400
    expectError(await client.post(`${API}/auth/2fa/enable`, { code: invalidTotp(secret) }), 400, 'INVALID_2FA_CODE');
    // sai định dạng → 400 VALIDATION_ERROR
    expectError(await client.post(`${API}/auth/2fa/enable`, { code: 'abcdef' }), 400, 'VALIDATION_ERROR');

    // --- enable với mã đúng
    const enable = await client.post(`${API}/auth/2fa/enable`, { code: totpCode(secret) });
    expect(enable.status).toBe(200);
    expect(enable.body.enabled).toBe(true);
    const recoveryCodes: string[] = enable.body.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(new Set(recoveryCodes).size).toBe(10);
    // hash argon2 trong DB
    const rcRows = await ctx.prisma.$queryRaw<Array<{ code_hash: string; used_at: Date | null }>>`
      SELECT code_hash, used_at FROM recovery_codes WHERE user_id = ${userId}::uuid`;
    expect(rcRows).toHaveLength(10);
    expect(rcRows.every((r) => r.code_hash.startsWith('$argon2id$'))).toBe(true);
    expect(rcRows.some((r) => r.code_hash.includes(recoveryCodes[0]))).toBe(false);

    // đã bật → setup/enable lại 409
    expectError(await client.post(`${API}/auth/2fa/setup`), 409, 'TOTP_ALREADY_ENABLED');
    expectError(await client.post(`${API}/auth/2fa/enable`, { code: nextTotp(secret) }), 409, 'TOTP_ALREADY_ENABLED');
    expect((await client.get(`${API}/me`)).body.auth.twoFactorEnabled).toBe(true);

    // --- login bước 1: trả challenge, KHÔNG set cookie phiên
    const logsBeforeStep1 = await ctx.prisma.loginLog.count({ where: { user_id: userId, success: true } });
    const step1 = await loginChallenge(email, STRONG_PASSWORD);
    expect(step1.res.status).toBe(200);
    expect(step1.res.body).toEqual({
      twoFactorRequired: true,
      challengeToken: expect.any(String),
      methods: ['totp', 'recovery_code'],
    });
    expect(findCookie(step1.res, 'access_token')).toBeUndefined();
    expect(step1.client.cookies.access_token).toBeUndefined();
    const challengeToken: string = step1.challengeToken;
    // chưa ghi login_log thành công mới
    const logsAfterStep1 = await ctx.prisma.loginLog.count({ where: { user_id: userId, success: true } });
    expect(logsAfterStep1).toBe(logsBeforeStep1);

    // challenge token rác → 401 INVALID_2FA_CODE
    expectError(await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken: 'not-a-valid-jwt-token-abcdef', code: '123456' }), 401, 'INVALID_2FA_CODE');

    // --- mã sai → 401
    expectError(
      await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken, code: invalidTotp(secret) }),
      401,
      'INVALID_2FA_CODE',
    );

    // --- mã TOTP đúng → 200 + cookie + /me + login_logs
    const code1 = nextTotp(secret);
    const okClient = makeClient(ctx);
    const ok = await okClient.post(`${API}/auth/login/2fa`, { challengeToken, code: code1 });
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe(email);
    expect(ok.body.csrfToken).toBeTruthy();
    expect(ok.body.newLogin).toEqual({ isNewIp: false, isNewDevice: false });
    const accessCookie = findCookie(ok, 'access_token')!;
    expect(accessCookie).toMatch(/HttpOnly/i);
    expect(accessCookie).toMatch(/SameSite=Lax/i);
    expect(accessCookie).toMatch(/Max-Age=900/);
    expect(findCookie(ok, 'refresh_token')).toMatch(/HttpOnly/i);
    expect(findCookie(ok, 'refresh_token')).toMatch(/Max-Age=2592000/);
    expect(findCookie(ok, 'csrf_token')).not.toMatch(/HttpOnly/i);
    expect(okClient.cookies.access_token).toBeTruthy();
    const me = await okClient.get(`${API}/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.auth.twoFactorEnabled).toBe(true);
    const successLog = await ctx.prisma.loginLog.findFirst({
      where: { user_id: userId, success: true },
      orderBy: { created_at: 'desc' },
    });
    expect(successLog?.method).toBe('PASSWORD');
    const auditRows = await ctx.prisma.$queryRaw<Array<{ action: string }>>`
      SELECT action FROM audit_logs WHERE actor_id = ${userId}::uuid AND action IN ('auth.2fa_setup','auth.2fa_enabled','auth.login_2fa')`;
    const actions = auditRows.map((a) => a.action);
    expect(actions).toContain('auth.2fa_setup');
    expect(actions).toContain('auth.2fa_enabled');
    expect(actions).toContain('auth.login_2fa');

    // --- replay cùng mã TOTP ngay lập tức → 401
    const step2 = await loginChallenge(email, STRONG_PASSWORD);
    expect(step2.res.status).toBe(200);
    expectError(
      await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken: step2.challengeToken, code: code1 }),
      401,
      'INVALID_2FA_CODE',
    );

    // --- mã khôi phục → 200 (method RECOVERY_CODE)
    const step3 = await loginChallenge(email, STRONG_PASSWORD);
    const recClient = makeClient(ctx);
    const rec = await recClient.post(`${API}/auth/login/2fa`, { challengeToken: step3.challengeToken, code: recoveryCodes[0] });
    expect(rec.status).toBe(200);
    expect(recClient.cookies.access_token).toBeTruthy();
    const recLog = await ctx.prisma.loginLog.findFirst({
      where: { user_id: userId, success: true },
      orderBy: { created_at: 'desc' },
    });
    expect(recLog?.method).toBe('RECOVERY_CODE');
    const usedRows = await ctx.prisma.$queryRaw<Array<{ used_at: Date | null }>>`
      SELECT used_at FROM recovery_codes WHERE user_id = ${userId}::uuid AND used_at IS NOT NULL`;
    expect(usedRows).toHaveLength(1);
    // nhập không dấu gạch / chữ thường cũng được chuẩn hóa
    await clearRateLimits(ctx);
    const step4 = await loginChallenge(email, STRONG_PASSWORD);
    expectError(
      await makeClient(ctx).post(`${API}/auth/login/2fa`, {
        challengeToken: step4.challengeToken,
        code: recoveryCodes[0].replace('-', '').toLowerCase(),
      }),
      401,
      'INVALID_2FA_CODE',
    );

    // --- regenerate recovery codes cần reauth; mã cũ bị vô hiệu
    await clearRateLimits(ctx);
    expectError(
      await recClient.post(`${API}/auth/2fa/recovery-codes/regenerate`, { method: 'password', password: 'Wrong-Pass-12345' }),
      401,
      'INVALID_CREDENTIALS',
    );
    // thiếu password theo method → 400 validation
    expectError(await recClient.post(`${API}/auth/2fa/recovery-codes/regenerate`, { method: 'password' }), 400, 'VALIDATION_ERROR');
    await clearRateLimits(ctx);
    const regen = await recClient.post(`${API}/auth/2fa/recovery-codes/regenerate`, { method: 'password', password: STRONG_PASSWORD });
    expect(regen.status).toBe(200);
    const newCodes: string[] = regen.body.recoveryCodes;
    expect(newCodes).toHaveLength(10);
    expect(newCodes).not.toContain(recoveryCodes[0]);
    const step5 = await loginChallenge(email, STRONG_PASSWORD);
    expectError(
      await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken: step5.challengeToken, code: recoveryCodes[1] }),
      401,
      'INVALID_2FA_CODE',
    );
    const step6 = await loginChallenge(email, STRONG_PASSWORD);
    const withNew = await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken: step6.challengeToken, code: newCodes[0] });
    expect(withNew.status).toBe(200);

    // --- disable cần reauth
    await clearRateLimits(ctx);
    const loser = makeClient(ctx);
    expectError(
      await loser.post(`${API}/auth/login/2fa`, { challengeToken: (await loginChallenge(email, STRONG_PASSWORD)).challengeToken, code: invalidTotp(secret) }),
      401,
      'INVALID_2FA_CODE',
    );
    // dùng recClient (có phiên) — sai mật khẩu → 401 INVALID_CREDENTIALS
    expectError(await recClient.post(`${API}/auth/2fa/disable`, { method: 'password', password: 'Wrong-Pass-12345' }), 401, 'INVALID_CREDENTIALS');
    // đúng mật khẩu → 200
    const dis = await recClient.post(`${API}/auth/2fa/disable`, { method: 'password', password: STRONG_PASSWORD });
    expect(dis.status).toBe(200);
    expect(dis.body).toEqual({ ok: true });
    expect((await recClient.get(`${API}/me`)).body.auth.twoFactorEnabled).toBe(false);
    const totpAfter = await ctx.prisma.$queryRaw<
      Array<{ enabled_at: Date | null; secret_ciphertext: Buffer | null; secret_iv: Buffer | null; secret_tag: Buffer | null; last_used_step: bigint | null; failed_attempts: number; locked_until: Date | null }>
    >`SELECT enabled_at, secret_ciphertext, secret_iv, secret_tag, last_used_step, failed_attempts, locked_until FROM totp_secrets WHERE user_id = ${userId}::uuid`;
    expect(totpAfter[0]).toMatchObject({ enabled_at: null, secret_ciphertext: null, secret_iv: null, secret_tag: null, last_used_step: null, failed_attempts: 0, locked_until: null });
    const rcAfter = await ctx.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM recovery_codes WHERE user_id = ${userId}::uuid`;
    expect(Number(rcAfter[0].count)).toBe(0);

    // --- login không còn hỏi 2FA
    await clearRateLimits(ctx);
    const plainClient = makeClient(ctx);
    const plain = await plainClient.post(`${API}/auth/login`, { identifier: email, password: STRONG_PASSWORD });
    expect(plain.status).toBe(200);
    expect(plain.body.twoFactorRequired).toBeUndefined();
    expect(plain.body.user.email).toBe(email);
    expect(plainClient.cookies.access_token).toBeTruthy();
  });

  it('non-enabled disable → 422 INVALID_STATE; disable bằng reauth TOTP', async () => {
    const { client } = await registerUser(ctx, 'tfa-none');
    expectError(
      await client.post(`${API}/auth/2fa/disable`, { method: 'password', password: STRONG_PASSWORD }),
      422,
      'INVALID_STATE',
    );
    expectError(
      await client.post(`${API}/auth/2fa/recovery-codes/regenerate`, { method: 'password', password: STRONG_PASSWORD }),
      422,
      'INVALID_STATE',
    );

    // disable bằng mã TOTP (bước kế tiếp)
    const { client: c2 } = await registerUser(ctx, 'tfa-off');
    const { secret } = await enable2fa(c2);
    // mã sai → 401 INVALID_2FA_CODE
    expectError(await c2.post(`${API}/auth/2fa/disable`, { method: 'totp', code: invalidTotp(secret) }), 401, 'INVALID_2FA_CODE');
    // mã của bước enable (đã dùng) bị từ chối
    expectError(await c2.post(`${API}/auth/2fa/disable`, { method: 'totp', code: totpCode(secret) }), 401, 'INVALID_2FA_CODE');
    const ok = await c2.post(`${API}/auth/2fa/disable`, { method: 'totp', code: nextTotp(secret) });
    expect(ok.status).toBe(200);
    expect((await c2.get(`${API}/me`)).body.auth.twoFactorEnabled).toBe(false);
  });

  it('5 lần sai mã → khóa 15 phút (429), mã đúng vẫn bị từ chối cho tới khi hết khóa', async () => {
    const { client, email, userId } = await registerUser(ctx, 'tfa-lock');
    const { secret } = await enable2fa(client);
    await clearRateLimits(ctx);

    const { challengeToken } = await loginChallenge(email, STRONG_PASSWORD);
    const bad = invalidTotp(secret);
    for (let i = 1; i <= 4; i++) {
      const r = await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken, code: bad });
      expectError(r, 401, 'INVALID_2FA_CODE');
    }
    // lần sai thứ 5 → khóa ngay
    const fifth = await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken, code: bad });
    expectError(fifth, 429, 'RATE_LIMITED');
    expect(fifth.body.error.details.lockedUntil).toBeTruthy();
    const locked = await ctx.prisma.$queryRaw<Array<{ failed_attempts: number; locked_until: Date | null }>>`
      SELECT failed_attempts, locked_until FROM totp_secrets WHERE user_id = ${userId}::uuid`;
    expect(locked[0].failed_attempts).toBe(5);
    expect(locked[0].locked_until!.getTime()).toBeGreaterThan(Date.now());

    // xóa rate limit Redis để chắc chắn 429 đến từ khóa DB
    await clearRateLimits(ctx);
    const stillLocked = await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken, code: nextTotp(secret) });
    expectError(stillLocked, 429, 'RATE_LIMITED');
    expect(stillLocked.body.error.details.lockedUntil).toBeTruthy();

    // hết khóa → mã đúng được chấp nhận, reset bộ đếm
    await ctx.prisma.$executeRaw`UPDATE totp_secrets SET locked_until = now() - interval '1 minute' WHERE user_id = ${userId}::uuid`;
    const afterLock = await makeClient(ctx).post(`${API}/auth/login/2fa`, { challengeToken, code: nextTotp(secret) });
    expect(afterLock.status).toBe(200);
    const reset = await ctx.prisma.$queryRaw<Array<{ failed_attempts: number; locked_until: Date | null }>>`
      SELECT failed_attempts, locked_until FROM totp_secrets WHERE user_id = ${userId}::uuid`;
    expect(reset[0]).toMatchObject({ failed_attempts: 0, locked_until: null });
  });

  it('verifyTotp chấp nhận cửa sổ ±1 và từ chối mã ngoài cửa sổ / sai định dạng', async () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const now = 1_700_000_000_000;
    const cur = totpCode(secret, now);
    expect(verifyTotp(secret, cur, { nowMs: now })).toEqual({ valid: true, step: Math.floor(now / 30000) });
    expect(verifyTotp(secret, totpCode(secret, now - 30_000), { nowMs: now }).valid).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, now + 30_000), { nowMs: now }).valid).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, now + 60_000), { nowMs: now }).valid).toBe(false);
    expect(verifyTotp(secret, totpCode(secret, now - 60_000), { nowMs: now }).valid).toBe(false);
    expect(verifyTotp(secret, 'abcdef', { nowMs: now }).valid).toBe(false);
    expect(totpCode(secret, now)).toMatch(/^\d{6}$/);
    expect(cur).toBe(totpCode(secret, now + 1000));
  });
});

// ============================================================================
// OAuth2 (Google / GitHub / Microsoft)
// ============================================================================

const OAUTH_ENV_KEYS = [
  'OAUTH_GOOGLE_CLIENT_ID',
  'OAUTH_GOOGLE_CLIENT_SECRET',
  'OAUTH_GITHUB_CLIENT_ID',
  'OAUTH_GITHUB_CLIENT_SECRET',
  'OAUTH_MICROSOFT_CLIENT_ID',
  'OAUTH_MICROSOFT_CLIENT_SECRET',
  'OAUTH_REDIRECT_BASE',
  'WEB_ORIGIN',
] as const;
const ORIGINAL_OAUTH_ENV: Record<string, string | undefined> = Object.fromEntries(
  OAUTH_ENV_KEYS.map((k) => [k, process.env[k]]),
);
function setOAuthEnv(values: Partial<Record<(typeof OAUTH_ENV_KEYS)[number], string>>): void {
  for (const k of OAUTH_ENV_KEYS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
  process.env.OAUTH_REDIRECT_BASE = values.OAUTH_REDIRECT_BASE ?? 'http://localhost:4000/api/v1/auth/oauth';
  process.env.WEB_ORIGIN = ORIGIN;
}
function restoreOAuthEnv(): void {
  for (const k of OAUTH_ENV_KEYS) {
    if (ORIGINAL_OAUTH_ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ORIGINAL_OAUTH_ENV[k];
  }
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function makeFakeFetch(handler: (call: FetchCall) => Response | Promise<Response>) {
  return vi.fn(async (input: unknown, init?: { method?: string; headers?: unknown; body?: unknown }) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : String((input as { url?: string })?.url ?? input);
    const headers: Record<string, string> = {};
    const rawHeaders = init?.headers;
    if (rawHeaders instanceof Headers) rawHeaders.forEach((v, k) => (headers[k.toLowerCase()] = v));
    else if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) headers[k.toLowerCase()] = String(v);
    }
    let body: string | null = null;
    if (init?.body !== undefined && init?.body !== null) {
      body = typeof init.body === 'string' ? init.body : String(init.body);
    }
    return handler({ url, method: (init?.method ?? 'GET').toUpperCase(), headers, body });
  });
}

async function startOAuth(provider: string): Promise<{ state: string; challenge: string; url: URL; res: any }> {
  const res = await makeClient(ctx).get(`${API}/auth/oauth/${provider}`);
  expect(res.status).toBe(302);
  const url = new URL(String(res.headers.location));
  const state = url.searchParams.get('state')!;
  const challenge = url.searchParams.get('code_challenge')!;
  return { state, challenge, url, res };
}

async function oauthCallback(provider: string, params: Record<string, string>): Promise<{ res: any; client: TestClient }> {
  const client = makeClient(ctx);
  const qs = new URLSearchParams(params).toString();
  const res = await client.get(`${API}/auth/oauth/${provider}/callback?${qs}`);
  return { res, client };
}

describe('OAuth2 Google: authorize + PKCE + callback', () => {
  beforeAll(() => {
    setOAuthEnv({
      OAUTH_GOOGLE_CLIENT_ID: 'google-test-client',
      OAUTH_GOOGLE_CLIENT_SECRET: 'google-test-secret',
    });
  });
  afterAll(() => {
    restoreOAuthEnv();
  });

  function googleProfileFake(profile: { sub: string; email: string; email_verified: boolean; name?: string }, expected: { code: string; challenge: string }) {
    return makeFakeFetch((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        expect(call.method).toBe('POST');
        const form = new URLSearchParams(call.body ?? '');
        expect(form.get('grant_type')).toBe('authorization_code');
        expect(form.get('code')).toBe(expected.code);
        expect(form.get('client_id')).toBe('google-test-client');
        expect(form.get('client_secret')).toBe('google-test-secret');
        expect(form.get('redirect_uri')).toBe('http://localhost:4000/api/v1/auth/oauth/google/callback');
        const verifier = form.get('code_verifier') ?? '';
        expect(verifier.length).toBeGreaterThan(20);
        expect(createHash('sha256').update(verifier).digest('base64url')).toBe(expected.challenge);
        return jsonResponse({ access_token: 'google-access-token', token_type: 'Bearer' });
      }
      if (call.url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        expect(call.method).toBe('GET');
        expect(call.headers.authorization).toBe('Bearer google-access-token');
        return jsonResponse(profile);
      }
      throw new Error(`unexpected fetch ${call.url}`);
    });
  }

  it('providers: google enabled, provider chưa cấu hình bị từ chối', async () => {
    const res = await makeClient(ctx).get(`${API}/auth/oauth/providers`);
    expect(res.status).toBe(200);
    expect(res.body.providers).toEqual([
      { provider: 'google', enabled: true },
      { provider: 'github', enabled: false },
      { provider: 'microsoft', enabled: false },
    ]);
    expectError(await makeClient(ctx).get(`${API}/auth/oauth/facebook`), 400, 'UNSUPPORTED_PROVIDER');
    expectError(await makeClient(ctx).get(`${API}/auth/oauth/github`), 400, 'UNSUPPORTED_PROVIDER');
  });

  it('luồng đầy đủ: redirect authorize (state + PKCE S256) → callback tạo user mới → cookie → /me', async () => {
    const start = await startOAuth('google');
    const u = start.url;
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('client_id')).toBe('google-test-client');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/v1/auth/oauth/google/callback');
    expect(u.searchParams.get('scope')).toBe('openid email profile');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('state')).toBeTruthy();
    expect(u.searchParams.get('code_challenge')).toBeTruthy();
    expect(u.searchParams.get('access_type')).toBe('online');
    expect(u.searchParams.get('prompt')).toBe('select_account');

    const email = uniqueEmail('oauth-new');
    vi.stubGlobal('fetch', googleProfileFake({ sub: 'g-1', email, email_verified: true, name: 'OAuth User' }, { code: 'fake-code', challenge: start.challenge }));
    const { res, client } = await oauthCallback('google', { code: 'fake-code', state: start.state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/notes`);
    expect(findCookie(res, 'access_token')).toMatch(/HttpOnly/i);
    expect(findCookie(res, 'access_token')).toMatch(/SameSite=Lax/i);
    expect(findCookie(res, 'csrf_token')).not.toMatch(/HttpOnly/i);
    expect(client.cookies.access_token).toBeTruthy();

    const me = await client.get(`${API}/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.emailVerified).toBe(true);
    expect(me.body.user.displayName).toBe('OAuth User');
    expect(me.body.auth.hasPassword).toBe(false);
    expect(me.body.auth.linkedProviders).toEqual([{ provider: 'GOOGLE', email, linkedAt: expect.any(String) }]);

    const dbUser = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(dbUser.email_verified_at).not.toBeNull();
    expect(dbUser.password_hash).toBeNull();
    const identities = await ctx.prisma.$queryRaw<Array<{ user_id: string; provider: string; provider_account_id: string; email: string; email_verified: boolean }>>`
      SELECT user_id, provider::text AS provider, provider_account_id, email::text AS email, email_verified FROM auth_identities WHERE provider = 'GOOGLE' AND provider_account_id = 'g-1'`;
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({ user_id: dbUser.id, provider: 'GOOGLE', email, email_verified: true });
    expect(await ctx.prisma.userPreference.findUnique({ where: { user_id: dbUser.id } })).toBeTruthy();
    const cals = await ctx.prisma.calendar.findMany({ where: { owner_id: dbUser.id } });
    expect(cals).toHaveLength(1);
    expect(cals[0]).toMatchObject({ name: 'Cá nhân', is_default: true });
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: dbUser.id, success: true }, orderBy: { created_at: 'desc' } });
    expect(log?.method).toBe('OAUTH_GOOGLE');
    const auditRows = await ctx.prisma.$queryRaw<Array<{ action: string; changes: unknown }>>`
      SELECT action, changes FROM audit_logs WHERE actor_id = ${dbUser.id}::uuid AND action = 'auth.oauth_login'`;
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].changes).toMatchObject({ provider: 'google', isNewAccount: true });

    // dùng lại state → OAUTH_STATE_INVALID
    const replay = await oauthCallback('google', { code: 'fake-code', state: start.state });
    expect(replay.res.status).toBe(302);
    expect(replay.res.headers.location).toBe(`${ORIGIN}/login?oauthError=OAUTH_STATE_INVALID`);
    // state sai / thiếu
    expect((await oauthCallback('google', { code: 'x', state: 'bogus-state' })).res.headers.location).toBe(
      `${ORIGIN}/login?oauthError=OAUTH_STATE_INVALID`,
    );
    expect((await oauthCallback('google', { code: 'x' })).res.headers.location).toBe(`${ORIGIN}/login?oauthError=OAUTH_STATE_INVALID`);
  });

  it('callback ?error=access_denied hoặc thiếu code → OAUTH_FAILED', async () => {
    const s1 = await startOAuth('google');
    const denied = await oauthCallback('google', { error: 'access_denied', state: s1.state });
    expect(denied.res.status).toBe(302);
    expect(denied.res.headers.location).toBe(`${ORIGIN}/login?oauthError=OAUTH_FAILED`);
    const s2 = await startOAuth('google');
    const noCode = await oauthCallback('google', { state: s2.state });
    expect(noCode.res.headers.location).toBe(`${ORIGIN}/login?oauthError=OAUTH_FAILED`);
    expect(noCode.client.cookies.access_token).toBeUndefined();
  });

  it('email provider chưa xác thực → EMAIL_NOT_VERIFIED, không tạo gì', async () => {
    const start = await startOAuth('google');
    const email = uniqueEmail('oauth-unv');
    vi.stubGlobal('fetch', googleProfileFake({ sub: 'g-4', email, email_verified: false, name: 'Unverified' }, { code: 'c', challenge: start.challenge }));
    const { res, client } = await oauthCallback('google', { code: 'c', state: start.state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/login?oauthError=EMAIL_NOT_VERIFIED`);
    expect(client.cookies.access_token).toBeUndefined();
    expect(await ctx.prisma.user.findUnique({ where: { email } })).toBeNull();
    const ids = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM auth_identities WHERE provider_account_id = 'g-4'`;
    expect(ids).toHaveLength(0);
  });

  it('email đã có tài khoản + đã xác thực → tự động liên kết; chưa xác thực → ACCOUNT_LINK_REQUIRED', async () => {
    // --- verified user → auto-link
    const verified = await registerUser(ctx, 'oauth-verified');
    await ctx.prisma.user.update({ where: { id: verified.userId }, data: { email_verified_at: new Date() } });
    const s1 = await startOAuth('google');
    vi.stubGlobal('fetch', googleProfileFake({ sub: 'g-2', email: verified.email, email_verified: true, name: 'Linked' }, { code: 'c2', challenge: s1.challenge }));
    const linked = await oauthCallback('google', { code: 'c2', state: s1.state });
    expect(linked.res.status).toBe(302);
    expect(linked.res.headers.location).toBe(`${ORIGIN}/notes`);
    expect(linked.client.cookies.access_token).toBeTruthy();
    const me = await linked.client.get(`${API}/me`);
    expect(me.body.user.id).toBe(verified.userId);
    const idRows = await ctx.prisma.$queryRaw<Array<{ user_id: string; provider: string; email_verified: boolean }>>`
      SELECT user_id, provider::text AS provider, email_verified FROM auth_identities WHERE provider_account_id = 'g-2'`;
    expect(idRows).toHaveLength(1);
    expect(idRows[0]).toMatchObject({ user_id: verified.userId, provider: 'GOOGLE', email_verified: true });

    // --- unverified user → ACCOUNT_LINK_REQUIRED, không tạo identity / phiên mới
    const unverified = await registerUser(ctx, 'oauth-unverified');
    const sessionsBefore = await ctx.prisma.session.count({ where: { user_id: unverified.userId } });
    const s2 = await startOAuth('google');
    vi.stubGlobal('fetch', googleProfileFake({ sub: 'g-3', email: unverified.email, email_verified: true, name: 'Not Linked' }, { code: 'c3', challenge: s2.challenge }));
    const blocked = await oauthCallback('google', { code: 'c3', state: s2.state });
    expect(blocked.res.status).toBe(302);
    expect(blocked.res.headers.location).toBe(`${ORIGIN}/login?oauthError=ACCOUNT_LINK_REQUIRED`);
    expect(blocked.client.cookies.access_token).toBeUndefined();
    const g3 = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM auth_identities WHERE provider_account_id = 'g-3'`;
    expect(g3).toHaveLength(0);
    const sessionsAfter = await ctx.prisma.session.count({ where: { user_id: unverified.userId } });
    expect(sessionsAfter).toBe(sessionsBefore);
  });
});

describe('OAuth2 + 2FA: challenge qua cookie twofa_challenge', () => {
  beforeAll(() => {
    setOAuthEnv({
      OAUTH_GOOGLE_CLIENT_ID: 'google-test-client',
      OAUTH_GOOGLE_CLIENT_SECRET: 'google-test-secret',
    });
  });
  afterAll(() => {
    restoreOAuthEnv();
  });

  it('user bật 2FA đăng nhập OAuth → /login?twoFactor=1 + cookie twofa_challenge (không HttpOnly), hoàn tất bằng /auth/login/2fa', async () => {
    const { client, email } = await registerUser(ctx, 'oauth-2fa');
    const { secret } = await enable2fa(client);
    await ctx.prisma.user.update({ where: { id: (await ctx.prisma.user.findUniqueOrThrow({ where: { email } })).id }, data: { email_verified_at: new Date() } });
    await clearRateLimits(ctx);

    const start = await startOAuth('google');
    const fake = makeFakeFetch((call) => {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        const form = new URLSearchParams(call.body ?? '');
        expect(createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')).toBe(start.challenge);
        return jsonResponse({ access_token: 'ga-2fa' });
      }
      if (call.url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return jsonResponse({ sub: 'g-2fa', email, email_verified: true, name: '2FA OAuth' });
      }
      throw new Error(`unexpected fetch ${call.url}`);
    });
    vi.stubGlobal('fetch', fake);

    const { res, client: cbClient } = await oauthCallback('google', { code: 'code-2fa', state: start.state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/login?twoFactor=1`);
    expect(findCookie(res, 'access_token')).toBeUndefined();
    const challengeCookie = findCookie(res, 'twofa_challenge');
    expect(challengeCookie).toBeTruthy();
    expect(challengeCookie).not.toMatch(/HttpOnly/i);
    expect(challengeCookie).toMatch(/SameSite=Lax/i);
    expect(challengeCookie).toMatch(/Max-Age=600/);
    expect(cbClient.cookies.access_token).toBeUndefined();
    const challengeToken = cbClient.cookies.twofa_challenge;
    expect(challengeToken).toBeTruthy();
    // chưa tạo phiên mới cho lần đăng nhập này (chỉ còn phiên từ lúc register)
    const dbUser = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(await ctx.prisma.session.count({ where: { user_id: dbUser.id } })).toBe(1);
    // identity đã auto-link
    const identity = await ctx.prisma.$queryRaw<Array<{ user_id: string }>>`
      SELECT user_id FROM auth_identities WHERE provider = 'GOOGLE' AND provider_account_id = 'g-2fa'`;
    expect(identity[0]?.user_id).toBe(dbUser.id);

    // hoàn tất 2FA bằng mã TOTP
    const finishClient = makeClient(ctx);
    finishClient.cookies.twofa_challenge = challengeToken;
    const finish = await finishClient.post(`${API}/auth/login/2fa`, {
      challengeToken,
      code: nextTotp(secret),
    });
    expect(finish.status).toBe(200);
    expect(finish.body.user.email).toBe(email);
    expect(findCookie(finish, 'access_token')).toMatch(/HttpOnly/i);
    expect(findCookie(finish, 'access_token')).toMatch(/Max-Age=900/);
    const cleared = findCookie(finish, 'twofa_challenge');
    expect(cleared).toBeTruthy();
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/i);
    expect(finishClient.cookies.access_token).toBeTruthy();
    expect(finishClient.cookies.twofa_challenge).toBeUndefined();
    expect((await finishClient.get(`${API}/me`)).status).toBe(200);
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: dbUser.id, success: true }, orderBy: { created_at: 'desc' } });
    expect(log?.method).toBe('OAUTH_GOOGLE');
  });
});

describe('OAuth2 GitHub: liên kết / gỡ liên kết', () => {
  beforeAll(() => {
    setOAuthEnv({
      OAUTH_GITHUB_CLIENT_ID: 'github-test-client',
      OAUTH_GITHUB_CLIENT_SECRET: 'github-test-secret',
    });
  });
  afterAll(() => {
    restoreOAuthEnv();
  });

  interface GhAccount {
    id: number;
    email: string;
    verified: boolean;
    login?: string;
    name?: string;
  }

  function githubFake(expected: { code: string; challenge: string; account: GhAccount }) {
    return makeFakeFetch((call) => {
      if (call.url === 'https://github.com/login/oauth/access_token') {
        expect(call.method).toBe('POST');
        expect(call.headers.accept).toContain('application/json');
        const json = JSON.parse(call.body ?? '{}') as Record<string, string>;
        expect(json.grant_type).toBe('authorization_code');
        expect(json.code).toBe(expected.code);
        expect(json.client_id).toBe('github-test-client');
        expect(json.client_secret).toBe('github-test-secret');
        expect(json.redirect_uri).toBe('http://localhost:4000/api/v1/auth/oauth/github/callback');
        expect(createHash('sha256').update(json.code_verifier ?? '').digest('base64url')).toBe(expected.challenge);
        return jsonResponse({ access_token: 'gh-access-token', token_type: 'bearer' });
      }
      if (call.url === 'https://api.github.com/user/emails') {
        expect(call.method).toBe('GET');
        expect(call.headers.authorization).toBe('Bearer gh-access-token');
        return jsonResponse([
          { email: 'secondary-unverified@test.local', primary: false, verified: false },
          { email: expected.account.email, primary: true, verified: expected.account.verified },
        ]);
      }
      if (call.url === 'https://api.github.com/user') {
        expect(call.method).toBe('GET');
        expect(call.headers.authorization).toBe('Bearer gh-access-token');
        return jsonResponse({ id: expected.account.id, login: expected.account.login ?? 'octocat', name: expected.account.name ?? null });
      }
      throw new Error(`unexpected fetch ${call.url}`);
    });
  }

  it('user mật khẩu liên kết GitHub → /settings?oauthLinked=github → /me linkedProviders → gỡ liên kết', async () => {
    const { client, email, userId } = await registerUser(ctx, 'gh-link');
    expect((await client.get(`${API}/me`)).body.auth.linkedProviders).toEqual([]);

    const linkStart = await client.post(`${API}/auth/oauth/github/link`);
    expect(linkStart.status).toBe(200);
    const authUrl = new URL(linkStart.body.authorizeUrl);
    expect(authUrl.origin + authUrl.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(authUrl.searchParams.get('client_id')).toBe('github-test-client');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/v1/auth/oauth/github/callback');
    expect(authUrl.searchParams.get('scope')).toBe('read:user user:email');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const state = authUrl.searchParams.get('state')!;
    const challenge = authUrl.searchParams.get('code_challenge')!;
    expect(state).toBeTruthy();
    expect(challenge).toBeTruthy();

    vi.stubGlobal('fetch', githubFake({ code: 'gh-code', challenge, account: { id: 12345, email, verified: true, name: 'Octo Cat' } }));
    const { res: cbRes, client: cbClient } = await oauthCallback('github', { code: 'gh-code', state });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toBe(`${ORIGIN}/settings?oauthLinked=github`);
    // chế độ link không tạo phiên / không set cookie xác thực
    expect(cbClient.cookies.access_token).toBeUndefined();
    expect(findCookie(cbRes, 'access_token')).toBeUndefined();

    const rows = await ctx.prisma.$queryRaw<Array<{ user_id: string; provider: string; provider_account_id: string; email: string; email_verified: boolean }>>`
      SELECT user_id, provider::text AS provider, provider_account_id, email::text AS email, email_verified
      FROM auth_identities WHERE user_id = ${userId}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: 'GITHUB', provider_account_id: '12345', email, email_verified: true });

    const me = await client.get(`${API}/me`);
    expect(me.body.auth.linkedProviders).toEqual([{ provider: 'GITHUB', email, linkedAt: expect.any(String) }]);

    // gỡ liên kết — vẫn còn mật khẩu
    const unlink = await client.delete(`${API}/auth/oauth/github`);
    expect(unlink.status).toBe(200);
    expect(unlink.body).toEqual({ ok: true });
    expect((await client.get(`${API}/me`)).body.auth.linkedProviders).toEqual([]);
    expectError(await client.delete(`${API}/auth/oauth/github`), 404, 'NOT_FOUND');
    expectError(await client.delete(`${API}/auth/oauth/google`), 404, 'NOT_FOUND');
    const auditRows = await ctx.prisma.$queryRaw<Array<{ action: string }>>`
      SELECT action FROM audit_logs WHERE actor_id = ${userId}::uuid AND action IN ('auth.oauth_link', 'auth.oauth_unlink')`;
    expect(auditRows.map((a) => a.action).sort()).toEqual(['auth.oauth_link', 'auth.oauth_unlink']);
  });

  it('user chỉ có OAuth (không mật khẩu): gỡ liên kết cuối cùng → 422 LAST_LOGIN_METHOD', async () => {
    const start = await startOAuth('github');
    const email = uniqueEmail('gh-only');
    vi.stubGlobal('fetch', githubFake({ code: 'gh-only-code', challenge: start.challenge, account: { id: 777, email, verified: true, login: 'only', name: 'Only OAuth' } }));
    const { res, client } = await oauthCallback('github', { code: 'gh-only-code', state: start.state });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ORIGIN}/notes`);
    expect(client.cookies.access_token).toBeTruthy();

    const me = await client.get(`${API}/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.emailVerified).toBe(true);
    expect(me.body.user.displayName).toBe('Only OAuth');
    expect(me.body.auth).toMatchObject({ hasPassword: false, twoFactorEnabled: false });
    expect(me.body.auth.linkedProviders).toEqual([{ provider: 'GITHUB', email, linkedAt: expect.any(String) }]);
    const dbUser = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(dbUser.password_hash).toBeNull();

    expectError(await client.delete(`${API}/auth/oauth/github`), 422, 'LAST_LOGIN_METHOD');
    const rows = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM auth_identities WHERE user_id = ${dbUser.id}::uuid`;
    expect(rows).toHaveLength(1);
  });

  it('identity đã thuộc user khác hoặc user đã liên kết provider → IDENTITY_ALREADY_LINKED', async () => {
    const userA = await registerUser(ctx, 'gh-a');
    const linkA = await userA.client.post(`${API}/auth/oauth/github/link`);
    const urlA = new URL(linkA.body.authorizeUrl);
    vi.stubGlobal(
      'fetch',
      githubFake({ code: 'code-a', challenge: urlA.searchParams.get('code_challenge')!, account: { id: 55555, email: userA.email, verified: true } }),
    );
    const cbA = await oauthCallback('github', { code: 'code-a', state: urlA.searchParams.get('state')! });
    expect(cbA.res.status).toBe(302);
    expect(cbA.res.headers.location).toBe(`${ORIGIN}/settings?oauthLinked=github`);

    // user B cố liên kết cùng GitHub account (55555) → đã thuộc user A
    const userB = await registerUser(ctx, 'gh-b');
    const linkB = await userB.client.post(`${API}/auth/oauth/github/link`);
    const urlB = new URL(linkB.body.authorizeUrl);
    vi.stubGlobal(
      'fetch',
      githubFake({ code: 'code-b', challenge: urlB.searchParams.get('code_challenge')!, account: { id: 55555, email: userB.email, verified: true } }),
    );
    const cbB = await oauthCallback('github', { code: 'code-b', state: urlB.searchParams.get('state')! });
    expect(cbB.res.status).toBe(302);
    expect(cbB.res.headers.location).toBe(`${ORIGIN}/settings?oauthError=IDENTITY_ALREADY_LINKED`);
    const bRows = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM auth_identities WHERE user_id = ${userB.userId}::uuid`;
    expect(bRows).toHaveLength(0);

    // user A đã có identity GITHUB → liên kết thêm tài khoản GitHub khác cũng bị chặn
    const linkA2 = await userA.client.post(`${API}/auth/oauth/github/link`);
    const urlA2 = new URL(linkA2.body.authorizeUrl);
    vi.stubGlobal(
      'fetch',
      githubFake({ code: 'code-a2', challenge: urlA2.searchParams.get('code_challenge')!, account: { id: 55556, email: userA.email, verified: true } }),
    );
    const cbA2 = await oauthCallback('github', { code: 'code-a2', state: urlA2.searchParams.get('state')! });
    expect(cbA2.res.status).toBe(302);
    expect(cbA2.res.headers.location).toBe(`${ORIGIN}/settings?oauthError=IDENTITY_ALREADY_LINKED`);
    const aRows = await ctx.prisma.$queryRaw<Array<{ provider_account_id: string }>>`
      SELECT provider_account_id FROM auth_identities WHERE user_id = ${userA.userId}::uuid`;
    expect(aRows).toHaveLength(1);
    expect(aRows[0].provider_account_id).toBe('55555');

    // email provider chưa xác thực khi link → EMAIL_NOT_VERIFIED
    const userC = await registerUser(ctx, 'gh-c');
    const linkC = await userC.client.post(`${API}/auth/oauth/github/link`);
    const urlC = new URL(linkC.body.authorizeUrl);
    vi.stubGlobal(
      'fetch',
      githubFake({ code: 'code-c', challenge: urlC.searchParams.get('code_challenge')!, account: { id: 66666, email: userC.email, verified: false } }),
    );
    const cbC = await oauthCallback('github', { code: 'code-c', state: urlC.searchParams.get('state')! });
    expect(cbC.res.status).toBe(302);
    expect(cbC.res.headers.location).toBe(`${ORIGIN}/settings?oauthError=EMAIL_NOT_VERIFIED`);
    const cRows = await ctx.prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM auth_identities WHERE user_id = ${userC.userId}::uuid`;
    expect(cRows).toHaveLength(0);
  });

  it('state của link chỉ dùng được 1 lần', async () => {
    const { client } = await registerUser(ctx, 'gh-state');
    const link = await client.post(`${API}/auth/oauth/github/link`);
    const url = new URL(link.body.authorizeUrl);
    const state = url.searchParams.get('state')!;
    vi.stubGlobal('fetch', githubFake({ code: 'code-s', challenge: url.searchParams.get('code_challenge')!, account: { id: 88888, email: 'gh-state@test.local', verified: true } }));
    const first = await oauthCallback('github', { code: 'code-s', state });
    expect(first.res.headers.location).toBe(`${ORIGIN}/settings?oauthLinked=github`);
    const second = await oauthCallback('github', { code: 'code-s', state });
    expect(second.res.status).toBe(302);
    expect(second.res.headers.location).toBe(`${ORIGIN}/login?oauthError=OAUTH_STATE_INVALID`);
  });
});

describe('OAuth2 Microsoft: authorize + PKCE + userinfo', () => {
  beforeAll(() => {
    setOAuthEnv({
      OAUTH_MICROSOFT_CLIENT_ID: 'ms-test-client',
      OAUTH_MICROSOFT_CLIENT_SECRET: 'ms-test-secret',
    });
  });
  afterAll(() => {
    restoreOAuthEnv();
  });

  function msFake(profile: Record<string, unknown>, expected: { code: string; challenge: string }) {
    return makeFakeFetch((call) => {
      if (call.url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
        expect(call.method).toBe('POST');
        const form = new URLSearchParams(call.body ?? '');
        expect(form.get('grant_type')).toBe('authorization_code');
        expect(form.get('code')).toBe(expected.code);
        expect(form.get('client_id')).toBe('ms-test-client');
        expect(form.get('client_secret')).toBe('ms-test-secret');
        expect(form.get('redirect_uri')).toBe('http://localhost:4000/api/v1/auth/oauth/microsoft/callback');
        expect(createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')).toBe(expected.challenge);
        return jsonResponse({ access_token: 'ms-access-token', token_type: 'Bearer' });
      }
      if (call.url === 'https://graph.microsoft.com/oidc/userinfo') {
        expect(call.headers.authorization).toBe('Bearer ms-access-token');
        return jsonResponse(profile);
      }
      throw new Error(`unexpected fetch ${call.url}`);
    });
  }

  it('authorize URL đúng; email_verified thiếu → EMAIL_NOT_VERIFIED; email_verified=true tạo user với preferred_username', async () => {
    const start = await startOAuth('microsoft');
    const u = start.url;
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(u.searchParams.get('client_id')).toBe('ms-test-client');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('response_mode')).toBe('query');
    expect(u.searchParams.get('scope')).toBe('openid email profile User.Read');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:4000/api/v1/auth/oauth/microsoft/callback');

    const email = uniqueEmail('ms-user');
    vi.stubGlobal('fetch', msFake({ sub: 'ms-1', preferred_username: email, name: 'MS User' }, { code: 'ms-code', challenge: start.challenge }));
    const notVerified = await oauthCallback('microsoft', { code: 'ms-code', state: start.state });
    expect(notVerified.res.status).toBe(302);
    expect(notVerified.res.headers.location).toBe(`${ORIGIN}/login?oauthError=EMAIL_NOT_VERIFIED`);

    const start2 = await startOAuth('microsoft');
    vi.stubGlobal(
      'fetch',
      msFake({ sub: 'ms-2', email, email_verified: true, name: 'MS User' }, { code: 'ms-code-2', challenge: start2.challenge }),
    );
    const ok = await oauthCallback('microsoft', { code: 'ms-code-2', state: start2.state });
    expect(ok.res.status).toBe(302);
    expect(ok.res.headers.location).toBe(`${ORIGIN}/notes`);
    expect(ok.client.cookies.access_token).toBeTruthy();
    const me = await ok.client.get(`${API}/me`);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.emailVerified).toBe(true);
    expect(me.body.user.displayName).toBe('MS User');
    expect(me.body.auth.linkedProviders).toEqual([{ provider: 'MICROSOFT', email, linkedAt: expect.any(String) }]);
    const log = await ctx.prisma.loginLog.findFirst({ where: { user_id: me.body.user.id, success: true }, orderBy: { created_at: 'desc' } });
    expect(log?.method).toBe('OAUTH_MICROSOFT');
  });
});
