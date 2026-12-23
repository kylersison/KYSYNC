import { test } from 'node:test';
import assert from 'node:assert/strict';
import { songOver } from '../src/songEnd.js';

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
