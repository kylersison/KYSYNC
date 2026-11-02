// Chart level: a 1–10 number for how hard a chart is, from how many notes it has and how
// complex its rhythm is. Pure logic (no DOM), so it can be tested in Node.
//
//   density    notes per second, mostly from the busiest stretches (a quiet intro
//              shouldn't make a hard chorus look easy)
//   complexity how far notes sit off the beat (8ths, 16ths, odd spots), how varied the
//              gaps between notes are, how much you move (lane jumps, don/ka switches),
//              chords, and taps you have to play while holding another note
//
// strain = density × complexity, mapped onto 1–10 on a log scale.

const WINDOW = 5; // seconds per density window

/** Beat position (in beats) of time t, from tracked beats or a steady bpm grid. */
function beatPosFn({ beats, bpm = 120, offset = 0 }) {
  if (beats && beats.length > 1) {
    const last = beats.length - 1;
    const tail = beats[last] - beats[last - 1];
    const head = beats[1] - beats[0];
    return (t) => {
      if (t <= beats[0]) return (t - beats[0]) / head;
      if (t >= beats[last]) return last + (t - beats[last]) / tail;
      let lo = 0, hi = last;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; }
      return lo + (t - beats[lo]) / (beats[lo + 1] - beats[lo]);
    };
  }
  const beat = 60 / bpm;
  return (t) => (t - offset) / beat;
}

const quantile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;

/**
 * notes: highway notes { time, lane, duration } or drum notes { time, type, duration }.
 * grid: { beats?, bpm, offset }. Returns { level (1–10, one decimal), stars (1–10 int), nps, complexity }.
 */
export function chartLevel(notes, grid = {}) {
  const drum = notes.some((n) => n.type != null);
  const hits = notes.filter((n) => n.type !== 'roll').slice().sort((a, b) => a.time - b.time);
  // Chords count once for density (you press them together), but they add complexity.
  const onsets = [];
  let chords = 0;
  for (const n of hits) {
    const prev = onsets[onsets.length - 1];
    if (prev && Math.abs(n.time - prev.time) < 0.005) { prev.size++; chords++; continue; }
    onsets.push({ time: n.time, lane: n.lane, type: n.type, size: 1 });
  }
  if (onsets.length < 2) return { level: 1, stars: 1, nps: 0, complexity: 1 };

  // ---- density: notes per second over sliding windows, weighted toward the busy parts
  const times = onsets.map((o) => o.time);
  const rates = [];
  let j = 0;
  for (let i = 0; i < times.length; i++) {
    while (j < times.length && times[j] < times[i] + WINDOW) j++;
    rates.push((j - i) / WINDOW);
  }
  const span = times[times.length - 1] - times[0];
  if (span < WINDOW) rates.fill(onsets.length / WINDOW);
  rates.sort((a, b) => a - b);
  const nps = 0.55 * quantile(rates, 0.9) + 0.45 * quantile(rates, 0.5);

  // ---- complexity
  const pos = beatPosFn(grid);
  let offbeat = 0;
  for (const o of onsets) {
    const f = ((pos(o.time) % 1) + 1) % 1;
    const d = (x) => Math.min(Math.abs(f - x), 1 - Math.abs(f - x));
    if (d(0) < 0.07) continue;                         // on the beat
    if (d(0.5) < 0.07) offbeat += 0.35;                // 8th
    else if (d(0.25) < 0.06 || d(0.75) < 0.06) offbeat += 0.85; // 16th
    else offbeat += 0.6;                               // triplets / odd spots
  }
  offbeat /= onsets.length;

  // Rhythm variety: entropy of gaps between notes (in 1/8 beats), 0 = one steady pulse
  const gapCounts = new Map();
  for (let i = 1; i < onsets.length; i++) {
    const g = Math.round((pos(onsets[i].time) - pos(onsets[i - 1].time)) * 8);
    if (g > 32) continue; // long rests aren't rhythm
    gapCounts.set(g, (gapCounts.get(g) || 0) + 1);
  }
  let gaps = 0, entropy = 0;
  for (const c of gapCounts.values()) gaps += c;
  for (const c of gapCounts.values()) { const p = c / gaps; entropy -= p * Math.log2(p); }
  const variety = gaps ? Math.min(1, entropy / 3) : 0;

  // Movement: lane jumps (highway) or don/ka switches (drum)
  let move = 0;
  for (let i = 1; i < onsets.length; i++) {
    const a = onsets[i - 1], b = onsets[i];
    if (drum) {
      const ka = (t) => t === 'ka' || t === 'bigKa';
      move += ka(a.type) !== ka(b.type) ? 1 : 0;
    } else {
      move += Math.min(1, Math.abs(b.lane - a.lane) / 2);
    }
  }
  move /= onsets.length - 1;

  // Taps played while another lane is held down
  let holdTaps = 0;
  if (!drum) {
    const holds = hits.filter((n) => n.duration > 0);
    for (const n of hits) {
      if (holds.some((h) => h !== n && h.lane !== n.lane && n.time > h.time + 0.01 && n.time < h.time + h.duration - 0.01)) holdTaps++;
    }
    holdTaps /= hits.length;
  }
  const chordRate = chords / onsets.length;

  const complexity = 1 + 0.55 * offbeat + 0.25 * variety + 0.35 * move + 0.3 * chordRate + 0.4 * holdTaps;
  const strain = nps * complexity;
  const level = Math.max(1, Math.min(10, 1 + (Math.log2(1 + strain) - 0.85) * 3.3));
  return {
    level: Math.round(level * 10) / 10,
    stars: Math.max(1, Math.min(10, Math.round(level))),
    nps: Math.round(nps * 10) / 10,
    complexity: Math.round(complexity * 100) / 100,
  };
}

/** A short description of what makes a chart hard, for tooltips. */
export function describeLevel(r) {
  return `Level ${r.stars} · ${r.nps} notes/s · rhythm ×${r.complexity.toFixed(2)}`;
}
