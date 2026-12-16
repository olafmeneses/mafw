// Extension connections over WebSocket: mutual HMAC handshake, messages, RPC with fast failure.
//
// Handshake: both sides know the token (~/.mafw/token; the extension gets it from
// the native messaging host). Nothing but the challenge goes to a socket that has not proved it:
//   companion → {type:"challenge", nonce: N}
//   ext       → {type:"hello", extVersion, browser, profileId: P, nonce: E, proof: HMAC(token, "ext|<port>|N|E|P")}
//   companion → {type:"welcome", proof: HMAC(token, "srv|<port>|E|N|P")}   (the extension checks it too)
// Bind both proofs to the port and profile. The native host shares a token across browser profiles.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ExtensionError } from './errors.js';
import { home } from './paths.js';

const RPC_TIMEOUT_MS = { preview: 60000, reload: 30000, default: 20000 };
const HEARTBEAT_MS = 20000;
export const AUTH_TIMEOUT_MS = 5000;
export const CLOSE_UNAUTHORIZED = 4401;
export const CLOSE_OTHER_PROFILE = 4403;

export function hmac(token, text) {
  return crypto.createHmac('sha256', token).update(text).digest('hex');
}

export const extProof = (token, port, daemonNonce, extNonce, profile) => hmac(token, `ext|${port}|${daemonNonce}|${extNonce}|${profile}`);
export const srvProof = (token, port, extNonce, daemonNonce, profile) => hmac(token, `srv|${port}|${extNonce}|${daemonNonce}|${profile}`);

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[0-9a-f]{64}$/.test(a)) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export class ExtensionHub extends EventEmitter {
  /** token: the shared secret; port: the port the companion listens on (bound into the proofs). */
  constructor({ token, port }) {
    super();
    this.token = token;
    this.port = port;
    this.profileFile = path.join(home(), 'browser-profile');
    this.profile = null;
    this.conns = new Map(); // authenticated: id → { id, ws, alive }
    this.waiting = new Set(); // sockets still in the handshake
    this.pending = new Map(); // rpc id → { resolve, reject, timer, connId }
    this.nextConn = 1;
    this.nextRpc = 1;
    this.heartbeat = setInterval(() => this.#beat(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  get connected() {
    return this.conns.size > 0;
  }

  // One profile owns the entire change store, even while offline. Claim it only after
  // proof verification, without overwriting another daemon's pairing. Fail closed on I/O errors.
  #paired(profile) {
    if (this.profile === null) {
      try {
        fs.writeFileSync(this.profileFile, profile + '\n', { flag: 'wx', mode: 0o600 });
        this.profile = profile;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        this.profile = fs.readFileSync(this.profileFile, 'utf8').trim();
      }
    }
    return this.profile === profile;
  }

  /** A new socket: challenge it; it becomes a connection only after a valid hello. */
  attach(ws) {
    const conn = { id: this.nextConn++, ws, alive: true, authed: false, nonce: crypto.randomBytes(32).toString('hex') };
    this.waiting.add(conn);
    const refuse = (code = CLOSE_UNAUTHORIZED, reason = 'Unauthorized') => {
      this.waiting.delete(conn);
      ws.close(code, reason);
      setTimeout(() => ws.terminate(), 1000).unref();
    };
    const timer = setTimeout(refuse, AUTH_TIMEOUT_MS);
    timer.unref();
    ws.on('pong', () => (conn.alive = true));
    ws.on('message', (data) => {
      if (ws.readyState !== ws.OPEN) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        msg = null;
      }
      if (!conn.authed) {
        clearTimeout(timer);
        if (msg?.type !== 'hello' || typeof msg.nonce !== 'string' || !/^[0-9a-f]{32,128}$/.test(msg.nonce)
          || typeof msg.profileId !== 'string' || !/^[0-9a-f]{64}$/.test(msg.profileId)
          || !sameHex(msg.proof, extProof(this.token, this.port, conn.nonce, msg.nonce, msg.profileId))) return refuse();
        try {
          if (!this.#paired(msg.profileId)) return refuse(CLOSE_OTHER_PROFILE, 'Paired with another browser profile');
        } catch (err) {
          console.error('Cannot open browser pairing:', err.message);
          return refuse(1011, 'Cannot open browser pairing');
        }
        this.waiting.delete(conn);
        conn.authed = true;
        conn.extVersion = msg.extVersion;
        conn.browser = msg.browser;
        this.conns.set(conn.id, conn);
        this.send(conn, { type: 'welcome', proof: srvProof(this.token, this.port, msg.nonce, conn.nonce, msg.profileId) });
        this.emit('connect', conn);
        return;
      }
      conn.alive = true;
      if (msg?.type === 'rpcResult') this.#settle(msg, conn);
      else if (msg?.type === 'ping') this.send(conn, { type: 'pong' });
      else if (msg && typeof msg.type === 'string') this.emit('message', msg, conn);
    });
    const gone = () => {
      clearTimeout(timer);
      this.waiting.delete(conn);
      this.#drop(conn);
    };
    ws.on('close', gone);
    ws.on('error', gone);
    ws.send(JSON.stringify({ type: 'challenge', nonce: conn.nonce }));
    return conn;
  }

  send(conn, msg) {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg));
  }

  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const conn of this.conns.values()) if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(data);
  }

  /** Only unbound requests may choose a new socket. A tab ID belongs to its original connection. */
  rpc(method, params, connId) {
    const conn = connId == null ? [...this.conns.values()].at(-1) : this.conns.get(connId);
    if (!conn || conn.ws.readyState !== conn.ws.OPEN) return Promise.reject(new ExtensionError('Browser extension not connected'));
    const id = this.nextRpc++;
    return new Promise((resolve, reject) => {
      const ms = RPC_TIMEOUT_MS[method] || RPC_TIMEOUT_MS.default;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ExtensionError(`Browser extension did not answer ${method} within ${ms / 1000} s`));
      }, ms);
      this.pending.set(id, { resolve, reject, timer, connId: conn.id });
      this.send(conn, { type: 'rpc', id, method, params });
    });
  }

  close() {
    clearInterval(this.heartbeat);
    for (const conn of [...this.conns.values(), ...this.waiting]) conn.ws.terminate();
  }

  #settle(msg, conn) {
    const p = this.pending.get(msg.id);
    if (!p || p.connId !== conn.id) return; // only the connection that was asked may answer
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new ExtensionError(typeof msg.error === 'string' ? msg.error : msg.error.message || 'Extension error'));
    else p.resolve(msg.result);
  }

  #drop(conn) {
    if (!this.conns.delete(conn.id)) return;
    for (const [id, p] of this.pending) {
      if (p.connId !== conn.id) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new ExtensionError('Browser extension disconnected'));
    }
    this.emit('disconnect', conn);
  }

  #beat() {
    for (const conn of this.conns.values()) {
      if (!conn.alive) {
        conn.ws.terminate();
        this.#drop(conn);
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        /* closed */
      }
    }
  }
}
