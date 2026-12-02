-- 038: Allow writing questions (short_answer / essay) without AI grading.
-- - short_answer may leave correct_answer blank (any non-empty learner answer is accepted
--   temporarily until AI grading is enabled; non-empty keys still match strictly).
-- - essay may leave correct_answer blank or store a reference answer/paragraph without
--   blocking save, and any non-empty learner answer is accepted temporarily when AI is off.

create or replace function public.exam_answer_matches(p_user text, p_correct text, p_type text, p_content text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  u text := lower(trim(public.exam_grading_whitespace(p_user)));
  c text := lower(trim(public.exam_grading_whitespace(p_correct)));
  alt text;
begin
  if u = '' then return false; end if;
  if p_type = 'essay' then return true; end if;
  if p_type = 'short_answer' and c = '' then return true; end if;
  if p_type = 'ordering' then
    u := public.exam_ordering_key(p_user, p_content);
    if u = '' then return false; end if;
    for alt in select regexp_split_to_table(coalesce(p_correct, ''), '/|\||hoặc', 'i') loop
      if u = public.exam_ordering_key(alt, p_content) then return true; end if;
    end loop;
    return false;
  end if;
  if p_type = 'true_false' then
    if c = any(array['true','t','1','đúng','dung','对','dui']) then return u = any(array['true','t','1','đúng','dung','对','dui']); end if;
    if c = any(array['false','f','0','sai','错','cuo']) then return u = any(array['false','f','0','sai','错','cuo']); end if;
  end if;
  u := replace(u, ' ', '');
  for alt in select regexp_split_to_table(c, '[/|,]|hoặc') loop
    if u = replace(trim(alt), ' ', '') then return true; end if;
  end loop;
  return u = replace(c, ' ', '');
end $$;

create or replace function public.exam_grading_issues(p_exam_id uuid)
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
      s.section_type = 'speaking'
      or case p.question_type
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

revoke all on function public.exam_answer_matches(text,text,text,text) from public, anon, authenticated;
revoke all on function public.exam_grading_issues(uuid) from public, anon, authenticated;
