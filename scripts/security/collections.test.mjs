import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAiGradingMigrations, createExamDb, read, uuid } from './exam-db.mjs';

const MIGRATION = 'src/app/features/collections/data/041-collections.sql';

test('041 collections: seeding, visibility, exam placement, ordering and guarded edits', async () => {
  const [staff, student] = [1, 2].map(uuid);
  const { db, sql, rpc, setActor } = await createExamDb({ students: [student] });
  const asStaff = () => setActor('authenticated', staff, true);
  const asStudent = () => setActor('authenticated', student);
  const asOwner = () => db.exec('reset role');
  const exam = (title, extra = {}) => ({
    title, hsk_level: 3, hsk_version: '2.0', visibility: 'public', total_score: 100, passing_score: 60,
    sections: [{ section_type: 'reading', title: 'Đọc', max_score: 100, parts: [{ question_type: 'single_choice', title: 'Chọn',
      questions: [{ question_num: 1, content: 'Câu 1', score: 10, correct_answer: 'A',
        options: [{ label: 'A', content: 'Đúng' }, { label: 'B', content: 'Sai' }] }] }] }],
    ...extra,
  });
  const save = async payload => (await rpc('save_full_exam', [payload]))[0];
  const row = async id => (await sql('select collection, hsk_version, sort_order from exams where id=$1', [id]))[0];
  try {
    // Phần schema 007 / 017 / 019 / 024 mà migration đụng tới
    await db.exec(`
      create table vocab_cards(id bigint generated always as identity primary key, collection varchar(20) not null default 'hsk2',
        hsk_level smallint not null, hanzi text,
        constraint vocab_cards_collection_check check (collection in ('hsk2','hsk3','combined','supplement')));
      create table vocab_level_visibility(collection varchar(20) not null check (collection in ('hsk2','hsk3','combined','supplement')),
        hsk_level smallint, visibility text, updated_at timestamptz default now(), primary key(collection, hsk_level));
      create table class_suggestions(id uuid primary key default gen_random_uuid(), class_id uuid, kind text, exam_id uuid,
        collection varchar(20) check (collection in ('hsk2','hsk3','combined','supplement')), levels smallint[]);
      alter table vocab_cards enable row level security;
      drop policy "Allow public full access on exams" on exams;
      alter table exams enable row level security;
      grant select, insert, update, delete on vocab_cards to authenticated;
      grant select on exams, vocab_cards, vocab_level_visibility to anon, authenticated;
      create policy "exams update" on exams for update using (public.has_permission('content.update'));
      create policy "vocab insert" on vocab_cards for insert with check (public.has_permission('content.create'));
      create table activity_log(action text, entity_type text, n int, summary text, details jsonb);
      create function write_activity(p_action text, p_entity_type text, p_count int, p_summary text, p_details jsonb default '{}')
        returns void language sql security definer as $$ insert into public.activity_log values (p_action,p_entity_type,p_count,p_summary,p_details) $$;
      create function visibility_action(text) returns text language sql as $$ select 'publish' $$;
      create function visibility_label(text) returns text language sql as $$ select $1 $$;
      create function has_access(text) returns boolean language sql as $$ select false $$;
      create function is_student() returns boolean language sql as $$ select false $$;
      create function my_class_suggests_vocab(text, smallint) returns boolean language sql as $$ select false $$;
      insert into vocab_cards(collection, hsk_level, hanzi) values ('hsk2',1,'你'),('hsk3',2,'好'),('combined',7,'吗');
    `);
    await applyAiGradingMigrations(db);
    await db.exec(`insert into exams(title,hsk_level,hsk_version,visibility) values ('Cũ 2.0',3,'2.0','private'),('Cũ 3.0',9,'3.0','private')`);
    const before = await sql('select title, updated_at from exams order by title');
    for (let i = 0; i < 2; i++) await db.exec(`begin; ${read(MIGRATION)} commit;`);

    // Dữ liệu cũ vào đúng bộ, giữ nguyên thời điểm cập nhật
    assert.deepEqual(await sql('select title, updated_at from exams order by title'), before);
    assert.deepEqual((await sql('select title, collection from exams order by title')).map(r => r.collection), ['hsk2', 'hsk3']);
    await db.exec('delete from exams');

    // Bản web cũ không gửi bộ đề; đổi phiên bản thì tự sang bộ tương ứng
    await asStaff();
    const first = await save(exam('Đề 01'));
    assert.deepEqual(await row(first), { collection: 'hsk2', hsk_version: '2.0', sort_order: 0 });
    await save(exam('Đề 01', { id: first, hsk_version: '3.0' }));
    assert.equal((await row(first)).collection, 'hsk3');
    await save(exam('Đề 01', { id: first }));
    assert.equal((await row(first)).collection, 'hsk2');

    // Thêm bộ mới, đưa đề vào; sai chuẩn hoặc sai cấp thì từ chối
    const real = { key: 'de-that', title: 'Đề thi thật 2026', short_label: 'Đề thật', color: 'pink', hsk_version: '2.0', levels: [3, 4], is_visible: true };
    await rpc('save_collection', ['exam', real, true]);
    assert.equal((await sql("select sort_order from exam_collections where key='de-that'"))[0].sort_order, 3);
    const second = await save(exam('Đề thật 01', { collection: 'de-that' }));
    assert.equal((await row(second)).collection, 'de-that');
    await save(exam('Đề thật 01', { id: second }));
    assert.equal((await row(second)).collection, 'de-that', 'lưu từ bản web cũ không làm mất bộ');
    await assert.rejects(save(exam('Sai chuẩn', { collection: 'de-that', hsk_version: '3.0' })), /theo chuẩn HSK 2\.0/);
    await assert.rejects(save(exam('Sai cấp', { collection: 'de-that', hsk_level: 5 })), /không có cấp 5/);

    // Thứ tự đề: sắp rồi thì đề mới xếp cuối
    const third = await save(exam('Đề thật 02', { collection: 'de-that' }));
    assert.equal((await row(third)).sort_order, 0);
    await rpc('reorder_exams', [[third, second]]);
    assert.deepEqual([(await row(third)).sort_order, (await row(second)).sort_order], [1, 2]);
    const fourth = await save(exam('Đề thật 03', { collection: 'de-that' }));
    assert.equal((await row(fourth)).sort_order, 3);
    await assert.rejects(rpc('reorder_exams', [[third, second]]), /vừa thay đổi/);

    // Bộ đã có nội dung: khoá chuẩn, cách chia nhóm, cấp đang dùng; không xoá được
    await assert.rejects(rpc('save_collection', ['exam', { ...real, hsk_version: '3.0' }, false]), /chuẩn HSK/);
    await assert.rejects(rpc('save_collection', ['exam', { ...real, levels: [4] }, false]), /cấp đang có nội dung: 3/);
    await assert.rejects(rpc('delete_collection', ['exam', 'de-that']), /vẫn còn đề thi/);
    await assert.rejects(rpc('delete_collection', ['vocab', 'hsk2']), /vẫn còn từ vựng/);
    const [hsk3] = await sql("select * from vocab_collections where key='hsk3'");
    await assert.rejects(rpc('save_collection', ['vocab', { ...hsk3, grouping: 'topic' }, false]), /cách chia nhóm/);
    await rpc('save_collection', ['vocab', { ...hsk3, title: 'Từ mới' }, false]);
    assert.equal((await sql("select title from vocab_collections where key='hsk3'"))[0].title, 'Từ mới');

    // Bộ từ mới dùng được ngay, trống thì xoá được
    const extra = { key: 'giao-tiep', title: 'Giao tiếp', short_label: 'Giao tiếp', hsk_version: '3.0', levels: [1], grouping: 'topic' };
    await rpc('save_collection', ['vocab', extra, true]);
    await assert.rejects(rpc('save_collection', ['vocab', extra, true]), /duplicate key/);
    await assert.rejects(rpc('save_collection', ['vocab', { ...extra, key: 'manage' }, true]), /check constraint/);
    await sql("insert into vocab_cards(collection,hsk_level,hanzi) values ('giao-tiep',1,'喂')");
    await rpc('set_vocab_visibility', ['giao-tiep', [1], 'public']);
    await assert.rejects(rpc('set_vocab_visibility', ['khong-co', [1], 'public']), /không còn tồn tại/);
    await rpc('reorder_collections', ['vocab', ['giao-tiep', 'hsk3', 'hsk2', 'combined', 'supplement']]);
    assert.equal((await sql('select key from vocab_collections order by sort_order limit 1'))[0].key, 'giao-tiep');
    await assert.rejects(rpc('reorder_collections', ['vocab', ['hsk2']]), /vừa thay đổi/);

    // Học viên: đọc bộ đang hiện, không ghi được gì
    await asStudent();
    assert.equal((await sql('select 1 from vocab_cards')).length, 4);
    assert.equal((await sql('select 1 from exams')).length, 4);
    assert.equal((await rpc('can_view_exam', [second]))[0], true);
    for (const call of [['save_collection', ['exam', real, false]], ['delete_collection', ['exam', 'hsk3']],
      ['reorder_collections', ['exam', ['hsk3', 'hsk2', 'de-that']]], ['reorder_exams', [[third, second, fourth]]]])
      await assert.rejects(rpc(...call), { code: '42501' });
    await assert.rejects(sql("update exam_collections set title='x'"), /permission denied/);
    await assert.rejects(sql("insert into vocab_collections(key,title,short_label,hsk_version,levels) values ('x','x','x','2.0','{1}')"), /permission denied/);

    // Ẩn bộ: học viên không còn đọc được, nhân sự vẫn đọc được
    await asStaff();
    await rpc('save_collection', ['exam', { ...real, is_visible: false }, false]);
    await rpc('save_collection', ['vocab', { ...extra, is_visible: false }, false]);
    assert.equal((await sql('select 1 from exams')).length, 4);
    await asStudent();
    assert.deepEqual(await sql('select title from exams'), [{ title: 'Đề 01' }]);
    assert.equal((await rpc('can_view_exam', [second]))[0], false);
    assert.equal((await rpc('can_view_exam', [first]))[0], true);
    assert.equal((await sql('select 1 from vocab_cards')).length, 3);
    assert.deepEqual((await sql('select key from exam_collections order by key')).map(r => r.key), ['hsk2', 'hsk3']);
    await setActor('anon', '');
    assert.equal((await sql('select 1 from vocab_cards')).length, 3);
    await assert.rejects(rpc('delete_collection', ['exam', 'hsk3']), /permission denied/);

    // Xoá bộ trống kéo theo mức hiển thị của bộ
    await asStaff();
    await asOwner();
    await db.exec("delete from vocab_cards where collection='giao-tiep'");
    await asStaff();
    await rpc('delete_collection', ['vocab', 'giao-tiep']);
    assert.equal((await sql("select 1 from vocab_level_visibility where collection='giao-tiep'")).length, 0);
    await rpc('delete_collection', ['exam', 'hsk3']);
    await assert.rejects(save(exam('Không còn bộ 3.0', { hsk_version: '3.0' })), /Chưa có bộ đề nào/);
  } finally {
    await db.close();
  }
});
