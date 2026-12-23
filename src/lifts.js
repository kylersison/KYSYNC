// Lifts: notes you hit by letting go of the key, right as they reach the line.
//
//   after a hold   a long hold that ends on a beat or an 8th, so letting go has a time to hit
//   tap, lift      the last of a few notes on the same key: press the one before it, let go on it
//
// `lift: true` on a note means it ends in a lift. For a hold that's the end of its tail. For a note
// with no length it's the note itself, and the finger is still down from the tap before it.
//
// The model doesn't place lifts, because the charts it learned from don't show which notes are
// lifts. They're picked here once a chart is done, and no note moves, appears or goes away for it.

import { beatPosFn } from './rating.js';

// hold: shortest hold (beats) that can end in a lift; pairs: whether tap, lift is used. Easy has none.
const LEVELS = {
  medium: { hold: 2, pairs: false },
  hard:   { hold: 1.5, pairs: true },
  'pre-expert': { hold: 1.5, pairs: true },
  expert: { hold: 1, pairs: true },
};
const APART = 4;   // beats from one lift to the next, so they stay something special
const DOWN = 0.25; // shortest time (seconds) between a tap and the lift after it
const ROOM = 0.2;  // least time (seconds) after a lift before its key is needed again

/**
 * notes: { time, lane, duration } in order; beats: beat times around them, on the same clock.
 * last: when the lift before these notes was. Returns the notes, some with `lift: true`.
 */
export function addLifts(notes, { level, beats, beatLen, last = -Infinity }) {
  const rule = LEVELS[level];
  if (!rule || beats.length < 2) return notes;
  const pos = beatPosFn({ beats });
  const onEighth = (t) => Math.abs(pos(t) * 2 - Math.round(pos(t) * 2)) < 0.15;
  const alone = (i) => notes[i - 1]?.time !== notes[i].time && notes[i + 1]?.time !== notes[i].time;

  // The next note has to be on another key. For the newest note that isn't known yet, so it stays a tap.
  const endsPair = (n, i) => {
    const before = notes[i - 1], after = notes[i + 1];
    if (!rule.pairs || !before || !after || !alone(i) || !alone(i - 1)) return false;
    const gap = n.time - before.time;
    return before.lane === n.lane && !before.duration && after.lane !== n.lane && gap >= DOWN && gap <= beatLen * 1.05;
  };

  return notes.map((n, i) => {
    const end = n.time + n.duration;
    const together = Math.abs(end - last) < 0.005; // both keys of a held chord
    if (!together && Math.abs(end - last) < APART * beatLen * 0.97) return n;
    if (n.duration ? n.duration < rule.hold * beatLen * 0.97 : !endsPair(n, i)) return n;
    if (!onEighth(end)) return n;
    const next = notes.find((m, k) => k > i && m.lane === n.lane);
    if (next && next.time - end < ROOM) return n;
    last = end;
    return { ...n, lift: true };
  });
}
