/* Live scoreboard.

   The only page with no build-time snapshot: a stale picture of a Sunday
   afternoon is worse than an honest "nothing yet". Everything here comes from
   /data/live.json, which the updater rewrites every 60 seconds while a game
   window is open and hourly the rest of the week. */

import { Plot, ownerColor, ownerTag, loadJSON, responsive, base, fmt,
         sortableTable, seasonRecords, playedScores, weeksThrough,
         stampSynced } from "./app.js";

const d3 = globalThis.d3;

/* Match the updater's own cadence -- polling faster than it writes just burns
   requests for the same bytes. */
const POLL = { live: 60e3, rest: 5 * 60e3 };

const S = {
  rows: [],       // one per team
  segs: [],       // two per team: banked, then projected-remaining
  matchups: [],   // matchupId order, for the facet domain
  ranked: [],     // teams by projected total, for the median race
  sim: null,      // simulated finishes; null once there is nothing left to draw
  started: false, // has anyone scored yet this week
  allFinal: false,
  week: null,
};

const el = (id) => document.getElementById(id);

/* How many teams clear the median. With an even league the line falls between
   the two middle scores, so exactly half of them do; with an odd one the
   middle team is ON the line and takes the loss. Same rule as
   `seasonRecords()`, which settles the completed weeks. */
const cutOf = (n) => Math.floor(n / 2);

/* ── shaping ─────────────────────────────────────────────────────────────── */

function absorb(live) {
  if (!Array.isArray(live) || !live.length) return false;

  const rows = live.map((d, i) => {
    const scored = +d.totalPointsLive || 0;
    // A projection includes the points already banked, so it can't be the
    // smaller of the two -- but clamp anyway, because a negative segment
    // would render as a bar pointing the wrong way rather than as an error.
    const proj = Math.max(+d.totalProjectedPointsLive || 0, scored);
    return {
      i,                        // position in S.rows, which the simulation indexes by
      abbrev: d.abbrev,
      matchupId: d.matchupId,
      scored,
      proj,
      remaining: proj - scored,
      toPlay: +d.toPlay || 0,
      // ESPN's own, the number FantasyCast shows. Null on a payload written by
      // an updater from before it was fetched, so nothing may assume it.
      winProb: d.winProb == null ? null : +d.winProb,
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

  S.sim = S.allFinal ? null : simulate();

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

/* Where the median line falls among one set of finishes: between the two
   middle scores of an even league, ON the middle team of an odd one -- the
   score a roster has to beat, by the same rule as `cutOf()`. */
function lineOf(scores) {
  const n = scores.length, cut = cutOf(n);
  const s = Float64Array.from(scores).sort();
  return n % 2 ? s[n - cut - 1] : (s[n - cut] + s[n - cut - 1]) / 2;
}

/* One row per team: the points banked as a solid bar, exactly as on Matchups,
   and then -- where Matchups ghosts in the projected remainder -- the spread of
   simulated finishes that projection stands for. Each hump is that roster's
   SIMS finishes, split by how the median game came out in the same draw: the
   filled part cleared it, the faint part did not, so the filled share of a
   hump IS the Med% printed beside it.

   The cut cannot be drawn as one line, because it is not one number: it is
   the middle of ten finishes that are all still moving. The shaded band is
   where it landed in 80% of the draws and the dashed line its median. A
   finished roster has no hump, only a bar that ends left or right of a band
   that is still deciding.

   Humps are scaled to their own peak, not to a common one: a roster with one
   kicker left is a spike fifty times the height of a roster that hasn't
   started, and a shared scale flattens everyone else into the axis. So the
   split within a row is exact and heights across rows mean nothing. */
function median(width, t) {
  const narrow = width < 480;
  const rowH = narrow ? 32 : 40;
  const mt = 10, mb = 30;
  const order = S.ranked.map((d) => d.abbrev);
  const height = order.length * rowH + mt + mb;
  const sim = S.sim;
  const xMax = Math.max(sim?.xMax ?? 0, d3.max(S.rows, (d) => d.proj) || 1) * 1.02;
  // score, projection, Med% -- the projection gives way first on a phone,
  // being the one the hump already shows
  const MR = S.allFinal ? 50 : narrow ? 92 : 134;
  const BAR = 0.46;             // the banked bar's share of a row
  const row = { fy: "abbrev" };
  const num = { ...row, x: xMax, y: BAR / 2, textAnchor: "end" };
  const line = sim ? sim.line : Array(3).fill(lineOf(S.rows.map((d) => d.scored)));

  return Plot.plot({
    ...base(),
    width, height,
    marginLeft: ML, marginRight: MR, marginTop: mt, marginBottom: mb,
    x: { domain: [0, xMax], grid: true, label: "Points →",
         ticks: narrow ? 4 : 8 },
    y: { axis: null, domain: [0, 1.12] },
    // No padding: the cut band has to run unbroken through every row.
    fy: { axis: null, domain: order, padding: 0 },
    marks: [
      Plot.rect([line], { x1: "0", x2: "2", fill: t.fg, fillOpacity: 0.08 }),
      Plot.ruleX([line[1]], { stroke: t.fg, strokeWidth: 1.5,
        strokeDasharray: "3,3", strokeOpacity: 0.75 }),
      ...(sim ? [
        Plot.areaY(sim.hist, {
          ...row, x: "x", y: "h", z: "kind", order: ["hit", "miss"], curve: "basis",
          fill: (d) => ownerColor(d.abbrev),
          fillOpacity: (d) => (d.kind === "hit" ? 0.62 : 0.18),
        }),
        Plot.lineY(sim.hist.filter((d) => d.kind === "hit"), {
          ...row, x: "x", y: "total", curve: "basis",
          stroke: (d) => ownerColor(d.abbrev), strokeOpacity: 0.6,
        }),
      ] : []),
      Plot.rect(S.rows, { ...row, x1: 0, x2: "scored", y1: 0, y2: BAR,
        fill: (d) => ownerColor(d.abbrev), rx: 2 }),
      Plot.text(S.rows, { ...row, x: 0, y: BAR / 2, text: "abbrev", textAnchor: "end",
        dx: -8, fontSize: 11, fontWeight: 600, fill: t.fg }),
      Plot.text(S.rows, { ...num, text: (d) => fmt.pts(d.scored), dx: 38,
        fontSize: 11, fontWeight: 700, fill: t.fg }),
      ...(S.allFinal ? [] : [
        ...(narrow ? [] : [Plot.text(S.rows, { ...num, text: (d) => fmt.pts(d.proj),
          dx: 84, fontSize: 10, fill: t.muted })]),
        Plot.text(S.rows, { ...num, text: (d) => fmt.pct(sim.pMed[d.i]),
          dx: narrow ? 80 : 122, fontSize: 10, fontWeight: 600, fill: t.fg }),
      ]),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
}

/* ── if the projections hold ─────────────────────────────────────────────

   The standings this week would produce, settled two ways.

   Face value needs no model at all: a roster's projection either beats its
   opponent's or it doesn't, and it either lands in the top half of the league
   or it doesn't. Add those two wins to the weeks already in the books and sort.
   (The median column it produces agrees with ESPN's own `bonusWin` flag on the
   same payload -- but it is computed here rather than read, so the table can
   never disagree with the bars above it.)

   By probability is settled from two different places, because ESPN only
   supplies half of it. The matchup half is ESPN's own: `winProb` is the number
   FantasyCast puts on the scoreboard, fetched by the updater and reported
   here as given. The median half has no upstream equivalent -- ESPN has no
   concept of a probability for a game it doesn't know the league plays -- so
   it is simulated: SIMS finishes, each roster's remaining points drawn from a
   gamma with its projected remainder as the mean -- gamma rather than normal
   because points can't go negative and the upside tail is the longer one --
   SPREAD as the relative spread per starter still to come, which works out to a
   shape of toPlay/SPREAD² whatever the projection itself happens to be.

   SPREAD is a guess, not a calibration: /data/ has a history of final scores
   but none of the projections they were measured against, so there is nothing
   here to fit it to. 0.7 per starter puts a full ten-starter roster near 25
   points of spread on a 110 projection, about what a season of scores shows --
   enough to be worth a column, not enough to bet on.

   The same simulation also produces a matchup probability, which is NOT shown
   while ESPN supplies one: it is the fallback for a live.json written by an
   updater from before `winProb` was fetched, and it doubles as the only check
   on SPREAD there is. Against ESPN's numbers on one mid-Sunday payload all ten
   rosters landed within 5 points, mean 1.6 -- which is the real argument for
   the median column, since it is drawn from the same simulation.

   Two further honest caveats. `toPlay` counts starters whose game has yet to
   KICK OFF, so from Sunday afternoon a roster with players mid-game reads zero
   with points still to come; those fall back to a single chunk, the widest
   this model gets, which errs toward uncertainty rather than away from it --
   and by then the remainder is small enough that the absolute spread is too.
   And rosters are drawn independently, though two managers starting the same
   game's receivers really do move together; correcting that needs per-player
   projections the updater doesn't publish. */

const SIMS = 20000;
const SPREAD = 0.7;
const SEED = 0x6aa5;   // fixed, so identical data never reshuffles the numbers

/* Finishes are counted into BIN-point buckets as they are drawn, split by
   whether that draw cleared the median, rather than kept: the chart wants a
   shape, and 200,000 floats a minute is a lot to hold for one. */
const BIN = 2, BINS = 200;

function simulate() {
  const n = S.rows.length, cut = cutOf(n);
  const index = new Map(S.rows.map((d, i) => [d.abbrev, i]));
  const opp = S.rows.map((d) => index.get(d.opp) ?? -1);

  const lcg = d3.randomLcg(SEED);
  const draw = S.rows.map((d) => {
    if (d.remaining < 0.01) return null;          // finished: no spread to give
    const chunks = Math.max(d.toPlay, 1);
    return d3.randomGamma.source(lcg)(chunks / SPREAD ** 2,
                                      SPREAD ** 2 * d.remaining / chunks);
  });

  const pWin = new Float64Array(n), pMed = new Float64Array(n);
  const hit = S.rows.map(() => new Uint32Array(BINS));
  const miss = S.rows.map(() => new Uint32Array(BINS));
  const lines = new Float64Array(SIMS);
  const fin = new Float64Array(n);

  for (let s = 0; s < SIMS; s++) {
    for (let i = 0; i < n; i++) fin[i] = S.rows[i].scored + (draw[i] ? draw[i]() : 0);
    lines[s] = lineOf(fin);
    for (let i = 0; i < n; i++) {
      let above = 0;
      for (let j = 0; j < n; j++) if (fin[j] > fin[i]) above++;
      const bin = Math.min(BINS - 1, Math.floor(fin[i] / BIN));
      if (above < cut) { pMed[i]++; hit[i][bin]++; } else miss[i][bin]++;
      if (opp[i] >= 0 && fin[i] > fin[opp[i]]) pWin[i]++;
    }
  }
  for (let i = 0; i < n; i++) { pWin[i] /= SIMS; pMed[i] /= SIMS; }

  /* Long form for the chart, one hit and one miss row per bucket. The far
     tail is dropped at the 99.5th percentile so one roster's best-case Monday
     night doesn't set the axis for everybody. */
  const hist = [];
  let xMax = 0;
  S.rows.forEach((d, i) => {
    if (!draw[i]) return;
    const total = hit[i].map((h, b) => h + miss[i][b]);
    const peak = d3.max(total);
    let seen = 0, last = 0;
    while (seen < SIMS * 0.995) seen += total[last++];
    const first = Math.floor(d.scored / BIN);
    // pinned to the end of the banked bar, where the hump has to start from
    for (const kind of ["hit", "miss"]) hist.push({ abbrev: d.abbrev, kind, x: d.scored, h: 0, total: 0 });
    for (let b = first; b < last; b++) {
      const x = Math.max((b + 0.5) * BIN, d.scored);
      hist.push({ abbrev: d.abbrev, kind: "hit", x, h: hit[i][b] / peak, total: total[b] / peak });
      hist.push({ abbrev: d.abbrev, kind: "miss", x, h: miss[i][b] / peak, total: total[b] / peak });
    }
    xMax = Math.max(xMax, last * BIN);
  });

  lines.sort();
  const line = [0.1, 0.5, 0.9].map((q) => d3.quantileSorted(lines, q));

  return { pWin, pMed, opp, hist, line, xMax };
}

/* This week's two games per team, both ways. */
function outcomes(cut) {
  const rank = new Map(S.ranked.map((d, i) => [d.abbrev, i]));

  // face value: 1 win, 0 tie, -1 loss; null where there is no opponent at all
  const det = S.rows.map((d) => ({
    h2h: d.opp == null ? null : Math.sign(d.projMargin),
    med: rank.get(d.abbrev) < cut ? 1 : -1,
  }));

  // nothing left to draw once the week has already happened
  const pWin = S.sim ? S.sim.pWin : det.map((o) => (o.h2h > 0 ? 1 : 0));
  const pMed = S.sim ? S.sim.pMed : det.map((o) => (o.med > 0 ? 1 : 0));

  /* ESPN's number wins wherever it exists, including on a settled week: the
     column says FantasyCast, so it reports FantasyCast rather than quietly
     substituting a second opinion. `ours` flags the rows where there was no
     FantasyCast number to report. */
  return S.rows.map((d, i) => {
    const sim = d.opp == null ? null : pWin[i];
    return {
      ...det[i],
      pWin: d.winProb ?? sim,
      ours: d.winProb == null,
      pMed: pMed[i],
    };
  });
}

/* Completed weeks plus this one, in the order the table opens in. */
function project(scores, status) {
  const cut = cutOf(S.rows.length);
  const done = seasonRecords(playedScores(scores, status));
  const out = outcomes(cut);

  const rows = S.rows.map((d, i) => {
    const b = done.get(d.abbrev) ?? { w: 0, l: 0, t: 0, pf: 0 };
    const o = out[i];
    const games = (o.h2h === null ? 0 : 1) + 1;   // matchup and median, or median alone
    const w = (o.h2h > 0 ? 1 : 0) + (o.med > 0 ? 1 : 0);
    const t = o.h2h === 0 ? 1 : 0;
    return {
      ...d, ...o,
      wins: b.w + w,
      losses: b.l + (games - w - t),
      ties: b.t + t,
      pf: b.pf + d.proj,
      /* Probable wins: the wins already banked, plus this week weighed by how
         likely each of its two games is rather than rounded to 0 or 1.
         Deliberately not "xW", which every other page uses for expected wins
         -- weekly rank against the whole league, a different number answering
         a different question. */
      pw: b.w + (o.pWin ?? 0) + o.pMed,
    };
  });

  rows.sort((a, b) => b.wins - a.wins || b.pf - a.pf);
  rows.forEach((r, i) => { r.seed = i + 1; });
  return rows;
}

const mark = (v) =>
  v == null ? "—"
  : v > 0 ? '<span style="color:var(--pos)">✓</span>'
  : v < 0 ? '<span style="color:var(--neg)">✗</span>'
  : '<span style="color:var(--dim)">=</span>';

let projTable = null;

function projected(scores, status) {
  if (!scores) {
    el("proj-note").textContent =
      "Season scores are unavailable, so this week can't be added onto a record.";
    el("projected").innerHTML = "";
    return;
  }

  const rows = project(scores, status);
  const n = S.rows.length, cut = cutOf(n);
  const through = weeksThrough(status, scores);
  const sofar = through
    ? `the ${through} completed week${through === 1 ? "" : "s"} plus this one`
    : "this week alone, nothing else being in the books yet";

  el("proj-note").innerHTML = S.allFinal
    ? `Every roster is finished, so nothing here is a projection any more &mdash; ${sofar}, settled.`
    : "Each week is worth two wins, the matchup and the median. " +
      `<strong>Record</strong> takes ${sofar} at face value: every roster scores its projection. ` +
      "<strong>Win%</strong> is ESPN's FantasyCast number; the median game is the league's own " +
      "invention, so <strong>Med%</strong> is simulated here. <strong>PW</strong> adds both onto " +
      "the wins already banked.";

  if (projTable) { projTable.update(rows); return; }

  projTable = sortableTable("#projected", {
    sort: "seed", desc: false, rows,
    columns: [
      { key: "seed", label: "#", num: true, asc: true,
        help: "Wins first, total points breaking the tie",
        cell: (r) => r.seed },
      { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
      { key: "proj", label: "Proj", num: true,
        help: "This week's projected total, points already banked included. " +
              "Once a roster is finished it is simply the score",
        cell: (r) => fmt.pts(r.proj) },
      { key: "h2h", label: "H2H", num: true,
        help: "This week's matchup, if both rosters score their projection",
        cell: (r) => mark(r.h2h) },
      { key: "med", label: "Med", num: true,
        help: `The median game: the top ${cut} projections of ${n} take the second win`,
        cell: (r) => mark(r.med) },
      { key: "wins", label: "Record", num: true,
        help: "Record once this week is added, median game included",
        cell: (r) => fmt.rec(r.wins, r.losses, r.ties) },
      { key: "pf", label: "PF", num: true,
        help: "Points scored so far plus this week's projection",
        cell: (r) => fmt.pts(r.pf) },
      /* ESPN's number, reported as given. On the rare payload without one it
         falls back to the simulation and says so rather than passing our
         guess off as theirs. */
      { key: "pWin", label: "Win%", num: true,
        help: "ESPN's own win probability, the number FantasyCast shows",
        cell: (r) => r.pWin == null ? "—"
          : r.ours ? `<span style="color:var(--muted)" title="ESPN published none — simulated here">` +
                     `${fmt.pct(r.pWin)}</span>`
          : fmt.pct(r.pWin) },
      { key: "pMed", label: "Med%", num: true,
        help: `Chance of clearing the median. ESPN publishes none, so this is ${fmt.int(SIMS)} ` +
              "simulated finishes, each roster drawn around its projection and more widely the " +
              "more it has left to play",
        cell: (r) => fmt.pct(r.pMed) },
      { key: "pw", label: "PW", num: true,
        help: "Probable wins: wins banked, plus this week's two games weighed by probability " +
              "rather than rounded. Not xW, which is expected wins on the other pages",
        cell: (r) => r.pw.toFixed(1) },
    ],
  });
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

  el("median-note").innerHTML = S.allFinal
    ? "The dashed line is the week's median; the bars past it took the second win."
    : `Bars are points banked. Each hump is ${fmt.int(SIMS)} simulated finishes for that roster, ` +
      "<strong>filled</strong> where the finish cleared the median and faint where it didn't, so the " +
      "filled share is the percentage on the right. The median is itself still moving: the band is " +
      "where it lands four times in five. The widths are an assumption, not a fit.";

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
  /* scores.json is the completed weeks, and only the completed weeks -- the
     projected table needs a record to add this week onto, and live.json knows
     nothing before kickoff. */
  const [status, live, scores] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
  ]);
  return { status, live, scores };
}

const charts = [];
let wired = false;

function paint({ status, live, scores }) {
  // This page follows the feed on its own, so the masthead stamp should show
  // the feed's age rather than offering a reload for numbers already on screen.
  stampSynced(status);
  if (!absorb(live)) {
    el("banner").innerHTML = note("error",
      "No live data yet. The season so far is on " +
      '<a href="/standings/">Standings</a> and <a href="/season/">Season</a>.');
    return status;
  }
  chrome(status);
  projected(scores, status);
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
