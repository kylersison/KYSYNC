import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createModel, loadModel } from '../src/ml/model.js';
import { features } from '../src/ml/features.js';
import { downsample } from '../src/analysis.js';

// The weights here are tiny and random, made by `python ml/export.py --fixture`. The trained
// model (public/model/) isn't needed for these tests.

const here = (path) => new URL(path, import.meta.url);
const json = (path) => JSON.parse(readFileSync(here(path)));
const tiny = () => createModel(json('fixtures/ml-model.json'), new Uint8Array(readFileSync(here('fixtures/ml-model.bin'))));
const CLOSE = 0.005; // weights are stored in 16 bits, so chances can differ a little

/** The same sound as test_sound() in ml/export.py. */
function testSound(rate, seconds) {
  const TAU = 2 * Math.PI;
  return Float32Array.from({ length: Math.floor(rate * seconds) }, (_, i) => {
    const t = i / rate;
    const note = 220 * 2 ** ((Math.floor(t / 0.25) % 5) / 5);
    const noise = Math.sin((i * i * 0.37) % TAU);
    return 0.4 * Math.exp(-12 * (t % 0.25)) * Math.sin(TAU * note * t) + 0.1 * Math.exp(-40 * ((t + 0.25) % 0.5)) * noise;
  });
}

const everyHalfSecond = (n, first = 0.12) => Array.from({ length: n }, (_, i) => first + i * 0.5);

test('sound features match ml/features.py', () => {
  const want = json('fixtures/ml-model.expected.json').features;
  for (const { rate, mel, semi } of want) {
    const got = features(testSound(rate, 2), rate);
    for (const [kind, w] of [['mel', mel], ['semi', semi]]) {
      assert.equal(got[kind].frames, w.frames);
      for (const [frame, row] of w.rows) {
        row.forEach((v, b) => assert.ok(Math.abs(got[kind].data[frame * got[kind].bands + b] - v) < 1e-3, `${kind} at ${rate}: frame ${frame}, band ${b}`));
      }
    }
  }
});

test('sound features match the reference kept with the training data', () => {
  const { samples, cases } = json('../ml/tests/features_reference.json');
  for (const { rate, mel, semi } of cases) {
    const low = downsample(Float32Array.from(samples, (v) => v / 32768), rate);
    const got = features(low.data, low.rate);
    for (const [kind, rows] of [['mel', mel], ['semi', semi]]) {
      assert.equal(got[kind].frames, rows.length);
      rows.flat().forEach((v, i) => assert.ok(Math.abs(got[kind].data[i] - v) < 1e-3, `${kind} at ${rate}: ${got[kind].data[i]}, not ${v}`));
    }
  }
});

test('gives the same answers as PyTorch', () => {
  const want = json('fixtures/ml-model.expected.json');
  const input = { samples: testSound(want.rate, want.seconds), rate: want.rate, beats: want.beats, firstBeat: want.firstBeat };
  const model = tiny();

  const { p } = model._hear(input), parts = 6;
  let worst = 0;
  want.chances.forEach((row, r) => row.forEach((v, k) => { worst = Math.max(worst, Math.abs(p[r * 5 * parts + k] - v)); }));
  assert.ok(worst < CLOSE, `chances differ by up to ${worst}`);

  const got = model.analyse(input).parts;
  for (const [name, part] of Object.entries(want.parts)) {
    assert.ok(Math.abs(got[name].presence - part.presence) < CLOSE, `${name} presence`);
    const asRows = got[name].notes.map((n) => [n.beat, n.sub, n.lanes.reduce((bits, lane) => bits | (1 << lane), 0)]);
    assert.deepEqual(asRows, part.notes.map(([beat, sub, , , chord]) => [beat, sub, chord]), `${name} notes`);
    got[name].notes.forEach((n, i) => {
      const [, , time, chance, , hold] = part.notes[i];
      assert.ok(Math.abs(n.time - time) < 1e-6 && Math.abs(n.p - chance) < CLOSE && Math.abs(n.hold - hold) < 1e-6);
    });
  }
});

test('notes come in order, on the grid, inside the sound, and holds end before the next note', () => {
  const model = tiny();
  for (const [rate, seconds, beats] of [[24000, 8, everyHalfSecond(16)], [22050, 5, everyHalfSecond(8, 0.4)], [24000, 6, [0.3, 0.71, 1.1, 1.52, 1.9]]]) {
    const { parts } = model.analyse({ samples: testSound(rate, seconds), rate, beats });
    assert.deepEqual(Object.keys(parts), ['vocals', 'lead', 'bass', 'drums']);
    assert.ok(parts.drums.notes.every((n) => n.hold === 0));
    for (const { presence, notes } of Object.values(parts)) {
      assert.ok(presence >= 0 && presence <= 1);
      assert.ok(notes.length > 0);
      notes.forEach((n, i) => {
        const length = (beats[n.beat + 1] ?? 2 * beats.at(-1) - beats.at(-2)) - beats[n.beat];
        assert.ok(Number.isInteger(n.sub) && n.sub >= 0 && n.sub < 12);
        assert.ok(Math.abs(n.time - (beats[n.beat] + (length * n.sub) / 12)) < 1e-9);
        assert.ok(n.time < seconds && n.p >= 0 && n.p <= 1 && n.hold >= 0);
        assert.ok(n.lanes.length > 0 && n.lanes.every((lane, k) => lane >= 0 && lane <= 4 && (!k || lane > n.lanes[k - 1])));
        if (n.lanes.length > 1) assert.ok(n.lanes.length === 2 && n.lanes[0] < 2 && n.lanes[1] > 1); // as on pads
        if (i + 1 < notes.length) assert.ok(n.time + n.hold < notes[i + 1].time);
      });
    }
  }
});

test('heard again two seconds later, notes already handed out stay and the rest follows on', () => {
  const model = tiny(), rate = 24000, song = testSound(rate, 14), beats = everyHalfSecond(28);
  const hear = (from, past) => {
    const at = beats.findIndex((b) => b >= from);
    const { parts } = model.analyse({
      samples: song.subarray(from * rate, (from + 10) * rate), rate, firstBeat: at, past,
      beats: beats.filter((b) => b >= from && b < from + 10).map((b) => b - from),
    });
    return Object.fromEntries(Object.entries(parts).map(([name, { notes }]) => [name, notes.map((n) => ({ ...n, time: n.time + from }))]));
  };
  const first = hear(0), again = hear(0);
  assert.deepEqual(first, again);
  // lanes nobody would pick here, to see that they are kept
  const given = Object.fromEntries(Object.entries(first).map(([name, notes]) => [name,
    notes.filter((n) => n.time < 8).map((n, i) => ({ time: n.time, lanes: [i % 5], hold: 0 }))]));
  const past = Object.fromEntries(Object.entries(given).map(([name, notes]) => [name, notes.filter((n) => n.time >= 2).map((n) => ({ ...n, time: n.time - 2 }))]));
  const next = hear(2, past);
  for (const name in next) {
    const wanted = given[name].filter((n) => n.time >= 2.12); // the first beat of the second window
    const old = next[name].filter((n) => n.time > wanted[0].time - 0.01 && n.time < wanted.at(-1).time + 0.01);
    assert.equal(old.length, wanted.length, name);
    old.forEach((n, i) => {
      assert.ok(Math.abs(n.time - wanted[i].time) < 1e-6);
      assert.deepEqual([n.lanes, n.hold], [wanted[i].lanes, wanted[i].hold]);
    });
    assert.ok(next[name].some((n) => n.time > 8), `${name} goes on`);
  }
});

test('a part with a least spacing keeps only the likelier of two close notes', () => {
  const manifest = json('fixtures/ml-model.json'), weights = new Uint8Array(readFileSync(here('fixtures/ml-model.bin')));
  const input = { samples: testSound(24000, 8), rate: 24000, beats: everyHalfSecond(16) };
  const free = createModel(manifest, weights).analyse(input).parts;
  const gaps = (notes) => notes.slice(1).map((n, i) => n.time - notes[i].time);
  const least = Math.min(...gaps(free.vocals.notes)) * 1.5;
  const model = createModel({ ...manifest, spacing: { vocals: least } }, weights);
  const spaced = model.analyse(input).parts;
  assert.ok(spaced.vocals.notes.length < free.vocals.notes.length && spaced.vocals.notes.length > 0);
  assert.ok(gaps(spaced.vocals.notes).every((gap) => gap >= least));
  assert.deepEqual(spaced.drums, free.drums);
  // the likeliest note of all can't have lost to another
  const best = free.vocals.notes.reduce((a, b) => (b.p > a.p ? b : a));
  assert.ok(spaced.vocals.notes.some((n) => n.time === best.time));
  // notes already handed out stay, however close together
  const given = free.vocals.notes.map((n) => ({ time: n.time, lanes: n.lanes, hold: n.hold }));
  const again = model.analyse({ ...input, past: { vocals: given } }).parts.vocals.notes;
  assert.ok(given.every((n) => again.some((m) => Math.abs(m.time - n.time) < 1e-9)));
});

test('volume makes no difference, and silence or too little sound is no trouble', () => {
  const model = tiny(), beats = everyHalfSecond(12);
  const loud = testSound(24000, 6), quiet = loud.map((v) => v * 0.2);
  const a = model._hear({ samples: loud, rate: 24000, beats }).p, b = model._hear({ samples: quiet, rate: 24000, beats }).p;
  assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 0.02));
  for (const input of [{ samples: new Float32Array(24000 * 6), beats }, { samples: loud.slice(0, 4000), beats }, { samples: loud, beats: [1] }, { samples: loud, beats: [] }]) {
    const { parts } = model.analyse({ rate: 24000, ...input });
    for (const { presence, notes } of Object.values(parts)) assert.ok(Number.isFinite(presence) && notes.every((n) => Number.isFinite(n.p)));
  }
});

test('no model, or a broken one, gives null', async (t) => {
  const manifest = readFileSync(here('fixtures/ml-model.json')), weights = readFileSync(here('fixtures/ml-model.bin'));
  const serve = (files) => t.mock.method(globalThis, 'fetch', async (url) => {
    const body = files[String(url).split('/').at(-1)];
    return body === undefined ? new Response('', { status: 404 }) : new Response(body);
  });
  const url = 'http://game.test/model/model.json';
  serve({});
  assert.equal(await loadModel(url), null);
  serve({ 'model.json': '<!doctype html>' }); // the dev server answers a missing file with the page
  assert.equal(await loadModel(url), null);
  serve({ 'model.json': manifest });
  assert.equal(await loadModel(url), null);
  serve({ 'model.json': manifest, 'ml-model.bin': weights.subarray(0, 100) });
  assert.equal(await loadModel(url), null);
  serve({ 'model.json': manifest, 'ml-model.bin': weights });
  assert.ok(await loadModel(url));
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  assert.equal(await loadModel(url), null);
});
