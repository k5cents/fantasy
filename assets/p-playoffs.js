/* Playoffs: the seed race, then the bracket.

   Started 2026-12-06, the Sunday of the last regular-season week, which is
   when the league watches the table hardest and when ESPN has least to say:
   its simulation (sim.json) serves one number per team, the chance of the top
   four, and nothing about which seed -- and the seed is the whole question for
   three teams already in, and for whoever is playing for 9th instead of 10th.

   In the final week every seed comes down to this week's points, so nothing
   needs a season model: /live/'s own player-by-player simulation (sim.js)
   draws every roster's finish together, and each draw is settled the way the
   standings are -- wins banked, plus the matchup, plus the median game, then
   total points to break a tie -- and ranked. Counting the
   ranks over 20,000 draws is the seed odds; counting them again split by one
   game's result is who to root for.

   Earlier weeks would need the weeks after this one simulated too, which the
   player model can't do (no lineups yet) -- so until the final week this page
   says so rather than guess, and points at ESPN's odds on /standings/. */

import { Plot, ownerTag, loadJSON, responsive, base, fmt, viridis, textOn,
         sortableTable, seasonRecords, playedScores, stampSynced,
         regularWeeks, periodWeeks, ROUND1, ROUND2, playoffSeeds, thisWeek } from "./app.js?v=202612142217";
import { SIMS, aheadDraws, cutOf, simulate } from "./sim.js?v=202612142217";

const d3 = globalThis.d3;

const POLL = { live: 60e3, rest: 5 * 60e3 };   // /live/'s cadence: same feed
const CUT = 4;   // the top four make the winners' bracket


const el = (id) => document.getElementById(id);
const note = (cls, html) => `<div class="${cls}" style="margin-bottom:1.5rem">${html}</div>`;
const show = (id, on) => { el(id).hidden = !on; };

/* ── the race, drawn ─────────────────────────────────────────────────────── */

/* `rows` are live.json's, shaped for simulate(); `banked` is seasonRecords()
   over the weeks already settled. With `sim` null (every roster finished, or
   nothing to draw) the one "draw" is the scoreboard as it stands. */
function race(rows, banked, sim) {
  const n = rows.length, cut = cutOf(n);
  const sims = sim ? sim.sims : 1;
  const finOf = sim ? (i, s) => sim.fins.get(i)[s] : (i) => rows[i].scored;
  const index = new Map(rows.map((d, i) => [d.abbrev, i]));
  const opp = rows.map((d) => index.get(d.opp) ?? -1);
  const b = rows.map((d) => banked.get(d.abbrev) ?? { w: 0, l: 0, t: 0, pf: 0 });

  // each game once, as [first, second] row indexes; a bye has no game
  const games = [...d3.group(rows.map((_, i) => i), (i) => rows[i].matchupId).values()]
    .filter((g) => g.length === 2);

  const seedN = rows.map(() => new Float64Array(n));
  const inBy = rows.map(() => new Float64Array(3));   // in the top four, by this week's wins
  const nBy = rows.map(() => new Float64Array(3));
  const inAll = new Float64Array(n);
  const firstWins = new Float64Array(games.length);
  const inIfFirst = rows.map(() => new Float64Array(games.length));
  const pairs = new Map();   // "1v4|KIER|PEPE" -> draws

  const f = new Float64Array(n), w = new Float64Array(n), pf = new Float64Array(n);
  const add = new Uint8Array(n), seed = new Uint8Array(n);
  const order = d3.range(n);

  for (let s = 0; s < sims; s++) {
    for (let i = 0; i < n; i++) f[i] = finOf(i, s);
    for (let i = 0; i < n; i++) {
      let above = 0;
      for (let j = 0; j < n; j++) if (f[j] > f[i]) above++;
      const med = above < cut ? 1 : 0;
      const o = opp[i];
      // a tie is half a win in ESPN's percentage; in a continuous draw it never
      // happens, but a finished week can
      const h2h = o < 0 ? 0 : f[i] > f[o] ? 1 : f[i] === f[o] ? 0.5 : 0;
      add[i] = med + Math.floor(h2h);
      w[i] = b[i].w + 0.5 * b[i].t + med + h2h;
      pf[i] = b[i].pf + f[i];
    }
    order.sort((x, y) => w[y] - w[x] || pf[y] - pf[x]);
    for (let k = 0; k < n; k++) { seed[order[k]] = k; seedN[order[k]][k]++; }
    for (let i = 0; i < n; i++) {
      const isIn = seed[i] < CUT ? 1 : 0;
      inAll[i] += isIn; inBy[i][add[i]] += isIn; nBy[i][add[i]]++;
    }
    games.forEach(([x, y], g) => {
      if (!(f[x] > f[y])) return;
      firstWins[g]++;
      for (let i = 0; i < n; i++) inIfFirst[i][g] += seed[i] < CUT ? 1 : 0;
    });
    for (const [label, hi, lo] of [["1 v 4", 0, 3], ["2 v 3", 1, 2]]) {
      // either way round: who is the higher seed is the heatmap's question
      const key = `${label}|${[rows[order[hi]].abbrev, rows[order[lo]].abbrev].sort().join("|")}`;
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }

  return { n, sims, games, seedN, inBy, nBy, inAll, firstWins, inIfFirst, pairs, banked: b };
}

/* Mathematically in or out, from the banked records alone -- the draws can say
   100% about a team that could still, on some absurd Sunday, miss. A team is
   in if fewer than CUT others can reach its floor; out if CUT others are
   already past its ceiling. Reaching it ties on wins, and a tie goes to points,
   which one week can swing by anything, so a tie counts as passable both ways. */
function certainty(rows, banked, left) {
  const lo = rows.map((d) => { const b = banked.get(d.abbrev); return (b?.w ?? 0) + 0.5 * (b?.t ?? 0); });
  const hi = lo.map((x) => x + 2 * left);
  return rows.map((_, i) => {
    const others = d3.range(rows.length).filter((j) => j !== i);
    if (others.filter((j) => hi[j] >= lo[i]).length < CUT) return "in";
    if (others.filter((j) => lo[j] > hi[i]).length >= CUT) return "out";
    return null;
  });
}

/* ── seeds heatmap ───────────────────────────────────────────────────────── */

function seedChart(cells, order, n, noun = "seed") {
  return (width, t) => {
    const color = viridis([0, 1]);
    const narrow = width < 520;
    const seeds = d3.range(1, n + 1);
    const ml = 52;
    const svg = Plot.plot({
      ...base(),
      width,
      height: order.length * (narrow ? 30 : 34) + 40,
      marginLeft: ml, marginTop: 30, marginBottom: 6, marginRight: 4,
      padding: 0,
      x: { domain: seeds, axis: "top", label: null, tickSize: 0,
           tickFormat: (s) => (narrow ? s : fmt.ord(s)) },
      y: { domain: order, label: null, tickSize: 0 },
      marks: [
        Plot.cell(cells.filter((d) => d.p >= 0.005), {
          x: "seed", y: "abbrev", inset: 1, rx: 3, fill: (d) => color(d.p),
        }),
        Plot.text(cells.filter((d) => d.p >= 0.005), {
          x: "seed", y: "abbrev",
          text: (d) => (d.p > 0.995 ? (narrow ? "✓" : "100%") : d.p < 0.01 ? "<1"
                        : narrow ? Math.round(100 * d.p) : fmt.pct(d.p)),
          fill: (d) => textOn(color(d.p)), fontSize: narrow ? 10 : 11, fontWeight: 600,
          pointerEvents: "none",
        }),
        // where a seed is out of reach, a dot says "looked, and no" rather than a gap
        Plot.dot(cells.filter((d) => d.p < 0.005), {
          x: "seed", y: "abbrev", r: 1.5, fill: t.dim,
        }),
        Plot.tip(cells, Plot.pointer({
          x: "seed", y: "abbrev",
          title: (d) => `${d.abbrev} · ${fmt.ord(d.seed)} ${noun}\n` +
            (d.p > 0.995 ? "in every draw" : d.p < 0.0005 ? "in no draw" : `${(100 * d.p).toFixed(1)}%`),
        })),
      ],
    });

    /* The playoff cut, between the 4th and 5th seed columns. Measured and
       appended, as on /standings/: a band scale's apply() is the band's
       leading edge, and with padding 0 the 5th's leading edge IS the gap. */
    const x = svg.scale("x");
    const at = x.apply(CUT + 1);
    const NS = "http://www.w3.org/2000/svg";
    const line = document.createElementNS(NS, "line");
    line.setAttribute("x1", at); line.setAttribute("x2", at);
    line.setAttribute("y1", 22); line.setAttribute("y2", svg.getAttribute("height") - 4);
    line.setAttribute("stroke", t.fg);
    line.setAttribute("stroke-width", "1.5");
    line.setAttribute("stroke-dasharray", "3,3");
    line.setAttribute("opacity", "0.75");
    svg.append(line);
    return svg;
  };
}

/* ── state and painting ──────────────────────────────────────────────────── */

/* One heatmap per container. The closure reads `now`, so redraw() draws
   whatever the latest pass handed over. */
function heat(target, noun) {
  let chart = null;
  const now = { cells: [], order: [], n: 10 };
  return (cells, order, n) => {
    Object.assign(now, { cells, order, n });
    if (!chart) chart = responsive(target, (w, t) => seedChart(now.cells, now.order, now.n, noun)(w, t));
    else chart.redraw();
  };
}
const paintSeeds = heat("#seeds", "seed");
const paintFinish = heat("#finish", "place");

let needsTable = null, pairsTable = null, titleTable = null;

const pctOr = (num, den) => (den > 0 ? num / den : null);
const pctCell = (p, title = "") =>
  p == null ? '<span style="color:var(--dim)">—</span>'
  : `<span${title ? ` title="${title}"` : ""}>${p > 0.995 && p < 1 ? ">99%" : p < 0.005 && p > 0 ? "<1%" : fmt.pct(p)}</span>`;

function paintRace(rows, R, cert, espn) {
  const { n, sims } = R;
  const cells = [], expSeed = new Map();
  rows.forEach((d, i) => {
    let e = 0;
    for (let k = 0; k < n; k++) {
      const p = R.seedN[i][k] / sims;
      cells.push({ abbrev: d.abbrev, seed: k + 1, p });
      e += (k + 1) * p;
    }
    expSeed.set(d.abbrev, e);
  });
  const order = rows.map((d) => d.abbrev).sort((a, b) => expSeed.get(a) - expSeed.get(b));
  paintSeeds(cells, order, n);

  // the one caption the heatmap needs: what the dashed line is
  el("seeds-note").textContent = "Left of the dashed line: the winners' bracket.";

  /* What it takes. +0/+1/+2 is this week's wins, and the odds beside each are
     the top four among the draws where that happened -- which is not the same
     for every team on the same +1: who ELSE won matters, and the draws know. */
  const tbl = rows.map((d, i) => {
    const b = R.banked[i];
    const cond = [0, 1, 2].map((k) => ({ p: pctOr(R.inBy[i][k], R.nBy[i][k]), share: R.nBy[i][k] / sims }));
    return {
      abbrev: d.abbrev, w: b.w, l: b.l, t: b.t, pf: b.pf,
      expSeed: expSeed.get(d.abbrev),
      odds: R.inAll[i] / sims,
      espn: espn.get(d.abbrev) ?? null,
      cert: cert[i], cond,
    };
  });
  const condCol = (k) => ({
    key: `c${k}`, label: `+${k}`, num: true,
    value: (r) => r.cond[k].p ?? -1,
    help: `Top-four odds in the draws where this week brings ${k} win${k === 1 ? "" : "s"} ` +
          "(the matchup and the median game). Hover for how often that happens",
    cell: (r) => r.cond[k].share < 0.001 ? '<span style="color:var(--dim)">—</span>'
      : pctCell(r.cond[k].p, `${fmt.pct(r.cond[k].share)} of draws`),
  });
  const columns = [
    { key: "expSeed", label: "Seed", num: true, asc: true,
      help: "Average simulated seed", cell: (r) => r.expSeed.toFixed(1) },
    { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
    { key: "w", label: "Record", num: true, value: (r) => r.w + 0.5 * r.t + r.pf * 1e-6,
      help: "Before this week, median game included", cell: (r) => fmt.rec(r.w, r.l, r.t) },
    { key: "pf", label: "PF", num: true, help: "Points before this week: the tiebreaker",
      cell: (r) => fmt.pts(r.pf) },
    { key: "odds", label: "Top 4", num: true,
      help: "Chance of a winners'-bracket seed, from the draws",
      cell: (r) => r.cert === "in" ? '<span class="badge">clinched</span>'
        : r.cert === "out" ? '<span style="color:var(--dim)">out</span>' : pctCell(r.odds) },
    { key: "espn", label: "ESPN", num: true,
      help: "ESPN's own playoff odds (sim.json), for comparison. Refreshed hourly at best, " +
            "and silent on seeds",
      cell: (r) => r.espn == null ? "—" : `<span style="color:var(--muted)">${fmt.pct(r.espn)}</span>` },
    condCol(0), condCol(1), condCol(2),
  ];
  if (needsTable) needsTable.update(tbl);
  else needsTable = sortableTable("#needs", { sort: "expSeed", desc: false, rows: tbl, columns });

  /* Who to root for: for every team the cut is still open to, the other games
     whose result moves its odds most -- the same draws, split by who won. */
  const bubble = rows.map((d, i) => i)
    .filter((i) => !cert[i] && R.inAll[i] / sims > 0.005 && R.inAll[i] / sims < 0.995)
    .sort((x, y) => R.inAll[y] - R.inAll[x]);
  const items = bubble.map((i) => {
    const swings = R.games.map(([x, y], g) => {
      if (x === i || y === i) return null;
      const nx = R.firstWins[g], ny = sims - nx;
      if (nx < 50 || ny < 50) return null;   // decided, or as good as
      const px = R.inIfFirst[i][g] / nx, py = (R.inAll[i] - R.inIfFirst[i][g]) / ny;
      const [fav, foe, pf, pa] = px >= py ? [x, y, px, py] : [y, x, py, px];
      return { fav: rows[fav].abbrev, foe: rows[foe].abbrev, pf, pa, d: pf - pa };
    }).filter((s) => s && s.d >= 0.02).sort((a, b) => b.d - a.d).slice(0, 3);
    return `<div class="root-row"><div>${ownerTag(rows[i].abbrev)} ` +
      `<span class="num">${fmt.pct(R.inAll[i] / sims)}</span></div><div>` +
      (swings.length
        ? swings.map((s) => `<div>${ownerTag(s.fav)} over ${ownerTag(s.foe)}: ` +
            `<span class="num">${fmt.pct(s.pf)}</span> ` +
            `<span style="color:var(--muted)">(${fmt.pct(s.pa)} if not)</span></div>`).join("")
        : '<span style="color:var(--muted)">Only its own game moves it.</span>') +
      "</div></div>";
  });
  el("root").innerHTML = items.length ? items.join("")
    : '<p style="color:var(--muted);margin:0">Nobody\'s place in the top four depends on anyone else now.</p>';

  // first round, as likely as the draws make it
  const pr = [...R.pairs].map(([k, v]) => {
    const [game, hi, lo] = k.split("|");
    return { game, hi, lo, p: v / sims };
  }).filter((d) => d.p >= 0.02).sort((a, b) => b.p - a.p).slice(0, 8);
  const pcols = [
    { key: "game", label: "Game", asc: true, cell: (r) => r.game },
    { key: "hi", label: "Matchup", asc: true, cell: (r) => `${ownerTag(r.hi)} v ${ownerTag(r.lo)}` },
    { key: "p", label: "Chance", num: true, cell: (r) => pctCell(r.p) },
  ];
  if (pairsTable) pairsTable.update(pr);
  else pairsTable = sortableTable("#pairs", { sort: "p", rows: pr, columns: pcols });
}

/* ── the bracket ─────────────────────────────────────────────────────────

   Once the seeds are set the page turns into the bracket: all ten teams, two
   rounds of two NFL weeks each, every round's score the two weeks added.

   The ladder (ROUND1, ROUND2) is in app.js, which /live/ and /matchup/ name
   their games from too. */

/* Every draw plays out both rounds. `pts(t, w, s)` is team t's score in NFL
   week w on draw s: banked, this week's simulated finish, or a week still to
   come (sim.js, aheadDraws()). */
function playBracket(seeds, r1Weeks, r2Weeks, pts, sims) {
  const n = seeds.length;
  const place = seeds.map(() => new Float64Array(n));
  const r1Win = ROUND1.map(() => new Float64Array(2));          // [hi, lo]
  const r2Occ = ROUND2.map(() => [new Map(), new Map()]);        // side -> team -> draws
  const r2Won = ROUND2.map(() => new Map());                     // team -> draws won
  const tot = new Float64Array(n);
  const W = new Int8Array(ROUND1.length), L = new Int8Array(ROUND1.length);
  const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  const sum = (t, weeks, s) => { let x = 0; for (const w of weeks) x += pts(t, w, s); return x; };

  for (let s = 0; s < sims; s++) {
    ROUND1.forEach((g, gi) => {
      const hi = g.hi - 1, lo = g.lo - 1;
      const won = sum(hi, r1Weeks, s) >= sum(lo, r1Weeks, s);
      W[gi] = won ? hi : lo; L[gi] = won ? lo : hi;
      r1Win[gi][won ? 0 : 1]++;
    });
    ROUND2.forEach((g, gi) => {
      const a = (g.a[0] === "W" ? W : L)[g.a[1]], b = (g.b[0] === "W" ? W : L)[g.b[1]];
      bump(r2Occ[gi][0], a); bump(r2Occ[gi][1], b);
      tot[a] = sum(a, r2Weeks, s); tot[b] = sum(b, r2Weeks, s);
      // the higher seed is the lower index
      const aWins = tot[a] > tot[b] || (tot[a] === tot[b] && a < b);
      const [win, lose] = aWins ? [a, b] : [b, a];
      bump(r2Won[gi], win);
      place[win][g.places[0] - 1]++; place[lose][g.places[1] - 1]++;
    });
  }
  return { place, r1Win, r2Occ, r2Won, sims };
}

/* ── the bracket, drawn ──────────────────────────────────────────────────

   Rounds are columns, left to right, and the winners' bracket sits above the
   consolation ladder in ONE grid, so on a phone the two scroll sideways
   together and the round headings line up over both. Replaced the round-one
   beside round-two card lists (2026-12-08), which said which game fed which
   only in words ("Winner of 1 v 4").

   It is not a knockout tree: ESPN's ladder sends every round-one LOSER on
   too, so each game has two exits -- the winner's, drawn solid, and the
   loser's, dashed. The rows below put each round-two game level with what
   feeds it, so most wires run short; the consolation can't avoid one crossing
   per pair of games (5v6's loser goes down to 7th while 7v8's winner comes up
   to 5th), and the lanes keep those crossings to a single point rather than
   wires running on top of each other.

   Grid rows: 1 is the round headings, 2-6 the winners' bracket (each
   semifinal spans two rows so the final can sit between them), 7 a divider,
   8-13 the consolation. [round-one or round-two game index, grid-row]. */
const LAYOUT = {
  r1: [[0, "2 / 4"], [1, "4 / 6"], [2, "8 / 10"], [3, "10 / 12"], [4, "12 / 14"]],
  r2: [[0, "3 / 5"], [1, "6"], [2, "8 / 10"], [3, "10 / 12"], [4, "12 / 14"]],
  // the last column: who a game's winner (place 1) or loser (place 10) becomes
  ends: [{ key: "champ", label: "Champion", game: 0, place: 1, row: "3 / 5" },
         { key: "griz", label: "The Griz", game: 4, place: 10, row: "12 / 14" }],
};
/* Where in the gap between columns a wire turns, as a share of the gap. The
   winners' exits share one lane (their vertical runs never overlap); each
   semifinal's loser gets its own, since both run down to the third-place game. */
const lane = (kind, r1game) => (kind === "W" ? 0.62 : r1game === 1 ? 0.2 : 0.38);

/* The wires are measured off the laid-out boxes rather than computed from
   the grid, because a box's height depends on its content (an open slot lists
   candidates) and on the fonts. Redrawn whenever the grid's size changes --
   which also covers the webfont arriving after the first paint. */
let wireObserver = null;
function wire(grid, edges) {
  const NS = "http://www.w3.org/2000/svg";
  const draw = () => {
    const svg = grid.querySelector(".bk-wires");
    const at = grid.getBoundingClientRect();
    svg.setAttribute("width", grid.scrollWidth);
    svg.setAttribute("height", grid.scrollHeight);
    svg.replaceChildren(...edges.map((e) => {
      const from = grid.querySelector(`[data-box="${e.from}"]`);
      let to = grid.querySelector(`[data-box="${e.to}"]`);
      if (e.side != null) to = to?.querySelector(`[data-side="${e.side}"]`) ?? to;
      const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
      const x1 = a.right - at.left, y1 = a.top + a.height / 2 - at.top;
      const x2 = b.left - at.left, y2 = b.top + b.height / 2 - at.top;
      const xm = x1 + (x2 - x1) * e.lane, dy = y2 - y1;
      const r = Math.min(6, Math.abs(dy) / 2), s = Math.sign(dy);
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", Math.abs(dy) < 1 ? `M${x1},${y1}H${x2}`
        : `M${x1},${y1}H${xm - r}Q${xm},${y1} ${xm},${y1 + s * r}` +
          `V${y2 - s * r}Q${xm},${y2} ${xm + r},${y2}H${x2}`);
      path.setAttribute("class", `bk-wire ${e.kind} ${e.state}`);
      return path;
    }));
  };
  wireObserver?.disconnect();
  wireObserver = new ResizeObserver(draw);
  wireObserver.observe(grid);
  draw();
}

function paintBracket({ status, live, scores, standings, players, model, ahead }) {
  const REG = regularWeeks(status);
  const complete = status?.complete ?? 0, week = status?.week;
  const r1Weeks = periodWeeks(status, REG + 1), r2Weeks = periodWeeks(status, REG + 2);
  const allWeeks = [...r1Weeks, ...r2Weeks];
  const reg = playedScores(scores, status);
  const banked = seasonRecords(reg);
  const seeds = playoffSeeds(standings, banked);
  const n = seeds.length;
  const idx = new Map(seeds.map((a, i) => [a, i]));

  if (!reg.length) {
    // no season to draw the unplayed weeks from: say so, rather than odds from nothing
    el("bracket").innerHTML = '<p class="error">Season scores are unavailable, so the bracket can\'t be drawn.</p>';
    return;
  }
  if (n !== ROUND1.length * 2) {
    el("bracket").innerHTML = `<p class="error">The bracket is drawn for ten teams; this league has ${n}.</p>`;
    return;
  }

  // banked playoff weeks: settled, and actually scored
  const fixed = new Map();   // "abbrev|week" -> points
  for (const d of scores ?? []) {
    if (allWeeks.includes(d.scoringPeriodId) && d.scoringPeriodId <= complete) {
      fixed.set(`${d.abbrev}|${d.scoringPeriodId}`, d.points);
    }
  }
  const roundOf = (w) => (r1Weeks.includes(w) ? r1Weeks : r2Weeks);

  // this week, if it is a playoff week still being played and the feed is on it
  let cur = null;
  const period = REG + (r1Weeks.includes(week) ? 1 : 2);
  if (allWeeks.includes(week) && week > complete && live?.length &&
      live[0].currentMatchupPeriod === period) {
    const earlier = (a) => d3.sum(roundOf(week).filter((w) => w < week),
                                  (w) => fixed.get(`${a}|${w}`) ?? 0);
    const rows = shape(live);
    const tw = { rows, ...thisWeek(rows, players, week, earlier) };
    const started = d3.sum(tw.rows, (d) => d.scored) > 0;
    const final = started && tw.rows.every((d) => d.remaining < 0.01);
    const sim = final ? null : simulate(tw.rows, tw.players, model, { fins: d3.range(tw.rows.length) });
    const at = new Map(tw.rows.map((d, i) => [d.abbrev, i]));
    cur = { week, rows: tw.rows, sim, at, started, final, byPlayer: sim?.byPlayer ?? false };
  }

  const sims = cur?.sim?.sims ?? SIMS;
  const future = allWeeks.filter((w) => !seeds.every((a) => fixed.has(`${a}|${w}`)) && w !== cur?.week);
  const drawn = new Map(future.map((w) => [w, aheadDraws(w, seeds, { ahead, reg, model })]));
  const pts = (t, w, s) => {
    const a = seeds[t], key = `${a}|${w}`;
    if (fixed.has(key)) return fixed.get(key);
    if (cur && w === cur.week && cur.at.has(a)) {
      const i = cur.at.get(a);
      return cur.sim ? cur.sim.fins.get(i)[s] : cur.rows[i].scored;
    }
    return drawn.get(w).draws.get(a)[s];
  };
  const B = playBracket(seeds, r1Weeks, r2Weeks, pts, sims);

  /* ── header ── */
  const last = allWeeks[allWeeks.length - 1];
  const done = complete >= last;
  const r = r1Weeks.includes(week) ? 1 : 2, leg = roundOf(week).indexOf(week) + 1;
  el("meta").textContent = `${status?.season ?? ""} · ` + (done ? "final"
    : allWeeks.includes(week) ? `round ${r}, week ${leg} of ${roundOf(week).length}` : "seeds set");

  /* ── games ── */
  const settled = (weeks) => weeks.every((w) => seeds.every((a) => fixed.has(`${a}|${w}`)));
  const inPlay = (weeks) => cur && weeks.includes(cur.week) && cur.started && !cur.final;
  const legOf = (a, w) => {
    if (fixed.has(`${a}|${w}`)) return fixed.get(`${a}|${w}`);
    if (cur && w === cur.week && cur.at.has(a) && cur.started) return cur.rows[cur.at.get(a)].scored;
    return null;
  };
  /* A game's own page, /matchup/<manager>/, which shows the round as of one
     week: the week in play, the round's last once it is over, its first when
     it is next up. Null when the round is further off than that page goes. */
  const matchupHref = (a, weeks) => {
    if (weeks.includes(week)) return `/matchup/${a}/`;
    const w = week > weeks[0] ? weeks[weeks.length - 1] : weeks[0] === week + 1 ? weeks[0] : null;
    return w && `/matchup/${a}/?week=${w}`;
  };
  // no score until a week of the round has begun: a 0.0 would read as a result
  // the score is a link too only because it has a tooltip: it sits over the
  // box's own link, and would otherwise be a dead spot in the middle of it
  const scoreCell = (a, weeks) => {
    const legs = weeks.map((w) => legOf(a, w));
    if (legs.every((x) => x == null)) return '<span class="bk-tot num bk-none">—</span>';
    const href = matchupHref(a, weeks), tag = href ? "a" : "span";
    return `<${tag} class="bk-tot num${inPlay(weeks) ? " live" : ""}" ` +
      (href ? `href="${href}" tabindex="-1" ` : "") +
      `title="${legs.map((x) => (x == null ? "—" : fmt.pts(x))).join(" + ")}">` +
      `${fmt.pts(d3.sum(legs))}</${tag}>`;
  };
  const teamRow = (a, side, weeks, p, decided) =>
    `<div class="bk-team${decided == null ? "" : decided ? " won" : " lost"}" data-side="${side}">` +
    `<span class="bk-seed">${idx.get(a) + 1}</span>${ownerTag(a)}${scoreCell(a, weeks)}` +
    `<span class="bk-p num">${decided != null ? (decided ? "✓" : "") : pctCell(p)}</span></div>`;
  /* The whole box opens the game, by way of its name: ownerTag() is a link
     already and links can't nest, so the name's is stretched over the box
     (.bk-link in gaa.css) with the managers' own left on top of it. */
  const box = (key, row, col, name, body, cls = "", href = null) =>
    `<div class="bk-game${cls}" data-box="${key}" style="grid-row:${row};grid-column:${col}">` +
    `<div class="bk-name">${href ? `<a class="bk-link" href="${href}">${name}</a>` : name}</div>${body}</div>`;

  const r1Over = settled(r1Weeks), r2Over = settled(r2Weeks);
  const boxes = [];
  for (const [gi, row] of LAYOUT.r1) {
    const g = ROUND1[gi], ph = B.r1Win[gi][0] / sims;
    boxes.push(box(`r1-${gi}`, row, 1, `${g.name} · ${g.hi} v ${g.lo}`,
      teamRow(seeds[g.hi - 1], 0, r1Weeks, ph, r1Over ? ph === 1 : null) +
      teamRow(seeds[g.lo - 1], 1, r1Weeks, 1 - ph, r1Over ? ph === 0 : null),
      "", matchupHref(seeds[g.hi - 1], r1Weeks)));
  }
  for (const [gi, row] of LAYOUT.r2) {
    const g = ROUND2[gi];
    const side = (k) => {
      const occ = [...B.r2Occ[gi][k]].sort((x, y) => y[1] - x[1]);
      if (occ.length === 1) {
        const won = (B.r2Won[gi].get(occ[0][0]) ?? 0) / sims;
        return teamRow(seeds[occ[0][0]], k, r2Weeks, won, r2Over ? won === 1 : null);
      }
      // round one still open: who could fill the slot, likeliest first
      const [wl, r1] = k ? g.b : g.a;
      return `<div class="bk-team bk-open" data-side="${k}">` +
        `<span class="bk-slot">${wl === "W" ? "W" : "L"} ${ROUND1[r1].hi}v${ROUND1[r1].lo}</span>` +
        occ.filter(([, c]) => c / sims >= 0.01).slice(0, 2)
          .map(([t, c]) => `<span class="bk-cand">${ownerTag(seeds[t])}<span class="num">${fmt.pct(c / sims)}</span></span>`)
          .join("") + "</div>";
    };
    // no game to open until round one has said who is in it
    const first = r1Over ? seeds[[...B.r2Occ[gi][0].keys()][0]] : null;
    boxes.push(box(`r2-${gi}`, row, 2, g.name, side(0) + side(1), gi === 0 ? " bk-final" : "",
      first && matchupHref(first, r2Weeks)));
  }
  /* The end column: who the title game's winner and the Griz Bowl's loser
     become. Until that's settled, everyone who still can, with their odds --
     the same numbers as the Title and Griz columns below. Two round-one games
     feed each end, so that is four teams at most; no cap and no floor, or the
     odds shown stop short of 100% (a cap of three hid a 5% title chance). */
  let champ = null;
  for (const e of LAYOUT.ends) {
    const t = d3.range(n).sort((x, y) => B.place[y][e.place - 1] - B.place[x][e.place - 1]);
    const p = (x) => B.place[x][e.place - 1] / sims;
    const body = r2Over
      ? `<div class="bk-who">${ownerTag(seeds[t[0]])}</div>`
      : t.filter((x) => p(x) > 0)
          .map((x) => `<div class="bk-cand">${ownerTag(seeds[x])}<span class="num">${pctCell(p(x))}</span></div>`).join("");
    if (r2Over && e.place === 1) champ = t[0];
    boxes.push(`<div class="bk-end${e.place === 1 ? " bk-champ" : ""}" data-box="${e.key}" ` +
      `style="grid-row:${e.row};grid-column:3"><div class="bk-name">${e.label}</div>${body}</div>`);
  }

  /* Wires. A round-one game's exits are "done" once round one is settled;
     the champion's whole road -- their semifinal's winner exit and the final's
     -- is the one drawn in the accent. */
  const champGame = champ == null ? -1 : ROUND1.findIndex((g) => g.hi - 1 === champ || g.lo - 1 === champ);
  const edges = [];
  ROUND2.forEach((g, gi) => [g.a, g.b].forEach(([kind, r1], k) => edges.push({
    from: `r1-${r1}`, to: `r2-${gi}`, side: k, kind, lane: lane(kind, r1),
    state: kind === "W" && r1 === champGame ? "path" : r1Over ? "done" : "open",
  })));
  for (const e of LAYOUT.ends) {
    edges.push({ from: `r2-${e.game}`, to: e.key, side: null, kind: e.place === 1 ? "W" : "L",
      lane: 0.5, state: e.place === 1 && champ != null ? "path" : r2Over ? "done" : "open" });
  }

  const wk = (ws) => `week${ws.length > 1 ? "s" : ""} ${ws.join("–")}`;
  el("bracket").innerHTML = '<div class="bk-scroll"><div class="bk-grid">' +
    '<svg class="bk-wires" aria-hidden="true"></svg>' +
    `<div class="bk-head" style="grid-column:1">Round 1 <span class="meta">${wk(r1Weeks)}</span></div>` +
    `<div class="bk-head" style="grid-column:2">Round 2 <span class="meta">${wk(r2Weeks)}</span></div>` +
    '<div class="bk-divider" style="grid-row:7">Consolation</div>' +
    boxes.join("") + "</div></div>";
  wire(el("bracket").querySelector(".bk-grid"), edges);

  /* ── finish ── */
  const cells = [], expPlace = new Map();
  seeds.forEach((a, t) => {
    let e = 0;
    for (let k = 0; k < n; k++) {
      const p = B.place[t][k] / sims;
      cells.push({ abbrev: a, seed: k + 1, p });
      e += (k + 1) * p;
    }
    expPlace.set(a, e);
  });
  paintFinish(cells, [...seeds].sort((x, y) => expPlace.get(x) - expPlace.get(y)), n);

  /* ── titles ──
     There was a Pot column here, each team's expected share of the money by
     the written constitution's split (65/20/10, 5% for most points). The
     league has been winner-take-all almost every year, which makes that the
     Title column again; it went, with the constitution, 2026-12-08. */
  const rows = seeds.map((a, t) => {
    const p = (k) => B.place[t][k - 1] / sims;
    return { abbrev: a, seed: t + 1, title: p(1), final: p(1) + p(2), third: p(3), griz: p(10) };
  });
  const cols = [
    { key: "seed", label: "Seed", num: true, asc: true, cell: (r) => r.seed },
    { key: "abbrev", label: "Manager", asc: true, cell: (r) => ownerTag(r.abbrev) },
    { key: "title", label: "Title", num: true, help: "Chance of finishing 1st", cell: (r) => pctCell(r.title) },
    { key: "final", label: "Final", num: true, help: "Chance of playing in the championship",
      cell: (r) => pctCell(r.final) },
    { key: "third", label: "3rd", num: true, help: "Chance of winning the third-place game",
      cell: (r) => pctCell(r.third) },
    { key: "griz", label: "Griz", num: true, help: "Chance of finishing 10th: The Griz",
      cell: (r) => pctCell(r.griz) },
  ];
  if (titleTable) titleTable.update(rows);
  else titleTable = sortableTable("#titles", { sort: "seed", desc: false, rows, columns: cols });
}

async function fetchAll() {
  const [status, live, scores, standings, sim, players, model, ahead] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
    loadJSON("/data/standings.json", { fresh: true }).catch(() => null),
    loadJSON("/data/sim.json", { fresh: true }).catch(() => null),
    loadJSON("/data/players.json", { fresh: true }).catch(() => null),
    loadJSON("/archive/projection-error.json").catch(() => null),
    loadJSON("/data/ahead.json", { fresh: true }).catch(() => null),
  ]);
  return { status, live, scores, standings, sim, players, model, ahead };
}

/* live.json in simulate()'s shape, with each roster's opponent paired from
   matchupId as /live/ does. */
function shape(live) {
  const rows = live.map((d) => {
    const scored = +d.totalPointsLive || 0;
    const proj = Math.max(+d.totalProjectedPointsLive || 0, scored);
    return { abbrev: d.abbrev, matchupId: d.matchupId, scored, proj,
             remaining: proj - scored, toPlay: +d.toPlay || 0, opp: null };
  });
  for (const pair of d3.group(rows, (d) => d.matchupId).values()) {
    if (pair.length === 2) { pair[0].opp = pair[1].abbrev; pair[1].opp = pair[0].abbrev; }
  }
  return rows;
}

function paint({ status, live, scores, standings, sim, players, model, ahead }) {
  stampSynced(status);
  const REG = regularWeeks(status);
  const week = status?.week, complete = status?.complete ?? 0;
  const season = status?.season ?? "";

  const banner = (html) => { el("banner").innerHTML = html; };
  banner(status?.status === "stale"
    ? note("error", `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
        "These numbers are the last good ones, not live.")
    : "");

  const RACE = ["race-seeds", "race-needs", "race-root", "race-pairs"];
  const BRACKET = ["po-bracket", "po-finish", "po-titles"];
  if (complete >= REG && standings?.length) {
    RACE.forEach((id) => show(id, false));
    BRACKET.forEach((id) => show(id, true));
    paintBracket({ status, live, scores, standings, players, model, ahead });
    return status;
  }
  BRACKET.forEach((id) => show(id, false));

  const liveWeek = live?.[0]?.currentMatchupPeriod;
  if (week !== REG || liveWeek !== REG || !scores) {
    el("meta").textContent = season ? `${season} · week ${week}` : "";
    RACE.forEach((id) => show(id, false));
    // the empty state, which has to say something: when, and where to look meanwhile
    el("banner").innerHTML += note("badge",
      `Seed odds open in week ${REG}. ESPN's playoff odds are on <a href="/standings/">Standings</a>.`);
    return status;
  }
  RACE.forEach((id) => show(id, true));

  const rows = shape(live);
  const started = d3.sum(rows, (d) => d.scored) > 0;
  const allFinal = started && rows.every((d) => d.remaining < 0.01);
  const drawn = allFinal ? null
    : simulate(rows, players, model, { fins: d3.range(rows.length) });
  const banked = seasonRecords(playedScores(scores, status));
  const R = race(rows, banked, drawn);
  const cert = certainty(rows, banked, REG - complete);
  const espn = new Map((sim ?? []).map((d) => [d.abbrev, d.playoffPct]));

  el("meta").textContent = `${season} · week ${week}` +
    (allFinal ? " · final" : started ? " · in play" : " · not started");
  paintRace(rows, R, cert, espn);
  if (allFinal) el("seeds-note").textContent = "Final scores, before stat corrections.";
  return status;
}

let status = paint(await fetchAll());

(async function loop() {
  for (;;) {
    await new Promise((r) => setTimeout(r, status?.mode === "live" ? POLL.live : POLL.rest));
    try { status = paint(await fetchAll()); } catch (e) { console.error(e); }
  }
})();
