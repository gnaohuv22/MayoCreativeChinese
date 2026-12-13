-- Kiểm tra migration 039 trên DB thật — luôn kèm --dry-run:
--   node scripts/db/run-sql.mjs --dry-run src/app/features/exams/data/039-speaking-grading.sql scripts/db/tests/039-speaking-grading.test.sql
-- Luồng nộp bài, hàng đợi và thời hạn lưu được kiểm tra đầy đủ trong scripts/security/speaking.test.mjs.

do $$
declare
  v_student uuid := (select user_id from public.student_profiles where status = 'active' limit 1);
  v_other uuid := (select user_id from public.student_profiles where status = 'active' offset 1 limit 1);
  v_token text := gen_random_uuid()::text;
  v_question text := gen_random_uuid()::text;
  v_path text;
  v_count integer;
begin
  if v_student is null or v_other is null then raise exception 'FAIL: cần 2 học viên để thử'; end if;

  -- Các xác nhận cách chấm đang có không bị mất hiệu lực
  assert not exists (
    select 1 from public.exam_grading_confirmations c join public.exams e on e.id = c.exam_id
    where cardinality(public.exam_grading_issues(e.id)) > 0 and e.visibility <> 'private'), 'đề đang dùng vẫn hợp lệ';
  assert (select public = false from storage.buckets where id = 'exam-recordings'), 'bucket riêng tư';
  assert not has_function_privilege('authenticated', 'public.claim_ai_exam_grades(int,text)', 'execute'), 'học viên không lấy được hàng đợi';
  assert has_function_privilege('service_role', 'public.expired_exam_recordings(int)', 'execute'), 'worker dọn được file';

  v_path := v_student || '/' || v_token || '/' || v_question || '-0a1b2c3d.mp3';
  perform set_config('request.jwt.claims', json_build_object('sub', v_student, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into storage.objects (bucket_id, name) values ('exam-recordings', v_path);
  begin
    insert into storage.objects (bucket_id, name)
    values ('exam-recordings', v_other || '/' || v_token || '/' || v_question || '-0a1b2c3d.mp3');
    raise exception 'FAIL: ghi được vào thư mục người khác';
  exception when insufficient_privilege then null;
  end;
  select count(*) into v_count from storage.objects where bucket_id = 'exam-recordings' and name = v_path;
  assert v_count = 1, 'đọc được bản ghi của mình';

  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  select count(*) into v_count from storage.objects where bucket_id = 'exam-recordings' and name = v_path;
  assert v_count = 0, 'không đọc được bản ghi của người khác';
  reset role;

  raise notice '039 OK';
end;
$$;
