#!/usr/bin/env Rscript
# Bake lineup efficiency for past seasons from the raw ESPN snapshot.
#
# Reads raw/espn/<season>/week-*.json.gz (see R/snapshot-espn.R), grades every
# team-week with updater/lineups.R -- the same code the updater runs on the
# current season -- and writes static/archive/lineups.json. No network, no
# cookie. 2015-2017 are skipped: ESPN kept their starters but not their benches,
# so there's no optimal lineup to measure against.
#
#   Rscript R/bake-lineups.R        (or `make lineups`)

suppressPackageStartupMessages(library(jsonlite))
if (!dir.exists("raw/espn")) stop("run from the repo root, after R/snapshot-espn.R")
source("updater/lineups.R")

FIRST <- 2018   # first season with benches in the snapshot

read_payload <- function(f) {
  j <- fromJSON(gzfile(f), simplifyVector = FALSE)
  if (is.null(names(j))) j[[1]] else j   # leagueHistory wraps it in an array
}

teams <- fromJSON("static/archive/teams.json")
seasons <- sort(as.integer(list.files("raw/espn", pattern = "^\\d{4}$")))
seasons <- seasons[seasons >= FIRST]

out <- list()
for (y in seasons) {
  league <- read_payload(file.path("raw/espn", y, "league.json.gz"))
  counts <- league$settings$rosterSettings$lineupSlotCounts
  regular <- league$settings$scheduleSettings$matchupPeriodCount

  files <- sort(list.files(file.path("raw/espn", y), pattern = "^week-\\d+\\.json\\.gz$", full.names = TRUE))
  for (f in files) {
    sp <- as.integer(sub("^week-(\\d+)\\.json\\.gz$", "\\1", basename(f)))
    g <- grade_week(read_payload(f), sp, counts)
    if (is.null(g)) next
    # Regular season only. Playoff matchups span two scoring periods, and for
    # those ESPN's box score doesn't reliably return the requested week's
    # lineup: in 2018 the two weeks come back swapped. One week, one matchup is
    # also what every other per-game stat on the site uses.
    g <- g[g$matchupPeriodId <= regular, ]
    if (!nrow(g)) next
    g$seasonId <- y
    # the opponent's actual score, for "would the best lineup have won?" --
    # meaningful for regular-season weeks, where one week is one matchup
    g$opponentActual <- g$actual[match(g$opponentId, g$teamId)]
    out[[length(out) + 1]] <- g
  }
  cat(sprintf("  %d: %d weeks graded\n", y, length(files)))
}

lineups <- do.call(rbind, out)

# teamId -> owner abbrev, through the same crosswalk every other file uses
key <- paste(teams$seasonId, teams$teamId)
lineups$abbrev   <- teams$abbrev[match(paste(lineups$seasonId, lineups$teamId), key)]
lineups$opponent <- teams$abbrev[match(paste(lineups$seasonId, lineups$opponentId), key)]
stopifnot("every graded team must map to an owner" = !anyNA(lineups$abbrev))

# The snapshot's actual scores must agree with the baked archive, or one of the
# two is wrong and nothing built on this can be trusted. Compared against
# ESPN's own numbers: the archive's as-played `points` differ in 2022, where
# ESPN re-scored kickers after the fact and serves only the revision. Actual
# and optimal are both on that revised scoring, so efficiency stays fair.
weekly <- fromJSON("static/archive/weekly.json")
chk <- merge(lineups, weekly[, c("seasonId", "scoringPeriodId", "teamId", "espnPoints")],
             by = c("seasonId", "scoringPeriodId", "teamId"))
bad <- abs(chk$actual - chk$espnPoints) > 0.01
cat(sprintf("  checked %d team-weeks against weekly.json: %d disagree\n", nrow(chk), sum(bad)))
if (any(bad)) print(head(chk[bad, c("seasonId", "scoringPeriodId", "abbrev", "actual", "espnPoints")], 20))
stopifnot("snapshot and archive disagree on a regular-season score" = !any(bad))

lineups <- lineups[order(lineups$seasonId, lineups$scoringPeriodId, lineups$teamId),
  c("seasonId", "scoringPeriodId", "teamId", "abbrev",
    "opponent", "actual", "optimal", "autopilot", "opponentActual", "benchBest", "benchPts")]

path <- file.path("static", "archive", "lineups.json")
write_json(lineups, path, auto_unbox = TRUE, digits = 4, na = "null")
cat(sprintf("  lineups.json      %5d rows  %6.1f KB  (%d-%d)\n",
            nrow(lineups), file.size(path) / 1024, min(lineups$seasonId), max(lineups$seasonId)))
