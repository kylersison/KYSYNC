import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Judge, gradeFor } from '../src/judge.js';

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
