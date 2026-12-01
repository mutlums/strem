'use strict';

// Turkish subtitle file next to each finished download, for players that read the folder
// (Jellyfin -> Infuse). When a torrent the addon added is finished, it asks our subtitle
// translator addon for the Turkish subtitle of that film or episode and writes
// "<video name>.tr.srt" beside the video through Filebrowser. One translation per video;
// an existing Turkish subtitle file is never replaced.
//
// TRANSLATOR_URL: the translator addon's link, as installed in Nuvio (".../manifest.json" may stay on),
// best with the internal Docker address, e.g. http://nuvio-altyazi:7000/<settings>  or  http://nuvio-altyazi:7000/tr
// Empty = this feature is off.
// SUBS_EXTRA_ADDON_URL (optional): one more subtitle addon, see extra.js. Its Turkish subtitle is used
// without translation; else its own subtitle is translated; the translator's own source only if it has none.

const path = require('path');
const { request, redact } = require('./http');
const deluge = require('./deluge');
const filebrowser = require('./filebrowser');
const { pickFile } = require('./select');
const sync = require('./sync');
const extra = require('./extra');

const SUFFIX = (process.env.SUBS_LANG_SUFFIX || 'tr').replace(/^\.+|\.+$/g, '');
const POLL_MS = parseInt(process.env.SUBS_POLL_MS, 10) || 60000;
const TRANSLATE_TIMEOUT_MS = parseInt(process.env.SUBS_TRANSLATE_TIMEOUT_MS, 10) || 150000;
// After a try that didn't finish (translation still running, no subtitle found yet, folder not there yet),
// wait this long before the next try. Then give up.
const RETRY_MS = (process.env.SUBS_RETRY_MS || '300000,1800000,21600000').split(',').map((n) => parseInt(n, 10)).filter((n) => n > 0);
const GIVE_UP_DAYS = 7;
// Files that already count as a Turkish subtitle for the video.
const TURKISH = ['tr', 'tur', 'turkish', 'turkce', 'türkçe'];

function translatorBase() {
  return (process.env.TRANSLATOR_URL || '').trim().replace(/\/manifest\.json$/, '').replace(/\/+$/, '');
}

function enabled() {
  return !!translatorBase();
}

const metaKey = (m) => (m.type === 'series' ? `${m.imdb}:${m.season}:${m.episode}` : m.imdb);
const stremioId = (m) => metaKey(m);

// "Film.2024.1080p.mkv" -> "Film.2024.1080p.tr.srt"
function sidecarName(videoName) {
  return `${videoName.replace(/\.[^./]+$/, '')}.${SUFFIX}.srt`;
}

function hasTurkish(names, videoName) {
  const base = videoName.replace(/\.[^./]+$/, '').toLowerCase();
  return names.some((n) => {
    const l = n.toLowerCase();
    if (!l.startsWith(base + '.') || !/\.(srt|ass|ssa|vtt|sub)$/.test(l)) return false;
    const tagsPart = l.slice(base.length + 1).replace(/\.(srt|ass|ssa|vtt|sub)$/, '');
    return tagsPart.split('.').some((t) => TURKISH.includes(t));
  });
}

class Subs {
  constructor(store, logError) {
    this.store = store;
    this.logError = logError || (() => {});
    if (!store.data.subs) store.data.subs = {};
    this.recent = []; // last results, for /status
    this.running = null; // the pass in progress
    this.timer = null;
  }

  // A video the user picked: remember it so its subtitle is written once the download is done.
  want(hash, meta) {
    if (!enabled() || !hash || !meta || !meta.imdb) return;
    const all = this.store.data.subs;
    const e = all[hash] || (all[hash] = { metas: {}, since: Date.now() });
    const k = metaKey(meta);
    if (e.metas[k]) return;
    e.metas[k] = { type: meta.type, imdb: meta.imdb, season: meta.season, episode: meta.episode, tries: 0, next: 0, result: '' };
    this.store.save();
    setImmediate(() => this.tick());
  }

  note(name, result) {
    this.recent.unshift({ at: new Date().toISOString(), file: name, result });
    this.recent.length = Math.min(this.recent.length, 20);
    console.log(`subtitle ${result}: ${name}`);
  }

  start() {
    if (this.timer || !enabled()) return;
    this.timer = setInterval(() => this.tick(), POLL_MS);
    this.timer.unref();
    setTimeout(() => this.tick(), 5000).unref();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  pending() {
    let n = 0;
    for (const e of Object.values(this.store.data.subs)) for (const m of Object.values(e.metas)) if (!m.result) n++;
    return n;
  }

  // One pass over the remembered videos. Only one pass runs at a time (a call meanwhile waits for it).
  tick() {
    if (!enabled()) return Promise.resolve();
    if (!this.running) {
      this.running = this.pass().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  async pass() {
    const all = this.store.data.subs;
    for (const [hash, e] of Object.entries(all)) {
      const open = Object.values(e.metas).filter((m) => !m.result);
      if (!open.length) continue;
      if (Date.now() - e.since > GIVE_UP_DAYS * 86400e3) {
        for (const m of open) m.result = 'gave up (download not finished in time)';
        this.store.save();
        continue;
      }
      if (!open.some((m) => m.next <= Date.now())) continue;
      let st;
      try {
        st = await deluge.status(hash);
      } catch (err) {
        this.logError('subtitle', err);
        break; // Deluge down: try everything again next pass
      }
      if (!st) {
        for (const m of open) m.result = 'torrent gone';
        this.store.save();
        continue;
      }
      if (!(st.progress >= 100 || st.is_finished)) continue;
      for (const m of open) if (m.next <= Date.now()) await this.one(st, m);
    }
  }

  retryLater(m, why) {
    if (m.tries >= RETRY_MS.length) {
      m.result = `gave up: ${why}`;
    } else {
      m.next = Date.now() + RETRY_MS[m.tries];
    }
    m.tries++;
    this.store.save();
  }

  async one(st, m) {
    const file = pickFile(st.files, m);
    if (!file) {
      m.result = 'no matching video file';
      this.store.save();
      return;
    }
    const videoName = file.path.split('/').pop();
    const diskPath = `${String(st.save_path).replace(/\/$/, '')}/${file.path}`;
    try {
      const fbPath = await filebrowser.resolvePath(diskPath);
      const dir = path.posix.dirname(fbPath);
      const names = await filebrowser.listDir(dir);
      if (names === null) return this.retryLater(m, 'folder not found'); // e.g. still being moved
      if (hasTurkish(names, videoName)) {
        m.result = 'already there';
        this.note(videoName, m.result);
        return this.store.save();
      }
      const got = await this.fetchTurkish(m, videoName, file.size);
      if (!got.srt) {
        this.note(videoName, `not yet (${got.why})`);
        return this.retryLater(m, got.why);
      }
      // Line it up with the video (embedded subtitle or sound). Any problem: keep the unsynced file.
      let text = got.srt;
      let how = '';
      if (sync.enabled()) {
        const s = await sync.syncToVideo(got.srt, await filebrowser.rawSource(diskPath));
        if (s.srt) {
          text = s.srt;
          how = ` (synced to ${s.ref}, ${s.shiftMs >= 0 ? '+' : ''}${(s.shiftMs / 1000).toFixed(1)} s)`;
        } else {
          how = ` (not synced: ${s.why})`;
        }
      }
      const out = await filebrowser.upload(path.posix.join(dir, sidecarName(videoName)), Buffer.from(text, 'utf8'));
      m.result = out === 'exists' ? 'already there' : `written${got.via || ''}${how}`;
      this.note(videoName, m.result);
      this.store.save();
    } catch (err) {
      this.logError('subtitle', err);
      this.retryLater(m, redact(err.message));
    }
  }

  // First the extra subtitle addon, if set: a Turkish subtitle there is used as it is; otherwise its own
  // subtitle (English first) is what gets translated. Only when it has nothing usable is the translator addon
  // asked for a source of its own (like a player asks: with the file name, so it picks a subtitle in sync).
  // Only a complete translation is returned.
  async fetchTurkish(m, videoName, size) {
    const base = translatorBase();
    const extraPart = encodeURIComponent(`filename=${encodeURIComponent(videoName)}${size ? `&videoSize=${size}` : ''}`);
    let url;
    let via = '';
    if (extra.enabled()) {
      try {
        const extraSubs = await extra.list(m.type, stremioId(m), extraPart);
        const tr = await extra.turkish(extraSubs);
        if (tr) return { srt: tr, via: ` from ${extra.host()} (Turkish)` };
        const src = await extra.source(extraSubs);
        if (src) {
          url = `${base}/translate/std/${Buffer.from(extra.keep(src)).toString('base64url')}.srt`;
          via = ` (translated from ${extra.host()})`;
        }
      } catch (err) {
        this.logError('subtitle', err); // the message names the host only; the translator's source is tried next
      }
    }
    if (!url) {
      // 90 s: a translator on a free host may first have to wake up.
      const res = await request(`${base}/subtitles/${m.type}/${stremioId(m)}/${extraPart}.json`, { timeout: 90000 });
      if (!res.ok) throw new Error(`translator list ${res.status}`);
      const list = (await res.json()).subtitles || [];
      const first = list.find((s) => s && s.url && /\/translate\//.test(s.url));
      if (first) {
        // The translator writes links with its public address; use the address we reach it at instead.
        const u = new URL(first.url);
        url = base + u.pathname.slice(u.pathname.indexOf('/translate/')) + u.search;
      }
    }
    if (!url) return { srt: '', why: 'no source subtitle for this title' };
    const sub = await request(url, { timeout: TRANSLATE_TIMEOUT_MS });
    if (!sub.ok) throw new Error(`translator subtitle ${sub.status}`);
    const text = await sub.text();
    // A finished translation is cacheable; a partial one or an error message comes with no-store.
    const complete = /max-age=[1-9]/.test(sub.headers.get('cache-control') || '');
    if (!complete) return { srt: '', why: 'translation still running or failed' };
    if (!/-->/.test(text)) return { srt: '', why: 'answer is not a subtitle' };
    return { srt: text, via };
  }

  async check() {
    if (!enabled()) return { enabled: false };
    const out = { enabled: true, suffix: `.${SUFFIX}.srt` };
    if (!sync.enabled()) out.sync = 'off';
    else {
      const t = await sync.tools();
      out.sync = t.ok ? 'on' : `unavailable (${t.missing.join(', ')} not installed)`;
    }
    try {
      const res = await request(`${translatorBase()}/manifest.json`, { timeout: 90000 });
      const mf = res.ok ? await res.json() : null;
      out.translator = res.ok ? { ok: true, name: mf && mf.name } : { ok: false, error: `HTTP ${res.status}` };
    } catch (err) {
      out.translator = { ok: false, error: redact(err.message) };
    }
    const ex = await extra.check();
    if (ex) out.extraAddon = ex;
    try {
      out.filebrowserCanWrite = await filebrowser.canCreate();
    } catch (err) {
      out.filebrowserCanWrite = { error: redact(err.message) };
    }
    return out;
  }
}

module.exports = { Subs, sidecarName, hasTurkish, enabled };
