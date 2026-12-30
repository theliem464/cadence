import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { AuditService } from '../../infra/audit.service';
import { SettingsService } from '../../infra/settings.service';
import { ApiError } from '../../common/api-error';
import { normalizeIp, randomToken } from '../../common/crypto';
import { parseUserAgent } from '../../common/user-agent';
import { cfg } from '../../config';
import { SessionService, type ClientMeta, type IssuedTokens } from './session.service';
import {
  OAUTH_PROVIDERS,
  getOAuthAdapter,
  isProviderEnabled,
  normalizeProvider,
  oauthRedirectUri,
  pkceChallenge,
  providerCredentials,
  providerEnum,
  type OAuthProfile,
  type OAuthProviderName,
} from './oauth';

type OAuthLoginMethod = 'OAUTH_GOOGLE' | 'OAUTH_GITHUB' | 'OAUTH_MICROSOFT';
type OauthMode = 'login' | 'link';

interface OAuthState {
  provider: OAuthProviderName;
  verifier: string;
  mode: OauthMode;
  userId?: string;
}

interface UserRowLite {
  id: string;
  email: string | null;
  email_verified_at: Date | null;
  password_hash: string | null;
  display_name: string;
  global_role: 'SUPER_ADMIN' | 'ADMIN' | 'USER';
  status: 'ACTIVE' | 'LOCKED' | 'DISABLED' | 'PENDING_DELETION';
  storage_quota_bytes: bigint | number;
  storage_used_bytes: bigint | number;
  last_login_at: Date | null;
  created_at: Date;
  deleted_at: Date | null;
}

export interface OAuthCallbackResult {
  redirectUrl: string;
  tokens?: IssuedTokens;
  twofaChallengeToken?: string;
}

const STATE_TTL_SECONDS = 600;

@Injectable()
export class OAuthService {
  private readonly logger = new Logger('OAuth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private get webOrigin(): string {
    return cfg.webOrigin;
  }

  private loginErrorUrl(code: string): string {
    return `${this.webOrigin}/login?oauthError=${code}`;
  }

  private settingsErrorUrl(code: string): string {
    return `${this.webOrigin}/settings?oauthError=${code}`;
  }

  private errorUrl(mode: OauthMode | null, code: string): string {
    return mode === 'link' ? this.settingsErrorUrl(code) : this.loginErrorUrl(code);
  }

  providers(): { providers: Array<{ provider: OAuthProviderName; enabled: boolean }> } {
    return {
      providers: OAUTH_PROVIDERS.map((provider) => ({ provider, enabled: isProviderEnabled(provider) })),
    };
  }

  private requireEnabled(providerParam: string): OAuthProviderName {
    const provider = normalizeProvider(providerParam);
    if (!provider || !isProviderEnabled(provider)) throw ApiError.badRequest('UNSUPPORTED_PROVIDER');
    return provider;
  }

  private async createState(provider: OAuthProviderName, mode: OauthMode, userId?: string): Promise<{
    state: string;
    verifier: string;
    authorizeUrl: string;
  }> {
    const { clientId } = providerCredentials(provider);
    const state = randomToken(24);
    const verifier = randomToken(48);
    const challenge = pkceChallenge(verifier);
    const payload: OAuthState = { provider, verifier, mode, ...(userId ? { userId } : {}) };
    await this.redis.set(`oauth:state:${state}`, JSON.stringify(payload), STATE_TTL_SECONDS);
    const authorizeUrl = getOAuthAdapter(provider).buildAuthorizeUrl({
      clientId,
      redirectUri: oauthRedirectUri(provider),
      state,
      codeChallenge: challenge,
    });
    return { state, verifier, authorizeUrl };
  }

  async startLogin(providerParam: string): Promise<{ authorizeUrl: string }> {
    const provider = this.requireEnabled(providerParam);
    const { authorizeUrl } = await this.createState(provider, 'login');
    return { authorizeUrl };
  }

  async startLink(userId: string, providerParam: string): Promise<{ authorizeUrl: string }> {
    const provider = this.requireEnabled(providerParam);
    const { authorizeUrl } = await this.createState(provider, 'link', userId);
    return { authorizeUrl };
  }

  private async takeState(state: string): Promise<OAuthState | null> {
    const key = `oauth:state:${state}`;
    let raw: string | null = null;
    try {
      // GETDEL tương đương bằng Lua (tương thích Redis cũ không có lệnh GETDEL)
      raw = (await this.redis.client.eval(
        "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]) end; return v",
        1,
        key,
      )) as string | null;
    } catch (err) {
      this.logger.warn(`oauth state take failed: ${(err as Error).message}`);
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as OAuthState;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.verifier !== 'string') return null;
      if (parsed.mode !== 'login' && parsed.mode !== 'link') return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private userErrorCode(user: Pick<UserRowLite, 'deleted_at' | 'status'>): string {
    if (user.status === 'LOCKED') return 'ACCOUNT_LOCKED';
    if (user.status === 'DISABLED') return 'ACCOUNT_DISABLED';
    if (user.status === 'PENDING_DELETION') return 'INVALID';
    if (user.deleted_at) return 'INVALID';
    if (user.status !== 'ACTIVE') return 'INVALID';
    return '';
  }

  async callback(
    providerParam: string,
    params: { code?: string; state?: string; error?: string },
    meta: ClientMeta,
  ): Promise<OAuthCallbackResult> {
    const provider = normalizeProvider(providerParam);
    if (!provider) return { redirectUrl: this.loginErrorUrl('OAUTH_STATE_INVALID') };

    if (!params.state) return { redirectUrl: this.loginErrorUrl('OAUTH_STATE_INVALID') };
    const st = await this.takeState(params.state);
    if (!st || st.provider !== provider) return { redirectUrl: this.loginErrorUrl('OAUTH_STATE_INVALID') };
    const mode: OauthMode = st.mode;

    if (params.error || !params.code) {
      return { redirectUrl: this.errorUrl(mode, 'OAUTH_FAILED') };
    }

    let profile: OAuthProfile;
    try {
      const { clientId, clientSecret } = providerCredentials(provider);
      if (!clientId || !clientSecret) return { redirectUrl: this.errorUrl(mode, 'OAUTH_FAILED') };
      const adapter = getOAuthAdapter(provider);
      const accessToken = await adapter.exchangeCode({
        clientId,
        clientSecret,
        redirectUri: oauthRedirectUri(provider),
        code: params.code,
        codeVerifier: st.verifier,
      });
      profile = await adapter.fetchProfile(accessToken);
    } catch (err) {
      this.logger.warn(`OAuth ${provider} callback failed: ${(err as Error).message}`);
      return { redirectUrl: this.errorUrl(mode, 'OAUTH_FAILED') };
    }

    if (!profile.email || profile.emailVerified !== true || !profile.providerAccountId) {
      return { redirectUrl: this.errorUrl(mode, 'EMAIL_NOT_VERIFIED') };
    }
    const email = profile.email.trim().toLowerCase();

    if (mode === 'link') {
      return this.handleLink(provider, st, profile, email, meta);
    }
    return this.handleLogin(provider, profile, email, meta);
  }

  private async handleLink(
    provider: OAuthProviderName,
    st: OAuthState,
    profile: OAuthProfile,
    email: string,
    meta: ClientMeta,
  ): Promise<OAuthCallbackResult> {
    if (!st.userId) return { redirectUrl: this.loginErrorUrl('OAUTH_STATE_INVALID') };
    const user = await this.prisma.user.findUnique({ where: { id: st.userId } });
    if (!user) return { redirectUrl: this.settingsErrorUrl('INVALID') };
    const userError = this.userErrorCode(user);
    if (userError) return { redirectUrl: this.settingsErrorUrl(userError) };

    const existing = await this.prisma.$queryRaw<Array<{ id: string; user_id: string }>>`
      SELECT id, user_id FROM auth_identities
      WHERE provider = ${providerEnum(provider)}::oauth_provider AND provider_account_id = ${profile.providerAccountId}
      LIMIT 1`;
    if (existing.length > 0) return { redirectUrl: this.settingsErrorUrl('IDENTITY_ALREADY_LINKED') };
    const existingForProvider = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM auth_identities
      WHERE user_id = ${user.id}::uuid AND provider = ${providerEnum(provider)}::oauth_provider
      LIMIT 1`;
    if (existingForProvider.length > 0) return { redirectUrl: this.settingsErrorUrl('IDENTITY_ALREADY_LINKED') };

    try {
      await this.prisma.$executeRaw`
        INSERT INTO auth_identities (user_id, provider, provider_account_id, email, email_verified)
        VALUES (${user.id}::uuid, ${providerEnum(provider)}::oauth_provider, ${profile.providerAccountId}, ${email}::citext, true)`;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { redirectUrl: this.settingsErrorUrl('IDENTITY_ALREADY_LINKED') };
      }
      throw err;
    }
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.oauth_link',
      resourceType: 'user',
      resourceId: user.id,
      changes: { provider },
      ...meta,
    });
    return { redirectUrl: `${this.webOrigin}/settings?oauthLinked=${provider}` };
  }

  private async handleLogin(
    provider: OAuthProviderName,
    profile: OAuthProfile,
    email: string,
    meta: ClientMeta,
  ): Promise<OAuthCallbackResult> {
    const providerUpper = providerEnum(provider);
    const identityRows = await this.prisma.$queryRaw<Array<{ user_id: string }>>`
      SELECT user_id FROM auth_identities
      WHERE provider = ${providerUpper}::oauth_provider AND provider_account_id = ${profile.providerAccountId}
      LIMIT 1`;

    let user: UserRowLite | null = null;
    let isNewAccount = false;

    if (identityRows.length > 0) {
      user = await this.prisma.user.findUnique({ where: { id: identityRows[0].user_id } });
      if (!user) return { redirectUrl: this.loginErrorUrl('INVALID') };
    } else {
      const existingUser = await this.prisma.user.findUnique({ where: { email } });
      if (existingUser) {
        const existingError = this.userErrorCode(existingUser);
        if (existingError) return { redirectUrl: this.loginErrorUrl(existingError) };
        if (!existingUser.email_verified_at) {
          // Chưa xác thực email ở phía Cadence → không tự liên kết
          return { redirectUrl: this.loginErrorUrl('ACCOUNT_LINK_REQUIRED') };
        }
        // Cả hai phía đã xác thực email → tự động liên kết
        try {
          await this.prisma.$executeRaw`
            INSERT INTO auth_identities (user_id, provider, provider_account_id, email, email_verified)
            VALUES (${existingUser.id}::uuid, ${providerUpper}::oauth_provider, ${profile.providerAccountId}, ${email}::citext, true)`;
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return { redirectUrl: this.loginErrorUrl('ACCOUNT_LINK_REQUIRED') };
          }
          throw err;
        }
        user = existingUser;
      } else {
        const quota = await this.settings.get<number>('default_storage_quota_bytes');
        const displayName = (profile.name?.trim() || email.split('@')[0] || 'Người dùng').slice(0, 120);
        try {
          user = await this.prisma.$transaction(async (tx) => {
            const created = await tx.user.create({
              data: {
                email,
                email_verified_at: new Date(),
                password_hash: null,
                display_name: displayName,
                storage_quota_bytes: BigInt(quota),
              },
            });
            await tx.userPreference.create({
              data: {
                user_id: created.id,
                timezone: 'Asia/Ho_Chi_Minh',
                locale: 'vi',
                date_format: 'DD/MM/YYYY',
                time_format: '24h',
                week_start: 'Mon',
              },
            });
            await tx.calendar.create({
              data: {
                owner_id: created.id,
                name: 'Cá nhân',
                timezone: 'Asia/Ho_Chi_Minh',
                is_default: true,
              },
            });
            await tx.$executeRaw`
              INSERT INTO auth_identities (user_id, provider, provider_account_id, email, email_verified)
              VALUES (${created.id}::uuid, ${providerUpper}::oauth_provider, ${profile.providerAccountId}, ${email}::citext, true)`;
            return created;
          });
          isNewAccount = true;
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            return { redirectUrl: this.loginErrorUrl('OAUTH_FAILED') };
          }
          throw err;
        }
      }
    }

    if (!user) return { redirectUrl: this.loginErrorUrl('INVALID') };
    const userError = this.userErrorCode(user);
    if (userError) return { redirectUrl: this.loginErrorUrl(userError) };

    // 2FA đang bật → phát challenge JWT qua cookie twofa_challenge (không tạo phiên)
    const totpRows = await this.prisma.$queryRaw<Array<{ enabled_at: Date | null }>>`
      SELECT enabled_at FROM totp_secrets WHERE user_id = ${user.id}::uuid LIMIT 1`;
    if (totpRows[0]?.enabled_at) {
      const method = `OAUTH_${providerUpper}` as OAuthLoginMethod;
      const challengeToken = await this.sessions.createTwoFactorChallenge(user.id, method);
      return {
        redirectUrl: `${this.webOrigin}/login?twoFactor=1`,
        twofaChallengeToken: challengeToken,
      };
    }

    const method = `OAUTH_${providerUpper}` as OAuthLoginMethod;
    const tokens = await this.sessions.createSession(user, meta);
    const ua = parseUserAgent(meta.userAgent);
    const ip = normalizeIp(meta.ip);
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
    await this.prisma.user.update({ where: { id: user.id }, data: { last_login_at: new Date() } });
    await this.audit.log({
      actorId: user.id,
      actorRole: user.global_role,
      action: 'auth.oauth_login',
      resourceType: 'user',
      resourceId: user.id,
      targetUserId: user.id,
      changes: { provider, isNewAccount },
      ...meta,
    });
    return { redirectUrl: `${this.webOrigin}/notes`, tokens };
  }

  async unlink(user: { id: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER' }, providerParam: string, meta: ClientMeta): Promise<{ ok: true }> {
    const provider = normalizeProvider(providerParam);
    if (!provider) throw ApiError.notFound();
    const providerUpper = providerEnum(provider);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM auth_identities
      WHERE user_id = ${user.id}::uuid AND provider = ${providerUpper}::oauth_provider
      LIMIT 1`;
    const identity = rows[0];
    if (!identity) throw ApiError.notFound();

    const dbUser = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    const counts = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM auth_identities WHERE user_id = ${user.id}::uuid`;
    const linkedCount = Number(counts[0]?.count ?? 0);
    const methodCount =
      (dbUser.password_hash ? 1 : 0) +
      linkedCount +
      (dbUser.phone && dbUser.phone_verified_at ? 1 : 0);
    if (methodCount <= 1) throw ApiError.unprocessable('LAST_LOGIN_METHOD');

    await this.prisma.$executeRaw`DELETE FROM auth_identities WHERE id = ${identity.id}::uuid`;
    await this.audit.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'auth.oauth_unlink',
      resourceType: 'user',
      resourceId: user.id,
      changes: { provider },
      ...meta,
    });
    return { ok: true };
  }
}