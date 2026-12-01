'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

// A fake Filebrowser that, like the real one, answers 403 once a login has expired.
test('an expired Filebrowser login (403) is renewed and the share still works', async () => {
  let logins = 0;
  let valid = '';
  let plainShare = false;
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/login') {
      logins++;
      valid = `JWT${logins}`;
      res.writeHead(200);
      return res.end(valid);
    }
    if (req.headers['x-auth'] !== valid) { res.writeHead(403); return res.end('403 Forbidden'); }
    if (req.url === '/api/resources/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items: [{ name: 'torrents', isDir: true }] }));
    }
    if (req.url.startsWith('/api/share/')) {
      if (plainShare) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('/filebrowser/share/Pq9_x-Z'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ hash: 'H' }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { FILEBROWSER_URL: `http://127.0.0.1:${srv.address().port}`, FILEBROWSER_USER: 'u', FILEBROWSER_PASSWORD: 'p' });
  delete process.env.DELUGE_PATH_PREFIX;
  delete process.env.FILEBROWSER_PATH_PREFIX;
  const fb = require('../src/filebrowser');
  fb._reset();
  try {
    const a = await fb.shareLink('/home/u//torrents/completed/A/a.mkv');
    assert.match(a, /\/api\/public\/dl\/H\/a\.mkv\?inline=true$/);
    valid = 'expired-on-server'; // the server forgets our login, as after 2 hours
    const b = await fb.shareLink('/home/u/torrents/completed/B/b.mkv');
    assert.match(b, /\/api\/public\/dl\/H\/b\.mkv\?inline=true$/);
    assert.strictEqual(logins, 2);
    plainShare = true; // newer Filebrowser answers the share as plain text
    const c = await fb.shareLink('/home/u/torrents/completed/C/c.mkv');
    assert.match(c, /\/api\/public\/dl\/Pq9_x-Z\/c\.mkv\?inline=true$/);
  } finally {
    srv.close();
  }
});
