// Canvas charts. No plotting library: the shapes here are specific enough
// (a diverging wind band sharing an axis with a terrain profile) that a
// general-purpose one would need more configuring than drawing.

import { windColour, precipColour } from './format.js';
import { palette, inkAlpha } from '../../lib/palette.js';
import { windToBearing } from './geo.js';

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, rect.width);
  const h = Math.max(120, rect.height);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

// Light only, to match the rest of the app. See the note in tokens.css: a dark
// theme here needs its own re-stepped values, not an inversion of these.
function themeColours() {
  return {
    ink: palette.text,
    muted: palette.quiet,
    grid: inkAlpha(0.08),
    terrain: inkAlpha(0.11),
    axis: inkAlpha(0.30),
  };
}

// Headwind band over a terrain profile, sharing one distance axis. This is the
// chart that answers "is this ride going to hurt, and where".
export class WindProfileChart {
  constructor(canvas, fmt) {
    this.canvas = canvas;
    this.fmt = fmt;
    this.plan = null;
    this.hoverIndex = null;
    this.onHover = null;

    const move = (ev) => {
      if (!this.plan) return;
      const rect = canvas.getBoundingClientRect();
      const touch = ev.touches && ev.touches[0];
      const x = (touch ? touch.clientX : ev.clientX) - rect.left;
      const i = this.indexAtX(x, rect.width);
      if (this.onHover) this.onHover(i);
      if (touch) ev.preventDefault();
    };
    canvas.addEventListener('mousemove', move);
    canvas.addEventListener('touchmove', move, { passive: false });
    canvas.addEventListener('touchstart', move, { passive: false });
    canvas.addEventListener('mouseleave', () => this.onHover && this.onHover(null));
  }

  indexAtX(x, width) {
    const { padL, padR } = this.padding(width);
    const inner = width - padL - padR;
    const t = Math.max(0, Math.min(1, (x - padL) / inner));
    const total = this.plan.route.distance;
    const targetDist = t * total;
    const pts = this.plan.points;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].dist <= targetDist) lo = mid; else hi = mid;
    }
    return lo;
  }

  padding() { return { padL: 58, padR: 14, padT: 10, padB: 30 }; }

  setPlan(plan) { this.plan = plan; this.draw(); }
  setHover(i) { this.hoverIndex = i; this.draw(); }

  draw() {
    if (!this.plan) return;
    const { ctx, w, h } = setupCanvas(this.canvas);
    const c = themeColours();
    const fmt = this.fmt;
    const { padL, padR, padT, padB } = this.padding();
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    const pts = this.plan.points;
    const total = this.plan.route.distance;
    const X = (d) => padL + (d / total) * innerW;

    // Split the plot: wind band on top (60%), terrain below (40%).
    const windH = innerH * 0.60;
    const windMid = padT + windH / 2;
    const terrainTop = padT + windH + 6;
    const terrainH = innerH - windH - 6;

    // Wind scale, symmetric, with a floor so a calm day doesn't look dramatic.
    let peak = 0;
    for (const p of pts) peak = Math.max(peak, Math.abs(p.head || 0));
    const scaleMs = Math.max(3.2, peak * 1.08);
    const Y = (head) => windMid - (head / scaleMs) * (windH / 2);

    // --- rain shading, behind everything ---
    for (let i = 1; i < pts.length; i++) {
      const mm = pts[i].precip ?? 0;
      if (mm <= 0.05) continue;
      const col = precipColour(mm);
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(X(pts[i - 1].dist), padT, Math.max(1, X(pts[i].dist) - X(pts[i - 1].dist)), innerH);
    }

    // --- gridlines ---
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    const gridStep = niceStep(scaleMs, 2);
    for (let v = -Math.floor(scaleMs / gridStep) * gridStep; v <= scaleMs; v += gridStep) {
      const y = Y(v);
      if (y < padT || y > padT + windH) continue;
      ctx.beginPath();
      ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      if (Math.abs(v) > 1e-6) {
        ctx.fillStyle = c.muted;
        ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(Math.abs(Math.round(fmt.speedValue(v))).toString(), padL - 6, y + 3);
      }
    }

    // --- headwind area ---
    for (let i = 1; i < pts.length; i++) {
      const x0 = X(pts[i - 1].dist);
      const x1 = X(pts[i].dist);
      if (x1 - x0 < 0.35 && i % 2 === 0) continue;
      const head = pts[i].head || 0;
      ctx.fillStyle = windColour(head);
      const y = Y(head);
      ctx.globalAlpha = 0.9;
      ctx.fillRect(x0, Math.min(y, windMid), Math.max(0.6, x1 - x0), Math.abs(y - windMid));
      ctx.globalAlpha = 1;
    }

    // zero line
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(padL, windMid); ctx.lineTo(w - padR, windMid); ctx.stroke();

    ctx.fillStyle = c.muted;
    ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('headwind', padL + 4, padT + 11);
    ctx.fillText('tailwind', padL + 4, padT + windH - 3);

    // --- terrain profile ---
    let eMin = Infinity, eMax = -Infinity;
    for (const p of pts) {
      const e = p.ele ?? 0;
      if (e < eMin) eMin = e;
      if (e > eMax) eMax = e;
    }
    if (!Number.isFinite(eMin)) { eMin = 0; eMax = 1; }
    const eSpan = Math.max(20, eMax - eMin);
    const EY = (e) => terrainTop + terrainH - ((e - eMin) / eSpan) * terrainH;

    ctx.beginPath();
    ctx.moveTo(padL, terrainTop + terrainH);
    for (const p of pts) ctx.lineTo(X(p.dist), EY(p.ele ?? eMin));
    ctx.lineTo(w - padR, terrainTop + terrainH);
    ctx.closePath();
    ctx.fillStyle = c.terrain;
    ctx.fill();

    ctx.fillStyle = c.muted;
    ctx.textAlign = 'right';
    ctx.fillText(
      `${Math.round(fmt.elevationValue(eMax)).toLocaleString()} ${fmt.elevationUnit}`,
      padL - 6, EY(eMax) + 8,
    );

    // --- distance axis, labelled with clock time ---
    // Tick count follows the available width: a phone fits three labels, a
    // desktop fits seven, and cramming either produces overlapping text.
    ctx.fillStyle = c.muted;
    const ticks = Math.max(3, Math.min(7, Math.floor(innerW / 92)));
    for (let k = 0; k <= ticks; k++) {
      const d = (k / ticks) * total;
      const x = X(d);
      let idx = 0;
      while (idx < pts.length - 1 && pts[idx].dist < d) idx++;
      // Anchor the end labels inward so neither is clipped by the canvas edge.
      ctx.textAlign = k === 0 ? 'left' : k === ticks ? 'right' : 'center';
      ctx.fillText(`${fmt.distanceValue(d).toFixed(0)} ${fmt.distanceUnit}`, x, h - 15);
      ctx.fillText(fmt.clock(pts[idx].time), x, h - 3);
    }
    ctx.textAlign = 'left';

    // --- hover crosshair ---
    if (this.hoverIndex != null && pts[this.hoverIndex]) {
      const p = pts[this.hoverIndex];
      const x = X(p.dist);
      ctx.strokeStyle = c.axis;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padT); ctx.lineTo(x, padT + innerH); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = windColour(p.head);
      ctx.beginPath();
      ctx.arc(x, Y(p.head || 0), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function niceStep(range, targetLines) {
  const raw = range / targetLines;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (raw <= mag * m) return mag * m;
  }
  return mag * 10;
}

// Horizontal strip of conditions by time, for scanning at a glance.
export function renderTimeline(container, plan, fmt) {
  container.innerHTML = '';
  const pts = plan.points;
  if (!pts.length) return;

  const cells = 14;
  const step = (pts.length - 1) / (cells - 1);
  for (let k = 0; k < cells; k++) {
    const p = pts[Math.round(k * step)];
    const el = document.createElement('div');
    el.className = 'tl-cell';
    el.style.setProperty('--wind', windColour(p.head));
    el.innerHTML = `
      <div class="tl-time">${fmt.clock(p.time)}</div>
      <div class="tl-mile">${fmt.distanceValue(p.dist).toFixed(0)} ${fmt.distanceUnit}</div>
      <div class="tl-temp">${fmt.temp(p.temp)}</div>
      <div class="tl-wind"><span class="tl-arrow" style="transform:rotate(${windToBearing(p.windDir)}deg)">↑</span>
        ${Math.round(fmt.speedValue(p.wind ?? 0))}</div>
      <div class="tl-head">${headLabel(p.head, fmt)}</div>
      <div class="tl-rain">${p.precipProb != null ? `${Math.round(p.precipProb)}%` : '—'}</div>`;
    el.addEventListener('mouseenter', () => container.dispatchEvent(
      new CustomEvent('cell-hover', { detail: p.i, bubbles: true }),
    ));
    container.appendChild(el);
  }
}

function headLabel(head, fmt) {
  if (head == null || !Number.isFinite(head)) return '—';
  const v = Math.round(Math.abs(fmt.speedValue(head)));
  if (head > 0.5) return `<span class="neg">▼${v}</span>`;
  if (head < -0.5) return `<span class="pos">▲${v}</span>`;
  return '·';
}

// Bar comparison of alternative departure times.
export function renderStartComparison(container, options, fmt, onPick) {
  container.innerHTML = '';
  if (!options.length) return;
  const best = Math.min(...options.map((o) => o.score));
  const worst = Math.max(...options.map((o) => o.score));
  const span = Math.max(1e-6, worst - best);

  for (const opt of options) {
    const quality = 1 - (opt.score - best) / span; // 1 = best
    const row = document.createElement('button');
    row.className = 'start-row' + (opt.isCurrent ? ' start-row--current' : '');
    row.innerHTML = `
      <span class="start-time">${fmt.clock(opt.startMs)}</span>
      <span class="start-bar"><i style="width:${(quality * 100).toFixed(0)}%;
        background:${quality > 0.75 ? palette.easy : quality > 0.4 ? palette.tempo : palette.hard}"></i></span>
      <span class="start-meta">
        ${fmt.signedWind(opt.summary.netHeadwind)}
        · ${Math.round(opt.summary.headFraction * 100)}% into it
        · ${Math.round(opt.summary.precipProb?.mean ?? 0)}% rain
        · ${fmt.temp(opt.summary.feels?.mean)}
      </span>`;
    row.addEventListener('click', () => onPick(opt));
    container.appendChild(row);
  }
}
