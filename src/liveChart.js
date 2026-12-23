// Charts a song while it's still coming in. Uses the same steps as analysis.js, but on the
// last WINDOW seconds at a time, and hands out notes in order: once given, a note never moves.
// With the trained model (src/ml/) the notes are the model's, for the full song and for each
// instrument. Without it, or when it fails, they come from analysis.js, for the full song only.
// Pure logic, no DOM: runs in a worker in the browser and in Node for tests.

import {
  DIFFS, downsample, spectralFlux, estimateTempo, trackBeats, buildCharts, round3,
} from './analysis.js';
import { DIFFICULTY_ORDER, INSTRUMENTS } from './constants.js';
import { arrange, fit, newLine } from './ml/arrange.js';
import { addLifts } from './lifts.js';

export const FIRST_CHART = 10; // seconds of song needed before the first notes
const WINDOW = 20;             // seconds each step looks at
const EVERY = 2;               // seconds of new song per step
const MARGIN = 2;              // the newest seconds aren't charted yet: hits there may be cut off
const SAME_TEMPO = 0.04;
const VOTES = 9;
export const LATE = 0.012;      // seconds after a hit that the beat finder places it, on drums and on real songs
const WAIT = 4;                // seconds a hold that's still ringing is kept back, to hear how long it is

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

/**
 * The last moment before `until` that's an eighth of a beat ahead of a beat. The model's notes sit
 * on the beat grid, which moves a few ms from step to step. Nothing is that close to this spot, so
 * a note at the join can't be lost or given twice.
 */
function beforeBeat(beats, until, beatLen) {
  return beats.map((b) => b - beatLen / 8).findLast((t) => t <= until) ?? until;
}

/** Notes as the model gives them: { time, lanes, hold }, one for all lanes hit together. */
function onsetsOf(notes) {
  const out = [];
  for (const { time, lane, duration } of notes) {
    if (out.at(-1)?.time !== time) out.push({ time, lanes: [], hold: 0 });
    out.at(-1).lanes.push(lane);
    out.at(-1).hold = Math.max(out.at(-1).hold, duration || 0);
  }
  return out;
}

export class LiveCharter {
  /** model: from src/ml/model.js, or null. It can also be set later, while the song plays. */
  constructor(rate, model = null) {
    this.model = model;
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
    this.beatCount = 0;   // beats handed out
    this.leads = new Map(); // which instrument the full song follows, per half bar
    this.given = {};      // the model's own notes handed out so far, per instrument, in song time
    this.lines = {};      // for every choice and difficulty: how far its notes are handed out
    for (const name in INSTRUMENTS) this.lines[name] = Object.fromEntries(DIFFICULTY_ORDER.map((d) => [d, newLine()]));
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
    return this.seconds < 4 || end <= this.done ? null : this._step(Math.min(end, this.seconds), true);
  }

  _step(until, last = false) {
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

    const stop = last ? until : beforeBeat(beats, until - start, beatLen) + start;
    const learned = this._learn(audio, beats, start, stop, beatLen);
    if (learned) {
      until = stop;
      this.leads = learned.leads;
    }

    const out = { bpm: charts.bpm, barPhase: this.barPhase, beats: [] };
    for (const b of beats) {
      const t = b + start;
      if (t < this.done || t >= until || t - this.lastBeat < beatLen * 0.6) continue;
      out.beats.push(round3(t));
      this.lastBeat = t;
    }
    this.beatCount += out.beats.length;

    this.done = until;
    const chart = (name) => Object.fromEntries(DIFFICULTY_ORDER.map((d) => [d, learned
      ? this._give(this.lines[name][d], learned.charts[name][d], until, last)
      : this._take(this.lines[name][d], charts.difficulties[d], start, until, DIFFS[d].gap * beatLen)]));
    out.difficulties = chart('full');
    if (this.model) {
      out.parts = {};
      for (const name in INSTRUMENTS) {
        if (name === 'full') continue;
        out.parts[name] = chart(name);
        if (learned) (this.given[name] ??= []).push(...onsetsOf(out.parts[name].expert));
      }
    }
    out.done = round3(this.done); // no chart gets more notes before this
    return this._heard(out, last ? until : Infinity, beats.map((b) => b + start - LATE), beatLen);
  }

  /**
   * What the player gets: every time moved to where the hit is heard, no hold running past the
   * song's end, and some notes turned into lifts. In here everything stays on the beat finder's
   * clock, which the model learned on. beats: this window's beats, as they're heard.
   */
  _heard(out, end, beats, beatLen) {
    const at = (time) => round3(Math.max(0, time - LATE));
    const chart = (name, levels) => Object.fromEntries(Object.entries(levels).map(([d, notes]) => {
      const line = this.lines[name][d];
      const heard = addLifts(notes.map((n) => (
        { ...n, time: at(n.time), duration: round3(fit(n.duration || 0, end - n.time, beatLen)) })), { level: d, beats, beatLen, last: line.lift });
      for (const n of heard) if (n.lift) line.lift = n.time + n.duration;
      return [d, heard];
    }));
    const heard = { ...out, beats: out.beats.map(at), difficulties: chart('full', out.difficulties) };
    if (out.parts) heard.parts = Object.fromEntries(Object.entries(out.parts).map(([name, levels]) => [name, chart(name, levels)]));
    return heard;
  }

  /** The model's charts for this window, or null. Whatever goes wrong in there, the song goes on. */
  _learn(samples, beats, start, until, beatLen) {
    if (!this.model) return null;
    try {
      // Count the beats through the whole song, so bar lines stay where they are.
      const next = beats.findIndex((b) => b + start >= this.done && b + start - this.lastBeat >= beatLen * 0.6);
      const firstBeat = this.beatCount - (next < 0 ? beats.length : next) - this.barPhase;
      const answer = this.model.analyse({ samples, rate: this.rate, beats, firstBeat, past: this._past(start) });
      if (!answer) return null; // still loading
      return arrange(answer.parts, { beats, start, firstBeat, until, leads: this.leads, lines: this.lines });
    } catch (err) {
      if (!this.failed) console.warn('The chart model failed, so these notes are made without it:', err);
      this.failed = true;
      return null;
    }
  }

  /** Notes already handed out in this window, timed from its start: the model carries on from them. */
  _past(start) {
    const past = {};
    for (const name in this.given) {
      this.given[name] = this.given[name].filter((n) => n.time >= start);
      past[name] = this.given[name].map((n) => ({ ...n, time: n.time - start }));
    }
    return past;
  }

  /** Hand-written notes from this step's new stretch, leaving a playable gap after the last one. */
  _take(line, notes, start, until, gap) {
    const earliest = line.end + gap * 0.9;
    return this._handOut(line, notes
      .map((n) => ({ ...n, time: round3(n.time + start) }))
      .filter((n) => n.time >= line.done && n.time < until && n.time >= earliest), until);
  }

  /**
   * The model's notes from this step's new stretch (arrange already made them fit the last one).
   * A hold that rings past the end waits for the next step, which hears how long it really is.
   */
  _give(line, notes, until, last) {
    const fresh = notes.filter((n) => n.time >= line.done && n.time < until);
    const ringing = last ? null : fresh.find((n) => n.time > until - WAIT && n.time + n.duration > until);
    if (ringing) {
      const before = fresh.findLast((n) => n.time < ringing.time);
      until = before ? ringing.time - Math.min(0.04, (ringing.time - before.time) / 2) : line.done;
    }
    return this._handOut(line, fresh.filter((n) => n.time < until), until);
  }

  _handOut(line, notes, until) {
    for (const n of notes) {
      const end = n.time + (n.duration || 0);
      line.time = n.time;
      line.lane = n.lane;
      line.end = Math.max(line.end, end);
      if (n.duration) line.held[n.lane] = end;
    }
    line.done = until;
    this.done = Math.min(this.done, until);
    return notes;
  }
}
