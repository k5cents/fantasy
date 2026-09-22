#!/usr/bin/env Rscript
# PID 1 in the gaa-trade container: fflr::evaluate_trade() over HTTP.
#
# Everything else on the site is precomputed into /data/ on a schedule, but a
# trade can't be: there are billions of them, and the answer depends on which
# players someone picks. So this is the one place the site runs R at view time.
# It shares the updater's image (same pinned fflr, same crosswalk) and nothing
# else -- no volume, no port on the host. gaa-web's Caddy proxies /api/* to it
# over the compose network.
#
#   GET /api/trade/rosters
#       every roster in the league, owner abbrevs, this week's projections
#   GET /api/trade/evaluate?team=KIER&give=1,2&receive=3&span=..&baseline=..
#       evaluate_trade() for `team`, with its warnings. `span` is week, next4,
#       rest, or played (actual points for the weeks already in the books);
#       `baseline` is the waiver stand-in's rank, 0 for rosters only.
#
# httpuv rather than plumber: two GET routes don't need a framework, and
# plumber would pull in ~30 packages for the Pi to install. httpuv is already a
# dependency of half of CRAN and has arm64 binaries on PPM.
#
# Single-threaded: a rest-of-season evaluation (one ESPN request per week plus
# one per position for the waiver pool, ~7.5 s on the Mac and roughly twice
# that on the Pi) blocks every other request while it runs. For a ten-person
# league that is fine, and the cache below means a second look at the same
# trade is instant.
#
# Locally, SITE_DIR=_site also serves the built site from the same port, so the
# page and its API share an origin exactly as they do behind Caddy:
#
#   make trade      # render, then http://localhost:8898/trade/

suppressPackageStartupMessages({
  library(fflr)
  library(jsonlite)
  library(httpuv)
})

here <- function(f) file.path(dirname(sub("--file=", "", grep("--file=", commandArgs(), value = TRUE)[1])), f)
source(here("writers.R"))    # ts()
Sys.setenv(TEAMS_JSON = here("teams.json"))
source(here("join.R"))       # TEAMS, gaa_join()

LEAGUE <- Sys.getenv("FFL_LEAGUE_ID", "252353")
PORT   <- as.integer(Sys.getenv("PORT", "8771"))
SITE   <- Sys.getenv("SITE_DIR")
options(fflr.leagueId = LEAGUE)

# base R has this from 4.4; the Mac's R is older than the container's
`%||%` <- function(x, y) if (is.null(x)) y else x

# A trade is at most a handful of players a side; anything bigger is a
# malformed or hostile request, not a trade.
MAX_SIDE <- 8L

# Every evaluation that misses the cache costs ESPN one request per week scored
# (eleven or so for the rest of the season). A public endpoint with no ceiling
# would let anyone turn this Pi into a load generator pointed at ESPN, so cap
# the misses globally. Generous for the league; a wall for a script.
RATE_N      <- 30L
RATE_WINDOW <- 600

# ── cache ───────────────────────────────────────────────────────────────────
# Rosters move with every waiver claim, so nothing is kept long: long enough
# that someone flipping between two versions of a trade isn't re-asking ESPN
# each time, short enough that a pickup shows up before anyone notices.

cache <- new.env(parent = emptyenv())

cached <- function(key, ttl, fn) {
  hit <- cache[[key]]
  if (!is.null(hit) && as.numeric(Sys.time()) - hit$at < ttl) return(hit$value)
  value <- fn()
  assign(key, list(at = as.numeric(Sys.time()), value = value), envir = cache)
  value
}

misses <- numeric()
rate_ok <- function() {
  now <- as.numeric(Sys.time())
  misses <<- misses[misses > now - RATE_WINDOW]
  if (length(misses) >= RATE_N) return(FALSE)
  misses <<- c(misses, now)
  TRUE
}

# ── the league ──────────────────────────────────────────────────────────────

#' Season and week in play. `ffl_info()` is a live request, so it is cached;
#' an hour is plenty, since the week only turns over on Tuesday morning.
league_now <- function() {
  cached("info", 3600, function() {
    info <- ffl_info()
    list(season = info$currentSeason, week = info$currentScoringPeriod)
  })
}

#' The week "rest" runs through, and the trade deadline.
#'
#' Asks `fflr:::last_regular_week()` rather than re-deriving it, so the page's
#' "weeks 3-13" label is the same span `evaluate_trade(scoringPeriodId =
#' "rest")` actually scores. An internal, but of the fflr pinned in the
#' Dockerfile, so it can't move underneath this.
league_settings <- function(season) {
  cached("settings", 3600, function() {
    dat <- ffl_api(view = "mSettings", seasonId = season)
    deadline <- dat$settings$tradeSettings$deadlineDate
    list(
      restThrough = fflr:::last_regular_week(dat),
      # epoch milliseconds, like every ESPN date
      deadline = if (is.null(deadline)) NULL else
        format(as.POSIXct(deadline / 1000, origin = "1970-01-01"), "%Y-%m-%dT%H:%M:%S%z")
    )
  })
}

#' One row per rostered player, keyed by owner abbrev like every other file.
rosters <- function() {
  now <- league_now()
  cached("rosters", 300, function() {
    r <- team_roster(scoringPeriodId = now$week, seasonId = now$season)
    r <- do.call(rbind, lapply(r, as.data.frame))
    r <- gaa_join(r)
    keep <- c("teamId", "abbrev", "lineupSlot", "playerId", "firstName",
              "lastName", "proTeam", "position", "injuryStatus", "projectedScore")
    r <- r[, keep]
    rownames(r) <- NULL   # else toJSON() adds each row's AGUS.1 as `_row`
    # factors would serialise fine, but as strings the page can't mistake
    # them for their integer codes
    r[] <- lapply(r, function(x) if (is.factor(x)) as.character(x) else x)
    c(now, league_settings(now$season), list(
      updated = format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z"),
      players = r
    ))
  })
}

#' Owner abbrev -> this season's ESPN teamId, through the crosswalk.
team_id <- function(abbrev, season) {
  id <- TEAMS$teamId[TEAMS$seasonId == season & TEAMS$abbrev == abbrev]
  if (length(id) != 1L) stop(sprintf("no team %s in %s", abbrev, season), call. = FALSE)
  id
}

#' The weeks each span covers. Resolved here rather than in the page so the
#' page never has to know where the regular season ends -- `restThrough` comes
#' from the same `fflr:::last_regular_week()` evaluate_trade("rest") uses.
#'
#' "played" is hindsight: actual points for the weeks before the one in play,
#' with each week's rosters as they stood then. It fails, with fflr's own
#' message, for any player who wasn't on the same roster in every one of those
#' weeks -- a hypothetical can't be scored from a lineup that never existed.
span_weeks <- function(span, now) {
  end <- league_settings(now$season)$restThrough
  switch(span,
    week   = now$week,
    next4  = seq(now$week, max(now$week, min(now$week + 3L, end))),
    rest   = "rest",
    played = if (now$week > 1L) seq_len(now$week - 1L) else
      stop("no weeks have been played yet", call. = FALSE)
  )
}

#' The trade, scored. Warnings (a passed trade deadline, most likely) are
#' collected and returned beside the rows rather than printed to a log nobody
#' reads -- they change what the numbers mean, so they belong on the page.
#'
#' `baseline` is evaluate_trade()'s waiver stand-in: 0 scores the rosters
#' alone (fflr's behaviour before 2026-09-22), n lets every lineup, before and
#' after, start the nth-best available player at each position. Without one a
#' lone QB's bye week scored 0 and any trade filling it looked like a steal.
evaluate <- function(team, give, receive, span, baseline) {
  now <- league_now()
  tid <- team_id(team, now$season)
  # Hindsight scores actual points, and so would the stand-in: the "best
  # available player" becomes whichever free agent happened to have a big
  # week, i.e. perfect foresight. Tried 2026-09-22: it started 9 stand-ins per
  # team across two weeks and zeroed every trade. Rosters only, then.
  if (span == "played") baseline <- 0L
  key <- paste("eval", now$season, tid, span, baseline,
               paste(sort(give), collapse = ","), paste(sort(receive), collapse = ","))
  hit <- cache[[key]]
  if (is.null(hit) && !rate_ok()) {
    stop(structure(class = c("rate_limited", "error", "condition"), list(
      message = "Too many trades evaluated in the last ten minutes -- try again shortly.",
      call = NULL
    )))
  }
  cached(key, 300, function() {
    weeks <- span_weeks(span, now)
    warns <- character()
    rows <- withCallingHandlers(
      evaluate_trade(
        teamId = tid, give = give, receive = receive,
        seasonId = now$season,
        # weeks are always passed rather than left to the default, which would
        # spend a live ffl_info() request working out what week it is
        scoringPeriodId = weeks,
        useScore = if (span == "played") "actualScore" else "projectedScore",
        replacement = baseline > 0L,
        replacementRank = max(baseline, 1L)
      ),
      warning = function(w) {
        warns <<- c(warns, conditionMessage(w))
        invokeRestart("muffleWarning")
      }
    )
    rows <- as.data.frame(rows)
    # evaluate_trade() carries no seasonId, and gaa_join() returns a frame
    # without one UNCHANGED -- ESPN's AGUS and COMP would leak through
    rows$seasonId <- now$season
    rows <- gaa_join(rows)
    rownames(rows) <- NULL
    list(
      season = now$season, span = span, baseline = baseline, team = team,
      partner = setdiff(unique(rows$abbrev), team)[1],
      actual = span == "played",
      # I(): auto_unbox would turn a lone warning into a bare string
      warnings = I(warns),
      rows = rows
    )
  })
}

# ── HTTP ────────────────────────────────────────────────────────────────────

json <- function(status, body) {
  list(
    status = status,
    headers = list(
      "Content-Type" = "application/json; charset=utf-8",
      # the server-side cache is the one that matters; a browser holding its
      # own copy of a roster would show a player already traded away
      "Cache-Control" = "no-store"
    ),
    body = toJSON(body, auto_unbox = TRUE, dataframe = "rows", na = "null",
                  null = "null", digits = 4)
  )
}

query <- function(qs) {
  qs <- sub("^\\?", "", qs %||% "")
  if (!nzchar(qs)) return(list())
  kv <- strsplit(strsplit(qs, "&", fixed = TRUE)[[1]], "=", fixed = TRUE)
  setNames(
    lapply(kv, function(x) if (length(x) > 1) decodeURIComponent(x[2]) else ""),
    vapply(kv, `[`, "", 1)
  )
}

#' A comma-separated list of player IDs. Strict: anything that isn't an integer
#' is a 400, never coerced to NA and passed on to ESPN. D/ST IDs are negative.
ids <- function(x) {
  if (is.null(x) || !nzchar(x)) return(integer())
  parts <- strsplit(x, ",", fixed = TRUE)[[1]]
  if (!all(grepl("^-?[0-9]{1,9}$", parts))) stop("player ids must be integers", call. = FALSE)
  unique(as.integer(parts))
}

bad <- function(msg) json(400L, list(error = msg))

route <- function(req) {
  if (req$REQUEST_METHOD != "GET") return(json(405L, list(error = "GET only")))
  path <- req$PATH_INFO

  if (path == "/api/trade/rosters") {
    return(json(200L, rosters()))
  }

  if (path == "/api/trade/evaluate") {
    q <- query(req$QUERY_STRING)
    team <- q$team %||% ""
    if (!grepl("^[A-Z]{4}$", team)) return(bad("`team` must be an owner abbrev"))
    give <- tryCatch(ids(q$give), error = function(e) NULL)
    receive <- tryCatch(ids(q$receive), error = function(e) NULL)
    if (is.null(give) || is.null(receive)) return(bad("player ids must be integers"))
    if (!length(give) || !length(receive)) return(bad("a trade needs players on both sides"))
    if (length(give) > MAX_SIDE || length(receive) > MAX_SIDE) {
      return(bad(sprintf("at most %d players a side", MAX_SIDE)))
    }
    span <- q$span %||% "week"
    if (!span %in% c("week", "next4", "rest", "played")) {
      return(bad("`span` is week, next4, rest or played"))
    }
    baseline <- q$baseline %||% "1"
    if (!baseline %in% c("0", "1", "2", "3")) return(bad("`baseline` is 0 to 3"))
    return(json(200L, evaluate(team, give, receive, span, as.integer(baseline))))
  }

  json(404L, list(error = "not found"))
}

app <- list(
  call = function(req) {
    t0 <- Sys.time()
    res <- tryCatch(route(req),
      rate_limited = function(e) json(429L, list(error = conditionMessage(e))),
      # fflr's own stop()s are written for a person -- "player(s) 4242335 are
      # not on team 6's roster" -- and almost always mean the rosters moved
      # since the page loaded them, so they go back verbatim as a 422 for the
      # page to explain, rather than as a 500
      error = function(e) json(422L, list(error = conditionMessage(e)))
    )
    message(ts(), "  ", res$status, "  ", req$PATH_INFO,
            if (nzchar(req$QUERY_STRING %||% "")) req$QUERY_STRING, "  ",
            round(as.numeric(Sys.time() - t0, units = "secs"), 1), "s")
    res
  },
  # a static path answers 404 for anything it can't find rather than falling
  # through, so /api has to be carved out of it explicitly
  staticPaths = if (nzchar(SITE)) list(
    "/" = staticPath(SITE, indexhtml = TRUE),
    "/api" = excludeStaticPath()
  )
)

message(ts(), "  gaa-trade listening on :", PORT, " for league ", LEAGUE,
        if (nzchar(SITE)) paste0(", serving ", SITE))
runServer("0.0.0.0", PORT, app)
