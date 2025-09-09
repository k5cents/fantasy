library(fflr)
library(dplyr)
library(glue)
library(stringr)

# get the live scoreboard
x <- live_scoring(leagueId = "252353", yetToPlay = TRUE, bonusWin = TRUE)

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

round_pad <- function(x, width = 5) {
  y <- character(length = length(x))
  y[x >= 100] <- formatC(x[x >= 100], format = "f", flag = "0", digits = 1)
  y[x <  100] <- formatC(x[x <  100], format = "f", flag = "0", digits = 2)
  y <- str_pad(y, width = width, side = "right", pad = "0")
}

# function to return the scoreboard string
print_scoreboard <- function(x, matchId) {
  y <- x %>% 
    filter(
      matchupId == matchId
    ) %>% 
    mutate(
      TEAM = as.character(abbrev),
      LIVE = round_pad(totalPointsLive),
      PROJ = round_pad(totalProjectedPointsLive),
      PLAY = paste(9 - toPlay, 9, sep = "/"),
      .keep = "none"
    ) %>% 
    mutate(
      across(
        everything(),
        ~str_pad(., width = 5, side = "left", pad = " ")
      )
    )
  
  z <- as.data.frame(t(y))
  
  out <- z %>% 
    glue_data(
      "{rownames(.)}:  {.[, 1]}  {.[, 2]}"
    )
  
  # add the time stamp row
  out <- c(
    format(Sys.time(), glue("WEEK {unique(x$currentMatchupPeriod)} %m/%d %H:%M")),
    "-------------------",
    out
  )
  
  cat(out, sep = "\n")
}

print_scoreboard(x, matchId = 50)
