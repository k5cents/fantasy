/* Playoffs: the seed race, then the seeds.

   Started 2026-12-06, the Sunday of the last regular-season week, which is
   when the league watches the table hardest and when ESPN has least to say:
   its simulation (sim.json) serves one number per team, the chance of the top
   four, and nothing about which seed -- and the seed is the whole question for
   three teams already in, and for whoever is playing for 9th instead of 10th.

   In the final week every seed comes down to this week's points, so nothing
   needs a season model: /live/'s own player-by-player simulation (sim.js)
   draws every roster's finish together, and each draw is settled the way the
   standings are -- wins banked, plus the matchup, plus the median game, then
   total points to break a tie (constitution J.4.1) -- and ranked. Counting the
   ranks over 20,000 draws is the seed odds; counting them again split by one
   game's result is who to root for.

   Earlier weeks would need the weeks after this one simulated too, which the
   player model can't do (no lineups yet) -- so until the final week this page
   says so rather than guess, and points at ESPN's odds on /standings/. */

import { Plot, ownerTag, loadJSON, responsive, base, fmt, viridis, textOn,
         sortableTable, seasonRecords, playedScores, stampSynced } from "./app.js";
import { cutOf, simulate } from "./sim.js";

const d3 = globalThis.d3;

const POLL = { live: 60e3, rest: 5 * 60e3 };   // /live/'s cadence: same feed
const CUT = 4;   // the top four make the winners' bracket (constitution J.4)

/* The last regular-season week. ESPN's mSettings has it
   (scheduleSettings.matchupPeriodCount, which updater/lineups.R reads) but
   status.json doesn't carry it yet, and schedule.json can't be trusted for it:
   ESPN adds the playoff periods to the schedule once the seeds are set, so its
   last period stops being the last regular one the very week this page
   changes mode. 13 since 2021; the constitution still says 12. */
const regularWeeks = (status) => status?.regular ?? 13;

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

function seedChart(cells, order, n) {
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
          title: (d) => `${d.abbrev} · ${fmt.ord(d.seed)} seed\n` +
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

let chart = null, cellsNow = [], orderNow = [], nNow = 10;
let needsTable = null, pairsTable = null;

function paintSeeds(cells, order, n) {
  cellsNow = cells; orderNow = order; nNow = n;
  // the closure reads the current data, so redraw() picks up a new pass
  if (!chart) chart = responsive("#seeds", (w, t) => seedChart(cellsNow, orderNow, nNow)(w, t));
  else chart.redraw();
}

const pctOr = (num, den) => (den > 0 ? num / den : null);
const pctCell = (p, title = "") =>
  p == null ? '<span style="color:var(--dim)">—</span>'
  : `<span${title ? ` title="${title}"` : ""}>${p > 0.995 && p < 1 ? ">99%" : p < 0.005 && p > 0 ? "<1%" : fmt.pct(p)}</span>`;

function paintRace(rows, R, cert, espn, weekLabel) {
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

  el("seeds-note").innerHTML =
    `Each seed's chance, from ${fmt.int(sims)} simulated finishes of ${weekLabel}, player by ` +
    "player as on <a href=\"/live/\">Live</a>, each settled the way the standings are: wins " +
    "(the median game included), then total points. Left of the dashed line is the winners' bracket.";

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

/* The regular season is done: seeds are ESPN's own (standings.json), and the
   first round is the constitution's (J.6). The bracket itself, two-week totals
   and finish odds, is the next thing this page should grow. */
function paintSettled(standings) {
  const byseed = [...standings].sort((a, b) => a.playoffSeed - b.playoffSeed);
  const n = byseed.length;
  paintSeeds(byseed.flatMap((d) => d3.range(n).map((k) =>
    ({ abbrev: d.abbrev, seed: k + 1, p: d.playoffSeed === k + 1 ? 1 : 0 }))),
    byseed.map((d) => d.abbrev), n);
  el("seeds-note").textContent = "Final regular-season seeds.";
  const at = (s) => byseed[s - 1]?.abbrev;
  const games = [["1 v 4", 1, 4], ["2 v 3", 2, 3], ["5 v 6", 5, 6], ["7 v 10", 7, 10], ["8 v 9", 8, 9]]
    .filter(([, a, b]) => at(a) && at(b))
    .map(([game, a, b]) => ({ game, hi: at(a), lo: at(b), p: 1 }));
  const pcols = [
    { key: "game", label: "Game", asc: true, cell: (r) => r.game },
    { key: "hi", label: "Matchup", asc: true, cell: (r) => `${ownerTag(r.hi)} v ${ownerTag(r.lo)}` },
  ];
  if (pairsTable) pairsTable.update(games);
  else pairsTable = sortableTable("#pairs", { sort: "game", desc: false, rows: games, columns: pcols });
}

async function fetchAll() {
  const [status, live, scores, standings, sim, players, model] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
    loadJSON("/data/standings.json", { fresh: true }).catch(() => null),
    loadJSON("/data/sim.json", { fresh: true }).catch(() => null),
    loadJSON("/data/players.json", { fresh: true }).catch(() => null),
    loadJSON("/archive/projection-error.json").catch(() => null),
  ]);
  return { status, live, scores, standings, sim, players, model };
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

function paint({ status, live, scores, standings, sim, players, model }) {
  stampSynced(status);
  const REG = regularWeeks(status);
  const week = status?.week, complete = status?.complete ?? 0;
  const season = status?.season ?? "";

  const banner = (html) => { el("banner").innerHTML = html; };
  banner(status?.status === "stale"
    ? note("error", `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
        "These numbers are the last good ones, not live.")
    : "");

  if (complete >= REG && standings?.length) {
    el("meta").textContent = `${season} · seeds set`;
    ["race-needs", "race-root"].forEach((id) => show(id, false));
    show("race-seeds", true); show("race-pairs", true);
    paintSettled(standings);
    return status;
  }

  const liveWeek = live?.[0]?.currentMatchupPeriod;
  if (week !== REG || liveWeek !== REG || !scores) {
    el("meta").textContent = season ? `${season} · week ${week}` : "";
    ["race-seeds", "race-needs", "race-root", "race-pairs"].forEach((id) => show(id, false));
    el("banner").innerHTML += note("badge",
      `Seed odds open in the final week of the regular season (week ${REG}), when every seed ` +
      "comes down to one week's points. Until then, ESPN's playoff odds are on " +
      '<a href="/standings/">Standings</a>.');
    return status;
  }
  ["race-seeds", "race-needs", "race-root", "race-pairs"].forEach((id) => show(id, true));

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
  paintRace(rows, R, cert, espn, allFinal ? "the final scores" : `week ${week}`);
  if (allFinal) el("seeds-note").textContent =
    "Every roster is finished: these are the seeds the scoreboard gives, before stat corrections.";
  return status;
}

let status = paint(await fetchAll());

(async function loop() {
  for (;;) {
    await new Promise((r) => setTimeout(r, status?.mode === "live" ? POLL.live : POLL.rest));
    try { status = paint(await fetchAll()); } catch (e) { console.error(e); }
  }
})();
