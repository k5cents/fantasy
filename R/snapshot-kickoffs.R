#!/usr/bin/env Rscript
# Save every NFL regular-season kickoff time for the seasons in raw/espn/.
#
# The box scores in raw/espn/ say which NFL game each starter played in (the
# stat line's `externalId`, which is ESPN's own event id) but not when it
# kicked off. R/fantasycast.R needs the when: it rebuilds each week at moments
# between game windows -- after the early games, after the late ones, Monday
# only -- and that is decided by kickoff times alone.
#
# Source is the same public NFL scoreboard the updater polls (updater/players.R,
# `nfl_games()`), which serves past weeks too. No cookie. Only a week whose
# every game is final is written, and weeks already in the file are skipped, so
# this can be rerun after each season's `make snapshot` and only fetch what is
# new. Fetched 2026-10-23 for 2018-2025: 2,128 games.
#
#   Rscript R/snapshot-kickoffs.R          (or `make kickoffs`)

suppressPackageStartupMessages(library(jsonlite))
if (!dir.exists("raw/espn")) stop("run from the repo root")
source("updater/lineups.R")   # %||%
source("updater/players.R")   # nfl_games()

OUT <- file.path("raw", "nfl", "kickoffs.csv")
FIRST <- 2018   # the first season with projections, and so the first R/fantasycast.R can use

have <- if (file.exists(OUT)) read.csv(OUT, colClasses = c(gameId = "character")) else
  data.frame(season = integer(), week = integer(), gameId = character(), kickoff = character())
seasons <- sort(as.integer(list.files("raw/espn", pattern = "^\\d{4}$")))
seasons <- seasons[seasons >= FIRST]

new <- list()
for (y in seasons) {
  # fantasy scoring periods are NFL weeks; the box scores say how many there were
  weeks <- as.integer(sub("^week-(\\d+)\\.json\\.gz$", "\\1",
                          list.files(file.path("raw/espn", y), pattern = "^week-\\d+\\.json\\.gz$")))
  for (w in setdiff(weeks, have$week[have$season == y])) {
    g <- tryCatch(nfl_games(y, w), error = function(e) { message(y, " week ", w, ": ", conditionMessage(e)); NULL })
    if (is.null(g) || !all(g$state == "post")) { message(y, " week ", w, ": not final, skipped"); next }
    new[[length(new) + 1L]] <- data.frame(season = y, week = w, gameId = g$gameId, kickoff = g$kickoff)
    Sys.sleep(0.3)
  }
}
if (!length(new)) { message("nothing new"); quit(save = "no") }
out <- rbind(have, do.call(rbind, new))
out <- out[order(out$season, out$week, out$kickoff, out$gameId), ]
dir.create(dirname(OUT), showWarnings = FALSE, recursive = TRUE)
write.csv(out, OUT, row.names = FALSE)
message(sprintf("%d games added, %d in %s", nrow(out) - nrow(have), nrow(out), OUT))
