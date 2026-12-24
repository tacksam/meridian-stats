# Module contracts

Meridian Stats is plain JavaScript with **no dependencies and no framework**. Each file is a self-contained IIFE that attaches to `globalThis.MeridianStats.<name>` and also sets `module.exports` when present, so the same file runs in the userscript, the demo page and Node tests:

```js
(function (root) {
  'use strict';
  const api = { /* ... */ };
  (root.MeridianStats = root.MeridianStats || {}).rows = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
```

`core/stats-core.js` is the exception: it is copied unchanged from Meridian and attaches to `globalThis.MeridianStatsCore`. Do not edit it here; report problems instead.

Rows follow [data-format.md](data-format.md).

## Ownership (one track per folder; do not edit another track's files)

| Track | Owns |
| --- | --- |
| A · Data | `core/rows.js`, `core/resolver.js`, `core/store.js`, `core/history.js`, `tests/core-*.test.js`, `tests/fixtures/` |
| B · App | `app/`, `demo/` (except `demo/index.html`'s script list may be adjusted by C at integration), `tests/app-*.test.js` |
| C · Shell | `userscript/`, `scripts/`, `.github/`, `README.md`, `docs/HOW-IT-WORKS.md`, `docs/PRIVACY.md`, `tests/userscript-*.test.js`, `tests/build.test.js` |
| Integration | `core/stats-core.js`, `data/`, `docs/data-format.md`, `docs/CONTRACTS.md`, `package.json` |

Until the other tracks are merged, write against these contracts with small local stubs in your own tests.

## A · Data (`core/`)

### `MeridianStats.rows`
- `classicRows(game, {kind, challengeId, resolve}) → Promise<Row[]>`: from `GET https://www.geoguessr.com/api/v3/games/{token}` (classic) or `/api/v3/challenges/{token}/game` (challenge; the player's own game).
- `duelRows(game, viewerId, {resolve}) → Promise<Row[]>`: from `GET https://game-server.geoguessr.com/api/duels/{id}`. Solo Duels only (not team duels); the player's guess is chosen by `viewerId`.
- `key(row) → string`; `valid(row) → boolean`.
- `resolve(point, reportedCode) → Promise<{countryCode, region}>` is passed in (from the resolver).

### `MeridianStats.resolver`
- `create({load}) → {resolve(point, reportedCode), countryAt(point), regionAt(point, countryCode)}`.
- `load(name) → Promise<GeoJSON>` for `name` `"countries"` or `"regions"` (the files in `data/`). Regions are loaded only when first needed. Countries use property `ISO_A2_EH` (fallback `ISO_A2`); regions use `country` and `name`. Use the features' `bbox` to skip polygons quickly.
- Point-in-polygon written fresh (ray casting over rings, holes respected). Pins in the sea: nearest country within 25 km, else `""`.

### `MeridianStats.store`
- `open(name = 'meridian-stats') → Promise<Store>` (IndexedDB) and `memory() → Store` (same API, for tests and the demo).
- `Store`: `allRows() → Promise<Row[]>`, `addRows(rows) → Promise<number added>` (add-only by `id`), `count() → Promise<number>`, `getState(key)`, `setState(key, value)`, `clear()`.

### `MeridianStats.history`
- `run({request, store, resolve, report, signal, paceMs = 400, now, wait}) → Promise<Progress>`.
  - `request(url, init)` is fetch-compatible; the caller supplies credentials. Only these endpoints: `/api/v3/profiles` (the viewer's id, kept in memory only), `/api/v4/feed/private?count=50&paginationToken=…`, the game endpoints above.
  - Reads the feed newest-first, remembers progress in `store` state so a closed tab resumes, and on later runs reads only new games.
  - Polite: one request at a time, `paceMs` between requests, on HTTP 429 stops and returns `retryAfter` (now plus the `Retry-After` header, else plus 60 s), on 401 returns a "sign in" error.
  - Never runs during a game: the caller aborts `signal` when a game page opens.
- `Progress`: `{phase: 'profile'|'feed'|'games'|'done'|'paused'|'error', gamesFound, gamesChecked, roundsAdded, skipped, failed, retryAfter, error}`; `report(progress)` is called after each step.
  - `retryAfter` is a **time in ms since 1970**, not a number of seconds: GeoGuessr should not be asked again before it. 0 when there is no wait, for example when the player stopped the run. Seconds left: `Math.ceil((retryAfter - Date.now()) / 1000)`.
  - `skipped` counts rounds dropped by the row rules plus games GeoGuessr no longer serves; `failed` counts games that will be tried again next run.
- Feed parsing: entries of `type` 1 (classic, `payload.gameMode === 'Standard'`, `gameToken`), 2 (challenge, `challengeToken`), and 6/9/11 (Duels, `payload.gameMode === 'Duels'`, `gameId`); grouped entries (type 7) carry an array payload (JSON string). Other modes are ignored.

Tests use synthetic fixtures under `tests/fixtures/` only: invented tokens, invented coordinates, no real account data.

## B · App (`app/`, `demo/`)

### `MeridianStats.app`
- `mount(element, host) → {refresh(), unmount()}` renders the whole UI inside `element` (all class names prefixed `ms-`; never style outside `element`).
- `host` (supplied by the userscript or the demo):
  - `rows() → Promise<Row[]>` all stored rows;
  - `load({onProgress}) → {cancel()}` start or resume loading history (Progress as above); `null` in the demo;
  - `sample() → Promise<Row[]>` sample rows;
  - `boundaries(name) → Promise<GeoJSON>` the same loader the resolver uses (for drawing the map);
  - `clear() → Promise<void>` delete stored data;
  - `close()` close the overlay (absent in the demo).
- Screens: Welcome (no rows yet: what it does, privacy line, **Load my history**, **Try with sample data**), Loading (live Progress, can be closed), Dashboard tabs **Overview**, **Mistakes**, **Rounds** (search, location link `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=<lat>,<lng>`, **Export JSON / CSV**), and Settings (delete my data).
- Stats come only from `MeridianStatsCore` (`prepare`, `select`, `measure`, `places`, `mixups`, `findings`, `nearby`, `roundInsight`). Show evidence and round counts; never tell the player what to practise.
- Styles: `app/app.css`, all selectors under `.ms-root`. The build inlines it as `MeridianStats.css`; the demo links it.

### Demo
- `demo/make-sample.js` writes `demo/sample-rounds.json`: about 3,000 synthetic rows in the format above, several countries and map types, realistic mistakes (neighbouring regions, look-alike countries), fixed seed, coordinates inside the right country (use `data/countries.geojson`).
- `demo/index.html` runs the app with `host` backed by `store.memory()` and the sample rows; works from `npm run demo`.

## C · Shell (`userscript/`, `scripts/`)

- `userscript/main.js`: adds a small **Meridian** button on geoguessr.com pages that are **not** a game (hidden on `/game/`, `/challenge/`, `/duels/`, `/team-duels/`, `/battle-royale/`, `/live-challenge/`, `/party`, `/multiplayer`, `/competitive-streak`, and anything else with an active round). Opens a full-screen overlay inside a Shadow DOM, injects `MeridianStats.css`, mounts the app with a real `host`. Closes and aborts loading when a game route opens (SPA navigation via `history.pushState`/`popstate`).
- `host.boundaries` / resolver `load`: fetch `data/*.geojson` from `https://cdn.jsdelivr.net/gh/<owner>/meridian-stats@<tag>/data/` with a plain `fetch` (no cookies, no redirects), cached in the store state after the first load. The owner/tag are build-time constants.
- `scripts/build.js` → `dist/meridian-stats.user.js`: header (`@match https://www.geoguessr.com/*`, `@grant none`, `@inject-into page`, `@noframes`, `@run-at document-idle`), MIT licence, then the files in this order: `core/stats-core.js`, `core/rows.js`, `core/resolver.js`, `core/store.js`, `core/history.js`, `app/*.js` (sorted), the CSS string, `userscript/main.js`.
- `scripts/serve.js`: tiny static server for the repo root (demo at `/demo/`), Node built-ins only.
- CI (`.github/workflows/test.yml`, Node 22): `npm test`, `npm run build`, check the build is reproducible.
- `README.md`, `docs/HOW-IT-WORKS.md` (architecture and the stats method, interview-ready), `docs/PRIVACY.md`.

## Shared rules
- Nothing runs during a round. No help with finding a location while playing.
- No data leaves the browser except the requests listed above. No analytics.
- No real player data, ids or emails in the repo.
- Node 22 built-ins only; `npm test` must pass on each branch.
- Commit on your own branch; do not push.
