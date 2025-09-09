library(tidyverse)
library(scales)
library(fflr)
library(k5)

# data --------------------------------------------------------------------

ffl_id(252353)

x <- tidy_scores(useMatchup = FALSE)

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

# points for --------------------------------------------------------------

scale_fill_larger <- function(...) {
  scale_fill_manual(
    values = c(
      RColorBrewer::brewer.pal(8, "Dark2"),
      RColorBrewer::brewer.pal(8, "Set1")
    ),
    ...
  )
}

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
    nudge_y = -20
  ) +
  coord_flip() +
  scale_fill_larger() +
  scale_y_continuous(
    expand = expansion(mult = 0.01)
  ) +
  theme_gaa() +
  labs(
    title = "Points FOR by Team (2024)",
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


# points against ----------------------------------------------------------

x %>% 
  group_by(scoringPeriodId, matchupId) %>% 
  mutate(
    against = (sum(points) - points) * -1
  ) %>% 
  ungroup() %>% 
  mutate(
    scoringPeriodId = fct_rev(as.factor(scoringPeriodId)),
  ) %>% 
  group_by(abbrev) %>% 
  mutate(
    lbl_y = cumsum(against),
    lbl_txt = round(against)
  ) %>% 
  ungroup() %>% 
  ggplot(
    aes(
      x = reorder(abbrev, against),
      y = against,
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
    nudge_y = 20
  ) +
  coord_flip() +
  scale_fill_larger() +
  scale_y_continuous(expand = expansion(mult = 0.01)) +
  theme_gaa() +
  labs(
    title = "Points AGAINST by Team (2024)",
    x = "Team",
    y = "Points",
    fill = "Week"
  ) +
  guides(fill = guide_legend(nrow = 1, reverse = TRUE))

ggsave(
  filename = sprintf("plots/against-week_%s.png", Sys.Date()),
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
      test = expectedWins > 0.2,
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
    color = "black",
    # fill = "grey50"
  ) +
  geom_text(
    mapping = aes(
      y = lbl_y,
      label = lbl_txt
    ),
    size = 4,
    nudge_y = -0.1
  ) +
  scale_y_continuous(
    n.breaks = 8, 
    expand = expansion(mult = 0.01)
  ) +
  scale_fill_larger() +
  theme_gaa() +
  labs(
    title = "Expected Wins by Team (2024)",
    x = "Team",
    y = "Expected Wins",
    fill = "Week"
  ) +
  guides(fill = guide_legend(nrow = 1, reverse = TRUE)) +
  coord_flip()

ggsave(
  filename = sprintf("plots/wins-week_%s.png", Sys.Date()),
  height = 6,
  width = 12,
  dpi = 300
)

# bonus wins --------------------------------------------------------------

x %>% 
  mutate(
    expectedBonus = as.integer(points > median(points)),
    scoringPeriodId = fct_rev(as.factor(scoringPeriodId))
  ) %>% 
  pivot_longer(
    cols = c(expectedWins, expectedBonus),
    names_to = "winType",
    values_to = "expectedWins"
  ) %>% 
  group_by(abbrev) %>% 
  mutate(
    lbl_y = cumsum(expectedWins),
    lbl_txt = ifelse(
      test = expectedWins > 0.2,
      yes = str_remove(as.character(round(expectedWins, 2)), "^0"),
      no = ""
    )
  ) %>% 
  ggplot(
    aes(
      x = reorder(abbrev, expectedWins),
      y = expectedWins,
      fill = scoringPeriodId,
      alpha = winType,
      group = winType,
      linewidth = winType
    )
  ) + 
  geom_col(
    color = "black"
  ) +
  scale_linewidth_manual(values = c(0.1, 0.5)) +
  scale_alpha_manual(values = c(0.6, 1)) +
  scale_y_continuous(
    n.breaks = 8,
    expand = expansion(mult = 0.01)
  ) +
  scale_fill_larger() +
  theme_gaa() +
  labs(
    title = "Expected Wins by Team (2024)",
    x = "Team",
    y = "Expected Wins",
    fill = "Week"
  ) +
  guides(fill = guide_legend(nrow = 1, reverse = TRUE)) +
  coord_flip()

ggsave(
  filename = sprintf("plots/bonus-week_%s.png", Sys.Date()),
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

# -------------------------------------------------------------------------

s <- league_standings()

s %>% 
  select(-abbrev) %>% 
  left_join(gaa) %>% 
  ggplot(aes(pointsFor, pointsAgainst)) + 
  geom_label(aes(label = abbrev, fill = abbrev), family = "Ubuntu Mono") + 
  coord_equal() + 
  scale_fill_discrete(guide = "none") + 
  # scale_y_continuous(limits = c(320, 475)) +
  # scale_x_continuous(limits = c(320, 475)) +
  theme_classic() + 
  theme(text = element_text(family = "Ubuntu Mono")) + 
  geom_abline(slope = 1, intercept = 0, linetype = 2)

ggsave(
  sprintf("plots/scatter-for-against_%s.png", Sys.Date()), 
  height = 6, 
  width = 6, 
  dpi = 300
)


# -------------------------------------------------------------------------

x %>% 
  filter(points > 0) %>% 
  mutate(bonus = points >= 100) %>% 
  ggplot(aes(x = scoringPeriodId, y = points, color = abbrev)) + 
  geom_line(size = 3) + 
  geom_point(color = "black", size = 5, aes(shape = bonus)) + 
  facet_wrap(~abbrev, nrow = 2) +
  scale_color_discrete(guide = "none") +
  coord_cartesian(ylim = c(50, 150)) +
  geom_hline(yintercept = 100, linetype = 2) +
  scale_shape_discrete(guide = "none") +
  theme_classic() +
  theme(
    strip.background = element_rect(fill = "grey70")
  )

ggsave(
  sprintf("plots/points_history_%s.png", Sys.Date()), 
  height = 8, 
  width = 12, 
  dpi = 300
)

# -------------------------------------------------------------------------

calculate_streak <- function(points) {
  streak_data <- rle(points > 100)
  streaks <- unlist(lapply(seq_along(streak_data$lengths), function(i) {
    if (streak_data$values[i]) {
      seq_len(streak_data$lengths[i])
    } else {
      rep(0, streak_data$lengths[i])
    }
  }))
  return(streaks)
}

zz <- z %>%
  group_by(seasonId, abbrev) %>%
  arrange(scoringPeriodId) %>%
  mutate(streak = calculate_streak(points)) %>%
  ungroup()
