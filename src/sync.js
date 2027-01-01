'use strict';

// Lines a translated subtitle up with the video it sits next to (automatic sync).
// The video is read once (over HTTP from Filebrowser, login header, no token in the URL or in logs): its text
// subtitle track if it has one (English preferred, "forced" tracks skipped) and its sound.
// alass (https://github.com/kaegi/alass) aligns the subtitle to each reference; it fixes a fixed offset, a
// frame-rate difference (23.976/25) and cuts/breaks (it splits the subtitle into parts and places each part).
// Every result is then checked, and the best one is taken only when it is believable:
//  - against the embedded subtitle: how many lines start where a line of the video's own subtitle starts;
//  - against the sound: how much of the time a line is on screen, someone is speaking (speech found with
//    ffmpeg's silencedetect). This is also measured for the subtitle as it came, so an "aligned" result that
//    fits the speech worse than the original is refused.
// Not sure -> not synced (the caller keeps the original and marks it "senkronsuz"). Runs at low priority, one at
// a time (the caller runs one subtitle at a time).
//
// SUBS_SYNC=off turns it off. SUBS_SYNC_MAX_SHIFT_S (default 600): a larger median shift is rejected.
// SUBS_SYNC_TIMEOUT_MS (default 1200000): per step. ALASS_PATH, FFMPEG_PATH, FFPROBE_PATH: binaries.

// A text result counts as sure when this share of its lines start within MATCH_MS of a line of the embedded
// subtitle; against the sound the result must fit the speech at least as well as the original did (minus a
// small margin), and the sound result must beat the text result clearly to be taken instead.
const MATCH_MS = 1000;
const TEXT_SURE = 0.5;
const TEXT_GREAT = 0.7;
const SPEECH_MARGIN = 0.02;
const SPEECH_BETTER = 0.08;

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
function run(cmd, args, { timeout = timeoutMs(), nice = true, errMax = 2000 } = {}) {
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
    child.stderr.on('data', (d) => (err = (err + d).slice(-errMax)));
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

// [start, end] (ms) of the cues of an SRT text, in order.
function cueSpans(srt) {
  const out = [];
  const t = '(\\d{1,2}):(\\d{2}):(\\d{2})[,.](\\d{1,3})';
  const re = new RegExp(`${t}\\s*-->\\s*${t}`, 'g');
  const ms = (h, m, s, f) => ((+h * 60 + +m) * 60 + +s) * 1000 + +f.padEnd(3, '0');
  let m;
  while ((m = re.exec(String(srt)))) {
    const a = ms(m[1], m[2], m[3], m[4]);
    const b = ms(m[5], m[6], m[7], m[8]);
    if (b > a) out.push([a, b]);
  }
  return out;
}

// Share (0..1) of the subtitle's lines that start within MATCH_MS of a line start of the reference subtitle.
function textMatch(srt, refSrt) {
  const a = cueStarts(srt);
  const r = cueStarts(refSrt).sort((x, y) => x - y);
  if (!a.length || !r.length) return 0;
  let hit = 0;
  for (const x of a) {
    let lo = 0;
    let hi = r.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (r[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    const near = Math.min(Math.abs(r[lo] - x), lo > 0 ? Math.abs(r[lo - 1] - x) : Infinity);
    if (near <= MATCH_MS) hit++;
  }
  return hit / a.length;
}

// Share (0..1) of the time lines are on screen that overlaps speech. speech: sorted [start, end] ms spans.
function speechFit(srt, speech) {
  const cues = cueSpans(srt);
  let total = 0;
  let over = 0;
  let j = 0;
  for (const [a, b] of cues) {
    total += b - a;
    while (j > 0 && speech[j - 1][1] > a) j--;
    while (j < speech.length && speech[j][1] <= a) j++;
    for (let k = j; k < speech.length && speech[k][0] < b; k++) over += Math.max(0, Math.min(b, speech[k][1]) - Math.max(a, speech[k][0]));
  }
  return total ? over / total : 0;
}

// Speech spans (ms) of a 16-bit mono WAV, from ffmpeg's silencedetect. null when it can't be told (the check
// failed, or the sound is almost all silence or all noise, which says nothing).
async function speechSpans(wavFile) {
  let durMs;
  try {
    const rate = fs.readFileSync(wavFile).readUInt32LE(24);
    durMs = ((fs.statSync(wavFile).size - 44) / 2 / rate) * 1000;
  } catch (_) {
    return null;
  }
  if (!(durMs > 0)) return null;
  const r = await run(bin('ffmpeg'), ['-nostdin', '-v', 'info', '-hide_banner', '-i', wavFile, '-af', 'silencedetect=noise=-30dB:d=0.35', '-f', 'null', '-'], { errMax: 5e6 });
  if (r.code !== 0) return null;
  const silence = [];
  let open = null;
  for (const m of r.err.matchAll(/silence_(start|end): *(-?[\d.]+)/g)) {
    const t = Math.max(0, parseFloat(m[2]) * 1000);
    if (m[1] === 'start') open = t;
    else if (open !== null) {
      silence.push([open, t]);
      open = null;
    } else silence.push([0, t]);
  }
  if (open !== null) silence.push([open, durMs]);
  const speech = [];
  let at = 0;
  for (const [a, b] of silence.sort((x, y) => x[0] - y[0])) {
    if (a > at) speech.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < durMs) speech.push([at, durMs]);
  const share = speech.reduce((n, [a, b]) => n + b - a, 0) / durMs;
  return share > 0.05 && share < 0.95 ? speech : null;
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

// Read the video once for one or more subtitles: its text subtitle track (if any) and its sound.
// Returns { ok: true, ref, refFile, textFile, wavFile, speech, close } or { ok: false, why }. Call close().
async function prepare(video) {
  if (!enabled()) return { ok: false, why: 'off' };
  const t = await tools();
  if (!t.ok) return { ok: false, why: `${t.missing.join(', ')} not installed` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subsync-'));
  const close = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const { sub, hasAudio } = await pickReference(video);
    if (!sub && !hasAudio) {
      close();
      return { ok: false, why: 'no sound and no text subtitle in the video' };
    }
    const textOut = path.join(dir, 'ref.srt');
    const wavOut = path.join(dir, 'ref.wav');
    const args = ['-nostdin', '-v', 'error', ...headerArgs(video.headers), '-i', video.url];
    if (sub) args.push('-map', `0:${sub.index}`, '-c:s', 'srt', '-f', 'srt', '-y', textOut);
    if (hasAudio) args.push('-map', '0:a:0', '-vn', '-sn', '-ac', '1', '-ar', '8000', '-c:a', 'pcm_s16le', '-f', 'wav', '-y', wavOut);
    const r = await run(bin('ffmpeg'), args);
    const textFile = sub && fs.existsSync(textOut) && cueStarts(fs.readFileSync(textOut, 'utf8')).length ? textOut : null;
    const wavFile = hasAudio && r.code === 0 && fs.existsSync(wavOut) && fs.statSync(wavOut).size > 8044 ? wavOut : null;
    if (!textFile && !wavFile) {
      close();
      return { ok: false, why: hasAudio ? 'could not read the sound' : 'could not read the subtitle track' };
    }
    const ref = textFile ? `embedded ${String((sub.tags && sub.tags.language) || 'unknown')} subtitle` : 'sound';
    const speech = wavFile ? await speechSpans(wavFile) : null;
    return { ok: true, ref, refFile: textFile || wavFile, textFile, wavFile, speech, dir, close };
  } catch (err) {
    close();
    return { ok: false, why: String(err.message).slice(0, 120) };
  }
}

let seq = 0;
// One alass run. Returns { srt, shiftMs } or { srt: null, why }.
async function alassTo(prep, refFile, srtText) {
  const n = ++seq;
  const input = path.join(prep.dir, `in${n}.srt`);
  const output = path.join(prep.dir, `out${n}.srt`);
  try {
    fs.writeFileSync(input, srtText);
    const a = await run(bin('alass'), [refFile, input, output]);
    if (a.code !== 0 || !fs.existsSync(output)) return { srt: null, why: `alass failed (${a.code})` };
    const synced = fs.readFileSync(output, 'utf8');
    const j = judge(srtText, synced);
    return j.ok ? { srt: synced, shiftMs: j.shiftMs } : { srt: null, why: j.why };
  } finally {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  }
}

const pct = (x) => `${Math.round(x * 100)}%`;

// Align one subtitle to a prepared video. Returns { srt, ref, shiftMs, score } or { srt: null, why }.
// score says why it is believed, e.g. "82% of lines match" or "speech fit 71%, was 48%".
async function align(prep, srtText) {
  if (!prep || !prep.ok) return { srt: null, why: (prep && prep.why) || 'no reference' };
  try {
    const sp = prep.speech;
    const fit = (t) => (sp ? speechFit(t, sp) : null);
    const before = fit(srtText);
    let text = null;
    let sound = null;
    const fails = [];
    if (prep.textFile) {
      const r = await alassTo(prep, prep.textFile, srtText);
      if (r.srt) text = { ...r, ref: prep.ref, match: textMatch(r.srt, fs.readFileSync(prep.textFile, 'utf8')), fit: fit(r.srt) };
      else fails.push(`${prep.ref}: ${r.why}`);
    }
    // An embedded-subtitle result that fits the speech worse than the subtitle as it came is not trusted,
    // however well its lines match (e.g. a commentary track, or a track for another cut).
    const textFitsSpeech = text && (text.fit === null || text.fit >= before - SPEECH_MARGIN);
    // The sound is also tried unless the embedded subtitle already fits very well.
    if (prep.wavFile && !(textFitsSpeech && text.match >= TEXT_GREAT)) {
      const r = await alassTo(prep, prep.wavFile, srtText);
      if (r.srt) sound = { ...r, ref: 'sound', fit: fit(r.srt) };
      else fails.push(`sound: ${r.why}`);
    }
    const out = (c, score) => ({ srt: c.srt, ref: c.ref, shiftMs: c.shiftMs, score });
    const fitNote = (c) => (c.fit !== null ? `speech fit ${pct(c.fit)}, was ${pct(before)}` : 'speech not measurable');
    const textSure = textFitsSpeech && text.match >= TEXT_SURE;
    const soundOk = sound && sound.fit !== null && sound.fit >= before - SPEECH_MARGIN;
    if (textSure) {
      if (soundOk && sound.fit !== null && text.fit !== null && text.match < TEXT_GREAT && sound.fit > text.fit + SPEECH_BETTER) {
        return out(sound, `${fitNote(sound)}; embedded subtitle matched only ${pct(text.match)}`);
      }
      return out(text, `${pct(text.match)} of lines match`);
    }
    // Text not sure (or none). With speech measured: the result that fits the speech best, if it does not fit
    // worse than the subtitle as it came. Without: the text result if it half fits, else the sound result.
    if (sp) {
      const ok = [text, sound].filter((c) => c && c.fit >= before - SPEECH_MARGIN).sort((x, y) => y.fit - x.fit);
      if (ok.length) return out(ok[0], `${fitNote(ok[0])}${ok[0] === text ? `, ${pct(text.match)} of lines match` : ''}`);
      if (text) fails.push(`${prep.ref}: fits the speech worse (${pct(text.fit)}, was ${pct(before)})`);
      if (sound) fails.push(`sound: fits the speech worse (${pct(sound.fit)}, was ${pct(before)})`);
    } else {
      if (text && text.match >= 0.3) return out(text, `${pct(text.match)} of lines match, speech not measurable`);
      if (sound) return out(sound, 'speech not measurable');
      if (text) fails.push(`${prep.ref}: only ${pct(text.match)} of lines match`);
    }
    return { srt: null, why: `not sure (${fails.join('; ') || 'no result'})` };
  } catch (err) {
    return { srt: null, why: String(err.message).slice(0, 120) };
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

module.exports = { syncToVideo, prepare, align, judge, cueStarts, cueSpans, textMatch, speechFit, speechSpans, tools, enabled, run };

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
