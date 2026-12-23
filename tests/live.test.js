import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveCharter, pickTempo } from '../src/liveChart.js';
import { parseLink } from '../src/links.js';
import { DIFFS } from '../src/analysis.js';
import { Judge } from '../src/judge.js';

const RATE = 44100;

/** Kick / snare on the beat, hats on the 8ths. `skip` starts partway into the song. */
function drumLoop(bpm, seconds, skip = 0) {
  const beat = 60 / bpm, x = new Float32Array(RATE * seconds);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let k = 0; k * beat / 2 < seconds + skip; k++) {
    const at = Math.round((k * beat / 2 - skip) * RATE);
    for (let i = 0; i < RATE * 0.15; i++) {
      if (at + i < 0 || at + i >= x.length) continue;
      const t = i / RATE;
      x[at + i] = k % 2 ? noise() * Math.exp(-t * 80) * 0.2
        : k % 4 ? noise() * Math.exp(-t * 25) * 0.6
          : Math.sin(2 * Math.PI * (55 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 18) * 0.9;
    }
  }
  return x;
}

function run(audio) {
  const c = new LiveCharter(RATE), steps = [];
  for (let i = 0; i + 2048 <= audio.length; i += 2048) {
    const s = c.push(audio.slice(i, i + 2048));
    if (s) steps.push({ at: (i + 2048) / RATE, ...s });
  }
  const last = c.finish();
  if (last) steps.push({ at: audio.length / RATE, ...last });
  return steps;
}

test('live charting keeps one tempo and lands beats on the hits', () => {
  for (const [bpm, skip] of [[123, 0], [123, 1.7], [123, 5.1], [82, 1.1], [98, 2.3], [140, 0.6], [174, 3.2]]) {
    const steps = run(drumLoop(bpm, 30, skip));
    // half or double time is fine (it's still on the beat), but it has to stay the same
    const read = [0.5, 1, 2].map((k) => k * bpm).find((b) => Math.abs(b - steps[0].bpm) < 2);
    for (const s of steps) assert.ok(Math.abs(s.bpm - read) < 2, `${bpm} BPM from ${skip} s: read ${s.bpm.toFixed(1)} at ${s.at.toFixed(0)} s`);
    const beat = 60 / read;
    const beats = steps.flatMap((s) => s.beats);
    assert.ok(beats.length > 0.9 * (30 / beat));
    for (const b of beats) {
      const off = (((b + skip) % beat) + beat) % beat;
      assert.ok(Math.min(off, beat - off) < 0.03, `beat at ${b} is off the grid`);
    }
  }
});

test('live notes arrive in order, well before they are heard, with playable gaps across steps', () => {
  const steps = run(drumLoop(123, 40));
  assert.ok(steps[0].at < 11);
  for (const d of Object.keys(DIFFS)) {
    let prev = -Infinity;
    for (const s of steps) {
      const notes = s.difficulties[d];
      for (const n of notes) assert.ok(n.time <= s.at);
      if (!notes.length) continue;
      const gap = notes[0].time - prev;
      assert.ok(gap > DIFFS[d].gap * (60 / 123) * 0.85, `${d}: ${gap.toFixed(3)} s between steps`);
      prev = Math.max(...notes.map((n) => n.time + n.duration));
    }
    assert.ok(prev > 35, `${d} stops at ${prev}`);
  }
});

test('the tempo vote ignores a stray reading and ties keep the current tempo', () => {
  assert.ok(Math.abs(pickTempo([123, 82, 123.2, 122.9]) - 123) < 1);
  assert.equal(pickTempo([82, 123], 123), 123);
});

test('the judge accepts notes added while playing', () => {
  const j = new Judge([{ time: 1, lane: 0 }]);
  j.press(0, 1);
  assert.ok(j.isFinished());
  j.add([{ time: 2, lane: 0, duration: 1 }, { time: 2, lane: 3 }]);
  assert.ok(!j.isFinished());
  assert.equal(j.lastNoteEnd, 3);
  assert.ok(j.press(0, 2));
  j.update(3.5);
  assert.equal(j.counts.miss, 1);
  assert.equal(new Set(j.notes.map((n) => n.id)).size, 3);
});

test('links: Spotify, YouTube, Apple Music, share tracking, missing https', () => {
  const spotify = { url: 'https://open.spotify.com/track/abc123', service: 'Spotify', id: 'abc123' };
  assert.deepEqual(parseLink('https://open.spotify.com/track/abc123?si=xyz'), spotify);
  assert.deepEqual(parseLink(' spotify:track:abc123 '), spotify);
  assert.deepEqual(parseLink('open.spotify.com/track/abc123'), spotify);
  assert.equal(parseLink('https://youtu.be/aqz-KE-bpKQ?t=3').id, 'aqz-KE-bpKQ');
  assert.equal(parseLink('https://music.youtube.com/watch?v=aqz-KE-bpKQ&list=x').id, 'aqz-KE-bpKQ');
  assert.equal(parseLink('https://music.apple.com/us/album/some-song/155?i=156').id, '156');
  for (const bad of ['', 'some song', 'javascript:alert(1)', 'file:///c:/x.mp3']) assert.equal(parseLink(bad), null);
});
