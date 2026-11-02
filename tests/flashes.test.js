import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Flashes } from '../src/flashes.js';
import { Judge } from '../src/judge.js';

// Play a chart perfectly and collect the milestone texts the flashes show.
test('flashes fire on milestones, multiplier ups, perfect streaks and finished holds', () => {
  const notes = Array.from({ length: 60 }, (_, i) => ({ time: 1 + i * 0.25, lane: i % 5, duration: i === 59 ? 1 : 0 }));
  const j = new Judge(notes);
  const f = new Flashes();
  const texts = [];
  let beams = 0;
  for (const n of j.notes) {
    j.press(n.lane, n.time);
    f.consume(j, 0.016);
    if (f.text && f.text.age === 0) texts.push(f.text.text);
    beams += f.beams.filter((b) => b.age === 0).length;
    j.events.length = 0;
  }
  j.update(100);
  f.consume(j, 0.016);
  beams += f.beams.length;
  assert.ok(texts.includes('×2') && texts.includes('×3') && texts.includes('×4'), texts.join(', '));
  assert.ok(texts.includes('50 COMBO'), texts.join(', '));
  // one message at a time: on note 10 the ×2 outranks 10 PERFECT, so streaks show at 40, 60…
  assert.ok(texts.includes('40 PERFECT'), texts.join(', '));
  assert.ok(!texts.includes('10 COMBO'));
  assert.ok(beams >= 9, `beams ${beams}`);

  const off = new Flashes();
  off.enabled = false;
  const j2 = new Judge(notes.slice(0, 12));
  for (const n of j2.notes) { j2.press(n.lane, n.time); off.consume(j2, 0.016); j2.events.length = 0; }
  assert.equal(off.beams.length + off.sparks.length, 0);
  assert.equal(off.text, null);
});
