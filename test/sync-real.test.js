'use strict';

// Sync with the real alass (skipped unless ALASS_REAL points to it, or it is installed as "alass"):
// a film whose "speech" is tone bursts exactly where the right subtitle lines are.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const alass = (() => {
  for (const p of [process.env.ALASS_REAL, 'alass'].filter(Boolean)) {
    try {
      execFileSync(p, ['--help'], { stdio: 'ignore' });
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
      return p;
    } catch (_) { /* next */ }
  }
  return null;
})();

const f = (x) => new Date(Math.max(0, Math.round(x))).toISOString().slice(11, 23).replace('.', ',');
const toSrt = (cues, word) => cues.map(([a, b], i) => `${i + 1}\n${f(a)} --> ${f(b)}\n${word} ${i + 1}\n`).join('\n');

test('real alass: embedded subtitle, sound, a wrong embedded track', { skip: !alass && 'alass not installed' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syncreal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 45 lines over 5 minutes, irregular lengths and gaps (fixed pseudo-random).
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const cues = [];
  for (let at = 5000; cues.length < 45; ) {
    const len = 1200 + rnd() * 2600;
    cues.push([at, at + len]);
    at += len + 600 + rnd() * 4500;
  }
  const end = cues[cues.length - 1][1] + 5000;
  const wrong = cues.map(([a, b], i) => [a + 40000 + ((i * 7919) % 11) * 1700, b + 40000 + ((i * 7919) % 11) * 1700]);
  fs.writeFileSync(path.join(dir, 'eng.srt'), toSrt(cues, 'Line'));
  fs.writeFileSync(path.join(dir, 'wrong.srt'), toSrt(wrong.filter(([a]) => a < end - 3000), 'Commentary'));
  const expr = cues.map(([a, b]) => `between(t,${(a / 1000).toFixed(3)},${(b / 1000).toFixed(3)})`).join('+');
  const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: dir });
  const d = (end / 1000).toFixed(1);
  const audio = ['-f', 'lavfi', '-i', `aevalsrc='0.6*sin(2*PI*300*t)*sin(2*PI*5*t)*(${expr})':s=8000:d=${d}`];
  const video = ['-f', 'lavfi', '-i', `color=c=black:s=32x32:r=5:d=${d}`];
  ff([...video, ...audio, '-i', 'eng.srt', '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:s:0', 'language=eng', 'withsubs.mkv']);
  ff([...video, ...audio, '-map', '0', '-map', '1', '-c:v', 'mpeg4', '-c:a', 'aac', 'soundonly.mkv']);
  ff([...video, ...audio, '-i', 'wrong.srt', '-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:s:0', 'language=eng', 'wrongtrack.mkv']);

  const fb = http.createServer((req, res) => {
    const file = path.join(dir, decodeURIComponent(req.url.slice(1).split('?')[0]));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(file).size;
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const s = +m[1];
      const e = m[2] ? Math.min(+m[2], size - 1) : size - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1, 'Accept-Ranges': 'bytes' });
      return fs.createReadStream(file, { start: s, end: e }).pipe(res);
    }
    res.writeHead(200, { 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => fb.listen(0, '127.0.0.1', r));
  t.after(() => fb.close());
  const src = (name) => ({ url: `http://127.0.0.1:${fb.address().port}/${name}`, headers: {} });

  const saved = process.env.ALASS_PATH;
  process.env.ALASS_PATH = alass;
  delete process.env.SUBS_SYNC;
  delete require.cache[require.resolve('../src/sync')];
  t.after(() => {
    if (saved === undefined) delete process.env.ALASS_PATH;
    else process.env.ALASS_PATH = saved;
    delete require.cache[require.resolve('../src/sync')];
  });
  const { syncToVideo, cueStarts } = require('../src/sync');
  const err = (srt) => {
    const got = cueStarts(srt);
    const want = cues.map(([a]) => a);
    return Math.max(...got.map((x, i) => Math.abs(x - want[i])));
  };

  const late = toSrt(cues.map(([a, b]) => [a + 7300, b + 7300]), 'Satır');
  // 1. Embedded English track that fits: taken, lines back in place.
  let r = await syncToVideo(late, src('withsubs.mkv'));
  assert.strictEqual(r.ref, 'embedded eng subtitle', JSON.stringify({ ...r, srt: undefined }));
  assert.match(r.score, /of lines match/);
  assert.ok(err(r.srt) < 300, `max error ${err(r.srt)} ms`);

  // 2. Sound only.
  r = await syncToVideo(late, src('soundonly.mkv'));
  assert.strictEqual(r.ref, 'sound', JSON.stringify({ ...r, srt: undefined }));
  assert.match(r.score, /speech fit \d+%, was \d+%/);
  assert.ok(err(r.srt) < 800, `max error ${err(r.srt)} ms`);

  // 3. An embedded track that does not belong to this sound (commentary): not trusted, the sound decides.
  r = await syncToVideo(late, src('wrongtrack.mkv'));
  assert.strictEqual(r.ref, 'sound', JSON.stringify({ ...r, srt: undefined }));
  assert.ok(err(r.srt) < 800, `max error ${err(r.srt)} ms`);

  // 4. Frame-rate difference (made for 25 fps, film is 23.976) plus an offset: fixed.
  const slow = toSrt(cues.map(([a, b]) => [a * (25 / 23.976) + 3000, b * (25 / 23.976) + 3000]), 'Satır');
  r = await syncToVideo(slow, src('withsubs.mkv'));
  assert.ok(r.srt, JSON.stringify({ ...r, srt: undefined }));
  assert.ok(err(r.srt) < 400, `max error ${err(r.srt)} ms`);

  // 5. Already in sync: stays (about) where it is.
  r = await syncToVideo(toSrt(cues, 'Satır'), src('soundonly.mkv'));
  assert.ok(r.srt, JSON.stringify({ ...r, srt: undefined }));
  assert.ok(err(r.srt) < 800, `max error ${err(r.srt)} ms`);
});
