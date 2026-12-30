import { Inject, Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodTypeAny, z } from 'zod';
import { ApiError } from './api-error';

export function parseOrThrow<T extends ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw ApiError.badRequest('VALIDATION_ERROR', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code, message: i.message })),
    });
  }
  return result.data;
}

/** Pipe validate body/query/param bằng Zod schema (dùng chung định nghĩa với frontend). */
export class ZodBody<T extends ZodTypeAny> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown) {
    return parseOrThrow(this.schema, value);
  }
}

export class ZodQuery<T extends ZodTypeAny> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown) {
    return parseOrThrow(this.schema, value);
  }
}

export class ZodParam<T extends ZodTypeAny> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown) {
    return parseOrThrow(this.schema, value);
  }
}

export { Inject };