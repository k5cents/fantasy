# Writing JSON the web container serves.

#' Write via a temporary file and rename.
#'
#' POSIX rename(2) is atomic within a filesystem. Without this the web
#' container will eventually serve a half-written file to a polling browser,
#' which surfaces as an intermittent JSON parse error and is miserable to
#' track down.
write_atomic <- function(x, path) {
  tmp <- paste0(path, ".tmp")
  jsonlite::write_json(x, tmp, auto_unbox = TRUE, digits = 4, na = "null")
  file.rename(tmp, path)
}

#' Fetch, validate and write one file. Returns TRUE on success.
#'
#' Two guards matter more than they look:
#'
#'  - On any error the previous file is left untouched, so the site keeps
#'    showing the last good numbers instead of an error.
#'  - A zero-row result is treated as failure, not as data. `league_simulation()`
#'    and `live_scoring()` both return a bare data.frame() before the draft, so
#'    without this August would overwrite a good file with an empty one.
refresh <- function(dir, name, fn, join = TRUE) {
  dat <- tryCatch(fn(), error = function(e) {
    message(ts(), "  ", name, "  FAILED: ", conditionMessage(e))
    NULL
  })
  if (is.null(dat) || !is.data.frame(dat) || nrow(dat) == 0L) {
    if (!is.null(dat)) message(ts(), "  ", name, "  empty, keeping previous")
    return(FALSE)
  }
  if (join) dat <- gaa_join(dat)
  write_atomic(dat, file.path(dir, name))
  message(ts(), "  ", name, "  ", nrow(dat), " rows")
  TRUE
}

ts <- function() format(Sys.time(), "%Y-%m-%d %H:%M:%S")

#' The last matchup period whose results are locked in.
#'
#' `week` is the period in PLAY; `complete` is the last one whose results are
#' locked in, which is what every cumulative page is "through". They differ for
#' most of a week: standings still show week 1 on a Sunday afternoon while ESPN
#' has already called it week 2. allFinal always describes state$week, so it is
#' the only thing this has to consult -- and if it is stale the page's own
#' min() against the scores clamps it. 0 means nothing has been played yet.
complete_week <- function(state) {
  if (is.null(state$week)) return(NULL)
  if (isTRUE(state$allFinal)) state$week else state$week - 1L
}

#' Append the current simulation to the odds history.
#'
#' ESPN only ever serves its latest simulation, so a trend line has to be
#' recorded as it happens -- nothing can be backfilled. ESPN reruns it several
#' times a week, not just after each matchup, so every snapshot that differs
#' from the last one recorded is kept, stamped with when it was taken and the
#' last completed week (0 = preseason) for the page's week ticks. An unchanged
#' sim is skipped, so the file grows with ESPN's reruns rather than with our
#' hourly polling.
#'
#' Unlike every other file this one is not derived from ESPN on each pass, so
#' losing it loses history. An unreadable file is therefore left alone rather
#' than started over.
record_odds <- function(dir, week) {
  if (is.null(week) || week < 0L) return(FALSE)
  path <- file.path(dir, "odds.json")
  sim <- jsonlite::fromJSON(file.path(dir, "sim.json"))

  snap <- data.frame(
    seasonId   = sim$seasonId,
    week       = as.integer(week),
    taken      = format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z"),
    teamId     = sim$teamId,
    abbrev     = sim$abbrev,
    playoffPct = sim$playoffPct
  )
  snap <- snap[order(snap$teamId), ]

  old <- if (file.exists(path)) {
    tryCatch(jsonlite::fromJSON(path), error = function(e) {
      message(ts(), "  odds.json  UNREADABLE, not touching it: ", conditionMessage(e))
      FALSE
    })
  }
  if (isFALSE(old)) return(FALSE)

  if (is.data.frame(old) && nrow(old)) {
    old <- old[, names(snap)]
    prev <- old[old$seasonId == snap$seasonId[1], ]
    # rows are only ever appended, so the last one is the latest -- safer than
    # max() over timestamp strings whose UTC offset flips in November
    prev <- prev[prev$taken == prev$taken[nrow(prev)], ]
    prev <- prev[order(prev$teamId), ]
    if (nrow(prev) == nrow(snap) && identical(prev$teamId, snap$teamId) &&
        all(abs(prev$playoffPct - snap$playoffPct) < 1e-9)) {
      return(FALSE)
    }
    snap <- rbind(old, snap)
  }
  write_atomic(snap, path)
  message(ts(), "  odds.json  changed, snapshot after week ", week, ", ",
          nrow(snap) / length(sim$teamId), " snapshots total")
  TRUE
}

#' When the DATA last changed, as opposed to when the loop last ran.
#'
#' status.json is rewritten every pass as a heartbeat, so `updated` moves every
#' five minutes whether or not a number did. The site header needs the other
#' thing -- the last time a file the pages actually read was rewritten -- and
#' keying that on `updated` would have every page announcing fresh numbers all
#' afternoon with nothing behind them.
#'
#' Read off the mtimes rather than tracked in `state`: that survives a restart
#' of the container (which `state` does not, so a 3am restart would otherwise
#' report no data until the first write), and a writer added later cannot
#' forget to report itself. Costs one stat() per file per pass. The `.json$`
#' pattern also skips write_atomic()'s `.json.tmp` files.
data_changed <- function(dir) {
  f <- setdiff(list.files(dir, pattern = "\\.json$", full.names = TRUE),
               file.path(dir, "status.json"))
  if (!length(f)) return(NULL)
  max(file.mtime(f))
}

#' The heartbeat file. Uptime Kuma keyword-matches "ok" on this, which checks
#' the whole chain -- Cloudflare, both Caddys, the bind mount and ESPN
#' reachability -- in a single probe. A plain HTTP check would stay green with
#' a dead updater and eight-hour-old scores.
write_status <- function(dir, mode, state) {
  stale <- state$fails >= 3L
  changed <- data_changed(dir)
  stamp <- function(x) format(x, "%Y-%m-%dT%H:%M:%S%z")
  # NULL inside a list serialises as {} rather than being omitted
  write_atomic(Filter(Negate(is.null), list(
    status  = if (stale) "stale" else if (mode == "sleep") "sleep" else "ok",
    mode    = mode,
    season  = state$season,
    week    = state$week,
    complete = complete_week(state),
    # the last regular-season matchup period, and each period's scoring weeks
    # ({"14": [14, 15]}): playoff rounds run two NFL weeks
    regular = state$regular,
    periods = state$periods,
    updated = stamp(Sys.time()),
    # The loop sleeps next_delay() on this same mode the instant after this
    # returns, so this is where the countdown in the site header comes from --
    # deriving it in JavaScript instead would mean a second copy of the cadence
    # table, silently disagreeing with this one the next time it is tuned.
    # Still an estimate: a slow pass pushes it out, an error inside pass()
    # leaves this file behind entirely, and ONCE=1 never comes back at all.
    nextDue = stamp(Sys.time() + next_delay(mode, state$fails)),
    changed = if (!is.null(changed)) stamp(changed) else NULL,
    fails   = state$fails,
    staleSince = if (stale) stamp(state$firstFail) else NULL
  )), file.path(dir, "status.json"))
}
