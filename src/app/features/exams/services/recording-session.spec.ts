import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_RECORDING } from '../models/exam.model';
import { ExamRecordingService } from './exam-recording.service';
import { RecordingSession } from './recording-session';

/** Micro, bộ giải mã và worker MP3 giả; phần còn lại là code thật */
class FakeRecorder {
  static isTypeSupported = () => true;
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start() { this.state = 'recording'; }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['x']) });
    this.onstop?.();
  }
}

describe('RecordingSession', () => {
  let peak: number;
  let uploads: string[];
  let removed: string[];
  let online: boolean;
  let answers: Record<string, string>;
  let learner: boolean;
  let session: RecordingSession;
  const stopTrack = vi.fn();

  beforeEach(() => {
    peak = 0.5; uploads = []; removed = []; online = true; answers = {}; learner = true;
    stopTrack.mockClear();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('OfflineAudioContext', class {
      decodeAudioData = async () => ({ duration: 2, numberOfChannels: 1, getChannelData: () => new Float32Array([0, peak]) });
    });
    vi.stubGlobal('Worker', class {
      onmessage?: (event: { data: { blob: Blob } }) => void;
      postMessage() { queueMicrotask(() => this.onmessage?.({ data: { blob: new Blob(['mp3']) } })); }
      terminate() {}
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
    });
    URL.createObjectURL = () => 'blob:test';
    URL.revokeObjectURL = () => {};
    TestBed.configureTestingModule({
      providers: [RecordingSession, {
        provide: ExamRecordingService,
        useValue: {
          upload: async (path: string) => { if (online) uploads.push(path); return online; },
          remove: async (path: string) => { removed.push(path); },
          playbackUrl: async () => 'https://signed',
        },
      }],
    });
    session = TestBed.inject(RecordingSession);
    let n = 0;
    session.connect({
      newPath: id => learner ? `${id}-${++n}.mp3` : null,
      answer: id => answers[id] ?? '',
      setAnswer: (id, value) => { answers[id] = value; },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('nộp bài khi đang ghi: dừng, tải lên rồi mới xong', async () => {
    await session.start('q1', 120);
    expect(session.state('q1').busy).toBe('recording');
    expect(await session.settle()).toEqual([]);
    expect(answers['q1']).toBe('q1-1.mp3');
    expect(uploads).toEqual(['q1-1.mp3']);
    expect(stopTrack).toHaveBeenCalled();
    expect(session.state('q1')).toMatchObject({ busy: null, url: 'blob:test', error: null });
  });

  it('ghi lại thay bản cũ và xoá bản cũ trên server', async () => {
    await session.start('q1', 120);
    await session.settle();
    await session.start('q1', 120);
    await session.settle();
    expect(answers['q1']).toBe('q1-2.mp3');
    expect(removed).toEqual(['q1-1.mp3']);
  });

  it('mất mạng: giữ bản ghi, báo câu chưa tải lên, nộp lại thì tải tiếp', async () => {
    online = false;
    await session.start('q1', 120);
    expect(await session.settle()).toEqual(['q1']);
    expect(session.state('q1').uploadFailed).toBe(true);
    expect(answers['q1']).toBeUndefined();
    online = true;
    expect(await session.settle()).toEqual([]);
    expect(answers['q1']).toBe('q1-1.mp3');
  });

  it('bản ghi im lặng không thay bản cũ', async () => {
    answers['q1'] = 'old.mp3';
    peak = 0.001;
    await session.start('q1', 120);
    await session.settle();
    expect(answers['q1']).toBe('old.mp3');
    expect(session.state('q1').error).toContain('Không nghe thấy');
  });

  it('bị chặn micro thì báo lỗi; người xem thử không tải lên', async () => {
    learner = false;
    await session.start('q1', 120);
    await session.settle();
    expect(answers['q1']).toBe(LOCAL_RECORDING);
    expect(uploads).toEqual([]);
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    await session.start('q2', 120);
    expect(session.state('q2')).toMatchObject({ busy: null });
    expect(session.state('q2').error).toContain('Micro đang bị chặn');
  });

  it('bắt đầu câu khác thì dừng và lưu câu đang ghi', async () => {
    await session.start('q1', 120);
    await session.start('q2', 120);
    expect(session.state('q2').busy).toBe('recording');
    await session.settle();
    expect(answers).toEqual({ q1: 'q1-1.mp3', q2: 'q2-2.mp3' });
  });
});
