import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  ChangeDetectorRef,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ExamService } from '../../services/exam.service';
import { ExamGradingService } from '../../services/exam-grading.service';
import type { ExamQuota } from '../../models/exam-quota';
import { UpgradeBannerComponent } from '../../components/upgrade-banner/upgrade-banner';
import { AuthService } from '../../../../services/auth.service';
import { SECTION_TYPE_LABELS, formatAnswer } from '../../models/exam.model';
import type { ExamSubmission, QuestionGradeResult } from '../../models/exam.model';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { HskBadgeComponent } from '../../../../components/shared/badge/hsk-badge';
import { NavHeaderComponent } from '../../../../components/shared/nav-header/nav-header';

type FilterType = 'all' | 'correct' | 'incorrect' | 'unanswered';

@Component({
  selector: 'app-exam-result',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AppIconComponent, HskBadgeComponent, NavHeaderComponent, UpgradeBannerComponent],
  templateUrl: './exam-result.html',
  styleUrl: './exam-result.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamResultComponent implements OnInit, OnDestroy {
  readonly sectionLabels = SECTION_TYPE_LABELS;
  readonly formatAnswer = formatAnswer;
  readonly aiTooltip = 'Điểm do Mayo AI chấm chỉ để tham khảo và có thể sai. Chọn "Yêu cầu chấm lại" để giáo viên xem lại câu này.';
  readonly tooltipQuestion = signal<string | null>(null);
  readonly reviewQuestion = signal<string | null>(null);
  readonly reviewReason = signal('');
  readonly reviewBusy = signal(false);
  readonly reviewError = signal('');
  readonly resultError = signal(false);
  readonly attemptId = signal<string | null>(null);
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  hasOptionImages(q: QuestionGradeResult): boolean {
    return (q.options ?? []).some(o => !!o.image_url);
  }

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly examService = inject(ExamService);
  private readonly grading = inject(ExamGradingService);
  private readonly auth = inject(AuthService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly isFreeLearner = computed(() => this.auth.isLearner() && !this.auth.hasAccess('exams'));
  readonly quota = signal<ExamQuota | null>(null);

  submission = signal<ExamSubmission | null>(null);
  isLoading = signal<boolean>(true);
  currentFilter = signal<FilterType>('all');
  readonly objectiveCount = computed(() => this.submission()?.questionResults.filter(q => !q.aiEnabled).length ?? 0);
  /** Tiến độ chấm AI của bài đã nộp: số câu AI đã có điểm / tổng số câu AI */
  readonly aiProgress = computed(() => {
    const questions = this.submission()?.questionResults.filter(q => q.aiEnabled) ?? [];
    const done = questions.filter(q => q.gradingSource === 'ai' || q.gradingSource === 'teacher').length;
    const waitingTeacher = questions.filter(q => q.gradingSource === 'pending' && q.reviewRequested).length;
    return { total: questions.length, done, waitingTeacher, percent: questions.length ? Math.round(done / questions.length * 100) : 0 };
  });
  /** Số câu tự luận không được chấm vì hết hạn mức Mayo AI; có câu như vậy thì bài không có tổng điểm */
  readonly ungradedCount = computed(() => this.submission()?.questionResults.filter(q => q.gradingSource === 'skipped').length ?? 0);
  readonly hasAiGrades = computed(() => this.submission()?.questionResults.some(q => q.gradingSource === 'ai') ?? false);

  // Computed: Lọc câu hỏi theo trạng thái
  filteredQuestions = computed(() => {
    const sub = this.submission();
    if (!sub?.questionResults) return [];

    const f = this.currentFilter();
    return sub.questionResults.filter(q => {
      const isUnanswered = !q.userAnswer || q.userAnswer.trim().length === 0;
      if (f === 'correct') return q.isCorrect;
      if (f === 'incorrect') return !q.aiEnabled && !q.isCorrect && !isUnanswered;
      if (f === 'unanswered') return isUnanswered;
      return true;
    });
  });

  // Computed: Đếm số lượng theo filter
  counts = computed(() => {
    const sub = this.submission();
    if (!sub?.questionResults) return { all: 0, correct: 0, incorrect: 0, unanswered: 0 };

    let correct = 0;
    let incorrect = 0;
    let unanswered = 0;

    for (const q of sub.questionResults) {
      const isUnanswered = !q.userAnswer || q.userAnswer.trim().length === 0;
      if (q.isCorrect) correct++;
      else if (isUnanswered) unanswered++;
      else if (!q.aiEnabled) incorrect++;
    }

    return {
      all: sub.questionResults.length,
      correct,
      incorrect,
      unanswered,
    };
  });

  // Định dạng thời gian hoàn thành (MM phút SS giây)
  timeSpentFormatted = computed(() => {
    const sub = this.submission();
    if (!sub) return '0 phút';
    const totalSec = sub.timeSpentSeconds || 0;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins === 0) return `${secs} giây`;
    return `${mins} phút ${secs > 0 ? secs + ' giây' : ''}`.trim();
  });

  ngOnInit() {
    void this.auth.ready.then(async () => {
      if (this.isFreeLearner()) this.quota.set(await this.grading.quota());
    });
    this.route.queryParams.subscribe(params => {
      const subId = params['submissionId'];
      const examId = this.route.snapshot.paramMap.get('id');
      clearTimeout(this.refreshTimer);
      this.attemptId.set(params['attemptId'] ?? null);
      if (this.attemptId() && examId) {
        this.submission.set(null);
        this.isLoading.set(true);
        void this.loadAiResult();
        return;
      }

      if (subId) {
        const sub = this.examService.getSubmission(subId);
        if (sub) {
          this.submission.set(sub);
          this.isLoading.set(false);
          this.cdr.markForCheck();
          return;
        }
      }

      // Nếu không có subId, tìm bài nộp gần nhất của examId này hoặc tạo bài mẫu nếu xem preview
      if (examId) {
        const list = this.examService.getSubmissionsByExam(examId);
        if (list.length > 0 && params['preview'] !== '1') {
          this.submission.set(list[0]);
          this.isLoading.set(false);
          this.cdr.markForCheck();
          return;
        }

        // Kết quả mẫu để preview — chỉ admin (lộ toàn bộ đáp án)
        this.auth.ready
          .then(() => this.auth.isStaff() ? this.examService.getExamWithDetails(examId, { withAnswers: true }) : null)
          .then(ex => {
          if (ex) {
            const answers: Record<string, string> = {};
            ex.sections?.forEach(sec => {
              sec.parts?.forEach(part => {
                part.questions?.forEach((q, idx) => {
                  if (idx % 3 === 0) {
                    answers[q.id || ''] = q.correct_answer;
                  } else if (idx % 3 === 1) {
                    answers[q.id || ''] = q.correct_answer;
                  } else {
                    answers[q.id || ''] = 'A'; // phương án thử nghiệm
                  }
                });
              });
            });
            const sub = this.examService.gradeExam(ex, answers, 1480);
            this.submission.set(sub);
          }
          this.isLoading.set(false);
          this.cdr.markForCheck();
        });
        return;
      }

      this.isLoading.set(false);
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    clearTimeout(this.refreshTimer);
  }

  async loadAiResult() {
    const id = this.attemptId();
    const examId = this.route.snapshot.paramMap.get('id');
    if (!id || !examId) return;
    clearTimeout(this.refreshTimer);
    await this.auth.ready;
    const { result, error } = await this.grading.result(id, examId);
    if (this.destroyed || this.attemptId() !== id) return;
    if (!error) this.submission.set(result);
    this.resultError.set(error);
    this.isLoading.set(false);
    if (error || result?.gradingPending || result?.questionResults.some(q => q.reviewRequested)) {
      this.refreshTimer = setTimeout(() => void this.loadAiResult(), 8000);
    }
  }

  startReview(questionId: string) {
    this.tooltipQuestion.set(null);
    this.reviewError.set('');
    this.reviewReason.set('');
    this.reviewQuestion.set(questionId);
  }

  async submitReview(questionId: string) {
    const id = this.attemptId();
    const reason = this.reviewReason().trim();
    if (!id || !reason || this.reviewBusy()) return;
    this.reviewBusy.set(true);
    const error = await this.grading.requestReview(id, questionId, reason);
    this.reviewBusy.set(false);
    if (error) {
      this.reviewError.set(error);
      return;
    }
    this.submission.update(sub => sub && ({
      ...sub,
      questionResults: sub.questionResults.map(q => q.questionId === questionId ? { ...q, reviewRequested: true } : q),
    }));
    this.reviewQuestion.set(null);
    void this.loadAiResult();
  }

  setFilter(f: FilterType) {
    this.currentFilter.set(f);
    this.cdr.markForCheck();
  }

  retakeExam() {
    const sub = this.submission();
    if (sub?.examId) {
      this.router.navigate(['/exams', sub.examId, 'take']);
    }
  }
}
