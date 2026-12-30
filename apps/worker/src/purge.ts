import { PrismaClient } from '@cadence/db';
import { createStorageDeleter, type StorageDeleter } from './storage';

export interface PurgeResult {
  deletedNotes: number;
  deletedFolders: number;
  deletedSessions: number;
  deletedRefreshTokens: number;
  deletedVerificationTokens: number;
  purgedAccounts: number;
  deletedAttachments: number;
}

interface AttachmentRef {
  file_key: string;
  size_bytes: bigint;
  uploaded_by: string;
  status: string;
}

/** Xóa object lưu trữ + trừ quota cho các attachment (READY) của những note sắp bị xóa vĩnh viễn. */
async function purgeAttachmentsOfNotes(prisma: PrismaClient, noteIds: string[], storage: StorageDeleter): Promise<number> {
  if (noteIds.length === 0) return 0;
  const rows = await prisma.$queryRaw<AttachmentRef[]>`
    SELECT file_key, size_bytes, uploaded_by, status::text AS status
    FROM attachments WHERE note_id = ANY(${noteIds}::uuid[])`;
  if (rows.length === 0) return 0;
  const perUser = new Map<string, bigint>();
  for (const r of rows) {
    await storage.deleteObject(r.file_key);
    if (r.status === 'READY' && r.size_bytes > 0n) {
      perUser.set(r.uploaded_by, (perUser.get(r.uploaded_by) ?? 0n) + r.size_bytes);
    }
  }
  for (const [userId, total] of perUser) {
    await prisma.$executeRaw`
      UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - ${total}), updated_at = now()
      WHERE id = ${userId}::uuid`.catch(() => undefined);
  }
  return rows.length;
}

/**
 * Dọn thùng rác: xóa vĩnh viễn note/folder có purge_at <= now (cascade versions, attachments, comments, tags...),
 * xóa object lưu trữ + trừ quota các attachment liên quan, dọn token/phiên hết hạn. Idempotent.
 */
export async function purgeTrash(prisma: PrismaClient, now: Date = new Date(), storage: StorageDeleter = createStorageDeleter()): Promise<PurgeResult> {
  let deletedAttachments = 0;
  const dueNotes = await prisma.note.findMany({ where: { purge_at: { lte: now } }, select: { id: true } });
  deletedAttachments += await purgeAttachmentsOfNotes(prisma, dueNotes.map((n) => n.id), storage);
  const deletedNotes = (await prisma.note.deleteMany({ where: { purge_at: { lte: now } } })).count;

  // Folder: xóa theo độ sâu giảm dần để không vi phạm FK parent_id (ON DELETE RESTRICT)
  let deletedFolders = 0;
  for (let depth = 10; depth >= 1; depth--) {
    const rows = await prisma.folder.findMany({
      where: { purge_at: { lte: now }, depth },
      select: { id: true },
    });
    if (rows.length === 0) continue;
    const ids = rows.map((r) => r.id);
    const children = await prisma.folder.count({ where: { parent_id: { in: ids } } });
    if (children > 0) {
      // còn con chưa tới hạn purge (hiếm) → bỏ qua cấp này, lần chạy sau xử lý
      continue;
    }
    const notes = await prisma.note.findMany({ where: { folder_id: { in: ids } }, select: { id: true } });
    if (notes.length) {
      deletedAttachments += await purgeAttachmentsOfNotes(prisma, notes.map((n) => n.id), storage);
      await prisma.note.deleteMany({ where: { id: { in: notes.map((n) => n.id) } } });
    }
    deletedFolders += (await prisma.folder.deleteMany({ where: { id: { in: ids } } })).count;
  }

  const deletedRefreshTokens = (
    await prisma.refreshToken.deleteMany({ where: { expires_at: { lt: now } } })
  ).count;
  const deletedSessions = (
    await prisma.session.deleteMany({ where: { expires_at: { lt: now } } })
  ).count;
  const deletedVerificationTokens = (
    await prisma.verificationToken.deleteMany({ where: { expires_at: { lt: now } } })
  ).count;

  return { deletedNotes, deletedFolders, deletedSessions, deletedRefreshTokens, deletedVerificationTokens, purgedAccounts: 0, deletedAttachments };
}

/** Xóa vĩnh viễn tài khoản PENDING_DELETION đã quá thời hạn (mặc định 30 ngày). */
export async function purgeAccounts(
  prisma: PrismaClient,
  retentionDays = 30,
  now: Date = new Date(),
  storage: StorageDeleter = createStorageDeleter(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const users = await prisma.user.findMany({
    where: { status: 'PENDING_DELETION', deleted_at: { lte: cutoff } },
    select: { id: true, avatar_key: true },
  });
  let purged = 0;
  for (const u of users) {
    // Dọn tài nguyên cá nhân còn lại (note/folder/calendar) + object lưu trữ rồi xóa user (cascade phần còn lại)
    const notes = await prisma.note.findMany({ where: { owner_id: u.id }, select: { id: true } });
    if (notes.length) {
      await purgeAttachmentsOfNotes(prisma, notes.map((n) => n.id), storage);
      await prisma.note.deleteMany({ where: { id: { in: notes.map((n) => n.id) } } });
    }
    if (u.avatar_key) await storage.deleteObject(u.avatar_key);
    for (let depth = 10; depth >= 1; depth--) {
      const folders = await prisma.folder.findMany({ where: { owner_id: u.id, depth }, select: { id: true } });
      if (folders.length) await prisma.folder.deleteMany({ where: { id: { in: folders.map((f) => f.id) } } });
    }
    await prisma.calendar.deleteMany({ where: { owner_id: u.id } });
    // Ẩn danh hóa log append-only trước khi xóa user: chỉ được phép đưa các cột PII/user-ref về NULL
    // (trigger forbid_mutation cho phép null-only update; FK ON DELETE SET NULL cũng dựa vào cơ chế này).
    await prisma.$executeRaw`
      UPDATE login_logs
      SET user_id = NULL, email_attempted = NULL, ip_address = NULL, device_name = NULL, browser = NULL, os = NULL
      WHERE user_id = ${u.id}::uuid`;
    await prisma.$executeRaw`
      UPDATE audit_logs
      SET actor_id = NULL, target_user_id = NULL, ip_address = NULL, user_agent = NULL
      WHERE actor_id = ${u.id}::uuid OR target_user_id = ${u.id}::uuid`;
    await prisma.user.delete({ where: { id: u.id } });
    purged += 1;
  }
  return purged;
}
