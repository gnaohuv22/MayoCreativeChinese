-- ==============================================================================
-- 041 — BỘ SƯU TẬP TỪ VỰNG VÀ ĐỀ THI
-- ==============================================================================
-- Trước đây 4 bộ từ vựng và 2 nhóm đề (HSK 2.0 / 3.0) viết cứng trong mã nguồn. Từ đây chúng là dữ liệu,
-- sửa ở /admin/collections: thêm, sửa, ẩn/hiện, xoá (chỉ khi trống), đổi thứ tự.
--   vocab_collections — mỗi từ thuộc đúng 1 bộ (vocab_cards.collection)
--   exam_collections  — mỗi đề thuộc đúng 1 bộ (exams.collection), cùng phiên bản HSK với bộ
-- exams.hsk_version vẫn là nguồn cho việc chấm bài; bộ đề chỉ để sắp xếp.
-- Bộ đang ẩn: học viên không đọc được từ / đề bên trong; nhân sự (content.read) vẫn đọc được.
-- Bản web cũ chạy được với schema mới (không gửi collection → chọn bộ theo phiên bản).
-- Chạy được nhiều lần; không ghi đè nội dung bộ đã sửa.

-- ------------------------------------------------------------------------------
-- Bảng
-- ------------------------------------------------------------------------------
create table if not exists public.vocab_collections (
  key            varchar(20) primary key check (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and key not in ('manage', 'hsk')),
  title          text not null check (char_length(btrim(title)) between 1 and 80),
  short_label    text not null check (char_length(btrim(short_label)) between 1 and 30),
  badge          text not null default '' check (char_length(badge) <= 30),
  color          text not null default 'blue' check (color in ('blue', 'purple', 'pink', 'amber', 'emerald', 'sky')),
  subtitle       text not null default '' check (char_length(subtitle) <= 200),
  description    text not null default '' check (char_length(description) <= 500),
  highlight      text not null default '' check (char_length(highlight) <= 60),
  hsk_version    varchar(10) not null check (hsk_version in ('2.0', '3.0')),
  level_prefix   text not null default 'HSK' check (char_length(btrim(level_prefix)) between 1 and 20),
  levels         smallint[] not null check (cardinality(levels) > 0 and levels <@ array[1,2,3,4,5,6,7,8,9]::smallint[]),
  -- Gộp cấp 7, 8, 9 thành một mục "7-9"
  merge_advanced boolean not null default false,
  -- Cấp sau chứa trọn từ của cấp trước → tổng số từ = cấp cao nhất, tiến độ dùng chung giữa các cấp
  cumulative     boolean not null default false,
  grouping       text check (grouping in ('lesson', 'topic')),
  is_visible     boolean not null default true,
  sort_order     integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint vocab_collections_levels_version check (hsk_version = '3.0' or levels <@ array[1,2,3,4,5,6]::smallint[]),
  constraint vocab_collections_merge check (not merge_advanced or levels @> array[7,8,9]::smallint[])
);

create table if not exists public.exam_collections (
  key         varchar(20) primary key check (key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title       text not null check (char_length(btrim(title)) between 1 and 80),
  short_label text not null check (char_length(btrim(short_label)) between 1 and 30),
  badge       text not null default '' check (char_length(badge) <= 30),
  color       text not null default 'blue' check (color in ('blue', 'purple', 'pink', 'amber', 'emerald', 'sky')),
  subtitle    text not null default '' check (char_length(subtitle) <= 200),
  hsk_version varchar(10) not null check (hsk_version in ('2.0', '3.0')),
  levels      smallint[] not null check (cardinality(levels) > 0 and levels <@ array[1,2,3,4,5,6,7,8,9]::smallint[]),
  is_visible  boolean not null default true,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint exam_collections_levels_version check (hsk_version = '3.0' or levels <@ array[1,2,3,4,5,6]::smallint[])
);

insert into public.vocab_collections
  (key, title, short_label, badge, color, subtitle, description, highlight, hsk_version, level_prefix, levels, merge_advanced, cumulative, grouping, sort_order)
values
  ('hsk2', 'Từ Vựng HSK 2.0', 'HSK 2.0', 'HSK 2.0', 'blue',
   'Theo tiêu chuẩn đánh giá năng lực 6 cấp cũ (HSK 1 - HSK 6)',
   'Hệ thống từ vựng 6 cấp độ (HSK 1 đến HSK 6) theo tiêu chuẩn đánh giá năng lực 6 cấp cũ. Phù hợp cho ôn luyện thi HSK format cũ.',
   '', '2.0', 'HSK', '{1,2,3,4,5,6}', false, true, null, 1),
  ('hsk3', 'Từ Vựng HSK 3.0', 'HSK 3.0', 'NEW HSK', 'purple',
   'Chuẩn 9 cấp độ theo bài học của giáo trình NEW HSK 3.0',
   'Chuẩn 9 cấp độ mới phân chia theo bài học của giáo trình NEW HSK 3.0, giúp tiếp thu từ vựng theo ngữ cảnh thực tế.',
   'Chia theo bài học & giáo trình', '3.0', 'NEW HSK', '{1,2,3,4,5,6,7,8,9}', false, false, 'lesson', 2),
  ('combined', 'Từ Vựng HSK 1 - 9', 'HSK 1-9', 'Toàn diện', 'pink',
   'Từ sơ cấp 1 đến cao cấp 9 theo Tiêu chuẩn phân cấp trình độ giáo dục Trung văn quốc tế',
   'Kho từ vựng HSK tổng hợp đầy đủ từ cấp độ sơ cấp 1 đến cao cấp 9 theo Tiêu chuẩn phân cấp trình độ giáo dục Trung văn quốc tế.',
   '', '3.0', 'HSK', '{1,2,3,4,5,6,7,8,9}', true, false, null, 3),
  ('supplement', 'Từ Vựng Bổ Sung HSK 2.0 → 3.0', 'Bổ sung 2.0 → 3.0', 'Nâng cấp', 'amber',
   'Từ vựng cần học thêm khi chuyển từ HSK 2.0 lên HSK 3.0, chia theo chủ đề',
   'Tập hợp từ vựng mới cần học thêm khi nâng cấp từ chuẩn HSK 2.0 lên chuẩn HSK 3.0 cho các cấp độ 3 đến 6, chia theo chủ đề.',
   'Chia theo chủ đề • HSK 3, 4, 5, 6', '3.0', 'HSK', '{3,4,5,6}', false, false, 'topic', 4)
on conflict (key) do nothing;

insert into public.exam_collections (key, title, short_label, badge, color, subtitle, hsk_version, levels, sort_order) values
  ('hsk2', 'Thi Thử HSK 2.0', 'HSK 2.0', 'Tiêu chuẩn', 'blue', 'Hệ thống 6 cấp độ truyền thống: HSK 1 → HSK 6', '2.0', '{1,2,3,4,5,6}', 1),
  ('hsk3', 'Thi Thử HSK 3.0', 'HSK 3.0', 'Mới nhất', 'purple', 'Chuẩn 9 cấp độ mới: NEW HSK 1 → NEW HSK 9', '3.0', '{1,2,3,4,5,6,7,8,9}', 2)
on conflict (key) do nothing;

alter table public.vocab_collections enable row level security;
alter table public.exam_collections enable row level security;
drop policy if exists "vocab_collections read" on public.vocab_collections;
create policy "vocab_collections read" on public.vocab_collections for select
  using (is_visible or (select public.has_permission('content.read')));
drop policy if exists "exam_collections read" on public.exam_collections;
create policy "exam_collections read" on public.exam_collections for select
  using (is_visible or (select public.has_permission('content.read')));
-- Ghi chỉ qua RPC bên dưới
revoke all on public.vocab_collections, public.exam_collections from anon, authenticated;
grant select on public.vocab_collections, public.exam_collections to anon, authenticated;

-- ------------------------------------------------------------------------------
-- Từ vựng: bộ lấy từ bảng thay cho danh sách viết cứng
-- ------------------------------------------------------------------------------
alter table public.vocab_cards drop constraint if exists vocab_cards_collection_check;
alter table public.vocab_level_visibility drop constraint if exists vocab_level_visibility_collection_check;
alter table public.class_suggestions drop constraint if exists class_suggestions_collection_check;
alter table public.vocab_cards drop constraint if exists vocab_cards_collection_fkey;
alter table public.vocab_cards add constraint vocab_cards_collection_fkey
  foreign key (collection) references public.vocab_collections(key);
alter table public.vocab_level_visibility drop constraint if exists vocab_level_visibility_collection_fkey;
alter table public.vocab_level_visibility add constraint vocab_level_visibility_collection_fkey
  foreign key (collection) references public.vocab_collections(key) on delete cascade;
alter table public.class_suggestions drop constraint if exists class_suggestions_collection_fkey;
alter table public.class_suggestions add constraint class_suggestions_collection_fkey
  foreign key (collection) references public.vocab_collections(key) on delete cascade;

-- Như 024, thêm điều kiện bộ đang hiện
drop policy if exists "vocab_cards read" on public.vocab_cards;
create policy "vocab_cards read" on public.vocab_cards for select
  using (
    (select public.has_permission('content.read'))
    or (
      collection in (select c.key from public.vocab_collections c where c.is_visible)
      and not exists (
        select 1 from public.vocab_level_visibility v
        where v.collection = vocab_cards.collection
          and v.hsk_level = vocab_cards.hsk_level
          and v.visibility <> 'public'
          and not (v.visibility = 'members' and (select public.is_learner()))
          and not (v.visibility = 'paid' and (select public.has_access('flashcards')))
          and not (v.visibility = 'students' and (select public.is_student()))
          and not (v.visibility = 'staff' and public.my_class_suggests_vocab(v.collection, v.hsk_level))
      )
    )
  );

-- Như 024, tên bộ trong nhật ký lấy từ bảng
create or replace function public.set_vocab_visibility(p_collection text, p_levels smallint[], p_visibility text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_label text := (select short_label from vocab_collections where key = p_collection);
  v_levels text := case when cardinality(p_levels) > 1
    then format('%s-%s', (select min(l) from unnest(p_levels) l), (select max(l) from unnest(p_levels) l))
    else p_levels[1]::text end;
begin
  if not public.has_permission('content.update') then
    raise exception 'Bạn không có quyền đổi trạng thái hiển thị' using errcode = '42501';
  end if;
  if v_label is null then
    raise exception 'Bộ từ vựng không còn tồn tại' using errcode = '22023';
  end if;
  if p_visibility not in ('private', 'staff', 'students', 'paid', 'members', 'public') then
    raise exception 'Mức hiển thị không hợp lệ: %', p_visibility using errcode = '22023';
  end if;
  if coalesce(cardinality(p_levels), 0) = 0 then
    return;
  end if;

  insert into vocab_level_visibility (collection, hsk_level, visibility, updated_at)
  select p_collection, l, p_visibility, now() from unnest(p_levels) l
  on conflict (collection, hsk_level) do update set visibility = excluded.visibility, updated_at = excluded.updated_at;

  perform write_activity(visibility_action(p_visibility), 'vocab', 1,
    format('Đổi từ vựng %s cấp %s sang %s', v_label, v_levels, visibility_label(p_visibility)),
    jsonb_build_object('collection', p_collection, 'levels', to_jsonb(p_levels), 'visibility', p_visibility));
end;
$$;

-- ------------------------------------------------------------------------------
-- Đề thi: cột bộ đề + thứ tự trong bộ
-- ------------------------------------------------------------------------------
alter table public.exams add column if not exists collection varchar(20) references public.exam_collections(key);
-- 0 = chưa sắp (đề mới nhất lên trước, như cũ); 1..n = thứ tự đã sắp trong cùng bộ + cấp
alter table public.exams add column if not exists sort_order integer not null default 0;

-- Gán bộ cho đề có sẵn: không đổi updated_at, không ghi nhật ký
do $$
begin
  if exists (select 1 from public.exams where collection is null) then
    alter table public.exams disable trigger user;
    update public.exams set collection = case when hsk_version = '3.0' then 'hsk3' else 'hsk2' end where collection is null;
    alter table public.exams enable trigger user;
  end if;
end $$;
alter table public.exams alter column collection set not null;
create index if not exists idx_exams_collection on public.exams (collection, hsk_level, sort_order);

create or replace function public.sync_exam_collection()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_col public.exam_collections%rowtype;
  v_last integer;
begin
  -- Chỉ đổi phiên bản (bản web cũ) → chuyển sang bộ của phiên bản mới
  if tg_op = 'UPDATE' and new.collection is not distinct from old.collection
     and new.hsk_version is distinct from old.hsk_version then
    new.collection := null;
  end if;
  if new.collection is null then
    select c.key into new.collection from public.exam_collections c
    where c.hsk_version = new.hsk_version
    order by (new.hsk_level = any(c.levels)) desc, c.is_visible desc, c.sort_order, c.key limit 1;
    if new.collection is null then
      raise exception 'Chưa có bộ đề nào theo chuẩn HSK %', new.hsk_version using errcode = '22023';
    end if;
  end if;

  if tg_op = 'UPDATE' and new.collection is not distinct from old.collection
     and new.hsk_level is not distinct from old.hsk_level then
    return new;
  end if;

  -- Khoá dòng bộ đề để không lệch với lần sửa cấp / chuẩn của bộ đang chạy song song
  select * into v_col from public.exam_collections c where c.key = new.collection for share;
  if not found then
    raise exception 'Bộ đề không còn tồn tại' using errcode = '22023';
  end if;
  if v_col.hsk_version <> new.hsk_version then
    raise exception 'Bộ “%” theo chuẩn HSK %, đề này là HSK %', v_col.short_label, v_col.hsk_version, new.hsk_version
      using errcode = '22023';
  end if;
  if not new.hsk_level = any(v_col.levels) then
    raise exception 'Bộ “%” không có cấp %', v_col.short_label, new.hsk_level using errcode = '22023';
  end if;

  -- Vào nhóm đã sắp thứ tự → xếp cuối; nhóm chưa sắp → giữ 0
  select coalesce(max(e.sort_order), 0) into v_last from public.exams e
  where e.collection = new.collection and e.hsk_level = new.hsk_level and e.id <> new.id;
  new.sort_order := case when v_last > 0 then v_last + 1 else 0 end;
  return new;
end $$;
revoke all on function public.sync_exam_collection() from public, anon, authenticated;
drop trigger if exists trg_exams_collection on public.exams;
create trigger trg_exams_collection before insert or update of collection, hsk_version, hsk_level on public.exams
  for each row execute function public.sync_exam_collection();

-- Như 024, thêm điều kiện bộ đang hiện
create or replace function public.can_view_exam(p_exam_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.exams e
    where e.id = p_exam_id
      and (
        public.has_permission('content.read')
        or (auth.uid() is not null
            and exists (select 1 from public.exam_collections c where c.key = e.collection and c.is_visible)
            and (
              e.visibility = 'public'
              or (e.visibility = 'members' and public.is_learner())
              or (e.visibility = 'paid' and public.has_access('exams'))
              or (e.visibility = 'students' and public.is_student())
              or (e.visibility = 'staff' and exists (
                    select 1 from public.class_suggestions cs
                    where cs.kind = 'exam' and cs.exam_id = e.id and cs.class_id = public.my_class_id()))))
      )
  )
$$;

drop policy if exists "exams read" on public.exams;
create policy "exams read" on public.exams for select
  using (
    (select public.has_permission('content.read'))
    or (visibility in ('staff', 'students', 'paid', 'members', 'public')
        and collection in (select c.key from public.exam_collections c where c.is_visible))
  );

-- Như 039, thêm bước ghi bộ đề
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

  -- Bộ đề (041). Bản web cũ không gửi → trigger sync_exam_collection tự chọn theo phiên bản.
  if nullif(p_exam ->> 'collection', '') is not null then
    update public.exams set collection = p_exam ->> 'collection'
    where id = v_id and collection is distinct from p_exam ->> 'collection';
  end if;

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
-- Quản lý bộ (p_kind: 'vocab' | 'exam')
-- ------------------------------------------------------------------------------
-- p_create = true: thêm bộ mới ở cuối danh sách; false: sửa bộ có sẵn.
create or replace function public.save_collection(p_kind text, p_data jsonb, p_create boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_key text := p_data ->> 'key';
  v_title text := btrim(coalesce(p_data ->> 'title', ''));
  v_short text := btrim(coalesce(p_data ->> 'short_label', ''));
  v_version text := p_data ->> 'hsk_version';
  v_grouping text := nullif(p_data ->> 'grouping', '');
  v_levels smallint[];
  v_used smallint[];
  v_old_version text;
  v_old_grouping text;
begin
  if not public.has_permission(case when p_create then 'content.create' else 'content.update' end) then
    raise exception 'Bạn không có quyền lưu bộ sưu tập' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('vocab', 'exam') then
    raise exception 'Loại bộ sưu tập không hợp lệ' using errcode = '22023';
  end if;
  if v_title = '' or v_short = '' then
    raise exception 'Nhập tên và tên ngắn của bộ' using errcode = '22023';
  end if;
  select array_agg(distinct l::smallint order by l::smallint) into v_levels
  from jsonb_array_elements_text(coalesce(p_data -> 'levels', '[]')) l;
  if v_levels is null then
    raise exception 'Chọn ít nhất một cấp' using errcode = '22023';
  end if;

  if not p_create then
    if p_kind = 'vocab' then
      select hsk_version, grouping into v_old_version, v_old_grouping
      from public.vocab_collections where key = v_key for update;
      if not found then raise exception 'Bộ này không còn tồn tại' using errcode = '22023'; end if;
      select array_agg(distinct hsk_level) into v_used from public.vocab_cards where collection = v_key;
    else
      select hsk_version into v_old_version from public.exam_collections where key = v_key for update;
      if not found then raise exception 'Bộ này không còn tồn tại' using errcode = '22023'; end if;
      select array_agg(distinct hsk_level) into v_used from public.exams where collection = v_key;
    end if;
    if v_used is not null then
      if v_version is distinct from v_old_version then
        raise exception 'Bộ đã có nội dung nên không đổi được chuẩn HSK' using errcode = '22023';
      end if;
      if p_kind = 'vocab' and v_grouping is distinct from v_old_grouping then
        raise exception 'Bộ đã có từ nên không đổi được cách chia nhóm' using errcode = '22023';
      end if;
      if not v_used <@ v_levels then
        raise exception 'Không bỏ được cấp đang có nội dung: %',
          (select string_agg(l::text, ', ' order by l) from unnest(v_used) l where l <> all(v_levels)) using errcode = '22023';
      end if;
    end if;
  end if;

  if p_kind = 'vocab' then
    if p_create then
      insert into public.vocab_collections (key, title, short_label, hsk_version, levels, sort_order)
      values (v_key, v_title, v_short, v_version, v_levels, (select coalesce(max(sort_order), 0) + 1 from public.vocab_collections));
    end if;
    update public.vocab_collections set
      title = v_title, short_label = v_short, hsk_version = v_version, levels = v_levels, grouping = v_grouping,
      badge = btrim(coalesce(p_data ->> 'badge', '')), color = coalesce(p_data ->> 'color', 'blue'),
      subtitle = btrim(coalesce(p_data ->> 'subtitle', '')), description = btrim(coalesce(p_data ->> 'description', '')),
      highlight = btrim(coalesce(p_data ->> 'highlight', '')),
      level_prefix = coalesce(nullif(btrim(p_data ->> 'level_prefix'), ''), 'HSK'),
      merge_advanced = coalesce((p_data ->> 'merge_advanced')::boolean, false),
      cumulative = coalesce((p_data ->> 'cumulative')::boolean, false),
      is_visible = coalesce((p_data ->> 'is_visible')::boolean, true), updated_at = now()
    where key = v_key;
  else
    if p_create then
      insert into public.exam_collections (key, title, short_label, hsk_version, levels, sort_order)
      values (v_key, v_title, v_short, v_version, v_levels, (select coalesce(max(sort_order), 0) + 1 from public.exam_collections));
    end if;
    update public.exam_collections set
      title = v_title, short_label = v_short, hsk_version = v_version, levels = v_levels,
      badge = btrim(coalesce(p_data ->> 'badge', '')), color = coalesce(p_data ->> 'color', 'blue'),
      subtitle = btrim(coalesce(p_data ->> 'subtitle', '')),
      is_visible = coalesce((p_data ->> 'is_visible')::boolean, true), updated_at = now()
    where key = v_key;
  end if;

  perform public.write_activity(case when p_create then 'create' else 'update' end, 'collection', 1,
    format('%s bộ %s “%s”', case when p_create then 'Tạo' else 'Cập nhật' end,
      case p_kind when 'vocab' then 'từ vựng' else 'đề thi' end, v_title),
    jsonb_build_object('kind', p_kind, 'key', v_key));
end $$;

create or replace function public.delete_collection(p_kind text, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_title text;
begin
  if not public.has_permission('content.delete') then
    raise exception 'Bạn không có quyền xoá bộ sưu tập' using errcode = '42501';
  end if;
  if p_kind = 'vocab' then
    if exists (select 1 from public.vocab_cards where collection = p_key) then
      raise exception 'Bộ vẫn còn từ vựng. Chuyển hoặc xoá hết từ trước khi xoá bộ.' using errcode = '22023';
    end if;
    delete from public.vocab_collections where key = p_key returning title into v_title;
  elsif p_kind = 'exam' then
    if exists (select 1 from public.exams where collection = p_key) then
      raise exception 'Bộ vẫn còn đề thi. Chuyển hoặc xoá hết đề trước khi xoá bộ.' using errcode = '22023';
    end if;
    delete from public.exam_collections where key = p_key returning title into v_title;
  end if;
  if v_title is null then
    raise exception 'Bộ này không còn tồn tại' using errcode = '22023';
  end if;
  perform public.write_activity('delete', 'collection', 1,
    format('Xoá bộ %s “%s”', case p_kind when 'vocab' then 'từ vựng' else 'đề thi' end, v_title),
    jsonb_build_object('kind', p_kind, 'key', p_key));
end $$;

-- p_keys: mọi bộ theo thứ tự mới
create or replace function public.reorder_collections(p_kind text, p_keys text[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_current text[];
begin
  if not public.has_permission('content.update') then
    raise exception 'Bạn không có quyền đổi thứ tự' using errcode = '42501';
  end if;
  if p_kind = 'vocab' then
    select array_agg(key::text order by key) into v_current from public.vocab_collections;
  elsif p_kind = 'exam' then
    select array_agg(key::text order by key) into v_current from public.exam_collections;
  end if;
  if v_current is distinct from (select array_agg(k order by k) from unnest(p_keys) k) then
    raise exception 'Danh sách bộ vừa thay đổi. Tải lại trang rồi thử lại.' using errcode = '22023';
  end if;
  if p_kind = 'vocab' then
    update public.vocab_collections c set sort_order = x.ord
    from unnest(p_keys) with ordinality x(key, ord) where c.key = x.key and c.sort_order <> x.ord;
  else
    update public.exam_collections c set sort_order = x.ord
    from unnest(p_keys) with ordinality x(key, ord) where c.key = x.key and c.sort_order <> x.ord;
  end if;
  perform public.write_activity('update', 'collection', cardinality(p_keys),
    format('Đổi thứ tự bộ %s', case p_kind when 'vocab' then 'từ vựng' else 'đề thi' end), jsonb_build_object('kind', p_kind));
end $$;

-- p_ids: mọi đề của một bộ + cấp theo thứ tự mới
create or replace function public.reorder_exams(p_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_collection text;
  v_level smallint;
begin
  if not public.has_permission('content.update') then
    raise exception 'Bạn không có quyền đổi thứ tự đề' using errcode = '42501';
  end if;
  select collection, hsk_level into v_collection, v_level from public.exams where id = p_ids[1];
  if (select array_agg(id order by id) from public.exams where collection = v_collection and hsk_level = v_level)
     is distinct from (select array_agg(i order by i) from unnest(p_ids) i) then
    raise exception 'Danh sách đề vừa thay đổi. Tải lại trang rồi thử lại.' using errcode = '22023';
  end if;
  update public.exams e set sort_order = x.ord
  from unnest(p_ids) with ordinality x(id, ord) where e.id = x.id and e.sort_order <> x.ord;
end $$;

revoke all on function public.save_collection(text, jsonb, boolean), public.delete_collection(text, text),
  public.reorder_collections(text, text[]), public.reorder_exams(uuid[]) from public, anon;
grant execute on function public.save_collection(text, jsonb, boolean), public.delete_collection(text, text),
  public.reorder_collections(text, text[]), public.reorder_exams(uuid[]) to authenticated;
