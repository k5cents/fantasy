#!/usr/bin/env Rscript
# How good is ESPN's FantasyCast win probability, and how good is ours?
#
# Started 2026-10-23 from a thread claiming ESPN mixes up standard deviation and
# variance. It does. FantasyCast's winProb is Phi(margin / sigma) with
#     sigma = sqrt((U_home^2 + U_away^2) / 2),  U = sum of k[pos] x points left
# -- the spread LINEAR in what's left, where adding players should add
# variances -- and `k` can be read back out of our own in-game log, because the
# log has every roster's live projection beside the winProb ESPN served. One k
# for everyone (0.63) is close on a full roster and drifts once one or two
# starters are left, because the "ceiling" depends on position. Per position,
# from 8,382 snapshots of 2026 weeks 4-7: QB 0.54, RB 0.66, WR 0.69, TE 0.82,
# K 0.35, DST 0.71, reproducing ESPN to 0.6 points late in the week as well.
#
# With k known, both models are scored against every archived single-week
# matchup since 2018 at four checkpoints -- before kickoff, after the early
# games, after the late games, Monday only. Between game windows every starter
# is finished or unstarted, so the box score and the kickoff time settle where
# a week stood, and ESPN's formula is exact there. Each matchup counts ONCE per
# checkpoint: the log's minute-by-minute snapshots of one matchup share one
# outcome, and scoring each as a prediction would make fifteen games look like
# thousands.
#
# What it found (2018-2025 less 2022, 410 matchups), as the SD of each miss in
# the model's own spread, 1 being right:
#                     ESPN   ours
#   before kickoff    0.48   1.03    ESPN twice too unsure
#   after early       0.78   1.08
#   after late        1.15   1.01
#   Monday only       1.47   1.01    ESPN too sure -- in its tails
# ESPN's MEDIAN late miss is about right (1.09); what breaks is the tail: with
# only Monday left 3.7% of its numbers miss by 3+ of its own sigmas, against
# 0.3% for a normal and 0.6% for ours. Late in the week it put 327 underdogs
# under 1% and 4 won (ours: 307, none), mostly with one boom-or-bust player
# left: its spread for him is k x projection / sqrt(2), so a lone defence
# projected 6 gets 3 points where defences miss by 7.5. Log loss, ESPN minus
# ours: nothing before the late games, 0.022 (CI 0.004-0.043) after.
#
# Scratch versions of this got the ratio table wrong twice (2026-10-23): a
# dplyr summarise() that replaced the spreads with their medians before the
# ratio read them, and the 2022 kickers below. Check new numbers against
# FANTASYCAST_ROWS=<file.csv>, which writes every prediction.
#
# Inputs: raw/espn/ box scores, raw/nfl/kickoffs.csv (R/snapshot-kickoffs.R),
# static/archive/projection-error.json (`make model`), and the updater's
# in-game log -- the Pi's, since the Mac's data/log/ is a sample. Writes
# static/archive/fantasycast.json. Needs node, for R/fantasycast-sim.cjs.
#
#   make fantasycast                          # pulls the Pi's log into _log/ first
#   Rscript R/fantasycast.R [log dir]         # default _log/ if present, else data/log/
#
# Rerun each season after `make snapshot` and `make kickoffs`; the k fit
# sharpens as the log grows, and the checkpoint scores gain a season.

suppressPackageStartupMessages(library(jsonlite))
if (!dir.exists("raw/espn")) stop("run from the repo root")
source("updater/lineups.R")   # BENCH, %||%
source("updater/players.R")   # POSITIONS

FIRST <- 2018        # no projections before this
SIMS_NOTE <- 20000   # set in R/fantasycast-sim.cjs, recorded in the output
OUT <- "static/archive/fantasycast.json"
PS <- c("QB", "RB", "WR", "TE", "K", "DST")
MIN_SNAPSHOTS <- 1000   # paired, usable; below this the k fit is a guess

# Snapshot projections that are broken, as R/bake-projection-error.R also
# finds. 2023 week 1 projects 83% of starters, every QB and DST among them, at
# zero. 2022's kickers are projected 2.0 against the 8.0 they scored, and every
# roster starts one -- a lone kicker left on Monday then reads as a 13-sigma
# miss, which on its own moved the Monday spread ratio from 1.01 to 1.24 -- so
# the whole season goes.
BROKEN <- c("2023-1")
BROKEN_SEASONS <- 2022

args <- commandArgs(trailingOnly = TRUE)
LOG <- if (length(args)) args[1] else if (dir.exists("_log")) "_log" else "data/log"

# ── 1. ESPN's constants, from the in-game log ───────────────────────────────

# The three log files are appended per row only where something changed, so a
# moment's full state is each key's latest row at or before it. Rows from one
# updater pass share a `taken` stamp.
read_log <- function(kind) {
  fs <- list.files(LOG, paste0("-w\\d+-", kind, "\\.csv$"), full.names = TRUE)
  if (!length(fs)) stop("no ", kind, " log in ", LOG, " -- `make fantasycast` pulls the Pi's")
  d <- do.call(rbind, lapply(fs, function(f) {
    x <- read.csv(f, stringsAsFactors = FALSE)
    x$wk <- sub("^.*-(w\\d+)-.*$", "\\1", basename(f)); x
  }))
  d$t <- as.numeric(as.POSIXct(d$taken, format = "%Y-%m-%dT%H:%M:%S%z"))
  d[order(d$wk, d$t), ]
}
tm <- read_log("teams"); pl <- read_log("players"); gm <- read_log("games")

# share of a game left, as updater/players.R computes it
gm$left <- ifelse(gm$state == "pre", 1, ifelse(gm$state == "post", 0,
  pmax(0, pmin(1, ((4 - pmin(gm$period, 4)) * 900 + ifelse(gm$period > 4, 0, gm$clock)) / 3600))))

snaps <- list()
for (w in unique(tm$wk)) {
  T <- tm[tm$wk == w, ]; P <- pl[pl$wk == w, ]; G <- gm[gm$wk == w, ]
  team_game <- c(setNames(G$gameId, G$teamA), setNames(G$gameId, G$teamB))
  team_game <- team_game[!duplicated(names(team_game))]
  tS <- list(); pS <- list(); gS <- c()
  for (t in sort(unique(c(T$t, P$t, G$t)))) {
    for (i in which(G$t == t)) gS[as.character(G$gameId[i])] <- G$left[i]
    for (i in which(P$t == t)) pS[[paste(P$teamId[i], P$playerId[i])]] <- P[i, c("teamId", "slot", "pos", "proTeam", "proj")]
    tchg <- which(T$t == t)
    for (i in tchg) tS[[as.character(T$teamId[i])]] <- T[i, ]
    if (!length(tchg) || length(tS) < 2) next
    st <- do.call(rbind, pS); st <- st[!st$slot %in% c("BE", "IR"), ]
    gid <- team_game[as.character(st$proTeam)]
    lf <- ifelse(is.na(gid), 0, gS[as.character(gid)]); lf[is.na(lf)] <- 0   # a bye has nothing left
    st$rem <- st$proj * lf
    for (k in names(tS)) {
      r <- tS[[k]]; s <- st[st$teamId == r$teamId, ]
      byp <- vapply(PS, function(p) sum(s$rem[s$pos == p]), 0)
      snaps[[length(snaps) + 1L]] <- data.frame(wk = w, t = t, teamId = r$teamId, matchupId = r$matchupId,
        M = r$totalProjectedPointsLive, rem = r$totalProjectedPointsLive - r$totalPointsLive,
        winProb = r$winProb, nleft = sum(s$rem > 0.01), t(byp))
    }
  }
}
X <- do.call(rbind, snaps)
# keep moments where the player log adds up to what the team log says is left:
# the two are fetched separately, and a lineup change between them otherwise
# reads as ESPN using a constant it isn't
X <- X[abs(X$rem - rowSums(X[, PS])) < 1, ]
Y <- merge(X, X, by = c("wk", "t", "matchupId"), suffixes = c("", ".o"))
Y <- Y[Y$teamId != Y$teamId.o & !is.na(Y$winProb) & Y$winProb > .015 & Y$winProb < .985 & Y$rem + Y$rem.o > 0.5, ]
Y$dM <- Y$M - Y$M.o
if (nrow(Y) < MIN_SNAPSHOTS) stop(nrow(Y), " usable log snapshots in ", LOG, "; need ", MIN_SNAPSHOTS)

espn_p <- function(k, d) {
  U <- as.matrix(d[, PS]) %*% k; Uo <- as.matrix(d[, paste0(PS, ".o")]) %*% k
  pnorm(d$dM / sqrt((U^2 + Uo^2) / 2))
}
sse <- function(k, d) sum((espn_p(k, d) - d$winProb)^2)
k1 <- optimize(function(k) sse(rep(k, 6), Y), c(.2, 2))$minimum
kp <- setNames(optim(rep(k1, 6), sse, d = Y, method = "L-BFGS-B", lower = .05, upper = 5)$par, PS)
late <- pmax(Y$nleft, Y$nleft.o) <= 2
e1 <- abs(espn_p(rep(k1, 6), Y) - Y$winProb); e6 <- abs(espn_p(kp, Y) - Y$winProb)
fit <- list(snapshots = nrow(Y), weeks = sort(unique(Y$wk)), k_single = k1, k = as.list(kp),
            mae_single = mean(e1), mae = mean(e6), mae_late_single = mean(e1[late]), mae_late = mean(e6[late]),
            within_1pt = mean(e6 <= 0.0101))
message(sprintf("ESPN k from %d snapshots: one constant %.3f, per position %s; mean error %.1f pts (%.1f with <=2 left)",
                nrow(Y), k1, paste(sprintf("%s %.2f", PS, kp), collapse = " "), 100 * fit$mae, 100 * fit$mae_late))

# ── 2. every archived matchup, starter by starter ───────────────────────────

ko <- read.csv("raw/nfl/kickoffs.csv", colClasses = c(gameId = "character"))
ko$at <- as.POSIXct(ko$kickoff, format = "%Y-%m-%dT%H:%MZ", tz = "UTC")
ko$et <- format(ko$at, tz = "America/New_York", usetz = FALSE)
ko$day <- as.Date(substr(ko$et, 1, 10))
# The week's Sunday is the Eastern date with the most kickoffs; the checkpoints
# are 3pm, 7pm and midnight Eastern on it. Thursday, Saturday and London games
# are finished by the first; flex-scheduled and doubleheader Mondays are not.
sunday <- tapply(ko$day, paste(ko$season, ko$week), function(d) names(which.max(table(d))))
ko$sun <- as.POSIXct(sunday[paste(ko$season, ko$week)], tz = "America/New_York")
hrs <- as.numeric(difftime(ko$at, ko$sun, units = "hours"))
ko$c1 <- hrs < 15; ko$c2 <- hrs < 19; ko$c3 <- hrs < 24
kidx <- split(ko, paste(ko$season, ko$gameId))

read_payload <- function(f) {
  j <- fromJSON(gzfile(f), simplifyVector = FALSE)
  if (is.null(names(j))) j[[1]] else j
}
games <- list(); dropped <- c(two_week = 0, unprojected = 0, broken = 0, no_kickoff = 0)
for (y in sort(as.integer(list.files("raw/espn", pattern = "^\\d{4}$")))) {
  if (y < FIRST) next
  if (y %in% BROKEN_SEASONS) { dropped["broken"] <- dropped["broken"] + length(list.files(file.path("raw/espn", y), "^week-")); next }
  for (f in sort(list.files(file.path("raw/espn", y), pattern = "^week-\\d+\\.json\\.gz$", full.names = TRUE))) {
    sp <- as.integer(sub("^week-(\\d+)\\.json\\.gz$", "\\1", basename(f)))
    if (paste(y, sp, sep = "-") %in% BROKEN) { dropped["broken"] <- dropped["broken"] + 1; next }
    if (!any(ko$season == y & ko$week == sp)) stop("no kickoffs for ", y, " week ", sp, " -- run `make kickoffs`")
    for (m in read_payload(f)$schedule) {
      if (is.null(m$away)) next
      sides <- list(); ok <- TRUE
      for (side in c("home", "away")) {
        t <- m[[side]]; ps <- list(); ac <- 0
        for (e in t$rosterForCurrentScoringPeriod$entries) {
          if (as.integer(e$lineupSlotId) %in% BENCH) next
          p <- e$playerPoolEntry$player
          proj <- NA_real_; actual <- 0; game <- NA_character_; pro <- NA_integer_
          for (s in p$stats) {
            if (!identical(as.integer(s$scoringPeriodId), sp)) next
            if (identical(as.integer(s$statSourceId), 1L)) proj <- as.numeric(s$appliedTotal %||% 0)
            if (identical(as.integer(s$statSourceId), 0L)) {
              actual <- as.numeric(s$appliedTotal %||% 0)
              game <- as.character(s$externalId %||% NA); pro <- as.integer(s$proTeamId %||% NA)
            }
          }
          # a starter with no projection at all is a hole in the snapshot, not a zero
          if (is.na(proj)) { dropped["unprojected"] <- dropped["unprojected"] + 1; ok <- FALSE; break }
          k <- if (is.na(game)) NULL else kidx[[paste(y, game)]]
          if (!is.na(game) && is.null(k)) { dropped["no_kickoff"] <- dropped["no_kickoff"] + 1; ok <- FALSE; break }
          ac <- ac + actual
          ps[[length(ps) + 1L]] <- list(playerId = as.integer(p$id), pos = unname(POSITIONS[as.character(p$defaultPositionId %||% 0L)]),
            proj = proj, actual = actual, gameId = if (is.na(game)) NULL else game, proTeam = if (is.na(pro)) NULL else pro,
            # no game (a bye, an empty slot) is finished from the start
            done = if (is.null(k)) c(TRUE, TRUE, TRUE) else c(k$c1, k$c2, k$c3))
        }
        if (!ok) break
        # a two-week playoff matchup's total is both weeks; one box score can't settle it
        tp <- as.numeric(t$totalPoints %||% NA)
        if (is.na(tp) || abs(tp - ac) > 0.5) { ok <- FALSE; dropped["two_week"] <- dropped["two_week"] + 1; break }
        sides[[side]] <- list(proj = sum(vapply(ps, `[[`, 0, "proj")), actual = ac, players = ps)
      }
      if (!ok) next
      if (sides$home$actual == sides$away$actual) next   # a tie has no winner to score
      games[[length(games) + 1L]] <- list(season = y, week = sp, id = m$id, home = sides$home, away = sides$away)
    }
  }
}
message(sprintf("%d matchups, %d-%d", length(games), FIRST, max(vapply(games, `[[`, 0L, "season"))))

# ── 3. both models at every checkpoint ──────────────────────────────────────

tmp <- tempfile("fantasycast-"); dir.create(tmp)
write_json(games, file.path(tmp, "in.json"), auto_unbox = TRUE, digits = NA, null = "null")
write_json(as.list(kp), file.path(tmp, "k.json"), auto_unbox = TRUE, digits = NA)
st <- system2("node", c("R/fantasycast-sim.cjs", file.path(tmp, c("in.json", "k.json", "out.json"))))
if (st != 0) stop("R/fantasycast-sim.cjs failed")
d <- fromJSON(file.path(tmp, "out.json"))
unlink(tmp, recursive = TRUE)
# every prediction, one row per matchup and checkpoint, for checking by hand
if (nzchar(Sys.getenv("FANTASYCAST_ROWS"))) write.csv(d, Sys.getenv("FANTASYCAST_ROWS"), row.names = FALSE)

# ── 4. scoring ──────────────────────────────────────────────────────────────

CP <- c("Before kickoff", "After the early games", "After the late games", "Monday night only")
d$key <- paste(d$season, d$week, d$id)
live <- d[!d$decided, ]
clip <- function(p) pmin(pmax(p, 1e-4), 1 - 1e-4)
logloss <- function(p, y) -log(ifelse(y, clip(p), 1 - clip(p)))
live$dll <- logloss(live$p_espn, live$won) - logloss(live$p_sim, live$won)

# resample whole matchups: a matchup's checkpoints share one outcome
set.seed(3)
boot <- function(x) {
  by <- split(x$dll, x$key); ks <- names(by)
  r <- replicate(2000, mean(unlist(by[sample(ks, replace = TRUE)], use.names = FALSE)))
  c(est = mean(x$dll), lo = unname(quantile(r, .025)), hi = unname(quantile(r, .975)))
}
slope <- function(p, y) unname(coef(glm(y ~ 0 + qnorm(clip(p)), family = binomial("probit")))[1])

checkpoints <- lapply(0:3, function(k) {
  x <- live[live$c == k, ]; b <- boot(x)
  list(checkpoint = CP[k + 1], predictions = nrow(x), decided = sum(d$decided & d$c == k),
       starters_left = median(x$left), points_left = median(x$rem),
       sd_espn = median(x$sd_espn), sd_sim = median(x$sd_sim),
       # SD of (final margin - projected margin) / the model's own spread: 1 is right
       ratio_espn = sd((x$margin - x$dM) / x$sd_espn), ratio_sim = sd((x$margin - x$dM) / x$sd_sim),
       # the same from the median miss, which a handful of blowups can't move: ESPN's
       # late problem is its tails (beyond 3 sigma: normal 0.27%), not its typical miss
       ratio_mad_espn = mad((x$margin - x$dM) / x$sd_espn), ratio_mad_sim = mad((x$margin - x$dM) / x$sd_sim),
       beyond3_espn = mean(abs(x$margin - x$dM) > 3 * x$sd_espn), beyond3_sim = mean(abs(x$margin - x$dM) > 3 * x$sd_sim),
       brier_espn = mean((x$p_espn - x$won)^2), brier_sim = mean((x$p_sim - x$won)^2),
       logloss_espn = mean(logloss(x$p_espn, x$won)), logloss_sim = mean(logloss(x$p_sim, x$won)),
       slope_espn = slope(x$p_espn, x$won), slope_sim = slope(x$p_sim, x$won),
       logloss_gain = b[["est"]], logloss_gain_lo = b[["lo"]], logloss_gain_hi = b[["hi"]])
})

# each model on its own favourite (pregame) or its own underdog (late)
calibrate <- function(p, y, breaks, side) {
  pick <- if (side == "fav") pmax(p, 1 - p) else pmin(p, 1 - p)
  hit <- if (side == "fav") (p > .5) == y else (p < .5) == y
  bin <- cut(pick, breaks, include.lowest = TRUE)
  do.call(rbind, lapply(split(seq_along(pick), bin), function(i) {
    if (!length(i)) return(NULL)
    ci <- binom.test(sum(hit[i]), length(i))$conf.int
    data.frame(bin = as.character(bin[i[1]]), n = length(i), said = mean(pick[i]), won = mean(hit[i]),
               expected = sum(pick[i]), observed = sum(hit[i]), lo = ci[1], hi = ci[2])
  }))
}
pre <- live[live$c == 0, ]
lt <- live[live$c >= 2, ]
FAV <- c(.5, .55, .6, .65, .7, .8, 1)
DOG <- c(0, .01, .05, .15, .25, .35, .5)

by_margin <- local({
  fav_e <- ifelse(pre$dM > 0, pre$p_espn, 1 - pre$p_espn); fav_s <- ifelse(pre$dM > 0, pre$p_sim, 1 - pre$p_sim)
  won <- (pre$dM > 0) == pre$won; b <- cut(abs(pre$dM), c(0, 5, 10, 15, 20, 30, Inf))
  do.call(rbind, lapply(split(seq_along(b), b), function(i)
    data.frame(margin = as.character(b[i[1]]), n = length(i), espn = mean(fav_e[i]), sim = mean(fav_s[i]), won = mean(won[i]))))
})

lone <- function(r) {
  g <- games[[which(vapply(games, function(m) paste(m$season, m$week, m$id) == r$key, TRUE))]]
  lapply(c(home = "home", away = "away"), function(s) {
    ps <- Filter(function(p) !p$done[[r$c]] && p$proj > 0, g[[s]]$players)
    vapply(ps, function(p) sprintf("%s proj %.1f, scored %.1f", p$pos, p$proj, p$actual), "")
  })
}
cb <- lt[pmin(lt$p_espn, 1 - lt$p_espn) < .05 & (lt$p_espn < .5) == lt$won, ]
cb <- cb[order(pmin(cb$p_espn, 1 - cb$p_espn)), ]
comebacks <- lapply(seq_len(nrow(cb)), function(i) {
  r <- cb[i, ]; l <- lone(r); dog_home <- r$p_espn < .5
  list(season = r$season, week = r$week, checkpoint = CP[r$c + 1], behind_by = abs(r$dM),
       espn = min(r$p_espn, 1 - r$p_espn), sim = min(r$p_sim, 1 - r$p_sim),
       underdog_left = l[[if (dog_home) "home" else "away"]], leader_left = l[[if (dog_home) "away" else "home"]])
})
tail1 <- function(p) { u <- pmin(p, 1 - p) < .01; c(called = sum(u), came_back = sum(u & (p < .5) == lt$won)) }

out <- list(
  built = format(Sys.Date()), seasons = range(d$season), matchups = length(unique(d$key)),
  dropped = as.list(dropped), sims = SIMS_NOTE,
  espn_fit = fit,
  pregame = list(sd_miss = sd(pre$margin - pre$dM), sd_espn = median(pre$sd_espn), sd_sim = median(pre$sd_sim),
                 fav_espn = mean(pmax(pre$p_espn, 1 - pre$p_espn)), fav_sim = mean(pmax(pre$p_sim, 1 - pre$p_sim)),
                 fav_won = mean((pre$dM > 0) == pre$won),
                 calibration_espn = calibrate(pre$p_espn, pre$won, FAV, "fav"),
                 calibration_sim = calibrate(pre$p_sim, pre$won, FAV, "fav"), by_margin = by_margin),
  checkpoints = checkpoints,
  late = list(predictions = nrow(lt), matchups = length(unique(lt$key)),
              calibration_espn = calibrate(lt$p_espn, lt$won, DOG, "dog"),
              calibration_sim = calibrate(lt$p_sim, lt$won, DOG, "dog"),
              under_1pct_espn = as.list(tail1(lt$p_espn)), under_1pct_sim = as.list(tail1(lt$p_sim)),
              logloss_gain = as.list(boot(lt)), comebacks = comebacks))
write_json(out, OUT, auto_unbox = TRUE, digits = 4, pretty = TRUE)

cat(sprintf("\n%-24s %5s %11s %11s %13s  %s\n", "", "n", "ratio E/us", "median E/us", ">3sd E/us", "log-loss gain (CI)"))
for (k in checkpoints) cat(sprintf("%-24s %5d %5.2f/%-5.2f %5.2f/%-5.2f %5.1f%%/%-5.1f%%  %.3f (%.3f, %.3f)\n",
  k$checkpoint, k$predictions, k$ratio_espn, k$ratio_sim, k$ratio_mad_espn, k$ratio_mad_sim,
  100 * k$beyond3_espn, 100 * k$beyond3_sim, k$logloss_gain, k$logloss_gain_lo, k$logloss_gain_hi))
cat("  ratio = SD of the miss in each model's own spread (1 is right); gain = ESPN log loss - ours\n")
cat(sprintf("late: ESPN put %d underdogs under 1%%, %d won; ours %d, %d won\n",
            tail1(lt$p_espn)[1], tail1(lt$p_espn)[2], tail1(lt$p_sim)[1], tail1(lt$p_sim)[2]))
message("wrote ", OUT)
