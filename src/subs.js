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
// SUBS_EXTRA_ADDON_URL (optional): one more subtitle addon, see extra.js. Then a video can get two Turkish
// files with names that Jellyfin (10.9+) shows as their title:
//   "<video>.Subtito.tr.srt", "<video>.Subtito2.tr.srt": ready Turkish subtitles from that addon, as they are;
//   "<video>.Luna.tr.srt": a translation (the extra addon's own subtitle, English first, else the translator's source).
// SUBS_SECOND_TRACK: free (default) = a second file only from a second ready Turkish subtitle, at most one
//   translation per video, and only when there is no ready Turkish one; always = if there is no second ready
//   Turkish subtitle, translate one (from the translator's own source); off = one Turkish file per video.
// SUBS_EXTRA_TITLE (default Subtito), SUBS_TRANSLATED_TITLE (default Luna): the title part of the file names.
// Existing Turkish files are never replaced, and count toward the two.

const path = require('path');
const crypto = require('crypto');
const { request, redact } = require('./http');
const deluge = require('./deluge');
const filebrowser = require('./filebrowser');
const prowlarr = require('./prowlarr');
const { pickFile, episodeMatch } = require('./select');
const sync = require('./sync');
const extra = require('./extra');

// How often the addon may look for a torrent of a title it has no entry for (see ensure()).
const DETECT_MS = parseInt(process.env.SUBS_DETECT_MS, 10) || 600000;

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

// "Film.2024.1080p.mkv" -> "Film.2024.1080p.tr.srt", with a title: "Film.2024.1080p.Subtito.tr.srt"
function sidecarName(videoName, title) {
  return `${videoName.replace(/\.[^./]+$/, '')}${title ? `.${title}` : ''}.${SUFFIX}.srt`;
}

// The Turkish subtitle files next to a video (names in lower case).
function turkishNames(names, videoName) {
  const base = videoName.replace(/\.[^./]+$/, '').toLowerCase();
  return names.map((n) => n.toLowerCase()).filter((l) => {
    if (!l.startsWith(base + '.') || !/\.(srt|ass|ssa|vtt|sub)$/.test(l)) return false;
    const tagsPart = l.slice(base.length + 1).replace(/\.(srt|ass|ssa|vtt|sub)$/, '');
    return tagsPart.split('.').some((t) => TURKISH.includes(t));
  });
}

function hasTurkish(names, videoName) {
  return turkishNames(names, videoName).length > 0;
}

function secondTrack() {
  const v = String(process.env.SUBS_SECOND_TRACK || 'free').trim().toLowerCase();
  return ['always', 'off'].includes(v) ? v : 'free';
}
// A title for a file name: letters and digits only (Jellyfin reads dots as separators).
const titleOf = (v, d) => String(v || '').replace(/[^A-Za-z0-9]/g, '') || d;
const extraTitle = () => titleOf(process.env.SUBS_EXTRA_TITLE, 'Subtito');
const translatedTitle = () => titleOf(process.env.SUBS_TRANSLATED_TITLE, 'Luna');

// How the player shows a Turkish file this addon wrote: the title says which one it is (the extra addon's ready
// Turkish one, its second one, or our own translation). Uses the same titles as the file names above.
// With the model that made an extra addon's AI translation (e.g. "GPT-6 Luna"), the title names it instead of
// the plain number: "Türkçe (senkronlu, Subtito · GPT-6 Luna)".
// synced false: the file could not be lined up with the video, and its title says so ("senkronsuz").
function labelOf(name, model, synced = true) {
  const n = String(name).toLowerCase();
  const x = extraTitle();
  const t = translatedTitle();
  const tag = (v) => 'synced-' + v.toLowerCase();
  const mo = String(model || '').trim();
  const s = synced === false ? 'senkronsuz' : 'senkronlu';
  if (n.includes(`.${x.toLowerCase()}2.`)) return { title: `Türkçe (${s}, ${x} ${mo ? `· ${mo}` : '2'})`, id: `seedbox-${tag(x)}2` };
  if (n.includes(`.${x.toLowerCase()}.`)) return { title: `Türkçe (${s}, ${x}${mo ? ` · ${mo}` : ''})`, id: `seedbox-${tag(x)}` };
  if (n.includes(`.${t.toLowerCase()}.`)) return { title: `Türkçe (${s}, ${t})`, id: `seedbox-${tag(t)}` };
  return { title: `Türkçe (${s})`, id: 'seedbox-synced' };
}

// A release name in a form that compares across sites: Prowlarr's title and Deluge's torrent name differ in
// dots, spaces, case and sometimes a file extension.
function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\.(mkv|mp4|avi|m4v|ts|torrent)$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// The same id the stream list keeps a search result under (server.js), so a torrent added through this addon
// is found by its result even when the tracker gave no infohash.
const refFor = (row) => crypto.createHash('sha1').update(String(row.guid)).digest('hex').slice(0, 20);

class Subs {
  constructor(store, logError) {
    this.store = store;
    this.logError = logError || (() => {});
    this.jobs(); // a store from an older version may have no subtitle list yet
    this.retryNoMatch(); // a newer version may find the video now (e.g. a pack naming episodes EP01)
    this.retryNoTools(); // written unsynced because ffmpeg/alass did not answer: do them again where the files are gone
    this.recent = []; // last results, for /status
    this.running = null; // the pass in progress
    this.timer = null;
  }

  // The remembered videos by torrent hash (created when the store has none, e.g. a fresh or older state file).
  jobs() {
    const d = this.store.data;
    if (!d.subs || typeof d.subs !== 'object') d.subs = {};
    return d.subs;
  }

  // Videos whose file could not be picked from the torrent were closed for good. Open them again (once per
  // start), so a fix in the file picking (or a moved/renamed file) gets them their subtitle without a replay.
  // Returns how many were opened.
  retryNoMatch() {
    let n = 0;
    for (const e of Object.values(this.jobs())) {
      let opened = false;
      for (const m of Object.values((e && e.metas) || {})) {
        if (m && /^no matching video file/.test(m.result || '')) {
          Object.assign(m, { result: '', tries: 0, next: 0 });
          opened = true;
          n++;
        }
      }
      // An old entry must not be given up at once as "download not finished in time": allow one more day.
      if (opened) e.since = Math.max(e.since || 0, Date.now() - (GIVE_UP_DAYS - 1) * 86400e3);
    }
    if (n) this.store.save();
    return n;
  }

  // Videos whose files were written unsynced only because the sync tools did not answer (e.g. a busy box):
  // open them again (once per start). Where those files are still there nothing changes ("already there");
  // where they were moved away, synced ones are written. Returns how many were opened.
  retryNoTools() {
    let n = 0;
    for (const e of Object.values(this.jobs())) {
      for (const m of Object.values((e && e.metas) || {})) {
        if (m && /not synced: [^)]*not installed/.test(m.result || '')) {
          // Keep knowing which files are unsynced (their title says so) until synced ones replace them.
          if (m.video) {
            m.unsynced = m.unsynced || {};
            const re = /(?:^|; )(?:([A-Za-z0-9]+): )?written[^;]*not synced/g;
            let hit;
            while ((hit = re.exec(m.result))) m.unsynced[sidecarName(m.video, hit[1] || '').toLowerCase()] = true;
          }
          Object.assign(m, { result: '', tries: 0, next: 0 });
          n++;
        }
      }
    }
    if (n) this.store.save();
    return n;
  }

  // A video the user picked: remember it so its subtitle is written once the download is done.
  // played: it was really played (not only found by ensure()); the subtitle list then serves this torrent's
  // files when more than one release of the same episode is on the seedbox.
  want(hash, meta, played = true) {
    if (!enabled() || !hash || !meta || !meta.imdb) return;
    const all = this.jobs();
    const e = all[hash] || (all[hash] = { metas: {}, since: Date.now() });
    const k = metaKey(meta);
    if (played) {
      e.played = e.played || {};
      e.played[k] = Date.now();
      this.store.save();
    }
    const old = e.metas[k];
    if (old) {
      // The file could not be picked last time (e.g. before a fix in the file picking): try again on this play.
      if (/^no matching video file/.test(old.result || '')) {
        Object.assign(old, { result: '', tries: 0, next: 0 });
        this.store.save();
        setImmediate(() => this.tick());
        return;
      }
      // Done before the extra subtitle addon was set up: look once more, so its Turkish files can be added
      // (existing files stay as they are).
      // Not when the old file already is the extra addon's ready Turkish one (older versions named it .tr.srt).
      if (old.result && old.v !== 2 && extra.enabled() && !/^(gave up|torrent gone|no matching)/.test(old.result) && !/\(Turkish\)/.test(old.result)) {
        Object.assign(old, { result: '', tries: 0, next: 0 });
        this.store.save();
        setImmediate(() => this.tick());
      }
      return;
    }
    e.metas[k] = { type: meta.type, imdb: meta.imdb, season: meta.season, episode: meta.episode, tries: 0, next: 0, result: '' };
    this.store.save();
    setImmediate(() => this.tick());
  }

  note(name, result) {
    this.recent.unshift({ at: new Date().toISOString(), file: name, result });
    this.recent.length = Math.min(this.recent.length, 20);
    console.log(`subtitle ${result}: ${name}`);
  }

  // The Turkish subtitle files already written next to a video the user played: [{ name, path }] with Filebrowser
  // paths. The addon's subtitle list serves these, so a player shows the synced file instead of the subtitle
  // addon's own (unsynced) one. Empty when nothing was written yet.
  // filename: the video file the player asked for, when it says (Stremio's subtitle request "extra").
  // With more than one release of the same episode on the seedbox, the files of the one that is playing are
  // served: the release whose video has that file name, else the one played last, else the newest entry.
  // (Serving another release's files gave subtitles synced to another cut, minutes off.)
  async sidecars(meta, filename = '') {
    if (!meta || !meta.imdb) return [];
    const key = metaKey(meta);
    const all = this.jobs();
    const hashes = Object.keys(all).filter((h) => all[h] && all[h].metas && all[h].metas[key]);
    if (!hashes.length) return [];
    const want = normName(String(filename || '').split('/').pop());
    const rank = (h) => {
      const e = all[h];
      const m = e.metas[key] || {};
      const named = want && m.video && normName(m.video) === want ? 1 : 0;
      return [named, (e.played && e.played[key]) || 0, e.since || 0];
    };
    hashes.sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i] - ra[i];
      return 0;
    });
    for (const hash of hashes) {
      const out = await this.sidecarsOf(hash, meta, key);
      if (out.length) return out;
    }
    return [];
  }

  async sidecarsOf(hash, meta, key) {
    const all = this.jobs();
    const m = (all[hash].metas || {})[key] || {};

    // The folders worth looking in: where Deluge says the video is now, and where the .srt files were written
    // (the torrent may be gone from Deluge, or the video moved after it finished). The first folder that has
    // Turkish files for the video wins.
    const cands = [];
    const st = await deluge.status(hash).catch(() => null);
    if (st && (st.progress >= 100 || st.is_finished)) {
      const file = pickFile(st.files, meta);
      if (file) {
        const diskPath = `${String(st.save_path).replace(/\/$/, '')}/${file.path}`;
        const fbPath = await filebrowser.resolvePath(diskPath).catch(() => '');
        if (fbPath) cands.push({ dir: path.posix.dirname(fbPath), videoName: file.path.split('/').pop() });
      }
    }
    if (m.dir && m.video) cands.push({ dir: m.dir, videoName: m.video });

    for (const c of cands) {
      const names = await filebrowser.listDir(c.dir);
      if (names === null) continue;
      const files = turkishNames(names, c.videoName)
        .map((l) => names.find((n) => n.toLowerCase() === l))
        .filter(Boolean);
      if (files.length) {
        const models = m.models || {};
        const unsynced = m.unsynced || {};
        // Files written by an older version have no mark: their result line still says "not synced".
        const base = c.videoName.replace(/\.[^./]+$/, '');
        const saidUnsynced = (name) => {
          const tag = name.slice(base.length + 1).replace(/\.[^.]+\.srt$/i, '');
          const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`(^|; )${tag ? `${esc}: ` : ''}written[^;]*not synced`, 'i').test(m.result || '');
        };
        const out = files.map((name) => ({ name, path: path.posix.join(c.dir, name), model: models[name.toLowerCase()] || '', synced: !unsynced[name.toLowerCase()] && !saidUnsynced(name) }));
        this.findModels(m, meta, out);
        return out;
      }
    }
    return [];
  }

  // Files from the extra addon written before the model was noted (or by an older version): find which of its
  // AI translations each one is, by comparing the lines (the synced copy has other times), in the background
  // and at most once every 6 hours per video. The next subtitle list shows the model.
  findModels(m, meta, files) {
    const x = extraTitle().toLowerCase();
    const open = files.filter((f) => !f.model && new RegExp(`\\.${x}2?\\.`).test(f.name.toLowerCase()));
    if (!open.length || !extra.enabled() || Date.now() - (m.modelsAt || 0) < 6 * 3600e3) return;
    m.modelsAt = Date.now();
    (async () => {
      const ai = (await extra.list(meta.type, stremioId(meta), '')).filter((s) => extra.modelOf(s));
      if (!ai.length) return;
      const theirs = [];
      for (const s of ai.slice(0, 4)) {
        const srt = await extra.turkishAll([s], 1);
        if (srt[0]) theirs.push({ text: extra.cueText(srt[0]), model: extra.modelOf(s) });
      }
      let found = 0;
      for (const f of open) {
        const res = await filebrowser.rawAt(f.path);
        if (res.status !== 200) continue;
        const mine = extra.cueText(await res.text());
        const hit = mine && theirs.find((t) => t.text === mine);
        if (hit) {
          m.models = m.models || {};
          m.models[f.name.toLowerCase()] = hit.model;
          found++;
        }
      }
      if (found) this.store.save();
    })().catch((err) => this.logError('subtitle', err));
  }

  // A title the player asked subtitles for (it was opened, whatever stream it came from): if a finished torrent
  // of it is on the seedbox, remember it like a play would, so its Turkish file is written. A Prowlarr search
  // runs at most once every DETECT_MS per title, and only while the addon has no entry for it at all.
  // The subtitle list does not wait for this (see server.js): a slow tracker must not hold the player up.
  // A search result is matched to a Deluge torrent by its infohash, else by the hash the addon noted when it
  // added that result, else by the release name (private trackers often give no infohash in search results).
  async ensure(meta) {
    if (!enabled() || !meta || !meta.imdb) return;
    const k = metaKey(meta);
    const all = this.jobs();
    const known = Object.keys(all).some((h) => all[h] && all[h].metas && all[h].metas[k]);
    if (known) return;
    const now = Date.now();
    this.detected = this.detected || {};
    // Forget titles whose wait is over, so the list does not grow with every title ever opened.
    for (const [key, at] of Object.entries(this.detected)) if (now - at >= DETECT_MS) delete this.detected[key];
    if (this.detected[k]) return;
    this.detected[k] = now;
    try {
      let rows = await prowlarr.search(meta);
      if (meta.type === 'series') rows = rows.filter((r) => episodeMatch(r.title, meta.season, meta.episode));
      if (!rows.length) return;
      const torrents = (await deluge.allTorrents()) || {};
      const done = (t) => t && (t.progress >= 100 || t.is_finished);
      const byName = {};
      for (const [h, t] of Object.entries(torrents)) {
        const n = normName(t && t.name);
        if (n && done(t) && !byName[n]) byName[n] = h;
      }
      for (const r of rows) {
        const noted = this.store.getHash ? this.store.getHash(refFor(r)) : '';
        const hash = [r.infoHash, noted].find((h) => h && done(torrents[h])) || byName[normName(r.title)];
        if (hash) {
          this.want(hash, meta, false);
          return;
        }
      }
    } catch (err) {
      this.logError('detect', err);
    }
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
    for (const e of Object.values(this.jobs())) for (const m of Object.values(e.metas)) if (!m.result) n++;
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
    const all = this.jobs();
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
      const r = await this.tracks(m, videoName, file.size, dir, names, diskPath);
      if (r.retry) {
        if (r.note) this.note(videoName, r.note);
        return this.retryLater(m, r.retry);
      }
      m.result = r.result;
      m.v = 2;
      m.dir = dir; // where the .srt files went: the torrent is often removed from Deluge later
      m.video = videoName;
      this.note(videoName, m.result);
      this.store.save();
    } catch (err) {
      this.logError('subtitle', err);
      this.retryLater(m, redact(err.message));
    }
  }

  // Decide which Turkish files a video gets, fetch and write them. Returns { result } or { retry, note }.
  async tracks(m, videoName, size, dir, names, diskPath) {
    const ex = extra.enabled();
    const mode = secondTrack();
    const cap = ex && mode !== 'off' ? 2 : 1;
    const existing = turkishNames(names, videoName);
    const s1 = sidecarName(videoName, extraTitle());
    const s2 = sidecarName(videoName, `${extraTitle()}2`);
    const ln = ex ? sidecarName(videoName, translatedTitle()) : sidecarName(videoName);
    const has = (n) => existing.includes(n.toLowerCase());
    // A Turkish file that is not one of the extra addon's counts as the translated one (older files included).
    const hasTranslated = existing.some((n) => n !== s1.toLowerCase() && n !== s2.toLowerCase());
    let count = existing.length;
    if (count >= cap) return { result: 'already there' };

    const extraPart = encodeURIComponent(`filename=${encodeURIComponent(videoName)}${size ? `&videoSize=${size}` : ''}`);
    const plan = [];
    let extraSubs = [];
    let extraDown = false;
    let extraPending = false; // the addon listed Turkish, but none of it was ready yet
    if (ex) {
      try {
        extraSubs = await extra.list(m.type, stremioId(m), extraPart);
        const ready = await extra.turkishAllInfo(extraSubs, 2);
        if (!ready.length && extraSubs.some((x) => extra.isTurkish(x.lang))) extraPending = true;
        const via = ` from ${extra.host()} (Turkish)`;
        for (const [name, r] of [[s1, ready[0]], [s2, ready[1]]]) {
          if (r && !has(name) && count < cap) {
            plan.push({ name, srt: r.srt, via, model: r.model });
            count++;
          }
        }
      } catch (err) {
        extraDown = true;
        this.logError('subtitle', err); // the message names the host only
      }
    }
    // A translation: when there is no Turkish file at all, or as the second one when that is set to "always".
    const wantTranslation = !hasTranslated && count < cap && (count === 0 || mode === 'always');
    if (wantTranslation && count === 0 && m.tries < 2 && (extraDown || extraPending)) {
      // Its ready Turkish would cost nothing: wait for it (a translation is only made once it never comes).
      return { retry: extraPending ? `${extra.host()} Turkish is still being made` : `${extra.host()} did not answer` };
    }

    const written = [];
    let prep = null;
    // Sync first: when the video cannot be read for it right now (tools not answering on a busy box, the file
    // not readable yet ...), write nothing and try again later, so no unsynced file is left behind by a passing
    // problem. Only on the last try, or when the video has nothing to sync to, is a file written unsynced, and
    // its title then says "senkronsuz".
    if (sync.enabled() && (plan.length || wantTranslation)) {
      prep = await sync.prepare(await filebrowser.rawSource(diskPath));
      const lasting = !prep.ok && /no sound and no text subtitle/.test(prep.why || '');
      if (!prep.ok && !lasting && m.tries < RETRY_MS.length) {
        return { retry: `sync not possible yet (${prep.why})`, note: `not yet (sync not possible yet: ${prep.why})` };
      }
    }
    const write = async (name, srt, via, model) => {
      let text = srt;
      let how = '';
      let synced = true;
      if (sync.enabled()) {
        const r = await sync.align(prep, srt);
        if (r.srt) {
          text = r.srt;
          how = ` (synced to ${r.ref}, ${r.shiftMs >= 0 ? '+' : ''}${(r.shiftMs / 1000).toFixed(1)} s${r.score ? `, ${r.score}` : ''})`;
        } else {
          how = ` (not synced: ${r.why})`;
          synced = false;
        }
      }
      const out = await filebrowser.upload(path.posix.join(dir, name), Buffer.from(text, 'utf8'));
      if (model && out !== 'exists') {
        m.models = m.models || {};
        m.models[name.toLowerCase()] = model; // for the player's subtitle menu (labelOf)
      }
      if (!synced && out !== 'exists') {
        m.unsynced = m.unsynced || {};
        m.unsynced[name.toLowerCase()] = true; // labelOf says "senkronsuz"
      } else if (synced && out !== 'exists' && m.unsynced) {
        delete m.unsynced[name.toLowerCase()];
      }
      const label = ex ? `${name.slice(videoName.replace(/\.[^./]+$/, '').length + 1).replace(/\.[^.]+\.srt$/, '')}: ` : '';
      written.push(out === 'exists' ? `${label}already there` : `${label}written${via}${how}`);
    };
    try {
      for (const t of plan) await write(t.name, t.srt, t.via, t.model);
      if (wantTranslation) {
        // As the only file: the extra addon's own subtitle first. As a second file: the translator's source first.
        const got = await this.translation(m, extraPart, extraSubs, count === 0 ? 'extra' : 'translator');
        if (!got.srt) {
          if (written.length) return { retry: got.why, note: `${written.join('; ')}; translation not yet (${got.why})` };
          return { retry: got.why, note: `not yet (${got.why})` };
        }
        await write(ln, got.srt, got.via);
      }
    } finally {
      if (prep && prep.close) prep.close();
    }
    if (!written.length) return { retry: 'no source subtitle for this title', note: 'not yet (no source subtitle for this title)' };
    return { result: written.join('; ') };
  }

  // A complete Turkish translation from the translator addon. Its source: the extra addon's own subtitle
  // (English first) or the translator's own source (asked like a player asks: with the file name, so it picks a
  // subtitle in sync), in the order given. Returns { srt, via } or { srt: '', why }.
  async translation(m, extraPart, extraSubs, first) {
    const base = translatorBase();
    const fromExtra = async () => {
      if (!extraSubs.length) return null;
      const src = await extra.source(extraSubs);
      return src ? { url: `${base}/translate/std/${Buffer.from(extra.keep(src)).toString('base64url')}.srt`, via: ` (translated from ${extra.host()})` } : null;
    };
    const fromTranslator = async () => {
      // 90 s: a translator on a free host may first have to wake up.
      const res = await request(`${base}/subtitles/${m.type}/${stremioId(m)}/${extraPart}.json`, { timeout: 90000 });
      if (!res.ok) throw new Error(`translator list ${res.status}`);
      const list = (await res.json()).subtitles || [];
      const hit = list.find((s) => s && s.url && /\/translate\//.test(s.url));
      if (!hit) return null;
      // The translator writes links with its public address; use the address we reach it at instead.
      const u = new URL(hit.url);
      return { url: base + u.pathname.slice(u.pathname.indexOf('/translate/')) + u.search, via: '' };
    };
    const order = first === 'translator' ? [fromTranslator, fromExtra] : [fromExtra, fromTranslator];
    let pick = null;
    for (const f of order) {
      try {
        pick = await f();
      } catch (err) {
        if (f === fromTranslator) throw err;
        this.logError('subtitle', err); // extra addon: host only
      }
      if (pick) break;
    }
    if (!pick) return { srt: '', why: 'no source subtitle for this title' };
    const sub = await request(pick.url, { timeout: TRANSLATE_TIMEOUT_MS });
    if (!sub.ok) throw new Error(`translator subtitle ${sub.status}`);
    const text = await sub.text();
    // A finished translation is cacheable; a partial one or an error message comes with no-store.
    const complete = /max-age=[1-9]/.test(sub.headers.get('cache-control') || '');
    if (!complete) return { srt: '', why: 'translation still running or failed' };
    if (!/-->/.test(text)) return { srt: '', why: 'answer is not a subtitle' };
    return { srt: text, via: pick.via };
  }

  async check() {
    if (!enabled()) return { enabled: false };
    const out = { enabled: true, suffix: `.${SUFFIX}.srt` };
    if (extra.enabled()) out.secondTrack = secondTrack();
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

module.exports = { Subs, sidecarName, hasTurkish, turkishNames, enabled, labelOf, normName, refFor };
