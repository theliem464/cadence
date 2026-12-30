import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@cadence/db';
import type { Response } from 'express';
import type { ApiErrorBody, ErrorCode } from '@cadence/shared';
import { ApiError, localizedMessage } from './api-error';
import type { RequestWithContext } from './http';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'VALIDATION_ERROR',
  415: 'VALIDATION_ERROR',
  422: 'INVALID_CONTENT',
  429: 'RATE_LIMITED',
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithContext>();

    let status = 500;
    let code: ErrorCode = 'INTERNAL_ERROR';
    let details: unknown = null;
    let customMessage: string | undefined;

    if (exception instanceof ApiError) {
      status = exception.status;
      code = exception.code;
      details = exception.details;
      if (exception.message && exception.message !== exception.code) customMessage = exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = STATUS_TO_CODE[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR');
      const body = exception.getResponse();
      if (typeof body === 'string') customMessage = body;
      else if (body && typeof body === 'object' && 'message' in body) {
        const m = (body as { message?: unknown }).message;
        if (Array.isArray(m)) details = { messages: m };
        else if (typeof m === 'string' && status < 500) customMessage = m;
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = 409;
        code = 'CONFLICT';
        details = { target: (exception.meta as { target?: unknown } | undefined)?.target ?? null };
      } else if (exception.code === 'P2025') {
        status = 404;
        code = 'NOT_FOUND';
      } else {
        status = 500;
        code = 'INTERNAL_ERROR';
      }
    } else if (exception instanceof Prisma.PrismaClientValidationError) {
      status = 400;
      code = 'VALIDATION_ERROR';
    }

    const lang: 'vi' | 'en' = (req?.headers?.['accept-language'] ?? '').toString().toLowerCase().startsWith('en') ? 'en' : 'vi';
    const message = status >= 500 && !customMessage
      ? localizedMessage('INTERNAL_ERROR', lang)
      : customMessage ?? localizedMessage(code, lang);

    if (status >= 500) {
      const err = exception as Error;
      this.logger.error(
        `requestId=${req?.requestId ?? '-'} ${req?.method ?? '-'} ${req?.path ?? '-'} status=${status} name=${err?.name ?? typeof exception} message=${err?.message ?? String(exception)}`,
        err?.stack,
      );
    }

    const payload: ApiErrorBody = {
      error: { code, message, details: details ?? null, requestId: req?.requestId ?? '' },
    };
    if (!res.headersSent) res.status(status).json(payload);
  }
}