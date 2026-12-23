// Sound features for the chart model. Must give the same numbers as ml/features.py, which made
// the training data, so change both together. tests/ml-model.test.js compares them.
//
//   mel:  short windows, 80 bands evenly spaced to the ear: when things hit
//   semi: long windows, one band per semitone: which notes are playing
//
// Values are log1p(100 · average magnitude in the band). Input is mono at 22050 or 24000 Hz.

export const MEL = { window: 1024, hop: 256, bands: 80 };
export const SEMI = { window: 4096, hop: 512, bands: 72 };

const MEL_LOW = 30, MEL_HIGH = 10000;
const SEMI_FIRST = 28; // MIDI note of the first semitone band

/** Seconds of a frame's centre. */
export const frameTime = (frame, { window, hop }, rate) => (frame * hop + window / 2) / rate;

/** In-place complex FFT of size n (a power of two), two radix-2 steps at a time. */
function makeFFT(n) {
  const bits = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  const cos = new Float64Array(n), sin = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    let size = 1;
    if (bits & 1) {
      for (let i = 0; i < n; i += 2) {
        const r = re[i + 1], m = im[i + 1];
        re[i + 1] = re[i] - r; im[i + 1] = im[i] - m;
        re[i] += r; im[i] += m;
      }
      size = 2;
    }
    for (; size < n; size *= 4) {
      const step = n / (size * 4);
      for (let j = 0; j < size; j++) {
        const w = j * step;
        const c1 = cos[w], s1 = sin[w], c2 = cos[2 * w], s2 = sin[2 * w], c3 = cos[3 * w], s3 = sin[3 * w];
        for (let a = j; a < n; a += size * 4) {
          const b = a + size, c = b + size, d = c + size;
          // bit reversal leaves the quarter at `b` holding the even-odd terms: twice the angle
          const br = re[b] * c2 - im[b] * s2, bi = re[b] * s2 + im[b] * c2;
          const cr = re[c] * c1 - im[c] * s1, ci = re[c] * s1 + im[c] * c1;
          const dr = re[d] * c3 - im[d] * s3, di = re[d] * s3 + im[d] * c3;
          const pr = re[a] + br, pi = im[a] + bi, qr = re[a] - br, qi = im[a] - bi;
          const ur = cr + dr, ui = ci + di, vr = ci - di, vi = dr - cr;
          re[a] = pr + ur; im[a] = pi + ui;
          re[c] = pr - ur; im[c] = pi - ui;
          re[b] = qr + vr; im[b] = qi + vi;
          re[d] = qr - vr; im[d] = qi - vi;
        }
      }
    }
  };
}

/** Triangular bands as { from, weights } per band. Each side is at least one FFT bin wide. */
function triangles(edges, window, rate) {
  const binHz = rate / window, bins = window / 2 + 1;
  return edges.map(([low, centre, high]) => {
    const rise = Math.max(centre - low, binHz), fall = Math.max(high - centre, binHz);
    const from = Math.max(0, Math.floor((centre - rise) / binHz));
    const to = Math.min(bins - 1, Math.ceil((centre + fall) / binHz));
    const weights = [];
    let sum = 0;
    for (let k = from; k <= to; k++) {
      const f = k * binHz;
      const w = Math.max(0, 1 - Math.abs(f - centre) / (f <= centre ? rise : fall));
      weights.push(w);
      sum += w;
    }
    return { from, weights: Float64Array.from(weights, (w) => w / sum) };
  });
}

function melEdges() {
  const toMel = (f) => 2595 * Math.log10(1 + f / 700);
  const low = toMel(MEL_LOW), high = toMel(MEL_HIGH);
  const at = (i) => 700 * (10 ** ((low + ((high - low) * i) / (MEL.bands + 1)) / 2595) - 1);
  return Array.from({ length: MEL.bands }, (_, i) => [at(i), at(i + 1), at(i + 2)]);
}

function semiEdges() {
  const hz = (note) => 440 * 2 ** ((note - 69) / 12);
  return Array.from({ length: SEMI.bands }, (_, i) => [-1, 0, 1].map((d) => hz(SEMI_FIRST + i + d)));
}

/** Frames × bands, row by row in one Float32Array. */
function spectrogram(data, { window, hop, bands }, edges, rate) {
  const frames = Math.max(0, Math.floor((data.length - window) / hop));
  const out = new Float32Array(frames * bands);
  const filters = triangles(edges, window, rate);
  const top = Math.max(...filters.map((f) => f.from + f.weights.length));
  const fft = makeFFT(window);
  const hann = Float64Array.from({ length: window }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / window));
  const re = new Float64Array(window), im = new Float64Array(window);
  const magA = new Float64Array(window / 2 + 1), magB = new Float64Array(window / 2 + 1);

  const store = (mag, frame) => {
    for (let b = 0; b < bands; b++) {
      const { from, weights } = filters[b];
      let s = 0;
      for (let k = 0; k < weights.length; k++) s += weights[k] * mag[from + k];
      out[frame * bands + b] = Math.log1p(100 * s);
    }
  };

  // Two real frames fit in one complex FFT: one as the real part, one as the imaginary part.
  for (let f = 0; f < frames; f += 2) {
    const a = f * hop, b = f + 1 < frames ? a + hop : -1;
    for (let i = 0; i < window; i++) {
      re[i] = data[a + i] * hann[i];
      im[i] = b < 0 ? 0 : data[b + i] * hann[i];
    }
    fft(re, im);
    for (let k = 0; k < top; k++) {
      const m = (window - k) % window;
      const ar = re[k] + re[m], ai = im[k] - im[m], br = im[k] + im[m], bi = re[m] - re[k];
      magA[k] = Math.sqrt(ar * ar + ai * ai) / 2;
      magB[k] = Math.sqrt(br * br + bi * bi) / 2;
    }
    store(magA, f);
    if (b >= 0) store(magB, f + 1);
  }
  return { data: out, frames, bands };
}

/** { mel, semi } of mono samples already averaged down by downsample(). */
export function features(samples, rate) {
  return {
    mel: spectrogram(samples, MEL, melEdges(), rate),
    semi: spectrogram(samples, SEMI, semiEdges(), rate),
  };
}
