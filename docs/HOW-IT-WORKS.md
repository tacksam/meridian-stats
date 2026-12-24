# How it works

Meridian Stats is plain JavaScript with no dependencies, no framework and no server. One userscript loads the player's GeoGuessr history into IndexedDB and turns it into findings that can each be traced back to the rounds behind them.

- [Architecture](#architecture)
- [Data flow](#data-flow)
- [The stats method](#the-stats-method)
- [Polite API use](#polite-api-use)
- [Never during a round](#never-during-a-round)
- [Testing](#testing)
- [Interview questions](#interview-questions)

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Player's browser (geoguessr.com tab)"]
    direction LR
    Shell["userscript/main.js<br/>button, overlay, routes, host"]
    App["app/<br/>UI in a Shadow DOM"]
    History["core/history.js<br/>feed → games, paced"]
    Rows["core/rows.js<br/>API JSON → rows"]
    Resolver["core/resolver.js<br/>point → country, region"]
    Store[("core/store.js<br/>IndexedDB")]
    Stats["core/stats-core.js<br/>baselines, places, mix-ups,<br/>splits, nearby"]
  end
  GG["GeoGuessr API<br/>(player's own session)"]
  CDN["jsDelivr<br/>Natural Earth GeoJSON"]

  App -- "host.load / rows / boundaries" --> Shell
  Shell --> History
  History -- "fetch, credentials: include" --> GG
  History --> Rows
  Rows --> Resolver
  Resolver -- "load(name)" --> Shell
  Shell -- "fetch, no cookies (once)" --> CDN
  History -- "addRows, progress" --> Store
  Shell -- "boundary cache" --> Store
  App -- "rows" --> Stats
```

Each module is a self-contained IIFE that attaches to `globalThis.MeridianStats.<name>` and also exports itself under CommonJS, so the same file runs in the userscript, the demo page and Node's test runner without a bundler or transpiler. The boundaries between modules are written down in [CONTRACTS.md](CONTRACTS.md); the one shape they all pass around, a round row, is in [data-format.md](data-format.md).

The app never touches GeoGuessr or IndexedDB directly. It receives a **host** object:

| Host method | Userscript | Demo |
| --- | --- | --- |
| `rows()` | `store.allRows()` | in-memory store |
| `load({onProgress})` | `history.run(...)` with an `AbortController` | `null` |
| `sample()` | sample rows from jsDelivr | local sample file |
| `boundaries(name)` | jsDelivr via a plain `fetch`, cached in the store | local `data/` |
| `clear()` | cancel loading, clear the store | clear memory |
| `close()` | close the overlay | absent |

This keeps the UI testable and lets the same app run in the offline demo.

The build ([scripts/build.js](../scripts/build.js)) concatenates the modules in a fixed order inside one function scope, inlines `app/app.css` as a string, and sets two constants, `REPO_OWNER` and `DATA_TAG` (the package version), which pin the boundary files to the release they were built with. The output is deterministic, and CI checks that a second build is byte-identical.

## Data flow

1. **Open.** On a non-game page the shell shows a small **Meridian** button. Clicking it creates a full-screen overlay in a Shadow DOM (so GeoGuessr's styles and ours never mix), injects the CSS, and mounts the app with the host.
2. **Load.** `history.run` reads the viewer's id (kept in memory), then the private feed newest-first, 50 entries a page. It keeps classic standard games, challenges and solo Duels, including entries grouped under one feed item.
3. **Games to rows.** For each new game, one request fetches the rounds. `rows.js` turns them into schema-1 rows: one row per round as the player played it, with the answer and guess, score, distance, map, rules and, for Duels, the score difference and the opponent's guess. Values that are not in the API are `null` or `""`, never guessed. A Duel round where GeoGuessr has no guess entry for the player has no score, so it is left out and Duel averages can look slightly better than the games did; the app says so on Overview and in Settings. A Classic round that timed out counts as 0 points.
4. **Places.** Countries come from GeoGuessr's own code when it gives one. Otherwise, and for every region, `resolver.js` runs point-in-polygon against Natural Earth boundaries (ray casting over rings, holes respected, bounding boxes to skip most polygons). A pin in the sea takes the nearest country within 25 km. Region boundaries are only downloaded the first time a region is needed.
5. **Store.** Rows go into IndexedDB, add-only by id, so loading twice never duplicates or overwrites a round. Progress (which games were checked, where the feed was) is saved as it goes, so closing the tab loses nothing, and later loads stop at the first game already seen.
6. **Stats.** The app passes all rows to `stats-core.prepare` once, narrows them with `select` for the chosen filters, and renders `measure`, `places`, `mixups`, `findings` and `nearby`. Every number carries its round ids, so any figure can be opened as the list of rounds behind it.

## The stats method

All of the statistics live in [core/stats-core.js](../core/stats-core.js): pure functions with no DOM and every threshold in one `THRESHOLDS` table. The guiding idea: **compare the player with themselves, in the same context, and only report differences that are large and unlikely to be noise.**

### 1. Context of a round

Every round gets a context:

- **mode**: single-player or Duels;
- **map family**: detected from the player's own rounds, not from a list of maps. A map whose rounds are at least 90% in one country (and has at least 5) is a *single-country* map; LearnableMeta and ALM maps are *training*; any other map with several countries is *world*;
- **pace**: *rushed* at a time limit of 15 s or less, otherwise *normal* (unknown when the rules are missing);
- **movement**: moving, NM or NMPZ.

### 2. Baseline: the player's "usual"

Points lost on a round only mean something against what is normal for that kind of round: 2,000 points lost is a bad world round and an ordinary rushed one. So each round gets an expected loss, the player's own **mean points lost in the same mode, map family and pace**.

If that cell has fewer than 30 rounds it widens, one step at a time: mode + family, then family only, then all rounds. The label says which level was used ("usual for Duels on world maps at short time limits", "usual for world maps", "usual overall"), so the comparison is always stated.

A round's **excess** is its points lost minus its expected loss. Excess, not raw loss, is what ranks findings. This removes the trap where the hardest maps simply dominate every list.

### 3. Country or region level

Whether a mistake is about a country or a region depends on how much data there is. In the rounds being looked at, a country is split into its first-level regions when it has **at least 100 rounds, more than one region, and at least 15 rounds per region on average**. Otherwise it is treated as one place.

The guess is placed at the same level as the answer: a guess in the right country is compared region to region only when the country is at region level. So "Queensland guessed as New South Wales" appears for a player with many Australian rounds, while a player with ten Australian rounds sees Australia as a whole.

### 4. Places and mix-ups

For any set of rounds, `measure` gives: right-country and right-region rates, mean and median points lost, median distance, expected loss, mean excess with its standard error, the wrong answers ranked, and the count of **near misses** (wrong place, guess within 150 km, usually just over a border), counted apart rather than hidden.

- **Places** group rounds by answer place.
- **Mix-ups** group rounds by the pair *answer → guess*, with how often it happens out of all rounds in that answer place and the points it cost. "No guess" is its own answer.
- In **Duels** a round is *gettable* when the opponent got the country right and the player did not.

### 5. Findings

A **place** becomes a finding only when all of these hold:

- at least 10 rounds;
- at least 250 more points lost per round than the player's usual for those rounds;
- that excess at least 2 standard errors above zero.

A **mix-up** becomes a finding with at least 3 rounds and a positive total excess.

Candidates are ranked by total excess (points lost above usual). At most 2 findings concern the same answer place and, in a first pass, at most 6 the same country, so one large country cannot fill the list; a second pass fills any remaining slots. The list holds up to 12.

### 6. Do findings hold up across splits?

A finding can be true overall and still be driven by one context. Each chosen finding is re-tested across four splits: **pace**, **map family**, **movement** and **recency** (last 30 days vs older). For each split, the value that stands out most from the rest (largest z) is reported only if:

- both sides have at least 15 rounds;
- the difference is at least 400 points per round (places, on excess) or 8 percentage points (mix-ups, on the rate of that mix-up);
- and it is at least 2 standard errors (Welch-style for points, pooled two-proportion for rates).

A finding with no split listed holds across the contexts that have enough data. A finding with a split says where it happens, for example "Pace: +1,150 per round at short time limits (40 rounds) vs +210 at longer time limits (85)". Splits that do not pass are not shown at all, so the page does not invent patterns from small samples.

### 7. Nearby rounds

Places are boxes drawn by people; a spot is where you actually were. `nearby` takes the **k nearest past rounds (25 by default) within 300 km** of a point, by great-circle distance, and measures them like any other set. It compares regions only when all those rounds are in the same region-level country; across borders it compares countries, so the hit rate and the wrong answers stay consistent. `roundInsight` combines the place and the nearby rounds for a single round, in the same mode, leaving that round out.

### What it does not do

The stats show evidence and round counts. They never say what to study, and the thresholds are deliberately loose so that a finding is a pointer to rounds worth looking at, not a verdict.

## Polite API use

The script reads the same data the GeoGuessr website reads when you open your activity, and treats the API as a shared resource:

- **Only the endpoints listed in the [README](../README.md#what-it-reads-from-geoguessr).** No search, no other players, no scraping of pages.
- **One request at a time**, with a pause (400 ms by default) between requests.
- **HTTP 429** stops loading at once and reports when to retry: the `Retry-After` header, or 60 seconds.
- **HTTP 401** stops with a "please sign in" message; the script never handles passwords or tokens. Requests use `credentials: 'include'` so the browser sends the existing session cookie.
- **Incremental.** Progress is saved after each step. A closed tab resumes; a later load reads the feed until it meets known games and fetches only new ones. Rows are add-only.
- **Static data from a CDN, once.** Boundary files come from jsDelivr pinned to the release tag, and are cached in IndexedDB after the first download. Regions are only downloaded when needed.
- **User-initiated.** Nothing is requested until the player clicks **Load my history**.

## Never during a round

This is a hard rule, enforced in the shell rather than trusted to the UI:

- The button is not shown on game routes: `/game/`, `/challenge/`, `/duels/`, `/team-duels/`, `/battle-royale/`, `/live-challenge/`, `/party`, `/multiplayer`, `/competitive-streak` and a few more, with or without a locale prefix. As a fallback for routes not on that list, a guess map or panorama on the page also counts as a game.
- GeoGuessr is a single-page app, so the shell wraps `history.pushState` and `replaceState`, listens to `popstate`, and also polls the path every 500 ms (some userscript managers run the script in a sandbox that does not see the page's own `pushState`).
- When a game opens, the overlay closes, the app unmounts and the `AbortController` behind loading aborts the in-flight request. Loading cannot start on a game page.

## Testing

```bash
npm test
```

Node's built-in test runner, no dependencies:

- **Stats core**: rows in the documented format go through `prepare`, `findings` and friends.
- **Data modules**: history paging, 429/401 handling, resuming, Duels guess selection and point-in-polygon, all against **synthetic fixtures** under `tests/fixtures/` (invented tokens and coordinates; no real account data in the repository).
- **App logic**: filters, search, trends, progress text, exports and the map's helpers, as pure functions.
- **App rendering** (`tests/app-render.test.js`): mounts the real `app/app.js` on a small test DOM (`tests/helpers/dom.js`) with the in-memory store and the sample rows. It opens every tab, filters rounds, deletes the data, and runs the real history loader into the Loading screen, including a 429. Layout, CSS and the canvas map are not covered; those are checked by eye in the demo.
- **Shell** (`tests/userscript-main.test.js`): loads `userscript/main.js` in a `vm` context with a small fake DOM and fake modules, and checks the route rules, that a game route via `pushState` or `popstate` closes the overlay and aborts loading, Escape, the Shadow DOM and CSS, and that boundaries are fetched once (with a plain cookie-less `fetch` when there is no manager API) and then read from the store.
- **Build** (`tests/build.test.js`): contract order, header, deterministic output, clear errors for missing modules, and the bundle passing `node --check`. The static server is tested for path traversal.

Node has no IndexedDB, so the IndexedDB store tests are skipped, in CI too. The same tests run against the in-memory store with the same API; the IndexedDB version was checked by hand in a browser.

CI (GitHub Actions, Node 22) runs the tests, builds, checks the bundle, rebuilds and compares the bytes.

## Interview questions

**Why a userscript and not a browser extension or a website?**
A website would need the player's GeoGuessr session, which means a server handling cookies. An extension needs store review per browser. A userscript runs on geoguessr.com with the player's own session, works in every major browser through one manager, and its whole source is readable in one file. No server means no data to protect.

**How do you keep a UI inside someone else's single-page app from breaking, or breaking it?**
Shadow DOM for style isolation both ways, one fixed `ms-` prefix for classes, no global listeners except Escape while open, and a host interface so the app never touches the page or the network itself. Navigation is detected three ways because a sandboxed userscript cannot always see the page's `pushState`.

**Why compare with the player's own baseline instead of raw points?**
Raw points mostly measure which maps you play. Excess over your own mean in the same mode, map family and pace isolates the places that are hard *for you*. The baseline widens in documented steps when a context is too small, and says which level it used.

**How do you avoid reporting noise?**
Minimum round counts, a minimum effect size and a two-standard-error test for every finding and every split. Splits are only shown when they pass, and every number has its round count and the round ids behind it.

**Why decide region vs country from the data?**
Splitting a country into regions with ten rounds gives ten tiny, noisy places. The rule (100 rounds, at least 15 per region on average) moves to regions only when there is enough data for region-level mistakes to mean something.

**How is the API used responsibly?**
User-initiated, one request at a time with a pause, stop on 429 with `Retry-After`, resume from saved progress, read only new games later, and static files from a CDN cached after the first download.

**How is the build reproducible, and why does it matter?**
Sorted inputs, LF line endings, no timestamps, the version from `package.json`. Anyone can rebuild the release and get the same bytes, which is how a user can trust that the installed script is the reviewed source.

**What would you do next?**
Confidence intervals in the UI, an import of the Meridian extension's own round history, and a check on whether border near-misses drive a mix-up.
