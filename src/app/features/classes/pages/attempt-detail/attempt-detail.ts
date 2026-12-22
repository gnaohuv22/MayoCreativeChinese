import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { HskBadgeComponent } from '../../../../components/shared/badge/hsk-badge';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { SECTION_TYPE_LABELS, formatAnswer } from '../../../exams/models/exam.model';
import type { QuestionGradeResult } from '../../../exams/models/exam.model';
import { countHanCharacters } from '../../../exams/utils/han-count.util';
import type { AttemptDetail, AttemptQuestion } from '../../models/class.model';
import { ClassService } from '../../services/class.service';
import { formatDateTime } from '../../utils/class-display.util';

/** Nhân sự xem toàn bộ bài một học viên đã nộp. */
@Component({
  selector: 'app-attempt-detail',
  imports: [RouterLink, AppIconComponent, HskBadgeComponent],
  templateUrl: './attempt-detail.html',
  styleUrl: './attempt-detail.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttemptDetailComponent {
  private readonly classService = inject(ClassService);
  private readonly params = toSignal(inject(ActivatedRoute).paramMap.pipe(map(p => ({ classId: p.get('id') ?? '', attemptId: p.get('attemptId') ?? '' }))), {
    initialValue: { classId: '', attemptId: '' },
  });

  protected readonly classId = computed(() => this.params().classId);
  protected readonly sectionLabels = SECTION_TYPE_LABELS;
  protected readonly formatAnswer = formatAnswer;
  protected readonly formatDateTime = formatDateTime;
  protected readonly countHanCharacters = countHanCharacters;

  readonly loading = signal(true);
  readonly loadFailed = signal(false);
  readonly attempt = signal<AttemptDetail | null>(null);

  /** Tranh và đoạn văn chung chỉ hiện ở câu đầu tiên dùng tới chúng; câu có tranh riêng thì không hiện tranh chung. */
  readonly questions = computed(() =>
    (this.attempt()?.questionResults ?? []).map((q, i, all) => {
      const previous: AttemptQuestion | undefined = all[i - 1];
      return {
        ...q,
        sharedText: q.stimulus && q.stimulus !== previous?.stimulus ? q.stimulus : null,
        sharedImage: q.partImageUrl && q.partImageUrl !== previous?.partImageUrl && !q.imageUrl ? q.partImageUrl : null,
      };
    }),
  );

  constructor() {
    effect(() => {
      const { attemptId } = this.params();
      if (attemptId) void this.load(attemptId);
    });
  }

  async load(id = this.params().attemptId) {
    this.loading.set(true);
    const { data, error } = await this.classService.attemptDetail(id);
    if (id !== this.params().attemptId) return;
    this.attempt.set(data);
    this.loadFailed.set(error);
    this.loading.set(false);
  }

  isWriting(q: QuestionGradeResult): boolean {
    return q.questionType === 'short_answer' || q.questionType === 'essay';
  }

  /** Đề đã sửa thì câu không có câu trả lời có thể là câu mới thêm, không chắc học viên bỏ trống. */
  isUnknown(q: QuestionGradeResult): boolean {
    return !!this.attempt()?.examChanged && !q.userAnswer;
  }

  scoreLabel(q: QuestionGradeResult): string {
    if (this.isUnknown(q)) return 'Không có dữ liệu';
    if (q.gradingSource === 'pending') return q.reviewRequested ? 'Chờ giáo viên chấm' : 'Đang chấm';
    if (q.gradingSource === 'skipped') return 'Hết hạn mức Mayo AI, chưa chấm';
    const source = q.gradingSource === 'ai' ? 'Mayo AI · ' : q.gradingSource === 'teacher' ? 'Giáo viên chấm · ' : '';
    return `${source}${q.scoreEarned ?? 0}/${q.maxScore} điểm`;
  }

  scoreClass(q: QuestionGradeResult): string {
    if (q.gradingSource !== 'objective' || this.isUnknown(q)) return 'bg-brand-navy/5 text-brand-navy dark:bg-white/10 dark:text-white';
    return q.isCorrect
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
      : 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300';
  }

  optionClass(q: QuestionGradeResult, label: string): string {
    if (label === q.correctAnswer) return 'border-emerald-500 dark:border-emerald-400';
    if (label === q.userAnswer) return 'border-red-400 dark:border-red-400';
    return 'border-brand-navy/10 dark:border-white/10';
  }

  duration(seconds: number): string {
    const minutes = Math.floor(seconds / 60);
    return minutes ? `${minutes} phút ${seconds % 60} giây` : `${seconds} giây`;
  }
}
