'use strict';

const fs = require('fs');
const path = require('path');

// Small JSON file: search results we listed (ref -> item) and which torrent each one became (ref -> hash).
// It holds Prowlarr download links (with the Prowlarr key), so it stays on the server, mode 600.

class Store {
  constructor(file) {
    this.file = file;
    this.data = { refs: {}, hashes: {}, adds: [], subs: {} };
    try {
      if (file && fs.existsSync(file)) this.data = { ...this.data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      /* start empty */
    }
    this.timer = null;
  }

  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.prune();
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    }, 500);
  }

  prune() {
    const keep = Date.now() - 30 * 24 * 3600e3;
    for (const [ref, item] of Object.entries(this.data.refs)) {
      if ((item.seen || 0) < keep && !this.data.hashes[ref]) delete this.data.refs[ref];
    }
    this.data.adds = this.data.adds.filter((t) => t > Date.now() - 24 * 3600e3);
    // Subtitle jobs: forget finished ones after 30 days.
    for (const [hash, e] of Object.entries(this.data.subs || {})) {
      if ((e.since || 0) < keep && Object.values(e.metas || {}).every((m) => m.result)) delete this.data.subs[hash];
    }
  }

  putRef(ref, item) {
    this.data.refs[ref] = { ...item, seen: Date.now() };
    this.save();
  }

  getRef(ref) {
    return this.data.refs[ref] || null;
  }

  setHash(ref, hash) {
    this.data.hashes[ref] = hash;
    this.save();
  }

  getHash(ref) {
    return this.data.hashes[ref] || '';
  }

  noteAdd() {
    this.data.adds.push(Date.now());
    this.save();
  }

  addsInLastHour() {
    const since = Date.now() - 3600e3;
    return this.data.adds.filter((t) => t > since).length;
  }
}

module.exports = { Store };
