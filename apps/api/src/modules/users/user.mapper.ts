import type { GlobalRole } from '@cadence/shared';

export interface UserRow {
  id: string;
  email: string | null;
  email_verified_at: Date | null;
  display_name: string;
  avatar_key: string | null;
  global_role: GlobalRole;
  status: 'ACTIVE' | 'LOCKED' | 'DISABLED' | 'PENDING_DELETION';
  storage_quota_bytes: bigint | number;
  storage_used_bytes: bigint | number;
  last_login_at: Date | null;
  created_at: Date;
}

export interface PublicUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  avatarKey: string | null;
  globalRole: GlobalRole;
  status: UserRow['status'];
  storageQuotaBytes: number;
  storageUsedBytes: number;
  lastLoginAt: string | null;
  createdAt: string;
}

/** Chuyển row user → DTO công khai (không bao giờ trả password_hash, token, ...). */
export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    email: u.email,
    emailVerified: u.email_verified_at !== null,
    displayName: u.display_name,
    avatarKey: u.avatar_key,
    globalRole: u.global_role,
    status: u.status,
    storageQuotaBytes: Number(u.storage_quota_bytes),
    storageUsedBytes: Number(u.storage_used_bytes),
    lastLoginAt: u.last_login_at ? u.last_login_at.toISOString() : null,
    createdAt: u.created_at.toISOString(),
  };
}