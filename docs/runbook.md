# Runbook vận hành Cadence

## 1. Thành phần & cổng

| Thành phần | Cổng | Ghi chú |
| --- | --- | --- |
| web (Next.js) | 3000 | Proxy `/api/*` → `API_INTERNAL_URL` (mặc định `http://localhost:4000`) |
| api (NestJS) | 4000 | Prefix `/api/v1`; `/healthz`, `/readyz`; OpenAPI `/api/docs`, `/api/v1/openapi.json` (không bật ở production) |
| worker (BullMQ) | — | Queue `email` (gửi SMTP) + `maintenance` (repeat: `trash-purge` mỗi giờ; `account-purge` 02:30 hằng ngày) |
| postgres | 5432 | PostgreSQL 16; migrations thô trong `packages/db/migrations` |
| redis | 6379 | Rate limit, trạng thái phiên (`session:active:*`), cache mở khóa ghi chú, queue |
| minio | 9000/9001 | S3 tương thích (dùng từ Phase 2) |
| mailpit | 1025/8025 | SMTP dev + UI xem email |

## 2. Biến môi trường quan trọng

- `DATABASE_URL`, `REDIS_URL`.
- `JWT_ACCESS_SECRET` (≥ 32 ký tự, đổi khi triển khai thật), `ENCRYPTION_KEY` (32 byte base64 — AES-256-GCM), `OTP_PEPPER` (≥ 16 ký tự).
- `WEB_ORIGIN`, `CORS_ORIGINS` (allowlist), `COOKIE_SECURE=true` + HTTPS ở production, `COOKIE_DOMAIN` nếu cần.
- `MAIL_HOST` rỗng → email ghi ra log/Redis outbox (`mail:outbox`); có `MAIL_HOST` + `MAIL_INLINE=false` → API đẩy job, worker gửi SMTP.
- `ALLOW_DEMO_SEED` chỉ bật ở dev. Production: đặt `SEED_SUPER_ADMIN_EMAIL` / `SEED_SUPER_ADMIN_PASSWORD` khi chạy seed lần đầu.
- `TRUST_PROXY=1` khi API đứng sau reverse proxy tin cậy (để lấy IP client từ `X-Forwarded-For`).

> Xoay vòng secret: đổi `JWT_ACCESS_SECRET` làm mọi access token cũ mất hiệu lực (refresh vẫn dùng được); đổi `ENCRYPTION_KEY` sẽ không giải mã được token share link/TOTP đã mã hóa bằng khóa cũ (Phase 2/3) → cần kế hoạch re-encrypt trước khi xoay.

## 3. Health check & log

- `GET /healthz`: tiến trình sống (200 `{status:"ok"}`).
- `GET /readyz`: kiểm tra DB (`SELECT 1`) và Redis (`PING`); 200 nếu cả hai OK, 503 nếu không.
- API log lỗi 5xx qua Nest Logger (`requestId`, method, path, status, name, message) — **không log body, mật khẩu, token, OTP**. Worker log 1 dòng JSON `{ts, service:"worker", level, msg, ...}`.
- Mọi response có header `X-Request-Id`; lỗi trả kèm `error.requestId` để đối chiếu log.

## 4. Migration & seed

```bash
pnpm db:migrate                       # chạy file SQL mới trong packages/db/migrations (ghi vào bảng _migrations)
pnpm db:reset                         # XÓA schema public rồi chạy lại toàn bộ migration (chỉ dev/test)
pnpm db:seed                          # seed idempotent (bỏ qua nếu owner@cadence.local đã tồn tại)
docker compose exec api node packages/db/dist/seed.js   # seed trong container (API tự chạy migrate khi start)
```

- Thêm migration: tạo file mới `packages/db/migrations/0008_<ten>.sql` (không sửa file đã áp dụng). Mỗi file chạy trong 1 transaction.
- Khi dùng Prisma Client cho bảng mới: thêm model vào `packages/db/prisma/schema.prisma` rồi build lại `@cadence/db` (`prisma generate`).

## 5. Sao lưu & khôi phục PostgreSQL

Script: `docker/postgres/backup.sh`, `docker/postgres/restore.sh`.

```bash
# Sao lưu (Docker Compose) — giữ 14 bản gần nhất trong backups/
sh docker/postgres/backup.sh

# Sao lưu thủ công
docker compose exec -T postgres pg_dump -U cadence -d cadence -Fc > backups/cadence-$(date +%Y%m%d-%H%M%S).dump

# Khôi phục — nên dừng api/worker trước
docker compose stop api worker
sh docker/postgres/restore.sh backups/cadence-YYYYMMDD-HHMMSS.dump
docker compose start api worker
curl -fsS http://localhost:4000/readyz
```

Khôi phục vào môi trường mới: tạo PostgreSQL rỗng → `pg_restore --clean --if-exists --no-owner -U cadence -d cadence backups/<file>.dump` → chạy `node packages/db/dist/migrate.js` (để chắc chắn `_migrations` khớp) → khởi động api/worker.

Redis: chỉ chứa dữ liệu tạm (phiên đang hoạt động, rate limit, queue). Mất Redis → mọi user phải đăng nhập lại (refresh token vẫn hợp lệ trong DB nhưng key `session:active` mất; đăng nhập lại sẽ tạo lại). Không cần backup Redis; bật `--appendonly yes` (mặc định trong compose) để giảm gián đoạn.

## 6. Worker & job nền

- `email`: đẩy từ API khi `MAIL_INLINE=false` và có `MAIL_HOST`; retry 5 lần backoff lũy thừa 5s; `jobId` = `dedupeKey` (chống gửi trùng).
- `maintenance`:
  - `trash-purge` (mỗi giờ): xóa vĩnh viễn note/folder có `purge_at <= now()` (cascade versions, attachments, comments, tags…); dọn refresh token/phiên/verification token hết hạn.
  - `account-purge` (02:30): xóa user `PENDING_DELETION` có `deleted_at` quá `ACCOUNT_PURGE_DAYS` (mặc định 30).
  - `booking-expire` (mỗi phút — Phase 2): booking `PENDING` quá `expires_at` → `EXPIRED`, nhả slot.
  - `invite-expire` (mỗi 10 phút — Phase 2): lời mời `PENDING` quá hạn → `EXPIRED`.
  - `reminder-dispatch` (mỗi phút — Phase 2): materialize `reminder_deliveries` (dedupe_key UNIQUE, nhìn lại 5 phút), kiểm tra lại quyền xem event + occurrence còn đúng giờ, gửi thông báo in-app + đẩy email vào queue `email`; lỗi gửi thử lại tối đa 3 lần rồi `FAILED`.
  - Chạy thủ công 1 lần: `node apps/worker/dist/main.js --once` (in kết quả JSON).
- Job idempotent nhờ `deleteMany` theo điều kiện; lỗi được log `maintenance.failed` / `email.failed` và BullMQ tự retry theo cấu hình.

## 7. Xử lý sự cố thường gặp

| Triệu chứng | Kiểm tra / xử lý |
| --- | --- |
| `/readyz` 503 | `checks.database`/`checks.redis`; kiểm tra container `postgres`/`redis`, `DATABASE_URL`, `REDIS_URL`. |
| API không start: `Migration ... failed` | Chạy `pnpm db:migrate` xem lỗi SQL; migration thất bại đã rollback từng file. |
| User bị khóa/đổi mật khẩu nhưng token cũ vẫn dùng được | Kiểm tra Redis key `session:active:<sid>`; API kiểm tra key này mỗi request. Nếu Redis bị flush, mọi phiên cũ bị từ chối (an toàn). |
| Nghi ngờ lộ refresh token | Thu hồi phiên: admin `POST /admin/users/:id/sessions/revoke-all`, hoặc user tự thu hồi trong Cài đặt; xoay `JWT_ACCESS_SECRET`. Audit log ghi `auth.refresh_reuse_detected`. |
| Đầy đĩa do thùng rác | Kiểm tra `system_settings.trash_retention_days`; worker `trash-purge` chạy mỗi giờ; chạy `--once`. |
| Email không tới | Dev: xem Mailpit `:8025` hoặc Redis list `mail:outbox` khi `MAIL_INLINE=true`; kiểm tra worker log `email.failed`. |
| Rate limit chặn nhầm | Key Redis `rl:<bucket>:<sha256(subject)>`; xóa key hoặc chờ hết cửa sổ (login 15′, register/forgot 60′). |

## 8. CI

`.github/workflows/ci.yml`: dựng PostgreSQL 16 + Redis 7 service → cài pnpm (khóa 10.34.10) → build `@cadence/shared` + `@cadence/db` → chạy test shared, test API (reset schema + migrate + seed tự động), test web → build API/worker/web. Không có bước nào dùng mock DB.

## 9. Phase 3 — tính năng & lưu ý vận hành

- **Note Lock**: khóa là cổng truy cập (không mã hóa E2E nội dung). Mở khóa lưu Redis `note-unlock:{sessionId}:{noteId}` (TTL 10 phút). Đặt/đổi khóa xóa mọi khóa unlock của note; 5 lần sai → khóa 15 phút (`notes.lock_locked_until`). Không có biến môi trường mới.
- **Templates / Search / Export**: dùng bảng `templates` (4 mẫu hệ thống seed sẵn), `notes.search_vector` (trigger `simple` + `f_unaccent`) và `GET /api/v1/notes/:id/export?format=md|json|html`. Không cần cấu hình thêm.
- **OTP điện thoại**: `POST /api/v1/auth/otp/request|verify`. Dev/test dùng `MockOtpProvider` ghi Redis list `otp:outbox` (không ghi log mã đầy đủ); production cần thay adapter gửi SMS thật trong `apps/api/src/modules/auth/otp.service.ts`. Bắt buộc `OTP_PEPPER` ≥ 16 ký tự (đã có trong `.env.example`).
- **Web Push**: `GET/POST /api/v1/me/push-subscriptions`, `DELETE /api/v1/me/push-subscriptions/:id`. Dev/test ghi Redis list `push:outbox` (`MockPushProvider`); chưa có VAPID/service worker thật.
- **Webhook Telegram/Zalo**: `GET/POST/PATCH/DELETE /api/v1/me/webhooks`, `POST /api/v1/me/webhooks/:id/test`. Config mã hóa AES-256-GCM (`ENCRYPTION_KEY`); host đích phải nằm trong `system_settings.webhook_allowed_hosts` (mặc định `api.telegram.org`, `openapi.zalo.me`, `oa.zalo.me`). Dev/test ghi Redis list `webhook:outbox`; production gọi API nhà cung cấp qua HTTPS (timeout 5s).
- **Admin job queue**: `GET /api/v1/admin/jobs` (ADMIN/SUPER_ADMIN) xem counts + 20 job lỗi gần nhất của queue `email`/`maintenance` (không trả payload); `POST /api/v1/admin/jobs/:queue/:jobId/retry` thử lại job đang `failed` (audit `admin.job_retry`). API đọc BullMQ trực tiếp trên Redis — không cần worker chạy để xem hàng đợi, nhưng cần worker để job được xử lý.
- **Lưu trữ tệp (bổ sung Phase 3)**: `STORAGE_DRIVER=local` (dev/test — presigned URL mô phỏng qua `/api/v1/storage/local/{put,get}/:token`, file lưu dưới `STORAGE_LOCAL_DIR`, mặc định `.tools/storage`) hoặc `STORAGE_DRIVER=s3` (MinIO/S3 thật: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`). Worker cũng cần cùng biến `STORAGE_*`/`S3_*` để xóa object + trừ quota khi purge thùng rác/tài khoản. API tệp: `GET/POST /api/v1/notes/:id/attachments*`, `GET /api/v1/attachments/:id/download`, `DELETE /api/v1/attachments/:id`, `GET /api/v1/public/s/:token/attachments/:attachmentId/download`; avatar: `GET/POST/DELETE /api/v1/me/avatar*`; link preview: `POST /api/v1/link-preview`.
- **Realtime (Hocuspocus)**: WebSocket tại `/collab` trên cùng cổng API (`ws://localhost:4000/collab`; production đặt `COLLAB_PUBLIC_URL=wss://<host>/collab` và reverse proxy nâng cấp WebSocket cho `/collab`). Ticket: `POST /api/v1/notes/:id/collab-token` (JWT 120s). Thu hồi quyền/khóa/xóa note tự động publish Redis kênh `collab:revoke` — mọi instance API đều subscribe nên không cần sticky session. Trạng thái Yjs lưu bảng `note_collab_docs` (migration `0009_collab_docs.sql`).
- **Web Push thật**: đặt `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (sinh bằng `node -e "console.log(require('web-push').generateVAPIDKeys())"`); để trống hoặc `PUSH_PROVIDER=mock` để dùng outbox. Service worker ở `apps/web/public/sw.js` (phục vụ tại `/sw.js`); client đăng ký qua `navigator.serviceWorker` + `PushManager` với khóa từ `GET /api/v1/me/push-subscriptions/vapid-public-key`.
- **Share link calendar**: `POST /api/v1/resources/calendars/:id/share-links` chỉ nhận `permission: "VIEW"`; khách xem qua `GET /api/v1/public/s/:token/calendar?from=&to=`. Link hết hạn được tự thu hồi khi tạo link mới.
- **Docker Compose**: service `minio` + `minio-init` (tạo bucket `cadence`) đã thêm; api/worker đặt sẵn `STORAGE_DRIVER=s3`. **Chưa chạy thử** trong môi trường không có Docker.
- Kiểm chứng chi tiết và các mục chưa triển khai/chưa kiểm chứng: xem `docs/phase-3-bao-cao.md` và `docs/phase-4-bao-cao.md`.

## 10. Supabase — project `cadence` (region `ap-southeast-1`)

- Project ref: `kdmtposevnroeuhyvefh` · URL: `https://kdmtposevnroeuhyvefh.supabase.co` · DB host: `db.kdmtposevnroeuhyvefh.supabase.co` (Postgres 17). Mật khẩu DB **không lưu trong repo** — lấy/đặt lại trong Supabase Dashboard → Project Settings → Database.
- Đã áp dụng migration `0001`–`0009` (41 bảng, 26 enum, functions/triggers, `system_settings`, 4 template hệ thống). **Không chạy `pnpm db:migrate` lại** trên Supabase (schema đã có; runner local dùng bảng `_migrations` riêng, sẽ báo bảng đã tồn tại). Không seed tài khoản demo trên cloud (tránh mật khẩu demo công khai) — đăng ký tài khoản thật qua `/register` rồi nâng role bằng SQL nếu cần.
- Kết nối từ app (đặt trong `.env` local/CI, không commit):
  - Direct (IPv6): `DATABASE_URL="postgresql://postgres:<DB_PASSWORD>@db.kdmtposevnroeuhyvefh.supabase.co:5432/postgres?schema=public&sslmode=require"`
  - Pooler session (IPv4, khuyến nghị nếu mạng không có IPv6): `DATABASE_URL="postgresql://postgres.kdmtposevnroeuhyvefh:<DB_PASSWORD>@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?schema=public&sslmode=require"`
- **Chặn truy cập công khai**: RLS bật trên **41/41 bảng** (không có policy → từ chối mặc định cho mọi role không phải owner); đã `REVOKE ALL` trên bảng/sequence/function/schema `public` (và `graphql_public`) khỏi `anon`, `authenticated`, `PUBLIC`; thu hồi `USAGE` schema `public`; đặt lại default privileges cho role `postgres` để bảng mới không tự cấp quyền cho `anon/authenticated`. Kiểm chứng: gọi PostgREST `/rest/v1/users` và `/rest/v1/notes` bằng anon key lẫn publishable key đều trả `401` (`42501 permission denied for schema public`). Chỉ kết nối Postgres trực tiếp (user `postgres` + mật khẩu DB) hoặc `service_role` key (bí mật, không đưa ra client) mới đọc/ghi được.
- Lưu ý: app hiện dùng storage S3/MinIO hoặc local (`STORAGE_DRIVER`), chưa dùng Supabase Storage; Redis vẫn cần instance riêng (session, rate limit, OAuth state, collab pub/sub).
## 11. Vercel — web (project `cadence`)

- Project: `acamed1/cadence` (ID `prj_kYqFoHsHiDy2I8AmgijWhvB1E8w9`), Root Directory `apps/web`, framework Next.js. Production: https://cadence-vn.vercel.app (domain cũ cadence-nine-eta-62.vercel.app redirect 308 sang domain mới; cadence.vercel.app đã bị project khác chiếm).
- Deploy thủ công từ repo root: `pnpm dlx vercel@latest deploy --prod` (đã có `.vercelignore` chỉ upload phần cần build; build web tự build `@cadence/shared` trước qua script `apps/web`). Chưa nối GitHub integration nên push chưa tự deploy — cài Vercel GitHub App hoặc chạy lệnh trên.
- Biến môi trường runtime đã đặt: `API_INTERNAL_URL=https://cadence-api-7hqt.onrender.com` (production/preview/development) — next.config rewrite `/api/*` tới đó lúc build; đổi URL API thì đặt lại `vercel env add API_INTERNAL_URL production` rồi deploy lại.

## 12. Render — backend API + worker (project `cadence-api`, plan free)

- Web Service: `cadence-api` (`srv-dcqfe9t9el5s738spqlg`) — https://cadence-api-7hqt.onrender.com (region `singapore`, Docker `docker/api-worker.Dockerfile`, plan `free`, health check `/readyz`, auto-deploy từ nhánh `master` repo GitHub).
- Ảnh Docker gộp **API NestJS + worker BullMQ** (launcher `scripts/start-api-worker.mjs`) để nằm trong 1 Web Service free (Render không có background worker free).
- Key Value: `cadence-redis` (`red-dcqfdhvlk1mc73b3g7tg`, plan `free`, 25 MB, in-memory, ipAllowList rỗng — chỉ truy cập qua private network `redis://red-dcqfdhvlk1mc73b3g7tg:6379`).
- Database: Supabase project `cadence` qua pooler IPv4 `aws-1-ap-southeast-1.pooler.supabase.com:5432`, role riêng `cadence_app` (DML + RLS policy `cadence_app_all`; mật khẩu chỉ nằm trong biến môi trường Render).
- Biến môi trường chính trên Render: `NODE_ENV=production`, `API_PORT=10000`, `TRUST_PROXY=1`, `DATABASE_URL`, `REDIS_URL`, `WEB_ORIGIN`/`CORS_ORIGINS`/`PUBLIC_WEB_URL=https://cadence-vn.vercel.app`, `JWT_ACCESS_SECRET`, `ENCRYPTION_KEY`, `OTP_PEPPER`, cặp `VAPID_*`, `MAIL_INLINE=true`, `MAIL_HOST=` (trống), `COOKIE_SECURE=true`.
- **Lưu trữ tệp: Supabase Storage** (thay ổ đĩa tạm của Render): bucket private `cadence` (25 MB/tệp, allowlist MIME như app) dùng endpoint S3-compatible `https://kdmtposevnroeuhyvefh.storage.supabase.co/storage/v1/s3`, region `ap-southeast-1`, path-style. Env Render: `STORAGE_DRIVER=s3`, `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` (endpoint trên), `S3_REGION=ap-southeast-1`, `S3_BUCKET=cadence`, `S3_FORCE_PATH_STYLE=true`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (S3 access key tạo trong Supabase Dashboard → Storage → Settings → S3 Access Keys; chỉ lưu ở Render env, không nằm trong repo). Worker cùng service dùng chung env nên khi purge thùng rác/tài khoản cũng xóa object trên Supabase Storage.
- Kiểm chứng Supabase Storage qua Vercel proxy: presign trả URL `...storage.supabase.co/storage/v1/s3/cadence/...` → PUT 200 → complete xác minh magic bytes/sha256 phía server qua S3 → object xuất hiện trong `storage.objects` (bucket `cadence`) → download đúng bytes (`image/png`, `Content-Disposition: attachment`) → avatar presign/complete/tải ảnh OK → DELETE tệp/avatar xóa object (bucket về 0 object) và trả quota. Bucket private: URL public trả 400, anon/publishable key list bucket chỉ trả `[]`, tải object trực tiếp 404.
- `COLLAB_PUBLIC_URL` tự suy ra `wss://<RENDER_EXTERNAL_HOSTNAME>/collab` (= `wss://cadence-api-7hqt.onrender.com/collab`).
- Free tier: web service **ngủ sau 15 phút** không có traffic (~30–60s đánh thức); Key Value free **mất dữ liệu khi restart** (phiên đăng nhập/rate limit/job queue); tệp/avatar lưu bền trên **Supabase Storage** (không còn mất khi Render restart/redeploy); SMTP bị chặn trên free nên email thật chưa gửi được (outbox/log).
- Kiểm chứng end-to-end qua Vercel proxy: đăng ký → `/me` → tạo/đọc note → presign/PUT/complete/download/xóa tệp → collab-token (`wss://cadence-api-7hqt.onrender.com/collab`) → link-preview chặn SSRF 422; log Render có `worker.started` (queues `email`, `maintenance` + 5 lịch định kỳ); `/readyz` = `{"status":"ready","checks":{"database":"ok","redis":"ok"}}`.
- **Purge tài khoản & log append-only (migration `0010_append_only_anonymization.sql`)**: `forbid_mutation()` vẫn chặn mọi `UPDATE` nội dung, `DELETE`, `TRUNCATE` trên `login_logs`/`audit_logs`, nhưng cho phép `UPDATE` khi **mọi cột thay đổi đều được đưa về NULL** (phục vụ ẩn danh hóa và FK `ON DELETE SET NULL`). Worker `purgeAccounts` ẩn danh hóa `login_logs` (`user_id`, `email_attempted`, `ip_address`, `device_name`, `browser`, `os`) và `audit_logs` (`actor_id`, `target_user_id`, `ip_address`, `user_agent`) về NULL trước khi xóa user; log vẫn được giữ lại (append-only) nhưng không còn PII/user ref. Đã kiểm chứng bằng test `account-purge.int.spec.ts` và test trigger trực tiếp trên Supabase bằng role `cadence_app`.
