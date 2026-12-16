#!/usr/bin/env node
// Native messaging host `dev.mafw.companion`: Chrome starts it for the MAFW extension only (allowed_origins
// in the host manifest) and passes the caller's origin as the first argument. One message in, one out.
import fs from 'node:fs';
import { ensureToken, loadConfig } from '../src/config.js';
import { home } from '../src/paths.js';
import { answerNative, encodeMessage, readMessage } from '../src/native.js';

let reply;
try {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  reply = await answerNative(await readMessage(process.stdin), process.argv[2], { ensureToken, loadConfig });
} catch (err) {
  reply = { ok: false, error: err.message };
}
process.stdout.write(encodeMessage(reply), () => process.exit(0));
