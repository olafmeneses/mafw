import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { EXTENSION_ID, EXTENSION_ORIGIN } from '../src/native.js';

export const EXT_ID = EXTENSION_ID;
const hmac = (token, text) => crypto.createHmac('sha256', token).update(text).digest('hex');
const homeToken = () => fs.readFileSync(path.join(process.env.MAFW_HOME, 'token'), 'utf8').trim();
export const FAKE_AGENT = path.join(import.meta.dirname, 'fixtures/fake-agent.js');

/** A fresh MAFW_HOME for this test file (never the real ~/.mafw). */
export function tempHome(config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mafw-test-'));
  process.env.MAFW_HOME = dir;
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    port: 0,
    agent: 'testfake',
    agents: { testfake: { command: process.execPath, args: [FAKE_AGENT] } },
    ...config,
  }));
  return dir;
}

export async function startTestDaemon() {
  const { startDaemon } = await import('../src/daemon.js');
  return startDaemon({ port: 0 });
}

/**
 * A fake extension over WebSocket. onRpc(method, params) answers RPCs.
 * next(type, pred) waits for the next matching message (including ones already received).
 * It answers the companion's challenge with a proof made from `token` (default: MAFW_HOME/token) and
 * resolves once the companion's welcome proof checks out. `proof: 'bad' | 'none'` = an impostor:
 * resolves as soon as the socket is open, and never gets past the challenge.
 */
export function connectExt(port, { origin = EXTENSION_ORIGIN, onRpc = () => ({}), token, proof = 'good', profileId = 'a'.repeat(64) } = {}) {
  token ??= homeToken();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ext`, { headers: { origin } });
  const mine = crypto.randomBytes(32).toString('hex');
  let welcomed;
  const welcome = new Promise((resolve, reject) => {
    welcomed = { resolve, reject };
  });
  welcome.catch(() => {}); // impostors never wait for it
  const received = [];
  const waiters = [];
  const ext = {
    ws, received, rpcs: [],
    send: (msg) => ws.send(JSON.stringify(msg)),
    next(type, pred = () => true, timeoutMs = 5000) {
      const found = received.findIndex((m) => m.type === type && pred(m));
      if (found >= 0) return Promise.resolve(received.splice(found, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs);
        waiters.push({ type, pred, resolve: (m) => (clearTimeout(timer), resolve(m)) });
      });
    },
    /** Send a message with a reqId and wait for its ack. */
    async request(msg) {
      const reqId = Math.random().toString(36).slice(2);
      ext.send({ ...msg, reqId });
      return ext.next('ack', (m) => m.reqId === reqId);
    },
    close: () => ws.close(),
  };
  ext.closed = new Promise((resolve) => ws.once('close', (code) => {
    welcomed.reject(Object.assign(new Error(`closed ${code} before welcome`), { code }));
    resolve(code);
  }));
  ws.on('message', async (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.type === 'challenge' && proof !== 'none') {
      const p = proof === 'good' ? hmac(token, `ext|${port}|${msg.nonce}|${mine}|${profileId}`) : 'f'.repeat(64);
      ws.send(JSON.stringify({ type: 'hello', extVersion: '0.0.0', browser: 'test', profileId, nonce: mine, proof: p }));
    }
    if (msg.type === 'welcome') {
      if (msg.proof === hmac(token, `srv|${port}|${mine}|${ext.challenge?.nonce}|${profileId}`)) welcomed.resolve();
      else welcomed.reject(new Error('bad companion proof'));
      return;
    }
    if (msg.type === 'challenge') ext.challenge = msg;
    if (msg.type === 'rpc') {
      ext.rpcs.push(msg);
      try {
        ws.send(JSON.stringify({ type: 'rpcResult', id: msg.id, result: await onRpc(msg.method, msg.params) }));
      } catch (err) {
        ws.send(JSON.stringify({ type: 'rpcResult', id: msg.id, error: err.message }));
      }
      return;
    }
    const i = waiters.findIndex((w) => w.type === msg.type && w.pred(msg));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else received.push(msg);
  });
  return new Promise((resolve, reject) => {
    ws.once('open', () => (proof === 'good' ? welcome.then(() => resolve(ext), reject) : resolve(ext)));
    ws.once('unexpected-response', (req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.once('error', reject);
  });
}

export function passResult(params, status = 'pass', extra = {}) {
  const image = params.visual && status === 'pass' ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' : undefined;
  return { image, changeId: params.changeId, version: 0, url: params.url, status, failures: [], durationMs: 5, at: new Date().toISOString(), ...extra };
}

export async function http(port, token, method, p, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

export async function waitFor(fn, timeoutMs = 10000) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
