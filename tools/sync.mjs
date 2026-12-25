// Keeps the list of shared themes. Everything people do is an issue or a comment here: this reads
// what's new, checks it, and writes the list the app shows.
import { readFileSync } from 'node:fs';
import { PICTURE, pictureProblem, print, theme } from './check.mjs';

const WEEK = 7 * 86_400_000;
export const A_WEEK = 3;
export const REPORTS = 3;
const PARTS = 8;
/** How long the pieces of a picture may take to arrive. */
const PATIENCE = 30 * 60_000;

export const empty = () => ({ v: 1, last: 0, since: '', themes: {}, sent: {}, banned: {}, refused: {}, waiting: [] });

const fence = (body) => /```json\s*\n([\s\S]*?)\n```/.exec(body || '')?.[1];
const partOf = (body) => /^part (\d)\/(\d)\s+([A-Za-z0-9+/=\s]+)$/.exec((body || '').trim());

/**
 * One round. [gh] is GitHub, [s] what was known (changed in place), [now] the time.
 * Returns what to tidy up once the new list is out: comments to delete, answers to give.
 */
export async function round(gh, s, owner, bad, now, ownerName = 'Verisonder') {
  const todo = { ownerName, drop: [], answer: [], pictures: [] };
  const started = new Date(now - 120_000).toISOString();
  const issues = (await gh.issues(s.since)).filter((x) => !x.pull_request);
  const comments = (await gh.comments(s.since)).filter((c) => c.id > s.last).sort((a, b) => a.id - b.id);

  const refuse = (x, why) => {
    s.refused[x.number] = { why, at: x.created_at };
    s.waiting = s.waiting.filter((n) => n !== x.number);
    todo.answer.push({ issue: x.number, text: `Not published: ${why}.`, close: true });
  };

  // What the owner says goes first: someone just banned doesn't slip in with a last theme.
  // (About a theme that isn't read yet: right after it is.)
  const theirs = comments.filter((c) => c.user.id === owner);
  const later = theirs.filter((c) => !s.themes[+c.issue_url.split('/').pop()]);
  for (const c of theirs) if (!later.includes(c)) command(s, c, owner, todo, true);

  const fresh = issues.filter((x) => !s.themes[x.number] && !s.refused[x.number]);
  for (const n of s.waiting) if (!fresh.some((x) => x.number === n)) { const x = await gh.issue(n); if (x) fresh.push(x); }
  for (const x of fresh.sort((a, b) => a.number - b.number)) {
    if (x.state === 'closed') { s.waiting = s.waiting.filter((n) => n !== x.number); continue; }
    const uid = x.user.id;
    if (s.banned[uid]) { refuse(x, 'You can\'t share themes here any more'); continue; }
    const text = fence(x.body);
    if (!text) { refuse(x, 'This isn\'t a theme. For anything else about SonderWeb, use its own page'); continue; }
    const t = theme(text, bad);
    if (t.why) { refuse(x, t.why); continue; }
    const at = Date.parse(x.created_at);
    const recent = (s.sent[uid] || []).filter((d) => at - Date.parse(d) < WEEK);
    if (recent.length >= A_WEEK) {
      const again = new Date(Date.parse(recent[0]) + WEEK).toISOString().slice(0, 10);
      refuse(x, `That's ${A_WEEK} themes this week. You can share the next one from ${again}`);
      continue;
    }
    const mark = print(t.theme);
    if (Object.values(s.themes).some((o) => o.print === mark && !o.gone)) { refuse(x, 'This theme is already here'); continue; }
    if (t.picture) {
      const mine = (await gh.commentsOf(x.number)).filter((c) => c.user.id === uid);
      const parts = new Map();
      let of = 0;
      for (const c of mine) {
        const m = partOf(c.body);
        if (!m || +m[2] < 1 || +m[2] > PARTS || +m[1] < 1 || +m[1] > +m[2]) continue;
        of = +m[2];
        parts.set(+m[1], m[3].replace(/\s/g, ''));
      }
      if (!of || parts.size < of) {
        if (now - at > PATIENCE) refuse(x, 'The picture didn\'t arrive');
        else if (!s.waiting.includes(x.number)) s.waiting.push(x.number);
        continue;
      }
      const bytes = Buffer.from([...parts.keys()].sort().map((k) => parts.get(k)).join(''), 'base64');
      const e = pictureProblem(bytes, t.picture);
      if (e) { refuse(x, e); continue; }
      todo.pictures.push({ name: t.picture, bytes });
      todo.drop.push(...mine.filter((c) => partOf(c.body)).map((c) => c.id));
    }
    s.waiting = s.waiting.filter((n) => n !== x.number);
    s.sent[uid] = [...recent, x.created_at];
    s.themes[x.number] = { name: t.name, about: t.about, by: x.user.login, uid, at: x.created_at, print: mark, picture: t.picture, theme: t.theme, votes: {}, reports: {} };
    todo.answer.push({ issue: x.number, text: `**${t.name}** is in SonderWeb now, under Community themes. To take it down, comment \`/remove\`.` });
  }

  for (const c of later) command(s, c, owner, todo, true);
  for (const c of comments.filter((c) => c.user.id !== owner)) command(s, c, owner, todo, false);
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
  } else if (what === 'ban' && isOwner && t && t.uid !== owner) {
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
  const themes = Object.entries(s.themes).filter(([, t]) => !t.gone).map(([n, t]) => {
    const v = Object.values(t.votes);
    return {
      n: +n, name: t.name, about: t.about, by: t.by, uid: t.uid, at: t.at,
      stars: v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : 0, votes: v.length,
      ...(t.hidden ? { hidden: true } : {}), theme: t.theme,
    };
  });
  const refused = Object.fromEntries(Object.entries(s.refused).filter(([, r]) => r.why).map(([n, r]) => [n, r.why]));
  const banned = Object.values(s.banned).sort();
  return { v: 1, themes, refused, banned };
}

export const badWords = () => readFileSync(new URL('./words.txt', import.meta.url), 'utf8')
  .split('\n').map((x) => x.trim().toLowerCase()).filter((x) => x && !x.startsWith('#'));

export { PICTURE };
