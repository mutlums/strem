'use strict';

const { request } = require('./http');

// Filebrowser client: logs in, makes a time-limited share link for one file.
// The player then streams that file straight from the seedbox.

let jwt = '';
let jwtAt = 0;
// Filebrowser's login lasts 2 hours by default. Log in again well before that.
const JWT_MAX_AGE_MS = 60 * 60e3;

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
  jwtAt = Date.now();
}

async function authed(path, opts = {}) {
  if (!jwt || Date.now() - jwtAt > JWT_MAX_AGE_MS) await login();
  let res = await request(`${base()}${path}`, { ...opts, headers: { ...(opts.headers || {}), 'X-Auth': jwt } });
  // Filebrowser answers an expired or rejected login with 401 or 403: log in once more and retry.
  if (res.status === 401 || res.status === 403) {
    await login();
    res = await request(`${base()}${path}`, { ...opts, headers: { ...(opts.headers || {}), 'X-Auth': jwt } });
  }
  return res;
}

// Deluge's path on disk -> Filebrowser's path (Filebrowser shows a folder of the disk as "/").
// With DELUGE_PATH_PREFIX / FILEBROWSER_PATH_PREFIX set: the first is stripped, the second put in front.
// With neither set: the path is cut where it reaches one of Filebrowser's top folders
// (/home/u/torrents/completed/x -> /torrents/completed/x when "torrents" is a top folder).
function toFilebrowserPath(diskPath, rootFolders = []) {
  const clean = (s) => s.replace(/\/+/g, '/');
  const from = clean(process.env.DELUGE_PATH_PREFIX || '').replace(/\/$/, '');
  const to = clean(process.env.FILEBROWSER_PATH_PREFIX || '').replace(/\/$/, '');
  let p = clean(diskPath);
  if (from || to) {
    if (from && p.startsWith(from + '/')) p = p.slice(from.length);
    return clean(to + (p.startsWith('/') ? p : '/' + p));
  }
  const segs = p.split('/').filter(Boolean);
  const i = segs.findIndex((s, n) => n > 0 && rootFolders.includes(s));
  return '/' + (i > 0 ? segs.slice(i) : segs).join('/');
}

let roots = { list: null, until: 0 };

async function rootFolders() {
  if (process.env.DELUGE_PATH_PREFIX || process.env.FILEBROWSER_PATH_PREFIX) return [];
  if (roots.list && roots.until > Date.now()) return roots.list;
  const res = await authed('/api/resources/');
  if (!res.ok) throw new Error(`Filebrowser list ${res.status}`);
  const d = await res.json();
  roots = { list: (d.items || []).filter((i) => i.isDir).map((i) => i.name), until: Date.now() + 3600e3 };
  return roots.list;
}

async function resolvePath(diskPath) {
  return toFilebrowserPath(diskPath, await rootFolders());
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

const shareCache = new Map(); // path -> { url, until }

async function shareLink(diskPath) {
  const path = await resolvePath(diskPath);
  const hit = shareCache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  const hours = parseInt(process.env.SHARE_HOURS, 10) || 8;
  const res = await authed(`/api/share${encodePath(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expires: String(hours), unit: 'hours', password: '' }),
  });
  if (!res.ok) throw new Error(`Filebrowser share ${res.status}`);
  // Older Filebrowser answers JSON ({hash}); newer ones answer plain text like "/filebrowser/share/<hash>".
  const body = (await res.text()).trim();
  let hash = '';
  try {
    hash = JSON.parse(body).hash || '';
  } catch (_) {
    const m = body.match(/\/share\/([A-Za-z0-9_-]+)/);
    if (m) hash = m[1];
  }
  if (!hash) throw new Error('Filebrowser share: no hash in answer');
  const name = path.split('/').pop();
  const url = `${base()}/api/public/dl/${hash}/${encodeURIComponent(name)}?inline=true`;
  shareCache.set(path, { url, until: Date.now() + (hours - 1) * 3600e3 });
  return url;
}

// Proxy mode: stream the file through this addon (for when the player can't reach the seedbox link).
async function rawFile(diskPath, range) {
  const path = await resolvePath(diskPath);
  return authed(`/api/raw${encodePath(path)}?inline=true`, { headers: range ? { Range: range } : {}, timeout: 60000 });
}

// The raw bytes of a file, by its Filebrowser path (already resolved, e.g. one this addon wrote).
async function rawAt(fbPath, range) {
  return authed(`/api/raw${encodePath(fbPath)}?inline=true`, { headers: range ? { Range: range } : {}, timeout: 60000 });
}

// For ffmpeg (automatic subtitle sync): the file's raw address and the login header to send with it.
// A fresh login, so the token lasts for the whole read (Filebrowser's default is 2 hours).
async function rawSource(diskPath) {
  const path = await resolvePath(diskPath);
  if (!jwt || Date.now() - jwtAt > 10 * 60e3) await login();
  return { url: `${base()}/api/raw${encodePath(path)}`, headers: { 'X-Auth': jwt } };
}

// Names in one Filebrowser folder (Filebrowser path), or null if the folder isn't there (yet).
async function listDir(dirPath) {
  const res = await authed(`/api/resources${encodePath(dirPath.replace(/\/?$/, '/'))}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Filebrowser list ${res.status}`);
  const d = await res.json();
  return (d.items || []).map((i) => i.name);
}

// Write a new file (Filebrowser path). Never replaces: an existing file gives 'exists'.
async function upload(filePath, content) {
  const res = await authed(`/api/resources${encodePath(filePath)}?override=false`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: content,
  });
  if (res.status === 409) return 'exists';
  if (!res.ok) throw new Error(`Filebrowser upload ${res.status}`);
  return 'created';
}

// Can this Filebrowser user create files? Read from the login token (a JWT holding the user's rights).
async function canCreate() {
  if (!jwt || Date.now() - jwtAt > JWT_MAX_AGE_MS) await login();
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
    const perm = (payload.user && payload.user.perm) || {};
    return perm.create === undefined ? null : !!perm.create;
  } catch (_) {
    return null; // not a JWT we can read: unknown
  }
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
  jwtAt = 0;
  roots = { list: null, until: 0 };
  shareCache.clear();
}

module.exports = { info, rawSource, shareLink, rawFile, rawAt, toFilebrowserPath, resolvePath, listDir, upload, canCreate, _reset };
