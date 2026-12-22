import { Injectable, inject } from '@angular/core';
import { getSupabase } from '../../../services/supabase.client';
import { AuthService } from '../../../services/auth.service';
import { RequestCache } from '../../../services/request-cache';
import type { UserAnswers } from '../../exams/models/exam.model';
import type { ClassAnnouncement, ClassSuggestion, ExamAttempt, LearningSummary } from '../models/class.model';
import { ATTEMPT_COLUMNS } from './class.service';

const CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGESTION_COLUMNS = 'id, class_id, kind, exam_id, collection, levels, note, created_at, exam:exams(id, title, hsk_level, hsk_version, visibility)';

/** Dữ liệu lớp của học viên đang đăng nhập (RLS chỉ trả lớp của chính họ) */
@Injectable({ providedIn: 'root' })
export class StudentService {
  private readonly supabase = getSupabase();
  private readonly auth = inject(AuthService);
  private readonly cache = new RequestCache(CACHE_TTL_MS);

  /** Gợi ý của lớp; [] nếu không phải học viên hoặc chưa có lớp */
  async mySuggestions(): Promise<ClassSuggestion[]> {
    await this.auth.ready;
    const classId = this.auth.student()?.class?.id;
    if (!classId) return [];
    return this.cache.get(`suggestions:${classId}`, async () => {
      const { data, error } = await this.supabase.from('class_suggestions').select(SUGGESTION_COLUMNS).eq('class_id', classId).order('created_at');
      if (error) console.error('Suggestions query failed:', error);
      return (data ?? []) as unknown as ClassSuggestion[];
    });
  }

  async myAnnouncements(): Promise<ClassAnnouncement[]> {
    const classId = this.auth.student()?.class?.id;
    if (!classId) return [];
    const { data, error } = await this.supabase
      .from('class_announcements')
      .select('*')
      .eq('class_id', classId)
      .order('pinned', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) console.error('Announcements query failed:', error);
    return (data ?? []) as ClassAnnouncement[];
  }

  /** Chuỗi ngày học + tóm tắt tiến độ (migration 027) */
  async myLearningSummary(): Promise<LearningSummary | null> {
    const { data, error } = await this.supabase.rpc('my_learning_summary');
    if (error) console.error('Learning summary failed:', error);
    return (data as LearningSummary | null) ?? null;
  }

  async myAttempts(limit = 20): Promise<ExamAttempt[]> {
    const { data, error } = await this.supabase
      .from('exam_attempts')
      .select(ATTEMPT_COLUMNS)
      .order('submitted_at', { ascending: false })
      .limit(limit);
    if (error) console.error('Attempts query failed:', error);
    return (data ?? []) as unknown as ExamAttempt[];
  }

  /** Lưu bài nộp lên tài khoản (chỉ học viên; nhân sự làm bài thì không lưu) */
  /** Hết hạn mức Mayo AI thì vẫn nộp được, các câu AI không được chấm (allow_ungraded, migration 042) */
  /** staleExam: bài làm trỏ tới câu hỏi không còn trong đề (đề vừa được lưu lại trong trình sửa, câu hỏi đổi ID) */
  async submitAttempt(examId: string, answers: UserAnswers, timeSpentSeconds: number, submissionToken?: string): Promise<{ id?: string; error?: string; staleExam?: boolean }> {
    if (!this.auth.isLearner()) return {};
    const { data, error } = await this.supabase.rpc('submit_exam_attempt', {
      p_attempt: { exam_id: examId, answers, time_spent_secs: timeSpentSeconds, submission_token: submissionToken, allow_ungraded: true },
    });
    if (error) console.error('submit_exam_attempt failed:', error);
    if (error?.code === '22023' && error.message === 'Invalid answers') {
      return { error: 'Đề vừa được cập nhật. Vui lòng kiểm tra lại bài làm rồi nộp bài.', staleExam: true };
    }
    return error ? { error: error.code === '22023' ? error.message : 'Chưa nộp được bài. Vui lòng thử lại.' }
      : { id: data as string };
  }
}
