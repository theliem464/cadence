'use client';

import { useId, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { EyeIcon, EyeOffIcon } from '@/components/icons';
import { inputClass } from '@/components/ui';

export function AuthHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-5">
      <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{title}</h1>
      {subtitle ? <p className="mt-1.5 text-sm leading-relaxed text-muted">{subtitle}</p> : null}
    </div>
  );
}

export function PasswordInput({
  id,
  value,
  onChange,
  error,
  autoComplete,
  placeholder,
  disabled,
  describedBy,
  name,
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: boolean;
  autoComplete?: string;
  placeholder?: string;
  disabled?: boolean;
  describedBy?: string;
  name?: string;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const toggleLabel = visible ? t('common.hidePassword') : t('common.showPassword');
  return (
    <div className="relative">
      <input
        id={id}
        name={name}
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={error || undefined}
        aria-describedby={describedBy}
        className={inputClass(error, 'pr-11')}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={toggleLabel}
        aria-pressed={visible}
        title={toggleLabel}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted transition-colors hover:text-ink"
      >
        {visible ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
      </button>
    </div>
  );
}

/** Ô mật khẩu có nhãn + lỗi (dùng chung cho các form xác thực). */
export function PasswordField({
  label,
  value,
  onChange,
  error,
  hint,
  autoComplete,
  placeholder,
  disabled,
  autoFocus,
  name,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
  autoComplete?: string;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  name?: string;
}) {
  const uid = useId();
  const id = `pw-${uid}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <PasswordInput
        id={id}
        name={name}
        value={value}
        onChange={onChange}
        error={Boolean(error)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        disabled={disabled}
        describedBy={describedBy}
        autoFocus={autoFocus}
      />
      {hint && !error ? (
        <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}
