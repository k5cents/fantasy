/* The week's simulation: every roster's finish drawn player by player.

   Shared by /live/, which draws the whole league from it, and /matchup/,
   which wants the same draws for one game and the players inside them. It
   lived in p-live.js until 2026-12-04; nothing about how a finish is drawn
   changed in the move, only that the rosters are handed in rather than read
   off that page's state.

   R/fantasycast-sim.cjs is a COPY of playerDraws() for scoring this against
   ESPN -- a change to how a player is drawn has to be made there too. */

const d3 = globalThis.d3;

/* How many teams clear the median. With an even league the line falls between
   the two middle scores, so exactly half of them do; with an odd one the
   middle team is ON the line and takes the loss. Same rule as
   `seasonRecords()`, which settles the completed weeks. */
export const cutOf = (n) => Math.floor(n / 2);

/* Where the median line falls among one set of finishes: between the two
   middle scores of an even league, ON the middle team of an odd one -- the
   score a roster has to beat, by the same rule as `cutOf()`. */
export function lineOf(scores) {
  const n = scores.length, cut = cutOf(n);
  const s = Float64Array.from(scores).sort();
  return n % 2 ? s[n - cut - 1] : (s[n - cut] + s[n - cut - 1]) / 2;
}

export const SIMS = 20000;
export const SEED = 0x6aa5;   // fixed, so identical data never reshuffles the numbers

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
   -- they don't.

   Except a defence mid-game. ESPN's live projection for one is NOT projection
   x share left: on 2026-12-06 every roster with a defence on the field was
   1.9-3.5 points under that sum and every roster without one matched to 0.01,
   so the check threw the whole league onto the roster-level fallback every
   Sunday afternoon (KIER's hump ran to 247 on 106 projected). Defence points
   come in points-allowed tiers, not a trickle, and ESPN appears to have
   already marked the defence down for what it has given up. Its figure sat
   between 0 and ours in all four cases, so that much is forgiven: each
   in-game defence lets its roster come in under the sum by up to its own
   projection x share left, never over it. The draw still centres on ours. */

const TOLERANCE = 2.5;

function playerDraws(rows, players, model, lcg, { sims, trust, keep }) {
  if (!model?.pos?.ALL || !Array.isArray(players) || !players.length) return null;

  const index = new Map(rows.map((d, i) => [d.abbrev, i]));
  const expect = new Float64Array(rows.length);
  const slack = new Float64Array(rows.length);   // in-game defences, see above
  const live = [];
  for (const p of players) {
    // players.json has carried the bench since 2026-12-04, for /matchup/
    if (p.slot === "BE") continue;
    const team = index.get(p.abbrev);
    if (team === undefined || p.left == null) return null;
    const proj = +p.proj || 0;
    expect[team] += proj * p.left;
    if (p.pos === "DST" && p.left > 0 && p.left < 1) slack[team] += Math.max(0, proj * p.left);
    if (p.left > 0 && proj > 0) live.push({ ...p, team, proj });
  }
  /* `trust` is for a replay from /data/log/, where the rosters and the totals
     are the same pass by construction and there is no second file to be out
     of step with. */
  const off = trust ? 0 : d3.max(rows, (d, i) => {
    const diff = d.remaining - expect[i];
    return diff > 0 ? diff : Math.max(0, -diff - slack[i]);
  });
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
    // every draw of the points he has still to come, for whoever asked
    p.out = keep?.(p) ? new Float32Array(sims) : null;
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

  const fill = (fin, s) => {
    for (let i = 0; i < fin.length; i++) fin[i] = rows[i].scored;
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
        const add = p.share ? game * p.share() : game;
        fin[p.team] += add;
        if (p.out) p.out[s] = add;
      }
    }
  };
  fill.live = live;
  return fill;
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
   drawn independently, and the chunks are starters with any of their game
   left. They were `toPlay` until 2026-12-06, but that counts only starters
   whose game has yet to KICK OFF: at 1:53 that Sunday KIER had 86 points to
   come from nine starters and `toPlay` said two, a 47% spread that drew a
   finish of 247 one time in 200. players.json's `left` is the right count;
   `toPlay` is kept for when it is missing. */

const SPREAD = 0.66;

function rosterDraws(rows, players, lcg) {
  const going = new Map();
  if (Array.isArray(players)) {
    for (const p of players) {
      if (p.slot === "BE" || !(p.left > 0) || !(+p.proj > 0)) continue;
      going.set(p.abbrev, (going.get(p.abbrev) ?? 0) + 1);
    }
  }
  const draw = rows.map((d) => {
    if (d.remaining < 0.01) return null;          // finished: no spread to give
    const chunks = Math.max(going.get(d.abbrev) ?? d.toPlay, 1);
    return d3.randomGamma.source(lcg)(chunks / SPREAD ** 2,
                                      SPREAD ** 2 * d.remaining / chunks);
  });
  return (fin) => {
    for (let i = 0; i < fin.length; i++) fin[i] = rows[i].scored + (draw[i] ? draw[i]() : 0);
  };
}

/* ── a week nobody has played yet ────────────────────────────────────────

   A playoff round is two NFL weeks added, so during its first the second has
   to be drawn too. /playoffs/ always did; /live/ and /matchup/ stopped at the
   end of the week in play until 2026-12-14, and read 100% on a lead with a
   whole week to come while the bracket said 85%. All three draw it here now,
   from the same seed, so they cannot disagree.

   From ahead.json where it has the week: the best lineup each roster could
   field by ESPN's projections (updater/ahead.R), drawn player by player like
   any other. The misses are the archive's pre-game ones, so a number ESPN
   gave a week early is treated as being as good as one given at kickoff --
   which makes these draws a little narrower than they should be.

   Without it, from the team model: a normal around each team's
   regular-season average, with the league's week-to-week spread around a
   team's own average. The average is shrunk toward the league's by how much
   of the spread between teams is real rather than thirteen weeks of luck --
   the share left after taking off what sd²/weeks of noise alone would give.
   It knows nothing of injuries or who is hot. This was the bracket's only
   model until 2026-12-14. `reg` is the settled regular season's scores; with
   none, every team gets the same flat guess, which in a matchup is only a
   spread. */
function teamModel(reg) {
  const by = d3.group(reg, (d) => d.abbrev);
  const lg = d3.mean(reg, (d) => d.points) ?? 100;
  const means = new Map([...by].map(([a, v]) => [a, d3.mean(v, (d) => d.points)]));
  const sd = d3.deviation(reg, (d) => d.points - means.get(d.abbrev)) ?? 25;
  const weeks = d3.mean([...by.values()], (v) => v.length) || 1;
  const vObs = d3.variance([...means.values()]) ?? 0;
  const k = vObs > 0 ? Math.max(0, vObs - (sd * sd) / weeks) / vObs : 0;
  return { sd, mu: (a) => lg + k * ((means.get(a) ?? lg) - lg) };
}

/* Every team's score in NFL week `week`: { draws: abbrev -> SIMS scores,
   mean: abbrev -> points, projected, key }. `projected` says which model it
   was. Sorted, and seeded by the week alone, so the answer is the same
   whichever page asks and in whatever order it holds the teams; remembered,
   because the polls come every minute and the projections every few hours. */
const aheadMemo = new Map();
export function aheadDraws(week, abbrevs, { ahead, reg, model }) {
  const teams = [...abbrevs].sort();
  const ps = (Array.isArray(ahead) ? ahead : []).filter((p) => p.week === week && teams.includes(p.abbrev));
  const key = JSON.stringify([week, teams, ps, !!model, ps.length ? 0 : (reg ?? []).map((d) => d.points)]);
  const was = aheadMemo.get(week);
  if (was?.key === key) return was;

  const lcg = d3.randomLcg(SEED + week);
  const draws = new Map(teams.map((a) => [a, new Float32Array(SIMS)]));
  let mean = d3.rollup(ps, (v) => d3.sum(v, (p) => +p.proj || 0), (p) => p.abbrev);
  // a file with a roster missing is no use: that team would score nothing
  const fill = teams.every((a) => mean.get(a) > 0)
    ? playerDraws(teams.map((abbrev) => ({ abbrev, scored: 0 })), ps, model, lcg, { sims: SIMS, trust: true })
    : null;
  if (fill) {
    const fin = new Float64Array(teams.length), out = teams.map((a) => draws.get(a));
    for (let s = 0; s < SIMS; s++) {
      fill(fin, s);
      for (let i = 0; i < fin.length; i++) out[i][s] = fin[i];
    }
  } else {
    const tm = teamModel(reg ?? []), normal = d3.randomNormal.source(lcg)(0, 1);
    mean = new Map(teams.map((a) => [a, tm.mu(a)]));
    for (const [a, out] of draws) for (let s = 0; s < SIMS; s++) out[s] = mean.get(a) + tm.sd * normal();
  }
  const got = { key, draws, mean, projected: !!fill };
  aheadMemo.set(week, got);
  return got;
}

/* The rest of a playoff round, for a page showing one matchup: puts the weeks
   after this one onto each row as `ahead` (points expected) and `aheadFins`
   (the draws), which simulate() adds to the week's own. `remaining` stays this
   week's alone, because it is what players.json is checked against. Returns
   { weeks, projected, key }, or null in a round's last week. */
export function addAhead(rows, weeks, data) {
  if (!weeks.length) return null;
  const got = weeks.map((w) => aheadDraws(w, rows.map((d) => d.abbrev), data));
  for (const d of rows) {
    d.ahead = d3.sum(got, (g) => g.mean.get(d.abbrev));
    d.aheadFins = got.map((g) => g.draws.get(d.abbrev));
  }
  return { weeks, projected: got.every((g) => g.projected), key: got.map((g) => g.key).join() };
}

/* Finishes are counted into BIN-point buckets as they are drawn, split by
   whether that draw cleared the median, rather than kept: the chart wants a
   shape, and 200,000 floats a minute is a lot to hold for one. */
const BIN = 2, BINS = 200;

/* `rows` is one per roster: abbrev, opp, matchupId, scored, remaining, toPlay,
   and from addAhead() the playoff round's weeks still to come.
   `players` and `model` are players.json and /archive/projection-error.json,
   either of which may be missing.

   Options, all for /matchup/: `sims` for a cheaper run, `trust` to skip the
   reconciliation (see playerDraws), `keep` to hold on to every draw of the
   players it picks, `fins` -- row indexes -- to hold on to those rosters'
   finishes draw by draw, and `seed` to draw a later week as aheadDraws() does.
   /live/ passes none and gets what it always did. */
export function simulate(rows, players, model, { sims = SIMS, trust = false, keep = null, fins = [], seed = SEED } = {}) {
  const n = rows.length, cut = cutOf(n);
  const index = new Map(rows.map((d, i) => [d.abbrev, i]));
  const opp = rows.map((d) => index.get(d.opp) ?? -1);

  const lcg = d3.randomLcg(seed);
  const byPlayer = playerDraws(rows, players, model, lcg, { sims, trust, keep });
  const fill = byPlayer ?? rosterDraws(rows, players, lcg);
  const kept = new Map(fins.map((i) => [i, new Float32Array(sims)]));

  const pWin = new Float64Array(n), pMed = new Float64Array(n);
  /* This week's wins counted together, 0, 1 or 2, per team. Not the product of
     pWin and pMed: one big score wins both games and one dud loses both, so the
     two run 0.4-0.6 correlated across the league (week 7, 2026) and +1 is the
     LEAST likely outcome for most rosters -- independence would have put
     CART's +1 at 49% when the draws said 23%. */
  const joint = rows.map(() => new Float64Array(3));
  const hit = rows.map(() => new Uint32Array(BINS));
  const miss = rows.map(() => new Uint32Array(BINS));
  // the same finishes again, split by the matchup instead of the median
  const won = rows.map(() => new Uint32Array(BINS));
  const lost = rows.map(() => new Uint32Array(BINS));
  const lines = new Float64Array(sims);
  const fin = new Float64Array(n);

  for (let s = 0; s < sims; s++) {
    fill(fin, s);
    for (let i = 0; i < n; i++) for (const a of rows[i].aheadFins ?? []) fin[i] += a[s];
    lines[s] = lineOf(fin);
    for (const [i, out] of kept) out[s] = fin[i];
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
    pWin[i] /= sims; pMed[i] /= sims;
    for (let k = 0; k < 3; k++) joint[i][k] /= sims;
  }

  /* Long form for the chart, one hit and one miss row per bucket, trimmed to
     the middle 99% so one roster's best-case Monday night doesn't set the
     axis for everybody. The hump starts at the end of the banked bar, or
     below it where the draws go there: a finish is usually above the score,
     but a defence still on the field can take points back. */
  const total = hit.map((h, i) => h.map((v, b) => v + miss[i][b]));
  const peak = total.map((t) => d3.max(t));
  const { hist, xMax } = humps(rows, sims, hit, miss, total, (i) => peak[i]);

  /* The matchup humps are drawn over each other, so within a game they share
     one height scale: both are SIMS finishes, and a narrower hump standing
     taller is the honest picture of a roster with less left to decide. But a
     roster down to its kicker is a spike that would flatten its opponent into
     the axis, so neither hump is drawn under a third of its own peak. */
  const { hist: h2hHist } = humps(rows, sims, won, lost, total, (i) =>
    Math.min(Math.max(peak[i], opp[i] >= 0 ? peak[opp[i]] : 0), 3 * peak[i]));

  lines.sort();
  const line = [0.1, 0.5, 0.9].map((q) => d3.quantileSorted(lines, q));

  return { pWin, pMed, joint, opp, hist, h2hHist, line, xMax, byPlayer: !!byPlayer,
           live: byPlayer?.live ?? [], fins: kept, sims };
}

/* Long form for a chart: one `hit` and one `miss` row per bucket per roster,
   heights over `denom(i)`, trimmed to the middle 99% so one roster's best-case
   Monday night doesn't set the axis for everybody. The hump starts at the end
   of the banked bar, or below it where the draws go there: a finish is usually
   above the score, but a defence still on the field can take points back. */
function humps(rows, sims, hit, miss, total, denom) {
  const hist = [];
  let xMax = 0;
  rows.forEach((d, i) => {
    if (d.remaining < 0.01 && !d.aheadFins) return;
    const t = total[i], k = denom(i);
    let seen = 0, first = 0, last = 0;
    while (seen + t[first] < sims * 0.005) seen += t[first++];
    for (seen = 0; seen < sims * 0.995;) seen += t[last++];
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
