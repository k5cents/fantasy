import { Plot, ownerColor, ownerTag, rivalryHref, seasonBaselines, loadHistory, loadLineups, coachingSummary, loadJSON, responsive, base, fmt, fail, sortableTable } from "./app.js";

const d3 = globalThis.d3;

// filled in per owner by build-site.R, so the page never parses its own URL
const OWNER = document.getElementById("owner-name").dataset.owner;
const COLOR = ownerColor(OWNER);

const h1 = document.getElementById("owner-name");
h1.style.borderLeft = `6px solid ${COLOR}`;
h1.style.paddingLeft = ".6rem";

const [history, seasons, champions, lineups] = await Promise.all([
  loadHistory(),
  loadJSON("/archive/seasons.json"),
  loadJSON("/archive/champions.json"),
  // coaching grades are extra: the page renders without them
  loadLineups().catch(() => []),
]).catch((e) => { fail("#tiles", e); throw e; });

// Coaching, 2018 onward: this manager's grades by season, and where their
// career Coach+ ranks among everyone graded
const myLineups = lineups.filter((d) => d.abbrev === OWNER);
const coachBySeason = new Map([...d3.group(myLineups, (d) => d.seasonId)]
  .map(([y, rows]) => [y, coachingSummary(rows)]));
const coachRanks = [...d3.group(lineups, (d) => d.abbrev)]
  .map(([abbrev, rows]) => ({ abbrev, coachPlus: coachingSummary(rows).coachPlus }))
  .sort((a, b) => b.coachPlus - a.coachPlus);

// Regular season only: playoff matchups span two NFL weeks, so their scores
// aren't on the same scale as a weekly game and would poison every aggregate.
const reg = history.filter((d) => d.isRegular);
const league = seasonBaselines(reg);
const mine = reg.filter((d) => d.abbrev === OWNER);

const signed = (v, digits = 1) =>
  `<span style="color:${v > 0 ? "var(--pos)" : v < 0 ? "var(--neg)" : "inherit"}">` +
  `${v > 0 ? "+" : ""}${v.toFixed(digits)}</span>`;
const tile = (k, v, n) =>
  `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;
const record = (rows) => {
  const w = rows.filter((r) => r.outcome === "WIN").length;
  const l = rows.filter((r) => r.outcome === "LOSS").length;
  const t = rows.filter((r) => r.outcome === "TIE").length;
  return { w, l, t, pct: rows.length ? (w + t / 2) / rows.length : 0 };
};

/* ── season rows ────────────────────────────────────────────────────────── */

// seasons.json is the archive; the season in progress is summarised here from
// its completed weeks, ranked by the same rule the bake uses (record, then PF)
const liveSeasons = [...d3.group(reg.filter((d) => d.live), (d) => d.abbrev)].map(([abbrev, rows]) => ({
  seasonId: rows[0].seasonId, abbrev, live: true,
  games: rows.length,
  wins: rows.filter((r) => r.outcome === "WIN").length,
  losses: rows.filter((r) => r.outcome === "LOSS").length,
  ties: rows.filter((r) => r.outcome === "TIE").length,
  pointsFor: d3.sum(rows, (r) => r.totalPoints),
  pointsAgainst: d3.sum(rows, (r) => r.pointsAgainst),
  expectedWins: d3.sum(rows, (r) => r.expectedWins),
}));
liveSeasons.forEach((s) => {
  s.winRank = 1 + liveSeasons.filter((o) => o.wins + o.ties / 2 > s.wins + s.ties / 2).length;
});
const allSeasons = seasons.concat(liveSeasons);

// Finish is the regular-season order the History page uses: record, then
// points for. Computed across the whole league so each season knows its size.
const finish = new Map();
for (const [seasonId, rows] of d3.group(allSeasons, (d) => d.seasonId)) {
  [...rows]
    .sort((a, b) => a.winRank - b.winRank || b.pointsFor - a.pointsFor)
    .forEach((r, i) => finish.set(`${seasonId}:${r.abbrev}`, i + 1));
}
const champ = new Map(champions.map((c) => [c.seasonId, c]));

const mySeasons = allSeasons.filter((d) => d.abbrev === OWNER).map((s) => {
  const games = mine.filter((g) => g.seasonId === s.seasonId);
  const c = champ.get(s.seasonId);
  return {
    ...s,
    teams: league.get(s.seasonId).teams,
    finish: finish.get(`${s.seasonId}:${OWNER}`),
    ppg: s.pointsFor / s.games,
    pfPlus: d3.mean(games, (g) => g.plus),
    paPlus: d3.mean(games, (g) => g.paPlus),
    luck: s.wins + s.ties / 2 - s.expectedWins,
    result: c?.champion === OWNER ? "champion" : c?.runnerUp === OWNER ? "runner-up" : null,
    coachPlus: coachBySeason.get(s.seasonId)?.coachPlus ?? null,
  };
});

if (!mine.length) {
  document.getElementById("tiles").innerHTML =
    `<p class="loading">${OWNER} has no completed seasons in the archive yet.</p>`;
}

/* ── headline tiles ─────────────────────────────────────────────────────── */

// all-time standing among every owner, for "3rd of 12" context
const everyone = [...d3.group(reg, (d) => d.abbrev)].map(([abbrev, rows]) => ({
  abbrev,
  pct: record(rows).pct,
  pfPlus: d3.mean(rows, (r) => r.plus),
}));
const rankOf = (key) =>
  [...everyone].sort((a, b) => b[key] - a[key]).findIndex((d) => d.abbrev === OWNER) + 1;

if (mine.length) {
  const rec = record(mine);
  const xw = d3.sum(mine, (d) => d.expectedWins);
  const years = mySeasons.map((s) => s.seasonId);
  const titles = mySeasons.filter((s) => s.result === "champion");
  const finals = mySeasons.filter((s) => s.result === "runner-up").length;
  // finishes and title odds only mean something once a season is over
  const done = mySeasons.filter((s) => !s.live);
  const titlesExp = d3.sum(done, (s) => 1 / s.teams);
  const firsts = done.filter((s) => s.finish === 1).map((s) => s.seasonId);

  document.getElementById("eyebrow").textContent =
    `Manager · ${d3.min(years)}–${d3.max(years)} · ${years.length} season${years.length === 1 ? "" : "s"}`;

  document.getElementById("tiles").innerHTML = [
    tile("Record", fmt.rec(rec.w, rec.l, rec.t),
      `${rec.pct.toFixed(3).replace(/^0/, "")} · ${fmt.ord(rankOf("pct"))} of ${everyone.length} all-time`),
    tile("Titles",
      titles.length ? `<span class="trophy">${"★".repeat(titles.length)}</span>` : "0",
      `${titles.length ? titles.map((s) => s.seasonId).join(", ") + " · " : ""}` +
      `${signed(titles.length - titlesExp, 2)} vs expected` +
      (finals ? ` · ${finals}× runner-up` : "")),
    tile("PF+", Math.round(d3.mean(mine, (d) => d.plus)),
      `${fmt.ord(rankOf("pfPlus"))} of ${everyone.length} · ${fmt.pts(d3.mean(mine, (d) => d.totalPoints))} ppg`),
    tile("Luck", signed(rec.w + rec.t / 2 - xw), `wins above expected (${xw.toFixed(1)} xW)`),
    myLineups.length ? (() => {
      const c = coachingSummary(myLineups);
      const rank = coachRanks.findIndex((d) => d.abbrev === OWNER) + 1;
      return tile("Coach+", Math.round(c.coachPlus),
        `${fmt.ord(rank)} of ${coachRanks.length} · ${(100 * c.eff).toFixed(1)}% efficient · ` +
        `<a href="/coaching/">${c.lineupLosses} lineup losses</a>`);
    })() : "",
    done.length
      ? tile("Avg finish", d3.mean(done, (s) => s.finish).toFixed(1),
          firsts.length ? `1st in ${firsts.join(", ")}` : `best ${fmt.ord(d3.min(done, (s) => s.finish))}`)
      : "",
  ].join("");
}

/* ── this season ────────────────────────────────────────────────────────── */

// Live data is optional: the archive half of the page stands on its own.
Promise.all([
  loadJSON("/data/status.json", { fresh: true }),
  loadJSON("/data/standings.json", { fresh: true }),
  loadJSON("/data/sim.json", { fresh: true }).catch(() => null),
]).then(([status, standings, sim]) => {
  const me = standings?.find((d) => d.abbrev === OWNER);
  if (!me) return;
  const odds = sim?.find((d) => d.abbrev === OWNER);
  const pfRank = [...standings].sort((a, b) => b.pointsFor - a.pointsFor)
    .findIndex((d) => d.abbrev === OWNER) + 1;

  document.getElementById("now-title").textContent = `${me.seasonId} so far`;
  document.getElementById("now-tiles").innerHTML = [
    // ESPN's record counts the median game, so it can run ahead of the week
    tile("Record", fmt.rec(me.wins, me.losses, me.ties),
      `${fmt.ord(me.playoffSeed)} seed · incl. median wins`),
    odds ? tile("Playoff odds", fmt.pct(odds.playoffPct),
      `ESPN simulation · <a href="/standings/">standings</a>`) : "",
    tile("Points for", fmt.pts(me.pointsFor), `${fmt.ord(pfRank)} of ${standings.length}`),
  ].join("");
  document.getElementById("now").hidden = false;
}).catch(() => {});

/* ── season chart ───────────────────────────────────────────────────────── */

if (mySeasons.length) {
  const lo = Math.min(80, d3.min(mySeasons, (s) => s.pfPlus) - 4);
  const hi = Math.max(120, d3.max(mySeasons, (s) => s.pfPlus) + 8);

  responsive("#season-chart", (width, t) => Plot.plot({
    ...base(),
    width,
    height: 260,
    marginLeft: 40, marginTop: 18,
    x: { label: null, tickSize: 0, padding: 0.3, domain: mySeasons.map((s) => s.seasonId),
         tickFormat: width < 560 ? (y) => `'${String(y).slice(2)}` : String },
    y: { label: "↑ PF+ (100 = league average)", domain: [lo, hi], grid: true },
    marks: [
      Plot.barY(mySeasons, {
        x: "seasonId", y1: 100, y2: "pfPlus", rx: 2,
        fill: COLOR, fillOpacity: (s) => (s.result ? 1 : s.live ? 0.3 : 0.6),
        // the season in progress is outlined: its bar will still move
        stroke: (s) => (s.live ? COLOR : "none"), strokeDasharray: "3,2",
      }),
      Plot.ruleY([100], { stroke: t.muted }),
      // finish above a good season's bar, below a bad one's -- two marks,
      // because Plot's dy is a constant rather than a channel
      ...[[(s) => s.pfPlus >= 100, -8], [(s) => s.pfPlus < 100, 9]].map(([keep, dy]) =>
        Plot.text(mySeasons.filter(keep), {
          x: "seasonId", y: "pfPlus", dy,
          text: (s) => `${s.result === "champion" ? "★ " : ""}${fmt.ord(s.finish)}${s.live ? " now" : ""}`,
          fill: (s) => (s.result === "champion" ? t.accent : t.muted),
          fontSize: 10, fontWeight: 600,
        })),
      Plot.tip(mySeasons, Plot.pointerX({
        x: "seasonId", y: "pfPlus",
        title: (s) => `${s.seasonId} · ${fmt.rec(s.wins, s.losses, s.ties)}\n` +
          `${fmt.ord(s.finish)} of ${s.teams}${s.result ? ` · ${s.result}` : s.live ? ` · through week ${s.games}` : ""}\n` +
          `PF+ ${Math.round(s.pfPlus)} · ${fmt.pts(s.ppg)} ppg`,
      })),
    ],
  }));

  sortableTable("#season-table", {
    sort: "seasonId",
    rows: mySeasons,
    columns: [
      { key: "seasonId", label: "Season", num: true, cell: (s) => s.seasonId },
      { key: "wins", label: "Record", num: true,
        value: (s) => (s.wins + s.ties / 2) / s.games,
        cell: (s) => fmt.rec(s.wins, s.losses, s.ties) },
      { key: "finish", label: "Finish", num: true, asc: true,
        help: "Regular-season finish: record, then points for",
        cell: (s) => `${fmt.ord(s.finish)} <span style="color:var(--dim)">of ${s.teams}</span>` },
      { key: "result", label: "Playoffs", asc: true,
        value: (s) => (s.result === "champion" ? 0 : s.result ? 1 : 2),
        cell: (s) => s.result === "champion" ? '<span class="trophy">★ Champion</span>'
          : s.result === "runner-up" ? "Runner-up"
          : s.live ? `<span style="color:var(--dim)">In progress</span>` : "" },
      { key: "ppg", label: "PPG", num: true, cell: (s) => fmt.pts(s.ppg) },
      { key: "pfPlus", label: "PF+", num: true,
        help: "Points per game as a percentage of the season's league average",
        cell: (s) => Math.round(s.pfPlus) },
      { key: "paPlus", label: "PA+", num: true,
        help: "Points against per game as a percentage of the season's league average",
        cell: (s) => Math.round(s.paPlus) },
      { key: "expectedWins", label: "xW", num: true,
        help: "Expected wins: weekly rank against the whole league",
        cell: (s) => s.expectedWins.toFixed(1) },
      { key: "luck", label: "Luck", num: true,
        help: "Actual wins minus expected wins",
        cell: (s) => signed(s.luck) },
      { key: "coachPlus", label: "Coach+", num: true, value: (s) => s.coachPlus ?? -1,
        help: "Lineup efficiency against the season's league average, 100 = average (2018 on)",
        cell: (s) => (s.coachPlus == null ? '<span style="color:var(--dim)">—</span>' : Math.round(s.coachPlus)) },
    ],
  });
}

/* ── rivalries ──────────────────────────────────────────────────────────── */

const playoffs = history.filter((d) =>
  !d.isRegular && d.playoffTierType === "WINNERS_BRACKET" && d.abbrev === OWNER);

const rivals = [...d3.group(mine, (d) => d.opponent)].map(([opp, rows]) => {
  const r = record(rows);
  const last = d3.greatest(rows, (d) => d.seasonId * 100 + d.matchupPeriodId);
  const po = record(playoffs.filter((d) => d.opponent === opp));
  return {
    opp, ...r,
    games: rows.length,
    margin: d3.mean(rows, (d) => d.margin),
    pf: d3.mean(rows, (d) => d.totalPoints),
    pa: d3.mean(rows, (d) => d.pointsAgainst),
    last,
    po,
    poGames: po.w + po.l + po.t,
  };
});

sortableTable("#rivals", {
  sort: "pct",
  rows: rivals,
  columns: [
    { key: "opp", label: "Opponent", asc: true, cell: (r) => ownerTag(r.opp) },
    { key: "games", label: "GP", num: true, cell: (r) => r.games },
    { key: "rec", label: "Record", num: true, value: (r) => r.w - r.l,
      help: "Regular season. Click a record for every game in the rivalry",
      cell: (r) => `<a href="${rivalryHref(OWNER, r.opp)}" title="Every game vs ${r.opp}">${fmt.rec(r.w, r.l, r.t)}</a>` },
    { key: "pct", label: "Win%", num: true, cell: (r) => r.pct.toFixed(3).replace(/^0/, "") },
    { key: "margin", label: "Margin", num: true, help: "Average margin per game",
      cell: (r) => signed(r.margin) },
    { key: "pf", label: "PF", num: true, help: "Points per game in this matchup",
      cell: (r) => fmt.pts(r.pf) },
    { key: "pa", label: "PA", num: true, help: "Opponent's points per game in this matchup",
      cell: (r) => fmt.pts(r.pa) },
    { key: "poGames", label: "Playoffs", num: true,
      help: "Winners-bracket meetings, as played",
      value: (r) => r.poGames ? r.po.pct + r.poGames / 100 : -1,
      cell: (r) => r.poGames ? fmt.rec(r.po.w, r.po.l, r.po.t) : "—" },
    { key: "last", label: "Last met", num: true,
      value: (r) => r.last.seasonId * 100 + r.last.matchupPeriodId,
      cell: (r) => `${r.last.seasonId} wk ${r.last.matchupPeriodId} ` +
        `<span style="color:${r.last.outcome === "WIN" ? "var(--pos)" : r.last.outcome === "LOSS" ? "var(--neg)" : "inherit"}">` +
        `${r.last.outcome[0]}</span>` },
  ],
});

/* ── record games ───────────────────────────────────────────────────────── */

const sigma = (z) => `${z > 0 ? "+" : ""}${z.toFixed(2)}σ`;
const when = (d) => `${d.seasonId} wk ${d.matchupPeriodId}`;
const vs = (d) => `${d.margin > 0 ? "over" : d.margin < 0 ? "lost to" : "tied"} ${d.opponent}`;
const detail = (...parts) => parts.map((x) => `<span>${x}</span>`).join(" · ");

const cell = (c, tag) => c
  ? `<div class="rec-cell"${tag ? ` data-tag="${tag}"` : ""}>` +
    `<div class="rec-v"><span>${c.v}</span>${c.a ? ownerTag(c.a) : ""}</div><div class="rec-d">${c.d}</div></div>`
  : "";
const row = (label, abs, rel) => `
  <div class="rec-pair${rel ? "" : " single"}">
    <div class="rec-k">${label}</div>
    ${cell(abs, rel ? "As scored" : null)}${cell(rel, "Against its season")}
  </div>`;

const score = (d) => ({ v: fmt.pts(d.totalPoints),
  d: detail(vs(d), when(d)) });
const scoreZ = (d) => ({ v: sigma(d.z),
  d: detail(vs(d), when(d), `${fmt.pts(d.totalPoints)} vs ${fmt.pts(league.get(d.seasonId).mean)} avg`) });
const margin = (d) => ({ v: `${d.margin > 0 ? "+" : ""}${fmt.pts(d.margin)}`, d: detail(vs(d), when(d)) });
const marginZ = (d) => ({ v: sigma(d.marginZ), d: detail(vs(d), when(d), `by ${fmt.pts(Math.abs(d.margin))}`) });

if (mine.length) {
  const wins = mine.filter((d) => d.outcome === "WIN");
  const losses = mine.filter((d) => d.outcome === "LOSS");
  const top = d3.greatest, bot = d3.least;
  document.getElementById("games").innerHTML = [
    `<div class="rec-pair rec-head"><div></div><div>As scored</div><div>Against its season</div></div>`,
    row("Highest score", score(top(mine, (d) => d.totalPoints)), scoreZ(top(mine, (d) => d.z))),
    row("Lowest score", score(bot(mine, (d) => d.totalPoints)), scoreZ(bot(mine, (d) => d.z))),
    wins.length ? row("Biggest win", margin(top(wins, (d) => d.margin)), marginZ(top(wins, (d) => d.marginZ))) : "",
    losses.length ? row("Worst loss", margin(bot(losses, (d) => d.margin)), marginZ(bot(losses, (d) => d.marginZ))) : "",
    losses.length ? row("Best score in a loss", score(top(losses, (d) => d.totalPoints)), scoreZ(top(losses, (d) => d.z))) : "",
    wins.length ? row("Worst score in a win", score(bot(wins, (d) => d.totalPoints)), scoreZ(bot(wins, (d) => d.z))) : "",
  ].join("");
}
