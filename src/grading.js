// Accuracy and grades. Shared by the judge and the results screen.
//
// Accuracy: each note is worth its timing weight (perfect 1, great 0.7, good 0.4, miss 0),
// and each hold's tail is worth another half note, scaled by how much of it you held.
//
// Grade: accuracy sets the letter, but misses cap it, so a run with a few dropped notes
// can't get the same grade as a clean one:
//   SS  every note perfect and every hold held to the end
//   S   ≥ 95% and at most 1% of notes missed
//   A   ≥ 90% and at most 5% missed
//   B   ≥ 80%     C ≥ 70%     D below that

import { ACCURACY_WEIGHT, WINDOWS } from './constants.js';

export const HOLD_TAIL_WEIGHT = 0.5;

export const GRADES = [
  { letter: 'S', acc: 0.95, maxMiss: 0.01 },
  { letter: 'A', acc: 0.90, maxMiss: 0.05 },
  { letter: 'B', acc: 0.80, maxMiss: 1 },
  { letter: 'C', acc: 0.70, maxMiss: 1 },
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
export function gradeOf({ counts, holdsResolved = 0, holdKept = 0 }) {
  const notes = total(counts);
  if (!notes) return '—';
  const acc = accuracyOf(counts, holdsResolved, holdKept);
  const missRate = counts.miss / notes;
  if (counts.perfect === notes && holdKept >= holdsResolved - 1e-6) return 'SS';
  for (const g of GRADES) if (acc >= g.acc - 1e-9 && missRate <= g.maxMiss + 1e-9) return g.letter;
  return 'D';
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
