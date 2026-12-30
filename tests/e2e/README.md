# E2E (Playwright) — Phase 3

Thư mục này dành cho bộ kiểm thử đầu-cuối Playwright theo kế hoạch 3 phase:

- Phase 1–2: kiểm chứng bằng unit/integration test thật (Vitest + Supertest trên PostgreSQL/Redis thật) — xem `apps/api/test`, `packages/shared/src/permissions/can.test.ts`, `apps/web/src/lib/*.test.ts`.
- Phase 3: bổ sung Playwright (`playwright.config.ts`, `*.spec.ts`) cho các luồng chính: đăng ký → xác thực email → tạo folder/note → chỉnh sửa đồng thời; chia sẻ + share link có mật khẩu; booking công khai (chọn slot → nhận email → hủy/đổi giờ); nhắc nhở; 2FA/OTP; giao diện responsive 360px, dark mode, bàn phím.

Chưa có file spec nào ở đây để tránh để lại test giả/placeholder chưa từng chạy.