// Records the captured tab and plays it back late, on the AudioContext's own clock.
//
// Song time 0 is the first sample with sound in it. Recording and playback share one
// timeline (samples since then), so the notes, the audio and the game clock can't drift apart.
// Audio stays in memory and is dropped when the song is closed.
//
// In:  { cmd: 'record', needQuiet } | { cmd: 'stop', end } | { cmd: 'play', frame } | { cmd: 'silence' } | { cmd: 'clear' }
// Out: { type: 'started' } | { type: 'audio', samples (mono) }
const CHUNK = 48000;        // storage grows in pieces this long
const BLOCK = 2048;         // mono block sent out for charting
const SOUND = 0.001;        // peak that counts as sound (-60 dB)
const QUIET = 0.4;          // seconds of quiet that separate the previous song from this one
const FADE = 0.25;          // seconds the sound fades over, where it's cut short

class LiveTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data.cmd === 'record') { this.reset(); this.state = 'waiting'; this.needQuiet = data.needQuiet; }
      else if (data.cmd === 'stop') { this.state = 'idle'; this.end = data.end; }
      else if (data.cmd === 'play') this.playFrame = data.frame;
      else if (data.cmd === 'silence') this.playFrame = null;
      else if (data.cmd === 'clear') this.reset();
    };
  }

  reset() {
    this.state = 'idle';     // idle → waiting (for sound) → recording
    this.needQuiet = false;
    this.quiet = 0;
    this.chunks = [];        // [[left, right], ...]
    this.length = 0;         // frames recorded
    this.end = Infinity;     // frames to play: less than recorded if the song started over
    this.playFrame = null;   // context frame where song time 0 plays
    this.block = new Float32Array(BLOCK);
    this.fill = 0;
  }

  process([input], [output]) {
    const left = input[0], right = input[1] || left;
    const n = output[0].length;
    if (this.state === 'waiting') this.listen(left, n);
    if (this.state === 'recording') this.record(left, right, n);
    if (this.playFrame != null) this.play(output, n);
    return true;
  }

  listen(left, n) {
    const loud = !!left && left.some((x) => Math.abs(x) > SOUND);
    if (!loud) {
      this.quiet += n;
      if (this.quiet > QUIET * sampleRate) this.needQuiet = false;
    } else {
      this.quiet = 0;
      if (!this.needQuiet) {
        this.state = 'recording';
        this.port.postMessage({ type: 'started' });
      }
    }
  }

  record(left, right, n) {
    for (let i = 0; i < n; i++) {
      const at = this.length % CHUNK;
      if (at === 0) this.chunks.push([new Float32Array(CHUNK), new Float32Array(CHUNK)]);
      const chunk = this.chunks[this.chunks.length - 1];
      const l = left ? left[i] : 0, r = left ? right[i] : 0;
      chunk[0][at] = l;
      chunk[1][at] = r;
      this.length++;
      this.block[this.fill++] = (l + r) / 2;
      if (this.fill === BLOCK) {
        const samples = this.block;
        this.port.postMessage({ type: 'audio', samples }, [samples.buffer]);
        this.block = new Float32Array(BLOCK);
        this.fill = 0;
      }
    }
  }

  play(output, n) {
    const right = output[1] || output[0];
    for (let i = 0; i < n; i++) {
      const at = currentFrame + i - this.playFrame;
      if (at < 0 || at >= Math.min(this.length, this.end)) continue;
      const chunk = this.chunks[Math.floor(at / CHUNK)];
      const gain = Math.min(1, (this.end - at) / (FADE * sampleRate));
      output[0][i] = chunk[0][at % CHUNK] * gain;
      right[i] = chunk[1][at % CHUNK] * gain;
    }
  }
}

registerProcessor('live-tap', LiveTap);
