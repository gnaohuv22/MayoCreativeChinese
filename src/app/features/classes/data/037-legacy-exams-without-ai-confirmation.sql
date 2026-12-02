-- Compatibility patch while the AI grading editor is not deployed yet.
--
-- Non-AI exams keep the existing objective-grading flow and do not require
-- the new grading confirmation. Any exam with at least one AI-enabled
-- question remains protected by migration 036.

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
  -- Keep the original permission and atomic tree replacement path.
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
  set ai_grading = coalesce((j.q -> 'ai_grading') = 'true'::jsonb, false),
      ai_rubric = case when (j.q -> 'ai_grading') = 'true'::jsonb
                       then nullif(left(btrim(j.q ->> 'ai_rubric'), 3000), '') end
  from public.exam_parts p
  join public.exam_sections s on p.section_id = s.id
  join lateral jsonb_array_elements(coalesce(p_exam -> 'sections', '[]')) with ordinality js(sec, ord)
    on js.ord = s.sort_order
  join lateral jsonb_array_elements(coalesce(js.sec -> 'parts', '[]')) with ordinality jp(part, ord)
    on jp.ord = p.sort_order
  cross join lateral jsonb_array_elements(coalesce(jp.part -> 'questions', '[]')) with ordinality j(q, ord)
  where s.exam_id = v_id and q.part_id = p.id and q.sort_order = j.ord;

  select visibility into v_visibility from public.exams where id = v_id;
  v_signature := public.exam_grading_signature(v_id);
  v_invalid := public.exam_grading_issues(v_id);
  select count(*) into v_count
  from public.exam_questions q
  join public.exam_parts p on p.id = q.part_id
  join public.exam_sections s on s.id = p.section_id
  where s.exam_id = v_id;
  select exists (
    select 1
    from public.exam_questions q
    join public.exam_parts p on p.id = q.part_id
    join public.exam_sections s on s.id = p.section_id
    where s.exam_id = v_id and q.ai_grading
  ) into v_has_ai;

  -- Preserve the existing content checks. Only the confirmation requirement
  -- is relaxed for exams that have no AI-enabled question.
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

create or replace function public.check_exam_grading_visibility()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Legacy objective exams may be published before the new editor is live.
  -- Exams containing AI questions still require a current confirmation.
  if exists (
    select 1
    from public.exams e
    where e.id = new.id
      and e.visibility <> 'private'
      and exists (
        select 1
        from public.exam_sections s
        join public.exam_parts p on p.section_id = s.id
        join public.exam_questions q on q.part_id = p.id
        where s.exam_id = e.id and q.ai_grading
      )
  )
  and not exists (
    select 1
    from public.exam_grading_confirmations c
    where c.exam_id = new.id
      and c.signature = public.exam_grading_signature(new.id)
  ) then
    raise exception 'Mở trình sửa đề và xác nhận cách chấm trước khi áp dụng' using errcode = '22023';
  end if;
  return null;
end $$;

create or replace function public.exam_grading_ready(p_exam_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.can_view_exam(p_exam_id) and (
    not exists (
      select 1
      from public.exam_sections s
      join public.exam_parts p on p.section_id = s.id
      join public.exam_questions q on q.part_id = p.id
      where s.exam_id = p_exam_id and q.ai_grading
    )
    or exists (
      select 1
      from public.exam_grading_confirmations c
      where c.exam_id = p_exam_id
        and c.signature = public.exam_grading_signature(p_exam_id)
    )
  )
$$;

create or replace function public.exam_grading_editor_config(p_exam_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.has_permission('content.read') or public.has_permission('content.update')) then
    raise exception 'Exam editor access denied' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'confirmed',
      not exists (
        select 1
        from public.exam_sections s
        join public.exam_parts p on p.section_id = s.id
        join public.exam_questions q on q.part_id = p.id
        where s.exam_id = p_exam_id and q.ai_grading
      )
      or exists (
        select 1
        from public.exam_grading_confirmations c
        where c.exam_id = p_exam_id
          and c.signature = public.exam_grading_signature(p_exam_id)
      ),
    'rubrics', coalesce((select jsonb_object_agg(q.id, q.ai_rubric)
      from public.exam_sections s
      join public.exam_parts p on p.section_id = s.id
      join public.exam_questions q on q.part_id = p.id
      where s.exam_id = p_exam_id and q.ai_rubric is not null), '{}')
  );
end $$;

revoke all on function public.save_full_exam(jsonb), public.check_exam_grading_visibility(),
  public.exam_grading_ready(uuid), public.exam_grading_editor_config(uuid)
  from public, anon, authenticated;
grant execute on function public.save_full_exam(jsonb), public.exam_grading_ready(uuid),
  public.exam_grading_editor_config(uuid) to authenticated;
