// Injected into the picker's closed shadow root, or an extension document.
(() => {
  const shared = globalThis.__mafwShared ||= {};
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  shared.fmtElapsed = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? (ms / 1000).toFixed(1) + "s" : Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s";
  };

  // Measure the rendered lines, so font size, wrapping and explicit newlines all count.
  shared.promptText = text => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'prompt-text';
    button.disabled = true;
    const body = document.createElement('span');
    body.textContent = text;
    button.append(body);
    const observer = new ResizeObserver(() => {
      if (!body.clientWidth || button.ariaExpanded === 'true') return;
      button.disabled = body.scrollHeight <= body.clientHeight + 1;
      button.ariaExpanded = button.disabled ? null : 'false';
    });
    observer.observe(body);
    button.onclick = () => {
      button.ariaExpanded = String(button.ariaExpanded !== 'true');
      body.scrollTop = 0;
    };
    return button;
  };

  shared.controls = root => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      input,textarea { appearance:none; }
      button.prompt-text { width:100%; min-width:0; position:relative; text-align:left; color:inherit;
        font:inherit; display:block; cursor:pointer; padding:0 18px 0 0; white-space:pre-wrap; overflow-wrap:anywhere; }
      button.prompt-text:disabled { cursor:default; opacity:1; }
      button.prompt-text > span { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      button.prompt-text[aria-expanded=true] > span { display:block; max-height:min(18vh,160px); overflow:auto;
        overscroll-behavior:contain; user-select:text; }
      button.prompt-text:enabled::after { content:''; position:absolute; top:.35em; right:3px; width:6px; height:6px;
        border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); opacity:.8; }
      button.prompt-text[aria-expanded=true]::after { transform:rotate(225deg); top:.6em; }
      button.prompt-text:active { scale:none; translate:none; transform:none; }
      :is(*,html,body) { scrollbar-width:thin; scrollbar-color:transparent transparent; }
      :is(*,html,body):is(:hover,.scrolling,:focus-visible) { scrollbar-color:#e4e9ff52 transparent; }
      /* Chromium ignores the pseudo-elements if either standard property is non-auto. */
      @supports selector(::-webkit-scrollbar) {
        :is(*,html,body),:is(*,html,body):is(:hover,.scrolling,:focus-visible) { scrollbar-width:auto!important; scrollbar-color:auto!important; }
        *::-webkit-scrollbar { display:block!important; width:8px; height:8px; }
        *::-webkit-scrollbar-button { display:none; width:0; height:0; }
        *::-webkit-scrollbar-track,*::-webkit-scrollbar-corner { background:transparent; }
        *::-webkit-scrollbar-thumb { border-radius:10px; background:transparent; border:2px solid transparent; background-clip:padding-box; }
        :is(:hover,.scrolling,:focus-visible)::-webkit-scrollbar-thumb { background-color:#dbe1fa55; }
        *::-webkit-scrollbar-thumb:hover { background-color:#f8faff91; }
      }
      .liquid { position:relative; isolation:isolate; overflow:hidden; }
      .liquid::after { display:none; }
      .liquid::before {
        content:""; position:absolute; inset:-70% -30%; z-index:-1; pointer-events:none; opacity:0;
        background:radial-gradient(ellipse 29% 42% at 50% 50%,#fff 0%,#ffffffb3 22%,transparent 72%),
          linear-gradient(113deg,transparent 15%,#b4bdce 32%,#fbfdff 39%,#d1d8e6 50%,#ffffff 54%,#b4bed0 68%,transparent 84%);
        transform:translate3d(var(--mx,0),var(--my,0),0) rotate(var(--angle,0deg));
        transition:opacity .24s,transform .15s ease-out;
      }
      .liquid:enabled:hover::before { opacity:.93; }
      .liquid:enabled:hover { filter:none; transform:translateY(-1px) scale(1.035); }
      .liquid:enabled:active,.pp-hero:enabled:active { transform:scale(.94,.88); transition-duration:.065s; }
      .liquid.send:hover svg { transform:translateY(-1px); }
      .liquid svg { transition:transform .25s cubic-bezier(.16,1.35,.2,1); }
      .liquid.mic:enabled:hover::before { opacity:.32; background:linear-gradient(114deg,transparent 30%,#edf4ff 47%,transparent 64%); }
      .liquid.mic[aria-pressed=true]::before { display:none; }
      @media(prefers-reduced-motion:reduce) {
        .liquid,.liquid::before,.liquid svg,.pp-hero { transition:none!important; transform:none!important; translate:none!important; scale:none!important; }
      }
    `);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    const timers = new WeakMap();
    root.addEventListener('scroll', e => {
      const node = e.target === document ? document.documentElement : e.target;
      node.classList.add('scrolling');
      clearTimeout(timers.get(node));
      timers.set(node, setTimeout(() => node.classList.remove('scrolling'), 700));
    }, {capture:true, passive:true});
    let raf, target, x, y;
    root.addEventListener('pointermove', e => {
      if (calm.matches) return;
      const button = e.target.closest?.('.liquid:enabled');
      if (!button) return;
      target = button; x = e.clientX; y = e.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = target.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const u = x/r.width - r.left/r.width - .5, v = (y-r.top)/r.height - .5;
        target.style.setProperty('--mx', u * 36 + '%');
        target.style.setProperty('--my', v * 28 + '%');
        target.style.setProperty('--angle', 28 * u + 10 * v + 'deg');
      });
    }, {passive:true});
  };
  if (location.protocol === 'chrome-extension:') shared.controls(document);
})();
