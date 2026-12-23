import { test } from 'node:test';
import assert from 'node:assert/strict';
import relay, { lengthOf } from '../relay/spotify-length.js';

const ID = '4cOdK2wGLETKBW3PvgPWqT';
const ask = (id) => relay.fetch(new Request(`https://relay.test/?id=${encodeURIComponent(id)}`));

/** Run with Spotify's pages replaced by `answer`. */
async function withSpotify(answer, run) {
  const real = globalThis.fetch;
  globalThis.fetch = answer;
  try { return await run(); } finally { globalThis.fetch = real; }
}

test('reads the length out of an embed page', () => {
  assert.equal(lengthOf('…"name":"A song","duration":213560,"isPlayable":true…'), 213.56);
  assert.equal(lengthOf('"duration":0'), null);
  assert.equal(lengthOf('<html>nothing here</html>'), null);
});

test('the relay answers with seconds, readable from any site', async () => {
  const asked = [];
  const res = await withSpotify(async (url) => { asked.push(url); return new Response('"duration":200040'); }, () => ask(ID));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await res.json(), { seconds: 200.04 });
  assert.deepEqual(asked, [`https://open.spotify.com/embed/track/${ID}`]);
});

test('the relay passes on nothing but a track id', async () => {
  await withSpotify(async () => assert.fail('asked Spotify'), async () => {
    for (const id of ['', 'short', '../../me', `${ID}?x=1`, 'https://example.com']) assert.equal((await ask(id)).status, 400);
  });
});

test('no length, or no answer, is an error and not a crash', async () => {
  for (const answer of [async () => new Response('nothing'), async () => new Response('', { status: 404 }), async () => { throw new Error('down'); }]) {
    assert.equal((await withSpotify(answer, () => ask(ID))).status, 502);
  }
});
