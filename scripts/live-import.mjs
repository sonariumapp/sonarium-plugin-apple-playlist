import plugin from '../index.js';

const DEFAULT_URL =
  'https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb';
const url = process.argv[2] ?? DEFAULT_URL;

let provider;
const requests = [];
const api = {
  Http: {
    // the provider only knows api.Http.fetch; wire it to the real fetch here
    fetch: async (target, init = {}) => {
      const response = await fetch(target, init);
      requests.push({ url: String(target), status: response.status });
      return response;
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

plugin.onEnable(api);

const playlist = await provider.fetchPlaylistByUrl(url);
const sample = playlist.items.slice(0, 3).map((item) => ({
  title: item.track.title,
  artists: item.track.artists.map((artist) => artist.name),
  durationMs: item.track.durationMs,
  source: item.track.source,
}));

console.log(
  JSON.stringify(
    {
      url,
      requests,
      id: playlist.id,
      name: playlist.name,
      isReadOnly: playlist.isReadOnly,
      artwork: playlist.artwork?.items?.[0] ?? null,
      itemCount: playlist.items.length,
      firstThree: sample,
    },
    null,
    2,
  ),
);
