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

test('season pack whose files name only the episode (EP01, E01, " - 01", 第1話)', () => {
  const { packEpisodeNumber } = require('../src/select');
  const dir = '[MagicStar] Hanzaisha [WEBDL] [1080p] [AMZN]';
  const files = [1, 2, 3, 10].map((n) => ({ path: `${dir}/[MagicStar] Hanzaisha EP${String(n).padStart(2, '0')} [WEBDL] [1080p] [AMZN].mkv`, size: 1000 + n }));
  assert.strictEqual(pickFile(files, { type: 'series', season: 1, episode: 1 }).path, files[0].path);
  assert.strictEqual(pickFile(files, { type: 'series', season: 1, episode: 10 }).path, files[3].path);
  assert.strictEqual(pickFile(files, { type: 'series', season: 1, episode: 5 }), null);
  assert.strictEqual(packEpisodeNumber('Show.E07.1080p.WEB-DL.H.264.mkv'), 7);
  assert.strictEqual(packEpisodeNumber('Show Episode 3 [1080p].mp4'), 3);
  assert.strictEqual(packEpisodeNumber('[Group] Show - 04 [1080p].mkv'), 4);
  assert.strictEqual(packEpisodeNumber('ドラマ 第12話.mkv'), 12);
  assert.strictEqual(packEpisodeNumber('드라마 5화.mkv'), 5);
  // Nothing that is only a resolution, codec, audio or year counts as an episode.
  assert.strictEqual(packEpisodeNumber('Film.2026.1080p.AMZN.WEB-DL.DD+.2.0.H.264-MagicStar.mkv'), null);
  assert.strictEqual(packEpisodeNumber('Show.2026.1080p.E-AC3.x265.mkv'), null);
  // Names with a season marker still go through the season-aware matcher only.
  assert.strictEqual(packEpisodeNumber('Show.S02E01.mkv'), null);
});

test('episodeMatch: resolution after the episode is not a range (S01E01 1080p is episode 1 only)', () => {
  assert.strictEqual(episodeMatch('Kidnap Game S01E01 1080p FOD WEB-DL AAC 2.0 H.264-MagicStar', 1, 2), null);
  assert.strictEqual(episodeMatch('Kidnap Game S01E01 1080p FOD WEB-DL AAC 2.0 H.264-MagicStar', 1, 1), 'episode');
  assert.strictEqual(episodeMatch('Show S01E01 720p', 1, 7), null);
  assert.strictEqual(episodeMatch('Show.S01E01-04.1080p', 1, 3), 'episode');
  assert.strictEqual(episodeMatch('Show.S01E01E02.1080p', 1, 2), 'episode');
  assert.strictEqual(episodeMatch('Show.S01E01 - E03.1080p', 1, 3), 'episode');
  assert.strictEqual(episodeMatch('Show.S01E05-1080p', 1, 6), null);
});

test('pickFile: a single file that names another episode is not played', () => {
  const meta = { type: 'series', season: 1, episode: 2 };
  assert.strictEqual(pickFile([{ path: 'Kidnap Game S01E01 1080p.mkv', size: 9 }], meta), null);
  assert.strictEqual(pickFile([{ path: 'kiDnap.GAME.EP01.1080p.mkv', size: 9 }], meta), null);
  assert.strictEqual(pickFile([{ path: 'kiDnap.GAME.EP02.1080p.mkv', size: 9 }], meta).path, 'kiDnap.GAME.EP02.1080p.mkv');
  assert.strictEqual(pickFile([{ path: 'movie-file.mkv', size: 9 }], meta).path, 'movie-file.mkv');
});
