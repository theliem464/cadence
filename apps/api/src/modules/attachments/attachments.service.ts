import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { can, type AttachmentPresignInput, type AvatarCompleteInput, type AvatarPresignInput } from '@cadence/shared';
import { ApiError } from '../../common/api-error';
import type { Actor, ActorMeta } from '../../common/actor';
import { PrismaService } from '../../infra/prisma.service';
import { AuditService } from '../../infra/audit.service';
import { SettingsService } from '../../infra/settings.service';
import { StorageService } from '../../infra/storage.service';
import { PermissionService } from '../rbac/permission.service';
import { extensionOf, kindForMime, mimeForAvatarKey, validateDeclaredFile, verifyUploadedContent, type AttachmentKind } from './file-type';

const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const AVATAR_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const PLACEHOLDER_SHA = '0'.repeat(64);

interface AttachmentRow {
  id: string;
  note_id: string;
  uploaded_by: string;
  file_key: string;
  file_name: string;
  mime_type: string;
  size_bytes: bigint;
  sha256: string;
  kind: AttachmentKind;
  status: 'PENDING' | 'READY' | 'DELETED';
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function sanitizeFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? 'file';
  const ext = extensionOf(base);
  const stem = (ext ? base.slice(0, -(ext.length + 1)) : base)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'file';
  return ext ? `${stem}.${ext}` : stem;
}

function toAttachmentDto(r: AttachmentRow, canDownload: boolean) {
  return {
    id: r.id,
    noteId: r.note_id,
    uploadedBy: r.uploaded_by,
    fileName: r.file_name,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    kind: r.kind,
    canDownload,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger('Attachments');

  constructor(
    private readonly prisma: PrismaService,
    private readonly perms: PermissionService,
    private readonly storage: StorageService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  private async maxFileSize(): Promise<number> {
    return (await this.settings.get<number>('max_file_size_bytes')) ?? 25 * 1024 * 1024;
  }

  private async allowedMimes(): Promise<string[]> {
    return (await this.settings.get<string[]>('allowed_mime_types')) ?? [];
  }

  private async loadNote(noteId: string): Promise<{ id: string; deleted_at: Date | null }> {
    const note = await this.prisma.note.findUnique({ where: { id: noteId }, select: { id: true, deleted_at: true } });
    if (!note) throw ApiError.notFound();
    return note;
  }

  private async loadAttachment(attachmentId: string): Promise<AttachmentRow | null> {
    const rows = await this.prisma.$queryRaw<AttachmentRow[]>`
      SELECT id, note_id, uploaded_by, file_key, file_name, mime_type, size_bytes, sha256, kind::text AS kind, status::text AS status,
             deleted_at, created_at, updated_at
      FROM attachments WHERE id = ${attachmentId}::uuid LIMIT 1`;
    return rows[0] ?? null;
  }

  // ------------------------------------------------------------------ list
  async list(actor: Actor, noteId: string) {
    const access = await this.perms.assertAccess(actor.id, 'note', noteId, 'view', actor.sessionId);
    const descriptor = this.perms.toDescriptor(access);
    const canDownload = can({ id: actor.id }, 'download_attachment', descriptor);
    const rows = await this.prisma.$queryRaw<AttachmentRow[]>`
      SELECT id, note_id, uploaded_by, file_key, file_name, mime_type, size_bytes, sha256, kind::text AS kind, status::text AS status,
             deleted_at, created_at, updated_at
      FROM attachments WHERE note_id = ${noteId}::uuid AND deleted_at IS NULL AND status = 'READY'
      ORDER BY created_at ASC LIMIT 200`;
    return { items: rows.map((r) => toAttachmentDto(r, canDownload)), canDownload };
  }

  // ------------------------------------------------------------------ presign
  async presign(actor: Actor, noteId: string, input: AttachmentPresignInput) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'edit_content', actor.sessionId);
    const note = await this.loadNote(noteId);
    if (note.deleted_at) throw ApiError.conflict('INVALID_STATE');

    const maxBytes = await this.maxFileSize();
    if (input.sizeBytes > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
    const allowed = await this.allowedMimes();
    const declaredMime = input.mimeType.trim().toLowerCase();
    if (!allowed.includes(declaredMime)) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE', { mimeType: declaredMime });
    const { ext, mime } = validateDeclaredFile(input.fileName, declaredMime);

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { storage_used_bytes: true, storage_quota_bytes: true },
    });
    if (Number(user.storage_used_bytes) + input.sizeBytes > Number(user.storage_quota_bytes)) {
      throw ApiError.forbidden('QUOTA_EXCEEDED', {
        usedBytes: Number(user.storage_used_bytes),
        quotaBytes: Number(user.storage_quota_bytes),
        requestedBytes: input.sizeBytes,
      });
    }

    const id = randomUUID();
    const safeName = sanitizeFileName(input.fileName);
    const key = `attachments/${noteId}/${id}/${safeName}`;
    const kind = kindForMime(mime);
    await this.prisma.$executeRaw`
      INSERT INTO attachments (id, note_id, uploaded_by, file_key, file_name, mime_type, size_bytes, sha256, kind, status)
      VALUES (${id}::uuid, ${noteId}::uuid, ${actor.id}::uuid, ${key}, ${input.fileName.slice(0, 255)}, ${mime},
              ${input.sizeBytes}, ${PLACEHOLDER_SHA}, ${kind}::attachment_kind, 'PENDING'::attachment_status)`;
    const upload = await this.storage.presignUpload(key, { mimeType: mime, maxBytes: input.sizeBytes, fileName: safeName, expiresIn: 300 });
    void ext;
    return {
      attachmentId: id,
      fileName: input.fileName.slice(0, 255),
      mimeType: mime,
      sizeBytes: input.sizeBytes,
      kind,
      uploadUrl: upload.url,
      method: upload.method,
      headers: upload.headers,
      expiresAt: upload.expiresAt,
    };
  }

  // ------------------------------------------------------------------ complete
  async complete(actor: Actor, noteId: string, attachmentId: string) {
    await this.perms.assertAccess(actor.id, 'note', noteId, 'edit_content', actor.sessionId);
    const row = await this.loadAttachment(attachmentId);
    if (!row || row.note_id !== noteId || row.deleted_at || row.status === 'DELETED') throw ApiError.notFound();
    if (row.uploaded_by !== actor.id) throw ApiError.notFound();
    const access = await this.perms.assertAccess(actor.id, 'note', noteId, 'view', actor.sessionId);
    const dto = (r: AttachmentRow, canDownload: boolean) => toAttachmentDto(r, canDownload);
    if (row.status === 'READY') return dto(row, can({ id: actor.id }, 'download_attachment', this.perms.toDescriptor(access)));

    const maxBytes = await this.maxFileSize();
    const buffer = await this.storage.getObjectBuffer(row.file_key, maxBytes);
    if (!buffer || buffer.length === 0) {
      await this.prisma.$executeRaw`DELETE FROM attachments WHERE id = ${attachmentId}::uuid AND status = 'PENDING'`;
      throw ApiError.unprocessable('FILE_NOT_UPLOADED');
    }
    let kind: AttachmentKind;
    try {
      if (buffer.length > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
      kind = verifyUploadedContent(buffer, row.mime_type, row.file_name);
    } catch (err) {
      // Nội dung không hợp lệ (sai magic bytes / thực thi) → dọn object + hàng PENDING
      await this.storage.deleteObject(row.file_key);
      await this.prisma.$executeRaw`DELETE FROM attachments WHERE id = ${attachmentId}::uuid AND status = 'PENDING'`;
      throw err;
    }
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const size = buffer.length;

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        const users = await tx.$queryRaw<Array<{ storage_used_bytes: bigint; storage_quota_bytes: bigint }>>`
          SELECT storage_used_bytes, storage_quota_bytes FROM users WHERE id = ${actor.id}::uuid FOR UPDATE`;
        const u = users[0];
        if (!u) throw ApiError.notFound();
        if (Number(u.storage_used_bytes) + size > Number(u.storage_quota_bytes)) {
          throw ApiError.forbidden('QUOTA_EXCEEDED', {
            usedBytes: Number(u.storage_used_bytes),
            quotaBytes: Number(u.storage_quota_bytes),
            requestedBytes: size,
          });
        }
        const rows = await tx.$queryRaw<AttachmentRow[]>`
          UPDATE attachments SET status = 'READY'::attachment_status, size_bytes = ${size}, sha256 = ${sha256},
                 kind = ${kind}::attachment_kind, updated_at = now()
          WHERE id = ${attachmentId}::uuid AND status = 'PENDING'::attachment_status
          RETURNING id, note_id, uploaded_by, file_key, file_name, mime_type, size_bytes, sha256, kind::text AS kind, status::text AS status,
                    deleted_at, created_at, updated_at`;
        if (rows.length === 0) throw ApiError.conflict('INVALID_STATE');
        await tx.$executeRaw`
          UPDATE users SET storage_used_bytes = storage_used_bytes + ${size}, updated_at = now() WHERE id = ${actor.id}::uuid`;
        return rows[0];
      });
      await this.audit.log({
        actorId: actor.id, actorRole: actor.role, action: 'attachment.complete', resourceType: 'attachment', resourceId: attachmentId,
        changes: { noteId, fileName: row.file_name, mimeType: row.mime_type, sizeBytes: size, kind },
      });
      return dto(updated, can({ id: actor.id }, 'download_attachment', this.perms.toDescriptor(access)));
    } catch (err) {
      // Quota vượt / trạng thái không hợp lệ: dọn object đã tải lên + hàng PENDING để không rò rỉ dung lượng
      if (err instanceof ApiError && (err.code === 'QUOTA_EXCEEDED' || err.code === 'INVALID_STATE')) {
        await this.storage.deleteObject(row.file_key);
        await this.prisma.$executeRaw`DELETE FROM attachments WHERE id = ${attachmentId}::uuid AND status = 'PENDING'`;
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ download
  async download(actor: Actor, attachmentId: string) {
    const row = await this.loadAttachment(attachmentId);
    if (!row || row.deleted_at || row.status !== 'READY') throw ApiError.notFound();
    const note = await this.loadNote(row.note_id);
    if (note.deleted_at) throw ApiError.notFound();
    const access = await this.perms.getAccess(actor.id, 'note', row.note_id, actor.sessionId);
    if (!access) throw ApiError.notFound();
    if (!can({ id: actor.id }, 'download_attachment', this.perms.toDescriptor(access))) {
      if (access.isLocked && !access.unlocked) throw ApiError.forbidden('NOTE_LOCKED');
      throw ApiError.forbidden('DOWNLOAD_FORBIDDEN');
    }
    const signed = await this.storage.presignDownload(row.file_key, {
      mimeType: row.mime_type,
      fileName: row.file_name,
      disposition: 'attachment',
      expiresIn: 300,
    });
    return {
      url: signed.url,
      method: signed.method,
      expiresAt: signed.expiresAt,
      fileName: row.file_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
    };
  }

  // ------------------------------------------------------------------ delete (soft + trả quota ngay)
  async remove(actor: Actor, attachmentId: string) {
    const row = await this.loadAttachment(attachmentId);
    if (!row || row.deleted_at || row.status === 'DELETED') throw ApiError.notFound();
    await this.perms.assertAccess(actor.id, 'note', row.note_id, 'edit_content', actor.sessionId);
    const size = Number(row.size_bytes);
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.$executeRaw`
        UPDATE attachments SET status = 'DELETED'::attachment_status, deleted_at = now(), updated_at = now()
        WHERE id = ${attachmentId}::uuid AND deleted_at IS NULL`;
      if (done === 0) throw ApiError.notFound();
      if (row.status === 'READY' && size > 0) {
        await tx.$executeRaw`
          UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - ${size}), updated_at = now()
          WHERE id = ${row.uploaded_by}::uuid`;
      }
    });
    await this.storage.deleteObject(row.file_key);
    await this.audit.log({
      actorId: actor.id, actorRole: actor.role, action: 'attachment.delete', resourceType: 'attachment', resourceId: attachmentId,
      changes: { noteId: row.note_id, fileName: row.file_name, sizeBytes: size },
    });
    return { ok: true as const };
  }

  // ------------------------------------------------------------------ avatar
  async presignAvatar(actor: Actor, input: AvatarPresignInput) {
    const maxBytes = Math.min(AVATAR_MAX_BYTES, await this.maxFileSize());
    if (input.sizeBytes > maxBytes) throw ApiError.unprocessable('FILE_TOO_LARGE', { maxBytes });
    const ext = AVATAR_MIME_EXT[input.mimeType];
    if (!ext) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE', { mimeType: input.mimeType });
    // Extension gốc (nếu có) phải khớp ảnh và không bị chặn
    const declaredExt = extensionOf(input.fileName);
    if (declaredExt) validateDeclaredFile(input.fileName, input.mimeType);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { storage_used_bytes: true, storage_quota_bytes: true },
    });
    if (Number(user.storage_used_bytes) + input.sizeBytes > Number(user.storage_quota_bytes)) {
      throw ApiError.forbidden('QUOTA_EXCEEDED');
    }
    const key = `avatars/${actor.id}/${randomUUID()}.${ext}`;
    const upload = await this.storage.presignUpload(key, { mimeType: input.mimeType, maxBytes: input.sizeBytes, fileName: `avatar.${ext}`, expiresIn: 300 });
    return { key, uploadUrl: upload.url, method: upload.method, headers: upload.headers, expiresAt: upload.expiresAt, mimeType: input.mimeType };
  }

  async completeAvatar(actor: Actor, input: AvatarCompleteInput) {
    const prefix = `avatars/${actor.id}/`;
    if (!input.key.startsWith(prefix) || input.key.includes('..')) throw ApiError.forbidden('STORAGE_URL_INVALID');
    const mime = mimeForAvatarKey(input.key);
    if (!mime.startsWith('image/')) throw ApiError.unprocessable('UNSUPPORTED_FILE_TYPE');
    const maxBytes = Math.min(AVATAR_MAX_BYTES, await this.maxFileSize());
    const buffer = await this.storage.getObjectBuffer(input.key, maxBytes);
    if (!buffer || buffer.length === 0) throw ApiError.unprocessable('FILE_NOT_UPLOADED');
    verifyUploadedContent(buffer, mime, `avatar.${extensionOf(input.key)}`);
    const size = buffer.length;

    let oldKey: string | null = null;
    try {
      oldKey = await this.prisma.$transaction(async (tx) => {
        const users = await tx.$queryRaw<Array<{ avatar_key: string | null; storage_used_bytes: bigint; storage_quota_bytes: bigint }>>`
          SELECT avatar_key, storage_used_bytes, storage_quota_bytes FROM users WHERE id = ${actor.id}::uuid FOR UPDATE`;
        const u = users[0];
        if (!u) throw ApiError.notFound();
        const old = u.avatar_key;
        const oldStat = old ? await this.storage.statObject(old) : null;
        const oldSize = oldStat?.size ?? 0;
        const effective = Number(u.storage_used_bytes) - (old ? oldSize : 0);
        if (effective + size > Number(u.storage_quota_bytes)) throw ApiError.forbidden('QUOTA_EXCEEDED');
        await tx.$executeRaw`
          UPDATE users SET avatar_key = ${input.key}, storage_used_bytes = GREATEST(0, ${Number(u.storage_used_bytes)} - ${old ? oldSize : 0} + ${size}), updated_at = now()
          WHERE id = ${actor.id}::uuid`;
        return old;
      });
    } catch (err) {
      await this.storage.deleteObject(input.key);
      throw err;
    }
    if (oldKey && oldKey !== input.key) await this.storage.deleteObject(oldKey);
    await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'user.avatar_update', resourceType: 'user', resourceId: actor.id, changes: { sizeBytes: size, mimeType: mime } });
    return { ok: true as const, avatarUrl: (await this.avatarUrl(input.key)) };
  }

  async removeAvatar(actor: Actor) {
    const oldKey = await this.prisma.$transaction(async (tx) => {
      const users = await tx.$queryRaw<Array<{ avatar_key: string | null; storage_used_bytes: bigint }>>`
        SELECT avatar_key, storage_used_bytes FROM users WHERE id = ${actor.id}::uuid FOR UPDATE`;
      const u = users[0];
      if (!u || !u.avatar_key) return null;
      const stat = await this.storage.statObject(u.avatar_key);
      const size = stat?.size ?? 0;
      await tx.$executeRaw`
        UPDATE users SET avatar_key = NULL, storage_used_bytes = GREATEST(0, ${Number(u.storage_used_bytes)} - ${size}), updated_at = now()
        WHERE id = ${actor.id}::uuid`;
      return u.avatar_key;
    });
    if (oldKey) {
      await this.storage.deleteObject(oldKey);
      await this.audit.log({ actorId: actor.id, actorRole: actor.role, action: 'user.avatar_remove', resourceType: 'user', resourceId: actor.id });
    }
    return { ok: true as const };
  }

  /** URL tải avatar ngắn hạn (inline). Trả null nếu user không có avatar. */
  async avatarUrl(key: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      const signed = await this.storage.presignDownload(key, { mimeType: mimeForAvatarKey(key), fileName: 'avatar', disposition: 'inline', expiresIn: 900 });
      return signed.url;
    } catch (err) {
      this.logger.warn(`Không ký được URL avatar: ${(err as Error).message}`);
      return null;
    }
  }

  async getAvatar(actor: Actor) {
    const user = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { avatar_key: true } });
    if (!user) throw ApiError.notFound();
    if (!user.avatar_key) return { avatarUrl: null, expiresIn: 0 };
    const signed = await this.storage.presignDownload(user.avatar_key, {
      mimeType: mimeForAvatarKey(user.avatar_key),
      fileName: 'avatar',
      disposition: 'inline',
      expiresIn: 900,
    });
    return { avatarUrl: signed.url, expiresAt: signed.expiresAt, expiresIn: 900 };
  }
}

export type { ActorMeta };
