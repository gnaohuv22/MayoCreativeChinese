import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAiGradingMigrations, createExamDb, read, uuid } from './exam-db.mjs';

test('040 staff read full submissions of their own classes only', async () => {
  const [admin, teacher, outsider, student, guest] = [1, 2, 3, 4, 5].map(uuid);
  const [classA, classB] = [uuid(10), uuid(11)];
  const { db, sql, rpc, setActor } = await createExamDb({ students: [student, guest] });
  const detail = id => rpc('class_attempt_detail', [id]).then(rows => rows[0]);
  // permissions: '' = không có quyền, 'class.manage' = giáo viên, 'all' = quản trị
  const actAs = async (id, permissions) => {
    await setActor('authenticated', id);
    await db.exec(`set test.permissions='${permissions}'`);
  };
  try {
    const classes = read('src/app/features/classes/data/019-classes-students.sql');
    await db.exec(`alter table student_profiles add column full_name text;
      update student_profiles set full_name='Học viên A' where user_id='${student}';
      insert into classes values ('${classA}'), ('${classB}');
      update student_profiles set class_id='${classA}' where user_id='${student}';
      create table class_staff(class_id uuid, user_id uuid);
      insert into class_staff values ('${classA}','${teacher}'), ('${classB}','${outsider}');`);
    await db.exec(classes.slice(classes.indexOf('create or replace function public.can_manage_class('),
      classes.indexOf('create or replace function public.can_manage_student(')));
    await applyAiGradingMigrations(db);
    await db.exec(read('src/app/features/classes/data/040-class-attempt-detail.sql'));

    await setActor('authenticated', admin, true);
    const objective = {
      title: 'Đề thường', hsk_level: 3, hsk_version: '2.0', visibility: 'public', total_score: 100, passing_score: 60,
      sections: [{ section_type: 'reading', title: 'Đọc', max_score: 100, parts: [{ question_type: 'single_choice', title: 'Chọn', questions: [
        { question_num: 1, content: 'Câu 1', score: 10, correct_answer: 'A', explanation: 'Vì A',
          options: [{ label: 'A', content: 'Đúng' }, { label: 'B', content: 'Sai' }] },
        { question_num: 2, content: 'Câu 2', score: 10, correct_answer: 'B',
          options: [{ label: 'A', content: 'Sai' }, { label: 'B', content: 'Đúng' }] },
      ] }] }],
    };
    const [objectiveId] = await rpc('save_full_exam', [objective]);
    const [mixedId] = await rpc('save_full_exam', [{
      title: 'Đề viết', hsk_level: 3, hsk_version: '2.0', visibility: 'public', total_score: 100, passing_score: 60, confirm_grading: true,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100, parts: [{ question_type: 'essay', title: 'Đoạn văn',
        questions: [{ question_num: 1, content: '请介绍一下你的家人。', score: 30, ai_grading: true, ai_rubric: 'Tiêu chí riêng' }] }] }],
    }]);
    await db.exec('reset role');
    const idsOf = exam => sql(`select q.id from exam_questions q join exam_parts p on p.id=q.part_id
      join exam_sections s on s.id=p.section_id where s.exam_id=$1 order by q.question_num`, [exam]).then(rows => rows.map(r => r.id));
    const [q1, q2] = await idsOf(objectiveId);
    const [essay] = await idsOf(mixedId);

    await setActor('authenticated', student);
    const [plain] = await rpc('submit_exam_attempt', [{ exam_id: objectiveId, answers: { [q1]: 'A', [q2]: 'A' }, time_spent_secs: 60 }]);
    const [mixed] = await rpc('submit_exam_attempt', [{ exam_id: mixedId, answers: { [essay]: '我爱我的家人。' }, submission_token: uuid(50) }]);
    await setActor('authenticated', guest);
    const [guestAttempt] = await rpc('submit_exam_attempt', [{ exam_id: objectiveId, answers: { [q1]: 'A' }, time_spent_secs: 5 }]);
    await db.exec('reset role');
    await sql("update exam_question_grades set source='ai', score=20.1, feedback='Bài viết đúng.' where attempt_id=$1", [mixed]);
    // has_permission thật đọc từ DB; ở đây mô phỏng theo từng quyền
    await db.exec(`create or replace function public.has_permission(text) returns boolean language sql stable as
      $$ select current_setting('test.permissions', true) in ('all', $1) $$`);

    await actAs(teacher, 'class.manage');
    const result = await detail(plain);
    assert.equal(result.studentName, 'Học viên A');
    assert.equal(result.examChanged, false);
    assert.deepEqual([result.totalScoreEarned, result.totalScoreMax, result.isPassed], [50, 100, false]);
    assert.deepEqual(result.questionResults.map(q => [q.questionNum, q.userAnswer, q.correctAnswer, q.isCorrect, q.scoreEarned, q.maxScore]),
      [[1, 'A', 'A', true, 10, 10], [2, 'A', 'B', false, 0, 10]]);
    assert.deepEqual(result.questionResults[0].options.map(o => o.label), ['A', 'B']);
    assert.deepEqual(result.sectionResults.map(s => [s.title, s.scoreEarned, s.maxScore]), [['Đọc', 50, 100]]);

    const written = await detail(mixed);
    assert.deepEqual(written.questionResults.map(q => [q.userAnswer, q.scoreEarned, q.maxScore, q.gradingSource, q.feedback]),
      [['我爱我的家人。', 20.1, 30, 'ai', 'Bài viết đúng.']]);

    // Giáo viên lớp khác, học viên, khách và người chưa đăng nhập đều không xem được
    await actAs(outsider, 'class.manage');
    assert.equal(await detail(plain), null);
    assert.equal(await detail(mixed), null);
    for (const learner of [student, guest]) {
      await actAs(learner, '');
      assert.equal(await detail(plain), null);
    }
    await actAs(teacher, ''); // còn trong danh sách lớp nhưng đã bị thu quyền
    assert.equal(await detail(plain), null);
    await actAs(teacher, 'class.manage');
    assert.equal(await detail(guestAttempt), null); // bài của khách không thuộc lớp nào
    assert.equal(await detail(uuid(99)), null);
    await actAs(admin, 'all');
    assert.equal((await detail(guestAttempt)).questionResults.length, 2);
    await setActor('anon', '');
    await assert.rejects(detail(plain), /permission denied/);

    // Đề sửa đáp án sau khi nộp thì báo để giáo viên biết kết quả từng câu có thể lệch
    await db.exec('reset role');
    await sql("update exam_questions set correct_answer='A' where id=$1", [q2]);
    await actAs(teacher, 'class.manage');
    const changed = await detail(plain);
    assert.deepEqual([changed.examChanged, changed.totalScoreEarned], [true, 50]);
  } finally {
    await db.close();
  }
});
