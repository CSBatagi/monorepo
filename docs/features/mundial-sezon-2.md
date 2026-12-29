# Batak Mundial Sezon 2 (active season)

Batak Mundial Sezon 2 follows Batak Mundial and keeps its format: pots, a live draw
into four groups, a 15-night group stage and an eight-player knockout. The one
rule change is the captain bonus. Everything not listed here works as described
in [`mundial.md`](mundial.md).

Page: `/mundial-sezon-2`. Config: `frontend-nextjs/public/data/mundial_sezon_2_config.json`.

## Scoring

- Each map won: 15 points + round difference.
- Overtime loss: +5 per overtime series, at most 3 series.
- Captain bonus per night (`scoring.captainBonus`): winner **+25**, loser
  **+15**, draw **+20** each. Batak Mundial and Superliga keep the flat +5.

`captainBonus` is either a number (flat) or `{ "win", "draw", "loss" }`. The
night's result compares maps won, not round difference, so 1-1 is a draw. Only
maps that count for the standings are compared (demo, added maps, manual nights;
not casual third maps). The captain's side on each map comes from the rosters,
so swapped sides and a captain sitting out one map are handled
(`getCaptainNightResult()` in `src/lib/superliga.ts`).

## Pots

Seeded from Batak Mundial's night averages: 1-4 → pot 1, 5-8 → pot 2, and so
on. Players with fewer than five nights are in the last pot. All 20 players are
confirmed, so there are no `tentative` or `wildcards` entries.

## Season boundary

`seasonStart` is 2026-12-29 and Batak Mundial's `seasonEnd` is 2026-12-28. Keep
them adjacent and non-overlapping, because both seasons read the same captain,
missing-map and manual-night tables by date.

## How cup seasons are separated

`src/lib/cupSeasons.ts` lists the seasons that share this format, with their
name, texts, config file and `archived` flag. `CUP_SEASONS` in
`backend/liveRoutes.js` maps each slug to its own table and live-version key:

| Season | Routes | Table | Version key |
| --- | --- | --- | --- |
| Batak Mundial | `/live/mundial` | `mundial_state` | `mundial` |
| Batak Mundial Sezon 2 | `/live/mundial-sezon-2` | `kaptan_i_batak_state` | `kaptan_i_batak` |

The season launched as "Kaptan-ı Batak" and was renamed the same day. Its table
and version key keep the old name so no stored draw is lost, and `/kaptan-i-batak`
redirects to the new page (`next.config.ts`).

The frontend proxy rejects draw actions for archived seasons, so an old draw
cannot be reset by accident. Knockout results stay editable for corrections.

## Next season

1. Add the season to `cupSeasons.ts`, `CUP_SEASONS`, the table and version-key
   migrations in `backend/index.js`, and `dataReader.ts`.
2. Add its config, page and two API route files (copy the `mundial-sezon-2` ones).
3. Set `seasonEnd` and `archived: true` for this season, then update
   `ACTIVE_SEASON` and the archive list in `src/lib/archivedFormats.ts`.
