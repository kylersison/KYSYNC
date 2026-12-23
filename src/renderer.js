// Canvas renderer: perspective note highway, gems, holds, HUD.
// Washi theme: paper texture, sumi ink lines, dye-colored notes.

import { LANE_COUNT, LANE_LABELS } from './constants.js';
import { THEME, LANE_COLORS, GRADE_STYLE, makePaper, shade, mix, roundRect, drawCountdown, drawMountains } from './theme.js';
import { Hud } from './hud.js';
import { Flashes } from './flashes.js';
import { drawTimeline } from './timeline.js';

const FOCAL = 1;
const Z_FAR = 3; // higher = steeper perspective
const S_FAR = FOCAL / (FOCAL + Z_FAR);

/**
 * Beat lines visible between tStart and tEnd: [{ time, bar }].
 * Uses the song's tracked beats, or bpm + offset when there's no song (menu background).
 */
function beatLines({ beats, barPhase = 0, bpm, offset = 0 }, tStart, tEnd) {
  const out = [];
  if (beats && beats.length) {
    let lo = 0, hi = beats.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (beats[m] < tStart) lo = m + 1; else hi = m; }
    for (let i = lo; i < beats.length && beats[i] <= tEnd; i++) {
      out.push({ time: beats[i], bar: ((i - barPhase) % 4 + 4) % 4 === 0 });
    }
    return out;
  }
  if (!bpm) return out;
  const beat = 60 / bpm;
  for (let k = Math.ceil((tStart - offset) / beat); offset + k * beat <= tEnd; k++) {
    out.push({ time: offset + k * beat, bar: ((k % 4) + 4) % 4 === 0 });
  }
  return out;
}


// '#rrggbb' + alpha → rgba()
function alpha(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.popups = [];
    this.flash = new Array(LANE_COUNT).fill(0);
    this.lanes = LANE_COUNT; // lanes on screen
    this.hud = new Hud();
    this.flashes = new Flashes();
    this.lastFrame = performance.now();
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.w = innerWidth;
    this.h = innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    // While the theme panel is open on the right, center the highway in the space left of it.
    const inset = this.sidePanel && this.w > 860 ? 592 : 0;
    this.cx = (this.w - inset) / 2;
    this.hitY = this.h * 0.84;
    this.horizonY = this.h * 0.1;
    this.half = Math.min((this.w - inset) * 0.44, 340);
    this.paper = makePaper(this.w, this.h, dpr);
  }

  // Lanes keep their size, so a highway with fewer of them is narrower: five go from -1 to 1.
  _laneEdge(i) { return (2 * i - this.lanes) / LANE_COUNT; }

  _laneCenter(lane) { return this._laneEdge(lane + 0.5); }

  /** dt: seconds until the note reaches the hit line. x: -1..1 across five lanes. */
  project(dt, x, lookahead) {
    const d = Math.max(dt / lookahead, -0.2);
    const s = FOCAL / (FOCAL + d * Z_FAR);
    const t = (1 - s) / (1 - S_FAR);
    return { x: this.cx + x * this.half * s, y: this.hitY - t * (this.hitY - this.horizonY), s };
  }

  _quad(dtA, dtB, x0, x1, look) {
    const a0 = this.project(dtA, x0, look), a1 = this.project(dtA, x1, look);
    const b1 = this.project(dtB, x1, look), b0 = this.project(dtB, x0, look);
    const g = this.g;
    g.beginPath();
    g.moveTo(a0.x, a0.y); g.lineTo(a1.x, a1.y); g.lineTo(b1.x, b1.y); g.lineTo(b0.x, b0.y);
    g.closePath();
  }

  _line(dt0, x0, dt1, x1, look) {
    const a = this.project(dt0, x0, look), b = this.project(dt1, x1, look);
    const g = this.g;
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    return a;
  }

  consumeEvents(events) {
    for (const e of events) {
      if (e.type === 'hit') {
        this.flash[e.lane] = 1;
        this.popups.push({ lane: e.lane, ...GRADE_STYLE[e.grade], age: 0 });
      } else if (e.type === 'miss') {
        this.popups.push({ lane: e.lane, ...GRADE_STYLE.miss, age: 0 });
      }
    }
    events.length = 0;
  }

  draw(state) {
    const { t, judge, lookahead, keysDown, timeline, title, difficulty } = state;
    this.lanes = state.lanes;
    const side = this._laneEdge(this.lanes); // the right edge; the left one is -side
    const g = this.g;
    const now = performance.now();
    const frameDt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.hud.consume(judge, frameDt);
    this.flashes.consume(judge, frameDt);
    if (judge) this.consumeEvents(judge.events);

    // Paper background, with ink-wash mountains along the bottom
    g.drawImage(this.paper, 0, 0, this.w, this.h);
    drawMountains(g, this.w, this.h, now / 1000);

    const look = lookahead;
    const bottom = -0.035 * look; // a sliver of highway below the hit line

    // Highway: a deeper sheet of paper laid on top, fading into the distance
    this._quad(bottom, look, -side, side, look);
    const hw = g.createLinearGradient(0, this.horizonY, 0, this.hitY);
    hw.addColorStop(0, alpha(THEME.paperDeep, 0));
    hw.addColorStop(0.5, alpha(THEME.paperDeep, 0.6));
    hw.addColorStop(1, alpha(THEME.paperDeep, 0.95));
    g.fillStyle = hw;
    g.fill();

    // Lane press wash (like ink bleeding into paper)
    for (let l = 0; l < this.lanes; l++) {
      if (!keysDown[l]) continue;
      this._quad(bottom, look * 0.6, this._laneEdge(l), this._laneEdge(l + 1), look);
      const grad = g.createLinearGradient(0, this.horizonY, 0, this.hitY);
      grad.addColorStop(0, alpha(LANE_COLORS[l], 0));
      grad.addColorStop(1, alpha(LANE_COLORS[l], 0.16));
      g.fillStyle = grad;
      g.fill();
    }

    // Beat lines
    for (const line of beatLines(state, t + bottom, t + look)) {
      const dt = line.time - t;
      const fade = 1 - Math.max(0, dt / look);
      g.strokeStyle = alpha(THEME.ink, (line.bar ? 0.28 : 0.1) * fade);
      g.lineWidth = line.bar ? 1.5 : 1;
      this._line(dt, -side, dt, side, look);
    }

    // Lane dividers + edges in ink, fading toward the horizon
    for (let i = 0; i <= this.lanes; i++) {
      const x = this._laneEdge(i);
      const edge = i === 0 || i === this.lanes;
      const a = this.project(bottom, x, look), b = this.project(look, x, look);
      const grad = g.createLinearGradient(0, b.y, 0, a.y);
      grad.addColorStop(0, alpha(THEME.ink, 0));
      grad.addColorStop(1, alpha(THEME.ink, edge ? 0.75 : 0.16));
      g.strokeStyle = grad;
      g.lineWidth = edge ? 2.5 : 1;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }

    // Hit line: a brush-weight ink stroke
    g.strokeStyle = THEME.ink;
    g.lineWidth = 2.5;
    this._line(0, -side - 0.02, 0, side + 0.02, look);

    // Flash light goes under the keys and notes so they stay crisp
    const fx = this._flashGeometry(look, bottom);
    this.flashes.drawUnder(g, fx);

    for (let l = 0; l < this.lanes; l++) this._drawTarget(l, keysDown[l], look);

    // Notes (far → near so near notes are on top)
    if (judge) {
      const notes = judge.notes;
      for (let i = notes.length - 1; i >= 0; i--) {
        const n = notes[i];
        const dtHead = n.time - t;
        const dtEnd = n.time + n.duration - t;
        if (dtHead > look || dtEnd < bottom) continue;
        if (n.duration > 0) this._drawHold(n, t, look, bottom);
        const hit = n.result && n.result !== 'miss';
        if (hit || dtHead < bottom) continue;
        if (n.lift) this._drawLift(n.lane, dtHead, look, n.result === 'miss');
        else this._drawGem(n.lane, dtHead, look, n.result === 'miss');
      }
    }

    // Hit bursts: an expanding ink ring
    for (let l = 0; l < this.lanes; l++) {
      if (this.flash[l] <= 0) continue;
      const p = this.project(0, this._laneCenter(l), look);
      const r = (1.4 - this.flash[l]) * this.half * 0.22;
      g.strokeStyle = alpha(LANE_COLORS[l], this.flash[l] * 0.9);
      g.lineWidth = 3 * this.flash[l] + 1;
      g.beginPath(); g.ellipse(p.x, p.y, r, r * 0.4, 0, 0, Math.PI * 2); g.stroke();
      this.flash[l] = Math.max(0, this.flash[l] - frameDt * 4);
    }

    // Active holds glow
    if (judge) {
      for (const n of judge.activeHolds) {
        const p = this.project(0, this._laneCenter(n.lane), look);
        g.fillStyle = alpha(LANE_COLORS[n.lane], 0.25 + 0.2 * Math.sin(now / 50));
        g.beginPath(); g.ellipse(p.x, p.y - this.half * 0.06, this.half * 0.17, this.half * 0.07, 0, 0, Math.PI * 2); g.fill();
      }
    }

    this.flashes.drawOver(g, fx);

    // Judgement popups
    g.textAlign = 'center';
    for (const p of this.popups) {
      p.age += frameDt;
      const pos = this.project(0, this._laneCenter(p.lane), look);
      g.globalAlpha = Math.max(0, 1 - p.age / 0.5);
      g.fillStyle = p.color;
      g.font = `700 ${Math.round(this.half * 0.07)}px ${THEME.font}`;
      g.fillText(p.text, pos.x, pos.y - this.half * 0.18 - p.age * 60);
    }
    g.globalAlpha = 1;
    this.popups = this.popups.filter((p) => p.age < 0.5);

    if (judge) this._drawHud(judge, t, timeline, title, difficulty);

    // Lead-in countdown, or the 3-2-1 after unpausing
    drawCountdown(g, state, this.cx, this.h * 0.42, this.h);
  }

  /** Where flashes go on the highway: lane light beams, hit points, milestone text. */
  _flashGeometry(look, bottom) {
    const side = this._laneEdge(this.lanes);
    const point = (lane) => (lane == null || lane === 'all'
      ? { x: this.cx, y: this.hitY, s: 1.4 }
      : this.project(0, this._laneCenter(lane), look));
    return {
      unit: this.half * 0.35,
      squash: 0.45,
      textAt: { x: this.cx, y: this.horizonY + (this.hitY - this.horizonY) * 0.38 },
      point,
      allPoints: () => Array.from({ length: this.lanes }, (_, l) => point(l)),
      spread: (s) => ({ x: this.cx + (s.u * 2 - 1) * side * this.half * 0.9, y: this.hitY }),
      beam: (g, lane, a, color) => {
        const wide = lane == null || lane === 'all';
        const x0 = wide ? -side : this._laneEdge(lane), x1 = wide ? side : this._laneEdge(lane + 1);
        this._quad(bottom, look * (wide ? 0.85 : 0.7), x0, x1, look);
        const grad = g.createLinearGradient(0, this.hitY, 0, this.horizonY);
        grad.addColorStop(0, alpha(color, a));
        grad.addColorStop(0.15, `rgba(255, 244, 200, ${a * 0.9})`);
        grad.addColorStop(1, alpha(color, 0));
        g.fillStyle = grad;
        g.fill();
      },
    };
  }

  // Lane targets are keycaps sitting on the hit line; pressing pushes them down.
  _drawTarget(lane, pressed, look) {
    const g = this.g;
    const p = this.project(0, this._laneCenter(lane), look);
    const laneW = (this.half * 2) / LANE_COUNT;
    const w = laneW * 0.76, h = laneW * 0.36, r = h * 0.3;
    const depth = h * 0.3;
    const sink = pressed ? depth * 0.7 : 0;
    const c = LANE_COLORS[lane];
    const x = p.x - w / 2, y = p.y - h / 2;

    // shadow on the paper, then the key's side wall
    g.fillStyle = THEME.shadow;
    roundRect(g, x + 1, y + depth + 3, w, h, r); g.fill();
    g.fillStyle = shade(c, -0.18);
    roundRect(g, x, y + depth, w, h, r); g.fill();

    // key top
    roundRect(g, x, y + sink, w, h, r);
    g.fillStyle = pressed ? c : THEME.paperLight;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = c;
    g.stroke();
    if (!pressed) {
      // soft sheen along the top edge
      g.fillStyle = THEME.gloss;
      roundRect(g, x + w * 0.12, y + 3, w * 0.76, h * 0.14, h * 0.07); g.fill();
    }

    g.fillStyle = pressed ? THEME.paperLight : c;
    g.font = `700 ${Math.round(h * 0.5)}px ${THEME.font}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(LANE_LABELS[lane], p.x, p.y + sink + 1);
    g.textBaseline = 'alphabetic';
  }

  // Notes are small dyed tiles with a darker edge and a highlight strip.
  _drawGem(lane, dt, look, missed) {
    const g = this.g;
    const p = this.project(dt, this._laneCenter(lane), look);
    const laneW = ((this.half * 2) / LANE_COUNT) * p.s;
    const w = laneW * 0.72, h = w * 0.34, d = h * 0.32, r = h * 0.32;
    const c = missed ? THEME.missed : LANE_COLORS[lane];
    const x = p.x - w / 2, y = p.y - h / 2;

    g.fillStyle = THEME.shadow;
    roundRect(g, x + 1, y + d + 2, w, h, r); g.fill();
    g.fillStyle = missed ? shade(THEME.missed, -0.15) : shade(c, -0.3);
    roundRect(g, x, y + d, w, h, r); g.fill();
    g.fillStyle = c;
    roundRect(g, x, y, w, h, r); g.fill();
    g.fillStyle = `rgba(255, 250, 238, ${missed ? 0.15 : 0.38})`;
    roundRect(g, x + w * 0.08, y + h * 0.16, w * 0.84, h * 0.22, h * 0.11); g.fill();
  }

  // Lifts are hollow, see-through tiles with two arrows rising off them: let go here.
  _drawLift(lane, dt, look, missed) {
    const g = this.g;
    const p = this.project(dt, this._laneCenter(lane), look);
    const laneW = ((this.half * 2) / LANE_COUNT) * p.s;
    const w = laneW * 0.72, h = w * 0.26, r = h * 0.4;
    const c = missed ? THEME.missed : LANE_COLORS[lane];
    const x = p.x - w / 2, y = p.y - h / 2;

    roundRect(g, x, y, w, h, r);
    g.fillStyle = alpha(c, 0.28); g.fill();
    g.lineWidth = Math.max(1, w * 0.045);
    g.strokeStyle = c; g.stroke();

    // arrows: a paper-colored edge keeps them readable on top of a hold's tail
    const aw = w * 0.24, ah = w * 0.17;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    for (let k = 1; k >= 0; k--) {
      const ty = y - h * 0.1 - k * ah * 1.05;
      g.beginPath();
      g.moveTo(p.x - aw, ty); g.lineTo(p.x, ty - ah); g.lineTo(p.x + aw, ty);
      g.strokeStyle = THEME.paperLight; g.lineWidth = w * 0.15; g.stroke();
      g.strokeStyle = c; g.lineWidth = w * 0.08; g.stroke();
    }
    g.lineJoin = 'miter';
    g.lineCap = 'butt';
  }

  // Tails: a wide band with a lighter core. While you hold it, it fills in and shimmers.
  _drawHold(n, t, look, bottom) {
    if (n.holdState === 'done') return;
    const g = this.g;
    const held = n.holdState === 'held';
    const dead = n.result === 'miss' || n.holdState === 'broken';
    const start = Math.max(held ? look * 0.011 : n.time - t, bottom); // held: from the key's top edge
    const end = Math.min(n.time + n.duration - t, look);
    if (end <= start) return;
    const c = this._laneCenter(n.lane), color = dead ? THEME.missed : LANE_COLORS[n.lane];
    this._quad(start, end, c - 0.105, c + 0.105, look);
    g.fillStyle = alpha(color, dead ? 0.35 : held ? 0.8 : 0.45);
    g.fill();
    this._quad(start, end, c - 0.04, c + 0.04, look);
    g.fillStyle = alpha(mix(color, '#ffffff', 0.45), dead ? 0.2 : held ? 0.75 + 0.2 * Math.sin(t * 24) : 0.4);
    g.fill();
    // a bar where you can let go, unless there's a lift there
    const stop = n.time + n.duration - t;
    if (n.endsInLift || stop > look) return;
    this._quad(Math.max(start, stop - look * 0.018), stop, c - 0.125, c + 0.125, look);
    g.fillStyle = color;
    g.fill();
  }

  _drawHud(judge, t, timeline, title, difficulty) {
    const g = this.g;
    const pad = 24, top = 40; // the timeline is above
    if (timeline) drawTimeline(g, pad, 14, this.w - pad * 2, { t, notes: judge.notes, ...timeline });
    this.hud.drawScore(g, pad, top, judge);

    // Combo + multiplier, left of the hit line
    const left = this.cx - this.half - 16;

    // Hit registration on the sides: judgement tally on the left, timing meter on the right
    if (left > 150) this.hud.drawTally(g, left, this.hitY - 200, 'right', judge.counts);
    const right = this.cx + this.half + 34;
    const room = this.w - (this.sidePanel && this.w > 860 ? 592 : 0) - right;
    if (room > 50) {
      const len = Math.min(220, this.h * 0.3);
      this.hud.drawTiming(g, right, this.hitY - len / 2 - 40, len);
    }
    g.textAlign = 'right';
    g.font = `700 ${judge.combo >= 10 ? 40 : 32}px ${THEME.fontDisplay}`;
    g.fillStyle = THEME.ink;
    if (judge.combo > 1) g.fillText(String(judge.combo), left, this.hitY - 30);
    const mult = judge.multiplier;
    g.font = `700 24px ${THEME.font}`;
    g.fillStyle = mult >= 4 ? LANE_COLORS[1] : mult >= 2 ? THEME.accent : THEME.inkSoft;
    g.fillText(`×${mult}`, left, this.hitY + 4);

    // Title / difficulty
    g.textAlign = 'right';
    g.fillStyle = THEME.ink;
    g.font = `600 17px ${THEME.fontDisplay}`;
    g.fillText(title || '', this.w - pad, top + 18);
    g.fillStyle = THEME.accent;
    g.font = `500 12px ${THEME.font}`;
    g.fillText((difficulty || '').toUpperCase(), this.w - pad, top + 38);
  }
}
