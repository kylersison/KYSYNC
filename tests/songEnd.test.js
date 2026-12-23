import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReplayWatch, songOver } from '../src/songEnd.js';
import { Judge } from '../src/judge.js';
import { parseClock } from '../src/timeline.js';

test('a short break in a song does not end it', () => {
  for (const expected of [null, 200]) {
    for (const quiet of [0, 1.6, 3, 4.9]) assert.ok(!songOver(quiet, 90 + quiet, expected), `${quiet} s, length ${expected}`);
  }
  assert.ok(songOver(5.1, 95.1));
});

test('where the song should end, a short silence is enough', () => {
  assert.ok(songOver(1.6, 201.6, 200));
  assert.ok(songOver(1.6, 208, 200));    // ran a little long
  assert.ok(!songOver(1.6, 231.6, 200)); // well past it, after an ad say: back to the long silence
  assert.ok(!songOver(1, 201, 200));
});

const RATE = 8000;

/** Stand-in music: a new note every quarter second, louder or softer by chance. */
function music(seconds, seed = 1) {
  const x = new Float32Array(Math.round(seconds * RATE));
  let level = 0;
  for (let i = 0; i < x.length; i++) {
    if (i % (RATE / 4) === 0) level = 0.05 + ((seed = (seed * 16807) % 2147483647) / 2147483647) * 0.8;
    x[i] = level * Math.sin((2 * Math.PI * 440 * i) / RATE);
  }
  return x;
}
const silence = (seconds) => new Float32Array(Math.round(seconds * RATE));

/** Feed a recording through as it arrives. Returns { end, heard }: what was found, and how far in. */
function listen(pieces, expected = null) {
  const audio = Float32Array.from(pieces.flatMap((p) => [...p]));
  const watch = new ReplayWatch(RATE);
  for (let i = 0; i < audio.length; i += 2048) {
    const end = watch.push(audio.subarray(i, i + 2048), expected);
    if (end != null) return { end, heard: (i + 2048) / RATE, watch };
  }
  return { end: null, watch };
}

const near = (got, want) => assert.ok(got != null && Math.abs(got - want) < 0.15, `ended at ${got}, not ${want}`);
const SONG = music(90);

test('a song that starts over after a break ends at the break', () => {
  for (const [gap, expected] of [[0.5, null], [2.3, null], [0.5, 90], [0.5, 100]]) { // 100: a longer version looked up
    const { end, heard } = listen([SONG, silence(gap), SONG.subarray(0, 8 * RATE)], expected);
    near(end, 90);
    assert.ok(heard < 90 + gap + 4.5, `found at ${heard}`); // well before it's played, 14 s behind
  }
});

test('with the length known, starting over with no break at all is caught too', () => {
  near(listen([SONG, SONG.subarray(0, 8 * RATE)], 90).end, 90);
});

test('with the length known, any new sound after it is the end, right away', () => {
  const { end, heard } = listen([SONG, silence(0.4), music(3, 7)], 90);
  near(end, 90);
  assert.ok(heard < 91);
});

test('a brief restart before the sound stops is dropped', () => {
  const { end, watch } = listen([SONG, silence(1), SONG.subarray(0, 2 * RATE), silence(6)]);
  assert.equal(end, null);
  near(watch.atEnd(), 90);
});

test('breaks, and openings that come back within the song, do not end it', () => {
  const opening = SONG.subarray(0, 8 * RATE);
  for (const expected of [null, 90]) {
    // a break then new music; the opening again with no break; then the opening early after one
    for (const pieces of [[music(70), silence(1), music(20, 5)], [SONG.subarray(0, 74 * RATE), opening, music(8, 9)], [SONG.subarray(0, 30 * RATE), silence(1), opening, music(51, 3)]]) {
      const { end, watch } = listen(pieces, expected);
      assert.equal(end, null, `length ${expected}`);
      assert.equal(watch.atEnd(expected), null);
    }
  }
});

test('notes past a cut are dropped, the rest stay', () => {
  const j = new Judge([{ time: 1, lane: 0 }, { time: 5, lane: 0 }, { time: 9, lane: 0 }, { time: 9.5, lane: 2 }]);
  j.press(0, 1);
  j.trim(8);
  assert.deepEqual(j.notes.map((n) => n.time), [1, 5]);
  assert.equal(j.lastNoteEnd, 5);
  j.update(20);
  assert.equal(j.counts.miss, 1);
  assert.ok(j.isFinished());
});

test('after an ad the length counts from where the song began', () => {
  // 20 s of ad, then a 90 s song with a short break 75 s in
  const { end, watch } = listen([music(20, 3), silence(0.5), music(75), silence(0.4), music(15, 4)], 90);
  assert.equal(end, null);
  near(watch.begins(90), 20.5);
});

test('typed song lengths', () => {
  assert.equal(parseClock('3:45'), 225);
  assert.equal(parseClock(' 12:05 '), 725);
  for (const bad of ['', '345', '3:4', '3:75', '0:00', 'abc']) assert.equal(parseClock(bad), null);
});
