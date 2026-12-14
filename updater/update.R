#!/usr/bin/env Rscript
# PID 1 in the gaa-data container.
#
# Why a loop rather than cron or a systemd timer: the cadence is data-dependent
# (poll fast only while games are actually running, stop once everything is
# final, sleep overnight, back off when ESPN is unhappy). A per-minute timer
# would pay R's startup 1,440 times a day to re-derive that same decision, and
# would throw away the in-process caches between runs. `restart: unless-stopped`
# already supplies the supervision a timer would have provided.
#
# Set ONCE=1 to run a single pass and exit -- used for local testing and for a
# manual refresh over SSH.

suppressPackageStartupMessages({
  library(fflr)
  library(jsonlite)
})

here <- function(f) file.path(dirname(sub("--file=", "", grep("--file=", commandArgs(), value = TRUE)[1])), f)
source(here("writers.R"))
Sys.setenv(TEAMS_JSON = here("teams.json"))
source(here("join.R"))
source(here("cadence.R"))
source(here("lineups.R"))
source(here("positions.R"))
source(here("players.R"))
source(here("ahead.R"))

LEAGUE <- Sys.getenv("FFL_LEAGUE_ID", "252353")
OUT    <- Sys.getenv("OUT_DIR", "/srv/data")
ONCE   <- nzchar(Sys.getenv("ONCE"))

options(fflr.leagueId = LEAGUE)
dir.create(OUT, recursive = TRUE, showWarnings = FALSE)

state <- new.env(parent = emptyenv())
state$fails <- 0L
state$firstFail <- NULL
state$season <- NULL
state$week <- NULL
state$lastCall <- 0
state$logSeen <- new.env(parent = emptyenv())   # what log/ last recorded, per row

# A hard floor between outbound requests, independent of the loop's own pacing.
# fflr's httr::RETRY uses terminate_on = 400:417, which does NOT include 429 --
# so a rate-limit response gets retried three times with no Retry-After
# handling, which is precisely the wrong behaviour. The floor keeps us well
# clear of provoking one. Three seconds is ample at ~100 requests a day; its
# real job is capping a runaway loop, not pacing normal operation.
MIN_INTERVAL <- as.numeric(Sys.getenv("MIN_INTERVAL", "3"))

throttled <- function(fn) {
  wait <- MIN_INTERVAL - (as.numeric(Sys.time()) - state$lastCall)
  if (wait > 0) Sys.sleep(wait)
  state$lastCall <- as.numeric(Sys.time())
  fn()
}

#' ffl_info() is a live request, so never call it from the loop body.
#' Every other response already carries seasonId and scoringPeriodId.
season_info <- function() {
  if (is.null(state$season) || due(state, "info", 6 * 3600)) {
    info <- tryCatch(throttled(ffl_info), error = function(e) NULL)
    if (!is.null(info)) {
      state$season <- info$currentSeason
      state$week   <- info$currentScoringPeriod
      state$active <- isTRUE(info$active)
    }
    # How long the regular season is and which scoring weeks each matchup
    # period spans, for status.json. The site can't read either off its own
    # files: scores.json carries playoff weeks with nothing to mark them, and
    # schedule.json only gains the playoff periods once the seeds are set
    # (2026-12-06). Before this, every page took 13 on trust, and the two-week
    # playoff rounds from a 2025 payload.
    if (!is.null(state$season)) {
      set <- tryCatch(throttled(\() espn_get(state$season, LEAGUE, list(view = "mSettings"))),
                      error = function(e) NULL)
      sch <- set$settings$scheduleSettings
      if (!is.null(sch$matchupPeriodCount)) {
        state$regular <- as.integer(sch$matchupPeriodCount)
        # I(): write_json(auto_unbox = TRUE) would turn a one-week period's
        # [12] into a bare 12, and the page would have two shapes to read
        state$periods <- lapply(sch$matchupPeriods, \(w) I(as.integer(unlist(w))))
      }
    }
  }
  invisible(NULL)
}

#' ESPN's own win probability for each side of this week's games.
#'
#' The number FantasyCast puts on the scoreboard, 0-1. It rides on
#' `mMatchupScore` and nowhere else: `mScoreboard`, which is what
#' `live_scoring()` asks for, does not carry it at any size. So it costs one
#' extra request per live pass -- 272 KB, against the 1.9 MB `mScoreboard` and
#' `mRoster` already cost, and only while a game window is open.
#'
#' `schedule` spans the whole season, so it is filtered to the period in play
#' the same way `live_scoring()` filters: by the rows that actually carry live
#' totals. Keyed on (matchupId, teamId), both of which mean the same thing in
#' either view -- matchupId is the schedule entry's own `id`.
#'
#' Returns NULL rather than raising if ESPN leaves the field out: a live page
#' without it falls back to simulating the matchup, and losing a column is not
#' worth losing the scoreboard over.
win_probs <- function() {
  tryCatch({
    dat <- throttled(\() ffl_api(view = "mMatchupScore", seasonId = state$season))
    s <- dat$schedule
    # absent rather than empty if ESPN ever drops it, so NULL has to be handled
    # before data.frame() silently shortens the frame by a column
    side <- function(x) data.frame(
      matchupId = s$id, teamId = x$teamId, live = x$totalProjectedPointsLive,
      winProb = if (is.null(x$winProbability)) NA_real_ else x$winProbability
    )
    p <- rbind(side(s$home), side(s$away))
    p <- p[!is.na(p$live), c("matchupId", "teamId", "winProb")]
    if (nrow(p) == 0L || all(is.na(p$winProb))) NULL else p
  }, error = function(e) {
    message(ts(), "  live.json  no winProbability: ", conditionMessage(e))
    NULL
  })
}

#' Fetch the live scoreboard, stamped so the crosswalk can key on it.
#'
#' `live_scoring()` returns no seasonId column, and `gaa_join()` keys on
#' (seasonId, teamId) -- given a frame without one it returns it UNCHANGED,
#' silently, so the page would show ESPN's raw abbrevs (AGUS, ANUS, COMP)
#' instead of owner initials. Stamp it on before the join ever sees it.
live_fetch <- function() {
  dat <- live_scoring(yetToPlay = TRUE, bonusWin = TRUE, seasonId = state$season)
  if (!is.data.frame(dat) || nrow(dat) == 0L) return(dat)
  dat$seasonId <- state$season

  # match(), not merge(): this has to be a left join that cannot reorder or
  # drop rows -- a team missing from the probability call keeps its place on
  # the scoreboard with an NA rather than falling off it
  wp <- win_probs()
  dat$winProb <- if (is.null(wp)) NA_real_ else
    wp$winProb[match(paste(dat$matchupId, dat$teamId),
                     paste(wp$matchupId, wp$teamId))]

  # Is the week actually over? ESPN's projection converges on the real score
  # as each starter finishes, so once all ten have converged nothing is left
  # on the field. `toPlay == 0` looks like the same test and is not -- it
  # counts starters whose game has yet to KICK OFF, which is already zero by
  # 4:30 on a Sunday with the afternoon games still running.
  state$allFinal <- sum(dat$totalPointsLive) > 0 &&
    all(abs(dat$totalProjectedPointsLive - dat$totalPointsLive) < 0.01)
  dat
}

pass <- function() {
  now <- Sys.time()

  # A game still on the field at 00:30 outranks quiet hours.
  if (is_quiet(now) && !is_gametime(now)) {
    write_status(OUT, "sleep", state)
    return("sleep")
  }

  season_info()
  if (is.null(state$season)) {           # never reached ESPN at all
    state$fails <- state$fails + 1L
    if (is.null(state$firstFail)) state$firstFail <- now
    write_status(OUT, "idle", state)
    return("idle")
  }

  mode <- if (!isTRUE(state$active)) "offseason"
          else if (is_gametime(now)) "live"
          else "idle"

  # Lineup grades and position points are two gradings of the same box-score
  # payload (mSettings once, then one mBoxscore per completed week). This pass
  # sees both requested with identical arguments, so memoize per pass: the
  # second grading reuses the first's response instead of asking ESPN twice.
  box_cache <- new.env(parent = emptyenv())
  cached_get <- function(season, league, query, filter = NULL) {
    key <- paste(season, league, if (is.null(query$scoringPeriodId)) "settings"
                                  else paste("box", query$scoringPeriodId))
    if (exists(key, envir = box_cache, inherits = FALSE)) return(get(key, envir = box_cache))
    v <- throttled(\() espn_get(season, league, query, filter))
    assign(key, v, envir = box_cache)
    v
  }

  ok <- TRUE
  # Every pass inside a game window, hourly outside one. The plan assumed
  # live_scoring() was empty off-window; it is only empty before the draft --
  # the rest of the week it still carries each roster's projection and who has
  # yet to play, which is what makes this page worth loading on a Wednesday.
  # Runs first because it sets state$allFinal, which decides the completed
  # week the odds and lineup files are filed under; after a restart it would
  # otherwise be unset for that pass.
  if (mode == "live" || (mode != "offseason" && (ONCE || due(state, "live", 3600)))) {
    live <- NULL
    ok <- refresh(OUT, "live.json", \() live <<- live_fetch()) && ok

    # The same week, player by player. Deliberately not part of `ok`: this is
    # what the page's simulation and the log are built from, and neither is
    # worth flagging the whole site stale over -- the page simulates rosters
    # whole without players.json, exactly as it did before there was one.
    players <- tryCatch(
      throttled(\() live_players(state$season, LEAGUE, state$week)),
      error = function(e) { message(ts(), "  players.json  FAILED: ", conditionMessage(e)); NULL })
    games <- tryCatch(
      throttled(\() nfl_games(state$season, state$week)),
      error = function(e) { message(ts(), "  scoreboard  FAILED: ", conditionMessage(e)); NULL })
    # The NFL week as the scoreboard has it, for /matchup/'s strip. Not part of
    # `ok` either: it is a different host, and its bad afternoon should not
    # read as ESPN fantasy being down.
    if (!is.null(games)) refresh(OUT, "games.json", \() games, join = FALSE)
    if (!is.null(players)) {
      refresh(OUT, "players.json", \() roster_with_games(players, games))
      tryCatch(
        record_live(OUT, state$season, state$week, players, games,
                    if (is.data.frame(live)) live[intersect(
                      c("teamId", "matchupId", "totalPointsLive", "totalProjectedPointsLive",
                        "toPlay", "winProb"), names(live))],
                    state$logSeen),
        error = function(e) message(ts(), "  log  FAILED: ", conditionMessage(e)))
    }
  }

  # seasonId is passed explicitly everywhere: ffl_api()'s default is a
  # hard-coded 2026 that will be silently wrong on 2027-09-01.
  if (mode != "offseason" && (ONCE || due(state, "hourly", 3600))) {
    ok <- refresh(OUT, "scores.json",
                  \() throttled(\() tidy_scores(useMatchup = FALSE, seasonId = state$season))) && ok
    ok <- refresh(OUT, "standings.json",
                  \() throttled(\() league_standings(seasonId = state$season))) && ok
    sim_ok <- refresh(OUT, "sim.json",
                      \() throttled(\() league_simulation(seasonId = state$season)))
    # history only ever grows from a fresh sim -- never re-record a stale file
    if (sim_ok) tryCatch(record_odds(OUT, complete_week(state)), error = function(e)
      message(ts(), "  odds.json  FAILED: ", conditionMessage(e)))
    ok <- sim_ok && ok
  }

  # The playoff weeks still to come, from ESPN's projections for them. Every
  # three hours: they move on injury news, not on the clock, and each pass is
  # two requests a week. Not part of `ok`: the pages fall back to each team's
  # season average without it.
  ahead <- weeks_ahead(state)
  if (mode != "offseason" && length(ahead) &&
      (ONCE || !identical(state$aheadFor, ahead) || due(state, "ahead", 3 * 3600))) {
    if (refresh(OUT, "ahead.json", \() season_ahead(
          state$season, LEAGUE, ahead,
          get = \(...) throttled(\() espn_get(...)),
          games = \(...) throttled(\() nfl_games(...))))) state$aheadFor <- ahead
  }

  # Lineup grades for completed weeks. Settled weeks are cached in the file, so
  # this is one or two box-score requests a day, and a new week is picked up
  # the pass after it completes.
  wk <- complete_week(state)
  if (mode != "offseason" && !is.null(wk) && wk >= 1L &&
      (ONCE || !identical(state$lineupsThrough, wk) || due(state, "lineups", 24 * 3600))) {
    have <- tryCatch(jsonlite::fromJSON(file.path(OUT, "lineups.json")), error = function(e) NULL)
    if (refresh(OUT, "lineups.json", \() {
      d <- season_lineups(state$season, LEAGUE, wk, have, get = cached_get)
      # owner abbrevs for both sides, through the same crosswalk as every file
      d <- gaa_join(d)
      d$opponent <- d$abbrev[match(paste(d$scoringPeriodId, d$opponentId),
                                   paste(d$scoringPeriodId, d$teamId))]
      d
    }, join = FALSE)) state$lineupsThrough <- wk
  }

  # Points by position for the same completed weeks -- same box-score payload
  # as the lineup grades, graded a second way, so it rides the same cadence.
  if (mode != "offseason" && !is.null(wk) && wk >= 1L &&
      (ONCE || !identical(state$positionsThrough, wk) || due(state, "positions", 24 * 3600))) {
    have <- tryCatch(jsonlite::fromJSON(file.path(OUT, "positions.json")), error = function(e) NULL)
    if (refresh(OUT, "positions.json", \() {
      gaa_join(season_positions(state$season, LEAGUE, wk, have, get = cached_get))
    }, join = FALSE)) state$positionsThrough <- wk
  }

  if (mode != "offseason" && (ONCE || due(state, "weekly", 24 * 3600))) {
    # tidy_schedule()'s `opponent` is ESPN's own label for the other team
    # (COMP, AGUS), and gaa_join() only rewrites a row's own `abbrev` -- so
    # until 2026-09-29 this file named opponents in a vocabulary nothing else
    # on the site uses, and rivalry pages missed their next meeting whenever
    # it was looked up from the far side. Pair the two rows of each matchup
    # after the join instead, as lineups.json does.
    refresh(OUT, "schedule.json", \() {
      d <- gaa_join(throttled(\() tidy_schedule(seasonId = state$season)))
      k <- paste(d$matchupPeriodId, d$matchupId)
      d$opponent <- vapply(seq_len(nrow(d)), \(i) {
        j <- which(k == k[i] & d$teamId != d$teamId[i])
        if (length(j)) d$abbrev[j[1]] else NA_character_
      }, character(1))
      d
    }, join = FALSE)
  }

  # Once every starter is done the 60-second cadence buys nothing. Recomputed
  # from scratch each pass, so a correction or a stat review puts us back.
  if (mode == "live" && isTRUE(state$allFinal)) mode <- "idle"

  if (ok) {
    state$fails <- 0L
    state$firstFail <- NULL
  } else {
    state$fails <- state$fails + 1L
    if (is.null(state$firstFail)) state$firstFail <- now
  }
  write_status(OUT, mode, state)
  mode
}

message(ts(), "  gaa-data starting: league ", LEAGUE, " -> ", OUT,
        if (ONCE) "  (single pass)" else "")

if (ONCE) {
  pass()
  message(ts(), "  done")
} else {
  repeat {
    mode <- tryCatch(pass(), error = function(e) {
      message(ts(), "  pass failed: ", conditionMessage(e)); "idle"
    })
    Sys.sleep(next_delay(mode, state$fails))
  }
}
