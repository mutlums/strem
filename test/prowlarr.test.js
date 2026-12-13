'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

// A private indexer added in Prowlarr must be searched within 5 minutes (it used to take up to an hour).
test('private indexer list is refreshed after 5 minutes', async () => {
  let list = [
    { id: 5, privacy: 'private', enable: true, protocol: 'torrent' },
    { id: 2, privacy: 'public', enable: true, protocol: 'torrent' },
  ];
  let asked = 0;
  const srv = await new Promise((r) => {
    const s = http.createServer((req, res) => {
      asked++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(list));
    }).listen(0, '127.0.0.1', () => r(s));
  });
  process.env.PROWLARR_URL = `http://127.0.0.1:${srv.address().port}`;
  process.env.PROWLARR_API_KEY = 'K';
  delete process.env.PROWLARR_INDEXER_IDS;
  delete require.cache[require.resolve('../src/prowlarr')];
  const { indexerIds } = require('../src/prowlarr');
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    assert.deepStrictEqual(await indexerIds(), ['5']);
    list = [...list, { id: 9, privacy: 'private', enable: true, protocol: 'torrent' }];
    now += 4 * 60e3;
    assert.deepStrictEqual(await indexerIds(), ['5'], 'still cached after 4 minutes');
    assert.strictEqual(asked, 1);
    now += 2 * 60e3;
    assert.deepStrictEqual(await indexerIds(), ['5', '9'], 'new indexer seen after 6 minutes');
    assert.strictEqual(asked, 2);
  } finally {
    Date.now = realNow;
    srv.close();
  }
});
