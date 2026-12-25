// What a shared theme has to be. A theme is only data: names the app knows, numbers, colours and
// the lines of drawn shapes. Anything else is refused, whatever it's called.
import { createHash } from 'node:crypto';

export const MAX_THEME = 24_000;
/** In dots: more than any phone's screen has. */
const MAX_DOTS = 8_000_000;
export const MAX_PICTURE = 260_000;

const KEY = /^[a-z][a-z_]{0,24}$/;
const NAME = /^[A-Z][A-Z_]{0,24}$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;
const PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-., ]{1,6000}$/;
export const PICTURE = /^[0-9a-f]{40}\.jpg$/;

/** Words for people: one line, nothing invisible or turning the text round. */
export function words(s, max) {
  if (typeof s !== 'string') return '';
  return [...s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();
}

const LINK = /https?:|www\.|\b[\w-]+\.(com|net|org|io|gg|xyz|me|ly|co|ru|app|site|link|info|to|tk|dev)\b/i;
const SWAPS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

function plainLetters(s) {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[013457@$!]/g, (c) => SWAPS[c]);
}

/** Why [s] can't be shown to everyone, or null. [bad]: whole words, or parts of words after a "*". */
export function rude(s, bad) {
  if (LINK.test(s)) return 'has a link in it';
  const text = plainLetters(s);
  const parts = text.split(/[^\p{L}]+/u).filter(Boolean);
  const joined = parts.every((x) => x.length === 1) ? [parts.join('')] : [];
  for (const line of bad) {
    const inside = line.startsWith('*');
    const word = inside ? line.slice(1) : line;
    if ([...parts, ...joined].some((x) => (inside ? x.includes(word) : x === word || x === word + 's'))) return 'has a word in it that isn\'t allowed';
  }
  return null;
}

function data(v, key, depth) {
  if (depth > 6) return 'is too deep';
  if (v === null) return `has nothing at "${key}"`;
  if (typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= 10_000 ? null : `has a number that's too big at "${key}"`;
  if (typeof v === 'string') {
    if (v === '' || NAME.test(v) || COLOR.test(v)) return null;
    if (key === 'path' && PATH.test(v)) return null;
    if (key === 'picture' && PICTURE.test(v)) return null;
    return `has text that isn't allowed at "${key}"`;
  }
  if (Array.isArray(v)) {
    if (v.length > 60) return `has too much at "${key}"`;
    for (const x of v) { const e = data(x, key, depth + 1); if (e) return e; }
    return null;
  }
  const keys = Object.keys(v);
  if (keys.length > 40) return `has too much at "${key}"`;
  for (const k of keys) {
    if (!KEY.test(k)) return 'has a name in it that isn\'t allowed';
    const e = data(v[k], k, depth + 1);
    if (e) return e;
  }
  return null;
}

/** The theme in [text], cleaned: { theme, name, about, picture } or { why }. */
export function theme(text, bad) {
  if (text.length > MAX_THEME) return { why: 'The theme is too big' };
  let o;
  try { o = JSON.parse(text); } catch { return { why: 'This isn\'t a theme' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o) || o.sonderweb_theme !== 1) return { why: 'This isn\'t a theme' };
  const name = words(o.name, 32);
  const about = words(o.about, 120);
  if (!name) return { why: 'The theme needs a name' };
  if (/^(veri)?sonder/.test(plainLetters(name).replace(/[^a-z]/g, ''))) return { why: 'The name can\'t be SondeR\'s' };
  for (const [what, s] of [['name', name], ['description', about]]) {
    const e = rude(s, bad);
    if (e) return { why: `The ${what} ${e}` };
  }
  // Filled in here, or not shared (a font file is someone else's work, and big).
  for (const k of ['id', 'name', 'author', 'credit', 'link', 'about', 'font_file']) delete o[k];
  if (o.font === 'OWN') o.font = 'INTER';
  if (!o.colors || !Array.isArray(o.strips)) return { why: 'The theme isn\'t complete' };
  const e = data(o, 'theme', 0);
  if (e) return { why: 'The theme ' + e };
  // A picture only where one is used, and only that one.
  const picture = o.start?.art === 'PICTURE' && o.start.picture ? o.start.picture : '';
  if (o.start && !picture) delete o.start.picture;
  if (o.start?.art === 'PICTURE' && !picture) return { why: 'The picture is missing' };
  return { theme: o, name, about, picture };
}

const sorted = (v) => Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;

/** The same for the same look, whatever it's called. */
export const print = (o) => createHash('sha256').update(JSON.stringify(sorted(o))).digest('hex').slice(0, 24);

/** Whether [b] is the JPEG called [name], no bigger than a screen. Null when fine. */
export function pictureProblem(b, name) {
  if (b.length > MAX_PICTURE) return 'The picture is too big';
  if (createHash('sha1').update(b).digest('hex') + '.jpg' !== name) return 'The picture arrived damaged';
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return 'The picture isn\'t a JPEG';
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) break;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = b.readUInt16BE(i + 5), w = b.readUInt16BE(i + 7);
      return w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= MAX_DOTS ? null : 'The picture is too big';
    }
    // Where a photo was taken and on what isn't anyone's business: the app sends none of it.
    if (m === 0xe1) return 'The picture has hidden details in it';
    i += 2 + b.readUInt16BE(i + 2);
  }
  return 'The picture can\'t be read';
}
