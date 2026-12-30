import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { randomUUID } from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import Redis from 'ioredis';
import { can } from '@cadence/shared';
import { cfg } from '../../config';
import { ApiError } from '../../common/api-error';
import type { Actor } from '../../common/actor';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';
import { PermissionService } from '../rbac/permission.service';

export const COLLAB_RECHECK_CHANNEL = 'collab:revoke';
export const COLLAB_RECHECK_MESSAGE = JSON.stringify({ type: 'recheck' });

interface CollabContext {
  userId: string;
  sessionId: string;
  noteId: string;
  role: string;
  readOnly: boolean;
}

const DOC_RE = /^note:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Đồng soạn thảo realtime (Hocuspocus + Yjs) gắn vào HTTP server của API tại đường dẫn `/collab`.
 *  - Xác thực bằng ticket JWT ngắn hạn (`POST /notes/:id/collab-token`, typ='collab') + phiên Redis còn hiệu lực.
 *  - Kiểm tra quyền khi connect: VIEWER/COMMENTER chỉ đọc (server từ chối mọi update); EDITOR/OWNER được ghi.
 *  - Thu hồi quyền/khóa note/xóa note → publish Redis `collab:revoke` → kiểm tra lại và đóng kết nối ngay.
 *  - Trạng thái tài liệu Yjs lưu ở bảng `note_collab_docs` (debounce 1.5s, lưu ngay khi đóng kết nối cuối).
 */
@Injectable()
export class CollabService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Collab');
  private readonly hocuspocus: Hocuspocus;
  private readonly wss: WebSocketServer;
  private httpServer: HttpServer | null = null;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null = null;
  private subscriber: Redis | null = null;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly perms: PermissionService,
  ) {
    this.hocuspocus = new Hocuspocus({
      name: 'cadence-collab',
      quiet: true,
      debounce: 1200,
      maxDebounce: 5000,
      onAuthenticate: async (data) => this.authenticate(data),
      onLoadDocument: async (data) => this.loadDocument(data.documentName),
      onStoreDocument: async (data) => this.storeDocument(data.documentName, data.document),
    });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  }

  get documentCount(): number {
    return this.hocuspocus.documents.size;
  }

  // ------------------------------------------------------------------ lifecycle
  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer?.() as HttpServer | undefined;
    if (!server || typeof server.on !== 'function') return;
    this.httpServer = server;
    this.upgradeHandler = (req, socket, head) => {
      try {
        const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        if (pathname !== '/collab' && !pathname.endsWith('/collab')) return;
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.hocuspocus.handleConnection(ws, req);
        });
      } catch {
        socket.destroy();
      }
    };
    server.on('upgrade', this.upgradeHandler);

    const sub = new Redis(cfg.redisUrl, { lazyConnect: true, maxRetriesPerRequest: null });
    this.subscriber = sub;
    sub.on('error', (err) => this.logger.warn(`Redis subscriber lỗi: ${err.message}`));
    sub
      .connect()
      .then(() => sub.subscribe(COLLAB_RECHECK_CHANNEL))
      .then(() => sub.on('message', (_channel, message) => void this.onRevokeMessage(message)))
      .catch((err) => this.logger.warn(`Không kết nối được Redis cho collab: ${(err as Error).message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.httpServer && this.upgradeHandler) this.httpServer.off('upgrade', this.upgradeHandler);
    this.httpServer = null;
    this.upgradeHandler = null;
    try {
      await this.flushAll();
    } catch (err) {
      this.logger.warn(`flushAll lỗi: ${(err as Error).message}`);
    }
    try {
      this.wss.clients.forEach((c) => {
        try {
          c.terminate();
        } catch {
          /* ignore */
        }
      });
      this.wss.close();
    } catch {
      /* ignore */
    }
    try {
      await this.hocuspocus.destroy();
    } catch {
      /* ignore */
    }
    if (this.subscriber) {
      const sub = this.subscriber;
      this.subscriber = null;
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
    }
  }

  // ------------------------------------------------------------------ auth / permissions
  private async authenticate(data: {
    token: string;
    documentName: string;
    connection: { readOnly: boolean };
  }): Promise<CollabContext> {
    const m = DOC_RE.exec(data.documentName);
    if (!m) throw new Error('Invalid document');
    const noteId = m[1].toLowerCase();
    if (!data.token) throw new Error('Unauthenticated');
    let payload: { sub?: string; sid?: string; typ?: string; noteId?: string };
    try {
      payload = await this.jwt.verifyAsync(data.token, { algorithms: ['HS256'] });
    } catch {
      throw new Error('Unauthenticated');
    }
    if (payload.typ !== 'collab' || !payload.sub || !payload.sid || payload.noteId?.toLowerCase() !== noteId) {
      throw new Error('Unauthenticated');
    }
    const active = await this.redis.get(`session:active:${payload.sid}`);
    if (!active || !active.startsWith(`${payload.sub}:`)) throw new Error('Unauthenticated');
    const note = await this.prisma.note.findUnique({ where: { id: noteId }, select: { id: true, deleted_at: true } });
    if (!note || note.deleted_at) throw new Error('Forbidden');
    const access = await this.perms.getAccess(payload.sub, 'note', noteId, payload.sid);
    if (!access) throw new Error('Forbidden');
    const descriptor = this.perms.toDescriptor(access);
    if (!can({ id: payload.sub }, 'view', descriptor)) throw new Error('Forbidden');
    const readOnly = !can({ id: payload.sub }, 'edit_content', descriptor);
    data.connection.readOnly = readOnly;
    return { userId: payload.sub, sessionId: payload.sid, noteId, role: access.role, readOnly };
  }

  /** Cấp ticket ngắn hạn (120s) để trình duyệt mở WebSocket `/collab?token=...` — kiểm tra quyền xem note. */
  async createTicket(actor: Actor, noteId: string) {
    const access = await this.perms.assertAccess(actor.id, 'note', noteId, 'view', actor.sessionId);
    if (!actor.sessionId) throw ApiError.unauthenticated();
    const readOnly = !can({ id: actor.id }, 'edit_content', this.perms.toDescriptor(access));
    const token = await this.jwt.signAsync(
      { sub: actor.id, sid: actor.sessionId, typ: 'collab', noteId, jti: randomUUID() },
      { expiresIn: 120, algorithm: 'HS256' },
    );
    return {
      token,
      documentName: `note:${noteId}`,
      url: cfg.collab.publicUrl,
      readOnly,
      role: access.role,
      expiresIn: 120,
    };
  }

  // ------------------------------------------------------------------ persistence (Yjs state)
  private async loadDocument(documentName: string): Promise<Y.Doc | null> {
    const m = DOC_RE.exec(documentName);
    if (!m) return null;
    try {
      const rows = await this.prisma.$queryRaw<Array<{ state: Buffer }>>`
        SELECT state FROM note_collab_docs WHERE note_id = ${m[1].toLowerCase()}::uuid LIMIT 1`;
      if (!rows[0]) return null;
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, new Uint8Array(rows[0].state));
      return ydoc;
    } catch (err) {
      this.logger.warn(`loadDocument ${documentName} lỗi: ${(err as Error).message}`);
      return null;
    }
  }

  private async storeDocument(documentName: string, document: Y.Doc): Promise<void> {
    const m = DOC_RE.exec(documentName);
    if (!m) return;
    try {
      const state = Buffer.from(Y.encodeStateAsUpdate(document));
      await this.prisma.$executeRaw`
        INSERT INTO note_collab_docs (note_id, state) VALUES (${m[1].toLowerCase()}::uuid, ${state})
        ON CONFLICT (note_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
    } catch (err) {
      // Note đã bị xóa vĩnh viễn (FK) → bỏ qua
      this.logger.warn(`storeDocument ${documentName} lỗi: ${(err as Error).message}`);
    }
  }

  /** Lưu ngay trạng thái mọi tài liệu đang mở (dùng khi shutdown; cũng hữu ích cho kiểm thử). */
  async flushAll(): Promise<void> {
    for (const [name, doc] of this.hocuspocus.documents) {
      await this.storeDocument(name, doc);
    }
  }

  // ------------------------------------------------------------------ revocation
  async publishRecheck(): Promise<void> {
    try {
      await this.redis.client.publish(COLLAB_RECHECK_CHANNEL, COLLAB_RECHECK_MESSAGE);
    } catch (err) {
      this.logger.warn(`publishRecheck lỗi: ${(err as Error).message}`);
    }
  }

  private async onRevokeMessage(message: string): Promise<void> {
    let parsed: { type?: string };
    try {
      parsed = JSON.parse(message) as { type?: string };
    } catch {
      return;
    }
    if (parsed.type !== 'recheck') return;
    await this.recheckAll();
  }

  /** Kiểm tra lại quyền của mọi kết nối đang mở; đóng ngay kết nối mất quyền hoặc bị hạ xuống chỉ đọc. */
  async recheckAll(): Promise<void> {
    const tasks: Array<Promise<void>> = [];
    for (const [name, doc] of this.hocuspocus.documents) {
      const m = DOC_RE.exec(name);
      if (!m) continue;
      const noteId = m[1].toLowerCase();
      for (const conn of doc.getConnections()) {
        const ctx = conn.context as Partial<CollabContext> | undefined;
        if (!ctx?.userId || !ctx.sessionId) continue;
        tasks.push(
          (async () => {
            let allowed = false;
            try {
              const active = await this.redis.get(`session:active:${ctx.sessionId}`);
              if (active && active.startsWith(`${ctx.userId}:`)) {
                const note = await this.prisma.note.findUnique({ where: { id: noteId }, select: { deleted_at: true } });
                if (note && !note.deleted_at) {
                  const access = await this.perms.getAccess(ctx.userId!, 'note', noteId, ctx.sessionId);
                  if (access) {
                    const descriptor = this.perms.toDescriptor(access);
                    const canView = can({ id: ctx.userId! }, 'view', descriptor);
                    const canEdit = can({ id: ctx.userId! }, 'edit_content', descriptor);
                    // Kết nối chỉ đọc chỉ cần còn quyền xem; kết nối ghi cần còn quyền sửa
                    allowed = canView && (Boolean(conn.readOnly) || canEdit);
                  }
                }
              }
            } catch {
              allowed = false;
            }
            if (!allowed) {
              try {
                conn.close({ code: 4403, reason: 'ACCESS_REVOKED' });
              } catch {
                /* ignore */
              }
            }
          })(),
        );
      }
    }
    await Promise.all(tasks);
  }
}
