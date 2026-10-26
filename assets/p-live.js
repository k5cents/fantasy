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
  matchups: [],   // matchupId order, for the facet domain
  ranked: [],     // teams by projected total, for the median race
  sim: null,      // simulated finishes; null once there is nothing left to draw
  players: null,  // players.json: this week's starters, for the simulation
  model: null,    // /archive/projection-error.json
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

function absorb(live, players, model) {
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

  S.sim = S.allFinal ? null : simulate();

  return true;
}

// room for the abbrev labels, shared so both charts' axes line up
const ML = 52;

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

  return Plot.plot({
    ...base(),
    width, height,
    marginLeft: ML, marginRight: MR, marginTop: mt, marginBottom: mb,
    x: { domain: [0, xMax], grid: true, label: "Points →",
         ticks: narrow ? 4 : 8 },
    y: { axis: null, domain: [0, 1.12] },
    fy: { axis: null, domain: S.matchups, padding: 0.14 },
    marks: [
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
      Plot.rect(S.rows, { ...row, x1: 0, x2: "scored", y1, y2: (d) => y1(d) + BAR,
        fill: (d) => ownerColor(d.abbrev), rx: 2 }),
      // in the owner's colour: before kickoff the bars are empty, and this is
      // the only thing saying which hump is whose
      Plot.text(S.rows, { ...row, x: 0, y: mid, text: "abbrev", textAnchor: "end",
        dx: -8, fontSize: 11, fontWeight: 700, fill: (d) => ownerColor(d.abbrev) }),
      Plot.text(S.rows, { ...num, text: (d) => fmt.pts(d.scored), dx: 38,
        fontSize: 11, fontWeight: 700, fill: t.fg }),
      ...(S.allFinal ? [] : [
        ...(narrow ? [] : [Plot.text(S.rows, { ...num, text: (d) => fmt.pts(d.proj),
          dx: 84, fontSize: 10, fill: t.muted })]),
        Plot.text(S.rows, { ...num, text: (d) => (d.opp == null ? "—" : fmt.pct(sim.pWin[d.i])),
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
   correlations, and shrinks a game in progress as sqrt(left). */

const SIMS = 20000;
const SEED = 0x6aa5;   // fixed, so identical data never reshuffles the numbers

/* ── drawing a finish, player by player ──────────────────────────────────

   Every starter with football left is drawn on his own, from how far players
   like him have actually missed ESPN's number: /archive/projection-error.json
   is every start in the league since 2018 -- about 11,000 -- as the quantiles
   of (scored - projected), by position and by how much was projected
   (R/bake-projection-error.R). Nothing here picks a distribution. The misses
   are centred, so the middle of a roster's hump is the projection printed
   beside it; what the archive supplies is the width and the shape, which is a
   defence missing by 1.4x its projection where a quarterback misses by 0.4x.

   Players in the same NFL game are drawn together. A quarterback and his
   receiver beat their numbers on the same afternoons (+0.33), a defence does
   it at the other quarterback's expense (-0.31), and that is what widens a
   stacked roster and moves two managers' scores at once. The bake measures it
   per pair of positions, for teammates and for opponents; here each game
   becomes one correlated draw of normals, and a player's normal is read
   straight off his bucket's quantiles, which were stored on a z grid for
   exactly that. Different games are independent, and the archive says they
   are: +0.000 across 37,000 pairs.

   The one assumption left is a game in progress. The archive knows where a
   player started and where he finished, nothing of the route, so a player with
   the share `left` of his game to go keeps a Beta(k*left, k*(1-left)) slice of
   a full-game draw: the mean ESPN itself uses (projection x share left), with
   a spread that shrinks as sqrt(left) the way a steady trickle of points
   would. `k` is how evenly his position's points arrive. It is the right kind
   of guess and still a guess -- /data/log/ has been recording the afternoons
   it could be checked against since 2026-10-05.

   Returns null, for the roster-level fallback below, unless players.json
   agrees with the scoreboard it is about to be added to: every roster's
   projection x share left has to come within TOLERANCE of what live.json says
   that roster has left. ESPN's own live projection is that same sum, so in
   step they match to the second decimal, and out of step -- a stale file, a
   lineup change between the two fetches, a clock the scoreboard never served
   -- they don't. */

const TOLERANCE = 2.5;

function playerDraws(lcg) {
  const model = S.model, players = S.players;
  if (!model?.pos?.ALL || !Array.isArray(players) || !players.length) return null;

  const index = new Map(S.rows.map((d, i) => [d.abbrev, i]));
  const expect = new Float64Array(S.rows.length);
  const live = [];
  for (const p of players) {
    const team = index.get(p.abbrev);
    if (team === undefined || p.left == null) return null;
    const proj = +p.proj || 0;
    expect[team] += proj * p.left;
    if (p.left > 0 && proj > 0) live.push({ ...p, team, proj });
  }
  const off = d3.max(S.rows, (d, i) => Math.abs(d.remaining - expect[i]));
  if (off > TOLERANCE) {
    console.info(`players.json is ${off.toFixed(1)} points out of step; simulating whole rosters`);
    return null;
  }

  const z0 = model.z[0], dz = model.z[1] - model.z[0], top = model.z.length - 1;
  const normal = d3.randomNormal.source(lcg)(0, 1);

  for (const p of live) {
    const fit = model.pos[p.pos] ?? model.pos.ALL;
    const b = fit.buckets[d3.bisectRight(fit.cuts, p.proj)];
    p.q = b.q;
    /* A bucket's misses are in points, and the lowest bucket runs down to
       players projected for almost nothing: handed a typical bucket-mate's
       bad day, a receiver projected 2 would finish on minus 5. So below the
       bucket's own average the misses scale down with the projection. Not
       for a defence, whose spread is the same 7 points whatever it was
       projected and whose scores really do go negative. */
    p.scale = p.pos === "DST" ? 1 : Math.min(1, p.proj / b.proj);
    p.share = p.left < 1
      ? d3.randomBeta.source(lcg)(b.k * p.left, b.k * (1 - p.left)) : null;
  }

  /* One block per NFL game, each with the Cholesky factor of its players'
     correlation matrix. The matrix is assembled pair by pair from separately
     estimated numbers, which nothing guarantees is positive definite; when it
     isn't, every correlation in the block is eased toward zero until it is. */
  const rho = (a, b) => {
    const key = a.pos <= b.pos ? `${a.pos}|${b.pos}` : `${b.pos}|${a.pos}`;
    return (a.proTeam === b.proTeam ? model.rho?.team : model.rho?.opp)?.[key] ?? 0;
  };
  const blocks = d3.groups(live, (p) => p.gameId ?? `solo-${p.playerId}`).map(([, ps]) => {
    const m = ps.length;
    for (let ease = 1; ; ease *= 0.9) {
      const L = cholesky(m, (i, j) => (i === j ? 1 : ease * rho(ps[i], ps[j])));
      if (L) return { ps, m, L, e: new Float64Array(m) };
    }
  });

  return (fin) => {
    for (let i = 0; i < fin.length; i++) fin[i] = S.rows[i].scored;
    for (const { ps, m, L, e } of blocks) {
      for (let i = 0; i < m; i++) e[i] = normal();
      for (let i = 0; i < m; i++) {
        let z = 0;
        for (let j = 0; j <= i; j++) z += L[i * m + j] * e[j];
        const p = ps[i];
        const at = Math.min(top, Math.max(0, (z - z0) / dz));
        const lo = Math.min(top - 1, Math.floor(at));
        const miss = p.q[lo] + (p.q[lo + 1] - p.q[lo]) * (at - lo);
        const game = p.proj + miss * p.scale;
        fin[p.team] += p.share ? game * p.share() : game;
      }
    }
  };
}

/* Lower-triangular L with L L' = the matrix `at(i, j)`, row-major, or null if
   it is not positive definite. */
function cholesky(m, at) {
  const L = new Float64Array(m * m);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = at(i, j);
      for (let k = 0; k < j; k++) sum -= L[i * m + k] * L[j * m + k];
      if (i === j) {
        if (sum < 1e-6) return null;
        L[i * m + i] = Math.sqrt(sum);
      } else L[i * m + j] = sum / L[j * m + j];
    }
  }
  return L;
}

/* ── drawing a finish, roster by roster ──────────────────────────────────

   What the page did before players.json existed, and still does without it:
   each roster's remaining points from a gamma with its projected remainder as
   the mean -- gamma because points can't go negative and the upside tail is
   the longer one -- and SPREAD as the relative spread per starter still to
   come, which works out to a shape of toPlay/SPREAD² whatever the projection.

   SPREAD was a guess at 0.7 until the archive could be asked: 1,135 full
   rosters since 2018 missed their projection by 21.1 points on 96.3, which is
   0.66 a starter. It is still one number for every position, every roster
   drawn independently, and `toPlay` counting only starters whose game has yet
   to KICK OFF -- so a roster with players mid-game reads zero and falls back
   to a single chunk, the widest this gets. All three are what the player-level
   draw above exists to fix. */

const SPREAD = 0.66;

function rosterDraws(lcg) {
  const draw = S.rows.map((d) => {
    if (d.remaining < 0.01) return null;          // finished: no spread to give
    const chunks = Math.max(d.toPlay, 1);
    return d3.randomGamma.source(lcg)(chunks / SPREAD ** 2,
                                      SPREAD ** 2 * d.remaining / chunks);
  });
  return (fin) => {
    for (let i = 0; i < fin.length; i++) fin[i] = S.rows[i].scored + (draw[i] ? draw[i]() : 0);
  };
}

/* Finishes are counted into BIN-point buckets as they are drawn, split by
   whether that draw cleared the median, rather than kept: the chart wants a
   shape, and 200,000 floats a minute is a lot to hold for one. */
const BIN = 2, BINS = 200;

function simulate() {
  const n = S.rows.length, cut = cutOf(n);
  const index = new Map(S.rows.map((d, i) => [d.abbrev, i]));
  const opp = S.rows.map((d) => index.get(d.opp) ?? -1);

  const lcg = d3.randomLcg(SEED);
  const byPlayer = playerDraws(lcg);
  const fill = byPlayer ?? rosterDraws(lcg);

  const pWin = new Float64Array(n), pMed = new Float64Array(n);
  /* This week's wins counted together, 0, 1 or 2, per team. Not the product of
     pWin and pMed: one big score wins both games and one dud loses both, so the
     two run 0.4-0.6 correlated across the league (week 7, 2026) and +1 is the
     LEAST likely outcome for most rosters -- independence would have put
     CART's +1 at 49% when the draws said 23%. */
  const joint = S.rows.map(() => new Float64Array(3));
  const hit = S.rows.map(() => new Uint32Array(BINS));
  const miss = S.rows.map(() => new Uint32Array(BINS));
  // the same finishes again, split by the matchup instead of the median
  const won = S.rows.map(() => new Uint32Array(BINS));
  const lost = S.rows.map(() => new Uint32Array(BINS));
  const lines = new Float64Array(SIMS);
  const fin = new Float64Array(n);

  for (let s = 0; s < SIMS; s++) {
    fill(fin);
    lines[s] = lineOf(fin);
    for (let i = 0; i < n; i++) {
      let above = 0;
      for (let j = 0; j < n; j++) if (fin[j] > fin[i]) above++;
      // a defence can take a roster below zero, which is not a bucket
      const bin = Math.max(0, Math.min(BINS - 1, Math.floor(fin[i] / BIN)));
      const med = above < cut, h2h = opp[i] >= 0 && fin[i] > fin[opp[i]];
      if (med) { pMed[i]++; hit[i][bin]++; } else miss[i][bin]++;
      if (h2h) { pWin[i]++; won[i][bin]++; } else lost[i][bin]++;
      joint[i][med + h2h]++;
    }
  }
  for (let i = 0; i < n; i++) {
    pWin[i] /= SIMS; pMed[i] /= SIMS;
    for (let k = 0; k < 3; k++) joint[i][k] /= SIMS;
  }

  /* Long form for the chart, one hit and one miss row per bucket, trimmed to
     the middle 99% so one roster's best-case Monday night doesn't set the
     axis for everybody. The hump starts at the end of the banked bar, or
     below it where the draws go there: a finish is usually above the score,
     but a defence still on the field can take points back. */
  const total = hit.map((h, i) => h.map((v, b) => v + miss[i][b]));
  const peak = total.map((t) => d3.max(t));
  const { hist, xMax } = humps(hit, miss, total, (i) => peak[i]);

  /* The matchup humps are drawn over each other, so within a game they share
     one height scale: both are SIMS finishes, and a narrower hump standing
     taller is the honest picture of a roster with less left to decide. But a
     roster down to its kicker is a spike that would flatten its opponent into
     the axis, so neither hump is drawn under a third of its own peak. */
  const { hist: h2hHist } = humps(won, lost, total, (i) =>
    Math.min(Math.max(peak[i], opp[i] >= 0 ? peak[opp[i]] : 0), 3 * peak[i]));

  lines.sort();
  const line = [0.1, 0.5, 0.9].map((q) => d3.quantileSorted(lines, q));

  return { pWin, pMed, joint, opp, hist, h2hHist, line, xMax, byPlayer: !!byPlayer };
}

/* Long form for a chart: one `hit` and one `miss` row per bucket per roster,
   heights over `denom(i)`, trimmed to the middle 99% so one roster's best-case
   Monday night doesn't set the axis for everybody. The hump starts at the end
   of the banked bar, or below it where the draws go there: a finish is usually
   above the score, but a defence still on the field can take points back. */
function humps(hit, miss, total, denom) {
  const hist = [];
  let xMax = 0;
  S.rows.forEach((d, i) => {
    if (d.remaining < 0.01) return;
    const t = total[i], k = denom(i);
    let seen = 0, first = 0, last = 0;
    while (seen + t[first] < SIMS * 0.005) seen += t[first++];
    for (seen = 0; seen < SIMS * 0.995;) seen += t[last++];
    const from = Math.min(first, Math.floor(d.scored / BIN));
    const start = Math.min(d.scored, from * BIN);
    const base = { abbrev: d.abbrev, matchupId: d.matchupId };
    for (const kind of ["hit", "miss"]) hist.push({ ...base, kind, x: start, h: 0, lo: 0, total: 0 });
    for (let b = from; b < last; b++) {
      const x = Math.max((b + 0.5) * BIN, start);
      // `lo` is where the band starts when stacked by hand, which the matchup
      // chart has to do: Plot's own stack would pile one roster on the other
      const h = hit[i][b] / k;
      hist.push({ ...base, kind: "hit", x, h, lo: 0, total: t[b] / k });
      hist.push({ ...base, kind: "miss", x, h: miss[i][b] / k, lo: h, total: t[b] / k });
    }
    xMax = Math.max(xMax, last * BIN);
  });
  return { hist, xMax };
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
  const through = weeksThrough(status, scores);
  const sofar = through
    ? `the ${through} completed week${through === 1 ? "" : "s"} plus this one`
    : "this week alone, nothing else being in the books yet";

  el("proj-note").innerHTML = S.allFinal
    ? `Every roster is finished, so nothing here is a projection any more &mdash; ${sofar}, settled.`
    : "Each week is worth two wins, the matchup and the median. " +
      `<strong>Record</strong> takes ${sofar} at face value: every roster scores its projection. ` +
      `<strong>Win%</strong> and <strong>Med%</strong> are ${fmt.int(SIMS)} simulated finishes ` +
      "of the whole league. <strong>ESPN</strong> is FantasyCast's number for the matchup, for " +
      "comparison: it sets its spread in proportion to the points left rather than their square " +
      "root, so it undersells the favourite before kickoff and oversells them late. " +
      "<strong>PW</strong> adds both of our games onto the wins already banked, and the bar " +
      "beside it is how this week's two could land: none, one or both.";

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

  el("matchups-note").innerHTML = S.allFinal
    ? "Every roster is finished: the bars are the final scores."
    : "Bars are points banked. Each game's two rosters are drawn over each other as " +
      `${fmt.int(SIMS)} simulated finishes apiece, <strong>filled</strong> where the finish won ` +
      "the matchup and faint where it lost, so the filled share is the Win% on the right. Where " +
      "the humps overlap, the game is still open.";

  el("median-note").innerHTML = S.allFinal
    ? "The dashed line is the week's median; the bars past it took the second win."
    : `Bars are points banked. Each hump is ${fmt.int(SIMS)} simulated finishes for that roster, ` +
      "<strong>filled</strong> where the finish cleared the median and faint where it didn't, so the " +
      "filled share is the percentage on the right. The median is itself still moving: the band is " +
      "where it lands four times in five. " +
      (S.sim?.byPlayer
        ? "Each starter still to play is drawn from how far players at his position and projection " +
          `have missed ESPN's number since ${S.model.seasons[0]}, and players in the same NFL game ` +
          "move together as they have. How a game in progress splits is still an assumption."
        : "Player-level data is unavailable, so rosters are drawn whole: the widths are measured " +
          "across the league, but not by position.");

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
  const [status, live, scores, players, model] = await Promise.all([
    loadJSON("/data/status.json", { fresh: true }).catch(() => null),
    loadJSON("/data/live.json", { fresh: true }).catch(() => null),
    loadJSON("/data/scores.json", { fresh: true }).catch(() => null),
    // Both optional: without either the simulation draws whole rosters, as it
    // did before there was a players.json. The model is baked, so it is
    // fetched once and cached.
    loadJSON("/data/players.json", { fresh: true }).catch(() => null),
    loadJSON("/archive/projection-error.json").catch(() => null),
  ]);
  return { status, live, scores, players, model };
}

const charts = [];
let wired = false;

function paint({ status, live, scores, players, model }) {
  // This page follows the feed on its own, so the masthead stamp should show
  // the feed's age rather than offering a reload for numbers already on screen.
  stampSynced(status);
  if (!absorb(live, players, model)) {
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
