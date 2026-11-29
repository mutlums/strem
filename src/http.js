'use strict';

// Small fetch helpers shared by the seedbox clients.
// SEEDBOX_BASIC_USER / SEEDBOX_BASIC_PASS: optional HTTP basic auth that the seedbox's
// web proxy puts in front of every app (Bytesized does this on some boxes).

const TIMEOUT_MS = parseInt(process.env.SEEDBOX_TIMEOUT_MS, 10) || 15000;

function basicHeader() {
  const u = process.env.SEEDBOX_BASIC_USER || '';
  const p = process.env.SEEDBOX_BASIC_PASS || '';
  if (!u && !p) return {};
  return { Authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') };
}

async function request(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || TIMEOUT_MS);
  try {
    const headers = { ...basicHeader(), ...(opts.headers || {}) };
    return await fetch(url, { ...opts, headers, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Remove secrets (api keys, passkeys, tokens) from text before it goes to a log.
function redact(text) {
  return String(text)
    .replace(/(apikey|api_key|passkey|token|auth|key)=([^&\s"']+)/gi, '$1=***')
    .replace(/\/\/[^/@\s]+@/g, '//***@');
}

module.exports = { request, basicHeader, redact };
