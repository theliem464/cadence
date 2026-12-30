export interface ParsedUserAgent {
  browser: string;
  os: string;
  deviceName: string;
}

/** Parser UA tối giản, không phụ thuộc thư viện ngoài (đủ cho sessions/login_logs). */
export function parseUserAgent(ua: string | undefined | null): ParsedUserAgent {
  const s = ua ?? '';
  let browser = 'Không xác định';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/OPR\//i.test(s)) browser = 'Opera';
  else if (/Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Safari\//i.test(s)) browser = 'Safari';
  else if (/curl\//i.test(s)) browser = 'curl';
  else if (/node/i.test(s)) browser = 'Node';

  let os = 'Không xác định';
  if (/Windows NT/i.test(s)) os = 'Windows';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(s)) os = 'macOS';
  else if (/Linux/i.test(s)) os = 'Linux';

  return { browser, os, deviceName: `${browser} trên ${os}` };
}