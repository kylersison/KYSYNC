import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accuracyOf, gradeOf, badgeOf, statsOf } from '../src/grading.js';
import { Judge } from '../src/judge.js';
import { chartLevel } from '../src/rating.js';

const c = (perfect, great = 0, good = 0, miss = 0) => ({ perfect, great, good, miss });

test('grades: all perfect, no misses, a few, a handful, more', () => {
  const grade = (...counts) => gradeOf({ counts: c(...counts) });
  assert.equal(grade(200), 'SS');
  assert.equal(grade(199, 1), 'S');
  assert.equal(grade(110, 70, 20), 'S', 'no misses, some early or late');
  assert.equal(grade(20, 90, 90), 'S', 'no misses, but mostly early or late');
  assert.equal(grade(199, 0, 0, 1), 'A', 'one miss is not an S');
  assert.equal(grade(194, 0, 0, 6), 'A');
  assert.equal(grade(100, 60, 34, 6), 'A', 'timing only matters at the top');
  assert.equal(grade(193, 0, 0, 7), 'B');
  assert.equal(grade(186, 0, 0, 14), 'B');
  assert.equal(grade(185, 0, 0, 15), 'C');
  assert.equal(grade(170, 0, 0, 30), 'C');
  assert.equal(grade(169, 0, 0, 31), 'D');
  assert.equal(grade(9, 0, 0, 1), 'A', 'one miss in a short chart');
  assert.equal(grade(0), '—');
});

test('without a miss it is an S, whatever else went wrong', () => {
  // a real run: 434 of 434 hit, a few holds let go of early
  assert.equal(gradeOf({ counts: c(378, 54, 2), holdsResolved: 60, holdKept: 59.4 }), 'S');
  const play = (up) => {
    const j = new Judge([{ time: 1, lane: 0, duration: 2 }, { time: 4, lane: 1 }]);
    j.press(0, 1);
    j.release(0, up);
    j.press(1, 4);
    return gradeOf(j);
  };
  assert.equal(play(3), 'SS');
  for (const up of [2.7, 1.8, 1.1]) assert.equal(play(up), 'S', `let go at ${up}`);
});

test('hold tails count toward accuracy', () => {
  assert.equal(accuracyOf(c(10), 2, 2), 1);
  assert.ok(accuracyOf(c(10), 2, 1) < 1);
  assert.equal(gradeOf({ counts: c(10), holdsResolved: 2, holdKept: 1.5 }), 'S', 'all perfect taps but a broken hold is not SS');
  const j = new Judge([{ time: 1, lane: 0, duration: 1 }, { time: 3, lane: 1 }]);
  j.press(0, 1.0);
  j.release(0, 1.5); // let go halfway
  j.update(4);       // second note missed
  assert.equal(j.holdsResolved, 1);
  assert.ok(Math.abs(j.holdKept - 0.5) < 0.01);
  assert.ok(Math.abs(j.accuracy - (1 + 0.5 * 0.5) / (2 + 0.5)) < 1e-9);
});

test('badges', () => {
  assert.equal(badgeOf({ counts: c(10), maxCombo: 10 }), 'All perfect');
  assert.equal(badgeOf({ counts: c(8, 2), maxCombo: 10 }), 'Full combo');
  assert.equal(badgeOf({ counts: c(8, 1, 0, 1), maxCombo: 8 }), '');
});

test('levels rise with notes and rhythm', () => {
  const grid = { bpm: 120, offset: 0 };
  const quarters = Array.from({ length: 64 }, (_, i) => ({ time: i * 0.5, lane: 2, duration: 0 }));
  const sixteenths = Array.from({ length: 64 }, (_, i) => ({ time: i * 0.5 + (i % 2 ? 0.125 : 0), lane: i % 5, duration: 0 }));
  const dense = Array.from({ length: 256 }, (_, i) => ({ time: i * 0.125, lane: i % 5, duration: 0 }));
  const a = chartLevel(quarters, grid), b = chartLevel(sixteenths, grid), d = chartLevel(dense, grid);
  assert.ok(b.level > a.level, `16ths + lane moves (${b.level}) harder than quarters (${a.level})`);
  assert.ok(d.level > b.level, `more notes (${d.level}) harder (${b.level})`);
  assert.ok(d.level <= 10 && a.level >= 1);
});

test('results stats: notes hit, holds kept, early and late, spread', () => {
  const s = statsOf({ counts: { perfect: 2, great: 2, good: 0, miss: 1 }, holdsResolved: 2, holdKept: 1.5, deltas: [-0.06, 0.06, 0.01, -0.01] });
  assert.equal(s.notes, 5);
  assert.equal(s.hit, 4);
  assert.equal(s.held, 0.75);
  assert.equal(s.early, 1);
  assert.equal(s.late, 1);
  assert.ok(Math.abs(s.meanMs) < 1e-9);
  assert.ok(s.spreadMs > 40 && s.spreadMs < 45);
  const none = statsOf({ counts: { perfect: 0, great: 0, good: 0, miss: 0 } });
  assert.equal(none.held, null);
  assert.equal(none.spreadMs, null);
  assert.equal(none.meanMs, 0);
});
