// Turns what the model hears into charts to play: the full song and each instrument, at every
// level.
//
//   Expert      the model's own notes, lanes, chords and holds
//   the others  Expert thinned with pickNotes (src/analysis.js): the notes the model is surest of,
//               with the usual minimum gaps. Pre-Expert is Hard with the model's five lanes; up to
//               Hard they're folded onto four (see fourLanes)
//   full song   one instrument at a time, the way you'd follow a song by ear (see follow)
//
// Pure functions, no DOM. A song is charted in steps and a note that was handed out can't change,
// so each step gets what the last one left behind (`leads`, `lines`) and carries on from there.

import { DIFFS, addPull, pickNotes, round3 } from '../analysis.js';
import { DIFFICULTY_ORDER, INSTRUMENTS, LANE_COUNT, lanesFor } from '../constants.js';

// How each easier level thins Expert. The gaps are those of the hand-written charter (DIFFS).
// keep: share of Expert's notes to aim for; perBeat: most notes per beat, for very busy parts
const HARD = { ...DIFFS.hard, keep: 0.8, perBeat: 1.6 };
const LEVELS = {
  easy:   { ...DIFFS.easy, subs: [0, 2], w8: 0.6, keep: 0.35, perBeat: 0.5 },
  medium: { ...DIFFS.medium, keep: 0.55, perBeat: 1 },
  hard:   HARD,
  'pre-expert': HARD,
};

// Who you'd follow when several play at once. Each step down is big enough that someone who plays
// two half bars out of three still beats the next one, but someone who plays one doesn't.
const RANK = { vocals: 1, lead: 0.45, bass: 0.2, drums: 0.2 };
const STICKY = 1.2;    // another instrument has to be this much better before the lead changes
const TRUSTED = 0.25;  // playing this share of the window is enough to be taken seriously
const STEADY = 0.06;   // how much the easier levels lean toward strong beats, when the model likes notes equally

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** A chart nothing has been handed out from yet: its last note and lift, and when each lane's hold ends. */
export const newLine = () => ({
  done: 0, time: -Infinity, end: -Infinity, lift: -Infinity, lane: null, held: new Array(LANE_COUNT).fill(-Infinity),
});

/**
 * parts: `parts` of the model's answer.
 * beats: the beat times the model got; start: song time of their zero.
 * firstBeat: beats from a bar line to beats[0], so half bars keep their number from step to step.
 * until: notes before this get handed out, so who leads there is settled.
 * leads, lines: from the last step. Which instrument leads each half bar, and where each chart ends.
 * Returns { charts: { full, vocals, … }, leads }, note times in song time.
 */
export function arrange(parts, { beats, start = 0, firstBeat = 0, until = Infinity, leads = new Map(), lines = {} }) {
  const grid = {
    firstBeat,
    beats: beats.map((b) => b + start),
    beatLen: beats.length > 1 ? (beats.at(-1) - beats[0]) / (beats.length - 1) : 0.5,
  };
  const onsets = {};
  for (const name in RANK) onsets[name] = onsetsOf(name, parts[name], start, grid);
  const followed = follow(onsets, parts, grid, leads, until);
  onsets.full = followed.onsets;

  const charts = {};
  for (const name in INSTRUMENTS) {
    charts[name] = {};
    for (const level of DIFFICULTY_ORDER) {
      const line = lines[name]?.[level] ?? newLine();
      charts[name][level] = LEVELS[level] ? thin(onsets[name], level, grid, line) : expert(onsets[name], grid, line);
    }
  }
  return { charts, leads: followed.leads };
}

const halfBar = (beat, { firstBeat }) => Math.floor((beat + firstBeat) / 2);

/** One instrument's notes in song time, as addPull and pickNotes want them: `sub` in 16ths. */
function onsetsOf(name, part, start, grid) {
  return addPull((part?.notes ?? [])
    .map((n) => ({
      name,
      time: n.time + start,
      beat: n.beat,
      half: halfBar(n.beat, grid),
      sub: n.sub === 0 ? 0 : n.sub === 6 ? 2 : n.sub < 6 ? 1 : 3,
      strength: n.p,
      lanes: n.lanes.filter((l) => l >= 0 && l < LANE_COUNT).sort((a, b) => a - b),
      hold: n.hold || 0,
    }))
    .filter((n) => n.lanes.length && n.time >= 0)
    .sort((a, b) => a.time - b.time));
}

/** A hold cut to the room it has. What's left of a hold that had to be cut short is a tap. */
export const fit = (hold, room, beatLen) => (hold <= room ? hold : room >= beatLen * 0.45 ? room : 0);

// ---------- full song ----------

/**
 * The full song follows one instrument at a time: whoever sings, else the lead, else bass or
 * drums. Decided per half bar, going forward from what's already settled:
 *   - who we follow only changes on a bar line, when someone else is clearly better over that bar
 *     and the start of the next. One who's still playing isn't left for resting later on.
 *   - when they rest for a bar or more, someone else stands in until they're back
 */
function follow(onsets, parts, grid, leads, until) {
  const { beats, beatLen, firstBeat } = grid;
  const names = Object.keys(RANK);
  const startOf = (half) => beats[half * 2 - firstBeat];
  const halves = [];
  for (let h = halfBar(0, grid); h <= halfBar(beats.length - 1, grid); h++) halves.push(h);

  // How much each half bar asks for an instrument: 0 where it rests. Mostly its rank, then how
  // sure the model is, and a single note counts less than a line.
  const pull = {};
  for (const name of names) {
    const weight = RANK[name] * Math.min(1, (parts[name]?.presence ?? 0) / TRUSTED);
    pull[name] = halves.map((h) => {
      const ringing = (n) => n.time < startOf(h) && n.time + n.hold > startOf(h) + beatLen;
      const here = onsets[name].filter((n) => n.half === h || ringing(n));
      return here.length ? weight * (0.5 + mean(here.map((n) => n.strength)) / 2) * Math.min(1, 0.5 + here.length / 4) : 0;
    });
  }
  const ahead = (name, i) => mean(pull[name].slice(i, i + 3));
  const top = (score) => names.reduce((a, b) => (score(b) > score(a) ? b : a));
  const rests = (name, i) => !pull[name][i] && (pull[name][i + 1] === 0 || pull[name][i - 1] === 0);

  const choose = (was, h, i) => {
    const best = top((name) => ahead(name, i));
    let home = was?.home ?? best;
    if (h % 2 === 0 && ahead(best, i) > Math.max(pull[home][i], ahead(home, i)) * STICKY) home = best;
    if (!rests(home, i)) return { home, plays: home };
    if (was && pull[was.plays][i]) return { home, plays: was.plays }; // the same stand-in all the way
    const other = top((name) => pull[name][i]);
    return { home, plays: pull[other][i] ? other : home };
  };

  const settled = new Map(leads), full = [];
  let now = leads.get(halves[0] - 1);
  halves.forEach((h, i) => {
    now = leads.get(h) ?? choose(now, h, i);
    if (!(startOf(h) >= until)) settled.set(h, now);
    full.push(...onsets[now.plays].filter((n) => n.half === h));
  });

  // A hold ends before the next instrument takes over.
  let next = null; // first note of whoever plays after this one
  for (let i = full.length - 1; i >= 0; i--) {
    if (i + 1 < full.length && full[i + 1].name !== full[i].name) next = full[i + 1].time;
    if (next != null) full[i] = { ...full[i], hold: fit(full[i].hold, next - full[i].time - beatLen / 2, beatLen) };
  }
  return { onsets: full, leads: settled };
}

// ---------- levels ----------

const notesOf = (onset, lanes, hold) => lanes.map((lane) => ({ time: round3(onset.time), lane, duration: round3(hold) }));

/** The model's own notes. Only a hold that runs into the next note of its own lane is cut. */
function expert(onsets, { beatLen }, line) {
  const lift = Math.max(beatLen / 4, 0.1);
  const from = line.time + beatLen * 0.12; // closer than this it's the last note again, timed a little differently
  const next = new Array(LANE_COUNT).fill(Infinity);
  const out = [];
  for (const n of onsets.filter((o) => o.time >= from).reverse()) {
    const free = n.lanes.filter((lane) => n.time >= line.held[lane] + lift / 2);
    out.unshift(...free.flatMap((lane) => notesOf(n, [lane], fit(n.hold, next[lane] - lift - n.time, beatLen))));
    for (const lane of free) next[lane] = n.time;
  }
  return out;
}

/** An easier level: fewer notes, and nothing else to press while holding one. */
function thin(onsets, level, grid, line) {
  const cfg = LEVELS[level], { beatLen } = grid;
  const busy = new Set(onsets.map((n) => n.beat)).size;
  const quota = Math.ceil(Math.min(cfg.keep * onsets.length, cfg.perBeat * busy));
  const lift = Math.max(beatLen / 2, 0.15);
  const gap = Math.max(cfg.gap * beatLen, cfg.minSec);
  const from = Math.max(line.time + gap, line.end + lift) - beatLen * 0.06;
  // Beats 1 and 3 count a little extra, the first beat of a bar more, of every second bar most.
  const strong = (n) => (n.sub ? 0 : [2, 4, 8].filter((k) => (n.beat + grid.firstBeat) % k === 0).length);
  const cands = onsets.filter((n) => cfg.subs.includes(n.sub)).map((n) => ({ ...n, pull: n.pull * (1 + STEADY * strong(n)) }));
  const kept = pickNotes(cands, cfg, beatLen, quota, from);

  const keys = kept.map((n) => keysOf(n, level, grid));
  const lanes = lanesFor(level) === LANE_COUNT ? keys : fourLanes(kept, keys, onsets, beatLen, line);
  return kept.flatMap((n, i) => {
    const room = (kept[i + 1]?.time ?? Infinity) - n.time - lift;
    return notesOf(n, lanes[i], fit(n.hold, room, beatLen));
  });
}

/** Hard and up keep chords (two keys at most), Medium only on the first beat of a bar, Easy none. Else the top note. */
function keysOf({ lanes, beat, sub }, level, { firstBeat }) {
  const top = lanes.at(-1);
  const chord = lanes.length > 1 && level !== 'easy' && (level !== 'medium' || (sub === 0 && (beat + firstBeat) % 4 === 0));
  return chord ? [lanes[0], top] : [top];
}

/**
 * Five lanes onto D F J K. A step right stays a step right and a repeat stays a repeat, so a run up
 * to L still moves instead of piling up on K. A chord keeps its left key, and L becomes K.
 * keys: the lanes to press for each kept note.
 */
function fourLanes(kept, keys, onsets, beatLen, line) {
  const before = onsets.find((n) => Math.abs(n.time - line.time) < beatLen * 0.1);
  let from = before?.lanes.at(-1), to = before ? line.lane : null;
  return kept.map(({ lanes }, i) => {
    const lane = lanes.at(-1), home = Math.min(3, lane);
    const chord = keys[i].length > 1;
    if (to == null || chord) to = Math.max(home, chord ? 1 : 0);
    else if (lane > from) to = Math.min(3, Math.max(to + 1, home));
    else if (lane < from) to = Math.max(0, Math.min(to - 1, home));
    from = lane;
    return chord ? [Math.min(keys[i][0], to - 1), to] : [to];
  });
}
