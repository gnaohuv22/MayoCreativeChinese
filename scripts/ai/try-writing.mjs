// Chấm thử câu viết bằng API OpenAI thật, dùng đúng code của worker. Không đụng tới database.
// Usage: OPENAI_API_KEY=... node scripts/ai/try-writing.mjs
// Mỗi bài chấm hai lượt để xem điểm có ổn định không. Báo cáo: docs/grading-test/writing.md (không đưa lên git)
import { mkdir, writeFile } from 'node:fs/promises';
import { DEFAULT_GRADING_MODEL, gradeWrittenAnswer } from '../../server/openai-grading.mjs';

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error('Thiếu OPENAI_API_KEY.');
  process.exit(1);
}
const OUT = 'docs/grading-test';

const sentence = 'Viết một câu hoàn chỉnh.';
const paragraph = 'Viết đoạn văn khoảng 60 đến 80 chữ Hán.';
const weekend = { questionType: 'short_answer', content: '你周末喜欢做什么？请用一个完整的句子回答。', instructions: sentence };
const because = { questionType: 'short_answer', content: '请用“因为……所以……”写一个句子。', instructions: sentence };
const family = { questionType: 'essay', content: '请介绍一下你的家人。', instructions: paragraph };
const exercise = { questionType: 'essay', content: '请谈谈坚持锻炼的好处。', instructions: paragraph };
const yesterday = { questionType: 'short_answer', content: '你昨天做什么了？', instructions: sentence };
const travel = { questionType: 'essay', content: '请介绍一次难忘的旅行。', instructions: paragraph };
const phones = { questionType: 'essay', content: '请谈谈手机对人际关系的影响。', instructions: paragraph };
// Tranh thật của đề HSK 4 - ĐỀ THI THỬ 01 (câu 96, 97, 100), bucket public exam-assets
const ORIGIN = 'https://animyjihwiyqsxvikxxg.supabase.co';
const picture = (content, file) => ({ questionType: 'short_answer', content, instructions: '第96-100题',
  imageUrl: `${ORIGIN}/storage/v1/object/public/exam-assets/images/${file}` });
const diary = picture('日记', '1797261598221_Screenshot_2026-12-14_at_22_19_26.png');
const taste = picture('尝', '1797261661231_Screenshot_2026-12-14_at_22_19_33.png');
const lively = picture('活泼', '1797261704695_Screenshot_2026-12-14_at_22_19_52.png');

// Đoạn văn và bài viết chấm theo barem B–F, nhận ra nhờ cấp, phiên bản và số câu trong đề
const person = { questionType: 'essay', questionNum: 70, content: '请写一篇不少于80字的短文，介绍一位对你影响最大的人。' };
const fiveWords = { questionType: 'essay', questionNum: 99, content: '请结合下列词语（要全部使用），写一篇80字左右的短文。元旦、放松、礼物、表演、善良' };
const opinion = { questionType: 'essay', questionNum: 72, content: '“绿水青山就是金山银山”，请结合这句话谈谈你对保护环境的看法。不少于200字。' };
const letter = { questionType: 'essay', questionNum: 81, content: '学校将组织“丝绸之路”游学活动，请写一封申请信，说明参加理由、个人优势和希望学到什么。不少于150字。' };

// min / max: khoảng điểm hợp lý trên thang 10. below: phải thấp hơn bài kia.
const SAMPLES = [
  { id: 'hsk1-simple', note: 'HSK 1, câu đơn giản là đủ', level: 1, min: 9, max: 10,
    question: { questionType: 'short_answer', content: '你喜欢吃什么？', instructions: sentence }, answer: '我喜欢吃苹果。' },
  { id: 'hsk3-fill', note: 'HSK 3, điền một chữ', level: 3, min: 10, max: 10,
    question: { questionType: 'short_answer', content: '今（ tiān ）天气很好。', instructions: 'Nhìn pinyin, viết một chữ Hán.' }, answer: '天' },
  { id: 'hsk3-weekend-rich', note: 'HSK 3, câu hay', level: 3, question: weekend, min: 9, max: 10,
    answer: '周末我一般先去图书馆看书，然后跟朋友一起去公园骑自行车，虽然有点儿累，但是特别高兴。' },
  { id: 'hsk3-weekend-basic', note: 'HSK 3, câu ngắn đúng (bài của Mai)', level: 3, question: weekend, min: 10, max: 10,
    answer: '我周末喜欢去外面玩儿。' },
  { id: 'hsk3-rubric', note: 'Như trên, giáo viên chỉ yêu cầu đúng ngữ pháp', level: 3, question: weekend, min: 9, max: 10,
    rubric: 'Chỉ cần đúng ngữ pháp và trả lời đúng câu hỏi là đủ điểm tối đa, không xét từ vựng.', answer: '我周末喜欢去外面玩儿。' },
  { id: 'hsk3-because-grammar', note: 'HSK 3, sai trật tự từ (trước đây 5–6)', level: 3, question: because, min: 3, max: 6.5,
    answer: '因为下雨很大，所以我不去了学校昨天。' },
  { id: 'hsk3-because-unfinished', note: 'HSK 3, câu bỏ dở (bài của Mai, trước đây 5)', level: 3, question: because, min: 0.5, max: 4, below: 'hsk3-because-grammar',
    answer: '因为下雨，所以我' },
  { id: 'hsk3-family-rich', note: 'HSK 3, đoạn văn hay', level: 3, question: family, min: 9, max: 10,
    answer: '我家有四口人。爸爸是医生，虽然工作很忙，但是他总是很关心我们。妈妈是老师，她对学生特别热情。妹妹比我小三岁，又聪明又可爱。周末我们经常一起去爬山，一边走一边聊天，我觉得自己很幸福。' },
  { id: 'hsk3-family-basic', note: 'HSK 3, đúng nhưng đơn giản (trước đây 9,3–10)', level: 3, question: family, min: 6.5, max: 8.8, below: 'hsk3-family-rich',
    answer: '我家有四口人：爸爸、妈妈、妹妹和我。爸爸是医生，每天工作都很忙。妈妈是老师，她做的饭特别好吃。妹妹今年十岁，她很喜欢画画。周末我们常常一起去公园散步。我很爱我的家人。' },
  { id: 'hsk3-family-mai', note: 'HSK 3, có lỗi chữ, thiếu 1 chữ (giáo viên cho 6,7)', level: 3, question: family, min: 6.2, max: 7.2, below: 'hsk3-family-rich',
    answer: '我家有死口人：我爸爸、妈妈、姐姐和我。我爸爸今年40岁了。我妈妈今年38岁了。但是，他们看起来还很年轻. 我姐姐今年上大学。我家四口人每天都很开心！' },
  { id: 'hsk3-family-typos', note: 'HSK 3, đoạn văn hay nhưng sai 2 chữ (情→请, 妹→味)', level: 3, question: family, min: 6.8, max: 9.5, below: 'hsk3-family-rich',
    answer: '我家有四口人。爸爸是医生，虽然工作很忙，但是他总是很关心我们。妈妈是老师，她对学生特别热请。味妹比我小三岁，又聪明又可爱。周末我们经常一起去爬山，一边走一边聊天，我觉得自己很幸福。' },
  { id: 'hsk3-family-short', note: 'HSK 3, đúng nhưng chỉ có 44/60 chữ', level: 3, question: family, min: 4.5, max: 7, below: 'hsk3-family-basic',
    answer: '我家有三口人：爸爸、妈妈和我。爸爸是老师，他很喜欢看书。妈妈在医院工作，她每天都很忙。周末我们一起做饭。' },
  { id: 'hsk3-off-topic', note: 'HSK 3, lạc đề', level: 3, question: family, min: 0, max: 1.5, answer: '今天天气很好，我吃了一个苹果。' },
  { id: 'hsk2-rich', note: 'HSK 2, câu có chi tiết', level: 2, question: yesterday, min: 9, max: 10,
    answer: '昨天下午我和姐姐一起去商店买衣服，因为明天是妈妈的生日。' },
  { id: 'hsk2-basic', note: 'HSK 2, câu ngắn đúng', level: 2, question: yesterday, min: 10, max: 10, answer: '我昨天看书了。' },
  { id: 'hsk4-rich', note: 'HSK 4, đoạn văn hay', level: 4, question: travel, min: 8.8, max: 10,
    answer: '去年暑假我跟朋友去了北京。我们本来打算坐火车，但是因为票卖完了，只好坐飞机。到北京以后，我们不仅参观了长城，而且尝了很多好吃的烤鸭。虽然每天都走很多路，累得不得了，但这次旅行给我留下了很深的印象。' },
  { id: 'hsk4-basic', note: 'HSK 4, đúng nhưng chỉ dùng từ cơ bản', level: 4, question: travel, min: 5, max: 8.5, below: 'hsk4-rich',
    answer: '我去年去了北京。北京很大，人很多。我和爸爸妈妈一起去的。我们坐飞机去北京。我们去了很多地方，吃了很多中国菜。北京的菜很好吃。天气也很好。我们都很高兴。我很喜欢北京。我明年还想去北京。' },
  { id: 'hsk5-rich', note: 'HSK 5, đoạn văn hay', level: 5, question: exercise, min: 8.8, max: 10,
    answer: '坚持锻炼不仅能增强体质，还能缓解工作带来的压力。我从去年开始每天跑步，刚开始觉得很辛苦，几乎想放弃，后来却逐渐养成了习惯。现在我的精力比以前充足，睡眠质量也明显改善了。可见，只要合理安排时间，运动就会给生活带来积极的变化。' },
  { id: 'hsk4-picture-short', note: 'HSK 4 tranh, câu 4 chữ, thiếu dấu câu (bài của Mai)', level: 4, question: diary, min: 4, max: 4, answer: '她写日记' },
  { id: 'hsk4-picture-rich', note: 'HSK 4 tranh, câu đầy đủ có chi tiết', level: 4, question: diary, min: 9, max: 10,
    answer: '她拿着铅笔，一边笑一边想今天的日记应该写什么。' },
  { id: 'hsk4-picture-fragment', note: 'HSK 4 tranh, chỉ có 1–2 thành phần (bài của Mai)', level: 4, question: taste, min: 4, max: 4, answer: '我尝尝' },
  { id: 'hsk4-picture-gender', note: 'HSK 4 tranh bé gái, viết 小男孩 (bài của Mai)', level: 4, question: lively, min: 6, max: 6, answer: '小男孩很活泼。' },
  { id: 'hsk4-picture-basic', note: 'HSK 4 tranh, 6 chữ đúng', level: 4, question: lively, min: 7, max: 7, answer: '小女孩很活泼。' },
  { id: 'hsk5-basic', note: 'HSK 5, đúng nhưng chỉ dùng từ HSK 1–3', level: 5, question: exercise, min: 5, max: 8, below: 'hsk5-rich',
    answer: '我觉得运动很好。我每天都跑步，跑步以后我很高兴，身体也很好。我的朋友不喜欢运动，他常常生病。我告诉他，你要多运动，这样身体会更好。现在他也和我一起跑步，我们每天都很快乐。' },
  { id: 'hsk5-stuffed', note: 'HSK 5, từ khó dùng gượng và sai', level: 5, question: exercise, min: 1, max: 6, below: 'hsk5-basic',
    answer: '锻炼的好处非常趋势，我每天锻炼一个规模的身体。运动使我的细节很宝贵，也能促进我的睡觉变成优势。我矛盾地坚持锻炼，因为它的结论对我的身体很权威。大家应该都要锻炼，这样才能贡献健康。' },
  { id: 'b1-rich', note: 'Barem B1, đủ ý, có chi tiết', level: 4, version: '3.0', question: person, min: 9, max: 10,
    answer: '对我影响最大的人是我的汉语老师王老师。刚开始学汉语的时候，我的发音很不好，不敢说话。有一次，王老师下课以后陪我练习了一个小时，还笑着对我说：“说错没关系，不说才可惜。”从那以后，我每天坚持练习，汉语水平越来越高。虽然现在她不教我了，但是我一直很感谢她。' },
  { id: 'b1-traits', note: 'Barem B1, chỉ kể tính cách, không nói ảnh hưởng', level: 4, version: '3.0', question: person, min: 6, max: 8.5, below: 'b1-rich',
    answer: '对我影响最大的人是我的妈妈。我的妈妈今年四十五岁，她很漂亮，也很聪明。她的性格很好，对人很热情，也很有耐心。她喜欢做饭，做的菜很好吃。她还喜欢唱歌和看电影。她每天都很忙，但是很快乐。大家都喜欢我的妈妈，我也很爱她。' },
  { id: 'b2-full', note: 'Barem B2, đủ 5 từ', level: 5, question: fiveWords, min: 9, max: 10,
    answer: '元旦那天，公司举办了一场晚会，让大家放松一下。同事们准备了精彩的表演，有的唱歌，有的跳舞。最让我感动的是，善良的李姐给每个人都准备了一份小礼物，还写了祝福的话。虽然礼物不贵，我却觉得特别温暖，这真是一个难忘的节日。' },
  { id: 'b2-missing', note: 'Barem B2, 新年 thay 元旦, thiếu 善良', level: 5, question: fiveWords, min: 7.5, max: 9.5, below: 'b2-full',
    answer: '新年那天，公司举办了一场晚会，让大家放松一下。同事们准备了精彩的表演，有的唱歌，有的跳舞。最让我感动的是，李姐给每个人都准备了一份小礼物，还写了祝福的话。虽然礼物不贵，我却觉得特别温暖，这真是一个难忘的节日。' },
  { id: 'e5-short', note: 'Barem E HSK 5, dưới 100 chữ', level: 5, version: '3.0', question: opinion, min: 2, max: 3,
    answer: '我觉得保护环境很重要。绿水青山就是金山银山，意思是好的环境比钱更宝贵。如果环境被污染了，人们的健康就会受到影响。所以我们应该少开车，多种树。' },
  { id: 'f-letter', note: 'Barem F, đủ xưng hô, lời kết và 3 ý', level: 6, version: '3.0', question: letter, min: 8.5, max: 10,
    answer: '尊敬的老师：\n您好！我是汉语系三年级的学生阮明，得知学校将组织“丝绸之路”游学活动，特此申请参加。我从小就对中国历史怀有浓厚的兴趣，读过不少有关丝绸之路的书籍，一直盼望能亲自走访敦煌、西安等历史名城。我的汉语表达能力较强，曾担任学校文化节的志愿者，善于沟通，也能吃苦耐劳，相信可以协助老师做好组织工作。通过这次活动，我希望深入了解丝绸之路对东西方文化交流的贡献，同时提高自己的汉语水平，结识更多志同道合的朋友。恳请老师给予我这次宝贵的机会，期待您的回复。\n此致\n敬礼！\n学生：阮明\n三月五日' },
  { id: 'hsk8-rich', note: 'HSK 7–9, đoạn văn hay', level: 8, version: '3.0', question: phones, min: 8.5, max: 10,
    answer: '手机拉近了远方亲友的距离，却也在无形中疏远了身边的人。聚会时人人低头刷屏，面对面的交谈反倒成了奢侈。长此以往，人们的沟通能力难免退化，情感也日趋淡薄。归根结底，问题不在于手机本身，而在于我们能否适度使用，把注意力还给真正重要的人。' },
  { id: 'hsk8-basic', note: 'HSK 7–9, đúng nhưng chỉ dùng từ cơ bản', level: 8, version: '3.0', question: phones, min: 4, max: 7.8, below: 'hsk8-rich',
    answer: '手机很有用。我们可以用手机给朋友打电话，也可以和家人聊天。但是有的人每天都看手机，不和旁边的人说话，这样不好。我觉得吃饭的时候不应该看手机，应该多和家人说话，这样大家的关系会更好。' },
];

let noPattern = false;
async function openai(url, init) {
  const body = JSON.parse(init.body);
  if (noPattern) delete body.text.format.schema.properties.feedback.pattern;
  const response = await fetch(url, { ...init, body: JSON.stringify(body) });
  if (!response.ok) {
    const error = await response.clone().json().catch(() => null);
    console.error(`  ${response.status}: ${error?.error?.message ?? 'không rõ lỗi'}`);
    // Model không nhận pattern: báo rõ rồi thử tiếp không có pattern, khi đó phải sửa cả server/openai-grading.mjs
    if (response.status === 400 && !noPattern && /pattern/i.test(error?.error?.message)) {
      noPattern = true;
      console.error('  >>> Model không hỗ trợ pattern, chấm tiếp không có pattern.');
      return openai(url, init);
    }
  }
  return response;
}

const gradeOnce = sample => gradeWrittenAnswer(
  { hskLevel: sample.level, hskVersion: sample.version ?? '2.0', question: sample.question, answer: sample.answer, rubric: sample.rubric ?? null, maxScore: 10 },
  { origin: ORIGIN, model: DEFAULT_GRADING_MODEL, apiKey, fetcher: openai },
).catch(error => ({ score: null, retry: true, reason: error.message }));

// Worker cũng chấm lại khi gặp lỗi tạm thời hoặc nhận xét sai ngôn ngữ
async function grade(sample) {
  let result;
  for (let attempt = 1; attempt <= 3; attempt++) {
    result = await gradeOnce(sample);
    if (!result.retry) break;
    console.log(`     ${sample.id}: chấm lại (lượt ${attempt}: ${result.reason})`);
  }
  return result.score === null ? { ...result, feedback: `Không chấm được: ${result.reason}` } : result;
}

await mkdir(OUT, { recursive: true });
const scores = new Map();
const rows = [];
for (const sample of SAMPLES) {
  const results = await Promise.all([grade(sample), grade(sample)]);
  const points = results.map(result => result.score);
  const average = points.includes(null) ? null : (points[0] + points[1]) / 2;
  scores.set(sample.id, average);
  const ok = average !== null && points.every(score => score >= sample.min && score <= sample.max) &&
    (!sample.below || average < scores.get(sample.below));
  console.log(`${ok ? 'OK  ' : 'XEM '} ${sample.id}: ${points.map(score => score ?? 'LỖI').join(' / ')} (mong đợi ${sample.min}–${sample.max})`);
  rows.push({ sample, results, ok });
}

const explain = ({ detail }) => detail?.set ? `bộ ${detail.set}; trừ: ${detail.notes.join('; ') || 'không'}` : detail?.notes ? `tranh: ${detail.picture}; trừ: ${detail.notes.join(', ') || 'không'}` : detail
  ? `mức ${detail.band}, lỗi: ${detail.errors.map(error => `${error.quote} (${error.type})`).join(', ') || 'không'}, thiếu chữ: ${detail.missing * 10}%` : '-';
const cell = text => String(text ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ');
await writeFile(`${OUT}/writing.md`, [
  '# Chấm thử câu viết bằng AI',
  '',
  `${new Date().toLocaleString('vi-VN')} · ${DEFAULT_GRADING_MODEL} · thang điểm 10 · mỗi bài chấm hai lượt`,
  '',
  '| | Bài | Đề | Bài làm | Điểm | Mong đợi | Cách tính | Nhận xét lượt 1 | Nhận xét lượt 2 |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows.map(({ sample, results, ok }) => `| ${[ok ? 'OK' : 'XEM LẠI', sample.note, sample.question.content, sample.answer,
    results.map(result => result.score ?? 'LỖI').join(' / '), `${sample.min}–${sample.max}`, results.map(explain).join(' // '), ...results.map(result => result.feedback),
  ].map(cell).join(' | ')} |`),
  '',
].join('\n'));
const unexpected = rows.filter(row => !row.ok).length;
console.log(`\n${rows.length - unexpected}/${rows.length} bài đúng như mong đợi. Báo cáo: ${OUT}/writing.md`);
process.exitCode = unexpected ? 1 : 0;
