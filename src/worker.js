// De server achter de zelfstandige Eton-app.
//
// - /api/ai      laat Claude tekst en foto's omzetten in producten met voedingswaarden
// - /api/transcribe  schrijft een ingesproken opname uit (Whisper via Workers AI)
// - /api/store   bewaart het dagboek, zodat het op elk apparaat hetzelfde is
// - al het andere komt uit de map public (de app zelf)
//
// Elke /api-aanroep vraagt de toegangscode (APP_CODE). Zonder die code kan niemand
// het dagboek lezen of op jouw kosten Claude aanroepen.

import Anthropic from '@anthropic-ai/sdk';
import { DurableObject } from 'cloudflare:workers';

const MEALS = ['ontbijt', 'lunch', 'diner', 'snack'];

const ITEM = {
  type: 'object',
  properties: {
    naam: { type: 'string' },
    hoeveelheid: { type: 'string' },
    maaltijd: { type: 'string', enum: MEALS },
    kcal: { type: 'integer' },
    koolhydraten: { type: 'number' },
    eiwit: { type: 'number' },
    vet: { type: 'number' },
  },
  required: ['naam', 'hoeveelheid', 'maaltijd', 'kcal', 'koolhydraten', 'eiwit', 'vet'],
  additionalProperties: false,
};

// Claude antwoordt gegarandeerd in deze vorm (structured outputs).
const SCHEMAS = {
  parse: {
    type: 'object',
    properties: {
      items: { type: 'array', items: ITEM },
      gewicht_kg: { type: ['number', 'null'] },
      water_glazen: { type: 'integer' },
      opmerking: { type: 'string' },
    },
    required: ['items', 'gewicht_kg', 'water_glazen', 'opmerking'],
    additionalProperties: false,
  },
  ideas: {
    type: 'object',
    properties: { items: { type: 'array', items: ITEM } },
    required: ['items'],
    additionalProperties: false,
  },
};

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_PROMPT = 8000;            // tekens
const MAX_IMAGE = 7_000_000;        // base64-tekens, ruim 5 MB aan foto
const MAX_DOC = 250_000;            // tekens per opgeslagen document
const MAX_AUDIO = 4_000_000;        // base64-tekens, ruim een minuut spraak
const SPEECH_MODEL = '@cf/openai/whisper-large-v3-turbo';
const KEY_RE = /^(profile|day-\d{4}-\d{2}-\d{2})$/;
// Modellen waarvoor de API bij een weigering zelf een ander model kan proberen.
const FALLBACK_MODELS = /^claude-(fable-5|opus-5|sonnet-5-5)/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function authorized(request, env) {
  const header = request.headers.get('authorization') || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  return given.length > 0 && (await sameSecret(given, env.APP_CODE));
}

/* ------------------------------------------------------------------ */
/* Opslag: één Durable Object met het hele dagboek                     */
/* ------------------------------------------------------------------ */

export class Store extends DurableObject {
  async read(key) {
    return (await this.ctx.storage.get(key)) ?? null;
  }
  async write(key, doc) {
    await this.ctx.storage.put(key, doc);
  }
  async remove(key) {
    await this.ctx.storage.delete(key);
  }
  async daysSince(since) {
    const found = await this.ctx.storage.list({ prefix: 'day-', start: 'day-' + since });
    return [...found.values()];
  }
  // Telt de Claude-aanroepen per dag en zegt of er nog ruimte is.
  async countAi(day, limit) {
    const key = 'ai-' + day;
    const used = (await this.ctx.storage.get(key)) || 0;
    if (used >= limit) return false;
    await this.ctx.storage.put(key, used + 1);
    return true;
  }
}

const store = env => env.STORE.get(env.STORE.idFromName('dagboek'));

async function handleStore(request, env, url) {
  const key = decodeURIComponent(url.pathname.slice('/api/store'.length).replace(/^\//, ''));
  if (!key) {
    if (request.method !== 'GET') return json({ error: 'method' }, 405);
    const since = url.searchParams.get('since') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return json({ error: 'bad_since' }, 400);
    return json({ docs: await store(env).daysSince(since) });
  }
  if (!KEY_RE.test(key)) return json({ error: 'bad_key' }, 400);
  if (request.method === 'GET') return json({ doc: await store(env).read(key) });
  if (request.method === 'DELETE') { await store(env).remove(key); return json({ ok: true }); }
  if (request.method === 'PUT') {
    const raw = await request.text();
    if (raw.length > MAX_DOC) return json({ error: 'too_large' }, 413);
    let doc;
    try { doc = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return json({ error: 'bad_json' }, 400);
    await store(env).write(key, doc);
    return json({ ok: true });
  }
  return json({ error: 'method' }, 405);
}

/* ------------------------------------------------------------------ */
/* Claude                                                              */
/* ------------------------------------------------------------------ */

async function handleAi(request, env) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'not_configured' }, 503);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const { task, prompt, image } = body || {};
  if (!Object.hasOwn(SCHEMAS, task)) return json({ error: 'bad_task' }, 400);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) return json({ error: 'bad_prompt' }, 400);
  if (image != null) {
    const ok = image && IMAGE_TYPES.includes(image.media_type) && typeof image.data === 'string'
      && image.data.length > 0 && image.data.length <= MAX_IMAGE;
    if (!ok) return json({ error: 'image_rejected' }, 400);
  }

  const today = new Date().toISOString().slice(0, 10);
  const limit = parseInt(env.DAILY_AI_LIMIT, 10) || 300;
  if (!(await store(env).countAi(today, limit))) return json({ error: 'daily_limit' }, 429);

  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } });
  content.push({ type: 'text', text: prompt });

  const model = env.CLAUDE_MODEL || 'claude-opus-5-5';
  const params = {
    model,
    max_tokens: 8000,
    // Korte, routinematige vraag: weinig denkwerk houdt het snel.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMAS[task] } },
    messages: [{ role: 'user', content }],
  };
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    baseURL: env.ANTHROPIC_BASE_URL || undefined,
    maxRetries: 1,
    timeout: 90_000,
  });

  try {
    const response = FALLBACK_MODELS.test(model)
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    if (response.stop_reason === 'refusal') return json({ error: 'refused' }, 422);
    if (response.stop_reason === 'max_tokens') return json({ error: 'invalid_json' }, 502);
    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    let value;
    try { value = JSON.parse(text); } catch { return json({ error: 'invalid_json' }, 502); }
    return json({ value });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      console.error('Claude wees de API-sleutel af:', error.message);
      return json({ error: 'not_configured' }, 503);
    }
    if (error instanceof Anthropic.RateLimitError) return json({ error: 'rate_limited' }, 429);
    if (error instanceof Anthropic.BadRequestError) {
      console.error('Claude wees het verzoek af:', error.message);
      return json({ error: 'upstream_error' }, 502);
    }
    if (error instanceof Anthropic.APIError) {
      console.error('Claude-fout', error.status, error.message);
      return json({ error: 'upstream_error' }, 502);
    }
    console.error('Onverwachte fout', error);
    return json({ error: 'upstream_error' }, 502);
  }
}

/* ------------------------------------------------------------------ */
/* Spraak: een opname uitschrijven                                     */
/* ------------------------------------------------------------------ */

async function handleTranscribe(request, env) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!env.AI) return json({ error: 'not_configured' }, 503);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const audio = body?.audio;
  if (typeof audio !== 'string' || !audio.length || audio.length > MAX_AUDIO) return json({ error: 'bad_audio' }, 400);

  const today = new Date().toISOString().slice(0, 10);
  const limit = parseInt(env.DAILY_AI_LIMIT, 10) || 300;
  if (!(await store(env).countAi(today, limit))) return json({ error: 'daily_limit' }, 429);

  try {
    const out = await env.AI.run(SPEECH_MODEL, {
      audio,
      language: 'nl',
      vad_filter: true,
      // Een voorbeeldzin helpt bij Nederlandse producten en hoeveelheden.
      initial_prompt: 'Vanochtend at ik twee boterhammen met kaas, een glas halfvolle melk, 200 gram kwark en een appel.',
    });
    return json({ text: String(out?.text || '').trim() });
  } catch (error) {
    const detail = String(error?.message || error).slice(0, 300);
    console.error('Uitschrijven mislukte:', detail);
    return json({ error: 'upstream_error', detail }, 502);
  }
}

/* ------------------------------------------------------------------ */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Niet gevonden', { status: 404 });
    if (!env.APP_CODE) return json({ error: 'not_configured' }, 503);
    if (!(await authorized(request, env))) return json({ error: 'need_code' }, 401);

    if (url.pathname === '/api/ping') return json({ ok: true, ai: !!env.ANTHROPIC_API_KEY, speech: !!env.AI });
    if (url.pathname === '/api/ai') return handleAi(request, env);
    if (url.pathname === '/api/transcribe') return handleTranscribe(request, env);
    if (url.pathname === '/api/store' || url.pathname.startsWith('/api/store/')) return handleStore(request, env, url);
    return json({ error: 'not_found' }, 404);
  },
};
