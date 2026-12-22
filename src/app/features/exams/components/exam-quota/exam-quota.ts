import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { UNLOCK_CONTACT_URL } from '../../../../components/shared/visibility/content-visibility';
import { quotaExhaustedMessage, quotaRemaining, quotaResetLabel, type ExamQuota } from '../../models/exam-quota';

/** Số lượt Mayo AI chấm bài còn lại trong ngày / tháng, kèm lời mời nâng cấp khi tài khoản miễn phí hết lượt; dùng ở màn hình chuẩn bị thi và trang tài khoản */
@Component({
  selector: 'app-exam-quota',
  imports: [AppIconComponent, RouterLink],
  templateUrl: './exam-quota.html',
  styleUrl: './exam-quota.css',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamQuotaComponent {
  readonly quota = input.required<ExamQuota>();

  /** Đang ở màn hình chuẩn bị thi: nói rõ vẫn làm được đề này */
  readonly beforeExam = input(false);
  protected readonly unlockUrl = UNLOCK_CONTACT_URL;

  readonly exhausted = computed(() => quotaExhaustedMessage(this.quota()));
  readonly windows = computed(() => [
    { label: 'Hôm nay', window: this.quota().day },
    { label: 'Tháng này', window: this.quota().month },
  ].map(({ label, window }) => ({
    label,
    limit: window.limit,
    remaining: quotaRemaining(window),
    percent: Math.min(100, Math.round(window.used / window.limit * 100)),
    reset: quotaResetLabel(window.resets_at),
  })));
}
