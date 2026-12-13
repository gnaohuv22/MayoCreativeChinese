import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import { ExamRecordingService } from './exam-recording.service';
import { encodeSpeech } from '../utils/audio-compress.util';
import { LOCAL_RECORDING } from '../models/exam.model';

export interface RecordingState {
  busy: 'starting' | 'recording' | 'saving' | null;
  /** Số giây đã ghi của bản đang ghi */
  seconds: number;
  /** Link nghe lại trên máy hoặc link ký tạm */
  url: string | null;
  error: string | null;
  /** Bản ghi đã có trên máy nhưng chưa tải lên được */
  uploadFailed: boolean;
}

export interface RecordingHost {
  /** Đường dẫn cho bản ghi mới; null = người xem thử, bản ghi chỉ giữ trên máy */
  newPath(questionId: string): string | null;
  answer(questionId: string): string;
  setAnswer(questionId: string, answer: string): void;
}

const IDLE: RecordingState = { busy: null, seconds: 0, url: null, error: null, uploadFailed: false };
const MIME_TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

/**
 * Ghi âm cho một lượt làm bài. Nằm ngoài component của từng câu, vì chuyển phần thi sẽ huỷ
 * component trong khi bản ghi vẫn cần được mã hoá và tải lên.
 */
@Injectable()
export class RecordingSession implements OnDestroy {
  private readonly service = inject(ExamRecordingService);
  private readonly states = signal<Record<string, RecordingState>>({});
  private readonly jobs = new Set<Promise<void>>();
  private readonly failed = new Map<string, { path: string; recording: Blob }>();
  private active: { questionId: string; recorder: MediaRecorder } | null = null;
  /** Tăng lên để huỷ lượt đang chờ người dùng cấp quyền micro */
  private startId = 0;
  private host!: RecordingHost;

  connect(host: RecordingHost) {
    this.host = host;
  }

  state(questionId: string): RecordingState {
    return this.states()[questionId] ?? IDLE;
  }

  async start(questionId: string, maxSecs: number) {
    if (this.state(questionId).busy) return;
    this.stop();
    const id = ++this.startId;
    this.patch(questionId, { busy: 'starting', error: null, seconds: 0 });

    let stream: MediaStream;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new DOMException('', 'NotSupportedError');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      this.patch(questionId, { busy: null, error: microphoneError(err) });
      return;
    }
    const release = () => stream.getTracks().forEach(track => track.stop());
    if (id !== this.startId) {
      release();
      this.patch(questionId, { busy: null });
      return;
    }

    const mimeType = MIME_TYPES.find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.min(maxSecs, Math.floor((Date.now() - startedAt) / 1000));
      this.patch(questionId, { seconds });
      if (seconds >= maxSecs && recorder.state !== 'inactive') recorder.stop();
    }, 250);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const finished = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    this.active = { questionId, recorder };
    recorder.start(1000);
    this.patch(questionId, { busy: 'recording' });

    this.track(finished.then(() => {
      clearInterval(timer);
      release();
      if (this.active?.recorder === recorder) this.active = null;
      return this.save(questionId, new Blob(chunks, { type: recorder.mimeType }));
    }));
  }

  /** Dừng bản đang ghi (nếu có); việc mã hoá và tải lên chạy tiếp ở nền */
  stop() {
    this.startId++;
    if (this.active && this.active.recorder.state !== 'inactive') this.active.recorder.stop();
  }

  remove(questionId: string) {
    const path = this.host.answer(questionId);
    this.failed.delete(questionId);
    this.setUrl(questionId, null);
    this.patch(questionId, { ...IDLE });
    this.host.setAnswer(questionId, '');
    if (path && path !== LOCAL_RECORDING) void this.service.remove(path);
  }

  retryUpload(questionId: string) {
    this.track(this.upload(questionId));
  }

  /** Lấy link nghe lại cho bản ghi đã tải lên trước đó (sau khi tải lại trang) */
  async loadPlayback(questionId: string) {
    const path = this.host.answer(questionId);
    if (!path || path === LOCAL_RECORDING || this.state(questionId).url) return;
    const url = await this.service.playbackUrl(path);
    if (url && this.host.answer(questionId) === path && !this.state(questionId).url) this.patch(questionId, { url });
  }

  /** Gọi trước khi nộp: dừng ghi, chờ mọi bản ghi tải lên xong. Trả về các câu vẫn chưa tải lên được. */
  async settle(): Promise<string[]> {
    this.stop();
    while (this.jobs.size) await Promise.allSettled(this.jobs);
    await Promise.all([...this.failed.keys()].map(questionId => this.upload(questionId)));
    return [...this.failed.keys()];
  }

  ngOnDestroy() {
    this.stop();
    for (const questionId of Object.keys(this.states())) this.setUrl(questionId, null);
  }

  private track(job: Promise<void>) {
    this.jobs.add(job);
    const done = () => this.jobs.delete(job);
    job.then(done, done);
  }

  private async save(questionId: string, raw: Blob) {
    this.patch(questionId, { busy: 'saving' });
    let recording: Blob | null;
    try {
      recording = await encodeSpeech(raw);
    } catch (err) {
      console.error('Không xử lý được bản ghi âm:', err);
      this.patch(questionId, { busy: null, error: 'Chưa xử lý được bản ghi. Vui lòng ghi lại.' });
      return;
    }
    if (!recording) {
      this.patch(questionId, { busy: null, error: 'Không nghe thấy giọng nói. Kiểm tra micro rồi ghi lại.' });
      return;
    }
    this.setUrl(questionId, URL.createObjectURL(recording));
    const path = this.host.newPath(questionId);
    if (!path) {
      this.host.setAnswer(questionId, LOCAL_RECORDING);
      this.patch(questionId, { busy: null });
      return;
    }
    this.failed.set(questionId, { path, recording });
    await this.upload(questionId);
  }

  private async upload(questionId: string) {
    const item = this.failed.get(questionId);
    if (!item) return;
    this.patch(questionId, { busy: 'saving', error: null, uploadFailed: false });
    if (!(await this.service.upload(item.path, item.recording))) {
      this.patch(questionId, { busy: null, uploadFailed: true, error: 'Chưa tải lên được bản ghi. Kiểm tra kết nối mạng.' });
      return;
    }
    this.failed.delete(questionId);
    const previous = this.host.answer(questionId);
    this.host.setAnswer(questionId, item.path);
    this.patch(questionId, { busy: null });
    if (previous && previous !== LOCAL_RECORDING && previous !== item.path) void this.service.remove(previous);
  }

  private setUrl(questionId: string, url: string | null) {
    const previous = this.state(questionId).url;
    if (previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
    this.patch(questionId, { url });
  }

  private patch(questionId: string, change: Partial<RecordingState>) {
    this.states.update(states => ({ ...states, [questionId]: { ...(states[questionId] ?? IDLE), ...change } }));
  }
}

function microphoneError(err: unknown): string {
  switch ((err as DOMException)?.name) {
    case 'NotAllowedError':
      return 'Micro đang bị chặn. Cho phép trang web dùng micro trong cài đặt trình duyệt rồi thử lại.';
    case 'NotFoundError':
      return 'Không tìm thấy micro trên thiết bị này.';
    case 'NotSupportedError':
      return 'Trình duyệt này không hỗ trợ ghi âm. Hãy mở bằng Chrome hoặc Safari bản mới.';
    default:
      return 'Không mở được micro. Đóng ứng dụng khác đang dùng micro rồi thử lại.';
  }
}
