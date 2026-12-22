import { exhaustedPeriod, quotaExhaustedMessage, quotaRemaining, type ExamQuota } from './exam-quota';

const quota = (day: number, month: number): ExamQuota => ({
  tier: 'free',
  day: { limit: 2, used: day, resets_at: '2026-12-22T17:00:00+00:00' },
  month: { limit: 10, used: month, resets_at: '2026-12-31T17:00:00+00:00' },
  plus_limits: { day: 5, month: 30 },
});

describe('exam quota', () => {
  it('chưa hết lượt thì không báo', () => {
    expect(exhaustedPeriod(quota(1, 9))).toBeNull();
    expect(quotaExhaustedMessage(quota(1, 9))).toBeNull();
    expect(quotaExhaustedMessage(null)).toBeNull();
  });

  it('báo hết lượt ngày kèm giờ Việt Nam', () => {
    expect(quotaExhaustedMessage(quota(2, 4)))
      .toBe('Bạn đã dùng hết hạn mức Mayo AI của hôm nay. Hạn mức được làm mới vào 00:00 ngày 23/12/2026.');
  });

  it('hết cả ngày lẫn tháng thì báo mốc của tháng', () => {
    expect(quotaExhaustedMessage(quota(2, 10)))
      .toBe('Bạn đã dùng hết hạn mức Mayo AI của tháng này. Hạn mức được làm mới vào 00:00 ngày 01/01/2027.');
  });

  it('hạ gói sau khi đã dùng nhiều thì còn 0, không âm', () => {
    expect(quotaRemaining(quota(4, 20).day)).toBe(0);
  });
});
