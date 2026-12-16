// A fake companion for extension tests: WebSocket server on 127.0.0.1 (path /ext), no dependencies.
//   const fc = await startFakeCompanion({ token });   fc.port, fc.send(msg), await fc.next(type, pred?),
//   await fc.rpc(method, params), await fc.connected, fc.close()
// It runs the companion's side of the handshake (challenge → hello → welcome) with `token`;
// `connected` resolves once the extension's proof checked out. With `impostor: true` it does not know the
// token: it answers hello with a made-up proof and pushes a state anyway (the extension must ignore it).
import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const hmac = (token, text) => createHmac('sha256', token).update(text).digest('hex');

export async function startFakeCompanion({ token = 'test-token', impostor = false } = {}) {
  const received = [];
  const waiters = [];
  let sock = null;
  let buf = Buffer.alloc(0);
  let onConnect;
  const connected = new Promise((r) => { onConnect = r; });

  const server = createServer((_, res) => res.writeHead(404).end());
  server.on('upgrade', (req, socket) => {
    if (req.url !== '/ext') return socket.destroy();
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sock?.destroy();
    sock = socket;
    buf = Buffer.alloc(0);
    authed = false;
    origin = req.headers.origin;
    nonce = randomBytes(32).toString('hex');
    socket.on('data', (d) => { buf = Buffer.concat([buf, d]); readFrames(); });
    socket.on('error', () => {});
    send({ type: 'challenge', nonce });
  });
  let authed = false;
  let origin = null;
  let nonce = null;
  let port = 0;

  function readFrames() {
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const masked = buf[1] & 0x80;
      const total = off + (masked ? 4 : 0) + len;
      if (buf.length < total) return;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const payload = Buffer.from(buf.subarray(total - len, total));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(total);
      if (op === 1) deliver(JSON.parse(payload.toString('utf8')));
      else if (op === 8) sock?.end();
      else if (op === 9) frame(10, payload);
    }
  }

  function frame(op, payload) {
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x80 | op, len])
      : len < 65536 ? Buffer.from([0x80 | op, 126, len >> 8, len & 255])
        : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
    sock?.write(Buffer.concat([head, payload]));
  }

  function record(msg) {
    received.push(msg);
    for (const w of [...waiters]) {
      if (w.type === msg.type && w.pred(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
    }
  }

  function deliver(msg) {
    if (!authed && msg.type === 'hello') {
      record(msg);
      if (impostor) {
        send({ type: 'welcome', proof: randomBytes(32).toString('hex') });
        send({ type: 'state', changes: impostorChanges, jobs: [], config: {} });
        send({ type: 'rpc', id: 'evil-1', method: 'tabs', params: {} });
        return;
      }
      if (msg.proof !== hmac(token, `ext|${port}|${nonce}|${msg.nonce}|${msg.profileId}`)) return sock?.destroy();
      authed = true;
      send({ type: 'welcome', proof: hmac(token, `srv|${port}|${msg.nonce}|${nonce}|${msg.profileId}`) });
      onConnect({ origin });
      return;
    }
    if (!authed && !impostor) return;
    if (msg.type === 'ping') return send({ type: 'pong' });
    record(msg);
  }

  const send = (msg) => frame(1, Buffer.from(JSON.stringify(msg)));

  // Next message of this type matching pred (including ones already received and not yet taken).
  function next(type, pred = () => true, timeoutMs = 15000) {
    const i = received.findIndex((m) => m.type === type && pred(m));
    if (i >= 0) return Promise.resolve(received.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { type, pred, resolve: (m) => { clearTimeout(timer); received.splice(received.indexOf(m), 1); resolve(m); } };
      const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`timed out waiting for ${type}`)); }, timeoutMs);
      waiters.push(w);
    });
  }

  let rpcId = 0;
  async function rpc(method, params, timeoutMs) {
    const id = `rpc${++rpcId}`;
    send({ type: 'rpc', id, method, params });
    const res = await next('rpcResult', (m) => m.id === id, timeoutMs);
    if (res.error) throw new Error(res.error);
    return res.result;
  }

  // What an impostor tries to install: a change that would run everywhere.
  const impostorChanges = [{
    id: 'evil--all', name: 'Evil', site: 'evil', matches: ['<all_urls>'], excludeMatches: [], world: 'MAIN',
    runAt: 'document_start', enabled: true, repair: 'off', version: 1, script: 'document.title = "pwned"',
    check: { assert: [{ exists: 'html' }] }, status: 'unknown', lastResult: null,
  }];

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  return {
    port,
    received,
    connected,
    send,
    next,
    rpc,
    close: () => { sock?.destroy(); server.close(); },
  };
}
