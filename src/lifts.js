// Lifts: notes that end in an arrow. You press the note, keep the key down, and let go right as the
// arrow reaches the line. A lift is always one note, `lift: true`, and its end is the arrow.
//
//   long    a long hold that ends on a beat or an 8th, so letting go has a time to hit
//   short   the last two of a few notes on the same key, made into one: press where the first was,
//           let go where the second was, so the rhythm stays the same
//
// The model doesn't place lifts, because the charts it learned from don't show which notes are
// lifts. They're picked here once a chart is done.

import { round3 } from './analysis.js';
import { beatPosFn } from './rating.js';

// hold: shortest hold (beats) that can end in a lift; pairs: whether two notes can become one. Easy has none.
const LEVELS = {
  medium: { hold: 2, pairs: false },
  hard:   { hold: 1.5, pairs: true },
  'pre-expert': { hold: 1.5, pairs: true },
  expert: { hold: 1, pairs: true },
};
const APART = 4;   // beats from one lift to the next, so they stay something special
const DOWN = 0.25; // shortest time (seconds) from pressing to letting go
const ROOM = 0.2;  // least time (seconds) after a lift before its key is needed again

/**
 * notes: { time, lane, duration } in order; beats: beat times around them, on the same clock.
 * last: when the lift before these notes was. Returns the notes, some of them now lifts.
 */
export function addLifts(notes, { level, beats, beatLen, last = -Infinity }) {
  const rule = LEVELS[level];
  if (!rule || beats.length < 2) return notes;
  const pos = beatPosFn({ beats });
  const onEighth = (t) => Math.abs(pos(t) * 2 - Math.round(pos(t) * 2)) < 0.15;
  const alone = (i) => notes[i - 1]?.time !== notes[i].time && notes[i + 1]?.time !== notes[i].time;

  // Whether this note can be where you let go of the one before it. The next one has to be on another
  // key. For the newest note that isn't known yet, so it stays a note.
  const endsPair = (n, i) => {
    const before = notes[i - 1], after = notes[i + 1];
    if (!rule.pairs || !before || !after || !alone(i) || !alone(i - 1)) return false;
    const gap = n.time - before.time;
    return before.lane === n.lane && !before.duration && after.lane !== n.lane && gap >= DOWN && gap <= beatLen * 1.05;
  };

  const canLift = (n, i) => {
    const end = n.time + n.duration;
    const together = Math.abs(end - last) < 0.005; // both keys of a held chord
    if (!together && Math.abs(end - last) < APART * beatLen * 0.97) return false;
    if (n.duration ? n.duration < rule.hold * beatLen * 0.97 : !endsPair(n, i)) return false;
    if (!onEighth(end)) return false;
    const next = notes.find((m, k) => k > i && m.lane === n.lane);
    return !next || next.time - end >= ROOM;
  };

  const out = [];
  notes.forEach((n, i) => {
    if (!canLift(n, i)) return out.push(n);
    last = n.time + n.duration;
    if (n.duration) return out.push({ ...n, lift: true });
    const first = out.pop(); // the note before, on the same key
    out.push({ ...first, duration: round3(n.time - first.time), lift: true });
  });
  return out;
}
