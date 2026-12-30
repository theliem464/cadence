import { Injectable } from '@nestjs/common';
import { DEFAULT_SETTINGS, type GlobalRole } from '@cadence/shared';
import { PrismaService } from './prisma.service';
import { AuditService } from './audit.service';
import type { ActorMeta } from '../common/actor';

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getAll(): Promise<Record<string, unknown>> {
    const rows = await this.prisma.systemSetting.findMany();
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const row of rows) out[row.key] = row.value;
    return out;
  }

  async get<T = unknown>(key: string): Promise<T> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    const value = row ? row.value : DEFAULT_SETTINGS[key];
    return value as T;
  }

  async getTrashRetentionDays(): Promise<number> {
    const v = await this.get<number>('trash_retention_days');
    return typeof v === 'number' && v >= 1 ? v : 30;
  }

  async update(
    actor: { id: string; role: GlobalRole },
    patch: Record<string, unknown>,
    meta: ActorMeta,
  ): Promise<Record<string, unknown>> {
    const keys = Object.keys(patch);
    if (keys.length === 0) return this.getAll();

    await this.prisma.$transaction(async (tx) => {
      for (const key of keys) {
        const before = await tx.systemSetting.findUnique({ where: { key } });
        await tx.systemSetting.upsert({
          where: { key },
          create: { key, value: patch[key] as object, updated_by: actor.id },
          update: { value: patch[key] as object, updated_by: actor.id },
        });
        await this.audit.log({
          actorId: actor.id,
          actorRole: actor.role,
          action: 'settings.update',
          resourceType: 'setting',
          changes: { key, before: before?.value ?? null, after: patch[key] },
          ...meta,
        });
      }
    });
    return this.getAll();
  }
}