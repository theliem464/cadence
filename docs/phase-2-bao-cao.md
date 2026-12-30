# Báo cáo Phase 2 — Collaboration

Ngày kiểm chứng: 2026-12-30 · Phạm vi: **Phase 2 (Collaboration)** theo `docs/00-thiet-ke.md` và kế hoạch 3 phase.

> Quy ước: **PASS** = đã chạy test thật và thấy đúng · **PASS (một phần)** = phần cốt lõi đã test, phần còn lại ghi rõ · **Chưa kiểm chứng** = có code nhưng chưa chạy được trong môi trường này · **Chưa triển khai (Phase 3)**.

## 1. Kết quả tổng hợp (đã chạy thật)

| Hạng mục | Lệnh | Kết quả |
| --- | --- | --- |
| Shared unit tests | `pnpm --filter @cadence/shared test` | **179 / 179 PASS** (2 file: `can.test.ts` 170 + `recurrence.test.ts` 9) |
| API tests (Vitest + Supertest trên PostgreSQL 16 + Redis thật) | `pnpm --filter @cadence/api test` | **128 / 128 PASS** (13 file) |
| Web unit tests | `pnpm --filter @cadence/web test` | **46 / 46 PASS** (5 file) |
| Web typecheck | `pnpm --filter @cadence/web typecheck` | PASS (0 lỗi) |
| Web production build | `pnpm --filter @cadence/web build` | PASS (có thêm route `/s/[token]`, `/booking/[slug]`, `/booking/manage/[token]`, `/bookings`, `/shared`, `/invites/[token]`) |
| Build shared / db / api / worker | `pnpm --filter ... build` | PASS |
| Worker | `node apps/worker/dist/main.js --once` trên `cadence_dev` | PASS — log `maintenance.once` có thêm `expiredBookings`, `expiredInvites`; job mới: `booking-expire` mỗi phút, `invite-expire` mỗi 10 phút, `reminder-dispatch` mỗi phút |
| Migration mới | `pnpm --filter @cadence/db migrate` | PASS — áp dụng `0008_events_all_day_recurrence.sql` |
| HTTP smoke (API + web đã build, qua proxy `/api`) | script PowerShell | PASS — đăng ký → tạo note → tạo share link COMMENT → khách (không đăng nhập) lấy metadata/nội dung + bình luận qua proxy; các trang `/login`, `/notes`, `/bookings`, `/shared`, `/calendar`, `/settings`, `/s/<token>`, `/booking/<slug>`, `/booking/manage/<token>` đều trả 200; trang public có CSP + `X-Frame-Options: DENY` |

**Chi tiết 13 file test API (128 test):** admin 7 · auth 17 · auth2 (OAuth+2FA) 15 · booking 9 · comments 6 · events 6 · folders-notes 14 · recurrence 13 · reminders 5 · security 3 · sharing 14 · unit 15 · versions 4.

**Điều cần nói rõ về mức độ kiểm chứng UI Phase 2:** subagent phụ trách web Phase 2 đã hết quota nhà cung cấp trước khi viết code, nên toàn bộ UI Phase 2 được viết trong phiên chính. UI mới được kiểm chứng bằng **typecheck + unit test helper + build production + HTTP smoke (200 và dữ liệu API qua proxy)**, **chưa có kiểm chứng tương tác trình duyệt (headless Chrome/Playwright)** cho các thao tác như mở Share modal, bình luận, kéo thả lịch, wizard đặt lịch. Các luồng API tương ứng đã được test tích hợp đầy đủ.

## 2. Đã triển khai theo phân hệ

### 2.1 Auth mở rộng — OAuth2 & 2FA TOTP (`apps/api/src/modules/auth/*`)

- **OAuth2 Google / GitHub / Microsoft**: authorization code + `state` one-time lưu Redis (dùng Lua GET+DEL vì Redis portable 5.0 chưa có `GETDEL`) + PKCE S256 cho cả 3 nhà cung cấp; adapter registry (`oauth.ts`) dùng `fetch` toàn cục (test stub `fetch`).
  - Chỉ tự liên kết theo email khi **cả hai phía** đã xác thực email; email nhà cung cấp chưa xác thực → `oauthError=EMAIL_NOT_VERIFIED`; email trùng user chưa xác thực → `ACCOUNT_LINK_REQUIRED` (không tạo/không liên kết gì).
  - Đăng ký mới qua OAuth: tạo user (`email_verified_at=now`, không mật khẩu) + preferences + calendar mặc định + `auth_identities`.
  - Liên kết: `POST /auth/oauth/:provider/link` → `{authorizeUrl}`; callback mode link → `auth_identities`; trùng → `IDENTITY_ALREADY_LINKED`. Hủy liên kết: `DELETE /auth/oauth/:provider`; phương thức cuối cùng → `422 LAST_LOGIN_METHOD`.
  - `GET /auth/oauth/providers` trả provider nào đã cấu hình; `/me` trả `auth.linkedProviders`.
- **2FA TOTP** (RFC 6238, HMAC-SHA1, 6 số, bước 30s, cửa sổ ±1): `totp.ts` tự cài đặt (không thêm thư viện); secret mã hóa AES-256-GCM; QR PNG data URL (`qrcode`); 10 recovery codes `XXXX-XXXX` lưu Argon2id, dùng 1 lần; chống replay bằng `last_used_step`; khóa tạm 15 phút sau 5 lần sai; rate limit `/auth/login/2fa` theo IP + user.
  - `POST /auth/login` khi user bật 2FA → trả `{twoFactorRequired:true, challengeToken, methods}` (JWT typ `2fa`, 10 phút), không tạo phiên; `POST /auth/login/2fa` xác thực TOTP hoặc recovery code → tạo phiên (method `RECOVERY_CODE` nếu dùng mã khôi phục).
  - Áp dụng cho cả OAuth: callback tạo challenge + cookie `twofa_challenge` (không HttpOnly, 10 phút) + redirect `/login?twoFactor=1`; hoàn tất bằng cùng `/auth/login/2fa`.
  - `POST /auth/2fa/setup`, `/enable` (trả 10 mã khôi phục một lần), `/disable` và `/recovery-codes/regenerate` (bắt buộc xác thực lại bằng mật khẩu hoặc mã TOTP).
- **Cảnh báo bảo mật**: đăng nhập từ IP/thiết bị mới → tạo thông báo `SECURITY_ALERT` (in-app + email) bỏ qua mọi công tắc/giờ yên tĩnh.

### 2.2 Chia sẻ & RBAC mở rộng (`apps/api/src/modules/sharing/*`, `sharing.int.spec.ts` 14 test)

- **Members**: `GET/POST /resources/:type/:id/members`, `PATCH/DELETE .../members/:memberId` (chỉ OWNER; `type` ∈ folders|notes|calendars). Thêm user hiện có → grant + thông báo `ACCESS_CHANGED`; email chưa có tài khoản → tạo `invites` PENDING 7 ngày + email; trùng member/invite → 409; không đổi/gỡ OWNER trực tiếp → 422 `CANNOT_CHANGE_OWNER`.
- **Invites**: `GET /resources/:type/:id/invites`; `POST /invites/:id/resend` (xoay token, +7 ngày, tăng `resend_count`); `DELETE /invites/:id` (REVOKED); `GET /invites/:token` (công khai, email che `a***@domain`), `POST /invites/:token/accept` — yêu cầu đăng nhập, email khớp (citext) và **email đã xác thực** (`EMAIL_NOT_VERIFIED`, `EMAIL_MISMATCH`), token 1 lần, hết hạn tự chuyển `EXPIRED`.
- **Transfer ownership** (`POST /resources/:type/:id/transfer-ownership {userId, oldOwnerAction}`): 1 transaction; target phải là thành viên trực tiếp (422 `TARGET_NOT_MEMBER`), không tự chuyển; note/calendar: đổi `owner_id`, gỡ OWNER cũ, cấp OWNER cho chủ mới, chủ cũ giữ `EDITOR` hoặc rời đi; folder: chuyển `owner_id` cả cây con (folder + note thuộc chủ cũ), dọn grant của chủ cũ/chủ mới trong cây, giữ nguyên thành viên khác; calendar: xử lý xung đột unique "1 calendar mặc định / user" khi người nhận đã có default.
- **Mentionable users**: `GET /resources/:type/:id/mentionable-users?q=` — chỉ trả người có quyền xem tài nguyên (owner, member trực tiếp, member/owner các folder tổ tiên), phân trang.
- **Activity**: `GET /resources/:type/:id/activity` (từ `audit_logs`; chỉ OWNER thấy `changes`, thành viên khác `changes=null`; note khóa → 403 `NOTE_LOCKED`).
- **Shared with me**: `GET /me/shared-with-me` (note/folder/calendar được cấp trực tiếp; tên note khóa bị ẩn).
- **Share links** (notes & folders; calendars bị từ chối 422 INVALID_STATE — Phase 3): token 256-bit base64url, DB lưu SHA-256 + ciphertext AES-256-GCM; `POST/GET /resources/:type/:id/share-links` (tối đa 1 link active/tài nguyên), `PATCH/DELETE /share-links/:id`, `POST /share-links/:id/reveal` (chỉ OWNER, có audit); permission VIEW/COMMENT/EDIT, mật khẩu Argon2id (≥6), `expiresAt`, `allowAttachmentDownload`; tôn trọng `system_settings.public_share_links_enabled` (tắt → tạo 403 `PUBLIC_LINKS_DISABLED`, truy cập 404).
- **Public guest** (`/public/s/:token/*`, header `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; miễn CSRF token nhưng vẫn kiểm tra Origin + rate limit): metadata (401 `SHARE_LINK_PASSWORD_REQUIRED` nếu có mật khẩu), `unlock` (rate limit 20/15′/IP + 8/15′/link → 429), cookie phiên khách `share_guest` HMAC 12 giờ (HttpOnly), nội dung note, danh sách note trong folder (ẩn note khóa), đọc nội dung note trong folder (`GET /public/s/:token/notes/:noteId`), sửa nhanh note cho link EDIT (sanitize TipTap XSS + optimistic lock 409), bình luận khách (bắt buộc `guestName`, trả lời 1 cấp, chỉ sửa/xóa bình luận của chính mình qua hash guest id, chủ note nhận `NEW_COMMENT`, không lộ email, không hiển thị bình luận đã ẩn). Khách không gọi được API versions/members (401). Note khóa: metadata `{title:null, locked:true}`, nội dung 403 `NOTE_LOCKED`; hết hạn/thu hồi/tắt toàn hệ thống → 404.

### 2.3 Version History (`modules/notes/versions.*`, `versions.int.spec.ts` 4 test)

- Auto snapshot sau mỗi lần PATCH note: tối đa 1 bản `AUTO`/10 phút/note (ON CONFLICT DO NOTHING); "Lưu mốc" thủ công (`POST /notes/:id/versions`) nâng/tạo bản `MANUAL` cho version hiện tại.
- `GET /notes/:id/versions` (cursor, mới → cũ), `GET /notes/:id/versions/:versionId` (nội dung đầy đủ), `GET /notes/:id/versions/diff?from=&to=` (diff theo dòng LCS: hunks equal/add/remove, stats, titleChanged; giới hạn 4 triệu ô rồi fallback), `POST /notes/:id/versions/:versionId/rollback` (tạo version **mới** kind `ROLLBACK` + `source_version`, tăng `version` với optimistic lock, audit).
- Quyền: xem list/chi tiết/diff cần `view_versions` (VIEWER+); lưu mốc/rollback cần `edit_content` (EDITOR+); stranger 404; note khóa → 403 `NOTE_LOCKED`; version không thuộc note → 404.

### 2.4 Recurring events, attendees/RSVP, reminders, note–event links (`modules/events/*`, `recurrence.int.spec.ts` 13 test, `reminders.int.spec.ts` 5 test)

- **Engine RRULE** (`packages/shared/src/recurrence.ts`, 9 unit test): hỗ trợ DAILY/WEEKLY (nhiều thứ)/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL; từ chối DTSTART/EXDATE/RDATE/FREQ lạ/COUNT>1000; **mở rộng theo giờ tường địa phương** (pseudo-UTC) rồi quy đổi từng lần sang UTC bằng IANA tz → chuỗi 09:00 `America/New_York` giữ đúng 09:00 sau DST (UTC 14:00Z → 13:00Z). Chỉ sinh occurrence trong khoảng truy vấn (cap 1.000).
- **API events**: tạo event lặp (`rrule`, `recurrenceDtstartLocal`, `recurrenceTz`; validate → 422 `INVALID_RECURRENCE`), list trả occurrence (id = master, `occurrenceKey`, `occurrenceStartAt`, `originalStartAt`, trường hiệu lực sau exception) + privacy (BUSY_ONLY vẫn chỉ `{busy,isAllDay,startAt,endAt}`); `PATCH/DELETE /events/:id?scope=single|following|all&occurrence=...`:
  - single: upsert `event_exceptions` MODIFIED/CANCELLED (override nullable kế thừa master);
  - following: cắt chuỗi (master cũ thêm COUNT/UNTIL trước mốc; tạo master mới cùng `series_id`, chuyển exception/reminder/attendee sang master mới; split tại index 0 → xử lý như `all`); response `{event, previous}`;
  - all: sửa/xóa cả chuỗi (đổi giờ/rule → reset exception & hủy delivery nhắc tương lai).
  - DB migration `0008_events_all_day_recurrence.sql` sửa CHECK để sự kiện cả ngày lặp hợp lệ (`recurrence_dtstart_local` cho phép với all-day khi có rrule).
- **Attendees + RSVP**: `attendees` (userId hoặc email ngoài, tối đa 50) khi tạo/sửa (replace set); organizer tự thêm; `GET /events/:id/attendees` (chỉ FULL_DETAILS/OWNER, BUSY_ONLY/PRIVATE → 404); `POST /events/:id/rsvp` (chỉ attendee; khách không có quyền calendar → 404; VIEWER không phải attendee → 403). Người được mời nhận thông báo `INVITED_TO_EVENT` (in-app + email) và email mời cho email ngoài.
- **Reminders**: `GET/PUT /events/:id/reminders {offsets}` theo từng user (chỉ khi xem FULL_DETAILS; BUSY_ONLY/PRIVATE → 404); worker `dispatchReminders` (`apps/worker/src/reminders.ts`, chạy mỗi phút): materialize `reminder_deliveries` (dedupe_key UNIQUE → idempotent, nhìn lại 5 phút khi worker trễ), xử lý đến hạn: kiểm tra lại quyền xem event (bị gỡ member / event PRIVATE / user bị khóa → `SKIPPED`), kiểm tra occurrence còn đúng giờ (event bị dời → `SKIPPED`), all-day nhắc lúc 09:00 giờ địa phương, tạo in-app + gửi email theo preference/giờ yên tĩnh, lỗi gửi thử lại tối đa 3 lần rồi `FAILED`; sửa/xóa event hủy delivery tương lai.
- **Note–event links**: `GET /events/:id/notes` (chỉ trả note user có quyền xem & chưa khóa; không lộ tiêu đề note không có quyền; event BUSY_ONLY/PRIVATE → 404), `POST /events/:id/notes {noteId}` (EDITOR event + VIEWER note, note khóa → 403 NOTE_LOCKED, không tự cấp quyền), `DELETE /events/:id/notes/:noteId`.

### 2.5 Booking (`modules/booking/*`, `booking.int.spec.ts` 9 test)

- **Availability**: `GET /availability` (rules + overrides + timezone), `PUT /availability/rules` (bulk replace, chống chồng lấn → 422 `OVERLAPPING_RULES`), `POST/PATCH/DELETE /availability/rules/:id`, `GET/POST/PATCH/DELETE /availability/overrides` (UNAVAILABLE cả ngày hoặc khung giờ; EXTRA_AVAILABLE bắt buộc khung giờ; trùng → 409).
- **Booking types**: CRUD (chỉ OWNER), slug duy nhất (lower) → 409 `SLUG_TAKEN`, duration 15/30/60, buffer trước/sau, minNotice, maxDaysAhead 1..365, approval AUTO/MANUAL, timezone, active; xóa mềm bị chặn 409 `ACTIVE_BOOKINGS_EXIST` nếu còn booking tương lai đang hoạt động.
- **Slots công khai** (`GET /public/booking/:slug/slots?from&to&tz`): tính theo lưới duration trong từng khung rảnh (rules − overrides UNAVAILABLE + EXTRA_AVAILABLE), loại slot quá gần (minNotice)/quá xa (maxDaysAhead)/đã qua; trừ giờ bận của host: event trên các calendar host sở hữu (kể cả PRIVATE, **có mở rộng chuỗi lặp + exception CANCELLED/MODIFIED**) và booking `PENDING`/`ACCEPTED`, mở rộng vùng bận theo buffer trước/sau; trả `{timezone, slots:[{startAt,endAt,date,startLocal,endLocal}], truncated}` theo múi giờ người đặt; cap 500 slot.
- **Đặt lịch công khai**: `POST /public/booking/:slug/book` bắt buộc header `Idempotency-Key` (thiếu → 400; trùng key cùng payload → 200 replay không tạo mới; khác payload → 409 `IDEMPOTENCY_CONFLICT`); rate limit theo IP; transaction + `pg_advisory_xact_lock(hashtext('cadence:host:'||host_id))` + kiểm tra slot + **EXCLUDE USING gist (host_id WITH =, reserved_range WITH &&)** trên booking `PENDING`/`ACCEPTED` → slot bận trả 409 `SLOT_TAKEN` (hoặc 422 `SLOT_OUTSIDE_AVAILABILITY`/`TOO_SOON`/`TOO_FAR`); AUTO → `ACCEPTED`, MANUAL → `PENDING` với `expires_at = min(created+24h, start_at)`; trả `{booking, manageToken, manageUrl}`.
- **Token khách**: opaque token (chỉ trả 1 lần lúc tạo, DB lưu hash) **hoặc** JWT ký `typ=booking_guest` (dùng trong link email do host gửi sau này); `GET /public/booking/:token` (kèm `bookingType.slug` để đổi giờ), `POST .../cancel`, `.../reschedule` (kiểm tra slot mới + advisory lock + exclusion → 409 nếu trùng), `.../proposal/accept` (chỉ `PROPOSE_NEW_TIME` do HOST đề xuất; kiểm tra trùng lại → 409, giữ nguyên trạng thái nếu lỗi), `.../proposal/decline` (→ `CANCELLED`). Token sai → 404.
- **Workflow host**: `GET /bookings` (lọc status/from/to/bookingTypeId, cursor), `GET /bookings/:id`, `POST /bookings/:id/accept` (chỉ từ PENDING; kiểm tra lại bận với event → 409), `decline`, `propose-time` (kiểm tra slot hợp lệ như đặt mới), `cancel` (PENDING/ACCEPTED/PROPOSE_NEW_TIME); host khác → 404.
- **Hết hạn**: worker `booking-expire` mỗi phút chuyển `PENDING` quá `expires_at` → `EXPIRED` (nhả slot vì EXCLUDE chỉ áp PENDING/ACCEPTED); helper `expirePendingBookings` được test trong booking spec.
- **Thông báo/email**: email xác nhận/chờ duyệt/đề xuất/hủy cho khách (outbox test), thông báo in-app cho host (`BOOKING_PENDING`/`BOOKING_ACCEPTED`/`BOOKING_CANCELLED`).

### 2.6 Comments + @mentions (`modules/comments/*`, `comments.int.spec.ts` 6 test; guest comments trong `sharing`)

- `GET/POST /comments`, `PATCH/DELETE /comments/:id`, `POST /comments/:id/resolve|reopen|hide|unhide`.
- Target NOTE hoặc EVENT (event cần calendar access + hiệu lực FULL_DETAILS, BUSY_ONLY/PRIVATE → 404); note khóa → 403 `NOTE_LOCKED`, note trong thùng rác → 409; anchor vùng chọn (chỉ note, validate `to ≤ content_text.length` → 422 `INVALID_ANCHOR`); reply 1 cấp (reply của reply → 422).
- Quyền: đọc VIEWER+; tạo COMMENT ER+; sửa/xóa mềm bình luận của mình (gắn `edited_at`); resolve/reopen COMMENTER+ (chỉ root); hide/unhide OWNER (`is_hidden`, ẩn với mọi người trừ OWNER).
- Mention cú pháp `@[Tên](user:<uuid>)`: chỉ tạo mention + thông báo `MENTION` cho người **có quyền xem** tài nguyên; người không có quyền bị bỏ qua (không lỗi); tự mention bị bỏ; gộp thông báo 1 lần/người/bình luận (ưu tiên MENTION > NEW_COMMENT > reply), dedupe key chống trùng khi sửa bình luận; chủ tài nguyên nhận `NEW_COMMENT`, tác giả bình luận cha nhận thông báo khi có reply.
- Guest comment (link công khai): bắt buộc `guestName`, không xử lý mention, chỉ sửa/xóa của mình, chủ note nhận `NEW_COMMENT`.

### 2.7 Thông báo in-app + email, preferences, giờ yên tĩnh (`modules/notifications/*`, `infra/audit|crypto`, `notifications` tests trong sharing/reminders)

- `GET /notifications` (cursor, lọc `unread`), `GET /notifications/unread-count`, `POST /notifications/:id/read`, `POST /notifications/read-all`, `DELETE /notifications/:id` (người khác → 404).
- `GET/PATCH /me/notification-preferences`: ma trận 12 loại × 5 kênh (mặc định IN_APP/EMAIL bật, PUSH/TELEGRAM/ZALO tắt); PATCH theo từng mục; không tắt được `SECURITY_ALERT` qua kênh IN_APP/EMAIL (422 `INVALID_STATE`).
- `NotificationsService.notify`: chống trùng bằng `dedupe_key` UNIQUE (hoặc khóa Redis khi chỉ gửi email); tôn trọng công tắc từng kênh (IN_APP tắt → không tạo in-app, vẫn có thể gửi email; cả hai tắt → không làm gì); **giờ yên tĩnh** (user_preferences timezone + quiet hours, hỗ trợ khoảng qua nửa đêm) chỉ chặn email, in-app vẫn lưu; thông báo bảo mật bỏ qua mọi công tắc & giờ yên tĩnh; lỗi gửi mail không làm hỏng nghiệp vụ.
- Loại đang phát sinh: `EVENT_REMINDER`, `INVITED_TO_EVENT`, `BOOKING_PENDING`, `BOOKING_ACCEPTED`, `BOOKING_CANCELLED`, `ACCESS_CHANGED`, `NEW_COMMENT`, `MENTION`, `SECURITY_ALERT` (đăng nhập IP/thiết bị mới). Các enum `INVITED_TO_NOTE`, `BOOKING_DECLINED`, `BOOKING_PROPOSED` có trong ma trận preference nhưng chưa có luồng phát (lời mời dùng `ACCESS_CHANGED` + email; khách booking nhận email).
- Email: `MailService` (outbox JSON trong test, hoặc BullMQ `email` queue khi có SMTP). Kênh PUSH/TELEGRAM/ZALO: mới ở mức preference (adapter Phase 3).

### 2.8 Web Phase 2 (`apps/web`)

- Mở rộng `lib/api.ts` (header tùy chọn), `lib/p2.ts` (publicApi, format, cookie, Idempotency-Key, useL song ngữ), `lib/types.ts`.
- **ShareModal** (tab Thành viên / Link công khai / Hoạt động): thêm-xoá-đổi vai trò thành viên, mời email, gửi lại/thu hồi lời mời, chuyển quyền sở hữu, tạo/sửa/thu hồi/sao chép link công khai (mật khẩu, hạn, cho tải tệp), nhật ký hoạt động. Gắn vào trang ghi chú (nút "Chia sẻ" cho OWNER) và bảng calendar (nút "Chia sẻ" cho calendar OWNER); URL folder/notes không có nút share riêng trên web (dùng API/ShareModal qua note/calendar; folder hiện chưa có nút trong UI).
- **Trang công khai `/s/[token]`**: `(public)/layout.tsx` metadata `robots noindex, nofollow`; nhập mật khẩu (unlock), xem TipTap an toàn bằng `TiptapViewer` (React element thuần), thư mục → danh sách note → mở note (gọi `/public/s/:token/notes/:noteId`), bình luận khách (tên hiển thị lưu localStorage, reply 1 cấp, sửa/xoá của mình), chế độ sửa nhanh cho link EDIT (TipTap + lưu có version, banner xung đột 409 + tải bản mới), màn hình note khóa/không khả dụng.
- **Bình luận nội bộ** (`CommentsPanel`): gắn trong trang note (nút "Bình luận" + "Bình luận đoạn chọn" lấy vùng chọn từ editor), thread + reply, resolve/reopen, sửa/xoá, ẩn/bỏ ẩn (OWNER), gợi ý `@mention` chỉ từ `/mentionable-users`, hiển thị anchor trích đoạn.
- **Lịch sử phiên bản** (`VersionsPanel`) trong trang note: danh sách + tải thêm, lưu mốc, xem bản cũ bằng `TiptapViewer`, chọn 2 bản để diff (hunks +/−), khôi phục (gọi rollback rồi nạp lại note qua `reloadFromServer`).
- **Calendar**: modal sự kiện thêm chọn lặp lại (ngày/tuần + chọn thứ/tháng/năm, interval, COUNT/UNTIL, bỏ trống = không lặp) khi tạo; badge/field phạm vi "Chỉ lần này / Lần này và các lần sau / Tất cả các lần" khi sửa/xoá sự kiện lặp (gửi `scope` + `occurrence`); trường người tham dự (email cách nhau dấu phẩy), nhắc nhở trước (1 ngày/1 giờ/15′/5′), nút RSVP nếu người dùng là attendee không phải organizer.
- **Thông báo**: chuông trên header (`NotificationBell`): badge chưa đọc (poll 30s), dropdown, đọc 1/đọc tất cả, xoá, điều hướng tới `data.url`.
- **Settings Phase 2** (`SettingsPhase2`): ma trận bật/tắt thông báo (IN_APP/EMAIL), liên kết/huỷ liên kết Google/GitHub/Microsoft (kèm thông báo lỗi `LAST_LOGIN_METHOD`…), bật 2FA (QR + khoá thủ công + mã xác nhận + 10 mã khôi phục hiển thị 1 lần), tắt 2FA/tạo lại mã khôi phục (xác thực lại bằng mật khẩu hoặc TOTP).
- **Đăng nhập**: nút OAuth cho provider được cấu hình; xử lý challenge 2FA sau mật khẩu (`twoFactorRequired`) và sau OAuth (`twofa_challenge` cookie + `?twoFactor=1`), thông báo `oauthError`; hỗ trợ `?next=` nội bộ.
- **Trang mới**: `/bookings` (3 tab: Yêu cầu đặt lịch — lọc trạng thái, chấp nhận/từ chối/đề xuất giờ/huỷ; Loại lịch hẹn — CRUD, bật/tắt, sao chép link công khai; Lịch rảnh — lưới 7 ngày, nhiều khung giờ, lưu bulk, ngoại lệ ngày), `/booking/[slug]` (chọn múi giờ, dải ngày, slot theo ngày → form → đặt lịch với Idempotency-Key → màn hình thành công + link quản lý), `/booking/manage/[token]` (xem, huỷ, đổi giờ qua slot, đồng ý/từ chối giờ host đề xuất), `/invites/[token]` (xem trước, chấp nhận, gửi lại email xác thực khi `EMAIL_NOT_VERIFIED`), `/shared` ("Được chia sẻ với tôi").
- Điều hướng sidebar thêm "Đặt lịch", "Được chia sẻ".

## 3. Bảng PASS/FAIL theo yêu cầu Phase 2

### 3.1 Auth (OAuth, 2FA)

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| OAuth2 Google/GitHub/Microsoft, kiểm tra `state`, PKCE | PASS (mock provider) | `auth2.int.spec.ts` 15 test: state 302 + PKCE S256 (test xác minh `code_verifier` khớp `code_challenge` trong request token), state dùng lại → `OAUTH_STATE_INVALID`, 3 adapter (Google, GitHub, Microsoft) |
| Tự liên kết theo email chỉ khi cả hai phía đã xác thực | PASS | Email provider chưa xác thực → `EMAIL_NOT_VERIFIED`; user chưa xác thực → `ACCOUNT_LINK_REQUIRED` (không tạo identity/phiên); user đã xác thực → liên kết + đăng nhập |
| Liên kết/huỷ liên kết, không huỷ phương thức cuối | PASS | Link GitHub → identity + redirect settings; unlink khi còn mật khẩu OK; user chỉ có OAuth → `422 LAST_LOGIN_METHOD`; trùng identity → `IDENTITY_ALREADY_LINKED` |
| **Chưa kiểm chứng** | Chưa kiểm chứng | Gọi nhà cung cấp OAuth thật (cần client id/secret + redirect công khai) — test dùng `fetch` stub |
| 2FA TOTP: QR, xác nhận mã trước khi bật, 10 recovery codes hash dùng 1 lần, secret mã hoá | PASS | Setup (secret lưu ciphertext, không plaintext), enable sai mã 400, đúng mã 200 + 10 mã, recovery code dùng 1 lần, tái sử dụng → 401 |
| 2FA áp dụng cho mọi cách đăng nhập (mật khẩu, OAuth, OTP) | PASS (mật khẩu + OAuth) | Login mật khẩu → `twoFactorRequired`; OAuth callback → cookie `twofa_challenge` + `/login?twoFactor=1` → `/auth/login/2fa` thành công. OTP điện thoại chưa có (Phase 3) |
| Chống replay TOTP, giới hạn sai, rate limit `/2fa` | PASS | Cùng mã dùng lại → 401; 5 lần sai → khóa 15′ (429); rate limit IP + user |
| Tắt 2FA / tạo lại mã khôi phục phải xác thực lại | PASS | Sai mật khẩu 401, đúng mật khẩu/TOTP thành công; mã cũ bị vô hiệu khi tạo lại |
| Cảnh báo đăng nhập IP/thiết bị mới & thông báo bảo mật luôn gửi | PASS | Test IP mới: `SECURITY_ALERT` in-app + email dù có thể tắt preference thường (security bỏ qua công tắc/giờ yên tĩnh — test preferences) |

### 3.2 Phân quyền & Share

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Members / đổi role / gỡ quyền, quyền mới hiệu lực ngay | PASS | `sharing.int.spec.ts`: thêm EDITOR → kế thừa ngay; hạ VIEWER → PATCH 403; gỡ → 404; non-owner 403/stranger 404 |
| Invite 7 ngày, gửi lại/thu hồi, chỉ kích hoạt khi email xác thực khớp | PASS | `INVITE_PENDING`, resend xoay token, revoke, expired → `EXPIRED`, `EMAIL_NOT_VERIFIED`, `EMAIL_MISMATCH`, accept 1 lần |
| Transfer ownership trong 1 transaction, chủ cũ EDITOR/LEAVE | PASS | Note, calendar, folder (cả cây con, note thuộc chủ cũ đổi chủ, thành viên khác giữ nguyên, old owner EDITOR kế thừa / LEAVE mất quyền) |
| Share link: token ≥128 bit, hash tra cứu + mã hoá để copy lại, permission VIEW/COMMENT/EDIT, mật khẩu, hạn, thu hồi | PASS | Token 43 ký tự base64url (256-bit); list không lộ token; reveal khớp token gốc; PATCH mật khẩu/hạn/permission; thu hồi → 404; hết hạn → 404; `SHARE_LINK_EXISTS` |
| Guest: không xoá/chia sẻ tiếp/xem version/danh sách thành viên; upload tắt; bình luận cần tên hiển thị | PASS | Guest gọi versions/members → 401; không có endpoint upload; comment thiếu `guestName` → 400; sửa/xoá chỉ bình luận của mình (người khác 404) |
| Rate limit mật khẩu link; `noindex` + `no-referrer`; admin tắt public link toàn hệ thống | PASS | 8 lần sai → lần 9 → 429; header `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; tắt setting → tạo 403, truy cập 404 |
| Chuyển note/folder cần quyền sửa nguồn + đích, cảnh báo thay đổi người xem | PASS | Phase 1 tests vẫn xanh (14 test folders-notes) |
| `can()` đơn vị duy nhất, mặc định từ chối | PASS | 179 test shared; mọi module Phase 2 dùng `PermissionService` |

### 3.3 Ghi chú (Version history)

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Auto snapshot tối đa 1 bản/10 phút khi đang sửa | PASS | PATCH lần 2 & 3 liên tiếp chỉ sinh 1 bản AUTO (version 2); PATCH ngoài 10 phút chưa test riêng (cùng câu SQL `created_at > now() - interval '10 minutes'`) |
| Lưu mốc thủ công; xem; so sánh diff; rollback tạo version mới | PASS | `versions.int.spec.ts`: MANUAL idempotent theo version; xem chi tiết; diff stats/hunks; rollback → version 3 kind ROLLBACK, nội dung bản 2, version 2 giữ nguyên, optimistic lock cũ vẫn 409; unit `diffLines` |
| Phân quyền version & note khóa | PASS | VIEWER xem được, không lưu mốc/rollback (403); stranger 404; note khóa → 403 `NOTE_LOCKED` cho list/get/diff |
| Note Lock, Templates, tìm kiếm nâng cao | Chưa triển khai (Phase 3) | — |
| Import/export Markdown, đính kèm file/avatar/link preview, đổi email/SĐT, export dữ liệu cá nhân | Chưa triển khai (Phase 3) | — |

### 3.4 Lịch & Booking

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| RRULE ngày/tuần (nhiều thứ)/tháng/năm; interval/count/until; chỉ sinh trong khoảng truy vấn | PASS | Shared 9 test + API events list (COUNT, UNTIL, BYDAY, MONTHLY, YEARLY); cap 1.000; rrule lỗi → 422 `INVALID_RECURRENCE` |
| Chuỗi lặp qua DST `America/New_York` giữ đúng giờ địa phương | PASS | Shared: UTC 14:00Z,14:00Z,13:00Z,13:00Z,13:00Z,13:00Z & Intl NY 09:00 mọi lần; API: tạo qua POST + list đúng; reminder gửi lúc 12:00Z (EDT) / 13:00Z (EST) với nội dung 09:00; booking slot EST 14:00Z vs EDT 13:00Z |
| Ngoại lệ; sửa/xoá 1 lần / lần này và sau / toàn chuỗi | PASS | `recurrence.int.spec.ts`: single MODIFIED/CANCELLED, following split (title áp dụng từ lần 4, COUNT 3/3, exception chuyển sang master mới), delete following, delete all, UNTIL split, all-day recurring; không gửi delivery cũ sau khi dời event |
| Attendees + RSVP | PASS | Tạo event với user + email ngoài; organizer tự thêm; thông báo `INVITED_TO_EVENT` + email ngoài (outbox); RSVP ACCEPTED đổi trạng thái; stranger 404; viewer không phải attendee 403; BUSY_ONLY → attendees 404; replace set khi PATCH |
| `note_event_links` 2 chiều, không tự cấp quyền | PASS | GET notes ẩn note không có quyền/đã khóa (JSON không chứa tiêu đề); cấp quyền note → thấy; EDITOR calendar + VIEWER note link được; note không có quyền → 404; PRIVATE/BUSY_ONLY → 404; DELETE theo quyền event hoặc note |
| Reminder theo user, nhiều mốc, job idempotent, retry, kiểm tra lại quyền khi gửi, cập nhật khi đổi/hủy event | PASS | `reminders.int.spec.ts` 5 test: materialize + gửi 1 lần (chạy lại không trùng), event dời → SKIPPED, mất quyền → SKIPPED, event PRIVATE → SKIPPED, event xoá → không gửi, preference EMAIL/IN_APP, giờ yên tĩnh chỉ chặn email, lỗi gửi thử lại (attempts 1 → SENT attempts 2, không nhân đôi in-app), all-day 09:00, DST |
| Availability rules/date overrides | PASS | Booking test: PUT rules bulk, chồng lấn → 422 `OVERLAPPING_RULES`, CRUD + ownership 404; override UNAVAILABLE cả ngày/khung giờ, EXTRA_AVAILABLE; validate 400 |
| Booking Type (15/30/60, buffer, min notice, max ahead, AUTO/MANUAL, slug) | PASS | CRUD, slug trùng (khác hoa thường) 409, xóa khi còn booking active 409 |
| Slot trống theo múi giờ người đặt, trừ bận (event kể cả lặp/PRIVATE, booking PENDING/ACCEPTED), buffer, override, min notice, max ahead | PASS | Test slot 09:00–12:00 VN (6 slot), chặn bởi event + buffer, UNAVAILABLE → 0, EXTRA_AVAILABLE, chuỗi lặp + exception CANCELLED, PENDING/ACCEPTED chặn – DECLINED/CANCELLED/EXPIRED không; guest tz America/New_York hiển thị startLocal khác, startAt giữ nguyên |
| Chống trùng: kiểm tra UI + DB transaction + exclusion constraint + advisory lock + Idempotency-Key | PASS (DB/API); Chưa kiểm chứng UI | **20 request song song cùng slot → đúng 1×201, 19×409 `SLOT_TAKEN`, DB 1 booking**; Idempotency-Key replay 200 không tạo mới, khác payload 409, thiếu header 400; advisory lock host + EXCLUDE gist; kiểm tra trùng ở UI phía web mới ở mức chọn slot + xử lý 409 (chưa test trình duyệt) |
| Workflow PENDING → ACCEPTED/DECLINED/PROPOSE_NEW_TIME → guest accept/decline; CANCELLED; PENDING quá hạn → EXPIRED nhả slot | PASS | Booking test: decline, propose + accept, propose + decline → CANCELLED, cancel, reschedule (slot cũ mở lại, slot mới bị chiếm, trùng → 409), host accept khi slot bị event chiếm → 409; helper expire → EXPIRED + slot mở; trạng thái sai → 422; token sai → 404 |
| Link đặt lịch công khai + email xác nhận/huỷ/đổi giờ | PASS | `manageUrl` trả lúc tạo; email outbox cho khách; in-app cho host; token opaque hoặc JWT trong link email |
| Kéo-thả & đổi độ dài sự kiện trên web; sửa RRULE của chuỗi đã tạo trong form | Chưa triển khai (Phase 3) | Backend đã hỗ trợ PATCH scope; web mới có form chọn lặp khi tạo + phạm vi sửa/xoá; chưa bật `editable`/drag-resize của FullCalendar, chưa có UI sửa RRULE chuỗi đã tạo |
| Share link cho calendar | Chưa triển khai (Phase 3) | API trả 422 INVALID_STATE (members/transfer calendar vẫn đủ) |

### 3.5 Bình luận, thông báo

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Bình luận note/event, anchor đoạn văn, reply thread, resolve | PASS | `comments.int.spec.ts`: ma trận quyền, anchor + 422, reply 1 cấp/2 cấp, resolve/reopen root, resolve reply 422 |
| Sửa/xóa bình luận của mình (nhãn đã chỉnh sửa), OWNER ẩn bình luận vi phạm | PASS | `editedAt`, xóa mềm, ẩn → chỉ OWNER còn thấy (isHidden), unhide; non-owner 403 |
| `@mention` chỉ gợi ý/cho phép người có quyền, tự gửi thông báo | PASS | Mention không có quyền bị bỏ (không row, không notif/email); có quyền → `MENTION` + email; self-mention bỏ; sửa thêm mention mới chỉ báo người mới; dedupe |
| Khách bình luận qua share link (tên hiển thị, không mention) | PASS | Sharing test: COMMENT/EDIT link, thiếu tên 400, reply 1 cấp, sửa/xoá của mình (404 với khách khác), chủ note nhận `NEW_COMMENT` |
| Thông báo in-app: chuông/badge, đọc 1/tất cả, xoá | PASS (API + web UI code) | Sharing test: list, unread-count, read, read-all, delete, người khác 404; web `NotificationBell` (typecheck/build/HTTP 200, chưa test trình duyệt) |
| Bật/tắt theo từng kênh × loại; giờ yên tĩnh; bảo mật luôn gửi | PASS | Test tắt IN_APP+EMAIL → không tạo/gửi; chỉ EMAIL → không in-app nhưng có email; giờ yên tĩnh → có in-app, không email; tắt SECURITY_ALERT → 422; cảnh báo đăng nhập mới gửi dù giờ yên tĩnh/công tắc |
| Email queue nền + retry backoff | PASS (một phần) | Test dùng outbox JSON; worker Phase 1 đã gửi được job email thật (JSON transport) và retry/backoff cấu hình trên queue; **chưa kiểm chứng gửi SMTP thật qua Mailpit** |
| Push / Webhook Telegram-Zalo | Chưa triển khai (Phase 3) | Ma trận preference đã có cột tương ứng (mặc định tắt) |
| Kiểm tra quyền tại thời điểm gửi nhắc | PASS | Reminders test: mất membership / event PRIVATE → SKIPPED, không có thông báo/email |

### 3.6 Test bắt buộc & phase gate

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| 20 request đặt cùng 1 slot → đúng 1 thành công, 19 nhận 409 | PASS | `booking.int.spec.ts`: đúng 1×201 + 19×409 `SLOT_TAKEN` + 1 bản ghi DB |
| Chuỗi lặp qua DST `America/New_York` đúng giờ địa phương | PASS | Shared, API list, reminder dispatch, booking slots |
| BUSY_ONLY & note đã khóa không lộ nội dung ẩn | PASS | Phase 1 + Phase 2: comment/attendees/reminders/note-links/public-link đều 403/404 hoặc bỏ khỏi response với note khóa/BUSY_ONLY/PRIVATE; response không chứa tiêu đề/nội dung ẩn |
| Refresh token cũ dùng lại → thu hồi chuỗi | PASS | `auth.int.spec.ts` vẫn xanh sau khi thêm 2FA/OAuth |
| User A gọi endpoint với ID của User B bị từ chối | PASS | `security.int.spec.ts` (Phase 1) + test ownership Phase 2 (members 403/404, comments 404/403, bookings host khác 404, reminders BUSY_ONLY 404, note link ẩn note không quyền, share link stranger 404) |
| XSS bị vô hiệu hóa; link hết hạn/thu hồi không truy cập được | PASS | XSS note + public EDIT sanitize; link revoke/expire → 404; mật khẩu sai 401/429 |
| Kế thừa quyền / múi giờ / trùng slot PASS | PASS | Xem trên |
| Phase gate: "Test đặt trùng slot, múi giờ, kế thừa quyền PASS" | PASS | 128 test API + 179 shared + 46 web đều xanh |
| Docker Compose, CI GitHub, Playwright E2E, load test p95, audit WCAG | Chưa kiểm chứng | Không có Docker trên máy; subagent web hết quota nên không chạy được kịch bản trình duyệt cho UI Phase 2; Playwright thuộc Phase 3 |

## 4. Quyết định & khác biệt (Phase 2)

1. **OAuth**: không có credentials thật → kiểm chứng bằng mock `fetch` (state, PKCE, token exchange, userinfo). Microsoft: `email_verified` chỉ coi là true khi claim trả về đúng `true` (nếu thiếu → `EMAIL_NOT_VERIFIED`); GitHub lấy email primary đã verify từ `/user/emails`.
2. **2FA challenge sau OAuth**: cookie `twofa_challenge` (không HttpOnly, 10 phút, SameSite=Lax, HMAC qua JWT) + redirect `/login?twoFactor=1` để dùng chung endpoint `/auth/login/2fa`.
3. **Redis 5.0.14.1** không có lệnh `GETDEL` → tiêu thụ `state` OAuth bằng script Lua GET+DEL (nguyên tử).
4. **Share link**: mỗi tài nguyên tối đa 1 link đang hoạt động (unique partial index); muốn tạo link mới phải thu hồi link cũ. Calendar chưa hỗ trợ public link (422) — để Phase 3.
5. **Guest cookie** `share_guest` (HMAC, HttpOnly, 12h) mang `{lid, gid, pw}`; bình luận khách sở hữu theo `sha256(gid)`; mật khẩu link (nếu có) chỉ cần unlock 1 lần/link. Các endpoint `/public/*` được miễn CSRF token (không có phiên đăng nhập) nhưng vẫn kiểm tra Origin + rate limit + header noindex/no-referrer.
6. **Folder share link**: bổ sung `GET /public/s/:token/notes/:noteId` để khách đọc nội dung note trong folder; note khóa bị ẩn khỏi danh sách và trả 403 `NOTE_LOCKED` khi truy cập trực tiếp. Link EDIT chỉ sửa được nội dung khi link gắn trực tiếp 1 note (link folder EDIT trả 422).
7. **Version snapshot**: `version_number` = `notes.version` tại thời điểm snapshot; auto snapshot chỉ tạo sau PATCH thành công nếu chưa có bản AUTO trong 10 phút; "Lưu mốc" tại version đã có bản AUTO sẽ nâng bản đó thành MANUAL (không tạo trùng); rollback tạo version mới kind ROLLBACK.
8. **Recurrence**: chỉ master lưu RRULE; occurrence sinh động; `PATCH scope=following` trả `{event: master mới, previous: master cũ}`; sửa `scope=all` đổi giờ/rule sẽ xóa toàn bộ exception của chuỗi (goto hành vi đơn giản, có tài liệu); sửa `scope=single` không biểu diễn được việc "xóa trắng" một trường nullable (override NULL = kế thừa master); sự kiện lặp trả `occurrenceKey` = ISO UTC (timed) hoặc `YYYY-MM-DD` (all-day).
9. **RSVP**: attendee được mời (kể cả không phải thành viên calendar) được RSVP; người không phải attendee: 404 nếu không xem được event, 403 nếu chỉ xem. RSVP áp dụng cho cả chuỗi (không theo từng occurrence).
10. **Nhắc nhở**: worker chạy `reminder-dispatch` mỗi phút, materialize trước trong cửa sổ `[now-5′, now+60′)` (dedupe key `reminderId:occurrenceKey:offset`), chỉ gửi khi `fire_at <= now`; event all-day nhắc lúc 09:00 giờ địa phương của event; nếu event đổi giờ/xóa → delivery cũ `SKIPPED` (và EventsService xoá delivery tương lai); user bị khóa/xóa → `SKIPPED`; email đẩy vào queue `email` của worker.
11. **Thông báo**: ma trận 12 loại × 5 kênh; Phase 2 chỉ thực thi IN_APP + EMAIL; giờ yên tĩnh chỉ chặn email; `SECURITY_ALERT` bỏ qua mọi công tắc/giờ yên tĩnh; khi chỉ bật EMAIL thì chống trùng bằng khóa Redis (7 ngày).
12. **Booking**: giờ của rule/override diễn giải theo múi giờ của booking type (rule có cột timezone riêng nhưng Phase 2 dùng chung tz booking type); buffer chỉ mở rộng vùng bận `[t-B1, t+D+B2)` chứ không bắt buộc buffer phải nằm trong khung rảnh (theo test spec: 09:00–12:00, D=30 → 6 slot gồm 09:00 và 11:30); slot hợp lệ phải trùng lưới bắt đầu từ đầu khung; proposed slot không bị giữ chỗ đến khi khách đồng ý (kiểm tra lại + 409 nếu trùng); `PENDING` hết hạn `min(created+24h, start_at)`.
13. **Booking token**: opaque 256-bit (trả 1 lần + trong email đầu) và JWT ký `typ=booking_guest` (30 ngày) cho link trong các email sau; cả hai dùng chung route `/public/booking/:token/...`.
14. **Web Phase 2**: do subagent web hết quota, UI được viết trong phiên chính với mục tiêu bao phủ các luồng chính; chuỗi song ngữ mới dùng helper `useL(vi, en)` thay vì mở rộng từ điển Phase 1; **giới hạn đã biết**: chưa bật kéo-thả/resize FullCalendar, chưa có UI sửa RRULE của chuỗi đã tạo, chưa có nút Share cho folder trong giao diện (folder vẫn chia sẻ được qua API `/resources/folders/:id/...`), gợi ý mention trong comments lấy từ endpoint mentionable, chưa hỗ trợ đổi mật khẩu lần đầu cho user OAuth-only trong UI, chưa chạy kiểm chứng trình duyệt cho UI Phase 2.
15. **Test DB**: các subagent backend làm trong git worktree riêng với DB test riêng (`cadence_wt_*`), đã merge vào master và chạy lại toàn bộ 128 test trên `cadence_test`; các worktree/DB tạm đã xóa.

## 5. Việc chưa làm / chưa kiểm chứng của Phase 2

- Kiểm chứng trình duyệt (headless Chrome/Playwright) cho UI Phase 2; kéo-thả & resize sự kiện; sửa RRULE chuỗi đã tạo; nút Share cho folder; xuất/nhập Markdown; đính kèm tệp/avatar (S3/MinIO signed URL, quota 25 MB, magic bytes) — chưa triển khai (dự kiến Phase 3 cùng storage).
- OAuth với nhà cung cấp thật; gửi email SMTP thật qua Mailpit; Redis 6+/7 (máy đang dùng Redis 5 portable — chỉ thiếu `GETDEL`, đã xử lý bằng Lua).
- `docker compose up --build`, CI GitHub, load test p95, audit WCAG 2.1 AA.
- Webhook Telegram/Zalo, Web Push, OTP điện thoại, Note Lock, Templates, tìm kiếm nâng cao, realtime Yjs/Hocuspocus, dashboard job lỗi (Phase 3).

## 6. Đề xuất Phase 3 — Advanced (chờ xác nhận)

1. **Note Lock**: PIN 4–8 số / mật khẩu ≥ 8, hash Argon2id, giới hạn 5 lần sai/khóa 15′, mở khóa 10′ theo phiên (Redis đã có khóa `note-unlock:*` trong `PermissionService`), ẩn nội dung ở mọi đường đọc (API, list excerpt, search, versions, export, comments, mention, activity, public link), UI màn hình khóa + mở khóa.
2. **Templates**: CRUD template cá nhân, 4 mẫu hệ thống đã seed, tạo note từ template, lưu note thành template.
3. **Tìm kiếm nâng cao**: endpoint `/search` dùng `search_vector` (`simple` + `f_unaccent`) + `pg_trgm`, lọc folder/tag/author/ngày/pinned/archived/locked, cursor, chỉ note có quyền xem & chưa khóa; UI tìm kiếm.
4. **OTP điện thoại**: `OtpProvider` + `MockOtpProvider`, OTP 6 số hash HMAC, 5′ hạn, 5 lần sai, 60s cooldown, chỉ lưu hash; đăng ký/đăng nhập/đổi SĐT bằng OTP; rate limit; 2FA áp dụng.
5. **Storage & attachments (S3/MinIO signed URL)**: avatar, đính kèm note (presign PUT ≤5′, complete kiểm tra magic bytes/chặn thực thi/cộng quota), download kiểm tra quyền (VIEWER cần `viewerDownloadEnabled` / share link `allowAttachmentDownload`), worker xóa object khi purge; link preview & webhook có SSRF guard.
6. **Push & Webhook**: Web Push (VAPID) + `PushProvider` interface; adapter Telegram/Zalo (mã hóa config, allowlist host, chống SSRF), UI quản lý trong Settings.
7. **Realtime Yjs/Hocuspocus**: WebSocket auth + kiểm tra quyền khi connect, VIEWER/COMMENTER chỉ đọc, thu hồi quyền → ngắt kết nối qua Redis pub/sub, hiện diện/con trỏ.
8. **Admin nâng cao**: dashboard job lỗi/queue, retry job, danh sách phiên/hoạt động chi tiết; hoàn thiện UI (kéo-thả lịch, sửa RRULE, share folder, Markdown, export dữ liệu).
9. **Kiểm chứng**: Playwright E2E toàn bộ luồng chính, Docker Compose thật, CI, load test p95, audit WCAG.

**Trạng thái: Phase 2 đạt điều kiện hoàn thành theo các test đã chạy (trừ các mục "Chưa kiểm chứng"/"Chưa triển khai" ghi rõ ở mục 5); đang dừng chờ anh/chị xác nhận để bắt đầu Phase 3.**
