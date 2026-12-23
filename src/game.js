// Game: state machine, input, and menu/results UI wiring.
// States: menu → link → playing ⇄ paused → countdown → playing → results, plus calibrate and theme.
// Songs come from a pasted link (src/linkPlay.js) and are charted while they play, so a
// song's notes and length keep growing during the game.

import {
  LANE_COUNT, LANE_KEYS, DIFFICULTY_ORDER, INSTRUMENTS, LEAD_IN, RESUME_COUNTDOWN, chartFor, lanesFor,
} from './constants.js';
import { AudioEngine } from './audio.js';
import { Judge } from './judge.js';
import { Renderer } from './renderer.js';
import { Calibration } from './calibration.js';
import { gradeOf, badgeOf } from './grading.js';
import { chartLevel } from './rating.js';
import { recall, remember } from './memory.js';

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`kysync.${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`kysync.${key}`, JSON.stringify(value)); } catch { /* private mode */ }
  },
};

const $ = (sel) => document.querySelector(sel);
const show = (el, on) => el.classList.toggle('hidden', !on);

/** Endless fake notes for the theme screen (a lane run with a hold, a lift and a missed note), so colors can be judged on moving notes. */
function previewJudge(t, look) {
  const step = 0.3, notes = [];
  const k0 = Math.floor((t - 1.2) / step), k1 = Math.ceil((t + look + 0.5) / step);
  const lanes = [0, 1, 2, 3, 4, 3, 2, 1];
  for (let k = k0; k <= k1; k++) {
    const time = k * step;
    const hold = ((k % 16) + 16) % 16 === 0;
    const lane = lanes[((k % 8) + 8) % 8], duration = hold ? step * 3 : 0, end = time + duration;
    const result = !hold && k % 9 === 4 ? 'miss' : time < t ? 'perfect' : null;
    const holdState = !hold || time > t ? null : end > t ? 'held' : 'done';
    notes.push({ time, lane, duration, endsInLift: hold, result, holdState });
    if (hold) notes.push({ time: end, lane, duration: 0, lift: true, result: end < t ? 'perfect' : null });
  }
  return {
    notes, activeHolds: new Set(notes.filter((n) => n.holdState === 'held')), events: [],
    score: 123456, accuracy: 0.974, combo: 42, multiplier: 4,
    counts: { perfect: 312, great: 41, good: 6, miss: 3 },
  };
}

export class Game {
  constructor(canvas) {
    this.engine = new AudioEngine();
    this.renderer = new Renderer(canvas);
    this.settings = {
      difficulty: store.get('difficulty', 'medium'),
      instrument: store.get('instrument', 'full'),
      speed: store.get('speed', 1.5),
      offsetMs: store.get('offsetMs', 0),
      volume: store.get('volume', 80),
      // milestone light flashes; off by default for people who asked their OS for less motion
      flashes: store.get('flashes', !matchMedia?.('(prefers-reduced-motion: reduce)').matches),
    };
    this.engine.setVolume(this.settings.volume / 100);
    this.state = 'menu';
    this.keysDown = new Array(LANE_COUNT).fill(false);
    this.hasModel = false;               // single instruments need the trained model
    this.instrument = 'full';            // what this song is played on
    this.judge = null;
    this.song = null;
    this.resumeAt = 0;                   // song time where the resume countdown hands back control
    this.duration = 0;
    this.calibration = null;

    this._bindInput();
    this._bindMenu();
    this._renderSettings();
    requestAnimationFrame((ts) => this._loop(ts));
  }

  get offsetSec() {
    return this.settings.offsetMs / 1000;
  }

  get lookahead() {
    return 1.6 / this.settings.speed;
  }

  /** "Vocals · hard", or just the difficulty when there's no choice of instrument. */
  get chartName() {
    const { difficulty } = this.settings;
    return this.hasModel ? `${INSTRUMENTS[this.instrument]} · ${difficulty}` : difficulty;
  }

  /** Whether there's a trained model (src/live.worker.js finds out while the menu shows). */
  setModel(ready) {
    this.hasModel = ready;
    this._renderSettings();
  }

  // ---------- flow ----------

  /** Start a song from its first note. */
  start(song) {
    this.song = song;
    this.instrument = this.hasModel && this.settings.instrument in INSTRUMENTS ? this.settings.instrument : 'full';
    this.judge = new Judge(chartFor(song.chart, this.instrument)[this.settings.difficulty]);
    this.duration = song.live.duration;
    this.lastTime = store.get('songs', {})[song.id] ?? null; // its length and notes, if you finished it before
    song.live.lastLength = this.lastTime?.length ?? null;
    this.keysDown.fill(false);
    this.engine.play(song.live.player, LEAD_IN);
    this._setState('playing');
  }

  restart() {
    if (this.song) this.start(this.song);
  }

  /** Setting up a song from a link (src/linkPlay.js runs this screen). */
  openLink() {
    this._leaveSong();
    this._setState('link');
  }

  /** More notes, charted while the song plays. */
  addNotes(song, part) {
    if (this.song === song) this.judge?.add(chartFor(part, this.instrument)[this.settings.difficulty]);
  }

  _leaveSong() {
    if (!this.song) return;
    this.song.onLeave();
    this.song = null;
  }

  pause() {
    if (this.state === 'countdown') {
      // Paused again mid-count: stay frozen at the spot the count was heading for.
      this.engine.pause(this.resumeAt);
      this._setState('paused');
      return;
    }
    if (this.state !== 'playing') return;
    this._releaseAll();
    this.engine.pause();
    this._setState('paused');
  }

  /**
   * Unpause with a 3-2-1: the song rewinds RESUME_COUNTDOWN seconds and plays back up to
   * where you paused, so you can catch the beat before your notes count again.
   */
  resume() {
    if (this.state !== 'paused') return;
    this.resumeAt = this.engine.now();
    this.engine.resumeFrom(this.resumeAt - RESUME_COUNTDOWN);
    this._setState('countdown');
  }

  /** Theme screen: the game keeps drawing behind it with preview notes. */
  openThemes() {
    if (this.state !== 'menu') return;
    this._setState('theme');
    this._sidePanel(true);
  }

  closeThemes() {
    if (this.state !== 'theme') return;
    this._setState('menu');
    this._sidePanel(false);
  }

  _sidePanel(on) {
    this.renderer.sidePanel = on;
    this.renderer.resize();
  }

  quitToMenu() {
    this.engine.stop();
    this.calibration?.cancel();
    this.judge = null;
    this._leaveSong();
    this._setState('menu');
  }

  _finish() {
    this.engine.stop();
    const j = this.judge;
    const { chart, id, live } = this.song;
    if (live.ended && !live.cut) store.set('songs', remember(store.get('songs', {}), this.song, live.length));
    const { difficulty } = this.settings;
    const { instrument } = this;
    const key = `best.highway.${id}.${instrument === 'full' ? '' : `${instrument}.`}${difficulty}`;
    const prevBest = store.get(key, 0);
    const score = Math.floor(j.score);
    if (score > prevBest) store.set(key, score);

    const grade = gradeOf(j);
    const badge = badgeOf(j);
    const level = chartLevel(chartFor(chart, instrument)[difficulty], chart);
    $('#r-grade').textContent = grade;
    $('#r-grade').dataset.grade = grade;
    $('#r-badge').textContent = badge;
    show($('#r-badge'), !!badge);
    $('#r-title').textContent = `${chart.title} · ${this.chartName} · Lv ${level.stars}`;
    $('#r-score').textContent = score.toLocaleString();
    $('#r-best').textContent = score > prevBest ? 'New best!' : `Best ${prevBest.toLocaleString()}`;
    $('#r-acc').textContent = `${(j.accuracy * 100).toFixed(1)}%`;
    $('#r-combo').textContent = j.maxCombo;
    for (const k of ['perfect', 'great', 'good', 'miss']) $(`#r-${k}`).textContent = j.counts[k];

    const mean = j.meanDeltaMs;
    $('#r-timing').textContent = Math.abs(mean) < 12
      ? `Timing is centered (avg ${mean >= 0 ? '+' : ''}${mean.toFixed(0)} ms).`
      : `You hit ${Math.abs(mean).toFixed(0)} ms ${mean > 0 ? 'late' : 'early'} on average. Try calibrating, or nudge the offset by that much.`;

    this._setState('results');
  }

  // ---------- calibration ----------

  startCalibration() {
    this.engine.ensure();
    this._setState('calibrate');
    $('#c-result').textContent = '';
    this.calibration = new Calibration(this.engine, {
      onUpdate: (s) => {
        $('#c-taps').textContent = `${s.taps} / ${s.needed} taps`;
        $('#c-live').textContent = s.offsetMs == null ? '—' : `${s.offsetMs > 0 ? '+' : ''}${s.offsetMs} ms`;
      },
      onDone: (offsetMs) => {
        if (offsetMs == null) {
          $('#c-result').textContent = 'Not enough taps. Try again.';
        } else {
          this.settings.offsetMs = offsetMs;
          store.set('offsetMs', offsetMs);
          this._renderSettings();
          $('#c-result').textContent = `Saved offset: ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`;
        }
        $('#c-start').textContent = 'Run again';
      },
    });
    $('#c-start').textContent = 'Start';
    $('#c-taps').textContent = '';
    $('#c-live').textContent = '—';
  }

  // ---------- loop ----------

  _loop() {
    requestAnimationFrame((ts) => this._loop(ts));
    const inGame = this.state === 'playing' || this.state === 'paused' || this.state === 'countdown';
    const preview = this.state === 'theme';
    let t;
    let countdown = null;

    if (inGame) {
      t = this.engine.now();
      if (this.state === 'countdown') {
        countdown = this.resumeAt - t;
        if (countdown <= 0) { this._setState('playing'); countdown = null; }
      }
      if (this.state === 'playing') {
        this.judge.update(t - this.offsetSec);
        const { live } = this.song;
        this.duration = live.duration; // unknown until the song ends
        const done = live.ended && this.judge.isFinished() && t > this.judge.lastNoteEnd + 1.5;
        if (done || t > this.duration + 0.25) this._finish();
      }
    } else {
      t = performance.now() / 1000; // idle background scroll
    }

    const r = this.renderer;
    const chart = inGame ? this.song.chart : null;
    // Each frame starts from a clean canvas state, so one bad frame can't leave a clip
    // or transform behind for the next (that's what shrank the highway before).
    r.g.save();
    try {
      r.draw({
        t,
        countdown,
        judge: inGame ? this.judge : preview ? previewJudge(t, this.lookahead) : null,
        lookahead: inGame || preview ? this.lookahead : 1.4,
        keysDown: this.keysDown,
        lanes: preview ? LANE_COUNT : lanesFor(this.settings.difficulty), // the theme screen shows every lane color
        bpm: chart ? chart.bpm : 90,
        offset: 0,
        beats: chart ? chart.beats : null,
        barPhase: chart ? chart.barPhase : 0,
        timeline: inGame ? this._timeline() : null,
        title: chart?.title,
        difficulty: chart ? this.chartName : '',
      });
    } catch (err) {
      if (!this._drawErrorLogged) { console.error('Draw error:', err); this._drawErrorLogged = true; }
    } finally {
      r.g.restore();
    }

    if (this.state === 'calibrate' && this.calibration) {
      $('#c-pulse').style.transform = `scale(${1 + this.calibration.pulse() * 0.35})`;
      $('#c-pulse').style.opacity = 0.35 + this.calibration.pulse() * 0.65;
    }
  }

  _timeline() {
    const { live } = this.song;
    const remembered = live.ended ? null : recall(this.lastTime, this.instrument, this.settings.difficulty, live.lookedUp);
    return { total: live.total, known: live.known, remembered };
  }

  // ---------- input ----------

  _releaseAll() {
    for (let l = 0; l < LANE_COUNT; l++) {
      if (this.keysDown[l] && this.judge) this.judge.drop(l, this.engine.now() - this.offsetSec);
      this.keysDown[l] = false;
    }
  }

  _bindInput() {
    addEventListener('keydown', (e) => {
      const lane = LANE_KEYS.indexOf(e.code);
      if (lane !== -1 && this.state !== 'menu') e.preventDefault();
      if (e.repeat) return;

      if (lane !== -1) {
        this.keysDown[lane] = true;
        if (this.state === 'playing') {
          this.judge.press(lane, this.engine.timeAt(e.timeStamp) - this.offsetSec);
        }
      }

      switch (this.state) {
        case 'playing':
        case 'countdown':
          if (e.code === 'Escape') this.pause();
          else if (e.code === 'KeyR') this.restart();
          break;
        case 'paused':
          if (e.code === 'Escape') this.resume();
          else if (e.code === 'KeyR') this.restart();
          break;
        case 'results':
          if (e.code === 'KeyR' || e.code === 'Enter') this.restart();
          else if (e.code === 'Escape') this.quitToMenu();
          break;
        case 'calibrate':
          if (e.code === 'Escape') this.quitToMenu();
          else if (e.code === 'Space' || lane !== -1) {
            e.preventDefault();
            this.calibration?.tap(e.timeStamp);
          }
          break;
        case 'theme':
          if (e.code === 'Escape') this.closeThemes();
          break;
      }
    });

    addEventListener('keyup', (e) => {
      const lane = LANE_KEYS.indexOf(e.code);
      if (lane === -1) return;
      this.keysDown[lane] = false;
      if (this.state === 'playing') this.judge.release(lane, this.engine.timeAt(e.timeStamp) - this.offsetSec);
    });

    // Losing focus while holding a key would leave a hold stuck forever.
    addEventListener('blur', () => {
      if (this.state === 'playing' || this.state === 'countdown') this.pause();
      else this.keysDown.fill(false);
    });
  }

  // ---------- menu UI ----------

  _setState(state) {
    this.state = state;
    show($('#menu'), state === 'menu');
    show($('#pause'), state === 'paused');
    show($('#results'), state === 'results');
    show($('#calib'), state === 'calibrate');
    show($('#theme'), state === 'theme');
    show($('#link'), state === 'link');
  }

  _bindMenu() {
    $('#calibrate').addEventListener('click', () => this.startCalibration());
    $('#c-start').addEventListener('click', (e) => { e.currentTarget.blur(); this.calibration?.start(); });
    $('#c-back').addEventListener('click', () => this.quitToMenu());
    $('#p-resume').addEventListener('click', () => this.resume());
    $('#p-restart').addEventListener('click', () => this.restart());
    $('#p-finish').addEventListener('click', () => this._finish());
    $('#p-quit').addEventListener('click', () => this.quitToMenu());
    $('#r-retry').addEventListener('click', () => this.restart());
    $('#r-menu').addEventListener('click', () => this.quitToMenu());

    $('#speed').addEventListener('input', (e) => {
      this.settings.speed = Number(e.target.value);
      store.set('speed', this.settings.speed);
      this._renderSettings();
    });

    // Volume: same setting on the menu and the pause screen, applied live
    for (const el of document.querySelectorAll('.volume-slider')) {
      el.addEventListener('input', (e) => {
        this.settings.volume = Number(e.target.value);
        store.set('volume', this.settings.volume);
        this.engine.setVolume(this.settings.volume / 100);
        this._renderSettings();
      });
    }

    for (const b of document.querySelectorAll('#flash-toggle button')) {
      b.addEventListener('click', () => {
        this.settings.flashes = b.dataset.flash === 'on';
        store.set('flashes', this.settings.flashes);
        this._renderSettings();
      });
    }

    for (const [id, delta] of [['#offset-down', -5], ['#offset-up', 5]]) {
      $(id).addEventListener('click', () => {
        this.settings.offsetMs += delta;
        store.set('offsetMs', this.settings.offsetMs);
        this._renderSettings();
      });
    }

    const diffs = $('#diffs');
    for (const d of DIFFICULTY_ORDER) {
      const b = document.createElement('button');
      const notes = document.createElement('small');
      notes.textContent = `${lanesFor(d)} notes`;
      b.append(d, notes);
      b.dataset.diff = d;
      b.addEventListener('click', () => {
        this.settings.difficulty = d;
        store.set('difficulty', d);
        this._renderSettings();
      });
      diffs.appendChild(b);
    }

    for (const [id, label] of Object.entries(INSTRUMENTS)) {
      const b = document.createElement('button');
      b.textContent = label;
      b.dataset.instrument = id;
      b.addEventListener('click', () => {
        this.settings.instrument = id;
        store.set('instrument', id);
        this._renderSettings();
      });
      $('#instruments').appendChild(b);
    }
  }

  _renderSettings() {
    const s = this.settings;
    $('#speed').value = s.speed;
    $('#speed-label').textContent = `${s.speed.toFixed(2)}×`;
    $('#offset-label').textContent = `${s.offsetMs > 0 ? '+' : ''}${s.offsetMs} ms`;
    for (const el of document.querySelectorAll('.volume-slider')) el.value = s.volume;
    for (const el of document.querySelectorAll('.volume-label')) el.textContent = `${s.volume}%`;
    for (const b of document.querySelectorAll('#flash-toggle button')) {
      b.classList.toggle('active', (b.dataset.flash === 'on') === s.flashes);
    }
    this.renderer.flashes.enabled = s.flashes;
    for (const b of document.querySelectorAll('#diffs button')) {
      b.classList.toggle('active', b.dataset.diff === s.difficulty);
    }
    show($('#key-l'), lanesFor(s.difficulty) === LANE_COUNT);
    show($('#instrument-choice'), this.hasModel);
    for (const b of document.querySelectorAll('#instruments button')) {
      b.classList.toggle('active', b.dataset.instrument === s.instrument);
    }
  }
}
