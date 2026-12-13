import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { DEFAULT_RECORD_SECS, formatRecordSecs } from '../../models/exam.model';
import { RecordingSession } from '../../services/recording-session';

/** Nút ghi âm, nghe lại, ghi lại cho một câu nói. Trạng thái nằm ở RecordingSession của trang làm bài. */
@Component({
  selector: 'app-voice-recorder',
  imports: [AppIconComponent],
  templateUrl: './voice-recorder.html',
  styleUrl: './voice-recorder.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VoiceRecorderComponent {
  private readonly session = inject(RecordingSession);
  readonly questionId = input.required<string>();
  readonly answer = input('');
  readonly maxSecs = input<number | null | undefined>(DEFAULT_RECORD_SECS);
  readonly disabled = input(false);

  readonly state = computed(() => this.session.state(this.questionId()));
  readonly hasRecording = computed(() => !!this.answer() || this.state().uploadFailed);
  readonly limit = computed(() => this.maxSecs() || DEFAULT_RECORD_SECS);
  readonly limitLabel = computed(() => formatRecordSecs(this.limit()));

  constructor() {
    // Sau khi tải lại trang: bản ghi đã ở trên server, cần link để nghe lại
    effect(() => {
      const id = this.questionId();
      if (this.answer() && !this.state().url && !this.state().busy) untracked(() => void this.session.loadPlayback(id));
    });
  }

  clock(secs: number): string {
    return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  }

  start() {
    void this.session.start(this.questionId(), this.limit());
  }

  stop() {
    this.session.stop();
  }

  remove() {
    this.session.remove(this.questionId());
  }

  retryUpload() {
    this.session.retryUpload(this.questionId());
  }
}
