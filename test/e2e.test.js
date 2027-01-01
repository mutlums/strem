'use strict';

// End to end with fake Prowlarr, Deluge and Filebrowser servers. Nothing real is contacted.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const INFO = 'd6:lengthi5e4:name8:Film.mkv12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae';
const TORRENT = Buffer.from(`d8:announce14:http://t/annou4:info${INFO}e`);
const HASH = crypto.createHash('sha1').update(INFO).digest('hex');

const calls = { add: 0, search: [], indexerIds: [], shares: [], basic: new Set() };
let progress = 0;
const torrents = {};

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

let prowlarrSrv, delugeSrv, fbSrv, cineSrv, app, appUrl;

test.before(async () => {
  prowlarrSrv = await listen((req, res) => {
    calls.basic.add(req.headers.authorization || '');
    const u = new URL(req.url, 'http://x');
    if (req.headers['x-api-key'] !== 'PKEY') { res.writeHead(401); return res.end(); }
    if (u.pathname === '/api/v1/indexer') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { id: 2, name: 'PublicOne', privacy: 'public', enable: true, protocol: 'torrent' },
        { id: 7, name: 'MyTracker', privacy: 'private', enable: true, protocol: 'torrent' },
      ]));
    }
    if (u.pathname === '/api/v1/search') {
      calls.search.push(u.searchParams.get('query'));
      calls.indexerIds.push(u.searchParams.getAll('indexerIds').join(','));
      const rows = u.searchParams.get('query').includes('tt0000001')
        ? [
            { protocol: 'torrent', title: 'Film.2024.1080p.BluRay.x264-GRP', size: 5e9, seeders: 40, indexer: 'MyTracker', guid: 'g1', downloadUrl: `http://127.0.0.1:${prowlarrSrv.address().port}/1/download?apikey=PKEY&file=a`, indexerFlags: ['freeleech'] },
            { protocol: 'torrent', title: 'Film.2024.2160p.UHD.BluRay.REMUX-GRP', size: 60e9, seeders: 10, indexer: 'MyTracker', guid: 'g2', downloadUrl: 'http://127.0.0.1:1/x' },
            { protocol: 'usenet', title: 'nzb thing', guid: 'n1', downloadUrl: 'http://x' },
          ]
        : [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rows));
    }
    if (u.pathname === '/1/download') {
      res.writeHead(200, { 'Content-Type': 'application/x-bittorrent' });
      return res.end(TORRENT);
    }
    res.writeHead(404);
    res.end();
  });

  delugeSrv = await listen(async (req, res) => {
    const { method, params, id } = JSON.parse(await body(req));
    const authed = (req.headers.cookie || '') === '_session_id=abc';
    let result = null;
    let error = null;
    if (method === 'auth.login') {
      result = params[0] === 'DPASS';
      if (result) res.setHeader('Set-Cookie', '_session_id=abc; Path=/');
    } else if (!authed) error = { message: 'Not authenticated', code: 1 };
    else if (method === 'web.connected') result = true;
    else if (method === 'core.get_free_space') result = 500e9;
    else if (method === 'core.add_torrent_file') {
      calls.add++;
      assert.strictEqual(Buffer.from(params[1], 'base64').equals(TORRENT), true);
      torrents[HASH] = true;
      result = HASH;
    } else if (method === 'core.get_torrent_status') {
      result = torrents[params[0]]
        ? { name: 'Film.2024.1080p', progress, state: progress >= 100 ? 'Seeding' : 'Downloading', is_finished: progress >= 100, save_path: '/home/u/downloads', files: [{ path: 'Film/Film.mkv', size: 5e9 }, { path: 'Film/sample.mkv', size: 1e6 }] }
        : {};
    } else if (method === 'core.get_torrents_status') {
      result = {};
      for (const h of Object.keys(torrents)) result[h] = { name: 'Film', progress, state: 'x', total_size: 5e9 };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id, result, error }));
  });

  fbSrv = await listen(async (req, res) => {
    if (req.url === '/api/login') {
      const b = JSON.parse(await body(req));
      res.writeHead(b.password === 'FPASS' ? 200 : 403);
      return res.end(b.password === 'FPASS' ? 'JWT123' : '');
    }
    if (req.url.startsWith('/api/share/')) {
      assert.strictEqual(req.headers['x-auth'], 'JWT123');
      calls.shares.push(decodeURIComponent(req.url.slice('/api/share'.length)));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ hash: 'SHAREHASH' }));
    }
    res.writeHead(404);
    res.end();
  });

  cineSrv = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ meta: { name: 'Film', year: 2024 } }));
  });

  const p = (s) => `http://127.0.0.1:${s.address().port}`;
  Object.assign(process.env, {
    ADDON_TOKEN: 'secret-token-1234567890',
    PROWLARR_URL: p(prowlarrSrv),
    PROWLARR_API_KEY: 'PKEY',
    DELUGE_URL: p(delugeSrv),
    DELUGE_PASSWORD: 'DPASS',
    FILEBROWSER_URL: p(fbSrv),
    FILEBROWSER_USER: 'u',
    FILEBROWSER_PASSWORD: 'FPASS',
    DELUGE_PATH_PREFIX: '/home/u/downloads',
    FILEBROWSER_PATH_PREFIX: '/downloads',
    SEEDBOX_BASIC_USER: 'bu',
    SEEDBOX_BASIC_PASS: 'bp',
    CINEMETA_URL: p(cineSrv),
    PLAY_WAIT_MS: '1500',
    POLL_MS: '200',
    DATA_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-')), 'state.json'),
  });
  const { createServer } = require('../src/server');
  app = await new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => r(s)); });
  appUrl = `http://127.0.0.1:${app.address().port}`;
});

test.after(() => {
  for (const s of [prowlarrSrv, delugeSrv, fbSrv, cineSrv, app]) s.close();
});

const get = (u, opts) => fetch(appUrl + u, { redirect: 'manual', ...opts });

test('without the token nothing is served', async () => {
  assert.strictEqual((await get('/manifest.json')).status, 404);
  assert.strictEqual((await get('/wrong/stream/movie/tt0000001.json')).status, 404);
  assert.strictEqual((await get('/health')).status, 200);
});

let streams;
test('stream list from Prowlarr, nothing added yet, no keys in output', async () => {
  const res = await get('/secret-token-1234567890/stream/movie/tt0000001.json');
  const text = await res.text();
  streams = JSON.parse(text).streams;
  assert.strictEqual(streams.length, 2, 'usenet row dropped');
  assert.match(streams[0].title, /Tıklayınca seedbox indirir/);
  assert.ok(streams.some((s) => /🆓 FL/.test(s.title)));
  assert.ok(!text.includes('PKEY'), 'Prowlarr key never in the list');
  assert.ok(!text.includes('download'), 'download link never in the list');
  assert.strictEqual(calls.add, 0);
  assert.deepStrictEqual(calls.search, ['{ImdbId:tt0000001}']);
  assert.deepStrictEqual(calls.indexerIds, ['7'], 'only the private indexer is searched');
  assert.ok(calls.basic.has('Basic ' + Buffer.from('bu:bp').toString('base64')), 'basic auth sent to seedbox apps');
});

test('HEAD probe never starts a download', async () => {
  const u = new URL(streams[0].url);
  await get(u.pathname, { method: 'HEAD' });
  assert.strictEqual(calls.add, 0);
});

test('click while not finished: torrent added once, waiting video served', async () => {
  const u = new URL(streams[0].url);
  // 1080p row (more seeders, freeleech) is ranked first? 4K ranks higher by quality; pick the one with our download link
  const row = streams.find((s) => /1080p/.test(s.title));
  const res = await get(new URL(row.url).pathname);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('content-type'), 'video/mp4');
  await res.arrayBuffer();
  assert.strictEqual(calls.add, 1);
  // second click doesn't add again
  await (await get(new URL(row.url).pathname)).arrayBuffer();
  assert.strictEqual(calls.add, 1);
  void u;
});

test('list shows progress, then ready; click when finished redirects to a share link of the right file', async () => {
  progress = 42;
  let list = (await (await get('/secret-token-1234567890/stream/movie/tt0000001.json')).json()).streams;
  assert.ok(list.some((s) => /İndiriliyor %42/.test(s.title)));
  const all = list.length;
  assert.ok(all > 1, 'other releases listed while none is ready');
  progress = 100;
  list = (await (await get('/secret-token-1234567890/stream/movie/tt0000001.json')).json()).streams;
  const row = list.find((s) => /Seedbox'ta hazır/.test(s.title));
  assert.ok(row, 'ready row present');
  assert.strictEqual(list[0], row, 'ready row ranked first');
  assert.ok(list.every((s) => /Seedbox'ta hazır/.test(s.title)), 'with a ready release only ready ones are listed');
  process.env.STREAMS_READY_ONLY = 'off';
  assert.strictEqual((await (await get('/secret-token-1234567890/stream/movie/tt0000001.json')).json()).streams.length, all, 'setting off lists all');
  delete process.env.STREAMS_READY_ONLY;
  const res = await get(new URL(row.url).pathname);
  assert.strictEqual(res.status, 302);
  assert.match(res.headers.get('location'), /\/api\/public\/dl\/SHAREHASH\/Film\.mkv\?inline=true$/);
  assert.deepStrictEqual(calls.shares, ['/downloads/Film/Film.mkv']);
});

test('status page shows no secrets', async () => {
  const text = await (await get('/secret-token-1234567890/status')).text();
  for (const s of ['PKEY', 'DPASS', 'FPASS', 'bp']) assert.ok(!text.includes(`"${s}"`) && !text.includes(`=${s}`));
  assert.match(text, /"addsInLastHour":1/);
});

test('after a restart (list forgotten) a click finds the release again', async () => {
  const { store } = require('../src/server');
  const list = (await (await get('/secret-token-1234567890/stream/movie/tt0000001.json')).json()).streams;
  const row = list.find((s) => /1080p/.test(s.title));
  store.data.refs = {};
  store.data.hashes = {};
  const res = await get(new URL(row.url).pathname);
  assert.strictEqual(res.status, 302, 'found again and redirected');
  assert.strictEqual(calls.add, 1, 'not added twice');
});
