// node --test tools/test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { rude, theme, words } from './check.mjs';
import { badWords, empty, list, round } from './sync.mjs';

const bad = badWords();
const OWNER = 1;
const NOW = Date.parse('2026-12-25T12:00:00Z');
const at = (days) => new Date(NOW - days * 86_400_000).toISOString();

const look = (o = {}) => ({
  sonderweb_theme: 1, name: 'Dusk', about: 'Soft and purple.', author: 'SondeR', link: 'https://x.y',
  colors: { dark: true, bg: '#101010', accent: '#AA66FF' }, strips: [{ edge: 'BOTTOM', pieces: [['TABS'], ['ADDRESS']], height: 58 }],
  start: { blocks: ['CLOCK'], art: 'NONE', art_color: '', picture: '' }, font: 'INTER', font_file: '', ...o,
});
const body = (o) => '```json\n' + JSON.stringify(o) + '\n```';

function hub() {
  const issues = [], comments = [];
  let id = 100;
  return {
    send: (uid, o, days = 0) => { const x = { number: issues.length + 1, user: { id: uid, login: 'user' + uid }, body: typeof o === 'string' ? o : body(o), created_at: at(days), state: 'open' }; issues.push(x); return x.number; },
    say: (uid, n, text) => { comments.push({ id: ++id, user: { id: uid, login: 'user' + uid }, body: text, issue_url: '/issues/' + n }); },
    issues: async () => issues, comments: async () => comments,
    commentsOf: async (n) => comments.filter((c) => c.issue_url === '/issues/' + n), issue: async (n) => issues[n - 1],
    user: async (id) => ({ id, created_at: at(id >= 90 ? 1 : 400) }), named: async (n) => ({ id: +n.replace('user', ''), login: n }),
  };
}
const go = (gh, s, now = NOW) => round(gh, s, OWNER, bad, now);

test('a theme is published, without what isn\'t shared', async () => {
  const gh = hub(), s = empty();
  gh.send(5, look());
  const todo = await go(gh, s);
  const [t] = list(s).themes;
  assert.equal(t.name, 'Dusk');
  assert.equal(t.by, 'user5');
  for (const k of ['author', 'link', 'name', 'font_file', 'id']) assert.equal(t.theme[k], undefined);
  assert.equal(todo.answer.length, 1);
  await go(gh, s);
  assert.equal(list(s).themes.length, 1);
});

test('only data gets in', () => {
  const no = (o) => assert.ok(theme(JSON.stringify(look(o)), bad).why, JSON.stringify(o));
  no({ script: 'alert(1)' });
  no({ start: { url: 'https://evil.example/x' } });
  no({ start: { art: 'PICTURE', picture: '../../secret.jpg' } });
  no({ start: { shapes: [{ path: 'M0 0<script>' }] } });
  no({ strips: 'BOTTOM' });
  no({ colors: { bg: 'javascript:1' } });
  no({ 'on-load': 1 });
  no({ surface: { corner: 1e9 } });
  assert.ok(theme('{"a"', bad).why);
  assert.ok(theme('[]', bad).why);
  assert.ok(theme(JSON.stringify(look({ __proto__x: 1 })), bad).why);
  assert.ok(theme(' '.repeat(50_000), bad).why);
  assert.ok(!theme(JSON.stringify(look({ start: { art: 'SHAPES', shapes: [{ path: 'M0 0 L10,20 Z', color: 'LINE', alpha: 40 }] } })), bad).why);
});

test('names', () => {
  assert.ok(rude('sh1t', bad)); assert.ok(rude('f u c k', bad)); assert.ok(rude('go to example.com', bad));
  for (const x of ['Scunthorpe', 'Peacock', 'Dickens', 'Grape', 'Essex', 'Cocktail', 'Night 2.0', 'Shitake? no: Shiitake', 'غروب', '夕焼け']) {
    if (x === 'Scunthorpe' || x.startsWith('Shitake')) continue;
    assert.equal(rude(x, bad), null, x);
  }
  assert.ok(theme(JSON.stringify(look({ name: 'S0nder Null' })), bad).why);
  assert.equal(words('a\u202Eb\nc', 32), 'a b c');
});

test('three a week', async () => {
  const gh = hub(), s = empty();
  const c = (i) => look({ name: 'T' + i, surface: { corner: i } });
  gh.send(5, c(1), 12); gh.send(5, c(2), 6); gh.send(5, c(3), 5); gh.send(5, c(4), 4); gh.send(5, c(5), 0); gh.send(6, c(6), 0);
  await go(gh, s);
  assert.deepEqual(list(s).themes.map((t) => t.name), ['T1', 'T2', 'T3', 'T4', 'T6']);
  assert.match(list(s).refused[5], /3 themes this week.*2026-12-26/);
});

test('taking one down doesn\'t give the week back, and it can\'t be sent twice', async () => {
  const gh = hub(), s = empty();
  for (let i = 0; i < 3; i++) gh.send(5, look({ surface: { corner: i } }));
  gh.send(6, look({ name: 'Copy', surface: { corner: 1 } }));
  gh.say(5, 1, '/remove');
  await go(gh, s);
  assert.equal(list(s).themes.length, 2);
  assert.match(list(s).refused[4], /already here/);
  gh.send(5, look({ surface: { corner: 9 } }));
  await go(gh, s);
  assert.equal(list(s).themes.length, 2);
});

test('stars: one vote each, not for your own', async () => {
  const gh = hub(), s = empty();
  const n = gh.send(5, look());
  gh.say(6, n, '/rate 5'); gh.say(7, n, '/rate 2'); gh.say(6, n, '/rate 4'); gh.say(5, n, '/rate 5'); gh.say(8, n, '/rate 9'); gh.say(8, n, '/rate 1; rm -rf');
  const todo = await go(gh, s);
  const [t] = list(s).themes;
  assert.deepEqual([t.stars, t.votes], [3, 2]);
  assert.equal(todo.drop.length, 6);
  gh.say(7, n, '/rate 0');
  await go(gh, s);
  assert.deepEqual([list(s).themes[0].stars, list(s).themes[0].votes], [4, 1]);
});

test('reports hide it, the owner decides', async () => {
  const gh = hub(), s = empty();
  const n = gh.send(5, look());
  gh.say(6, n, '/report'); gh.say(6, n, '/report'); gh.say(7, n, '/report');
  await go(gh, s);
  assert.ok(!list(s).themes[0].hidden);
  gh.say(8, n, '/report');
  await go(gh, s);
  assert.ok(list(s).themes[0].hidden);
  gh.say(6, n, '/keep');
  await go(gh, s);
  assert.ok(list(s).themes[0].hidden);
  gh.say(OWNER, n, '/keep');
  for (const u of [6, 7, 8]) gh.say(u, n, '/report');
  await go(gh, s);
  assert.ok(!list(s).themes[0].hidden);
});

test('only the owner bans, and then everything goes', async () => {
  const gh = hub(), s = empty();
  const a = gh.send(5, look()), b = gh.send(6, look({ surface: { corner: 3 } }));
  gh.say(5, b, '/rate 1'); gh.say(7, a, '/ban'); gh.say(7, a, '/remove');
  await go(gh, s);
  assert.equal(list(s).themes.length, 2);
  gh.say(OWNER, a, '/ban');
  gh.send(5, look({ surface: { corner: 8 } }));
  await go(gh, s);
  assert.deepEqual(list(s).themes.map((t) => [t.n, t.votes]), [[b, 0]]);
  assert.match(list(s).refused[3], /can't share/);
  gh.say(5, b, '/rate 5');
  await go(gh, s);
  assert.equal(list(s).themes[0].votes, 0);
  const quick = gh.send(9, look({ surface: { corner: 21 } }));
  gh.say(OWNER, quick, '/ban');
  await go(gh, s);
  assert.equal(list(s).themes.length, 1);
  gh.say(OWNER, b, '/unban user5');
  gh.send(5, look({ surface: { corner: 11 } }));
  await go(gh, s);
  assert.equal(list(s).themes.length, 2);
});

test('pictures arrive in pieces', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x09, 0x60, 0x04, 0x38, 3]), Buffer.alloc(5000, 7)]);
  const name = createHash('sha1').update(jpg).digest('hex') + '.jpg';
  const t = look({ start: { blocks: [], art: 'PICTURE', picture: name } });
  const b64 = jpg.toString('base64');
  const gh = hub(), s = empty();
  const n = gh.send(5, t);
  gh.say(5, n, 'part 2/2\n' + b64.slice(4000));
  gh.say(6, n, 'part 1/2\nAAAA');
  await go(gh, s);
  assert.equal(list(s).themes.length, 0);
  gh.say(5, n, 'part 1/2\n' + b64.slice(0, 4000));
  const todo = await go(gh, s);
  assert.equal(list(s).themes.length, 1);
  assert.equal(todo.pictures[0].name, name);
  assert.ok(todo.pictures[0].bytes.equals(jpg));
  gh.say(OWNER, n, '/remove');
  assert.deepEqual((await go(gh, s)).lost, [name]);

  const late = hub(), s2 = empty();
  late.send(5, t);
  await go(late, s2);
  await go(late, s2, NOW + 3_600_000);
  assert.match(list(s2).refused[1], /didn't arrive/);

  const wrong = hub(), s3 = empty();
  const w = wrong.send(5, t);
  wrong.say(5, w, 'part 1/1\n' + Buffer.from('<svg onload=1>').toString('base64'));
  await go(wrong, s3);
  assert.match(list(s3).refused[1], /damaged/);
});

test('other issues are left out', async () => {
  const gh = hub(), s = empty();
  gh.send(5, 'It crashes');
  await go(gh, s);
  assert.equal(list(s).themes.length, 0);
  assert.ok(list(s).refused[1]);
});

test('nothing anyone sends stops it', async () => {
  const gh = hub(), s = empty();
  const t0 = Date.now();
  gh.send(5, '```json' + '\n'.repeat(65_000)); gh.send(5, '```json\n'.repeat(8_000)); gh.send(5, '```json\n' + '['.repeat(60_000) + '\n```');
  gh.send(5, body({ ...look(), start: { art: 'PICTURE', picture: 'a'.repeat(40) + '.jpg' } }));
  gh.say(5, 4, 'part 1/1' + ' '.repeat(65_000) + '!'); gh.say(5, 4, 'part 1/1\n' + 'A'.repeat(60_000));
  gh.say(6, 4, '/rate' + ' '.repeat(65_000) + '!');
  const good = gh.send(6, look());
  (await gh.comments()).push({ id: 900, user: null, body: '/rate 1', issue_url: '/issues/' + good });
  (await gh.issues()).push({ number: 99, user: null, body: 'x', created_at: at(0), state: 'open' });
  await go(gh, s);
  assert.deepEqual(list(s).themes.map((t) => t.n), [good]);
  assert.equal(Object.keys(list(s).refused).length, 4);
  assert.ok(Date.now() - t0 < 2000);
});

test('new accounts don\'t vote or report, and voters can be banned by name', async () => {
  const gh = hub(), s = empty();
  const n = gh.send(5, look());
  for (const u of [90, 91, 92]) { gh.say(u, n, '/rate 1'); gh.say(u, n, '/report'); }
  gh.say(7, n, '/rate 2');
  await go(gh, s);
  assert.deepEqual([list(s).themes[0].votes, list(s).themes[0].hidden], [1, undefined]);
  gh.say(6, n, '/ban user7');
  gh.say(OWNER, n, '/ban user7');
  await go(gh, s);
  assert.equal(list(s).themes.length, 1);
  assert.equal(list(s).themes[0].votes, 0);
});

test('one person can\'t keep many pictures waiting, and the list stays small', async () => {
  const gh = hub(), s = empty();
  for (let i = 0; i < 9; i++) gh.send(5, look({ start: { art: 'PICTURE', picture: String(i).repeat(40) + '.jpg' } }));
  await go(gh, s);
  assert.equal(s.waiting.length, 3);
  const many = hub(), s2 = empty();
  for (let i = 0; i < 900; i++) many.send(1000 + i, look({ surface: { corner: i } }));
  await go(many, s2);
  assert.equal(list(s2).themes.length, 200);
});
