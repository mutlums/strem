'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { episodeMatch, pickFile, quality } = require('../src/select');
const { infoHash, magnetHash } = require('../src/torrent');
const crypto = require('crypto');

test('episode matching', () => {
  assert.strictEqual(episodeMatch('Show.S01E02.1080p.WEB-DL', 1, 2), 'episode');
  assert.strictEqual(episodeMatch('Show.S01E03.1080p', 1, 2), null);
  assert.strictEqual(episodeMatch('Show.S01E01-E04.720p', 1, 2), 'episode');
  assert.strictEqual(episodeMatch('Show.S01.COMPLETE.2160p', 1, 2), 'pack');
  assert.strictEqual(episodeMatch('Show.S02.1080p', 1, 2), null);
  assert.strictEqual(episodeMatch('Show 1x02 HDTV', 1, 2), 'episode');
});

test('quality', () => {
  assert.strictEqual(quality('Film.2024.2160p.UHD.BluRay'), '4K');
  assert.strictEqual(quality('Film.2024.1080p'), '1080p');
});

test('pickFile: movie takes biggest video, skips sample', () => {
  const f = pickFile([
    { path: 'Film/Sample/sample.mkv', size: 50 },
    { path: 'Film/Film.mkv', size: 9000 },
    { path: 'Film/Film.nfo', size: 1 },
  ], { type: 'movie' });
  assert.strictEqual(f.path, 'Film/Film.mkv');
});

test('pickFile: season pack takes the right episode, refuses a pack without it', () => {
  const files = [
    { path: 'S/Show.S01E01.mkv', size: 100 },
    { path: 'S/Show.S01E02.mkv', size: 90 },
  ];
  assert.strictEqual(pickFile(files, { type: 'series', season: 1, episode: 2 }).path, 'S/Show.S01E02.mkv');
  assert.strictEqual(pickFile(files, { type: 'series', season: 1, episode: 5 }), null);
});

test('infohash from .torrent and magnet', () => {
  const info = 'd6:lengthi5e4:name5:a.mkv12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae';
  const torrent = Buffer.from(`d8:announce14:http://t/annou4:info${info}e`);
  const want = crypto.createHash('sha1').update(info).digest('hex');
  assert.strictEqual(infoHash(torrent), want);
  assert.strictEqual(magnetHash(`magnet:?xt=urn:btih:${want.toUpperCase()}&dn=x`), want);
});

test('seedbox disk path -> Filebrowser path', () => {
  const { toFilebrowserPath } = require('../src/filebrowser');
  const roots = ['apps', 'media', 'torrents'];
  assert.strictEqual(toFilebrowserPath('/home/hd1/u//torrents/completed/Film/Film.mkv', roots), '/torrents/completed/Film/Film.mkv');
  assert.strictEqual(toFilebrowserPath('/home/u/other/Film.mkv', roots), '/home/u/other/Film.mkv');
});
