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
  const re = /s(\d{1,2})[ ._-]?e(\d{1,3})(?:[ ._-]?-?e?(\d{1,3}))?/gi;
  let m;
  let sawEpisode = false;
  while ((m = re.exec(title))) {
    sawEpisode = true;
    const ms = Number(m[1]);
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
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

// Pick the file to play from a finished torrent's file list (Deluge 'files' field).
function pickFile(files, meta) {
  const vids = (files || []).filter((f) => VIDEO_EXT.test(f.path) && !/sample|trailer|extras?\//i.test(f.path));
  if (!vids.length) return null;
  if (meta.type === 'series') {
    const hit = vids.filter((f) => episodeMatch(f.path.split('/').pop(), meta.season, meta.episode) === 'episode');
    if (hit.length) return hit.sort((a, b) => b.size - a.size)[0];
    if (vids.length > 1) return null; // a pack without this episode: don't play the wrong one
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

module.exports = { quality, tags, episodeMatch, pickFile, humanSize, rankScore, VIDEO_EXT };
