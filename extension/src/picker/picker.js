// MAFW picker: element picker overlay + command bar ("the chat"), in the liquid-metal look.
// Classic content script, injected by bg after the shared files:
//   ["src/shared/selector.js", "src/shared/context.js", "src/shared/metal.js", "src/shared/providers.js", "src/picker/picker.js"]
// Optional arguments: set globalThis.__mafwPickerArgs = {changeId?, jobId?} before injecting.
// A second injection (or a mafw/togglePicker message) toggles it off, or reopens it with new arguments.
(function () {
  "use strict";

  const args = globalThis.__mafwPickerArgs || {};
  globalThis.__mafwPickerArgs = undefined;
  if (globalThis.__mafwPicker) { globalThis.__mafwPicker.toggle(args); return; }

  const S = globalThis.__mafwShared || {};
  const { fmtElapsed } = S;
  const doc = document;
  const win = window;
  const reduceMotion = () => win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const HISTORY_MAX = 30;
  // ---------- state ----------

  const st = {
    open: false,
    mode: "off",          // off | pick | sending | working | done | failed
    changeId: null,       // edit mode: the change the picker was opened on
    changeName: "",
    hover: null,
    walk: [],             // elements we walked up from (for ↓)
    walkLockAt: null,     // pointer position when the user last walked; hover stays until it moves
    pointer: null,
    selection: [],
    jobId: null,
    jobs: new Map(),      // latest Job by id (updates can arrive before the ack)
    sentAt: 0,
    stopPending: false,
    sentPrompt: "",       // the request now running
    lastPrompt: "",
    lastSelection: [],
    lastSelectors: [],    // selectors of lastSelection, for a picker reopened after a reload
    turns: [],            // finished turns of this session, oldest first: {prompt, job}
    current: null,        // the turn the done card shows: {prompt, job}
    follow: false,        // the running/failed request is a follow-up on current
    steps: [],            // distinct step lines of the running job (the lamps)
    models: [],           // [{id, label, note, agent}]
    model: null,
    avgCost: {},          // model id → average $ of its finished jobs (for the menu)
    history: [],          // earlier prompts, oldest first
    histAt: -1,           // index into history while browsing it with ↑/↓, else -1
    histDraft: "",
    menu: false,
    menuAt: 0,
    view: "",
    tickTimer: 0,
    pollTimer: 0,
    raf: 0,
  };

  loadFonts();
  try { CSS.registerProperty({ name: "--mafw-turn", syntax: "<angle>", inherits: false, initialValue: "0deg" }); } catch (_) {}

  // ---------- glyphs ----------

  const svg = (d, s, extra) => `<svg width="${s || 10}" height="${s || 10}" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra || ""}>${d}</svg>`;
  const KEY = {
    cmd: svg('<path d="M3.7 3.7V2.6a1.1 1.1 0 1 0-1.1 1.1h4.8a1.1 1.1 0 1 0-1.1-1.1v4.8a1.1 1.1 0 1 0 1.1-1.1H2.6a1.1 1.1 0 1 0 1.1 1.1z"/>', 10, 'stroke-width="1.05"'),
    enter: svg('<path d="M8.3 2v3.3H2M4 3.3 2 5.3l2 2"/>'),
    up: svg('<path d="M5 8.3V1.8M2.4 4.3 5 1.7l2.6 2.6"/>'),
  };
  const I = {
    grid: '<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2H2v3m8-3h3v3M2 10v3h3M7 7l7 2.7-3 1.2-1.3 3.2z"/></svg>',
    chev: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 3.8 2.5 2.5 2.5-2.5"/></svg>',
    check: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.6 6.3 2.2 2.2 4.6-4.8"/></svg>',
    x: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="m2.5 2.5 5 5m0-5-5 5"/></svg>',
  };

  // ---------- DOM ----------

  const host = doc.createElement("mafw-picker");
  host.setAttribute("data-mafw-host", "");
  const hostStyle = {
    all: "initial", position: "fixed", inset: "0", width: "100vw", height: "100vh", "z-index": "2147483647",
    "pointer-events": "none", display: "block", contain: "strict", overflow: "visible", margin: "0",
  };
  for (const k in hostStyle) host.style.setProperty(k, hostStyle[k], "important");
  const root = host.attachShadow({ mode: "closed" });

  S.controls(root);
  root.innerHTML = `<style>${CSS_TEXT()}</style>
<div class="hl" hidden><div class="lbl"></div></div>
<div class="sels"></div>
<div class="shield" hidden></div>
<div class="dock">
  <div class="float" hidden>
    <button class="ball" aria-label="Expand progress" aria-describedby="ball-status">
      <span class="orb">
        <svg viewBox="0 0 48 48" class="arc" aria-hidden="true"><circle cx="24" cy="24" r="20" pathLength="100"/></svg>
        <span class="symbol"></span>
      </span>
      <span id="ball-status"><b></b><small><span class="clock"></span><span class="engine"></span></small></span>
    </button>
    <div class="peek"><div><p></p><button class="quiet stop">Cancel</button><button class="chromebtn sm expand">Expand</button></div></div>
    <span class="tip" hidden>Still working. Click to open, drag to move.</span>
  </div>
  <dialog class="file-view" aria-label="Attachment preview">
    <header><div><div class="file-title"></div><div class="file-detail"></div></div>
      <button aria-label="Close attachment preview">${I.x}</button></header>
    <div class="file-body"></div>
  </dialog>
  <dialog class="viewer" aria-label="Visual preview"><button class="quiet">Close preview</button><canvas></canvas></dialog>
  <div class="wrap" hidden role="dialog" aria-label="MAFW">

    <div class="mbox">
      <div class="attachments" hidden role="dialog" aria-label="Attachments"></div>
      <div class="menu" role="dialog" aria-label="Model options" hidden></div>
      <div class="mb" tabindex="-1"><span class="plate"></span><div class="thread"></div><div class="chips"></div><div class="uploads"></div><div class="file-error" role="alert"></div><div class="in"></div>
        <div class="voice" role="status" hidden></div>
        <div class="grip" aria-hidden="true"></div></div>
      <div class="coach" hidden>Click an element to attach it</div>
    </div>
  </div>
</div>`;

  const $ = (s) => root.querySelector(s);
  const hl = $(".hl"), lbl = $(".lbl"), sels = $(".sels"), shield = $(".shield");
  const wrap = $(".wrap"), thread = $(".thread"), chips = $(".chips"), menu = $(".menu"), mb = $(".mb"), inEl = $(".in");

  // The input and the model chip live across views, so focus, text and the caret survive.
  const input = doc.createElement("textarea");
  input.className = "q"; input.rows = 1; input.spellcheck = false; input.autocomplete = "off";
  const modelBtn = doc.createElement("button");
  modelBtn.type = "button"; modelBtn.className = "chrome-chip model liquid"; modelBtn.setAttribute("aria-haspopup", "dialog");
  const uploads = $(".uploads"), fileError = $(".file-error");
  const files = [];
  const fileView = $(".file-view"), fileBody = $(".file-body");
  const fileIcons = {
    image: 'M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M16 8h.1',
    audio: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
    video: 'M3 5h18v14H3z M10 9l5 3-5 3z',
    code: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
    document: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6m-6 4h4',
  };
  function fileInfo(file) {
    const ext = file.name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase();
    const media = file.type.split("/")[0];
    const code = /^(js|jsx|ts|tsx|css|html|json|xml|sh|py|rb|rs|go|java|yaml|yml|sql)$/.test(ext);
    const kind = ["image", "audio", "video"].includes(media) ? media : code ? "code" : "document";
    const text = code || media === "text" || /^(txt|md|log|csv)$/.test(ext);
    const size = file.size < 1024 ? file.size + " B" : file.size < 1048576 ?
      Math.ceil(file.size / 1024) + " KiB" : (file.size / 1048576).toFixed(1) + " MiB";
    return { kind, text, meta: (ext || kind).toUpperCase() + " · " + size };
  }

  function fileIcon(kind) {
    const tile = doc.createElement("span");
    tile.className = "file-icon " + kind;
    tile.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${fileIcons[kind]}"/></svg>`;
    return tile;
  }

  // Keep the local URL while a file is attached. Never put it in a message or the page DOM.
  const mediaUrls = new Map();
  function localUrl(file) {
    if (!mediaUrls.has(file)) mediaUrls.set(file, URL.createObjectURL(file));
    return mediaUrls.get(file);
  }

  function thumbnail(file, tile, kind) {
    const thumb = doc.createElement(kind === "image" ? "img" : "video");
    if (kind === "image") {
      thumb.alt = "";
      thumb.decoding = "async";
    } else {
      thumb.muted = true;
      thumb.playsInline = true;
    }
    thumb.draggable = false;
    thumb.onerror = () => thumb.remove();
    thumb.src = localUrl(file);
    tile.prepend(thumb);
  }

  function clearPreview() {
    const player = fileBody.querySelector("audio,video");
    if (player) { player.pause(); player.removeAttribute("src"); player.load(); }
    fileBody.replaceChildren();
    $(".file-title").textContent = $(".file-detail").textContent = "";
  }
  fileView.querySelector("button").onclick = () => fileView.close();
  fileView.onclose = () => { if (!fileView.open) clearPreview(); };
  fileView.onclick = e => { if (e.target === fileView) fileView.close(); };

  function previewFile(file, { kind, meta, text }) {
    clearPreview();
    $(".file-title").textContent = file.name;
    const detail = $(".file-detail");
    detail.textContent = meta;
    const message = doc.createElement("p");
    message.textContent = "Preview unavailable for this file.";
    fileBody.append(message);
    if (kind === "image" || kind === "audio" || kind === "video") {
      const media = doc.createElement(kind === "image" ? "img" : kind);
      if (kind === "image") {
        media.alt = file.name;
        media.onload = () => {
          if (media.isConnected) detail.textContent = meta + " · " + media.naturalWidth + " × " + media.naturalHeight;
        };
      } else {
        media.controls = true;
        media.preload = "metadata";
        media.controlsList = "nodownload";
      }
      media.onerror = () => { if (media.isConnected) media.replaceWith(message); };
      media.src = localUrl(file);
      message.replaceWith(media);
    } else if (text) {
      const pre = doc.createElement("pre");
      message.replaceWith(pre);
      // Display text literally. Never load an attached document as a page.
      file.slice(0, 65536).text().then(value => {
        pre.textContent = value + (file.size > 65536 ? "\n… (first 64 KiB)" : "");
      }).catch(() => pre.replaceWith(message));
    } else {
      fileBody.prepend(fileIcon(kind));
    }
    fileView.showModal();
  }

  function renderFiles(error = "") {
    for (const [file, url] of mediaUrls) {
      if (!files.includes(file)) { URL.revokeObjectURL(url); mediaUrls.delete(file); }
    }
    fileError.textContent = error;
    const strip = doc.createElement("div"), list = doc.createElement("div");
    strip.className = "file-strip";
    list.className = "file-list";
    uploads.replaceChildren();
    if (files.length) uploads.append(strip, list);
    for (const [index, file] of files.entries()) {
      const info = fileInfo(file);
      const media = info.kind === "image" || info.kind === "video";
      const card = doc.createElement("div");
      const open = doc.createElement("button"), remove = doc.createElement("button");
      open.className = "file-open";
      open.title = file.name;
      open.setAttribute("aria-label", "Preview " + file.name);
      open.setAttribute("aria-haspopup", "dialog");
      const tile = fileIcon(info.kind);
      open.append(tile);
      if (!media) {
        const name = doc.createElement("span");
        name.textContent = file.name;
        open.append(name);
      }
      open.onclick = () => previewFile(file, info);
      remove.className = "file-remove";
      remove.title = "Remove file " + file.name;
      remove.setAttribute("aria-label", remove.title);
      remove.innerHTML = I.x;
      remove.onclick = () => { files.splice(index, 1); renderFiles(); focusInput(); };
      card.append(open, remove);
      (media ? strip : list).append(card);
      if (media) thumbnail(file, tile, info.kind);
    }
    schedule();
  }
  function addFiles(list) {
    if (!input.isConnected || !list.length) return;
    const all = [...files, ...list];
    if (all.some(f => !f.size)) return renderFiles("Choose non-empty files.");
    if (all.length > 8 || all.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024)
      return renderFiles("Attach up to 8 files, 8 MiB total.");
    files.push(...list);
    renderFiles();
    focusInput();
  }
  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({name: file.name, type: file.type, data: reader.result.split(",")[1]});
      reader.onerror = reader.onabort = () => reject(new Error("Could not read " + file.name));
      reader.readAsDataURL(file);
    });
  }
  input.addEventListener("paste", e => {
    if (!e.clipboardData?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    addFiles(e.clipboardData.files);
  });
  for (const type of ["dragover", "drop"]) mb.addEventListener(type, e => {
    if (!input.isConnected || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    if (type === "drop") addFiles(e.dataTransfer.files);
  });
  let rim = null;
  const ball = $(".float"), trigger = $(".ball"), voiceStatus = $(".voice");
  const dockKey = "mafw.dock." + location.hostname;
  let dockPos = {edge:"right", offset:.7}, hinted = false;
  const prefKey = "mafw.model." + location.hostname;
  let preferences = {};
  const options = () => {
    const m = curModel();
    const p = preferences.id === m?.id ? preferences : {};
    return { effort: m?.efforts?.includes(p.effort) ? p.effort : m?.effort,
      fast: !!m?.fast && (p.fast ?? m.defaultFast ?? false) };
  };
  function saveOptions(patch, keepTrack = false) {
    preferences = { id: st.model, ...options(), ...patch };
    store.set({ [prefKey]: preferences });
    syncModel(keepTrack);
  }
  function resizeInput() {
    if (!input.isConnected) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    const button = $(".send");
    button.disabled = !input.value.trim() || !!st.voice || !!st.needsModel;
    button.title = st.needsModel ? "Choose a connected model first" : "Send";

  }

  // ---------- messaging ----------

  function send(msg, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v || { ok: false, error: "No answer" }); } };
      const t = setTimeout(() => finish({ ok: false, error: "No answer from MAFW" }), timeoutMs || 15000);
      try {
        const p = chrome.runtime.sendMessage(msg);
        if (p && p.then) p.then((r) => { clearTimeout(t); finish(r); }, (e) => { clearTimeout(t); finish({ ok: false, error: errText(e) }); });
      } catch (e) { clearTimeout(t); finish({ ok: false, error: errText(e) }); }
    });
  }
  function errText(e) {
    const m = String((e && e.message) || e || "");
    if (/Extension context invalidated/i.test(m)) return "MAFW was reloaded. Reload the page";
    return m;
  }

  function onMessage(msg, _sender, reply) {
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "mafw/capture") {
      host.style.setProperty("visibility", msg.hide ? "hidden" : "visible", "important");
      if (msg.hide) { nextFrame().then(nextFrame).then(() => reply({ok:true})); return true; }
      reply({ok:true}); return;
    }
    if (msg.type === "mafw/job" && msg.job) onJob(msg.job);
    else if (msg.type === "mafw/job" && msg.id) onJob(msg);
    else if (msg.type === "mafw/voiceLevel" && st.voice) {
      if (msg.error) return cancelVoice(msg.error);
      const meter = $(".level");
      if (meter) meter.style.setProperty("--level", Math.round(msg.level * 100) + "%");
    }
    else if (msg.type === "mafw/state") useState(msg);
    else if (msg.type === "mafw/togglePicker") { toggle(msg); if (reply) reply({ ok: true }); }
  }

  // ---------- storage (model choice, prompt history) ----------

  const store = {
    get(keys) {
      try { const p = chrome.storage.local.get(keys); return p && p.then ? p.catch(() => ({})) : Promise.resolve({}); } catch (_) { return Promise.resolve({}); }
    },
    set(obj) { try { const p = chrome.storage.local.set(obj); if (p && p.catch) p.catch(() => {}); } catch (_) {} },
  };

  const historyKey = "mafw.history." + location.hostname;
  let savedModel = null;
  const prefsReady = store.get(["pickerModel", historyKey, prefKey, dockKey, "mafw.dockHint"]).then((r) => {
    dockPos = r[dockKey] || dockPos;
    hinted = r["mafw.dockHint"] || hinted;
    if (!ball.hidden) placeDock();
    preferences = r[prefKey] || {};
    savedModel = preferences.id || r.pickerModel;
    if (Array.isArray(r[historyKey])) st.history = r[historyKey].filter((s) => typeof s === "string").slice(-HISTORY_MAX);
  });

  function remember(prompt) {
    const h = st.history.filter((s) => s !== prompt);
    h.push(prompt);
    st.history = h.slice(-HISTORY_MAX);
    store.set({ [historyKey]: st.history });
  }

  function useState(s) {
    if (!s) return;
    const cfg = s.config || {};
    const models = Array.isArray(cfg.models) ? cfg.models.filter((m) => m && m.id && m.label) : [];
    st.models = models;
    st.needsModel = !!cfg.agent && cfg.agent !== "fake" && !models.length;
    resizeInput();
    const ids = models.map((m) => m.id);
    st.model = ids.includes(savedModel) ? savedModel : ids.includes(cfg.model) ? cfg.model : ids[0] || null;
    // What each model has cost here so far, for the menu.
    const sum = {}, n = {};
    for (const j of s.jobs || []) {
      if (!j || j.status !== "done" || j.costUsd == null || !j.model) continue;
      sum[j.model] = (sum[j.model] || 0) + j.costUsd; n[j.model] = (n[j.model] || 0) + 1;
    }
    st.avgCost = {};
    for (const k in sum) st.avgCost[k] = sum[k] / n[k];
    syncModel();
    const active = s.jobs?.find(j => j.id === st.jobId);
    if (active && st.mode === "working") {
      if (active.kind === "edit" && !st.turns.length) {
        st.turns = s.jobs.filter(j => j.changeId === active.changeId && j.id !== active.id &&
          j.status === "done" && !j.undone && j.kind !== "repair").slice(0, 3).reverse().map(job => ({ prompt: job.prompt, job }));
        st.follow = st.turns.length > 0;
        renderThread();
      }
      onJob(active);
    }
  }

  const curModel = () => st.models.find((m) => m.id === st.model) || null;

  function syncModel(keepTrack = false) {
    const m = curModel();
    const opts = options();
    const label = m ? [m.label, opts.effort, opts.fast && "fast"].filter(Boolean).join(" · ") : "Manage models…";
    modelBtn.innerHTML = `${m ? S.providerMark(m.id) : ""}<span class="ml">${esc(label)}</span>${I.chev}`;
    modelBtn.setAttribute("aria-label", m ? "Model: " + m.label : label);
    modelBtn.setAttribute("aria-expanded", String(st.menu));
    modelBtn.title = [m?.provider, label].filter(Boolean).join(" · ");
    if (!m && st.menu) closeMenu();
    if (st.menu && !keepTrack) renderMenu();

  }

  function pickModel(id) {
    if (!st.models.some((m) => m.id === id)) return;
    st.model = id; savedModel = id;
    saveOptions({});
  }

  function cycleModel(step) {
    if (!st.models.length) return;
    const i = Math.max(0, st.models.findIndex((m) => m.id === st.model));
    pickModel(st.models[(i + step + st.models.length) % st.models.length].id);
    if (!reduceMotion()) modelBtn.animate([{ transform: "scale(.96)" }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.32,1.38,.45,1)" });
  }

  const folded = new Set();
  const groupOf = m => m.provider || "Configured models";
  const visibleModels = () => st.models.filter(m => !folded.has(groupOf(m)));
  function openMenu() {
    dismissCoach();
    closeAttachments();
    if (!st.models.length) return send({type:"mafw/manageModels"});
    st.menu = true;
    st.menuAt = Math.max(0, st.models.findIndex((m) => m.id === st.model));
    renderMenu();
    menu.hidden = false;
    menu.querySelector(".at")?.scrollIntoView({block:"nearest"});
    modelBtn.setAttribute("aria-expanded", "true");

  }
  function closeMenu() {
    st.menu = false;
    menu.hidden = true;
    modelBtn.setAttribute("aria-expanded", "false");

  }

  const effortName = key => key === "xhigh" ? "Extra high" : key;
  function renderMenu(keepScroll = false) {
    const model = curModel();
    if (!model) return;
    st.menuAt = Math.min(st.menuAt, st.models.length - 1);
    const opts = options();
    const scroll = $(".mlist")?.scrollTop || 0;
    const groups = Map.groupBy(st.models, groupOf);
    const rows = [...groups].map(([group, list]) => {
      const open = !folded.has(group);
      const head = `<button type="button" class="mh" data-group="${esc(group)}" aria-expanded="${open}">
        ${S.providerMark(list[0].id)}${esc(group)}<small>${list.length}</small>${I.chev}</button>`;
      if (!open) return head;
      return head + list.map(m => {
        const sel = m.id === st.model;
        const avg = st.avgCost[m.id];
        return `<button class="mrow${sel ? " sel" : ""}${st.models[st.menuAt] === m ? " at" : ""}" type="button" aria-pressed="${sel}" data-id="${esc(m.id)}">
          <span class="ck">${sel ? I.check : ""}</span><span class="t">${esc(m.label)}${m.note ? `<small>${esc(m.note)}</small>` : ""}</span>
          <span class="macc">${avg != null ? "≈ " + fmtUsd(avg) : ""}</span></button>`;
      }).join("");
    }).join("");
    const levels = model.efforts || [];
    const i = Math.max(0,levels.indexOf(opts.effort));
    const slider = levels.length > 1 ? `<div class="effort" role="slider" tabindex="0" aria-label="Reasoning effort"
      aria-valuemin="0" aria-valuemax="${levels.length-1}" aria-valuenow="${i}" aria-valuetext="${esc(levels[i])}" style="--pct:${100*i/(levels.length-1)}%;--heat:${i/(levels.length-1)}">
      <span><b class="pool"></b>${levels.map(x => `<i title="${esc(x)}"></i>`).join("")}<b class="thumb"></b></span></div>` : "";
    const fast = model.fast ? `<button class="fast" aria-label="Fast mode" title="${opts.fast ? "Fast · click for normal speed" : "Normal · click for Fast mode (higher usage)"}" aria-pressed="${opts.fast}">
      <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M9.6 1 3 9h4l-.6 6L13 7H9z"/></svg></button>` : "";
    menu.innerHTML = `<div class="mlist">${rows}</div>
      ${slider || fast ? `<div class="tune">${slider ? `<span>Effort</span>${slider}<output>${esc(effortName(levels[i]))}</output>` : "<span>Speed</span>"}${fast || '<span style="width:30px"></span>'}</div>` : ""}
      <div class="mfoot"><button class="manage">Manage models…</button><button class="quiet accept">Done</button></div>`;
    if (keepScroll) $(".mlist").scrollTop = scroll;
    else menu.querySelector(".at")?.scrollIntoView({block:"nearest"});
  }

  // Keep the thumb, fill and label mounted between stops, even for keyboard input.
  function setEffort(track, index, commit) {
    const levels = curModel().efforts;
    const prev = Number(track.getAttribute("aria-valuenow"));
    const next = clamp(index, levels.length-1);
    if (prev !== next) {
      const ratio = next/(levels.length-1);
      track.style.setProperty("--pct", ratio*100+"%");
      track.style.setProperty("--heat", ratio);
      track.setAttribute("aria-valuenow", next);
      track.setAttribute("aria-valuetext", levels[next]);
      const label = $(".tune output");
      label.textContent = effortName(levels[next]);
      if (!reduceMotion()) {
        const thumb = track.querySelector(".thumb");
        for (const el of [thumb,label]) el.getAnimations().filter(a => a.id === "detent").forEach(a => a.cancel());
        const direction = Math.sign(next-prev);
        thumb.animate([{scale:"1.3 .8"},{scale:".9 1.15", offset:.48},{scale:"1"}],
          {id:"detent", duration:290, easing:"cubic-bezier(.15,.68,.26,1)"});
        label.animate([{transform:`translateY(${direction*7}px)`, opacity:.15, filter:"blur(2px)"}, {transform:"none",opacity:1,filter:"blur(0)"}],
          {id:"detent",duration:205,easing:"ease-out"});
      }
    }
    if (commit) saveOptions({ effort:levels[next] }, true);
  }
  menu.addEventListener("pointerdown", e => {
    const track = e.target.closest(".effort");
    if (!track || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    track.focus({preventScroll:true});
    const r = track.firstElementChild.getBoundingClientRect();
    const count = curModel().efforts.length;
    const initial = Number(track.getAttribute("aria-valuenow"));
    const snap = ev => setEffort(track, Math.round((ev.clientX-r.left)/r.width*(count-1)), false);
    snap(e);
    track.onpointermove = snap;
    track.onpointercancel = () => setEffort(track, initial, false);
    track.onlostpointercapture = () => {
      track.onpointermove = track.onpointercancel = track.onlostpointercapture = null;
      if (track.isConnected) setEffort(track, Number(track.getAttribute("aria-valuenow")), true);
    };
  });

  // ---------- geometry ----------

  function pickAt(x, y) {
    let list;
    try { list = doc.elementsFromPoint(x, y); } catch (_) { return null; }
    for (const el of list) {
      if (el === host) continue;
      const t = el.localName;
      if (t === "html" || t === "body") return null;
      return el;
    }
    return null;
  }

  function inDock(x, y) {
    if (drag || move || !ball.hidden || fileView.open) return true;
    for (const el of [mb, menu, attachments, ball]) {
      if (el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    }
    return false;
  }

  function place(box, r) {
    box.style.transform = `translate(${Math.round(r.left)}px, ${Math.round(r.top)}px)`;
    box.style.width = Math.max(0, Math.round(r.width)) + "px";
    box.style.height = Math.max(0, Math.round(r.height)) + "px";
  }

  function isFrame(el) {
    const t = el && el.localName;
    return t === "iframe" || t === "frame" || t === "embed" || t === "object";
  }

  function elementName(el) {
    const label = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title");
    if (label) return label;
    if (el.localName !== "img") return "";
    const container = el.closest("figure,article,.card,.product") || el.closest("a");
    const caption = container?.querySelector("figcaption,h1,h2,h3,h4,.name");
    return caption?.textContent?.trim() || "";
  }
  function hoverLabel(el, r) {
    const tag = el.localName || "element";
    const name = elementName(el);
    const parent = st.walk.length ? " · contains " + st.walk.at(-1).localName : "";
    const rest = name ? clip(name, 28) : parent;
    return [tag, rest, Math.round(r.width) + "×" + Math.round(r.height)];
  }
  function clip(s, n) { return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }

  // ---------- rendering: marks ----------

  function schedule() {
    if (!st.raf) st.raf = requestAnimationFrame(render);
  }

  function render() {
    st.raf = 0;
    if (!st.open) return;
    if (!host.isConnected) doc.documentElement.appendChild(host);

    // Drop selected elements that left the DOM.
    const before = st.selection.length;
    st.selection = st.selection.filter((e) => e.isConnected);
    if (st.selection.length !== before) syncBar();

    const picking = st.mode === "pick" && ball.hidden && !fileView.open;
    if (picking && st.pointer && inDock(st.pointer.x, st.pointer.y)) { st.hover = null; st.walk = []; }
    else if (picking && st.pointer) {
      const locked = st.walkLockAt && Math.abs(st.pointer.x - st.walkLockAt.x) < 4 && Math.abs(st.pointer.y - st.walkLockAt.y) < 4;
      if (!locked) {
        st.walkLockAt = null;
        const t = pickAt(st.pointer.x, st.pointer.y);
        if (t !== st.hover) { st.hover = t; st.walk = []; }
      }
    }
    if (st.hover && !st.hover.isConnected) st.hover = null;

    // Hover outline + label.
    const h = picking ? st.hover : null;
    if (h && !st.selection.includes(h)) {
      const r = h.getBoundingClientRect();
      hl.hidden = false;
      place(hl, r);
      const [tag, rest, dims] = hoverLabel(h, r);
      if (lbl.__k !== tag + rest + dims) {
        lbl.__k = tag + rest + dims;
        lbl.innerHTML = `<b>${esc(tag)}</b>${rest ? `<i>${esc(rest)}</i>` : ""}<em>${esc(dims)}</em>`;
      }
      const lh = 24, gap = 12, vw = win.innerWidth, vh = win.innerHeight;
      let top = r.top - lh - gap;
      if (top < 4) top = r.height > 80 ? Math.max(r.top, 0) + 10 : Math.min(r.bottom + gap, vh - lh - 4);
      let left = Math.max(r.left, 4) - 6;
      const lw = lbl.offsetWidth || 120;
      if (left + lw > vw - 4) left = Math.max(4, vw - lw - 4);
      left = Math.max(4, left);
      lbl.style.transform = `translate(${Math.round(left - r.left)}px, ${Math.round(top - r.top)}px)`;
    } else hl.hidden = true;

    // iframe shield: catch the pointer over frames so clicks don't go into them.
    if (picking && h && isFrame(h)) {
      shield.hidden = false;
      place(shield, h.getBoundingClientRect());
    } else shield.hidden = true;

    // Selection marks belong to the expanded picker only.
    const showSel = picking;
    const n = showSel ? st.selection.length : 0;
    while (sels.children.length < n) {
      const b = doc.createElement("div");
      b.className = "mark";
      b.innerHTML = `<i></i><button class="parent" aria-label="Select parent" title="Select parent">${KEY.up}</button>`;
      b.lastChild.onclick = () => {
        const index = [...sels.children].indexOf(b);
        const child = st.selection[index], parent = child?.parentElement;
        if (!parent || parent === doc.body || parent === doc.documentElement) return;
        st.walk = [child]; st.hover = parent; st.walkLockAt = st.pointer;
        st.selection[index] = parent;
        st.selection = [...new Set(st.selection)];
        syncBar(); schedule();
      };
      sels.appendChild(b);
    }
    for (let i = 0; i < sels.children.length; i++) {
      const b = sels.children[i];
      if (i >= n) { b.hidden = true; continue; }
      b.hidden = false;
      const r = st.selection[i].getBoundingClientRect();
      place(b, r);
      const up = b.lastChild;
      up.hidden = (n > 3 && st.hover !== st.selection[i] && !up.matches(":hover")) || !st.selection[i].parentElement || st.selection[i].parentElement === doc.body ||
        r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth;
      up.style.left = Math.round(Math.max(4, Math.min(innerWidth-30, r.right-26))-r.left) + "px";
      up.style.top = (r.top > 34 ? -29 : 5) + "px";
      const chip = b.firstChild;
      chip.hidden = false;
      {
        chip.textContent = String(i + 1);
        const cx = Math.min(Math.max(r.left, 18), win.innerWidth - 12) - r.left;
        const cy = Math.min(Math.max(r.top, 18), win.innerHeight - 12) - r.top;
        chip.style.transform = `translate(${Math.round(cx) - 10}px, ${Math.round(cy) - 10}px)`;
      }
    }
  }

  // ---------- the bar: one metal pill whose inside changes with the state ----------

  function ensureRim() {
    if (rim || !S.metalRim || mb.offsetWidth === 0) return rim;
    try { rim = S.metalRim(mb, { pad: 15, radius: 25, veil: 0.1, interactive: false, speed: 1, clock: 9, press: 0.55, rim: 1.6 }); } catch (_) { rim = null; }
    if (!rim) mb.classList.add("flat");
    return rim;
  }
  const RIM = {
    idle: { speed: 1, press: 0.55, split: 0.014, spread: 0.5, rim: 1.6 },
    working: { speed: 3.6, press: 0.45, split: 0.02, spread: 0.9, rim: 1.8 },
    done: { speed: 1, press: 0.7, split: 0.014, spread: 0.5, rim: 1.5 },
    failed: { speed: 0.25, press: 0, split: 0.006, spread: 0.3, rim: 1.2 },
  };

  // view: idle | working | done | failed; opts: {text} for failed
  function setView(view, opts) {
    opts = opts || {};
    uploads.hidden = fileError.hidden = view !== "idle" && view !== "done";
    const prev = st.view;
    st.view = view;
    if (view === "idle") unpin();
    else dismissCoach();
    if (view !== "idle" && view !== "done") voiceStatus.hidden = true;
    wrap.dataset.state = view;
    clearInterval(st.tickTimer); st.tickTimer = 0;
    if (view !== "idle" && view !== "done") closeMenu();
    const changing = prev && prev !== view && !wrap.hidden;

    if (view === "idle" || view === "done") {
      inEl.innerHTML = `<div class="entry"><span class="slot"></span>
        <button class="quiet close" title="Close" aria-label="Close">${I.x}</button></div>
        <div class="controls"><span class="mslot"></span>
        <span class="flex"></span>
        <button class="quiet attach" aria-label="Attach files" title="Attach files (8 MiB total)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M21 11 11 21a6 6 0 0 1-8-9L13 2a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9"/></svg></button>
        <input type="file" multiple hidden>
        <button class="quiet mic liquid" aria-label="Dictate" title="Click or hold to dictate offline">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="7" y="2" width="6" height="10" rx="3"/><path d="M4.25 9.5a5.75 5.75 0 0 0 11.5 0M10 15.5v2.25" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/></svg></button>
        <button class="chromebtn send liquid" aria-label="Send" title="Send">${KEY.up}</button></div>`;
      $(".close").onclick = close;
      $(".send").onclick = submit;
      const chooser = inEl.querySelector('input[type="file"]');
      $(".attach").onclick = () => chooser.click();
      chooser.onchange = () => { addFiles(chooser.files); chooser.value = ""; };
      const mic = $(".mic");
      let pressedAt = null;
      mic.onpointerdown = e => {
        if (!e.isTrusted || !e.isPrimary || e.button !== 0) return;
        mic.setPointerCapture(e.pointerId);
        if (!st.voice) pressedAt = e.timeStamp;
        if (st.voice === "starting") st.release = true;
        else toggleVoice();
      };
      mic.onpointerup = e => {
        if (!e.isTrusted || !e.isPrimary || pressedAt === null) return;
        const held = e.timeStamp - pressedAt >= 350;
        pressedAt = null;
        if (held) onLeave();
      };
      mic.onpointercancel = () => { pressedAt = null; cancelVoice(); };
      mic.onclick = e => { if (e.isTrusted && !e.detail) toggleVoice(); };
      inEl.querySelector(".slot").replaceWith(input);
      inEl.querySelector(".mslot").replaceWith(modelBtn);
      syncModel();
      const ph = view === "done" ? "Keep going…" : "What should happen?";
      input.placeholder = ph;
      input.setAttribute("aria-label", view === "done" ? "Keep going" : ph);
    } else if (view === "working") {
      inEl.innerHTML = `<span class="step" role="status"><span class="s"></span></span>`
        + `<span class="secs" role="timer"></span><span class="who"></span>`
        + `<button class="xbtn" type="button" aria-label="Cancel" title="Stop this job">${svg('<rect x="2" y="2" width="6" height="6" rx="1" fill="currentColor" stroke="none"/>',16)}</button>`;
      inEl.querySelector(".xbtn").addEventListener("click", cancelJob);
      st.expanded = false;
      st.steps = [];
    } else if (view === "failed") {
      inEl.innerHTML = `<span class="fdot" aria-hidden="true"></span><span class="fail" role="alert"></span><button class="chromebtn sm" type="button">Edit &amp; retry</button><button class="quiet close" aria-label="Close">${I.x}</button>`;
      $(".close").onclick = close;
      const why = opts.text || "No change saved";
      const stopped = st.jobs.get(st.jobId)?.stopReason;
      const cause = st.jobs.get(st.jobId)?.result?.failures?.[0];
      const detail = cause?.assertion?.message || cause?.detail;
      const explanation = detail && detail.length <= 120 && !/[{};]|document\.|=>|falsy|^false$|^threw|invalid selector/i.test(detail)
        ? detail[0].toUpperCase() + detail.slice(1).replace(/[.?!]$/, "") + ". Nothing saved." : "The change didn’t pass its check. Nothing saved.";
      const summary = stopped === "user" ? "Stopped." : stopped === "idle" ? "The agent went quiet." :
        stopped === "ceiling" ? "Time limit reached." : /check fail|check does not pass|script error|draft\//i.test(why)
        ? explanation
        : /no preview image|foreground|preview --visual|visual check failed/i.test(why) ? "No verified preview. Keep this tab open and try again."
        : /image support/i.test(why) ? "Choose a model that can see screenshots."
        : /model unavailable/i.test(why) ? "Choose a connected model and try again."
        : /sign in to/i.test(why) ? "Sign in to a provider in Manage models."
        : /companion|not connected/i.test(why) ? "Open the MAFW toolbar popup for setup instructions."
        : /timed out/i.test(why) ? "The agent ran out of time." : "Couldn’t save this change.";
      $(".fail").innerHTML = esc(summary) + `<details><summary>Details</summary>${esc(why)}</details>`;
      inEl.querySelector(".fail").title = opts.text || "";
      const action = inEl.querySelector(".chromebtn");
      if (stopped) {
        $(".fdot").hidden = true;
        action.textContent = "Continue";
      }
      action.onclick = stopped ? resumeJob : tryAgain;
      if (stopped === "user") $(".fail details").remove();
    }
    renderThread();
    renderChips();


    if (!ball.hidden) { refreshDock(); return; }
    const show = wrap.hidden;
    wrap.hidden = false;
    resizeInput();
    if (show) appear(wrap);
    else if (changing && !reduceMotion()) {
      inEl.animate([{ opacity: 0, transform:"translateY(3px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 180, easing: "ease-out" });
    }
    const f = ensureRim();
    if (f) f.set(RIM[view] || RIM.idle);
  }

  function hideBar() {
    if (wrap.hidden) return;
    if (root.activeElement === input) input.blur();
    closeMenu();
    wrap.hidden = true;
    st.view = "";
    clearInterval(st.tickTimer); st.tickTimer = 0;
  }

  function appear(el) {
    if (reduceMotion()) return;
    el.classList.remove("in-anim");
    void el.offsetWidth;
    el.classList.add("in-anim");
  }

  function renderThread() {
    const v = st.view;
    let html = "";
    const prompt = v === "done" ? st.current?.prompt : st.sentPrompt;
    const showTurns = v === "done" || v === "working" || v === "failed";
    if (showTurns) {
      for (const t of st.turns.slice(-4)) {
        html += `<div class="turn old" title="${esc(t.prompt)}">${I.check}<span class="res">${esc(oneLine(t.job.summary || "Done", 120))}</span><span class="meta" data-job="${esc(t.job.id)}">${esc(metaLine(t.job))}</span></div>`;
      }
    }
    if (v === "done" && st.current) {
      if (prompt) html += '<div class="turn you-now"></div>';
      const job = st.current.job;
      html += `<div class="turn now" role="status"><div class="msg"><span class="sr">Done.</span><b></b><span class="meta" data-job="${esc(job.id)}">${esc(metaLine(job))}</span></div>`
        + (st.current.restored ? `<span class="restored" role="status">Follow-up undone</span>` : "")
        + (job.visualChecked ? `<button class="eye ghost" aria-label="Open visual preview" title="Visual check passed · View screenshot">
          ${svg('<path d="M.6 5Q5-1.6 9.4 5 5 11.6.6 5Z"/><circle cx="5" cy="5" r="1.25"/>',16,'stroke-width=".85"')}</button>` : "")
        + `<button class="ghost sm undo" type="button">Undo</button></div>`;
    } else if ((v === "working" || v === "failed") && st.sentPrompt) {
      html += '<div class="turn you-now"></div>';
    }
    if (v === "failed" && st.jobs.has(st.jobId)) html += `<span class="attempt" data-job="${esc(st.jobId)}">${esc(metaLine(st.jobs.get(st.jobId)))}</span>`;
    thread.innerHTML = html;
    thread.querySelector(".you-now")?.append(S.promptText(prompt));
    thread.scrollTop = thread.scrollHeight;
    const b = thread.querySelector(".turn.now b");
    if (b) b.textContent = oneLine(st.current.job.summary || "Saved", 160);
    const eye = $(".eye");
    if (eye) eye.onclick = async () => {
      eye.disabled = true;
      const response = await send({type:"mafw/previewImage", jobId:st.current.job.id});
      eye.disabled = false;
      if (!eye.isConnected) return;
      try {
        const bytes = Uint8Array.from(atob(response.image.split(",")[1]), c => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
        if (eye.isConnected) {
          const canvas = $(".viewer canvas");
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
          $(".viewer").showModal();
        }
        bitmap.close();
      } catch { eye.textContent = "Preview unavailable"; }
    };
    const u = thread.querySelector(".undo");
    if (u) u.addEventListener("click", undoJob);
  }

  const attachments = $(".attachments");
  function closeAttachments() {
    attachments.hidden = true;
    attachments.replaceChildren();
    $(".more")?.setAttribute("aria-expanded", "false");
  }
  function attachmentName(el) {
    const tag = el.localName;
    const text = oneLine(elementName(el) || el.labels?.[0]?.innerText || el.getAttribute("placeholder") ||
      el.innerText?.replace(/^[A-Z]\s+(?=[A-Z][a-z])/, ""), 72);
    if (el.matches("button,[role=button],input[type=submit]")) return text ? text + " button" : "Button";
    if (tag === "a") return text ? text + " link" : "Link";
    if (el.matches("input,textarea,select")) return text || "Form field";
    if (/^(?:[$€£]\s*\d|\d+[.,\d]*\s*[$€£])/.test(text)) return "Price";
    if (tag === "img") return text || "Image";
    const type = {nav:"Navigation",aside:"Sidebar",header:"Header",footer:"Footer",ul:"List",ol:"List",table:"Table",video:"Video",iframe:"Embedded page"};
    const heading = el.querySelector("h1,h2,h3,h4,figcaption,.name");
    if (type[tag]) return tag === "aside" && heading ? oneLine(heading.innerText,48) : type[tag];
    return oneLine(heading?.innerText || text || (tag === "article" ? "Post" : "Section"), 60);
  }
  function renderChips() {
    const els = st.view === "idle" ? st.selection : [];
    const count = els.length;
    const row = (el,i) => {
      const name = esc(attachmentName(el));
      const detail = name === "Price" && count > 3 ? "<small>" + esc(oneLine(el.innerText, 32)) + "</small>" : "";
      return `<button class="chip" data-index="${i}" title="Remove attachment · ${name}" aria-label="Remove ${name}">
        <span class="n">${i+1}</span><span class="tx">${name}</span>${detail}${I.x}</button>`;
    };
    const context = st.view === "idle" && st.changeId ? `<span class="chip ctx"><span class="k">Editing</span>${esc(clip(st.changeName || st.changeId, 26))}</span>` : "";
    if (count <= 3) closeAttachments();
    const clear = '<button class="clear-all" aria-label="Clear all attachments">Clear all</button>';
    chips.innerHTML = context + (count > 3
      ? `<button class="chip more" aria-expanded="${!attachments.hidden}" aria-label="${count} elements"><i class="stack"></i>${count} elements ${I.chev}</button>${clear}`
      : els.map(row).join(""));
    if (!attachments.hidden) {
      const scroll = $(".attached-list")?.scrollTop || 0;
      attachments.innerHTML = `<div class="ahead">${count} elements<button class="quiet close" aria-label="Close attachments">${I.x}</button></div>
        <div class="attached-list">${els.map(row).join("")}</div>`;
      $(".attached-list").scrollTop = scroll;
    }
    wrap.classList.toggle("has-chips", !!chips.childElementCount);
  }

  function syncBar() {
    if (st.mode !== "pick") { renderChips(); return; }
    if (st.view !== "idle") setView("idle");
    else { renderChips(); }

  }

  // ---------- working ----------

  function stepPhase() {
    let p = 0;
    for (const s of st.steps) {
      if (/check/i.test(s)) p = 2;
      else if (/writ|edit|chang|fix/i.test(s) && p < 1) p = 1;
    }
    return p;
  }

  function setStep(text) {
    const box = inEl.querySelector(".step");
    if (!box) return;
    if (st.steps[st.steps.length - 1] !== text) st.steps.push(text);
    text = text.replace(/^(Looking at|Reading) (?:html|body|[.#\[]\S+|\w+[.#][^\s]+)$/i, "Reading the page");
    const old = box.querySelector(".s");
    if (old && old.textContent === text) return;
    if (old) {
      old.textContent = text;
      if (!reduceMotion()) {
        old.getAnimations().forEach(animation => animation.cancel());
        old.animate([{ opacity:.4, transform:"translateY(4px)" }, { opacity:1, transform:"none" }], { duration:160, easing:"ease-out" });
      }
    }
    if (!ball.hidden) refreshDock();

  }

  function tick() {
    const ms = elapsedMs();
    const secs = inEl.querySelector(".secs");
    if (secs) {
      const shown = fmtElapsed(ms);
      secs.textContent = shown;
      if (ms >= 60000 && !move && !st.expanded && ball.hidden) pin();
      if (!ball.hidden) $(".clock").textContent = shown;
      secs.setAttribute("aria-label", shown);
    }
    if (!st.tickTimer) st.tickTimer = setInterval(() => {
      if (st.view !== "working") { clearInterval(st.tickTimer); st.tickTimer = 0; return; }
      tick();
    }, 100);
  }

  function showWorking(step, modelLabel) {
    if (st.view !== "working") setView("working");
    const who = inEl.querySelector(".who");
    const label = modelLabel || (curModel() && curModel().label) || "";
    if (who) { who.textContent = label; who.hidden = !label; }
    $(".engine").title = $(".engine").textContent = label || "MAFW";
    setStep(step === "Thinking" ? "Thinking…" : step || "Starting");
    tick();
  }

  // Edge plus a fractional coordinate survives both viewport and display changes.
  let drag, flight, hintTimer, suppressClick;
  function bounds() {
    return { x:Math.max(0, innerWidth-ball.offsetWidth-24), y:Math.max(0, innerHeight-ball.offsetHeight-24) };
  }
  function moveBall(x,y) {
    ball.style.left = 12+x+"px"; ball.style.top = 12+y+"px";
    ball.classList.toggle("above", y > (innerHeight-ball.offsetHeight)/2);
    const left = x+ball.offsetWidth/2 < innerWidth/2;
    const space = Math.max(0,innerWidth-24-280);
    const origin = left ? x : x+ball.offsetWidth-280;
    ball.style.setProperty("--peek-x", Math.min(space, Math.max(0,origin))-x+"px");
    ball.classList.toggle("left", left);
  }
  function placeDock() {
    const {edge,offset} = dockPos, max = bounds();
    moveBall(max.x*(edge==="right"?1:edge==="left"?0:offset), max.y*(edge==="bottom"?1:edge==="top"?0:offset));
  }
  function resizeDock() { flight?.cancel(); suppressClick ||= !!drag?.moved; drag = null; ball.classList.remove("drag"); placeDock(); }
  function peekPrompt(text) {
    const container = $(".peek p");
    if (container.firstChild?.className !== "prompt-text" || container.textContent !== text)
      container.replaceChildren(S.promptText(text));
  }
  function refreshDock() {
    const done = st.view === "done", failed = st.view === "failed", terminal = done || failed;
    const job = st.jobs.get(st.jobId);
    const stopped = failed && job?.stopReason;
    const phase = stepPhase(), step = $(".step .s")?.textContent || "Working";
    ball.dataset.state = st.view;
    ball.classList.toggle("stopped", !!stopped);
    trigger.setAttribute("aria-label",st.view === "idle" ? "Open composer" : "Expand progress");
    if (st.view === "idle") {
      $(".symbol").innerHTML = I.grid;
      peekPrompt(input.value || "Modify this page");
      $(".stop").hidden = true;
      $(".expand").textContent = "Open composer";
      $("#ball-status b").textContent = "";
      return;
    }
    $(".arc circle").style.strokeDasharray = (terminal ? 100 : [22,52,83][phase]) + " 100";
    $(".symbol").innerHTML = done ? I.check : stopped ? svg('<path d="M3 2v6m4-6v6"/>',16) : failed ? I.x : svg('<path d="M3 2 0.8 5 3 8M7 2l2.2 3L7 8M6 1 4 9"/>',16);
    $("#ball-status b").textContent = done ? "Change saved" : stopped ? "Change stopped" : failed ? "Change failed" :
      step.length < 24 ? step : ["Reading the page","Writing the change","Checking the result"][phase];
    if (!terminal && step === $("#ball-status b").textContent) peekPrompt(st.sentPrompt);
    else $(".peek p").textContent = done ? st.current.job.summary || "Change saved" :
      failed ? $(".fail").firstChild.textContent : step;
    $(".stop").hidden = terminal;
    $(".expand").textContent = stopped ? "Continue" : failed ? "Review failure" : done ? "Open result" : "Expand";
    $(".clock").textContent = fmtElapsed(elapsedMs());
    if (terminal) {
      if (job?.modelLabel) $(".engine").title = $(".engine").textContent = job.modelLabel;
      $(".tip").hidden = true;
      if (!reduceMotion()) $(".orb").animate([{scale:1},{scale:1.23},{scale:.92},{scale:1}], {duration:580});
    }
  }
  // A free composer remembers its center as it grows. Only the collapsed edge
  // position is persisted. Keep the menu on the side with room to open.
  let move, dragged;
  const dock = $(".dock");
  const clamp = (v,max) => Math.min(Math.max(0,max),Math.max(0,v));
  function positionComposer() {
    if (!dragged || wrap.hidden || !st.open) return;
    const w = mb.offsetWidth, h = mb.offsetHeight;
    const x = 12 + clamp(dragged.x - w/2 - 12, innerWidth - w - 24);
    const y = 12 + clamp(dragged.y - h/2 - 12, innerHeight - h - 24);
    Object.assign(dock.style, {left:x+"px", top:y+"px", bottom:"auto", right:"auto", margin:"0"});
    const below = innerHeight - y - h;
    dock.classList.toggle("top", below > y);
    dock.style.setProperty("--room", Math.max(100,Math.max(below,y)-20) + "px");
  }
  new ResizeObserver(positionComposer).observe(mb);

  // Animate a separate shell between the two silhouettes so lettering never stretches.
  function morph(start, end, target, closing) {
    $(".morph")?.remove();
    if (reduceMotion() || !start.width || !end.width) return;
    const shell = doc.createElement("div");
    shell.className = "morph";
    root.append(shell);
    const box = (r, radius) => ({left:r.left+"px", top:r.top+"px", width:r.width+"px",
      height:r.height+"px", borderRadius:radius+"px"});
    const a = box(start, closing ? 25 : 31), b = box(end, closing ? 31 : 25);
    const duration = 420;
    const path = shell.animate([a, {...b, offset:.8}, {...b, opacity:0}], {
      duration, easing:"cubic-bezier(.27,.65,.22,1)"});
    path.onfinish = path.oncancel = () => shell.remove();
    flight = target.animate([{opacity:0,transform:"scale(.92)"},{opacity:0,offset:.34},
      {opacity:1,transform:"scale(1.014,.99)",offset:.78},{opacity:1,transform:"none"}],
      {duration, easing:"ease-out"});
  }
  function rememberEdge(edge, x, y) {
    const max = bounds();
    const offset = edge === "left" || edge === "right" ? y/max.y : x/max.x;
    dockPos = {edge, offset:clamp(offset || 0,1)};
    store.set({[dockKey]:dockPos});
    placeDock();
  }
  mb.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || e.target.closest("button,textarea,details,summary,.voice,.uploads") || st.voice) return;
    const r = mb.getBoundingClientRect();
    mb.setPointerCapture(e.pointerId);
    move = {first:e,last:e, vx:0,vy:0, dx:e.clientX-r.left,dy:e.clientY-r.top, r, previous:dragged};
  };
  function velocity(d, e) {
    const dt = Math.max(10,e.timeStamp-d.last.timeStamp);
    d.vx = d.vx*.6+.4*(e.clientX-d.last.clientX)/dt;
    d.vy = d.vy*.6+.4*(e.clientY-d.last.clientY)/dt;
    d.last = e;
  }
  mb.onpointermove = e => {
    const d = move;
    if (!d || e.pointerId !== d.first.pointerId) return;
    if (!d.moved && Math.hypot(e.clientX-d.first.clientX,e.clientY-d.first.clientY)<6) return;
    if (!d.moved) {
      dismissCoach(); closeMenu(); closeAttachments();
      mb.classList.add("moving");
      d.moved = true;
    }
    velocity(d,e);
    dragged = {x:e.clientX-d.dx+d.r.width/2, y:e.clientY-d.dy+d.r.height/2};
    positionComposer();
  };
  mb.onlostpointercapture = e => {
    const d = move; move = null;
    mb.classList.remove("moving");
    if (!d?.moved) return;
    const coast = reduceMotion() ? 0 : 85*Math.exp(-Math.max(0,e.timeStamp-d.last.timeStamp)/70);
    const x = dragged.x + clamp(coast*d.vx+135,270)-135;
    const y = dragged.y + clamp(coast*d.vy+110,220)-110;
    const gaps = {left:x-d.r.width/2,right:innerWidth-x-d.r.width/2,top:y-d.r.height/2,bottom:innerHeight-y-d.r.height/2};
    const edge = Object.keys(gaps).sort((a,b)=>gaps[a]-gaps[b])[0];
    if (gaps[edge] < 4) {
      dragged = d.previous;
      pin(false, {edge,x,y});
    } else {
      const start = mb.getBoundingClientRect();
      dragged = {x,y};
      positionComposer();
      const end = mb.getBoundingClientRect();
      if (!reduceMotion()) wrap.animate([{translate:`${start.x-end.x}px ${start.y-end.y}px`},{translate:"0px 0px"}],
        {duration:320,easing:"cubic-bezier(.14,.83,.32,1.05)"});
    }
    schedule();
  };
  function pin(restoring = false, release) {
    if (!ball.hidden || st.voice) return;
    if (!restoring && st.view === "working" && st.jobId) send({type:"mafw/dock", jobId:st.jobId, docked:true});
    const start = mb.getBoundingClientRect();
    const focused = mb.contains(root.activeElement);
    dismissCoach(); closeMenu(); closeAttachments();
    st.pointer = st.hover = st.walkLockAt = null;
    st.walk = [];
    ball.hidden = false;
    wrap.hidden = true;
    refreshDock();
    if (release) rememberEdge(release.edge, release.x-ball.offsetWidth/2-12, release.y-ball.offsetHeight/2-12);
    else placeDock();
    win.addEventListener("resize", resizeDock);
    if (!restoring) morph(start,ball.getBoundingClientRect(),ball,true);
    if (focused && st.view !== "idle") trigger.focus({preventScroll:true});
    schedule();
    prefsReady.then(() => {
      if (hinted || ball.hidden || st.view !== "working") return;
      hinted = true;
      store.set({"mafw.dockHint":true});
      $(".tip").hidden = false;
      hintTimer = setTimeout(() => { $(".tip").hidden = true; }, 6500);
    });
  }
  function unpin(point) {
    if (ball.hidden) return;
    const start = ball.getBoundingClientRect();
    if (st.view === "working") send({type:"mafw/dock", jobId:st.jobId, docked:false});
    clearTimeout(hintTimer); $(".tip").hidden = true;
    win.removeEventListener("resize", resizeDock);
    flight?.cancel(); drag = null;
    ball.hidden = true;
    wrap.hidden = false;
    st.expanded = true;
    resizeInput();
    if (point) dragged = point;
    if (!dragged) { dock.removeAttribute("style"); dock.classList.remove("top"); }
    positionComposer();
    schedule();
    morph(start,mb.getBoundingClientRect(),wrap,false);
    if (st.view === "done" || st.view === "idle") focusInput();
    else mb.focus({preventScroll:true});
  }

  trigger.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    suppressClick = false;
    const r = ball.getBoundingClientRect();
    flight?.cancel();
    trigger.setPointerCapture(e.pointerId);
    drag = { startX:e.clientX, startY:e.clientY, dx:e.clientX-r.left+12, dy:e.clientY-r.top+12,
      last:e, vx:0, vy:0, max:bounds(), moved:false };
  };

  trigger.onpointermove = e => {
    if (!drag || !e.isPrimary) return;
    if (!drag.moved && Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY) < 6) return;
    drag.moved = true;
    ball.classList.add("drag"); $(".tip").hidden = true;
    velocity(drag,e);
    moveBall(clamp(e.clientX-drag.dx,drag.max.x),clamp(e.clientY-drag.dy,drag.max.y));
  };
  trigger.onlostpointercapture = e => {
    const d = drag; drag = null;
    if (!d?.moved) return;
    suppressClick = true;
    ball.classList.remove("drag");
    const start = ball.getBoundingClientRect(), max = d.max;
    const momentum = reduceMotion() ? 0 : 125*Math.exp(-Math.max(0,e.timeStamp-d.last.timeStamp)/70);
    const x = clamp(start.x-12+momentum*d.vx,max.x), y = clamp(start.y-12+momentum*d.vy,max.y);
    const distance = {left:x,right:max.x-x,top:y,bottom:max.y-y};
    const edge = Object.keys(distance).sort((a,b)=>distance[a]-distance[b])[0];
    const cx = start.x+start.width/2, cy = start.y+start.height/2;
    const inset = Math.min(innerWidth*.30, 240);
    if (cx >= inset && cx <= innerWidth-inset && cy > 96 && cy < innerHeight-96) {
      unpin({x:cx,y:cy});
      return;
    }
    rememberEdge(edge,x,y);
    const end = ball.getBoundingClientRect();
    if (!reduceMotion()) flight = ball.animate([
      {transform:`translate(${start.x-end.x}px,${start.y-end.y}px)`},
      {transform:"none"}
    ],{duration:420,easing:"cubic-bezier(.12,.77,.24,1)"});
  };
  trigger.onclick = e => { if (!suppressClick || !e.detail) unpin(); };
  $(".expand").onclick = () => st.view === "failed" && st.jobs.get(st.jobId)?.stopReason ? resumeJob() : unpin();
  $(".stop").onclick = cancelJob;
  $(".viewer button").onclick = () => $(".viewer").close();
  $(".viewer").onclose = () => { $(".viewer canvas").width = 0; };

  function cancelVoice(error) {
    if (st.voice) send({type:"mafw/voice", action:"abort"});
    st.voice = null; st.held = false; st.voiceGeneration = null; voiceStatus.hidden = true;
    clearTimeout(st.voiceTimer);
    clearInterval(st.voiceClock);
    $(".mic")?.setAttribute("aria-pressed", "false");
    if (error) {
      voiceStatus.textContent = error;
      voiceStatus.hidden = false;
      st.voiceTimer = setTimeout(() => { voiceStatus.hidden = true; }, 6500);
    }
    resizeInput();
  }

  async function toggleVoice() {
    if (st.voice && st.voice !== "recording") return;
    const starting = !st.voice;
    const generation = st.voiceGeneration = {};
    const mic = $(".mic");
    clearTimeout(st.voiceTimer);
    clearInterval(st.voiceClock);
    voiceStatus.hidden = false;
    if (starting) st.release = false;
    dismissCoach();
    st.voice = starting ? "starting" : "transcribing";
    mic.setAttribute("aria-pressed", "false");
    voiceStatus.textContent = starting ? "Opening microphone…" : "Transcribing locally…";
    resizeInput();
    const result = await send({type:"mafw/voice", action:starting ? "start" : "stop"}, 115000);
    if (generation !== st.voiceGeneration) return;
    if (result.ok && starting) {
      st.voice = "recording";
      mic.setAttribute("aria-pressed", "true");
      voiceStatus.innerHTML = `<span class="level" aria-hidden="true"></span><time>0:00</time> Listening · ${st.held ? "release to stop" : "click to stop"}`;
      const start = Date.now();
      st.voiceClock = setInterval(() => {
        const sec = Math.floor((Date.now() - start) / 1000);
        voiceStatus.querySelector("time").textContent = Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
      }, 250);
      if (st.release) return toggleVoice();
      st.voiceTimer = setTimeout(toggleVoice, 60000);
      return;
    }
    st.voice = null;
    if (result.text) {
      const prefix = input.selectionStart && !/\s/.test(input.value[input.selectionStart-1]) ? " " : "";
      input.setRangeText(prefix + result.text, input.selectionStart, input.selectionEnd, "end");
      voiceStatus.hidden = true;
    } else {
      voiceStatus.textContent = result.error || "Couldn’t record. Try again.";
      st.voiceTimer = setTimeout(() => { voiceStatus.hidden = true; }, 6500);
    }
    resizeInput(); input.focus();
  }

  // ---------- formatting ----------

  function elapsedMs(job = st.jobs.get(st.jobId)) {
    const start = Date.parse(job?.startedAt);
    const end = Date.parse(job?.endedAt);
    if (job && !Number.isFinite(start)) return 0;
    return Math.max(0, (Number.isFinite(end) ? end : Date.now()) - (job ? start : st.sentAt));
  }
  function fmtUsd(v) { return "$" + (v > 0 && v < 0.01 ? v.toFixed(3) : v.toFixed(2)); }
  function metaLine(job) {
    const parts = [];
    if (job.modelLabel) parts.push(job.modelLabel);
    if (job.startedAt && job.endedAt) parts.push(fmtElapsed(elapsedMs(job)));
    if (job.costUsd != null) parts.push(fmtUsd(job.costUsd));
    else if (job.tokens) {
      const n = (job.tokens.input || 0) + (job.tokens.output || 0);
      if (n) parts.push((n < 1000 ? n : Math.round(n / 1000) + "k") + " tokens");
    }
    return parts.join(" · ");
  }
  function oneLine(s, n) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > (n || 140) ? s.slice(0, (n || 140) - 1) + "…" : s;
  }

  // ---------- jobs ----------

  function onJob(job) {
    if (!job || !job.id) return;
    st.jobs.set(job.id, job);
    if (st.mode === "failed" && job.id === st.jobId && $(".attempt")) $(".attempt").textContent = metaLine(job);
    if (job.id === st.jobId) applyJob(job);
    // A finished turn still gets updates: Claude's cost arrives after the job is done.
    const turn = [st.current, ...st.turns].find((t) => t && t.job && t.job.id === job.id);
    if (turn && turn.job !== job) {
      turn.job = job;
      for (const m of thread.querySelectorAll(".meta[data-job]")) if (m.dataset.job === job.id) m.textContent = metaLine(job);
    }
  }

  function applyJob(job) {
    if (!st.open || st.mode !== "working") return;
    switch (job.status) {
      case "done": {
        files.length = 0; renderFiles();
        const wasDocked = !ball.hidden;
        st.mode = "done";
        st.current = { prompt: st.sentPrompt, job };
        st.follow = false;
        input.value = "";
        st.histAt = -1;
        setView("done");
        schedule();
        if (!wasDocked) focusInput();
        break;
      }
      case "cancelled":
        if (!job.stopReason) { tryAgain(); break; }
        // A stopped job keeps its draft and has the same Continue action as a timeout.
      case "failed":
        if (!st.lastPrompt && job.prompt) st.lastPrompt = job.prompt;
        st.mode = "failed";
        setView("failed", { text: oneLine(job.error || job.summary || "It didn't work", 160) });
        if (ball.hidden) mb.focus({ preventScroll: true });
        break;
      default: {
        const step = job.step || (job.status === "queued" ? "Queued" : job.status === "awaiting_approval" ? "Waiting for approval" : "Starting");
        showWorking(step, job.modelLabel);
      }
    }
  }

  async function submit() {
    const prompt = input.value.trim();
    if (!prompt || st.voice || st.undoing) return;
    if (st.needsModel) { modelBtn.focus(); return; }
    const follow = st.mode === "done" && st.current;
    const els = (follow ? st.lastSelection : st.selection).filter((e) => e.isConnected);
    if (follow && !els.length) els.push(...findAll(st.lastSelectors));
    const changeId = follow ? st.current.job.changeId || null : st.changeId || null;
    remember(prompt);
    st.histAt = -1;
    st.lastPrompt = input.value;
    if (!follow) st.lastSelection = els.slice();
    let elements = [], page = null;
    try {
      elements = S.elementContexts ? S.elementContexts(els) : [];
      // Keep selectors in their own field. The model sees the same names as the chips.
      elements.forEach((element, index) => { element.label = attachmentName(els[index]); });
      page = S.pageContext ? S.pageContext() : { url: location.href, title: doc.title };
    } catch (_) { page = page || { url: location.href, title: doc.title }; }
    if (!follow) st.lastSelectors = elements.map((x) => x && x.selector).filter(Boolean);
    if (follow) { st.turns.push(st.current); st.current = null; }
    st.follow = !!follow;
    st.sentPrompt = prompt;
    stopPicking();
    st.mode = "sending";
    st.sentAt = Date.now(); st.jobId = null; st.stopPending = false;
    showWorking("Starting");
    // Keep progress visible while the companion starts. The background hides only for capture.
    schedule();
    const msg = { type: "mafw/pick", prompt, elements, page, changeId };
    if (curModel()) Object.assign(msg, { model: st.model, ...options() });
    if (files.length) {
      try { msg.files = await Promise.all(files.map(readFile)); }
      catch (err) {
        if (st.open && st.mode === "sending") { tryAgain(); renderFiles(err.message); }
        return;
      }
      if (!st.open || st.mode !== "sending" || st.stopPending) {
        if (st.open && st.mode === "sending") tryAgain();
        return;
      }
    }
    const resp = await send(msg, 20000);
    if (!st.open) return;
    host.style.setProperty("display", "block", "important");
    if (st.mode !== "sending") return;
    if (!resp || !resp.ok) {
      st.mode = "failed";
      setView("failed", { text: oneLine((resp && resp.error) || "Couldn't start", 160) });
      mb.focus({ preventScroll: true });
      return;
    }
    st.jobId = resp.jobId;
    st.mode = "working";
    if (st.stopPending) cancelJob();
    if (!ball.hidden) send({type:"mafw/dock", jobId:st.jobId, docked:true});
    else mb.focus({ preventScroll: true });
    schedule();
    const known = st.jobs.get(resp.jobId);
    if (known) applyJob(known);
    else tick();
  }

  function nextFrame() { return new Promise((r) => requestAnimationFrame(() => r())); }

  function focusInput(selectAll = false) {
    requestAnimationFrame(() => {
      if (!st.open || !input.isConnected) return;
      input.focus({ preventScroll: true });
      if (selectAll) input.select();
      else input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  async function undoJob() {
    const id = st.current ? st.current.job.id : st.jobId;
    if (!id || st.undoing) return;
    st.undoing = true;
    const result = await send({ type:"mafw/undo", jobId:id });
    st.undoing = false;
    if (!st.open || st.current?.job.id !== id) return;
    if (!result?.ok) {
      voiceStatus.textContent = "Couldn’t undo. Check the latest version in the popup.";
      voiceStatus.hidden = false;
      return;
    }
    if (!st.turns.length) { close(); return; }
    input.value = st.current.prompt;
    st.current = { ...st.turns.pop(), restored:true };
    st.jobId = st.current.job.id;
    setView("done");
    input.focus({preventScroll:true});
    input.select();
  }

  function cancelJob() {
    if (st.mode === "sending") { st.stopPending = true; return; }
    if (st.jobId) send({ type: "mafw/cancelJob", jobId: st.jobId });
  }

  async function resumeJob() {
    const id = st.jobId, previous = st.jobs.get(id);
    if (st.mode !== "failed" || !previous?.stopReason) return;
    st.jobs.delete(id);
    st.mode = "sending";
    st.stopPending = false;
    st.sentAt = Date.now();
    showWorking("Continuing", previous.modelLabel);
    const result = await send({ type: "mafw/resumeJob", jobId: id });
    if (!st.open || st.jobId !== id || st.mode !== "sending") return;
    if (!result.ok) {
      st.jobs.set(id, previous);
      st.mode = "failed";
      setView("failed", { text: result.error });
      $(".fail").firstChild.textContent = result.error || "Couldn’t continue.";
      if (!ball.hidden) refreshDock();
      return;
    }
    st.mode = "working";
    if (st.stopPending) cancelJob();
    if (st.jobs.has(id)) applyJob(st.jobs.get(id));
  }

  // Failed or cancelled: reopen the request with its text (a follow-up goes back under its turn).
  function tryAgain() {
    const text = st.lastPrompt;
    if (st.follow && st.turns.length) {
      st.current = st.turns.pop();
      st.follow = false;
      st.mode = "done";
      input.value = text;
      setView("done");
      focusInput(true);
      return;
    }
    st.follow = false;
    startPicking();
    st.selection = st.lastSelection.filter((e) => e.isConnected);
    // The page may have reloaded since (preview does): find the same elements again.
    if (!st.selection.length) st.selection = findAll(st.lastSelectors);
    input.value = text;
    setView("idle");
    focusInput(true);
    schedule();
  }



  function findAll(selectors) {
    const out = [];
    for (const sel of selectors || []) {
      let el = null;
      try { el = doc.querySelector(sel); } catch (_) {}
      if (el && !out.includes(el)) out.push(el);
    }
    return out;
  }

  // ---------- selection / walking ----------

  function select(el, additive) {
    if (!el) return;
    dismissCoach();
    const i = st.selection.indexOf(el);
    if (additive) {
      if (i >= 0) st.selection.splice(i, 1); else st.selection.push(el);
    } else if (!(st.selection.length === 1 && i === 0)) {
      st.selection = [el];
    }
    syncBar();
    schedule();
  }

  function walk(dir) {
    const cur = st.hover || (st.selection.length === 1 ? st.selection[0] : null);
    if (!cur) return;
    let next = null;
    if (dir < 0) {
      const p = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      if (!p || p.localName === "body" || p.localName === "html") return;
      st.walk.push(cur);
      next = p;
    } else {
      while (st.walk.length && !cur.contains(st.walk[st.walk.length - 1])) st.walk.pop();
      next = st.walk.pop() || null;
      if (!next && st.pointer) {
        for (const c of cur.children) {
          const r = c.getBoundingClientRect();
          if (st.pointer.x >= r.left && st.pointer.x <= r.right && st.pointer.y >= r.top && st.pointer.y <= r.bottom) { next = c; break; }
        }
      }
      if (!next) next = cur.firstElementChild;
      if (!next) return;
    }
    const followSel = st.selection.length === 1 && st.selection[0] === cur;
    st.hover = next;
    st.walkLockAt = st.pointer ? { x: st.pointer.x, y: st.pointer.y } : { x: -99, y: -99 };
    if (followSel) { st.selection = [next]; renderChips(); }
    schedule();
  }

  // ↑/↓ through earlier prompts. Returns false when there is nothing to recall.
  function browseHistory(dir) {
    if (!st.history.length) return false;
    if (st.histAt < 0) {
      if (dir > 0) return false;
      st.histDraft = input.value;
      st.histAt = st.history.length - 1;
    } else {
      const n = st.histAt + dir;
      if (n >= st.history.length) { st.histAt = -1; input.value = st.histDraft; resizeInput(); return true; }
      st.histAt = Math.max(0, n);
    }
    input.value = st.history[st.histAt]; resizeInput();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);

    return true;
  }
  const browsing = () => st.histAt >= 0 || !input.value;

  // ---------- page event capture ----------

  const SWALLOW = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "auxclick", "touchstart", "touchend", "dragstart", "submit"];

  function fromUI(e) {
    if (e.target !== host) return false;
    if (typeof e.clientX !== "number") return true;
    return inDock(e.clientX, e.clientY);
  }

  function onSwallow(e) {
    if (st.mode !== "pick" || !ball.hidden || fromUI(e) || (e.target === host && !shield.matches(":hover"))) return;
    if (e.type === "contextmenu") { e.stopImmediatePropagation(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === "click" && e.button === 0 && e.isTrusted) {   // the page cannot pick for the user
      if (!attachments.hidden) { closeAttachments(); return; }
      if (st.menu) { closeMenu(); return; }
      if (typeof e.clientX === "number") {
        st.pointer = { x: e.clientX, y: e.clientY };
        if (!st.walkLockAt) st.hover = pickAt(e.clientX, e.clientY) || st.hover;
      }
      select(st.hover, e.shiftKey || e.ctrlKey || e.metaKey);
      // A click on the page is picking: keys go back to the picker (↑ walks) until you type.
      if (root.activeElement === input) input.blur();

    }
  }

  function onMove(e) {
    if (st.mode !== "pick" || !ball.hidden) return;
    st.pointer = { x: e.clientX, y: e.clientY };
    schedule();
  }

  function onOver(e) {
    // The pointer is entering a frame: highlight it and put the shield over it.
    if (st.mode !== "pick" || !ball.hidden) return;
    const t = isFrame(e.target) ? e.target : isFrame(e.relatedTarget) && e.type === "mouseout" ? e.relatedTarget : null;
    if (t && t !== st.hover) {
      st.hover = t; st.walk = [];
      st.walkLockAt = st.pointer ? { x: st.pointer.x, y: st.pointer.y } : null;   // keep it until the shield reports moves
      schedule();
    }
  }

  // Keys for the open model menu. Returns true when handled.
  function menuKey(e) {
    const k = e.key;
    const list = visibleModels();
    const index = list.indexOf(st.models[st.menuAt]);
    if (["ArrowRight","ArrowLeft","Home","End"].includes(k)) {
      const levels = curModel().efforts || [];
      const i = levels.indexOf(options().effort);
      const next = k === "Home" ? 0 : k === "End" ? levels.length-1 : i + (k === "ArrowRight" ? 1 : -1);
      if (levels.length > 1) {
        setEffort($(".effort"),next,true);
        $(".effort")?.focus({preventScroll:true});
      }
      return true;
    }
    if (k.toLowerCase() === "f" && curModel().fast) { saveOptions({fast:!options().fast}); return true; }
    if (/^[1-9]$/.test(k) && Number(k) <= list.length) { pickModel(list[Number(k)-1].id); closeMenu(); input.focus(); return true; }
    if (["ArrowDown","ArrowUp","Tab"].includes(k)) {
      if (!list.length) return true;
      const direction = k === "ArrowUp" || e.shiftKey ? -1 : 1;
      const next = list[(index + direction + list.length) % list.length];
      st.menuAt = st.models.indexOf(next);
      if (k === "Tab") pickModel(next.id);
      else renderMenu();
      return true;
    }
    if (k === "Enter") { if (index >= 0) pickModel(list[index].id); closeMenu(); input.focus(); return true; }
    if (k === "Escape") { closeMenu(); return true; }
    return false;
  }

  function onKey(e) {
    if (!st.open || (!ball.hidden && (e.target !== host || st.mode === "pick"))) return;
    if (root.activeElement?.matches(".parent") && ["Enter"," "].includes(e.key)) return;
    if (fileView.open) return;
    if (root.activeElement?.matches(".file-open,.file-remove,.attach") && ["Enter"," "].includes(e.key)) return;
    if (files.length && e.key === "Tab" && !st.menu && (uploads.contains(root.activeElement) ||
        (e.shiftKey && root.activeElement === input))) {
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.type === "keydown") {
        const controls = [input, ...uploads.querySelectorAll("button")];
        const at = controls.indexOf(root.activeElement);
        controls[(at + (e.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      }
      return;
    }
    if ($(".viewer").open || (!ball.hidden && ["Enter"," ","Tab"].includes(e.key)) ||
        (root.activeElement === $(".eye") && e.key === "Enter")) return;
    if (e.isTrusted && (st.mode === "pick" || st.mode === "done") && e.code === "Space" && (e.ctrlKey || st.held)) {
      e.stopImmediatePropagation(); e.preventDefault();
      if (e.type === "keydown" && !e.repeat && !st.voice) { st.held = true; toggleVoice(); }
      if (e.type === "keyup" && st.held) { st.held = false; if (st.voice === "recording") toggleVoice(); else st.release = true; }
      return;
    }
    const inInput = root.activeElement === input;
    if (st.voice && e.key === "Escape" && e.type === "keydown" && e.isTrusted) {
      e.stopImmediatePropagation(); e.preventDefault(); cancelVoice(); input.focus(); return;
    }
    if (root.activeElement?.matches("select") && e.key !== "Escape") { e.stopImmediatePropagation(); return; }
    if (e.key === "Enter" && e.shiftKey && inInput) { e.stopImmediatePropagation(); return; }
    const ourFocus = e.target === host;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const k = e.key;
    if (st.mode !== "pick") {
      // Working/done/failed: the page is usable again; only keys aimed at the overlay are ours.
      if (!ourFocus) return;
      e.stopImmediatePropagation();
      if (e.type !== "keydown" || e.isComposing || !e.isTrusted) return;
      if (plain && k.toLowerCase() === "d" && st.mode === "working") { e.preventDefault(); if (ball.hidden) pin(); else unpin(); return; }
      if ((k === "Enter" || k === " ") && root.activeElement?.matches("button,summary")) return;
      if (plain && k.toLowerCase() === "d" && st.mode === "failed" && $(".fail details")) { e.preventDefault(); const d = $(".fail details"); d.open = !d.open; return; }
      if (st.mode === "done" && st.menu && menuKey(e)) { e.preventDefault(); return; }
      if (k === "Escape") {
        e.preventDefault();
        if (st.mode === "working" || st.mode === "sending") cancelJob(); else close();
        return;
      }
      if (st.mode === "done") {
        if (k === "Enter") { e.preventDefault(); submit(); }
        else if (k === "Tab" && curModel()) { e.preventDefault(); cycleModel(e.shiftKey ? -1 : 1); input.focus(); }
        else if ((k === "ArrowUp" || k === "ArrowDown") && inInput && browsing()) { if (browseHistory(k === "ArrowUp" ? -1 : 1)) e.preventDefault(); }
        else if ((k === "z" || k === "Z") && (e.metaKey || e.ctrlKey) && !e.shiftKey && !input.value) { e.preventDefault(); undoJob(); }
        else if (!inInput && plain && k.length === 1) input.focus();

      } else if (st.mode === "failed") {
        if (k === "Enter") { e.preventDefault(); inEl.querySelector(".chromebtn").click(); }
        else if (k === "ArrowUp") { e.preventDefault(); unpin(); tryAgain(); }
      }
      return;
    }
    e.stopImmediatePropagation();
    if (e.type !== "keydown" || e.isComposing || !e.isTrusted) return;
    const barOpen = !wrap.hidden && st.view === "idle";
    if (st.menu && menuKey(e)) { e.preventDefault(); return; }
    if (k === "Escape") {
      e.preventDefault();
      if (!attachments.hidden) { closeAttachments(); return; }
      if (st.selection.length) { st.selection = []; st.histAt = -1; syncBar(); schedule(); }
      else close();
      return;
    }
    if (k === "ArrowUp" || k === "ArrowDown") {
      if (inInput && !input.value && !st.selection.length && st.hover) {
        input.blur(); e.preventDefault(); walk(k === "ArrowUp" ? -1 : 1); return;
      }
      if (inInput && !browsing()) return;
      e.preventDefault();
      // In the text: earlier prompts, never the selection. Picking (input not focused): parent / child.
      if (inInput) { if (barOpen && browsing()) browseHistory(k === "ArrowUp" ? -1 : 1); return; }
      walk(k === "ArrowUp" ? -1 : 1);
      return;
    }
    if (k === "Enter") {
      e.preventDefault();
      if (barOpen && input.value.trim()) submit();
      else if (barOpen) input.focus();
      return;
    }
    if (k === "Tab" && barOpen) { e.preventDefault(); if (curModel()) cycleModel(e.shiftKey ? -1 : 1); input.focus(); return; }
    if (inInput || root.activeElement === input) return;
    // Typing anywhere goes into the bar.
    if (barOpen && plain && k.length === 1 && k !== " ") { input.focus(); return; }
  }

  function onLeave() {
    if (st.voice === "recording") { st.held = false; toggleVoice(); }
    else if (st.voice === "starting") st.release = true;
  }
  function onScroll(e) { if (e.type === "resize") positionComposer(); if (st.open) schedule(); }

  function startPicking() {
    st.mode = "pick";
    host.style.setProperty("display", "block", "important");
    const ae = doc.activeElement;
    if (ae && ae !== doc.body && ae !== host && typeof ae.blur === "function") ae.blur();
    clearInterval(st.pollTimer);
    st.pollTimer = setInterval(() => { if (st.selection.length || st.hover) schedule(); }, 250);
    syncBar();
    schedule();
  }

  function stopPicking() {
    if (root.activeElement === input) input.blur();
    closeMenu();
    hl.hidden = true;
    shield.hidden = true;
  }

  // ---------- open / close ----------

  const KEY_EVENTS = ["keydown", "keyup", "keypress"];

  function open(a) {
    a = a || {};
    st.open = true;
    dragged = null;
    dock.classList.remove("top");
    dock.removeAttribute("style");
    st.changeId = a.changeId || null;
    st.changeName = "";
    st.selection = [];
    st.hover = null;
    st.walk = [];
    st.walkLockAt = null;
    st.jobId = null;
    st.turns = [];
    st.current = null;
    st.follow = false;
    st.histAt = -1;
    input.value = "";
    if (!host.isConnected) doc.documentElement.appendChild(host);
    for (const t of SWALLOW) win.addEventListener(t, onSwallow, true);
    win.addEventListener("contextmenu", onSwallow, true);
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("mouseover", onOver, true);
    win.addEventListener("mouseout", onOver, true);
    for (const t of KEY_EVENTS) win.addEventListener(t, onKey, true);
    win.addEventListener("scroll", onScroll, { capture: true, passive: true });
    win.addEventListener("blur", onLeave);
    win.addEventListener("resize", onScroll, { passive: true });
    try { chrome.runtime.onMessage.addListener(onMessage); } catch (_) {}

    const id = st.changeId;
    const state = send({ type: "mafw/getState" }, 5000);
    Promise.all([state, prefsReady]).then(([s]) => {
      if (!st.open) return;
      useState(s);
      if (id && st.changeId === id) useChange(s, id);
    });

    if (a.jobId) {
      // Reopened after a reload during a job: show its progress, and keep the request for Try again.
      st.jobId = a.jobId;
      st.lastPrompt = st.sentPrompt = typeof a.prompt === "string" ? a.prompt : "";
      st.lastSelection = [];
      st.lastSelectors = Array.isArray(a.selectors) ? a.selectors.filter((x) => typeof x === "string") : [];
      st.sentAt = Date.parse(a.startedAt) || Date.now();
      st.mode = "working";
      setView("working");
      st.expanded = a.docked === false;
      showWorking("Working");
      if (a.docked) pin(true);
      if (ball.hidden) mb.focus({ preventScroll: true });
      return;
    }
    startPicking();
    input.focus({preventScroll:true});
    if (!a.changeId) showCoach();
  }

  function useChange(s, id) {
    if (!s) return;
    const ch = (s.changes || []).find((c) => c.id === id);
    if (!ch) return;
    st.changeName = ch.name || id;
    const selectors = [];
    const check = ch.check || {};
    for (const a of check.assert || []) {
      for (const k of ["hidden", "visible", "exists", "absent", "text", "style"]) if (typeof a[k] === "string") selectors.push(a[k]);
    }
    const found = [];
    for (const sel of selectors) {
      let list = [];
      try { list = doc.querySelectorAll(sel); } catch (_) {}
      for (const el of list) {
        if (found.length >= 12) break;
        const r = el.getBoundingClientRect();
        if (r.width && r.height && !found.includes(el)) found.push(el);
      }
    }
    if (st.mode === "pick" && !st.selection.length) st.selection = found;
    syncBar();
    renderChips();
    schedule();
  }

  let coached, coachTimer;
  function dismissCoach() {
    clearTimeout(coachTimer);
    $(".coach").hidden = true;
  }
  async function showCoach() {
    if (coached || (await store.get(["mafw.attachIntro"]))["mafw.attachIntro"] || !st.open || st.mode !== "pick" ||
        input.value || st.selection.length || st.menu) return;
    coached = true;
    store.set({"mafw.attachIntro":true});
    $(".coach").hidden = false;
    coachTimer = setTimeout(dismissCoach, 4200);
  }
  function close() {
    dismissCoach();
    if (!st.open) return;
    closeAttachments();
    files.length = 0; renderFiles();
    fileView.close(); clearPreview();
    $(".viewer").close();
    unpin();
    cancelVoice();
    move = null; drag = null;
    flight?.cancel();
    $(".morph")?.remove();
    st.open = false;
    st.mode = "off";
    stopPicking();
    hideBar();
    clearInterval(st.pollTimer); st.pollTimer = 0;
    for (const b of sels.children) b.hidden = true;
    cancelAnimationFrame(st.raf);
    st.raf = 0;
    for (const t of SWALLOW) win.removeEventListener(t, onSwallow, true);
    win.removeEventListener("contextmenu", onSwallow, true);
    win.removeEventListener("pointermove", onMove, true);
    win.removeEventListener("mouseover", onOver, true);
    win.removeEventListener("mouseout", onOver, true);
    for (const t of KEY_EVENTS) win.removeEventListener(t, onKey, true);
    win.removeEventListener("scroll", onScroll, true);
    win.removeEventListener("blur", onLeave);
    win.removeEventListener("resize", onScroll);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch (_) {}
    if (rim) { rim.stop(); rim = null; }
    st.selection = [];
    st.hover = null;
    st.turns = [];
    st.current = null;
    host.remove();
  }

  function toggle(a) {
    a = a || {};
    if (!st.open) return open(a);
    const wantsOther = (a.changeId && a.changeId !== st.changeId) || (a.jobId && a.jobId !== st.jobId);
    if (wantsOther || (a.jobId && st.mode === "failed")) { close(); open(a); return; }
    if (!ball.hidden || st.mode === "working" || st.mode === "sending") { unpin(); return; }
    // Alt+M over a result (done card, failure) starts a new pick; while picking it closes.
    const again = st.mode === "done" || st.mode === "failed";
    close();
    if (again) open(a);
  }

  // ---------- UI events inside the shadow root ----------

  input.addEventListener("input", () => { dismissCoach(); resizeInput(); st.histAt = -1; });
  modelBtn.addEventListener("click", () => { if (st.menu) closeMenu(); else openMenu(); });
  menu.addEventListener("click", (e) => {
    const target = e.target.closest("button");
    if (!target) return;
    if (target.matches(".mh")) {
      const group = target.dataset.group;
      if (folded.has(group)) folded.delete(group); else folded.add(group);
      renderMenu(true); input.focus({preventScroll:true}); return;
    }
    if (target.matches(".manage")) {
      closeMenu();
      return send({type:"mafw/manageModels"});
    }
    if (target.matches(".mrow")) {
      st.menuAt = st.models.findIndex(m => m.id === target.dataset.id);
      pickModel(target.dataset.id);
    } else if (target.matches(".fast")) saveOptions({ fast:!options().fast });
    else closeMenu();
    if (st.view === "idle" || st.view === "done") input.focus({ preventScroll: true });
  });
  // Clicks inside the overlay must not reach page listeners.
  for (const t of ["click", "mousedown", "pointerdown", "mouseup", "pointerup"]) root.addEventListener(t, (e) => e.stopPropagation());
  // A click on the pill (not on a control) puts the caret in the input.
  mb.addEventListener("mousedown", (e) => {
    if (!chips.contains(e.target)) closeAttachments();
    if (st.menu && !modelBtn.contains(e.target)) closeMenu();
    if ((st.view === "idle" || st.view === "done") && e.target !== input && !(e.target.closest && e.target.closest("button,select,summary,details"))) { e.preventDefault(); input.focus(); }
  });
  chips.onclick = attachments.onclick = e => {
    const chip = e.target.closest("button");
    if (!chip) return;
    if (chip.matches(".more")) {
      closeMenu();
      attachments.hidden = !attachments.hidden;
    } else if (chip.matches(".clear-all")) st.selection = [];
    else if (chip.matches(".close")) closeAttachments();
    else st.selection.splice(Number(chip.dataset.index), 1);
    syncBar(); schedule(); input.focus({preventScroll:true});
  };
  shield.addEventListener("pointermove", (e) => { st.pointer = { x: e.clientX, y: e.clientY }; schedule(); });

  globalThis.__mafwPicker = { toggle, close, get open() { return st.open; } };
  open(args);

  // ---------- fonts ----------

  // @font-face inside a shadow root is unreliable, so the faces go on the document under names no
  // page uses. Bytes come from the extension (no CSP font-src involved), else the URL.
  function loadFonts() {
    if (globalThis.__mafwFonts || typeof FontFace !== "function") return;
    globalThis.__mafwFonts = true;
    const faces = [["MAFW Inter", "assets/fonts/inter-latin-var.woff2"], ["MAFW Geist Mono", "assets/fonts/geist-mono-latin-var.woff2"]];
    for (const [family, path] of faces) {
      let url;
      try { url = chrome.runtime.getURL(path); } catch (_) { return; }
      fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .catch(() => `url("${url}")`)
        .then((src) => {
          const face = new FontFace(family, src, { weight: "100 900", style: "normal", display: "block" });
          doc.fonts.add(face);
          return face.load();
        })
        .catch(() => {});
    }
  }

  // ---------- styles ----------

  function CSS_TEXT() {
    return `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
:host {
  --ground: #000; --ground-2: #0a0a0a; --panel: #141414;
  --ink: #ededed; --ink-2: #a1a1a1; --ink-3: #b1b3bb;
  --ring: rgba(255,255,255,.16);
  --plate: radial-gradient(130% 150% at 50% -10%, #222328, #101114 75%);
  --chip: linear-gradient(180deg, #fbfcfd 0%, #dfe2e6 47%, #b4b8bf 53%, #eceef1 100%);
  --ok: #86cfa2; --broken: #f0786b;
  --sans: "MAFW Inter", Inter, "Segoe UI Variable Text", system-ui, -apple-system, sans-serif;
  --mono: "MAFW Geist Mono", "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --spring: cubic-bezier(.32, 1.38, .45, 1);
  --ease: cubic-bezier(.16, 1, .3, 1);
}
.dock, .lbl, .mark i { font: 400 13px/1.4 var(--sans); color: var(--ink); -webkit-font-smoothing: antialiased; text-align: left; letter-spacing: normal; text-transform: none; }
button { all: unset; box-sizing: border-box; cursor: default; font: inherit; color: inherit; }
:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
.mb:focus { outline: none; }
.dots { display: block; height: 10px; width: auto; overflow: visible; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* Precision marks */
.hl, .mark, .shield { position: fixed; left: 0; top: 0; pointer-events: none; will-change: transform; }
.hl,.mark { border-radius:5px; background:#799cff15; box-shadow:0 0 0 1px #141619,0 0 0 2.5px #fff,0 2px 7px 1px #1115; }
.hl::before,.mark::before { content:""; position:absolute; inset:-3px; border-radius:7px; border:3px solid #20232a; mask:conic-gradient(at 12px 12px,transparent 75%,black 0) 0 0/calc(100% - 12px) calc(100% - 12px); }
.lbl { position: absolute; left: 0; top: 0; display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 7px; background:#1b1c20; white-space: nowrap;
  box-shadow: inset 0 0 0 1px var(--ring), 0 6px 18px -6px rgba(0,0,0,.6); font: 500 11px/1 var(--mono); color: var(--ink); }
.lbl b { font-weight: 600; } .lbl i { margin-left:7px; font-style: normal; color: var(--ink-2); } .lbl em { font-style: normal; color: var(--ink-3); margin-left: 10px; font-variant-numeric: tabular-nums; }
.mark { background:#638dff20; box-shadow:0 0 0 2px #446ee9,0 0 0 3px #fff,0 2px 8px 2px #18285044; }
.mark::before { border-color:#193aa5; }
.mark i { position: absolute; left: 0; top: 0; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--chip); color: #0d0e10;
  font: 500 10.5px/1 var(--mono); font-style: normal; box-shadow: inset 0 1px 0 #fff, inset 0 -1px 0 rgba(0,0,0,.3), 0 2px 8px rgba(0,0,0,.4); }
.shield { pointer-events: auto; background: transparent; cursor: default; }
@keyframes turn { to { --mafw-turn: 360deg; } }

/* ---------- the dock: thread, chips, the metal pill ---------- */
.dock { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); width: min(580px, calc(100vw - 24px)); pointer-events: none; }
.wrap { position: relative; display: flex; flex-direction: column; gap: 10px; }
.wrap > *, .thread > *, .chips > * { pointer-events: auto; }
.thread, .chips { pointer-events: none !important; }
.wrap.in-anim { animation: rise .26s var(--ease); }
@keyframes rise { from { opacity: 0; transform: translateY(8px) scale(.985);  } }

.chips { display: flex; gap: 6px; padding-left: 14px; flex-wrap: wrap; }
.chips:empty, .thread:empty { display: none; }
.chip { display: inline-flex; align-items: center; gap: 7px; height: 28px; max-width: 100%; padding: 0 12px 0 4px; border-radius: 999px; background: rgba(0,0,0,.88); backdrop-filter: blur(16px);
  box-shadow: inset 0 0 0 1px var(--ring), 0 8px 20px -8px rgba(0,0,0,.6); font: 400 12.5px/1 var(--sans); color: var(--ink); white-space: nowrap; overflow: hidden; }
.chip .n { flex: none; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--chip); color: #0d0e10; font: 500 10.5px/1 var(--mono); box-shadow: inset 0 1px 0 #fff, inset 0 -1px 0 rgba(0,0,0,.3); }
.chip code { font: 500 11.5px/1 var(--mono); color: var(--ink-2); }
.chip .tx { overflow: hidden; text-overflow: ellipsis; }
.chip.more { padding: 0 12px; color: var(--ink-2); font: 500 11.5px/1 var(--mono); }
.chip.ctx { padding: 0 12px; gap: 8px; }
.chip.ctx .k { color: var(--ink-3); }

.mbox { position: relative; }
.mb { position: relative; display: block; height: 58px; border-radius: 999px; }
.mb > canvas { position: absolute; left: 50%; top: 50%; max-width: none; transform: translate(-50%, -50%); pointer-events: none; z-index: 1; }
.plate { position: absolute; inset: 0; border-radius: inherit; background: var(--plate); box-shadow: 0 30px 60px -28px rgba(0,0,0,.95), 0 12px 30px -12px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.07); transition: box-shadow .2s ease-out; }
.mb.flat > .plate::before { content: ""; position: absolute; inset: -1px; border-radius: inherit; padding: 1px;
  background: conic-gradient(from var(--mafw-turn, 0deg), #5e636b, #fff 8%, #6b7078 18%, #e4e8ed 30%, #3f434a 44%, #f6f8fa 56%, #7c8189 70%, #fff 82%, #4d5158 92%, #5e636b);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; animation: turn 7s linear infinite; }
.wrap[data-state="working"] .mb.flat > .plate::before { animation-duration: 1.6s; }
.in { position: relative; z-index: 2; display: flex; align-items: center; gap: 10px; height: 100%; padding: 0 11px 0 22px; }
.glyph { width: 15px; height: 15px; flex: none; color: var(--ink-2); }
/* chrome: only what you press */
.chromebtn, .chrome-chip { position: relative; overflow: hidden; isolation: isolate; display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: #0d0e10; background: var(--chip);
  font: 500 13px/1 var(--sans); letter-spacing: -.01em; white-space: nowrap; flex: none;
  box-shadow: inset 0 1px 0 #fff, inset 0 -1px 0 rgba(0,0,0,.3), 0 3px 12px rgba(0,0,0,.55); text-shadow: 0 1px 0 rgba(255,255,255,.55); transition: transform .3s var(--spring); }
.chromebtn::after, .chrome-chip::after { content: ""; position: absolute; inset: 0; z-index: -1; background: linear-gradient(105deg, transparent 30%, rgba(255,255,255,.9) 50%, transparent 70%); translate: -130% 0; }
.chromebtn:hover::after, .chrome-chip:hover::after { translate: 130% 0; transition: translate 1s cubic-bezier(.2,.7,.2,1); }
.chromebtn:active, .chrome-chip:active { transform: scale(.97); transition-duration: .08s; }
.chromebtn.sm { height: 34px; padding: 0 15px; border-radius: 999px; }
.chrome-chip { height: 34px; padding: 0 12px 0 15px; border-radius: 999px; }
.chrome-chip svg { width: 10px; height: 10px; }
.chrome-chip .ml { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.ghost { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 13px; border-radius: 999px; color: var(--ink-2); font: 500 13px/1 var(--sans); box-shadow: inset 0 0 0 1px var(--ring); transition: color .2s ease, background .2s ease; flex: none; }
.ghost:hover { color: var(--ink); background: rgba(255,255,255,.05); }
.ghost.sm { height: 30px; padding: 0 13px; font-size: 13px; }

/* working */
.step { position: relative; flex: 1; min-width: 0; height: 22px; overflow: hidden; font: 400 15.5px/22px var(--sans); letter-spacing: -.012em; }
.step .s { position: absolute; left: 0; top: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: transform .22s var(--ease), opacity .22s var(--ease), filter .22s; }
.secs { flex: none; color: var(--ink); }
.who { flex: none; font: 500 12px/1 var(--mono); color: var(--ink-3); box-shadow: -1px 0 0 rgba(255,255,255,.1); margin-left: 4px; padding: 4px 4px 4px 12px; white-space: nowrap; max-width: 140px; overflow: hidden; text-overflow: ellipsis; }
.xbtn { flex: none; width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; color: var(--ink-2); box-shadow: inset 0 0 0 1px var(--ring); transition: color .2s ease, background .2s ease; }
.xbtn:hover { color: var(--ink); background: rgba(255,255,255,.06); }
.trail { display: inline-flex; gap: 12px; padding-left: 4px; font: 500 11.5px/1 var(--mono); }
.trail i { font-style: normal; color: #a4a6ad; transition: color .2s ease; }
.trail i.past { color: var(--ink-3); } .trail i.on { color: var(--ink); }

/* failed */
.fdot, .odot { flex: none; width: 7px; height: 7px; border-radius: 50%; margin-right: 2px; }
.fdot { background: var(--broken);  }
.odot { background: var(--ok);  }
.fail { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font: 400 14.5px/1.3 var(--sans); letter-spacing: -.01em; }

/* done, as a thread */
.thread { display: flex; flex-direction: column; gap: 6px; }
.turn.old { align-self: flex-start; display: inline-flex; align-items: center; gap: 10px; max-width: 100%; height: 30px; padding: 0 14px; border-radius: 999px; background: rgba(0,0,0,.86); backdrop-filter: blur(16px);
  box-shadow: inset 0 0 0 1px var(--ring); font: 400 12.5px/1 var(--sans); color: var(--ink-3); white-space: nowrap; overflow: hidden; }
.turn.old .you { min-width: 0; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; }
.turn.old .res { display: inline-flex; align-items: center; gap: 4px; color: var(--ink-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; }
.turn.old .res svg { width: 11px; height: 11px; flex: none; }
.turn.old .meta { flex: none; font: 500 11px/1 var(--mono); }
.turn.you-now { align-self: flex-end; max-width: 80%; padding: 9px 14px; border-radius: 16px 16px 5px 16px; background: #141414; box-shadow: inset 0 0 0 1px var(--ring), 0 10px 24px -10px rgba(0,0,0,.6);
  font: 400 13.5px/1.3 var(--sans); letter-spacing: -.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.turn.now { position: relative; display: flex; align-items: center; gap: 12px; padding: 14px 14px 14px 18px; border-radius: 18px; background: rgba(0,0,0,.92); backdrop-filter: blur(16px);
  box-shadow: inset 0 0 0 1px var(--ring), 0 16px 40px -16px rgba(0,0,0,.8); }
.turn.now .msg { flex: 1; min-width: 0; display: grid; gap: 7px; }
.turn.now b { font: 430 19px/1.2 var(--sans); letter-spacing: -.03em; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.turn.now .meta { font: 500 11.5px/1 var(--mono); color: var(--ink-3); }
.wrap[data-state="done"] .turn.now { animation: rise .32s var(--ease); }

/* model menu: a black card with a ring, rising above the chips */
.menu { position: absolute; z-index: 5; right: 40px; bottom: calc(100% + 10px); width: 300px; padding: 6px; border-radius: 14px; background: var(--ground-2); transform-origin: bottom right;
  box-shadow: inset 0 0 0 1px var(--ring), 0 24px 60px -12px rgba(0,0,0,.9), 0 0 0 .5px rgba(0,0,0,.6); animation: pop .2s var(--ease); }
.wrap.has-chips .menu { bottom: calc(100% + 48px); }
@keyframes pop { from { opacity: 0; transform: translateY(6px) scale(.985);  } }
.mh { display: flex; justify-content: space-between; padding: 8px 10px 6px; font: 400 12.5px/1 var(--sans); color: var(--ink-3); }
.mrow { width: 100%; display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 8px 0 10px; border-radius: 10px; font: 400 13.5px/1 var(--sans); letter-spacing: -.01em; text-align: left; transition: background .2s ease; }
.mrow:hover, .mrow.at { background: rgba(255,255,255,.04); }
.mrow.sel { background: var(--panel); box-shadow: inset 0 0 0 1px rgba(255,255,255,.06); }
.mrow .t { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mrow .t small { margin-left: 8px; font-size: 12.5px; color: var(--ink-3); }
.mrow .macc { font: 500 11.5px/1 var(--mono); color: var(--ink-3); }
.ck { width: 18px; height: 18px; flex: none; border-radius: 50%; display: grid; place-items: center; box-shadow: inset 0 0 0 1px var(--ring); }
.mrow.sel .ck { background: var(--chip); color: #0d0e10; box-shadow: inset 0 1px 0 #fff, inset 0 -1px 0 rgba(0,0,0,.3); }
.ck svg { width: 10px; height: 10px; }

/* Satin bezel, silver keys and a dark recessed writing surface. */
.dock { left:0; right:0; margin:auto; transform:none; bottom:clamp(12px,4vh,48px); }
.wrap { gap:8px; }
.mb { height:auto; border-radius:25px; padding:2px; isolation:isolate; }
.plate { background:var(--plate); box-shadow:inset 0 0 0 1px #ffffff38,0 0 0 1px #090a0d99,0 16px 42px -10px #0009,0 4px 10px #0003; }
.chips,.thread,.in,.voice { position:relative; z-index:2; }
.in { padding:10px 12px; height:auto; }
[data-state="idle"] .in,[data-state="done"] .in { display:block; }
.entry,.controls { display:flex; align-items:center; gap:7px; }
.entry { align-items:flex-start; margin:4px 0 14px 6px; }
.q { all:unset; box-sizing:border-box; flex:1; min-width:0; min-height:25px; max-height:min(28vh,168px); overflow:auto; overflow-wrap:anywhere; white-space:pre-wrap; font:430 16px/24px var(--sans); letter-spacing:-.018em; caret-color:white; }
.q::selection { background:#b9c9e548; color:white; }
.q::placeholder { color:#b5b7bf; }
.flex { flex:1; }
.quiet,select,.xbtn { display:inline-flex; justify-content:center; align-items:center; gap:6px; height:33px; border:1px solid #ffffff26; background:#26272b; box-shadow:inset 0 1px #ffffff12,0 1px 2px #0008; padding:0 10px; font:500 12px var(--sans); color:#e4e6ed; border-radius:16px; }
select { color-scheme:dark; padding-right:4px; max-width:110px; }
.quiet.close { width:24px; height:24px; color:var(--ink-2); background:none; box-shadow:none; border:none; padding:0; }
.dock.top { bottom:auto; top:clamp(12px,4vh,48px); }
.dock.top .menu { bottom:auto; top:calc(100% + 6px); max-height:calc(90vh - 100%); transform-origin:top left; }
.close svg,.xbtn svg { width:14px; height:14px; }
.uploads,.file-error { position:relative; z-index:2; margin:10px 14px 0; }
.uploads { display:grid; gap:5px; margin:15px 18px 0; }
.uploads:empty,.file-error:empty,.file-strip:empty,.file-list:empty { display:none; }
.file-strip { display:flex; gap:8px; overflow-x:auto; scroll-snap-type:x proximity; overscroll-behavior:contain; }
.file-strip > div { position:relative; flex:none; width:64px; height:64px; border-radius:9px; overflow:hidden; scroll-snap-align:start; background:#101115; }
.file-strip > div::after { content:""; position:absolute; inset:0; border-radius:inherit; border:1px solid #ffffff26; pointer-events:none; }
.file-strip .file-open { width:100%; height:100%; cursor:zoom-in; border-radius:inherit; }
.file-strip .file-icon,.file-icon :is(img,video) { width:100%; height:100%; min-width:0; min-height:0; object-fit:cover; }
.file-icon img + svg { display:none; }
.file-icon video + svg { position:absolute; inset:0; margin:auto; color:white; filter:drop-shadow(0 1px 3px #000); }
.file-strip .file-remove { position:absolute; top:4px; right:4px; width:18px; height:18px; background:#101114cc; color:white; box-shadow:0 0 0 1px #ffffff20; }
.file-list { max-height:clamp(32px,14vh,108px); overflow:auto; overscroll-behavior:contain; }
.file-list > div,.file-list .file-open { display:flex; align-items:center; gap:8px; }
.file-list .file-open { flex:1; min-width:0; font:450 14px/30px var(--sans); }
.file-list .file-open > span:last-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.file-list .file-open:hover > span:last-child { text-decoration:underline; }
.file-open:focus-visible,.file-remove:focus-visible { outline-offset:-2px; }
.file-icon { display:grid; place-items:center; flex:none; color:#bad5ff; }
.file-list .file-icon svg { width:18px; height:18px; }
.file-icon.audio { color:#ceb6ff; }
.file-icon.video { color:#ffa99e; }
.file-icon.code { color:#92e5cc; }
.file-detail { color:#b5b7c1; font:450 12px/20px var(--sans); }
.file-remove,.file-view button { display:grid; place-items:center; width:24px; height:24px; border-radius:50%; flex:none; color:#c7c9d2; }
.file-remove svg,.file-view button svg { width:14px; height:14px; }
.file-remove:hover,.file-view button:hover { color:white; background:#ffffff18; }
.file-strip .file-remove:hover { background:#151519; }
.file-view { pointer-events:auto; background:#18191d; color:var(--ink); color-scheme:dark; padding:0;
  width:fit-content; min-width:min(360px,92vw); max-width:92vw; max-height:90vh; border:1px solid #ffffff30; border-radius:20px; box-shadow:0 12px 64px #0008; }
.file-view::backdrop { background:#050609c9; }
.file-view header { display:flex; gap:20px; align-items:center; padding:14px 10px 14px 18px; }
.file-view header div { flex:1; min-width:0; }
.file-title { font:560 15px/21px var(--sans); overflow-wrap:anywhere; max-height:16vh; overflow:auto; }
.file-body { display:grid; justify-items:center; background:#101115; max-height:62vh; overflow:auto; }
.file-body img,.file-body video { display:block; max-width:90vw; max-height:62vh; object-fit:contain; }
.file-body audio { width:min(440px,82vw); margin:18px; }
.file-body pre { margin:0; width:min(680px,88vw); padding:18px; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; font:13px/1.6 var(--mono); }
.file-body .file-icon { margin-top:22px; }
.file-body p { margin:18px; font:14px/1.5 var(--sans); color:#c5c6cf; }
.file-error { color:#ffb5a8; font-size:13px; }
.attach,.mic,.xbtn { width:34px; padding:0; }
.quiet[aria-pressed=true] { color:#16171b; background:var(--chip); }
.mic[aria-pressed=true] { background:#ffc2b7; }
.voice { margin:2px 18px 12px; color:var(--ink-2); }
.voice time { color:#fff; font-variant-numeric:tabular-nums; margin:0 6px; }
.level { display:inline-block; width:60px; height:12px; vertical-align:-1px; border-radius:3px; background:#49494c; mask:repeating-linear-gradient(90deg, black 0 3px, transparent 3px 5px); }
.level::after { content:""; display:block; height:100%; width:var(--level,0%); background:#ffab9d; transition:width 80ms linear; }
button,select { cursor:pointer; transition:transform .19s var(--spring),filter .17s,background-color .17s; }
button:hover,select:hover { filter:brightness(1.16); }
.quiet:not([aria-pressed=true]):hover,.xbtn:hover { background-color:#393b41; }
button:active,select:active,.chrome-chip:active,.chromebtn:active { transform:translateY(1.5px) scale(.96); filter:brightness(.91); transition-duration:.06s; }
.chromebtn,.chrome-chip { box-shadow:inset 0 1px white,inset 0 -1px #ffffff91,0 2px #83878f,0 4px 6px #000a; font-weight:580; }
.send { width:36px; height:35px; border-radius:50%; }
.send svg { width:18px; height:18px; }
.send:disabled { filter:none; cursor:default; color:#b4b6bd; background:#292a2e; box-shadow:inset 0 0 0 1px #ffffff29; }
.chips { padding:12px 14px 0; max-height:15vh; overflow:auto; }
.chip { background:#2a2b30; padding-right:9px; gap:6px; max-width:min(238px,100%); box-shadow:inset 0 0 0 1px var(--ring); }
.chip svg { flex:none; }
.thread { max-height:25vh; overflow:auto; padding:14px 18px; border-bottom:1px solid var(--ring); gap:8px; }
.turn.old,.turn.now,.turn.you-now { background:none; box-shadow:none; padding:0; border-radius:0; backdrop-filter:none; max-width:100%; align-self:stretch; }
.turn.old { height:auto; min-height:20px; font-size:12px; }
.turn.you-now { color:var(--ink-2); font-size:13px; }
.turn.now { padding:3px 0; }
.turn.now b { font-size:16px; line-height:1.35; letter-spacing:-.016em; overflow-wrap:anywhere; }
.turn.now .meta { line-height:1.4; }
[data-state=working] .thread:not(:has(.old)) { border:0; padding-bottom:0; }
[data-state=working] .in { padding-left:16px; }
[data-state=failed] .in { padding:14px 16px; }
.fail { white-space:normal; line-height:1.45; }
.fail details { margin-top:4px; color:var(--ink-2); font:12px/1.5 var(--mono); max-height:16vh; overflow:auto; overflow-wrap:anywhere; }
.fail summary { font:500 12px var(--sans); cursor:pointer; }
.secs,.attempt { font:500 12px/1.5 var(--mono); font-variant-numeric:tabular-nums; }
.attempt,.restored { color:var(--ink-2); font-size:12px; }
.thread > * { flex-shrink:0; }
.thread .turn.old { min-height:24px; line-height:1.45; }
.thread .turn.old .res { display:block; flex:1; }
.thread .turn.old svg { flex:none; }
.thread .turn.you-now { overflow:visible; white-space:normal; }
.menu,.wrap.has-chips .menu { left:6px; right:auto; bottom:calc(100% + 8px); max-height:max(110px,calc(90vh - 100% - 44px)); width:min(382px,98%); display:flex; flex-direction:column; overflow:auto; border-radius:18px; background:#1b1c20; transform-origin:bottom left; }
.mh { font-weight:600; padding:12px 9px 7px; color:#d5d7de; align-items:center; justify-content:flex-start; gap:9px; }
.mh { width:100%; border-radius:9px; height:36px; padding:0 10px; }
.mh:hover { background:#ffffff0b; }
.mh small { color:#a0a4ae; font:11px var(--mono); margin-left:auto; }
.mh svg:last-child { width:11px; height:11px; transition:transform .18s; }
.mh[aria-expanded=false] svg:last-child { transform:rotate(-90deg); }
.mh:not(:first-child) { margin-top:5px; }
.mic.liquid { color:#e4e6ed; box-shadow:inset 0 1px #ffffff16,0 2px 3px #0006; border:0; background:#303237; }
.mic.liquid[aria-pressed=true] { background:#ffb6a8; color:#241814; }
.mic.liquid:not([aria-pressed=true]):hover { color:white; background:#393c45; box-shadow:inset 0 0 0 1px #ffffff80,0 2px 3px #0006; }
.chips { flex-wrap:nowrap; max-height:none; overflow:hidden; }
.chips .chip { min-width:0; }
.chip.more { gap:10px; padding:0 11px; font:540 12.5px var(--sans); color:var(--ink); }
.chip.more svg { width:10px; }
.stack { width:13px; height:10px; background:var(--chip); box-shadow:-2px -2px #494d58,-3px -3px #cdd1dc; margin:2px 0 0 3px; border-radius:2px; }
.clear-all { font-size:12px; color:var(--ink-2); padding:0 6px; }
.clear-all:hover { color:white; }
.attachments { position:absolute; bottom:calc(100% + 8px); left:8px; z-index:6; border-radius:18px; padding:6px; width:min(340px,96%); background:#1b1c20; box-shadow:inset 0 0 0 1px #ffffff28,0 13px 44px #0007; animation:pop .18s var(--ease); }
.dock.top .attachments { top:calc(100% + 8px); bottom:auto; }
.ahead { display:flex; align-items:center; justify-content:space-between; padding:6px 6px 9px 10px; font-weight:550; border-bottom:1px solid var(--ring); }
.attached-list { max-height:min(35vh,288px); overflow:auto; overscroll-behavior:contain; }
.attached-list .chip { display:flex; width:100%; max-width:none; border-radius:9px; padding:0 9px; background:none; box-shadow:none; height:36px; }
.attached-list small { color:#bfc3cc; margin-right:6px; font:11px var(--mono); }
.attached-list .tx { flex:1; text-align:left; }
.attached-list .chip:hover,.chip.more:hover { background:#393c45; }
.model .provider-mark { width:16px; height:16px; flex:none; }
.chrome-chip .ml { max-width:min(280px,44vw); white-space:nowrap; }
.mlist { min-height:85px; max-height:40vh; overflow:auto; overscroll-behavior:contain; padding:0 2px 6px; }
.tune,.mfoot { flex:none; border-top:1px solid var(--ring); padding:10px 8px; font:500 12px var(--sans); color:var(--ink-2); }
.tune,.mfoot,.fast { display:flex; align-items:center; justify-content:space-between; }
.tune { gap:12px; padding:9px 10px; }
.tune output { min-width:68px; color:#f2f3f6; font:500 12px var(--sans); text-transform:capitalize; }
.fast { width:30px; height:28px; justify-content:center; border-radius:9px; color:#b6bcc6; border:1px solid var(--ring); background:#2b2d32; fill:none; }
.fast[aria-pressed=true] { background:var(--chip); fill:currentColor; color:#13151a; box-shadow:0 1px 3px #0008; }
.effort { flex:1; padding:16px 10px; cursor:grab; touch-action:none; }
.effort:active { cursor:grabbing; }
.effort span { height:9px; display:flex; align-items:center; justify-content:space-between; position:relative; border-radius:8px;
  background:#101115; box-shadow:inset 0 2px 3px #000b,0 1px #ffffff30,0 -1px #000; }
.effort i { height:4px; width:4px; flex:none; position:relative; border-radius:50%; background:#818690; box-shadow:0 1px #ffffff32; }
.effort .pool { position:absolute; inset:1px auto 1px 0; width:var(--pct); border-radius:7px; overflow:hidden;
  background:linear-gradient(180deg,#c8cdd8,#f7f9ff 27%,#9199a8 62%,#ccd1de); transition:width .21s var(--spring); }
.pool::after { content:""; position:absolute; inset:0; background:linear-gradient(112deg,transparent 15%,#fff 28%,transparent 42%,#fff8 53%,transparent 75%);
  background-size:190% 100%; opacity:calc(.24 + var(--heat)*.76); animation:flow 2.4s linear infinite; }
@keyframes flow { from { background-position:195% } to { background-position:-20% } }
.effort .thumb { position:absolute; left:var(--pct); translate:-50% 0; width:23px; height:23px; border-radius:50%; pointer-events:none;
  background:radial-gradient(ellipse at 38% 18%,white 0%,#ffffff66 15%,transparent 42%),
    linear-gradient(165deg,#afb7c4,#eef0f6 36%,#a7afbc 51%,#717988 56%,#ced4df 76%,#fff);
  box-shadow:0 0 0 1px #07080aaa,0 3px 6px #000b,inset 0 1px 1px #fff,inset 0 -1px 1px #fff9;
  transition:left .22s cubic-bezier(.2,1.35,.38,1),transform .23s var(--spring); }
.thumb::after { content:""; position:absolute; inset:6px; border-radius:50%; box-shadow:inset 0 1px 2px #383e4a77,0 1px #fff9; background:linear-gradient(#a6adbb,#eff2f8); }
.effort:hover .thumb { transform:scale(1.09); }
.effort:active .thumb { transform:scale(1.22,.96); }
.tune:has([aria-valuetext=ultrathink]) output { color:#ffe3c3; }
[aria-valuetext=ultrathink] .pool { background:linear-gradient(#eaa070,#fff2d5 32%,#af7051 70%,#ffe8cd); }
.parent { pointer-events:auto; position:absolute; display:grid; place-items:center; width:24px; height:24px; border-radius:9px; background:var(--chip); color:#101115; box-shadow:0 0 0 1px #15181f99,inset 0 1px #fff,0 2px 6px #0004; }
.parent svg { width:15px; height:15px; }
.parent:hover { transform:translateY(-2px); }
.coach { position:absolute; bottom:calc(100% + 10px); left:50%; translate:-50%; background:#1b1c20; border-radius:13px; padding:8px 13px; white-space:nowrap; box-shadow:inset 0 0 0 1px #ffffff28,0 3px 12px #0004; pointer-events:none; animation:pop .4s var(--ease); }
.mb { cursor:grab; touch-action:none; }
.mb.moving,.mb.moving * { cursor:grabbing; }
.mb .q { cursor:text; touch-action:auto; }
.grip { position:absolute; left:50%; translate:-50% 0; top:0; height:15px; width:86px; display:grid; place-items:center; z-index:3; }
.grip::after { content:""; height:3px; width:30px; border-radius:8px; background:var(--chip); opacity:.12; transition:opacity .2s, width .22s var(--spring); }
.mb:hover .grip::after { opacity:.48; }
.grip:hover::after,.mb.moving .grip::after { opacity:1; width:46px; }
.morph { position:fixed; z-index:5; pointer-events:none; background:var(--plate); border:1.5px solid #c0c6d4; box-shadow:inset 0 1px #fff7,0 8px 28px #0005; overflow:hidden; }
.morph::after { content:""; position:absolute; inset:-40%; background:linear-gradient(110deg,transparent 32%,#ffffff40 50%,transparent 66%); animation:sweep .46s linear; }
@keyframes sweep { from { transform:translateX(-50%) } to { transform:translateX(50%) } }
.float[data-state=idle] { width:60px; }
.float[data-state=idle] .ball { padding:5px; }
.float[data-state=idle] :is(#ball-status,.arc) { display:none; }
.float[data-state=idle] .symbol { width:40px; height:40px; }
.float[data-state=idle] .glyph { color:#13151a; }
.dock .menu,.dock .attachments { max-height:var(--room,calc(92vh - 100%)); }
.dock.top .menu { max-height:var(--room,calc(92vh - 100%)); }
.dock .attachments { overflow:auto; }

.mfoot { padding:7px 5px 1px; }
.mfoot button { height:29px; }
.manage { padding:0 5px; }
.manage:hover { color:white; }
.mrow { height:36px; }
.mrow.sel { background:#303238; }
.mrow.at { box-shadow:inset 0 0 0 1px #ffffff50; }
.mrow:hover { background:#38393e; }
.mrow .t { line-height:1.4; }

[data-state=working] .step { height:auto; overflow:visible; }
[data-state=working] .step .s { position:static; white-space:normal; overflow-wrap:anywhere; }
.float { position:fixed; width:min(250px,calc(100vw - 24px)); pointer-events:auto; user-select:none; }
.ball { display:flex; align-items:center; gap:11px; background:var(--plate); width:100%; padding:5px 5px 5px 18px; height:60px; flex-direction:row-reverse; border-radius:32px; box-shadow:inset 0 0 0 1px #ffffff38,0 1px 2px #000a,0 7px 25px #0004; cursor:grab; touch-action:none; }
.ball:active { cursor:grabbing; transform:none; }
.left .ball { flex-direction:row; padding:5px 18px 5px 5px; }
.orb,.symbol { display:grid; place-items:center; border-radius:50%; }
.orb { overflow:hidden; width:50px; height:50px; flex:none; position:relative; background:#0a0b0e; color:#e7edf9; box-shadow:0 1px #ffffff20,inset 0 1px 4px #000; }
.arc { position:absolute; width:100%; height:100%; inset:0; transform:rotate(-90deg); fill:none; stroke:currentColor; stroke-width:3; stroke-linecap:round; }
.arc circle { transition:stroke-dasharray .6s var(--ease); }
.symbol { color:#101215; width:30px; height:30px; background:var(--chip); box-shadow:inset 0 1px #fff,0 2px #848893; }
.symbol svg { width:17px; height:17px; }
[data-state=working] .arc { animation:orbit 4s infinite linear; }
@keyframes orbit { to { transform:rotate(270deg); } }
[data-state=done] .orb { color:#8ee4b6; }
[data-state=failed]:not(.stopped) .orb { color:#ffa49a; }
#ball-status { min-width:0; flex:1; }
#ball-status b { font-size:13px; font-weight:580; letter-spacing:-.02em; }
#ball-status small { display:flex; gap:7px; color:#c1c5cf; margin-top:3px; font-size:11.5px; }
.clock { flex:none; white-space:nowrap; font:11.5px var(--mono); }
.engine { min-width:0; overflow-wrap:anywhere; line-height:1.15; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
.peek,.tip { position:absolute; top:100%; left:var(--peek-x); width:min(280px,calc(100vw - 24px)); }
.peek { padding-top:7px; display:none; }
.float:not(.drag):is(:hover,:has(:focus-visible)) .peek { display:block; animation:pop .18s var(--ease); }
.float:is(:hover,:has(:focus-visible)) .tip { display:none; }
.above .peek,.above .tip { bottom:100%; top:auto; padding-block:0 7px; }
.peek > div,.tip { background:#1b1c20; border-radius:18px; padding:14px; box-shadow:inset 0 0 0 1px #ffffff24,0 7px 25px #0005; }
.peek > div { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; max-height:40vh; overflow:auto; }
.peek p { width:100%; margin:0 0 4px; white-space:normal; overflow-wrap:anywhere; }
.float .tip { margin-block:7px; padding:10px 12px; font-size:12px; border-radius:13px; }
.viewer { pointer-events:auto; background:#18191d; padding:10px; border:1px solid #ffffff40; border-radius:18px; max-width:94vw; max-height:92vh; }
.viewer::backdrop { background:#090a0dba; }
.dock:has(.viewer[open]) .wrap { visibility:hidden; }
.viewer canvas { display:block; max-width:90vw; max-height:78vh; margin-top:10px; }
.viewer button { margin-left:auto; display:flex; }
.turn.now .msg > b::before { content:"✓"; padding-right:6px; color:#b5dec3; }
.eye.ghost { padding:0 8px; color:var(--ink); }
@media (max-width:480px) { .controls { flex-wrap:wrap; gap:5px; } .controls .model .ml { max-width:102px; } .who { display:none; } }


@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}`;
  }
})();
