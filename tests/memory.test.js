import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recall, remember } from '../src/memory.js';
import { wholeSong } from '../src/timeline.js';
import { DIFFICULTY_ORDER, INSTRUMENTS } from '../src/constants.js';

const levels = (notes) => Object.fromEntries(DIFFICULTY_ORDER.map((d) => [d, notes]));
const song = (id, vocals = []) => ({
  id,
  chart: { difficulties: levels([{ time: 1, duration: 0 }]), parts: { ...Object.fromEntries(Object.keys(INSTRUMENTS).filter((i) => i !== 'full').map((i) => [i, levels([])])), vocals: levels(vocals) } },
});
const VOCALS = [{ time: 10.04, duration: 0 }, { time: 11, duration: 2 }, { time: 20, duration: 0 }];

test('a finished song is remembered for every instrument, through JSON', () => {
  const memory = JSON.parse(JSON.stringify(remember({}, song('live-a', VOCALS), 200)));
  assert.deepEqual(recall(memory['live-a'], 'vocals', 'expert'), { length: 200, parts: [{ start: 10, end: 13 }, { start: 20, end: 20 }] });
  assert.deepEqual(recall(memory['live-a'], 'full', 'easy').parts, [{ start: 1, end: 1 }]);
  assert.deepEqual(recall(memory['live-a'], 'drums', 'easy').parts, []);
  assert.equal(recall(memory['live-b'], 'vocals', 'expert'), null);
});

test('a song recorded with an ad in it is not used', () => {
  const kept = remember({}, song('live-a', VOCALS), 230)['live-a'];
  assert.equal(recall(kept, 'vocals', 'hard', 200), null);
  assert.ok(recall(kept, 'vocals', 'hard', 233));
});

test('only the latest songs are kept, and playing one again makes it the latest', () => {
  let memory = {};
  for (let k = 0; k < 200; k++) memory = remember(memory, song(`live-${k}`), 100);
  memory = remember(memory, song('live-0'), 101);
  memory = remember(memory, song('live-new'), 100);
  assert.equal(Object.keys(memory).length, 200);
  assert.equal(memory['live-0'].length, 101);
  assert.ok(!memory['live-1'] && memory['live-2'] && memory['live-new']);
});

test('remembered notes only fill in what is not charted yet', () => {
  const remembered = { length: 60, parts: [{ start: 5, end: 8 }, { start: 14, end: 24 }, { start: 40, end: 50 }] };
  const notes = [{ time: 6, duration: 0 }, { time: 15, duration: 0 }, { time: 16, duration: 0 }, { time: 17.5, duration: 0 }];
  // charted to 18: the old 5-8 is gone, the part around 18 joins up, and the last one is still to come
  assert.deepEqual(wholeSong(notes, 18, remembered), [{ start: 6, end: 6 }, { start: 15, end: 24 }, { start: 40, end: 50 }]);
  assert.deepEqual(wholeSong(notes, 18, null), [{ start: 6, end: 6 }, { start: 15, end: 17.5 }]);
});
