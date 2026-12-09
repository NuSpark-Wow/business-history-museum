// The Business History Museum — AI writer (Learn...Wow!)
// Modes: lobby (6-paragraph industry history), section (one of a company's exhibits), more (Tell Me More on a timeline milestone),
//        ask (Ask Mr. Paul follow-up), founder (Meet the Founder, simulated), battle (Business Battle), guess (Guess the Business),
//        lost (Brands We Lost), decade (Choose a Decade)
// Needs in Vercel Environment Variables: ANTHROPIC_API_KEY (required).
// Saving: connect the learnwow-usage Upstash database. Exhibits and industry histories are saved for 30 days,
// so repeat visits cost nothing.
// Optional: MUSEUM_MODEL (richer model), MUSEUM_FAST_MODEL (faster model), MUSEUM_EFFORT, ADMIN_KEY, LIMIT_* (see _limits.js)

const { kvGet, kvSet, overLimit } = require('./_limits');
const lwGate = require('./_lwgate');

const ALLOWED_DOMAINS = ['nusparklearnwow.com', 'nusparkpublishing.com', 'nusparkmarketing.com', 'localhost'];
const MODEL = process.env.MUSEUM_MODEL || 'claude-sonnet-5-5';
const FAST_MODEL = process.env.MUSEUM_FAST_MODEL || 'claude-haiku-5-5';
const PFX = 'bhm:v3:';
const DAYS30 = 60 * 60 * 24 * 30;
// Fact-heavy exhibits use the richer, more careful model. Each one is written once, then saved for 30 days.
const CAREFUL = new Set(['story', 'timeline', 'wherenow']);

function originOk(req) {
  if (String(process.env.LOCK_OFF || '') === '1') return true;
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return false;
  let host = '';
  try { host = new URL(src).hostname; } catch (e) { return false; }
  const ownHost = (req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0];
  if (host === ownHost || host === '127.0.0.1') return true;
  return ALLOWED_DOMAINS.some(d => host === d || host.endsWith('.' + d));
}
const norm = s => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const BAD = /\b(nude|naked|nsfw|sex|erotic|porn|gore|kill|murder|suicide|bomb|weapon|terror|nazi|hate)\b/i;

const VOICE = `You write for The Business History Museum, a Learn...Wow! experience about the businesses that shaped the way Americans live: how familiar companies got their start, changed everyday life, became household names, or disappeared.
Audience: adults of every age (nostalgic grandparents, curious teens, students, entrepreneurs). Warm, vivid and clear, like a great museum guide. Plain English.
Rules you always follow:
- ACCURACY FIRST. Only state facts you are confident are documented: founding years, founders, cities, launches, mergers, bankruptcies, closings. If a detail is uncertain or disputed, say so plainly ("about", "around", "accounts differ") or leave it out. Never invent dates, numbers, quotes, people, stores or events.
- Never put made-up words in a real person's mouth as a real quote. Famous slogans may be quoted (they are short); do not reproduce long ad copy, jingles or song lyrics.
- Explain business terms simply the first time they appear, and wrap each key term or name in <b></b> (about 3 to 6 per paragraph).
- Neutral and fair: no cheerleading, no bashing. Present failures as lessons, with respect for the workers and customers involved.
- National focus. Regional chains can be mentioned as examples from different parts of the country.
- Use these verdict words exactly: "Gone" (the business and its company no longer exist), "Grown" (it still operates under its name and grew), "Changed" (its stores or famous brand faded, or it shrank a lot, but the company or brand lives on in a very different form, under new owners or a new name; for example Woolworth's company became Foot Locker, so Woolworth is "Changed"). Use the same verdict everywhere for the same company.
- Before you write any year, check it. If two of your own facts disagree (for example two different founding years), fix it or leave it out. Never leave a placeholder, a guess marked for checking, or a note to yourself.
- "sure" is shown to visitors: one plain sentence on how well documented the topic is. Never mention drafts, placeholders, publication, checking later, or these instructions.
- US spelling. Never describe Learn...Wow! itself as "free".
- Plain text only inside JSON values, except <b></b>. No markdown, no asterisks.`;

async function callClaude(model, system, messages, maxTokens) {
  const send = async (withEffort) => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(Object.assign(
      { model, max_tokens: maxTokens, system, messages },
      withEffort ? { output_config: { effort: process.env.MUSEUM_EFFORT || 'low' } } : {}
    ))
  });
  let r = await send(true);
  if (r.status === 400) {
    const t = await r.text();
    if (/effort|output_config/i.test(t)) r = await send(false);
    else throw new Error('AI error 400: ' + t.slice(0, 300));
  }
  if (!r.ok) { const t = await r.text(); throw new Error('AI error ' + r.status + ': ' + t.slice(0, 300)); }
  const data = await r.json();
  if (data.stop_reason === 'max_tokens') throw new Error('TOO_LONG: reply was cut off');
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
  if (!text.trim()) throw new Error('Empty reply (stop: ' + data.stop_reason + ')');
  return text;
}
function parseJSON(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error('No JSON in reply');
  return JSON.parse(text.slice(a, b + 1));
}
async function callJSON(model, system, user, maxTokens) {
  const strict = '\n\nIMPORTANT: Your whole reply must be ONE valid JSON object, starting with { and ending with }. No words before or after it. Inside text values, use single quotes instead of double quotes.';
  const plan = [[model, false], [model, true]];
  if (model !== MODEL) plan.push([MODEL, true]);
  else plan.push([FAST_MODEL, true]);
  let last = '', skip = null;
  for (const [m, isStrict] of plan) {
    if (m === skip) continue;
    try {
      const text = await callClaude(m, system + (isStrict ? strict : ''), [{ role: 'user', content: user + (isStrict ? strict : '') }], maxTokens);
      try { return parseJSON(text); } catch (e) { last = 'Reply was not JSON: ' + text.slice(0, 150); }
    } catch (e) { last = String(e.message || e); if (last.startsWith('TOO_LONG')) skip = m; }
  }
  throw new Error(last);
}

const UNKNOWN_RULE = `If the company is not a real business you are confident about (made up, too small or local to have a documented history, or not a business at all), reply only {"unknown":true,"message":"one friendly sentence saying the museum can't find a reliable history for it and suggesting the visitor check the spelling or try a well-known company"}.`;

const PHOTO_RULE = `"photo": a 2 to 5 word archive search for a photo of the OUTSIDE of the company's store, building or place: start with the company's exact name, then "store", "storefront", "building", "restaurant" or "plant" as fits, plus a decade if it helps (for example "Woolworth store 1940s" or "Howard Johnson's restaurant").
"ai_image": one or two sentences describing a realistic OUTSIDE view of this kind of business in its best-known era: the storefront or building from the street, the sidewalk, cars and shoppers of the time, the light and mood. Do NOT name the company, any real person, any logo, readable sign text, mascot or trademark (for example "The brick front of a busy 1950s downtown five-and-dime on Main Street, red awning, big display windows full of toys, shoppers in hats and cars of the era at the curb").
"sure": one short sentence on how well documented this is (for example "Well documented in company histories and newspapers" or "Early dates vary between sources").`;

// The 12 exhibits in every company story (11 are written by the AI; Ask Mr. Paul is a live chat)
const SECTIONS = {
  story: {
    name: 'The Company Story',
    ask: `Write THE COMPANY STORY: founding, growth and evolution, start to today.
JSON: {"title":"a short, inviting title","intro":"one sentence hook","facts":[{"k":"Founded","v":"year, city"},{"k":"Founder(s)","v":"names"},{"k":"Known for","v":"short"},{"k":"Peak","v":"short, e.g. 'About 1,000 stores (1960s)' only if documented"},{"k":"Today","v":"short"}],"paras":["6 paragraphs of 3 to 4 sentences each, told as a story: the founder and the idea, the first location, the big break, the glory years, the turning point, where it ended up"],"verdict":{"word":"Gone|Grown|Changed","text":"one sentence"},"founder":{"name":"the best-known founder (or 'none' if no single founder)","gender":"m|f"},"photo":"...","ai_image":"...","ai_inside":"one or two sentences describing a realistic INSIDE view of this kind of business in its heyday: counters, shelves, goods, customers and staff of the era; same rules as ai_image (no names, logos, readable signs or real people)","sure":"..."}`,
    double: `Make it a DOUBLE REPORT: 12 paragraphs of 4 to 5 sentences instead of 6, with more detail on each era, key decisions, people and numbers (only documented ones).`,
    tokens: 2600, dtokens: 5200
  },
  timeline: {
    name: 'Historical Timeline',
    ask: `Build a HISTORICAL TIMELINE of exactly 12 milestones in date order, from founding to today, mixing these types: founding (first store, key turning points, crises), expansion (new cities, going national or overseas), product (famous launches, flops, signature items), ads (campaigns and slogans people remember), people (spokespeople, mascots described in words, famous leaders), change (mergers, buyouts, name changes, closing).
JSON: {"title":"short title","items":[{"n":1,"year":"1879 (or 'Late 1960s' if the exact year is uncertain)","type":"founding|expansion|product|ads|people|change","title":"4 to 8 words","short":"two sentences"}],"sure":"..."}`,
    tokens: 2600
  },
  thennow: {
    name: 'Then & Now',
    ask: `Write THEN & NOW: how this business, and shopping or using it, changed from its early days to today (or to its final years if it is Gone).
JSON: {"title":"short title","intro":"one sentence","table":{"cols":["","Then","Now"],"rows":[["Topic","then (with era)","now (or 'Gone since 1997: ...')"]]},"paras":["3 paragraphs on what changed and why"],"photo":"...","ai_image":"a realistic scene of the business in its early days","sure":"..."}
Use exactly 8 table rows, topics such as: Where it was, What it sold, How customers paid, Prices, Size, Technology, How it advertised, Who owned it.`,
    tokens: 2400
  },
  photos: {
    name: 'Photos & Step Inside',
    ask: `Plan the PHOTO GALLERY and the STEP INSIDE exhibit. The museum searches free photo archives (Library of Congress, Wikimedia Commons) by photo title, so searches must start with the company's exact name as archives would title it.
JSON: {"title":"short title","intro":"one sentence","photos":[{"q":"2 to 5 word archive search starting with the company name","caption":"what this photo should show, one sentence"}],"inside":{"q":"company name plus 'store interior' or 'interior' (or 'restaurant interior', 'factory' as fits)","caption":"what it was like inside, two vivid sentences","ai_image":"a realistic interior scene of this KIND of place in its best-known era, no names, logos or sign text"},"paras":["2 paragraphs: what a visit felt like in its heyday (sights, sounds, smells, what people bought)"],"sure":"..."}
Use exactly 4 photos: a storefront or building, a product or the goods, people at work or customers, and one more that fits (a factory, vehicle, catalog, or the founder).`,
    tokens: 2200
  },
  ads: {
    name: 'Ads, Slogans & Spokespeople',
    ask: `Write ADS, SLOGANS & SPOKESPEOPLE: the classic campaigns, slogans and promotions, and the faces of the brand.
JSON: {"title":"short title","intro":"one sentence","list":{"label":"Famous campaigns and slogans","items":[{"tag":"year or decade","title":"the slogan in quotes, or the campaign name","text":"two sentences: what the ad or promotion was and why it worked"}]},"people":[{"name":"spokesperson, mascot or famous face","role":"spokesperson|mascot|founder|celebrity","years":"years","about":"two sentences","photo":"archive search for a real person (their exact name), or empty for mascots"}],"paras":["2 paragraphs on how its marketing changed over the decades"],"sure":"..."}
Use exactly 6 campaigns (or fewer if fewer are documented). Use up to 4 people; describe mascots in words only. Only real, documented slogans and spokespeople.`,
    tokens: 2600
  },
  model: {
    name: 'The Business Model',
    ask: `Explain THE BUSINESS MODEL: how the company made money, explained simply (what it sold, to whom, at what kind of price and margin, how it kept costs down, what made it different).
JSON: {"title":"short title","intro":"one sentence","paras":["5 paragraphs"],"list":{"label":"The money machine, step by step","items":[{"title":"short step","text":"one or two sentences"}]},"photo":"...","ai_image":"...","sure":"..."}
Use exactly 6 steps in the list.`,
    double: `Make it a DOUBLE REPORT: 10 paragraphs instead of 5, with how the model changed over time and what competitors copied.`,
    tokens: 2400, dtokens: 4800
  },
  competition: {
    name: 'The Competition',
    ask: `Write THE COMPETITION: its rivals and the industry changes it faced.
JSON: {"title":"short title","intro":"one sentence","list":{"label":"The rivals","items":[{"tag":"rival's verdict: Gone, Grown or Changed","title":"rival company name","text":"two sentences on the rivalry"}]},"paras":["4 paragraphs on the big industry shifts (new formats, suburbs, technology, price wars) and how this company responded"],"photo":"...","ai_image":"...","sure":"..."}
Use exactly 4 rivals.`,
    double: `Make it a DOUBLE REPORT: 8 paragraphs instead of 4, and 6 rivals instead of 4.`,
    tokens: 2400, dtokens: 4400
  },
  prices: {
    name: 'Remember the Prices',
    ask: `Write REMEMBER THE PRICES: what customers once paid at this business.
JSON: {"title":"short title","intro":"one sentence","table":{"cols":["Item","Year","Price then","About today"]},"paras":["2 paragraphs on what those prices meant to a family back then (wages, what a dollar bought)"],"note":"one sentence: prices are typical documented examples, and 'about today' is a rough inflation estimate","sure":"..."}
Use exactly 8 rows as "rows":[["item","year","price","about $X today"]] inside "table". Only prices that are documented (menus, catalogs, ads, newspapers). If fewer than 8 are documented, use fewer.`,
    tokens: 2000
  },
  remember: {
    name: 'Remember These?',
    ask: `Write REMEMBER THESE?: products, brands, services or in-store features this company sold or offered that are no longer around (or are long gone from its stores), the things people still remember fondly.
JSON: {"title":"short title","intro":"one sentence","items":[{"name":"product or feature name","years":"years sold, e.g. '1950s to 1980s' (say 'about' if unsure)","what":"one sentence: what it was","loved":"one sentence: why people loved it","gone":"one sentence: why it disappeared","photo":"2 to 5 word archive search starting with the company name and the product (or empty if unlikely to exist)","ai_image":"one sentence describing a realistic close-up of the product or feature itself in its era, no brand names, logos, readable text or real people"}],"paras":["1 or 2 paragraphs on what these lost products say about how shopping and tastes changed"],"sure":"..."}
Use exactly 8 items (or fewer if fewer are documented). Only real, documented products and features of this company.`,
    tokens: 2800
  },
  facts: {
    name: 'Memorable Facts',
    ask: `Write MEMORABLE FACTS: 8 surprising, fun, shareable facts about this company, each one documented and true.
Mix these types: community (parades, sponsorships, holiday traditions such as store Santas, wartime efforts, charity, hometown ties), first (industry firsts and inventions), record (biggest, most, longest, only documented records), popculture (appearances in movies, TV, songs or famous moments), wow (plain surprising facts).
JSON: {"title":"short title","intro":"one sentence","items":[{"type":"community|first|record|popculture|wow","title":"the fact in 6 to 12 words","text":"two sentences of detail with a year where documented"}],"sure":"..."}
Use exactly 8 facts with at least 2 community facts if they are documented. Never invent a fact, a number or a date; if fewer than 8 are well documented, use fewer.`,
    tokens: 2200
  },
  wins: {
    name: 'Successes & Mistakes',
    ask: `Write SUCCESSES & MISTAKES: the decisions that shaped its future.
JSON: {"title":"short title","intro":"one sentence","wins":[{"title":"short","text":"two sentences"}],"mistakes":[{"title":"short","text":"two sentences"}],"paras":["2 paragraphs: the big lesson"],"lesson":"one sentence lesson for today's entrepreneurs","sure":"..."}
Use exactly 4 wins and 4 mistakes (or missed chances). Facts only; mark judgment calls as the view of historians or analysts.`,
    double: `Make it a DOUBLE REPORT: 6 wins and 6 mistakes, each with three or four sentences, and 4 lesson paragraphs.`,
    tokens: 2400, dtokens: 4400
  },
  wherenow: {
    name: 'Where Are They Now?',
    ask: `Write WHERE ARE THEY NOW?, the Gone or Grown? verdict: what became of the company, its stores or buildings, its brands, and its people.
JSON: {"title":"short title","verdict":{"word":"Gone|Grown|Changed","text":"one punchy sentence"},"paras":["5 paragraphs: how it ended up where it is, what happened to its buildings and brand, who owns it now, what replaced it, why it matters"],"list":{"label":"Then and today at a glance","items":[{"title":"short","text":"one sentence"}]},"photo":"...","ai_image":"...","sure":"..."}
Use exactly 4 items in the list. Use what you know up to your knowledge cutoff, and say "as of recent years" for current details that may have changed.`,
    double: `Make it a DOUBLE REPORT: 10 paragraphs instead of 5.`,
    tokens: 2400, dtokens: 4400
  },
  quiz: {
    name: 'Test Your Knowledge',
    ask: `Write a TEST YOUR KNOWLEDGE quiz about this company, fun and fair, based only on well-documented facts.
JSON: {"title":"short title","questions":[{"q":"question","options":["A","B","C","D"],"answer":0,"why":"one or two sentences explaining the answer"}]}
Use exactly 8 questions with 4 options each; "answer" is the index (0 to 3) of the correct option. Vary which position is correct.`,
    tokens: 2400
  }
};

function companyLine(b) {
  return `Company: ${clip(b.company, 80)}${b.category ? `\nMuseum category: ${clip(b.category, 60)}` : ''}`;
}

module.exports = async (req, res) => {
  if (req.method === 'GET') return res.json({ ok: true, ai_on: !!process.env.ANTHROPIC_API_KEY });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on NuSpark websites.' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'The museum is not set up yet (missing ANTHROPIC_API_KEY).' });
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const mode = String(b.mode || '');
  const textIn = [b.company, b.category, b.question, b.message, b.a, b.b, b.era].join(' ');
  if (BAD.test(textIn)) return res.status(400).json({ error: "The museum can't help with that one. Try a company or a question about business history." });

  try {
    if (!(await lwGate(req, res, 'business-history-museum'))) return;

    // ---------- 1. Industry history (the category lobby) ----------
    if (mode === 'lobby') {
      const cat = clip(b.category, 60), group = clip(b.group, 40), names = clip(b.names, 300);
      if (!cat) return res.status(400).json({ error: 'Pick a category.' });
      const key = PFX + 'lobby:' + norm(cat);
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, 'lobby'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON(MODEL, VOICE, `Write THE STORY OF THE INDUSTRY for the museum category "${cat}" (group: ${group}). The museum's featured companies here are: ${names}.
JSON: {"title":"an inviting title","timeline":[{"year":"year or decade","label":"3 to 6 words"}],"paras":[{"head":"How It Started","text":"..."},{"head":"The Key Players","text":"..."},{"head":"The Big Innovations","text":"..."},{"head":"What Worked","text":"..."},{"head":"What Didn't","text":"..."},{"head":"Where It Stands Today","text":"..."}],"verdict":{"word":"Gone|Grown|Changed","text":"one sentence verdict for the industry as a whole"},"ai_image":"a realistic OUTSIDE street view of this kind of business in its heyday (storefront or building, sidewalk, cars and people of the era), no names, logos or readable sign text","sure":"..."}
Rules: exactly 6 paragraphs with exactly those heads, each 4 to 6 sentences. In "The Key Players", name the leading companies and founders, plus one regional favorite from different parts of the country where they exist. Exactly 6 timeline points, oldest first, from the industry's start to today.`, 3200);
      await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 2. A company exhibit ----------
    if (mode === 'section') {
      const sec = SECTIONS[b.section];
      const company = clip(b.company, 80);
      if (!sec || !company) return res.status(400).json({ error: 'Pick a company and an exhibit.' });
      const dbl = !!(b.double && sec.double);
      const key = PFX + 'sec:' + norm(company) + ':' + b.section + (dbl ? ':dbl' : '');
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, dbl ? 'double' : 'section'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON((dbl || CAREFUL.has(b.section)) ? MODEL : FAST_MODEL, VOICE,
        `${companyLine(b)}\n\n${UNKNOWN_RULE}\n\n${sec.ask}${dbl ? '\n\n' + sec.double : ''}\n\nField rules:\n${PHOTO_RULE}`,
        dbl ? sec.dtokens : sec.tokens);
      if (!out.unknown) await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 3. Tell Me More on one timeline milestone ----------
    if (mode === 'more') {
      const company = clip(b.company, 80), it = b.item || {};
      const deeper = Math.min(3, Math.max(0, parseInt(b.level || 0, 10)));
      if (!company || !it.title) return res.status(400).json({ error: 'Pick a milestone.' });
      const key = PFX + 'more:' + norm(company) + ':' + norm(it.year + '-' + it.title) + ':' + deeper;
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, 'more'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON(FAST_MODEL, VOICE, `${companyLine(b)}
Timeline milestone #${clip(it.n, 3)} (${clip(it.year, 30)}): ${clip(it.title, 120)}. ${clip(it.short, 400)}
${deeper ? `The visitor already read the basic story and ${deeper > 1 ? 'one deeper layer' : ''} and tapped Tell Me More again: go one level deeper (behind the scenes, the people, the numbers, what came next), without repeating.` : 'The visitor tapped Tell Me More: tell the full story behind this milestone.'}
JSON: {"title":"short title","paras":["4 paragraphs of 3 to 4 sentences"],"photo":"...","ai_image":"...","sure":"..."}
Field rules:\n${PHOTO_RULE}`, 1800);
      await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 4. Ask Mr. Paul (follow-up questions, with clarifying questions when needed) ----------
    if (mode === 'ask') {
      const q = clip(b.question, 600);
      if (!q) return res.status(400).json({ error: 'Type or speak a question first.' });
      const lim = await overLimit(req, b, 'ask'); if (lim) return res.status(429).json({ error: lim });
      const hist = (Array.isArray(b.history) ? b.history : []).slice(-6).map(h => `${h.who === 'me' ? 'Visitor' : 'Mr. Paul'}: ${clip(h.text, 700)}`).join('\n');
      const out = await callJSON(FAST_MODEL, VOICE + `\nYou are Mr. Paul, the museum's friendly guide, answering visitor questions.`, `${b.company ? companyLine(b) : 'Topic: American business history'}
${b.context ? 'What the visitor is looking at: ' + clip(b.context, 300) : ''}
${hist ? 'Conversation so far:\n' + hist : ''}
Visitor's question: ${q}
If the question is unclear or could mean several things, ask ONE short clarifying question instead of guessing. Otherwise answer accurately in 2 to 4 short paragraphs, saying plainly when something is uncertain. If it is not about business, history or this company, gently steer back.
JSON: {"type":"answer|clarify","paras":["..."]}`, 1600);
      return res.json(out);
    }

    // ---------- 5. Meet the Founder (simulated, grounded in the historical record) ----------
    if (mode === 'founder') {
      const company = clip(b.company, 80), founder = clip(b.founder, 80);
      if (!company || !founder || /^none$/i.test(founder)) return res.status(400).json({ error: 'This company has no single founder to meet.' });
      const msg = clip(b.message, 600);
      const key = msg ? null : PFX + 'founder:' + norm(company) + ':' + norm(founder);
      if (key) { const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit)); }
      const lim = await overLimit(req, b, 'founder'); if (lim) return res.status(429).json({ error: lim });
      const hist = (Array.isArray(b.history) ? b.history : []).slice(-8).map(h => `${h.who === 'me' ? 'Visitor' : founder}: ${clip(h.text, 600)}`).join('\n');
      const sys = VOICE + `
You are playing ${founder}, founder of ${company}, in a SIMULATED educational conversation in a museum. The visitor knows this is a simulation.
- Speak in first person, warmly and in character, with the outlook of your era, but in clear modern English.
- Stick to the documented historical record of your life and company. Never invent events, numbers or private details; if asked something not documented, say you'd rather not guess, or that historians aren't sure.
- You know about events after your lifetime only if the visitor tells you; if asked about today, you may say "I'm told that..." using well-known facts, framed as what you've heard.
- Keep each reply to 2 or 3 short paragraphs, and end with a short question back to the visitor about half the time.
- Stay family-friendly. Don't reproduce real speeches or letters word for word.`;
      const out = await callJSON(msg ? MODEL : FAST_MODEL, sys, `${hist ? 'Conversation so far:\n' + hist + '\n' : ''}${msg ? 'Visitor says: ' + msg : 'The visitor just walked up. Introduce yourself in 2 short paragraphs: who you are, the year and place you started, and invite a question.'}
JSON: {"paras":["..."],"suggest":["3 short questions the visitor might ask next"]}`, 1400);
      if (key) await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 6. Business Battle ----------
    if (mode === 'battle') {
      const a = clip(b.a, 60), c = clip(b.b, 60);
      if (!a || !c) return res.status(400).json({ error: 'Pick two companies to compare.' });
      const pair = [norm(a), norm(c)].sort().join(':vs:');
      const key = PFX + 'battle:' + pair;
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, 'battle'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON(FAST_MODEL, VOICE, `BUSINESS BATTLE: compare ${a} and ${c} as historical rivals (or, if they never truly competed, explain how they compare and say they weren't direct rivals).
${UNKNOWN_RULE.replace('the company is', 'either company is')}
JSON: {"title":"a fun title","intro":"two sentences","table":{"cols":["","${a.replace(/"/g, '')}","${c.replace(/"/g, '')}"],"rows":[["Founded","",""]]},"rounds":[{"title":"Round name","winner":"exact name of one company, or 'Tie'","text":"two or three sentences"}],"paras":["3 paragraphs: how the rivalry played out over time"],"verdict":{"text":"who came out ahead in the long run and why, two sentences"},"lesson":"one sentence lesson for today","sure":"..."}
Use exactly 8 table rows (Founded, Founder(s), Headquarters, Known for, Peak size, Big idea, Biggest mistake, Status today with Gone, Grown or Changed) and exactly 4 rounds (for example Price, Convenience, Innovation, Marketing).`, 3000);
      if (!out.unknown) await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 7. Guess the Business ----------
    if (mode === 'guess') {
      const lim = await overLimit(req, b, 'guess'); if (lim) return res.status(429).json({ error: lim });
      const avoid = (Array.isArray(b.avoid) ? b.avoid : []).slice(-20).map(x => clip(x, 40)).join(', ');
      const pool = clip(b.pool, 2500);
      const level = ['easy', 'medium', 'hard'].includes(b.level) ? b.level : 'medium';
      const out = await callJSON(FAST_MODEL, VOICE, `GUESS THE BUSINESS game. Pick ONE well-known American business ${pool ? 'from this list: ' + pool : ''}${avoid ? '. Do not pick any of these: ' + avoid : ''}. Difficulty: ${level}.
Write 5 clues that go from hardest to easiest. Never use the company's name, or words from its name, in clues 1 to 4. Clue 5 can be a famous slogan (with the name removed) or a giveaway detail. Facts only.
JSON: {"answer":"exact company name","also":["other accepted names or spellings"],"category":"its museum category","clues":["clue 1","clue 2","clue 3","clue 4","clue 5"],"reveal":"two sentences about the company, shown after the game"}`, 1200);
      return res.json(out);
    }

    // ---------- 8. Brands We Lost ----------
    if (mode === 'lost') {
      const key = PFX + 'lost:v1';
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, 'lost'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON(FAST_MODEL, VOICE, `BRANDS WE LOST: pick 12 beloved American businesses that are Gone (no longer operating, or gone from the US), from different industries and decades, that most adults will remember or recognize.
JSON: {"title":"short title","intro":"two sentences","brands":[{"name":"exact name","category":"industry","years":"e.g. 1879 to 1997","why":"one sentence on what happened"}]}`, 2000);
      await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    // ---------- 9. Choose a Decade ----------
    if (mode === 'decade') {
      const era = clip(b.era, 80);
      if (!era) return res.status(400).json({ error: 'Pick an era.' });
      const key = PFX + 'decade:' + norm(era);
      const hit = await kvGet(key); if (hit) return res.json(Object.assign({ cached: true }, hit));
      const lim = await overLimit(req, b, 'decade'); if (lim) return res.status(429).json({ error: lim });
      const out = await callJSON(FAST_MODEL, VOICE, `CHOOSE A DECADE: American business in the era "${era}".
JSON: {"title":"an inviting title","paras":[{"head":"The Big Picture","text":"..."},{"head":"How People Shopped and Worked","text":"..."},{"head":"The Giants of the Era","text":"..."},{"head":"Inventions and New Ideas","text":"..."}],"businesses":[{"name":"exact company name","category":"industry","note":"one sentence on its role in this era"}],"prices":[{"item":"","price":""}],"ai_image":"a realistic scene of a typical American business street or store in this era, no names, logos or sign text","sure":"..."}
Rules: 4 paragraphs of 4 to 5 sentences with exactly those heads; exactly 8 businesses that mattered in this era (mix of ones still around and ones now gone); exactly 4 documented typical prices from the era.`, 2600);
      await kvSet(key, out, DAYS30);
      return res.json(out);
    }

    return res.status(400).json({ error: 'Unknown request.' });
  } catch (e) {
    console.error('museum error:', e && e.message);
    return res.status(502).json({ error: 'The museum guide is busy right now. Please try again in a moment.' });
  }
};
