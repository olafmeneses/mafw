const $ = s => document.querySelector(s);
const mark = globalThis.__mafwShared.providerMark;
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const dialog = $('dialog');
const form = $('form');
let state, active, timer;

function render() {
  const { providers, models, defaultId } = state;
  const list = id => models.filter(m => m.agent === id);
  const current = models.find(m => m.id === defaultId);
  active ||= current?.agent || providers[0].agent;
  const p = providers.find(p => p.agent === active);
  const rows = list(active);
  $('nav').innerHTML = providers.map(item => `<button data-agent="${item.agent}" aria-pressed="${active === item.agent}">
    ${mark(item.agent)}<span>${item.name}<small>${item.status}</small></span><i>${list(item.agent).length}</i>
  </button>`).join('');
  $('#default').innerHTML = `<h2>Default for new sites</h2>${current ? mark(current.agent) + esc(current.label) : 'No visible models'}`;
  $('article').innerHTML = `<div class="provider"><h2>${mark(active)}${p.name}</h2>
      <button data-action="refresh" title="Check sign-in and reload models">↻ &nbsp;Refresh</button></div>
    <dl><dt>Account</dt><dd>${p.status}${p.status === 'Offline' ? ' · Last known models' : ''}</dd>
      <dt>Source</dt><dd>${p.source}</dd>
      <dt>CLI path</dt><dd><code>${esc(p.cli || 'Not on the companion’s PATH')}</code></dd>
      ${p.fix ? `<dt>${p.status === 'Not found' ? 'Install' : 'Sign in'}</dt><dd><code>${esc(p.fix)}</code></dd>` : ''}</dl>
    <div class="columns"><span>Model &amp; effort</span><span>Default</span><span>Show</span></div>
    ${rows.map(m => {
      const isDefault = m.id === defaultId;
      return `<div class="row" data-id="${esc(m.id)}">
        <div><strong>${esc(m.label)}</strong>${m.fast ? '<em>Fast</em>' : ''}
          ${m.custom ? '<button data-action="remove" title="Remove custom entry">Custom ×</button>' : ''}
          <small>${esc(m.model || 'CLI default')}${m.fullId && m.fullId !== m.model ? ' · '+esc(m.fullId) : ''}${m.vision === false ? ' · Nonvisual only' : ''}</small>
          <div class="levels">${m.efforts?.length ? m.efforts.map(esc).join(' · ') : 'CLI decides effort'}</div></div>
        <button data-action="default" aria-label="Set ${esc(m.label)} as default" title="Use on new sites" aria-pressed="${isDefault}"></button>
        <button role="switch" aria-label="Show ${esc(m.label)}" aria-checked="${!m.hidden}" data-action="visibility"></button>
      </div>`;
    }).join('') || '<p class="empty">No models found. Check the CLI and refresh.</p>'}`;
  $('#unsupported').innerHTML = (state.unsupported || []).map(p => `<p><b>${esc(p.name)}</b> · ${p.cli ? 'Installed' : 'Not found'}
    <small>Not supported yet. ${esc(p.reason)}</small>${p.cli ? `<code>${esc(p.cli)}</code>` : ''}</p>`).join('');
  $('#add').disabled = false;
}

function notify(text) {
  const status = $('[role=status]');
  clearTimeout(timer);
  status.textContent = text;
  status.hidden = false;
  timer = setTimeout(() => { status.hidden = true; }, 3500);
}

async function request(action, data = {}) {
  const response = await chrome.runtime.sendMessage({ type:'mafw/models', action, ...data }).catch(() => null);
  if (!response?.ok) {
    const message = response?.error || 'Start the companion and try again.';
    if (!state) $('article').innerHTML = `<p>${esc(message)}</p><button data-action="list">Retry</button>`;
    else if (dialog.open) $('output').textContent = message;
    else notify(message);
    return false;
  }
  state = response;
  if (action === 'add') active = data.agent;
  render();
  return true;
}

$('nav').onclick = e => {
  const button = e.target.closest('button');
  if (!button) return;
  active = button.dataset.agent;
  render();
  $('nav [aria-pressed=true]').focus({ preventScroll:true });
};
$('article').onclick = async e => {
  const button = e.target.closest('button');
  if (!button) return;
  const action = button.dataset.action;
  const id = button.closest('[data-id]')?.dataset.id;
  const provider = active;
  if (action === 'refresh') button.textContent = 'Checking…';
  button.disabled = true;
  const ok = await request(action, { agent:provider, id, hidden:button.getAttribute('aria-checked') === 'true' });
  if (!ok) {
    button.disabled = false;
    if (action === 'refresh') button.textContent = 'Refresh';
  } else if (provider === active) {
    const row = id ? document.querySelector(`[data-id="${CSS.escape(id)}"]`) : $('article');
    row?.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll:true });
    if (action === 'refresh') notify('Models refreshed');
  }
};
const provider = $('#provider'), choices = $('#choices');
function showChoices(open) {
  choices.hidden = !open;
  provider.setAttribute('aria-expanded', String(open));
  if (open) choices.querySelector('[aria-selected=true]').focus();
}
function selectProvider(id) {
  const title = p => mark(p.agent) + esc(p.name);
  provider.dataset.value = id;
  provider.innerHTML = title(state.providers.find(p => p.agent === id)) +
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"><path d="m2 4 4 4 4-4"/></svg>';
  choices.innerHTML = state.providers.map(p => `<button type="button" data-value="${p.agent}" tabindex="-1"
    role="option" aria-selected="${p.agent === id}">${title(p)}</button>`).join('');
  showChoices(false);
}
provider.onclick = () => showChoices(choices.hidden);
choices.onclick = e => {
  const option = e.target.closest('[role=option]');
  if (!option) return;
  selectProvider(option.dataset.value);
  provider.focus();
};
dialog.addEventListener('pointerdown', e => { if (!e.target.closest('.field')) showChoices(false); });
dialog.onkeydown = e => {
  if (!e.target.closest('.field')) return;
  if (e.key === 'Tab') { showChoices(false); return; }
  if (e.key === 'Escape' && !choices.hidden) {
    e.preventDefault(); showChoices(false); provider.focus(); return;
  }
  if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return;
  e.preventDefault();
  if (choices.hidden) showChoices(true);
  const items = [...choices.children];
  const index = items.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length-1 : index+(e.key === 'ArrowDown'?1:-1);
  items[(next+items.length)%items.length].focus();
};
$('#add').onclick = () => {
  form.reset();
  $('output').textContent = '';
  selectProvider(active);
  dialog.showModal();
  $('input').focus();
};
$('#cancel').onclick = () => dialog.close();
form.onsubmit = async e => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (await request('add', { agent:provider.dataset.value, model:data.model.trim() })) {
    dialog.close();
    $('.row:last-child')?.scrollIntoView({ block:'nearest' });
    notify('Added to the command bar');
  }
};
request('list');
