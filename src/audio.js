// AudioEngine: the game clock.
//
// Rule #1 of rhythm games: never time things off frames or setTimeout.
// Everything here is derived from the AudioContext clock, and "now" means
// "the sample the player is hearing right now" (output latency included).
//
// The song itself is recorded and played back by the live player (src/live.js); this class
// decides when, and turns the AudioContext clock into song time.

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.live = null;     // live player, while a song plays
    this.startAt = 0;     // context time at which song time = 0
    this.frozen = null;   // song time while paused
    this.volume = 0.8;    // 0..1, applied through the master gain
    this.master = null;
  }

  /** Must be called from a user gesture (click / key) the first time. */
  ensure() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume * this.volume;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  /**
   * Context time being heard at a given performance.now() timestamp.
   * Keyboard events carry event.timeStamp on the same clock, so input is
   * judged at the moment the key went down, not when the handler ran.
   */
  heardTime(perfMs = performance.now()) {
    const ctx = this.ctx;
    if (!ctx) return 0;
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      if (ts.contextTime > 0 && ts.performanceTime > 0) {
        // Right after a suspend/resume the output timestamp can be stale, and extrapolating
        // from it would jump ahead by the whole pause. Nothing can be heard past currentTime.
        return Math.min(ctx.currentTime, ts.contextTime + (perfMs - ts.performanceTime) / 1000);
      }
    }
    const latency = ctx.outputLatency || ctx.baseLatency || 0;
    return ctx.currentTime - latency - (performance.now() - perfMs) / 1000;
  }

  /** Current song time in seconds (negative during the lead-in). */
  now() {
    if (this.frozen != null) return this.frozen;
    return this.heardTime() - this.startAt;
  }

  /** Song time at a given event timestamp. */
  timeAt(perfMs) {
    if (this.frozen != null) return this.frozen;
    return this.heardTime(perfMs) - this.startAt;
  }

  /** Start a song. Song time 0 lands `leadIn` seconds from now. */
  play(player, leadIn = 2) {
    this.ensure();
    this.stop();
    this.live = player;
    this._playFrom(-leadIn, 0);
  }

  /** Play so that song time `songTime` is heard `delay` s from now. */
  _playFrom(songTime, delay = 0.06) {
    this.startAt = this.ctx.currentTime + delay - songTime;
    this.live.playFrom(this.startAt);
  }

  stop() {
    this.live?.silence();
    this.live = null;
    this.frozen = null;
  }

  /** Freeze the clock (at `at`, or wherever we are now). The song keeps recording meanwhile. */
  pause(at = null) {
    if (this.frozen != null) return;
    this.frozen = at ?? this.now();
    this.live?.silence();
  }

  /** Unfreeze, but restart playback from `songTime` (used for the run-up after a pause). */
  resumeFrom(songTime) {
    this._playFrom(songTime);
    this.frozen = null;
  }

  /** 0..1. Squared so the slider feels even to the ear. */
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (!this.master) return;
    const g = this.master.gain, target = this.volume * this.volume;
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  /** Short click used by the calibration screen. */
  scheduleClick(when, accent = false) {
    const ctx = this.ensure();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = accent ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.5, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    o.connect(g).connect(this.master);
    o.start(when);
    o.stop(when + 0.08);
  }
}
