import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExamGradingHandler } from '../../api/exam-grading.mjs';
import { gradeWrittenAnswer } from '../../server/openai-grading.mjs';
import { wordsByHskLevel } from '../../server/hsk-words.mjs';
import { applyAiGradingMigrations, createExamDb, uuid } from './exam-db.mjs';

test('036 exam confirmation, mixed grading, failure fallback and reviewer permissions', async () => {
  const editor = uuid(1);
  const student = uuid(2);
  const other = uuid(3);
  const token = uuid(4);
  const { db, sql, rpc, setActor } = await createExamDb({ students: [student, other] });
  const worker = () => setActor('service_role', '');
  try {
    await setActor('authenticated', editor, true);
    const [objectiveExam] = await rpc('save_full_exam', [{
      title: 'Existing objective exam', hsk_level: 3, visibility: 'public', total_score: 100, passing_score: 60,
      sections: [{ section_type: 'writing', title: 'Viết', max_score: 100,
        parts: [{ question_type: 'short_answer', title: 'Nhập chữ',
          questions: [{ question_num: 1, content: 'Nhập chữ', score: 10, correct_answer: '天' }] }] }],
    }]);
    await db.exec('reset role');
    await applyAiGradingMigrations(db);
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
      job.attemptId, job.questionId, lease, score, score === null ? null : 'Đúng từ và đúng ngữ cảnh.', 'mock-model', retry,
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
    OPENAI_API_KEY: 'fake-openai-key',
  };
  const asset = 'https://example.test/storage/v1/object/public/exam-assets/images/test.webp';
  const job = { attemptId: uuid(1), questionId: uuid(2), lease: uuid(3), answer: '我们见面。', maxScore: 10,
    question: { imageUrl: asset, questionType: 'short_answer' }, hskLevel: 3 };
  const completed = [];
  const hanCounts = {};
  let modelCalls = 0;
  const sentWords = {};
  let versionLookup = () => Response.json([{ id: job.attemptId, version: '2.0' }]);
  const mockFetch = async (url, options) => {
    if (url.startsWith('https://example.test/rest/v1/exam_attempts?')) {
      assert.equal(new URL(url).searchParams.get('id'), `in.(${job.attemptId})`);
      assert.equal(options.headers['x-mcc-proxy'], env.SUPABASE_PROXY_SECRET);
      return versionLookup();
    }
    const body = JSON.parse(options.body);
    if (url.endsWith('/claim_ai_exam_grades')) return Response.json([
      job, { ...job, questionId: uuid(4), answer: '失败' }, { ...job, questionId: uuid(5), answer: '非法分数' },
      { ...job, questionId: uuid(6), question: { ...job.question, imageUrl: 'https://elsewhere.test/image.webp' } },
      { ...job, questionId: uuid(7), answer: '拒绝' }, { ...job, questionId: uuid(8), answer: '太长' },
      { ...job, questionId: uuid(9), answer: '过滤' }, { ...job, questionId: uuid(10), answer: '坏请求' },
      { ...job, questionId: uuid(11), answer: '坏JSON' },
    ]);
    if (url.endsWith('/complete_ai_exam_grade')) {
      completed.push(body);
      return new Response(null, { status: 204 });
    }
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.store, false);
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.text.format.strict, true);
    assert.deepEqual(body.input[0].content[0], { type: 'input_image', image_url: asset });
    assert.equal(options.headers.authorization, 'Bearer ' + env.OPENAI_API_KEY);
    assert.equal(JSON.stringify(body).includes(job.attemptId), false);
    modelCalls++;
    const { answer, answer_han_count: hanCount, words_by_level: words } = JSON.parse(body.input[0].content[1].text);
    hanCounts[answer] = hanCount;
    sentWords[answer] = words;
    if (answer === '失败') return new Response(null, { status: 429 });
    if (answer === '坏请求') return new Response(null, { status: 400 });
    if (answer === '太长') return Response.json({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
    if (answer === '过滤') return Response.json({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] });
    const part = answer === '拒绝' ? { type: 'refusal', refusal: 'No' } : { type: 'output_text',
      text: answer === '坏JSON' ? '{' : JSON.stringify({ errors: [], min_han_count: 0, band: 'B', quality_percent: answer === '非法分数' ? 110 : 80, feedback: 'Câu trả lời đúng.' }) };
    return Response.json({ status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [part] }] });
  };
  const handler = createExamGradingHandler(env, mockFetch);
  assert.equal((await handler(new Request('https://app.test/api/exam-grading'))).status, 401);
  assert.equal(modelCalls, 0);
  const response = await handler(new Request('https://app.test/api/exam-grading', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.EXAM_GRADING_CRON_SECRET },
  }));
  assert.deepEqual(await response.json(), { claimed: 9, scored: 1, errors: 0 });
  assert.equal(modelCalls, 8);
  assert.deepEqual(completed.sort((a, b) => a.p_question_id.localeCompare(b.p_question_id))
    .map(row => [row.p_score, row.p_retry]), [
    [10, false], [null, true], [null, true], [null, false], // đạt, 429, điểm vượt thang, ảnh ngoài bucket
    [null, false], [null, true], [null, false], [null, false], [null, true], // từ chối, hết token, bị lọc, 400, JSON hỏng
  ]);
  assert.equal(hanCounts['我们见面。'], 4); // không tính dấu câu
  assert.equal(hanCounts['坏JSON'], 1);
  assert.ok(completed.every(row => row.p_model === 'gpt-6-luna'));
  assert.deepEqual(sentWords['我们见面。'], { 'HSK 1': ['我们'], 'HSK 3': ['见面'] });

  // Không đọc được phiên bản HSK thì vẫn chấm, chỉ thiếu cấp của từ
  versionLookup = () => new Response(null, { status: 500 });
  const fallback = await handler(new Request('https://app.test/api/exam-grading', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.EXAM_GRADING_CRON_SECRET },
  }));
  assert.equal((await fallback.json()).scored, 1);
  assert.equal(sentWords['我们见面。'], null);
});

test('words are grouped by the lowest HSK level of the exam version', () => {
  assert.deepEqual(wordsByHskLevel('我坚持学习，阮文英也坚持！', '3.0')['HSK 3'], ['坚持']);
  assert.deepEqual(wordsByHskLevel('我坚持。', '2.0'), { 'HSK 1': ['我'], 'HSK 4': ['坚持'] });
  assert.deepEqual(wordsByHskLevel('Không có chữ Hán', '2.0'), {});
  assert.equal(wordsByHskLevel('我', undefined), null);
});

test('scores stay inside the chosen band, and Chinese feedback is graded again', async () => {
  const grade = (feedback, { band = 'B', percent = 70, rubric = null, errors = [], min = 0 } = {}) => gradeWrittenAnswer(
    { hskLevel: 2, hskVersion: '2.0', question: { questionType: 'essay', content: '请介绍一下你的家人。' }, answer: '我爱我的家人。', rubric, maxScore: 10 },
    { origin: 'https://example.test', model: 'gpt-6-luna', apiKey: 'fake-openai-key', fetcher: async () => Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ errors, min_han_count: min, band, quality_percent: percent, feedback }) }] }],
    }) },
  );
  assert.deepEqual(await grade('内容切题，表达自然。'), { score: null, retry: true, reason: 'chinese_feedback' });
  assert.equal((await grade('Bài viết 内容切题，结构清楚，词汇比较丰富。')).score, null);
  assert.equal((await grade('Đúng: 天.')).score, 7);
  assert.equal((await grade('Nên viết “我很爱我的家人” cho tự nhiên.')).score, 7);
  assert.equal((await grade('Bài viết đúng.', { band: 'B', percent: 100 })).score, 8.5);
  assert.equal((await grade('Bài viết hay.', { band: 'A', percent: 80 })).score, 9);
  assert.equal((await grade('Bài viết đúng.', { band: 'B', percent: 100, rubric: 'Đúng ngữ pháp là đủ điểm.' })).score, 10);
  // Mức trừ của giáo viên: sai chữ 2%, sai ngữ pháp 4%, thiếu mỗi 10% số chữ trừ 10%. Lỗi bịa hoặc lặp không tính.
  const errors = [{ type: 'typo', quote: '家人' }, { type: 'grammar', quote: '我爱' }, { type: 'grammar', quote: '我爱' }, { type: 'grammar', quote: '不存在' }];
  assert.equal((await grade('Bài viết đúng.', { percent: 80, errors })).score, 7.4);
  assert.equal((await grade('Bài viết đúng.', { percent: 80, errors, rubric: 'Đúng ý là đủ điểm.' })).score, 8);
  for (const [min, score] of [[6, 8], [7, 7], [8, 6], [10, 4], [60, 0]]) { // bài làm có 6 chữ Hán
    assert.equal((await grade('Bài viết đúng.', { percent: 80, min })).score, score);
  }
  for (const invalid of [{ band: 'Z' }, { percent: 101 }]) {
    const result = await grade('Bài viết đúng.', invalid);
    assert.deepEqual([result.score, result.retry], [null, true]);
    assert.match(result.reason, /^invalid_result/);
  }
});

test('fixed rules settle the bands the model is inconsistent about', async () => {
  const grade = async (answer, level, band, questionType = 'essay') => (await gradeWrittenAnswer(
    { hskLevel: level, hskVersion: '2.0', question: { questionType, content: '题目' }, answer, maxScore: 10 },
    { origin: 'https://example.test', model: 'gpt-6-luna', apiKey: 'fake-openai-key', fetcher: async () => Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(
        { errors: [], min_han_count: 0, band, quality_percent: 80, feedback: 'Bài viết đúng.' }) }] }],
    }) },
  )).score;
  assert.equal(await grade('天', 3, 'B', 'short_answer'), 10); // điền một chữ đúng
  assert.equal(await grade('夭', 3, 'F', 'short_answer'), 1); // điền sai thì không được đủ điểm
  assert.equal(await grade('我喜欢吃苹果。', 1, 'B', 'short_answer'), 10); // HSK 1
  assert.equal(await grade('我周末喜欢睡觉。', 3, 'B', 'short_answer'), 10); // câu ngắn đúng là đủ điểm
  assert.equal(await grade('我觉得运动很好。', 5, 'C', 'short_answer'), 10);
  assert.equal(await grade('因为下雨，所以我', 3, 'E', 'short_answer'), 4); // câu bỏ dở
  assert.equal(await grade('我爸爸是医生。我妈妈是老师。', 3, 'A'), 8); // chỉ ghép câu đơn
  assert.equal(await grade('虽然爸爸很忙，但是他很关心我，因为他爱我。', 3, 'A'), 9);
  assert.equal(await grade('我喜欢跑步。我每天都跑步。', 5, 'B'), 7); // đề HSK 5, từ HSK 1–3
  assert.equal(await grade('锻炼能缓解压力，改善睡眠。', 5, 'C'), 8); // có từ HSK 4–5 nên không bị xếp dưới cấp
});

test('a question picture replaces the part picture sent to the model', async () => {
  const origin = 'https://example.test';
  const own = `${origin}/storage/v1/object/public/exam-assets/own.webp`;
  const shared = `${origin}/storage/v1/object/public/exam-assets/example.webp`;
  const imagesSent = async question => {
    let images;
    await gradeWrittenAnswer(
      { hskLevel: 4, hskVersion: '2.0', question: { questionType: 'sentence', ...question }, answer: '她在看书。', maxScore: 9 },
      { origin, model: 'gpt-6-luna', apiKey: 'fake-openai-key', fetcher: async (_url, init) => {
        images = JSON.parse(init.body).input[0].content.filter(item => item.type === 'input_image').map(item => item.image_url);
        return new Response(null, { status: 500 });
      } },
    );
    return images;
  };
  assert.deepEqual(await imagesSent({ imageUrl: own, partImageUrl: shared }), [own]);
  assert.deepEqual(await imagesSent({ partImageUrl: shared }), [shared]);
});

test('picture sentences follow the teacher barem: the model reports, the server scores', async () => {
  const origin = 'https://example.test';
  let body;
  const reply = { picture: 'Một bé gái đang cười', word_use: 'correct', related: true, mismatches: [], complete: true, only_names: false, errors: [],
    feedback: 'Câu trả lời dùng đúng từ.', sample: '这个小女孩又可爱又活泼。' };
  const grade = (answer, report = {}, content = '活泼', rubric = null, hskLevel = 4, maxScore = 100) => gradeWrittenAnswer(
    { hskLevel, hskVersion: '2.0', maxScore, answer, rubric,
      question: { questionType: 'short_answer', content, instructions: '第96-100题', imageUrl: `${origin}/storage/v1/object/public/exam-assets/girl.webp` } },
    { origin, model: 'gpt-6-luna', apiKey: 'fake-openai-key', fetcher: async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text',
        text: JSON.stringify(report.band ? report : { ...reply, ...report }) }] }] });
    } },
  );
  const full = await grade('这个小女孩在公园里玩得很开心，非常活泼。');
  assert.equal(full.score, 100);
  assert.match(body.instructions, /nhìn tranh/);
  assert.equal(JSON.parse(body.input[0].content[1].text).word, '活泼');
  assert.match(full.feedback, /Câu mẫu: 这个小女孩又可爱又活泼。$/);

  // Các ví dụ ở mục 3.4 của barem
  const gender = quote => ({ mismatches: [{ type: 'gender', quote }] });
  const boy = await grade('这个小男孩很活泼。', gender('小男孩'));
  assert.equal(boy.score, 60);
  assert.match(boy.feedback, /sai giới tính nhân vật \(−40%\)/);
  assert.equal((await grade('我尝尝', { complete: false }, '尝')).score, 40);
  assert.equal((await grade('他用筷子夹起一个饺子，想尝尝味道。', {}, '尝')).score, 100);
  assert.equal((await grade('他每天晚上都写日记。', gender('他'), '日记')).score, 60);
  assert.equal((await grade('我迟到', { complete: false }, '迟到', null, 3)).score, 40);
  assert.equal((await grade('他看了看手表，发现自己迟到了。', {}, '迟到', null, 3)).score, 100);
  assert.equal((await grade('我买了一双筷子。', {}, '双', null, 3)).score, 100);
  assert.equal((await grade('这个双很漂亮。', { word_use: 'wrong' }, '双', null, 3)).score, 40);
  assert.equal((await grade('他向同事道歉。', {}, '道歉')).score, 70);

  // Mức trần độ dài khác nhau giữa HSK 3 và HSK 4
  assert.equal((await grade('她写日记。', {}, '日记')).score, 40);
  assert.equal((await grade('她在写日记。', {}, '日记', null, 3)).score, 70);
  assert.equal((await grade('她在写日记。', {}, '日记')).score, 40);
  assert.equal((await grade('这是我的一副新眼镜。', { only_names: true }, '眼镜')).score, 60);
  // Trừ lỗi trước, áp mức trần sau: 6 chữ, sai giới tính là 60% chứ không phải 30%
  assert.equal((await grade('小男孩很活泼。', gender('小男孩'))).score, 60);
  // Lỗi chung: ngữ pháp nhẹ −4%, sai chữ −2%, dùng từ gượng −12%; sai chữ trừ tối đa 10%
  assert.equal((await grade('这个小女孩非常地活拨。', { errors: [{ type: 'minor', quote: '地' }, { type: 'typo', quote: '拨' }] })).score, 94);
  assert.equal((await grade('这个小女孩非常活泼。', { word_use: 'awkward' })).score, 88);
  assert.equal((await grade('这个小女孩非常活泼。', { errors: [...'这个小女孩非'].map(quote => ({ type: 'typo', quote })) })).score, 90);
  // Không dùng từ, không phải tiếng Trung: 0
  assert.equal((await grade('这个小女孩非常可爱，她在笑。', { word_use: 'missing' })).score, 0);
  assert.equal((await grade('cô bé rất hoạt bát')).score, 0);
  // Lạc tranh: tối đa 20%, không trừ thêm lỗi tranh
  assert.equal((await grade('我今天很活泼地去上班了。', { related: false, ...gender('我') })).score, 20);
  // Lỗi tranh không có trong bài làm thì bỏ qua; dấu câu tiếng Anh −5%, chỉ một lần
  assert.equal((await grade('这个小女孩在公园里玩得很开心,非常活泼.', { mismatches: [{ type: 'age', quote: '老人' }] })).score, 95);
  assert.equal((await grade('这个小女孩在公园里玩得很开心,非常活泼。')).score, 95);
  // Làm tròn đến 0,5 điểm, câu đúng hết vẫn đủ điểm tối đa
  assert.equal((await grade('小男孩很活泼。', gender('小男孩'), '活泼', null, 4, 9)).score, 5.5);
  assert.equal((await grade('这个小女孩非常活泼。', {}, '活泼', null, 4, 4.2)).score, 4.2);
  // Đề có tiêu chí của giáo viên thì không dùng barem tranh
  await grade('小女孩很活泼。', { errors: [], min_han_count: 0, band: 'A', quality_percent: 95, feedback: 'Câu trả lời tốt.' }, '活泼', 'Chỉ cần dùng đúng từ.');
  assert.doesNotMatch(body.instructions, /nhìn tranh, dùng từ cho sẵn/);
});
