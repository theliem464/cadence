'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { formatDateTime, useL } from '@/lib/p2';
import { Alert, Button, Spinner } from '@/components/ui';
import { DownloadIcon, TrashIcon } from '@/components/icons';

interface AttachmentItem {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'FILE' | 'IMAGE' | 'VIDEO';
  canDownload: boolean;
  createdAt: string;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
};

function guessMime(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Bảng tệp đính kèm của note: tải lên (presign → PUT → complete), tải xuống có kiểm tra quyền, xóa. */
export function NoteAttachmentsPanel({ noteId, canEdit }: { noteId: string; canEdit: boolean }) {
  const L = useL();
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const [canDownload, setCanDownload] = useState(true);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ items: AttachmentItem[]; canDownload: boolean }>(`/notes/${noteId}/attachments`);
      setItems(res.items ?? []);
      setCanDownload(res.canDownload);
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setLoading(false);
    }
  }, [noteId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onFilesSelected(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const mimeType = guessMime(file);
        if (mimeType === 'application/octet-stream') {
          throw new Error(L('Không nhận diện được loại tệp "{name}".', 'Could not detect the type of "{name}".', { name: file.name }));
        }
        const pre = await api.post<{ attachmentId: string; uploadUrl: string; headers: Record<string, string> }>(
          `/notes/${noteId}/attachments/presign`,
          { fileName: file.name, mimeType, sizeBytes: file.size },
        );
        const put = await fetch(pre.uploadUrl, { method: 'PUT', headers: pre.headers, body: file });
        if (!put.ok) {
          let code = `HTTP ${put.status}`;
          try {
            const j = (await put.json()) as { error?: { code?: string } };
            if (j?.error?.code) code = j.error.code;
          } catch {
            /* ignore */
          }
          throw new Error(code);
        }
        await api.post(`/notes/${noteId}/attachments/${pre.attachmentId}/complete`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error && err.message && !err.message.startsWith('Http failure') ? err.message : describeError(err, (k) => k));
      await load();
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function download(item: AttachmentItem) {
    setBusyId(item.id);
    setError(null);
    try {
      const res = await api.get<{ url: string; fileName: string }>(`/attachments/${item.id}/download`);
      const a = document.createElement('a');
      a.href = res.url;
      a.download = res.fileName || item.fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(item: AttachmentItem) {
    if (!window.confirm(L('Xóa tệp "{name}" khỏi ghi chú?', 'Remove "{name}" from this note?', { name: item.fileName }))) return;
    setBusyId(item.id);
    setError(null);
    try {
      await api.del(`/attachments/${item.id}`);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
    } catch (err) {
      setError(describeError(err, (k) => k));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-3">
      {error ? <Alert variant="error">{error}</Alert> : null}
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            id="note-attachment-input"
            type="file"
            multiple
            className="sr-only"
            onChange={(e) => void onFilesSelected(e.target.files)}
            disabled={uploading}
          />
          <Button variant="primary" size="sm" loading={uploading} onClick={() => inputRef.current?.click()}>
            {L('Tải tệp lên', 'Upload files')}
          </Button>
          <span className="text-xs text-muted">
            {L('Ảnh, PDF, văn bản, MP4/MP3… tối đa 25 MB mỗi tệp (theo hạn mức lưu trữ).', 'Images, PDF, text, MP4/MP3… up to 25 MB each (within your storage quota).')}
          </span>
        </div>
      ) : null}

      {loading ? (
        <Spinner label={L('Đang tải danh sách tệp…', 'Loading files…')} />
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-3 py-5 text-center text-sm text-muted">
          {L('Ghi chú chưa có tệp đính kèm nào.', 'This note has no attachments yet.')}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink" title={item.fileName}>
                  {item.fileName}
                </p>
                <p className="text-xs text-muted">
                  {formatBytes(item.sizeBytes)} · {item.mimeType} · {formatDateTime(item.createdAt)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {item.canDownload ? (
                  <Button variant="secondary" size="sm" loading={busyId === item.id} onClick={() => void download(item)}>
                    <DownloadIcon className="h-3.5 w-3.5" />
                    {L('Tải', 'Download')}
                  </Button>
                ) : (
                  <span className="text-xs text-muted">{L('Không được tải', 'Download disabled')}</span>
                )}
                {canEdit ? (
                  <Button variant="ghost" size="iconSm" aria-label={L('Xóa tệp', 'Delete file')} loading={busyId === item.id} onClick={() => void remove(item)}>
                    <TrashIcon className="h-3.5 w-3.5" />
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!canDownload && !canEdit ? (
        <p className="text-xs text-muted">
          {L('Chủ ghi chú chưa bật quyền tải tệp cho người xem.', 'The note owner has not allowed viewers to download files.')}
        </p>
      ) : null}
    </div>
  );
}
