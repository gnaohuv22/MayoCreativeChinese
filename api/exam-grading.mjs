import { timingSafeEqual } from 'node:crypto';
import { DEFAULT_GRADING_MODEL, gradeWrittenAnswer } from '../server/openai-grading.mjs';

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

    // Phiên bản HSK của đề (2.0 / 3.0) quyết định danh sách từ vựng. Không đọc được thì vẫn chấm, chỉ thiếu cấp của từ.
    const hskVersions = async jobs => {
      const ids = [...new Set(jobs.map(job => job.attemptId))];
      if (!ids.length) return new Map();
      try {
        const query = new URLSearchParams({ select: 'id,version:grading_snapshot->>hskVersion', id: `in.(${ids})` });
        const response = await fetcher(`${origin}/rest/v1/exam_attempts?${query}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
          headers: { apikey: dbKey, authorization: `Bearer ${dbKey}`, 'x-mcc-proxy': proxySecret },
        });
        if (!response.ok) throw new Error('HSK version lookup failed');
        return new Map((await response.json()).map(row => [row.id, row.version]));
      } catch {
        console.error('Không đọc được phiên bản HSK của đề.');
        return new Map();
      }
    };

    try {
      const jobs = await (await rpc('claim_ai_exam_grades', { p_limit: 8 })).json();
      const versions = await hskVersions(jobs);
      const results = await Promise.allSettled(jobs.map(async job => {
        let result;
        try {
          result = await gradeWrittenAnswer({ ...job, hskVersion: versions.get(job.attemptId) }, { origin, model, apiKey, fetcher });
        } catch {
          result = { score: null, retry: true, reason: 'exception' };
        }
        if (result.score === null) console.error(`Chưa chấm được một câu viết: ${result.reason}`);
        await rpc('complete_ai_exam_grade', {
          p_attempt_id: job.attemptId,
          p_question_id: job.questionId,
          p_lease: job.lease,
          p_score: result.score,
          p_feedback: result.feedback ?? null,
          p_model: model,
          p_retry: result.retry,
        });
        return result.score !== null;
      }));
      const errors = results.filter(item => item.status === 'rejected').length;
      return Response.json({
        claimed: jobs.length,
        scored: results.filter(item => item.value === true).length,
        errors,
      }, { status: errors ? 503 : 200 });
    } catch {
      return Response.json({ error: 'grading_queue_unavailable' }, { status: 503 });
    }
  };
}

export const POST = createExamGradingHandler();
