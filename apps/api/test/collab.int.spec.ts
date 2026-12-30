import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HocuspocusProvider } from '@hocuspocus/provider';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  API,
  clearRateLimits,
  createTestApp,
  doc,
  expectError,
  registerUser,
  type TestClient,
  type TestContext,
} from './helpers';
import { CollabService } from '../src/modules/collab/collab.service';

let ctx: TestContext;
let wsBase = '';
const sockets = new Set<{ destroy: () => void; destroyed?: boolean; remotePort?: number }>();

beforeAll(async () => {
  ctx = await createTestApp();
  (ctx.app.getHttpServer() as { on: (event: string, cb: (s: { destroy: () => void; destroyed?: boolean; remotePort?: number }) => void) => void }).on(
    'connection',
    (s) => {
      sockets.add(s);
      (s as unknown as { on: (e: string, cb: () => void) => void }).on('close', () => sockets.delete(s));
    },
  );
  await ctx.app.listen(0, '127.0.0.1');
  const address = ctx.app.getHttpServer().address() as { port: number };
  wsBase = `ws://127.0.0.1:${address.port}/collab`;
});
afterAll(async () => {
  // Đóng các kết nối realtime + mọi socket còn treo để HTTP server đóng ngay (tránh chờ keep-alive/WS handshake)
  const collab = ctx.app.get(CollabService);
  await collab.flushAll();
  const raw = collab as unknown as {
    wss: { clients: Set<{ terminate: () => void }> };
    hocuspocus: { documents: Map<string, { getConnections: () => Array<{ close: (e: { code: number; reason: string }) => void }> }> };
  };
  for (const client of raw.wss.clients) client.terminate();
  for (const doc of raw.hocuspocus.documents.values()) {
    for (const conn of doc.getConnections()) conn.close({ code: 1001, reason: 'test-end' });
  }
  await new Promise((r) => setTimeout(r, 150));
  // Supertest keep-alive + WS có thể giữ HTTP server mở lâu khi close → đóng chủ động trước khi app.close()
  // Đóng mọi socket còn mở (WS/keep-alive) để HTTP server đóng ngay khi kết thúc file test
  for (const s of sockets) s.destroy();
  const httpServer = ctx.app.getHttpServer() as { closeAllConnections?: () => void; close: (cb: (err?: Error) => void) => void };
  httpServer.closeAllConnections?.();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await ctx.close();
});
beforeEach(async () => {
  await clearRateLimits(ctx);
});

function waitFor(cond: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (cond()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`waitFor timeout: ${label}`));
      }
    }, 40);
  });
}

function connect(name: string, token: string): HocuspocusProvider {
  return new HocuspocusProvider({
    url: wsBase,
    name,
    token,
    WebSocketPolyfill: WebSocket as never,
  });
}

function appendParagraph(provider: HocuspocusProvider, text: string): void {
  const ydoc = provider.document;
  ydoc.transact(() => {
    const frag = ydoc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    frag.insert(frag.length, [p]);
  });
}

function fragmentText(provider: HocuspocusProvider): string {
  return provider.document.getXmlFragment('default').toString();
}

async function createNote(client: TestClient): Promise<string> {
  const res = await client.post(`${API}/notes`, { title: 'Note realtime', contentJson: doc('Nội dung ban đầu') });
  if (res.status !== 201) throw new Error(`create note failed: ${res.status}`);
  return res.body.id as string;
}

describe('Realtime Yjs/Hocuspocus: ticket, đồng bộ 2 chiều, read-only, thu hồi quyền qua Redis, lưu trạng thái', () => {
  it(
    'collab-token theo quyền; owner+editor đồng bộ; viewer chỉ đọc; thu hồi membership → ngắt kết nối; khóa note → ngắt; reconnect khôi phục tài liệu',
    async () => {
      const owner = await registerUser(ctx, 'cowner');
      const editor = await registerUser(ctx, 'ceditor');
      const viewer = await registerUser(ctx, 'cviewer');
      const stranger = await registerUser(ctx, 'cstranger');
      const noteId = await createNote(owner.client);
      const documentName = `note:${noteId}`;
      const providers: HocuspocusProvider[] = [];
      const track = (p: HocuspocusProvider) => {
        providers.push(p);
        return p;
      };
      try {
      await ctx.prisma.resourceMember.create({ data: { note_id: noteId, user_id: editor.userId, role: 'EDITOR', granted_by: owner.userId } });
      await ctx.prisma.resourceMember.create({ data: { note_id: noteId, user_id: viewer.userId, role: 'VIEWER', granted_by: owner.userId } });

      // --- ticket theo quyền
      expectError(await stranger.client.post(`${API}/notes/${noteId}/collab-token`), 404);
      const ownerTicket = await owner.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(ownerTicket.status).toBe(200);
      expect(ownerTicket.body).toMatchObject({ documentName, readOnly: false, role: 'OWNER', expiresIn: 120 });
      expect(ownerTicket.body.token).toBeTruthy();
      expect(ownerTicket.body.url).toMatch(/^ws:\/\//);
      const editorTicket = await editor.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(editorTicket.status).toBe(200);
      expect(editorTicket.body).toMatchObject({ readOnly: false, role: 'EDITOR' });
      const viewerTicket = await viewer.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(viewerTicket.status).toBe(200);
      expect(viewerTicket.body).toMatchObject({ readOnly: true, role: 'VIEWER' });

      // note khóa (chưa unlock) → không cấp ticket, kể cả OWNER
      expect((await owner.client.post(`${API}/notes/${noteId}/lock`, { pin: '482915' })).status).toBe(200);
      expectError(await owner.client.post(`${API}/notes/${noteId}/collab-token`), 403, 'NOTE_LOCKED');
      expect((await owner.client.post(`${API}/notes/${noteId}/unlock`, { secret: '482915' })).status).toBe(200);
      expect((await owner.client.delete(`${API}/notes/${noteId}/lock`)).status).toBe(200);
      const ownerTicket2 = await owner.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(ownerTicket2.status).toBe(200);

      // --- kết nối owner + editor, đồng bộ 2 chiều
      const ownerP = track(connect(documentName, ownerTicket2.body.token));
      const editorP = track(connect(documentName, editorTicket.body.token));
      let editorClosed = false;
      let editorDisconnected = false;
      editorP.on('close', () => {
        editorClosed = true;
      });
      editorP.on('disconnect', () => {
        editorDisconnected = true;
      });
      await waitFor(() => ownerP.isSynced && editorP.isSynced, 6000, 'owner/editor synced');

      appendParagraph(ownerP, 'Xin chào realtime');
      await waitFor(() => fragmentText(editorP).includes('Xin chào realtime'), 4000, 'editor nhận nội dung từ owner');
      appendParagraph(editorP, 'Từ editor');
      await waitFor(() => fragmentText(ownerP).includes('Từ editor'), 4000, 'owner nhận nội dung từ editor');

      // --- viewer kết nối được nhưng mọi update bị server từ chối
      const viewerP = track(connect(documentName, viewerTicket.body.token));
      await waitFor(() => viewerP.isSynced, 5000, 'viewer synced');
      appendParagraph(viewerP, 'HACK-VIEWER');
      await new Promise((r) => setTimeout(r, 500));
      expect(fragmentText(ownerP)).not.toContain('HACK-VIEWER');
      expect(fragmentText(editorP)).not.toContain('HACK-VIEWER');

      // --- token sai → không xác thực được
      let authFailed = false;
      const badP = track(connect(documentName, 'token-khong-hop-le'));
      badP.on('authenticationFailed', () => {
        authFailed = true;
      });
      await waitFor(() => authFailed, 4000, 'bad token authenticationFailed');
      badP.destroy();

      // chờ subscriber Redis của CollabService sẵn sàng
      await new Promise((r) => setTimeout(r, 250));

      // --- thu hồi quyền EDITOR qua API → publish Redis → đóng kết nối ngay
      const membersRes = await owner.client.get(`${API}/resources/notes/${noteId}/members`);
      expect(membersRes.status).toBe(200);
      const editorMember = (membersRes.body.items as Array<{ id: string; userId: string }>).find((m) => m.userId === editor.userId);
      expect(editorMember).toBeTruthy();
      const removed = await owner.client.delete(`${API}/resources/notes/${noteId}/members/${editorMember!.id}`);
      expect(removed.status).toBe(200);
      await waitFor(() => editorClosed || editorDisconnected, 5000, 'editor bị ngắt sau khi thu hồi quyền');
      // Provider tự thử kết nối lại nhưng sẽ bị từ chối (mất quyền) → hủy hẳn provider
      editorP.destroy();
      expect(editorClosed || editorDisconnected).toBe(true);
      // owner vẫn kết nối bình thường
      expect(ownerP.isConnected).toBe(true);
      expect(fragmentText(ownerP)).toContain('Xin chào realtime');
      // editor không còn xin được ticket (404) và không thể ghi tiếp
      expect((await editor.client.post(`${API}/notes/${noteId}/collab-token`)).status).toBe(404);

      // --- ngắt các kết nối còn lại → lưu trạng thái Yjs (debounce) → kết nối lại khôi phục nội dung
      viewerP.destroy();
      ownerP.destroy();
      const collab = ctx.app.get(CollabService);
      // Chờ hook lưu (debounce 1.2s) hoặc flush thủ công nếu tài liệu đã unload
      for (let i = 0; i < 40; i++) {
        const rows = await ctx.prisma.$queryRaw<Array<{ state: Buffer }>>`SELECT state FROM note_collab_docs WHERE note_id = ${noteId}::uuid`;
        if (rows.length > 0) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      await collab.flushAll();
      const saved = await ctx.prisma.$queryRaw<Array<{ state: Buffer }>>`SELECT state FROM note_collab_docs WHERE note_id = ${noteId}::uuid`;
      expect(saved.length).toBe(1);
      expect(saved[0].state.length).toBeGreaterThan(0);

      const ownerTicket3 = await owner.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(ownerTicket3.status).toBe(200);
      const ownerP2 = track(connect(documentName, ownerTicket3.body.token));
      await waitFor(() => ownerP2.isSynced, 5000, 'owner reconnect synced');
      const restored = fragmentText(ownerP2);
      expect(restored).toContain('Xin chào realtime');
      expect(restored).toContain('Từ editor');
      expect(restored).not.toContain('HACK-VIEWER');
      } finally {
        for (const p of providers) p.destroy();
      }
    },
    40000,
  );

  it(
    'khóa note khi đang đồng soạn → publish Redis → đóng kết nối của owner ngay',
    async () => {
      const owner = await registerUser(ctx, 'clockowner');
      const noteId = await createNote(owner.client);
      const documentName = `note:${noteId}`;
      const ticket = await owner.client.post(`${API}/notes/${noteId}/collab-token`);
      expect(ticket.status).toBe(200);
      const p = connect(documentName, ticket.body.token);
      let closed = false;
      p.on('close', () => {
        closed = true;
      });
      p.on('disconnect', () => {
        closed = true;
      });
      await waitFor(() => p.isSynced, 5000, 'owner synced');
      await new Promise((r) => setTimeout(r, 250));
      try {
        expect((await owner.client.post(`${API}/notes/${noteId}/lock`, { pin: '482915' })).status).toBe(200);
        await waitFor(() => closed, 5000, 'owner bị ngắt khi note bị khóa');
        expect(closed).toBe(true);
      } finally {
        p.destroy();
      }
    },
    25000,
  );
});
