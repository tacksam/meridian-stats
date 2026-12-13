# Test fixtures

Synthetic GeoGuessr payloads for the `core/` tests. Every token, id, player id and
coordinate here is invented; nothing comes from a real account.

- `classic-game.json`: `GET /api/v3/games/{token}`. Rounds: normal, timed out without a
  guess, missing answer coordinates (dropped), missing score (dropped), pin far out at sea.
- `challenge-game.json`: `GET /api/v3/challenges/{token}/game`. Map and rules under
  `gameOptions` / `movementOptions`; a round inside Lesotho (a hole in South Africa).
- `duel-game.json`: `GET game-server /api/duels/{id}`. The viewer is `viewer-0001`; round 3
  has no guess from the viewer (dropped).
- `feed-page-1.json`, `feed-page-2.json`: `GET /api/v4/feed/private`, with a grouped entry
  (type 7, JSON-string payload), ignored modes and a duplicate.
- `fake-geoguessr.js`: an in-memory GeoGuessr for `core/history.js` tests.
