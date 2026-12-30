'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, describeError } from '@/lib/api';
import { useL } from '@/lib/p2';
import { useToast } from '@/components/toast';
import { Alert, Badge, Button, Skeleton } from '@/components/ui';
import { RefreshIcon } from '@/components/icons';

interface JobCounts {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
}

interface FailedJob {
  id: string;
  name: string;
  attemptsMade: number;
  failedReason: string | null;
  timestamp: string | null;
  finishedOn: string | null;
}

interface QueueInfo {
  name: 'email' | 'maintenance' | string;
  counts: JobCounts;
  failedJobs: FailedJob[];
}

const COUNT_KEYS: Array<keyof JobCounts> = ['waiting', 'active', 'delayed', 'paused', 'failed', 'completed'];

function fmt(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('vi-VN', { hourCycle: 'h23' });
}

export function AdminJobs() {
  const L = useL();
  const { showToast } = useToast();
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: ['admin', 'jobs'],
    queryFn: () => api.get<{ queues: QueueInfo[] }>('/admin/jobs'),
    refetchInterval: 15000,
  });

  const retry = useMutation({
    mutationFn: (v: { queue: string; jobId: string }) => api.post(`/admin/jobs/${encodeURIComponent(v.queue)}/${encodeURIComponent(v.jobId)}/retry`),
    onSuccess: () => {
      showToast(L('Đã đưa job trở lại hàng đợi.', 'Job queued for retry.'), 'success');
      void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] });
    },
    onError: (err) => showToast(describeError(err, (k) => k), 'error'),
  });

  const countLabel: Record<keyof JobCounts, { vi: string; en: string }> = {
    waiting: { vi: 'Chờ', en: 'Waiting' },
    active: { vi: 'Đang chạy', en: 'Active' },
    delayed: { vi: 'Trì hoãn', en: 'Delayed' },
    paused: { vi: 'Tạm dừng', en: 'Paused' },
    failed: { vi: 'Lỗi', en: 'Failed' },
    completed: { vi: 'Hoàn tất', en: 'Completed' },
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-ink">{L('Hàng đợi job nền (BullMQ)', 'Background job queues (BullMQ)')}</h2>
          <p className="mt-0.5 text-sm text-muted">
            {L('Trạng thái các hàng đợi email và bảo trì (trash-purge, account-purge, booking-expire, invite-expire, reminder-dispatch). Tự làm mới mỗi 15 giây.', 'Status of the email and maintenance queues (trash-purge, account-purge, booking-expire, invite-expire, reminder-dispatch). Auto-refreshes every 15 seconds.')}
          </p>
        </div>
        <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshIcon className="h-3.5 w-3.5" />
          {L('Làm mới', 'Refresh')}
        </Button>
      </div>

      {query.isError ? (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              {L('Thử lại', 'Retry')}
            </Button>
          }
        >
          {describeError(query.error, (k) => k)}
        </Alert>
      ) : null}

      {query.isLoading ? (
        <div className="grid gap-3 lg:grid-cols-2" role="status" aria-live="polite">
          <span className="sr-only">{L('Đang tải…', 'Loading…')}</span>
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-40 w-full" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {(query.data?.queues ?? []).map((q) => (
            <section key={q.name} className="card p-4" aria-labelledby={`queue-${q.name}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`queue-${q.name}`} className="font-mono text-sm font-semibold text-ink">
                  {q.name}
                </h3>
                {q.counts.failed > 0 ? (
                  <Badge variant="danger">{L('{n} job lỗi', '{n} failed', { n: q.counts.failed })}</Badge>
                ) : (
                  <Badge variant="success">{L('Không có job lỗi', 'No failed jobs')}</Badge>
                )}
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
                {COUNT_KEYS.map((k) => (
                  <div key={k} className={`rounded-lg border px-2 py-1.5 text-center ${k === 'failed' && q.counts.failed > 0 ? 'border-red-200 bg-red-50 dark:border-red-900/60 dark:bg-red-950/40' : 'border-line bg-panel-2'}`}>
                    <dt className="text-[0.65rem] uppercase tracking-wide text-muted">{L(countLabel[k].vi, countLabel[k].en)}</dt>
                    <dd className="mt-0.5 text-base font-semibold tabular-nums text-ink">{q.counts[k]}</dd>
                  </div>
                ))}
              </dl>

              <div className="mt-4">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{L('Job lỗi gần nhất', 'Latest failed jobs')}</h4>
                {q.failedJobs.length === 0 ? (
                  <p className="mt-1.5 text-sm text-muted">{L('Không có job nào ở trạng thái lỗi.', 'No jobs in failed state.')}</p>
                ) : (
                  <div className="scroll-thin mt-1.5 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-muted">
                        <tr>
                          <th className="py-1.5 pr-2 font-medium">{L('Job', 'Job')}</th>
                          <th className="py-1.5 pr-2 font-medium">{L('Lần thử', 'Attempts')}</th>
                          <th className="py-1.5 pr-2 font-medium">{L('Lỗi', 'Reason')}</th>
                          <th className="py-1.5 pr-2 font-medium">{L('Lúc', 'When')}</th>
                          <th className="py-1.5 font-medium" />
                        </tr>
                      </thead>
                      <tbody>
                        {q.failedJobs.map((job) => (
                          <tr key={job.id} className="border-t border-line align-top">
                            <td className="py-1.5 pr-2 font-mono text-ink" title={job.id}>
                              {job.name}
                              <span className="block text-[0.65rem] text-muted">#{job.id}</span>
                            </td>
                            <td className="py-1.5 pr-2 tabular-nums text-ink">{job.attemptsMade}</td>
                            <td className="max-w-[14rem] break-words py-1.5 pr-2 text-red-600 dark:text-red-400">{job.failedReason ?? '—'}</td>
                            <td className="whitespace-nowrap py-1.5 pr-2 text-muted">{fmt(job.finishedOn ?? job.timestamp)}</td>
                            <td className="py-1.5 text-right">
                              <Button
                                size="sm"
                                variant="secondary"
                                loading={retry.isPending && retry.variables?.queue === q.name && retry.variables?.jobId === job.id}
                                onClick={() => retry.mutate({ queue: q.name, jobId: job.id })}
                              >
                                {L('Thử lại', 'Retry')}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
