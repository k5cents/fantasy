# Average points per starter by position, from one scoring period's ESPN
# box-score payload. Shares the box-score parsing with lineups.R
# (entry_points(), BENCH) -- source that file first.
#
# Position is the player's defaultPositionId, not the slot he started in: a RB
# started at FLEX or OP still counts as a RB, which is the only way to answer
# "who has the best RB" in a league with flex and superflex (OP) slots.
#
# Averaged, not summed: FLEX and OP mean the number of players started at a
# position varies week to week and team to team (three WRs one week, two the
# next), so a sum rewards how many of a position you happened to start over
# how well they played -- a team running 3 WR/2 RB would always show a bigger
# "WR" number than a 2 WR/3 RB team even if every individual receiver scored
# identically. The average per started player is the number that still means
# the same thing regardless of how the flex slots were used.

POSITIONS <- c(`1` = "QB", `2` = "RB", `3` = "WR", `4` = "TE", `5` = "K", `16` = "DST")

#' One team's entries -> named list of average points per started player by
#' position, one column per position, NA where nothing was started there that
#' week (rare -- a bye with no legal starter for a required slot).
grade_team_positions <- function(entries, sp) {
  if (!length(entries)) return(NULL)
  slot <- vapply(entries, function(e) as.integer(e$lineupSlotId), integer(1))
  pts  <- vapply(entries, entry_points, numeric(1), sp = sp, source = 0L)
  pos  <- vapply(entries, function(e) as.integer(e$playerPoolEntry$player$defaultPositionId), integer(1))
  started <- !slot %in% BENCH

  out <- lapply(names(POSITIONS), function(id) {
    m <- started & pos == as.integer(id)
    if (!any(m)) NA_real_ else mean(pts[m])
  })
  names(out) <- unname(POSITIONS)
  out
}

#' A whole scoring period -> data.frame, one row per team that played.
grade_week_positions <- function(payload, sp) {
  rows <- list()
  for (m in payload$schedule) {
    for (side in c("home", "away")) {
      t <- m[[side]]
      if (is.null(t)) next
      entries <- t$rosterForCurrentScoringPeriod$entries
      g <- grade_team_positions(entries, sp)
      if (is.null(g)) next
      rows[[length(rows) + 1]] <- data.frame(
        scoringPeriodId = as.integer(sp),
        matchupPeriodId = as.integer(m$matchupPeriodId),
        teamId = as.integer(t$teamId),
        g, stringsAsFactors = FALSE
      )
    }
  }
  if (!length(rows)) return(NULL)
  do.call(rbind, rows)
}

# ── current season (updater) ─────────────────────────────────────────────────
# espn_get() and the throttle come from lineups.R; only the grading differs.

#' Grade every completed regular-season week of `season` for position points,
#' in positions.json's shape. Mirrors season_lineups() in lineups.R -- same
#' caching (only the newest week is ever regraded), same regular-season cutoff.
season_positions <- function(season, league, complete, have = NULL, get = espn_get) {
  set <- get(season, league, list(view = "mSettings"))
  regular <- set$settings$scheduleSettings$matchupPeriodCount
  weeks <- seq_len(min(complete, regular))
  if (!length(weeks)) return(NULL)

  keep <- NULL
  if (is.data.frame(have) && nrow(have)) {
    keep <- have[have$seasonId == season & have$scoringPeriodId %in% setdiff(weeks, max(weeks)), ]
  }
  todo <- setdiff(weeks, keep$scoringPeriodId)

  fresh <- do.call(rbind, lapply(todo, function(sp) {
    p <- get(season, league, list(view = "mBoxscore", view = "mMatchupScore", scoringPeriodId = sp),
             filter = list(schedule = list(filterMatchupPeriodIds = list(value = list(sp)))))
    g <- grade_week_positions(p, sp)
    if (is.null(g)) return(NULL)
    g <- g[g$matchupPeriodId == sp, ]
    data.frame(
      seasonId = season, scoringPeriodId = g$scoringPeriodId, teamId = g$teamId,
      abbrev = NA_character_, g[, unname(POSITIONS)], stringsAsFactors = FALSE
    )
  }))
  if (is.null(fresh)) return(keep)
  rbind(keep[, names(fresh)], fresh)
}
