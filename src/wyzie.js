'use strict';

// Second subtitle source (Wyzie Subs, https://docs.wyzie.io), used when OpenSubtitles has nothing
// usable. It needs a free API key (WYZIE_API_KEY). The key is never logged or put in error messages.

const ISO2TO3 = {
  en: 'eng', ko: 'kor', tr: 'tur', es: 'spa', fr: 'fra', de: 'deu', it: 'ita', pt: 'por', ru: 'rus', ja: 'jpn',
  zh: 'zho', ar: 'ara', nl: 'nld', pl: 'pol', uk: 'ukr', fa: 'per', el: 'ell', ro: 'ron', bg: 'bul', hu: 'hun',
  cs: 'ces', sv: 'swe', hi: 'hin', az: 'aze', id: 'ind', vi: 'vie', th: 'tha', he: 'heb',
};

function toLang3(code) {
  const c = String(code || '').toLowerCase().split(/[-_]/)[0];
  if (c.length === 3) return c;
  return ISO2TO3[c] || c;
}

/**
 * Searches Wyzie for one title. id is "tt123" (movie) or "tt123:1:2" (series).
 * Returns entries shaped like OpenSubtitles ones: { id, url, lang, movieReleaseName, subtitleFileName }.
 * Machine or AI translations are left out, since we translate ourselves from a human subtitle.
 */
async function searchWyzie(id, { key, fetchImpl = fetch, baseUrl = 'https://sub.wyzie.io', timeoutMs = 15000 } = {}) {
  if (!key) return [];
  const [imdb, season, episode] = String(id).split(':');
  const q = new URLSearchParams({ id: imdb, format: 'srt', key });
  if (season && episode) {
    q.set('season', season);
    q.set('episode', episode);
  }
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/search?${q}`, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
  } catch (err) {
    throw new Error(`Wyzie request failed (${err.name || 'error'})`);
  }
  if (!res.ok) {
    if (res.status === 404) return Object.assign([], { note: 'none (404)' });
    throw new Error(`Wyzie HTTP ${res.status}`);
  }
  let data;
  try {
    data = await res.json();
  } catch (_) {
    throw new Error('Wyzie returned no JSON');
  }
  const rows = Array.isArray(data) ? data : (data && (data.results || data.subtitles)) || [];
  const out = rows
    .filter((r) => r && typeof r.url === 'string' && !r.machine && !r.ai)
    .map((r, i) => ({
      id: `wyzie-${r.id || i}`,
      url: r.url,
      lang: toLang3(r.language),
      movieReleaseName: [r.release, ...(Array.isArray(r.releases) ? r.releases : [])].filter(Boolean).join('\n'),
      subtitleFileName: r.fileName || '',
      source: r.source || 'wyzie',
    }));
  out.note = `${rows.length} rows${Array.isArray(data) ? '' : ' (object)'}`;
  return out;
}

module.exports = { searchWyzie, toLang3 };
