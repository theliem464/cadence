'use client';

import { useState, type FormEvent } from 'react';
import { ApiError, api, describeError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useL } from '@/lib/p2';
import { Alert, Button, Field, Input, Modal, buttonClasses } from '@/components/ui';
import { DownloadIcon, LockIcon } from '@/components/icons';

function unlockErrorText(err: unknown, L: (vi: string, en: string, vars?: Record<string, string | number>) => string): string {
  if (err instanceof ApiError) {
    if (err.code === 'INVALID_UNLOCK_SECRET') {
      const remaining = (err.details as { remaining?: number } | null)?.remaining;
      return typeof remaining === 'number'
        ? L('Mã mở khóa không đúng. Còn {n} lần thử.', 'Incorrect unlock code. {n} attempts left.', { n: remaining })
        : L('Mã mở khóa không đúng.', 'Incorrect unlock code.');
    }
    if (err.status === 429) {
      return L('Đã thử sai quá nhiều lần. Vui lòng đợi 15 phút rồi thử lại.', 'Too many failed attempts. Please wait 15 minutes and try again.');
    }
  }
  return describeError(err, (k) => k);
}

/** Màn hình mở khóa ghi chú (khi GET /notes/:id trả 403 NOTE_LOCKED). */
export function NoteLockedPanel({ noteId, onUnlocked }: { noteId: string; onUnlocked: () => void }) {
  const { t } = useI18n();
  const L = useL();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!secret.trim()) {
      setError(L('Vui lòng nhập PIN hoặc mật khẩu mở khóa.', 'Please enter the PIN or unlock password.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.post(`/notes/${noteId}/unlock`, { secret });
      onUnlocked();
    } catch (err) {
      setError(unlockErrorText(err, L));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-2 py-14 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
        <LockIcon className="h-7 w-7" />
      </div>
      <h1 className="text-xl font-bold text-ink">{t('note.lockedTitle')}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">{t('note.lockedDesc')}</p>
      <form onSubmit={onSubmit} noValidate className="mt-5 w-full space-y-3 text-left">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <Field id="note-unlock-secret" label={L('PIN / mật khẩu mở khóa', 'Unlock PIN / password')} required>
          <Input
            id="note-unlock-secret"
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            disabled={busy}
            maxLength={128}
            autoFocus
          />
        </Field>
        <Button type="submit" variant="primary" size="md" className="w-full" loading={busy}>
          {L('Mở khóa', 'Unlock')}
        </Button>
      </form>
      <p className="mt-4 text-xs text-muted">
        {L('Mở khóa có hiệu lực 10 phút cho phiên đăng nhập này.', 'Unlocking lasts 10 minutes for this session.')}
      </p>
    </div>
  );
}

/** Hộp thoại đặt khóa ghi chú (PIN 4–8 số hoặc mật khẩu ≥ 8 ký tự). */
export function LockNoteDialog({
  open,
  noteId,
  onClose,
  onLocked,
}: {
  open: boolean;
  noteId: string;
  onClose: () => void;
  onLocked: () => void;
}) {
  const L = useL();
  const [mode, setMode] = useState<'pin' | 'password'>('pin');
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setPin('');
    setPassword('');
    setError(null);
    setBusy(false);
    setMode('pin');
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (mode === 'pin' && !/^\d{4,8}$/.test(pin)) {
      setError(L('PIN phải gồm 4–8 chữ số.', 'PIN must be 4–8 digits.'));
      return;
    }
    if (mode === 'password' && password.length < 8) {
      setError(L('Mật khẩu phải có ít nhất 8 ký tự.', 'Password must be at least 8 characters.'));
      return;
    }
    setBusy(true);
    try {
      await api.post(`/notes/${noteId}/lock`, mode === 'pin' ? { pin } : { password });
      reset();
      onLocked();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'WEAK_PIN') {
        setError(L('Mã khóa quá yếu (tránh PIN liên tiếp/trùng lặp như 1234, 1111). Hãy chọn mã khác.', 'That lock code is too weak (avoid sequential/repeated PINs such as 1234 or 1111). Choose another.'));
      } else {
        setError(describeError(err, (k) => k));
      }
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (busy) return;
        reset();
        onClose();
      }}
      title={L('Khóa ghi chú', 'Lock note')}
      description={L('Khi khóa, nội dung và tiêu đề ghi chú bị ẩn khỏi mọi đường đọc cho đến khi mở khóa trong phiên.', 'When locked, the note content and title are hidden from every read path until unlocked for the session.')}
      size="sm"
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div role="tablist" aria-label={L('Cách khóa', 'Lock method')} className="flex gap-1 rounded-lg bg-panel-2 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'pin'}
            className={buttonClasses(mode === 'pin' ? 'primary' : 'ghost', 'sm', 'flex-1')}
            onClick={() => {
              setMode('pin');
              setError(null);
            }}
          >
            {L('PIN 4–8 số', '4–8 digit PIN')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'password'}
            className={buttonClasses(mode === 'password' ? 'primary' : 'ghost', 'sm', 'flex-1')}
            onClick={() => {
              setMode('password');
              setError(null);
            }}
          >
            {L('Mật khẩu', 'Password')}
          </button>
        </div>
        {mode === 'pin' ? (
          <Field id="note-lock-pin" label={L('PIN mới', 'New PIN')} hint={L('4–8 chữ số, không dùng mã dễ đoán.', '4–8 digits, avoid guessable codes.')} required>
            <Input
              id="note-lock-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              disabled={busy}
              autoFocus
            />
          </Field>
        ) : (
          <Field id="note-lock-password" label={L('Mật khẩu mới', 'New password')} hint={L('Ít nhất 8 ký tự.', 'At least 8 characters.')} required>
            <Input
              id="note-lock-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              maxLength={128}
              autoFocus
            />
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              reset();
              onClose();
            }}
            disabled={busy}
          >
            {L('Hủy', 'Cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            <LockIcon className="h-4 w-4" />
            {L('Khóa ghi chú', 'Lock note')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Hộp thoại xuất ghi chú (Markdown / JSON / HTML) và tải xuống trình duyệt. */
export function ExportNoteDialog({
  open,
  noteId,
  onClose,
}: {
  open: boolean;
  noteId: string;
  onClose: () => void;
}) {
  const L = useL();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(format: 'md' | 'json' | 'html') {
    setBusy(format);
    setError(null);
    try {
      const res = await api.post<{ filename: string; mime: string; content: string }>(`/notes/${noteId}/export?format=${format}`);
      const blob = new Blob([res.content], { type: `${res.mime};charset=utf-8` });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBusy(null);
      onClose();
    } catch (err) {
      setError(describeError(err, (k) => k));
      setBusy(null);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (busy) return;
        setError(null);
        onClose();
      }}
      title={L('Xuất ghi chú', 'Export note')}
      description={L('Tải ghi chú về máy (HTML được escape an toàn, chỉ gồm các định dạng cho phép).', 'Download the note (HTML is safely escaped and limited to allowed formatting).')}
      size="sm"
    >
      <div className="space-y-3">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="grid gap-2">
          {(
            [
              { id: 'md', label: L('Markdown (.md)', 'Markdown (.md)'), desc: L('Phù hợp để lưu trữ hoặc đưa sang công cụ khác.', 'Good for archiving or importing elsewhere.') },
              { id: 'html', label: L('HTML (.html)', 'HTML (.html)'), desc: L('Tệp HTML độc lập, mở bằng trình duyệt.', 'Standalone HTML file for any browser.') },
              { id: 'json', label: L('JSON (.json)', 'JSON (.json)'), desc: L('Gồm cả TipTap JSON gốc và phiên bản.', 'Includes raw TipTap JSON and version.') },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={busy !== null}
              onClick={() => void download(opt.id)}
              className="flex items-center gap-3 rounded-lg border border-line bg-panel px-3 py-2.5 text-left transition hover:border-accent/60 disabled:opacity-60"
            >
              <DownloadIcon className="h-4 w-4 shrink-0 text-accent" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">{opt.label}</span>
                <span className="block text-xs text-muted">{opt.desc}</span>
              </span>
              {busy === opt.id ? <span className="ml-auto text-xs text-muted">…</span> : null}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
