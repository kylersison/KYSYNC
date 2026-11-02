// Dopamine flashes, light-and-glow style, kept to a medium strength so they reward
// without getting in the way. Shared by both modes; each renderer supplies the geometry.
//
// Triggers:
//   combo milestones   every 50 combo        wide light across the play area + "100 COMBO"
//   multiplier ups     ×2, ×3, ×4            wide light + "×3" (vermilion at ×4)
//   perfect streaks    every 10 perfects     light up the lane + "10 PERFECT"
//   holds / big notes  a hold kept to the end, or a big drum note hit with both hands
//
// Beams are drawn under the notes so notes stay readable; bursts, sparks and text on top.
// Beams and bursts are additive ('lighter'), so they brighten the paper like light would
// instead of staining it with dye.

import { THEME, LANE_COLORS, DRUM_COLORS, GRADE_STYLE, rgba, mix } from './theme.js';
import { MAX_MULT } from './constants.js';

const COMBO_STEP = 50;
const PERFECT_STEP = 10;
const LIGHT = '#fff4c8'; // warm light the flashes bloom into
const MAX_SPARKS = 160;

export class Flashes {
  constructor() {
    this.enabled = true;
    this.reset(null);
  }

  reset(judge) {
    this.judge = judge;
    this.combo = judge ? judge.combo : 0;
    this.mult = judge ? judge.multiplier : 1;
    this.perfectRun = 0;
    this.beams = [];   // { lane (null = wide), color, age, life, strength }
    this.bursts = [];  // { lane, color, age, life, size }
    this.sparks = [];  // { lane, x, y (px offsets from the hit point), vx, vy, color, age, life }
    this.text = null;  // { text, color, age, life }
  }

  /** Read this frame's judge events (before the renderer drains them). */
  consume(judge, frameDt) {
    if (judge !== this.judge) this.reset(judge);
    this._age(frameDt);
    if (!judge) return;

    let text = null; // the strongest message this frame wins
    const say = (t, color, rank) => { if (!text || rank > text.rank) text = { text: t, color, rank }; };

    for (const e of judge.events) {
      if (e.type === 'hit') {
        this.perfectRun = e.grade === 'perfect' ? this.perfectRun + 1 : 0;
        if (this.perfectRun > 0 && this.perfectRun % PERFECT_STEP === 0) {
          const lane = e.lane ?? null;
          const color = lane != null ? LANE_COLORS[lane] : GRADE_STYLE.perfect.color;
          this._lane(lane, color, 0.8);
          say(`${this.perfectRun} PERFECT`, GRADE_STYLE.perfect.color, 1);
        }
      } else if (e.type === 'miss') {
        this.perfectRun = 0;
      } else if (e.type === 'holdDone') {
        this._lane(e.lane, LANE_COLORS[e.lane], 0.7);
      } else if (e.type === 'bigBonus') {
        this._lane(null, DRUM_COLORS[e.kind], 0.7, true);
      }
    }

    // combo milestones
    const combo = judge.combo;
    if (combo >= COMBO_STEP && Math.floor(combo / COMBO_STEP) > Math.floor(this.combo / COMBO_STEP)) {
      this._wide(THEME.accent, 1);
      say(`${Math.floor(combo / COMBO_STEP) * COMBO_STEP} COMBO`, THEME.accent, 2);
    }
    this.combo = combo;

    // multiplier ups
    const mult = judge.multiplier;
    if (mult > this.mult) {
      const color = mult >= MAX_MULT ? LANE_COLORS[1] : THEME.accent;
      this._wide(color, mult >= MAX_MULT ? 1 : 0.8);
      say(`×${mult}`, color, 3);
    }
    this.mult = mult;

    if (text && this.enabled) this.text = { text: text.text, color: text.color, age: 0, life: 1.1 };
  }

  _age(dt) {
    for (const list of [this.beams, this.bursts, this.sparks]) for (const f of list) f.age += dt;
    for (const s of this.sparks) {
      s.x += s.vx * dt; s.y += s.vy * dt;
      s.vy += 260 * dt; // a little gravity so sparks arc
      s.vx *= 1 - dt * 1.5;
    }
    this.beams = this.beams.filter((f) => f.age < f.life);
    this.bursts = this.bursts.filter((f) => f.age < f.life);
    this.sparks = this.sparks.filter((f) => f.age < f.life);
    if (this.text) { this.text.age += dt; if (this.text.age > this.text.life) this.text = null; }
  }

  _sparks(lane, color, n, spread) {
    for (let i = 0; i < n && this.sparks.length < MAX_SPARKS; i++) {
      this.sparks.push({
        lane, u: Math.random(), x: (Math.random() - 0.5) * spread, y: (Math.random() - 0.5) * 8,
        vx: (Math.random() - 0.5) * 160, vy: -90 - Math.random() * 220,
        color: i % 2 ? LIGHT : color, age: 0, life: 0.55 + Math.random() * 0.45,
      });
    }
  }

  /** One lane (or the drum target when lane is null) lights up. */
  _lane(lane, color, strength, big = false) {
    if (!this.enabled) return;
    this.beams.push({ lane, color, age: 0, life: 0.45, strength });
    this.bursts.push({ lane, color, age: 0, life: 0.4, size: big ? 1.4 : 1 });
    this._sparks(lane, color, big ? 16 : 10, 30);
  }

  /** The whole play area lights up. */
  _wide(color, strength) {
    if (!this.enabled) return;
    this.beams.push({ lane: 'all', color, age: 0, life: 0.6, strength });
    this.bursts.push({ lane: 'all', color, age: 0, life: 0.5, size: 1.6 });
    this._sparks('all', color, 28, 1);
  }

  /**
   * Under the notes. geo.beam(g, lane, alpha, color) fills a lane (or 'all', or null for
   * the drum target) with a fading light; the renderer knows the shape.
   */
  drawUnder(g, geo) {
    if (!this.enabled || !this.beams.length) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const b of this.beams) {
      const p = b.age / b.life;
      const a = (1 - p) * (1 - p) * (b.lane === 'all' ? 0.32 : 0.45) * b.strength;
      geo.beam(g, b.lane, a, mix(b.color, LIGHT, 0.45));
    }
    g.restore();
  }

  /** On top: glow bursts at the hit point, sparks, and the milestone text. */
  drawOver(g, geo) {
    if (!this.enabled) return;
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (const b of this.bursts) {
      const p = b.age / b.life;
      const pts = b.lane === 'all' ? geo.allPoints() : [geo.point(b.lane)];
      for (const pt of pts) {
        const r = geo.unit * 0.55 * b.size * (0.6 + p * 0.9) * (pt.s ?? 1);
        const grad = g.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, r);
        const tint = mix(b.color, LIGHT, 0.5);
        grad.addColorStop(0, rgba(LIGHT, 0.6 * (1 - p)));
        grad.addColorStop(0.45, rgba(tint, 0.3 * (1 - p)));
        grad.addColorStop(1, rgba(tint, 0));
        g.fillStyle = grad;
        g.beginPath(); g.ellipse(pt.x, pt.y, r, r * geo.squash, 0, 0, Math.PI * 2); g.fill();
      }
    }
    g.globalCompositeOperation = 'source-over';
    for (const s of this.sparks) {
      const p = s.age / s.life;
      const origin = s.lane === 'all' ? geo.spread(s) : geo.point(s.lane);
      g.fillStyle = rgba(s.color, 1 - p);
      g.beginPath(); g.arc(origin.x + s.x, origin.y + s.y, 2.2 * (1 - p * 0.5), 0, Math.PI * 2); g.fill();
    }
    g.restore();

    if (this.text) {
      const T = this.text;
      const a = Math.max(0, Math.min(1, T.age * 10, (T.life - T.age) * 3));
      const pop = 1 + Math.max(0, 0.2 - T.age) * 1.4;
      const { x, y } = geo.textAt;
      g.save();
      g.globalAlpha = a;
      g.translate(x, y);
      g.scale(pop, pop);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `800 ${Math.round(geo.unit * 0.36)}px ${THEME.font}`;
      // warm light halo behind, then the dyed letters with a soft colored glow
      g.shadowColor = rgba(LIGHT, 1);
      g.shadowBlur = 22;
      g.fillStyle = rgba(LIGHT, 0.9);
      g.fillText(T.text, 0, 0);
      g.shadowColor = rgba(T.color, 0.55);
      g.shadowBlur = 10;
      g.fillStyle = T.color;
      g.fillText(T.text, 0, 0);
      g.restore();
    }
  }
}
