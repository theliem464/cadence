import type { TranslationKey } from '@/i18n/vi';
import type { BadgeVariant } from '@/components/ui';
import type { EventStatus, GlobalRole, ResourceRole, UserStatus, Visibility } from './types';

export const ROLE_KEY: Record<ResourceRole | GlobalRole, TranslationKey> = {
  OWNER: 'role.OWNER',
  EDITOR: 'role.EDITOR',
  COMMENTER: 'role.COMMENTER',
  VIEWER: 'role.VIEWER',
  USER: 'role.USER',
  ADMIN: 'role.ADMIN',
  SUPER_ADMIN: 'role.SUPER_ADMIN',
};

export const USER_STATUS_KEY: Record<UserStatus, TranslationKey> = {
  ACTIVE: 'user.status.ACTIVE',
  LOCKED: 'user.status.LOCKED',
  DISABLED: 'user.status.DISABLED',
  PENDING_DELETION: 'user.status.PENDING_DELETION',
};

export const USER_STATUS_BADGE: Record<UserStatus, BadgeVariant> = {
  ACTIVE: 'success',
  LOCKED: 'warn',
  DISABLED: 'danger',
  PENDING_DELETION: 'neutral',
};

export const VISIBILITY_KEY: Record<Visibility, TranslationKey> = {
  FULL_DETAILS: 'visibility.FULL_DETAILS',
  BUSY_ONLY: 'visibility.BUSY_ONLY',
  PRIVATE: 'visibility.PRIVATE',
};

export const EVENT_STATUS_KEY: Record<EventStatus, TranslationKey> = {
  CONFIRMED: 'event.status.CONFIRMED',
  TENTATIVE: 'event.status.TENTATIVE',
  CANCELLED: 'event.status.CANCELLED',
};

export const ROLE_BADGE: Record<ResourceRole, BadgeVariant> = {
  OWNER: 'accent',
  EDITOR: 'info',
  COMMENTER: 'neutral',
  VIEWER: 'neutral',
};