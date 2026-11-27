/* Cosmic Detector – front end (plain JavaScript, no build step).
   It talks to the Python server through these calls:
     GET  /api/health, /api/info, /api/examples, /api/example/{id}, /api/check-notebook
     POST /api/predict/drawing, /api/predict/curve, /api/predict/example/{id}            */
(function () {
  "use strict";

  // If the page is hosted somewhere else than the server, set window.COSMIC_API = "https://your-space.hf.space"
  const API = (window.COSMIC_API || "").replace(/\/$/, "");
  const N = 1024;                      // drawing columns (same resolution as the model input)
  const LO = 0.8, HI = 1.2;            // brightness range of the drawing pad
  const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmt = (x, d = 1) => (x == null || !isFinite(x) ? "—" : Number(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));

  // ---------------------------------------------------------------- the four classes
  const CLS = {
    Planet: {
      color: "--planet", tag: "KEPLER", stamp: "TRANSIT DIP", short: "Short, flat-bottomed dips that repeat.",
      mechanism: "A planet passes in front of its star and blocks a tiny part of its light. The dip repeats once every orbit, and its depth tells us the planet's size: depth = (R_planet / R_star)².",
      facts: [["0.01–2%", "dip depth"], ["hours", "dip lasts"], ["Kepler", "source"]],
      why: "The CNN found short dips below normal brightness. Dips that are short, flat-bottomed and repeat are the signature of a planet crossing its star.",
      hint: "Planet answers rely on narrow dips, which view B (fast changes) shows best.",
      sub: "A planet is passing in front of its star.",
    },
    Lensing: {
      color: "--lens", tag: "OGLE", stamp: "PACZYŃSKI CURVE", short: "One smooth, symmetric hill.",
      mechanism: "A dark object (a star or even a black hole) passes in front of a distant star. Its gravity bends and magnifies the light, so the star brightens and fades in one smooth, symmetric hill. Heavier lenses make longer events: tE > 100 days makes a black-hole candidate.",
      facts: [["days–months", "event lasts"], ["> 100 d", "black-hole hint"], ["OGLE", "source"]],
      why: "The CNN found one smooth, symmetric brightening with no repeats. That is how a star looks when a hidden mass passes in front of it and bends its light.",
      hint: "Lensing answers rely on the slow, wide hill, which view A (the whole curve) shows best.",
      sub: "Gravity bent and magnified the light of a background star.",
    },
    Asteroid: {
      color: "--ast", tag: "ALCDEF", stamp: "ROTATION WAVE", short: "A steady up-and-down rhythm.",
      mechanism: "An asteroid is a potato-shaped rock that reflects sunlight. As it spins, we see its long side, then its short side, so the brightness goes up and down. Two bright moments per turn means the spin time is 2 × the light-curve period.",
      facts: [["2 bumps", "per rotation"], ["hours", "spin time"], ["ALCDEF", "source"]],
      why: "The CNN found a steady rhythm of brighter and dimmer moments. A spinning, uneven rock shows its long side, then its short side, again and again.",
      hint: "Asteroid answers rely on the repeating wave across the whole session.",
      sub: "A spinning, uneven rock is reflecting more light, then less.",
    },
    Other: {
      color: "--other", tag: "MIXED", stamp: "NO PATTERN", short: "Flat or messy: none of the three.",
      mechanism: "Most of the time a star's brightness stays nearly flat, apart from noise. In our data, Other means Kepler stars without planets and OGLE seasons far away from any lensing event.",
      facts: [["flat", "or messy"], ["no repeat", "no hill"], ["Kepler + OGLE", "source"]],
      why: "The CNN did not find a repeating dip, a single smooth hill or a steady rhythm, so the curve looks like an ordinary star or plain noise.",
      hint: "For Other, the highlight shows where the model looked hardest before deciding nothing was there.",
      sub: "No planet dip, lensing hill or rotation rhythm was found.",
    },
  };
  const ORDER = ["Planet", "Lensing", "Asteroid", "Other"];
  const LEARN_ORDER = ["Planet", "Lensing", "Asteroid", "Other"];

  // ---------------------------------------------------------------- example shapes (relative brightness, 1 = normal)
  // display=true makes the planet dips wider so they are visible in small icons
  function shape(name, n = N, display = false) {
    const a = new Array(n).fill(1);
    const s = n / 256;                             // the hills and waves are defined on a 256-step grid
    if (name === "Planet") {
      // real transits last hours: only ~0.4% of the curve. Sharp, narrow dips are what the model learned.
      const flat = (display ? 0.012 : 0.0018) * n, edge = (display ? 0.022 : 0.003) * n, depth = 0.04;
      for (const frac of [0.117, 0.367, 0.617, 0.867]) {
        const c = frac * n;
        for (let i = 0; i < n; i++) {
          const d = Math.abs(i - c);
          if (d <= flat) a[i] = 1 - depth; else if (d <= edge) a[i] = 1 - depth * (edge - d) / (edge - flat);
        }
      }
    } else if (name === "Lensing") {
      const t0 = 128 * s, tE = 26 * s, u0 = 0.35;
      for (let i = 0; i < n; i++) { const u = Math.hypot(u0, (i - t0) / tE); a[i] = 1 + 0.07 * ((u * u + 2) / (u * Math.sqrt(u * u + 4)) - 1); }
    } else if (name === "Asteroid") {
      // one observing session of a few hours: about one rotation = two bright-dim cycles, unequal bumps
      const P = n / 2.2;
      for (let i = 0; i < n; i++) a[i] = 1 + 0.08 * Math.sin(2 * Math.PI * i / P) + 0.025 * Math.sin(Math.PI * i / P + 0.6);
    } else {
      for (let i = 0; i < n; i++) a[i] = 1 + 0.002 * Math.sin(i * 0.9 / s) + 0.0015 * Math.cos(i * 2.3 / s);
    }
    return a.map((v) => Math.min(HI, Math.max(LO, v)));
  }
  const PRESET_DAYS = { Planet: 30, Lensing: 200, Asteroid: 0.25, Other: 30 };
  const dlabel = (d) => (d < 1 ? `${fmt(d * 24, d * 24 < 10 ? 1 : 0)} h` : `${fmt(d, d < 10 ? 1 : 0)} d`);

  function pathFrom(arr, w, h, lo, hi, pad = 2) {
    const lo2 = lo ?? Math.min(...arr), hi2 = hi ?? Math.max(...arr), r = hi2 - lo2 || 1;
    return arr.map((v, i) => `${i ? "L" : "M"}${(i / (arr.length - 1) * w).toFixed(1)} ${(pad + (1 - (v - lo2) / r) * (h - 2 * pad)).toFixed(1)}`).join(" ");
  }

  // ---------------------------------------------------------------- server calls
  async function api(path, opts = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 90000);
    try {
      const res = await fetch(API + path, {
        method: opts.body ? "POST" : "GET", signal: ctrl.signal,
        headers: opts.body ? { "Content-Type": "application/json" } : {},
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `The server answered with error ${res.status}.`);
      return data;
    } catch (e) {
      if (e.name === "AbortError") throw new Error("The server took too long to answer. It may be waking up: try again in a minute.");
      if (e instanceof TypeError) throw new Error("Can't reach the server. Check that it is running (see the README), then try again.");
      throw e;
    } finally { clearTimeout(timer); }
  }

  // ---------------------------------------------------------------- state
  const S = {
    duration: 30,
    values: new Array(N).fill(1),
    touched: new Set(),
    undo: [],
    source: "drawing",           // drawing | example | upload
    example: null,               // {id, label, t, flux, span_days, source, obj, level_known}
    upload: null,                // {times, values, kind, t, flux}
    guess: null,
    result: null,
    meta: null,
    online: false,
  };
  const noiseLevel = () => ($("#noiseToggle").checked ? 0.01 : 0.002);

  // ---------------------------------------------------------------- routing
  const SCREENS = ["home", "learn", "create", "guess", "result", "about"];
  function route() {
    let name = (location.hash || "#home").slice(1);
    if (!SCREENS.includes(name)) name = "home";
    $$(".screen").forEach((s) => { s.hidden = s.dataset.screen !== name; });
    $$("[data-nav]").forEach((a) => { if (a.dataset.nav === name) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    $("#crumb").textContent = { home: "HOME", learn: "FIELD GUIDE", create: "CONSOLE · CREATE", guess: "CONSOLE · GUESS", result: "ANALYSIS · RESULT", about: "MODEL CARD" }[name];
    window.scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
    if (name === "create") { sizePad(); }
    if (name === "guess") renderPreview();
    if (name === "result") renderResult();
    if (name === "learn") animateIn($("#guide"));
  }
  window.addEventListener("hashchange", route);

  function animateIn(root) {
    $$(".draw-in", root).forEach((el) => { el.classList.remove("draw-in"); void el.getBoundingClientRect(); el.classList.add("draw-in"); });
  }

  // ---------------------------------------------------------------- star fields (hero + archive)
  function starfield(canvas, count, drift) {
    const ctx = canvas.getContext("2d");
    let stars = [], w = 0, h = 0;
    function resize() {
      const r = canvas.getBoundingClientRect(), d = devicePixelRatio || 1;
      w = r.width; h = r.height; canvas.width = w * d; canvas.height = h * d; ctx.setTransform(d, 0, 0, d, 0, 0);
      stars = Array.from({ length: count }, () => ({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.4 + 0.3, p: Math.random() * 6.28, b: Math.random() < 0.12 }));
    }
    function frame(time) {
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        const tw = 0.55 + 0.45 * Math.sin(time / 900 + s.p);
        ctx.globalAlpha = REDUCED ? 0.8 : tw;
        ctx.fillStyle = s.b ? "#BFE0F5" : "#F3E9D7";
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r * (s.b ? 1.6 : 1), 0, 6.283); ctx.fill();
        if (!REDUCED && drift) { s.x -= drift; if (s.x < -2) s.x = w + 2; }
      }
      ctx.globalAlpha = 1;
      if (!REDUCED) requestAnimationFrame(frame);
    }
    resize(); addEventListener("resize", resize); requestAnimationFrame(frame);
  }

  // a planet crossing a star, with its light curve being drawn live underneath
  function heroTransit() {
    const cv = $("#heroCurve"), ctx = cv.getContext("2d");
    let w = 0, h = 0; const buf = [];
    function resize() { const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; w = r.width; h = r.height; cv.width = w * d; cv.height = h * d; ctx.setTransform(d, 0, 0, d, 0, 0); }
    resize(); addEventListener("resize", resize);
    const P = 5200;
    function frame(time) {
      ctx.clearRect(0, 0, w, h);
      const sceneH = h * 0.55, cx = w / 2, cy = sceneH / 2 + 4, R = Math.min(sceneH * 0.42, w * 0.18);
      // star glow
      const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.9);
      g.addColorStop(0, "rgba(255,236,200,.95)"); g.addColorStop(0.5, "rgba(215,164,100,.35)"); g.addColorStop(1, "rgba(215,164,100,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.9, 0, 6.283); ctx.fill();
      ctx.fillStyle = "#FBE7C2"; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.283); ctx.fill();
      // planet
      const ph = REDUCED ? 0.5 : (time % P) / P, px = cx - R * 2.4 + ph * R * 4.8, pr = R * 0.22, py = cy + R * 0.12;
      ctx.strokeStyle = "rgba(191,224,245,.35)"; ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.ellipse(cx, py, R * 2.4, R * 0.18, 0, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#24160F"; ctx.beginPath(); ctx.arc(px, py, pr, 0, 6.283); ctx.fill();
      ctx.strokeStyle = "#BFE0F5"; ctx.lineWidth = 1.5; ctx.stroke();
      // how much of the star the planet covers -> brightness
      const d = Math.abs(px - cx);
      const cover = d >= R + pr ? 0 : d <= R - pr ? 1 : (R + pr - d) / (2 * pr);
      const flux = 1 - 0.018 * cover;
      buf.push(flux); if (buf.length > 260) buf.shift();
      $("#scopeFlux").textContent = flux.toFixed(4) + " F";
      // plot
      const top = sceneH + 12, ph2 = h - top - 8;
      ctx.strokeStyle = "rgba(243,233,215,.12)"; ctx.lineWidth = 1;
      for (let k = 0; k <= 4; k++) { const y = top + k * ph2 / 4; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      ctx.strokeStyle = "#BFE0F5"; ctx.lineWidth = 2.4; ctx.beginPath();
      buf.forEach((f, i) => { const x = (i / 259) * w, y = top + (1 - (f - 0.978) / 0.026) * ph2; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
      ctx.fillStyle = "rgba(243,233,215,.6)"; ctx.font = "11px 'IBM Plex Mono', monospace";
      ctx.fillText("brightness", 6, top + 12); ctx.fillText("time →", w - 52, h - 12);
      if (!REDUCED) requestAnimationFrame(frame);
    }
    if (REDUCED) { for (let i = 0; i < 260; i++) frame(i * 20); } else requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- home + learn content
  function miniSvg(name, w, h, cls = "") {
    const arr = shape(name, 400, true), lo = Math.min(...arr), hi = Math.max(...arr);
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true" class="draw-in ${cls}">
      <path d="M0 ${h / 2} H${w}" stroke="${css("--line")}" stroke-dasharray="3 4" fill="none"/>
      <path class="trace" pathLength="1" style="--len:1" d="${pathFrom(arr, w, h, lo - (hi - lo) * 0.25, hi + (hi - lo) * 0.25)}" fill="none" stroke="var(${CLS[name].color})" stroke-width="2.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function buildHome() {
    $("#homeClasses").innerHTML = ORDER.map((n) => `
      <a class="class-card" href="#learn" style="--c:var(${CLS[n].color})">
        <span class="tag">${CLS[n].tag}</span>
        ${miniSvg(n, 120, 40)}
        <h3><i class="cdot ${n === "Planet" ? "planet" : n === "Lensing" ? "lens" : n === "Asteroid" ? "ast" : "other"}"></i>${n}</h3>
        <p>${CLS[n].short}</p>
      </a>`).join("");
    setTicker();
  }

  function setTicker() {
    const m = S.meta;
    const items = m ? [
      `${m.n_curves.toLocaleString()} REAL LIGHT CURVES`, `CNN ACCURACY ${fmt(m.results["6. 1D CNN"].Accuracy * 100)}%`,
      `MACRO F1 ${fmt(m.results["6. 1D CNN"]["Macro F1"], 3)}`, `PLANET ${m.curves_per_class.Planet}`, `LENSING ${m.curves_per_class.Lensing.toLocaleString()}`,
      `ASTEROID ${m.curves_per_class.Asteroid.toLocaleString()}`, `OTHER ${m.curves_per_class.Other.toLocaleString()}`, "1,024 TIME SLOTS × 2 VIEWS", "SPLIT BY OBJECT",
    ] : ["NASA KEPLER", "OGLE-IV MICROLENSING", "NASA ALCDEF", "1,024 TIME SLOTS × 2 VIEWS", "SPLIT BY OBJECT", "SETTINGS CHOSEN ON VALIDATION", "7 MODELS COMPARED"];
    const row = items.map((t) => `<span>✦ ${t}</span>`).join("");
    $("#ticker").innerHTML = row + row;     // twice, so the scrolling loops seamlessly
  }

  function buildLearn() {
    $("#guide").innerHTML = LEARN_ORDER.map((n) => {
      const c = CLS[n];
      return `<article class="field" style="--c:var(${c.color})" data-cls="${n}">
        <div class="field-head"><div><span class="mono-label">CLASS · ${c.tag}</span><h2>${n}</h2></div><span class="stamp">${c.stamp}</span></div>
        <div class="field-plot">${miniSvg(n, 400, 140)}</div>
        <div class="field-body">
          <span class="mono-label">PHYSICAL MECHANISM</span>
          <p>${c.mechanism}</p>
          <div class="field-facts">${c.facts.map(([b, s]) => `<div class="fact"><b>${b}</b><span>${s}</span></div>`).join("")}</div>
          <div class="field-actions">
            <button class="btn btn-dark" type="button" data-try="${n}">✎ Try drawing this</button>
            <button class="btn btn-sand" type="button" data-real="${n}">✦ Show a real one</button>
          </div>
          <p class="real-note" data-note="${n}"></p>
        </div></article>`;
    }).join("");
    $$("[data-try]").forEach((b) => b.addEventListener("click", () => { loadPreset(b.dataset.try); location.hash = "#create"; }));
    $$("[data-real]").forEach((b) => b.addEventListener("click", () => showRealInGuide(b.dataset.real, b)));
  }

  async function showRealInGuide(cls, btn) {
    const note = $(`[data-note="${cls}"]`);
    btn.disabled = true; note.textContent = "Loading a real curve…";
    try {
      const list = await api(`/api/examples?cls=${cls}`);
      const pick = list[Math.floor(Math.random() * list.length)];
      const ex = await api(`/api/example/${pick.id}`);
      const plot = $(`[data-cls="${cls}"] .field-plot`);
      plot.innerHTML = dotsSvg(ex.t, ex.flux, 400, 140, `var(${CLS[cls].color})`);
      note.textContent = `Real ${ex.source} curve · ${ex.obj} · ${fmt(ex.span_days, 1)} days · ${ex.t.length} points shown`;
    } catch (e) { note.textContent = e.message; }
    btn.disabled = false;
  }

  function dotsSvg(t, f, w, h, color) {
    const tmin = Math.min(...t), tmax = Math.max(...t), lo = quantile(f, 0.005), hi = quantile(f, 0.995), r = hi - lo || 1;
    const dots = t.map((x, i) => `<circle cx="${((x - tmin) / (tmax - tmin || 1) * w).toFixed(1)}" cy="${(6 + (1 - (clamp(f[i], lo, hi) - lo) / r) * (h - 12)).toFixed(1)}" r="1.4"/>`).join("");
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><g fill="${color}" opacity=".85">${dots}</g></svg>`;
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  function quantile(arr, q) { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; }

  // ---------------------------------------------------------------- the drawing pad
  const pad = $("#padCanvas"), pctx = pad.getContext("2d");
  let drawing = false, last = null;

  function sizePad() {
    const r = pad.getBoundingClientRect(); if (!r.width) return;
    const d = devicePixelRatio || 1; pad.width = r.width * d; pad.height = r.height * d; pctx.setTransform(d, 0, 0, d, 0, 0);
    drawPad();
  }
  addEventListener("resize", sizePad);

  function drawPad() {
    const w = pad.clientWidth, h = pad.clientHeight; if (!w) return;
    pctx.clearRect(0, 0, w, h);
    pctx.strokeStyle = "#EADBC2"; pctx.lineWidth = 1;
    for (let k = 1; k < 8; k++) { pctx.beginPath(); pctx.moveTo(k * w / 8, 0); pctx.lineTo(k * w / 8, h); pctx.stroke(); }
    for (let k = 1; k < 4; k++) { pctx.beginPath(); pctx.moveTo(0, k * h / 4); pctx.lineTo(w, k * h / 4); pctx.stroke(); }
    pctx.font = "600 11px 'IBM Plex Mono', monospace";
    const label = (txt, x, y, fill = "#5B3926", bg = "#FBF6EC") => { const tw = pctx.measureText(txt).width + 10; pctx.fillStyle = bg; pctx.strokeStyle = "#D5C0A0"; pctx.beginPath(); pctx.roundRect ? pctx.roundRect(x, y - 13, tw, 19, 5) : pctx.rect(x, y - 13, tw, 19); pctx.fill(); pctx.stroke(); pctx.fillStyle = fill; pctx.fillText(txt, x + 5, y + 1); };

    if (S.source === "drawing") {
      const yOf = (f) => (HI - f) / (HI - LO) * h;
      pctx.setLineDash([6, 6]); pctx.strokeStyle = "#2D74A8"; pctx.beginPath(); pctx.moveTo(0, yOf(1)); pctx.lineTo(w, yOf(1)); pctx.stroke(); pctx.setLineDash([]);
      // the curve
      pctx.lineJoin = "round"; pctx.strokeStyle = "#24160F"; pctx.lineWidth = 2.8; pctx.beginPath();
      S.values.forEach((f, i) => { const x = i / (N - 1) * w, y = yOf(f); i ? pctx.lineTo(x, y) : pctx.moveTo(x, y); }); pctx.stroke();
      if ($("#noiseToggle").checked) {              // preview of what the telescope would see
        const rnd = mulberry(7); pctx.fillStyle = "rgba(45,116,168,.55)";
        for (let i = 0; i < 700; i++) { const x = i / 699 * w, base = S.values[Math.round(i / 699 * (N - 1))]; const y = yOf(base + gauss(rnd) * 0.01); pctx.beginPath(); pctx.arc(x, y, 1.3, 0, 6.283); pctx.fill(); }
      }
      label("1.20", 8, 18); label("1.00", 8, yOf(1) + 4, "#1D547D", "#BFE0F5"); label("0.80", 8, h - 10);
      label("BASELINE (1.00)", w - 128, yOf(1) - 10);
      label("0", 60, h - 10); label(dlabel(S.duration / 2), w / 2 - 14, h - 10); label(dlabel(S.duration), w - 56, h - 10);
    } else {
      const src = S.source === "example" ? S.example : S.upload;
      const tmax = Math.max(...src.t), lo = quantile(src.flux, 0.005), hi = quantile(src.flux, 0.995), r = hi - lo || 1;
      pctx.fillStyle = "#2D74A8";
      src.t.forEach((x, i) => { const px = x / (tmax || 1) * w, py = 14 + (1 - (clamp(src.flux[i], lo, hi) - lo) / r) * (h - 28); pctx.globalAlpha = 0.75; pctx.beginPath(); pctx.arc(px, py, 1.6, 0, 6.283); pctx.fill(); });
      pctx.globalAlpha = 1;
      label(S.source === "example" ? `REAL ${src.source} CURVE · ${src.obj}` : "UPLOADED CURVE", 8, 18);
      label(`0 d`, 8, h - 10); label(`${fmt(tmax, 1)} d`, w - 70, h - 10);
    }
    $("#padHint").style.opacity = S.source === "drawing" && S.touched.size === 0 ? 1 : 0;
    updateStatus();
  }

  function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function gauss(r) { return Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(6.283 * r()); }

  function updateStatus() {
    let pct, msg;
    if (S.source === "drawing") {
      pct = Math.round(S.touched.size / N * 100);
      msg = pct >= 50 ? "Ready. Continue to guess when you like." : "Draw across at least half the box";
      $("#padSource").textContent = "DRAWING";
    } else {
      pct = 100;
      msg = S.source === "example" ? `Real ${S.example.source} curve loaded (${S.example.obj}). Its true class stays hidden until the result.` : `Your file is loaded (${S.upload.times.length} points).`;
      $("#padSource").textContent = S.source === "example" ? "REAL DATA" : "UPLOAD";
    }
    $("#coverText").textContent = pct + "%";
    $("#inputStatus").textContent = msg;
    $("#padTime").textContent = `time (${dlabel(S.source === "drawing" ? S.duration : Math.max(...(S.source === "example" ? S.example : S.upload).t))}) →`;
  }
  const ready = () => S.source !== "drawing" || S.touched.size / N >= 0.5;

  function at(e) {
    const r = pad.getBoundingClientRect();
    const i = Math.round(clamp((e.clientX - r.left) / r.width, 0, 1) * (N - 1));
    const f = HI - clamp((e.clientY - r.top) / r.height, 0, 1) * (HI - LO);
    return [i, f];
  }
  function paint(e) {
    const [i, f] = at(e);
    if (last) { const [i0, f0] = last; const a = Math.min(i0, i), b = Math.max(i0, i); for (let k = a; k <= b; k++) { S.values[k] = b === a ? f : f0 + (f - f0) * (k - i0) / (i - i0); S.touched.add(k); } }
    else { S.values[i] = f; S.touched.add(i); }
    last = [i, f]; drawPad();
  }
  pad.addEventListener("pointerdown", (e) => {
    if (S.source !== "drawing") { S.source = "drawing"; S.values = new Array(N).fill(1); S.touched = new Set(); }
    S.undo.push({ values: [...S.values], touched: new Set(S.touched) }); if (S.undo.length > 30) S.undo.shift();
    drawing = true; last = null; pad.setPointerCapture(e.pointerId); paint(e); S.result = null;
  });
  pad.addEventListener("pointermove", (e) => { if (drawing) paint(e); });
  ["pointerup", "pointercancel"].forEach((t) => pad.addEventListener(t, () => { drawing = false; last = null; }));

  function setDuration(d) {
    S.duration = d;
    $$("#durSeg button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.dur === d)));
    drawPad();
  }
  $$("#durSeg button").forEach((b) => b.addEventListener("click", () => { setDuration(+b.dataset.dur); S.result = null; }));

  function loadPreset(name) {
    S.undo.push({ values: [...S.values], touched: new Set(S.touched) });
    S.source = "drawing"; S.values = shape(name); S.touched = new Set(Array.from({ length: N }, (_, i) => i));
    setDuration(PRESET_DAYS[name]); S.result = null;
  }
  $$("[data-preset]").forEach((b) => b.addEventListener("click", () => loadPreset(b.dataset.preset)));
  $("#undo").addEventListener("click", () => { const u = S.undo.pop(); if (u) { S.source = "drawing"; S.values = u.values; S.touched = u.touched; drawPad(); } });
  $("#clear").addEventListener("click", () => { S.undo.push({ values: [...S.values], touched: new Set(S.touched) }); S.source = "drawing"; S.values = new Array(N).fill(1); S.touched = new Set(); S.result = null; drawPad(); });
  $("#noiseToggle").addEventListener("change", () => { drawPad(); S.result = null; });

  async function loadRealExample(cls) {
    const list = await api(cls ? `/api/examples?cls=${cls}` : "/api/examples");
    if (!list.length) throw new Error("No real examples are available on the server.");
    const pick = list[Math.floor(Math.random() * list.length)];
    const ex = await api(`/api/example/${pick.id}`);
    S.source = "example"; S.example = ex; S.result = null; drawPad();
    return ex;
  }
  async function realThenGuess(btn) {
    const txt = btn.innerHTML; btn.disabled = true; btn.textContent = "Loading a real curve…";
    try { await loadRealExample(); location.hash = "#guess"; }
    catch (e) { alertBox(e.message); }
    btn.disabled = false; btn.innerHTML = txt;
  }
  $("#realCurve").addEventListener("click", async (e) => {
    const b = e.currentTarget, txt = b.innerHTML; b.disabled = true; b.textContent = "Loading…";
    try { await loadRealExample(); } catch (err) { $("#inputStatus").textContent = err.message; }
    b.disabled = false; b.innerHTML = txt;
  });
  $("#heroReal").addEventListener("click", (e) => realThenGuess(e.currentTarget));
  $("#resultReal").addEventListener("click", (e) => realThenGuess(e.currentTarget));
  function alertBox(msg) { const el = $("#predictError"); el.textContent = msg; el.hidden = false; location.hash = "#guess"; }

  // CSV upload
  $("#csvFile").addEventListener("change", (e) => {
    const file = e.target.files[0]; const err = $("#csvError"); err.hidden = true;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const rows = String(reader.result).split(/\r?\n/).map((l) => l.trim().split(/[\s,;]+/).map(Number)).filter((r) => r.length >= 2 && isFinite(r[0]) && isFinite(r[1]));
      if (rows.length < 40) { err.textContent = `Found only ${rows.length} usable rows. The file needs at least 40 rows of: time, brightness.`; err.hidden = false; return; }
      rows.sort((a, b) => a[0] - b[0]);
      const kind = $('input[name="unit"]:checked').value;
      const times = rows.map((r) => r[0]), values = rows.map((r) => r[1]);
      const med = quantile(values, 0.5);
      const flux = kind === "mag" ? values.map((m) => Math.pow(10, -0.4 * (m - med))) : (med > 0 ? values.map((v) => v / med) : values.map((v) => v - med));
      S.upload = { times, values, kind, t: times.map((x) => x - times[0]), flux };
      S.source = "upload"; S.result = null; drawPad();
    };
    reader.readAsText(file);
    e.target.value = "";
  });

  $("#toGuess").addEventListener("click", (e) => {
    if (!ready()) { e.preventDefault(); const sc = $(".status-card"); sc.animate([{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(8px)" }, { transform: "translateX(0)" }], { duration: 300 }); }
  });

  // ---------------------------------------------------------------- guess
  function buildGuess() {
    $("#guessList").innerHTML = ORDER.map((n) => `
      <button type="button" class="guess" role="radio" aria-checked="false" data-g="${n}" style="--c:var(${CLS[n].color})">
        <span class="orb" aria-hidden="true"></span><span><b>${n}</b><small>${CLS[n].short}</small></span><span class="radio" aria-hidden="true"></span></button>`).join("");
    $$(".guess").forEach((b) => b.addEventListener("click", () => {
      S.guess = b.dataset.g; $$(".guess").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    }));
  }

  function currentDisplay() {
    if (S.source === "drawing") {
      const rnd = mulberry(3), noisy = $("#noiseToggle").checked;
      const f = S.values.map((v) => (noisy ? v + gauss(rnd) * 0.01 : v));
      return { t: S.values.map((_, i) => i / (N - 1) * S.duration), f, span: S.duration, label: "YOUR DRAWING" };
    }
    const src = S.source === "example" ? S.example : S.upload;
    return { t: src.t, f: src.flux, span: Math.max(...src.t), label: S.source === "example" ? `REAL ${src.source} CURVE` : "YOUR FILE" };
  }

  function renderPreview() {
    if (!ready()) {
      $("#previewSvg").innerHTML = ""; $("#previewLabel").textContent = "NO CURVE YET";
      $("#predictError").textContent = "There is no curve yet. Go to Create and draw across at least half the box, or load an example."; $("#predictError").hidden = false;
      return;
    }
    $("#predictError").hidden = true;
    const d = currentDisplay();
    $("#previewLabel").textContent = d.label; $("#previewSpan").textContent = dlabel(d.span).toUpperCase();
    $("#previewSvg").innerHTML = S.source === "drawing" && !$("#noiseToggle").checked
      ? `<path d="${pathFrom(d.f, 600, 160, Math.min(...d.f) - 0.01, Math.max(...d.f) + 0.01)}" fill="none" stroke="#24160F" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`
      : dotsSvg(d.t, d.f, 600, 160, "#2D74A8").replace(/^<svg[^>]*>|<\/svg>$/g, "");
  }

  const STEPS = ["Binning into 1,024 time slots", "Making view A and view B", "Dividing by the noise level", "Running the 1D CNN", "Asking 6 other models for a second opinion", "Finding the deciding region", "Measuring the physics"];
  async function predict() {
    if (!ready()) { renderPreview(); return; }
    const btn = $("#predictBtn"); btn.disabled = true; $("#predictError").hidden = true;
    $("#thinking").hidden = false; $(".preview-wrap").classList.add("scanning");
    let k = 0; const tick = setInterval(() => { $("#thinkStep").textContent = STEPS[++k % STEPS.length]; }, 900);
    try {
      let res;
      if (S.source === "drawing") res = await api("/api/predict/drawing", { body: { values: S.values, duration_days: S.duration, noise_level: noiseLevel() } });
      else if (S.source === "example") res = await api(`/api/predict/example/${S.example.id}`, { body: {} });
      else res = await api("/api/predict/curve", { body: { times: S.upload.times, values: S.upload.values, kind: S.upload.kind } });
      S.result = res; location.hash = "#result";
    } catch (e) {
      const el = $("#predictError"); el.textContent = e.message; el.hidden = false;
    } finally {
      clearInterval(tick); btn.disabled = false; $("#thinking").hidden = true; $(".preview-wrap").classList.remove("scanning");
    }
  }
  $("#predictBtn").addEventListener("click", predict);
  $("#skipGuess").addEventListener("click", () => { S.guess = null; $$(".guess").forEach((x) => x.setAttribute("aria-checked", "false")); predict(); });

  // ---------------------------------------------------------------- result
  let resultView = "curve";
  function renderResult() {
    const r = S.result;
    $("#resultEmpty").hidden = !!r; $("#resultBody").hidden = !r;
    if (!r) return;
    const c = CLS[r.label], col = `var(${c.color})`;
    $("#verdictCard").style.setProperty("--c", col);
    const so = r.second_opinion;
    $("#consensus").className = "consensus" + (so.unclear ? " unclear" : "");
    $("#consensus").innerHTML = so.unclear
      ? `<span class="stamp">⚠ UNCLEAR</span><b>Only ${so.agree} of ${so.total} other models agree.</b><span class="small">Treat this answer with care: the curve is ambiguous.</span>`
      : `<span class="stamp">✓ CONSENSUS</span><b>${so.agree} of ${so.total} other models agree with the CNN.</b>`;

    $("#verdictLabel").textContent = r.label;
    $("#verdictSub").textContent = c.sub;
    countUp($("#confStamp"), r.confidence * 100, (v) => `${v.toFixed(1)}% CONFIDENCE`);
    $("#probList").innerHTML = ORDER.map((n) => `<div class="prob" style="--c:var(${CLS[n].color})"><span>${n}</span><span class="track"><span class="fill" data-w="${(r.probs[n] * 100).toFixed(1)}"></span></span><span class="pct">${(r.probs[n] * 100).toFixed(1)}%</span></div>`).join("");
    requestAnimationFrame(() => requestAnimationFrame(() => $$(".prob .fill").forEach((f) => { f.style.width = f.dataset.w + "%"; })));

    const pills = [];
    if (S.guess) pills.push(`<span class="pill ${S.guess === r.label ? "good" : "bad"}">Your guess: ${S.guess} ${S.guess === r.label ? "✓ match" : "✗ different"}</span>`);
    if (r.true_label) pills.push(`<span class="pill ${r.true_label === r.label ? "good" : "bad"}">Survey label: ${r.true_label} ${r.true_label === r.label ? "✓ correct" : "✗ the CNN got this one wrong"}</span>`);
    if (r.input === "drawing") pills.push(`<span class="pill">Drawing · ${fmt(r.noise_added * 100, 1)}% noise added</span>`);
    if (r.input === "real example") pills.push(`<span class="pill">Real ${r.source} curve · ${r.obj}</span>`);
    $("#compare").innerHTML = pills.join("");

    drawResultChart();
    const [a, b] = r.region_days;
    $("#regionText").textContent = `Deciding region: ${dlabel(a)} to ${dlabel(b)} from the start. The blue band is where small changes would move the CNN's answer the most (saliency, notebook Step 23). ${c.hint}`;
    $("#rationale").textContent = c.why;
    renderPhysics(r);

    $("#agreeChip").textContent = `${so.agree} OF ${so.total} AGREE`;
    $("#ensembleGrid").innerHTML = Object.entries(so.models).map(([m, lbl]) => `<div class="emodel" style="--c:var(${CLS[lbl].color})"><b>${m}</b><span class="lbl">${lbl}${lbl === r.label ? " ✓" : ""}</span></div>`).join("");
  }

  function countUp(el, target, render) {
    if (REDUCED) { el.textContent = render(target); return; }
    const t0 = performance.now();
    (function step(now) { const p = Math.min(1, (now - t0) / 900), e = 1 - Math.pow(1 - p, 3); el.textContent = render(target * e); if (p < 1) requestAnimationFrame(step); })(t0);
  }

  $$(".tabs button").forEach((b) => b.addEventListener("click", () => {
    resultView = b.dataset.view; $$(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b))); drawResultChart();
  }));

  function drawResultChart() {
    const r = S.result; if (!r) return;
    const W = 640, H = 260, svg = $("#resultSvg"), col = `var(${CLS[r.label].color})`;
    const span = r.span_days || 1, [a, b] = r.region_days;
    const xa = a / span * W, xb = b / span * W;
    let body = "";
    // saliency area along the bottom
    const sal = r.saliency, salPath = sal.map((v, i) => `${i ? "L" : "M"}${(i / (sal.length - 1) * W).toFixed(1)} ${(H - v * 54).toFixed(1)}`).join(" ") + ` L${W} ${H} L0 ${H} Z`;
    body += `<path d="${salPath}" fill="rgba(134,194,234,.35)" stroke="#86C2EA" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    body += `<rect class="band" x="${xa.toFixed(1)}" y="0" width="${Math.max(4, xb - xa).toFixed(1)}" height="${H}" fill="rgba(134,194,234,.38)" stroke="#2D74A8" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"><animate attributeName="opacity" from="0" to="1" dur=".8s" fill="freeze"/></rect>`;
    for (let k = 1; k < 4; k++) body += `<line x1="0" x2="${W}" y1="${k * H / 4}" y2="${k * H / 4}" stroke="#EADBC2" vector-effect="non-scaling-stroke"/>`;
    if (resultView === "curve") {
      const t = r.curve.t, f = r.curve.flux, lo = quantile(f, 0.005), hi = quantile(f, 0.995), pad = (hi - lo) * 0.12 || 0.01;
      const y = (v) => 10 + (1 - (clamp(v, lo - pad, hi + pad) - (lo - pad)) / (hi - lo + 2 * pad)) * (H - 80);
      if (r.input === "drawing") {             // a drawing reads best as a line
        const line = t.map((x, i) => `${i ? "L" : "M"}${(x / span * W).toFixed(1)} ${y(f[i]).toFixed(1)}`).join(" ");
        body += `<path d="${line}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`;
      } else {
        const pts = t.map((x, i) => `<circle cx="${(x / span * W).toFixed(1)}" cy="${y(f[i]).toFixed(1)}" r="1.6"/>`).join("");
        body += `<g fill="${col}" opacity=".9">${pts}</g>`;
      }
    } else {
      const v = r.views[resultView], lo = Math.min(...v), hi = Math.max(...v), rr = hi - lo || 1;
      const p = v.map((x, i) => `${i ? "L" : "M"}${(i / (v.length - 1) * W).toFixed(1)} ${(10 + (1 - (x - lo) / rr) * (H - 80)).toFixed(1)}`).join(" ");
      body += `<path d="${p}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke" pathLength="1" style="stroke-dasharray:1;stroke-dashoffset:1;animation:draw 1.2s forwards"/>`;
    }
    svg.innerHTML = body;
    let axes = $("#resultAxes");
    if (!axes) { axes = document.createElement("div"); axes.id = "resultAxes"; axes.className = "pad-axes"; $(".chart-wrap").after(axes); }
    const yName = resultView === "curve" ? (r.level_known ? "brightness (1 = normal)" : "brightness change (noise units)") : resultView === "A" ? "view A (in noise units)" : "view B (in noise units)";
    axes.innerHTML = `<span>↕ ${yName} · blue area = saliency</span><span>0 → ${dlabel(span)}</span>`;
  }

  function renderPhysics(r) {
    const p = r.physics || {}, boxes = [];
    const box = (label, value, small, hot) => boxes.push(`<div class="pbox${hot ? " hot" : ""}"><span>${label}</span><b>${value}</b><small>${small || ""}</small></div>`);
    let chip = r.label.toUpperCase();
    if (r.label === "Planet") {
      if (p.depth_percent != null) box("Dip depth", `${fmt(p.depth_percent, 2)}%`, "how much light is blocked");
      if (p.earth_radii != null) box("Planet size (Earth = 1)", `≈ ${fmt(p.earth_radii, 1)}`, `${fmt(p.radius_ratio * 100, 1)}% of the star's width, for a Sun-like star`);
      if (p.period_days != null) box("Orbit period", `${fmt(p.period_days, 2)} d`, "spacing of the dips (BLS search)", true);
      chip = "TRANSIT";
    } else if (r.label === "Lensing") {
      if (p.tE_days != null) {
        box("Crossing time tE", `${fmt(p.tE_days, 1)} d`, p.black_hole_candidate ? "over 100 days: a heavy lens" : "100 days or less: most likely a star", p.black_hole_candidate);
        box("Peak brightening", `× ${fmt(p.peak_magnification, 2)}`, "magnification at the top of the hill");
        box("Closest approach u₀", fmt(p.u0, 2), "smaller = the lens passed closer");
        chip = p.black_hole_candidate ? "BLACK-HOLE CANDIDATE" : "ORDINARY LENS";
      }
      if (r.tE_published != null) box("OGLE published tE", `${fmt(r.tE_published, 1)} d`, "the survey team's own value, for comparison");
    } else if (r.label === "Asteroid") {
      if (p.rotation_hours != null) box("Rotation period", `${fmt(p.rotation_hours, 2)} h`, "one full spin", true);
      if (p.lightcurve_period_hours != null) box("Light-curve period", `${fmt(p.lightcurve_period_hours, 2)} h`, "one bright-dim cycle (Lomb–Scargle)");
      if (p.amplitude_percent != null) box("Brightness swing", `${fmt(p.amplitude_percent, 1)}%`, "a longer, thinner rock swings more");
      chip = "ROTATION";
    } else chip = "NO MEASUREMENT";
    $("#physicsGrid").innerHTML = boxes.join("") || `<div class="pbox"><span>Measurement</span><b>—</b><small>No physics number for this class.</small></div>`;
    $("#physicsChip").textContent = chip;
    $("#physicsFormula").textContent = p.formula || "";
    $("#physicsFormula").hidden = !p.formula;
    $("#physicsNote").textContent = (p.note ? p.note + " " : "") + (r.input === "drawing" ? "Numbers from a drawing are rough: they depend on how you drew it." : "");
  }

  // ---------------------------------------------------------------- about (all numbers from meta.json)
  function buildAbout() {
    const m = S.meta;
    if (!m) { $("#aboutStats").innerHTML = `<div class="astat"><b>—</b><span>results load when the server is online</span></div>`; return; }
    const cnn = m.results["6. 1D CNN"];
    $("#heroAcc").textContent = `CNN ACCURACY ${fmt(cnn.Accuracy * 100)}% · MACRO F1 ${fmt(cnn["Macro F1"], 3)}`;
    $("#archiveNum").textContent = m.n_curves.toLocaleString();
    $("#aboutSettings").textContent = `${m.settings.filters} filters · filter width ${m.settings.kernel} · chosen on validation data`;
    $("#aboutStats").innerHTML = [
      [`${fmt(cnn.Accuracy * 100)}%`, "test accuracy"], [fmt(cnn["Macro F1"], 3), "test macro F1"],
      [`${fmt(m.cnn_seeds_macro_f1.mean, 3)} ± ${fmt(m.cnn_seeds_macro_f1.std, 3)}`, "macro F1 over 3 seeds"], [m.n_curves.toLocaleString(), "real light curves"],
    ].map(([b, s]) => `<div class="astat"><b>${b}</b><span>${s}</span></div>`).join("");
    $("#testSize").textContent = `TEST SET · ${m.split_sizes.test.toLocaleString()} CURVES`;
    const names = Object.keys(m.results);
    const best = names.filter((n) => !n.startsWith("0.")).reduce((a, b) => (m.results[b]["Macro F1"] > m.results[a]["Macro F1"] ? b : a));
    const cols = ["Accuracy", "Macro F1", "Recall Planet", "Recall Lensing", "Recall Asteroid", "Recall Other"];
    $("#resultsTable").innerHTML = `<thead><tr><th>Model</th>${cols.map((c) => `<th>${c.replace("Recall ", "Rec. ")}</th>`).join("")}</tr></thead><tbody>` +
      names.map((n) => `<tr class="${n === best ? "best" : ""}"><td>${n.replace(/^\d\.\s*/, "")}${n === best ? " ★" : ""}</td>${cols.map((c) => `<td>${c === "Macro F1" ? `<span class="bar" style="width:${(m.results[n][c] * 40).toFixed(0)}px"></span>` : ""}${fmt(m.results[n][c], 3)}</td>`).join("")}</tr>`).join("") + "</tbody>";

    const sig = m.mcnemar.filter((x) => x["significant (p < 0.05)?"] === "YES").map((x) => x["CNN vs"].replace(/^\d\.\s*/, ""));
    const notSig = m.mcnemar.filter((x) => x["significant (p < 0.05)?"] !== "YES").map((x) => x["CNN vs"].replace(/^\d\.\s*/, ""));
    const og = m.shortcut_ogle;
    $("#checks").innerHTML = [
      ["Repeated with 3 random seeds", `Macro F1 ${fmt(m.cnn_seeds_macro_f1.mean, 3)} ± ${fmt(m.cnn_seeds_macro_f1.std, 3)}: the result is not one lucky run.`, "STABLE"],
      ["McNemar test (p < 0.05)", `Significantly better than: ${sig.join(", ") || "none"}.${notSig.length ? ` Not significantly different from: ${notSig.join(", ")} (with only ${m.test_planets} test planets, one planet changes a lot).` : ""}`, `${sig.length}/${m.mcnemar.length}`],
      ["Shortcut test inside one telescope", `Inside OGLE alone it finds ${og.found} of ${og.total} lensing events with ${og["false alarms"]} false alarms out of ${og.negatives} normal seasons: it learned the hill, not the telescope.`, "OGLE"],
      ["Physics replication", `Our Paczyński fits agree with OGLE's published tE within 25% for ${fmt(m.tE_within_25pct * 100, 0)}% of test events.`, `${fmt(m.tE_within_25pct * 100, 0)}%`],
    ].map(([b, s, badge]) => `<li><div><b>${b}</b><span class="small">${s}</span></div><span class="badge">${badge}</span></li>`).join("");
    $("#limits").innerHTML = [
      `Only ${m.curves_per_class.Planet} planet stars exist in the Kepler data, and ${m.test_planets} are in the test set, so the planet scores are uncertain.`,
      "Drawings are not telescope data. The app adds a little noise so they look more realistic, but drawn-curve accuracy can be lower than on real data.",
      "Each class comes mostly from one telescope. The shortcut test checks this inside OGLE, not across all surveys.",
      "Physics numbers from drawings are rough, and the planet size assumes a Sun-like star.",
    ].map((t) => `<li>${t}</li>`).join("");
    const v = m.versions;
    $("#versions").textContent = `Trained in Colab with Python ${v.python} · TensorFlow ${v.tensorflow} · Keras ${v.keras} · scikit-learn ${v["scikit-learn"]}`;
    setTicker();
  }

  $("#checkBtn").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; $("#checkOut").textContent = "Running every model on the exported test curves…";
    try {
      const r = await api("/api/check-notebook", { timeout: 180000 });
      $("#checkOut").textContent = `${r.passed ? "✓ PASSED" : "✗ NOT PASSED"} · ${r.same_answer} of ${r.answers_compared} answers identical (${r.curves} curves × 7 models) · largest probability difference ${r.largest_probability_difference.toExponential(1)}`;
    } catch (err) { $("#checkOut").textContent = err.message; }
    b.disabled = false;
  });

  // ---------------------------------------------------------------- server status
  async function connect(attempt = 0) {
    const pill = $("#statusPill"), text = $("#statusText");
    try {
      const h = await api("/api/health", { timeout: 60000 });
      if (h.ok) {
        pill.className = "status-pill ok"; text.textContent = "Online"; pill.title = `Models loaded: ${h.models.join(", ")}`; S.online = true;
        try { S.meta = await api("/api/info"); buildAbout(); } catch (e) { /* About shows placeholders */ }
      } else { pill.className = "status-pill bad"; text.textContent = "No models"; pill.title = h.error || "The trained models are missing."; }
    } catch (e) {
      pill.className = "status-pill"; text.textContent = attempt < 12 ? "Waking up" : "Offline"; pill.title = e.message;
      if (attempt < 12) setTimeout(() => connect(attempt + 1), 5000);
    }
  }
  $("#statusPill").addEventListener("click", () => connect());

  // ---------------------------------------------------------------- start
  buildHome(); buildLearn(); buildGuess(); buildAbout();
  starfield($("#heroSky"), 140, 0.05); starfield($("#archiveSky"), 90, 0.02); heroTransit();
  route(); connect();
})();
