# GAA

The static site for a fantasy football league (ESPN league 252353, 2015–), at
**fantasy.k5cents.com**. Built by CI, pulled by a Pi (`k5aux`). Charts
are Observable Plot drawn client-side from JSON; nothing renders on the Pi, and
the site never needs rebuilding to show new numbers — a small R container
rewrites `/data/` on a schedule and pages fetch it at view time.

`README.md` has the deployment diagram and the ESPN-snapshot history.

## Layout

```
pages/*.html       page bodies, with a leading <!--meta --> block
templates/         the shared page shell
assets/gaa.css     the whole design system
assets/app.js      shared runtime, imported by every page script
assets/p-*.js      one module per page
assets/sim.js      the week's simulation, shared by /live/ and /matchup/
static/            copied verbatim to the site root: fonts/, lib/, archive/
data/              current-season JSON (gitignored; the Pi's copy is live)
updater/           the R image: update.R writes /data/, trade.R serves /api/
R/build-site.R     pages + shell -> _site/   (base R, no toolchain)
R/bake-*.R         k5 package / raw snapshots -> static/archive/*.json
R/fantasycast.R    scores ESPN's win% and ours -> static/archive/fantasycast.json
raw/espn/          verbatim ESPN payloads, the player-level backup
raw/legacy/        2017-18 box scores with benches, from the old R repo (unused)
raw/nfl/           NFL kickoff times, 2018- (R/snapshot-kickoffs.R)
deploy/            compose.yml, Caddyfile, pull.sh (the site deploy), DNS notes
```

## Commands

```
make render     # build _site/
make check      # what CI runs: parse R, build, link modules, check links/JSON
make serve      # render, then serve _site/ at :8899
make trade      # render, then serve _site/ AND /api/ at :8898 (needs fflr)
make site       # fallback deploy: render and rsync _site/ to k5aux
make config     # push updater + compose/Caddy config, rebuild the stack
make deploy     # config + site
make history    # re-bake static/archive/*.json (Mac only, needs the k5 package)
make model      # re-bake static/archive/projection-error.json from raw/espn/
make kickoffs   # add NFL kickoff times for new raw/espn/ weeks to raw/nfl/
make fantasycast # score FantasyCast vs our sim by checkpoint (pulls the Pi's log)
```

Preview with the `gaa` config in `.claude/launch.json` (serves `_site/` on
8899) rather than a dev server from Bash; `gaa-trade` (8898) is the one that
can preview `/trade/`, since it also serves the API.

## Data

Two tiers. **`/archive/`** is baked and immutable: seasons 2015–2025.
**`/data/`** is the season in progress, rewritten by the updater. **`/api/`** is
the exception to "nothing computed at view time": `/trade/` asks the
`gaa-trade` container (`updater/trade.R`) to run `fflr::evaluate_trade()`. `app.js`'s
`loadHistory()`, `loadLineups()` and `loadPositions()` concatenate the two, so
all-time pages are current the Monday a week ends rather than the next summer.

| `/data/` | one row per | key fields |
|---|---|---|
| `status.json` | (object) | `status`, `mode`, `season`, `week`, `complete`, `regular`, `periods`, `updated`, `changed`, `nextDue` |
| `live.json` | team, this week | `totalPointsLive`, `totalProjectedPointsLive`, `toPlay`, `bonusWin`, `winProb` |
| `scores.json` | team-week | `points`, `expectedWins`, `matchupId` |
| `standings.json` | team | `wins`, `losses`, `pointsFor`, `playoffSeed`, `streakType` |
| `sim.json` | team | `playoffPct`, `simulatedWins`, `currentProjectedRank` |
| `odds.json` | team-snapshot | `taken`, `week`, `playoffPct` — appended over time |
| `schedule.json` | team-week | `matchupPeriodId`, `opponent`, `isHome` |
| `players.json` | roster entry, this week | `slot` (`BE` = bench and IR), `pos`, `proj` (pre-game), `actual`, `left`, `gameId`, `proTeam`, `opp`, `nfl`, `vs`, `line`, `injury`, `ceil` |
| `ahead.json` | starter of a best lineup, per week to come | `week`, `slot`, `pos`, `proj`, `gameId` — ESPN's projections, optimal lineup off today's roster; next week only until the last regular week, then every playoff week left |
| `games.json` | NFL game, this week | `kickoff`, `state`, `left`, `home`, `away`, `homeScore`, `awayScore`, `detail`, `tv`, `poss`, `redzone`, `down` |
| `lineups.json` | team-week | `actual`, `optimal`, `autopilot`, `benchBest` |
| `positions.json` | team-week | `QB`, `RB`, `WR`, `TE`, `K`, `DST` |

| `/archive/` | rows | notes |
|---|---|---|
| `history.json` | matchup | the main all-time table; `isRegular`, `medianWin`, `totalPoints` |
| `weekly.json` | team-week | scoring periods, including playoff weeks |
| `seasons.json` | team-season | `wins`, `medianWins`, `expectedWins`, `pointsFor` |
| `champions.json`, `teams.json` | season | titles; the teamId ↔ abbrev crosswalk |
| `fantasycast.json` | (object) | ESPN's win% against ours at four checkpoints (pregame, after early/late games, Monday only), 2018–2025 less 2022; not read by any page (`make fantasycast`) |
| `projection-error.json` | (object) | what `/live/` simulates from: quantiles of scored − projected by position and projection, and same-game correlations, 2018–2025 (`make model`) |

Managers are identified everywhere by a four-letter `abbrev` (KIER, BILL…), not
by ESPN's own team names, which change.

## Anatomy of a page

A page is a body fragment in `pages/` with a meta block, plus a module in
`assets/`:

```html
<!--meta
title: Live — GAA
desc: ...
script: p-live.js
-->
```

`each: owner` or `each: pair` builds one copy per manager (`/manager/KIER/`,
`/matchup/KIER/`) or per pair (`/rivalry/BILL-KIER/`); `index:` sets where the
bare path redirects.

`/matchup/<manager>/` is that manager's game this week, in the Live section
without a tab (`also` in `nav`). It is per manager, not per pair, so the URL
is right every week. `?week=N` rebuilds a settled week from `/data/log/`
alone, and next week's is there too ("future ›") with optimal lineups out of
`ahead.json`. The log is also where its through-the-week charts and scoring feed come
from -- the page reads the log's CSVs directly.

A page is in the nav only once it is listed in `nav` in `R/build-site.R`:
four sections in the masthead (Live, Season, Rosters, History), each
section's pages as tabs underneath. Add a new page as a tab in a section
rather than as a fifth section -- the masthead's breakpoints in `gaa.css`
are measured for four. The build marks the current section and tab, and
stops if `nav` lists a page with no file.

`assets/app.js` is the shared runtime — check it before writing anything new:

- data — `loadJSON`, `loadHistory`, `loadLineups`, `loadPositions`
- season shape — `seasonRecords`, `playedScores`, `weeksThrough`, `throughWeek`,
  `seasonBaselines`, `coachingSummary`, `positionSummary`
- rendering — `responsive`, `sortableTable`, `segmented`, `base`, `fail`
- identity and format — `OWNERS`, `ownerColor`, `ownerTag`, `rivalryHref`,
  `viridis`, `textOn`, `fmt`

CSS worth knowing: `.card`, `.chart`, `.tiles`/`.tile`, `.table-wrap`, `.num`,
`.owner`, `.badge`, `.error`, `.loading`, `.seg`, `.eyebrow`, `.page-head`.
Colours come from custom properties (`--fg`, `--muted`, `--dim`, `--border`,
`--surface`, `--accent`, `--pos`, `--neg`) and every one has a light-mode value.

## League rules the code encodes

**A week is worth two wins: the matchup and the median.** A team can be 2-0
after one week, and ESPN's `wins` already folds the median game in — any new
number has to count the same way or it silently contradicts the standings.

`seasonRecords()` derives it in one place, keeping `h2h` and `med` separately
as well as totalled. Use it rather than writing a second copy.

A median win is *strictly above* the week's median over every score in it. With
an even league the line sits between the two middle scores so nobody is on it;
with an odd one the middle team takes the loss — `Math.floor(n / 2)` clears it.
The league has run with 8 teams and with 10, so don't hardcode 5.

**Playoff weeks are not regular weeks.** `scores.json` carries them as plain
rows; `weeksThrough()` stops at `regularWeeks(status)` so every cumulative
number does too. A playoff round is two NFL weeks added (`periodWeeks()`), and
the bracket is ESPN's as played 2023-25: round one is 1v4, 2v3, 5v6, 7v8,
9v10 (`app.js` has the ladder). There is no written rulebook any more -- the
constitution was deleted in December 2026 as long out of date ($100,
winner-take-all, a different consolation bracket) -- so take a rule from what
was actually played, or ask.

**Luck is head-to-head wins minus expected wins, everywhere.** xW is the share
of the other teams outscored each week (a tie is half), which is also the
average record over every other team's schedule -- so `/schedule/` uses the same
number. Median wins sit on both sides and cancel. Don't add a second version.

Normalised stats (`z`, PF+, Coach+) always compare a score to its own season,
because league size and scoring rules drift.

## The week in play is not a result

Cumulative numbers come from `playedScores(scores, status)`, never the raw
payload — a half-finished Sunday otherwise counts as a week and the page
contradicts itself. `status.week` is the week *in play*; `status.complete` is
the last one *settled*; `weeksThrough()` takes the lower against the data.

**Live and Matchup are the only pages that want the in-progress week**, via
`live.json`.

In the first week of a playoff round the second is still to be played, so a
lead is not a result. `aheadDraws()` (`sim.js`) is the one place a week to come
is drawn, from `ahead.json` or, without it, regular-season averages; `/live/`,
`/matchup/` and `/playoffs/` all use it, so their win% is the same number.

`status.updated` is the loop's heartbeat -- it moves every pass whether or not
anything was fetched. `status.changed` is the mtime of the newest data file,
which is the only one of the two that means "new numbers". The masthead stamp
(`app.js`, `#stamp`) counts from `changed` and down to `nextDue`, and offers a
reload when `changed` moves past what the open page loaded with. A page that
refreshes itself calls `stampSynced(status)` and takes the stamp over; only
`/live/` and `/matchup/` do.

## ESPN notes

The league is public; no cookie is needed. Only `R/snapshot-espn.R` ever needed
one, and it has already run.

- `winProbability` lives on the **`mMatchupScore`** view only — `mScoreboard`,
  which `fflr::live_scoring()` uses, does not carry it.
- `winProbability` is miscalibrated: it is Φ(margin / 0.62·RMS(points left)),
  a spread linear in what's left, ~2x too wide pregame and too narrow late.
  `/live/` shows it only for comparison; Win% is the simulation's
  (`p-live.js` has the evidence). It is too unsure before kickoff and too
  sure in its tails late on Sunday; `R/fantasycast.R` measures both.
- `bonusWin` is the *projected* median win, computed by fflr, not served.
- `toPlay` counts starters whose game **has yet to kick off**, so it is 0 by
  mid-afternoon with games still running. A roster is done when its projection
  has converged on its score.
- ESPN serves only its *latest* simulation, so anything historical (the
  playoff-odds trend) has to be recorded as it happens.

## Deploying and the updater

**A push to `master` deploys the site.** `check.yml` runs `make check`, then
force-pushes the built `_site/` as the one-commit orphan branch `site`;
`gaa-pull` on k5aux (`deploy/pull.sh`) polls that branch every two minutes and
checks it out into `~/services/gaa/site`. It is a pull so that CI holds no
secrets and nothing outside the house can log in to k5aux -- pushing from CI
over SSH was rejected (2026-12-08) because k5aux's key opens the rest of the
rack. Never commit to `site` by hand. `make site` still rsyncs a local build
as a fallback; the next master push overwrites it.

**Neither deploys the updater** -- or `trade.R`, which ships in the same
image, or `deploy/` itself. Anything under `updater/` or `deploy/` needs
`make config` (or `make deploy`) from the Mac, or the Pi keeps running the old
container and `/data/` silently keeps its old shape. That stays manual on
purpose: it is the one path that runs new code on the host.

`updater/update.R` is PID 1 in a loop, not cron, because the cadence depends on
the data. `updater/README.md` documents each file and its cadence. Its
guarantees, which new code should preserve: nothing is overwritten on failure,
a zero-row result counts as a failure rather than data, writes are atomic, and
a missing upstream field should cost a column in a page — never the whole file.

`data/odds.json` and `data/log/` are the two things that cannot be rebuilt:
the playoff-odds trend, and the in-game record of every player, game clock,
team total and stat line (CSV, appended on change; `updater/README.md`). Back them up before
touching `data/`, locally or on the Pi.

Both `_site/` and `data/` are gitignored build artifacts. `_site/` is safe to
patch by hand while testing; `make render` discards it. Refresh `data/` with a
single real pass: `ONCE=1 OUT_DIR=data Rscript updater/update.R`.

## House style

Comments here are dense and explain **why**, including approaches that were
tried and failed, with dates. Match that: a comment restating the code is
noise, but one recording that `caddy reload` silently kept serving the old
config saves the next person an hour.

Colour has a grammar. Owner identity is categorical and means the same person
on every page; anything continuous uses viridis. The two never mix.

Charts can't read CSS variables for mark fills — spread `base()` into every
`Plot.plot()` and take colours from the `theme` the draw function is handed.
Plot also ignores `dx`/`inset` on rule marks and a band scale's `apply()`
returns the band's leading edge, so cut lines are measured and appended to the
returned SVG; `p-standings.js` and `p-live.js` have worked examples.

`build-site.R` rewrites `from "./<name>.js"` -- `app.js`, `sim.js` -- to add a
cache-busting `?v=`. Write those imports exactly, double quotes and all, or a
new page can run against a stale cached module.

`assets/sim.js` has a copy in `R/fantasycast-sim.cjs`, which scores it against
ESPN under node. A change to how a player is drawn goes in both.

The site prefers an honest gap to a confident wrong number: "nothing yet" over
stale data, and derived or estimated figures labelled as such. Check numbers
against something independent before believing them.

Git: small focused commits straight onto `master`, pushed to the public
`k5cents/fantasy` on GitHub (which this replaced in December 2026; the old R
scripts and plots are tag `legacy-r`). Public, so no secrets, ever. CI
(`.github/workflows/`) runs `make check` on every push and PR, publishes the
`site` branch when master passes (so a push to master is a deploy), and builds
the updater image on arm64 when `updater/` changes. Run `make check` before
pushing.

Because master is a deploy, the ruleset "master is a deploy" (2026-12-08)
requires a PR with one approval and a green `site` check, and blocks
force-pushes and deletion -- but repo admins bypass it, and **so does a cloud
Claude session**: it reaches GitHub through a proxy that attaches Kiernan's
own credential, so GitHub records its pushes and PRs as `k5cents` (checked
2026-12-08 on the first two cloud branches), and the proxy does not limit
which branches it can push. A cloud session can therefore deploy by pushing
to master. That is an accepted risk (2026-12-08): the site is public and
static, the repo holds no secrets, and the worst case is a bad page until a
revert. Nothing that runs on the Pi (`updater/`, `deploy/`) ships without
`make config` from the Mac. Cloud sessions should still open a PR and leave
the merge to Kiernan; the rule is a convention, not a gate. The `site`
branch isn't covered (CI force-pushes it).
