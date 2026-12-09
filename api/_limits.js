// Shared helpers: daily per-visitor limits and saving, using the Upstash database.
// Files starting with "_" in the api folder are helpers, not pages, so Vercel doesn't serve this one.
// Limits can be changed in Vercel Environment Variables (numbers per visitor per day):
//   LIMIT_LOBBY, LIMIT_SECTION, LIMIT_DOUBLE, LIMIT_MORE, LIMIT_ASK, LIMIT_FOUNDER, LIMIT_BATTLE,
//   LIMIT_GUESS, LIMIT_DECADE, LIMIT_LOST, LIMIT_VOICE

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

const DEFAULTS = { voice: 300, lobby: 40, section: 150, double: 25, more: 60, ask: 30, founder: 40, battle: 15, guess: 30, decade: 20, lost: 10 };

async function kv(cmd) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const r = await fetch(KV_URL, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) return null;
    return (await r.json()).result;
  } catch (e) { return null; }
}
async function kvGet(key) { const v = await kv(['GET', key]); if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function kvSet(key, val, seconds) {
  if (seconds) await kv(['SET', key, JSON.stringify(val), 'EX', String(seconds)]);
  else await kv(['SET', key, JSON.stringify(val)]);
}

function visitor(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.headers['x-real-ip'] || 'unknown';
}

function isAdmin(body) {
  return !!(process.env.ADMIN_KEY && body && body.adminKey && body.adminKey === process.env.ADMIN_KEY);
}

const MESSAGES = {
  voice: "You've reached today's limit for spoken narration. Everything still works as text.",
  lobby: "You've reached today's limit for new industry histories. Ones already opened still load instantly, or come back tomorrow.",
  section: "You've reached today's limit for new exhibits. Ones already opened still load instantly, or come back tomorrow.",
  double: "You've reached today's limit for Double Reports. Come back tomorrow for more.",
  more: "You've reached today's limit for Tell Me More. Come back tomorrow for more.",
  ask: "You've reached today's limit for questions. Come back tomorrow to ask more.",
  founder: "The founder has to get back to work for today. Come back tomorrow to keep talking.",
  battle: "You've reached today's limit for Business Battles. Come back tomorrow for more.",
  guess: "You've reached today's limit for Guess the Business. Come back tomorrow for more.",
  decade: "You've reached today's limit for new decades. Come back tomorrow for more.",
  lost: "You've reached today's limit for Brands We Lost. Come back tomorrow for more."
};

// Returns null when allowed, or a friendly message when the visitor is over today's limit.
async function overLimit(req, body, bucket) {
  if (isAdmin(body)) return null;
  if (!KV_URL || !KV_TOKEN) return null; // no database connected: no limits
  const envName = 'LIMIT_' + bucket.toUpperCase();
  const max = parseInt(process.env[envName] || DEFAULTS[bucket], 10);
  if (!max || max < 0) return null;
  const day = new Date().toISOString().slice(0, 10);
  const key = `bhm:lim:${bucket}:${visitor(req)}:${day}`;
  const n = await kv(['INCR', key]);
  if (n === 1) await kv(['EXPIRE', key, '90000']);
  if (n !== null && n > max) return MESSAGES[bucket] || 'Daily limit reached. Please come back tomorrow.';
  return null;
}

module.exports = { kv, kvGet, kvSet, overLimit, isAdmin };
