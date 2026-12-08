# gaa

The site for the Gambling Addicts Anonymous fantasy football league, served at
**[fantasy.k5cents.com](https://fantasy.k5cents.com)** from k5aux.

## How it fits together

Static HTML, built by CI and pulled by the Pi. Charts are
[Observable Plot](https://observablehq.com/plot/), drawn client-side from JSON.
Nothing is rendered on the Pi, and the site never needs rebuilding to show new
numbers — current-season data is fetched at view time from `/data/`, which a
small R container rewrites on a schedule.

The one exception is `/trade/`: a trade can't be precomputed, so a second
container built from the same image runs `fflr::evaluate_trade()` on request
behind `/api/`.

```
fantasy.k5cents.com → Cloudflare (grey cloud) → Caddy (k5hub) → k5aux.lan:8770
                                                                   │
                                                          ~/services/gaa/
                                                           ├─ site/   ← checked out by gaa-pull
                                                           └─ data/   ← written by gaa-data

push to master → CI: make check → force-push _site/ to branch `site`
                                        ↑ gaa-pull polls it (git ls-remote, every 2 min)

gaa-web (Caddy :8770) ── /api/* ──→ gaa-trade:8771   (compose network only)
```

Deploys are pulled, never pushed: CI holds no secrets and nothing outside
the house can log in to k5aux. The `site` branch is the built site as last
deployed; don't commit to it by hand.

## Data

| Source | Covers | Where |
|---|---|---|
| `k5::gaa_scores`, `k5::gaa_weekly` | 2015–2025 | baked into `static/archive/*.json` |
| raw ESPN snapshot | 2015–2025 | `raw/espn/<season>/*.json.gz` |
| ESPN v3 via [fflr](https://github.com/k5cents/fflr) | current season | fetched live into `/data/*.json` |

Without a cookie ESPN returns `404` for 2015–2017 and `401` for 2018. With an
`espn_s2` cookie it serves all of them: 2015–2017 through the `leagueHistory`
endpoint, 2018 through the normal season endpoint. `R/snapshot-espn.R` saved
every response verbatim, gzipped, in `raw/espn/` (September 2026), so nothing
downstream needs the cookie again:

| Seasons | Weekly lineups | Bench | Draft |
|---|---|---|---|
| 2015–2017 | starters only | — | yes |
| 2018–2025 | starters and bench, with points | yes | yes |

ESPN no longer serves 2017's benches, but the league's earlier R repo scraped
them at the time: `raw/legacy/fullbox.csv` has every rostered slot, bench
included, with stat lines, for 2017–2018 (from tag `legacy-r` of this repo,
`archive/data_archive/fullbox.csv`). Nothing reads it yet; it is the one way to
put 2017 on the lineup pages.

The `k5` package remains the source for the baked scores (`make history`, Mac
only); the raw snapshot is the backup, and the source for anything player-level.

The league itself is public, so the site and the Pi never need an ESPN cookie.
Only the snapshot does, and it reads `ESPN_S2` from the environment — never put
the cookie in a file here.

## Layout

```
pages/*.html        page body fragments, with a leading <!--meta --> block
                    (`each: owner` / `each: pair` build one copy per manager or
                    per pair, e.g. /manager/KIER/, /rivalry/BILL-KIER/)
templates/          the shared page shell
assets/             design system (gaa.css), shared runtime (app.js), per-page JS
static/             copied verbatim to the site root: fonts/, lib/, archive/
R/bake-history.R    k5 package → static/archive/*.json
R/snapshot-espn.R   raw ESPN responses → raw/espn/  (needs ESPN_S2; one-off)
raw/espn/           verbatim ESPN payloads, the player-level backup
raw/legacy/         2017-18 box scores with benches, scraped by the old R repo
R/build-site.R      pages + shell → _site/   (base R, no toolchain)
updater/            the R container that writes /data/ — see updater/README.md
deploy/             compose.yml, Caddyfile, pull.sh (the site deploy), DNS notes
```

## Working on it

```
make serve      # build and preview at localhost:8899
make trade      # the same, plus the trade API, at localhost:8898
make history    # re-bake the archive after updating the k5 package
git push        # deploys the site (CI builds it, k5aux pulls it)
make config     # push compose/Caddy/updater changes to k5aux
make site       # fallback: rsync a local build straight to k5aux
make logs       # tail the containers
```

Fonts and chart libraries are vendored into `static/` rather than loaded from a
CDN, so the site works behind aggressive content blockers and has no
third-party requests.
