library(tidyverse)
library(fflr)
library(k5)

ffl_id(252353)

x <- tidy_schedule()

x <- x %>% 
  filter(matchupPeriodId > 10)

s <- league_standings()

s %>% 
  select(
    abbrev,
    percentage
  ) %>% 
  arrange(desc(percentage))
