# Lineup efficiency from one scoring period's ESPN box-score payload.
#
# Shared by the updater (current season, fetched live) and R/bake-lineups.R
# (past seasons, read from the raw snapshot), so both grade lineups the same
# way. Base R, jsonlite, and httr for the live fetch -- the container has
# nothing else.
#
# Input is the parsed payload of view=mBoxscore&view=mMatchupScore for one
# scoringPeriodId (simplifyVector = FALSE). Output is one row per team:
#
#   actual     points the started lineup scored
#   optimal    best legal lineup from the same roster, in hindsight
#   autopilot  actual points of the lineup ESPN's projections would have
#              started; NA when the payload carries no projections
#   benchBest  the benched player the optimal lineup most wanted, and his points

# ESPN lineupSlotId -> label, for the slots this league could use.
SLOTS <- c(`0` = "QB", `2` = "RB", `3` = "RB/WR", `4` = "WR", `5` = "WR/TE",
           `6` = "TE", `7` = "OP", `16` = "D/ST", `17` = "K", `23` = "FLEX")
BENCH <- c(20L, 21L)   # bench, IR

# Fill order for the greedy pass: single-position slots first, then the flex
# slots from narrowest to widest. Because each flex slot accepts a superset of
# the ones before it, taking the best eligible player for each slot in this
# order is optimal -- a player held back for a narrow slot can never be the
# one a wider slot needed.
FILL_ORDER <- c(0L, 2L, 4L, 6L, 16L, 17L, 3L, 5L, 23L, 7L)

#' Points for this scoring period from one roster entry: actual (statSourceId
#' 0) or projected (1). appliedStatTotal is the actual total ESPN shows.
entry_points <- function(e, sp, source = 0L) {
  if (source == 0L && !is.null(e$playerPoolEntry$appliedStatTotal)) {
    return(as.numeric(e$playerPoolEntry$appliedStatTotal))
  }
  for (s in e$playerPoolEntry$player$stats) {
    if (identical(as.integer(s$scoringPeriodId), as.integer(sp)) &&
        identical(as.integer(s$statSourceId), source)) return(as.numeric(s$appliedTotal))
  }
  if (source == 0L) 0 else NA_real_
}

#' Greedy best lineup. `score` ranks the players; returns the indices started,
#' named by the slot id each one fills.
best_lineup <- function(eligible, score, counts) {
  taken <- logical(length(score))
  picked <- integer(0)
  for (slot in FILL_ORDER) {
    n <- counts[[as.character(slot)]]
    if (is.null(n) || n < 1) next
    for (k in seq_len(n)) {
      ok <- which(!taken & vapply(eligible, function(s) slot %in% s, logical(1)) & !is.na(score))
      if (!length(ok)) break
      best <- ok[which.max(score[ok])]
      taken[best] <- TRUE
      picked <- c(picked, stats::setNames(best, slot))
    }
  }
  picked
}

#' One team's entries -> its efficiency row.
grade_team <- function(entries, sp, counts) {
  if (!length(entries)) return(NULL)
  slot  <- vapply(entries, function(e) as.integer(e$lineupSlotId), integer(1))
  pts   <- vapply(entries, entry_points, numeric(1), sp = sp, source = 0L)
  proj  <- vapply(entries, entry_points, numeric(1), sp = sp, source = 1L)
  name  <- vapply(entries, function(e) e$playerPoolEntry$player$fullName %||% "?", character(1))
  elig  <- lapply(entries, function(e) as.integer(unlist(e$playerPoolEntry$player$eligibleSlots)))

  started <- !slot %in% BENCH
  opt <- best_lineup(elig, pts, counts)
  auto <- if (all(is.na(proj))) integer(0) else best_lineup(elig, proj, counts)

  # the benched player the optimal lineup most wanted
  missed <- setdiff(opt, which(started))
  miss <- if (length(missed)) missed[which.max(pts[missed])] else NA

  list(
    actual    = round(sum(pts[started]), 2),
    optimal   = round(sum(pts[opt]), 2),
    autopilot = if (length(auto)) round(sum(pts[auto]), 2) else NA_real_,
    benchBest = if (is.na(miss)) NA_character_ else name[miss],
    benchPts  = if (is.na(miss)) NA_real_ else round(pts[miss], 2)
  )
}

#' A whole scoring period -> data.frame, one row per team that played.
grade_week <- function(payload, sp, counts) {
  rows <- list()
  for (m in payload$schedule) {
    for (side in c("home", "away")) {
      t <- m[[side]]
      if (is.null(t)) next
      entries <- t$rosterForCurrentScoringPeriod$entries
      g <- grade_team(entries, sp, counts)
      if (is.null(g)) next
      opp <- m[[setdiff(c("home", "away"), side)]]
      rows[[length(rows) + 1]] <- data.frame(
        scoringPeriodId = as.integer(sp),
        matchupPeriodId = as.integer(m$matchupPeriodId),
        teamId = as.integer(t$teamId),
        opponentId = if (is.null(opp)) NA_integer_ else as.integer(opp$teamId),
        g, stringsAsFactors = FALSE
      )
    }
  }
  if (!length(rows)) return(NULL)
  do.call(rbind, rows)
}

`%||%` <- function(a, b) if (is.null(a)) b else a

# ── current season (updater) ─────────────────────────────────────────────────
# fflr parses into data frames, but the grader walks the raw nested payload, so
# the updater asks ESPN directly -- the same request R/snapshot-espn.R made, and
# like everything live, no cookie: the league is public.

ESPN_BASE <- "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl"

espn_get <- function(season, league, query, filter = NULL) {
  hdr <- if (is.null(filter)) NULL
         else httr::add_headers(`x-fantasy-filter` = jsonlite::toJSON(filter, auto_unbox = TRUE))
  r <- httr::GET(sprintf("%s/seasons/%d/segments/0/leagues/%s", ESPN_BASE, season, league),
                 query = query, httr::accept_json(), hdr)
  httr::stop_for_status(r)
  jsonlite::fromJSON(httr::content(r, as = "text", encoding = "UTF-8"), simplifyVector = FALSE)
}

#' Grade every completed regular-season week of `season`, in lineups.json's
#' shape. Weeks already in `have` (the previous file) are kept as they are,
#' except the most recent, which is regraded so a Tuesday stat correction lands.
#' `get` is espn_get wrapped in the updater's throttle. `abbrev` and `opponent`
#' are left as teamIds for the caller's crosswalk.
season_lineups <- function(season, league, complete, have = NULL, get = espn_get) {
  set <- get(season, league, list(view = "mSettings"))
  counts  <- set$settings$rosterSettings$lineupSlotCounts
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
    g <- grade_week(p, sp, counts)
    if (is.null(g)) return(NULL)
    g <- g[g$matchupPeriodId == sp, ]
    data.frame(
      seasonId = season, scoringPeriodId = g$scoringPeriodId, teamId = g$teamId,
      abbrev = NA_character_, opponentId = g$opponentId, opponent = NA_character_,
      actual = g$actual, optimal = g$optimal, autopilot = g$autopilot,
      opponentActual = g$actual[match(g$opponentId, g$teamId)],
      benchBest = g$benchBest, benchPts = g$benchPts, stringsAsFactors = FALSE
    )
  }))
  if (is.null(fresh)) return(keep)
  if (!is.null(keep)) keep$opponentId <- keep$opponentId %||% NA_integer_
  rbind(keep[, names(fresh)], fresh)
}
