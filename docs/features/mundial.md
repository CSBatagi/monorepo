# Batak Mundial (archived season)

Batak Mundial ended on 2026-12-28. The active season is
[Batak Mundial Sezon 2](mundial-sezon-2.md), which shares this code and format with its
own config, draw and results. `/mundial` stays available read-only for the draw;
its groups, matches and bracket keep working.

Batak Mundial follows Superliga. Pots are seeded from the final Superliga
standings (1-4 → pot 1, 5-8 → pot 2, …), a draw places one player from each pot
in each of four groups, and the top two eligible players in each group reach the
knockout bracket. There is no promotion or relegation. Night scoring is
identical to Superliga (`src/lib/superliga.ts`).

Page: `/mundial` (`frontend-nextjs/src/app/mundial/`). Tabs: **Kura**, **Gruplar**,
**Maçlar ve Sonuçlar**, **Eleme Tablosu**, **Format**, plus the admin tabs shared with Superliga
(**Kaptan Atama**, **Eksik Maç Ekle**, **Manuel Gece**). A tab can be linked
directly with `?sekme=kura|gruplar|maclar|eleme|format`.

## Public match results

**Maçlar ve Sonuçlar** (`/mundial?sekme=maclar`) lists season nights newest
first, including dates known only through captain assignments or manual entries.
Everyone viewing Mundial can see both captains, map scores, source (demo,
added map or manual night), expandable rosters and per-player map points.
Filters show all nights, counted nights or excluded nights.

Night inclusion follows the group standings' exact `datesIncluded` list,
independently of the historical-night slider on **Gruplar**. Missing captains,
missing results/rosters and nights after the group-stage limit are labelled.
The shared `getSuperligaMatchResults()` helper supplies both scoring and the
audit, including exclusion reasons for casual third maps, duplicate overrides,
manual nights superseded by demos and invalid scores. Loading/read failures
are shown explicitly so missing live data is not presented as an exclusion.
Maps absent from every source cannot be inferred; the tab asks players to
report a played map if it is missing from the list.

## Configuration

`frontend-nextjs/public/data/mundial_config.json` (static, registered in `dataReader.ts`):

- `seasonStart`: first scored night (inclusive). Superliga's `seasonEnd` in
  `superliga_config.json` is the day before, so a night never counts in both.
- `seasonEnd`: last night (inclusive); set because the season is archived.
- `groupStageLength`: number of scored nights in the group stage. Later nights
  (knockout matches) do not change group standings.
- `pots`: Steam IDs per pot, in seeding order.
- `tentative`: players whose participation is decided on the Kura tab just before
  the draw (the draw button stays disabled until each one is answered).
- `wildcards`: the group that receives one of these players is labelled
  "ölüm grubu".
- `drawOperators`: Steam IDs that may start and drive the draw in addition to
  admins.
- `knockoutPairings`: optional quarter-final pairings set by the organizers,
  `{ "qf2": [steamId, steamId], … }`. A listed slot uses these two players
  instead of its seeds; other slots keep the seeded pairing.

## Draw (kura)

The draw is live and click-driven. Nothing is drawn in advance.

- **Who can drive it:** Steam admins (`steam_members.is_admin`) plus the Steam IDs
  in `drawOperators` in the config (Uncle Iroh). `src/lib/mundialServer.ts`
  checks this server-side in the `/api/live/<season>` proxy for `draw-start`,
  `draw-next` and `draw-reset`. The page asks `/api/mundial/operator` only to
  decide which buttons to show. The acting user's name comes from the verified
  session.
- **Kura Törenini Başlat** (`POST /live/mundial/draw-start`) opens the ceremony
  with the pots fixed (including the tentative player's yes/no answer) and no
  balls drawn. A second start returns 409 until **Kurayı sıfırla**, which also
  clears knockout results.
- **Each click opens one ball** (`POST /live/mundial/draw-next`,
  `backend/mundialDraw.js advanceDraw`, `crypto.randomInt`). First comes a player
  ball from the current pot, then that player's group ball, drawn from the groups
  that do not yet have a player from that pot. Pots are emptied in order. 20
  players take 40 clicks. Space, Enter and → also open the next ball.
- The request carries the number of balls the client has seen (`cursor`). The
  server locks the row (`SELECT … FOR UPDATE`), so if two operators click at the
  same time only one ball opens and the other gets 409.
- The stored state holds only opened balls, so the page data never reveals a
  result early.
- Viewers poll every 2 s. Each new ball shakes for 1.4 s on every screen, then
  opens. A page opened mid-draw shows the current state and is switched to the
  Kura tab.
- **Prova kura** is a local, click-driven rehearsal that is never saved.
  **Töreni tekrar izle** replays a finished draw locally, one ball every few
  seconds.
- Groups and the bracket use the draw only after the last ball is open.

## Storage

Table `mundial_state (key, value JSONB)`, live-version key `mundial`:

- `draw`: pots, groups and the balls opened so far (`steps`, each with who opened it and when; `completedAt` after the last ball).
- `ko:<slot>`: knockout result for `qf1..qf4`, `sf1`, `sf2`, `final` (the two
  players, the winner, an optional score and date). Deleting a result also deletes
  the results that depend on it (`qf1` → `sf1`, `final`).

Captains, missing-map overrides and manual nights reuse the Superliga tables.
They are keyed by date, and each season reads only its own date range.

## Bracket

Players qualify by appearing on at least five counted group-stage nights and
serving as captain on at least one of those nights. Each night counts once.
The two highest-ranked eligible players in each group receive its seeds.
Group standings retain their scoring order. If fewer than two players in a
group qualify, the unfilled seeds stay vacant.

QF1 A1–B2, QF2 C1–D2, QF3 B1–A2, QF4 D1–C2; SF1 = QF1/QF2 winners, SF2 = QF3/QF4
winners. The two qualifiers from the same group can meet only in the final.
Until the group stage is complete, the bracket shows the current standings as
provisional. A saved result keeps the pairing that was saved with it.

2026 season change: the organizers re-paired QF2 as eskisigibi (C1)–bobinaj
(D1) and QF4 as wormik (D2)–HiLLbili (C2) through `knockoutPairings`. Each
player keeps the seed label of their group position. Same-group players
still meet only in the final.

## Archive

Previous formats (Batak Mundial, Superliga, Token Wars, All-Stars, Domination) are removed from
the home pages and main navigation. Their pages still work and are listed at
`/arsiv` (`src/lib/archivedFormats.ts`). Each shows `ArchivedFormatBanner`.
Superliga reads its own date range from static stats history, so a later global
season change does not empty it.

## Next season

See [`mundial-sezon-2.md`](mundial-sezon-2.md#next-season).
