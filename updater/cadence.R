# When to fetch, and how long to wait.
#
# TZ comes from the container environment (America/New_York), so as.POSIXlt()
# is DST-correct and no offset is ever written down. majorpool hardcodes -4
# with a comment admitting it needs manual adjustment; that bug is wrong from
# November through mid-March, which is the entire fantasy playoff run.

QUIET_UNTIL <- 8L   # no upstream calls before 08:00 local

is_quiet <- function(now = Sys.time()) {
  as.POSIXlt(now)$hour < QUIET_UNTIL
}

#' NFL game windows: Sunday from noon, Monday and Thursday from 19:00.
#'
#' Each window runs past midnight into the following day. A late kickoff is
#' still going at 23:30 before overtime, and the half hour after midnight is
#' exactly when a Sunday-night comeback decides someone's week -- so the
#' spillover hours are part of the window, not an edge case. `pass()` checks
#' this before the quiet-hours guard for the same reason.
is_gametime <- function(now = Sys.time()) {
  lt <- as.POSIXlt(now)
  h <- lt$hour
  d <- lt$wday            # 0 = Sunday
  (d == 0L && h >= 12L) ||               # Sunday, from the 1pm window
    (d == 1L && (h < 1L || h >= 19L)) || # Sunday spillover, then MNF
    (d == 2L && h < 1L) ||               # MNF spillover
    (d == 4L && h >= 19L) ||             # TNF
    (d == 5L && h < 1L)                  # TNF spillover
}

#' Seconds to sleep before the next pass.
#'
#' Doubling on consecutive failures keeps a broken upstream from being hammered,
#' and caps at 15 minutes so recovery is still prompt.
next_delay <- function(mode, fails = 0L) {
  base <- switch(mode,
    live      = 60,
    idle      = 300,
    offseason = 6 * 3600,
    sleep     = 900,
    300
  )
  if (fails > 0L) min(base * 2^fails, 900) else base
}

#' True once `every` seconds have passed since the last recorded run of `what`.
due <- function(state, what, every, now = Sys.time()) {
  last <- state[[what]]
  if (is.null(last) || difftime(now, last, units = "secs") >= every) {
    state[[what]] <- now
    TRUE
  } else {
    FALSE
  }
}
