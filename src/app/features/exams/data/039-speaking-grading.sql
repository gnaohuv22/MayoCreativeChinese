-- ==============================================================================
-- 039 — CÂU NÓI VÀ DỊCH NÓI VIỆT → TRUNG: GHI ÂM + AI CHẤM
-- ==============================================================================
-- Chạy sau 038, bằng run-sql.mjs (một transaction).
-- - Hai dạng câu mới trong phần thi 'speaking': spoken_response, spoken_translation.
--   Luôn do AI chấm; đáp án mẫu nằm ở correct_answer (bắt buộc với dịch nói).
-- - Bản ghi âm ở bucket riêng tư `exam-recordings`: {user}/{submission_token}/{question}-{8 hex}.mp3.
--   Học viên chỉ thêm / xoá được khi lượt làm bài chưa nộp.
-- - claim_ai_exam_grades có thêm p_kind, mặc định 'text': worker bản cũ không bao giờ nhận câu ghi âm.
-- - Bản ghi âm bị xoá sau 90 ngày (bản không thuộc bài nộp nào: 7 ngày) qua Storage API, xem
--   scripts/db/ai-exam-grading.md.

alter table public.exam_parts drop constraint exam_parts_question_type_check;
alter table public.exam_parts add constraint exam_parts_question_type_check check (question_type in (
  'single_choice', 'true_false', 'fill_blank', 'ordering', 'matching', 'short_answer', 'essay',
  'spoken_response', 'spoken_translation'));

alter table public.exam_questions add column record_max_secs smallint
  check (record_max_secs between 15 and 300);
grant select (record_max_secs) on public.exam_questions to authenticated;

alter table public.exam_question_grades add column audio_path text;
alter table public.exam_question_grades add column reference text;
alter table public.exam_question_grades add column transcript text;
-- [{ key, label, weight, score }], score theo thang 100. Lưu kèm trọng số để đổi tiêu chí về sau không ảnh hưởng bài cũ.
alter table public.exam_question_grades add column sub_scores jsonb;
create index exam_question_grades_audio_idx on public.exam_question_grades (audio_path) where audio_path is not null;

create function public.is_spoken_question(p_type text)
returns boolean language sql immutable set search_path = '' as $$
  select p_type in ('spoken_response', 'spoken_translation')
$$;

-- ------------------------------------------------------------------------------
-- Storage
-- ------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exam-recordings', 'exam-recordings', false, 5242880, array['audio/mpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Thư mục của chính học viên, đúng dạng tên, và lượt làm bài này chưa nộp.
create function public.can_change_exam_recording(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.is_learner()
    and p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}-[0-9a-f]{8}\.mp3$'
    and split_part(p_name, '/', 1) = auth.uid()::text
    and not exists (select 1 from public.exam_attempts a
      where a.student_id = auth.uid() and a.submission_token::text = split_part(p_name, '/', 2))
$$;

-- Ghi lại không giới hạn, nhưng chặn việc dùng bucket làm kho chứa file.
create function public.can_add_exam_recording(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.can_change_exam_recording(p_name) and (
    select count(*) from storage.objects o
    where o.bucket_id = 'exam-recordings' and o.name like auth.uid()::text || '/%'
      and o.created_at > now() - interval '1 hour') < 150
$$;
revoke all on function public.can_change_exam_recording(text), public.can_add_exam_recording(text) from public, anon;
grant execute on function public.can_change_exam_recording(text), public.can_add_exam_recording(text) to authenticated;

create policy "exam-recordings read" on storage.objects for select to authenticated
  using (bucket_id = 'exam-recordings'
    and (split_part(name, '/', 1) = (select auth.uid())::text or (select public.has_permission('exam.review'))));
create policy "exam-recordings insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'exam-recordings' and public.can_add_exam_recording(name));
create policy "exam-recordings delete" on storage.objects for delete to authenticated
  using (bucket_id = 'exam-recordings' and public.can_change_exam_recording(name));

-- ------------------------------------------------------------------------------
-- Soạn đề
-- ------------------------------------------------------------------------------
-- Đề không có câu nói giữ nguyên chữ ký cũ, nên các xác nhận hiện có vẫn còn hiệu lực.
create or replace function public.exam_grading_signature(p_exam_id uuid)
returns text language sql stable set search_path = '' as $$
  select md5(jsonb_build_array(e.hsk_level, e.hsk_version, e.total_score, e.passing_score,
    (select jsonb_agg(jsonb_build_array(s.sort_order, s.section_type, s.max_score, s.instructions, s.audio_url,
       p.sort_order, p.question_type, p.instructions, p.example_text, p.stimulus_text, p.stimulus_image_url, p.stimulus_audio_url,
       p.option_labels, q.question_num, q.content, q.audio_url, q.image_url, q.correct_answer, q.score,
       q.ai_grading, q.ai_rubric,
       (select jsonb_agg(jsonb_build_array(o.label, o.content, o.image_url) order by o.sort_order, o.id)
        from public.exam_options o where o.question_id = q.id)
     ) order by s.sort_order, p.sort_order, q.sort_order, q.id)
     from public.exam_sections s join public.exam_parts p on p.section_id = s.id
     join public.exam_questions q on q.part_id = p.id where s.exam_id = e.id)
  )::text || coalesce((
    select jsonb_agg(q.record_max_secs order by s.sort_order, p.sort_order, q.sort_order, q.id)::text
    from public.exam_sections s join public.exam_parts p on p.section_id = s.id
    join public.exam_questions q on q.part_id = p.id
    where s.exam_id = e.id and q.record_max_secs is not null), ''))
  from public.exams e where e.id = p_exam_id
$$;

create or replace function public.exam_grading_issues(p_exam_id uuid)
returns integer[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(q.question_num::integer order by q.question_num), '{}')
  from public.exam_sections s join public.exam_parts p on p.section_id = s.id
  join public.exam_questions q on q.part_id = p.id
  where s.exam_id = p_exam_id and (
    q.score <= 0
    or (s.section_type = 'speaking') <> public.is_spoken_question(p.question_type)
    or case when public.is_spoken_question(p.question_type) then
      not q.ai_grading
      or (coalesce(btrim(q.content), '') = '' and q.image_url is null and p.stimulus_image_url is null
          and coalesce(btrim(p.stimulus_text), '') = '')
      or (p.question_type = 'spoken_translation' and coalesce(btrim(q.correct_answer), '') = '')
    when q.ai_grading then
      p.question_type not in ('short_answer','essay')
      or (coalesce(btrim(q.content), '') = '' and q.image_url is null and p.stimulus_image_url is null
          and coalesce(btrim(p.stimulus_text), '') = '' and coalesce(btrim(p.instructions), '') = '')
    else
      case p.question_type
        when 'essay' then false
        when 'short_answer' then false
        when 'true_false' then lower(btrim(q.correct_answer)) not in
          ('true','t','1','đúng','dung','对','dui','false','f','0','sai','错','cuo')
        when 'single_choice' then
          public.exam_grading_whitespace(q.correct_answer) ~* '^( |/|\||,|hoặc)*$'
          or not exists (
            select 1 from public.exam_options o where o.question_id = q.id
              and public.exam_answer_matches(o.label, q.correct_answer, p.question_type, q.content))
        when 'matching' then
          public.exam_grading_whitespace(q.correct_answer) ~* '^( |/|\||,|hoặc)*$'
          or not exists (
            select 1 from regexp_split_to_table(coalesce(nullif(btrim(p.option_labels), ''), 'A B C D E F'), '[[:space:],;]+') l
            where l <> '' and public.exam_answer_matches(l, q.correct_answer, p.question_type, q.content))
        when 'ordering' then
          public.exam_grading_whitespace(q.correct_answer) ~* '^( |/|\||,|hoặc)*$'
          or not exists (
            select 1 from regexp_split_to_table(q.correct_answer, '/|\||hoặc', 'i') a
            where public.exam_ordering_key(a, q.content) <> '')
        else
          public.exam_grading_whitespace(q.correct_answer) ~* '^( |/|\||,|hoặc)*$'
      end
    end
  )
$$;

-- Như 037; thêm record_max_secs và luôn bật AI cho câu nói.
create or replace function public.save_full_exam(p_exam jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p_exam ->> 'id', '')::uuid;
  v_visibility text;
  v_signature text;
  v_before text;
  v_invalid integer[];
  v_count integer;
  v_has_ai boolean;
  v_confirm boolean := (p_exam -> 'confirm_grading') = 'true'::jsonb;
begin
  if v_id is not null then
    if not public.has_permission('content.update') then
      raise exception 'Bạn không có quyền lưu đề thi' using errcode = '42501';
    end if;
    perform 1 from public.exams where id = v_id for update;
    select signature into v_before
    from public.exam_grading_confirmations
    where exam_id = v_id;
  end if;

  v_id := public.save_exam_tree_before_ai(p_exam);

  update public.exam_questions q
  set ai_grading = x.ai,
      ai_rubric = case when x.ai then nullif(left(btrim(x.q ->> 'ai_rubric'), 3000), '') end,
      record_max_secs = case when x.spoken then
        least(greatest(coalesce(round(nullif(x.q ->> 'record_max_secs', '')::numeric), 120), 15), 300) end
  from (
    select p.id as part_id, j.ord, j.q, public.is_spoken_question(p.question_type) as spoken,
      coalesce((j.q -> 'ai_grading') = 'true'::jsonb, false) or public.is_spoken_question(p.question_type) as ai
    from public.exam_sections s
    join public.exam_parts p on p.section_id = s.id
    join lateral jsonb_array_elements(coalesce(p_exam -> 'sections', '[]')) with ordinality js(sec, ord)
      on js.ord = s.sort_order
    join lateral jsonb_array_elements(coalesce(js.sec -> 'parts', '[]')) with ordinality jp(part, ord)
      on jp.ord = p.sort_order
    cross join lateral jsonb_array_elements(coalesce(jp.part -> 'questions', '[]')) with ordinality j(q, ord)
    where s.exam_id = v_id
  ) x
  where q.part_id = x.part_id and q.sort_order = x.ord;

  select visibility into v_visibility from public.exams where id = v_id;
  v_signature := public.exam_grading_signature(v_id);
  v_invalid := public.exam_grading_issues(v_id);
  select count(*), coalesce(bool_or(q.ai_grading), false) into v_count, v_has_ai
  from public.exam_questions q
  join public.exam_parts p on p.id = q.part_id
  join public.exam_sections s on s.id = p.section_id
  where s.exam_id = v_id;

  if v_visibility <> 'private' or v_confirm then
    if v_count = 0 then
      raise exception 'Đề cần có ít nhất một câu hỏi' using errcode = '22023';
    end if;
    if cardinality(v_invalid) > 0 then
      raise exception 'Kiểm tra cách chấm của câu: %', array_to_string(v_invalid, ', ')
        using errcode = '22023';
    end if;
    if v_has_ai and not coalesce(v_confirm, false) and v_before is distinct from v_signature then
      raise exception 'Hãy xác nhận cách chấm cho toàn bộ đề trước khi lưu' using errcode = '22023';
    end if;
  end if;

  if v_confirm then
    insert into public.exam_grading_confirmations (exam_id, signature, confirmed_by, confirmed_at)
    values (v_id, v_signature, auth.uid(), now())
    on conflict (exam_id) do update set signature = excluded.signature,
      confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at;
  elsif v_has_ai and v_before is distinct from v_signature then
    delete from public.exam_grading_confirmations where exam_id = v_id;
  end if;
  return v_id;
end $$;

-- ------------------------------------------------------------------------------
-- Nộp bài và kết quả
-- ------------------------------------------------------------------------------
create or replace function public.submit_exam_attempt(p_attempt jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_exam_id uuid := (p_attempt ->> 'exam_id')::uuid;
  v_token uuid := nullif(p_attempt ->> 'submission_token','')::uuid;
  v_answers jsonb := coalesce(p_attempt -> 'answers', '{}');
  v_exam public.exams%rowtype;
  v_id uuid;
  v_mixed boolean;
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
  if v_mixed and (select count(*) from public.exam_attempts a where a.student_id=auth.uid()
      and a.grading_snapshot is not null and a.submitted_at > now() - interval '1 hour') >= 8 then
    raise exception 'Bạn đã đạt giới hạn lượt nộp bài có AI trong giờ này. Bài làm vẫn được lưu nháp.' using errcode = '22023';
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
    'durationMins', v_exam.duration_mins, 'passingScore', coalesce(nullif(v_exam.passing_score,0),180)) where id=v_id;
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
         then 'pending' else 'objective' end
  from public.exam_sections s join public.exam_parts p on p.section_id=s.id
  join public.exam_questions q on q.part_id=p.id where s.exam_id=v_exam_id;
  perform public.refresh_ai_exam_total(v_id);
  return v_id;
end $$;

create or replace function public.my_ai_exam_result(p_attempt_id uuid, p_exam_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select a.grading_snapshot || jsonb_build_object(
    'id', a.id, 'examId', a.exam_id, 'submittedAt', a.submitted_at, 'timeSpentSeconds', coalesce(a.time_spent_secs, 0),
    'gradingPending', a.grading_pending, 'totalScoreEarned', coalesce(a.score,0), 'totalScoreMax', a.total_score,
    'isPassed', (not a.grading_pending and a.score>=a.passing_score),
    'accuracyPercentage', 0, 'correctCount', a.correct_count, 'totalQuestions', a.question_count,
    'sectionResults', (select jsonb_agg(jsonb_build_object('sectionType', v -> 'section_type', 'title', v -> 'title',
      'scoreEarned', v -> 'score', 'maxScore', v -> 'max_score', 'gradingPending', v -> 'grading_pending',
      'totalQuestions', v -> 'question_count', 'correctQuestions', v -> 'correct_count',
      'percentage', v -> 'percentage')) from jsonb_array_elements(a.section_scores) v),
    'questionResults', (select jsonb_agg(g.snapshot || jsonb_build_object(
      'userAnswer', coalesce(nullif(g.user_answer, ''), g.transcript, ''), 'maxScore', g.max_score, 'scoreEarned', g.score,
      'isCorrect', coalesce(g.source='objective' and g.score=g.max_score,false), 'gradingSource', g.source,
      'feedback', g.feedback, 'recordingPath', g.audio_path, 'subScores', g.sub_scores,
      'reviewRequested', g.review_reason is not null and g.reviewed_at is null)
      order by (g.snapshot ->> 'questionNum')::int) from public.exam_question_grades g where g.attempt_id=a.id))
  from public.exam_attempts a where a.id=p_attempt_id and a.exam_id=p_exam_id and a.student_id=auth.uid()
    and a.grading_snapshot is not null
$$;

create or replace function public.list_ai_exam_reviews()
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.has_permission('exam.review') then raise exception 'Review access denied' using errcode = '42501'; end if;
  return query select jsonb_build_object('attemptId', a.id, 'questionId', g.question_id, 'examTitle', a.grading_snapshot ->> 'examTitle',
    'submittedAt', a.submitted_at, 'question', g.snapshot, 'answer', coalesce(nullif(g.user_answer, ''), g.transcript, ''),
    'feedback', g.feedback, 'recordingPath', g.audio_path, 'subScores', g.sub_scores, 'reference', g.reference,
    'reason', g.review_reason, 'maxScore', g.max_score, 'score', g.score, 'rubric', g.rubric)
  from public.exam_question_grades g join public.exam_attempts a on a.id=g.attempt_id
  where g.review_reason is not null and g.reviewed_at is null
  order by a.submitted_at, a.id, (g.snapshot ->> 'questionNum')::int
  limit 30;
end $$;

-- ------------------------------------------------------------------------------
-- Hàng đợi chấm
-- ------------------------------------------------------------------------------
drop function public.claim_ai_exam_grades(int);
create function public.claim_ai_exam_grades(p_limit int default 8, p_kind text default 'text')
returns setof jsonb language sql security definer set search_path = '' as $$
  with due as (
    select g.attempt_id,g.question_id from public.exam_question_grades g
    where source='pending' and review_reason is null and available_at<=now()
      and case p_kind when 'audio' then audio_path is not null when 'text' then audio_path is null else false end
    order by available_at, g.attempt_id, g.question_id
    limit least(greatest(coalesce(p_limit,8),1),16) for update skip locked
  ), claimed as (
    update public.exam_question_grades g set lease=gen_random_uuid(), available_at=now()+interval '3 minutes'
      from due d where g.attempt_id=d.attempt_id and g.question_id=d.question_id
      returning g.*
  )
  select jsonb_build_object('attemptId', g.attempt_id, 'questionId', g.question_id, 'lease', g.lease,
    'hskLevel', a.grading_snapshot -> 'hskLevel', 'question', g.snapshot, 'answer', g.user_answer,
    'audioPath', g.audio_path, 'reference', g.reference, 'rubric', g.rubric, 'maxScore', g.max_score)
  from claimed g join public.exam_attempts a on a.id=g.attempt_id
$$;

drop function public.complete_ai_exam_grade(uuid,uuid,uuid,numeric,text,text,boolean);
create function public.complete_ai_exam_grade(p_attempt_id uuid, p_question_id uuid, p_lease uuid,
  p_score numeric, p_feedback text, p_model text, p_retry boolean,
  p_transcript text default null, p_sub_scores jsonb default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.exam_attempts where id=p_attempt_id for update;
  if p_score is not null then
    update public.exam_question_grades set score=round(p_score,2), ai_score=round(p_score,2), source='ai',
      feedback=left(p_feedback, 1200), ai_feedback=left(p_feedback, 1200), model=left(p_model, 100), lease=null,
      transcript=left(p_transcript, 10000), sub_scores=p_sub_scores
    where attempt_id=p_attempt_id and question_id=p_question_id and lease=p_lease and source='pending'
      and p_score between 0 and max_score and nullif(btrim(p_feedback),'') is not null;
    if found then perform public.refresh_ai_exam_total(p_attempt_id); end if;
  else
    update public.exam_question_grades set retries=retries+1, lease=null, available_at=now()+interval '1 minute',
      transcript=coalesce(left(p_transcript, 10000), transcript),
      review_reason=case when not coalesce(p_retry,false) or retries>=2 then 'AI chưa chấm được câu này.' end
    where attempt_id=p_attempt_id and question_id=p_question_id and lease=p_lease and source='pending';
  end if;
end $$;

-- ------------------------------------------------------------------------------
-- Dọn bản ghi âm. File phải xoá qua Storage API, nên SQL chỉ liệt kê và gỡ liên kết sau khi đã xoá.
-- ------------------------------------------------------------------------------
create function public.expired_exam_recordings(p_limit int default 200)
returns setof text language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'exam-recordings' and (
    o.created_at < now() - interval '90 days'
    or (o.created_at < now() - interval '7 days'
      and not exists (select 1 from public.exam_question_grades g where g.audio_path = o.name)))
  order by o.created_at
  limit least(greatest(coalesce(p_limit, 200), 1), 1000)
$$;

create function public.forget_deleted_exam_recordings()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.exam_question_grades g set audio_path = null,
    review_reason = case when g.source = 'pending' then coalesce(g.review_reason, 'Bản ghi âm đã hết hạn lưu trữ.') else g.review_reason end
  where g.audio_path is not null
    and not exists (select 1 from storage.objects o where o.bucket_id = 'exam-recordings' and o.name = g.audio_path);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.is_spoken_question(text), public.claim_ai_exam_grades(int,text),
  public.complete_ai_exam_grade(uuid,uuid,uuid,numeric,text,text,boolean,text,jsonb),
  public.expired_exam_recordings(int), public.forget_deleted_exam_recordings() from public, anon, authenticated;
grant execute on function public.claim_ai_exam_grades(int,text),
  public.complete_ai_exam_grade(uuid,uuid,uuid,numeric,text,text,boolean,text,jsonb),
  public.expired_exam_recordings(int), public.forget_deleted_exam_recordings() to service_role;
