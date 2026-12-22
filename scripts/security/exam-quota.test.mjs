import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAiGradingMigrations, createExamDb, read, uuid } from './exam-db.mjs';

test('042 daily and monthly AI exam quota per tier', async () => {
  const [editor, student, other] = [uuid(1), uuid(2), uuid(3)];
  const { db, sql, rpc, setActor } = await createExamDb({ students: [student, other] });
  let next = 100;
  try {
    await applyAiGradingMigrations(db);
    await db.exec(`create function public.has_access(text) returns boolean language sql stable
      as $$ select coalesce(current_setting('test.plus',true),'')='true' $$`);
    for (let i = 0; i < 2; i++) await db.exec(read('src/app/features/exams/data/042-ai-exam-quota.sql'));

    await setActor('authenticated', editor, true);
    const save = (title, question) => rpc('save_full_exam', [{
      title, hsk_level: 4, visibility: 'public', total_score: 100, passing_score: 60, confirm_grading: true,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100,
        parts: [{ question_type: 'short_answer', title: 'Đặt câu', questions: [{ question_num: 1, score: 10, ...question }] }] }],
    }]).then(rows => rows[0]);
    const aiExam = await save('AI', { content: '日记', ai_grading: true });
    const plainExam = await save('Đáp án', { content: 'Nhập chữ', correct_answer: '天' });

    const submit = (exam = aiExam, token = uuid(next++), extra = {}) =>
      rpc('submit_exam_attempt', [{ exam_id: exam, answers: {}, time_spent_secs: 5, submission_token: token, ...extra }]).then(rows => rows[0]);
    const quota = () => rpc('my_exam_quota', []).then(rows => rows[0]);
    const asOwner = async query => { await db.exec(`reset role; ${query}; set role authenticated`); };
    // Dời các lượt đã nộp về đầu tháng (giờ Việt Nam) hoặc ngay trước đầu tháng / đầu ngày
    const vn = unit => `date_trunc('${unit}', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'`;
    const move = to => asOwner(`update exam_attempts set submitted_at=${to} where student_id='${student}'`);

    await setActor('authenticated', student);
    const first = uuid(next++);
    const attempt = await submit(aiExam, first);
    assert.equal(await submit(aiExam, first), attempt); // gửi lại cùng token không tốn thêm lượt
    await submit();
    let q = await quota();
    assert.deepEqual([q.tier, q.day.used, q.day.limit, q.month.used, q.month.limit], ['free', 2, 2, 2, 10]);
    assert.equal(new Date(q.day.resets_at).getUTCHours(), 17); // 00:00 giờ Việt Nam
    assert.ok(new Date(q.day.resets_at) > new Date());
    assert.equal(new Date(+new Date(q.month.resets_at) + 7 * 3600e3).getUTCDate(), 1);
    await assert.rejects(submit(), /hết hạn mức Mayo AI của hôm nay\. Hạn mức được làm mới vào 00:00 ngày \d\d\/\d\d\/\d{4}/);
    assert.equal(await submit(aiExam, first), attempt);

    // Đồng ý nộp không chấm: lưu bài, không gửi AI, không có tổng điểm, không tính lượt
    await db.exec('reset role');
    const [{ id: aiQuestion }] = await sql(`select q.id from exam_questions q join exam_parts p on p.id=q.part_id
      join exam_sections s on s.id=p.section_id where s.exam_id=$1`, [aiExam]);
    await setActor('authenticated', student);
    const ungraded = await submit(aiExam, uuid(next++), { answers: { [aiQuestion]: '我每天写日记。' }, allow_ungraded: true });
    const [result] = await rpc('my_ai_exam_result', [ungraded, aiExam]);
    assert.equal(result.gradingPending, false);
    assert.ok(!result.isPassed);
    assert.deepEqual([result.questionResults[0].gradingSource, result.questionResults[0].scoreEarned, result.questionResults[0].userAnswer],
      ['skipped', null, '我每天写日记。']);
    assert.equal(result.sectionResults[0].scoreEarned, null);
    assert.equal((await quota()).day.used, 2);
    await assert.rejects(rpc('request_ai_grade_review', [ungraded, aiQuestion, 'Chấm giúp em']), /chưa thể chấm lại/);
    await db.exec('reset role');
    assert.deepEqual(await sql('select score, passing_score from exam_attempts where id=$1', [ungraded]), [{ score: null, passing_score: null }]);
    await setActor('service_role', '');
    assert.deepEqual(await rpc('claim_ai_exam_grades', [8, 'text']), []);
    await setActor('authenticated', student);

    await submit(plainExam); // đề không có AI vẫn nộp được và không tính lượt
    assert.equal((await quota()).day.used, 2);

    // Mayo+ / học viên lớp: 5 lượt mỗi ngày, lượt đã dùng vẫn được tính
    await db.exec("set test.plus='true'");
    for (let i = 0; i < 3; i++) await submit();
    q = await quota();
    assert.deepEqual([q.tier, q.day.used, q.day.limit, q.month.limit], ['plus', 5, 5, 30]);
    await assert.rejects(submit(), /hôm nay/);

    // Trước nửa đêm giờ Việt Nam thì không tính vào hôm nay, trước ngày 1 thì không tính vào tháng này
    await move(`${vn('day')} - interval '1 second'`);
    assert.equal((await quota()).day.used, 0);
    await move(`${vn('month')} - interval '1 second'`);
    assert.equal((await quota()).month.used, 0);

    // Hết lượt tháng: báo mốc của tháng dù ngày cũng hết
    await asOwner(`insert into exam_attempts (student_id, exam_id, grading_snapshot, score, total_score)
      select '${student}', '${aiExam}', '{}', 0, 100 from generate_series(1, 30)`);
    await assert.rejects(submit(), /tháng này\. Hạn mức được làm mới vào 00:00 ngày 01\//);

    await setActor('authenticated', other); // lượt của người khác không ảnh hưởng
    assert.equal((await quota()).month.used, 0);
    await setActor('authenticated', editor, true);
    assert.deepEqual(await rpc('my_exam_quota', []), [null]);
    await setActor('anon', '');
    await assert.rejects(rpc('my_exam_quota', []), /permission denied/);
  } finally {
    await db.close();
  }
});
