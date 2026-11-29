'use strict';

const { request } = require('./http');

// Deluge Web UI JSON-RPC client (POST <DELUGE_URL>/json).
// Only adds torrents and reads status. Never removes or pauses anything (private trackers need seeding).

let cookie = '';
let rpcId = 0;
let hostChecked = false;

function base() {
  return (process.env.DELUGE_URL || '').replace(/\/$/, '');
}

async function rawCall(method, params) {
  const res = await request(`${base()}/json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ method, params, id: ++rpcId }),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  if (!res.ok) throw new Error(`Deluge ${res.status}`);
  const data = await res.json();
  if (data.error) {
    const err = new Error(`Deluge: ${data.error.message || 'error'}`);
    err.code = data.error.code;
    throw err;
  }
  return data.result;
}

async function login() {
  const ok = await rawCall('auth.login', [process.env.DELUGE_PASSWORD || '']);
  if (!ok) throw new Error('Deluge password rejected');
  // The web UI must be connected to the daemon; connect to the first host if it is not.
  if (!hostChecked) {
    const connected = await rawCall('web.connected', []);
    if (!connected) {
      const hosts = await rawCall('web.get_hosts', []);
      if (!hosts || !hosts.length) throw new Error('Deluge web UI has no daemon');
      await rawCall('web.connect', [hosts[0][0]]);
    }
    hostChecked = true;
  }
}

async function call(method, params) {
  if (!cookie) await login();
  try {
    return await rawCall(method, params);
  } catch (e) {
    // code 1 = not authenticated (session expired): log in again once
    if (e.code === 1 || /not authenticated/i.test(e.message)) {
      cookie = '';
      await login();
      return rawCall(method, params);
    }
    throw e;
  }
}

const FIELDS = ['name', 'progress', 'state', 'save_path', 'total_size', 'download_payload_rate', 'eta', 'files', 'is_finished'];

async function status(hash) {
  const s = await call('core.get_torrent_status', [hash, FIELDS]);
  return s && Object.keys(s).length ? s : null;
}

async function allTorrents() {
  return (await call('core.get_torrents_status', [{}, ['name', 'progress', 'state', 'total_size']])) || {};
}

async function freeSpace() {
  try {
    return await call('core.get_free_space', []);
  } catch {
    return -1;
  }
}

function addOptions() {
  const o = {};
  if (process.env.DELUGE_DOWNLOAD_LOCATION) o.download_location = process.env.DELUGE_DOWNLOAD_LOCATION;
  return o;
}

async function addTorrentFile(name, buf) {
  return call('core.add_torrent_file', [name, buf.toString('base64'), addOptions()]);
}

async function addMagnet(uri) {
  return call('core.add_torrent_magnet', [uri, addOptions()]);
}

async function info() {
  const download = await call('core.get_config_value', ['download_location']);
  const version = await call('daemon.info', []).catch(() => '');
  const torrents = Object.keys(await allTorrents()).length;
  const free = await freeSpace();
  return { daemonVersion: version, downloadLocation: download, torrents, freeGB: free > 0 ? Math.round(free / 1024 ** 3) : null };
}

function _reset() {
  cookie = '';
  hostChecked = false;
}

module.exports = { info, status, allTorrents, freeSpace, addTorrentFile, addMagnet, _reset };
