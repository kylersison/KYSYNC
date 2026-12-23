// Song links: what service they point at, and the song's name and length.

/** Pasted text → { url, service, id } or null. */
export function parseLink(text) {
  const raw = text.trim();
  const uri = raw.match(/^spotify:(track|album|playlist|episode):(\w+)$/);
  const full = uri ? `https://open.spotify.com/${uri[1]}/${uri[2]}`
    : /^[\w-]+(\.[\w-]+)+\//.test(raw) ? `https://${raw}` : raw; // pasted without https://
  let url;
  try { url = new URL(full); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '');

  if (host === 'open.spotify.com' || host === 'spotify.link') {
    url.search = ''; // drop the ?si= share tracking
    return { url: url.href, service: 'Spotify', id: url.pathname.split('/').pop() };
  }
  if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) {
    const id = host === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v') || url.pathname.split('/').pop();
    return { url: url.href, service: 'YouTube', id };
  }
  if (host === 'music.apple.com') {
    return { url: url.href, service: 'Apple Music', id: url.searchParams.get('i') || url.pathname.split('/').pop() };
  }
  return { url: url.href, service: host, id: host + url.pathname };
}

/** Song name for a link, or a fallback if the service won't say. */
export async function lookupTitle(link) {
  const oembed = {
    Spotify: 'https://open.spotify.com/oembed?url=',
    YouTube: 'https://www.youtube.com/oembed?format=json&url=',
  }[link.service];
  if (oembed) {
    try {
      const res = await fetch(oembed + encodeURIComponent(link.url), { signal: AbortSignal.timeout(4000) });
      const info = await res.json();
      if (info.title) return { title: info.title, artist: info.author_name || link.service };
    } catch { /* fall through */ }
  }
  if (link.service === 'Apple Music') {
    const slug = new URL(link.url).pathname.split('/').at(-2) || '';
    const title = decodeURIComponent(slug).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    if (title) return { title, artist: link.service };
  }
  return { title: `${link.service} song`, artist: link.service };
}

/**
 * Song length in seconds, or null if nobody will say. Spotify doesn't give it to other pages,
 * so for Spotify it comes from MusicBrainz, which knows many songs but not all.
 */
export async function lookupLength({ service, id, url }) {
  try {
    if (service === 'YouTube') return await youtubeLength(id);
    if (service === 'Apple Music' && /^\d+$/.test(id)) {
      const country = new URL(url).pathname.match(/^\/([a-z]{2})\//)?.[1] ?? 'us';
      const { results } = await getJson(`https://itunes.apple.com/lookup?id=${id}&country=${country}`);
      return results.find((r) => r.trackTimeMillis)?.trackTimeMillis / 1000 || null;
    }
    if (service === 'Spotify' && url.includes('/track/')) {
      const track = encodeURIComponent(`https://open.spotify.com/track/${id}`);
      const { relations } = await getJson(`https://musicbrainz.org/ws/2/url?resource=${track}&inc=recording-rels&fmt=json`);
      return relations.find((r) => r.recording?.length)?.recording.length / 1000 || null;
    }
  } catch { /* the game can do without it */ }
  return null;
}

/** MusicBrainz often answers "busy, try again", so ask up to four times. */
async function getJson(url) {
  for (let tries = 1; ; tries++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.ok) return res.json();
    if (res.status !== 503 || tries === 4) throw new Error(`${res.status} from ${url}`);
    await new Promise((r) => setTimeout(r, tries * 1500));
  }
}

/** YouTube's embedded player says how long its video is without playing it. */
function youtubeLength(id) {
  const origin = 'https://www.youtube-nocookie.com';
  const frame = document.createElement('iframe');
  frame.src = `${origin}/embed/${encodeURIComponent(id)}?enablejsapi=1`;
  frame.className = 'offscreen';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  return new Promise((resolve) => {
    const finish = (seconds) => {
      clearTimeout(timer);
      removeEventListener('message', listen);
      frame.remove();
      resolve(seconds);
    };
    const listen = (e) => {
      if (e.source !== frame.contentWindow || e.origin !== origin) return;
      let seconds;
      try { seconds = JSON.parse(e.data).info?.duration; } catch { /* some other message */ }
      if (seconds > 0) finish(seconds);
    };
    const timer = setTimeout(finish, 10000, null);
    addEventListener('message', listen);
    frame.onload = () => frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), origin);
    document.body.append(frame);
  });
}
