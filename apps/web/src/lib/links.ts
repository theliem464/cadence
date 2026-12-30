/**
 * Chuẩn hóa & kiểm tra URL liên kết trong trình soạn thảo: chỉ cho phép http, https, mailto.
 * Trả về URL hợp lệ hoặc null nếu không được phép.
 */
export function normalizeLinkUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let candidate = value;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);
  if (!hasScheme) {
    // Không có scheme: email → mailto, còn lại mặc định https.
    candidate = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? `mailto:${value}` : `https://${value}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
    return null;
  }
  return candidate;
}

/** URL http/https hợp lệ (dùng cho locationUrl / meetingUrl của sự kiện). */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}