import Anthropic from '@anthropic-ai/sdk';
import { pool } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { fetchPublic } from '../safe-fetch.js';
import { connectionUrl, useConnection } from './connections.js';
import { PASTE_WARNING } from './compile.js';
import { requireAllowedHost, requireVendor } from '../strict-mode.js';

// The general AI action (docs/automations.md): ai(prompt, options) in
// automation code, and through an automation for custom views. It uses the
// tenant's own key, stored as a connection of type anthropic, openai or
// gemini: options.connection names one, else Settings > Automations' default,
// else the first anthropic connection. Optional JSON output checked against a
// schema; web search with Claude only. Each call's tokens go on the run, with
// an estimated cost for Claude models (OpenAI and Gemini prices are not kept
// here, so their calls cost 0 in the totals and the monthly cap).

export const AI_PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
const DEFAULT_MODEL = 'claude-opus-5-5';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,100}$/;

// US dollars per million tokens, Anthropic list prices (November 2026).
// Web search requests are billed by Anthropic on top and not counted here.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 }
};

export interface AiOptions {
  prompt?: unknown;
  system?: unknown;
  schema?: unknown;
  model?: unknown;
  effort?: unknown;
  web_search?: unknown;
  max_tokens?: unknown;
  connection?: unknown;
}

export interface AiResult {
  text: string | null;
  data: unknown;
  provider: AiProvider;
  model: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_tokens: number; web_searches: number };
  cost_usd: number | null;
  sources: { url: string; title: string | null }[];
}

type Usage = AiResult['usage'];

const clients = new Map<string, Anthropic>();
function anthropicClient(key: string): Anthropic {
  let c = clients.get(key);
  if (!c) {
    clients.clear();
    c = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 10 * 60_000 });
    clients.set(key, c);
  }
  return c;
}

// The connection ai() uses, with its key opened.
async function aiConnection(named: unknown): Promise<{ provider: AiProvider; key: string; name: string }> {
  let name: string | null = typeof named === 'string' && named ? named : null;
  if (!name) {
    const { rows } = await pool.query('select ai_connection from auth.automation_settings');
    name = rows[0]?.ai_connection ?? null;
  }
  if (!name) {
    const found = await pool.query("select name from auth.automation_connections where type = 'anthropic' order by id limit 1");
    name = found.rows[0]?.name ?? null;
  }
  if (!name) {
    throw badRequest(`ai() needs an AI key: add an Anthropic, OpenAI or Gemini connection (Settings > Connections) and pick it in Settings > Automations. ${PASTE_WARNING} ${connectionUrl('anthropic')}`);
  }
  const c = await useConnection(name);
  if (!(AI_PROVIDERS as readonly string[]).includes(c.type)) throw badRequest(`connection "${name}" is not an AI connection (anthropic, openai or gemini)`);
  return { provider: c.type as AiProvider, key: c.secret, name };
}

// Spent this calendar month (UTC) by every ai() call and call summary. It has
// a table of its own (migration 0234), so cleaning up run history does not
// lower it and calls of runs still going count.
export async function monthSpend(db: Pick<typeof pool, 'query'> = pool): Promise<number> {
  const { rows } = await db.query(
    `select coalesce(sum(cost_usd), 0)::float as spent from auth.ai_spending
     where created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`
  );
  return rows[0].spent;
}

// Checks the cap and books the call at the most its answer should cost, one
// caller at a time, so calls side by side see each other. settle() then puts
// the real cost in its place; after a crash the booked one stays.
export async function reserve(estimate: number): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query('select ai_monthly_cap_usd::float as cap from auth.automation_settings for update');
    const cap = rows[0]?.cap ?? null;
    if (cap !== null && (await monthSpend(client)) >= cap) {
      throw new ApiError(429, `the CRM reached this month's AI spending cap ($${cap}, Settings > Automations)`, 'ai_cap_reached');
    }
    const { rows: made } = await client.query('insert into auth.ai_spending (cost_usd) values ($1) returning id::text as id', [estimate]);
    await client.query('commit');
    return made[0].id;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Never fails the call: the answer is already paid for.
export async function settle(id: string, cost: number): Promise<void> {
  await pool.query('update auth.ai_spending set cost_usd = $2 where id = $1', [id, cost]).catch(() => undefined);
}

export function estimateCost(model: string, u: Usage): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return Math.round(((u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_tokens * p.cacheRead) / 1e6) * 1e6) / 1e6;
}

function readOptions(o: AiOptions, provider: AiProvider) {
  if (typeof o.prompt !== 'string' || !o.prompt.trim()) throw badRequest('ai() needs a prompt (text)');
  if (o.prompt.length > 400_000) throw badRequest('the prompt is longer than 400,000 characters');
  let model: string;
  if (provider === 'anthropic') {
    model = (o.model ?? DEFAULT_MODEL) as string;
    if (!(AI_MODELS as readonly string[]).includes(model)) throw badRequest(`with an Anthropic connection, model is one of ${AI_MODELS.join(', ')}`);
  } else {
    // no list kept for other providers: the automation names the model
    if (typeof o.model !== 'string' || !MODEL_RE.test(o.model)) {
      throw badRequest(`with ${provider === 'openai' ? 'an OpenAI' : 'a Gemini'} connection, give model: the provider's model name`);
    }
    model = o.model;
  }
  if (o.effort !== undefined && provider !== 'anthropic') throw badRequest('effort works with Claude (an Anthropic connection) only');
  const effort = o.effort === undefined ? 'medium' : o.effort;
  if (!(EFFORTS as readonly unknown[]).includes(effort)) throw badRequest(`effort is one of ${EFFORTS.join(', ')}`);
  if (o.system !== undefined && typeof o.system !== 'string') throw badRequest('system must be text');
  if (o.schema !== undefined && (typeof o.schema !== 'object' || o.schema === null || Array.isArray(o.schema))) throw badRequest('schema must be a JSON schema object');
  let search: { max_uses: number; allowed_domains?: string[] } | null = null;
  if (o.web_search !== undefined && o.web_search !== false && provider !== 'anthropic') throw badRequest('web_search works with Claude (an Anthropic connection) only');
  if (o.web_search === true) search = { max_uses: 5 };
  else if (o.web_search && typeof o.web_search === 'object') {
    const w = o.web_search as { max_uses?: unknown; allowed_domains?: unknown };
    const max = w.max_uses === undefined ? 5 : Number(w.max_uses);
    if (!Number.isInteger(max) || max < 1 || max > 20) throw badRequest('web_search.max_uses is 1 to 20');
    search = { max_uses: max };
    if (w.allowed_domains !== undefined) {
      if (!Array.isArray(w.allowed_domains) || !w.allowed_domains.every((d) => typeof d === 'string')) throw badRequest('web_search.allowed_domains is a list of domains');
      search.allowed_domains = w.allowed_domains as string[];
    }
  }
  const maxTokens = o.max_tokens === undefined ? 16000 : Number(o.max_tokens);
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 32000) throw badRequest('max_tokens is 256 to 32000');
  return { prompt: o.prompt, system: o.system as string | undefined, schema: o.schema as Record<string, unknown> | undefined, model, effort: effort as (typeof EFFORTS)[number], search, maxTokens };
}

type Opts = ReturnType<typeof readOptions>;

function parseData(text: string, opts: Opts, usage: Usage, cost: number | null): unknown {
  if (!opts.schema) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new ApiError(502, 'the AI answer was not the JSON the schema asked for', 'ai_bad_json'), { usage, cost_usd: cost });
  }
}

// ---- Anthropic -----------------------------------------------------------------------

function anthropicError(err: unknown, keyPage: string): Error {
  if (err instanceof Anthropic.AuthenticationError) return badRequest(`Anthropic refused the key; enter it again in Settings > ${keyPage}`);
  if (err instanceof Anthropic.RateLimitError) return new ApiError(429, 'Anthropic rate limit reached; try again later', 'ai_rate_limited');
  if (err instanceof Anthropic.BadRequestError) return badRequest(`the AI request was refused: ${err.message}`);
  if (err instanceof Anthropic.APIError) return new ApiError(502, `the AI service failed: ${err.message}`, 'ai_failed');
  return err as Error;
}

async function runAnthropic(key: string, opts: Opts, keyPage = 'Connections'): Promise<AiResult> {
  const ai = anthropicClient(key);
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: opts.prompt }];
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, web_searches: 0 };
  const sources: AiResult['sources'] = [];
  let answered: string = opts.model;
  let final: Anthropic.Beta.Messages.BetaMessage | null = null;
  // a long search turn can pause; it is sent back to continue (at most 5 times)
  for (let round = 0; round < 6; round++) {
    let m: Anthropic.Beta.Messages.BetaMessage;
    try {
      m = await ai.beta.messages.create({
        model: opts.model,
        max_tokens: opts.maxTokens,
        ...(opts.system ? { system: opts.system } : {}),
        messages,
        output_config: { effort: opts.effort, ...(opts.schema ? { format: { type: 'json_schema' as const, schema: opts.schema } } : {}) },
        ...(opts.search ? { tools: [{ type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: opts.search.max_uses, ...(opts.search.allowed_domains ? { allowed_domains: opts.search.allowed_domains } : {}) }] } : {}),
        // a declined request is re-run on Anthropic's recommended fallback (not offered for Haiku)
        ...(opts.model === 'claude-haiku-5-5' ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const })
      } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
    } catch (err) {
      // the rounds before this one are billed
      throw Object.assign(anthropicError(err, keyPage), { usage, cost_usd: estimateCost(answered, usage) });
    }
    usage.input_tokens += m.usage.input_tokens ?? 0;
    usage.output_tokens += m.usage.output_tokens ?? 0;
    usage.cache_read_tokens += m.usage.cache_read_input_tokens ?? 0;
    usage.web_searches += m.usage.server_tool_use?.web_search_requests ?? 0;
    answered = m.model;
    for (const b of m.content) {
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        for (const r of b.content) if (r.type === 'web_search_result') sources.push({ url: r.url, title: r.title ?? null });
      }
    }
    final = m;
    if (m.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: m.content });
  }
  const m = final!;
  const cost = estimateCost(answered, usage);
  if (m.stop_reason === 'refusal') {
    const category = m.stop_details && 'category' in m.stop_details ? m.stop_details.category : null;
    throw Object.assign(new ApiError(422, `the AI declined this request${category ? ` (${category})` : ''}`, 'ai_refused'), { usage, cost_usd: cost });
  }
  if (m.stop_reason === 'max_tokens') {
    throw Object.assign(new ApiError(422, 'the AI answer was cut off at max_tokens; raise max_tokens or ask for less', 'ai_truncated'), { usage, cost_usd: cost });
  }
  const text = m.content.filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
  const data = parseData(text, opts, usage, cost);
  return {
    text: opts.schema ? null : text, data, provider: 'anthropic', model: answered, usage, cost_usd: cost,
    sources: [...new Map(sources.map((s) => [s.url, s])).values()].slice(0, 30)
  };
}

// ---- OpenAI and Gemini (their REST APIs, no SDK) ---------------------------------------

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

async function postJson(url: string, headers: Record<string, string>, body: unknown, provider: string): Promise<Record<string, any>> {
  const res = await fetchPublic(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    timeoutMs: 5 * 60_000, maxBytes: 10 * 1024 * 1024, maxRedirects: 0
  });
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(res.body.toString('utf8'));
  } catch {
    // not JSON
  }
  if (res.status === 401 || res.status === 403) throw badRequest(`${provider} refused the key; enter it again in Settings > Connections`);
  if (res.status === 429) throw new ApiError(429, `${provider} rate limit or quota reached; try again later`, 'ai_rate_limited');
  if (res.status >= 400) {
    const msg = parsed?.error?.message ?? `HTTP ${res.status}`;
    if (res.status < 500) throw badRequest(`the ${provider} request was refused: ${msg}`);
    throw new ApiError(502, `${provider} failed: ${msg}`, 'ai_failed');
  }
  return parsed;
}

async function runOpenAi(key: string, opts: Opts): Promise<AiResult> {
  const r = await postJson(OPENAI_URL, { authorization: `Bearer ${key}` }, {
    model: opts.model,
    messages: [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: opts.prompt }],
    max_completion_tokens: opts.maxTokens,
    ...(opts.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: opts.schema, strict: true } } } : {})
  }, 'OpenAI');
  const usage: Usage = { input_tokens: r.usage?.prompt_tokens ?? 0, output_tokens: r.usage?.completion_tokens ?? 0, cache_read_tokens: 0, web_searches: 0 };
  const choice = r.choices?.[0];
  if (choice?.message?.refusal) throw Object.assign(new ApiError(422, `the AI declined this request: ${choice.message.refusal}`, 'ai_refused'), { usage, cost_usd: null });
  if (choice?.finish_reason === 'length') throw Object.assign(new ApiError(422, 'the AI answer was cut off at max_tokens; raise max_tokens or ask for less', 'ai_truncated'), { usage, cost_usd: null });
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  return { text: opts.schema ? null : text, data: parseData(text, opts, usage, null), provider: 'openai', model: r.model ?? opts.model, usage, cost_usd: null, sources: [] };
}

async function runGemini(key: string, opts: Opts): Promise<AiResult> {
  const r = await postJson(`${GEMINI_URL}${encodeURIComponent(opts.model)}:generateContent`, { 'x-goog-api-key': key }, {
    contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
    ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
    generationConfig: { maxOutputTokens: opts.maxTokens, ...(opts.schema ? { responseMimeType: 'application/json', responseJsonSchema: opts.schema } : {}) }
  }, 'Gemini');
  const usage: Usage = { input_tokens: r.usageMetadata?.promptTokenCount ?? 0, output_tokens: r.usageMetadata?.candidatesTokenCount ?? 0, cache_read_tokens: 0, web_searches: 0 };
  const cand = r.candidates?.[0];
  if (!cand) throw Object.assign(new ApiError(422, `the AI declined this request${r.promptFeedback?.blockReason ? ` (${r.promptFeedback.blockReason})` : ''}`, 'ai_refused'), { usage, cost_usd: null });
  if (cand.finishReason === 'MAX_TOKENS') throw Object.assign(new ApiError(422, 'the AI answer was cut off at max_tokens; raise max_tokens or ask for less', 'ai_truncated'), { usage, cost_usd: null });
  if (cand.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(cand.finishReason)) {
    throw Object.assign(new ApiError(422, `the AI stopped without an answer (${cand.finishReason})`, 'ai_refused'), { usage, cost_usd: null });
  }
  const text = (cand.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
  return { text: opts.schema ? null : text, data: parseData(text, opts, usage, null), provider: 'gemini', model: r.modelVersion ?? opts.model, usage, cost_usd: null, sources: [] };
}

// Strict mode: Anthropic is a listed vendor, so ai() with Claude needs its
// data protection agreement (the same one the card scanner needs). OpenAI and
// Gemini are not listed vendors; their API host must be an allowed domain.
export async function requireAiAllowed(provider: AiProvider): Promise<void> {
  if (provider === 'anthropic') return requireVendor('anthropic');
  return requireAllowedHost(provider === 'openai' ? OPENAI_URL : GEMINI_URL, 'ai');
}

// scannerKey: the card scanner's own Claude key, for call summaries
// (calling/summary-key.ts). Not an option, so automation code cannot give one.
export async function runAi(o: AiOptions, scannerKey?: string): Promise<AiResult> {
  const conn = scannerKey ? { provider: 'anthropic' as const, key: scannerKey } : await aiConnection(o.connection);
  const opts = readOptions(o, conn.provider);
  await requireAiAllowed(conn.provider);
  const booked = await reserve(estimateCost(opts.model, {
    input_tokens: Math.ceil((opts.prompt.length + (opts.system?.length ?? 0)) / 4), output_tokens: opts.maxTokens, cache_read_tokens: 0, web_searches: 0
  }) ?? 0);
  let cost = 0;
  try {
    const r = conn.provider === 'openai' ? await runOpenAi(conn.key, opts)
      : conn.provider === 'gemini' ? await runGemini(conn.key, opts)
      : await runAnthropic(conn.key, opts, scannerKey ? 'Card scanner' : undefined);
    cost = r.cost_usd ?? 0;
    return r;
  } catch (err) {
    cost = (err as { cost_usd?: number | null }).cost_usd ?? 0;
    throw err;
  } finally {
    await settle(booked, cost);
  }
}
