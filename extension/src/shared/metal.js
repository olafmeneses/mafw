/* Liquid-metal rim (from the Oriel taste): one WebGL canvas round a pill, RGB split at its edge;
   speed and split are live. Paused off screen / hidden tab; CSS fallback; reduced motion = still.
   Classic script: attaches to globalThis.__mafwShared.metalRim (picker overlay and popup). */
(() => {
  const CALM = matchMedia('(prefers-reduced-motion: reduce)')

  function program(gl, fs) {
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return null } return s }
    const v = sh(gl.VERTEX_SHADER, 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }'), f = sh(gl.FRAGMENT_SHADER, fs)
    if (!v || !f) return null
    const prog = gl.createProgram(); gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null
    gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    return prog
  }

  /* A loop that only runs while its canvas is on screen and the tab is visible. */
  function loop(cv, frame) {
    let raf = 0, on = false, seen = false, last = 0
    const tick = (now) => { const dt = Math.min(.05, (now - (last || now)) / 1000); last = now; frame(dt); raf = requestAnimationFrame(tick) }
    const sync = () => { const want = seen && !document.hidden; if (want && !on) { on = true; last = 0; raf = requestAnimationFrame(tick) } else if (!want && on) { on = false; cancelAnimationFrame(raf) } }
    const io = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; sync() }, { rootMargin: '80px' })
    io.observe(cv); document.addEventListener('visibilitychange', sync)
    return { stop() { on = false; cancelAnimationFrame(raf); io.disconnect(); document.removeEventListener('visibilitychange', sync) } }
  }

  /* ---------------- B · liquid-metal rim (Oriel's technique, with live speed and split) ---------------- */
  const METAL_FRAG = `precision highp float;
  uniform vec2 uRes, uHalf, uPointer; uniform float uT, uHover, uPress, uK, uBw, uVeil, uR, uSplit, uSpread;
  float sdBox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return min(max(q.x, q.y), 0.) + length(max(q, 0.)) - r; }
  float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y) * 2. - 1.; }
  float around(vec2 p, vec2 b, float r){
    float ax = max(b.x - r, 0.), ay = max(b.y - r, 0.), Q = 1.5707963 * r, P = 4. * (ax + ay + Q), s;
    if (abs(p.x) > ax && abs(p.y) > ay) {
      float th = atan(p.y - sign(p.y) * ay, p.x - sign(p.x) * ax); if (th < 0.) th += 6.2831853;
      if (th <= 1.5707963) s = ay + r * th;
      else if (th <= 3.1415927) s = ay + Q + 2. * ax + r * (th - 1.5707963);
      else if (th <= 4.712389) s = 3. * ay + 2. * Q + 2. * ax + r * (th - 3.1415927);
      else s = 3. * ay + 3. * Q + 4. * ax + r * (th - 4.712389);
    } else if (b.x - abs(p.x) < b.y - abs(p.y)) s = p.x > 0. ? (p.y >= 0. ? p.y : P + p.y) : ay + 2. * Q + 2. * ax + (ay - p.y);
    else s = p.y > 0. ? ay + Q + (ax - p.x) : 3. * ay + 3. * Q + 2. * ax + (p.x + ax);
    return fract(s / P); }
  float lobe(float u, float w){ u = fract(u); float x = min(u, 1. - u); return exp(-x * x / (w * w)); }
  float light(float s, float t){ return .16 + .72 * lobe(s - t * .072, .07) + .46 * lobe(s + t * .045 + .41, .13) + .3 * lobe(s - t * .025 + .73, .2); }
  float band(float v){ float u = fract(v); return smoothstep(.25, .30, u) * (1. - smoothstep(.70, .75, u)); }
  void main(){
    vec2 p = gl_FragCoord.xy - uRes * .5;
    float sd = sdBox(p, uHalf, uR), bw = uBw * uK, s = around(p, uHalf, uR), t = uT;
    float topLift = mix(1., .55 + .45 * (p.y / uHalf.y), .35);
    vec2 delta = (p - uPointer) / uHalf.y;
    float pull = uHover * exp(-.52 * dot(delta, delta));
    s += .055 * pull * delta.x;
    bw *= 1. + .85 * pull;
    vec3 rim;
    for (int c = 0; c < 3; c++) {
      float o = float(c) - 1.;
      float v = light(s + o * uSplit, t);
      float b = 1. - smoothstep(0., bw * 1.15, abs(sd + bw * .6 + o * uSpread * uK));
      if (c == 0) rim.r = v * b; else if (c == 1) rim.g = v * b; else rim.b = v * b;
    }
    rim *= topLift * (1. + uPress * .8 + 2.4 * pull);
    vec2 q = vec2(p.x, -p.y) / (uHalf.y * 2.);
    vec3 face = vec3(0.);
    float inside = 1. - smoothstep(-1., 1., sd);
    if (uHover > .002 && inside > 0.) {
      q += vec2(delta.x, -delta.y) * pull * (.48 + .4 * uPress);
      float valley = (noise(vec2(q.x * .5, t * .15)) * .62 + noise(vec2(q.x * 1.07 + 4., t * .1)) * .28) * .55;
      float dens = 2.2 * exp(1.9 * noise(vec2(q.x * .32 + 9., t * .12)));
      float V = (q.y - valley) * dens + .12 * noise(q * vec2(1.4, 2.6) + vec2(t * .05, -t * .03));
      vec3 col = vec3(band(V + .11), band(V), band(V - .13));
      col = mix(col, vec3(dot(col, vec3(.33))), .25);
      float lit = smoothstep(-.28, .12, q.y - valley);
      float veil = 1. - smoothstep(.42, .9, abs(p.y) / uHalf.y);
      face = col * lit * 1.75 * mix(1., uVeil, veil) * uHover;
    }
    face += vec3(.33 * pull * (.4 + abs(delta.y)));
    // Reflections collect at the bevel. Leave the text lane dark at peak brightness.
    face *= mix(.35, .9, smoothstep(.5, .92, abs(p.y)/uHalf.y));
    float halo = exp(-max(sd, 0.) / (9. * uK)) * (1. - inside);
    vec3 glow = vec3(.62, .68, .8) * halo * (.06 + .2 * uHover + .22 * uPress) * (.5 + .5 * light(s, t));
    // Platinum highlights retain the moving reflections without a red/blue fringe.
    vec3 source = face * inside + rim + glow * .25;
    float silver = dot(source, vec3(.26, .55, .19));
    vec3 rgb = mix(silver * vec3(.94, .97, 1.04), source, .12);
    float a = clamp(max(rgb.r, max(rgb.g, rgb.b)), 0., 1.);
    gl_FragColor = vec4(min(rgb, vec3(1.)), a);
  }`;

  (globalThis.__mafwShared ||= {}).metalRim = (btn, opts = {}) => {
    const PAD = opts.pad ?? 24, CORNER = opts.radius ?? 0
    const cv = document.createElement('canvas'); cv.className = 'metal'; cv.setAttribute('aria-hidden', 'true')
    ;(btn.querySelector(':scope > .plate') || btn.firstChild).after(cv)
    const flat = () => { cv.remove(); btn.classList.add('flat'); return { stop() {}, set() {} } }
    const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false })
    if (!gl) return flat()
    const prog = program(gl, METAL_FRAG); if (!prog) return flat()
    const U = Object.fromEntries(['uRes', 'uHalf', 'uPointer', 'uT', 'uHover', 'uPress', 'uK', 'uBw', 'uVeil', 'uR', 'uSplit', 'uSpread'].map((n) => [n, gl.getUniformLocation(prog, n)]))
    let w = 0, h = 0, k = 1
    const size = () => {
      k = Math.min(devicePixelRatio || 1, 2); w = btn.offsetWidth; h = btn.offsetHeight
      cv.width = Math.round((w + 2 * PAD) * k); cv.height = Math.round((h + 2 * PAD) * k)
      cv.style.width = `${w + 2 * PAD}px`; cv.style.height = `${h + 2 * PAD}px`; gl.viewport(0, 0, cv.width, cv.height)
    }
    size(); const ro = new ResizeObserver(size); ro.observe(btn)
    // live values ease toward their targets: hover, press, speed, split (turn fraction), spread (px), rim width
    const cur = { x:0, y:0, hover: opts.hover ?? 0, press: opts.press ?? 0, speed: opts.speed ?? 1, split: opts.split ?? .014, spread: opts.spread ?? .5, rim: opts.rim ?? 1.5 }
    const tgt = { ...cur }
    let clock = opts.clock ?? 0
    const events = new AbortController()
    const listen = (type, fn) => btn.addEventListener(type, fn, {passive:true, signal:events.signal})
    if (opts.interactive !== false) {
      listen('pointermove', e => {
        if (CALM.matches) return
        const rect = btn.getBoundingClientRect()
        tgt.x = (e.clientX-rect.left)/rect.width-.5
        tgt.y = .5-(e.clientY-rect.top)/rect.height
      })
      listen('pointerenter', (e) => { if (e.pointerType === 'mouse') tgt.hover = 1 })
      listen('pointerleave', () => { tgt.hover = opts.hover ?? 0; tgt.press = opts.press ?? 0 })
      listen('pointerdown', () => { tgt.press = 1 })
      listen('pointerup', () => { tgt.press = opts.press ?? 0 })
    }
    const draw = () => {
      gl.uniform2f(U.uPointer, cur.x*w*k, cur.y*h*k)
      gl.uniform2f(U.uRes, cv.width, cv.height); gl.uniform2f(U.uHalf, (w * k) / 2, (h * k) / 2)
      gl.uniform1f(U.uR, (CORNER ? Math.min(CORNER, h / 2) : h / 2) * k)
      gl.uniform1f(U.uT, clock); gl.uniform1f(U.uHover, cur.hover); gl.uniform1f(U.uPress, cur.press)
      gl.uniform1f(U.uK, k); gl.uniform1f(U.uBw, cur.rim); gl.uniform1f(U.uVeil, opts.veil ?? .4); gl.uniform1f(U.uSplit, cur.split); gl.uniform1f(U.uSpread, cur.spread)
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    if (CALM.matches) { Object.assign(cur, tgt); clock = 2; draw() }
    const lp = loop(cv, (dt) => {
      if (CALM.matches) { Object.assign(cur, tgt); draw(); return }
      for (const key in tgt) cur[key] += (tgt[key] - cur[key]) * (1 - Math.pow(key === 'hover' ? .0001 : .000001, dt))
      clock += dt * cur.speed
      draw()
    })
    return { set(o) { Object.assign(tgt, o); if (CALM.matches) { Object.assign(cur, tgt); draw() } }, stop() { events.abort(); lp.stop(); ro.disconnect(); cv.remove() }, resize: size }
  }
})()
