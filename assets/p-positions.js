import { Plot, ownerTag, loadPositions, positionSummary, POSITIONS, posLabel,
         responsive, base, fmt, fail, sortableTable, segmented, viridis, textOn } from "./app.js";

const d3 = globalThis.d3;

const rows = await loadPositions().catch((e) => { fail("#season", e); throw e; });

const FIRST = d3.min(rows, (d) => d.seasonId);
const seasons = [...new Set(rows.map((d) => d.seasonId))].sort();
const lastSeason = seasons.at(-1);
const lastSeasonLive = rows.some((d) => d.seasonId === lastSeason && d.live);

document.getElementById("eyebrow").textContent = `${FIRST}–${seasons.at(-1)} · regular season`;
document.getElementById("season-title").textContent =
  `${lastSeason}${lastSeasonLive ? " so far" : ""}`;

let pos = "QB";

/* ── this season ────────────────────────────────────────────────────────── */

const thisSeason = () => {
  const rs = rows.filter((d) => d.seasonId === lastSeason);
  return [...d3.group(rs, (d) => d.abbrev)]
    .map(([abbrev, rs]) => ({ abbrev, ...positionSummary(rs, pos) }))
    .filter((d) => d.games > 0);
};

const seasonTable = sortableTable("#season", {
  sort: "avg",
  rows: thisSeason(),
  columns: [
    { key: "abbrev", label: "Manager", asc: true, cell: (d) => ownerTag(d.abbrev) },
    { key: "games", label: "GP", num: true, cell: (d) => d.games },
    { key: "avg", label: "Avg", num: true, cell: (d) => `<strong>${fmt.pts(d.avg)}</strong>` },
  ],
});

/* ── all-time ───────────────────────────────────────────────────────────── */

const allTime = () => [...d3.group(rows, (d) => d.abbrev)]
  .map(([abbrev, rs]) => ({ abbrev, ...positionSummary(rs, pos) }))
  .filter((d) => d.games > 0);

const alltimeTable = sortableTable("#alltime", {
  sort: "avg",
  rows: allTime(),
  columns: [
    { key: "abbrev", label: "Manager", asc: true, cell: (d) => ownerTag(d.abbrev) },
    { key: "seasons", label: "Sea", num: true, cell: (d) => d.seasons },
    { key: "games", label: "GP", num: true, cell: (d) => d.games },
    { key: "avg", label: "Avg", num: true, help: "Points per game among started players at this position",
      cell: (d) => `<strong>${fmt.pts(d.avg)}</strong>` },
  ],
});

/* ── season by season ───────────────────────────────────────────────────── */

const seasonCells = () => [...d3.group(rows, (d) => d.abbrev, (d) => d.seasonId)].flatMap(
  ([abbrev, bySeason]) => [...bySeason].map(([seasonId, rs]) => ({
    abbrev, seasonId, live: rs.some((d) => d.live), ...positionSummary(rs, pos),
  })).filter((d) => d.games > 0));

const heat = responsive("#heat", (width, t) => {
  const cells = seasonCells();
  const order = [...allTime()].sort((a, b) => b.avg - a.avg).map((d) => d.abbrev);
  const domain = d3.extent(cells, (d) => d.avg);
  const heatColor = viridis(domain);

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
        fill: (d) => heatColor(d.avg),
        stroke: (d) => (d.live ? t.fg : "none"), strokeDasharray: "3,2",
      }),
      Plot.text(cells, {
        x: "seasonId", y: "abbrev", text: (d) => fmt.pts(d.avg),
        fill: (d) => textOn(heatColor(d.avg)), fontSize: 10, fontWeight: 600, pointerEvents: "none",
      }),
      Plot.tip(cells, Plot.pointer({
        x: "seasonId", y: "abbrev",
        title: (d) => `${d.abbrev} · ${d.seasonId}${d.live ? " (in progress)" : ""}\n` +
          `${posLabel(pos)} avg ${fmt.pts(d.avg)} · ${d.games} games`,
      })),
    ],
  });
});

/* ── position picker ────────────────────────────────────────────────────── */

segmented("#pos-picker", POSITIONS.map((p) => ({ value: p, label: posLabel(p) })), (v) => {
  pos = v;
  seasonTable.update(thisSeason());
  alltimeTable.update(allTime());
  heat.redraw();
}, pos);
