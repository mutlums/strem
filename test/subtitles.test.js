'use strict';

// The addon's own subtitle list (/subtitles) and subtitle files (/sub), and finding a finished torrent of a
// title that was opened, with fake Prowlarr, Deluge and Filebrowser servers. Nothing real is contacted.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const TOKEN = 'secret-token-1234567890';
const DETECT_MS = 400;
const SRT_A = '1\n00:00:01,000 --> 00:00:02,000\nMerhaba\n\n2\n00:00:03,000 --> 00:00:04,000\nDünya\n';

const calls = { search: [], raw: [] };
let searchDelayMs = 0;
// Prowlarr rows by IMDb id. Private trackers often leave infoHash out.
const rowsFor = {
  tt0000002: [{ protocol: 'torrent', title: 'Film Two 2024 1080p BluRay x264-GRP', guid: 'g2', downloadUrl: 'http://127.0.0.1:1/2', indexer: 'MyTracker' }],
  tt0000005: [{ protocol: 'torrent', title: 'Film.Five.2024.720p-GRP', guid: 'g5', downloadUrl: 'http://127.0.0.1:1/5', infoHash: 'H5' }],
  tt0000006: [{ protocol: 'torrent', title: 'Some.Other.Release.2024-XYZ', guid: 'g6', downloadUrl: 'http://127.0.0.1:1/6' }],
  tt0000007: [{ protocol: 'torrent', title: 'Film.Seven.2024.1080p-GRP', guid: 'g7', downloadUrl: 'http://127.0.0.1:1/7' }],
  tt0000008: [
    { protocol: 'torrent', title: 'Show.S01E01.1080p-GRP', guid: 'g8a', downloadUrl: 'http://127.0.0.1:1/8a' },
    { protocol: 'torrent', title: 'Show.S01E02.1080p-GRP', guid: 'g8b', downloadUrl: 'http://127.0.0.1:1/8b' },
  ],
};
const done = (name, files) => ({ name, progress: 100, is_finished: true, state: 'Seeding', save_path: '/home/u/downloads', files });
const torrents = {
  ha: done('A', [{ path: 'A/A.mkv', size: 5e9 }]),
  h2: done('Film.Two.2024.1080p.BluRay.x264-GRP', [{ path: 'Film.Two.2024.1080p.BluRay.x264-GRP/Film.Two.mkv', size: 5e9 }]),
  h5: done('Film.Five.2024.720p-GRP', [{ path: 'Film.Five.2024.720p-GRP.mkv', size: 2e9 }]),
  h7: { ...done('Film.Seven.2024.1080p-GRP', [{ path: 'F7.mkv', size: 1e9 }]), progress: 50, is_finished: false },
  h8: done('Show.S01E02.1080p-GRP', [{ path: 'Show.S01E02.1080p-GRP.mkv', size: 1e9 }]),
};
const dirs = {
  '/downloads/A/': ['A.mkv', 'A.Subtito.tr.srt', 'A.Luna.tr.srt', 'A.en.srt', 'B.tr.srt'],
  '/downloads/Moved/': ['B.mkv', 'B.tr.srt'],
};
const files = { '/downloads/A/A.Subtito.tr.srt': SRT_A, '/downloads/A/A.Luna.tr.srt': SRT_A, '/downloads/A/A.mkv': 'video' };

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
  });
}
function body(req) {
  return new Promise((r) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => r(b));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let prowlarrSrv, delugeSrv, fbSrv, app, appUrl, subs, store, extra, subsMod;

test.before(async () => {
  prowlarrSrv = await listen(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/v1/indexer') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 7, name: 'MyTracker', privacy: 'private', enable: true, protocol: 'torrent' }]));
    }
    if (u.pathname === '/api/v1/search') {
      const q = u.searchParams.get('query');
      calls.search.push(q);
      if (searchDelayMs) await sleep(searchDelayMs);
      const imdb = (/ImdbId:(tt\d+)/.exec(q) || [])[1];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rowsFor[imdb] || []));
    }
    res.writeHead(404);
    res.end();
  });

  delugeSrv = await listen(async (req, res) => {
    const { method, params, id } = JSON.parse(await body(req));
    let result = null;
    if (method === 'auth.login') {
      res.setHeader('Set-Cookie', '_session_id=abc; Path=/');
      result = true;
    } else if (method === 'web.connected') result = true;
    else if (method === 'core.get_torrent_status') result = torrents[params[0]] || {};
    else if (method === 'core.get_torrents_status') {
      result = {};
      for (const [h, t] of Object.entries(torrents)) result[h] = { name: t.name, progress: t.progress, state: t.state, total_size: 1 };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id, result, error: null }));
  });

  fbSrv = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/login') {
      res.writeHead(200);
      return res.end('JWT');
    }
    if (u.pathname.startsWith('/api/resources')) {
      const p = decodeURIComponent(u.pathname.slice('/api/resources'.length));
      if (!dirs[p]) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items: dirs[p].map((name) => ({ name, isDir: false })) }));
    }
    if (u.pathname.startsWith('/api/raw')) {
      const p = decodeURIComponent(u.pathname.slice('/api/raw'.length));
      calls.raw.push({ path: p, range: req.headers.range || '' });
      if (!(p in files)) { res.writeHead(404); return res.end(); }
      const buf = Buffer.from(files[p], 'utf8');
      // Like Filebrowser: a Range header gets only that part, with 206.
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        const end = m[2] ? Number(m[2]) : buf.length - 1;
        res.writeHead(206, { 'Content-Range': `bytes ${m[1]}-${end}/${buf.length}` });
        return res.end(buf.subarray(Number(m[1]), end + 1));
      }
      res.writeHead(200);
      return res.end(buf);
    }
    res.writeHead(404);
    res.end();
  });

  const p = (s) => `http://127.0.0.1:${s.address().port}`;
  Object.assign(process.env, {
    ADDON_TOKEN: TOKEN,
    PROWLARR_URL: p(prowlarrSrv),
    PROWLARR_API_KEY: 'PKEY',
    DELUGE_URL: p(delugeSrv),
    DELUGE_PASSWORD: 'DPASS',
    FILEBROWSER_URL: p(fbSrv),
    FILEBROWSER_USER: 'u',
    FILEBROWSER_PASSWORD: 'FPASS',
    DELUGE_PATH_PREFIX: '/home/u/downloads',
    FILEBROWSER_PATH_PREFIX: '/downloads',
    CINEMETA_URL: 'http://127.0.0.1:1',
    TRANSLATOR_URL: 'http://127.0.0.1:1/tr',
    SUBS_SYNC: 'off',
    SUBS_DETECT_MS: String(DETECT_MS),
    DATA_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-subs-')), 'state.json'),
  });
  const server = require('../src/server');
  subs = server.subs;
  store = server.store;
  extra = require('../src/extra');
  subsMod = require('../src/subs');
  // Only what ensure() decides is tested here; writing the files is covered in subs.test.js.
  subs.tick = () => Promise.resolve();
  app = await new Promise((r) => { const s = server.createServer().listen(0, '127.0.0.1', () => r(s)); });
  appUrl = `http://127.0.0.1:${app.address().port}`;

  // Videos the addon already has subtitles for: one still in Deluge, one whose torrent was removed (the files
  // stay where they were written).
  store.data.subs.ha = { since: Date.now(), metas: { tt0000001: { type: 'movie', imdb: 'tt0000001', tries: 0, next: 0, result: 'written' } } };
  store.data.subs.hgone = { since: Date.now(), metas: { tt0000003: { type: 'movie', imdb: 'tt0000003', tries: 0, next: 0, result: 'written', dir: '/downloads/Moved', video: 'B.mkv' } } };
});

test.after(() => {
  for (const s of [prowlarrSrv, delugeSrv, fbSrv, app]) s.close();
});

const get = (u, opts) => fetch(`${appUrl}/${TOKEN}${u}`, opts);
const list = async (id) => (await (await get(`/subtitles/movie/${id}.json`)).json()).subtitles;
const known = (imdb) => Object.keys(store.data.subs).find((h) => store.data.subs[h].metas[imdb]) || '';
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');

test('labels say which Turkish file it is; release names compare across sites', () => {
  const { labelOf, normName } = subsMod;
  assert.deepStrictEqual(labelOf('Film.Subtito.tr.srt'), { title: 'Türkçe (senkronlu, Subtito)', id: 'seedbox-synced-subtito' });
  assert.deepStrictEqual(labelOf('Film.Subtito2.tr.srt'), { title: 'Türkçe (senkronlu, Subtito 2)', id: 'seedbox-synced-subtito2' });
  assert.deepStrictEqual(labelOf('Film.Luna.tr.srt'), { title: 'Türkçe (senkronlu, Luna)', id: 'seedbox-synced-luna' });
  assert.deepStrictEqual(labelOf('Film.tr.srt'), { title: 'Türkçe (senkronlu)', id: 'seedbox-synced' });
  assert.strictEqual(normName('Film.Two.2024.1080p.BluRay.x264-GRP'), normName('Film Two 2024 1080p BluRay x264-GRP'));
  assert.strictEqual(normName('Film.Two.2024-GRP.mkv'), normName('Film Two 2024 GRP'));
  assert.notStrictEqual(normName('Film.Two.2024-GRP'), normName('Film.Two.2023-GRP'));
});

test('titles from the settings are the ones the file names use', (t) => {
  // The file names drop everything but letters and digits; the labels must look for the same title.
  process.env.SUBS_EXTRA_TITLE = 'Sub tito!';
  t.after(() => delete process.env.SUBS_EXTRA_TITLE);
  assert.strictEqual(subsMod.sidecarName('Film.mkv', 'Subtito'), 'Film.Subtito.tr.srt');
  assert.strictEqual(subsMod.labelOf('Film.Subtito.tr.srt').title, 'Türkçe (senkronlu, Subtito)');
});

test('"subtitles are being made" notice is not a subtitle', () => {
  assert.ok(extra.notReady('1\n00:00:00,000 --> 01:59:00,000\nAltyazılarınız hazırlanıyor\n'));
  assert.ok(extra.notReady('no cues at all'));
  assert.ok(!extra.notReady('1\n00:00:01,000 --> 00:00:03,000\nKısa tek satır\n'));
  assert.ok(!extra.notReady(SRT_A));
});

test('subtitle list: the Turkish files next to the video, labelled, with addon links', async () => {
  const subtitles = await list('tt0000001');
  assert.deepStrictEqual(subtitles.map((s) => s.title).sort(), ['Türkçe (senkronlu, Luna)', 'Türkçe (senkronlu, Subtito)']);
  for (const s of subtitles) {
    assert.strictEqual(s.lang, 'tur');
    assert.strictEqual(s.label, s.title, 'name also in "label" (Nuvio reads that one)');
    assert.match(s.url, new RegExp(`^${appUrl}/${TOKEN}/sub/[A-Za-z0-9_-]+\\.srt$`));
  }
  const sub = subtitles.find((s) => s.title.includes('Subtito'));
  assert.ok(sub.url.endsWith(`/${b64('/downloads/A/A.Subtito.tr.srt')}.srt`));
  // A known title never searches Prowlarr.
  assert.ok(!calls.search.some((q) => q.includes('tt0000001')));
});

test('torrent gone from Deluge: the files are found in the folder they were written to', async () => {
  const subtitles = await list('tt0000003');
  assert.strictEqual(subtitles.length, 1);
  assert.strictEqual(subtitles[0].title, 'Türkçe (senkronlu)');
  assert.ok(subtitles[0].url.endsWith(`/${b64('/downloads/Moved/B.tr.srt')}.srt`));
});

test('subtitle file: sent whole with 200 even when the player asks for a part', async () => {
  const url = `/sub/${b64('/downloads/A/A.Subtito.tr.srt')}.srt`;
  calls.raw.length = 0;
  const res = await get(url, { headers: { Range: 'bytes=0-9' } });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-range'), null);
  assert.match(res.headers.get('content-type'), /subrip/);
  assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
  assert.strictEqual(await res.text(), SRT_A);
  assert.deepStrictEqual(calls.raw, [{ path: '/downloads/A/A.Subtito.tr.srt', range: '' }]);
});

test('subtitle file: only Turkish subtitle paths, only base64url names, only with the token', async () => {
  calls.raw.length = 0;
  const bad = [
    `/sub/${b64('/downloads/A/A.mkv')}.srt`, // not a subtitle
    `/sub/${b64('/downloads/A/A.en.srt')}.srt`, // not Turkish
    `/sub/${b64('/downloads/../etc/x.tr.srt')}.srt`, // leaves the folder
    `/sub/${b64('downloads/A/A.Luna.tr.srt')}.srt`, // not absolute
    `/sub/${b64('/downloads/A/A.Subtito.tr.srt')}.vtt`, // wrong ending
    `/sub/${encodeURIComponent('L2Rvd25sb2Fkcy9BL0EuU3VidGl0by50ci5zcnQ=')}.srt`, // plain base64 padding
  ];
  for (const u of bad) assert.strictEqual((await get(u)).status, 404, u);
  assert.strictEqual(calls.raw.length, 0, 'nothing was read from Filebrowser');
  assert.strictEqual((await get(`/sub/${b64('/downloads/A/Missing.tr.srt')}.srt`)).status, 404);
  const noToken = await fetch(`${appUrl}/sub/${b64('/downloads/A/A.Subtito.tr.srt')}.srt`);
  assert.strictEqual(noToken.status, 404);
});

test('opening a title does not wait for the Prowlarr search; the torrent is found by its name', async () => {
  searchDelayMs = 1500;
  const t0 = Date.now();
  const subtitles = await list('tt0000002');
  assert.ok(Date.now() - t0 < 1000, `list answered in ${Date.now() - t0} ms`);
  assert.deepStrictEqual(subtitles, []);
  assert.strictEqual(known('tt0000002'), '', 'not found yet: the search is still running');
  // The search had no infohash; the finished Deluge torrent with the same release name is the one.
  for (let i = 0; i < 40 && !known('tt0000002'); i++) await sleep(100);
  assert.strictEqual(known('tt0000002'), 'h2');
  searchDelayMs = 0;
});

test('detection: infohash first, unfinished or other releases are left alone, episodes must match', async () => {
  await subs.ensure({ type: 'movie', imdb: 'tt0000005' });
  assert.strictEqual(known('tt0000005'), 'h5');
  await subs.ensure({ type: 'movie', imdb: 'tt0000006' }); // a release Deluge does not have
  assert.strictEqual(known('tt0000006'), '');
  await subs.ensure({ type: 'movie', imdb: 'tt0000007' }); // same name, but not finished
  assert.strictEqual(known('tt0000007'), '');
  // The season search lists E01 and E02; only E02 is on the seedbox, so E01 gets nothing.
  await subs.ensure({ type: 'series', imdb: 'tt0000008', season: 1, episode: 1 });
  assert.strictEqual(known('tt0000008:1:1'), '');
  await subs.ensure({ type: 'series', imdb: 'tt0000008', season: 1, episode: 2 });
  assert.strictEqual(known('tt0000008:1:2'), 'h8');
});

test('detection: one search per title per wait, and old titles are forgotten', async () => {
  const n = () => calls.search.filter((q) => q.includes('tt0000006')).length;
  const before = n();
  await subs.ensure({ type: 'movie', imdb: 'tt0000006' });
  await subs.ensure({ type: 'movie', imdb: 'tt0000006' });
  assert.ok(n() - before <= 1);
  await sleep(DETECT_MS + 50);
  const mid = n();
  await subs.ensure({ type: 'movie', imdb: 'tt0000006' });
  assert.strictEqual(n(), mid + 1, 'searched again after the wait');
  // Only titles still within their wait are kept.
  for (const at of Object.values(subs.detected)) assert.ok(Date.now() - at < DETECT_MS);
  assert.ok(!('tt0000005' in subs.detected));
});

test('a state file without a subtitle list: no error, the list is made', async () => {
  delete store.data.subs;
  await subs.ensure({ type: 'movie', imdb: 'tt0000099' });
  assert.deepStrictEqual(await list('tt0000098'), []);
  assert.strictEqual(typeof store.data.subs, 'object');
  await subs.ensure({ type: 'movie', imdb: 'tt0000005' });
  assert.strictEqual(known('tt0000005'), 'h5');
});

test('Subtito file written before the model was noted: the list finds the model by its lines, once', async (t) => {
  const GEMINI = SRT_A.replace('00:00:01,000', '00:00:01,700').replace('00:00:03,000', '00:00:03,700'); // same lines, other times
  const LUNA = '1\n00:00:01,000 --> 00:00:02,000\nSelam\n\n2\n00:00:03,000 --> 00:00:04,000\nAlem\n';
  const asked = [];
  const exSrv = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    const base = `http://127.0.0.1:${exSrv.address().port}/k`;
    asked.push(u.pathname);
    if (u.pathname === '/k/subtitles/movie/tt0000001.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ subtitles: [
        { lang: 'eng', url: `${base}/en.srt` },
        { lang: 'Turpby', label: '🌙 GPT-6 Luna', url: `${base}/luna.srt` },
        { lang: 'Turuqe', label: '⚡ Gemini 3.8 Flash', url: `${base}/gemini.srt` },
      ] }));
    }
    if (u.pathname === '/k/luna.srt') { res.writeHead(200); return res.end(LUNA); }
    if (u.pathname === '/k/gemini.srt') { res.writeHead(200); return res.end(GEMINI); }
    res.writeHead(404);
    res.end();
  });
  process.env.SUBS_EXTRA_ADDON_URL = `http://127.0.0.1:${exSrv.address().port}/k/manifest.json`;
  t.after(() => { exSrv.close(); delete process.env.SUBS_EXTRA_ADDON_URL; });

  subs.jobs().ha = { since: Date.now(), metas: { tt0000001: { type: 'movie', imdb: 'tt0000001', tries: 0, next: 0, result: 'written' } } };
  const titles = async () => (await list('tt0000001')).map((s) => s.title).sort();
  assert.deepStrictEqual(await titles(), ['Türkçe (senkronlu, Luna)', 'Türkçe (senkronlu, Subtito)']);
  for (let i = 0; i < 50 && !(store.data.subs.ha.metas.tt0000001.models || {})['a.subtito.tr.srt']; i++) await sleep(20);
  assert.deepStrictEqual(await titles(), ['Türkçe (senkronlu, Luna)', 'Türkçe (senkronlu, Subtito · Gemini 3.8 Flash)']);
  const n = asked.length;
  await list('tt0000001');
  await sleep(50);
  assert.strictEqual(asked.length, n, 'not looked up again');
});

test('labels and model names', () => {
  const { labelOf } = subsMod;
  assert.strictEqual(labelOf('Film.Subtito.tr.srt', 'GPT-6 Luna').title, 'Türkçe (senkronlu, Subtito · GPT-6 Luna)');
  assert.strictEqual(labelOf('Film.Subtito2.tr.srt', 'Gemini 3.8 Flash').title, 'Türkçe (senkronlu, Subtito · Gemini 3.8 Flash)');
  assert.strictEqual(labelOf('Film.Subtito2.tr.srt', 'Gemini 3.8 Flash').id, 'seedbox-synced-subtito2');
  assert.strictEqual(labelOf('Film.Luna.tr.srt', 'x').title, 'Türkçe (senkronlu, Luna)');
  assert.strictEqual(extra.modelOf({ lang: 'Turuqe', label: '⚡ Gemini 3.8 Flash' }), 'Gemini 3.8 Flash');
  assert.strictEqual(extra.modelOf({ lang: 'Turpby', label: '🌙 GPT-6 Luna' }), 'GPT-6 Luna');
  assert.strictEqual(extra.modelOf({ lang: 'Turpby', label: '' }), 'GPT-6 Luna', 'known code without a label');
  assert.strictEqual(extra.modelOf({ lang: 'Turzzz', label: '' }), '');
  assert.strictEqual(extra.modelOf({ lang: 'tur', label: 'Some Uploader' }), '', 'an ordinary Turkish subtitle has no model');
  assert.strictEqual(extra.modelOf({ lang: 'Turuqe', label: '<b>x</b>'.repeat(20) }).length <= 40, true);
});

test('two releases of one episode: the list serves the files of the one playing, not the first found', async () => {
  dirs['/downloads/RelA/'] = ['Ep.RelA.mkv', 'Ep.RelA.Subtito.tr.srt'];
  dirs['/downloads/RelB/'] = ['Ep.RelB.mkv', 'Ep.RelB.Subtito.tr.srt'];
  const jobs = subs.jobs();
  const meta = (dir, video) => ({ type: 'series', imdb: 'tt0000030', season: 1, episode: 1, tries: 0, next: 0, result: 'written', dir, video });
  jobs.relA = { since: Date.now() - 5000, metas: { 'tt0000030:1:1': meta('/downloads/RelA', 'Ep.RelA.mkv') } };
  jobs.relB = { since: Date.now() - 9000, metas: { 'tt0000030:1:1': meta('/downloads/RelB', 'Ep.RelB.mkv') } };
  const paths = async (extraPart) => {
    const u = `/subtitles/series/tt0000030:1:1${extraPart ? `/${extraPart}` : ''}.json`;
    return (await (await get(u)).json()).subtitles.map((s) => Buffer.from(s.url.split('/sub/')[1].replace(/\.srt$/, ''), 'base64url').toString());
  };
  // Nothing played: the newest entry.
  assert.deepStrictEqual(await paths(), ['/downloads/RelA/Ep.RelA.Subtito.tr.srt']);
  // RelB played last: its files.
  subs.want('relB', { type: 'series', imdb: 'tt0000030', season: 1, episode: 1 });
  assert.deepStrictEqual(await paths(), ['/downloads/RelB/Ep.RelB.Subtito.tr.srt']);
  // The player names the file it plays: that one wins.
  assert.deepStrictEqual(await paths(`filename=${encodeURIComponent('Ep.RelA.mkv')}&videoSize=1`), ['/downloads/RelA/Ep.RelA.Subtito.tr.srt']);
  // Found by ensure() (not a play) does not count as playing.
  subs.want('relA', { type: 'series', imdb: 'tt0000030', season: 1, episode: 1 }, false);
  assert.deepStrictEqual(await paths(), ['/downloads/RelB/Ep.RelB.Subtito.tr.srt']);
});

test('an unsynced file is listed as "senkronsuz"', async () => {
  dirs['/downloads/Un/'] = ['Un.mkv', 'Un.Subtito.tr.srt'];
  subs.jobs().un = { since: Date.now(), metas: { tt0000031: { type: 'movie', imdb: 'tt0000031', tries: 0, next: 0, result: 'written', dir: '/downloads/Un', video: 'Un.mkv', unsynced: { 'un.subtito.tr.srt': true } } } };
  const titles = (await list('tt0000031')).map((s) => s.title);
  assert.deepStrictEqual(titles, ['Türkçe (senkronsuz, Subtito)']);
});
