import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import plugin from '../index.js';

const fixture = JSON.parse(
  await readFile(new URL('./fixtures/playlist.json', import.meta.url), 'utf8'),
);
const pageTwo = JSON.parse(
  await readFile(
    new URL('./fixtures/playlist-page-2.json', import.meta.url),
    'utf8',
  ),
);
const jsonLd = JSON.parse(
  await readFile(new URL('./fixtures/amp-playlist.json', import.meta.url), 'utf8'),
);

const playlistUrl =
  'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123';

const htmlWith = (payload) =>
  `<html><head></head><body><script type="application/json" id="serialized-server-data">${JSON.stringify(payload)}</script></body></html>`;

const ampHtmlWith = (value) =>
  `<html><body><script id=schema:music-playlist type="application/ld+json">${JSON.stringify(value)}</script></body></html>`;

const fakeApi = (responseFor) => {
  const calls = [];
  let provider;
  const handler =
    typeof responseFor === 'function' ? responseFor : () => responseFor;
  const api = {
    Http: {
      fetch: async (url, init = {}) => {
        const target = String(url);
        calls.push({ url: target, init });
        const result = await handler(target, init);
        if (result instanceof Response) {
          return result;
        }
        if (result && typeof result === 'object' && 'body' in result) {
          const body =
            typeof result.body === 'string'
              ? result.body
              : JSON.stringify(result.body);
          return new Response(body, { status: result.status ?? 200 });
        }
        return new Response(
          typeof result === 'string' ? result : JSON.stringify(result),
        );
      },
    },
    Providers: {
      register: (value) => {
        provider = value;
      },
      unregister: () => true,
    },
    Logger: { info: () => {} },
  };
  return { api, calls, provider: () => provider };
};

const enabledProvider = (responseFor) => {
  const fake = fakeApi(responseFor);
  plugin.onEnable(fake.api);
  return { ...fake, provider: fake.provider() };
};

test('registers a playlists provider', () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  assert.equal(provider.id, 'apple-music-playlist');
  assert.equal(provider.kind, 'playlists');
  assert.equal(provider.name, 'Apple Music Playlists');
  assert.equal(typeof provider.fetchPlaylistByUrl, 'function');
});

test('matches public apple music playlist urls', () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const accepted = [
    playlistUrl,
    'https://music.apple.com/playlist/apple-test-playlist/pl.abc123',
    'https://music.apple.com/gb/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb',
    'https://music.apple.com/us/playlist/top-100-%E5%85%A8%E7%90%83/pl.d25f5d1181894928af76c85c967f8f31',
    'https://music.apple.com/US/playlist/cool-summer-23/pl.u-xlyNj52uJYX2oVj',
    'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123?l=en-US',
    'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123#tracks',
    `  ${playlistUrl}  `,
  ];
  for (const url of accepted) {
    assert.equal(provider.matchesUrl(url), true, url);
  }
});

test('rejects library, account and non-playlist urls', () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const rejected = [
    'http://music.apple.com/us/playlist/apple-test-playlist/pl.abc123',
    'https://www.music.apple.com/us/playlist/apple-test-playlist/pl.abc123',
    'https://music.apple.com/library/playlist/pl.f4d106fed2bd41149aaacabb233eb5eb',
    'https://music.apple.com/us/library/playlist/pl.f4d106fed2bd41149aaacabb233eb5eb',
    'https://music.apple.com/us/playlist/pl.abc123',
    'https://music.apple.com/us/playlist/apple-test-playlist',
    'https://music.apple.com/us/playlist/apple-test-playlist/not-a-playlist-id',
    'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123/',
    'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123/extra',
    'https://music.apple.com/us/album/apple-test-playlist/123',
    'https://music.apple.com/us/artist/apple-test-artist/123',
    'https://example.com/us/playlist/apple-test-playlist/pl.abc123',
    'music:playlist:pl.abc123',
    '',
  ];
  for (const url of rejected) {
    assert.equal(provider.matchesUrl(url), false, url);
  }
});

test('imports the playlist as a read-only playlist', async () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.equal(playlist.id, 'pl.abc123');
  assert.equal(playlist.name, 'Apple Test Playlist');
  assert.equal(playlist.isReadOnly, true);
  assert.deepEqual(playlist.origin, {
    provider: 'apple-music-playlist',
    id: 'pl.abc123',
    url: playlistUrl,
  });
  assert.match(playlist.createdAtIso, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(playlist.lastModifiedIso, playlist.createdAtIso);
  assert.equal(playlist.items.length, 4);
});

test('maps titles, artists, durations and apple song ids', async () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);
  const [first, second, third, fourth] = playlist.items;

  assert.equal(first.id, 'apple-music-track-111');
  assert.equal(first.track.title, 'Song One');
  assert.deepEqual(first.track.artists, [
    { name: 'Artist One', roles: ['main'] },
    { name: 'Artist Two', roles: ['main'] },
  ]);
  assert.equal(first.track.durationMs, 225835);
  assert.deepEqual(first.track.source, {
    provider: 'apple-music',
    id: '111',
    url: 'https://music.apple.com/us/album/song-one/999?i=111',
  });
  assert.equal(first.addedAtIso, playlist.createdAtIso);

  assert.equal(second.id, 'apple-music-track-222');
  assert.deepEqual(second.track.artists, [
    { name: 'Solo Artist', roles: ['main'] },
  ]);
  assert.equal(second.track.durationMs, 180000);

  assert.equal(third.id, 'apple-music-track-333');
  assert.deepEqual(
    third.track.artists.map((artist) => artist.name),
    ['Artist A', 'Artist B', 'Artist C'],
  );

  assert.equal(fourth.track.durationMs, undefined);
  assert.equal(
    fourth.track.source.url,
    'https://music.apple.com/us/song/888',
  );
});

test('skips unreadable, hidden and malformed entries', async () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);
  const ids = playlist.items.map((item) => item.track.source.id);

  assert.deepEqual(ids, ['111', '222', '333', '888']);
});

test('renders the playlist cover from the artwork template', async () => {
  const { provider } = enabledProvider(htmlWith(fixture));
  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.deepEqual(playlist.artwork, {
    items: [
      {
        url: 'https://is1-ssl.mzstatic.com/image/thumb/Features/v4/test/cover.png/1000x1000bb.jpg',
        width: 1000,
        height: 1000,
        purpose: 'cover',
      },
    ],
  });
});

test('requests the canonical page with browser headers', async () => {
  const { calls, provider } = enabledProvider(htmlWith(fixture));
  await provider.fetchPlaylistByUrl(`${playlistUrl}?l=en-US`);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, playlistUrl);
  assert.match(calls[0].init.headers['user-agent'], /Mozilla\/5\.0/);
  assert.match(calls[0].init.headers.accept, /text\/html/);
});

test('keeps locale-free urls locale-free', async () => {
  const localeFree =
    'https://music.apple.com/playlist/apple-test-playlist/pl.abc123';
  const { calls, provider } = enabledProvider(htmlWith(fixture));

  const playlist = await provider.fetchPlaylistByUrl(localeFree);

  assert.equal(calls[0].url, localeFree);
  assert.equal(playlist.origin.url, localeFree);
});

test('follows next pagination and keeps mapping', async () => {
  const nextUrl = `${playlistUrl}?page=2`;
  const pageOne = structuredClone(fixture);
  pageOne.data[0].data.sections.at(1).nextPageUrl = nextUrl;
  const { calls, provider } = enabledProvider((url) =>
    url === nextUrl ? htmlWith(pageTwo) : htmlWith(pageOne),
  );

  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.deepEqual(
    calls.map((call) => call.url),
    [playlistUrl, nextUrl],
  );
  assert.equal(playlist.items.length, 6);
  assert.equal(playlist.items.at(-1).track.title, 'Page Two Song Two');
});

test('resolves relative next links on the same host', async () => {
  const pageOne = structuredClone(fixture);
  pageOne.data[0].data.sections.at(1).nextPageUrl =
    '/us/playlist/apple-test-playlist/pl.abc123?page=2';
  const { calls, provider } = enabledProvider((url) =>
    url.endsWith('?page=2') ? htmlWith(pageTwo) : htmlWith(pageOne),
  );

  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.equal(
    calls[1].url,
    'https://music.apple.com/us/playlist/apple-test-playlist/pl.abc123?page=2',
  );
  assert.equal(playlist.items.length, 6);
});

test('stops pagination at the 1000 track cap', async () => {
  const makeTracks = (start) =>
    Array.from({ length: 25 }, (_, offset) => {
      const id = start + offset + 1;
      return {
        id: `track-lockup - pl.abc123 - ${id}`,
        title: `Track ${id}`,
        duration: 180000,
        artistName: 'Cap Artist',
        subtitleLinks: [{ title: 'Cap Artist' }],
        contentDescriptor: {
          kind: 'song',
          identifiers: { storeAdamID: String(id) },
          url: `https://music.apple.com/us/album/track-${id}/1?i=${id}`,
        },
      };
    });

  const makePage = (start) => {
    const page = structuredClone(fixture);
    const section = page.data[0].data.sections.find(
      (entry) => entry.itemKind === 'trackLockup',
    );
    section.items = makeTracks(start);
    section.nextPageUrl = `${playlistUrl}?index=${start + 25}`;
    return page;
  };

  const { calls, provider } = enabledProvider((url) => {
    if (!url.includes('?index=')) {
      return htmlWith(makePage(0));
    }
    const index = Number(new URL(url).searchParams.get('index') ?? 0);
    return htmlWith(makePage(index));
  });

  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.equal(playlist.items.length, 1000);
  assert.equal(calls.length, 40);
  assert.equal(calls.at(-1).url, `${playlistUrl}?index=975`);
});

test('rejects pagination that points at another host', async () => {
  const pageOne = structuredClone(fixture);
  pageOne.data[0].data.sections.at(1).nextPageUrl =
    'https://example.com/us/playlist/apple-test-playlist/pl.abc123?page=2';
  const { calls, provider } = enabledProvider(htmlWith(pageOne));

  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /pagination returned an unexpected URL/,
  );
  assert.equal(calls.length, 1);
});

test('rejects pagination that loops', async () => {
  const pageOne = structuredClone(fixture);
  pageOne.data[0].data.sections.at(1).nextPageUrl = playlistUrl;
  const { calls, provider } = enabledProvider(htmlWith(pageOne));

  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /pagination looped/,
  );
  assert.equal(calls.length, 1);
});

test('throws on a failed playlist request', async () => {
  const { provider } = enabledProvider({ body: 'nope', status: 503 });
  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /Apple Music playlist request failed: HTTP 503/,
  );
});

test('falls back to the amp page when serialized data is missing', async () => {
  const ampUrl = `${playlistUrl}?amp=1`;
  const { calls, provider } = enabledProvider((url) =>
    url === ampUrl
      ? htmlWith(fixture)
      : '<html><body>no serialized data here</body></html>',
  );

  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.deepEqual(
    calls.map((call) => call.url),
    [playlistUrl, ampUrl],
  );
  assert.equal(playlist.name, 'Apple Test Playlist');
  assert.equal(playlist.items.length, 4);
});

test('falls back to amp JSON-LD when no serialized data exists', async () => {
  const ampUrl = `${playlistUrl}?amp=1`;
  const { provider } = enabledProvider((url) =>
    url === ampUrl ? ampHtmlWith(jsonLd) : '<html>no data</html>',
  );

  const playlist = await provider.fetchPlaylistByUrl(playlistUrl);

  assert.equal(playlist.name, 'Apple Amp Test Playlist');
  assert.equal(playlist.artwork, undefined);
  assert.equal(playlist.items.length, 2);
  assert.equal(playlist.items[0].track.title, 'Amp Song One');
  assert.deepEqual(playlist.items[0].track.artists, [
    { name: 'Unknown artist', roles: ['main'] },
  ]);
  assert.equal(playlist.items[0].track.durationMs, 225000);
  assert.deepEqual(playlist.items[0].track.source, {
    provider: 'apple-music',
    id: '1234567890',
    url: 'https://music.apple.com/us/song/amp-song-one/1234567890',
  });
  assert.deepEqual(playlist.items[1].track.artists, [
    { name: 'Amp Artist', roles: ['main'] },
  ]);
  assert.equal(playlist.items[1].track.durationMs, 62000);
});

test('throws when neither the page nor the amp fallback has data', async () => {
  const { provider } = enabledProvider('<html>no data</html>');
  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /did not contain serialized playlist data/,
  );
});

test('throws on invalid serialized-server-data JSON', async () => {
  const { provider } = enabledProvider(
    '<script type="application/json" id="serialized-server-data">{nope</script>',
  );
  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /invalid serialized-server-data JSON/,
  );
});

test('throws when the payload is not a playlist', async () => {
  const page = structuredClone(fixture);
  page.data[0].data.sections[0].items[0].contentDescriptor.kind = 'album';
  const { provider } = enabledProvider(htmlWith(page));

  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /returned kind "album", not a playlist/,
  );
});

test('throws when the payload has no track list', async () => {
  const page = structuredClone(fixture);
  page.data[0].data.sections = page.data[0].data.sections.filter(
    (section) => section.itemKind !== 'trackLockup',
  );
  const { provider } = enabledProvider(htmlWith(page));

  await assert.rejects(
    () => provider.fetchPlaylistByUrl(playlistUrl),
    /did not contain a track list/,
  );
});

test('rejects a non-playlist url before fetching', async () => {
  const { calls, provider } = enabledProvider(htmlWith(fixture));
  await assert.rejects(
    () =>
      provider.fetchPlaylistByUrl(
        'https://music.apple.com/us/library/playlist/pl.abc123',
      ),
    /Not an Apple Music playlist URL/,
  );
  assert.equal(calls.length, 0);
});
