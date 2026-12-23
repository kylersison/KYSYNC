// A relay for one thing: how long a Spotify track is. A web page isn't allowed to read Spotify's
// pages, so the game asks this instead. It runs as a Cloudflare Worker (see the README), and the
// dev server runs it too (vite.config.js).
//
//   GET ?id=<track id>  →  { "seconds": 213.56 }

const TRACK = /^[A-Za-z0-9]{22}$/; // nothing but a track id gets passed on

function reply(status, body, keep = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'cache-control': keep ? `public, max-age=${keep}` : 'no-store',
    },
  });
}

/** The length in seconds written in a track's embed page, or null. */
export function lengthOf(page) {
  const ms = page.match(/"duration":\s*(\d+)/)?.[1];
  return ms > 0 ? ms / 1000 : null;
}

export default {
  async fetch(request) {
    const id = new URL(request.url).searchParams.get('id') ?? '';
    if (!TRACK.test(id)) return reply(400, { error: 'not a track id' });
    try {
      const page = await fetch(`https://open.spotify.com/embed/track/${id}`, { signal: AbortSignal.timeout(6000) });
      const seconds = page.ok ? lengthOf(await page.text()) : null;
      return seconds ? reply(200, { seconds }, 86400) : reply(502, { error: 'no length found' });
    } catch {
      return reply(502, { error: 'Spotify did not answer' });
    }
  },
};
