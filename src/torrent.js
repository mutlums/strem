'use strict';

const crypto = require('crypto');

// Minimal bencode reader: finds the "info" dictionary and returns its SHA-1 (the infohash).

function infoHash(buf) {
  let i = 0;
  function skip() {
    const c = buf[i];
    if (c === 0x69) { // i...e
      i = buf.indexOf(0x65, i) + 1;
    } else if (c === 0x6c) { // l...e
      i++;
      while (buf[i] !== 0x65) skip();
      i++;
    } else if (c === 0x64) { // d...e
      i++;
      while (buf[i] !== 0x65) { skip(); skip(); }
      i++;
    } else if (c >= 0x30 && c <= 0x39) { // <len>:<bytes>
      const colon = buf.indexOf(0x3a, i);
      const len = parseInt(buf.slice(i, colon).toString(), 10);
      i = colon + 1 + len;
    } else {
      throw new Error('bad torrent file');
    }
    if (i <= 0 || i > buf.length) throw new Error('bad torrent file');
  }
  if (buf[0] !== 0x64) throw new Error('bad torrent file');
  i = 1;
  while (i < buf.length && buf[i] !== 0x65) {
    const keyStart = i;
    skip();
    const colon = buf.indexOf(0x3a, keyStart);
    const key = buf.slice(colon + 1, i).toString();
    const valStart = i;
    skip();
    if (key === 'info') return crypto.createHash('sha1').update(buf.slice(valStart, i)).digest('hex');
  }
  throw new Error('torrent has no info');
}

function magnetHash(uri) {
  const m = /xt=urn:btih:([a-z0-9]+)/i.exec(uri);
  if (!m) return '';
  const h = m[1];
  if (h.length === 40) return h.toLowerCase();
  if (h.length === 32) return base32ToHex(h);
  return '';
}

function base32ToHex(s) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of s.toUpperCase()) bits += alpha.indexOf(ch).toString(2).padStart(5, '0');
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex.slice(0, 40);
}

module.exports = { infoHash, magnetHash };
