const $ = id => document.getElementById(id);
const rows = [...document.querySelectorAll('li')];
const names = ['offline', 'agent', 'extension', 'permission', 'ready'];
const key = location.hash.slice(1) || sessionStorage.getItem('setup');
if (key) sessionStorage.setItem('setup', key);
history.replaceState(null, '', '/');
const tools = {
  Codex: ['codex login', 'https://developers.openai.com/codex/cli/'],
  'Claude Code': ['claude auth login', 'https://code.claude.com/docs/en/setup'],
  OpenCode: ['opencode auth login', 'https://opencode.ai/docs/'],
  Antigravity: ['agy login', 'https://antigravity.google/cli'],
};
let browserFirst = false;
let snapshot = {};
let failures = 0;
let messageTimer;
function notify(text) {
  clearTimeout(messageTimer);
  $('notice').textContent = text;
  messageTimer = setTimeout(() => { $('notice').textContent = ''; }, 6000);
}
async function request(action) {
  const response = await fetch('/' + action, {
    method: 'POST', headers: { 'X-MAFW-Setup': key }, signal: AbortSignal.timeout(action === 'refresh' ? 35000 : 5000),
  });
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}
function render(s) {
  snapshot = s;
  const agent = s.agents?.length > 0;
  const extension = s.connected && s.matching;
  const ready = [s.current, agent, extension, extension && s.scripts];
  const index = !s.current ? 0 : !agent && !browserFirst ? 1 : !extension ? 2 : !s.scripts ? 3 : !agent ? 1 : 4;
  const notes = [
    s.current ? 'Running on this computer' : s.version ? 'Update needed' : 'Waiting for connection',
    agent ? s.agents.join(' · ') : 'Sign in to one CLI',
    extension ? 'Connected' : s.connected ? 'Reload the matching build' : 'Waiting for connection',
    ready[3] ? 'Allowed' : 'Permission required',
  ];
  rows.forEach((row, i) => {
    row.classList.toggle('done', !!ready[i]);
    if (i === index) row.setAttribute('aria-current', 'step');
    else row.removeAttribute('aria-current');
    row.querySelector('small').textContent = notes[i];
  });
  if (s.platform) {
    const mac = s.platform === 'darwin';
    const platform = mac ? (s.arch === 'arm64' ? 'macOS · Apple Silicon' : 'macOS · Intel') :
      s.platform === 'win32' ? 'Windows x64' : 'Linux x64';
    $('platform').textContent = platform + ' / v' + s.version;
    if ($('folder').value !== s.folder) $('folder').value = s.folder;
    $('paste').textContent = mac ? 'Press ⌘⇧G in the folder picker, paste the path and press Return.' :
      s.platform === 'win32' ? 'Paste the path into the address bar and choose Select Folder.' :
      'Press Ctrl + L in the folder picker, paste the path and press Enter.';
    $('shortcut').textContent = mac ? 'Option + M' : 'Alt + M';
  }
  $('upgrade').textContent = s.connected && !s.matching ?
    'The connected extension is from another build. Load the folder below in the same profile to update it.' :
    'Use your usual browser profile. Leave this tab open while you finish setup.';
  $('skip').hidden = !!ready[3];
  $('recovery').hidden = !s.version && failures < 4;
  $('offline').querySelector('h1').textContent = s.version && !s.current ? 'Update the companion' :
    failures >= 4 ? 'Companion offline' : 'Starting MAFW';
  if (document.body.dataset.view === names[index]) return;
  document.body.dataset.view = names[index];
  $('step').textContent = index === 4 ? 'Setup complete' : 'Setup / 0' + (index + 1) + ' of 04';
  for (const name of names) $(name).hidden = name !== names[index];
  notify('');
}
function chooseBrowser(brave) {
  $('chrome').setAttribute('aria-pressed', String(!brave));
  $('brave').setAttribute('aria-pressed', String(brave));
  $('address').value = brave ? 'brave://extensions' : 'chrome://extensions';
}
$('chrome').onclick = () => chooseBrowser(false);
$('brave').onclick = () => chooseBrowser(true);
chooseBrowser(!!navigator.brave);
$('provider').onchange = () => {
  const name = $('provider').value;
  const [command, url] = tools[name];
  $('login').value = command;
  $('install').textContent = 'Get ' + name + ' ↗';
  $('install').href = url;
};
$('provider').onchange();
for (const button of document.querySelectorAll('[data-copy]')) {
  button.onclick = async () => {
    const field = $(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(field.value);
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = 'Copy'; }, 1700);
    } catch {
      field.select();
      notify('Use your keyboard to copy the selected text.');
    }
  };
}
$('skip').onclick = () => { browserFirst = true; render(snapshot); };
$('reveal').onclick = () => request('folder').catch(() => notify('Copy the path and paste it into the folder picker.'));
$('details').onclick = () => request('details').catch(() => notify('Open the extensions page and select Details under MAFW.'));
$('refresh').onclick = async () => {
  $('refresh').disabled = true;
  $('refresh').textContent = 'Checking…';
  try {
    await request('refresh');
    render(await request('status'));
    if (!snapshot.agents.length) notify('No signed-in agent found. Check your CLI login and restart the companion if your PATH changed.');
  } catch { notify('Could not refresh. Try again after the companion starts.'); }
  finally { $('refresh').disabled = false; $('refresh').textContent = 'Check again'; }
};
async function poll() {
  try {
    const state = await request('status');
    failures = 0;
    render(state);
  } catch {
    failures++;
    if (failures >= 2 || !snapshot.current) render({});
  }
  setTimeout(poll, document.body.dataset.view === 'ready' ? 5000 : 1500);
}
render({});
poll();
