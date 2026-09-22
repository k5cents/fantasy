/* Trade machine.

   The one page whose numbers aren't in /data/. A trade depends on which
   players someone picks, so it can't be precomputed on the updater's schedule;
   it is scored on request by the gaa-trade container, which runs
   fflr::evaluate_trade() and nothing else (updater/trade.R).

   The rosters come from that same service rather than from a file in /data/,
   so the players offered here are exactly the ones evaluate_trade() will find.
   A roster written an hour ago would offer a player dropped since, and the
   evaluation would come back a 422.

   The whole selection lives in the query string, so a trade is a link:
   /trade/?team=KIER&with=BILL&give=4427366&receive=4685382&span=rest */

import { Plot, ownerColor, ownerTag, responsive, base, fmt,
         segmented, fail, parseStamp } from "./app.js";

const d3 = globalThis.d3;
const API = "/api/trade";
const MAX_SIDE = 8;                        // the server refuses more
const POS_ORDER = ["QB", "RB", "WR", "TE", "D/ST", "K"];
const INJURY = { Q: "Q", D: "D", O: "OUT", I: "IR", S: "SUSP" };
const ME_KEY = "gaa.trade.team";

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const signed = (n) => d3.format("+.1f")(Math.abs(n) < 0.05 ? 0 : n);
const tone = (n) => (n > 0.05 ? "pos" : n < -0.05 ? "neg" : "");

const S = {
  league: null,        // the rosters payload: season, week, restThrough, deadline, players
  teams: [],
  byId: new Map(),
  give: { team: null, ids: new Set() },      // "give" is you; "receive" is them
  receive: { team: null, ids: new Set() },
  span: "rest",
  result: null,        // the last evaluation, and the selection it was for
  resultKey: null,
  pending: null,       // AbortController for the evaluation in flight
  chart: null,
};

/* ── selection ───────────────────────────────────────────────────────────── */

const other = (side) => (side === "give" ? "receive" : "give");
const ready = () => S.give.ids.size > 0 && S.receive.ids.size > 0;
const selectionKey = () => [S.give.team, S.receive.team, S.span,
  [...S.give.ids].sort().join(","), [...S.receive.ids].sort().join(",")].join("|");

const roster = (team) => S.league.players
  .filter((p) => p.abbrev === team)
  .sort((a, b) =>
    (a.lineupSlot === "IR") - (b.lineupSlot === "IR") ||
    POS_ORDER.indexOf(a.position) - POS_ORDER.indexOf(b.position) ||
    (b.projectedScore ?? -1) - (a.projectedScore ?? -1));

// "Dolphins D/ST" already reads as a name; everyone else goes by last name
const shortName = (p) => (p.position === "D/ST" ? `${p.firstName} D/ST` : p.lastName);

function setTeam(side, team) {
  if (S[side].team === team) return;
  S[side].team = team;
  S[side].ids.clear();
  if (S[other(side)].team === team) {
    S[other(side)].team = null;
    S[other(side)].ids.clear();
  }
  if (side === "give") try { localStorage.setItem(ME_KEY, team); } catch { /* private window */ }
  drawAll();
}

function toggle(side, id, on) {
  const ids = S[side].ids;
  if (on && ids.size >= MAX_SIDE) return false;
  on ? ids.add(id) : ids.delete(id);
  return true;
}

/* ── the query string ────────────────────────────────────────────────────── */

function syncURL() {
  const q = new URLSearchParams();
  if (S.give.team) q.set("team", S.give.team);
  if (S.receive.team) q.set("with", S.receive.team);
  if (S.give.ids.size) q.set("give", [...S.give.ids].join(","));
  if (S.receive.ids.size) q.set("receive", [...S.receive.ids].join(","));
  if (S.span !== "rest") q.set("span", S.span);
  const s = q.toString();
  history.replaceState(null, "", location.pathname + (s ? `?${s}` : ""));
}

/** Rebuild a selection from a shared link, keeping only what is still true:
 *  a player traded or dropped since the link was made is quietly left out
 *  rather than sent to ESPN to fail. */
function restore() {
  const q = new URLSearchParams(location.search);
  let me = q.get("team");
  if (!me) try { me = localStorage.getItem(ME_KEY); } catch { /* no storage */ }
  const them = q.get("with");
  if (S.teams.includes(me)) S.give.team = me;
  if (S.teams.includes(them) && them !== S.give.team) S.receive.team = them;
  for (const side of ["give", "receive"]) {
    for (const id of (q.get(side) ?? "").split(",").map(Number)) {
      if (S.byId.get(id)?.abbrev === S[side].team && S[side].ids.size < MAX_SIDE) S[side].ids.add(id);
    }
  }
  if (q.get("span") === "week") S.span = "week";
}

/* ── drawing the picker ──────────────────────────────────────────────────── */

function drawPicker(side) {
  const taken = S[other(side)].team;
  el(`team-${side}`).innerHTML = S.teams.map((a) =>
    `<button type="button" role="radio" class="owner" data-team="${a}" style="--owner:${ownerColor(a)}"` +
    ` aria-checked="${S[side].team === a}"${side === "receive" && a === taken ? " disabled" : ""}>${a}</button>`,
  ).join("");
}

function drawRoster(side) {
  const box = el(`roster-${side}`);
  const team = S[side].team;
  if (!team) {
    box.innerHTML = `<p class="loading">${side === "give" ? "Pick your team." : "Pick a team to trade with."}</p>`;
    return;
  }
  box.style.setProperty("--owner", ownerColor(team));
  box.innerHTML =
    `<div class="roster-head"><span></span><span>Pos</span><span>Player</span><span class="num">Wk ${S.league.week}</span></div>` +
    roster(team).map((p) => {
      const inj = p.injuryStatus && p.injuryStatus !== "A"
        ? `<span class="pl-inj">${INJURY[p.injuryStatus] ?? esc(p.injuryStatus)}</span>` : "";
      return `<label class="pl${p.lineupSlot === "IR" ? " ir" : ""}">` +
        `<input type="checkbox" value="${p.playerId}"${S[side].ids.has(p.playerId) ? " checked" : ""}>` +
        `<span class="pl-pos">${esc(p.position)}</span>` +
        `<span class="pl-name">${esc(p.firstName)} ${esc(p.lastName)}` +
        `<span class="pl-meta">${esc(p.proTeam)}</span>${inj}</span>` +
        `<span class="pl-proj num">${p.projectedScore == null ? "—" : fmt.pts(p.projectedScore)}</span>` +
        `</label>`;
    }).join("");
}

function drawSummary() {
  const side = (s) => {
    const names = [...S[s].ids].map((id) => esc(shortName(S.byId.get(id))));
    return `${ownerTag(S[s].team)} sends ${names.length ? `<b>${names.join(", ")}</b>` : '<span class="dim">nobody yet</span>'}`;
  };
  el("summary").innerHTML = S.give.team && S.receive.team
    ? `${side("give")}<span class="swap" aria-hidden="true">⇄</span>${side("receive")}`
    : "Pick two teams, then the players going each way.";

  const go = el("go");
  if (!S.pending) go.disabled = !ready();
  // A result for a different selection stays on screen, marked, rather than
  // vanishing under someone mid-comparison -- but it must not pass for this one.
  el("result").classList.toggle("stale", !!S.result && selectionKey() !== S.resultKey);
}

function drawAll() {
  drawPicker("give");
  drawPicker("receive");
  drawRoster("give");
  drawRoster("receive");
  drawSummary();
  syncURL();
}

/* ── evaluating ──────────────────────────────────────────────────────────── */

const spanLabel = (span, L = S.league) =>
  span === "week" || L.restThrough <= L.week ? `week ${L.week}` : `weeks ${L.week}–${L.restThrough}`;

async function evaluate() {
  if (!ready()) return;
  S.pending?.abort();
  const ctl = new AbortController();
  S.pending = ctl;
  const key = selectionKey();
  const q = new URLSearchParams({
    team: S.give.team,
    give: [...S.give.ids].join(","),
    receive: [...S.receive.ids].join(","),
    span: S.span,
  });

  const go = el("go");
  go.disabled = true;
  go.textContent = "Scoring…";
  const box = el("result");
  box.hidden = false;
  box.classList.add("busy");
  if (!S.result) el("verdict").innerHTML = `<span class="loading">Scoring ${spanLabel(S.span)}…</span>`;

  try {
    const res = await fetch(`${API}/evaluate?${q}`, { signal: ctl.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(res.status === 422
        ? `${body.error ?? "ESPN refused the trade"}. The rosters may have changed since this page loaded — reload and pick again.`
        : body.error ?? `The trade server answered HTTP ${res.status}.`);
    }
    S.result = body;
    S.resultKey = key;
    drawResult();
  } catch (err) {
    if (err.name === "AbortError") return;
    S.result = null;
    S.resultKey = null;
    el("verdict").textContent = "";
    el("tiles").innerHTML = "";
    el("weekly-card").hidden = true;
    el("detail").innerHTML = "";
    fail(el("warn"), err);
  } finally {
    if (S.pending === ctl) {
      S.pending = null;
      box.classList.remove("busy");
      go.textContent = "Evaluate";
      drawSummary();
    }
  }
}

/* ── the result ──────────────────────────────────────────────────────────── */

function totals(rows, team) {
  const r = rows.filter((d) => d.abbrev === team);
  return {
    abbrev: team,
    weeks: r.length,
    before: d3.sum(r, (d) => d.scoreBefore),
    after: d3.sum(r, (d) => d.scoreAfter),
    delta: d3.sum(r, (d) => d.delta),
    better: r.filter((d) => d.delta > 0.05).length,
    worse: r.filter((d) => d.delta < -0.05).length,
    // the same bench player is usually the cut every week; list each once
    dropped: [...new Set(r.flatMap((d) => d.dropped ? d.dropped.split(", ") : []))],
  };
}

function verdict(sides) {
  const [a, b] = sides;
  if (!b) return `${ownerTag(a.abbrev)} ${a.delta >= 0 ? "gets better" : "gets worse"}`;
  // Not zero-sum: each side's best lineup is rebuilt around what it has left,
  // so a trade can help both teams, or neither.
  const wash = (s) => Math.abs(s.delta) < 0.5 * s.weeks;
  if (wash(a) && wash(b)) return "A wash";
  if (a.delta > 0 && b.delta > 0) return "Both teams get better";
  if (a.delta < 0 && b.delta < 0) return "Both teams get worse";
  const win = a.delta > b.delta ? a : b;
  return `${ownerTag(win.abbrev)} wins this trade`;
}

function drawResult() {
  const R = S.result;
  const span = spanLabel(R.span);
  const teams = [R.team, R.partner].filter(Boolean);
  const sides = teams.map((t) => totals(R.rows, t));
  const multi = sides[0].weeks > 1;

  el("verdict").innerHTML = verdict(sides);

  el("warn").innerHTML = [
    ...R.warnings.map((w) => `<p><span class="badge warn">ESPN</span> ${esc(w[0].toUpperCase() + w.slice(1))}.</p>`),
    ...sides.filter((s) => s.dropped.length).map((s) =>
      `<p>${ownerTag(s.abbrev)} ends up over the roster limit and would have to cut ` +
      `<b>${s.dropped.map(esc).join(", ")}</b>, the lowest-projected bench player${s.dropped.length > 1 ? "s" : ""} ` +
      `— it doesn't change the score, since they wouldn't start.</p>`),
  ].join("");
  el("warn").className = "trade-notes";

  el("tiles").innerHTML = sides.map((s) => {
    const n = multi
      ? `${fmt.pts(s.before / s.weeks)} → ${fmt.pts(s.after / s.weeks)} a week · better in ${s.better} of ${s.weeks}`
      : `${fmt.pts(s.before)} → ${fmt.pts(s.after)} projected`;
    return `<div class="tile trade-tile" style="--owner:${ownerColor(s.abbrev)}">` +
      `<div class="k">${ownerTag(s.abbrev)} · ${span}</div>` +
      `<div class="v ${tone(s.delta)}">${signed(s.delta)}</div>` +
      `<div class="n">${n}</div></div>`;
  }).join("");

  el("weekly-card").hidden = !multi;
  if (multi) S.chart ? S.chart.redraw() : (S.chart = responsive(el("weekly"), drawWeekly));

  drawDetail(R, teams);

  drawSummary();
}

/** One row per week, the two teams side by side under a header row of owner
 *  chips, so a week reads across: what the trade did to each lineup at once.
 *  A plain table rather than sortableTable(), which rebuilds its whole <thead>
 *  on every sort and so can't carry the group row -- and week order is the
 *  one worth reading this in. evaluate_trade()'s `byes` is left out: it was
 *  a mostly empty column costing the width the lineups need. */
function drawDetail(R, teams) {
  const byWeek = d3.group(R.rows, (d) => d.scoringPeriodId, (d) => d.abbrev);
  const weeks = [...byWeek.keys()].sort((a, b) => a - b);
  const names = (s) => esc(s ?? "");

  const lineup = (d) => {
    if (!d?.startersIn && !d?.startersOut) return '<span class="dim">no change</span>';
    return (d.startersIn ? `<span class="in">+ ${names(d.startersIn)}</span>` : "") +
      (d.startersOut ? `<span class="out">− ${names(d.startersOut)}</span>` : "");
  };
  const side = (d) => d
    ? `<td class="num grp">${fmt.pts(d.scoreBefore)}</td>` +
      `<td class="num">${fmt.pts(d.scoreAfter)}</td>` +
      `<td class="num"><span class="${tone(d.delta)}">${signed(d.delta)}</span></td>` +
      `<td class="txt lineup">${lineup(d)}</td>`
    : '<td class="grp" colspan="4"></td>';

  el("detail").innerHTML =
    "<thead>" +
      `<tr class="grp-head"><th></th>${teams.map((t) =>
        `<th class="grp txt" colspan="4">${ownerTag(t)}</th>`).join("")}</tr>` +
      `<tr><th>Wk</th>${teams.map(() =>
        '<th class="grp">Before</th><th>After</th><th>Δ</th><th class="txt">Lineup</th>').join("")}</tr>` +
    "</thead><tbody>" +
    weeks.map((w) => {
      const wk = byWeek.get(w);
      return `<tr><td class="num">${w}</td>${teams.map((t) => side(wk.get(t)?.[0])).join("")}</tr>`;
    }).join("") +
    "</tbody>";
}

/** Each side's change in projected starting points, week by week. Bars rather
 *  than lines: the weeks are separate lineups, not a trend, and a bye week is
 *  one bar standing apart from its neighbours, which a line would smooth over. */
function drawWeekly(width, t) {
  const R = S.result;
  const teams = [R.team, R.partner].filter(Boolean);
  return Plot.plot({
    ...base(),
    width,
    height: 260,
    marginLeft: 44,
    marginBottom: 36,
    fx: { label: "Week", axis: "bottom", padding: 0.18 },
    x: { domain: teams, axis: null, paddingInner: 0.08 },
    y: { label: "Δ projected pts", grid: true, tickFormat: (d) => (d ? d3.format("+")(d) : "0") },
    color: { domain: teams, range: teams.map(ownerColor), legend: true },
    marks: [
      Plot.ruleY([0], { stroke: t.muted }),
      Plot.barY(R.rows, {
        fx: "scoringPeriodId", x: "abbrev", y: "delta", fill: "abbrev",
        channels: { Before: "scoreBefore", After: "scoreAfter" },
        tip: { format: { fx: true, x: true, fill: false, y: "+.1f", Before: ".1f", After: ".1f" } },
      }),
    ],
  });
}

/* ── start ───────────────────────────────────────────────────────────────── */

function eyebrow(L) {
  const bits = [L.season, `week ${L.week}`];
  const deadline = parseStamp(L.deadline);
  if (deadline) {
    const day = deadline.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    bits.push(deadline < new Date() ? `trade deadline passed ${day}` : `trade deadline ${day}`);
  }
  el("eyebrow").textContent = bits.join(" · ");
}

async function init() {
  try {
    const res = await fetch(`${API}/rosters`);
    if (!res.ok) throw new Error(`The trade server isn't answering right now (HTTP ${res.status}).`);
    S.league = await res.json();
  } catch (err) {
    fail(el("roster-give"), err.name === "TypeError"
      ? new Error("The trade server isn't answering right now.") : err);
    return;
  }

  const L = S.league;
  S.teams = [...new Set(L.players.map((p) => p.abbrev))].sort();
  S.byId = new Map(L.players.map((p) => [p.playerId, p]));
  eyebrow(L);
  restore();

  const spans = [{ value: "week", label: `Week ${L.week}` }];
  if (L.restThrough > L.week) {
    spans.push({ value: "rest", label: `Rest of season`, help: `Weeks ${L.week}–${L.restThrough}, each scored separately` });
  } else S.span = "week";
  segmented(el("span"), spans, (v) => { S.span = v; drawSummary(); syncURL(); }, S.span);

  for (const side of ["give", "receive"]) {
    el(`team-${side}`).addEventListener("click", (e) => {
      const b = e.target.closest("button[data-team]");
      if (b && !b.disabled) setTeam(side, b.dataset.team);
    });
    el(`roster-${side}`).addEventListener("change", (e) => {
      const box = e.target.closest("input[type=checkbox]");
      if (!box) return;
      if (!toggle(side, Number(box.value), box.checked)) box.checked = false;
      drawSummary();
      syncURL();
    });
  }
  el("go").addEventListener("click", evaluate);

  drawAll();
  // a shared link arrives complete; score it rather than make them press go
  if (ready()) evaluate();
}

init();
