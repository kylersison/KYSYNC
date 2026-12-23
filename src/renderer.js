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

const GEM = 0.72;   // width of a note, as a share of its lane
const TAIL = 0.09;  // half the width of a hold's tail and of a lift's arrow, across a highway of -1..1
const RISE = 0.45;  // seconds a lift's arrow keeps floating up after you hit it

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
    this.risen = []; // arrows of lifts you just hit: { lane, age }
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
        if (e.lift) this.risen.push({ lane: e.lane, age: 0 });
        this.popups.push({ lane: e.lane, ...GRADE_STYLE[e.grade], up: e.lift ? 0.36 : 0.18, age: 0 }); // above a lift's arrow
      } else if (e.type === 'miss') {
        this.popups = this.popups.filter((p) => p.lane !== e.lane || p.stray); // a hit that was taken back
        this.popups.push({ lane: e.lane, ...GRADE_STYLE.miss, up: 0.18, age: 0 });
      } else if (e.type === 'stray') { // above the MISS it caused, if that's in the same lane
        this.popups = this.popups.filter((p) => p.lane !== e.lane);
        this.popups.push({ lane: e.lane, text: e.again ? 'EXTRA' : 'WRONG', color: GRADE_STYLE.miss.color, up: e.again ? 0.27 : 0.18, age: 0, stray: true });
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

    // Notes (far → near so near notes are on top), over all the tails
    if (judge) {
      const notes = judge.notes;
      for (const n of notes) {
        if (n.duration > 0 && n.time - t <= look && n.time + n.duration - t >= bottom) this._drawHold(n, t, look, bottom);
      }
      for (let i = notes.length - 1; i >= 0; i--) {
        const n = notes[i];
        const dtHead = n.time - t;
        const hit = n.result && n.result !== 'miss';
        if (hit || dtHead > look || dtHead < bottom) continue;
        const missed = n.result === 'miss';
        if (n.lift) this._drawArrow(n.lane, dtHead, look, missed ? THEME.missed : LANE_COLORS[n.lane], t);
        else this._drawGem(n.lane, dtHead, look, missed);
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

    // The arrow of a lift you hit floats up off its key
    for (const r of this.risen) {
      r.age += frameDt;
      const p = Math.min(1, r.age / RISE);
      g.globalAlpha = (1 - p) * (1 - p);
      this._drawArrow(r.lane, 0, look, LANE_COLORS[r.lane], t, (0.06 + p * 0.18) * this.half);
    }
    g.globalAlpha = 1;
    this.risen = this.risen.filter((r) => r.age < RISE);

    this.flashes.drawOver(g, fx);

    // Judgement popups
    g.textAlign = 'center';
    for (const p of this.popups) {
      p.age += frameDt;
      const pos = this.project(0, this._laneCenter(p.lane), look);
      g.globalAlpha = Math.max(0, 1 - p.age / 0.5);
      g.fillStyle = p.color;
      g.font = `700 ${Math.round(this.half * 0.07)}px ${THEME.font}`;
      g.fillText(p.text, pos.x, pos.y - this.half * p.up - p.age * 60);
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
    const w = laneW * GEM, h = w * 0.34, d = h * 0.32, r = h * 0.32;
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

  /**
   * What makes tails and arrows look like glass: bright edges in a dyed outline, and an end that
   * stands out from the background, so nearly white in the dark and full dye on light paper.
   */
  _glass(color) {
    const bright = mix(color, '#ffffff', THEME.dark ? 0.8 : 0.88);
    return { bright, rim: THEME.dark ? alpha(color, 0.55) : color, end: THEME.dark ? bright : color };
  }

  /**
   * The arrow at the end of a lift: let go when it reaches the line. It closes off the tail like a
   * roof, in the tail's glass, with a fainter tip floating up from it.
   * up: how far it has come off the key (pixels), once you hit it.
   */
  _drawArrow(lane, dt, look, color, t, up = 0) {
    const g = this.g;
    const p = this.project(dt, this._laneCenter(lane), look);
    const half = TAIL * this.half * p.s, w = half * 2;
    const { bright, rim, end } = this._glass(color);
    // Everything on the highway runs toward one point, so the arrow does too.
    const far = this.hitY - (this.hitY - this.horizonY) / (1 - S_FAR);
    const at = (u, rise) => {
      const k = 1 - (rise + up) / (p.y - far);
      return [this.cx + (p.x + u * half - this.cx) * k, p.y - rise - up];
    };
    const path = (points) => { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); };
    const tip = w * 0.42, band = w * 0.32;
    const chevron = (d) => [at(-1, d), at(0, tip + d), at(1, d), at(1, d - band), at(0, tip + d - band), at(-1, d - band)];

    // glass up to the tip, where the tail stops
    path([at(-1, 0), at(0, tip), at(1, 0)]); g.closePath();
    g.fillStyle = alpha(bright, 0.7);
    g.fill();
    g.lineJoin = 'round';
    path(chevron(0)); g.closePath();
    g.strokeStyle = rim;
    g.lineWidth = Math.max(1.2, w * 0.11);
    g.stroke();
    g.strokeStyle = bright;
    g.lineWidth = Math.max(0.7, w * 0.055);
    g.stroke();
    g.fillStyle = end;
    g.fill();

    const float = (t * 1.6) % 1, before = g.globalAlpha;
    g.globalAlpha = before * 0.6 * Math.sin(Math.PI * Math.min(1, float + 0.15));
    path(chevron(w * (0.2 + 0.24 * float))); g.closePath();
    g.fill();
    g.globalAlpha = before;
    g.lineJoin = 'miter';
  }

  // Tails: dyed glass with bright edges. While you hold it, it fills in and shimmers.
  _drawHold(n, t, look, bottom) {
    if (n.holdState === 'done') return;
    const g = this.g;
    const held = n.holdState === 'held';
    const dead = n.result === 'miss' || n.holdState === 'broken';
    const start = Math.max(held ? look * 0.011 : n.time - t, bottom); // held: from the key's top edge
    const stop = n.time + n.duration - t, last = Math.min(stop, look);
    if (last <= start) return;
    const c = this._laneCenter(n.lane), color = dead ? THEME.missed : LANE_COLORS[n.lane];
    const { bright, rim, end } = this._glass(color);
    const strip = (x0, x1, fill, from = start) => { this._quad(from, last, x0, x1, look); g.fillStyle = fill; g.fill(); };

    strip(c - TAIL, c + TAIL, alpha(color, dead ? 0.25 : held ? 0.8 : 0.4));
    if (held) strip(c - TAIL * 0.45, c + TAIL * 0.45, alpha(bright, 0.4 + 0.2 * Math.sin(t * 24)));
    g.globalAlpha = dead ? 0.45 : 1;
    for (const side of [-1, 1]) {
      const x = c + side * TAIL;
      strip(x - 0.011, x + 0.011, rim);
      strip(x - 0.005, x + 0.005, bright);
    }
    // Closed off where you can let go. A lift has its arrow there, and the glass gets lighter toward it.
    if (n.endsInLift) {
      const y = (dt) => this.project(dt, c, look).y, from = Math.max(start, stop - look * 0.08);
      const light = g.createLinearGradient(0, y(stop), 0, y(stop - look * 0.08));
      light.addColorStop(0, alpha(bright, 0.7));
      light.addColorStop(1, alpha(bright, 0));
      if (from < last) strip(c - TAIL, c + TAIL, light, from);
    } else if (stop <= look) {
      strip(c - TAIL * 1.25, c + TAIL * 1.25, end, Math.max(start, stop - look * 0.018));
    }
    g.globalAlpha = 1;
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
