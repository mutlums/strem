'use strict';

const { request, redact } = require('./http');

// Prowlarr search. Uses Prowlarr's ID tokens first ({ImdbId:..}{Season:..}{Episode:..});
// if the tracker gives nothing for the ID, falls back to a title search.

function cfg() {
  return {
    url: (process.env.PROWLARR_URL || '').replace(/\/$/, ''),
    key: process.env.PROWLARR_API_KEY || '',
    // Comma separated indexer ids. Empty = only the private torrent indexers (found automatically).
    // "all" = every indexer.
    indexerIds: (process.env.PROWLARR_INDEXER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

let privateCache = { ids: null, until: 0 };

// Ids of the enabled private torrent indexers. Empty list (= all indexers) if Prowlarr can't say.
async function privateIndexerIds() {
  if (privateCache.ids && privateCache.until > Date.now()) return privateCache.ids;
  const c = cfg();
  let ids = [];
  try {
    const res = await request(`${c.url}/api/v1/indexer`, { headers: { 'X-Api-Key': c.key, Accept: 'application/json' } });
    if (res.ok) {
      const list = await res.json();
      ids = (Array.isArray(list) ? list : [])
        .filter((i) => i.enable && i.privacy === 'private' && (i.protocol || 'torrent') === 'torrent')
        .map((i) => String(i.id));
    }
  } catch {
    ids = [];
  }
  privateCache = { ids, until: Date.now() + 3600e3 };
  return ids;
}

async function indexerIds() {
  const c = cfg();
  if (c.indexerIds.length === 1 && c.indexerIds[0].toLowerCase() === 'all') return [];
  if (c.indexerIds.length) return c.indexerIds;
  return privateIndexerIds();
}

function searchParams({ query, type, indexerIds }) {
  const p = new URLSearchParams();
  p.set('query', query);
  p.set('type', type);
  p.set('limit', '100');
  for (const id of indexerIds) p.append('indexerIds', id);
  if (type === 'movie') p.append('categories', '2000');
  if (type === 'tvsearch') p.append('categories', '5000');
  return p;
}

async function rawSearch(params) {
  const c = cfg();
  const res = await request(`${c.url}/api/v1/search?${params}`, {
    headers: { 'X-Api-Key': c.key, Accept: 'application/json' },
    timeout: parseInt(process.env.PROWLARR_TIMEOUT_MS, 10) || 25000,
  });
  if (!res.ok) throw new Error(`Prowlarr ${res.status}${await why(res)}`);
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

// meta: { type: 'movie'|'series', imdb, season, episode, name, year }
async function search(meta) {
  const ids = await indexerIds();
  const isSeries = meta.type === 'series';
  const type = isSeries ? 'tvsearch' : 'movie';
  let idQuery = `{ImdbId:${meta.imdb}}`;
  if (isSeries) idQuery += `{Season:${meta.season}}`; // whole season: episode and season-pack releases
  let rows = await rawSearch(searchParams({ query: idQuery, type, indexerIds: ids }));
  if (!rows.length && meta.name) {
    const q = isSeries ? `${meta.name} S${pad(meta.season)}` : `${meta.name}${meta.year ? ' ' + meta.year : ''}`;
    rows = await rawSearch(searchParams({ query: q, type: 'search', indexerIds: ids }));
  }
  return rows
    .filter((r) => (r.protocol || 'torrent') === 'torrent' && (r.downloadUrl || r.magnetUrl))
    .map((r) => ({
      guid: String(r.guid || r.downloadUrl || r.magnetUrl),
      title: String(r.title || ''),
      size: Number(r.size) || 0,
      seeders: Number(r.seeders) || 0,
      leechers: Number(r.leechers) || 0,
      indexer: String(r.indexer || ''),
      infoHash: r.infoHash ? String(r.infoHash).toLowerCase() : '',
      downloadUrl: r.downloadUrl || '',
      magnetUrl: r.magnetUrl || '',
      freeleech: Array.isArray(r.indexerFlags) && r.indexerFlags.some((f) => /freeleech/i.test(String(f))),
    }));
}

// Fetch the .torrent through Prowlarr (Prowlarr talks to the tracker, from the seedbox).
// Returns { torrent: Buffer } or { magnet: string }.
async function fetchTorrent(item) {
  if (!item.downloadUrl && item.magnetUrl) return { magnet: item.magnetUrl };
  const c = cfg();
  const res = await request(item.downloadUrl, { headers: { 'X-Api-Key': c.key }, redirect: 'manual', timeout: 30000 });
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    if (loc.startsWith('magnet:')) return { magnet: loc };
    const res2 = await request(new URL(loc, item.downloadUrl).toString(), { timeout: 30000 });
    if (!res2.ok) throw new Error(`torrent download ${res2.status}${await why(res2)}`);
    return { torrent: Buffer.from(await res2.arrayBuffer()) };
  }
  if (!res.ok) throw new Error(`torrent download ${res.status}${await why(res)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf[0] !== 0x64 /* 'd' */) throw new Error('Prowlarr did not return a .torrent file');
  return { torrent: buf };
}

// Short reason from an error response (Prowlarr sends JSON or text). Keys and links are stripped.
async function why(res) {
  try {
    let t = (await res.text()).trim();
    try {
      const j = JSON.parse(t);
      t = (Array.isArray(j) ? j.map((x) => x.errorMessage || x.message).join('; ') : j.message || j.error || j.title || t) || t;
    } catch {
      /* text */
    }
    t = redact(String(t)).replace(/https?:\/\/\S+/g, '[link]').replace(/\s+/g, ' ').slice(0, 240);
    return t ? `: ${t}` : '';
  } catch {
    return '';
  }
}

// Prowlarr's own recent warnings and errors (read only), to see why a search or download failed.
async function recentLog() {
  const c = cfg();
  const res = await request(`${c.url}/api/v1/log?page=1&pageSize=40&sortKey=time&sortDirection=descending`, {
    headers: { 'X-Api-Key': c.key, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Prowlarr log ${res.status}`);
  const d = await res.json();
  return (d.records || [])
    .filter((r) => /warn|error|fatal/i.test(r.level || ''))
    .slice(0, 15)
    .map((r) => ({
      time: r.time,
      level: r.level,
      logger: r.logger,
      message: redact(String(r.message || '')).replace(/https?:\/\/\S+/g, '[link]').slice(0, 300),
      exception: r.exception ? redact(String(r.exception).split('\n')[0]).replace(/https?:\/\/\S+/g, '[link]').slice(0, 200) : undefined,
    }));
}

function pad(n) {
  return String(n).padStart(2, '0');
}

module.exports = { indexerIds, search, fetchTorrent, recentLog };
