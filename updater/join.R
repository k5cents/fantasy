# Map ESPN's per-season teamId to the owner abbreviation.
#
# ESPN recycles teamIds between owners, and its own `abbrev` is whatever the
# owner set their team name to that year. The crosswalk is what makes a colour
# or a record mean the same person across eleven seasons. Vendored as JSON so
# the container never needs the `k5` package.

TEAMS_PATH <- Sys.getenv("TEAMS_JSON", "teams.json")
if (!file.exists(TEAMS_PATH)) stop("crosswalk not found: ", TEAMS_PATH)
TEAMS <- jsonlite::fromJSON(TEAMS_PATH)

#' Replace ESPN's abbrev with the owner abbrev, keyed on season and teamId.
gaa_join <- function(dat) {
  if (!all(c("seasonId", "teamId") %in% names(dat))) return(dat)
  key <- paste(dat$seasonId, dat$teamId)
  ref <- paste(TEAMS$seasonId, TEAMS$teamId)
  owner <- TEAMS$abbrev[match(key, ref)]
  # an unmapped team means a new owner the crosswalk hasn't seen; keep ESPN's
  # label rather than dropping the row
  if (anyNA(owner)) {
    missing <- unique(dat$teamId[is.na(owner)])
    message(ts(), "  WARN unmapped teamId(s): ", paste(missing, collapse = ", "))
    owner[is.na(owner)] <- as.character(dat$abbrev)[is.na(owner)]
  }
  dat$abbrev <- owner
  dat
}
