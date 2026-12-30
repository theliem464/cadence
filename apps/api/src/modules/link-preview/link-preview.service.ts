import { Injectable } from '@nestjs/common';
import { lookup as dnsLookup } from 'dns';
import * as http from 'http';
import * as https from 'https';
import { isIP } from 'net';
import { ApiError } from '../../common/api-error';
import { SettingsService } from '../../infra/settings.service';

const MAX_REDIRECTS = 3;
const MAX_HTML_BYTES = 256 * 1024;
const TIMEOUT_MS = 4000;
const USER_AGENT = 'CadenceLinkPreview/1.0 (+https://cadence.local)';

export interface LinkPreviewResult {
  url: string;
  finalUrl: string;
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
  embedAllowed: boolean;
}

export interface ResolvedTarget {
  address: string;
  family: 4 | 6;
}

export type LookupFn = (hostname: string) => Promise<ResolvedTarget[]>;
export type FetchFn = (url: URL, address: ResolvedTarget) => Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>;

function ipv4IsPublic(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0) return false; // "this" network
  if (a === 10) return false; // private
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && parts[2] === 0) return false; // IETF protocol assignments
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a >= 224) return false; // multicast / reserved / broadcast
  return true;
}

function ipv6IsPublic(ip: string): boolean {
  const lower = ip.toLowerCase().split('%')[0];
  // IPv4-mapped / IPv4-compatible (::ffff:127.0.0.1, ::127.0.0.1)
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (v4) return ipv4IsPublic(v4[1]);
  if (lower === '::' || lower === '::1') return false;
  const firstGroup = lower.split(':')[0];
  const first = parseInt(firstGroup || '0', 16);
  if (Number.isNaN(first)) return false;
  if ((first & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((first & 0xff00) === 0xff00) return false; // multicast ff00::/8
  if (lower.startsWith('2001:db8')) return false; // documentation
  if (lower.startsWith('64:ff9b:') || lower.startsWith('100::')) return false; // NAT64 / discard
  if (lower.startsWith('2001:0:')) return false; // Teredo
  return true;
}

/** IP có phải public (không private/loopback/link-local/metadata/reserved)? */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return ipv4IsPublic(ip);
  if (v === 6) return ipv6IsPublic(ip);
  return false;
}

const defaultLookup: LookupFn = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 })));
    });
  });

const defaultFetch: FetchFn = (url, target) =>
  new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'identity' },
        timeout: TIMEOUT_MS,
        // Ghim địa chỉ IP đã kiểm tra → chống DNS rebinding
        lookup: (_host, _opts, cb) => cb(null, target.address, target.family),
        ...(url.protocol === 'https:' ? { servername: url.hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_HTML_BYTES) {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).subarray(0, MAX_HTML_BYTES) });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function metaContent(html: string, key: string): string | null {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)\\s*=\\s*["']${key}["'][^>]*content\\s*=\\s*["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${key}["']`, 'i'),
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m && m[1].trim()) return decodeEntities(m[1].trim());
  }
  return null;
}

/** Bóc metadata (title, description, og:*, favicon) từ HTML — không chạy JS. */
export function parseHtmlMeta(html: string, baseUrl: string): { title: string | null; description: string | null; image: string | null; siteName: string | null } {
  const head = html.slice(0, 100_000);
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  const ogTitle = metaContent(head, 'og:title') ?? metaContent(head, 'twitter:title');
  const title = (ogTitle ?? (titleTag ? decodeEntities(titleTag[1].replace(/\s+/g, ' ').trim()) : null))?.slice(0, 300) ?? null;
  const description =
    (metaContent(head, 'og:description') ?? metaContent(head, 'description') ?? metaContent(head, 'twitter:description'))?.slice(0, 600) ?? null;
  const siteName = metaContent(head, 'og:site_name')?.slice(0, 120) ?? null;
  const rawImage = metaContent(head, 'og:image') ?? metaContent(head, 'twitter:image') ?? null;
  let image: string | null = null;
  if (rawImage) {
    try {
      const u = new URL(rawImage, baseUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') image = u.toString();
    } catch {
      image = null;
    }
  }
  return { title, description, image, siteName };
}

function parseIpLiteral(hostname: string): string | null {
  const h = hostname.replace(/^\[|\]$/g, '');
  return isIP(h) ? h : null;
}

@Injectable()
export class LinkPreviewService {
  constructor(private readonly settings: SettingsService) {}

  private async validateUrl(raw: string, lookup: LookupFn): Promise<{ url: URL; target: ResolvedTarget }> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'invalid_url' });
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'scheme' });
    if (url.username || url.password) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'credentials' });
    const host = url.hostname.replace(/\.$/, '');
    if (!host) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'host' });
    const literal = parseIpLiteral(host);
    let targets: ResolvedTarget[];
    if (literal) {
      targets = [{ address: literal, family: isIP(literal) === 6 ? 6 : 4 }];
    } else {
      if (/^localhost$/i.test(host) || host.toLowerCase().endsWith('.localhost') || host.toLowerCase().endsWith('.local') || host.toLowerCase().endsWith('.internal')) {
        throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'host' });
      }
      try {
        targets = await lookup(host);
      } catch {
        throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'dns' });
      }
    }
    if (targets.length === 0) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'dns' });
    for (const t of targets) {
      if (!isPublicAddress(t.address)) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'private_address' });
    }
    return { url, target: targets[0] };
  }

  /** Lấy metadata link an toàn (chống SSRF: chỉ http/https, chặn IP nội bộ, ghim IP, giới hạn redirect/size/timeout). */
  async preview(rawUrl: string, deps: { lookup?: LookupFn; fetch?: FetchFn } = {}): Promise<LinkPreviewResult> {
    const lookup = deps.lookup ?? defaultLookup;
    const doFetch = deps.fetch ?? defaultFetch;
    let current = rawUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const { url, target } = await this.validateUrl(current, lookup);
      let res;
      try {
        res = await doFetch(url, target);
      } catch (err) {
        throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: `fetch_failed:${(err as Error).message.slice(0, 80)}` });
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.location;
        if (typeof loc !== 'string' || !loc) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'redirect_without_location' });
        if (hop === MAX_REDIRECTS) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'too_many_redirects' });
        try {
          current = new URL(loc, url).toString();
        } catch {
          throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'bad_redirect' });
        }
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: `http_${res.status}` });
      const ctype = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (ctype !== 'text/html' && ctype !== 'application/xhtml+xml') {
        throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'unsupported_content_type' });
      }
      const html = res.body.toString('utf8');
      const meta = parseHtmlMeta(html, url.toString());
      const allowlist = (await this.settings.get<string[]>('embed_domains_allowlist')) ?? [];
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      const embedAllowed = allowlist.some((d) => {
        const dom = d.toLowerCase();
        return host === dom || host.endsWith(`.${dom}`);
      });
      return { url: rawUrl, finalUrl: url.toString(), ...meta, embedAllowed };
    }
    throw ApiError.unprocessable('URL_NOT_ALLOWED', { reason: 'too_many_redirects' });
  }
}
