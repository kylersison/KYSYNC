import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spectralFlux, estimateTempo, trackBeats, buildCharts, DIFFS } from '../src/analysis.js';
import { DIFFICULTY_ORDER } from '../src/constants.js';

/** The whole pipeline on a full song. */
function chartOf(samples, rate) {
  const flux = spectralFlux(samples, rate);
  return buildCharts(flux, trackBeats(flux, estimateTempo(flux).bpm));
}

// Synthesize a drum loop: kick on every beat, snare on 2 and 4, closed hats on 8ths.
function drumLoop({ bpm, offset, seconds, rate = 44100 }) {
  const out = new Float32Array(Math.floor(seconds * rate));
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (t, fn, len) => {
    const s0 = Math.floor(t * rate);
    for (let i = 0; i < len * rate && s0 + i < out.length; i++) out[s0 + i] += fn(i / rate);
  };
  const beat = 60 / bpm;
  const kicks = [], snares = [];
  for (let b = 0; offset + b * beat < seconds - 0.5; b++) {
    const t = offset + b * beat;
    if (b % 2 === 1) {
      snares.push(t);
      add(t, (x) => rand() * 0.6 * Math.exp(-x * 25) + 0.2 * Math.sin(2 * Math.PI * 190 * x) * Math.exp(-x * 30), 0.2);
    } else {
      kicks.push(t);
      add(t, (x) => 0.9 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 30)) * x) * Math.exp(-x * 9), 0.35);
    }
    for (const h of [0, 0.5]) add(t + h * beat, (x) => rand() * 0.12 * Math.exp(-x * 120), 0.04);
  }
  return { samples: out, kicks, snares, rate };
}

test('charting finds the tempo and puts notes on the hits', () => {
  const bpm = 124, offset = 0.37;
  const { samples, kicks, snares, rate } = drumLoop({ bpm, offset, seconds: 40 });
  const chart = chartOf(samples, rate);

  assert.ok(Math.abs(chart.bpm - bpm) < 0.5, `bpm ${chart.bpm}`);
  const beat = 60 / bpm;
  const phaseErr = Math.abs(((chart.beats[0] - offset + beat / 2) % beat + beat) % beat - beat / 2);
  assert.ok(phaseErr < 0.015, `first beat ${chart.beats[0]} (err ${phaseErr})`);

  const notes = chart.difficulties.expert;
  const near = (list, t) => list.some((x) => Math.abs(x - t) < 0.03);
  const kickNotes = notes.filter((n) => near(kicks, n.time));
  const snareNotes = notes.filter((n) => near(snares, n.time));
  assert.ok(kickNotes.length > kicks.length * 0.8, `kicks found ${kickNotes.length}/${kicks.length}`);
  assert.ok(snareNotes.length > snares.length * 0.8, `snares found ${snareNotes.length}/${snares.length}`);
  // timing accuracy of placed notes vs. true hits
  const errs = [...kickNotes, ...snareNotes].map((n) =>
    Math.min(...[...kicks, ...snares].map((x) => Math.abs(x - n.time))));
  const meanErr = errs.reduce((a, b) => a + b, 0) / errs.length;
  assert.ok(meanErr < 0.01, `mean timing error ${(meanErr * 1000).toFixed(1)} ms`);

  for (const d of DIFFICULTY_ORDER) {
    assert.ok(chart.difficulties[d].length > 10, d);
    const wanted = d === 'pre-expert' || d === 'expert' ? [0, 1, 2, 3, 4] : [0, 1, 2, 3];
    assert.deepEqual([...new Set(chart.difficulties[d].map((n) => n.lane))].sort(), wanted, `${d} lanes`);
  }
});

// A harder song: tempo drifts 116 → 128 BPM, loud off-beat hats, syncopated bass synth.
function driftingSong({ seconds = 50, rate = 44100 } = {}) {
  const out = new Float32Array(Math.floor(seconds * rate));
  let seed = 19;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (t, fn, len) => {
    const s0 = Math.floor(t * rate);
    for (let i = 0; i < len * rate && s0 + i < out.length; i++) out[s0 + i] += fn(i / rate);
  };
  const beats = [], hits = [];
  let t = 0.8, b = 0;
  while (t < seconds - 1) {
    const bpm = 116 + 12 * (t / seconds);
    const beat = 60 / bpm;
    beats.push(t);
    hits.push(t, t + beat / 2, t + beat * 0.75);
    if (b % 2 === 0) add(t, (x) => 0.9 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 30)) * x) * Math.exp(-x * 9), 0.35);
    else add(t, (x) => rand() * 0.5 * Math.exp(-x * 22), 0.2);
    add(t + beat / 2, (x) => rand() * 0.35 * Math.exp(-x * 60), 0.06); // loud off-beat hat
    add(t + beat * 0.75, (x) => 0.3 * Math.sign(Math.sin(2 * Math.PI * 110 * x)) * Math.exp(-x * 12), 0.15); // syncopated synth
    t += beat; b++;
  }
  return { samples: out, beats, hits, rate };
}

test('beat tracker follows tempo drift; easy notes sit on the beat', () => {
  const { samples, beats, hits, rate } = driftingSong();
  const chart = chartOf(samples, rate);
  const nearest = (list, x) => list.reduce((m, y) => Math.min(m, Math.abs(y - x)), Infinity);

  const tracked = chart.beats.filter((b) => b > 1.5 && b < 48);
  const onBeat = tracked.filter((b) => nearest(beats, b) < 0.025).length / tracked.length;
  assert.ok(onBeat > 0.9, `tracked beats on true beats: ${onBeat}`);

  const share = (d, list) => chart.difficulties[d].filter((n) => nearest(list, n.time) < 0.03).length / chart.difficulties[d].length;
  assert.ok(share('easy', beats) > 0.9, `easy notes on beats: ${share('easy', beats)}`);
  for (const d of ['medium', 'hard']) assert.ok(share(d, hits) > 0.9, `${d} notes on hits: ${share(d, hits)}`);
  // Density: easy well under one note per beat, expert the densest
  const perBeat = (d) => chart.difficulties[d].length / beats.length;
  assert.ok(perBeat('easy') < 0.5, `easy ${perBeat('easy')}`);
  assert.ok(perBeat('easy') < perBeat('medium') && perBeat('medium') < perBeat('hard') && perBeat('hard') < perBeat('expert'));
  const times = (d) => [...new Set(chart.difficulties[d].map((n) => n.time))];
  assert.deepEqual(times('pre-expert'), times('hard'), 'pre-expert has the pace of hard');
});

// A pad that rings for most of each bar, with a soft snare tap on beat 4.
function padSong({ bpm, seconds, rate = 44100 }) {
  const out = new Float32Array(Math.floor(seconds * rate));
  const beat = 60 / bpm;
  const pads = [];
  const freqs = [220, 196, 174.6, 246.9];
  for (let bar = 0; (bar + 1) * 4 * beat < seconds - 0.5; bar++) {
    const t = bar * 4 * beat;
    pads.push(t);
    const f = freqs[bar % 4];
    const len = 3 * beat;
    const s0 = Math.floor(t * rate);
    for (let i = 0; i < len * rate && s0 + i < out.length; i++) {
      const x = i / rate;
      const env = Math.min(1, x / 0.005) * (0.55 + 0.45 * Math.exp(-x * 6)) * Math.min(1, (len - x) / 0.05);
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * x) / h;
      out[s0 + i] += 0.35 * env * v;
    }
    const s1 = Math.floor((t + 3 * beat) * rate);
    let seed = bar + 3;
    for (let i = 0; i < 0.15 * rate && s1 + i < out.length; i++) {
      seed = (seed * 16807) % 2147483647;
      out[s1 + i] += ((seed / 2147483647) * 2 - 1) * 0.5 * Math.exp(-(i / rate) * 30);
    }
  }
  return { samples: out, pads, rate };
}

test('ringing notes become holds, drum hits do not', () => {
  const bpm = 100;
  const { samples, pads, rate } = padSong({ bpm, seconds: 30 });
  const chart = chartOf(samples, rate);
  const beat = 60 / bpm;
  for (const diff of ['medium', 'hard', 'expert']) {
    const hw = chart.difficulties[diff];
    const padNotes = hw.filter((n) => pads.some((p) => Math.abs(p - n.time) < 0.04));
    const held = padNotes.filter((n) => n.duration >= beat * 1.5);
    assert.ok(held.length >= padNotes.length * 0.6, `${diff}: ${held.length}/${padNotes.length} pad notes held`);
    assert.ok(hw.every((n) => n.duration < 3 * beat + 0.01), `${diff}: holds end before the next hit`);
  }

  const loop = drumLoop({ bpm: 124, offset: 0.37, seconds: 30 });
  const drums = chartOf(loop.samples, loop.rate).difficulties.expert;
  const holdShare = drums.filter((n) => n.duration > 0).length / drums.length;
  assert.ok(holdShare < 0.1, `drum loop hold share ${holdShare}`);
});

// Drums on every beat, plus a short melody note wherever `melody(beat number)` gives an offset.
// `gain(t)` turns the whole song up or down.
function tune({ bpm, seconds, melody, gain = () => 1, rate = 22050 }) {
  const out = new Float32Array(Math.floor(seconds * rate));
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const add = (t, len, fn) => {
    const s0 = Math.round(t * rate), g = gain(t);
    for (let i = 0; i < len * rate && s0 + i < out.length; i++) out[s0 + i] += g * fn(i / rate);
  };
  const beat = 60 / bpm, drums = [], notes = [];
  for (let b = 0; 0.3 + (b + 1) * beat < seconds - 0.5; b++) {
    const t = 0.3 + b * beat;
    drums.push(t);
    if (b % 2) add(t, 0.2, (x) => 0.3 * rand() * Math.exp(-x * 25));
    else add(t, 0.3, (x) => 0.5 * Math.sin(2 * Math.PI * (55 * x + 3 * (1 - Math.exp(-x * 30)))) * Math.exp(-x * 12));
    const off = melody(b);
    if (off == null) continue;
    notes.push(t + off * beat);
    const f = [262, 294, 330, 392, 440, 523][b % 6];
    add(t + off * beat, 0.22, (x) => {
      let v = 0;
      for (let h = 1; h < 7; h++) v += Math.sin(2 * Math.PI * f * h * x) / h;
      return 0.35 * v * Math.min(1, x / 0.004) * Math.exp(-x * 7);
    });
  }
  return { samples: out, drums, notes, rate };
}

const covered = (hits, notes) => hits.filter((h) => notes.some((n) => Math.abs(n.time - h) < 0.045)).length / hits.length;

test('an off-beat melody gets notes, even with a drum on every beat', () => {
  const song = tune({ bpm: 124, seconds: 30, melody: (b) => (b % 4 === 3 ? null : 0.5) });
  const { difficulties } = chartOf(song.samples, song.rate);
  for (const d of ['hard', 'expert']) {
    const got = covered(song.notes, difficulties[d]);
    assert.ok(got > 0.8, `${d}: ${got} of the melody has notes`);
  }
  // Medium has room for about half of these hits, and the snares are as strong as the melody,
  // so it plays some of each. The melody has to come first.
  const melody = covered(song.notes, difficulties.medium), drums = covered(song.drums, difficulties.medium);
  assert.ok(melody > 0.5 && melody > drums, `medium: ${melody} of the melody, ${drums} of the drums`);
});

test('a quiet verse gets about as many notes as the loud parts', () => {
  const quiet = (t) => t > 12 && t < 26;
  const song = tune({ bpm: 104, seconds: 38, melody: (b) => (b % 4 === 1 ? 0.5 : null), gain: (t) => (quiet(t) ? 0.12 : 1) });
  const { difficulties } = chartOf(song.samples, song.rate);
  for (const d of ['medium', 'hard', 'expert']) {
    const inQuiet = difficulties[d].filter((n) => quiet(n.time)).length / 14;
    const inLoud = difficulties[d].filter((n) => !quiet(n.time)).length / 24;
    assert.ok(inQuiet > 0.6 * inLoud, `${d}: ${inQuiet.toFixed(2)}/s quiet, ${inLoud.toFixed(2)}/s loud`);
  }
});

test('notes keep their minimum spacing, also on fast songs', () => {
  for (const bpm of [100, 174]) {
    // two strong beats in a row, then two weaker ones; the beats are given so the tempo is exact
    const song = tune({ bpm, seconds: 25, melody: (b) => (b % 4 < 2 ? 0 : null) });
    const chart = buildCharts(spectralFlux(song.samples, song.rate), song.drums);
    for (const [d, cfg] of Object.entries(DIFFS)) {
      const times = [...new Set(chart.difficulties[d].map((n) => n.time))];
      const least = Math.max(cfg.minSec, cfg.gap * (60 / chart.bpm));
      const gaps = times.slice(1).map((t, i) => t - times[i]);
      assert.ok(Math.min(...gaps) > least * 0.95, `${d} at ${bpm} BPM: ${Math.min(...gaps).toFixed(3)} s apart, wants ${least.toFixed(3)}`);
    }
  }
});
