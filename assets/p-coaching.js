import { Plot, ownerColor, ownerTag, loadLineups, loadHistory, seasonBaselines, coachingSummary,
         responsive, base, fmt, fail, sortableTable, viridis, textOn } from "./app.js";

const d3 = globalThis.d3;

const [lineups, history] = await Promise.all([loadLineups(), loadHistory()])
  .catch((e) => { fail("#tiles", e); throw e; });

const FIRST = d3.min(lineups, (d) => d.seasonId);
const seasons = [...new Set(lineups.map((d) => d.seasonId))].sort();

const pct = (v, digits = 1) => `${(100 * v).toFixed(digits)}%`;
const signed = (v, digits = 1) =>
  `<span style="color:${v > 0 ? "var(--pos)" : v < 0 ? "var(--neg)" : "inherit"}">` +
  `${v > 0 ? "+" : ""}${v.toFixed(digits)}</span>`;
const tile = (k, v, n) =>
  `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;
const when = (d) => `${d.seasonId} wk ${d.scoringPeriodId}`;

document.getElementById("eyebrow").textContent = `${FIRST}–${seasons.at(-1)} · regular season`;

/* ── league tiles ───────────────────────────────────────────────────────── */

const all = coachingSummary(lineups);
document.getElementById("tiles").innerHTML = [
  tile("League efficiency", pct(all.eff), `of the best possible lineup, ${all.games.toLocaleString()} team-weeks`),
  tile("Left on the bench", fmt.pts(all.left), "points per team, per week"),
  tile("vs ESPN autopilot", signed(all.vsAuto),
    `per week · lineups overrode ESPN ${pct(all.overrode, 0)} of the time and were right on ${pct(all.rightCalls, 0)}`),
  tile("Lineup losses", all.lineupLosses, "games the best lineup would have won"),
  tile("Perfect lineups", all.perfect, `${pct(all.perfect / all.games)} of team-weeks`),
].join("");

/* ── latest week ────────────────────────────────────────────────────────── */

// the newest week in the data, archive or live; most useful in season
const lastSeason = seasons.at(-1);
const lastWeek = d3.max(lineups.filter((d) => d.seasonId === lastSeason), (d) => d.scoringPeriodId);
const week = lineups.filter((d) => d.seasonId === lastSeason && d.scoringPeriodId === lastWeek);
if (week.length && week[0].live) {
  document.getElementById("week-title").textContent = `${lastSeason} week ${lastWeek} report card`;
  document.getElementById("week-section").hidden = false;
  sortableTable("#week", {
    sort: "eff",
    rows: week,
    columns: [
      { key: "abbrev", label: "Manager", asc: true, cell: (d) => ownerTag(d.abbrev) },
      { key: "actual", label: "Scored", num: true, cell: (d) => fmt.pts(d.actual) },
      { key: "optimal", label: "Best", num: true, help: "Best possible lineup from this roster", cell: (d) => fmt.pts(d.optimal) },
      { key: "eff", label: "Eff", num: true, cell: (d) => pct(d.eff, 0) },
      { key: "vsAuto", label: "vs Auto", num: true, value: (d) => d.vsAuto ?? -Infinity,
        help: "Scored minus what ESPN's projected lineup would have scored",
        cell: (d) => (d.vsAuto == null ? "—" : signed(d.vsAuto)) },
      { key: "benchPts", label: "Best benched", num: true, value: (d) => d.benchPts ?? 0,
        cell: (d) => d.benchBest ? `${d.benchBest} <span style="color:var(--muted)">${fmt.pts(d.benchPts)}</span>` : "—" },
      { key: "lineupLoss", label: "", value: (d) => (d.lineupLoss ? 1 : 0),
        cell: (d) => (d.lineupLoss ? '<span class="badge warn" title="Lost, but the best lineup would have won">Lineup loss</span>' : "") },
    ],
  });
}

/* ── all-time ───────────────────────────────────────────────────────────── */

// PF+ over the same seasons, so the scatter compares like with like
const reg = history.filter((d) => d.isRegular);
seasonBaselines(reg);
const pfPlus = d3.rollup(reg.filter((d) => d.seasonId >= FIRST), (v) => d3.mean(v, (d) => d.plus), (d) => d.abbrev);

const managers = [...d3.group(lineups, (d) => d.abbrev)].map(([abbrev, rows]) => ({
  abbrev, ...coachingSummary(rows), pfPlus: pfPlus.get(abbrev),
}));

sortableTable("#alltime", {
  sort: "coachPlus",
  rows: managers,
  columns: [
    { key: "abbrev", label: "Manager", asc: true, cell: (d) => ownerTag(d.abbrev) },
    { key: "seasons", label: "Sea", num: true, cell: (d) => d.seasons },
    { key: "games", label: "GP", num: true, cell: (d) => d.games },
    { key: "coachPlus", label: "Coach+", num: true,
      help: "Efficiency against each season's league average, 100 = average",
      cell: (d) => `<strong>${Math.round(d.coachPlus)}</strong>` },
    { key: "eff", label: "Eff", num: true, help: "Points scored as a share of the best possible lineup",
      cell: (d) => pct(d.eff) },
    { key: "left", label: "Left/g", num: true, asc: true, help: "Points left on the bench per game",
      cell: (d) => fmt.pts(d.left) },
    { key: "vsAuto", label: "vs Auto", num: true,
      help: "Per game, against the lineup ESPN's projections would have started",
      cell: (d) => signed(d.vsAuto, 2) },
    { key: "overrode", label: "Overrode", num: true,
      help: "Share of weeks the lineup differed from the one ESPN's projections would have started",
      cell: (d) => pct(d.overrode, 0) },
    { key: "rightCalls", label: "Right", num: true,
      help: "Of the weeks you overrode ESPN, the share where your lineup scored more",
      cell: (d) => (d.rightCalls == null ? "—" : pct(d.rightCalls, 0)) },
    { key: "lineupLosses", label: "L-Loss", num: true, asc: true,
      help: "Games lost that the best lineup would have won",
      cell: (d) => d.lineupLosses },
    { key: "perfect", label: "Perfect", num: true, help: "Weeks with the best possible lineup started",
      cell: (d) => d.perfect },
  ],
});

/* ── season heatmap ─────────────────────────────────────────────────────── */

const cells = [...d3.group(lineups, (d) => d.abbrev, (d) => d.seasonId)].flatMap(([abbrev, bySeason]) =>
  [...bySeason].map(([seasonId, rows]) => ({ abbrev, seasonId, ...coachingSummary(rows), live: rows[0].live })));
const order = [...managers].sort((a, b) => b.coachPlus - a.coachPlus).map((d) => d.abbrev);
// Coach+ clusters tightly around 100; clamping keeps the ramp on the spread
const heatColor = viridis([92, 108]);

responsive("#heat", (width, t) => {
  const MIN_CELL = 40;
  const drawWidth = Math.max(width, seasons.length * MIN_CELL + 60);
  return Plot.plot({
    ...base(),
    width: drawWidth,
    height: order.length * 30 + 50,
    marginLeft: 52, marginTop: 36, marginBottom: 6,
    padding: 0,
    x: { domain: seasons, axis: "top", label: null, tickSize: 0,
         tickFormat: (y) => (drawWidth < 560 ? `'${String(y).slice(2)}` : String(y)) },
    y: { domain: order, label: null, tickSize: 0 },
    marks: [
      Plot.cell(cells, {
        x: "seasonId", y: "abbrev", inset: 1, rx: 3,
        fill: (d) => heatColor(d.coachPlus),
        stroke: (d) => (d.live ? t.fg : "none"), strokeDasharray: "3,2",
      }),
      Plot.text(cells, {
        x: "seasonId", y: "abbrev", text: (d) => Math.round(d.coachPlus),
        fill: (d) => textOn(heatColor(d.coachPlus)), fontSize: 10, fontWeight: 600, pointerEvents: "none",
      }),
      Plot.tip(cells, Plot.pointer({
        x: "seasonId", y: "abbrev",
        title: (d) => `${d.abbrev} · ${d.seasonId}${d.live ? " (in progress)" : ""}\n` +
          `Coach+ ${Math.round(d.coachPlus)} · ${pct(d.eff)} efficient\n` +
          `${fmt.pts(d.left)} left per game · ${d.lineupLosses} lineup loss${d.lineupLosses === 1 ? "" : "es"}`,
      })),
    ],
  });
});

/* ── scatter: team quality against coaching ─────────────────────────────── */

responsive("#scatter", (width, t) => {
  const xs = managers.map((d) => d.pfPlus), ys = managers.map((d) => d.coachPlus);
  const pad = (lo, hi) => [Math.min(lo, 100) - 2, Math.max(hi, 100) + 2];
  const xd = pad(d3.min(xs), d3.max(xs)), yd = pad(d3.min(ys), d3.max(ys));
  // quadrant captions, tucked into each corner; one mark per corner because
  // Plot's textAnchor and dy are constants, not channels
  const corner = (x, y, text, textAnchor, dy) =>
    Plot.text([{ x, y, text }], { x: "x", y: "y", text: "text", textAnchor, dy,
      dx: textAnchor === "start" ? 6 : -6, fill: t.dim, fontSize: 10, fontStyle: "italic" });
  return Plot.plot({
    ...base(),
    width,
    height: Math.min(width * 0.75, 440),
    marginLeft: 46, marginBottom: 40,
    x: { domain: xd, label: "Team quality: PF+ →", grid: true },
    y: { domain: yd, label: "↑ Coaching: Coach+", grid: true },
    marks: [
      Plot.ruleX([100], { stroke: t.dim, strokeDasharray: "4,4" }),
      Plot.ruleY([100], { stroke: t.dim, strokeDasharray: "4,4" }),
      // on a phone the captions collide; the section title carries the idea
      ...(width < 520 ? [] : [
        corner(xd[1], yd[1], "Good team, good coach", "end", 10),
        corner(xd[0], yd[1], "Coaching them up", "start", 10),
        corner(xd[1], yd[0], "Good team, bad coach", "end", -10),
        corner(xd[0], yd[0], "Nothing to work with", "start", -10),
      ]),
      Plot.dot(managers, { x: "pfPlus", y: "coachPlus", r: 7,
        fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1.5 }),
      Plot.text(managers, { x: "pfPlus", y: "coachPlus", text: "abbrev", dy: -13,
        fontSize: 10, fontWeight: 600, fill: t.fg, stroke: t.surface, strokeWidth: 3, paintOrder: "stroke" }),
      Plot.tip(managers, Plot.pointer({ x: "pfPlus", y: "coachPlus",
        title: (d) => `${d.abbrev}\nPF+ ${Math.round(d.pfPlus)} · Coach+ ${Math.round(d.coachPlus)}\n${d.games} games since ${FIRST}` })),
    ],
  });
});

/* ── records ────────────────────────────────────────────────────────────── */

const detail = (...parts) => parts.map((x) => `<span>${x}</span>`).join(" · ");
const row = (label, v, a, d) => `
  <div class="rec-pair single">
    <div class="rec-k">${label}</div>
    <div class="rec-cell"><div class="rec-v"><span>${v}</span>${ownerTag(a)}</div><div class="rec-d">${d}</div></div>
  </div>`;

const benched = d3.greatest(lineups.filter((d) => d.benchPts != null), (d) => d.benchPts);
const mostLeft = d3.greatest(lineups, (d) => d.left);
const worstEff = d3.least(lineups, (d) => d.eff);
const beatAuto = d3.greatest(lineups.filter((d) => d.vsAuto != null), (d) => d.vsAuto);
const costliest = d3.greatest(lineups.filter((d) => d.lineupLoss), (d) => d.optimal - d.opponentActual);
const seasonRows = cells.filter((d) => !d.live);
const bestSeason = d3.greatest(seasonRows, (d) => d.coachPlus);
const worstSeason = d3.least(seasonRows, (d) => d.coachPlus);
const mostLL = d3.greatest(seasonRows, (d) => d.lineupLosses);

document.getElementById("records").innerHTML = [
  row("Biggest benching", fmt.pts(benched.benchPts), benched.abbrev,
    detail(`${benched.benchBest} on the bench`, when(benched), `${fmt.pts(benched.actual)} scored of ${fmt.pts(benched.optimal)}`)),
  row("Most points left", fmt.pts(mostLeft.left), mostLeft.abbrev,
    detail(when(mostLeft), `${fmt.pts(mostLeft.actual)} of ${fmt.pts(mostLeft.optimal)} possible`)),
  row("Worst week", pct(worstEff.eff, 0), worstEff.abbrev,
    detail(when(worstEff), `${fmt.pts(worstEff.actual)} of ${fmt.pts(worstEff.optimal)}`)),
  row("Costliest lineup loss", `+${fmt.pts(costliest.optimal - costliest.opponentActual)}`, costliest.abbrev,
    detail(`lost to ${costliest.opponent} ${fmt.pts(costliest.actual)}–${fmt.pts(costliest.opponentActual)}`,
      when(costliest), `best lineup had ${fmt.pts(costliest.optimal)}`)),
  row("Best beat of autopilot", `+${fmt.pts(beatAuto.vsAuto)}`, beatAuto.abbrev,
    detail(when(beatAuto), `${fmt.pts(beatAuto.actual)} vs ESPN's ${fmt.pts(beatAuto.autopilot)}`)),
  row("Best coaching season", Math.round(bestSeason.coachPlus), bestSeason.abbrev,
    detail(`${bestSeason.seasonId}`, `${pct(bestSeason.eff)} efficient`, `${fmt.pts(bestSeason.left)} left per game`)),
  row("Worst coaching season", Math.round(worstSeason.coachPlus), worstSeason.abbrev,
    detail(`${worstSeason.seasonId}`, `${pct(worstSeason.eff)} efficient`, `${fmt.pts(worstSeason.left)} left per game`)),
  row("Most lineup losses", mostLL.lineupLosses, mostLL.abbrev,
    detail(`${mostLL.seasonId}`, `in ${mostLL.games} games`)),
].join("");
