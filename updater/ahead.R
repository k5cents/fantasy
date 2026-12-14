# The weeks nobody has played yet: ahead.json.
#
# A playoff round is two NFL weeks added together, so while its first is being
# played the matchup is still mostly undecided -- and until 2026-12-14 /live/
# and /matchup/ didn't know that. They drew this week to its end and called it
# the round: KIER 99-73 up with a week to go read 100%, beside 85% on
# /playoffs/, whose bracket was drawing the missing week from each team's
# season average. ESPN already projects every player for those weeks, which
# knows who is hurt, on a bye or facing whom, and an average doesn't.
#
# One row per STARTER of the best lineup each roster could field by those
# projections (best_lineup(), the same greedy fill lineups.json is graded by).
# Naive on purpose: it is today's roster, with no waiver pickup or trade in
# it, ESPN's number taken at its word for anyone carrying an injury tag, and
# lineup slots chosen perfectly by projection. The page simulates from these
# rows exactly as it does from players.json (assets/sim.js, aheadDraws()).
#
# /matchup/ also shows the next week outright, behind its "future" link, which
# is what `slot`, `vs`, `kickoff` and `injury` are for -- and why the regular
# season gets its next week here too.

#' The scoring weeks after the one in play: through the end of the playoffs
#' from the last regular-season week, when the bracket first needs them, and
#' just the next one before that. NULL-safe: without ESPN's settings there is
#' no telling what is left.
weeks_ahead <- function(state) {
  if (is.null(state$regular) || is.null(state$week)) return(integer(0))
  w <- sort(unique(unlist(state$periods)))
  w <- w[w > state$week]
  if (state$week < state$regular) utils::head(w, 1L) else w
}

#' Best projected lineup for every team in each of `weeks`.
#'
#' `mRoster` with a future `scoringPeriodId` answers with the roster as it
#' stands today and that week's projections. `counts` comes off the same
#' response (`mSettings`), so a week is one request here and one to the NFL
#' scoreboard, which supplies the pairings: players in the same game are drawn
#' together. If the scoreboard fails its week is drawn without them instead.
season_ahead <- function(season, league, weeks, get = espn_get, games = nfl_games) {
  do.call(rbind, lapply(weeks, function(week) {
    dat <- get(season, league, list(view = "mRoster", view = "mSettings", scoringPeriodId = week))
    counts <- dat$settings$rosterSettings$lineupSlotCounts
    rows <- do.call(rbind, lapply(dat$teams, function(t) {
      entries <- t$roster$entries
      if (!length(entries)) return(NULL)
      proj <- vapply(entries, entry_points, numeric(1), sp = week, source = 1L)
      elig <- lapply(entries, function(e) as.integer(unlist(e$playerPoolEntry$player$eligibleSlots)))
      picked <- best_lineup(elig, proj, counts)
      if (!length(picked)) return(NULL)
      do.call(rbind, lapply(seq_along(picked), function(k) {
        i <- picked[[k]]
        p <- entries[[i]]$playerPoolEntry$player
        data.frame(
          seasonId = as.integer(season), week = as.integer(week), teamId = as.integer(t$id),
          playerId = as.integer(p$id %||% entries[[i]]$playerId),
          name     = p$fullName %||% NA_character_,
          slot     = unname(SLOTS[names(picked)[k]]),
          pos      = unname(POSITIONS[as.character(p$defaultPositionId %||% 0L)]),
          proTeam  = as.integer(p$proTeamId %||% 0L),
          proj     = proj[i],
          injury   = p$injuryStatus %||% NA_character_, stringsAsFactors = FALSE)
      }))
    }))
    # a week ESPN hasn't projected would read as ten rosters worth nothing
    if (is.null(rows) || sum(rows$proj) <= 0) stop("no projections for week ", week)
    g <- tryCatch(games(season, week), error = function(e) {
      message(ts(), "  ahead.json  no scoreboard for week ", week, ": ", conditionMessage(e)); NULL
    })
    rows <- roster_with_games(rows, g)
    rows$kickoff <- if (is.null(g)) NA_character_ else g$kickoff[match(rows$gameId, g$gameId)]
    rows$left <- 1   # even with no scoreboard to say so: none of it is played
    rows
  }))
}
