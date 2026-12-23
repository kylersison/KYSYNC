// The song timeline across the top: time played, song length, where your notes are and where you rest.
// Songs are charted while they play, so only the part charted so far can show notes. After that come
// the notes from the last time you played the song (src/memory.js), or a thin line if there are none,
// so it doesn't look like a gap.

import { THEME, rgba, roundRect } from './theme.js';

const REST = 2;            // seconds without notes that show as a gap
const UNKNOWN_SPAN = 240;  // seconds the timeline covers while the song's length isn't known

/** Seconds → "3:07". */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "3:07" → seconds, or null if it isn't a time like that. */
export function parseClock(text) {
  const m = text.trim().match(/^(\d{1,2}):([0-5]\d)$/);
  return m && (m[1] > 0 || m[2] > 0) ? m[1] * 60 + Number(m[2]) : null;
}

/** Stretches with something to play, as [{ start, end }]. notes: { time, duration }, in order. */
export function playedParts(notes, rest = REST) {
  const out = [];
  for (const n of notes) {
    const last = out.at(-1), end = n.time + (n.duration || 0);
    if (last && n.time - last.end < rest) last.end = Math.max(last.end, end);
    else out.push({ start: n.time, end });
  }
  return out;
}

/** Played parts of the whole song: this time's notes up to `known`, then what's remembered. */
export function wholeSong(notes, known, remembered) {
  const later = (remembered?.parts ?? []).filter((p) => p.end > known)
    .map((p) => ({ time: Math.max(p.start, known), duration: p.end - Math.max(p.start, known) }));
  return playedParts([...notes, ...later]);
}

/**
 * total: song length in seconds, or null if it isn't known yet.
 * known: song time that's charted so far; after it there may be notes we can't show yet.
 * remembered: { length, parts } from the last time, or null.
 */
export function drawTimeline(g, x, y, width, { t, notes, total, known, remembered = null }) {
  const h = 10, label = 44;
  const left = x + label, w = width - label * 2;
  if (w < 60) return;
  const now = Math.max(0, t);
  const span = total ?? Math.max(UNKNOWN_SPAN, known * 1.25);
  const shown = Math.max(known, remembered?.length ?? 0);
  const at = (time) => left + w * Math.max(0, Math.min(1, time / span));

  g.save();
  g.textBaseline = 'middle';
  g.font = `700 13px ${THEME.font}`;
  g.fillStyle = THEME.ink;
  g.textAlign = 'left';
  g.fillText(clock(now), x, y + h / 2 + 1);
  g.fillStyle = THEME.inkSoft;
  g.textAlign = 'right';
  g.fillText(total == null ? '–:––' : clock(total), x + width, y + h / 2 + 1);

  // nothing known yet: a thin line. Known: a track, which stays empty where you rest.
  g.fillStyle = THEME.inkFaint;
  g.fillRect(at(shown), y + h / 2 - 1, left + w - at(shown), 2);
  roundRect(g, left, y, at(shown) - left, h, 3);
  g.fill();

  for (const { start, end } of wholeSong(notes, known, remembered)) {
    const a = at(start), b = Math.max(a + 2, at(end)), mid = Math.max(a, Math.min(b, at(now)));
    g.fillStyle = rgba(THEME.accent, 0.4); // already played
    g.fillRect(a, y, mid - a, h);
    g.fillStyle = THEME.accent;
    g.fillRect(mid, y, b - mid, h);
  }

  g.fillStyle = THEME.ink;
  roundRect(g, at(now) - 1.5, y - 4, 3, h + 8, 1.5);
  g.fill();
  g.restore();
}
