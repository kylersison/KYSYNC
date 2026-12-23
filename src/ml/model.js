// Runs the chart model (trained by ml/train.py, laid out in ml/model.py) in plain JavaScript.
//
//   sound → ear      one row of numbers per ~21 ms
//         → rhythm   how likely each part has a note at each of 12 spots per beat
//         → hand     lanes and hold length, one note after another
//
// Every matrix here is one Float32Array, row by row: time (or notes) down, channels across.

import { features, frameTime, MEL } from './features.js';

const SUBS = 12;   // spots per beat
const PHRASE = 16; // beats that share their luck, see luckOf
const OUT_PARTS = ['vocals', 'lead', 'bass', 'drums'];

// ---------- building blocks ----------

/**
 * Weights of a dense layer, regrouped so the numbers for four outputs sit together. That order
 * plus two rows at a time is about 1.5 times as fast as plain loops.
 */
function packDense({ data, shape: [m, k] }, bias) {
  const wide = Math.ceil(m / 4) * 4;
  const w = new Float32Array(wide * k), b = new Float32Array(wide);
  for (let j = 0; j < m; j++) {
    if (bias) b[j] = bias.data[j];
    for (let i = 0; i < k; i++) w[((j >> 2) * k + i) * 4 + (j & 3)] = data[j * k + i];
  }
  return { w, b, k, m, wide };
}

/** x (rows × k) times the layer, plus its bias → rows × m. */
function dense(x, { w, b, k, m, wide }) {
  const rows = x.length / k;
  const out = new Float32Array(rows * m);
  const row = new Float32Array(wide), next = new Float32Array(wide);
  for (let r = 0; r < rows; r += 2) {
    const from = r * k, pair = r + 1 < rows ? k : 0;
    let p = 0;
    for (let j = 0; j < wide; j += 4) {
      let a0 = b[j], a1 = b[j + 1], a2 = b[j + 2], a3 = b[j + 3];
      let c0 = a0, c1 = a1, c2 = a2, c3 = a3;
      for (let i = from; i < from + k; i++, p += 4) {
        const v = x[i], u = x[i + pair];
        const w0 = w[p], w1 = w[p + 1], w2 = w[p + 2], w3 = w[p + 3];
        a0 += v * w0; a1 += v * w1; a2 += v * w2; a3 += v * w3;
        c0 += u * w0; c1 += u * w1; c2 += u * w2; c3 += u * w3;
      }
      row[j] = a0; row[j + 1] = a1; row[j + 2] = a2; row[j + 3] = a3;
      next[j] = c0; next[j + 1] = c1; next[j + 2] = c2; next[j + 3] = c3;
    }
    for (let j = 0; j < m; j++) out[r * m + j] = row[j];
    if (pair) for (let j = 0; j < m; j++) out[(r + 1) * m + j] = next[j];
  }
  return out;
}

function relu(x) {
  for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] = 0;
  return x;
}

/** Scale each row to mean 0 and spread 1, then apply the learned gain and offset. */
function layerNorm(x, { gain, offset }) {
  const d = gain.length;
  for (let at = 0; at < x.length; at += d) {
    let mean = 0, sq = 0;
    for (let i = 0; i < d; i++) mean += x[at + i];
    mean /= d;
    for (let i = 0; i < d; i++) sq += (x[at + i] - mean) ** 2;
    const k = 1 / Math.sqrt(sq / d + 1e-5);
    for (let i = 0; i < d; i++) x[at + i] = (x[at + i] - mean) * k * gain[i] + offset[i];
  }
  return x;
}

/** Slide a filter along time, each channel on its own. Outside the song counts as zero. */
function along(x, { w, b, d, size, step }) {
  const rows = x.length / d, out = new Float32Array(x.length);
  for (let r = 0; r < rows; r++) for (let i = 0; i < d; i++) out[r * d + i] = b[i];
  for (let t = 0; t < size; t++) {
    const shift = (t - (size >> 1)) * step;
    for (let r = Math.max(0, -shift); r < Math.min(rows, rows - shift); r++) {
      const to = r * d, from = (r + shift) * d, at = t * d;
      for (let i = 0; i < d; i++) out[to + i] += w[at + i] * x[from + i];
    }
  }
  return out;
}

function runBlock(x, block) {
  const y = dense(relu(dense(layerNorm(along(x, block.along), block.norm), block.mix1)), block.mix2);
  for (let i = 0; i < x.length; i++) y[i] += x[i];
  return y;
}

/**
 * 2D filter over time × bands × channels. Collects the patch around each output spot into a row,
 * then it's a dense layer. Rows are done in blocks to keep memory small.
 */
function conv2d(x, bands, { layer, channels, size: [st, sb], stride: [dt, db] }) {
  const width = bands * channels, times = x.length / width;
  const outT = Math.ceil(times / dt), outB = Math.ceil(bands / db);
  const pt = st >> 1, pb = sb >> 1;
  const out = new Float32Array(outT * outB * layer.m);
  const block = 16;
  for (let start = 0; start < outT; start += block) {
    const n = Math.min(block, outT - start);
    const patch = new Float32Array(n * outB * layer.k);
    for (let i = 0; i < st; i++) {
      for (let t = 0; t < n; t++) {
        const row = (start + t) * dt - pt + i;
        if (row < 0 || row >= times) continue;
        for (let b = 0; b < outB; b++) {
          const first = b * db - pb; // bands outside the picture stay zero
          const lo = Math.max(0, -first) * channels, hi = Math.min(sb, bands - first) * channels;
          const to = (t * outB + b) * layer.k + i * sb * channels, from = row * width + first * channels;
          for (let c = lo; c < hi; c++) patch[to + c] = x[from + c];
        }
      }
    }
    out.set(dense(patch, layer), start * outB * layer.m);
  }
  return out;
}

const sigmoid = (v) => 1 / (1 + Math.exp(-v));

/** How many of the ends are below v: which bucket v is in. */
function bucket(v, ends) {
  let i = 0;
  while (i < ends.length && ends[i] < v) i++;
  return i;
}

// ---------- weights ----------

function halfToFloat(h) {
  const exp = (h >> 10) & 31, frac = h & 1023, sign = h & 0x8000 ? -1 : 1;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (exp ? 2 ** (exp - 15) * (1 + frac / 1024) : (2 ** -14 * frac) / 1024);
}

function readTensors({ tensors }, bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  for (const { name, shape, at } of tensors) {
    const data = new Float32Array(shape.reduce((a, b) => a * b, 1));
    for (let i = 0; i < data.length; i++) data[i] = halfToFloat(view.getUint16(at + 2 * i, true));
    out[name] = { data, shape };
  }
  return out;
}

function buildLayers(manifest, bytes) {
  const { config } = manifest, t = readTensors(manifest, bytes);
  const table = (name) => t[`${name}.weight`].data;
  const full = (name) => packDense(t[`${name}.weight`], t[`${name}.bias`]);
  const norm = (name) => ({ gain: table(name), offset: t[`${name}.bias`].data });
  const conv = (name, stride) => {
    // stored outputs × channels × time × bands; the patches have channels last
    const { data, shape: [m, c, st, sb] } = t[`${name}.weight`];
    const w = new Float32Array(data.length);
    for (let o = 0, p = 0; o < m; o++) {
      for (let i = 0; i < c; i++) for (let j = 0; j < st * sb; j++, p++) w[(o * st * sb + j) * c + i] = data[p];
    }
    const layer = packDense({ data: w, shape: [m, c * st * sb] }, t[`${name}.bias`]);
    return { layer, channels: c, size: [st, sb], stride };
  };
  const block = (name, step) => {
    const { data, shape: [d, , size] } = t[`${name}.along.weight`];
    const w = new Float32Array(data.length);
    for (let i = 0; i < d; i++) for (let j = 0; j < size; j++) w[j * d + i] = data[i * size + j];
    return {
      along: { w, b: t[`${name}.along.bias`].data, d, size, step },
      norm: norm(`${name}.norm`), mix1: full(`${name}.mix1`), mix2: full(`${name}.mix2`),
    };
  };
  const blocks = (name, steps) => steps.map((step, i) => block(`${name}.${i}`, step));
  return {
    ear: {
      melIn: norm('ear.mel_in'), semiIn: norm('ear.semi_in'),
      mel1: conv('ear.mel1', [1, 2]), mel2: conv('ear.mel2', [2, 2]), semi1: conv('ear.semi1', [1, 2]),
      join: full('ear.join'), blocks: blocks('ear.blocks', config.ear),
    },
    rhythm: {
      spot: full('rhythm.spot'), blocks: blocks('rhythm.blocks', config.rhythm),
      known: full('rhythm.known'), refine: blocks('rhythm.refine', config.refine),
      norm: norm('rhythm.norm'), hit: full('rhythm.hit'), active: full('rhythm.active'),
    },
    hand: {
      sound: full('hand.sound'), ask: full('hand.ask'), key: full('hand.key'),
      chord: full('hand.chord'), hold: full('hand.hold'),
      gruIn: packDense(t['hand.gru.weight_ih_l0'], t['hand.gru.bias_ih_l0']),
      gruPast: packDense(t['hand.gru.weight_hh_l0'], t['hand.gru.bias_hh_l0']),
      ...Object.fromEntries(['part', 'gap_before', 'gap_after', 'last_chord', 'last_hold', 'value', 'far', 'step', 'hold_chord']
        .map((name) => [name, table(`hand.${name}`)])),
    },
  };
}

// ---------- ear ----------

/** Undo the volume, so a quiet song looks the same as a loud one, then scale each band. */
function levelled({ data, bands }, { gain, offset }) {
  let mean = 0;
  for (let i = 0; i < data.length; i++) mean += Math.expm1(data[i]);
  const k = 20 / Math.max(1e-3, mean / data.length);
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const b = i % bands;
    out[i] = Math.log1p(k * Math.expm1(data[i])) * gain[b] + offset[b];
  }
  return out;
}

/** Bands × channels → channels × bands within each row, the order the join layer was trained on. */
function channelsFirst(x, channels, bands) {
  const out = new Float32Array(x.length), width = channels * bands;
  for (let at = 0; at < x.length; at += width) {
    for (let b = 0; b < bands; b++) for (let c = 0; c < channels; c++) out[at + c * bands + b] = x[at + b * channels + c];
  }
  return out;
}

function listen({ mel, semi }, ear, late) {
  const m1 = relu(conv2d(levelled(mel, ear.melIn), mel.bands, ear.mel1));
  const m2 = relu(conv2d(m1, mel.bands / 2, ear.mel2));
  const s1 = relu(conv2d(levelled(semi, ear.semiIn), semi.bands, ear.semi1));
  const mw = ear.mel2.layer.m * mel.bands / 4, sw = ear.semi1.layer.m * semi.bands / 2;
  const m = channelsFirst(m2, ear.mel2.layer.m, mel.bands / 4);
  const s = channelsFirst(s1, ear.semi1.layer.m, semi.bands / 2);
  const rows = m.length / mw, both = new Float32Array(rows * (mw + sw));
  for (let r = 0; r < rows; r++) {
    both.set(m.subarray(r * mw, (r + 1) * mw), r * (mw + sw));
    const g = r - late; // semi windows are longer, so their frames are centred later
    if (g >= 0 && g < semi.frames) both.set(s.subarray(g * sw, (g + 1) * sw), r * (mw + sw) + mw);
  }
  return ear.blocks.reduce(runBlock, dense(both, ear.join));
}

/** Rows of x at fractional positions, straight line between neighbours. */
function readAt(x, d, places) {
  const last = x.length / d - 1, out = new Float32Array(places.length * d);
  places.forEach((place, r) => {
    const f = Math.min(last, Math.max(0, place)), i = Math.min(last - 1, Math.floor(f)), k = f - i;
    for (let c = 0; c < d; c++) out[r * d + c] = x[i * d + c] * (1 - k) + x[(i + 1) * d + c] * k;
  });
  return out;
}

// ---------- rhythm ----------

/** The grid: 12 spots in every beat, up to the end of the sound. */
function gridSpots(beats, seconds) {
  const spots = [];
  for (let beat = 0; beat < beats.length; beat++) {
    const length = beat + 1 < beats.length ? beats[beat + 1] - beats[beat] : beats[beat] - beats[beat - 1];
    for (let sub = 0; sub < SUBS; sub++) {
      const time = beats[beat] + (length * sub) / SUBS;
      if (time < seconds) spots.push({ beat, sub, time, length });
    }
  }
  return spots;
}

function placeInputs(spots) {
  const x = new Float32Array(spots.length * (SUBS + 2));
  spots.forEach(({ sub, length }, r) => {
    const at = r * (SUBS + 2), tempo = Math.log2(length / 0.5);
    x[at + sub] = 1;
    x[at + SUBS] = tempo;
    x[at + SUBS + 1] = tempo * tempo;
  });
  return x;
}

function decide(heard, known, rhythm) {
  const x = known ? dense(known, rhythm.known) : new Float32Array(heard.length);
  for (let i = 0; i < x.length; i++) x[i] += heard[i];
  if (!known) for (let i = 0, d = rhythm.known.m; i < x.length; i++) x[i] += rhythm.known.b[i % d];
  const h = layerNorm(rhythm.refine.reduce(runBlock, x), rhythm.norm);
  return { h, p: dense(h, rhythm.hit).map(sigmoid) };
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** What the first pass was sure about, as the second pass wants it: is a note, is no note. */
function sureOf(p, parts, [no, low, high, yes]) {
  const known = new Float32Array(p.length * 2);
  for (let i = 0; i < p.length; i++) {
    const at = Math.floor(i / parts) * parts * 2 + (i % parts);
    known[at] = clamp01((p[i] - high) / (yes - high));
    known[at + parts] = clamp01((low - p[i]) / (low - no));
  }
  return known;
}

/** Spots likely enough to be notes. Of two right next to each other, only the likelier one. */
function pickSpots(p, parts, part, bar) {
  const n = p.length / parts, at = (i) => (i >= 0 && i < n ? p[i * parts + part] : 0);
  const out = [];
  for (let i = 0; i < n; i++) if (at(i) >= bar && at(i) > at(i - 1) && at(i) >= at(i + 1)) out.push(i);
  return out;
}

// ---------- hand ----------

function addRow(x, table, row) {
  for (let i = 0; i < x.length; i++) x[i] += table[row * x.length + i];
}

/**
 * Luck added to the score of each chord. Always taking the likeliest one gets stuck on a lane, so
 * the choice is a draw by the model's own odds. The luck only depends on the part, the phrase and
 * the place in the bar: the same stretch always gets the same lanes, and a riff that comes back
 * keeps its lanes. Same numbers as dice() in ml/model.py. beat counts from a bar line.
 */
function luckOf(part, beat, sub, chord) {
  const bar = ((beat % 4) + 4) % 4;
  let x = Math.imul(Math.floor(beat / PHRASE) + 1000, 0x9E3779B1) ^ Math.imul(bar * SUBS + sub + 1, 0x85EBCA77)
    ^ Math.imul(part + 1, 0xC2B2AE3D) ^ Math.imul(chord + 1, 0x27D4EB2F);
  for (const k of [0x85EBCA6B, 0xC2B2AE35]) x = Math.imul(x ^ (x >>> 16), k);
  x = (x ^ (x >>> 16)) >>> 0;
  return -Math.log(-Math.log((x + 0.5) / 2 ** 32));
}

/** Which hold, or 0 for a tap: a note is held when all holds together are likely enough. */
function pickHold(score, bar) {
  const top = Math.max(...score), odds = Array.from(score, (s) => Math.exp(s - top));
  const sum = odds.reduce((a, b) => a + b, 0);
  if (1 - odds[0] / sum <= bar) return 0;
  let best = 1;
  for (let i = 2; i < odds.length; i++) if (odds[i] > odds[best]) best = i;
  return best;
}

/**
 * A drawn out or soft syllable can look likely in two places. Of notes less than `least` seconds
 * apart only the likelier one stays. Those already handed out always stay.
 */
function spread(played, given, spots, chance, least) {
  const rank = (i) => (given.has(i) ? 2 : chance(i));
  const kept = [];
  for (const i of [...played].sort((a, b) => rank(b) - rank(a))) {
    if (given.has(i) || kept.every((j) => Math.abs(spots[i].time - spots[j].time) >= least)) kept.push(i);
  }
  return kept.sort((a, b) => a - b);
}

/**
 * Notes that were handed out before stand as they were given: the new ones carry on from them.
 * Returns the spots to play, and what is already settled at some of them.
 */
function carryOn(picked, past, spots, holds) {
  const given = new Map();
  let at = 0;
  for (const { time, lanes, hold } of past) {
    while (at + 1 < spots.length && Math.abs(spots[at + 1].time - time) <= Math.abs(spots[at].time - time)) at++;
    if (Math.abs(spots[at].time - time) > spots[at].length / SUBS || given.has(at)) continue; // outside the window
    const length = (hold * SUBS) / spots[at].length;
    given.set(at, {
      chord: lanes.reduce((bits, lane) => bits | (1 << lane), 0), hold,
      bucket: length > 2 ? holds.reduce((a, h, i) => (i && Math.abs(h - length) < Math.abs(holds[a] - length) ? i : a), 1) : 0,
    });
  }
  if (!given.size) return { played: picked, given };
  const old = [...given.keys()], first = old[0], last = old.at(-1);
  return { played: [...picked.filter((i) => i < first - 1), ...old, ...picked.filter((i) => i > last + 1)], given };
}

function gruStep(x, h, { gruIn, gruPast }) {
  const n = h.length, a = dense(x, gruIn), b = dense(h, gruPast), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const reset = sigmoid(a[i] + b[i]), keep = sigmoid(a[n + i] + b[n + i]);
    out[i] = (1 - keep) * Math.tanh(a[2 * n + i] + reset * b[2 * n + i]) + keep * h[i];
  }
  return out;
}

/** Blend of the chords played at earlier notes, weighted by how much each is like this one. */
function lookBack(n, spots, ask, key, chords, hand, tables) {
  const k = hand.ask.m, out = new Float32Array(k), scores = [0]; // the 0 stands for "nothing alike"
  for (let j = 0; j < n; j++) {
    const back = spots[n] - spots[j];
    let s = 0;
    for (let i = 0; i < k; i++) s += ask[n * k + i] * key[j * k + i];
    const kind = tables.steps.findIndex((step) => back % step === 0);
    scores.push(s / Math.sqrt(k) + hand.far[bucket(back, tables.far)] + hand.step[kind]);
  }
  const top = Math.max(...scores);
  const weights = scores.map((s) => Math.exp(s - top));
  const sum = weights.reduce((a, b) => a + b, 0);
  for (let j = 0; j < n; j++) {
    const w = weights[j + 1] / sum;
    for (let i = 0; i < k; i++) out[i] += w * hand.value[chords[j] * k + i];
  }
  return out;
}

/** Hold in spots. It has to end before the next note, and becomes a tap when little is left. */
function holdLength(length, room, shortest) {
  const cut = Math.min(length, room);
  return cut >= shortest ? cut : 0;
}

/**
 * Lanes (as bits) and hold bucket for each picked spot of one part.
 * luck(i, chord): what chance adds to a chord's score at note i. holdBar: chance from which a note is held.
 */
function playNotes(spots, part, heard, hand, tables, { allowed, luck, holdBar, given }) {
  const n = spots.length, size = hand.sound.m, none = tables.gaps.at(-1) + 1;
  const base = dense(readAt(heard, hand.sound.k, spots), hand.sound);
  const rows = spots.map((spot, i) => {
    const row = base.subarray(i * size, (i + 1) * size);
    addRow(row, hand.part, part);
    addRow(row, hand.gap_before, bucket(i ? spot - spots[i - 1] : none, tables.gaps));
    addRow(row, hand.gap_after, bucket(i + 1 < n ? spots[i + 1] - spot : none, tables.gaps));
    return row;
  });
  const ask = dense(base, hand.ask), key = dense(base, hand.key);
  const chords = [], holds = [];
  let h = new Float32Array(size);
  for (let i = 0; i < n; i++) {
    const x = rows[i].slice();
    addRow(x, hand.last_chord, chords[i - 1] ?? 0);
    addRow(x, hand.last_hold, holds[i - 1] ?? 0);
    h = gruStep(x, h, hand);
    const y = new Float32Array(size + hand.ask.m);
    y.set(h);
    y.set(lookBack(i, spots, ask, key, chords, hand, tables), size);
    const settled = given.get(spots[i]);
    if (settled) {
      chords.push(settled.chord);
      holds.push(settled.bucket);
      continue;
    }
    const chord = dense(y, hand.chord).map((v, c) => v + luck(i, c));
    chords.push(allowed.reduce((a, b) => (chord[b] > chord[a] ? b : a)));
    const hold = dense(y, hand.hold);
    addRow(hold, hand.hold_chord, chords[i]);
    holds.push(pickHold(hold, holdBar));
  }
  return { chords, holds };
}

// ---------- the model ----------

const LANES = [0, 1, 2, 3, 4];

class ChartModel {
  constructor(manifest, bytes) {
    this.manifest = manifest;
    this.layers = buildLayers(manifest, bytes);
  }

  /** Chance of a note at every spot for every part, before anything is picked. */
  _hear({ samples, rate, beats }) {
    const { ear, rhythm } = this.layers, { config, parts, sure, late } = this.manifest;
    const spots = gridSpots(beats, samples.length / rate);
    const sound = listen(features(samples, rate), ear, late);
    const places = spots.map((s) => (s.time - frameTime(0, MEL, rate)) * rate / MEL.hop / 2);
    const x = readAt(sound, config.d, places);
    const place = dense(placeInputs(spots), rhythm.spot);
    for (let i = 0; i < x.length; i++) x[i] += place[i];
    const heard = rhythm.blocks.reduce(runBlock, x);
    const first = decide(heard, null, rhythm);
    return { spots, ...decide(heard, sureOf(first.p, parts.length, sure), rhythm) };
  }

  /**
   * firstBeat: number of beats[0] in the song, counted from a bar line, so lanes come out the same
   *   when the same stretch is heard again.
   * past: { part: [{ time, lanes, hold }] }, notes already handed out, in order, times like beats'.
   *   They come back unchanged, and the new ones follow on from them. Any before beats[0] have no
   *   place on the grid and are left out.
   */
  analyse({ samples, rate, beats, firstBeat = 0, past = {} }) {
    const { parts, bars, holds, tables, chords, heat, hold_bars: holdBars, spacing = {} } = this.manifest;
    const { rhythm, hand } = this.layers;
    const empty = { presence: 0, notes: [] };
    if (beats.length < 2 || samples.length < 2 * 4096) return { parts: Object.fromEntries(OUT_PARTS.map((p) => [p, { ...empty }])) };
    const { spots, h, p } = this._hear({ samples, rate, beats });
    const active = dense(h, rhythm.active);
    const out = {};
    for (const name of OUT_PARTS) {
      const part = parts.indexOf(name);
      let presence = 0;
      for (let i = 0; i < spots.length; i++) presence += sigmoid(active[i * parts.length + part]) / spots.length;
      const picked = pickSpots(p, parts.length, part, bars[name]);
      const carried = carryOn(picked, past[name] ?? [], spots, holds), { given } = carried;
      const chance = (at) => p[at * parts.length + part];
      const played = spacing[name] ? spread(carried.played, given, spots, chance, spacing[name]) : carried.played;
      const luck = (i, chord) => heat[name] * luckOf(part, firstBeat + spots[played[i]].beat, spots[played[i]].sub, chord);
      const chosen = playNotes(played, part, h, hand, tables, { allowed: chords, luck, holdBar: holdBars[name], given });
      const notes = played.map((at, i) => {
        const { beat, sub, time, length } = spots[at];
        return {
          beat, sub, time,
          p: given.has(at) ? Math.max(chance(at), bars[name]) : chance(at),
          lanes: LANES.filter((lane) => chosen.chords[i] & (1 << lane)),
          hold: given.get(at)?.hold ?? (holdLength(holds[chosen.holds[i]], (played[i + 1] ?? Infinity) - at - 2, holds[1]) * length) / SUBS,
        };
      });
      out[name] = { presence, notes };
    }
    return { parts: out };
  }
}

/** Build the model from its manifest (parsed JSON) and weights (Uint8Array). For Node and tests. */
export const createModel = (manifest, bytes) => new ChartModel(manifest, bytes);

/** Load the model whose manifest is at `url`. Null when there is none, or it can't be used. */
export async function loadModel(url) {
  try {
    const answer = await fetch(url);
    if (!answer.ok) return null;
    const manifest = await answer.json();
    const weights = await fetch(new URL(manifest.weights, answer.url || url));
    if (!weights.ok) return null;
    const bytes = new Uint8Array(await weights.arrayBuffer());
    if (bytes.length !== manifest.bytes) return null;
    return createModel(manifest, bytes);
  } catch {
    return null; // no model, or not one we can read: the hand-written charter takes over
  }
}
