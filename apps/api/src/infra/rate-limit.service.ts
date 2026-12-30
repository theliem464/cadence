import { Injectable } from '@nestjs/common';
import { sha256hex } from '../common/crypto';
import { ApiError } from '../common/api-error';
import { RedisService } from './redis.service';

export interface RateCheck {
  bucket: string;
  /** IP, email, user id... sẽ được băm trước khi đưa vào Redis key (không lưu PII thô). */
  subject: string;
  limit: number;
  windowSec: number;
}

/** Rate limit cửa sổ cố định bằng Redis (INCR + EXPIRE) — đếm theo IP và theo tài khoản. */
@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  async consume(check: RateCheck): Promise<{ allowed: boolean; remaining: number; retryAfter: number }> {
    const key = `rl:${check.bucket}:${sha256hex(check.subject).slice(0, 40)}`;
    const count = await this.redis.client.incr(key);
    if (count === 1) await this.redis.client.expire(key, check.windowSec);
    if (count > check.limit) {
      const ttl = await this.redis.client.ttl(key);
      return { allowed: false, remaining: 0, retryAfter: ttl > 0 ? ttl : check.windowSec };
    }
    return { allowed: true, remaining: check.limit - count, retryAfter: 0 };
  }

  async enforce(checks: RateCheck[]): Promise<void> {
    for (const check of checks) {
      const result = await this.consume(check);
      if (!result.allowed) {
        throw ApiError.tooMany({ bucket: check.bucket, retryAfter: result.retryAfter });
      }
    }
  }

  async reset(bucket: string, subject: string): Promise<void> {
    await this.redis.del(`rl:${bucket}:${sha256hex(subject).slice(0, 40)}`);
  }
}