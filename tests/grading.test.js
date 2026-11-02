import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accuracyOf, gradeOf, badgeOf } from '../src/grading.js';
import { Judge } from '../src/judge.js';
import { chartLevel } from '../src/rating.js';
import { normalizeChart } from '../src/chart.js';
import { buildDemoChart } from '../src/demoSong.js';

const c = (perfect, great = 0, good = 0, miss = 0) => ({ perfect, great, good, miss });

test('grades: misses cap the letter, SS needs every note perfect', () => {
  assert.equal(gradeOf({ counts: c(200) }), 'SS');
  assert.equal(gradeOf({ counts: c(199, 1) }), 'S');
  assert.equal(gradeOf({ counts: c(198, 0, 0, 2) }), 'S', '1% missed still S');
  assert.equal(gradeOf({ counts: c(196, 0, 0, 4) }), 'A', '98% accuracy but 2% missed caps at A');
  assert.equal(gradeOf({ counts: c(180, 0, 0, 20) }), 'B', '10% missed caps at B');
  assert.equal(gradeOf({ counts: c(50, 0, 0, 50) }), 'D');
  assert.equal(gradeOf({ counts: c(0) }), '—');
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

test('levels rise with difficulty and with notes / rhythm', () => {
  const chart = normalizeChart(buildDemoChart());
  const lv = ['easy', 'medium', 'hard', 'expert'].map((d) => chartLevel(chart.difficulties[d], chart).level);
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i] >= lv[i - 1], `levels ${lv}`);
  assert.ok(lv[0] <= 3 && lv[3] >= 5, `levels ${lv}`);

  const grid = { bpm: 120, offset: 0 };
  const quarters = Array.from({ length: 64 }, (_, i) => ({ time: i * 0.5, lane: 2, duration: 0 }));
  const sixteenths = Array.from({ length: 64 }, (_, i) => ({ time: i * 0.5 + (i % 2 ? 0.125 : 0), lane: i % 5, duration: 0 }));
  const dense = Array.from({ length: 256 }, (_, i) => ({ time: i * 0.125, lane: i % 5, duration: 0 }));
  const a = chartLevel(quarters, grid), b = chartLevel(sixteenths, grid), d = chartLevel(dense, grid);
  assert.ok(b.level > a.level, `16ths + lane moves (${b.level}) harder than quarters (${a.level})`);
  assert.ok(d.level > b.level, `more notes (${d.level}) harder (${b.level})`);
  assert.ok(d.level <= 10 && a.level >= 1);
});
