// What the game remembers of songs played to the end, so the timeline can show all of one the next
// time: its length, and where every chart has notes. Kept in the browser (src/game.js stores it).

import { DIFFICULTY_ORDER, INSTRUMENTS, chartFor } from './constants.js';
import { playedParts } from './timeline.js';

const SONGS = 200;       // most recent songs kept, about 6 KB each
const SAME_LENGTH = 10;  // seconds; a bigger difference means an ad or something else was recorded

/** `memory` with this song added. Parts are stored as [start, end, start, end, …] in tenths of a second. */
export function remember(memory, { id, chart }, length) {
  const parts = {};
  for (const i in INSTRUMENTS) {
    parts[i] = Object.fromEntries(DIFFICULTY_ORDER.map((d) => [d,
      playedParts(chartFor(chart, i)[d]).flatMap((p) => [Math.round(p.start * 10), Math.round(p.end * 10)])]));
  }
  const { [id]: _, ...others } = memory;
  return Object.fromEntries([...Object.entries(others), [id, { length, parts }]].slice(-SONGS));
}

/** One chart of a remembered song as { length, parts: [{ start, end }] }, or null. lookedUp: the length its service gives, if known. */
export function recall(song, instrument, difficulty, lookedUp = null) {
  const flat = song?.parts[instrument]?.[difficulty];
  if (!flat || (lookedUp && Math.abs(song.length - lookedUp) > SAME_LENGTH)) return null;
  const parts = [];
  for (let k = 0; k < flat.length; k += 2) parts.push({ start: flat[k] / 10, end: flat[k + 1] / 10 });
  return { length: song.length, parts };
}
