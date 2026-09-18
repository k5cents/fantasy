import { Plot, ownerColor, seasonBaselines, loadHistory, loadJSON, responsive, base, fmt, fail } from "./app.js";

const d3 = globalThis.d3;

const [teams, history, champions] = await Promise.all([
  loadJSON("/archive/teams.json"),
  loadHistory(),
  loadJSON("/archive/champions.json"),
]).catch((e) => { fail("#current", e); throw e; });

// teams.json is the crosswalk and already covers the season in progress;
// everything else here comes from completed seasons only
const current = d3.max(teams, (d) => d.seasonId);
// a season is finished once it has a champion; history now includes the live one
const archived = new Set(champions.map((d) => d.seasonId));
const reg = history.filter((d) => d.isRegular);
seasonBaselines(reg);

const titles = d3.group(champions, (d) => d.champion);
const runnerUps = d3.rollup(champions, (v) => v.length, (d) => d.runnerUp);
const games = d3.group(reg, (d) => d.abbrev);

const owners = [...d3.group(teams, (d) => d.abbrev)].map(([abbrev, rows]) => {
  const years = rows.map((r) => r.seasonId).sort();
  const g = games.get(abbrev) ?? [];
  const w = g.filter((r) => r.outcome === "WIN").length;
  const l = g.filter((r) => r.outcome === "LOSS").length;
  const t = g.filter((r) => r.outcome === "TIE").length;
  return {
    abbrev, years,
    active: years.includes(current),
    w, l, t,
    pct: g.length ? (w + t / 2) / g.length : null,
    pfPlus: g.length ? d3.mean(g, (r) => r.plus) : null,
    titles: (titles.get(abbrev) ?? []).map((c) => c.seasonId),
    runnerUp: runnerUps.get(abbrev) ?? 0,
  };
}).sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));

/* ── cards ──────────────────────────────────────────────────────────────── */

const span = (o) => o.active
  ? `${o.years[0]}–`
  : o.years[0] === o.years.at(-1) ? `${o.years[0]}` : `${o.years[0]}–${o.years.at(-1)}`;

const stat = (k, v) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`;

const card = (o) => `
  <a class="owner-card" href="/manager/${o.abbrev}/" style="--owner:${ownerColor(o.abbrev)}">
    <div class="oc-head">
      <span class="oc-name">${o.abbrev}</span>
      <span class="oc-span">${span(o)} · ${o.years.length} season${o.years.length === 1 ? "" : "s"}</span>
    </div>
    <div class="oc-stats">
      ${stat("Record", o.pct === null ? "—" : fmt.rec(o.w, o.l, o.t))}
      ${stat("Win%", o.pct === null ? "—" : o.pct.toFixed(3).replace(/^0/, ""))}
      ${stat("PF+", o.pfPlus === null ? "—" : Math.round(o.pfPlus))}
    </div>
    <div class="oc-foot">${
      o.titles.length
        ? `<span class="trophy">${"★".repeat(o.titles.length)}</span> ${o.titles.join(", ")}`
        : o.runnerUp ? `${o.runnerUp}× runner-up` : "No titles yet"
    }</div>
  </a>`;

const active = owners.filter((o) => o.active);
const former = owners.filter((o) => !o.active);

document.getElementById("eyebrow").textContent =
  `${owners.length} managers since ${d3.min(teams, (d) => d.seasonId)}`;
document.getElementById("current-title").textContent = `In the league · ${current}`;
document.getElementById("current").innerHTML = active.map(card).join("");
document.getElementById("former").innerHTML = former.map(card).join("");
document.getElementById("former-section").hidden = !former.length;

/* ── timeline ───────────────────────────────────────────────────────────── */

// one cell per owner-season: the league's 8- and 10-team eras read straight
// off the column heights
const champOf = new Map(champions.map((c) => [c.seasonId, c]));
const size = d3.rollup(teams, (v) => v.length, (d) => d.seasonId);
const cells = teams.map((d) => ({
  ...d,
  live: !archived.has(d.seasonId),
  title: champOf.get(d.seasonId)?.champion === d.abbrev,
  final: champOf.get(d.seasonId)?.runnerUp === d.abbrev,
}));
const years = [...size.keys()].sort();
const order = [...owners].sort((a, b) => a.years[0] - b.years[0] || a.abbrev.localeCompare(b.abbrev))
  .map((o) => o.abbrev);

responsive("#timeline", (width, t) => {
  const MIN_CELL = 30;
  const drawWidth = Math.max(width, years.length * MIN_CELL + 60);
  const cell = Math.min(40, (drawWidth - 60) / years.length);
  return Plot.plot({
    ...base(),
    width: drawWidth,
    height: order.length * Math.min(cell, 30) + 60,
    marginLeft: 52, marginTop: 40, marginBottom: 8,
    padding: 0,
    x: { domain: years, axis: "top", label: null, tickSize: 0,
         tickFormat: (y) => (drawWidth < 560 ? `'${String(y).slice(2)}` : String(y)) },
    y: { domain: order, label: null, tickSize: 0 },
    marks: [
      Plot.cell(cells, {
        x: "seasonId", y: "abbrev", inset: 1.5, rx: 3,
        fill: (d) => ownerColor(d.abbrev),
        fillOpacity: (d) => (d.live ? 0.35 : 0.85),
        // "none", not null: Plot drops any row with a null channel value
        stroke: (d) => (d.live ? ownerColor(d.abbrev) : "none"),
        strokeDasharray: "3,2",
      }),
      Plot.text(cells.filter((d) => d.title || d.final), {
        x: "seasonId", y: "abbrev",
        text: (d) => (d.title ? "★" : "2"),
        fill: t.bg, fontSize: (d) => (d.title ? 13 : 10), fontWeight: 700,
      }),
      Plot.tip(cells, Plot.pointer({
        x: "seasonId", y: "abbrev",
        title: (d) => `${d.abbrev} · ${d.seasonId} (${size.get(d.seasonId)} teams)` +
          (d.title ? "\nChampion" : d.final ? "\nRunner-up" : d.live ? "\nIn progress" : ""),
      })),
    ],
  });
});
