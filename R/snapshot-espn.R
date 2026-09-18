#!/usr/bin/env Rscript
# Snapshot everything ESPN will still serve for past seasons, verbatim.
#
# With an espn_s2 cookie ESPN answers for every season back to 2015 -- 2015-2017
# through the leagueHistory endpoint, 2018 onward through the season endpoint --
# but that depends on a cookie that expires, and on ESPN not pruning old data.
# This saves the raw responses once, gzipped, so every later bake (lineups,
# drafts, transactions) reads from disk and never needs the cookie again.
#
#   ESPN_S2='...' Rscript R/snapshot-espn.R            # every past season
#   ESPN_S2='...' Rscript R/snapshot-espn.R 2017 2018  # just these
#
# The cookie is read from the environment only; it is never written anywhere.
# Existing files are skipped, so a run that dies part way can simply be rerun.

suppressPackageStartupMessages({
  library(httr)
  library(jsonlite)
})

LEAGUE <- 252353
BASE   <- "https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl"
OUT    <- file.path("raw", "espn")
PAUSE  <- 2   # seconds between requests; this is a one-off, there's no hurry

s2 <- Sys.getenv("ESPN_S2")
if (!nzchar(s2)) stop("set ESPN_S2 to the espn_s2 cookie value")
if (!dir.exists("R")) stop("run from the repo root")

args <- commandArgs(trailingOnly = TRUE)
seasons <- if (length(args)) as.integer(args) else 2015:2025

# 2015-2017 404 on the season endpoint even with a cookie; only leagueHistory
# serves them. It wraps the league in a one-element array.
endpoint <- function(y) {
  if (y <= 2017) list(path = sprintf("leagueHistory/%d", LEAGUE), q = list(seasonId = y))
  else list(path = sprintf("seasons/%d/segments/0/leagues/%d", y, LEAGUE), q = list())
}

manifest <- file.path(OUT, "manifest.csv")
log_row <- function(...) {
  row <- data.frame(..., fetched = format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z"))
  write.table(row, manifest, sep = ",", row.names = FALSE,
              col.names = !file.exists(manifest), append = file.exists(manifest))
}

#' GET one payload and save the body exactly as received. Returns the parsed
#' JSON (unwrapped from leagueHistory's array) or NULL.
fetch <- function(y, file, views, extra = list(), filter = NULL) {
  dest <- file.path(OUT, y, file)
  if (file.exists(dest)) {
    j <- fromJSON(gzfile(dest), simplifyVector = FALSE)
    return(if (is.null(names(j))) j[[1]] else j)
  }
  ep <- endpoint(y)
  q <- c(ep$q, setNames(as.list(views), rep("view", length(views))), extra)
  hdr <- if (is.null(filter)) NULL else add_headers(`x-fantasy-filter` = toJSON(filter, auto_unbox = TRUE))

  Sys.sleep(PAUSE)
  r <- GET(paste(BASE, ep$path, sep = "/"), query = q, accept_json(), hdr,
           config(cookie = paste0("espn_s2=", s2)),
           user_agent("gaa archive snapshot (k5cents)"))
  body <- content(r, as = "text", encoding = "UTF-8")
  log_row(season = y, file = file, status = status_code(r), bytes = nchar(body))

  if (status_code(r) != 200) {
    message(sprintf("  %d %-22s HTTP %d -- skipped", y, file, status_code(r)))
    return(NULL)
  }
  dir.create(dirname(dest), recursive = TRUE, showWarnings = FALSE)
  con <- gzfile(dest, "w"); writeLines(body, con); close(con)
  message(sprintf("  %d %-22s %7.1f KB", y, file, nchar(body) / 1024))

  j <- fromJSON(body, simplifyVector = FALSE)
  if (is.null(names(j))) j[[1]] else j
}

dir.create(OUT, recursive = TRUE, showWarnings = FALSE)

for (y in seasons) {
  message(y)

  # Season-level: settings (for the week map), teams and members, standings and
  # the whole schedule, end-of-season rosters, and the draft.
  league <- fetch(y, "league.json.gz",
                  c("mSettings", "mTeam", "mStandings", "mMatchup", "mRoster", "mStatus"))
  if (is.null(league)) next
  fetch(y, "draft.json.gz", c("mDraftDetail", "mSettings"))

  # matchupPeriodId -> its scoring periods. Playoff matchups span two weeks,
  # so the lineup payload is keyed by scoring period, filtered to its matchup.
  periods <- league$settings$scheduleSettings$matchupPeriods
  for (mp in names(periods)) {
    for (sp in unlist(periods[[mp]])) {
      fetch(y, sprintf("week-%02d.json.gz", sp),
            c("mBoxscore", "mMatchupScore", "mTransactions2"),
            extra = list(scoringPeriodId = sp),
            filter = list(schedule = list(filterMatchupPeriodIds = list(value = list(as.integer(mp))))))
    }
  }
}

m <- read.csv(manifest)
message(sprintf("\ndone: %d files, %.1f MB raw across %d seasons; %d non-200 responses",
                nrow(m), sum(m$bytes) / 2^20, length(unique(m$season)), sum(m$status != 200)))
