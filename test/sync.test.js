'use strict';

// Automatic subtitle sync: real ffmpeg/ffprobe reading test videos from a fake Filebrowser (login header,
// range requests), and a stand-in for alass that shifts every line by FAKE_SHIFT_MS and records its reference.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
})();

const { judge, cueStarts } = require('../src/sync');

test('judge: accepts a normal shift, rejects big shifts and lost lines', () => {
  const a = '1\n00:00:01,000 --> 00:00:02,000\nx\n\n2\n00:00:05,500 --> 00:00:06,000\ny\n';
  const b = a.replace('00:00:01,000', '00:00:03,000').replace('00:00:05,500', '00:00:07,500');
  assert.deepStrictEqual(cueStarts(a), [1000, 5500]);
  assert.deepStrictEqual(judge(a, b), { ok: true, shiftMs: 2000 });
  assert.strictEqual(judge(a, '1\n00:00:01,000 --> 00:00:02,000\nx\n').ok, false);
  const far = a.replace('00:00:01,000', '00:20:01,000').replace('00:00:05,500', '00:20:05,500');
  assert.match(judge(a, far).why, /shift too large/);
  assert.strictEqual(judge(a, '').ok, false);
});

const TOKEN = 'jwt-for-test';
const srt = (lines) => lines.map(([s, t], i) => `${i + 1}\n00:00:${String(s).padStart(2, '0')},000 --> 00:00:${String(s + 1).padStart(2, '0')},000\n${t}\n`).join('\n');

test('sync against the video', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synctest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'forced.srt'), srt([[3, 'FORCED SIGN']]));
  fs.writeFileSync(path.join(dir, 'eng.srt'), srt([[2, 'Hello there'], [6, 'How are you'], [10, 'Fine thanks']]));
  const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir });
  // Film with a forced English track first, then the full English track.
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=14', '-f', 'lavfi', '-i', 'sine=f=440:d=14', '-i', 'forced.srt', '-i', 'eng.srt',
    '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'srt',
    '-metadata:s:s:0', 'language=eng', '-disposition:s:0', 'forced', '-metadata:s:s:1', 'language=eng', 'withsubs.mkv']);
  // Film with sound only.
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=14', '-f', 'lavfi', '-i', 'sine=f=440:d=14', '-map', '0', '-map', '1', '-c:v', 'mpeg4', '-c:a', 'aac', 'soundonly.mkv']);

  // Fake Filebrowser /api/raw: needs the X-Auth header, serves byte ranges.
  const fb = http.createServer((req, res) => {
    if (req.headers['x-auth'] !== TOKEN) {
      res.writeHead(401);
      return res.end();
    }
    const name = decodeURIComponent(req.url.replace(/^\/api\/raw\/films\//, '').split('?')[0]);
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    const size = fs.statSync(file).size;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = +m[1];
      const end = m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => fb.listen(0, '127.0.0.1', r));
  t.after(() => fb.close());
  const src = (name, token = TOKEN) => ({ url: `http://127.0.0.1:${fb.address().port}/api/raw/films/${encodeURIComponent(name)}`, headers: { 'X-Auth': token } });

  // Stand-in for alass: records the reference, shifts every line by FAKE_SHIFT_MS.
  const fakeAlass = path.join(dir, 'alass');
  const record = path.join(dir, 'alass-record.json');
  fs.writeFileSync(fakeAlass, `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === '--version' || a[0] === '--help') { console.log('alass 2.0.0'); process.exit(0); }
const [ref, input, output] = a;
const shift = parseInt(process.env.FAKE_SHIFT_MS || '-2000', 10);
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ ext: ref.split('.').pop(), size: fs.statSync(ref).size, text: ref.endsWith('.srt') ? fs.readFileSync(ref, 'utf8') : '' }));
const f = (x) => new Date(x).toISOString().slice(11, 23).replace('.', ',');
const p = (h, m, s, ms) => ((+h * 60 + +m) * 60 + +s) * 1000 + +ms;
fs.writeFileSync(output, fs.readFileSync(input, 'utf8').replace(/(\\d\\d):(\\d\\d):(\\d\\d),(\\d\\d\\d)/g, (_, h, m, s, ms) => f(Math.max(0, p(h, m, s, ms) + shift))));
`);
  fs.chmodSync(fakeAlass, 0o755);
  process.env.ALASS_PATH = fakeAlass;
  delete process.env.SUBS_SYNC;
  const { syncToVideo } = require('../src/sync');

  const tr = srt([[4, 'Merhaba'], [8, 'Nasılsın'], [12, 'İyiyim sağ ol']]);

  // 1. Embedded English track (not the forced one) is the reference.
  process.env.FAKE_SHIFT_MS = '-2000';
  let r = await syncToVideo(tr, src('withsubs.mkv'));
  assert.strictEqual(r.ref, 'embedded eng subtitle', JSON.stringify(r));
  assert.strictEqual(r.shiftMs, -2000);
  assert.match(r.srt, /00:00:02,000 --> 00:00:03,000\nMerhaba/);
  let rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.strictEqual(rec.ext, 'srt');
  assert.match(rec.text, /How are you/);
  assert.doesNotMatch(rec.text, /FORCED/);

  // 1b. One reference for two subtitles (two Turkish files of the same video).
  const { prepare, align } = require('../src/sync');
  const prep = await prepare(src('withsubs.mkv'));
  assert.strictEqual(prep.ok, true);
  const r1 = await align(prep, tr);
  const r2 = await align(prep, tr.replace('Merhaba', 'Selam'));
  prep.close();
  assert.match(r1.srt, /00:00:02,000 --> 00:00:03,000\nMerhaba/);
  assert.match(r2.srt, /00:00:02,000 --> 00:00:03,000\nSelam/);
  assert.ok(!fs.existsSync(prep.dir), 'temporary files removed');

  // 2. No text subtitle: the sound is the reference.
  r = await syncToVideo(tr, src('soundonly.mkv'));
  assert.strictEqual(r.ref, 'sound', JSON.stringify(r));
  rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.strictEqual(rec.ext, 'wav');
  assert.ok(rec.size > 100000, 'about 14 s of 8 kHz mono sound');

  // 3. An absurd shift is refused (the caller keeps the unsynced file).
  process.env.FAKE_SHIFT_MS = String(15 * 60000);
  r = await syncToVideo(tr, src('withsubs.mkv'));
  assert.strictEqual(r.srt, null);
  assert.match(r.why, /shift too large/);

  // 4. Wrong login: nothing read, no token in the reason.
  process.env.FAKE_SHIFT_MS = '-2000';
  r = await syncToVideo(tr, src('withsubs.mkv', 'wrong'));
  assert.strictEqual(r.srt, null);
  assert.doesNotMatch(r.why, /jwt|wrong/);

  // 5. Off.
  process.env.SUBS_SYNC = 'off';
  r = await syncToVideo(tr, src('withsubs.mkv'));
  assert.deepStrictEqual(r, { srt: null, why: 'off' });
  delete process.env.SUBS_SYNC;
});

test('without alass the subtitle is left as it is', async () => {
  const saved = process.env.ALASS_PATH;
  process.env.ALASS_PATH = '/nonexistent/alass';
  delete require.cache[require.resolve('../src/sync')];
  try {
    const { syncToVideo } = require('../src/sync');
    const r = await syncToVideo('1\n00:00:01,000 --> 00:00:02,000\nx\n', { url: 'http://127.0.0.1:1/x', headers: {} });
    assert.strictEqual(r.srt, null);
    assert.match(r.why, /alass not installed/);
  } finally {
    if (saved === undefined) delete process.env.ALASS_PATH;
    else process.env.ALASS_PATH = saved;
    delete require.cache[require.resolve('../src/sync')];
  }
});

test('a failed tool check is tried again after a few minutes, not cached for good', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolstest-'));
  const flag = path.join(dir, 'ok');
  const fake = path.join(dir, 'tool');
  // Fails until the flag file exists (like a check that timed out while the box was busy).
  fs.writeFileSync(fake, `#!/bin/sh\n[ -f "${flag}" ]\n`, { mode: 0o755 });
  const saved = ['ALASS_PATH', 'FFMPEG_PATH', 'FFPROBE_PATH'].map((k) => [k, process.env[k]]);
  for (const [k] of saved) process.env[k] = fake;
  const realNow = Date.now;
  try {
    const { tools } = require('../src/sync');
    assert.strictEqual((await tools()).ok, false);
    fs.writeFileSync(flag, '');
    assert.strictEqual((await tools()).ok, false, 'still cached right after');
    const t0 = realNow();
    Date.now = () => t0 + 6 * 60e3;
    assert.strictEqual((await tools()).ok, true, 'checked again after 5 minutes');
    fs.rmSync(flag);
    Date.now = () => t0 + 60 * 60e3;
    assert.strictEqual((await tools()).ok, true, 'a success stays cached');
  } finally {
    Date.now = realNow;
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('textMatch and speechFit score a subtitle against a reference', () => {
  const { textMatch, speechFit, cueSpans } = require('../src/sync');
  const s = (cues) => cues.map(([a, b], i) => `${i + 1}\n00:00:${String(a).padStart(2, '0')},000 --> 00:00:${String(b).padStart(2, '0')},000\nx\n`).join('\n');
  const ref = s([[2, 3], [6, 7], [10, 11], [20, 22]]);
  assert.deepStrictEqual(cueSpans(ref)[3], [20000, 22000]);
  assert.strictEqual(textMatch(s([[2, 3], [6, 7], [10, 11], [20, 22]]), ref), 1);
  assert.strictEqual(textMatch(s([[2, 3], [7, 8], [15, 16], [30, 31]]), ref), 0.5); // 2 s ok, 7 s ok (1 s), 15 and 30 not
  assert.strictEqual(textMatch(s([[2, 3]]), ''), 0);
  const speech = [[2000, 3000], [6000, 7000]];
  assert.strictEqual(speechFit(s([[2, 3], [6, 7]]), speech), 1);
  assert.strictEqual(speechFit(s([[2, 4]]), speech), 0.5);
  assert.strictEqual(speechFit(s([[40, 41]]), speech), 0);
  assert.strictEqual(speechFit('', speech), 0);
});
