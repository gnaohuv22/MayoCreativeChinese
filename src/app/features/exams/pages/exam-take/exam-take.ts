import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  ChangeDetectorRef,
  ElementRef,
  viewChild,
  HostListener,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ExamService } from '../../services/exam.service';
import { ExamGradingService } from '../../services/exam-grading.service';
import { exhaustedPeriod, type ExamQuota } from '../../models/exam-quota';
import { ExamQuotaComponent } from '../../components/exam-quota/exam-quota';
import { UpgradeBannerComponent } from '../../components/upgrade-banner/upgrade-banner';
import { ThemeService } from '../../../../services/theme.service';
import { AuthService } from '../../../../services/auth.service';
import { ToastService } from '../../../../services/toast.service';
import { StudentService } from '../../../classes/services/student.service';
import { hasPartStimulus, partOptionLabels } from '../../models/exam.model';
import { parseOrderingTokens, type OrderingToken } from '../../models/exam-ordering';
import { OrderingAnswerComponent } from '../../components/ordering-answer/ordering-answer';
import { countHanCharacters } from '../../utils/han-count.util';
import type { Exam, ExamSection, ExamQuestion, UserAnswers } from '../../models/exam.model';
import { AppIconComponent } from '../../../../components/shared/icon/app-icon';
import { UNLOCK_CONTACT_URL, contentAccess } from '../../../../components/shared/visibility/content-visibility';
import { HskBadgeComponent } from '../../../../components/shared/badge/hsk-badge';
import { ThemeToggleComponent } from '../../../../components/shared/theme-toggle/theme-toggle';

@Component({
  selector: 'app-exam-take',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, AppIconComponent, HskBadgeComponent, ThemeToggleComponent, OrderingAnswerComponent, ExamQuotaComponent, UpgradeBannerComponent],
  templateUrl: './exam-take.html',
  styleUrl: './exam-take.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExamTakeComponent implements OnInit, OnDestroy {
  readonly hasPartStimulus = hasPartStimulus;
  readonly partOptionLabels = partOptionLabels;
  readonly countHanCharacters = countHanCharacters;

  /** Câu trắc nghiệm có phương án dạng ảnh (hiển thị lưới 3 cột) */
  hasOptionImages(q: ExamQuestion): boolean {
    return (q.options ?? []).some(o => !!o.image_url);
  }

  private readonly route = inject(ActivatedRoute);
  protected readonly router = inject(Router);
  private readonly examService = inject(ExamService);
  private readonly grading = inject(ExamGradingService);
  private readonly auth = inject(AuthService);
  private readonly studentService = inject(StudentService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  protected readonly theme = inject(ThemeService);

  examId = signal<string>('');
  exam = signal<Exam | null>(null);
  isLoading = signal<boolean>(true);
  gradingUnavailable = signal(false);
  containsAiQuestions = computed(() =>
    this.exam()?.sections?.some(s => s.parts?.some(p => p.questions?.some(q => q.ai_grading))) ?? false);
  /** Hạn mức Mayo AI của học viên (null = không áp dụng hoặc chưa đọc được) */
  readonly quota = signal<ExamQuota | null>(null);
  readonly quotaExhausted = computed(() => this.containsAiQuestions() && exhaustedPeriod(this.quota()) !== null);
  readonly isFreeLearner = computed(() => this.auth.isLearner() && !this.auth.hasAccess('exams'));
  /** Đề người xem chưa làm được: class = chỉ học viên lớp, paid = cần cấp quyền, locked = sắp ra mắt */
  lockedAs = signal<'class' | 'paid' | 'locked' | null>(null);
  protected readonly unlockUrl = UNLOCK_CONTACT_URL;

  // Trạng thái phiên thi
  isExamStarted = signal<boolean>(false);
  timeRemainingSeconds = signal<number>(0);
  initialDurationSeconds = signal<number>(0);
  private timerInterval: any = null;

  // Câu trả lời & Đánh dấu xem lại
  answers = signal<UserAnswers>({});
  private aiSubmissionToken?: string;
  flaggedQuestionIds = signal<Set<string>>(new Set());

  // Điều hướng phần thi & câu hỏi
  activeSectionIndex = signal<number>(0);
  activeQuestionId = signal<string>('');

  // Trạng thái Modal nộp bài
  isSubmitModalOpen = signal<boolean>(false);
  isSubmitting = signal<boolean>(false);

  // Audio Player State cho phần Nghe
  audioRef = viewChild<ElementRef<HTMLAudioElement>>('audioPlayer');
  isAudioPlaying = signal<boolean>(false);
  audioCurrentTime = signal<number>(0);
  audioDuration = signal<number>(0);

  // Computed: Danh sách tất cả câu hỏi theo thứ tự tuần tự
  allQuestions = computed(() => {
    const ex = this.exam();
    if (!ex?.sections) return [];
    const list: { q: ExamQuestion; sectionIndex: number; partIndex: number }[] = [];
    ex.sections.forEach((sec, sIdx) => {
      sec.parts?.forEach((part, pIdx) => {
        part.questions?.forEach(q => {
          list.push({ q, sectionIndex: sIdx, partIndex: pIdx });
        });
      });
    });
    return list;
  });

  /** Gợi ý ô nhập thứ tự theo nhãn trong câu hỏi: A B C → "ABC", 1 2 3 → "123" */
  orderingPlaceholder(content: string | null | undefined): string {
    const labels = [...(content ?? '').matchAll(/^\s*([A-Z]|\d{1,2})(?=[\s.、:：)])/gm)].map(m => m[1]);
    const example = labels.length > 1 ? labels.join('') : 'ABCD hoặc 1234';
    return `Sắp xếp theo thứ tự, VD: ${example}`;
  }

  /** Từ cần sắp xếp của mỗi câu dạng 'ordering' (theo question id) — tách 1 lần khi tải đề */
  orderingTokens = computed(() => {
    const map = new Map<string, OrderingToken[]>();
    for (const sec of this.exam()?.sections ?? []) {
      for (const part of sec.parts ?? []) {
        if (part.question_type !== 'ordering') continue;
        for (const q of part.questions ?? []) {
          if (q.id) map.set(q.id, parseOrderingTokens(q.content));
        }
      }
    }
    return map;
  });

  // Computed: Thống kê số câu đã làm
  answeredCount = computed(() => {
    const ans = this.answers();
    return Object.values(ans).filter(v => v !== undefined && v.trim().length > 0).length;
  });

  totalQuestionCount = computed(() => this.allQuestions().length);

  progressPercent = computed(() => {
    const total = this.totalQuestionCount();
    if (total === 0) return 0;
    return Math.round((this.answeredCount() / total) * 100);
  });

  // Computed: Định dạng thời gian đếm ngược MM:SS
  formattedTime = computed(() => {
    const s = this.timeRemainingSeconds();
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    const mStr = mins < 10 ? `0${mins}` : `${mins}`;
    const sStr = secs < 10 ? `0${secs}` : `${secs}`;
    return `${mStr}:${sStr}`;
  });

  // Computed: Cảnh báo thời gian sắp hết (< 5 phút)
  isTimeWarning = computed(() => this.timeRemainingSeconds() <= 300 && this.timeRemainingSeconds() > 60);
  isTimeCritical = computed(() => this.timeRemainingSeconds() <= 60 && this.timeRemainingSeconds() > 0);

  // Computed: Section hiện tại
  currentSection = computed<ExamSection | null>(() => {
    const ex = this.exam();
    if (!ex?.sections || ex.sections.length === 0) return null;
    return ex.sections[this.activeSectionIndex()] || ex.sections[0];
  });

  ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.examId.set(id);
      this.loadExam(id);
    }
  }

  ngOnDestroy() {
    this.stopTimer();
  }

  async loadExam(id: string) {
    this.isLoading.set(true);
    this.gradingUnavailable.set(false);
    let data = await this.examService.getExamWithDetails(id);
    // Đề nội bộ / học viên mà người xem không được làm: đọc được tên đề nhưng RLS không trả câu hỏi
    if (data && data.visibility !== 'public' && !data.sections?.length) {
      await this.auth.ready;
      const access = contentAccess(data.visibility, this.auth.viewer('exams'));
      this.lockedAs.set(access === 'class' || access === 'paid' ? access : 'locked');
      data = null;
    }
    this.exam.set(data);
    if (data) {
      if (this.auth.isLearner() && !(await this.examService.isGradingReady(id))) {
        this.gradingUnavailable.set(true);
        this.isLoading.set(false);
        return;
      }
      if (this.auth.isLearner()) this.quota.set(await this.grading.quota());
      const durSecs = (data.duration_mins || 90) * 60;
      this.initialDurationSeconds.set(durSecs);
      this.timeRemainingSeconds.set(durSecs);

      // Thử khôi phục bài làm dở dang nếu có trong session
      this.restoreDraft(id);

      // Kiểm thử: ?autostart=1 vào làm bài ngay và điền sẵn vài đáp án (?modal=1 mở luôn hộp nộp bài).
      // Chỉ chạy khi nhân sự đã đăng nhập; học viên mở link này vẫn thấy màn hình chuẩn bị bình thường.
      if (this.route.snapshot.queryParamMap.get('autostart') === '1' && (await this.isStaffViewer())) {
        this.startExam();
        const sec1 = data.sections?.[0];
        if (sec1?.parts?.[0]?.questions?.[0]?.id) {
          const q1 = sec1.parts[0].questions[0].id;
          this.selectAnswer(q1, 'B');
        }
        if (sec1?.parts?.[0]?.questions?.[1]?.id) {
          const q2 = sec1.parts[0].questions[1].id;
          this.selectAnswer(q2, 'A');
        }
        if (sec1?.parts?.[1]?.questions?.[0]?.id) {
          const q3 = sec1.parts[1].questions[0].id;
          this.selectAnswer(q3, 'true');
          this.toggleFlag(q3);
        }

        if (this.route.snapshot.queryParamMap.get('modal') === '1') {
          this.openSubmitModal();
        }
      }
    }
    this.isLoading.set(false);
    this.cdr.markForCheck();
  }

  private targetEndTimeMs = 0;

  @HostListener('document:visibilitychange')
  onVisibilityChange() {
    if (document.visibilityState === 'visible' && this.isExamStarted() && this.timerInterval) {
      this.syncTimer();
    }
    // Trang để mở qua giờ làm mới, hoặc vừa nộp bài ở tab khác
    if (document.visibilityState === 'visible' && !this.isExamStarted() && this.quota()) void this.refreshQuota();
  }

  private async refreshQuota() {
    const quota = await this.grading.quota();
    if (quota) this.quota.set(quota);
  }

  @HostListener('window:keydown.escape')
  onEscape(): void {
    if (this.isSubmitModalOpen() && !this.isSubmitting()) {
      this.closeSubmitModal();
    }
  }

  private async isStaffViewer(): Promise<boolean> {
    await this.auth.ready;
    return this.auth.can('content.read');
  }

  startExam() {
    if (this.gradingUnavailable()) return;
    this.isExamStarted.set(true);
    this.targetEndTimeMs = Date.now() + this.timeRemainingSeconds() * 1000;
    this.startTimer();
    window.scrollTo({ top: 0, behavior: 'instant' });
    this.cdr.markForCheck();
  }

  private startTimer() {
    this.stopTimer();
    if (!this.targetEndTimeMs || this.targetEndTimeMs <= Date.now()) {
      this.targetEndTimeMs = Date.now() + this.timeRemainingSeconds() * 1000;
    }
    this.timerInterval = setInterval(() => {
      this.syncTimer();
    }, 1000);
  }

  private syncTimer() {
    if (!this.isExamStarted() || !this.targetEndTimeMs) return;
    const remaining = Math.max(0, Math.ceil((this.targetEndTimeMs - Date.now()) / 1000));
    this.timeRemainingSeconds.set(remaining);
    if (remaining <= 0) {
      this.stopTimer();
      this.handleTimeUp();
    } else if (remaining % 10 === 0) {
      this.saveDraft();
    }
    this.cdr.markForCheck();
  }

  private stopTimer() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  private handleTimeUp() {
    alert('Thời gian làm bài đã hết! Hệ thống đang tự động nộp bài của bạn.');
    this.submitExam(true);
  }

  // Chọn đáp án cho câu hỏi
  selectAnswer(questionId: string, answer: string) {
    const current = { ...this.answers() };
    current[questionId] = answer;
    this.answers.set(current);
    this.saveDraft();
    this.cdr.markForCheck();
  }

  // Đánh dấu cờ (Flag) câu hỏi để xem lại sau
  toggleFlag(questionId: string) {
    const set = new Set(this.flaggedQuestionIds());
    if (set.has(questionId)) {
      set.delete(questionId);
    } else {
      set.add(questionId);
    }
    this.flaggedQuestionIds.set(set);
    this.saveDraft();
    this.cdr.markForCheck();
  }

  isFlagged(questionId: string): boolean {
    return this.flaggedQuestionIds().has(questionId);
  }

  isAnswered(questionId: string): boolean {
    const ans = this.answers()[questionId];
    return ans !== undefined && ans.trim().length > 0;
  }

  // Chuyển phần thi (Listening / Reading / Writing)
  hasPrevSection = computed(() => this.activeSectionIndex() > 0);
  hasNextSection = computed(() => {
    const ex = this.exam();
    return ex?.sections ? this.activeSectionIndex() < ex.sections.length - 1 : false;
  });

  /** Mọi cách chuyển phần (chọn phần, trước / sau) đều đưa về đầu phần thi */
  setSection(index: number) {
    this.leaveSectionAudio(index);
    this.activeSectionIndex.set(index);
    this.cdr.markForCheck();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  prevSection() {
    if (this.hasPrevSection()) this.setSection(this.activeSectionIndex() - 1);
  }

  nextSection() {
    if (this.hasNextSection()) this.setSection(this.activeSectionIndex() + 1);
  }

  // Nhảy tới câu hỏi cụ thể trong trang
  scrollToQuestion(questionId: string, sectionIdx: number) {
    this.leaveSectionAudio(sectionIdx);
    this.activeSectionIndex.set(sectionIdx);
    this.activeQuestionId.set(questionId);
    this.cdr.markForCheck();

    setTimeout(() => {
      const el = document.getElementById(`q-${questionId}`);
      if (!el) return;
      // Đặt câu hỏi ngay dưới phần đang ghim (header, thanh audio, "Đề bài chung" của Part đó)
      // thay vì căn giữa — trên điện thoại phần ghim che mất nửa trên màn hình
      const barsBottom = Math.max(0, ...Array.from(document.querySelectorAll('[data-exam-topbar]'), b => b.getBoundingClientRect().bottom));
      let stimulus: HTMLElement | null = null;
      for (let node = el.parentElement; node && !stimulus; node = node.parentElement) {
        stimulus = node.querySelector<HTMLElement>(':scope > .part-stimulus--sticky');
      }
      // Khối "Đề bài chung" ghim ở vị trí `top` của nó (dưới header + thanh audio)
      const covered = (stimulus ? parseFloat(getComputedStyle(stimulus).top) + stimulus.offsetHeight : barsBottom) + 12;
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - covered, behavior: 'smooth' });
    }, 100);
  }

  /** Rời phần Nghe thì thẻ audio bị huỷ (tiếng dừng) — cập nhật nút phát ngay, không chờ sự kiện pause */
  private leaveSectionAudio(nextIndex: number) {
    if (nextIndex !== this.activeSectionIndex()) this.isAudioPlaying.set(false);
  }

  // Audio Player Controls
  /**
   * Thanh phát chỉ tồn tại khi đang ở phần Nghe: rời phần thì thẻ <audio> bị huỷ (tiếng dừng).
   * Trạng thái phát lấy từ sự kiện play/pause của chính thẻ audio; vị trí nghe được nhớ theo file
   * để quay lại phần Nghe thì tiếp tục từ chỗ cũ.
   */
  private readonly audioPositions = new Map<string, number>();

  toggleAudio() {
    const audio = this.audioRef()?.nativeElement;
    if (!audio) return;

    if (audio.paused) {
      audio.play().catch(e => console.error('Audio play error:', e));
    } else {
      audio.pause();
    }
  }

  onAudioLoaded() {
    const audio = this.audioRef()?.nativeElement;
    if (!audio) return;
    const saved = this.audioPositions.get(audio.currentSrc || audio.src) ?? 0;
    if (saved > 0 && saved < audio.duration) audio.currentTime = saved;
    this.isAudioPlaying.set(!audio.paused);
    this.audioCurrentTime.set(audio.currentTime);
    this.audioDuration.set(audio.duration || 0);
  }

  onAudioTimeUpdate() {
    const audio = this.audioRef()?.nativeElement;
    if (audio) {
      this.audioCurrentTime.set(audio.currentTime);
      this.audioDuration.set(audio.duration || 0);
      this.audioPositions.set(audio.currentSrc || audio.src, audio.currentTime);
    }
  }

  onAudioSeek(event: Event) {
    const input = event.target as HTMLInputElement;
    const audio = this.audioRef()?.nativeElement;
    if (audio) {
      audio.currentTime = Number(input.value);
    }
  }

  onAudioEnded() {
    this.isAudioPlaying.set(false);
  }

  formatAudioTime(sec: number): string {
    if (!sec || isNaN(sec)) return '00:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m < 10 ? '0' + m : m}:${s < 10 ? '0' + s : s}`;
  }

  // Modal Nộp bài
  openSubmitModal() {
    this.isSubmitModalOpen.set(true);
  }

  closeSubmitModal() {
    this.isSubmitModalOpen.set(false);
  }

  // Nộp bài thi
  async submitExam(force = false) {
    const ex = this.exam();
    if (!ex || this.isSubmitting()) return;

    this.isSubmitting.set(true);
    this.stopTimer();

    const timeSpent = Math.max(0, this.initialDurationSeconds() - this.timeRemainingSeconds());
    // Persist server-graded answers before the answer-key RPC becomes available.
    if (this.auth.isLearner()) {
      const hasAi = (ex.sections ?? []).some(s => s.parts?.some(p => p.questions?.some(q => q.ai_grading)));
      if (hasAi) {
        this.aiSubmissionToken ??= crypto.randomUUID();
        this.saveDraft();
      }
      const saved = await this.studentService.submitAttempt(ex.id || '', this.answers(), timeSpent, this.aiSubmissionToken);
      if (saved.staleExam) await this.reloadEditedExam(ex);
      if (saved.error) {
        this.isSubmitting.set(false);
        this.saveDraft();
        if (!force) this.startTimer();
        this.toast.error(saved.error);
        this.cdr.markForCheck();
        return;
      }
      if (hasAi && saved.id) {
        this.clearDraft(ex.id || '');
        void this.router.navigate(['/exams', ex.id, 'result'], { queryParams: { attemptId: saved.id } });
        return;
      }
    }

    // Đáp án không được tải khi làm bài — chỉ lấy lúc nộp
    const res = await this.examService.attachAnswers(ex);
    if (res.error) {
      this.isSubmitting.set(false);
      this.saveDraft();
      if (!force) this.startTimer();
      alert('Không nộp được bài do lỗi kết nối. Bài làm đã được lưu, vui lòng bấm Nộp bài lại.');
      this.cdr.markForCheck();
      return;
    }

    const submission = this.examService.gradeExam(ex, this.answers(), Math.max(0, timeSpent));

    // Xoá nháp sau khi nộp
    this.clearDraft(ex.id || '');

    // Điều hướng sang trang kết quả
    this.router.navigate(['/exams', ex.id, 'result'], {
      queryParams: { submissionId: submission.id }
    });
  }

  // Quản lý bản nháp (Draft) chống mất bài khi reload
  private getDraftKey(id: string) {
    return `mayo_exam_draft_${id}`;
  }

  /** Số thứ tự của từng câu theo ID, để chuyển bài làm sang đề mới khi đề được lưu lại (câu hỏi đổi ID) */
  private questionNums(exam: Exam | null): Record<string, number> {
    const nums: Record<string, number> = {};
    for (const sec of exam?.sections ?? []) {
      for (const part of sec.parts ?? []) {
        for (const q of part.questions ?? []) if (q.id) nums[q.id] = q.question_num;
      }
    }
    return nums;
  }

  /** Giữ các câu còn trong đề; câu đã đổi ID thì chuyển sang câu cùng số thứ tự, không tìm được thì bỏ */
  private carryOver<T>(entries: Record<string, T>, oldNums: Record<string, number> | undefined): Record<string, T> {
    const current = this.questionNums(this.exam());
    const idByNum = new Map(Object.entries(current).map(([id, num]) => [num, id]));
    const result: Record<string, T> = {};
    for (const [id, value] of Object.entries(entries)) {
      if (id in current) result[id] = value;
    }
    for (const [id, value] of Object.entries(entries)) {
      const target = id in current ? undefined : idByNum.get(oldNums?.[id] ?? -1);
      if (target && !(target in result)) result[target] = value;
    }
    return result;
  }

  /** Server từ chối vì đề vừa được lưu lại: tải đề mới và chuyển bài làm sang theo số thứ tự câu */
  private async reloadEditedExam(stale: Exam) {
    const fresh = await this.examService.getExamWithDetails(stale.id || '');
    if (!fresh?.sections?.length) return;
    const oldNums = this.questionNums(stale);
    this.exam.set(fresh);
    this.answers.set(this.carryOver(this.answers(), oldNums));
    const flags = this.carryOver(Object.fromEntries([...this.flaggedQuestionIds()].map(id => [id, true])), oldNums);
    this.flaggedQuestionIds.set(new Set(Object.keys(flags)));
  }

  private saveDraft() {
    const ex = this.exam();
    if (!ex?.id) return;
    try {
      const draft = {
        answers: this.answers(),
        questionNums: this.questionNums(ex),
        aiSubmissionToken: this.aiSubmissionToken,
        flagged: Array.from(this.flaggedQuestionIds()),
        timeRemaining: this.timeRemainingSeconds(),
        targetEndTime: this.targetEndTimeMs,
        isStarted: this.isExamStarted(),
      };
      sessionStorage.setItem(this.getDraftKey(ex.id), JSON.stringify(draft));
    } catch {}
  }

  private restoreDraft(id: string) {
    try {
      const str = sessionStorage.getItem(this.getDraftKey(id));
      if (!str) return;
      const draft = JSON.parse(str);
      this.aiSubmissionToken = draft.aiSubmissionToken;
      if (draft.answers) this.answers.set(this.carryOver(draft.answers, draft.questionNums));
      if (draft.flagged) {
        const flags = this.carryOver(Object.fromEntries((draft.flagged as string[]).map(id => [id, true])), draft.questionNums);
        this.flaggedQuestionIds.set(new Set(Object.keys(flags)));
      }

      let remaining = this.initialDurationSeconds();
      if (draft.targetEndTime) {
        remaining = Math.max(0, Math.ceil((draft.targetEndTime - Date.now()) / 1000));
        this.targetEndTimeMs = draft.targetEndTime;
      } else if (draft.timeRemaining !== undefined) {
        remaining = Math.max(0, Number(draft.timeRemaining));
        this.targetEndTimeMs = Date.now() + remaining * 1000;
      }
      this.timeRemainingSeconds.set(remaining);

      if (draft.isStarted) {
        this.isExamStarted.set(true);
        window.scrollTo({ top: 0, behavior: 'instant' });
        if (remaining <= 0) {
          this.stopTimer();
          this.handleTimeUp();
        } else {
          this.startTimer();
        }
      }
    } catch {}
  }

  private clearDraft(id: string) {
    try {
      sessionStorage.removeItem(this.getDraftKey(id));
    } catch {}
  }
}
