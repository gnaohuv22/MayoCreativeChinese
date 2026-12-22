import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countEssay, essayBarem, essaySchema } from '../../server/essay-barem.mjs';
import { gradeWrittenAnswer } from '../../server/openai-grading.mjs';

const origin = 'https://example.test';
const imageUrl = `${origin}/storage/v1/object/public/exam-assets/a.webp`;
// Mỗi câu 10 chữ, không chữ nào lặp lại
const chars = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥金木水火土石田禾山川日月星云风雨雷电';
const text = count => {
  let out = '';
  for (let i = 0; i < count; i++) out += (chars[i] ?? String.fromCodePoint(0x5000 + i)) + (i % 10 === 9 ? '。' : '');
  return count % 10 ? `${out}。` : out;
};
const PLACE = { B1: [4, '3.0', 70], B2: [5, '2.0', 99], B3: [5, '2.0', 100], C: [6, '2.0', 101], D: [5, '3.0', 71], E5: [5, '3.0', 72], F: [6, '3.0', 81], E6: [6, '3.0', 82] };
const ITEMS = {
  B2: ['元旦', '放松', '礼物', '表演', '善良'].map(name => ({ name, status: 'ok' })),
  C: Array.from({ length: 8 }, (_, i) => ({ name: `ý ${i + 1}`, status: 'ok', core: i > 5 })),
  D: [1, 2, 3, 4].map(n => ({ name: `tranh ${n}`, status: 'ok' })),
  F: ['lý do', 'ưu điểm', 'mong học được'].map(name => ({ name, status: 'ok' })),
};
const state = (items, changes) => items.map((item, i) => changes[i] ? { ...item, status: changes[i] } : item);

let sent;
async function grade(id, answer, report = {}, { rubric = id === 'C' ? 'Ý 1… Ý 8' : null, image = 'BD'.includes(id[0]) && id !== 'B1' && id !== 'B2', content = '请写作文', maxScore = 100, version = null } = {}) {
  const [hskLevel, , questionNum] = PLACE[id];
  sent = null;
  return gradeWrittenAnswer(
    { hskLevel, hskVersion: version, // null: bỏ qua xét cấp từ vựng, trừ khi test cần
      maxScore, answer, rubric,
      question: { questionType: 'essay', questionNum, content, ...(image && { imageUrl }) } },
    { origin, model: 'gpt-6-luna', apiKey: 'fake-openai-key', fetcher: async (_url, init) => {
      sent = JSON.parse(init.body);
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(
        { items: ITEMS[id], facts: [], issues: [], errors: [], missing_punctuation: false, feedback: 'Bài viết đúng đề.', ...report }) }] }] });
    } },
  );
}
const score = async (...args) => (await grade(...args)).score;
const words5 = '元旦放松礼物表演善良。';

test('essay barem is chosen by exam version, level and question number', async () => {
  const pick = (hskLevel, hskVersion, questionNum, more = {}, image = true) =>
    essayBarem({ hskLevel, hskVersion, rubric: null, ...more, question: { questionType: 'essay', questionNum } }, image)?.id ?? null;
  for (const [id, [level, version, num]] of Object.entries(PLACE)) {
    assert.equal(pick(level, version, num), id);
    assert.equal(pick(level, undefined, num), id); // không đọc được phiên bản vẫn nhận ra
    assert.equal(pick(level, version === '2.0' ? '3.0' : '2.0', num), null);
    assert.equal(pick(level, version, num, { rubric: 'Tiêu chí riêng' }), id === 'C' ? 'C' : null);
    const set = essayBarem({ hskLevel: level, hskVersion: version, question: { questionType: 'essay', questionNum: num } }, true);
    assert.ok(Math.abs(Object.values(set.criteria).reduce((a, b) => a + b) - 1) < 1e-9, id);
    assert.ok(Object.values(set.issues).every(item => !item.on || item.on in set.criteria), id);
    const schema = essaySchema(set);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
  }
  assert.equal(pick(4, '3.0', 71), null);
  assert.equal(pick(5, '3.0', 71, {}, false), null); // truyện theo tranh mà không có tranh
});

test('length ceilings follow the barem tables without tolerance', async () => {
  const table = {
    B1: [[80, 100], [79, 70], [60, 70], [59, 50], [40, 50], [39, 30]],
    D: [[100, 100], [99, 70], [75, 70], [74, 50], [50, 50], [49, 30]],
    E5: [[200, 100], [199, 70], [150, 70], [149, 50], [100, 50], [99, 30]],
    F: [[150, 100], [149, 70], [113, 70], [112, 50], [75, 50], [74, 30]],
    E6: [[300, 100], [299, 70], [225, 70], [224, 50], [150, 50], [149, 30]],
    B3: [[65, 100], [130, 100], [131, 95], [64, 70], [50, 70], [49, 50], [35, 50], [34, 30]],
    C: [[360, 100], [440, 100], [441, 95], [359, 95], [320, 95], [319, 90], [481, 90], [520, 90], [521, 85], [280, 90], [279, 60], [200, 60], [199, 40], [120, 40], [119, 20]],
  };
  for (const [id, rows] of Object.entries(table)) {
    for (const [count, expected] of rows) assert.equal(await score(id, text(count)), expected, `${id} ${count} chữ`);
  }
});

test('copied and repeated sentences are not counted', async () => {
  assert.equal(countEssay('我很喜欢学习汉语。我很喜欢学习汉语。', '').count, 8);
  const source = text(60);
  assert.equal(countEssay(`${text(20)}${'新'.repeat(9)}。`, source).count, 29); // chép 2 câu vẫn tính
  assert.equal(countEssay(`${text(30)}${'新'.repeat(9)}。`, source).count, 9);
  assert.equal(countEssay(`${text(20)}新。${source.slice(33, 55)}`, source).runs, 2);
  assert.equal(await score('B1', 'chỉ có tiếng Việt'), 0);
  assert.equal(await score('B1', '介绍一个人', {}, { content: '请介绍一个人。' }), 0);
  assert.equal(sent, null); // không cần gọi AI
});

test('each criterion loses points as in the barem', async () => {
  const essay = text(100);
  assert.equal(await score('B1', essay, { issues: ['off_topic'] }), 20);
  assert.equal(await score('B1', essay, { issues: ['no_influence'] }), 82.5); // nội dung 35% còn một nửa
  assert.equal(await score('B1', essay, { issues: ['unfocused', 'unfocused'] }), 93); // 20% của 35%, chỉ tính một lần
  // Lỗi chung tính trên cả câu; sai chữ chỉ trừ ở tiêu chí chữ viết, chỗ không có trong bài thì bỏ qua
  assert.equal(await score('B1', essay, { errors: [{ type: 'minor', quote: '甲乙' }, { type: 'typo', quote: '丙' }, { type: 'major', quote: '不存在' }] }), 94);
  assert.equal(await score('B1', essay, { errors: [...'甲乙丙丁戊己庚'].map(quote => ({ type: 'typo', quote })), missing_punctuation: true }), 90);
  assert.equal(await score('B1', essay, { errors: [...'甲乙丙丁戊'].map(quote => ({ type: 'major', quote })) }), 65); // không trừ quá trọng số ngôn ngữ
  assert.equal(await score('B1', essay.replace('。', '.')), 98);
  assert.equal(await score('B1', essay.replaceAll('。', '.')), 95);
  // Trừ trước, áp mức trần sau
  assert.equal(await score('B1', text(79), { issues: ['no_influence'] }), 70);
  // Bài toàn từ HSK 1–2 trong đề HSK 4: trừ 15% của tiêu chí ngôn ngữ
  const simple = await grade('B1', '我是学生。我爱妈妈。', {}, { version: '3.0' });
  assert.match(simple.feedback, /Ngôn ngữ −5,[23]% \(từ vựng còn đơn giản so với cấp\)/);
  assert.doesNotMatch((await grade('B1', '虽然很忙，但是我坚持锻炼，获得了成功。', {}, { version: '3.0' })).feedback, /đơn giản/);

  const five = words5 + text(70);
  assert.equal(await score('B2', five), 100);
  assert.equal(await score('B2', five, { items: state(ITEMS.B2, { 0: 'wrong', 1: 'missing' }) }), 92);
  assert.equal(await score('B2', five.replace('元旦', '新年')), 95); // model báo có nhưng bài không có đúng từ
  assert.equal(await score('B2', five, { items: ITEMS.B2.slice(1) }), null);

  assert.equal(await score('B3', essay, { issues: ['misread'] }), 40);
  assert.equal(await score('B3', essay, { issues: ['misread', 'no_mention'] }), 20);

  const summary = text(400);
  assert.equal(await score('C', summary, { items: state(ITEMS.C, { 0: 'missing' }), issues: ['no_title', 'commentary'] }), 85);
  assert.equal(await score('C', summary, { items: state(ITEMS.C, { 6: 'missing' }) }), 95);
  assert.equal(await score('C', summary, { items: state(ITEMS.C, { 6: 'missing', 7: 'missing' }) }), 60);
  assert.equal(await score('C', summary, { facts: [{ type: 'false_info', quote: '甲乙' }] }), 98);
  assert.equal(JSON.parse(sent.input[0].content[0].text).key_points, 'Ý 1… Ý 8');
  const lost = await grade('C', summary, {}, { rubric: null });
  assert.deepEqual([lost.score, lost.retry, lost.reason], [null, false, 'no_passage']);

  assert.equal(await score('D', essay, { items: state(ITEMS.D, { 0: 'missing' }) }), 92);
  assert.equal(await score('D', essay, { items: state(ITEMS.D, { 0: 'wrong', 1: 'wrong' }) }), 96.5);
  assert.equal(await score('D', essay, { facts: ['甲', '乙', '丙'].map(quote => ({ type: 'gender', quote })) }), 93);

  assert.equal(await score('E5', text(200), { issues: ['no_support'] }), 60);
  assert.equal(await score('E5', text(200), { issues: ['quote_ignored'] }), 85);
  assert.equal(await score('E6', text(300), { issues: ['one_sided'] }), 95);

  assert.equal(await score('F', text(150), { items: state(ITEMS.F, { 0: 'missing', 1: 'thin' }) }), 85);
  assert.equal(await score('F', text(150), { issues: ['wrong_genre', 'no_opening'] }), 77.5);
});

test('essay feedback explains the deductions and stays within the database limit', async () => {
  const result = await grade('B1', text(79), { issues: ['few_details'], feedback: `Bài viết ${'rất tốt '.repeat(300)}` });
  assert.ok(result.feedback.length <= 1200);
  assert.match(result.feedback, /Bài được tính 79 chữ\. Bị trừ: Nội dung −8,8% \(thiếu chi tiết cụ thể\); đề cần ít nhất 80 chữ: tối đa 70%\.$/);
  assert.equal(await score('B1', text(80), { feedback: '内容切题，表达自然。' }), null);
  assert.equal(await score('B1', text(80), { issues: ['few_details'] }, { maxScore: 25 }), 23);
});
