# Meridian Stats

**See where and why you lose points in GeoGuessr, from your own game history.**

Meridian Stats is a free, open-source userscript. It reads the games you have already played on geoguessr.com, saves the rounds in your browser, and shows which countries and regions cost you the most points compared with your own usual result, which places you mix up, and whether a weakness holds everywhere or only at short time limits, on certain maps or recently.

Everything runs in your browser. There is no server, no account and no analytics: your history never leaves your computer.

> [!NOTE]
> Meridian Stats never runs during a round. The button is hidden on every game page, and opening a game closes the window and stops any loading. It looks back at games you finished; it does not help you find a location while you play.

## Screenshots

Taken from the demo, with sample data from an invented player.

| Overview | Mistakes | Rounds |
| --- | --- | --- |
| [![Overview: average score, right-country rate, weakest and best places, and a trend over time](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Mistakes: a map of Australia coloured by points lost against usual, with ranked mix-ups below](docs/screenshots/mistakes.png)](docs/screenshots/mistakes.png) | [![Rounds: a searchable table of rounds with answer, guess, distance and score](docs/screenshots/rounds.png)](docs/screenshots/rounds.png) |

## Install in 3 steps

Works the same in Firefox and Chrome. To use it with Meridian Map Tools, see [the simple setup](https://github.com/tacksam/meridian-map-tools/blob/main/SETUP.md).

1. Install a userscript manager: [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/) (Chrome, Firefox, Edge, Safari).
2. Open the latest [`meridian-stats.user.js`](https://github.com/tacksam/meridian-stats/releases/latest/download/meridian-stats.user.js) and click **Install**.
3. Go to [geoguessr.com](https://www.geoguessr.com/) while signed in, click the small **Meridian** button in the bottom-left corner, and choose **Load my history**.

The first load reads your games one at a time, so a long history can take a while. You can close the window at any time; the next load picks up where it stopped and later loads only read new games. To look around first, choose **Try with sample data**.

## What you get

- **Overview**: average score, right-country rate and median distance, your weakest and best places against your usual, and a trend over time, for all modes or one.
- **Mistakes**: filter by game mode, map type, time limit and period. See a map of where you lose points, the places that cost you more than your own usual, and the mix-ups (answer → what you guessed) ranked by points lost. Each one shows its round count and the splits that change it.
- **Rounds**: every round, searchable, with a link to view the location on Google Maps, and **Export JSON / CSV**.
- **Settings**: delete all stored data.

Every number comes with how many rounds it is based on, and you can open those rounds. Meridian Stats shows evidence; it does not tell you what to practise.

## Privacy

- Your rounds are stored only in your browser's IndexedDB, on geoguessr.com's origin.
- The script talks only to GeoGuessr (with your own signed-in session, the same requests the site makes) and to jsDelivr (to download public country and region outlines). Nothing is sent anywhere else.
- No player ids, names, emails or avatars are stored. Your account id is used in memory only, to tell your guess from your opponent's in Duels.
- **Settings → Delete my data** removes everything. Uninstalling the script and clearing the site data does too.

Details: [docs/PRIVACY.md](docs/PRIVACY.md).

## What it reads from GeoGuessr

Only these endpoints, one request at a time with a pause in between:

| Request | Why |
| --- | --- |
| `GET /api/v3/profiles` | Your own id, to pick your guesses in Duels. Kept in memory only. |
| `GET /api/v4/feed/private?count=50&paginationToken=…` | Your activity feed: which games you played. |
| `GET /api/v3/games/{token}` | Rounds of a classic game. |
| `GET /api/v3/challenges/{token}/game` | Your own game in a challenge. |
| `GET https://game-server.geoguessr.com/api/duels/{id}` | Rounds of a solo Duel. |

Supported: classic standard games, challenges and solo Duels. Other modes are skipped. If GeoGuessr asks to slow down (HTTP 429), loading pauses and tells you when to try again. See [How it works](docs/HOW-IT-WORKS.md#polite-api-use).

## FAQ

**Is this allowed?** It reads your own finished games through the same requests the GeoGuessr site makes when you open your activity, slowly and one at a time. It adds nothing to the game page and does nothing during a round. Use it at your own discretion; it is not affiliated with GeoGuessr.

**Why is the first load slow?** Each game is one request, and the script waits between requests on purpose. Hundreds of games take minutes; you can close the window and resume later.

**Why don't I see party, Battle Royale or team games?** Only classic standard games, challenges and solo Duels have the per-round data the stats need.

**Are missed rounds counted?** In classic games, yes, as 0 points. In Duels, a round where GeoGuessr has no guess from you has no score to read, so it is left out. Your Duel averages can look slightly better than your games did.

**Where do region names come from?** From [Natural Earth](https://www.naturalearthdata.com/) first-level boundaries, looked up in your browser. Borders are simplified, so a pin within a few hundred metres of a border can land on the other side.

**Does it work on mobile?** On any browser that runs a userscript manager (for example Firefox for Android with Violentmonkey).

**Can I move my data to another browser?** Export JSON from the Rounds tab. The format is documented in [docs/data-format.md](docs/data-format.md).

**I found a wrong number.** Please open an issue with the exported rounds that reproduce it (remove anything you don't want to share).

## Building from source

Requirements: Node 22. There are no dependencies to install.

```bash
npm test
```

```bash
npm run build
```

`npm run build` writes `dist/meridian-stats.user.js`: the userscript header, the MIT licence, then every module in a fixed order. The build is deterministic, so CI rebuilds it and checks the bytes are identical. During development, `node scripts/build.js --allow-missing` builds even when some modules are not there yet.

```bash
npm run demo
```

`npm run demo` serves the repository at <http://localhost:8787/demo/>, where the app runs on synthetic sample data without GeoGuessr.

Project layout:

| Folder | What |
| --- | --- |
| `core/` | Data: history loader, row builder, boundary resolver, IndexedDB store, and `stats-core.js` (the statistics). |
| `app/` | The interface, rendered into a Shadow DOM. |
| `userscript/` | The shell: button, overlay, routes, and the host that wires the app to GeoGuessr and the store. |
| `scripts/` | Build and the local static server. |
| `data/` | Country and region boundaries (Natural Earth). |
| `docs/` | [How it works](docs/HOW-IT-WORKS.md), [privacy](docs/PRIVACY.md), [module contracts](docs/CONTRACTS.md), [row format](docs/data-format.md). |

## Credits

- Country and region boundaries: [Natural Earth](https://www.naturalearthdata.com/), public domain. See [data/NOTICE.md](data/NOTICE.md).
- Boundary files are served by [jsDelivr](https://www.jsdelivr.com/) from this repository.
- The statistics core comes from Meridian, the author's GeoGuessr review extension.

Meridian Stats is not affiliated with or endorsed by GeoGuessr AB.

## Licence

[MIT](LICENSE)
