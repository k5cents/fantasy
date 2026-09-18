import { Plot, OWNERS, ownerColor, ownerTag, loadJSON, responsive, base, fmt, fail, sortableTable } from "./app.js";

const d3 = globalThis.d3;

const [seasons, champs] = await Promise.all([
  loadJSON("/archive/seasons.json"),
  loadJSON("/archive/champions.json"),
]).catch((e) => { fail("#tiles", e); throw e; });

const years = [...new Set(seasons.map((d) => d.seasonId))].sort();

/* ── tiles ──────────────────────────────────────────────────────────────── */

const games = d3.sum(seasons, (d) => d.games) / 2;
const titleCounts = d3.rollup(champs, (v) => v.length, (d) => d.champion);
const mostTitles = [...titleCounts].sort((a, b) => b[1] - a[1]);
const bestWeek = d3.max(seasons, (d) => d.best);
const bestWeekTeam = seasons.find((d) => d.best === bestWeek);

const tile = (k, v, n) =>
  `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;

document.getElementById("tiles").innerHTML = [
  tile("Seasons", years.length, `${years[0]}–${years.at(-1)}`),
  tile("Matchups", fmt.int(games), "regular season"),
  tile("Managers", Object.keys(OWNERS).length, "have played at least one season"),
  tile("Most titles", `${mostTitles[0][1]}`, `${mostTitles.filter((t) => t[1] === mostTitles[0][1]).map((t) => t[0]).join(", ")}`),
  tile("Best week", fmt.pts(bestWeek), `${bestWeekTeam.abbrev}, ${bestWeekTeam.seasonId}`),
].join("");

/* ── title belt ─────────────────────────────────────────────────────────── */

const belt = champs.flatMap((c) => [
  { seasonId: c.seasonId, abbrev: c.champion, result: "champion", margin: c.titleMargin },
  { seasonId: c.seasonId, abbrev: c.runnerUp, result: "runner-up", margin: c.titleMargin },
]);

// order owners by first appearance so the axis reads chronologically
const firstSeen = d3.rollup(seasons, (v) => d3.min(v, (d) => d.seasonId), (d) => d.abbrev);
const beltOwners = [...new Set(belt.map((d) => d.abbrev))]
  .sort((a, b) => firstSeen.get(a) - firstSeen.get(b) || a.localeCompare(b));

responsive("#belt", (width, t) => {
  const narrow = width < 560;
  return Plot.plot({
    ...base(),
    width,
    height: 26 * beltOwners.length + 64,
    marginLeft: 52,
    marginTop: 26,
    marginBottom: 32,
    x: {
      domain: years, label: null, type: "point",
      tickFormat: (y) => (narrow ? `'${String(y).slice(2)}` : String(y)),
      axis: "top", grid: true,
    },
    y: { domain: beltOwners, label: null, grid: true },
    marks: [
      Plot.dot(belt.filter((d) => d.result === "runner-up"), {
        x: "seasonId", y: "abbrev", r: narrow ? 5 : 6.5,
        stroke: (d) => ownerColor(d.abbrev), strokeWidth: 1.8, fill: "none",
        title: (d) => `${d.seasonId} — ${d.abbrev} lost the final by ${fmt.pts(d.margin)}`,
      }),
      Plot.dot(belt.filter((d) => d.result === "champion"), {
        x: "seasonId", y: "abbrev", r: narrow ? 6 : 8,
        fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1.5,
        title: (d) => `${d.seasonId} — ${d.abbrev} won by ${fmt.pts(d.margin)}`,
      }),
    ],
  });
});

/* ── cumulative wins race ───────────────────────────────────────────────── */

const byOwner = d3.group(seasons, (d) => d.abbrev);
const race = [];
for (const [abbrev, rows] of byOwner) {
  let cum = 0;
  const sorted = [...rows].sort((a, b) => a.seasonId - b.seasonId);
  // start each owner at zero in the season before their debut so lines rise
  // out of the axis instead of appearing mid-air
  race.push({ abbrev, seasonId: sorted[0].seasonId - 1, wins: 0 });
  for (const r of sorted) {
    cum += r.wins + r.ties / 2;
    race.push({ abbrev, seasonId: r.seasonId, wins: cum });
  }
}
const finals = [...d3.group(race, (d) => d.abbrev)]
  .map(([abbrev, rows]) => rows.at(-1))
  .sort((a, b) => b.wins - a.wins);

/** Push overlapping end-labels apart in data space. Plot has no label-collision
 *  transform, and at 11 seasons several owners finish within a win of each
 *  other, so without this the right margin is unreadable. */
function spread(items, minGap) {
  const out = items.map((d) => ({ ...d, labelY: d.wins }));
  for (let i = 1; i < out.length; i++) {
    const gap = out[i - 1].labelY - out[i].labelY;
    if (gap < minGap) out[i].labelY = out[i - 1].labelY - minGap;
  }
  return out;
}

responsive("#race", (width, t) => {
  const narrow = width < 560;
  return Plot.plot({
    ...base(),
    width,
    height: Math.max(320, Math.min(460, width * 0.48)),
    marginLeft: 44,
    marginRight: narrow ? 16 : 54,
    marginTop: 12,
    x: { label: null, ticks: years, tickFormat: (y) => (narrow ? `'${String(y).slice(2)}` : String(y)), grid: true, nice: true },
    y: { label: "Cumulative wins", labelAnchor: "center", grid: true, nice: true },
    marks: [
      Plot.ruleY([0], { stroke: t.border }),
      Plot.line(race, {
        x: "seasonId", y: "wins", z: "abbrev",
        stroke: (d) => ownerColor(d.abbrev),
        strokeWidth: 2, curve: "monotone-x",
      }),
      narrow ? null : Plot.text(
        spread(finals, (d3.max(race, (d) => d.wins) / Math.max(320, Math.min(460, width * 0.48))) * 13),
        {
          x: "seasonId", y: "labelY", text: "abbrev",
          textAnchor: "start", dx: 7, fontSize: 11, fontWeight: 600,
          fill: (d) => ownerColor(d.abbrev),
          stroke: t.bg, strokeWidth: 3, paintOrder: "stroke",
        }),
      Plot.dot(race, {
        x: "seasonId", y: "wins", z: "abbrev",
        fill: (d) => ownerColor(d.abbrev), r: 2.5, opacity: 0,
        tip: { fill: t.surface, stroke: t.border },
        channels: { Manager: "abbrev", Season: "seasonId", Wins: (d) => fmt.int(d.wins) },
        title: (d) => `${d.abbrev}\n${d.seasonId}: ${d.wins} wins`,
      }),
    ],
  });
});

/* ── season table ───────────────────────────────────────────────────────── */

const pick = document.getElementById("season-pick");
pick.innerHTML = years.slice().reverse().map((y) => `<option value="${y}">${y}</option>`).join("");

/** Rows for one season, with the canonical finish attached so the "#" column
 *  keeps meaning when the table is re-sorted by something else. */
function seasonRows(year) {
  return seasons
    .filter((d) => d.seasonId === +year)
    .sort((a, b) => a.winRank - b.winRank || b.pointsFor - a.pointsFor)
    .map((r, i) => ({ ...r, finish: i + 1, luck: r.wins + r.ties / 2 - r.expectedWins }));
}

const owner = (r) =>
  ownerTag(r.abbrev, r.titlist ? ' <span class="trophy" title="Champion">&#9733;</span>' : "");

const signed = (v) =>
  `<span style="color:${v > 0 ? "var(--pos)" : v < 0 ? "var(--neg)" : "inherit"}">` +
  `${v > 0 ? "+" : ""}${v.toFixed(1)}</span>`;

const columns = [
  { key: "finish", label: "#", num: true, asc: true, cell: (r) => r.finish },
  { key: "abbrev", label: "Manager", asc: true, cell: owner },
  { key: "wins", label: "Record", num: true,
    value: (r) => r.wins + r.ties / 2,
    cell: (r) => fmt.rec(r.wins, r.losses, r.ties) },
  { key: "medianWins", label: "Median", num: true,
    help: "Weeks scoring above the league median",
    cell: (r) => r.medianWins },
  { key: "expectedWins", label: "xW", num: true,
    help: "Expected wins: weekly rank against the whole league",
    cell: (r) => r.expectedWins.toFixed(1) },
  { key: "luck", label: "Luck", num: true,
    help: "Actual wins minus expected wins",
    cell: (r) => signed(r.luck) },
  { key: "pointsFor", label: "PF", num: true, cell: (r) => fmt.pts(r.pointsFor) },
  { key: "pointsAgainst", label: "PA", num: true, cell: (r) => fmt.pts(r.pointsAgainst) },
  { key: "best", label: "Best", num: true, cell: (r) => fmt.pts(r.best) },
  { key: "worst", label: "Worst", num: true, cell: (r) => fmt.pts(r.worst) },
];

// The league adopted the median game in 2022 -- confirmed by the fact that
// ESPN's 2022 playoff seeding only reproduces if median wins are counted.
// k5::gaa_scores reconstructs `medianWin` for every season regardless, so this
// has to gate on the year: testing whether the values are non-zero is always
// true and would imply the league used it in 2015.
const MEDIAN_FROM = 2022;
const forSeason = (rows) =>
  rows[0]?.seasonId >= MEDIAN_FROM ? columns : columns.filter((c) => c.key !== "medianWins");

let table = sortableTable("#season-table", {
  columns: forSeason(seasonRows(years.at(-1))),
  rows: seasonRows(years.at(-1)),
  sort: "finish",
});

pick.addEventListener("change", (e) => {
  const rows = seasonRows(e.target.value);
  const cols = forSeason(rows);
  // the column set changes across the 2022 boundary, so rebuild rather than
  // just swapping rows when it does
  if (cols.length !== table.columnCount) {
    table = sortableTable("#season-table", { columns: cols, rows, sort: "finish" });
    table.columnCount = cols.length;
  } else {
    table.update(rows);
  }
});
table.columnCount = forSeason(seasonRows(years.at(-1))).length;
