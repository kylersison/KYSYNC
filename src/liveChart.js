// Charts a song while it's still coming in. Uses the same steps as analysis.js, but on the
// last WINDOW seconds at a time, and hands out notes in order: once given, a note never moves.
// Pure logic, no DOM: runs in a worker in the browser and in Node for tests.

import {
  DIFFS, downsample, spectralFlux, estimateTempo, trackBeats, buildCharts, round3,
} from './analysis.js';
import { DIFFICULTY_ORDER } from './constants.js';

export const FIRST_CHART = 10; // seconds of song needed before the first notes
const WINDOW = 20;             // seconds each step looks at
const EVERY = 2;               // seconds of new song per step
const MARGIN = 2;              // the newest seconds aren't charted yet: hits there may be cut off
const SAME_TEMPO = 0.04;
const VOTES = 9;

const close = (a, b) => Math.abs(a / b - 1) < SAME_TEMPO;

/** The tempo most votes agree on. A tie keeps the current one, so it doesn't flip back and forth. */
export function pickTempo(votes, current = null) {
  let best = null, bestScore = -1;
  for (const v of votes) {
    const group = votes.filter((x) => close(x, v));
    const score = group.length + (current && close(v, current) ? 0.5 : 0);
    if (score > bestScore) { bestScore = score; best = group.sort((a, b) => a - b)[group.length >> 1]; }
  }
  return best;
}

/** How much of the sound's attack lands on a tempo's 16th-note grid, beyond what chance would give. */
function gridFit(flux, { bpm, offset, novelty }) {
  const step = 60 / bpm / 4, near = 0.025;
  let on = 0, all = 0;
  for (let i = 0; i < novelty.length; i++) {
    const x = (flux.t0 + i * flux.hopSec - offset) / step;
    if (Math.abs(x - Math.round(x)) * step <= near) on += novelty[i];
    all += novelty[i];
  }
  return all ? on / all - (2 * near) / step : 0;
}

/**
 * Tempo of one window. On short windows, 2/3 or 3/2 of the real tempo can score about as
 * well as the real one (82 vs 123 BPM), so check which one's grid the hits really fall on.
 */
export function windowTempo(flux) {
  const { bpm } = estimateTempo(flux);
  let best = bpm, bestFit = -Infinity;
  for (const k of [1, 1.5, 2 / 3]) {
    if (bpm * k < 75 || bpm * k > 190) continue;
    const t = estimateTempo(flux, bpm * k);
    const fit = gridFit(flux, t) + (k === 1 ? 0.03 : 0); // only switch when it's clearly better
    if (fit > bestFit) { bestFit = fit; best = t.bpm; }
  }
  return best;
}

export class LiveCharter {
  constructor(rate) {
    this.inRate = rate;
    this.rate = rate;
    this.parts = [];      // downsampled audio still inside the window
    this.partsStart = 0;  // sample index of parts[0]
    this.length = 0;      // samples so far
    this.done = 0;        // song time charted up to
    this.nextStep = FIRST_CHART;
    this.votes = [];
    this.bpm = null;
    this.barPhase = null;
    this.lastBeat = -Infinity;
    this.ends = {};       // where the last note of each difficulty ends
  }

  get seconds() {
    return this.length / this.rate;
  }

  /** Add mono samples. Returns new notes when there are some, else null. */
  push(samples) {
    const { data, rate } = downsample(samples, this.inRate);
    this.rate = rate;
    this.parts.push(data);
    this.length += data.length;
    while (this.length - this.partsStart - this.parts[0].length > WINDOW * rate) this.partsStart += this.parts.shift().length;
    if (this.seconds < this.nextStep) return null;
    this.nextStep = this.seconds + EVERY;
    return this._step(this.seconds - MARGIN);
  }

  /** The song is over at `end` seconds: chart what's left. */
  finish(end = this.seconds) {
    return this.seconds < 4 || end <= this.done ? null : this._step(Math.min(end, this.seconds));
  }

  _step(until) {
    const audio = new Float32Array(this.length - this.partsStart);
    let at = 0;
    for (const p of this.parts) { audio.set(p, at); at += p.length; }
    const start = this.partsStart / this.rate;

    // One odd stretch shouldn't change the tempo, so windows vote on it.
    const flux = spectralFlux(audio, this.rate);
    if (!this.votes.length) {
      const len = Math.floor(audio.length * 0.7);
      for (const k of [0, 0.15, 0.3]) {
        const from = Math.floor(audio.length * k);
        this.votes.push(windowTempo(spectralFlux(audio.subarray(from, from + len), this.rate)));
      }
    }
    this.votes.push(windowTempo(flux));
    this.votes = this.votes.slice(-VOTES);
    this.bpm = pickTempo(this.votes, this.bpm);

    const beats = trackBeats(flux, estimateTempo(flux, this.bpm).bpm);
    const charts = buildCharts(flux, beats);
    this.barPhase ??= charts.barPhase;
    const beatLen = 60 / charts.bpm;
    const fresh = (t) => t >= this.done && t < until;

    const out = { bpm: charts.bpm, barPhase: this.barPhase, beats: [], difficulties: {} };
    for (const b of beats) {
      const t = b + start;
      if (!fresh(t) || t - this.lastBeat < beatLen * 0.6) continue;
      out.beats.push(round3(t));
      this.lastBeat = t;
    }
    for (const d of DIFFICULTY_ORDER) {
      out.difficulties[d] = this._take(d, charts.difficulties[d], start, fresh, DIFFS[d].gap * beatLen);
    }
    this.done = until;
    return out;
  }

  /** Notes from this step's new stretch, leaving a playable gap after the previous step's last one. */
  _take(diff, notes, start, fresh, gap) {
    const earliest = (this.ends[diff] ?? -Infinity) + gap * 0.9;
    const out = notes
      .map((n) => ({ ...n, time: round3(n.time + start) }))
      .filter((n) => fresh(n.time) && n.time >= earliest);
    for (const n of out) this.ends[diff] = Math.max(this.ends[diff] ?? -Infinity, n.time + (n.duration || 0));
    return out;
  }
}
