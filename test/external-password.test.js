'use strict';
// EXTERNAL_PASSWORD: requests that came through a proxy (X-Forwarded-For etc.) need the password to use
// the server key; a container calling the translator directly keeps the short link.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

test('EXTERNAL_PASSWORD locks only proxied requests', async (t) => {
  const source = http.createServer((req, res) => {
    if (req.url.startsWith('/meta/')) return res.end(JSON.stringify({ meta: { country: 'United States' } }));
    if (req.url.startsWith('/subtitles/movie/tt0111161')) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ subtitles: [{ id: '2', url: `http://127.0.0.1:${source.address().port}/file/en.srt`, lang: 'eng' }] }));
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => source.listen(0, '127.0.0.1', r));
  t.after(() => source.close());
  Object.assign(process.env, {
    GEMINI_API_KEY: 'SERVER-KEY',
    EXTERNAL_PASSWORD: 'outside-secret',
    SUBTITLE_SOURCE: `http://127.0.0.1:${source.address().port}`,
    CINEMETA_URL: `http://127.0.0.1:${source.address().port}`,
    ALLOWED_SUB_HOSTS: '127.0.0.1',
    PREWARM: 'false',
    GEMINI_RPM: '0',
  });
  delete process.env.ADDON_PASSWORD;
  const { createServer } = require('../src/server.js');
  const { encodeConfig } = require('../src/config.js');
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const proxied = { headers: { 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Host': 'translator.example' } };

  // Direct (like http://nuvio-altyazi:7000/tr from the seedbox addon): short link works.
  const direct = await (await fetch(`${base}/tr/subtitles/movie/tt0111161.json`)).json();
  assert.ok(direct.subtitles[0].url.includes('/translate/'));

  // Through the proxy: no short link, no server key without the password.
  assert.strictEqual((await fetch(`${base}/tr/manifest.json`, proxied)).status, 404);
  assert.strictEqual((await (await fetch(`${base}/manifest.json`, proxied)).json()).behaviorHints.configurationRequired, true);
  const viaShort = await (await fetch(`${base}/subtitles/movie/tt0111161.json`, proxied)).json();
  assert.ok(viaShort.subtitles.every((s) => !s.url.includes('/translate/')), 'no translation offered');
  const tr = direct.subtitles[0].url.replace(/^https?:\/\/[^/]+/, base);
  const blocked = await fetch(tr, proxied);
  assert.match(await blocked.text(), /anahtar/i);
  assert.strictEqual(blocked.headers.get('cache-control'), 'no-store');
  // Wrong password: the translate link answers with the error text, nothing is translated.
  const wrong = await (await fetch(`${base}/${encodeConfig({ pass: 'nope' })}/subtitles/movie/tt0111161.json`, proxied)).json();
  const wrongRes = await fetch(wrong.subtitles[0].url.replace(/^https?:\/\/[^/]+/, base), proxied);
  assert.match(await wrongRes.text(), /anahtar/i);
  assert.strictEqual(wrongRes.headers.get('cache-control'), 'no-store');

  // Through the proxy with the password in the settings link: works.
  const ok = await (await fetch(`${base}/${encodeConfig({ pass: 'outside-secret' })}/subtitles/movie/tt0111161.json`, proxied)).json();
  assert.ok(ok.subtitles[0].url.includes('/translate/'));
  // The configure page asks for the password only from outside.
  assert.match(await (await fetch(`${base}/configure`, proxied)).text(), /id="pass"/);
  assert.doesNotMatch(await (await fetch(`${base}/configure`)).text(), /id="pass"/);
});
