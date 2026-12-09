// The Business History Museum voices: ElevenLabs text-to-speech for the curator (Listen) and Meet the Founder.
// Env: ELEVENLABS_API_KEY (needed for voices; without it the meeting runs as text only)
// Optional: ELEVENLABS_MODEL, LIMIT_VOICE (spoken lines per visitor per day, default 300)
// Only the museum's own text is sent here. No visitor audio ever reaches this server.

const { overLimit } = require('./_limits');
const lwGate = require('./_lwgate');

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];
function originOk(req) {
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return false;
  let host = '';
  try { host = new URL(src).hostname; } catch (e) { return false; }
  const ownHost = (req.headers.host || '').split(':')[0];
  if (host === ownHost) return true;
  return ALLOWED_DOMAINS.some(d => host === d || host.endsWith('.' + d));
}

// Good adult voices. The page rotates them across the seats, mixing men and women.
const VOICES = {
  m1: 'nPczCjzI2devNBz1zQrb', // Brian - deep, resonant
  m2: 'fIoDqeVKE9jI9AGvEvZU', // CJ - articulate, precise
  m3: 'iP95p4xoKVk53GoZ742B', // Chris - down-to-earth
  m4: 'pqHfZKP75CvOlQylNhV4', // Bill - wise, mature
  m5: 'cjVigY5qzO86Huf0OWal', // Eric - smooth, trustworthy
  m6: 'pNInz6obpgDQGcFmaJgB', // Adam - firm, direct
  f1: 'h2OBoQqre8SPfGehinER', // Melanie - confident, trustworthy
  f2: 'bmAn0TLASQN7ctGBMHgN', // Bennett - clear, warm, reliable
  f3: '5MxhuJFpo9hpzbxa88y6', // Megan - crisp, clean
  f4: 'rCuVrCHOUMY3OwyJBJym', // Maryanne - clear, smooth
  f5: 'XrExE9yKIg1WjnnlVkGX', // Matilda - knowledgeable, professional
  f6: 'VUGQSU6BSEjkbudnJbOj'  // Emily - confident corporate professional
};
// Each personality gets its own delivery: lower stability = more expressive.
const STYLE = {
  'Adaptable':        { stability: 0.5,  style: 0.35, speed: 1.0 },
  'Analytical':       { stability: 0.62, style: 0.2,  speed: 0.98 },
  'Budget-Conscious': { stability: 0.6,  style: 0.25, speed: 1.0 },
  'Decisive':         { stability: 0.45, style: 0.45, speed: 1.05 },
  'Detail-Oriented':  { stability: 0.65, style: 0.15, speed: 0.97 },
  'Empathetic':       { stability: 0.55, style: 0.35, speed: 0.96 },
  'Innovative':       { stability: 0.4,  style: 0.5,  speed: 1.04 },
  'Open-Minded':      { stability: 0.52, style: 0.35, speed: 1.0 },
  'Opinionated':      { stability: 0.35, style: 0.6,  speed: 1.06 },
  'Skeptical':        { stability: 0.5,  style: 0.4,  speed: 0.99 },
  'Traditionalist':   { stability: 0.66, style: 0.15, speed: 0.95 },
  'Visionary':        { stability: 0.45, style: 0.5,  speed: 1.0 },
  'Curator':          { stability: 0.6,  style: 0.25, speed: 0.98 },
  'Founder':          { stability: 0.45, style: 0.45, speed: 1.0 }
};
const cache = new Map();

module.exports = async (req, res) => {
  const key = process.env.ELEVENLABS_API_KEY;
  if (req.method === 'GET') return res.json({ voices_on: !!key });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on NuSpark websites.' });
  if (!key) return res.status(501).json({ error: 'voice_off' });
  if (!(await lwGate(req, res, 'business-history-museum'))) return;
  const b = req.body || {};
  const voice = VOICES[b.voice] ? b.voice : 'm1';
  const st = STYLE[b.pers] || STYLE['Curator'];
  const text = String(b.text || '').replace(/<\/?b>/g, '').trim().slice(0, 2400);
  if (!text) return res.status(400).json({ error: 'empty' });
  const ck = voice + '|' + (b.pers || '') + '|' + text;
  if (cache.has(ck)) return res.json(cache.get(ck));
  const lim = await overLimit(req, b, 'voice'); if (lim) return res.status(429).json({ error: lim });
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[voice]}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        text,
        model_id: process.env.ELEVENLABS_MODEL || 'eleven_flash_v2_5',
        voice_settings: { stability: st.stability, similarity_boost: 0.8, style: st.style, speed: st.speed, use_speaker_boost: true }
      })
    });
    if (!r.ok) return res.status(502).json({ error: 'voice_failed' });
    const out = { audio: Buffer.from(await r.arrayBuffer()).toString('base64') };
    if (cache.size > 120) cache.clear();
    cache.set(ck, out);
    return res.json(out);
  } catch (e) {
    return res.status(502).json({ error: 'voice_failed' });
  }
};
