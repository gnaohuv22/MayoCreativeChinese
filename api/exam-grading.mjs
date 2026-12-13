import { timingSafeEqual } from 'node:crypto';
import { DEFAULT_GRADING_MODEL, gradeWrittenAnswer } from '../server/openai-grading.mjs';
import {
  DEFAULT_AUDIO_MODEL, DEFAULT_TRANSCRIBE_MODEL, gradeSpokenAnswer, purgeRecordings,
} from '../server/openai-speaking.mjs';

const DEFAULT_SUPABASE_URL = 'https://animyjihwiyqsxvikxxg.supabase.co';

function authorized(request, secret) {
  const provided = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return secret?.length >= 32 && provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function createExamGradingHandler(env = process.env, fetcher = fetch) {
  return async request => {
    if (!authorized(request, env.EXAM_GRADING_CRON_SECRET)) {
      return new Response(null, { status: 401 });
    }
    const dbKey = env.SUPABASE_SERVICE_ROLE_KEY;
    const apiKey = env.OPENAI_API_KEY;
    const proxySecret = env.SUPABASE_PROXY_SECRET;
    if (!dbKey || !apiKey || !proxySecret) {
      return Response.json({ error: 'grading_not_configured' }, { status: 503 });
    }
    const origin = new URL(env.SUPABASE_URL || DEFAULT_SUPABASE_URL).origin;
    const model = env.OPENAI_GRADING_MODEL || DEFAULT_GRADING_MODEL;
    const audioModel = env.OPENAI_AUDIO_MODEL || DEFAULT_AUDIO_MODEL;
    const transcribeModel = env.OPENAI_TRANSCRIBE_MODEL || DEFAULT_TRANSCRIBE_MODEL;
    const rpc = async (name, args) => {
      const response = await fetcher(`${origin}/rest/v1/rpc/${name}`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
        headers: {
          'content-type': 'application/json',
          apikey: dbKey,
          authorization: `Bearer ${dbKey}`,
          'x-mcc-proxy': proxySecret,
        },
        body: JSON.stringify(args),
      });
      if (!response.ok) throw new Error('Grading RPC failed');
      return response;
    };

    // Lịch chạy hằng ngày gửi { "task": "purge_recordings" }; lịch chấm gửi {}.
    const { task } = await request.json().catch(() => ({})) ?? {};
    if (task === 'purge_recordings') {
      try {
        return Response.json({ purged: await purgeRecordings({ origin, dbKey, fetcher, rpc }) });
      } catch {
        return Response.json({ error: 'purge_failed' }, { status: 503 });
      }
    }

    const claim = async args => (await rpc('claim_ai_exam_grades', args)).json();
    const gradeJob = async (job, jobModel, grade) => {
      let result;
      try {
        result = await grade(job);
      } catch {
        result = { score: null, retry: true };
      }
      const args = {
        p_attempt_id: job.attemptId,
        p_question_id: job.questionId,
        p_lease: job.lease,
        p_score: result.score,
        p_feedback: result.feedback ?? null,
        p_model: jobModel,
        p_retry: result.retry,
      };
      if (job.audioPath) Object.assign(args, { p_transcript: result.transcript ?? null, p_sub_scores: result.subScores ?? null });
      await rpc('complete_ai_exam_grade', args);
      return result.score !== null;
    };
    // Hai hàng đợi độc lập: lỗi ở hàng đợi ghi âm không chặn câu chữ và ngược lại.
    const runQueue = async (args, jobModel, grade) => {
      const jobs = await claim(args);
      return Promise.allSettled(jobs.map(job => gradeJob(job, jobModel, grade)));
    };
    const queues = await Promise.allSettled([
      runQueue({ p_limit: 8 }, model, job => gradeWrittenAnswer(job, { origin, model, apiKey, fetcher })),
      runQueue({ p_limit: 3, p_kind: 'audio' }, audioModel,
        job => gradeSpokenAnswer(job, { origin, dbKey, audioModel, transcribeModel, apiKey, fetcher })),
    ]);
    if (queues.every(queue => queue.status === 'rejected')) {
      return Response.json({ error: 'grading_queue_unavailable' }, { status: 503 });
    }
    const results = queues.flatMap(queue => queue.value ?? []);
    const errors = results.filter(item => item.status === 'rejected').length
      + queues.filter(queue => queue.status === 'rejected').length;
    return Response.json({
      claimed: results.length,
      scored: results.filter(item => item.value === true).length,
      errors,
    }, { status: errors ? 503 : 200 });
  };
}

export const POST = createExamGradingHandler();
