# Báo cáo bổ sung hoàn thiện Phase 3 — Storage, Realtime, Web Push thật, UI & Calendar

Ngày kiểm chứng: 2026-12-30 · Phạm vi: 8 hạng mục bổ sung theo yêu cầu (Storage/attachments, Realtime Yjs/Hocuspocus, Web Push thật VAPID + service worker, UI quản trị job, share link công khai cho calendar, kéo-thả/resize lịch, sửa RRULE chuỗi đã tạo, nút Share folder trên web).

> Quy ước: **PASS** = đã chạy test thật và thấy đúng · **PASS (một phần)** = phần cốt lõi đã test, phần còn lại ghi rõ · **Chưa kiểm chứng** = có code nhưng chưa chạy được trong môi trường này.

## 1. Kết quả tổng hợp (đã chạy thật)

| Hạng mục | Lệnh | Kết quả |
| --- | --- | --- |
| Shared unit tests | `pnpm --filter @cadence/shared test` | **179 / 179 PASS** (2 file) |
| API tests (PostgreSQL 16 + Redis thật) | `pnpm --filter @cadence/api test` | **154 / 154 PASS** (18 file) — thêm **16 test** mới: `storage.int.spec.ts` 8 · `push.int.spec.ts` 4 · `calendar-share.int.spec.ts` 2 · `collab.int.spec.ts` 2; cập nhật `sharing.int.spec.ts` (calendar link) |
| Web unit tests | `pnpm --filter @cadence/web test` | **48 / 48 PASS** (6 file) — thêm `lib/push.test.ts` 2 test |
| Web typecheck | `pnpm --filter @cadence/web typecheck` | PASS (0 lỗi) |
| Web production build | `pnpm --filter @cadence/web build` | PASS (build lại toàn bộ route; `public/sw.js` được phục vụ tại `/sw.js`) |
| Build shared / db / api / worker | `pnpm --filter @cadence/<pkg> build` | PASS |
| Migration mới | `0009_collab_docs.sql` | PASS — bảng `note_collab_docs`; đã áp dụng vào `cadence_dev` và tự động trong global-setup của test |
| Worker | `node apps/worker/dist/main.js --once` | PASS — log có thêm `deletedAttachments`; `purgeTrash`/`purgeAccounts` xóa object lưu trữ (local/S3) + trừ quota attachment READY |
| HTTP smoke (API + web đã build, qua proxy `/api`) | `p4-smoke.ps1` | PASS — `/sw.js` 200 (`addEventListener('push')`); 7 trang (`/notes`, `/admin`, `/settings`, `/calendar`, `/search`, `/templates`, `/login`) 200; đăng ký → tạo note → presign → PUT → complete (IMAGE, 70 B) → download (đúng 70 B, `image/png`) → delete qua proxy; `POST /link-preview` với `169.254.169.254` → 422; `POST /notes/:id/collab-token` → 200 kèm `ws://localhost:4000/collab`, `readOnly=false`; `GET /me/push-subscriptions/vapid-public-key` → 200 (`transport: webpush` do `.env` dev có VAPID key) |

**Chi tiết 18 file test API (154 test):** admin 7 · auth 17 · auth2 15 · booking 9 · calendar-share 2 · collab 2 · comments 6 · events 6 · folders-notes 14 · phase3 10 · push 4 · recurrence 13 · reminders 5 · security 3 · sharing 14 · storage 8 · unit 15 · versions 4.

## 2. Bảng PASS/FAIL theo 8 hạng mục

### 2.1 Storage / Attachments / Avatar / Link preview

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Driver S3/MinIO presigned URL + driver local mô phỏng cùng hợp đồng (dev/test) | PASS (local) / **Chưa kiểm chứng** (S3 thật) | `StorageService`: driver `s3` dùng `@aws-sdk/client-s3` + `s3-request-presigner` (PUT/GET ≤5′, swap `S3_PUBLIC_ENDPOINT`); driver `local` ký HMAC-SHA256 token (hết hạn, op, key, mime, max bytes) qua `/api/v1/storage/local/{put,get}/:token`; **chưa chạy với MinIO/S3 thật** (không có Docker) — docker-compose đã thêm MinIO + `minio-init` tạo bucket |
| Presigned PUT ngắn hạn sau khi kiểm tra quyền + quota + extension/allowlist | PASS | `storage.int.spec.ts`: presign 201 trả `uploadUrl` + `headers` + `expiresAt`; thiếu quyền 404/403; `sizeBytes > max_file_size_bytes` → 422 `FILE_TOO_LARGE`; MIME ngoài allowlist / đuôi không khớp MIME → 422 `UNSUPPORTED_FILE_TYPE`; đuôi thực thi → 422 `EXECUTABLE_BLOCKED`; vượt quota → 403 `QUOTA_EXCEEDED`; token sửa/hết hạn → 403 `STORAGE_URL_INVALID`; PUT sai Content-Type → 422 |
| Complete: xác minh magic bytes, chặn executable, ghi sha256, cộng quota trong transaction (kiểm tra lại quota) | PASS | PNG hợp lệ → READY, `sha256` đúng, `kind=IMAGE`, `storage_used_bytes` tăng đúng; complete lần 2 idempotent không cộng quota; giả PNG → 422 `FILE_TYPE_MISMATCH` + dọn object/hàng PENDING; `MZ…` đội lốt PDF → 422 `EXECUTABLE_BLOCKED`; quota bị hạ giữa chừng → 403 `QUOTA_EXCEEDED` + dọn object/hàng; text có NUL → 422; chưa PUT → 422 `FILE_NOT_UPLOADED` |
| Download: kiểm tra quyền trước khi ký URL; VIEWER cần `viewerDownloadEnabled`; note khóa → chặn; stranger 404 | PASS | OWNER tải được; VIEWER mặc định 403 `DOWNLOAD_FORBIDDEN`, khi bật `viewerDownloadEnabled` tải được; stranger 404; note khóa → 403 `NOTE_LOCKED`; tải qua URL trả đúng bytes + `Content-Disposition: attachment` + `nosniff` |
| Xóa mềm + trả quota + xóa object; purge vĩnh viễn note/account dọn object + quota | PASS | DELETE → 200, quota giảm, URL cũ 404; xóa vĩnh viễn note → quota về 0, object bị xóa; worker `purgeTrash`/`purgeAccounts` dọn attachment (đã build + `--once`); test xóa vĩnh viễn qua API |
| Khách tải tệp qua public share link | PASS | `GET /public/s/:token/attachments/:attachmentId/download`: chỉ khi `allowAttachmentDownload` (tắt → 403 `DOWNLOAD_FORBIDDEN`), tệp ngoài phạm vi link → 404, note khóa → 403 `NOTE_LOCKED`, tải đúng nội dung |
| Avatar: presign → PUT → complete, magic bytes, thay thế/xóa, quota, hiển thị `/me` | PASS | `storage.int.spec.ts` (test avatar): PNG → `avatarKey`/`avatarUrl`, `/me.user.avatarUrl` tải đúng ảnh; thay JPG → quota = kích thước mới, ảnh cũ 404; key người khác → 403 `STORAGE_URL_INVALID`; key không tồn tại → 422 `FILE_NOT_UPLOADED`; nội dung không phải ảnh → 422 `FILE_TYPE_MISMATCH`; > 5 MB → 422 `FILE_TOO_LARGE`; DELETE → quota về 0, `avatarUrl=null` |
| Link preview: chống SSRF (chỉ http/https, chặn IP nội bộ/loopback/link-local/metadata, ghim IP, giới hạn redirect/size/timeout, allowlist nhúng) | PASS | Unit: `isPublicAddress` đúng cho 30+ IPv4/IPv6 (kể cả `::ffff:127.0.0.1`); `parseHtmlMeta` bóc og/title/description/image tương đối; `preview` với transport giả: thành công + `embedAllowed` theo `embed_domains_allowlist`, redirect công khai → IP nội bộ bị chặn, quá 3 redirect bị chặn, content-type lạ bị chặn, DNS trả IP nội bộ (kể cả trộn public+private) bị chặn **trước khi fetch**. API: chưa đăng nhập bị chặn CSRF (403); 16 URL nội bộ/không hợp lệ (`127.0.0.1`, `localhost`, `169.254.169.254`, `[::1]`, `10.x`, `172.16.x`, `192.168.x`, thập phân/hex IP, `[::ffff:127.0.0.1]`, `ftp:`, `file:`, `javascript:`, URL có credentials, chuỗi rác) → 422 `URL_NOT_ALLOWED`; Origin lạ → 403 |
| Fetch link preview thật ra Internet | **Chưa kiểm chứng** | Test dương tính dùng transport giả (lookup + fetch inject); môi trường không gọi ra Internet thật |
| UI: tải/gỡ/tải xuống tệp trong note; đổi/xóa avatar trong Cài đặt; xem trước liên kết trong hộp thoại chèn link | PASS (một phần) | Typecheck + build + HTTP smoke; **chưa kiểm chứng tương tác trình duyệt** |

### 2.2 Realtime Yjs/Hocuspocus

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Hocuspocus gắn vào HTTP server API tại `/collab` | PASS | `CollabService` gắn `upgrade` listener trên HTTP server của Nest (`WebSocketServer({ noServer: true })` → `hocuspocus.handleConnection`), không mở cổng riêng |
| Auth bằng ticket ngắn hạn + kiểm tra quyền khi connect | PASS | `POST /notes/:id/collab-token` (JWT `typ=collab`, 120s, cần session Redis còn hiệu lực): stranger 404; VIEWER → `readOnly: true`; EDITOR/OWNER → `readOnly: false`; note khóa chưa unlock → 403 `NOTE_LOCKED`; token sai → provider `authenticationFailed` |
| VIEWER/COMMENTER bị từ chối mọi update | PASS | Provider viewer kết nối được (read-only), ghi vào Y.Doc cục bộ → owner/editor không nhận `HACK-VIEWER` sau 500ms (server gửi `authenticated readonly` và bỏ qua update) |
| Đồng bộ 2 chiều giữa owner và editor | PASS | `collab.int.spec.ts`: owner thêm đoạn → editor nhận; editor thêm đoạn → owner nhận |
| Thu hồi quyền → publish Redis → ngắt kết nối ngay | PASS | Xóa member EDITOR qua API → `SharingService` publish `collab:revoke` → `CollabService` recheck quyền mọi kết nối → provider editor nhận close/disconnect; owner vẫn kết nối; editor không xin được ticket mới (404). Khóa note qua API → publish → kết nối owner bị đóng. Cũng publish khi add/update/remove member, transfer-ownership, accept invite, lock/unlock/remove lock, soft delete/permanent delete note |
| Lưu trạng thái Yjs & khôi phục khi reconnect | PASS | Migration `0009_collab_docs.sql` (`note_collab_docs`); `onStoreDocument` upsert state; test: ngắt hết kết nối → state lưu DB → reconnect owner khôi phục đúng nội dung (`Xin chào realtime`, `Từ editor`, không có `HACK-VIEWER`) |
| Web: bật/tắt đồng soạn thảo, trạng thái kết nối, chỉ đọc | PASS (một phần) | `note-workspace.tsx`: nút "Đồng soạn thảo" (TipTap `Collaboration` + `HocuspocusProvider`, khởi tạo Yjs từ nội dung note khi tài liệu trống, autosave REST vẫn chạy cho editor, viewer không autosave, dừng thì tải lại bản mới nhất từ server) — typecheck + build + HTTP smoke; **chưa kiểm chứng tương tác trình duyệt** |
| Con trỏ/hiện diện (awareness UI) | Chưa triển khai | Chưa vẽ con trỏ người khác trong editor |

### 2.3 Web Push thật (VAPID + service worker + nút đăng ký)

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Gửi Web Push thật qua VAPID (web-push) | PASS (unit với sender giả) / **Chưa kiểm chứng** (thiết bị thật) | `WebPushProvider` gọi `webpush.sendNotification` với `vapidDetails`, TTL 3600, payload JSON `{title, body, data, url}` (test `push.int.spec.ts`: kiểm tra subscription `keys.auth` base64url, payload, options). `PushService` tự chọn `WebPushProvider` khi có `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` và `PUSH_PROVIDER != mock` (smoke dev: `transport: webpush`) |
| Xử lý 404/410 (hết hạn) → tắt ngay; lỗi khác → tắt sau 5 lần; thành công → `last_success_at` | PASS | Test với transport giả: 410 → `is_active=false`, `failure_count=1`, không gọi lại; lỗi mạng 5 lần → tắt; thành công → `last_success_at` có giá trị, `failure_count=0` |
| Endpoint lấy khóa công khai VAPID + nút bật/tắt trên trình duyệt | PASS (một phần) | `GET /me/push-subscriptions/vapid-public-key` (cần đăng nhập, 401 nếu không) → `{publicKey, enabled, transport}`; `public/sw.js` xử lý `push` + `notificationclick`; `lib/push.ts` (`enableWebPush`, `disableWebPushOnThisDevice`, `urlBase64ToUint8Array` — 2 unit test); Settings có nút "Bật thông báo đẩy trên trình duyệt này"/"Tắt trên trình duyệt này" + thông báo lỗi quyền bị từ chối. `/sw.js` trả 200 qua web đã build |
| Gửi thật tới trình duyệt/ FCM/APNs | **Chưa kiểm chứng** | Cần trình duyệt thật + mạng; môi trường test đặt `PUSH_PROVIDER=mock` |
| Thông báo đẩy đến từ kênh PUSH khi bật preference | PASS | `push.int.spec.ts`: bật PUSH, tắt IN_APP/EMAIL cho `NEW_COMMENT` → transport nhận đúng payload khi có bình luận mới (không tạo in-app/email) |

### 2.4 UI quản trị job trong `/admin`

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Tab "Hàng đợi job" trong `/admin`: counts 6 trạng thái, danh sách job lỗi, nút Thử lại, làm mới, tự làm mới 15s | PASS (một phần) | `components/admin/admin-jobs.tsx` + tab mới trong `admin-view.tsx`; API đã test đầy đủ ở `phase3.int.spec.ts` (test 10); web typecheck + build + HTTP smoke `/admin` 200; **chưa kiểm chứng tương tác trình duyệt** |

### 2.5 Share link công khai cho calendar

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Tạo link VIEW cho calendar (chỉ OWNER); COMMENT/EDIT bị từ chối; tối đa 1 link active | PASS | `calendar-share.int.spec.ts`: non-member 404, member VIEWER 403; VIEW → 201; EDIT/COMMENT → 422 `INVALID_STATE`; tạo lần 2 → 409 `SHARE_LINK_EXISTS`; PATCH sang COMMENT → 422; list không lộ token; reveal trả token gốc; link hết hạn được tự thu hồi khi tạo link mới |
| Guest xem metadata/content/lịch sự kiện theo privacy; lặp mở rộng | PASS | Guest metadata `resourceType=calendar` (title, color, timezone, permission VIEW, hasPassword, expiresAt); content trả calendar; `GET /public/s/:token/calendar?from&to`: sự kiện FULL_DETAILS đầy đủ, BUSY_ONLY chỉ `{busy,isAllDay,startAt,endAt}` (không id/tiêu đề/mô tả/địa điểm — kiểm tra JSON), PRIVATE bị loại hoàn toàn; chuỗi lặp mở rộng 2 occurrence; calendar default BUSY_ONLY → mọi sự kiện không override chỉ còn khung bận; ngoài khoảng rỗng; khoảng ngược/quá dài → 422 `INVALID_RANGE` |
| Mật khẩu, hết hạn, thu hồi, tắt toàn hệ thống | PASS | Link có mật khẩu: metadata/calendar → 401 `SHARE_LINK_PASSWORD_REQUIRED`; sai mật khẩu 401; unlock đúng → xem được; hết hạn → 404; thu hồi → 404; `public_share_links_enabled=false` → 404 |
| Web: ShareModal cho calendar có tab "Link công khai" (chỉ VIEW, ẩn tùy chọn tải tệp); trang `/s/[token]` hiển thị lịch đọc-only theo tháng | PASS (một phần) | Typecheck + build + HTTP smoke; **chưa kiểm chứng tương tác trình duyệt** |

### 2.6 Kéo-thả / resize sự kiện trên lịch

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Bật kéo-thả & đổi độ dài cho calendar user có quyền EDITOR/OWNER; sự kiện bận/không quyền không kéo được | PASS (một phần) | `calendar-view.tsx`: `editable`/`startEditable`/`durationEditable` theo role; `eventDrop`/`eventResize` → PATCH `/events/:id` (timed: `startAt`/`endAt`; all-day: `startDate`/`endDate`); sự kiện lặp chỉ sửa lần này (`scope=single&occurrence=`); lỗi → `info.revert()` + toast; kéo giữa hàng cả ngày ↔ khung giờ bị hoàn tác kèm thông báo |
| Kiểm chứng thao tác kéo-thả trên trình duyệt | **Chưa kiểm chứng** | Chỉ typecheck + build + HTTP smoke; backend PATCH thời gian đã được test ở `events`/`recurrence` tests |
| Chuyển loại cả ngày ↔ theo giờ bằng kéo-thả | Chưa triển khai | Hiện hoàn tác kèm thông báo; đổi loại qua modal sự kiện |

### 2.7 Sửa RRULE của chuỗi đã tạo

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Backend PATCH `scope=all` đổi RRULE (FREQ/INTERVAL/BYDAY/COUNT/UNTIL), bỏ lặp (rrule=null) | PASS | `calendar-share.int.spec.ts` (test RRULE): `FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4` → đổi `FREQ=DAILY;COUNT=3` (3 occurrence liên tiếp) → đổi `FREQ=WEEKLY;INTERVAL=2;UNTIL=20270720T235959Z` (2 occurrence) → `rrule=null` thành sự kiện đơn (1 item, exception cũ bị xóa); rrule lỗi (`FREQ=SECONDLY`, thiếu FREQ) → 422 `INVALID_RECURRENCE`; `scope=single` không đổi quy tắc; sự kiện đơn không thêm lại rrule → 422 |
| Web: form sửa sự kiện lặp hiển thị & sửa được RRULE khi chọn "Tất cả các lần"; đổ sẵn quy tắc hiện tại; bỏ lặp | PASS (một phần) | `event-modal.tsx`: `parseRrule` đổ FREQ/INTERVAL/BYDAY/COUNT/UNTIL; builder hiện khi `mode=edit + editScope=all`; chỉ gửi `rrule` mới khi người dùng sửa (hoặc giữ nguyên rrule cũ); chọn "Không lặp" → gửi `rrule: null`; ghi chú thay đổi quy tắc sẽ đặt lại ngoại lệ. Typecheck + build + HTTP smoke; **chưa kiểm chứng tương tác trình duyệt** |
| Đổi RRULE cho "Lần này và các lần sau" (`following`) | Chưa triển khai | Chỉ hỗ trợ sửa RRULE với `scope=all`; `following` giữ quy tắc cũ (UI ghi rõ) |

### 2.8 Nút Share folder trên web

| Yêu cầu | Trạng thái | Bằng chứng |
| --- | --- | --- |
| Nút chia sẻ trên thư mục (OWNER) mở ShareModal với thành viên / lời mời / link công khai / hoạt động | PASS (một phần) | `folder-panel.tsx`: nút icon "Chia sẻ thư mục" cho `role=OWNER`, mở `ShareModal type="folders"`, làm mới danh sách thư mục khi thay đổi; API folder members/invites/share-links đã test từ Phase 2; typecheck + build + HTTP smoke; **chưa kiểm chứng tương tác trình duyệt** |

## 3. Quyết định & khác biệt

1. **Lưu trữ**: `StorageService` có 2 driver (`local` mặc định cho dev/test, `s3` cho MinIO/S3). Driver local ký token HMAC-SHA256 (khóa dẫn xuất từ `ENCRYPTION_KEY`) với cùng hợp đồng presigned URL (`method`, `headers`, `expiresAt`) và được miễn CSRF token (bảo vệ bằng chữ ký + hạn ≤5′ + vẫn kiểm tra Origin). Bucket S3/MinIO: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`.
2. **Kiểm tra tệp**: whitelist MIME + đuôi khớp MIME; chặn đuôi thực thi/script/tài liệu macro/svg/html; magic bytes cho png/jpeg/gif/webp/pdf/mp4/mp3; văn bản phải là UTF-8 không có NUL; chặn `MZ`/ELF/Mach-O/`#!`/zip đội lốt văn bản. Khi complete thất bại (sai loại/thực thi/quota) → xóa object + hàng PENDING để không rò rỉ dung lượng.
3. **Quota**: kiểm tra ở presign và kiểm tra lại trong transaction `FOR UPDATE` ở complete; xóa tệp/avatar hoặc xóa vĩnh viễn note/account trừ `storage_used_bytes` ngay; worker purge cũng xóa object + trừ quota attachment READY. `viewerDownloadEnabled` của note áp cho VIEWER (OWNER/EDITOR/COMMENTER luôn tải được; note khóa → `NOTE_LOCKED`).
4. **Avatar**: dùng presign + complete (`POST /me/avatar/presign`, `POST /me/avatar/complete`, `DELETE /me/avatar`, `GET /me/avatar`); ảnh ≤ 5 MB; `GET /me` trả thêm `user.avatarUrl` (URL ký 15′). Không có endpoint avatar công khai cho người khác.
5. **Link preview**: chỉ `http/https`, không credentials, chặn tên miền nội bộ (`localhost`, `.local`, `.internal`) và mọi IP không public; DNS resolve tất cả địa chỉ, chỉ cần 1 địa chỉ không public là chặn; ghim IP đã kiểm tra vào request (chống DNS rebinding); tối đa 3 redirect (mỗi hop kiểm tra lại), timeout 4s, body ≤ 256 KB, chỉ nhận `text/html`/`application/xhtml+xml`; `embedAllowed` theo `embed_domains_allowlist`.
6. **Realtime**: ticket JWT `typ=collab` 120s (không dùng cookie trực tiếp cho WS); `onAuthenticate` kiểm tra chữ ký, `session:active:{sid}` trong Redis, quyền xem (từ chối nếu note khóa chưa unlock), đặt `readOnly` nếu không có `edit_content`; thu hồi qua kênh Redis `collab:revoke` (`{type:'recheck'}`) — mọi instance API kiểm tra lại quyền các kết nối đang mở của mình và đóng kết nối mất quyền/bị hạ quyền; trạng thái Yjs lưu ở `note_collab_docs` (debounce 1.2s, lưu ngay khi đóng kết nối cuối; `flushAll` khi shutdown). Web vẫn dùng autosave REST để lưu bản TipTap JSON vào note; tài liệu Yjs là nguồn trong phiên đồng soạn.
7. **Web Push**: chọn transport theo `PUSH_PROVIDER` + VAPID key; `PUSH_PROVIDER=mock` hoặc thiếu khóa → `MockPushProvider` (ghi Redis `push:outbox`, dùng cho test/dev); 404/410 từ dịch vụ push → tắt subscription ngay, lỗi khác → tắt sau 5 lần. Service worker `/sw.js` không cache (chỉ push + notificationclick), mở/focus tab theo `data.url`.
8. **Calendar share link**: chỉ permission `VIEW` (COMMENT/EDIT → 422 `INVALID_STATE`), `allowAttachmentDownload` luôn false; link hết hạn nhưng chưa thu hồi sẽ được tự động thu hồi khi tạo link mới (thay vì chặn 409); sự kiện công khai dùng chung bộ mở rộng lặp + privacy của `EventsService` với role VIEWER; phạm vi ngày giới hạn bởi `LIMITS.EVENT_RANGE_MAX_DAYS`.
9. **RRULE edit**: cho phép `rrule: null` (bỏ lặp) ở `scope=all`; thay đổi thời gian/quy tắc sẽ reset exception của chuỗi (hành vi Phase 1/2 đã có, UI ghi chú); form chỉ gửi `rrule` khi người dùng sửa để tránh chuẩn hóa lại quy tắc không cần thiết.
10. **Worker**: thêm `@aws-sdk/client-s3` cho worker để xóa object khi `STORAGE_DRIVER=s3`; local driver xóa file dưới `STORAGE_LOCAL_DIR` (mặc định `.tools/storage`).
11. **Docker Compose**: thêm `minio-init` tạo bucket `cadence`; api/worker dùng `STORAGE_DRIVER=s3` + endpoint `http://minio:9000` (public `http://localhost:9000`), `COLLAB_PUBLIC_URL=ws://localhost:4000/collab`.

## 4. Chưa kiểm chứng / chưa triển khai

- **Chưa kiểm chứng với dịch vụ thật**: MinIO/S3 (Docker Compose chưa chạy), gửi Web Push thật tới trình duyệt/FCM/APNs, fetch link preview ra Internet thật, OAuth/SMTP/SMS/Webhook thật như các báo cáo trước.
- **Chưa kiểm chứng tương tác trình duyệt** cho toàn bộ UI mới (tệp đính kèm, avatar, xem trước liên kết, đồng soạn thảo, nút bật Web Push, tab Hàng đợi job, ShareModal calendar, trang lịch công khai, kéo-thả/resize lịch, sửa RRULE, nút Share folder) — mới có typecheck + unit test helper + build + HTTP smoke.
- **Chưa triển khai**: con trỏ/hiện diện awareness trong editor cộng tác; kéo-thả chuyển loại cả ngày ↔ theo giờ; sửa RRULE cho `scope=following`; upload avatar dạng multipart (đang dùng presign+complete); quét virus nâng cao (chỉ kiểm tra magic/extension).
- Vẫn như trước: Playwright E2E, load test p95, audit WCAG 2.1 AA, GitHub Actions CI chạy thật (chưa có môi trường).

**Trạng thái: cả 8 hạng mục yêu cầu đã được triển khai; phần backend/API đều có test thật và PASS (154/154 test API), UI mới dừng ở mức typecheck + build + HTTP smoke, các mục cần dịch vụ/trình duyệt thật được ghi rõ "Chưa kiểm chứng" ở trên.**
