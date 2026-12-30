import type { Preferences } from './types';

/** Giá trị mặc định khi người dùng chưa có bản ghi preferences (GET /me trả null). */
export const DEFAULT_PREFERENCES: Preferences = {
  timezone: 'Asia/Ho_Chi_Minh',
  locale: 'vi',
  timeFormat: '24h',
  dateFormat: 'DD/MM/YYYY',
  weekStart: 'Mon',
  theme: 'system',
  quietHoursStart: null,
  quietHoursEnd: null,
  defaultReminderOffsets: [1440, 60, 15],
};

export function resolvePreferences(prefs: Preferences | null | undefined): Preferences {
  if (!prefs) return { ...DEFAULT_PREFERENCES };
  return {
    ...DEFAULT_PREFERENCES,
    ...prefs,
    defaultReminderOffsets: Array.isArray(prefs.defaultReminderOffsets)
      ? prefs.defaultReminderOffsets
      : DEFAULT_PREFERENCES.defaultReminderOffsets,
  };
}
