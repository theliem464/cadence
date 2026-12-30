import { describe, expect, it } from 'vitest';
import { isHttpUrl, normalizeLinkUrl } from './links';

describe('normalizeLinkUrl', () => {
  it('accepts http and https links', () => {
    expect(normalizeLinkUrl('https://example.com/path?q=1')).toBe('https://example.com/path?q=1');
    expect(normalizeLinkUrl('http://localhost:4000')).toBe('http://localhost:4000');
  });

  it('adds https:// to bare domains', () => {
    expect(normalizeLinkUrl('example.com')).toBe('https://example.com');
    expect(normalizeLinkUrl('  cadence.app/docs  ')).toBe('https://cadence.app/docs');
  });

  it('turns email addresses into mailto links', () => {
    expect(normalizeLinkUrl('someone@example.com')).toBe('mailto:someone@example.com');
    expect(normalizeLinkUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com');
  });

  it('rejects unsupported or dangerous protocols', () => {
    expect(normalizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeLinkUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(normalizeLinkUrl('ftp://example.com/file')).toBeNull();
    expect(normalizeLinkUrl('tel:+84901234567')).toBeNull();
  });

  it('rejects empty input and malformed URLs', () => {
    expect(normalizeLinkUrl('')).toBeNull();
    expect(normalizeLinkUrl('   ')).toBeNull();
    expect(normalizeLinkUrl('https://')).toBeNull();
    expect(normalizeLinkUrl('http://exa mple.com')).toBeNull();
  });
});

describe('isHttpUrl', () => {
  it('only accepts http/https URLs', () => {
    expect(isHttpUrl('https://example.com')).toBe(true);
    expect(isHttpUrl('http://example.com')).toBe(true);
    expect(isHttpUrl('mailto:a@b.com')).toBe(false);
    expect(isHttpUrl('example.com')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
  });
});