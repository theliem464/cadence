import { createHash } from 'crypto';

/**
 * OAuth2 adapter registry (authorization code + PKCE S256).
 * Cấu hình đọc từ env tại thời điểm gọi (để test có thể set process.env).
 * Mọi HTTP call dùng global fetch để test có thể stub.
 */

export const OAUTH_PROVIDERS = ['google', 'github', 'microsoft'] as const;
export type OAuthProviderName = (typeof OAUTH_PROVIDERS)[number];

export function isOAuthProvider(value: unknown): value is OAuthProviderName {
  return typeof value === 'string' && (OAUTH_PROVIDERS as readonly string[]).includes(value);
}

export function normalizeProvider(value: string): OAuthProviderName | null {
  const lower = value.toLowerCase();
  return (OAUTH_PROVIDERS as readonly string[]).includes(lower) ? (lower as OAuthProviderName) : null;
}

export function providerEnum(provider: OAuthProviderName): 'GOOGLE' | 'GITHUB' | 'MICROSOFT' {
  return provider.toUpperCase() as 'GOOGLE' | 'GITHUB' | 'MICROSOFT';
}

export function providerCredentials(provider: OAuthProviderName): { clientId: string; clientSecret: string } {
  const prefix = `OAUTH_${provider.toUpperCase()}`;
  return {
    clientId: (process.env[`${prefix}_CLIENT_ID`] ?? '').trim(),
    clientSecret: (process.env[`${prefix}_CLIENT_SECRET`] ?? '').trim(),
  };
}

export function isProviderEnabled(provider: OAuthProviderName): boolean {
  const { clientId, clientSecret } = providerCredentials(provider);
  return Boolean(clientId && clientSecret);
}

export function oauthRedirectBase(): string {
  return (process.env.OAUTH_REDIRECT_BASE ?? 'http://localhost:4000/api/v1/auth/oauth').replace(/\/+$/, '');
}

export function oauthRedirectUri(provider: OAuthProviderName): string {
  return `${oauthRedirectBase()}/${provider}/callback`;
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}

export interface ExchangeParams {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
}

export interface OAuthProfile {
  providerAccountId: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export interface OAuthProviderAdapter {
  name: OAuthProviderName;
  buildAuthorizeUrl(params: AuthorizeParams): string;
  exchangeCode(params: ExchangeParams): Promise<string>;
  fetchProfile(accessToken: string): Promise<OAuthProfile>;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  if (!res.ok) throw new Error(`OAuth provider responded with status ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function assertAccessToken(data: Record<string, unknown>): string {
  const token = data.access_token;
  if (typeof token !== 'string' || token.length === 0) throw new Error('OAuth token response missing access_token');
  return token;
}

const google: OAuthProviderAdapter = {
  name: 'google',
  buildAuthorizeUrl({ clientId, redirectUri, state, codeChallenge }) {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      access_type: 'online',
      prompt: 'select_account',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  },
  async exchangeCode({ clientId, clientSecret, redirectUri, code, codeVerifier }) {
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    return assertAccessToken(await readJson(res));
  },
  async fetchProfile(accessToken) {
    const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    const data = await readJson(res);
    return {
      providerAccountId: String(data.sub ?? ''),
      email: typeof data.email === 'string' ? data.email : null,
      emailVerified: data.email_verified === true,
      name: typeof data.name === 'string' ? data.name : null,
    };
  },
};

const github: OAuthProviderAdapter = {
  name: 'github',
  buildAuthorizeUrl({ clientId, redirectUri, state, codeChallenge }) {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  },
  async exchangeCode({ clientId, clientSecret, redirectUri, code, codeVerifier }) {
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
      }),
    });
    return assertAccessToken(await readJson(res));
  },
  async fetchProfile(accessToken) {
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
    const emailsRes = await fetch('https://api.github.com/user/emails', { method: 'GET', headers });
    if (!emailsRes.ok) throw new Error(`GitHub emails responded with status ${emailsRes.status}`);
    const emails = (await emailsRes.json()) as Array<{ email?: string; primary?: boolean; verified?: boolean }>;
    const list = Array.isArray(emails) ? emails : [];
    const chosen = list.find((e) => e.primary && e.verified) ?? list.find((e) => e.verified);
    const userRes = await fetch('https://api.github.com/user', { method: 'GET', headers });
    const user = await readJson(userRes);
    return {
      providerAccountId: String(user.id ?? ''),
      email: chosen?.email ?? null,
      emailVerified: Boolean(chosen?.verified),
      name: typeof user.name === 'string' && user.name.length > 0 ? user.name : typeof user.login === 'string' ? user.login : null,
    };
  },
};

const microsoft: OAuthProviderAdapter = {
  name: 'microsoft',
  buildAuthorizeUrl({ clientId, redirectUri, state, codeChallenge }) {
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: 'openid email profile User.Read',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
  },
  async exchangeCode({ clientId, clientSecret, redirectUri, code, codeVerifier }) {
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: codeVerifier,
    });
    const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
    return assertAccessToken(await readJson(res));
  },
  async fetchProfile(accessToken) {
    const res = await fetch('https://graph.microsoft.com/oidc/userinfo', {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    const data = await readJson(res);
    const email =
      (typeof data.email === 'string' && data.email.length > 0 ? data.email : null) ??
      (typeof data.preferred_username === 'string' && data.preferred_username.length > 0 ? data.preferred_username : null);
    return {
      providerAccountId: String(data.sub ?? ''),
      email,
      emailVerified: data.email_verified === true,
      name: typeof data.name === 'string' ? data.name : null,
    };
  },
};

const ADAPTERS: Record<OAuthProviderName, OAuthProviderAdapter> = { google, github, microsoft };

export function getOAuthAdapter(provider: OAuthProviderName): OAuthProviderAdapter {
  return ADAPTERS[provider];
}