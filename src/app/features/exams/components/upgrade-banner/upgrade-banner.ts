import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { UNLOCK_CONTACT_URL } from '../../../../components/shared/visibility/content-visibility';
import type { ExamQuota } from '../../models/exam-quota';

const TITLES = {
  before: 'Luyện đề nhiều hơn với Mayo+',
  after: 'Học tiếp cùng MCC',
  ungraded: 'Đừng để bài viết của bạn bị bỏ lỡ',
};

/** Mời tài khoản miễn phí nâng cấp Mayo+ hoặc đăng ký lớp học */
@Component({
  selector: 'app-upgrade-banner',
  imports: [RouterLink],
  templateUrl: './upgrade-banner.html',
  styleUrl: './upgrade-banner.css',
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UpgradeBannerComponent {
  readonly moment = input.required<keyof typeof TITLES>();
  readonly quota = input<ExamQuota | null>(null);

  readonly title = computed(() => TITLES[this.moment()]);
  protected readonly unlockUrl = UNLOCK_CONTACT_URL;
}
