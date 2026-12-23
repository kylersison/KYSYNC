// A stand-in for the trained model: it "hears" a song that's written out in advance.

import { LiveCharter } from '../src/liveChart.js';

export const RATE = 44100;
export const BEAT = 0.5; // 120 BPM

const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

/** Kick / snare on the beat, hats on the 8ths, at 120 BPM. */
export function drumLoop(seconds) {
  const x = new Float32Array(RATE * seconds), noise = rng(1);
  for (let k = 0; k * BEAT / 2 < seconds; k++) {
    const at = Math.round((k * BEAT / 2) * RATE);
    for (let i = 0; i < RATE * 0.15 && at + i < x.length; i++) {
      const t = i / RATE;
      x[at + i] = k % 2 ? (noise() * 2 - 1) * Math.exp(-t * 80) * 0.2
        : k % 4 ? (noise() * 2 - 1) * Math.exp(-t * 25) * 0.6
          : Math.sin(2 * Math.PI * (55 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 18) * 0.9;
    }
  }
  return x;
}

/** Song notes ({ beat, sub, p, lanes, hold in beats }, beats counted from song time 0) as `parts` of an answer. */
export function answer(song, { beats, start = 0, end = Infinity }) {
  const parts = {};
  const first = Math.round((beats[0] + start) / BEAT);
  for (const [name, notes] of Object.entries(song)) {
    parts[name] = { presence: 0.9, notes: [] };
    for (const n of notes) {
      const i = n.beat - first;
      if (i < 0 || i >= beats.length) continue;
      const time = beats[i] + (n.sub / 12) * BEAT;
      // it can't hear a hold go on past the end of the sound
      if (time < end) parts[name].notes.push({ ...n, beat: i, time, hold: Math.min((n.hold ?? 0) * BEAT, end - time) });
    }
  }
  return parts;
}

/**
 * Plays `song` (or what the model hears in each step: (step) => song) to a LiveCharter the way the
 * worker does. The model's beat times are `wobble` seconds late in two steps and early in
 * the next two, and its sureness goes up or down by up to 0.05, since the real one's aren't steady.
 * Steps end right on a beat, the worst place for that. works: (step) => whether the model answers.
 */
export function chartLive(song, seconds, { wobble = 0.012, works = () => true, model } = {}) {
  const random = rng(7);
  let step = 0;
  const fake = {
    analyse({ beats, samples, rate }) {
      const now = step++;
      if (!works(now)) return null;
      const shift = now % 4 < 2 ? wobble : -wobble;
      const parts = answer(typeof song === 'function' ? song(now) : song, { beats: beats.map((b) => b + shift), start: c.partsStart / c.rate, end: samples.length / rate });
      for (const { notes } of Object.values(parts)) for (const n of notes) n.p += (random() - 0.5) * 0.1;
      return { parts };
    },
  };
  const c = new LiveCharter(RATE, model === undefined ? fake : model);
  const audio = drumLoop(seconds), steps = [], chunk = RATE / 10;
  for (let i = 0; i + chunk <= audio.length; i += chunk) {
    const s = c.push(audio.slice(i, i + chunk));
    if (s) steps.push({ at: (i + chunk) / RATE, ...s });
  }
  const last = c.finish();
  if (last) steps.push({ at: seconds, ...last });
  return steps;
}

/** All notes of one chart over the whole song. */
export const joined = (steps, choice, level) => steps.flatMap((s) => (choice === 'full' ? s.difficulties : s.parts[choice])[level]);
