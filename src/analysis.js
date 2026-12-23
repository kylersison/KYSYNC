// Beat finding and note picking: turn raw audio samples into highway notes.
// src/liveChart.js runs these steps on a song while it's still coming in.
//
//   1. Short-time FFT → spectral flux (how much new energy appears each ~12 ms), and how
//      much of it is bass (kick drums, bass notes).
//   2. Tempo: autocorrelate the flux to find the beat period, then fine-tune BPM and
//      beat phase by checking which grid lines up best with the audio.
//   3. Beats: a tracker that follows small tempo drift.
//   4. Notes: the hits that stand out from what's around them on a 16th-note grid, on or off
//      the beat, lane by brightness (low sounds left, high sounds right). Notes that ring
//      become holds.
//
// Pure functions, no DOM: runs in a Web Worker in the browser and in Node for tests.

import { lanesFor } from './constants.js';

const TARGET_RATE = 22050;
const N = 1024;   // FFT size (~46 ms)
const HOP = 256;  // ~11.6 ms

// ---------- FFT ----------

function makeFFT(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const tr = re[i + j + half] * cos[k] + im[i + j + half] * sin[k];
          const ti = -re[i + j + half] * sin[k] + im[i + j + half] * cos[k];
          re[i + j + half] = re[i + j] - tr;
          im[i + j + half] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
  };
}

// ---------- helpers ----------

export function downsample(samples, rate) {
  const f = Math.max(1, Math.round(rate / TARGET_RATE));
  if (f === 1) return { data: samples, rate };
  const out = new Float32Array(Math.floor(samples.length / f));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < f; j++) s += samples[i * f + j];
    out[i] = s / f;
  }
  return { data: out, rate: rate / f };
}

function movingMean(arr, radius) {
  const out = new Float32Array(arr.length);
  let sum = 0, lo = 0, hi = -1;
  for (let i = 0; i < arr.length; i++) {
    while (hi < Math.min(arr.length - 1, i + radius)) sum += arr[++hi];
    while (lo < i - radius) sum -= arr[lo++];
    out[i] = sum / (hi - lo + 1);
  }
  return out;
}

/**
 * What counts as loud around each moment: the 95th percentile over ±4 s. Judging hits against
 * this, not the whole song, is what gives a quiet verse notes too. Floored at a share of the
 * overall level so near-silence isn't blown up into hits.
 */
function localLoud(arr, hopSec) {
  const radius = Math.round(4 / hopSec), step = Math.max(1, Math.round(0.5 / hopSec));
  const floor = (percentile(arr, 0.95) || 1) * 0.08;
  const marks = [];
  for (let c = 0; c < arr.length + step; c += step) {
    marks.push(Math.max(floor, percentile(arr.subarray(Math.max(0, c - radius), c + radius), 0.95)));
  }
  return (i) => {
    const x = i / step, k = Math.floor(x);
    return marks[k] + ((marks[k + 1] ?? marks[k]) - marks[k]) * (x - k);
  };
}

function percentile(arr, p) {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] || 0;
}

// ---------- 1. spectral flux ----------

export function spectralFlux(samples, rate) {
  const { data, rate: sr } = downsample(samples, rate);
  const frames = Math.max(0, Math.floor((data.length - N) / HOP));
  const fft = makeFFT(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

  const binHz = sr / N;
  const lowMax = Math.round(160 / binHz);          // kick / bass
  const tuneMin = Math.round(200 / binHz), tuneMax = Math.round(2500 / binHz); // vocals, melody

  const all = new Float32Array(frames);
  const energy = new Float32Array(frames); // linear-magnitude flux: loud hits dominate
  const tune = new Float32Array(frames);   // the same, vocals and melody range only
  const low = new Float32Array(frames);
  const centroid = new Float32Array(frames);
  const level = new Float32Array(frames); // RMS loudness of each frame

  const re = new Float64Array(N), im = new Float64Array(N);
  let prev = new Float64Array(N / 2), cur = new Float64Array(N / 2);
  // Band balance uses linear magnitudes: log compression flattens the big low-end
  // energy of a kick drum, which makes kicks and snares look alike.
  let prevLin = new Float64Array(N / 2), curLin = new Float64Array(N / 2);

  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    let sq = 0;
    for (let i = 0; i < N; i++) { const x = data[off + i]; sq += x * x; re[i] = x * win[i]; im[i] = 0; }
    level[f] = Math.sqrt(sq / N);
    fft(re, im);
    let fa = 0, fl = 0, ft = 0, flin = 0, cw = 0;
    for (let k = 1; k < N / 2; k++) {
      const lin = Math.hypot(re[k], im[k]);
      const mag = Math.log1p(100 * lin);
      cur[k] = mag;
      curLin[k] = lin;
      const d = mag - prev[k];
      if (d > 0) { fa += d; cw += d * k; }
      const dl = lin - prevLin[k];
      if (dl > 0) {
        flin += dl;
        if (k <= lowMax) fl += dl;
        else if (k >= tuneMin && k <= tuneMax) ft += dl;
      }
    }
    all[f] = fa;
    energy[f] = Math.sqrt(flin);
    tune[f] = Math.sqrt(ft);
    low[f] = flin > 0 ? fl / flin : 0;
    centroid[f] = fa > 0 ? (cw / fa) * binHz : 0;
    [prev, cur] = [cur, prev];
    [prevLin, curLin] = [curLin, prevLin];
  }
  const hopSec = HOP / sr;
  // Time of flux frame 0. Frame f compares windows f-1 and f; a hit's flux peaks a little
  // after it reaches the window middle. The +11 ms was measured on synthetic drum hits.
  const t0 = (N / 2) / sr + 0.011;
  return { all, energy, tune, low, centroid, level, hopSec, t0, frames, duration: samples.length / rate };
}

// ---------- 2. tempo + beat phase ----------

/** `near`: only look within ±5% of this BPM (when the tempo is already known). */
export function estimateTempo(flux, near = null) {
  const { all, hopSec, t0 } = flux;
  // Novelty: flux above its local average
  const mean = movingMean(all, Math.round(0.25 / hopSec));
  const nov = new Float32Array(all.length);
  for (let i = 0; i < all.length; i++) nov[i] = Math.max(0, all[i] - mean[i]);

  // Autocorrelation over 60–200 BPM, weighted toward ~120 BPM (log-normal, 1 octave)
  const minLag = Math.floor(60 / 200 / hopSec), maxLag = Math.ceil(60 / 60 / hopSec);
  let bestLag = minLag, bestScore = -Infinity;
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < nov.length; i++) s += nov[i] * nov[i - lag];
    s /= nov.length - lag;
    const bpm = 60 / (lag * hopSec);
    const w = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.0) ** 2);
    scores[lag] = near && Math.abs(bpm / near - 1) > 0.05 ? 0 : s * w;
    if (scores[lag] > bestScore) { bestScore = scores[lag]; bestLag = lag; }
  }
  // Parabolic refinement
  const a = scores[bestLag - 1] || 0, b = scores[bestLag], c = scores[bestLag + 1] || 0;
  const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  let bpm = 60 / ((bestLag + Math.max(-0.5, Math.min(0.5, shift))) * hopSec);

  // Fine search: which BPM + phase lines a beat grid up with the most energy?
  // Bass-heavy hits (kicks, bass notes) count extra: they usually land on the beat,
  // which keeps the grid from locking onto off-beat hi-hats or melodies.
  const beatNov = new Float32Array(nov.length);
  for (let i = 0; i < nov.length; i++) beatNov[i] = nov[i] * (0.25 + flux.low[i]);
  const at = (t) => {
    const x = (t - t0) / hopSec;
    const i = Math.floor(x);
    if (i < 0 || i + 1 >= beatNov.length) return 0;
    return beatNov[i] + (beatNov[i + 1] - beatNov[i]) * (x - i);
  };
  const dur = flux.duration;
  let best = { bpm, phase: 0, score: -Infinity };
  for (let k = -40; k <= 40; k++) {
    const cand = bpm * (1 + k * 0.0008);
    const beat = 60 / cand;
    for (let p = 0; p < 48; p++) {
      const phase = (p / 48) * beat;
      let s = 0;
      for (let t = phase; t < dur; t += beat) s += at(t) + 0.5 * at(t + beat / 2);
      if (s > best.score) best = { bpm: cand, phase, score: s };
    }
  }
  // Refine phase finer around the best
  const beat = 60 / best.bpm;
  for (let p = -12; p <= 12; p++) {
    const phase = best.phase + (p / 12) * (beat / 48);
    let s = 0;
    for (let t = phase; t < dur; t += beat) s += at(t) + 0.5 * at(t + beat / 2);
    if (s > best.score) best = { ...best, phase, score: s };
  }

  let finalBpm = best.bpm;
  while (finalBpm < 75) finalBpm *= 2;
  while (finalBpm > 190) finalBpm /= 2;
  const fb = 60 / finalBpm;
  return { bpm: finalBpm, offset: ((best.phase % fb) + fb) % fb, novelty: nov };
}

// ---------- 3. beat tracking ----------

/**
 * Dynamic-programming beat tracker (Ellis 2007). Finds the sequence of beats that best
 * lines up with strong onsets while keeping intervals close to the estimated tempo,
 * so it follows small tempo drift instead of assuming a perfectly fixed grid.
 */
export function trackBeats(flux, bpm) {
  const { hopSec, t0, energy, low } = flux;
  // Beat envelope from linear-magnitude flux (loud kicks and snares dominate, quiet but
  // sharp hi-hats don't), with extra weight on bass-heavy hits.
  const mean = movingMean(energy, Math.round(0.25 / hopSec));
  const env = new Float64Array(energy.length);
  let sq = 0;
  for (let i = 0; i < energy.length; i++) {
    env[i] = Math.max(0, energy[i] - mean[i]) * (0.5 + low[i]);
    sq += env[i] * env[i];
  }
  const std = Math.sqrt(sq / Math.max(1, env.length)) || 1;
  for (let i = 0; i < env.length; i++) env[i] /= std;

  const P = 60 / bpm / hopSec;           // beat period in frames
  const tight = 100;                      // how strongly to keep the tempo steady
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(P / 2), hi = Math.round(2 * P);
  for (let t = 0; t < n; t++) {
    let best = -Infinity, arg = -1;
    for (let tau = t - hi; tau <= t - lo; tau++) {
      if (tau < 0) continue;
      const pen = Math.log((t - tau) / P);
      const v = score[tau] - tight * pen * pen;
      if (v > best) { best = v; arg = tau; }
    }
    if (arg >= 0 && best > 0) { score[t] = env[t] + best; back[t] = arg; }
    else score[t] = env[t];
  }
  // Best final beat within the last period, then walk backwards
  let end = n - 1;
  for (let t = Math.max(0, n - Math.ceil(P)); t < n; t++) if (score[t] > score[end]) end = t;
  const frames = [];
  for (let t = end; t >= 0; t = back[t]) frames.push(t);
  frames.reverse();
  const raw = frames.map((f) => t0 + f * hopSec);

  // Beat times are quantized to ~12 ms frames. Smooth the jitter with a local straight-line
  // fit over ±4 beats: keeps slow tempo drift, removes frame-rounding wobble.
  const W = 4;
  return raw.map((_, i) => {
    let n2 = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(raw.length - 1, i + W); j++) {
      n2++; sx += j; sy += raw[j]; sxx += j * j; sxy += j * raw[j];
    }
    const slope = (n2 * sxy - sx * sy) / (n2 * sxx - sx * sx || 1);
    const icpt = (sy - slope * sx) / n2;
    return n2 > 2 ? icpt + slope * i : raw[i];
  });
}

// ---------- 4. notes ----------

const HARD = { subs: [0, 1, 2, 3], perBeat: 1.2, gap: 0.5, minSec: 0.15, w8: 0.9, w16: 0.75, tight: 0.05, big: true, hold: 1.25 };

export const DIFFS = {
  // subs: allowed spots in a beat (0 = on the beat, 2 = 8th, 1 and 3 = 16ths)
  // perBeat: notes per beat to aim for; gap / minSec: least space between notes (beats / seconds)
  // w8, w16: how much an off-beat hit counts next to one on the beat
  // tight: cost of a note less than a beat after another, so quick pairs need strong hits
  // big: chords allowed; hold: shortest gap (beats) after a note that can turn it into a hold
  easy:   { subs: [0],          perBeat: 0.42, gap: 1,    minSec: 0.4,  w8: 0,    w16: 0,    tight: 0,    big: false, hold: 2 },
  medium: { subs: [0, 1, 2, 3], perBeat: 0.85, gap: 0.5,  minSec: 0.22, w8: 0.95, w16: 0.75, tight: 0.1,  big: true,  hold: 1.5 },
  hard:   HARD,
  'pre-expert': HARD, // the same notes as Hard, so the L key is the only new thing
  expert: { subs: [0, 1, 2, 3], perBeat: 1.5,  gap: 0.25, minSec: 0.08, w8: 0.95, w16: 0.8,  tight: 0,    big: true,  hold: 1 },
};

const MIN_HIT = 0.22; // weaker than this isn't a hit
const MAX_HIT = 3;

// What makes a hit strong: overall loudness (drums lead), vocals and melody, and sharpness (so
// crisp but quiet sounds still count a little).
export const HIT_MIX = { energy: 0.45, tune: 0.4, all: 0.15 };

// At most this share of a highway chart's notes become holds.
const MAX_HOLD_SHARE = 0.45;

/**
 * Turn picked notes into holds where the music rings (highway only). A note becomes a hold
 * when the sound keeps going after it (loudness stays up, nothing strong hits) for at
 * least cfg.hold beats. Weak notes that were only picked to fill the quota inside that
 * stretch are folded into the hold. Holds end on an 8th, leaving at least half a beat to
 * get your finger back for the next note. Returns the notes that remain, each with `hold`
 * (seconds, 0 for a tap).
 */
function addHolds(notes, slots, flux, beatLen, cfg) {
  const out = notes.map((n) => ({ ...n, hold: 0 }));
  if (!cfg.hold || notes.length < 2) return out;
  const { level, t0, hopSec } = flux;
  const fi = (t) => Math.max(0, Math.min(level.length - 1, Math.round((t - t0) / hopSec)));
  const eighth = beatLen / 2;
  const weak = (m, n) => m.strength < Math.min(0.45, 0.4 * n.strength);

  const cands = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    let j = i + 1;
    while (j < notes.length && notes[j].time - n.time < 4 * beatLen && weak(notes[j], n)) j++;
    const next = j < notes.length ? notes[j].time : n.time + 4 * beatLen + eighth;
    if (next - n.time < cfg.hold * beatLen * 0.97) continue;
    // Something strong hitting while the note rings ends the hold there: you'd want to hit it.
    const loud = Math.max(0.6, 0.6 * n.strength);
    const hit = slots.find((s) => s.time > n.time + 0.03 && s.strength > loud);
    const room = Math.min(next - n.time - Math.max(eighth, 0.15), hit ? hit.time - n.time : Infinity, 4 * beatLen);
    const len = Math.floor((room + 1e-6) / eighth) * eighth;
    if (len < beatLen * 0.9) continue;

    // Does the sound keep ringing? Compare loudness through the hold with the attack.
    const f0 = fi(n.time), f1 = fi(n.time + len);
    let peak = 0;
    for (let f = f0; f <= f0 + 3; f++) peak = Math.max(peak, level[f] || 0);
    if (!(peak > 0) || f1 - f0 < 4) continue;
    const body = Array.from(level.subarray(f0 + 2, f1)).sort((a, b) => a - b);
    const low = body[Math.floor(body.length * 0.2)];
    const mean = body.reduce((a, b) => a + b, 0) / body.length;
    if (mean < 0.55 * peak || low < 0.3 * peak) continue;

    let busy = 0; // prefer holds with little else going on
    for (const sl of slots) {
      if (sl.time <= n.time + 0.03) continue;
      if (sl.time >= n.time + len - 0.03) break;
      busy = Math.max(busy, sl.strength);
    }

    cands.push({ i, j, len, ring: mean / peak - busy * 0.3 });
  }

  // Best-ringing first, up to a share of the chart; a hold can't swallow another's head.
  cands.sort((a, b) => b.ring - a.ring);
  const keep = Math.ceil(notes.length * MAX_HOLD_SHARE);
  const gone = new Array(notes.length).fill(false);
  const head = new Array(notes.length).fill(false);
  let made = 0;
  for (const c of cands) {
    if (made >= keep) break;
    if (gone[c.i]) continue;
    let clash = false;
    for (let k = c.i + 1; k < c.j; k++) if (head[k]) clash = true;
    if (clash) continue;
    out[c.i].hold = c.len;
    head[c.i] = true;
    for (let k = c.i + 1; k < c.j; k++) gone[k] = true;
    made++;
  }
  return out.filter((_, k) => !gone[k]);
}

/** Every 16th-note position between tracked beats, with how strong the sound is there. */
function gridSlots(flux, beats) {
  const { low, centroid, hopSec, t0 } = flux;
  // How hard each moment hits, from three views of the sound. Each is scaled by how loud that
  // view is around then, so a melody can stand out next to drums that are much louder.
  const nov = new Float32Array(flux.all.length);
  for (const [name, share] of Object.entries(HIT_MIX)) {
    const mean = movingMean(flux[name], Math.round(0.25 / hopSec));
    const rise = flux[name].map((v, i) => Math.max(0, v - mean[i]));
    const loud = localLoud(rise, hopSec);
    for (let i = 0; i < nov.length; i++) nov[i] += share * rise[i] / loud(i);
  }
  const p95 = percentile(nov, 0.95) || 1;
  const frameOf = (t) => Math.round((t - t0) / hopSec);
  const slots = [];
  for (let b = 0; b < beats.length - 1; b++) {
    const step = (beats[b + 1] - beats[b]) / 4;
    for (let k = 0; k < 4; k++) {
      const time = beats[b] + k * step;
      const f = frameOf(time);
      // strongest frame within ±25 ms of the grid point
      let best = -1, bi = f;
      const r = Math.max(1, Math.round(0.025 / hopSec));
      for (let j = f - r; j <= f + r; j++) if (j >= 0 && j < nov.length && nov[j] > best) { best = nov[j]; bi = j; }
      if (best < 0) continue;
      slots.push({
        time, beat: b, sub: k,
        strength: Math.min(MAX_HIT, best / p95),
        low: Math.max(low[bi] || 0, low[bi + 1] || 0),
        centroid: centroid[bi] || 0,
      });
    }
  }
  return addPull(slots);
}

/**
 * How much each hit asks for a note (`pull`): its strength, plus some of the strength at the
 * same spot 1 and 2 bars away, so a rhythm that repeats gets the same notes each time around.
 * Only real hits get this help; it never makes a note out of nothing.
 */
export function addPull(slots) {
  const at = new Map(slots.map((s) => [s.beat * 4 + s.sub, s.strength]));
  for (const s of slots) {
    s.pull = s.strength;
    if (s.strength < MIN_HIT) continue;
    let sum = 0, n = 0;
    for (const bars of [-2, -1, 1, 2]) {
      const v = at.get((s.beat + bars * 4) * 4 + s.sub);
      if (v != null) { sum += v; n++; }
    }
    if (n) s.pull = 0.7 * s.strength + 0.3 * (sum / n);
  }
  return slots;
}

/**
 * Choose which hits become notes: the set with the most total pull that keeps the minimum gap.
 * Looking at the whole set at once matters. Taking the strongest first let an ordinary beat
 * block the off-beat hit next to it that you'd actually want to play.
 *
 * Every note also costs a flat price, set so the total comes out near `quota`. The price is
 * the same everywhere, so busy bars get more notes and calm ones fewer.
 *
 * `from`: only pick notes after this time (the ones before are already handed out). The price
 * still comes from all of them. Also thins the model's charts (src/ml/arrange.js).
 */
export function pickNotes(cands, cfg, beatLen, quota, from = -Infinity) {
  const weight = (s) => (s.sub === 0 ? 1 : s.sub === 2 ? cfg.w8 : cfg.w16);
  const worth = cands.map((s) => s.pull * weight(s));
  const minGap = Math.max(cfg.gap * beatLen, cfg.minSec) * 0.97;
  const free = Math.max(minGap, beatLen * 0.97); // notes this far apart don't cost cfg.tight
  const n = cands.length;

  const pick = (price, first = 0) => {
    const total = new Float64Array(n); // best total ending with note i
    const back = new Int32Array(n);
    const best = new Int32Array(n);    // note that ends the best set within 0..i
    let far = first - 1;               // last note at least `free` before i
    for (let i = first; i < n; i++) {
      while (far + 1 < i && cands[i].time - cands[far + 1].time >= free) far++;
      let top = 0, from = -1;
      if (far >= first && total[best[far]] > 0) { from = best[far]; top = total[from]; }
      for (let j = far + 1; j < i && cands[i].time - cands[j].time >= minGap; j++) {
        if (total[j] - cfg.tight > top) { top = total[j] - cfg.tight; from = j; }
      }
      total[i] = worth[i] - price + top;
      back[i] = from;
      best[i] = i > first && total[best[i - 1]] >= total[i] ? best[i - 1] : i;
    }
    const out = [];
    for (let i = n > first && total[best[n - 1]] > 0 ? best[n - 1] : -1; i >= 0; i = back[i]) out.push(cands[i]);
    return out.reverse();
  };

  const start = from === -Infinity ? 0 : cands.filter((s) => s.time < from).length;
  let lo = 0, hi = MAX_HIT;
  let over = pick(lo).length, under = 0;
  if (over <= quota) return pick(lo, start);
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    const count = pick(mid).length;
    if (count > quota) { lo = mid; over = count; } else { hi = mid; under = count; }
  }
  // A steady pattern gains or loses a whole layer of hits at once, so take the closer one.
  return pick(over - quota < quota - under ? lo : hi, start);
}

export function buildCharts(flux, beats) {
  const beatLen = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0.5;
  const slots = gridSlots(flux, beats);

  // Bar phase: which of every 4 beats carries the most bass → treat as beat 1 of the bar
  const barScore = [0, 0, 0, 0];
  for (const s of slots) if (s.sub === 0) barScore[s.beat % 4] += s.strength * s.low;
  const barPhase = barScore.indexOf(Math.max(...barScore));

  // Beats where the song is actually playing (skip silent intros/outros for quotas)
  const activeBeats = new Set(slots.filter((s) => s.strength > 0.15).map((s) => s.beat)).size;

  const difficulties = {};
  for (const [name, cfg] of Object.entries(DIFFS)) {
    const hits = slots.filter((s) => cfg.subs.includes(s.sub) && s.strength >= MIN_HIT);
    const notes = pickNotes(hits, cfg, beatLen, Math.round(activeBeats * cfg.perBeat));
    const strengths = notes.map((n) => n.strength).sort((a, b) => a - b);
    const bigCut = cfg.big ? strengths[Math.floor(strengths.length * 0.95)] ?? Infinity : Infinity;
    const isBig = (n) => n.sub === 0 && (n.beat - barPhase) % 4 === 0 && n.strength >= bigCut;

    // Lane by brightness (centroid quantiles)
    const cents = notes.map((n) => n.centroid).sort((a, b) => a - b);
    const lanes = lanesFor(name);
    const q = Array.from({ length: lanes - 1 }, (_, i) => cents[Math.floor(((i + 1) / lanes) * cents.length)] ?? 0);
    const laneOf = (c) => q.filter((x) => c > x).length;
    const hw = [];
    for (const n of addHolds(notes, slots, flux, beatLen, cfg)) {
      const lane = laneOf(n.centroid);
      hw.push({ time: round3(n.time), lane, duration: round3(n.hold) });
      // big hits are chords; a held chord holds both keys
      if (isBig(n)) hw.push({ time: round3(n.time), lane: lane + 2 < lanes ? lane + 2 : lane - 2, duration: round3(n.hold) });
    }
    difficulties[name] = hw;
  }
  return { bpm: 60 / beatLen, beats, barPhase, difficulties };
}

export const round3 = (x) => Math.round(x * 1000) / 1000;
