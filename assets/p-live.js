/* Live scoreboard.

   The only page with no build-time snapshot: a stale picture of a Sunday
   afternoon is worse than an honest "nothing yet". Everything here comes from
   /data/live.json, which the updater rewrites every 60 seconds while a game
   window is open and hourly the rest of the week. */

import { Plot, ownerColor, loadJSON, responsive, base, fmt } from "./app.js";

const d3 = globalThis.d3;

/* Match the updater's own cadence -- polling faster than it writes just burns
   requests for the same bytes. */
const POLL = { live: 60e3, rest: 5 * 60e3 };

const S = {
  rows: [],       // one per team
  segs: [],       // two per team: banked, then projected-remaining
  matchups: [],   // matchupId order, for the facet domain
  ranked: [],     // teams by projected total, for the median race
  started: false, // has anyone scored yet this week
  allFinal: false,
  week: null,
};

const el = (id) => document.getElementById(id);
const CUT = 5;   // ten teams: the top five clear the median

/* ── shaping ─────────────────────────────────────────────────────────────── */

function absorb(live) {
  if (!Array.isArray(live) || !live.length) return false;

  const rows = live.map((d) => {
    const scored = +d.totalPointsLive || 0;
    // A projection includes the points already banked, so it can't be the
    // smaller of the two -- but clamp anyway, because a negative segment
    // would render as a bar pointing the wrong way rather than as an error.
    const proj = Math.max(+d.totalProjectedPointsLive || 0, scored);
    return {
      abbrev: d.abbrev,
      matchupId: d.matchupId,
      scored,
      proj,
      remaining: proj - scored,
      toPlay: +d.toPlay || 0,
      // once a roster is done ESPN's projection has converged on the score
      final: proj - scored < 0.01,
    };
  });

  // Leader on top within each game. It moves during the afternoon, which is
  // the point of a scoreboard.
  for (const pair of d3.group(rows, (d) => d.matchupId).values()) {
    pair.sort((a, b) => b.scored - a.scored || b.proj - a.proj);
    pair.forEach((r, i) => {
      const opp = pair[1 - i];
      r.slot = i;
      r.opp = opp?.abbrev ?? null;
      r.margin = opp ? r.scored - opp.scored : 0;
      r.projMargin = opp ? r.proj - opp.proj : 0;
    });
  }

  S.rows = rows;
  S.matchups = [...new Set(rows.map((d) => d.matchupId))].sort((a, b) => a - b);
  S.ranked = [...rows].sort((a, b) => b.proj - a.proj);
  S.started = d3.sum(rows, (d) => d.scored) > 0;
  S.allFinal = S.started && rows.every((d) => d.final);

  /* Two segments per team. Both are always emitted, even at zero width:
     dropping one would change what the stack transform computes positions
     from, and a zero-width bar costs nothing. */
  S.segs = rows.flatMap((d) => [
    { ...d, kind: "banked", value: d.scored },
    { ...d, kind: "left", value: d.remaining },
  ]);

  return true;
}

/* ── shared bar grammar ──────────────────────────────────────────────────
   Both charts draw the same thing -- banked points solid, projected remainder
   ghosted -- and differ only in how the rows are arranged. */

const stack = (opts) =>
  Plot.barX(S.segs, Plot.stackX({
    x: "value",
    // Series is banked-vs-left, NOT the owner: fill varies by owner, so
    // leaving z to be inferred from fill would put both of a team's segments
    // in one series and lose the ordering.
    z: "kind",
    order: ["banked", "left"],
    fill: (d) => ownerColor(d.abbrev),
    fillOpacity: (d) => (d.kind === "banked" ? 1 : 0.18),
    stroke: (d) => ownerColor(d.abbrev),
    strokeOpacity: (d) => (d.kind === "left" ? 0.5 : 0),
    rx: 2,
    ...opts,
  }));

/* Right-hand number columns, parked in the margin at a fixed x so they line
   up as a column instead of tracking the end of each bar. */
const cols = (rows, xMax, t, opts) => [
  // what they have
  Plot.text(rows, {
    x: xMax, text: (d) => fmt.pts(d.scored), textAnchor: "end", dx: 38,
    fontSize: 11, fontWeight: 700, fill: t.fg, ...opts,
  }),
  // What they might end up with -- muted, because it is a guess. On a roster
  // that has finished it simply repeats the score, which is the signal that
  // the roster is done; once they have ALL finished the column is nothing but
  // repetition, so it goes away and the bars take the space back.
  ...(S.allFinal ? [] : [Plot.text(rows, {
    x: xMax, text: (d) => fmt.pts(d.proj), textAnchor: "end", dx: 84,
    fontSize: 10, fill: t.muted, ...opts,
  })]),
];

/* Room for the number columns: both, or just the score once the projection
   column has nothing left to say. */
const mright = () => (S.allFinal ? 50 : 92);
const ML = 52;

/* ── matchups ────────────────────────────────────────────────────────────── */

function matchups(width, t) {
  const rowH = width < 480 ? 23 : 27;
  const mt = 8, mb = 30;
  const height = S.matchups.length * (rowH * 2 + 16) + mt + mb;
  const xMax = (d3.max(S.rows, (d) => d.proj) || 1) * 1.02;
  const MR = mright();

  const facet = { y: "slot", fy: "matchupId" };

  return Plot.plot({
    ...base(),
    width, height,
    marginLeft: ML, marginRight: MR, marginTop: mt, marginBottom: mb,
    x: { domain: [0, xMax], grid: true, label: "Points →",
         ticks: width < 480 ? 4 : 8 },
    y: { axis: null, domain: [0, 1], padding: 0.28 },
    fy: { axis: null, domain: S.matchups, padding: 0.22 },
    marks: [
      stack({ ...facet }),
      Plot.text(S.rows, { ...facet, x: 0, text: "abbrev", textAnchor: "end",
        dx: -8, fontSize: 11, fontWeight: 600, fill: t.fg }),
      ...cols(S.rows, xMax, t, facet),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
}

/* ── median race ─────────────────────────────────────────────────────────── */

function median(width, t) {
  const rowH = width < 480 ? 24 : 28;
  const mt = 8, mb = 30;
  const order = S.ranked.map((d) => d.abbrev);
  const height = order.length * rowH + mt + mb;
  const xMax = (d3.max(S.rows, (d) => d.proj) || 1) * 1.02;
  const MR = mright();

  const svg = Plot.plot({
    ...base(),
    width, height,
    marginLeft: ML, marginRight: MR, marginTop: mt, marginBottom: mb,
    x: { domain: [0, xMax], grid: true, label: "Points →",
         ticks: width < 480 ? 4 : 8 },
    y: { domain: order, label: null, tickSize: 0, padding: 0.26 },
    marks: [
      stack({ y: "abbrev" }),
      ...cols(S.ranked, xMax, t, { y: "abbrev" }),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });

  /* The median cut. Plot ignores dx/inset on a rule, and a band scale's
     apply() returns the band's TOP edge -- so a ruleY on the 5th team lands
     on that team's own row rather than in the gap below it. Same fix as the
     playoff cut on Standings: measure the band and draw the divider onto the
     returned SVG. */
  if (order.length > CUT) {
    const band = svg.scale("y");
    const at = band.apply(order[CUT - 1]) + band.bandwidth
             + (band.step - band.bandwidth) / 2;
    const NS = "http://www.w3.org/2000/svg";
    const line = document.createElementNS(NS, "line");
    line.setAttribute("x1", ML); line.setAttribute("x2", width - MR);
    line.setAttribute("y1", at); line.setAttribute("y2", at);
    line.setAttribute("stroke", t.fg);
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("stroke-dasharray", "3,3");
    line.setAttribute("opacity", "0.75");
    svg.append(line);
  }
  return svg;
}

/* ── chrome ──────────────────────────────────────────────────────────────── */

const note = (cls, html) =>
  `<div class="${cls}" style="margin-bottom:1.5rem">${html}</div>`;

function chrome(status) {
  if (status?.season) {
    el("eyebrow").textContent =
      `${status.season} · week ${status.week}` +
      (S.allFinal ? " · final" : S.started ? " · in progress" : " · not started");
  }

  el("banner").innerHTML =
    status?.status === "stale"
      ? note("error", `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
          "These numbers are the last good ones, not live.")
    : status?.mode === "offseason"
      ? note("badge", "Offseason — no games to show.")
      : "";

  const left = d3.sum(S.rows, (d) => d.toPlay);
  const tile = (k, v, n) =>
    `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;

  el("tiles").innerHTML = [
    tile("Points scored", fmt.pts(d3.sum(S.rows, (d) => d.scored)), "league-wide, so far"),
    tile("Yet to play", left, left === 1 ? "starter" : "starters"),
    tile("Rosters finished", `${S.rows.filter((d) => d.final).length}/${S.rows.length}`,
         S.allFinal ? "week complete" : "projections still moving"),
    tile("Closest game", closest(), "projected margin"),
  ].join("");
}

function closest() {
  const best = d3.least(S.rows, (d) => Math.abs(d.projMargin));
  return best ? fmt.pts(Math.abs(best.projMargin)) : "—";
}

/* ── wiring ──────────────────────────────────────────────────────────────── */

async function fetchAll() {
  const [status, live] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
  ]);
  return { status, live };
}

const charts = [];
let wired = false;

function paint({ status, live }) {
  if (!absorb(live)) {
    el("banner").innerHTML = note("error",
      "No live data yet. The season so far is on " +
      '<a href="/standings/">Standings</a> and <a href="/season/">Season</a>.');
    return status;
  }
  chrome(status);
  if (!wired) {
    wired = true;
    charts.push(responsive("#matchups", matchups), responsive("#median", median));
  } else {
    charts.forEach((c) => c?.redraw());
  }
  return status;
}

let status = paint(await fetchAll());

/* Self-pacing: follow the updater into its fast cadence and back out again,
   rather than hammering a 60-second poll all week. */
(async function loop() {
  for (;;) {
    await new Promise((r) =>
      setTimeout(r, status?.mode === "live" ? POLL.live : POLL.rest));
    try { status = paint(await fetchAll()); } catch (e) { console.error(e); }
  }
})();
