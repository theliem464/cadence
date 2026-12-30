import { PrismaClient } from '@cadence/db';

export interface PurgeResult {
  deletedNotes: number;
  deletedFolders: number;
  deletedSessions: number;
  deletedRefreshTokens: number;
  deletedVerificationTokens: number;
  purgedAccounts: number;
}

/**
 * Dọn thùng rác: xóa vĩnh viễn note/folder có purge_at <= now (cascade versions, attachments, comments, tags...),
 * dọn token/phiên hết hạn. Idempotent: chạy lại không lỗi.
 */
export async function purgeTrash(prisma: PrismaClient, now: Date = new Date()): Promise<PurgeResult> {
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
    if (notes.length) await prisma.note.deleteMany({ where: { id: { in: notes.map((n) => n.id) } } });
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

  return { deletedNotes, deletedFolders, deletedSessions, deletedRefreshTokens, deletedVerificationTokens, purgedAccounts: 0 };
}

/** Xóa vĩnh viễn tài khoản PENDING_DELETION đã quá thời hạn (mặc định 30 ngày). */
export async function purgeAccounts(prisma: PrismaClient, retentionDays = 30, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const users = await prisma.user.findMany({
    where: { status: 'PENDING_DELETION', deleted_at: { lte: cutoff } },
    select: { id: true },
  });
  let purged = 0;
  for (const u of users) {
    // Dọn tài nguyên cá nhân còn lại (note/folder/calendar) rồi xóa user (cascade phần còn lại)
    const notes = await prisma.note.findMany({ where: { owner_id: u.id }, select: { id: true } });
    if (notes.length) await prisma.note.deleteMany({ where: { id: { in: notes.map((n) => n.id) } } });
    for (let depth = 10; depth >= 1; depth--) {
      const folders = await prisma.folder.findMany({ where: { owner_id: u.id, depth }, select: { id: true } });
      if (folders.length) await prisma.folder.deleteMany({ where: { id: { in: folders.map((f) => f.id) } } });
    }
    await prisma.calendar.deleteMany({ where: { owner_id: u.id } });
    await prisma.user.delete({ where: { id: u.id } });
    purged += 1;
  }
  return purged;
}