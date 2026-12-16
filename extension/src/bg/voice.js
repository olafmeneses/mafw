let owner;

export function discardVoice(tabId) {
  if (owner?.tabId !== tabId) return;
  owner.link.send({ type: 'voice', action: 'abort', tabId });
  owner = null;
}

export function voiceLevel({ tabId = owner?.tabId, level, error }) {
  if (!owner || tabId !== owner.tabId) return;
  if (error) owner = null;
  chrome.tabs.sendMessage(tabId, { type: 'mafw/voiceLevel', level, error }).catch(() => discardVoice(tabId));
}

export async function voice(link, action, tabId) {
  if (action === 'abort') { discardVoice(tabId); return { ok: true }; }
  if (action === 'start') {
    if (!link.connected()) return { error: 'Start the companion to dictate.' };
    if (owner) return { error: 'Already recording.' };
    const session = owner = { tabId, link };
    const result = await link.request({ type: 'voice', action, tabId });
    if (!result.ok && owner === session) discardVoice(tabId);
    return result;
  }
  if (action !== 'stop' || owner?.tabId !== tabId) return { error: 'Recording ended.' };
  owner = null;
  return link.request({ type: 'voice', action, tabId }, 110000);
}
