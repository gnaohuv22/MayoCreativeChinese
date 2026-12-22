-- ==============================================================================
-- 042 — Hạn mức Mayo AI: số bài được AI chấm mỗi ngày / tháng
-- ==============================================================================
-- Thành viên miễn phí: 2 lượt/ngày, 10 lượt/tháng. Mayo+ và học viên lớp: 5 lượt/ngày, 30 lượt/tháng.
-- Làm mới lúc 00:00 giờ Việt Nam (đầu ngày / ngày 1 đầu tháng). Đề không có câu AI chấm thì không giới hạn.
-- Hết lượt vẫn nộp được: câu AI chấm được ghi nhận "skipped" (không điểm, không gửi AI), bài không có tổng điểm.
-- Client phải gửi allow_ungraded = true; bản web cũ chưa hiểu "skipped" nên vẫn bị từ chối và giữ bài nháp.
-- Thay cho mức 8 lượt/giờ của migration 036. Nâng cấp giữa tháng thì lượt đã dùng vẫn được tính.

do $$
declare c record;
begin
  for c in select conname from pg_constraint
    where conrelid = 'public.exam_question_grades'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%source%'
  loop execute format('alter table public.exam_question_grades drop constraint %I', c.conname); end loop;
end $$;
alter table public.exam_question_grades
  add constraint exam_question_grades_source_check check (source in ('objective', 'pending', 'ai', 'teacher', 'skipped')),
  add constraint exam_question_grades_score_source_check check ((source in ('pending', 'skipped')) = (score is null));

create or replace function public.my_exam_quota()
returns jsonb language sql stable security definer set search_path = '' as $$
  with plan as (
    select public.has_access('exams') as plus,
      date_trunc('day', now() at time zone 'Asia/Ho_Chi_Minh') as today,
      date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh') as this_month
  ), used as (
    select count(*) filter (where a.submitted_at >= p.today at time zone 'Asia/Ho_Chi_Minh') as today,
      count(*) as this_month
    from plan p join public.exam_attempts a on a.student_id = auth.uid() and a.grading_snapshot is not null
      and not a.grading_snapshot ? 'aiSkipped' and a.submitted_at >= p.this_month at time zone 'Asia/Ho_Chi_Minh'
  )
  select jsonb_build_object(
    'tier', case when p.plus then 'plus' else 'free' end,
    'day', jsonb_build_object('limit', case when p.plus then 5 else 2 end, 'used', u.today,
      'resets_at', (p.today + interval '1 day') at time zone 'Asia/Ho_Chi_Minh'),
    'month', jsonb_build_object('limit', case when p.plus then 30 else 10 end, 'used', u.this_month,
      'resets_at', (p.this_month + interval '1 month') at time zone 'Asia/Ho_Chi_Minh'),
    'plus_limits', jsonb_build_object('day', 5, 'month', 30))
  from plan p cross join used u
  where public.is_learner()
$$;
revoke all on function public.my_exam_quota() from public, anon;
grant execute on function public.my_exam_quota() to authenticated;

-- Như migration 036, thêm: phần có câu không được chấm thì không có điểm phần, và bài không có tổng điểm
create or replace function public.refresh_ai_exam_total(p_attempt_id uuid)
returns void language sql set search_path = '' as $$
  with sections as (
    select (g.snapshot ->> 'sectionOrder')::int as ord, g.snapshot ->> 'sectionType' as kind,
      g.snapshot ->> 'sectionTitle' as title, (g.snapshot ->> 'sectionMax')::numeric as max_score,
      sum(g.max_score) as possible, sum(coalesce(g.score,0)) as earned, count(*) as n,
      count(*) filter (where g.source='objective' and g.score=g.max_score) as correct,
      bool_or(g.source='pending') as pending, bool_or(g.source='skipped') as skipped
    from public.exam_question_grades g where g.attempt_id=p_attempt_id group by 1,2,3,4
  ), totals as (
    select sum(earned) as earned, sum(possible) as possible, sum(correct) as correct, bool_or(pending) as pending,
      bool_or(skipped) as skipped,
      jsonb_agg(jsonb_build_object('section_type', kind, 'title', title,
        'score', case when not skipped then round(earned / possible * max_score,1) end, 'max_score', max_score,
        'question_count', n, 'correct_count', correct, 'grading_pending', pending,
        'percentage', case when not skipped then round(earned / possible * 100) end) order by ord) as scores
    from sections
  )
  update public.exam_attempts a set
    score=case when not (t.pending or t.skipped) then round(t.earned/t.possible*a.total_score,1) end,
    passing_score=case when not (t.pending or t.skipped) then (a.grading_snapshot ->> 'passingScore')::numeric end,
    correct_count=t.correct, section_scores=t.scores, grading_pending=t.pending
  from totals t where a.id=p_attempt_id and t.possible>0
$$;

-- Giữ nguyên hàm nộp bài của migration 039, chỉ đổi phần giới hạn lượt
create or replace function public.submit_exam_attempt(p_attempt jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_exam_id uuid := (p_attempt ->> 'exam_id')::uuid;
  v_token uuid := nullif(p_attempt ->> 'submission_token','')::uuid;
  v_answers jsonb := coalesce(p_attempt -> 'answers', '{}');
  v_exam public.exams%rowtype;
  v_id uuid;
  v_mixed boolean;
  v_quota jsonb;
  v_period text;
  v_skip boolean := false;
begin
  if auth.uid() is null or not public.is_learner() or not public.can_view_exam(v_exam_id) then
    raise exception 'Exam access denied' using errcode = '42501';
  end if;
  if v_token is not null then
    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 365));
    select id into v_id from public.exam_attempts
      where student_id=auth.uid() and exam_id=v_exam_id and submission_token=v_token;
    if found then return v_id; end if;
  end if;
  select * into strict v_exam from public.exams where id=v_exam_id for share;
  if not public.exam_grading_ready(v_exam_id) then
    raise exception 'Đề này đang được kiểm tra cách chấm. Vui lòng liên hệ trung tâm.' using errcode = '22023';
  end if;
  select exists (select 1 from public.exam_sections s join public.exam_parts p on p.section_id=s.id
    join public.exam_questions q on q.part_id=p.id where s.exam_id=v_exam_id and q.ai_grading) into v_mixed;
  if v_mixed and v_token is null then
    raise exception 'Vui lòng tải lại trang để nộp đề có câu AI chấm' using errcode = '22023';
  end if;
  if v_mixed then
    v_quota := public.my_exam_quota();
    v_period := case when (v_quota #>> '{month,used}')::int >= (v_quota #>> '{month,limit}')::int then 'month'
                     when (v_quota #>> '{day,used}')::int >= (v_quota #>> '{day,limit}')::int then 'day' end;
    v_skip := v_period is not null;
    if v_skip and (p_attempt ->> 'allow_ungraded') is distinct from 'true' then
      raise exception 'Bạn đã dùng hết hạn mức Mayo AI của %. Hạn mức được làm mới vào 00:00 ngày %. Bài làm vẫn được lưu nháp.',
        case v_period when 'month' then 'tháng này' else 'hôm nay' end,
        to_char((v_quota #>> array[v_period, 'resets_at'])::timestamptz at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY')
        using errcode = '22023';
    end if;
  end if;
  -- Câu nói: câu trả lời là đường dẫn bản ghi của đúng học viên, lượt làm bài và câu hỏi này.
  if exists (
    select 1 from public.exam_sections s join public.exam_parts p on p.section_id=s.id
    join public.exam_questions q on q.part_id=p.id
    where s.exam_id=v_exam_id and public.is_spoken_question(p.question_type)
      and coalesce(v_answers ->> q.id::text, '') <> ''
      and not (
        (v_answers ->> q.id::text) ~ ('^' || auth.uid()::text || '/' || v_token::text || '/' || q.id::text || '-[0-9a-f]{8}\.mp3$')
        and exists (select 1 from storage.objects o
          where o.bucket_id='exam-recordings' and o.name=(v_answers ->> q.id::text)))
  ) then
    raise exception 'Có bản ghi âm chưa tải lên được. Vui lòng ghi lại câu đó rồi nộp bài.' using errcode = '22023';
  end if;
  v_id := public.submit_exam_attempt_before_ai(p_attempt);
  if v_token is not null then
    update public.exam_attempts set submission_token=v_token where id=v_id;
  end if;
  if not v_mixed then return v_id; end if;

  update public.exam_attempts set grading_snapshot=jsonb_build_object(
    'examTitle', v_exam.title, 'hskLevel', v_exam.hsk_level, 'hskVersion', v_exam.hsk_version,
    'durationMins', v_exam.duration_mins, 'passingScore', coalesce(nullif(v_exam.passing_score,0),180))
    || case when v_skip then '{"aiSkipped": true}'::jsonb else '{}'::jsonb end where id=v_id;
  insert into public.exam_question_grades
    (attempt_id, question_id, snapshot, user_answer, audio_path, reference, rubric, max_score, score, source)
  select v_id, q.id, jsonb_build_object(
      'questionId', q.id, 'questionNum', q.question_num, 'sectionType', s.section_type,
      'sectionTitle', s.title, 'sectionOrder', s.sort_order, 'sectionMax', coalesce(nullif(s.max_score,0),100),
      'questionType', p.question_type, 'content', q.content, 'audioUrl', q.audio_url,
      'imageUrl', q.image_url, 'partImageUrl', p.stimulus_image_url,
      'instructions', p.instructions, 'stimulus', p.stimulus_text, 'aiEnabled', q.ai_grading,
      'correctAnswer', case when q.ai_grading then '' else q.correct_answer end,
      'explanation', case when not q.ai_grading then q.explanation end,
      'options', coalesce((select jsonb_agg(jsonb_build_object('label', o.label, 'content', o.content,
        'image_url', o.image_url, 'sort_order', o.sort_order) order by o.sort_order, o.id)
        from public.exam_options o where o.question_id=q.id), '[]')),
    case when public.is_spoken_question(p.question_type) then '' else btrim(coalesce(v_answers ->> q.id::text, '')) end,
    case when public.is_spoken_question(p.question_type) then nullif(v_answers ->> q.id::text, '') end,
    case when public.is_spoken_question(p.question_type) then nullif(btrim(q.correct_answer), '') end,
    q.ai_rubric, q.score,
    case when q.ai_grading and public.exam_grading_whitespace(v_answers ->> q.id::text) !~ '^ *$' then null
         when not q.ai_grading and public.exam_answer_matches(v_answers ->> q.id::text, q.correct_answer, p.question_type, q.content)
         then q.score else 0 end,
    case when q.ai_grading and public.exam_grading_whitespace(v_answers ->> q.id::text) !~ '^ *$'
         then case when v_skip then 'skipped' else 'pending' end else 'objective' end
  from public.exam_sections s join public.exam_parts p on p.section_id=s.id
  join public.exam_questions q on q.part_id=p.id where s.exam_id=v_exam_id;
  perform public.refresh_ai_exam_total(v_id);
  return v_id;
end $$;
