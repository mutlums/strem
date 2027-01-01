'use strict';

// Lines a translated subtitle up with the video it sits next to (automatic sync).
// Reference, best first: a text subtitle inside the video (English preferred, "forced" tracks skipped),
// else the video's sound. The aligning itself is done by alass (https://github.com/kaegi/alass),
// ffmpeg/ffprobe read the video. The video is read over HTTP from Filebrowser (login header, no token in
// the URL or in logs). Runs at low priority, one at a time (the caller runs one subtitle at a time).
// If anything fails, or the result looks wrong (big shift, lines lost), the caller keeps the unsynced file.
//
// SUBS_SYNC=off turns it off. SUBS_SYNC_MAX_SHIFT_S (default 600): a larger median shift is rejected.
// SUBS_SYNC_TIMEOUT_MS (default 1200000): per step. ALASS_PATH, FFMPEG_PATH, FFPROBE_PATH: binaries.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const bin = (name) => process.env[`${name.toUpperCase()}_PATH`] || name;
const TEXT_CODECS = ['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'];

function enabled() {
  return !/^(off|0|false|no)$/i.test(process.env.SUBS_SYNC || '');
}
const maxShiftMs = () => (parseFloat(process.env.SUBS_SYNC_MAX_SHIFT_S) || 600) * 1000;
const timeoutMs = () => parseInt(process.env.SUBS_SYNC_TIMEOUT_MS, 10) || 1200000;

// Run a program at low CPU priority. Resolves { code, out, err } (err: last 2 KB only).
function run(cmd, args, { timeout = timeoutMs(), nice = true } = {}) {
  return new Promise((resolve) => {
    const [bin, argv] = nice && process.platform !== 'win32' ? ['nice', ['-n', '19', cmd, ...args]] : [cmd, args];
    let child;
    try {
      child = spawn(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      return resolve({ code: -1, out: '', err: e.message });
    }
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out = (out + d).slice(-200000)));
    child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const t = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (_) {
        child.kill('SIGKILL');
      }
      err += ' (timed out)';
    }, timeout);
    t.unref();
    child.on('error', (e) => {
      clearTimeout(t);
      resolve({ code: -1, out, err: e.code === 'ENOENT' ? `${cmd} not found` : e.message });
    });
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code === null ? -1 : code, out, err });
    });
  });
}

// Are alass, ffmpeg and ffprobe there? A success is cached; a failure only for TOOLS_RETRY_MS, because a
// check that timed out while the box was busy (e.g. right after a restart) must not switch sync off for good.
const TOOLS_RETRY_MS = 5 * 60e3;
let toolsOk = null;
let toolsKey = '';
let toolsAt = 0;
async function tools() {
  const key = ['alass', 'ffmpeg', 'ffprobe'].map(bin).join('|');
  if (toolsOk !== null && toolsKey === key && (toolsOk.ok || Date.now() - toolsAt < TOOLS_RETRY_MS)) return toolsOk;
  toolsKey = key;
  toolsAt = Date.now();
  const checks = await Promise.all([
    run(bin('alass'), ['--help'], { timeout: 60000, nice: false }),
    run(bin('ffmpeg'), ['-version'], { timeout: 60000, nice: false }),
    run(bin('ffprobe'), ['-version'], { timeout: 60000, nice: false }),
  ]);
  const missing = ['alass', 'ffmpeg', 'ffprobe'].filter((_, i) => checks[i].code !== 0);
  toolsOk = missing.length ? { ok: false, missing } : { ok: true };
  return toolsOk;
}

// Start times (ms) of the cues of an SRT text, in order.
function cueStarts(srt) {
  const out = [];
  const re = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->/g;
  let m;
  while ((m = re.exec(String(srt)))) out.push(((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4].padEnd(3, '0'));
  return out;
}

// Is the aligned file believable next to the original? Returns { ok, shiftMs, why }.
function judge(before, after) {
  const a = cueStarts(before);
  const b = cueStarts(after);
  if (!b.length) return { ok: false, why: 'empty result' };
  if (b.length !== a.length) return { ok: false, why: `line count changed (${a.length} -> ${b.length})` };
  const d = a.map((x, i) => b[i] - x).sort((x, y) => x - y);
  const shiftMs = d[Math.floor(d.length / 2)];
  if (Math.abs(shiftMs) > maxShiftMs()) return { ok: false, shiftMs, why: `shift too large (${Math.round(shiftMs / 1000)} s)` };
  return { ok: true, shiftMs };
}

const headerArgs = (headers) => {
  const h = Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  return h ? ['-headers', h] : [];
};

// Which stream to align against: a text subtitle track (English first, not forced), else null (= sound).
async function pickReference(video) {
  const r = await run(bin('ffprobe'), ['-v', 'error', ...headerArgs(video.headers), '-show_streams', '-of', 'json', video.url], { timeout: 120000 });
  if (r.code !== 0) throw new Error(`ffprobe failed${r.err.includes('not found') ? ' (not installed)' : ''}`);
  const streams = (JSON.parse(r.out || '{}').streams || []);
  const subs = streams
    .filter((s) => s.codec_type === 'subtitle' && TEXT_CODECS.includes(String(s.codec_name).toLowerCase()))
    .filter((s) => !(s.disposition && s.disposition.forced) && !/forced/i.test((s.tags && s.tags.title) || ''));
  const lang = (s) => String((s.tags && s.tags.language) || '').toLowerCase();
  const sub = subs.find((s) => ['eng', 'en'].includes(lang(s))) || subs[0] || null;
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  return { sub, hasAudio };
}

// Get the video's reference once (embedded text subtitle, else the sound), for one or more subtitles.
// Returns { ok: true, ref, refFile, close } or { ok: false, why }. Call close() when done.
async function prepare(video) {
  if (!enabled()) return { ok: false, why: 'off' };
  const t = await tools();
  if (!t.ok) return { ok: false, why: `${t.missing.join(', ')} not installed` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subsync-'));
  const close = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const { sub, hasAudio } = await pickReference(video);
    let refFile;
    let ref;
    if (sub) {
      refFile = path.join(dir, 'ref.srt');
      ref = `embedded ${String((sub.tags && sub.tags.language) || 'unknown')} subtitle`;
      const r = await run(bin('ffmpeg'), ['-nostdin', '-v', 'error', ...headerArgs(video.headers), '-i', video.url, '-map', `0:${sub.index}`, '-c:s', 'srt', '-f', 'srt', '-y', refFile]);
      if (r.code !== 0 || !cueStarts(fs.existsSync(refFile) ? fs.readFileSync(refFile, 'utf8') : '').length) {
        refFile = null; // unreadable track: fall back to the sound
      }
    }
    if (!refFile) {
      if (!hasAudio) {
        close();
        return { ok: false, why: 'no sound and no text subtitle in the video' };
      }
      refFile = path.join(dir, 'ref.wav');
      ref = 'sound';
      const r = await run(bin('ffmpeg'), ['-nostdin', '-v', 'error', ...headerArgs(video.headers), '-i', video.url, '-map', '0:a:0', '-vn', '-sn', '-ac', '1', '-ar', '8000', '-c:a', 'pcm_s16le', '-f', 'wav', '-y', refFile]);
      if (r.code !== 0) {
        close();
        return { ok: false, why: 'could not read the sound' };
      }
    }
    return { ok: true, ref, refFile, dir, close };
  } catch (err) {
    close();
    return { ok: false, why: String(err.message).slice(0, 120) };
  }
}

let seq = 0;
// Align one subtitle to a prepared reference. Returns { srt, ref, shiftMs } or { srt: null, why }.
async function align(prep, srtText) {
  if (!prep || !prep.ok) return { srt: null, why: (prep && prep.why) || 'no reference' };
  const n = ++seq;
  const input = path.join(prep.dir, `in${n}.srt`);
  const output = path.join(prep.dir, `out${n}.srt`);
  try {
    fs.writeFileSync(input, srtText);
    const a = await run(bin('alass'), [prep.refFile, input, output]);
    if (a.code !== 0 || !fs.existsSync(output)) return { srt: null, why: `alass failed (${a.code})` };
    const synced = fs.readFileSync(output, 'utf8');
    const j = judge(srtText, synced);
    if (!j.ok) return { srt: null, why: j.why };
    return { srt: synced, ref: prep.ref, shiftMs: j.shiftMs };
  } catch (err) {
    return { srt: null, why: String(err.message).slice(0, 120) };
  } finally {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  }
}

// Align srtText to the video. Returns { srt, ref, shiftMs } or { srt: null, why }.
async function syncToVideo(srtText, video) {
  const prep = await prepare(video);
  if (!prep.ok) return { srt: null, why: prep.why };
  try {
    return await align(prep, srtText);
  } finally {
    prep.close();
  }
}

module.exports = { syncToVideo, prepare, align, judge, cueStarts, tools, enabled, run };

// Self test for the install script: aligns a subtitle shifted by 5 s to its original with alass.
// Prints "sync self-test: ok (+5.0 s)" and exits 0, or the reason and exits 1.
if (require.main === module && process.argv[2] === '--selftest') {
  (async () => {
    const t = await tools();
    if (!t.ok) throw new Error(`${t.missing.join(', ')} not installed`);
    const cue = (i, ms) => {
      const f = (x) => `${String(Math.floor(x / 3600e3)).padStart(2, '0')}:${String(Math.floor(x / 60e3) % 60).padStart(2, '0')}:${String(Math.floor(x / 1e3) % 60).padStart(2, '0')},${String(x % 1000).padStart(3, '0')}`;
      return `${i + 1}\n${f(ms)} --> ${f(ms + 1500)}\nline ${i + 1}\n`;
    };
    const times = Array.from({ length: 60 }, (_, i) => 10000 + i * 4000 + (i % 7) * 900);
    const ref = times.map((ms, i) => cue(i, ms)).join('\n');
    const off = times.map((ms, i) => cue(i, ms + 5000)).join('\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subsync-test-'));
    try {
      fs.writeFileSync(path.join(dir, 'ref.srt'), ref);
      fs.writeFileSync(path.join(dir, 'in.srt'), off);
      const r = await run(bin('alass'), [path.join(dir, 'ref.srt'), path.join(dir, 'in.srt'), path.join(dir, 'out.srt')], { timeout: 60000 });
      if (r.code !== 0) throw new Error(`alass exit ${r.code}: ${r.err.slice(-200)}`);
      const j = judge(off, fs.readFileSync(path.join(dir, 'out.srt'), 'utf8'));
      if (!j.ok || Math.abs(j.shiftMs + 5000) > 200) throw new Error(`unexpected result (${j.why || `${j.shiftMs} ms`})`);
      console.log(`sync self-test: ok (${(j.shiftMs / 1000).toFixed(1)} s)`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })().catch((e) => {
    console.log(`sync self-test: FAILED: ${e.message}`);
    process.exit(1);
  });
}
