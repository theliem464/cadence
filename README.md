# Cadence — Nền tảng Ghi chú & Đặt lịch (Auth + RBAC)

**Web chính thức:** [cadence-vn.vercel.app](https://cadence-vn.vercel.app)

Monorepo TypeScript: Next.js (web) · NestJS (API) · BullMQ worker · PostgreSQL 16 · Redis 7 · Prisma + SQL migration thô.
Thiết kế chi tiết (ERD, schema, API, giả định): [`docs/00-thiet-ke.md`](docs/00-thiet-ke.md).
Báo cáo Phase 1 (PASS/FAIL): [`docs/phase-1-bao-cao.md`](docs/phase-1-bao-cao.md). Vận hành: [`docs/runbook.md`](docs/runbook.md).

## Cấu trúc

```text
apps/
  api/      NestJS API (/api/v1) + OpenAPI
  web/      Next.js App Router (Tailwind, TanStack Query, TipTap, FullCalendar)
  worker/   BullMQ: gửi email + bảo trì (dọn thùng rác, token hết hạn, tài khoản chờ xóa)
packages/
  shared/   Zod schema, hằng số lỗi, hàm phân quyền thuần `can()` (dùng chung FE/BE), sanitize TipTap
  db/       Prisma schema, SQL migrations thô, seed
docker/     Dockerfile cho api/worker/web, script backup/restore PostgreSQL
tests/e2e/  Playwright (Phase 3)
docs/       Thiết kế, runbook, báo cáo từng phase
```

## Chạy nhanh bằng Docker Compose

Yêu cầu: Docker + Docker Compose. (Lần đầu build image sẽ cài dependencies trong container.)

```bash
cp .env.example .env          # đổi JWT_ACCESS_SECRET / ENCRYPTION_KEY / OTP_PEPPER khi dùng thật
docker compose up --build -d  # postgres, redis, minio, mailpit, api, worker, web
# API tự chạy migration khi khởi động. Nạp dữ liệu mẫu (chỉ dev):
docker compose exec api node packages/db/dist/seed.js
```

- Web: <http://localhost:3000> · API: <http://localhost:4000/api/v1> · OpenAPI UI: <http://localhost:4000/api/docs> · JSON: `/api/v1/openapi.json`
- Health: `/healthz` (liveness), `/readyz` (DB + Redis) · Mail dev (Mailpit): <http://localhost:8025> · MinIO console: <http://localhost:9001>
- Tài khoản demo (chỉ tạo khi `NODE_ENV=development`/`test` hoặc `ALLOW_DEMO_SEED=true`), mật khẩu `CadenceDemo!2026`:
  `superadmin@cadence.local`, `admin@cadence.local`, `owner@cadence.local` (OWNER), `editor@cadence.local` (EDITOR trên folder "Công việc"), `commenter@cadence.local` (COMMENTER trên "Dự án A"), `viewer@cadence.local` (VIEWER trên "Họp & Biên bản").
- Seed còn tạo: folder lồng 3 cấp, 20 note (1 note trong thùng rác), tag, 2 calendar + sự kiện đơn/cả ngày/lặp (có chuỗi lặp `America/New_York` vượt mốc DST 2027-03-14), 2 booking type, 6 booking đủ trạng thái, 3 share link (VIEW/COMMENT/EDIT — token in ra console khi seed), 4 template hệ thống.

## Phát triển không dùng Docker (Windows/Linux/macOS)

Yêu cầu: Node 22 LTS, pnpm 10, PostgreSQL 16 (có `citext`, `pg_trgm`, `unaccent`, `btree_gist` — đều là extension có sẵn), Redis 5+.

```bash
pnpm install
cp .env.example .env             # sửa DATABASE_URL/REDIS_URL trỏ tới Postgres/Redis local
pnpm --filter @cadence/shared build && pnpm --filter @cadence/db build
pnpm db:migrate                  # chạy SQL migration thô (idempotent)
pnpm db:seed                     # dữ liệu mẫu (dev)
pnpm build                       # shared + db + api + worker + web
pnpm dev:api                     # :4000
pnpm dev:web                     # :3000 (proxy /api → API_INTERNAL_URL, mặc định http://localhost:4000)
pnpm dev:worker                  # email + bảo trì định kỳ
```

Máy Windows không có Docker/Postgres/Redis: repo này đã được kiểm chứng bằng bộ công cụ portable đặt trong `.tools/` (không commit):
`powershell -File scripts/dev-services.ps1 -Action start` (PostgreSQL 16 + Redis), Node 22 tại `.tools/node-v22.24.0-win-x64`. Xem chi tiết trong `docs/phase-1-bao-cao.md`.

## Kiểm thử

```bash
# Toàn bộ (cần PostgreSQL test DB + Redis; xem TEST_DATABASE_URL / TEST_REDIS_URL)
pnpm --filter @cadence/shared test   # 170 unit test: ma trận quyền can(), sanitize, schema
pnpm --filter @cadence/api test      # unit + integration (Supertest trên PostgreSQL + Redis thật)
pnpm --filter @cadence/web test      # unit test helper phía web
pnpm build                           # typecheck + build tất cả
```

Bộ test API tự reset schema DB `cadence_test`, chạy toàn bộ migration thô, seed dữ liệu và xoá Redis DB 1 (`TEST_REDIS_URL=redis://localhost:6379/1`). Không dùng mock DB/Redis.

## Bảo mật & vận hành (tóm tắt)

- Access JWT 15 phút (cookie HttpOnly/Secure/SameSite=Lax) + refresh token 30 ngày lưu hash, xoay vòng mỗi lần dùng; tái sử dụng token cũ → thu hồi cả chuỗi phiên. Phiên được kiểm tra qua Redis (`session:active:{sid}`) nên khóa user / đổi mật khẩu / thu hồi phiên có hiệu lực ngay.
- CSRF: cookie `csrf_token` + header `X-CSRF-Token` (HMAC gắn session) và kiểm tra `Origin`/`Referer` cho mọi request thay đổi dữ liệu.
- RBAC 2 cấp: global role (`SUPER_ADMIN`/`ADMIN`/`USER`, ADMIN không đọc nội dung riêng tư) và resource role (`OWNER`/`EDITOR`/`COMMENTER`/`VIEWER`) với kế thừa folder; không có quyền xem → `404`, thiếu quyền hành động → `403`.
- Argon2id (m=19 MiB, t=2, p=1), rate limit Redis theo IP + tài khoản, audit log append-only (trigger DB), CSV export chống formula injection, sanitize TipTap JSON whitelist.
- Lỗi chuẩn: `{ "error": { "code", "message", "details", "requestId" } }`; `requestId` trả kèm header `X-Request-Id`.

## Trạng thái phase

| Phase | Trạng thái |
| --- | --- |
| 1. MVP | Hoàn thành & kiểm chứng — xem [`docs/phase-1-bao-cao.md`](docs/phase-1-bao-cao.md) |
| 2. Collaboration | Hoàn thành & kiểm chứng — xem [`docs/phase-2-bao-cao.md`](docs/phase-2-bao-cao.md) (một số mục UI chưa kiểm chứng tương tác trình duyệt, ghi rõ trong báo cáo) |
| 3. Advanced | Hoàn thành phần cốt lõi & bổ sung — xem [`docs/phase-3-bao-cao.md`](docs/phase-3-bao-cao.md) và [`docs/phase-4-bao-cao.md`](docs/phase-4-bao-cao.md) (Storage/attachments, Realtime Yjs/Hocuspocus, Web Push VAPID + service worker, UI admin jobs, share link calendar, kéo-thả/resize lịch, sửa RRULE chuỗi, Share folder). Còn "Chưa kiểm chứng": MinIO/S3 thật, gửi Web Push tới trình duyệt thật, tương tác trình duyệt cho UI mới, Docker/CI/Playwright/WCAG |
