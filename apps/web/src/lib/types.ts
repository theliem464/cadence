/** Kiểu dữ liệu API dùng chung cho toàn bộ frontend (khớp hợp đồng API /api/v1). */

export type GlobalRole = 'USER' | 'ADMIN' | 'SUPER_ADMIN';
export type UserStatus = 'ACTIVE' | 'LOCKED' | 'DISABLED' | 'PENDING_DELETION';
export type ResourceRole = 'OWNER' | 'EDITOR' | 'COMMENTER' | 'VIEWER';
export type AccessVia = 'owner_field' | 'folder_owner' | 'direct' | 'folder_inherited' | 'none';
export type Locale = 'vi' | 'en';
export type ThemeMode = 'light' | 'dark' | 'system';
export type TimeFormat = '12h' | '24h';
export type DateFormat = 'DD/MM/YYYY' | 'YYYY-MM-DD';
export type WeekStart = 'Mon' | 'Sun';
export type Visibility = 'FULL_DETAILS' | 'BUSY_ONLY' | 'PRIVATE';
export type EventStatus = 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';

export interface Paged<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PublicUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarKey: string | null;
  /** URL tải ảnh đại diện ngắn hạn (chỉ có trong GET /me) */
  avatarUrl?: string | null;
  globalRole: GlobalRole;
  status: UserStatus;
  storageQuotaBytes: number;
  storageUsedBytes: number;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Preferences {
  timezone: string;
  locale: Locale;
  timeFormat: TimeFormat;
  dateFormat: DateFormat;
  weekStart: WeekStart;
  theme: ThemeMode;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  defaultReminderOffsets: number[];
}

export interface MeResponse {
  user: PublicUser;
  preferences: Preferences | null;
  auth: {
    hasPassword: boolean;
    twoFactorEnabled: boolean;
    linkedProviders?: Array<{ provider: 'GOOGLE' | 'GITHUB' | 'MICROSOFT'; email: string | null; linkedAt: string }>;
  };
}

export interface LoginResponse {
  user: PublicUser;
  newLogin?: { isNewIp: boolean; isNewDevice: boolean };
  csrfToken?: string;
}

export interface SessionItem {
  id: string;
  deviceName: string | null;
  browser: string | null;
  os: string | null;
  ipAddress: string | null;
  lastActiveAt: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface LoginLogItem {
  id: string;
  method: string;
  success: boolean;
  ipAddress: string | null;
  deviceName: string | null;
  browser: string | null;
  os: string | null;
  failureReason: string | null;
  isNewIp: boolean;
  isNewDevice: boolean;
  createdAt: string;
}

// ---------------------------------------------------------------- folders
export interface Folder {
  id: string;
  ownerId: string;
  parentId: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  sortOrder?: number;
  depth: number;
  role: ResourceRole;
  via: AccessVia;
  deletedAt: string | null;
  purgeAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImpactUser {
  userId: string;
  displayName: string | null;
  email: string | null;
}

export interface MoveImpact {
  loses: ImpactUser[];
  gains: ImpactUser[];
}

export interface FolderMoveImpact extends MoveImpact {
  folderId: string;
  fromParentId: string | null;
  toParentId: string | null;
}

export interface NoteMoveImpact extends MoveImpact {
  noteId: string;
  fromFolderId: string | null;
  toFolderId: string | null;
}

// ---------------------------------------------------------------- notes
export type NoteScope = 'all' | 'pinned' | 'favorite' | 'archived' | 'trash';

export interface NoteState {
  isPinned: boolean;
  isFavorite: boolean;
  isArchived: boolean;
}

export interface NoteListItem {
  id: string;
  ownerId: string;
  folderId: string | null;
  title: string | null;
  excerpt: string | null;
  version: number;
  isLocked: boolean;
  role: ResourceRole;
  via: AccessVia;
  state: NoteState;
  isDeleted: boolean;
  deletedAt: string | null;
  purgeAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteTag {
  id: string;
  name: string;
  color: string;
  ownerId: string;
}

export interface NoteFull {
  id: string;
  ownerId: string;
  folderId: string | null;
  title: string | null;
  contentJson: Record<string, unknown>;
  contentText: string;
  version: number;
  viewerDownloadEnabled: boolean;
  isLocked: boolean;
  role: ResourceRole;
  via: AccessVia;
  tags: NoteTag[];
  state: NoteState;
  isDeleted: boolean;
  deletedAt: string | null;
  purgeAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- tags
export interface Tag {
  id: string;
  ownerId: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- calendars & events
export interface Calendar {
  id: string;
  ownerId: string;
  name: string;
  color: string;
  timezone: string;
  defaultVisibility: Visibility;
  isDefault: boolean;
  role: ResourceRole;
  via: AccessVia;
  createdAt: string;
  updatedAt: string;
}

export interface FullEvent {
  busy?: undefined;
  id: string;
  calendarId: string;
  createdBy: string;
  title: string;
  description: string | null;
  locationText: string | null;
  locationUrl: string | null;
  meetingUrl: string | null;
  color: string | null;
  isAllDay: boolean;
  startAt: string | null;
  endAt: string | null;
  startDate: string | null;
  endDate: string | null;
  timezone: string;
  visibilityOverride: Visibility | null;
  status: EventStatus;
  isRecurring: boolean;
  /** Phase 2: trường lặp & occurrence (chỉ có khi sự kiện lặp / là 1 lần lặp) */
  rrule?: string | null;
  recurrenceTz?: string | null;
  seriesId?: string;
  isRecurringOccurrence?: boolean;
  occurrenceKey?: string | null;
  occurrenceStartAt?: string | null;
  originalStartAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EventAttendeeInput {
  userId?: string;
  email?: string;
  displayName?: string;
}

export interface BusyEvent {
  busy: true;
  isAllDay: boolean;
  startAt?: string;
  endAt?: string;
  startDate?: string;
  endDate?: string;
}

export type ApiEvent = FullEvent | BusyEvent;

export interface CreateEventPayload {
  calendarId: string;
  title: string;
  description?: string | null;
  locationText?: string | null;
  locationUrl?: string | null;
  meetingUrl?: string | null;
  color?: string | null;
  timezone: string;
  visibilityOverride?: Visibility | null;
  status?: EventStatus;
  isAllDay: false;
  startAt: string;
  endAt: string;
  rrule?: string | null;
  attendees?: EventAttendeeInput[];
  reminders?: number[];
}

export interface CreateEventAllDayPayload {
  calendarId: string;
  title: string;
  description?: string | null;
  locationText?: string | null;
  locationUrl?: string | null;
  meetingUrl?: string | null;
  color?: string | null;
  timezone: string;
  visibilityOverride?: Visibility | null;
  status?: EventStatus;
  isAllDay: true;
  startDate: string;
  endDate: string;
  rrule?: string | null;
  attendees?: EventAttendeeInput[];
  reminders?: number[];
}

export type CreateEventInput = CreateEventPayload | CreateEventAllDayPayload;

export interface UpdateEventInput {
  title?: string;
  description?: string | null;
  locationText?: string | null;
  locationUrl?: string | null;
  meetingUrl?: string | null;
  color?: string | null;
  timezone?: string;
  visibilityOverride?: Visibility | null;
  status?: EventStatus;
  isAllDay?: boolean;
  startAt?: string | null;
  endAt?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  rrule?: string | null;
  attendees?: EventAttendeeInput[];
}

// ---------------------------------------------------------------- admin
export interface AdminDashboard {
  users: { total: number; active: number; locked: number; newLast30Days: number };
  notes: { total: number };
  events: { total: number };
  bookings: { total: number };
  storage: { usedBytes: number; quotaBytes: number };
  auditEventsLast24h: number;
}

export interface AuditLogItem {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: GlobalRole | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  targetUserId: string | null;
  targetEmail: string | null;
  changes: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface SystemSettings {
  registration_enabled: boolean;
  public_share_links_enabled: boolean;
  trash_retention_days: number;
  default_storage_quota_bytes: number;
  max_file_size_bytes: number;
  allowed_mime_types: string[];
  embed_domains_allowlist: string[];
  webhook_allowed_hosts: string[];
}

export type SystemSettingsPatch = Partial<
  Pick<
    SystemSettings,
    | 'registration_enabled'
    | 'public_share_links_enabled'
    | 'trash_retention_days'
    | 'default_storage_quota_bytes'
    | 'max_file_size_bytes'
    | 'allowed_mime_types'
    | 'embed_domains_allowlist'
    | 'webhook_allowed_hosts'
  >
>;

export interface AdminUserDetail {
  user: PublicUser;
  meta: { activeSessions: number };
}

export interface SharedResource {
  type: 'folder' | 'note' | 'calendar' | string;
  id: string;
  name: string | null;
}
