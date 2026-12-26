'use strict';

// One more subtitle addon (any Stremio subtitle addon, e.g. a personal Subtito link) as a source for the
// Turkish .srt next to finished downloads.
//  - If it lists a Turkish subtitle for the video, that one is used as it is (no translation).
//  - Otherwise its subtitle (English first) can be translated: this addon downloads it, keeps it in memory
//    and serves it to the translator at an internal, unguessable address (/subsrc/<id>.srt), so the
//    personal link never leaves this addon.
//
// SUBS_EXTRA_ADDON_URL: the addon's full link, as installed in a player (".../manifest.json" may stay on).
//   It can hold a personal key, so it is only ever logged and shown as its host name.
// SUBS_SOURCE_BASE: the address the translator reaches this addon at (default http://nuvio-seedbox:<PORT>).

const crypto = require('crypto');
const zlib = require('zlib');
const { request } = require('./http');

const TURKISH = /^(tr|tur|turkish|türkçe|turkce)([-_ ].*)?$/i;
// Subtito lists its own AI translations under made-up codes: "Tur" and three letters, one code per model
// ("Turuqe", "Turpby" seen). Turkmen ("Turkmen", "tuk", "tk") is not Turkish.
const TURKISH_AI = /^tur[a-z]{3}$/i;
const NOT_TURKISH = /^turkm/i;
const ENGLISH = /^(en|eng|english)([-_ ].*)?$/i;
const KEEP_MS = 2 * 86400e3; // translator jobs may come back for the source for this long
const KEEP_MAX = 50;
const MAX_BYTES = 5 * 1024 * 1024;

function base() {
  return (process.env.SUBS_EXTRA_ADDON_URL || '').trim().replace(/^["']|["']$/g, '').replace(/\/manifest\.json$/, '').replace(/\/+$/, '');
}

function host() {
  try {
    return new URL(base()).host;
  } catch (_) {
    return '';
  }
}

function enabled() {
  return /^https?:$/.test((() => {
    try {
      return new URL(base()).protocol;
    } catch (_) {
      return '';
    }
  })());
}

// An error that says only which host failed and how (never the link, which can hold a key).
function hostError(what, err) {
  const code = (err && err.cause && err.cause.code) || (err && err.name === 'AbortError' ? 'timeout' : '');
  return new Error(`${host()} ${what}${code ? ` (${code})` : ''}`);
}

const isTurkishAi = (lang) => {
  const l = String(lang || '').trim();
  return TURKISH_AI.test(l) && !NOT_TURKISH.test(l) && !TURKISH.test(l);
};
const isTurkish = (lang) => {
  const l = String(lang || '').trim();
  return (TURKISH.test(l) || isTurkishAi(l)) && !NOT_TURKISH.test(l);
};
const isEnglish = (lang) => ENGLISH.test(String(lang || '').trim());

// The addon's subtitles for a film or episode: [{ url, lang }]. Asked like a player asks (with the file name),
// and again without it if the addon does not take that.
async function list(type, id, extra) {
  const ask = async (path) => {
    let res;
    try {
      res = await request(`${base()}${path}`, { timeout: 60000 });
    } catch (err) {
      throw hostError('did not answer', err);
    }
    if (!res.ok) return { status: res.status };
    try {
      return { subs: ((await res.json()).subtitles || []).filter((s) => s && typeof s.url === 'string' && /^https?:\/\//.test(s.url)) };
    } catch (_) {
      throw hostError('answer is not a subtitle list');
    }
  };
  let r = extra ? await ask(`/subtitles/${type}/${id}/${extra}.json`) : { status: 0 };
  if (!r.subs) r = await ask(`/subtitles/${type}/${id}.json`);
  if (!r.subs) throw new Error(`${host()} list ${r.status}`);
  return r.subs.map((s) => ({ url: s.url, lang: String(s.lang || '') }));
}

// Bytes -> text: gzip unpacked, UTF-8, or the Turkish Windows code page that old .srt files often use.
function toText(buf) {
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: MAX_BYTES * 4 });
  if (buf[0] === 0x50 && buf[1] === 0x4b) return ''; // zip archive: not handled
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch (_) {
    try {
      return new TextDecoder('windows-1254').decode(buf);
    } catch (__) {
      return buf.toString('latin1');
    }
  }
}

// WebVTT -> SRT (other text stays as it is).
function toSrt(text) {
  const t = String(text).replace(/\r\n?/g, '\n');
  if (!/^\s*WEBVTT/.test(t)) return t;
  const ts = (x) => {
    const p = x.trim().split(':');
    if (p.length === 2) p.unshift('00');
    return `${p[0].padStart(2, '0')}:${p[1]}:${p[2].replace('.', ',')}`;
  };
  const cues = [];
  for (const block of t.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue; // header, NOTE, STYLE, REGION
    const [a, rest] = lines[i].split('-->');
    const b = rest.trim().split(/\s+/)[0];
    const body = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (body) cues.push(`${cues.length + 1}\n${ts(a)} --> ${ts(b)}\n${body}\n`);
  }
  return cues.join('\n');
}

// The cues of an SRT text as [startMs, endMs].
const CUE = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g;
function cueMs(p) {
  const ms = (h, m, s, f) => ((+h * 60 + +m) * 60 + +s) * 1000 + +String(f).padEnd(3, '0');
  return [ms(p[1], p[2], p[3], p[4]), ms(p[5], p[6], p[7], p[8])];
}

// While its AI translation is still running Subtito answers with a one-cue "your subtitles are being made"
// notice. That is not a subtitle: a real one never has a single cue covering most of the film. Treating it as
// ready wrote that notice next to the video (and reported it as synced).
const NOT_READY_MS = 300000;
function notReady(srt) {
  const cues = [...String(srt).matchAll(CUE)].map(cueMs);
  if (cues.length > 1) return false;
  return !cues.length || cues[0][1] - cues[0][0] > NOT_READY_MS;
}

// Download one of the addon's subtitles as SRT text ('' if it is not a usable subtitle).
async function download(url) {
  let res;
  try {
    res = await request(url, { timeout: 60000 });
  } catch (err) {
    throw hostError('subtitle download failed', err);
  }
  if (!res.ok) return '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) return '';
  const srt = toSrt(toText(buf));
  if (!/-->/.test(srt)) return '';
  return notReady(srt) ? '' : srt;
}

// The first Turkish subtitle of the list that downloads fine ('' if none).
async function turkish(subs) {
  for (const s of subs.filter((x) => isTurkish(x.lang)).slice(0, 3)) {
    const srt = await download(s.url);
    if (srt) return srt;
  }
  return '';
}

// Up to max different Turkish subtitles of the list that download fine (two entries with the same text count once).
async function turkishAll(subs, max = 2) {
  const out = [];
  const seen = new Set();
  // Subtitles listed under a usual Turkish code first, the addon's own AI translations after them.
  const tr = subs.filter((x) => isTurkish(x.lang));
  const ordered = [...tr.filter((x) => !isTurkishAi(x.lang)), ...tr.filter((x) => isTurkishAi(x.lang))];
  for (const s of ordered.slice(0, max + 3)) {
    if (out.length >= max) break;
    const srt = await download(s.url);
    const key = srt.replace(/\s+/g, ' ').trim();
    if (srt && !seen.has(key)) {
      seen.add(key);
      out.push(srt);
    }
  }
  return out;
}

// A subtitle to translate: English first, then any other non-Turkish one ('' if none).
async function source(subs) {
  const rest = subs.filter((x) => !isTurkish(x.lang));
  const order = [...rest.filter((x) => isEnglish(x.lang)), ...rest.filter((x) => !isEnglish(x.lang))];
  for (const s of order.slice(0, 3)) {
    const srt = await download(s.url);
    if (srt) return srt;
  }
  return '';
}

// --- Sources kept for the translator ---
const kept = new Map(); // id -> { text, at }
const SECRET = crypto.randomBytes(32);

// Keep a subtitle text and return the address the translator fetches it from. Same text, same address,
// so tries while a translation runs land on the same translator job.
function keep(text) {
  const now = Date.now();
  for (const [k, v] of kept) if (now - v.at > KEEP_MS) kept.delete(k);
  const id = crypto.createHmac('sha256', process.env.ADDON_TOKEN || SECRET).update(text).digest('hex').slice(0, 40);
  kept.delete(id);
  kept.set(id, { text, at: now });
  while (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value);
  const self = (process.env.SUBS_SOURCE_BASE || `http://nuvio-seedbox:${parseInt(process.env.PORT, 10) || 7010}`).replace(/\/+$/, '');
  return `${self}/subsrc/${id}.srt`;
}

// GET /subsrc/<id>.srt: only for the translator on the internal network (requests that came in through the
// public web proxy are refused). Returns true if it answered.
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'cf-connecting-ip'];
function serve(req, res, name) {
  const m = /^([0-9a-f]{40})\.srt$/.exec(name || '');
  const e = m && kept.get(m[1]);
  if (!e || PROXY_HEADERS.some((h) => req.headers[h]) || Date.now() - e.at > KEEP_MS) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return true;
  }
  res.writeHead(200, { 'Content-Type': 'application/x-subrip; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(e.text);
  return true;
}

async function check() {
  if (!enabled()) return base() ? { ok: false, error: 'SUBS_EXTRA_ADDON_URL is not an http(s) link' } : undefined;
  const out = { host: host() };
  try {
    const res = await request(`${base()}/manifest.json`, { timeout: 30000 });
    const mf = res.ok ? await res.json() : null;
    Object.assign(out, res.ok ? { ok: true, name: mf && mf.name } : { ok: false, error: `HTTP ${res.status}` });
  } catch (err) {
    Object.assign(out, { ok: false, error: hostError('did not answer', err).message });
  }
  return out;
}

module.exports = { enabled, host, list, turkish, turkishAll, source, keep, serve, check, toSrt, toText, isTurkish, isTurkishAi, notReady };
