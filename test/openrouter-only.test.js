'use strict';
// No Gemini key on the server, only an OpenRouter key: the short link still works and translates
// with the OpenRouter first choice, without ever calling Gemini.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

test('OpenRouter only (no GEMINI_API_KEY): short link on, Luna translates, Gemini never called', async (t) => {
  const srt = fs.readFileSync(path.join(__dirname, 'sample.en.srt'), 'utf8');
  const calls = { gemini: 0, openrouter: [] };
  const fake = http.createServer((req, res) => {
    const u = req.url;
    if (u.startsWith('/meta/')) return res.end(JSON.stringify({ meta: { country: 'United States' } }));
    if (u.startsWith('/subtitles/movie/tt0111161')) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ subtitles: [{ id: '2', url: `http://127.0.0.1:${fake.address().port}/file/en.srt`, lang: 'eng' }] }));
    }
    if (u === '/file/en.srt') return res.end(srt);
    if (u.startsWith('/gemini/')) {
      calls.gemini++;
      res.statusCode = 400;
      return res.end('{}');
    }
    if (u === '/or/chat/completions') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const b = JSON.parse(body);
        calls.openrouter.push({ model: b.model || b.models, auth: req.headers.authorization });
        const lines = JSON.parse(b.messages[1].content).lines.map((l) => ({ id: l.id, text: `TR(${l.text})` }));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lines }) } }] }));
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  t.after(() => fake.close());
  const f = `http://127.0.0.1:${fake.address().port}`;
  delete process.env.GEMINI_API_KEY;
  delete process.env.ADDON_PASSWORD;
  Object.assign(process.env, {
    OPENROUTER_API_KEY: 'sk-or-test',
    OPENROUTER_PRIMARY_MODEL: 'openai/gpt-6-luna',
    OPENROUTER_BASE_URL: `${f}/or`,
    GEMINI_BASE_URL: `${f}/gemini`,
    SUBTITLE_SOURCE: f,
    CINEMETA_URL: f,
    ALLOWED_SUB_HOSTS: '127.0.0.1',
    PREWARM: 'false',
    GEMINI_RPM: '0',
    CACHE_DIR: fs.mkdtempSync(path.join(require('os').tmpdir(), 'or-only-')),
  });
  const { createServer } = require('../src/server.js');
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const man = await (await fetch(`${base}/tr/manifest.json`)).json();
  assert.strictEqual(man.behaviorHints.configurationRequired, false);
  const list = await (await fetch(`${base}/tr/subtitles/movie/tt0111161.json`)).json();
  const sub = list.subtitles.find((s) => s.url.includes('/translate/'));
  assert.ok(sub, 'offers a translated subtitle');

  const res = await fetch(sub.url.replace(/^https?:\/\/[^/]+/, base));
  const text = await res.text();
  assert.match(res.headers.get('cache-control') || '', /max-age=[1-9]/, 'complete translation');
  assert.match(text, /TR\(Hey, where have you been\?\)/);
  assert.strictEqual(calls.gemini, 0, 'Gemini never called');
  assert.ok(calls.openrouter.length >= 1);
  assert.ok(calls.openrouter.every((c) => c.model === 'openai/gpt-6-luna' && c.auth === 'Bearer sk-or-test'));
});
