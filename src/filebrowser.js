'use strict';

const { request } = require('./http');

// Filebrowser client: logs in, makes a time-limited share link for one file.
// The player then streams that file straight from the seedbox.

let jwt = '';

function base() {
  return (process.env.FILEBROWSER_URL || '').replace(/\/$/, '');
}

async function login() {
  const res = await request(`${base()}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.FILEBROWSER_USER || '', password: process.env.FILEBROWSER_PASSWORD || '', recaptcha: '' }),
  });
  if (!res.ok) throw new Error(`Filebrowser login ${res.status}`);
  jwt = (await res.text()).trim();
}

async function authed(path, opts = {}) {
  if (!jwt) await login();
  let res = await request(`${base()}${path}`, { ...opts, headers: { ...(opts.headers || {}), 'X-Auth': jwt } });
  if (res.status === 401) {
    await login();
    res = await request(`${base()}${path}`, { ...opts, headers: { ...(opts.headers || {}), 'X-Auth': jwt } });
  }
  return res;
}

// Deluge's path on disk -> Filebrowser's path (Filebrowser shows a folder of the disk as "/").
// DELUGE_PATH_PREFIX is stripped and FILEBROWSER_PATH_PREFIX put in front.
function toFilebrowserPath(diskPath) {
  const from = (process.env.DELUGE_PATH_PREFIX || '').replace(/\/$/, '');
  const to = (process.env.FILEBROWSER_PATH_PREFIX || '').replace(/\/$/, '');
  let p = diskPath;
  if (from && p.startsWith(from + '/')) p = p.slice(from.length);
  p = to + (p.startsWith('/') ? p : '/' + p);
  return p;
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

const shareCache = new Map(); // path -> { url, until }

async function shareLink(diskPath) {
  const path = toFilebrowserPath(diskPath);
  const hit = shareCache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  const hours = parseInt(process.env.SHARE_HOURS, 10) || 8;
  const res = await authed(`/api/share${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expires: String(hours), unit: 'hours', password: '' }),
  });
  if (!res.ok) throw new Error(`Filebrowser share ${res.status}`);
  const share = await res.json();
  const name = path.split('/').pop();
  const url = `${base()}/api/public/dl/${share.hash}/${encodeURIComponent(name)}?inline=true`;
  shareCache.set(path, { url, until: Date.now() + (hours - 1) * 3600e3 });
  return url;
}

// Proxy mode: stream the file through this addon (for when the player can't reach the seedbox link).
async function rawFile(diskPath, range) {
  const path = toFilebrowserPath(diskPath);
  return authed(`/api/raw${encodePath(path)}?inline=true`, { headers: range ? { Range: range } : {}, timeout: 60000 });
}

// Top folder names of Filebrowser's root, to set FILEBROWSER_PATH_PREFIX.
async function info() {
  const res = await authed('/api/resources/');
  if (!res.ok) throw new Error(`Filebrowser list ${res.status}`);
  const d = await res.json();
  return { rootFolders: (d.items || []).filter((i) => i.isDir).map((i) => i.name).slice(0, 30) };
}

function _reset() {
  jwt = '';
  shareCache.clear();
}

module.exports = { info, shareLink, rawFile, toFilebrowserPath, _reset };
