import { ApiError } from '../../common/api-error';

export type AttachmentKind = 'FILE' | 'IMAGE' | 'VIDEO';

/** Phần mở rộng bị chặn tuyệt đối (thực thi/script/tài liệu có macro). */
export const BLOCKED_EXTENSIONS = new Set([
  'exe', 'dll', 'bat', 'cmd', 'com', 'msi', 'msp', 'scr', 'cpl', 'ps1', 'psm1', 'vbs', 'vbe', 'wsf', 'wsh',
  'sh', 'bash', 'zsh', 'jar', 'class', 'js', 'mjs', 'cjs', 'php', 'phtml', 'py', 'pl', 'rb', 'apk', 'app',
  'dmg', 'iso', 'lnk', 'reg', 'hta', 'html', 'htm', 'svg', 'xhtml', 'docm', 'xlsm', 'pptm',
]);

/** Phần mở rộng hợp lệ theo từng MIME được phép. */
const MIME_EXTENSIONS: Record<string, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'text/plain': ['txt', 'text', 'log'],
  'text/markdown': ['md', 'markdown'],
  'video/mp4': ['mp4'],
  'audio/mpeg': ['mp3'],
};

export function extensionOf(fileName: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

/** Kiểm tra extension có khớp MIME khai báo và không nằm trong danh sách chặn. */
export function validateDeclaredFile(fileName: string, mimeType: string): { ext: string; mime: string } {
  const mime = mimeType.trim().toLowerCase();
  const ext = extensionOf(fileName);
  if (!ext || BLOCKED_EXTENSIONS.has(ext)) throw ApiError.unprocessable('EXECUTABLE_BLOCKED', { fileName });
  const allowed = MIME_EXTENSIONS[mime];
  if (!allowed) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE', { mimeType: mime });
  if (!allowed.includes(ext)) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE', { mimeType: mime, ext });
  return { ext, mime };
}

export function kindForMime(mime: string): AttachmentKind {
  if (mime.startsWith('image/')) return 'IMAGE';
  if (mime.startsWith('video/')) return 'VIDEO';
  return 'FILE';
}

export function mimeForAvatarKey(key: string): string {
  const ext = extensionOf(key);
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'application/octet-stream';
}

const startsWith = (buf: Buffer, bytes: number[], offset = 0): boolean =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/** Nhận dạng loại nội dung thực tế dựa trên magic bytes. */
export function sniffContent(buf: Buffer): string {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return 'gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4';
  if (startsWith(buf, [0x49, 0x44, 0x33]) || startsWith(buf, [0xff, 0xfb]) || startsWith(buf, [0xff, 0xf3]) || startsWith(buf, [0xff, 0xf2])) return 'mp3';
  // Thực thi / script
  if (startsWith(buf, [0x4d, 0x5a])) return 'exe'; // MZ (PE)
  if (startsWith(buf, [0x7f, 0x45, 0x4c, 0x46])) return 'elf';
  if (startsWith(buf, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(buf, [0xfe, 0xed, 0xfa, 0xcf]) || startsWith(buf, [0xce, 0xfa, 0xed, 0xfe]) || startsWith(buf, [0xcf, 0xfa, 0xed, 0xfe])) return 'macho';
  if (startsWith(buf, [0xca, 0xfe, 0xba, 0xbe])) return 'macho';
  if (startsWith(buf, [0x23, 0x21])) return 'script'; // #!
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  return 'unknown';
}

const MIME_FAMILY: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
};

/**
 * Xác minh nội dung đã tải lên: chặn thực thi (magic bytes + extension), đối chiếu magic bytes với MIME khai báo.
 * Trả về kind (IMAGE/VIDEO/FILE) nếu hợp lệ; ném 422 EXECUTABLE_BLOCKED / FILE_TYPE_MISMATCH.
 */
export function verifyUploadedContent(buf: Buffer, declaredMime: string, fileName: string): AttachmentKind {
  const mime = declaredMime.trim().toLowerCase();
  const ext = extensionOf(fileName);
  if (BLOCKED_EXTENSIONS.has(ext)) throw ApiError.unprocessable('EXECUTABLE_BLOCKED', { fileName });
  const sniffed = sniffContent(buf);
  if (sniffed === 'exe' || sniffed === 'elf' || sniffed === 'macho' || sniffed === 'script') {
    throw ApiError.unprocessable('EXECUTABLE_BLOCKED', { reason: sniffed });
  }
  if (mime === 'text/plain' || mime === 'text/markdown') {
    // Văn bản thuần: không có byte NUL, phải là UTF-8 hợp lệ, không phải zip/pdf/thực thi
    if (buf.includes(0)) throw ApiError.unprocessable('FILE_TYPE_MISMATCH', { expected: mime, sniffed: sniffed === 'unknown' ? 'binary' : sniffed });
    if (sniffed === 'zip') throw ApiError.unprocessable('FILE_TYPE_MISMATCH', { expected: mime, sniffed });
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw ApiError.unprocessable('FILE_TYPE_MISMATCH', { expected: mime, sniffed: 'non-utf8' });
    }
    return 'FILE';
  }
  const family = MIME_FAMILY[mime];
  if (!family) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE', { mimeType: mime });
  if (sniffed !== family) throw ApiError.unprocessable('FILE_TYPE_MISMATCH', { expected: mime, sniffed });
  return kindForMime(mime);
}
