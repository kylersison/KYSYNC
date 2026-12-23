// Playing a song straight from a link: Spotify, YouTube, Apple Music, or any page with sound.
//
//   player window ──(tab sharing)──▶ live.worklet.js: records, and plays it back ~14 s late
//                                         └─▶ live.worker.js: charts it before you hear it
//
// Browsers don't let a page read another site's audio, so the person has to share the player
// window's tab once. Sharing survives moving that window to the next song.

import workletUrl from './live.worklet.js?url&no-inline';
import { DIFFICULTY_ORDER, INSTRUMENTS, chartFor } from './constants.js';
import { ReplayWatch, SOUND, songOver } from './songEnd.js';

const MAX_LENGTH = 10 * 60;   // seconds; keeps memory in check
const SLACK = 0.25;           // seconds recorded past the song's length
const TYPED_SLACK = 1;        // …or past a typed one, which the player has rounded
// where the player window waits, silent, until its sound is shared
const HOLDING_PAGE = `${import.meta.env.BASE_URL}player.html`;

// ---------- the player window ----------

/** The window the song plays in, and the shared audio coming from it. */
export class LivePlayer {
  constructor(engine) {
    this.engine = engine;
    this.win = null;
    this.stream = null;
    this.node = null;         // live-tap worklet, connected for as long as the page is open
    this.leftOpen = false;    // the last song's window is still open and out of our reach
    this.onDisconnect = null;
    this.onMessage = null;    // set by the song being recorded
    this.onModel = () => {};  // (whether there's a trained model)
    this.worker = null;       // charting worker for the next song
  }

  /** Start a charting worker for the next song, so its model is loaded by the time it's needed. */
  prepare() {
    const worker = new Worker(new URL('./live.worker.js', import.meta.url), { type: 'module' });
    worker.addEventListener('message', ({ data }) => { if (data.type === 'model') this.onModel(data.ready); });
    worker.addEventListener('error', () => { if (this.worker === worker) this.worker = null; });
    this.worker = worker;
  }

  /** Hand over the charting worker. Each song has its own, and ends it. */
  takeWorker() {
    if (!this.worker) this.prepare();
    const { worker } = this;
    this.worker = null;
    return worker;
  }

  get connected() {
    return this.stream?.getAudioTracks()[0]?.readyState === 'live';
  }

  /**
   * Open the player window (needs a click). It goes straight to the song if the window is already
   * shared, else it waits for load(). Returns false if the browser blocked it.
   */
  open(url) {
    // Some sites (YouTube) cut the tie to the window that opened them. It then looks closed
    // from here, and the next song needs a new window and sharing again.
    this.leftOpen = this.connected && (!this.win || this.win.closed);
    if (this.leftOpen) this.disconnect();
    const w = 520, h = 720;
    const left = Math.max(0, screen.availWidth - w - 20);
    this.url = url;
    this.win = window.open(this.connected ? url : HOLDING_PAGE, 'kysync-player', `popup,width=${w},height=${h},left=${left},top=60`);
    this.win?.focus();
    return !!this.win;
  }

  /** Load the song, now that it's being listened to: none of it can play unheard. */
  load() {
    if (!this.win || this.win.closed) return false;
    this.win.location.replace(this.url);
    return true;
  }

  /** Stop whatever the window is playing, but keep it (and the sharing) for the next song. */
  park() {
    try { if (this.win && !this.win.closed) this.win.location.replace('about:blank'); } catch { /* not ours any more */ }
  }

  /** Ask to share the player window's tab (needs a click). */
  async connect() {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('This needs desktop Chrome or Edge.');
    const ctx = this.engine.ensure();
    const options = {
      video: { displaySurface: 'browser', frameRate: 1 }, // required by the picker, never used
      audio: {
        suppressLocalAudioPlayback: true, // mute the player window, or you'd hear the song twice
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: 'exclude',
      selfBrowserSurface: 'exclude',
    };
    if (window.CaptureController?.prototype.setFocusBehavior) {
      options.controller = new CaptureController();
      options.controller.setFocusBehavior('focus-captured-surface'); // next step is pressing play there
    }
    const stream = await navigator.mediaDevices.getDisplayMedia(options);
    try {
      const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
      const audio = stream.getAudioTracks()[0];
      if (surface && surface !== 'browser') throw new Error('That was a window or screen. Pick the song from the Chrome Tab list.');
      if (!audio) throw new Error('No sound was shared. Turn on "Share with tab audio" and try again.');
      if (!this.node) {
        await ctx.audioWorklet.addModule(workletUrl);
        this.node = new AudioWorkletNode(ctx, 'live-tap', { outputChannelCount: [2] });
        this.node.connect(this.engine.master);
        this.node.port.onmessage = ({ data }) => this.onMessage?.(data);
      }
      this.disconnect();
      this.source = ctx.createMediaStreamSource(new MediaStream([audio]));
      this.source.connect(this.node);
      this.stream = stream;
      audio.addEventListener('ended', () => {
        if (this.stream !== stream) return;
        this.disconnect();
        this.onDisconnect?.();
      });
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      throw err;
    }
  }

  disconnect() {
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source = null;
    this.stream = null;
  }

  // ---- used by AudioEngine: play the recording so song time 0 lands on context time `at` ----
  playFrom(at) {
    this.node.port.postMessage({ cmd: 'play', frame: Math.round(at * this.engine.ctx.sampleRate) });
  }

  silence() {
    this.node.port.postMessage({ cmd: 'silence' });
  }
}

// ---------- one song ----------

const noNotes = () => Object.fromEntries(DIFFICULTY_ORDER.map((d) => [d, []]));

/** A song being recorded and charted while it plays. `song` is what the game plays. */
export class LiveSong {
  constructor(player, link) {
    this.player = player;
    this.service = link.service;
    this.ended = false;       // true once every note is known
    this.seconds = 0;         // recorded so far
    this.charted = 0;         // song time up to which every note is known
    this.lookedUp = null;     // song length from the service (src/links.js), if it's known
    this.typed = null;        // song length you typed in, which counts for more
    this.lastLength = null;   // song length the last time it was played to the end
    this.cut = false;         // sharing stopped partway, so this isn't the whole song
    this.started = false;
    this.lastSound = 0;
    this.stopping = false;
    this.onProgress = () => {};
    this.onNotes = () => {};  // (new chart part)
    this.onError = () => {};
    this.song = {
      id: `live-${link.id}`,
      live: this,
      chart: {
        title: `${link.service} song`, artist: link.service, bpm: 120, offset: 0,
        difficulties: noNotes(), beats: [], barPhase: 0,
        parts: Object.fromEntries(Object.keys(INSTRUMENTS).filter((i) => i !== 'full').map((i) => [i, noNotes()])),
      },
    };
  }

  get ready() {
    return this.song.chart.beats.length > 0;
  }

  get duration() {
    return this.ended ? this.length : Infinity;
  }

  /** Song length to show, or null. A guess until the song ends: an ad, say, makes it longer. */
  get total() {
    if (this.ended) return this.length;
    const guess = this.songLength ?? this.lastLength;
    return guess && Math.max(guess, this.seconds);
  }

  /** How long the song is: what you typed, else what its service says, else null. */
  get songLength() {
    return this.typed ?? this.lookedUp;
  }

  /** Recording time the song should end, or null. */
  get _ends() {
    const length = this.songLength;
    return length == null ? null : this.replay.begins(length) + length;
  }

  get _slack() {
    return this.typed ? TYPED_SLACK : SLACK;
  }

  /** Recording stops here whatever is playing: it isn't this song any more. */
  get _stopAt() {
    return this._ends == null ? Infinity : this._ends + this._slack;
  }

  /** Song time up to which every note is known. */
  get known() {
    return this.ended ? this.length : this.charted;
  }

  /** Start listening for the song. `needQuiet`: something else may still be playing in the tab. */
  record(needQuiet) {
    const rate = this.player.engine.ctx.sampleRate;
    this.worker?.terminate(); // connecting again before the song started
    this.worker = this.player.takeWorker();
    this.worker.onmessage = ({ data }) => this._onChart(data);
    this.worker.onerror = (e) => this.onError(new Error(e.message || 'the charting worker could not start'));
    this.worker.postMessage({ rate });
    this.replay = new ReplayWatch(rate);
    this.player.onMessage = (data) => {
      if (data.type === 'started') { this.started = true; this.onProgress(); }
      else this._onAudio(data.samples, rate);
    };
    this.player.node.port.postMessage({ cmd: 'record', needQuiet });
  }

  _onAudio(samples, rate) {
    if (this.stopping) return;
    this.seconds += samples.length / rate;
    if (samples.some((x) => Math.abs(x) > SOUND)) this.lastSound = this.seconds;
    const restart = this.replay.push(samples, this.songLength); // before the samples are handed over
    this.worker.postMessage({ samples }, [samples.buffer]);
    this.onProgress();
    const quiet = this.seconds - this.lastSound;
    if (restart != null) this.finish(false, restart);
    else if (this.seconds >= this._stopAt || songOver(quiet, this.seconds, this._ends) || this.seconds > MAX_LENGTH) this.finish();
  }

  /**
   * No more song: stop listening and chart what's left. `cut`: it stopped before the song did.
   * `restart`: where it started over, if it did; nothing from there on is played.
   */
  finish(cut = false, restart = this.replay?.atEnd(this.songLength)) {
    if (this.stopping || !this.worker) return;
    this.stopping = true;
    this.cut = cut || this.seconds > MAX_LENGTH;
    const heard = Math.min(this.seconds, this.lastSound + 0.5, (restart ?? Infinity) + 0.2);
    this.length = Math.min(heard, this._stopAt);
    // stopped by the clock, what's past the song gets no notes
    this.noteEnd = this.length < heard ? this.length - this._slack : this.length;
    this.player.node.port.postMessage({ cmd: 'stop', end: Math.round(this.length * this.player.engine.ctx.sampleRate) });
    this.player.park();
    this._trim();
    this.worker.postMessage({ finish: this.length });
  }

  _onChart({ type, chart, message }) {
    if (type === 'error') return this.onError(new Error(message));
    if (chart) {
      const c = this.song.chart;
      if (!c.beats.length) c.barPhase = chart.barPhase;
      c.bpm = chart.bpm;
      this.charted = chart.done;
      c.beats.push(...chart.beats);
      for (const i in INSTRUMENTS) for (const d of DIFFICULTY_ORDER) chartFor(c, i)[d].push(...chartFor(chart, i)[d]);
      this.onNotes(chart);
      if (this.stopping) this._trim();
    }
    if (type === 'finished') {
      this.ended = true;
      this.worker.terminate();
      this.onProgress();
    }
  }

  /** Drop notes charted past the end. */
  _trim() {
    for (const i in INSTRUMENTS) {
      for (const d of DIFFICULTY_ORDER) {
        const notes = chartFor(this.song.chart, i)[d];
        while (notes.at(-1)?.time >= this.noteEnd) notes.pop();
      }
    }
  }

  /** Forget the song and its audio. */
  close() {
    this.worker?.terminate();
    this.worker = null;
    this.player.onMessage = null;
    this.player.node?.port.postMessage({ cmd: 'clear' });
    if (!this.stopping) this.player.park();
    this.stopping = true;
  }
}
