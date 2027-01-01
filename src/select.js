'use strict';

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|ts|m2ts|webm|wmv)$/i;

function quality(title) {
  const t = title.toLowerCase();
  if (/2160p|\b4k\b|uhd/.test(t)) return '4K';
  if (/1080p/.test(t)) return '1080p';
  if (/720p/.test(t)) return '720p';
  if (/480p|576p|dvdrip|sd\b/.test(t)) return 'SD';
  return '';
}

function tags(title) {
  const out = [];
  if (/\b(dv|dovi|dolby.?vision)\b/i.test(title)) out.push('DV');
  if (/hdr10\+|hdr10plus/i.test(title)) out.push('HDR10+');
  else if (/\bhdr\b|hdr10/i.test(title)) out.push('HDR');
  if (/remux/i.test(title)) out.push('REMUX');
  if (/(x265|h\.?265|hevc)/i.test(title)) out.push('HEVC');
  if (/\b(atmos)\b/i.test(title)) out.push('Atmos');
  return out;
}

// For a series release: does it hold this episode? 'episode' | 'pack' | null
function episodeMatch(title, season, episode) {
  const s = Number(season);
  const e = Number(episode);
  // A range needs a dash or a second E (S01E01-E04, S01E01-04, S01E01E02): "S01E01 1080p" is episode 1 only.
  const re = /s(\d{1,2})[ ._-]?e(\d{1,3})(?:[ ._]?-[ ._]?e?(\d{1,3})(?![\dp])|e(\d{1,3})(?![\dp]))?/gi;
  let m;
  let sawEpisode = false;
  while ((m = re.exec(title))) {
    sawEpisode = true;
    const ms = Number(m[1]);
    const from = Number(m[2]);
    const end = m[3] || m[4];
    const to = end && Number(end) >= from ? Number(end) : from;
    if (ms === s && e >= from && e <= to) return 'episode';
  }
  const alt = /(\d{1,2})x(\d{2,3})/i.exec(title);
  if (!sawEpisode && alt) return Number(alt[1]) === s && Number(alt[2]) === e ? 'episode' : null;
  if (sawEpisode) return null;
  const pack = /\bs(\d{1,2})\b|season[ ._-]?(\d{1,2})|sezon[ ._-]?(\d{1,2})/i.exec(title);
  if (pack && Number(pack[1] || pack[2] || pack[3]) === s) return 'pack';
  if (/complete|tum.?sezon/i.test(title)) return 'pack';
  return null;
}

// Episode number in a file name inside a season pack that names episodes without the season,
// e.g. "Show EP01 [1080p].mkv", "Show.E01.mkv", "Show Episode 1.mkv", "Show - 01 [1080p].mkv",
// "第1話", "1화". Returns the number, or null when the name shows none (or a season marker).
function packEpisodeNumber(name) {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '');
  if (/s\d{1,2}[ ._-]?e\d{1,3}/i.test(base) || /\d{1,2}x\d{2,3}/i.test(base)) return null;
  const m =
    /(?:^|[^a-z0-9])(?:ep(?:isode)?|e)[ ._-]?(\d{1,3})(?![0-9p])/i.exec(base) ||
    /第\s*(\d{1,3})\s*[話话集回]/.exec(base) ||
    /(?:^|[^0-9])(\d{1,3})\s*화/.exec(base) ||
    /\s-\s(\d{1,3})(?=$|[\s.\[(_v])/i.exec(base);
  return m ? Number(m[1]) : null;
}

// Pick the file to play from a finished torrent's file list (Deluge 'files' field).
function pickFile(files, meta) {
  const vids = (files || []).filter((f) => VIDEO_EXT.test(f.path) && !/sample|trailer|extras?\//i.test(f.path));
  if (!vids.length) return null;
  if (meta.type === 'series') {
    const fileName = (f) => f.path.split('/').pop();
    const hit = vids.filter((f) => episodeMatch(fileName(f), meta.season, meta.episode) === 'episode');
    if (hit.length) return hit.sort((a, b) => b.size - a.size)[0];
    // A season pack whose files name only the episode (EP01, E01, " - 01", 第1話 ...).
    const byNumber = vids.filter((f) => packEpisodeNumber(fileName(f)) === Number(meta.episode));
    if (byNumber.length) return byNumber.sort((a, b) => b.size - a.size)[0];
    if (vids.length > 1) return null; // a pack without this episode: don't play the wrong one
    // One file that names another episode (S01E01, EP01 ...): don't play it for this one.
    const name = fileName(vids[0]);
    if (vids.length === 1 && (/s\d{1,2}[ ._-]?e\d{1,3}/i.test(name) || packEpisodeNumber(name) !== null)) return null;
  }
  return vids.sort((a, b) => b.size - a.size)[0];
}

function humanSize(bytes) {
  if (!bytes) return '?';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function rankScore(item) {
  const q = { '4K': 4, '1080p': 3, '720p': 2, SD: 1, '': 0 }[quality(item.title)];
  return (item.ready ? 1e6 : 0) + (item.kind === 'episode' ? 1e5 : 0) + q * 1e4 + Math.min(item.seeders, 9999);
}

module.exports = { quality, tags, episodeMatch, packEpisodeNumber, pickFile, humanSize, rankScore, VIDEO_EXT };
