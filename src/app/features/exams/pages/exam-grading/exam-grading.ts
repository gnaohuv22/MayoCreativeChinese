import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ExamGradingService, type ExamReview } from '../../services/exam-grading.service';
import { SpeakingGradeComponent } from '../../components/speaking-grade/speaking-grade';
import { isSpokenType } from '../../models/exam.model';
import { ToastService } from '../../../../services/toast.service';

@Component({
  selector: 'app-exam-grading',
  imports: [DatePipe, FormsModule, SpeakingGradeComponent],
  templateUrl: './exam-grading.html',
  styleUrl: './exam-grading.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamGradingComponent {
  private readonly grading = inject(ExamGradingService);
  private readonly toast = inject(ToastService);
  readonly isSpokenType = isSpokenType;
  readonly items = signal<ExamReview[]>([]);
  readonly active = signal<ExamReview | null>(null);
  readonly loading = signal(true);
  readonly loadFailed = signal(false);
  readonly saving = signal(false);
  readonly saveError = signal('');
  score: number | null = null;
  feedback = '';

  constructor() {
    void this.load();
  }

  async load() {
    this.loading.set(true);
    const { items, error } = await this.grading.listReviews();
    this.items.set(items);
    const selected = this.active();
    if (!error && selected && !items.some(item => item.attemptId === selected.attemptId && item.questionId === selected.questionId)) {
      this.active.set(null);
    }
    this.loadFailed.set(error);
    this.loading.set(false);
  }

  select(item: ExamReview) {
    if (this.saving()) return;
    this.score = item.score;
    this.feedback = '';
    this.saveError.set('');
    this.active.set(item);
  }

  canSave(item: ExamReview) {
    return this.score !== null && Number.isFinite(this.score) && this.score >= 0 && this.score <= item.maxScore &&
      (this.score === item.score || !!this.feedback.trim());
  }

  async save(item: ExamReview) {
    const score = this.score;
    if (score === null || !this.canSave(item) || this.saving()) return;
    this.saving.set(true);
    this.saveError.set('');
    const error = await this.grading.resolve(item, score, this.feedback.trim());
    this.saving.set(false);
    if (error) {
      this.saveError.set(error);
      return;
    }
    this.toast.success('Đã lưu điểm và cập nhật kết quả bài thi.');
    this.active.set(null);
    await this.load();
  }
}
