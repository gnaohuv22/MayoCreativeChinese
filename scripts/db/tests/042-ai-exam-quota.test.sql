-- Kiểm tra migration 042 trên DB thật — luôn kèm --dry-run:
--   node scripts/db/run-sql.mjs --dry-run src/app/features/exams/data/042-ai-exam-quota.sql scripts/db/tests/042-ai-exam-quota.test.sql
-- Luồng nộp bài và mốc làm mới được kiểm tra đầy đủ trong scripts/security/exam-quota.test.mjs.

do $$
declare
  v_student uuid := (select user_id from public.student_profiles where status = 'active' limit 1);
  v_quota jsonb;
  v_plus boolean;
begin
  if v_student is null then raise exception 'FAIL: cần 1 học viên để thử'; end if;
  assert not has_function_privilege('anon', 'public.my_exam_quota()', 'execute'), 'khách chưa đăng nhập không gọi được';
  assert has_function_privilege('authenticated', 'public.submit_exam_attempt(jsonb)', 'execute'), 'học viên vẫn nộp bài được';
  assert not has_function_privilege('anon', 'public.submit_exam_attempt(jsonb)', 'execute'), 'khách chưa đăng nhập không nộp được';

  perform set_config('request.jwt.claims', json_build_object('sub', v_student, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_quota := public.my_exam_quota();
  v_plus := public.has_access('exams');
  reset role;
  assert (v_quota #>> '{day,limit}')::int = case when v_plus then 5 else 2 end, 'hạn mức ngày';
  assert (v_quota #>> '{month,limit}')::int = case when v_plus then 30 else 10 end, 'hạn mức tháng';
  assert (v_quota #>> '{day,resets_at}')::timestamptz > now(), 'mốc làm mới ở tương lai';

  raise notice '042 OK: %', v_quota;
end;
$$;
