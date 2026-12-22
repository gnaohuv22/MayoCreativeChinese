-- Kiểm tra migration 041 — luôn kèm --dry-run:
--   node scripts/db/run-sql.mjs --dry-run src/app/features/collections/data/041-collections.sql scripts/db/tests/041-collections.test.sql

create or replace function pg_temp.act_as(p_user uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;

do $$
declare
  v_admin uuid := (select user_id from public.staff_profiles where role_id = 'admin' and status = 'active' limit 1);
  v_ids uuid[];
  v_key text;
  v_level smallint;
begin
  if v_admin is null then raise exception 'FAIL: thiếu quản trị viên để thử'; end if;

  -- Dữ liệu cũ: 4 bộ từ vựng, 2 bộ đề, đều đang hiện; mọi đề vào đúng bộ theo phiên bản
  assert (select array_agg(key::text order by sort_order) from public.vocab_collections) = array['hsk2','hsk3','combined','supplement'], 'đủ 4 bộ từ vựng';
  assert (select array_agg(key::text order by sort_order) from public.exam_collections) = array['hsk2','hsk3'], 'đủ 2 bộ đề';
  assert not exists (select 1 from public.vocab_collections where not is_visible), 'bộ từ vựng đều hiện';
  assert not exists (select 1 from public.exam_collections where not is_visible), 'bộ đề đều hiện';
  assert not exists (select 1 from public.exams
    where collection is distinct from case hsk_version when '2.0' then 'hsk2' else 'hsk3' end), 'đề vào đúng bộ';
  assert not exists (select 1 from public.exams where sort_order <> 0), 'chưa đề nào bị sắp lại';

  perform pg_temp.act_as(v_admin);

  -- Thêm → sửa → đổi thứ tự → xoá bộ trống
  perform public.save_collection('vocab', '{"key":"thu-041","title":"Thử 041","short_label":"Thử","hsk_version":"3.0","levels":[1,2],"grouping":"topic","is_visible":false}', true);
  assert (select grouping = 'topic' and not is_visible from public.vocab_collections where key = 'thu-041'), 'tạo được bộ';
  perform public.reorder_collections('vocab', array['thu-041','hsk2','hsk3','combined','supplement']);
  assert (select key from public.vocab_collections order by sort_order limit 1) = 'thu-041', 'đổi được thứ tự';
  perform public.delete_collection('vocab', 'thu-041');
  assert not exists (select 1 from public.vocab_collections where key = 'thu-041'), 'xoá được bộ trống';

  -- Bộ còn từ thì không xoá được
  if exists (select 1 from public.vocab_cards where collection = 'hsk2') then
    begin
      perform public.delete_collection('vocab', 'hsk2');
      raise exception 'FAIL: xoá được bộ còn từ';
    exception when sqlstate '22023' then null;
    end;
  end if;

  -- Sắp thứ tự đề trong nhóm đông nhất
  select collection, hsk_level into v_key, v_level from public.exams group by 1, 2 order by count(*) desc limit 1;
  if v_key is not null then
    select array_agg(id order by created_at) into v_ids from public.exams where collection = v_key and hsk_level = v_level;
    perform public.reorder_exams(v_ids);
    assert (select array_agg(id order by sort_order) from public.exams where collection = v_key and hsk_level = v_level) = v_ids, 'thứ tự đề được lưu';
  end if;

  raise notice 'OK: 041 collections';
end $$;
