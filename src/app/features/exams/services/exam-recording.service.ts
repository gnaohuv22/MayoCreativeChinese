import { Injectable } from '@angular/core';
import { getSupabase } from '../../../services/supabase.client';

const BUCKET = 'exam-recordings';
/** Đủ để nghe lại trong lúc xem kết quả; hết hạn thì trang xin link mới */
const URL_TTL_SECS = 60 * 60;

/** Bản ghi âm bài nói trong bucket riêng tư (migration 039) */
@Injectable({ providedIn: 'root' })
export class ExamRecordingService {
  private readonly supabase = getSupabase();

  async upload(path: string, recording: Blob): Promise<boolean> {
    try {
      const { error } = await this.supabase.storage.from(BUCKET).upload(path, recording, { contentType: 'audio/mpeg' });
      // Lần tải trước đã xong nhưng mất phản hồi: tên file là duy nhất nên nội dung chính là bản này
      if (!error || (error as { statusCode?: string }).statusCode === '409') return true;
      console.error('Lỗi tải bản ghi âm:', error);
      return false;
    } catch (err) {
      console.error('Lỗi tải bản ghi âm:', err);
      return false;
    }
  }

  /** Xoá bản ghi đã thay thế. Không cần báo lỗi: bản sót lại được dọn sau 7 ngày. */
  async remove(path: string): Promise<void> {
    try {
      await this.supabase.storage.from(BUCKET).remove([path]);
    } catch {}
  }

  async playbackUrl(path: string): Promise<string | null> {
    const { data } = await this.supabase.storage.from(BUCKET).createSignedUrl(path, URL_TTL_SECS);
    return data?.signedUrl ?? null;
  }
}
