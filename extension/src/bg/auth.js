// The companion's key. The native messaging host `dev.mafw.companion` (written by `mafw install`) hands
// it over; Chrome starts that host only for this extension's id, so no page or other extension can ask.
// Cached in storage.session: memory only, and not readable by content scripts or user scripts.
export const NATIVE_HOST = 'dev.mafw.companion';

let hostMissing = false;
let pending = null;

/** True when the last attempt found no native host (the user has to run `mafw install`). */
export const nativeHostMissing = () => hostMissing;

/** {token, port} or null. `refresh` skips the cache (after the companion refused our proof). */
export function getKey({ refresh = false } = {}) {
  pending ??= (async () => {
    try {
      if (!refresh) {
        const { companionKey } = await chrome.storage.session.get('companionKey');
        if (companionKey?.token) return companionKey;
      }
      let reply;
      try {
        reply = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'token' });
      } catch (err) {
        // "Specified native messaging host not found." / "Access to the specified native messaging host is forbidden."
        hostMissing = /not found|forbidden|not registered/i.test(err?.message ?? '');
        return null;
      }
      hostMissing = false;
      if (!reply?.ok || typeof reply.token !== 'string') return null;
      const companionKey = { token: reply.token, port: Number(reply.port) || null };
      await chrome.storage.session.set({ companionKey });
      return companionKey;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

export async function forgetKey() {
  await chrome.storage.session.remove('companionKey');
}

const enc = new TextEncoder();

export async function hmacHex(token, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time compare of two hex strings of the same length. */
export function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
