// Popup state arrives over the mafw-popup port. Actions use chrome.runtime.sendMessage.
import { lineDiff, retarget } from "./diff.js";
import { setupHelp } from "./setup-help.js";

const { promptText, fmtElapsed } = globalThis.__mafwShared;
const ACTIVE = new Set(["queued", "running", "previewing"]);
const SEVERITY = { broken: 0, review: 1, run: 2, unknown: 3, ok: 4, off: 5 };
const CACHE_KEY = "mafw.popup.state";
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

const help = setupHelp(chrome.runtime.getManifest(), navigator.platform);

const ui = {
  voiceNotice: null,
  state: null,          // getState response
  tab: null,            // {id, url, fav}
  q: "",                // search
  sel: null,            // data-key of the selected list item
  detail: null,         // active change and its timeline
  othersOpen: false,    // "Other sites" expanded
  openSites: new Set(), // sites expanded inside Other sites
  pending: {},          // optimistic patches by changeId
  errors: {},           // changeId -> why the companion refused the last action
  menu: null,           // {key, sel, confirm, back}
  spend: false,
};

const $ = (s, r = document) => r.querySelector(s);
$("#manage").onclick = () => chrome.runtime.openOptionsPage();
const app = $("#app"), list = $("#list"), q = $("#q"), hero = $("#modify");

// ---------- glyphs (static strings only; user text always goes through textContent) ----------

const svg = (d, s = 10, extra = "") => `<svg width="${s}" height="${s}" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
const KEY = {
  cmd: svg('<path d="M3.7 3.7V2.6a1.1 1.1 0 1 0-1.1 1.1h4.8a1.1 1.1 0 1 0-1.1-1.1v4.8a1.1 1.1 0 1 0 1.1-1.1H2.6a1.1 1.1 0 1 0 1.1 1.1z"/>', 10, 'stroke-width="1.05"'),
  opt: svg('<path d="M1.3 2.8h2.4l2.6 4.4h2.4M6.2 2.8h2.5"/>'),
  shift: svg('<path d="M5 1.6 8.6 5.6H6.6v2.8H3.4V5.6H1.4z"/>', 10, 'stroke-width="1.1"'),
  enter: svg('<path d="M8.3 2v3.3H2M4 3.3 2 5.3l2 2"/>'),
  del: svg('<path d="M3.6 2.2h4.8v5.6H3.6L1.2 5z M5 4l2 2M7 4 5 6"/>', 10, 'stroke-width="1.05"'),
};
const I = {
  power: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5v5"/><path d="M4.6 4.6a4.8 4.8 0 1 0 6.8 0"/></svg>',
  wrench: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.2 2.6a3.2 3.2 0 0 0-3.9 4.1L2.6 10.4a1.4 1.4 0 0 0 2 2l3.7-3.7a3.2 3.2 0 0 0 4.1-3.9l-2 2-1.7-.4-.4-1.7z"/></svg>',
  pencil: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12.5h3l6.5-6.5-3-3L3 9.5v3Z"/></svg>',
  rewind: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4v3h3"/><path d="M3.4 7A5 5 0 1 1 4.6 11.4"/></svg>',
  undo: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 3.5 2.5 6.5l3 3"/><path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/></svg>',
  fix: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.6 1.8 3.5 9h4l-.6 5.2L12 7H8z"/></svg>',
  stop: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><rect x="5.9" y="5.9" width="4.2" height="4.2" rx=".8" fill="currentColor" stroke="none"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>',
  version: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="2.4"/><path d="M8 1.5v4M8 10.5v4" stroke-linecap="round"/></svg>',
  back: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 2.5 3.7 5l2.5 2.5"/></svg>',
  chev: '<svg class="chev" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 3.8 2.5 2.5 2.5-2.5"/></svg>',
  copy: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><rect x="3.8" y="3.8" width="6" height="6" rx="1.3"/><path d="M2.2 8V3.3c0-.6.5-1.1 1.1-1.1H8"/></svg>',
  check: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.6 6.3 2.2 2.2 4.6-4.8"/></svg>',
};

// ---------- helpers ----------

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v; // static glyph strings only
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const raw = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; };
const kbd = (k) => h("kbd", { html: KEY[k] || "", text: KEY[k] ? null : k });

function siteOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.hostname.replace(/^www\./, "");
  } catch (_) { return null; }
}

function age(iso) {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + " m";
  if (s < 86400) return Math.floor(s / 3600) + " h";
  if (s < 14 * 86400) return Math.floor(s / 86400) + " d";
  if (s < 60 * 86400) return Math.floor(s / 604800) + " w";
  return Math.floor(s / 2592000) + " mo";
}
const ago = (iso) => { const a = age(iso); return !a ? "" : a === "now" ? "just now" : a + " ago"; };

function elapsed(iso) {
  return fmtElapsed(Math.max(0, Date.now() - (Date.parse(iso) || Date.now())));
}

function usd(v) {
  if (typeof v !== "number" || !isFinite(v)) return null;
  if (v <= 0) return "$0";
  if (v < .01) return "<$0.01";
  if (v < 100) return "$" + v.toFixed(2);
  return "$" + Math.round(v).toLocaleString("en-US");
}

function oneLine(s, n = 90) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

async function send(msg) {
  try { return (await chrome.runtime.sendMessage(msg)) || { ok: false }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

// ---------- model ----------

const S = () => ui.state || {};
const changes = () => (S().changes || []).map(changeView);
const jobs = () => S().jobs || [];
// Older changes can be named after the selector. Leave their files and IDs alone.
const selectorTitle = /(?:^|\s)(?:(?:div|span|aside|nav|section|article|header|button|a|li|p|img|ul|ol)[.#]|[.#][\w-]+\s*$|\[data-|:nth-child\()/i;
function changeView(c) {
  const view = {...c,...ui.pending[c.id]};
  if (!view.name || selectorTitle.test(view.name)) {
    const prompt = oneLine(view.prompt || "", 65);
    view.name = prompt && !selectorTitle.test(prompt) ? prompt[0].toUpperCase()+prompt.slice(1) : "Saved change";
  }
  return view;
}
const changeById = (id) => changes().find((c) => c.id === id);
const activeJobFor = (id) => jobs().find((j) => j.changeId === id && ACTIVE.has(j.status));
const waitingFor = (id) => jobs().find((j) => j.changeId === id && j.status === "awaiting_approval");
const thisSite = () => (ui.tab ? siteOf(ui.tab.url) : null);
const canModify = () => { const s = S(); return !!(thisSite() && ui.state && s.connected && s.userScriptsAvailable !== false); };

function stOf(c) {
  if (activeJobFor(c.id)) return "run";
  if (c.enabled === false) return "off";
  if (waitingFor(c.id)) return "review";
  if (c.status === "fixing") return "run";
  return SEVERITY[c.status] != null ? c.status : "unknown";
}
// Broken first (it needs you and has no card); otherwise oldest first, so rows never jump when a status changes.
const bySeverity = (a, b) => (stOf(b) === "broken") - (stOf(a) === "broken") || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.name).localeCompare(String(b.name));

function creatingJobs(site) {
  const known = new Set((S().changes || []).map((c) => c.id));
  return jobs().filter((j) => ACTIVE.has(j.status) && (!j.changeId || !known.has(j.changeId)) && (!site || siteOf(j.url) === site));
}

function resultLine(c) {
  const r = c.lastResult;
  if (!r) return { text: "Not checked yet" };
  const when = r.at ? " · " + ago(r.at) : "";
  if (r.status === "pass") return { text: "Check passed" + when };
  if (r.status === "skipped") return { text: "Check skipped on the last page" + when };
  if (r.status === "error") return { text: "The script stopped before it finished" + when, bad: true };
  const f = (r.failures || [])[0];
  return { text: oneLine(f?.assertion?.message || (f?.assertion?.js ? "The change didn’t pass its check" : f?.detail || "Check failed"), 100) + when, bad: true };
}

// ---------- actions ----------

async function patchChange(id, patch) {
  ui.pending[id] = Object.assign({}, ui.pending[id], patch);
  render();
  const r = await send({ type: "mafw/setChange", changeId: id, patch });
  if (!r.ok) { delete ui.pending[id]; refused(id, r); }
}

function refused(id, r) {
  if (r.error) { ui.errors[id] = r.error; if (id && ui.detail?.id !== id) return showHistory(id); }
  render();
}

function openPicker(changeId) {
  if (!ui.tab || !canModify()) return;
  send({ type: "mafw/openPicker", tabId: ui.tab.id, changeId: changeId || undefined });
  window.close();
}

async function deleteChange(id) {
  const before = ui.state.changes;
  delete ui.errors[id];
  ui.state.changes = before.filter((x) => x.id !== id);
  closeMenu();
  render();
  const r = await send({ type: "mafw/deleteChange", changeId: id });
  if (!r.ok) { ui.state.changes = before; refused(id, r); }
}

async function revertTo(id, version) {
  closeMenu();
  delete ui.errors[id];
  const r = await send({ type: "mafw/revert", changeId: id, version });
  if (!r.ok) refused(id, r);
  else if (ui.detail?.id === id) list.scrollTop = 0;
}

async function simple(id, msg, ok) {
  closeMenu();
  const r = await send(msg);
  if (!r.ok) refused(id, r); else if (ok) toast(ok);
}

function toast(text) {
  app.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast", role: "status", text });
  app.append(t);
  setTimeout(() => t.remove(), 3200);
}

// ---------- list items ----------

function changeRow(c) {
  const key = "c:" + c.id;
  const title = c.name || c.prompt || "Untitled change";
  const switcher = h("button", { class:"switch", type:"button", role:"switch", disabled:!S().connected || !!activeJobFor(c.id),
    "aria-label":stOf(c)==="broken" ? title+" · "+(c.registrationError || "Check failed") : title, "aria-checked":String(c.enabled !== false),
    onclick:() => { select(key); patchChange(c.id, {enabled:c.enabled === false}); } });
  const actions = h("button", { class:"more", type:"button", "data-key":"act:"+c.id, "aria-label":"Actions for "+title,
    "aria-haspopup":"menu", onclick:() => { select(key); openMenu(); } },
    raw('<svg viewBox="0 0 18 18" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="3" cy="9" r="1.45"/><circle cx="9" cy="9" r="1.45"/><circle cx="15" cy="9" r="1.45"/></svg>'));
  return h("div", { class:"row-wrap" },
    h("button", {class:"pp-row", type:"button", role:"option", "data-key":key, "data-st":stOf(c),
      "aria-selected":String(ui.sel === key), title, onclick:() => { select(key); showHistory(c.id); } },
      h("span",{class:"n",text:title})), h("div",{class:"row-tools"},switcher,actions));
}

// Detailed records are fetched only while looking at one change. The popup's live
// state contains just the most recent jobs, so it cannot reconstruct old versions.
function showHistory(id, code = false) {
  closeMenu(false);
  ui.detail = {id, code, scroll:list.scrollTop, prompts:new Map()};
  list.scrollTop = 0;
  render();
  $(".history-back")?.focus({preventScroll:true});
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    list.animate([{transform:"translateX(20px)",opacity:.4},{transform:"none",opacity:1}],{duration:225,easing:"ease-out"});
}

function backToList() {
  app.querySelector(".toast")?.remove();
  const detail = ui.detail;
  ui.detail = null;
  render();
  list.scrollTop = detail.scroll;
  if (ui.searching) q.focus();
  else focusKey("c:"+detail.id);
}

const repairModeText = {
  ask: "Ask: drafts and checks a fix before asking whether to apply it.",
  auto: "Auto: drafts and applies a fix if it passes.",
  off: "Off: checks report breakage without starting a repair.",
};
const modelName = ({provider, label, id}) => [provider, label || id].filter(Boolean).join(" · ");

function repairSettings(c, busy) {
  if (!S().connected) return null;
  const models = S().config?.models || [], saved = c.repairModel;
  const available = !c.repairIssue && models.some(m => m.id === saved?.id);
  const choice = models.length ? h("select", { "aria-label":"Repair model", disabled:busy, onchange: async e => {
    const control = e.currentTarget;
    control.disabled = true;
    delete ui.errors[c.id];
    const r = await send({type:"mafw/setRepairModel", changeId:c.id, model:control.value});
    if (!r.ok) refused(c.id, r);
  }},
    !available && h("option", {value:"", selected:true, disabled:true}, saved ? modelName(saved) + " (unavailable)" : "Choose a model"),
    models.map(m => h("option", {value:m.id, selected:available && m.id === saved?.id}, modelName(m))))
    : h("span", {text:saved ? modelName(saved) : "No model selected"});
  return h("div", {class:"repair-settings"},
    h("label", {}, h("span", {text:"Repair model"}), choice),
    h("p", {text:repairModeText[c.repair] || repairModeText.off}),
    (saved || models.length) && h("p", {text:"Drafting can send page context to this provider and use quota."}),
    c.repairIssue && h("p", {class:"err", role:"status", text:c.repairIssue}),
    c.repairIssue && (!models.length || saved) && h("button", {type:"button", class:"ghost sm",
      onclick:() => chrome.runtime.openOptionsPage()}, "Manage models"));
}

function historyView(c) {
  const d = ui.detail, job = activeJobFor(c.id), review = waitingFor(c.id);
  const marker = [c.version,c.costUsd,S().connected].join("/");
  if (d.marker !== marker && S().connected) {
    d.marker = marker;
    send({type:"mafw/history",changeId:c.id}).then(result => {
      if (ui.detail !== d || marker !== d.marker) return;
      d.history = result.history;
      d.error = !result.ok && "History unavailable. Reopen to retry.";
      render();
    });
  }
  const rows = d.history || (c.versions || [c.version]).map(version => ({version, prompt:version === 1 ? c.prompt : null}));
  const status = resultLine(c);
  const registrationError = c.enabled !== false && c.registrationError;
  const failure = registrationError ? "Registration failed" : status.bad ? "Check failed" : null;
  const editable = c.site === thisSite() && canModify() && !job && !review;
  const head = h("div",{class:"history-head"},
    h("button",{class:"history-back", "data-key":"back", onclick:backToList},raw(I.back),"Changes"),
    editable && h("button",{class:"chromebtn sm", "data-key":"edit:"+c.id, onclick:()=>openPicker(c.id)},raw(I.pencil),"Edit"));
  const body = h("section",{class:"history","aria-label":"Change history"},head,
    h("h1",{text:c.name || "Untitled change"}),
    h("div",{class:"health"+(!review && failure ? " bad":"")},
      job ? job.step : review ? "Fix ready to review" : c.enabled === false ? "Off" : failure || status.text,
      h("span",{text:c.costUsd == null ? "Cost unknown" : usd(c.costUsd)+" total"})),
    registrationError && h("p",{class:"err",role:"alert",text:registrationError+" Turn this change off and back on to retry."}),
    repairSettings(c, !!job || !!review),
    !registrationError && !c.repairIssue && stOf(c)==="broken" && editable && h("button",{class:"ghost sm",onclick:()=>simple(c.id,
      {type:"mafw/repairNow",changeId:c.id,tabId:ui.tab?.id},"Repair started")},"Repair now"),
    (ui.errors[c.id] || d.error) && h("p",{class:"err",role:"alert",text:ui.errors[c.id] || d.error}));
  if (review?.draft) {
    body.append(h("button",{class:"ghost sm",onclick:()=>{d.code=!d.code;render();}},d.code?"Show history":"Review code"));
    if (d.code) {
      const pre = h("pre",{class:"diff",tabindex:"0","aria-label":"Proposed changes"});
      const display = text => String(text || "").replace(/^\/\* (?:review-agent|mafw-fake): [^\n]*?\*\/\s*\n/, "");
      const lines = [...lineDiff(display(c.script),display(review.draft.script),2),
        ...lineDiff(JSON.stringify(c.check,null,2),JSON.stringify(review.draft.check,null,2),1)];
      for (const l of lines) pre.append(h("span",{class:l.kind==="-"?"del":l.kind==="+"?"add":"ctx",
        text:l.kind==="gap"?"…":l.kind+" "+l.text}));
      body.append(pre, reviewActions(review,true));
      return body;
    }
  }
  body.append(h("h2",{text:"History"}));
  const entries = h("ol",{class:"timeline"});
  for (const v of [...rows].reverse()) {
    const current = v.version === c.version;
    const turn = jobs().find(j=>j.changeId===c.id && j.version===v.version && j.status==="done" && j.endedAt >= c.createdAt);
    const prompt = v.restoredFrom ? "Restored version "+v.restoredFrom : v.kind === "repair" ? "Automatic repair" :
      v.prompt || turn?.prompt || (v.version===1 ? c.prompt : null);
    // A late history response must not replace the prompt someone is expanding.
    if (prompt && d.prompts.get(v.version)?.textContent !== prompt) d.prompts.set(v.version, promptText(prompt));
    const model = v.model || turn?.modelLabel || turn?.model;
    const amount = v.costUsd ?? turn?.costUsd;
    const duration = Date.parse(turn?.endedAt) - Date.parse(turn?.startedAt);
    const caption = [model, duration > 0 && fmtElapsed(duration), amount != null && usd(amount)].filter(Boolean).join(" · ");
    const action = !current && !job && !review && S().connected && h("button",{class:"restore", "data-key":"restore:"+v.version,
      "aria-label":"Restore version "+v.version, onclick:async e=>{
        e.currentTarget.disabled=true; await revertTo(c.id,v.version);
      }},raw(I.rewind),"Restore");
    entries.append(h("li",{class:current?"current":""},
      h("div",{class:"revision","aria-live":current ? "polite" : null},h("b",{text:"v"+v.version}),current && h("strong",{text:"Current"}),
        v.updatedAt && h("time",{title:new Date(v.updatedAt).toLocaleString(),text:ago(v.updatedAt)}),action),
      prompt ? h("div", {class:"request"}, d.prompts.get(v.version)) :
        h("p",{text:v.summary || (!selectorTitle.test(v.name) && v.name) || "Saved version"}),
      v.summary && prompt && v.summary !== prompt && h("p",{class:"summary",text:v.summary}),
      caption && h("small",{text:caption})));
  }
  body.append(entries);
  if (review?.draft) body.append(reviewActions(review,true));
  return body;
}


function createRow(j) {
  const key = "j:" + j.id;
  return h("div", {class:"job-entry"}, promptText(j.prompt || "New change"),
    h("button", {
      class: "pp-row", type: "button", role: "option", "data-key": key, "data-st": "run", "aria-selected": String(ui.sel === key),
      onclick: () => { select(key); openMenu(); },
    }, h("span", { class: "t", text: j.step || (j.status === "queued" ? "Waiting" : "Starting") }),
    h("span", { class: "acc", "data-since": j.startedAt || "", text: elapsed(j.startedAt) }), raw(I.chev)));
}

function stoppedRow(job) {
  return h("div", {class:"job-entry stopped"}, promptText(job.prompt),
    h("button", {class:"ghost sm", type:"button", text:"Continue", onclick: async e => {
      const button = e.currentTarget;
      button.disabled = true;
      const result = await send({type:"mafw/resumeJob", jobId:job.id, tabId:ui.tab.id});
      if (result.ok) window.close();
      else { button.disabled = false; toast(result.error || "Couldn’t continue."); }
    }}));
}

function reviewActions(job, detail = false) {
  const button = (approve) => h("button", {
    class:approve ? "chromebtn" : "ghost", type:"button",
    "data-key":(approve ? "ap:" : "rj:") + job.id,
    text:approve ? (detail ? "Approve & apply" : "Approve") : "Reject",
    onclick:async e => {
      const row = e.currentTarget.parentElement;
      for (const control of row.children) control.disabled = true;
      const result = await send({type:approve ? "mafw/approve" : "mafw/reject", jobId:job.id});
      if (!result.ok) { refused(job.changeId,result); return; }
      if (ui.detail?.id === job.changeId) backToList();
      toast(approve ? "Fix applied" : "Rejected · repair paused");
    }
  });
  return h("div", {class:detail ? "review-actions" : "pp-need-act"},
    detail ? [button(false),button(true)] : [button(true),button(false)]);
}

function needCard(job) {
  const c = changeById(job.changeId);
  const after = (job.draft || {}).script;
  const onThis = c && c.site === thisSite();
  const accBits = ["repair"];
  if (c && !onThis) accBits.push(c.site);
  else if (job.costUsd > 0) accBits.push(usd(job.costUsd));
  const summary = c && job.draft && retarget(c,job.draft)
    ? "Found the same element in its new location. Only the target changed." : job.summary;
  const card = h("div", { class: "pp-need", "data-job": job.id },
    h("div", { class: "pp-need-h" }, h("span", { class: "dot", "data-st": "review", "aria-hidden": "true" }, h("i")), h("b", { text: c ? c.name : job.changeId }), h("span", { class: "acc", text: accBits.join(" · ") })),
    summary ? h("p", { text: summary }) : null,
    job.modelLabel && h("p", { class:"repair-provider", text:"Drafted with " + modelName({provider:job.modelProvider, label:job.modelLabel}) }));
  if (c && typeof after === "string") card.append(h("button", {class:"review-code", onclick:()=>showHistory(c.id,true)}, "Review changes"));
  card.append(reviewActions(job));
  return card;
}

function notice(st, title, body) {
  const step = /^(\d)\. /.exec(title);
  const marker = step
    ? h("span", { class:"number", "data-st":st, text:st === "ok" ? "✓" : step[1] })
    : h("span", { class:"dot", "data-st":st, "aria-hidden":"true" }, h("i"));
  return h("div", { class:"pp-off", role:"status" },
    h("div", { class:"pp-off-h" }, marker, step ? title.slice(3) : title), body);
}

function cmdLine(cmd) {
  const btn = h("button", { type: "button", class: S().userScriptsAvailable ? "chromebtn sm" : "ghost sm", "data-key": "copy", "aria-label": "Copy " + cmd, html: I.copy },
    h("span", { text: "Copy" }));
  btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(cmd); } catch (_) { btn.textContent = "Retry"; return; }
    btn.innerHTML = I.check; btn.append(h("span", { text: "Copied" }));
    setTimeout(() => { btn.innerHTML = I.copy; btn.append(h("span", { text: "Copy" })); }, 1600);
  });
  return h("div", { class: cmd.length > 28 ? "cmd install" : "cmd" }, h("code", { text: cmd }), btn);
}

function companionHelp({ missing = false, saved = false } = {}) {
  const command = missing ? help.installCommand : help.startCommand;
  return h("div", { class: "act" },
    h("p", { text: (saved ? "Saved changes still run. " : "") + (missing ? help.missing : help.stopped) }),
    command ? cmdLine(command) : h("button", { class: "chromebtn sm", type: "button", text: "Download MAFW Setup",
      onclick: () => chrome.tabs.create({ url: help.downloads }) }),
    saved ? h("div", { class: "listening", text: "Checking automatically…" }) : null);
}

function siteGroup(name, cs) {
  const key = "s:" + name, isOpen = ui.openSites.has(name);
  const worst = cs.map(stOf).sort((a, b) => SEVERITY[a] - SEVERITY[b])[0];
  const row = h("button", {
    class: "pp-row site", type: "button", role: "option", "data-key": key, "data-st": worst, "aria-selected": String(ui.sel === key), "aria-expanded": String(isOpen),
    onclick: () => { select(key); toggleSite(name); },
  }, h("span", { class: "dot", "aria-hidden": "true" }, h("i")), h("span", { class: "t" }, h("span", { class: "n", text: name })),
  h("span", { class: "acc", text: String(cs.length) }), raw(I.chev));
  return isOpen ? [row, h("div", { class: "pp-group" }, cs.sort(bySeverity).map(changeRow))] : [row];
}

function bucket(cs) {
  const m = new Map();
  for (const c of cs) { if (!m.has(c.site)) m.set(c.site, []); m.get(c.site).push(c); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function matches(c, words) {
  const hay = [c.name, c.prompt, c.site, c.id].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

function buildList() {
  const s = S(), site = thisSite(), out = [];
  const all = changes();

  if (s.profileMismatch) return [notice("broken", "Paired with another browser profile",
    h("p", { class:"pp-off-p", text:"Use MAFW in the original profile. To move your saved changes here, see “Switch browser profiles” in the README." }))];
  if (needsSetup()) {
    const scripts = s.userScriptsAvailable !== false;
    return [
      h("div", { class: "setup-head" }, h("strong", { text: "Set up MAFW" }), h("span", { text: (Number(scripts) + Number(s.connected)) + " of 2 ready" })),
      notice(scripts ? "ok" : "unknown", scripts ? "1. User scripts allowed" : "1. Allow user scripts", scripts ? null :
        h("div", { class: "act" }, h("p", { text: "Turn on “Allow User Scripts” in MAFW’s extension settings." }),
          h("button", { class: "chromebtn sm", type: "button", "data-key": "us", text: "Open extension settings",
          onclick: () => chrome.tabs.create({ url: "chrome://extensions/?id=" + chrome.runtime.id }) }))),
      notice(s.connected ? "ok" : "unknown", s.connected ? "2. Companion connected" :
        s.hostMissing ? "2. Install the companion" : "2. Companion not running",
        s.connected ? null : companionHelp({ missing: s.hostMissing })),
      h("div", { class: "listening", text: "Checking automatically…" }),
    ];
  }
  if (!s.connected && s.changes) out.push(notice("broken", "Companion not running",
    companionHelp({ saved: true })));
  if (ui.searching) {
    const words = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all.filter((c) => matches(c, words));
    const jobHits = creatingJobs(null).filter((j) => words.every((w) => String(j.prompt || "").toLowerCase().includes(w)));
    const groups = bucket(hits).sort((a, b) => (b[0] === site) - (a[0] === site));
    for (const [name, cs] of groups) {
      out.push(h("div", { class: "pp-sec" }, name === site ? "This site" : name, h("span", { text: String(cs.length) })));
      out.push(cs.sort(bySeverity).map(changeRow));
    }
    if (jobHits.length) out.push(h("div", { class: "pp-sec", text: "Being made" }), jobHits.map(createRow));
    if (!hits.length && !jobHits.length) out.push(h("div", { class: "pp-nomatch", text: "No changes match." }));
    return out;
  }

  const waiting = !s.connected ? [] : jobs().filter((j) => j.status === "awaiting_approval");
  if (waiting.length) out.push(h("div", { class: "pp-sec", text: "Review fixes" }), waiting.map(needCard));

  if (s.config?.agent && s.config.agent !== "fake" && !s.config.models?.length) {
    out.push(notice("unknown", "Connect a coding agent", h("p", {class:"pp-off-p", text:"Sign in to Claude Code, Codex, Antigravity or OpenCode."})));
  }
  if (ui.tab && !site) {
    out.push(h("div", { class: "pp-empty" }, h("b", { text: "Browser pages can’t be modified." }), h("span", { text: "Open a website to change it." })));
  } else if (site && ui.state) {
    const mine = all.filter((c) => c.site === site && !waitingFor(c.id)).sort(bySeverity), making = creatingJobs(site);
    const stopped = jobs().filter(j => s.connected && j.stopReason && URL.canParse(j.url) &&
      new URL(j.url).origin === new URL(ui.tab.url).origin &&
      (!j.changeId || (changeById(j.changeId)?.version === j.baseVersion && !activeJobFor(j.changeId) && !waitingFor(j.changeId))));
    if (stopped.length) out.push(h("div",{class:"pp-sec",text:"Stopped"}), stopped.map(stoppedRow));
    if (mine.length || making.length) {
      const broken = mine.filter(c=>stOf(c)==="broken");
      const rest = mine.filter(c=>stOf(c)!=="broken");
      if (broken.length) out.push(h("div",{class:"pp-sec needs-repair"},"Needs repair",h("span",{text:String(broken.length)})),broken.map(changeRow));
      if (rest.length || making.length) {
        out.push(h("div", { class: "pp-sec" }, "This site", h("span", { text:String(rest.length+making.length) })));
        out.push(making.map(createRow), rest.map(changeRow));
      }
    } else if (!waiting.length && !stopped.length && s.connected && s.userScriptsAvailable !== false) {
      out.push(h("div", { class: "pp-empty" }, h("b", { text: "No changes here yet" }), h("span", { text: "Open the command bar to make your first change." })));
    }
  }

  const others = bucket(all.filter((c) => c.site !== site && !waitingFor(c.id)));
  if (others.length) {
    const n = others.reduce((k, [, cs]) => k + cs.length, 0);
    const broken = others.flatMap(([,cs]) => cs).filter(c => stOf(c) === "broken").length;
    const key = "others";
    out.push(h("button", {
      class: "pp-other", type: "button", role: "option", "data-key": key, "aria-selected": String(ui.sel === key), "aria-expanded": String(ui.othersOpen),
      onclick: () => { select(key); ui.othersOpen = !ui.othersOpen; render(); },
    }, h("span", { class: "t", text: others.length + (others.length === 1 ? " other site" : " other sites") }),
    h("span", { class: "acc" + (broken ? " bad" : ""), text: broken ? `${broken} broken` : `${n} change${n === 1 ? "" : "s"}` }),
    raw(I.chev)));
    if (ui.othersOpen) out.push(h("div", { class: "pp-others" }, others.map(([name, cs]) => siteGroup(name, cs))));
  }
  return out;
}

// ---------- selection ----------

const items = () => [...list.querySelectorAll("[role=option]")];
const selected = () => ui.sel && list.querySelector(`[data-key="${CSS.escape(ui.sel)}"]`);

function select(key, { focus = false, scroll = true } = {}) {
  ui.sel = key;
  for (const el of items()) el.setAttribute("aria-selected", String(el.dataset.key === key));
  const el = selected();
  if (el && scroll) el.scrollIntoView({ block: "nearest" });
  if (el && focus) el.focus({ preventScroll: true });
}

function move(d) {
  const all = items();
  if (!all.length) return;
  const i = all.findIndex((el) => el.dataset.key === ui.sel);
  const next = all[i < 0 ? (d > 0 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, i + d))];
  const focusRow = document.activeElement && document.activeElement.getAttribute("role") === "option";
  select(next.dataset.key, { focus: focusRow });
}

function activate() {
  const k = ui.sel || "";
  if (k.startsWith("c:")) showHistory(k.slice(2));
  else if (k.startsWith("j:")) openMenu();
  else if (k === "others") { ui.othersOpen = !ui.othersOpen; render(); }
  else if (k.startsWith("s:")) toggleSite(k.slice(2));
}
function toggleSite(name) { ui.openSites.has(name) ? ui.openSites.delete(name) : ui.openSites.add(name); render(); }
const menuTarget = () => { const k = ui.sel || ""; return k.startsWith("c:") || k.startsWith("j:") ? k : null; };

// ---------- change actions ----------

function menuEntries(m) {
  if (m.key.startsWith("j:")) {
    const j = jobs().find((x) => x.id === m.key.slice(2));
    if (!j) return null;
    return { title: j.prompt || "New change", rows: [
      { id: "stop", icon: I.stop, label: "Stop the agent", key: "S", run: () => simple(null, { type: "mafw/cancelJob", jobId: j.id }, "Stopped") },
    ] };
  }
  const c = changeById(m.key.slice(2));
  if (!c) return null;
  const job = activeJobFor(c.id), onThis = c.site === thisSite();
  const on = c.enabled !== false, busy = !!job || !S().connected;
  const rows = [
    { id:"edit", icon:I.pencil, label:"Edit", key:"E", disabled:!onThis || !canModify() || busy || !!waitingFor(c.id),
      small:!onThis ? "Open "+c.site+" first" : null, run:()=>openPicker(c.id) },
    { id:"toggle", icon:I.power, label:on ? "Turn off" : "Turn on", key:"T", disabled:busy,
      run:()=>{closeMenu(); patchChange(c.id,{enabled:!on});} },
    { id:"repair", icon:I.wrench, label:"Repair mode", seg:true, disabled:busy },
    { id:"history", icon:I.rewind, label:"History", run:()=>showHistory(c.id) },
  ];
  if (job) rows.push({ id:"stop", icon:I.stop, label:"Stop the agent", run:()=>simple(c.id,{type:"mafw/cancelJob",jobId:job.id},"Stopped") });
  if ((m.confirm || m.repairChoice) && busy) return null;
  if (m.repairChoice) {
    const mode = m.repairChoice;
    const provider = c.repairModel ? modelName(c.repairModel) : "the selected model";
    return { title: "Enable background repairs?", change: c,
      explanation: repairModeText[mode] + " When a check fails, MAFW can open the site, send page context to " + provider + " and use quota before you review anything.",
      rows: [
        { id: "cancel", label: "Cancel", icon: I.rewind, run: () => { m.repairChoice = null; m.sel = "repair"; renderMenu(); } },
        { id: "enable", label: mode === "auto" ? "Enable Auto" : "Enable Ask", icon: I.wrench,
          run: () => { closeMenu(); patchChange(c.id, { repair: mode }); } },
      ] };
  }
  if (m.confirm) return { title: "Remove change", change: c, rows: [
    { id: "confirm", confirm: true, label: `Delete “${c.name || c.id}”?`, run: () => deleteChange(c.id) },
  ] };
  rows.push({ hr: true }, { id: "delete", icon: I.trash, label: "Delete", danger: true, disabled:busy,
    run: () => { m.confirm = true; m.sel = "confirm"; renderMenu(); } });
  return { title: c.name || c.id, rows, change: c };
}

function openMenu() {
  const key = menuTarget();
  if (!key) return;
  closeSpend();
  const back = document.activeElement && document.activeElement.getAttribute("data-key") || (document.activeElement === q ? "#q" : null);
  ui.menu = { key, sel: null, confirm: false, back };
  renderMenu(true);
}

function closeMenu(restore = true) {
  if (!ui.menu) return;
  const back = ui.menu.back;
  ui.menu = null;
  app.querySelector(".pp-menu")?.remove();
  app.style.minHeight = "";

  if (restore) {
    if (back === "#q") q.focus();
    else if (back) focusKey(back);
    else selected()?.focus({ preventScroll: true });
  }
}

function chooseRepair(m, change, mode) {
  m.sel = "repair";
  if (mode === (change.repair || "off")) return;
  if (mode === "off") return patchChange(change.id, { repair: mode });
  m.repairChoice = mode;
  m.sel = "cancel";
  renderMenu();
}

function renderMenu(first) {
  const m = ui.menu;
  const old = app.querySelector(".pp-menu");
  const spec = m && menuEntries(m);
  if (!spec) { if (m) closeMenu(); return; }
  const rows = spec.rows;
  const live = rows.filter((r) => !r.hr && !r.disabled);
  if (!live.some((r) => r.id === m.sel)) m.sel = live.length ? live[0].id : null;

  const menu = h("div", { class: "pp-menu", role: "menu", tabindex: "-1", "aria-label": "Actions for " + spec.title });
  menu.append(h("div", { class: "mh" },
    m.key.startsWith("j:") ? promptText(spec.title) : h("span", { class: "n", text: spec.title })));
  if (spec.explanation) menu.append(h("p", { class: "repair-consent", text: spec.explanation }));
  for (const r of rows) {
    if (r.hr) { menu.append(h("hr")); continue; }
    const cls = "mrow" + (r.id === m.sel ? " sel" : "") + (r.danger ? " danger" : "") + (r.disabled ? " cur" : "") + (r.confirm ? " confirm" : "");
    if (r.seg) {
      const cur = spec.change.repair || "off";
      const saved = spec.change.repairModel;
      const title = spec.change.repairIssue || (saved ? "Repair model: " + modelName(saved) : "");
      const seg = h("span", { class: "seg", role: "radiogroup", "aria-label": "Repair", "aria-description": title },
        [["auto", "Auto"], ["ask", "Ask"], ["off", "Off"]].map(([v, label]) => h("button", {
          type: "button", role: "radio", disabled:r.disabled, "aria-checked": String(v === cur), tabindex: "-1", text: label,
          title: repairModeText[v] + (v !== "off" && title ? " " + title : ""),
          onclick: () => chooseRepair(m, spec.change, v),
        })));
      menu.append(h("div", { class: cls, role: "group", "data-id": r.id, "aria-label": "Repair", onpointermove: (e) => pointerSel(e, r.id) }, raw(r.icon), h("span", { class: "t", text: r.label }), seg));
      continue;
    }
    if (r.confirm) {
      menu.append(h("div", { class: cls, "data-id": r.id, role: "group", "aria-label": "Confirm delete" },
        h("span", { class: "t", text: r.label }),
        h("button", { class: "ghost", type: "button", text: "Cancel", onclick: () => { m.confirm = false; m.sel = "delete"; renderMenu(); } }),
        h("button", { class: "yes", type: "button", text: "Delete", onclick: r.run })));
      continue;
    }
    menu.append(h("button", {
      class: cls, type: "button", role: "menuitem", "data-id": r.id, disabled: r.disabled || null,
      onclick: () => { if (!r.disabled) r.run(); }, onpointermove: (e) => pointerSel(e, r.id),
    }, raw(r.icon), h("span", { class: "t", text: r.label }, r.small ? h("small", { text: r.small }) : null),
    r.acc ? h("span", { class: "macc", text: r.acc }) : null));
  }
  if (old) old.replaceWith(menu); else app.append(menu);
  if (!first) menu.style.animation = "none";
  menu.focus({preventScroll:true});
  fitOverlay(menu);
  const target = selected()?.getBoundingClientRect();
  if (target) {
    const below = target.bottom + 3;
    const above = target.top - menu.offsetHeight - 3;
    const limit = app.offsetHeight - menu.offsetHeight - 10;
    menu.style.top = Math.min(limit, Math.max(10, below <= limit ? below : above)) + "px";
    menu.style.bottom = "auto";
    menu.style.transformOrigin = below <= limit ? "top right" : "bottom right";
  }

}

// The pointer selects a row only when it really moves: a menu that opens under a resting pointer
// (Chrome sends it enter and move events then, with the same coordinates) keeps the keyboard's row.
let lastPointer = null;
document.addEventListener("pointermove", (e) => { lastPointer = { x: e.screenX, y: e.screenY }; });
function pointerSel(e, id) {
  const moved = lastPointer && (lastPointer.x !== e.screenX || lastPointer.y !== e.screenY);
  if (moved) hoverSel(id);
}

function hoverSel(id) {
  if (!ui.menu || ui.menu.sel === id) return;
  ui.menu.sel = id;
  app.querySelectorAll(".pp-menu .mrow").forEach((el) => el.classList.toggle("sel", el.dataset.id === id));
}

// A popup shorter than its overlay grows to fit it (Chrome sizes the popup to the page).
function fitOverlay(el) {
  app.style.minHeight = "";
  const need = el.offsetHeight + 54 + 10;
  if (app.offsetHeight < need) app.style.minHeight = need + "px";
}

function menuKey(e) {
  const m = ui.menu, spec = menuEntries(m);
  if (!spec) return closeMenu();
  const menu = app.querySelector(".pp-menu");
  const live = [...menu.querySelectorAll(".mrow")].filter((el) => !el.classList.contains("cur"));
  const ids = live.map((el) => el.dataset.id);
  const mod = e.metaKey || e.ctrlKey;
  const run = (id) => { const r = spec.rows.find((x) => x.id === id); if (r && r.run && !r.disabled) r.run(); };

  if (e.key === "Escape") {
    e.preventDefault();
    if (m.repairChoice) run("cancel");
    else if (m.confirm) { m.confirm = false; m.sel = "delete"; renderMenu(); }
    else closeMenu();
    return;
  }
  if (mod && e.key === "Backspace") { e.preventDefault(); if (spec.rows.some((r) => r.id === "delete")) run("delete"); return; }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!ids.length) return;
    const i = ids.indexOf(m.sel), d = e.key === "ArrowDown" ? 1 : -1;
    hoverSel(ids[i < 0 ? 0 : (i + d + ids.length) % ids.length]);
    return;
  }
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    if (m.sel === "repair" && ids.includes("repair")) {
      e.preventDefault();
      const opts = ["auto", "ask", "off"], cur = spec.change.repair || "off";
      const next = opts[Math.min(2, Math.max(0, opts.indexOf(cur) + (e.key === "ArrowRight" ? 1 : -1)))];
      chooseRepair(m, spec.change, next);
    }
    return;
  }
  if (e.key === "Enter") {
    if (e.target.tagName === "BUTTON" && menu.contains(e.target) && e.target !== menu) return; // the button's own click
    e.preventDefault();
    if (m.sel && !e.repeat) run(m.sel);
    return;
  }
  if (mod || e.altKey || e.key.length !== 1) return;
  const hit = spec.rows.find((r) => r.key && r.key.toLowerCase() === e.key.toLowerCase());
  if (hit && !hit.disabled) { e.preventDefault(); hoverSel(hit.id); hit.run(); return; }
}

// ---------- spend ----------

function spendChip() {
  const c = S().costs, today = c && c.today > 0 ? c.today : 0;
  const b = $("#spend");
  const unknown = c?.unpricedToday && c.unpricedToday === c.runsToday;
  b.classList.toggle("zero", !today);
  b.textContent = unknown ? "Cost unknown" : usd(today);
  if (!unknown) b.append(h("span", { text: "today" }));
  b.setAttribute("aria-label", unknown ? "Cost unavailable today. Show spending" : `${usd(today)} reported today. Show spending`);
}

function closeSpend() {
  if (!ui.spend) return;
  ui.spend = false;
  app.querySelector(".pp-spendpop")?.remove();
  app.style.minHeight = "";
  $("#spend").setAttribute("aria-expanded", "false");
}

function openSpend() {
  closeMenu(false);
  ui.spend = true;
  $("#spend").setAttribute("aria-expanded", "true");
  const c = S().costs;
  const pop = h("div", { class: "pp-spendpop", role: "dialog", "aria-label": "Spending" });
  const runs = (n) => (n == null ? "" : `${n} ${n === 1 ? "run" : "runs"}`);
  if (!c) pop.append(h("div", { class: "sp-note", text: "No runs counted yet." }));
  else {
    pop.append(
      h("div", { class: "sp-row now" }, h("span", { class: "k", text: "Today" }), h("span", { class: "n", text: runs(c.runsToday) }), h("span", { class: "v", text: c.unpricedToday && c.unpricedToday === c.runsToday ? "—" : usd(c.today || 0) })),
      h("div", { class: "sp-row" }, h("span", { class: "k", text: "Last 7 days" }), h("span", { class: "n", text:runs(c.runsWeek) }), h("span", { class: "v", text: c.unpricedWeek && c.unpricedWeek === c.runsWeek ? "—" : usd(c.week || 0) })),
      h("div", { class: "sp-row" }, h("span", { class: "k", text: "All time" }), h("span", { class: "n", text: runs(c.runs) }), h("span", { class: "v", text: c.unpriced && c.unpriced === c.runs ? "—" : usd(c.total || 0) })));
  }
  pop.append(h("div", { class: "sp-note" }, "Reported API prices, even on a subscription.",
    c?.unpriced ? ` No price for ${runs(c.unpriced)}.` : null));
  app.append(pop);
  fitOverlay(pop);
}

// ---------- render ----------

let rim = null;
function syncHero() {
  hero.disabled = !canModify();
  hero.title = !thisSite() ? "This page can’t be changed" : "";
  const metal = globalThis.__mafwShared && globalThis.__mafwShared.metalRim;
  if (!hero.disabled && !rim && metal) rim = metal(hero, { pad: 26, veil: .1, rim: 1.6, clock: 5 + Math.random() * 6 });
  else if (hero.disabled && rim) { rim.stop(); rim = null; hero.classList.remove("flat"); }
}

function siteChip() {
  const el = $("#site"), site = thisSite();
  el.replaceChildren();
  el.classList.toggle("none", !site);
  if (!site) { el.textContent = ui.tab ? "MAFW" : ""; el.hidden = !ui.tab; return; }
  el.hidden = false;
  const fav = h("span", { class: "fav", "aria-hidden": "true", text: site[0].toUpperCase() });
  if (ui.tab.fav && /^(https?|data):/.test(ui.tab.fav)) {
    const img = h("img", { alt: "", src: ui.tab.fav });
    img.addEventListener("load", () => { fav.textContent = ""; fav.classList.add("img"); fav.append(img); });
  }
  el.append(fav, h("span", { class: "h", text: site }));
  el.title = site;
}

const needsSetup = () => ui.state && (S().profileMismatch || S().userScriptsAvailable === false || (!S().connected && S().hostMissing));
function search(open) {
  if (needsSetup()) return;
  ui.searching = open;
  if (!open) { q.value = ""; ui.q = ""; }
  render();
  if (open) q.focus();
}
$(".search-key").onclick = () => search(true);
$("#clear").onclick = () => search(false);

function render() {
  const focusedKey = document.activeElement && document.activeElement.getAttribute("data-key");
  const scroll = list.scrollTop;
  const detail = ui.detail && changeById(ui.detail.id);
  if (!detail) ui.detail = null;
  const setup = !!detail || needsSetup();
  $("header").hidden = !!setup || !!ui.searching;
  $(".pp-search").hidden = !!setup || !ui.searching;
  $(".pp-bar").hidden = !!setup || !S().costs?.runs;
  $(".search-key").hidden = !changes().length && !jobs().length;
  $("#spend").hidden = !S().costs?.runs;
  $(".pp-herowrap").hidden = !!setup || !!ui.searching || !thisSite() || !S().connected;
  const active = changes().filter(c => c.site === thisSite() && c.enabled && !["broken","review"].includes(stOf(c))).length;
  $("#active").textContent = active ? active + " active" : "";
  syncHero();
  siteChip();
  spendChip();
  if (ui.spend) { closeSpend(); openSpend(); }
  list.setAttribute("role", detail ? "region" : "listbox");
  list.setAttribute("aria-label", detail ? "Change details" : "Changes");
  list.replaceChildren(...(detail ? [historyView(detail)] : buildList().flat(Infinity).filter(Boolean)));
  if (ui.voiceNotice && S().connected && !detail && !ui.searching) list.append(ui.voiceNotice);
  const all = items();
  if (!detail && !all.some((el) => el.dataset.key === ui.sel)) {
    const first = all.find((el) => /^(c|j):/.test(el.dataset.key)) || all[0];
    ui.sel = first ? first.dataset.key : null;
  }
  for (const el of all) el.setAttribute("aria-selected", String(el.dataset.key === ui.sel));
  if (focusedKey) focusKey(focusedKey);
  list.scrollTop = scroll;
  fades();
  if (ui.menu) renderMenu();

}

function fades() {
  const t = list.scrollTop > 2, b = list.scrollTop + list.clientHeight < list.scrollHeight - 2;
  list.classList.toggle("fade-t", t);
  list.classList.toggle("fade-b", b);
}

function focusKey(k) {
  const el = document.querySelector(`[data-key="${CSS.escape(k)}"]`);
  if (el) el.focus({ preventScroll: true });
}

// ---------- keys ----------

document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.target.tagName === "SELECT") return;
  if (ui.detail) {
    if (e.key === "Escape") { e.preventDefault(); backToList(); }
    return;
  }
  if (ui.menu) return menuKey(e);
  if (ui.spend && e.key !== "Escape") return;
  if (e.altKey && ["a","r"].includes(e.key.toLowerCase())) {
    const choice = list.querySelector(e.key.toLowerCase() === "a" ? ".pp-need-act .chromebtn" : ".pp-need-act .ghost");
    if (choice && !ui.searching) { e.preventDefault(); choice.click(); return; }
  }
  const mod = e.metaKey || e.ctrlKey, inQ = e.target === q;
  const typing = inQ || (e.target.tagName === "INPUT");

  if (e.key === "Escape") {
    if (ui.spend) { e.preventDefault(); closeSpend(); $("#spend").focus(); return; }
    if (ui.searching) { e.preventDefault(); search(false); return; }
    if (inQ) { e.preventDefault(); q.blur(); return; }
    return; // Chrome closes the popup
  }
  if (mod && e.key === "Backspace" && !typing && S().connected && menuTarget()?.startsWith("c:") && !activeJobFor(ui.sel.slice(2))) {
    e.preventDefault(); openMenu(); const m = ui.menu; if (m) { m.confirm = true; m.sel = "confirm"; renderMenu(); } return;
  }
  if (e.altKey && !mod && e.code === "KeyM") { e.preventDefault(); openPicker(); return; }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); move(e.key === "ArrowDown" ? 1 : -1); return; }
  if (e.key === "Enter") {
    if (e.target.tagName === "BUTTON" && e.target.getAttribute("role") !== "option") return; // its own click
    if (e.target.getAttribute && e.target.getAttribute("role") === "option") return; // the row's own click
    e.preventDefault(); activate(); return;
  }
  if (e.key === "/" && !typing) { e.preventDefault(); search(true); return; }
  if (!typing && !mod && !e.altKey && e.key.length === 1 && /\S/.test(e.key) && ui.state) search(true); // type to search
});

q.addEventListener("input", () => { ui.q = q.value.trim(); ui.sel = null; list.scrollTop = 0; render(); });
list.addEventListener("scroll", fades, { passive: true });
hero.addEventListener("click", () => openPicker());
$("#spend").addEventListener("click", () => (ui.spend ? closeSpend() : openSpend()));
document.addEventListener("pointerdown", (e) => {
  if (ui.menu && !e.target.closest(".pp-menu")) closeMenu(false);
  if (ui.spend && !e.target.closest(".pp-spendpop, #spend")) closeSpend();
});

// ---------- data ----------

function setState(s) {
  if (!s) return;
  if (s.type) { s = Object.assign({}, s); delete s.type; }
  const previous = ui.state, wasSetup = needsSetup();
  ui.state = s;
  if (needsSetup() && wasSetup && ["connected","profileMismatch","hostMissing","userScriptsAvailable"].every(k => previous?.[k] === s[k])) return;
  ui.pending = {};
  if (s.tab && (!ui.tab || ui.tab.id === s.tab.id)) ui.tab = Object.assign({}, ui.tab, { id: s.tab.id, url: s.tab.url || "" });
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(s)); } catch (_) {}
  render();
}

function onJob(job) {
  if (!ui.state || !job || !job.id) return;
  const list = jobs().filter((j) => j.id !== job.id);
  list.unshift(job);
  ui.state.jobs = list;
  render();
}

function shortcutChip(sc) {
  const chip = $("#shortcut");
  chip.replaceChildren();
  if (!sc) { chip.hidden = true; return; }
  const parts = MAC ? [...sc.replace(/Alt\+?|Option\+?/g, "⌥").replace(/Command\+?|Cmd\+?/g, "⌘").replace(/Shift\+?/g, "⇧").replace(/\+/g, "")] : sc.split("+");
  const map = { "⌥": "opt", "⌘": "cmd", "⇧": "shift", Alt: "Alt", Ctrl: "Ctrl", Shift: "Shift" };
  parts.forEach((p, i) => {
    const k = map[p];
    if (k && KEY[k]) chip.append(kbd(k));
    else chip.append(document.createTextNode((i && !MAC ? " " : "") + p));
  });
  chip.setAttribute("aria-hidden", "true");
  hero.setAttribute("aria-keyshortcuts", sc.replace(/⌥/g, "Alt+").replace(/⌘/g, "Meta+").replace(/⇧/g, "Shift+"));
  chip.hidden = false;
}

async function checkVoice() {
  if (S().connected) {
    const result = await send({ type: "mafw/voiceStatus" });
    if (result.installed === true) {
      ui.voiceNotice?.remove();
      ui.voiceNotice = null;
      fades();
      return;
    }
    if (result.installed === false && !ui.voiceNotice) {
      ui.voiceNotice = notice("unknown", "Optional offline voice · CPU · ~770 MiB",
        help.voiceCommand ? cmdLine(help.voiceCommand) : h("p", { text: help.voice }));
      if (S().connected && !ui.detail && !ui.searching) list.append(ui.voiceNotice);
      fades();
    }
  }
  setTimeout(checkVoice, 5000);
}

async function start() {
  // Paint the last known state at once so nothing jumps when the live state arrives.
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    // Older popup snapshots predate profile pairing and may contain another profile's jobs.
    if (cached && "profileMismatch" in cached) {
      ui.state = cached;
      if (cached.tab) ui.tab = { id: cached.tab.id, url: cached.tab.url || "" };
    }
  } catch (_) {}
  shortcutChip(localStorage.getItem("mafw.popup.shortcut") ?? (MAC ? "⌥M" : "Alt+M"));
  render();

  const [, tabs] = await Promise.all([
    chrome.commands.getAll().then((cmds) => {
      const sc = (cmds.find((c) => c.name === "toggle-picker") || {}).shortcut || "";
      try { localStorage.setItem("mafw.popup.shortcut", sc); } catch (_) {}
      shortcutChip(sc);
    }).catch(() => {}),
    chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
  ]);
  const tab = tabs && tabs[0];
  if (tab) ui.tab = { id: tab.id, url: tab.url || "", fav: tab.favIconUrl || "" };
  render();

  try {
    const port = chrome.runtime.connect({ name: "mafw-popup" });
    port.onMessage.addListener((m) => {
      if (!m) return;
      if (m.type === "mafw/state") setState(m.state || m);
      else if (m.type === "mafw/job") onJob(m.job || m);
    });
  } catch (_) {}

  const s = await send({ type: "mafw/getState", tabId: ui.tab && ui.tab.id });
  if (s && "changes" in s) setState(s);
  else if (!ui.state) setState({ connected: false, userScriptsAvailable: true, changes: [], jobs: [] });
  document.body.classList.add("ready");
  checkVoice();

  setInterval(async () => {
    if (needsSetup() || !S().connected) {
      const current = await send({ type: "mafw/getState", tabId: ui.tab?.id });
      if (current && "changes" in current && ["connected","profileMismatch","hostMissing","userScriptsAvailable"].some(k => current[k] !== S()[k])) setState(current);
    }
    for (const el of document.querySelectorAll("[data-since]")) el.textContent = elapsed(el.getAttribute("data-since"));
  }, 1000);
}

start();
