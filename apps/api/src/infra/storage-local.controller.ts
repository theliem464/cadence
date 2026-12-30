import { Controller, Get, HttpCode, Param, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators';
import { ApiError } from '../common/api-error';
import { StorageService } from './storage.service';

/**
 * Endpoint mô phỏng presigned URL của S3 cho driver `local` (dev/test).
 * Không dùng phiên đăng nhập/CSRF token — bảo vệ bằng chữ ký HMAC + hạn ngắn trong token (như S3 presigned URL).
 */
@ApiTags('storage')
@Public()
@Controller('storage/local')
export class StorageLocalController {
  constructor(private readonly storage: StorageService) {}

  @Put('put/:token')
  @HttpCode(200)
  async put(@Param('token') token: string, @Req() req: Request) {
    const payload = this.storage.verifyLocalToken(token, 'put');
    const maxBytes = payload.mx ?? 0;
    if (!maxBytes || maxBytes <= 0) throw ApiError.forbidden('STORAGE_URL_INVALID');
    const contentType = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (contentType && contentType !== payload.m.toLowerCase()) {
      throw ApiError.unprocessable('FILE_TYPE_MISMATCH', { declared: payload.m, sent: contentType });
    }
    const contentLength = req.headers['content-length'] ? Number(req.headers['content-length']) : null;
    if (contentLength !== null && Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const raw of req) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string);
      total += chunk.length;
      if (total > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
      chunks.push(chunk);
    }
    if (total === 0) throw ApiError.unprocessable('FILE_NOT_UPLOADED');
    await this.storage.putLocalObject(payload.k, Buffer.concat(chunks));
    return { ok: true as const, size: total };
  }

  @Get('get/:token')
  async get(@Param('token') token: string, @Res() res: Response) {
    const payload = this.storage.verifyLocalToken(token, 'get');
    const file = await this.storage.getLocalObjectStream(payload.k);
    if (!file) throw ApiError.notFound();
    res.setHeader('Content-Type', payload.m);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', `${payload.d ?? 'attachment'}; filename*=UTF-8''${encodeURIComponent(payload.n ?? 'file')}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.on('error', () => res.destroy());
    file.stream.pipe(res);
  }
}
