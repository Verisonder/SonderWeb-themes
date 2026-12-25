// Run by .github/workflows/themes.yml. The list lives on the "data" branch, always as one single
// commit, and pictures are files of the "pictures" release: neither leaves a history behind.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { badWords, empty, list, round } from './sync.mjs';

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
const HUB = process.env.GITHUB_API_URL || 'https://api.github.com';
const API = `${HUB}/repos/${repo}`;

async function call(url, { method = 'GET', body, type = 'application/json', ok = [] } = {}) {
  for (let turn = 0; ; turn++) {
    const r = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': type } : {}) },
      body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
    });
    if (r.ok) return r.status === 204 ? null : r.json();
    if (ok.includes(r.status)) return null;
    if (turn < 3 && (r.status >= 500 || r.status === 429 || (r.status === 403 && r.headers.get('retry-after')))) {
      await new Promise((f) => setTimeout(f, 1000 * Math.min(60, +(r.headers.get('retry-after') || 2 ** turn * 2))));
      continue;
    }
    throw Object.assign(new Error(`${method} ${url.replace(API, '')}: ${r.status}`), { network: true });
  }
}

async function all(path) {
  const out = [];
  for (let page = 1; ; page++) {
    const x = await call(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    out.push(...x);
    if (x.length < 100) return out;
  }
}

const after = (since) => (since ? `&since=${encodeURIComponent(since)}` : '');
const gh = {
  issues: (since) => all(`/issues?state=all&sort=updated&direction=asc${after(since)}`),
  comments: (since) => all(`/issues/comments?sort=updated&direction=asc${after(since)}`),
  commentsOf: (n) => all(`/issues/${n}/comments`),
  issue: (n) => call(`/issues/${n}`, { ok: [404, 410] }),
  user: (id) => call(`${HUB}/user/${+id}`, { ok: [404] }),
  named: (name) => call(`${HUB}/users/${encodeURIComponent(name)}`, { ok: [404] }),
};

const git = (...a) => execFileSync('git', ['-C', 'data', ...a], { stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

const home = await call('');
const s = existsSync('data/state.json') ? JSON.parse(readFileSync('data/state.json', 'utf8')) : empty();
const before = JSON.stringify(list(s));
const todo = await round(gh, s, home.owner.id, badWords(), Date.now(), home.owner.login);

// Pictures first: the list never names one that isn't there yet.
let shelf;
if (todo.pictures.length || todo.lost?.length) {
  shelf = await call('/releases/tags/pictures', { ok: [404] })
    ?? await call('/releases', { method: 'POST', body: { tag_name: 'pictures', name: 'Pictures', body: 'The pictures in shared themes.', prerelease: true } });
}
for (const p of todo.pictures) {
  await call(`${shelf.upload_url.replace(/\{.*/, '')}?name=${p.name}`, { method: 'POST', body: p.bytes, type: 'image/jpeg', ok: [422] });
}

mkdirSync('data', { recursive: true });
writeFileSync('data/state.json', JSON.stringify(s));
writeFileSync('data/index.json', JSON.stringify(list(s)));
git('add', '-A');
git('checkout', '-q', '--orphan', 'next');
git('commit', '-q', '-m', 'Shared themes');
git('push', '-q', '-f', 'origin', 'next:data');
console.log(before === JSON.stringify(list(s)) ? 'Nothing new to show' : `${list(s).themes.length} themes`);

// Only tidying up from here: the list is out.
const tidy = async (what, f) => { try { await f(); } catch (e) { console.log(`Couldn't ${what}: ${e.message}`); } };
if (todo.lost?.length) {
  const files = await all(`/releases/${shelf.id}/assets`);
  for (const f of files.filter((f) => todo.lost.includes(f.name))) await tidy('delete a picture', () => call(`/releases/assets/${f.id}`, { method: 'DELETE', ok: [404] }));
}
for (const a of todo.answer) {
  if (a.parts) await tidy('delete the pieces', async () => { for (const c of await gh.commentsOf(a.issue)) if (c.body?.startsWith('part ')) await call(`/issues/comments/${c.id}`, { method: 'DELETE', ok: [404] }); });
  if (a.wipe) await tidy('empty an issue', () => call(`/issues/${a.issue}`, { method: 'PATCH', body: { title: 'Theme', body: '' } }));
  await tidy('answer', () => call(`/issues/${a.issue}/comments`, { method: 'POST', body: { body: a.text } }));
  if (a.close) await tidy('close', () => call(`/issues/${a.issue}`, { method: 'PATCH', body: { state: 'closed' } }));
}
for (const id of todo.drop) await tidy('delete a comment', () => call(`/issues/comments/${id}`, { method: 'DELETE', ok: [404] }));
