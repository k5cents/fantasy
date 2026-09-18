import { Plot, ownerColor, ownerTag, loadHistory, loadJSON, responsive, base, fmt, fail, sortableTable } from "./app.js";

const d3 = globalThis.d3;

// filled in per pair by build-site.R; A sorts before B
const h1 = document.getElementById("pair");
const { a: A, b: B } = h1.dataset;
h1.innerHTML = `${ownerTag(A)} <span class="vs">vs</span> ${ownerTag(B)}`;

const history = await loadHistory()
  .catch((e) => { fail("#tiles", e); throw e; });

/* ── games ──────────────────────────────────────────────────────────────── */

// The last winners-bracket period of each season is its final. Everything
// here is as played -- see About for the one season where that differs from
// the title this site records.
const finalPeriod = d3.rollup(
  history.filter((d) => d.playoffTierType === "WINNERS_BRACKET"),
  (v) => d3.max(v, (d) => d.matchupPeriodId), (d) => d.seasonId);

const kindOf = (d) =>
  d.isRegular ? "Regular"
  : d.playoffTierType === "WINNERS_BRACKET"
    ? (d.matchupPeriodId === finalPeriod.get(d.seasonId) ? "Final" : "Playoffs")
  : "Consolation";

// one row per meeting, always from A's side
const games = history
  .filter((d) => d.abbrev === A && d.opponent === B)
  .map((d) => ({
    seasonId: d.seasonId, week: d.matchupPeriodId,
    a: d.totalPoints, b: d.pointsAgainst,
    margin: d.totalPoints - d.pointsAgainst,
    winner: d.outcome === "WIN" ? A : d.outcome === "LOSS" ? B : null,
    kind: kindOf(d),
    live: !!d.live,
  }))
  .sort((x, y) => x.seasonId - y.seasonId || x.week - y.week)
  .map((g, i) => ({ ...g, i }));

const reg = games.filter((g) => g.kind === "Regular");
const post = games.filter((g) => g.kind === "Playoffs" || g.kind === "Final");

const tally = (rows) => ({
  a: rows.filter((g) => g.winner === A).length,
  b: rows.filter((g) => g.winner === B).length,
  t: rows.filter((g) => g.winner === null).length,
});
const leads = ({ a, b }) => (a > b ? A : b > a ? B : null);
// a tally as [leader's wins, other's wins, ties], so "KIER 9-8" reads right
const led = ({ a, b, t }) => (b > a ? [b, a, t] : [a, b, t]);
const when = (g) => `${g.seasonId} wk ${g.week}`;
const score = (g) => `${A} ${fmt.pts(g.a)}–${fmt.pts(g.b)} ${B}`;
const tile = (k, v, n) =>
  `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div><div class="n">${n}</div></div>`;
const chip = (x) => ownerTag(x);

if (!games.length) {
  document.getElementById("tiles").innerHTML =
    `<p class="loading">${A} and ${B} have never played each other.</p>`;
  document.getElementById("margins-section").hidden = true;
  document.getElementById("records-section").hidden = true;
}

/* ── streaks ────────────────────────────────────────────────────────────── */

// across every meeting, playoffs included; a tie ends a streak
const runs = [];
for (const g of games) {
  const last = runs.at(-1);
  if (last && g.winner && last.who === g.winner) { last.n++; last.end = g; continue; }
  runs.push({ who: g.winner, n: 1, start: g, end: g });
}
const current = runs.at(-1);
const longest = (who) => d3.greatest(runs.filter((r) => r.who === who), (r) => r.n);

/* ── tiles ──────────────────────────────────────────────────────────────── */

if (games.length) {
  const series = tally(reg);
  const po = tally(post);
  const lead = leads(series);
  const avg = d3.mean(reg.length ? reg : games, (g) => g.margin);
  const first = games[0];

  document.getElementById("eyebrow").textContent =
    `Rivalry · ${games.length} meeting${games.length === 1 ? "" : "s"} since ${first.seasonId}`;

  document.getElementById("tiles").innerHTML = [
    tile("Series", lead ? `${lead} ${fmt.rec(...led(series))}` : fmt.rec(series.a, series.b, series.t),
      lead ? `${lead} leads · regular season` : "Dead even · regular season"),
    post.length
      ? tile("Playoffs", leads(po) ? `${leads(po)} ${fmt.rec(...led(po))}` : fmt.rec(po.a, po.b, po.t),
          `${post.length} meeting${post.length === 1 ? "" : "s"}` +
          (post.some((g) => g.kind === "Final") ? " · incl. a final" : ""))
      : tile("Playoffs", "—", "never met in the bracket"),
    tile("Avg margin", fmt.pts(Math.abs(avg)),
      Math.abs(avg) < 0.05 ? "even" : `${avg > 0 ? A : B} by, per game`),
    current.who
      ? tile("Streak", `${current.who} ×${current.n}`,
          current.n > 1 ? `since ${when(current.start)}` : `won ${when(current.end)}`)
      : tile("Streak", "—", `tied ${when(current.end)}`),
    (() => {
      const pa = d3.sum(games, (g) => g.a), pb = d3.sum(games, (g) => g.b);
      return tile("Points", `${pa >= pb ? A : B} +${fmt.int(Math.abs(pa - pb))}`,
        `${fmt.int(Math.max(pa, pb))}–${fmt.int(Math.min(pa, pb))}, every meeting`);
    })(),
  ].join("");
}

/* ── next meeting ───────────────────────────────────────────────────────── */

// Completed meetings this season are already in the table via loadHistory();
// the schedule adds the one still to come. Optional -- the page stands without it.
Promise.all([
  loadJSON("/data/schedule.json", { fresh: true }),
  loadJSON("/data/status.json", { fresh: true }),
]).then(([schedule, status]) => {
  const played = new Set(games.filter((g) => g.live).map((g) => g.week));
  const next = schedule
    .filter((d) => d.abbrev === A && d.opponent === B && !played.has(d.matchupPeriodId) &&
                   d.matchupPeriodId > (status?.complete ?? 0))
    .sort((x, y) => x.matchupPeriodId - y.matchupPeriodId)[0];
  if (!next) return;
  document.getElementById("tiles").insertAdjacentHTML("beforeend",
    tile("Next meeting", `Wk ${next.matchupPeriodId}`, `${next.seasonId} regular season`));
}).catch(() => {});

/* ── margins chart ──────────────────────────────────────────────────────── */

if (games.length) {
  // label each season's first meeting, skipping any too close to the last
  // label drawn -- one-meeting seasons side by side would print on each other
  const firsts = [...d3.rollup(games, (v) => v[0].i, (g) => g.seasonId).values()].sort((x, y) => x - y);
  const labelled = (width) => {
    const gap = Math.ceil(34 / ((width - 60) / games.length));
    const keep = new Set();
    let last = -Infinity;
    for (const i of firsts) if (i - last >= gap) { keep.add(i); last = i; }
    return keep;
  };
  const ext = Math.max(20, d3.max(games, (g) => Math.abs(g.margin))) * 1.12;

  responsive("#margins", (width, t) => {
    const narrow = width < 560;
    const shown = labelled(width);
    return Plot.plot({
      ...base(),
      width,
      height: 280,
      marginLeft: 44, marginTop: 24, marginBottom: 30,
      x: { domain: games.map((g) => g.i), label: null, tickSize: 0, padding: 0.25,
           tickFormat: (i) => shown.has(i)
             ? (narrow ? `'${String(games[i].seasonId).slice(2)}` : String(games[i].seasonId)) : "" },
      y: { domain: [-ext, ext], grid: true, tickFormat: Math.abs,
           label: `↑ ${A} won by · ${B} won by ↓` },
      marks: [
        Plot.barY(games, {
          x: "i", y: "margin", rx: 2,
          fill: (g) => (g.winner ? ownerColor(g.winner) : t.dim),
          // playoff meetings get an outline so they stand out in the run
          stroke: (g) => (g.kind === "Regular" ? "none" : t.fg),
          strokeWidth: 1.5,
        }),
        Plot.ruleY([0], { stroke: t.muted }),
        // P / F / C past the end of the bar, whichever way it points -- two
        // marks, because Plot's dy is a constant rather than a channel
        ...[[(g) => g.margin >= 0, -9], [(g) => g.margin < 0, 10]].map(([keep, dy]) =>
          Plot.text(games.filter((g) => g.kind !== "Regular" && keep(g)), {
            x: "i", y: "margin", dy,
            text: (g) => (g.kind === "Final" ? "F" : g.kind === "Playoffs" ? "P" : "C"),
            fill: t.fg, fontSize: 9, fontWeight: 700,
          })),
        Plot.tip(games, Plot.pointerX({
          x: "i", y: "margin",
          title: (g) => `${when(g)}${g.kind === "Regular" ? "" : ` · ${g.kind}`}\n` +
            `${A} ${fmt.pts(g.a)} – ${fmt.pts(g.b)} ${B}\n` +
            (g.winner ? `${g.winner} by ${fmt.pts(Math.abs(g.margin))}` : "Tie"),
        })),
      ],
    });
  });

  sortableTable("#games", {
    sort: "i",
    rows: games,
    columns: [
      { key: "i", label: "Game", num: true, cell: (g) => when(g) },
      { key: "kind", label: "Type", asc: true,
        value: (g) => ["Final", "Playoffs", "Consolation", "Regular"].indexOf(g.kind),
        cell: (g) => g.kind === "Final" ? '<span class="trophy">Final</span>'
          : g.kind === "Regular" ? '<span style="color:var(--dim)">Regular</span>' : g.kind },
      { key: "a", label: A, num: true,
        cell: (g) => `<span style="${g.winner === A ? "font-weight:700" : "color:var(--muted)"}">${fmt.pts(g.a)}</span>` },
      { key: "b", label: B, num: true,
        cell: (g) => `<span style="${g.winner === B ? "font-weight:700" : "color:var(--muted)"}">${fmt.pts(g.b)}</span>` },
      { key: "abs", label: "Margin", num: true, value: (g) => Math.abs(g.margin),
        cell: (g) => fmt.pts(Math.abs(g.margin)) },
      { key: "winner", label: "Winner", asc: true, value: (g) => g.winner ?? "",
        cell: (g) => (g.winner ? chip(g.winner) : "Tie") },
    ],
  });
}

/* ── records ────────────────────────────────────────────────────────────── */

if (games.length) {
  // side-by-side: each record once for A, once for B, in the Records layout
  const cell = (c, tag) => c
    ? `<div class="rec-cell"${tag ? ` data-tag="${tag}"` : ""}><div class="rec-v"><span>${c.v}</span></div><div class="rec-d">${c.d}</div></div>`
    : `<div class="rec-cell"${tag ? ` data-tag="${tag}"` : ""}><div class="rec-v"><span style="color:var(--dim)">—</span></div></div>`;
  const pair = (label, fa, fb) => `
    <div class="rec-pair"><div class="rec-k">${label}</div>${cell(fa, A)}${cell(fb, B)}</div>`;
  const single = (label, c) => `
    <div class="rec-pair single"><div class="rec-k">${label}</div>${cell(c)}</div>`;
  const detail = (...parts) => parts.map((x) => `<span>${x}</span>`).join(" · ");

  // `side` flips a game to that manager's point of view
  const side = (who) => games.map((g) => who === A ? { ...g, pf: g.a, pa: g.b, m: g.margin }
                                                    : { ...g, pf: g.b, pa: g.a, m: -g.margin });
  // scores read from that manager's side: theirs first
  const mine = (g) => `${fmt.pts(g.pf)}–${fmt.pts(g.pa)}`;
  const hi = (who) => { const g = d3.greatest(side(who), (x) => x.pf); return { v: fmt.pts(g.pf), d: detail(when(g), mine(g)) }; };
  const lo = (who) => { const g = d3.least(side(who), (x) => x.pf); return { v: fmt.pts(g.pf), d: detail(when(g), mine(g)) }; };
  const big = (who) => {
    const wins = side(who).filter((x) => x.winner === who);
    const g = d3.greatest(wins, (x) => x.m);
    return g && { v: `+${fmt.pts(g.m)}`, d: detail(when(g), mine(g)) };
  };
  const streak = (who) => {
    const r = longest(who);
    return r && { v: `${r.n} straight`, d: detail(r.n > 1 ? `${when(r.start)} – ${when(r.end)}` : when(r.start)) };
  };

  const decided = games.filter((g) => g.winner);
  const close = d3.least(decided, (g) => Math.abs(g.margin));
  const both = d3.greatest(games, (g) => g.a + g.b);
  const neither = d3.least(games, (g) => g.a + g.b);

  document.getElementById("records").innerHTML = [
    `<div class="rec-pair rec-head"><div></div><div>${chip(A)}</div><div>${chip(B)}</div></div>`,
    pair("Highest score", hi(A), hi(B)),
    pair("Lowest score", lo(A), lo(B)),
    pair("Biggest win", big(A), big(B)),
    pair("Longest streak", streak(A), streak(B)),
    close ? single("Closest game", { v: fmt.pts(Math.abs(close.margin)), d: detail(`${close.winner} won`, when(close), score(close)) }) : "",
    single("Most combined", { v: fmt.pts(both.a + both.b), d: detail(when(both), score(both)) }),
    single("Fewest combined", { v: fmt.pts(neither.a + neither.b), d: detail(when(neither), score(neither)) }),
  ].join("");
}
