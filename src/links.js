// Song links: what service they point at, and the song's name.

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
