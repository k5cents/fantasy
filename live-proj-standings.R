library(tidyverse)
library(fflr)
library(k5)

ffl_id(252353)

x <- live_scoring(bonusWin = TRUE, yetToPlay = TRUE)

y <- x %>% 
  mutate(
    newPoints = totalProjectedPointsLive,
    matchWin = newPoints == max(newPoints),
    newWins = matchWin + bonusWin,
    .by = matchupId
  ) %>% 
  select(
    abbrev,
    newWins,
    newPoints,
    bonusWin
  ) %>% 
  arrange(desc(newPoints))

s <- league_standings()
s %>% 
  select(
    teamId,
    oldWins = wins,
    oldPoints = pointsFor
  ) %>% 
  left_join(y) %>% 
  mutate(
    projWins = oldWins + newWins,
    projPoints = oldPoints + newPoints
  ) %>% 
  arrange(
    desc(projWins),
    desc(projPoints)
  ) %>% 
  left_join(
    y = gaa %>% 
      filter(seasonId == 2022) %>% 
      select(-seasonId)
  ) %>% 
  relocate(abbrev, .after = teamId) %>% 
  select(
    abbrev,
    starts_with("proj")
  )
