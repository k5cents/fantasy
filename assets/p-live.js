/* Live scoreboard.

   The only page with no build-time snapshot: a stale picture of a Sunday
   afternoon is worse than an honest "nothing yet". Everything here comes from
   /data/live.json, which the updater rewrites every 60 seconds while a game
   window is open and hourly the rest of the week. */

import { Plot, ownerColor, ownerTag, loadJSON, responsive, base, fmt,
         sortableTable, seasonRecords, playedScores,
         stampSynced, isPlayoffWeek, regularWeeks, periodOf, periodWeeks, bracketGames,
         roundBanked, thisWeek } from "./app.js?v=202612142217";
import { SIMS, addAhead, cutOf, lineOf, simulate } from "./sim.js?v=202612142217";

const d3 = globalThis.d3;

/* Match the updater's own cadence -- polling faster than it writes just burns
   requests for the same bytes. */
const POLL = { live: 60e3, rest: 5 * 60e3 };

const S = {
  rows: [],       // one per team
  matchups: [],   // matchupId order, for the facet domain
  ranked: [],     // teams by projected total, for the median race
  sim: null,      // simulated finishes; null once there is nothing left to draw
  players: null,  // players.json: this week's starters, for the simulation
  model: null,    // /archive/projection-error.json
  started: false, // has anyone scored yet this week
  allFinal: false,
  week: null,
  playoff: null,  // in a playoff week: { period, weeks, leg, games, ahead }, else null
};

const el = (id) => document.getElementById(id);

/* ── shaping ─────────────────────────────────────────────────────────────── */

function absorb({ status, live, players, model, scores, standings, ahead }) {
  if (!Array.isArray(live) || !live.length) return false;
  S.players = players;
  S.model = model;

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
      prior: 0,                 // the round's points from weeks before this one
    };
  });

  /* A playoff week. No median game, and the matchup is a round of two NFL
     weeks added: the banked first week from scores.json plus this one. The
     feed is cut to this week alone first (thisWeek(), which /playoffs/ uses
     too) because ESPN may serve either, and then the round is put back
     together, so every number on the page -- bars, humps, Win% -- is the
     round's. `remaining` is this week's either way; in the round's first week
     the second is drawn too (sim.js, addAhead()), and a roster isn't done
     until it has been played. */
  S.playoff = null;
  let simPlayers = players;
  if (isPlayoffWeek(status)) {
    const week = status.week, period = periodOf(status, week);
    const weeks = periodWeeks(status, period);
    const prior = roundBanked(status, scores, week);
    simPlayers = thisWeek(rows, players, week, prior).players;
    for (const d of rows) {
      d.prior = prior(d.abbrev);
      d.scored += d.prior; d.proj += d.prior;
    }
    const rest = addAhead(rows, weeks.filter((w) => w > week),
                          { ahead, reg: playedScores(scores, status), model });
    for (const d of rows) {
      d.proj += d.ahead ?? 0;
      d.final = d.remaining < 0.01 && !rest;
    }
    S.playoff = { ahead: rest, period, weeks, leg: weeks.indexOf(week) + 1,
                  games: bracketGames(status, scores, standings, period) };
  }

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
      // the bracket game, only where the ladder agrees with ESPN's pairing
      const g = S.playoff?.games.get(r.abbrev);
      r.game = g && g.opp === r.opp ? g : null;
    });
  }

  S.rows = rows;
  // a playoff week in bracket order, the final first; otherwise ESPN's
  const rank = (id) => rows.find((d) => d.matchupId === id)?.game?.order ?? 99;
  S.matchups = [...new Set(rows.map((d) => d.matchupId))].sort((a, b) => rank(a) - rank(b) || a - b);
  S.ranked = [...rows].sort((a, b) => b.proj - a.proj);
  S.started = d3.sum(rows, (d) => d.scored - d.prior) > 0;
  S.allFinal = S.started && rows.every((d) => d.final);

  S.sim = S.allFinal ? null : simulate(S.rows, simPlayers, S.model);

  return true;
}

// a game's rosters, the leader first
const pairOf = (id) => S.rows.filter((d) => d.matchupId === id).sort((a, b) => a.slot - b.slot);

// room for the abbrev labels, shared so both charts' axes line up
const ML = 52;

/* ── median race ─────────────────────────────────────────────────────────── */

/* One row per team: the points banked as a solid bar, exactly as on Matchups,
   and then the spread of simulated finishes the projected remainder stands
   for. Each hump is that roster's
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
  if (S.playoff) return document.createElement("div");
  const narrow = width < 480;
  const rowH = narrow ? 32 : 40;
  const mt = 10, mb = 30;
  const order = S.ranked.map((d) => d.abbrev);
  const height = order.length * rowH + mt + mb;
  const sim = S.sim;
  const xMax = Math.max(sim?.xMax ?? 0, d3.max(S.rows, (d) => d.proj) || 1) * 1.02;
  // score, projection, Med% -- on a phone the score gives way, not the
  // projection: the bar already shows what's banked, and the median race is
  // decided on where a roster ends up (2026-11-15; it was the other way round)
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
      Plot.text(S.rows, { ...num, dx: 38, fontSize: 11, fontWeight: 700, fill: t.fg,
        text: (d) => fmt.pts(narrow && !S.allFinal ? d.proj : d.scored) }),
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

/* ── matchups ────────────────────────────────────────────────────────────

   Matchups in the median race's grammar. One row per game, both rosters'
   simulated finishes laid over each other in their owners' colours, each hump
   filled where that draw WON the matchup and faint where it lost -- so the
   filled share of a hump is the Win% beside it, as the median race's is Med%.
   Where the two overlap is where the game is still a game.

   The banked bars sit side by side under the humps, the leader on top. This
   replaced a stacked bar per roster, banked solid and projection ghosted
   (2026-10-26): the ghost said where a roster was headed but not how sure,
   which is the whole question in a close game. Heights are shared within a game (see `simulate()`), not across
   games. */
function matchups(width, t) {
  const narrow = width < 480;
  const rowH = narrow ? 66 : 84;
  const mt = 10, mb = 30;
  const height = S.matchups.length * rowH + mt + mb;
  const sim = S.sim;
  const xMax = Math.max(sim?.xMax ?? 0, d3.max(S.rows, (d) => d.proj) || 1) * 1.02;
  const MR = S.allFinal ? 50 : narrow ? 92 : 134;
  const BAR = 0.19, GAP = 0.04;
  const y1 = (d) => (d.slot === 0 ? BAR + GAP : 0);
  const mid = (d) => y1(d) + BAR / 2;
  const row = { fy: "matchupId" };
  const num = { ...row, x: xMax, y: mid, textAnchor: "end" };

  const svg = Plot.plot({
    ...base(),
    width, height,
    marginLeft: ML, marginRight: MR, marginTop: mt, marginBottom: mb,
    x: { domain: [0, xMax], grid: true, label: "Points →",
         ticks: narrow ? 4 : 8 },
    y: { axis: null, domain: [0, 1.12] },
    fy: { axis: null, domain: S.matchups, padding: 0.14 },
    marks: [
      /* Bars first, humps over them: a trailing roster's hump starts where its
         own bar ends and runs across the leader's, and that overlap is the
         part of the game still to be decided. Drawn the other way round, the
         leader's bar hid it. */
      Plot.rect(S.rows, { ...row, x1: 0, x2: "scored", y1, y2: (d) => y1(d) + BAR,
        fill: (d) => ownerColor(d.abbrev), rx: 2 }),
      // a playoff round: where the first week's points end and this week's begin
      Plot.ruleX(S.rows.filter((d) => d.prior > 0), { ...row, x: "prior",
        y1, y2: (d) => y1(d) + BAR, stroke: t.surface, strokeWidth: 2 }),
      ...(sim ? [
        Plot.areaY(sim.h2hHist, {
          ...row, x: "x", y1: "lo", y2: (d) => d.lo + d.h,
          z: (d) => `${d.abbrev}-${d.kind}`, curve: "basis",
          fill: (d) => ownerColor(d.abbrev),
          fillOpacity: (d) => (d.kind === "hit" ? 0.5 : 0.12),
        }),
        Plot.lineY(sim.h2hHist.filter((d) => d.kind === "hit"), {
          ...row, x: "x", y: "total", z: "abbrev", curve: "basis",
          stroke: (d) => ownerColor(d.abbrev), strokeOpacity: 0.8, strokeWidth: 1.25,
        }),
      ] : []),
      // in the owner's colour: before kickoff the bars are empty, and this is
      // the only thing saying which hump is whose
      Plot.text(S.rows, { ...row, x: 0, y: mid, text: "abbrev", textAnchor: "end",
        dx: -8, fontSize: 11, fontWeight: 700, fill: (d) => ownerColor(d.abbrev) }),
      // on a phone, the projection rather than the score, as in median()
      Plot.text(S.rows, { ...num, dx: 38, fontSize: 11, fontWeight: 700, fill: t.fg,
        text: (d) => fmt.pts(narrow && !S.allFinal ? d.proj : d.scored) }),
      ...(S.allFinal ? [] : [
        ...(narrow ? [] : [Plot.text(S.rows, { ...num, text: (d) => fmt.pts(d.proj),
          dx: 84, fontSize: 10, fill: t.muted })]),
        Plot.text(S.rows, { ...num, text: (d) => (d.opp == null ? "—" : fmt.pct(sim.pWin[d.i])),
          dx: narrow ? 80 : 122, fontSize: 10, fontWeight: 600, fill: t.fg }),
      ]),
      // which bracket game, over the top of its row
      Plot.text(S.rows.filter((d) => d.game && d.slot === 0), { ...row, x: 0, y: 1.12,
        text: (d) => d.game.label, textAnchor: "start", lineAnchor: "top", dx: 2,
        fontSize: 10, fontWeight: 600, fill: t.muted, stroke: t.surface, strokeWidth: 3 }),
      Plot.ruleX([0], { stroke: t.border }),
    ],
  });
  rowLinks(svg, width, MR, (2 * BAR + GAP) / 1.12);
  return svg;
}

/* Every row of the chart opens its game, /matchup/<manager>/, with a box
   round the numbers to say so. This replaced a strip of links under the chart,
   which meant finding the game a second time (2026-12-14). One link a game, to
   the leader's side: the page is the same from either, mirrored. Real SVG
   links rather than a click handler, so a middle click and the keyboard work.
   Appended over the finished chart, as p-standings.js does its cut line --
   nothing in the chart has a tooltip for them to cover.

   `tall` is the share of a row the two bars take up, from the bottom: the
   numbers sit level with them, so a box the height of the row was mostly air
   with its lower edge through the second score. The target takes in the gap
   between rows, so there is nowhere to miss. */
function rowLinks(svg, width, MR, tall) {
  const NS = "http://www.w3.org/2000/svg";
  const band = svg.scale("fy");
  const rect = (cls, x, y, w, h) => {
    const r = document.createElementNS(NS, "rect");
    for (const [k, v] of Object.entries({ class: cls, x, y, width: w, height: h, rx: 8 })) r.setAttribute(k, v);
    return r;
  };
  for (const id of S.matchups) {
    const [a, b] = pairOf(id);
    const y = band.apply(id), h = band.bandwidth, gap = band.step - h;
    const link = document.createElementNS(NS, "a");
    link.setAttribute("class", "row-link");
    link.setAttribute("href", `/matchup/${a.abbrev}/`);
    link.setAttribute("aria-label", b ? `${a.abbrev} v ${b.abbrev}, player by player` : `${a.abbrev}, player by player`);
    link.append(rect("hit", 0, y - gap / 2, width, h + gap),
      rect("box", width - MR - 4, y + h * (1 - tall) - 4, MR + 3, h * tall + 8));
    svg.append(link);
  }
}

/* ── if the projections hold ─────────────────────────────────────────────

   The standings this week would produce, settled two ways.

   Face value needs no model at all: a roster's projection either beats its
   opponent's or it doesn't, and it either lands in the top half of the league
   or it doesn't. Add those two wins to the weeks already in the books and sort.
   (The median column it produces agrees with ESPN's own `bonusWin` flag on the
   same payload -- but it is computed here rather than read, so the table can
   never disagree with the bars above it.)

   By probability is simulated, both games: SIMS finishes of the whole league,
   counted. The median game has no upstream equivalent at all -- ESPN has no
   concept of a game it doesn't know the league plays.

   The matchup game used to be ESPN's own `winProb`, the number FantasyCast
   shows, reported as given. It is still shown, beside ours, but no longer
   used: it is miscalibrated, and in a way that can be reproduced exactly.
   Checked 2026-10-23 against /data/log/ (weeks 5-7, 3,240 snapshots), every
   FantasyCast number is Phi(margin / sigma) with
       sigma = 0.62 x sqrt((R_home^2 + R_away^2) / 2)
   where R is a roster's projected points still to come (log-log slope 0.98,
   tight all afternoon). That is two mistakes, as a thread on it pointed out:
   the spread is LINEAR in what's left -- player spreads added like
   variances should be, and a half-played game assumed to keep half its
   spread rather than ~0.71 of it -- so it is far too wide before kickoff and
   too narrow by Monday night. Against 481 matchups since 2018 its pregame
   sigma is ~59 points where the projected margin actually misses by an SD of
   29, and favourites won more often than it said in every bin. (Averaging
   the two squares where the variance of a difference wants their SUM
   partly cancels the first mistake, which is why it is 2x and not the
   thread's 3x.) The simulation adds misses as variances, with the same-game
   correlations, and shrinks a game in progress as sqrt(left). How a finish
   is drawn is in sim.js, which /matchup/ shares. */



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

  /* Ours drives the table; ESPN's rides along for comparison, as given, and
     is null on a payload from before the updater fetched it. */
  return S.rows.map((d, i) => ({
    ...det[i],
    pWin: d.opp == null ? null : pWin[i],
    espn: d.opp == null ? null : d.winProb,
    pMed: pMed[i],
    // P(+0, +1, +2 wins this week); a settled week is all on the one that happened
    dist: S.sim ? [...S.sim.joint[i]]
      : [0, 1, 2].map((k) => +((det[i].h2h > 0) + (det[i].med > 0) === k)),
  }));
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
      // what each outcome would leave the record at, for the bar's hover
      banked: b, games,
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
  el("proj-note").textContent = "";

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
      { key: "pWin", label: "Win%", num: true,
        help: `Chance of winning the matchup: ${fmt.int(SIMS)} simulated finishes, player by ` +
              "player, from how far ESPN's projections have missed since 2018",
        cell: (r) => r.pWin == null ? "—" : fmt.pct(r.pWin) },
      // muted: a second opinion, and one known to be miscalibrated
      { key: "espn", label: "ESPN", num: true,
        help: "FantasyCast's win probability, as ESPN serves it. Its spread is too wide " +
              "before kickoff and too narrow late in the week",
        cell: (r) => r.espn == null ? "—"
          : `<span style="color:var(--muted)">${fmt.pct(r.espn)}</span>` },
      { key: "pMed", label: "Med%", num: true,
        help: `Chance of clearing the median. ESPN publishes none, so this is ${fmt.int(SIMS)} ` +
              "simulated finishes of the whole league, counted",
        cell: (r) => fmt.pct(r.pMed) },
      { key: "pw", label: "PW", num: true,
        help: "Probable wins: wins banked, plus this week's two games weighed by probability " +
              "rather than rounded. Not xW, which is expected wins on the other pages",
        cell: (r) => r.pw.toFixed(1) },
      /* PW's spread: the chance of +0, +1 and +2 wins this week, as one bar.
         Sorted by +2, then +1, so the top is whoever is likeliest to sweep --
         PW's own column still sorts by the average. */
      { key: "sweep", label: "+0 / +1 / +2", num: true,
        value: (r) => r.dist[2] + r.dist[1] * 1e-3,
        help: "This week's wins, 0, 1 or 2, as simulated together: one big score tends to " +
              "win both games, so +1 is often the least likely. Sorts by the chance of +2",
        cell: pwBar },
    ],
  });
}

/* Three segments, sized by probability, labelled where there is room. Hover
   gives the record each outcome would leave. A bye week has only the median
   game, so its +2 is always empty. */
function pwBar(r) {
  const b = r.banked;
  const seg = (k) => {
    const p = r.dist[k];
    if (k > r.games) return "";
    const rec = fmt.rec(b.w + k, b.l + r.games - k, b.t);
    return `<span class="pw-${k}" style="width:${(100 * p).toFixed(1)}%" ` +
      `title="+${k}: ${rec}, ${fmt.pct(p)}">${p >= 0.18 ? fmt.pct(p) : ""}</span>`;
  };
  return `<span class="pwbar" role="img" aria-label="` +
    `${fmt.pct(r.dist[0])} none, ${fmt.pct(r.dist[1])} one, ${fmt.pct(r.dist[2])} two wins this week">` +
    `${seg(0)}${seg(1)}${seg(2)}</span>`;
}

/* ── chrome ──────────────────────────────────────────────────────────────── */

const note = (cls, html) =>
  `<div class="${cls}" style="margin-bottom:1.5rem">${html}</div>`;

function chrome(status) {
  const po = S.playoff;
  if (status?.season) {
    el("meta").textContent =
      `${status.season} · ` +
      (po ? `round ${po.period - regularWeeks(status)}, week ${po.leg} of ${po.weeks.length}`
        : `week ${status.week}`) +
      (S.allFinal ? " · final" : S.started ? "" : " · not started");
  }

  /* The median race and the projected standings are the regular season's:
     there is no median game in the playoffs and no record to add a week to.
     The bracket they feed is /playoffs/. */
  el("s-median").hidden = el("s-proj").hidden = !!po;
  el("mu-note").hidden = !po;
  if (po) {
    el("mu-note").innerHTML =
      `Each matchup is a round: weeks ${po.weeks.join(" and ")} added together` +
      (po.leg > 1 ? `, week ${po.weeks[0]} already banked to the left of the break in each bar` : "") +
      (po.ahead ? `. Week ${po.ahead.weeks.join(" and ")} is simulated from ` + (po.ahead.projected
        ? "each roster's best lineup by ESPN's projections" : "each team's regular-season scoring") : "") +
      '. No median game in the playoffs; the bracket, and everyone\'s odds of every finish, ' +
      'is on <a href="/playoffs/">Playoffs</a>.';
  }

  el("banner").innerHTML =
    status?.status === "stale"
      ? note("error", `Upstream has been failing since ${status.staleSince ?? "a while ago"}. ` +
          "These numbers are the last good ones, not live.")
    : status?.mode === "offseason"
      ? note("badge", "Offseason — no games to show.")
      : "";
}

/* ── wiring ──────────────────────────────────────────────────────────────── */

async function fetchAll() {
  /* scores.json is the completed weeks, and only the completed weeks -- the
     projected table needs a record to add this week onto, and live.json knows
     nothing before kickoff. */
  const [status, live, scores, standings, players, model, ahead] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
    // the seeds, which name a playoff game
    loadJSON("/data/standings.json", { fresh: true }).catch(() => null),
    // Both optional: without either the simulation draws whole rosters, as it
    // did before there was a players.json. The model is baked, so it is
    // fetched once and cached.
    loadJSON("/data/players.json", { fresh: true }).catch(() => null),
    loadJSON("/archive/projection-error.json").catch(() => null),
    // the weeks still to come, for a playoff round's second
    loadJSON("/data/ahead.json", { fresh: true }).catch(() => null),
  ]);
  return { status, live, scores, standings, players, model, ahead };
}

const charts = [];
let wired = false;

function paint({ status, live, scores, standings, players, model, ahead }) {
  // This page follows the feed on its own, so the masthead stamp should show
  // the feed's age rather than offering a reload for numbers already on screen.
  stampSynced(status);
  if (!absorb({ status, live, players, model, scores, standings, ahead })) {
    el("banner").innerHTML = note("error",
      "No live data yet. The season so far is on " +
      '<a href="/standings/">Standings</a> and <a href="/season/">Season</a>.');
    return status;
  }
  chrome(status);
  if (!S.playoff) projected(scores, status);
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
