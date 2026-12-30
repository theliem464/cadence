import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import type { LockNoteInput } from '@cadence/shared';
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { AuditService } from '../../infra/audit.service';
import { PermissionService } from '../rbac/permission.service';
import { COLLAB_RECHECK_CHANNEL, COLLAB_RECHECK_MESSAGE } from '../collab/collab.service';

const MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const UNLOCK_TTL_SECONDS = 600;
const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const WEAK_PINS = new Set(['1234', '12345', '123456', '1234567', '12345678', '0000', '00000', '000000', '0000000', '00000000', '1111', '111111', '11111111', '654321', '87654321', '112233', '121212', '123123', '12341234']);

function isWeakPin(pin: string): boolean {
  if (WEAK_PINS.has(pin)) return true;
  if (/^(\d)\1+$/.test(pin)) return true;
  let asc = true;
  let desc = true;
  for (let i = 1; i < pin.length; i++) {
    const d = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (d !== 1) asc = false;
    if (d !== -1) desc = false;
  }
  return asc || desc;
}

/**
 * Note Lock: khóa truy cập (không phải mã hóa đầu cuối). PIN 4–8 số hoặc mật khẩu ≥ 8 ký tự, hash Argon2id.
 * Mở khóa cấp quyền xem/sửa note trong 10 phút cho đúng phiên (Redis note-unlock:{sessionId}:{noteId}).
 * Mọi đường đọc nội dung đều đi qua PermissionService.can() nên tự động bị chặn khi note khóa & chưa unlock.
 */
@Injectable()
export class NoteLockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  private async clearUnlockKeys(noteId: string): Promise<void> {
    let cursor = '0';
    const match = `note-unlock:*:${noteId}`;
    do {
      const [next, keys] = await this.redis.client.scan(cursor, 'MATCH', match, 'COUNT', 200);
      cursor = next;
      if (keys.length > 0) await this.redis.client.del(...keys);
    } while (cursor !== '0');
  }

  private async loadNote(noteId: string) {
    const note = await this.prisma.note.findUnique({ where: { id: noteId } });
    if (!note) throw ApiError.notFound();
    return note;
  }

  async lock(actor: Actor, noteId: string, input: LockNoteInput, meta: ActorMeta) {
    const note = await this.loadNote(noteId);
    const access = await this.perms.getAccess(actor.id, 'note', noteId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'manage_lock', access); // chỉ OWNER
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');
    if (note.is_locked && !access.unlocked) throw ApiError.conflict('ALREADY_LOCKED');
    if (input.pin !== undefined && isWeakPin(input.pin)) throw ApiError.unprocessable('WEAK_PIN');
    if (input.password !== undefined && input.password === input.pin) throw ApiError.unprocessable('WEAK_PIN');
    if (input.password !== undefined && input.password.length < 8) throw ApiError.unprocessable('WEAK_PIN');

    const hash = await argon2.hash(input.pin ?? input.password!, ARGON);
    await this.prisma.$executeRaw`
      UPDATE notes SET is_locked = true,
        lock_pin_hash = ${input.pin !== undefined ? hash : null},
        lock_password_hash = ${input.password !== undefined ? hash : null},
        lock_failed_attempts = 0, lock_locked_until = NULL, locked_at = now(), locked_by = ${actor.id}::uuid, updated_at = now()
      WHERE id = ${noteId}::uuid`;
    await this.clearUnlockKeys(noteId); // đổi/đặt khóa mới → mọi phiên đã mở khóa trước đó phải mở khóa lại
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'note.lock', resourceType: 'note', resourceId: noteId,
      changes: { method: input.pin !== undefined ? 'pin' : 'password' }, ...meta,
    });
    await this.redis.client.publish(COLLAB_RECHECK_CHANNEL, COLLAB_RECHECK_MESSAGE).catch(() => undefined);
    return { ok: true as const, isLocked: true };
  }

  async unlock(actor: Actor, noteId: string, secret: string, meta: ActorMeta) {
    const note = await this.loadNote(noteId);
    const access = await this.perms.getAccess(actor.id, 'note', noteId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    if (!note.is_locked) throw ApiError.conflict('NOT_LOCKED');
    if (!actor.sessionId) throw ApiError.unauthenticated();
    const now = new Date();
    if (note.lock_locked_until && note.lock_locked_until.getTime() > now.getTime()) {
      throw ApiError.tooMany({ lockedUntil: note.lock_locked_until.toISOString() });
    }
    const hash = note.lock_pin_hash ?? note.lock_password_hash;
    if (!hash) throw ApiError.conflict('NOT_LOCKED');
    const ok = await argon2.verify(hash, secret).catch(() => false);
    if (!ok) {
      const attempts = note.lock_failed_attempts + 1;
      const lockUntil = attempts >= MAX_ATTEMPTS ? new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) : null;
      await this.prisma.$executeRaw`
        UPDATE notes SET lock_failed_attempts = ${attempts}, lock_locked_until = ${lockUntil} WHERE id = ${noteId}::uuid`;
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'note.unlock_failed', resourceType: 'note', resourceId: noteId,
        changes: { attempts }, ...meta,
      });
      if (lockUntil) throw ApiError.tooMany({ lockedUntil: lockUntil.toISOString() });
      throw ApiError.unauthenticated('INVALID_UNLOCK_SECRET', { remaining: Math.max(0, MAX_ATTEMPTS - attempts) });
    }
    await this.prisma.$executeRaw`
      UPDATE notes SET lock_failed_attempts = 0, lock_locked_until = NULL WHERE id = ${noteId}::uuid`;
    await this.redis.set(this.perms.unlockKey(actor.sessionId, noteId), '1', UNLOCK_TTL_SECONDS);
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'note.unlock', resourceType: 'note', resourceId: noteId, ...meta });
    return { ok: true as const, unlockedUntil: new Date(now.getTime() + UNLOCK_TTL_SECONDS * 1000).toISOString() };
  }

  async removeLock(actor: Actor, noteId: string, meta: ActorMeta) {
    const note = await this.loadNote(noteId);
    const access = await this.perms.getAccess(actor.id, 'note', noteId, actor.sessionId);
    if (!access) throw ApiError.notFound();
    this.perms.assertAction(actor.id, 'manage_lock', access); // chỉ OWNER
    if (!note.is_locked) throw ApiError.conflict('NOT_LOCKED');
    if (!access.unlocked) throw ApiError.forbidden('NOTE_LOCKED'); // phải mở khóa trong phiên trước khi gỡ khóa
    await this.prisma.$executeRaw`
      UPDATE notes SET is_locked = false, lock_pin_hash = NULL, lock_password_hash = NULL, lock_failed_attempts = 0,
        lock_locked_until = NULL, locked_at = NULL, locked_by = NULL, updated_at = now()
      WHERE id = ${noteId}::uuid`;
    await this.clearUnlockKeys(noteId);
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'note.lock_remove', resourceType: 'note', resourceId: noteId, ...meta });
    await this.redis.client.publish(COLLAB_RECHECK_CHANNEL, COLLAB_RECHECK_MESSAGE).catch(() => undefined);
    return { ok: true as const, isLocked: false };
  }
}