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
const translatedFrom = [];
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

  trSrv = await listen(async (req, res) => {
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
    // Translating a source given by address (the extra addon's subtitle, served by the seedbox addon).
    const t = u.pathname.match(/^\/CFG\/translate\/std\/([A-Za-z0-9_-]+)\.srt$/);
    if (t && t[1] !== 'U1JD') {
      const src = Buffer.from(t[1], 'base64url').toString('utf8');
      translatedFrom.push(src);
      const got = await fetch(src);
      const text = got.ok ? await got.text() : '';
      res.writeHead(200, { 'Content-Type': 'application/x-subrip', 'Cache-Control': 'public, max-age=86400' });
      return res.end(text.replace('Good morning', 'Günaydın'));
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

test('sync on but alass missing: nothing unsynced is written while tries are left; on the last try it is, marked', async () => {
  process.env.SUBS_SYNC = 'on';
  process.env.ALASS_PATH = '/nonexistent/alass';
  try {
    dirs['/downloads/Late/'] = ['Late.mkv'];
    torrents.eee = { name: 'Late', progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: 'Late/Late.mkv', size: 1e9 }] };
    const subs = new Subs(store);
    const n = uploads.length;
    subs.want('eee', { type: 'movie', imdb: 'tt0000005' });
    await due(subs);
    const m = store.data.subs.eee.metas.tt0000005;
    assert.strictEqual(uploads.length, n, 'nothing written while sync is not possible');
    assert.strictEqual(m.result, '');
    assert.match(subs.recent[0].result, /^not yet \(sync not possible yet: alass not installed\)$/);

    // Last try: written unsynced, and its title says so.
    m.tries = 99;
    await due(subs);
    assert.strictEqual(uploads.at(-1).path, '/downloads/Late/Late.tr.srt');
    assert.strictEqual(uploads.at(-1).body, SRT);
    assert.match(m.result, /^written \(not synced: alass not installed\)$/);
    assert.deepStrictEqual(m.unsynced, { 'late.tr.srt': true });
    const { labelOf } = require('../src/subs');
    assert.strictEqual(labelOf('Late.tr.srt', '', false).title, 'Türkçe (senkronsuz)');
    assert.match((await subs.check()).sync, /unavailable \(alass not installed\)/);
  } finally {
    process.env.SUBS_SYNC = 'off';
    delete process.env.ALASS_PATH;
  }
});

// --- The extra subtitle addon (e.g. a personal Subtito link) ---
const KEY = 'ak_SECRETKEY123';
const extraLists = [];
const cp1254Vtt = Buffer.concat([
  Buffer.from('WEBVTT\n\nNOTE made by hand\n\n00:01.000 --> 00:02.500 align:start\n<i>', 'latin1'),
  Buffer.from([0x47, 0xfc, 0x6e, 0x61, 0x79, 0x64, 0xfd, 0x6e]), // "Günaydın" in the Turkish Windows code page
  Buffer.from('</i>\n\n01:00:03.000 --> 01:00:04.000\nNas', 'latin1'),
  Buffer.from([0xfd, 0x6c, 0x73, 0xfd, 0x6e]), // "ılsın"
  Buffer.from('?\n', 'latin1'),
]);
const ENG = '1\n00:00:05,000 --> 00:00:06,000\nGood morning\n';

test('extra addon: ready Turkish files as they are, a translation only when there is none; the key never shows', async (t) => {
  const zlib = require('node:zlib');
  const TR_A = '1\n00:00:01,000 --> 00:00:02,000\nBirinci çevirmen\n';
  const TR_B = '1\n00:00:01,200 --> 00:00:02,200\nİkinci çevirmen\n';
  const exSrv = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith(`/api/p/${KEY}/`)) { res.writeHead(403); return res.end(); }
    const p = u.pathname.slice(`/api/p/${KEY}`.length);
    const base = `http://127.0.0.1:${exSrv.address().port}/api/p/${KEY}`;
    if (p === '/manifest.json') { res.writeHead(200); return res.end(JSON.stringify({ name: 'Fake Subs' })); }
    extraLists.push(p);
    const send = (subs) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ subtitles: subs })); };
    // tt0000006: answers only without the file name part.
    if (p === '/subtitles/movie/tt0000006.json') return send([{ id: 'a', lang: 'eng', url: `${base}/f/en6.srt` }, { id: 'b', lang: 'tur', url: `${base}/f/broken.srt` }, { id: 'c', lang: 'Turkish', url: `${base}/f/tr6.vtt` }]);
    if (p.startsWith('/subtitles/movie/tt0000009')) return send([]);
    if (p.startsWith('/subtitles/movie/tt0000007/')) return send([{ id: 'd', lang: 'fre', url: `${base}/f/fr7.srt` }, { id: 'e', lang: 'en', url: `${base}/f/en7.srt.gz` }]);
    // Two different Turkish subtitles (and the first one listed twice).
    if (p.startsWith('/subtitles/movie/tt0000010/')) return send([{ lang: 'tur', url: `${base}/f/a.srt` }, { lang: 'tur', url: `${base}/f/a.srt?again` }, { lang: 'tur', url: `${base}/f/b.srt` }, { lang: 'tur', url: `${base}/f/b.srt?third` }]);
    // Only the addon's own AI translations (Subtito's made-up codes), listed after an English one.
    if (p.startsWith('/subtitles/movie/tt0000014/')) return send([{ lang: 'eng', url: `${base}/f/en7.srt.gz` }, { lang: 'Turuqe', label: 'Gemini', url: `${base}/f/b.srt` }, { lang: 'Turpby', label: 'Luna', url: `${base}/f/a.srt` }]);
    // An AI one listed before a usual Turkish one: the usual one is taken first.
    if (p.startsWith('/subtitles/movie/tt0000015/')) return send([{ lang: 'Turpby', url: `${base}/f/b.srt` }, { lang: 'tur', url: `${base}/f/a.srt` }]);
    if (p.startsWith('/subtitles/movie/tt0000011/') || p.startsWith('/subtitles/movie/tt0000012/')) return send([{ lang: 'tur', url: `${base}/f/a.srt` }, { lang: 'eng', url: `${base}/f/en7.srt.gz` }]);
    if (p === '/f/tr6.vtt') { res.writeHead(200); return res.end(cp1254Vtt); }
    if (p === '/f/broken.srt') { res.writeHead(200); return res.end('<html>error</html>'); }
    if (p === '/f/en7.srt.gz') { res.writeHead(200); return res.end(zlib.gzipSync(ENG)); }
    if (p === '/f/fr7.srt') { res.writeHead(200); return res.end('1\n00:00:05,000 --> 00:00:06,000\nBonjour\n'); }
    if (p === '/f/a.srt') { res.writeHead(200); return res.end(TR_A); }
    if (p === '/f/b.srt') { res.writeHead(200); return res.end(TR_B); }
    res.writeHead(404);
    res.end();
  });
  const extra = require('../src/extra');
  // Stands in for the seedbox addon's /subsrc route, which the translator reads the source from.
  const selfSrv = await listen((req, res) => extra.serve(req, res, req.url.split('/').pop()));
  t.after(() => { exSrv.close(); selfSrv.close(); delete process.env.SUBS_EXTRA_ADDON_URL; delete process.env.SUBS_SOURCE_BASE; delete process.env.SUBS_SECOND_TRACK; });
  process.env.SUBS_EXTRA_ADDON_URL = `http://127.0.0.1:${exSrv.address().port}/api/p/${KEY}/manifest.json`;
  process.env.SUBS_SOURCE_BASE = `http://127.0.0.1:${selfSrv.address().port}`;
  const logs = [];
  const origLog = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); origLog(...a); };
  const errors = [];
  const add = (hash, name, files = []) => {
    dirs[`/downloads/${name}/`] = [`${name}.mkv`, ...files];
    torrents[hash] = { name, progress: 100, is_finished: true, save_path: '/home/u/downloads', files: [{ path: `${name}/${name}.mkv`, size: 1e9 }] };
  };
  const written = (name) => uploads.filter((u) => u.path.startsWith(`/downloads/${name}/`)).map((u) => u.path.split('/').pop());
  const body = (name, file) => uploads.find((u) => u.path === `/downloads/${name}/${file}`).body;
  try {
    const subs = new Subs(store, (where, err) => errors.push(`${where}: ${err.message}`));
    const host = `127.0.0.1:${exSrv.address().port}`;
    let listsBefore = lists.length;

    // 1. One ready Turkish subtitle (VTT, old Turkish code page): written as SRT, nothing translated.
    add('fff', 'Six');
    subs.want('fff', { type: 'movie', imdb: 'tt0000006' });
    await due(subs);
    assert.deepStrictEqual(written('Six'), ['Six.Subtito.tr.srt']);
    assert.strictEqual(body('Six', 'Six.Subtito.tr.srt'), '1\n00:00:01,000 --> 00:00:02,500\nGünaydın\n\n2\n01:00:03,000 --> 01:00:04,000\nNasılsın?\n');
    assert.strictEqual(store.data.subs.fff.metas.tt0000006.result, `Subtito: written from ${host} (Turkish)`);
    assert.strictEqual(lists.length, listsBefore, 'translator not asked');
    assert.strictEqual(translatedFrom.length, 0);
    assert.ok(extraLists.some((p) => decodeURIComponent(p).startsWith('/subtitles/movie/tt0000006/filename=Six.mkv')), 'asked with the file name first');

    // 2. Two different ready Turkish subtitles: two files, nothing translated.
    add('jjj', 'Ten');
    subs.want('jjj', { type: 'movie', imdb: 'tt0000010' });
    await due(subs);
    assert.deepStrictEqual(written('Ten'), ['Ten.Subtito.tr.srt', 'Ten.Subtito2.tr.srt']);
    assert.strictEqual(body('Ten', 'Ten.Subtito2.tr.srt'), TR_B);
    assert.strictEqual(lists.length, listsBefore);
    assert.strictEqual(translatedFrom.length, 0);

    // 3. No Turkish there: one translation, of its English subtitle (gzipped), which the translator fetches
    //    from the seedbox addon, never from the extra addon; the translator's own source is not asked.
    add('ggg', 'Seven');
    subs.want('ggg', { type: 'movie', imdb: 'tt0000007' });
    await due(subs);
    assert.deepStrictEqual(written('Seven'), ['Seven.Luna.tr.srt']);
    assert.strictEqual(body('Seven', 'Seven.Luna.tr.srt'), ENG.replace('Good morning', 'Günaydın'));
    assert.strictEqual(store.data.subs.ggg.metas.tt0000007.result, `Luna: written (translated from ${host})`);
    assert.strictEqual(translatedFrom.length, 1);
    assert.match(translatedFrom[0], new RegExp(`^http://127\\.0\\.0\\.1:${selfSrv.address().port}/subsrc/[0-9a-f]{40}\\.srt$`));
    assert.strictEqual(lists.length, listsBefore, "translator's own list not asked");

    // 4. The kept source is not served to requests that came through the public web proxy.
    assert.strictEqual((await fetch(translatedFrom[0], { headers: { 'X-Forwarded-For': '1.2.3.4' } })).status, 404);
    assert.strictEqual((await fetch(translatedFrom[0])).status, 200);
    assert.strictEqual((await fetch(translatedFrom[0].replace(/[0-9a-f]{40}/, '0'.repeat(40)))).status, 404);

    // 5. Nothing at the extra addon: the translator's own source.
    add('iii', 'Nine');
    subs.want('iii', { type: 'movie', imdb: 'tt0000009' });
    await due(subs);
    assert.deepStrictEqual(written('Nine'), ['Nine.Luna.tr.srt']);
    assert.strictEqual(body('Nine', 'Nine.Luna.tr.srt'), SRT);
    assert.strictEqual(store.data.subs.iii.metas.tt0000009.result, 'Luna: written');
    assert.strictEqual(lists.at(-1).id, 'tt0000009');

    // 6. A film done before (its own .tr.srt, result from the old version): a new click looks again and adds the
    //    ready Turkish one next to it; the old file stays and counts as the second.
    add('kkk', 'Eleven', ['Eleven.tr.srt']);
    store.data.subs.kkk = { since: Date.now(), metas: { tt0000011: { type: 'movie', imdb: 'tt0000011', tries: 0, next: 0, result: 'already there' } } };
    subs.want('kkk', { type: 'movie', imdb: 'tt0000011' });
    await due(subs);
    assert.deepStrictEqual(written('Eleven'), ['Eleven.Subtito.tr.srt']);
    assert.strictEqual(store.data.subs.kkk.metas.tt0000011.v, 2);
    listsBefore = lists.length;
    subs.want('kkk', { type: 'movie', imdb: 'tt0000011' }); // done with this version: not again
    await due(subs);
    assert.deepStrictEqual(written('Eleven'), ['Eleven.Subtito.tr.srt']);

    // 6b. Written by an older version from the extra addon's ready Turkish one (named .tr.srt then): left alone.
    add('mmm', 'Thirteen', ['Thirteen.tr.srt']);
    store.data.subs.mmm = { since: Date.now(), metas: { tt0000011: { type: 'movie', imdb: 'tt0000011', tries: 0, next: 0, result: `written from ${host} (Turkish)` } } };
    subs.want('mmm', { type: 'movie', imdb: 'tt0000011' });
    await due(subs);
    assert.deepStrictEqual(written('Thirteen'), []);

    // 6c. Only AI translations at the extra addon, next to our older .tr.srt (like Paradise Lost): the first of
    //     them is added as it is, nothing is translated here.
    add('nnn', 'Fourteen', ['Fourteen.tr.srt']);
    listsBefore = lists.length;
    const transBefore = translatedFrom.length;
    subs.want('nnn', { type: 'movie', imdb: 'tt0000014' });
    await due(subs);
    assert.deepStrictEqual(written('Fourteen'), ['Fourteen.Subtito.tr.srt']);
    assert.strictEqual(body('Fourteen', 'Fourteen.Subtito.tr.srt'), TR_B);
    assert.deepStrictEqual(store.data.subs.nnn.metas.tt0000014.models, { 'fourteen.subtito.tr.srt': 'Gemini' }, 'model from its label');
    assert.strictEqual(translatedFrom.length, transBefore);
    assert.strictEqual(lists.length, listsBefore);
    add('ooo', 'Fifteen');
    subs.want('ooo', { type: 'movie', imdb: 'tt0000015' });
    await due(subs);
    assert.deepStrictEqual(written('Fifteen'), ['Fifteen.Subtito.tr.srt', 'Fifteen.Subtito2.tr.srt']);
    assert.strictEqual(body('Fifteen', 'Fifteen.Subtito.tr.srt'), TR_A, 'usual Turkish code first');
    assert.deepStrictEqual(store.data.subs.ooo.metas.tt0000015.models, { 'fifteen.subtito2.tr.srt': 'GPT-6 Luna' }, 'model from its code');

    // 7. "always": one ready Turkish subtitle plus a translation from the translator's own source.
    process.env.SUBS_SECOND_TRACK = 'always';
    add('lll', 'Twelve');
    subs.want('lll', { type: 'movie', imdb: 'tt0000012' });
    await due(subs);
    assert.deepStrictEqual(written('Twelve'), ['Twelve.Subtito.tr.srt', 'Twelve.Luna.tr.srt']);
    assert.strictEqual(body('Twelve', 'Twelve.Luna.tr.srt'), SRT);
    assert.strictEqual(store.data.subs.lll.metas.tt0000012.result, `Subtito: written from ${host} (Turkish); Luna: written`);
    delete process.env.SUBS_SECOND_TRACK;

    // 8. The check page shows the host, that it answers and the second-file setting.
    const c = await subs.check();
    assert.deepStrictEqual(c.extraAddon, { host, ok: true, name: 'Fake Subs' });
    assert.strictEqual(c.secondTrack, 'free');

    // 9. Extra addon down: two more tries for its (free) ready Turkish, then the translator's source.
    exSrv.close();
    exSrv.closeAllConnections();
    add('hhh', 'Film2');
    subs.want('hhh', { type: 'movie', imdb: 'tt0000008' });
    await due(subs);
    await due(subs);
    assert.deepStrictEqual(written('Film2'), []);
    await due(subs);
    assert.deepStrictEqual(written('Film2'), ['Film2.Luna.tr.srt']);
    assert.strictEqual(store.data.subs.hhh.metas.tt0000008.result, 'Luna: written');
    assert.match(errors.join('\n'), new RegExp(`subtitle: ${host.replace(/\./g, '\\.')} did not answer`));
    const c2 = await subs.check();
    assert.strictEqual(c2.extraAddon.ok, false);

    // The personal key appears in no log line, status, result or check answer.
    const seen = JSON.stringify({ logs, errors, recent: subs.recent, data: store.data.subs, c, c2 });
    assert.ok(!seen.includes(KEY), 'key leaked');
  } finally {
    console.log = origLog;
  }
});

test('extra addon helpers: language names, VTT to SRT, broken link setting', async () => {
  const extra = require('../src/extra');
  for (const l of ['tr', 'tur', 'TUR', 'Turkish', 'tr-TR', 'Türkçe', 'turkce', 'Turuqe', 'Turpby']) assert.ok(extra.isTurkish(l), l);
  for (const l of ['eng', 'turkmen', 'Turkmen', 'turkme', 'tuk', 'tk', 'tu', 'turk', 'turkish2', 'spa', '']) assert.ok(!extra.isTurkish(l), l);
  assert.ok(extra.isTurkishAi('Turuqe') && !extra.isTurkishAi('tur') && !extra.isTurkishAi('turkce'));
  assert.strictEqual(extra.toSrt('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHi\n'), '1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  process.env.SUBS_EXTRA_ADDON_URL = 'not a link';
  try {
    assert.strictEqual(extra.enabled(), false);
    assert.deepStrictEqual(await extra.check(), { ok: false, error: 'SUBS_EXTRA_ADDON_URL is not an http(s) link' });
  } finally {
    delete process.env.SUBS_EXTRA_ADDON_URL;
  }
  assert.strictEqual(await extra.check(), undefined);
});

test('a video closed as "no matching video file" is tried again: at start and on the next play', async () => {
  const k1 = 'tt0000020:1:1';
  const k2 = 'tt0000020:1:2';
  const stuck = () => ({ type: 'series', imdb: 'tt0000020', season: 1, episode: 1, tries: 0, next: 0, result: 'no matching video file' });
  store.data.subs.bbb.metas[k1] = stuck();
  store.data.subs.bbb.metas[k2] = { ...stuck(), episode: 2, result: 'gave up: no source' };
  const old = store.data.subs.bbb.since;
  store.data.subs.bbb.since = Date.now() - 30 * 86400e3; // played long ago
  const subs = new Subs(store);
  assert.strictEqual(store.data.subs.bbb.metas[k1].result, '', 'reopened at start');
  assert.strictEqual(store.data.subs.bbb.metas[k2].result, 'gave up: no source', 'other results untouched');
  await due(subs);
  assert.ok(uploads.some((u) => u.path === '/downloads/Show.S01/Show.S01E01.tr.srt'), 'subtitle written for the episode');
  assert.notStrictEqual(store.data.subs.bbb.metas[k1].result, '');
  assert.ok(!/^gave up \(download/.test(store.data.subs.bbb.metas[k1].result));

  // Closed again while running (no restart): the next play opens it again.
  store.data.subs.bbb.metas[k1].result = 'no matching video file';
  subs.want('bbb', { type: 'series', imdb: 'tt0000020', season: 1, episode: 1 });
  assert.strictEqual(store.data.subs.bbb.metas[k1].result, '');
  await due(subs);
  assert.notStrictEqual(store.data.subs.bbb.metas[k1].result, '');
  store.data.subs.bbb.since = old;
});

test('written unsynced because the sync tools did not answer: reopened at start, files still marked unsynced', () => {
  store.data.subs.tools1 = { since: Date.now(), metas: { tt0000040: { type: 'movie', imdb: 'tt0000040', tries: 3, next: 0, v: 2, dir: '/downloads/Tools', video: 'Tools.mkv',
    result: 'Subtito: written from x (Turkish) (not synced: ffmpeg, ffprobe not installed); Subtito2: written from x (Turkish) (not synced: ffmpeg, ffprobe not installed)' } } };
  store.data.subs.tools2 = { since: Date.now(), metas: { tt0000041: { type: 'movie', imdb: 'tt0000041', tries: 0, next: 0, result: 'Subtito: written from x (Turkish) (not synced: alass failed (1))' } } };
  const subs = new Subs(store);
  subs.tick = () => Promise.resolve();
  const m = store.data.subs.tools1.metas.tt0000040;
  assert.strictEqual(m.result, '');
  assert.strictEqual(m.tries, 0);
  assert.deepStrictEqual(m.unsynced, { 'tools.subtito.tr.srt': true, 'tools.subtito2.tr.srt': true });
  assert.match(store.data.subs.tools2.metas.tt0000041.result, /alass failed/, 'other reasons are left alone');
  delete store.data.subs.tools1;
  delete store.data.subs.tools2;
});
