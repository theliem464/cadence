import { config } from 'dotenv';
import { resolve } from 'path';
import { createHash, randomBytes, createCipheriv } from 'crypto';
import { Client } from 'pg';
import argon2 from 'argon2';

config({ path: resolve(__dirname, '../../../.env'), override: false });

const DEMO_PASSWORD = 'CadenceDemo!2026';
function hashPw(pw: string): Promise<string> {
  return argon2.hash(pw, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}
const DEMO_IPS = '203.0.113.10';

// Fixed UUIDs so the seed is deterministic and idempotent.
const ID = {
  superAdmin: '00000000-0000-4000-8000-000000000001',
  admin: '00000000-0000-4000-8000-000000000002',
  owner: '00000000-0000-4000-8000-000000000011',
  editor: '00000000-0000-4000-8000-000000000012',
  commenter: '00000000-0000-4000-8000-000000000013',
  viewer: '00000000-0000-4000-8000-000000000014',
  folderRootWork: '00000000-0000-4000-8000-000000000101',
  folderProjectA: '00000000-0000-4000-8000-000000000102',
  folderMeetings: '00000000-0000-4000-8000-000000000103',
  folderPersonal: '00000000-0000-4000-8000-000000000104',
  calendarWork: '00000000-0000-4000-8000-000000000201',
  calendarNy: '00000000-0000-4000-8000-000000000202',
  calendarEditor: '00000000-0000-4000-8000-000000000203',
  bookingType30: '00000000-0000-4000-8000-000000000301',
  bookingType60: '00000000-0000-4000-8000-000000000302',
} as const;

function noteId(i: number): string {
  return `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`;
}
function tagId(i: number): string {
  return `00000000-0000-4000-8000-${String(2000 + i).padStart(12, '0')}`;
}
function templateId(i: number): string {
  return `00000000-0000-4000-8000-${String(3000 + i).padStart(12, '0')}`;
}
function bookingId(i: number): string {
  return `00000000-0000-4000-8000-${String(4000 + i).padStart(12, '0')}`;
}
function shareLinkId(i: number): string {
  return `00000000-0000-4000-8000-${String(5000 + i).padStart(12, '0')}`;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

function encryptToken(token: string): { ciphertext: Buffer; iv: Buffer; tag: Buffer } {
  const key = Buffer.from(process.env.ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

// ---------- TipTap helpers ----------
type TNode = Record<string, unknown>;
const doc = (...content: TNode[]): TNode => ({ type: 'doc', content });
const p = (text: string): TNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (level: number, text: string): TNode => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
const ul = (items: string[]): TNode => ({
  type: 'bulletList',
  content: items.map((t) => ({ type: 'listItem', content: [p(t)] })),
});
const ol = (items: string[]): TNode => ({
  type: 'orderedList',
  attrs: { start: 1 },
  content: items.map((t) => ({ type: 'listItem', content: [p(t)] })),
});
const tasks = (items: Array<[string, boolean]>): TNode => ({
  type: 'taskList',
  content: items.map(([t, checked]) => ({ type: 'taskItem', attrs: { checked }, content: [p(t)] })),
});
const code = (language: string, text: string): TNode => ({ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] });
const quote = (text: string): TNode => ({ type: 'blockquote', content: [p(text)] });
const table = (rows: string[][]): TNode => ({
  type: 'table',
  content: rows.map((cells, ri) => ({
    type: 'tableRow',
    content: cells.map((t) => ({
      type: ri === 0 ? 'tableHeader' : 'tableCell',
      content: [p(t)],
    })),
  })),
});

export async function seed(databaseUrl: string, log: (msg: string) => void = console.log): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  const allowDemo = isDev || process.env.ALLOW_DEMO_SEED === 'true';
  try {
    await client.query('BEGIN');

    if (!allowDemo) {
      // Production-safe seed: only a SUPER_ADMIN from env, never demo accounts.
      const email = process.env.SEED_SUPER_ADMIN_EMAIL;
      const password = process.env.SEED_SUPER_ADMIN_PASSWORD;
      if (email && password) {
        const exists = await client.query('SELECT 1 FROM users WHERE email = $1', [email]);
        if (exists.rowCount === 0) {
          const hash = await hashPw(password);
          await client.query(
            `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, global_role, status)
             VALUES (gen_random_uuid(), $1, now(), $2, 'Super Admin', 'SUPER_ADMIN', 'ACTIVE')`,
            [email.toLowerCase(), hash],
          );
          log(`Created production SUPER_ADMIN ${email}`);
        }
      } else {
        log('Demo seed skipped (NODE_ENV != development). Set SEED_SUPER_ADMIN_EMAIL/PASSWORD to bootstrap an admin.');
      }
      await client.query('COMMIT');
      return;
    }

    const already = await client.query('SELECT 1 FROM users WHERE id = $1', [ID.owner]);
    if (already.rowCount && already.rowCount > 0) {
      await client.query('ROLLBACK');
      log('Seed already applied (owner@cadence.local exists) — skipping.');
      return;
    }

    const passwordHash = await hashPw(DEMO_PASSWORD);
    const users: Array<{ id: string; email: string; name: string; role: 'SUPER_ADMIN' | 'ADMIN' | 'USER' }> = [
      { id: ID.superAdmin, email: 'superadmin@cadence.local', name: 'Super Admin', role: 'SUPER_ADMIN' },
      { id: ID.admin, email: 'admin@cadence.local', name: 'Quản trị viên', role: 'ADMIN' },
      { id: ID.owner, email: 'owner@cadence.local', name: 'Nguyễn Minh An (Owner)', role: 'USER' },
      { id: ID.editor, email: 'editor@cadence.local', name: 'Trần Thu Hà (Editor)', role: 'USER' },
      { id: ID.commenter, email: 'commenter@cadence.local', name: 'Lê Quốc Bảo (Commenter)', role: 'USER' },
      { id: ID.viewer, email: 'viewer@cadence.local', name: 'Phạm Gia Linh (Viewer)', role: 'USER' },
    ];
    for (const u of users) {
      await client.query(
        `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, global_role, status, password_changed_at)
         VALUES ($1, $2, now(), $3, $4, $5, 'ACTIVE', now())`,
        [u.id, u.email, passwordHash, u.name, u.role],
      );
      await client.query('INSERT INTO user_preferences (user_id) VALUES ($1)', [u.id]);
    }

    // ---------- Tags ----------
    const tags: Array<{ id: string; name: string; color: string }> = [
      { id: tagId(1), name: 'Công việc', color: '#3b82f6' },
      { id: tagId(2), name: 'Cá nhân', color: '#22c55e' },
      { id: tagId(3), name: 'Ý tưởng', color: '#f59e0b' },
      { id: tagId(4), name: 'Khẩn cấp', color: '#ef4444' },
      { id: tagId(5), name: 'Học tập', color: '#8b5cf6' },
    ];
    for (const t of tags) {
      await client.query('INSERT INTO tags (id, owner_id, name, color) VALUES ($1, $2, $3, $4)', [t.id, ID.owner, t.name, t.color]);
    }

    // ---------- Folders (3 levels) + grants demonstrating the 4 resource roles ----------
    const folders: Array<{ id: string; parent: string | null; name: string; depth: number; color: string }> = [
      { id: ID.folderRootWork, parent: null, name: 'Công việc', depth: 1, color: '#3b82f6' },
      { id: ID.folderProjectA, parent: ID.folderRootWork, name: 'Dự án A', depth: 2, color: '#22c55e' },
      { id: ID.folderMeetings, parent: ID.folderProjectA, name: 'Họp & Biên bản', depth: 3, color: '#f59e0b' },
      { id: ID.folderPersonal, parent: null, name: 'Cá nhân', depth: 1, color: '#8b5cf6' },
    ];
    for (const f of folders) {
      await client.query(
        'INSERT INTO folders (id, owner_id, parent_id, name, color, depth, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [f.id, ID.owner, f.parent, f.name, f.color, f.depth, ID.owner],
      );
    }
    // owner = OWNER of all; editor = EDITOR on root "Công việc" (inherits to level 2/3);
    // commenter = COMMENTER directly on "Dự án A"; viewer = VIEWER directly on "Họp & Biên bản".
    const folderGrants: Array<[string, string, 'EDITOR' | 'COMMENTER' | 'VIEWER']> = [
      [ID.folderRootWork, ID.editor, 'EDITOR'],
      [ID.folderProjectA, ID.commenter, 'COMMENTER'],
      [ID.folderMeetings, ID.viewer, 'VIEWER'],
    ];
    for (const [folderId, userId, role] of folderGrants) {
      await client.query(
        'INSERT INTO resource_members (folder_id, user_id, role, granted_by) VALUES ($1, $2, $3, $4)',
        [folderId, userId, role, ID.owner],
      );
    }

    // ---------- 20 notes ----------
    const noteSpecs: Array<{ folder: string | null; title: string; body: TNode[]; text: string; pinned?: boolean; fav?: boolean; deleted?: boolean }> = [
      { folder: ID.folderRootWork, title: 'Chào mừng đến với Cadence', body: [h(1, 'Chào mừng đến với Cadence'), p('Đây là ghi chú mẫu đầu tiên giúp bạn làm quen với trình soạn thảo.'), ul(['Tạo ghi chú mới', 'Sắp xếp theo thư mục và thẻ', 'Đặt lịch họp trong mục Lịch']), tasks([['Đọc hướng dẫn nhanh', true], ['Tạo ghi chú đầu tiên của bạn', false]])], text: 'Chào mừng đến với Cadence\nĐây là ghi chú mẫu đầu tiên giúp bạn làm quen với trình soạn thảo.\nTạo ghi chú mới\nSắp xếp theo thư mục và thẻ\nĐặt lịch họp trong mục Lịch\nĐọc hướng dẫn nhanh\nTạo ghi chú đầu tiên của bạn', pinned: true },
      { folder: ID.folderRootWork, title: 'Mục tiêu quý 1/2027', body: [h(2, 'Mục tiêu quý 1'), ol(['Hoàn thiện nền tảng ghi chú', 'Ra mắt tính năng đặt lịch', 'Đạt 500 người dùng đầu tiên']), p('Theo dõi tiến độ hàng tuần trong biên bản họp.')], text: 'Mục tiêu quý 1\nHoàn thiện nền tảng ghi chú\nRa mắt tính năng đặt lịch\nĐạt 500 người dùng đầu tiên\nTheo dõi tiến độ hàng tuần trong biên bản họp.', pinned: true, fav: true },
      { folder: ID.folderRootWork, title: 'Danh sách việc cần làm tuần này', body: [h(2, 'Việc cần làm'), tasks([['Chuẩn bị demo cho khách hàng', false], ['Review pull request', false], ['Trả lời email đối tác', true]]), quote('Ưu tiên việc quan trọng trước việc khẩn cấp.')], text: 'Việc cần làm\nChuẩn bị demo cho khách hàng\nReview pull request\nTrả lời email đối tác\nƯu tiên việc quan trọng trước việc khẩn cấp.' },
      { folder: ID.folderProjectA, title: 'Kế hoạch dự án A', body: [h(1, 'Kế hoạch dự án A'), p('Dự án A gồm ba giai đoạn: khảo sát, triển khai và nghiệm thu.'), table([['Giai đoạn', 'Thời gian', 'Phụ trách'], ['Khảo sát', '2 tuần', 'Hà'], ['Triển khai', '6 tuần', 'An'], ['Nghiệm thu', '1 tuần', 'Cả nhóm']])], text: 'Kế hoạch dự án A\nDự án A gồm ba giai đoạn: khảo sát, triển khai và nghiệm thu.\nGiai đoạn Thời gian Phụ trách Khảo sát 2 tuần Hà Triển khai 6 tuần An Nghiệm thu 1 tuần Cả nhóm', fav: true },
      { folder: ID.folderProjectA, title: 'Phân công công việc dự án A', body: [h(2, 'Phân công'), ul(['An: kiến trúc hệ thống', 'Hà: giao diện người dùng', 'Bảo: kiểm thử', 'Linh: tài liệu']), tasks([['Chốt phạm vi', true], ['Họp kickoff', false]])], text: 'Phân công\nAn: kiến trúc hệ thống\nHà: giao diện người dùng\nBảo: kiểm thử\nLinh: tài liệu\nChốt phạm vi\nHọp kickoff' },
      { folder: ID.folderProjectA, title: 'Rủi ro và cách giảm thiểu', body: [h(2, 'Rủi ro'), ol(['Thiếu nhân lực', 'Phụ thuộc nhà cung cấp bên thứ ba', 'Yêu cầu thay đổi muộn']), p('Mỗi rủi ro cần có người chịu trách nhiệm và phương án dự phòng.')], text: 'Rủi ro\nThiếu nhân lực\nPhụ thuộc nhà cung cấp bên thứ ba\nYêu cầu thay đổi muộn\nMỗi rủi ro cần có người chịu trách nhiệm và phương án dự phòng.' },
      { folder: ID.folderProjectA, title: 'Ngân sách dự kiến', body: [h(2, 'Ngân sách'), table([['Hạng mục', 'Dự toán'], ['Nhân sự', '300 triệu'], ['Hạ tầng', '50 triệu'], ['Dự phòng', '30 triệu']]), p('Tổng dự toán: 380 triệu đồng.')], text: 'Ngân sách\nHạng mục Dự toán Nhân sự 300 triệu Hạ tầng 50 triệu Dự phòng 30 triệu\nTổng dự toán: 380 triệu đồng.' },
      { folder: ID.folderMeetings, title: 'Biên bản họp kickoff dự án A', body: [h(1, 'Biên bản họp kickoff'), p('Thời gian: 09:00–10:30 ngày 05/01/2027. Địa điểm: Phòng họp tầng 3.'), h(3, 'Nội dung'), ol(['Giới thiệu thành viên', 'Thống nhất phạm vi', 'Phân công nhiệm vụ']), h(3, 'Kết luận'), p('Nhất trí triển khai theo kế hoạch đã trình bày.')], text: 'Biên bản họp kickoff\nThời gian: 09:00–10:30 ngày 05/01/2027. Địa điểm: Phòng họp tầng 3.\nNội dung\nGiới thiệu thành viên\nThống nhất phạm vi\nPhân công nhiệm vụ\nKết luận\nNhất trí triển khai theo kế hoạch đã trình bày.', pinned: true },
      { folder: ID.folderMeetings, title: 'Biên bản họp tiến độ tuần 2', body: [h(2, 'Tiến độ tuần 2'), tasks([['Hoàn tất khảo sát', true], ['Duyệt thiết kế', true], ['Bắt đầu triển khai', false]]), p('Còn tồn đọng: chờ xác nhận từ phía khách hàng về tích hợp thanh toán.')], text: 'Tiến độ tuần 2\nHoàn tất khảo sát\nDuyệt thiết kế\nBắt đầu triển khai\nCòn tồn đọng: chờ xác nhận từ phía khách hàng về tích hợp thanh toán.' },
      { folder: ID.folderMeetings, title: 'Câu hỏi cho khách hàng', body: [h(2, 'Câu hỏi cần làm rõ'), ul(['Yêu cầu về báo cáo xuất CSV?', 'Có cần tích hợp SSO không?', 'Số lượng người dùng dự kiến?'])], text: 'Câu hỏi cần làm rõ\nYêu cầu về báo cáo xuất CSV?\nCó cần tích hợp SSO không?\nSố lượng người dùng dự kiến?' },
      { folder: ID.folderMeetings, title: 'Tổng kết họp nghiệm thu', body: [h(2, 'Tổng kết'), p('Sản phẩm đạt yêu cầu nghiệm thu. Các bên thống nhất bàn giao trong tuần tới.'), ul(['Bàn giao tài liệu', 'Đào tạo người dùng', 'Hỗ trợ sau bàn giao 30 ngày'])], text: 'Tổng kết\nSản phẩm đạt yêu cầu nghiệm thu. Các bên thống nhất bàn giao trong tuần tới.\nBàn giao tài liệu\nĐào tạo người dùng\nHỗ trợ sau bàn giao 30 ngày' },
      { folder: ID.folderPersonal, title: 'Nhật ký hôm nay', body: [h(2, 'Nhật ký'), p('Hôm nay làm việc tập trung. Buổi chiều đi bộ 30 phút.'), quote('Một ngày tốt là một ngày có ghi chép.'), tasks([['Uống đủ nước', true], ['Ngủ trước 23h', false]])], text: 'Nhật ký\nHôm nay làm việc tập trung. Buổi chiều đi bộ 30 phút.\nMột ngày tốt là một ngày có ghi chép.\nUống đủ nước\nNgủ trước 23h', fav: true },
      { folder: ID.folderPersonal, title: 'Ý tưởng nội dung blog', body: [h(2, 'Ý tưởng'), ul(['Quản lý thời gian với ghi chú', 'Lịch lặp và múi giờ', 'Bảo mật ghi chú cá nhân']), p('Mỗi bài 1.000–1.500 từ, kèm ví dụ thực tế.')], text: 'Ý tưởng\nQuản lý thời gian với ghi chú\nLịch lặp và múi giờ\nBảo mật ghi chú cá nhân\nMỗi bài 1.000–1.500 từ, kèm ví dụ thực tế.' },
      { folder: ID.folderPersonal, title: 'Sách đang đọc', body: [h(2, 'Sách đang đọc'), ol(['Atomic Habits', 'Deep Work', 'The Pragmatic Programmer']), p('Ghi lại ba điều học được sau mỗi cuốn.')], text: 'Sách đang đọc\nAtomic Habits\nDeep Work\nThe Pragmatic Programmer\nGhi lại ba điều học được sau mỗi cuốn.' },
      { folder: ID.folderPersonal, title: 'Công thức nấu ăn cuối tuần', body: [h(2, 'Thực đơn cuối tuần'), table([['Món', 'Nguyên liệu chính'], ['Phở bò', 'Bánh phở, thịt bò, gia vị'], ['Bún chả', 'Bún, thịt heo, rau sống']])], text: 'Thực đơn cuối tuần\nMón Nguyên liệu chính Phở bò Bánh phở, thịt bò, gia vị Bún chả Bún, thịt heo, rau sống' },
      { folder: ID.folderPersonal, title: 'Kế hoạch du lịch Đà Lạt', body: [h(2, 'Lịch trình 3 ngày'), ol(['Ngày 1: nhận phòng, hồ Xuân Hương', 'Ngày 2: đồi chè Cầu Đất, thác Datanla', 'Ngày 3: chợ đêm, mua quà']), tasks([['Đặt vé máy bay', true], ['Đặt khách sạn', false], ['Thuê xe máy', false]])], text: 'Lịch trình 3 ngày\nNgày 1: nhận phòng, hồ Xuân Hương\nNgày 2: đồi chè Cầu Đất, thác Datanla\nNgày 3: chợ đêm, mua quà\nĐặt vé máy bay\nĐặt khách sạn\nThuê xe máy' },
      { folder: null, title: 'Ghi chú nhanh (chưa phân loại)', body: [p('Mua pin, sạc dự phòng và sổ tay.')], text: 'Mua pin, sạc dự phòng và sổ tay.' },
      { folder: null, title: 'Đoạn code ghi nhớ', body: [h(2, 'Ghi nhớ SQL'), code('sql', "SELECT setweight(to_tsvector('simple', f_unaccent(title)), 'A') FROM notes;"), p('Dùng khi tinh chỉnh tìm kiếm tiếng Việt.')], text: 'Ghi nhớ SQL\nSELECT setweight(to_tsvector(\'simple\', f_unaccent(title)), \'A\') FROM notes;\nDùng khi tinh chỉnh tìm kiếm tiếng Việt.' },
      { folder: ID.folderProjectA, title: 'Quy trình làm việc nhóm', body: [h(2, 'Quy trình'), ol(['Tạo nhánh từ main', 'Mở pull request kèm mô tả', 'Chờ ít nhất một người review', 'Squash merge']), code('bash', 'git checkout -b feature/ten-tinh-nang')], text: 'Quy trình\nTạo nhánh từ main\nMở pull request kèm mô tả\nChờ ít nhất một người review\nSquash merge\ngit checkout -b feature/ten-tinh-nang' },
      { folder: ID.folderMeetings, title: 'Ghi chú đã xóa (thùng rác)', body: [p('Ghi chú này để minh họa thùng rác 30 ngày.')], text: 'Ghi chú này để minh họa thùng rác 30 ngày.', deleted: true },
    ];

    for (let i = 0; i < noteSpecs.length; i++) {
      const s = noteSpecs[i];
      const id = noteId(i + 1);
      await client.query(
        `INSERT INTO notes (id, owner_id, folder_id, title, content_json, content_text, version, deleted_at, deleted_by, purge_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 1, $7, $8, $9, now() - ($10 || ' hours')::interval, now() - ($11 || ' hours')::interval)`,
        [
          id,
          ID.owner,
          s.folder,
          s.title,
          JSON.stringify(doc(...s.body)),
          `${s.title}\n${s.text}`,
          s.deleted ? new Date() : null,
          s.deleted ? ID.owner : null,
          s.deleted ? new Date(Date.now() + 30 * 86_400_000) : null,
          String((noteSpecs.length - i) * 6),
          String((noteSpecs.length - i) * 5),
        ],
      );
      if (!s.deleted) {
        if (s.pinned || s.fav) {
          await client.query(
            'INSERT INTO note_user_states (note_id, user_id, is_pinned, is_favorite) VALUES ($1, $2, $3, $4)',
            [id, ID.owner, s.pinned === true, s.fav === true],
          );
        }
        const tagFor = [tagId(1), tagId(2), tagId(3), tagId(4), tagId(5)][i % 5];
        await client.query('INSERT INTO note_tags (note_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, tagFor]);
      }
    }

    // A direct grant on a note (overrides the inherited folder role for that user).
    // Viewer is VIEWER on "Họp & Biên bản"; give viewer direct VIEWER on one note for explicit coverage.
    await client.query(
      'INSERT INTO resource_members (note_id, user_id, role, granted_by) VALUES ($1, $2, $3, $4)',
      [noteId(8), ID.viewer, 'VIEWER', ID.owner],
    );

    // ---------- Calendars & events ----------
    const calendars: Array<{ id: string; owner: string; name: string; tz: string; color: string; isDefault?: boolean }> = [
      { id: ID.calendarWork, owner: ID.owner, name: 'Công việc', tz: 'Asia/Ho_Chi_Minh', color: '#3b82f6', isDefault: true },
      { id: ID.calendarNy, owner: ID.owner, name: 'New York (đối tác)', tz: 'America/New_York', color: '#8b5cf6' },
      { id: ID.calendarEditor, owner: ID.editor, name: 'Cá nhân', tz: 'Asia/Ho_Chi_Minh', color: '#22c55e', isDefault: true },
    ];
    for (const c of calendars) {
      await client.query(
        'INSERT INTO calendars (id, owner_id, name, timezone, color, is_default) VALUES ($1, $2, $3, $4, $5, $6)',
        [c.id, c.owner, c.name, c.tz, c.color, c.isDefault === true],
      );
    }
    await client.query(
      'INSERT INTO resource_members (calendar_id, user_id, role, granted_by) VALUES ($1, $2, $3, $4)',
      [ID.calendarWork, ID.viewer, 'VIEWER', ID.owner],
    );

    // Single timed event, single all-day event, weekly recurring event (VN) + weekly recurring event (NY, crosses DST).
    await client.query(
      `INSERT INTO events (id, calendar_id, created_by, title, description, location_text, meeting_url, color, is_all_day, start_at, end_at, timezone)
       VALUES ('00000000-0000-4000-8000-000000006001', $1, $2, 'Họp kickoff dự án A', 'Buổi họp khởi động dự án A.', 'Phòng họp tầng 3', 'https://meet.google.com/abc-defg-hij', '#3b82f6', false, '2027-01-05T02:00:00Z', '2027-01-05T03:30:00Z', 'Asia/Ho_Chi_Minh')`,
      [ID.calendarWork, ID.owner],
    );
    await client.query(
      `INSERT INTO events (id, calendar_id, created_by, title, is_all_day, start_date, end_date, timezone)
       VALUES ('00000000-0000-4000-8000-000000006002', $1, $2, 'Nghỉ lễ đầu năm', true, '2027-01-01', '2027-01-02', 'Asia/Ho_Chi_Minh')`,
      [ID.calendarWork, ID.owner],
    );
    await client.query(
      `INSERT INTO events (id, calendar_id, created_by, title, description, is_all_day, start_at, end_at, timezone, rrule, recurrence_dtstart_local, recurrence_tz, color)
       VALUES ('00000000-0000-4000-8000-000000006003', $1, $2, 'Họp tiến độ hằng tuần', 'Họp tiến độ dự án A mỗi thứ Hai.', false, '2027-01-04T02:00:00Z', '2027-01-04T03:00:00Z', 'Asia/Ho_Chi_Minh',
               'FREQ=WEEKLY;BYDAY=MO;COUNT=10', '2027-01-04 09:00:00', 'Asia/Ho_Chi_Minh', '#22c55e')`,
      [ID.calendarWork, ID.owner],
    );
    // Weekly 09:00 New York from 2027-03-01 (EST) for 6 weeks: crosses DST on 2027-03-14 → wall-clock 09:00 must be preserved.
    await client.query(
      `INSERT INTO events (id, calendar_id, created_by, title, description, is_all_day, start_at, end_at, timezone, rrule, recurrence_dtstart_local, recurrence_tz, color)
       VALUES ('00000000-0000-4000-8000-000000006004', $1, $2, 'Standup với đối tác New York', 'Mỗi thứ Hai 09:00 giờ New York.', false, '2027-03-01T14:00:00Z', '2027-03-01T14:30:00Z', 'America/New_York',
               'FREQ=WEEKLY;BYDAY=MO;COUNT=6', '2027-03-01 09:00:00', 'America/New_York', '#8b5cf6')`,
      [ID.calendarNy, ID.owner],
    );

    // ---------- Availability + booking types + bookings covering every status ----------
    for (const dow of [1, 2, 3, 4, 5]) {
      await client.query(
        `INSERT INTO availability_rules (user_id, day_of_week, start_time, end_time, timezone) VALUES
         ($1, $2, '09:00', '12:00', 'Asia/Ho_Chi_Minh'), ($1, $2, '13:30', '17:30', 'Asia/Ho_Chi_Minh')`,
        [ID.owner, dow],
      );
    }
    await client.query(
      `INSERT INTO date_overrides (user_id, date, kind, timezone, reason) VALUES ($1, '2027-01-01', 'UNAVAILABLE', 'Asia/Ho_Chi_Minh', 'Nghỉ lễ')`,
      [ID.owner],
    );
    await client.query(
      `INSERT INTO booking_types (id, owner_id, name, slug, description, duration_minutes, buffer_before_minutes, buffer_after_minutes, min_notice_minutes, max_days_ahead, approval_mode, timezone)
       VALUES ($1, $2, 'Tư vấn 30 phút', 'tu-van-30', 'Buổi trao đổi nhanh 30 phút, xác nhận tự động.', 30, 5, 10, 60, 60, 'AUTO', 'Asia/Ho_Chi_Minh')`,
      [ID.bookingType30, ID.owner],
    );
    await client.query(
      `INSERT INTO booking_types (id, owner_id, name, slug, description, duration_minutes, buffer_before_minutes, buffer_after_minutes, min_notice_minutes, max_days_ahead, approval_mode, timezone)
       VALUES ($1, $2, 'Họp dự án 60 phút', 'hop-du-an-60', 'Họp trao đổi dự án 60 phút, cần chủ nhà duyệt.', 60, 10, 10, 120, 90, 'MANUAL', 'Asia/Ho_Chi_Minh')`,
      [ID.bookingType60, ID.owner],
    );

    const bookings: Array<{
      i: number; type: string; status: string; day: string; start: string; end: string; expires?: Date | null;
      proposedStart?: string | null; proposedEnd?: string | null; proposedBy?: string | null; reason?: string | null;
    }> = [
      { i: 1, type: ID.bookingType30, status: 'PENDING', day: '2027-01-12', start: '2027-01-12T02:00:00Z', end: '2027-01-12T02:30:00Z', expires: new Date('2027-01-11T02:00:00Z') },
      { i: 2, type: ID.bookingType30, status: 'ACCEPTED', day: '2027-01-13', start: '2027-01-13T02:00:00Z', end: '2027-01-13T02:30:00Z' },
      { i: 3, type: ID.bookingType30, status: 'DECLINED', day: '2027-01-14', start: '2027-01-14T02:00:00Z', end: '2027-01-14T02:30:00Z', reason: 'Trùng lịch công tác' },
      { i: 4, type: ID.bookingType60, status: 'PROPOSE_NEW_TIME', day: '2027-01-15', start: '2027-01-15T02:00:00Z', end: '2027-01-15T03:00:00Z', proposedStart: '2027-01-15T07:00:00Z', proposedEnd: '2027-01-15T08:00:00Z', proposedBy: 'HOST', reason: 'Đề xuất lùi sang buổi chiều' },
      { i: 5, type: ID.bookingType30, status: 'CANCELLED', day: '2027-01-18', start: '2027-01-18T02:00:00Z', end: '2027-01-18T02:30:00Z', reason: 'Khách hủy' },
      { i: 6, type: ID.bookingType60, status: 'EXPIRED', day: '2027-01-19', start: '2027-01-19T02:00:00Z', end: '2027-01-19T03:00:00Z' },
    ];
    for (const b of bookings) {
      await client.query(
        `INSERT INTO bookings (id, booking_type_id, host_id, guest_name, guest_email, guest_timezone, start_at, end_at, buffer_before_minutes, buffer_after_minutes,
           status, proposed_start_at, proposed_end_at, proposed_by, status_reason, expires_at, guest_token_hash)
         VALUES ($1, $2, $3, $4, $5, 'Asia/Ho_Chi_Minh', $6, $7,
           (SELECT buffer_before_minutes FROM booking_types WHERE id = $2),
           (SELECT buffer_after_minutes FROM booking_types WHERE id = $2),
           $8::booking_status, $9, $10, $11::actor_side, $12, $13, $14)`,
        [
          bookingId(b.i), b.type, ID.owner, `Khách demo ${b.i}`, `guest${b.i}@example.com`, b.start, b.end, b.status,
          b.proposedStart ?? null, b.proposedEnd ?? null, b.proposedBy ?? null, b.reason ?? null, b.expires ?? null,
          sha256(`demo-guest-token-${b.i}`),
        ],
      );
    }

    // ---------- Share links: 1 per permission (VIEW / COMMENT / EDIT) ----------
    const shareLinks: Array<{ i: number; note: string; permission: 'VIEW' | 'COMMENT' | 'EDIT' }> = [
      { i: 1, note: noteId(1), permission: 'VIEW' },
      { i: 2, note: noteId(2), permission: 'COMMENT' },
      { i: 3, note: noteId(2), permission: 'EDIT' },
    ];
    // Unique active index allows only one active link per resource → use different notes.
    shareLinks[2].note = noteId(4);
    for (const l of shareLinks) {
      const token = `demo-share-${l.permission.toLowerCase()}-${randomBytes(12).toString('hex')}`;
      const enc = encryptToken(token);
      await client.query(
        `INSERT INTO share_links (id, note_id, token_hash, token_ciphertext, token_iv, token_tag, permission, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::share_permission, $8)`,
        [shareLinkId(l.i), l.note, sha256(token), enc.ciphertext, enc.iv, enc.tag, l.permission, ID.owner],
      );
      log(`[seed] public share link (${l.permission}): ${process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000'}/s/${token}`);
    }

    // ---------- Templates (4 system templates) ----------
    const templates: Array<{ i: number; name: string; category: string; desc: string; body: TNode[]; text: string }> = [
      { i: 1, name: 'Biên bản họp', category: 'MEETING_MINUTES', desc: 'Ghi lại nội dung, quyết định và việc cần làm sau cuộc họp.', body: [h(1, 'Biên bản họp'), p('Thời gian: ...'), p('Thành phần tham dự: ...'), h(2, 'Nội dung thảo luận'), ul(['...']), h(2, 'Quyết định'), ul(['...']), h(2, 'Việc cần làm'), tasks([['...', false]])], text: 'Biên bản họp' },
      { i: 2, name: 'Kế hoạch ngày', category: 'DAILY_PLAN', desc: 'Lập kế hoạch cho một ngày làm việc hiệu quả.', body: [h(1, 'Kế hoạch ngày'), h(2, 'Ưu tiên hôm nay'), ol(['...']), h(2, 'Việc cần làm'), tasks([['...', false]]), h(2, 'Ghi chú cuối ngày'), p('...')], text: 'Kế hoạch ngày' },
      { i: 3, name: 'Nhật ký', category: 'JOURNAL', desc: 'Ghi lại suy nghĩ, cảm xúc và bài học trong ngày.', body: [h(1, 'Nhật ký'), p('Hôm nay...'), h(2, 'Điều biết ơn'), ul(['...']), h(2, 'Bài học'), p('...')], text: 'Nhật ký' },
      { i: 4, name: 'Checklist công việc', category: 'TASK_CHECKLIST', desc: 'Danh sách kiểm tra trước khi hoàn tất công việc.', body: [h(1, 'Checklist công việc'), tasks([['Bước 1', false], ['Bước 2', false], ['Bước 3', false], ['Kiểm tra lại', false]])], text: 'Checklist công việc' },
    ];
    for (const t of templates) {
      await client.query(
        `INSERT INTO templates (id, owner_id, name, description, category, content_json, content_text, is_system)
         VALUES ($1, NULL, $2, $3, $4::template_category, $5::jsonb, $6, true)`,
        [templateId(t.i), t.name, t.desc, t.category, JSON.stringify(doc(...t.body)), t.text],
      );
    }

    // ---------- Baseline audit log + in-app notifications for the owner ----------
    await client.query(
      `INSERT INTO audit_logs (actor_id, actor_role, action, resource_type, resource_id, changes, ip_address)
       VALUES ($1, 'SUPER_ADMIN', 'seed.apply', 'system', NULL, $2::jsonb, $3)`,
      [ID.superAdmin, JSON.stringify({ demoUsers: 6, notes: noteSpecs.length, bookings: 6 }), DEMO_IPS],
    );
    await client.query(
      `INSERT INTO notifications (user_id, type, title, body, data) VALUES
       ($1, 'SECURITY_ALERT', 'Chào mừng đến với Cadence', 'Tài khoản demo của bạn đã sẵn sàng.', '{}'::jsonb)`,
      [ID.owner],
    );

    await client.query('COMMIT');
    log('Seed completed.');
    log(`Demo accounts (password "${DEMO_PASSWORD}"): superadmin@cadence.local, admin@cadence.local, owner@cadence.local, editor@cadence.local, commenter@cadence.local, viewer@cadence.local`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  seed(process.env.DATABASE_URL ?? '').catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
}