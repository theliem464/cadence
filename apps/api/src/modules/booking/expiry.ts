import type { PrismaClient } from '@cadence/db';

/**
 * Chuyển các booking PENDING đã hết hạn sang EXPIRED và nhả slot.
 * Dùng chung cho worker (cron) và test. Trả về số booking đã cập nhật.
 *
 * Lưu ý: WHERE status='PENDING' AND expires_at <= now() khớp CHECK (status='PENDING') = (expires_at IS NOT NULL);
 * đặt expires_at = NULL khi chuyển EXPIRED.
 */
export async function expirePendingBookings(prisma: Pick<PrismaClient, '$executeRaw'>): Promise<number> {
  const count = await prisma.$executeRaw`
    UPDATE bookings
    SET status = 'EXPIRED'::booking_status, expires_at = NULL, status_reason = 'expired'
    WHERE status = 'PENDING'::booking_status AND expires_at <= now()`;
  return Number(count);
}
