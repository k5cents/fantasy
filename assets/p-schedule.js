import { Plot, ownerTag, loadHistory, loadJSON, responsive, base, fmt, fail, sortableTable, viridis, textOn, segmented }
  from "./app.js?v=202612142217";

const d3 = globalThis.d3;

// The league adopted the median game in 2022 (see p-history.js, which gates on
// the same year for the same reason: history.json carries a reconstructed
// `medianWin` for every season, so its presence proves nothing).
const MEDIAN_FROM = 2022;

// Not `history`, as every other page calls it: this one also writes the URL,
// and that name would shadow window.history.
const matchups = await loadHistory()
  .catch((e) => { fail("#swap", e); throw e; });

// Regular season only: a playoff matchup spans two NFL weeks and isn't part
// of anybody's schedule in the sense this page means.
const reg = matchups.filter((d) => d.isRegular);

const champions = await loadJSON("/archive/champions.json").catch(() => []);
const decided = new Set(champions.map((c) => c.seasonId));

// Only the season in progress has weeks nobody has played, and only
// schedule.json knows who plays whom in them. Without it the week grid just
// stops at the last week played.
//
// Opponents are re-paired from the two rows of each matchup rather than read
// off `opponent`: before 2026-09-29 the updater wrote that field as ESPN's
// team label (COMP, AGUS), not the owner's, and a file written by an older
// container can still say so.
const upcoming = await loadJSON("/data/schedule.json", { fresh: true })
  .then((rows) => {
    const pairs = d3.group(rows, (d) => d.seasonId, (d) => d.matchupPeriodId, (d) => d.matchupId);
    return rows.map((d) => ({
      ...d,
      opponent: pairs.get(d.seasonId).get(d.matchupPeriodId).get(d.matchupId)
        .find((o) => o.teamId !== d.teamId)?.abbrev ?? null,
    })).filter((d) => d.opponent);
  })
  .catch(() => []);

/* ── one season ───────────────────────────────────────────────────────────
   Everything below is derived from history's matchup rows -- one per team
   per week, carrying the opponent and both scores -- so the swap, the week
   grid and the who/when split all read the same games. */

const key = (a, w) => `${a}|${w}`;

function model(season) {
  const games = reg.filter((d) => d.seasonId === season);
  const game = new Map(games.map((d) => [key(d.abbrev, d.matchupPeriodId), d]));
  const teams = [...new Set(games.map((d) => d.abbrev))];
  const weeks = [...new Set(games.map((d) => d.matchupPeriodId))].sort(d3.ascending);
  return {
    season, games, game, teams, weeks,
    live: !decided.has(season),
    played: d3.rollup(games, (v) => v.length, (d) => d.abbrev),
    med: d3.rollup(games, (v) => v.filter((d) => d.medianWin).length, (d) => d.abbrev),
    xw: d3.rollup(games, (v) => d3.sum(v, (d) => d.expectedWins), (d) => d.abbrev),
    pf: d3.rollup(games, (v) => d3.sum(v, (d) => d.totalPoints), (d) => d.abbrev),
    ppg: d3.rollup(games, (v) => d3.mean(v, (d) => d.totalPoints), (d) => d.abbrev),
    lgPpg: d3.mean(games, (d) => d.totalPoints),
  };
}

/* `a`'s head-to-head record had it played `b`'s schedule: each week, `a`'s
   real score against the real score of whoever `b` played. The week `b` played
   `a`, `a` plays `b` instead -- it can't play itself, and that is the game `b`
   was scheduled for. On the diagonal this is just the record as played. */
function onSchedule(m, a, b) {
  let w = 0, l = 0, t = 0;
  for (const wk of m.weeks) {
    const g = m.game.get(key(b, wk));
    if (!g) continue;
    const opp = g.opponent === a ? b : g.opponent;
    const mine = m.game.get(key(a, wk));
    const theirs = m.game.get(key(opp, wk));
    if (!mine || !theirs) continue;
    if (mine.totalPoints > theirs.totalPoints) w++;
    else if (mine.totalPoints < theirs.totalPoints) l++;
    else t++;
  }
  return { w, l, t };
}

/* The median game doesn't care who you play, so switching it on adds the same
   wins and losses to every cell in a row. It moves records, never the
   comparison between schedules. */
function withMedian(m, a, r, on) {
  if (!on) return r;
  const med = m.med.get(a) ?? 0;
  return { w: r.w + med, l: r.l + (m.played.get(a) ?? 0) - med, t: r.t };
}

const wins = (r) => r.w + r.t / 2;
const pctOf = (r) => (r.w + r.l + r.t ? wins(r) / (r.w + r.l + r.t) : 0);

function swapGrid(m, on) {
  const cells = [];
  for (const a of m.teams) {
    for (const b of m.teams) {
      const r = withMedian(m, a, onSchedule(m, a, b), on);
      cells.push({ a, b, ...r, pct: pctOf(r) });
    }
  }
  return cells;
}

/* One row per team: the record as played against every record it could have
   had. `mean` is the average over every OTHER team's schedule, which is xW:
   across those n-1 schedules each opponent comes up exactly once a week. So it
   is read from expectedWins, and `luck` here is the Luck on every other page.
   Until 2026-12-14 the average took in the team's own schedule too. That
   counts its real opponent twice a week (once as itself, once by the swap in
   onSchedule), which made luck exactly (n-1)/n of wins minus xW: the same
   measure, 10% smaller, looking like a second definition.
   Median wins go on both sides when they are counted, so they cancel. */
function swapSummary(m, cells, on) {
  const byTeam = d3.group(cells, (d) => d.a);
  return m.teams.map((a) => {
    const all = byTeam.get(a);
    const actual = all.find((c) => c.b === a);
    const top = d3.max(all, (c) => c.pct);
    const bottom = d3.min(all, (c) => c.pct);
    const mean = m.xw.get(a) + (on ? m.med.get(a) ?? 0 : 0);
    return {
      season: m.season, abbrev: a, actual, mean,
      pct: actual.pct,
      pf: m.pf.get(a),
      luck: wins(actual) - mean,
      // 1 = no schedule would have done better; ties share the better rank
      rank: 1 + all.filter((c) => c.pct > actual.pct).length,
      worse: all.filter((c) => c.pct < actual.pct).length,
      n: all.length,
      best: all.filter((c) => c.pct === top),
      worst: all.filter((c) => c.pct === bottom),
    };
  });
}

/* ── who and when ─────────────────────────────────────────────────────────
   Points against, taken apart. `who` is how much the opponents you drew
   average per game, over what the rest of the league averages -- the rest,
   not everybody, because you never play yourself and a strong team's
   opponents are weaker on average for that reason alone. With 13 weeks and
   9 opponents, four get played twice; that draw is what `who` measures.
   `when` is how far above their own average those opponents scored in the
   week they met you. Both in points per game within one season. */
function whoWhen(m) {
  return m.teams.map((a) => {
    const games = m.games.filter((d) => d.abbrev === a);
    const rest = d3.mean(m.teams.filter((b) => b !== a), (b) => m.ppg.get(b));
    const drew = d3.mean(games, (g) => m.ppg.get(g.opponent));
    return {
      abbrev: a, games: games.length, rest, drew,
      pa: d3.mean(games, (g) => g.pointsAgainst),
      who: drew - rest,
      when: d3.mean(games, (g) => g.pointsAgainst - m.ppg.get(g.opponent)),
    };
  });
}

/* ── week grid ────────────────────────────────────────────────────────────
   Who each team plays, every week, with the opponent's strength so far as
   the fill: PF+, points per game as a percentage of the league's, so 100 is
   average. Played weeks carry the result; the rest come from schedule.json. */
function weekGrid(m) {
  const cells = m.games.map((d) => ({
    team: d.abbrev, week: d.matchupPeriodId, opp: d.opponent,
    result: d.outcome[0], played: true,
  }));
  if (m.live) {
    for (const s of upcoming) {
      if (s.seasonId !== m.season || m.game.has(key(s.abbrev, s.matchupPeriodId))) continue;
      cells.push({ team: s.abbrev, week: s.matchupPeriodId, opp: s.opponent, result: null, played: false });
    }
  }
  for (const c of cells) {
    const ppg = m.ppg.get(c.opp);
    c.plus = ppg == null ? null : (100 * ppg) / m.lgPpg;
  }
  return cells;
}

/* ── state ─────────────────────────────────────────────────────────────── */

const seasons = [...new Set([...reg.map((d) => d.seasonId), ...upcoming.map((d) => d.seasonId)])]
  .sort(d3.ascending);
const models = new Map();
const modelOf = (s) => models.get(s) ?? models.set(s, model(s)).get(s);

// A season a couple of weeks old is a grid of near-identical records, so
// until the fourth week is in the page opens on the last finished season.
const defaultSeason = () => {
  const latest = seasons.at(-1);
  const m = modelOf(latest);
  return !m.live || m.weeks.length >= 4 ? latest : seasons.at(-2) ?? latest;
};

const params = new URLSearchParams(location.search);
const S = {
  season: seasons.includes(+params.get("season")) ? +params.get("season") : defaultSeason(),
  // null until the switch is touched: follow the season's own rule till then
  median: params.has("median") ? params.get("median") === "on" : null,
};
const medianOn = () => S.median ?? S.season >= MEDIAN_FROM;

function syncUrl() {
  const p = new URLSearchParams();
  p.set("season", S.season);
  if (S.median !== null) p.set("median", S.median ? "on" : "off");
  history.replaceState(null, "", `${location.pathname}?${p}`);
}

let M, cells, summary, grid, drew;
function derive() {
  M = modelOf(S.season);
  cells = swapGrid(M, medianOn());
  summary = swapSummary(M, cells, medianOn());
  grid = weekGrid(M);
  drew = whoWhen(M);
}
derive();

/* ── shared bits ───────────────────────────────────────────────────────── */

const signed = (v, digits = 1) =>
  `<span style="color:${v > 0.05 ? "var(--pos)" : v < -0.05 ? "var(--neg)" : "inherit"}">` +
  `${v > 0 ? "+" : ""}${v.toFixed(digits)}</span>`;

const rec = (r) => fmt.rec(r.w, r.l, r.t);

// Standings order: record, then points for. Both grids and the table share it.
const order = () => d3.sort(summary, (d) => -d.pct, (d) => -d.pf).map((d) => d.abbrev);

// whose schedules produced a record: named when there are one or two
const whose = (list) => list.length <= 2
  ? list.map((c) => ownerTag(c.b)).join(" ")
  : `<span class="dim">${list.length} schedules</span>`;

const empty = (el, msg) => {
  document.querySelector(el).innerHTML = `<p class="loading">${msg}</p>`;
};

const thin = () => M.live && M.weeks.length && M.weeks.length < 4
  ? `Only ${M.weeks.length} week${M.weeks.length === 1 ? "" : "s"} played; this separates out as the season goes on.`
  : "";

/* ── controls ──────────────────────────────────────────────────────────── */

const pick = document.getElementById("season-pick");
pick.innerHTML = seasons.slice().reverse().map((s) =>
  `<option value="${s}">${s}${modelOf(s).live ? " (in progress)" : ""}</option>`).join("");
pick.value = S.season;

/* segmented() has no setter, and the switch's default follows the season
   until it is touched, so a season change rebuilds it on a fresh element
   (reusing the old one would stack a second click listener on it). */
function medianToggle() {
  const old = document.getElementById("median-toggle");
  const el = old.cloneNode(false);
  old.replaceWith(el);
  segmented(el, [
    { value: "on", label: "With median", help: "Count the weekly median game, as the standings do from 2022" },
    { value: "off", label: "Head to head", help: "Only the game against a scheduled opponent" },
  ], (v) => { S.median = v === "on"; update(); }, medianOn() ? "on" : "off");
}

function notes() {
  const note = document.getElementById("median-note");
  const on = medianOn();
  const msg = on && S.season < MEDIAN_FROM
    ? `The league didn't play a median game until ${MEDIAN_FROM}. These ${S.season} records count one anyway, so they won't match that year's standings.`
    : "";
  note.textContent = msg;
  note.hidden = !msg;

  const weeks = M.weeks.length;
  document.getElementById("meta").textContent = M.live
    ? (weeks ? `${S.season} · through week ${M.weeks.at(-1)}` : `${S.season} · no games played yet`)
    : `${S.season} · final`;

  // the cells and columns explain themselves on hover; only a thin sample is worth saying
  const wn = document.getElementById("weeks-note");
  wn.textContent = thin();
  wn.hidden = !thin();
}

pick.addEventListener("change", () => {
  S.season = +pick.value;
  update();
  medianToggle();
});

/* ── every team, every schedule ────────────────────────────────────────── */

// Clamped like the head-to-head matrix on Records: records cluster near .500
// and the full 0-1 domain would spend most of the ramp on nothing.
const pctColor = viridis([0.15, 0.85]);

const swapChart = responsive("#swap", (width, t) => {
  if (!M.weeks.length) return Object.assign(document.createElement("p"),
    { className: "loading", textContent: "No games played yet." });
  const teams = order();
  // Below this the records stop being readable; scroll rather than shrink.
  const MIN_CELL = 42;
  const drawWidth = Math.max(width, teams.length * MIN_CELL + 60);
  const cell = Math.max(MIN_CELL, Math.min(60, (drawWidth - 60) / teams.length));
  const diag = cells.filter((c) => c.a === c.b);
  const actual = new Map(diag.map((c) => [c.a, c]));
  return Plot.plot({
    ...base(),
    width: Math.min(drawWidth, cell * teams.length + 60),
    height: cell * teams.length * 0.72 + 50,
    marginLeft: 52, marginTop: 44, marginBottom: 6, marginRight: 8,
    padding: 0,
    x: { domain: teams, axis: "top", label: "Whose schedule →", labelAnchor: "left", tickSize: 0 },
    y: { domain: teams, label: null, tickSize: 0 },
    marks: [
      Plot.cell(cells, { x: "b", y: "a", fill: (d) => pctColor(d.pct), inset: 1, rx: 3 }),
      Plot.cell(diag, { x: "b", y: "a", fill: "none", stroke: t.fg, strokeWidth: 2, inset: 1.5, rx: 3 }),
      Plot.text(cells, {
        x: "b", y: "a", text: rec,
        fontSize: cell < 48 ? 9 : 10.5, fontWeight: 600,
        fill: (d) => textOn(pctColor(d.pct)), pointerEvents: "none",
      }),
      Plot.tip(cells, Plot.pointer({
        x: "b", y: "a",
        title: (d) => d.a === d.b
          ? `${d.a}, as played\n${rec(d)}`
          : `${d.a} on ${d.b}'s schedule\n${rec(d)}  (actually ${rec(actual.get(d.a))})`,
      })),
    ],
  });
});

const swapTable = sortableTable("#swap-table", {
  sort: "pct",
  rows: summary,
  columns: [
    { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
    { key: "pct", label: "Record", num: true, help: "As played. Sorted by win percentage",
      cell: (r) => rec(r.actual) },
    { key: "mean", label: "Avg", num: true,
      help: "Average wins over every other team's schedule: expected wins, plus median wins when they count",
      cell: (r) => r.mean.toFixed(1) },
    { key: "luck", label: "Luck", num: true,
      help: "Actual wins minus expected wins",
      cell: (r) => signed(r.luck) },
    { key: "rank", label: "Rank", num: true, asc: true,
      help: "Where the real schedule ranks for this team; 1st = no schedule would have done better",
      cell: (r) => `${fmt.ord(r.rank)} <span class="dim">of ${r.n}</span>` },
    { key: "bestPct", label: "Best", num: true, value: (r) => r.best[0].pct,
      help: "The best record any schedule gives, and whose schedule",
      cell: (r) => `${rec(r.best[0])} ${whose(r.best)}` },
    { key: "worstPct", label: "Worst", num: true, value: (r) => r.worst[0].pct,
      help: "The worst record any schedule gives, and whose schedule",
      cell: (r) => `${rec(r.worst[0])} ${whose(r.worst)}` },
  ],
});

/* ── week by week ──────────────────────────────────────────────────────── */

// PF+ across a season mostly lands 85-115; fixed rather than fitted, so a
// colour means the same strength from one season to the next.
const plusColor = viridis([85, 115]);

const weekChart = responsive("#weeks", (width, t) => {
  const teams = order().length ? order() : [...new Set(grid.map((c) => c.team))].sort();
  if (!grid.length) return Object.assign(document.createElement("p"),
    { className: "loading", textContent: "No schedule yet." });

  const weeks = [...new Set(grid.map((c) => c.week))].sort(d3.ascending);
  const left = grid.some((c) => !c.played);

  // averages over the played and unplayed halves, as two extra columns set
  // off by an empty one
  const avg = (rows) => rows.length && rows.every((c) => c.plus != null)
    ? d3.mean(rows, (c) => c.plus) : null;
  const summaries = teams.flatMap((team) => {
    const mine = grid.filter((c) => c.team === team);
    const out = [{ team, col: "Played", plus: avg(mine.filter((c) => c.played)), n: mine.filter((c) => c.played).length }];
    if (left) out.push({ team, col: "To play", plus: avg(mine.filter((c) => !c.played)), n: mine.filter((c) => !c.played).length });
    return out;
  });
  const cols = [...weeks, " ", "Played", ...(left ? ["To play"] : [])];

  const MIN_CELL = 36;
  const drawWidth = Math.max(width, cols.length * MIN_CELL + 60);
  const cw = Math.max(MIN_CELL, Math.min(64, (drawWidth - 60) / cols.length));
  const rh = 34;
  const fill = (v) => (v == null ? t.border : plusColor(v));
  const ink = (v) => (v == null ? t.muted : textOn(plusColor(v)));

  return Plot.plot({
    ...base(),
    width: Math.min(drawWidth, cw * cols.length + 60),
    height: rh * teams.length + 50,
    marginLeft: 52, marginTop: 44, marginBottom: 6, marginRight: 8,
    padding: 0,
    x: { domain: cols, axis: "top", label: "Week →", labelAnchor: "left", tickSize: 0 },
    y: { domain: teams, label: null, tickSize: 0 },
    marks: [
      Plot.cell(grid, { x: "week", y: "team", fill: (d) => fill(d.plus), inset: 1, rx: 3 }),
      // unplayed weeks get a dashed edge: the colour is a forecast of sorts
      Plot.cell(grid.filter((d) => !d.played), { x: "week", y: "team", fill: "none",
        stroke: t.fg, strokeOpacity: 0.35, strokeDasharray: "2,2", inset: 2, rx: 3 }),
      // `dy` is a constant option in Plot, not a channel -- a function there
      // silently mis-places every label -- so played and unplayed are two marks
      Plot.text(grid.filter((d) => d.played), { x: "week", y: "team", text: "opp",
        dy: -5, fontSize: 9.5, fontWeight: 600, fill: (d) => ink(d.plus), pointerEvents: "none" }),
      Plot.text(grid.filter((d) => d.played), { x: "week", y: "team", text: "result",
        dy: 7, fontSize: 8.5, fontWeight: 700, fill: (d) => ink(d.plus), pointerEvents: "none" }),
      Plot.text(grid.filter((d) => !d.played), { x: "week", y: "team", text: "opp",
        fontSize: 9.5, fontWeight: 600, fill: (d) => ink(d.plus), pointerEvents: "none" }),
      Plot.cell(summaries, { x: "col", y: "team", fill: (d) => fill(d.plus), inset: 1, rx: 3 }),
      Plot.text(summaries, { x: "col", y: "team", text: (d) => (d.plus == null ? "—" : Math.round(d.plus)),
        fontSize: 10.5, fontWeight: 700, fill: (d) => ink(d.plus), pointerEvents: "none" }),
      Plot.tip(grid, Plot.pointer({
        x: "week", y: "team",
        title: (d) => `${d.team}, week ${d.week}: ${d.played ? `${d.result === "W" ? "beat" : d.result === "L" ? "lost to" : "tied"} ` : "vs "}${d.opp}\n` +
          (d.plus == null ? `${d.opp} hasn't played yet` : `${d.opp}: ${Math.round(d.plus)} PF+${M.live ? " so far" : ""}`),
      })),
      Plot.tip(summaries, Plot.pointer({
        x: "col", y: "team",
        title: (d) => `${d.team}, ${d.col.toLowerCase()}: ${d.n} game${d.n === 1 ? "" : "s"}\n` +
          (d.plus == null ? "nothing to average yet" : `opponents average ${Math.round(d.plus)} PF+`),
      })),
    ],
  });
});

/* ── who and when ──────────────────────────────────────────────────────── */

/* One row per team, the two parts stacked from zero on one shared scale.
   A scatter of who against when looked like the obvious chart and wasn't:
   `who` spans about ±1-3 points a game in every season since 2015 and `when`
   ±5-17, so on equal axes every team sat on one vertical line, and on unequal
   ones the draw looked as big as the timing. Stacked, that difference is the
   first thing you see -- and it is the finding. The tick is the sum: points
   against per game over what the rest of the league averages. */
const drewChart = responsive("#drew", (width, t) => {
  if (!M.weeks.length) return Object.assign(document.createElement("p"),
    { className: "loading", textContent: "No games played yet." });
  const total = (d) => d.who + d.when;
  const teams = d3.sort(drew, (d) => -total(d)).map((d) => d.abbrev);
  const parts = drew.flatMap((d) => [
    { ...d, part: "Who you drew", v: d.who },
    { ...d, part: "When you drew them", v: d.when },
  ]);
  const wrap = document.createElement("div");
  if (thin()) wrap.append(Object.assign(document.createElement("p"),
    { className: "loading", textContent: thin(), style: "margin:0 0 .5rem;padding:0" }));
  wrap.append(Plot.plot({
    ...base(),
    width,
    height: teams.length * 28 + 70,
    marginLeft: 52, marginRight: 16,
    x: { label: "← Easier       points against per game, vs the rest of the league       Harder →",
         labelAnchor: "center", grid: true, nice: true },
    y: { domain: teams, label: null, tickSize: 0 },
    color: { domain: ["Who you drew", "When you drew them"], range: [t.accent, t.muted], legend: true },
    marks: [
      Plot.barX(parts, Plot.stackX({ y: "abbrev", x: "v", fill: "part", insetTop: 5, insetBottom: 5 })),
      Plot.ruleX([0], { stroke: t.dim }),
      Plot.tickX(drew, { y: "abbrev", x: total, stroke: t.fg, strokeWidth: 2, insetTop: 2, insetBottom: 2 }),
      Plot.tip(drew, Plot.pointerY({
        y: "abbrev", x: total,
        title: (d) => `${d.abbrev}, ${d.games} game${d.games === 1 ? "" : "s"}\n` +
          `Opponents drawn average ${fmt.pts(d.drew)} a game; the rest of the league ${fmt.pts(d.rest)}\n` +
          `Against ${d.abbrev} they scored ${fmt.pts(d.pa)}, ${d.when >= 0 ? "+" : ""}${fmt.pts(d.when)} on their own average`,
      })),
    ],
  }));
  return wrap;
});

/* ── every season ──────────────────────────────────────────────────────────
   Completed seasons only, like the season records on Records: a season two
   weeks old would own both ends of the table. Recomputed when the median
   switch moves, since the records it shows follow it once it is touched. */

let alltimeMode = "seasons";
// Until the switch is touched each season counts the median game only if the
// league played one, so the table opens on records that match the standings.
const allRows = () => seasons.filter((s) => decided.has(s)).flatMap((s) => {
  const m = modelOf(s);
  const on = S.median ?? s >= MEDIAN_FROM;
  return swapSummary(m, swapGrid(m, on), on);
});

const managerRows = (rows) => [...d3.group(rows, (d) => d.abbrev)].map(([abbrev, v]) => ({
  abbrev,
  seasons: v.length,
  luck: d3.sum(v, (d) => d.luck),
  per: d3.mean(v, (d) => d.luck),
  best: v.filter((d) => d.rank === 1).length,
  worst: v.filter((d) => d.worse === 0).length,
}));

const seasonCols = [
  { key: "season", label: "Season", num: true, cell: (r) => r.season },
  { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
  { key: "pct", label: "Record", num: true, cell: (r) => rec(r.actual) },
  { key: "mean", label: "Avg", num: true, help: "Average wins over every other team's schedule that season",
    cell: (r) => r.mean.toFixed(1) },
  { key: "luck", label: "Luck", num: true, help: "Actual wins minus expected wins",
    cell: (r) => signed(r.luck) },
  { key: "rank", label: "Rank", num: true, asc: true,
    help: "Where the real schedule ranked; 1st = no schedule would have done better",
    cell: (r) => `${fmt.ord(r.rank)} <span class="dim">of ${r.n}</span>` },
  { key: "bestPct", label: "Best", num: true, value: (r) => r.best[0].pct,
    cell: (r) => `${rec(r.best[0])} ${whose(r.best)}` },
  { key: "worstPct", label: "Worst", num: true, value: (r) => r.worst[0].pct,
    cell: (r) => `${rec(r.worst[0])} ${whose(r.worst)}` },
];

const managerCols = [
  { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
  { key: "seasons", label: "Sea", num: true, cell: (r) => r.seasons },
  { key: "luck", label: "Luck", num: true, help: "Actual wins minus expected wins, summed over every completed season",
    cell: (r) => signed(r.luck) },
  { key: "per", label: "Per season", num: true, cell: (r) => signed(r.per, 2) },
  { key: "best", label: "Best draw", num: true,
    help: "Seasons where no schedule would have done better", cell: (r) => r.best },
  { key: "worst", label: "Worst draw", num: true,
    help: "Seasons where no schedule would have done worse", cell: (r) => r.worst },
];

// The two views have different columns, so switching rebuilds the table; the
// median switch only changes the rows, and keeps whatever sort is showing.
let alltime;
const alltimeData = () => (alltimeMode === "seasons" ? allRows() : managerRows(allRows()));
function drawAlltime() {
  alltime = sortableTable("#alltime", {
    columns: alltimeMode === "seasons" ? seasonCols : managerCols,
    rows: alltimeData(), sort: "luck",
  });
}

segmented("#alltime-toggle", [
  { value: "seasons", label: "Seasons" },
  { value: "managers", label: "Managers" },
], (v) => { alltimeMode = v; drawAlltime(); });

/* ── wiring ───────────────────────────────────────────────────────────── */

function update() {
  derive();
  notes();
  syncUrl();
  swapChart?.redraw();
  swapTable.update(summary);
  weekChart?.redraw();
  drewChart?.redraw();
  alltime.update(alltimeData());
}

medianToggle();
notes();
drawAlltime();
