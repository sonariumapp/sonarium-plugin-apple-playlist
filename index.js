// config

const PROVIDER_ID = 'apple-music-playlist';
const PROVIDER_NAME = 'Apple Music Playlists';
const WEB_BASE = 'https://music.apple.com';
const MAX_TRACKS = 1000;

// apple music web pages are served to browsers, not api clients. a desktop
// chrome user agent is enough for public playlists; there is no auth here.
const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

// public catalog playlists live at /<cc>/playlist/<slug>/<id>; the locale is
// optional (music.apple.com redirects to a storefront). account libraries use
// /library/playlist/... and are deliberately not matched.
const PLAYLIST_URL =
  /^https:\/\/music\.apple\.com\/(?:([a-z]{2})\/)?playlist\/([^/?#\s]+)\/(pl\.[a-z0-9._-]+)(?:[?#][^\s]*)?$/i;

const SERIALIZED_SCRIPT =
  /<script\b[^>]*\bid\s*=\s*["']?serialized-server-data["']?[^>]*>([\s\S]*?)<\/script>/i;
const JSON_LD_ID_SCRIPT =
  /<script\b[^>]*\bid\s*=\s*["']?schema:music-playlist["']?[^>]*>([\s\S]*?)<\/script>/i;
const JSON_LD_SCRIPT =
  /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

const NEXT_KEYS = new Set([
  'next',
  'nextpage',
  'nextpageurl',
  'nexturl',
  'loadmoreurl',
  'moreurl',
]);

// mappers

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const parsePlaylistUrl = (url) => {
  const match = typeof url === 'string' ? url.trim().match(PLAYLIST_URL) : null;
  if (!match) {
    throw new Error(`Not an Apple Music playlist URL: ${url}`);
  }
  return {
    country: text(match[1]).toLowerCase(),
    slug: match[2],
    id: match[3],
  };
};

const playlistIdFromUrl = (url) => parsePlaylistUrl(url).id;

const matchesUrl = (url) =>
  typeof url === 'string' && PLAYLIST_URL.test(url.trim());

const playlistPageUrl = ({ country, slug, id }) =>
  `${WEB_BASE}/${country ? `${country}/` : ''}playlist/${slug}/${id}`;

const ampPageUrl = (url) => `${url}${url.includes('?') ? '&' : '?'}amp=1`;

const pageFromPayload = (payload) => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const first = Array.isArray(payload.data) ? payload.data[0] : null;
  if (first?.data && typeof first.data === 'object') {
    return first.data;
  }
  return first ?? payload;
};

const sectionsFromPayload = (payload) => {
  const page = pageFromPayload(payload);
  return Array.isArray(page?.sections) ? page.sections : null;
};

const isTrackSection = (section) =>
  section?.itemKind === 'trackLockup' ||
  /^track-list(?:$| - )/i.test(text(section?.id));

const readHeader = (sections) => {
  const direct = sections.find(
    (section) => section?.itemKind === 'containerDetailHeaderLockup',
  );
  if (direct?.items?.[0]) {
    return direct.items[0];
  }
  return sections
    .map((section) => section?.items?.[0])
    .find((item) => text(item?.contentDescriptor?.kind) === 'playlist');
};

const readTrackEntries = (payload) => {
  const sections = sectionsFromPayload(payload);
  if (!sections) {
    throw new Error(
      'Apple Music serialized data did not contain playlist sections',
    );
  }
  const trackSections = sections.filter(isTrackSection);
  if (trackSections.length === 0) {
    throw new Error(
      'Apple Music serialized data did not contain a track list',
    );
  }
  return trackSections.flatMap((section) =>
    Array.isArray(section.items) ? section.items : [],
  );
};

const readPlaylistPayload = (payload) => {
  const sections = sectionsFromPayload(payload);
  if (!sections) {
    throw new Error(
      'Apple Music serialized data did not contain playlist sections',
    );
  }
  const header = readHeader(sections);
  if (!header) {
    throw new Error(
      'Apple Music serialized data did not contain a playlist header',
    );
  }
  const kind = text(header.contentDescriptor?.kind);
  if (kind && kind !== 'playlist') {
    throw new Error(`Apple Music page returned kind "${kind}", not a playlist`);
  }
  return { header, entries: readTrackEntries(payload) };
};

const artworkFromUrl = (raw) => {
  const value = text(raw);
  if (!value) {
    return undefined;
  }
  const hasTemplate = /\{w\}|\{h\}/i.test(value);
  const url = value
    .replace(/\{w\}/gi, '1000')
    .replace(/\{h\}/gi, '1000')
    .replace(/\{f\}/gi, 'jpg');
  if (!/^https:\/\//i.test(url)) {
    return undefined;
  }
  return {
    url,
    ...(hasTemplate ? { width: 1000, height: 1000 } : {}),
    purpose: 'cover',
  };
};

const playlistArtwork = (header) => {
  const item =
    artworkFromUrl(header?.artwork?.dictionary?.url) ??
    artworkFromUrl(header?.tallArtwork?.dictionary?.url);
  return item ? { items: [item] } : undefined;
};

const artistsFromEntry = (entry) => {
  const names = (Array.isArray(entry?.subtitleLinks) ? entry.subtitleLinks : [])
    .map((link) => text(link?.title))
    .filter(Boolean);
  if (names.length > 0) {
    return names.map((name) => ({ name, roles: ['main'] }));
  }
  const fallback = text(entry?.artistName);
  return [{ name: fallback || 'Unknown artist', roles: ['main'] }];
};

const songIdFromEntry = (entry) => {
  const raw = entry?.contentDescriptor?.identifiers?.storeAdamID;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return String(raw);
  }
  const id = text(raw);
  return /^\d+$/.test(id) ? id : '';
};

const appleSongUrl = (value, id, country) => {
  const url = text(value);
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'music.apple.com') {
      return url;
    }
  } catch {
    // fall through to the canonical song url
  }
  return `${WEB_BASE}/${country || 'us'}/song/${id}`;
};

const mapTrackEntry = (entry, addedAtIso, country) => {
  if (!entry || entry.isDisabled === true || entry.hidden === true) {
    return null;
  }
  if (entry.isPlayable === false) {
    return null;
  }
  const kind = text(entry.contentDescriptor?.kind);
  if (kind && kind !== 'song') {
    return null;
  }
  const id = songIdFromEntry(entry);
  const title = text(entry.title);
  if (!id || !title) {
    return null;
  }
  const duration = Number(entry.duration);
  return {
    id: `apple-music-track-${id}`,
    addedAtIso,
    track: {
      title,
      artists: artistsFromEntry(entry),
      durationMs:
        Number.isFinite(duration) && duration > 0
          ? Math.round(duration)
          : undefined,
      source: {
        provider: 'apple-music',
        id,
        url: appleSongUrl(entry.contentDescriptor?.url, id, country),
      },
    },
  };
};

const mapSerializedPlaylist = (header, entries, id, url, now, country) => ({
  id,
  name: text(header.title) || 'Apple Music playlist',
  createdAtIso: now,
  lastModifiedIso: now,
  origin: { provider: PROVIDER_ID, id, url },
  isReadOnly: true,
  artwork: playlistArtwork(header),
  items: entries
    .map((entry) => mapTrackEntry(entry, now, country))
    .filter(Boolean),
});

const isoDurationMs = (value) => {
  const match = text(value).match(
    /^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/i,
  );
  if (!match) {
    return undefined;
  }
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const ms = Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
  return ms > 0 ? ms : undefined;
};

const idFromSongUrl = (value) => {
  try {
    const segments = new URL(text(value)).pathname.split('/').filter(Boolean);
    const last = segments.at(-1) ?? '';
    return /^\d+$/.test(last) ? last : '';
  } catch {
    return '';
  }
};

const jsonLdArtists = (entry) => {
  const raw = Array.isArray(entry?.byArtist)
    ? entry.byArtist
    : entry?.byArtist
      ? [entry.byArtist]
      : [];
  const names = raw
    .map((artist) => text(typeof artist === 'string' ? artist : artist?.name))
    .filter(Boolean);
  if (names.length === 0) {
    return [{ name: 'Unknown artist', roles: ['main'] }];
  }
  return names.map((name) => ({ name, roles: ['main'] }));
};

const jsonLdArtwork = (data) => {
  const image = data?.image;
  const url =
    typeof image === 'string'
      ? image
      : text(image?.url) ||
        (Array.isArray(image) ? text(image[0]?.url) : '');
  const item = artworkFromUrl(url);
  return item ? { items: [item] } : undefined;
};

const mapJsonLdTrack = (entry, addedAtIso, country) => {
  const title = text(entry?.name);
  const id = idFromSongUrl(entry?.url);
  if (!title || !id) {
    return null;
  }
  return {
    id: `apple-music-track-${id}`,
    addedAtIso,
    track: {
      title,
      artists: jsonLdArtists(entry),
      durationMs: isoDurationMs(entry?.duration),
      source: {
        provider: 'apple-music',
        id,
        url: appleSongUrl(entry?.url, id, country),
      },
    },
  };
};

const mapJsonLdPlaylist = (data, id, url, now, country) => {
  if (!data || data['@type'] !== 'MusicPlaylist') {
    throw new Error('Apple Music amp page did not contain a playlist');
  }
  if (!Array.isArray(data.track)) {
    throw new Error('Apple Music amp playlist did not contain a track list');
  }
  return {
    id,
    name: text(data.name) || 'Apple Music playlist',
    createdAtIso: now,
    lastModifiedIso: now,
    origin: { provider: PROVIDER_ID, id, url },
    isReadOnly: true,
    artwork: jsonLdArtwork(data),
    items: data.track
      .map((entry) => mapJsonLdTrack(entry, now, country))
      .filter(Boolean)
      .slice(0, MAX_TRACKS),
  };
};

// payload checks

const readSerializedData = (html) => {
  const match = String(html ?? '').match(SERIALIZED_SCRIPT);
  if (!match) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(match[1]);
  } catch {
    throw new Error(
      'Apple Music page contained invalid serialized-server-data JSON',
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(
      'Apple Music page contained an invalid serialized-server-data payload',
    );
  }
  return payload;
};

const readJsonLdPlaylist = (html) => {
  const dedicated = String(html ?? '').match(JSON_LD_ID_SCRIPT);
  if (dedicated) {
    try {
      return JSON.parse(dedicated[1]);
    } catch {
      throw new Error('Apple Music amp page contained invalid playlist JSON-LD');
    }
  }
  for (const match of String(html ?? '').matchAll(JSON_LD_SCRIPT)) {
    try {
      const value = JSON.parse(match[1]);
      if (value?.['@type'] === 'MusicPlaylist') {
        return value;
      }
    } catch {
      // unrelated JSON-LD blocks are not our problem
    }
  }
  return null;
};

const findNextPageUrl = (payload) => {
  const page = pageFromPayload(payload);
  let found = '';
  const visit = (value) => {
    if (found || !value || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (
        !found &&
        NEXT_KEYS.has(key.toLowerCase()) &&
        typeof child === 'string'
      ) {
        found = child.trim();
      }
      visit(child);
    }
  };
  visit(page);
  return found;
};

const nextPageUrl = (value) => {
  const url = text(value);
  if (!url) {
    return '';
  }
  let parsed;
  try {
    parsed = new URL(url, WEB_BASE);
  } catch {
    throw new Error('Apple Music playlist pagination returned an unexpected URL');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'music.apple.com' ||
    !parsed.pathname.includes('/playlist/')
  ) {
    throw new Error('Apple Music playlist pagination returned an unexpected URL');
  }
  return parsed.toString();
};

const fetchHtml = async (api, url, label) => {
  let response;
  try {
    response = await api.Http.fetch(url, { headers: BROWSER_HEADERS });
  } catch (error) {
    const message = text(error?.message) || 'network error';
    throw new Error(`Apple Music ${label} request failed: ${message}`);
  }
  if (!response?.ok) {
    throw new Error(
      `Apple Music ${label} request failed: HTTP ${response?.status}`,
    );
  }
  try {
    return await response.text();
  } catch {
    throw new Error(`Apple Music ${label} response was not readable`);
  }
};

const collectTrackEntries = async (api, payload, entries, pageUrl) => {
  const collected = entries.slice();
  let next = nextPageUrl(findNextPageUrl(payload));
  const seen = new Set([pageUrl]);

  while (next && collected.length < MAX_TRACKS) {
    if (seen.has(next)) {
      throw new Error('Apple Music playlist pagination looped');
    }
    seen.add(next);
    const html = await fetchHtml(api, next, 'playlist page');
    const page = readSerializedData(html);
    if (!page) {
      throw new Error(
        'Apple Music playlist page did not contain serialized data',
      );
    }
    collected.push(...readTrackEntries(page));
    next = nextPageUrl(findNextPageUrl(page));
  }

  return collected.slice(0, MAX_TRACKS);
};

// provider

const createProvider = (api) => ({
  id: PROVIDER_ID,
  kind: 'playlists',
  name: PROVIDER_NAME,
  matchesUrl,

  fetchPlaylistByUrl: async (url) => {
    const trimmed = text(url);
    const { country, slug, id } = parsePlaylistUrl(trimmed);
    const pageUrl = playlistPageUrl({ country, slug, id });
    const now = new Date().toISOString();

    const html = await fetchHtml(api, pageUrl, 'playlist');
    let payload = readSerializedData(html);

    if (!payload) {
      // amp pages carry the same serialized data when they render it, plus a
      // small schema.org playlist block when they do not.
      const ampHtml = await fetchHtml(api, ampPageUrl(pageUrl), 'amp page');
      payload = readSerializedData(ampHtml);
      if (!payload) {
        const jsonLd = readJsonLdPlaylist(ampHtml);
        if (!jsonLd) {
          throw new Error(
            'Apple Music page did not contain serialized playlist data',
          );
        }
        return mapJsonLdPlaylist(jsonLd, id, trimmed, now, country);
      }
    }

    const { header, entries } = readPlaylistPayload(payload);
    const collected = await collectTrackEntries(api, payload, entries, pageUrl);
    return mapSerializedPlaylist(header, collected, id, trimmed, now, country);
  },
});

const plugin = {
  onEnable(api) {
    api.Providers.register(createProvider(api));
    api.Logger.info(`${PROVIDER_NAME} enabled`);
  },
  onDisable(api) {
    api.Providers.unregister(PROVIDER_ID);
    api.Logger.info(`${PROVIDER_NAME} disabled`);
  },
};

export { createProvider, matchesUrl, playlistIdFromUrl };
export default plugin;
