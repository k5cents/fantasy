#!/usr/bin/env Rscript
# Bake the league archive into static JSON.
#
# ESPN v3 returns 404 for 2015-2017 and 401 for 2018, so `k5::gaa_scores` is not
# a cache of that history -- it is the only remaining source. This runs on the
# Mac, where the `k5` package lives; the container never needs it.
#
#   Rscript R/bake-history.R        (or `make history`)

suppressPackageStartupMessages({
  library(k5)
  library(dplyr)
  library(jsonlite)
})

out <- file.path(dirname(dirname(normalizePath(sub("--file=", "", grep("--file=", commandArgs(), value = TRUE)[1])))), "static", "archive")
if (!dir.exists(out)) out <- file.path("static", "archive")
dir.create(out, showWarnings = FALSE, recursive = TRUE)

write_json_at <- function(x, name) {
  path <- file.path(out, name)
  write_json(x, path, auto_unbox = TRUE, digits = 4, na = "null", pretty = FALSE)
  cat(sprintf("  %-18s %5d rows  %6.1f KB\n", name, NROW(x), file.size(path) / 1024))
}

# factors become integer codes through toJSON, and every consumer wants the
# label, so flatten them before anything else touches the data
chr <- function(df) mutate(df, across(where(is.factor), as.character))

cat("baking archive ->", out, "\n")

# teams -------------------------------------------------------------------
# seasonId + teamId -> owner abbrev. ESPN recycles teamIds between owners, so
# this crosswalk is what makes cross-season comparison meaningful. Covers the
# current season too, which is why the updater ships a copy.

teams <- gaa |>
  chr() |>
  mutate(seasonId = as.integer(seasonId)) |>
  arrange(seasonId, teamId)

write_json_at(teams, "teams.json")

# the updater container needs the same crosswalk but must not depend on the
# `k5` package, so it ships its own copy built from the same source
write_json(teams, file.path(dirname(out), "..", "updater", "teams.json"),
           auto_unbox = TRUE, digits = 4, na = "null")

# matchups ----------------------------------------------------------------
# One row per team per matchup period. `totalPoints` is the as-played score;
# `espnPoints` is what ESPN reports today. They differ only in 2022, where a
# kicker rescore flipped one game and, through the bracket, the championship.
# Both are kept so the site can show either and explain the asterisk.

matchups <- gaa_scores |>
  chr() |>
  mutate(seasonId = as.integer(seasonId)) |>
  # each matchup is exactly two rows, so the opponent's score is the pair's
  # sum less your own -- `match(opponent, abbrev)` cannot work once the frame
  # has been grouped down to one team
  mutate(
    pointsAgainst = sum(totalPoints) - totalPoints,
    .by = c(seasonId, matchupPeriodId, matchupId)
  ) |>
  # k5 counts only the teams strictly outscored, so a tie with a team you
  # weren't playing was worth nothing while a tied game is worth half a win.
  # Half for each makes xW exactly the average over every other team's schedule,
  # which is how /schedule/ describes it. Whole-point scoring made 10 such
  # team-weeks, all 2015-16. Playoff rows have no expectedWins and stay NA.
  mutate(
    expectedWins = expectedWins + (n() - rank(-totalPoints, ties.method = "min") -
      rank(totalPoints, ties.method = "min") + 1) / 2 / (n() - 1),
    .by = c(seasonId, matchupPeriodId)
  ) |>
  arrange(seasonId, matchupPeriodId, matchupId, desc(isHome))

stopifnot(
  "every matchup must have exactly two teams" =
    all(count(matchups, seasonId, matchupPeriodId, matchupId)$n == 2)
)

write_json_at(matchups, "history.json")

# weekly ------------------------------------------------------------------
# One row per team per NFL week. Playoff matchups span two weeks, so this is
# the right grain for anything about *scoring* -- use history.json for
# anything about wins, records or the bracket.

weekly <- gaa_weekly |>
  chr() |>
  mutate(seasonId = as.integer(seasonId)) |>
  arrange(seasonId, scoringPeriodId, matchupId)

write_json_at(weekly, "weekly.json")

# seasons -----------------------------------------------------------------
# Champion and runner-up come from the single WINNERS_BRACKET matchup in each
# season's final matchup period -- verified to be exactly one game in all 11
# seasons. Last place ("The Griz") is deliberately NOT derived: it is decided
# through the consolation ladder, and recovering placement from
# matchupId ordering is an inference this data can't confirm.

finals <- matchups |>
  filter(playoffTierType == "WINNERS_BRACKET") |>
  slice_max(matchupPeriodId, n = 1, by = seasonId)

stopifnot(
  "expected exactly one championship game per season" =
    all(count(finals, seasonId)$n == 2)
)

champs <- finals |>
  summarise(
    champion = abbrev[which(isWinner)],
    runnerUp = abbrev[which(!isWinner)],
    titleScore = totalPoints[which(isWinner)],
    titleMargin = round(diff(range(totalPoints)), 2),
    .by = seasonId
  )

# 2022 -------------------------------------------------------------------
# The bracket ESPN ran was seeded from its own revised scores, so the played
# final does not reflect the season as played. This site uses as-played
# scoring throughout, so 2022's title is corrected to match.
#
# The correction is an inference, but a well-supported one:
#
#  1. Seeding rule: head-to-head wins + median wins, ties broken by points for.
#     Fed ESPN's revised numbers this rule reproduces the bracket that was
#     actually played (BILL 21, ANGS 17, CHAR 16, CART 15 -> 1v4, 2v3), which
#     is what validates it.
#  2. Fed as-played numbers the same rule gives BILL 21, ANGS 16, CHAR 16,
#     KIER 15 (1229.30 PF), CART 15 (1197.54 PF) -- so KIER takes the 4 seed,
#     not CART. Week 1 vs ANGS is the only game that differs, by 0.02.
#  3. Replaying the bracket with each team's real two-week postseason totals:
#     round 1, KIER 200.14 beat BILL 195.38 (ANGS/CHAR was played as seeded,
#     CHAR 237.66); final, KIER 203.26 beat CHAR 146.60.
#
# Only KIER-BILL was never actually played. Every other number here is real.
# The premises are asserted below so this fails loudly if the k5 data changes
# rather than quietly asserting something no longer true.

seeding_2022 <- matchups |>
  filter(seasonId == 2022, isRegular) |>
  summarise(
    w = sum(outcome == "WIN") + sum(medianWin, na.rm = TRUE),
    pf = sum(totalPoints),
    .by = abbrev
  ) |>
  arrange(desc(w), desc(pf))

post_2022 <- \(team, period) matchups$totalPoints[
  matchups$seasonId == 2022 & matchups$abbrev == team & matchups$matchupPeriodId == period
][1]

stopifnot(
  "2022 as-played seeding must put KIER 4th" =
    identical(seeding_2022$abbrev[1:4], c("BILL", "ANGS", "CHAR", "KIER")),
  "2022 semi: KIER must outscore BILL" = post_2022("KIER", 14) > post_2022("BILL", 14),
  "2022 final: KIER must outscore CHAR" = post_2022("KIER", 15) > post_2022("CHAR", 15)
)

champs <- champs |>
  mutate(
    runnerUp    = if_else(seasonId == 2022, "CHAR", runnerUp),
    titleScore  = if_else(seasonId == 2022, post_2022("KIER", 15), titleScore),
    titleMargin = if_else(seasonId == 2022,
                          round(post_2022("KIER", 15) - post_2022("CHAR", 15), 2),
                          titleMargin),
    champion    = if_else(seasonId == 2022, "KIER", champion)
  )

regular <- matchups |>
  filter(isRegular) |>
  summarise(
    games = n(),
    wins = sum(outcome == "WIN"),
    losses = sum(outcome == "LOSS"),
    ties = sum(outcome == "TIE"),
    medianWins = sum(medianWin, na.rm = TRUE),
    pointsFor = round(sum(totalPoints), 2),
    pointsAgainst = round(sum(pointsAgainst), 2),
    expectedWins = round(sum(expectedWins), 3),
    best = max(totalPoints),
    worst = min(totalPoints),
    .by = c(seasonId, abbrev)
  ) |>
  mutate(
    pointsRank = rank(-pointsFor, ties.method = "min"),
    winRank = rank(-(wins + ties / 2), ties.method = "min"),
    .by = seasonId
  ) |>
  left_join(select(champs, seasonId, champion), by = "seasonId") |>
  mutate(titlist = abbrev == champion, champion = NULL) |>
  arrange(seasonId, winRank, -pointsFor)

write_json_at(regular, "seasons.json")
write_json_at(champs, "champions.json")

cat("done. archive covers", min(matchups$seasonId), "-", max(matchups$seasonId),
    sprintf("(%d seasons, %d matchups)\n", n_distinct(matchups$seasonId), nrow(matchups) / 2))
