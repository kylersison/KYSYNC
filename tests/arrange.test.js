import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrange } from '../src/ml/arrange.js';
import { DIFFS } from '../src/analysis.js';
import { DIFFICULTY_ORDER, INSTRUMENTS } from '../src/constants.js';
import { BEAT, answer } from './fakeModel.js';

const FOUR = ['easy', 'medium', 'hard']; // the levels on D F J K
const EASIER = [...FOUR, 'pre-expert'];
const beats = (n) => Array.from({ length: n }, (_, i) => i * BEAT);
const charts = (song, n = 40, more = {}) => arrange(answer(song, { beats: beats(n) }), { beats: beats(n), ...more }).charts;

/** Notes from beat `from` to `to`, one every `every` twelfths of a beat. */
function line(from, to, every, make = () => ({})) {
  const out = [];
  for (let at = from * 12, i = 0; at < to * 12; at += every, i++) {
    out.push({ beat: Math.floor(at / 12), sub: at % 12, p: 0.7, lanes: [i % 5], ...make(i) });
  }
  return out;
}

/** Notes pressed together, as { time, lanes, duration }. */
function presses(notes) {
  const out = [];
  for (const n of notes) {
    if (out.at(-1)?.time === n.time) out.at(-1).lanes.push(n.lane);
    else out.push({ time: n.time, lanes: [n.lane], duration: n.duration });
  }
  return out;
}

/** A busy song: every instrument plays all the time, with chords, 16ths and holds, and uneven sureness. */
const busy = {
  vocals: line(0, 40, 9, (i) => ({ p: 0.5 + (i * 7 % 10) / 25, hold: i % 5 === 2 ? 0.5 : 0 })),
  lead: line(0, 40, 6, (i) => ({ p: 0.5 + (i * 3 % 10) / 25, lanes: i % 4 ? [i % 5] : [1, 2, 4] })),
  bass: line(0, 40, 12, (i) => ({ p: 0.5 + (i * 3 % 7) / 20, hold: i % 2 ? 0.75 : 0 })),
  drums: line(0, 40, 3, (i) => ({ p: 0.5 + (i * 7 % 10) / 25, lanes: i % 8 ? [i % 5] : [0, 3] })),
};

test('expert keeps every note the model gives, with its lanes and holds', () => {
  const made = charts(busy);
  for (const name in busy) {
    const wanted = busy[name].flatMap((n) => n.lanes.map((lane) => ({
      time: Math.round((n.beat + n.sub / 12) * BEAT * 1000) / 1000, lane, duration: (n.hold ?? 0) * BEAT,
    })));
    assert.deepEqual(made[name].expert, wanted, name);
  }
});

test('each level down has fewer notes, further apart, taken from expert; pre-expert has those of hard', () => {
  const made = charts(busy);
  for (const name in INSTRUMENTS) {
    const all = DIFFICULTY_ORDER.map((level) => presses(made[name][level]));
    const [easy, medium, hard, pre, expert] = all.map((p) => p.length);
    assert.ok(easy < medium && medium < hard && hard < expert, `${name}: ${all.map((p) => p.length)}`);
    assert.equal(pre, hard, name);
    assert.deepEqual(all[3].map((p) => [p.time, p.duration]), all[2].map((p) => [p.time, p.duration]), name);
    assert.ok(all[0].length > 5, `${name}: easy has ${all[0].length}`);
    const times = new Set(all[4].map((p) => p.time));
    EASIER.forEach((level, l) => {
      const least = Math.max(DIFFS[level].gap * BEAT, DIFFS[level].minSec) * 0.96;
      all[l].forEach((p, i) => {
        assert.ok(times.has(p.time), `${name} ${level}: ${p.time} isn't in expert`);
        if (i) assert.ok(p.time - all[l][i - 1].time >= least, `${name} ${level}: too close at ${p.time}`);
      });
    });
  }
});

test('easier levels keep the notes the model is surest of', () => {
  // sure on every beat, unsure on the 8ths between
  const made = charts({ lead: line(0, 40, 6, (i) => ({ p: i % 2 ? 0.4 : 0.9 })) });
  assert.ok(made.lead.medium.every((n) => Math.abs(n.time / BEAT - Math.round(n.time / BEAT)) < 0.01));
  // and the other way around
  const off = charts({ lead: line(0, 40, 6, (i) => ({ p: i % 2 ? 0.9 : 0.4 })) });
  assert.ok(off.lead.medium.every((n) => n.time % BEAT > 0.2));
});

test('chords: none on easy, only on bar lines on medium, two keys on hard', () => {
  const made = charts({ lead: line(0, 40, 12, () => ({ lanes: [0, 2, 3] })) });
  const at = (level) => presses(made.lead[level]);
  assert.ok(at('easy').every((p) => p.lanes.length === 1));
  assert.ok(at('hard').every((p) => p.lanes.join() === '0,3'));
  const medium = at('medium').filter((p) => p.lanes.length > 1);
  assert.ok(medium.length > 0 && medium.length <= at('medium').length / 2);
  assert.ok(medium.every((p) => p.time % (4 * BEAT) === 0));
  // the same song, starting two beats before a bar line
  const later = presses(charts({ lead: line(0, 40, 12, () => ({ lanes: [0, 3] })) }, 40, { firstBeat: 2 }).lead.medium);
  assert.ok(later.filter((p) => p.lanes.length > 1).every((p) => p.time % (4 * BEAT) === 2 * BEAT));
});

test('easy, medium and hard use D F J K and move the way expert does', () => {
  const lanes = [0, 1, 2, 3, 4, 3, 3, 1, 0, 0, 4, 2, 0, 3, 2, 4, 4, 1, 2];
  const made = charts({ lead: line(0, 80, 12, (i) => ({ lanes: [lanes[(i >> 2) % 19]] })) }, 80).lead;
  for (const level of FOUR) {
    const notes = made[level];
    const raw = notes.map((n) => made.expert.find((e) => e.time === n.time).lane);
    assert.ok(notes.length > 15, level);
    assert.deepEqual([...new Set(notes.map((n) => n.lane))].sort(), [0, 1, 2, 3], level);
    let moved = 0, moves = 0;
    for (let i = 1; i < notes.length; i++) {
      const want = Math.sign(raw[i] - raw[i - 1]), got = Math.sign(notes[i].lane - notes[i - 1].lane);
      // at the edge there's nowhere left to go
      const stuck = notes[i - 1].lane === (want > 0 ? 3 : 0);
      assert.equal(got, stuck ? 0 : want, `${level}: from ${raw[i - 1]} to ${raw[i]} at ${notes[i].time}`);
      if (want) moves++;
      if (got) moved++;
    }
    assert.ok(moved > moves * 0.6, `${level}: ${moved} of ${moves} moves are left`);
  }
});

test('pre-expert has the lanes of expert, L included', () => {
  const made = charts(busy);
  for (const name in busy) {
    const expert = new Map(presses(made[name].expert).map((p) => [p.time, p.lanes]));
    for (const p of presses(made[name]['pre-expert'])) {
      const lanes = expert.get(p.time);
      assert.deepEqual(p.lanes, lanes.length > 1 ? [lanes[0], lanes.at(-1)] : lanes, `${name} at ${p.time}`);
    }
    assert.ok(made[name]['pre-expert'].some((n) => n.lane === 4), name);
  }
});

test('chords with L become chords with K on four lanes', () => {
  for (const [chord, wanted] of [[[0, 4], '0,3'], [[1, 4], '1,3'], [[1, 2], '1,2'], [[3, 4], '2,3'], [[0, 1], '0,1']]) {
    const made = charts({ lead: line(0, 40, 12, (i) => ({ lanes: i % 2 ? [i % 5] : chord })) }).lead;
    const got = presses(made.hard).filter((p) => p.lanes.length > 1);
    assert.ok(got.length > 5 && got.every((p) => p.lanes.join() === wanted), `${chord}: ${got[0]?.lanes}`);
  }
});

test('holds leave room to lift the finger before the next note', () => {
  // long holds everywhere: each one runs well past the notes after it
  const made = charts({ vocals: line(0, 40, 12, (i) => ({ lanes: [i % 3], hold: i % 4 ? 0 : 3 })) }).vocals;
  for (const level of EASIER) {
    const all = presses(made[level]);
    assert.ok(all.some((p) => p.duration > 0), `${level} has no holds`);
    all.slice(1).forEach((p, i) => assert.ok(all[i].time + all[i].duration <= p.time - (all[i].duration && 0.24), `${level} at ${p.time}`));
  }
  // expert only needs the same finger back: lane 0 comes round every 3 notes
  const { expert } = made;
  const holds = expert.filter((n) => n.duration);
  assert.ok(holds.some((n) => expert.some((m) => m.lane !== n.lane && m.time > n.time && m.time < n.time + n.duration)));
  for (const n of holds) {
    const next = expert.find((m) => m.lane === n.lane && m.time > n.time);
    if (next) assert.ok(n.time + n.duration <= next.time - 0.1, `lane ${n.lane} at ${n.time}`);
  }
});

// ---------- full song ----------

// One lane each, so the full song shows who plays.
const WHO = ['vocals', 'lead', 'bass', 'drums'];
const play = (name, from, to, more = {}) => line(from, to, 6, () => ({ lanes: [WHO.indexOf(name)], ...more }));
const leaders = (made, n) => Array.from({ length: n / 2 }, (_, h) => {
  const here = made.full.expert.filter((x) => x.time >= h * 2 * BEAT - 0.01 && x.time < (h + 1) * 2 * BEAT - 0.01);
  const who = [...new Set(here.map((x) => WHO[x.lane]))];
  assert.ok(who.length < 2, `${who} together in half bar ${h}`);
  return who[0] ?? '-';
});
const spans = (list) => list.reduce((out, who) => {
  if (out.at(-1)?.[0] === who) out.at(-1)[1] += 2; else out.push([who, 2]);
  return out;
}, []).map(([who, n]) => `${who} ${n}`).join(', ');

test('the full song follows the singer, then the lead, then bass or drums', () => {
  const made = charts({
    vocals: play('vocals', 16, 32),
    lead: play('lead', 8, 40),
    bass: play('bass', 0, 48, { p: 0.5 }),
    drums: play('drums', 0, 48, { p: 0.9 }),
  }, 48);
  assert.equal(spans(leaders(made, 48)), 'drums 8, lead 8, vocals 16, lead 8, drums 8');
});

test('the full song stays with the singer for a short breath, and fills in for a bar or more', () => {
  const lead = play('lead', 0, 32);
  const breath = charts({ vocals: [...play('vocals', 0, 14), ...play('vocals', 16, 32)], lead }, 32);
  assert.equal(spans(leaders(breath, 32)), 'vocals 14, - 2, vocals 16');
  const bar = charts({ vocals: [...play('vocals', 0, 14), ...play('vocals', 18, 32)], lead }, 32);
  assert.equal(spans(leaders(bar, 32)), 'vocals 14, lead 4, vocals 14');
  // a held note isn't a rest
  const held = charts({ vocals: [...play('vocals', 0, 14), ...play('vocals', 14, 14.5, { hold: 5.5 }), ...play('vocals', 20, 32)], lead }, 32);
  assert.equal(spans(leaders(held, 32)), 'vocals 16, - 4, vocals 12');
});

test('the full song ignores a stray word and an instrument that is hardly there', () => {
  const lead = play('lead', 0, 32);
  assert.equal(spans(leaders(charts({ vocals: play('vocals', 12, 13), lead }, 32), 32)), 'lead 32');
  const parts = answer({ vocals: play('vocals', 0, 32), lead }, { beats: beats(32) });
  parts.vocals.presence = 0.02;
  assert.equal(spans(leaders(arrange(parts, { beats: beats(32) }).charts, 32)), 'lead 32');
});

test('the full song changes hands on a bar line, or right where the singer comes in', () => {
  // the drums get clearer halfway through a bar
  const made = charts({ bass: play('bass', 0, 32, { p: 0.5 }), drums: [...play('drums', 0, 10, { p: 0.3 }), ...play('drums', 10, 32, { p: 0.95 })] }, 32);
  assert.equal(spans(leaders(made, 32)), 'bass 12, drums 20');
  const sung = charts({ vocals: play('vocals', 10, 32), lead: play('lead', 0, 32) }, 32);
  assert.equal(spans(leaders(sung, 32)), 'lead 10, vocals 22');
});

test('the full song ends a hold before someone else takes over', () => {
  const made = charts({ vocals: play('vocals', 16, 32), lead: play('lead', 0, 32, { hold: 4 }) }, 32);
  const first = made.full.expert.find((n) => WHO[n.lane] === 'vocals').time;
  for (const n of made.full.expert) if (n.time < first) assert.ok(n.time + n.duration <= first - 0.24);
});

test('who leads is settled once it was handed out', () => {
  const song = { vocals: play('vocals', 16, 32), lead: play('lead', 0, 32) };
  const parts = answer(song, { beats: beats(32) });
  const { leads } = arrange(parts, { beats: beats(32), until: 9 });
  assert.equal(Math.max(...leads.keys()), 8);
  // later the model hears a louder singer from the start: the past stays, the rest follows
  parts.vocals = answer({ vocals: play('vocals', 0, 32) }, { beats: beats(32) }).vocals;
  const next = arrange(parts, { beats: beats(32), leads });
  assert.equal(spans(leaders(next.charts, 32)), 'lead 16, vocals 16');
});

test('lanes and times that make no sense are left out', () => {
  const made = charts({ lead: [{ beat: 0, sub: 0, p: 0.9, lanes: [7] }, { beat: 1, sub: 0, p: 0.9, lanes: [-1, 2] }, { beat: 2, sub: NaN, p: 0.9, lanes: [1] }] }, 8);
  for (const level of ['hard', 'expert']) assert.deepEqual(made.lead[level], [{ time: BEAT, lane: 2, duration: 0 }]);
  assert.deepEqual(arrange({}, { beats: beats(8) }).charts.full.expert, []);
});
