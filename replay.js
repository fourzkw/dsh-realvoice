(() => {
  'use strict';
  const D = DATA, M = D.meta;
  const DURATION = M.duration;
  const FPS = M.fps;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const EV = D.events.slice().sort((a, b) => a.time - b.time);
  const EVMAP = Object.fromEntries(EV.map(e => [e.id, e]));
  const SEQ = D.seq.map(id => EVMAP[id]);
  const T_START = SEQ[0].modelT, T_END = SEQ[SEQ.length - 1].modelT;
  const video = $('sourceVideo');
  const F = { t: 0, filter: 'all', selected: null, activeId: null, focusKey: '', phase: '', playing: false, muted: false, overlay: true, segKey: '' };

  // ---------- Small helpers ----------
  function fmtTime(t) {
    t = Math.max(0, t);
    const m = Math.floor(t / 60), s = t - m * 60;
    return String(m).padStart(2, '0') + ':' + s.toFixed(3).padStart(6, '0');
  }
  function sgn(v, n = 2) { return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(n); }
  function clampTime(t) { return clamp(t, 0, DURATION); }
  function rawPxAt(t) {
    const vp = D.pxFrames;
    if (t <= 0) {
      for (let i = 0; i < vp.length; i++) if (vp[i]) return { x: vp[i][0], y: vp[i][1] };
    }
    const f = clamp(t * FPS, 0, vp.length - 1);
    let i = Math.floor(f);
    let a = i, b = Math.min(vp.length - 1, i + 1);
    // Linear interpolation between valid detections around t.
    let i0 = i, i1 = i + 1;
    let p0 = vp[i0], p1 = vp[i1];
    if (!p0) { for (let j = i - 1; j >= 0; j--) if (vp[j]) { p0 = vp[j]; i0 = j; break; } }
    if (!p1) { for (let j = i + 1; j < vp.length; j++) if (vp[j]) { p1 = vp[j]; i1 = j; break; } }
    if (!p0 && !p1) return null;
    if (!p0) return { x: p1[0], y: p1[1] };
    if (!p1) return { x: p0[0], y: p0[1] };
    const u = i1 === i0 ? 0 : clamp((f - i0) / (i1 - i0), 0, 1);
    return { x: p0[0] + (p1[0] - p0[0]) * u, y: p0[1] + (p1[1] - p0[1]) * u };
  }
  function modelAt(t) {
    const path = D.path;
    if (t < path[0].t || t > path[path.length - 1].t) return null;
    let lo = 0, hi = path.length - 1;
    while (hi - lo > 1) { const md = (lo + hi) >> 1; if (path[md].t <= t) lo = md; else hi = md; }
    const a = path[lo], b = path[hi], u = b.t === a.t ? 0 : clamp((t - a.t) / (b.t - a.t), 0, 1);
    const lerp = (k) => a[k] + (b[k] - a[k]) * u;
    return {
      x: lerp('x'), y: lerp('y'), z: Math.max(0, lerp('z')),
      px: [a.px[0] + (b.px[0] - a.px[0]) * u, a.px[1] + (b.px[1] - a.px[1]) * u], obs: a.obs && b.obs
    };
  }
  function focusAt(t) {
    let ne = null, nd = 0.16;
    for (const e of EV) { const d = Math.abs(e.time - t); if (d < nd) { nd = d; ne = e; } }
    if (ne) return { ev: ne, mode: 'now' };
    let passed = null;
    for (const e of EV) { if (e.time <= t + 0.002) passed = e; else break; }
    if (passed) return { ev: passed, mode: 'passed' };
    return { ev: EV[0], mode: 'next' };
  }
  function eventPx(ev) {
    if (D.points[ev.id] && D.points[ev.id].px) return D.points[ev.id].px;
    return rawPxAt(ev.time);
  }

  // ---------- Build derived geometry ----------
  const SEGS = [];
  for (let i = 0; i < SEQ.length - 1; i++) {
    const a = SEQ[i], b = SEQ[i + 1];
    const pts = D.path.filter(p => p.t >= a.modelT - 1e-6 && p.t <= b.modelT + 1e-6);
    if (pts.length > 1) SEGS.push({ a, b, pts });
  }
  const OBS_SEGS = [];
  for (let i = 0; i < D.pxFrames.length - 1; i++) {
    const a = D.pxFrames[i], b = D.pxFrames[i + 1];
    if (a && b) OBS_SEGS.push({ a, b, t: (i + 1) / FPS });
  }
  const GAPS = [];
  for (let i = 0; i < D.path.length - 1; i++) {
    const a = D.path[i], b = D.path[i + 1];
    if (!a.obs || !b.obs) GAPS.push({ a, b, t: b.t });
  }
  let modelPulse = 0;

  // Only one flight segment is ever drawn in the reconstruction views.
  // At a shared boundary the outgoing segment takes over, except at H17 where
  // the incoming final segment remains visible at the instant of contact.
  // 6 ms tolerance covers 24 fps frame snapping around audio-defined anchors.
  const SEG_TOL = 0.006;
  function activeSegIndex(t) {
    if (t < T_START - SEG_TOL || t > T_END + SEG_TOL) return -1;
    for (let i = 0; i < SEGS.length; i++) {
      if (t < SEGS[i].b.modelT - SEG_TOL) return i;
    }
    return SEGS.length - 1;
  }
  // Everything drawn as a trajectory comes from this one active segment.
  // Do not mix in earlier or later segments: past = elapsed part of the
  // current segment, future = remainder starting at the interpolated ball.
  function activeRoute(t) {
    const idx = activeSegIndex(t);
    if (idx < 0) return null;
    const sg = SEGS[idx], m = modelAt(t), past = [], future = [];
    for (const p of sg.pts) {
      if (p.t < t - 1e-6) past.push(p);
      else if (p.t > t + 1e-6) future.push(p);
    }
    if (m) {
      const cur = { t, x: m.x, y: m.y, z: m.z, px: m.px };
      past.push(cur);
      future.unshift(cur);
    }
    return { sg, m, past, future };
  }
  // Read-only diagnostic snapshot used by the browser regression check. It
  // reports exactly the active path state consumed by all three renderers.
  window.__tennisRouteSnapshot = function (t) {
    t = Number(t);
    const route = activeRoute(t);
    if (!route) return { active: false, t };
    const sg = route.sg, pts = sg.pts;
    const lo = pts[0].t, hi = pts[pts.length - 1].t, eps = 1e-6;
    const all = [...route.past, ...route.future];
    const elapsed = route.past.map(p => p.t), remaining = route.future.map(p => p.t);
    // A stored sample exactly at t is replaced by the interpolated current
    // point in both branches; count it so coverage can be checked exactly.
    const coincident = pts.filter(p => Math.abs(p.t - t) <= eps).length;
    return {
      active: true, t, segment: sg.a.id + '>' + sg.b.id, segTime: [lo, hi], segSamples: pts.length,
      pastSamples: route.past.length, futureSamples: route.future.length,
      pastTime: elapsed.length ? [elapsed[0], elapsed[elapsed.length - 1]] : null,
      futureTime: remaining.length ? [remaining[0], remaining[remaining.length - 1]] : null,
      current: route.m ? { t: route.m.t, x: route.m.x, y: route.m.y, z: route.m.z, px: route.m.px } : null,
      onlyThisSeg: all.every(p => p.t >= lo - eps && p.t <= hi + eps),
      pastElapsed: elapsed.every(v => v <= t + eps),
      futureRemaining: remaining.every(v => v >= t - eps),
      unionIsSingleSeg: route.past.length + route.future.length === pts.length - coincident + (route.m ? 2 : 0)
    };
  };

  // ---------- Initialize static UI ----------
  function initUI() {
    // range ticks
    $('scrubMarks').innerHTML = EV.map(e => `<span class="scrub-mark ${e.cls}" style="left:${(e.time / DURATION * 100).toFixed(3)}%"></span>`).join('');
    // timeline marks
    const marks = $('timelineMarks');
    const frag = document.createDocumentFragment();
    EV.forEach(e => {
      const b = document.createElement('button');
      b.className = 'tmark ' + e.cls;
      b.dataset.id = e.id;
      b.style.left = (e.time / DURATION * 100).toFixed(4) + '%';
      b.setAttribute('aria-label', `${e.id} ${e.kind} ${fmtTime(e.time)}`);
      b.title = `${e.id} · ${e.kind} · ${e.time.toFixed(4)} s\n${e.evidence}`;
      if (e.cls !== 'other') { const s = document.createElement('span'); s.textContent = e.id; b.appendChild(s); }
      b.addEventListener('click', ev => { ev.stopPropagation(); goToEvent(e.id); });
      frag.appendChild(b);
    });
    marks.appendChild(frag);
    // timeline grid + axis
    for (let k = 0; k <= 14; k++) {
      const g = document.createElement('div'); g.className = 'tl-gridline'; g.style.left = (k / 14 * 100) + '%'; $('timeline').insertBefore(g, $('playhead'));
    }
    let axis = '';
    for (let sec = 0; sec <= 28; sec += 2) axis += `<span class="taxis" style="left:${(sec / DURATION * 100).toFixed(3)}%;${sec === 0 ? 'transform:none' : sec === 28 ? 'transform:translateX(-100%)' : ''}">${sec}s</span>`;
    $('timelineAxis').innerHTML = axis;
    // event rows
    let rows = '';
    EV.forEach(e => {
      let title, sub;
      if (e.cls === 'hit') {
        title = `${e.kind} · ${e.player}`;
        sub = `音频峰 ${e.time.toFixed(3)} s → 模型接触 ${e.modelT.toFixed(3)} s · 高度 ${e.assumedZ.toFixed(2)} m（拟合）`;
      } else if (e.cls === 'bounce') {
        title = `落地反弹 · 模型落点 X ${sgn(e.xy[0])}, Y ${sgn(e.xy[1])} m`;
        sub = `音频峰 ${e.time.toFixed(3)} s → 拟合落地 ${e.modelT.toFixed(3)} s · 地面 Z=0（拟合）`;
      } else {
        title = e.originalCls ? `声学${e.originalCls === 'hit' ? '击球' : '落地'}候选 · 未纳入三维拟合` : '其他瞬态候选 · 疑似脚步 / 摩擦 / 环境';
        sub = `音频峰 ${e.time.toFixed(3)} s · 仅保留观测，不推断三维轨迹`;
      }
      rows += `<button class="event-row ${e.cls}" data-id="${e.id}" title="${e.evidence}"><span class="ev-badge">${e.id}</span><span class="ev-main"><span class="ev-title">${title}</span><span class="ev-sub">${sub}</span></span><span class="ev-time">${e.time.toFixed(3)}s</span></button>`;
    });
    $('eventList').innerHTML = rows;
    // table
    let tr = '';
    for (let i = 0; i < M.modeledHits; i++) {
      const e = EVMAP[`H${String(i).padStart(2, '0')}`], m = D.shotMetrics[e.id];
      if (!m) {
        tr += `<tr><td class="id-cell">${e.id}</td><td>${e.time.toFixed(3)} s · ${e.kind}</td><td colspan="8" class="muted">未纳入三维模型：仅保留音频峰，不外推位置或高度。</td></tr>`;
        continue;
      }
      const lands = (m.landings || []).map(q => `(${sgn(q[0])}, ${sgn(q[1])})`).join(' · ');
      const rbs = (m.reboundPeaks || []).map(q => q.toFixed(2)).join(' / ');
      tr += `<tr><td class="id-cell">${e.id}<span class="subtle" style="display:block">模型推演</span></td><td>${e.time.toFixed(3)} → ${m.contactModelTime.toFixed(3)} s<br><span class="subtle">音频峰 → 模型接触</span></td><td>${m.direction || '—'}</td><td>${sgn(m.hit[2])} m<br><span class="subtle">X ${sgn(m.hit[0])} · Y ${sgn(m.hit[1])}</span></td><td>≈ ${m.netHeight.toFixed(3)} m</td><td>${m.netClearance >= 0 ? '+' : ''}${m.netClearance.toFixed(3)} m${m.netClearance < 0 ? ' <span class="subtle">低于网顶</span>' : ''}</td><td>${sgn(m.hit[0])}, ${sgn(m.hit[1])}</td><td>${lands}</td><td>≈ ${rbs} m${(m.reboundPeaks || []).length > 1 ? '<br><span class="subtle">第 1 / 第 2 次反弹后</span>' : ''}</td><td>${m.flight.toFixed(3)} s</td></tr>`;
    }
    document.querySelector('#shotTable tbody').innerHTML = tr;
  }

  function layoutTimeline() {
    const w = $('timeline').clientWidth;
    const bs = EV.filter(e => e.cls === 'bounce');
    const last = [-999, -999];
    for (const e of bs) {
      const x = e.time / DURATION * w;
      let lane = (x - last[0] >= 33) ? 0 : ((x - last[1] >= 33) ? 1 : 0);
      const el = document.querySelector(`.tmark[data-id="${e.id}"]`);
      if (el) el.style.top = (76 + lane * 20) + 'px';
      last[lane] = x;
    }
    drawWave();
  }

  function drawWave() {
    const rect = $('timeline').getBoundingClientRect();
    if (rect.width < 5 || rect.height < 5) return;
    const c = $('waveCanvas'), dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(rect.width * dpr); c.height = Math.round(rect.height * dpr);
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
    const W = rect.width, H = rect.height, mid = H * 0.55, A = H * 0.29;
    const t = D.wave.times, en = D.wave.energy, n = en.length;
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const x = t[i] / DURATION * W, y = mid - en[i] * A; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    for (let i = n - 1; i >= 0; i--) { const x = t[i] / DURATION * W, y = mid + en[i] * A * 0.80; ctx.lineTo(x, y); }
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, 'rgba(81,135,173,.09)'); grad.addColorStop(.45, 'rgba(113,177,214,.22)'); grad.addColorStop(1, 'rgba(87,147,185,.10)');
    ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const x = t[i] / DURATION * W, y = mid - en[i] * A; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }
    ctx.strokeStyle = 'rgba(139,199,235,.40)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.strokeStyle = 'rgba(151,194,227,.12)'; ctx.lineWidth = 1; ctx.stroke();
  }

  // ---------- Canvas utilities ----------
  function fitCanvas(c) {
    const r = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(r.width)), H = Math.max(1, Math.round(r.height));
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    return { ctx, W, H };
  }
  function line(ctx, a, b) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  // ---------- Original video + optional reconstructed route overlay ----------
  function drawVideo(t) {
    const c = $('videoCanvas'), ctx = c.getContext('2d'), W = c.width, H = c.height;
    if (video.readyState >= 2) ctx.drawImage(video, 0, 0, W, H);
    else { ctx.fillStyle = '#030912'; ctx.fillRect(0, 0, W, H); return; }
    if (!F.overlay) return;
    drawVideoOverlay(ctx, W, H, t);
  }
  function drawVideoOverlay(ctx, W, H, t) {
    const route = activeRoute(t);
    if (!route) return;
    const sx = W / M.sourceWidth, sy = H / M.sourceHeight;
    ctx.save(); ctx.scale(sx, sy); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const m = route.m;
    // Dashed remainder of ONLY the current active segment.
    const future = route.future.map(p => p.px);
    if (future.length > 1) {
      ctx.save(); ctx.beginPath();
      future.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.setLineDash([12, 10]); ctx.strokeStyle = 'rgba(255,229,145,.48)'; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.restore();
    }
    // Solid elapsed portion of this same segment, with glow + bright centre.
    // Earlier segments are deliberately discarded at each node transition.
    const past = route.past.map(p => p.px);
    if (past.length > 1) {
      const trace = () => { ctx.beginPath(); past.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); };
      ctx.save(); ctx.shadowColor = 'rgba(255,198,46,.9)'; ctx.shadowBlur = 18; ctx.strokeStyle = 'rgba(255,196,38,.42)'; ctx.lineWidth = 10.5; trace(); ctx.stroke(); ctx.restore();
      ctx.save(); ctx.strokeStyle = '#ffd24a'; ctx.lineWidth = 4.3; trace(); ctx.stroke(); ctx.restore();
      ctx.save(); ctx.strokeStyle = 'rgba(255,249,214,.88)'; ctx.lineWidth = 1.45; trace(); ctx.stroke(); ctx.restore();
    }
    // Highlighted current reconstructed ball position.
    if (m) {
      const x = m.px[0], y = m.px[1], ph = (performance.now() % 1200) / 1200;
      ctx.save();
      ctx.strokeStyle = `rgba(255,241,169,${(0.92 * (1 - ph)).toFixed(3)})`; ctx.lineWidth = 3.0;
      ctx.beginPath(); ctx.arc(x, y, 15 + ph * 22, 0, Math.PI * 2); ctx.stroke();
      ctx.shadowColor = 'rgba(255,201,48,.95)'; ctx.shadowBlur = 22; ctx.fillStyle = '#fff2a6';
      ctx.beginPath(); ctx.arc(x, y, 8.3, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.strokeStyle = '#ffd650'; ctx.lineWidth = 3.0; ctx.beginPath(); ctx.arc(x, y, 10.8, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }
  function drawNoSegment(ctx, W, H, msg, yFrac = 0.43) {
    ctx.save();
    ctx.font = '600 11px "Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const tw = Math.min(W - 28, ctx.measureText(msg).width), bx = (W - tw) / 2 - 12, by = Math.min(H - 36, H * yFrac), bw = tw + 24, bh = 29;
    roundRect(ctx, bx, by, bw, bh, 14.5); ctx.fillStyle = 'rgba(5,17,30,.76)'; ctx.fill();
    ctx.strokeStyle = 'rgba(126,164,196,.24)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#a8bfd3'; ctx.fillText(msg, W / 2, by + bh / 2 + .5);
    ctx.restore();
  }

  // ---------- Route drawing (one active segment only) ----------
  function splitRoute(ctx, route, mapper, opts) {
    if (!route) return;
    ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // Dashed remainder of the active segment, beginning at current position.
    if (route.future.length > 1) {
      ctx.beginPath();
      route.future.forEach((q, i) => { const p = mapper(q); if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.strokeStyle = opts.futureColor; ctx.lineWidth = opts.futureWidth; if (opts.futureDash) ctx.setLineDash(opts.futureDash); ctx.stroke(); ctx.setLineDash([]);
    }
    // Solid elapsed prefix of the same segment.
    if (route.past.length > 1) {
      ctx.beginPath();
      route.past.forEach((q, i) => { const p = mapper(q); if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.save(); ctx.shadowColor = opts.glow || 'rgba(255,200,38,.55)'; ctx.shadowBlur = opts.glowBlur == null ? 6 : opts.glowBlur; ctx.strokeStyle = opts.pastGlow || 'rgba(255,200,38,.22)'; ctx.lineWidth = opts.pastWidth + 4.4; ctx.stroke(); ctx.restore();
      ctx.strokeStyle = opts.pastColor; ctx.lineWidth = opts.pastWidth; ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Top view ----------
  function drawTop(t) {
    const c = $('topCanvas'), { ctx, W, H } = fitCanvas(c); if (W < 20 || H < 20) return;
    const xHalf = 7.15, yMin = -15.3, yMax = 17.2, padL = 26, padR = 24, padT = 23, padB = 26;
    const s = Math.min((W - padL - padR) / (yMax - yMin), (H - padT - padB) / (2 * xHalf));
    const ox = padL + ((W - padL - padR) - (yMax - yMin) * s) / 2;
    const oy = padT + ((H - padT - padB) - 2 * xHalf * s) / 2;
    const mp = (x, y) => [ox + (y - yMin) * s, oy + (x + xHalf) * s];
    const route = activeRoute(t), sg = route ? route.sg : null;
    const segIds = new Set(sg ? [sg.a.id, sg.b.id] : []);
    ctx.save();
    // court glow + surface
    const a = mp(-5.485, -11.885), b = mp(5.485, 11.885);
    ctx.save(); ctx.shadowColor = 'rgba(24,146,199,.28)'; ctx.shadowBlur = 22; roundRect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], 3); ctx.fillStyle = '#0e5478'; ctx.fill(); ctx.restore();
    const grad = ctx.createLinearGradient(0, a[1], 0, b[1]); grad.addColorStop(0, '#1777a0'); grad.addColorStop(.5, '#14688f'); grad.addColorStop(1, '#0c4c70');
    roundRect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], 2); ctx.fillStyle = grad; ctx.fill();
    // faint court texture stripes
    ctx.save(); roundRect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], 2); ctx.clip(); ctx.strokeStyle = 'rgba(206,237,255,.035)'; ctx.lineWidth = 1;
    for (let yy = -11; yy <= 11; yy += 1.4) line(ctx, mp(-5.5, yy), mp(5.5, yy)); ctx.restore();
    // court lines
    ctx.strokeStyle = 'rgba(215,242,255,.92)'; ctx.lineWidth = Math.max(1.2, s * .105); ctx.lineJoin = 'miter';
    ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    ctx.lineWidth = Math.max(1.1, s * .09);
    line(ctx, mp(-4.115, -11.885), mp(-4.115, 11.885)); line(ctx, mp(4.115, -11.885), mp(4.115, 11.885));
    line(ctx, mp(-4.115, -6.4), mp(4.115, -6.4)); line(ctx, mp(-4.115, 6.4), mp(4.115, 6.4));
    line(ctx, mp(0, -6.4), mp(0, 6.4));
    line(ctx, mp(0, -11.885), mp(0, -11.58)); line(ctx, mp(0, 11.885), mp(0, 11.58));
    // net
    ctx.save(); ctx.strokeStyle = 'rgba(225,244,255,.56)'; ctx.lineWidth = 1.7; ctx.setLineDash([4, 3]); line(ctx, mp(-5.485, 0), mp(5.485, 0)); ctx.setLineDash([]); ctx.restore();
    const np = mp(-5.485, 0), np2 = mp(5.485, 0);
    ctx.fillStyle = 'rgba(208,240,255,.75)'; ctx.beginPath(); ctx.arc(np[0], np[1], 2.1, 0, Math.PI * 2); ctx.arc(np2[0], np2[1], 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(214,238,255,.67)'; ctx.font = '600 10px "Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.fillText('球  网', (np[0] + np2[0]) / 2, oy - 8);

    // Ground XY of the current active segment only. Gold solid = elapsed in
    // this segment; faint dashed = its own remainder. No other segments or
    // historical accumulation are drawn.
    splitRoute(ctx, route, p => mp(p.x, p.y), { pastColor: '#ffd650', pastWidth: 2.55, pastGlow: 'rgba(255,194,38,.22)', glowBlur: 6, futureColor: 'rgba(255,216,93,.36)', futureWidth: 1.45, futureDash: [5, 4] });
    for (const e of EV) {
      if (!segIds.has(e.id)) continue;
      if (e.cls === 'bounce') {
        const p = mp(e.xy[0], e.xy[1]), passed = e.modelT <= t + SEG_TOL;
        const active = sg && (sg.a === e || sg.b === e);
        ctx.save(); ctx.strokeStyle = passed ? '#d7f7ff' : 'rgba(167,230,252,.55)'; ctx.lineWidth = active ? 2.8 : (passed ? 2.1 : 1.45);
        ctx.shadowColor = '#56cdf2'; ctx.shadowBlur = passed ? 12 : 4;
        ctx.beginPath(); ctx.arc(p[0], p[1], active ? 6.0 : 4.5, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(6,31,49,.8)'; ctx.beginPath(); ctx.arc(p[0], p[1], 2.3, 0, Math.PI * 2); ctx.fill(); ctx.restore();
        const below = e.xy[0] > 0;
        ctx.font = '600 8.5px "Cascadia Mono","Consolas",monospace'; ctx.textAlign = 'left'; ctx.lineWidth = 2.2; ctx.strokeStyle = 'rgba(4,15,26,.9)'; ctx.fillStyle = passed ? 'rgba(193,244,255,.95)' : 'rgba(164,216,237,.58)';
        const tx = p[0] + 7, ty = p[1] + (below ? 14 : -6);
        ctx.strokeText(e.id, tx, ty); ctx.fillText(e.id, tx, ty);
      } else if (e.cls === 'hit') {
        const i = SEQ.indexOf(e), pt = D.points[e.id], p = mp(pt.x, pt.y), passed = e.modelT <= t + SEG_TOL;
        ctx.save(); ctx.globalAlpha = passed ? 1 : .55; ctx.translate(p[0], p[1]); ctx.rotate(Math.PI / 4); ctx.shadowColor = 'rgba(255,211,71,.75)'; ctx.shadowBlur = passed ? 11 : 4; ctx.fillStyle = '#fff4b8'; ctx.fillRect(-3.6, -3.6, 7.2, 7.2); ctx.restore();
        ctx.save(); ctx.globalAlpha = passed ? .75 : .38; ctx.strokeStyle = 'rgba(23,32,39,.7)'; ctx.lineWidth = .9; ctx.translate(p[0], p[1]); ctx.rotate(Math.PI / 4); ctx.strokeRect(-3.6, -3.6, 7.2, 7.2); ctx.restore();
        ctx.font = '600 8.5px "Cascadia Mono","Consolas",monospace'; ctx.textAlign = 'left'; ctx.lineWidth = 2.3; ctx.strokeStyle = passed ? 'rgba(4,15,26,.92)' : 'rgba(4,15,26,.7)'; ctx.fillStyle = passed ? '#fff8d0' : 'rgba(255,238,180,.60)';
        const above = e.id === 'H00' ? false : i % 2 === 1;
        const tx = p[0] + 7, ty = p[1] + (above ? -6 : 13);
        ctx.strokeText(e.id, tx, ty); ctx.fillText(e.id, tx, ty);
      }
    }
    const m = route ? route.m : null;
    if (m) {
      const p = mp(m.x, m.y), ph = (performance.now() % 1000) / 1000;
      ctx.save(); ctx.strokeStyle = `rgba(255,241,169,${1 - ph})`; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(p[0], p[1], 8 + ph * 10, 0, Math.PI * 2); ctx.stroke();
      ctx.shadowColor = '#ffd24a'; ctx.shadowBlur = 14; ctx.fillStyle = '#fff0a0'; ctx.beginPath(); ctx.arc(p[0], p[1], 5.8, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.strokeStyle = '#ffd650'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(p[0], p[1], 6.6, 0, Math.PI * 2); ctx.stroke();
    } else if (!route) {
      drawNoSegment(ctx, W, H, t < T_START ? '点击播放，查看发球轨迹' : '轨迹拟合在 H16 结束', 0.43);
    }
    // axis hints
    ctx.font = '10.5px "Segoe UI",sans-serif'; ctx.fillStyle = 'rgba(142,174,201,.7)'; ctx.textAlign='left'; ctx.fillText('← 近端 · 粉衣', Math.max(7, ox), H - 7); ctx.textAlign='right'; ctx.fillText('远端 · 白衣 →', W - 8, H - 7);
    ctx.textAlign='right'; ctx.fillStyle='rgba(144,175,198,.9)'; ctx.font='10px "Segoe UI",sans-serif'; ctx.fillText('俯视 · 平面投影', W - 10, 15);
    ctx.restore();
  }

  // ---------- Side view ----------
  function drawSide(t) {
    const c = $('sideCanvas'), { ctx, W, H } = fitCanvas(c); if (W < 20 || H < 20) return;
    const yMin = -15.3, yMax = 17.2, zMax = 3.15, padL = 41, padR = 18, padT = 22, padB = 34;
    const sY = (W - padL - padR) / (yMax - yMin), sZ = (H - padT - padB) / zMax;
    const ox = padL, ground = H - padB;
    const mp = (y, z) => [ox + (y - yMin) * sY, ground - z * sZ];
    const route = activeRoute(t), sg = route ? route.sg : null;
    const segIds = new Set(sg ? [sg.a.id, sg.b.id] : []);
    ctx.save();
    // height grid
    ctx.font = '9.5px "Cascadia Mono","Consolas",monospace'; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    for (let k = 0; k <= 6; k++) {
      const z = k * 0.5, p = mp(yMin, z);
      ctx.beginPath(); ctx.moveTo(ox, p[1]); ctx.lineTo(W - padR, p[1]); ctx.strokeStyle = k === 0 ? 'rgba(167,205,235,.26)' : 'rgba(141,179,214,.095)'; ctx.lineWidth = 1; if (k !== 0) ctx.setLineDash([2, 5]); ctx.stroke(); ctx.setLineDash([]);
      if (k % 2 === 0) { ctx.fillStyle = '#6f889e'; ctx.fillText((z).toFixed(0) + ' m', ox - 7, p[1] + .3); }
    }
    // baseline/service ticks & labels
    const marks = [{ y: -11.885, lab: '近端底线', big: true }, { y: -6.4, lab: '发球线', big: false }, { y: 0, lab: '球网', big: true }, { y: 6.4, lab: '发球线', big: false }, { y: 11.885, lab: '远端底线', big: true }];
    ctx.textBaseline = 'alphabetic';
    for (const m of marks) {
      const x = mp(m.y, 0)[0];
      ctx.beginPath(); ctx.moveTo(x, ground - 4); ctx.lineTo(x, ground + (m.big ? 6 : 3)); ctx.strokeStyle = m.big ? 'rgba(152,198,233,.5)' : 'rgba(123,162,194,.28)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.font = (m.big ? '9.5px ' : '9px ') + '"Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = m.y === 0 ? '#a6d8f1' : '#688198'; ctx.fillText(m.lab, x, H - 10);
    }
    // court surface plane
    const leftBase = mp(-11.885, 0)[0], rightBase = mp(11.885, 0)[0];
    ctx.fillStyle = 'rgba(26,112,153,.22)'; ctx.fillRect(leftBase, ground - 3, rightBase - leftBase, 3);
    // net 1.07 m
    const nx = mp(0, 0)[0], ntop = mp(0, 1.07)[1];
    const ng = ctx.createLinearGradient(0, ntop, 0, ground); ng.addColorStop(0, 'rgba(203,236,255,.28)'); ng.addColorStop(1, 'rgba(146,208,241,.07)'); ctx.fillStyle = ng; ctx.fillRect(nx - 2.0, ntop, 4, ground - ntop);
    ctx.strokeStyle = 'rgba(207,238,255,.9)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(nx, ntop); ctx.lineTo(nx, ground); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(nx - 2, ntop); ctx.lineTo(nx + 2, ntop); ctx.strokeStyle = '#d8f1ff'; ctx.lineWidth = 2.3; ctx.stroke();
    for (let yy = ntop + 7; yy < ground - 2; yy += 10) { ctx.beginPath(); ctx.moveTo(nx - 2, yy); ctx.lineTo(nx + 2, yy); ctx.strokeStyle = 'rgba(205,234,251,.25)'; ctx.lineWidth = .8; ctx.stroke(); }
    ctx.font = '600 10px "Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#b9e4fa'; ctx.fillText('1.07 m', nx + 24, ntop + 14);
    // Net-plane tick for the current outgoing segment only (hit → first
    // bounce). Rebound/other segments do not carry a second crossing tick.
    const activeNet = sg && sg.a.cls === 'hit' ? D.shotMetrics[sg.a.id] : null;
    if (activeNet) {
      const yy = mp(0, activeNet.netHeight)[1];
      ctx.save(); ctx.globalAlpha = 1; ctx.strokeStyle = activeNet.netClearance >= 0 ? '#78efd1' : '#ff8d8d';
      ctx.lineWidth = 2.0; ctx.beginPath(); ctx.moveTo(nx - 4.5, yy); ctx.lineTo(nx + 4.5, yy); ctx.stroke(); ctx.restore();
    }
    // Only the active segment's depth–height curve is projected.
    splitRoute(ctx, route, p => mp(p.y, p.z), { pastColor: '#ffd650', pastWidth: 2.1, pastGlow: 'rgba(255,194,38,.22)', glowBlur: 5, futureColor: 'rgba(255,216,93,.32)', futureWidth: 1.15, futureDash: [5, 4] });
    for (const e of EV) {
      if (!segIds.has(e.id)) continue;
      if (e.cls === 'bounce') {
        const p = mp(e.xy[1], 0.0), passed = e.modelT <= t + SEG_TOL;
        ctx.save(); ctx.globalAlpha = passed ? 1 : .60; ctx.strokeStyle = '#d8f7ff'; ctx.lineWidth = passed ? 1.8 : 1.25; ctx.shadowColor = '#5cd0f3'; ctx.shadowBlur = passed ? 8 : 2;
        ctx.beginPath(); ctx.arc(p[0], p[1] - .6, passed ? 3.1 : 2.3, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
    }
    for (const e of EV) {
      if (!segIds.has(e.id)) continue;
      if (e.cls !== 'hit') continue;
      const i = SEQ.indexOf(e), pt = D.points[e.id], p = mp(pt.y, pt.z), passed = e.modelT <= t + SEG_TOL;
      ctx.save(); ctx.globalAlpha = passed ? 1 : .55; ctx.shadowColor = 'rgba(255,211,71,.7)'; ctx.shadowBlur = passed ? 9 : 3; ctx.fillStyle = '#fff5bd'; ctx.beginPath(); ctx.arc(p[0], p[1], passed ? 3.6 : 2.7, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.font = '600 8px "Cascadia Mono","Consolas",monospace'; ctx.textAlign = 'center'; ctx.lineWidth = 2.1; ctx.strokeStyle = 'rgba(4,15,26,.9)'; ctx.fillStyle = passed ? '#fff8d2' : 'rgba(255,238,180,.57)';
      const ty = p[1] + ((i % 2) ? -7 : 11); ctx.strokeText(e.id, p[0], ty); ctx.fillText(e.id, p[0], ty);
    }
    const m = route ? route.m : null;
    if (m) {
      const p = mp(m.y, m.z), ph = (performance.now() % 1000) / 1000;
      ctx.save(); ctx.strokeStyle = `rgba(255,241,169,${1 - ph})`; ctx.lineWidth = 1.25; ctx.beginPath(); ctx.arc(p[0], p[1], 7 + ph * 9, 0, Math.PI * 2); ctx.stroke();
      ctx.shadowColor = '#ffd24a'; ctx.shadowBlur = 14; ctx.fillStyle = '#fff0a0'; ctx.beginPath(); ctx.arc(p[0], p[1], 5.0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      ctx.strokeStyle = '#ffd650'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(p[0], p[1], 5.8, 0, Math.PI * 2); ctx.stroke();
    } else if (!route) {
      drawNoSegment(ctx, W, H, t < T_START ? '点击播放，查看发球轨迹' : '轨迹拟合在 H16 结束', 0.30);
    }
    ctx.font = '9.5px "Segoe UI",sans-serif'; ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(139,163,184,.86)'; ctx.fillText('高度为拟合估计', W - 9, 14);
    ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(139,170,193,.86)'; ctx.fillText('过网位置 · 青色高于网带，红色低于网带', 9, 14);
    ctx.restore();
  }

  // ---------- Time UI ----------
  function getPhase(t) {
    if (t < T_START) return 'before';
    if (t > T_END) return 'after';
    return 'inside';
  }
  function nowEventHTML(ev, mode) {
    const state = mode === 'now' ? '正在经过' : mode === 'passed' ? '上一节点' : '下一节点';
    let meta = '', text = ev.evidence;
    if (ev.cls === 'hit') {
      meta = `<span>${ev.player}</span><span>音频峰 <b>${ev.time.toFixed(4)} s</b></span><span>模型接触 <b>${ev.modelT.toFixed(3)} s</b></span><span>拟合 Z <b>${ev.assumedZ.toFixed(2)} m</b></span>`;
    } else if (ev.cls === 'bounce') {
      meta = `<span>模型落点 <b>X ${sgn(ev.xy[0])} m</b></span><span><b>Y ${sgn(ev.xy[1])} m</b></span><span>音频峰 <b>${ev.time.toFixed(4)} s</b></span><span>拟合落地 <b>${ev.modelT.toFixed(3)} s</b></span>`;
    } else {
      const a = ev.audio || {};
      meta = `<span>音频峰 <b>${ev.time.toFixed(4)} s</b></span><span>低频 <b>${a.low ?? '—'} dB</b></span><span>高频 <b>${a.hi ?? '—'} dB</b></span>`;
    }
    return `<div class="ne-top"><span class="ne-id">${ev.id}</span><span class="ne-kind">${ev.kind}</span><span class="ne-state">${state}</span></div><div class="ne-meta">${meta}</div><p class="ne-text">${text}</p>`;
  }
  function updateSegmentUI(t) {
    const idx = activeSegIndex(t), sg = idx >= 0 ? SEGS[idx] : null;
    const key = idx + '|' + (sg ? sg.a.id + '>' + sg.b.id : (t < T_START ? 'before' : 'after'));
    if (key === F.segKey) return;
    F.segKey = key;
    const label = sg ? `当前 ${sg.a.id} → ${sg.b.id} · 仅此段` : (t < T_START ? '等待发球 H00' : '模型至 H16 完成 · 无后续轨迹');
    $('topSegTag').textContent = label; $('sideSegTag').textContent = label;
    $('topSegTag').title = $('sideSegTag').title = sg ? `仅显示当前段 ${sg.a.id} → ${sg.b.id}；不叠加其他历史或未来段` : '当前无活动段，不预显完整球路';
    $('topCanvas').setAttribute('aria-label', sg ? `球场俯视图，仅显示当前段 ${sg.a.id} 到 ${sg.b.id} 的路径和端点；不叠加其他段` : '球场俯视图，当前无活动段，不显示其他历史轨迹');
    $('sideCanvas').setAttribute('aria-label', sg ? `球场侧视图，仅显示当前段 ${sg.a.id} 到 ${sg.b.id} 的弧线、端点和当前球心；不叠加其他段` : '球场侧视图，当前无活动段，不显示其他历史轨迹');
  }
  function applyOverlayUI(redraw) {
    const on = !!F.overlay;
    $('overlayToggle').setAttribute('aria-checked', String(on));
    $('overlayToggle').title = on ? '关闭：隐藏原片上的当前段球路与位置高亮，查看纯净原始视频' : '开启：只叠加当前段金色已走球路、该段剩余虚线预览与当前位置高亮';
    $('videoStage').classList.toggle('overlay-on', on);
    $('overlayLegend').setAttribute('aria-hidden', String(!on));
    $('videoModeTitle').textContent = '原片回放';
    $('videoModePill').innerHTML = on ? '<span class="dot"></span>叠加：仅当前段' : '<span class="dot"></span>纯净原片';
    $('videoCanvas').setAttribute('aria-label', on ? '原始视频画面，只叠加当前段金色已走球路、该段剩余虚线预览与当前位置高亮，不累积历史轨迹' : '原始视频画面，当前未叠加任何轨迹');
    if (redraw) drawVideo(F.t);
  }
  function updateTimeUI(t) {
    t = clampTime(t);
    const txt = fmtTime(t);
    $('curTime').textContent = txt; $('heroTime').textContent = txt;
    const fi = Math.floor(clamp(t * FPS, 0, 9999)) + 1;
    const fstr = String(fi).padStart(4, '0'); $('frameNo').textContent = fstr; $('frameTag').textContent = 'FRAME ' + fstr;
    $('scrubber').value = t.toFixed(3); $('scrubber').style.setProperty('--pct', (t / DURATION * 100).toFixed(3) + '%');
    $('playhead').style.left = (t / DURATION * 100).toFixed(4) + '%';
    $('playhead').style.display = (t <= DURATION + .001) ? 'block' : 'none';
    if (!video.paused && !F.browsing) followTimeline(t);
    const focus = focusAt(t), key = focus.ev.id + '|' + focus.mode;
    if (key !== F.focusKey) {
      F.focusKey = key;
      const card = $('nowEvent'); card.className = 'now-event ' + focus.ev.cls + ' ' + focus.mode; card.innerHTML = nowEventHTML(focus.ev, focus.mode);
      $('controlEvent').textContent = focus.mode === 'now' ? `当前节点 ${focus.ev.id} · ${focus.ev.kind} · 点击播放继续` : focus.mode === 'passed' ? `上一节点 ${focus.ev.id} · ${focus.ev.kind}` : `下一节点 ${focus.ev.id} · ${focus.ev.kind} · ${fmtTime(focus.ev.time)}`;
    }
    const activeId = (focus.mode === 'now') ? focus.ev.id : (F.selected || null);
    if (activeId !== F.activeId) {
      document.querySelectorAll('.tmark.active,.event-row.active').forEach(el => el.classList.remove('active'));
      if (activeId) {
        const mt = document.querySelector(`.tmark[data-id="${activeId}"]`); if (mt) mt.classList.add('active');
        const mr = document.querySelector(`.event-row[data-id="${activeId}"]`); if (mr) mr.classList.add('active');
      }
      F.activeId = activeId;
    }
    updateSegmentUI(t);
    const m = modelAt(t), phase = getPhase(t);
    if (m) { $('cx').textContent = sgn(m.x); $('cy').textContent = sgn(m.y); $('cz').textContent = m.z.toFixed(2); }
    else { $('cx').textContent = '—'; $('cy').textContent = '—'; $('cz').textContent = '—'; }
    if (phase !== F.phase) {
      F.phase = phase;
      $('coordNote').textContent = phase === 'inside' ? '原点：网带中点地面；X→画面右，Y→远端白衣；X/Y/Z 为拟合情景，不是直接测量。' : phase === 'before' ? '第一个拟合节点是发球 H00。点播放或下一节点即可查看。' : 'H16 后：模型到此结束；H17 / B20 仅是未纳入拟合的声学候选。';
    }
  }
  function updatePlayState() {
    const playing = !video.paused;
    F.playing = playing;
    $('playIcon').innerHTML = playing ? '<path d="M7 5h3v14H7zm7 0h3v14h-3z"/>' : '<path d="M8 5v14l11-7z"/>';
    $('playBtn').setAttribute('aria-label', playing ? '暂停' : '播放');
    $('playStatePill').innerHTML = playing ? '<span class="dot"></span>播放中' : '<span class="dot" style="background:#7a91a8;box-shadow:none"></span>已暂停';
  }
  function drawAll(t) { drawVideo(t); drawTop(t); drawSide(t); }

  // ---------- Playback controls ----------
  function seekTo(t, pause = true, eventId = null) {
    t = clampTime(t);
    if (pause && !video.paused) video.pause();
    F.selected = eventId;
    try { video.currentTime = t; } catch (e) {}
    F.t = t; updateTimeUI(t); drawAll(t); updatePlayState();
  }
  function followTimeline(t) {
    const scroller = $('timelineScroll');
    const max = scroller.scrollWidth - scroller.clientWidth;
    if (max <= 0) return;
    const x = $('timeline').offsetLeft + $('timeline').clientWidth * t / DURATION;
    const local = x - scroller.scrollLeft;
    if (local < 18 || local > scroller.clientWidth - 18) {
      scroller.scrollLeft = clamp(x - scroller.clientWidth / 2, 0, max);
    }
  }
  function goToEvent(id) {
    const e = EVMAP[id]; if (!e) return;
    seekTo(e.time, true, id);
    followTimeline(e.time);
    const player = $('videoStage');
    const rect = player.getBoundingClientRect();
    if (rect.bottom < 60 || rect.top > innerHeight - 60) {
      player.closest('.video-panel').scrollIntoView({block:'start'});
    }
  }
  function togglePlay() {
    if (video.paused) {
      if (video.currentTime >= DURATION - 0.025) video.currentTime = 0;
      F.selected = null;
      F.browsing = false;
      const pr = video.play(); if (pr && pr.catch) pr.catch(err => { $('controlEvent').textContent = '浏览器阻止了播放：' + err.message; });
    } else video.pause();
  }
  function jump(dir) {
    let target = null;
    if (dir < 0) { for (let i = EV.length - 1; i >= 0; i--) if (EV[i].time < F.t - 0.035) { target = EV[i]; break; } }
    else { for (let i = 0; i < EV.length; i++) if (EV[i].time > F.t + 0.035) { target = EV[i]; break; } }
    if (target) goToEvent(target.id);
  }
  function applyFilter(f) {
    F.filter = f;
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === f));
    document.querySelectorAll('.tmark').forEach(el => { const e = EVMAP[el.dataset.id]; el.classList.toggle('dim', f !== 'all' && e.cls !== f); });
    document.querySelectorAll('.event-row').forEach(el => { const e = EVMAP[el.dataset.id]; el.classList.toggle('hide', f !== 'all' && e.cls !== f); });
    const n = f === 'all' ? EV.length : EV.filter(e => e.cls === f).length; $('listCount').textContent = n;
  }

  function bindEvents() {
    const loader = $('videoLoader');
    let loadingTimer;
    function showBuffering() {
      clearTimeout(loadingTimer);
      loadingTimer = setTimeout(() => {
        if (video.error || (!video.seeking && video.readyState >= 3)) return;
        loader.querySelector('span').textContent = video.seeking
          ? '正在载入 ' + fmtTime(video.currentTime) + ' 附近的画面…'
          : '正在缓冲原片…';
        loader.classList.remove('ready');
      }, 200);
    }
    function hideBuffering() {
      if (video.error || video.seeking || video.readyState < 2) return;
      clearTimeout(loadingTimer);
      loader.classList.add('ready');
    }
    video.addEventListener('seeking', showBuffering);
    video.addEventListener('waiting', showBuffering);
    video.addEventListener('seeked', hideBuffering);
    video.addEventListener('canplay', hideBuffering);
    video.addEventListener('playing', hideBuffering);
    const loaded = () => {
      hideBuffering();
      F.t = clampTime(video.currentTime || 0);
      updateTimeUI(F.t); drawAll(F.t);
    };
    video.addEventListener('loadeddata', loaded);
    video.addEventListener('ended', () => {
      F.t = DURATION; updateTimeUI(F.t); updatePlayState(); drawAll(F.t);
    });
    video.addEventListener('seeked', () => { if (!video.paused) return; const t = video.currentTime; if (t <= DURATION + .03) { F.t = t; updateTimeUI(t); drawAll(t); } });
    video.addEventListener('play', () => { F.phase = ''; updatePlayState(); cancelAnimationFrame(F.tick); F.tick = requestAnimationFrame(loop); });
    video.addEventListener('pause', () => { updatePlayState(); F.t = clampTime(video.currentTime); updateTimeUI(F.t); drawAll(F.t); });
    const showError = () => {
      clearTimeout(loadingTimer);
      loader.classList.remove('ready');
      loader.innerHTML = '<span>无法加载原片。请刷新页面重试，或 <a href="./rally.mp4">直接查看视频</a>。</span>';
    };
    video.addEventListener('error', showError);
    if (video.error) showError();
    else if (video.readyState >= 2) loaded();
    $('playBtn').addEventListener('click', togglePlay);
    $('videoStage').addEventListener('click', e => {
      if (!e.target.closest('a')) togglePlay();
    });
    $('videoStage').addEventListener('keydown', e => {
      if (e.target === e.currentTarget && e.key === 'Enter') {
        e.preventDefault(); togglePlay();
      }
    });
    $('prevEvent').addEventListener('click', () => jump(-1));
    $('nextEvent').addEventListener('click', () => jump(1));
    $('speed').addEventListener('change', e => { video.playbackRate = parseFloat(e.target.value); });
    $('overlayToggle').addEventListener('click', () => { F.overlay = !F.overlay; applyOverlayUI(true); });
    $('muteBtn').addEventListener('click', () => { video.muted = !video.muted; $('muteBtn').textContent = video.muted ? '原片声音：关' : '原片声音：开'; $('muteBtn').classList.toggle('off', video.muted); });
    $('scrubber').addEventListener('input', e => { const t = clampTime(parseFloat(e.target.value)); F.selected = null; F.t = t; try { video.currentTime = t; } catch (err) {} updateTimeUI(t); drawAll(t); });
    $('scrubber').addEventListener('change', e => { F.selected = null; });
    const browsing = () => {
      F.browsing = true; clearTimeout(F.resumeTracking);
      F.resumeTracking = setTimeout(() => { F.browsing = false; }, 2800);
    };
    $('timelineScroll').addEventListener('touchstart', browsing, { passive: true });
    $('timelineScroll').addEventListener('wheel', browsing, { passive: true });
    $('timeline').addEventListener('click', e => {
      if (e.target.closest('.tmark')) return;
      const r = e.currentTarget.getBoundingClientRect(), u = clamp((e.clientX - r.left) / r.width, 0, 1); seekTo(u * DURATION, true, null);
    });
    $('eventList').addEventListener('click', e => { const b = e.target.closest('.event-row'); if (b) goToEvent(b.dataset.id); });
    $('filters').addEventListener('click', e => { const b = e.target.closest('.filter-btn'); if (b) applyFilter(b.dataset.filter); });
    window.addEventListener('resize', () => { clearTimeout(window.__tlResize); window.__tlResize = setTimeout(() => { layoutTimeline(); drawAll(F.t); }, 90); });
    document.addEventListener('keydown', e => {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || ['INPUT', 'SELECT', 'BUTTON', 'A', 'SUMMARY'].includes(tag)) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); jump(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); jump(1); }
    });
  }

  function loop() {
    if (!video.paused) {
      const t = video.currentTime || 0;
      if (t >= DURATION - 0.003) { video.pause(); F.t = DURATION; updateTimeUI(DURATION); drawAll(DURATION); }
      else { F.t = t; updateTimeUI(t); drawAll(t); }
      if (!video.paused) F.tick = requestAnimationFrame(loop);
    }
  }

  initUI();
  bindEvents();
  layoutTimeline();
  applyOverlayUI(false); updateTimeUI(F.t); updatePlayState(); drawAll(F.t);
})();
