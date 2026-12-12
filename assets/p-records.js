import { Plot, ownerColor, ownerTag, rivalryHref, seasonBaselines, loadHistory, loadJSON, responsive, base, fmt, fail, sortableTable, viridis, textOn } from "./app.js?v=202612120116";

const d3 = globalThis.d3;

const history = await loadHistory()
  .catch((e) => { fail("#alltime", e); throw e; });

// Regular season only: playoff matchups span two NFL weeks, so their scores
// aren't on the same scale as a weekly game and would poison every aggregate.
const reg = history.filter((d) => d.isRegular);

const league = seasonBaselines(reg);

/* ── all-time standings ─────────────────────────────────────────────────── */

// champions.json already resolves the bracket; re-deriving it here would be a
// second implementation of the same rule, free to drift from the history page
const champions = await loadJSON("/archive/champions.json");
const titles = d3.rollup(champions, (v) => v.length, (d) => d.champion);
// seasons with a champion; the one in progress has no title to expect yet
const decided = new Set(champions.map((c) => c.seasonId));

const allTime = [...d3.group(reg, (d) => d.abbrev)].map(([abbrev, rows]) => {
  const wins = rows.filter((r) => r.outcome === "WIN").length;
  const losses = rows.filter((r) => r.outcome === "LOSS").length;
  const ties = rows.filter((r) => r.outcome === "TIE").length;
  return {
    abbrev,
    seasons: new Set(rows.map((r) => r.seasonId)).size,
    games: rows.length,
    wins, losses, ties,
    pct: (wins + ties / 2) / rows.length,
    titles: titles.get(abbrev) ?? 0,
    pf: d3.sum(rows, (r) => r.totalPoints),
    pa: d3.sum(rows, (r) => r.pointsAgainst),
    avg: d3.mean(rows, (r) => r.totalPoints),
    xw: d3.sum(rows, (r) => r.expectedWins),
    // per game, so 12- and 13-week seasons weigh the same per game played
    pfPlus: d3.mean(rows, (r) => r.plus),
    paPlus: d3.mean(rows, (r) => r.paPlus),
    // a title is a 1-in-8 shot in an 8-team year and 1-in-10 in a 10-team one
    titlesExp: d3.sum([...new Set(rows.map((r) => r.seasonId))].filter((s) => decided.has(s)),
                      (s) => 1 / league.get(s).teams),
  };
});

allTime.forEach((d) => {
  d.luck = d.wins + d.ties / 2 - d.xw;
  d.titlesOver = d.titles - d.titlesExp;
});

const signed = (v, digits = 1) =>
  `<span style="color:${v > 0 ? "var(--pos)" : v < 0 ? "var(--neg)" : "inherit"}">` +
  `${v > 0 ? "+" : ""}${v.toFixed(digits)}</span>`;

sortableTable("#alltime", {
  sort: "pct",
  rows: allTime,
  columns: [
    { key: "abbrev", label: "Manager", asc: true,
      cell: (r) => ownerTag(r.abbrev) },
    { key: "seasons", label: "Sea", num: true, cell: (r) => r.seasons },
    { key: "games", label: "GP", num: true, cell: (r) => r.games },
    { key: "pct", label: "Record", num: true,
      help: "Sorted by win percentage",
      cell: (r) => fmt.rec(r.wins, r.losses, r.ties) },
    { key: "pctNum", label: "Win%", num: true,
      value: (r) => r.pct,
      cell: (r) => r.pct.toFixed(3).replace(/^0/, "") },
    { key: "xw", label: "xW", num: true,
      help: "Expected wins: weekly rank against the whole league",
      cell: (r) => r.xw.toFixed(1) },
    { key: "luck", label: "Luck", num: true,
      help: "Actual wins minus expected wins",
      cell: (r) => signed(r.luck) },
    { key: "titles", label: "Titles", num: true,
      cell: (r) => `<span class="trophy">${r.titles ? "★".repeat(r.titles) : "—"}</span>` },
    { key: "titlesOver", label: "vs Exp", num: true,
      help: "Titles minus expected titles (1 / league size, summed over seasons played)",
      cell: (r) => signed(r.titlesOver, 2) },
    { key: "pf", label: "PF", num: true, cell: (r) => fmt.int(r.pf) },
    { key: "pa", label: "PA", num: true, cell: (r) => fmt.int(r.pa) },
    { key: "avg", label: "Avg", num: true,
      help: "Average points per game",
      cell: (r) => r.avg.toFixed(1) },
    { key: "pfPlus", label: "PF+", num: true,
      help: "Points per game as a percentage of each season's league average (100 = average)",
      cell: (r) => Math.round(r.pfPlus) },
    { key: "paPlus", label: "PA+", num: true,
      help: "Points against per game as a percentage of each season's league average",
      cell: (r) => Math.round(r.paPlus) },
  ],
});

/* ── head to head ───────────────────────────────────────────────────────── */

const pairs = d3.rollup(
  reg,
  (v) => ({
    w: v.filter((d) => d.outcome === "WIN").length,
    l: v.filter((d) => d.outcome === "LOSS").length,
    t: v.filter((d) => d.outcome === "TIE").length,
    pf: d3.mean(v, (d) => d.totalPoints),
  }),
  (d) => d.abbrev, (d) => d.opponent,
);

const h2h = [];
for (const [a, opps] of pairs) {
  for (const [b, r] of opps) {
    const n = r.w + r.l + r.t;
    h2h.push({ a, b, ...r, n, pct: (r.w + r.t / 2) / n });
  }
}

/* Own the colour scale rather than letting Plot own it, so the same function
   can decide the text colour. Clamped to .15-.85 because win rates cluster
   near .500 and the full 0-1 domain would waste most of the ramp. */
const cellColor = viridis([0.15, 0.85]);

// order by all-time win rate so the strong teams cluster top-left
const order = [...allTime].sort((x, y) => y.pct - x.pct).map((d) => d.abbrev);

responsive("#h2h", (width, t) => {
  // A 12x12 matrix of records has a floor below which the cells stop being
  // readable. Rather than shrink past it on a phone, draw at the minimum and
  // let the container scroll sideways.
  const MIN_CELL = 38;
  const drawWidth = Math.max(width, order.length * MIN_CELL + 60);
  const cell = Math.max(MIN_CELL, Math.min(52, (drawWidth - 60) / order.length));
  const narrow = cell < 44;
  return Plot.plot({
    ...base(),
    width: drawWidth,
    height: cell * order.length + 74,
    marginLeft: 52,
    marginTop: 56,
    marginBottom: 6,
    padding: 0,
    x: { domain: order, axis: "top", label: null, tickSize: 0 },
    y: { domain: order, label: null, tickSize: 0 },
    color: { legend: false },
    marks: [
      Plot.cell(h2h, {
        x: "b", y: "a", fill: (d) => cellColor(d.pct), inset: 1, rx: 3,
        href: (d) => rivalryHref(d.a, d.b),
        title: (d) => `${d.a} vs ${d.b}\n${fmt.rec(d.w, d.l, d.t)} in ${d.n} games\n${d.a} averages ${fmt.pts(d.pf)}`,
      }),
      Plot.text(h2h, {
        x: "b", y: "a",
        text: (d) => (narrow ? `${d.w}-${d.l}` : `${d.w}-${d.l}${d.t ? `-${d.t}` : ""}`),
        fontSize: narrow ? 8.5 : 10, fontWeight: 600,
        fill: (d) => textOn(cellColor(d.pct)),
        pointerEvents: "none",
      }),
    ],
  });
});

/* ── records ────────────────────────────────────────────────────────────
   Each record is shown twice where it makes sense: as scored, and against
   its own season. Records that are already relative (win%, luck) or where a
   season baseline means nothing (a 0.02-point margin, a streak) span both. */

const sigma = (z) => `${z > 0 ? "+" : ""}${z.toFixed(2)}σ`;
const when = (d) => `${d.seasonId} wk ${d.matchupPeriodId}`;
const vs = (d) => `${d.margin > 0 ? "over" : "vs"} ${d.opponent}`;
const own = ownerTag;

// { v, a, d } for one cell -- value, owner, detail. The owner sits on the
// value line: in the detail text its colour bar knocks it off the baseline.
// null in the second slot spans the first across both columns.
const cell = (c, tag) => c
  ? `<div class="rec-cell"${tag ? ` data-tag="${tag}"` : ""}>` +
    `<div class="rec-v"><span>${c.v}</span>${own(c.a)}</div><div class="rec-d">${c.d.split(" · ").map((x) => `<span>${x}</span>`).join(" · ")}</div></div>`
  : "";

const rec = (label, abs, rel) => `
  <div class="rec-pair${rel ? "" : " single"}">
    <div class="rec-k">${label}</div>
    ${cell(abs, rel ? "As scored" : null)}${cell(rel, "Against its season")}
  </div>`;

const recTable = (el, rows, { header = true } = {}) => {
  document.getElementById(el).innerHTML = (header
    ? `<div class="rec-pair rec-head"><div></div><div>As scored</div><div>Against its season</div></div>`
    : "") + rows.join("");
};

/* single games */

const gameAbs = (d) => ({ v: fmt.pts(d.totalPoints), a: d.abbrev, d: `${vs(d)} · ${when(d)}` });
const gameRel = (d) => ({
  v: sigma(d.z),
  a: d.abbrev,
  d: `${vs(d)} · ${when(d)} · ${fmt.pts(d.totalPoints)} vs ${fmt.pts(league.get(d.seasonId).mean)} avg`,
});
const marginAbs = (d) => ({ v: `+${fmt.pts(d.margin)}`, a: d.abbrev, d: `${vs(d)} · ${when(d)}` });
const marginRel = (d) => ({ v: sigma(d.marginZ), a: d.abbrev, d: `${vs(d)} · ${when(d)} · by ${fmt.pts(d.margin)}` });

const wins = reg.filter((d) => d.outcome === "WIN");
const losses = reg.filter((d) => d.outcome === "LOSS");
const top = (rows, f) => d3.greatest(rows, f);
const bot = (rows, f) => d3.least(rows, f);
const close = bot(wins, (d) => d.margin);

recTable("games", [
  rec("Highest score", gameAbs(top(reg, (d) => d.totalPoints)), gameRel(top(reg, (d) => d.z))),
  rec("Lowest score", gameAbs(bot(reg, (d) => d.totalPoints)), gameRel(bot(reg, (d) => d.z))),
  rec("Biggest blowout", marginAbs(top(wins, (d) => d.margin)), marginRel(top(wins, (d) => d.marginZ))),
  rec("Best score in a loss", gameAbs(top(losses, (d) => d.totalPoints)), gameRel(top(losses, (d) => d.z))),
  rec("Worst score in a win", gameAbs(bot(wins, (d) => d.totalPoints)), gameRel(bot(wins, (d) => d.z))),
  rec("Closest game", { v: `+${close.margin.toFixed(2)}`, a: close.abbrev, d: `${vs(close)} · ${when(close)}` }),
]);

/* seasons */

// completed seasons only: a season one week old would own every per-game record
const seasons = [...d3.group(reg.filter((d) => decided.has(d.seasonId)), (d) => d.seasonId, (d) => d.abbrev)]
  .flatMap(([seasonId, teams]) => [...teams].map(([abbrev, rows]) => {
    const w = rows.filter((r) => r.outcome === "WIN").length;
    const l = rows.filter((r) => r.outcome === "LOSS").length;
    const t = rows.filter((r) => r.outcome === "TIE").length;
    const xw = d3.sum(rows, (r) => r.expectedWins);
    return {
      seasonId, abbrev, w, l, t, xw,
      pct: (w + t / 2) / rows.length,
      luck: w + t / 2 - xw,
      ppg: d3.mean(rows, (r) => r.totalPoints),
      pag: d3.mean(rows, (r) => r.pointsAgainst),
      pfPlus: d3.mean(rows, (r) => r.plus),
      paPlus: d3.mean(rows, (r) => r.paPlus),
    };
  }));

const who = (s) => `${s.seasonId} · ${fmt.rec(s.w, s.l, s.t)}`;
const ppgAbs = (s) => ({ v: `${fmt.pts(s.ppg)} ppg`, a: s.abbrev, d: who(s) });
const pfRel = (s) => ({ v: `${Math.round(s.pfPlus)} PF+`, a: s.abbrev, d: `${who(s)} · ${fmt.pts(s.ppg)} ppg` });
const pagAbs = (s) => ({ v: `${fmt.pts(s.pag)} pag`, a: s.abbrev, d: who(s) });
const paRel = (s) => ({ v: `${Math.round(s.paPlus)} PA+`, a: s.abbrev, d: `${who(s)} · ${fmt.pts(s.pag)} pag` });
const pctAbs = (s) => ({ v: s.pct.toFixed(3).replace(/^0/, ""), a: s.abbrev, d: who(s) });
const luckAbs = (s) => ({ v: `${s.luck > 0 ? "+" : ""}${s.luck.toFixed(1)} W`, a: s.abbrev, d: `${who(s)} · ${s.xw.toFixed(1)} xW` });

recTable("seasons", [
  rec("Most points", ppgAbs(top(seasons, (s) => s.ppg)), pfRel(top(seasons, (s) => s.pfPlus))),
  rec("Fewest points", ppgAbs(bot(seasons, (s) => s.ppg)), pfRel(bot(seasons, (s) => s.pfPlus))),
  rec("Toughest schedule", pagAbs(top(seasons, (s) => s.pag)), paRel(top(seasons, (s) => s.paPlus))),
  rec("Easiest schedule", pagAbs(bot(seasons, (s) => s.pag)), paRel(bot(seasons, (s) => s.paPlus))),
  rec("Best record", pctAbs(top(seasons, (s) => s.pct))),
  rec("Worst record", pctAbs(bot(seasons, (s) => s.pct))),
  rec("Luckiest season", luckAbs(top(seasons, (s) => s.luck))),
  rec("Unluckiest season", luckAbs(bot(seasons, (s) => s.luck))),
]);

/* streaks: regular season only, carried across seasons, broken by a tie.
   A manager's last run is still going if they're in the latest season. */

const latestSeason = d3.max(reg, (d) => d.seasonId);
const streaks = [];
for (const [abbrev, rows] of d3.group(reg, (d) => d.abbrev)) {
  const games = d3.sort(rows, (d) => d.seasonId, (d) => d.matchupPeriodId);
  let run = null;
  for (const g of games) {
    if (run && run.outcome === g.outcome) { run.n++; run.end = g; continue; }
    run = { abbrev, outcome: g.outcome, n: 1, start: g, end: g };
    streaks.push(run);
  }
  if (run.end.seasonId === latestSeason) run.active = true;
}

const span = (r) => `${when(r.start)} – ${r.active ? "now" : when(r.end)}`;
const longest = (o) => top(streaks.filter((r) => r.outcome === o), (r) => r.n);
const winRun = longest("WIN");
// the longest streak still running, shown once it's more than a blip
const current = (o, label) => {
  const r = top(streaks.filter((x) => x.active && x.outcome === o), (x) => x.n);
  return r && r.n >= 3
    ? [rec(label, { v: `${r.n} straight`, a: r.abbrev, d: `${o === "WIN" ? "won" : "lost"} every game since ${when(r.start)}` })]
    : [];
};
const lossRun = longest("LOSS");

recTable("streaks", [
  rec("Longest win streak", { v: `${winRun.n} straight`, a: winRun.abbrev, d: span(winRun) }),
  rec("Longest losing streak", { v: `${lossRun.n} straight`, a: lossRun.abbrev, d: span(lossRun) }),
  ...current("WIN", "Hottest right now"),
  ...current("LOSS", "Coldest right now"),
], { header: false });
