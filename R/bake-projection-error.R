#!/usr/bin/env Rscript
# Bake how wrong ESPN's projections are, from the raw ESPN snapshot: the model
# /live/ simulates the week in play from.
#
# Every box score in raw/espn/ since 2018 carries each player's projection
# beside what he then scored -- 133 weeks, about 11,000 starts. That is enough
# to stop guessing at three things the live simulation used to assume:
#
#   how far off     the spread of (scored - projected), by position and by how
#                   much was projected. A defence misses by 1.4x its projection
#                   and a quarterback by 0.4x; one number for both was wrong
#                   for each.
#   what shape      the misses themselves, as quantiles, instead of a gamma
#                   picked because it is skewed the right way.
#   who moves       the correlation between two players in the same NFL game,
#   together        by position and by whether they share a team -- which is
#                   what widens a stacked roster and moves two managers'
#                   scores together.
#
# Reads raw/espn/<season>/week-*.json.gz (see R/snapshot-espn.R) and writes
# static/archive/projection-error.json. No network, no cookie. Starters only:
# a benched player is projected, but nobody chose to start him, and the
# simulation only ever draws starters. 2015-2017 carry no projections at all.
#
#   Rscript R/bake-projection-error.R        (or `make model`)

suppressPackageStartupMessages(library(jsonlite))
if (!dir.exists("raw/espn")) stop("run from the repo root, after R/snapshot-espn.R")
source("updater/lineups.R")   # BENCH, %||%
source("updater/players.R")   # POSITIONS

FIRST <- 2018

# The grid the quantiles are stored on: standard-normal z, not probability.
# The page draws correlated normals, so reading a quantile straight off z
# skips a normal CDF per draw, and an even grid in z puts the points in the
# tails, where an even grid in probability has almost none.
Z <- seq(-3, 3, by = 0.25)

# Buckets of projected points per position. Sized for a few hundred starts
# each: fewer and a bucket's tail is three players, more and a WR projected 6
# borrows the misses of one projected 16.
BUCKETS <- c(QB = 4, RB = 6, WR = 6, TE = 4, K = 3, DST = 3)

# A correlation is kept only where this many pairs stand behind it, and is
# shrunk toward zero by MIN_PAIRS / (n + MIN_PAIRS) even then. Thirty-six
# position pairs times two relationships leaves some cells with a few dozen
# observations, and an unshrunk 0.3 from forty pairs is noise the simulation
# would treat as structure.
MIN_PAIRS <- 150
MIN_RHO   <- 0.05   # and below this it is not worth a term in the matrix

read_payload <- function(f) {
  j <- fromJSON(gzfile(f), simplifyVector = FALSE)
  if (is.null(names(j))) j[[1]] else j
}

# ── every start, with its projection, its score and its game ────────────────

rows <- list()
for (y in sort(as.integer(list.files("raw/espn", pattern = "^\\d{4}$")))) {
  if (y < FIRST) next
  for (f in sort(list.files(file.path("raw/espn", y), pattern = "^week-\\d+\\.json\\.gz$",
                            full.names = TRUE))) {
    sp <- as.integer(sub("^week-(\\d+)\\.json\\.gz$", "\\1", basename(f)))
    for (m in read_payload(f)$schedule) for (side in c("home", "away")) {
      for (e in m[[side]]$rosterForCurrentScoringPeriod$entries) {
        if (as.integer(e$lineupSlotId) %in% BENCH) next
        p <- e$playerPoolEntry$player
        proj <- actual <- NA_real_; game <- NA_character_; pro <- NA_integer_
        for (s in p$stats) {
          if (!identical(as.integer(s$scoringPeriodId), sp)) next
          if (identical(as.integer(s$statSourceId), 1L)) proj <- as.numeric(s$appliedTotal %||% NA)
          if (identical(as.integer(s$statSourceId), 0L)) {
            actual <- as.numeric(s$appliedTotal %||% NA)
            # the stat's own proTeamId is who he played FOR that week; the
            # player's is who he plays for now, eight seasons of trades later
            game <- as.character(s$externalId %||% NA)
            pro  <- as.integer(s$proTeamId %||% NA)
          }
        }
        rows[[length(rows) + 1L]] <- data.frame(
          season = y, week = sp, playerId = as.integer(p$id),
          pos = unname(POSITIONS[as.character(p$defaultPositionId %||% 0L)]),
          proj = proj, actual = actual, game = game, pro = pro, stringsAsFactors = FALSE)
      }
    }
  }
}
d <- do.call(rbind, rows)
started <- nrow(d)
# A start with a projection but no stat line is a late scratch: he was
# projected, he was started, he scored nothing. That is a real way to miss a
# projection, so it counts as a zero rather than being dropped.
scratched <- !is.na(d$proj) & d$proj > 0 & is.na(d$actual)
d$actual[scratched] <- 0
d <- d[!is.na(d$pos) & !is.na(d$proj) & d$proj > 0 & !is.na(d$actual), ]
# ESPN's 2022 kicker projections are broken in the snapshot: they average 2.0
# points against the 8.0 those kickers scored and the 8.0-8.8 projected in
# every other season. Left in, they become the whole of the lowest kicker
# bucket and teach the model that a low-projected kicker beats his number by
# six.
d <- d[!(d$pos == "K" & d$season == 2022), ]
d$resid <- d$actual - d$proj
message(sprintf("%d starts read, %d usable (%d late scratches counted as zero), %d-%d",
                started, nrow(d), sum(scratched), min(d$season), max(d$season)))

# ── how far off, and what shape ─────────────────────────────────────────────

fit_pos <- function(x, nb) {
  cuts <- unname(quantile(x$proj, seq(0, 1, length.out = nb + 1)[-c(1, nb + 1)]))
  b <- findInterval(x$proj, cuts) + 1L
  list(
    cuts = round(cuts, 2),
    b = b,
    buckets = lapply(seq_len(nb), function(i) {
      r <- x$resid[b == i]; a <- x$actual[b == i]
      list(
        n    = length(r),
        proj = round(mean(x$proj[b == i]), 2),
        # Recorded, NOT applied: `q` below is centred on zero. The average miss
        # is small next to the spread and does not hold still -- defences run
        # +0.1 to +1.5 from one season to the next, quarterbacks -1.5 to +1.3
        # -- so it is a description of 2018-2025 rather than something to
        # correct 2026 by. Centring also keeps the middle of every simulated
        # roster on the projection the page prints beside it.
        bias = round(mean(r), 2),
        sd   = round(sd(r), 2),
        # Shape of a whole game's score as a gamma, mean^2 / variance: how
        # evenly the points arrive. The page uses it only to split a game in
        # progress into banked and still-to-come.
        k    = round(mean(a)^2 / var(a), 2),
        q    = round(unname(quantile(r - mean(r), pnorm(Z))), 2)
      )
    })
  )
}

d$bucket <- NA_integer_
d$z <- NA_real_
pos <- list()
for (p in names(BUCKETS)) {
  i <- which(d$pos == p)
  f <- fit_pos(d[i, ], BUCKETS[[p]])
  d$bucket[i] <- f$b
  f$b <- NULL
  pos[[p]] <- f
  # normal scores within the bucket: what the copula is fitted on, so a
  # correlation means "both beat their own bucket", not "both were projected
  # high"
  for (k in seq_len(BUCKETS[[p]])) {
    j <- i[d$bucket[i] == k]
    d$z[j] <- qnorm(rank(d$resid[j], ties.method = "average") / (length(j) + 1))
  }
}
# for a position the page has never seen, pooled
pos$ALL <- { f <- fit_pos(d, 6); f$b <- NULL; f }

cat("\npos  bucket      n   proj   bias     sd     k\n")
for (p in names(pos)) for (k in seq_along(pos[[p]]$buckets)) {
  b <- pos[[p]]$buckets[[k]]
  cat(sprintf("%-4s %6d %6d %6.1f %+6.2f %6.2f %5.2f\n", p, k, b$n, b$proj, b$bias, b$sd, b$k))
}

# ── who moves together ──────────────────────────────────────────────────────

g <- d[!is.na(d$game) & !is.na(d$pro), ]
pairs <- do.call(rbind, lapply(split(seq_len(nrow(g)), g$game), function(i) {
  if (length(i) < 2L) return(NULL)
  ij <- t(combn(i, 2))
  data.frame(a = ij[, 1], b = ij[, 2])
}))
pairs$rel <- ifelse(g$pro[pairs$a] == g$pro[pairs$b], "team", "opp")
pa <- g$pos[pairs$a]; pb <- g$pos[pairs$b]
pairs$key <- ifelse(pa <= pb, paste(pa, pb, sep = "|"), paste(pb, pa, sep = "|"))
pairs$za <- g$z[pairs$a]; pairs$zb <- g$z[pairs$b]

rho <- list(team = list(), opp = list())
cat("\nrel   pair        n      r  kept\n")
for (rel in c("team", "opp")) {
  s <- pairs[pairs$rel == rel, ]
  for (key in sort(unique(s$key))) {
    x <- s[s$key == key, ]
    n <- nrow(x)
    # a same-position pair has no first and second player, so the product
    # moment is taken both ways round rather than on an arbitrary ordering
    r <- cor(c(x$za, x$zb), c(x$zb, x$za))
    kept <- if (n >= MIN_PAIRS) round(r * n / (n + MIN_PAIRS), 3) else 0
    cat(sprintf("%-5s %-9s %5d %+6.3f %+6.3f%s\n", rel, key, n, r, kept,
                if (abs(kept) >= MIN_RHO) "" else "  dropped"))
    if (abs(kept) >= MIN_RHO) rho[[rel]][[key]] <- kept
  }
}

# Is there anything left between players in DIFFERENT games -- a league-wide
# high-scoring week? Printed, not baked: if this is not ~0 the model is missing
# a term, and it is the number to look at before adding one.
wk <- split(seq_len(nrow(g)), paste(g$season, g$week))
set.seed(1)
other <- do.call(rbind, lapply(wk, function(i) {
  a <- sample(i, 300, replace = TRUE); b <- sample(i, 300, replace = TRUE)
  keep <- g$game[a] != g$game[b]
  data.frame(za = g$z[a[keep]], zb = g$z[b[keep]])
}))
cat(sprintf("\ndifferent games, same week: r = %+.3f over %d sampled pairs\n",
            cor(other$za, other$zb), nrow(other)))

out <- list(
  seasons = range(d$season),
  weeks   = length(unique(paste(d$season, d$week))),
  starts  = nrow(d),
  z       = Z,
  pos     = pos,
  rho     = rho
)
dest <- "static/archive/projection-error.json"
write_json(out, dest, auto_unbox = TRUE, digits = NA)
message(sprintf("\n%s  %.1f KB", dest, file.size(dest) / 1024))
