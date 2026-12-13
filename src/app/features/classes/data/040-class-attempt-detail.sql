-- 040: Nhân sự xem chi tiết bài học viên đã nộp (từng câu trả lời, điểm, nhận xét).
-- Quyền giống danh sách "Bài đã nộp": người phụ trách lớp của bài nộp, hoặc có quyền class.all.
-- Bài có câu AI chấm: đọc bản lưu lúc nộp. Bài thường chỉ lưu câu trả lời, nên đối chiếu với đề hiện tại;
-- examChanged = true khi đề đã sửa sau lúc nộp và kết quả từng câu có thể không còn khớp.

create or replace function public.class_attempt_detail(p_attempt_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  a public.exam_attempts%rowtype;
  v_exam public.exams%rowtype;
  v_head jsonb;
  v_questions jsonb;
  v_changed boolean := false;
begin
  select * into a from public.exam_attempts where id = p_attempt_id;
  if not found or public.can_manage_class(a.class_id) is not true then return null; end if;
  select * into v_exam from public.exams where id = a.exam_id;

  if a.grading_snapshot is not null then
    v_head := a.grading_snapshot;
    select jsonb_agg(g.snapshot || jsonb_build_object(
        'userAnswer', coalesce(nullif(g.user_answer, ''), g.transcript, ''), 'maxScore', g.max_score, 'scoreEarned', g.score,
        'isCorrect', coalesce(g.source = 'objective' and g.score = g.max_score, false), 'gradingSource', g.source,
        'feedback', g.feedback, 'reviewRequested', g.review_reason is not null and g.reviewed_at is null)
        order by (g.snapshot ->> 'questionNum')::int)
      into v_questions from public.exam_question_grades g where g.attempt_id = a.id;
  else
    v_head := jsonb_build_object('examTitle', v_exam.title, 'hskLevel', v_exam.hsk_level, 'hskVersion', v_exam.hsk_version,
      'durationMins', v_exam.duration_mins, 'passingScore', a.passing_score);
    with graded as (
      select q.id, q.question_num, s.section_type, p.question_type, p.instructions, p.stimulus_text, p.stimulus_image_url,
        q.content, q.audio_url, q.image_url, q.correct_answer, q.explanation, coalesce(nullif(q.score, 0), 2.5) as possible,
        btrim(coalesce(a.answers ->> q.id::text, '')) as answer,
        public.exam_answer_matches(a.answers ->> q.id::text, q.correct_answer, p.question_type, q.content) as correct
      from public.exam_sections s join public.exam_parts p on p.section_id = s.id join public.exam_questions q on q.part_id = p.id
      where s.exam_id = a.exam_id
    )
    select jsonb_agg(jsonb_build_object(
        'questionId', g.id, 'questionNum', g.question_num, 'sectionType', g.section_type, 'questionType', g.question_type,
        'content', g.content, 'audioUrl', g.audio_url, 'imageUrl', g.image_url, 'partImageUrl', g.stimulus_image_url,
        'instructions', g.instructions, 'stimulus', g.stimulus_text, 'aiEnabled', false,
        'correctAnswer', g.correct_answer, 'explanation', g.explanation,
        'options', coalesce((select jsonb_agg(jsonb_build_object('label', o.label, 'content', o.content,
          'image_url', o.image_url, 'sort_order', o.sort_order) order by o.sort_order, o.id)
          from public.exam_options o where o.question_id = g.id), '[]'),
        'userAnswer', g.answer, 'maxScore', g.possible, 'scoreEarned', case when g.correct then g.possible else 0 end,
        'isCorrect', g.correct, 'gradingSource', 'objective') order by g.question_num, g.id),
      count(*) <> a.question_count or count(*) filter (where g.correct) <> a.correct_count
        or exists (select 1 from jsonb_object_keys(a.answers) k where not exists (select 1 from graded x where x.id::text = k))
      into v_questions, v_changed from graded g;
  end if;

  return v_head || jsonb_build_object(
    'id', a.id, 'examId', a.exam_id, 'classId', a.class_id,
    'studentName', (select s.full_name from public.student_profiles s where s.user_id = a.student_id),
    'submittedAt', a.submitted_at, 'timeSpentSeconds', coalesce(a.time_spent_secs, 0),
    'gradingPending', a.grading_pending, 'totalScoreEarned', a.score, 'totalScoreMax', a.total_score,
    'isPassed', not a.grading_pending and coalesce(a.score >= a.passing_score, false),
    'correctCount', a.correct_count, 'totalQuestions', a.question_count, 'examChanged', v_changed,
    'sectionResults', (select coalesce(jsonb_agg(jsonb_build_object('sectionType', v -> 'section_type', 'title', v -> 'title',
      'scoreEarned', v -> 'score', 'maxScore', v -> 'max_score',
      'gradingPending', coalesce(v -> 'grading_pending', 'false'))), '[]') from jsonb_array_elements(a.section_scores) v),
    'questionResults', coalesce(v_questions, '[]'));
end $$;

revoke all on function public.class_attempt_detail(uuid) from public, anon;
grant execute on function public.class_attempt_detail(uuid) to authenticated;
