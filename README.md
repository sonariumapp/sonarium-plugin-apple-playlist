# apple music playlists

a read-only playlist import plugin for sonarium. paste a public apple music
playlist link and get its track list as a local playlist.

- reads the public playlist page at `music.apple.com` with a browser user
  agent. no oauth, no account, no api key
- parses the embedded `serialized-server-data` json for the playlist name,
  cover, song ids, titles, artists and durations
- falls back to the amp page (`?amp=1`) only when the embedded data is missing.
  the amp page usually carries the same json; its schema.org json-ld fallback
  has no artist names or playlist cover, so those tracks land as "unknown
  artist" and durations are only second-precise
- skips disabled, hidden and non-song entries, plus entries without an id or
  title
- follows pagination links embedded in the serialized data, capped at 1000
  tracks
- tracks are metadata only: sonarium matches them against your streaming
  providers when you play the playlist
- contacts only `music.apple.com`, through `api.Http.fetch`

## install

install **apple music playlists** from the sonarium plugin store. the playlists
provider shows up in the playlist import flow; paste a link there.

## supported links

```text
https://music.apple.com/<cc>/playlist/<slug>/<id>
https://music.apple.com/playlist/<slug>/<id>
```

query strings such as `?l=en-US` are fine. the locale-free form redirects to a
storefront. account library links (`/library/playlist/...`) are rejected: they
are scoped to a signed-in account and are not public.

## development

```sh
node --test
node scripts/live-import.mjs [playlist-url]
```

plain esm, no build step. the entry point is `index.js`. the live script is not
part of the test suite; it imports a real playlist through a fake `api.Http`
that calls global `fetch`.

## notes

the web payload is undocumented and can change without notice. the current
path is `data[0].data.sections[]`: a `containerDetailHeaderLockup` section
holds the name and cover, and a `trackLockup` section holds the songs. current
pages render the whole track list, so most playlists need a single request;
pagination support is defensive for payloads that grow a `next` link.

unsigned-in pages mark every track `isPreviewMode`, so the plugin does not use
that field to decide whether a track is readable. durations are already in
milliseconds in the serialized data.

if apple changes the shape, the plugin fails with a clear error instead of
importing a partial playlist.

## privacy

the plugin sends only the playlist url to apple, as part of the page request.
it does not send a user id, device id, library contents or listening history.

## trademarks

apple music is a trademark of apple inc. this plugin is not affiliated with or
endorsed by apple.

## license

AGPL-3.0-only.
