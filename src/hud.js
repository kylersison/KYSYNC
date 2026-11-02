// In-game readouts shared by both modes:
//   - score that counts up instead of jumping, with accuracy and a live grade under it
//   - streak bar: 10 pips toward the next multiplier, full and dyed once you're at the max
//   - judgement tally: perfect / great / good / miss counts that bump when they change
//   - timing meter: where your recent hits landed, early vs late, with the hit windows
// Each renderer owns one Hud and calls consume() with the judge's events before draining them.

import { WINDOWS, COMBO_PER_MULT, MAX_MULT } from './constants.js';
import { THEME, LANE_COLORS, GRADE_STYLE, rgba, roundRect } from './theme.js';
import { gradeOf } from './grading.js';

const KINDS = ['perfect', 'great', 'good', 'miss'];
const LABELS = { perfect: 'Perfect', great: 'Great', good: 'Good', miss: 'Miss' };
const TICKS = 24;      // recent hits kept on the timing meter
const TICK_LIFE = 4;   // seconds a tick stays visible

export class Hud {
  constructor() {
    this.reset(null);
  }

  reset(judge) {
    this.judge = judge;
    this.shownScore = judge ? judge.score : 0;
    this.hits = [];              // { delta, grade, age }
    this.bump = { perfect: 0, great: 0, good: 0, miss: 0 };
    this.lastCounts = judge ? { ...judge.counts } : { perfect: 0, great: 0, good: 0, miss: 0 };
    this.multBump = 0;
    this.lastMult = judge ? judge.multiplier : 1;
    this.lastLabel = null;       // { text, age } EARLY / LATE under the meter
  }

  /** Call once per frame with the judge, before its events are cleared. */
  consume(judge, frameDt) {
    if (judge !== this.judge) this.reset(judge);
    if (!judge) return;
    for (const e of judge.events) {
      if (e.type === 'hit' && Number.isFinite(e.delta)) {
        this.hits.push({ delta: e.delta, grade: e.grade, age: 0 });
        if (this.hits.length > TICKS) this.hits.shift();
        if (Math.abs(e.delta) > WINDOWS.perfect) {
          this.lastLabel = { text: e.delta < 0 ? 'EARLY' : 'LATE', ms: Math.round(e.delta * 1000), age: 0 };
        }
      }
    }
    const counts = judge.counts || {};
    for (const k of KINDS) {
      if ((counts[k] || 0) > (this.lastCounts[k] || 0)) this.bump[k] = 1;
      this.lastCounts[k] = counts[k] || 0;
      this.bump[k] = Math.max(0, this.bump[k] - frameDt * 4);
    }
    const mult = judge.multiplier;
    if (mult > this.lastMult) this.multBump = 1;
    this.lastMult = mult;
    this.multBump = Math.max(0, this.multBump - frameDt * 2.5);

    for (const h of this.hits) h.age += frameDt;
    this.hits = this.hits.filter((h) => h.age < TICK_LIFE);
    if (this.lastLabel) {
      this.lastLabel.age += frameDt;
      if (this.lastLabel.age > 0.9) this.lastLabel = null;
    }
    // Count the score up quickly; snap when close so it settles on the exact number
    const gap = judge.score - this.shownScore;
    this.shownScore = Math.abs(gap) < 1 ? judge.score : this.shownScore + gap * Math.min(1, frameDt * 12);
  }

  /** Score, accuracy · grade, and the streak bar, top-left. */
  drawScore(g, x, y, judge) {
    g.textAlign = 'left';
    g.fillStyle = THEME.ink;
    g.font = `700 34px ${THEME.fontDisplay}`;
    g.fillText(Math.floor(this.shownScore).toLocaleString(), x, y + 30);

    g.font = `500 15px ${THEME.font}`;
    g.fillStyle = THEME.inkSoft;
    const acc = `${(judge.accuracy * 100).toFixed(1)}%`;
    g.fillText(acc, x, y + 54);
    const judged = KINDS.reduce((s, k) => s + (judge.counts?.[k] || 0), 0);
    if (judged >= 10) {
      const grade = gradeOf(judge);
      const ax = x + g.measureText(acc).width + 10;
      g.fillStyle = THEME.accent;
      g.font = `700 15px ${THEME.fontDisplay}`;
      g.fillText(grade, ax, y + 54);
    }

    this.drawStreak(g, x, y + 66, 150, judge);
  }

  /** 10 pips toward the next multiplier, with ×N in a keycap-ish chip on the left. */
  drawStreak(g, x, y, width, judge) {
    const mult = judge.multiplier;
    const maxed = mult >= MAX_MULT;
    const filled = maxed ? COMBO_PER_MULT : judge.combo % COMBO_PER_MULT;
    const hot = LANE_COLORS[1];

    // multiplier chip
    const chipW = 34, chipH = 20;
    const pop = 1 + this.multBump * 0.25;
    g.save();
    g.translate(x + chipW / 2, y + chipH / 2);
    g.scale(pop, pop);
    roundRect(g, -chipW / 2, -chipH / 2, chipW, chipH, 6);
    g.fillStyle = maxed ? hot : mult >= 2 ? THEME.accent : THEME.paperLight;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = maxed ? hot : mult >= 2 ? THEME.accent : THEME.inkSoft;
    g.stroke();
    g.fillStyle = mult >= 2 ? THEME.paperLight : THEME.ink;
    g.font = `700 13px ${THEME.font}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(`×${mult}`, 0, 1);
    g.restore();

    // pips
    const px = x + chipW + 8, pw = width - chipW - 8;
    const gap = 3, n = COMBO_PER_MULT;
    const w = (pw - gap * (n - 1)) / n, h = 8, py = y + (chipH - h) / 2;
    for (let i = 0; i < n; i++) {
      roundRect(g, px + i * (w + gap), py, w, h, 2);
      if (i < filled) {
        g.fillStyle = maxed ? hot : THEME.accent;
        g.fill();
      } else {
        g.fillStyle = THEME.inkFaint;
        g.fill();
      }
    }

    // streak count
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = THEME.inkSoft;
    g.font = `500 12px ${THEME.font}`;
    if (judge.combo > 0) g.fillText(`${judge.combo} streak`, px, y + chipH + 14);
  }

  /** Perfect / great / good / miss counts. align 'left' | 'right' at x. */
  drawTally(g, x, y, align, counts = {}, size = 15) {
    const rowH = size * 1.6;
    const right = align === 'right';
    const labelW = size * 4.6, numW = size * 2.8;
    KINDS.forEach((k, i) => {
      const cy = y + i * rowH;
      const b = this.bump[k];
      const color = GRADE_STYLE[k].color;
      const x0 = right ? x - labelW - numW : x;
      // a dye wash behind the row when it just ticked up
      if (b > 0) {
        g.fillStyle = rgba(color, 0.18 * b);
        roundRect(g, x0 - 6, cy - size * 1.05, labelW + numW + 12, rowH - 2, 5);
        g.fill();
      }
      g.textBaseline = 'alphabetic';
      g.textAlign = 'left';
      g.fillStyle = color;
      g.font = `700 ${size * 0.8}px ${THEME.font}`;
      g.fillText(LABELS[k].toUpperCase(), x0, cy);
      g.textAlign = 'right';
      g.fillStyle = THEME.ink;
      g.font = `700 ${Math.round(size * (1 + b * 0.2))}px ${THEME.fontDisplay}`;
      g.fillText(String(counts[k] || 0), x0 + labelW + numW, cy);
    });
  }

  /**
   * Hit timing meter. vertical: early at the top (notes fall down the highway).
   * Horizontal: `earlySide` 'right' when notes scroll right → left (drum mode).
   */
  drawTiming(g, cx, cy, length, { vertical = false, earlySide = 'left' } = {}) {
    const span = WINDOWS.good;
    const thick = 12;
    // early (negative delta) → toward the early side
    const sign = vertical ? 1 : earlySide === 'right' ? -1 : 1;
    const at = (delta) => (delta / span) * (length / 2) * sign;
    const band = (lo, hi, color, a) => {
      const p0 = at(lo), p1 = at(hi);
      const a0 = Math.min(p0, p1), len = Math.abs(p1 - p0);
      // paper first so each band shows its own dye instead of the ones under it
      for (const fill of [THEME.paperLight, rgba(color, a)]) {
        g.fillStyle = fill;
        if (vertical) g.fillRect(cx - thick / 2, cy + a0, thick, len);
        else g.fillRect(cx + a0, cy - thick / 2, len, thick);
      }
    };
    band(-WINDOWS.good, WINDOWS.good, GRADE_STYLE.good.color, 0.4);
    band(-WINDOWS.great, WINDOWS.great, GRADE_STYLE.great.color, 0.32);
    band(-WINDOWS.perfect, WINDOWS.perfect, GRADE_STYLE.perfect.color, 0.42);
    g.strokeStyle = THEME.inkFaint;
    g.lineWidth = 1;
    if (vertical) g.strokeRect(cx - thick / 2, cy - length / 2, thick, length);
    else g.strokeRect(cx - length / 2, cy - thick / 2, length, thick);

    // center line + frame
    g.strokeStyle = THEME.ink;
    g.lineWidth = 2;
    g.beginPath();
    if (vertical) { g.moveTo(cx - thick, cy); g.lineTo(cx - thick / 2, cy); g.moveTo(cx + thick / 2, cy); g.lineTo(cx + thick, cy); }
    else { g.moveTo(cx, cy - thick); g.lineTo(cx, cy - thick / 2); g.moveTo(cx, cy + thick / 2); g.lineTo(cx, cy + thick); }
    g.stroke();

    // recent hits as ink ticks, newest boldest
    for (const h of this.hits) {
      const p = at(Math.max(-span, Math.min(span, h.delta)));
      const a = Math.max(0, 1 - h.age / TICK_LIFE);
      const newest = h === this.hits[this.hits.length - 1];
      g.strokeStyle = rgba(THEME.ink, newest ? 1 : 0.15 + 0.6 * a * a);
      g.lineWidth = newest ? 3 : 2;
      g.beginPath();
      const r = thick * (newest ? 1.05 : 0.75);
      if (vertical) { g.moveTo(cx - r, cy + p); g.lineTo(cx + r, cy + p); } else { g.moveTo(cx + p, cy - r); g.lineTo(cx + p, cy + r); }
      g.stroke();
    }

    // average marker: a small ink triangle on the outside
    if (this.hits.length >= 3) {
      const mean = this.hits.reduce((s, h) => s + h.delta, 0) / this.hits.length;
      const p = at(Math.max(-span, Math.min(span, mean)));
      g.fillStyle = THEME.ink;
      g.beginPath();
      if (vertical) {
        const x = cx + thick / 2 + 3;
        g.moveTo(x, cy + p); g.lineTo(x + 7, cy + p - 5); g.lineTo(x + 7, cy + p + 5);
      } else {
        const y = cy + thick / 2 + 3;
        g.moveTo(cx + p, y); g.lineTo(cx + p - 5, y + 7); g.lineTo(cx + p + 5, y + 7);
      }
      g.fill();
    }

    // end labels
    g.fillStyle = THEME.inkSoft;
    g.font = `600 10px ${THEME.font}`;
    g.textBaseline = 'middle';
    if (vertical) {
      g.textAlign = 'center';
      g.fillText('EARLY', cx, cy - length / 2 - 10);
      g.fillText('LATE', cx, cy + length / 2 + 10);
    } else {
      const early = earlySide === 'right' ? 1 : -1;
      g.textAlign = early > 0 ? 'left' : 'right';
      g.fillText('EARLY', cx + early * (length / 2 + 8), cy);
      g.textAlign = early > 0 ? 'right' : 'left';
      g.fillText('LATE', cx - early * (length / 2 + 8), cy);
    }

    // last off-center hit: "EARLY −52 ms"
    if (this.lastLabel) {
      const l = this.lastLabel;
      g.globalAlpha = Math.max(0, 1 - l.age / 0.9);
      g.fillStyle = THEME.ink;
      g.font = `700 12px ${THEME.font}`;
      g.textAlign = 'center';
      const text = `${l.text} ${l.ms > 0 ? '+' : ''}${l.ms} ms`;
      if (vertical) g.fillText(text, cx, cy + length / 2 + 28);
      else g.fillText(text, cx, cy + thick + 20);
      g.globalAlpha = 1;
    }
    g.textBaseline = 'alphabetic';
  }
}
