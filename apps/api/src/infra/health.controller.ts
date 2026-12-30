import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';

@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get('healthz')
  healthz() {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() };
  }

  @Public()
  @Get('readyz')
  async readyz(@Res() res: Response) {
    const checks: Record<string, 'ok' | 'error'> = { database: 'ok', redis: 'ok' };
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.database = 'error';
    }
    try {
      const pong = await this.redis.client.ping();
      if (pong !== 'PONG') checks.redis = 'error';
    } catch {
      checks.redis = 'error';
    }
    const ok = checks.database === 'ok' && checks.redis === 'ok';
    res.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({ status: ok ? 'ready' : 'not_ready', checks });
  }
}