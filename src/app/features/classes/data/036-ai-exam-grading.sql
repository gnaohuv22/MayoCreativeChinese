-- Apply after 035 with the repository's transactional run-sql.mjs runner.

alter table public.exam_questions add column ai_grading boolean not null default false;
alter table public.exam_questions add column ai_rubric text;
grant select (ai_grading) on public.exam_questions to authenticated;

create table public.exam_grading_confirmations (
  exam_id uuid primary key references public.exams on delete cascade,
  signature text not null,
  confirmed_by uuid,
  confirmed_at timestamptz
);

-- A snapshot survives the editor replacing question, part and section IDs.
create table public.exam_question_grades (
  attempt_id uuid not null references public.exam_attempts on delete cascade,
  question_id uuid not null,
  snapshot jsonb not null,
  user_answer text not null,
  rubric text,
  max_score numeric not null check (max_score > 0),
  score numeric check (score between 0 and max_score),
  source text not null check (source in ('objective', 'pending', 'ai', 'teacher')),
  feedback text,
  ai_score numeric,
  ai_feedback text,
  model text,
  review_reason text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  retries smallint not null default 0,
  available_at timestamptz not null default now(),
  lease uuid,
  primary key (attempt_id, question_id),
  check ((source = 'pending') = (score is null))
);
create index exam_question_grades_pending_idx on public.exam_question_grades (available_at)
  where source = 'pending' and review_reason is null;
create index exam_question_grades_review_idx on public.exam_question_grades (attempt_id)
  where review_reason is not null and reviewed_at is null;

alter table public.exam_attempts add column grading_pending boolean not null default false;
alter table public.exam_attempts add column submission_token uuid;
alter table public.exam_attempts add column grading_snapshot jsonb;
alter table public.exam_attempts add column has_ai_grading boolean generated always as (grading_snapshot is not null) stored;
alter table public.exam_attempts alter column score drop not null;
create unique index exam_attempts_submission_token_idx on public.exam_attempts (student_id, submission_token)
  where submission_token is not null;
grant select (grading_pending, has_ai_grading) on public.exam_attempts to authenticated;

alter table public.exam_grading_confirmations enable row level security;
alter table public.exam_question_grades enable row level security;
revoke all on public.exam_grading_confirmations, public.exam_question_grades from public, anon, authenticated;

insert into public.permissions (id, label, description, grp, sort_order)
values ('exam.review', 'Chấm lại bài thi', 'Xem và xử lý câu AI cần chấm lại.', 'content', 5)
on conflict (id) do nothing;
insert into public.roles (id, label, description, sort_order)
values ('exam_reviewer', 'Người chấm bài', 'Xử lý các câu được yêu cầu chấm lại.', 30)
on conflict (id) do nothing;
insert into public.role_permissions (role_id, permission)
values ('admin', 'exam.review'), ('exam_reviewer', 'exam.review')
on conflict do nothing;

create function public.exam_grading_signature(p_exam_id uuid)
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
  )::text) from public.exams e where e.id = p_exam_id
$$;

create function public.exam_grading_issues(p_exam_id uuid)
returns integer[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(q.question_num::integer order by q.question_num), '{}')
  from public.exam_sections s join public.exam_parts p on p.section_id = s.id
  join public.exam_questions q on q.part_id = p.id
  where s.exam_id = p_exam_id and (
    q.score <= 0 or
    case when q.ai_grading then
      p.question_type not in ('short_answer','essay') or s.section_type = 'speaking'
      or (coalesce(btrim(q.content), '') = '' and q.image_url is null and p.stimulus_image_url is null
          and coalesce(btrim(p.stimulus_text), '') = '' and coalesce(btrim(p.instructions), '') = '')
    else
      p.question_type = 'essay' or s.section_type = 'speaking'
      or public.exam_grading_whitespace(q.correct_answer) ~* '^( |/|\||,|hoặc)*$'
      or case p.question_type
        when 'true_false' then lower(btrim(q.correct_answer)) not in
          ('true','t','1','đúng','dung','对','dui','false','f','0','sai','错','cuo')
        when 'single_choice' then not exists (
          select 1 from public.exam_options o where o.question_id = q.id
            and public.exam_answer_matches(o.label, q.correct_answer, p.question_type, q.content))
        when 'matching' then not exists (
          select 1 from regexp_split_to_table(coalesce(nullif(btrim(p.option_labels), ''), 'A B C D E F'), '[[:space:],;]+') l
          where l <> '' and public.exam_answer_matches(l, q.correct_answer, p.question_type, q.content))
        when 'ordering' then not exists (
          select 1 from regexp_split_to_table(q.correct_answer, '/|\||hoặc', 'i') a
          where public.exam_ordering_key(a, q.content) <> '')
        else false
      end
    end
  )
$$;

-- Internal legacy save remains responsible for permissions and atomic tree replacement.
alter function public.save_full_exam(jsonb) rename to save_exam_tree_before_ai;
revoke all on function public.save_exam_tree_before_ai(jsonb) from public, anon, authenticated;
create function public.save_full_exam(p_exam jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p_exam ->> 'id', '')::uuid;
  v_visibility text;
  v_signature text;
  v_before text;
  v_invalid integer[];
  v_count integer;
  v_confirm boolean := (p_exam -> 'confirm_grading') = 'true'::jsonb;
begin
  -- Lock the header before saving children or checking the prior confirmation.
  if v_id is not null then
    if not public.has_permission('content.update') then
      raise exception 'Bạn không có quyền lưu đề thi' using errcode = '42501';
    end if;
    perform 1 from public.exams where id = v_id for update;
    select signature into v_before from public.exam_grading_confirmations where exam_id = v_id;
  end if;
  v_id := public.save_exam_tree_before_ai(p_exam);
  update public.exam_questions q
  set ai_grading = coalesce((j.q -> 'ai_grading') = 'true'::jsonb, false),
      ai_rubric = case when (j.q -> 'ai_grading') = 'true'::jsonb
                       then nullif(left(btrim(j.q ->> 'ai_rubric'), 3000), '') end
  from public.exam_parts p join public.exam_sections s on p.section_id = s.id
  join lateral jsonb_array_elements(coalesce(p_exam -> 'sections', '[]')) with ordinality js(sec, ord)
    on js.ord = s.sort_order
  join lateral jsonb_array_elements(coalesce(js.sec -> 'parts', '[]')) with ordinality jp(part, ord)
    on jp.ord = p.sort_order
  cross join lateral jsonb_array_elements(coalesce(jp.part -> 'questions', '[]')) with ordinality j(q, ord)
  where s.exam_id = v_id and q.part_id = p.id and q.sort_order = j.ord;

  select visibility into v_visibility from public.exams where id = v_id;
  v_signature := public.exam_grading_signature(v_id);
  v_invalid := public.exam_grading_issues(v_id);
  select count(*) into v_count from public.exam_questions q join public.exam_parts p on p.id=q.part_id
    join public.exam_sections s on s.id=p.section_id where s.exam_id=v_id;

  if v_visibility <> 'private' or v_confirm then
    if v_count = 0 then raise exception 'Đề cần có ít nhất một câu hỏi' using errcode = '22023'; end if;
    if cardinality(v_invalid) > 0 then
      raise exception 'Kiểm tra cách chấm của câu: %', array_to_string(v_invalid, ', ') using errcode = '22023';
    end if;
    if not coalesce(v_confirm, false) and v_before is distinct from v_signature then
      raise exception 'Hãy xác nhận cách chấm cho toàn bộ đề trước khi lưu' using errcode = '22023';
    end if;
  end if;
  if v_confirm then
    insert into public.exam_grading_confirmations (exam_id, signature, confirmed_by, confirmed_at)
    values (v_id, v_signature, auth.uid(), now())
    on conflict (exam_id) do update set signature = excluded.signature, confirmed_by = excluded.confirmed_by,
      confirmed_at = excluded.confirmed_at;
  elsif v_before is distinct from v_signature then
    delete from public.exam_grading_confirmations where exam_id = v_id;
  end if;
  return v_id;
end $$;

create function public.exam_grading_editor_config(p_exam_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.has_permission('content.read') or public.has_permission('content.update')) then
    raise exception 'Exam editor access denied' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'confirmed', exists (select 1 from public.exam_grading_confirmations c where c.exam_id = p_exam_id
      and c.signature = public.exam_grading_signature(p_exam_id)),
    'rubrics', coalesce((select jsonb_object_agg(q.id, q.ai_rubric)
      from public.exam_sections s join public.exam_parts p on p.section_id = s.id
      join public.exam_questions q on q.part_id = p.id where s.exam_id = p_exam_id and q.ai_rubric is not null), '{}')
  );
end $$;

-- Preserve existing complete objective exams. The next change to their grading requires confirmation.
insert into public.exam_grading_confirmations (exam_id, signature)
select e.id, public.exam_grading_signature(e.id) from public.exams e
where e.visibility <> 'private' and cardinality(public.exam_grading_issues(e.id)) = 0
  and exists (select 1 from public.exam_sections s join public.exam_parts p on p.section_id = s.id
    join public.exam_questions q on q.part_id = p.id where s.exam_id = e.id);

create function public.check_exam_grading_visibility()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.exams e where e.id = new.id and e.visibility <> 'private')
     and not exists (select 1 from public.exam_grading_confirmations c where c.exam_id = new.id
         and c.signature = public.exam_grading_signature(new.id)) then
    raise exception 'Mở trình sửa đề và xác nhận cách chấm trước khi áp dụng' using errcode = '22023';
  end if;
  return null;
end $$;
create constraint trigger exam_grading_visibility
  after insert or update of visibility, hsk_level, hsk_version, total_score, passing_score on public.exams
  deferrable initially deferred for each row execute function public.check_exam_grading_visibility();

create function public.exam_grading_ready(p_exam_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.can_view_exam(p_exam_id) and exists (
    select 1 from public.exam_grading_confirmations c where c.exam_id=p_exam_id
      and c.signature=public.exam_grading_signature(p_exam_id))
$$;

-- The Angular editor only writes the tree through save_full_exam.
revoke insert, update, delete, truncate on public.exam_sections, public.exam_parts,
  public.exam_questions, public.exam_options from public, anon, authenticated;

create function public.refresh_ai_exam_total(p_attempt_id uuid)
returns void language sql set search_path = '' as $$
  with sections as (
    select (g.snapshot ->> 'sectionOrder')::int as ord, g.snapshot ->> 'sectionType' as kind,
      g.snapshot ->> 'sectionTitle' as title, (g.snapshot ->> 'sectionMax')::numeric as max_score,
      sum(g.max_score) as possible, sum(coalesce(g.score,0)) as earned, count(*) as n,
      count(*) filter (where g.source='objective' and g.score=g.max_score) as correct,
      bool_or(g.source='pending') as pending
    from public.exam_question_grades g where g.attempt_id=p_attempt_id group by 1,2,3,4
  ), totals as (
    select sum(earned) as earned, sum(possible) as possible, sum(correct) as correct, bool_or(pending) as pending,
      jsonb_agg(jsonb_build_object('section_type', kind, 'title', title,
        'score', round(earned / possible * max_score,1), 'max_score', max_score,
        'question_count', n, 'correct_count', correct, 'grading_pending', pending,
        'percentage', round(earned / possible * 100)) order by ord) as scores
    from sections
  )
  update public.exam_attempts a set score=case when not t.pending then round(t.earned/t.possible*a.total_score,1) end,
    passing_score=case when not t.pending then (a.grading_snapshot ->> 'passingScore')::numeric end,
    correct_count=t.correct, section_scores=t.scores, grading_pending=t.pending
  from totals t where a.id=p_attempt_id and t.possible>0
$$;

alter function public.submit_exam_attempt(jsonb) rename to submit_exam_attempt_before_ai;
revoke all on function public.submit_exam_attempt_before_ai(jsonb) from public, anon, authenticated;
create function public.submit_exam_attempt(p_attempt jsonb)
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
  v_id := public.submit_exam_attempt_before_ai(p_attempt);
  if v_token is not null then
    update public.exam_attempts set submission_token=v_token where id=v_id;
  end if;
  if not v_mixed then return v_id; end if;

  update public.exam_attempts set grading_snapshot=jsonb_build_object(
    'examTitle', v_exam.title, 'hskLevel', v_exam.hsk_level, 'hskVersion', v_exam.hsk_version,
    'durationMins', v_exam.duration_mins, 'passingScore', coalesce(nullif(v_exam.passing_score,0),180)) where id=v_id;
  insert into public.exam_question_grades
    (attempt_id, question_id, snapshot, user_answer, rubric, max_score, score, source)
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
    btrim(coalesce(v_answers ->> q.id::text, '')), q.ai_rubric, q.score,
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

create function public.my_ai_exam_result(p_attempt_id uuid, p_exam_id uuid)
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
      'userAnswer', g.user_answer, 'maxScore', g.max_score, 'scoreEarned', g.score,
      'isCorrect', coalesce(g.source='objective' and g.score=g.max_score,false), 'gradingSource', g.source,
      'feedback', g.feedback, 'reviewRequested', g.review_reason is not null and g.reviewed_at is null)
      order by (g.snapshot ->> 'questionNum')::int) from public.exam_question_grades g where g.attempt_id=a.id))
  from public.exam_attempts a where a.id=p_attempt_id and a.exam_id=p_exam_id and a.student_id=auth.uid()
    and a.grading_snapshot is not null
$$;

create function public.request_ai_grade_review(p_attempt_id uuid, p_question_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(length(btrim(p_reason)),0) not between 1 and 500 then
    raise exception 'Vui lòng nhập lý do từ 1 đến 500 ký tự' using errcode = '22023';
  end if;
  update public.exam_question_grades g set review_reason=btrim(p_reason)
  where g.attempt_id=p_attempt_id and g.question_id=p_question_id and g.source='ai'
    and exists (select 1 from public.exam_attempts a where a.id=p_attempt_id and a.student_id=auth.uid())
    and g.review_reason is null;
  if not found then raise exception 'Yêu cầu đã gửi hoặc câu này chưa thể chấm lại' using errcode = '22023'; end if;
end $$;

create function public.list_ai_exam_reviews()
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.has_permission('exam.review') then raise exception 'Review access denied' using errcode = '42501'; end if;
  return query select jsonb_build_object('attemptId', a.id, 'questionId', g.question_id, 'examTitle', a.grading_snapshot ->> 'examTitle',
    'submittedAt', a.submitted_at, 'question', g.snapshot, 'answer', g.user_answer, 'feedback', g.feedback,
    'reason', g.review_reason, 'maxScore', g.max_score, 'score', g.score, 'rubric', g.rubric)
  from public.exam_question_grades g join public.exam_attempts a on a.id=g.attempt_id
  where g.review_reason is not null and g.reviewed_at is null
  order by a.submitted_at, a.id, (g.snapshot ->> 'questionNum')::int
  limit 30;
end $$;

create function public.resolve_ai_exam_review(p_attempt_id uuid, p_question_id uuid, p_score numeric, p_feedback text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_permission('exam.review') then raise exception 'Review access denied' using errcode = '42501'; end if;
  perform 1 from public.exam_attempts where id=p_attempt_id for update;
  update public.exam_question_grades g
  set score=round(p_score,2), source='teacher', reviewed_at=now(), reviewed_by=auth.uid(),
      feedback=nullif(btrim(p_feedback),'')
  where g.attempt_id=p_attempt_id and g.question_id=p_question_id and g.review_reason is not null
    and g.reviewed_at is null and p_score between 0 and g.max_score and coalesce(length(p_feedback),0)<=1200
    and (p_score = g.score or nullif(btrim(p_feedback),'') is not null);
  if not found then raise exception 'Điểm không hợp lệ hoặc yêu cầu đã được xử lý' using errcode = '22023'; end if;
  perform public.refresh_ai_exam_total(p_attempt_id);
end $$;

create function public.claim_ai_exam_grades(p_limit int default 8)
returns setof jsonb language sql security definer set search_path = '' as $$
  with due as (
    select g.attempt_id,g.question_id from public.exam_question_grades g
    where source='pending' and review_reason is null and available_at<=now()
    order by available_at, g.attempt_id, g.question_id
    limit least(greatest(coalesce(p_limit,8),1),16) for update skip locked
  ), claimed as (
    update public.exam_question_grades g set lease=gen_random_uuid(), available_at=now()+interval '3 minutes'
      from due d where g.attempt_id=d.attempt_id and g.question_id=d.question_id
      returning g.*
  )
  select jsonb_build_object('attemptId', g.attempt_id, 'questionId', g.question_id, 'lease', g.lease,
    'hskLevel', a.grading_snapshot -> 'hskLevel', 'question', g.snapshot, 'answer', g.user_answer,
    'rubric', g.rubric, 'maxScore', g.max_score)
  from claimed g join public.exam_attempts a on a.id=g.attempt_id
$$;

create function public.complete_ai_exam_grade(p_attempt_id uuid, p_question_id uuid, p_lease uuid,
  p_score numeric, p_feedback text, p_model text, p_retry boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.exam_attempts where id=p_attempt_id for update;
  if p_score is not null then
    update public.exam_question_grades set score=round(p_score,2), ai_score=round(p_score,2), source='ai',
      feedback=left(p_feedback, 1200), ai_feedback=left(p_feedback, 1200), model=left(p_model, 100), lease=null
    where attempt_id=p_attempt_id and question_id=p_question_id and lease=p_lease and source='pending'
      and p_score between 0 and max_score and nullif(btrim(p_feedback),'') is not null;
    if found then perform public.refresh_ai_exam_total(p_attempt_id); end if;
  else
    update public.exam_question_grades set retries=retries+1, lease=null, available_at=now()+interval '1 minute',
      review_reason=case when not coalesce(p_retry,false) or retries>=2 then 'AI chưa chấm được câu này.' end
    where attempt_id=p_attempt_id and question_id=p_question_id and lease=p_lease and source='pending';
  end if;
end $$;

revoke all on function public.exam_grading_signature(uuid), public.exam_grading_issues(uuid),
  public.check_exam_grading_visibility(), public.refresh_ai_exam_total(uuid), public.save_full_exam(jsonb),
  public.submit_exam_attempt(jsonb), public.exam_grading_ready(uuid), public.exam_grading_editor_config(uuid), public.my_ai_exam_result(uuid,uuid),
  public.request_ai_grade_review(uuid,uuid,text), public.list_ai_exam_reviews(),
  public.resolve_ai_exam_review(uuid,uuid,numeric,text), public.claim_ai_exam_grades(int),
  public.complete_ai_exam_grade(uuid,uuid,uuid,numeric,text,text,boolean) from public, anon, authenticated;
grant execute on function public.save_full_exam(jsonb), public.submit_exam_attempt(jsonb),
  public.exam_grading_ready(uuid), public.exam_grading_editor_config(uuid), public.my_ai_exam_result(uuid,uuid),
  public.request_ai_grade_review(uuid,uuid,text), public.list_ai_exam_reviews(),
  public.resolve_ai_exam_review(uuid,uuid,numeric,text) to authenticated;
grant execute on function public.claim_ai_exam_grades(int),
  public.complete_ai_exam_grade(uuid,uuid,uuid,numeric,text,text,boolean) to service_role;
grant execute on function public.check_rest_proxy() to service_role;
