-- Kiểm tra migration 040 — luôn kèm --dry-run:
--   node scripts/db/run-sql.mjs --dry-run src/app/features/classes/data/040-class-attempt-detail.sql scripts/db/tests/040-class-attempt-detail.test.sql

create or replace function pg_temp.act_as(p_user uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

do $$
declare
  v_admin uuid := (select user_id from public.staff_profiles where role_id = 'admin' and status = 'active' limit 1);
  r record;
  v jsonb;
  v_ai int := 0;
  v_plain int := 0;
  v_changed int := 0;
begin
  if v_admin is null then raise exception 'FAIL: thiếu quản trị viên để thử'; end if;

  -- Quản trị đọc được mọi bài đã nộp, tổng điểm giữ nguyên như lúc nộp
  for r in select id, student_id, score, question_count, grading_snapshot is not null as ai from public.exam_attempts loop
    perform pg_temp.act_as(v_admin);
    v := public.class_attempt_detail(r.id);
    assert v is not null, 'quản trị phải đọc được bài';
    assert (v ->> 'totalScoreEarned')::numeric is not distinct from r.score, 'tổng điểm giữ nguyên';
    assert jsonb_typeof(v -> 'questionResults') = 'array', 'có danh sách câu hỏi';
    if not (v ->> 'examChanged')::boolean then
      assert jsonb_array_length(v -> 'questionResults') = r.question_count, 'đủ số câu';
    end if;
    if r.ai then v_ai := v_ai + 1; else v_plain := v_plain + 1; end if;
    if (v ->> 'examChanged')::boolean then v_changed := v_changed + 1; end if;

    -- Học viên không dùng được hàm của nhân sự, kể cả với bài của mình
    perform pg_temp.act_as(r.student_id);
    assert public.class_attempt_detail(r.id) is null, 'học viên không đọc được';
  end loop;

  raise notice '040 OK: % bài có AI chấm, % bài thường, % bài có đề đã sửa', v_ai, v_plain, v_changed;
end;
$$;
