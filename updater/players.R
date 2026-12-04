# This week's rosters player by player, and the log of how they got there.
#
# live.json is one row per team, which is all a scoreboard needs. Two things
# need the players underneath it:
#
#   players.json   every roster entry's position, projection, points, stat line
#                  and how much of his game is left -- what /live/ simulates
#                  the week from (starters only) and /matchup/ lists
#   games.json     the NFL week: score, clock, network, who has the ball
#   log/*.csv      the same things over time, appended as they change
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

# ESPN's proTeamId -> the abbreviation its own scoreboard prints. Vendored
# because the scoreboard only names the teams PLAYING this week, and a starter
# left in on his bye is exactly the row that most needs a label. Checked
# against the week-13 scoreboard, 2026-12-04; 31 and 32 were never issued.
PRO_TEAMS <- c(`1` = "ATL", `2` = "BUF", `3` = "CHI", `4` = "CIN", `5` = "CLE", `6` = "DAL",
  `7` = "DEN", `8` = "DET", `9` = "GB", `10` = "TEN", `11` = "IND", `12` = "KC",
  `13` = "LV", `14` = "LAR", `15` = "MIA", `16` = "MIN", `17` = "NE", `18` = "NO",
  `19` = "NYG", `20` = "NYJ", `21` = "PHI", `22` = "ARI", `23` = "PIT", `24` = "LAC",
  `25` = "SF", `26` = "SEA", `27` = "TB", `28` = "WSH", `29` = "CAR", `30` = "JAX",
  `33` = "BAL", `34` = "HOU")
pro_abbrev <- function(id) unname(PRO_TEAMS[as.character(id)])

#' A box-score line from ESPN's raw stat ids: "28/43, 315 yds, 2 INT · 5 car,
#' 26 yds". Built here rather than in the page so no script has to carry the
#' id table -- and it is the same payload already fetched for the points, so
#' the line costs no request. NA until the player's game has a stat in it.
#'
#' The ids, read off week 13 of 2026 against the box score: passing 0 att,
#' 1 cmp, 3 yds, 4 TD, 20 INT; rushing 23/24/25; receiving 53 rec, 42 yds,
#' 43 TD; 72 fumbles lost; 19/26/44 two-point conversions thrown, run, caught;
#' kicking 83/84 FG made/tried, 86/87 XP; a defence's 120 points allowed,
#' 99 sacks, 95 INT, 96 fumbles recovered, 101-104 return TDs.
stat_line <- function(s, pos) {
  if (!length(s)) return(NA_character_)
  g <- function(id) { v <- s[[as.character(id)]]; if (is.null(v)) 0 else as.numeric(v) }
  n <- function(v, unit) if (v == 1 && unit %in% c("TD", "INT")) unit else sprintf("%d %s", as.integer(v), unit)
  some <- function(...) { x <- c(...); paste(x[nzchar(x)], collapse = ", ") }
  if (identical(pos, "DST")) {
    td <- g(101) + g(102) + g(103) + g(104)
    return(some(n(g(120), "PA"),
                if (g(99) > 0) sprintf("%g sck", g(99)) else "",
                if (g(95) > 0) n(g(95), "INT") else "",
                if (g(96) > 0) n(g(96), "FR") else "",
                if (td > 0) n(td, "TD") else ""))
  }
  if (identical(pos, "K")) {
    out <- some(if (g(84) > 0) sprintf("%d/%d FG", as.integer(g(83)), as.integer(g(84))) else "",
                if (g(87) > 0) sprintf("%d/%d XP", as.integer(g(86)), as.integer(g(87))) else "")
    return(if (nzchar(out)) out else NA_character_)
  }
  parts <- c(
    if (g(0) > 0) some(sprintf("%d/%d", as.integer(g(1)), as.integer(g(0))), n(g(3), "yds"),
                       if (g(4) > 0) n(g(4), "TD") else "", if (g(20) > 0) n(g(20), "INT") else ""),
    if (g(23) > 0) some(n(g(23), "car"), n(g(24), "yds"), if (g(25) > 0) n(g(25), "TD") else ""),
    if (g(53) > 0) some(n(g(53), "rec"), n(g(42), "yds"), if (g(43) > 0) n(g(43), "TD") else ""),
    if (g(19) + g(26) + g(44) > 0) n(g(19) + g(26) + g(44), "2PT"),
    if (g(72) > 0) n(g(72), "FUM")
  )
  if (length(parts)) paste(parts, collapse = "; ") else NA_character_
}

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
  # the week's stat block from one source: 0 is what happened, 1 the projection
  block <- function(p, source) {
    for (s in p$stats) {
      if (identical(as.integer(s$scoringPeriodId), as.integer(week)) &&
          identical(as.integer(s$statSourceId), source) &&
          !is.null(s$appliedTotal)) return(s)
    }
    NULL
  }
  num <- function(x) if (is.null(x)) NA_real_ else as.numeric(x)
  rows <- list()
  for (m in dat$schedule) {
    for (side in c("home", "away")) {
      t <- m[[side]]
      for (e in t$rosterForCurrentScoringPeriod$entries) {
        p <- e$playerPoolEntry$player
        slot <- as.integer(e$lineupSlotId)
        pos <- unname(POSITIONS[as.character(p$defaultPositionId %||% 0L)])
        got <- block(p, 0L); exp <- block(p, 1L)
        rows[[length(rows) + 1L]] <- data.frame(
          seasonId  = as.integer(season),
          week      = as.integer(week),
          matchupId = as.integer(m$id),
          teamId    = as.integer(t$teamId),
          playerId  = as.integer(p$id %||% e$playerId),
          name      = p$fullName %||% NA_character_,
          slot      = if (slot %in% BENCH) "BE" else unname(SLOTS[as.character(slot)]) %||% NA_character_,
          pos       = pos,
          proTeam   = as.integer(p$proTeamId %||% 0L),
          proj      = num(exp$appliedTotal),
          actual    = num(got$appliedTotal),
          # ESPN's own upside for the projection; the page shows it, nothing
          # here simulates from it
          ceil      = num(exp$appliedTotalCeiling),
          injury    = p$injuryStatus %||% NA_character_,
          line      = stat_line(got$stats, pos),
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
    # What /matchup/'s strip shows. Every one of these is optional upstream --
    # `situation` only exists while a game is live -- so each falls back to NA
    # on its own and costs the page a detail, never the row.
    side <- function(which) {
      for (x in c1$competitors) if (identical(x$homeAway, which)) return(x)
      NULL
    }
    h <- side("home"); a <- side("away"); sit <- c1$situation
    tv <- unlist(lapply(c1$broadcasts, function(b) b$names))
    data.frame(gameId = as.character(ev$id), kickoff = ev$date, state = state,
               period = period, clock = clock, left = round(left, 4),
               teamA = teams[1], teamB = teams[2],
               home = h$team$abbreviation %||% NA_character_,
               away = a$team$abbreviation %||% NA_character_,
               homeId = as.integer(h$team$id %||% NA), awayId = as.integer(a$team$id %||% NA),
               homeScore = as.integer(h$score %||% NA), awayScore = as.integer(a$score %||% NA),
               detail = st$type$shortDetail %||% NA_character_,
               tv = if (length(tv)) paste(tv, collapse = "/") else NA_character_,
               poss = as.integer(sit$possession %||% NA),
               redzone = isTRUE(sit$isRedZone),
               down = sit$shortDownDistanceText %||% NA_character_,
               stringsAsFactors = FALSE)
  })
  if (!length(rows)) return(NULL)
  do.call(rbind, rows)
}

#' Every roster entry with his game attached: players.json.
#'
#' Starters only until 2026-12-04; the bench came along for /matchup/, which
#' lists it. /live/'s simulation drops `slot == "BE"` itself, and an older
#' copy of that page meeting this file fails its own reconciliation against
#' live.json and simulates whole rosters, which is what that check is for.
#'
#' A player whose pro team has no game this week is on a bye -- `left` 0, he
#' has nothing to add. When the scoreboard could not be had at all `left` is
#' NA throughout, and the page falls back to simulating whole rosters rather
#' than guessing at clocks.
roster_with_games <- function(players, games) {
  d <- players
  d$nfl <- pro_abbrev(d$proTeam)
  if (is.null(games)) {
    d$gameId <- NA_character_; d$opp <- NA_integer_
    d$state <- NA_character_;  d$left <- NA_real_
    d$vs <- NA_character_
    return(d)
  }
  a <- match(d$proTeam, games$teamA)
  b <- match(d$proTeam, games$teamB)
  g <- ifelse(is.na(a), b, a)
  d$gameId <- games$gameId[g]
  d$opp    <- ifelse(is.na(a), games$teamA[b], games$teamB[a])
  d$state  <- ifelse(is.na(g), "bye", games$state[g])
  d$left   <- ifelse(is.na(g), 0, games$left[g])
  # "@NE" on the road, "NE" at home, as a box score writes it
  d$vs     <- ifelse(is.na(g), NA_character_,
                     paste0(ifelse(games$homeId[g] == d$proTeam, "", "@"), pro_abbrev(d$opp)))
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

#' Record one pass: every roster entry, every game clock, every team total,
#' every stat line.
record_live <- function(dir, season, week, players, games, teams, seen) {
  taken <- format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z")
  n <- c(
    players = log_changes(dir, "players", season, week,
      players[c("teamId", "playerId", "name", "slot", "pos", "proTeam", "proj", "actual")],
      c("teamId", "playerId"), seen, taken),
    games = log_changes(dir, "games", season, week,
      games[c("gameId", "teamA", "teamB", "state", "period", "clock")],
      "gameId", seen, taken),
    teams = log_changes(dir, "teams", season, week, teams, "teamId", seen, taken),
    # A table of its own rather than a column on `players`: that file's
    # columns are fixed by its header, and a stat line changes on plays that
    # move no points. From 2026-12-04 (week 13's Sunday); what /matchup/'s
    # feed reads to say WHAT happened when a score jumps.
    lines = log_changes(dir, "lines", season, week,
      players[!is.na(players$line), c("teamId", "playerId", "line")],
      c("teamId", "playerId"), seen, taken)
  )
  if (sum(n)) message(ts(), "  log        ", paste(n, names(n), collapse = ", "))
  invisible(n)
}
