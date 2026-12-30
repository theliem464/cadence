/**
 * Mã lỗi chuẩn REST của Cadence + thông điệp song ngữ (vi/en).
 * `code` cố định tiếng Anh; `message` được API chọn theo Accept-Language / locale người dùng.
 */
export const ERROR_MESSAGES = {
  VALIDATION_ERROR: { vi: 'Dữ liệu gửi lên không hợp lệ.', en: 'The submitted data is invalid.' },
  INVALID_CONTENT: { vi: 'Nội dung ghi chú không hợp lệ.', en: 'The note content is invalid.' },
  UNAUTHENTICATED: { vi: 'Bạn cần đăng nhập để tiếp tục.', en: 'You need to sign in to continue.' },
  INVALID_CREDENTIALS: { vi: 'Thông tin đăng nhập không đúng.', en: 'Invalid sign-in credentials.' },
  ACCOUNT_LOCKED: { vi: 'Tài khoản đang bị khóa. Vui lòng liên hệ quản trị viên.', en: 'This account is locked. Please contact an administrator.' },
  ACCOUNT_DISABLED: { vi: 'Tài khoản đã bị vô hiệu hóa.', en: 'This account has been disabled.' },
  ACCOUNT_PENDING_DELETION: { vi: 'Tài khoản đang chờ xóa.', en: 'This account is pending deletion.' },
  TOKEN_EXPIRED: { vi: 'Phiên đăng nhập đã hết hạn.', en: 'Your session has expired.' },
  TOKEN_INVALID_OR_EXPIRED: { vi: 'Liên kết không hợp lệ hoặc đã hết hạn.', en: 'The link is invalid or has expired.' },
  REFRESH_TOKEN_INVALID: { vi: 'Phiên làm việc không hợp lệ. Vui lòng đăng nhập lại.', en: 'Invalid session. Please sign in again.' },
  REFRESH_REUSE_DETECTED: { vi: 'Phát hiện token cũ bị dùng lại. Toàn bộ chuỗi phiên đã bị thu hồi.', en: 'Refresh token reuse detected. The whole session family has been revoked.' },
  CSRF_TOKEN_INVALID: { vi: 'Thiếu hoặc sai CSRF token.', en: 'Missing or invalid CSRF token.' },
  ORIGIN_NOT_ALLOWED: { vi: 'Origin không được phép.', en: 'Origin is not allowed.' },
  RATE_LIMITED: { vi: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau.', en: 'Too many requests. Please try again later.' },
  FORBIDDEN: { vi: 'Bạn không có quyền thực hiện hành động này.', en: 'You do not have permission to perform this action.' },
  NOT_FOUND: { vi: 'Không tìm thấy tài nguyên.', en: 'Resource not found.' },
  CONFLICT: { vi: 'Dữ liệu bị xung đột.', en: 'The request conflicts with existing data.' },
  VERSION_CONFLICT: { vi: 'Ghi chú đã được cập nhật ở nơi khác. Bản nháp của bạn chưa được lưu.', en: 'The note was updated elsewhere. Your draft was not saved.' },
  DUPLICATE_NAME: { vi: 'Tên đã tồn tại trong cùng thư mục.', en: 'That name already exists in this folder.' },
  DUPLICATE_TAG: { vi: 'Thẻ đã tồn tại.', en: 'That tag already exists.' },
  EMAIL_TAKEN: { vi: 'Email này đã được sử dụng.', en: 'This email is already in use.' },
  PHONE_TAKEN: { vi: 'Số điện thoại này đã được sử dụng.', en: 'This phone number is already in use.' },
  WEAK_PASSWORD: { vi: 'Mật khẩu quá yếu hoặc quá phổ biến.', en: 'The password is too weak or too common.' },
  REGISTRATION_DISABLED: { vi: 'Hệ thống đang tắt đăng ký tự do.', en: 'Self-registration is currently disabled.' },
  EMAIL_NOT_VERIFIED: { vi: 'Bạn cần xác thực email trước khi dùng tính năng này.', en: 'You must verify your email before using this feature.' },
  EMAIL_ALREADY_VERIFIED: { vi: 'Email đã được xác thực.', en: 'Email is already verified.' },
  FOLDER_DEPTH_EXCEEDED: { vi: 'Thư mục vượt quá độ sâu tối đa 10 cấp.', en: 'Folder nesting exceeds the maximum depth of 10.' },
  FOLDER_CYCLE: { vi: 'Không thể di chuyển thư mục vào chính nhánh con của nó.', en: 'A folder cannot be moved into its own subtree.' },
  FOLDER_DELETED: { vi: 'Thư mục chứa nội dung này đang ở trong thùng rác.', en: 'The parent folder is in the trash.' },
  PARENT_DELETED: { vi: 'Thư mục cha không còn tồn tại hoặc đang bị xóa.', en: 'The parent folder no longer exists or is deleted.' },
  INVALID_MOVE: { vi: 'Không thể di chuyển tới vị trí này.', en: 'Cannot move to this location.' },
  INVALID_RANGE: { vi: 'Khoảng thời gian không hợp lệ.', en: 'The time range is invalid.' },
  INVALID_TIMEZONE: { vi: 'Múi giờ không hợp lệ.', en: 'Invalid timezone.' },
  INVALID_RECURRENCE: { vi: 'Quy tắc lặp không hợp lệ.', en: 'Invalid recurrence rule.' },
  RECURRENCE_NOT_SUPPORTED: { vi: 'Sự kiện lặp sẽ được hỗ trợ ở giai đoạn sau.', en: 'Recurring events are not available yet.' },
  END_BEFORE_START: { vi: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.', en: 'The end time must be after the start time.' },
  NOTE_LOCKED: { vi: 'Ghi chú đang bị khóa. Hãy mở khóa để xem nội dung.', en: 'This note is locked. Unlock it to view the content.' },
  ALREADY_LOCKED: { vi: 'Ghi chú đã được khóa.', en: 'The note is already locked.' },
  NOT_LOCKED: { vi: 'Ghi chú không bị khóa.', en: 'The note is not locked.' },
  WEAK_PIN: { vi: 'Mã PIN/mật khẩu khóa quá yếu.', en: 'The lock PIN/password is too weak.' },
  NOTE_LOCK_LOCKED_OUT: { vi: 'Nhập sai quá nhiều lần. Tạm thời không thể mở khóa.', en: 'Too many failed attempts. Unlocking is temporarily disabled.' },
  INVALID_UNLOCK_SECRET: { vi: 'Mã PIN/mật khẩu không đúng.', en: 'Incorrect PIN/password.' },
  REAUTH_REQUIRED: { vi: 'Cần xác thực lại để thực hiện hành động này.', en: 'Re-authentication is required for this action.' },
  LAST_SUPER_ADMIN: { vi: 'Phải luôn còn ít nhất một SUPER_ADMIN.', en: 'At least one SUPER_ADMIN must remain.' },
  CANNOT_CHANGE_OWNER: { vi: 'Không thể đổi vai trò OWNER trực tiếp; hãy dùng chuyển quyền sở hữu.', en: 'The OWNER role cannot be changed directly; use ownership transfer.' },
  QUOTA_BELOW_USAGE: { vi: 'Hạn mức không được thấp hơn dung lượng đã dùng.', en: 'Quota cannot be lower than current usage.' },
  OWNERSHIP_TRANSFER_REQUIRED: { vi: 'Bạn còn tài nguyên đang chia sẻ. Hãy chuyển quyền sở hữu trước khi xóa tài khoản.', en: 'You still own shared resources. Transfer ownership before deleting your account.' },
  PUBLIC_LINKS_DISABLED: { vi: 'Quản trị viên đã tắt link công khai toàn hệ thống.', en: 'Public share links are disabled system-wide.' },
  SHARE_LINK_EXISTS: { vi: 'Tài nguyên đã có link công khai đang hoạt động.', en: 'This resource already has an active share link.' },
  SHARE_LINK_PASSWORD_REQUIRED: { vi: 'Link này được bảo vệ bằng mật khẩu.', en: 'This link is password protected.' },
  INVALID_LINK_PASSWORD: { vi: 'Mật khẩu link không đúng.', en: 'Incorrect link password.' },
  GUEST_NAME_REQUIRED: { vi: 'Vui lòng nhập tên hiển thị khi bình luận.', en: 'A display name is required to comment.' },
  ALREADY_MEMBER: { vi: 'Người dùng đã là thành viên của tài nguyên này.', en: 'The user is already a member of this resource.' },
  INVITE_PENDING: { vi: 'Đã có lời mời đang chờ cho email này.', en: 'A pending invite already exists for this email.' },
  INVITE_NOT_PENDING: { vi: 'Lời mời không còn ở trạng thái chờ.', en: 'The invite is no longer pending.' },
  TARGET_NOT_MEMBER: { vi: 'Người nhận không phải là thành viên của tài nguyên.', en: 'The recipient is not a member of this resource.' },
  EMAIL_MISMATCH: { vi: 'Email tài khoản không khớp với email được mời.', en: 'The account email does not match the invited email.' },
  LAST_LOGIN_METHOD: { vi: 'Không thể hủy phương thức đăng nhập cuối cùng.', en: 'The last sign-in method cannot be removed.' },
  IDENTITY_ALREADY_LINKED: { vi: 'Tài khoản này đã được liên kết.', en: 'This identity is already linked.' },
  OAUTH_STATE_INVALID: { vi: 'Phiên đăng nhập OAuth không hợp lệ hoặc đã hết hạn.', en: 'The OAuth sign-in state is invalid or expired.' },
  UNSUPPORTED_PROVIDER: { vi: 'Nhà cung cấp đăng nhập không được hỗ trợ.', en: 'Unsupported sign-in provider.' },
  ACCOUNT_LINK_REQUIRED: { vi: 'Email này đã có tài khoản. Hãy đăng nhập và liên kết nhà cung cấp trong phần cài đặt.', en: 'An account with this email already exists. Sign in and link the provider in settings.' },
  OTP_COOLDOWN: { vi: 'Vui lòng chờ trước khi gửi lại mã OTP.', en: 'Please wait before requesting another OTP.' },
  OTP_INVALID: { vi: 'Mã OTP không đúng hoặc đã hết hạn.', en: 'The OTP code is incorrect or expired.' },
  OTP_MAX_ATTEMPTS: { vi: 'Bạn đã nhập sai OTP quá số lần cho phép.', en: 'Too many incorrect OTP attempts.' },
  INVALID_2FA_CODE: { vi: 'Mã xác thực 2 lớp không đúng.', en: 'The two-factor code is invalid.' },
  TOTP_ALREADY_ENABLED: { vi: 'Xác thực 2 lớp đã được bật.', en: 'Two-factor authentication is already enabled.' },
  UNSUPPORTED_FILE_TYPE: { vi: 'Loại tệp không được phép.', en: 'This file type is not allowed.' },
  FILE_TOO_LARGE: { vi: 'Tệp vượt quá dung lượng cho phép.', en: 'The file exceeds the allowed size.' },
  QUOTA_EXCEEDED: { vi: 'Bạn đã vượt hạn mức lưu trữ.', en: 'Your storage quota is exceeded.' },
  FILE_TYPE_MISMATCH: { vi: 'Nội dung tệp không khớp với loại tệp khai báo.', en: 'File content does not match its declared type.' },
  EXECUTABLE_BLOCKED: { vi: 'Tệp thực thi bị chặn.', en: 'Executable files are blocked.' },
  DOWNLOAD_FORBIDDEN: { vi: 'Bạn không được phép tải tệp đính kèm này.', en: 'You are not allowed to download this attachment.' },
  URL_NOT_ALLOWED: { vi: 'Địa chỉ URL không được phép.', en: 'This URL is not allowed.' },
  SLOT_TAKEN: { vi: 'Khung giờ này vừa được đặt. Vui lòng chọn khung giờ khác.', en: 'That slot was just booked. Please choose another.' },
  SLOT_OUTSIDE_AVAILABILITY: { vi: 'Khung giờ không nằm trong lịch rảnh.', en: 'The slot is outside availability.' },
  TOO_SOON: { vi: 'Khung giờ quá gần để đặt trước.', en: 'The slot is too soon to book.' },
  TOO_FAR: { vi: 'Khung giờ vượt quá thời hạn đặt trước.', en: 'The slot is too far in advance.' },
  INVALID_STATE: { vi: 'Trạng thái hiện tại không cho phép thao tác này.', en: 'The current state does not allow this action.' },
  IDEMPOTENCY_CONFLICT: { vi: 'Idempotency-Key đã được dùng với dữ liệu khác.', en: 'The Idempotency-Key was already used with a different payload.' },
  ACTIVE_BOOKINGS_EXIST: { vi: 'Vẫn còn booking đang hoạt động.', en: 'Active bookings still exist.' },
  SLUG_TAKEN: { vi: 'Slug đã được sử dụng.', en: 'That slug is already taken.' },
  OVERLAPPING_RULES: { vi: 'Các khung giờ rảnh bị chồng lấn.', en: 'Availability rules overlap.' },
  INVALID_ANCHOR: { vi: 'Vùng chọn bình luận không hợp lệ.', en: 'The comment anchor is invalid.' },
  TEMPLATE_READONLY: { vi: 'Không thể sửa template hệ thống.', en: 'System templates cannot be edited.' },
  EXPORT_IN_PROGRESS: { vi: 'Bạn đang có một yêu cầu xuất dữ liệu chưa hoàn tất.', en: 'You already have an export in progress.' },
  JOB_NOT_FOUND: { vi: 'Không tìm thấy job.', en: 'Job not found.' },
  JOB_NOT_FAILED: { vi: 'Chỉ có thể thử lại job đang ở trạng thái lỗi.', en: 'Only failed jobs can be retried.' },
  FILE_NOT_UPLOADED: { vi: 'Tệp chưa được tải lên hoặc tải lên chưa hoàn tất.', en: 'The file has not been uploaded yet.' },
  STORAGE_URL_INVALID: { vi: 'Liên kết tải tệp không hợp lệ hoặc đã hết hạn.', en: 'The file URL is invalid or has expired.' },
  INTERNAL_ERROR: { vi: 'Đã có lỗi xảy ra phía máy chủ.', en: 'An internal server error occurred.' },
  SERVICE_UNAVAILABLE: { vi: 'Dịch vụ tạm thời không khả dụng.', en: 'The service is temporarily unavailable.' },
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export function localizeError(code: ErrorCode, lang: 'vi' | 'en'): string {
  return ERROR_MESSAGES[code][lang];
}

/** Định dạng lỗi thống nhất: { error: { code, message, details, requestId } } */
export interface ApiErrorBody {
  error: {
    code: ErrorCode | string;
    message: string;
    details: unknown;
    requestId: string;
  };
}