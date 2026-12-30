import { ERROR_MESSAGES, type ErrorCode } from '@cadence/shared';

/** Lỗi nghiệp vụ có mã lỗi chuẩn REST. Ném ra từ service/controller → AllExceptionsFilter định dạng. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    public readonly details: unknown = null,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
  }

  static badRequest(code: ErrorCode = 'VALIDATION_ERROR', details: unknown = null, message?: string): ApiError {
    return new ApiError(400, code, details, message);
  }
  static unauthenticated(code: ErrorCode = 'UNAUTHENTICATED', details: unknown = null, message?: string): ApiError {
    return new ApiError(401, code, details, message);
  }
  static forbidden(code: ErrorCode = 'FORBIDDEN', details: unknown = null, message?: string): ApiError {
    return new ApiError(403, code, details, message);
  }
  /** Dùng cho mọi trường hợp không tồn tại HOẶC người gọi không có quyền xem (chống dò ID). */
  static notFound(details: unknown = null, message?: string): ApiError {
    return new ApiError(404, 'NOT_FOUND', details, message);
  }
  static conflict(code: ErrorCode = 'CONFLICT', details: unknown = null, message?: string): ApiError {
    return new ApiError(409, code, details, message);
  }
  static unprocessable(code: ErrorCode, details: unknown = null, message?: string): ApiError {
    return new ApiError(422, code, details, message);
  }
  static tooMany(details: unknown = null): ApiError {
    return new ApiError(429, 'RATE_LIMITED', details);
  }
}

export function localizedMessage(code: ErrorCode, lang: 'vi' | 'en'): string {
  return ERROR_MESSAGES[code]?.[lang] ?? ERROR_MESSAGES.INTERNAL_ERROR[lang];
}