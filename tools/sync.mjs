// Keeps the list of shared themes. Everything people do is an issue or a comment here: this reads
// what's new, checks it, and writes the list the app shows.
import { readFileSync } from 'node:fs';
import { PICTURE, pictureProblem, print, theme } from './check.mjs';

const WEEK = 7 * 86_400_000;
export const A_WEEK = 3;
export const REPORTS = 3;
const PARTS = 8;
/** How many of the best and of the newest are in the list. */
const MOST = 200;
/** How long the pieces of a picture may take to arrive. */
const PATIENCE = 30 * 60_000;

export const empty = () => ({ v: 1, last: 0, since: '', themes: {}, sent: {}, banned: {}, refused: {}, waiting: [] });

// (Plain searches: a clever message can't keep a pattern busy for minutes.)
const OPEN = '```json\n', SHUT = '\n```';
function fence(body) {
  const b = (body || '').replaceAll('\r', '');
  if (!b.startsWith(OPEN)) return null;
  const end = b.indexOf(SHUT, OPEN.length);
  return end < 0 ? null : b.slice(OPEN.length, end);
}
function partOf(body) {
  const b = (body || '').replaceAll('\r', '');
  const m = /^part ([1-9])\/([1-9])\n/.exec(b);
  if (!m || +m[2] > PARTS || +m[1] > +m[2]) return null;
  const data = b.slice(m[0].length);
  return /^[A-Za-z0-9+/=]+$/.test(data) ? { n: +m[1], of: +m[2], data } : null;
}

/** Someone who has been on GitHub for a while: a vote or report from an account made for it doesn't count. */
const AGE = 7 * 86_400_000;
async function settled(gh, s, uid, now) {
  s.old ??= {};
  if (s.old[uid]) return true;
  const u = await gh.user(uid);
  if (!u || !(now - Date.parse(u.created_at) >= AGE)) return false;
  s.old[uid] = 1;
  return true;
}

/**
 * One round. [gh] is GitHub, [s] what was known (changed in place), [now] the time.
 * Returns what to tidy up once the new list is out: comments to delete, answers to give.
 */
export async function round(gh, s, owner, bad, now, ownerName = 'Verisonder') {
  const todo = { ownerName, drop: [], answer: [], pictures: [] };
  const started = new Date(now - 120_000).toISOString();
  const issues = (await gh.issues(s.since)).filter((x) => !x.pull_request && x.user);
  const comments = (await gh.comments(s.since)).filter((c) => c.id > s.last && c.user).sort((a, b) => a.id - b.id);

  const refuse = (x, why) => {
    s.refused[x.number] = { why, at: x.created_at };
    s.waiting = s.waiting.filter((n) => n !== x.number);
    // (What was refused doesn't stay up here either.)
    todo.answer.push({ issue: x.number, text: `Not published: ${why}.`, close: true, wipe: true, parts: true });
  };

  // What the owner says goes first: someone just banned doesn't slip in with a last theme.
  // "/ban name": anyone, also someone who only votes or reports.
  for (const c of comments.filter((c) => c.user.id === owner)) {
    const name = /^\/ban @?([A-Za-z0-9-]{1,39})\s*$/.exec(c.body || '')?.[1];
    const u = name && await gh.named(name);
    if (u && u.id !== owner) ban(s, u.id, u.login, todo);
  }
  // (About a theme that isn't read yet: right after it is.)
  const theirs = comments.filter((c) => c.user.id === owner);
  const later = theirs.filter((c) => !s.themes[+c.issue_url.split('/').pop()]);
  for (const c of theirs) if (!later.includes(c)) command(s, c, owner, todo, true);

  const fresh = issues.filter((x) => !s.themes[x.number] && !s.refused[x.number]);
  for (const n of s.waiting) if (!fresh.some((x) => x.number === n)) { const x = await gh.issue(n); if (x) fresh.push(x); }
  const take = async (x) => {
    if (x.state === 'closed') { s.waiting = s.waiting.filter((n) => n !== x.number); return; }
    const uid = x.user.id;
    if (s.banned[uid]) { refuse(x, 'You can\'t share themes here any more'); return; }
    const text = fence(x.body);
    if (!text) { refuse(x, 'This isn\'t a theme. For anything else about SonderWeb, use its own page'); return; }
    const t = theme(text, bad);
    if (t.why) { refuse(x, t.why); return; }
    const at = Date.parse(x.created_at);
    const recent = (s.sent[uid] || []).filter((d) => at - Date.parse(d) < WEEK);
    if (recent.length >= A_WEEK) {
      const again = new Date(Date.parse(recent[0]) + WEEK).toISOString().slice(0, 10);
      refuse(x, `That's ${A_WEEK} themes this week. You can share the next one from ${again}`);
      return;
    }
    // Pictures still on their way count too, or one person could keep hundreds of them waiting.
    s.pending ??= {};
    for (const n of Object.keys(s.pending)) if (!s.waiting.includes(+n)) delete s.pending[n];
    const others = Object.entries(s.pending).filter(([n, u]) => u === uid && +n !== x.number).length;
    if (t.picture && recent.length + others >= A_WEEK) { refuse(x, `That's ${A_WEEK} themes this week`); return; }
    const mark = print(t.theme);
    if (Object.values(s.themes).some((o) => o.print === mark && !o.gone)) { refuse(x, 'This theme is already here'); return; }
    if (t.picture) {
      const mine = (await gh.commentsOf(x.number)).filter((c) => c.user?.id === uid);
      const parts = new Map();
      let of = 0;
      for (const c of mine) {
        const m = partOf(c.body);
        if (!m) continue;
        of = m.of;
        parts.set(m.n, m.data);
      }
      if (!of || !Array.from({ length: of }, (_, i) => parts.has(i + 1)).every(Boolean)) {
        if (now - at > PATIENCE) refuse(x, 'The picture didn\'t arrive');
        else {
          if (!s.waiting.includes(x.number)) s.waiting.push(x.number);
          s.pending[x.number] = uid;
        }
        return;
      }
      const bytes = Buffer.from(Array.from({ length: of }, (_, i) => parts.get(i + 1)).join(''), 'base64');
      const e = pictureProblem(bytes, t.picture);
      if (e) { refuse(x, e); return; }
      todo.pictures.push({ name: t.picture, bytes });
      todo.drop.push(...mine.filter((c) => partOf(c.body)).map((c) => c.id));
    }
    s.waiting = s.waiting.filter((n) => n !== x.number);
    s.sent[uid] = [...recent, x.created_at];
    s.themes[x.number] = { name: t.name, about: t.about, by: x.user.login, uid, at: x.created_at, print: mark, picture: t.picture, theme: t.theme, votes: {}, reports: {} };
    todo.answer.push({ issue: x.number, text: 'It\'s in SonderWeb now, under Community themes. To take it down, comment `/remove`.' });
  };
  for (const x of fresh.sort((a, b) => a.number - b.number)) {
    // One message nobody thought of mustn't stop all the others.
    try { await take(x); } catch (e) {
      if (e.network) throw e;
      refuse(x, 'This theme can\'t be read');
    }
  }

  for (const c of later) command(s, c, owner, todo, true);
  for (const c of comments.filter((c) => c.user.id !== owner)) {
    if (/^\/(rate|report)\b/.test(c.body || '') && !s.banned[c.user.id] && !(await settled(gh, s, c.user.id, now))) { todo.drop.push(c.id); continue; }
    command(s, c, owner, todo, false);
  }
  if (comments.length) s.last = Math.max(s.last, comments.at(-1).id);
  s.since = started;
  // Old answers aren't needed for ever.
  for (const [n, r] of Object.entries(s.refused)) if (now - Date.parse(r.at) > 4 * WEEK) s.refused[n] = { at: r.at };
  return todo;
}

function command(s, c, owner, todo, isOwner) {
  const m = /^\/(rate|report|remove|keep|ban|unban)\b\s*(.*)$/s.exec((c.body || '').trim());
  if (!m) return;
  const n = +c.issue_url.split('/').pop();
  const t = s.themes[n];
  const uid = c.user.id;
  const [, what, rest] = m;
  if (s.banned[uid] && !isOwner) { todo.drop.push(c.id); return; }
  if (what === 'rate' && t && !t.gone) {
    todo.drop.push(c.id);
    const stars = /^[0-5]$/.test(rest.trim()) ? +rest.trim() : -1;
    if (uid === t.uid || stars < 0) return;
    if (stars === 0) delete t.votes[uid]; else t.votes[uid] = stars;
  } else if (what === 'report' && t && !t.gone) {
    todo.drop.push(c.id);
    if (uid === t.uid || t.reports[uid]) return;
    t.reports[uid] = 1;
    if (!t.kept && !t.hidden && Object.keys(t.reports).length >= REPORTS) {
      t.hidden = true;
      todo.answer.push({ issue: n, text: `@${todo.ownerName} ${REPORTS} people reported this theme, so it's hidden. \`/keep\` puts it back, \`/remove\` takes it down, \`/ban\` also bans who made it.` });
    }
  } else if (what === 'remove' && t && !t.gone && (isOwner || uid === t.uid)) {
    gone(s, n, todo);
  } else if (what === 'keep' && isOwner && t && !t.gone) {
    t.hidden = false;
    t.kept = true;
    t.reports = {};
  } else if (what === 'ban' && !rest.trim() && isOwner && t && t.uid !== owner) {
    ban(s, t.uid, t.by, todo);
  } else if (what === 'unban' && isOwner) {
    const who = rest.trim().replace(/^@/, '').toLowerCase();
    for (const [id, name] of Object.entries(s.banned)) if (who ? name.toLowerCase() === who : t?.uid === +id) delete s.banned[id];
  }
}

/** Everything of theirs goes: themes, stars and reports. */
function ban(s, uid, name, todo) {
  s.banned[uid] = name;
  for (const [n, t] of Object.entries(s.themes)) {
    if (t.uid === uid && !t.gone) gone(s, n, todo);
    if (t.gone) continue;
    delete t.votes[uid];
    delete t.reports[uid];
  }
}

/** Taken down: only that there was one stays, so it isn't read again. */
function gone(s, n, todo) {
  const t = s.themes[n];
  s.themes[n] = { gone: true, uid: t.uid, by: t.by };
  if (t.picture && !Object.values(s.themes).some((o) => o.picture === t.picture)) (todo.lost ??= []).push(t.picture);
  todo.answer.push({ issue: +n, text: 'Taken down.', close: true, wipe: true });
}

/** The list the app reads. */
export function list(s) {
  const all = Object.entries(s.themes).filter(([, t]) => !t.gone).map(([n, t]) => {
    const v = Object.values(t.votes);
    return {
      n: +n, name: t.name, about: t.about, by: t.by, uid: t.uid, at: t.at,
      stars: v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : 0, votes: v.length,
      ...(t.hidden ? { hidden: true } : {}), theme: t.theme,
    };
  });
  // However many are sent, the list stays small enough for a phone: the best and the newest.
  const rank = (t) => (t.stars * t.votes + 3.5 * 4) / (t.votes + 4);
  const keep = new Set([...all].sort((a, b) => rank(b) - rank(a) || b.n - a.n).slice(0, MOST).concat([...all].sort((a, b) => b.n - a.n).slice(0, MOST)).map((t) => t.n));
  const themes = all.filter((t) => keep.has(t.n) || t.hidden).slice(-3 * MOST);
  const refused = Object.fromEntries(Object.entries(s.refused).filter(([, r]) => r.why).sort((a, b) => b[0] - a[0]).slice(0, MOST).map(([n, r]) => [n, r.why]));
  const banned = Object.values(s.banned).sort();
  return { v: 1, themes, refused, banned };
}

export const badWords = () => readFileSync(new URL('./words.txt', import.meta.url), 'utf8')
  .split('\n').map((x) => x.trim().toLowerCase()).filter((x) => x && !x.startsWith('#'));

export { PICTURE };
