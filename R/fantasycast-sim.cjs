// Both win probabilities for every archived matchup at four checkpoints, for
// R/fantasycast.R, which writes the input and reads the output.
//
//   node R/fantasycast-sim.cjs <matchups.json> <espn-constants.json> <out.json>
//
// Checkpoint 0 is before kickoff; 1-3 come after the early games, after the
// late games, and with only Monday left. At each one a starter is finished
// (`done[c - 1]`) and counts what he scored, or has not started and is drawn.
// Nobody is mid-game at a checkpoint, which is the point: neither model needs
// an assumption about how a game in progress splits.
//
// Ours is the /live/ draw, copied from playerDraws() in assets/sim.js (it was
// in p-live.js until 2026-12-04) with the game-in-progress Beta slice left
// out, since nothing here is in progress. It is a COPY: a change to how
// sim.js draws a player has to be made here too, or this scores a model the
// site no longer runs. Node rather than R so
// the arithmetic is the page's own, d3's LCG and normal included.
//
// ESPN's is its formula, Phi(margin / sqrt((U_home^2 + U_away^2) / 2)), with
// U = sum over unstarted players of k[pos] x projection -- exact between
// games, given the per-position k fitted from the in-game log.

const fs = require("fs"), path = require("path");
const [,, inFile, kFile, outFile] = process.argv;
const repo = path.join(__dirname, "..");
const d3 = require(path.join(repo, "static/lib/d3.min.js"));
const model = JSON.parse(fs.readFileSync(path.join(repo, "static/archive/projection-error.json")));
const games = JSON.parse(fs.readFileSync(inFile));
const KP = JSON.parse(fs.readFileSync(kFile));

const SIMS = 20000, SEED = 0x6aa5;   // as p-live.js

function cholesky(m, at) {
  const L = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j <= i; j++) {
    let sum = at(i, j);
    for (let k = 0; k < j; k++) sum -= L[i * m + k] * L[j * m + k];
    if (i === j) { if (sum < 1e-6) return null; L[i * m + i] = Math.sqrt(sum); }
    else L[i * m + j] = sum / L[j * m + j];
  }
  return L;
}
const rho = (a, b) => {
  const key = a.pos <= b.pos ? `${a.pos}|${b.pos}` : `${b.pos}|${a.pos}`;
  return (a.proTeam === b.proTeam ? model.rho?.team : model.rho?.opp)?.[key] ?? 0;
};
// Abramowitz-Stegun 7.1.26, |error| < 1.5e-7: plenty for a probability
const erf = (x) => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
};
const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

const z0 = model.z[0], dz = model.z[1] - model.z[0], top = model.z.length - 1;
const lcg = d3.randomLcg(SEED), normal = d3.randomNormal.source(lcg)(0, 1);
const out = [];

for (const g of games) for (let c = 0; c < 4; c++) {
  const done = (p) => c > 0 && p.done[c - 1];
  const banked = [0, 0], M = [0, 0], U = [0, 0], left = [0, 0], live = [];
  ["home", "away"].forEach((side, team) => {
    for (const p of g[side].players) {
      if (done(p)) { banked[team] += p.actual; M[team] += p.actual; continue; }
      M[team] += p.proj;
      // p-live.js draws only starters projected above zero, so ESPN's sum does the same
      if (!(p.proj > 0) || !p.pos) continue;
      U[team] += KP[p.pos] * p.proj;
      left[team]++;
      const fit = model.pos[p.pos] ?? model.pos.ALL;
      const b = fit.buckets[d3.bisectRight(fit.cuts, p.proj)];
      live.push({ ...p, team, q: b.q, scale: p.pos === "DST" ? 1 : Math.min(1, p.proj / b.proj) });
    }
  });
  const row = { season: g.season, week: g.week, id: g.id, c, dM: M[0] - M[1],
                left: left[0] + left[1], rem: (M[0] - banked[0] + M[1] - banked[1]) / 2,
                margin: g.home.actual - g.away.actual, won: g.home.actual > g.away.actual };
  if (!live.length) {          // nothing left to play: settled, not a prediction
    out.push({ ...row, decided: true, p_espn: +(banked[0] > banked[1]), p_sim: +(banked[0] > banked[1]) });
    continue;
  }
  const sE = Math.sqrt((U[0] ** 2 + U[1] ** 2) / 2);
  const blocks = d3.groups(live, (p) => p.gameId ?? `solo-${p.playerId}-${p.team}`).map(([, ps]) => {
    const m = ps.length;
    for (let ease = 1; ; ease *= 0.9) {
      const L = cholesky(m, (i, j) => (i === j ? 1 : ease * rho(ps[i], ps[j])));
      if (L) return { ps, m, L, e: new Float64Array(m) };
    }
  });
  const base = [0, 1].map((t) => M[t] - d3.sum(live.filter((p) => p.team === t), (p) => p.proj));
  let win = 0, s1 = 0, s2 = 0;
  for (let s = 0; s < SIMS; s++) {
    const fin = [base[0], base[1]];
    for (const { ps, m, L, e } of blocks) {
      for (let i = 0; i < m; i++) e[i] = normal();
      for (let i = 0; i < m; i++) {
        let z = 0;
        for (let j = 0; j <= i; j++) z += L[i * m + j] * e[j];
        const p = ps[i];
        const at = Math.min(top, Math.max(0, (z - z0) / dz));
        const lo = Math.min(top - 1, Math.floor(at));
        fin[p.team] += p.proj + (p.q[lo] + (p.q[lo + 1] - p.q[lo]) * (at - lo)) * p.scale;
      }
    }
    const d = fin[0] - fin[1];
    if (d > 0) win++;
    s1 += d; s2 += d * d;
  }
  out.push({ ...row, decided: false,
             p_espn: sE > 0 ? Phi(row.dM / sE) : +(row.dM > 0), sd_espn: sE,
             p_sim: win / SIMS, sd_sim: Math.sqrt(s2 / SIMS - (s1 / SIMS) ** 2) });
}
fs.writeFileSync(outFile, JSON.stringify(out));
