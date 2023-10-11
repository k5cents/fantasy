library(tidyverse)
library(scales)
library(fflr)
library(k5)

# data --------------------------------------------------------------------

ffl_id(252353)

x <- tidy_scores(useMatchup = FALSE)

gaa <- bind_rows(
  k5::gaa,
  gaa %>% 
    filter(seasonId == 2022) %>% 
    mutate(seasonId = 2023)
)

x <- x %>% 
  select(-abbrev) %>% 
  left_join(gaa) %>% 
  relocate(abbrev, .after = teamId)

# funs --------------------------------------------------------------------

theme_gaa <- function(dat) {
  theme_classic() +
    theme(
      legend.position = "bottom",
      text = element_text(family = "Ubuntu Mono"),
      panel.background = element_rect(),
      axis.title.x = element_text(margin = margin(t = 10)),
      axis.title.y = element_text(margin = margin(r = 10))
    )
}

# score -------------------------------------------------------------------

x %>% 
  mutate(
    scoringPeriodId = fct_rev(as.factor(scoringPeriodId))
  ) %>% 
  group_by(abbrev) %>% 
  mutate(
    lbl_y = cumsum(points),
    lbl_txt = round(points)
  ) %>% 
  ungroup() %>% 
  ggplot(
    aes(
      x = reorder(abbrev, points),
      y = points,
      fill = scoringPeriodId
    )
  ) + 
  geom_col(
    color = "black"
  ) +
  geom_text(
    mapping = aes(
      y = lbl_y,
      label = lbl_txt
    ),
    size = 4,
    nudge_y = -10
  ) +
  coord_flip() +
  scale_fill_brewer(
    palette = "Dark2",
    direction = -1
  ) +
  theme_gaa() +
  labs(
    title = "Points Scored by Team (2023)",
    x = "Team",
    y = "Points",
    fill = "Week"
  ) +
  guides(fill = guide_legend(nrow = 1, reverse = TRUE))

ggsave(
  filename = sprintf("plots/scores-week_%s.png", Sys.Date()),
  height = 6,
  width = 12,
  dpi = 300
)


# wins --------------------------------------------------------------------


x %>% 
  mutate(
    scoringPeriodId = fct_rev(as.factor(scoringPeriodId))
  ) %>% 
  group_by(abbrev) %>% 
  mutate(
    lbl_y = cumsum(expectedWins),
    lbl_txt = ifelse(
      test = expectedWins > 0,
      yes = str_remove(as.character(round(expectedWins, 2)), "^0"),
      no = ""
    )
  ) %>% 
  ggplot(
    aes(
      x = reorder(abbrev, expectedWins),
      y = expectedWins,
      fill = scoringPeriodId
    )
  ) + 
  geom_col(
    color = "black"
  ) +
  geom_text(
    mapping = aes(
      y = lbl_y,
      label = lbl_txt
    ),
    size = 4,
    nudge_y = -0.05
  ) +
  scale_y_continuous(n.breaks = 8) +
  scale_fill_brewer(
    palette = "Dark2",
    direction = -1,
  ) +
  theme_gaa() +
  labs(
    title = "Expected Wins by Team (2023)",
    x = "Team",
    y = "Expected Wins",
    fill = "Week"
  ) +
  guides(fill = guide_legend(nrow = 1, reverse = TRUE))

ggsave(
  filename = sprintf("plots/wins-week_%s.png", Sys.Date()),
  height = 6,
  width = 12,
  dpi = 300
)

# simulation --------------------------------------------------------------

z <- league_simulation()

z <- z %>% 
  select(-abbrev) %>% 
  left_join(gaa) %>% 
  relocate(abbrev, .after = teamId)

z %>% 
  mutate(lbl_odds = percent(playoffPct, accuracy = 1)) %>%  
  ggplot(aes(reorder(abbrev, -playoffPct), playoffPct)) + 
  geom_col(aes(fill = playoffPct), color = "black", width = 0.8) + 
  theme_classic() + 
  scale_fill_viridis_c(option = "B", end = 0.90, guide = "none", begin = 0.05) + 
  geom_vline(xintercept = 4.5, linetype = 2) + 
  labs(x = NULL, y = NULL, title = "Playoff Odds", subtitle = Sys.Date()) + 
  scale_y_continuous(labels = scales::label_percent()) + 
  coord_cartesian(ylim = c(0, 1)) + 
  geom_text(aes(label = lbl_odds), vjust = -1, size = 3) +
  theme(
    axis.title.x = element_text(margin = margin(t = 10)),
    axis.title.y = element_text(margin = margin(r = 10)),
    text = element_text(family = "Ubuntu Mono"),
    plot.title.position = "plot",
    plot.title = element_text(
      hjust = 0.9,
      vjust = 1,
      margin = margin(b = -50, t = 30, r = 30),
      size = 24
    ),
    plot.subtitle = element_text(
      hjust = 0.92,
      vjust = 1,
      margin = margin(b = -60, t = 60, r = 35),
      size = 16,
      color = "grey40"
    )
  )

ggsave(
  sprintf("plots/playoff-odds_%s.png", Sys.Date()), 
  height = 7, 
  width = 5, 
  dpi = 300
)
