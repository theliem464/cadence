# Báo cáo Phase 1 — MVP

Ngày kiểm chứng: 2026-12-30 · Phạm vi: **Phase 1 (MVP)** theo `docs/00-thiet-ke.md` (đã được duyệt "OK tất cả", áp dụng mặc định).

> Quy ước trạng thái: **PASS** = đã chạy test thật và thấy đúng · **Chưa kiểm chứng** = có code/tài liệu nhưng chưa chạy được trong môi trường này · **Chưa triển khai (Phase N)** = thuộc phạm vi phase sau theo kế hoạch 3 phase.

## 1. Môi trường kiểm chứng

| Thành phần | Thực tế |
| --- | --- |
| Máy | Windows, thư mục `D:\codex\cadence` (không phải git repo) |
| Node | `v22.24.0` portable tại `.tools/node-v22.24.0-win-x64` (theo Q2 — Node 22 LTS; máy gốc có Node 26) |
| pnpm | `10.34.10` (cài qua npm, khóa `packageManager`) |
| PostgreSQL | `16.10` portable (EDB binaries) trong `.tools/pgsql`, cluster `.tools/pgdata`, cổng 5432 |
| Redis | `5.0.14.1` portable (tporadowski) trong `.tools/redis`, cổng 6379 (BullMQ cảnh báo khuyến nghị ≥ 6.2 nhưng job chạy đúng) |
| Docker Desktop | **Không có trên máy** → đã dùng phương án dự phòng (b) của Q1: công cụ portable. `docker compose up` và Dockerfile **chưa được chạy thật** |
| Mail | JSON transport + Redis list `mail:outbox` (`MAIL_INLINE=true`), không cần SMTP |
| DB dùng cho dev | `cadence_dev` (đã migrate 7 file + seed) · DB test: `cadence_test` (tự reset + migrate + seed trước mỗi lần chạy test) · Redis test DB 1 |

Bật/tắt dịch vụ portable: `powershell -File scripts/dev-services.ps1 -Action start|stop|status`.

## 2. Kết quả tổng hợp (đã chạy thật)

| Hạng mục | Lệnh | Kết quả |
| --- | --- | --- |
| Shared unit tests | `pnpm --filter @cadence/shared test` | **170 / 170 PASS** (1 file) |
| API tests (unit + integration Supertest trên PostgreSQL/Redis thật) | `pnpm --filter @cadence/api test` | **62 / 62 PASS** (6 file: auth 17, folders-notes 14, events 6, admin 7, security 3, unit 15) |
| Web unit tests | `pnpm --filter @cadence/web test` | **43 / 43 PASS** (4 file) |
| Build shared | `pnpm --filter @cadence/shared build` | PASS |
| Build db (+ `prisma generate`) | `pnpm --filter @cadence/db build` | PASS |
| Build api | `pnpm --filter @cadence/api build` | PASS |
| Build worker | `pnpm --filter @cadence/worker build` | PASS |
| Build web (Next.js production) | `pnpm --filter @cadence/web build` | PASS (15 route) |
| Typecheck web | `pnpm --filter @cadence/web typecheck` | PASS (0 lỗi) |
| Tổng test tự động | — | **275 PASS / 0 FAIL** |

**Kiểm chứng thủ công/bổ sung đã chạy:**

- Chạy API đã build (`node apps/api/dist/main.js`) trên `cadence_dev`: `GET /healthz` → 200; `GET /readyz` → 200 `{database:"ok",redis:"ok"}`; `POST /auth/login` với `owner@cadence.local` → 200; `GET /api/v1/openapi.json` trả tài liệu OpenAPI 3.0.
- Chạy API + `next start` (web đã build): `GET http://localhost:3000/login` → 200 kèm CSP/`X-Content-Type-Options`/`X-Frame-Options`/`Referrer-Policy`/`Permissions-Policy`; đăng nhập qua proxy `/api/v1/auth/login` → 200 + cookie `csrf_token`; `GET /api/v1/me` qua proxy → 200 `owner@cadence.local`.
- Worker: `node apps/worker/dist/main.js --once` → `maintenance.once` chạy `purgeTrash` + `purgeAccounts`; tạo note thùng rác có `purge_at` quá hạn → `deletedNotes:1`, note bị xóa khỏi DB. Chạy worker nền + đẩy 1 job vào queue `email` → log `email.sent {jobId:"worker-verify-1"}` (JSON transport, `accepted:0`).
- Sao lưu/khôi phục: `docker/postgres/backup.sh` (nhánh `pg_dump` local) tạo dump từ `cadence_dev`; `restore.sh` khôi phục vào DB rỗng `cadence_restore` → đối chiếu `users=8, notes=20, _migrations=7`; sau đó xóa DB tạm.
- Giao diện web: subagent đã tự chạy kịch bản headless Chrome (CDP) trên API + web thật: luồng chính 65/65 bước và luồng biên 28/28 bước (đăng nhập, ghi chú, editor, autosave "Đã lưu", xung đột 409 giữ bản nháp, mất mạng "Lỗi kết nối", lịch 5 view, sự kiện BUSY_ONLY hiển thị "Bận" không bấm được, cài đặt, admin, dark mode, vi/en, mobile 390px). **Đây là kiểm chứng thủ công, không lưu thành test Playwright** → bộ Playwright vẫn "Chưa kiểm chứng" (Phase 3).

## 3. Đã triển khai gì

### 3.1 Database — `packages/db`

- 7 migration SQL thô (`migrations/0001_extensions` … `0007_system`): **40 bảng**, 26 enum PostgreSQL, đầy đủ bảng tối thiểu của cả 3 phase (auth, RBAC, notes, comments, calendar/booking, thông báo/webhook/audit/settings) + bảng bổ sung `reminder_deliveries` (khóa idempotent cho job nhắc).
- Ràng buộc/index tiêu biểu đã tạo: CHECK toàn diện (thời gian sự kiện cả ngày/theo giờ, lock shape, arc 1-resource cho `resource_members`/`invites`/`share_links`, `(status='PENDING') = (expires_at IS NOT NULL)`…), UNIQUE partial (email pending invite, OWNER tường minh, tên folder `NULLS NOT DISTINCT`, slug, idempotency booking), trigger chống vòng lặp + giới hạn độ sâu 10 + cập nhật depth cây con, trigger `search_vector` (`simple` + `f_unaccent`), GIN (`search_vector`, trigram, events, changes), trigger append-only cho `audit_logs` & `login_logs`, trigger tính `reserved_range` + **EXCLUDE USING gist** chống trùng lịch booking, index `purge_at`.
- Runner migration thô (`src/migrate.ts`, bảng `_migrations`, mỗi file 1 transaction), `src/reset.ts`, seed đầy đủ (`src/seed.ts`): 1 SUPER_ADMIN, 1 ADMIN, 4 USER đủ 4 resource role, folder lồng 3 cấp, 20 note (1 trong thùng rác), 5 tag, 3 calendar, sự kiện đơn/cả ngày/lặp (1 chuỗi `America/New_York` vượt DST 2027-03-14), 2 booking type, 6 booking đủ trạng thái, 3 share link (VIEW/COMMENT/EDIT), 4 template hệ thống, 1 audit + 1 notification. Seed idempotent; production chỉ tạo SUPER_ADMIN từ biến môi trường.
- `prisma/schema.prisma`: model Prisma cho 16 bảng dùng ở Phase 1 (các bảng phase sau thêm model khi dùng; SQL migration là nguồn sự thật).

### 3.2 Shared — `packages/shared`

- `permissions/can.ts`: hàm thuần `can(user, action, resource)` + 21 action; `can.test.ts` 170 test phủ toàn bộ ma trận role × action, quy tắc EDITOR "chỉ xóa mềm item con", calendar/event, note khóa, ADMIN không có quyền tài nguyên, tính bất biến của OWNER.
- `sanitize/tiptap.ts`: whitelist node/mark (đoạn văn, heading 1–6 + `textAlign`, blockquote, bullet/ordered, taskItem checked, codeBlock + language, table + colspan/rowspan/colwidth, image http(s), marks bold/italic/underline/strike/code/highlight/textStyle màu hex/link chỉ http(s)/mailto với rel an toàn), loại node/mark/attr lạ, giới hạn độ sâu 50 / 20.000 node / 2 MB JSON / 500k text, sinh `content_text`.
- Zod schema dùng chung: auth, users/preferences, folders, notes, tags, calendars/events, admin/settings (strict object).
- Hằng số: giới hạn, mặc định hệ thống, danh sách mật khẩu phổ biến, mã lỗi + thông điệp vi/en (`ERROR_MESSAGES`), tiện ích thời gian.

### 3.3 API — `apps/api` (NestJS 11 + Express 5 + Prisma 6, 68 route nghiệp vụ)

| Module | Nội dung |
| --- | --- |
| Common/Infra | `ApiError` + `AllExceptionsFilter` (định dạng `{error:{code,message,details,requestId}}`, message vi/en theo Accept-Language), `ZodBody/ZodQuery/ZodParam`, `OriginCsrfGuard` (Origin/Referer allowlist + CSRF double-submit HMAC gắn session), `JwtAuthGuard` (JWT 15′ + Redis `session:active:{sid}`), `GlobalRoleGuard`, rate limit Redis theo IP/tài khoản, Prisma/Redis/Settings/Audit (redact secrets)/Mail (outbox hoặc BullMQ)/health. |
| Auth | register (Argon2id m=19 MiB,t=2,p=1; chặn mật khẩu phổ biến; tạo preferences + calendar mặc định; gửi email xác thực; auto-login), login (rate limit IP 60/15′ + tài khoản 10/15′, khóa/disabled, login_logs, phát hiện IP/thiết bị mới), refresh (xoay vòng, khóa dòng `FOR UPDATE`, tái sử dụng token đã xoay → thu hồi cả family), logout, verify-email (+resend), forgot (luôn 202, không lộ email tồn tại) / reset (token 1 lần 15′), change password (thu hồi phiên khác), get csrf. |
| Me | GET/PATCH `/me`, GET/PATCH `/me/preferences` (timezone, locale, time/date format, week start, theme, quiet hours, default reminder offsets), sessions (list/xóa 1/xóa tất cả khác), login-logs, DELETE `/me` (reauth, chặn nếu còn tài nguyên chia sẻ → 422 kèm danh sách, ẩn danh hóa + thu hồi phiên). |
| RBAC | `PermissionService`: CTE đệ quy tính quyền folder (owner_field > owner folder kế thừa không ghi đè > grant trực tiếp > grant kế thừa gần nhất), quyền note (folder owner → owner_field → direct note → folder inherited), calendar; `assertAccess` 404/403; cache mở khóa note (Phase 3 dùng). |
| Folders | list (active/trash, cursor), get, create, update, soft delete cả cây (cascade note + purge_at), restore theo batch `purge_at`, permanent delete bottom-up, move-impact (mô phỏng quyền trước/sau: `loses`/`gains`), move (kiểm tra quyền nguồn + đích, vòng lặp, độ sâu cây con, trùng tên). |
| Notes | list (scope all/pinned/favorite/archived/trash, lọc folder/tag, cursor keyset, ẩn title/excerpt note khóa), create (sanitize TipTap, grant OWNER tường minh cho người tạo), get, update (optimistic lock `version`, 409 kèm `currentVersion`), state pin/fav/archive theo user, soft delete/restore/permanent, move-impact/move, PUT tags (chỉ thay tag của chính mình), lưu audit không chứa nội dung. |
| Tags | CRUD theo chủ sở hữu, chặn trùng tên (không phân biệt hoa thường). |
| Calendars | list (sở hữu + được chia sẻ), create, get, update (OWNER: tên/màu/timezone/defaultVisibility), soft delete (ẩn events; chọn calendar mặc định kế tiếp). |
| Events | list theo khoảng `[from,to)` (cap 730 ngày, 1.000 event) áp privacy; create/update/delete event đơn (theo giờ hoặc cả ngày, validate end > start, strict schema); serializer `FULL_DETAILS` / `BUSY_ONLY` (chỉ `{busy,isAllDay,startAt,endAt}`) / `PRIVATE` (null) + ghi đè theo event; event PRIVATE chỉ OWNER. |
| Admin | dashboard (user/note/event/booking/storage/audit 24h), users (list/filter, create + email đặt mật khẩu, get metadata, update, lock/unlock thu hồi phiên ngay, gửi link reset, thu hồi mọi phiên, quota, role chỉ SUPER_ADMIN + advisory lock chống mất SUPER_ADMIN cuối + thu hồi phiên khi đổi role), audit-logs (lọc, cursor, export CSV chống injection, audit cả hành động export), settings (GET/PATCH có audit before/after). |

### 3.4 Worker — `apps/worker`

- `email` Worker (BullMQ, concurrency 5) gửi SMTP bằng nodemailer (hoặc JSON transport nếu chưa cấu hình `MAIL_HOST`), log structured JSON không chứa nội dung.
- `maintenance` Worker + repeatable jobs: `trash-purge` mỗi giờ (xóa note/folder `purge_at <= now`, dọn refresh token/phiên/verification token hết hạn), `account-purge` 02:30 (xóa user `PENDING_DELETION` quá `ACCOUNT_PURGE_DAYS`). Cờ `--once` chạy 1 lần.

### 3.5 Web — `apps/web` (Next.js 15 App Router, React 19, Tailwind 3.4, TanStack Query 5, TipTap 2.27, FullCalendar 6.1)

- Route: `(auth)` login/register/forgot-password/reset-password/verify-email; `(app)` notes, notes/[id], calendar, settings, admin; `not-found`, `error`, `loading`.
- API client cùng origin qua rewrite `/api/*` → `API_INTERNAL_URL`; tự gắn `X-CSRF-Token`; 401 → refresh 1 lần (single-flight) rồi retry, thất bại → về `/login`; xử lý lỗi theo `error.code`/`details`.
- Notes: cây folder (tạo/sửa/xóa/thùng rác), tab scope, lọc tag, tag CRUD, tạo note; editor TipTap toolbar (bold/italic/underline/strike/màu chữ/highlight/căn lề/H1–H6/blockquote/bullet/số/checklist/bảng thêm-xóa hàng cột/code block chọn ngôn ngữ + lowlight/link/undo-redo), autosave debounce 1000ms với trạng thái "Đang lưu…/Đã lưu/Lỗi kết nối" + retry, 409 giữ bản nháp + banner tải bản mới, ghim/yêu thích/lưu trữ, gắn tag, hộp thoại di chuyển hiển thị move-impact, xóa/khôi phục/xóa vĩnh viễn, màn hình note khóa (NOTE_LOCKED).
- Calendar: 5 view (tháng/tuần/ngày/năm/danh sách), tạo/sửa/xóa sự kiện, sự kiện "Bận" không bấm được, quản lý calendar (tạo/sửa/xóa theo quyền).
- Settings: hồ sơ, đổi mật khẩu, tùy chọn hiển thị (áp locale/theme ngay), phiên & thu hồi, lịch sử đăng nhập, xóa tài khoản.
- Admin: tổng quan, người dùng (lọc, tạo, khóa/mở, reset link, thu hồi phiên, quota, đổi role theo quyền), nhật ký (lọc + tải CSV), cấu hình.
- Dark mode (class trên `<html>`, script tĩnh chống nháy), i18n vi/en, responsive (drawer ở mobile), skip-link, nhãn/aria, toast, trạng thái loading/empty/error.
- Bảo mật web: CSP + `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` (đã kiểm tra header thật); không render nội dung người dùng bằng `dangerouslySetInnerHTML` (chỉ 1 script tĩnh khởi tạo theme).

### 3.6 Hạ tầng / tài liệu

`docker-compose.yml` (postgres, redis, minio, mailpit, api, worker, web), `docker/api.Dockerfile`, `docker/worker.Dockerfile`, `docker/web.Dockerfile`, `docker/postgres/backup.sh` + `restore.sh` (đã chạy thử với PostgreSQL local), `.github/workflows/ci.yml`, `.env.example`, `README.md`, `docs/runbook.md`, `scripts/dev-services.ps1`, `tests/e2e/README.md`.

## 4. Bảng PASS/FAIL theo yêu cầu Phase 1

### 4.1 Phân hệ 1 — Đăng nhập, xác thực, bảo mật

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Đăng ký email + mật khẩu ≥ 10 ký tự, chặn mật khẩu phổ biến | PASS | `auth.int.spec.ts` (yếu/phổ biến/lặp ký tự → 400; trùng email → 409 kể cả khác hoa thường) |
| Hash Argon2id m=19 MiB, t=2, p=1 | PASS | `auth.service.ts` + seed dùng đúng tham số; đăng nhập xác thực hash thật |
| Xác thực email bằng token 1 lần trước khi chia sẻ | PASS (một phần) | Endpoint verify/resend + token 1 lần 24h đã test; điều kiện "trước khi dùng tính năng chia sẻ" sẽ enforce khi làm sharing ở Phase 2 |
| Access token 15′, refresh 30 ngày lưu hash, xoay vòng, tái sử dụng → thu hồi cả chuỗi | PASS | Test xoay vòng + reuse → 401 `REFRESH_REUSE_DETECTED`, mọi session family `revoked_at` + access token mới cũng bị 401 |
| Cookie HttpOnly, SameSite=Lax, Secure | PASS (một phần) | HttpOnly/SameSite=Lax/Max-Age kiểm qua `Set-Cookie`; cờ `Secure` bật khi `COOKIE_SECURE=true`/production nhưng **chưa kiểm chứng trên HTTPS thật** |
| CSRF token + kiểm tra Origin cho request thay đổi dữ liệu | PASS | Thiếu/sai Origin → 403 `ORIGIN_NOT_ALLOWED`; thiếu/sai/lệch phiên CSRF → 403 `CSRF_TOKEN_INVALID` |
| Bảng `sessions` đủ trường + đăng xuất hiện tại / thu hồi 1 phiên / tất cả | PASS | Test sessions list (browser/os/IP/isCurrent), thu hồi 1 phiên, thu hồi phiên khác, user khác thu hồi hộ → 404 |
| Khóa user / đổi mật khẩu → phiên mất hiệu lực ngay qua Redis | PASS | Test khóa bởi admin → 401 ngay; đổi mật khẩu → phiên khác 401, phiên hiện tại còn; reset mật khẩu → mọi phiên 401 |
| Quên/đổi mật khẩu: token 1 lần 15′, không lộ email tồn tại | PASS | Forgot email tồn tại & không tồn tại đều 202; token dùng lại → 400; reset thu hồi phiên |
| `login_logs` đủ trường, cảnh báo IP/thiết bị mới | PASS | Test `is_new_device` (đổi UA) & `is_new_ip` (user chỉ từng đăng nhập IP khác) đều trả trong `newLogin` + lưu DB; login_logs append-only (UPDATE/DELETE bị trigger chặn — test ở admin) |
| Rate limit `/login`, `/register`, `/forgot-password` theo IP và tài khoản | PASS | Test login theo tài khoản (lần 11 → 429), register theo IP (lần 11 → 429), forgot theo IP (lần 16 → 429); login còn limit theo IP 60/15′ (cấu hình, chưa test riêng) |
| Hồ sơ: tên hiển thị, timezone, ngôn ngữ, định dạng giờ/ngày, ngày đầu tuần | PASS | PATCH `/me`, `/me/preferences` + validate timezone/quiet hours; mặc định `Asia/Ho_Chi_Minh` |
| Avatar, đổi email/SĐT có xác thực lại, xuất dữ liệu cá nhân | Chưa triển khai (Phase 2/3) | Avatar/dữ liệu gắn storage S3 (Phase 2); đổi email/SĐT, export để Phase 2/3 |
| Xóa tài khoản (bắt buộc chuyển quyền sở hữu tài nguyên chia sẻ trước) | PASS | Test còn folder chia sẻ → 422 `OWNERSHIP_TRANSFER_REQUIRED` kèm `details.resources`; không chia sẻ → 200, phiên thu hồi, không đăng nhập lại được; worker purge sau 30 ngày |
| OTP điện thoại, OAuth Google/GitHub/Microsoft, 2FA TOTP | Chưa triển khai (Phase 2: OAuth, 2FA; Phase 3: OTP) | Schema bảng đã tạo sẵn |

### 4.2 Phân hệ 2 — Phân quyền 2 cấp & Share

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Global roles SUPER_ADMIN / ADMIN / USER | PASS | Seed + admin test: USER → 403 mọi `/admin/*`; ADMIN quản lý user thường; chỉ SUPER_ADMIN cấp/thu hồi role; luôn còn ≥ 1 SUPER_ADMIN (422 `LAST_SUPER_ADMIN`, có advisory lock) |
| ADMIN quản lý user (tạo, khóa/mở, kích hoạt, gửi link reset), quota, cấu hình, audit | PASS | Test tạo user + email đặt mật khẩu + reset + login; lock/unlock; PATCH status; quota (chặn thấp hơn dung lượng đã dùng); settings; audit + CSV |
| ADMIN mặc định không đọc nội dung riêng tư | PASS | Test ADMIN gọi `/notes/:id`, `/folders/:id`, `/events/:id` của owner → 404; `/admin/users/:id` chỉ metadata (không có nội dung note) |
| Resource roles OWNER/EDITOR/COMMENTER/VIEWER — service `can()` duy nhất | PASS | `can.test.ts` 170 test toàn ma trận 21 action × role + ngữ cảnh; API dùng đúng hàm này trong `PermissionService.assertAction` |
| Quy tắc 1: OWNER folder luôn OWNER trên nội dung con, không bị ghi đè | PASS | Test grant VIEWER trực tiếp cho owner trên note con → vẫn `role=OWNER`, `via=folder_owner`, sửa được; EDITOR kế thừa từ folder gốc xuống 3 cấp |
| Quy tắc 2–4: grant trực tiếp note thắng grant folder; không có → từ chối | PASS | Test hạ editor xuống VIEWER trực tiếp trên note → `role=VIEWER, via=direct`, PATCH 403; user không grant → 404 |
| Quy tắc 5: chuyển quyền sở hữu trong 1 transaction | Chưa triển khai (Phase 2 — endpoint `/resources/:type/:id/transfer-ownership`) | `notes.owner_id` + grant OWNER tường minh đã thiết kế sẵn |
| Quy tắc 6: di chuyển cần quyền sửa nguồn + đích, cảnh báo thay đổi người xem | PASS | Test move folder/note: `move-impact` trả `loses`/`gains` đúng; sau move người mất quyền nhận 404, người được thêm quyền nhận 200; đích không có quyền → 404; vòng lặp/độ sâu/trùng tên → 422/409 |
| EDITOR chỉ xóa mềm item con; xóa vĩnh viễn chỉ OWNER | PASS | Test editor xóa mềm note con (kế thừa) 200, xóa folder gốc 403, xóa folder "Cá nhân" 404, restore/permanent 403 |
| Di chuyển folder: chống vòng lặp, độ sâu 10, trùng tên | PASS | Test chuỗi 10 cấp OK, cấp 11 → 422; move cây cao 9 vào cấp 2 → 422; move vào chính nó/con → 422 `INVALID_MOVE`/`FOLDER_CYCLE`; trùng tên (khác hoa thường) → 409; depth cây con cập nhật đúng (trigger) |
| Resource members / invites / share link (token ≥128 bit, hash + mã hóa, mật khẩu, hạn, thu hồi) / public guest | Chưa triển khai (Phase 2) | Bảng + ràng buộc + seed (3 share link mỗi loại quyền) đã sẵn sàng |
| Mục "Được chia sẻ với tôi", nhật ký hoạt động tài nguyên | Chưa triển khai (Phase 2) | Audit log đã ghi thao tác tài nguyên; endpoint Phase 2 |

### 4.3 Phân hệ 3 — Ghi chú (phần Phase 1)

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Soạn thảo rich text: bold, italic, underline, strike, màu chữ, highlight, căn lề, H1–H6, blockquote, bảng thêm/xóa hàng cột, bullet/số, checklist lưu trạng thái, code block chọn ngôn ngữ + syntax highlighting | PASS | Web: kiểm chứng thủ công bằng headless Chrome (65/65, gồm bảng 3×3 thêm/xóa hàng cột, task checked, code block lowlight); căn lề: sau khi subagent phát hiện thiếu whitelist `textAlign`, đã bổ sung vào `sanitizeTiptapDoc` + unit test (API test 62/62) — **chưa chạy lại kịch bản trình duyệt sau khi bổ sung `textAlign`** |
| Lưu TipTap JSON + plain text cho tìm kiếm | PASS | `content_json` (jsonb) + `content_text` sinh từ sanitize; test XSS kiểm tra cả hai |
| Optimistic lock (version), 409 khi ghi đè bản cũ | PASS | API test: version 1 → 2; ghi lại version 1 → 409 `VERSION_CONFLICT` kèm `currentVersion:2`, dữ liệu không đổi; Web: banner 409 giữ bản nháp (kiểm chứng thủ công) |
| Auto-save debounce 800–1500ms + trạng thái "Đang lưu…/Đã lưu/Lỗi kết nối", giữ nháp khi mất mạng | PASS | Web debounce 1000ms; trạng thái + retry + flush khi rời trang + giữ nháp sessionStorage (kiểm chứng thủ công headless Chrome, chưa có test tự động cho phần này) |
| Sanitize XSS nội dung | PASS | API test payload script/iframe/link `javascript:`/image `javascript:`/`onerror`/màu lạ/level 99; unit test 5 nhóm payload; output không còn `script`, `javascript:`, `onerror`, `iframe`, `data:image` |
| Folder lồng nhiều cấp ≤ 10, chống vòng lặp | PASS | Xem 4.2 (trigger DB + service + test) |
| Tag nhiều màu, nhiều-nhiều | PASS | CRUD tag, gắn/gỡ trên note, chặn trùng tên, không gắn tag người khác (400), không sửa/xóa tag người khác (404), xóa tag tự gỡ khỏi note |
| Pin, Favorite, Archive theo từng user; Trash theo tài nguyên (30 ngày, cấu hình được) | PASS | Test scope pinned/favorite/archived/trash; pin/fav/archive theo `note_user_states`; xóa mềm + restore + permanent; đổi `trash_retention_days=7` → `purgeAt` đúng 7 ngày; worker xóa note quá hạn (đã chạy thật) |
| Import/export Markdown, Version History | Chưa triển khai (Phase 2) | Bảng `note_versions` đã tạo; cột `content_markdown` có sẵn |
| Đính kèm file/ảnh (S3 signed URL, magic bytes, quota) + link preview SSRF | Chưa triển khai (Phase 2/3) | Bảng `attachments`, cấu hình quota/allowlist đã tạo; trình soạn thảo đã hỗ trợ node ảnh https |
| Note Lock (PIN/mật khẩu phụ, mở khóa 10′) | Chưa triển khai (Phase 3) | Cột DB + khóa Redis + nhánh `can()` cho note khóa đã có & được unit test (ma trận), API lock/unlock chưa làm |
| Templates (4 mẫu hệ thống + template cá nhân) | Chưa triển khai (Phase 3) | Bảng + 4 template seed sẵn sàng |
| Tìm kiếm `tsvector simple + unaccent + pg_trgm`, lọc, cursor | Chưa triển khai (Phase 3) | Trigger `search_vector` + GIN trigram đã tạo; UI mới có lọc theo folder/tag/scope |

### 4.4 Phân hệ 4 — Lịch (phần Phase 1)

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Day/Week/Month/Year/Agenda, responsive | PASS (kiểm chứng thủ công) | FullCalendar 5 view, vi/en; headless Chrome xác nhận chuyển view; chưa có test tự động UI |
| Kéo thả & đổi độ dài sự kiện | Chưa triển khai (Phase 2) | Phase 1 dùng modal tạo/sửa |
| Trường sự kiện: tiêu đề, mô tả, địa điểm (text/link), link họp, màu; all-day hoặc theo giờ; `end > start` | PASS | API test tạo/sửa cả 2 dạng, chuyển dạng, validate 400/422 `END_BEFORE_START`/`INVALID_RANGE`, strict schema từ chối field lẫn/rrule; URL chỉ http(s) |
| Lặp RRULE, ngoại lệ, sửa/xóa 1 lần / các lần sau / toàn chuỗi | Chưa triển khai (Phase 2) | Bảng `event_exceptions`, cột rrule/dtstart local/tz/series_id + seed chuỗi lặp (kể cả chuỗi New York vượt DST) đã sẵn sàng; API Phase 1 trả master như 1 sự kiện, có cờ `isRecurring` |
| Liên kết 2 chiều note–event không tự cấp quyền | Chưa triển khai (Phase 2/3) | Bảng `note_event_links` đã tạo |
| Attendees + RSVP | Chưa triển khai (Phase 2) | Bảng `event_attendees` đã tạo |
| Quyền riêng tư lịch FULL_DETAILS / BUSY_ONLY / PRIVATE + ghi đè theo event; server loại bỏ chi tiết | PASS | Test tích hợp: list/get chỉ còn `{busy,isAllDay,startAt,endAt}` (không id/tiêu đề/mô tả/địa điểm/calendar/creator), JSON không chứa chuỗi bí mật; PRIVATE → 404/không có trong list; override FULL/BUSY hoạt động đúng cả 2 chiều; OWNER luôn thấy đủ; unit test `serializeEventForAccess` 5 test |
| Booking (availability, booking type, slot, exclusion constraint, Idempotency-Key, workflow, public link) | Chưa triển khai (Phase 2) | Toàn bộ bảng + EXCLUDE gist + trigger `reserved_range` + seed 2 booking type/6 booking đủ trạng thái đã tạo & migrate; API/UI Phase 2 |

### 4.5 Phân hệ 7 — Quản trị (phần Phase 1)

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Dashboard: số user (mới/hoạt động/bị khóa), số note/event/booking, dung lượng đã dùng, job lỗi | PASS (một phần) | Test dashboard trả đúng cấu trúc & số liệu (bookings=6 từ seed); **"job lỗi" chưa có** (Phase 2/3 khi nối queue) |
| Quản lý user: tìm kiếm, lọc, khóa/mở, thu hồi phiên, đặt quota | PASS | Test lọc q/role/status, khóa/mở, thu hồi phiên, quota, reset link, tạo user; UI admin 4 tab (kiểm chứng thủ công) |
| Quota mặc định 1 GB/user, 25 MB/file, chỉnh theo user | PASS | `system_settings` defaults; test đặt quota riêng; phần file 25 MB dùng ở Phase 2 |
| Cấu hình: đăng ký tự do, public link, ngày giữ thùng rác, loại file | PASS (một phần) | Test đăng ký tự do bật/tắt + ngày giữ thùng rác; các khóa public link/loại file đã lưu & trả về, tính năng dùng chúng thuộc Phase 2 |
| Audit log append-only, lọc, xuất CSV chống injection | PASS | Test UPDATE/DELETE/TRUNCATE bị DB chặn; lọc theo action; CSV header/Content-Disposition + audit export; `csvCell` unit test 2 nhóm cho `= + - @ tab CR`, quote RFC4180; audit ẩn mật khẩu/token (test password_change) |

### 4.6 Phân hệ 8–11 & Phase gate

| Yêu cầu | Trạng thái | Bằng chứng / ghi chú |
| --- | --- | --- |
| Schema tối thiểu 40 bảng, UUID PK, timestamps, FK/unique/check/index/GIN | PASS | 40 bảng + 26 enum migrate thành công trên `cadence_dev` & `cadence_test`; các ràng buộc được test gián tiếp qua hành vi (depth/cycle/unique/append-only/quote…) |
| Ràng buộc booking (exclusion constraint, idempotency) hoạt động đúng | Chưa kiểm chứng | Đã tạo & migrate không lỗi; sẽ test bằng 20 request cùng slot ở Phase 2 |
| API prefix `/api/v1`, OpenAPI sinh tự động | PASS | `GET /api/v1/openapi.json` trả OpenAPI 3.0 (đã gọi thật); Swagger UI `/api/docs` |
| Lỗi chuẩn `{error:{code,message,details,requestId}}` | PASS | `expectError` kiểm tra code + requestId ở mọi test; header `X-Request-Id` trùng body (test security) |
| Test bắt buộc: User A gọi mọi endpoint với ID của User B → bị từ chối | PASS | `security.int.spec.ts`: 30+ lời gọi folder/note/tag/calendar/event/list/filter của B vào ID của A → 404 (hoặc list rỗng), response không chứa dữ liệu bí mật của A; A vẫn nguyên vẹn; khách chưa đăng nhập → 401; ADMIN cũng 404 với note của A |
| Test bắt buộc: Refresh token cũ dùng lại → thu hồi cả chuỗi | PASS | 2 test trong `auth.int.spec.ts` |
| Test bắt buộc: BUSY_ONLY không chứa nội dung ẩn | PASS | Test tích hợp + unit |
| Test bắt buộc: note đã khóa không lộ nội dung | PASS (unit) / Chưa triển khai API (Phase 3) | Ma trận `can()` chặn view/edit/version/export/comment/download khi khóa; endpoint lock/unlock + tích hợp API ở Phase 3 |
| Test bắt buộc: chuỗi lặp qua DST `America/New_York` đúng giờ địa phương | Chưa kiểm chứng (Phase 2) | Seed đã có chuỗi lặp `America/New_York` 09:00 bắt đầu 2027-03-01 vượt 2027-03-14; engine expand ở Phase 2 |
| Test bắt buộc: XSS bị vô hiệu hóa | PASS | API test + unit test sanitizer (gồm cả text chứa thẻ HTML được giữ dưới dạng text thuần, không render) |
| Test bắt buộc: link hết hạn/đã thu hồi không truy cập được | Chưa kiểm chứng (Phase 2 — share link) | — |
| Test bắt buộc: 20 request đặt cùng 1 slot → đúng 1 thành công, 19 nhận 409 | Chưa kiểm chứng (Phase 2 — booking) | — |
| Phase gate: "Đăng ký đến tạo note/event chạy trọn vẹn" | PASS | Integration test (đăng ký → login → tạo folder/note/version → calendar/event); UI kiểm chứng thủ công qua headless Chrome (65/65 bước); smoke qua proxy web thật |
| Phase gate: test IDOR và ma trận quyền PASS | PASS | IDOR 3 test (security) + ma trận 170 test + kế thừa quyền tích hợp |
| Hiệu năng: API đọc p95 < 300ms với 10.000 note/user | Chưa kiểm chứng | Chưa có bộ load test/seed 10k note; notes list dùng 1 câu SQL keyset + 2 truy vấn phụ (folder map, direct roles) |
| Không có N+1 | Chưa kiểm chứng bằng đo đạc | List notes/folders/users/audit dùng truy vấn gộp; `computeMoveImpact` lặp theo số user liên quan (bounded) — cần đo khi có dữ liệu lớn |
| Phân trang mọi danh sách | PASS | Cursor cho notes/folders/tags/users/audit/sessions/login-logs (test notes 2 trang + cursor rác → 400); events giới hạn theo khoảng 730 ngày/1.000 item |
| CSP, security headers, CORS allowlist, không log secrets | PASS | API: test header CSP/nosniff/referrer + Origin lạ 403; Web: header thật qua `next start`; CORS callback không ném 500; audit redact secrets (unit + integration) |
| UI responsive từ 360px, dark mode, vi/en, bàn phím (WCAG 2.1 AA), loading/empty/error | PASS (một phần) | Responsive 390px + dark + vi/en + skip-link/nhãn aria: kiểm chứng thủ công headless Chrome; **chưa audit WCAG 2.1 AA đầy đủ, chưa test ở đúng 360px bằng công cụ** |
| Structured log, health check | PASS | API log lỗi qua Nest Logger (không body/token); worker log JSON 1 dòng; `/healthz`, `/readyz` test + chạy thật |
| Backup & hướng dẫn khôi phục DB | PASS | `backup.sh` + `restore.sh` chạy thật với PostgreSQL local (dump → restore DB rỗng → đối chiếu số dòng); runbook mục 5 |
| `docker compose up` chạy được | Chưa kiểm chứng | Máy không có Docker; Dockerfile/compose đã viết nhưng chưa build/chạy thử |
| GitHub Actions CI | Chưa kiểm chứng | Workflow đã viết, chưa push/chạy trên GitHub |

## 5. Quyết định & khác biệt so với thiết kế (đã chốt trong quá trình làm)

1. **Môi trường**: không có Docker Desktop → dùng Node 22 + PostgreSQL 16 + Redis portable (phương án dự phòng (b) của Q1). Cần anh/chị xác nhận chấp nhận, hoặc cài Docker Desktop để tôi chạy thử `docker compose up` trước khi sang Phase 2.
2. **Redis 5.0.14.1** (bản Windows portable cuối cùng): BullMQ in cảnh báo khuyến nghị ≥ 6.2 nhưng job email/maintenance chạy đúng; Docker Compose dùng Redis 7.
3. **Schema tạo trước cho cả 3 phase** (40 bảng) để tránh sửa migration về sau; Prisma model chỉ khai báo bảng dùng ở Phase 1 (16 model), các bảng khác thêm model khi dùng.
4. **Phân cấp quản trị**: ADMIN chỉ quản lý tài khoản `USER`; không khóa/sửa/đặt lại mật khẩu/đổi role của `ADMIN`/`SUPER_ADMIN` (kể cả chính mình) → 403. Chỉ SUPER_ADMIN quản lý `ADMIN`/`SUPER_ADMIN`; `LAST_SUPER_ADMIN` được bảo vệ bằng khóa transaction. (Giả định bổ sung — cần xác nhận nếu muốn ADMIN quản lý lẫn nhau.)
5. **Đăng ký tự động đăng nhập** (set cookie ngay sau register) nhưng email vẫn phải xác thực trước khi dùng tính năng chia sẻ (Phase 2).
6. **Đăng xuất/đổi mật khẩu & refresh token**: token đã bị thu hồi (revoked_at, không phải đã xoay vòng) trả `REFRESH_TOKEN_INVALID`; chỉ token **đã dùng để xoay vòng** (used_at) bị dùng lại mới kích hoạt thu hồi cả family (`REFRESH_REUSE_DETECTED`).
7. **Thu hồi phiên hiện tại**: người dùng được phép tự thu hồi phiên đang dùng qua `DELETE /me/sessions/:id` (sẽ bị đăng xuất ngay).
8. **Xóa tài khoản**: ẩn danh hóa + `PENDING_DELETION` ngay, thu hồi phiên; worker `account-purge` xóa vĩnh viễn sau `ACCOUNT_PURGE_DAYS` (30 ngày). "Chuyển quyền sở hữu trước" kiểm tra qua resource_members/share_links/invites active trên folder/note/calendar sở hữu.
9. **Xóa mềm folder cascade** đặt cùng `purge_at` cho cả batch để restore đúng phạm vi; thư mục/note đã xóa riêng lẻ trước đó không bị khôi phục kèm.
10. **Rate limit Phase 1**: register 10/giờ/IP; login 60/15′/IP + 10/15′/tài khoản (reset khi thành công); forgot 15/giờ/IP + 5/giờ/email; reset 30/giờ/IP + 10/giờ/token; verify-email 30/15′/IP; đổi mật khẩu 10/15′/user.
11. **`textAlign`** được bổ sung vào whitelist sanitize (giữ left/center/right/justify trên paragraph/heading) sau khi web hoàn thành; có unit test nhưng chưa chạy lại kịch bản trình duyệt.
12. **Web CSP** dùng `script-src 'self' 'unsafe-inline'` (Next.js hydrate bằng inline script + 1 script tĩnh khởi tạo theme, không chứa dữ liệu người dùng); `img-src` cho phép `https:` để hiển thị ảnh trong ghi chú.
13. **Sự kiện lặp trong Phase 1**: API trả master như một sự kiện đơn (cờ `isRecurring: true`), chưa mở rộng chuỗi; UI hiển thị nhãn "Lặp (sắp có)".
14. **Kiểm chứng UI**: các kịch bản headless Chrome do subagent chạy là kiểm chứng thủ công, không nằm trong repo; bộ test UI tự động duy nhất hiện có là 43 unit test (helper) + build production.
15. **Redis test**: dùng DB 1 (`TEST_REDIS_URL=redis://localhost:6379/1`), DB test được reset + seed tự động trong `test/global-setup.ts`.

## 6. Việc chưa làm của Phase 1 (đã ghi rõ ở bảng trên)

- Docker `compose up --build`, CI trên GitHub, Playwright E2E, load test p95, audit WCAG 2.1 AA, HTTPS/Secure cookie thật.
- Các tính năng thuộc phase sau (không nằm trong phạm vi Phase 1): OAuth, 2FA, OTP, quản lý phiên? (không — đã có), sharing/invite/share link/guest, transfer ownership, comments/mentions, version history, markdown import/export, attachments/avatar/export dữ liệu, đổi email/SĐT, recurring + exceptions, attendees/RSVP, booking, notifications, note lock, templates, search nâng cao, realtime, admin jobs/dashboard nâng cao.

## 7. Đề xuất bước tiếp theo (Phase 2 — Collaboration)

1. **Sharing & RBAC mở rộng**: members, invites (7 ngày, chỉ kích hoạt khi email xác thực khớp), transfer-ownership, share links (VIEW/COMMENT/EDIT, mật khẩu Argon2id, hạn, thu hồi, reveal token mã hóa, rate limit mật khẩu link, cờ tắt toàn hệ thống), guest session + bình luận guest, trang `/s/:token` (noindex, Referrer-Policy no-referrer), `/me/shared-with-me`, nhật ký hoạt động tài nguyên.
2. **OAuth (Google/GitHub/Microsoft, state + PKCE, auto-link theo email đã xác thực) & 2FA TOTP** (secret mã hóa AES-256-GCM, 10 recovery codes, reauth khi tắt, áp cho mọi phương thức đăng nhập, rate limit `/2fa`).
3. **Comments + mentions** (anchor vùng chọn, thread 1 cấp, resolve, hide/unhide, mention chỉ người có quyền, thông báo).
4. **Version history** (auto ≤ 1 bản/10 phút, snapshot thủ công, diff, rollback tạo version mới; ẩn khi note khóa).
5. **Recurring events**: engine RRULE (dtstart local + IANA tz, expand theo khoảng, DST `America/New_York`), exceptions, sửa/xóa single/following/all, RSVP/attendees, note–event links không tự cấp quyền; kéo-thả/đổi độ dài trên FullCalendar.
6. **Booking**: availability rules/date overrides, booking types, public booking link + slots theo timezone người đặt, exclusion constraint + advisory lock host, Idempotency-Key, test 20 request cùng slot (1 thành công – 19 nhận 409), workflow PENDING/ACCEPTED/DECLINED/PROPOSE_NEW_TIME/CANCELLED/EXPIRED + hết hạn giữ slot, email link hủy/đổi giờ.
7. **Thông báo in-app + email**: inbox, badge, đọc 1/tất cả, preferences theo type×channel, giờ yên tĩnh, thông báo bảo mật luôn gửi; job nhắc idempotent; worker: invite-expire, booking-expire, reminder.
8. **Storage (S3/MinIO signed URL)** cho attachments/avatar + quota + magic bytes + SSRF guard (link preview/webhook dùng chung).

**Trạng thái: Phase 1 đạt điều kiện hoàn thành theo các test đã chạy; đang dừng chờ anh/chị xác nhận để bắt đầu Phase 2** (và xác nhận các mục "Chưa kiểm chứng" ở mục 6 — đặc biệt Docker Compose/CI).