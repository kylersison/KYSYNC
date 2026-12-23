// Judge: owns note state, hit detection, scoring and combo.
// Pure logic with no DOM or audio, so it can be unit tested in Node.
//
// All times are in seconds on the song clock (0 = start of the audio file).
//
// A note with `lift: true` ends in a lift (src/lifts.js): you press the note, and let go at its end.
// Both are judged, so in here it's two entries: the hold, hit by press(), and the lift at its end,
// hit by release().
//
// Only the right key at the right time scores. A press that hits nothing while a note could be hit
// (a wrong key, or the right one again) turns that note into a miss, also if it was hit already, so
// pressing everything gets you nothing. Away from any note you can press what you like (see _stray).

import {
  LANE_COUNT, WINDOWS, POINTS, SUSTAIN_POINTS_PER_SEC,
  HOLD_RELEASE_GRACE, COMBO_PER_MULT, MAX_MULT,
} from './constants.js';
import { accuracyOf, HOLD_DROPPED } from './grading.js';

export function gradeFor(absDelta) {
  if (absDelta <= WINDOWS.perfect) return 'perfect';
  if (absDelta <= WINDOWS.great) return 'great';
  if (absDelta <= WINDOWS.good) return 'good';
  return null;
}

export class Judge {
  constructor(notes) {
    this.notes = notes
      .flatMap((n) => (n.lift
        ? [{ ...n, lift: false, endsInLift: true }, { time: n.time + n.duration, lane: n.lane, lift: true }]
        : [n]))
      .map((n, i) => ({
        id: i,
        time: n.time,
        lane: n.lane,
        duration: n.duration || 0,
        lift: !!n.lift,     // the moment to let go, at the end of a hold
        endsInLift: !!n.endsInLift, // the hold it belongs to
        result: null,       // 'perfect' | 'great' | 'good' | 'miss'
        delta: 0,           // hit time - note time (negative = early)
        holdState: null,    // 'held' | 'broken' | 'done'
        sustainScored: 0,   // seconds of sustain already scored
        points: 0,          // all it scored, sustain included
        spoiled: false,     // missed because of a wrong or extra press
        pressed: false,     // missed, and the press meant for it came anyway
      }))
      .sort((a, b) => a.time - b.time || a.lane - b.lane);

    this.lanes = Array.from({ length: LANE_COUNT }, () => []);
    for (const n of this.notes) this.lanes[n.lane].push(n);
    this.cursor = new Array(LANE_COUNT).fill(0);
    this.activeHolds = new Set();

    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.counts = { perfect: 0, great: 0, good: 0, miss: 0 };
    this.deltas = [];
    this.events = []; // drained by the renderer for popups / effects
    this.holdsResolved = 0; // holds that are over (held, broken, or head missed)
    this.holdKept = 0;      // sum of the fraction of each of those holds you held
    this.drops = 0;         // holds you let go of early enough to count as a mistake
    this.spoils = 0;        // misses that came from a wrong or extra press

    this.lastNoteEnd = this.notes.reduce((m, n) => Math.max(m, n.time + n.duration), 0);
  }

  /** Add notes that come after every note so far (songs charted while they play). */
  add(notes) {
    for (const n of new Judge(notes).notes) { // lifts are already split off in there
      n.id = this.notes.length;
      this.notes.push(n);
      this.lanes[n.lane].push(n);
      this.lastNoteEnd = Math.max(this.lastNoteEnd, n.time + n.duration);
    }
  }

  /** Drop the notes from `end` on: the recording was cut there. */
  trim(end) {
    let dropped = false;
    for (const list of this.lanes) {
      while (list.length && !list.at(-1).result && list.at(-1).time >= end) { list.pop(); dropped = true; }
    }
    if (!dropped) return;
    this.notes = this.notes.filter((n) => n.result || n.time < end);
    this.lastNoteEnd = this.notes.reduce((m, n) => Math.max(m, n.time + n.duration), 0);
  }

  get multiplier() {
    return Math.min(MAX_MULT, 1 + Math.floor(this.combo / COMBO_PER_MULT));
  }

  get judged() {
    const c = this.counts;
    return c.perfect + c.great + c.good + c.miss;
  }

  get accuracy() {
    return accuracyOf(this.counts, this.holdsResolved, this.holdKept);
  }

  _endHold(n, kept) {
    n.kept = Math.max(0, Math.min(1, kept));
    // Without its head it's a miss already, and one with a lift gets its miss there.
    n.dropped = n.result !== 'miss' && !n.endsInLift && n.kept < HOLD_DROPPED;
    this.holdsResolved++;
    this.holdKept += n.kept;
    this.drops += n.dropped;
  }

  get meanDeltaMs() {
    if (!this.deltas.length) return 0;
    return (this.deltas.reduce((a, b) => a + b, 0) / this.deltas.length) * 1000;
  }

  // Skip judged notes and auto-miss notes whose window has closed.
  // Returns the next note that can still be hit in this lane.
  _advance(lane, t) {
    const list = this.lanes[lane];
    let i = this.cursor[lane];
    while (i < list.length) {
      const n = list[i];
      if (n.result) { i++; continue; }
      if (t - n.time > WINDOWS.good) { this._miss(n); i++; continue; }
      break;
    }
    this.cursor[lane] = i;
    return list[i] || null;
  }

  _miss(n) {
    n.result = 'miss';
    this.counts.miss++;
    this.combo = 0;
    if (n.duration > 0) this._endHold(n, 0);
    this.events.push({ type: 'miss', lane: n.lane });
  }

  _score(n, points) {
    n.points += points;
    this.score += points;
  }

  _scoreSustain(n, t) {
    const held = Math.min(t, n.time + n.duration) - n.time;
    if (held > n.sustainScored) {
      this._score(n, (held - n.sustainScored) * SUSTAIN_POINTS_PER_SEC * this.multiplier);
      n.sustainScored = held;
    }
  }

  /** Call every frame with the current (offset-corrected) song time. */
  update(t) {
    for (let lane = 0; lane < LANE_COUNT; lane++) this._advance(lane, t);
    for (const n of this.activeHolds) {
      this._scoreSustain(n, t);
      if (t >= n.time + n.duration) {
        n.holdState = 'done';
        this.activeHolds.delete(n);
        this._endHold(n, 1);
        this.events.push({ type: 'holdDone', lane: n.lane });
      }
    }
  }

  /** Key pressed. Returns the note that was hit, or null. */
  press(lane, t) {
    let n = this._advance(lane, t);
    // Pressing never hits a lift: it only gets the finger down for it.
    const forLift = !!n?.lift;
    if (forLift) n = this.lanes[lane].find((m, i) => i > this.cursor[lane] && !m.lift && !m.result);
    const off = n ? Math.abs(t - n.time) : Infinity;
    // The right press for a note a wrong one already spoiled. It can't count for the next note instead.
    const spoiled = this.lanes[lane].findLast((m) => m.spoiled && !m.pressed && Math.abs(t - m.time) <= Math.min(off, WINDOWS.good));
    if (spoiled) { spoiled.pressed = true; return null; }
    const grade = gradeFor(off);
    if (!grade) {
      if (!forLift) this._stray(lane, t);
      return null;
    }

    this._hit(n, grade, t);
    if (n.duration > 0) {
      n.holdState = 'held';
      this.activeHolds.add(n);
    }
    return n;
  }

  /**
   * A press that hit nothing. If a note could be hit right now, that note is a miss: the nearest one,
   * or both of a chord. Free are a press on a hold's tail, and one that's just too late for its note.
   */
  _stray(lane, t) {
    const own = this.lanes[lane].findLast((n) => n.result && n.time <= t);
    if (own && t < own.time + own.duration) return;
    if (own?.result === 'miss' && !own.pressed && t - own.time <= WINDOWS.good * 2) { own.pressed = true; return; }

    let nearest = null;
    for (const n of this.notes) {
      const off = Math.abs(n.time - t);
      if (off <= WINDOWS.good && !(off >= Math.abs(nearest?.time - t))) nearest = n;
    }
    if (!nearest) return;
    const spoiled = this.notes.filter((n) => Math.abs(n.time - nearest.time) < 0.005 && n.result !== 'miss');
    if (!spoiled.length) return; // one wrong press has spoiled it already
    this.events.push({ type: 'stray', lane, again: spoiled.some((n) => n.lane === lane) });
    this._takeBack(spoiled.filter((n) => n.result));
    for (const n of spoiled) {
      this._miss(n);
      n.spoiled = true;
      this.spoils++;
    }
  }

  /** Undo hits, as if these notes weren't played yet. */
  _takeBack(hits) {
    if (!hits.length) return;
    this.maxCombo = Math.max(Math.min(...hits.map((n) => n.maxBefore)), this.combo - hits.length);
    for (const n of hits) {
      this.counts[n.result]--;
      this.score -= n.points;
      n.points = 0;
      n.pressed = true;
      if (!n.lift) this.deltas.splice(this.deltas.lastIndexOf(n.delta), 1);
      if (n.duration > 0 && !this.activeHolds.delete(n)) { // its hold was over too
        this.holdsResolved--;
        this.holdKept -= n.kept;
        this.drops -= n.dropped;
      }
      n.holdState = null;
      n.result = null;
    }
  }

  _hit(n, grade, t) {
    n.result = grade;
    n.maxBefore = this.maxCombo;
    n.delta = t - n.time;
    this._advance(n.lane, t); // past n
    this.counts[grade]++;
    this._score(n, POINTS[grade] * this.multiplier);
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    // Letting go is naturally a bit later than pressing, so lifts say nothing about your audio offset.
    if (!n.lift) this.deltas.push(n.delta);
    this.events.push({ type: 'hit', lane: n.lane, grade, delta: n.delta, lift: n.lift });
  }

  /**
   * Key released. Hits the lane's next note if that's a lift, and ends any hold in the lane.
   * Returns the lift that was hit, or null. Letting go too early for a lift costs nothing by itself:
   * press again and there's still time to hit it.
   */
  release(lane, t) {
    const n = this._advance(lane, t);
    const grade = n?.lift ? gradeFor(Math.abs(t - n.time)) : null;
    // A hold that ends in a lift was held long enough if the lift was hit.
    this.drop(lane, grade ? Infinity : t);
    if (!grade) return null;
    this._hit(n, grade, t);
    return n;
  }

  /** End any hold in this lane, without counting it as a lift (pausing lets go of every key). */
  drop(lane, t) {
    for (const n of this.activeHolds) {
      if (n.lane !== lane) continue;
      const end = n.time + n.duration;
      if (t < end - HOLD_RELEASE_GRACE) {
        this._scoreSustain(n, t);
        n.holdState = 'broken';
        this._endHold(n, n.sustainScored / n.duration);
        this.events.push({ type: 'holdBreak', lane });
      } else {
        this._scoreSustain(n, end);
        n.holdState = 'done';
        this._endHold(n, 1);
        this.events.push({ type: 'holdDone', lane });
      }
      this.activeHolds.delete(n);
    }
  }

  isFinished() {
    return this.activeHolds.size === 0 &&
      this.lanes.every((list, lane) => this.cursor[lane] >= list.length);
  }
}
