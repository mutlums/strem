'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const prowlarr = require('./prowlarr');
const deluge = require('./deluge');
const filebrowser = require('./filebrowser');
const { infoHash, magnetHash } = require('./torrent');
const { quality, tags, episodeMatch, pickFile, humanSize, rankScore } = require('./select');
const { Store } = require('./store');
const { Subs, labelOf, refFor } = require('./subs');
const extra = require('./extra');
const { request, redact } = require('./http');
const pkg = require('../package.json');

const PORT = parseInt(process.env.PORT, 10) || 7010;
// Secret part of every addon URL. Without it nobody can list or start downloads.
const TOKEN = process.env.ADDON_TOKEN || '';
const PLAY_WAIT_MS = parseInt(process.env.PLAY_WAIT_MS, 10) || 20000;
const POLL_MS = parseInt(process.env.POLL_MS, 10) || 2000;
const MAX_ADDS_PER_HOUR = parseInt(process.env.MAX_ADDS_PER_HOUR, 10) || 6;
const MAX_RESULTS = parseInt(process.env.MAX_RESULTS, 10) || 15;
const PLAYBACK = (process.env.PLAYBACK_MODE || 'redirect').toLowerCase(); // redirect | proxy
const CINEMETA = (process.env.CINEMETA_URL || 'https://v3-cinemeta.strem.io').replace(/\/$/, '');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'state.json');
const ASSETS = path.join(__dirname, '..', 'assets');

const store = new Store(DATA_FILE);
const inflight = new Map(); // ref -> Promise<hash>
const recentFail = new Map(); // ref -> { until, msg } after a failed add
const errors = []; // last errors, redacted

function logError(where, e) {
  const msg = redact(e && e.message ? e.message : e);
  errors.unshift({ at: new Date().toISOString(), where, msg });
  errors.length = Math.min(errors.length, 30);
  console.error(`[${where}] ${msg}`);
}

// Turkish .srt next to finished downloads (only with TRANSLATOR_URL set).
const subs = new Subs(store, logError);

function manifest() {
  return {
    id: 'community.seedbox.private.stream',
    version: pkg.version,
    name: 'Seedbox',
    description: 'Özel tracker sonuçlarını listeler; tıklayınca seedbox indirir, bitince oradan oynatır.',
    resources: ['stream', 'subtitles'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: [],
    behaviorHints: { configurable: false },
  };
}

function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  const host = (req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}`;
}

function parseId(type, id) {
  const [imdb, s, e] = id.split(':');
  if (!/^tt\d+$/.test(imdb)) return null;
  if (type === 'series') {
    if (!s || !e) return null;
    return { type, imdb, season: Number(s), episode: Number(e) };
  }
  return { type: 'movie', imdb };
}

async function addMeta(meta) {
  try {
    const res = await request(`${CINEMETA}/meta/${meta.type}/${meta.imdb}.json`, { timeout: 5000 });
    if (res.ok) {
      const m = (await res.json()).meta || {};
      meta.name = m.name || '';
      meta.year = String(m.year || m.releaseInfo || '').slice(0, 4);
    }
  } catch {
    /* title fallback just won't run */
  }
  return meta;
}

function fmtEta(sec) {
  if (!sec || sec < 0) return '';
  if (sec < 90) return `~${Math.round(sec)} sn`;
  if (sec < 5400) return `~${Math.round(sec / 60)} dk`;
  return `~${(sec / 3600).toFixed(1)} sa`;
}

async function streams(req, type, id) {
  const meta = parseId(type, id);
  if (!meta) return [];
  await addMeta(meta);
  let rows = await prowlarr.search(meta);
  if (meta.type === 'series') {
    rows = rows
      .map((r) => ({ ...r, kind: episodeMatch(r.title, meta.season, meta.episode) }))
      .filter((r) => r.kind);
  }
  let torrents = {};
  try {
    torrents = await deluge.allTorrents();
  } catch (e) {
    logError('deluge list', e);
  }
  const base = baseUrl(req);
  const items = rows.map((r) => {
    const ref = refFor(r);
    store.putRef(ref, r);
    const hash = r.infoHash || store.getHash(ref);
    const t = hash ? torrents[hash] : null;
    return { ...r, ref, torrent: t, ready: !!(t && t.progress >= 100) };
  });
  items.sort((a, b) => rankScore(b) - rankScore(a));
  // When a release is already on the seedbox, list only the ready ones (STREAMS_READY_ONLY=off lists all).
  // Otherwise a player that falls back to "another source" mid-play jumps to another cut, where the subtitle
  // synced to the first file is minutes off, and starts downloading a big pack nobody asked for.
  const readyOnly = !/^(off|0|false|no)$/i.test(process.env.STREAMS_READY_ONLY || '');
  const shown = readyOnly && items.some((it) => it.ready) ? items.filter((it) => it.ready) : items;
  const encId = encodeURIComponent(id);
  return shown.slice(0, MAX_RESULTS).map((it) => {
    let state;
    if (it.ready) state = '⚡ Seedbox\'ta hazır';
    else if (it.torrent) state = `⬇️ İndiriliyor %${Math.floor(it.torrent.progress)}`;
    else state = '☁️ Tıklayınca seedbox indirir';
    const q = quality(it.title);
    const line2 = [`💾 ${humanSize(it.size)}`, `👤 ${it.seeders}`, it.indexer, it.freeleech ? '🆓 FL' : '', it.kind === 'pack' ? '📦 Sezon paketi' : '']
      .filter(Boolean)
      .join('  ');
    return {
      name: `Seedbox\n${q || '?'}${it.ready ? ' ⚡' : ''}`,
      title: `${it.title}\n${line2}\n${state}${tags(it.title).length ? '  ' + tags(it.title).join(' ') : ''}`,
      url: `${base}/${TOKEN}/play/${it.ref}/${type}/${encId}`,
      behaviorHints: { bingeGroup: `seedbox-${q}`, notWebReady: true },
    };
  });
}

// Add the torrent to Deluge once (or find it if it's already there). Returns the infohash.
async function ensureAdded(ref, item) {
  const known = store.getHash(ref) || item.infoHash;
  if (known && (await deluge.status(known))) {
    store.setHash(ref, known);
    return known;
  }
  if (inflight.has(ref)) return inflight.get(ref);
  // A failed fetch is not retried for a minute: players retry at once, and trackers answer that with 429.
  const failed = recentFail.get(ref);
  if (failed && failed.until > Date.now()) throw new Error(`waiting after an error: ${failed.msg}`);
  const p = (async () => {
    if (store.addsInLastHour() >= MAX_ADDS_PER_HOUR) throw new Error(`hourly limit: ${MAX_ADDS_PER_HOUR} new torrents`);
    const free = await deluge.freeSpace();
    if (free >= 0 && item.size && free < item.size * 1.05) throw new Error(`not enough disk space (${humanSize(free)} free)`);
    const got = await prowlarr.fetchTorrent(item);
    let hash;
    if (got.torrent) {
      hash = infoHash(got.torrent);
      if (!(await deluge.status(hash))) {
        const added = await deluge.addTorrentFile(`${ref}.torrent`, got.torrent);
        hash = (added || hash).toLowerCase();
        store.noteAdd();
      }
    } else {
      hash = magnetHash(got.magnet);
      if (!hash || !(await deluge.status(hash))) {
        const added = await deluge.addMagnet(got.magnet);
        hash = (added || hash).toLowerCase();
        store.noteAdd();
      }
    }
    store.setHash(ref, hash);
    console.log(`added ${ref} -> ${hash.slice(0, 8)}…`);
    return hash;
  })();
  inflight.set(ref, p);
  try {
    return await p;
  } catch (e) {
    recentFail.set(ref, { until: Date.now() + 60e3, msg: e.message });
    throw e;
  } finally {
    inflight.delete(ref);
  }
}

function sendAsset(res, name, req) {
  const file = path.join(ASSETS, name);
  const stat = fs.statSync(file);
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': stat.size, 'Cache-Control': 'no-store', 'Accept-Ranges': 'none' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function play(req, res, ref, type, id) {
  // Players sometimes probe with HEAD; never start a download for that.
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    return res.end();
  }
  const meta = parseId(type, id);
  if (!meta) return sendAsset(res, 'error.mp4', req);
  let item = store.getRef(ref);
  if (!item) {
    // The server restarted and forgot the list (e.g. a host without a disk): search again and find it.
    try {
      for (const r of await prowlarr.search(await addMeta({ ...meta }))) store.putRef(refFor(r), r);
    } catch (e) {
      logError('re-search', e);
    }
    item = store.getRef(ref);
  }
  if (!item) return sendAsset(res, 'error.mp4', req);
  let hash;
  try {
    hash = await ensureAdded(ref, item);
  } catch (e) {
    logError('add', e);
    return sendAsset(res, 'error.mp4', req);
  }
  subs.want(hash, meta);
  const until = Date.now() + PLAY_WAIT_MS;
  let st;
  for (;;) {
    try {
      st = await deluge.status(hash);
    } catch (e) {
      logError('status', e);
      return sendAsset(res, 'error.mp4', req);
    }
    if (st && (st.progress >= 100 || st.is_finished)) break;
    if (Date.now() >= until) return sendAsset(res, 'downloading.mp4', req);
    await sleep(POLL_MS);
  }
  const file = pickFile(st.files, meta);
  if (!file) {
    logError('play', new Error(`no matching video file in "${st.name}"`));
    return sendAsset(res, 'error.mp4', req);
  }
  const diskPath = `${st.save_path.replace(/\/$/, '')}/${file.path}`;
  try {
    if (PLAYBACK === 'proxy') return proxyFile(req, res, diskPath);
    const url = await filebrowser.shareLink(diskPath);
    res.writeHead(302, { Location: url, 'Cache-Control': 'no-store' });
    res.end();
  } catch (e) {
    logError('share', e);
    sendAsset(res, 'error.mp4', req);
  }
}

async function proxyFile(req, res, diskPath) {
  const up = await filebrowser.rawFile(diskPath, req.headers.range);
  if (!up.ok && up.status !== 206) throw new Error(`Filebrowser raw ${up.status}`);
  const headers = {};
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified']) {
    const v = up.headers.get(h);
    if (v) headers[h] = v;
  }
  res.writeHead(up.status, headers);
  const reader = up.body.getReader();
  req.on('close', () => reader.cancel().catch(() => {}));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!res.write(value)) await new Promise((r) => res.once('drain', r));
  }
  res.end();
}

// The Turkish subtitle files this addon wrote for a video, as a Stremio subtitle list. The player then shows the
// synced file (written next to the download) instead of the subtitle addon's own, unsynced one.
// extra: Stremio's "extra" part of the request ("filename=...&videoSize=..."), when the player sends one.
async function subtitles(req, type, id, extraPart = '') {
  const meta = parseId(type, id);
  if (!meta) return [];
  // Opening a title is enough: if a finished torrent of it is on the seedbox, the addon now works out the
  // subtitle for it even when its play link was never used (no entry yet). That can take a Prowlarr search,
  // so it runs in the background: the list answers now with what is already written, and the next time the
  // title is opened it has the new files.
  subs.ensure(meta).catch((e) => logError('detect', e));
  let filename = '';
  try {
    filename = new URLSearchParams(decodeURIComponent(String(extraPart).replace(/\.json$/, ''))).get('filename') || '';
  } catch (_) {
    filename = '';
  }
  const files = await subs.sidecars(meta, filename);
  const base = baseUrl(req);
  return files.map((f) => {
    const label = labelOf(f.name, f.model, f.synced);
    return {
      id: label.id,
      // Players read the name from different fields: Nuvio from "label" (Subtito sends it there too), others
      // from "title".
      label: label.title,
      title: label.title,
      url: `${base}/${TOKEN}/sub/${Buffer.from(f.path, 'utf8').toString('base64url')}.srt`,
      lang: 'tur',
    };
  });
}

// Only a Turkish subtitle file this addon could have written is served (the name is the Filebrowser path).
const TURKISH_FILE = /\.(tr|tur|turkish|turkce|türkçe)\.(srt|ass|ssa|vtt|sub)$/i;

// The Filebrowser path in a /sub/<base64url>.srt name, or '' when it is not a Turkish subtitle file path.
function subtitlePath(name) {
  const m = /^([A-Za-z0-9_-]+)\.srt$/.exec(name || '');
  if (!m) return '';
  const fbPath = Buffer.from(m[1], 'base64url').toString('utf8');
  if (fbPath[0] !== '/' || /[\\\0]/.test(fbPath) || fbPath.split('/').includes('..')) return '';
  return TURKISH_FILE.test(fbPath) ? fbPath : '';
}

// A subtitle file is small: it is always sent whole, with 200. The player's Range header is not passed on, so
// a part of the file can never go out as if it were all of it.
async function serveSubtitle(req, res, name) {
  const fbPath = subtitlePath(name);
  if (!fbPath) return json(res, 404, { error: 'not found' });
  const up = await filebrowser.rawAt(fbPath);
  if (up.status !== 200 || !up.body) return json(res, 404, { error: 'not found' });
  res.writeHead(200, {
    'Content-Type': 'application/x-subrip; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  if (req.method === 'HEAD') {
    up.body.cancel().catch(() => {});
    return res.end();
  }
  const reader = up.body.getReader();
  req.on('close', () => reader.cancel().catch(() => {}));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!res.write(value)) await new Promise((r) => res.once('drain', r));
  }
  res.end();
}

// Setup check: tries each seedbox app and shows only non-secret facts (no keys, no passwords).
async function selfCheck() {
  const out = {};
  try {
    const res = await request(`${(process.env.PROWLARR_URL || '').replace(/\/$/, '')}/api/v1/indexer`, {
      headers: { 'X-Api-Key': process.env.PROWLARR_API_KEY || '', Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    out.prowlarr = { ok: true, indexers: list.map((i) => ({ id: i.id, name: i.name, privacy: i.privacy, enabled: i.enable, protocol: i.protocol })) };
    const used = await prowlarr.indexerIds();
    out.prowlarr.searching = used.length ? list.filter((i) => used.includes(String(i.id))).map((i) => i.name) : 'all indexers';
  } catch (e) {
    out.prowlarr = { ok: false, error: redact(e.message) };
  }
  try {
    out.deluge = { ok: true, ...(await deluge.info()) };
  } catch (e) {
    out.deluge = { ok: false, error: redact(e.message) };
  }
  try {
    out.filebrowser = { ok: true, ...(await filebrowser.info()) };
  } catch (e) {
    out.filebrowser = { ok: false, error: redact(e.message) };
  }
  out.subtitles = await subs.check();
  return out;
}

function json(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': code === 200 ? 'max-age=30' : 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
    return res.end();
  }
  if (parts[0] === 'health' && parts.length === 1) return json(res, 200, { ok: true, version: pkg.version });
  // A subtitle kept for the translator (internal network only, unguessable name, see extra.js).
  if (parts[0] === 'subsrc' && parts.length === 2) return extra.serve(req, res, parts[1]);
  // Everything else needs the secret token as the first path part.
  if (!TOKEN || parts[0] !== TOKEN) return json(res, 404, { error: 'not found' });
  const rest = parts.slice(1);
  if (rest[0] === 'manifest.json') return json(res, 200, manifest());
  if (rest[0] === 'check') return json(res, 200, await selfCheck());
  if (rest[0] === 'prowlarr-info') {
    try {
      return json(res, 200, { ok: true, info: await prowlarr.info() });
    } catch (e) {
      return json(res, 200, { ok: false, error: redact(e.message) });
    }
  }
  if (rest[0] === 'prowlarr-log') {
    try {
      return json(res, 200, { ok: true, log: await prowlarr.recentLog() });
    } catch (e) {
      return json(res, 200, { ok: false, error: redact(e.message) });
    }
  }
  if (rest[0] === 'status') {
    return json(res, 200, {
      ok: true,
      configured: {
        prowlarr: !!(process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY),
        deluge: !!(process.env.DELUGE_URL && process.env.DELUGE_PASSWORD),
        filebrowser: !!(process.env.FILEBROWSER_URL && process.env.FILEBROWSER_USER),
      },
      playback: PLAYBACK,
      addsInLastHour: store.addsInLastHour(),
      subtitles: { enabled: !!process.env.TRANSLATOR_URL, waiting: subs.pending(), recent: subs.recent },
      errors,
    });
  }
  if (rest[0] === 'stream' && rest.length === 3) {
    const type = rest[1];
    const id = rest[2].replace(/\.json$/, '');
    try {
      return json(res, 200, { streams: await streams(req, type, id) });
    } catch (e) {
      logError('search', e);
      return json(res, 200, { streams: [] });
    }
  }
  if (rest[0] === 'subtitles' && (rest.length === 3 || rest.length === 4)) {
    const type = rest[1];
    const id = rest[2].replace(/\.json$/, '');
    try {
      return json(res, 200, { subtitles: await subtitles(req, type, id, rest[3] || '') });
    } catch (e) {
      logError('subtitles', e);
      return json(res, 200, { subtitles: [] });
    }
  }
  if (rest[0] === 'sub' && rest.length === 2) return serveSubtitle(req, res, rest[1]);
  if (rest[0] === 'play' && rest.length === 4) return play(req, res, rest[1], rest[2], rest[3]);
  return json(res, 404, { error: 'not found' });
}

function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      logError('request', e);
      if (!res.headersSent) json(res, 500, { error: 'internal' });
      else res.end();
    });
  });
}

if (require.main === module) {
  if (!TOKEN || TOKEN.length < 16) {
    console.error('ADDON_TOKEN must be set (16+ random characters).');
    process.exit(1);
  }
  createServer().listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`Seedbox addon on :${PORT} (playback: ${PLAYBACK}, Turkish .srt files: ${process.env.TRANSLATOR_URL ? 'on' : 'off'})`));
  subs.start();
}

module.exports = { createServer, store, subs };
