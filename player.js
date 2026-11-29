(() => {
  "use strict";

  const SCENE = window.SWF_SCENE;
  if (!SCENE) {
    throw new Error("window.SWF_SCENE not found. Make sure data/scene.js loaded.");
  }

  const META = SCENE.meta;
  const STAGE_W = META.width;
  const STAGE_H = META.height;
  const TWIPS_W = STAGE_W * 20;
  const TWIPS_H = STAGE_H * 20;
  // Exact 16:9 inner active picture (y = 45..315 px => 900..6300 twips, excluding black bars & subtitles)
  const CROP_Y_TWIPS = 900;
  const CROP_H_TWIPS = 5400;

  const FPS = META.fps;
  const FRAME_COUNT = META.frameCount;
  const AUDIO_START_FRAME_0 = (META.audio.startFrame || 4) - 1; // 0-based index 3 (Frame 4)
  const AUDIO_LATENCY_SEC = (META.audio.latencySeek || 0) / (META.audio.sampleRate || 44100);

  // Progress bar spans Frame 4 (idx 3) to Frame 3563 (idx 3562, right before Credit frame 3564)
  const SCRUB_START = 3;
  const SCRUB_END = 3562;
  const SCRUB_SPAN = SCRUB_END - SCRUB_START;

  const ID_MATRIX = [1, 0, 0, 1, 0, 0];
  const ID_CXFORM = [256, 256, 256, 256, 0, 0, 0, 0];
  const TWO_PI = Math.PI * 2;

  // Material Icons SVG path definitions
  const MI = {
    play: "M8 5v14l11-7z",
    pause: "M6 19h4V5H6v14zm8-14v14h4V5h-4z",
    volUp: "M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z",
    volDown: "M18.5 12c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z",
    volOff: "M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z",
    fsEnter: "M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z",
    fsExit: "M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z",
    crop169: "M19 6H5c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 10H5V8h14v8z",
  };

  function setIcon(svgEl, pathD) {
    const p = svgEl.firstElementChild;
    if (p) p.setAttribute("d", pathD);
  }

  // --- DOM ---
  const playerEl = document.getElementById("player");
  const stageContainer = document.getElementById("stageContainer");
  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d");
  const bgm = document.getElementById("bgm");

  const ytChrome = document.getElementById("ytChrome");
  const progressWrap = document.getElementById("progressWrap");
  const progressPlayed = document.getElementById("progressPlayed");
  const progressHover = document.getElementById("progressHover");
  const progressThumb = document.getElementById("progressThumb");
  const progressTooltip = document.getElementById("progressTooltip");

  const playBtn = document.getElementById("playBtn");
  const playIcon = document.getElementById("playIcon");
  const replayBtn = document.getElementById("replayBtn");
  const muteBtn = document.getElementById("muteBtn");
  const volIcon = document.getElementById("volIcon");
  const volSlider = document.getElementById("volSlider");
  const curTimeEl = document.getElementById("curTime");
  const durTimeEl = document.getElementById("durTime");

  const settingsBtn = document.getElementById("settingsBtn");
  const settingsMenu = document.getElementById("settingsMenu");
  const speedValueLabel = document.getElementById("speedValueLabel");
  const fpsValueLabel = document.getElementById("fpsValueLabel");
  const qualityValueLabel = document.getElementById("qualityValueLabel");
  const fsNoSubBtn = document.getElementById("fsNoSubBtn");
  const fsNoSubIcon = document.getElementById("fsNoSubIcon");
  const fsSubBtn = document.getElementById("fsSubBtn");
  const fsSubIcon = document.getElementById("fsSubIcon");

  durTimeEl.textContent = formatTime(SCRUB_SPAN / FPS);

  // --- Sample-Accurate Web Audio Engine (with <audio> fallback for file://) ---
  const audioEngine = (() => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let actx = null;
    let gainNode = null;
    let audioBuffer = null;
    let sourceNode = null;
    let waPlaying = false;
    let waStartCtxTime = 0;
    let waStartOffset = 0;
    let waRate = 1.0;
    let volume = parseFloat(volSlider.value);
    let muted = false;
    let fallbackMode = false;
    let fallbackSeekGuardUntil = 0;
    let fallbackTargetSec = 0;

    bgm.volume = volume;

    async function preload() {
      if (!AudioCtx || location.protocol === "file:") {
        fallbackMode = true;
        return;
      }
      try {
        const res = await fetch(META.audio.src);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const arr = await res.arrayBuffer();
        actx = new AudioCtx();
        gainNode = actx.createGain();
        gainNode.gain.value = muted ? 0 : volume;
        gainNode.connect(actx.destination);
        audioBuffer = await actx.decodeAudioData(arr);
      } catch (_) {
        fallbackMode = true;
      }
    }

    function stopWA() {
      if (sourceNode) {
        try { sourceNode.onended = null; sourceNode.stop(); } catch (_) {}
        try { sourceNode.disconnect(); } catch (_) {}
        sourceNode = null;
      }
      waPlaying = false;
    }

    function play(offsetSec, rate) {
      waRate = rate;
      offsetSec = Math.max(0, offsetSec);
      if (audioBuffer && actx && !fallbackMode) {
        if (!bgm.paused) bgm.pause();
        stopWA();
        if (offsetSec >= audioBuffer.duration) return;
        if (actx.state === "suspended") actx.resume().catch(() => {});
        const src = actx.createBufferSource();
        src.buffer = audioBuffer;
        src.playbackRate.value = rate;
        src.connect(gainNode);
        src.onended = () => {
          if (sourceNode === src) {
            sourceNode = null;
            waPlaying = false;
          }
        };
        waStartOffset = offsetSec;
        waStartCtxTime = actx.currentTime;
        waPlaying = true;
        sourceNode = src;
        src.start(0, offsetSec);
      } else {
        fallbackTargetSec = offsetSec;
        fallbackSeekGuardUntil = performance.now() + 600;
        try {
          bgm.playbackRate = rate;
          if (Number.isFinite(bgm.duration)) {
            bgm.currentTime = Math.max(0, Math.min(bgm.duration, offsetSec));
          } else {
            bgm.currentTime = offsetSec;
          }
          const p = bgm.play();
          if (p && p.catch) p.catch(() => {});
        } catch (_) {}
      }
    }

    function pause() {
      stopWA();
      if (!bgm.paused) bgm.pause();
    }

    function isPlaying() {
      return waPlaying || (!bgm.paused && !bgm.ended);
    }

    function getCurrentTime() {
      if (audioBuffer && actx && !fallbackMode) {
        if (!waPlaying || actx.state !== "running") return null;
        return waStartOffset + (actx.currentTime - waStartCtxTime) * waRate;
      }
      if (bgm.paused || bgm.ended || bgm.seeking || bgm.readyState < 2) return null;
      if (performance.now() < fallbackSeekGuardUntil && Math.abs(bgm.currentTime - fallbackTargetSec) > 0.75) {
        return null;
      }
      return bgm.currentTime;
    }

    function setRate(rate) {
      if (audioBuffer && actx && !fallbackMode && waPlaying && sourceNode) {
        const cur = waStartOffset + (actx.currentTime - waStartCtxTime) * waRate;
        waStartOffset = cur;
        waStartCtxTime = actx.currentTime;
        waRate = rate;
        sourceNode.playbackRate.value = rate;
      } else {
        waRate = rate;
        bgm.playbackRate = rate;
      }
    }

    function setVolume(v) {
      volume = v;
      bgm.volume = v;
      if (gainNode) gainNode.gain.value = muted ? 0 : volume;
    }

    function setMuted(m) {
      muted = m;
      bgm.muted = m;
      if (gainNode) gainNode.gain.value = muted ? 0 : volume;
    }

    return {
      preload, play, pause, isPlaying, getCurrentTime, setRate, setVolume, setMuted,
      get isMuted() { return muted; },
      get volume() { return volume; },
    };
  })();

  // --- Bitmap loading + Cxform Tint Cache ---
  const bitmapImages = new Map();
  const bitmapPatterns = new Map();
  let bitmapsReady = 0;
  const bitmapEntries = Object.entries(SCENE.bitmaps || {});

  function loadBitmaps() {
    return new Promise((resolve) => {
      if (bitmapEntries.length === 0) return resolve();
      for (const [id, src] of bitmapEntries) {
        const img = new Image();
        img.onload = () => {
          bitmapImages.set(String(id), img);
          if (++bitmapsReady === bitmapEntries.length) resolve();
        };
        img.onerror = () => {
          if (++bitmapsReady === bitmapEntries.length) resolve();
        };
        img.src = src;
      }
    });
  }

  // --- Math & Interpolation Helpers ---
  function mulMatrix(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5],
    ];
  }

  function invertMatrix(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-9) return null;
    const inv = 1 / det;
    return [
      m[3] * inv,
      -m[1] * inv,
      -m[2] * inv,
      m[0] * inv,
      (m[2] * m[5] - m[3] * m[4]) * inv,
      (m[1] * m[4] - m[0] * m[5]) * inv,
    ];
  }

  function applyMatrixPt(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  function wrapPi(a) {
    let r = (a + Math.PI) % TWO_PI;
    if (r < 0) r += TWO_PI;
    return r - Math.PI;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpColor(c1, c2, t) {
    return [
      c1[0] + (c2[0] - c1[0]) * t,
      c1[1] + (c2[1] - c1[1]) * t,
      c1[2] + (c2[2] - c1[2]) * t,
      c1[3] + (c2[3] - c1[3]) * t,
    ];
  }

  function lerpMatrix(m1, m2, t) {
    return [
      m1[0] + (m2[0] - m1[0]) * t,
      m1[1] + (m2[1] - m1[1]) * t,
      m1[2] + (m2[2] - m1[2]) * t,
      m1[3] + (m2[3] - m1[3]) * t,
      m1[4] + (m2[4] - m1[4]) * t,
      m1[5] + (m2[5] - m1[5]) * t,
    ];
  }

  function interpMatrix(m0, m1, t) {
    if (t <= 0) return m0;
    if (t >= 1) return m1;
    if (
      m0[0] === m1[0] && m0[1] === m1[1] &&
      m0[2] === m1[2] && m0[3] === m1[3] &&
      m0[4] === m1[4] && m0[5] === m1[5]
    ) {
      return m0;
    }

    const det0 = m0[0] * m0[3] - m0[1] * m0[2];
    const det1 = m1[0] * m1[3] - m1[1] * m1[2];
    if (det0 * det1 <= 1e-8) {
      return lerpMatrix(m0, m1, t);
    }

    const sign = det0 < 0 ? -1 : 1;
    const sx0 = Math.hypot(m0[0], m0[1]);
    const sy0 = Math.hypot(m0[2], m0[3]) * sign;
    const sx1 = Math.hypot(m1[0], m1[1]);
    const sy1 = Math.hypot(m1[2], m1[3]) * sign;

    const rx0 = Math.atan2(m0[1], m0[0]);
    const rx1 = Math.atan2(m1[1], m1[0]);
    const ry0 = Math.atan2(-m0[2] * sign, m0[3] * sign);
    const ry1 = Math.atan2(-m1[2] * sign, m1[3] * sign);

    const sx = sx0 + (sx1 - sx0) * t;
    const sy = sy0 + (sy1 - sy0) * t;
    const rx = rx0 + wrapPi(rx1 - rx0) * t;
    const ry = ry0 + wrapPi(ry1 - ry0) * t;

    return [
      sx * Math.cos(rx),
      sx * Math.sin(rx),
      -sy * Math.sin(ry),
      sy * Math.cos(ry),
      m0[4] + (m1[4] - m0[4]) * t,
      m0[5] + (m1[5] - m0[5]) * t,
    ];
  }

  function interpCx(c0, c1, t) {
    if (t <= 0 || !c1) return c0;
    return [
      c0[0] + (c1[0] - c0[0]) * t,
      c0[1] + (c1[1] - c0[1]) * t,
      c0[2] + (c1[2] - c0[2]) * t,
      c0[3] + (c1[3] - c0[3]) * t,
      c0[4] + (c1[4] - c0[4]) * t,
      c0[5] + (c1[5] - c0[5]) * t,
      c0[6] + (c1[6] - c0[6]) * t,
      c0[7] + (c1[7] - c0[7]) * t,
    ];
  }

  function shouldInterpMatrix(inst, m0, m1, next2Mat) {
    const dx = m1[4] - m0[4];
    const dy = m1[5] - m0[5];
    const distPx = Math.hypot(dx, dy) / 20;
    if (distPx > 350) return false;

    const r0 = Math.atan2(m0[1], m0[0]);
    const r1 = Math.atan2(m1[1], m1[0]);
    const angDeg = (Math.abs(wrapPi(r1 - r0)) * 180) / Math.PI;
    if (angDeg > 75) return false;

    const s0 = Math.max(1e-4, Math.hypot(m0[0], m0[1]));
    const s1 = Math.max(1e-4, Math.hypot(m1[0], m1[1]));
    if (Math.max(s1 / s0, s0 / s1) > 3.0) return false;

    if (distPx > 120) {
      if (inst.prevMatrix) {
        const pdx = m0[4] - inst.prevMatrix[4];
        const pdy = m0[5] - inst.prevMatrix[5];
        const pDistPx = Math.hypot(pdx, pdy) / 20;
        if (dx * pdx + dy * pdy < 0 || (pDistPx > 0.1 && distPx > pDistPx * 3.5)) {
          return false;
        }
      }
      if (next2Mat) {
        const ndx = next2Mat[4] - m1[4];
        const ndy = next2Mat[5] - m1[5];
        if (dx * ndx + dy * ndy < 0 && distPx > 200) {
          return false;
        }
      }
    }
    return true;
  }

  function isIdentityCx(cx) {
    return (
      cx[0] === 256 && cx[1] === 256 && cx[2] === 256 && cx[3] === 256 &&
      cx[4] === 0 && cx[5] === 0 && cx[6] === 0 && cx[7] === 0
    );
  }

  function composeCx(parent, child) {
    if (!child) return parent;
    if (!parent) return child;
    if (isIdentityCx(parent)) return child;
    if (isIdentityCx(child)) return parent;
    return [
      (parent[0] * child[0]) / 256,
      (parent[1] * child[1]) / 256,
      (parent[2] * child[2]) / 256,
      (parent[3] * child[3]) / 256,
      (child[4] * parent[0]) / 256 + parent[4],
      (child[5] * parent[1]) / 256 + parent[5],
      (child[6] * parent[2]) / 256 + parent[6],
      (child[7] * parent[3]) / 256 + parent[7],
    ];
  }

  function clamp255(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v | 0;
  }

  function rgbaStr(c, cx) {
    let r = c[0], g = c[1], b = c[2], a = c[3];
    if (cx && !isIdentityCx(cx)) {
      r = clamp255((r * cx[0]) / 256 + cx[4]);
      g = clamp255((g * cx[1]) / 256 + cx[5]);
      b = clamp255((b * cx[2]) / 256 + cx[6]);
      a = clamp255((a * cx[3]) / 256 + cx[7]);
    }
    return `rgba(${r},${g},${b},${(a / 255).toFixed(4)})`;
  }

  // --- Path tracing ---
  function traceStaticPaths(c2d, paths) {
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      c2d.moveTo(p[0], p[1]);
      let j = 2;
      while (j < p.length) {
        if (p[j] === 0) {
          c2d.lineTo(p[j + 1], p[j + 2]);
          j += 3;
        } else {
          c2d.quadraticCurveTo(p[j + 1], p[j + 2], p[j + 3], p[j + 4]);
          j += 5;
        }
      }
    }
  }

  function traceMorphPaths(c2d, paths, t) {
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      c2d.moveTo(lerp(p[0], p[2], t), lerp(p[1], p[3], t));
      let j = 4;
      while (j < p.length) {
        if (p[j] === 0) {
          c2d.lineTo(lerp(p[j + 1], p[j + 3], t), lerp(p[j + 2], p[j + 4], t));
          j += 5;
        } else {
          c2d.quadraticCurveTo(
            lerp(p[j + 1], p[j + 5], t),
            lerp(p[j + 2], p[j + 6], t),
            lerp(p[j + 3], p[j + 7], t),
            lerp(p[j + 4], p[j + 8], t)
          );
          j += 9;
        }
      }
    }
  }

  function getBitmapSource(bitmapId, cx) {
    const img = bitmapImages.get(String(bitmapId));
    if (!img) return null;
    if (!cx || isIdentityCx(cx)) return { src: img, alpha: 1 };
    const hasRgb =
      cx[0] !== 256 || cx[1] !== 256 || cx[2] !== 256 ||
      cx[4] !== 0 || cx[5] !== 0 || cx[6] !== 0;
    const alpha = clamp255((255 * cx[3]) / 256 + cx[7]) / 255;
    if (!hasRgb) return { src: img, alpha };

    const key = `${bitmapId}|${cx.map((v) => Math.round(v)).join(",")}`;
    let cached = bitmapPatterns.get(key);
    if (!cached) {
      const oc = document.createElement("canvas");
      oc.width = img.naturalWidth || img.width;
      oc.height = img.naturalHeight || img.height;
      const octx = oc.getContext("2d");
      octx.drawImage(img, 0, 0);
      const idata = octx.getImageData(0, 0, oc.width, oc.height);
      const d = idata.data;
      const rm = cx[0] / 256, gm = cx[1] / 256, bm = cx[2] / 256, am = cx[3] / 256;
      const ra = cx[4], ga = cx[5], ba = cx[6], aa = cx[7];
      for (let i = 0; i < d.length; i += 4) {
        d[i] = clamp255(d[i] * rm + ra);
        d[i + 1] = clamp255(d[i + 1] * gm + ga);
        d[i + 2] = clamp255(d[i + 2] * bm + ba);
        d[i + 3] = clamp255(d[i + 3] * am + aa);
      }
      octx.putImageData(idata, 0, 0);
      cached = oc;
      if (bitmapPatterns.size > 64) bitmapPatterns.clear();
      bitmapPatterns.set(key, cached);
    }
    return { src: cached, alpha: 1 };
  }

  function fillWithStyle(c2d, style, cx) {
    if (style.t === 0) {
      c2d.fillStyle = rgbaStr(style.c, cx);
      c2d.fill("evenodd");
    } else if (style.t === 0x10 || style.t === 0x12) {
      const m = style.m;
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) < 1e-7) return;
      c2d.save();
      c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      const grad =
        style.t === 0x10
          ? c2d.createLinearGradient(-16384, 0, 16384, 0)
          : c2d.createRadialGradient(0, 0, 0, 0, 0, 16384);
      const stops = style.s;
      for (let i = 0; i < stops.length; i++) {
        grad.addColorStop(Math.max(0, Math.min(1, stops[i][0] / 255)), rgbaStr(stops[i][1], cx));
      }
      c2d.fillStyle = grad;
      c2d.fill("evenodd");
      c2d.restore();
    } else if (style.t >= 0x40 && style.t <= 0x43) {
      const bmp = getBitmapSource(style.id, cx);
      if (!bmp) return;
      const m = style.m;
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) < 1e-7) return;
      c2d.save();
      if (bmp.alpha < 1) c2d.globalAlpha *= bmp.alpha;
      c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      const rep = style.t === 0x40 || style.t === 0x42 ? "repeat" : "no-repeat";
      c2d.fillStyle = c2d.createPattern(bmp.src, rep);
      c2d.fill("evenodd");
      c2d.restore();
      const metaLines = BITMAP_META[String(style.id)];
      if (metaLines) {
        drawBitmapMetaOverlay(c2d, metaLines, m[4] + 160, m[5] + 220);
      }
    }
  }

  function renderShape(c2d, shape, cx) {
    const layers = shape.layers;
    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      const fills = layer.f;
      for (let fi = 0; fi < fills.length; fi++) {
        c2d.beginPath();
        traceStaticPaths(c2d, fills[fi].p);
        fillWithStyle(c2d, fills[fi].s, cx);
      }
      const lines = layer.l;
      if (lines.length > 0) {
        c2d.lineCap = "round";
        c2d.lineJoin = "round";
        c2d.miterLimit = 3;
        for (let si = 0; si < lines.length; si++) {
          const ln = lines[si];
          c2d.beginPath();
          traceStaticPaths(c2d, ln.p);
          c2d.lineWidth = ln.s.w === 0 ? 20 : ln.s.w;
          c2d.strokeStyle = rgbaStr(ln.s.c, cx);
          c2d.stroke();
        }
      }
    }
  }

  function renderMorph(c2d, morph, ratio, cx) {
    const t = Math.max(0, Math.min(1, (ratio || 0) / 65535));
    const fills = morph.f;
    for (let fi = 0; fi < fills.length; fi++) {
      const fill = fills[fi];
      const s = fill.s;
      c2d.beginPath();
      traceMorphPaths(c2d, fill.p, t);
      if (s.t === 0) {
        c2d.fillStyle = rgbaStr(lerpColor(s.c1, s.c2, t), cx);
        c2d.fill("evenodd");
      } else if (s.t === 0x10 || s.t === 0x12) {
        const m = lerpMatrix(s.m1, s.m2, t);
        const det = m[0] * m[3] - m[1] * m[2];
        if (Math.abs(det) < 1e-7) continue;
        c2d.save();
        c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
        const grad =
          s.t === 0x10
            ? c2d.createLinearGradient(-16384, 0, 16384, 0)
            : c2d.createRadialGradient(0, 0, 0, 0, 0, 16384);
        for (let k = 0; k < s.s.length; k++) {
          const st = s.s[k];
          const r = Math.max(0, Math.min(1, lerp(st[0], st[2], t) / 255));
          grad.addColorStop(r, rgbaStr(lerpColor(st[1], st[3], t), cx));
        }
        c2d.fillStyle = grad;
        c2d.fill("evenodd");
        c2d.restore();
      }
    }
    const lines = morph.l;
    if (lines.length > 0) {
      c2d.lineCap = "round";
      c2d.lineJoin = "round";
      c2d.miterLimit = 3;
      for (let si = 0; si < lines.length; si++) {
        const ln = lines[si];
        c2d.beginPath();
        traceMorphPaths(c2d, ln.p, t);
        const w = lerp(ln.s.w1, ln.s.w2, t);
        c2d.lineWidth = w < 1 ? 20 : w;
        c2d.strokeStyle = rgbaStr(lerpColor(ln.s.c1, ln.s.c2, t), cx);
        c2d.stroke();
      }
    }
  }

  function renderText(c2d, textObj, cx) {
    c2d.save();
    const m = textObj.m;
    c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const recs = textObj.r;
    let gx = 0;
    let gy = 0;
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i];
      const font = SCENE.fonts[String(rec.f)];
      if (!font) continue;
      const scale = rec.h / 1024;
      c2d.fillStyle = rgbaStr(rec.c, cx);
      if (rec.x !== null && rec.x !== undefined) gx = rec.x;
      if (rec.y !== null && rec.y !== undefined) gy = rec.y;
      const entries = rec.g;
      for (let k = 0; k < entries.length; k++) {
        const [gi, adv] = entries[k];
        const glyphPaths = font.glyphs[gi];
        if (glyphPaths && glyphPaths.length > 0) {
          c2d.save();
          c2d.translate(gx, gy);
          c2d.scale(scale, scale);
          c2d.beginPath();
          traceStaticPaths(c2d, glyphPaths);
          c2d.fill("evenodd");
          c2d.restore();
        }
        gx += adv;
      }
    }
    c2d.restore();
  }

  // --- Timeline & Instance State ---
  class Timeline {
    constructor(frames, frameCount, isMain) {
      this.frames = frames;
      this.frameCount = frameCount || frames.length;
      this.isMain = !!isMain;
      this.frame = -1;
      this.stopped = false;
      this.displayList = new Map();
      this._sortedCache = null;
      this._lookaheadFrame = -2;
      this._lookaheadMap = null;
    }

    reset() {
      this.frame = -1;
      this.stopped = false;
      this.displayList.clear();
      this._sortedCache = null;
      this._lookaheadFrame = -2;
      this._lookaheadMap = null;
    }

    getSorted() {
      if (!this._sortedCache) {
        this._sortedCache = Array.from(this.displayList.values()).sort((a, b) => a.depth - b.depth);
      }
      return this._sortedCache;
    }

    getLookahead() {
      if (this.stopped || this.frame < 0) return null;
      if (this._lookaheadFrame === this.frame) return this._lookaheadMap;
      this._lookaheadFrame = this.frame;

      let nextIdx = this.frame + 1;
      let loopingSprite = false;
      if (nextIdx >= this.frameCount) {
        if (this.isMain) {
          this._lookaheadMap = null;
          return null;
        }
        nextIdx = 0;
        loopingSprite = true;
      }

      const nextOps = this.frames[nextIdx];
      if (!nextOps || nextOps.length === 0) {
        this._lookaheadMap = null;
        return null;
      }

      const next2Idx = nextIdx + 1 < this.frameCount ? nextIdx + 1 : (!this.isMain ? 0 : -1);
      const next2Ops = next2Idx >= 0 ? this.frames[next2Idx] : null;
      let next2MatByDepth = null;
      if (next2Ops) {
        next2MatByDepth = new Map();
        for (let i = 0; i < next2Ops.length; i++) {
          const op = next2Ops[i];
          if (op[0] === "P" && op[2] && op[4]) {
            next2MatByDepth.set(op[1], op[4]);
          }
        }
      }

      const map = new Map();
      for (let i = 0; i < nextOps.length; i++) {
        const op = nextOps[i];
        if (op[0] !== "P") continue;
        const depth = op[1];
        const move = op[2];
        const inst = this.displayList.get(depth);
        if (!inst) continue;

        const cid = op[3] ?? null;
        if (!loopingSprite) {
          if (!move) continue;
          if (cid !== null && cid !== inst.charId) continue;
        } else {
          if (cid !== inst.charId) continue;
        }

        const nextM = op[4] ?? (loopingSprite ? ID_MATRIX : null);
        const nextCx = op[5] ?? (loopingSprite ? ID_CXFORM : null);
        const nextRatio = op[6] ?? (loopingSprite ? 0 : null);
        const target = {};
        let any = false;

        if (nextM && shouldInterpMatrix(inst, inst.matrix, nextM, next2MatByDepth ? next2MatByDepth.get(depth) : null)) {
          target.m = nextM;
          any = true;
        }
        if (nextCx) {
          target.cx = nextCx;
          any = true;
        }
        if (nextRatio !== null && !(inst.ratio > 50000 && nextRatio < 15000)) {
          target.ratio = nextRatio;
          any = true;
        }
        if (any) {
          map.set(depth, target);
        }
      }

      this._lookaheadMap = map.size > 0 ? map : null;
      return this._lookaheadMap;
    }

    applyFrame(idx) {
      this.frame = idx;
      this._lookaheadFrame = -2;
      const ops = this.frames[idx];
      if (!ops) return;
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op[0] === "P") {
          const depth = op[1];
          const move = op[2];
          const charId = op[3] ?? null;
          const matrix = op[4] ?? null;
          const cxform = op[5] ?? null;
          const ratio = op[6] ?? null;
          const clipDepth = op[7] ?? null;
          const name = op[8] ?? null;

          if (move && this.displayList.has(depth)) {
            const inst = this.displayList.get(depth);
            if (charId !== null && charId !== inst.charId) {
              inst.charId = charId;
              inst.prevMatrix = null;
              inst.timeline = createChildTimeline(charId);
            } else if (matrix !== null) {
              inst.prevMatrix = inst.matrix;
            }
            if (matrix !== null) inst.matrix = matrix;
            if (cxform !== null) inst.cxform = cxform;
            if (ratio !== null) inst.ratio = ratio;
            if (clipDepth !== null) inst.clipDepth = clipDepth;
            if (name !== null) inst.name = name;
          } else if (charId !== null) {
            const inst = {
              depth,
              charId,
              matrix: matrix || ID_MATRIX,
              prevMatrix: null,
              cxform: cxform || ID_CXFORM,
              ratio: ratio || 0,
              clipDepth: clipDepth || 0,
              name: name || null,
              timeline: createChildTimeline(charId),
            };
            this.displayList.set(depth, inst);
            this._sortedCache = null;
          }
        } else if (op[0] === "R") {
          if (this.displayList.delete(op[1])) {
            this._sortedCache = null;
          }
        } else if (op[0] === "A") {
          if (op[1] === "stop") {
            this.stopped = true;
          }
        }
      }
    }

    step() {
      for (const inst of this.displayList.values()) {
        if (inst.timeline && !inst.timeline.stopped) {
          inst.timeline.step();
        }
      }
      if (this.stopped) return;
      let next = this.frame + 1;
      if (next >= this.frameCount) {
        if (this.isMain) {
          this.stopped = true;
          return;
        }
        this.reset();
        next = 0;
      }
      this.applyFrame(next);
    }
  }

  function createChildTimeline(charId) {
    const ch = SCENE.chars[String(charId)];
    if (!ch || ch.type !== "sprite") return null;
    const tl = new Timeline(ch.frames, ch.fc, false);
    if (ch.frames.length > 0) {
      tl.applyFrame(0);
    }
    return tl;
  }

  function traceMaskObject(c2d, inst, target, u) {
    const ch = SCENE.chars[String(inst.charId)];
    if (!ch) return;
    c2d.save();
    const m = u > 0 && target && target.m ? interpMatrix(inst.matrix, target.m, u) : inst.matrix;
    c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    if (ch.type === "shape") {
      for (let li = 0; li < ch.layers.length; li++) {
        const fills = ch.layers[li].f;
        for (let fi = 0; fi < fills.length; fi++) {
          traceStaticPaths(c2d, fills[fi].p);
        }
      }
    } else if (ch.type === "morph") {
      const ratio = u > 0 && target && target.ratio !== undefined ? lerp(inst.ratio, target.ratio, u) : inst.ratio;
      const t = Math.max(0, Math.min(1, (ratio || 0) / 65535));
      for (let fi = 0; fi < ch.f.length; fi++) {
        traceMorphPaths(c2d, ch.f[fi].p, t);
      }
    } else if (ch.type === "sprite" && inst.timeline) {
      const childU = inst.timeline.stopped ? 0 : u;
      const childLook = childU > 0 ? inst.timeline.getLookahead() : null;
      const sorted = inst.timeline.getSorted();
      for (let i = 0; i < sorted.length; i++) {
        const ci = sorted[i];
        traceMaskObject(c2d, ci, childLook ? childLook.get(ci.depth) : null, childU);
      }
    }
    c2d.restore();
  }

  // --- Player State ---
  const mainTimeline = new Timeline(SCENE.frames, FRAME_COUNT, true);
  let playing = false;
  let unlockedFps = true;
  let quality = "best";
  let playbackRate = 1.0;
  let continuousFrame = 0.0;
  let currentSubFrame = 0.0;
  let lastWallTime = 0;
  let activeButtons = [];
  let hoveredButtonKey = null;
  let pressedButtonKey = null;
  let cropNoSubtitles = false; // Fullscreen 16:9 widescreen crop (hides black bars & subtitles)
  let idleTimer = null;
  const BITMAP_META = META.bitmapMeta || {};

  function seekToFrame(targetIdx, subU = 0) {
    targetIdx = Math.max(0, Math.min(FRAME_COUNT - 1, targetIdx | 0));
    mainTimeline.reset();
    for (let f = 0; f <= targetIdx; f++) {
      if (f > 0) {
        for (const inst of mainTimeline.displayList.values()) {
          if (inst.timeline && !inst.timeline.stopped) {
            inst.timeline.step();
          }
        }
      }
      mainTimeline.stopped = false;
      mainTimeline.applyFrame(f);
    }
    continuousFrame = targetIdx + subU;
    currentSubFrame = unlockedFps && !mainTimeline.stopped ? subU : 0;

    if (playing) {
      if (targetIdx >= AUDIO_START_FRAME_0) {
        const targetSec = (continuousFrame - AUDIO_START_FRAME_0) / FPS + AUDIO_LATENCY_SEC;
        audioEngine.play(targetSec, playbackRate);
      } else {
        audioEngine.pause();
      }
    }
    updateUI();
    render();
  }

  function startPlayback(fromFrame = null) {
    if (fromFrame !== null) {
      seekToFrame(fromFrame, 0);
    } else if (mainTimeline.frame < SCRUB_START || mainTimeline.frame >= FRAME_COUNT - 1) {
      seekToFrame(SCRUB_START, 0);
    }
    mainTimeline.stopped = false;
    playing = true;
    lastWallTime = performance.now();

    if (mainTimeline.frame >= AUDIO_START_FRAME_0) {
      const targetSec = (continuousFrame - AUDIO_START_FRAME_0) / FPS + AUDIO_LATENCY_SEC;
      audioEngine.play(targetSec, playbackRate);
    }
    updateUI();
    scheduleIdleHide();
  }

  function pausePlayback() {
    playing = false;
    audioEngine.pause();
    clearIdleHide();
    updateUI();
  }

  function togglePlay() {
    if (playing) pausePlayback();
    else startPlayback();
  }

  // --- Settings (Speed / FPS / Quality) ---
  const QUALITY_LABELS = { best: "最高", high: "高", medium: "中", low: "低" };

  function setQuality(q) {
    if (!QUALITY_LABELS[q]) return;
    quality = q;
    qualityValueLabel.textContent = QUALITY_LABELS[q];
    document.querySelectorAll("#qualityOptions .yt-menu-opt").forEach((el) => {
      el.classList.toggle("active", el.dataset.quality === q);
    });
    resizeCanvas();
    render();
  }

  function setFpsMode(mode) {
    unlockedFps = mode === "unlocked";
    if (!unlockedFps) currentSubFrame = 0;
    fpsValueLabel.textContent = unlockedFps ? "无上限" : "30 FPS 原版";
    document.querySelectorAll("#fpsOptions .yt-menu-opt").forEach((el) => {
      el.classList.toggle("active", el.dataset.fps === mode);
    });
    render();
  }

  function setSpeed(rate) {
    playbackRate = rate;
    audioEngine.setRate(rate);
    speedValueLabel.textContent = rate === 1 ? "正常" : String(rate);
    document.querySelectorAll("#speedOptions .yt-menu-opt").forEach((el) => {
      el.classList.toggle("active", parseFloat(el.dataset.speed) === rate);
    });
  }

  function executeButtonAction(action) {
    if (!action) return;
    if (action.type === "gotoAndPlay") {
      startPlayback((action.frame || 4) - 1);
    } else if (action.type === "quality") {
      setQuality(action.value);
    } else if (action.type === "url" && action.url) {
      window.open(action.url, action.target || "_blank", "noopener,noreferrer");
    }
  }

  // --- Two Fullscreen Modes: With Subtitles (4:3) & Without Subtitles (16:9 crop) ---
  function applyCropMode(cropped) {
    cropNoSubtitles = cropped;
    playerEl.classList.toggle("crop-16-9", cropped);
    updateFullscreenButtons();
    // Wait one layout pass for aspect-ratio CSS update, then resize canvas
    requestAnimationFrame(() => {
      resizeCanvas();
      render();
    });
  }

  function updateFullscreenButtons() {
    const isFs = !!document.fullscreenElement;
    fsSubBtn.classList.toggle("active", isFs && !cropNoSubtitles);
    fsNoSubBtn.classList.toggle("active", isFs && cropNoSubtitles);
    setIcon(fsSubIcon, isFs && !cropNoSubtitles ? MI.fsExit : MI.fsEnter);
    setIcon(fsNoSubIcon, isFs && cropNoSubtitles ? MI.fsExit : MI.crop169);
    fsSubBtn.title = isFs && !cropNoSubtitles ? "退出全屏 (F)" : "带字幕全屏 (F)";
    fsNoSubBtn.title = isFs && cropNoSubtitles ? "退出全屏" : "不带字幕全屏 (16:9)";
  }

  async function triggerFullscreen(cropped) {
    const isFs = !!document.fullscreenElement;
    if (isFs && cropNoSubtitles === cropped) {
      await document.exitFullscreen?.();
      return;
    }
    applyCropMode(cropped);
    if (!isFs) {
      try {
        await playerEl.requestFullscreen?.();
      } catch (_) {
        // Even if browser blocks fullscreen API, keep the chosen crop layout updated
      }
    }
    updateFullscreenButtons();
  }

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && cropNoSubtitles) {
      applyCropMode(false);
    } else {
      updateFullscreenButtons();
      requestAnimationFrame(() => {
        resizeCanvas();
        render();
      });
    }
  });

  // --- Rendering ---
  function renderTimeline(c2d, tl, parentWorldMatrix, parentCx, u) {
    const sorted = tl.getSorted();
    const lookahead = u > 0 ? tl.getLookahead() : null;
    const maskStack = [];

    for (let i = 0; i < sorted.length; i++) {
      const inst = sorted[i];
      if (tl.isMain && cropNoSubtitles && (inst.depth === 370 || inst.depth === 371 || inst.depth === 372)) {
        continue;
      }
      while (maskStack.length > 0 && inst.depth > maskStack[maskStack.length - 1]) {
        c2d.restore();
        maskStack.pop();
      }

      const target = lookahead ? lookahead.get(inst.depth) : null;

      if (inst.clipDepth > 0) {
        c2d.save();
        c2d.beginPath();
        traceMaskObject(c2d, inst, target, u);
        c2d.clip("evenodd");
        maskStack.push(inst.clipDepth);
        continue;
      }

      const ch = SCENE.chars[String(inst.charId)];
      if (!ch) continue;

      const m = u > 0 && target && target.m ? interpMatrix(inst.matrix, target.m, u) : inst.matrix;
      const localCx = u > 0 && target && target.cx ? interpCx(inst.cxform, target.cx, u) : inst.cxform;
      const ratio = u > 0 && target && target.ratio !== undefined ? lerp(inst.ratio, target.ratio, u) : inst.ratio;

      const worldMatrix = mulMatrix(parentWorldMatrix, m);
      const cx = composeCx(parentCx, localCx);

      c2d.save();
      c2d.transform(m[0], m[1], m[2], m[3], m[4], m[5]);

      if (ch.type === "shape") {
        renderShape(c2d, ch, cx);
      } else if (ch.type === "morph") {
        renderMorph(c2d, ch, ratio, cx);
      } else if (ch.type === "text") {
        renderText(c2d, ch, cx);
      } else if (ch.type === "sprite" && inst.timeline) {
        const childU = inst.timeline.stopped ? 0 : u;
        renderTimeline(c2d, inst.timeline, worldMatrix, cx, childU);
      } else if (ch.type === "button") {
        const key = `${inst.depth}:${inst.charId}`;
        activeButtons.push({ key, inst, char: ch, worldMatrix, action: ch.action });
        const stateBit =
          pressedButtonKey === key ? 4 : hoveredButtonKey === key ? 2 : 1;
        const recs = ch.r.slice().sort((a, b) => a.d - b.d);
        for (let r = 0; r < recs.length; r++) {
          const rec = recs[r];
          if (!(rec.st & stateBit)) continue;
          const rch = SCENE.chars[String(rec.id)];
          if (!rch) continue;
          const rcx = composeCx(cx, rec.cx || ID_CXFORM);
          c2d.save();
          const rm = rec.m;
          c2d.transform(rm[0], rm[1], rm[2], rm[3], rm[4], rm[5]);
          if (rch.type === "shape") renderShape(c2d, rch, rcx);
          else if (rch.type === "text") renderText(c2d, rch, rcx);
          else if (rch.type === "sprite") {
            const tmpTl = createChildTimeline(rec.id);
            if (tmpTl) renderTimeline(c2d, tmpTl, mulMatrix(worldMatrix, rm), rcx, 0);
          }
          c2d.restore();
        }
      }
      c2d.restore();
    }

    while (maskStack.length > 0) {
      c2d.restore();
      maskStack.pop();
    }
  }

  function resizeCanvas() {
    const rect = stageContainer.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    let scaleMult = dpr;
    if (quality === "low") scaleMult = 0.75;
    else if (quality === "medium") scaleMult = 1.0;
    else if (quality === "high") scaleMult = Math.min(dpr, 1.5);
    else scaleMult = Math.max(dpr, 1.5);

    const w = Math.max(1, Math.round(rect.width * scaleMult));
    const h = Math.max(1, Math.round(rect.height * scaleMult));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.imageSmoothingEnabled = quality !== "low";
    ctx.imageSmoothingQuality = quality === "best" ? "high" : "medium";
  }

  function drawBitmapMetaOverlay(c2d, lines, boxX, boxY) {
    if (!lines || lines.length === 0) return;
    c2d.save();
    const fontSize = 122; // ~6.1px on 480px logical stage (~12px at 720p, ~24px at 1080p fullscreen)
    const lineHeight = 168;
    const padX = 120;
    const padY = 85;

    c2d.font = `500 ${fontSize}px "Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    c2d.textBaseline = "top";
    c2d.textAlign = "left";

    let maxW = 0;
    for (let i = 0; i < lines.length; i++) {
      const w = c2d.measureText(lines[i]).width;
      if (w > maxW) maxW = w;
    }

    const boxW = maxW + padX * 2;
    const boxH = lines.length * lineHeight - (lineHeight - fontSize) + padY * 2;
    const r = 60;

    c2d.fillStyle = "rgba(0, 0, 0, 0.38)";
    c2d.beginPath();
    c2d.moveTo(boxX + r, boxY);
    c2d.lineTo(boxX + boxW - r, boxY);
    c2d.quadraticCurveTo(boxX + boxW, boxY, boxX + boxW, boxY + r);
    c2d.lineTo(boxX + boxW, boxY + boxH - r);
    c2d.quadraticCurveTo(boxX + boxW, boxY + boxH, boxX + boxW - r, boxY + boxH);
    c2d.lineTo(boxX + r, boxY + boxH);
    c2d.quadraticCurveTo(boxX, boxY + boxH, boxX, boxY + boxH - r);
    c2d.lineTo(boxX, boxY + r);
    c2d.quadraticCurveTo(boxX, boxY, boxX + r, boxY);
    c2d.closePath();
    c2d.fill();

    c2d.shadowColor = "rgba(0, 0, 0, 0.8)";
    c2d.shadowBlur = 35;
    for (let i = 0; i < lines.length; i++) {
      c2d.fillStyle = i === 0 ? "rgba(255, 255, 255, 0.96)" : "rgba(255, 255, 255, 0.85)";
      c2d.fillText(lines[i], boxX + padX, boxY + padY + i * lineHeight);
    }
    c2d.restore();
  }

  function render() {
    activeButtons = [];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = META.bgColor || "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const viewY = cropNoSubtitles ? CROP_Y_TWIPS : 0;
    const viewH = cropNoSubtitles ? CROP_H_TWIPS : TWIPS_H;

    ctx.save();
    ctx.scale(canvas.width / TWIPS_W, canvas.height / viewH);
    if (viewY !== 0) {
      ctx.translate(0, -viewY);
    }
    ctx.beginPath();
    ctx.rect(0, viewY, TWIPS_W, viewH);
    ctx.clip();

    const u = unlockedFps && !mainTimeline.stopped ? currentSubFrame : 0;
    renderTimeline(ctx, mainTimeline, ID_MATRIX, ID_CXFORM, u);
    ctx.restore();
  }

  // --- Button Hit Testing & Stage Click ---
  function hitTestButtons(clientX, clientY) {
    if (activeButtons.length === 0) return null;
    const rect = canvas.getBoundingClientRect();
    const viewY = cropNoSubtitles ? CROP_Y_TWIPS : 0;
    const viewH = cropNoSubtitles ? CROP_H_TWIPS : TWIPS_H;
    const stageX = ((clientX - rect.left) / rect.width) * TWIPS_W;
    const stageY = viewY + ((clientY - rect.top) / rect.height) * viewH;

    for (let i = activeButtons.length - 1; i >= 0; i--) {
      const btn = activeButtons[i];
      const recs = btn.char.r;
      for (let r = 0; r < recs.length; r++) {
        const rec = recs[r];
        if (!(rec.st & 8)) continue;
        const rch = SCENE.chars[String(rec.id)];
        if (!rch || rch.type !== "shape") continue;
        const m = mulMatrix(btn.worldMatrix, rec.m);
        const inv = invertMatrix(m);
        if (!inv) continue;
        const [lx, ly] = applyMatrixPt(inv, stageX, stageY);
        const b = rch.b;
        if (lx < b[0] || lx > b[1] || ly < b[2] || ly > b[3]) continue;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        for (let li = 0; li < rch.layers.length; li++) {
          const fills = rch.layers[li].f;
          for (let fi = 0; fi < fills.length; fi++) {
            traceStaticPaths(ctx, fills[fi].p);
          }
        }
        const hit = ctx.isPointInPath(lx, ly, "evenodd");
        ctx.restore();
        if (hit) return btn;
      }
    }
    return null;
  }

  canvas.addEventListener("pointermove", (e) => {
    const hit = hitTestButtons(e.clientX, e.clientY);
    const newKey = hit ? hit.key : null;
    canvas.style.cursor = hit ? "pointer" : "default";
    if (newKey !== hoveredButtonKey) {
      hoveredButtonKey = newKey;
      render();
    }
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (!settingsMenu.classList.contains("hidden")) {
      closeSettingsMenu();
      return;
    }
    const hit = hitTestButtons(e.clientX, e.clientY);
    pressedButtonKey = hit ? hit.key : null;
    if (hit) render();
  });

  canvas.addEventListener("pointerup", (e) => {
    const hit = hitTestButtons(e.clientX, e.clientY);
    const wasPressed = pressedButtonKey;
    pressedButtonKey = null;
    if (hit && hit.key === wasPressed) {
      executeButtonAction(hit.action);
    } else if (!hit && wasPressed === null && mainTimeline.frame >= SCRUB_START) {
      togglePlay();
    } else {
      render();
    }
  });

  canvas.addEventListener("dblclick", (e) => {
    if (hitTestButtons(e.clientX, e.clientY)) return;
    triggerFullscreen(cropNoSubtitles);
  });

  canvas.addEventListener("pointerleave", () => {
    if (hoveredButtonKey || pressedButtonKey) {
      hoveredButtonKey = null;
      pressedButtonKey = null;
      canvas.style.cursor = "default";
      render();
    }
  });

  // --- Main Loop ---
  function tick(now) {
    requestAnimationFrame(tick);
    if (!playing) return;

    const dt = Math.min(0.1, Math.max(0, (now - lastWallTime) / 1000));
    lastWallTime = now;

    if (mainTimeline.frame >= AUDIO_START_FRAME_0 && !audioEngine.isPlaying()) {
      const targetSec = (continuousFrame - AUDIO_START_FRAME_0) / FPS + AUDIO_LATENCY_SEC;
      audioEngine.play(targetSec, playbackRate);
    }

    continuousFrame += dt * FPS * playbackRate;

    const audioSec = mainTimeline.frame >= AUDIO_START_FRAME_0 ? audioEngine.getCurrentTime() : null;
    if (audioSec !== null) {
      const audioFrame =
        AUDIO_START_FRAME_0 + Math.max(0, audioSec - AUDIO_LATENCY_SEC) * FPS;
      const drift = audioFrame - continuousFrame;
      if (Math.abs(drift) > 2.5) {
        continuousFrame = audioFrame;
      } else if (Math.abs(drift) > 0.05) {
        continuousFrame += drift * Math.min(1, dt * 8);
      }
    }

    if (continuousFrame >= FRAME_COUNT - 1) {
      continuousFrame = FRAME_COUNT - 1;
    }

    const targetIntFrame = Math.floor(continuousFrame);
    const subU = continuousFrame - targetIntFrame;
    let stepped = false;

    if (targetIntFrame > mainTimeline.frame) {
      const steps = targetIntFrame - mainTimeline.frame;
      if (steps > 12) {
        seekToFrame(targetIntFrame, unlockedFps ? subU : 0);
        return;
      }
      for (let s = 0; s < steps; s++) {
        mainTimeline.step();
        stepped = true;
        if (mainTimeline.stopped) {
          playing = false;
          continuousFrame = mainTimeline.frame;
          currentSubFrame = 0;
          audioEngine.pause();
          clearIdleHide();
          break;
        }
      }
    } else if (targetIntFrame < mainTimeline.frame - 2) {
      seekToFrame(targetIntFrame, unlockedFps ? subU : 0);
      return;
    }

    if (unlockedFps) {
      currentSubFrame = mainTimeline.stopped ? 0 : Math.max(0, Math.min(0.9999, subU));
      render();
      updateProgressVisual(continuousFrame);
      if (stepped || !playing) updateUI();
    } else if (stepped || !playing) {
      currentSubFrame = 0;
      updateUI();
      render();
    }
  }

  // --- YouTube-style Progress Bar & UI Sync ---
  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function frameToPct(f) {
    const clamped = Math.max(SCRUB_START, Math.min(SCRUB_END, f));
    return ((clamped - SCRUB_START) / SCRUB_SPAN) * 100;
  }

  function pctToFrame(pct) {
    const c = Math.max(0, Math.min(1, pct));
    return Math.round(SCRUB_START + c * SCRUB_SPAN);
  }

  function updateProgressVisual(f) {
    const pct = frameToPct(f);
    progressPlayed.style.width = `${pct}%`;
    progressThumb.style.left = `${pct}%`;
    progressWrap.setAttribute("aria-valuenow", String(Math.round(pct)));
  }

  function updateVolumeIcon() {
    if (audioEngine.isMuted || audioEngine.volume === 0) {
      setIcon(volIcon, MI.volOff);
    } else if (audioEngine.volume < 0.5) {
      setIcon(volIcon, MI.volDown);
    } else {
      setIcon(volIcon, MI.volUp);
    }
  }

  function updateUI() {
    const f = Math.max(0, mainTimeline.frame);
    updateProgressVisual(unlockedFps ? continuousFrame : f);
    const displayFrame = Math.max(SCRUB_START, Math.min(SCRUB_END, f));
    curTimeEl.textContent = formatTime((displayFrame - SCRUB_START) / FPS);
    setIcon(playIcon, playing ? MI.pause : MI.play);
    playBtn.title = playing ? "暂停 (Space)" : "播放 (Space)";
    playBtn.setAttribute("aria-label", playing ? "暂停" : "播放");
    updateVolumeIcon();
  }

  // Scrubber pointer drag + hover preview
  let isDraggingScrub = false;
  let wasPlayingBeforeScrub = false;

  function clientXToPct(clientX) {
    const rect = progressWrap.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function updateHoverIndicator(pct) {
    progressHover.style.width = `${pct * 100}%`;
    const targetF = pctToFrame(pct);
    progressTooltip.textContent = formatTime((targetF - SCRUB_START) / FPS);
    const clampedLeft = Math.max(3, Math.min(97, pct * 100));
    progressTooltip.style.left = `${clampedLeft}%`;
  }

  progressWrap.addEventListener("pointermove", (e) => {
    const pct = clientXToPct(e.clientX);
    updateHoverIndicator(pct);
    if (isDraggingScrub) {
      seekToFrame(pctToFrame(pct), 0);
    }
  });

  progressWrap.addEventListener("pointerleave", () => {
    if (!isDraggingScrub) {
      progressHover.style.width = "0%";
    }
  });

  progressWrap.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    progressWrap.setPointerCapture(e.pointerId);
    isDraggingScrub = true;
    progressWrap.classList.add("dragging");
    wasPlayingBeforeScrub = playing;
    if (playing) pausePlayback();
    const pct = clientXToPct(e.clientX);
    updateHoverIndicator(pct);
    seekToFrame(pctToFrame(pct), 0);
  });

  progressWrap.addEventListener("pointerup", (e) => {
    if (!isDraggingScrub) return;
    isDraggingScrub = false;
    progressWrap.classList.remove("dragging");
    try { progressWrap.releasePointerCapture(e.pointerId); } catch (_) {}
    if (wasPlayingBeforeScrub) startPlayback();
  });

  progressWrap.addEventListener("pointercancel", () => {
    if (!isDraggingScrub) return;
    isDraggingScrub = false;
    progressWrap.classList.remove("dragging");
    if (wasPlayingBeforeScrub) startPlayback();
  });

  // --- Auto-hide Controls (YouTube behavior) ---
  function clearIdleHide() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    playerEl.classList.remove("idle");
  }

  function scheduleIdleHide() {
    clearIdleHide();
    if (!playing || !settingsMenu.classList.contains("hidden")) return;
    idleTimer = setTimeout(() => {
      if (playing && settingsMenu.classList.contains("hidden") && !isDraggingScrub) {
        playerEl.classList.add("idle");
      }
    }, 2600);
  }

  playerEl.addEventListener("pointermove", () => {
    scheduleIdleHide();
  });
  ytChrome.addEventListener("pointerenter", () => clearIdleHide());
  ytChrome.addEventListener("pointerleave", () => scheduleIdleHide());

  // --- Settings Popover ---
  function showSettingsPanel(name) {
    settingsMenu.querySelectorAll(".yt-menu-panel").forEach((p) => {
      p.classList.toggle("hidden", p.dataset.panel !== name);
    });
  }

  function openSettingsMenu() {
    showSettingsPanel("root");
    settingsMenu.classList.remove("hidden");
    settingsBtn.classList.add("open");
    clearIdleHide();
  }

  function closeSettingsMenu() {
    settingsMenu.classList.add("hidden");
    settingsBtn.classList.remove("open");
    scheduleIdleHide();
  }

  settingsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (settingsMenu.classList.contains("hidden")) openSettingsMenu();
    else closeSettingsMenu();
  });

  settingsMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    const openBtn = e.target.closest("[data-open]");
    if (openBtn) {
      showSettingsPanel(openBtn.dataset.open);
      return;
    }
    const backBtn = e.target.closest("[data-back]");
    if (backBtn) {
      showSettingsPanel(backBtn.dataset.back);
      return;
    }
    const speedOpt = e.target.closest("[data-speed]");
    if (speedOpt) {
      setSpeed(parseFloat(speedOpt.dataset.speed));
      showSettingsPanel("root");
      return;
    }
    const fpsOpt = e.target.closest("[data-fps]");
    if (fpsOpt) {
      setFpsMode(fpsOpt.dataset.fps);
      showSettingsPanel("root");
      return;
    }
    const qOpt = e.target.closest("[data-quality]");
    if (qOpt) {
      setQuality(qOpt.dataset.quality);
      showSettingsPanel("root");
      return;
    }
  });

  document.addEventListener("click", (e) => {
    if (!settingsMenu.classList.contains("hidden") && !settingsMenu.contains(e.target) && e.target !== settingsBtn) {
      closeSettingsMenu();
    }
  });

  // --- Control Listeners ---
  playBtn.addEventListener("click", togglePlay);
  replayBtn.addEventListener("click", () => startPlayback(SCRUB_START));

  volSlider.addEventListener("input", () => {
    const v = parseFloat(volSlider.value);
    audioEngine.setVolume(v);
    audioEngine.setMuted(v === 0);
    updateVolumeIcon();
  });
  muteBtn.addEventListener("click", () => {
    audioEngine.setMuted(!audioEngine.isMuted);
    updateVolumeIcon();
  });

  fsSubBtn.addEventListener("click", () => triggerFullscreen(false));
  fsNoSubBtn.addEventListener("click", () => triggerFullscreen(true));

  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.code === "Space" || e.key === "k" || e.key === "K") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "r" || e.key === "R") {
      startPlayback(SCRUB_START);
    } else if (e.key === "m" || e.key === "M") {
      muteBtn.click();
    } else if (e.key === "f" || e.key === "F") {
      triggerFullscreen(false);
    } else if (e.key === "ArrowRight") {
      pausePlayback();
      const step = e.shiftKey ? 30 : 1;
      seekToFrame(Math.min(SCRUB_END, Math.max(SCRUB_START, mainTimeline.frame + step)), 0);
    } else if (e.key === "ArrowLeft") {
      pausePlayback();
      const step = e.shiftKey ? 30 : 1;
      seekToFrame(Math.max(SCRUB_START, mainTimeline.frame - step), 0);
    }
  });

  window.addEventListener("resize", () => {
    resizeCanvas();
    render();
  });

  window.__H5_PLAYER = {
    seekToFrame,
    startPlayback,
    pausePlayback,
    setFpsMode,
    setQuality,
    setSpeed,
    triggerFullscreen,
    getState: () => ({
      frame: mainTimeline.frame + 1,
      subFrame: currentSubFrame,
      playing,
      unlockedFps,
      quality,
      cropNoSubtitles,
      scrubRange: [SCRUB_START + 1, SCRUB_END + 1],
    }),
  };

  // --- Boot from SWF Frame 1 (Preloader) -> transitions to Frame 3 (Title Screen) once loaded ---
  resizeCanvas();
  seekToFrame(0, 0); // Start on SWF Frame 1!
  requestAnimationFrame(tick);

  Promise.all([loadBitmaps(), audioEngine.preload()]).then(() => {
    // Only auto-advance from Preloader Frame 1 -> Title Screen Frame 3 if user hasn't already seeked/played
    if (mainTimeline.frame === 0 && !playing) {
      seekToFrame(2, 0);
    }
  });
})();
