import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import type { SpeakingSubScore } from '../../models/exam.model';
import { ExamRecordingService } from '../../services/exam-recording.service';

/** Bản ghi âm và điểm từng tiêu chí của một câu nói — dùng ở trang kết quả và trang chấm bài */
@Component({
  selector: 'app-speaking-grade',
  templateUrl: './speaking-grade.html',
  styleUrl: './speaking-grade.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpeakingGradeComponent {
  private readonly recordings = inject(ExamRecordingService);
  readonly recordingPath = input<string | null | undefined>(null);
  readonly subScores = input<SpeakingSubScore[] | null | undefined>(null);
  readonly url = signal<string | null>(null);
  readonly failed = signal(false);

  constructor() {
    effect(() => {
      const path = this.recordingPath();
      this.url.set(null);
      this.failed.set(false);
      if (path) void this.load(path);
    });
  }

  async load(path: string) {
    this.failed.set(false);
    const url = await this.recordings.playbackUrl(path);
    if (this.recordingPath() !== path) return;
    this.url.set(url);
    this.failed.set(!url);
  }
}
