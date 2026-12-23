// The end screen: your grade and the run's numbers. Each grade has its own look (src/results.css),
// picked by data-grade, with its own word, seal and things drifting past.

import { gradeOf, badgeOf, statsOf } from './grading.js';
import { clock } from './timeline.js';

// seal: the Japanese school marks 秀 優 良 可, with 極 (the utmost) above them and 励 (keep at it) below
const LOOKS = {
  SS: { seal: '極', word: 'Flawless', bits: 46 },
  S: { seal: '秀', word: 'Superb', bits: 34 },
  A: { seal: '優', word: 'Excellent', bits: 26 },
  B: { seal: '良', word: 'Well played', bits: 24 },
  C: { seal: '可', word: 'Getting there', bits: 18 },
  D: { seal: '励', word: 'Keep at it', bits: 70 },
};

const $ = (sel) => document.querySelector(sel);
const signed = (ms) => `${ms >= 0.5 ? '+' : ''}${Math.round(ms) || 0} ms`;

/** Petals, leaves, rain…: src/results.css draws them; here they only get places and speeds. */
function scatter(el, count) {
  el.replaceChildren(...Array.from({ length: count }, () => {
    const bit = document.createElement('i');
    // --a, --b, --c: 0..1, for the stylesheet to turn into position, timing and size
    for (const name of ['--a', '--b', '--c']) bit.style.setProperty(name, Math.random().toFixed(3));
    return bit;
  }));
}

/** length: the song's, in seconds, or null if it was still recording. cut: it stopped early. */
export function showResults({ judge, title, score, prevBest, length, cut }) {
  const grade = gradeOf(judge);
  const badge = badgeOf(judge);
  const look = LOOKS[grade]; // none if you stopped before the first note
  const stats = statsOf(judge);

  $('#results').dataset.grade = grade;
  $('#r-seal').textContent = look?.seal ?? '';
  $('#r-grade').textContent = grade;
  $('#r-word').textContent = look?.word ?? 'No notes played';
  scatter($('#r-fx'), look?.bits ?? 0);

  $('#r-badge').textContent = badge;
  $('#r-badge').classList.toggle('hidden', !badge);
  $('#r-title').textContent = title;
  $('#r-score').textContent = score.toLocaleString();
  $('#r-best').textContent = score > prevBest
    ? (prevBest ? `New best! +${(score - prevBest).toLocaleString()}` : 'New best!')
    : `Best ${prevBest.toLocaleString()}`;

  for (const k of ['perfect', 'great', 'good', 'miss']) {
    $(`#r-${k}`).textContent = judge.counts[k];
    $(`#r-bar .${k}`).style.flexGrow = judge.counts[k];
  }

  $('#r-acc').textContent = `${(judge.accuracy * 100).toFixed(1)}%`;
  $('#r-combo').textContent = judge.maxCombo;
  $('#r-hit').textContent = `${stats.hit} / ${stats.notes}`;
  $('#r-held').textContent = stats.held == null ? '—' : `${Math.round(stats.held * 100)}%`;
  $('#r-early-late').textContent = `${stats.early} / ${stats.late}`;
  $('#r-mean').textContent = signed(stats.meanMs);
  $('#r-spread').textContent = stats.spreadMs == null ? '—' : `±${Math.round(stats.spreadMs)} ms`;
  $('#r-length').textContent = length == null ? '—' : clock(length);

  const mean = stats.meanMs;
  const { spoils } = judge;
  $('#r-timing').textContent = [
    cut ? 'The recording stopped early, so this isn’t the whole song.' : '',
    spoils ? `${spoils} ${spoils === 1 ? 'miss' : 'misses'} came from wrong or extra key presses.` : '',
    !stats.hit ? '' : Math.abs(mean) < 12 ? 'Your timing is centered.'
      : `You hit ${Math.abs(mean).toFixed(0)} ms ${mean > 0 ? 'late' : 'early'} on average. Try calibrating, or nudge the offset by that much.`,
  ].filter(Boolean).join(' ');

  $('#results').scrollTop = 0;
}
