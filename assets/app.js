/* Shared runtime for the GAA site.
   Plot and d3 arrive as globals from the vendored UMD bundles (load order
   matters: d3 first, Plot second). */

const d3 = globalThis.d3;
export const Plot = globalThis.Plot;

/* ── owner identity ───────────────────────────────────────────────────────
   Twelve owners have appeared since 2015. Each gets one colour used on every
   page -- charts, table chips, the head-to-head matrix -- so a colour means
   the same person everywhere. Hues are spaced for separation and tuned to sit
   legibly on both the dark and light surfaces.

   Retired owners (CHAR, ROWN) are greys, so hue is spent only on the ten
   who still play: two greys of different lightness keep them apart on the
   all-time charts. Re-spaced December 2026 -- PEPE (sky, 7.7 CIEDE2000 from
   BILL) and COLN (emerald, 10.1 from KIER) were the closest pairs; moving
   PEPE, COLN, KYLE and NICK lifted the closest active pair to 16.6. Red-green
   colour blindness barely improves (worst pair ~3 either way): ten hues can't
   all survive it, so owner labels, not colour, carry identity there.

   Light mode has its own shade of each owner: same hue, darker, so every
   mark clears 3:1 on the white surfaces (the dark shades managed ~1.5-2.7
   there; PEPE's cyan and JUST's lime were close to invisible). Each shade's
   lightness was tuned for separation, not just darkened -- darkening alone
   squeezed the closest pair to 13.0; tuned, it is 16.6, the same as dark.
   Hue moves at most 6 degrees so an owner reads as the same person in both. */

export const OWNERS = {
  ANGS: "#e8b339", BILL: "#56a8e8", CART: "#f4795b", CHAR: "#6b7280",
  COLN: "#33ac5a", CORE: "#f472b6", JUST: "#a3e635", KIER: "#2dd4bf",
  KYLE: "#cf7bff", NICK: "#7078f5", PEPE: "#5cdefc", ROWN: "#a3a9b3",
};
const OWNERS_LIGHT = {
  ANGS: "#946c00", BILL: "#3272b0", CART: "#da6144", CHAR: "#5a616e",
  COLN: "#037227", CORE: "#bd3d85", JUST: "#718d07", KIER: "#038f78",
  KYLE: "#a753d4", NICK: "#4041d6", PEPE: "#0590a5", ROWN: "#828791",
};

/** An owner's colour in the theme on screen, for charts and anything else
 *  drawn from JS -- which redraws on a theme change (`onTheme`). */
export const ownerColor = (a) => (isDark() ? OWNERS : OWNERS_LIGHT)[a] ?? "#7a808a";

/** The same colour as a CSS variable, for inline styles in HTML. Chips aren't
 *  re-rendered on a theme change, so they must follow the stylesheet instead
 *  of baking in a hex. The variables are written once, below, from the two
 *  palettes above, so the hexes live in one place. */
export const ownerVar = (a) => `var(--o-${a}, #7a808a)`;

{
  const vars = (pal) => Object.entries(pal).map(([a, c]) => `--o-${a}:${c}`).join(";");
  // the same three selectors gaa.css uses for its light values
  const style = document.createElement("style");
  style.textContent = `:root{${vars(OWNERS)}}` +
    `@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){${vars(OWNERS_LIGHT)}}}` +
    `:root[data-theme="light"]{${vars(OWNERS_LIGHT)}}`;
  document.head.append(style);
}

/** An owner's chip, linked to their manager page. `extra` is appended inside the chip
 *  (e.g. a title star) so it shares the link. */
export const ownerTag = (a, extra = "") =>
  `<a class="owner" href="/manager/${a}/" style="--owner:${ownerVar(a)}">${a}${extra}</a>`;

/** A pair's rivalry page. Built once per pair in alphabetical order, so either
 *  argument order lands on the same page. */
export const rivalryHref = (a, b) => `/rivalry/${[a, b].sort().join("-")}/`;
export const ownerScale = () => ({
  type: "categorical",
  domain: Object.keys(OWNERS),
  range: Object.keys(OWNERS).map(ownerColor),
});

/* ── theme ───────────────────────────────────────────────────────────────
   Charts can't inherit CSS variables for mark fills (Plot's ordinal legend
   won't resolve them), so read the computed values once per theme change and
   hand real colours to Plot. */

const systemDark = matchMedia("(prefers-color-scheme: dark)");

const readTheme = () => {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return {
    dark: isDark(),
    fg: v("--fg"), muted: v("--muted"), dim: v("--dim"),
    border: v("--border"), surface: v("--surface"), bg: v("--bg"),
    accent: v("--accent"), pos: v("--pos"), neg: v("--neg"),
  };
};

export let theme = readTheme();
const themeSubs = new Set();

export function onTheme(fn) {
  themeSubs.add(fn);
  return () => themeSubs.delete(fn);
}

const themeChanged = () => {
  // let the CSS custom properties settle before re-reading them
  requestAnimationFrame(() => {
    theme = readTheme();
    themeSubs.forEach((fn) => fn(theme));
    labelToggle();
  });
};
systemDark.addEventListener("change", themeChanged);

/* The masthead toggle. `data-theme` on <html> overrides the OS (gaa.css);
   the shell's inline script restores it from localStorage before first
   paint. The button always flips what the reader sees, but a choice that
   matches the OS is stored as no choice at all -- so someone who toggles
   back is following their system again, and a later OS switch (or the
   evening auto-switch) still carries them along. Two states rather than a
   light/dark/system cycle, which needs a third click to explain itself. */
function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : systemDark.matches;
}

function setTheme(t) {
  const root = document.documentElement;
  const follow = t === (systemDark.matches ? "dark" : "light");
  if (follow) delete root.dataset.theme; else root.dataset.theme = t;
  try {
    if (follow) localStorage.removeItem("theme"); else localStorage.setItem("theme", t);
  } catch { /* private mode: the choice lasts the page, which is fine */ }
  themeChanged();
}

function labelToggle() {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const label = `Switch to ${isDark() ? "light" : "dark"} mode`;
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

document.getElementById("theme-toggle")
  ?.addEventListener("click", () => setTheme(isDark() ? "light" : "dark"));
labelToggle();

// another tab toggled: follow it, so the site never shows two themes at once
addEventListener("storage", (e) => {
  if (e.key !== "theme") return;
  const root = document.documentElement;
  if (e.newValue) root.dataset.theme = e.newValue; else delete root.dataset.theme;
  themeChanged();
});

/* Shared Plot options. Spread into every Plot.plot() call. */
export const base = (extra = {}) => ({
  style: {
    fontFamily: '"Inter", ui-sans-serif, system-ui, sans-serif',
    fontSize: "12px",
    background: "transparent",
    color: theme.fg,
  },
  ...extra,
});

/* ── data ────────────────────────────────────────────────────────────────── */

const cache = new Map();

/** Fetch JSON once per path. Baked archive files are immutable, so caching
 *  them in-page is free; pass {fresh:true} for anything the updater rewrites. */
export async function loadJSON(path, { fresh = false } = {}) {
  if (!fresh && cache.has(path)) return cache.get(path);
  const url = fresh ? `${path}?t=${Date.now()}` : path;
  const res = await fetch(url, fresh ? { cache: "no-store" } : {});
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  const data = await res.json();
  if (!fresh) cache.set(path, data);
  return data;
}

/** Build-time snapshot inlined by build-site.R, so a page still renders
 *  something useful before (or without) a successful fetch. */
export function inlined(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  try { return JSON.parse(el.textContent); } catch { return null; }
}

/* ── rendering ───────────────────────────────────────────────────────────
   One helper drives every chart: redraw on container resize AND on theme
   change, and never redraw for a width that hasn't actually changed (Plot
   re-renders are cheap but not free, and ResizeObserver fires a lot). */

export function responsive(el, draw) {
  if (typeof el === "string") el = document.querySelector(el);
  if (!el) return;
  let lastWidth = 0;

  const render = (width) => {
    try {
      el.replaceChildren(draw(width, theme));
    } catch (err) {
      console.error(err);
      el.replaceChildren(Object.assign(document.createElement("div"), {
        className: "error", textContent: `Chart failed: ${err.message}`,
      }));
    }
  };

  new ResizeObserver(([entry]) => {
    const w = Math.floor(entry.contentRect.width);
    if (!w || w === lastWidth) return;
    lastWidth = w;
    render(w);
  }).observe(el);

  onTheme(() => lastWidth && render(lastWidth));

  // Width and theme are the only things `responsive` watches. A chart whose
  // *content* changes -- a toggle switching which series is drawn -- calls
  // redraw() to re-run the same draw function at the current width.
  return { redraw: () => lastWidth && render(lastWidth) };
}

export function fail(el, err) {
  if (typeof el === "string") el = document.querySelector(el);
  console.error(err);
  if (el) el.replaceChildren(Object.assign(document.createElement("div"), {
    className: "error", textContent: String(err.message ?? err),
  }));
}


/* ── sortable tables ─────────────────────────────────────────────────────
   Each column owns both its sort value and its cell renderer, so the header
   list and the row markup can't drift out of order.

   columns: { key, label, value?, cell, num?, asc?, help? }
     key    identifies the column and, by default, the field to sort on
     value  optional accessor for the sort value (defaults to d[key])
     cell   (d, i) -> innerHTML for the cell
     num    right-align with tabular figures
     asc    sort ascending on first click (default: descending)
*/
export function sortableTable(target, { columns, rows, sort, desc }) {
  const el = typeof target === "string" ? document.querySelector(target) : target;
  if (!el) return { update() {} };

  let data = rows;
  let key = sort ?? columns[0].key;
  let dir = desc ?? !(columns.find((c) => c.key === key)?.asc);

  const valueOf = (col) => col.value ?? ((d) => d[col.key]);

  function draw() {
    const col = columns.find((c) => c.key === key) ?? columns[0];
    const get = valueOf(col);
    const sorted = [...data].sort((a, b) => {
      const A = get(a), B = get(b);
      const cmp = typeof A === "string" && typeof B === "string"
        ? A.localeCompare(B)
        : (A ?? 0) - (B ?? 0);
      return dir ? -cmp : cmp;
    });

    const head = columns.map((c) => {
      const active = c.key === key;
      const aria = active ? (dir ? "descending" : "ascending") : "none";
      return `<th data-key="${c.key}" tabindex="0" role="columnheader"` +
        ` aria-sort="${aria}" class="sortable${active ? " sorted" : ""}"` +
        (c.help ? ` title="${c.help}"` : "") +
        `>${c.label}<span class="sort-arrow">${active ? (dir ? "↓" : "↑") : ""}</span></th>`;
    }).join("");

    const body = sorted.map((d, i) => "<tr>" + columns.map((c) =>
      `<td${c.num ? ' class="num"' : ""}>${c.cell(d, i)}</td>`).join("") + "</tr>").join("");

    el.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;

    el.querySelectorAll("th.sortable").forEach((th) => {
      const pick = () => {
        const k = th.dataset.key;
        if (k === key) dir = !dir;
        else { key = k; dir = !(columns.find((c) => c.key === k)?.asc); }
        draw();
      };
      th.addEventListener("click", pick);
      th.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); }
      });
    });
  }

  draw();
  // swapping the rows (e.g. picking another season) keeps the current sort
  return { update(next) { data = next; draw(); } };
}


/* ── continuous colour ───────────────────────────────────────────────────
   House convention: anything encoding a continuous value uses viridis.
   Categorical things (which owner) use OWNERS above; the two never mix.

   `begin` lifts the floor off viridis's darkest purple (#440154), which is
   nearly invisible against this site's near-black background. The ggplot
   originals did the same thing with scale_fill_viridis_c(begin=, end=). */
export const viridis = (domain = [0, 1], { begin = 0.12, end = 1 } = {}) =>
  d3.scaleSequential(domain, (t) => d3.interpolateViridis(begin + t * (end - begin)))
    .clamp(true);

/** Black or white text, chosen by the background's relative luminance.
 *  A sequential ramp runs dark to bright, so neither one works throughout. */
export function textOn(bg) {
  const c = d3.rgb(bg);
  const L = (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  return L > 0.58 ? "#15181c" : "#ffffff";
}

/* ── segmented control ─────────────────────────────────────
   Two of the ported charts differ only in which series they draw (points for
   vs against, expected wins vs wins above the median). Showing them as one
   chart with a switch invites the comparison the two separate PNGs never
   could, and halves the scrolling.

   items: { value, label, help? }  — onPick receives the new value. */

export function segmented(target, items, onPick, initial = items[0].value) {
  const el = typeof target === "string" ? document.querySelector(target) : target;
  if (!el) return;
  let value = initial;

  el.className = "seg";
  el.setAttribute("role", "group");
  el.innerHTML = items.map((it) =>
    `<button type="button" data-value="${it.value}"` +
    ` aria-pressed="${it.value === value}"` +
    (it.help ? ` title="${it.help}"` : "") + `>${it.label}</button>`).join("");

  el.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-value]");
    if (!btn || btn.dataset.value === value) return;
    value = btn.dataset.value;
    el.querySelectorAll("button").forEach((b) =>
      b.setAttribute("aria-pressed", b.dataset.value === value));
    onPick(value);
  });
}

/* ── formatting ──────────────────────────────────────────────────────────── */

export const fmt = {
  pts: (n) => d3.format(",.1f")(n),
  int: (n) => d3.format(",d")(Math.round(n)),
  pct: (n) => d3.format(".0%")(n),
  rec: (w, l, t) => (t ? `${w}-${l}-${t}` : `${w}-${l}`),
  ord: (n) => {
    const s = ["th", "st", "nd", "rd"], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  },
  /* A duration in one unit: 45s, 4m, 2h, 3d. Rounded DOWN, so an age never
     claims more time has passed than has. (Lives here rather than as a bare
     `span` export -- four page modules already have a local `span` of their
     own, and importing this one would collide.) */
  span: (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  },
};

/* ── season progress ─────────────────────────────────────────────────────── */

/* The last scoring period with any points on the board. A week already in the
   payload but not yet played comes back all zeroes; a week HALF played comes
   back half scored, so on its own this over-reports from Sunday lunchtime
   until the week is done. It is the lower bound, not the answer. */
export function lastWeekPlayed(scores) {
  if (!scores?.length) return 0;
  return d3.max(
    d3.rollups(scores, (v) => d3.sum(v, (d) => d.points), (d) => d.scoringPeriodId)
      .filter(([, pts]) => pts > 0),
    ([week]) => week,
  ) ?? 0;
}

/* The one eyebrow line every cumulative page uses.
   `status.week` is the week in PLAY and would over-report all week, so the
   updater publishes `status.complete`: the last week whose results are final.
   Neither source is trustworthy alone -- `complete` runs ahead in the
   offseason, when ESPN's period sits past the last game played, and it can
   also go stale if the updater loses the live feed mid-week. Taking the lower
   of the two means a week has to be both final upstream and actually scored
   here before a page claims it. Missing `complete` (a status.json written by
   an older updater) falls back to the data alone. */
export const weeksThrough = (status, scores) =>
  Math.min(status?.complete ?? Infinity, lastWeekPlayed(scores), regularWeeks(status));

export const throughWeek = (status, scores) => {
  const week = weeksThrough(status, scores);
  return week
    ? `${status?.season} · through week ${week}`
    : `${status?.season} · no games played yet`;
};

/* Scores trimmed to the weeks that are actually in the books. Every
   cumulative number -- H2H, median wins, expected wins, season totals -- has
   to come from this rather than from the raw payload, or a Sunday afternoon
   silently counts a half-finished week and the page contradicts itself: a
   2-0 record next to an H2H of 2 after one week. The live page is the one
   place that WANTS the in-progress week, and it reads live.json instead.

   Regular season only (weeksThrough stops there). scores.json is fflr's pointsByScoringPeriod, which
   carries the playoff weeks too, as plain rows with nothing to mark them --
   so from week 14 every record, median win and season total on the site
   would have quietly grown a playoff game (caught 2026-12-06, before the
   first one was played). /playoffs/ reads the playoff weeks for itself. */
export const playedScores = (scores, status) => {
  const through = weeksThrough(status, scores);
  return (scores ?? []).filter((d) => d.scoringPeriodId <= through);
};

/* The last regular-season week, and the NFL weeks each matchup period spans.
   status.json carries both from ESPN's settings (updater/update.R); a file
   from an older updater falls back to the shape every season since 2021 has
   had: 13 one-week periods, then two-week playoff rounds. A regular-season
   matchup period and its scoring week share a number; a playoff one doesn't. */
export const regularWeeks = (status) => status?.regular ?? 13;

export function periodWeeks(status, period) {
  const got = status?.periods?.[period];
  if (Array.isArray(got) && got.length) return got;
  const reg = regularWeeks(status);
  if (period <= reg) return [period];
  const first = reg + 1 + 2 * (period - reg - 1);
  return [first, first + 1];
}

/* ── the playoffs ────────────────────────────────────────────────────────
   A playoff week has no median game and its matchup is a round of two NFL
   weeks added together. /playoffs/ draws the bracket; /live/ and /matchup/
   show the week in play, and all three name a game the same way. */

export const isPlayoffWeek = (status, week = status?.week) =>
  week != null && week > regularWeeks(status);

/* The matchup period an NFL week is played in. */
export function periodOf(status, week) {
  const reg = regularWeeks(status);
  if (week <= reg) return week;
  for (let p = reg + 1; p <= reg + 4; p++) if (periodWeeks(status, p).includes(week)) return p;
  return null;
}

/* The bracket is ESPN's as it has actually been played. The league's written
   constitution (docs/constitution.md, deleted 2026-12-08 as long out of date)
   had 7 v 10 and 8 v 9 instead; nobody plays that. history.json, 2023-2025, the same
   every year: round one is 1v4, 2v3, 5v6, 7v8, 9v10; round two puts the two
   semifinal winners in the final and the losers in the third-place game, the
   5v6 and 7v8 winners play for 5th, the 5v6 loser meets the 9v10 winner for
   7th, and the 7v8 and 9v10 losers play the Griz Bowl. Ties go to the higher
   seed, which is a guess (ESPN's `tiebreak` field has never been needed). */
export const ROUND1 = [
  { name: "Semifinal", hi: 1, lo: 4 },
  { name: "Semifinal", hi: 2, lo: 3 },
  { name: "Consolation", hi: 5, lo: 6 },
  { name: "Consolation", hi: 7, lo: 8 },
  { name: "Consolation", hi: 9, lo: 10 },
];
// [W|L, round-one game]; places go to the winner and the loser
export const ROUND2 = [
  { name: "Championship", a: ["W", 0], b: ["W", 1], places: [1, 2] },
  { name: "Third place", a: ["L", 0], b: ["L", 1], places: [3, 4] },
  { name: "Fifth place", a: ["W", 2], b: ["W", 3], places: [5, 6] },
  { name: "Seventh place", a: ["L", 2], b: ["W", 4], places: [7, 8] },
  { name: "Griz Bowl", a: ["L", 3], b: ["L", 4], places: [9, 10] },
];

/* Seeds as ESPN set them; if standings.json ever comes without a clean 1..n,
   the regular season decides them the way J.4 says: wins, then points.
   `banked` is seasonRecords() over the regular season. */
export function playoffSeeds(standings, banked) {
  const n = standings?.length ?? 0;
  const s = (standings ?? []).map((d) => +d.playoffSeed);
  if (n && new Set(s).size === n && s.every((x) => x >= 1 && x <= n)) {
    return [...standings].sort((a, b) => a.playoffSeed - b.playoffSeed).map((d) => d.abbrev);
  }
  return [...banked.values()]
    .sort((a, b) => (b.w + b.t / 2) - (a.w + a.t / 2) || b.pf - a.pf).map((d) => d.abbrev);
}

/* Which bracket game each manager is in during `period`: abbrev -> { round,
   name, label, order, opp }. Round one is named from the seeds alone; round
   two from round one's results in scores.json, so it is empty until every
   round-one week is in. A pairing the ladder doesn't predict gets no entry
   -- the pages check `opp` against the scoreboard's own pairing and print no
   name rather than a wrong one. */
export function bracketGames(status, scores, standings, period) {
  const out = new Map();
  const reg = regularWeeks(status);
  const seeds = playoffSeeds(standings, seasonRecords(playedScores(scores, status)));
  if (seeds.length !== ROUND1.length * 2) return out;
  const put = (round, gi, g, x, y, label) => {
    if (!x || !y) return;
    out.set(x, { round, name: g.name, label, order: gi, opp: y });
    out.set(y, { round, name: g.name, label, order: gi, opp: x });
  };
  const r1 = ROUND1.map((g) => [seeds[g.hi - 1], seeds[g.lo - 1]]);
  if (period === reg + 1) {
    ROUND1.forEach((g, gi) => put(1, gi, g, ...r1[gi], `${g.name} · ${g.hi} v ${g.lo}`));
  } else if (period === reg + 2) {
    const weeks = periodWeeks(status, reg + 1);
    const pts = new Map();
    for (const d of scores ?? []) {
      if (weeks.includes(d.scoringPeriodId)) pts.set(d.abbrev, (pts.get(d.abbrev) ?? 0) + d.points);
    }
    const counted = d3.rollup((scores ?? []).filter((d) => weeks.includes(d.scoringPeriodId)),
                              (v) => v.length, (d) => d.abbrev);
    if (!seeds.every((a) => counted.get(a) === weeks.length)) return out;
    // the higher seed is listed first, and takes a tie
    const W = r1.map(([hi, lo]) => (pts.get(hi) >= pts.get(lo) ? hi : lo));
    const L = r1.map(([hi, lo], gi) => (W[gi] === hi ? lo : hi));
    const pick = ([wl, gi]) => (wl === "W" ? W : L)[gi];
    ROUND2.forEach((g, gi) => put(2, gi, g, pick(g.a), pick(g.b), g.name));
  }
  return out;
}

/* Points a manager already has in the round before `week`: the earlier
   weeks of its matchup period, from scores.json. Zero in a round's first
   week, and in the regular season. */
export function roundBanked(status, scores, week) {
  const period = periodOf(status, week);
  if (!isPlayoffWeek(status, week) || period == null) return () => 0;
  const earlier = periodWeeks(status, period).filter((w) => w < week);
  const pts = new Map();
  for (const d of scores ?? []) {
    if (earlier.includes(d.scoringPeriodId)) pts.set(d.abbrev, (pts.get(d.abbrev) ?? 0) + d.points);
  }
  return (abbrev) => pts.get(abbrev) ?? 0;
}

/* Cuts live.json's rows (abbrev, scored, proj) down to this NFL week alone,
   in place, whatever the feed says about a two-week round. ESPN may serve
   `totalPointsLive` for the whole matchup period or for the scoring week --
   nothing recorded before 2026-12-06 shows which, because the log started
   after last year's playoffs. players.json is unambiguously this week, so
   where it is there it settles the question, and it supplies what each roster
   still has to come too (the live projection might fold in a week nobody has
   played). `earlier(abbrev)` is the round's points before this week.
   Returns players.json's rows for the week when they cover every roster,
   else null, and which reading of the feed won. */
export function thisWeek(rows, players, week, earlier) {
  const ps = (players ?? []).filter((p) => p.week == null || p.week === week);
  const starters = ps.filter((p) => p.slot !== "BE");
  const have = starters.length > 0 && rows.every((d) => starters.some((p) => p.abbrev === d.abbrev));
  let cumulative;
  if (have) {
    const wk = d3.rollup(starters, (v) => d3.sum(v, (p) => +p.actual || 0), (p) => p.abbrev);
    const near = (d, x) => Math.abs(d.scored - x);
    cumulative = d3.sum(rows, (d) => near(d, wk.get(d.abbrev) + earlier(d.abbrev))) <
                 d3.sum(rows, (d) => near(d, wk.get(d.abbrev)));
  } else {
    // in the second week every roster's matchup total is at least its first
    cumulative = rows.every((d) => d.scored >= earlier(d.abbrev) - 0.01) &&
                 d3.sum(rows, (d) => earlier(d.abbrev)) > 0;
  }
  const left = have
    ? d3.rollup(starters, (v) => d3.sum(v, (p) => (+p.proj || 0) * (p.left ?? 0)), (p) => p.abbrev)
    : null;
  for (const d of rows) {
    if (cumulative) { d.scored -= earlier(d.abbrev); d.proj -= earlier(d.abbrev); }
    d.remaining = left ? left.get(d.abbrev) ?? 0 : Math.max(0, d.proj - d.scored);
    d.proj = d.scored + d.remaining;
  }
  return { players: have ? ps : null, cumulative };
}

/* ── season record, by component ─────────────────────────────────────────
   One accumulator per manager over whatever weeks are handed in -- so pass
   playedScores(), or a half-finished week counts as a result.

   ESPN's own `wins` folds the median game in, which is why a team can be 2-0
   after a single week, and why anything compared against it has to be counted
   the same way. Both halves are kept separately (`h2h`, `med`) as well as
   totalled (`w`, `l`, `t`), because the pages want both: Standings shows the
   components side by side, Live adds this week's two games onto the total.

   The line is the week's median over every score in it, and a win is strictly
   above it, matching how the league's bonus game is settled. With an even
   number of teams the line falls between the 5th and 6th scores, so nobody
   can sit exactly on it; with an odd number the middle team takes the loss. */
export function seasonRecords(scores) {
  const acc = new Map();
  if (!scores?.length) return acc;

  for (const week of d3.group(scores, (d) => d.scoringPeriodId).values()) {
    const line = d3.median(week, (d) => d.points);
    const byMatchup = d3.group(week, (d) => d.matchupId);

    for (const row of week) {
      const r = acc.get(row.abbrev) ??
        { abbrev: row.abbrev, h2h: 0, med: 0, xw: 0, weeks: 0, w: 0, l: 0, t: 0, pf: 0, pts: [] };

      const opp = byMatchup.get(row.matchupId)?.find((p) => p.teamId !== row.teamId);
      if (opp) {                          // a lone row is a bye, not a game
        if (row.points > opp.points) { r.h2h++; r.w++; }
        else if (row.points < opp.points) r.l++;
        else r.t++;
      }
      if (row.points > line) { r.med++; r.w++; } else r.l++;

      r.xw += row.expectedWins ?? 0;
      r.weeks++;
      r.pf += row.points;
      r.pts.push(row.points);
      acc.set(row.abbrev, r);
    }
  }
  return acc;
}

/* ── season baselines ────────────────────────────────────────────────────
   The league has run with 8 teams and with 10. Fewer teams leaves deeper
   rosters, so raw scoring drifts with league size -- and with scoring rules
   and the NFL itself. Rather than model any of that, every normalized number
   compares a score to the season it was scored in: `z` in standard deviations
   from the season mean, `plus` as a percentage of it (100 = average).

   Pass regular-season matchup rows (history.json filtered on isRegular);
   playoff matchups span two NFL weeks and would inflate the baseline. Rows are
   annotated in place; the per-season baselines are returned. */
export function seasonBaselines(reg) {
  const league = d3.rollup(reg, (v) => ({
    teams: new Set(v.map((d) => d.abbrev)).size,
    mean: d3.mean(v, (d) => d.totalPoints),
    sd: d3.deviation(v, (d) => d.totalPoints),
  }), (d) => d.seasonId);

  for (const d of reg) {
    const lg = league.get(d.seasonId);
    d.margin = d.totalPoints - d.pointsAgainst;
    d.z = (d.totalPoints - lg.mean) / lg.sd;
    d.marginZ = d.margin / lg.sd;
    d.plus = (100 * d.totalPoints) / lg.mean;
    d.paPlus = (100 * d.pointsAgainst) / lg.mean;
  }
  return league;
}

/* ── history, archive plus the season in progress ────────────────────────
   history.json ends with the last season baked from the k5 package; the
   current season lives in /data/ until it is baked at season's end. This
   rebuilds its completed regular-season weeks into history.json's own shape,
   so every all-time page -- records, managers, rivalries -- is current the
   Monday a week ends, not the following summer. Rows it adds carry
   `live: true`.

   Only weeks that are in the books count (playedScores), and only the regular
   season: current-season playoffs arrive with the bake, bracket and all. Once
   a season IS in the archive its /data/ copy is ignored, so a re-bake never
   double-counts. Any failure here just returns the archive. */
export async function loadHistory() {
  const archive = await loadJSON("/archive/history.json");
  try {
    const [status, scores] = await Promise.all([
      loadJSON("/data/status.json", { fresh: true }),
      loadJSON("/data/scores.json", { fresh: true }),
    ]);
    return archive.concat(currentSeason(archive, status, scores));
  } catch {
    return archive;
  }
}

function currentSeason(archive, status, scores) {
  if (!scores?.length) return [];
  const season = scores[0].seasonId;
  if (archive.some((d) => d.seasonId === season)) return [];

  const rows = [];
  for (const [week, games] of d3.group(playedScores(scores, status), (d) => d.scoringPeriodId)) {
    const median = d3.median(games, (d) => d.points);
    const byMatchup = d3.group(games, (d) => d.matchupId);
    for (const d of games) {
      const opp = byMatchup.get(d.matchupId)?.find((o) => o.teamId !== d.teamId);
      if (!opp) continue;   // a bye, or half a pair: not a game
      const outcome = d.points > opp.points ? "WIN" : d.points < opp.points ? "LOSS" : "TIE";
      rows.push({
        seasonId: season, matchupPeriodId: week, matchupId: d.matchupId,
        teamId: d.teamId, abbrev: d.abbrev, opponent: opp.abbrev, isHome: d.isHome,
        isRegular: true, playoffTierType: "NONE",
        totalPoints: d.points, espnPoints: d.points, kickerAdj: 0,
        isWinner: outcome === "WIN", outcome, espnWinner: outcome === "WIN", corrected: false,
        medianLine: median, medianWin: d.points > median,
        medianOutcome: d.points > median ? "WIN" : "LOSS",
        expectedWins: d.expectedWins,
        pointsAgainst: opp.points,
        live: true,
      });
    }
  }
  return rows;
}

/* ── lineups: coaching grades ────────────────────────────────────────────
   One row per team per regular-season week, 2018 onward: `actual` (what the
   started lineup scored), `optimal` (the best legal lineup from the same
   roster, in hindsight) and `autopilot` (what ESPN's projected-best lineup
   actually scored). Archive from R/bake-lineups.R, current season from the
   updater, merged the same way as loadHistory().

   Each row gains:
     eff        actual / optimal
     left       points left on the bench
     vsAuto     actual - autopilot: + means you beat ESPN's own lineup
     lineupLoss lost, but the best lineup would have won
     perfect    started the best possible lineup
     coachPlus  eff against that season's league-wide efficiency, 100 = average

   Coach+ exists for the same reason as PF+: bench depth -- and so the room to
   leave points behind -- moves with league size, so raw efficiency isn't
   comparable between an 8-team and a 10-team year. */
export async function loadLineups() {
  const archive = await loadJSON("/archive/lineups.json");
  let live = [];
  try {
    const cur = await loadJSON("/data/lineups.json", { fresh: true });
    const baked = new Set(archive.map((d) => d.seasonId));
    live = cur.filter((d) => !baked.has(d.seasonId)).map((d) => ({ ...d, live: true }));
  } catch { /* the archive stands on its own */ }

  const rows = archive.concat(live);
  const leagueEff = d3.rollup(rows, (v) => d3.sum(v, (d) => d.actual) / d3.sum(v, (d) => d.optimal),
                              (d) => d.seasonId);
  for (const d of rows) {
    d.eff = d.optimal > 0 ? d.actual / d.optimal : 1;
    d.left = d.optimal - d.actual;
    d.vsAuto = d.autopilot == null ? null : d.actual - d.autopilot;
    d.lineupLoss = d.opponentActual != null && d.actual < d.opponentActual && d.optimal > d.opponentActual;
    d.perfect = d.left < 0.005;
    d.leagueEff = leagueEff.get(d.seasonId);
    d.coachPlus = (100 * d.eff) / d.leagueEff;
  }
  return rows;
}

/** Coaching totals for any set of lineup rows (a manager, a season, a pair).
 *  Coach+ is actual points against what a league-average coach would have got
 *  from the same rosters, so a big week counts for more than a quiet one. */
export function coachingSummary(rows) {
  const games = rows.length;
  const actual = d3.sum(rows, (d) => d.actual);
  const optimal = d3.sum(rows, (d) => d.optimal);
  const auto = rows.filter((d) => d.vsAuto != null);
  return {
    games,
    seasons: new Set(rows.map((d) => d.seasonId)).size,
    eff: optimal ? actual / optimal : null,
    coachPlus: optimal ? (100 * actual) / d3.sum(rows, (d) => d.optimal * d.leagueEff) : null,
    left: games ? d3.mean(rows, (d) => d.left) : null,
    vsAuto: auto.length ? d3.mean(auto, (d) => d.vsAuto) : null,
    // About four weeks in ten, a lineup IS ESPN's projected lineup, so "beat
    // autopilot" is only meaningful for the weeks a manager overrode it: how
    // often they did, and how often the override paid off.
    overrode: auto.length ? auto.filter((d) => Math.abs(d.vsAuto) > 0.005).length / auto.length : null,
    rightCalls: (() => {
      const calls = auto.filter((d) => Math.abs(d.vsAuto) > 0.005);
      return calls.length ? calls.filter((d) => d.vsAuto > 0).length / calls.length : null;
    })(),
    lineupLosses: rows.filter((d) => d.lineupLoss).length,
    perfect: rows.filter((d) => d.perfect).length,
  };
}

/* ── positions: scoring by position, among starters ─────────────────────────
   One row per team per regular-season week, 2018 onward: points scored that
   week by started players at each position -- a RB started at FLEX or the
   superflex (OP) slot still counts as a RB, so this answers "who has the best
   RB" rather than "who scores the most from the RB slot". Archive from
   R/bake-positions.R, current season from the updater, merged the same way as
   loadLineups(). A position is `null` for a team-week only when nothing was
   legally started there, which is rare. */
/* FLEX is not a position but the RB/WR/TE a projection-set lineup would have
   started there, starters or not -- see updater/positions.R. */
export const POSITIONS = ["QB", "RB", "WR", "TE", "FLEX", "K", "DST"];
export const posLabel = (p) => (p === "DST" ? "D/ST" : p);

export async function loadPositions() {
  const archive = await loadJSON("/archive/positions.json");
  let live = [];
  try {
    const cur = await loadJSON("/data/positions.json", { fresh: true });
    const baked = new Set(archive.map((d) => d.seasonId));
    live = cur.filter((d) => !baked.has(d.seasonId)).map((d) => ({ ...d, live: true }));
  } catch { /* the archive stands on its own */ }
  return archive.concat(live);
}

/** Games started and average points at `pos`, for any set of position rows
 *  (a manager, a season, a manager-season). */
export function positionSummary(rows, pos) {
  const played = rows.filter((d) => d[pos] != null);
  return {
    games: played.length,
    seasons: new Set(rows.map((d) => d.seasonId)).size,
    avg: played.length ? d3.mean(played, (d) => d[pos]) : null,
  };
}

/* The current page and section are marked in the nav by R/build-site.R, which
   knows every page's path when it writes it. (This file used to do it at
   load, which left the nav unmarked on a page whose script failed.) */

/** Keep `--masthead-h` in sync with the masthead's real height, so a sticky
 *  element pinned below it (`top: var(--masthead-h)`) never ends up under it.
 *  Not a constant: under 820px the nav wraps to its own row. */
function trackMastheadHeight() {
  const el = document.querySelector(".masthead");
  if (!el) return;
  const set = () => document.documentElement.style.setProperty("--masthead-h", `${el.offsetHeight}px`);
  new ResizeObserver(set).observe(el);
  set();
}
trackMastheadHeight();

/* ── the feed stamp ───────────────────────────────────────────────────────
   One line in the masthead about the feed itself: when the updater last wrote
   a number, and when it is due back. Wired here rather than page by page
   because every page imports app.js.

   Two clocks, and keeping them apart is the whole job:

     status.updated  the last PASS. Rewritten every five minutes even when
                     nothing was fetched, so it is a heartbeat, not news.
     status.changed  the last time a file the pages read actually changed.
                     This is what "updated 4m ago" means.

   And a third thing the stamp tracks on its own: what THIS page loaded with.
   /live/ is the only page that repaints itself, so once a pass lands that the
   page hasn't absorbed, the stamp offers a reload rather than quietly
   implying the table underneath it moved too. A page that does repaint calls
   `stampSynced()` and the stamp follows the feed silently. */

/** Parse a timestamp written by the updater.
 *  R's `format(%z)` gives ±hhmm. ECMA-262's Date Time String Format specifies
 *  ±hh:mm only, so the short form falls through to each engine's own
 *  implementation-defined parser -- which happens to work everywhere tried,
 *  and is exactly the kind of thing that stops working. Normalise first. */
export const parseStamp = (s) => {
  if (!s) return null;
  const d = new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return isNaN(+d) ? null : d;
};

const POLL_FLOOR = 30e3;      // never ask for status.json oftener than this
const POLL_BLIND = 5 * 60e3;  // ...or than this, with no nextDue to aim at
const GRACE = 5e3;            // the updater's clock is not this browser's

const stamp = {
  el: null,
  status: null,   // the newest status.json this tab has seen
  seen: null,     // the `changed` the numbers ON THIS PAGE came from
  fed: false,     // a page is calling stampSynced(), so stop polling for it
  html: "",       // last markup written, so a tick that changes nothing is free
  timer: 0,
  polled: 0,
};

function stampRender() {
  const { el, status: s } = stamp;
  if (!el) return;
  if (!s) { el.hidden = true; return; }

  const now = Date.now();
  const at = parseStamp(s.changed ?? s.updated);
  const due = parseStamp(s.nextDue);
  const stale = s.status === "stale";
  // Only a real change counts as being behind. Keyed on `changed` and not on
  // `updated`, or every page would sprout a reload link every five minutes.
  const behind = !!(stamp.seen && s.changed && s.changed !== stamp.seen);

  const bits = ['<span class="stamp-dot"></span>'];
  // "stale" is a fact about the FEED, but the age stays the age of the numbers
  // on screen -- that is the half a reader can do anything with. Phrased "1h
  // old" rather than "stale since 1h ago", which reads as when it broke.
  bits.push(`<span class="stamp-at">${
    stale ? `stale · ${at ? `${fmt.span(now - at)} old` : "age unknown"}`
          : `updated ${at ? `${fmt.span(now - at)} ago` : "—"}`}</span>`);
  if (behind) {
    bits.push('<button class="stamp-reload" type="button" ' +
              'title="The updater has written new numbers since this page loaded">' +
              "reload</button>");
  } else if (due && +due > now && !stale) {
    bits.push(`<span class="stamp-next">next ~${fmt.span(+due - now)}</span>`);
  }

  const html = bits.join("");
  el.hidden = false;
  el.dataset.mode = s.mode ?? "";
  el.dataset.state = stale ? "stale" : behind ? "behind" : "ok";
  const since = stale ? parseStamp(s.staleSince) : null;
  el.title = [
    at ? `Data last written ${at.toLocaleString()}` : "",
    since ? `Upstream failing since ${since.toLocaleString()}` : "",
  ].filter(Boolean).join("\n");
  // Rewriting innerHTML every second would blow away focus on the reload
  // button while someone was tabbing to it.
  if (html !== stamp.html) { stamp.html = html; el.innerHTML = html; }
}

async function stampPoll() {
  stamp.polled = Date.now();
  try {
    const s = await loadJSON("/data/status.json", { fresh: true });
    // First look: whatever the feed says now is what this page's own fetches
    // are getting, give or take the milliseconds between two requests.
    if (stamp.seen === null) stamp.seen = s.changed ?? null;
    stamp.status = s;
  } catch {
    // Keep the last good status. An unreachable /data/ is exactly when the
    // age on screen is worth watching, so the clock keeps running.
  }
  stampRender();
}

function stampTick() {
  clearTimeout(stamp.timer);
  if (document.hidden) return;   // resumed by the visibilitychange handler
  stampRender();

  const now = Date.now();
  const due = parseStamp(stamp.status?.nextDue);
  // No nextDue means an updater from before it was written, or a local
  // ONCE=1 pass that is never coming back -- nothing to aim at, so poll slowly
  // rather than every thirty seconds forever.
  const floor = due ? POLL_FLOOR : POLL_BLIND;
  if (!stamp.fed && (!due || now >= +due + GRACE) && now - stamp.polled >= floor) stampPoll();

  // A second's resolution only earns its keep near the changeover.
  const soon = due && +due - now < 90e3;
  stamp.timer = setTimeout(stampTick, soon ? 1000 : 15000);
}

/** Tell the stamp the page has repainted from this status, so it stops
 *  offering a reload. Only /live/ needs this; every other page really is
 *  showing the payload it loaded with.
 *
 *  The first call also hands the stamp over: it stops polling status.json for
 *  itself and lives on what the page gives it. Otherwise the two cadences
 *  interleave and the stamp spends the thirty seconds between its own poll and
 *  the page's next repaint offering a reload for numbers already on the way.
 *  (The one poll at load still happens -- nothing can know yet whether a page
 *  is going to feed it.) */
export function stampSynced(status) {
  if (!status?.updated) return;
  stamp.fed = true;
  stamp.status = status;
  if (status.changed) stamp.seen = status.changed;
  stampRender();
}

function trackFeedStamp() {
  const el = document.getElementById("stamp");
  if (!el) return;
  stamp.el = el;
  el.addEventListener("click", (e) => {
    if (e.target.closest(".stamp-reload")) location.reload();
  });
  // A laptop woken from sleep comes back with a countdown long past due; catch
  // up on the spot rather than at the end of whatever timeout was pending.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(stamp.timer); else stampTick();
  });
  stampPoll().then(stampTick);
}
trackFeedStamp();
