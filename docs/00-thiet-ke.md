# Thiết kế — Nền tảng Ghi chú & Đặt lịch (Auth + RBAC)

> **Bước 1/13 — Chỉ thiết kế, chưa viết mã nguồn.** Thư mục `D:\codex\cadence` đang trống.
> Tài liệu lưu tại `docs/00-thiet-ke.md`. Sau khi được duyệt mới bắt đầu Phase 1.

**Môi trường đã kiểm tra trên máy:** Node `v26.15.0`, npm `11.21.3`, git `2.56.1`; **chưa có** `pnpm`, Docker, PostgreSQL, Redis (cổng 5432 đóng). Việc này ảnh hưởng trực tiếp tới yêu cầu "test PASS/FAIL phải chạy thật" → xem câu hỏi **Q1, Q2**.

---

## 1. Giả định & quyết định thiết kế

| Mã | Giả định / quyết định |
| --- | --- |
| A1 | **Stack & phiên bản:** Node 22 LTS (khuyến nghị; máy đang có Node 26), TypeScript strict, pnpm workspaces, Next.js (App Router), NestJS, Prisma + SQL thô cho phần Prisma không hỗ trợ, PostgreSQL 16 (`citext`, `pg_trgm`, `unaccent`, `btree_gist`), Redis 7, BullMQ, MinIO (dev) / S3, Vitest + Supertest + Playwright. Phiên bản ổn định mới nhất tại thời điểm cài, khóa cứng trong `pnpm-lock.yaml`. |
| A2 | **Thời gian:** mọi mốc thời gian lưu `TIMESTAMPTZ` (UTC). Hiển thị và tính slot theo `timezone` của user/calendar. Ngoại lệ: sự kiện cả ngày dùng `DATE` (`start_date` inclusive, `end_date` **exclusive**); chuỗi lặp lưu `rrule` + `recurrence_dtstart_local` (giờ địa phương dạng `timestamp` không tz) + `recurrence_tz` (IANA) và sinh occurrence theo giờ tường (wall-clock) để đúng qua DST. |
| A3 | **Mô hình RBAC:** 1 service phân quyền duy nhất — hàm thuần `can(principal, action, resource)` trong `packages/shared` (dùng chung FE/BE) + `PermissionService` trong API (nạp grant, tính quyền hiệu lực, middleware/guard `@RequirePermission`). Mặc định từ chối. Không có quyền xem → `404`; có xem nhưng thiếu quyền hành động → `403`. |
| A4 | **Resource RBAC:** `resource_members`, `invites`, `share_links` dùng khóa ngoại ba nhánh `folder_id` / `note_id` / `calendar_id` (CHECK đúng 1 cột khác NULL) thay cho cặp `(resource_type, resource_id)` để **có FK thật** ở DB. Type trong URL là `folders`, `notes`, `calendars`. Tags, attachments, comments, versions, note_user_states… kế thừa quyền từ Note/Folder chứa chúng. |
| A5 | **Quyền hiệu lực (thứ tự):** (1) `OWNER` của folder tổ tiên → `OWNER` trên mọi nội dung con, không ghi đè được; (2) grant trực tiếp trên note (có thể cao/thấp/`NONE` — `NONE` là grant tường minh để chặn kế thừa, không lưu DB mà biểu diễn bằng cách chặn hoặc grant thấp hơn); (3) grant folder tổ tiên gần nhất; (4) từ chối. Calendar không có phân cấp: quyền lấy từ grant trực tiếp trên calendar. |
| A6 | **Note nằm trong folder:** người tạo note (nếu có quyền EDITOR trên folder) được cấp grant tường minh `OWNER` trên note đó; đồng thời OWNER folder vẫn có quyền `OWNER` theo A5(1) → một note có thể có 2 người cùng quyền OWNER hiệu lực. `notes.owner_id` = người tạo (cũng là "tác giả" để lọc tìm kiếm). Chuyển quyền sở hữu chỉ đổi `owner_id` + grant tường minh (chủ cũ → `EDITOR` hoặc rời đi) trong 1 transaction; nếu chủ cũ là OWNER folder thì quyền folder vẫn còn (không thể hạ). |
| A7 | **"EDITOR xóa mềm: chỉ item con":** EDITOR được xóa mềm **note/folder con nằm bên trong** folder mà họ có quyền EDITOR kế thừa từ folder; không được xóa mềm chính folder đó hay note top-level (không có folder cha) / note mà họ chỉ được grant EDITOR trực tiếp. OWNER được xóa mềm mọi thứ thuộc phạm vi mình. Xóa vĩnh viễn chỉ OWNER. |
| A8 | **Calendar & riêng tư:** calendar thuộc 1 user, chia sẻ qua resource members (roles như bảng). `default_visibility` (`FULL_DETAILS`/`BUSY_ONLY`/`PRIVATE`) áp cho mọi người không phải OWNER; event có `visibility_override` ghi đè. `BUSY_ONLY` → server chỉ trả `{id?, start_at, end_at, is_all_day, busy:true}` (không id thật, không tiêu đề/mô tả/địa điểm/attendees); `PRIVATE` → không xuất hiện với non-owner (kể cả EDITOR), nhưng vẫn bị trừ khi tính slot. Chỉ OWNER calendar sửa được thiết lập calendar (tên, màu, timezone, privacy); EDITOR tạo/sửa event (trừ event `PRIVATE`). |
| A9 | **Booking:** mỗi `booking_type` thuộc 1 host (user). Thời lượng 15/30/60 phút. Availability tính theo timezone của host; slot trả về theo timezone người đặt. `PENDING` giữ slot tới `expires_at = min(created_at + 24h, start_at)` (đề xuất, chờ Q5). Chống trùng: `EXCLUDE USING gist (host_id WITH =, reserved_range WITH &&) WHERE status IN ('PENDING','ACCEPTED')` cho booking + `pg_advisory_xact_lock(hashtext('host:'||host_id))` khi đối chiếu event bận. `Idempotency-Key` lưu unique theo `(booking_type_id, idempotency_key)`. |
| A10 | **Note Lock** là khóa truy cập (không mã hóa đầu cuối): lưu hash PIN/mật khẩu trên `notes`, giới hạn số lần thử (khóa tạm 15 phút). Unlock cấp quyền xem + sửa note đó trong 10 phút cho đúng phiên (Redis key `note-unlock:{sessionId}:{noteId}`). Khi chưa unlock, mọi đường đọc (note, list/excerpt, search, versions/diff, export, comments, mention/notification, link-preview, activity, realtime) đều ẩn; API trả `403 { code: "NOTE_LOCKED" }` không kèm tiêu đề/nội dung. Xem note bị khóa không cấp quyền sửa nếu role là VIEWER/COMMENTER. |
| A11 | **Share link:** token 256-bit (base64url) — DB lưu `token_hash` (SHA-256) để tra cứu và `token_ciphertext` (AES-256-GCM, khóa từ env) để OWNER copy lại qua endpoint `reveal` (có audit). Guest session = cookie ngắn hạn gắn với link (và lần unlock mật khẩu nếu có); guest bình luận bắt buộc `guest_name`; guest được sửa/xóa mềm bình luận của chính mình trong cùng guest session. Guest không xem versions, members, activity, không upload (mặc định upload tắt; `allow_attachment_download` cho phép tải file khi bật và khi `permission` phù hợp). |
| A12 | **OAuth2:** Google/GitHub/Microsoft qua adapter chung; bắt buộc kiểm tra `state` (lưu Redis 10 phút, one-time), PKCE (S256) cho mọi provider hỗ trợ. Tự liên kết theo email **chỉ khi** provider báo email đã xác thực **và** user hiện có cũng đã xác thực email đó. Không cho hủy liên kết/phương thức đăng nhập cuối cùng (`422 LAST_LOGIN_METHOD`). |
| A13 | **Điện thoại + OTP:** cho phép tài khoản chỉ có SĐT (email NULL). OTP 6 số, hash HMAC-SHA256 kèm pepper, hết hạn 5 phút, tối đa 5 lần sai, gửi lại cách 60 giây (Redis + DB), dùng 1 lần. Provider: interface `OtpProvider` + `MockOtpProvider` (dev, log mã qua logger che một phần); chưa có adapter production nếu chưa có nhà cung cấp (Q3). |
| A14 | **2FA TOTP:** bắt buộc với mọi phương thức đăng nhập (password/OAuth/OTP). Bật sau khi xác nhận mã; secret mã hóa AES-256-GCM; 10 recovery codes dạng `XXXX-XXXX` (hash Argon2id, dùng 1 lần); tắt/regenerate cần xác thực lại (mật khẩu hoặc mã TOTP còn hiệu lực); OAuth user không có mật khẩu → xác thực lại bằng mã TOTP. Rate limit `/2fa` theo IP + tài khoản. |
| A15 | **Email:** SMTP (Mailpit khi dev) qua BullMQ; mọi email (xác thực, reset, invite, booking, nhắc) đi qua queue và idempotent theo `dedupeKey`. |
| A16 | **Lặp (RRULE):** engine tự viết/bao `rrule` + Luxon/`date-fns-tz` để expand trong đúng khoảng truy vấn (cap 1.000 occurrence/truy vấn). Sửa/xóa `single` → upsert `event_exceptions`; `following` → cắt chuỗi: master cũ thêm `UNTIL` trước occurrence, tạo master mới bắt đầu tại occurrence (cùng `series_id`); `all` → sửa master. Chỉ master lưu RRULE; occurrence không lưu bảng. |
| A17 | **Cả ngày & nhắc:** nhắc cho event cả ngày tính theo 09:00 giờ địa phương của event trừ `offset_minutes` (đề xuất). Mỗi user đặt mốc riêng qua `reminders(event_id, user_id, offset_minutes)`; ai xem được event (FULL_DETAILS) mới đặt được. Job nhắc idempotent bằng `reminder_deliveries.dedupe_key` UNIQUE; khi sửa/xóa event → hủy/tạo lại job; lúc gửi kiểm tra lại quyền. |
| A18 | **Tìm kiếm:** `search_vector` (trigger, `to_tsvector('simple', f_unaccent(title || ' ' || content_text))` với hàm `f_unaccent` IMMUTABLE) + GIN; thêm GIN `pg_trgm` trên `title`/`content_text` cho tìm không dấu/chuỗi con. Query cũng được `unaccent` hóa. Chỉ trả note user có quyền xem (tính tập folder truy cập được bằng recursive CTE + grant trực tiếp), loại note đang khóa (trừ khi đã unlock trong phiên), cursor `(rank, updated_at, id)`/keyset. |
| A19 | **File & SSRF:** presigned PUT ngắn hạn (≤5 phút) sau khi kiểm tra quyền + quota + extension/allowlist; khi `complete` server đọc magic bytes xác nhận MIME, chặn executable (magic bytes + extension), ghi `sha256`, cộng `storage_used_bytes` trong transaction (kiểm tra lại quota). Download: kiểm tra quyền trước khi ký URL GET. Link preview & webhook: chỉ `http/https`, chặn IP riêng/loopback/link-local/metadata, giới hạn redirect, timeout, kích thước; domain nhúng video chỉ trong allowlist cấu hình. |
| A20 | **Tag & Template:** tag thuộc user tạo; trên note được sửa, EDITOR chỉ thêm/bỏ tag do chính mình sở hữu (tag người khác giữ nguyên). Template hệ thống (`owner_id NULL`, 4 loại: Biên bản họp, Kế hoạch ngày, Nhật ký, Checklist công việc) + template cá nhân; `convert-to-template` yêu cầu OWNER. |
| A21 | **Bình luận:** gắn note (có thể kèm anchor vùng chọn `anchor_from/anchor_to/anchor_text/anchor_json`) hoặc event; reply 1 cấp qua `parent_id`; resolve/reopen bởi COMMENTER+; xóa mềm bởi tác giả (hiện nhãn "đã chỉnh sửa"); OWNER tài nguyên được `hide/unhide` bình luận vi phạm. `@mention` chỉ gợi ý user đã có quyền xem tài nguyên (và note không khóa). Bình luận event: cần role COMMENTER+ trên calendar của event. |
| A22 | **Thông báo:** in-app trước; email (Phase 2); push + webhook Telegram/Zalo (Phase 3). Bật/tắt theo `type × channel`; giờ yên tĩnh trong `user_preferences`; thông báo bảo mật (`is_security=true`) bỏ qua mọi công tắc/giờ yên tĩnh. Nội dung thông báo không chứa nội dung note khóa / event PRIVATE. |
| A23 | **Realtime (Phase 3):** Hocuspocus gắn vào tiến trình API (`/collab`), auth bằng access token/WS ticket, kiểm tra quyền khi connect; `VIEWER`/`COMMENTER` bị từ chối mọi update; thu hồi quyền → publish Redis → ngắt kết nối ngay. |
| A24 | **Audit log:** append-only bằng trigger DB chặn UPDATE/DELETE + thu hồi quyền ghi/xóa của role app (chỉ INSERT/SELECT). Vì append-only nên **chỉ có `created_at`** (ngoại lệ có chủ đích với quy ước `created_at/updated_at`). Trường `changes` là JSONB `{ before, after }` đã lọc secrets (password, token, otp, totp secret, ciphertext). Xuất CSV có escape chống CSV injection (prefix `'` cho ô bắt đầu bằng `= + - @ \t \r`). |
| A25 | **XSS:** TipTap JSON được validate bằng Zod + whitelist node/mark phía server (loại mọi node/mark lạ, giới hạn attribute, `href` chỉ http/https/mailto, `src` chỉ domain allowlist); Markdown/HTML xuất ra hoặc hiển thị được sanitize server-side; lưu `content_text` (plain) cho tìm kiếm. FE không dùng `dangerouslySetInnerHTML` với dữ liệu chưa sanitize. Response có CSP nghiêm ngặt. |
| A26 | **Thùng rác:** `deleted_at`, `deleted_by`, `purge_at = deleted_at + trash_retention_days` (mặc định 30, cấu hình hệ thống). Worker cron mỗi giờ xóa vĩnh viễn bản ghi quá hạn + object S3 + attachment. Khôi phục note yêu cầu folder cha còn tồn tại & user còn quyền; xóa folder → soft delete cả cây con (ghi nhận trong transaction); khôi phục folder chỉ khôi phục cây con đã xóa cùng. Purge note → xóa mềm/ẩn mọi thứ phụ thuộc (versions, attachments, comments). |
| A27 | **Seed:** chạy bằng `pnpm db:seed`; tài khoản demo và mật khẩu demo **chỉ** khi `NODE_ENV=development` hoặc `ALLOW_DEMO_SEED=true`; production chỉ seed system settings \+ templates hệ thống \+ 1 SUPER_ADMIN lấy từ biến môi trường. |
| A28 | **Định dạng lỗi:** `{ "error": { "code", "message", "details", "requestId" } }`; `message` theo locale (Accept-Language/user) vi/en; `details` chứa lỗi field của Zod. `400` sai cú pháp/validation, `401` chưa xác thực/2FA challenge/token, `403` thiếu quyền hành động hoặc bị khóa note, `404` không tồn tại **hoặc không có quyền xem**, `409` xung đột (version, slot, unique), `422` vi phạm quy tắc nghiệp vụ, `429` rate limit. |
| A29 | **Phạm vi:** web responsive + PWA (Web Push), không làm app native; single-tenant; phân trang cursor mọi danh sách (`limit` mặc định 20–50, tối đa 100); OpenAPI sinh từ decorator NestJS tại `/api/v1/openapi.json`, Swagger UI `/api/docs` (tắt ở production). Ngoài `/api/v1` có `/healthz`, `/readyz`. |

---

## 2. ERD / Database Schema

Khóa chính UUID (`gen_random_uuid()`), mọi bảng có `created_at`/`updated_at` (trừ bảng append-only và bảng nối chỉ có `created_at` — ghi rõ trong chú thích). Enum dùng PostgreSQL enum (tên cột kiểu trùng tên enum).

### 2.1 Auth & bảo mật tài khoản

```mermaid
erDiagram
    users ||--o| user_preferences : "1-1"
    users ||--o{ auth_identities : "liên kết OAuth"
    users ||--o{ sessions : "phiên"
    sessions ||--o{ refresh_tokens : "chuỗi token"
    refresh_tokens ||--o| refresh_tokens : "parent / replaced_by"
    users ||--o{ verification_tokens : "email / reset / đổi email-sđt"
    users |o--o{ otp_codes : "user_id nullable"
    users ||--o| totp_secrets : "1-1"
    users ||--o{ recovery_codes : "10 mã"
    users |o--o{ login_logs : "append-only, user_id nullable"

    users {
        uuid id PK
        citext email UK "nullable"
        timestamptz email_verified_at
        varchar phone UK "nullable, E.164"
        timestamptz phone_verified_at
        text password_hash "Argon2id m=19456 t=2 p=1; nullable"
        text display_name
        text avatar_key "S3 object key, nullable"
        global_role global_role "SUPER_ADMIN / ADMIN / USER"
        user_status status "ACTIVE / LOCKED / DISABLED / PENDING_DELETION"
        bigint storage_quota_bytes "default 1073741824"
        bigint storage_used_bytes "default 0"
        timestamptz password_changed_at
        timestamptz last_login_at
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    user_preferences {
        uuid user_id PK, FK
        varchar timezone "IANA, default Asia/Ho_Chi_Minh"
        varchar locale "vi / en"
        varchar time_format "12h / 24h"
        varchar date_format "DD/MM/YYYY / YYYY-MM-DD"
        varchar week_start "MON / SUN"
        varchar theme "light / dark / system"
        time quiet_hours_start "nullable"
        time quiet_hours_end "nullable"
        jsonb default_reminder_offsets "int[] phút, default [1440,60,15]"
        timestamptz created_at
        timestamptz updated_at
    }
    auth_identities {
        uuid id PK
        uuid user_id FK
        oauth_provider provider "GOOGLE / GITHUB / MICROSOFT"
        text provider_account_id
        citext email
        bool email_verified
        timestamptz linked_at
        timestamptz created_at
        timestamptz updated_at
    }
    sessions {
        uuid id PK
        uuid user_id FK
        uuid family_id "chuỗi phiên"
        text device_name
        text browser
        text os
        inet ip_address
        text user_agent
        timestamptz last_active_at
        timestamptz expires_at
        timestamptz revoked_at
        text revoke_reason
        timestamptz created_at
        timestamptz updated_at
    }
    refresh_tokens {
        uuid id PK
        uuid session_id FK
        uuid family_id
        text token_hash UK "SHA-256"
        uuid parent_id FK "nullable"
        uuid replaced_by_id FK "nullable"
        timestamptz issued_at
        timestamptz expires_at
        timestamptz used_at
        timestamptz revoked_at
        timestamptz created_at
    }
    verification_tokens {
        uuid id PK
        uuid user_id FK
        verification_type type "EMAIL_VERIFY / PASSWORD_RESET / EMAIL_CHANGE / PHONE_CHANGE"
        text token_hash UK "SHA-256"
        jsonb payload "giá trị mới (mã hóa), nullable"
        timestamptz expires_at
        timestamptz used_at
        timestamptz created_at
    }
    otp_codes {
        uuid id PK
        uuid user_id FK "nullable"
        varchar phone
        otp_purpose purpose "LOGIN / REGISTER / VERIFY_PHONE / CHANGE_PHONE"
        text code_hash "HMAC-SHA256 + pepper"
        timestamptz expires_at
        smallint attempts "default 0"
        smallint max_attempts "default 5"
        timestamptz last_sent_at
        timestamptz consumed_at
        timestamptz created_at
    }
    totp_secrets {
        uuid id PK
        uuid user_id UK, FK
        bytea secret_ciphertext
        bytea secret_iv
        bytea secret_tag
        timestamptz enabled_at "nullable = chưa bật"
        bigint last_used_step "chống replay"
        smallint failed_attempts
        timestamptz locked_until
        timestamptz created_at
        timestamptz updated_at
    }
    recovery_codes {
        uuid id PK
        uuid user_id FK
        text code_hash UK "Argon2id"
        timestamptz used_at
        timestamptz created_at
    }
    login_logs {
        uuid id PK
        uuid user_id FK "nullable"
        citext email_attempted
        bool success
        login_method method "PASSWORD / OTP / OAUTH_GOOGLE / OAUTH_GITHUB / OAUTH_MICROSOFT / RECOVERY_CODE"
        inet ip_address
        text device_name
        text browser
        text os
        text failure_reason
        bool is_new_ip
        bool is_new_device
        timestamptz created_at
    }
```

**Ràng buộc & index chính**

- `users`: `email` và `phone` nullable nhưng CHECK `num_nonnulls(email, phone) >= 1`; CHECK `storage_used_bytes >= 0`; index `(global_role)`, `(status)`, `(deleted_at)`.
- `auth_identities`: UNIQUE `(provider, provider_account_id)`, UNIQUE `(user_id, provider)`.
- `sessions`: index `(user_id, revoked_at)`, `(family_id)`, `(expires_at)`.
- `refresh_tokens`: index `(session_id)`, `(family_id)`, `(expires_at)`; chỉ 1 token chưa dùng cho mỗi session (không bắt buộc bằng unique, kiểm soát bằng transaction khi rotate).
- `verification_tokens`: index `(user_id, type)`; token dùng 1 lần (UPDATE ... WHERE used_at IS NULL).
- `otp_codes`: index `(phone, purpose, created_at DESC)`, `(expires_at)`; CHECK `max_attempts = 5`.
- `login_logs`: append-only (trigger chặn UPDATE/DELETE); index `(user_id, created_at DESC)`, `(ip_address, created_at DESC)`, `(created_at DESC)`.
- `totp_secrets`: CHECK `enabled_at IS NULL OR (secret_ciphertext IS NOT NULL AND secret_iv IS NOT NULL)`.

### 2.2 Phân quyền 2 cấp, lời mời & share link

```mermaid
erDiagram
    users ||--o{ resource_members : "được cấp quyền"
    users ||--o{ resource_members : "granted_by"
    folders |o--o{ resource_members : "folder_id"
    notes |o--o{ resource_members : "note_id"
    calendars |o--o{ resource_members : "calendar_id"
    users ||--o{ invites : "invited_by / accepted_by"
    folders |o--o{ invites : "folder_id"
    notes |o--o{ invites : "note_id"
    calendars |o--o{ invites : "calendar_id"
    users ||--o{ share_links : "created_by"
    folders |o--o{ share_links : "folder_id"
    notes |o--o{ share_links : "note_id"
    calendars |o--o{ share_links : "calendar_id"

    users { uuid id PK }
    folders { uuid id PK }
    notes { uuid id PK }
    calendars { uuid id PK }

    resource_members {
        uuid id PK
        uuid folder_id FK "nullable"
        uuid note_id FK "nullable"
        uuid calendar_id FK "nullable"
        uuid user_id FK
        resource_role role "OWNER / EDITOR / COMMENTER / VIEWER"
        uuid granted_by FK
        timestamptz created_at
        timestamptz updated_at
    }
    invites {
        uuid id PK
        uuid folder_id FK "nullable"
        uuid note_id FK "nullable"
        uuid calendar_id FK "nullable"
        citext email
        resource_role role
        text token_hash UK "SHA-256"
        uuid invited_by FK
        timestamptz expires_at "created + 7 ngày"
        invite_status status "PENDING / ACCEPTED / REVOKED / EXPIRED"
        smallint resend_count
        timestamptz last_sent_at
        timestamptz accepted_at
        uuid accepted_by FK "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    share_links {
        uuid id PK
        uuid folder_id FK "nullable"
        uuid note_id FK "nullable"
        uuid calendar_id FK "nullable"
        text token_hash UK "SHA-256 để tra cứu"
        bytea token_ciphertext "AES-256-GCM để owner copy lại"
        bytea token_iv
        bytea token_tag
        share_permission permission "VIEW / COMMENT / EDIT"
        text password_hash "nullable, Argon2id"
        bool allow_attachment_download "default false"
        timestamptz expires_at "nullable"
        bool is_revoked "default false"
        timestamptz revoked_at
        uuid created_by FK
        bigint access_count "default 0"
        timestamptz last_accessed_at
        timestamptz created_at
        timestamptz updated_at
    }
```

**Ràng buộc & index chính**

- Cả 3 bảng: CHECK `num_nonnulls(folder_id, note_id, calendar_id) = 1`.
- `resource_members`: UNIQUE partial `(folder_id, user_id) WHERE folder_id IS NOT NULL`, tương tự cho note/calendar; UNIQUE partial mỗi tài nguyên chỉ 1 OWNER tường minh `(folder_id) WHERE folder_id IS NOT NULL AND role = 'OWNER'` (và tương tự); index `(user_id)`.
- `invites`: UNIQUE partial `(folder_id, email) WHERE folder_id IS NOT NULL AND status = 'PENDING'` (tương tự note/calendar); index `(email)`, `(expires_at) WHERE status = 'PENDING'`.
- `share_links`: UNIQUE partial `(folder_id) WHERE folder_id IS NOT NULL` (mỗi tài nguyên tối đa 1 link đang hoạt động — nếu muốn nhiều link, bỏ ràng buộc này; mặc định 1 link/tài nguyên, tạo mới sau khi thu hồi link cũ); index `(expires_at)`.

### 2.3 Ghi chú, phiên bản, bình luận

```mermaid
erDiagram
    users ||--o{ folders : "owner_id / created_by"
    folders ||--o{ folders : "parent_id (cây, <= 10 cấp, không vòng)"
    folders |o--o{ notes : "folder_id"
    users ||--o{ notes : "owner_id (tác giả)"
    notes ||--o{ note_user_states : ""
    users ||--o{ note_user_states : ""
    notes ||--o{ note_versions : ""
    users ||--o{ note_versions : "created_by"
    users ||--o{ tags : ""
    notes ||--o{ note_tags : ""
    tags ||--o{ note_tags : ""
    notes ||--o{ attachments : ""
    users ||--o{ attachments : "uploaded_by"
    users |o--o{ templates : "owner_id (NULL = hệ thống)"
    notes ||--o{ comments : ""
    events |o--o{ comments : "event_id (nullable)"
    comments ||--o{ comments : "parent_id (reply)"
    users |o--o{ comments : "author_id (NULL nếu guest)"
    comments ||--o{ mentions : ""
    users ||--o{ mentions : "mentioned_user_id"

    users { uuid id PK }
    events { uuid id PK }

    folders {
        uuid id PK
        uuid owner_id FK
        uuid parent_id FK "nullable"
        text name
        varchar color "nullable"
        varchar icon "nullable"
        int sort_order "default 0"
        smallint depth "1..10, trigger"
        uuid created_by FK
        timestamptz deleted_at
        uuid deleted_by FK "nullable"
        timestamptz purge_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    notes {
        uuid id PK
        uuid owner_id FK "tác giả"
        uuid folder_id FK "nullable"
        text title "default ''"
        jsonb content_json "tài liệu TipTap"
        text content_text "plain text cho tìm kiếm"
        text content_markdown "nullable, cache export"
        int version "optimistic lock, default 1"
        bool viewer_download_enabled "default false"
        bool is_locked "default false"
        text lock_pin_hash "Argon2id, nullable"
        text lock_password_hash "Argon2id, nullable"
        smallint lock_failed_attempts "default 0"
        timestamptz lock_locked_until "nullable"
        timestamptz locked_at "nullable"
        uuid locked_by FK "nullable"
        uuid last_edited_by FK "nullable"
        tsvector search_vector "GIN, trigger"
        timestamptz deleted_at
        uuid deleted_by FK "nullable"
        timestamptz purge_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    note_user_states {
        uuid note_id PK, FK
        uuid user_id PK, FK
        bool is_pinned "default false"
        bool is_favorite "default false"
        bool is_archived "default false"
        timestamptz last_viewed_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    note_versions {
        uuid id PK
        uuid note_id FK
        int version_number
        text title
        jsonb content_json
        text content_text
        uuid created_by FK
        version_kind kind "AUTO / MANUAL / ROLLBACK"
        int source_version "nullable"
        timestamptz created_at
    }
    tags {
        uuid id PK
        uuid owner_id FK
        text name
        varchar color "default #64748b"
        timestamptz created_at
        timestamptz updated_at
    }
    note_tags {
        uuid note_id PK, FK
        uuid tag_id PK, FK
        timestamptz created_at
    }
    attachments {
        uuid id PK
        uuid note_id FK
        uuid uploaded_by FK
        text file_key UK "S3 object key"
        text file_name
        varchar mime_type "từ magic bytes"
        bigint size_bytes
        char sha256 "64 hex"
        attachment_kind kind "FILE / IMAGE / VIDEO"
        attachment_status status "PENDING / READY / DELETED"
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at
    }
    templates {
        uuid id PK
        uuid owner_id FK "NULL = hệ thống"
        text name
        text description "nullable"
        template_category category "MEETING_MINUTES / DAILY_PLAN / JOURNAL / TASK_CHECKLIST / CUSTOM"
        jsonb content_json
        text content_text
        bool is_system "default false"
        timestamptz created_at
        timestamptz updated_at
    }
    comments {
        uuid id PK
        uuid note_id FK "nullable"
        uuid event_id FK "nullable"
        uuid parent_id FK "nullable"
        uuid author_id FK "nullable"
        text guest_name "nullable"
        text guest_token_hash "nullable, phiên guest"
        text body "plain text đã sanitize"
        int anchor_from "nullable, vị trí ký tự trong content_text"
        int anchor_to "nullable"
        text anchor_text "nullable, trích đoạn"
        jsonb anchor_json "nullable, TipTap position"
        bool is_resolved "default false"
        uuid resolved_by FK "nullable"
        timestamptz resolved_at "nullable"
        timestamptz edited_at "nullable"
        bool is_hidden "default false"
        uuid hidden_by FK "nullable"
        timestamptz hidden_at "nullable"
        timestamptz deleted_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    mentions {
        uuid id PK
        uuid comment_id FK
        uuid mentioned_user_id FK
        timestamptz notified_at "nullable"
        timestamptz created_at
    }
```

**Ràng buộc & index chính**

- `folders`: CHECK `parent_id IS NULL OR parent_id <> id`; trigger chống vòng lặp + tính `depth` ≤ 10; UNIQUE `(owner_id, parent_id, lower(name)) NULLS NOT DISTINCT WHERE deleted_at IS NULL`; index `(parent_id)`, `(owner_id, deleted_at)`.
- `notes`: CHECK `version >= 1`; CHECK `(is_locked = false AND lock_pin_hash IS NULL AND lock_password_hash IS NULL) OR (is_locked = true AND num_nonnulls(lock_pin_hash, lock_password_hash) >= 1)`; CHECK `purge_at IS NULL OR deleted_at IS NOT NULL`; index `(folder_id) WHERE deleted_at IS NULL`, `(owner_id, updated_at DESC) WHERE deleted_at IS NULL`, GIN `(search_vector)`, GIN `(title gin_trgm_ops)`, GIN `(content_text gin_trgm_ops)`, `(purge_at) WHERE deleted_at IS NOT NULL`.
- `note_versions`: UNIQUE `(note_id, version_number)`; index `(note_id, created_at DESC)`; trigger giới hạn AUTO: chỉ tạo khi chưa có bản AUTO trong 10 phút gần nhất (kiểm tra ở service + index hỗ trợ).
- `tags`: UNIQUE index `(owner_id, lower(name))`.
- `note_tags`: index `(tag_id)`.
- `attachments`: index `(note_id) WHERE deleted_at IS NULL`, `(uploaded_by)`.
- `templates`: index `(category)`, `(owner_id)`.
- `comments`: CHECK `num_nonnulls(note_id, event_id) = 1`; CHECK `author_id IS NOT NULL OR guest_name IS NOT NULL`; CHECK `anchor_to IS NULL OR anchor_from IS NULL OR anchor_to > anchor_from`; index `(note_id, created_at) WHERE deleted_at IS NULL`, `(event_id, created_at) WHERE deleted_at IS NULL`, `(parent_id)`, `(author_id)`.
- `mentions`: UNIQUE `(comment_id, mentioned_user_id)`; index `(mentioned_user_id, created_at DESC)`.

### 2.4 Lịch, lặp, liên kết & đặt lịch

```mermaid
erDiagram
    users ||--o{ calendars : "owner_id"
    calendars ||--o{ events : ""
    users ||--o{ events : "created_by"
    events ||--o{ event_exceptions : "master"
    events ||--o{ event_attendees : ""
    users |o--o{ event_attendees : "user_id (nullable = email ngoài)"
    events ||--o{ note_event_links : ""
    notes ||--o{ note_event_links : ""
    users ||--o{ note_event_links : "created_by"
    users ||--o{ availability_rules : ""
    users ||--o{ date_overrides : ""
    users ||--o{ booking_types : "owner_id"
    booking_types ||--o{ bookings : ""
    users ||--o{ bookings : "host_id"

    users { uuid id PK }
    notes { uuid id PK }

    calendars {
        uuid id PK
        uuid owner_id FK
        text name
        varchar color "default #3b82f6"
        varchar timezone "IANA"
        calendar_privacy default_visibility "FULL_DETAILS / BUSY_ONLY / PRIVATE"
        bool is_default "default false"
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at "nullable"
    }
    events {
        uuid id PK
        uuid calendar_id FK
        uuid created_by FK
        text title
        text description "nullable"
        text location_text "nullable"
        text location_url "nullable"
        text meeting_url "nullable"
        varchar color "nullable, ghi đè màu calendar"
        bool is_all_day "default false"
        timestamptz start_at "NULL nếu all-day"
        timestamptz end_at "NULL nếu all-day"
        date start_date "NULL nếu timed, inclusive"
        date end_date "NULL nếu timed, exclusive"
        varchar timezone "IANA"
        text rrule "RRULE không có RRULE: và DTSTART; NULL nếu không lặp"
        uuid series_id "gom các master sau khi tách chuỗi"
        timestamp recurrence_dtstart_local "giờ tường địa phương"
        varchar recurrence_tz "IANA"
        event_visibility visibility_override "nullable, ghi đè calendar"
        event_status status "CONFIRMED / TENTATIVE / CANCELLED"
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    event_exceptions {
        uuid id PK
        uuid event_id FK "master"
        text occurrence_key "timed: UTC ISO của start gốc; all-day: YYYY-MM-DD"
        timestamptz occurrence_start_at "nullable"
        date occurrence_start_date "nullable"
        exception_action action "CANCELLED / MODIFIED"
        text title "override, nullable"
        text description "nullable"
        text location_text "nullable"
        text location_url "nullable"
        text meeting_url "nullable"
        varchar color "nullable"
        bool is_all_day "nullable"
        timestamptz start_at "nullable"
        timestamptz end_at "nullable"
        date start_date "nullable"
        date end_date "nullable"
        event_visibility visibility_override "nullable"
        uuid created_by FK
        timestamptz created_at
        timestamptz updated_at
    }
    event_attendees {
        uuid id PK
        uuid event_id FK
        uuid user_id FK "nullable"
        citext email "nullable"
        text display_name "nullable"
        rsvp_status response_status "NEEDS_ACTION / ACCEPTED / DECLINED / TENTATIVE"
        bool is_organizer "default false"
        timestamptz responded_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    note_event_links {
        uuid id PK
        uuid note_id FK
        uuid event_id FK
        uuid created_by FK
        timestamptz created_at
    }
    availability_rules {
        uuid id PK
        uuid user_id FK
        smallint day_of_week "0=CN .. 6=T7"
        time start_time
        time end_time
        varchar timezone "IANA của host"
        bool is_enabled "default true"
        timestamptz created_at
        timestamptz updated_at
    }
    date_overrides {
        uuid id PK
        uuid user_id FK
        date date
        override_kind kind "UNAVAILABLE / EXTRA_AVAILABLE"
        time start_time "nullable (NULL = cả ngày)"
        time end_time "nullable"
        varchar timezone "IANA"
        text reason "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    booking_types {
        uuid id PK
        uuid owner_id FK "host"
        text name
        varchar slug UK "lowercase url-safe"
        text description "nullable"
        smallint duration_minutes "15 / 30 / 60"
        smallint buffer_before_minutes "default 0"
        smallint buffer_after_minutes "default 0"
        int min_notice_minutes "default 120"
        int max_days_ahead "default 30"
        approval_mode approval_mode "AUTO / MANUAL"
        varchar timezone "IANA của host"
        text location_text "nullable"
        text meeting_url "nullable"
        varchar color "nullable"
        bool is_active "default true"
        timestamptz created_at
        timestamptz updated_at
        timestamptz deleted_at "nullable"
    }
    bookings {
        uuid id PK
        uuid booking_type_id FK
        uuid host_id FK
        text guest_name
        citext guest_email
        varchar guest_phone "nullable"
        varchar guest_timezone "IANA người đặt"
        timestamptz start_at
        timestamptz end_at "end_at > start_at"
        smallint buffer_before_minutes "snapshot"
        smallint buffer_after_minutes "snapshot"
        tstzrange reserved_range "GENERATED: [start-buffer, end+buffer)"
        booking_status status "PENDING / ACCEPTED / DECLINED / PROPOSE_NEW_TIME / CANCELLED / EXPIRED"
        timestamptz proposed_start_at "nullable"
        timestamptz proposed_end_at "nullable"
        proposed_by actor_side "HOST / GUEST, nullable"
        text status_reason "nullable"
        timestamptz expires_at "nullable, hạn giữ slot PENDING"
        text guest_message "nullable"
        text guest_token_hash UK "token hủy/đổi giờ gửi qua email"
        text idempotency_key "nullable"
        timestamptz responded_at "nullable"
        timestamptz cancelled_at "nullable"
        actor_side cancelled_by "HOST / GUEST, nullable"
        timestamptz created_at
        timestamptz updated_at
    }
```

**Ràng buộc & index chính**

- `events`: CHECK cả-ngày/theo-giờ như A2; CHECK `end_at > start_at`; CHECK `rrule IS NULL OR (timezone IS NOT NULL AND recurrence_dtstart_local IS NOT NULL AND recurrence_tz IS NOT NULL)`; CHECK `end_date > start_date`; index `(calendar_id, start_at, end_at) WHERE deleted_at IS NULL`, `(calendar_id, start_date, end_date) WHERE deleted_at IS NULL`, `(series_id)`.
- `event_exceptions`: CHECK `(occurrence_start_at IS NOT NULL AND occurrence_start_date IS NULL) OR (occurrence_start_at IS NULL AND occurrence_start_date IS NOT NULL)`; UNIQUE `(event_id, occurrence_key)`; CHECK `action = 'CANCELLED' OR (title IS NOT NULL OR start_at IS NOT NULL OR start_date IS NOT NULL OR description IS NOT NULL OR location_text IS NOT NULL OR meeting_url IS NOT NULL OR color IS NOT NULL OR visibility_override IS NOT NULL)`.
- `event_attendees`: CHECK `user_id IS NOT NULL OR email IS NOT NULL`; UNIQUE partial `(event_id, user_id) WHERE user_id IS NOT NULL`; UNIQUE index `(event_id, lower(email)) WHERE email IS NOT NULL`.
- `note_event_links`: UNIQUE `(note_id, event_id)`; index `(event_id)`.
- `availability_rules`: CHECK `day_of_week BETWEEN 0 AND 6`, `end_time > start_time`; index `(user_id, day_of_week)`.
- `date_overrides`: CHECK `(start_time IS NULL AND end_time IS NULL) OR (start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)`; CHECK `kind = 'UNAVAILABLE' OR start_time IS NOT NULL`; UNIQUE `(user_id, date, start_time) NULLS NOT DISTINCT`.
- `booking_types`: CHECK `duration_minutes IN (15, 30, 60)`; CHECK buffers `>= 0`, `min_notice_minutes >= 0`, `max_days_ahead BETWEEN 1 AND 365`; UNIQUE index `(lower(slug)) WHERE deleted_at IS NULL`.
- `bookings`:
  - `ALTER TABLE bookings ADD CONSTRAINT bookings_host_no_overlap EXCLUDE USING gist (host_id WITH =, reserved_range WITH &&) WHERE (status IN ('PENDING', 'ACCEPTED'));` (cần `btree_gist`).
  - UNIQUE `(booking_type_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
  - CHECK `end_at > start_at`, `proposed_start_at IS NULL OR proposed_end_at > proposed_start_at`, `(status = 'PENDING') = (expires_at IS NOT NULL)` (hoặc cho phép expires_at NULL khi PENDING không? chốt: PENDING luôn có expires_at).
  - index `(host_id, start_at)`, `(status, expires_at) WHERE status = 'PENDING'`, `(guest_email, created_at DESC)`, `(booking_type_id, start_at)`.
  - Ghi chú: `reserved_range` sinh từ snapshot buffer để generated column không tham chiếu bảng khác; service cập nhật snapshot + range mỗi lần đổi giờ.

### 2.5 Nhắc nhở, thông báo, webhook, audit, cấu hình

```mermaid
erDiagram
    users ||--o{ notifications : ""
    users ||--o{ notification_preferences : ""
    users ||--o{ push_subscriptions : ""
    users ||--o{ webhooks : ""
    events ||--o{ reminders : ""
    users ||--o{ reminders : ""
    reminders ||--o{ reminder_deliveries : ""
    users |o--o{ audit_logs : "actor_id nullable"
    users |o--o{ system_settings : "updated_by"

    users { uuid id PK }
    events { uuid id PK }

    notifications {
        uuid id PK
        uuid user_id FK
        notification_type type "EVENT_REMINDER / INVITED_TO_EVENT / INVITED_TO_NOTE / BOOKING_PENDING / BOOKING_ACCEPTED / BOOKING_DECLINED / BOOKING_PROPOSED / BOOKING_CANCELLED / ACCESS_CHANGED / NEW_COMMENT / MENTION / SECURITY_ALERT"
        text title
        text body
        jsonb data "resourceType, resourceId, eventId, bookingId..."
        bool is_security "default false"
        bool is_read "default false"
        timestamptz read_at "nullable"
        text dedupe_key UK "nullable, chống gửi trùng"
        timestamptz created_at
        timestamptz expires_at "nullable"
    }
    notification_preferences {
        uuid id PK
        uuid user_id FK
        notification_type type
        notification_channel channel "IN_APP / EMAIL / PUSH / TELEGRAM / ZALO"
        bool is_enabled "default true"
        timestamptz created_at
        timestamptz updated_at
    }
    push_subscriptions {
        uuid id PK
        uuid user_id FK
        text endpoint UK
        text p256dh
        bytea auth_secret "mã hóa"
        varchar platform "WEB / IOS / ANDROID"
        text device_name
        bool is_active "default true"
        smallint failure_count "default 0"
        timestamptz last_success_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    webhooks {
        uuid id PK
        uuid user_id FK
        webhook_provider provider "TELEGRAM / ZALO"
        bytea config_ciphertext "URL/bot token mã hóa"
        bytea config_iv
        bytea config_tag
        varchar target_host "để hiển thị, đã allowlist"
        text events_list "text[] loại thông báo"
        bool is_active "default true"
        text last_error "nullable"
        timestamptz last_delivery_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    reminders {
        uuid id PK
        uuid event_id FK
        uuid user_id FK
        int offset_minutes ">= 0; vd 1440, 60, 15, 5"
        bool is_enabled "default true"
        timestamptz created_at
        timestamptz updated_at
    }
    reminder_deliveries {
        uuid id PK
        uuid reminder_id FK
        text occurrence_key "khóa lần lặp"
        timestamptz fire_at
        text dedupe_key UK
        delivery_status status "SCHEDULED / SENT / SKIPPED / FAILED"
        smallint attempts "default 0"
        text job_id "nullable"
        timestamptz sent_at "nullable"
        text last_error "nullable"
        timestamptz created_at
        timestamptz updated_at
    }
    audit_logs {
        uuid id PK
        uuid actor_id FK "nullable (hệ thống/guest)"
        global_role actor_role "nullable"
        text action "vd note.update, share_link.revoke, auth.login"
        varchar resource_type "nullable"
        uuid resource_id "nullable"
        uuid target_user_id "nullable"
        jsonb changes "before/after đã ẩn secrets"
        inet ip_address
        text user_agent
        text request_id
        timestamptz created_at
    }
    system_settings {
        text key PK
        jsonb value
        uuid updated_by FK
        timestamptz created_at
        timestamptz updated_at
    }
```

**Ràng buộc & index chính**

- `notifications`: UNIQUE `dedupe_key`; index `(user_id, is_read, created_at DESC)`, `(user_id, created_at DESC)`.
- `notification_preferences`: UNIQUE `(user_id, type, channel)`.
- `push_subscriptions`: index `(user_id) WHERE is_active`.
- `webhooks`: CHECK `provider IN ('TELEGRAM','ZALO')`; `events` GIN index; index `(user_id)`.
- `reminders`: UNIQUE `(event_id, user_id, offset_minutes)`; CHECK `offset_minutes >= 0`; index `(user_id)`.
- `reminder_deliveries`: UNIQUE `dedupe_key` (`reminderId:occurrenceKey:fireAt`); index `(status, fire_at) WHERE status = 'SCHEDULED'`; index `(reminder_id)`.
- `audit_logs`: append-only (trigger + revoke); index `(created_at DESC)`, `(actor_id, created_at DESC)`, `(resource_type, resource_id, created_at DESC)`, `(target_user_id)`, GIN `(changes)`.
- `system_settings`: khóa seed: `registration_enabled`, `public_share_links_enabled`, `trash_retention_days` (30), `default_storage_quota_bytes` (1 GiB), `max_file_size_bytes` (25 MiB), `allowed_mime_types`, `embed_domains_allowlist`, `webhook_allowed_hosts`.

---

## 3. Cấu trúc thư mục

```text
cadence/
├─ apps/
│  ├─ api/                                  # NestJS
│  │  ├─ src/
│  │  │  ├─ main.ts                         # bootstrap: helmet, CORS allowlist, cookie, prefix /api/v1, OpenAPI
│  │  │  ├─ app.module.ts
│  │  │  ├─ common/
│  │  │  │  ├─ errors/                      # ApiError, error-codes.ts, all-exceptions.filter.ts, zod-error.mapper.ts
│  │  │  │  ├─ interceptors/                # request-id, structured-log (che secrets), origin-check, csrf, response
│  │  │  │  ├─ decorators/                  # @Public, @CurrentUser, @RequirePermission, @RequireGlobalRole, @IdempotencyKey
│  │  │  │  ├─ guards/                      # jwt-auth.guard, global-role.guard, resource-access.guard, csrf.guard
│  │  │  │  └─ utils/                       # ua-parser, ip, csv, cursor, time
│  │  │  ├─ infra/
│  │  │  │  ├─ prisma/                      # PrismaService, transaction helper, raw SQL runner
│  │  │  │  ├─ redis/                       # RedisService, rate-limit.service (sliding window), cache, session-status
│  │  │  │  ├─ queue/                       # BullMQ producers (email, reminder, trash-purge, booking-expire, push, webhook, export)
│  │  │  │  ├─ storage/                     # S3Service, presign, magic-bytes check
│  │  │  │  ├─ mail/                        # MailerService + template render
│  │  │  │  ├─ crypto/                      # argon2, aes-gcm, token hash, totp, otp, random
│  │  │  │  └─ telemetry/                   # pino logger, health controller (/healthz, /readyz), metrics
│  │  │  ├─ modules/
│  │  │  │  ├─ auth/                        # register, login, sessions, refresh, verify-email, otp, oauth, totp, password
│  │  │  │  ├─ users/                       # /me, preferences, sessions, login-logs, export, delete, avatar, email/phone change
│  │  │  │  ├─ rbac/                        # permission.service.ts, effective-permission.ts, resource-access.guard.ts
│  │  │  │  ├─ sharing/                     # members, invites, share-links, public-share, guest-session
│  │  │  │  ├─ folders/
│  │  │  │  ├─ notes/                       # CRUD, autosave, move, state, versions, lock, import/export, link-preview
│  │  │  │  ├─ templates/
│  │  │  │  ├─ tags/
│  │  │  │  ├─ attachments/
│  │  │  │  ├─ search/
│  │  │  │  ├─ comments/
│  │  │  │  ├─ calendars/
│  │  │  │  ├─ events/                      # recurrence engine, exceptions, rsvp, reminders, note links, privacy serializer
│  │  │  │  ├─ booking/                     # availability, booking-types, bookings, slots, conflict, workflow, public-booking
│  │  │  │  ├─ notifications/
│  │  │  │  ├─ webhooks/                    # telegram/zalo adapters + ssrf guard
│  │  │  │  ├─ admin/                       # dashboard, users, settings, jobs
│  │  │  │  ├─ audit/
│  │  │  │  └─ realtime/                    # Hocuspocus server + Redis revocation (Phase 3)
│  │  │  └─ test/                           # *.spec.ts (unit), *.int-spec.ts (Supertest + DB thật)
│  │  ├─ package.json, tsconfig.json, nest-cli.json, vitest.config.ts, Dockerfile
│  ├─ worker/                               # BullMQ workers
│  │  ├─ src/
│  │  │  ├─ main.ts
│  │  │  ├─ queues.ts
│  │  │  ├─ jobs/email.job.ts, reminder.job.ts, trash-purge.job.ts, booking-expire.job.ts,
│  │  │  │        invite-expire.job.ts, push.job.ts, webhook.job.ts, export.job.ts
│  │  │  └─ lib/                            # permission re-check, dedupe lock, backoff helpers
│  │  ├─ package.json, Dockerfile
│  └─ web/                                  # Next.js App Router
│     ├─ src/
│     │  ├─ app/
│     │  │  ├─ (auth)/login, register, forgot-password, reset-password, verify-email, otp, oauth/callback, two-factor
│     │  │  ├─ (app)/notes, notes/[id], folders/[id], calendar, bookings, shared-with-me, settings/*, notifications
│     │  │  ├─ (public)/s/[token], booking/[slug]
│     │  │  ├─ admin/                       # dashboard, users, audit-logs, settings, jobs
│     │  │  ├─ layout.tsx, globals.css, manifest.ts, sw.ts
│     │  ├─ components/
│     │  │  ├─ ui/                          # button, dialog, toast, skeleton, empty-state, error-state
│     │  │  ├─ editor/                      # TipTap (toolbar, tables, checklist, code-block lowlight, markdown import/export)
│     │  │  ├─ calendar/                    # FullCalendar wrappers (day/week/month/year/list, drag/drop/resize)
│     │  │  ├─ booking/                     # slot picker, public booking wizard
│     │  │  ├─ comments/                    # thread, anchor highlight, mention picker
│     │  │  ├─ share/                       # ShareModal, share link manager, members
│     │  │  └─ notifications/
│     │  ├─ features/                       # hooks + API calls theo phân hệ (TanStack Query)
│     │  ├─ lib/                            # api-client (fetch + CSRF + refresh single-flight), query-client, i18n, tz, ws
│     │  ├─ i18n/vi.json, en.json
│     │  └─ styles/
│     ├─ public/                            # icons, push handler
│     ├─ package.json, next.config.ts, tailwind config, Dockerfile
├─ packages/
│  ├─ shared/
│  │  ├─ src/
│  │  │  ├─ permissions/actions.ts, matrix.ts, can.ts, can.test.ts
│  │  │  ├─ schemas/                        # auth, users, folders, notes, versions, attachments, sharing, comments,
│  │  │  │                                  # calendars, events, recurrence, availability, booking, notifications, admin, search
│  │  │  ├─ constants/                      # error codes, limits, defaults, rrule presets, notification types
│  │  │  ├─ sanitize/                       # tiptap-whitelist.ts, html.ts, markdown.ts
│  │  │  └─ utils/                          # tz, recurrence-presets, format
│  │  └─ package.json, tsconfig.json, vitest.config.ts
│  └─ db/
│     ├─ prisma/schema.prisma               # mô hình bảng (không dùng prisma migrate; migration là SQL thô)
│     ├─ migrations/                        # 0001_extensions, 0002_auth, ... (raw SQL, chạy bằng runner SQL)
│     ├─ sql/                               # functions (f_unaccent, search trigger, folder cycle/depth), triggers, exclusion constraints
│     ├─ seed/seed.ts, fixtures/
│     └─ package.json
├─ tests/
│  ├─ e2e/                                  # Playwright: luồng chính, public share, booking, responsive, a11y
│  └─ security/                             # IDOR matrix, XSS payloads, rate limit, refresh reuse, slot race
├─ docker/                                  # Dockerfile web/api/worker, pg backup/restore scripts, mailpit config
├─ docs/00-thiet-ke.md, runbook.md, openapi.md
├─ .github/workflows/ci.yml                 # lint, typecheck, unit, integration (Postgres+Redis services), e2e
├─ docker-compose.yml                       # postgres, redis, minio, mailpit, api, worker, web
├─ .env.example, .nvmrc, package.json, pnpm-workspace.yaml, pnpm-lock.yaml, README.md
```

---

## 4. API endpoints

**Quy ước chung**

- Prefix `/api/v1`. Ngoài prefix: `GET /healthz`, `GET /readyz`; OpenAPI: `GET /api/v1/openapi.json`, Swagger UI `/api/docs` (tắt ở production).
- Xác thực: cookie `access_token` (JWT 15 phút) + `refresh_token` (30 ngày, HttpOnly/Secure/SameSite=Lax). Mọi request **thay đổi dữ liệu** (POST/PUT/PATCH/DELETE) yêu cầu header `X-CSRF-Token` (double-submit, gắn phiên) **và** kiểm tra `Origin` thuộc allowlist. Cookie `csrf_token` không HttpOnly để FE đọc. Refresh token xoay vòng mỗi lần dùng; phát hiện token cũ → thu hồi cả `family_id`.
- Sau mỗi request xác thực, hệ thống kiểm tra trạng thái phiên trong Redis (revoked / user bị khóa / `password_changed_at` mới hơn `iat`) → 401 ngay.
- Danh sách: `?cursor=&limit=` (mặc định 20, tối đa 100) → `{ items, nextCursor }`.
- Ghi chú optimistic lock: `PATCH /notes/:id` nhận `version`; sai → `409 { code: "VERSION_CONFLICT", details: { currentVersion } }`.
- Lỗi chung áp dụng mọi endpoint (không lặp lại trong bảng): `400 VALIDATION_ERROR`, `401 UNAUTHENTICATED/TOKEN_EXPIRED`, `500 INTERNAL_ERROR`; `429 RATE_LIMITED` ở các endpoint có rate limit; mọi endpoint tài nguyên trả `404 NOT_FOUND` khi không có quyền xem.
- Ký hiệu quyền: `Public` (không cần đăng nhập), `Auth` (mọi user đã đăng nhập), `Guest` (cookie phiên guest theo token), `VIEWER/COMMENTER/EDITOR/OWNER` = quyền hiệu lực trên tài nguyên, `ADMIN`, `SUPER_ADMIN`.

### 4.1 Auth — `/auth/*`

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| POST | `/auth/register` | Public | Email + mật khẩu (≥10 ký tự, chặn mật khẩu phổ biến), gửi email xác thực. `409 EMAIL_TAKEN`, `422 REGISTRATION_DISABLED`, `429` |
| POST | `/auth/login` | Public | Email/SĐT + mật khẩu. Nếu bật 2FA → `200 { twoFactorRequired, challengeToken }`. `401 INVALID_CREDENTIALS`, `403 ACCOUNT_LOCKED`, `429` |
| POST | `/auth/login/2fa` | Public + `challengeToken` | TOTP hoặc recovery code → tạo phiên. `401 INVALID_2FA_CODE`, `429` |
| POST | `/auth/logout` | Auth | Thu hồi phiên hiện tại, xóa cookie. `401` |
| POST | `/auth/refresh` | Refresh cookie + CSRF | Xoay vòng refresh token, cấp access token mới. `401 REFRESH_REUSE_DETECTED` (đã thu hồi cả chuỗi) |
| GET | `/auth/csrf` | Public | Cấp/refresh CSRF token + cookie. `—` |
| POST | `/auth/verify-email` | Public (token) | Xác thực email. `400 TOKEN_INVALID_OR_EXPIRED` |
| POST | `/auth/verify-email/resend` | Public + rate limit | Gửi lại email xác thực (luôn `202`). `429` |
| POST | `/auth/otp/request` | Public + rate limit (IP + SĐT) | Gửi OTP 6 số (login/register/verify). `202` (không lộ SĐT tồn tại), `429 OTP_COOLDOWN` |
| POST | `/auth/otp/verify` | Public + rate limit | Xác thực OTP → phiên hoặc 2FA challenge. `400 OTP_INVALID`, `429 OTP_MAX_ATTEMPTS` |
| GET | `/auth/oauth/:provider` | Public | Redirect nhà cung cấp (`state` + PKCE S256, lưu Redis). `400 UNSUPPORTED_PROVIDER` |
| GET | `/auth/oauth/:provider/callback` | Public | Kiểm tra `state`, đổi code (kèm `code_verifier`), đăng ký/đăng nhập/liên kết theo A12, 2FA challenge nếu bật. `400 OAUTH_STATE_INVALID`, `409 ACCOUNT_LINK_REQUIRED` |
| POST | `/auth/oauth/:provider/link` | Auth | Bắt đầu liên kết provider (trả URL authorize có state/PKCE bind user). `409 IDENTITY_ALREADY_LINKED` |
| DELETE | `/auth/oauth/:provider` | Auth | Hủy liên kết. `422 LAST_LOGIN_METHOD` |
| POST | `/auth/password/forgot` | Public + rate limit | Luôn `202` (không tiết lộ email tồn tại). `429` |
| POST | `/auth/password/reset` | Public (token 1 lần, 15 phút) | Đặt mật khẩu mới, thu hồi mọi phiên. `400 TOKEN_INVALID_OR_EXPIRED`, `422 WEAK_PASSWORD` |
| POST | `/auth/password/change` | Auth | Mật khẩu hiện tại + mới, thu hồi mọi phiên khác. `401 INVALID_CREDENTIALS` |
| POST | `/auth/2fa/setup` | Auth | Tạo secret mới + `otpauth://` URL (QR) — chưa bật. `409 TOTP_ALREADY_ENABLED` |
| POST | `/auth/2fa/enable` | Auth | Xác nhận mã 6 số → bật, trả 10 recovery codes (chỉ hiện 1 lần). `400 INVALID_2FA_CODE`, `409` |
| POST | `/auth/2fa/disable` | Auth + reauth (mật khẩu hoặc TOTP) | Tắt 2FA. `401 REAUTH_REQUIRED` |
| POST | `/auth/2fa/recovery-codes/regenerate` | Auth + reauth | Tạo lại 10 mã. `401 REAUTH_REQUIRED` |

### 4.2 Hồ sơ & tùy chọn — `/me/*`

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/me` | Auth | Hồ sơ + liên kết OAuth + trạng thái 2FA + quota đã dùng. |
| PATCH | `/me` | Auth | Sửa `displayName`, `avatarKey`. `400` |
| POST | `/me/avatar` | Auth | Presign hoặc multipart ảnh đại diện (kiểm tra MIME/quyền). `400`, `422` |
| DELETE | `/me/avatar` | Auth | Xóa avatar. |
| POST | `/me/email/change` | Auth | Gửi xác thực tới email mới. `409 EMAIL_TAKEN`, `429` |
| POST | `/me/email/verify` | Auth | Xác nhận token → đổi email, `email_verified_at`. `400` |
| POST | `/me/phone/change` | Auth | Gửi OTP tới SĐT mới. `409 PHONE_TAKEN`, `429` |
| POST | `/me/phone/verify` | Auth | Xác nhận OTP → đổi SĐT. `400 OTP_INVALID`, `429` |
| GET | `/me/sessions` | Auth | Danh sách phiên (`device_name`, `browser`, `os`, `ip_address`, `last_active_at`, `isCurrent`). |
| DELETE | `/me/sessions/:id` | Auth (chủ phiên) | Thu hồi 1 phiên (404 nếu không phải của mình). |
| DELETE | `/me/sessions` | Auth | Thu hồi mọi phiên khác phiên hiện tại. |
| GET | `/me/login-logs` | Auth | Lịch sử đăng nhập của mình (cursor). |
| GET | `/me/preferences` | Auth | Tùy chọn hiển thị + giờ yên tĩnh. |
| PATCH | `/me/preferences` | Auth | `timezone`, `locale`, `timeFormat`, `dateFormat`, `weekStart`, `theme`, `quietHours*`, `defaultReminderOffsets`. `400 INVALID_TIMEZONE` |
| GET | `/me/notification-preferences` | Auth | Ma trận `type × channel`. |
| PATCH | `/me/notification-preferences` | Auth | Bật/tắt hàng loạt (không tắt được thông báo bảo mật). |
| GET | `/me/shared-with-me` | Auth | Folder/note/calendar được chia sẻ (kèm role, owner). |
| POST | `/me/export` | Auth | Tạo job xuất dữ liệu cá nhân (ZIP JSON + Markdown). `202`, `409 EXPORT_IN_PROGRESS`, `429` |
| GET | `/me/export/:jobId` | Auth | Trạng thái + URL tải signed ngắn hạn. `404` |
| DELETE | `/me` | Auth + reauth | Xóa tài khoản; `422 OWNERSHIP_TRANSFER_REQUIRED` kèm danh sách tài nguyên đang chia sẻ chưa chuyển quyền. Thu hồi phiên, ẩn dữ liệu, xóa sau N ngày (worker). |
| GET | `/me/notifications/stream` | Auth | SSE nhận thông báo in-app (Phase 3). |
| POST | `/me/push-subscriptions` | Auth | Đăng ký Web Push (Phase 3). `400` |
| DELETE | `/me/push-subscriptions/:id` | Auth | Hủy đăng ký. `404` |
| GET | `/me/webhooks` | Auth | Danh sách webhook (Phase 3). |
| POST | `/me/webhooks` | Auth | Tạo webhook Telegram/Zalo (SSRF check, allowlist host). `422 INVALID_WEBHOOK_URL` |
| PATCH | `/me/webhooks/:id` | Auth | Sửa/bật/tắt. `404`, `422` |
| DELETE | `/me/webhooks/:id` | Auth | Xóa. `404` |
| POST | `/me/webhooks/:id/test` | Auth | Gửi thử (qua queue). `202`, `429` |

### 4.3 Folder, Note, Version, Lock, Tag, Template, Attachment, Search

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/folders` | Auth | Cây folder user có quyền xem (kèm role hiệu lực, đánh dấu `trashed`). |
| POST | `/folders` | Auth; `parentId` → EDITOR trên parent | Tạo folder. `422 FOLDER_DEPTH_EXCEEDED` / `FOLDER_CYCLE` |
| GET | `/folders/:id` | VIEWER | Chi tiết folder. `404` |
| PATCH | `/folders/:id` | EDITOR | Đổi tên/màu/icon/sortOrder. `404`, `409 DUPLICATE_NAME` |
| DELETE | `/folders/:id` | OWNER (hoặc EDITOR nếu là folder con theo A7) | Xóa mềm cả cây con. `403` |
| POST | `/folders/:id/restore` | OWNER | Khôi phục cây con. `409 PARENT_DELETED` |
| DELETE | `/folders/:id/permanent` | OWNER | Xóa vĩnh viễn + file đính kèm. `409` nếu chưa ở thùng rác |
| GET | `/folders/:id/move-impact?to=` | EDITOR nguồn + đích | Danh sách user mất/thêm quyền xem (cảnh báo trước khi di chuyển). |
| POST | `/folders/:id/move` | EDITOR nguồn + đích | Di chuyển (1 transaction, kiểm tra vòng lặp/độ sâu). `409`, `422` |
| GET | `/notes` | Auth | Danh sách note được xem (lọc `folderId`, `tagId`, `pinned`, `favorite`, `archived`, `trashed`, cursor). Không trả `contentJson`; note khóa chỉ trả metadata an toàn. |
| POST | `/notes` | Auth; `folderId` → EDITOR trên folder | Tạo note (creator được grant OWNER tường minh theo A6). `404`, `422` |
| GET | `/notes/:id` | VIEWER (và đã unlock nếu note khóa) | Nội dung note. `403 NOTE_LOCKED` (không kèm nội dung), `404` |
| PATCH | `/notes/:id` | EDITOR (và đã unlock nếu khóa) | Auto-save/sửa `title`, `contentJson`, `viewerDownloadEnabled`, `version`. `409 VERSION_CONFLICT`, `403 NOTE_LOCKED` |
| PUT | `/notes/:id/state` | VIEWER | Pin/favorite/archive của riêng user. |
| DELETE | `/notes/:id` | OWNER, hoặc EDITOR nếu note là item con theo A7 | Xóa mềm. `403` |
| POST | `/notes/:id/restore` | OWNER | Khôi phục. `409 FOLDER_DELETED` |
| DELETE | `/notes/:id/permanent` | OWNER | Xóa vĩnh viễn + file + versions + comments. `409` |
| GET | `/notes/:id/move-impact?to=` | EDITOR nguồn + đích | Cảnh báo thay đổi người được xem. |
| POST | `/notes/:id/move` | EDITOR nguồn + đích | Di chuyển. `409`, `422` |
| GET | `/notes/:id/versions` | VIEWER + đã unlock | Lịch sử phiên bản (cursor). `403 NOTE_LOCKED` |
| GET | `/notes/:id/versions/:versionId` | VIEWER + đã unlock | Xem 1 phiên bản. `404` |
| POST | `/notes/:id/versions` | EDITOR + đã unlock | "Lưu mốc" (snapshot thủ công). `403` |
| GET | `/notes/:id/versions/diff?from=&to=` | VIEWER + đã unlock | Diff text/JSON. `400`, `404` |
| POST | `/notes/:id/versions/:versionId/rollback` | EDITOR + đã unlock | Rollback (tạo version mới, `version++`). `409 VERSION_CONFLICT` |
| POST | `/notes/:id/lock` | OWNER + đã unlock (nếu đang khóa) | Đặt PIN/mật khẩu khóa. `409 ALREADY_LOCKED`, `422 WEAK_PIN` |
| POST | `/notes/:id/unlock` | VIEWER | Mở khóa 10 phút cho phiên. `401` (sai, còn lượt), `429 NOTE_LOCK_LOCKED_OUT` |
| DELETE | `/notes/:id/lock` | OWNER + đã unlock + reauth | Gỡ khóa. `401 REAUTH_REQUIRED` |
| PUT | `/notes/:id/tags` | EDITOR | Đặt tag (chỉ thêm/bỏ tag do mình sở hữu, giữ tag người khác). `422` |
| POST | `/notes/:id/export?format=md\|json\|html` | VIEWER + đã unlock | Xuất file (HTML/Markdown đã sanitize). `403 NOTE_LOCKED` |
| POST | `/notes/import` | Auth; vào folder → EDITOR | Import Markdown → note mới. `400 UNSUPPORTED_CONTENT`, `422` |
| POST | `/notes/:id/convert-to-template` | OWNER + đã unlock | Lưu note thành template cá nhân. `403` |
| GET | `/notes/:id/attachments` | VIEWER | Danh sách file đính kèm (metadata + `canDownload`). |
| POST | `/notes/:id/attachments/presign` | EDITOR | Kiểm tra MIME/extension/size/quota → trả `attachmentId` + presigned PUT. `422 FILE_TOO_LARGE`, `422 UNSUPPORTED_FILE_TYPE`, `403 QUOTA_EXCEEDED` |
| POST | `/notes/:id/attachments/:attachmentId/complete` | EDITOR | Server xác minh magic bytes, chặn executable, ghi READY + cộng quota. `422 FILE_TYPE_MISMATCH / EXECUTABLE_BLOCKED` |
| GET | `/attachments/:id/download` | VIEWER (+ `viewerDownloadEnabled` nếu không phải OWNER/EDITOR/COMMENTER; note khóa → đã unlock) | Trả URL signed GET ngắn hạn. `403 DOWNLOAD_FORBIDDEN`, `404` |
| DELETE | `/attachments/:id` | EDITOR | Xóa mềm file, trừ quota khi purge. `404` |
| POST | `/link-preview` | Auth | Lấy metadata link (SSRF guard, timeout, allowlist scheme). `422 URL_NOT_ALLOWED` |
| GET | `/tags` | Auth | Tag của mình + tag xuất hiện trên note mình xem. |
| POST | `/tags` | Auth | Tạo tag (tên, màu). `409 DUPLICATE_TAG` |
| PATCH | `/tags/:id` | Auth (chủ tag) | Đổi tên/màu. `404`, `409` |
| DELETE | `/tags/:id` | Auth (chủ tag) | Xóa tag, gỡ khỏi mọi note. |
| GET | `/templates` | Auth | Template hệ thống + cá nhân (lọc `category`). |
| POST | `/templates` | Auth | Tạo template cá nhân. |
| GET | `/templates/:id` | Auth (cá nhân của mình hoặc hệ thống) | Chi tiết. `404` |
| PATCH | `/templates/:id` | Auth (chủ template cá nhân) | Sửa. `403 TEMPLATE_READONLY` (hệ thống) |
| DELETE | `/templates/:id` | Auth (chủ template cá nhân) | Xóa. `403` |
| POST | `/templates/:id/use` | Auth; vào folder → EDITOR | Tạo note từ template. `404` |
| GET | `/search` | Auth | `q`, `folderId`, `tagId`, `authorId`, `createdFrom/To`, `updatedFrom/To`, `pinned`, `archived`, `locked`, `cursor`. `tsvector simple + unaccent + pg_trgm`, chỉ note có quyền xem, loại note khóa; trả excerpt (không trả nội dung đầy đủ). `400` |

### 4.4 Chia sẻ tài nguyên, lời mời, public share link

`{type}` ∈ `folders | notes | calendars`.

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/resources/:type/:id/members` | OWNER | Danh sách thành viên (cursor). |
| POST | `/resources/:type/:id/members` | OWNER | Mời theo email/role: email có tài khoản → thêm grant (thông báo); chưa có → tạo `invites` PENDING 7 ngày (gửi email). `409 ALREADY_MEMBER`, `409 INVITE_PENDING`, `422` |
| PATCH | `/resources/:type/:id/members/:memberId` | OWNER | Đổi role (không hạ OWNER tường minh của chính mình; dùng transfer). `422 CANNOT_CHANGE_OWNER`, `404` |
| DELETE | `/resources/:type/:id/members/:memberId` | OWNER | Gỡ quyền (thu hồi phiên realtime ngay). `422` |
| GET | `/resources/:type/:id/mentionable-users?q=` | VIEWER (note khóa: EDITOR + đã unlock) | Gợi ý `@mention` — chỉ user có quyền xem tài nguyên. |
| POST | `/resources/:type/:id/transfer-ownership` | OWNER | `{ userId, oldOwnerAction: "EDITOR" \| "LEAVE" }` — 1 transaction. `422 TARGET_NOT_MEMBER`, `422` |
| GET | `/resources/:type/:id/activity` | VIEWER | Nhật ký hoạt động tài nguyên (từ audit_logs, ẩn dữ liệu nhạy cảm; cursor). |
| GET | `/resources/:type/:id/share-links` | OWNER | Danh sách link (không trả token; chỉ `id`, permission, hasPassword, expiresAt, isRevoked, accessCount). |
| POST | `/resources/:type/:id/share-links` | OWNER | Tạo link (permission, password?, expiresAt?, allowAttachmentDownload?). Trả token **một lần**. `403 PUBLIC_LINKS_DISABLED`, `409 SHARE_LINK_EXISTS` |
| PATCH | `/share-links/:id` | OWNER tài nguyên | Đổi permission/mật khẩu/hạn/cho tải file. `404`, `422` |
| DELETE | `/share-links/:id` | OWNER tài nguyên | Thu hồi. |
| POST | `/share-links/:id/reveal` | OWNER tài nguyên | Giải mã token để copy lại link (ghi audit). `404` |
| GET | `/resources/:type/:id/invites` | OWNER | Danh sách lời mời (PENDING/EXPIRED/REVOKED/ACCEPTED). |
| POST | `/invites/:id/resend` | OWNER tài nguyên | Gửi lại + gia hạn 7 ngày. `409 INVITE_NOT_PENDING`, `429` |
| DELETE | `/invites/:id` | OWNER tài nguyên | Thu hồi lời mời. `404` |
| GET | `/invites/:token` | Public (token) | Xem lời mời (tên tài nguyên, role, email che bớt). `404` |
| POST | `/invites/:token/accept` | Auth + email đã xác thực khớp | Kích hoạt grant. `403 EMAIL_VERIFY_REQUIRED`, `403 EMAIL_MISMATCH`, `404` (hết hạn/thu hồi) |
| GET | `/public/s/:token` | Guest | Metadata link + tài nguyên (permission, `passwordRequired`, hạn). `404` nếu không tồn tại/thu hồi/hết hạn/tắt toàn hệ thống; `401 SHARE_LINK_PASSWORD_REQUIRED` |
| POST | `/public/s/:token/unlock` | Guest + rate limit (IP + link) | Nhập mật khẩu → cookie guest ngắn hạn. `401 INVALID_LINK_PASSWORD`, `429` |
| GET | `/public/s/:token/content` | Guest (VIEW+) | Nội dung note (nếu link gắn note). Không bao giờ trả versions/members. |
| GET | `/public/s/:token/items` | Guest (VIEW+) | Nếu link gắn folder: cây note con được phép xem. |
| GET | `/public/s/:token/attachments/:attachmentId/download` | Guest (VIEW+) + `allowAttachmentDownload` | URL signed GET. `403`, `404` |
| GET | `/public/s/:token/comments` | Guest (VIEW+) | Bình luận (ẩn bình thị đã hide; không lộ email). |
| POST | `/public/s/:token/comments` | Guest (COMMENT/EDIT) + `guestName` bắt buộc | Thêm bình luận; rate limit. `400 GUEST_NAME_REQUIRED`, `429` |
| PATCH | `/public/s/:token/comments/:commentId` | Guest sở hữu bình luận (cùng guest token) | Sửa của mình. `403`, `404` |
| DELETE | `/public/s/:token/comments/:commentId` | Guest sở hữu bình luận | Xóa mềm của mình. `403`, `404` |

### 4.5 Bình luận (người dùng đã đăng nhập)

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/comments?resourceType=NOTE\|EVENT&resourceId=&status=&cursor=` | VIEWER tài nguyên | Cây bình luận (reply lồng 1 cấp). Note khóa → `403 NOTE_LOCKED`. Event PRIVATE → `404`. |
| POST | `/comments` | NOTE: COMMENTER+ (note khóa: EDITOR+ đã unlock); EVENT: COMMENTER+ trên calendar | Tạo bình luận/trả lời, kèm anchor vùng chọn (note). `422 INVALID_ANCHOR`, `404` |
| PATCH | `/comments/:id` | Tác giả | Sửa nội dung → gắn `edited_at`. `403` |
| DELETE | `/comments/:id` | Tác giả | Xóa mềm. `403` |
| POST | `/comments/:id/resolve` | COMMENTER+ tài nguyên | Đánh dấu đã giải quyết. |
| POST | `/comments/:id/reopen` | COMMENTER+ tài nguyên | Mở lại. |
| POST | `/comments/:id/hide` | OWNER tài nguyên | Ẩn bình luận vi phạm. `403` |
| POST | `/comments/:id/unhide` | OWNER tài nguyên | Bỏ ẩn. `403` |

### 4.6 Lịch, sự kiện, liên kết, nhắc

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/calendars` | Auth | Calendar sở hữu + được chia sẻ (kèm role, privacy). |
| POST | `/calendars` | Auth | Tạo calendar. `422 INVALID_TIMEZONE` |
| GET | `/calendars/:id` | VIEWER (BUSY_ONLY: chỉ thông tin calendar, không event) | `404` |
| PATCH | `/calendars/:id` | OWNER | Tên, màu, timezone, `defaultVisibility`. |
| DELETE | `/calendars/:id` | OWNER | Xóa mềm calendar + events (purge worker). `409` nếu còn booking active? (booking thuộc host, không chặn) |
| GET | `/events?from=&to=&tz=&calendarIds=` | Auth (lọc theo từng calendar được xem) | Mở rộng lặp trong `[from, to)` (cap 1.000 occurrence), áp privacy: FULL chi tiết, BUSY_ONLY chỉ `{busy, startAt, endAt, isAllDay}`, PRIVATE loại bỏ. `400 RANGE_TOO_LARGE` |
| POST | `/events` | EDITOR trên calendar | Tạo event đơn/lặp (rrule, dtstart local + tz, attendees, reminders). `422 INVALID_RECURRENCE`, `422 END_BEFORE_START`, `400 INVALID_TIMEZONE` |
| GET | `/events/:id?occurrence=` | VIEWER trên calendar (event PRIVATE → chỉ OWNER) | Chi tiết event/occurrence. `404` |
| PATCH | `/events/:id?scope=single\|following\|all&occurrence=` | EDITOR (+ event không PRIVATE) | Sửa. `409` xung đột version? (dùng `updatedAt`/`version`), `422` |
| DELETE | `/events/:id?scope=...&occurrence=` | EDITOR (event PRIVATE: OWNER) | Xóa mềm/exception; cập nhật job nhắc. |
| POST | `/events/:id/rsvp` | Attendee (user) có quyền xem event | `ACCEPTED/DECLINED/TENTATIVE`. `404` |
| GET | `/events/:id/attendees` | VIEWER, FULL_DETAILS | Danh sách attendee. BUSY_ONLY/PRIVATE → `404` |
| GET | `/events/:id/reminders` | VIEWER, FULL_DETAILS | Mốc nhắc của chính mình. |
| PUT | `/events/:id/reminders` | VIEWER, FULL_DETAILS | `{ offsets: number[] }` (mặc định 1440/60/15/5; bỏ phần tử = hủy job). |
| GET | `/events/:id/notes` | VIEWER | Chỉ trả các note **user có quyền xem** (note khóa/không quyền bị loại hoàn toàn khỏi response). |
| POST | `/events/:id/notes` | EDITOR event **và** VIEWER note | Tạo liên kết 2 chiều. `404` nếu không xem note. |
| DELETE | `/events/:id/notes/:noteId` | EDITOR event hoặc EDITOR note | Gỡ liên kết. `404` |

### 4.7 Availability, Booking Type, Booking, Public Booking

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/availability` | Auth | Rules + overrides của mình (kèm timezone). |
| PUT | `/availability/rules` | Auth | Thay thế toàn bộ rules (validate không chồng lấn trong cùng ngày). `422 OVERLAPPING_RULES` |
| POST | `/availability/rules` | Auth | Thêm rule. `422` |
| PATCH | `/availability/rules/:id` | Auth (chủ) | Sửa rule. `404`, `422` |
| DELETE | `/availability/rules/:id` | Auth (chủ) | Xóa rule. |
| GET | `/availability/overrides?from=&to=` | Auth | Danh sách ngoại lệ ngày. |
| POST | `/availability/overrides` | Auth | Thêm ngày nghỉ/giờ thêm. `422` |
| PATCH | `/availability/overrides/:id` | Auth (chủ) | Sửa. `404` |
| DELETE | `/availability/overrides/:id` | Auth (chủ) | Xóa. |
| GET | `/booking-types` | Auth | Booking type của mình (cursor). |
| POST | `/booking-types` | Auth | Tạo (duration 15/30/60, buffer, min/max notice, approvalMode, slug). `409 SLUG_TAKEN`, `422` |
| GET | `/booking-types/:id` | OWNER | Chi tiết. `404` |
| PATCH | `/booking-types/:id` | OWNER | Sửa. `409 SLUG_TAKEN` |
| DELETE | `/booking-types/:id` | OWNER | Xóa mềm (ngừng nhận booking mới). `409 ACTIVE_BOOKINGS_EXIST` |
| GET | `/bookings?status=&from=&to=&bookingTypeId=&cursor=` | Auth (host sở hữu) | Danh sách booking của host. |
| GET | `/bookings/:id` | Host sở hữu | Chi tiết. `404` |
| POST | `/bookings/:id/accept` | Host | `PENDING`/`PROPOSE_NEW_TIME` (khách đồng ý) → `ACCEPTED`. `409` (slot bị chiếm), `422 INVALID_STATE` |
| POST | `/bookings/:id/decline` | Host | → `DECLINED` + lý do; nhả slot. `422` |
| POST | `/bookings/:id/propose-time` | Host | → `PROPOSE_NEW_TIME` (newStart, lý do); giữ/kiểm tra slot mới. `409 SLOT_TAKEN`, `422` |
| POST | `/bookings/:id/cancel` | Host | → `CANCELLED`; nhả slot; thông báo khách. `422` |
| GET | `/public/booking/:slug` | Public + rate limit | Thông tin booking type đang hoạt động (mô tả, thời lượng, timezone host, chính sách). `404` |
| GET | `/public/booking/:slug/slots?from=&to=&tz=` | Public + rate limit | Slot trống theo timezone người đặt: trừ event bận (mọi event kể cả PRIVATE/BUSY_ONLY), booking `PENDING`/`ACCEPTED`, buffer, date overrides, min notice, max days ahead. `400`, `429` |
| POST | `/public/booking/:slug/book` | Public + `Idempotency-Key` + rate limit | Tạo booking (`AUTO` → `ACCEPTED`, `MANUAL` → `PENDING` + `expires_at`), gửi email kèm link hủy/đổi giờ. `409 SLOT_TAKEN`, `422 SLOT_OUTSIDE_AVAILABILITY / TOO_SOON / TOO_FAR`, `429` |
| GET | `/public/booking/:token` | Guest token | Xem booking. `404` (sai/thu hồi) |
| POST | `/public/booking/:token/cancel` | Guest token | Khách hủy → `CANCELLED`, nhả slot. `422 INVALID_STATE` |
| POST | `/public/booking/:token/reschedule` | Guest token | Đổi giờ (tạo slot mới, giữ idempotency). `409 SLOT_TAKEN`, `422` |
| POST | `/public/booking/:token/proposal/accept` | Guest token | Chấp nhận giờ host đề xuất → `ACCEPTED` (kiểm tra trùng lại). `409 SLOT_TAKEN`, `422` |
| POST | `/public/booking/:token/proposal/decline` | Guest token | Từ chối → `CANCELLED`. `422` |

### 4.8 Thông báo & Quản trị

| Method | Endpoint | Quyền tối thiểu | Mô tả · lỗi riêng |
| --- | --- | --- | --- |
| GET | `/notifications?unread=&cursor=` | Auth | Hộp thư in-app của mình. |
| GET | `/notifications/unread-count` | Auth | Số chưa đọc (badge). |
| POST | `/notifications/:id/read` | Auth (chủ) | Đọc 1 thông báo. `404` |
| POST | `/notifications/read-all` | Auth | Đọc tất cả. |
| DELETE | `/notifications/:id` | Auth (chủ) | Xóa khỏi hộp thư. `404` |
| GET | `/admin/dashboard` | ADMIN | Số user (mới/hoạt động/bị khóa), số note/event/booking, dung lượng đã dùng, job lỗi. |
| GET | `/admin/users?q=&status=&role=&cursor=` | ADMIN | Tìm/lọc user (metadata). |
| POST | `/admin/users` | ADMIN | Tạo user + gửi link đặt mật khẩu. `409 EMAIL_TAKEN` |
| GET | `/admin/users/:id` | ADMIN | Hồ sơ metadata + quota + phiên (không nội dung). `404` |
| PATCH | `/admin/users/:id` | ADMIN | Sửa tên, ghi chú quản trị, trạng thái kích hoạt. `404` |
| POST | `/admin/users/:id/lock` | ADMIN | Khóa → thu hồi phiên ngay. `422` nếu là SUPER_ADMIN cuối cùng |
| POST | `/admin/users/:id/unlock` | ADMIN | Mở khóa. |
| POST | `/admin/users/:id/password-reset-link` | ADMIN | Gửi link reset mật khẩu (1 lần, 15 phút). `202`, `429` |
| POST | `/admin/users/:id/sessions/revoke-all` | ADMIN | Thu hồi mọi phiên. |
| PATCH | `/admin/users/:id/quota` | ADMIN | Đặt `storageQuotaBytes` riêng. `422 QUOTA_BELOW_USAGE` |
| PATCH | `/admin/users/:id/role` | SUPER_ADMIN | Cấp/thu hồi `ADMIN` (và `SUPER_ADMIN`). `422 LAST_SUPER_ADMIN` |
| GET | `/admin/audit-logs?actorId=&action=&resourceType=&resourceId=&from=&to=&cursor=` | ADMIN | Lọc audit log. |
| GET | `/admin/audit-logs/export.csv` | ADMIN | Xuất CSV (chống CSV injection, giới hạn kỳ xuất). `429` |
| GET | `/admin/settings` | ADMIN | Cấu hình hệ thống. |
| PATCH | `/admin/settings` | ADMIN | Sửa cấu hình (đăng ký tự do, public link, ngày giữ thùng rác, quota mặc định, loại file, allowlist). `422` |
| GET | `/admin/jobs?state=failed&queue=` | ADMIN | Job lỗi/đang chờ. |
| POST | `/admin/jobs/:id/retry` | ADMIN | Retry job. `404` |

---

## 5. Câu hỏi cần anh/chị duyệt / trả lời trước khi viết code

> Nếu anh/chị trả lời "OK tất cả", tôi triển khai theo đúng **đề xuất (mặc định)** ghi kèm.

1. **Môi trường chạy test thật (Q1):** Máy hiện không có Docker, pnpm, PostgreSQL, Redis. Chọn: (a) *Khuyến nghị:* anh/chị cài **Docker Desktop** (để `docker compose up` + test tích hợp bằng Postgres/Redis container) và tôi cài `pnpm` qua npm; (b) tôi tải **binary PostgreSQL 16 + Redis portable cho Windows** vào thư mục công cụ cục bộ và chạy test không cần Docker (Docker Compose vẫn viết đủ cho CI/ops); (c) anh/chị cung cấp sẵn Postgres/Redis.
2. **Node (Q2):** giữ Node `26.15.0` hay cài **Node 22 LTS**? *Đề xuất: Node 22 LTS* (NestJS/Next/Prisma/vitest ổn định hơn); nếu giữ 26 tôi vẫn pin `engines` và xử lý cảnh báo phát sinh.
3. **OTP production (Q3):** *Đề xuất:* chỉ triển khai `OtpProvider` + `MockOtpProvider` hoàn chỉnh (dùng dev/test), chưa có adapter nhà cung cấp thật. Nếu cần adapter thật, cho biết nhà cung cấp (Twilio / Vonage / eSMS / Firebase) và có credentials test không.
4. **Email (Q4):** SMTP + Mailpit (dev) qua BullMQ là đủ? *Đề xuất: có.*
5. **Booking (Q5):** *Đề xuất:* 1 host / 1 booking type; thời lượng chỉ 15/30/60 phút; slot `PENDING` giữ tới `min(created_at + 24h, start_at)`. Có cần đổi các mặc định này không?
6. **Note Lock (Q6):** *Đề xuất:* chấp nhận **PIN 4–8 chữ số hoặc mật khẩu ≥ 8 ký tự**; unlock cho phép xem **và sửa** (nếu role cho phép) trong 10 phút trên phiên hiện tại. Đúng ý chưa?
7. **Triển khai tên miền/cookie (Q7):** *Đề xuất:* web và API cùng site (ví dụ `app.example.com` + `api.example.com`, hoặc reverse proxy `/api` cùng origin) để dùng cookie `SameSite=Lax`. Nếu web/API khác site hoàn toàn thì phải `SameSite=None; Secure` — có cần không?
8. **Calendar & phạm vi (Q8):** *Đề xuất:* single-tenant, chỉ calendar cá nhân chia sẻ qua Resource RBAC, không có workspace/organization. Đúng chưa?
9. **Cách hiểu quy tắc (Q9):** xác nhận cách hiểu A6 (note trong folder có 2 OWNER hiệu lực) và A7 ("EDITOR chỉ xóa mềm item con": không được xóa mềm folder/note top-level nơi họ chỉ là EDITOR trực tiếp), và "chỉ OWNER thấy danh sách thành viên". Đúng chưa?
10. **Quy trình (Q10):** *Đề xuất:* làm tuần tự **Phase 1 → báo cáo PASS/FAIL → chờ duyệt → Phase 2 → Phase 3**; trong mỗi phase chia bước nhỏ theo module, mỗi bước có file tạo/sửa + code đầy đủ + lệnh chạy + test; cuối phase dừng chờ xác nhận. Đồng ý chứ?
11. **Ngôn ngữ lỗi (Q11):** *Đề xuất:* `message` theo `Accept-Language`/locale user (`vi` mặc định, `en`), `code` luôn cố định tiếng Anh. Đúng chưa?

---

## 6. Kế hoạch sau khi được duyệt (tóm tắt)

- **Phase 1 — MVP:** scaffold monorepo + `packages/db` (raw SQL migrations + seed) → `packages/shared` (Zod, permissions `can`, sanitize) → API nền (config, Prisma, Redis, lỗi chuẩn, logging, health) → Auth email/mật khẩu + phiên + refresh rotation + CSRF + `/me` → RBAC service + folders/notes/tags/auto-save/optimistic lock/trash → calendar/event đơn → admin cơ bản → web: đăng nhập, layout, notes, calendar → test: unit ma trận quyền, IDOR, auth, integration chạy thật.
- **Phase 2 — Collaboration:** OAuth, 2FA, chia sẻ/invite/share link, bình luận/mention, version history, recurring + exceptions, booking + availability + exclusion constraint + advisory lock, notification in-app + email, worker jobs (email, reminder, trash purge, booking expire) → test trùng slot 20 request, múi giờ/DST, kế thừa quyền.
- **Phase 3 — Advanced:** OTP điện thoại, push, webhook, note lock, templates, tìm kiếm nâng cao, realtime Yjs/Hocuspocus, dashboard/audit nâng cao, E2E Playwright toàn luồng.

**Đang dừng ở đây, chưa tạo mã nguồn — chờ anh/chị duyệt thiết kế và trả lời các câu hỏi mục 5.**