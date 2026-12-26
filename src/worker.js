// De server achter de voedingsapp. Voor de gebruiker heet de app Voeding; Eton is de technische naam
// en blijft staan in de Worker, de opslag en de Opdracht, want daar hangen de dagboeken aan.
//
// - /api/register, /api/login   accounts: iedereen heeft een eigen dagboek
// - /api/ai          laat Claude tekst en foto's omzetten in producten met voedingswaarden
// - /api/transcribe  schrijft een ingesproken opname uit (Whisper via Workers AI)
// - /api/store       bewaart het dagboek van de ingelogde gebruiker
// - /api/admin       voor de beheerder: Claude-sleutel, uitnodigingslink en leden
// - /api/health      gewicht en beweging uit Apple Health, via de iPhone-app Health Auto Export of een
//                    Opdracht, met een eigen koppellink
// - /api/totals      dagtotalen voor het gezondheidsdashboard, met een eigen leessleutel (oude manier)
// - Apps             ingang voor de andere apps van de beheerder, zonder sleutel en niet via internet
// - al het andere komt uit de map public (de app zelf)
//
// Het eerste account wordt de beheerder. Daarna kan alleen iemand met de uitnodigingscode
// een account maken, zodat vreemden niet op kosten van de beheerder Claude kunnen aanroepen.

import Anthropic from '@anthropic-ai/sdk';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { sharedCookie, sharedToken } from './shared-login.js';
import { KEEP_DAYS, isAutoExport, parseAutoExport, mergeDays, mergeWorkouts } from './health-parser.js';
import { dayTotals } from './totals.js';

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
  week: {
    type: 'object',
    properties: { samenvatting: { type: 'string' }, tip: { type: 'string' } },
    required: ['samenvatting', 'tip'],
    additionalProperties: false,
  },
};

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_PROMPT = 8000;            // tekens
const MAX_IMAGE = 7_000_000;        // base64-tekens, ruim 5 MB aan foto
const MAX_DOC = 250_000;            // tekens per opgeslagen document
const MAX_AUDIO = 4_000_000;        // base64-tekens, ruim een minuut spraak
const SPEECH_MODEL = '@cf/openai/whisper-large-v3-turbo';
const KEY_RE = /^(profile|health|day-\d{4}-\d{2}-\d{2})$/;
const MAX_HEALTH = 10_000_000;      // tekens per bericht; ook een jaar aan dagtotalen past hierin
const HOOK_RE = /^\/api\/health\/([A-Za-z0-9_-]{40,50})(\/nodig)?(?:\/|%20)*$/;
const SHARED_SECONDS = 90 * 86400;   // even lang als de inlog in het dashboard
const HOOK_ADDRESS = /^\/api\/health(?:\/|%20)*$/;   // vast adres, met de sleutel in de header Authorization
const HEALTH_PAUSE = 45 * 60 * 1000;  // zo lang na een geslaagde overdracht slaat een automatische start over
// Modellen waarvoor de API bij een weigering zelf een ander model kan proberen.
const FALLBACK_MODELS = /^claude-(fable-5|opus-5|sonnet-5-5)/;
// Modellen waaruit de beheerder in de app kan kiezen.
const MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];
const DEFAULT_MODEL = 'claude-sonnet-5-5';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const enc = new TextEncoder();
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomId = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async text => b64u(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const sameBytes = (a, b) => a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);

const PBKDF2_ROUNDS = 100_000;
async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ROUNDS }, key, 256));
}
// Leesbaar tijdelijk wachtwoord of uitnodigingscode, zonder tekens die op elkaar lijken.
function readableCode(groups) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(groups * 4));
  const chars = [...bytes].map(b => alphabet[b % alphabet.length]);
  return Array.from({ length: groups }, (_, i) => chars.slice(i * 4, i * 4 + 4).join('')).join('-');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanEmail = v => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const validEmail = v => v.length <= 200 && EMAIL_RE.test(v);
const validPassword = v => typeof v === 'string' && v.length >= 8 && v.length <= 200;
const MAX_FAILS = 8;                // mislukte inlogpogingen voordat we even pauzeren
const LOCK_MS = 15 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* Accounts: gebruikers, sessies, uitnodiging en de Claude-sleutel     */
/* ------------------------------------------------------------------ */

export class Accounts extends DurableObject {
  get db() { return this.ctx.storage; }
  pub(user) { return { id: user.id, name: user.name, email: user.email, role: user.role }; }

  async newSession(uid) {
    const token = randomId(32);
    await this.db.put('session:' + (await sha256(token)), { uid, t: Date.now() });
    return token;
  }
  async dropSessions(uid, keep) {
    const all = await this.db.list({ prefix: 'session:' });
    const gone = [...all].filter(([key, s]) => s.uid === uid && key !== keep).map(([key]) => key);
    for (let i = 0; i < gone.length; i += 100) await this.db.delete(gone.slice(i, i + 100));
  }
  async owner(uid) {
    const user = await this.db.get('user:' + uid);
    return user && user.role === 'owner' ? user : null;
  }

  async ownerId() { return (await this.db.get('owner')) || null; }
  async status() {
    return { setup: !!(await this.db.get('owner')) };
  }

  async register({ email, name, password, invite }) {
    const config = (await this.db.get('config')) || null;
    if ((await this.db.get('owner')) && !(config && typeof invite === 'string' && invite.trim().toLowerCase() === config.invite)) return { error: 'bad_invite' };
    if (await this.db.get('email:' + email)) return { error: 'email_taken' };

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPassword(password, salt);

    // Vanaf hier alleen opslag: niemand kan er tussendoor komen.
    const hasOwner = !!(await this.db.get('owner'));
    if (hasOwner && !config) return { error: 'bad_invite' };
    if (await this.db.get('email:' + email)) return { error: 'email_taken' };
    const user = { id: randomId(9), email, name, salt, hash, role: hasOwner ? 'member' : 'owner', created: Date.now() };
    const writes = { ['user:' + user.id]: user, ['email:' + email]: user.id };
    if (!hasOwner) { writes.owner = user.id; writes.config = { invite: readableCode(3) }; }
    await this.db.put(writes);
    return { token: await this.newSession(user.id), user: this.pub(user) };
  }

  async login({ email, password }) {
    const failKey = 'fail:' + email;
    const fails = await this.db.get(failKey);
    if (fails && fails.n >= MAX_FAILS && Date.now() - fails.t < LOCK_MS) return { error: 'too_many' };
    const uid = await this.db.get('email:' + email);
    const user = uid ? await this.db.get('user:' + uid) : null;
    const hash = await hashPassword(password, user ? user.salt : new Uint8Array(16));
    if (!user || !sameBytes(hash, user.hash)) {
      const again = await this.db.get(failKey);
      const fresh = again && Date.now() - again.t < LOCK_MS;
      await this.db.put(failKey, { n: fresh ? again.n + 1 : 1, t: fresh ? again.t : Date.now() });
      return { error: 'bad_login' };
    }
    await this.db.delete(failKey);
    return { token: await this.newSession(user.id), user: this.pub(user) };
  }

  async auth(tokenHash) {
    const session = await this.db.get('session:' + tokenHash);
    const user = session ? await this.db.get('user:' + session.uid) : null;
    if (!user) return null;
    const config = await this.db.get('config');
    return { ...this.pub(user), ai: !!(config && config.apiKey) };
  }
  async logout(tokenHash) { await this.db.delete('session:' + tokenHash); }

  async changePassword(uid, tokenHash, oldPassword, newPassword) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    if (!sameBytes(await hashPassword(oldPassword, user.salt), user.hash)) return { error: 'bad_login' };
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPassword(newPassword, salt);
    await this.db.put('user:' + uid, { ...user, salt, hash });
    await this.dropSessions(uid, 'session:' + tokenHash);      // andere apparaten loggen uit
    return { ok: true };
  }

  // Het e-mailadres is alleen de inlognaam. Sessies blijven geldig.
  async changeEmail(uid, password, email) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    if (!sameBytes(await hashPassword(password, user.salt), user.hash)) return { error: 'bad_login' };
    // Vanaf hier alleen opslag: niemand kan er tussendoor komen.
    const now = await this.db.get('user:' + uid);
    if (!now) return { error: 'need_login' };
    const holder = await this.db.get('email:' + email);
    if (holder && holder !== uid) return { error: 'email_taken' };
    if (now.email !== email) {
      await this.db.delete(['email:' + now.email, 'fail:' + now.email]);
      await this.db.put({ ['email:' + email]: uid, ['user:' + uid]: { ...now, email } });
    }
    return { user: this.pub({ ...now, email }) };
  }

  async removeUser(user) {
    await this.dropSessions(user.id);
    await this.db.delete(['user:' + user.id, 'email:' + user.email, 'fail:' + user.email]);
    if (user.hook) await this.db.delete('hook:' + user.hook);
    if (user.reader) await this.db.delete('reader:' + user.reader);
  }

  /* Koppellink voor Apple Health: alleen de hash wordt bewaard. */
  async hookStatus(uid) {
    const user = await this.db.get('user:' + uid);
    return { active: !!(user && user.hook), created: (user && user.hookAt) || null };
  }
  async hookCreate(uid) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    const token = randomId(33);
    const hash = await sha256(token);
    if (user.hook) await this.db.delete('hook:' + user.hook);
    await this.db.put({ ['hook:' + hash]: uid, ['user:' + uid]: { ...user, hook: hash, hookAt: Date.now() } });
    return { token };
  }
  async hookRevoke(uid) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    if (user.hook) await this.db.delete('hook:' + user.hook);
    const { hook, hookAt, ...rest } = user;
    await this.db.put('user:' + uid, rest);
    return { ok: true };
  }
  async hookUser(hash) {
    const uid = await this.db.get('hook:' + hash);
    return uid && (await this.db.get('user:' + uid)) ? uid : null;
  }

  /* Leessleutel voor het dashboard: geeft alleen dagtotalen, en ook hier wordt alleen de hash bewaard. */
  async readerStatus(uid) {
    const user = await this.db.get('user:' + uid);
    return { active: !!(user && user.reader), created: (user && user.readerAt) || null };
  }
  async readerCreate(uid) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    const key = 'eton-lees-' + randomId(33);
    const hash = await sha256(key);
    if (user.reader) await this.db.delete('reader:' + user.reader);
    await this.db.put({ ['reader:' + hash]: uid, ['user:' + uid]: { ...user, reader: hash, readerAt: Date.now() } });
    return { key };
  }
  async readerRevoke(uid) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    if (user.reader) await this.db.delete('reader:' + user.reader);
    const { reader, readerAt, ...rest } = user;
    await this.db.put('user:' + uid, rest);
    return { ok: true };
  }
  async readerUser(hash) {
    const uid = await this.db.get('reader:' + hash);
    return uid && (await this.db.get('user:' + uid)) ? uid : null;
  }

  async deleteAccount(uid, password) {
    const user = await this.db.get('user:' + uid);
    if (!user) return { error: 'need_login' };
    if (user.role === 'owner') return { error: 'owner_stays' };
    if (!sameBytes(await hashPassword(password, user.salt), user.hash)) return { error: 'bad_login' };
    await this.removeUser(user);
    return { ok: true };
  }

  // Telt de berekeningen per persoon en in totaal, en geeft de Claude-sleutel mee.
  async spend(uid, day, userLimit, totalLimit) {
    const mine = 'n:' + day + ':' + uid, all = 'n:' + day + ':all';
    const counts = await this.db.get([mine, all]);
    const total = counts.get(all);
    if (total === undefined) {                                   // nieuwe dag: oude tellers opruimen
      const old = [...(await this.db.list({ prefix: 'n:' })).keys()].filter(k => !k.startsWith('n:' + day + ':'));
      for (let i = 0; i < old.length; i += 100) await this.db.delete(old.slice(i, i + 100));
    }
    if ((counts.get(mine) || 0) >= userLimit || (total || 0) >= totalLimit) return { error: 'daily_limit' };
    await this.db.put({ [mine]: (counts.get(mine) || 0) + 1, [all]: (total || 0) + 1 });
    const config = await this.db.get('config');
    return { ok: true, key: (config && config.apiKey) || '', model: (config && config.model) || '' };
  }

  // Herstel voor de beheerder, alleen met een eenmalige code die bij Cloudflare is gezet.
  // Zonder wachtwoord: alleen laten zien om welk account het gaat.
  async recover(codeHash, password) {
    if (await this.db.get('used:' + codeHash)) return { error: 'bad_code' };
    const uid = await this.db.get('owner');
    const user = uid ? await this.db.get('user:' + uid) : null;
    if (!user) return { error: 'bad_code' };
    if (password == null) return { user: this.pub(user) };
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPassword(password, salt);
    await this.db.put({ ['user:' + uid]: { ...user, salt, hash }, ['used:' + codeHash]: Date.now() });
    await this.dropSessions(uid);
    await this.db.delete('fail:' + user.email);
    return { token: await this.newSession(uid), user: this.pub(user) };
  }

  /* Beheer */
  async admin(uid) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const config = (await this.db.get('config')) || {};
    const users = [...(await this.db.list({ prefix: 'user:' })).values()];
    users.sort((a, b) => a.created - b.created);
    return {
      invite: config.invite || '',
      keyHint: config.apiKey ? '…' + config.apiKey.slice(-4) : '',
      model: config.model || '',
      members: users.map(u => ({ ...this.pub(u), created: u.created })),
    };
  }
  async setKey(uid, key) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const config = (await this.db.get('config')) || {};
    await this.db.put('config', { ...config, apiKey: key });
    return { ok: true, keyHint: key ? '…' + key.slice(-4) : '' };
  }
  async setModel(uid, model) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const config = (await this.db.get('config')) || {};
    await this.db.put('config', { ...config, model });
    return { ok: true, model };
  }
  async newInvite(uid) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const config = (await this.db.get('config')) || {};
    const invite = readableCode(3);
    await this.db.put('config', { ...config, invite });
    return { invite };
  }
  async removeMember(uid, targetId) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const target = await this.db.get('user:' + targetId);
    if (!target) return { error: 'not_found' };
    if (target.role === 'owner') return { error: 'owner_stays' };
    await this.removeUser(target);
    return { ok: true };
  }
  async resetPassword(uid, targetId) {
    if (!(await this.owner(uid))) return { error: 'forbidden' };
    const target = await this.db.get('user:' + targetId);
    if (!target || target.role === 'owner') return { error: 'not_found' };
    const password = readableCode(3);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await hashPassword(password, salt);
    await this.db.put('user:' + targetId, { ...target, salt, hash });
    await this.dropSessions(targetId);
    await this.db.delete('fail:' + target.email);
    return { password };
  }
}

const accounts = env => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('main'));

async function readJson(request) {
  try { const body = await request.json(); return body && typeof body === 'object' ? body : {}; } catch { return null; }
}
const reply = (out, failStatus = 400) => json(out, out && out.error ? failStatus : 200);

async function handleRegister(request, env) {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const email = cleanEmail(body.email);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
  if (!validEmail(email)) return json({ error: 'bad_email' }, 400);
  if (!name) return json({ error: 'bad_name' }, 400);
  if (!validPassword(body.password)) return json({ error: 'bad_password' }, 400);
  const out = await accounts(env).register({ email, name, password: body.password, invite: body.invite });
  return reply(out, out.error === 'bad_invite' ? 403 : 409);
}

async function handleLogin(request, env) {
  const body = await readJson(request);
  if (!body) return json({ error: 'bad_json' }, 400);
  const email = cleanEmail(body.email);
  if (!validEmail(email) || typeof body.password !== 'string' || !body.password || body.password.length > 200) return json({ error: 'bad_login' }, 401);
  const out = await accounts(env).login({ email, password: body.password });
  const res = reply(out, out.error === 'too_many' ? 429 : 401);
  // De beheerder is daarmee ook ingelogd in het dashboard en de andere apps. Anderen hebben daar geen toegang.
  if (env.COOKIE_DOMAIN && out.token && out.user?.role === 'owner') res.headers.append('Set-Cookie', sharedCookie(env.COOKIE_DOMAIN, out.token, SHARED_SECONDS));
  return res;
}

// Is er al ingelogd in een van de andere apps, dan geeft dit de sessie aan de pagina, zodat inloggen niet nog eens hoeft.
// Alleen voor een aanroep vanaf deze site zelf; een andere site kan het antwoord toch al niet lezen.
async function handleSharedSession(request, env, url) {
  const token = env.COOKIE_DOMAIN && request.headers.get('origin') === url.origin ? sharedToken(request.headers.get('cookie')) : '';
  const user = token ? await accounts(env).auth(await sha256(token)) : null;
  if (!user) return json({ error: 'need_login' }, 401);
  const { ai, ...who } = user;
  return json({ token, user: who });
}

// Twee soorten herstelcode, allebei eenmalig en met een einddatum:
// - het geheim RECOVERY_CODE bij Cloudflare: "<verloopt op, in ms>.<willekeurige tekens>";
// - RECOVERY_HASH in wrangler.jsonc: "<verloopt op, in ms>.<SHA-256 van de code, base64url>". Die mag
//   openbaar zijn, zolang de code zelf lang en willekeurig is (24 tekens) en nergens in de repo staat.
async function handleRecover(request, env) {
  const body = await readJson(request);
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  const secret = env.RECOVERY_CODE || '';
  const expires = parseInt(secret.split('.')[0], 10) || 0;
  const digest = text => crypto.subtle.digest('SHA-256', enc.encode(text));
  const bySecret = secret.length >= 30 && code.length <= 200 && expires > Date.now() && sameBytes(await digest(code), await digest(secret));
  const [until, hash = ''] = (env.RECOVERY_HASH || '').split('.');
  const byHash = hash.length === 43 && code.length >= 20 && code.length <= 200 && Number(until) > Date.now()
    && sameBytes(await digest(await sha256(code)), await digest(hash));
  if (!bySecret && !byHash) return json({ error: 'bad_code' }, 403);
  if (body.password != null && !validPassword(body.password)) return json({ error: 'bad_password' }, 400);
  return reply(await accounts(env).recover(await sha256(code), body.password ?? null), 403);
}

// De keuze van de beheerder gaat voor; anders de instelling uit wrangler.jsonc.
const modelFor = (env, chosen) => (MODELS.includes(chosen) ? chosen : env.CLAUDE_MODEL || DEFAULT_MODEL);

async function handleAdmin(request, env, url, user) {
  if (user.role !== 'owner') return json({ error: 'forbidden' }, 403);
  const path = url.pathname.slice('/api/admin'.length);
  const dir = accounts(env);
  if (path === '' && request.method === 'GET') {
    const out = await dir.admin(user.id);
    if (env.ANTHROPIC_API_KEY) out.keyHint = 'ingesteld bij Cloudflare';
    if (!out.error) out.model = modelFor(env, out.model);
    return reply(out, 403);
  }
  if (path === '/key' && request.method === 'POST') {
    const body = await readJson(request);
    const key = typeof body?.key === 'string' ? body.key.trim() : '';
    if (!/^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(key)) return json({ error: 'bad_key' }, 400);
    try {
      // Eén gratis aanroep om te zien of Claude de sleutel accepteert.
      await new Anthropic({ apiKey: key, baseURL: env.ANTHROPIC_BASE_URL || undefined, maxRetries: 1, timeout: 20_000 }).models.list({ limit: 1 });
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return json({ error: 'bad_key' }, 400);
      console.error('Sleutel kon niet worden gecontroleerd:', error?.message || error);
    }
    return reply(await dir.setKey(user.id, key), 403);
  }
  if (path === '/model' && request.method === 'POST') {
    const body = await readJson(request);
    if (!MODELS.includes(body?.model)) return json({ error: 'bad_model' }, 400);
    return reply(await dir.setModel(user.id, body.model), 403);
  }
  if (path === '/invite' && request.method === 'POST') return reply(await dir.newInvite(user.id), 403);
  const member = path.match(/^\/members\/([A-Za-z0-9_-]{6,40})(\/password)?$/);
  if (member && !member[2] && request.method === 'DELETE') {
    const out = await dir.removeMember(user.id, member[1]);
    if (out.ok) await diary(env, member[1]).wipe();
    return reply(out, 400);
  }
  if (member && member[2] && request.method === 'POST') return reply(await dir.resetPassword(user.id, member[1]), 400);
  return json({ error: 'not_found' }, 404);
}

/* ------------------------------------------------------------------ */
/* Opslag: per gebruiker één Durable Object met het hele dagboek       */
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
  async wipe() {
    await this.ctx.storage.deleteAll();
  }
  // Wegingen uit Apple Health. Een weging die al zo bekend is, krijgt geen nieuwe tijd,
  // zodat de app hem niet opnieuw overneemt (ook niet als je hem in de app hebt gewist).
  // `moves` is er alleen bij Health Auto Export: dagtotalen en trainingen.
  async importHealth(list, moves) {
    const now = Date.now();
    const doc = { weights: [], ...(await this.ctx.storage.get('health')) };
    const byDate = new Map(doc.weights.map(w => [w.d, w]));
    let added = 0, changed = 0;
    for (const { d, kg } of list) {
      const old = byDate.get(d);
      if (old && old.kg === kg) continue;
      if (old) changed++; else added++;
      byDate.set(d, { d, kg, t: now });
    }
    const weights = [...byDate.values()].sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-KEEP_DAYS);
    const next = { ...doc, u: now, weights };
    if (moves) {
      next.days = mergeDays(doc.days, moves.days);
      next.workouts = mergeWorkouts(doc.workouts, moves.workouts);
      next.auto = now;
    } else next.last = now;      // hiermee bepaalt de Opdracht of hij even kan overslaan
    await this.ctx.storage.put('health', next);
    return { added, changed, latest: weights.length ? weights[weights.length - 1] : null };
  }
}

const diary = (env, uid) => env.STORE.get(env.STORE.idFromName('u:' + uid));

async function handleStore(request, env, url, user) {
  const mine = diary(env, user.id);
  const key = decodeURIComponent(url.pathname.slice('/api/store'.length).replace(/^\//, ''));
  if (!key) {
    if (request.method !== 'GET') return json({ error: 'method' }, 405);
    const since = url.searchParams.get('since') || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return json({ error: 'bad_since' }, 400);
    return json({ docs: await mine.daysSince(since) });
  }
  if (!KEY_RE.test(key)) return json({ error: 'bad_key' }, 400);
  if (request.method === 'GET') return json({ doc: await mine.read(key) });
  if (request.method === 'DELETE') { await mine.remove(key); return json({ ok: true }); }
  if (key === 'health') return json({ error: 'method' }, 405);    // alleen de koppeling schrijft hier
  if (request.method === 'PUT') {
    const raw = await request.text();
    if (raw.length > MAX_DOC) return json({ error: 'too_large' }, 413);
    let doc;
    try { doc = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return json({ error: 'bad_json' }, 400);
    await mine.write(key, doc);
    return json({ ok: true });
  }
  return json({ error: 'method' }, 405);
}

/* ------------------------------------------------------------------ */
/* Apple Health: Health Auto Export of de Opdracht stuurt gegevens     */
/* ------------------------------------------------------------------ */

const MONTHS = { jan: 1, feb: 2, mrt: 3, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dec: 12 };
const pad2 = n => String(n).padStart(2, '0');
function dateKey(y, m, d) {
  y = +y; m = +m; d = +d;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 ? y + '-' + pad2(m) + '-' + pad2(d) : null;
}
// Vindt een datum in een regel: 2026-12-12, 12-12-2026, 12/12/2026 of 12 dec. 2026.
function findDate(text) {
  let m = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return { key: dateKey(m[1], m[2], m[3]), end: m.index + m[0].length };
  m = text.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return { key: dateKey(m[3], m[2], m[1]), end: m.index + m[0].length };
  m = text.match(/(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})/i);
  if (m && MONTHS[m[2].toLowerCase()]) return { key: dateKey(m[3], MONTHS[m[2].toLowerCase()], m[1]), end: m.index + m[0].length };
  return null;
}
// Eén regel per weging, zoals "2026-12-12;82,3" of "12 dec. 2026 om 08:01 82,3 kg".
function parseWeightLines(text) {
  const out = [];
  for (const line of String(text).split(/[\r\n]+/)) {
    const date = findDate(line);
    if (!date || !date.key) continue;
    const rest = line.slice(date.end).replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ');
    const nums = rest.match(/\d+(?:[.,]\d+)?/g);
    if (!nums) continue;
    let kg = parseFloat(nums[nums.length - 1].replace(',', '.'));
    if (/\b(lb|lbs|pond)\b/i.test(rest)) kg *= 0.45359237;
    out.push({ d: date.key, kg });
  }
  return out;
}
function cleanWeights(list, keep = 60) {
  const byDate = new Map();
  for (const { d, kg } of list) {
    if (!Number.isFinite(kg) || kg < 30 || kg > 300) continue;
    if (!byDate.has(d)) byDate.set(d, Math.round(kg * 10) / 10);   // per dag telt de eerste: de ochtendweging
  }
  return [...byDate].map(([d, kg]) => ({ d, kg })).sort((a, b) => (a.d < b.d ? -1 : 1)).slice(-keep);
}

async function importAutoExport(env, uid, body) {
  const { weights, days, workouts } = parseAutoExport(body);
  const list = cleanWeights(weights, KEEP_DAYS);
  const out = await diary(env, uid).importHealth(list, { days, workouts });
  return { ok: true, wegingen: list.length, dagen: Object.keys(days).length, trainingen: workouts.length, added: out.added, changed: out.changed };
}

// Bij het vaste adres zit de sleutel in de header, bij een koppellink in het adres zelf.
async function handleHealthHook(request, env, token, badKey = 403) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  const uid = await accounts(env).hookUser(await sha256(token));
  if (!uid) return json({ error: 'bad_link', melding: 'Deze koppellink werkt niet meer. Maak een nieuwe in Voeding bij Doelen.' }, badKey);
  const raw = await request.text();
  if (raw.length > MAX_HEALTH) return json({ error: 'too_large', melding: 'Te veel gegevens in één keer. Zet Summarize Data aan en Include Route Data uit, of kies een kortere periode.' }, 413);
  let body = null;
  try { body = JSON.parse(raw); } catch { /* ook platte tekst is goed */ }
  if (isAutoExport(body)) return json(await importAutoExport(env, uid, body));
  let found = [];
  if (body && typeof body === 'object') {
    // De Opdracht stuurt twee lijsten, regel voor regel bij elkaar: datums en waarden.
    if (typeof body.datums === 'string' && typeof body.waarden === 'string') {
      const dates = body.datums.split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
      const values = body.waarden.split(/[\r\n]+/).map(x => x.trim()).filter(Boolean);
      if (dates.length === values.length) body.gewicht = dates.map((d, i) => d + ';' + values[i]).join('\n');
      else return json({ ok: false, error: 'bad_lists', melding: 'Voeding: de datums en waarden uit Apple Health passen niet bij elkaar.' }, 400);
    }
    const field = body.gewicht ?? body.weight ?? body.weights;
    if (Array.isArray(field)) found = parseWeightLines(field.map(String).join('\n'));
    else if (field != null) found = parseWeightLines(field);
  } else found = parseWeightLines(raw);
  const weights = cleanWeights(found);
  // De Opdracht stuurt 'invoer' mee: alleen bij "nu" (de knop in Eton) hoort er een melding terug.
  // Zonder melding blijft de Opdracht stil; zo heeft hij zelf geen tekstvergelijking nodig.
  const quiet = body && typeof body.invoer === 'string' && !/nu/i.test(body.invoer);
  const say = o => { if (quiet) delete o.melding; return json(o); };
  if (!weights.length) return say({ ok: true, added: 0, changed: 0, melding: 'Geen gewicht gevonden om over te nemen.' });
  const out = await diary(env, uid).importHealth(weights);
  const fmtKg = kg => String(kg).replace('.', ',');
  const melding = out.added || out.changed
    ? 'Voeding: ' + (out.added + out.changed) + (out.added + out.changed === 1 ? ' weging' : ' wegingen') + ' overgenomen. Laatste: ' + fmtKg(out.latest.kg) + ' kg.'
    : 'Voeding is al bij. Laatste: ' + fmtKg(out.latest.kg) + ' kg.';
  return say({ ok: true, added: out.added, changed: out.changed, melding });
}

// De Opdracht vraagt eerst of een overdracht nodig is. Antwoord "ja" of "nee", als platte tekst.
// Met invoer=nu (de knop in Eton) altijd ja; anders nee als de vorige overdracht recent was.
async function handleHealthNeeded(request, env, url, token) {
  const text = body => new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  if (request.method !== 'GET') return json({ error: 'method' }, 405);
  const uid = await accounts(env).hookUser(await sha256(token));
  if (!uid) return text('nee');
  if ((url.searchParams.get('invoer') || '').trim().toLowerCase() === 'nu') return text('ja');
  const doc = await diary(env, uid).read('health');
  return text(doc && doc.last && Date.now() - doc.last < HEALTH_PAUSE ? 'nee' : 'ja');
}

async function handleHealthLink(request, env, user) {
  const dir = accounts(env);
  if (request.method === 'GET') {
    const out = await dir.hookStatus(user.id);
    const doc = await diary(env, user.id).read('health');
    const latest = doc && doc.weights?.length ? doc.weights[doc.weights.length - 1] : null;
    const days = Object.keys(doc?.days || {}), workouts = doc?.workouts || [];
    return json({
      ...out, last: doc?.last || null, auto: doc?.auto || null, latest,
      lastDay: days.length ? { d: days[days.length - 1], ...doc.days[days[days.length - 1]] } : null,
      lastWorkout: workouts[workouts.length - 1] || null,
    });
  }
  if (request.method === 'POST') return reply(await dir.hookCreate(user.id), 401);
  if (request.method === 'DELETE') return reply(await dir.hookRevoke(user.id), 401);
  return json({ error: 'method' }, 405);
}

// Het dashboard haalt hier dagtotalen op. De leessleutel kan niets wijzigen en geeft geen maaltijden.
async function handleTotals(request, env, url) {
  if (request.method !== 'GET') return json({ error: 'method' }, 405);
  const key = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const uid = key && key.length <= 100 ? await accounts(env).readerUser(await sha256(key)) : null;
  if (!uid) return json({ error: 'bad_key' }, 401);
  return totalsSince(env, uid, url);
}
async function totalsSince(env, uid, url) {
  const since = url.searchParams.get('since') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return json({ error: 'bad_since' }, 400);
  const mine = diary(env, uid);
  const [docs, profile, health] = await Promise.all([mine.daysSince(since), mine.read('profile'), mine.read('health')]);
  return json(dayTotals(docs, profile, health, since));
}
async function handleReadLink(request, env, user) {
  const dir = accounts(env);
  if (request.method === 'GET') return json(await dir.readerStatus(user.id));
  if (request.method === 'POST') return reply(await dir.readerCreate(user.id), 401);
  if (request.method === 'DELETE') return reply(await dir.readerRevoke(user.id), 401);
  return json({ error: 'method' }, 405);
}

// Voor de andere apps van de beheerder, zoals het dashboard. Alleen een Worker in hetzelfde
// Cloudflare-account met een binding op deze ingang komt hier; via internet is hij niet te bereiken.
// Daarom is er geen sleutel nodig. Het gaat altijd om de gegevens van de beheerder.
export class Apps extends WorkerEntrypoint {
  async fetch(request) {
    const url = new URL(request.url), route = request.method + ' ' + url.pathname;
    const uid = await accounts(this.env).ownerId();
    if (!uid) return json({ error: 'no_owner' }, 409);
    if (route === 'GET /totals') return totalsSince(this.env, uid, url);
    if (route === 'POST /health') {                  // een levering van Health Auto Export, doorgegeven door het dashboard
      const raw = await request.text();
      if (raw.length > MAX_HEALTH) return json({ error: 'too_large' }, 413);
      let body = null;
      try { body = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { /* hieronder afgewezen */ }
      if (!isAutoExport(body)) return json({ error: 'bad_json' }, 400);
      return json(await importAutoExport(this.env, uid, body));
    }
    return json({ error: 'not_found' }, 404);
  }
}

// Eén berekening afboeken: per persoon en in totaal is er een daglimiet.
async function spend(env, user) {
  const day = new Date().toISOString().slice(0, 10);
  return accounts(env).spend(user.id, day, parseInt(env.USER_DAILY_LIMIT, 10) || 100, parseInt(env.DAILY_AI_LIMIT, 10) || 300);
}

/* ------------------------------------------------------------------ */
/* Claude                                                              */
/* ------------------------------------------------------------------ */

async function handleAi(request, env, user) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!env.ANTHROPIC_API_KEY && !user.ai) return json({ error: 'not_configured' }, 503);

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

  const spent = await spend(env, user);
  if (spent.error) return json({ error: spent.error }, 429);
  const apiKey = env.ANTHROPIC_API_KEY || spent.key;
  if (!apiKey) return json({ error: 'not_configured' }, 503);

  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } });
  content.push({ type: 'text', text: prompt });

  const model = modelFor(env, spent.model);
  const params = {
    model,
    max_tokens: 8000,
    // Korte, routinematige vraag: weinig denkwerk houdt het snel.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMAS[task] } },
    messages: [{ role: 'user', content }],
  };
  const client = new Anthropic({
    apiKey,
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

async function handleTranscribe(request, env, user) {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!env.AI) return json({ error: 'not_configured' }, 503);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const audio = body?.audio;
  if (typeof audio !== 'string' || !audio.length || audio.length > MAX_AUDIO) return json({ error: 'bad_audio' }, 400);

  const spent = await spend(env, user);
  if (spent.error) return json({ error: spent.error }, 429);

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
    const path = url.pathname;
    if (!path.startsWith('/api/')) return new Response('Niet gevonden', { status: 404 });
    const method = request.method;

    // Zonder inloggen bereikbaar
    if (path === '/api/status' && method === 'GET') return json({ ok: true, ...(await accounts(env).status()) });
    if (path === '/api/register' && method === 'POST') return handleRegister(request, env);
    if (path === '/api/login' && method === 'POST') return handleLogin(request, env);
    if (path === '/api/session' && method === 'POST') return handleSharedSession(request, env, url);
    if (path === '/api/recover' && method === 'POST') return handleRecover(request, env);
    const hook = path.match(HOOK_RE);
    if (hook) return hook[2] ? handleHealthNeeded(request, env, url, hook[1]) : handleHealthHook(request, env, hook[1]);

    if (HOOK_ADDRESS.test(path)) {
      const key = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
      return handleHealthHook(request, env, key.slice(0, 100), 401);
    }

    if (path === '/api/totals') return handleTotals(request, env, url);

    // Al het andere vraagt een geldige sessie
    const header = request.headers.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token || token.length > 100) return json({ error: 'need_login' }, 401);
    const tokenHash = await sha256(token);
    const user = await accounts(env).auth(tokenHash);
    if (!user) return json({ error: 'need_login' }, 401);

    if (path === '/api/me' && method === 'GET') {
      const { ai, ...who } = user;
      return json({ user: who, ai: ai || !!env.ANTHROPIC_API_KEY, speech: !!env.AI });
    }
    if (path === '/api/logout' && method === 'POST') {
      await accounts(env).logout(tokenHash);
      const res = json({ ok: true });
      if (env.COOKIE_DOMAIN) res.headers.append('Set-Cookie', sharedCookie(env.COOKIE_DOMAIN, '', 0));   // uitloggen geldt voor alle apps
      return res;
    }
    if (path === '/api/password' && method === 'POST') {
      const body = await readJson(request);
      if (!body || typeof body.old !== 'string' || body.old.length > 200) return json({ error: 'bad_login' }, 400);
      if (!validPassword(body.new)) return json({ error: 'bad_password' }, 400);
      return reply(await accounts(env).changePassword(user.id, tokenHash, body.old, body.new), 400);
    }
    if (path === '/api/email' && method === 'POST') {
      const body = await readJson(request);
      const email = cleanEmail(body?.email);
      if (!body || typeof body.password !== 'string' || body.password.length > 200) return json({ error: 'bad_login' }, 400);
      if (!validEmail(email)) return json({ error: 'bad_email' }, 400);
      return reply(await accounts(env).changeEmail(user.id, body.password, email), 400);
    }
    if (path === '/api/account' && method === 'DELETE') {
      const body = await readJson(request);
      if (!body || typeof body.password !== 'string' || body.password.length > 200) return json({ error: 'bad_login' }, 400);
      const out = await accounts(env).deleteAccount(user.id, body.password);
      if (out.ok) await diary(env, user.id).wipe();
      return reply(out, 400);
    }
    if (path === '/api/admin' || path.startsWith('/api/admin/')) return handleAdmin(request, env, url, user);
    if (path === '/api/health-link') return handleHealthLink(request, env, user);
    if (path === '/api/read-link') return handleReadLink(request, env, user);
    if (path === '/api/ai') return handleAi(request, env, user);
    if (path === '/api/transcribe') return handleTranscribe(request, env, user);
    if (path === '/api/store' || path.startsWith('/api/store/')) return handleStore(request, env, url, user);
    return json({ error: 'not_found' }, 404);
  },
};
