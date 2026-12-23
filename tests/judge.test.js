import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Judge, gradeFor } from '../src/judge.js';
import { gradeOf } from '../src/grading.js';

test('grade windows', () => {
  assert.equal(gradeFor(0.01), 'perfect');
  assert.equal(gradeFor(0.06), 'great');
  assert.equal(gradeFor(0.1), 'good');
  assert.equal(gradeFor(0.2), null);
});

test('hit, ghost tap, and auto-miss', () => {
  const j = new Judge([
    { time: 1, lane: 0 },
    { time: 2, lane: 0 },
    { time: 3, lane: 1 },
  ]);
  assert.equal(j.press(0, 0.5), null, 'way-early press is a ghost tap');
  assert.equal(j.press(0, 1.02).result, 'perfect');
  assert.equal(j.combo, 1);
  j.update(2.5); // lane-0 note at t=2 passes unhit
  assert.equal(j.counts.miss, 1);
  assert.equal(j.combo, 0);
  assert.equal(j.press(1, 2.95).result, 'great');
  assert.ok(j.isFinished());
});

test('hold notes score sustain and can be broken', () => {
  const j = new Judge([
    { time: 1, lane: 2, duration: 1 },
    { time: 3, lane: 2, duration: 1 },
  ]);
  j.press(2, 1);
  j.update(1.5);
  const mid = j.score;
  j.update(2.0);
  assert.ok(j.score > mid, 'sustain adds score while held');
  assert.equal(j.notes[0].holdState, 'done');

  j.press(2, 3);
  j.release(2, 3.3);
  assert.equal(j.notes[1].holdState, 'broken');
  assert.equal(j.combo, 2, 'breaking a hold does not break combo');
});

test('releasing just before the end counts as a full hold', () => {
  const j = new Judge([{ time: 1, lane: 0, duration: 1 }]);
  j.press(0, 1);
  j.release(0, 1.95);
  assert.equal(j.notes[0].holdState, 'done');
});

test('multiplier climbs every 10 combo and caps at 4', () => {
  const notes = Array.from({ length: 50 }, (_, i) => ({ time: i * 0.5, lane: i % 5 }));
  const j = new Judge(notes);
  for (const n of notes) j.press(n.lane, n.time);
  assert.equal(j.combo, 50);
  assert.equal(j.multiplier, 4);
});

test('a lift: press the note, let go at its arrow', () => {
  const chart = [{ time: 1, lane: 0, duration: 0.5, lift: true }, { time: 2, lane: 0 }];
  const j = new Judge(chart);
  j.press(0, 1);
  const lift = j.release(0, 1.51);
  assert.equal(lift.result, 'perfect');
  assert.equal(j.combo, 2);
  assert.equal(j.press(0, 2).result, 'perfect');
  assert.ok(j.isFinished());
  assert.equal(j.deltas.length, 2, 'lifts leave the audio offset advice alone');

  // pressing at the arrow does nothing, but gets the finger down for it
  const late = new Judge(chart);
  assert.equal(late.press(0, 1.45), null);
  assert.equal(late.counts.miss, 1, 'only the press');
  assert.equal(late.release(0, 1.56).result, 'great');

  // after letting go too early there's still time to press again and hit the arrow
  const early = new Judge(chart);
  early.press(0, 1);
  assert.equal(early.release(0, 1.2), null);
  early.press(0, 1.3);
  assert.equal(early.release(0, 1.5).result, 'perfect');
  const stuck = new Judge(chart);
  stuck.press(0, 1);
  stuck.update(1.7);
  assert.equal(stuck.counts.miss, 1);
  assert.equal(stuck.release(0, 1.7), null);
});

test('a hold that ends in a lift: when you let go is judged too', () => {
  const chart = [{ time: 1, lane: 2, duration: 1, lift: true }];
  const play = (up) => {
    const j = new Judge(chart);
    j.press(2, 1);
    for (let t = 1; t < up; t += 0.016) j.update(t);
    j.release(2, up);
    j.update(3);
    assert.ok(j.isFinished());
    return j;
  };
  const clean = play(2.01);
  assert.deepEqual(clean.counts, { perfect: 2, great: 0, good: 0, miss: 0 });
  assert.equal(clean.accuracy, 1);
  const soon = play(1.89);
  assert.equal(soon.counts.good, 1);
  assert.equal(soon.holdKept, 1, 'hitting the lift early still finishes the hold');
  assert.equal(play(2.1).counts.good, 1);
  const half = play(1.5);
  assert.equal(half.counts.miss, 1);
  assert.ok(Math.abs(half.holdKept - 0.5) < 0.01);
  assert.ok(clean.score > soon.score && soon.score > half.score);
  assert.equal(play(2.5).counts.miss, 1, 'held too long');
});

test('pausing ends holds but never counts as a lift', () => {
  const j = new Judge([{ time: 1, lane: 0, duration: 1, lift: true }]);
  j.press(0, 1);
  j.drop(0, 1.95);
  assert.equal(j.counts.perfect, 1);
  assert.equal(j.notes[1].result, null, 'the lift can still be hit after the countdown');
  assert.equal(j.release(0, 2).result, 'perfect');
});

// ---------- wrong and extra presses ----------

const counts = (perfect, great = 0, good = 0, miss = 0) => ({ perfect, great, good, miss });

test('a wrong key together with the right one: no points, whichever came first', () => {
  for (const [first, second] of [[0, 2], [2, 0]]) {
    const j = new Judge([{ time: 0.5, lane: 1 }, { time: 1, lane: 2 }, { time: 2, lane: 1 }]);
    j.press(1, 0.5);
    j.press(first, 1);
    j.press(second, 1.02);
    assert.deepEqual(j.counts, counts(1, 0, 0, 1));
    assert.equal(j.score, 100, 'only the first note');
    assert.deepEqual([j.combo, j.maxCombo, j.deltas.length, j.spoils], [0, 1, 1, 1]);
    assert.equal(j.press(1, 2).result, 'perfect', 'the next note is not affected');
    assert.ok(j.isFinished());
  }
});

test('with no note close by, any key is free', () => {
  const j = new Judge([{ time: 1, lane: 0 }, { time: 2, lane: 0 }]);
  j.press(3, 0.8);
  j.press(0, 1);
  for (const lane of [0, 1, 2, 3, 4]) j.press(lane, 1.5);
  j.press(1, 1.85);
  j.press(0, 2);
  assert.deepEqual(j.counts, counts(2));
  assert.equal(j.combo, 2);
});

test('the right key twice spoils its note, and a wrong key both notes of a chord', () => {
  const twice = new Judge([{ time: 1, lane: 0 }]);
  twice.press(0, 0.95);
  twice.press(0, 1.03);
  assert.deepEqual([twice.counts, twice.score], [counts(0, 0, 0, 1), 0]);
  const chord = new Judge([{ time: 1, lane: 0 }, { time: 1, lane: 3 }]);
  chord.press(0, 1);
  chord.press(1, 1.01);
  chord.press(3, 1.02);
  assert.deepEqual([chord.counts, chord.score, chord.maxCombo], [counts(0, 0, 0, 2), 0, 0]);
  const clean = new Judge([{ time: 1, lane: 0 }, { time: 1, lane: 3 }]);
  clean.press(0, 0.97);
  clean.press(3, 1.05);
  assert.deepEqual(clean.counts, counts(1, 1), 'a chord does not have to be exactly together');
});

test('one wrong press costs one note, also in a fast run', () => {
  const j = new Judge([0, 1, 2, 3, 2, 1].map((lane, i) => ({ time: 1 + i * 0.1, lane })));
  j.press(0, 1);
  j.press(3, 1.1); // meant for lane 1
  j.press(1, 1.13); // corrected
  j.press(2, 1.2);
  j.press(3, 1.3);
  j.press(2, 1.4);
  j.press(1, 1.5);
  assert.equal(j.counts.miss, 1);
  assert.equal(j.counts.perfect, 5);
  // the same key again soon after: the press for a spoiled note doesn't take the next one
  const same = new Judge([{ time: 1, lane: 0 }, { time: 1.1, lane: 0 }]);
  same.press(2, 0.98);
  assert.equal(same.press(0, 1), null);
  assert.equal(same.press(0, 1.1).result, 'perfect');
});

test('a press just too late for its own note leaves the next one alone', () => {
  const j = new Judge([{ time: 1, lane: 0 }, { time: 1.25, lane: 1 }]);
  j.press(0, 1.14);
  j.press(1, 1.25);
  assert.deepEqual(j.counts, counts(1, 0, 0, 1));
  assert.equal(j.spoils, 0);
});

test('a spoiled hold gives nothing back, and getting a hold back is free', () => {
  const chart = [{ time: 1, lane: 0, duration: 1 }];
  const j = new Judge(chart);
  j.press(0, 1);
  j.update(1.05);
  assert.ok(j.score > 100);
  j.press(4, 1.06);
  j.update(1.5);
  j.release(0, 2);
  j.update(3);
  assert.ok(Math.abs(j.score) < 1e-9);
  assert.deepEqual([j.holdsResolved, j.holdKept, j.drops, j.activeHolds.size], [1, 0, 0, 0]);
  assert.equal(j.accuracy, 0);
  // let go right away, then spoiled: the drop is not counted on top of the miss
  const quick = new Judge(chart);
  quick.press(0, 1);
  quick.release(0, 1.03);
  assert.equal(quick.drops, 1);
  quick.press(4, 1.06);
  assert.deepEqual([quick.counts.miss, quick.drops, quick.holdsResolved], [1, 0, 1]);
  const back = new Judge([...chart, { time: 1.5, lane: 1 }]);
  back.press(0, 1);
  back.release(0, 1.4);
  back.press(0, 1.45);
  back.press(1, 1.5);
  assert.equal(back.counts.miss, 0);
});

/** A chart with chords, holds and lifts, down to 16ths. */
function chartOf(n, gap) {
  return Array.from({ length: n }, (_, i) => i).flatMap((i) => {
    const note = { time: 1 + i * gap, lane: (i * 3) % 5 };
    if (i % 16 === 15) return [];
    if (i % 16 === 14) return [{ ...note, duration: gap * 1.4, lift: i % 32 === 14 }];
    return i % 8 === 0 ? [{ ...note, lane: 0 }, { ...note, lane: 3 }] : [note];
  });
}

test('spamming gets nothing: every key at once, or one after another', () => {
  for (const gap of [0.15, 0.25, 0.5]) {
    const chart = chartOf(200, gap);
    for (const every of [0.05, 0.08, 0.11, 0.16]) {
      for (const roll of [0, 0.02]) {
        const j = new Judge(chart);
        for (let t = 0.5; t < 2 + 200 * gap; t += every) {
          j.update(t);
          for (let lane = 0; lane < 5; lane++) { j.press(lane, t + lane * roll / 5); }
          for (let lane = 0; lane < 5; lane++) j.release(lane, t + roll + 0.02);
        }
        j.update(1000);
        const share = 1 - j.counts.miss / j.notes.length;
        assert.ok(share < 0.1, `every ${every} s, notes ${gap} s apart: ${share} hit`);
        assert.equal(gradeOf(j), 'D');
        assert.equal(j.judged, j.notes.length);
        assert.ok(j.score >= -1e-6);
      }
    }
  }
});

test('an ordinary player, early and late but on the right keys, is never punished', () => {
  let seed = 5;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const wobble = () => (rand() + rand() + rand() - 1.5) * 0.075; // up to 112 ms off, mostly within 40
  for (const gap of [0.25, 0.4]) {
    const j = new Judge(chartOf(400, gap));
    const does = j.notes.flatMap((n) => {
      const t = n.time + wobble();
      if (n.lift) return [{ t, up: true, lane: n.lane }];
      const down = { t, lane: n.lane };
      return n.endsInLift ? [down] : [down, { t: n.duration ? n.time + n.duration : t + 0.05, up: true, lane: n.lane }];
    }).sort((a, b) => a.t - b.t);
    for (const { t, up, lane } of does) { j.update(t); if (up) j.release(lane, t); else j.press(lane, t); }
    j.update(1000);
    assert.equal(j.spoils, 0);
    assert.equal(j.counts.miss, 0);
    assert.equal(gradeOf(j), 'S');
  }
});
