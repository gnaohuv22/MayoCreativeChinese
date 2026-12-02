import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createExamGradingHandler } from '../../api/exam-grading.mjs';

const read = path => readFileSync(path, 'utf8');
const uuid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

test('036 exam confirmation, mixed grading, failure fallback and reviewer permissions', async () => {
  const db = new PGlite();
  const sql = (query, args = []) => db.query(query, args).then(r => r.rows);
  const rpc = (name, args) =>
    sql(`select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) as value`, args)
      .then(rows => rows.map(row => row.value));
  const setActor = async (role, id, staff = false) => {
    await db.exec(`reset role; set test.uid='${id}'; set test.staff='${staff}'; set role ${role}`);
  };
  const editor = uuid(1);
  const student = uuid(2);
  const other = uuid(3);
  const token = uuid(4);
  const worker = () => setActor('service_role', '');
  try {
    await db.exec(read('scripts/security/exam-fixture.sql'));
    await db.exec(read('src/app/features/exams/data/001-exam-schema.sql').replace(/CREATE EXTENSION[^;]*;/i, ''));
    await db.exec(read('src/app/features/exams/data/006-exam-part-stimulus.sql'));
    const classes = read('src/app/features/classes/data/019-classes-students.sql');
    await db.exec(classes.slice(classes.indexOf('create table if not exists public.exam_attempts ('),
      classes.indexOf('create index if not exists idx_exam_attempts_student')));
    const content = read('src/app/features/admin/data/017-content-visibility.sql');
    await db.exec(content.slice(content.indexOf('create or replace function public.save_full_exam('),
      content.indexOf('-- Nhãn tiếng Việt')));
    await db.exec(`
      alter table exams add column visibility text default 'private';
      create role service_role;
      create function public.check_rest_proxy() returns void language sql as 'select null::void';
      create table public.permissions(id text primary key, label text, description text, grp text, sort_order int);
      create table public.roles(id text primary key, label text, description text, sort_order int);
      create table public.role_permissions(role_id text, permission text, primary key(role_id,permission));
      insert into public.roles(id) values ('admin');
      grant select, update on exams to authenticated;
      grant select on exam_questions, exam_attempts to authenticated;
      insert into student_profiles(user_id) values ('${student}'), ('${other}');
    `);
    await db.exec(read('src/app/features/classes/data/035-exam-integrity.sql'));
    await setActor('authenticated', editor, true);
    const [objectiveExam] = await rpc('save_full_exam', [{
      title: 'Existing objective exam', hsk_level: 3, visibility: 'public', total_score: 100, passing_score: 60,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100,
        parts: [{ question_type: 'short_answer', title: 'Nhập chữ',
          questions: [{ question_num: 1, content: 'Nhập chữ', score: 10, correct_answer: '天' }] }] }],
    }]);
    await db.exec('reset role');
    await db.exec('begin');
    await db.exec(read('src/app/features/classes/data/036-ai-exam-grading.sql'));
    await db.exec('commit');
    await db.exec(read('src/app/features/classes/data/037-legacy-exams-without-ai-confirmation.sql'));
    await db.exec(read('src/app/features/classes/data/038-writing-without-ai.sql'));
    const [objectiveQuestion] = await sql('select id from exam_questions');
    await setActor('authenticated', student);
    assert.deepEqual(await rpc('exam_grading_ready', [objectiveExam]), [true]);

    await setActor('authenticated', editor, true);
    const [legacyExam] = await rpc('save_full_exam', [{
      title: 'Legacy objective exam without confirmation', hsk_level: 4, visibility: 'public',
      total_score: 100, passing_score: 60,
      sections: [{ section_type: 'reading', title: 'Đọc', max_score: 100,
        parts: [{ question_type: 'single_choice', title: 'Chọn đáp án',
          questions: [{ question_num: 1, content: 'Câu cũ', score: 10, correct_answer: 'A',
            options: [{ label: 'A', content: 'Đúng' }, { label: 'B', content: 'Sai' }] }] }] }],
    }]);
    assert.deepEqual(await rpc('exam_grading_ready', [legacyExam]), [true]);

    // Writing questions without AI: short_answer may omit key (any non-empty answer passes);
    // essay may omit key or store a 1-sentence / paragraph reference answer.
    const [writingNoAiExam] = await rpc('save_full_exam', [{
      title: 'HSK 4 writing without AI', hsk_level: 4, hsk_version: '3.0', visibility: 'staff',
      total_score: 100, passing_score: 60,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100, parts: [
        { question_type: 'short_answer', title: 'Đặt câu', questions: [
          { question_num: 1, content: '道歉', score: 25, correct_answer: '' },
          { question_num: 2, content: 'Chữ Hán', score: 25, correct_answer: '天' },
        ] },
        { question_type: 'essay', title: 'Viết đoạn văn', questions: [
          { question_num: 3, content: '写短文', score: 50, correct_answer: '对我影响最大的人是我的汉语老师王老师。\n她总是用最简单的词解释。' },
        ] },
      ] }],
    }]);
    assert.deepEqual(await rpc('exam_grading_ready', [writingNoAiExam]), [true]);
    await rpc('save_full_exam', [{
      id: writingNoAiExam, title: 'HSK 4 writing without AI', hsk_level: 4, hsk_version: '3.0', visibility: 'staff',
      total_score: 100, passing_score: 60,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100, parts: [
        { question_type: 'short_answer', title: 'Đặt câu', questions: [
          { question_num: 1, content: '道歉', score: 25, correct_answer: '' },
          { question_num: 2, content: 'Chữ Hán', score: 25, correct_answer: '天' },
        ] },
        { question_type: 'essay', title: 'Viết đoạn văn', questions: [
          { question_num: 3, content: '写短文', score: 50, correct_answer: '一句参考答案。' },
        ] },
      ] }],
    }]);
    await db.exec('reset role');
    const writingQs = await sql(`select q.id from exam_questions q
      join exam_parts p on p.id=q.part_id join exam_sections s on s.id=p.section_id
      where s.exam_id=$1 order by q.question_num`, [writingNoAiExam]);
    await setActor('authenticated', student);
    const [writingAttempt] = await rpc('submit_exam_attempt', [{
      exam_id: writingNoAiExam,
      answers: { [writingQs[0].id]: '他向老师道歉。', [writingQs[1].id]: '日', [writingQs[2].id]: '我写了一篇自己的短文。' },
      time_spent_secs: 15,
    }]);
    await db.exec('reset role');
    assert.equal(Number((await sql('select score from exam_attempts where id=$1', [writingAttempt]))[0].score), 75);

    await setActor('authenticated', student);
    const [legacyAttempt] = await rpc('submit_exam_attempt', [{
      exam_id: objectiveExam, answers: { [objectiveQuestion.id]: '天' }, time_spent_secs: 10,
    }]);
    assert.deepEqual(await rpc('my_ai_exam_result', [legacyAttempt, objectiveExam]), [null]);
    await db.exec('reset role');
    assert.equal(Number((await sql('select score from exam_attempts where id=$1', [legacyAttempt]))[0].score), 100);
    await setActor('authenticated', editor, true);
    const exam = {
      title: 'Mini test', hsk_level: 3, hsk_version: '3.0', visibility: 'private', total_score: 100, passing_score: 60,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100, parts: [
        { question_type: 'short_answer', title: 'Câu ngắn', questions: [
          { question_num: 1, content: '见面', score: 10, ai_grading: true, ai_rubric: 'Bắt buộc dùng từ' },
          { question_num: 2, content: 'Nhập chữ', score: 10, correct_answer: '天' },
        ] },
        { question_type: 'essay', title: 'Đoạn văn', questions: [
          { question_num: 3, content: 'Viết đoạn văn', score: 20, ai_grading: true },
        ] },
      ] }],
    };
    [exam.id] = await rpc('save_full_exam', [exam]);
    assert.deepEqual(await rpc('exam_grading_ready', [exam.id]), [false]);
    await assert.rejects(sql("update exams set visibility='public' where id=$1", [exam.id]), /xác nhận/);
    exam.visibility = 'public';
    await assert.rejects(rpc('save_full_exam', [exam]), /xác nhận/);
    exam.confirm_grading = true;
    await rpc('save_full_exam', [exam]);
    assert.deepEqual(await rpc('exam_grading_ready', [exam.id]), [true]);
    const [config] = await rpc('exam_grading_editor_config', [exam.id]);
    assert.equal(config.confirmed, true);
    assert.deepEqual(Object.values(config.rubrics), ['Bắt buộc dùng từ']);
    await assert.rejects(sql('update exam_questions set ai_grading=false'), /permission denied/);

    exam.confirm_grading = false;
    exam.title = 'Đề luyện viết';
    await rpc('save_full_exam', [exam]); // cosmetic edit
    await assert.rejects(rpc('save_full_exam', [{
      title: 'Missing objective key', hsk_level: 3, visibility: 'public', total_score: 100, passing_score: 60,
      sections: [{ section_type: 'reading', title: 'Đọc', max_score: 100,
        parts: [{ question_type: 'fill_blank', title: 'Điền từ',
          questions: [{ question_num: 1, content: '我___学习汉语。', score: 10, correct_answer: ' ' }] }] }],
    }]), /câu: 1/);
    exam.sections[0].parts[0].questions[1].correct_answer = '日';
    await assert.rejects(rpc('save_full_exam', [exam]), /xác nhận/);

    await db.exec('reset role');
    const questions = await sql(`select q.id from exam_questions q
      join exam_parts p on p.id=q.part_id join exam_sections s on s.id=p.section_id
      where s.exam_id=$1 order by q.question_num`, [exam.id]);
    const [q1, q2, q3] = questions.map(q => q.id);
    const answers = { [q1]: '我们明天见面。', [q2]: '天', [q3]: '我喜欢学习汉语。' };
    await setActor('authenticated', student);
    const submitted = { exam_id: exam.id, answers, time_spent_secs: 10, submission_token: token, score: 1000 };
    const [attempt] = await rpc('submit_exam_attempt', [submitted]);
    assert.deepEqual(await rpc('submit_exam_attempt', [submitted]), [attempt]);
    const result = () => rpc('my_ai_exam_result', [attempt, exam.id]).then(rows => rows[0]);
    assert.equal((await result()).gradingPending, true);
    assert.deepEqual((await result()).questionResults.map(q => q.gradingSource), ['pending', 'objective', 'pending']);
    await assert.rejects(rpc('claim_ai_exam_grades', [8]), /permission denied/);
    await assert.rejects(rpc('list_ai_exam_reviews', []), /access denied/);
    await db.exec('reset role');
    assert.deepEqual(await sql('select score, passing_score from exam_attempts where id=$1', [attempt]), [
      { score: null, passing_score: null },
    ]);

    await worker();
    const jobs = (await sql('select value from public.claim_ai_exam_grades(8) as value')).map(row => row.value);
    assert.equal(jobs.length, 2);
    const finish = (job, score, retry = false, lease = job.lease) => rpc('complete_ai_exam_grade', [
      job.attemptId, job.questionId, lease, score, score === null ? null : 'Đúng từ và đúng ngữ cảnh.', 'mock-haiku', retry,
    ]);
    const short = jobs.find(job => job.questionId === q1);
    const essay = jobs.find(job => job.questionId === q3);
    await finish(short, 8, false, uuid(99)); // stale worker
    await finish(short, 8);
    await finish(essay, null, true);
    assert.equal((await sql('select count(*)::int as n from public.claim_ai_exam_grades(8)'))[0].n, 0);
    await db.exec('reset role');
    await sql("update exam_question_grades set available_at=now() where question_id=$1", [q3]);
    await worker();
    const [retry] = (await sql('select value from public.claim_ai_exam_grades(8) as value')).map(row => row.value);
    await finish(retry, null);

    await setActor('authenticated', other);
    assert.equal(await result(), null);
    await assert.rejects(rpc('request_ai_grade_review', [attempt, q1, 'Review']), /chưa thể/);
    await setActor('authenticated', student);
    assert.equal((await result()).questionResults[0].scoreEarned, 8);
    assert.equal((await result()).questionResults[2].reviewRequested, true);
    await rpc('request_ai_grade_review', [attempt, q1, 'Câu đúng ngữ cảnh']);
    await assert.rejects(rpc('request_ai_grade_review', [attempt, q1, 'Lặp']), /đã gửi/);
    await assert.rejects(rpc('resolve_ai_exam_review', [attempt, q1, 9, 'Điểm mới']), /access denied/);

    await setActor('authenticated', editor, true);
    const reviews = await sql('select value from public.list_ai_exam_reviews() as value');
    assert.equal(reviews.length, 2);
    await assert.rejects(rpc('resolve_ai_exam_review', [attempt, q1, 11, 'Điểm sai']), /không hợp lệ/);
    await rpc('resolve_ai_exam_review', [attempt, q1, 9, 'Điểm sau khi xem lại']);
    await rpc('resolve_ai_exam_review', [attempt, q3, 15, 'Bám đúng đề']);
    assert.deepEqual(await sql('select value from public.list_ai_exam_reviews() as value'), []);
    await rpc('save_full_exam', [{ ...exam, confirm_grading: true }]); // replace the current question IDs
    await setActor('authenticated', student);
    const final = await result();
    assert.equal(final.gradingPending, false);
    assert.equal(final.totalScoreEarned, 85);
    assert.equal(final.isPassed, true);
    assert.equal(final.sectionResults[0].scoreEarned, 85);
    assert.deepEqual(final.questionResults.map(q => q.gradingSource), ['teacher', 'objective', 'teacher']);
    const [blank] = await rpc('submit_exam_attempt', [{ ...submitted, answers: {}, submission_token: uuid(20) }]);
    const [blankResult] = await rpc('my_ai_exam_result', [blank, exam.id]);
    assert.equal(blankResult.gradingPending, false);
    assert.equal(blankResult.totalScoreEarned, 0);
  } finally {
    await db.close();
  }
});

test('worker requires the scheduler secret, validates model output and retries transient errors', async () => {
  const env = {
    EXAM_GRADING_CRON_SECRET: 'fake-cron-secret-available-only-in-test',
    SUPABASE_URL: 'https://example.test',
    SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
    SUPABASE_PROXY_SECRET: 'fake-proxy-secret',
    ANTHROPIC_API_KEY: 'fake-anthropic-key',
  };
  const asset = 'https://example.test/storage/v1/object/public/exam-assets/images/test.webp';
  const job = { attemptId: uuid(1), questionId: uuid(2), lease: uuid(3), answer: '我们见面。', maxScore: 10,
    question: { imageUrl: asset, questionType: 'short_answer' }, hskLevel: 3 };
  const completed = [];
  let modelCalls = 0;
  const mockFetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/claim_ai_exam_grades')) return Response.json([
      job, { ...job, questionId: uuid(4), answer: '失败' }, { ...job, questionId: uuid(5), answer: '非法分数' },
      { ...job, questionId: uuid(6), question: { ...job.question, imageUrl: 'https://elsewhere.test/image.webp' } },
    ]);
    if (url.endsWith('/complete_ai_exam_grade')) {
      completed.push(body);
      return new Response(null, { status: 204 });
    }
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(body.model, 'claude-haiku-5-5');
    assert.equal(body.messages[0].content[0].source.url, asset);
    assert.equal(options.headers['x-api-key'], env.ANTHROPIC_API_KEY);
    assert.equal(JSON.stringify(body).includes(job.attemptId), false);
    modelCalls++;
    const { answer } = JSON.parse(body.messages[0].content[1].text);
    if (answer === '失败') return new Response(null, { status: 429 });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text',
      text: JSON.stringify({ score: answer === '非法分数' ? 11 : 8, feedback: 'Dùng từ đúng.' }) }] });
  };
  const handler = createExamGradingHandler(env, mockFetch);
  assert.equal((await handler(new Request('https://app.test/api/exam-grading'))).status, 401);
  assert.equal(modelCalls, 0);
  const response = await handler(new Request('https://app.test/api/exam-grading', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.EXAM_GRADING_CRON_SECRET },
  }));
  assert.deepEqual(await response.json(), { claimed: 4, scored: 1, errors: 0 });
  assert.equal(modelCalls, 3);
  assert.deepEqual(completed.sort((a, b) => a.p_question_id.localeCompare(b.p_question_id))
    .map(row => [row.p_score, row.p_retry]), [[8, false], [null, true], [null, true], [null, false]]);
});
