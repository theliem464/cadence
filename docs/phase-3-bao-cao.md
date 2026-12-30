# Báo cáo Phase 3 — Advanced

Ngày kiểm chứng: 2026-12-30 · Phạm vi: **Phase 3 (Advanced)** theo `docs/00-thiet-ke.md` và kế hoạch 3 phase.

> Quy ước: **PASS** = đã chạy test thật và thấy đúng · **PASS (một phần)** = phần cốt lõi đã test, phần còn lại ghi rõ · **Chưa kiểm chứng** = có code nhưng chưa chạy được trong môi trường này · **Chưa triển khai** = chưa có code.

## 1. Kết quả tổng hợp (đã chạy thật)

| Hạng mục | Lệnh | Kết quả |
| --- | --- | --- |
| Shared unit tests | `pnpm --filter @cadence/shared test` | **179 / 179 PASS** (2 file: `can.test.ts` 170 + `recurrence.test.ts` 9) |
| API tests (Vitest + Supertest trên PostgreSQL 16 + Redis thật) | `pnpm --filter @cadence/api test` | **138 / 138 PASS** (14 file) — thêm `phase3.int.spec.ts` **10 test** |
| Web unit tests | `pnpm --filter @cadence/web test` | **46 / 46 PASS** (5 file — không thêm unit test mới cho Phase 3) |
| Web typecheck | `pnpm --filter @cadence/web typecheck` | PASS (0 lỗi) |
| Web production build | `pnpm --filter @cadence/web build` | PASS — thêm route `/search`, `/templates` |
| Build shared / api / worker | `pnpm --filter @cadence/<pkg> build` | PASS |
| Migration | không cần migration mới | Các bảng/cột Phase 3 (`templates`, `otp_codes`, `push_subscriptions`, `webhooks`, cột khóa trong `notes`, `search_vector` + trigger, `f_unaccent`, `webhook_allowed_hosts`) đã có sẵn từ migration 0001–0007 và hiện diện trên DB test dựng mới |
| HTTP smoke (API + web đã build, qua proxy `/api`) | `p3-smoke.ps1` | PASS — `/login`, `/search`, `/templates`, `/notes`, `/settings`, `/admin` → 200; `POST /api/v1/auth/otp/request` → 202 `{ok:true}`; `POST /api/v1/auth/otp/verify` mã sai → 400; `GET /api/v1/templates`, `/api/v1/admin/jobs`, `/api/v1/search` không đăng nhập → 401 |

**Chi tiết 14 file test API (138 test):** admin 7 · auth 17 · auth2 15 · booking 9 · comments 6 · events 6 · folders-notes 14 · **phase3 10** · recurrence 13 · reminders 5 · security 3 · sharing 14 · unit 15 · versions 4.

**Chi tiết 10 test `test/phase3.int.spec.ts`:**
1. Note Lock: chỉ OWNER đặt khóa; PIN yếu bị từ chối; khóa → 403 `NOTE_LOCKED` với GET/PATCH/versions/export/comment; list/search ẩn tiêu đề + excerpt và không khớp theo nội dung; stranger vẫn 404; sai 4 lần báo `remaining`, lần 5 khóa 15′ (429); viewer mở khóa đúng chỉ mở cho phiên viewer; owner mở khóa → đọc/sửa/search/export được; đổi khóa làm mất hiệu lực mọi phiên đã mở; gỡ khóa cần OWNER + đang mở khóa.
2. Templates: ≥ 4 mẫu hệ thống seed sẵn; list chỉ preview, detail có `contentJson`; sửa/xóa mẫu hệ thống → 403 `TEMPLATE_READONLY`; tạo mẫu cá nhân với nội dung chứa `javascript:` + `<script>` bị sanitize; mẫu cá nhân chỉ chủ sở hữu thấy (người khác 404); PATCH tên/nội dung; dùng mẫu tạo note (có/không folder, folder không quyền → 404); dùng mẫu hệ thống; chuyển note thành mẫu (OWNER, chia sẻ EDITOR → 403); xóa mẫu.
3. Search: không dấu khớp có dấu (`hop` → "Kế hoạch họp quý"); tìm theo nội dung; lọc folder/tag/author/archived/locked/ngày; folder người khác → 404; khoảng ngày ngược → 422 `INVALID_RANGE`; ký tự `%` không trả tất cả; cursor phân trang `limit=1`; người chưa được chia sẻ → rỗng; chia sẻ folder VIEWER → thấy note trong folder, không thấy note ngoài; note khóa không khớp nội dung + title/excerpt `null` + lọc `locked=true/false`.
4. Export: md (heading/bold/list, tên file bỏ dấu), json (title/version/contentJson), html (escape `<b>`, `&`, `"`, `<title>` escaped), VIEWER có `export_content` xuất được, stranger 404, format lạ → 400 `VALIDATION_ERROR`.
5. OTP: request 202; DB chỉ lưu hash HMAC-SHA256 (không plaintext); cooldown 60s → 429; verify sai → 400 `OTP_INVALID` + tăng `attempts`; verify đúng → tạo user (email null, `hasPassword=false`, `phone_verified_at`), calendar mặc định, session cookie; dùng lại mã cũ → 400; login log method `OTP`; đăng nhập lại cùng số → `isNewUser=false`, cùng user, purpose `LOGIN`.
6. OTP: 5 lần sai → 429 (mã đúng cũng không dùng được); hết hạn → 400; tắt `registration_enabled` → số mới vẫn nhận 202 nhưng không gửi/tạo OTP.
7. OTP + 2FA: user bật TOTP, gắn SĐT đã xác thực → verify OTP trả `{twoFactorRequired, challengeToken, methods}`, chưa có cookie phiên; `/auth/login/2fa` với mã TOTP bước kế tiếp → 200 + phiên.
8. Web Push: đăng ký thiết bị (https), `auth_secret` lưu dạng mã hóa (không plaintext), list không lộ `authSecret`/`p256dh`, endpoint http bị từ chối, người khác không thấy/xóa được (404); bật PUSH + tắt IN_APP/EMAIL cho `NEW_COMMENT` → bình luận của người khác tạo đúng 1 bản ghi `push:outbox` tới thiết bị, không tạo in-app, không gửi email; xóa thiết bị.
9. Webhook: config Telegram sai → 422 `URL_NOT_ALLOWED`; config có `url` tùy ý (SSRF) bị bỏ qua, `targetHost` cố định `api.telegram.org`, token không lộ trong response/DB (mã hóa, `position(token in ciphertext)=0`); người khác 404; `/test` → 200 + `webhook:outbox`; bình luận mới trên note của Alice → webhook nhận đúng 1 tin; PATCH `events` bỏ `NEW_COMMENT` → không gửi nữa; Zalo hợp lệ → `targetHost=openapi.zalo.me`, test OK; xóa.
10. Admin jobs: user thường 403; ADMIN xem `GET /admin/jobs` thấy queue `email`, `maintenance` với counts + `failedJobs`; thêm job thật vào BullMQ (Redis test DB 1), queue lạ/job không tồn tại → 404, job chưa lỗi → 409 `JOB_NOT_FAILED`; Worker thật làm job lỗi → job xuất hiện trong `failedJobs` (không kèm data); retry → 200, job quay lại hàng đợi; audit `admin.job_retry` ghi nhận.

**Mức độ kiểm chứng UI Phase 3:** UI mới được kiểm chứng bằng **typecheck + build production + HTTP smoke (200)**, **chưa kiểm chứng tương tác trình duyệt** (mở form mở khóa/khóa ghi chú, hộp thoại xuất file, trang tìm kiếm, trang mẫu, đăng nhập OTP, form webhook). Các API tương ứng đã được test tích hợp đầy đủ.

## 2. Đã triển khai theo phân hệ

### 2.1 Note Lock (`apps/api/src/modules/notes/note-lock.service.ts`, `note-extras.controller.ts`, `apps/web/.../note-phase3-dialogs.tsx`)

- `POST /notes/:id/lock` (OWNER — `manage_lock`): PIN 4–8 chữ số hoặc mật khẩu ≥ 8 ký tự; từ chối PIN yếu (1234, 000000, dãy liên tiếp/tăng giảm, lặp); hash Argon2id; lưu `is_locked`, `locked_at`, `locked_by`, `lock_pin_hash`/`lock_password_hash`; đặt lại khóa khi đang mở khóa được phép; **xóa toàn bộ khóa `note-unlock:*:{noteId}`** để mọi phiên phải mở khóa lại.
- `POST /notes/:id/unlock`: kiểm tra quyền xem (stranger 404), note phải đang khóa (`NOT_LOCKED`), đếm `lock_failed_attempts` (5 lần → khóa 15 phút, 429 kèm `lockedUntil`), đúng → đặt Redis `note-unlock:{sessionId}:{noteId}` TTL 600s, trả `unlockedUntil`.
- `DELETE /notes/:id/lock`: chỉ OWNER, phải đang mở khóa trong phiên (nếu chưa → 403 `NOTE_LOCKED`), xóa hash + khóa Redis.
- Mọi đường đọc dùng `PermissionService.assertAccess/getAccess` + `LOCK_PROTECTED` (`view`, `edit_content`, `comment`, `view_versions`, `export_content`, `download_attachment`) → note khóa chưa mở khóa trong phiên bị 403 `NOTE_LOCKED` (hoặc bị ẩn tiêu đề/excerpt/không khớp nội dung ở list, search, versions, export, comments, templates, public share link).
- Web: màn hình mở khóa trong trang ghi chú (nhập PIN/mật khẩu → mở khóa → tải lại ghi chú), nút "Khóa" (chọn PIN/mật khẩu), nút "Gỡ khóa" khi đang mở khóa.

### 2.2 Templates (`apps/api/src/modules/templates/*`, `apps/web/.../templates-view.tsx`, trang `/templates`)

- `GET /templates` (cursor, lọc `category`; mẫu hệ thống + mẫu của mình; chỉ trả `preview`), `GET /templates/:id` (kèm `contentJson`), `POST /templates`, `PATCH /templates/:id`, `DELETE /templates/:id` (mẫu hệ thống → 403 `TEMPLATE_READONLY`), `POST /templates/:id/use` (tạo note, kiểm tra quyền `create_child` trên folder đích, folder đã xóa → 409), `POST /notes/:id/convert-to-template` (OWNER; note khóa → 403 `NOTE_LOCKED`; chia sẻ EDITOR → 403).
- Nội dung mẫu qua `sanitizeTiptapDoc` (whitelist như note), audit cho create/update/delete/use/from_note.
- Web: danh sách mẫu (lọc danh mục, badge Hệ thống/Của tôi), xem trước bằng `TiptapViewer`, "Dùng mẫu" → mở note mới, tạo/sửa mẫu (tên, mô tả, danh mục, nội dung văn bản thuần → đoạn TipTap), xóa mẫu; nút "Lưu thành mẫu" trong trang ghi chú (OWNER).

### 2.3 Tìm kiếm nâng cao (`apps/api/src/modules/search/*`, `apps/web/.../search-view.tsx`, trang `/search`)

- `GET /search`: `q` (tsvector `simple` + `f_unaccent` trên `search_vector` [trigger có sẵn] HOẶC `f_unaccent(title) ILIKE` / `f_unaccent(left(content_text, 50000)) ILIKE` — gõ không dấu khớp có dấu), escape `%`/`_`; lọc `folderId` (không có quyền → 404), `tagId`, `authorId`, `createdFrom/To`, `updatedFrom/To` (ngược → 422 `INVALID_RANGE`), `pinned`, `archived`, `locked`; cursor `(updated_at, id)` giảm dần; chỉ trả note user có quyền xem (owner, folder được chia sẻ, member trực tiếp; folder đã xóa mềm bị loại trừ).
- Note đang khóa: nếu chưa mở khóa trong phiên → **không bao giờ khớp theo nội dung** (`n.is_locked = false OR n.id = ANY(unlocked)`), tiêu đề/excerpt trả `null`; nếu đã mở khóa trong phiên (Redis `note-unlock:{sid}:*`) → tìm bình thường.
- Web: form tìm kiếm (từ khóa, thư mục, thẻ, lưu trữ, khóa, ngày tạo), kết quả dạng thẻ có badge khóa/lưu trữ/vai trò, "Tải thêm" (cursor); thêm mục "Tìm kiếm" vào sidebar.

### 2.4 Xuất ghi chú (`tiptap-export.ts`, `POST /notes/:id/export?format=md|json|html`)

- Chuyển TipTap JSON đã sanitize → Markdown / JSON / HTML độc lập: escape mọi text trong HTML, chỉ cho phép `href` http/https/mailto và ảnh http/https, màu `#RRGGBB`, `rel="noopener noreferrer nofollow"`; tên file bỏ dấu tiếng Việt.
- Quyền `export_content` (VIEWER trở lên); note khóa chưa mở khóa → 403 `NOTE_LOCKED`; stranger 404; note trong thùng rác → 409.
- Web: hộp thoại "Xuất" trong trang ghi chú (chọn Markdown/HTML/JSON → tải file qua Blob).

### 2.5 OTP điện thoại (`apps/api/src/modules/auth/otp.service.ts`, `otp.controller.ts`, `login-form.tsx`)

- `POST /auth/otp/request {phone, purpose?}` → 202 `{ok:true}` (luôn 202 với số chưa tồn tại khi tắt đăng ký, không tiết lộ tồn tại); rate limit IP 20/15′ + SĐT 5/giờ; cooldown 60s/SĐT (429 kèm `retryAfter`); mã 6 số sinh bằng `crypto.randomInt`, chỉ lưu `HMAC-SHA256(phone:code, OTP_PEPPER)`; hạn 5 phút; `OtpProvider` + `MockOtpProvider` ghi Redis `otp:outbox` (dev/test, log che số).
- `POST /auth/otp/verify {phone, code}` → rate limit IP 30/15′ + SĐT 20/15′; tăng `attempts` nguyên tử trước khi so sánh (timing-safe), tối đa 5 lần (429 `OTP_MAX_ATTEMPTS`), tiêu thụ mã 1 lần; số mới → tạo user (`phone_verified_at`, không mật khẩu, preferences, calendar mặc định; tôn trọng `registration_enabled`); user bị khóa/vô hiệu/chờ xóa → 403; nếu user bật TOTP → trả `{twoFactorRequired, challengeToken, methods}` (method `OTP` đã thêm vào `TWO_FACTOR_METHODS`, hoàn tất qua `/auth/login/2fa`); không → tạo phiên + cookie + login log method `OTP`.
- Web: form đăng nhập có chế độ "Đăng nhập bằng mã OTP điện thoại" (nhập SĐT → gửi mã → nhập mã 6 số; nếu cần 2FA → dùng màn hình 2FA sẵn có).

### 2.6 Web Push & Webhook (`push.service.ts`, `webhooks.service.ts`, `push-webhook.controller.ts`, `settings-phase3.tsx`)

- **Push**: `GET/POST /me/push-subscriptions`, `DELETE /me/push-subscriptions/:id` (endpoint https bắt buộc, `p256dh` + `auth` mã hóa AES-256-GCM cho `auth_secret`, list không trả secret, người khác 404); `PushService.sendToUser` gửi tới mọi thiết bị đang bật, tăng `failure_count` và tự tắt sau 5 lần lỗi; `MockPushProvider` ghi `push:outbox` (dev/test). `NotificationsService.notify` gọi thêm kênh phụ: PUSH khi bật preference `PUSH` (hoặc là cảnh báo bảo mật) + webhook theo events.
- **Webhook**: `GET/POST /me/webhooks`, `PATCH/DELETE /me/webhooks/:id`, `POST /me/webhooks/:id/test`; provider `TELEGRAM` (botToken + chatId) / `ZALO` (accessToken + userId); host đích cố định theo provider (`api.telegram.org` / `openapi.zalo.me`) và phải nằm trong `system_settings.webhook_allowed_hosts` → không có URL người dùng nhập (chống SSRF); config mã hóa AES-256-GCM, không trả lại; `dispatchForUser(userId, type, text)` gửi best-effort tới webhook đang bật có `type = ANY(events)`, ghi `last_delivery_at`/`last_error`; dev/test ghi `webhook:outbox`, production gọi API nhà cung cấp qua HTTPS timeout 5s (chưa kiểm chứng thực tế).
- Web Settings: mục "Thiết bị nhận thông báo đẩy (Web Push)" (liệt kê + gỡ thiết bị) và "Webhook Telegram / Zalo" (danh sách, badge bật/tắt, gửi thử, bật/tắt, xóa, form thêm mới chọn sự kiện).

### 2.7 Admin nâng cao — hàng đợi job (`apps/api/src/modules/admin/admin-jobs.service.ts`, `admin-jobs.controller.ts`)

- `GET /admin/jobs` (ADMIN/SUPER_ADMIN): với queue `email`, `maintenance` trả `counts {waiting, active, completed, failed, delayed, paused}` + 20 job lỗi gần nhất (id, name, attemptsMade, failedReason, timestamp, finishedOn — **không trả data** để tránh lộ email/PII).
- `POST /admin/jobs/:queue/:jobId/retry`: chỉ queue hợp lệ + job tồn tại (404), chỉ job đang `failed` (409 `JOB_NOT_FAILED`), `job.retry('failed')` + audit `admin.job_retry` (resourceType `job`, changes chứa queue/jobId/name; `resource_id` để null vì cột là uuid).

## 3. Bảng PASS/FAIL theo yêu cầu Phase 3

### 3.1 Note Lock

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| PIN 4–8 số / mật khẩu ≥ 8, hash Argon2id, không lưu plaintext | PASS | `phase3.int.spec.ts`: lock PIN 482915 → `lock_pin_hash` khác plaintext, `lock_password_hash` null; PIN yếu `1234` → 422 `WEAK_PIN`; mật khẩu < 8 → 400 |
| Chỉ OWNER đặt/gỡ khóa | PASS | VIEWER lock → 403; stranger → 404; VIEWER DELETE lock → 403; OWNER DELETE khi chưa unlock phiên → 403 `NOTE_LOCKED` |
| Giới hạn 5 lần sai / khóa 15′, mở khóa 10′ theo phiên | PASS | Sai 4 lần → 401 kèm `remaining`; lần 5 → 429; đúng trong thời gian khóa → 429; mở khóa viewer không mở cho owner (phiên khác vẫn 403); `unlockedUntil` ≈ +10′ |
| Khóa → ẩn nội dung ở mọi đường đọc (get/list/search/versions/export/comment/…) | PASS (API) | GET/PATCH/versions/export/comment → 403 `NOTE_LOCKED`; list/search `title=null, excerpt=null`; search theo nội dung không khớp; stranger vẫn 404. Các đường khác (template convert, public share) dùng chung `PermissionService` + đã có test Phase 2 cho note khóa |
| Mở khóa trong phiên → đọc/sửa/tìm/export lại bình thường | PASS | Owner unlock → GET 200, PATCH 200, search khớp lại, export 200 |
| Đổi khóa làm mất hiệu lực mọi phiên đã mở khóa | PASS | Đặt lại khóa bằng mật khẩu → viewer & owner đều 403 `NOTE_LOCKED`; mã PIN cũ → 401 |
| Gỡ khóa | PASS | Owner unlock → DELETE 200 → viewer đọc được; DELETE lần 2 → 409 `NOT_LOCKED` |
| UI mở khóa / đặt khóa / gỡ khóa | PASS (một phần) | Typecheck + build + HTTP smoke 200; **chưa kiểm chứng tương tác trình duyệt** |
| Mã hóa đầu cuối nội dung note | Chưa triển khai (ngoài phạm vi thiết kế — khóa là cổng truy cập, không phải mã hóa E2E) | — |

### 3.2 Templates

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Mẫu hệ thống seed sẵn (4 mẫu), chỉ đọc | PASS | list ≥ 4 `isSystem`; PATCH/DELETE → 403 `TEMPLATE_READONLY` |
| CRUD mẫu cá nhân, chỉ chủ sở hữu | PASS | Tạo/sửa/xóa OK; bob GET/PATCH/DELETE/use mẫu của alice → 404; list của bob không chứa |
| Nội dung mẫu được sanitize | PASS | `javascript:` và node `script` bị loại khỏi `contentJson` |
| Tạo note từ mẫu (title/folder tùy chọn, kiểm tra quyền folder) | PASS | `POST /templates/:id/use` tạo note đúng nội dung, vào folder; folder không quyền → 404; dùng mẫu hệ thống OK |
| Lưu note thành mẫu (OWNER) | PASS | convert → template 201; stranger 404; EDITOR 403; note khóa dùng chung `assertAction(view)` |
| Phân trang cursor + lọc category | PASS (một phần) | Lọc category dùng `listTemplatesQuerySchema` + SQL tương tự các list khác; cursor chưa có test riêng cho templates (cùng helper `decodeCursor/encodeCursor` đã test ở notes/search) |
| UI danh sách/xem trước/dùng/tạo/sửa/xóa mẫu, "Lưu thành mẫu" trong note | PASS (một phần) | Typecheck + build + HTTP smoke 200; **chưa kiểm chứng tương tác trình duyệt**; editor mẫu chỉ nhập văn bản thuần (không định dạng rich text) |

### 3.3 Tìm kiếm nâng cao & xuất ghi chú

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Tìm theo tiêu đề/nội dung, không phân biệt dấu (tsvector `simple` + `f_unaccent` + trigram/ILIKE) | PASS | `hop` khớp "Kế hoạch họp quý"; `doanh thu` khớp tiêu đề + nội dung; `%` không trả tất cả |
| Lọc folder/tag/author/ngày/pinned/archived/locked; cursor | PASS | folder/tag/author/archived/locked/ngày/cursor đã test; `pinned` dùng cùng mẫu SQL `note_user_states` (chưa test riêng) |
| Chỉ trả note có quyền xem; folder không quyền → 404 | PASS | bob rỗng khi chưa share; share folder VIEWER → thấy 2 note trong folder, không thấy note ngoài; folder người khác → 404 |
| Note khóa không lộ nội dung/tiêu đề/excerpt qua search | PASS | Khóa n1 → tìm `doanh thu` chỉ còn n3; `locked=true` trả title/excerpt null; `locked=false` loại n1; bob cũng không khớp |
| Xuất md/json/html an toàn, kiểm tra quyền | PASS | `phase3.int.spec.ts`: nội dung md/json/html đúng; HTML escape `<b>`, `&`, `"`, `<title>`; VIEWER xuất được; stranger 404; format lạ 400; note khóa → 403 (test lock) |
| UI tìm kiếm (form + kết quả + tải thêm) và xuất file | PASS (một phần) | Typecheck + build + HTTP smoke 200; **chưa kiểm chứng tương tác trình duyệt** |

### 3.4 OTP điện thoại

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Gửi OTP 6 số, chỉ lưu hash, hạn 5′, dùng 1 lần, cooldown 60s, rate limit | PASS (mock provider) | `phase3.int.spec.ts`: 202, hash 64 hex không chứa mã; cooldown → 429; dùng lại mã cũ → 400; hết hạn → 400; giới hạn IP/phone bật trong code |
| Chống dò: tối đa 5 lần sai, ghi nhận trước khi so sánh | PASS | 4 lần sai → 400; lần 5 → 429; mã đúng sau đó → 429 |
| Đăng ký/đăng nhập bằng SĐT; không tiết lộ số tồn tại khi tắt đăng ký | PASS | Số mới → tạo user + calendar mặc định + login log `OTP`; đăng nhập lại → cùng user; tắt `registration_enabled` → vẫn 202, không gửi/tạo OTP |
| OTP + 2FA TOTP | PASS | verify OTP trả `twoFactorRequired` + challenge; `/auth/login/2fa` với mã kế tiếp → 200 + phiên |
| Nhà cung cấp SMS thật | Chưa kiểm chứng | Chỉ có `MockOtpProvider` (Redis `otp:outbox`); chưa tích hợp Twilio/eSMS… |
| Cảnh báo bảo mật (SECURITY_ALERT) cho đăng nhập OTP từ IP/thiết bị mới | Chưa triển khai | Mới áp dụng cho đăng nhập mật khẩu/OAuth |
| UI đăng nhập OTP (gửi mã, xác nhận, chuyển 2FA) | PASS (một phần) | Typecheck + build + HTTP smoke 200; **chưa kiểm chứng tương tác trình duyệt** |

### 3.5 Web Push & Webhook

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Đăng ký/liệt kê/gỡ thiết bị push; mã hóa secret; phân quyền chủ sở hữu | PASS | `phase3.int.spec.ts` (test 8): DB không chứa plaintext; list không lộ secret/`p256dh`; http bị từ chối; bob 404 |
| Kênh PUSH theo preference + chống trùng + không gửi email/in-app khi tắt | PASS (mock provider) | Bật PUSH, tắt IN_APP/EMAIL cho `NEW_COMMENT` → đúng 1 bản ghi `push:outbox`, không in-app, không email |
| Web Push thật (VAPID, service worker, nút đăng ký trên trình duyệt) | Chưa triển khai | Chỉ có `MockPushProvider` + API quản lý thiết bị; UI mới liệt kê/gỡ thiết bị |
| Webhook Telegram/Zalo: mã hóa config, host cố định + allowlist (chống SSRF) | PASS | Token không có trong response/DB (mã hóa), `targetHost` cố định; config có `url` lạ bị bỏ qua; config sai → 422 `URL_NOT_ALLOWED` |
| CRUD + test + phân quyền chủ sở hữu | PASS | bob 404 với mọi thao tác; `/test` 200 + `webhook:outbox`; xóa xong 404 |
| Dispatch theo loại sự kiện, bật/tắt | PASS | Comment mới trên note của Alice → 1 tin; PATCH events bỏ `NEW_COMMENT` → không gửi nữa; Zalo test OK |
| Gửi thật tới api.telegram.org / openapi.zalo.me | Chưa kiểm chứng | Nhánh production gọi `fetch` HTTPS timeout 5s; dev/test dùng `webhook:outbox` |
| UI quản lý webhook/thiết bị trong Settings | PASS (một phần) | Typecheck + build + HTTP smoke 200; **chưa kiểm chứng tương tác trình duyệt** |

### 3.6 Admin nâng cao

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Xem trạng thái hàng đợi `email` + `maintenance` (counts, failed jobs) | PASS | test 10: chỉ ADMIN; đúng 2 queue; counts đủ 6 trạng thái; `failedJobs` không kèm data |
| Thử lại job lỗi + audit | PASS | Worker thật làm job lỗi → retry 200 → job rời `failed`; audit `admin.job_retry` |
| Lỗi trạng thái: queue lạ/job không tồn tại 404, job chưa lỗi 409 `JOB_NOT_FAILED` | PASS | test 10 |
| UI quản trị job lỗi/queue | Chưa triển khai | Mới có API; trang `/admin` chưa thêm tab Jobs |
| Retry/giám sát job email thật qua SMTP | Chưa kiểm chứng | Như Phase 1/2 (chưa có SMTP thật) |

### 3.7 Không nằm trong phần đã triển khai (Chưa triển khai / Chưa kiểm chứng)

| Hạng mục đề xuất Phase 3 | Trạng thái |
| --- | --- |
| Storage & attachments: S3/MinIO signed URL, avatar, đính kèm note, quota, magic bytes, link preview SSRF, worker xóa object khi purge | **Chưa triển khai** (bảng `attachments` có sẵn trong schema nhưng chưa có API/UI/worker) |
| Realtime Yjs/Hocuspocus (WebSocket auth, phân quyền khi connect, thu hồi quyền → ngắt kết nối, hiện diện/con trỏ) | **Chưa triển khai** |
| Share link công khai cho calendar | **Chưa triển khai** (vẫn 422 `INVALID_STATE` như Phase 2) |
| Kéo-thả/resize sự kiện trên FullCalendar; sửa RRULE của chuỗi đã tạo trong form; nút Share cho folder trên web | **Chưa triển khai** (như Phase 2) |
| Docker Compose thật, GitHub Actions CI, Playwright E2E, load test p95, audit WCAG 2.1 AA | **Chưa kiểm chứng** (không có Docker/Playwright trong môi trường này) |
| OAuth Google/GitHub/Microsoft thật, SMTP thật qua Mailpit, SMS thật, Web Push thật, Webhook thật | **Chưa kiểm chứng** (test dùng mock/outbox) |
| Kiểm chứng tương tác trình duyệt cho UI Phase 2 + Phase 3 | **Chưa kiểm chứng** (chỉ typecheck + build + HTTP smoke 200) |

## 4. Quyết định & khác biệt (Phase 3)

1. **Note Lock**: khóa là cổng truy cập (không mã hóa E2E nội dung); trạng thái mở khóa lưu Redis `note-unlock:{sessionId}:{noteId}` TTL 600s; đặt/đổi khóa xóa mọi khóa unlock của note; gỡ khóa yêu cầu phiên đang mở khóa; tài khoản bị đổi/đặt khóa qua `POST /notes/:id/lock` khi note đang khóa & chưa unlock → 409 `ALREADY_LOCKED`; search chỉ khớp nội dung note khóa khi phiên đã mở khóa.
2. **Export**: HTML/JSON/Markdown sinh từ TipTap JSON (không lưu HTML trong DB); HTML chỉ gồm thẻ whitelist và escape toàn bộ text; không hỗ trợ PDF; VIEWER được xuất (theo `can()`: `export_content` cho VIEWER+).
3. **Templates**: `POST /templates/:id/use` tạo note trực tiếp bằng Prisma (owner + resource_member OWNER) trong 1 transaction; tên mặc định = tên mẫu; không giới hạn số mẫu cá nhân; UI sửa mẫu dạng văn bản thuần.
4. **Search**: dùng `search_vector` (trigger `simple` + `f_unaccent`) và fallback `ILIKE` không dấu trên title/50k ký tự đầu của content (không dùng `pg_trgm` similarity cho xếp hạng); sắp xếp `updated_at DESC, id DESC`; `folderId` không có quyền → 404; note đã xóa mềm không xuất hiện.
5. **OTP**: provider mock ghi Redis `otp:outbox`; mã hash HMAC-SHA256 với `OTP_PEPPER` (bắt buộc ≥ 16 ký tự trong `.env`); cooldown 60s dùng Redis `otp:cooldown:{phone}`; số mới tự tạo tài khoản không mật khẩu (email null) khi `registration_enabled`; `purpose` lưu theo thực tế (`LOGIN` nếu số đã tồn tại, `REGISTER` nếu chưa); 2FA dùng challenge method `OTP`; chưa gửi `SECURITY_ALERT` cho OTP.
6. **Push**: `auth_secret` lưu AES-256-GCM (IV+tag+ciphertext gộp trong cột `bytea`); provider mock; `PUSH` được gọi trong `NotificationsService.notify` kể cả khi IN_APP/EMAIL tắt; `SECURITY_ALERT` luôn đẩy push tới thiết bị đang bật; khi cả IN_APP/EMAIL/PUSH đều tắt, webhook vẫn có thể nhận theo events (webhook là kênh độc lập theo cấu hình riêng).
7. **Webhook**: chỉ nhận cấu hình theo provider cố định (Telegram/Zalo) + allowlist `webhook_allowed_hosts` (đã có sẵn trong seed settings: `api.telegram.org`, `openapi.zalo.me`, `oa.zalo.me`); dev/test ghi `webhook:outbox`, production gọi API nhà cung cấp; `/test` gửi ngay bất kể `isActive` (dùng để kiểm tra cấu hình) — có thể đổi nếu muốn chặn khi tắt.
8. **Admin jobs**: API đọc BullMQ trực tiếp bằng `Queue` tạo/khoá theo từng request (không mở kết nối thường trực trong API); `failedJobs` chỉ trả metadata không trả payload; retry chỉ với job `failed`; audit `resource_id=null` do cột uuid, chi tiết ở `changes`.
9. **Error code**: bổ sung `JOB_NOT_FAILED` vào `ERROR_MESSAGES` (shared) cho retry job không ở trạng thái lỗi.
10. **Test DB**: không cần migration mới; toàn bộ test chạy trên `cadence_test` dựng mới từ migrations 0001–0008.

## 5. Tổng kết trạng thái Phase 3

- **Đã hoàn thành & kiểm chứng (API + test thật)**: Note Lock, Templates, Tìm kiếm nâng cao, Xuất ghi chú, OTP điện thoại (mock provider), Web Push subscriptions + kênh PUSH (mock provider), Webhook Telegram/Zalo (mã hóa + outbox), Admin xem/retry job lỗi.
- **UI Phase 3 đã viết**: mở khóa/đặt khóa/gỡ khóa & xuất file & lưu thành mẫu trong trang ghi chú, trang `/search`, trang `/templates`, đăng nhập bằng OTP, quản lý thiết bị push & webhook trong Settings, sidebar thêm "Tìm kiếm" / "Mẫu ghi chú" — mới kiểm chứng bằng typecheck/build/HTTP 200, **chưa kiểm chứng tương tác trình duyệt**.
- **Chưa triển khai trong Phase 3 này**: Storage/attachments (S3/MinIO, avatar, link preview), Realtime Yjs/Hocuspocus, UI admin jobs, share link cho calendar, kéo-thả/resize lịch, sửa RRULE chuỗi đã tạo, nút Share folder trên web, Web Push thật (VAPID + service worker), SECURITY_ALERT cho đăng nhập OTP.
- **Chưa kiểm chứng**: Docker Compose/CI/Playwright/load test/WCAG; OAuth/SMTP/SMS/Web Push/Webhook với dịch vụ thật; tương tác trình duyệt cho UI Phase 2 & 3.

**Trạng thái: Phase 3 đã hoàn thành phần cốt lõi theo các test đã chạy; các mục "Chưa triển khai"/"Chưa kiểm chứng" được liệt kê rõ ở mục 3.7 và 5 để anh/chị quyết định có làm tiếp hay không.**
