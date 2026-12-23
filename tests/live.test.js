import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LATE, LiveCharter, pickTempo } from '../src/liveChart.js';
import { parseLink } from '../src/links.js';
import { DIFFS } from '../src/analysis.js';
import { Judge } from '../src/judge.js';
import { DIFFICULTY_ORDER, INSTRUMENTS, chartFor, lanesFor } from '../src/constants.js';
import { BEAT, answer, chartLive, joined } from './fakeModel.js';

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

/** Long notes, a new one every other beat, over quiet ticks on every beat. */
function ringing(bpm, seconds) {
  const x = new Float32Array(seconds * RATE), beat = 60 / bpm, tones = [220, 277, 330, 247];
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE, long = Math.floor(t / (2 * beat)), since = t - long * 2 * beat;
    x[i] = 0.4 * Math.min(1, since * 200) * Math.exp(-since * 0.3) * Math.sin(2 * Math.PI * tones[long % 4] * t)
      + 0.15 * Math.exp(-(t % beat) * 80) * Math.sin(2 * Math.PI * 3000 * t);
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

test('live notes and beats land on the hits, not after them', () => {
  for (const bpm of [98, 123, 140]) {
    const steps = run(drumLoop(bpm, 30)), eighth = 30 / bpm;
    for (const [what, times] of [['beats', steps.flatMap((s) => s.beats)], ['notes', steps.flatMap((s) => s.difficulties.expert.map((n) => n.time))]]) {
      const off = times.map((t) => t - Math.round(t / eighth) * eighth).sort((a, b) => a - b)[times.length >> 1];
      assert.ok(Math.abs(off) < 0.006, `${bpm} BPM: ${what} are ${(off * 1000).toFixed(1)} ms off`);
    }
  }
});

test('no hold runs past the end of the song', () => {
  let holds = 0;
  for (const cut of [20.3, 20.7, 21.1, 21.5]) { // the song stops while a note rings
    const audio = ringing(120, 24).slice(0, Math.round(cut * RATE));
    for (const s of run(audio)) for (const [d, notes] of Object.entries(s.difficulties)) for (const n of notes) {
      if (n.duration) holds++;
      assert.ok(n.time + n.duration <= audio.length / RATE + 0.001, `${d}: a hold ends at ${n.time + n.duration}, the song at ${cut}`);
    }
  }
  assert.ok(holds > 0);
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

// A song for the model: the singer comes and goes, the lead plays 8ths, bass holds, drums play 16ths.
// Sureness goes up and down, so the levels have something to choose from.
const SONG = { vocals: [], lead: [], bass: [], drums: [] };
for (let beat = 0; beat < 100; beat++) {
  const p = (k) => 0.6 + ((beat * k) % 7) / 20;
  if (beat % 32 >= 16) SONG.vocals.push({ beat, sub: beat % 2 ? 6 : 0, p: p(3), lanes: [beat % 5], hold: beat % 8 === 7 ? 2 : 0 });
  if (beat >= 8) for (const sub of [0, 6]) SONG.lead.push({ beat, sub, p: p(2) - sub / 100, lanes: sub ? [beat % 4] : [1, 3] });
  if (beat % 4 === 0) SONG.bass.push({ beat, sub: 0, p: p(5), lanes: [beat % 3], hold: beat % 12 ? 0 : 7 });
  for (const sub of [0, 3, 6, 9]) SONG.drums.push({ beat, sub, p: p(4) - sub / 100, lanes: [sub / 3] });
}

test('with a model, no note is lost, doubled or moved where two steps meet', () => {
  // the lead holds a note for 3.5 s from just before a step ends, so it waits for two more
  const long = SONG.drums.filter((n) => n.sub === 0 && n.beat % 16 > 7).map((n) => ({ ...n, hold: n.beat % 16 === 15 ? 7 : 0 }));
  const song = { ...SONG, lead: long };
  const steps = chartLive(song, 50);
  for (const name in song) {
    const got = joined(steps, name, 'expert').map((n) => [n.time, n.lane, n.duration]);
    const wanted = song[name].flatMap((n) => n.lanes.map((lane) => [(n.beat + n.sub / 12) * BEAT, lane, (n.hold ?? 0) * BEAT]));
    assert.equal(got.length, wanted.length, name);
    wanted.forEach(([time, lane, hold], i) => {
      assert.ok(Math.abs(got[i][0] - time) < 0.06 && got[i][1] === lane, `${name}: ${got[i]} for ${time}, ${lane}`);
      // a hold that reaches past a step still gets its full length
      if (time + hold < 49) assert.ok(Math.abs(got[i][2] - hold) < 0.05, `${name}: hold of ${got[i][2]} s for ${hold}`);
    });
  }
});

/** Every chart of every choice: in order, with playable gaps and free fingers, and in time to be seen. */
function assertPlayable(steps, names = Object.keys(INSTRUMENTS)) {
  for (const name of names) {
    for (const d of DIFFICULTY_ORDER) {
      const lanes = new Array(5).fill(-Infinity);
      let last = -Infinity, end = -Infinity, count = 0;
      for (const [i, s] of steps.entries()) {
        for (const n of chartFor(s, name)[d]) {
          // the game starts 14 s behind, and shows notes up to 1.6 s ahead
          if (i) assert.ok(s.at - n.time < 9, `${name} ${d}: ${n.time} came at ${s.at}`);
          assert.ok(n.lane < lanesFor(d), `${name} ${d}: lane ${n.lane}`);
          assert.ok(n.time >= last, `${name} ${d}: ${n.time} after ${last}`);
          assert.ok(n.time - lanes[n.lane] > 0.06, `${name} ${d}: lane ${n.lane} is still down at ${n.time}`);
          if (n.time > last && d !== 'expert') {
            assert.ok(n.time - last > DIFFS[d].gap * BEAT * 0.85, `${name} ${d}: ${n.time} after ${last}`);
            assert.ok(n.time - end > 0.15, `${name} ${d}: ${n.time} while holding until ${end}`);
          }
          last = n.time;
          lanes[n.lane] = end = n.time + n.duration;
          count++;
        }
      }
      assert.ok(count > 2, `${name} ${d}: ${count} notes`);
    }
  }
}

test('with a model, every choice stays playable across steps and arrives in time', () => {
  assertPlayable(chartLive(SONG, 50));
  // holds of 7 s, longer than a step waits for
  const long = { bass: SONG.bass.filter((n) => n.beat % 16 === 0).map((n) => ({ ...n, hold: 14 })), drums: SONG.drums };
  const steps = chartLive({ ...SONG, ...long }, 50);
  assertPlayable(steps);
  assert.ok(joined(steps, 'bass', 'expert').every((n) => n.time > 43 || n.duration > 4));
});

test('a model that changes its mind can\'t put a note under a hold, or too close to the last one', () => {
  // Four steps of 7 s holds with notes off the beat, then two of notes on every beat in the same
  // lane, the second time round with no answer in between. The bass moves by a hair where steps meet.
  const lane = (every, sub, hold) => SONG.bass.flatMap(({ beat }) => [0, 1, 2, 3].map((k) => beat + k))
    .filter((beat) => beat % every === 0).map((beat) => ({ beat, sub, p: 0.7, lanes: [1], hold }));
  const before = { lead: lane(16, 0, 14), drums: lane(1, 6, 0), bass: lane(1, 10, 0) };
  const after = { lead: lane(1, 0, 0), drums: lane(1, 0, 0), bass: lane(1, 11, 0) };
  for (const works of [() => true, (step) => step % 6 !== 4]) {
    const steps = chartLive((step) => (step % 6 < 4 ? before : after), 50, { works });
    assert.ok(joined(steps, 'lead', 'expert').some((n) => n.duration > 4));
    assertPlayable(steps, ['full', 'lead', 'drums']);
    const bass = [...new Set(joined(steps, 'bass', 'expert').map((n) => n.time))];
    bass.slice(1).forEach((t, i) => assert.ok(t - bass[i] > 0.06, `${t} after ${bass[i]}`));
  }
});

test('with a model, the full song follows one instrument at a time and keeps to it', () => {
  const steps = chartLive(SONG, 50);
  const full = joined(steps, 'full', 'expert');
  const plays = (name, n) => SONG[name].some((m) => Math.abs((m.beat + m.sub / 12) * BEAT - n.time) < 0.06 && m.lanes.includes(n.lane));
  // vocals sing beats 16–32, 48–64 and 80–96; the lead has the rest, once it's in
  for (const n of full) {
    const beat = n.time / BEAT;
    if (beat < 7.9 || beat > 96) continue;
    const sung = [16, 48, 80].some((b) => beat > b - 0.1 && beat < b + 15.9);
    assert.ok(plays(sung ? 'vocals' : 'lead', n), `beat ${beat.toFixed(2)} isn't the ${sung ? 'singer' : 'lead'}`);
  }
  assert.ok(full.length > 100);

  // two that are just as good: whoever starts keeps it, though the model wavers from step to step
  const eighths = (lane) => SONG.lead.map((n) => ({ ...n, p: 0.7, lanes: [lane] }));
  const even = joined(chartLive({ bass: eighths(1), drums: eighths(3) }, 50), 'full', 'expert');
  assert.equal(new Set(even.map((n) => n.lane)).size, 1);
});

test('the model is told what it already gave, and which beat of the song it hears', () => {
  const asked = [];
  const model = { analyse(heard) { asked.push(heard); return { parts: answer(SONG, { beats: heard.beats, start: c.partsStart / c.rate, end: heard.samples.length / heard.rate }) }; } };
  const c = new LiveCharter(RATE, model), audio = drumLoop(60 / BEAT, 40), steps = [], starts = [];
  for (let i = 0; i + 4410 <= audio.length; i += 4410) {
    const s = c.push(audio.slice(i, i + 4410));
    if (s) { steps.push(s); starts.push(c.partsStart / c.rate); }
  }
  assert.deepEqual(asked[0].past, {});
  asked.forEach(({ past, firstBeat, beats }, i) => {
    // the beat of the song it says this is, against the one it is (off by whole bars is fine)
    const off = firstBeat - (beats[0] + starts[i]) / BEAT;
    assert.ok(Math.abs(off - (asked[0].firstBeat - (asked[0].beats[0] + starts[0]) / BEAT)) < 0.1);
    for (const name in past) {
      // the model hears the beat finder's clock; the player gets notes when the hit is heard
      const given = joined(steps.slice(0, i), name, 'expert').map((n) => ({ ...n, time: n.time + LATE })).filter((n) => n.time >= starts[i]);
      const told = past[name].flatMap((n) => n.lanes.map((lane) => [n.time + starts[i], lane, n.hold]));
      assert.equal(told.length, given.length, name);
      given.forEach((n, k) => assert.ok(Math.abs(told[k][0] - n.time) < 1e-6 && told[k][1] === n.lane && told[k][2] === n.duration));
    }
  });
  assert.ok(asked.at(-1).past.drums.length > 50);
});

test('without a model there is only the full song, by hand; a failing model gives the same notes', () => {
  const plain = chartLive(SONG, 40, { model: null });
  assert.ok(plain.every((s) => !('parts' in s)));
  assert.ok(joined(plain, 'full', 'expert').length > 40);
  const { warn } = console;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const broken = { analyse() { throw new Error('bad weights'); } };
    for (const model of [broken, { analyse: () => null }, { analyse: () => ({}) }]) {
      const steps = chartLive(SONG, 40, { model });
      assert.deepEqual(steps.map(({ parts, ...s }) => s), plain);
      for (const s of steps) for (const name in s.parts) assert.deepEqual(s.parts[name], s.difficulties);
    }
  } finally { console.warn = warn; }
  assert.equal(warnings.length, 2); // once per song, and not while it's still loading
});

test('a model that arrives or breaks partway leaves no gap and no clash', () => {
  for (const works of [(k) => k > 4, (k) => k < 4, (k) => k % 3 > 0]) {
    const steps = chartLive(SONG, 50, { works });
    assertPlayable(steps);
    // the drums never stop, whoever charts them
    const drums = joined(steps, 'drums', 'expert').map((n) => n.time);
    drums.slice(1).forEach((t, i) => assert.ok(t - drums[i] < 1.3, `nothing between ${drums[i]} and ${t}`));
  }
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

test('a link copied partway through still starts the song from the top', () => {
  for (const link of ['https://youtu.be/aqz-KE-bpKQ?t=93', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=93s#t=40',
    'https://www.youtube.com/watch?v=aqz-KE-bpKQ&start=93&time_continue=50']) {
    const url = new URL(parseLink(link).url);
    assert.equal(url.searchParams.get('t'), '0s', link);
    assert.ok(!url.searchParams.has('start') && !url.searchParams.has('time_continue') && !url.hash, link);
  }
  assert.equal(parseLink('https://open.spotify.com/track/abc123?t=93#1:33').url, 'https://open.spotify.com/track/abc123');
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
