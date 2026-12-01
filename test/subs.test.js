'use strict';

// Turkish .srt next to finished downloads, with fake Deluge, Filebrowser and translator servers.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const { sidecarName, hasTurkish } = require('../src/subs');

test('sidecar name and existing Turkish subtitle detection', () => {
  assert.strictEqual(sidecarName('Film.2024.1080p.mkv'), 'Film.2024.1080p.tr.srt');
  assert.ok(hasTurkish(['Film.mkv', 'Film.TR.srt'], 'Film.mkv'));
  assert.ok(hasTurkish(['Film.tur.forced.srt'], 'Film.mkv'));
  assert.ok(hasTurkish(['Film.turkish.ass'], 'Film.mkv'));
  assert.ok(!hasTurkish(['Film.en.srt', 'Other.tr.srt', 'Film.tr.nfo'], 'Film.mkv'));
});

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
  });
}
function readBody(req) {
  return new Promise((r) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => r(Buffer.concat(parts)));
  });
}

const SRT = '1\n00:00:01,000 --> 00:00:02,000\nMerhaba dünya\n';
const torrents = {
  aaa: { name: 'Film', progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: 'Film/Film.2024.1080p.mkv', size: 5e9 }, { path: 'Film/sample.mkv', size: 1e6 }] },
  bbb: { name: 'Show', progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: 'Show.S01/Show.S01E01.mkv', size: 1e9 }, { path: 'Show.S01/Show.S01E02.mkv', size: 1e9 }] },
  ccc: { name: 'Half', progress: 40, is_finished: false, save_path: '/home/u/downloads', files: [{ path: 'Half.mkv', size: 1e9 }] },
  ddd: { name: 'Has', progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: 'Has/Has.mkv', size: 1e9 }] },
};
const dirs = { '/downloads/Film/': ['Film.2024.1080p.mkv', 'sample.mkv'], '/downloads/Show.S01/': ['Show.S01E01.mkv', 'Show.S01E02.mkv'], '/downloads/Has/': ['Has.mkv', 'Has.tr.srt'] };
const uploads = [];
const lists = [];
let translateCalls = 0;
let complete = false;

let delugeSrv, fbSrv, trSrv, Subs, store;

test.before(async () => {
  delugeSrv = await listen(async (req, res) => {
    const { method, params, id } = JSON.parse((await readBody(req)).toString());
    let result = null;
    if (method === 'auth.login') {
      res.setHeader('Set-Cookie', '_session_id=abc; Path=/');
      result = true;
    } else if (method === 'web.connected') result = true;
    else if (method === 'core.get_torrent_status') result = torrents[params[0]] || {};
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id, result, error: null }));
  });

  fbSrv = await listen(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/login') {
      res.writeHead(200);
      const payload = Buffer.from(JSON.stringify({ user: { perm: { create: true } } })).toString('base64url');
      return res.end(`h.${payload}.s`);
    }
    const p = decodeURIComponent(u.pathname.slice('/api/resources'.length));
    if (req.method === 'GET') {
      if (!dirs[p]) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items: dirs[p].map((name) => ({ name, isDir: false })) }));
    }
    if (req.method === 'POST') {
      assert.strictEqual(u.searchParams.get('override'), 'false');
      const body = (await readBody(req)).toString('utf8');
      const dir = p.replace(/[^/]+$/, '');
      const name = p.split('/').pop();
      if (dirs[dir].includes(name)) { res.writeHead(409); return res.end(); }
      dirs[dir].push(name);
      uploads.push({ path: p, body });
      res.writeHead(200);
      return res.end();
    }
    res.writeHead(405);
    res.end();
  });

  trSrv = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    const m = u.pathname.match(/^\/CFG\/subtitles\/(movie|series)\/([^/]+)\/([^/]+)\.json$/);
    if (m) {
      lists.push({ type: m[1], id: m[2], extra: decodeURIComponent(m[3]) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Like the real translator behind a proxy: links carry its public address.
      return res.end(JSON.stringify({ subtitles: [{ id: 'g1', lang: 'tur', url: `https://public.example/CFG/translate/std/U1JD.srt` }] }));
    }
    if (u.pathname === '/CFG/translate/std/U1JD.srt') {
      translateCalls++;
      if (!complete) {
        res.writeHead(200, { 'Content-Type': 'application/x-subrip', 'Cache-Control': 'no-store' });
        return res.end('1\n00:00:01,000 --> 00:00:02,000\nHello (partial)\n');
      }
      res.writeHead(200, { 'Content-Type': 'application/x-subrip', 'Cache-Control': 'public, max-age=86400' });
      return res.end(SRT);
    }
    if (u.pathname === '/CFG/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ name: 'Gemini Altyazı Çevirmeni (Türkçe)' }));
    }
    res.writeHead(404);
    res.end();
  });

  const p = (s) => `http://127.0.0.1:${s.address().port}`;
  Object.assign(process.env, {
    DELUGE_URL: p(delugeSrv),
    DELUGE_PASSWORD: 'x',
    FILEBROWSER_URL: p(fbSrv),
    FILEBROWSER_USER: 'u',
    FILEBROWSER_PASSWORD: 'p',
    DELUGE_PATH_PREFIX: '/home/u/downloads',
    FILEBROWSER_PATH_PREFIX: '/downloads',
    TRANSLATOR_URL: `${p(trSrv)}/CFG/manifest.json`,
    SUBS_SYNC: 'off', // sync has its own test
  });
  ({ Subs } = require('../src/subs'));
  const { Store } = require('../src/store');
  store = new Store('');
});

test.after(() => {
  for (const s of [delugeSrv, fbSrv, trSrv]) s.close();
});

const due = (subs) => {
  for (const e of Object.values(store.data.subs)) for (const m of Object.values(e.metas)) m.next = 0;
  return subs.tick();
};

test('finished film: partial translation is not written, the complete one is, next to the video', async () => {
  const subs = new Subs(store);
  subs.want('aaa', { type: 'movie', imdb: 'tt0000001' });
  await new Promise((r) => setImmediate(r));
  await subs.tick();
  assert.strictEqual(uploads.length, 0, 'partial translation not written');
  assert.strictEqual(lists[0].id, 'tt0000001');
  assert.strictEqual(lists[0].extra, `filename=${encodeURIComponent('Film.2024.1080p.mkv')}&videoSize=5000000000`);
  assert.strictEqual(subs.pending(), 1);

  complete = true;
  await due(subs);
  assert.deepStrictEqual(uploads, [{ path: '/downloads/Film/Film.2024.1080p.tr.srt', body: SRT }]);
  assert.strictEqual(subs.pending(), 0);
  assert.strictEqual(subs.recent[0].result, 'written');

  // Same video again (another click): nothing new happens.
  const before = translateCalls;
  subs.want('aaa', { type: 'movie', imdb: 'tt0000001' });
  await due(subs);
  assert.strictEqual(translateCalls, before);
  assert.strictEqual(uploads.length, 1);
});

test('season pack: only the clicked episode gets a subtitle', async () => {
  const subs = new Subs(store);
  subs.want('bbb', { type: 'series', imdb: 'tt0000002', season: 1, episode: 2 });
  await due(subs);
  assert.strictEqual(lists.at(-1).id, 'tt0000002:1:2');
  assert.strictEqual(uploads.at(-1).path, '/downloads/Show.S01/Show.S01E02.tr.srt');
  assert.ok(!dirs['/downloads/Show.S01/'].includes('Show.S01E01.tr.srt'));
});

test('an existing Turkish subtitle is kept and no translation is asked for', async () => {
  const subs = new Subs(store);
  const calls = translateCalls;
  const n = uploads.length;
  subs.want('ddd', { type: 'movie', imdb: 'tt0000004' });
  await due(subs);
  assert.strictEqual(translateCalls, calls);
  assert.strictEqual(uploads.length, n);
  assert.strictEqual(store.data.subs.ddd.metas.tt0000004.result, 'already there');
});

test('unfinished download waits; check shows translator and write right', async () => {
  const subs = new Subs(store);
  const n = uploads.length;
  subs.want('ccc', { type: 'movie', imdb: 'tt0000003' });
  await due(subs);
  assert.strictEqual(uploads.length, n);
  assert.strictEqual(store.data.subs.ccc.metas.tt0000003.result, '');
  const c = await subs.check();
  assert.strictEqual(c.translator.ok, true);
  assert.strictEqual(c.filebrowserCanWrite, true);
});

test('without TRANSLATOR_URL nothing is remembered', async () => {
  const saved = process.env.TRANSLATOR_URL;
  delete process.env.TRANSLATOR_URL;
  try {
    const subs = new Subs(store);
    subs.want('zzz', { type: 'movie', imdb: 'tt9' });
    assert.ok(!store.data.subs.zzz);
    assert.deepStrictEqual(await subs.check(), { enabled: false });
  } finally {
    process.env.TRANSLATOR_URL = saved;
  }
});

test('sync on but alass missing: the subtitle is still written, unsynced, with the reason', async () => {
  process.env.SUBS_SYNC = 'on';
  process.env.ALASS_PATH = '/nonexistent/alass';
  try {
    dirs['/downloads/Late/'] = ['Late.mkv'];
    torrents.eee = { name: 'Late', progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: 'Late/Late.mkv', size: 1e9 }] };
    const subs = new Subs(store);
    subs.want('eee', { type: 'movie', imdb: 'tt0000005' });
    await due(subs);
    assert.strictEqual(uploads.at(-1).path, '/downloads/Late/Late.tr.srt');
    assert.strictEqual(uploads.at(-1).body, SRT);
    assert.match(store.data.subs.eee.metas.tt0000005.result, /^written \(not synced: alass not installed\)$/);
    assert.match((await subs.check()).sync, /unavailable \(alass not installed\)/);
  } finally {
    process.env.SUBS_SYNC = 'off';
    delete process.env.ALASS_PATH;
  }
});
