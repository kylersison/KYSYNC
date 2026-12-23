import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLifts } from '../src/lifts.js';
import { Judge } from '../src/judge.js';
import { DIFFICULTY_ORDER, INSTRUMENTS } from '../src/constants.js';
import { BEAT, chartLive, joined } from './fakeModel.js';

const beats = Array.from({ length: 64 }, (_, i) => i * BEAT);
const note = (beat, lane, hold = 0) => ({ time: beat * BEAT, lane, duration: hold * BEAT });
const lifts = (notes, level = 'expert', more = {}) => addLifts(notes, { level, beats, beatLen: BEAT, ...more })
  .filter((n) => n.lift).map((n) => (n.time + n.duration) / BEAT);

test('long holds that end on the beat or an 8th end in a lift', () => {
  assert.deepEqual(lifts([note(0, 1, 2), note(8, 1, 1.5)]), [2, 9.5]);
  assert.deepEqual(lifts([note(0, 1, 1.75), note(8, 1, 1.25)]), [], 'ends on a 16th');
  assert.deepEqual(lifts([note(0, 1, 0.5)]), [], 'too short');
  const some = [note(0, 1, 1), note(8, 1, 1.5), note(16, 1, 2)];
  assert.deepEqual(DIFFICULTY_ORDER.map((d) => lifts(some, d)), [[], [18], [9.5, 18], [9.5, 18], [1, 9.5, 18]]);
  assert.deepEqual(lifts([note(0, 1, 2), note(2.25, 1)]), [], 'the key is needed again right away');
  assert.deepEqual(lifts([note(0, 1, 2), note(2.25, 3)]), [2], 'another key is fine');
  assert.deepEqual(lifts([note(0, 1, 2), note(0, 3, 2)]), [2, 2], 'both keys of a chord');
});

test('the last two of a few notes on the same key become one note with a lift', () => {
  const lift = (from, to, lane) => ({ ...note(from, lane, to - from), lift: true });
  const made = (notes) => addLifts(notes, { level: 'expert', beats, beatLen: BEAT });
  assert.deepEqual(made([note(0, 2), note(1, 2), note(2, 4)]), [lift(0, 1, 2), note(2, 4)], 'no second note where you let go');
  assert.deepEqual(made([note(0, 2), note(0.5, 2), note(1, 2), note(2, 4)]), [note(0, 2), lift(0.5, 1, 2), note(2, 4)]);
  assert.deepEqual(lifts([note(0, 2), note(1, 2), note(2, 4)]), [1]);
  assert.deepEqual(lifts([note(0, 2), note(0.5, 2), note(1, 2), note(2, 4)]), [1]);
  assert.deepEqual(lifts([note(0, 2), note(1, 2), note(2, 4)], 'medium'), [], 'not on medium');
  assert.deepEqual(lifts([note(0, 2), note(1, 2)]), [], "what comes after isn't known yet");
  assert.deepEqual(lifts([note(0, 2), note(0.25, 2), note(2, 4)]), [], 'too quick');
  assert.deepEqual(lifts([note(0, 2), note(2, 2), note(3, 4)]), [], 'too long to keep the key down');
  assert.deepEqual(lifts([note(0, 2), note(0, 4), note(1, 2), note(2, 4)]), [], 'not after a chord');
  assert.deepEqual(lifts([note(0, 2, 0.5), note(1, 2), note(2, 4)]), [], 'not after a hold');
});

test('lifts are at least a bar apart, also from one batch of notes to the next', () => {
  const holds = Array.from({ length: 12 }, (_, i) => note(i * 2, i % 5, 1));
  assert.deepEqual(lifts(holds), [1, 5, 9, 13, 17, 21]);
  assert.deepEqual(lifts(holds, 'expert', { last: -1 * BEAT }), [3, 7, 11, 15, 19, 23]);
});

test('in a live song: every lift is one note, pressed at its start and let go at its end', () => {
  // the lead repeats keys, the bass holds, over drums
  const song = { lead: [], bass: [], drums: [] };
  for (let beat = 0; beat < 80; beat++) {
    song.lead.push({ beat, sub: 0, p: 0.8, lanes: [(beat >> 1) % 5] });
    if (beat % 4 === 0) song.bass.push({ beat, sub: 0, p: 0.8, lanes: [beat % 3], hold: 2 });
    song.drums.push({ beat, sub: 0, p: 0.7, lanes: [beat % 5] });
  }
  const steps = chartLive(song, 40);
  const count = (name, level) => joined(steps, name, level).filter((n) => n.lift).length;
  assert.ok(count('lead', 'expert') >= 12, `lead: ${count('lead', 'expert')}`);
  const held = joined(steps, 'bass', 'medium').filter((n) => n.duration);
  assert.ok(held.length > 5 && held.every((n) => n.lift), 'every hold of two beats ends in a lift');
  assert.equal(count('drums', 'expert'), 0, 'no key twice in a row and no holds');
  for (const name in INSTRUMENTS) {
    for (const level of DIFFICULTY_ORDER) {
      const notes = joined(steps, name, level);
      if (level === 'easy') assert.ok(notes.every((n) => !n.lift));
      const ends = notes.filter((n) => n.lift).map((n) => n.time + n.duration);
      ends.slice(1).forEach((t, i) => assert.ok(t - ends[i] > 4 * BEAT * 0.9, `${name} ${level}: ${ends[i]}, ${t}`));

      assert.ok(notes.every((n) => !n.lift || n.duration >= 0.25), `${name} ${level}: a lift with no time to hold it`);

      // a perfect player: every key goes down on its note, and up at its end
      const judge = new Judge([]);
      for (const s of steps) judge.add((name === 'full' ? s.difficulties : s.parts[name])[level]);
      const does = notes.flatMap(({ time, lane, duration }) => [{ t: time, lane }, { t: time + (duration || 0.05), up: true, lane }]);
      does.sort((a, b) => a.t - b.t || !!b.up - !!a.up);
      for (const { t, up, lane } of does) { if (up) judge.release(lane, t); else judge.press(lane, t); }
      judge.update(1000);
      assert.equal(judge.counts.perfect, judge.notes.length, `${name} ${level}`);
      assert.equal(judge.notes.length, notes.length + notes.filter((n) => n.lift).length, 'pressing and letting go both count');
      assert.equal(judge.holdKept, judge.holdsResolved);
      assert.ok(judge.isFinished());
    }
  }
});
