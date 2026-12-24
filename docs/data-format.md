# Round format (schema 1)

Every module passes rounds around in this one shape. `core/rows.js` builds them from GeoGuessr's API, `core/store.js` saves them, `core/stats-core.js` and the app read them, and **Export** writes them unchanged as JSON (CSV uses the same field names, flattened with dots: `actualCoordinates.lat`).

One row is **one round as the player played it**.

| Field | Type | Notes |
| --- | --- | --- |
| `schema` | `1` | Format version. Bump only with a migration in `core/store.js`. |
| `id` | string | `"<gameId>_<roundNumber>"`. Unique; the store key. |
| `gameId` | string | Classic/challenge game token, or Duel game id. |
| `roundNumber` | integer ≥ 1 | |
| `kind` | `"classic"` \| `"challenge"` \| `"duel"` | How the game was found in the feed. |
| `mode` | `"standard"` \| `"duel"` | What `stats-core` reads (`modeOf`: `duel` → Duels, anything else → singleplayer). |
| `mapId` | string \| null | GeoGuessr map id or slug. Never a game id. |
| `mapName` | string \| null | Map title as GeoGuessr shows it. |
| `rules` | object \| null | `{forbidMoving, forbidRotating, forbidZooming, timeLimit}`; booleans and seconds (0 = no limit). Missing keys are left out, not guessed. |
| `actualCoordinates` | `{lat, lng}` | The answer. Rows without it are not stored. |
| `guessedCoordinates` | `{lat, lng}` \| null | null when there was no guess. |
| `actualCode` | string | ISO 3166-1 alpha-2, upper case (`"AU"`). GeoGuessr's code when it gives one, otherwise from the boundaries. Required. |
| `guessedCode` | string | `""` when no guess or the pin is outside every country. |
| `actualRegion` / `guessedRegion` | string | First-level region name from `data/regions.geojson` (`"Queensland"`), `""` when unknown. |
| `distance` | number \| null | Metres. GeoGuessr's reported distance; computed from the two points when it is missing. |
| `score` | integer 0–5000 | Points for the round. |
| `scoreObserved` | `true` | Always true for history rows (the score came from GeoGuessr). |
| `noGuess` | boolean | Timed out or skipped without a pin. |
| `playedAt` | number \| null | Round start, ms since 1970. |
| `timeSpentMs` | number \| null | Time to guess. |
| `panoramaId`, `heading`, `pitch`, `zoom` | as given \| null | For the "view location" link. |
| `challengeId` | string \| null | Set for `kind: "challenge"`. |
| `damage` | number | Duels: your score minus the opponent's (can be negative). 0 otherwise. |
| `opponent` | object \| absent | Duels: `{countryCode, score, distance}` for the opponent's guess when known. |
| `source` | `"history"` \| `"sample"` \| `"import"` | Where the row came from. |

Rules for builders:
- Never invent a value. Unknown is `null` or `""` as above.
- A row needs `id`, `actualCoordinates`, `actualCode` and a numeric `score`; otherwise it is dropped (counted as skipped).
- A Duel round with no guess entry for the player has no score, so it is dropped. A Classic round that timed out has a score of 0, so it is kept with `noGuess: true`.
- Rows are **add-only**: a row already in the store is never overwritten.
- No account data goes in a row: no player id, nickname, email or avatar. The viewer's id is only used in memory to pick their own guesses in Duels.

`stats-core.prepare(rows)` accepts these rows directly.
