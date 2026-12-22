/** Hạn mức Mayo AI: số bài được AI chấm — kết quả của public.my_exam_quota() (migration 042) */
export interface QuotaWindow {
  limit: number;
  used: number;
  resets_at: string;
}

export interface ExamQuota {
  /** plus = Mayo+ hoặc học viên lớp */
  tier: 'free' | 'plus';
  day: QuotaWindow;
  month: QuotaWindow;
  plus_limits: { day: number; month: number };
}

export function quotaRemaining(window: QuotaWindow): number {
  return Math.max(0, window.limit - window.used);
}

/** Hết lượt tháng được báo trước, vì sang ngày mới AI vẫn chưa chấm */
export function exhaustedPeriod(quota: ExamQuota | null): 'day' | 'month' | null {
  if (!quota) return null;
  if (!quotaRemaining(quota.month)) return 'month';
  return quotaRemaining(quota.day) ? null : 'day';
}

/** "00:00 ngày 23/12/2026" theo giờ Việt Nam, dù máy người dùng đặt múi giờ khác */
export function quotaResetLabel(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', hourCycle: 'h23',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')} ngày ${get('day')}/${get('month')}/${get('year')}`;
}

export function quotaExhaustedMessage(quota: ExamQuota | null): string | null {
  const period = exhaustedPeriod(quota);
  if (!quota || !period) return null;
  return `Bạn đã dùng hết hạn mức Mayo AI của ${period === 'month' ? 'tháng này' : 'hôm nay'}. Hạn mức được làm mới vào ${quotaResetLabel(quota[period].resets_at)}.`;
}
