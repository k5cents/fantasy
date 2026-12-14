# gaa-data

Writes the JSON the site reads. Runs as PID 1 in a loop rather than under cron
or a systemd timer, because the cadence depends on the data: poll fast only
while games are running, stop once everything is final, sleep overnight, back
off when ESPN is unhappy. A per-minute timer would pay R's startup 1,440 times
a day to re-derive that same decision and would discard the in-process caches
between runs.

| File | Source | Cadence |
|---|---|---|
| `status.json` | derived | every pass |
| `live.json` | `live_scoring(yetToPlay, bonusWin)`, plus `winProbability` from a second `mMatchupScore` call | every pass in a game window, hourly otherwise |
| `players.json` | `players.R`: every roster entry's slot, position, pre-game projection, points, stat line, injury status and share of his game left, from `mMatchupScore`+`mLiveScoring` and the NFL scoreboard. Bench and IR are `slot: "BE"` | with `live.json` |
| `ahead.json` | `ahead.R`: for next week, and from the last regular-season week every playoff week still to come, the best lineup each roster could field by ESPN's projections for it, one row per starter, from `mRoster` and the NFL scoreboard | every 3 hours, and whenever the week turns |
| `games.json` | the same NFL scoreboard call: each game's teams, score, clock, network, and who has the ball | with `live.json` |
| `log/<season>-w<NN>-{players,games,teams,lines}.csv` | the same pass, appended only where a row changed | with `live.json` |
| `scores.json` | `tidy_scores(useMatchup = FALSE)` | hourly |
| `standings.json` | `league_standings()` | hourly |
| `sim.json` | `league_simulation()` | hourly |
| `odds.json` | `sim.json`, appended whenever ESPN's odds change | with `sim.json` |
| `schedule.json` | `tidy_schedule()` | daily |
| `lineups.json` | box scores via `lineups.R`: actual, optimal and autopilot per team-week | as each week completes, then daily |
| `positions.json` | the same box scores via `positions.R`: points by position among starters, per team-week | as each week completes, then daily |

## trade.R — the other container

The same image runs a second container, `gaa-trade`, with `trade.R` as its
entrypoint: `fflr::evaluate_trade()` over HTTP for the `/trade/` page, on two
GET routes that gaa-web's Caddy proxies at `/api/*`.

| Route | Returns |
|---|---|
| `/api/trade/rosters` | every rostered player, owner abbrevs, this week's projection; plus `season`, `week`, `restThrough`, `deadline` |
| `/api/trade/evaluate?team=KIER&give=1,2&receive=3&span=…&baseline=…` | `evaluate_trade()`'s rows, crosswalked, with its warnings |

`span` is `week`, `next4`, `rest`, or `played` (hindsight: actual points for
the weeks before the one in play, rosters as they stood). `baseline` is the
waiver stand-in's rank, `0`-`3`, `0` for rosters only; `played` forces `0`,
since a stand-in scored on actual points is perfect foresight.

It writes nothing and mounts nothing. Rosters and evaluations are cached for
five minutes in-process; cache misses are capped at 30 per ten minutes, since
each one costs ESPN a request per week scored. It is single-threaded, so a
rest-of-season evaluation holds up any other request behind it: ~12 s on the Pi before the waiver baseline,
15 s on the Pi with it (measured 2026-09-22; ~7.5 s on the Mac). A
single week is ~2.5 s, hindsight ~3 s.
`fflr`'s own errors -- a player no longer on the roster -- come back as a 422
with the message intact, for the page to explain.

Locally, `make trade` serves `_site/` from the same process, so the page and
its API share an origin as they do behind Caddy.

## Environment

| Variable | Default | Notes |
|---|---|---|
| `FFL_LEAGUE_ID` | `252353` | public league; no cookie needed |
| `OUT_DIR` | `/srv/data` | bind-mounted to `~/services/gaa/data` |
| `TZ` | `America/New_York` | must be a zone name, never a fixed offset |
| `MIN_INTERVAL` | `3` | seconds between outbound calls |
| `ONCE` | unset | set to run a single pass and exit |
| `PORT` | `8771` | `trade.R` only |
| `SITE_DIR` | unset | `trade.R` only: also serve this directory, for local previews |

## Behaviour worth knowing

- **Nothing is overwritten on failure.** The previous file stays, so the site
  shows the last good numbers rather than an error. After three consecutive
  failures `status.json` flips to `stale` and Uptime Kuma alerts.
- **A zero-row result counts as a failure.** `league_simulation()` and
  `live_scoring()` both return an empty frame before the draft, so without this
  August would overwrite good files with empty ones.
- **`odds.json` is the one file that can't be rebuilt.** ESPN serves only its
  latest simulation, so the playoff-odds trend is recorded as it happens and
  kept across seasons. An unreadable `odds.json` is left in place rather than
  restarted; back it up before touching `data/` on the Pi.
- **`log/` can't be rebuilt either.** ESPN keeps a player's projection and his
  final score but nothing of the game in between, so the in-game record --
  every roster entry, every game clock, every team total and win probability,
  written whenever one changes -- exists only from 2026-10-05 on. Four CSVs a
  week, a few hundred KB; `players` and `teams` hold their last value until
  the next row, and `games` gives the clock to join on by `taken`. `lines` is
  each player's box-score line ("19 car, 107 yds"), from 2026-12-04, kept
  apart because a file's columns are fixed by its header. `/matchup/` reads
  all four straight off `/data/log/`, so they are no longer write-only: a
  change to a column there is a change to that page. It rides the
  same nightly backup as the rest of `data/`.
- **Writes are atomic** (temp file plus rename). Without that the web container
  eventually serves a half-written file to a polling browser.
- **ESPN's win probability costs a second request.** The number FantasyCast
  shows rides on `mMatchupScore` alone; `mScoreboard`, which `live_scoring()`
  asks for, does not carry it at any size. So `live.json` is two calls, not
  one — the extra 272 KB only while a game window is open. If ESPN drops the
  field the column falls back to a simulation in the page and the scoreboard
  is written regardless.
- **`updated` is a heartbeat; `changed` is news.** `status.json` is rewritten
  every pass, so `updated` moves every five minutes with nothing behind it.
  The site header needs the other thing, and gets it from `changed` -- the
  newest mtime under `OUT_DIR`, so it survives a restart of the container and
  no future writer has to remember to report itself.
- **`nextDue` is where the header's countdown comes from.** Written from the
  same `next_delay()` the loop is about to sleep on, so the page never carries
  a second copy of the cadence table to drift from this one. An estimate: a
  slow pass pushes it out, and `ONCE=1` never comes back at all.
- **`ffl_info()` is never called from the loop body** — it is a live request.
  It's cached for six hours; every other response already carries `seasonId`
  and `scoringPeriodId`.
- **`seasonId` is passed explicitly everywhere.** `ffl_api()`'s default is a
  hard-coded year that goes silently wrong each September.

## Locally

    make refresh     # one pass into ./data
    make serve       # preview, with ./data copied into _site/data
