#!/usr/bin/env Rscript
# Bake average points per starter by position for past seasons from the raw
# ESPN snapshot.
#
# Reads raw/espn/<season>/week-*.json.gz (see R/snapshot-espn.R), grades every
# team-week's starters by position with updater/positions.R -- the same code
# the updater runs on the current season -- and writes
# static/archive/positions.json. No network, no cookie. 2015-2017 are skipped
# for the same reason as lineups.json: keeping both files' first season equal
# means one "since 2018" note on the page covers both.
#
#   Rscript R/bake-positions.R        (or `make positions`)

suppressPackageStartupMessages(library(jsonlite))
if (!dir.exists("raw/espn")) stop("run from the repo root, after R/snapshot-espn.R")
source("updater/lineups.R")
source("updater/positions.R")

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
  regular <- league$settings$scheduleSettings$matchupPeriodCount
  counts  <- league$settings$rosterSettings$lineupSlotCounts

  files <- sort(list.files(file.path("raw/espn", y), pattern = "^week-\\d+\\.json\\.gz$", full.names = TRUE))
  for (f in files) {
    sp <- as.integer(sub("^week-(\\d+)\\.json\\.gz$", "\\1", basename(f)))
    g <- grade_week_positions(read_payload(f), sp, counts)
    if (is.null(g)) next
    # regular season only, matching lineups.json (see its comment for why)
    g <- g[g$matchupPeriodId <= regular, ]
    if (!nrow(g)) next
    g$seasonId <- y
    out[[length(out) + 1]] <- g
  }
  cat(sprintf("  %d: %d weeks graded\n", y, length(files)))
}

positions <- do.call(rbind, out)

# teamId -> owner abbrev, through the same crosswalk every other file uses
key <- paste(teams$seasonId, teams$teamId)
positions$abbrev <- teams$abbrev[match(paste(positions$seasonId, positions$teamId), key)]
stopifnot("every graded team must map to an owner" = !anyNA(positions$abbrev))

positions <- positions[order(positions$seasonId, positions$scoringPeriodId, positions$teamId),
  c("seasonId", "scoringPeriodId", "teamId", "abbrev", unname(POSITIONS), "FLEX")]

path <- file.path("static", "archive", "positions.json")
write_json(positions, path, auto_unbox = TRUE, digits = 4, na = "null")
cat(sprintf("  positions.json    %5d rows  %6.1f KB  (%d-%d)\n",
            nrow(positions), file.size(path) / 1024, min(positions$seasonId), max(positions$seasonId)))
