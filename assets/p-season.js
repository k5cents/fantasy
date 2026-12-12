import { Plot, ownerColor, loadJSON, responsive, base, fmt, viridis, textOn, segmented, throughWeek, playedScores }
  from "./app.js?v=202612120116";

const d3 = globalThis.d3;

const POLL_MS = 5 * 60 * 1000;

const banner = document.getElementById("banner");

/* Every chart reads from here rather than from a closure over one fetch, so a
   poll can swap the numbers and redraw without rebuilding the page (and
   without stacking up a fresh ResizeObserver every five minutes). */
const S = {
  rows: [], medians: [], weeks: [], owners: [], totals: [],
  weekDomain: [1, 2], played: 0,
};

/* ── data ─────────────────────────────────────────────────────────────────
   scores.json is one row per team per scoring period. Everything else on this
   page -- opponent, points against, the weekly median -- is derived from it
   rather than fetched, so there is one source of truth for a week and no
   chance of two files disagreeing mid-update. */

function enrich(scores) {
  const rows = [];
  const medians = [];

  for (const [week, played] of d3.group(scores, (d) => d.scoringPeriodId)) {
    // A week that is in the payload but not yet played comes back all zeroes;
    // stacking it would add a phantom segment to every bar.
    if (!d3.sum(played, (d) => d.points)) continue;

    const median = d3.median(played, (d) => d.points);
    medians.push({ week, median });

    const byMatchup = d3.group(played, (d) => d.matchupId);
    for (const r of played) {
      const opp = (byMatchup.get(r.matchupId) ?? []).find((p) => p.teamId !== r.teamId);
      rows.push({
        week,
        abbrev: r.abbrev,
        points: r.points,
        against: opp ? opp.points : 0,
        opponent: opp ? opp.abbrev : "—",
        expectedWins: r.expectedWins,
        // The weekly median, not the season's. plot-league.R computed
        // `points > median(points)` with no week grouping in scope, so the
        // bonus-wins PNG has been comparing every game to the season median.
        medianWin: r.points > median ? 1 : 0,
        won: opp && r.points > opp.points ? 1 : 0,
      });
    }
  }

  rows.sort((a, b) => a.week - b.week || a.abbrev.localeCompare(b.abbrev));
  medians.sort((a, b) => a.week - b.week);
  return { rows, medians };
}

const forVal = (d) => d.points;
const againstVal = (d) => d.against;
const xwVal = (d) => d.expectedWins;
const medVal = (d) => d.medianWin;

const rank = (value) => d3.groupSort(S.rows, (v) => -d3.sum(v, value), (d) => d.abbrev);

/* ── shared scales ────────────────────────────────────────────────────────
   Week is an ordered value, so it gets viridis like every other continuous
   quantity on the site. That departs from the ggplots, which used Dark2 +
   Set1 -- twelve unrelated hues for something that only ever counts upward,
   where adjacent weeks were as far apart as distant ones. */

const colorScale = (legend) => ({
  type: "linear",
  scheme: "viridis",
  domain: S.weekDomain,
  range: [0.12, 1],          // matches viridis()'s floor in app.js
  label: "Week",
  ticks: Math.min(S.weekDomain[1] - S.weekDomain[0] + 1, 8),
  tickFormat: "d",
  legend,
});

/* ── stacked bars ─────────────────────────────────────────────────────────
   One builder, four series. They differ only in the accessor, the axis label
   and what a segment says. */

function stacked({ value, label, segText, segPx, total, ticks, filter }) {
  return (width, t) => {
    const rows = filter ? S.rows.filter(filter) : S.rows;
    const order = rank(value);
    const ml = 46, mt = 8, mb = 34;
    const height = 34 * order.length + mt + mb;

    const totals = order.map((abbrev) => ({
      abbrev, total: d3.sum(rows.filter((r) => r.abbrev === abbrev), value),
    }));
    const widest = d3.max(totals, (d) => total(d.total).length) ?? 3;

    // Pixel width of one unit on x, used to decide whether a segment's label
    // fits inside it. This is only exact because the domain is pinned to the
    // data below -- `nice: true` would widen it after the fact and every
    // estimate here would come out too generous, spilling labels across the
    // segment boundaries.
    // 6.1px per mono digit at 11px, plus the dx and a little air
    const mr = Math.ceil(widest * 6.1) + 14;
    const xMax = d3.max(totals, (d) => d.total) || 1;
    const perUnit = (width - ml - mr) / xMax;
    const wc = viridis(S.weekDomain);

    const shared = { x: value, y: "abbrev", z: "week" };

    return Plot.plot({
      ...base(),
      width,
      height,
      marginLeft: ml, marginRight: mr, marginTop: mt, marginBottom: mb,
      x: { label, grid: true, domain: [0, xMax], ...(ticks ? { ticks } : {}) },
      y: { label: null, domain: order, tickSize: 0 },
      color: colorScale(S.played > 1),
      marks: [
        Plot.barX(rows, Plot.stackX({
          ...shared,
          fill: "week",
          // a hairline in the page background separates adjacent weeks that
          // land close together on the ramp
          stroke: t.bg,
          strokeWidth: 0.6,
          title: (d) => `Week ${d.week} — ${d.abbrev} vs ${d.opponent}\n` +
                        `${fmt.pts(d.points)} to ${fmt.pts(d.against)}`,
        })),

        // Labels are suppressed rather than overlapped: a stack of thirteen
        // weeks on a phone has no room for thirteen numbers. The suppression
        // has to happen in the `text` accessor and NOT by filtering the rows
        // -- stackX computes positions from the data it is handed, so dropping
        // a row here would shift every later label off its own segment.
        Plot.text(rows, Plot.stackX({
          ...shared,
          text: (d) => (S.played > 1 && value(d) * perUnit > segPx) ? segText(d) : "",
          // the ramp runs dark to bright, so neither black nor white works
          // across the whole stack
          fill: (d) => textOn(wc(d.week)),
          fontSize: 10,
        })),

        Plot.text(totals, {
          x: "total", y: "abbrev", text: (d) => total(d.total),
          textAnchor: "start", dx: 6, fill: t.muted, fontSize: 11, fontWeight: 600,
        }),

        Plot.ruleX([0], { stroke: t.border }),
      ],
    });
  };
}

/* ── charts ───────────────────────────────────────────────────────────────── */

const pointsChart = (mode) => {
  const value = mode === "against" ? againstVal : forVal;
  return stacked({
    value,
    label: mode === "against" ? "Points against →" : "Points for →",
    segText: (d) => fmt.int(value(d)),
    segPx: 30,   // "132" plus a gutter
    // the decimal matters at 132.3 and is noise at 1,391.5
    total: (n) => (n >= 1000 ? fmt.int(n) : fmt.pts(n)),
  });
};

const winsChart = (mode) => {
  const median = mode === "median";
  const value = median ? medVal : xwVal;
  return stacked({
    value,
    filter: median ? medVal : null,
    label: median ? "Weeks above the median →" : "Expected wins →",
    // Every median segment is one week wide, so a count would say nothing;
    // the week number turns the bar into a record of which weeks they were.
    // strip the leading zero only -- slice(1) would turn a full 1.00
    // expected win into ".00", which reads as none
    segText: median ? (d) => d.week : (d) => value(d).toFixed(2).replace(/^0/, ""),
    segPx: median ? 20 : 34,   // "1.00" is the widest expected-wins label
    total: median ? fmt.int : (n) => n.toFixed(1),
    // evaluated per draw, so it tracks S.played as the season goes on
    ticks: median ? d3.range(0, S.played + 1) : undefined,
  });
};

function scatterChart(width, t) {
  const lo = d3.min(S.totals, (d) => Math.min(d.pf, d.pa));
  const hi = d3.max(S.totals, (d) => Math.max(d.pf, d.pa));
  const pad = (hi - lo || 20) * 0.12;
  const span = [lo - pad, hi + pad];

  const svg = Plot.plot({
    ...base(),
    // Both axes are points over the same domain, so one pixel has to mean the
    // same number of points on each -- otherwise a dot's distance from the
    // parity line reads as bigger in one direction than the other, and the
    // only thing the chart is for is that distance. aspectRatio: 1 makes Plot
    // derive the height, so the plot area comes out square; capping the width
    // keeps it from becoming a very tall square on a wide screen.
    width: Math.min(width, 520),
    marginLeft: 54, marginRight: 20, marginTop: 16, marginBottom: 40,
    x: { label: "Points for →", domain: span, grid: true },
    y: { label: "↑ Points against", domain: span, grid: true },
    aspectRatio: 1,
    marks: [
      Plot.link([{}], { x1: span[0], y1: span[0], x2: span[1], y2: span[1],
                        stroke: t.dim, strokeDasharray: "4,4" }),
      Plot.dot(S.totals, { x: "pf", y: "pa", r: 6,
        fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1.5,
        title: (d) => `${d.abbrev}\n${fmt.pts(d.pf)} for, ${fmt.pts(d.pa)} against\n` +
                      `${d.pf > d.pa ? "+" : ""}${fmt.pts(d.pf - d.pa)} net` }),
      Plot.text(S.totals, { x: "pf", y: "pa", text: "abbrev",
        dy: -13, fontSize: 10, fontWeight: 600, fill: t.fg,
        stroke: t.surface, strokeWidth: 3, paintOrder: "stroke" }),
    ],
  });

  svg.style.margin = "0 auto";   // centre it once the width is capped
  return svg;
}

function weeklyChart(width, t) {
  // Plot facets on one fx and one fy channel, so a 5x2 grid is laid out by
  // hand: map each owner to a cell, hide the (numeric, meaningless) facet
  // axes, and label each panel with a text mark instead.
  const owners = S.owners;
  const cols = width < 480 ? 2 : width < 760 ? 3 : 5;
  const nrows = Math.ceil(owners.length / cols);
  const cell = owners.reduce((m, a, i) => m.set(a, [i % cols, Math.floor(i / cols)]), new Map());
  const fx = (d) => cell.get(d.abbrev)[0];
  const fy = (d) => cell.get(d.abbrev)[1];

  const panels = owners.map((abbrev) => ({ abbrev }));
  const medianLine = owners.flatMap((abbrev) => S.medians.map((m) => ({ ...m, abbrev })));

  return Plot.plot({
    ...base(),
    width,
    height: nrows * 130 + 46,
    marginLeft: 42, marginBottom: 30, marginTop: 10,
    x: { label: null, ticks: S.played <= 6 ? S.weeks : 4, tickFormat: "d", inset: 6 },
    y: { label: "↑ Points", grid: true, nice: true },
    fx: { axis: null }, fy: { axis: null },
    marks: [
      Plot.frame({ stroke: t.border }),
      // The bonus threshold is the league median, which moves every week -- a
      // flat rule at 100 points, as in the original, stopped being the rule
      // when the league adopted the median game in 2022.
      Plot.line(medianLine, { fx, fy, x: "week", y: "median",
        stroke: t.dim, strokeDasharray: "3,3", strokeWidth: 1 }),
      Plot.line(S.rows, { fx, fy, x: "week", y: "points",
        stroke: (d) => ownerColor(d.abbrev), strokeWidth: 2 }),
      Plot.dot(S.rows, { fx, fy, x: "week", y: "points", r: 3.2,
        fill: (d) => ownerColor(d.abbrev), stroke: t.surface, strokeWidth: 1.2,
        title: (d) => `${d.abbrev}, week ${d.week}\n` +
                      `${fmt.pts(d.points)} vs ${d.opponent} (${fmt.pts(d.against)})` }),
      Plot.text(panels, { fx, fy, frameAnchor: "top-left", dx: 7, dy: 9,
        text: "abbrev", fontSize: 10, fontWeight: 700,
        fill: (d) => ownerColor(d.abbrev) }),
    ],
  });
}

/* ── wiring ───────────────────────────────────────────────────────────────── */

function absorb({ status, scores }) {
  const { rows, medians } = enrich(playedScores(scores, status));
  S.rows = rows;
  S.medians = medians;
  S.weeks = medians.map((m) => m.week);
  S.played = S.weeks.length;
  const w0 = S.weeks[0] ?? 1;
  S.weekDomain = S.played > 1
    ? [S.weeks[0], S.weeks.at(-1)]
    // A zero-width domain divides by zero in the sequential scale. Straddling
    // the single week puts it mid-ramp, rather than on the floor where every
    // bar would be the same near-black purple.
    : [w0 - 0.5, w0 + 0.5];
  S.owners = S.rows.length ? rank(forVal) : [];
  S.totals = d3.rollups(S.rows, (v) => ({
    abbrev: v[0].abbrev,
    pf: d3.sum(v, forVal),
    pa: d3.sum(v, againstVal),
  }), (d) => d.abbrev).map(([, o]) => o);

  if (status?.season) {
    document.getElementById("meta").textContent = throughWeek(status, scores);
  }

  if (!scores?.length) {
    banner.innerHTML = '<div class="error" style="margin-bottom:1.5rem">' +
      'No current-season scores yet. The archive is under ' +
      '<a href="/history/">History</a> and <a href="/records/">Records</a>.</div>';
  } else if (!S.rows.length) {
    banner.innerHTML = '<div class="badge" style="margin-bottom:1.5rem">' +
      "Season hasn't kicked off yet.</div>";
  } else if (status?.status === "stale") {
    banner.innerHTML = '<div class="error" style="margin-bottom:1.5rem">' +
      `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
      "Showing the last good numbers.</div>";
  } else {
    banner.innerHTML = "";
  }

  return S.rows.length > 0;
}

async function load() {
  const [status, scores] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
  ]);
  return { status, scores };
}

let charts = null;

function build() {
  let pointsMode = "for";
  let winsMode = "expected";

  const points = responsive("#points", (w, t) => pointsChart(pointsMode)(w, t));
  segmented("#points-toggle", [
    { value: "for", label: "For", help: "Points scored" },
    { value: "against", label: "Against", help: "Points scored on you" },
  ], (v) => { pointsMode = v; points.redraw(); });

  const wins = responsive("#wins", (w, t) => winsChart(winsMode)(w, t));
  segmented("#wins-toggle", [
    { value: "expected", label: "Expected", help: "Weekly rank against the whole league" },
    { value: "median", label: "Above median", help: "Weeks that earned the bonus win" },
  ], (v) => { winsMode = v; wins.redraw(); });

  const scatter = responsive("#scatter", scatterChart);
  const weekly = responsive("#weekly", weeklyChart);

  if (S.played < 2) {
    document.querySelector("#weekly").closest(".card").insertAdjacentHTML("afterbegin",
      '<p class="loading" style="margin:0 0 .5rem">One week played &mdash; these ' +
      'become lines once there is a second.</p>');
  }

  charts = [points, wins, scatter, weekly];
}

if (absorb(await load())) build();

setInterval(async () => {
  try {
    const ok = absorb(await load());
    if (!ok) return;
    if (charts) charts.forEach((c) => c.redraw());
    else build();
  } catch (e) { console.error(e); }
}, POLL_MS);
