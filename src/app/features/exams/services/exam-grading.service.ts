import { Injectable } from '@angular/core';
import { getSupabase } from '../../../services/supabase.client';
import type { ExamQuota } from '../models/exam-quota';
import type { ExamSubmission, QuestionGradeResult } from '../models/exam.model';

export interface ExamReview {
  attemptId: string;
  questionId: string;
  examTitle: string;
  submittedAt: string;
  question: Pick<QuestionGradeResult, 'questionNum' | 'content' | 'imageUrl' | 'partImageUrl'> & {
    instructions?: string | null;
    stimulus?: string | null;
  };
  answer: string;
  feedback: string | null;
  reason: string;
  maxScore: number;
  score: number | null;
  rubric: string | null;
}

@Injectable({ providedIn: 'root' })
export class ExamGradingService {
  private readonly supabase = getSupabase();

  async result(attemptId: string, examId: string) {
    const { data, error } = await this.supabase.rpc('my_ai_exam_result', { p_attempt_id: attemptId, p_exam_id: examId });
    return { result: data as ExamSubmission | null, error: !!error };
  }

  /** null: không phải học viên, hoặc chưa đọc được (server vẫn kiểm tra khi nộp) */
  async quota(): Promise<ExamQuota | null> {
    const { data, error } = await this.supabase.rpc('my_exam_quota');
    if (error) console.error('Exam quota failed:', error);
    return (data as ExamQuota | null) ?? null;
  }

  async requestReview(attemptId: string, questionId: string, reason: string) {
    const { error } = await this.supabase.rpc('request_ai_grade_review', {
      p_attempt_id: attemptId, p_question_id: questionId, p_reason: reason,
    });
    return error?.code === '22023' ? error.message : error ? 'Chưa gửi được yêu cầu. Vui lòng thử lại.' : null;
  }

  async listReviews() {
    const { data, error } = await this.supabase.rpc('list_ai_exam_reviews');
    return { items: (data ?? []) as ExamReview[], error: !!error };
  }

  async resolve(item: ExamReview, score: number, feedback: string) {
    const { error } = await this.supabase.rpc('resolve_ai_exam_review', {
      p_attempt_id: item.attemptId, p_question_id: item.questionId, p_score: score, p_feedback: feedback,
    });
    return error?.code === '22023' ? error.message : error ? 'Chưa lưu được điểm. Vui lòng thử lại.' : null;
  }
}
