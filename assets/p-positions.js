import { Plot, ownerTag, loadPositions, positionSummary, POSITIONS, posLabel,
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
   Plain HTML/CSS, not Plot: identity (the manager) is a chip, colour-coded and
   linked to their page exactly like every other page's owner chip. The bar
   itself is a second, redundant encoding of the same "avg" the chip's row
   already states in the value column -- since identity has its own channel,
   the bar is free to spend colour on magnitude instead, house style for any
   continuous value. Diverging-aware: D/ST some seasons runs negative, so the
   fill can grow either side of a zero line rather than always from the left. */
function renderBars(id, data) {
  const el = document.getElementById(id);
  const ranked = [...data].sort((a, b) => b.avg - a.avg);
  if (!ranked.length) {
    el.innerHTML = '<p class="loading" style="margin:0">Nobody has started here yet.</p>';
    return;
  }

  const span = d3.extent(ranked.map((d) => d.avg).concat(0));
  const [lo, hi] = span;
  const width = hi - lo || 1;
  const zeroPct = ((0 - lo) / width) * 100;
  const color = viridis(d3.extent(ranked, (d) => d.avg));

  el.innerHTML = `<div class="pos-bars">${ranked.map((d) => {
    const pct = (Math.abs(d.avg) / width) * 100;
    const up = d.avg >= 0;
    const left = up ? zeroPct : zeroPct - pct;
    const title = `${d.abbrev} · ${posLabel(pos)} avg ${fmt.pts(d.avg)} · ${d.games} game${d.games === 1 ? "" : "s"}`;
    return `
      <div class="pos-row" title="${title}">
        ${ownerTag(d.abbrev)}
        <div class="pos-track">
          ${zeroPct > 0.5 && zeroPct < 99.5 ? `<div class="pos-zero" style="left:${zeroPct}%"></div>` : ""}
          <div class="pos-fill ${up ? "up" : "down"}"
               style="left:${left}%; width:${pct}%; background:${color(d.avg)}"></div>
        </div>
        <div class="pos-val">${fmt.pts(d.avg)}</div>
      </div>`;
  }).join("")}</div>`;
}

const draw = () => {
  renderBars("season", thisSeason());
  renderBars("alltime", allTime());
};
draw();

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
  draw();
  heat.redraw();
}, pos);
