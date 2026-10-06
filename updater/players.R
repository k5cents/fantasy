# This week's rosters player by player, and the log of how they got there.
#
# live.json is one row per team, which is all a scoreboard needs. Two things
# need the players underneath it:
#
#   players.json   every starter's position, projection, points and how much of
#                  his game is left -- what /live/ simulates the week from
#   log/*.csv      the same thing over time, appended as it changes
#
# The log exists because none of it can be had afterwards. ESPN keeps a
# player's projection and his final score, and raw/espn/ has eight seasons of
# those; it keeps nothing about the afternoon in between -- where a roster
# stood with a quarter to play, what the projection said then, how often that
# was right. That is the only thing the in-game half of the simulation could
# ever be fitted to, and it accrues from the first pass this ran (2026-10-05,
# the Monday night of week 4) and not a minute before.

POSITIONS <- c(`1` = "QB", `2` = "RB", `3` = "WR", `4` = "TE", `5` = "K", `16` = "DST")
NFL_SCOREBOARD <- "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard"

#' Every roster entry for the scoring period, bench included.
#'
#' `mMatchupScore` alone carries each entry's stats but not whose they are;
#' asking for `mLiveScoring` with a `scoringPeriodId` beside it is what adds
#' playerId, name, position and pro team (330 KB against 290). `proj` is ESPN's
#' PRE-GAME projection and does not move once the game starts: the live number
#' FantasyCast shows is this times the share of the game left, plus the points
#' banked -- checked against `totalProjectedPointsLive` on four rosters
#' mid-game, to the second decimal.
live_players <- function(season, league, week, get = espn_get) {
  dat <- get(season, league, list(view = "mMatchupScore", view = "mLiveScoring",
                                  scoringPeriodId = week))
  stat <- function(p, source) {
    for (s in p$stats) {
      if (identical(as.integer(s$scoringPeriodId), as.integer(week)) &&
          identical(as.integer(s$statSourceId), source) &&
          !is.null(s$appliedTotal)) return(as.numeric(s$appliedTotal))
    }
    NA_real_
  }
  rows <- list()
  for (m in dat$schedule) {
    for (side in c("home", "away")) {
      t <- m[[side]]
      for (e in t$rosterForCurrentScoringPeriod$entries) {
        p <- e$playerPoolEntry$player
        slot <- as.integer(e$lineupSlotId)
        rows[[length(rows) + 1L]] <- data.frame(
          seasonId  = as.integer(season),
          week      = as.integer(week),
          matchupId = as.integer(m$id),
          teamId    = as.integer(t$teamId),
          playerId  = as.integer(p$id %||% e$playerId),
          name      = p$fullName %||% NA_character_,
          slot      = if (slot %in% BENCH) "BE" else unname(SLOTS[as.character(slot)]) %||% NA_character_,
          pos       = unname(POSITIONS[as.character(p$defaultPositionId %||% 0L)]),
          proTeam   = as.integer(p$proTeamId %||% 0L),
          proj      = stat(p, 1L),
          actual    = stat(p, 0L),
          stringsAsFactors = FALSE
        )
      }
    }
  }
  if (!length(rows)) return(NULL)
  do.call(rbind, rows)
}

#' The NFL week's games: state, clock, and the share of each still to play.
#'
#' A different host from the fantasy API, and the only place a game clock is
#' served. The week is asked for by number rather than left to default,
#' because the two APIs do not turn over together -- on a Tuesday the fantasy
#' side is already on next week while this still answers with last week's
#' finals, which would read as every starter being done on zero points.
#' Fantasy scoring periods are NFL regular-season weeks, so the number carries
#' straight across.
#'
#' `left` is 1 before kickoff, 0 at the final whistle, and clock-proportional
#' between: ESPN's own in-game projection uses exactly this, 60 minutes and no
#' allowance for overtime.
nfl_games <- function(season, week) {
  r <- httr::GET(NFL_SCOREBOARD, httr::accept_json(),
                 query = list(dates = season, seasontype = 2, week = week))
  httr::stop_for_status(r)
  sb <- jsonlite::fromJSON(httr::content(r, as = "text", encoding = "UTF-8"),
                           simplifyVector = FALSE)
  if (!identical(as.integer(sb$week$number), as.integer(week))) {
    stop("scoreboard answered for week ", sb$week$number, ", not ", week)
  }
  rows <- lapply(sb$events, function(ev) {
    c1 <- ev$competitions[[1]]
    st <- c1$status
    state  <- st$type$state
    period <- as.integer(st$period %||% 0L)
    clock  <- as.numeric(st$clock %||% 0)
    left <- switch(state,
      pre  = 1,
      post = 0,
      max(0, min(1, ((4L - min(period, 4L)) * 900 + if (period > 4L) 0 else clock) / 3600)))
    teams <- vapply(c1$competitors, function(x) as.integer(x$team$id), integer(1))
    data.frame(gameId = as.character(ev$id), kickoff = ev$date, state = state,
               period = period, clock = clock, left = round(left, 4),
               teamA = teams[1], teamB = teams[2], stringsAsFactors = FALSE)
  })
  if (!length(rows)) return(NULL)
  do.call(rbind, rows)
}

#' Starters only, each with his game attached: players.json.
#'
#' A starter whose pro team has no game this week is on a bye -- `left` 0, he
#' has nothing to add. When the scoreboard could not be had at all `left` is
#' NA throughout, and the page falls back to simulating whole rosters rather
#' than guessing at clocks.
starters_with_games <- function(players, games) {
  d <- players[players$slot != "BE", ]
  if (is.null(games)) {
    d$gameId <- NA_character_; d$opp <- NA_integer_
    d$state <- NA_character_;  d$left <- NA_real_
    return(d)
  }
  a <- match(d$proTeam, games$teamA)
  b <- match(d$proTeam, games$teamB)
  g <- ifelse(is.na(a), b, a)
  d$gameId <- games$gameId[g]
  d$opp    <- ifelse(is.na(a), games$teamA[b], games$teamB[a])
  d$state  <- ifelse(is.na(g), "bye", games$state[g])
  d$left   <- ifelse(is.na(g), 0, games$left[g])
  d
}

# ── the log ──────────────────────────────────────────────────────────────────

#' Append the rows of `dat` that differ from the last ones recorded.
#'
#' One CSV per table per week, so no file grows without bound and a bad week
#' can be thrown away alone. Only CHANGES are written: a pass a minute for
#' eighteen hours of football is 180,000 player rows a week, of which all but
#' a few thousand repeat the row before. Anything in between is recoverable,
#' since a value holds until the next row says otherwise and the game clock has
#' a table of its own to join on by `taken`.
#'
#' What was last written is remembered in `seen`, in memory. A restart forgets
#' it and re-records everything once, which costs a couple of hundred duplicate
#' rows and is not worth a state file.
#'
#' Appended, not rewritten through a temp file like everything else here: the
#' atomic rename protects a file that a browser is polling, and nothing polls
#' these. A crash mid-write can only tear the last line, and never the history
#' above it. If the columns ever change, change the file name with them -- a
#' header is only written to a new file.
log_changes <- function(dir, table, season, week, dat, key, seen, taken) {
  if (is.null(dat) || !nrow(dat)) return(0L)
  id  <- paste(table, season, week, do.call(paste, dat[key]))
  sig <- do.call(paste, c(dat[setdiff(names(dat), key)], sep = "|"))
  new <- vapply(seq_along(id), function(i) !identical(seen[[id[i]]], sig[i]), logical(1))
  if (!any(new)) return(0L)

  path <- file.path(dir, "log", sprintf("%d-w%02d-%s.csv", season, week, table))
  dir.create(dirname(path), recursive = TRUE, showWarnings = FALSE)
  out <- cbind(taken = taken, dat[new, , drop = FALSE])
  fresh <- !file.exists(path)
  suppressWarnings(utils::write.table(out, path, append = !fresh, col.names = fresh,
                                      sep = ",", qmethod = "double", row.names = FALSE,
                                      na = ""))
  for (i in which(new)) seen[[id[i]]] <- sig[i]
  sum(new)
}

#' Record one pass: every roster entry, every game clock, every team total.
record_live <- function(dir, season, week, players, games, teams, seen) {
  taken <- format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z")
  n <- c(
    players = log_changes(dir, "players", season, week,
      players[c("teamId", "playerId", "name", "slot", "pos", "proTeam", "proj", "actual")],
      c("teamId", "playerId"), seen, taken),
    games = log_changes(dir, "games", season, week,
      games[c("gameId", "teamA", "teamB", "state", "period", "clock")],
      "gameId", seen, taken),
    teams = log_changes(dir, "teams", season, week, teams, "teamId", seen, taken)
  )
  if (sum(n)) message(ts(), "  log        ", paste(n, names(n), collapse = ", "))
  invisible(n)
}
