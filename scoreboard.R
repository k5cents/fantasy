library(fflr)
library(dplyr)
library(glue)
library(stringr)

# get the live scoreboard
dat <- live_scoring(leagueId = "252353", yetToPlay = TRUE, bonusWin = TRUE)

# use standard abbrevs
gaa <- data.frame(
  teamId = c(1, 3, 4, 5, 6L, 8, 10, 11, 12, 13),
  abbrev = c("ANGS", "PEPE", "BILL", "CART", "KIER",
             "CORE", "NICK", "KYLE", "COLN", "CHAR")
  )

x <- x %>% 
  select(-abbrev) %>% 
  left_join(gaa, by = "teamId") %>% 
  relocate(abbrev, .before = 1)

# function to return the scoreboard string
print_scoreboard <- function(dat, matchId) {
  y <- dat %>% 
    filter(
      matchupId == matchId
    ) %>% 
    mutate(
      TEAM = as.character(abbrev),
      LIVE = round(totalPointsLive, 1),
      PROJ = round(totalProjectedPointsLive, 1),
      PLAY = paste(9 - toPlay, 9, sep = "/"),
      .keep = "none"
    ) %>% 
    mutate(
      across(
        everything(),
        ~str_pad(., width = 5)
      )
    )
  
  z <- as.data.frame(t(y))
  
  out <- z %>% 
    glue_data(
      "{rownames(.)}:  {.[, 1]}  {.[, 2]}"
    )
  
  # add the time stamp row
  out <- c(
    format(Sys.time(), "WEEK: 8 %m/%d %H:%M"),
    "-------------------",
    out
  )
  
  cat(out, sep = "\n")
}

print_scoreboard(dat, matchId = 40)
