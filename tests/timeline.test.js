import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, playedParts } from '../src/timeline.js';
import { chartLive, joined } from './fakeModel.js';
import { DIFFICULTY_ORDER, INSTRUMENTS } from '../src/constants.js';

test('clock', () => {
  assert.deepEqual([-1.5, 0, 59.9, 60, 208.2, 600].map(clock), ['0:00', '0:00', '0:59', '1:00', '3:28', '10:00']);
});

test('notes close together are one part, and rests split them', () => {
  assert.deepEqual(playedParts([]), []);
  assert.deepEqual(playedParts([
    { time: 1, duration: 3 }, { time: 1.5, duration: 0 }, { time: 5, duration: 0 }, // the hold ends at 4, so this isn't a rest
    { time: 7, duration: 0 }, { time: 8 },
  ]), [{ start: 1, end: 5 }, { start: 7, end: 8 }]);
});

test('no note ever comes from before the charted time', () => {
  // long holds are kept back until it's known how long they are, which holds back the charted time
  const vocals = Array.from({ length: 12 }, (_, i) => ({ beat: i * 6, sub: 0, p: 0.9, lanes: [i % 5], hold: 5 }));
  const steps = chartLive({ vocals, lead: [], bass: [], drums: [] }, 36);
  let known = 0;
  for (const s of steps) {
    for (const i in INSTRUMENTS) {
      for (const d of DIFFICULTY_ORDER) for (const n of joined([s], i, d)) assert.ok(n.time >= known - 0.02, `${i} ${d} at ${n.time}, charted to ${known}`);
    }
    assert.ok(s.done >= known);
    known = s.done;
  }
  assert.ok(known > 34);
});
