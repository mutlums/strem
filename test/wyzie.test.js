'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { searchWyzie, toLang3 } = require('../src/wyzie');

test('searchWyzie sends id, season, episode and key, maps results and skips machine translations', async () => {
  let called = '';
  const fetchImpl = async (url) => {
    called = url;
    return {
      ok: true,
      status: 200,
      json: async () => [
        { id: 'a1', url: 'https://sub.wyzie.io/c/abc', language: 'en', release: 'Show.S01E02.1080p.WEB-DL-GRP', fileName: 'x.srt', source: 'subdl' },
        { id: 'a2', url: 'https://sub.wyzie.io/c/def', language: 'ko' },
        { id: 'a3', url: 'https://sub.wyzie.io/c/ghi', language: 'tr', machine: true },
      ],
    };
  };
  const out = await searchWyzie('tt123:1:2', { key: 'secret', fetchImpl, baseUrl: 'https://wyzie.fake' });
  const u = new URL(called);
  assert.strictEqual(u.searchParams.get('id'), 'tt123');
  assert.strictEqual(u.searchParams.get('season'), '1');
  assert.strictEqual(u.searchParams.get('episode'), '2');
  assert.strictEqual(u.searchParams.get('key'), 'secret');
  assert.deepStrictEqual(out.map((s) => s.lang), ['eng', 'kor']);
  assert.strictEqual(out[0].movieReleaseName, 'Show.S01E02.1080p.WEB-DL-GRP');
  assert.ok(out[0].id.startsWith('wyzie-'));
});

test('searchWyzie errors never contain the key', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(searchWyzie('tt1', { key: 'secret', fetchImpl }), (e) => !/secret/.test(e.message) && /429/.test(e.message));
  assert.deepStrictEqual(await searchWyzie('tt1', { key: '' }), []);
});

test('toLang3 maps two-letter codes', () => {
  assert.strictEqual(toLang3('en'), 'eng');
  assert.strictEqual(toLang3('pt-BR'), 'por');
  assert.strictEqual(toLang3('kor'), 'kor');
});
