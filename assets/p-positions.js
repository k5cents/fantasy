import { Plot, ownerColor, loadPositions, positionSummary, POSITIONS, posLabel,
         responsive, base, fmt, fail, segmented, viridis, textOn } from "./app.js";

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

const thisSeason = () => {
  const rs = rows.filter((d) => d.seasonId === lastSeason);
  return [...d3.group(rs, (d) => d.abbrev)]
    .map(([abbrev, rs]) => ({ abbrev, ...positionSummary(rs, pos) }))
    .filter((d) => d.games > 0);
};

const allTime = () => [...d3.group(rows, (d) => d.abbrev)]
  .map(([abbrev, rs]) => ({ abbrev, ...positionSummary(rs, pos) }))
  .filter((d) => d.games > 0);

/* ── this season / all-time: ranked bars ───────────────────────────────────
   One horizontal bar per manager, ranked by average points at the picked
   position. Split into two text marks rather than a signed dx/textAnchor
   channel -- D/ST can run negative, and Plot's text options aren't
   per-datum for those two. */
function barChart(data, width, t) {
  const ranked = [...data].sort((a, b) => b.avg - a.avg);
  const rowH = 32;
  const gain = ranked.filter((d) => d.avg >= 0);
  const loss = ranked.filter((d) => d.avg < 0);
  // The most extreme bar's own label sits past its far end, but Plot's x
  // scale maps the domain extent flush to the plot's own edge -- no margin
  // is wide enough to fix that, since it isn't margin the label needs, it's
  // domain room. Pad the domain itself so the longest bar never touches
  // either edge.
  const vals = ranked.map((d) => d.avg).concat(0);
  const [lo, hi] = d3.extent(vals);
  const pad = (hi - lo) * 0.14 || 1;
  return Plot.plot({
    ...base(),
    width,
    height: ranked.length * rowH + 16,
    marginLeft: 54, marginRight: 46, marginTop: 4, marginBottom: 4,
    x: { label: null, grid: true, domain: [lo - pad, hi + pad] },
    y: { domain: ranked.map((d) => d.abbrev), label: null, tickSize: 0, padding: 0.3 },
    marks: [
      Plot.barX(ranked, { x: "avg", y: "abbrev", fill: (d) => ownerColor(d.abbrev), rx: 2,
        stroke: t.border, strokeWidth: 1 }),
      Plot.text(gain, { x: "avg", y: "abbrev", text: (d) => fmt.pts(d.avg),
        textAnchor: "start", dx: 6, fill: t.muted, fontSize: 10 }),
      Plot.text(loss, { x: "avg", y: "abbrev", text: (d) => fmt.pts(d.avg),
        textAnchor: "end", dx: -6, fill: t.muted, fontSize: 10 }),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
}

const season = responsive("#season", (width, t) => barChart(thisSeason(), width, t));
const alltime = responsive("#alltime", (width, t) => barChart(allTime(), width, t));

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
  season.redraw();
  alltime.redraw();
  heat.redraw();
}, pos);
