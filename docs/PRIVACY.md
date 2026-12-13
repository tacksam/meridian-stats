# Privacy

Meridian Stats has no server. It runs as a userscript in your browser, on geoguessr.com, and stores what it reads in your browser. This page lists exactly what it reads, keeps and sends.

## What it reads

With your existing GeoGuessr sign-in (the browser sends your cookies, as it does for the site itself), and only when you click **Load my history**:

| Request | What is used |
| --- | --- |
| `GET https://www.geoguessr.com/api/v3/profiles` | Your account id, held in memory while loading, to pick your own guesses in Duels. Never stored. |
| `GET https://www.geoguessr.com/api/v4/feed/private` | The list of games you played (game tokens, game mode). |
| `GET https://www.geoguessr.com/api/v3/games/{token}` | The rounds of a classic game. |
| `GET https://www.geoguessr.com/api/v3/challenges/{token}/game` | Your own game in a challenge. |
| `GET https://game-server.geoguessr.com/api/duels/{id}` | The rounds of a solo Duel. |

And, without any cookies or personal data, public files from jsDelivr (a CDN serving this repository):

| Request | Why |
| --- | --- |
| `GET https://cdn.jsdelivr.net/gh/tacksam/meridian-stats@<version>/data/countries.geojson` | Country outlines, to name the country of a pin. |
| `GET https://cdn.jsdelivr.net/gh/tacksam/meridian-stats@<version>/data/regions.geojson` | Region outlines, loaded only when needed. |
| `GET https://cdn.jsdelivr.net/gh/tacksam/meridian-stats@<version>/demo/sample-rounds.json` | Only if you choose **Try with sample data**. |

jsDelivr sees your IP address and browser, like any website you load a file from. The boundary files are downloaded once and then kept in your browser.

Nothing is read while a round is in progress: opening a game page stops loading.

## What it keeps

In your browser's IndexedDB for geoguessr.com (database `meridian-stats`):

- one record per round you played: the answer and guess coordinates, countries and regions, score, distance, map id and name, game rules, time, and for Duels your opponent's guessed country, score and distance. The full list of fields is in [data-format.md](data-format.md);
- loading progress, so a closed tab can resume;
- the cached boundary files.

It does **not** keep your account id, nickname, email, avatar, opponents' names or ids, or any GeoGuessr cookie or token.

## What it sends

Nothing. There is no Meridian server, no analytics, no error reporting and no tracking. The only network requests are the ones listed above. The source is short and public, so this can be checked: all requests go through `userscript/main.js` (the host) and `core/history.js`.

## Export and deletion

- **Rounds → Export JSON / CSV** saves a copy of your rounds as a file on your computer. What you do with it is up to you.
- **Settings → Delete my data** deletes the database, including the cached boundaries.
- Uninstalling the userscript stops it from running; clearing geoguessr.com's site data in your browser also removes the database.

## Changes

Any change to the requests above will be listed in the release notes and on this page.
