// Accuracy and grades. Shared by the judge and the results screen.
//
// Accuracy: each note is worth its timing weight (perfect 1, great 0.7, good 0.4, miss 0),
// and each hold's tail is worth another half note, scaled by how much of it you held.
//
// Grade: how many mistakes you made, for the length of the chart. Early and late hits only matter
// at the top, so a clean run is always an S or close to it, and every few misses cost a letter:
//   SS  flawless: every note perfect and every hold held to the end
//   S   no mistakes, and at least half the notes perfect
//   A   mistakes on up to 3% of the notes (a few), or none but mostly early or late
//   B   up to 7% (a handful)     C  up to 15%     D  more
// A mistake is a missed note, or a hold you let go of before HOLD_DROPPED of it.

import { ACCURACY_WEIGHT, WINDOWS } from './constants.js';

export const HOLD_TAIL_WEIGHT = 0.5;

export const HOLD_DROPPED = 0.75; // letting go before this much of a hold is a mistake
const S_PERFECT = 0.5;            // share of perfect notes an S needs

// Most mistakes per note. Rounded up, so a single one never costs more than the S.
export const GRADES = [
  { letter: 'A', mistakes: 0.03 },
  { letter: 'B', mistakes: 0.07 },
  { letter: 'C', mistakes: 0.15 },
];

const total = (c) => c.perfect + c.great + c.good + c.miss;

/** holdsResolved: holds whose fate is known; holdKept: sum of the fraction of each one held. */
export function accuracyOf(counts, holdsResolved = 0, holdKept = 0) {
  const notes = total(counts);
  const weight = notes + HOLD_TAIL_WEIGHT * holdsResolved;
  if (!weight) return 1;
  let sum = 0;
  for (const k in ACCURACY_WEIGHT) sum += (counts[k] || 0) * ACCURACY_WEIGHT[k];
  return (sum + HOLD_TAIL_WEIGHT * holdKept) / weight;
}

/** Grade letter for a run (or a run in progress). */
export function gradeOf({ counts, holdsResolved = 0, holdKept = 0, drops = 0 }) {
  const notes = total(counts);
  if (!notes) return '—';
  const mistakes = counts.miss + drops;
  if (counts.perfect === notes && holdKept >= holdsResolved - 1e-6) return 'SS';
  if (!mistakes && counts.perfect >= notes * S_PERFECT) return 'S';
  return GRADES.find((g) => mistakes <= Math.ceil(g.mistakes * notes - 1e-9))?.letter ?? 'D';
}

/**
 * The rest of the results screen's numbers. deltas: seconds off for every press (negative = early).
 * held: share of all hold length kept (null with no holds). early / late: presses outside Perfect.
 * spreadMs: how much your timing varies (standard deviation).
 */
export function statsOf({ counts, holdsResolved = 0, holdKept = 0, deltas = [] }) {
  const notes = total(counts);
  const mean = deltas.reduce((a, b) => a + b, 0) / (deltas.length || 1);
  const variance = deltas.reduce((a, d) => a + (d - mean) ** 2, 0) / (deltas.length || 1);
  return {
    notes,
    hit: notes - counts.miss,
    held: holdsResolved ? holdKept / holdsResolved : null,
    early: deltas.filter((d) => d < -WINDOWS.perfect).length,
    late: deltas.filter((d) => d > WINDOWS.perfect).length,
    meanMs: mean * 1000,
    spreadMs: deltas.length > 1 ? Math.sqrt(variance) * 1000 : null,
  };
}

/** 'All perfect', 'Full combo', or '' for the results screen. */
export function badgeOf({ counts, maxCombo, holdsResolved = 0, holdKept = 0 }) {
  const notes = total(counts);
  if (!notes || counts.miss) return '';
  if (counts.perfect === notes && holdKept >= holdsResolved - 1e-6) return 'All perfect';
  return maxCombo >= notes ? 'Full combo' : '';
}
