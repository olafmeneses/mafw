// WebSocket link to the companion: reconnect with backoff (0.5 s → 5 s), ping every 20 s (which also
// keeps the MV3 worker alive while connected), request/ack by reqId.
//
// Mutual handshake before anything else: the companion sends a challenge, we
// answer with an HMAC over its nonce and ours, it answers with its own HMAC. Until that proof checks out
// nothing from the socket is used, so whatever else listens on the port cannot feed us state or RPCs.
import { getKey, forgetKey, hmacHex, randomHex, sameHex } from './auth.js';

const DEFAULT_PORT = 47771;
const ACK_TIMEOUT_MS = 10000;
const AUTH_TIMEOUT_MS = 5000;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_OTHER_PROFILE = 4403;

export function createLink({ onMessage, onStatus, profileId }) {
  let ws = null;
  let authed = false;
  let profileMismatch = false;
  let port = null;      // set by setPort (storage.local "port"); else the port the native host reports
  let backoff = 500;
  let retryTimer = null;
  let pingTimer = null;
  let nextReq = 0;
  let connecting = false;
  const pending = new Map(); // reqId -> resolve

  const connected = () => authed && ws?.readyState === WebSocket.OPEN;

  async function connect() {
    if (connecting || (ws && ws.readyState <= WebSocket.OPEN)) return;
    clearTimeout(retryTimer);
    connecting = true;
    let key;
    try {
      key = await getKey();
    } finally {
      connecting = false;
    }
    if (!key) {
      onStatus(false); // no native host (yet): bg retries on its alarm and when the popup opens
      return;
    }
    if (ws && ws.readyState <= WebSocket.OPEN) return;
    const target = port ?? key.port ?? DEFAULT_PORT;
    const sock = new WebSocket(`ws://127.0.0.1:${target}/ext`);
    ws = sock;
    authed = false;
    let expect = null; // the companion's proof we wait for
    const authTimer = setTimeout(() => sock.close(), AUTH_TIMEOUT_MS);

    // One message at a time: the handshake awaits Web Crypto, and `state` follows `welcome` at once.
    let chain = Promise.resolve();
    sock.onmessage = (ev) => { chain = chain.then(() => handle(ev)).catch(() => sock.close()); };
    const handle = async ({ data }) => {
      if (ws !== sock) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!authed) {
        if (msg?.type === 'challenge' && !expect && typeof msg.nonce === 'string' && /^[0-9a-f]{64}$/.test(msg.nonce)) {
          const mine = randomHex();
          expect = hmacHex(key.token, `srv|${target}|${mine}|${msg.nonce}|${profileId}`);
          const proof = await hmacHex(key.token, `ext|${target}|${msg.nonce}|${mine}|${profileId}`);
          if (ws === sock && sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({
              type: 'hello', extVersion: chrome.runtime.getManifest().version, browser: navigator.userAgent, profileId, nonce: mine, proof,
            }));
          }
        } else if (msg?.type === 'welcome' && expect && sameHex(msg.proof, await expect)) {
          if (ws !== sock || sock.readyState !== WebSocket.OPEN) return;
          clearTimeout(authTimer);
          authed = true;
          profileMismatch = false;
          backoff = 500;
          pingTimer = setInterval(() => send({ type: 'ping' }), 20000);
          onStatus(true);
        } else {
          sock.close(); // anything else before the proof: not our companion
        }
        return;
      }
      if (msg.type === 'ack' && pending.has(msg.reqId)) {
        pending.get(msg.reqId)(msg);
        pending.delete(msg.reqId);
      }
      onMessage(msg);
    };
    sock.onclose = ({ code }) => {
      clearTimeout(authTimer);
      if (ws !== sock) return;
      // The companion did not accept our proof: the token changed (or this is not our companion).
      if (code === CLOSE_UNAUTHORIZED) forgetKey();
      drop();
      // Only a status hint: an unauthenticated listener must never clear local data.
      if (code === CLOSE_OTHER_PROFILE && !profileMismatch) {
        profileMismatch = true;
        onStatus(false);
      }
      retryTimer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 5000);
    };
  }

  function drop() {
    const wasOpen = authed;
    clearInterval(pingTimer);
    pingTimer = null;
    authed = false;
    ws = null;
    for (const resolve of pending.values()) resolve({ ok: false, error: 'Companion disconnected' });
    pending.clear();
    if (wasOpen) onStatus(false);
  }

  function send(msg) {
    if (!connected()) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  // Sends a message with a fresh reqId and resolves with the companion's ack.
  function request(msg, timeout = ACK_TIMEOUT_MS) {
    const reqId = `r${Date.now().toString(36)}${(nextReq++).toString(36)}`;
    if (!send({ ...msg, reqId })) return Promise.resolve({ ok: false, error: 'Companion not running' });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        resolve({ ok: false, error: 'The companion did not answer' });
      }, timeout);
      pending.set(reqId, (ack) => { clearTimeout(timer); resolve(ack); });
    });
  }

  function setPort(p) {
    const next = Number(p) || null;
    if (next === port && ws) return;
    port = next;
    backoff = 500;
    if (ws) {
      const old = ws;
      drop();
      old.close();
    }
    connect();
  }

  return { connect, send, request, setPort, connected, profileMismatch: () => profileMismatch };
}
