import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAiGradingMigrations, createExamDb, read, uuid } from './exam-db.mjs';

test('039 spoken questions: recording access, submission, grading queue and retention', async () => {
  const editor = uuid(1);
  const student = uuid(2);
  const other = uuid(3);
  const token = uuid(4);
  const { db, sql, rpc, setActor } = await createExamDb({ students: [student, other] });
  const worker = () => setActor('service_role', '');
  const upload = name => sql("insert into storage.objects(bucket_id,name) values ('exam-recordings',$1)", [name]);
  try {
    await applyAiGradingMigrations(db);
    assert.deepEqual(await sql("select public from storage.buckets where id='exam-recordings'"), [{ public: false }]);

    await setActor('authenticated', editor, true);
    const exam = {
      title: 'Speaking', hsk_level: 4, hsk_version: '3.0', visibility: 'public', total_score: 100, passing_score: 60,
      confirm_grading: true,
      sections: [
        { section_type: 'speaking', title: 'Nói', max_score: 100, parts: [
          { question_type: 'spoken_response', title: 'Trả lời', questions: [
            { question_num: 1, content: '请介绍一下你的家人。', score: 10, record_max_secs: 90, ai_rubric: 'Ít nhất 3 câu' } ] },
          { question_type: 'spoken_translation', title: 'Dịch nói', questions: [
            { question_num: 2, content: 'Hôm nay trời rất đẹp.', score: 10, correct_answer: '' } ] },
        ] },
        { section_type: 'writing', title: 'Viết', max_score: 100, parts: [
          { question_type: 'essay', title: 'Đoạn văn', questions: [
            { question_num: 3, content: 'Viết đoạn văn', score: 20, ai_grading: true } ] } ] },
      ],
    };
    const [response, translation] = exam.sections[0].parts;
    await assert.rejects(rpc('save_full_exam', [exam]), /câu: 2/); // thiếu bản dịch mẫu
    translation.questions[0].correct_answer = '今天天气很好。';
    exam.sections[0].section_type = 'reading';
    await assert.rejects(rpc('save_full_exam', [exam]), /câu: 1, 2/); // câu nói phải nằm trong phần Nói
    exam.sections[0].section_type = 'speaking';
    [exam.id] = await rpc('save_full_exam', [exam]);
    assert.deepEqual(await rpc('exam_grading_ready', [exam.id]), [true]);
    response.questions[0].record_max_secs = 60; // đổi thời lượng ghi cũng cần xác nhận lại
    await assert.rejects(rpc('save_full_exam', [{ ...exam, confirm_grading: false }]), /xác nhận/);

    await db.exec('reset role');
    const questions = await sql(`select q.id, q.ai_grading, q.record_max_secs from exam_questions q
      join exam_parts p on p.id=q.part_id join exam_sections s on s.id=p.section_id
      where s.exam_id=$1 order by q.question_num`, [exam.id]);
    assert.deepEqual(questions.map(q => [q.ai_grading, q.record_max_secs]), [[true, 90], [true, 120], [true, null]]);
    const [q1, q2, q3] = questions.map(q => q.id);
    const path = (user, question, suffix = '0a1b2c3d') => `${user}/${token}/${question}-${suffix}.mp3`;

    // Học viên chỉ ghi vào thư mục của mình, đúng dạng tên file
    await setActor('authenticated', student);
    await upload(path(student, q1));
    await upload(path(student, q1, 'ffffffff'));
    await upload(path(student, q2));
    await assert.rejects(upload(path(other, q1)), /row-level security/);
    await assert.rejects(upload(`${student}/${token}/../x.mp3`), /row-level security/);
    await sql('delete from storage.objects where name=$1', [path(student, q1, 'ffffffff')]);
    assert.equal((await sql('select name from storage.objects')).length, 2);
    await setActor('authenticated', other);
    assert.equal((await sql('select name from storage.objects')).length, 0);
    await setActor('authenticated', editor, true);
    assert.equal((await sql('select name from storage.objects')).length, 2);

    await setActor('authenticated', student);
    const submit = answers => rpc('submit_exam_attempt', [{ exam_id: exam.id, answers, time_spent_secs: 10, submission_token: token }]);
    for (const bad of [path(student, q1, '99999999'), path(student, q2), path(other, q1), '我的回答']) {
      await assert.rejects(submit({ [q1]: bad }), /ghi âm/);
    }
    const [attempt] = await submit({ [q1]: path(student, q1), [q2]: path(student, q2), [q3]: '我喜欢学习汉语。' });
    // Sau khi nộp: không thêm, không xoá được nữa
    await assert.rejects(upload(path(student, q1, 'eeeeeeee')), /row-level security/);
    await sql('delete from storage.objects');
    assert.equal((await sql('select name from storage.objects')).length, 2);
    const result = () => rpc('my_ai_exam_result', [attempt, exam.id]).then(rows => rows[0].questionResults);
    assert.deepEqual((await result()).map(q => [q.gradingSource, q.userAnswer, q.recordingPath]), [
      ['pending', '', path(student, q1)], ['pending', '', path(student, q2)], ['pending', '我喜欢学习汉语。', null],
    ]);
    assert.equal(JSON.stringify(await result()).includes('今天天气很好'), false); // không lộ bản dịch mẫu
    await assert.rejects(rpc('claim_ai_exam_grades', [8, 'audio']), /permission denied/);
    await assert.rejects(rpc('expired_exam_recordings', [10]), /permission denied/);

    // Worker bản cũ (không truyền p_kind) chỉ nhận câu chữ
    await worker();
    const textJobs = await rpc('claim_ai_exam_grades', [8]);
    assert.deepEqual(textJobs.map(job => job.questionId), [q3]);
    const audioJobs = await rpc('claim_ai_exam_grades', [8, 'audio']);
    assert.deepEqual(new Set(audioJobs.map(job => job.questionId)), new Set([q1, q2]));
    const translated = audioJobs.find(job => job.questionId === q2);
    assert.equal(translated.reference, '今天天气很好。');
    assert.equal(translated.audioPath, path(student, q2));
    const subScores = [{ key: 'meaning', label: 'Nghĩa', weight: 60, score: 80 }, { key: 'delivery', label: 'Cách nói', weight: 40, score: 70 }];
    await rpc('complete_ai_exam_grade', [attempt, q2, translated.lease, 7.6, 'Đủ ý.', 'mock-audio', false, '今天天气很好', JSON.stringify(subScores)]);
    const spoken = audioJobs.find(job => job.questionId === q1);
    await rpc('complete_ai_exam_grade', [attempt, q1, spoken.lease, null, null, 'mock-audio', false, '我家有三口人', null]);

    await setActor('authenticated', student);
    const graded = await result();
    assert.deepEqual([graded[1].scoreEarned, graded[1].userAnswer, graded[1].subScores], [7.6, '今天天气很好', subScores]);
    assert.equal(graded[0].reviewRequested, true);
    await setActor('authenticated', editor, true);
    const [review] = await rpc('list_ai_exam_reviews', []);
    assert.deepEqual([review.questionId, review.answer, review.recordingPath], [q1, '我家有三口人', path(student, q1)]);

    // Lưu trữ: 90 ngày với bài đã nộp, 7 ngày với bản không dùng
    await db.exec('reset role');
    await sql("insert into storage.objects(bucket_id,name,created_at) values ('exam-recordings','unused',now()-interval '8 days'), ('exam-recordings','fresh',now()-interval '6 days')");
    await sql("update storage.objects set created_at=now()-interval '89 days' where name=$1", [path(student, q1)]);
    await sql("update storage.objects set created_at=now()-interval '91 days' where name=$1", [path(student, q2)]);
    await worker();
    assert.deepEqual(await rpc('expired_exam_recordings', [10]), [path(student, q2), 'unused']);
    assert.deepEqual(await rpc('forget_deleted_exam_recordings', []), [0]);
    await db.exec('reset role');
    await sql('delete from storage.objects where name=$1', [path(student, q2)]);
    await worker();
    assert.deepEqual(await rpc('forget_deleted_exam_recordings', []), [1]);
    await setActor('authenticated', student);
    const after = (await result())[1];
    assert.deepEqual([after.recordingPath, after.userAnswer, after.scoreEarned], [null, '今天天气很好', 7.6]);
  } finally {
    await db.close();
  }
});

test('039 keeps the confirmations of exams without spoken questions valid', async () => {
  const { db, sql, rpc, setActor } = await createExamDb();
  try {
    for (const file of ['036-ai-exam-grading', '037-legacy-exams-without-ai-confirmation', '038-writing-without-ai']) {
      await db.exec(read(`src/app/features/classes/data/${file}.sql`));
    }
    await setActor('authenticated', uuid(1), true);
    const [id] = await rpc('save_full_exam', [{
      title: 'AI', hsk_level: 3, visibility: 'public', total_score: 100, passing_score: 60, confirm_grading: true,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100, parts: [{ question_type: 'essay', title: 'A',
        questions: [{ question_num: 1, content: 'Đề', score: 10, ai_grading: true }] }] }],
    }]);
    await db.exec('reset role');
    const before = await sql('select public.exam_grading_signature($1) s', [id]);
    await db.exec(read('src/app/features/exams/data/039-speaking-grading.sql'));
    assert.deepEqual(await sql('select public.exam_grading_signature($1) s', [id]), before);
    await setActor('authenticated', uuid(1), true);
    assert.deepEqual(await rpc('exam_grading_ready', [id]), [true]);
  } finally {
    await db.close();
  }
});
