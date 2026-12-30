// Should I? — one Cloudflare Worker: serves the page, the API and link previews. Data lives in D1 (binding: DB).
const PAGE = /*__PAGE__*/'';
const ADMIN = /*__ADMIN__*/'';
const OG = /*__OG__*/'';

// Tables are created on first use, so a fresh deploy needs no manual database step. Same statements as schema.sql.
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS dilemmas( id TEXT PRIMARY KEY, owner TEXT NOT NULL, q TEXT NOT NULL, ctx TEXT NOT NULL DEFAULT '', a TEXT NOT NULL, b TEXT NOT NULL, created INTEGER NOT NULL, ends INTEGER NOT NULL, outcome TEXT, va INTEGER NOT NULL DEFAULT 0, vb INTEGER NOT NULL DEFAULT 0, ba INTEGER NOT NULL DEFAULT 0, bb INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, country TEXT, iph TEXT)",
  "CREATE INDEX IF NOT EXISTS dilemmas_owner ON dilemmas(owner)",
  "CREATE INDEX IF NOT EXISTS dilemmas_created ON dilemmas(hidden, created)",
  "CREATE TABLE IF NOT EXISTS votes( d TEXT NOT NULL, voter TEXT NOT NULL, side TEXT NOT NULL, been INTEGER NOT NULL DEFAULT 0, country TEXT, at INTEGER NOT NULL, PRIMARY KEY(d, voter))",
  "CREATE INDEX IF NOT EXISTS votes_voter ON votes(voter)",
  "CREATE TABLE IF NOT EXISTS replies( id INTEGER PRIMARY KEY AUTOINCREMENT, d TEXT NOT NULL, voter TEXT NOT NULL, side TEXT NOT NULL, been INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL, at INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, UNIQUE(d, voter))",
  "CREATE TABLE IF NOT EXISTS reports(d TEXT NOT NULL, voter TEXT NOT NULL, PRIMARY KEY(d, voter))",
  "CREATE TABLE IF NOT EXISTS hits(k TEXT PRIMARY KEY, n INTEGER NOT NULL, exp INTEGER NOT NULL)"
];
SCHEMA.push("CREATE TABLE IF NOT EXISTS boats( d TEXT NOT NULL, voter TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(d, voter))", "CREATE INDEX IF NOT EXISTS boats_voter ON boats(voter)", "CREATE TABLE IF NOT EXISTS flags( r INTEGER NOT NULL, voter TEXT NOT NULL, PRIMARY KEY(r, voter))");
// Columns added after the first release. Added only if missing, so an older database upgrades itself.
const COLUMNS = { note: 'TEXT', claim: 'TEXT', boats: 'INTEGER NOT NULL DEFAULT 0', place: 'TEXT', look: 'TEXT', calm: 'INTEGER NOT NULL DEFAULT 0', outat: 'INTEGER' };
let ready = null;
async function setup(env) {
  await env.DB.batch(SCHEMA.map(q => env.DB.prepare(q)));
  const have = new Set((await env.DB.prepare('PRAGMA table_info(dilemmas)').all()).results.map(c => c.name));
  for (const [name, type] of Object.entries(COLUMNS)) if (!have.has(name)) await env.DB.prepare(`ALTER TABLE dilemmas ADD COLUMN ${name} ${type}`).run();
  const rep = new Set((await env.DB.prepare('PRAGMA table_info(replies)').all()).results.map(c => c.name));
  if (!rep.has('flags')) await env.DB.prepare('ALTER TABLE replies ADD COLUMN flags INTEGER NOT NULL DEFAULT 0').run();
}
const init = env => (ready ||= setup(env).catch(e => { ready = null; throw e; }));
// Short-lived memory caches, so a page view costs no database writes and very few reads.
const cache = { stats: null, statsAt: 0, feed: null, feedAt: 0 };

const HOUR = 36e5;
const LIMITS = { post: [5, 3600], reply: [30, 3600], report: [20, 3600], pervote: [8, 86400] };
// Only actions that write are limited. Page views are never counted in the database.
// pervote: at most 8 votes on one dilemma from one network per day, so a shared wifi can vote but a script can't stuff a poll.
const AUTO_HIDE_AT = 5; // reports from different people before a post hides itself
const HIDE_LINE_AT = 2; // reports from different people before a one-liner hides itself

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const fail = (code, msg, s = 400) => J({ error: code, msg }, s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const newId = () => { const a = crypto.getRandomValues(new Uint8Array(8)); return Array.from(a, x => (x % 36).toString(36)).join('').slice(0, 7); };

// Keeps links, handles, emails and phone numbers out, so posts can't advertise or point at a real person.
const CONTACT = /(https?:\/\/|www\.|\b[\w-]+\.(com|in|net|org|io|co|xyz|me|app|ly|gg)\b|@[\w.]{2,}|\d[\d\s().-]{8,}\d)/i;
// The one content rule: someone in crisis gets pointed to people who can help, not put up for a public vote.
const CRISIS = /(kill(ing)? myself|suicid|end(ing)? my life|end it all|take my (own )?life|self[\s-]?harm|hurt(ing)? myself|cut(ting)? myself|(don'?t|do not) want to (live|be alive|exist)|want to die|better off dead)/i;

// Never publish these, in letters or in replies.
const CRUEL = /\b(kys|kill (your|ur)\s?self|end (your|ur)\s?self|neck (your|ur)\s?self|go die|hang (your|ur)\s?self)\b/i;

// Every letter gets a made-up name and a creature. Both come from the letter itself, so nothing extra is stored
// until the writer picks a different creature.
const ONE = ['Quiet', 'Spare', 'Odd', 'Late', 'Paper', 'Velvet', 'Soft', 'Extra', 'Lucky', 'Midnight', 'Second', 'Salty', 'Window', 'Pocket', 'Borrowed', 'Tiny', 'Loud', 'Cold', 'Plan', 'Half', 'Secret', 'Warm', 'Sunday', 'Lost'];
const TWO = ['Fox', 'Key', 'Sock', 'Train', 'Moon', 'Toast', 'Seat', 'Button', 'Lemon', 'Umbrella', 'Noodle', 'Pickle', 'Ticket', 'Kettle', 'Pigeon', 'Biscuit', 'Glove', 'Radio', 'Peach', 'Cactus', 'Spoon', 'Balloon', 'Slipper', 'Mango'];
const SHAPES = ['gum', 'tall', 'round', 'wide'], COLORS = ['#FF7A45', '#6FB3B8', '#9A6BFF', '#EE3B2F', '#FF7DB0', '#4FB477', '#F2C230'];
const PROPS = ['flower', 'leaf', 'curl', 'sock', 'phones', 'gift', 'case', 'phone', 'coins', 'tie', 'heart'];
const ABOUT = [
  ['flower', /\b(wedding|bridesmaid|bride|groom|marry|married|engaged|fianc)/i],
  ['phone', /\b(text|texts|texting|dm|message|call|reply|my ex|ghost)/i],
  ['coins', /\$|£|€|₹|\b(rent|money|pay|paid|afford|loan|lend|salary|bill|split|debt|buy|sell)\b/i],
  ['tie', /\b(job|work|boss|quit|raise|manager|career|resign|office|startup)\b/i],
  ['gift', /\b(birthday|party|gift|present|christmas|\d0th)\b/i],
  ['case', /\b(move|moving|city|trip|travel|flight|holiday|abroad|country)\b/i],
  ['phones', /\b(flatmate|roommate|housemate|neighbou?r|noise|loud|snor)/i],
  ['heart', /\b(love|crush|date|dating|boyfriend|girlfriend|kiss|confess|relationship|husband|wife)\b/i],
];
const num = (id, salt) => { let h = 2166136261 ^ salt; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 15; return (h >>> 0); };
const nameOf = id => `${ONE[num(id, 1) % ONE.length]} ${TWO[num(id, 2) % TWO.length]}`;
const lookOf = d => {
  if (d.look) return d.look;
  const hit = ABOUT.find(([, re]) => re.test(d.q)) || ABOUT.find(([, re]) => re.test(d.ctx || ''));
  return [SHAPES[num(d.id, 3) % 4], COLORS[num(d.id, 4) % COLORS.length], hit ? hit[0] : PROPS[num(d.id, 5) % 4]].join('|');
};
const goodLook = l => { const [s, c, p] = String(l || '').split('|'); return SHAPES.includes(s) && COLORS.includes(c) && PROPS.includes(p); };

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b).slice(0, 8), x => x.toString(16).padStart(2, '0')).join('');
}
async function limited(env, kind, who) {
  const [max, win] = LIMITS[kind], now = Math.floor(Date.now() / 1000), slot = Math.floor(now / win);
  const r = await env.DB.prepare('INSERT INTO hits(k,n,exp) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n')
    .bind(`${kind}:${who}:${slot}`, (slot + 2) * win).first();
  if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM hits WHERE exp<?').bind(now).run();
  return r.n > max;
}
// The poster's rough area, from the network connection (never GPS). Three levels of detail; the poster picks one or none.
function places(req) {
  const cf = req.cf || {}, cc = clean(cf.country, 2).toUpperCase();
  if (!cc || cc === 'XX' || cc === 'T1') return { city: '', region: '', country: '' };
  let cn = cc; try { cn = new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) || cc; } catch (e) {}
  const city = clean(cf.city, 60), region = clean(cf.region, 60);
  return { city: city ? `${city}, ${region || cn}` : '', region: region ? `${region}, ${cn}` : '', country: cn };
}
const getD = (env, id) => env.DB.prepare('SELECT * FROM dilemmas WHERE id=? AND hidden=0').bind(id).first();
const base = (d, sid) => ({ id: d.id, q: d.q, ctx: d.ctx, a: d.a, b: d.b, place: d.place || '', name: nameOf(d.id), look: lookOf(d), calm: !!d.calm, ends: d.ends, n: d.va + d.vb, decided: !!d.outcome, mine: d.owner === sid });

// The split, replies and outcome are only sent to people who have voted, or to the poster.
async function full(env, d, sid, country) {
  const v = await env.DB.prepare('SELECT side,been FROM votes WHERE d=? AND voter=?').bind(d.id, sid).first();
  const o = base(d, sid);
  o.voted = !!v;
  if (!v && !o.mine) return o;
  Object.assign(o, { va: d.va, vb: d.vb, ba: d.ba, bb: d.bb, outcome: d.outcome, note: d.note || '', boats: d.boats || 0, my: v ? { side: v.side, been: !!v.been } : null });
  const [reps, ctys, home, mine, boat] = await env.DB.batch([
    env.DB.prepare('SELECT id,voter,side,been,text FROM replies WHERE d=? AND hidden=0 ORDER BY id DESC LIMIT 40').bind(d.id),
    env.DB.prepare("SELECT country c, SUM(side='a') a, SUM(side='b') b FROM votes WHERE d=? GROUP BY country ORDER BY COUNT(*) DESC LIMIT 4").bind(d.id),
    env.DB.prepare("SELECT SUM(side='a') a, SUM(side='b') b FROM votes WHERE d=? AND country=?").bind(d.id, country),
    env.DB.prepare('SELECT 1 x FROM replies WHERE d=? AND voter=?').bind(d.id, sid),
    env.DB.prepare('SELECT 1 x FROM boats WHERE d=? AND voter=?').bind(d.id, sid),
  ]);
  o.inboat = boat.results.length > 0;
  o.replies = reps.results.map(r => ({ id: r.id, text: r.text, side: r.side, been: !!r.been, me: r.voter === sid }));
  o.replied = mine.results.length > 0;
  o.countries = ctys.results.filter(c => c.c && c.c !== 'XX' && c.c !== 'T1');
  o.home = { c: country, a: home.results[0]?.a || 0, b: home.results[0]?.b || 0 };
  return o;
}

async function api(req, env, url, sid, who, country) {
  const p = url.pathname.slice(5).split('/').filter(Boolean); // after /api/
  const post = req.method === 'POST';
  if (post) {
    const o = req.headers.get('origin');
    if (o && new URL(o).host !== url.host) return fail('origin', 'Wrong origin.', 403);
  }
  const body = post ? await req.json().catch(() => ({})) : {};
  const now = Date.now();

  if (p[0] === 'admin') return admin(req, env, p, body);

  if (p[0] === 'where' && !post) return J(places(req));
  if (p[0] === 'stats' && !post) {
    if (!cache.stats || now - cache.statsAt > 60000) {
      const r = await env.DB.prepare('SELECT COALESCE(SUM(va+vb),0) v, COUNT(*) d FROM dilemmas WHERE hidden=0').first();
      cache.stats = { verdicts: r.v, dilemmas: r.d }; cache.statsAt = now;
    }
    return J(cache.stats);
  }
  if (p[0] === 'feed' && !post) {
    // Fresh posts with some votes rise; everything decays with age. The ranked list is shared for 30 seconds;
    // each person's own posts and the ones they already judged are filtered out per request.
    if (!cache.feed || now - cache.feedAt > 30000) {
      const r = await env.DB.prepare(
        `SELECT * FROM dilemmas WHERE hidden=0 ORDER BY (va+vb+4)*1.0/(((?1-created)/3600000.0)+2) DESC LIMIT 300`).bind(now).all();
      cache.feed = r.results; cache.feedAt = now;
    }
    const done = new Set((await env.DB.prepare('SELECT d FROM votes WHERE voter=?').bind(sid).all()).results.map(x => x.d));
    return J({ items: cache.feed.filter(d => d.owner !== sid && !done.has(d.id)).slice(0, 25).map(d => base(d, sid)) });
  }
  if (p[0] === 'endings' && !post) {
    // Letters you voted on whose writer has said what they did, newest first.
    const [r, w] = await env.DB.batch([
      env.DB.prepare('SELECT d.*, v.side my FROM votes v JOIN dilemmas d ON d.id=v.d WHERE v.voter=? AND d.hidden=0 AND d.outcome IS NOT NULL ORDER BY COALESCE(d.outat,0) DESC LIMIT 60').bind(sid),
      env.DB.prepare('SELECT COUNT(*) n FROM votes v JOIN dilemmas d ON d.id=v.d WHERE v.voter=? AND d.hidden=0 AND d.outcome IS NULL').bind(sid),
    ]);
    return J({ items: r.results.map(d => ({ ...base(d, sid), va: d.va, vb: d.vb, outcome: d.outcome, note: d.note || '', side: d.my })), waiting: w.results[0].n });
  }
  if (p[0] === 'following' && !post) {
    const r = await env.DB.prepare('SELECT d.* FROM boats b JOIN dilemmas d ON d.id=b.d WHERE b.voter=? AND d.hidden=0 ORDER BY (d.outcome IS NOT NULL) DESC, b.at DESC LIMIT 30').bind(sid).all();
    return J({ items: r.results.map(d => ({ ...base(d, sid), va: d.va, vb: d.vb, outcome: d.outcome, note: d.note })) });
  }
  if (p[0] === 'claim' && post) {
    // Moves a post to whoever opens its private link. Done by the page, not by the link itself, so link previews can't use it up.
    const t = String(body.token || '');
    if (!/^[a-z0-9]{14}$/.test(t)) return fail('gone', 'That link is not valid.', 404);
    const d = await env.DB.prepare('SELECT * FROM dilemmas WHERE claim=? AND hidden=0').bind(t).first();
    if (!d) return fail('gone', 'That link was already used.', 404);
    await env.DB.batch([
      env.DB.prepare('UPDATE dilemmas SET owner=?, claim=NULL WHERE id=?').bind(sid, d.id),
      env.DB.prepare('DELETE FROM votes WHERE d=? AND voter=?').bind(d.id, sid),
    ]);
    cache.feed = null;
    return J(await full(env, await getD(env, d.id), sid, country));
  }
  if (p[0] === 'mine' && !post) {
    const r = await env.DB.prepare('SELECT * FROM dilemmas WHERE owner=? AND hidden=0 ORDER BY created DESC LIMIT 30').bind(sid).all();
    return J({ items: r.results.map(d => ({ ...base(d, sid), va: d.va, vb: d.vb, outcome: d.outcome })) });
  }
  if (p[0] !== 'd') return fail('notfound', 'Not found.', 404);

  if (!p[1]) { // create
    if (!post) return fail('notfound', 'Not found.', 404);
    const q = clean(body.q, 110), ctx = clean(body.ctx, 600);
    const a = clean(body.a, 14) || 'Do it', b = clean(body.b, 14) || "Don't";
    const hours = [1, 24, 72].includes(+body.hours) ? +body.hours : 24;
    if (q.length < 8) return fail('text', 'Write your question first.');
    if (a.toLowerCase() === b.toLowerCase()) return fail('text', 'The two answers need to be different.');
    const all = `${q} ${ctx} ${a} ${b}`;
    if (CRISIS.test(all)) return fail('care', 'This sounds heavier than a vote can hold.', 422);
    if (CRUEL.test(all)) return fail('text', 'We can\'t publish that.');
    if (CONTACT.test(all)) return fail('text', 'No links, handles or phone numbers. Keep real names out of it too.');
    if (await limited(env, 'post', who)) return fail('rate', 'That is a lot of dilemmas for one hour. Try again later.', 429);
    const id = newId();
    const pl = places(req), mode = ['city', 'region', 'country'].includes(body.where) ? body.where : 'none';
    const place = mode === 'none' ? '' : (pl[mode] || (mode === 'city' ? pl.region : '') || pl.country || '');
    await env.DB.prepare('INSERT INTO dilemmas(id,owner,q,ctx,a,b,created,ends,country,iph,place,calm) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, sid, q, ctx, a, b, now, now + hours * HOUR, country, who, place, body.calm ? 1 : 0).run();
    cache.feed = null;
    return J(await full(env, await getD(env, id), sid, country));
  }

  const d = await getD(env, p[1]);
  if (!d) return fail('gone', 'That one is gone.', 404);
  if (!p[2]) return post ? fail('notfound', 'Not found.', 404) : J(await full(env, d, sid, country));
  if (!post) return fail('notfound', 'Not found.', 404);

  if (p[2] === 'vote') {
    const side = body.side === 'a' ? 'a' : body.side === 'b' ? 'b' : null;
    if (!side) return fail('text', 'Pick a side.');
    if (d.owner === sid) return fail('own', 'You can\'t vote on your own dilemma.');
    if (await limited(env, 'pervote', d.id + who)) return fail('rate', 'Slow down a little.', 429);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO votes(d,voter,side,country,at) VALUES(?,?,?,?,?)').bind(d.id, sid, side, country, now).run();
    if (r.meta.changes) await env.DB.prepare(`UPDATE dilemmas SET ${side === 'a' ? 'va=va+1' : 'vb=vb+1'} WHERE id=?`).bind(d.id).run();
    return J(await full(env, await getD(env, d.id), sid, country));
  }
  const v = await env.DB.prepare('SELECT side,been FROM votes WHERE d=? AND voter=?').bind(d.id, sid).first();

  if (p[2] === 'been') {
    if (!v) return fail('vote', 'Vote first.');
    const on = body.on ? 1 : 0;
    if (on !== v.been) {
      const col = v.side === 'a' ? 'ba' : 'bb';
      await env.DB.batch([
        env.DB.prepare('UPDATE votes SET been=? WHERE d=? AND voter=?').bind(on, d.id, sid),
        env.DB.prepare(`UPDATE dilemmas SET ${col}=MAX(0,${col}${on ? '+1' : '-1'}) WHERE id=?`).bind(d.id),
        env.DB.prepare('UPDATE replies SET been=? WHERE d=? AND voter=?').bind(on, d.id, sid),
      ]);
    }
    return J({ ok: true, been: !!on });
  }
  if (p[2] === 'reply') {
    if (!v) return fail('vote', 'Vote first, then say why.');
    const text = clean(body.text, 90);
    if (text.length < 3) return fail('text', 'Say a little more.');
    if (CRUEL.test(text)) return fail('text', 'We can\'t publish that.');
    if (CONTACT.test(text)) return fail('text', 'No links, handles or phone numbers.');
    if (await limited(env, 'reply', who)) return fail('rate', 'Slow down a little.', 429);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO replies(d,voter,side,been,text,at) VALUES(?,?,?,?,?,?)').bind(d.id, sid, v.side, v.been, text, now).run();
    if (!r.meta.changes) return fail('once', 'One line each. You already said yours.');
    return J({ ok: true, reply: { id: r.meta.last_row_id, text, side: v.side, been: !!v.been, me: true } });
  }
  if (p[2] === 'outcome') {
    if (d.owner !== sid) return fail('own', 'Only the poster can say what they did.', 403);
    const side = body.side === 'a' ? 'a' : body.side === 'b' ? 'b' : null;
    const note = clean(body.note, 120);
    if (!side && !d.outcome) return fail('text', 'Pick what you did.');
    if (note && CRISIS.test(note)) return fail('care', 'This sounds heavier than a vote can hold.', 422);
    if (note && CRUEL.test(note)) return fail('text', 'We can\'t publish that.');
    if (note && CONTACT.test(note)) return fail('text', 'No links, handles or phone numbers.');
    await env.DB.prepare("UPDATE dilemmas SET outcome=COALESCE(outcome,?), note=CASE WHEN ?<>'' THEN ? ELSE note END, outat=COALESCE(outat,?) WHERE id=?").bind(side, note, note, now, d.id).run();
    return J(await full(env, await getD(env, d.id), sid, country));
  }
  if (p[2] === 'boat') {
    if (!v) return fail('vote', 'Vote first.');
    if (body.on) {
      const r = await env.DB.prepare('INSERT OR IGNORE INTO boats(d,voter,at) VALUES(?,?,?)').bind(d.id, sid, now).run();
      if (r.meta.changes) await env.DB.prepare('UPDATE dilemmas SET boats=boats+1 WHERE id=?').bind(d.id).run();
    } else {
      const r = await env.DB.prepare('DELETE FROM boats WHERE d=? AND voter=?').bind(d.id, sid).run();
      if (r.meta.changes) await env.DB.prepare('UPDATE dilemmas SET boats=MAX(0,boats-1) WHERE id=?').bind(d.id).run();
    }
    const n = await env.DB.prepare('SELECT boats FROM dilemmas WHERE id=?').bind(d.id).first();
    return J({ ok: true, on: !!body.on, boats: n.boats });
  }
  if (p[2] === 'transfer') {
    if (d.owner !== sid) return fail('own', 'Only the poster can move this post.', 403);
    const token = newId() + newId();
    await env.DB.prepare('UPDATE dilemmas SET claim=? WHERE id=?').bind(token, d.id).run();
    return J({ url: `${url.origin}/claim/${token}` });
  }
  if (p[2] === 'look') {
    if (d.owner !== sid) return fail('own', 'Only the writer can change this.', 403);
    if (!goodLook(body.look)) return fail('text', 'Pick one of ours.');
    await env.DB.prepare('UPDATE dilemmas SET look=? WHERE id=?').bind(body.look, d.id).run();
    cache.feed = null;
    return J({ ok: true, look: body.look });
  }
  if (p[2] === 'flag') { // report one reply
    if (await limited(env, 'report', who)) return fail('rate', 'Slow down a little.', 429);
    const line = await env.DB.prepare('SELECT id FROM replies WHERE id=? AND d=?').bind(+body.r || 0, d.id).first();
    if (!line) return fail('gone', 'That one is gone.', 404);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO flags(r,voter) VALUES(?,?)').bind(line.id, who).run();
    if (r.meta.changes) await env.DB.prepare('UPDATE replies SET flags=flags+1, hidden=CASE WHEN flags+1>=? THEN 1 ELSE hidden END WHERE id=?').bind(HIDE_LINE_AT, line.id).run();
    return J({ ok: true });
  }
  if (p[2] === 'report') {
    if (await limited(env, 'report', who)) return fail('rate', 'Slow down a little.', 429);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO reports(d,voter) VALUES(?,?)').bind(d.id, who).run(); // one report per network, not per cookie
    if (r.meta.changes) await env.DB.prepare('UPDATE dilemmas SET reports=reports+1, hidden=CASE WHEN reports+1>=? THEN 1 ELSE hidden END WHERE id=?').bind(AUTO_HIDE_AT, d.id).run();
    return J({ ok: true });
  }
  return fail('notfound', 'Not found.', 404);
}

// Moderation. Only works once the ADMIN_KEY secret is set on the Worker.
async function admin(req, env, p, body) {
  const key = env.ADMIN_KEY, got = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  if (!key || key.length < 12) return fail('notfound', 'Not found.', 404);
  if (got.length !== key.length || (await sha(got)) !== (await sha(key))) return fail('auth', 'Wrong key.', 401);
  if (p[1] === 'list') {
    const r = await env.DB.prepare('SELECT id,q,ctx,a,b,va,vb,reports,hidden,created,country FROM dilemmas ORDER BY hidden DESC, reports DESC, created DESC LIMIT 200').all();
    const l = await env.DB.prepare('SELECT r.id,r.text,r.flags,r.hidden,r.at,d.q FROM replies r JOIN dilemmas d ON d.id=r.d ORDER BY r.flags DESC, r.id DESC LIMIT 200').all();
    return J({ items: r.results, lines: l.results });
  }
  if (p[1] === 'line' && req.method === 'POST') {
    if (body.keep) await env.DB.prepare('UPDATE replies SET hidden=0, flags=-100000 WHERE id=?').bind(+body.id).run();
    else await env.DB.prepare('UPDATE replies SET hidden=? WHERE id=?').bind(body.hidden ? 1 : 0, +body.id).run();
    return J({ ok: true });
  }
  if (p[1] === 'set' && req.method === 'POST') {
    // hidden: 1 takes a post down. keep: true puts it back and makes it immune to further reports.
    if (body.keep) await env.DB.prepare('UPDATE dilemmas SET hidden=0, reports=-100000 WHERE id=?').bind(String(body.id)).run();
    else await env.DB.prepare('UPDATE dilemmas SET hidden=? WHERE id=?').bind(body.hidden ? 1 : 0, String(body.id)).run();
    return J({ ok: true });
  }
  return fail('notfound', 'Not found.', 404);
}

async function page(env, url, id) {
  let title = 'Should I?', desc = 'Five people can\'t decide. Nudge each one to an answer, then see where everyone else pulls them.';
  if (id) {
    const d = await getD(env, id);
    if (d) { title = d.q; desc = `${d.a} or ${d.b}? ${nameOf(d.id)} can't decide. Which way would you nudge them?`; }
  }
  const og = [
    `<meta name="description" content="${esc(desc)}">`,
    `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:image" content="${esc(url.origin)}/og.png?v=3">`, `<meta property="og:url" content="${esc(url.origin + url.pathname)}">`,
    '<meta property="og:type" content="website">', '<meta property="og:site_name" content="Should I?">',
    '<meta name="twitter:card" content="summary_large_image">',
  ].join('\n');
  return new Response(PAGE.replace('<!--OG-->', og), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' } });
}

async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname;
  if (path === '/og.png') return new Response(Uint8Array.from(atob(OG), c => c.charCodeAt(0)), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /api/\nDisallow: /admin\n', { headers: { 'content-type': 'text/plain' } });
  if (path === '/admin') return env.ADMIN_KEY ? new Response(ADMIN, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }) : new Response('Not found', { status: 404 });

  await init(env);
  // Anonymous identity: a random id in a cookie. No account, no email.
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([a-f0-9-]{36})/);
  const sid = m ? m[1] : crypto.randomUUID();
  const country = (req.cf && req.cf.country) || 'XX';
  let res;
  if (path.startsWith('/api/')) {
    const who = await sha((req.headers.get('cf-connecting-ip') || '0') + '|' + (env.SALT || 'shouldi'));
    res = await api(req, env, url, sid, who, country);
  } else {
    const dm = path.match(/^\/d\/([a-z0-9]{7})$/);
    if (path !== '/' && !dm && !/^\/claim\/[a-z0-9]{14}$/.test(path)) return Response.redirect(url.origin + '/', 302);
    res = await page(env, url, dm && dm[1]);
  }
  if (!m) {
    res = new Response(res.body, res);
    res.headers.append('set-cookie', `sid=${sid}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
  }
  return res;
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { console.error(e && e.stack || e); return fail('server', 'Something broke on our side. Try again.', 500); }
  },
};
